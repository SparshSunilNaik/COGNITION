import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { CycleEvent } from '@cognition/contracts';
import { App } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { ChatRequest } from '../src/providers/types.ts';
import { silentLogger } from '../src/util.ts';

export const TERMINAL = new Set(['cycle.completed', 'cycle.failed', 'cycle.cancelled']);

export interface Resp {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: any;
}

export interface RawOpts {
  method?: string;
  path: string;
  headers?: Record<string, string | number | undefined>;
  body?: string | Buffer;
  /** Send the body with chunked transfer encoding (no Content-Length). */
  chunked?: boolean;
}

/** A raw HTTP request with full control over the path and headers (no URL normalisation). */
export function raw(port: number, opts: RawOpts): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = { host: `127.0.0.1:${port}` };
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      if (v === undefined) delete headers[k.toLowerCase()];
      else headers[k.toLowerCase()] = v;
    }
    if (opts.body !== undefined && !opts.chunked && headers['content-length'] === undefined) headers['content-length'] = Buffer.byteLength(opts.body);
    const req = http.request({ host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers, setHost: false, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try {
          json = body ? JSON.parse(body) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (opts.body !== undefined) {
      if (opts.chunked) {
        const buf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
        for (let i = 0; i < buf.length; i += 16 * 1024) req.write(buf.subarray(i, i + 16 * 1024));
      } else req.write(opts.body);
    }
    req.end();
  });
}

export class Client {
  readonly h: Harness;
  cookie: string;
  csrf: string;

  constructor(h: Harness, cookie: string, csrf: string) {
    this.h = h;
    this.cookie = cookie;
    this.csrf = csrf;
  }

