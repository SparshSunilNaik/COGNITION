import { create } from 'zustand';
import type {
  ApprovalDTO,
  ConversationDTO,
  CycleEvent,
  Depth,
  DepthRequest,
  MemoryHit,
  MessageDTO,
  PlanStepDTO,
  ProviderHealth,
  Usage,
} from '@cognition/contracts';
import { ApiError, api, get, post, withKey } from './api';

export type Mode = 'interface' | 'immersion' | 'architect';
export type PhaseKey = 'context' | 'memory' | 'plan' | 'act' | 'respond' | 'verify';
export type PhaseState = 'pending' | 'active' | 'done' | 'skipped' | 'failed';
/** Shown in the kernel's real execution order: retrieval → planning → action → working-memory assembly → response → verification. */
export const PHASES: { key: PhaseKey; label: string }[] = [
  { key: 'memory', label: 'Memory' },
  { key: 'plan', label: 'Plan' },
  { key: 'act', label: 'Act' },
  { key: 'context', label: 'Context' },
  { key: 'respond', label: 'Respond' },
  { key: 'verify', label: 'Verify' },
];

export interface LiveCycle {
  cycleId: string;
  messageId: string;
  conversationId: string;
  status: 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  phases: Record<PhaseKey, PhaseState>;
  depth?: Depth;
  depthReason?: string;
  reasoningTokens: number;
  modelPurpose: string | null;
  memoryHits: MemoryHit[];
  memoryMode?: string;
  memoryDegraded?: string;
  plan?: { objectiveId: string; title: string; steps: PlanStepDTO[] };
  stepStatus: Record<string, { status: string; detail?: string }>;
  tools: { executionId: string; tool: string; args: Record<string, unknown>; ok?: boolean; summary?: string; ms?: number }[];
  approval: ApprovalDTO | null;
  evaluation?: { verdict: 'pass' | 'warn' | 'fail'; checks: { name: string; ok: boolean; detail: string }[]; retried: boolean };
  consolidation?: { promoted: number; pending: number; skipped: number; notes: string[] };
  contextInfo?: { tokens: number; budget: number; messagesIncluded: number; messagesTotal: number; memories: number };
  usage?: Usage;
  error?: { code: string; message: string };
  startedAt: number;
  events: CycleEvent[];
}

export interface SessionInfo {
  authenticated: boolean;
  principal: 'owner' | 'guest' | null;
  guestSpace: string | null;
  locked?: boolean;
  passphraseSet: boolean | null;
  version: string;
  /** Set only by the public showcase's simulated backend (site/src/demo); the real server never sends it. */
  demo?: boolean;
}

interface State {
  session: SessionInfo | null;
  sessionError: string | null;
  providers: ProviderHealth[];
  modelsLoaded: boolean;
  selection: { provider: string; model: string } | null;
  conversations: ConversationDTO[];
  activeId: string | null;
  messages: MessageDTO[];
  loadingConversation: boolean;
  live: Record<string, LiveCycle>;
  depth: DepthRequest;
  mode: Mode;
  architectTab: string;
  overlay: null | 'history' | 'models' | 'shortcuts' | 'guest-enter' | 'guest-exit' | 'settings-quick';
  toasts: { id: number; kind: 'info' | 'error' | 'success'; text: string }[];
  lowPower: boolean;
  reducedMotion: boolean;
  speaking: string | null;
}

interface Actions {
  loadSession(): Promise<void>;
  loadModels(refresh?: boolean): Promise<void>;
  setSelection(provider: string, model: string): void;
  loadConversations(): Promise<void>;
  openConversation(id: string | null): Promise<void>;
  newConversation(): void;
  send(content: string, attachments: { name: string; mime: string; size: number; text: string }[]): Promise<boolean>;
  cancel(cycleId: string): Promise<void>;
  decideApproval(cycleId: string, approvalId: string, decision: 'approve' | 'deny'): Promise<void>;
  deleteConversation(id: string): Promise<void>;
  renameConversation(id: string, title: string): Promise<void>;
  setDepth(d: DepthRequest): void;
  setMode(m: Mode): void;
  setArchitectTab(t: string): void;
  setOverlay(o: State['overlay']): void;
  toast(kind: 'info' | 'error' | 'success', text: string): void;
  dismissToast(id: number): void;
  setLowPower(v: boolean): void;
  setReducedMotion(v: boolean): void;
  setSpeaking(id: string | null): void;
  attachStream(cycleId: string, messageId: string, conversationId: string): void;
}

