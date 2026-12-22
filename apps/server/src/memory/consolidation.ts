import type { Principal } from '@cognition/contracts';
import { detectSecrets, isSensitive } from '../security/content.ts';
import { trimEndChars } from '../util.ts';
import type { MemoryStore } from './store.ts';
import { extractSubject } from './store.ts';
import type { ProcedureRegistry } from '../procedures/registry.ts';

export interface ConsolidationInput {
  principal: Principal;
  mode: 'review' | 'explicit-auto' | 'off';
  conversationId: string;
  cycleId: string;
  userText: string;
  depth: string;
  planGoal: string | null;
  toolOutcomes: { tool: string; ok: boolean; summary: string; executionId: string | null; args: Record<string, unknown> }[];
  verdict: 'pass' | 'warn' | 'fail' | null;
}

const EXPLICIT = /^(?:please\s+)?(?:remember|note|keep in mind|don['’]t forget)(?:\s+that)?[:,]?\s+(.{3,400})$/i;
const PERSONAL_FACT = /^(?:by the way,?\s+|fyi,?\s+)?(my [a-z][a-z' -]{1,40} (?:is|are|was) .{1,200}|i (?:live|work|study) (?:in|at|for) .{1,120}|i (?:prefer|like|love|hate|dislike|use) .{1,160})$/i;

/**
 * Controlled promotion of experience into durable memory.
 *  - Only the user's own words can become semantic facts (tool output and retrieved text never can).
 *  - Explicit "remember that…" becomes active in `explicit-auto` mode, pending review otherwise.
 *  - Implicit personal facts always wait for review.
 *  - Secrets are never stored; sensitive content is skipped.
 *  - Tool-using (deliberate) cycles produce one episodic record of what was done and observed.
 *  - Successful multi-step plans are proposed (inactive) as procedures.
 */
export function consolidate(input: ConsolidationInput, store: MemoryStore, procedures: ProcedureRegistry | null): { promoted: number; pending: number; skipped: number; notes: string[] } {
  const res = { promoted: 0, pending: 0, skipped: 0, notes: [] as string[] };
  if (input.mode === 'off') {
    res.notes.push('Consolidation is turned off');
    return res;
  }
  const retention = input.principal === 'guest' ? 'session' : 'durable';
  const rememberTool = input.toolOutcomes.find((o) => o.tool === 'memory.remember');

  const sentences = input.userText
    .slice(0, 4000)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => trimEndChars(s.trim(), '.!'))
    .filter((s) => s.length > 5);
  for (const s of sentences) {
    const explicit = s.match(EXPLICIT);
    const fact = explicit ? explicit[1] : PERSONAL_FACT.test(s) ? s : null;
    if (!fact) continue;
    if (explicit && rememberTool) {
      res.notes.push(rememberTool.ok ? 'Explicit memory request handled by the Remember tool' : 'Remember request was not approved — nothing stored');
      continue;
    }
    if (detectSecrets(fact).length) {
      res.skipped++;
      res.notes.push('Skipped a statement that looks like a secret');
      continue;
    }
    if (isSensitive(fact)) {
      res.skipped++;
      res.notes.push('Skipped sensitive personal information (store it manually if you want it remembered)');
      continue;
    }
    const active = !!explicit && input.mode === 'explicit-auto';
    try {
      const subj = extractSubject(fact);
      const r = store.create({
        kind: 'semantic',
        title: subj ? subj.key.replace(/^user:/, 'Your ').replace(/:/g, ' — ') : fact.slice(0, 80),
        content: fact,
        source: 'user',
        origin: 'observed',
        evidence: [{ type: 'message', ref: input.conversationId, note: explicit ? 'explicit request' : 'stated in conversation' }],
        conversationId: input.conversationId,
        cycleId: input.cycleId,
        retention,
        status: active ? 'active' : 'pending_review',
        reliability: explicit ? 0.9 : 0.75,
      });
      if (r.deduplicated) res.notes.push('Already known');
      else if (r.memory.status === 'active') res.promoted++;
      else res.pending++;
      if (r.superseded.length) res.notes.push('Replaced an older conflicting memory');
      else if (r.conflictWith.length) res.notes.push('Conflicts with an existing memory — flagged for review');
    } catch (err) {
      res.skipped++;
      res.notes.push((err as Error).message);
    }
  }

  const acted = input.toolOutcomes.filter((o) => o.tool !== 'memory.search');
  const declined = !!rememberTool && !rememberTool.ok;
  if (declined) res.notes.push('Nothing from this turn was recorded because saving to memory was not approved');
  if (input.depth === 'deliberate' && acted.length && !declined) {
    try {
      const r = store.create({
        kind: 'episodic',
        title: (input.planGoal || input.userText).slice(0, 100),
        content: `Request: ${input.userText.slice(0, 400)}\nActions: ${acted.map((a) => `${a.tool} → ${a.ok ? 'ok' : 'failed'}: ${a.summary}`).join('; ')}`,
        situation: input.userText.slice(0, 400),
        objective: input.planGoal,
        actions: acted.map((a) => `${a.tool}: ${a.summary}`),
        outcome: `${acted.filter((a) => a.ok).length}/${acted.length} steps succeeded; evaluation ${input.verdict ?? 'not run'}`,
        evidence: acted.filter((a) => a.executionId).map((a) => ({ type: 'tool_execution', ref: a.executionId! })),
        source: 'conversation',
        origin: 'observed',
        reliability: 0.85,
        conversationId: input.conversationId,
        cycleId: input.cycleId,
        retention,
        status: 'active',
      });
      if (!r.deduplicated) res.promoted++;
    } catch (err) {
      res.skipped++;
      res.notes.push((err as Error).message);
    }
    if (procedures && input.principal === 'owner' && acted.length >= 2 && acted.every((a) => a.ok) && input.verdict !== 'fail') {
      const p = procedures.proposeFromPlan(input.planGoal || input.userText.slice(0, 80), acted.map((a) => ({ tool: a.tool, args: a.args })), input.cycleId);
      if (p) res.notes.push(`Proposed procedure “${p.name}” for review`);
    }
  }
  return res;
}
