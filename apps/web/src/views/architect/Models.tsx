import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ProviderHealth, Settings } from '@cognition/contracts';
import { get, patch } from '../../lib/api';
import { useStore } from '../../lib/store';
import { bytes, isEmbeddingModel, num } from '../../lib/format';
import { useApi, Section, Explain, Empty, ErrorNote, Switch, Notice, errorText, useBusy } from './kit';

interface ModelsResponse {
  providers: ProviderHealth[];
  defaultProvider: string;
  defaultModel: string;
  embeddingModel: string;
}
type Endpoint = Settings['providers']['openaiCompatible'][number];

const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);
const KIND_LABEL: Record<ProviderHealth['kind'], string> = { ollama: 'Ollama', 'openai-compatible': 'OpenAI-compatible server', fixture: 'Test fixture' };
const ID_RE = /^[a-z0-9-]{1,40}$/;

function fixFor(p: ProviderHealth): string {
  if (p.kind === 'ollama') return 'Open the Ollama app, or run `ollama serve`, then refresh.';
  return `Start the server at ${p.baseUrl}, then refresh. For MLX: \`mlx_lm.server --model <model> --port 8080\`. For LM Studio: start its local server.`;
}
/** Renders text with `code` spans. */
function Cmd({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) => (part.startsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part))}
    </>
  );
}

// ───────────────────────────── providers ─────────────────────────────

