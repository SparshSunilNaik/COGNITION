import { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { bytes } from '../lib/format';
import { IconChevron, IconRefresh } from './Icons';

/** Model selection with truthful provider state. Fixture providers are labelled as not real models. */
export function ModelPicker({ align = 'right' }: { align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const providers = useStore((s) => s.providers);
  const selection = useStore((s) => s.selection);
  const setSelection = useStore((s) => s.setSelection);
  const loadModels = useStore((s) => s.loadModels);
  const modelsLoaded = useStore((s) => s.modelsLoaded);
  const [refreshing, setRefreshing] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  const current = selection ? providers.find((p) => p.id === selection.provider) : undefined;
  const ok = !!current?.ok && !!current.models.find((m) => m.id === selection?.model);
  const label = !modelsLoaded ? 'Checking models…' : selection && ok ? selection.model : 'No model connected';

  useEffect(() => {
    if (!open) return;
    pop.current?.querySelector<HTMLElement>('[aria-checked="true"], [role="menuitemradio"]')?.focus();
    const onDoc = (e: MouseEvent) => {
      if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const refresh = async () => {
    setRefreshing(true);
    await loadModels(true);
    setRefreshing(false);
  };

  return (
    <div className="model-picker">
      <button ref={btn} className="model-picker__btn" data-ok={ok || undefined} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title="Choose model">
        <span className="model-picker__dot" aria-hidden="true" />
        <span className="model-picker__name">{label}</span>
        <IconChevron width={14} height={14} />
      </button>
      {open && (
        <div
          ref={pop}
          className={`popover model-picker__pop model-picker__pop--${align}`}
          role="menu"
          aria-label="Models"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              btn.current?.focus();
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const items = [...(pop.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
              const i = items.indexOf(document.activeElement as HTMLElement);
              items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
            }
          }}
        >
          {providers.length === 0 && <p className="empty-note">No model providers are configured.</p>}
          {providers.map((p) => {
            const chat = p.models.filter((m) => !/embed/i.test(m.id) && !m.capabilities.includes('embedding'));
            return (
              <div key={p.id} className="model-picker__group">
                <div className="model-picker__provider">
                  <span>{p.label}</span>
                  <span className={`readout ${p.ok ? 'is-ok' : 'is-bad'}`}>{p.ok ? (p.isFixture ? 'Test fixture — not a real model' : `Connected${p.version ? `, v${p.version}` : ''}`) : 'Not reachable'}</span>
                </div>
                {!p.ok && <p className="model-picker__help">{p.kind === 'ollama' ? 'Open the Ollama app (or run `ollama serve`), then refresh.' : `Start the server at ${p.baseUrl}, then refresh.`}</p>}
                {p.ok && chat.length === 0 && <p className="model-picker__help">No chat models installed. For Ollama: `ollama pull qwen3:4b`.</p>}
                {chat.map((m) => {
                  const checked = selection?.provider === p.id && selection?.model === m.id;
                  return (
                    <button
                      key={m.id}
                      role="menuitemradio"
                      aria-checked={checked}
                      className="model-picker__model"
                      onClick={() => {
                        setSelection(p.id, m.id);
                        setOpen(false);
                        btn.current?.focus();
                      }}
                    >
                      <span className="model-picker__model-name">{m.label}</span>
                      <span className="readout">
                        {[m.parameterSize, m.quantization, m.contextLength ? `${Math.round(m.contextLength / 1024)}k context` : null, m.sizeBytes ? bytes(m.sizeBytes) : null].filter(Boolean).join('   ')}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          <button className="btn btn--quiet btn--small model-picker__refresh" onClick={refresh} disabled={refreshing}>
            <IconRefresh width={14} height={14} /> {refreshing ? 'Checking…' : 'Check again'}
          </button>
        </div>
      )}
    </div>
  );
}
