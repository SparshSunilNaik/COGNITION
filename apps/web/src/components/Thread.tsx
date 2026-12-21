import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react';
import type { MessageDTO } from '@cognition/contracts';
import { PHASES, useStore, type LiveCycle } from '../lib/store';
import { clock, DEPTH_LABELS, plural, seconds, toolLabel } from '../lib/format';
import { speak, stopSpeaking } from '../lib/voice';
import { IconCheck, IconChevron, IconCopy, IconSpeaker, IconStop } from './Icons';

const Markdown = lazy(() => import('./Markdown'));

function Plain({ text }: { text: string }) {
  return <div className="md md--plain">{text}</div>;
}

/** Plain-language description of what the cycle is doing right now, derived only from real events. */
export function traceStatus(live: LiveCycle): string {
  let status = '';
  const activeTool = live.tools.find((t) => t.ok === undefined);
  if (live.status === 'awaiting_approval') status = 'Waiting for your approval';
  else if (activeTool) status = `Running ${toolLabel(activeTool.tool)}`;
  else if (live.modelPurpose === 'plan') status = live.reasoningTokens ? `Planning — reasoning, ${live.reasoningTokens} tokens` : 'Planning';
  else if (live.modelPurpose === 'retry') status = 'Correcting a verified error';
  else if (live.modelPurpose === 'respond') status = live.reasoningTokens ? `Reasoning — ${live.reasoningTokens} tokens` : 'Composing';
  else if (live.phases.memory === 'active') status = 'Searching memory';
  else if (live.phases.act === 'active') status = 'Acting on the plan';
  else status = 'Preparing';
  return status;
}

/** Live cognitive trace — every state change corresponds to a real kernel event. */
function Trace({ live }: { live: LiveCycle }) {
  const running = live.status === 'running' || live.status === 'awaiting_approval';
  const status = traceStatus(live);
  return (
    <div className="trace" data-running={running || undefined}>
      <ol className="trace__phases" aria-label="Cognitive cycle">
        {PHASES.map((p) => (
          <li key={p.key} className="trace__phase" data-state={live.phases[p.key]}>
            <span className="trace__tick" aria-hidden="true" />
            <span className="trace__label">{p.label}</span>
            <span className="visually-hidden">: {live.phases[p.key]}</span>
          </li>
        ))}
      </ol>
      {running && status && (
        <p className="trace__status readout" aria-live="polite">
          <span className="trace__pulse" aria-hidden="true" data-reasoning={live.reasoningTokens > 0 || undefined} />
          {status}
        </p>
      )}
    </div>
  );
}

export function ApprovalCard({ live }: { live: LiveCycle }) {
  const a = live.approval!;
  const decide = useStore((s) => s.decideApproval);
  const approveRef = useRef<HTMLButtonElement>(null);
  const [left, setLeft] = useState(() => Math.max(0, a.expiresAt - Date.now()));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    approveRef.current?.focus();
    const t = setInterval(() => setLeft(Math.max(0, a.expiresAt - Date.now())), 1000);
    return () => clearInterval(t);
  }, [a.expiresAt]);
  const mm = Math.floor(left / 60000);
  const ss = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
  const act = async (d: 'approve' | 'deny') => {
    setBusy(true);
    await decide(live.cycleId, a.id, d);
    setBusy(false);
  };
  return (
    <section className="approval chamfer-edge" role="alertdialog" aria-labelledby={`apr-${a.id}`} aria-describedby={`aprd-${a.id}`}>
      <div className="approval__head">
        <h3 id={`apr-${a.id}`}>COGNITION wants to use {a.title}</h3>
        <span className="readout num">Expires in {mm}:{ss}</span>
      </div>
      <p id={`aprd-${a.id}`} className="approval__reason">
        {a.reason}
      </p>
      <dl className="approval__args">
        {Object.entries(a.args).map(([k, v]) => (
          <div key={k}>
            <dt className="readout">{k}</dt>
            <dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
          </div>
        ))}
      </dl>
      <div className="approval__actions">
        <button ref={approveRef} className="btn btn--primary" disabled={busy} onClick={() => act('approve')}>
          Approve
        </button>
        <button className="btn" disabled={busy} onClick={() => act('deny')}>
          Decline
        </button>
        <span className="readout">Nothing happens unless you approve.</span>
      </div>
    </section>
  );
}

