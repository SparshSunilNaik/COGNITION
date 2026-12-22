import type {
  Attachment,
  Budget,
  CycleEvent,
  CycleEventInput,
  CycleStatus,
  Depth,
  DepthRequest,
  MessageDTO,
  Subsystems,
  Usage,
} from '@cognition/contracts';
import { assembleContext, extractConstraints, selectMemories, systemPrompt, type SelectedMemory, type TokenEstimator } from '../attention/working-memory.ts';
import { parsePlan, planSchema, plannerMessages, type Plan } from '../executive/planner.ts';
import { rulesPlan } from '../executive/rules-planner.ts';
import { consolidate } from '../memory/consolidation.ts';
import { bindArgs, validateProcedureInput, type ProcedureDef } from '../procedures/registry.ts';
import type { ProviderRegistry } from '../providers/registry.ts';
import { type ChatMessage, FenceEchoFilter, type Provider, ProviderError, describeProviderError } from '../providers/types.ts';
import { evaluateOutcome } from '../reflection/evaluate.ts';
import type { ToolGateway, ToolOutcome } from '../tools/gateway.ts';
import { CognitionError, type Logger, newId, now, safeJson } from '../util.ts';
import type { Workspace } from '../workspace.ts';
import { decideDepth } from './depth.ts';

export interface CycleRequest {
  conversationId: string;
  content: string;
  attachments: Attachment[];
  depth: DepthRequest;
  provider: string;
  model: string;
  /** Laboratory and test overrides. */
  overrides?: {
    subsystems?: Subsystems;
    temperature?: number;
    seed?: number;
    contextTokens?: number;
    budget?: Partial<Budget>;
    consolidationMode?: 'review' | 'explicit-auto' | 'off';
    excludeApprovalTools?: boolean;
    /** Continue an existing objective instead of planning anew. Completed steps are never re-run. */
    resumeObjectiveId?: string;
  };
}

export interface CycleResult {
  cycleId: string;
  status: CycleStatus;
  answer: string;
  depth: Depth | null;
  usage: Usage;
  memoryHits: { id: string; selected: boolean }[];
  toolOutcomes: { tool: string; ok: boolean; summary: string; output: unknown }[];
  evaluation: { verdict: string; retried: boolean } | null;
  error?: { code: string; message: string };
}

export interface KernelDeps {
  providers: ProviderRegistry;
  gateway: ToolGateway;
  estimator: TokenEstimator;
  logger: Logger;
  getSettings: () => {
    subsystems: Subsystems;
    budget: Budget;
    temperature: number;
    contextTokens: number;
    consolidationMode: 'review' | 'explicit-auto' | 'off';
  };
  services: (ws: Workspace) => Record<string, unknown>;
  /** Called (fire-and-forget) after a cycle completes successfully — used for background compression. */
  afterCycle?: (ws: Workspace, req: CycleRequest) => void;
}

type Listener = (e: CycleEvent) => void;

interface LiveCycle {
  ws: Workspace;
  id: string;
  conversationId: string;
  abort: AbortController;
  events: CycleEvent[];
  listeners: Set<Listener>;
  seq: number;
  done: Promise<CycleResult>;
  finished: boolean;
  deadline?: PausableDeadline;
}

/** A deadline that stops counting while the cycle waits for a human decision. */
class PausableDeadline {
  private timer: NodeJS.Timeout | null = null;
  private remaining: number;
  private startedAt = 0;
  private onExpire: () => void;
  constructor(ms: number, onExpire: () => void) {
    this.remaining = ms;
    this.onExpire = onExpire;
    this.resume();
  }
  pause() {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.remaining = Math.max(0, this.remaining - (Date.now() - this.startedAt));
  }
  resume() {
    if (this.timer) return;
    this.startedAt = Date.now();
    this.timer = setTimeout(this.onExpire, this.remaining);
  }
  clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

const zeroUsage = (): Usage => ({ modelCalls: 0, toolCalls: 0, tokensIn: 0, tokensOut: 0, reasoningTokens: 0, inferenceMs: 0, retrievalMs: 0, toolMs: 0, overheadMs: 0, totalMs: 0 });

/** Event types persisted for later inspection. High-frequency stream events are kept only in memory. */
const EPHEMERAL = new Set(['message.delta', 'model.reasoning']);

class BudgetTracker {
  modelCalls = 0;
  toolCalls = 0;
  readonly b: Budget;
  constructor(b: Budget) {
    this.b = b;
  }
  canModelCall(n = 1) {
    return this.modelCalls + n <= this.b.maxModelCalls;
  }
  useModelCall() {
    if (!this.canModelCall()) throw new CognitionError('budget_exhausted', `Model call budget (${this.b.maxModelCalls}) exhausted`);
    this.modelCalls++;
  }
  useToolCall() {
    if (this.toolCalls + 1 > this.b.maxToolCalls) throw new CognitionError('budget_exhausted', `Tool call budget (${this.b.maxToolCalls}) exhausted`);
    this.toolCalls++;
  }
}

/**
 * The cognitive orchestration kernel. Each user turn runs as one bounded *cycle*:
 * constraints → depth → retrieval/attention → (plan → approve → act → verify) → respond →
 * reflect → consolidate. Every phase emits typed events; every cycle has an id, a budget,
 * a deadline, cancellation, explicit status, and a persisted record.
 */
export class Kernel {
  private deps: KernelDeps;
  private live = new Map<string, LiveCycle>();

