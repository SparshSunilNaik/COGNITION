/**
 * The demonstration's simulated backend.
 *
 * COGNITION's real web client talks to its server through `fetch('/api/…')` and an `EventSource` per
 * cognitive cycle. In the demonstration both are answered here, inside the page: nothing is sent to
 * any server — not GitHub, not localhost, not the owner's computer. State lives in memory only and is
 * gone when the page is closed or reloaded.
 *
 * Responses come from two sources, and the interface labels which is which:
 *   - recordings of a real COGNITION run with qwen3:4b (site/scripts/record-demo.ts), replayed faster
 *     than real time — the instrument margin shows "qwen3:4b (recorded)" and the original timings;
 *   - the browser-local kernel (kernel.ts): COGNITION's real depth decision, rules planner, calculator
 *     and approval flow, with fixed answer wording — labelled "scripted (demo)".
 */
import recording from './recording.json';
import lab from './lab.json';
import { scriptCycle, searchMemories, usage as emptyUsage, type Beat, type DemoMemory } from './kernel.ts';

type Json = any; // recorded API payloads; their shapes are the server's own DTOs
type Ev = Record<string, Json>;

const rec = recording as Json;
const VERSION = '0.9.0-rc.2';
const RECORDED_MODEL = `${rec.model} (recorded)`;

// ── ids ──────────────────────────────────────────────────────────────────────
let seq = 0;
const newId = (p: string) => `${p}_demo${Date.now().toString(36)}${(++seq).toString(36).padStart(3, '0')}`;

// ── state (in memory only) ──────────────────────────────────────────────────
interface Conversation {
  id: string;
  title: string;
  model: string;
  provider: string;
  createdAt: number;
  updatedAt: number;
  messages: Json[];
}
interface Cycle {
  id: string;
  conversationId: string;
  row: Json;
  detail: Json;
  log: Ev[];
  subscribers: Set<DemoEventSource>;
  done: boolean;
  cancel?: () => void;
  approval?: { dto: Json; decide: (d: 'approve' | 'deny') => void };
}

const conversations = new Map<string, Conversation>();
const cycles = new Map<string, Cycle>();
const isColourMemory = (m: Json) => /ultramarine/i.test(`${m.title} ${m.content}`);
const allRecordedMemories: Json[] = rec.snapshots['/api/memories?status=all&limit=200'].items.map((m: Json) => ({ ...(rec.snapshots[`/api/memories/${m.id}`] ?? m) }));
let memories: Json[] = allRecordedMemories.filter((m) => !isColourMemory(m));
const executions: Json[] = [];
const objectives: Json[] = [];

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?]+$/, '')
    .trim();

// ── recorded scenarios ──────────────────────────────────────────────────────
interface Scenario {
  prompt: string;
  decision: 'approve' | 'deny' | null;
  conversationId: string;
  cycleId: string;
  events: { t: number; e: Ev }[];
  messages: Json[];
  cycle: Json;
}
const scenarios = rec.scenarios as Scenario[];
const byPrompt = new Map<string, Scenario[]>();
for (const s of scenarios) byPrompt.set(norm(s.prompt), [...(byPrompt.get(norm(s.prompt)) ?? []), s]);

/** A recording is replayed only when the visitor's demo state matches the state it was recorded in. */
function recordedFor(text: string): Scenario[] | null {
  const list = byPrompt.get(norm(text));
  if (!list) return null;
  const has = (re: RegExp) => memories.some((m) => m.status === 'active' && re.test(`${m.title} ${m.content}`));
  if (/favourite colour\?$/.test(norm(text) + '?') && !/^remember/.test(norm(text)) && !has(/ultramarine/i)) return null;
  if (/cargo bike/.test(norm(text)) && !has(/helios/i)) return null;
  return list;
}