const LS = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(`cognition.${k}`);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(`cognition.${k}`, v);
    } catch {
      /* storage unavailable: preference is not remembered */
    }
  },
};

const freshPhases = (): Record<PhaseKey, PhaseState> => ({ memory: 'pending', plan: 'pending', act: 'pending', context: 'pending', respond: 'pending', verify: 'pending' });

let toastSeq = 0;
const streams = new Map<string, EventSource>();

const EVENT_TYPES = [
  'cycle.started',
  'depth.decided',
  'constraints.updated',
  'memory.retrieved',
  'context.assembled',
  'model.started',
  'model.reasoning',
  'model.completed',
  'message.delta',
  'message.reset',
  'plan.created',
  'plan.rejected',
  'step.updated',
  'approval.requested',
  'approval.resolved',
  'tool.started',
  'tool.completed',
  'evaluation.completed',
  'consolidation.completed',
  'message.completed',
  'cycle.completed',
  'cycle.failed',
  'cycle.cancelled',
] as const;

/** Applies one real kernel event to the live trace. Phases change only in response to events. */
export function reduceLive(l: LiveCycle, e: CycleEvent): LiveCycle {
  const n: LiveCycle = { ...l, phases: { ...l.phases }, events: l.events.length > 300 ? [...l.events.slice(-200), e] : [...l.events, e] };
  const ph = n.phases;
  switch (e.type) {
    case 'depth.decided':
      n.depth = e.depth;
      n.depthReason = e.reason;
      if (e.depth === 'direct') {
        ph.memory = 'skipped';
        ph.plan = 'skipped';
        ph.act = 'skipped';
      } else {
        ph.memory = 'active';
        if (e.depth === 'recall') {
          ph.plan = 'skipped';
          ph.act = 'skipped';
        }
      }
      break;
    case 'memory.retrieved':
      n.memoryHits = e.hits as MemoryHit[];
      n.memoryMode = e.mode;
      n.memoryDegraded = e.degraded;
      ph.memory = 'done';
      break;
    case 'model.started':
      n.modelPurpose = e.purpose;
      n.reasoningTokens = 0;
      if (e.purpose === 'plan') {
        if (ph.memory === 'pending') ph.memory = 'skipped';
        ph.plan = 'active';
      }
      if (e.purpose === 'respond' || e.purpose === 'retry') {
        if (ph.plan === 'pending' || ph.plan === 'active') ph.plan = ph.plan === 'active' ? 'done' : 'skipped';
        if (ph.act === 'pending' || ph.act === 'active') ph.act = ph.act === 'active' ? 'done' : 'skipped';
        if (ph.memory === 'pending') ph.memory = 'skipped';
        ph.respond = 'active';
        if (e.purpose === 'retry') ph.verify = 'active';
      }
      break;
    case 'model.reasoning':
      n.reasoningTokens = e.tokens;
      break;
    case 'model.completed':
      n.modelPurpose = null;
      if (e.purpose === 'respond' || e.purpose === 'retry') ph.respond = 'done';
      break;
    case 'context.assembled':
      ph.context = 'done';
      n.contextInfo = { tokens: e.tokens, budget: e.budget, messagesIncluded: e.messagesIncluded, messagesTotal: e.messagesTotal, memories: e.memories };
      break;
    case 'plan.created':
      n.plan = { objectiveId: e.objectiveId, title: e.title, steps: e.steps as PlanStepDTO[] };
      ph.plan = 'done';
      ph.act = 'active';
      break;
    case 'plan.rejected':
      if (ph.plan === 'active') ph.plan = 'done';
      break;
    case 'step.updated':
      n.stepStatus = { ...n.stepStatus, [e.stepId]: { status: e.status, detail: e.detail } };
      break;
    case 'approval.requested':
      n.approval = e.approval as ApprovalDTO;
      n.status = 'awaiting_approval';
      break;
    case 'approval.resolved':
      n.approval = null;
      n.status = 'running';
      break;
    case 'tool.started':
      n.tools = [...n.tools, { executionId: e.executionId, tool: e.tool, args: e.args }];
      break;
    case 'tool.completed': {
      const idx = n.tools.findIndex((t) => t.executionId === e.executionId && e.executionId);
      const entry = { executionId: e.executionId, tool: e.tool, args: idx >= 0 ? n.tools[idx].args : {}, ok: e.ok, summary: e.summary, ms: e.ms };
      n.tools = idx >= 0 ? n.tools.map((t, i) => (i === idx ? entry : t)) : [...n.tools, entry];
      break;
    }
    case 'evaluation.completed':
      n.evaluation = { verdict: e.verdict, checks: e.checks, retried: e.retried };
      ph.verify = 'done';
      break;
    case 'consolidation.completed':
      n.consolidation = { promoted: e.promoted, pending: e.pending, skipped: e.skipped, notes: e.notes };
      break;
    case 'cycle.completed':
      n.status = 'completed';
      n.usage = e.usage;
      for (const k of Object.keys(ph) as PhaseKey[]) if (ph[k] === 'pending' || ph[k] === 'active') ph[k] = ph[k] === 'active' ? 'done' : 'skipped';
      break;
    case 'cycle.failed':
      n.status = 'failed';
      n.error = e.error;
      n.usage = e.usage;
      for (const k of Object.keys(ph) as PhaseKey[]) if (ph[k] === 'active') ph[k] = 'failed';
      break;
    case 'cycle.cancelled':
      n.status = 'cancelled';
      n.usage = e.usage;
      for (const k of Object.keys(ph) as PhaseKey[]) if (ph[k] === 'active') ph[k] = 'skipped';
      break;
  }
  return n;
}

