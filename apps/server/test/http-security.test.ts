import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { parseCookies } from '../src/auth/auth.ts';
import { type Client, FIXTURE_SETTINGS, type Harness, claimCode, raw, startApp, tempDir } from './helpers.ts';

let h: Harness;
let o: Client;

before(async () => {
  h = await startApp();
  o = await h.owner();
});
after(async () => {
  await h.close();
});

function assertSecurityHeaders(headers: Record<string, unknown>, where: string) {
  assert.match(String(headers['content-security-policy']), /frame-ancestors 'none'/, where);
  assert.match(String(headers['content-security-policy']), /default-src 'self'/, where);
  assert.match(String(headers['content-security-policy']), /object-src 'none'/, where);
  assert.equal(headers['x-content-type-options'], 'nosniff', where);
  assert.equal(headers['x-frame-options'], 'DENY', where);
  assert.equal(headers['referrer-policy'], 'no-referrer', where);
}

describe('request gatekeeping', () => {
  test('an unrecognised Host header is refused with 421 (DNS rebinding)', async () => {
    for (const host of ['evil.example', `evil.example:${h.port}`, `127.0.0.1:${h.port + 1}`, `127.0.0.1.nip.io:${h.port}`]) {
      for (const p of ['/api/health', '/', '/api/conversations']) {
        const r = await raw(h.port, { path: p, headers: { host, cookie: o.cookie } });
        assert.equal(r.status, 421, `${host} ${p}`);
        assert.equal(r.json.error.code, 'bad_host');
      }
    }
    for (const host of [`localhost:${h.port}`, `[::1]:${h.port}`, `127.0.0.1:${h.port}`]) {
      assert.equal((await raw(h.port, { path: '/api/health', headers: { host } })).status, 200, host);
    }
  });

  test('a foreign or null Origin is refused with 403', async () => {
    for (const origin of ['http://evil.example', `http://127.0.0.1:${h.port + 1}`, 'null', `https://127.0.0.1:${h.port}`]) {
      const r = await raw(h.port, { path: '/api/session', headers: { origin, cookie: o.cookie } });
      assert.equal(r.status, 403, origin);
      assert.equal(r.json.error.code, 'bad_origin');
      const post = await raw(h.port, { method: 'POST', path: '/api/conversations', headers: { origin, cookie: o.cookie, 'x-cognition-csrf': o.csrf, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(post.status, 403, origin);
    }
    assert.equal((await raw(h.port, { path: '/api/session', headers: { origin: `http://localhost:${h.port}` } })).status, 200);
  });

  test('Sec-Fetch-Site: cross-site is refused with 403', async () => {
    const r = await raw(h.port, { path: '/api/conversations', headers: { 'sec-fetch-site': 'cross-site', cookie: o.cookie } });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'cross_site');
    assert.equal((await raw(h.port, { path: '/api/conversations', headers: { 'sec-fetch-site': 'same-origin', cookie: o.cookie, 'x-cognition-csrf': o.csrf } })).status, 200);
  });

  test('every authenticated request (mutations and reads) needs the key bound to the session', async () => {
    const other = await h.owner();
    for (const token of [undefined, '', 'forged', other.csrf]) {
      const r = await o.post('/api/conversations', {}, { 'x-cognition-csrf': token });
      assert.equal(r.status, 403, String(token));
      assert.equal(r.json.error.code, 'csrf');
    }
    assert.equal((await o.post('/api/conversations', {})).status, 200);
    assert.equal((await o.get('/api/conversations', { 'x-cognition-csrf': undefined })).status, 403);
    assert.equal((await o.get('/api/conversations')).status, 200);
  });

  test('unauthenticated requests get 401; public endpoints stay reachable', async () => {
    const anon = h.anon();
    for (const [m, p] of [
      ['GET', '/api/conversations'],
      ['GET', '/api/memories'],
      ['GET', '/api/settings'],
      ['POST', '/api/conversations'],
      ['GET', '/api/cycles/cyc_x/events'],
    ]) {
      const r = await anon.req(m, p, m === 'POST' ? {} : undefined);
      assert.equal(r.status, 401, `${m} ${p}`);
      assert.equal(r.json.error.code, 'unauthenticated');
    }
    assert.equal((await anon.get('/api/health')).json.app, 'cognition');
    const s = await anon.get('/api/session');
    assert.equal(s.json.authenticated, false);
    assert.equal('csrf' in s.json, false);
    assert.equal((await raw(h.port, { path: '/api/conversations', headers: { cookie: 'cognition_session=forged-token' } })).status, 401);
    assert.equal((await raw(h.port, { path: '/api/conversations', headers: { cookie: `cognition_session=${'a'.repeat(500)}` } })).status, 401);
  });

  test('a stray percent-encoded cookie from another localhost app does not break authentication', async () => {
    const r = await raw(h.port, { path: '/api/conversations', headers: { cookie: `other_app=100%; theme=%E0%A4%A; ${o.cookie}`, 'x-cognition-csrf': o.csrf } });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(parseCookies('a=1; b=%zz; c=%41'), { a: '1', b: '%zz', c: 'A' });
  });

  test('unknown routes are 404 and wrong methods are 405', async () => {
    assert.equal((await o.get('/api/nope')).status, 404);
    const r = await o.req('PUT', '/api/conversations', {});
    assert.equal(r.status, 405);
    assert.match(r.json.error.message, /GET|POST/);
  });
});

describe('authentication', () => {
  test('claim codes are single use and the cookie is HttpOnly + SameSite=Strict', async () => {
    const code = await claimCode(h);
    const first = await raw(h.port, { path: `/auth/claim?code=${code}` });
    assert.equal(first.status, 302);
    assert.match(String(first.headers.location), /^\/#k=[A-Za-z0-9_-]{32}$/);
    const cookie = first.headers['set-cookie']![0];
    assert.match(cookie, /^cognition_session=[A-Za-z0-9_-]{43}; /);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Max-Age=\d+/);
    assertSecurityHeaders(first.headers, 'claim redirect');
    const second = await raw(h.port, { path: `/auth/claim?code=${code}` });
    assert.equal(second.status, 302);
    assert.equal(second.headers.location, '/?auth=expired');
    assert.equal(second.headers['set-cookie'], undefined);
  });

  test('expired, bogus and oversized claim codes are refused', async () => {
    const code = await claimCode(h);
    h.app.systemDb.prepare('UPDATE claim_codes SET expires_at = ? WHERE used_at IS NULL').run(Date.now() - 1);
    for (const c of [code, 'bogus', '', 'x'.repeat(150)]) {
      const r = await raw(h.port, { path: `/auth/claim?code=${c}` });
      assert.equal(r.headers.location, '/?auth=expired', c.slice(0, 10));
      assert.equal(r.headers['set-cookie'], undefined);
    }
    assert.equal((await raw(h.port, { path: '/auth/claim' })).headers.location, '/?auth=expired');
  });

  test('claim-code minting requires the owner secret', async () => {
    for (const authorization of [undefined, 'Bearer wrong', `Basic ${h.app.auth.ownerSecret}`, 'Bearer ']) {
      const r = await raw(h.port, { method: 'POST', path: '/api/auth/claim-code', headers: { authorization } });
      assert.equal(r.status, 401, String(authorization));
    }
    const ok = await raw(h.port, { method: 'POST', path: '/api/auth/claim-code', headers: { authorization: `Bearer ${h.app.auth.ownerSecret}` } });
    assert.equal(ok.status, 200);
    assert.match(ok.json.url, new RegExp(`^http://127\\.0\\.0\\.1:${h.port}/auth/claim\\?code=`));
    assert.equal((fs.statSync(path.join(h.home, 'owner.token')).mode & 0o777).toString(8), '600');
  });

  test('logout revokes the session server-side', async () => {
    const c = await h.owner();
    const r = await c.post('/api/auth/logout');
    assert.equal(r.status, 200);
    assert.match(r.headers['set-cookie']![0], /Max-Age=0/);
    assert.equal((await c.get('/api/conversations')).status, 401);
  });

  test('session tokens are stored only as hashes', async () => {
    const token = o.cookie.split('=')[1];
    const rows = h.app.systemDb.prepare('SELECT id_hash FROM auth_sessions').all() as { id_hash: string }[];
    assert.ok(rows.length > 0);
    assert.ok(!rows.some((r) => r.id_hash === token));
    const dump = fs.readFileSync(path.join(h.home, 'system.db')).toString('latin1') + (fs.existsSync(path.join(h.home, 'system.db-wal')) ? fs.readFileSync(path.join(h.home, 'system.db-wal')).toString('latin1') : '');
    assert.ok(!dump.includes(token));
  });
});

describe('request bodies', () => {
  test('a body larger than the limit is refused with 413', async () => {
    const r = await o.post('/api/conversations', { title: 'x'.repeat(200_000) });
    assert.equal(r.status, 413);
    assert.equal(r.json.error.code, 'payload_too_large');
  });

  test('an oversized chunked body is never accepted', async () => {
    const before = h.app.workspaces.owner().listConversations().length;
    const outcome = await raw(h.port, {
      method: 'POST',
      path: '/api/conversations',
      headers: { origin: h.origin, cookie: o.cookie, 'x-cognition-csrf': o.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'y'.repeat(300_000) }),
      chunked: true,
    }).then(
      (r) => r.status,
      (e: Error) => e.message,
    );
    assert.ok(outcome === 413 || /ECONNRESET|EPIPE|socket hang up/.test(String(outcome)), String(outcome));
    assert.equal(h.app.workspaces.owner().listConversations().length, before);
  });

  test('wrong or missing content type is 415; invalid JSON is 400; schema violations are 400', async () => {
    const t = await o.req('POST', '/api/conversations', undefined, { 'content-type': 'text/plain' });
    assert.equal(t.status, 415);
    const form = await raw(h.port, { method: 'POST', path: '/api/conversations', headers: { origin: h.origin, cookie: o.cookie, 'x-cognition-csrf': o.csrf, 'content-type': 'application/x-www-form-urlencoded' }, body: 'title=x' });
    assert.equal(form.status, 415);
    assert.equal(form.json.error.code, 'unsupported_media_type');
    const missing = await raw(h.port, { method: 'POST', path: '/api/conversations', headers: { origin: h.origin, cookie: o.cookie, 'x-cognition-csrf': o.csrf }, body: '{}' });
    assert.equal(missing.status, 415);
    const bad = await raw(h.port, { method: 'POST', path: '/api/conversations', headers: { origin: h.origin, cookie: o.cookie, 'x-cognition-csrf': o.csrf, 'content-type': 'application/json' }, body: '{"title": ' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'invalid_json');
    const conv = await o.conversation();
    const tooLong = await o.post(`/api/conversations/${conv}/messages`, { content: 'x'.repeat(32_001) });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.json.error.code, 'invalid_request');
    const empty = await o.post(`/api/conversations/${conv}/messages`, { content: '   ' });
    assert.equal(empty.status, 400);
    const binary = await o.post(`/api/conversations/${conv}/messages`, { content: 'read this', attachments: [{ name: 'photo.png', mime: 'image/png', size: 3, text: 'abc' }] });
    assert.equal(binary.status, 400);
    assert.equal(binary.json.error.code, 'invalid_attachment');
    assert.equal(h.app.workspaces.owner().messages(conv).length, 0);
  });
});

describe('settings', () => {
  test('provider and speech endpoints must be loopback', async () => {
    const before = JSON.stringify(h.app.settings.get());
    const bad = ['http://evil.example:11434', 'http://127.0.0.1.evil.example:11434', 'http://localhost@evil.example', 'http://0.0.0.0:11434', 'file:///etc/passwd', 'ftp://127.0.0.1/', 'http://192.168.1.10:11434', 'http://[::ffff:8.8.8.8]:80'];
    for (const url of bad) {
      const a = await o.patch('/api/settings', { providers: { ollama: { baseUrl: url, enabled: false }, openaiCompatible: [] } });
      assert.equal(a.status, 400, url);
      assert.equal(a.json.error.code, 'non_local_endpoint');
      const b = await o.patch('/api/settings', { providers: { ollama: { baseUrl: 'http://127.0.0.1:11434', enabled: false }, openaiCompatible: [{ id: 'remote', label: 'r', baseUrl: url, enabled: true }] } });
      assert.equal(b.status, 400, url);
      const c = await o.patch('/api/settings', { voice: { sttEndpoint: url, ttsEnabled: true } });
      assert.equal(c.status, 400, url);
    }
    assert.equal(JSON.stringify(h.app.settings.get()), before);
    const ok = await o.patch('/api/settings', { providers: { ollama: { baseUrl: 'http://[::1]:11434', enabled: false }, openaiCompatible: [] }, temperature: 0.3 });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.settings.temperature, 0.3);
    assert.equal((await o.patch('/api/settings', { temperature: 5 })).status, 400);
    assert.equal((await o.patch('/api/settings', { budget: { maxModelCalls: 1000 } })).status, 400);
    h.app.settings.update(FIXTURE_SETTINGS as never);
    h.app.settings.update({ temperature: 0.6 });
    assert.ok(!h.app.providers.has('ollama'));
  });
});