/** Seed the conversation history with the recorded conversations, so ⌘K, Immersion and Architect have content. */
function seed() {
  const base = Date.now() - 60 * 60 * 1000;
  scenarios.forEach((s, i) => {
    const created = base + i * 4 * 60 * 1000;
    const shift = created - s.messages[0].createdAt;
    const title = s.decision === 'deny' ? 'Remember my favourite colour (declined)' : s.decision === 'approve' ? 'Remember my favourite colour (approved)' : s.prompt.length > 54 ? `${s.prompt.slice(0, 52)}…` : s.prompt;
    const msgs = s.messages.map((m) => ({ ...m, createdAt: m.createdAt + shift, meta: m.role === 'assistant' ? { ...m.meta, model: RECORDED_MODEL } : m.meta }));
    conversations.set(s.conversationId, { id: s.conversationId, title, model: rec.model, provider: 'ollama', createdAt: created, updatedAt: created + (s.cycle.usage?.totalMs ?? 0), messages: msgs });
    const detail = { ...s.cycle, model: RECORDED_MODEL, startedAt: s.cycle.startedAt + shift, endedAt: (s.cycle.endedAt ?? s.cycle.startedAt) + shift };
    cycles.set(s.cycleId, { id: s.cycleId, conversationId: s.conversationId, row: rowOf(detail), detail, log: [], subscribers: new Set(), done: true });
  });
  for (const o of rec.snapshots['/api/objectives']) objectives.push(o);
  for (const e of rec.snapshots['/api/tool-executions']) executions.push(e);
}

function rowOf(d: Json) {
  const { id, conversationId, status, depth, depthReason, model, provider, usage, error, startedAt, endedAt } = d;
  return { id, conversationId, status, depth, depthReason, model, provider, usage, error, startedAt, endedAt };
}

function convDTO(c: Conversation) {
  const last = c.messages.at(-1);
  return { id: c.id, title: c.title, model: c.model, provider: c.provider, createdAt: c.createdAt, updatedAt: c.updatedAt, messageCount: c.messages.length, preview: (c.messages.find((m) => m.role === 'user')?.content ?? last?.content ?? '').slice(0, 140) };
}

// ── the event stream ────────────────────────────────────────────────────────
/** Stand-in for EventSource on /api/… URLs. Delivers a cycle's backlog, then its live events. */
export class DemoEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 0;
  url: string;
  withCredentials = false;
  onerror: ((e: Event) => void) | null = null;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  private cycle: Cycle | undefined;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    const m = /\/api\/cycles\/([^/?]+)\/events/.exec(new URL(this.url, location.href).pathname);
    this.cycle = m ? cycles.get(m[1]) : undefined;
    queueMicrotask(() => {
      if (this.readyState === 2) return;
      if (!this.cycle) {
        // Lab runs and unknown streams: nothing is live in the demonstration.
        return;
      }
      this.readyState = 1;
      for (const e of this.cycle.log) this.deliver(e);
      if (this.cycle.done) return;
      this.cycle.subscribers.add(this);
    });
  }
  deliver(e: Ev) {
    if (this.readyState !== 1) return;
    this.dispatchEvent(new MessageEvent(e.type, { data: JSON.stringify(e) }));
  }
  close() {
    this.readyState = 2;
    this.cycle?.subscribers.delete(this);
  }
}

function emit(c: Cycle, e: Ev) {
  const full = { ...e, seq: c.log.length + 1, at: Date.now(), cycleId: c.id };
  c.log.push(full);
  for (const s of c.subscribers) s.deliver(full);
  if (e.type !== 'message.delta' && e.type !== 'model.reasoning') c.detail.events.push(full);
}

const sleep = (ms: number, signal: { cancelled: boolean }) =>
  new Promise<void>((resolve) => {
    if (signal.cancelled) return resolve();
    setTimeout(resolve, ms);
  });

