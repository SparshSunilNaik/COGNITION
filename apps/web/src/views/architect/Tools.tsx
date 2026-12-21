import { useEffect, useState } from 'react';
import type { ToolDTO } from '@cognition/contracts';
import { patch, post } from '../../lib/api';
import { useStore } from '../../lib/store';
import { clock, dateTime, jsonLine, plural, relative, seconds, TOOL_LABELS, truncate } from '../../lib/format';
import { useApi, Section, Explain, KV, Empty, ErrorNote, StatusChip, Switch, Code, Notice, errorText, useBusy } from './kit';

interface Execution {
  id: string;
  cycleId: string | null;
  tool: string;
  args: Record<string, unknown>;
  status: string;
  approvalId: string | null;
  output: unknown;
  truncated: boolean;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}
interface ProcedureDef {
  id: string;
  version: number;
  name: string;
  description: string;
  signature: string;
  input: Record<string, { type: string; description: string; pattern?: string }>;
  required: string[];
  outputDescription: string;
  preconditions: string[];
  permissions: string[];
  steps: { tool: string; args: Record<string, string | number> }[];
  tests: { input: Record<string, unknown>; expectPath: string; matches: string }[];
  failureBehaviour: 'stop' | 'continue';
  provenance: string;
  status: 'active' | 'proposed' | 'retired';
  createdAt: number;
}
interface ProcedureRun {
  id: string;
  status: string;
  input: unknown;
  output: unknown;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
  version: number;
}
interface VerifyResult {
  procedure: string;
  version: number;
  skipped?: string;
  results: { input: unknown; ok: boolean; detail: string }[];
}

const RISK: Record<ToolDTO['risk'], { label: string; chip: string }> = {
  read: { label: 'Reads only', chip: '' },
  write: { label: 'Changes data', chip: 'chip--caution' },
  external: { label: 'External system', chip: 'chip--caution' },
};

const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);
const toolName = (t: string) => (t.startsWith('procedure:') ? `Procedure ${t.slice(10)}` : (TOOL_LABELS[t] ?? t));

// ───────────────────────────── registry ─────────────────────────────

