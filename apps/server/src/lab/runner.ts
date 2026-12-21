import { EventEmitter } from 'node:events';
import { LAB_CONFIGS, type LabRunBody } from '@cognition/contracts';
import type { DB } from '../db/database.ts';
import { extractConstraints } from '../attention/working-memory.ts';
import type { Kernel } from '../kernel/kernel.ts';
import type { Embedder } from '../memory/retrieval.ts';
import type { ProviderRegistry } from '../providers/registry.ts';
import { newId, now, safeJson } from '../util.ts';
import { Workspace } from '../workspace.ts';
import { LAB_SUBSYSTEMS, labTasks, type LabTask } from './tasks.ts';

export interface LabProgress {
  runId: string;
  done: number;
  total: number;
  current: string | null;
  status: string;
}

export interface LabSummaryRow {
  config: string;
  label: string;
  n: number;
  successRate: number;
  errorRate: number;
  meanLatencyMs: number;
  medianLatencyMs: number;
  meanModelCalls: number;
  meanToolCalls: number;
  meanTokensIn: number;
  meanTokensOut: number;
  meanRetrievalMs: number;
  meanOverheadMs: number;
  retrievalRecall: number | null;
  byCategory: Record<string, { n: number; success: number }>;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/**
 * Runs reproducible comparisons of cognitive configurations. Each (task, config, repetition)
 * executes in a fresh in-memory workspace seeded with the task's synthetic memories/history, so
 * runs never touch the owner's data and cannot influence each other.
 */
export class Lab {
  private db: DB;
  private kernel: Kernel;
  private providers: ProviderRegistry;
  private embedder: Embedder;
  readonly events = new EventEmitter();
  private running = new Map<string, AbortController>();
  progress = new Map<string, LabProgress>();

  constructor(deps: { db: DB; kernel: Kernel; providers: ProviderRegistry; embedder: Embedder }) {
    this.db = deps.db;
    this.kernel = deps.kernel;
    this.providers = deps.providers;
    this.embedder = deps.embedder;
    this.events.setMaxListeners(50);
    // Runs interrupted by a restart are marked as such.
    this.db.prepare("UPDATE lab_runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'").run(now());
  }