// ── running a cycle ────────────────────────────────────────────────────────
function startCycle(conv: Conversation, text: string) {
  const cycleId = newId('cyc');
  const now = Date.now();
  const userMessage = { id: newId('msg'), conversationId: conv.id, role: 'user', content: text, status: 'complete', cycleId, createdAt: now, meta: {} };
  const assistant = { id: newId('msg'), conversationId: conv.id, role: 'assistant', content: '', status: 'streaming', cycleId, createdAt: now + 1, meta: {} as Json };
  conv.messages.push(userMessage, assistant);
  conv.updatedAt = now;
  if (conv.messages.length === 2) conv.title = text.length > 54 ? `${text.slice(0, 52)}…` : text;

  const recorded = recordedFor(text);
  const model = recorded ? RECORDED_MODEL : 'scripted (demo)';
  const detail: Json = {
    id: cycleId,
    conversationId: conv.id,
    status: 'running',
    depth: null,
    depthReason: null,
    model,
    provider: recorded ? 'ollama' : 'demo',
    subsystems: { memory: true, planning: true, tools: true, reflection: true, consolidation: true, compression: true, attention: true },
    budget: rec.scenarios[0].cycle.budget,
    usage: null,
    error: null,
    startedAt: now,
    endedAt: null,
    live: true,
    events: [],
    context: null,
  };
  const c: Cycle = { id: cycleId, conversationId: conv.id, row: rowOf(detail), detail, log: [], subscribers: new Set(), done: false };
  cycles.set(cycleId, c);
  const signal = { cancelled: false };
  c.cancel = () => {
    signal.cancelled = true;
  };

  const finish = (status: 'completed' | 'cancelled', meta: Json, u: Json) => {
    assistant.status = status === 'completed' ? 'complete' : 'cancelled';
    assistant.meta = { ...meta, usage: u };
    emit(c, { type: 'message.completed', messageId: assistant.id, status: assistant.status });
    emit(c, status === 'completed' ? { type: 'cycle.completed', usage: u } : { type: 'cycle.cancelled', reason: 'Stopped by you', usage: u });
    Object.assign(detail, { status, usage: u, endedAt: Date.now(), live: false, depth: meta.depth ?? detail.depth });
    c.row = rowOf(detail);
    c.done = true;
    for (const s of c.subscribers) s.close();
    c.subscribers.clear();
    conv.updatedAt = Date.now();
  };

  const runEvent = (e: Ev) => {
    if (e.type === 'message.delta') assistant.content += e.text;
    if (e.type === 'message.reset') assistant.content = '';
    if (e.type === 'depth.decided') Object.assign(detail, { depth: e.depth, depthReason: e.reason });
    emit(c, e);
  };

  emit(c, { type: 'cycle.started', conversationId: conv.id, model, provider: detail.provider, subsystems: detail.subsystems });

  if (recorded) void replay(recorded, c, conv, assistant, runEvent, signal, finish);
  else void script(text, c, conv, assistant, runEvent, signal, finish);

  return { cycleId, userMessage: { ...userMessage }, assistantMessage: { ...assistant } };
}

type Finish = (status: 'completed' | 'cancelled', meta: Json, u: Json) => void;

