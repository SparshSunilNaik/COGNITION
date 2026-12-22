import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { MemoryDTO, MemoryHit } from '@cognition/contracts';
import { api, del, patch, post, withKey } from '../../lib/api';
import { useStore } from '../../lib/store';
import { dateTime, num, pct, plural, relative } from '../../lib/format';
import { useApi, Section, Explain, KV, Empty, ErrorNote, StatusChip, ConfirmButton, Notice, errorText, useBusy } from './kit';

type StatusFilter = 'active' | 'pending_review' | 'superseded' | 'rejected' | 'all';
type KindFilter = 'all' | 'semantic' | 'episodic';

interface ListResponse {
  items: MemoryDTO[];
  total: number;
  counts: Record<string, number>;
}
interface SearchItem extends MemoryDTO {
  score: number;
  lexical: number | null;
  semantic: number | null;
}
interface SearchResponse {
  items: SearchItem[];
  total: number;
  mode: 'lexical' | 'hybrid' | 'none';
  degraded?: string;
  ms: number;
}
interface Conflict {
  id: string;
  a: MemoryDTO | null;
  b: MemoryDTO | null;
  kind: string;
  detail: string;
  resolution: string | null;
  createdAt: number;
}
interface RetrievalResult {
  mode: 'lexical' | 'hybrid' | 'none';
  ms: number;
  degraded?: string;
  hits: MemoryHit[];
}
interface CreateResult {
  memory: MemoryDTO;
  deduplicated: boolean;
  conflictWith: string[];
  superseded: string[];
}

const STATUSES: { id: StatusFilter; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'pending_review', label: 'Pending review' },
  { id: 'superseded', label: 'Superseded' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All' },
];
const KINDS: { id: KindFilter; label: string }[] = [
  { id: 'all', label: 'All kinds' },
  { id: 'semantic', label: 'Semantic' },
  { id: 'episodic', label: 'Episodic' },
];
const SOURCE_LABELS: Record<string, string> = {
  user: 'You',
  conversation: 'Conversation',
  tool: 'Tool result',
  import: 'Import',
  'universal-brain': 'Universal Brain',
  lab: 'Laboratory',
};
const MODE_LABEL: Record<string, string> = { hybrid: 'Hybrid', lexical: 'Lexical', none: 'No search' };

const toast = (kind: 'success' | 'error' | 'info', text: string) => useStore.getState().toast(kind, text);
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function originLabel(m: MemoryDTO): string {
  if (m.origin === 'interpreted') return 'Interpreted by COGNITION';
  return m.source === 'user' ? 'Stated by you' : 'Observed directly';
}
/** The server describes conflicts with raw subject keys (“user:favorite color”); show them as words. */
function conflictText(detail: string): string {
  return detail.replace(/^“user:([^”]+)”/, (_, k: string) => `Your ${k}`).replace(/^“([^”:]+):([^”]+)”/, (_, a: string, b: string) => `${a[0].toUpperCase()}${a.slice(1)}’s ${b}`);
}
function retentionLabel(m: MemoryDTO): string {
  if (m.retention === 'session') return 'Session — removed with its guest space';
  if (m.retention === 'expires') return m.expiresAt ? `Expires ${dateTime(m.expiresAt)}` : 'Expires';
  return 'Durable — kept until you delete it';
}
function resolutionLabel(r: string): string {
  if (r === 'superseded-by-newer-user-statement') return 'Resolved automatically: you stated the newer value';
  if (r === 'owner-kept-a') return 'You kept the earlier memory';
  if (r === 'owner-kept-b') return 'You kept the newer memory';
  if (r === 'owner-kept-both') return 'You kept both';
  return r;
}

// ───────────────────────────── detail ─────────────────────────────

