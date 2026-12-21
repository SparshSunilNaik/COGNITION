// Measures server cold/warm start and idle resource use with a fresh temp data dir. No model requests are made.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const repo = new URL('../..', import.meta.url).pathname;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cog-perf-'));
const port = 7699;
async function startOnce() {
  const t0 = performance.now();
  const p = spawn(process.execPath, [path.join(repo, 'apps/server/src/main.ts')], { env: { ...process.env, COGNITION_HOME: home, COGNITION_PORT: String(port), COGNITION_NO_BROWSER: '1' }, stdio: 'ignore' });
  for (;;) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 10));
  }
  return { p, ms: Math.round(performance.now() - t0) };
}
const results = {};
const cold = await startOnce(); results.coldStartMs = cold.ms;
await new Promise((r) => setTimeout(r, 10000));
const samples = [];
for (let i = 0; i < 10; i++) { const [rss, cpu] = execSync(`ps -o rss=,%cpu= -p ${cold.p.pid}`).toString().trim().split(/\s+/).map(Number); samples.push({ rss, cpu }); await new Promise((r) => setTimeout(r, 1000)); }
results.idleRssMB = +(samples.reduce((n, s) => n + s.rss, 0) / samples.length / 1024).toFixed(1);
results.idleCpuPctAvg = +(samples.reduce((n, s) => n + s.cpu, 0) / samples.length).toFixed(2);
cold.p.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 800));
const warm = []; for (let i = 0; i < 3; i++) { const w = await startOnce(); warm.push(w.ms); w.p.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 800)); }
results.warmStartMs = warm;
console.log(JSON.stringify(results));
fs.rmSync(home, { recursive: true, force: true });
