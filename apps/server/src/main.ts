import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { App } from './app.ts';
import { APP_VERSION, ensureHome, loadConfig } from './config.ts';
import { restoreBackup, verifyBackup, listBackups } from './db/backup.ts';
import { loadOrCreateOwnerSecret } from './auth/auth.ts';

/**
 * COGNITION server entry point.
 *
 *   node apps/server/src/main.ts            start (foreground), print a one-time sign-in link
 *   node apps/server/src/main.ts --open     start and open the sign-in link in the default browser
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

  // serve
  if (await runningInstance()) {
    console.log(`COGNITION is already running at ${base}`);
    if (args.includes('--open')) openBrowser(await claimUrl());
    return;
  }
  if (fs.existsSync(lockFile)) {
    try {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { pid: number };
      process.kill(lock.pid, 0);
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
    server.close();
    server.closeAllConnections();
    setTimeout(() => {
      app.close();
      fs.rmSync(lockFile, { force: true });
      process.exit(0);
    }, 300).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
