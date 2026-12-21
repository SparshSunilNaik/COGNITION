import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { get } from '../../lib/api';

/** Fetches JSON from the API and exposes reload. Aborts on unmount or dependency change. */
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const ctl = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (!path) return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setLoading(true);
    try {
      const d = await get<T>(path, c.signal);
      if (!c.signal.aborted) {
        setData(d);
        setError(null);
      }
    } catch (err) {
      if (!c.signal.aborted) setError((err as Error).message);
    } finally {
      if (!c.signal.aborted) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => {
    void load();
    return () => ctl.current?.abort();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

export function Section({ title, description, actions, children, id }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="arch-section" aria-labelledby={id ?? `sec-${title.replace(/\W+/g, '-').toLowerCase()}`}>
      <header className="arch-section__head">
        <div>
          <h2 id={id ?? `sec-${title.replace(/\W+/g, '-').toLowerCase()}`}>{title}</h2>
          {description && <p className="arch-section__desc">{description}</p>}
        </div>
        {actions && <div className="arch-section__actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

/** Explains what a subsystem does and where it falls short. Shown beside its controls. */
export function Explain({ what, limits }: { what: ReactNode; limits: ReactNode }) {
  return (
    <aside className="explain">
      <p>
        <span className="explain__k">What it does</span>
        {what}
      </p>
      <p>
        <span className="explain__k">Limits</span>
        {limits}
      </p>
    </aside>
  );
}

export function KV({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="arch-empty">{children}</p>;
}

export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="arch-error" role="alert">
      <span>{error}</span>
      {onRetry && (
        <button className="btn btn--small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

const STATUS_CHIP: Record<string, string> = {
  completed: 'chip--verified',
  succeeded: 'chip--verified',
  active: 'chip--ion',
  running: 'chip--solar',
  awaiting_approval: 'chip--solar',
  pending: '',
  pending_review: 'chip--caution',
  paused: 'chip--caution',
  interrupted: 'chip--caution',
  cancelled: '',
  failed: 'chip--fault',
  denied: 'chip--fault',
  superseded: '',
  rejected: 'chip--fault',
  proposed: 'chip--caution',
  retired: '',
  pass: 'chip--verified',
  warn: 'chip--caution',
  fail: 'chip--fault',
};

export function StatusChip({ status, label }: { status: string; label?: string }) {
  return <span className={`chip ${STATUS_CHIP[status] ?? ''}`}>{label ?? status.replace(/_/g, ' ')}</span>;
}

export function Meter({ value, max, label, tone = 'ion' }: { value: number; max: number; label: string; tone?: 'ion' | 'solar' | 'frost' }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="meter" role="img" aria-label={`${label}: ${value} of ${max}`}>
      <div className={`meter__fill meter__fill--${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/* ───────────── additions for the Architect tabs (additive) ───────────── */

/** The user-facing message of a failed request. */
export function errorText(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) return String((err as Error).message);
  return String(err);
}

/** Field paths reported by a server validation error (`invalid_request` detail), e.g. "budget.maxModelCalls". */
export function errorPaths(err: unknown): string[] {
  const detail = (err as { detail?: unknown } | null)?.detail;
  if (!Array.isArray(detail)) return [];
  return detail.map((i) => (Array.isArray((i as { path?: unknown }).path) ? ((i as { path: (string | number)[] }).path.join('.')) : '')).filter(Boolean);
}

/**
 * Runs one mutation at a time per key and tracks which key is busy.
 * `run` resolves to the result, or to `undefined` if the action threw (the error is returned to `onError`).
 */
export function useBusy() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>, onError?: (err: unknown) => void): Promise<T | undefined> => {
    setBusy(key);
    try {
      return await fn();
    } catch (err) {
      onError?.(err);
      return undefined;
    } finally {
      setBusy((b) => (b === key ? null : b));
    }
  }, []);
  return { busy, run };
}

/**
 * A destructive action with an inline confirmation step. The first press asks; focus moves to
 * the safe choice so a second Enter never destroys anything by accident. Escape backs out.
 */
export function ConfirmButton({
  label,
  question,
  confirmLabel,
  cancelLabel = 'Keep',
  onConfirm,
  disabled,
  small = true,
}: {
  label: string;
  question: string;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => Promise<unknown> | void;
  disabled?: boolean;
  small?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (wasAsking.current) trigger.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const size = small ? ' btn--small' : '';
  if (!asking)
    return (
      <button ref={trigger} type="button" className={`btn btn--danger${size}`} disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    <span
      className="confirm"
      role="group"
      aria-label={question}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setAsking(false);
        }
      }}
    >
      <span className="confirm__q">{question}</span>
      <button
        type="button"
        className={`btn btn--danger${size}`}
        disabled={working}
        onClick={async () => {
          setWorking(true);
          try {
            await onConfirm();
          } finally {
            setWorking(false);
            setAsking(false);
          }
        }}
      >
        {working ? 'Working…' : confirmLabel}
      </button>
      <button ref={keep} type="button" className={`btn btn--quiet${size}`} disabled={working} onClick={() => setAsking(false)}>
        {cancelLabel}
      </button>
    </span>
  );
}

/** Accessible on/off control. Label it with `labelledBy` (id of visible text) or `label`. */
export function Switch({ checked, onChange, labelledBy, describedBy, label, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; labelledBy?: string; describedBy?: string; label?: string; disabled?: boolean; id?: string }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-label={labelledBy ? undefined : label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/** Pretty-printed JSON (or text) in a bounded, scrollable block. */
export function Code({ value, label }: { value: unknown; label?: string }) {
  let text: string;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value, null, 2) ?? 'null';
    } catch {
      text = String(value);
    }
  }
  return (
    <pre className="arch-code" tabIndex={0} aria-label={label}>
      {text}
    </pre>
  );
}

/** A short notice with a semantic tone. `caution` for things to be careful about, `ion` for memory context. */
export function Notice({ tone = 'plain', title, children, role }: { tone?: 'plain' | 'caution' | 'ion' | 'fault' | 'verified'; title?: ReactNode; children?: ReactNode; role?: 'status' | 'alert' }) {
  return (
    <div className={`arch-notice arch-notice--${tone}`} role={role}>
      {title && <strong className="arch-notice__title">{title}</strong>}
      {children && <div className="arch-notice__body">{children}</div>}
    </div>
  );
}