  constructor(deps: KernelDeps) {
    this.deps = deps;
  }

  activeCycleFor(conversationId: string): string | null {
    for (const c of this.live.values()) if (c.conversationId === conversationId && !c.finished) return c.id;
    return null;
  }

  liveCount(): number {
    return [...this.live.values()].filter((c) => !c.finished).length;
  }

  /** Starts a cycle and returns immediately; progress is delivered through events. */
  start(ws: Workspace, req: CycleRequest): { cycleId: string; userMessage: MessageDTO; assistantMessage: MessageDTO } {
    if (this.activeCycleFor(req.conversationId)) throw new CognitionError('busy', 'A response is already in progress in this conversation');
    const cycleId = newId('cyc');
    const attachmentsMeta = req.attachments.map((a) => ({ name: a.name, mime: a.mime, size: a.size }));
    const userMessage = ws.addMessage({ conversationId: req.conversationId, role: 'user', content: req.content, status: 'complete', cycleId, meta: attachmentsMeta.length ? { attachments: attachmentsMeta } : {} });
    const assistantMessage = ws.addMessage({ conversationId: req.conversationId, role: 'assistant', content: '', status: 'streaming', cycleId, meta: { model: req.model, provider: req.provider } });
    const settings = this.deps.getSettings();
    const subsystems = req.overrides?.subsystems ?? settings.subsystems;
    const budget: Budget = { ...settings.budget, ...(req.overrides?.budget ?? {}) };
    ws.db
      .prepare('INSERT INTO cycles (id, conversation_id, kind, user_message_id, assistant_message_id, status, model, provider, subsystems, budget, started_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(cycleId, req.conversationId, 'message', userMessage.id, assistantMessage.id, 'running', req.model, req.provider, JSON.stringify(subsystems), JSON.stringify(budget), now());
    const live: LiveCycle = {
      ws,
      id: cycleId,
      conversationId: req.conversationId,
      abort: new AbortController(),
      events: [],
      listeners: new Set(),
      seq: 0,
      done: Promise.resolve(null as unknown as CycleResult),
      finished: false,
    };
    this.live.set(cycleId, live);
    live.done = this.run(live, req, { userMessage, assistantMessage, subsystems, budget })
      .catch((err) => this.abandon(live, err))
      .finally(() => {
        live.finished = true;
        // Keep the in-memory event log briefly so late subscribers can replay deltas.
        setTimeout(() => this.live.delete(cycleId), 60_000).unref();
      });
    return { cycleId, userMessage, assistantMessage };
  }

  /** Runs a cycle to completion (laboratory and tests). */
  async runToCompletion(ws: Workspace, req: CycleRequest): Promise<CycleResult> {
    const { cycleId } = this.start(ws, req);
    return this.live.get(cycleId)!.done;
  }

  cancel(ws: Workspace, cycleId: string, reason = 'Stopped by user'): boolean {
    const c = this.live.get(cycleId);
    if (!c || c.ws !== ws || c.finished) return false;
    c.abort.abort(new CognitionError('cancelled', reason));
    return true;
  }

  /**
   * Subscribes to a cycle's events after `afterSeq`. Replays from memory (live) or the database
   * (finished). Returns `null` if the cycle does not exist in this workspace.
   */
  subscribe(ws: Workspace, cycleId: string, afterSeq: number, listener: Listener): { unsubscribe: () => void; finished: boolean } | null {
    const c = this.live.get(cycleId);
    if (c && c.ws === ws) {
      for (const e of c.events) if (e.seq > afterSeq) listener(e);
      if (c.finished) return { unsubscribe: () => {}, finished: true };
      c.listeners.add(listener);
      return { unsubscribe: () => c.listeners.delete(listener), finished: false };
    }
    const row = ws.db.prepare('SELECT status FROM cycles WHERE id = ?').get(cycleId) as { status: string } | undefined;
    if (!row) return null;
    const rows = ws.db.prepare('SELECT data FROM cycle_events WHERE cycle_id = ? AND seq > ? ORDER BY seq').all(cycleId, afterSeq) as { data: string }[];
    for (const r of rows) listener(JSON.parse(r.data));
    return { unsubscribe: () => {}, finished: true };
  }

  private emit(c: LiveCycle, e: CycleEventInput): CycleEvent {
    const ev = { ...e, seq: ++c.seq, at: now(), cycleId: c.id } as CycleEvent;
    c.events.push(ev);
    if (!EPHEMERAL.has(ev.type)) {
      try {
        c.ws.db.prepare('INSERT INTO cycle_events (cycle_id, seq, type, at, data) VALUES (?,?,?,?,?)').run(c.id, ev.seq, ev.type, ev.at, JSON.stringify(ev));
      } catch (err) {
        this.deps.logger.warn('event persist failed', { cycleId: c.id, type: ev.type, err: (err as Error).message });
      }
    }
    for (const l of c.listeners) {
      try {
        l(ev);
      } catch {
        /* a broken subscriber must not break the cycle */
      }
    }
    return ev;
  }

  private async run(
    c: LiveCycle,
    req: CycleRequest,
    ctx: { userMessage: MessageDTO; assistantMessage: MessageDTO; subsystems: Subsystems; budget: Budget },
  ): Promise<CycleResult> {
    const { ws } = c;
    const t0 = performance.now();
    const usage = zeroUsage();
    const settings = this.deps.getSettings();
    const subs = ctx.subsystems;
    const budget = new BudgetTracker(ctx.budget);
    const signal = c.abort.signal;
    // The deadline pauses while waiting for a human approval decision (which has its own expiry).
    const deadline = new PausableDeadline(ctx.budget.deadlineMs, () => c.abort.abort(new CognitionError('deadline', `The response took longer than the ${Math.round(ctx.budget.deadlineMs / 1000)}s limit`)));
    c.deadline = deadline;
    const msgId = ctx.assistantMessage.id;
    let answer = '';
    let depth: Depth | null = null;
    let memoryHits: { id: string; selected: boolean }[] = [];
    let selected: SelectedMemory[] = [];
    const toolOutcomes: (ToolOutcome & { tool: string; args: Record<string, unknown> })[] = [];
    let evaluation: { verdict: 'pass' | 'warn' | 'fail'; retried: boolean; notes: string[] } | null = null;
    let reasoningMs = 0;
    let planGoal: string | null = null;
    const services = { ...this.deps.services(ws), memory: ws.memory, retriever: ws.retriever };
    const temperature = req.overrides?.temperature ?? settings.temperature;
    const contextTokens = req.overrides?.contextTokens ?? settings.contextTokens;
    const consolidationMode = req.overrides?.consolidationMode ?? settings.consolidationMode;

    // Persist streamed text periodically so a crash or reload loses at most a moment of output.
    let lastFlush = 0;
    const flush = (force = false) => {
      const t = Date.now();
      if (!force && t - lastFlush < 300) return;
      lastFlush = t;
      ws.updateMessage(msgId, { content: answer });
    };

    let provider: Provider;
    try {
      provider = this.deps.providers.get(req.provider);
    } catch {
      provider = null as unknown as Provider;
    }

    const setStatus = (s: CycleStatus) => ws.db.prepare('UPDATE cycles SET status = ? WHERE id = ?').run(s, c.id);

    /** One streamed model call, fully accounted. */
    const callModel = async (
      purpose: 'plan' | 'respond' | 'summarize' | 'retry',
      messages: ChatMessage[],
      opts: { format?: Record<string, unknown>; stream: boolean; maxTokens?: number },
    ): Promise<string> => {
      if (!provider) throw new ProviderError('unreachable', `Provider “${req.provider}” is not configured`);
      budget.useModelCall();
      this.emit(c, { type: 'model.started', purpose, model: req.model });
      const started = performance.now();
      let reasoning = 0;
      let lastReasoningEmit = 0;
      let firstText = 0;
      let text = '';
      const echo = new FenceEchoFilter();
      const emitVisible = (t: string) => {
        if (!t) return;
        answer += t;
        this.emit(c, { type: 'message.delta', messageId: msgId, text: t });
        flush();
      };
      const promptChars = messages.reduce((n, m) => n + m.content.length, 0);
      for await (const chunk of provider.chat({
        model: req.model,
        messages,
        temperature,
        seed: req.overrides?.seed,
        maxTokens: opts.maxTokens ?? ctx.budget.maxOutputTokens,
        contextTokens,
        format: opts.format,
        signal,
      })) {
        if (chunk.type === 'reasoning') {
          reasoning += chunk.tokens;
          const t = Date.now();
          if (t - lastReasoningEmit > 250) {
            lastReasoningEmit = t;
            this.emit(c, { type: 'model.reasoning', tokens: reasoning });
          }
        } else if (chunk.type === 'text') {
          if (!firstText) firstText = performance.now();
          text += chunk.text;
          if (opts.stream) emitVisible(echo.push(chunk.text));
        } else if (chunk.type === 'reset') {
          text = '';
          if (opts.stream) {
            answer = '';
            flush(true);
            this.emit(c, { type: 'message.reset', messageId: msgId, reason: 'Discarded leaked reasoning text' });
          }
        } else if (chunk.type === 'done') {
          if (opts.stream) emitVisible(echo.flush());
          const ms = Math.round(performance.now() - started);
          usage.modelCalls++;
          usage.tokensIn += chunk.usage.promptTokens;
          usage.tokensOut += chunk.usage.completionTokens;
          usage.reasoningTokens += chunk.usage.reasoningTokens || reasoning;
          usage.inferenceMs += ms;
          if (firstText && purpose !== 'plan') reasoningMs += Math.round(firstText - started);
          if (!chunk.usage.estimated) this.deps.estimator.calibrate(req.model, promptChars, chunk.usage.promptTokens);
          this.emit(c, { type: 'model.completed', purpose, tokensIn: chunk.usage.promptTokens, tokensOut: chunk.usage.completionTokens, reasoningTokens: chunk.usage.reasoningTokens || reasoning, ms });
        }
      }
      return text;
    };

    const est = (s: string) => this.deps.estimator.estimate(s, req.model);

    try {
      this.emit(c, { type: 'cycle.started', conversationId: req.conversationId, model: req.model, provider: req.provider, subsystems: subs as unknown as Record<string, boolean> });
      if (!provider) throw new ProviderError('unreachable', `Provider “${req.provider}” is not configured`);

      // 1–2. Objective & constraints: standing instructions are pinned so compression can never drop them.
      // Resume turns are system-generated: never mine them for user instructions or facts.
      const systemTurn = !!req.overrides?.resumeObjectiveId;
      if (subs.attention && !systemTurn) {
        const found = extractConstraints(req.content);
        if (found.length) ws.addConstraints(req.conversationId, found, ctx.userMessage.id);
      }
      const constraints = subs.attention ? ws.activeConstraints(req.conversationId).map((x) => x.text) : [];
      if (constraints.length) this.emit(c, { type: 'constraints.updated', constraints });

      // 5. Depth (decided early so retrieval can be skipped for trivial turns).
      const d = decideDepth(req.content, req.depth, subs);
      depth = d.depth;
      ws.db.prepare('UPDATE cycles SET depth = ?, depth_reason = ? WHERE id = ?').run(d.depth, d.reason, c.id);
      this.emit(c, { type: 'depth.decided', depth: d.depth, reason: d.reason, requested: req.depth });

      // 3–4. Retrieval and attention.
      if (subs.memory && depth !== 'direct') {
        const rt = performance.now();
        const res = await ws.retriever.search(req.content, { limit: 12, signal });
        const sel = selectMemories(res.candidates, {
          budgetTokens: Math.floor(contextTokens * 0.2),
          maxItems: 6,
          includeSensitive: /\b(sensitive|private|password|medical|address)\b/i.test(req.content),
          estimate: est,
        });
        selected = sel.selected;
        memoryHits = sel.hits.map((h) => ({ id: h.id, selected: h.selected }));
        usage.retrievalMs += Math.round(performance.now() - rt);
        this.emit(c, { type: 'memory.retrieved', mode: res.mode, ms: Math.round(performance.now() - rt), hits: sel.hits, degraded: res.degraded });
      }

      // 6–9 (resume). Continue a persisted objective: only steps that have not succeeded run again.
      const resumeId = req.overrides?.resumeObjectiveId;
      if (resumeId) {
        const objective = ws.objectives.get(resumeId);
        if (!objective) throw new CognitionError('not_found', 'That objective no longer exists');
        if (!ws.objectives.transition(resumeId, 'active')) throw new CognitionError('invalid_state', `An objective that is ${objective.status} cannot be resumed`);
        planGoal = objective.title;
        ws.db.prepare('UPDATE objectives SET cycle_id = ? WHERE id = ?').run(c.id, resumeId);
        this.emit(c, { type: 'plan.created', objectiveId: objective.id, title: objective.title, steps: objective.steps, source: 'resume' });
        for (const step of objective.steps) {
          if (step.status === 'succeeded') {
            toolOutcomes.push({ ok: true, executionId: null, output: step.result, summary: 'completed earlier', ms: 0, reused: true, tool: step.tool ?? 'none', args: step.args });
            continue;
          }
          if (signal.aborted) throw signal.reason;
          const st = ws.objectives.status(resumeId);
          if (st === 'paused' || st === 'cancelled') break;
          budget.useToolCall();
          const full = ws.objectives.step(step.id)!;
          ws.objectives.updateStep(step.id, { status: 'running', incrementAttempt: true });
          this.emit(c, { type: 'step.updated', stepId: step.id, status: 'running' });
          const outcome = await this.executeStep(c, ws, full, services, req, ctx.budget, setStatus, resumeId);
          usage.toolCalls += outcome.reused ? 0 : 1;
          usage.toolMs += outcome.ms;
          toolOutcomes.push({ ...outcome, tool: step.tool ?? 'none', args: step.args });
          const status = outcome.ok ? 'succeeded' : outcome.error?.code === 'denied' ? 'denied' : 'failed';
          ws.objectives.updateStep(step.id, { status, result: outcome.output, error: outcome.error?.message ?? null });
          this.emit(c, { type: 'step.updated', stepId: step.id, status, detail: outcome.summary });
        }
        const done = ws.objectives.get(resumeId)!;
        if (ws.objectives.status(resumeId) === 'active') ws.objectives.transition(resumeId, done.steps.every((s) => s.status === 'succeeded') ? 'completed' : 'failed');
      }

      // 6–9. Plan, authorise, act, verify each step.
      if (!resumeId && depth === 'deliberate' && subs.planning && subs.tools) {
        let usable = this.deps.gateway.usable({ services, principal: ws.kind });
        if (req.overrides?.excludeApprovalTools) usable = usable.filter((t) => t.approval !== 'always');
        const procs = ws.procedures.active().filter((p) => p.permissions.every((perm) => usable.some((u) => u.name === perm)));
        const names = [...usable.map((t) => t.name), ...procs.map((p) => `procedure:${p.id}`)];
        // Deterministic fast path first: unambiguous requests need no model call to plan.
        let plan: Plan | null = names.length ? rulesPlan(req.content, new Set(names), ctx.budget.maxPlanSteps) : null;
        const planSource: 'rules' | 'model' = plan ? 'rules' : 'model';
        if (!plan && names.length && budget.canModelCall(2)) {
          const history = ws.history(req.conversationId).filter((m) => m.id !== ctx.userMessage.id);
          const recent = history.slice(-2).map((m) => `${m.role}: ${m.content.slice(0, 200)}`).join(' | ');
          const raw = await callModel('plan', plannerMessages({ request: req.content, tools: usable, procedures: procs, maxSteps: ctx.budget.maxPlanSteps, recent }), {
            format: planSchema(names, ctx.budget.maxPlanSteps),
            stream: false,
            maxTokens: 1024,
          });
          const parsed = parsePlan(raw, new Set(names), ctx.budget.maxPlanSteps);
          if (!parsed.plan) this.emit(c, { type: 'plan.rejected', reason: parsed.error ?? 'Invalid plan' });
          else {
            plan = parsed.plan;
            if (parsed.dropped.length) this.emit(c, { type: 'plan.rejected', reason: `Removed unknown tools from plan: ${parsed.dropped.join(', ')}` });
          }
        }
        if (plan && plan.steps.length) {
          planGoal = plan.goal;
          const objective = ws.objectives.create({ conversationId: req.conversationId, cycleId: c.id, title: plan.goal, constraints, steps: plan.steps });
          this.emit(c, { type: 'plan.created', objectiveId: objective.id, title: objective.title, steps: objective.steps, source: planSource });
          for (const step of objective.steps) {
            const st = ws.objectives.status(objective.id);
            if (st === 'paused' || st === 'cancelled') {
              this.emit(c, { type: 'step.updated', stepId: step.id, status: st === 'paused' ? 'pending' : 'cancelled', detail: `Objective ${st}` });
              continue;
            }
            if (signal.aborted) throw signal.reason;
            budget.useToolCall();
            const full = ws.objectives.step(step.id)!;
            ws.objectives.updateStep(step.id, { status: 'running', incrementAttempt: true });
            this.emit(c, { type: 'step.updated', stepId: step.id, status: 'running' });
            const outcome = await this.executeStep(c, ws, full, services, req, ctx.budget, setStatus, objective.id);
            usage.toolCalls += outcome.reused ? 0 : 1;
            usage.toolMs += outcome.ms;
            toolOutcomes.push({ ...outcome, tool: step.tool ?? 'none', args: step.args });
            const status = outcome.ok ? 'succeeded' : outcome.error?.code === 'denied' ? 'denied' : 'failed';
            ws.objectives.updateStep(step.id, { status, result: outcome.output, error: outcome.error?.message ?? null });
            this.emit(c, { type: 'step.updated', stepId: step.id, status, detail: outcome.summary });
          }
          const finalSteps = ws.objectives.get(objective.id)!.steps;
          const cur = ws.objectives.status(objective.id);
          if (cur === 'active' || cur === 'awaiting_approval') {
            ws.objectives.transition(objective.id, finalSteps.every((s) => s.status === 'succeeded') ? 'completed' : 'failed');
          }
        }
      }

      // 10–11. Assemble working memory and respond.
      const summary = subs.attention && subs.compression ? ws.latestSummary(req.conversationId) : null;
      const history = ws.history(req.conversationId).filter((m) => m.id !== ctx.userMessage.id);
      const visibleTools = this.deps.gateway.visible({ services, principal: ws.kind }).filter((t) => t.enabled && t.available).map((t) => t.name);
      const assembled = assembleContext({
        system: systemPrompt({ guest: ws.kind === 'guest', tools: visibleTools }),
        constraints,
        memories: selected,
        toolResults: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, output: o.ok ? o.output : { error: o.error?.message } })),
        attachments: req.attachments.map((a) => ({ name: a.name, text: a.text })),
        summary,
        history,
        current: req.content,
        contextTokens,
        reserveOutput: Math.min(ctx.budget.maxOutputTokens, Math.floor(contextTokens / 3)),
        strategy: subs.attention ? 'attention' : 'recency',
        estimate: est,
      });
      ws.db.prepare('INSERT OR REPLACE INTO context_records (cycle_id, record) VALUES (?, ?)').run(
        c.id,
        JSON.stringify({ tokens: assembled.tokens, budget: assembled.budget, items: assembled.items, strategy: subs.attention ? 'attention' : 'recency', ratio: this.deps.estimator.ratio(req.model) }),
      );
      this.emit(c, {
        type: 'context.assembled',
        tokens: assembled.tokens,
        budget: assembled.budget,
        messagesIncluded: assembled.messagesIncluded,
        messagesTotal: assembled.messagesTotal,
        summaryVersion: assembled.summaryVersion,
        memories: selected.length,
      });
      await callModel('respond', assembled.messages, { stream: true });

