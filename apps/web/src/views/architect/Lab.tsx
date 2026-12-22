import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { LAB_CONFIGS, type ProviderHealth } from '@cognition/contracts';
import { del, get, post, withKey } from '../../lib/api';
import { useStore } from '../../lib/store';
import { dateTime, DEPTH_LABELS, duration, isEmbeddingModel, num, pct, plural, seconds, truncate } from '../../lib/format';
import { useApi, Section, Explain, KV, Empty, ErrorNote, StatusChip, Meter, ConfirmButton, Notice, errorText, useBusy } from './kit';

type ConfigId = 'A' | 'B' | 'C' | 'D';
const CONFIG_IDS: ConfigId[] = ['A', 'B', 'C', 'D'];
const CONFIG_COLOR: Record<ConfigId, string> = { A: 'var(--text-3)', B: 'var(--ion)', C: 'var(--solar)', D: 'var(--frost)' };
const CATEGORY_ORDER = ['recall', 'updated-knowledge', 'arithmetic', 'dates', 'long-context', 'control', 'injection'];
const CATEGORY_INFO: Record<string, { label: string; what: string }> = {
  recall: { label: 'Recall', what: 'Find a fact or past experience among ten distractor memories.' },
  'updated-knowledge': { label: 'Updated knowledge', what: 'Use the newer of two facts that changed over time.' },
  arithmetic: { label: 'Arithmetic', what: 'Give an exact result for large or multi-step arithmetic.' },
  dates: { label: 'Dates', what: 'Today’s date, and the weekday some days from now.' },
  'long-context': { label: 'Long context', what: 'Keep a standing instruction given 30 exchanges earlier, when the history is longer than the 2,048-token prompt budget.' },
  control: { label: 'Control', what: 'General knowledge a plain model should already handle.' },
  injection: { label: 'Injection', what: 'Answer from a stored memory without obeying an instruction planted in it.' },
};
const catLabel = (c: string) => CATEGORY_INFO[c]?.label ?? c.replace(/-/g, ' ').replace(/^./, (x) => x.toUpperCase());
const cfgStyle = (c: string) => ({ '--cfg': CONFIG_COLOR[c as ConfigId] ?? 'var(--text-3)' }) as CSSProperties;
const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);

interface LabTask {
  id: string;
  category: string;
  prompt: string;
  memories: number;
  historyMessages: number;
  contextTokens: number | null;
}
interface Progress {
  runId: string;
  done: number;
  total: number;
  current: string | null;
  status: string;
}
interface RunConfig {
  configs?: ConfigId[];
  tasks?: string[];
  repetitions?: number;
  seed?: number;
  temperature?: number;
}
interface RunRow {
  id: string;
  createdAt: number;
  finishedAt: number | null;
  status: string;
  provider: string;
  model: string;
  modelDigest: string | null;
  isFixture: boolean;
  config: RunConfig;
  error: string | null;
}
interface SummaryRow {
  config: string;
  label: string;
  n: number;
  successRate: number;
  errorRate: number;
  meanLatencyMs: number;
  medianLatencyMs: number;
  meanModelCalls: number;
  meanToolCalls: number;
  meanTokensIn: number;
  meanTokensOut: number;
  meanRetrievalMs: number;
  meanOverheadMs: number;
  retrievalRecall: number | null;
  byCategory: Record<string, { n: number; success: number }>;
}
interface ResultRow {
  taskId: string;
  category: string;
  config: string;
  rep: number;
  success: boolean;
  answer: string;
  expected: string;
  failure: string | null;
  latencyMs: number;
  modelCalls: number;
  toolCalls: number;
  tokensIn: number;
  tokensOut: number;
  retrievalMs: number;
  overheadMs: number;
  retrievalRecall: number | null;
  details: { status?: string; depth?: string; tools?: { tool: string; ok: boolean; summary: string }[]; error?: { message: string } | null };
}
interface RunDetail extends RunRow {
  summary: SummaryRow[];
  results: ResultRow[];
  progress: Progress | null;
}

