import { useStore } from '../lib/store';
import { modKey } from '../lib/format';
import { Wordmark } from './Wordmark';
import { IconGuest, IconHistory, IconKeyboard } from './Icons';

export function TopRail() {
  const mode = useStore((s) => s.mode);
  const activeId = useStore((s) => s.activeId);
  const conversations = useStore((s) => s.conversations);
  const principal = useStore((s) => s.session?.principal);
  const setOverlay = useStore((s) => s.setOverlay);
  const title = activeId ? conversations.find((c) => c.id === activeId)?.title : null;

  const modes: { id: string; label: string; href: string; owner?: boolean }[] = [
    { id: 'interface', label: 'Interface', href: activeId ? `#/c/${activeId}` : '#/' },
    { id: 'immersion', label: 'Immersion', href: activeId ? `#/immersion/${activeId}` : '#/immersion' },
    { id: 'architect', label: 'Architect', href: '#/architect', owner: true },
  ];

  return (
    <header className="rail">
      <a className="rail__brand" href="#/" aria-label="COGNITION — new conversation">
        <Wordmark size="rail" lit={false} />
      </a>
      {title && mode !== 'architect' && (
        <p className="rail__title" title={title}>
          {title}
        </p>
      )}
      <nav className="rail__modes" aria-label="Mode">
        {modes
          .filter((m) => !m.owner || principal === 'owner')
          .map((m) => (
            <a key={m.id} href={m.href} className="rail__mode" aria-current={mode === m.id ? 'page' : undefined}>
              {m.label}
            </a>
          ))}
      </nav>
      <div className="rail__tools">
        {principal === 'guest' && (
          <button className="rail__guest chip chip--caution" onClick={() => setOverlay('guest-exit')}>
            <IconGuest width={14} height={14} />
            Guest session
          </button>
        )}
        <button className="rail__btn" onClick={() => setOverlay('history')} aria-keyshortcuts="Meta+K Control+K" title={`Conversations and commands (${modKey}K)`}>
          <IconHistory />
          <span className="rail__btn-label">Conversations</span>
          <kbd aria-hidden="true">{modKey}</kbd>
          <kbd aria-hidden="true">K</kbd>
        </button>
        {principal === 'owner' && (
          <button className="icon-btn" onClick={() => setOverlay('guest-enter')} aria-label="Start a guest session" title="Guest session">
            <IconGuest />
          </button>
        )}
        <button className="icon-btn" onClick={() => setOverlay('shortcuts')} aria-label="Keyboard shortcuts" title="Shortcuts (?)">
          <IconKeyboard />
        </button>
      </div>
    </header>
  );
}
