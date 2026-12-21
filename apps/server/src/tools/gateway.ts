import type { ApprovalDTO, Principal, ToolDTO } from '@cognition/contracts';
import type { z } from 'zod';
import type { DB } from '../db/database.ts';
import { newId, now, safeJson, truncate } from '../util.ts';

export interface ToolContext {
  db: DB;
  principal: Principal;
  workspaceId: string;
  cycleId: string | null;
  signal: AbortSignal;
  /** Facilities a tool may use. Each is scoped to the calling workspace. */
  services: Record<string, unknown>;
  /** The user's own words for this turn, used to establish provenance of written memories. */
  userText: string;
}

export interface ToolDef<I = unknown> {
  name: string;
  title: string;
  description: string;
  /** Short JSON-ish signature shown to the planner, e.g. `{ "expression": string }`. */
  signature: string;
  input: z.ZodType<I>;
  risk: 'read' | 'write' | 'external';
  approval: 'never' | 'always';
  principals: Principal[];
  timeoutMs: number;
  maxOutputChars: number;
  available?: (ctx: Pick<ToolContext, 'services' | 'principal'>) => string | null;
  run: (input: I, ctx: ToolContext) => Promise<unknown>;
  summarize: (output: unknown, input: I) => string;
  describeApproval?: (input: I) => string;
}

export interface ToolOutcome {
  ok: boolean;
  executionId: string | null;
  output: unknown;
  summary: string;
  error?: { code: string; message: string };
  ms: number;
  reused: boolean;
  approvalId?: string;
}

export type ApprovalDecision = 'approved' | 'denied' | 'expired';

/**
 * In-process broker that suspends a cycle until a human decides on an approval request.
 * Decisions are persisted first, then delivered; a decision can be applied only once.
 */
export class ApprovalBroker {
  private waiters = new Map<string, (d: ApprovalDecision) => void>();

  wait(id: string, timeoutMs: number, signal: AbortSignal): Promise<ApprovalDecision> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish('expired'), timeoutMs);
      const onAbort = () => {
        this.waiters.delete(id);
        clearTimeout(timer);
        reject(signal.reason);
      };
      const finish = (d: ApprovalDecision) => {
        this.waiters.delete(id);
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(d);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.set(id, finish);
    });
  }

  deliver(id: string, d: ApprovalDecision): boolean {
    const w = this.waiters.get(id);
    if (!w) return false;
    w(d);
    return true;
  }
}

export function approvalToDTO(r: {
  id: string;
  cycle_id: string;
  tool: string;
  args: string;
  reason: string;
  risk: string;
  status: string;
  created_at: number;
  expires_at: number;
}, title: string): ApprovalDTO {
  return {
    id: r.id,
    cycleId: r.cycle_id,
    tool: r.tool,
    title,
    args: safeJson(r.args, {}),
    reason: r.reason,
    risk: r.risk as ApprovalDTO['risk'],
    status: r.status as ApprovalDTO['status'],
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  };
}

export class ToolRegistry {
  private tools = new Map<string, ToolDef<any>>();

  register<I>(def: ToolDef<I>): void {
    if (this.tools.has(def.name)) throw new Error(`Duplicate tool ${def.name}`);
    this.tools.set(def.name, def);
  }

  get(name: string): ToolDef<any> | undefined {
    return this.tools.get(name);
  }

  all(): ToolDef<any>[] {
    return [...this.tools.values()];
  }
}

export interface GatewayHooks {
  onApprovalRequested: (a: ApprovalDTO) => void;
  onApprovalResolved: (id: string, d: ApprovalDecision) => void;
  onStarted: (executionId: string, tool: string, args: Record<string, unknown>) => void;
}

/**
 * The single, fail-closed path through which any tool runs. It enforces, in order:
 * registry membership → principal scope → owner enablement → availability → argument schema →
 * human approval (for consequential tools) → timeout/cancellation → output limits → audit record.
 * Plans, memories and model output cannot bypass or relax any of these checks.
 */
export class ToolGateway {
  readonly registry: ToolRegistry;
  readonly broker: ApprovalBroker;
  private isEnabled: (name: string, principal: Principal) => boolean;

