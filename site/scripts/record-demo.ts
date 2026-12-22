/**
 * Records the public demonstration's scenarios from a REAL COGNITION run.
 *
 * Starts a private server on a throwaway data directory (never the owner's data), seeds it with a
 * fictional user's memories, sends each scenario prompt through the real cognitive cycle with a real
 * local model, captures the live event stream, then snapshots the read-only API responses the
 * interface needs. Everything is sanitised (paths, hostnames, time zone) before it is written to
 * site/src/demo/recording.json, which the browser-only demo replays — clearly labelled as recorded.
 *
 *   node site/scripts/record-demo.ts --model qwen3:4b [--port 7488]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (n: string, d?: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const model = opt('model', 'qwen3:4b')!;
const port = Number(opt('port', '7488'));
const base = `http://127.0.0.1:${port}`;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-demo-recording-'));
const root = path.resolve(import.meta.dirname, '../..');

const server = spawn(process.execPath, [path.join(root, 'apps/server/src/main.ts')], {
  env: { ...process.env, COGNITION_HOME: home, COGNITION_PORT: String(port), COGNITION_NO_BROWSER: '1', TZ: 'UTC' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const stop = () => {
  server.kill('SIGTERM');
};
process.on('exit', stop);

async function waitHealthy() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}

let headers: Record<string, string> = {};
async function signIn() {
  const secret = fs.readFileSync(path.join(home, 'owner.token'), 'utf8').trim();
  const { url } = (await (await fetch(`${base}/api/auth/claim-code`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } })).json()) as { url: string };
  const r = await fetch(url, { redirect: 'manual' });
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  const key = (r.headers.get('location') ?? '').split('#k=')[1];
  headers = { cookie, 'x-cognition-csrf': key, origin: base, 'content-type': 'application/json' };
}

async function api<T = any>(p: string, method = 'GET', body?: unknown): Promise<T> {
  const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${t}`);
  return (t ? JSON.parse(t) : null) as T;
}

type Rec = { t: number; e: any };
/** Sends one message and records the live SSE stream (including text deltas) with relative timestamps. */
async function run(prompt: string, decide?: 'approve' | 'deny') {
  const conv = await api('/api/conversations', 'POST', { provider: 'ollama', model });
  const sent = await api(`/api/conversations/${conv.id}/messages`, 'POST', { content: prompt, depth: 'auto', provider: 'ollama', model });
  const t0 = Date.now();
  const events: Rec[] = [];
  const res = await fetch(`${base}/api/cycles/${sent.cycleId}/events`, { headers });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let done = false;
  while (!done) {
    const { value, done: end } = await reader.read();
    if (end) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
      if (!data) continue;
      const e = JSON.parse(data);
      events.push({ t: Date.now() - t0, e });
      if (e.type === 'approval.requested' && decide) {
        await new Promise((r) => setTimeout(r, 400));
        await api(`/api/approvals/${e.approval.id}`, 'POST', { decision: decide });
      }
      if (e.type === 'cycle.completed' || e.type === 'cycle.failed' || e.type === 'cycle.cancelled') done = true;
    }
  }
  await reader.cancel().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 600)); // let consolidation and persistence settle
  const detail = await api(`/api/conversations/${conv.id}`);
  const cycle = await api(`/api/cycles/${sent.cycleId}`);
  const final = events.at(-1)?.e.type;
  console.log(`  ${final === 'cycle.completed' ? 'ok ' : final} ${(events.at(-1)!.t / 1000).toFixed(1)}s  ${prompt}`);
  return { prompt, decision: decide ?? null, conversationId: conv.id, cycleId: sent.cycleId, events, messages: detail.messages, cycle };
}

const MEMORIES = [
  { title: 'Helios cargo bike project', content: 'I am building Helios, a solar-assisted electric cargo bike. The current prototype has a 48 V battery and a 400 W rear hub motor.', entities: ['Helios'] },
  { title: 'Helios solar canopy', content: 'The Helios canopy carries two 50 W flexible solar panels; on a sunny day they add roughly 15 km of assisted range.', entities: ['Helios'] },
  { title: 'Units preference', content: 'I prefer metric units and 24-hour times.', entities: [] },
  { title: 'Learning Japanese', content: 'I am learning Japanese and practise for 20 minutes every morning; my goal is to pass JLPT N3 next December.', entities: ['Japanese'] },
  { title: 'Sister’s birthday', content: 'My sister Lena’s birthday is on 14 March.', entities: ['Lena'] },
];

