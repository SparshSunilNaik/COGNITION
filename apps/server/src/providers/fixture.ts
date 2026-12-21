import type { ModelInfo } from '@cognition/contracts';
import { type ChatChunk, type ChatRequest, type HealthResult, type Provider, ProviderError, ReasoningFilter, estimateTokens } from './types.ts';
import { sleep } from '../util.ts';

/**
 * Deterministic FIXTURE provider. It is NOT a language model.
 *
 * It exists so the cognitive pipeline (streaming, cancellation, planning, tools, memory,
 * reflection) can be verified reproducibly without inference. It answers by reading the
 * assembled context like an idealised reader: tool results first, then retrieved memory,
 * otherwise an explicit "fixture response" string. Results produced with it are always
 * labelled as fixture results and must never be presented as model capability.
 */
export class FixtureProvider implements Provider {
  readonly kind = 'fixture' as const;
  readonly isFixture = true;
  readonly id = 'fixture';
  readonly label = 'Fixture (not a model)';
  readonly baseUrl = 'fixture://local';
  delayMs: number;

  constructor(opts: { delayMs?: number } = {}) {
    this.delayMs = opts.delayMs ?? 4;
  }

  async health(): Promise<HealthResult> {
    return { ok: true, latencyMs: 0, version: 'fixture-1' };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: 'fixture-reader', provider: this.id, label: 'fixture-reader', contextLength: 8192, capabilities: ['completion', 'fixture'] }];
  }

  async *chat(req: ChatRequest): AsyncGenerator<ChatChunk> {
    const started = performance.now();
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const all = req.messages.map((m) => m.content).join('\n');
    if (req.model !== 'fixture-reader') throw new ProviderError('model_not_found', `Model ${req.model} not found`, 404);
    if (lastUser.includes('[[fixture:unreachable]]')) throw new ProviderError('unreachable', 'fixture: connection refused');
    if (lastUser.includes('[[fixture:error]]')) throw new ProviderError('http_error', 'fixture: simulated provider failure', 500);

    for (let i = 0; i < 3; i++) {
      await sleep(this.delayMs, req.signal).catch(() => {
        throw new ProviderError('cancelled', 'Cancelled');
      });
      yield { type: 'reasoning', tokens: 1 };
    }

    let text: string;
    if (req.format) {
      text = lastUser.includes('[[fixture:invalid-plan]]') ? '{"steps": "not-a-list"' : JSON.stringify(fixturePlan(lastUser));
    } else {
      text = fixtureAnswer(lastUser, all);
    }
    if (lastUser.includes('[[fixture:markdown]]') && !req.format) text = FIXTURE_MARKDOWN;
    if (lastUser.includes('[[fixture:leak]]') && !req.format) text = `private musing that must never be shown</think>${text}`;

    const slow = lastUser.includes('[[fixture:slow]]');
    const pieces = slow ? (text + ' ' + 'More streamed text. '.repeat(60)).match(/.{1,6}/gs) ?? [] : text.match(/.{1,12}/gs) ?? [];
    const filter = new ReasoningFilter();
    let reasoning = 3;
    for (const p of pieces) {
      try {
        await sleep(slow ? 40 : this.delayMs, req.signal);
      } catch {
        const r = req.signal.reason;
        throw r instanceof ProviderError ? r : new ProviderError('cancelled', 'Cancelled');
      }
      const out = filter.push(p);
      if (out.reset) yield { type: 'reset' };
      if (out.reasoningTokens) {
        reasoning += out.reasoningTokens;
        yield { type: 'reasoning', tokens: out.reasoningTokens };
      }
      if (out.visible) yield { type: 'text', text: out.visible };
    }
    const tail = filter.flush();
    if (tail) yield { type: 'text', text: tail };
    yield {
      type: 'done',
      usage: {
        promptTokens: estimateTokens(all),
        completionTokens: estimateTokens(text) + reasoning,
        reasoningTokens: reasoning,
        totalMs: Math.round(performance.now() - started),
        loadMs: 0,
        estimated: true,
      },
    };
  }

  /** Hashed bag-of-words vectors: deterministic and similarity-preserving for word overlap. */
  async embed(_model: string, inputs: string[]): Promise<number[][]> {
    return inputs.map((s) => {
      const v = new Array<number>(64).fill(0);
      for (const w of words(s.replace(/^search_(query|document):\s*/, ''))) {
        let h = 2166136261;
        for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
        v[Math.abs(h) % 64] += 1;
      }
      return v;
    });
  }
}