/** Replays a recording, compressing model latency; pauses for the visitor's own approval decision. */
async function replay(list: Scenario[], c: Cycle, conv: Conversation, assistant: Json, run: (e: Ev) => void, signal: { cancelled: boolean }, finish: Finish) {
  const primary = list.find((s) => s.decision !== 'deny') ?? list[0];
  // Ids in the recording → ids in this conversation.
  const ids = new Map<string, string>([
    [primary.cycleId, c.id],
    [primary.conversationId, conv.id],
    [primary.messages.find((m) => m.role === 'assistant')!.id, assistant.id],
  ]);
  const remap = (v: Json): Json => {
    if (typeof v === 'string') {
      const hit = ids.get(v);
      if (hit) return hit;
      // Plan, step, approval and execution ids are fresh for every replay, so replays never collide.
      const m = /^(stp|obj|apr|exe)_0/.exec(v);
      if (!m) return v;
      const fresh = newId(m[1]);
      ids.set(v, fresh);
      return fresh;
    }
    if (Array.isArray(v)) return v.map(remap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]));
    return v;
  };
  const skip = new Set(['cycle.started', 'message.completed', 'cycle.completed']);
  const play = async (events: { t: number; e: Ev }[]) => {
    let prev = events[0]?.t ?? 0;
    let prevType = '';
    for (const { t, e } of events) {
      if (signal.cancelled) return false;
      if (skip.has(e.type)) {
        prev = t;
        continue;
      }
      const gap = t - prev;
      // Model latency is compressed: reasoning ticks every ~90 ms, text streams ~3× faster than recorded.
      const wait = e.type === 'model.reasoning' ? (prevType === 'model.reasoning' ? 70 : Math.min(gap, 500)) : e.type === 'message.delta' ? Math.min(gap / 3, 28) : Math.min(Math.max(gap, 90), 420);
      await sleep(wait, signal);
      prev = t;
      prevType = e.type;
      if (signal.cancelled) return false;
      if (e.type === 'approval.requested') {
        const dto = { ...remap(e.approval), cycleId: c.id, createdAt: Date.now(), expiresAt: Date.now() + 300_000 };
        run({ type: 'approval.requested', approval: dto });
        const decision = await new Promise<'approve' | 'deny'>((resolve) => {
          c.approval = { dto, decide: resolve };
          const prevCancel = c.cancel!;
          c.cancel = () => {
            prevCancel();
            resolve('deny');
          };
        });
        c.approval = undefined;
        return { decision, after: t };
      }
      const { seq: _s, at: _a, cycleId: _c, ...body } = remap(e);
      run(body);
    }
    return true;
  };

  const first = await play(primary.events);
  let source = primary;
  if (first && typeof first === 'object') {
    // Continue with the branch the visitor chose. The other recording's ids map onto this replay's.
    const branch = list.find((s) => s.decision === first.decision) ?? primary;
    if (branch !== primary) {
      const pPlan = primary.events.find((x) => x.e.type === 'plan.created')!.e;
      const bPlan = branch.events.find((x) => x.e.type === 'plan.created')!.e;
      ids.set(bPlan.objectiveId, ids.get(pPlan.objectiveId) ?? pPlan.objectiveId);
      bPlan.steps.forEach((s: Json, i: number) => ids.set(s.id, ids.get(pPlan.steps[i].id) ?? pPlan.steps[i].id));
      const pA = primary.events.find((x) => x.e.type === 'approval.requested')!.e.approval;
      const bA = branch.events.find((x) => x.e.type === 'approval.requested')!.e.approval;
      ids.set(bA.id, ids.get(pA.id) ?? pA.id);
      ids.set(branch.cycleId, c.id);
      ids.set(branch.conversationId, conv.id);
      ids.set(branch.messages.find((m) => m.role === 'assistant')!.id, assistant.id);
    }
    source = branch;
    const idx = branch.events.findIndex((x) => x.e.type === 'approval.requested');
    const rest = await play(branch.events.slice(idx + 1));
    if (first.decision === 'approve' && rest) {
      for (const m of allRecordedMemories.filter(isColourMemory)) if (!memories.some((x) => x.id === m.id)) memories.unshift({ ...m, createdAt: Date.now(), updatedAt: Date.now() });
    }
  }
  const final = source.messages.find((m) => m.role === 'assistant')!;
  const recordedDetail = source.cycle;
  c.detail.context = recordedDetail.context;
  if (signal.cancelled) return finish('cancelled', { ...remap(final.meta), model: RECORDED_MODEL }, emptyUsage());
  assistant.content = final.content;
  finish('completed', { ...remap(final.meta), model: RECORDED_MODEL }, final.meta.usage);
}

