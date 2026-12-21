import type { ObjectiveDTO, ObjectiveStatus, PlanStepDTO, PlanStepStatus } from '@cognition/contracts';
import { type DB, tx } from '../db/database.ts';
import { newId, now, safeJson, sha256 } from '../util.ts';

interface ObjRow {
  id: string;
  conversation_id: string | null;
  cycle_id: string | null;
  parent_id: string | null;
  title: string;
  status: ObjectiveStatus;
  constraints: string;
  created_at: number;
  updated_at: number;
}
interface StepRow {
  id: string;
  objective_id: string;
  ordinal: number;
  title: string;
  tool: string | null;
  args: string;
  status: PlanStepStatus;
  result: string | null;
  error: string | null;
  attempts: number;
}

/** Legal objective status transitions. Anything else is rejected. */
const TRANSITIONS: Record<ObjectiveStatus, ObjectiveStatus[]> = {
  active: ['paused', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'interrupted'],
  awaiting_approval: ['active', 'paused', 'cancelled', 'failed', 'interrupted', 'completed'],
  paused: ['active', 'cancelled'],
  interrupted: ['active', 'cancelled'],
  completed: [],
  failed: ['active', 'cancelled'],
  cancelled: [],
};

export class ObjectiveStore {
  private db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  create(input: { conversationId: string | null; cycleId: string | null; title: string; constraints: string[]; steps: { title: string; tool: string | null; args: Record<string, unknown> }[] }): ObjectiveDTO {
    const id = newId('obj');
    const t = now();
    tx(this.db, () => {
      this.db
        .prepare('INSERT INTO objectives (id, conversation_id, cycle_id, parent_id, title, status, constraints, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, input.conversationId, input.cycleId, null, input.title.slice(0, 300), 'active', JSON.stringify(input.constraints), t, t);
      const ins = this.db.prepare(
        'INSERT INTO plan_steps (id, objective_id, ordinal, title, tool, args, depends_on, status, idempotency_key) VALUES (?,?,?,?,?,?,?,?,?)',
      );
      input.steps.forEach((s, i) => {
        const args = JSON.stringify(s.args ?? {});
        ins.run(newId('stp'), id, i + 1, s.title.slice(0, 300), s.tool, args, JSON.stringify(i > 0 ? [i] : []), 'pending', sha256(`${id}:${i + 1}:${s.tool}:${args}`));
      });
    });
    return this.get(id)!;
  }

  get(id: string): ObjectiveDTO | null {
    const r = this.db.prepare('SELECT * FROM objectives WHERE id = ?').get(id) as ObjRow | undefined;
    return r ? this.hydrate(r) : null;
  }

  list(opts: { status?: ObjectiveStatus; limit?: number } = {}): ObjectiveDTO[] {
    const rows = (
      opts.status
        ? this.db.prepare('SELECT * FROM objectives WHERE status = ? ORDER BY updated_at DESC LIMIT ?').all(opts.status, opts.limit ?? 50)
        : this.db.prepare('SELECT * FROM objectives ORDER BY updated_at DESC LIMIT ?').all(opts.limit ?? 50)
    ) as unknown as ObjRow[];
    return rows.map((r) => this.hydrate(r));
  }

  private hydrate(r: ObjRow): ObjectiveDTO {
    const steps = this.db.prepare('SELECT * FROM plan_steps WHERE objective_id = ? ORDER BY ordinal').all(r.id) as unknown as StepRow[];
    return {
      id: r.id,
      conversationId: r.conversation_id,
      cycleId: r.cycle_id,
      parentId: r.parent_id,
      title: r.title,
      status: r.status,
      constraints: safeJson(r.constraints, []),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      steps: steps.map(stepDTO),
    };
  }

  step(id: string): (PlanStepDTO & { idempotencyKey: string }) | null {
    const r = this.db.prepare('SELECT * FROM plan_steps WHERE id = ?').get(id) as (StepRow & { idempotency_key: string }) | undefined;
    return r ? { ...stepDTO(r), idempotencyKey: r.idempotency_key } : null;
  }

  /** Applies a status transition if legal. Returns false (and changes nothing) otherwise. */
  transition(id: string, to: ObjectiveStatus): boolean {
    const cur = this.db.prepare('SELECT status FROM objectives WHERE id = ?').get(id) as { status: ObjectiveStatus } | undefined;
    if (!cur) return false;
    if (cur.status === to) return true;
    if (!TRANSITIONS[cur.status].includes(to)) return false;
    tx(this.db, () => {
      this.db.prepare('UPDATE objectives SET status = ?, updated_at = ? WHERE id = ?').run(to, now(), id);
      if (to === 'cancelled') {
        this.db.prepare("UPDATE plan_steps SET status = 'cancelled', ended_at = ? WHERE objective_id = ? AND status IN ('pending','awaiting_approval','running')").run(now(), id);
      }
    });
    return true;
  }

  status(id: string): ObjectiveStatus | null {
    return (this.db.prepare('SELECT status FROM objectives WHERE id = ?').get(id) as { status: ObjectiveStatus } | undefined)?.status ?? null;
  }

  updateStep(id: string, patch: { status: PlanStepStatus; result?: unknown; error?: string | null; incrementAttempt?: boolean }): void {
    const t = now();
    this.db
      .prepare(
        `UPDATE plan_steps SET status = ?, result = COALESCE(?, result), error = ?, attempts = attempts + ?,
         started_at = CASE WHEN ? = 'running' THEN ? ELSE started_at END,
         ended_at = CASE WHEN ? IN ('succeeded','failed','skipped','cancelled','denied') THEN ? ELSE ended_at END
         WHERE id = ?`,
      )
      .run(patch.status, patch.result === undefined ? null : JSON.stringify(patch.result), patch.error ?? null, patch.incrementAttempt ? 1 : 0, patch.status, t, patch.status, t, id);
    const obj = this.db.prepare('SELECT objective_id FROM plan_steps WHERE id = ?').get(id) as { objective_id: string } | undefined;
    if (obj) this.db.prepare('UPDATE objectives SET updated_at = ? WHERE id = ?').run(t, obj.objective_id);
  }

  /** Startup recovery: work that was mid-flight when the process stopped is marked interrupted, never re-run blindly. */
  recoverInterrupted(): number {
    return tx(this.db, () => {
      this.db.prepare("UPDATE plan_steps SET status = 'failed', error = 'Interrupted by shutdown', ended_at = ? WHERE status IN ('running','awaiting_approval')").run(now());
      const r = this.db.prepare("UPDATE objectives SET status = 'interrupted', updated_at = ? WHERE status IN ('active','awaiting_approval')").run(now());
      return Number(r.changes);
    });
  }
}

function stepDTO(r: StepRow): PlanStepDTO {
  return {
    id: r.id,
    objectiveId: r.objective_id,
    ordinal: r.ordinal,
    title: r.title,
    tool: r.tool,
    args: safeJson(r.args, {}),
    status: r.status,
    result: safeJson(r.result, null),
    error: r.error,
    attempts: r.attempts,
  };
}