function Providers({ data, settings, error, loading, refreshing, onRefresh }: { data: ModelsResponse | null; settings: Settings | null; error: string | null; loading: boolean; refreshing: boolean; onRefresh: () => void }) {
  return (
    <Section
      title="Models"
      description="Local model servers, what each has installed, and whether it is responding."
      actions={
        <button className="btn btn--small" disabled={refreshing} onClick={onRefresh}>
          {refreshing ? 'Checking…' : 'Check again'}
        </button>
      }
    >
      <Explain
        what={
          <>
            COGNITION talks only to model servers running on this computer: Ollama, and OpenAI-compatible servers such as MLX (<code>mlx_lm.server</code>) or LM Studio. It lists what each one reports as installed and measures how quickly it answers.
          </>
        }
        limits={
          <>
            Nothing is downloaded automatically. Install a model with your provider, for example <code>ollama pull qwen3:4b</code>, then check again. Only loopback addresses (127.0.0.1, localhost) are accepted, so prompts never leave this machine. Sizes and capabilities are what the provider reports.
          </>
        }
      />
      {error && <ErrorNote error={error} onRetry={onRefresh} />}
      {!loading && !error && data?.providers.length === 0 && <Empty>No providers are enabled. Turn on Ollama or add an OpenAI-compatible endpoint under Provider endpoints below.</Empty>}
      {data?.providers.map((p) => {
        const chat = p.models.filter((m) => !isEmbeddingModel(m));
        return (
          <section key={p.id} className="provider" aria-labelledby={`prov-${p.id}`}>
            <header className="provider__head">
              <h3 id={`prov-${p.id}`}>{p.label}</h3>
              <span className="chip-row">
                {p.ok ? <span className="chip chip--verified">Reachable</span> : <span className="chip chip--fault">Not reachable</span>}
              </span>
            </header>
            <dl className="provider__facts">
              <div className="fact">
                <dt className="readout">Kind</dt>
                <dd>{KIND_LABEL[p.kind]}</dd>
              </div>
              <div className="fact">
                <dt className="readout">Address</dt>
                <dd className="mono">{p.baseUrl}</dd>
              </div>
              <div className="fact">
                <dt className="readout">Response time</dt>
                <dd>{p.latencyMs == null ? '—' : `${p.latencyMs} ms`}</dd>
              </div>
              <div className="fact">
                <dt className="readout">Version</dt>
                <dd>{p.version ?? '—'}</dd>
              </div>
              <div className="fact">
                <dt className="readout">Installed</dt>
                <dd>
                  {chat.length} chat, {p.models.length - chat.length} embedding
                </dd>
              </div>
            </dl>
            {!p.ok && (
              <Notice tone="fault" title={p.error ? `Not reachable: ${p.error}` : 'Not reachable'}>
                <Cmd text={fixFor(p)} />
              </Notice>
            )}
            {p.ok && p.models.length === 0 && (
              <Notice title="No models installed">
                <Cmd text={p.kind === 'ollama' ? 'Install one with `ollama pull qwen3:4b`, then check again.' : 'Load a model in this server, then check again.'} />
              </Notice>
            )}
            {p.models.length > 0 && (
              <div className="table-wrap">
                <table className="table models-table">
                  <colgroup>
                    <col style={{ width: '22%' }} />
                    <col style={{ width: '9%' }} />
                    <col style={{ width: '10%' }} />
                    <col style={{ width: '12%' }} />
                    <col style={{ width: '19%' }} />
                    <col style={{ width: '8%' }} />
                    <col style={{ width: '9%' }} />
                    <col style={{ width: '11%' }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">Model</th>
                      <th scope="col" className="num">
                        Parameters
                      </th>
                      <th scope="col">Quantization</th>
                      <th scope="col" className="num">
                        Context
                      </th>
                      <th scope="col">Capabilities</th>
                      <th scope="col" className="num">
                        Size
                      </th>
                      <th scope="col">Digest</th>
                      <th scope="col">Role</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.models.map((m) => {
                      const isDefault = settings?.defaultProvider === p.id && settings.defaultModel === m.id;
                      const isEmbed = p.kind === 'ollama' && settings?.embeddingModel === m.id;
                      return (
                        <tr key={m.id}>
                          <td>
                            <strong className="tool-name">{m.label}</strong>
                            {m.family && <span className="readout">{m.family}</span>}
                          </td>
                          <td className="num">{m.parameterSize ?? '—'}</td>
                          <td>{m.quantization ?? '—'}</td>
                          <td className="num">{m.contextLength ? `${num(m.contextLength)} tokens` : '—'}</td>
                          <td>
                            <span className="chip-row">
                              {m.capabilities.length
                                ? m.capabilities.map((c) => (
                                    <span key={c} className={`chip ${c === 'embedding' ? 'chip--ion' : c === 'fixture' ? 'chip--caution' : ''}`}>
                                      {c}
                                    </span>
                                  ))
                                : '—'}
                            </span>
                          </td>
                          <td className="num">{m.sizeBytes ? bytes(m.sizeBytes) : '—'}</td>
                          <td className="mono">{m.digest ? m.digest.slice(0, 12) : '—'}</td>
                          <td>
                            <span className="chip-row">
                              {isDefault && <span className="chip">Default model</span>}
                              {isEmbed && <span className="chip chip--ion">Embedding model</span>}
                              {!isDefault && !isEmbed && <span className="readout">—</span>}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
    </Section>
  );
}

// ───────────────────────────── defaults ─────────────────────────────

function Defaults({ models, settings, onSaved }: { models: ModelsResponse | null; settings: Settings; onSaved: (s: Settings) => void }) {
  const [model, setModel] = useState(`${settings.defaultProvider}::${settings.defaultModel}`);
  const [embedding, setEmbedding] = useState(settings.embeddingModel);
  const [ctx, setCtx] = useState(String(settings.contextTokens));
  const [temp, setTemp] = useState(String(settings.temperature));
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();
  useEffect(() => {
    setModel(`${settings.defaultProvider}::${settings.defaultModel}`);
    setEmbedding(settings.embeddingModel);
    setCtx(String(settings.contextTokens));
    setTemp(String(settings.temperature));
  }, [settings]);

  const providers = models?.providers ?? [];
  const sep = model.indexOf('::');
  const provId = model.slice(0, sep);
  const modelId = model.slice(sep + 2);
  const chosen = providers.find((p) => p.id === provId)?.models.find((m) => m.id === modelId);
  const knownDefault = providers.some((p) => p.id === settings.defaultProvider && p.models.some((m) => m.id === settings.defaultModel));
  const ollama = providers.find((p) => p.kind === 'ollama');
  const embedModels = ollama?.models.filter(isEmbeddingModel) ?? [];
  const ctxN = Number(ctx);
  const tempN = Number(temp);
  const ctxOk = Number.isInteger(ctxN) && ctxN >= 1024 && ctxN <= 131072;
  const tempOk = temp.trim() !== '' && Number.isFinite(tempN) && tempN >= 0 && tempN <= 2;
  const dirty = model !== `${settings.defaultProvider}::${settings.defaultModel}` || embedding !== settings.embeddingModel || ctxN !== settings.contextTokens || tempN !== settings.temperature;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ctxOk || !tempOk || !dirty) return;
    void run(
      'save',
      async () => {
        const r = await patch<{ settings: Settings }>('/api/settings', { defaultProvider: provId, defaultModel: modelId, embeddingModel: embedding, contextTokens: ctxN, temperature: tempN });
        setError(null);
        onSaved(r.settings);
        toast('success', 'Model defaults saved');
        void useStore.getState().loadModels();
      },
      (err) => setError(errorText(err)),
    );
  };

  return (
    <Section title="Defaults" description="The model new conversations use, and how much each response may read.">
      <form className="arch-form" onSubmit={submit} aria-label="Model defaults" noValidate>
        <div className="arch-form__row">
          <div className="field">
            <label htmlFor="def-model">Default model</label>
            <select id="def-model" className="select" value={model} onChange={(e) => setModel(e.target.value)} aria-describedby="def-model-hint">
              {!knownDefault && <option value={`${settings.defaultProvider}::${settings.defaultModel}`}>{settings.defaultModel ? `${settings.defaultModel} (not available)` : 'None chosen'}</option>}
              {providers.map((p) => (
                <optgroup key={p.id} label={p.isFixture ? 'Fixture — tests the pipeline, not a model' : p.label}>
                  {p.models
                    .filter((m) => !isEmbeddingModel(m))
                    .map((m) => (
                      <option key={m.id} value={`${p.id}::${m.id}`}>
                        {m.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <p id="def-model-hint" className="field-hint">
              A conversation keeps the model it started with; you can switch per conversation from the model picker.
            </p>
          </div>
          <div className="field">
            <label htmlFor="def-embed">Embedding model</label>
            <select id="def-embed" className="select" value={embedding} onChange={(e) => setEmbedding(e.target.value)} aria-describedby="def-embed-hint">
              {!embedModels.some((m) => m.id === embedding) && <option value={embedding}>{embedding ? `${embedding} (not installed)` : 'None'}</option>}
              {embedModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <p id="def-embed-hint" className="field-hint">
              Served by Ollama, used for semantic memory search. Without it, search uses keywords only. Install with <code>ollama pull nomic-embed-text</code>.
            </p>
          </div>
        </div>
        <div className="arch-form__row">
          <div className="field">
            <label htmlFor="def-ctx">Context size</label>
            <div className="unit-input">
              <input id="def-ctx" className="input" type="number" min={1024} max={131072} step={1024} value={ctx} aria-invalid={!ctxOk} aria-describedby="def-ctx-hint" onChange={(e) => setCtx(e.target.value)} />
              <span className="readout">tokens</span>
            </div>
            <p id="def-ctx-hint" className={ctxOk ? 'field-hint' : 'field-error'}>
              {ctxOk ? 'How much a response may read: conversation, memories and tool results. 1,024 to 131,072. Larger is slower and uses more memory.' : 'Enter a whole number from 1,024 to 131,072.'}
            </p>
            {ctxOk && chosen?.contextLength && ctxN > chosen.contextLength && (
              <p className="field-error">
                {chosen.label} supports {num(chosen.contextLength)} tokens; anything beyond that is cut off by the provider.
              </p>
            )}
          </div>
          <div className="field">
            <label htmlFor="def-temp">Temperature</label>
            <input id="def-temp" className="input" type="number" min={0} max={2} step={0.1} value={temp} aria-invalid={!tempOk} aria-describedby="def-temp-hint" onChange={(e) => setTemp(e.target.value)} />
            <p id="def-temp-hint" className={tempOk ? 'field-hint' : 'field-error'}>
              {tempOk ? '0 gives the most repeatable answers, higher values more varied ones. 0 to 2. Laboratory runs always use 0.' : 'Enter a number from 0 to 2.'}
            </p>
          </div>
        </div>
        {error && <ErrorNote error={error} />}
        <div className="arch-form__actions">
          <button type="submit" className="btn btn--primary btn--small" disabled={!dirty || !ctxOk || !tempOk || busy === 'save'}>
            {busy === 'save' ? 'Saving…' : 'Save defaults'}
          </button>
          {!dirty && <span className="readout">No unsaved changes</span>}
        </div>
      </form>
    </Section>
  );
}

// ───────────────────────────── endpoints ─────────────────────────────

function Endpoints({ settings, onSaved }: { settings: Settings; onSaved: (s: Settings) => void }) {
  const [ollamaUrl, setOllamaUrl] = useState(settings.providers.ollama.baseUrl);
  const [ollamaOn, setOllamaOn] = useState(settings.providers.ollama.enabled);
  const [list, setList] = useState<Endpoint[]>(settings.providers.openaiCompatible);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();
  useEffect(() => {
    setOllamaUrl(settings.providers.ollama.baseUrl);
    setOllamaOn(settings.providers.ollama.enabled);
    setList(settings.providers.openaiCompatible);
  }, [settings]);

  const original = JSON.stringify(settings.providers);
  const next = { ollama: { baseUrl: ollamaUrl.trim(), enabled: ollamaOn }, openaiCompatible: list.map((x) => ({ ...x, id: x.id.trim(), label: x.label.trim(), baseUrl: x.baseUrl.trim() })) };
  const dirty = JSON.stringify(next) !== original;
  const idProblem = (x: Endpoint, i: number) =>
    !ID_RE.test(x.id.trim()) ? 'Use 1–40 lowercase letters, digits or hyphens.' : x.id.trim() === 'ollama' || x.id.trim() === 'fixture' || list.some((y, j) => j < i && y.id.trim() === x.id.trim()) ? 'This ID is already used.' : null;
  const problems = list.map(idProblem);
  const valid = problems.every((p) => !p);
  const badUrl = (u: string) => !!error && error.includes(u.trim()) && u.trim() !== '';

  const update = (i: number, patchFn: Partial<Endpoint>) => setList((l) => l.map((x, j) => (j === i ? { ...x, ...patchFn } : x)));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || !valid) return;
    void run(
      'save',
      async () => {
        const r = await patch<{ settings: Settings }>('/api/settings', { providers: next });
        setError(null);
        onSaved(r.settings);
        toast('success', 'Provider endpoints saved');
        void useStore.getState().loadModels(true);
      },
      (err) => setError(errorText(err)),
    );
  };

  return (
    <Section title="Provider endpoints" description="Where COGNITION looks for model servers on this computer.">
      <form className="arch-form endpoints-form" onSubmit={submit} aria-label="Provider endpoints" noValidate>
        <div className="endpoint endpoint--ollama">
          <div className="field">
            <label htmlFor="ep-ollama">Ollama address</label>
            <input id="ep-ollama" className="input mono-input" value={ollamaUrl} aria-invalid={badUrl(ollamaUrl)} aria-describedby={badUrl(ollamaUrl) ? 'ep-ollama-err' : undefined} onChange={(e) => setOllamaUrl(e.target.value)} />
            {badUrl(ollamaUrl) && (
              <p id="ep-ollama-err" className="field-error">
                Only addresses on this computer are allowed.
              </p>
            )}
          </div>
          <div className="endpoint__switch">
            <Switch checked={ollamaOn} onChange={setOllamaOn} labelledBy="ep-ollama-on" />
            <span id="ep-ollama-on">Use Ollama</span>
          </div>
        </div>
        <div className="endpoints-intro">
        <h3 className="arch-h4">OpenAI-compatible servers</h3>
        <p className="arch-note">
          Any server that speaks the OpenAI chat API on this computer: MLX with <code>mlx_lm.server --model &lt;model&gt; --port 8080</code>, LM Studio’s local server on port 1234, or llama.cpp’s <code>llama-server</code>. Up to five.
        </p>
        </div>
        {list.length === 0 && <Empty>No OpenAI-compatible servers configured.</Empty>}
        {list.map((x, i) => (
          <div key={i} className="endpoint" role="group" aria-label={`Server ${x.label || x.id || i + 1}`}>
            <div className="field">
              <label htmlFor={`ep-id-${i}`}>ID</label>
              <input id={`ep-id-${i}`} className="input mono-input" value={x.id} aria-invalid={!!problems[i]} aria-describedby={problems[i] ? `ep-id-err-${i}` : undefined} onChange={(e) => update(i, { id: e.target.value })} />
              {problems[i] && (
                <p id={`ep-id-err-${i}`} className="field-error">
                  {problems[i]}
                </p>
              )}
            </div>
            <div className="field">
              <label htmlFor={`ep-label-${i}`}>Name</label>
              <input id={`ep-label-${i}`} className="input" value={x.label} maxLength={80} onChange={(e) => update(i, { label: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor={`ep-url-${i}`}>Address</label>
              <input id={`ep-url-${i}`} className="input mono-input" value={x.baseUrl} placeholder="http://127.0.0.1:8080" aria-invalid={badUrl(x.baseUrl)} aria-describedby={badUrl(x.baseUrl) ? `ep-url-err-${i}` : undefined} onChange={(e) => update(i, { baseUrl: e.target.value })} />
            {badUrl(x.baseUrl) && (
              <p id={`ep-url-err-${i}`} className="field-error">
                Only addresses on this computer are allowed.
              </p>
            )}
            </div>
            <div className="endpoint__switch">
              <Switch checked={x.enabled} onChange={(v) => update(i, { enabled: v })} labelledBy={`ep-on-${i}`} />
              <span id={`ep-on-${i}`}>Use</span>
            </div>
            <div className="endpoint__switch">
              <button type="button" className="btn btn--quiet btn--small" onClick={() => setList((l) => l.filter((_, j) => j !== i))} aria-label={`Remove ${x.label || x.id || 'server'}`}>
                Remove
              </button>
            </div>
          </div>
        ))}
        {list.length < 5 && (
          <div>
            <button type="button" className="btn btn--small" onClick={() => setList((l) => [...l, { id: `server-${l.length + 1}`, label: 'Local server', baseUrl: 'http://127.0.0.1:8080', enabled: true }])}>
              Add server
            </button>
          </div>
        )}
        {error && <ErrorNote error={error.startsWith('Only local') ? `${error}. Use an address on this computer, such as http://127.0.0.1:8080.` : error} />}
        <div className="arch-form__actions">
          <button type="submit" className="btn btn--primary btn--small" disabled={!dirty || !valid || busy === 'save'}>
            {busy === 'save' ? 'Saving…' : 'Save endpoints'}
          </button>
          {dirty ? (
            <button type="button" className="btn btn--quiet btn--small" onClick={() => {
                setOllamaUrl(settings.providers.ollama.baseUrl);
                setOllamaOn(settings.providers.ollama.enabled);
                setList(settings.providers.openaiCompatible);
                setError(null);
              }}>
              Discard changes
            </button>
          ) : (
            <span className="readout">No unsaved changes</span>
          )}
        </div>
      </form>
    </Section>
  );
}

export default function Models() {
  const [refreshing, setRefreshing] = useState(false);
  const models = useApi<ModelsResponse>('/api/models');
  const settings = useApi<{ settings: Settings; passphraseSet: boolean }>('/api/settings');
  const [s, setS] = useState<Settings | null>(null);
  const setModels = models.setData;
  useEffect(() => {
    if (settings.data) setS(settings.data.settings);
  }, [settings.data]);

  /** Asks every provider again, bypassing the short health cache. */
  const doRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      setModels(await get<ModelsResponse>('/api/models?refresh=1'));
    } catch (err) {
      toast('error', errorText(err));
    } finally {
      setRefreshing(false);
    }
  }, [setModels]);

  const saved = (next: Settings) => {
    setS(next);
    void doRefresh();
  };

  return (
    <>
      <Providers data={models.data} settings={s} error={models.error} loading={models.loading} refreshing={refreshing} onRefresh={() => void doRefresh()} />
      {settings.error && <ErrorNote error={settings.error} onRetry={settings.reload} />}
      {s && <Defaults models={models.data} settings={s} onSaved={saved} />}
      {s && <Endpoints settings={s} onSaved={saved} />}
    </>
  );
}