/** Runs the browser-local kernel's scripted cycle. */
async function script(text: string, c: Cycle, conv: Conversation, assistant: Json, run: (e: Ev) => void, signal: { cancelled: boolean }, finish: Finish) {
  const t0 = performance.now();
  const { beats, meta } = scriptCycle({
    text,
    memories: memories.filter((m) => m.status === 'active') as DemoMemory[],
    id: newId,
    remember: () => ({}) as DemoMemory,
  });
  let modelCalls = 0;
  let toolCalls = 0;
  const playBeats = async (list: Beat[]): Promise<boolean> => {
    for (const b of list) {
      if (signal.cancelled) return false;
      if ('approval' in b) {
        const dto = { ...b.approval, cycleId: c.id };
        run({ type: 'approval.requested', approval: dto });
        const d = await new Promise<'approve' | 'deny'>((resolve) => {
          c.approval = { dto, decide: resolve };
          const prevCancel = c.cancel!;
          c.cancel = () => {
            prevCancel();
            resolve('deny');
          };
        });
        c.approval = undefined;
        if (d === 'deny') (meta as Json).tools = [{ tool: 'memory.remember', ok: false, summary: 'You declined Remember' }];
        if (!(await playBeats(d === 'approve' ? b.onApprove : b.onDeny))) return false;
        continue;
      }
      await sleep(b.wait, signal);
      if (signal.cancelled) return false;
      const e = { ...b.e };
      if (e.type === 'message.delta') e.messageId = assistant.id;
      if (e.type === 'model.started') modelCalls++;
      if (e.type === 'tool.started') toolCalls++;
      if (e.type === 'plan.created') {
        objectives.unshift({ id: e.objectiveId, conversationId: conv.id, cycleId: c.id, parentId: null, title: e.title, status: 'active', constraints: [], createdAt: Date.now(), updatedAt: Date.now(), steps: e.steps });
      }
      if (e.type === 'tool.completed') {
        const fact = e.__remember as string | undefined;
        delete e.__remember;
        if (fact) {
          memories.unshift({ id: newId('mem'), kind: 'semantic', title: fact.slice(0, 80), content: fact, situation: null, objective: null, actions: [], outcome: null, evidence: [{ type: 'tool_execution', ref: e.executionId }], entities: [], source: 'conversation', origin: 'observed', reliability: 0.9, sensitivity: 'normal', status: 'active', retention: 'session', expiresAt: null, supersedesId: null, conversationId: conv.id, cycleId: c.id, createdAt: Date.now(), updatedAt: Date.now(), hasEmbedding: false, flags: [] });
        }
        if (e.executionId) executions.unshift({ id: e.executionId, cycleId: c.id, tool: e.tool, args: {}, status: e.ok ? 'succeeded' : 'failed', approvalId: null, output: { summary: e.summary }, truncated: false, error: null, startedAt: Date.now() - 1, endedAt: Date.now() });
      }
      run(e);
    }
    return true;
  };
  const ok = await playBeats(beats);
  const o = objectives.find((x) => x.cycleId === c.id);
  if (o) o.status = ok ? 'completed' : 'cancelled';
  const totalMs = Math.round(performance.now() - t0);
  const u = emptyUsage({ modelCalls, toolCalls, totalMs, overheadMs: totalMs });
  const { __t0: _t, ...cleanMeta } = meta as Json;
  c.detail.context = { tokens: 0, budget: 5462, items: [{ kind: 'current', ref: 'current message', tokens: Math.ceil(text.length / 4), included: true, reason: 'always included' }], strategy: 'attention', ratio: 4 };
  if (!ok) return finish('cancelled', cleanMeta, u);
  run({ type: 'consolidation.completed', promoted: 0, pending: 0, skipped: 0, notes: ['Demonstration: nothing is consolidated; memories you approve live in this page only'] });
  finish('completed', cleanMeta, u);
}

// ── HTTP ────────────────────────────────────────────────────────────────────
class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const unavailable = (what: string) => new HttpError(403, 'demo', `${what} isn’t available in the demonstration. Run COGNITION locally to use it.`);

