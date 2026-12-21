import { useEffect, useState } from 'react';
import type { CycleEvent, Usage } from '@cognition/contracts';
import { clock, DEPTH_LABELS, relative, seconds } from '../../lib/format';
import { useApi, Section, Explain, KV, Empty, ErrorNote, StatusChip, Meter } from './kit';

interface CycleRow {
  id: string;
  conversationId: string;
  status: string;
  depth: string | null;
  depthReason: string | null;
  model: string | null;
  usage: Usage | null;
  error: { code: string; message: string } | null;
  startedAt: number;
  endedAt: number | null;
}
interface ContextItem {
  kind: string;
  ref: string;
  tokens: number;
  included: boolean;
  reason: string;
}
interface CycleDetail extends CycleRow {
  budget: Record<string, number>;
  subsystems: Record<string, boolean>;
  events: CycleEvent[];
  context: { tokens: number; budget: number; items: ContextItem[]; strategy: string; ratio: number } | null;
}

function describe(e: CycleEvent): string {
  switch (e.type) {
    case 'cycle.started':
      return `Started with ${e.model} (${e.provider})`;
    case 'depth.decided':
      return `Depth ${DEPTH_LABELS[e.depth]} — ${e.reason}`;
    case 'constraints.updated':
      return `${e.constraints.length} standing instruction${e.constraints.length === 1 ? '' : 's'} pinned`;
    case 'memory.retrieved':
      return `${(e.hits as { selected: boolean }[]).filter((h) => h.selected).length} of ${e.hits.length} memories selected (${e.mode}, ${e.ms} ms)${e.degraded ? ` — ${e.degraded}` : ''}`;
    case 'context.assembled':
      return `Context ${e.tokens.toLocaleString()} / ${e.budget.toLocaleString()} tokens, ${e.messagesIncluded} of ${e.messagesTotal} earlier messages${e.summaryVersion ? `, summary v${e.summaryVersion}` : ''}`;
    case 'model.started':
      return `Model call — ${e.purpose}`;
    case 'model.completed':
      return `Model ${e.purpose}: ${e.tokensIn.toLocaleString()} in, ${e.tokensOut.toLocaleString()} out (${e.reasoningTokens.toLocaleString()} reasoning), ${seconds(e.ms)}`;
    case 'plan.created':
      return `Plan “${e.title}” with ${e.steps.length} step${e.steps.length === 1 ? '' : 's'}`;
    case 'plan.rejected':
      return `Plan rejected — ${e.reason}`;
    case 'step.updated':
      return `Step ${e.status.replace(/_/g, ' ')}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'approval.requested':
      return `Approval requested — ${(e.approval as { reason: string }).reason}`;
    case 'approval.resolved':
      return `Approval ${e.decision}`;
    case 'tool.started':
      return `Tool ${e.tool} started`;
    case 'tool.completed':
      return `Tool ${e.tool} ${e.ok ? 'succeeded' : 'failed'} — ${e.summary} (${seconds(e.ms)})`;
    case 'evaluation.completed':
      return `Evaluation ${e.verdict}${e.retried ? ' after one corrective retry' : ''} — ${e.checks.filter((c) => c.ok).length}/${e.checks.length} checks passed`;
    case 'consolidation.completed':
      return `Consolidation: ${e.promoted} stored, ${e.pending} for review, ${e.skipped} skipped${e.notes.length ? ` — ${e.notes.join('; ')}` : ''}`;
    case 'message.reset':
      return `Response text reset — ${e.reason}`;
    case 'message.completed':
      return `Message ${e.status}`;
    case 'cycle.completed':
      return `Completed in ${seconds(e.usage.totalMs)}`;
    case 'cycle.failed':
      return `Failed — ${e.error.message}`;
    case 'cycle.cancelled':
      return `Cancelled — ${e.reason}`;
    default:
      return e.type;
  }
}

const tone = (t: string) => (t.startsWith('memory') || t.startsWith('context') || t.startsWith('constraints') ? 'ion' : t.startsWith('tool') || t.startsWith('plan') || t.startsWith('step') || t.startsWith('approval') ? 'solar' : t.endsWith('failed') ? 'fault' : 'frost');

function Detail({ id }: { id: string }) {
  const { data, error, reload } = useApi<CycleDetail>(`/api/cycles/${id}`, [id]);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <p className="readout">Loading cycle…</p>;
  const u = data.usage;
  const t0 = data.startedAt;
  return (
    <div className="cycle-detail">
      <header className="cycle-detail__head">
        <div>
          <h3>
            Cycle <span className="mono">{data.id}</span>
          </h3>
          <p className="readout">
            {new Date(data.startedAt).toLocaleString()} — {data.model}
          </p>
        </div>
        <StatusChip status={data.status} />
      </header>
      {u && (
        <KV
          items={[
            ['Total', seconds(u.totalMs)],
            ['Model inference', seconds(u.inferenceMs)],
            ['Orchestration overhead', seconds(u.overheadMs)],
            ['Retrieval', seconds(u.retrievalMs)],
            ['Tools', seconds(u.toolMs)],
            ['Model calls', `${u.modelCalls} of ${data.budget.maxModelCalls}`],
            ['Tool calls', `${u.toolCalls} of ${data.budget.maxToolCalls}`],
            ['Tokens', `${u.tokensIn.toLocaleString()} in, ${u.tokensOut.toLocaleString()} out (${u.reasoningTokens.toLocaleString()} reasoning)`],
          ]}
        />
      )}
      {data.error && <ErrorNote error={`${data.error.code}: ${data.error.message}`} />}
      <h4 className="arch-h4">Timeline</h4>
      <ol className="timeline">
        {data.events.map((e) => (
          <li key={e.seq} className={`timeline__item timeline__item--${tone(e.type)}`}>
            <span className="timeline__t readout num">+{((e.at - t0) / 1000).toFixed(2)} s</span>
            <span className="timeline__mark" aria-hidden="true" />
            <span className="timeline__text">{describe(e)}</span>
          </li>
        ))}
      </ol>
      {data.context && (
        <>
          <h4 className="arch-h4">Context composition</h4>
          <p className="arch-note">
            Strategy <strong>{data.context.strategy}</strong>. Estimated {data.context.tokens.toLocaleString()} of {data.context.budget.toLocaleString()} tokens (≈{data.context.ratio.toFixed(2)} characters per token, calibrated from the provider’s counts).
          </p>
          <Meter value={data.context.tokens} max={data.context.budget} label="Context used" />
          <table className="table context-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Reference</th>
                <th>Tokens</th>
                <th>Included</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {data.context.items.map((it, i) => (
                <tr key={i} data-excluded={!it.included || undefined}>
                  <td>{it.kind}</td>
                  <td className="mono">{it.ref}</td>
                  <td className="num">{it.tokens.toLocaleString()}</td>
                  <td>{it.included ? 'yes' : 'no'}</td>
                  <td>{it.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

export default function Cycles() {
  const { data, error, loading, reload } = useApi<CycleRow[]>('/api/cycles?limit=100');
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => {
    if (!sel && data?.length) setSel(data[0].id);
  }, [data, sel]);
  return (
    <div className="arch-split">
      <Section
        title="Cognitive cycles"
        description="Each message runs as one bounded cycle with its own budget, deadline and event record."
        actions={
          <button className="btn btn--small" onClick={() => void reload()}>
            Refresh
          </button>
        }
      >
        <Explain
          what="Records every phase of every response: depth decision, retrieval, planning, tool use, verification and consolidation, with timings separated into model inference and COGNITION’s own overhead."
          limits="Timings are wall-clock on this machine. Token counts come from the model provider; when a provider doesn’t report them, they are estimated and marked so."
        />
        {error && <ErrorNote error={error} onRetry={reload} />}
        {!loading && data?.length === 0 && <Empty>No cycles yet. Send a message and its full record appears here.</Empty>}
        <ul className="cycle-list" aria-label="Cycles">
          {data?.map((c) => (
            <li key={c.id}>
              <button className="cycle-row" aria-current={sel === c.id || undefined} onClick={() => setSel(c.id)}>
                <span className="readout num">{clock(c.startedAt)}</span>
                <span className="cycle-row__depth">{c.depth ? DEPTH_LABELS[c.depth] : '—'}</span>
                <span className="readout">{c.usage ? seconds(c.usage.totalMs) : '…'}</span>
                <StatusChip status={c.status} />
                <span className="readout cycle-row__when">{relative(c.startedAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </Section>
      <div className="arch-split__detail" tabIndex={0} role="region" aria-label="Cycle detail">{sel ? <Detail id={sel} /> : <Empty>Select a cycle to inspect it.</Empty>}</div>
    </div>
  );
}
