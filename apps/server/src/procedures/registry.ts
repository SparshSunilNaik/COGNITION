import type { DB } from '../db/database.ts';
import { newId, now, safeJson } from '../util.ts';

/**
 * Procedural memory: versioned, typed workflows composed of tool calls.
 * A procedure's declared permissions must cover every tool it uses (checked at registration),
 * and every inner tool call still passes through the gateway — so a procedure can never grant
 * itself, or its caller, authority the principal does not already have.
 */
export interface ProcedureInputField {
  type: 'string' | 'integer';
  description: string;
  pattern?: string;
}

export interface ProcedureDef {
  id: string;
  version: number;
  name: string;
  description: string;
  signature: string;
  input: Record<string, ProcedureInputField>;
  required: string[];
  outputDescription: string;
  preconditions: string[];
  permissions: string[];
  steps: { tool: string; args: Record<string, string | number> }[];
  tests: { input: Record<string, unknown>; expectPath: string; matches: string }[];
  failureBehaviour: 'stop' | 'continue';
  provenance: string;
  status: 'active' | 'proposed' | 'retired';
  createdAt: number;
}

export const BUILTIN_PROCEDURES: Omit<ProcedureDef, 'createdAt'>[] = [
  {
    id: 'weekday-in',
    version: 1,
    name: 'Weekday in N days',
    description: 'Finds the date and weekday a given number of days from today.',
    signature: '{ "days": integer }',
    input: { days: { type: 'integer', description: 'Days from today (negative for the past)' } },
    required: ['days'],
    outputDescription: 'The calendar result with date and weekday.',
    preconditions: [],
    permissions: ['calendar.offset'],
    steps: [{ tool: 'calendar.offset', args: { days: '{{days}}' } }],
    tests: [
      { input: { days: 0 }, expectPath: 'days', matches: '^0$' },
      { input: { days: 7 }, expectPath: 'weekday', matches: '^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$' },
    ],
    failureBehaviour: 'stop',
    provenance: 'built-in',
    status: 'active',
  },
  {
    id: 'remember-fact',
    version: 1,
    name: 'Remember a fact',
    description: 'Saves a fact the user asked to remember (asks for approval).',
    signature: '{ "fact": string }',
    input: { fact: { type: 'string', description: 'The fact to remember' } },
    required: ['fact'],
    outputDescription: 'The stored memory id.',
    preconditions: ['memory-available'],
    permissions: ['memory.remember'],
    steps: [{ tool: 'memory.remember', args: { title: '{{fact}}', content: '{{fact}}' } }],
    tests: [],
    failureBehaviour: 'stop',
    provenance: 'built-in',
    status: 'active',
  },
  {
    id: 'exact-arithmetic',
    version: 1,
    name: 'Exact arithmetic',
    description: 'Evaluates an arithmetic expression exactly and returns the result.',
    signature: '{ "expression": string }',
    input: { expression: { type: 'string', description: 'Arithmetic expression' } },
    required: ['expression'],
    outputDescription: 'The exact result.',
    preconditions: [],
    permissions: ['math.evaluate'],
    steps: [{ tool: 'math.evaluate', args: { expression: '{{expression}}' } }],
    tests: [
      { input: { expression: '123456789 * 987654321' }, expectPath: 'result', matches: '^121932631112635269$' },
      { input: { expression: '(2+3)^2' }, expectPath: 'result', matches: '^25$' },
    ],
    failureBehaviour: 'stop',
    provenance: 'built-in',
    status: 'active',
  },
];

export function validateProcedureInput(def: ProcedureDef, input: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Input must be an object' };
  const v = input as Record<string, unknown>;
  for (const k of Object.keys(v)) if (!def.input[k]) return { ok: false, error: `Unknown input “${k}”` };
  for (const r of def.required) if (v[r] === undefined) return { ok: false, error: `Missing input “${r}”` };
  for (const [k, f] of Object.entries(def.input)) {
    if (v[k] === undefined) continue;
    if (f.type === 'integer' && !Number.isInteger(v[k])) return { ok: false, error: `“${k}” must be an integer` };
    if (f.type === 'string' && (typeof v[k] !== 'string' || (v[k] as string).length > 2000)) return { ok: false, error: `“${k}” must be a string` };
    if (f.pattern && !new RegExp(f.pattern).test(String(v[k]))) return { ok: false, error: `“${k}” has the wrong format` };
  }
  return { ok: true, value: v };
}

/** Substitutes `{{name}}` placeholders. A whole-value placeholder keeps the input's type. */
export function bindArgs(args: Record<string, string | number>, input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string') {
      const whole = v.match(/^\{\{(\w+)\}\}$/);
      out[k] = whole ? input[whole[1]] : v.replace(/\{\{(\w+)\}\}/g, (_, n) => String(input[n] ?? ''));
      if (k === 'title' && typeof out[k] === 'string') out[k] = (out[k] as string).slice(0, 100);
    } else out[k] = v;
  }
  return out;
}

export class ProcedureRegistry {
  private db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  /** Seeds built-ins (idempotent) after verifying their permission declarations. */
  seed(): void {
    for (const p of BUILTIN_PROCEDURES) this.register({ ...p, createdAt: now() }, true);
  }

