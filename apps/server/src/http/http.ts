import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { z } from 'zod';
import type { Session } from '../auth/auth.ts';
import { HttpError } from '../util.ts';
import type { Workspace } from '../workspace.ts';

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  session: Session | null;
  /** The caller's workspace. Throws 401 if unauthenticated. */
  ws: () => Workspace;
  body: <T>(schema: z.ZodType<T>, limitBytes?: number) => Promise<T>;
  rawBody: (limitBytes: number) => Promise<Buffer>;
}

export type Access = 'public' | 'any' | 'owner' | 'guest';

export interface RouteOpts {
  access: Access;
  /** Mutating routes require the CSRF header. Defaults to true for non-GET. */
  csrf?: boolean;
}

type Handler = (ctx: Ctx) => Promise<unknown> | unknown;

interface Route {
  method: string;
  re: RegExp;
  keys: string[];
  opts: RouteOpts;
  handler: Handler;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, opts: RouteOpts, handler: Handler): void {
    const keys: string[] = [];
    const re = new RegExp(
      '^' +
        pattern.replace(/\/:([a-zA-Z]+)/g, (_, k) => {
          keys.push(k);
          return '/([A-Za-z0-9_.:-]{1,120})';
        }) +
        '$',
    );
    this.routes.push({ method, re, keys, opts, handler });
  }

  get(p: string, o: RouteOpts, h: Handler) {
    this.add('GET', p, o, h);
  }
  post(p: string, o: RouteOpts, h: Handler) {
    this.add('POST', p, o, h);
  }
  patch(p: string, o: RouteOpts, h: Handler) {
    this.add('PATCH', p, o, h);
  }
  put(p: string, o: RouteOpts, h: Handler) {
    this.add('PUT', p, o, h);
  }
  delete(p: string, o: RouteOpts, h: Handler) {
    this.add('DELETE', p, o, h);
  }

  match(method: string, pathname: string): { route: Route; params: Record<string, string> } | { allowed: string[] } | null {
    const allowed: string[] = [];
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      if (r.method !== method) {
        allowed.push(r.method);
        continue;
      }
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return { route: r, params };
    }
    return allowed.length ? { allowed } : null;
  }
}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > limit) {
      req.resume();
      return reject(new HttpError(413, 'payload_too_large', `Request body exceeds ${Math.round(limit / 1024)} KB`));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        req.destroy();
        reject(new HttpError(413, 'payload_too_large', `Request body exceeds ${Math.round(limit / 1024)} KB`));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function parseJsonBody<T>(req: IncomingMessage, schema: z.ZodType<T>, limit: number): Promise<T> {
  const ct = String(req.headers['content-type'] ?? '');
  if (!ct.startsWith('application/json')) throw new HttpError(415, 'unsupported_media_type', 'Expected application/json');
  const buf = await readBody(req, limit);
  let data: unknown;
  try {
    data = buf.length ? JSON.parse(buf.toString('utf8')) : {};
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON');
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new HttpError(400, 'invalid_request', first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid request', parsed.error.issues.slice(0, 5));
  }
  return parsed.data;
}

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self), payment=(), usb=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

export function sendError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message, detail: err.detail } });
    return;
  }
  sendJson(res, 500, { error: { code: 'internal_error', message: 'Internal error' } });
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

/** Serves the built client with SPA fallback. Paths are confined to `root`. */
export function serveStatic(root: string, pathname: string, res: ServerResponse): boolean {
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (rel.includes('\0')) return false;
  const rootReal = fs.realpathSync(root);
  let file = path.resolve(rootReal, '.' + rel);
  if (!file.startsWith(rootReal + path.sep) && file !== rootReal) return false;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(rel)) return false;
    file = path.join(rootReal, 'index.html');
  }
  const ext = path.extname(file);
  const immutable = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

export class SSE {
  private res: ServerResponse;
  private heartbeat: NodeJS.Timeout;
  closed = false;

  constructor(res: ServerResponse) {
    this.res = res;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    this.heartbeat = setInterval(() => this.res.write(': ping\n\n'), 15_000);
    res.on('close', () => this.close());
  }

  send(event: string, data: unknown, id?: number): void {
    if (this.closed) return;
    this.res.write(`${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.res.end();
  }
}