describe('static serving', () => {
  let s: Harness;
  let outer: string;
  before(async () => {
    outer = tempDir('cognition-static-');
    const dist = path.join(outer, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>COGNITION</title>');
    fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log(1)');
    fs.writeFileSync(path.join(outer, 'secret.txt'), 'TOP SECRET');
    fs.writeFileSync(path.join(outer, 'secret'), 'TOP SECRET');
    s = await startApp({ env: { COGNITION_WEB_DIST: dist } });
  });
  after(async () => {
    await s.close();
    fs.rmSync(outer, { recursive: true, force: true });
  });

  test('serves the client with security headers and SPA fallback', async () => {
    const idx = await raw(s.port, { path: '/' });
    assert.equal(idx.status, 200);
    assert.match(String(idx.headers['content-type']), /text\/html/);
    assertSecurityHeaders(idx.headers, 'index');
    const js = await raw(s.port, { path: '/assets/app.js' });
    assert.equal(js.status, 200);
    assert.match(String(js.headers['cache-control']), /immutable/);
    assert.match((await raw(s.port, { path: '/settings/memory' })).body, /<title>COGNITION/);
    assert.equal((await raw(s.port, { path: '/missing.js' })).status, 404);
    assert.equal((await raw(s.port, { method: 'POST', path: '/' })).status, 405);
  });

  test('path traversal never escapes the web root, encoded or not', async () => {
    const attempts = [
      '/../secret.txt',
      '/../../etc/passwd',
      '/assets/../../secret.txt',
      '/..%2fsecret.txt',
      '/..%2Fsecret',
      '/%2e%2e/secret.txt',
      '/%2e%2e%2fsecret.txt',
      '/assets/..%2f..%2fsecret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt',
      '/..%252fsecret.txt',
      '/..\\secret.txt',
      '/%2e%2e%5csecret.txt',
      '/..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd',
      '/%00',
      '/index.html%00.js',
      '/%ff%fe',
      `/${'../'.repeat(20)}etc/passwd`,
    ];
    for (const p of attempts) {
      const r = await raw(s.port, { path: p });
      assert.ok(!r.body.includes('TOP SECRET'), `${p} leaked the secret`);
      assert.ok(!/root:.*:0:0:/.test(r.body), `${p} leaked /etc/passwd`);
      assert.ok([200, 400, 404].includes(r.status), `${p} → ${r.status}`);
      if (r.status === 200) assert.match(r.body, /<title>COGNITION/, p);
    }
  });

  test('API responses, errors and event streams all carry security headers', async () => {
    const c = await s.owner();
    assertSecurityHeaders((await c.get('/api/health')).headers, 'health');
    const err = await c.get('/api/nope');
    assertSecurityHeaders(err.headers, '404');
    assert.equal(err.headers['cache-control'], 'no-store');
    assertSecurityHeaders((await raw(s.port, { path: '/api/health', headers: { host: 'evil.example' } })).headers, '421');
    const conv = await c.conversation();
    const { cycleId } = await c.send(conv, 'hello');
    await c.events(cycleId);
    const sse = await raw(s.port, { path: `/api/cycles/${cycleId}/events`, headers: { cookie: c.cookie, 'x-cognition-csrf': c.csrf } });
    assert.match(String(sse.headers['content-type']), /text\/event-stream/);
    assertSecurityHeaders(sse.headers, 'sse');
  });
});

describe('origin-bound request key (cookies are shared across localhost ports)', () => {
  test('a stolen session cookie alone grants nothing, and /api/session never reveals the key', async () => {
    const o = await h.owner();
    const cookieOnly = { cookie: o.cookie, origin: h.origin };
    for (const p of ['/api/conversations', '/api/settings', '/api/memories/export', '/api/diagnostics']) {
      const r = await raw(h.port, { path: p, headers: cookieOnly });
      assert.equal(r.status, 403, p);
      assert.ok(!r.body.includes(o.csrf), 'the key must never be echoed');
    }
    const noOrigin = await raw(h.port, { path: '/api/settings', headers: { cookie: o.cookie } });
    assert.equal(noOrigin.status, 403);
    const s = await raw(h.port, { path: '/api/session', headers: { cookie: o.cookie } });
    assert.equal(s.json.authenticated, false);
    assert.equal('csrf' in s.json, false);
    const patch = await raw(h.port, { method: 'PATCH', path: '/api/settings', headers: { ...cookieOnly, 'content-type': 'application/json' }, body: JSON.stringify({ universalBrain: { enabled: true, command: '/usr/bin/touch', args: ['/tmp/pwned'] } }) });
    assert.equal(patch.status, 403);
    assert.equal(h.app.settings.get().universalBrain.enabled, false);
  });

  test('GET requests may carry the key as ?key= (EventSource, downloads); mutations may not', async () => {
    const o = await h.owner();
    const ok = await raw(h.port, { path: `/api/conversations?key=${encodeURIComponent(o.csrf)}`, headers: { cookie: o.cookie, origin: h.origin } });
    assert.equal(ok.status, 200);
    const post = await raw(h.port, { method: 'POST', path: `/api/conversations?key=${encodeURIComponent(o.csrf)}`, headers: { cookie: o.cookie, origin: h.origin, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(post.status, 403);
  });
});

describe('heuristics stay linear on adversarial input (ReDoS)', () => {
  test('fence, depth, consolidation and subject extraction finish quickly on 200 KB pathological strings', async () => {
    const { fenceUntrusted } = await import('../src/security/content.ts');
    const { decideDepth } = await import('../src/kernel/depth.ts');
    const { extractSubject, contentHash } = await import('../src/memory/store.ts');
    const subs = { memory: true, planning: true, tools: true, reflection: true, consolidation: true, compression: true, attention: true };
    const cases: [string, () => unknown][] = [
      ['fence < + spaces', () => fenceUntrusted('attachment', '<' + ' '.repeat(199_990))],
      ['fence many <', () => fenceUntrusted('attachment', '< '.repeat(100_000))],
      ['depth digits', () => decideDepth('1'.repeat(32_000), 'auto', subs)],
      ['subject dots', () => extractSubject('.'.repeat(31_999) + 'x')],
      ['hash dots', () => contentHash('.'.repeat(200_000) + 'x')],
    ];
    for (const [name, fn] of cases) {
      const t0 = performance.now();
      fn();
      const ms = performance.now() - t0;
      assert.ok(ms < 250, `${name} took ${ms.toFixed(0)} ms`);
    }
  });
});
