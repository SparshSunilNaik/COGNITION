/**
 * The demonstration's browser-local kernel.
 *
 * It runs COGNITION's REAL deterministic modules — the depth decision, the rules planner and the exact
 * calculator — imported unchanged from the server source. What it cannot do is run a language model:
 * the wording of every answer it produces is a fixed template, and every such answer is labelled
 * "scripted" in the instrument margin. Prompts that match a recorded scenario are replayed from a
 * real recording instead (see backend.ts).
 */
import { decideDepth } from '../../../apps/server/src/kernel/depth.ts';
import { rulesPlan } from '../../../apps/server/src/executive/rules-planner.ts';
import { evaluateExpression } from '../../../apps/server/src/tools/math.ts';

export const SUBSYSTEMS = { memory: true, planning: true, tools: true, reflection: true, consolidation: true, compression: true, attention: true };
const TOOLS = new Set(['math.evaluate', 'clock.now', 'calendar.offset', 'memory.remember', 'memory.search']);

export interface DemoMemory {
  id: string;
  kind: 'episodic' | 'semantic';
  title: string;
  content: string;
  createdAt: number;
  [k: string]: unknown;
}

/** One step of a scripted cycle: an event to emit after `wait` ms, or a pause for the visitor's approval. */
export type Beat = { wait: number; e: Record<string, unknown> } | { approval: Record<string, unknown>; onApprove: Beat[]; onDeny: Beat[] };

const STOP = new Set('a an and are about be can did do does for from have how i in is it me my of on or our please tell that the this to was what when where which who why with you your know'.split(' '));
const terms = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length > 2 && !STOP.has(t));

/** Plain lexical overlap — a stand-in for the real hybrid (FTS5 + embedding) retrieval, which needs SQLite. */
export function searchMemories(query: string, memories: DemoMemory[]) {
  const q = new Set(terms(query));
  if (!q.size) return [];
  return memories
    .map((m) => {
      const t = new Set(terms(`${m.title} ${m.content}`));
      let hit = 0;
      for (const w of q) if (t.has(w) || [...t].some((x) => x.startsWith(w) || w.startsWith(x))) hit++;
      return { m, coverage: hit / q.size };
    })
    .filter((x) => x.coverage > 0)
    .sort((a, b) => b.coverage - a.coverage)
    .slice(0, 5);
}

const usage = (o: Partial<Record<string, number>> = {}) => ({ modelCalls: 0, toolCalls: 0, tokensIn: 0, tokensOut: 0, reasoningTokens: 0, inferenceMs: 0, retrievalMs: 0, toolMs: 0, overheadMs: 1, totalMs: 0, ...o });

/** Splits text into stream-sized deltas. */
function deltas(text: string, pace = 18): Beat[] {
  const out: Beat[] = [];
  const parts = text.match(/\S+\s*|\s+/g) ?? [text];
  for (let i = 0; i < parts.length; i += 2) out.push({ wait: pace, e: { type: 'message.delta', text: parts.slice(i, i + 2).join('') } });
  return out;
}

function localDate(offsetDays = 0) {
  const now = new Date();
  const base = new Date(`${now.toLocaleDateString('en-CA')}T12:00:00Z`);
  const d = new Date(base.getTime() + offsetDays * 86_400_000);
  return { from: base.toISOString().slice(0, 10), date: d.toISOString().slice(0, 10), weekday: d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }), long: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) };
}

interface Ctx {
  text: string;
  memories: DemoMemory[];
  id: (p: string) => string;
  remember: (fact: string) => DemoMemory;
}

/**
 * Builds the beats of one scripted cycle. Event shapes follow @cognition/contracts exactly, so the real
 * client renders them like any other cycle.
 */
