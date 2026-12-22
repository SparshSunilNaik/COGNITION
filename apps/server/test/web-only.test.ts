/**
 * COGNITION is a web application only: these checks guard the removal of the native macOS wrapper and
 * the local lifecycle commands (`npm run up | status | stop`) that replace it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../../..');
const main = path.join(root, 'apps/server/src/main.ts');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

test('native packaging is gone: no wrapper source, bundler or packaging steps', () => {
  assert.equal(fs.existsSync(path.join(root, 'apps/macos')), false, 'apps/macos must not exist');
  const pkg = JSON.parse(read('package.json'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.equal(deps.esbuild, undefined, 'esbuild was only used to bundle the native app');
  assert.ok(!pkg.workspaces.some((w: string) => /macos/.test(w)));
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
  assert.deepEqual(
    tracked.filter((f) => /\.(swift|icns|entitlements|xcodeproj|dmg)$|Info\.plist$|(^|\/)build\.sh$/.test(f)),
    [],
  );
  for (const wf of fs.readdirSync(path.join(root, '.github/workflows'))) {
    const y = read(`.github/workflows/${wf}`);
    assert.doesNotMatch(y, /swiftc|codesign|notarytool|COGNITION\.app|apps\/macos|build\.sh/, wf);
  }
});

test('documentation describes a browser-only application', () => {
  const files = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md') && !['PROGRESS.md', 'RELEASE_NOTES.md'].includes(f)).map((f) => `docs/${f}`)];
  for (const f of files) {
    const t = read(f);
    assert.doesNotMatch(t, /~\/Applications|COGNITION\.app|apps\/macos|WKWebView|native (macOS )?app\b|Swift\/AppKit|ad-hoc signed|bundled Node/i, f);
  }
  assert.match(read('README.md'), /npm run up/);
  assert.match(read('README.md'), /npm run stop/);
  assert.match(read('README.md'), /npm run status/);
  // The history files keep their record of the native wrapper, and say it was removed.
  assert.match(read('docs/RELEASE_NOTES.md'), /## 0\.9\.0-rc\.2[\s\S]*native macOS app[\s\S]*removed/i);
});

test('lifecycle: up starts one background instance, status reports it, stop ends it and releases the lock', { timeout: 60_000 }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-lifecycle-'));
  const port = String(7600 + Math.floor(Math.random() * 300));
  const env = { ...process.env, COGNITION_HOME: home, COGNITION_PORT: port, COGNITION_NO_BROWSER: '1', COGNITION_ENABLE_FIXTURE: '1', COGNITION_LOG_LEVEL: 'warn' };
  const run = (...a: string[]) => spawnSync(process.execPath, [main, ...a], { env, encoding: 'utf8', timeout: 30_000 });
  try {
    const before = run('status');
    assert.equal(before.status, 3, 'status exits 3 when not running');
    assert.match(before.stdout, /not running/);

    const up = run('up', '--no-open');
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /started in the background/);
    const lock = JSON.parse(fs.readFileSync(path.join(home, 'server.lock'), 'utf8')) as { pid: number; port: number };
    assert.equal(String(lock.port), port);

    // A second start never creates a second instance.
    const again = run('up', '--no-open');
    assert.equal(again.status, 0);
    assert.match(again.stdout, /already running/);
    const fg = run();
    assert.match(fg.stdout, /already running/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'server.lock'), 'utf8')).pid, lock.pid);

    const status = run('status');
    assert.equal(status.status, 0);
    assert.match(status.stdout, new RegExp(`running at http://127\\.0\\.0\\.1:${port}, pid ${lock.pid}`));

    const stop = run('stop');
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, /Stopped COGNITION/);
    assert.equal(fs.existsSync(path.join(home, 'server.lock')), false, 'graceful shutdown releases the lock');
    assert.equal(run('status').status, 3);
    assert.match(run('stop').stdout, /not running/);
  } finally {
    run('stop');
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a stale lock from a crashed process does not block startup', { timeout: 60_000 }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-stale-'));
  const port = String(7900 + Math.floor(Math.random() * 90));
  const env = { ...process.env, COGNITION_HOME: home, COGNITION_PORT: port, COGNITION_NO_BROWSER: '1', COGNITION_LOG_LEVEL: 'warn' };
  const run = (...a: string[]) => spawnSync(process.execPath, [main, ...a], { env, encoding: 'utf8', timeout: 30_000 });
  try {
    run('status'); // creates the data directory
    // A recycled pid that belongs to some other process must not be mistaken for COGNITION.
    fs.writeFileSync(path.join(home, 'server.lock'), JSON.stringify({ pid: process.pid, port: Number(port), startedAt: new Date().toISOString(), version: 'x' }));
    assert.match(run('stop').stdout, /not running/, 'stop never signals a process that is not COGNITION');
    fs.writeFileSync(path.join(home, 'server.lock'), JSON.stringify({ pid: process.pid, port: Number(port), startedAt: new Date().toISOString(), version: 'x' }));
    const up = run('up', '--no-open');
    assert.equal(up.status, 0, up.stderr + up.stdout);
    assert.equal(run('status').status, 0);
  } finally {
    run('stop');
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('unknown commands are refused instead of starting a server', () => {
  const r = spawnSync(process.execPath, [main, 'launch-native'], { env: { ...process.env, COGNITION_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-cmd-')) }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Unknown command/);
});
