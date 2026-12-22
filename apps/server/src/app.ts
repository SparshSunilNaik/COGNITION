import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { z } from 'zod';
import {
  ApprovalDecisionBody,
  CreateConversationBody,
  CreateMemoryBody,
  EnterGuestBody,
  LabRunBody,
  PatchConversationBody,
  PatchMemoryBody,
  PatchSettingsBody,
  SendMessageBody,
  SetPassphraseBody,
  UnlockBody,
  type CycleEvent,
  type Principal,
} from '@cognition/contracts';
import { maybeCompress } from './attention/compression.ts';
import { TokenEstimator } from './attention/working-memory.ts';
import { Auth, clearSessionCookie, parseCookies, SESSION_COOKIE, sessionCookie, type Session } from './auth/auth.ts';
import { APP_VERSION, type AppConfig, ensureHome } from './config.ts';
import { createBackup, listBackups, verifyBackup } from './db/backup.ts';
import { type DB, integrityCheck, openDatabase } from './db/database.ts';
import { type Ctx, type RouteOpts, Router, SECURITY_HEADERS, SSE, parseJsonBody, readBody, sendError, sendJson, serveStatic } from './http/http.ts';
import { BrainAdapter } from './integrations/universal-brain.ts';
import { Kernel } from './kernel/kernel.ts';
import { Lab } from './lab/runner.ts';
import { Embedder } from './memory/retrieval.ts';
import { selectMemories } from './attention/working-memory.ts';
import { ProviderRegistry, isLoopbackUrl } from './providers/registry.ts';
import { SettingsStore } from './settings.ts';
import { registerBuiltinTools } from './tools/builtin.ts';
import { ApprovalBroker, ToolGateway, ToolRegistry, approvalToDTO } from './tools/gateway.ts';
import { CognitionError, HttpError, type Logger, createLogger, now, safeJson } from './util.ts';
import { type Workspace, WorkspaceManager } from './workspace.ts';

const LOOP_RESOLUTION_MS = 10;

export class App {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly systemDb: DB;
  readonly settings: SettingsStore;
  readonly auth: Auth;
  readonly providers: ProviderRegistry;
  readonly embedder: Embedder;
  readonly workspaces: WorkspaceManager;
  readonly tools: ToolRegistry;
  readonly gateway: ToolGateway;
  readonly kernel: Kernel;
  readonly brain: BrainAdapter;
  readonly lab: Lab;
  readonly estimator = new TokenEstimator();
  private router = new Router();
  private startedAt = Date.now();
  private loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  private compressing = new Set<string>();
  private maintenance: NodeJS.Timeout;
  private allowedHosts: Set<string>;
  private allowedOrigins: Set<string>;
  recentErrors: { at: number; route: string; code: string; message: string }[] = [];

  constructor(config: AppConfig, logger?: Logger) {
    this.config = config;
    this.logger = logger ?? createLogger(config.logLevel);
    ensureHome(config.home);
    this.systemDb = openDatabase(path.join(config.home, 'system.db'), 'system');
    this.settings = new SettingsStore(this.systemDb);
    this.auth = new Auth(this.systemDb, config.home);
    this.providers = new ProviderRegistry({ enableFixture: config.enableFixture });
    this.providers.configure(this.settings.get());
    this.settings.onChange((s) => this.providers.configure(s));
    this.embedder = new Embedder(this.providers, () => {
      const s = this.settings.get();
      // Embeddings come from the Ollama provider by default; the fixture provider embeds deterministically in tests.
      const provider = s.defaultProvider === 'fixture' ? 'fixture' : 'ollama';
      return { provider, model: provider === 'fixture' ? 'fixture-reader' : s.embeddingModel };
    });
    this.workspaces = new WorkspaceManager(config.home, this.embedder, (space) => this.auth.guestSpaceExists(space));
    this.brain = new BrainAdapter(() => this.settings.get().universalBrain);
    this.tools = new ToolRegistry();
    registerBuiltinTools(this.tools);
    this.gateway = new ToolGateway(this.tools, new ApprovalBroker(), (name, principal) => {
      const t = this.tools.get(name);
      if (!t || !t.principals.includes(principal)) return false;
      const flags = this.settings.get().tools;
      return flags[name] !== false;
    });
    this.kernel = new Kernel({
      providers: this.providers,
      gateway: this.gateway,
      estimator: this.estimator,
      logger: this.logger,
      getSettings: () => this.settings.get(),
      services: (ws) => this.servicesFor(ws),
      afterCycle: (ws, req) => this.scheduleCompression(ws, req.conversationId, req.provider, req.model),
    });
    this.lab = new Lab({ db: this.systemDb, kernel: this.kernel, providers: this.providers, embedder: this.embedder });
    this.workspaces.owner();
    this.loopDelay.enable();
    const host = config.host;
    this.allowedHosts = new Set([`${host}:${config.port}`, `localhost:${config.port}`, `[::1]:${config.port}`]);
    this.allowedOrigins = new Set([`http://${host}:${config.port}`, `http://localhost:${config.port}`, ...config.devOrigins]);
    for (const o of config.devOrigins) this.allowedHosts.add(new URL(o).host);
    this.registerRoutes();
    this.maintenance = setInterval(() => this.runMaintenance(), 10 * 60_000);
    this.maintenance.unref();
    this.runMaintenance();
  }

  /** Per-workspace services exposed to tools. Guests and laboratory workspaces get no owner facilities. */
  servicesFor(ws: Workspace): Record<string, unknown> {
    const scoped = { memory: ws.memory, retriever: ws.retriever };
    if (ws.kind === 'guest' || ws.id.startsWith('lab_')) return scoped;
    return { ...scoped, filesRoot: ws.filesRoot, brain: this.brain };
  }