const SCENARIOS: { prompt: string; decide?: 'approve' | 'deny' }[] = [
  { prompt: 'Hi! What can you do?' },
  // Declined first, so the model genuinely has nothing stored when it answers.
  { prompt: 'Remember that my favourite colour is ultramarine.', decide: 'deny' },
  { prompt: 'Remember that my favourite colour is ultramarine.', decide: 'approve' },
  { prompt: 'What’s my favourite colour?' },
  { prompt: 'What is 7^23 exactly?' },
  { prompt: 'What do you know about my cargo bike project?' },
  { prompt: 'Work it out step by step: I ride 42 km at 18 km/h, then 30 km at 24 km/h. How long is the whole ride?' },
  { prompt: 'Write a TypeScript function that clamps a number to a range, with a short table of edge cases.' },
];

/** Removes anything machine-specific from a recorded value. */
function sanitize<T>(v: T): T {
  const user = os.userInfo().username;
  let s = JSON.stringify(v);
  for (const h of [fs.realpathSync(home), home]) s = s.split(h).join('~/Library/Application Support/COGNITION');
  s = s.split(os.homedir()).join('~');
  s = s.split(os.hostname()).join('localhost');
  s = s.replace(new RegExp(user, 'gi'), 'user');
  return JSON.parse(s) as T;
}

async function main() {
  await waitHealthy();
  await signIn();
  const mem = await api('/api/settings');
  console.log(`Recording with ${model}; data dir is temporary (${path.basename(home)})`);
  void mem;
  for (const m of MEMORIES) await api('/api/memories', 'POST', { kind: 'semantic', ...m });
  await api('/api/memories/reindex', 'POST');
  // --replace <index> --prompt "<text>": re-record one scenario and splice it into the existing recording.
  const replace = opt('replace');
  if (replace !== undefined) {
    const prompt = opt('prompt') ?? SCENARIOS[Number(replace)].prompt;
    const one = await run(prompt, SCENARIOS[Number(replace)]?.decide);
    const plan = one.events.find((x) => x.e.type === 'plan.created');
    console.log(plan ? `  plan (${plan.e.source}): ${plan.e.steps.map((x: any) => `${x.tool} ${JSON.stringify(x.args)}`).join(' → ')}` : `  no plan: ${one.events.find((x) => x.e.type === 'plan.rejected')?.e.reason ?? 'not planned'}`);
    if (args.includes('--write')) {
      const file = path.join(root, 'site/src/demo/recording.json');
      const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
      existing.scenarios[Number(replace)] = sanitize(one);
      fs.writeFileSync(file, JSON.stringify(existing));
      console.log(`Replaced scenario ${replace} in ${path.relative(root, file)}`);
    }
    return;
  }
  const scenarios = [];
  for (const s of SCENARIOS) scenarios.push(await run(s.prompt, s.decide));
  const snap: Record<string, unknown> = {};
  for (const p of [
    '/api/session',
    '/api/conversations',
    '/api/cycles?limit=100',
    '/api/memories?status=all&limit=200',
    '/api/memories/conflicts',
    '/api/objectives',
    '/api/procedures',
    '/api/tools',
    '/api/tool-executions',
    '/api/models',
    '/api/settings',
    '/api/settings/public',
    '/api/lab/tasks',
    '/api/diagnostics',
    '/api/backups',
    '/api/guests',
    '/api/integrations/brain',
    '/api/voice/status',
    '/api/approvals',
  ]) {
    snap[p] = await api(p);
  }
  const memories = (snap['/api/memories?status=all&limit=200'] as { items: { id: string }[] }).items;
  for (const m of memories) snap[`/api/memories/${m.id}`] = await api(`/api/memories/${m.id}`);
  const out = { recordedAt: new Date().toISOString(), model, scenarios, snapshots: snap };
  const file = path.join(root, 'site/src/demo/recording.json');
  fs.writeFileSync(file, JSON.stringify(sanitize(out)));
  console.log(`Wrote ${path.relative(root, file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    stop();
    setTimeout(() => fs.rmSync(home, { recursive: true, force: true }), 1500).unref();
  });
