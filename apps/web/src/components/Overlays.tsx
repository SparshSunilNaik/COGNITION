import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { api, post, setCsrf } from '../lib/api';
import { modKey, relative } from '../lib/format';
import { Dialog } from './Dialog';
import { IconSearch, IconTrash } from './Icons';

interface Command {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

/** ⌘K — conversations and commands in one keyboard-first palette, dropped from the top. */
export function HistoryPalette() {
  const open = useStore((s) => s.overlay === 'history');
  const setOverlay = useStore((s) => s.setOverlay);
  const conversations = useStore((s) => s.conversations);
  const loadConversations = useStore((s) => s.loadConversations);
  const deleteConversation = useStore((s) => s.deleteConversation);
  const activeId = useStore((s) => s.activeId);
  const principal = useStore((s) => s.session?.principal);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      setConfirm(null);
      void loadConversations();
    }
  }, [open, loadConversations]);

  const close = () => setOverlay(null);
  const go = (hash: string) => {
    // Re-route even when the hash is unchanged (assigning the same hash fires no hashchange).
    if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
    else location.hash = hash;
    close();
  };
  const commands: Command[] = useMemo(
    () => [
      { id: 'new', label: 'New conversation', hint: `${modKey} ⇧ O`, run: () => go('#/') },
      { id: 'immersion', label: 'Enter Immersion', hint: `${modKey} ⇧ F`, run: () => go(activeId ? `#/immersion/${activeId}` : '#/immersion') },
      ...(principal === 'owner' ? [{ id: 'architect', label: 'Open Architect', hint: `${modKey} ⇧ E`, run: () => go('#/architect') }] : []),
      ...(principal === 'owner' ? [{ id: 'memory', label: 'Open memory explorer', run: () => go('#/architect/memory') }] : []),
      ...(principal === 'owner' ? [{ id: 'lab', label: 'Open laboratory', run: () => go('#/architect/lab') }] : []),
      ...(principal === 'owner'
        ? [{ id: 'guest', label: 'Start a guest session', run: () => setOverlay('guest-enter') }]
        : [{ id: 'guest-exit', label: 'Leave guest session', run: () => setOverlay('guest-exit') }]),
      { id: 'shortcuts', label: 'Keyboard shortcuts', hint: '?', run: () => setOverlay('shortcuts') },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeId, principal],
  );
  // Results are a pure function of the query, so key handlers can recompute them from the live input
  // value and never act on a stale render (fast typists press Enter before React re-renders).
  const compute = (query: string) => {
    const needle = query.trim().toLowerCase();
    const convs = conversations.filter((c) => !needle || c.title.toLowerCase().includes(needle) || c.preview.toLowerCase().includes(needle));
    const cmds = commands.filter((c) => !needle || c.label.toLowerCase().includes(needle));
    const items: { kind: 'cmd' | 'conv'; id: string; run: () => void }[] = [...cmds.map((c) => ({ kind: 'cmd' as const, id: c.id, run: c.run })), ...convs.map((c) => ({ kind: 'conv' as const, id: c.id, run: () => go(`#/c/${c.id}`) }))];
    return { convs, cmds, items };
  };
  const { convs, cmds, items } = compute(q);
  const clamped = Math.min(sel, Math.max(0, items.length - 1));
  const selectedConv = items[clamped]?.kind === 'conv' ? conversations.find((c) => c.id === items[clamped].id) : undefined;

  return (
    <Dialog open={open} onClose={close} title="Conversations and commands" placement="top" width={640} hideTitle>
      <div className="palette">
        <div className="palette__search">
          <IconSearch />
          <input
            className="palette__input"
            data-autofocus
            placeholder="Search conversations or type a command"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[clamped] ? `pal-${items[clamped].id}` : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSel((s) => Math.min(items.length - 1, s + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const live = compute(e.currentTarget.value).items;
                const target = e.currentTarget.value === q ? live[clamped] : live[0];
                if (selectedConv && confirm === selectedConv.id) void deleteConversation(selectedConv.id).then(() => setConfirm(null));
                else target?.run();
              } else if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey) && selectedConv) {
                e.preventDefault();
                setConfirm(selectedConv.id);
              }
            }}
          />
        </div>
        <ul id="palette-list" className="palette__list" role="listbox" aria-label="Results">
          {cmds.length > 0 && (
            <li className="palette__section readout" role="presentation">
              Commands
            </li>
          )}
          {cmds.map((c) => {
            const idx = items.findIndex((i) => i.id === c.id);
            return (
              <li key={c.id} id={`pal-${c.id}`} role="option" aria-selected={idx === clamped} className="palette__item" onMouseEnter={() => setSel(idx)} onClick={c.run}>
                <span>{c.label}</span>
                {c.hint && <span className="readout">{c.hint}</span>}
              </li>
            );
          })}
          <li className="palette__section readout" role="presentation">
            {principal === 'guest' ? 'This guest session' : 'Conversations'}
          </li>
          {convs.length === 0 && (
            <li className="palette__empty" role="presentation">
              {conversations.length === 0 ? 'No conversations yet. Whatever you ask first starts one.' : 'Nothing matches that search.'}
            </li>
          )}
          {convs.map((c) => {
            const idx = items.findIndex((i) => i.id === c.id);
            return (
              <li
                key={c.id}
                id={`pal-${c.id}`}
                role="option"
                aria-selected={idx === clamped}
                aria-current={c.id === activeId ? 'true' : undefined}
                className="palette__item palette__item--conv"
                onMouseEnter={() => setSel(idx)}
                onClick={() => go(`#/c/${c.id}`)}
              >
                <span className="palette__conv">
                  <span className="palette__title">{c.title}</span>
                  <span className="palette__preview">{c.preview || 'Empty'}</span>
                </span>
                <span className="readout palette__time">{relative(c.updatedAt)}</span>
              </li>
            );
          })}
        </ul>
        <footer className="palette__foot readout">
          {selectedConv && confirm === selectedConv.id ? (
            <span className="palette__confirm" role="group" aria-label="Confirm deletion">
              <span>Delete “{selectedConv.title}”? This can’t be undone.</span>
              <button className="btn btn--danger btn--small" onClick={() => void deleteConversation(selectedConv.id).then(() => setConfirm(null))}>
                Delete conversation
              </button>
              <button className="btn btn--quiet btn--small" onClick={() => setConfirm(null)}>
                Keep
              </button>
            </span>
          ) : (
            <>
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> move
              </span>
              <span>
                <kbd>↵</kbd> open
              </span>
              <span>
                <kbd>Esc</kbd> close
              </span>
              {selectedConv && (
                <button className="palette__delete-btn" onClick={() => setConfirm(selectedConv.id)}>
                  <IconTrash width={14} height={14} /> Delete selected <kbd>{modKey}</kbd>
                  <kbd>⌫</kbd>
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </Dialog>
  );
}

export function ShortcutsDialog() {
  const open = useStore((s) => s.overlay === 'shortcuts');
  const setOverlay = useStore((s) => s.setOverlay);
  const rows: [string, string][] = [
    [`${modKey} K`, 'Conversations and commands'],
    [`${modKey} ⇧ O`, 'New conversation'],
    [`${modKey} ⇧ F`, 'Enter or leave Immersion'],
    [`${modKey} ⇧ E`, 'Architect'],
    ['/', 'Focus the message box'],
    ['↵', 'Send'],
    ['⇧ ↵', 'New line'],
    ['Esc', 'Stop the response, or close a panel'],
    ['?', 'This list'],
  ];
  return (
    <Dialog open={open} onClose={() => setOverlay(null)} title="Keyboard shortcuts" width={460}>
      <dl className="shortcuts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>
              {k.split(' ').map((p) => (
                <kbd key={p}>{p}</kbd>
              ))}
            </dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

export function GuestEnterDialog() {
  const open = useStore((s) => s.overlay === 'guest-enter');
  const setOverlay = useStore((s) => s.setOverlay);
  const session = useStore((s) => s.session);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsPass = !session?.passphraseSet;
  const submit = async () => {
    setError(null);
    if (needsPass) {
      if (pass.length < 8) return setError('Use at least 8 characters.');
      if (pass !== pass2) return setError('The two passphrases don’t match.');
    }
    setBusy(true);
    try {
      const r = await post<{ csrf: string }>('/api/guest/enter', needsPass ? { passphrase: pass } : {});
      setCsrf(r.csrf);
      // One navigation only: rewrite the URL without navigating, then reload.
      history.replaceState(null, '', '/#/');
      location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={() => setOverlay(null)}
      title="Start a guest session"
      description="Guests get a fresh, private workspace. They can’t see your conversations, memories, files or settings, and everything they do is erased when they leave."
      width={480}
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {needsPass && (
          <>
            <div className="field">
              <label htmlFor="gp1">Your unlock passphrase</label>
              <input id="gp1" className="input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-invalid={!!error} data-autofocus />
              <span className="field-hint">You’ll need it to return to your workspace. Guests can’t get back without it.</span>
            </div>
            <div className="field">
              <label htmlFor="gp2">Repeat passphrase</label>
              <input id="gp2" className="input" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
            </div>
          </>
        )}
        {!needsPass && <p className="dialog__desc">You’ll need your unlock passphrase to come back.</p>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="btn btn--quiet" onClick={() => setOverlay(null)}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? 'Starting…' : 'Start guest session'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function GuestExitDialog() {
  const open = useStore((s) => s.overlay === 'guest-exit');
  const setOverlay = useStore((s) => s.setOverlay);
  const [pass, setPass] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ csrf: string }>('/api/guest/exit', { passphrase: pass });
      setCsrf(r.csrf);
      // One navigation only: rewrite the URL without navigating, then reload.
      history.replaceState(null, '', '/#/');
      location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const clear = async () => {
    setBusy(true);
    try {
      const r = await api<{ csrf: string }>('/api/guest/clear', { method: 'POST', body: {} });
      setCsrf(r.csrf);
      // One navigation only: rewrite the URL without navigating, then reload.
      history.replaceState(null, '', '/#/');
      location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={() => setOverlay(null)} title="Guest session" description="Clear this session to start fresh, or enter the owner’s passphrase to end guest mode. Ending or clearing erases everything said here." width={480}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field">
          <label htmlFor="gx">Owner passphrase</label>
          <input id="gx" className="input" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-invalid={!!error} data-autofocus />
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="btn btn--quiet" onClick={() => void clear()} disabled={busy}>
            Clear and start over
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy || !pass}>
            End guest session
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast--${t.kind}`}>
          <span>{t.text}</span>
          <button className="toast__close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