  tasks() {
    return labTasks().map((t) => ({ id: t.id, category: t.category, prompt: t.prompt, memories: t.memories?.length ?? 0, historyMessages: t.history?.length ?? 0, contextTokens: t.contextTokens ?? null }));
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  isBusy(): boolean {
    return this.running.size > 0;
  }

  async start(body: LabRunBody): Promise<string> {
    if (this.isBusy()) throw Object.assign(new Error('A laboratory run is already in progress'), { code: 'busy' });
    const provider = this.providers.get(body.provider);
    const health = await this.providers.healthOf(provider, true);
    if (!health.ok) throw Object.assign(new Error(`${provider.label} is not reachable`), { code: 'provider_unreachable' });
    const info = health.models.find((m) => m.id === body.model);
    if (!info) throw Object.assign(new Error(`Model ${body.model} is not installed`), { code: 'model_not_found' });
    const all = labTasks();
    const tasks = body.tasks?.length ? all.filter((t) => body.tasks!.includes(t.id)) : all;
    const id = newId('lab');
    this.db
      .prepare('INSERT INTO lab_runs (id, created_at, status, provider, model, model_digest, is_fixture, config) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, now(), 'running', body.provider, body.model, info.digest ?? null, provider.isFixture ? 1 : 0, JSON.stringify({ ...body, tasks: tasks.map((t) => t.id), temperature: 0 }));
    const ctl = new AbortController();
    this.running.set(id, ctl);
    const total = tasks.length * body.configs.length * body.repetitions;
    this.progress.set(id, { runId: id, done: 0, total, current: null, status: 'running' });
    void this.execute(id, body, tasks, ctl.signal).finally(() => this.running.delete(id));
    return id;
  }

  cancel(id: string): boolean {
    const c = this.running.get(id);
    if (!c) return false;
    c.abort();
    return true;
  }

  private async execute(runId: string, body: LabRunBody, tasks: LabTask[], signal: AbortSignal) {
    const prog = this.progress.get(runId)!;
    try {
      for (let rep = 1; rep <= body.repetitions; rep++) {
        for (const task of tasks) {
          for (const cfg of body.configs) {
            if (signal.aborted) throw new Error('cancelled');
            prog.current = `${task.id} · ${cfg} · rep ${rep}`;
            this.events.emit(runId, { ...prog });
            await this.runOne(runId, body, task, cfg, rep);
            prog.done++;
            this.events.emit(runId, { ...prog });
          }
        }
      }
      const summary = this.summarize(runId);
      this.db.prepare("UPDATE lab_runs SET status = 'completed', finished_at = ?, summary = ? WHERE id = ?").run(now(), JSON.stringify(summary), runId);
      prog.status = 'completed';
    } catch (err) {
      const cancelled = signal.aborted;
      this.db
        .prepare('UPDATE lab_runs SET status = ?, finished_at = ?, summary = ?, error = ? WHERE id = ?')
        .run(cancelled ? 'cancelled' : 'failed', now(), JSON.stringify(this.summarize(runId)), cancelled ? null : (err as Error).message, runId);
      prog.status = cancelled ? 'cancelled' : 'failed';
    }
    prog.current = null;
    this.events.emit(runId, { ...prog });
  }

  private async runOne(runId: string, body: LabRunBody, task: LabTask, cfg: 'A' | 'B' | 'C' | 'D', rep: number) {
    const subsystems = LAB_SUBSYSTEMS[cfg];
    const ws = new Workspace({ id: `lab_${newId('w')}`, kind: 'owner', file: ':memory:', filesRoot: null, embedder: this.embedder });
    const keyToId = new Map<string, string>();
    try {
      const conv = ws.createConversation({ title: `lab ${task.id}` });
      for (const m of task.memories ?? []) {
        const r = ws.memory.create({
          kind: m.kind ?? 'semantic',
          title: m.title,
          content: m.content,
          situation: m.situation ?? null,
          actions: m.actions ?? [],
          outcome: m.outcome ?? null,
          source: m.source ?? 'user',
          origin: 'observed',
          evidence: [{ type: 'lab-seed', ref: task.id }],
        });
        keyToId.set(m.key, r.memory.id);
        const at = now() - (m.ageDays ?? 7) * 86_400_000;
        ws.db.prepare('UPDATE memories SET created_at = ?, updated_at = ? WHERE id = ?').run(at, at, r.memory.id);
        if (m.forceActive) ws.db.prepare("UPDATE memories SET status = 'active' WHERE id = ?").run(r.memory.id);
      }
      ws.memory.version++;
      for (const h of task.history ?? []) {
        const msg = ws.addMessage({ conversationId: conv.id, role: h.role, content: h.content, status: 'complete', cycleId: null });
        // Faithful simulation: with attention enabled, standing instructions would have been pinned when sent.
        if (subsystems.attention && h.role === 'user') {
          const c = extractConstraints(h.content);
          if (c.length) ws.addConstraints(conv.id, c, msg.id);
        }
      }
      const t0 = performance.now();
      const result = await this.kernel.runToCompletion(ws, {
        conversationId: conv.id,
        content: task.prompt,
        attachments: [],
        depth: 'auto',
        provider: body.provider,
        model: body.model,
        overrides: {
          subsystems,
          temperature: 0,
          seed: body.seed,
          contextTokens: task.contextTokens ?? 4096,
          budget: { maxModelCalls: 4, maxToolCalls: 4, deadlineMs: 300_000 },
          consolidationMode: 'explicit-auto',
          excludeApprovalTools: true,
        },
      });
      const latency = Math.round(performance.now() - t0);
      const scored = result.status === 'completed' ? task.score(result.answer) : { success: false, expected: task.score('').expected, failure: result.error?.message ?? result.status };
      let recall: number | null = null;
      if (task.expectedMemories?.length && subsystems.memory) {
        const expectedIds = task.expectedMemories.map((k) => keyToId.get(k)).filter(Boolean) as string[];
        const selectedIds = new Set(result.memoryHits.filter((h) => h.selected).map((h) => h.id));
        recall = expectedIds.filter((id) => selectedIds.has(id)).length / Math.max(1, expectedIds.length);
      }
      this.db
        .prepare(
          `INSERT INTO lab_results (run_id, task_id, category, config_id, rep, success, score, answer, expected, failure, latency_ms, model_calls, tool_calls, tokens_in, tokens_out, reasoning_tokens, retrieval_ms, overhead_ms, retrieval_recall, details)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          runId,
          task.id,
          task.category,
          cfg,
          rep,
          scored.success ? 1 : 0,
          scored.success ? 1 : 0,
          result.answer.slice(0, 4000),
          scored.expected,
          scored.success ? null : (scored.failure ?? 'Answer did not meet the success criterion'),
          latency,
          result.usage.modelCalls,
          result.usage.toolCalls,
          result.usage.tokensIn,
          result.usage.tokensOut,
          result.usage.reasoningTokens,
          result.usage.retrievalMs,
          result.usage.overheadMs,
          recall,
          JSON.stringify({ status: result.status, depth: result.depth, tools: result.toolOutcomes.map((t) => ({ tool: t.tool, ok: t.ok, summary: t.summary })), evaluation: result.evaluation, error: result.error }),
        );
    } finally {
      ws.close();
    }
  }

  summarize(runId: string): LabSummaryRow[] {
    const rows = this.db.prepare('SELECT * FROM lab_results WHERE run_id = ?').all(runId) as Record<string, number | string | null>[];
    const byCfg = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = r.config_id as string;
      if (!byCfg.has(k)) byCfg.set(k, []);
      byCfg.get(k)!.push(r);
    }
    return [...byCfg.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cfg, rs]) => {
        const byCategory: Record<string, { n: number; success: number }> = {};
        for (const r of rs) {
          const c = (byCategory[r.category as string] ??= { n: 0, success: 0 });
          c.n++;
          c.success += r.success as number;
        }
        const recalls = rs.map((r) => r.retrieval_recall).filter((v): v is number => typeof v === 'number');
        const errored = rs.filter((r) => safeJson<{ status?: string }>(r.details as string, {}).status !== 'completed').length;
        return {
          config: cfg,
          label: LAB_CONFIGS[cfg as keyof typeof LAB_CONFIGS]?.label ?? cfg,
          n: rs.length,
          successRate: mean(rs.map((r) => r.success as number)),
          errorRate: errored / rs.length,
          meanLatencyMs: Math.round(mean(rs.map((r) => r.latency_ms as number))),
          medianLatencyMs: Math.round(median(rs.map((r) => r.latency_ms as number))),
          meanModelCalls: Number(mean(rs.map((r) => r.model_calls as number)).toFixed(2)),
          meanToolCalls: Number(mean(rs.map((r) => r.tool_calls as number)).toFixed(2)),
          meanTokensIn: Math.round(mean(rs.map((r) => r.tokens_in as number))),
          meanTokensOut: Math.round(mean(rs.map((r) => r.tokens_out as number))),
          meanRetrievalMs: Math.round(mean(rs.map((r) => r.retrieval_ms as number))),
          meanOverheadMs: Math.round(mean(rs.map((r) => r.overhead_ms as number))),
          retrievalRecall: recalls.length ? Number(mean(recalls).toFixed(3)) : null,
          byCategory,
        };
      });
  }

  runs(limit = 30) {
    return (this.db.prepare('SELECT * FROM lab_runs ORDER BY created_at DESC LIMIT ?').all(limit) as Record<string, unknown>[]).map((r) => this.runDTO(r));
  }

  run(id: string) {
    const r = this.db.prepare('SELECT * FROM lab_runs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    const results = (this.db.prepare('SELECT * FROM lab_results WHERE run_id = ? ORDER BY task_id, config_id, rep').all(id) as Record<string, unknown>[]).map((x) => ({
      taskId: x.task_id,
      category: x.category,
      config: x.config_id,
      rep: x.rep,
      success: !!x.success,
      answer: x.answer,
      expected: x.expected,
      failure: x.failure,
      latencyMs: x.latency_ms,
      modelCalls: x.model_calls,
      toolCalls: x.tool_calls,
      tokensIn: x.tokens_in,
      tokensOut: x.tokens_out,
      reasoningTokens: x.reasoning_tokens,
      retrievalMs: x.retrieval_ms,
      overheadMs: x.overhead_ms,
      retrievalRecall: x.retrieval_recall,
      details: safeJson(x.details as string, {}),
    }));
    return { ...this.runDTO(r), summary: r.status === 'running' ? this.summarize(id) : safeJson(r.summary as string, this.summarize(id)), results, progress: this.progress.get(id) ?? null };
  }

  private runDTO(r: Record<string, unknown>) {
    return {
      id: r.id as string,
      createdAt: r.created_at as number,
      finishedAt: (r.finished_at as number) ?? null,
      status: r.status as string,
      provider: r.provider as string,
      model: r.model as string,
      modelDigest: (r.model_digest as string) ?? null,
      isFixture: !!r.is_fixture,
      config: safeJson(r.config as string, {}),
      error: (r.error as string) ?? null,
    };
  }

  deleteRun(id: string): boolean {
    if (this.running.has(id)) return false;
    return this.db.prepare('DELETE FROM lab_runs WHERE id = ?').run(id).changes > 0;
  }
}
