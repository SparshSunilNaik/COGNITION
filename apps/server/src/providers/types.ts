import type { ModelInfo } from '@cognition/contracts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  seed?: number;
  maxTokens?: number;
  contextTokens?: number;
  /** JSON schema for structured output (supported by Ollama; best effort elsewhere). */
  format?: Record<string, unknown>;
  signal: AbortSignal;
}

export interface ProviderUsage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalMs: number;
  loadMs: number;
  /** True when the provider did not report token counts and they were estimated. */
  estimated: boolean;
}

export type ChatChunk =
  | { type: 'reasoning'; tokens: number }
  | { type: 'text'; text: string }
  /** The provider leaked reasoning into visible text; consumers must discard text emitted so far. */
  | { type: 'reset' }
  | { type: 'done'; usage: ProviderUsage; doneReason?: string };

export interface HealthResult {
  ok: boolean;
  latencyMs: number | null;
  version?: string;
  error?: string;
}

export interface Provider {
  readonly id: string;
  readonly kind: 'ollama' | 'openai-compatible' | 'fixture';
  readonly label: string;
  readonly baseUrl: string;
  readonly isFixture: boolean;
  health(signal?: AbortSignal): Promise<HealthResult>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  chat(req: ChatRequest): AsyncGenerator<ChatChunk>;
  embed?(model: string, inputs: string[], signal?: AbortSignal): Promise<number[][]>;
}

export type ProviderErrorCode =
  | 'unreachable'
  | 'model_not_found'
  | 'timeout'
  | 'cancelled'
  | 'bad_response'
  | 'http_error'
  | 'unsupported';

export class ProviderError extends Error {
  code: ProviderErrorCode;
  status?: number;
  constructor(code: ProviderErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Plain-language explanations shown to ordinary users. Architect mode shows the raw detail too. */
export function describeProviderError(e: ProviderError, providerLabel: string, model: string): string {
  switch (e.code) {
    case 'unreachable':
      return `${providerLabel} isn’t reachable. Start it (for Ollama: open the Ollama app or run \`ollama serve\`) and try again.`;
    case 'model_not_found':
      return `The model “${model}” isn’t installed in ${providerLabel}. Choose another model, or install it (for Ollama: \`ollama pull ${model}\`).`;
    case 'timeout':
      return `${providerLabel} stopped responding before the deadline. The model may still be loading — try again in a moment.`;
    case 'cancelled':
      return 'Stopped.';
    case 'bad_response':
      return `${providerLabel} returned a response COGNITION couldn’t read.`;
    default:
      return `${providerLabel} returned an error: ${e.message}`;
  }
}

/** Approximate tokens for text when the provider gives no count. Calibrated per model by the kernel. */
export function estimateTokens(text: string, ratio = 3.6): number {
  if (!text) return 0;
  return Math.ceil(text.length / ratio);
}

/**
 * Combines a caller signal with an idle timeout that resets whenever `touch()` is called.
 * Used so a stalled stream fails cleanly instead of hanging the cycle.
 */
export function idleTimeout(parent: AbortSignal, idleMs: number, firstByteMs: number) {
  const ctl = new AbortController();
  let timer: NodeJS.Timeout | null = null;
  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(new ProviderError('timeout', `No response for ${Math.round(ms / 1000)}s`)), ms);
  };
  const onAbort = () => ctl.abort(parent.reason ?? new ProviderError('cancelled', 'Cancelled'));
  if (parent.aborted) onAbort();
  else parent.addEventListener('abort', onAbort, { once: true });
  arm(firstByteMs);
  return {
    signal: ctl.signal,
    touch: () => arm(idleMs),
    dispose: () => {
      if (timer) clearTimeout(timer);
      parent.removeEventListener('abort', onAbort);
    },
  };
}

export function mapFetchError(err: unknown, signal: AbortSignal): ProviderError {
  if (err instanceof ProviderError) return err;
  if (signal.aborted) {
    const r = signal.reason;
    if (r instanceof ProviderError) return r;
    return new ProviderError('cancelled', 'Cancelled');
  }
  const msg = (err as Error)?.message ?? String(err);
  const cause = (err as { cause?: { code?: string } })?.cause?.code;
  if (cause === 'ECONNREFUSED' || cause === 'ENOTFOUND' || cause === 'EHOSTUNREACH' || /fetch failed/i.test(msg)) {
    return new ProviderError('unreachable', msg);
  }
  return new ProviderError('http_error', msg);
}

