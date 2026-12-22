import { lazy, Suspense, useEffect, useRef } from 'react';
import { useStore } from '../lib/store';
import { onVoiceLevel } from '../lib/voice';
import { Composer } from '../components/Composer';
import { Wordmark } from '../components/Wordmark';
import { ApprovalCard, traceStatus } from '../components/Thread';
import { PHASES } from '../lib/store';

const Markdown = lazy(() => import('../components/Markdown'));

/** Plain-text excerpt for receding earlier turns: Markdown markers removed, code and math summarised. */
function excerpt(md: string, max = 280): string {
  const plain = md
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' [formula] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max).trimEnd()}…` : plain;
}

/**
 * Immersion — a full-screen presentation of the conversation. Only the latest exchange is in
 * focus; earlier turns recede. The signal line is driven only by real audio (microphone level
 * while talking, word boundaries while speaking) and by real token arrival while streaming.
 */
export function Immersion() {
  const messages = useStore((s) => s.messages);
  const live = useStore((s) => s.live);
  const signal = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);

  const lastUserIdx = messages.map((m) => m.role).lastIndexOf('user');
  const current = lastUserIdx >= 0 ? messages.slice(lastUserIdx) : [];
  const earlier = lastUserIdx > 0 ? messages.slice(Math.max(0, lastUserIdx - 4), lastUserIdx) : [];
  const assistant = current.find((m) => m.role === 'assistant');
  const l = assistant ? Object.values(live).find((x) => x.messageId === assistant.id) : undefined;
  const running = !!l && (l.status === 'running' || l.status === 'awaiting_approval');

  useEffect(() => {
    let level = 0;
    let raf = 0;
    const tick = () => {
      level *= 0.9;
      signal.current?.style.setProperty('--level', level.toFixed(3));
      raf = level > 0.01 ? requestAnimationFrame(tick) : 0;
    };
    const off = onVoiceLevel((v) => {
      level = Math.max(level, v);
      if (!raf) raf = requestAnimationFrame(tick);
    });
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }, []);

  // Streaming text produces a pulse per arriving chunk (a real event).
  const len = assistant?.content.length ?? 0;
  useEffect(() => {
    if (!running || !signal.current) return;
    signal.current.style.setProperty('--level', '0.45');
    const t = setTimeout(() => signal.current?.style.setProperty('--level', '0'), 160);
    return () => clearTimeout(t);
  }, [len, running]);

  useEffect(() => {
    stage.current?.scrollTo({ top: stage.current.scrollHeight, behavior: 'smooth' });
  }, [len, messages.length]);

  return (
    <div className="immersion">
      <div className="immersion__mark">
        <Wordmark size="compact" />
        <span className="readout">
          Immersion — <kbd>Esc</kbd> to leave
        </span>
      </div>
      <div className="immersion__stage" ref={stage}>
        {messages.length === 0 && <p className="immersion__empty">Say something. COGNITION is listening only when you hold the microphone.</p>}
        {earlier.map((m) => (
          <p key={m.id} className={`immersion__earlier immersion__earlier--${m.role}`}>
            {excerpt(m.content)}
          </p>
        ))}
        {current.map((m) =>
          m.role === 'user' ? (
            <p key={m.id} className="immersion__query">
              {m.content}
            </p>
          ) : (
            <div key={m.id} className="immersion__answer" aria-live="polite" aria-busy={running}>
              {running && (
                <ol className="immersion__phases" aria-label="Cognitive cycle">
                  {PHASES.map((p) => (
                    <li key={p.key} data-state={l!.phases[p.key]}>
                      {p.label}
                    </li>
                  ))}
                </ol>
              )}
              {l?.approval && <ApprovalCard live={l} />}
              {m.content ? (
                <Suspense fallback={<div className="md">{m.content}</div>}>
                  <Markdown text={m.content} />
                </Suspense>
              ) : running ? (
                <p className="immersion__wait readout" aria-live="polite">{l ? traceStatus(l) : ''}</p>
              ) : null}
              {m.meta.error && <p className="turn__error">{m.meta.error.message}</p>}
            </div>
          ),
        )}
      </div>
      <div className="immersion__signal" ref={signal} aria-hidden="true" />
      <div className="immersion__dock">
        <Composer variant="immersion" autoFocus />
      </div>
    </div>
  );
}
