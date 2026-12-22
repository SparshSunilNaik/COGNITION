import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { App } from './app.ts';
import { APP_VERSION, ensureHome, loadConfig } from './config.ts';
import { restoreBackup, verifyBackup, listBackups } from './db/backup.ts';
import { loadOrCreateOwnerSecret } from './auth/auth.ts';

/**
 * COGNITION server entry point.
 *
 *   node apps/server/src/main.ts            start (foreground), print a one-time sign-in link
 *   node apps/server/src/main.ts --open     start and open the sign-in link in the default browser
 *   node apps/server/src/main.ts up         start in the background (if not already running) and open the browser
 *   node apps/server/src/main.ts stop       stop the running instance gracefully
 *   node apps/server/src/main.ts status     report whether COGNITION is running
 *   node apps/server/src/main.ts open       sign in to an already-running instance
 *   node apps/server/src/main.ts backups    list backups
 *   node apps/server/src/main.ts restore <name>   restore a backup (server must be stopped)
 */
const args = process.argv.slice(2);
const config = loadConfig();
ensureHome(config.home);
const lockFile = path.join(config.home, 'server.lock');
const base = `http://${config.host}:${config.port}`;

function openBrowser(url: string) {
  if (process.env.COGNITION_NO_BROWSER === '1') return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const a = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawn(cmd, a, { stdio: 'ignore', detached: true }).unref();
}

async function runningInstance(): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { app?: string };
    return body.app === 'cognition';
  } catch {
    return false;
  }
}

type Lock = { pid: number; port: number; startedAt: string; version: string };

function readLock(): Lock | null {
  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8')) as Lock;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** True only when the pid is a COGNITION server process (guards against a recycled pid in a stale lock). */
function isCognitionProcess(pid: number): boolean {
  if (!alive(pid)) return false;
  if (process.platform === 'win32') return true;
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    return /apps[\\/]server[\\/]src[\\/]main\.ts/.test(out);
  } catch {
    return false;
  }
}