      // 12. Reflection: deterministic verification with at most one corrective retry.
      if (subs.reflection) {
        const evalInput = {
          question: req.content,
          answer,
          toolOutcomes: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, output: o.output, summary: o.summary, errorCode: o.error?.code })),
          constraints,
          memoriesUsed: selected.map((s) => ({ content: s.memory.content })),
        };
        let ev = evaluateOutcome(evalInput);
        let retried = false;
        const corrections = ev.checks.filter((k) => !k.ok && k.severity === 'fail' && k.correction).map((k) => k.correction!);
        if (ev.verdict === 'fail' && corrections.length && budget.canModelCall()) {
          retried = true;
          const draft = answer;
          answer = '';
          this.emit(c, { type: 'message.reset', messageId: msgId, reason: 'Reflection found a verifiable error; regenerating once' });
          await callModel(
            'retry',
            [
              ...assembled.messages,
              { role: 'assistant', content: draft },
              { role: 'user', content: `Verification of your previous answer failed:\n${corrections.map((x) => `- ${x}`).join('\n')}\nRewrite the complete answer to the original request, fixing these issues. Do not mention this verification.` },
            ],
            { stream: true },
          );
          ev = evaluateOutcome({ ...evalInput, answer });
        }
        evaluation = { verdict: ev.verdict, retried, notes: ev.checks.filter((k) => !k.ok).map((k) => `${k.name}: ${k.detail}`) };
        this.emit(c, { type: 'evaluation.completed', verdict: ev.verdict, checks: ev.checks.map(({ name, ok, detail }) => ({ name, ok, detail })), retried });
      }

      flush(true);
      const meta: MessageDTO['meta'] = {
        model: req.model,
        provider: req.provider,
        depth: depth ?? undefined,
        memoryRefs: selected.map((s) => ({ id: s.memory.id, title: s.memory.title, kind: s.memory.kind })),
        tools: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, summary: o.summary })),
        evaluation: evaluation ? { verdict: evaluation.verdict, notes: evaluation.notes } : undefined,
        reasoningMs: reasoningMs || undefined,
      };

      // Consolidation of eligible experience.
      if (subs.consolidation) {
        const res = consolidate(
          {
            principal: ws.kind,
            mode: consolidationMode,
            conversationId: req.conversationId,
            cycleId: c.id,
            userText: req.overrides?.resumeObjectiveId ? '' : req.content,
            depth: depth ?? 'direct',
            planGoal,
            toolOutcomes: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, summary: o.summary, executionId: o.executionId, args: o.args })),
            verdict: evaluation?.verdict ?? null,
          },
          ws.memory,
          ws.procedures,
        );
        this.emit(c, { type: 'consolidation.completed', ...res });
      }

      usage.totalMs = Math.round(performance.now() - t0);
      usage.overheadMs = Math.max(0, usage.totalMs - usage.inferenceMs - usage.toolMs);
      meta.usage = usage;
      ws.updateMessage(msgId, { content: answer, status: 'complete', meta });
      this.emit(c, { type: 'message.completed', messageId: msgId, status: 'complete' });
      this.finishCycle(ws, c.id, 'completed', usage);
      this.emit(c, { type: 'cycle.completed', usage });
      if (subs.compression && subs.attention && this.deps.afterCycle) {
        try {
          this.deps.afterCycle(ws, req);
        } catch {
          /* background maintenance must never affect the completed cycle */
        }
      }
      return {
        cycleId: c.id,
        status: 'completed',
        answer,
        depth,
        usage,
        memoryHits,
        toolOutcomes: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, summary: o.summary, output: o.output })),
        evaluation: evaluation ? { verdict: evaluation.verdict, retried: evaluation.retried } : null,
      };
    } catch (raw) {
      const err = signal.aborted && !(raw instanceof ProviderError && raw.code !== 'cancelled') ? signal.reason : raw;
      usage.totalMs = Math.round(performance.now() - t0);
      usage.overheadMs = Math.max(0, usage.totalMs - usage.inferenceMs - usage.toolMs);
      const cancelled = err instanceof CognitionError && err.code === 'cancelled';
      let code = 'internal_error';
      let message = 'Something went wrong while generating this response.';
      if (err instanceof ProviderError) {
        code = `provider_${err.code}`;
        message = describeProviderError(err, provider?.label ?? req.provider, req.model);
      } else if (err instanceof CognitionError) {
        code = err.code;
        message = err.message;
      } else {
        this.deps.logger.error('cycle failed', { cycleId: c.id, err: (err as Error)?.stack ?? String(err) });
      }
      flush(true);
      const status = cancelled ? 'cancelled' : 'error';
      ws.updateMessage(msgId, {
        content: answer,
        status,
        meta: { model: req.model, provider: req.provider, depth: depth ?? undefined, usage, error: cancelled ? undefined : { code, message }, tools: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, summary: o.summary })) },
      });
      ws.db.prepare("UPDATE objectives SET status = 'interrupted', updated_at = ? WHERE cycle_id = ? AND status IN ('active','awaiting_approval')").run(now(), c.id);
      ws.db.prepare("UPDATE plan_steps SET status = 'cancelled', ended_at = ? WHERE status IN ('pending','running','awaiting_approval') AND objective_id IN (SELECT id FROM objectives WHERE cycle_id = ?)").run(now(), c.id);
      this.emit(c, { type: 'message.completed', messageId: msgId, status });
      if (cancelled) {
        this.finishCycle(ws, c.id, 'cancelled', usage);
        this.emit(c, { type: 'cycle.cancelled', reason: (err as Error).message, usage });
      } else {
        this.finishCycle(ws, c.id, 'failed', usage, { code, message });
        this.emit(c, { type: 'cycle.failed', error: { code, message }, usage });
      }
      return {
        cycleId: c.id,
        status: cancelled ? 'cancelled' : 'failed',
        answer,
        depth,
        usage,
        memoryHits,
        toolOutcomes: toolOutcomes.map((o) => ({ tool: o.tool, ok: o.ok, summary: o.summary, output: o.output })),
        evaluation: null,
        error: { code, message },
      };
    } finally {
      deadline.clear();
    }
  }

  /** Last resort when a cycle cannot even record its own failure (e.g. its workspace was destroyed mid-flight). */
  private abandon(c: LiveCycle, err: unknown): CycleResult {
    this.deps.logger.warn('cycle abandoned', { cycleId: c.id, err: (err as Error)?.message ?? String(err) });
    const usage = zeroUsage();
    const reason = c.abort.signal.reason;
    const cancelled = reason instanceof CognitionError && reason.code === 'cancelled';
    const error = { code: 'internal_error', message: 'This response could not be completed.' };
    if (!c.events.some((e) => e.type === 'cycle.completed' || e.type === 'cycle.failed' || e.type === 'cycle.cancelled')) {
      this.emit(c, cancelled ? { type: 'cycle.cancelled', reason: reason.message, usage } : { type: 'cycle.failed', error, usage });
    }
    return { cycleId: c.id, status: cancelled ? 'cancelled' : 'failed', answer: '', depth: null, usage, memoryHits: [], toolOutcomes: [], evaluation: null, error: cancelled ? undefined : error };
  }

  private finishCycle(ws: Workspace, id: string, status: CycleStatus, usage: Usage, error?: { code: string; message: string }) {
    ws.db.prepare('UPDATE cycles SET status = ?, usage = ?, error = ?, ended_at = ? WHERE id = ?').run(status, JSON.stringify(usage), error ? JSON.stringify(error) : null, now(), id);
  }

  private async executeStep(
    c: LiveCycle,
    ws: Workspace,
    step: { id: string; tool: string | null; args: Record<string, unknown>; idempotencyKey: string },
    services: Record<string, unknown>,
    req: CycleRequest,
    budget: Budget,
    setStatus: (s: CycleStatus) => void,
    objectiveId: string,
  ): Promise<ToolOutcome> {
    const hooks = {
      onApprovalRequested: (a: import('@cognition/contracts').ApprovalDTO) => {
        c.deadline?.pause();
        setStatus('awaiting_approval');
        if (ws.objectives.status(objectiveId) === 'active') ws.objectives.transition(objectiveId, 'awaiting_approval');
        ws.objectives.updateStep(step.id, { status: 'awaiting_approval' });
        this.emit(c, { type: 'step.updated', stepId: step.id, status: 'awaiting_approval' });
        this.emit(c, { type: 'approval.requested', approval: a });
      },
      onApprovalResolved: (id: string, d: 'approved' | 'denied' | 'expired') => {
        c.deadline?.resume();
        setStatus('running');
        // A decision must not undo a pause or cancellation made while the approval was pending.
        if (ws.objectives.status(objectiveId) === 'awaiting_approval') ws.objectives.transition(objectiveId, 'active');
        this.emit(c, { type: 'approval.resolved', approvalId: id, decision: d });
      },
      onStarted: (executionId: string, tool: string, args: Record<string, unknown>) => this.emit(c, { type: 'tool.started', executionId, tool, args }),
    };
    const toolCtx = { db: ws.db, principal: ws.kind, workspaceId: ws.id, cycleId: c.id, signal: c.abort.signal, services, userText: req.content };
    const opts = { approvalTimeoutMs: budget.approvalTimeoutMs };
    if (step.tool?.startsWith('procedure:')) {
      return this.runProcedure(c, ws, step.tool.slice(10), step.args, toolCtx, hooks, opts, step.idempotencyKey);
    }
    const outcome = await this.deps.gateway.execute({ tool: step.tool ?? '', args: step.args, stepId: step.id, idempotencyKey: step.idempotencyKey }, toolCtx, hooks, opts);
    this.emit(c, { type: 'tool.completed', executionId: outcome.executionId ?? '', tool: step.tool ?? '', ok: outcome.ok, summary: outcome.summary, ms: outcome.ms });
    return outcome;
  }

  /** Runs a stored procedure. Each inner call passes through the gateway with the caller's own authority. */
  async runProcedure(
    c: LiveCycle | null,
    ws: Workspace,
    id: string,
    rawInput: Record<string, unknown>,
    toolCtx: Parameters<ToolGateway['execute']>[1],
    hooks: Parameters<ToolGateway['execute']>[2],
    opts: { approvalTimeoutMs: number },
    idempotencyKey?: string,
  ): Promise<ToolOutcome> {
    const t0 = performance.now();
    const def: ProcedureDef | null = ws.procedures.get(id);
    if (!def) return { ok: false, executionId: null, output: null, summary: `Unknown procedure ${id}`, error: { code: 'unknown_procedure', message: `Unknown procedure ${id}` }, ms: 0, reused: false };
    const v = validateProcedureInput(def, rawInput);
    if (!v.ok) return { ok: false, executionId: null, output: null, summary: v.error, error: { code: 'invalid_args', message: v.error }, ms: 0, reused: false };
    const runId = ws.procedures.recordRun(def, toolCtx.cycleId, v.value);
    const outputs: unknown[] = [];
    let last: ToolOutcome | null = null;
    for (const [i, s] of def.steps.entries()) {
      if (!def.permissions.includes(s.tool)) {
        ws.procedures.finishRun(runId, 'failed', outputs, `Undeclared tool ${s.tool}`);
        return { ok: false, executionId: null, output: null, summary: 'Procedure attempted an undeclared tool', error: { code: 'forbidden', message: `Undeclared tool ${s.tool}` }, ms: 0, reused: false };
      }
      last = await this.deps.gateway.execute({ tool: s.tool, args: bindArgs(s.args, v.value), idempotencyKey: idempotencyKey ? `${idempotencyKey}:${i}` : null }, toolCtx, hooks, opts);
      if (c) this.emit(c, { type: 'tool.completed', executionId: last.executionId ?? '', tool: s.tool, ok: last.ok, summary: last.summary, ms: last.ms });
      outputs.push(last.output);
      if (!last.ok && def.failureBehaviour === 'stop') break;
    }
    const ok = !!last?.ok;
    const output = outputs.length === 1 ? outputs[0] : { steps: outputs };
    ws.procedures.finishRun(runId, ok ? 'succeeded' : 'failed', output, last?.error?.message);
    return { ok, executionId: last?.executionId ?? null, output, summary: `${def.name}: ${last?.summary ?? 'no steps'}`, error: last?.error, ms: Math.round(performance.now() - t0), reused: false };
  }

  cycleDetail(ws: Workspace, id: string) {
    const row = ws.db.prepare('SELECT * FROM cycles WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const events = (ws.db.prepare('SELECT data FROM cycle_events WHERE cycle_id = ? ORDER BY seq').all(id) as { data: string }[]).map((r) => JSON.parse(r.data));
    const context = safeJson((ws.db.prepare('SELECT record FROM context_records WHERE cycle_id = ?').get(id) as { record: string } | undefined)?.record, null);
    return {
      id,
      conversationId: row.conversation_id,
      status: row.status,
      depth: row.depth,
      depthReason: row.depth_reason,
      model: row.model,
      provider: row.provider,
      subsystems: safeJson(row.subsystems as string, {}),
      budget: safeJson(row.budget as string, {}),
      usage: safeJson(row.usage as string, null),
      error: safeJson(row.error as string, null),
      startedAt: row.started_at,
      endedAt: row.ended_at,
      live: this.live.has(id) && !this.live.get(id)!.finished,
      events,
      context,
    };
  }
}