  private scheduleCompression(ws: Workspace, conversationId: string, providerId: string, model: string) {
    const key = `${ws.id}:${conversationId}`;
    if (this.compressing.has(key) || ws.id.startsWith('lab_')) return;
    this.compressing.add(key);
    const provider = this.providers.has(providerId) ? this.providers.get(providerId) : null;
    void maybeCompress(ws, conversationId, { provider, model, contextTokens: this.settings.get().contextTokens, estimate: (s) => this.estimator.estimate(s, model) })
      .catch((err) => this.logger.warn('compression failed', { err: (err as Error).message }))
      .finally(() => this.compressing.delete(key));
  }

  /** Cancels running guest cycles and deletes every guest space (used when the owner unlocks). */
  private endAllGuestSpaces(reason: string) {
    for (const g of this.auth.guestSpaces()) {
      try {
        const gws = this.workspaces.guest(g.id);
        for (const cyc of gws.db.prepare("SELECT id FROM cycles WHERE status IN ('running','awaiting_approval')").all() as { id: string }[]) this.kernel.cancel(gws, cyc.id, reason);
      } catch {
        /* space already gone */
      }
      this.auth.revokeGuestSpace(g.id);
      this.workspaces.destroyGuest(g.id);
      this.auth.deleteGuestSpaceRecord(g.id);
    }
  }

  private runMaintenance() {
    try {
      this.auth.purgeExpired();
      this.workspaces.owner().memory.expire();
      for (const space of this.auth.staleGuestSpaces()) {
        this.workspaces.destroyGuest(space);
        this.auth.deleteGuestSpaceRecord(space);
      }
    } catch (err) {
      this.logger.warn('maintenance failed', { err: (err as Error).message });
    }
  }

  close(): void {
    clearInterval(this.maintenance);
    this.brain.stop();
    this.workspaces.closeAll();
    this.systemDb.close();
  }

