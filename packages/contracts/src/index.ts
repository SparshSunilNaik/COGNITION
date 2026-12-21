/**
 * @cognition/contracts — the typed boundary between the COGNITION server and its clients.
 *
 * Every request body the server accepts is validated against a schema in this file,
 * and every streamed cognitive event conforms to `CycleEvent`.
 */
import { z } from 'zod';

// ───────────────────────────────── primitives ─────────────────────────────────

export const Principal = z.enum(['owner', 'guest']);
export type Principal = z.infer<typeof Principal>;

export const Depth = z.enum(['direct', 'recall', 'deliberate']);
export type Depth = z.infer<typeof Depth>;
export const DepthRequest = z.enum(['auto', 'direct', 'recall', 'deliberate']);
export type DepthRequest = z.infer<typeof DepthRequest>;

export const CycleStatus = z.enum([
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);
export type CycleStatus = z.infer<typeof CycleStatus>;

export const MessageStatus = z.enum(['complete', 'streaming', 'interrupted', 'error', 'cancelled']);
export type MessageStatus = z.infer<typeof MessageStatus>;

export const MemoryKind = z.enum(['episodic', 'semantic']);
export type MemoryKind = z.infer<typeof MemoryKind>;
export const MemoryStatus = z.enum(['active', 'pending_review', 'superseded', 'rejected']);
export type MemoryStatus = z.infer<typeof MemoryStatus>;
export const MemoryOrigin = z.enum(['observed', 'interpreted']);
export type MemoryOrigin = z.infer<typeof MemoryOrigin>;
export const MemorySource = z.enum(['user', 'conversation', 'tool', 'import', 'universal-brain', 'lab']);
export type MemorySource = z.infer<typeof MemorySource>;
export const Retention = z.enum(['session', 'durable', 'expires']);
export type Retention = z.infer<typeof Retention>;

// ───────────────────────────────── usage & budgets ─────────────────────────────

export const Usage = z.object({
  modelCalls: z.number(),
  toolCalls: z.number(),
  tokensIn: z.number(),
  tokensOut: z.number(),
  reasoningTokens: z.number(),
  inferenceMs: z.number(),
  retrievalMs: z.number(),
  toolMs: z.number(),
  overheadMs: z.number(),
  totalMs: z.number(),
});
export type Usage = z.infer<typeof Usage>;

export const Budget = z.object({
  maxModelCalls: z.number().int().min(1).max(20),
  maxToolCalls: z.number().int().min(0).max(20),
  maxPlanSteps: z.number().int().min(1).max(8),
  maxOutputTokens: z.number().int().min(64).max(8192),
  deadlineMs: z.number().int().min(5_000).max(900_000),
  approvalTimeoutMs: z.number().int().min(5_000).max(900_000),
});
export type Budget = z.infer<typeof Budget>;

// ───────────────────────────────── domain DTOs ─────────────────────────────────

export const Attachment = z.object({
  name: z.string().min(1).max(200),
  mime: z.string().max(100),
  size: z.number().int().min(0),
  text: z.string().max(200_000),
});
export type Attachment = z.infer<typeof Attachment>;

export interface MessageDTO {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  cycleId: string | null;
  createdAt: number;
  meta: {
    attachments?: { name: string; mime: string; size: number }[];
    model?: string;
    provider?: string;
    depth?: Depth;
    memoryRefs?: { id: string; title: string; kind: MemoryKind }[];
    tools?: { tool: string; ok: boolean; summary: string }[];
    evaluation?: { verdict: 'pass' | 'warn' | 'fail'; notes: string[] };
    usage?: Usage;
    error?: { code: string; message: string };
    reasoningMs?: number;
  };
}

export interface ConversationDTO {
  id: string;
  title: string;
  model: string | null;
  provider: string | null;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  preview: string;
}

export interface MemoryDTO {
  id: string;
  kind: MemoryKind;
  title: string;
  content: string;
  situation: string | null;
  objective: string | null;
  actions: string[];
  outcome: string | null;
  evidence: { type: string; ref: string; note?: string }[];
  entities: string[];
  source: MemorySource;
  origin: MemoryOrigin;
  reliability: number;
  sensitivity: 'normal' | 'sensitive';
  status: MemoryStatus;
  retention: Retention;
  expiresAt: number | null;
  supersedesId: string | null;
  conversationId: string | null;
  cycleId: string | null;
  createdAt: number;
  updatedAt: number;
  hasEmbedding: boolean;
  flags: string[];
}

export interface MemoryHit {
  id: string;
  title: string;
  kind: MemoryKind;
  score: number;
  lexical: number | null;
  semantic: number | null;
  selected: boolean;
  reason: string;
}

export const PlanStepStatus = z.enum([
  'pending',
  'awaiting_approval',
  'running',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
  'denied',
]);
export type PlanStepStatus = z.infer<typeof PlanStepStatus>;

export interface PlanStepDTO {
  id: string;
  objectiveId: string;
  ordinal: number;
  title: string;
  tool: string | null;
  args: Record<string, unknown>;
  status: PlanStepStatus;
  result: unknown;
  error: string | null;
  attempts: number;
}

export const ObjectiveStatus = z.enum([
  'active',
  'paused',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);
export type ObjectiveStatus = z.infer<typeof ObjectiveStatus>;

export interface ObjectiveDTO {
  id: string;
  conversationId: string | null;
  cycleId: string | null;
  parentId: string | null;
  title: string;
  status: ObjectiveStatus;
  constraints: string[];
  createdAt: number;
  updatedAt: number;
  steps: PlanStepDTO[];
}

export interface ApprovalDTO {
  id: string;
  cycleId: string;
  tool: string;
  title: string;
  args: Record<string, unknown>;
  reason: string;
  risk: 'read' | 'write' | 'external';
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: number;
  expiresAt: number;
}

export interface ToolDTO {
  name: string;
  title: string;
  description: string;
  risk: 'read' | 'write' | 'external';
  approval: 'never' | 'always';
  enabled: boolean;
  available: boolean;
  unavailableReason?: string;
}

export interface ModelInfo {
  id: string;
  provider: string;
  label: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  contextLength?: number;
  capabilities: string[];
  family?: string;
  digest?: string;
}

export interface ProviderHealth {
  id: string;
  kind: 'ollama' | 'openai-compatible' | 'fixture';
  label: string;
  baseUrl: string;
  ok: boolean;
  latencyMs: number | null;
  version?: string;
  error?: string;
  models: ModelInfo[];
  isFixture: boolean;
}

// ───────────────────────────────── cycle events ────────────────────────────────

const ev = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), seq: z.number(), at: z.number(), cycleId: z.string(), ...shape });

