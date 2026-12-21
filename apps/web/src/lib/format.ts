export function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function seconds(ms: number | undefined | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

export function bytes(n: number | undefined | null): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function relative(ts: number, now = Date.now()): string {
  const d = Math.max(0, now - ts);
  if (d < 45_000) return 'just now';
  if (d < 3_600_000) return `${Math.round(d / 60_000)} min ago`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)} h ago`;
  if (d < 7 * 86_400_000) return `${Math.round(d / 86_400_000)} d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function pct(x: number | null | undefined, digits = 0): string {
  if (x == null || Number.isNaN(x)) return '—';
  return `${(x * 100).toFixed(digits)}%`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = isMac ? '⌘' : 'Ctrl';

export const TOOL_LABELS: Record<string, string> = {
  'clock.now': 'Clock',
  'math.evaluate': 'Calculator',
  'calendar.offset': 'Calendar',
  'memory.search': 'Memory search',
  'memory.remember': 'Remember',
  'files.list': 'List files',
  'files.read': 'Read file',
  'files.write': 'Write file',
  'brain.search': 'Universal Brain',
};

export function toolLabel(name: string): string {
  if (name.startsWith('procedure:')) return `Procedure · ${name.slice(10)}`;
  return TOOL_LABELS[name] ?? name;
}

export const DEPTH_LABELS: Record<string, string> = {
  direct: 'Direct',
  recall: 'Recall',
  deliberate: 'Deliberate',
  auto: 'Auto',
};

/* ── additions for the Architect tabs ── */

export function dateTime(ts: number | string | null | undefined): string {
  if (ts == null) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Human duration for long spans (uptime): “3 h 12 min”, “2 d 4 h”. */
export function duration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export function num(n: number | null | undefined, digits?: number): string {
  if (n == null || Number.isNaN(n)) return '—';
  return digits == null ? n.toLocaleString() : n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Compact one-line JSON for table cells. */
export function jsonLine(v: unknown, max = 140): string {
  let s: string;
  try {
    s = typeof v === 'string' ? v : JSON.stringify(v);
  } catch {
    s = String(v);
  }
  return truncate(s ?? '', max);
}

export function isEmbeddingModel(m: { id: string; capabilities: string[] }): boolean {
  return /embed/i.test(m.id) || m.capabilities.includes('embedding');
}
