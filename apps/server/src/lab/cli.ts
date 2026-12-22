/**
 * Headless laboratory runner. Drives a RUNNING COGNITION server through its authenticated API,
 * so results appear in Architect → Laboratory as well.
 *
 *   node apps/server/src/lab/cli.ts --provider ollama --model qwen3:4b --configs A,B,C,D [--tasks t1,t2] [--reps 1] [--seed 2099] [--json out.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.ts';

const args = process.argv.slice(2);
const opt = (name: string, def?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const config = loadConfig();
const base = `http://${config.host}:${config.port}`;

async function main() {
  const secret = fs.readFileSync(path.join(config.home, 'owner.token'), 'utf8').trim();
  const claim = await fetch(`${base}/api/auth/claim-code`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } }).catch(() => null);
  if (!claim?.ok) throw new Error(`COGNITION is not running on ${base}. Start it first (npm start).`);
  const { url } = (await claim.json()) as { url: string };
  const r = await fetch(url, { redirect: 'manual' });
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  // The request key is delivered only in the sign-in redirect's fragment.
  const key = (r.headers.get('location') ?? '').split('#k=')[1];
  if (!key) throw new Error(r.headers.get('location')?.includes('auth=locked') ? 'COGNITION is locked by a guest session. Unlock it with the passphrase first.' : 'Sign-in failed.');
  const headers = { cookie, 'content-type': 'application/json', 'x-cognition-csrf': key, origin: base };
  const body = {
    provider: opt('provider', 'ollama'),
    model: opt('model'),
    configs: (opt('configs', 'A,B,C,D') ?? '').split(','),
    tasks: opt('tasks')?.split(','),
    repetitions: Number(opt('reps', '1')),
    seed: Number(opt('seed', '2099')),
  };
  if (!body.model) throw new Error('--model is required');
  const start = await fetch(`${base}/api/lab/runs`, { method: 'POST', headers, body: JSON.stringify(body) });
  const started = (await start.json()) as { id?: string; error?: { message: string } };
  if (!start.ok || !started.id) throw new Error(started.error?.message ?? `HTTP ${start.status}`);
  console.log(`Laboratory run ${started.id} started (${body.provider}/${body.model}, configs ${body.configs.join(',')})`);
  let last = '';
  for (;;) {
    await new Promise((res) => setTimeout(res, 3000));
    const run = (await (await fetch(`${base}/api/lab/runs/${started.id}`, { headers })).json()) as {
      status: string;
      progress: { done: number; total: number; current: string | null } | null;
      summary: Record<string, unknown>[];
      results: unknown[];
    };
    const line = run.progress ? `${run.progress.done}/${run.progress.total} ${run.progress.current ?? ''}` : run.status;
    if (line !== last) console.log(`  ${line}`);
    last = line;
    if (run.status !== 'running') {
      console.table(
        run.summary.map((s) => ({
          config: s.config,
          success: `${Math.round((s.successRate as number) * 100)}%`,
          n: s.n,
          'median ms': s.medianLatencyMs,
          'model calls': s.meanModelCalls,
          'tool calls': s.meanToolCalls,
          recall: s.retrievalRecall,
          'overhead ms': s.meanOverheadMs,
        })),
      );
      const out = opt('json');
      if (out) fs.writeFileSync(out, JSON.stringify(run, null, 2));
      console.log(`Run ${run.status}.`);
      return;
    }
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