export const useStore = create<State & Actions>((set, getState) => ({
  session: null,
  sessionError: null,
  providers: [],
  modelsLoaded: false,
  selection: (() => {
    const s = LS.get('selection');
    try {
      return s ? (JSON.parse(s) as { provider: string; model: string }) : null;
    } catch {
      return null;
    }
  })(),
  conversations: [],
  activeId: null,
  messages: [],
  loadingConversation: false,
  live: {},
  depth: 'auto',
  mode: 'interface',
  architectTab: 'cycles',
  overlay: null,
  toasts: [],
  lowPower: LS.get('lowPower') === '1',
  reducedMotion: LS.get('reducedMotion') === '1',
  speaking: null,

  async loadSession() {
    try {
      const s = await get<SessionInfo>('/api/session');
      set({ session: s, sessionError: null });
    } catch (err) {
      set({ sessionError: (err as Error).message });
    }
  },

  async loadModels(refresh = false) {
    try {
      const r = await get<{ providers: ProviderHealth[]; defaultProvider: string; defaultModel: string }>(`/api/models${refresh ? '?refresh=1' : ''}`);
      const chatModels = r.providers.flatMap((p) => (p.ok ? p.models.filter((m) => !/embed/i.test(m.id) && !m.capabilities.includes('embedding')).map((m) => ({ provider: p.id, model: m.id })) : []));
      let sel = getState().selection;
      const valid = sel && chatModels.some((m) => m.provider === sel!.provider && m.model === sel!.model);
      if (!valid) {
        const preferred = chatModels.find((m) => m.provider === r.defaultProvider && m.model === r.defaultModel) ?? chatModels.find((m) => !r.providers.find((p) => p.id === m.provider)?.isFixture) ?? chatModels[0];
        sel = preferred ?? null;
        if (sel) LS.set('selection', JSON.stringify(sel));
      }
      set({ providers: r.providers, modelsLoaded: true, selection: sel });
    } catch {
      set({ modelsLoaded: true });
    }
  },

  setSelection(provider, model) {
    LS.set('selection', JSON.stringify({ provider, model }));
    set({ selection: { provider, model } });
  },

  async loadConversations() {
    try {
      set({ conversations: await get<ConversationDTO[]>('/api/conversations') });
    } catch {
      /* surfaced elsewhere */
    }
  },

  async openConversation(id) {
    if (!id) {
      set({ activeId: null, messages: [] });
      return;
    }
    set({ activeId: id, loadingConversation: true });
    try {
      const r = await get<{ conversation: ConversationDTO; messages: MessageDTO[]; activeCycle: string | null; pendingApprovals: ApprovalDTO[] }>(`/api/conversations/${id}`);
      if (getState().activeId !== id) return;
      set({ messages: r.messages, loadingConversation: false });
      if (r.activeCycle) {
        const msg = r.messages.find((m) => m.cycleId === r.activeCycle && m.role === 'assistant');
        if (msg) getState().attachStream(r.activeCycle, msg.id, id);
      }
    } catch (err) {
      set({ loadingConversation: false, activeId: null, messages: [] });
      if (err instanceof ApiError && err.status === 404) getState().toast('error', 'That conversation no longer exists.');
    }
  },

  newConversation() {
    set({ activeId: null, messages: [], mode: getState().mode === 'architect' ? 'interface' : getState().mode });
    if (location.hash.startsWith('#/c/')) history.replaceState(null, '', '#/');
  },

  async send(content, attachments) {
    const st = getState();
    const sel = st.selection;
    let convId = st.activeId;
    try {
      if (!convId) {
        const conv = await post<ConversationDTO>('/api/conversations', sel ? { provider: sel.provider, model: sel.model } : {});
        convId = conv.id;
        set({ activeId: conv.id, messages: [] });
        // Only adopt the new conversation's URL if the user is still on the new-conversation route;
        // otherwise URL and screen could diverge if they navigated while this request was in flight.
        if (getState().mode !== 'immersion' && (location.hash === '' || location.hash === '#/' || location.hash === '#')) history.replaceState(null, '', `#/c/${conv.id}`);
      }
      const r = await api<{ cycleId: string; userMessage: MessageDTO; assistantMessage: MessageDTO }>(`/api/conversations/${convId}/messages`, {
        method: 'POST',
        body: { content, depth: st.depth, attachments, ...(sel ? { provider: sel.provider, model: sel.model } : {}) },
      });
      if (getState().activeId === convId) set((s) => ({ messages: [...s.messages, r.userMessage, r.assistantMessage] }));
      getState().attachStream(r.cycleId, r.assistantMessage.id, convId);
      void getState().loadConversations();
      return true;
    } catch (err) {
      getState().toast('error', (err as Error).message);
      return false;
    }
  },

  attachStream(cycleId, messageId, conversationId) {
    if (streams.has(cycleId)) return;
    set((s) => ({
      live: {
        ...s.live,
        [cycleId]: s.live[cycleId] ?? {
          cycleId,
          messageId,
          conversationId,
          status: 'running',
          phases: freshPhases(),
          reasoningTokens: 0,
          modelPurpose: null,
          memoryHits: [],
          stepStatus: {},
          tools: [],
          approval: null,
          startedAt: Date.now(),
          events: [],
        },
      },
    }));
    const es = new EventSource(withKey(`/api/cycles/${cycleId}/events`));
    streams.set(cycleId, es);
    // Text deltas are coalesced per animation frame to keep rendering cheap during streaming.
    let pending = '';
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (!pending) return;
      const chunk = pending;
      pending = '';
      set((s) => ({ messages: s.messages.map((m) => (m.id === messageId ? { ...m, content: m.content + chunk } : m)) }));
    };
    const onEvent = (ev: MessageEvent) => {
      let e: CycleEvent;
      try {
        e = JSON.parse(ev.data) as CycleEvent;
      } catch {
        return;
      }
      if (e.type === 'message.delta') {
        pending += e.text;
        if (!raf) raf = requestAnimationFrame(flush);
        return;
      }
      if (e.type === 'message.reset') {
        pending = '';
        set((s) => ({ messages: s.messages.map((m) => (m.id === messageId ? { ...m, content: '' } : m)) }));
      }
      set((s) => (s.live[cycleId] ? { live: { ...s.live, [cycleId]: reduceLive(s.live[cycleId], e) } } : {}));
      if (e.type === 'cycle.completed' || e.type === 'cycle.failed' || e.type === 'cycle.cancelled') {
        es.close();
        streams.delete(cycleId);
        flush();
        if (raf) cancelAnimationFrame(raf);
        // Reconcile with the persisted record (final text, metadata, statuses).
        if (getState().activeId === conversationId) {
          void get<{ messages: MessageDTO[] }>(`/api/conversations/${conversationId}`)
            .then((r) => {
              if (getState().activeId === conversationId) set({ messages: r.messages });
            })
            .catch(() => undefined);
        }
        void getState().loadConversations();
      }
    };
    for (const t of EVENT_TYPES) es.addEventListener(t, onEvent as EventListener);
    es.onerror = () => {
      // EventSource reconnects automatically (resuming from Last-Event-ID). If the cycle is gone, stop.
      if (es.readyState === EventSource.CLOSED) {
        streams.delete(cycleId);
        set((s) => {
          const l = s.live[cycleId];
          if (!l || l.status === 'completed' || l.status === 'failed' || l.status === 'cancelled') return {};
          return { live: { ...s.live, [cycleId]: { ...l, status: 'failed', error: { code: 'stream_lost', message: 'Lost connection to the response stream.' } } } };
        });
      }
    };
  },

  async cancel(cycleId) {
    try {
      await post(`/api/cycles/${cycleId}/cancel`);
    } catch (err) {
      getState().toast('error', (err as Error).message);
    }
  },

  async decideApproval(cycleId, approvalId, decision) {
    try {
      await post(`/api/approvals/${approvalId}`, { decision });
      set((s) => (s.live[cycleId] ? { live: { ...s.live, [cycleId]: { ...s.live[cycleId], approval: null } } } : {}));
    } catch (err) {
      getState().toast('error', (err as Error).message);
    }
  },

  async deleteConversation(id) {
    try {
      await api(`/api/conversations/${id}`, { method: 'DELETE' });
      if (getState().activeId === id) getState().newConversation();
      await getState().loadConversations();
    } catch (err) {
      getState().toast('error', (err as Error).message);
    }
  },

  async renameConversation(id, title) {
    try {
      await api(`/api/conversations/${id}`, { method: 'PATCH', body: { title } });
      await getState().loadConversations();
    } catch (err) {
      getState().toast('error', (err as Error).message);
    }
  },

  setDepth(d) {
    set({ depth: d });
  },
  setMode(m) {
    set({ mode: m });
  },
  setArchitectTab(t) {
    set({ architectTab: t });
  },
  setOverlay(o) {
    set({ overlay: o });
  },
  toast(kind, text) {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
    setTimeout(() => getState().dismissToast(id), kind === 'error' ? 8000 : 4000);
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  setLowPower(v) {
    LS.set('lowPower', v ? '1' : '0');
    document.documentElement.dataset.power = v ? 'low' : 'normal';
    set({ lowPower: v });
  },
  setReducedMotion(v) {
    LS.set('reducedMotion', v ? '1' : '0');
    document.documentElement.dataset.motion = v ? 'reduced' : 'full';
    set({ reducedMotion: v });
  },
  setSpeaking(id) {
    set({ speaking: id });
  },
}));
