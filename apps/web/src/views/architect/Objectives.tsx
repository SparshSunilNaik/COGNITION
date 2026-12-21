import { useEffect, useState, type ReactNode } from 'react';
import type { ObjectiveDTO, PlanStepDTO } from '@cognition/contracts';
import { post } from '../../lib/api';
import { useStore } from '../../lib/store';
import { dateTime, plural, relative, TOOL_LABELS } from '../../lib/format';
import { useApi, Section, Explain, KV, Empty, ErrorNote, StatusChip, ConfirmButton, Code, Notice, errorText, useBusy } from './kit';

const PAUSABLE = ['active', 'awaiting_approval'];
const RESUMABLE = ['paused', 'interrupted', 'failed'];
const CANCELLABLE = ['active', 'awaiting_approval', 'paused', 'interrupted', 'failed'];

const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);

function toolName(t: string): string {
  if (t.startsWith('procedure:')) return `Procedure ${t.slice(10)}`;
  return TOOL_LABELS[t] ?? t;
}

function Step({ s }: { s: PlanStepDTO }) {
  const hasArgs = s.args && Object.keys(s.args).length > 0;
  return (
    <li className="step">
      <span className="step__n readout num">{s.ordinal}</span>
      <div className="step__head">
        <span className="step__title">{s.title}</span>
        <StatusChip status={s.status} />
      </div>
      <div className="step__body">
        <div className="arch-detail__sub">
          <span className="readout">{s.tool ? toolName(s.tool) : 'No tool — answered by the model'}</span>
          {s.tool && <span className="readout mono">{s.tool}</span>}
          <span className="readout">{s.attempts ? plural(s.attempts, 'attempt') : 'Not attempted yet'}</span>
        </div>
        {hasArgs && (
          <div>
            <span className="readout step__label">Arguments</span>
            <Code value={s.args} label={`Arguments for step ${s.ordinal}`} />
          </div>
        )}
        {s.error && <p className="step__error">{s.error}</p>}
        {s.result != null && (
          <div>
            <span className="readout step__label">Result</span>
            <Code value={s.result} label={`Result of step ${s.ordinal}`} />
          </div>
        )}
      </div>
    </li>
  );
}

function Detail({ o, onChanged }: { o: ObjectiveDTO; onChanged: () => void }) {
  const { busy, run } = useBusy();
  const [error, setError] = useState<string | null>(null);
  const [resumed, setResumed] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    setResumed(null);
  }, [o.id]);
  const done = o.steps.filter((s) => s.status === 'succeeded').length;

  const act = (what: 'pause' | 'resume') =>
    run(
      what,
      async () => {
        await post(`/api/objectives/${o.id}/${what}`);
        if (what === 'resume') {
          setResumed(o.conversationId);
          toast('success', 'Objective resumed');
        } else toast('success', 'Objective paused');
        setError(null);
        onChanged();
      },
      (err) => setError(errorText(err)),
    );

  return (
    <article aria-labelledby="obj-title">
      <header className="arch-detail__head">
        <div>
          <h3 id="obj-title">{o.title}</h3>
          <div className="arch-detail__sub">
            <span className="readout mono">{o.id}</span>
            <span className="readout">
              {done} of {plural(o.steps.length, 'step')} done
            </span>
          </div>
        </div>
        <StatusChip status={o.status} />
      </header>
      <div className="arch-detail__actions">
        {RESUMABLE.includes(o.status) && (
          <button className="btn btn--primary btn--small" disabled={!!busy || !o.conversationId} onClick={() => void act('resume')}>
            {busy === 'resume' ? 'Resuming…' : 'Resume objective'}
          </button>
        )}
        {PAUSABLE.includes(o.status) && (
          <button className="btn btn--small" disabled={!!busy} onClick={() => void act('pause')}>
            {busy === 'pause' ? 'Pausing…' : 'Pause objective'}
          </button>
        )}
        {CANCELLABLE.includes(o.status) && (
          <ConfirmButton
            label="Cancel objective"
            question="Cancel this objective? Remaining steps won’t run."
            confirmLabel="Cancel objective"
            cancelLabel="Keep it"
            onConfirm={async () => {
              try {
                await post(`/api/objectives/${o.id}/cancel`);
                toast('success', 'Objective cancelled');
                setError(null);
                onChanged();
              } catch (err) {
                setError(errorText(err));
              }
            }}
          />
        )}
        {o.conversationId && <a href={`#/c/${o.conversationId}`}>Open conversation</a>}
      </div>
      {resumed && (
        <Notice tone="plain" title="Resumed in its conversation" role="status">
          A new cycle is continuing this objective in the conversation it started in. Completed steps are reused, not run again. <a href={`#/c/${resumed}`}>Follow it there</a>.
        </Notice>
      )}
      {o.status === 'awaiting_approval' && <Notice tone="caution" title="Waiting for your approval">A step needs your permission before it can run. Approve or deny it in the conversation.</Notice>}
      {error && <ErrorNote error={error} />}
      <KV
        items={[
          ['Created', dateTime(o.createdAt)],
          ['Updated', dateTime(o.updatedAt)],
          ['Started by cycle', o.cycleId ? <span className="mono">{o.cycleId}</span> : 'None'],
          ...(o.parentId ? ([['Parent objective', <span className="mono">{o.parentId}</span>]] as [string, ReactNode][]) : []),
        ]}
      />
      <h4 className="arch-h4">Constraints</h4>
      {o.constraints.length ? (
        <ul className="arch-bullets">
          {o.constraints.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      ) : (
        <Empty>No standing instructions applied to this objective.</Empty>
      )}
      <h4 className="arch-h4">Steps</h4>
      {o.steps.length ? (
        <ol className="step-list">
          {o.steps.map((s) => (
            <Step key={s.id} s={s} />
          ))}
        </ol>
      ) : (
        <Empty>This objective has no steps.</Empty>
      )}
    </article>
  );
}