function memoryList(url: URL) {
  const q = url.searchParams.get('q');
  const kind = url.searchParams.get('kind');
  const status = url.searchParams.get('status') ?? 'active';
  const limit = Number(url.searchParams.get('limit') ?? 100);
  const counts: Record<string, number> = {};
  for (const m of memories) counts[`${m.kind}.${m.status}`] = (counts[`${m.kind}.${m.status}`] ?? 0) + 1;
  if (q) {
    const words = (q.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1);
    const items = memories
      .map((m) => {
        const hay = `${m.title} ${m.content}`.toLowerCase();
        const hit = words.filter((w) => hay.includes(w)).length;
        return { m, s: words.length ? hit / words.length : 0 };
      })
      .filter((x) => x.s > 0 && (!kind || x.m.kind === kind))
      .sort((a, b) => b.s - a.s)
      .slice(0, 30)
      .map((x) => ({ ...x.m, score: Number(x.s.toFixed(3)), lexical: Number(x.s.toFixed(3)), semantic: null }));
    return { items, total: items.length, mode: 'lexical', degraded: 'Lexical match only: the demonstration has no embedding model', ms: 1 };
  }
  const items = memories.filter((m) => (status === 'all' || m.status === status) && (!kind || m.kind === kind)).sort((a, b) => b.createdAt - a.createdAt);
  return { items: items.slice(0, limit), total: items.length, counts };
}