  req(method: string, p: string, body?: unknown, headers: Record<string, string | undefined> = {}): Promise<Resp> {
    const base: Record<string, string | undefined> = { origin: this.h.origin, cookie: this.cookie, 'x-cognition-csrf': this.csrf };
    if (body !== undefined) base['content-type'] = 'application/json';
    return raw(this.h.port, { method, path: p, headers: { ...base, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  get(p: string, headers?: Record<string, string | undefined>) {
    return this.req('GET', p, undefined, headers);
  }
  post(p: string, body?: unknown, headers?: Record<string, string | undefined>) {
    return this.req('POST', p, body, headers);
  }
  patch(p: string, body?: unknown, headers?: Record<string, string | undefined>) {
    return this.req('PATCH', p, body, headers);
  }
  del(p: string, body?: unknown, headers?: Record<string, string | undefined>) {
    return this.req('DELETE', p, body, headers);
  }

  /** Adopts the session cookie (and CSRF token) returned by a response that switched principal. */
  adopt(res: Resp): void {
    const set = res.headers['set-cookie']?.[0];
    if (!set) throw new Error(`No Set-Cookie in response (${res.status} ${res.body})`);
    this.cookie = set.split(';')[0];
    if (res.json?.csrf) this.csrf = res.json.csrf;
  }

  async conversation(title?: string): Promise<string> {
    const r = await this.post('/api/conversations', title ? { title } : {});
    if (r.status !== 200) throw new Error(`create conversation failed: ${r.status} ${r.body}`);
    return r.json.id as string;
  }

  async send(conversationId: string, content: string, extra: Record<string, unknown> = {}): Promise<{ cycleId: string; userMessage: any; assistantMessage: any }> {
    const r = await this.post(`/api/conversations/${conversationId}/messages`, { content, ...extra });
    if (r.status !== 202) throw new Error(`send failed: ${r.status} ${r.body}`);
    return r.json;
  }

  events(cycleId: string, opts: EventOpts = {}): Promise<CycleEvent[]> {
    return readEvents(this, cycleId, opts);
  }

  async run(conversationId: string, content: string, extra: Record<string, unknown> = {}, opts: EventOpts = {}) {
    const started = await this.send(conversationId, content, extra);
    const events = await this.events(started.cycleId, opts);
    return { ...started, events };
  }
}

export interface EventOpts {
  after?: number;
  timeoutMs?: number;
  onEvent?: (e: CycleEvent) => void;
  /** Stop (and resolve) as soon as this returns true. Defaults to a terminal cycle event. */
  until?: (e: CycleEvent) => boolean;
  lastEventId?: number;
}

/** Consumes a cycle's SSE stream until a terminal event (or `until`). */
export function readEvents(c: Client, cycleId: string, opts: EventOpts = {}): Promise<CycleEvent[]> {
  const until = opts.until ?? ((e: CycleEvent) => TERMINAL.has(e.type));
  const timeoutMs = opts.timeoutMs ?? 15_000;
  return new Promise((resolve, reject) => {
    const events: CycleEvent[] = [];
    let done = false;
    const headers: Record<string, string> = { host: `127.0.0.1:${c.h.port}`, cookie: c.cookie, origin: c.h.origin, 'x-cognition-csrf': c.csrf };
    if (opts.lastEventId !== undefined) headers['last-event-id'] = String(opts.lastEventId);
    const q = opts.after !== undefined ? `?after=${opts.after}` : '';
    const req = http.request({ host: '127.0.0.1', port: c.h.port, path: `/api/cycles/${cycleId}/events${q}`, headers, setHost: false, agent: false }, (res) => {
      if (res.statusCode !== 200) {
        let b = '';
        res.on('data', (d: Buffer) => (b += d));
        res.on('end', () => finish(new Error(`SSE ${res.statusCode}: ${b}`)));
        return;
      }
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block
            .split('\n')
            .filter((l) => l.startsWith('data: '))
            .map((l) => l.slice(6))
            .join('\n');
          if (!data) continue;
          const e = JSON.parse(data) as CycleEvent;
          events.push(e);
          opts.onEvent?.(e);
          if (until(e)) return finish();
        }
      });
      res.on('end', () => finish());
      res.on('error', (err) => finish(err));
    });
    const timer = setTimeout(() => finish(new Error(`Timed out after ${timeoutMs}ms waiting for cycle ${cycleId}; got: ${events.map((e) => e.type).join(', ')}`)), timeoutMs);
    function finish(err?: Error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.destroy();
      if (err) reject(err);
      else resolve(events);
    }
    req.on('error', (err) => finish(err));
    req.end();
  });
}

export interface Harness {
  app: App;
  port: number;
  home: string;
  origin: string;
  server: http.Server;
  owner(): Promise<Client>;
  anon(): Client;
  close(): Promise<void>;
}

export const FIXTURE_SETTINGS = {
  defaultProvider: 'fixture',
  defaultModel: 'fixture-reader',
  providers: { ollama: { enabled: false, baseUrl: 'http://127.0.0.1:11434' }, openaiCompatible: [] },
};

export function tempDir(prefix = 'cognition-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Boots a full App on a free loopback port with the deterministic fixture provider only. */
export async function startApp(opts: { home?: string; env?: Record<string, string>; keepHome?: boolean } = {}): Promise<Harness> {
  const home = opts.home ?? tempDir();
  let app: App | null = null;
  const server = http.createServer((q, s) => {
    if (!app) {
      s.statusCode = 503;
      s.end();
      return;
    }
    void app.handle(q, s);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const config = loadConfig({
    COGNITION_HOME: home,
    COGNITION_PORT: String(port),
    COGNITION_ENABLE_FIXTURE: '1',
    COGNITION_LOG_LEVEL: 'error',
    COGNITION_WEB_DIST: path.join(home, 'no-web-dist'),
    ...(opts.env ?? {}),
  });
  app = new App(config, silentLogger);
  app.settings.update(FIXTURE_SETTINGS as never);
  const a = app;
  const h: Harness = {
    app: a,
    port,
    home,
    origin: `http://127.0.0.1:${port}`,
    server,
    owner: () => claimOwner(h),
    anon: () => new Client(h, '', ''),
    close: async () => {
      await waitFor(() => a.kernel.liveCount() === 0 && !a.lab.isBusy(), 10_000).catch(() => undefined);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      a.close();
      if (!opts.keepHome) fs.rmSync(home, { recursive: true, force: true });
    },
  };
  return h;
}

export async function claimCode(h: Harness): Promise<string> {
  const r = await raw(h.port, { method: 'POST', path: '/api/auth/claim-code', headers: { authorization: `Bearer ${h.app.auth.ownerSecret}` } });
  if (r.status !== 200) throw new Error(`claim-code failed: ${r.status} ${r.body}`);
  return r.json.code as string;
}

export async function claimOwner(h: Harness): Promise<Client> {
  const code = await claimCode(h);
  const c = await raw(h.port, { path: `/auth/claim?code=${encodeURIComponent(code)}` });
  const set = c.headers['set-cookie']?.[0];
  if (c.status !== 302 || !set) throw new Error(`claim failed: ${c.status}`);
  const cookie = set.split(';')[0];
  // The origin-bound request key arrives only in the redirect fragment (never via /api/session).
  const key = String(c.headers.location ?? '').split('#k=')[1];
  if (!key) throw new Error(`claim redirect carried no key: ${c.headers.location}`);
  return new Client(h, cookie, key);
}

export async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 5_000, stepMs = 10): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

export function types(events: CycleEvent[]): string[] {
  return events.map((e) => e.type);
}

export function ofType<T extends CycleEvent['type']>(events: CycleEvent[], t: T): Extract<CycleEvent, { type: T }>[] {
  return events.filter((e) => e.type === t) as Extract<CycleEvent, { type: T }>[];
}

/** Records every request the fixture provider receives (the assembled model context). */
export function captureProvider(app: App): ChatRequest[] {
  const fixture = app.providers.fixture;
  if (!fixture) throw new Error('fixture provider not enabled');
  const captured: ChatRequest[] = [];
  const orig = fixture.chat.bind(fixture);
  fixture.chat = (req: ChatRequest) => {
    captured.push(req);
    return orig(req);
  };
  return captured;
}
