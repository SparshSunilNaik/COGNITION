import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { DepthRequest } from '@cognition/contracts';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { DEPTH_LABELS, modKey } from '../lib/format';
import { startRecording, type Recording } from '../lib/voice';
import { IconAttach, IconChevron, IconClose, IconMic, IconSend, IconStop } from './Icons';
import { ModelPicker } from './ModelPicker';

const TEXT_EXT = /\.(md|txt|json|csv|ts|tsx|js|jsx|py|rs|go|java|c|cpp|h|swift|rb|sh|yaml|yml|toml|html|css|sql|xml|log)$/i;
const MAX_ATTACH = 200_000;

interface Attachment {
  name: string;
  mime: string;
  size: number;
  text: string;
}

const DEPTHS: { value: DepthRequest; hint: string }[] = [
  { value: 'auto', hint: 'COGNITION decides how much thinking a message needs' },
  { value: 'direct', hint: 'Answer straight away — no memory or tools' },
  { value: 'recall', hint: 'Search memory before answering' },
  { value: 'deliberate', hint: 'Plan and use tools before answering' },
];

export function Composer({ variant = 'docked', autoFocus = false }: { variant?: 'hero' | 'docked' | 'immersion'; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [depthOpen, setDepthOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const depthBtn = useRef<HTMLButtonElement>(null);

  const send = useStore((s) => s.send);
  const cancel = useStore((s) => s.cancel);
  const depth = useStore((s) => s.depth);
  const setDepth = useStore((s) => s.setDepth);
  const selection = useStore((s) => s.selection);
  const providers = useStore((s) => s.providers);
  const modelsLoaded = useStore((s) => s.modelsLoaded);
  const activeId = useStore((s) => s.activeId);
  const live = useStore((s) => s.live);
  const principal = useStore((s) => s.session?.principal);

  const running = useMemo(() => Object.values(live).find((l) => l.conversationId === activeId && (l.status === 'running' || l.status === 'awaiting_approval')), [live, activeId]);
  const providerOk = selection ? providers.find((p) => p.id === selection.provider)?.ok : false;
  const noModel = modelsLoaded && (!selection || !providerOk);

  useEffect(() => {
    if (autoFocus) ta.current?.focus();
  }, [autoFocus]);

  // Auto-grow up to 40% of the viewport.
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);

  // Global shortcuts: "/" focuses the composer; Escape stops a running response.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.closest('input, textarea, select, [contenteditable="true"]') || e.target.closest('[role="dialog"]'));
      if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        ta.current?.focus();
      }
      if (e.key === 'Escape' && running && !document.querySelector('[role="dialog"]')) {
        e.preventDefault();
        void cancel(running.cycleId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, cancel]);

  const addFiles = useCallback(async (files: FileList | File[]) => {
    const next: Attachment[] = [];
    for (const f of Array.from(files).slice(0, 5)) {
      if (!(f.type.startsWith('text/') || /json|xml|yaml|javascript|typescript|csv/.test(f.type) || TEXT_EXT.test(f.name))) {
        setNotice(`“${f.name}” isn’t a text file. The current model can read text attachments only.`);
        continue;
      }
      if (f.size > MAX_ATTACH) {
        setNotice(`“${f.name}” is larger than 200 KB.`);
        continue;
      }
      next.push({ name: f.name, mime: f.type || 'text/plain', size: f.size, text: await f.text() });
    }
    setAttachments((a) => [...a, ...next].slice(0, 5));
  }, []);

  const submit = async () => {
    const content = text.trim();
    if (running && content) {
      setNotice('COGNITION is still responding. Press Esc to stop it, or wait — your message stays here.');
      return;
    }
    if (!content || sending || running || noModel) return;
    setSending(true);
    setNotice(null);
    const ok = await send(content, attachments);
    setSending(false);
    if (ok) {
      setText('');
      setAttachments([]);
    }
    ta.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      void submit();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files.length) {
      e.preventDefault();
      void addFiles(e.clipboardData.files);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
  };

  const beginTalk = async () => {
    setNotice(null);
    try {
      const status = await api<{ stt: { available: boolean; reason?: string } }>('/api/voice/status');
      if (!status.stt.available) {
        setNotice('Voice input needs a local speech-to-text server. Set one up in Architect → Settings → Voice. Audio never leaves this computer.');
        return;
      }
      setRecording(await startRecording());
    } catch (err) {
      setNotice(err instanceof DOMException ? 'Microphone permission was not granted.' : (err as Error).message);
    }
  };
  const endTalk = async () => {
    if (!recording) return;
    const r = recording;
    setRecording(null);
    setTranscribing(true);
    try {
      const wav = await r.stop();
      const res = await api<{ text: string }>('/api/voice/transcribe', { method: 'POST', rawBody: wav, contentType: 'audio/wav' });
      if (res.text) setText((t) => (t ? `${t} ${res.text}` : res.text));
      ta.current?.focus();
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setTranscribing(false);
    }
  };

  const placeholder = noModel
    ? 'Connect a model to start'
    : variant === 'immersion'
      ? 'Speak or type…'
      : principal === 'guest'
        ? 'Ask anything — this guest session is private and temporary'
        : 'Ask, plan, or tell COGNITION something to remember';

  const state = running ? 'active' : 'idle';
  return (
    <div className={`composer composer--${variant}`} data-state={state} data-dragging={dragging || undefined} onDragOver={(e) => (e.preventDefault(), setDragging(true))} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      <div className="composer__frame chamfer-layers">
        <span className="composer__signal" aria-hidden="true" />
        {attachments.length > 0 && (
          <ul className="composer__files" aria-label="Attachments">
            {attachments.map((a, i) => (
              <li key={`${a.name}${i}`} className="chip">
                <span>{a.name}</span>
                <button aria-label={`Remove ${a.name}`} onClick={() => setAttachments((x) => x.filter((_, j) => j !== i))}>
                  <IconClose width={12} height={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="visually-hidden" htmlFor={`composer-${variant}`}>
          Message COGNITION
        </label>
        <textarea
          id={`composer-${variant}`}
          ref={ta}
          className="composer__input"
          rows={1}
          value={text}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          maxLength={32000}
          aria-describedby={notice ? `composer-notice-${variant}` : undefined}
          disabled={noModel && false}
        />
        <div className="composer__bar">
          <div className="composer__left">
            <button className="icon-btn" aria-label="Attach text files" title="Attach text files" onClick={() => fileRef.current?.click()}>
              <IconAttach />
            </button>
            <input ref={fileRef} type="file" multiple hidden accept=".md,.txt,.json,.csv,.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.c,.cpp,.h,.swift,.rb,.sh,.yaml,.yml,.toml,.html,.css,.sql,.xml,.log,text/*" onChange={(e) => e.target.files && void addFiles(e.target.files)} />
            <div className="depth">
              <button ref={depthBtn} className="depth__btn" aria-haspopup="listbox" aria-expanded={depthOpen} onClick={() => setDepthOpen(!depthOpen)} title="How much thinking to apply">
                <span className="readout">Depth</span>
                <span>{DEPTH_LABELS[depth]}</span>
                <IconChevron width={14} height={14} />
              </button>
              {depthOpen && (
                <ul
                  className="menu depth__menu"
                  role="listbox"
                  aria-label="Thinking depth"
                  tabIndex={-1}
                  ref={(el) => el?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setDepthOpen(false);
                      depthBtn.current?.focus();
                    }
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
                      const i = items.indexOf(document.activeElement as HTMLElement);
                      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
                    }
                  }}
                  onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDepthOpen(false)}
                >
                  {DEPTHS.map((d) => (
                    <li
                      key={d.value}
                      role="option"
                      tabIndex={-1}
                      aria-selected={depth === d.value}
                      className="menu__item"
                      onClick={() => {
                        setDepth(d.value);
                        setDepthOpen(false);
                        depthBtn.current?.focus();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setDepth(d.value);
                          setDepthOpen(false);
                          depthBtn.current?.focus();
                        }
                      }}
                    >
                      <span className="menu__title">{DEPTH_LABELS[d.value]}</span>
                      <span className="menu__hint">{d.hint}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="composer__right">
            <ModelPicker />
            <button
              className="icon-btn composer__mic"
              aria-label={recording ? 'Release to stop recording' : transcribing ? 'Transcribing' : 'Hold to talk'}
              aria-pressed={!!recording}
              data-recording={recording ? true : undefined}
              disabled={transcribing}
              onPointerDown={(e) => {
                e.preventDefault();
                void beginTalk();
              }}
              onPointerUp={() => void endTalk()}
              onPointerLeave={() => recording && void endTalk()}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !recording && !e.repeat) {
                  e.preventDefault();
                  void beginTalk();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === ' ' || e.key === 'Enter') void endTalk();
              }}
            >
              <IconMic />
            </button>
            {running ? (
              <button className="composer__send composer__send--stop" onClick={() => void cancel(running.cycleId)} aria-label="Stop response (Escape)" title="Stop (Esc)">
                <IconStop />
              </button>
            ) : (
              <button className="composer__send" onClick={() => void submit()} disabled={!text.trim() || sending || noModel} aria-label="Send message (Enter)" title="Send (↵)">
                <IconSend />
              </button>
            )}
          </div>
        </div>
      </div>
      {notice && (
        <p id={`composer-notice-${variant}`} className="composer__notice" role="status">
          {notice}
        </p>
      )}
      {variant === 'docked' && (
        <p className="composer__hint readout" aria-hidden="true">
          <kbd>↵</kbd> send <kbd>⇧</kbd>
          <kbd>↵</kbd> new line <kbd>Esc</kbd> stop <kbd>{modKey}</kbd>
          <kbd>K</kbd> conversations
        </p>
      )}
    </div>
  );
}