  // ───────────────────────────── request handling ─────────────────────────────

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = String(req.headers.host ?? '');
    // DNS-rebinding defence: only our own loopback host names are served.
    if (!this.allowedHosts.has(host)) {
      sendJson(res, 421, { error: { code: 'bad_host', message: 'Unrecognised Host header' } });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${host}`);
    } catch {
      sendJson(res, 400, { error: { code: 'bad_url', message: 'Bad URL' } });
      return;
    }
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/');
    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Method not allowed' } });
        return;
      }
      if (this.config.webDist && serveStatic(this.config.webDist, url.pathname, res)) return;
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
      res.end(this.config.webDist ? 'Not found' : 'COGNITION API is running. Build the web client with `npm run build`.');
      return;
    }

    try {
      // Cross-origin defence: browsers send Origin on cross-origin and on all mutating requests.
      const origin = req.headers.origin;
      if (origin && !this.allowedOrigins.has(origin)) throw new HttpError(403, 'bad_origin', 'Cross-origin requests are not allowed');
      const site = req.headers['sec-fetch-site'];
      if (site === 'cross-site') throw new HttpError(403, 'cross_site', 'Cross-site requests are not allowed');

      const m = this.router.match(req.method ?? 'GET', url.pathname);
      if (!m) throw new HttpError(404, 'not_found', 'No such endpoint');
      if ('allowed' in m) throw new HttpError(405, 'method_not_allowed', `Use ${m.allowed.join(', ')}`);
      const { route, params } = m;

      const cookies = parseCookies(req.headers.cookie);
      // Browsers send 127.0.0.1 cookies to every local port, so the cookie alone must never be enough.
      // Every authenticated request also carries the per-session key, which only our own origin holds
      // (delivered once in a URL fragment, kept in origin-scoped storage). GETs from EventSource and
      // download links may pass it as ?key=.
      const cookieSession = this.auth.lookup(cookies[SESSION_COOKIE]);
      const headerKey = req.headers['x-cognition-csrf'];
      const key = typeof headerKey === 'string' ? headerKey : req.method === 'GET' ? (url.searchParams.get('key') ?? undefined) : undefined;
      const session = cookieSession && key && this.auth.keyMatches(cookieSession, key) ? cookieSession : null;
      if (route.opts.access !== 'public' && cookieSession && !session) throw new HttpError(403, 'csrf', 'Missing or invalid request key — open COGNITION again to sign in');
      this.authorize(route.opts, session);

      const ctx: Ctx = {
        req,
        res,
        url,
        params,
        session,
        ws: () => this.workspaceFor(session),
        body: (schema, limit = 64 * 1024) => parseJsonBody(req, schema, limit),
        rawBody: (limit) => readBody(req, limit),
      };
      const out = await route.handler(ctx);
      if (!res.headersSent && out !== undefined) sendJson(res, res.statusCode >= 200 && res.statusCode < 300 ? res.statusCode : 200, out);
      else if (!res.headersSent) {
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      }
    } catch (err) {
      const e = this.toHttpError(err);
      if (e.status >= 500) {
        this.logger.error('request failed', { path: url.pathname, err: (err as Error)?.stack ?? String(err) });
        this.recentErrors.unshift({ at: now(), route: url.pathname, code: e.code, message: (err as Error)?.message ?? String(err) });
        this.recentErrors.length = Math.min(this.recentErrors.length, 50);
      }
      sendError(res, e);
    }
  }

  private toHttpError(err: unknown): HttpError {
    if (err instanceof HttpError) return err;
    if (err instanceof CognitionError) {
      const status = err.code === 'busy' ? 409 : err.code === 'not_found' ? 404 : 400;
      return new HttpError(status, err.code, err.message);
    }
    const code = (err as { code?: string })?.code;
    if (code === 'secret_detected' || code === 'invalid_import') return new HttpError(400, code, (err as Error).message);
    if (code === 'busy') return new HttpError(409, code, (err as Error).message);
    if (code === 'guest_ended') return new HttpError(401, 'unauthenticated', (err as Error).message);
    if (code === 'provider_unreachable' || code === 'model_not_found') return new HttpError(400, code, (err as Error).message);
    return new HttpError(500, 'internal_error', 'Internal error');
  }

  private authorize(opts: RouteOpts, session: Session | null): void {
    if (opts.access === 'public') return;
    if (!session) throw new HttpError(401, 'unauthenticated', 'Open COGNITION from its launcher to sign in');
    if (opts.access === 'owner' && session.principal !== 'owner') throw new HttpError(403, 'forbidden', 'Not available in guest mode');
    if (opts.access === 'guest' && session.principal !== 'guest') throw new HttpError(403, 'forbidden', 'Only available in guest mode');
  }

  /** The single place where a session is mapped to storage. Guests can only ever reach their own space. */
  workspaceFor(session: Session | null): Workspace {
    if (!session) throw new HttpError(401, 'unauthenticated', 'Not signed in');
    // Re-check: the session may have been revoked while this request's body was still arriving.
    if (!this.auth.stillValid(session.idHash)) throw new HttpError(401, 'unauthenticated', 'This session has ended');
    if (session.principal === 'owner') return this.workspaces.owner();
    if (!session.guestSpace) throw new HttpError(403, 'forbidden', 'Guest session without a space');
    return this.workspaces.guest(session.guestSpace);
  }

  private setSession(res: ServerResponse, token: string, principal: Principal) {
    res.setHeader('Set-Cookie', sessionCookie(token, principal === 'owner' ? 30 * 86_400_000 : 12 * 3_600_000));
  }

  private async resolveModel(ws: Workspace, provider?: string, model?: string, conversationId?: string): Promise<{ provider: string; model: string }> {
    const s = this.settings.get();
    const conv = conversationId ? ws.getConversation(conversationId) : null;
    const p = provider || conv?.provider || s.defaultProvider;
    let m = model || conv?.model || s.defaultModel;
    if (!this.providers.has(p)) throw new HttpError(400, 'provider_unavailable', `Provider “${p}” is not configured. Choose a model in settings.`);
    if (!m) {
      const h = await this.providers.healthOf(this.providers.get(p));
      const chat = h.models.find((x) => !/embed/i.test(x.id) && !x.capabilities.includes('embedding'));
      if (!chat) throw new HttpError(400, 'no_model', h.ok ? `No chat model is installed in ${h.label}. Install one (for Ollama: \`ollama pull qwen3:4b\`).` : `${h.label} isn’t running. Start it and try again.`);
      m = chat.id;
    }
    return { provider: p, model: m };
  }

  // ───────────────────────────── routes ─────────────────────────────

  private registerRoutes(): void {
    const r = this.router;
    const any: RouteOpts = { access: 'any' };
    const owner: RouteOpts = { access: 'owner' };
    const pub: RouteOpts = { access: 'public' };

    r.get('/api/health', pub, () => ({ ok: true, app: 'cognition', version: APP_VERSION }));

    // Reveals nothing without the origin-bound key: a stolen cookie reads as signed out.
    r.get('/api/session', pub, (c) => ({
      authenticated: !!c.session,
      principal: c.session?.principal ?? null,
      guestSpace: c.session?.guestSpace ?? null,
      passphraseSet: c.session ? this.auth.hasPassphrase() : null,
      locked: this.auth.isLocked(),
      version: APP_VERSION,
    }));

    r.get('/auth/claim', pub, (c) => {
      const code = c.url.searchParams.get('code') ?? '';
      if (this.auth.isLocked()) {
        this.auth.consumeClaimCode(code);
        c.res.writeHead(302, { ...SECURITY_HEADERS, Location: '/?auth=locked', 'Cache-Control': 'no-store' });
        c.res.end();
        return;
      }
      const result = this.auth.redeemClaimCode(code);
      if (!result) {
        c.res.writeHead(302, { ...SECURITY_HEADERS, Location: '/?auth=expired', 'Cache-Control': 'no-store' });
        c.res.end();
        return;
      }
      this.auth.audit('owner', 'session.claimed');
      // The key travels in the fragment: never sent to any server, read once by our own page.
      c.res.writeHead(302, { ...SECURITY_HEADERS, 'Set-Cookie': sessionCookie(result.token, 30 * 86_400_000), Location: `/#k=${result.session.csrf}`, 'Cache-Control': 'no-store' });
      c.res.end();
    });

    // While a guest session is active, sign-in links cannot create an owner session; the passphrase can.
    r.post('/api/auth/unlock', { access: 'public', csrf: false }, async (c) => {
      const b = await c.body(UnlockBody);
      const v = this.auth.verifyPassphrase(b.passphrase);
      if (v.retryAfterMs) throw new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${Math.ceil(v.retryAfterMs / 1000)}s`);
      if (!v.ok) throw new HttpError(403, 'wrong_passphrase', 'That passphrase is incorrect');
      this.endAllGuestSpaces('Owner unlocked COGNITION');
      this.auth.setLocked(false);
      const s = this.auth.createSession('owner', null);
      this.setSession(c.res, s.token, 'owner');
      this.auth.audit('owner', 'unlocked');
      return { principal: 'owner', csrf: s.session.csrf };
    });

    r.post('/api/auth/claim-code', { access: 'public', csrf: false }, (c) => {
      const auth = c.req.headers.authorization ?? '';
      const secret = auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
      if (!this.auth.checkOwnerSecret(secret)) throw new HttpError(401, 'unauthenticated', 'Invalid owner token');
      const code = this.auth.createClaimCode();
      return { code, url: `http://${this.config.host}:${this.config.port}/auth/claim?code=${code}` };
    });

    r.post('/api/auth/logout', any, (c) => {
      if (c.session) this.auth.revoke(c.session.idHash);
      c.res.setHeader('Set-Cookie', clearSessionCookie());
      return { ok: true };
    });

    r.post('/api/auth/passphrase', owner, async (c) => {
      const b = await c.body(SetPassphraseBody);
      if (this.auth.hasPassphrase()) {
        if (!b.current || !this.auth.verifyPassphrase(b.current).ok) throw new HttpError(403, 'wrong_passphrase', 'Current passphrase is incorrect');
      }
      this.auth.setPassphrase(b.passphrase);
      this.auth.audit('owner', 'passphrase.set');
      return { ok: true };
    });

    // ── guest mode ──
    r.post('/api/guest/enter', owner, async (c) => {
      const b = await c.body(EnterGuestBody);
      if (!this.auth.hasPassphrase()) {
        if (!b.passphrase) throw new HttpError(400, 'passphrase_required', 'Set an unlock passphrase first so guests can’t return to your workspace');
        this.auth.setPassphrase(b.passphrase);
      }
      const space = this.auth.newGuestSpace();
      this.workspaces.guest(space);
      // Every owner session ends (not just this browser's) and sign-in links stop working until the
      // passphrase is entered, so neither another tab nor relaunching the app returns to the owner.
      this.auth.revokeAllOwnerSessions();
      this.auth.setLocked(true);
      const s = this.auth.createSession('guest', space);
      this.setSession(c.res, s.token, 'guest');
      this.auth.audit('owner', 'guest.entered', { space });
      return { principal: 'guest', csrf: s.session.csrf };
    });

    r.post('/api/guest/exit', { access: 'guest' }, async (c) => {
      const b = await c.body(UnlockBody);
      const v = this.auth.verifyPassphrase(b.passphrase);
      if (v.retryAfterMs) throw new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${Math.ceil(v.retryAfterMs / 1000)}s`);
      if (!v.ok) throw new HttpError(403, 'wrong_passphrase', 'That passphrase is incorrect');
      const space = c.session!.guestSpace!;
      const gws = this.workspaces.guest(space);
      for (const cyc of gws.db.prepare("SELECT id FROM cycles WHERE status IN ('running','awaiting_approval')").all() as { id: string }[]) {
        this.kernel.cancel(gws, cyc.id, 'Guest session ended');
      }
      this.auth.revokeGuestSpace(space);
      this.workspaces.destroyGuest(space);
      this.auth.deleteGuestSpaceRecord(space);
      this.auth.setLocked(false);
      const s = this.auth.createSession('owner', null);
      this.setSession(c.res, s.token, 'owner');
      this.auth.audit('owner', 'guest.exited', { space });
      return { principal: 'owner', csrf: s.session.csrf };
    });

    r.post('/api/guest/clear', { access: 'guest' }, (c) => {
      const old = c.session!.guestSpace!;
      for (const cyc of this.workspaces.guest(old).db.prepare("SELECT id FROM cycles WHERE status IN ('running','awaiting_approval')").all() as { id: string }[]) {
        this.kernel.cancel(this.workspaces.guest(old), cyc.id, 'Guest session cleared');
      }
      this.auth.revokeGuestSpace(old);
      this.workspaces.destroyGuest(old);
      this.auth.deleteGuestSpaceRecord(old);
      const space = this.auth.newGuestSpace();
      this.workspaces.guest(space);
      const s = this.auth.createSession('guest', space);
      this.setSession(c.res, s.token, 'guest');
      return { principal: 'guest', csrf: s.session.csrf };
    });

    r.get('/api/guests', owner, () => this.auth.guestSpaces());
    r.delete('/api/guests/:id', owner, (c) => {
      if (!/^gst_[a-z0-9]+$/.test(c.params.id)) throw new HttpError(404, 'not_found', 'Guest space not found');
      this.auth.revokeGuestSpace(c.params.id);
      this.workspaces.destroyGuest(c.params.id);
      this.auth.deleteGuestSpaceRecord(c.params.id);
      return { ok: true };
    });

    // ── conversations ──
    r.get('/api/conversations', any, (c) => c.ws().listConversations());
    r.post('/api/conversations', any, async (c) => {
      const b = await c.body(CreateConversationBody);
      return c.ws().createConversation({ title: b.title, model: b.model ?? null, provider: b.provider ?? null });
    });
    r.get('/api/conversations/:id', any, (c) => {
      const ws = c.ws();
      const conv = ws.getConversation(c.params.id);
      if (!conv) throw new HttpError(404, 'not_found', 'Conversation not found');
      return {
        conversation: conv,
        messages: ws.messages(conv.id),
        activeCycle: this.kernel.activeCycleFor(conv.id),
        constraints: ws.activeConstraints(conv.id),
        summary: ws.latestSummary(conv.id),
        pendingApprovals: (ws.db.prepare("SELECT a.* FROM approvals a JOIN cycles cy ON cy.id = a.cycle_id WHERE cy.conversation_id = ? AND a.status = 'pending'").all(conv.id) as Parameters<typeof approvalToDTO>[0][]).map(
          (a) => approvalToDTO(a, this.tools.get(a.tool)?.title ?? a.tool),
        ),
      };
    });
    r.patch('/api/conversations/:id', any, async (c) => {
      const b = await c.body(PatchConversationBody);
      const conv = c.ws().patchConversation(c.params.id, b);
      if (!conv) throw new HttpError(404, 'not_found', 'Conversation not found');
      return conv;
    });
    r.delete('/api/conversations/:id', any, (c) => {
      const ws = c.ws();
      const active = this.kernel.activeCycleFor(c.params.id);
      if (active) this.kernel.cancel(ws, active, 'Conversation deleted');
      if (!ws.deleteConversation(c.params.id)) throw new HttpError(404, 'not_found', 'Conversation not found');
      return { ok: true };
    });

    r.post('/api/conversations/:id/messages', any, async (c) => {
      const ws = c.ws();
      const b = await c.body(SendMessageBody, 1_300_000);
      const conv = ws.getConversation(c.params.id);
      if (!conv) throw new HttpError(404, 'not_found', 'Conversation not found');
      for (const a of b.attachments) {
        if (!/^(text\/|application\/(json|xml|x-yaml|yaml|javascript|typescript|x-sh|toml|csv))/.test(a.mime) && !/\.(md|txt|json|csv|ts|tsx|js|jsx|py|rs|go|java|c|cpp|h|swift|rb|sh|yaml|yml|toml|html|css|sql|xml|log)$/i.test(a.name)) {
          throw new HttpError(400, 'invalid_attachment', `“${a.name}” isn’t a text file. This model can read text attachments only.`);
        }
        if (a.text.length > 200_000) throw new HttpError(400, 'invalid_attachment', `“${a.name}” is larger than 200 KB`);
      }
      const { provider, model } = await this.resolveModel(ws, b.provider, b.model, conv.id);
      if (conv.model !== model || conv.provider !== provider) ws.patchConversation(conv.id, { model, provider });
      if (conv.messageCount === 0 && conv.title === 'New conversation') ws.patchConversation(conv.id, { title: titleFrom(b.content) });
      const started = this.kernel.start(ws, { conversationId: conv.id, content: b.content, attachments: b.attachments, depth: b.depth, provider, model });
      c.res.statusCode = 202;
      return started;
    });

    r.get('/api/cycles/:id/events', any, (c) => {
      const ws = c.ws();
      const after = Number(c.url.searchParams.get('after') ?? c.req.headers['last-event-id'] ?? 0) || 0;
      let sse: SSE | null = null;
      const send = (e: CycleEvent) => {
        sse!.send(e.type, e, e.seq);
        if (e.type === 'cycle.completed' || e.type === 'cycle.failed' || e.type === 'cycle.cancelled') setTimeout(() => sse?.close(), 50);
      };
      const exists = ws.db.prepare('SELECT 1 FROM cycles WHERE id = ?').get(c.params.id);
      if (!exists) throw new HttpError(404, 'not_found', 'Cycle not found');
      sse = new SSE(c.res);
      const sub = this.kernel.subscribe(ws, c.params.id, after, send);
      if (!sub) {
        sse.close();
        return;
      }
      if (sub.finished) setTimeout(() => sse?.close(), 50);
      c.res.on('close', () => sub.unsubscribe());
    });

    r.post('/api/cycles/:id/cancel', any, (c) => ({ cancelled: this.kernel.cancel(c.ws(), c.params.id) }));
    r.get('/api/cycles', any, (c) => {
      const ws = c.ws();
      const limit = Math.min(Number(c.url.searchParams.get('limit') ?? 50) || 50, 200);
      const conv = c.url.searchParams.get('conversationId');
      const rows = (conv
        ? ws.db.prepare('SELECT id, conversation_id, status, depth, depth_reason, model, provider, usage, error, started_at, ended_at FROM cycles WHERE conversation_id = ? ORDER BY started_at DESC LIMIT ?').all(conv, limit)
        : ws.db.prepare('SELECT id, conversation_id, status, depth, depth_reason, model, provider, usage, error, started_at, ended_at FROM cycles ORDER BY started_at DESC LIMIT ?').all(limit)) as Record<string, unknown>[];
      return rows.map((x) => ({
        id: x.id,
        conversationId: x.conversation_id,
        status: x.status,
        depth: x.depth,
        depthReason: x.depth_reason,
        model: x.model,
        provider: x.provider,
        usage: safeJson(x.usage as string, null),
        error: safeJson(x.error as string, null),
        startedAt: x.started_at,
        endedAt: x.ended_at,
      }));
    });
    r.get('/api/cycles/:id', any, (c) => {
      const d = this.kernel.cycleDetail(c.ws(), c.params.id);
      if (!d) throw new HttpError(404, 'not_found', 'Cycle not found');
      return d;
    });

    r.get('/api/approvals', any, (c) => {
      const rows = c.ws().db.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at").all() as Parameters<typeof approvalToDTO>[0][];
      return rows.map((a) => approvalToDTO(a, this.tools.get(a.tool)?.title ?? a.tool));
    });
    r.post('/api/approvals/:id', any, async (c) => {
      const b = await c.body(ApprovalDecisionBody);
      const result = this.gateway.decide(c.ws().db, c.params.id, b.decision);
      if (result.status === 'not_found') throw new HttpError(404, 'not_found', 'Approval not found');
      if (!result.ok && result.status !== 'orphaned') throw new HttpError(409, 'already_decided', `This request is already ${result.status}`);
      return result;
    });

    r.patch('/api/constraints/:id', any, async (c) => {
      const b = await c.body(z.object({ active: z.boolean() }));
      if (!c.ws().setConstraintActive(c.params.id, b.active)) throw new HttpError(404, 'not_found', 'Constraint not found');
      return { ok: true };
    });

    // ── memory ──
    r.get('/api/memories', any, async (c) => {
      const ws = c.ws();
      const q = c.url.searchParams.get('q');
      const kind = c.url.searchParams.get('kind') as 'episodic' | 'semantic' | null;
      const status = (c.url.searchParams.get('status') ?? undefined) as 'active' | 'pending_review' | 'superseded' | 'rejected' | 'all' | undefined;
      if (q) {
        const res = await ws.retriever.search(q, { limit: 50, includePending: true });
        const items = res.candidates
          .filter((x) => (!kind || x.memory.kind === kind) && (!status || status === 'all' || x.memory.status === status))
          .slice(0, 30)
          .map((x) => ({ ...x.memory, score: x.fused, lexical: x.lexicalScore, semantic: x.semanticScore }));
        return { items, total: items.length, mode: res.mode, degraded: res.degraded, ms: res.ms };
      }
      return { ...ws.memory.list({ kind: kind ?? undefined, status, limit: Number(c.url.searchParams.get('limit') ?? 100), offset: Number(c.url.searchParams.get('offset') ?? 0) }), counts: ws.memory.counts() };
    });
    r.post('/api/memories', any, async (c) => {
      const b = await c.body(CreateMemoryBody);
      const ws = c.ws();
      const res = ws.memory.create({ ...b, source: 'user', origin: 'observed', evidence: [{ type: 'manual', ref: 'memory-explorer' }], retention: ws.kind === 'guest' ? 'session' : b.retention, status: 'active' });
      void ws.retriever.indexPending().catch(() => undefined);
      return res;
    });
    r.get('/api/memories/conflicts', any, (c) => c.ws().memory.conflicts());
    r.post('/api/memories/conflicts/:id/resolve', any, async (c) => {
      const b = await c.body(z.object({ keep: z.enum(['a', 'b', 'both']) }));
      if (!c.ws().memory.resolveConflict(c.params.id, b.keep)) throw new HttpError(404, 'not_found', 'Conflict not found');
      return { ok: true };
    });
    r.get('/api/memories/export', any, (c) => {
      const data = c.ws().memory.export();
      const body = JSON.stringify(data, null, 2);
      c.res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="cognition-memories-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store',
      });
      c.res.end(body);
    });
    r.post('/api/memories/import', owner, async (c) => {
      const raw = await c.rawBody(5_000_000);
      let data: unknown;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new HttpError(400, 'invalid_json', 'Import file is not valid JSON');
      }
      return c.ws().memory.import(data);
    });
    r.post('/api/memories/reindex', any, async (c) => c.ws().retriever.indexPending(256));
    r.post('/api/memories/retrieval-test', any, async (c) => {
      const b = await c.body(z.object({ query: z.string().min(1).max(500) }));
      const ws = c.ws();
      const res = await ws.retriever.search(b.query, { limit: 12 });
      const sel = selectMemories(res.candidates, { budgetTokens: Math.floor(this.settings.get().contextTokens * 0.2), maxItems: 6, includeSensitive: false, estimate: (s) => this.estimator.estimate(s) });
      return { mode: res.mode, ms: res.ms, degraded: res.degraded, hits: sel.hits };
    });
    r.delete('/api/memories', any, async (c) => {
      const b = await c.body(z.object({ confirm: z.literal('delete-all-memories') }));
      void b;
      return { deleted: c.ws().memory.deleteAll() };
    });
    r.get('/api/memories/:id', any, (c) => {
      const m = c.ws().memory.get(c.params.id);
      if (!m) throw new HttpError(404, 'not_found', 'Memory not found');
      return m;
    });
    r.patch('/api/memories/:id', any, async (c) => {
      const b = await c.body(PatchMemoryBody);
      const m = c.ws().memory.update(c.params.id, b);
      if (!m) throw new HttpError(404, 'not_found', 'Memory not found');
      return m;
    });
    r.delete('/api/memories/:id', any, (c) => {
      if (!c.ws().memory.delete(c.params.id)) throw new HttpError(404, 'not_found', 'Memory not found');
      return { ok: true };
    });

    // ── objectives ──
    r.get('/api/objectives', any, (c) => c.ws().objectives.list({ limit: 50 }));
    r.post('/api/objectives/:id/pause', any, (c) => {
      if (!c.ws().objectives.get(c.params.id)) throw new HttpError(404, 'not_found', 'Objective not found');
      if (!c.ws().objectives.transition(c.params.id, 'paused')) throw new HttpError(409, 'invalid_transition', 'This objective can’t be paused now');
      return c.ws().objectives.get(c.params.id);
    });
    r.post('/api/objectives/:id/cancel', any, (c) => {
      if (!c.ws().objectives.get(c.params.id)) throw new HttpError(404, 'not_found', 'Objective not found');
      if (!c.ws().objectives.transition(c.params.id, 'cancelled')) throw new HttpError(409, 'invalid_transition', 'This objective can’t be cancelled now');
      return c.ws().objectives.get(c.params.id);
    });
    r.post('/api/objectives/:id/resume', any, async (c) => {
      const ws = c.ws();
      const obj = ws.objectives.get(c.params.id);
      if (!obj) throw new HttpError(404, 'not_found', 'Objective not found');
      if (!['paused', 'interrupted', 'failed'].includes(obj.status)) throw new HttpError(409, 'invalid_transition', `An objective that is ${obj.status} can’t be resumed`);
      if (!obj.conversationId) throw new HttpError(409, 'invalid_transition', 'Objective has no conversation');
      const { provider, model } = await this.resolveModel(ws, undefined, undefined, obj.conversationId);
      return this.kernel.start(ws, {
        conversationId: obj.conversationId,
        // Fixed text: the objective title was written by the model and must never pose as the user's words.
        content: 'Continue the interrupted objective.',
        attachments: [],
        depth: 'deliberate',
        provider,
        model,
        overrides: { resumeObjectiveId: obj.id },
      });
    });

    // ── tools & procedures ──
    r.get('/api/tools', any, (c) => this.gateway.visible({ services: this.servicesFor(c.ws()), principal: c.session!.principal }));
    r.get('/api/tool-executions', any, (c) =>
      (c.ws().db.prepare('SELECT * FROM tool_executions ORDER BY started_at DESC LIMIT 100').all() as Record<string, unknown>[]).map((x) => ({
        id: x.id,
        cycleId: x.cycle_id,
        tool: x.tool,
        args: safeJson(x.args as string, {}),
        status: x.status,
        approvalId: x.approval_id,
        output: safeJson(x.output as string, null),
        truncated: !!x.output_truncated,
        error: x.error,
        startedAt: x.started_at,
        endedAt: x.ended_at,
      })),
    );
    r.get('/api/procedures', any, (c) => c.ws().procedures.list(true));
    r.get('/api/procedures/:id/runs', any, (c) => c.ws().procedures.runs(c.params.id));
    r.post('/api/procedures/:id/verify', any, async (c) => {
      const ws = c.ws();
      const def = ws.procedures.get(c.params.id);
      if (!def) throw new HttpError(404, 'not_found', 'Procedure not found');
      const results: { input: unknown; ok: boolean; detail: string }[] = [];
      const usesApproval = def.permissions.some((p) => this.tools.get(p)?.approval === 'always');
      if (usesApproval) return { procedure: def.id, version: def.version, skipped: 'Uses a tool that requires approval; tests are not run unattended', results };
      for (const t of def.tests) {
        const out = await this.kernel.runProcedure(
          null,
          ws,
          def.id,
          t.input as Record<string, unknown>,
          { db: ws.db, principal: ws.kind, workspaceId: ws.id, cycleId: null, signal: AbortSignal.timeout(10_000), services: this.servicesFor(ws), userText: '' },
          { onApprovalRequested: () => {}, onApprovalResolved: () => {}, onStarted: () => {} },
          { approvalTimeoutMs: 5_000 },
        );
        const value = String((out.output as Record<string, unknown> | null)?.[t.expectPath] ?? '');
        const ok = out.ok && new RegExp(t.matches).test(value);
        results.push({ input: t.input, ok, detail: ok ? `${t.expectPath} = ${value}` : out.ok ? `${t.expectPath} = “${value}” did not match /${t.matches}/` : (out.error?.message ?? 'failed') });
      }
      return { procedure: def.id, version: def.version, results };
    });
    r.post('/api/procedures/:id/:version/status', owner, async (c) => {
      const b = await c.body(z.object({ status: z.enum(['active', 'retired']) }));
      if (!c.ws().procedures.setStatus(c.params.id, Number(c.params.version), b.status)) throw new HttpError(404, 'not_found', 'Procedure not found');
      return { ok: true };
    });

    // ── models & settings ──
    r.get('/api/models', any, async (c) => {
      const providers = await this.providers.health(c.url.searchParams.get('refresh') === '1');
      const s = this.settings.get();
      return { providers, defaultProvider: s.defaultProvider, defaultModel: s.defaultModel, embeddingModel: s.embeddingModel };
    });
    r.get('/api/settings', owner, () => ({ settings: this.settings.get(), passphraseSet: this.auth.hasPassphrase() }));
    r.get('/api/settings/public', any, () => {
      const s = this.settings.get();
      return { subsystems: s.subsystems, defaultProvider: s.defaultProvider, defaultModel: s.defaultModel, voice: { ttsEnabled: s.voice.ttsEnabled, sttAvailable: !!s.voice.sttEndpoint } };
    });
    r.patch('/api/settings', owner, async (c) => {
      const b = await c.body(PatchSettingsBody);
      for (const u of [b.providers?.ollama?.baseUrl, ...(b.providers?.openaiCompatible ?? []).map((p) => p.baseUrl), b.voice?.sttEndpoint].filter(Boolean) as string[]) {
        if (!isLoopbackUrl(u)) throw new HttpError(400, 'non_local_endpoint', `Only local (loopback) endpoints are allowed: ${u}`);
      }
      try {
        const next = this.settings.update(b);
        this.auth.audit('owner', 'settings.updated', { keys: Object.keys(b) });
        return { settings: next };
      } catch (err) {
        throw new HttpError(400, 'invalid_settings', (err as Error).message);
      }
    });

    // ── laboratory ──
    r.get('/api/lab/tasks', owner, () => this.lab.tasks());
    r.get('/api/lab/runs', owner, () => this.lab.runs());
    r.post('/api/lab/runs', owner, async (c) => {
      const b = await c.body(LabRunBody);
      try {
        return { id: await this.lab.start(b) };
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code) throw new HttpError(code === 'busy' ? 409 : 400, code, (err as Error).message);
        throw err;
      }
    });
    r.get('/api/lab/runs/:id', owner, (c) => {
      const run = this.lab.run(c.params.id);
      if (!run) throw new HttpError(404, 'not_found', 'Run not found');
      return run;
    });
    r.get('/api/lab/runs/:id/events', owner, (c) => {
      const sse = new SSE(c.res);
      const p = this.lab.progress.get(c.params.id);
      if (p) sse.send('progress', p);
      const fn = (prog: unknown) => {
        sse.send('progress', prog);
        if ((prog as { status: string }).status !== 'running') setTimeout(() => sse.close(), 50);
      };
      this.lab.events.on(c.params.id, fn);
      c.res.on('close', () => this.lab.events.off(c.params.id, fn));
      if (!p || p.status !== 'running') setTimeout(() => sse.close(), 50);
    });
    r.post('/api/lab/runs/:id/cancel', owner, (c) => ({ cancelled: this.lab.cancel(c.params.id) }));
    r.delete('/api/lab/runs/:id', owner, (c) => {
      if (this.lab.isRunning(c.params.id)) throw new HttpError(409, 'run_in_progress', 'Cancel the run before deleting it');
      if (!this.lab.deleteRun(c.params.id)) throw new HttpError(404, 'not_found', 'Run not found');
      return { deleted: true };
    });

    // ── diagnostics, backups, integrations ──
    r.get('/api/diagnostics', owner, async () => {
      const ws = this.workspaces.owner();
      const size = (f: string) => {
        try {
          return fs.statSync(f).size + (fs.existsSync(`${f}-wal`) ? fs.statSync(`${f}-wal`).size : 0);
        } catch {
          return 0;
        }
      };
      const mem = process.memoryUsage();
      return {
        version: APP_VERSION,
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        uptimeMs: Date.now() - this.startedAt,
        pid: process.pid,
        home: this.config.home,
        memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external },
        cpu: process.cpuUsage(),
        // The histogram includes the sampling interval itself; subtract it to report actual blocking delay.
        eventLoopDelayMs: {
          p50: Math.max(0, this.loopDelay.percentile(50) / 1e6 - LOOP_RESOLUTION_MS),
          p99: Math.max(0, this.loopDelay.percentile(99) / 1e6 - LOOP_RESOLUTION_MS),
          max: Math.max(0, this.loopDelay.max / 1e6 - LOOP_RESOLUTION_MS),
        },
        storage: { system: size(path.join(this.config.home, 'system.db')), owner: size(ws.file), guests: this.workspaces.loadedGuests().length },
        integrity: { system: integrityCheck(this.systemDb), owner: integrityCheck(ws.db) },
        liveCycles: this.kernel.liveCount(),
        providers: await this.providers.health(),
        embedder: { model: this.embedder.modelId, lastError: this.embedder.lastError },
        brain: this.brain.status(),
        memory_counts: ws.memory.counts(),
        recentFailedCycles: (ws.db.prepare("SELECT id, error, started_at FROM cycles WHERE status IN ('failed','interrupted') ORDER BY started_at DESC LIMIT 10").all() as Record<string, unknown>[]).map((x) => ({
          id: x.id,
          error: safeJson(x.error as string, null),
          at: x.started_at,
        })),
        recentErrors: this.recentErrors.slice(0, 20),
        estimator: { ratio: this.estimator.ratio(this.settings.get().defaultModel) },
      };
    });
    r.get('/api/backups', owner, () => listBackups(this.config.home));
    r.post('/api/backups', owner, () => {
      const b = createBackup(this.config.home, [
        { name: 'system.db', db: this.systemDb },
        { name: 'owner.db', db: this.workspaces.owner().db },
      ]);
      this.auth.audit('owner', 'backup.created', { name: b.name });
      return { name: b.name, manifest: b.manifest };
    });
    r.post('/api/backups/:name/verify', owner, (c) => verifyBackup(this.config.home, c.params.name));
    r.get('/api/integrations/brain', owner, () => this.brain.status());
    r.post('/api/integrations/brain/test', owner, async () => {
      try {
        const res = await this.brain.search('status check', AbortSignal.timeout(25_000));
        return { ok: true, server: res.server, tool: res.tool, results: res.results.length };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    });

    // ── voice ──
    r.get('/api/voice/status', any, () => {
      const s = this.settings.get().voice;
      return { stt: s.sttEndpoint ? { available: true, endpoint: 'local' } : { available: false, reason: 'No local speech-to-text endpoint configured' }, tts: { enabled: s.ttsEnabled, engine: 'system voices (on-device)' } };
    });
    r.post('/api/voice/transcribe', any, async (c) => {
      const endpoint = this.settings.get().voice.sttEndpoint;
      if (!endpoint || !isLoopbackUrl(endpoint)) throw new HttpError(503, 'stt_unavailable', 'Speech-to-text isn’t set up. Configure a local whisper.cpp server in Settings → Voice.');
      const ct = String(c.req.headers['content-type'] ?? '');
      if (!/^audio\/(wav|x-wav|wave)$/.test(ct)) throw new HttpError(415, 'unsupported_media_type', 'Send 16-bit PCM WAV audio');
      const audio = await c.rawBody(10_000_000);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'speech.wav');
      form.append('response_format', 'json');
      form.append('temperature', '0');
      try {
        const res = await fetch(new URL('/inference', endpoint), { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { text?: string };
        return { text: (body.text ?? '').trim() };
      } catch (err) {
        throw new HttpError(502, 'stt_failed', `Local speech-to-text failed: ${(err as Error).message}`);
      }
    });
  }
}

function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= 60) return t;
  const cut = t.slice(0, 60);
  return cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60) + '…';
}
