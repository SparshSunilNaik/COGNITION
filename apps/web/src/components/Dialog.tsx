import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconClose } from './Icons';

/**
 * Accessible modal: moves focus in, traps Tab, closes on Escape and on backdrop click,
 * and restores focus to the element that opened it.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  placement = 'center',
  width = 520,
  labelledBy,
  hideTitle = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  placement?: 'center' | 'top';
  width?: number;
  labelledBy?: string;
  hideTitle?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  // Callers often pass a new inline onClose each render; keep it in a ref so the focus effect below
  // runs only when the dialog opens or closes. (Re-running it bounced focus to the opener mid-typing.)
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const t = requestAnimationFrame(() => {
      const first = panel.current?.querySelector<HTMLElement>('[data-autofocus], input, textarea, button:not([data-close]), [href], select, [tabindex]:not([tabindex="-1"])');
      (first ?? panel.current)?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
      if (e.key === 'Tab' && panel.current) {
        const f = [...panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(t);
      document.removeEventListener('keydown', onKey, true);
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  const id = labelledBy ?? `dlg-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return createPortal(
    <div className={`dialog-root dialog-root--${placement}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} className="dialog chamfer-edge" role="dialog" aria-modal="true" aria-labelledby={id} aria-describedby={description ? `${id}-desc` : undefined} style={{ width: `min(${width}px, calc(100vw - 32px))` }} tabIndex={-1}>
        <header className={`dialog__head ${hideTitle ? 'visually-hidden' : ''}`}>
          <h2 id={id}>{title}</h2>
          <button className="icon-btn" data-close aria-label="Close" onClick={onClose}>
            <IconClose />
          </button>
        </header>
        {description && (
          <p id={`${id}-desc`} className="dialog__desc">
            {description}
          </p>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}