export function scriptCycle(ctx: Ctx): { beats: Beat[]; meta: Record<string, unknown> } {
  const { text } = ctx;
  const depth = decideDepth(text, 'auto', SUBSYSTEMS);
  const beats: Beat[] = [{ wait: 120, e: { type: 'depth.decided', depth: depth.depth, reason: depth.reason, requested: 'auto' } }];
  const meta: Record<string, unknown> = { model: 'scripted (demo)', provider: 'demo', depth: depth.depth, memoryRefs: [], tools: [], evaluation: { verdict: 'pass', notes: [] } };
  const toolsMeta: { tool: string; ok: boolean; summary: string }[] = [];
  const t0 = performance.now();

  let hits: ReturnType<typeof searchMemories> = [];
  if (depth.depth !== 'direct') {
    hits = searchMemories(text, ctx.memories);
    beats.push({
      wait: 260,
      e: {
        type: 'memory.retrieved',
        mode: 'lexical',
        ms: 1,
        degraded: 'Lexical match only: the demonstration has no embedding model',
        hits: hits.map((h) => ({ id: h.m.id, title: h.m.title, kind: h.m.kind, score: Number(h.coverage.toFixed(2)), lexical: Number(h.coverage.toFixed(2)), semantic: null, selected: h.coverage >= 0.34, reason: h.coverage >= 0.34 ? 'term coverage' : 'below relevance threshold' })),
      },
    });
  }
  const selected = hits.filter((h) => h.coverage >= 0.34);
  meta.memoryRefs = selected.map((h) => ({ id: h.m.id, title: h.m.title, kind: h.m.kind }));

  const plan = depth.depth === 'deliberate' ? rulesPlan(text, TOOLS, 5) : null;
  const say = (answer: string, extra: Beat[] = []) => {
    const ctxTokens = 180 + Math.round(text.length / 4) + selected.length * 40;
    const tail: Beat[] = [
      ...extra,
      { wait: 120, e: { type: 'context.assembled', tokens: ctxTokens, budget: 5462, messagesIncluded: 0, messagesTotal: 0, summaryVersion: null, memories: selected.length } },
      { wait: 160, e: { type: 'model.started', purpose: 'respond', model: 'scripted (demo)' } },
      ...deltas(answer),
      { wait: 40, e: { type: 'model.completed', purpose: 'respond', tokensIn: ctxTokens, tokensOut: Math.round(answer.length / 4), reasoningTokens: 0, ms: 0 } },
      { wait: 120, e: { type: 'evaluation.completed', verdict: 'pass', checks: [{ name: 'non-empty answer', ok: true, detail: `${answer.length} characters` }, { name: 'scripted text', ok: true, detail: 'Demonstration: the answer is a fixed template, so the model-output checks do not apply' }], retried: false } },
    ];
    return tail;
  };

  if (!plan) {
    if (depth.depth === 'direct') {
      beats.push(
        ...say(
          `*This is a demonstration — no language model is running in your browser.* In the real app, your local model would answer this directly: COGNITION judged it **${depth.reason}**, so it would spend one model call and skip memory, planning and tools.\n\nTry a request that exercises the architecture: arithmetic (“What is 2^100?”), a date (“What day is it in 45 days?”), or “Remember that …” followed by a question about it.`,
        ),
      );
    } else if (selected.length) {
      const facts = selected.map((h) => `- **${h.m.title}** — ${h.m.content}`).join('\n');
      beats.push(...say(`From memory:\n\n${facts}\n\n*Scripted wording — in the real app your local model writes the answer from these memories.*`));
    } else {
      beats.push(
        ...say(
          depth.depth === 'recall'
            ? `I checked memory and found nothing relevant to that${ctx.memories.length ? '' : ' — nothing has been stored in this demonstration yet'}. Tell me something with “Remember that …” and ask again.\n\n*Scripted wording — no language model runs in this demonstration.*`
            : `COGNITION would plan this with the model planner, which needs a real language model, so the demonstration can’t run it. It handles arithmetic, dates and “Remember that …” requests itself, with the same rules the real app uses.`,
        ),
      );
    }
  } else {
    const objectiveId = ctx.id('obj');
    const steps = plan.steps.map((s, i) => ({ id: ctx.id('stp'), objectiveId, ordinal: i + 1, title: s.title, tool: s.tool, args: s.args, status: 'pending', result: null, error: null, attempts: 0 }));
    beats.push({ wait: 220, e: { type: 'plan.created', objectiveId, title: plan.goal, steps, source: 'rules' } });
    const results: string[] = [];
    let i = 0;
    for (const s of steps) {
      i++;
      if (s.tool === 'memory.remember') {
        const fact = String(s.args.content);
        const approval = { id: ctx.id('apr'), cycleId: '', tool: 'memory.remember', title: 'Remember', args: s.args, reason: `Save to memory: “${fact}”`, risk: 'write', status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + 300_000 };
        beats.push({ wait: 80, e: { type: 'step.updated', stepId: s.id, status: 'running' } }, { wait: 40, e: { type: 'step.updated', stepId: s.id, status: 'awaiting_approval' } });
        const exe = ctx.id('exe');
        beats.push({
          approval,
          onApprove: [
            { wait: 0, e: { type: 'approval.resolved', approvalId: approval.id, decision: 'approved' } },
            { wait: 60, e: { type: 'tool.started', executionId: exe, tool: s.tool, args: s.args } },
            { wait: 140, e: { type: 'tool.completed', executionId: exe, tool: s.tool, ok: true, summary: 'Saved to memory', ms: 3, __remember: fact } },
            { wait: 30, e: { type: 'step.updated', stepId: s.id, status: 'succeeded', detail: 'Saved to memory' } },
            ...say(`Saved to this demonstration’s memory: **${fact}**. Ask me about it — it stays until you close or reload this page.\n\n*Scripted wording; the approval, plan and storage are the real flow.*`),
          ],
          onDeny: [
            { wait: 0, e: { type: 'approval.resolved', approvalId: approval.id, decision: 'denied' } },
            { wait: 40, e: { type: 'tool.completed', executionId: '', tool: s.tool, ok: false, summary: 'You declined Remember', ms: 0 } },
            { wait: 30, e: { type: 'step.updated', stepId: s.id, status: 'denied', detail: 'You declined Remember' } },
            ...say(`Understood — nothing was saved.\n\n*Scripted wording; the decline was enforced by the tool gateway, not by the wording.*`),
          ],
        });
        meta.tools = [{ tool: 'memory.remember', ok: true, summary: 'Saved to memory' }];
        return { beats, meta: { ...meta, __t0: t0 } };
      }
      const exe = ctx.id('exe');
      let ok = true;
      let summary = '';
      try {
        if (s.tool === 'math.evaluate') {
          const r = evaluateExpression(String(s.args.expression));
          summary = `${s.args.expression} = ${r.result.length > 40 ? r.result.slice(0, 40) + '…' : r.result}`;
          results.push(`**${s.args.expression} = ${r.result}**${r.exact ? '' : ' (approximate)'}`);
        } else if (s.tool === 'calendar.offset') {
          const days = Number(s.args.days);
          const d = localDate(days);
          summary = `${d.from} ${days >= 0 ? '+' : '−'} ${Math.abs(days)} days = ${d.weekday} ${d.date}`;
          results.push(`${Math.abs(days)} days ${days >= 0 ? 'from today' : 'ago'} ${days >= 0 ? 'is' : 'was'} **${d.weekday}, ${d.long}**.`);
        } else if (s.tool === 'clock.now') {
          const n = new Date();
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          summary = `${n.toLocaleDateString('en-US', { weekday: 'long' })} ${n.toLocaleDateString('en-CA')}, ${n.toLocaleTimeString('en-GB', { hour12: false }).slice(0, 5)}`;
          results.push(`It’s **${n.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}**, ${n.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })} (${tz}).`);
        }
      } catch (err) {
        ok = false;
        summary = (err as Error).message;
        results.push(`The calculator rejected that expression: ${summary}.`);
      }
      toolsMeta.push({ tool: s.tool, ok, summary });
      beats.push(
        { wait: i === 1 ? 160 : 60, e: { type: 'step.updated', stepId: s.id, status: 'running' } },
        { wait: 40, e: { type: 'tool.started', executionId: exe, tool: s.tool, args: s.args } },
        { wait: 180, e: { type: 'tool.completed', executionId: exe, tool: s.tool, ok, summary, ms: 1 } },
        { wait: 30, e: { type: 'step.updated', stepId: s.id, status: ok ? 'succeeded' : 'failed', detail: summary } },
      );
    }
    meta.tools = toolsMeta;
    beats.push(...say(`${results.join('\n\n')}\n\n*Computed in your browser by COGNITION’s real ${steps.some((s) => s.tool === 'math.evaluate') ? 'calculator' : 'calendar'}; the wording is scripted.*`));
  }
  return { beats, meta: { ...meta, __t0: t0 } };
}

export { usage };