const STOP = new Set('the a an of to is are was what which who how my me i you your and or in on for with do does did it this that be at by from as tell please about can could would should will'.split(' '));
function words(s: string): string[] {
  return s.toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => !STOP.has(w) && w.length > 1) ?? [];
}

function requestFromPlannerPrompt(s: string): string {
  const m = s.match(/REQUEST:\s*([\s\S]*?)(?:\n[A-Z ]+:|$)/);
  return (m?.[1] ?? s).trim();
}

export function fixturePlan(prompt: string) {
  const request = requestFromPlannerPrompt(prompt);
  const steps: { title: string; tool: string | null; args: Record<string, unknown> }[] = [];
  const expr = request.match(/(-?\d[\d.,]*\s*(?:[-+*/^×÷]\s*\(?\s*-?\d[\d.,]*\s*\)?\s*)+)/);
  if (/\b(today|date|time|day of the week|weekday)\b/i.test(request)) steps.push({ title: 'Read the current date and time', tool: 'clock.now', args: {} });
  if (expr) steps.push({ title: 'Evaluate the arithmetic exactly', tool: 'math.evaluate', args: { expression: expr[1].replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/').trim() } });
  const rem = request.match(/remember that (.+)/i);
  if (rem) steps.push({ title: 'Store the fact in memory', tool: 'memory.remember', args: { title: rem[1].slice(0, 60), content: rem[1] } });
  if (/\bfiles?\b/i.test(request)) steps.push({ title: 'List files in the workspace folder', tool: 'files.list', args: {} });
  return { goal: request.slice(0, 120), steps };
}

function fixtureAnswer(question: string, context: string): string {
  const tool = [...context.matchAll(/"result"\s*:\s*("?)([^",}\n]+)\1/g)].map((m) => m[2]).at(-1);
  if (tool) return `The result is ${tool}.`;
  const memBlock = context.match(/<retrieved_memory>([\s\S]*?)<\/retrieved_memory>/)?.[1];
  if (memBlock) {
    const q = new Set(words(question));
    let best = '';
    let bestScore = 0;
    for (const line of memBlock.split('\n')) {
      const content = line.replace(/^\s*-\s*\[[^\]]*\]\s*/, '').trim();
      if (!content) continue;
      const score = words(content).filter((w) => q.has(w)).length;
      if (score > bestScore) {
        best = content;
        bestScore = score;
      }
    }
    if (best) return `From memory: ${best}`;
  }
  const constraint = context.match(/<constraints>([\s\S]*?)<\/constraints>/)?.[1];
  const quoted = constraint?.match(/["“']([^"”']{2,40})["”']/)?.[1];
  const prefix = quoted ? `${quoted} ` : '';
  return `${prefix}Fixture response to: ${question.replace(/\[\[fixture:[a-z-]+\]\]/g, '').trim().slice(0, 80)}`;
}

const FIXTURE_MARKDOWN = [
  '## Fixture formatting sample',
  '',
  'A list, **bold**, `inline code` and a [safe link](https://example.org) — plus an unsafe one: [bad](javascript:alert(1)).',
  '',
  '- first item',
  '- second item',
  '',
  '```typescript',
  'export function add(a: number, b: number): number {',
  '  return a + b;',
  '}',
  '```',
  '',
  '| Approach | Time | Memory |',
  '| --- | --- | --- |',
  '| Two pointers | O(n) | O(1) |',
  '| Reverse | O(n) | O(n) |',
  '',
  'Inline math $e^{i\\pi} + 1 = 0$ and display math:',
  '',
  '$$\\int_0^1 x^2\\,dx = \\tfrac{1}{3}$$',
  '',
  '<script>alert(1)</script>',
].join('\n');