function Registry() {
  const { data, error, loading, reload, setData } = useApi<ToolDTO[]>('/api/tools');
  const [pending, setPending] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const toggle = async (t: ToolDTO, enabled: boolean) => {
    setPending(t.name);
    try {
      await patch('/api/settings', { tools: { [t.name]: enabled } });
      setData((d) => d?.map((x) => (x.name === t.name ? { ...x, enabled } : x)) ?? d);
      toast('success', `${t.title} ${enabled ? 'enabled' : 'disabled'}`);
      setToggleError(null);
      void reload();
    } catch (err) {
      setToggleError(`Couldn’t change ${t.title}: ${errorText(err)}`);
    } finally {
      setPending(null);
    }
  };
  return (
    <Section
      title="Tools"
      description="The actions COGNITION can take while carrying out a plan."
      actions={
        <button className="btn btn--small" onClick={() => void reload()}>
          Refresh
        </button>
      }
    >
      <Explain
        what="Every tool call passes through one gateway that checks the tool is enabled, available and permitted, validates its arguments, and asks for your approval first when the tool changes anything. Each call is recorded with its arguments, output and timing."
        limits="Tools only run inside a plan, so they need both planning and tools switched on in Settings. A disabled tool is hidden from the planner entirely. Approval requests expire after the approval timeout in Settings."
      />
      {error && <ErrorNote error={error} onRetry={reload} />}
      {toggleError && <ErrorNote error={toggleError} />}
      {!loading && !error && data?.length === 0 && <Empty>No tools are registered.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Tool</th>
                <th scope="col">Risk</th>
                <th scope="col">Approval</th>
                <th scope="col">Availability</th>
                <th scope="col">Enabled</th>
              </tr>
            </thead>
            <tbody>
              {data.map((t) => (
                <tr key={t.name}>
                  <td className="wrap">
                    <strong className="tool-name" id={`tool-${t.name}`}>
                      {t.title}
                    </strong>
                    <span className="readout mono">{t.name}</span>
                    <span className="tool-desc">{t.description}</span>
                  </td>
                  <td>
                    <span className={`chip ${RISK[t.risk].chip}`}>{RISK[t.risk].label}</span>
                  </td>
                  <td>{t.approval === 'always' ? <span className="chip chip--solar">Always asks</span> : <span className="chip">Never asks</span>}</td>
                  <td className="wrap">{t.available ? 'Available' : <span className="readout">{t.unavailableReason ?? 'Unavailable'}</span>}</td>
                  <td>
                    <Switch checked={t.enabled} disabled={pending === t.name} labelledBy={`tool-${t.name}`} onChange={(v) => void toggle(t, v)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ───────────────────────────── executions ─────────────────────────────

function Executions() {
  const { data, error, loading, reload } = useApi<Execution[]>('/api/tool-executions');
  return (
    <Section
      title="Recent executions"
      description="The last 100 tool calls, newest first."
      actions={
        <button className="btn btn--small" onClick={() => void reload()}>
          Refresh
        </button>
      }
    >
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!loading && !error && data?.length === 0 && <Empty>No tool has run yet. Ask something that needs a tool, such as an exact calculation or today’s date.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Tool</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Duration
                </th>
                <th scope="col">Arguments</th>
                <th scope="col">Output</th>
              </tr>
            </thead>
            <tbody>
              {data.map((x) => {
                const out = x.output == null ? null : jsonLine(x.output, 400);
                return (
                  <tr key={x.id}>
                    <td>
                      <span className="num">{clock(x.startedAt)}</span>
                      <span className="readout">{relative(x.startedAt)}</span>
                    </td>
                    <td>
                      {toolName(x.tool)}
                      <span className="readout mono">{x.tool}</span>
                    </td>
                    <td>
                      <StatusChip status={x.status} />
                    </td>
                    <td className="num">{x.endedAt ? seconds(x.endedAt - x.startedAt) : '—'}</td>
                    <td className="mono">
                      <span className="cell-clip" title={jsonLine(x.args, 1000)}>
                        {Object.keys(x.args ?? {}).length ? jsonLine(x.args, 80) : 'none'}
                      </span>
                    </td>
                    <td className="wrap">
                      {x.error && <span className="step__error">{x.error}</span>}
                      {out != null &&
                        (out.length <= 90 ? (
                          <span className="mono">{out}</span>
                        ) : (
                          <details>
                            <summary className="mono">{truncate(out, 90)}</summary>
                            <Code value={x.output} label={`Output of ${x.tool}`} />
                          </details>
                        ))}
                      {x.truncated && <span className="readout">Output was truncated when stored</span>}
                      {!x.error && out == null && <span className="readout">No output</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// ───────────────────────────── procedures ─────────────────────────────

function ProcedureDetail({ p, onChanged }: { p: ProcedureDef; onChanged: () => void }) {
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [runsVersion, setRunsVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const runs = useApi<ProcedureRun[]>(`/api/procedures/${encodeURIComponent(p.id)}/runs`, [p.id, runsVersion]);
  useEffect(() => {
    setVerify(null);
    setError(null);
  }, [p.id, p.version]);

  const doVerify = () =>
    run(
      'verify',
      async () => {
        const r = await post<VerifyResult>(`/api/procedures/${encodeURIComponent(p.id)}/verify`);
        setVerify(r);
        setError(null);
        setRunsVersion((v) => v + 1);
        if (r.skipped) toast('info', 'Verification skipped');
        else if (!r.results.length) toast('info', 'This procedure has no tests to verify');
        else toast(r.results.every((x) => x.ok) ? 'success' : 'error', `Verification: ${r.results.filter((x) => x.ok).length} of ${plural(r.results.length, 'test')} passed`);
      },
      (err) => setError(errorText(err)),
    );
  const setStatus = (status: 'active' | 'retired') =>
    run(
      status,
      async () => {
        await post(`/api/procedures/${encodeURIComponent(p.id)}/${p.version}/status`, { status });
        toast('success', status === 'active' ? 'Procedure activated' : 'Procedure retired');
        setError(null);
        onChanged();
      },
      (err) => setError(errorText(err)),
    );

  const learned = p.provenance.startsWith('cycle:');
  return (
    <article aria-labelledby="proc-title">
      <header className="arch-detail__head">
        <div>
          <h3 id="proc-title">{p.name}</h3>
          <div className="arch-detail__sub">
            <span className="readout mono">{p.id}</span>
            <span className="readout">Version {p.version}</span>
          </div>
        </div>
        <StatusChip status={p.status} />
      </header>
      <p className="arch-prose">{p.description}</p>
      {p.status === 'proposed' && (
        <Notice tone="caution" title="Proposed, not active">
          COGNITION learned this from a successful plan. It won’t be offered to the planner until you activate it. Check its steps and permissions first.
        </Notice>
      )}
      <div className="arch-detail__actions">
        <button className="btn btn--small" disabled={!!busy} onClick={() => void doVerify()}>
          {busy === 'verify' ? 'Verifying…' : 'Verify procedure'}
        </button>
        {p.status !== 'active' ? (
          <button className="btn btn--primary btn--small" disabled={!!busy} onClick={() => void setStatus('active')}>
            {busy === 'active' ? 'Activating…' : 'Activate procedure'}
          </button>
        ) : (
          <button className="btn btn--small" disabled={!!busy} onClick={() => void setStatus('retired')}>
            {busy === 'retired' ? 'Retiring…' : 'Retire procedure'}
          </button>
        )}
      </div>
      {error && <ErrorNote error={error} />}
      {verify && (
        <div aria-live="polite">
          <h4 className="arch-h4">Verification</h4>
          {verify.skipped ? (
            <Notice title="Tests not run">{verify.skipped}.</Notice>
          ) : verify.results.length === 0 ? (
            <Notice title="Nothing to verify">This procedure has no tests. Its steps still pass through the tool gateway each time it runs.</Notice>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Input</th>
                    <th scope="col">Result</th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {verify.results.map((r, i) => (
                    <tr key={i}>
                      <td className="mono">{jsonLine(r.input, 120)}</td>
                      <td>
                        <StatusChip status={r.ok ? 'pass' : 'fail'} label={r.ok ? 'Passed' : 'Failed'} />
                      </td>
                      <td className="wrap">{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <KV
        items={[
          ['Signature', <span className="mono">{p.signature}</span>],
          ['Output', p.outputDescription],
          ['Permissions', p.permissions.length ? p.permissions.map(toolName).join(', ') : 'None'],
          ['Preconditions', p.preconditions.length ? p.preconditions.join(', ') : 'None'],
          ['On a failed step', p.failureBehaviour === 'stop' ? 'Stops' : 'Continues with the next step'],
          ['Provenance', learned ? <>Learned from cycle <span className="mono">{p.provenance.slice(6)}</span></> : p.provenance === 'built-in' ? 'Built in' : p.provenance],
          ['Created', dateTime(p.createdAt)],
        ]}
      />
      {Object.keys(p.input).length > 0 && (
        <>
          <h4 className="arch-h4">Inputs</h4>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Type</th>
                  <th scope="col">Required</th>
                  <th scope="col">Description</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(p.input).map(([k, f]) => (
                  <tr key={k}>
                    <td className="mono">{k}</td>
                    <td>{f.type}</td>
                    <td>{p.required.includes(k) ? 'Yes' : 'No'}</td>
                    <td className="wrap">{f.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h4 className="arch-h4">Steps</h4>
      <ol className="step-list">
        {p.steps.map((s, i) => (
          <li key={i} className="step">
            <span className="step__n readout num">{i + 1}</span>
            <div className="step__head">
              <span className="step__title">{toolName(s.tool)}</span>
              <span className="readout mono">{s.tool}</span>
            </div>
            {Object.keys(s.args).length > 0 && (
              <div className="step__body">
                <Code value={s.args} label={`Arguments for step ${i + 1}`} />
              </div>
            )}
          </li>
        ))}
      </ol>
      <h4 className="arch-h4">Tests</h4>
      {p.tests.length === 0 ? (
        <Empty>No tests are defined for this procedure.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Input</th>
                <th scope="col">Expects</th>
              </tr>
            </thead>
            <tbody>
              {p.tests.map((t, i) => (
                <tr key={i}>
                  <td className="mono">{jsonLine(t.input, 120)}</td>
                  <td className="mono">
                    {t.expectPath} matches /{t.matches}/
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h4 className="arch-h4">Run history</h4>
      {runs.error && <ErrorNote error={runs.error} onRetry={runs.reload} />}
      {runs.data?.length === 0 && <Empty>Never run. A procedure runs when a plan uses it.</Empty>}
      {runs.data && runs.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Started</th>
                <th scope="col" className="num">
                  Version
                </th>
                <th scope="col">Status</th>
                <th scope="col">Input</th>
                <th scope="col">Output</th>
                <th scope="col" className="num">
                  Duration
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.data.map((r) => (
                <tr key={r.id}>
                  <td>{dateTime(r.startedAt)}</td>
                  <td className="num">{r.version}</td>
                  <td>
                    <StatusChip status={r.status} />
                  </td>
                  <td className="mono">
                    <span className="cell-clip">{jsonLine(r.input, 80)}</span>
                  </td>
                  <td className="wrap">{r.error ? <span className="step__error">{r.error}</span> : <span className="mono">{jsonLine(r.output, 120)}</span>}</td>
                  <td className="num">{r.endedAt ? seconds(r.endedAt - r.startedAt) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </article>
  );
}

function Procedures() {
  const { data, error, loading, reload } = useApi<ProcedureDef[]>('/api/procedures');
  const [sel, setSel] = useState<string | null>(null);
  const key = (p: ProcedureDef) => `${p.id}@${p.version}`;
  useEffect(() => {
    if (data?.length && (!sel || !data.find((p) => key(p) === sel))) {
      const first = data.find((p) => p.status === 'proposed') ?? data[0];
      setSel(key(first));
    }
  }, [data, sel]);
  const current = data?.find((p) => key(p) === sel) ?? null;
  const proposed = data?.filter((p) => p.status === 'proposed').length ?? 0;
  return (
    <Section title="Procedures" description="Procedural memory: versioned workflows made of tool calls, built in or learned from plans that worked.">
      <Explain
        what="A procedure declares its inputs, permissions, steps and tests. When a multi-step plan succeeds, COGNITION proposes it as a new procedure; you decide whether to activate it. Verify runs its tests now, through the same gateway as any tool call."
        limits="A procedure can never grant itself more authority than its declared permissions, and each inner call is still checked. Tests that would need approval are not run unattended. Learned procedures replay the recorded arguments; they don’t generalise."
      />
      {error && <ErrorNote error={error} onRetry={reload} />}
      {!loading && !error && data?.length === 0 && <Empty>No procedures are registered.</Empty>}
      {proposed > 0 && <p className="arch-note">{plural(proposed, 'proposed procedure')} waiting for your decision.</p>}
      {data && data.length > 0 && (
        <div className="arch-split">
          <ul className="arch-list" aria-label="Procedures">
            {data.map((p) => (
              <li key={key(p)}>
                <button type="button" className="arch-row" aria-current={sel === key(p) ? 'true' : undefined} onClick={() => setSel(key(p))}>
                  <span className="arch-row__title">{p.name}</span>
                  <span className="arch-row__meta">
                    <span className="readout mono">{p.id}</span>
                    <span className="readout">Version {p.version}</span>
                  </span>
                  <span className="arch-row__side">
                    <StatusChip status={p.status} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="arch-split__detail" tabIndex={0} role="region" aria-label="Procedure detail">{current ? <ProcedureDetail p={current} onChanged={() => void reload()} /> : <Empty>Select a procedure.</Empty>}</div>
        </div>
      )}
    </Section>
  );
}

export default function Tools() {
  return (
    <>
      <Registry />
      <Procedures />
      <Executions />
    </>
  );
}