async function waitFor(check: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function claimUrl(): Promise<string> {
  const secret = loadOrCreateOwnerSecret(config.home);
  const res = await fetch(`${base}/api/auth/claim-code`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`Could not obtain a sign-in link (HTTP ${res.status})`);
  return ((await res.json()) as { url: string }).url;
}

async function main() {
  const cmd = args[0] && !args[0].startsWith('-') ? args[0] : 'serve';

  if (cmd === 'backups') {
    for (const b of listBackups(config.home)) console.log(`${b.name}  ${(b.bytes / 1024).toFixed(0)} KB  ${b.files} files`);
    return;
  }
  if (cmd === 'verify') {
    const v = verifyBackup(config.home, args[1] ?? '');
    console.log(v.ok ? 'Backup verified: checksums and integrity OK' : `Backup problems:\n- ${v.problems.join('\n- ')}`);
    process.exitCode = v.ok ? 0 : 1;
    return;
  }
  if (cmd === 'restore') {
    if (await runningInstance()) {
      console.error('COGNITION is running. Quit it before restoring a backup.');
      process.exitCode = 1;
      return;
    }
    const r = restoreBackup(config.home, args[1] ?? '');
    console.log(`Restored ${r.restored.join(', ')}. Previous data moved to ${r.previousMovedTo}`);
    return;
  }
  if (cmd === 'status') {
    const lock = readLock();
    if (await runningInstance()) {
      const since = lock ? `, pid ${lock.pid}, since ${lock.startedAt}` : '';
      console.log(`COGNITION is running at ${base}${since}`);
      console.log(`Data: ${config.home}`);
    } else {
      console.log(`COGNITION is not running (${base}).${lock && !isCognitionProcess(lock.pid) ? ' A stale lock file was found and will be cleared on next start.' : ''}`);
      process.exitCode = 3;
    }
    return;
  }
  if (cmd === 'stop') {
    const lock = readLock();
    if (!lock || !isCognitionProcess(lock.pid)) {
      if (await runningInstance()) {
        console.error(`COGNITION is answering on ${base}, but not from a process this command can identify. Stop it with Ctrl+C in the terminal where it runs.`);
        process.exitCode = 1;
      } else {
        if (lock) fs.rmSync(lockFile, { force: true });
        console.log('COGNITION is not running.');
      }
      return;
    }
    process.kill(lock.pid, 'SIGTERM');
    const stopped = await waitFor(() => !alive(lock.pid), 8000);
    console.log(stopped ? `Stopped COGNITION (pid ${lock.pid}).` : `Asked pid ${lock.pid} to stop, but it is still shutting down.`);
    process.exitCode = stopped ? 0 : 1;
    return;
  }
  if (cmd === 'up') {
    if (!(await runningInstance())) {
      const log = fs.openSync(path.join(config.home, 'logs', 'server.log'), 'a', 0o600);
      const entry = fileURLToPath(import.meta.url);
      const child = spawn(process.execPath, [entry, 'serve'], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, COGNITION_NO_BROWSER: '1' } });
      child.unref();
      fs.closeSync(log);
      if (!(await waitFor(runningInstance, 15000))) {
        console.error(`COGNITION did not start. See ${path.join(config.home, 'logs', 'server.log')}`);
        process.exitCode = 1;
        return;
      }
      console.log(`COGNITION started in the background at ${base} (pid ${child.pid}). Stop it with: npm run stop`);
    } else {
      console.log(`COGNITION is already running at ${base}`);
    }
    if (!args.includes('--no-open')) openBrowser(await claimUrl());
    return;
  }
  if (cmd === 'open') {
    if (!(await runningInstance())) {
      console.error(`COGNITION is not running on ${base}. Start it with: npm start`);
      process.exitCode = 1;
      return;
    }
    const url = await claimUrl();
    openBrowser(url);
    console.log(`Opened ${base}`);
    return;
  }

  if (cmd !== 'serve') {
    console.error(`Unknown command "${cmd}". Commands: up, stop, status, open, backups, verify <name>, restore <name> (or no command to run in the foreground).`);
    process.exitCode = 2;
    return;
  }

  // serve (foreground)
  if (await runningInstance()) {
    console.log(`COGNITION is already running at ${base}`);
    if (args.includes('--open')) openBrowser(await claimUrl());
    return;
  }
  if (fs.existsSync(lockFile)) {
    try {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { pid: number };
      if (!isCognitionProcess(lock.pid)) throw new Error('stale');
      console.error(`Another COGNITION process (pid ${lock.pid}) holds the lock but is not answering on ${base}. If it is stuck, quit it and try again.`);
      process.exitCode = 1;
      return;
    } catch {
      fs.rmSync(lockFile, { force: true }); // stale lock from a crashed process
    }
  }

  const app = new App(config);
  const server = http.createServer((req, res) => {
    void app.handle(req, res);
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 0; // SSE streams are long-lived; per-route limits apply instead
  server.keepAliveTimeout = 5_000;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') console.error(`Port ${config.port} is in use by another program. Set COGNITION_PORT to use a different port.`);
    else console.error(err);
    app.close();
    process.exit(1);
  });
  server.listen(config.port, config.host, async () => {
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, port: config.port, startedAt: new Date().toISOString(), version: APP_VERSION }), { mode: 0o600 });
    const url = await claimUrl().catch(() => base);
    console.log(`\n  COGNITION ${APP_VERSION} — ${base}`);
    console.log(`  Data: ${config.home}`);
    console.log(config.webDist ? '' : '  (web client not built: run `npm run build`)');
    console.log(`  Sign-in link (single use, 5 minutes):\n  ${url}\n`);
    if (args.includes('--open')) openBrowser(url);
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`\n  ${signal}: shutting down…`);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      app.close();
      fs.rmSync(lockFile, { force: true });
      process.exit(0);
    };
    // Close the databases and release the lock once connections have drained (or after 2 s at most).
    server.close(finish);
    server.closeAllConnections();
    setTimeout(finish, 2000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
