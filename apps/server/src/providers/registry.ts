import type { ModelInfo, ProviderHealth, Settings } from '@cognition/contracts';
import { FixtureProvider } from './fixture.ts';
import { OllamaProvider } from './ollama.ts';
import { OpenAICompatibleProvider } from './openai-compatible.ts';
import { type Provider, ProviderError } from './types.ts';

/** Only loopback endpoints are accepted unless the owner explicitly allows remote ones. */
export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname);
  } catch {
    return false;
  }
}

export class ProviderRegistry {
  private providers = new Map<string, Provider>();
  private healthCache = new Map<string, { at: number; value: ProviderHealth }>();
  readonly fixture: FixtureProvider | null;

  constructor(opts: { enableFixture: boolean }) {
    this.fixture = opts.enableFixture ? new FixtureProvider() : null;
  }

  configure(settings: Settings): void {
    this.providers.clear();
    this.healthCache.clear();
    const o = settings.providers.ollama;
    if (o.enabled && isLoopbackUrl(o.baseUrl)) this.providers.set('ollama', new OllamaProvider({ baseUrl: o.baseUrl }));
    for (const p of settings.providers.openaiCompatible) {
      if (p.enabled && isLoopbackUrl(p.baseUrl)) this.providers.set(p.id, new OpenAICompatibleProvider({ id: p.id, label: p.label, baseUrl: p.baseUrl }));
    }
    if (this.fixture) this.providers.set('fixture', this.fixture);
  }

  /** Test hook: register an arbitrary provider. */
  register(p: Provider): void {
    this.providers.set(p.id, p);
  }

  list(): Provider[] {
    return [...this.providers.values()];
  }

  get(id: string): Provider {
    const p = this.providers.get(id);
    if (!p) throw new ProviderError('unreachable', `Provider “${id}” is not configured`);
    return p;
  }

  has(id: string): boolean {
    return this.providers.has(id);
  }

  async health(force = false): Promise<ProviderHealth[]> {
    return Promise.all(this.list().map((p) => this.healthOf(p, force)));
  }

  async healthOf(p: Provider, force = false): Promise<ProviderHealth> {
    const cached = this.healthCache.get(p.id);
    if (!force && cached && Date.now() - cached.at < 5_000) return cached.value;
    const h = await p.health();
    let models: ModelInfo[] = [];
    let error = h.error;
    if (h.ok) {
      try {
        models = await p.listModels();
      } catch (err) {
        error = (err as Error).message;
      }
    }
    const value: ProviderHealth = {
      id: p.id,
      kind: p.kind,
      label: p.label,
      baseUrl: p.baseUrl,
      ok: h.ok,
      latencyMs: h.latencyMs,
      version: h.version,
      error,
      models,
      isFixture: p.isFixture,
    };
    this.healthCache.set(p.id, { at: Date.now(), value });
    return value;
  }

  async modelInfo(providerId: string, model: string): Promise<ModelInfo | undefined> {
    const p = this.providers.get(providerId);
    if (!p) return undefined;
    const h = await this.healthOf(p);
    return h.models.find((m) => m.id === model);
  }
}