  register(p: ProcedureDef, ignoreExisting = false): void {
    const undeclared = p.steps.map((s) => s.tool).filter((t) => !p.permissions.includes(t));
    if (undeclared.length) throw new Error(`Procedure ${p.id} uses undeclared tools: ${undeclared.join(', ')}`);
    this.db
      .prepare(
        `INSERT ${ignoreExisting ? 'OR IGNORE' : ''} INTO procedures (id, version, name, description, input_schema, output_description, preconditions, permissions, steps, tests, failure_behaviour, provenance, status, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        p.id,
        p.version,
        p.name,
        p.description,
        JSON.stringify({ fields: p.input, required: p.required, signature: p.signature }),
        p.outputDescription,
        JSON.stringify(p.preconditions),
        JSON.stringify(p.permissions),
        JSON.stringify(p.steps),
        JSON.stringify(p.tests),
        p.failureBehaviour,
        p.provenance,
        p.status,
        p.createdAt,
      );
  }

  list(includeAll = true): ProcedureDef[] {
    const rows = this.db.prepare(`SELECT * FROM procedures ${includeAll ? '' : "WHERE status = 'active'"} ORDER BY id, version DESC`).all() as Record<string, unknown>[];
    return rows.map(rowToDef);
  }

  /** Latest active version of each procedure. */
  active(): ProcedureDef[] {
    const seen = new Set<string>();
    return this.list(false).filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
  }

  get(id: string, version?: number): ProcedureDef | null {
    const r = (
      version
        ? this.db.prepare('SELECT * FROM procedures WHERE id = ? AND version = ?').get(id, version)
        : this.db.prepare("SELECT * FROM procedures WHERE id = ? AND status = 'active' ORDER BY version DESC LIMIT 1").get(id)
    ) as Record<string, unknown> | undefined;
    return r ? rowToDef(r) : null;
  }

  setStatus(id: string, version: number, status: 'active' | 'retired'): boolean {
    return this.db.prepare('UPDATE procedures SET status = ? WHERE id = ? AND version = ?').run(status, id, version).changes > 0;
  }

  /** Proposes a learned procedure from a successful multi-step plan. It stays inactive until the owner activates it. */
  proposeFromPlan(goal: string, steps: { tool: string; args: Record<string, unknown> }[], cycleId: string): ProcedureDef | null {
    if (steps.length < 2) return null;
    const slug = goal
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'learned';
    const id = `learned-${slug}`;
    const prev = this.db.prepare('SELECT MAX(version) AS v FROM procedures WHERE id = ?').get(id) as { v: number | null };
    const def: ProcedureDef = {
      id,
      version: (prev.v ?? 0) + 1,
      name: goal.slice(0, 80),
      description: `Learned from a successful plan: ${goal.slice(0, 160)}`,
      signature: '{}',
      input: {},
      required: [],
      outputDescription: 'Results of each recorded step.',
      preconditions: [],
      permissions: [...new Set(steps.map((s) => s.tool))],
      steps: steps.map((s) => ({ tool: s.tool, args: Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, typeof v === 'number' ? v : String(v)])) })),
      tests: [],
      failureBehaviour: 'stop',
      provenance: `cycle:${cycleId}`,
      status: 'proposed',
      createdAt: now(),
    };
    this.register(def);
    return def;
  }

  recordRun(p: ProcedureDef, cycleId: string | null, input: unknown): string {
    const id = newId('prn');
    this.db
      .prepare('INSERT INTO procedure_runs (id, procedure_id, version, cycle_id, status, input, started_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, p.id, p.version, cycleId, 'running', JSON.stringify(input), now());
    return id;
  }

  finishRun(id: string, status: 'succeeded' | 'failed', output: unknown, error?: string): void {
    this.db.prepare('UPDATE procedure_runs SET status = ?, output = ?, error = ?, ended_at = ? WHERE id = ?').run(status, JSON.stringify(output ?? null), error ?? null, now(), id);
  }

  runs(id: string, limit = 20): { id: string; status: string; input: unknown; output: unknown; error: string | null; startedAt: number; endedAt: number | null; version: number }[] {
    const rows = this.db.prepare('SELECT * FROM procedure_runs WHERE procedure_id = ? ORDER BY started_at DESC LIMIT ?').all(id, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string,
      status: r.status as string,
      input: safeJson(r.input as string, null),
      output: safeJson(r.output as string, null),
      error: (r.error as string) ?? null,
      startedAt: r.started_at as number,
      endedAt: (r.ended_at as number) ?? null,
      version: r.version as number,
    }));
  }
}

function rowToDef(r: Record<string, unknown>): ProcedureDef {
  const schema = safeJson<{ fields: Record<string, ProcedureInputField>; required: string[]; signature: string }>(r.input_schema as string, { fields: {}, required: [], signature: '{}' });
  return {
    id: r.id as string,
    version: r.version as number,
    name: r.name as string,
    description: r.description as string,
    signature: schema.signature,
    input: schema.fields,
    required: schema.required,
    outputDescription: r.output_description as string,
    preconditions: safeJson(r.preconditions as string, []),
    permissions: safeJson(r.permissions as string, []),
    steps: safeJson(r.steps as string, []),
    tests: safeJson(r.tests as string, []),
    failureBehaviour: r.failure_behaviour as 'stop' | 'continue',
    provenance: r.provenance as string,
    status: r.status as ProcedureDef['status'],
    createdAt: r.created_at as number,
  };
}

export { newId };