async function route(method: string, url: URL, body: Json): Promise<Json> {
  const p = url.pathname.replace(/^.*?(?=\/(api|auth)\/)/, '');
  const snap = (k: string) => structuredClone(rec.snapshots[k]);
  let m: RegExpExecArray | null;

  if (method === 'GET') {
    if (p === '/api/session') return { authenticated: true, principal: 'owner', guestSpace: null, passphraseSet: false, locked: false, version: VERSION, demo: true };
    if (p === '/api/health') return { ok: true, app: 'cognition', version: VERSION };
    if (p === '/api/conversations') return [...conversations.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(convDTO);
    if ((m = /^\/api\/conversations\/([^/]+)$/.exec(p))) {
      const c = conversations.get(m[1]);
      if (!c) throw new HttpError(404, 'not_found', 'Conversation not found');
      const active = [...cycles.values()].find((x) => x.conversationId === c.id && !x.done);
      return { conversation: convDTO(c), messages: structuredClone(c.messages), activeCycle: active?.id ?? null, pendingApprovals: active?.approval ? [active.approval.dto] : [] };
    }
    if (p === '/api/cycles') return [...cycles.values()].map((c) => c.row).sort((a, b) => b.startedAt - a.startedAt);
    if ((m = /^\/api\/cycles\/([^/]+)$/.exec(p))) {
      const c = cycles.get(m[1]);
      if (!c) throw new HttpError(404, 'not_found', 'Cycle not found');
      return structuredClone(c.detail);
    }
    if (p === '/api/approvals') return [...cycles.values()].flatMap((c) => (c.approval ? [c.approval.dto] : []));
    if (p === '/api/memories') return memoryList(url);
    if (p === '/api/memories/conflicts') return [];
    if (p === '/api/memories/export') return { version: 1, exportedAt: new Date().toISOString(), memories };
    if ((m = /^\/api\/memories\/([^/]+)$/.exec(p))) {
      const x = memories.find((y) => y.id === m![1]) ?? allRecordedMemories.find((y) => y.id === m![1]);
      if (!x) throw new HttpError(404, 'not_found', 'Memory not found');
      return structuredClone(x);
    }
    if (p === '/api/objectives') return structuredClone(objectives);
    if (p === '/api/tool-executions') return structuredClone(executions);
    if ((m = /^\/api\/procedures\/([^/]+)\/runs$/.exec(p))) return [];
    if (p === '/api/lab/runs') return (lab as Json).runs;
    if ((m = /^\/api\/lab\/runs\/([^/]+)$/.exec(p))) {
      const r = (lab as Json).details[m[1]];
      if (!r) throw new HttpError(404, 'not_found', 'Run not found');
      return structuredClone(r);
    }
    if (p === '/api/lab/tasks') return (lab as Json).tasks ?? snap('/api/lab/tasks');
    if (p === '/api/diagnostics') return { ...snap('/api/diagnostics'), version: VERSION };
    if (p === '/api/settings') return snap('/api/settings');
    if (p === '/api/models') return snap('/api/models');
    for (const k of ['/api/procedures', '/api/tools', '/api/settings/public', '/api/backups', '/api/guests', '/api/integrations/brain', '/api/voice/status']) if (p === k) return snap(k);
  }

  if (method === 'POST') {
    if (p === '/api/conversations') {
      const id = newId('cnv');
      const c: Conversation = { id, title: 'New conversation', model: rec.model, provider: 'ollama', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
      conversations.set(id, c);
      return convDTO(c);
    }
    if ((m = /^\/api\/conversations\/([^/]+)\/messages$/.exec(p))) {
      const c = conversations.get(m[1]);
      if (!c) throw new HttpError(404, 'not_found', 'Conversation not found');
      if ([...cycles.values()].some((x) => x.conversationId === c.id && !x.done)) throw new HttpError(409, 'busy', 'COGNITION is still working on this conversation.');
      const text = String(body?.content ?? '').trim();
      if (!text) throw new HttpError(400, 'invalid_request', 'Message is empty');
      if (body?.attachments?.length) throw unavailable('Attachments');
      return startCycle(c, text.slice(0, 4000));
    }
    if ((m = /^\/api\/cycles\/([^/]+)\/cancel$/.exec(p))) {
      const c = cycles.get(m[1]);
      if (!c || c.done) return { cancelled: false };
      c.cancel?.();
      return { cancelled: true };
    }
    if ((m = /^\/api\/approvals\/([^/]+)$/.exec(p))) {
      const c = [...cycles.values()].find((x) => x.approval?.dto.id === m![1]);
      if (!c?.approval) throw new HttpError(404, 'not_found', 'That approval is no longer pending.');
      const decision = body?.decision === 'approve' ? 'approve' : 'deny';
      c.approval.decide(decision);
      return { id: m[1], status: decision === 'approve' ? 'approved' : 'denied' };
    }
    if (p === '/api/memories/retrieval-test') {
      const hits = searchMemories(String(body?.query ?? ''), memories.filter((x) => x.status === 'active'));
      return { mode: 'lexical', ms: 1, degraded: 'Lexical match only: the demonstration has no embedding model', hits: hits.map((h) => ({ id: h.m.id, title: h.m.title, kind: h.m.kind, score: Number(h.coverage.toFixed(2)), lexical: Number(h.coverage.toFixed(2)), semantic: null, selected: h.coverage >= 0.34, reason: h.coverage >= 0.34 ? 'term coverage' : 'below relevance threshold' })) };
    }
    if (p === '/api/memories') {
      const mem = { id: newId('mem'), kind: body?.kind ?? 'semantic', title: String(body?.title ?? '').slice(0, 200), content: String(body?.content ?? '').slice(0, 8000), situation: null, objective: null, actions: [], outcome: null, evidence: [{ type: 'manual', ref: 'memory-explorer' }], entities: body?.entities ?? [], source: 'user', origin: 'observed', reliability: 0.9, sensitivity: body?.sensitivity ?? 'normal', status: 'active', retention: 'session', expiresAt: null, supersedesId: null, conversationId: null, cycleId: null, createdAt: Date.now(), updatedAt: Date.now(), hasEmbedding: false, flags: [] };
      if (!mem.title || !mem.content) throw new HttpError(400, 'invalid_request', 'Title and content are required');
      memories.unshift(mem);
      return { memory: mem, deduplicated: false, conflictWith: [], superseded: [] };
    }
    if (p === '/api/memories/reindex') return { indexed: 0, error: 'The demonstration has no embedding model' };
    if (/^\/api\/objectives\/[^/]+\/(pause|cancel|resume)$/.test(p)) throw unavailable('Changing objectives');
    if (p.startsWith('/api/guest')) throw unavailable('Guest mode');
    if (p.startsWith('/api/backups')) throw unavailable('Backups');
    if (p.startsWith('/api/lab')) throw unavailable('Running experiments');
    if (p.startsWith('/api/auth')) throw unavailable('Signing in');
    if (p.startsWith('/api/voice')) throw unavailable('Voice input');
    if (p.startsWith('/api/integrations')) throw unavailable('Integrations');
    if (p.startsWith('/api/procedures')) throw unavailable('Changing procedures');
    if (p.startsWith('/api/memories/import')) throw unavailable('Importing memories');
  }

  if (method === 'PATCH') {
    if ((m = /^\/api\/conversations\/([^/]+)$/.exec(p))) {
      const c = conversations.get(m[1]);
      if (!c) throw new HttpError(404, 'not_found', 'Conversation not found');
      if (body?.title) c.title = String(body.title).slice(0, 200);
      return convDTO(c);
    }
    if ((m = /^\/api\/memories\/([^/]+)$/.exec(p))) {
      const x = memories.find((y) => y.id === m![1]);
      if (!x) throw new HttpError(404, 'not_found', 'Memory not found');
      Object.assign(x, body, { updatedAt: Date.now() });
      return structuredClone(x);
    }
    if (p === '/api/settings') throw unavailable('Changing settings');
  }

  if (method === 'DELETE') {
    if ((m = /^\/api\/conversations\/([^/]+)$/.exec(p))) {
      conversations.delete(m[1]);
      return undefined;
    }
    if ((m = /^\/api\/memories\/([^/]+)$/.exec(p))) {
      memories = memories.filter((y) => y.id !== m![1]);
      return { deleted: 1 };
    }
    if (p === '/api/memories') {
      const n = memories.length;
      memories = [];
      return { deleted: n };
    }
    if (p.startsWith('/api/lab')) throw unavailable('Deleting experiments');
    if (p.startsWith('/api/guests')) throw unavailable('Guest mode');
  }

  throw new HttpError(404, 'not_found', `${method} ${p} isn’t simulated in the demonstration.`);
}

async function handle(method: string, url: URL, init?: RequestInit): Promise<Response> {
  let body: Json = undefined;
  if (typeof init?.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  await new Promise((r) => setTimeout(r, 25 + Math.random() * 40));
  try {
    const data = await route(method, url, body);
    if (data === undefined) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  } catch (err) {
    const e = err instanceof HttpError ? err : new HttpError(500, 'demo_error', (err as Error).message);
    return new Response(JSON.stringify({ error: { code: e.code, message: e.message } }), { status: e.status, headers: { 'content-type': 'application/json' } });
  }
}

/** Installs the simulated backend. Every /api and /auth request is answered here; none reaches a network. */
export function installDemoBackend() {
  seed();
  const realFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, location.href);
    if (url.origin === location.origin && /\/(api|auth)\//.test(url.pathname)) {
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      return handle(method, url, init);
    }
    return realFetch(input, init);
  };
  (window as unknown as { EventSource: unknown }).EventSource = DemoEventSource;

  // The memory explorer's export is a plain download link; answer it from the page too.
  document.addEventListener(
    'click',
    (e) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || !/\/(api|auth)\//.test(url.pathname)) return;
      e.preventDefault();
      if (/\/api\/memories\/export$/.test(url.pathname)) {
        const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), note: 'COGNITION demonstration export (synthetic data)', memories }, null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'cognition-demo-memories.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 2000);
      }
    },
    true,
  );
}