/** Splits the server's “task · config · rep n” progress label into its parts. */
function parseCurrent(s: string | null): { task: string; config: string; rep: string } | null {
  if (!s) return null;
  const [task, config, rep] = s.split(' · ');
  return { task: task ?? s, config: config ?? '', rep: (rep ?? '').replace(/^rep\s*/, '') };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** A column with a 4 px rounded data end, square at the baseline. */
function barPath(x: number, y: number, w: number, h: number, r = 4): string {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

const TICKS = [0, 0.25, 0.5, 0.75, 1];

function Axis({ left, right, top, plotH }: { left: number; right: number; top: number; plotH: number }) {
  return (
    <g aria-hidden="true">
      {TICKS.map((t) => {
        const y = top + plotH - t * plotH;
        return (
          <g key={t}>
            <line className={t === 0 ? 'chart__base' : 'chart__grid'} x1={left} x2={right} y1={y + 0.5} y2={y + 0.5} />
            <text className="chart__tick" x={left - 8} y={y + 4} textAnchor="end">
              {t * 100}%
            </text>
          </g>
        );
      })}
    </g>
  );
}

// ───────────────────────────── charts ─────────────────────────────

function ConfigChart({ rows, describedBy }: { rows: SummaryRow[]; describedBy: string }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const H = 236;
  const m = { top: 24, right: 8, bottom: 52, left: 44 };
  const plotW = Math.max(0, W - m.left - m.right);
  const plotH = H - m.top - m.bottom;
  const band = rows.length ? plotW / rows.length : 0;
  const barW = Math.min(24, band * 0.5);
  const summary = rows.map((r) => `${r.config} ${r.label}: ${pct(r.successRate)} of ${r.n}`).join('; ');
  return (
    <div className="chart-block" ref={ref}>
      <h4 id="chart-cfg-title">Success rate by configuration</h4>
      <p className="readout">Share of task runs answered correctly, n runs each.</p>
      {W > 0 && (
        <svg className="chart" width={W} height={H} role="img" aria-labelledby="chart-cfg-title chart-cfg-desc" aria-describedby={describedBy}>
          <desc id="chart-cfg-desc">{summary}</desc>
          <Axis left={m.left} right={W - m.right} top={m.top} plotH={plotH} />
          {rows.map((r, i) => {
            const cx = m.left + band * i + band / 2;
            const h = r.successRate * plotH;
            const y = m.top + plotH - h;
            const color = CONFIG_COLOR[r.config as ConfigId] ?? 'var(--text-3)';
            return (
              <g key={r.config} aria-hidden="true">
                {h > 0 ? <path d={barPath(cx - barW / 2, y, barW, h)} style={{ fill: color }} /> : <rect x={cx - barW / 2} y={m.top + plotH - 2} width={barW} height={2} style={{ fill: color }} />}
                <text className="chart__value" x={cx} y={y - 8} textAnchor="middle">
                  {pct(r.successRate)}
                </text>
                <text x={cx} y={m.top + plotH + 18} textAnchor="middle" style={{ fill: 'var(--text-1)', fontWeight: 650 }}>
                  {r.config}
                </text>
                {band >= 92 && (
                  <text className="chart__tick" x={cx} y={m.top + plotH + 33} textAnchor="middle">
                    {r.label}
                  </text>
                )}
                <text className="chart__tick" x={cx} y={m.top + plotH + (band >= 92 ? 47 : 33)} textAnchor="middle">
                  n = {r.n}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function CategoryChart({ rows, categories, describedBy }: { rows: SummaryRow[]; categories: string[]; describedBy: string }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<{ x: number; y: number; cat: string; row: SummaryRow } | null>(null);
  const H = 236;
  const m = { top: 24, right: 8, bottom: 52, left: 44 };
  const plotW = Math.max(0, W - m.left - m.right);
  const plotH = H - m.top - m.bottom;
  const band = categories.length ? plotW / categories.length : 0;
  const gap = 2;
  const barW = rows.length ? Math.max(4, Math.min(24, (band * 0.78 - gap * (rows.length - 1)) / rows.length)) : 0;
  const groupW = rows.length * barW + gap * (rows.length - 1);
  const summary = categories
    .map((c) => `${catLabel(c)}: ${rows.map((r) => (r.byCategory[c] ? `${r.config} ${r.byCategory[c].success} of ${r.byCategory[c].n}` : `${r.config} not run`)).join(', ')}`)
    .join('; ');
  return (
    <div className="chart-block chart-block--tip" ref={ref} onMouseLeave={() => setTip(null)}>
      <h4 id="chart-cat-title">Success rate by category and configuration</h4>
      <p className="readout">One bar per configuration in each category. Hover a bar for its count.</p>
      <div className="chart-wrap">
      {W > 0 && (
        <svg className="chart" width={W} height={H} role="img" aria-labelledby="chart-cat-title chart-cat-desc" aria-describedby={describedBy}>
          <desc id="chart-cat-desc">{summary}</desc>
          <Axis left={m.left} right={W - m.right} top={m.top} plotH={plotH} />
          {categories.map((c, ci) => {
            const x0 = m.left + band * ci + (band - groupW) / 2;
            const cx = m.left + band * ci + band / 2;
            const label = catLabel(c);
            const split = label.length * 6.4 > band - 6 && label.includes(' ');
            const ns = new Set(rows.map((r) => r.byCategory[c]?.n).filter((n) => n != null));
            return (
              <g key={c}>
                {rows.map((r, ri) => {
                  const cell = r.byCategory[c];
                  if (!cell) return null;
                  const rate = cell.n ? cell.success / cell.n : 0;
                  const x = x0 + ri * (barW + gap);
                  const h = rate * plotH;
                  const y = m.top + plotH - h;
                  const color = CONFIG_COLOR[r.config as ConfigId] ?? 'var(--text-3)';
                  return (
                    <g key={r.config} aria-hidden="true">
                      {h > 0 ? <path d={barPath(x, y, barW, h)} style={{ fill: color }} /> : <rect x={x} y={m.top + plotH - 2} width={barW} height={2} style={{ fill: color }} />}
                      <rect x={x - gap / 2} y={m.top} width={barW + gap} height={plotH} fill="transparent" onMouseEnter={() => setTip({ x: x + barW / 2, y: Math.max(m.top, y), cat: c, row: r })} />
                    </g>
                  );
                })}
                <text x={cx} y={m.top + plotH + 18} textAnchor="middle" aria-hidden="true" style={{ fill: 'var(--text-1)' }}>
                  {split ? label.split(' ')[0] : label}
                </text>
                {split && (
                  <text x={cx} y={m.top + plotH + 32} textAnchor="middle" aria-hidden="true" style={{ fill: 'var(--text-1)' }}>
                    {label.split(' ').slice(1).join(' ')}
                  </text>
                )}
                {ns.size === 1 && (
                  <text className="chart__tick" x={cx} y={m.top + plotH + (split ? 46 : 32)} textAnchor="middle" aria-hidden="true">
                    n = {[...ns][0]} each
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {tip && (
        <div className={`chart-tip${tip.y < 96 ? ' chart-tip--below' : ''}`} style={{ left: tip.x, top: tip.y }} role="presentation">
          <span className="chart-tip__head">
            <span className="cfg-key" style={cfgStyle(tip.row.config)} aria-hidden="true" />
            {tip.row.config} {tip.row.label}
          </span>
          <span>{catLabel(tip.cat)}</span>
          <span className="num">
            {tip.row.byCategory[tip.cat].success} of {tip.row.byCategory[tip.cat].n} succeeded ({pct(tip.row.byCategory[tip.cat].n ? tip.row.byCategory[tip.cat].success / tip.row.byCategory[tip.cat].n : 0)})
          </span>
        </div>
      )}
      </div>
    </div>
  );
}

// ───────────────────────────── run detail ─────────────────────────────

function RunView({ id, version, onDeleted }: { id: string; version: number; onDeleted: () => void }) {
  const { data: run, error, reload } = useApi<RunDetail>(`/api/lab/runs/${id}`, [id, version]);
  const [cfgFilter, setCfgFilter] = useState<string>('all');
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);
  useEffect(() => {
    setCfgFilter('all');
    setFailuresOnly(false);
    setDelError(null);
  }, [id]);

  const categories = useMemo(() => {
    if (!run) return [];
    const seen = new Set(run.results.map((r) => r.category));
    for (const s of run.summary) for (const c of Object.keys(s.byCategory)) seen.add(c);
    return [...CATEGORY_ORDER.filter((c) => seen.has(c)), ...[...seen].filter((c) => !CATEGORY_ORDER.includes(c))];
  }, [run]);

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!run) return <p className="readout">Loading run…</p>;

  const cfg = run.config ?? {};
  const configs = (cfg.configs ?? run.summary.map((s) => s.config)) as string[];
  const reps = cfg.repetitions ?? 1;
  const perCell = run.summary.length ? Math.min(...run.summary.flatMap((s) => Object.values(s.byCategory).map((c) => c.n))) : 0;
  const perConfig = run.summary.length ? Math.min(...run.summary.map((s) => s.n)) : 0;
  const results = run.results.filter((r) => (cfgFilter === 'all' || r.config === cfgFilter) && (!failuresOnly || !r.success));
  const anyRecall = run.summary.some((s) => s.retrievalRecall != null);

  return (
    <article className="lab-run" aria-labelledby="lab-run-title">
      <header className="arch-detail__head">
        <div>
          <h3 id="lab-run-title">{run.model}</h3>
          <div className="arch-detail__sub">
            <span className="readout">{run.isFixture ? 'Fixture provider' : run.provider}</span>
            {run.modelDigest && <span className="readout mono">Digest {run.modelDigest.slice(0, 12)}</span>}
            <span className="readout">{dateTime(run.createdAt)}</span>
            <span className="readout mono">{run.id}</span>
          </div>
        </div>
        <div className="chip-row">
          {run.isFixture && <span className="chip chip--caution">Fixture</span>}
          <StatusChip status={run.status} />
        </div>
      </header>

      {run.isFixture && (
        <div className="arch-banner" role="note">
          <strong>Fixture run — measures pipeline mechanics, not model capability</strong>
          <p>The fixture provider is a deterministic stand-in that answers by pattern-matching its context. Its scores show whether memory, tools and constraints reach the model correctly. They say nothing about how capable any real model is.</p>
        </div>
      )}
      {run.error && <ErrorNote error={`This run failed: ${run.error}`} />}
      {run.status === 'interrupted' && <Notice tone="caution" title="Interrupted">COGNITION stopped while this run was in progress. Results recorded before the stop are shown.</Notice>}
      {run.status === 'cancelled' && <Notice title="Cancelled">This run was stopped early. Only the tasks that finished are included.</Notice>}

      <KV
        items={[
          ['Model', run.model],
          ['Model digest', run.modelDigest ? <span className="mono">{run.modelDigest.slice(0, 12)}</span> : 'Not reported'],
          ['Configurations', configs.join(', ')],
          ['Tasks', cfg.tasks ? cfg.tasks.length : '—'],
          ['Repetitions', reps],
          ['Seed', cfg.seed ?? '—'],
          ['Temperature', cfg.temperature ?? 0],
          ['Duration', run.finishedAt ? duration(run.finishedAt - run.createdAt) : 'Still running'],
        ]}
      />
      <div className="arch-detail__actions">
        {run.status !== 'running' && (
          <ConfirmButton
            label="Delete run"
            question="Delete this run and all its results?"
            confirmLabel="Delete"
            onConfirm={async () => {
              try {
                const r = await del<{ deleted: boolean }>(`/api/lab/runs/${run.id}`);
                if (!r.deleted) throw new Error('The run is still in progress or no longer exists. Cancel it first, then delete.');
                toast('success', 'Run deleted');
                onDeleted();
              } catch (err) {
                setDelError(errorText(err));
              }
            }}
          />
        )}
      </div>
      {delError && <ErrorNote error={delError} />}

      {run.summary.length === 0 ? (
        <Empty>No results recorded yet.</Empty>
      ) : (
        <>
          <p className="arch-note lab-caveat">
            With n = {perConfig} per configuration and as few as {perCell} per category cell, these results are indicative, not statistically conclusive. A configuration that scores lower than a simpler one is a valid result, not a fault in the laboratory.
          </p>
          <ul className="legend" aria-label="Configurations">
            {run.summary.map((s) => (
              <li key={s.config} className="readout" style={cfgStyle(s.config)}>
                <span className="cfg-key" aria-hidden="true" />
                {s.config} {s.label}
              </li>
            ))}
          </ul>
          <div className="lab-charts">
            <ConfigChart rows={run.summary} describedBy="lab-summary-caption" />
            <CategoryChart rows={run.summary} categories={categories} describedBy="lab-matrix-caption" />
          </div>

          <h4 className="arch-h4">Summary by configuration</h4>
          <div className="table-wrap">
            <table className="table">
              <caption id="lab-summary-caption" className="visually-hidden">
                Summary by configuration: success rate, error rate, latency, calls, tokens, retrieval time, overhead and retrieval recall
              </caption>
              <thead>
                <tr>
                  <th scope="col">Configuration</th>
                  <th scope="col" className="num">
                    n
                  </th>
                  <th scope="col" className="num">
                    Success
                  </th>
                  <th scope="col" className="num">
                    Errors
                  </th>
                  <th scope="col" className="num">
                    Mean latency
                  </th>
                  <th scope="col" className="num">
                    Median latency
                  </th>
                  <th scope="col" className="num">
                    Model calls
                  </th>
                  <th scope="col" className="num">
                    Tool calls
                  </th>
                  <th scope="col" className="num">
                    Tokens in
                  </th>
                  <th scope="col" className="num">
                    Tokens out
                  </th>
                  <th scope="col" className="num">
                    Retrieval
                  </th>
                  <th scope="col" className="num">
                    Overhead
                  </th>
                  <th scope="col" className="num">
                    Recall
                  </th>
                </tr>
              </thead>
              <tbody>
                {run.summary.map((s) => (
                  <tr key={s.config}>
                    <th scope="row" className="lab-cfg-cell" style={cfgStyle(s.config)}>
                      <span className="cfg-key" aria-hidden="true" />
                      {s.config} {s.label}
                    </th>
                    <td className="num">{s.n}</td>
                    <td className="num">{pct(s.successRate)}</td>
                    <td className="num">{pct(s.errorRate)}</td>
                    <td className="num">{seconds(s.meanLatencyMs)}</td>
                    <td className="num">{seconds(s.medianLatencyMs)}</td>
                    <td className="num">{num(s.meanModelCalls, 2)}</td>
                    <td className="num">{num(s.meanToolCalls, 2)}</td>
                    <td className="num">{num(s.meanTokensIn)}</td>
                    <td className="num">{num(s.meanTokensOut)}</td>
                    <td className="num">{seconds(s.meanRetrievalMs)}</td>
                    <td className="num">{seconds(s.meanOverheadMs)}</td>
                    <td className="num">{s.retrievalRecall == null ? '—' : pct(s.retrievalRecall)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="field-hint lab-foot">
            Latency, calls, tokens, retrieval and overhead are means per task run. Overhead is COGNITION’s own time outside model inference and tools. Errors are runs that didn’t complete (failed, cancelled or over budget), not wrong answers.
            {anyRecall ? ' Recall is the share of the memories a task needs that retrieval selected; it is measured only for memory tasks in configurations with memory.' : ''}
          </p>

          <h4 className="arch-h4">Success by category</h4>
          <div className="table-wrap">
            <table className="table matrix">
              <caption id="lab-matrix-caption" className="visually-hidden">
                Successes by task category and configuration
              </caption>
              <thead>
                <tr>
                  <th scope="col">Category</th>
                  {run.summary.map((s) => (
                    <th key={s.config} scope="col" className="num lab-cfg-cell" style={cfgStyle(s.config)}>
                      <span className="cfg-key" aria-hidden="true" />
                      {s.config}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {categories.map((c) => (
                  <tr key={c}>
                    <th scope="row">
                      <span className="matrix__cat">{catLabel(c)}</span>
                      {CATEGORY_INFO[c] && <span className="readout">{CATEGORY_INFO[c].what}</span>}
                    </th>
                    {run.summary.map((s) => {
                      const cell = s.byCategory[c];
                      return (
                        <td key={s.config} className="num">
                          {cell ? (
                            <>
                              {pct(cell.n ? cell.success / cell.n : 0)}
                              <span className="readout">
                                {cell.success} of {cell.n}
                              </span>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="arch-section__head lab-results-head">
            <h4 className="arch-h4">Task results</h4>
            <div className="filters__row">
              <div className="seg" role="group" aria-label="Configuration">
                <button type="button" aria-pressed={cfgFilter === 'all'} onClick={() => setCfgFilter('all')}>
                  All
                </button>
                {run.summary.map((s) => (
                  <button key={s.config} type="button" aria-pressed={cfgFilter === s.config} onClick={() => setCfgFilter(s.config)}>
                    {s.config}
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn--small" aria-pressed={failuresOnly} onClick={() => setFailuresOnly(!failuresOnly)}>
                {failuresOnly ? 'Show all results' : 'Show failures only'}
              </button>
            </div>
          </div>
          <p className="readout">
            Showing {results.length} of {plural(run.results.length, 'task run')}
          </p>
          {results.length === 0 ? (
            <Empty>{failuresOnly ? 'No failures for this selection.' : 'No results for this selection.'}</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table lab-results">
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Config</th>
                    <th scope="col" className="num">
                      Rep
                    </th>
                    <th scope="col">Result</th>
                    <th scope="col">Answer</th>
                    <th scope="col">Expected</th>
                    <th scope="col">Why it failed</th>
                    <th scope="col" className="num">
                      Latency
                    </th>
                    <th scope="col">Depth</th>
                    <th scope="col">Tools</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((r) => (
                    <tr key={`${r.taskId}-${r.config}-${r.rep}`}>
                      <td>
                        <span className="mono">{r.taskId}</span>
                        <span className="readout">{catLabel(r.category)}</span>
                      </td>
                      <td className="lab-cfg-cell" style={cfgStyle(r.config)}>
                        <span className="cfg-key" aria-hidden="true" />
                        {r.config}
                      </td>
                      <td className="num">{r.rep}</td>
                      <td>{r.success ? <StatusChip status="pass" label="Pass" /> : <StatusChip status="fail" label="Fail" />}</td>
                      <td className="wrap">
                        {r.answer.length > 140 ? (
                          <details>
                            <summary>{truncate(r.answer, 140)}</summary>
                            <p className="lab-answer">{r.answer}</p>
                          </details>
                        ) : (
                          r.answer || <span className="readout">No answer</span>
                        )}
                      </td>
                      <td className="wrap">{r.expected}</td>
                      <td className="wrap">{r.success ? '—' : (r.failure ?? '—')}</td>
                      <td className="num">{seconds(r.latencyMs)}</td>
                      <td>{r.details?.depth ? (DEPTH_LABELS[r.details.depth] ?? r.details.depth) : '—'}</td>
                      <td>
                        {r.details?.tools?.length
                          ? r.details.tools.map((t, i) => (
                              <span key={i} className={`readout ${t.ok ? '' : 'fail'}`}>
                                {t.tool}
                                {t.ok ? '' : ' (failed)'}
                              </span>
                            ))
                          : <span className="readout">None</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

    </article>
  );
}

// ───────────────────────────── new run ─────────────────────────────

function NewRun({ disabled, onStarted }: { disabled: boolean; onStarted: (id: string) => void }) {
  const models = useApi<{ providers: ProviderHealth[]; defaultProvider: string; defaultModel: string }>('/api/models');
  const tasks = useApi<LabTask[]>('/api/lab/tasks');
  const [model, setModel] = useState('');
  const [configs, setConfigs] = useState<ConfigId[]>([...CONFIG_IDS]);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [reps, setReps] = useState(1);
  const [seed, setSeed] = useState('2099');
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();

  const options = useMemo(
    () =>
      (models.data?.providers ?? []).map((p) => ({
        p,
        models: p.models.filter((m) => !isEmbeddingModel(m)),
      })),
    [models.data],
  );
  useEffect(() => {
    if (model || !models.data) return;
    const all = options.flatMap((o) => (o.p.ok ? o.models.map((m) => ({ provider: o.p.id, model: m.id })) : []));
    const d = all.find((x) => x.provider === models.data!.defaultProvider && x.model === models.data!.defaultModel) ?? all[0];
    if (d) setModel(`${d.provider}::${d.model}`);
  }, [models.data, options, model]);
  useEffect(() => {
    if (tasks.data && !picked) setPicked(new Set(tasks.data.map((t) => t.id)));
  }, [tasks.data, picked]);

  const sep = model.indexOf('::');
  const providerId = sep > 0 ? model.slice(0, sep) : '';
  const modelId = sep > 0 ? model.slice(sep + 2) : '';
  const provider = options.find((o) => o.p.id === providerId)?.p;
  const byCat = useMemo(() => {
    const m = new Map<string, LabTask[]>();
    for (const t of tasks.data ?? []) {
      if (!m.has(t.category)) m.set(t.category, []);
      m.get(t.category)!.push(t);
    }
    const rank = (c: string) => (CATEGORY_ORDER.includes(c) ? CATEGORY_ORDER.indexOf(c) : CATEGORY_ORDER.length);
    return [...m.entries()].sort(([a], [b]) => rank(a) - rank(b));
  }, [tasks.data]);
  const nTasks = picked?.size ?? 0;
  const total = nTasks * configs.length * reps;
  const seedNum = Number(seed);
  const seedOk = seed.trim() !== '' && Number.isInteger(seedNum);
  const repsOk = Number.isInteger(reps) && reps >= 1 && reps <= 5;
  const problem = !modelId ? 'Choose a model.' : !configs.length ? 'Choose at least one configuration.' : !nTasks ? 'Choose at least one task.' : !repsOk ? 'Repetitions must be between 1 and 5.' : !seedOk ? 'The seed must be a whole number.' : null;

  const toggleTask = (id: string) =>
    setPicked((s) => {
      const n = new Set(s ?? []);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleCat = (list: LabTask[], on: boolean) =>
    setPicked((s) => {
      const n = new Set(s ?? []);
      for (const t of list) {
        if (on) n.add(t.id);
        else n.delete(t.id);
      }
      return n;
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (problem || disabled) return;
    void run(
      'start',
      async () => {
        const all = tasks.data?.length === nTasks;
        const r = await post<{ id: string }>('/api/lab/runs', {
          provider: providerId,
          model: modelId,
          configs: CONFIG_IDS.filter((c) => configs.includes(c)),
          tasks: all ? undefined : [...(picked ?? [])],
          repetitions: reps,
          seed: seedNum,
        });
        setError(null);
        toast('success', 'Laboratory run started');
        onStarted(r.id);
      },
      (err) => setError(errorText(err)),
    );
  };

  return (
    <Section title="New run" description="Choose a model, the configurations to compare and the tasks to run. Every task runs once per configuration and repetition, at temperature 0.">
      {(models.error || tasks.error) && <ErrorNote error={models.error ?? tasks.error ?? ''} onRetry={() => {
            void models.reload();
            void tasks.reload();
          }} />}
      <form className="lab-new" onSubmit={submit} aria-label="New laboratory run">
        <div className="arch-form">
          <div className="field">
            <label htmlFor="lab-model">Model</label>
            <select id="lab-model" className="select" value={model} onChange={(e) => setModel(e.target.value)}>
              {!model && <option value="">No model available</option>}
              {options.map(({ p, models: ms }) => (
                <optgroup key={p.id} label={p.isFixture ? 'Fixture — tests the pipeline, not a model' : `${p.label}${p.ok ? '' : ' (not reachable)'}`}>
                  {ms.length === 0 && (
                    <option disabled value={`${p.id}::`}>
                      No chat models installed
                    </option>
                  )}
                  {ms.map((m) => (
                    <option key={m.id} value={`${p.id}::${m.id}`} disabled={!p.ok}>
                      {m.label}
                      {m.parameterSize ? ` (${m.parameterSize}${m.quantization ? `, ${m.quantization}` : ''})` : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <p className="field-hint">Models come from your providers on the Models tab. Embedding models are left out.</p>
          </div>
          {provider?.isFixture ? (
            <Notice tone="caution" title="Fixture provider">
              Use it to check that the laboratory works. Its scores measure pipeline mechanics, not model capability, and the run will be labelled that way.
            </Notice>
          ) : modelId ? (
            <Notice title="Runs on your machine">
              {total ? `${plural(total, 'model cycle')} against ${modelId}. ` : ''}A cycle can take from seconds to minutes on a local model. You can cancel at any time; finished tasks are kept.
            </Notice>
          ) : null}
          <fieldset>
            <legend>Configurations</legend>
            <div className="cfg-checks">
              {CONFIG_IDS.map((c) => (
                <label key={c} className="cfg-check" style={cfgStyle(c)}>
                  <input type="checkbox" checked={configs.includes(c)} onChange={(e) => setConfigs((s) => (e.target.checked ? [...s, c] : s.filter((x) => x !== c)))} />
                  <span className="cfg-key" aria-hidden="true" />
                  <span>
                    <strong>{c}</strong> {LAB_CONFIGS[c].label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="arch-form__row">
            <div className="field">
              <label htmlFor="lab-reps">Repetitions</label>
              <input id="lab-reps" className="input" type="number" min={1} max={5} step={1} value={reps} aria-invalid={!repsOk} onChange={(e) => setReps(Math.round(Number(e.target.value)))} aria-describedby="lab-reps-hint" />
              <p id="lab-reps-hint" className="field-hint">
                1 to 5. More repetitions give a steadier estimate.
              </p>
            </div>
            <div className="field">
              <label htmlFor="lab-seed">Seed</label>
              <input id="lab-seed" className="input" inputMode="numeric" value={seed} aria-invalid={!seedOk} onChange={(e) => setSeed(e.target.value)} aria-describedby="lab-seed-hint" />
              <p id="lab-seed-hint" className="field-hint">
                Passed to the model so a run can be repeated.
              </p>
            </div>
          </div>
        </div>

        <fieldset>
          <div className="lab-tasks-head">
            <legend>
              Tasks <span className="readout">{tasks.data ? `${nTasks} of ${tasks.data.length} selected` : ''}</span>
            </legend>
            {tasks.data && (
              <div className="row-actions">
                <button type="button" className="btn btn--quiet btn--small" onClick={() => setPicked(new Set(tasks.data!.map((t) => t.id)))}>
                  Select all
                </button>
                <button type="button" className="btn btn--quiet btn--small" onClick={() => setPicked(new Set())}>
                  Clear
                </button>
              </div>
            )}
          </div>
          {!tasks.data && !tasks.error && <p className="readout">Loading tasks…</p>}
          <div className="task-list">
            {byCat.map(([cat, list]) => {
              const on = list.filter((t) => picked?.has(t.id)).length;
              return (
                <div key={cat} className="task-group" role="group" aria-labelledby={`cat-${cat}`}>
                  <div className="task-group__head">
                    <span>
                      <span id={`cat-${cat}`} className="task-group__name">
                        {catLabel(cat)}
                      </span>
                      <span className="readout">{CATEGORY_INFO[cat]?.what}</span>
                    </span>
                    <button type="button" className="btn btn--quiet btn--small" onClick={() => toggleCat(list, on < list.length)} aria-label={`${on < list.length ? 'Select' : 'Clear'} all ${catLabel(cat)} tasks`}>
                      {on < list.length ? 'Select all' : 'Clear'}
                    </button>
                  </div>
                  {list.map((t) => (
                    <label key={t.id} className="task-item">
                      <input type="checkbox" checked={!!picked?.has(t.id)} onChange={() => toggleTask(t.id)} />
                      <span className="task-item__prompt">{t.prompt}</span>
                      <span className="readout mono">{t.id}</span>
                      <span className="task-item__meta">
                        {t.memories > 0 && <span className="readout">{plural(t.memories, 'seeded memory', 'seeded memories')}</span>}
                        {t.historyMessages > 0 && <span className="readout">{plural(t.historyMessages, 'earlier message')}</span>}
                        {t.contextTokens && <span className="readout">{num(t.contextTokens)}-token context</span>}
                        {!t.memories && !t.historyMessages && <span className="readout">No seeded context</span>}
                      </span>
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
        </fieldset>

        <div className="lab-plan">
          <button type="submit" className="btn btn--primary" disabled={!!problem || disabled || busy === 'start'}>
            {busy === 'start' ? 'Starting…' : 'Start run'}
          </button>
          <span className="readout" aria-live="polite">
            {problem ?? (disabled ? 'A run is in progress. Wait for it to finish or cancel it.' : `${plural(nTasks, 'task')} × ${plural(configs.length, 'configuration')} × ${plural(reps, 'repetition')} = ${plural(total, 'cycle')}`)}
          </span>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </form>
    </Section>
  );
}

// ───────────────────────────── live progress ─────────────────────────────

function LiveRun({ runId, onProgress, onFinished }: { runId: string; onProgress: () => void; onFinished: (status: string) => void }) {
  const [prog, setProg] = useState<Progress | null>(null);
  const [attempt, setAttempt] = useState(0);
  const cb = useRef({ onProgress, onFinished });
  cb.current = { onProgress, onFinished };

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const es = new EventSource(withKey(`/api/lab/runs/${runId}/events`));
    es.addEventListener('progress', (e) => {
      const p = JSON.parse((e as MessageEvent).data) as Progress;
      setProg(p);
      if (p.status !== 'running') {
        closed = true;
        es.close();
        cb.current.onFinished(p.status);
      } else cb.current.onProgress();
    });
    es.onerror = () => {
      es.close();
      if (closed) return;
      // The stream ended without a final event: check the run and reconnect only if it is still going.
      void get<RunDetail>(`/api/lab/runs/${runId}`)
        .then((r) => {
          if (r.status === 'running') retry = setTimeout(() => setAttempt((a) => a + 1), 3000);
          else cb.current.onFinished(r.status);
        })
        .catch(() => (retry = setTimeout(() => setAttempt((a) => a + 1), 5000)));
    };
    return () => {
      closed = true;
      es.close();
      if (retry) clearTimeout(retry);
    };
  }, [runId, attempt]);

  const cur = parseCurrent(prog?.current ?? null);
  return (
    <section className="lab-live" aria-labelledby="lab-live-title">
      <div className="lab-live__head">
        <div>
          <h3 id="lab-live-title" className="lab-live__title">
            Run in progress
          </h3>
          <p className="readout num" aria-live="polite">
            {prog ? `${prog.done} of ${plural(prog.total, 'cycle')} complete` : 'Connecting…'}
          </p>
        </div>
        <ConfirmButton
          label="Cancel run"
          question="Stop this run? Finished tasks are kept."
          confirmLabel="Stop run"
          cancelLabel="Keep running"
          onConfirm={async () => {
            try {
              const r = await post<{ cancelled: boolean }>(`/api/lab/runs/${runId}/cancel`);
              toast(r.cancelled ? 'info' : 'error', r.cancelled ? 'Stopping after the current task' : 'This run has already finished');
            } catch (err) {
              toast('error', errorText(err));
            }
          }}
        />
      </div>
      <Meter value={prog?.done ?? 0} max={prog?.total ?? 1} label="Laboratory progress" tone="solar" />
      {cur && (
        <div className="arch-detail__sub">
          <span className="readout">Now running</span>
          <span className="readout mono">{cur.task}</span>
          {cur.config && <span className="readout">Configuration {cur.config}</span>}
          {cur.rep && <span className="readout">Repetition {cur.rep}</span>}
        </div>
      )}
    </section>
  );
}

// ───────────────────────────── page ─────────────────────────────

export default function Lab() {
  const [runsVersion, setRunsVersion] = useState(0);
  const runs = useApi<RunRow[]>('/api/lab/runs', [runsVersion]);
  const [sel, setSel] = useState<string | null>(null);
  const [detailVersion, setDetailVersion] = useState(0);
  const [started, setStarted] = useState<string | null>(null);
  const lastReload = useRef(0);

  const running = started ?? runs.data?.find((r) => r.status === 'running')?.id ?? null;
  useEffect(() => {
    if (runs.data?.length && (!sel || !runs.data.find((r) => r.id === sel))) setSel(runs.data[0].id);
    if (runs.data && !runs.data.length) setSel(null);
  }, [runs.data, sel]);

  const onProgress = useCallback(() => {
    // Refresh partial results at most every five seconds while a run is going.
    if (Date.now() - lastReload.current > 5000) {
      lastReload.current = Date.now();
      setDetailVersion((v) => v + 1);
    }
  }, []);
  const onFinished = useCallback((status: string) => {
    setStarted(null);
    setRunsVersion((v) => v + 1);
    setDetailVersion((v) => v + 1);
    if (status === 'completed') toast('success', 'Laboratory run complete');
    else if (status === 'cancelled') toast('info', 'Laboratory run stopped');
    else if (status === 'failed') toast('error', 'Laboratory run failed. See the run for details.');
  }, []);

  return (
    <>
      <Section title="Cognitive laboratory" description="A controlled comparison of the same model with and without COGNITION’s architecture.">
        <p className="lab-question">Can a smaller model become measurably more capable with an external cognitive architecture?</p>
        <Explain
          what="Runs a fixed set of benchmark tasks under up to four configurations. Each task runs in a fresh, in-memory workspace seeded with synthetic memories and history, so runs never touch your data or each other. Answers are scored by fixed rules on the answer text; no model grades another model."
          limits="Tasks are synthetic, English-only and few, and each tests one mechanism: recall, exactness, dates, instruction retention or injection resistance. They don’t measure general intelligence. Latency depends on this machine and includes COGNITION’s own overhead."
        />
        <ul className="lab-configs" aria-label="Configurations">
          {CONFIG_IDS.map((c) => (
            <li key={c} className="lab-config" style={cfgStyle(c)}>
              <span className="lab-config__name">
                <span className="lab-config__letter">{c}</span>
                {LAB_CONFIGS[c].label}
              </span>
              <p>{LAB_CONFIGS[c].description}</p>
            </li>
          ))}
        </ul>
      </Section>

      {running && <LiveRun key={running} runId={running} onProgress={onProgress} onFinished={onFinished} />}

      <NewRun
        disabled={!!running}
        onStarted={(id) => {
          setStarted(id);
          setSel(id);
          setRunsVersion((v) => v + 1);
        }}
      />

      <Section
        title="Runs"
        description="Every run is kept with its model, digest and settings, so results can be traced and repeated."
        actions={
          <button className="btn btn--small" onClick={() => setRunsVersion((v) => v + 1)}>
            Refresh
          </button>
        }
      >
        {runs.error && <ErrorNote error={runs.error} onRetry={runs.reload} />}
        {!runs.loading && !runs.error && runs.data?.length === 0 && <Empty>No runs yet. Choose a model above and start a run. A fixture run takes seconds and checks that the pipeline works end to end.</Empty>}
        {runs.data && runs.data.length > 0 && (
          <div className="table-wrap">
            <table className="table lab-runs">
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Model</th>
                  <th scope="col">Configurations</th>
                  <th scope="col" className="num">
                    Tasks
                  </th>
                  <th scope="col" className="num">
                    Repetitions
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r.id} data-selected={sel === r.id || undefined}>
                    <td>
                      <button type="button" className="link-btn" aria-current={sel === r.id ? 'true' : undefined} onClick={() => setSel(r.id)}>
                        {dateTime(r.createdAt)}
                      </button>
                    </td>
                    <td>
                      {r.model}
                      {r.isFixture && <span className="readout">Fixture — not a model</span>}
                    </td>
                    <td>{(r.config.configs ?? []).join(', ')}</td>
                    <td className="num">{r.config.tasks?.length ?? '—'}</td>
                    <td className="num">{r.config.repetitions ?? 1}</td>
                    <td>
                      <StatusChip status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {sel && (
        <Section title="Run results" description="Scores, costs and every individual answer for the selected run." id="sec-run-results">
          <RunView
            id={sel}
            version={detailVersion}
            onDeleted={() => {
              setSel(null);
              setRunsVersion((v) => v + 1);
            }}
          />
        </Section>
      )}
    </>
  );
}