export const CycleEvent = z.discriminatedUnion('type', [
  ev('cycle.started', {
    conversationId: z.string(),
    model: z.string(),
    provider: z.string(),
    subsystems: z.record(z.string(), z.boolean()),
  }),
  ev('depth.decided', { depth: Depth, reason: z.string(), requested: DepthRequest }),
  ev('constraints.updated', { constraints: z.array(z.string()) }),
  ev('memory.retrieved', {
    mode: z.enum(['none', 'lexical', 'hybrid']),
    ms: z.number(),
    hits: z.array(z.any()),
    degraded: z.string().optional(),
  }),
  ev('context.assembled', {
    tokens: z.number(),
    budget: z.number(),
    messagesIncluded: z.number(),
    messagesTotal: z.number(),
    summaryVersion: z.number().nullable(),
    memories: z.number(),
  }),
  ev('model.started', { purpose: z.enum(['plan', 'respond', 'summarize', 'retry']), model: z.string() }),
  ev('model.reasoning', { tokens: z.number() }),
  ev('model.completed', {
    purpose: z.string(),
    tokensIn: z.number(),
    tokensOut: z.number(),
    reasoningTokens: z.number(),
    ms: z.number(),
  }),
  ev('message.delta', { messageId: z.string(), text: z.string() }),
  ev('message.reset', { messageId: z.string(), reason: z.string() }),
  ev('plan.created', { objectiveId: z.string(), title: z.string(), steps: z.array(z.any()), source: z.enum(['rules', 'model', 'resume']).optional() }),
  ev('plan.rejected', { reason: z.string() }),
  ev('step.updated', { stepId: z.string(), status: PlanStepStatus, detail: z.string().optional() }),
  ev('approval.requested', { approval: z.any() }),
  ev('approval.resolved', { approvalId: z.string(), decision: z.enum(['approved', 'denied', 'expired']) }),
  ev('tool.started', { executionId: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()) }),
  ev('tool.completed', {
    executionId: z.string(),
    tool: z.string(),
    ok: z.boolean(),
    summary: z.string(),
    ms: z.number(),
  }),
  ev('evaluation.completed', {
    verdict: z.enum(['pass', 'warn', 'fail']),
    checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string() })),
    retried: z.boolean(),
  }),
  ev('consolidation.completed', {
    promoted: z.number(),
    pending: z.number(),
    skipped: z.number(),
    notes: z.array(z.string()),
  }),
  ev('message.completed', { messageId: z.string(), status: MessageStatus }),
  ev('cycle.completed', { usage: Usage }),
  ev('cycle.failed', { error: z.object({ code: z.string(), message: z.string() }), usage: Usage }),
  ev('cycle.cancelled', { reason: z.string(), usage: Usage }),
]);
export type CycleEvent = z.infer<typeof CycleEvent>;
export type CycleEventType = CycleEvent['type'];
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
export type CycleEventInput = DistributiveOmit<CycleEvent, 'seq' | 'at' | 'cycleId'>;