export default function Objectives() {
  const { data, error, loading, reload } = useApi<ObjectiveDTO[]>('/api/objectives');
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => {
    if (data?.length && (!sel || !data.find((o) => o.id === sel))) setSel(data[0].id);
  }, [data, sel]);
  const current = data?.find((o) => o.id === sel) ?? null;
  return (
    <div className="arch-split">
      <Section
        title="Objectives"
        description="Multi-step plans COGNITION made to answer requests that need tools."
        actions={
          <button className="btn btn--small" onClick={() => void reload()}>
            Refresh
          </button>
        }
      >
        <Explain
          what="When a request needs tools, COGNITION writes a plan of ordered steps and runs each one through the permissioned tool gateway, recording arguments, results, errors and attempts. Objectives survive restarts and can be paused, resumed or cancelled."
          limits="Resuming starts a new cycle in the objective’s conversation and is idempotent: steps that already succeeded are reused, never run again; only pending and failed steps run. Pausing takes effect before the next step — a step already running finishes first."
        />
        {error && <ErrorNote error={error} onRetry={reload} />}
        {!loading && !error && data?.length === 0 && <Empty>No objectives yet. Ask for something that needs a tool, such as “What is 48271 × 65537?”, and its plan appears here.</Empty>}
        <ul className="arch-list" aria-label="Objectives">
          {data?.map((o) => {
            const done = o.steps.filter((s) => s.status === 'succeeded').length;
            return (
              <li key={o.id}>
                <button type="button" className="arch-row" aria-current={sel === o.id ? 'true' : undefined} onClick={() => setSel(o.id)}>
                  <span className="arch-row__title">{o.title}</span>
                  <span className="arch-row__meta">
                    <span className="readout">
                      {done} of {plural(o.steps.length, 'step')}
                    </span>
                    <span className="readout">{relative(o.updatedAt)}</span>
                  </span>
                  <span className="arch-row__side">
                    <StatusChip status={o.status} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Section>
      <div className="arch-split__detail" tabIndex={0} role="region" aria-label="Objective detail">{current ? <Detail o={current} onChanged={() => void reload()} /> : <Empty>Select an objective to see its steps.</Empty>}</div>
    </div>
  );
}
