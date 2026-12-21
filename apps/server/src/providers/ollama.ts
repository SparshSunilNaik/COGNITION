import type { ModelInfo } from '@cognition/contracts';
import {
  type ChatChunk,
  type ChatRequest,
  type HealthResult,
  type Provider,
  ProviderError,
  ReasoningFilter,
  idleTimeout,
  mapFetchError,
  readLines,
} from './types.ts';

interface OllamaChunk {
  message?: { role: string; content?: string; thinking?: string };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  total_duration?: number;
  load_duration?: number;
  error?: string;
}

/**
 * Ollama adapter (https://github.com/ollama/ollama/blob/main/docs/api.md).
 *
 * Reasoning models (e.g. qwen3) stream their chain-of-thought in `message.thinking` when the
 * `think` flag is omitted. COGNITION counts those tokens to show a truthful "reasoning" state
 * but never forwards their text. `think:false` is deliberately NOT sent: on some builds it causes
 * the reasoning to leak into `content` (verified against Ollama 0.40.25 + qwen3:4b).
 */
export class OllamaProvider implements Provider {
  readonly kind = 'ollama' as const;
  readonly isFixture = false;
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  private showCache = new Map<string, Partial<ModelInfo>>();

  constructor(opts: { id?: string; label?: string; baseUrl: string }) {
    this.id = opts.id ?? 'ollama';
    this.label = opts.label ?? 'Ollama';
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  }

  async health(signal?: AbortSignal): Promise<HealthResult> {
    const t = performance.now();
    try {
      const res = await fetch(`${this.baseUrl}/api/version`, { signal: signal ?? AbortSignal.timeout(2500) });
      if (!res.ok) return { ok: false, latencyMs: null, error: `HTTP ${res.status}` };
      const body = (await res.json()) as { version?: string };
      return { ok: true, latencyMs: Math.round(performance.now() - t), version: body.version };
    } catch (err) {
      return { ok: false, latencyMs: null, error: mapFetchError(err, signal ?? new AbortController().signal).message };
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const res = await fetch(`${this.baseUrl}/api/tags`, { signal: signal ?? AbortSignal.timeout(4000) });
    if (!res.ok) throw new ProviderError('http_error', `HTTP ${res.status}`, res.status);
    const body = (await res.json()) as {
      models?: { name: string; size?: number; digest?: string; details?: { parameter_size?: string; quantization_level?: string; family?: string } }[];
    };
    const models = await Promise.all(
      (body.models ?? []).map(async (m) => {
        const extra = await this.show(m.name).catch(() => ({}) as Partial<ModelInfo>);
        const info: ModelInfo = {
          id: m.name,
          provider: this.id,
          label: m.name,
          sizeBytes: m.size,
          parameterSize: m.details?.parameter_size,
          quantization: m.details?.quantization_level,
          family: m.details?.family,
          digest: m.digest,
          capabilities: extra.capabilities ?? [],
          contextLength: extra.contextLength,
        };
        return info;
      }),
    );
    return models;
  }

  private async show(model: string): Promise<Partial<ModelInfo>> {
    const cached = this.showCache.get(model);
    if (cached) return cached;
    const res = await fetch(`${this.baseUrl}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return {};
    const body = (await res.json()) as { capabilities?: string[]; model_info?: Record<string, unknown> };
    let contextLength: number | undefined;
    for (const [k, v] of Object.entries(body.model_info ?? {})) {
      if (k.endsWith('.context_length') && typeof v === 'number') contextLength = v;
    }
    const info = { capabilities: body.capabilities ?? [], contextLength };
    this.showCache.set(model, info);
    return info;
  }

  async *chat(req: ChatRequest): AsyncGenerator<ChatChunk> {
    const timer = idleTimeout(req.signal, 90_000, 180_000);
    const started = performance.now();
    const options: Record<string, unknown> = {};
    if (req.temperature !== undefined) options.temperature = req.temperature;
    if (req.seed !== undefined) options.seed = req.seed;
    if (req.maxTokens !== undefined) options.num_predict = req.maxTokens;
    if (req.contextTokens !== undefined) options.num_ctx = req.contextTokens;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: req.model,
          messages: req.messages,
          stream: true,
          options,
          ...(req.format ? { format: req.format } : {}),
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
      if (res.status === 404 || /not found/i.test(text)) throw new ProviderError('model_not_found', `Model ${req.model} not found`, 404);
      throw new ProviderError('http_error', `HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    const filter = new ReasoningFilter();
    let reasoningTokens = 0;
    let textChars = 0;
    try {
      for await (const line of readLines(res.body, timer.touch)) {
        let chunk: OllamaChunk;
        try {
          chunk = JSON.parse(line) as OllamaChunk;
        } catch {
          throw new ProviderError('bad_response', 'Malformed stream line from Ollama');
        }
        if (chunk.error) {
          if (/not found/i.test(chunk.error)) throw new ProviderError('model_not_found', chunk.error);
          throw new ProviderError('http_error', chunk.error);
        }
        if (chunk.message?.thinking) {
          reasoningTokens += 1;
          yield { type: 'reasoning', tokens: 1 };
        }
        if (chunk.message?.content) {
          const out = filter.push(chunk.message.content);
          if (out.reset) yield { type: 'reset' };
          if (out.reasoningTokens) {
            reasoningTokens += out.reasoningTokens;
            yield { type: 'reasoning', tokens: out.reasoningTokens };
          }
          if (out.visible) {
            textChars += out.visible.length;
            yield { type: 'text', text: out.visible };
          }
        }
        if (chunk.done) {
          const tail = filter.flush();
          if (tail) {
            textChars += tail.length;
            yield { type: 'text', text: tail };
          }
          yield {
            type: 'done',
            doneReason: chunk.done_reason,
            usage: {
              promptTokens: chunk.prompt_eval_count ?? 0,
              completionTokens: chunk.eval_count ?? 0,
              reasoningTokens,
              totalMs: chunk.total_duration ? Math.round(chunk.total_duration / 1e6) : Math.round(performance.now() - started),
              loadMs: chunk.load_duration ? Math.round(chunk.load_duration / 1e6) : 0,
              estimated: chunk.prompt_eval_count === undefined,
            },
          };
          return;
        }
      }
      throw new ProviderError('bad_response', `Stream ended before completion (${textChars} chars received)`);
    } catch (err) {
      throw mapFetchError(err, timer.signal);
    } finally {
      timer.dispose();
    }
  }

  async embed(model: string, inputs: string[], signal?: AbortSignal): Promise<number[][]> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/embed`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, input: inputs }),
        signal: signal ?? AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw mapFetchError(err, signal ?? new AbortController().signal);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 404 || /not found/i.test(text)) throw new ProviderError('model_not_found', `Embedding model ${model} not found`, 404);
      throw new ProviderError('http_error', `HTTP ${res.status}`, res.status);
    }
    const body = (await res.json()) as { embeddings?: number[][] };
    if (!Array.isArray(body.embeddings) || body.embeddings.length !== inputs.length) {
      throw new ProviderError('bad_response', 'Embedding response shape mismatch');
    }
    return body.embeddings;
  }
}
