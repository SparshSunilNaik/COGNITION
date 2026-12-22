/**
 * The per-session request key. Cookies on 127.0.0.1 are sent to every local port, so the cookie alone
 * is not enough: every request also carries this key, which only COGNITION's own origin holds. It
 * arrives once in the sign-in redirect's URL fragment (never sent to any server) and is kept in this
 * origin's storage.
 */
const KEY_STORE = 'cognition.key';
let key: string | null = (() => {
  try {
    return localStorage.getItem(KEY_STORE);
  } catch {
    return null;
  }
})();

export function setKey(k: string | null) {
  key = k;
  try {
    if (k) localStorage.setItem(KEY_STORE, k);
    else localStorage.removeItem(KEY_STORE);
  } catch {
    /* storage unavailable: the key lives for this page only */
  }
}

/** Reads a key delivered in the URL fragment (#k=…) and removes it from the address bar. */
export function adoptKeyFromLocation() {
  const m = /^#k=([A-Za-z0-9_-]{16,128})$/.exec(location.hash);
  if (!m) return;
  setKey(m[1]);
  history.replaceState(null, '', `${location.pathname}#/`);
}

/** For GET URLs that can't carry headers (EventSource, download links). */
export function withKey(url: string): string {
  if (!key) return url;
  return `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
}

/** @deprecated kept for call sites that adopt a new key after switching principal. */
export const setCsrf = setKey;

export class ApiError extends Error {
  status: number;
  code: string;
  detail?: unknown;
  constructor(status: number, code: string, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export function onUnauthorized(fn: Listener) {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

/** Same-origin JSON API client. Mutations carry the per-session CSRF token. */
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal; rawBody?: BodyInit; contentType?: string } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined || opts.rawBody ? 'POST' : 'GET');
  const headers: Record<string, string> = {};
  if (key) headers['x-cognition-csrf'] = key;
  let body: BodyInit | undefined;
  if (opts.rawBody) {
    body = opts.rawBody;
    headers['content-type'] = opts.contentType ?? 'application/octet-stream';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body, signal: opts.signal, credentials: 'same-origin' });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'network', 'COGNITION’s local service isn’t responding. Make sure it’s running, then try again.');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = (data as { error?: { code: string; message: string; detail?: unknown } } | null)?.error;
    if (res.status === 401) for (const l of unauthorizedListeners) l();
    throw new ApiError(res.status, e?.code ?? 'http_error', e?.message ?? `Request failed (${res.status})`, e?.detail);
  }
  return data as T;
}

export const get = <T>(p: string, signal?: AbortSignal) => api<T>(p, { signal });
export const post = <T>(p: string, body: unknown = {}) => api<T>(p, { method: 'POST', body });
export const patch = <T>(p: string, body: unknown) => api<T>(p, { method: 'PATCH', body });
export const del = <T>(p: string, body?: unknown) => api<T>(p, { method: 'DELETE', body });