// ───────────────────────────────── request bodies ──────────────────────────────

export const SendMessageBody = z.object({
  content: z.string().trim().min(1, 'Message is empty').max(32_000, 'Message is too long (32,000 characters max)'),
  depth: DepthRequest.default('auto'),
  model: z.string().max(200).optional(),
  provider: z.string().max(100).optional(),
  attachments: z.array(Attachment).max(5).default([]),
});
export type SendMessageBody = z.infer<typeof SendMessageBody>;

export const CreateConversationBody = z.object({
  title: z.string().trim().max(200).optional(),
  model: z.string().max(200).optional(),
  provider: z.string().max(100).optional(),
});

export const PatchConversationBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  model: z.string().max(200).optional(),
  provider: z.string().max(100).optional(),
});

export const ApprovalDecisionBody = z.object({ decision: z.enum(['approve', 'deny']) });

export const CreateMemoryBody = z.object({
  kind: MemoryKind.default('semantic'),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(8_000),
  entities: z.array(z.string().max(100)).max(20).default([]),
  sensitivity: z.enum(['normal', 'sensitive']).default('normal'),
  retention: Retention.default('durable'),
});

export const PatchMemoryBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().trim().min(1).max(8_000).optional(),
  entities: z.array(z.string().max(100)).max(20).optional(),
  sensitivity: z.enum(['normal', 'sensitive']).optional(),
  status: z.enum(['active', 'rejected']).optional(),
  reliability: z.number().min(0).max(1).optional(),
});

export const Subsystems = z.object({
  memory: z.boolean(),
  planning: z.boolean(),
  tools: z.boolean(),
  reflection: z.boolean(),
  consolidation: z.boolean(),
  compression: z.boolean(),
  attention: z.boolean(),
});
export type Subsystems = z.infer<typeof Subsystems>;

export const Settings = z.object({
  defaultProvider: z.string().max(100),
  defaultModel: z.string().max(200),
  embeddingModel: z.string().max(200),
  contextTokens: z.number().int().min(1024).max(131_072),
  temperature: z.number().min(0).max(2),
  subsystems: Subsystems,
  consolidationMode: z.enum(['review', 'explicit-auto', 'off']),
  budget: Budget,
  providers: z.object({
    ollama: z.object({ baseUrl: z.string().max(300), enabled: z.boolean() }),
    openaiCompatible: z.array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]{1,40}$/),
        label: z.string().max(80),
        baseUrl: z.string().max(300),
        enabled: z.boolean(),
      }),
    ).max(5),
  }),
  voice: z.object({
    sttEndpoint: z.string().max(300),
    ttsEnabled: z.boolean(),
  }),
  universalBrain: z.object({
    enabled: z.boolean(),
    command: z.string().max(500),
    args: z.array(z.string().max(500)).max(20),
  }),
  tools: z.record(z.string(), z.boolean()),
});
export type Settings = z.infer<typeof Settings>;
export const PatchSettingsBody = Settings.partial();

export const LabRunBody = z.object({
  configs: z.array(z.enum(['A', 'B', 'C', 'D'])).min(1).max(4),
  tasks: z.array(z.string().max(100)).max(50).optional(),
  provider: z.string().max(100),
  model: z.string().max(200),
  repetitions: z.number().int().min(1).max(5).default(1),
  seed: z.number().int().default(2099),
});
export type LabRunBody = z.infer<typeof LabRunBody>;

export const EnterGuestBody = z.object({ passphrase: z.string().min(8).max(200).optional() });
export const UnlockBody = z.object({ passphrase: z.string().min(1).max(200) });
export const SetPassphraseBody = z.object({
  current: z.string().max(200).optional(),
  passphrase: z.string().min(8, 'Use at least 8 characters').max(200),
});

// ───────────────────────────────── error envelope ──────────────────────────────

export interface ApiError {
  error: { code: string; message: string; detail?: unknown };
}

export const LAB_CONFIGS = {
  A: { label: 'Plain model', description: 'The model alone with the raw recent conversation. No memory, planning, tools or reflection.' },
  B: { label: 'Model + memory', description: 'Adds hybrid memory retrieval with relevance-ranked selection of memories.' },
  C: { label: 'Memory + planning', description: 'Adds structured planning with permissioned tool execution.' },
  D: { label: 'Full architecture', description: 'Adds pinned-constraint working memory, attention-based message selection and deterministic reflection with one bounded retry.' },
} as const;