/** Splits a byte stream into lines. */
export async function* readLines(body: ReadableStream<Uint8Array>, onData?: () => void): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onData?.();
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (line.trim()) yield line;
      }
    }
    buf += decoder.decode();
    if (buf.trim()) yield buf;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Removes leaked reasoning from visible text. Some model/runtime combinations emit
 * `<think>…</think>` inline; COGNITION never shows generated chain-of-thought.
 */
export class ReasoningFilter {
  private mode: 'start' | 'inside' | 'visible' = 'start';
  private pending = '';
  private emittedVisible = false;

  /** Returns visible text, or `reset` if previously emitted text must be discarded. */
  push(text: string): { visible: string; reasoningTokens: number; reset: boolean } {
    let visible = '';
    let reasoningTokens = 0;
    let reset = false;
    this.pending += text;
    for (;;) {
      if (this.mode === 'start') {
        const trimmed = this.pending.trimStart();
        if (trimmed.length < 7 && '<think>'.startsWith(trimmed)) return { visible, reasoningTokens, reset };
        if (trimmed.startsWith('<think>')) {
          this.mode = 'inside';
          this.pending = trimmed.slice(7);
          continue;
        }
        this.mode = 'visible';
        continue;
      }
      if (this.mode === 'inside') {
        const end = this.pending.indexOf('</think>');
        if (end < 0) {
          reasoningTokens += Math.max(1, Math.ceil(this.pending.length / 4));
          this.pending = this.pending.slice(Math.max(0, this.pending.length - 8));
          return { visible, reasoningTokens, reset };
        }
        this.pending = this.pending.slice(end + 8).replace(/^\s+/, '');
        this.mode = 'visible';
        continue;
      }
      // visible
      const stray = this.pending.indexOf('</think>');
      if (stray >= 0) {
        // Reasoning leaked without an opening tag: everything before was reasoning.
        reset = this.emittedVisible || visible.length > 0;
        visible = '';
        this.emittedVisible = false;
        this.pending = this.pending.slice(stray + 8).replace(/^\s+/, '');
        continue;
      }
      // Hold back a short tail in case a closing tag is split across chunks.
      const hold = this.pending.length > 8 ? this.pending.length - 8 : 0;
      visible += this.pending.slice(0, hold);
      this.pending = this.pending.slice(hold);
      if (visible) this.emittedVisible = true;
      return { visible, reasoningTokens, reset };
    }
  }

  flush(): string {
    if (this.mode === 'inside') return '';
    const out = this.pending;
    this.pending = '';
    return out;
  }
}

const INTERNAL_TAGS = ['retrieved_memory', 'tool_results', 'conversation_summary', 'attachment', 'constraints', 'external_memory'];
const TAG_RE = new RegExp(`<\\/?\\s*(?:${INTERNAL_TAGS.join('|')})\\s*>`, 'i');

/**
 * Removes COGNITION's internal context markup if a model echoes it into its answer (observed with
 * qwen3:4b): whole echoed blocks and stray tags are dropped while streaming. Never alters other text.
 */
export class FenceEchoFilter {
  private pending = '';
  private inside = false;

  push(text: string): string {
    this.pending += text;
    let out = '';
    for (;;) {
      const m = TAG_RE.exec(this.pending);
      if (!m) {
        // Hold back a possible partial tag at the end.
        const lt = this.pending.lastIndexOf('<');
        const hold = lt >= 0 && this.pending.length - lt < 26 ? lt : this.pending.length;
        if (!this.inside) out += this.pending.slice(0, hold);
        this.pending = this.pending.slice(hold);
        return out;
      }
      const closing = /^<\s*\//.test(m[0]);
      if (!this.inside) out += this.pending.slice(0, m.index);
      this.inside = !closing;
      this.pending = this.pending.slice(m.index + m[0].length);
    }
  }

  flush(): string {
    const rest = this.inside ? '' : this.pending;
    this.pending = '';
    return rest;
  }
}
