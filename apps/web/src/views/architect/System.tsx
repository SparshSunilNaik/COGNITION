import { useState } from 'react';
import type { ProviderHealth } from '@cognition/contracts';
import { del, post } from '../../lib/api';
import { useStore } from '../../lib/store';
import { bytes, clock, dateTime, duration, num, plural, relative } from '../../lib/format';
import { useApi, Section, Explain, KV, Empty, ErrorNote, StatusChip, ConfirmButton, Notice, errorText, useBusy } from './kit';

interface BrainStatus {
  enabled: boolean;
  connected: boolean;
  server: string | null;
  tool: string | null;
  error: string | null;
}
interface Diagnostics {
  version: string;
  node: string;
  platform: string;
  uptimeMs: number;
  pid: number;
  home: string;
  memory: { rss: number; heapUsed: number; heapTotal: number; external: number };
  cpu: { user: number; system: number };
  eventLoopDelayMs: { p50: number; p99: number; max: number };
  storage: { system: number; owner: number; guests: number };
  integrity: { system: { ok: boolean; detail: string }; owner: { ok: boolean; detail: string } };
  liveCycles: number;
  providers: Omit<ProviderHealth, 'models'>[];
  embedder: { model: string; lastError: string | null };
  brain: BrainStatus;
  memory_counts: Record<string, number>;
  recentFailedCycles: { id: string; error: { code: string; message: string } | null; at: number }[];
  recentErrors: { at: number; route: string; code: string; message: string }[];
  estimator: { ratio: number };
}
interface Backup {
  name: string;
  createdAt: string;
  bytes: number;
  files: number;
}
interface GuestSpace {
  id: string;
  createdAt: number;
  sessions: number;
}

const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);
const ms = (v: number) => `${num(v, 1)} ms`;

function Integrity({ r }: { r: { ok: boolean; detail: string } }) {
  return r.ok ? <span className="chip chip--verified">Passed</span> : <span className="chip chip--fault">Failed: {r.detail}</span>;
}

