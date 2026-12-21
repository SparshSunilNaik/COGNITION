import type { ModelInfo } from '@cognition/contracts';
import {
  type ChatChunk,
  type ChatRequest,
  type HealthResult,
  type Provider,
  ProviderError,
  ReasoningFilter,
  estimateTokens,
  idleTimeout,
  mapFetchError,
  readLines,
} from './types.ts';

/**
 * Adapter for OpenAI-compatible local servers: MLX (`mlx_lm.server`), LM Studio, llama.cpp
 * `llama-server`, vLLM and similar. COGNITION sends no API key and is meant for loopback endpoints.
 */
export class OpenAICompatibleProvider implements Provider {
  readonly kind = 'openai-compatible' as const;
  readonly isFixture = false;
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;

  constructor(opts: { id: string; label: string; baseUrl: string }) {
    this.id = opts.id;
    this.label = opts.label;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  }

  async health(signal?: AbortSignal): Promise<HealthResult> {
    const t = performance.now();
    try {
      const res = await fetch(`${this.baseUrl}/v1/models`, { signal: signal ?? AbortSignal.timeout(2500) });
      if (!res.ok) return { ok: false, latencyMs: null, error: `HTTP ${res.status}` };
      return { ok: true, latencyMs: Math.round(performance.now() - t) };
    } catch (err) {
      return { ok: false, latencyMs: null, error: mapFetchError(err, signal ?? new AbortController().signal).message };
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const res = await fetch(`${this.baseUrl}/v1/models`, { signal: signal ?? AbortSignal.timeout(4000) });
    if (!res.ok) throw new ProviderError('http_error', `HTTP ${res.status}`, res.status);
    const body = (await res.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => ({ id: m.id, provider: this.id, label: m.id, capabilities: ['completion'] }));
  }

  async *chat(req: ChatRequest): AsyncGenerator<ChatChunk> {
    const timer = idleTimeout(req.signal, 90_000, 180_000);
    const started = performance.now();
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: req.model,
          messages: req.messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.seed !== undefined ? { seed: req.seed } : {}),
          ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
          ...(req.format ? { response_format: { type: 'json_schema', json_schema: { name: 'output', schema: req.format } } } : {}),
        }),
        signal: timer.signal,
      });
    } catch (err) {
      timer.dispose();
      throw mapFetchError(err, timer.signal);
    }
    if (!res.ok || !res.body) {
      timer.dispose();
      const text = await res.text().catch(() => '');
      if (res.status === 404) throw new ProviderError('model_not_found', `Model ${req.model} not found`, 404);
      throw new ProviderError('http_error', `HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    const filter = new ReasoningFilter();
    let reasoning = 0;
    let text = '';
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
    let doneReason: string | undefined;
    try {
      for await (const line of readLines(res.body, timer.touch)) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') break;
        let chunk: {
          choices?: { delta?: { content?: string; reasoning_content?: string; reasoning?: string }; finish_reason?: string }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          error?: { message?: string };
        };
        try {
          chunk = JSON.parse(data);
        } catch {
          throw new ProviderError('bad_response', 'Malformed SSE chunk');
        }
        if (chunk.error) throw new ProviderError('http_error', chunk.error.message ?? 'Provider error');
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) doneReason = choice.finish_reason;
        const r = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
        if (r) {
          reasoning += 1;
          yield { type: 'reasoning', tokens: 1 };
        }
        const c = choice?.delta?.content;
        if (c) {
          const out = filter.push(c);
          if (out.reset) {
            text = '';
            yield { type: 'reset' };
          }
          if (out.reasoningTokens) {
            reasoning += out.reasoningTokens;
            yield { type: 'reasoning', tokens: out.reasoningTokens };
          }
          if (out.visible) {
            text += out.visible;
            yield { type: 'text', text: out.visible };
          }
        }
      }
      const tail = filter.flush();
      if (tail) {
        text += tail;
        yield { type: 'text', text: tail };
      }
      const promptChars = req.messages.reduce((n, m) => n + m.content.length, 0);
      yield {
        type: 'done',
        doneReason,
        usage: {
          promptTokens: usage?.prompt_tokens ?? Math.ceil(promptChars / 3.6),
          completionTokens: usage?.completion_tokens ?? estimateTokens(text) + reasoning,
          reasoningTokens: reasoning,
          totalMs: Math.round(performance.now() - started),
          loadMs: 0,
          estimated: !usage,
        },
      };
    } catch (err) {
      throw mapFetchError(err, timer.signal);
    } finally {
      timer.dispose();
    }
  }

  async embed(model: string, inputs: string[], signal?: AbortSignal): Promise<number[][]> {
    const res = await fetch(`${this.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: inputs }),
      signal: signal ?? AbortSignal.timeout(30_000),
    }).catch((err) => {
      throw mapFetchError(err, signal ?? new AbortController().signal);
    });
    if (!res.ok) throw new ProviderError('http_error', `HTTP ${res.status}`, res.status);
    const body = (await res.json()) as { data?: { embedding: number[] }[] };
    if (!body.data || body.data.length !== inputs.length) throw new ProviderError('bad_response', 'Embedding response shape mismatch');
    return body.data.map((d) => d.embedding);
  }
}