  constructor(registry: ToolRegistry, broker: ApprovalBroker, isEnabled: (name: string, principal: Principal) => boolean) {
    this.registry = registry;
    this.broker = broker;
    this.isEnabled = isEnabled;
  }

  /** Tools visible to a principal — used to build planner prompts and the tools list. */
  visible(ctx: Pick<ToolContext, 'services' | 'principal'>): ToolDTO[] {
    return this.registry
      .all()
      .filter((t) => t.principals.includes(ctx.principal))
      .map((t) => {
        const reason = t.available?.(ctx) ?? null;
        return {
          name: t.name,
          title: t.title,
          description: t.description,
          risk: t.risk,
          approval: t.approval,
          enabled: this.isEnabled(t.name, ctx.principal),
          available: reason === null,
          unavailableReason: reason ?? undefined,
        };
      });
  }

  usable(ctx: Pick<ToolContext, 'services' | 'principal'>): ToolDef<any>[] {
    return this.registry.all().filter((t) => {
      try {
        return t.principals.includes(ctx.principal) && this.isEnabled(t.name, ctx.principal) && (t.available?.(ctx) ?? null) === null;
      } catch {
        return false;
      }
    });
  }

  async execute(
    call: { tool: string; args: unknown; stepId?: string | null; idempotencyKey?: string | null },
    ctx: ToolContext,
    hooks: GatewayHooks,
    opts: { approvalTimeoutMs: number; autoApprove?: boolean },
  ): Promise<ToolOutcome> {
    const t0 = performance.now();
    const fail = (code: string, message: string, executionId: string | null = null): ToolOutcome => ({
      ok: false,
      executionId,
      output: null,
      summary: message,
      error: { code, message },
      ms: Math.round(performance.now() - t0),
      reused: false,
    });

    // 1. Registry + scope + enablement + availability (fail closed on any exception).
    let def: ToolDef<any> | undefined;
    try {
      def = this.registry.get(call.tool);
      if (!def) return fail('unknown_tool', `No tool named “${call.tool}” exists`);
      if (!def.principals.includes(ctx.principal)) return fail('forbidden', `${def.title} is not available in this session`);
      if (!this.isEnabled(def.name, ctx.principal)) return fail('disabled', `${def.title} is turned off in settings`);
      const unavailable = def.available?.(ctx) ?? null;
      if (unavailable) return fail('unavailable', unavailable);
    } catch (err) {
      return fail('policy_error', `Permission check failed: ${(err as Error).message}`);
    }

    // 2. Arguments.
    const parsed = def.input.safeParse(call.args ?? {});
    if (!parsed.success) return fail('invalid_args', `Invalid arguments for ${def.title}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}`);
    const args = parsed.data as Record<string, unknown>;

    // 3. Idempotency: never repeat a completed consequential action during recovery.
    if (call.idempotencyKey) {
      const prior = ctx.db.prepare("SELECT id, output FROM tool_executions WHERE idempotency_key = ? AND status = 'succeeded'").get(call.idempotencyKey) as
        | { id: string; output: string }
        | undefined;
      if (prior) {
        const output = safeJson(prior.output, null);
        return { ok: true, executionId: prior.id, output, summary: def.summarize(output, args), ms: 0, reused: true };
      }
      // A previous failed/interrupted attempt with this key is replaced by this one.
      ctx.db.prepare("UPDATE tool_executions SET idempotency_key = NULL WHERE idempotency_key = ? AND status != 'succeeded'").run(call.idempotencyKey);
    }

    // 4. Human approval.
    let approvalId: string | undefined;
    if (def.approval === 'always' && !opts.autoApprove) {
      approvalId = newId('apr');
      if (!ctx.cycleId) return fail('approval_unavailable', 'Approval requires an active cycle');
      const created = now();
      const row = {
        id: approvalId,
        cycle_id: ctx.cycleId,
        tool: def.name,
        args: JSON.stringify(args),
        reason: def.describeApproval?.(args) ?? `${def.title} wants to run`,
        risk: def.risk,
        status: 'pending',
        created_at: created,
        expires_at: created + opts.approvalTimeoutMs,
      };
      ctx.db
        .prepare('INSERT INTO approvals (id, cycle_id, step_id, tool, args, reason, risk, status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(row.id, row.cycle_id, call.stepId ?? null, row.tool, row.args, row.reason, row.risk, row.status, row.created_at, row.expires_at);
      hooks.onApprovalRequested(approvalToDTO(row, def.title));
      let decision: ApprovalDecision;
      try {
        decision = await this.broker.wait(approvalId, opts.approvalTimeoutMs, ctx.signal);
      } catch (err) {
        ctx.db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'").run(now(), approvalId);
        throw err;
      }
      if (decision === 'expired') ctx.db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ? AND status = 'pending'").run(now(), approvalId);
      hooks.onApprovalResolved(approvalId, decision);
      if (decision !== 'approved') {
        return { ...fail(decision === 'denied' ? 'denied' : 'approval_expired', decision === 'denied' ? `You declined ${def.title}` : `Approval for ${def.title} expired`), approvalId };
      }
    }

    // 5. Execute with timeout + cancellation, recorded.
    const executionId = newId('exe');
    ctx.db
      .prepare('INSERT INTO tool_executions (id, cycle_id, step_id, tool, args, status, approval_id, idempotency_key, started_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(executionId, ctx.cycleId, call.stepId ?? null, def.name, JSON.stringify(args), 'running', approvalId ?? null, call.idempotencyKey ?? null, now());
    hooks.onStarted(executionId, def.name, args);
    const timeout = AbortSignal.timeout(def.timeoutMs);
    const signal = AbortSignal.any([ctx.signal, timeout]);
    try {
      const output = await Promise.race([
        def.run(args, { ...ctx, signal }),
        new Promise<never>((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      ]);
      const serialized = JSON.stringify(output ?? null);
      const { text, truncated } = truncate(serialized, def.maxOutputChars);
      const stored = truncated ? JSON.stringify({ truncated: true, preview: text }) : text;
      ctx.db.prepare("UPDATE tool_executions SET status = 'succeeded', output = ?, output_truncated = ?, ended_at = ? WHERE id = ?").run(stored, truncated ? 1 : 0, now(), executionId);
      const finalOutput = truncated ? { truncated: true, preview: text } : output;
      return { ok: true, executionId, output: finalOutput, summary: def.summarize(finalOutput, args), ms: Math.round(performance.now() - t0), reused: false, approvalId };
    } catch (err) {
      const cancelled = ctx.signal.aborted;
      const timedOut = !cancelled && timeout.aborted;
      const message = cancelled ? 'Cancelled' : timedOut ? `${def.title} timed out after ${def.timeoutMs / 1000}s` : (err as Error).message;
      ctx.db.prepare('UPDATE tool_executions SET status = ?, error = ?, ended_at = ? WHERE id = ?').run(cancelled ? 'cancelled' : 'failed', message, now(), executionId);
      if (cancelled) throw err;
      return { ...fail(timedOut ? 'timeout' : ((err as { code?: string }).code ?? 'tool_error'), message, executionId), approvalId };
    }
  }

  /** Records a human decision. Only pending, unexpired approvals in this workspace can be decided. */
  decide(db: DB, id: string, decision: 'approve' | 'deny'): { ok: boolean; status: string } {
    const row = db.prepare('SELECT status, expires_at FROM approvals WHERE id = ?').get(id) as { status: string; expires_at: number } | undefined;
    if (!row) return { ok: false, status: 'not_found' };
    if (row.status !== 'pending') return { ok: false, status: row.status };
    if (row.expires_at < now()) {
      db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE id = ?").run(now(), id);
      this.broker.deliver(id, 'expired');
      return { ok: false, status: 'expired' };
    }
    const status = decision === 'approve' ? 'approved' : 'denied';
    const r = db.prepare("UPDATE approvals SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'").run(status, now(), id);
    if (!r.changes) return { ok: false, status: 'conflict' };
    const delivered = this.broker.deliver(id, status);
    return { ok: delivered, status: delivered ? status : 'orphaned' };
  }
}