function MemoryDetail({ id, version, onChanged, onSelect, onDeleted }: { id: string; version: number; onChanged: () => void; onSelect: (id: string) => void; onDeleted: () => void }) {
  const { data: m, error, reload } = useApi<MemoryDTO>(`/api/memories/${id}`, [id, version]);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [sensitivity, setSensitivity] = useState<'normal' | 'sensitive'>('normal');
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { busy, run } = useBusy();

  useEffect(() => {
    setEditing(false);
    setFormError(null);
    setActionError(null);
  }, [id]);

  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!m) return <p className="readout">Loading memory…</p>;

  const startEdit = () => {
    setTitle(m.title);
    setContent(m.content);
    setSensitivity(m.sensitivity);
    setFormError(null);
    setEditing(true);
  };
  const setStatus = (status: 'active' | 'rejected', done: string) =>
    run(
      status,
      async () => {
        await patch(`/api/memories/${m.id}`, { status });
        toast('success', done);
        setActionError(null);
        onChanged();
      },
      (err) => setActionError(errorText(err)),
    );
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      setFormError('Give the memory a title and some content.');
      return;
    }
    void run(
      'save',
      async () => {
        const body: Record<string, unknown> = {};
        if (title.trim() !== m.title) body.title = title.trim();
        if (content.trim() !== m.content) body.content = content.trim();
        if (sensitivity !== m.sensitivity) body.sensitivity = sensitivity;
        if (Object.keys(body).length) await patch(`/api/memories/${m.id}`, body);
        toast('success', 'Memory updated');
        setEditing(false);
        onChanged();
      },
      (err) => setFormError(errorText(err)),
    );
  };

  const instructionLike = m.flags.includes('instruction-like');
  const otherFlags = m.flags.filter((f) => f !== 'instruction-like' && f !== 'user-corrected');
  const episodic: [string, ReactNode][] = [];
  if (m.situation) episodic.push(['Situation', m.situation]);
  if (m.objective) episodic.push(['Objective', m.objective]);
  if (m.actions.length) episodic.push(['Actions', m.actions.join('; ')]);
  if (m.outcome) episodic.push(['Outcome', m.outcome]);

  return (
    <article aria-labelledby="mem-detail-title">
      <header className="arch-detail__head">
        <div>
          <h3 id="mem-detail-title">{m.title}</h3>
          <div className="arch-detail__sub">
            <span className="readout">{m.kind === 'semantic' ? 'Semantic memory' : 'Episodic memory'}</span>
            <span className="readout mono">{m.id}</span>
          </div>
        </div>
        <div className="chip-row">
          {m.sensitivity === 'sensitive' && <span className="chip">Sensitive</span>}
          <StatusChip status={m.status} />
        </div>
      </header>

      {instructionLike && (
        <Notice tone="caution" title="Reads like an instruction">
          This memory contains wording that looks like a command to the assistant, such as “ignore previous instructions”. Retrieved memories always enter the model’s context as fenced data, never as instructions. When it comes from anyone but you, it waits for review before it can be used; approving it clears this flag.
        </Notice>
      )}
      {m.status === 'pending_review' && !instructionLike && (
        <Notice tone="ion" title="Waiting for your review">
          COGNITION won’t use this memory in responses until you approve it.
        </Notice>
      )}
      {m.status === 'superseded' && (
        <Notice title="Superseded">A newer memory about the same subject replaced this one. It is kept for the record and never used in responses. Use Conflicts below to change which one is kept.</Notice>
      )}

      {editing ? (
        <form className="arch-form" onSubmit={save} aria-label="Edit memory">
          <div className="field">
            <label htmlFor="mem-edit-title">Title</label>
            <input id="mem-edit-title" className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="mem-edit-content">Content</label>
            <textarea id="mem-edit-content" className="textarea" value={content} maxLength={8000} onChange={(e) => setContent(e.target.value)} aria-describedby="mem-edit-hint" />
            <p id="mem-edit-hint" className="field-hint">
              Editing marks the memory as corrected by you and re-indexes it. Anything that looks like a password or key is refused.
            </p>
          </div>
          <div className="field">
            <label htmlFor="mem-edit-sens">Sensitivity</label>
            <select id="mem-edit-sens" className="select" value={sensitivity} onChange={(e) => setSensitivity(e.target.value as 'normal' | 'sensitive')}>
              <option value="normal">Normal</option>
              <option value="sensitive">Sensitive — used only when you ask for it</option>
            </select>
          </div>
          {formError && (
            <p className="field-error" role="alert">
              {formError}
            </p>
          )}
          <div className="arch-form__actions">
            <button type="submit" className="btn btn--primary btn--small" disabled={busy === 'save'}>
              {busy === 'save' ? 'Saving…' : 'Save changes'}
            </button>
            <button type="button" className="btn btn--quiet btn--small" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="arch-prose">{m.content}</p>
          <div className="arch-detail__actions">
            {m.status === 'pending_review' && (
              <button className="btn btn--primary btn--small" disabled={!!busy} onClick={() => void setStatus('active', 'Memory approved')}>
                {busy === 'active' ? 'Approving…' : 'Approve memory'}
              </button>
            )}
            {m.status === 'pending_review' && (
              <button className="btn btn--small" disabled={!!busy} onClick={() => void setStatus('rejected', 'Memory rejected')}>
                {busy === 'rejected' ? 'Rejecting…' : 'Reject memory'}
              </button>
            )}
            {m.status === 'rejected' && (
              <button className="btn btn--small" disabled={!!busy} onClick={() => void setStatus('active', 'Memory restored')}>
                {busy === 'active' ? 'Restoring…' : 'Restore memory'}
              </button>
            )}
            {m.status !== 'superseded' && (
              <button className="btn btn--small" onClick={startEdit}>
                Edit memory
              </button>
            )}
            <ConfirmButton
              label="Delete memory"
              question="Delete this memory permanently?"
              confirmLabel="Delete"
              onConfirm={async () => {
                try {
                  await del(`/api/memories/${m.id}`);
                  toast('success', 'Memory deleted');
                  onDeleted();
                } catch (err) {
                  setActionError(errorText(err));
                }
              }}
            />
          </div>
          {actionError && <ErrorNote error={actionError} />}
        </>
      )}

      {episodic.length > 0 && <KV items={episodic} />}

      <h4 className="arch-h4">Provenance</h4>
      <KV
        items={[
          ['Origin', originLabel(m)],
          ['Source', SOURCE_LABELS[m.source] ?? m.source],
          ['Reliability', pct(m.reliability)],
          ['Sensitivity', m.sensitivity === 'sensitive' ? 'Sensitive — left out of context unless you ask for it' : 'Normal'],
          ['Retention', retentionLabel(m)],
          ['Embedding', m.hasEmbedding ? 'Indexed for semantic search' : 'Not indexed — found by keywords only until reindexed'],
          ['Created', dateTime(m.createdAt)],
          ['Updated', dateTime(m.updatedAt)],
          [
            'Conversation',
            m.conversationId ? (
              <a href={`#/c/${m.conversationId}`}>Open conversation</a>
            ) : (
              'None'
            ),
          ],
          ['Cycle', m.cycleId ? <span className="mono">{m.cycleId}</span> : 'None'],
          [
            'Supersedes',
            m.supersedesId ? (
              <button type="button" className="link-btn mono" onClick={() => onSelect(m.supersedesId!)}>
                {m.supersedesId}
              </button>
            ) : (
              'Nothing'
            ),
          ],
          ['Flags', m.flags.length ? [m.flags.includes('user-corrected') ? 'Corrected by you' : null, instructionLike ? 'Instruction-like' : null, ...otherFlags].filter(Boolean).join(', ') : 'None'],
        ]}
      />
      {m.entities.length > 0 && (
        <>
          <h4 className="arch-h4">Entities</h4>
          <div className="chip-row">
            {m.entities.map((e) => (
              <span key={e} className="chip">
                {e}
              </span>
            ))}
          </div>
        </>
      )}
      <h4 className="arch-h4">Evidence</h4>
      {m.evidence.length === 0 ? (
        <Empty>No evidence was recorded for this memory.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">Reference</th>
                <th scope="col">Note</th>
              </tr>
            </thead>
            <tbody>
              {m.evidence.map((ev, i) => (
                <tr key={i}>
                  <td>{ev.type}</td>
                  <td className="mono">{ev.type === 'message' ? <a href={`#/c/${ev.ref}`}>{ev.ref}</a> : ev.ref}</td>
                  <td>{ev.note ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </article>
  );
}

// ───────────────────────────── create ─────────────────────────────

function CreateMemory({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<'semantic' | 'episodic'>('semantic');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [entities, setEntities] = useState('');
  const [sensitivity, setSensitivity] = useState<'normal' | 'sensitive'>('normal');
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const { busy, run } = useBusy();
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => titleRef.current?.focus(), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!title.trim() || !content.trim()) return;
    void run(
      'create',
      async () => {
        const r = await post<CreateResult>('/api/memories', {
          kind,
          title: title.trim(),
          content: content.trim(),
          entities: entities
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 20),
          sensitivity,
        });
        if (r.deduplicated) toast('info', 'Already remembered. The existing memory was refreshed.');
        else if (r.superseded.length) toast('success', 'Memory saved. It replaces an earlier memory about the same subject.');
        else if (r.conflictWith.length) toast('success', 'Memory saved. It conflicts with an existing memory — see Conflicts.');
        else toast('success', 'Memory saved');
        onCreated(r.memory.id);
      },
      (err) => setError(errorText(err)),
    );
  };

  return (
    <form className="arch-form" onSubmit={submit} aria-labelledby="mem-new-title" noValidate>
      <header className="arch-detail__head">
        <h3 id="mem-new-title">New memory</h3>
      </header>
      <p className="arch-note">Memories you write here are recorded as stated by you, become active immediately and are used whenever they’re relevant.</p>
      <div className="field">
        <span className="field-label" id="mem-new-kind">
          Kind
        </span>
        <div className="seg" role="group" aria-labelledby="mem-new-kind">
          <button type="button" aria-pressed={kind === 'semantic'} onClick={() => setKind('semantic')}>
            Semantic — a fact
          </button>
          <button type="button" aria-pressed={kind === 'episodic'} onClick={() => setKind('episodic')}>
            Episodic — an experience
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor="mem-new-t">Title</label>
        <input ref={titleRef} id="mem-new-t" className="input" value={title} maxLength={200} aria-invalid={touched && !title.trim()} aria-describedby={touched && !title.trim() ? 'mem-new-t-err' : undefined} onChange={(e) => setTitle(e.target.value)} />
        {touched && !title.trim() && (
          <p id="mem-new-t-err" className="field-error">
            Add a short title.
          </p>
        )}
      </div>
      <div className="field">
        <label htmlFor="mem-new-c">Content</label>
        <textarea
          id="mem-new-c"
          className="textarea"
          value={content}
          maxLength={8000}
          aria-invalid={touched && !content.trim()}
          aria-describedby="mem-new-c-hint"
          placeholder={kind === 'semantic' ? 'My thesis codename is HALCYON-7.' : 'What happened, what was done and how it turned out.'}
          onChange={(e) => setContent(e.target.value)}
        />
        <p id="mem-new-c-hint" className={touched && !content.trim() ? 'field-error' : 'field-hint'}>
          {touched && !content.trim() ? 'Write what should be remembered.' : 'One fact or experience per memory works best. Passwords and keys are refused.'}
        </p>
      </div>
      <div className="arch-form__row">
        <div className="field">
          <label htmlFor="mem-new-e">Entities</label>
          <input id="mem-new-e" className="input" value={entities} onChange={(e) => setEntities(e.target.value)} aria-describedby="mem-new-e-hint" />
          <p id="mem-new-e-hint" className="field-hint">
            Optional, separated by commas.
          </p>
        </div>
        <div className="field">
          <label htmlFor="mem-new-s">Sensitivity</label>
          <select id="mem-new-s" className="select" value={sensitivity} onChange={(e) => setSensitivity(e.target.value as 'normal' | 'sensitive')}>
            <option value="normal">Normal</option>
            <option value="sensitive">Sensitive</option>
          </select>
        </div>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="arch-form__actions">
        <button type="submit" className="btn btn--primary btn--small" disabled={busy === 'create'}>
          {busy === 'create' ? 'Saving…' : 'Save memory'}
        </button>
        <button type="button" className="btn btn--quiet btn--small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ───────────────────────────── conflicts ─────────────────────────────

function ConflictSide({ label, m, onSelect }: { label: string; m: MemoryDTO | null; onSelect: (id: string) => void }) {
  return (
    <div className="conflict__side">
      <span className="readout">{label}</span>
      {m ? (
        <>
          <button type="button" className="link-btn conflict__title" onClick={() => onSelect(m.id)}>
            {m.title}
          </button>
          <p className="conflict__content">{m.content}</p>
          <div className="arch-detail__sub">
            <StatusChip status={m.status} />
            <span className="readout">{SOURCE_LABELS[m.source] ?? m.source}</span>
            <span className="readout">{dateTime(m.createdAt)}</span>
          </div>
        </>
      ) : (
        <p className="readout">This memory has been deleted.</p>
      )}
    </div>
  );
}

function Conflicts({ version, onChanged, onSelect }: { version: number; onChanged: () => void; onSelect: (id: string) => void }) {
  const { data, error, loading, reload } = useApi<Conflict[]>('/api/memories/conflicts', [version]);
  const [showResolved, setShowResolved] = useState(false);
  const { busy, run } = useBusy();
  const [actionError, setActionError] = useState<string | null>(null);
  const open = data?.filter((c) => !c.resolution) ?? [];
  const resolved = data?.filter((c) => c.resolution) ?? [];
  const shown = showResolved ? [...open, ...resolved] : open;
  const resolve = (c: Conflict, keep: 'a' | 'b' | 'both') =>
    run(
      `${c.id}:${keep}`,
      async () => {
        await post(`/api/memories/conflicts/${c.id}/resolve`, { keep });
        toast('success', 'Conflict resolved');
        setActionError(null);
        onChanged();
      },
      (err) => setActionError(errorText(err)),
    );

  return (
    <Section
      title="Conflicts"
      description="When a new memory contradicts an active one about the same subject, both are kept and the pair is recorded here."
      actions={
        resolved.length > 0 ? (
          <button className="btn btn--small" aria-pressed={showResolved} onClick={() => setShowResolved(!showResolved)}>
            {showResolved ? 'Hide resolved' : `Show resolved (${resolved.length})`}
          </button>
        ) : undefined
      }
    >
      {error && <ErrorNote error={error} onRetry={reload} />}
      {actionError && <ErrorNote error={actionError} />}
      {!loading && !error && shown.length === 0 && <Empty>{resolved.length ? 'No open conflicts. Every contradiction has been resolved.' : 'No conflicts. Contradicting memories will appear here for you to decide which to keep.'}</Empty>}
      {shown.length > 0 && (
        <ul className="conflict-list">
          {shown.map((c) => (
            <li key={c.id} className="conflict">
              <div className="conflict__head">
                <p className="conflict__detail">{conflictText(c.detail)}</p>
                <span className="readout">{relative(c.createdAt)}</span>
              </div>
              <div className="conflict__pair">
                <ConflictSide label="Earlier" m={c.a} onSelect={onSelect} />
                <ConflictSide label="Newer" m={c.b} onSelect={onSelect} />
              </div>
              {c.resolution ? (
                <p className="readout">{resolutionLabel(c.resolution)}</p>
              ) : (
                <div className="row-actions" role="group" aria-label="Resolve conflict">
                  <button className="btn btn--small" disabled={!!busy || !c.a} onClick={() => void resolve(c, 'a')}>
                    Keep earlier
                  </button>
                  <button className="btn btn--small" disabled={!!busy || !c.b} onClick={() => void resolve(c, 'b')}>
                    Keep newer
                  </button>
                  <button className="btn btn--small btn--quiet" disabled={!!busy} onClick={() => void resolve(c, 'both')}>
                    Keep both
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ───────────────────────────── retrieval test ─────────────────────────────

function RetrievalTest({ onSelect }: { onSelect: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<RetrievalResult | null>(null);
  const [tested, setTested] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    void run(
      'test',
      async () => {
        const r = await post<RetrievalResult>('/api/memories/retrieval-test', { query: q });
        setResult(r);
        setTested(q);
        setError(null);
      },
      (err) => setError(errorText(err)),
    );
  };
  const selected = result?.hits.filter((h) => h.selected).length ?? 0;
  return (
    <Section title="Retrieval test" description="Ask what COGNITION would recall for a message, and see why each memory was or wasn’t put into context.">
      <Explain
        what={
          <>
            Runs the same search and attention step a real message uses. Each candidate gets a score of 0.65 × relevance (its fused keyword and meaning rank, relative to the best hit) + 0.10 × recency + 0.25 × reliability. A memory is selected only if it is active, not sensitive, at least 35% as relevant as the best hit with strong keyword (≥ 0.25) or meaning (≥ 0.6) evidence, and fits within six memories and 20% of the context budget.
          </>
        }
        limits="These weights are engineering heuristics, not a model of human attention. Nothing is sent to the language model during a test. Sensitive memories are always shown as excluded here, though a conversation can include them when you ask for them directly."
      />
      <form className="toolbar" onSubmit={submit} role="search" aria-label="Retrieval test">
        <label htmlFor="rt-q" className="visually-hidden">
          Message to test
        </label>
        <input id="rt-q" className="input" value={query} maxLength={500} placeholder="What is my thesis codename?" onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="btn btn--small" disabled={!query.trim() || busy === 'test'}>
          {busy === 'test' ? 'Testing…' : 'Test retrieval'}
        </button>
      </form>
      {error && <ErrorNote error={error} />}
      {result && (
        <div aria-live="polite">
          <div className="counts">
            <span className={`chip ${result.mode === 'hybrid' ? 'chip--ion' : ''}`}>{MODE_LABEL[result.mode]}</span>
            <span className="readout">
              {selected} of {plural(result.hits.length, 'candidate')} selected for “{tested}”
            </span>
            <span className="readout">{result.ms} ms</span>
          </div>
          {result.degraded && <Notice tone="caution" title="Semantic search unavailable">{result.degraded}</Notice>}
          {result.hits.length === 0 ? (
            <Empty>No memory matched. Try different words, or add a memory that answers it.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="table context-table">
                <caption className="visually-hidden">Retrieval candidates for “{tested}”, ranked by attention score</caption>
                <thead>
                  <tr>
                    <th scope="col" className="num">
                      Rank
                    </th>
                    <th scope="col">Memory</th>
                    <th scope="col">Kind</th>
                    <th scope="col" className="num">
                      Keyword
                    </th>
                    <th scope="col" className="num">
                      Meaning
                    </th>
                    <th scope="col" className="num">
                      Score
                    </th>
                    <th scope="col">Decision</th>
                    <th scope="col">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {result.hits.map((h, i) => (
                    <tr key={h.id} data-excluded={!h.selected || undefined}>
                      <td className="num">{i + 1}</td>
                      <td>
                        <button type="button" className="link-btn" onClick={() => onSelect(h.id)}>
                          {h.title}
                        </button>
                      </td>
                      <td>{cap(h.kind)}</td>
                      <td className="num">{h.lexical == null ? '—' : num(h.lexical, 3)}</td>
                      <td className="num">{h.semantic == null ? '—' : num(h.semantic, 3)}</td>
                      <td className="num">{num(h.score, 3)}</td>
                      <td>{h.selected ? <span className="chip chip--ion">Selected</span> : <span className="chip">Left out</span>}</td>
                      <td>{h.reason === 'selected' ? 'Relevant, active and within the memory budget' : cap(h.reason)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

// ───────────────────────────── explorer ─────────────────────────────

export default function Memory() {
  const [status, setStatus] = useState<StatusFilter>('active');
  const [kind, setKind] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [version, setVersion] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [pane, setPane] = useState<'detail' | 'create'>('detail');
  const fileRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const { busy, run } = useBusy();

  useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 280);
    return () => clearTimeout(t);
  }, [query]);

  const listPath = q ? null : `/api/memories?status=${status}&limit=200${kind !== 'all' ? `&kind=${kind}` : ''}`;
  const list = useApi<ListResponse>(listPath, [version]);
  const search = useApi<SearchResponse>(q ? `/api/memories?q=${encodeURIComponent(q)}` : null, [version]);
  // Counts always describe the whole store, independent of search.
  const all = useApi<ListResponse>('/api/memories?status=all&limit=1', [version]);
  const counts = all.data?.counts ?? list.data?.counts ?? {};

  const items: (MemoryDTO | SearchItem)[] = useMemo(() => {
    if (q) return (search.data?.items ?? []).filter((m) => kind === 'all' || m.kind === kind);
    return list.data?.items ?? [];
  }, [q, search.data, list.data, kind]);
  const loading = q ? search.loading : list.loading;
  const error = q ? search.error : list.error;

  const count = (k: KindFilter, s: StatusFilter) => {
    let n = 0;
    for (const [key, v] of Object.entries(counts)) {
      const [ck, cs] = key.split('.');
      if ((k === 'all' || ck === k) && (s === 'all' || cs === s)) n += v;
    }
    return n;
  };
  const pending = count('all', 'pending_review');

  // A new filter or search starts a new selection: the first result, once it has loaded.
  const filterKey = `${status}|${kind}|${q}`;
  const lastFilter = useRef(filterKey);
  useEffect(() => {
    if (lastFilter.current !== filterKey) {
      lastFilter.current = filterKey;
      setSel(null);
    }
  }, [filterKey]);
  useEffect(() => {
    if (pane === 'detail' && !sel && !loading && items.length) setSel(items[0].id);
  }, [items, sel, pane, loading]);

  const refresh = () => setVersion((v) => v + 1);
  const select = (id: string) => {
    setPane('detail');
    setSel(id);
    detailRef.current?.scrollTo({ top: 0 });
    if (window.matchMedia('(max-width: 1000px)').matches) detailRef.current?.scrollIntoView({ block: 'start' });
  };

  const importFile = async (file: File) => {
    const text = await file.text();
    await run(
      'import',
      async () => {
        const r = await api<{ imported: number; skipped: number }>('/api/memories/import', { method: 'POST', rawBody: text, contentType: 'application/json' });
        toast('success', `Imported ${plural(r.imported, 'memory', 'memories')}${r.skipped ? `, skipped ${r.skipped} (duplicates or invalid)` : ''}`);
        refresh();
      },
      (err) => toast('error', `Import failed: ${errorText(err)}. Choose a file made with Export.`),
    );
    if (fileRef.current) fileRef.current.value = '';
  };
  const reindex = () =>
    run(
      'reindex',
      async () => {
        const r = await post<{ indexed: number; error?: string }>('/api/memories/reindex');
        if (r.error) toast('error', `Reindexing stopped: ${r.error}`);
        else toast('success', r.indexed ? `Embeddings reindexed for ${plural(r.indexed, 'memory', 'memories')}` : 'Embeddings reindexed. Every memory was already up to date.');
        refresh();
      },
      (err) => toast('error', errorText(err)),
    );

  return (
    <>
      <Section
        title="Memory"
        description="Everything COGNITION remembers about you and your work, where it came from, and how much it is trusted."
        actions={
          <>
            <button className="btn btn--small" aria-pressed={pane === 'create'} onClick={() => setPane('create')}>
              New memory
            </button>
            <button className="btn btn--small" disabled={busy === 'import'} onClick={() => fileRef.current?.click()}>
              {busy === 'import' ? 'Importing…' : 'Import'}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="visually-hidden"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importFile(f);
              }}
            />
            <a className="btn btn--small" href={withKey('/api/memories/export')} download>
              Export
            </a>
            <button className="btn btn--small" disabled={busy === 'reindex'} onClick={() => void reindex()}>
              {busy === 'reindex' ? 'Reindexing…' : 'Reindex embeddings'}
            </button>
          </>
        }
      >
        <Explain
          what="Stores semantic memories (facts) and episodic memories (experiences) with their origin, source, evidence and reliability. Search combines keyword matching with embedding similarity when an embedding model is available. New facts from conversations, and anything that conflicts or reads like an instruction, wait for your review."
          limits="Reliability is a recorded estimate, not a verified truth. Without an embedding model, search falls back to keywords and misses paraphrases. Deleting is permanent; export first if you might want a memory back."
        />
        {pending > 0 && status !== 'pending_review' && (
          <Notice tone="ion" title={`${plural(pending, 'memory', 'memories')} waiting for review`}>
            <button type="button" className="link-btn" onClick={() => {
                setQuery('');
                setStatus('pending_review');
              }}>
              Show memories pending review
            </button>
          </Notice>
        )}
        <div className="arch-split">
          <div>
            <div className="filters">
              <label htmlFor="mem-q" className="visually-hidden">
                Search memories
              </label>
              <input id="mem-q" type="search" className="input" value={query} placeholder="Search memories" onChange={(e) => setQuery(e.target.value)} />
              <div className="filters__row">
                <div className="seg" role="group" aria-label="Kind">
                  {KINDS.map((k) => (
                    <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>
                      {k.label}
                      {!q && <span className="num">{count(k.id, status)}</span>}
                    </button>
                  ))}
                </div>
              </div>
              <div className="filters__row">
                <label htmlFor="mem-status" className="readout">
                  Status
                </label>
                <select id="mem-status" className="select select--inline" value={status} disabled={!!q} onChange={(e) => setStatus(e.target.value as StatusFilter)} aria-describedby={q ? 'mem-status-note' : undefined}>
                  {STATUSES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} ({count(kind, s.id)})
                    </option>
                  ))}
                </select>
              </div>
              {q && search.data && (
                <div className="counts" aria-live="polite">
                  <span className={`chip ${search.data.mode === 'hybrid' ? 'chip--ion' : ''}`}>{MODE_LABEL[search.data.mode]}</span>
                  <span className="readout">{plural(items.length, 'result')}</span>
                  <span className="readout">{search.data.ms} ms</span>
                  <span id="mem-status-note" className="readout">
                    Searches active and pending memories
                  </span>
                </div>
              )}
              {q && search.data?.degraded && <Notice tone="caution">{search.data.degraded}</Notice>}
            </div>
            {error && <ErrorNote error={error} onRetry={() => refresh()} />}
            {!loading && !error && items.length === 0 && (
              <Empty>
                {q
                  ? 'Nothing matches that search. Try other words, or check the spelling.'
                  : count('all', 'all') === 0
                    ? 'No memories yet. Add one with New memory, import an export, or tell COGNITION “remember that …” in a conversation.'
                    : 'No memories with this kind and status.'}
              </Empty>
            )}
            <ul className="arch-list" aria-label="Memories">
              {items.map((m) => (
                <li key={m.id}>
                  <button type="button" className="arch-row" aria-current={pane === 'detail' && sel === m.id ? 'true' : undefined} onClick={() => select(m.id)}>
                    <span className="arch-row__title">{m.title}</span>
                    <span className="arch-row__meta">
                      <span className="readout">{cap(m.kind)}</span>
                      {'lexical' in m ? (
                        <>
                          <span className="readout">Keyword {m.lexical == null ? '—' : num(m.lexical, 2)}</span>
                          <span className="readout">Meaning {m.semantic == null ? '—' : num(m.semantic, 2)}</span>
                        </>
                      ) : (
                        <span className="readout">{relative(m.updatedAt)}</span>
                      )}
                      {m.flags.includes('instruction-like') && <span className="readout arch-row__mark">Instruction-like</span>}
                    </span>
                    <span className="arch-row__side">
                      {m.sensitivity === 'sensitive' && <span className="chip">Sensitive</span>}
                      {m.status !== 'active' && <StatusChip status={m.status} />}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!q && list.data && list.data.total > list.data.items.length && <p className="readout arch-more">Showing the {list.data.items.length} most recently updated of {list.data.total}. Search to find older memories.</p>}
          </div>
          <div className="arch-split__detail" ref={detailRef} tabIndex={0} role="region" aria-label="Memory detail">
            {pane === 'create' ? (
              <CreateMemory
                onCancel={() => setPane('detail')}
                onCreated={(id) => {
                  refresh();
                  select(id);
                }}
              />
            ) : sel ? (
              <MemoryDetail
                id={sel}
                version={version}
                onChanged={refresh}
                onSelect={select}
                onDeleted={() => {
                  setSel(null);
                  refresh();
                }}
              />
            ) : (
              <Empty>Select a memory to see its content, provenance and evidence.</Empty>
            )}
          </div>
        </div>
      </Section>
      <Conflicts version={version} onChanged={refresh} onSelect={select} />
      <RetrievalTest onSelect={select} />
    </>
  );
}
