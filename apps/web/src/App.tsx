import { lazy, Suspense, useEffect } from 'react';
import { useStore } from './lib/store';
import { ApiError, onUnauthorized, post, setKey } from './lib/api';
import { useState } from 'react';
import { TopRail } from './components/TopRail';
import { Interface } from './views/Interface';
import { Immersion } from './views/Immersion';
import { GuestEnterDialog, GuestExitDialog, HistoryPalette, ShortcutsDialog, Toasts } from './components/Overlays';
import { Wordmark } from './components/Wordmark';

const Architect = lazy(() => import('./views/Architect'));

function parseHash(hash: string): { mode: 'interface' | 'immersion' | 'architect'; id: string | null; tab: string | null } {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'c') return { mode: 'interface', id: parts[1] ?? null, tab: null };
  if (parts[0] === 'immersion') return { mode: 'immersion', id: parts[1] ?? null, tab: null };
  if (parts[0] === 'architect') return { mode: 'architect', id: null, tab: parts[1] ?? null };
  return { mode: 'interface', id: null, tab: null };
}

function Unlock() {
  const [pass, setPass] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ csrf: string }>('/api/auth/unlock', { passphrase: pass });
      setKey(r.csrf);
      location.replace('/#/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t unlock. Try again.');
      setBusy(false);
    }
  };
  return (
    <form
      className="form unlock"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="field">
        <label htmlFor="unlock-pass">Owner passphrase</label>
        <input id="unlock-pass" className="input" type="password" autoComplete="current-password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} aria-invalid={!!error} />
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="form__actions">
        <button type="submit" className="btn btn--primary" disabled={busy || !pass}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </div>
    </form>
  );
}

function Locked({ locked }: { locked: boolean }) {
  const params = new URLSearchParams(location.search);
  const expired = params.get('auth') === 'expired';
  const guestLocked = locked || params.get('auth') === 'locked';
  return (
    <main className="locked">
      <h1 className="locked__mark">
        <Wordmark size="display" />
      </h1>
      {guestLocked ? (
        <>
          <p className="locked__lead">A guest session is in progress.</p>
          <p className="locked__body">Enter the owner passphrase to return to your workspace. Unlocking ends the guest session and erases what was said in it.</p>
          <Unlock />
        </>
      ) : (
        <>
          <p className="locked__lead">{expired ? 'That sign-in link has expired or was already used.' : 'COGNITION is locked.'}</p>
          <p className="locked__body">
            Open it from the COGNITION app, or run <code>npm start</code> in the project folder (or <code>node apps/server/src/main.ts open</code> if it’s already running). Sign-in links are single-use and only work on this computer.
          </p>
        </>
      )}
    </main>
  );
}

export function App() {
  const session = useStore((s) => s.session);
  const sessionError = useStore((s) => s.sessionError);
  const mode = useStore((s) => s.mode);
  const loadSession = useStore((s) => s.loadSession);

  useEffect(() => {
    void loadSession();
    const off = onUnauthorized(() => void useStore.getState().loadSession());
    const st = useStore.getState();
    document.documentElement.dataset.power = st.lowPower ? 'low' : 'normal';
    document.documentElement.dataset.motion = st.reducedMotion ? 'reduced' : 'full';
    return () => {
      off();
    };
  }, [loadSession]);

  const authed = !!session?.authenticated;

  // Router: the URL hash is the source of truth for mode and conversation.
  useEffect(() => {
    if (!authed) return;
    const st = useStore.getState();
    void st.loadModels();
    void st.loadConversations();
    const apply = () => {
      const r = parseHash(location.hash);
      const s = useStore.getState();
      if (r.mode === 'architect' && s.session?.principal !== 'owner') {
        location.hash = '#/';
        return;
      }
      s.setMode(r.mode);
      if (r.tab) s.setArchitectTab(r.tab);
      if (r.mode !== 'architect' && r.id !== s.activeId) void s.openConversation(r.id);
      if (r.mode === 'interface' && !r.id && s.activeId) s.newConversation();
    };
    apply();
    window.addEventListener('hashchange', apply);
    return () => window.removeEventListener('hashchange', apply);
  }, [authed]);

  // Global keyboard shortcuts.
  useEffect(() => {
    if (!authed) return;
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const mod = e.metaKey || e.ctrlKey;
      const typing = e.target instanceof HTMLElement && !!e.target.closest('input, textarea, select, [contenteditable="true"]');
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && key === 'k') {
        e.preventDefault();
        s.setOverlay(s.overlay === 'history' ? null : 'history');
      } else if (mod && e.shiftKey && key === 'o') {
        e.preventDefault();
        location.hash = s.mode === 'immersion' ? '#/immersion' : '#/';
      } else if (mod && e.shiftKey && key === 'f') {
        e.preventDefault();
        location.hash = s.mode === 'immersion' ? (s.activeId ? `#/c/${s.activeId}` : '#/') : s.activeId ? `#/immersion/${s.activeId}` : '#/immersion';
      } else if (mod && e.shiftKey && key === 'e' && s.session?.principal === 'owner') {
        e.preventDefault();
        location.hash = '#/architect';
      } else if (e.key === '?' && !typing && !s.overlay) {
        e.preventDefault();
        s.setOverlay('shortcuts');
      } else if (e.key === 'Escape' && s.mode === 'immersion' && !s.overlay && !document.querySelector('[role="dialog"]')) {
        const runningHere = Object.values(s.live).some((l) => l.conversationId === s.activeId && (l.status === 'running' || l.status === 'awaiting_approval'));
        if (!runningHere) location.hash = s.activeId ? `#/c/${s.activeId}` : '#/';
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authed]);

  if (!session) {
    return (
      <main className="locked" aria-busy="true">
        {sessionError ? (
          <>
            <h1 className="locked__mark">
              <Wordmark size="display" />
            </h1>
            <p className="locked__lead">COGNITION’s local service isn’t responding.</p>
            <p className="locked__body">Start it with <code>npm start</code>, then reload this page.</p>
          </>
        ) : null}
      </main>
    );
  }
  if (!authed) return <Locked locked={!!session.locked} />;

  return (
    <div className={`app app--${mode}`} data-principal={session.principal}>
      <a href="#main" className="skip-link" onClick={(e) => (e.preventDefault(), document.getElementById('main')?.focus())}>
        Skip to content
      </a>
      {mode !== 'immersion' && <TopRail />}
      {mode === 'interface' && <Interface />}
      {mode === 'immersion' && <Immersion />}
      {mode === 'architect' && (
        <Suspense fallback={<main id="main" className="stage" />}>
          <Architect />
        </Suspense>
      )}
      <HistoryPalette />
      <ShortcutsDialog />
      <GuestEnterDialog />
      <GuestExitDialog />
      <Toasts />
    </div>
  );
}
