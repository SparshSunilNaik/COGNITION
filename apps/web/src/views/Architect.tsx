import { lazy, Suspense, type ComponentType } from 'react';
import { useStore } from '../lib/store';

const TABS: { id: string; label: string; load: () => Promise<{ default: ComponentType }> }[] = [
  { id: 'cycles', label: 'Cycles', load: () => import('./architect/Cycles') },
  { id: 'memory', label: 'Memory', load: () => import('./architect/Memory') },
  { id: 'objectives', label: 'Objectives', load: () => import('./architect/Objectives') },
  { id: 'tools', label: 'Tools', load: () => import('./architect/Tools') },
  { id: 'lab', label: 'Laboratory', load: () => import('./architect/Lab') },
  { id: 'models', label: 'Models', load: () => import('./architect/Models') },
  { id: 'system', label: 'System', load: () => import('./architect/System') },
  { id: 'settings', label: 'Settings', load: () => import('./architect/Settings') },
];
const VIEWS = Object.fromEntries(TABS.map((t) => [t.id, lazy(t.load)]));

export default function Architect() {
  const tab = useStore((s) => s.architectTab);
  const current = VIEWS[tab] ? tab : 'cycles';
  const View = VIEWS[current];
  return (
    <main id="main" className="stage architect" tabIndex={-1}>
      <nav className="arch-tabs" aria-label="Architect sections">
        <div className="arch-tabs__inner">
          {TABS.map((t) => (
            <a key={t.id} href={`#/architect/${t.id}`} className="arch-tab" aria-current={current === t.id ? 'page' : undefined}>
              {t.label}
            </a>
          ))}
        </div>
      </nav>
      <div className="arch-body">
        <Suspense fallback={<p className="readout arch-loading">Loading…</p>}>
          <View />
        </Suspense>
      </div>
    </main>
  );
}