function MemoryCounts({ counts }: { counts: Record<string, number> }) {
  const statuses = ['active', 'pending_review', 'superseded', 'rejected'];
  const label: Record<string, string> = { active: 'Active', pending_review: 'Pending review', superseded: 'Superseded', rejected: 'Rejected' };
  const kinds = ['semantic', 'episodic'];
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total) return <Empty>No memories stored yet.</Empty>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Kind</th>
            {statuses.map((s) => (
              <th key={s} scope="col" className="num">
                {label[s]}
              </th>
            ))}
            <th scope="col" className="num">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {kinds.map((k) => (
            <tr key={k}>
              <th scope="row">{k === 'semantic' ? 'Semantic' : 'Episodic'}</th>
              {statuses.map((s) => (
                <td key={s} className="num">
                  {counts[`${k}.${s}`] ?? 0}
                </td>
              ))}
              <td className="num">{statuses.reduce((a, s) => a + (counts[`${k}.${s}`] ?? 0), 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Overview() {
  const { data: d, error, loading, reload } = useApi<Diagnostics>('/api/diagnostics');
  const [at, setAt] = useState(() => Date.now());
  const refresh = async () => {
    await reload();
    setAt(Date.now());
  };
  return (
    <Section
      title="System"
      description="The COGNITION service on this computer: its process, storage and recent problems."
      actions={
        <>
          {d && <span className="readout arch-stamp">Snapshot at {clock(at)}</span>}
          <button className="btn btn--small" disabled={loading} onClick={() => void refresh()}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </>
      }
    >
      <Explain
        what="A snapshot of the local service: process health, database sizes and integrity, provider status, the embedder, memory totals, and the most recent failures."
        limits="It doesn’t update on its own; refresh to take a new snapshot. Event-loop delay is sampled with a 20 ms timer, so an idle service reads about 20 ms and only the excess means the service was busy. Memory figures cover the COGNITION process, not the model server."
      />
      {error && <ErrorNote error={error} onRetry={() => void refresh()} />}
      {d && (
        <>
          <h3 className="arch-h4">Process</h3>
          <KV
            items={[
              ['Version', d.version],
              ['Node.js', d.node],
              ['Platform', d.platform],
              ['Process ID', d.pid],
              ['Uptime', duration(d.uptimeMs)],
              ['Live cycles', d.liveCycles],
              ['Resident memory', bytes(d.memory.rss)],
              ['JavaScript heap', `${bytes(d.memory.heapUsed)} of ${bytes(d.memory.heapTotal)}`],
              ['External memory', bytes(d.memory.external)],
              ['CPU time', `${num(d.cpu.user / 1e6, 1)} s user, ${num(d.cpu.system / 1e6, 1)} s system`],
              ['Event-loop delay, median', ms(d.eventLoopDelayMs.p50)],
              ['Event-loop delay, 99th percentile', ms(d.eventLoopDelayMs.p99)],
              ['Event-loop delay, maximum', ms(d.eventLoopDelayMs.max)],
              ['Token estimate', `${num(d.estimator.ratio, 2)} characters per token`],
            ]}
          />
          <h3 className="arch-h4">Storage</h3>
          <p className="arch-path">
            <span className="readout">Data folder</span>
            <span className="mono">{d.home}</span>
          </p>
          <KV
            items={[
              ['System database', bytes(d.storage.system)],
              ['Your workspace database', bytes(d.storage.owner)],
              ['Guest spaces open', d.storage.guests],
              ['System database integrity', <Integrity r={d.integrity.system} />],
              ['Workspace database integrity', <Integrity r={d.integrity.owner} />],
            ]}
          />
          <h3 className="arch-h4">Providers</h3>
          {d.providers.length === 0 ? (
            <Empty>No providers are enabled. Configure them on the Models tab.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Provider</th>
                    <th scope="col">Address</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="num">
                      Response time
                    </th>
                    <th scope="col">Version</th>
                    <th scope="col">Error</th>
                  </tr>
                </thead>
                <tbody>
                  {d.providers.map((p) => (
                    <tr key={p.id}>
                      <th scope="row">
                        {p.label}
                        {p.isFixture && <span className="readout">Test fixture, not a model</span>}
                      </th>
                      <td className="mono">{p.baseUrl}</td>
                      <td>{p.ok ? <span className="chip chip--verified">Reachable</span> : <span className="chip chip--fault">Not reachable</span>}</td>
                      <td className="num">{p.latencyMs == null ? '—' : `${p.latencyMs} ms`}</td>
                      <td>{p.version ?? '—'}</td>
                      <td className="wrap">{p.error ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 className="arch-h4">Embeddings</h3>
          <KV
            items={[
              ['Embedding model', <span className="mono">{d.embedder.model}</span>],
              ['Last error', d.embedder.lastError ?? 'None'],
            ]}
          />
          {d.embedder.lastError && <Notice tone="caution" title="Semantic search is degraded">Memory search falls back to keywords until the embedding model responds. Check it on the Models tab.</Notice>}
          <h3 className="arch-h4">Memory</h3>
          <MemoryCounts counts={d.memory_counts} />
          <h3 className="arch-h4">Recent failed cycles</h3>
          {d.recentFailedCycles.length === 0 ? (
            <Empty>No failed or interrupted cycles.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Cycle</th>
                    <th scope="col">Code</th>
                    <th scope="col">What happened</th>
                  </tr>
                </thead>
                <tbody>
                  {d.recentFailedCycles.map((c) => (
                    <tr key={c.id}>
                      <td>{dateTime(c.at)}</td>
                      <td className="mono">{c.id}</td>
                      <td className="mono">{c.error?.code ?? '—'}</td>
                      <td className="wrap">{c.error?.message ?? 'Interrupted by a restart'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h3 className="arch-h4">Recent server errors</h3>
          {d.recentErrors.length === 0 ? (
            <Empty>No server errors since COGNITION started.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Route</th>
                    <th scope="col">Code</th>
                    <th scope="col">Message</th>
                  </tr>
                </thead>
                <tbody>
                  {d.recentErrors.map((e, i) => (
                    <tr key={i}>
                      <td>{dateTime(e.at)}</td>
                      <td className="mono">{e.route}</td>
                      <td className="mono">{e.code}</td>
                      <td className="wrap">{e.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

function Backups() {
  const { data, error, loading, reload } = useApi<Backup[]>('/api/backups');
  const [verified, setVerified] = useState<Record<string, { ok: boolean; problems: string[] }>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const create = () =>
    run(
      'create',
      async () => {
        await post('/api/backups');
        toast('success', 'Backup created');
        setActionError(null);
        await reload();
      },
      (err) => setActionError(`Backup failed: ${errorText(err)}. Check there is free disk space in the data folder.`),
    );
  const verify = (name: string) =>
    run(
      name,
      async () => {
        const r = await post<{ ok: boolean; problems: string[] }>(`/api/backups/${encodeURIComponent(name)}/verify`);
        setVerified((v) => ({ ...v, [name]: r }));
        toast(r.ok ? 'success' : 'error', r.ok ? 'Backup verified' : 'Backup failed verification');
      },
      (err) => setActionError(errorText(err)),
    );
  return (
    <Section
      title="Backups"
      description="Consistent copies of your settings and workspace, taken while COGNITION runs. Guest spaces aren’t included."
      actions={
        <button className="btn btn--primary btn--small" disabled={busy === 'create'} onClick={() => void create()}>
          {busy === 'create' ? 'Creating…' : 'Create backup'}
        </button>
      }
    >
      {error && <ErrorNote error={error} onRetry={reload} />}
      {actionError && <ErrorNote error={actionError} />}
      {!loading && !error && data?.length === 0 && <Empty>No backups yet. Create one before large changes, such as importing memories or switching models.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Created</th>
                <th scope="col" className="num">
                  Size
                </th>
                <th scope="col" className="num">
                  Files
                </th>
                <th scope="col">Verification</th>
              </tr>
            </thead>
            <tbody>
              {data.map((b) => {
                const v = verified[b.name];
                return (
                  <tr key={b.name}>
                    <td className="mono">{b.name}</td>
                    <td>{dateTime(b.createdAt)}</td>
                    <td className="num">{bytes(b.bytes)}</td>
                    <td className="num">{b.files}</td>
                    <td className="wrap">
                      <span className="chip-row">
                        <button className="btn btn--small" disabled={busy === b.name} onClick={() => void verify(b.name)}>
                          {busy === b.name ? 'Verifying…' : 'Verify backup'}
                        </button>
                        {v && (v.ok ? <span className="chip chip--verified">Checksums and integrity passed</span> : <span className="chip chip--fault">{plural(v.problems.length, 'problem')}</span>)}
                      </span>
                      {v && !v.ok && (
                        <ul className="arch-bullets">
                          {v.problems.map((p, i) => (
                            <li key={i}>{p}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Notice title="Restoring a backup">
        Quit COGNITION first, then run <code>node apps/server/src/main.ts restore &lt;name&gt;</code> from the COGNITION folder, with the same <code>COGNITION_HOME</code> if you set one. The backup is verified before anything changes, and your current data is moved aside, not deleted.
      </Notice>
    </Section>
  );
}

function Guests() {
  const { data, error, loading, reload } = useApi<GuestSpace[]>('/api/guests');
  const [actionError, setActionError] = useState<string | null>(null);
  return (
    <Section title="Guest spaces" description="Each guest session gets its own separate database that can never see your workspace.">
      <p className="arch-note">Guest spaces are deleted automatically 12 hours after their last session ends. Delete one sooner here; anyone still using it is signed out.</p>
      {error && <ErrorNote error={error} onRetry={reload} />}
      {actionError && <ErrorNote error={actionError} />}
      {!loading && !error && data?.length === 0 && <Empty>No guest spaces. One is created when you hand COGNITION to a guest.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Space</th>
                <th scope="col">Created</th>
                <th scope="col" className="num">
                  Active sessions
                </th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((g) => (
                <tr key={g.id}>
                  <td className="mono">{g.id}</td>
                  <td>
                    {dateTime(g.createdAt)}
                    <span className="readout">{relative(g.createdAt)}</span>
                  </td>
                  <td className="num">{g.sessions}</td>
                  <td>
                    <ConfirmButton
                      label="Delete space"
                      question={g.sessions ? 'Delete this space and sign its guest out?' : 'Delete this guest space and everything in it?'}
                      confirmLabel="Delete"
                      onConfirm={async () => {
                        try {
                          await del(`/api/guests/${g.id}`);
                          toast('success', 'Guest space deleted');
                          setActionError(null);
                          await reload();
                        } catch (err) {
                          setActionError(errorText(err));
                        }
                      }}
                    />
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

function Brain() {
  const { data, error, reload } = useApi<BrainStatus>('/api/integrations/brain');
  const [result, setResult] = useState<{ ok: boolean; server?: string; tool?: string; results?: number; error?: string } | null>(null);
  const { busy, run } = useBusy();
  const test = () =>
    run(
      'test',
      async () => {
        const r = await post<{ ok: boolean; server?: string; tool?: string; results?: number; error?: string }>('/api/integrations/brain/test');
        setResult(r);
        await reload();
      },
      (err) => setResult({ ok: false, error: errorText(err) }),
    );
  return (
    <Section
      title="Universal Brain"
      description="Read-only search of your Universal Brain knowledge base, through a separate local MCP process."
      actions={
        <button className="btn btn--small" disabled={busy === 'test'} onClick={() => void test()}>
          {busy === 'test' ? 'Testing…' : 'Test connection'}
        </button>
      }
    >
      {error && <ErrorNote error={error} onRetry={reload} />}
      {data && (
        <KV
          items={[
            ['Integration', data.enabled ? 'Turned on' : 'Turned off'],
            ['Process', data.connected ? 'Running' : 'Not running'],
            ['Server', data.server ?? '—'],
            ['Search tool', data.tool ? <span className="mono">{data.tool}</span> : '—'],
            ['Last error', data.error ?? 'None'],
          ]}
        />
      )}
      {data && !data.enabled && (
        <p className="arch-note">
          It’s turned off. Set the command that starts it in <a href="#/architect/settings">Settings</a>. The process starts the first time it’s needed.
        </p>
      )}
      {result && (
        <div aria-live="polite">
          {result.ok ? (
            <Notice tone="verified" title="Connected">
              {result.server} answered through {result.tool}; a test search returned {plural(result.results ?? 0, 'result')}.
            </Notice>
          ) : (
            <Notice tone="fault" title="Connection failed">
              {result.error}. Check the command and arguments in Settings, then test again.
            </Notice>
          )}
        </div>
      )}
    </Section>
  );
}

export default function System() {
  return (
    <>
      <Overview />
      <Backups />
      <Guests />
      <Brain />
    </>
  );
}