function Activity({ message, live }: { message: MessageDTO; live?: LiveCycle }) {
  const [open, setOpen] = useState(false);
  const tools = live?.tools.length ? live.tools.map((t) => ({ tool: t.tool, ok: t.ok ?? false, summary: t.summary ?? 'running…' })) : (message.meta.tools ?? []);
  const mems = message.meta.memoryRefs ?? [];
  const evaln = message.meta.evaluation;
  if (!tools.length && !mems.length && !evaln) return null;
  return (
    <div className="activity">
      <button className="activity__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <IconChevron className="activity__chev" />
        {tools.length > 0 && <span className="chip chip--solar">{plural(tools.length, 'action')}</span>}
        {mems.length > 0 && <span className="chip chip--ion">{plural(mems.length, 'memory', 'memories')}</span>}
        {evaln && (
          <span className={`chip ${evaln.verdict === 'pass' ? 'chip--verified' : evaln.verdict === 'warn' ? 'chip--caution' : 'chip--fault'}`}>
            {evaln.verdict === 'pass' ? 'Verified' : evaln.verdict === 'warn' ? 'Verified with notes' : 'Failed verification'}
          </span>
        )}
      </button>
      {open && (
        <div className="activity__body">
          {tools.map((t, i) => (
            <div key={i} className="activity__row">
              <span className={`activity__mark ${t.ok ? 'is-ok' : 'is-bad'}`} aria-hidden="true" />
              <span className="activity__name">{toolLabel(t.tool)}</span>
              <span className="activity__detail">{t.summary}</span>
            </div>
          ))}
          {mems.map((m) => (
            <div key={m.id} className="activity__row activity__row--ion">
              <span className="activity__mark is-mem" aria-hidden="true" />
              <span className="activity__name">{m.kind === 'episodic' ? 'Experience' : 'Memory'}</span>
              <span className="activity__detail">{m.title}</span>
            </div>
          ))}
          {evaln?.notes.map((n, i) => (
            <div key={`e${i}`} className="activity__row">
              <span className="activity__mark is-note" aria-hidden="true" />
              <span className="activity__name">Check</span>
              <span className="activity__detail">{n}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Gutter({ message, live }: { message: MessageDTO; live?: LiveCycle }) {
  if (message.role === 'user') {
    return (
      <div className="gutter" aria-hidden="true">
        <span className="readout num">{clock(message.createdAt)}</span>
      </div>
    );
  }
  const depth = live?.depth ?? message.meta.depth;
  const usage = live?.usage ?? message.meta.usage;
  const memCount = live ? live.memoryHits.filter((h) => h.selected).length : (message.meta.memoryRefs?.length ?? 0);
  const toolCount = live ? live.tools.length : (message.meta.tools?.length ?? 0);
  return (
    <div className="gutter" aria-hidden="true">
      <span className="readout num">{clock(message.createdAt)}</span>
      {depth && <span className="readout">{DEPTH_LABELS[depth]}</span>}
      {memCount > 0 && <span className="readout gutter--ion">{plural(memCount, 'memory', 'memories')}</span>}
      {toolCount > 0 && <span className="readout gutter--solar">{plural(toolCount, 'action')}</span>}
      {usage && <span className="readout num">{seconds(usage.totalMs)}</span>}
      {message.meta.model && <span className="readout gutter__model">{message.meta.model}</span>}
    </div>
  );
}

function Actions({ message }: { message: MessageDTO }) {
  const [copied, setCopied] = useState(false);
  const speaking = useStore((s) => s.speaking === message.id);
  if (!message.content) return null;
  return (
    <div className="msg-actions">
      <button
        className="icon-btn"
        aria-label={copied ? 'Copied' : 'Copy response'}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(message.content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            /* unavailable */
          }
        }}
      >
        {copied ? <IconCheck /> : <IconCopy />}
      </button>
      {'speechSynthesis' in window && (
        <button className="icon-btn" aria-label={speaking ? 'Stop reading aloud' : 'Read aloud'} aria-pressed={speaking} onClick={() => (speaking ? stopSpeaking() : speak(message.id, message.content))}>
          {speaking ? <IconStop /> : <IconSpeaker />}
        </button>
      )}
    </div>
  );
}

export const Turn = memo(function Turn({ message, live, streaming }: { message: MessageDTO; live?: LiveCycle; streaming: boolean }) {
  const isUser = message.role === 'user';
  const running = !!live && (live.status === 'running' || live.status === 'awaiting_approval');
  const error = message.meta.error ?? (live?.status === 'failed' ? live.error : undefined);
  return (
    <article className={`turn turn--${message.role}`} data-status={message.status} aria-busy={running || undefined}>
      <Gutter message={message} live={live} />
      <div className="turn__body">
        <h2 className="visually-hidden">{isUser ? 'You said' : 'COGNITION replied'}</h2>
        {isUser ? (
          <>
            <p className="turn__query">{message.content}</p>
            {message.meta.attachments?.length ? (
              <ul className="turn__attachments">
                {message.meta.attachments.map((a) => (
                  <li key={a.name} className="chip">
                    {a.name}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <>
            {live && running && <Trace live={live} />}
            {live?.approval && <ApprovalCard live={live} />}
            {message.content ? (
              <Suspense fallback={<Plain text={message.content} />}>{streaming && message.content.length > 6000 ? <Plain text={message.content} /> : <Markdown text={message.content} />}</Suspense>
            ) : null}
            {streaming && running && message.content && <span className="caret" aria-hidden="true" />}
            {message.status === 'cancelled' && <p className="turn__note readout">Stopped{message.content ? ' — partial response kept' : ''}.</p>}
            {message.status === 'interrupted' && <p className="turn__note readout">Interrupted when COGNITION restarted — partial response kept.</p>}
            {error && (
              <div className="turn__error" role="alert">
                <strong>That didn’t work.</strong> {error.message}
              </div>
            )}
            {!running && <Activity message={message} live={live} />}
            {!running && message.status !== 'streaming' && <Actions message={message} />}
          </>
        )}
      </div>
    </article>
  );
});

export function Thread() {
  const messages = useStore((s) => s.messages);
  const live = useStore((s) => s.live);
  const endRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const stick = useRef(true);
  const lastLen = useRef(0);

  useEffect(() => {
    const el = endRef.current?.closest('.stage') as HTMLElement | null;
    scroller.current = el;
    if (!el) return;
    const onScroll = () => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Follow the stream only while the reader is at the bottom; never yank them back up or down.
  const total = messages.reduce((n, m) => n + m.content.length, 0) + messages.length * 1000;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const grew = messages.length !== lastLen.current;
    lastLen.current = messages.length;
    if (stick.current || grew) el.scrollTo({ top: el.scrollHeight, behavior: grew ? 'smooth' : 'auto' });
  }, [total, messages.length]);

  const liveByMessage = new Map(Object.values(live).map((l) => [l.messageId, l]));
  return (
    <div className="thread" role="log" aria-label="Conversation" aria-live="off">
      {messages.map((m) => {
        const l = liveByMessage.get(m.id);
        return <Turn key={m.id} message={m} live={l} streaming={!!l && (l.status === 'running' || l.status === 'awaiting_approval')} />;
      })}
      <div ref={endRef} className="thread__end" />
    </div>
  );
}

export { stopSpeaking };
