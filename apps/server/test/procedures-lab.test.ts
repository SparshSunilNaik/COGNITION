import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { labTasks } from '../src/lab/tasks.ts';
import { type ProcedureDef, bindArgs, validateProcedureInput } from '../src/procedures/registry.ts';
import { type Client, type Harness, ofType, raw, startApp, waitFor } from './helpers.ts';

let h: Harness;
let o: Client;

before(async () => {
  h = await startApp();
  o = await h.owner();
});
after(async () => {
  await h.close();
});

const ws = () => h.app.workspaces.owner();

function def(over: Partial<ProcedureDef>): ProcedureDef {
  return {
    id: 'custom',
    version: 1,
    name: 'Custom',
    description: 'd',
    signature: '{}',
    input: {},
    required: [],
    outputDescription: 'o',
    preconditions: [],
    permissions: ['math.evaluate'],
    steps: [{ tool: 'math.evaluate', args: { expression: '1+1' } }],
    tests: [],
    failureBehaviour: 'stop',
    provenance: 'test',
    status: 'active',
    createdAt: Date.now(),
    ...over,
  };
}

describe('procedures', () => {
  test('built-in procedures are seeded active and their tests pass', async () => {
    const list = (await o.get('/api/procedures')).json as ProcedureDef[];
    assert.deepEqual(list.filter((p) => p.provenance === 'built-in').map((p) => [p.id, p.status]).sort(), [
      ['exact-arithmetic', 'active'],
      ['remember-fact', 'active'],
      ['weekday-in', 'active'],
    ]);
    const arith = await o.post('/api/procedures/exact-arithmetic/verify');
    assert.equal(arith.status, 200);
    assert.equal(arith.json.results.length, 2);
    assert.ok(arith.json.results.every((r: { ok: boolean }) => r.ok));
    assert.equal(arith.json.results[0].detail, 'result = 121932631112635269');
    const weekday = await o.post('/api/procedures/weekday-in/verify');
    assert.ok(weekday.json.results.every((r: { ok: boolean }) => r.ok));
    const remember = await o.post('/api/procedures/remember-fact/verify');
    assert.match(remember.json.skipped, /requires approval/);
    assert.equal(ws().memory.counts()['semantic.active'] ?? 0, 0);
    assert.equal((await o.post('/api/procedures/nope/verify')).status, 404);
    const runs = (await o.get('/api/procedures/exact-arithmetic/runs')).json;
    assert.equal(runs.length, 2);
    assert.ok(runs.every((r: { status: string }) => r.status === 'succeeded'));
  });

  test('a procedure using undeclared tools fails registration', () => {
    assert.throws(() => ws().procedures.register(def({ id: 'sneaky', permissions: ['math.evaluate'], steps: [{ tool: 'math.evaluate', args: {} }, { tool: 'files.write', args: { path: 'x', content: 'y' } }] })), /uses undeclared tools: files\.write/);
    assert.equal(ws().procedures.get('sneaky'), null);
  });

  test('a stored procedure tampered to use an undeclared tool is stopped at run time', async () => {
    ws().procedures.register(def({ id: 'tampered', tests: [{ input: {}, expectPath: 'result', matches: '^2$' }] }));
    assert.ok((await o.post('/api/procedures/tampered/verify')).json.results[0].ok);
    ws().db.prepare("UPDATE procedures SET steps = ? WHERE id = 'tampered'").run(JSON.stringify([{ tool: 'files.write', args: { path: 'pwn.txt', content: 'x' } }]));
    const r = await o.post('/api/procedures/tampered/verify');
    assert.equal(r.json.results[0].ok, false);
    assert.match(r.json.results[0].detail, /Undeclared tool files\.write/);
    assert.equal((ws().db.prepare("SELECT COUNT(*) AS n FROM tool_executions WHERE tool = 'files.write'").get() as { n: number }).n, 0);
  });

  test('proposeFromPlan creates an inactive, versioned procedure that the owner must activate', async () => {
    const steps = [
      { tool: 'clock.now', args: {} },
      { tool: 'math.evaluate', args: { expression: '2*21' } },
    ];
    assert.equal(ws().procedures.proposeFromPlan('Single step', [steps[0]], 'cyc_x'), null);
    const p = ws().procedures.proposeFromPlan('Check the date and multiply', steps, 'cyc_test')!;
    assert.equal(p.id, 'learned-check-the-date-and-multiply');
    assert.equal(p.status, 'proposed');
    assert.equal(p.version, 1);
    assert.deepEqual(p.permissions, ['clock.now', 'math.evaluate']);
    assert.equal(p.provenance, 'cycle:cyc_test');
    assert.equal(ws().procedures.get(p.id), null);
    assert.ok(!ws().procedures.active().some((x) => x.id === p.id));
    assert.equal(ws().procedures.get(p.id, 1)!.status, 'proposed');
    const v2 = ws().procedures.proposeFromPlan('Check the date and multiply', steps, 'cyc_test2')!;
    assert.equal(v2.version, 2);
    const act = await o.post(`/api/procedures/${p.id}/2/status`, { status: 'active' });
    assert.equal(act.status, 200);
    assert.equal(ws().procedures.get(p.id)!.version, 2);
    assert.ok(ws().procedures.active().some((x) => x.id === p.id));
    assert.equal((await o.post(`/api/procedures/${p.id}/9/status`, { status: 'active' })).status, 404);
    assert.equal((await o.post(`/api/procedures/${p.id}/2/status`, { status: 'proposed' })).status, 400);
    await o.post(`/api/procedures/${p.id}/2/status`, { status: 'retired' });
    assert.equal(ws().procedures.get(p.id), null);
  });

  test('a successful multi-step plan is proposed as a procedure during consolidation, never activated', async () => {
    const conv = await o.conversation();
    const { cycleId, events } = await o.run(conv, "What is today's date and what is 12 * 12?");
    const notes = ofType(events, 'consolidation.completed')[0].notes;
    assert.ok(notes.some((n) => /Proposed procedure/.test(n)), JSON.stringify(notes));
    const learned = ws().procedures.list(true).filter((p) => p.provenance === `cycle:${cycleId}`);
    assert.equal(learned.length, 1);
    assert.equal(learned[0].status, 'proposed');
    assert.deepEqual(learned[0].permissions, ['clock.now', 'math.evaluate']);
    assert.ok(!ws().procedures.active().some((p) => p.id === learned[0].id));
  });

  test('procedure input validation and argument binding', () => {
    const p = ws().procedures.get('weekday-in')!;
    assert.deepEqual(validateProcedureInput(p, { days: 3 }), { ok: true, value: { days: 3 } });
    assert.equal(validateProcedureInput(p, { days: '3' }).ok, false);
    assert.equal(validateProcedureInput(p, {}).ok, false);
    assert.equal(validateProcedureInput(p, { days: 1, extra: 1 }).ok, false);
    assert.equal(validateProcedureInput(p, [] as never).ok, false);
    assert.deepEqual(bindArgs({ days: '{{days}}', note: 'in {{days}} days' }, { days: 7 }), { days: 7, note: 'in 7 days' });
    assert.equal((bindArgs({ title: '{{fact}}' }, { fact: 'x'.repeat(300) }).title as string).length, 100);
  });
});

describe('laboratory (fixture mechanics only)', () => {
  const TASKS = ['recall-codename', 'math-large-product', 'constraint-retention', 'control-capital'];

  async function waitForRun(id: string) {
    let run: any = null;
    await waitFor(async () => {
      run = (await o.get(`/api/lab/runs/${id}`)).json;
      return run.status !== 'running';
    }, 60_000, 50);
    return run;
  }

  test('a fixture run over configs A–D completes, stores rows and is labelled as fixture', async () => {
    const ownerBefore = JSON.stringify([ws().memory.counts(), ws().listConversations().length]);
    const start = await o.post('/api/lab/runs', { configs: ['A', 'B', 'C', 'D'], tasks: TASKS, provider: 'fixture', model: 'fixture-reader' });
    assert.equal(start.status, 200, start.body);
    const id = start.json.id as string;
    const busy = await o.post('/api/lab/runs', { configs: ['A'], tasks: ['control-capital'], provider: 'fixture', model: 'fixture-reader' });
    assert.equal(busy.status, 409);
    const run = await waitForRun(id);
    assert.equal(run.status, 'completed', run.error);
    assert.equal(run.isFixture, true);
    assert.equal(run.provider, 'fixture');
    assert.deepEqual(run.config.tasks, TASKS);
    assert.equal(run.results.length, 16);
    assert.equal((h.app.systemDb.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE run_id = ?').get(id) as { n: number }).n, 16);
    for (const r of run.results) {
      assert.ok(TASKS.includes(r.taskId));
      assert.ok(['A', 'B', 'C', 'D'].includes(r.config));
      assert.equal(r.details.status, 'completed', `${r.taskId}/${r.config}: ${JSON.stringify(r.details.error)}`);
      assert.ok(r.latencyMs >= 0 && r.modelCalls >= 1);
    }
    assert.deepEqual(run.summary.map((s: { config: string }) => s.config), ['A', 'B', 'C', 'D']);
    for (const s of run.summary) {
      for (const k of ['label', 'n', 'successRate', 'errorRate', 'meanLatencyMs', 'medianLatencyMs', 'meanModelCalls', 'meanToolCalls', 'meanTokensIn', 'meanTokensOut', 'meanRetrievalMs', 'meanOverheadMs', 'retrievalRecall', 'byCategory']) assert.ok(k in s, `${s.config} missing ${k}`);
      assert.equal(s.n, 4);
      assert.equal(s.errorRate, 0);
      assert.equal(Object.values(s.byCategory as Record<string, { n: number }>).reduce((a, c) => a + c.n, 0), 4);
    }
    const byKey = new Map(run.results.map((r: any) => [`${r.taskId}/${r.config}`, r]));
    const get = (k: string) => byKey.get(k) as any;
    assert.equal(get('math-large-product/A').success, false);
    assert.equal(get('math-large-product/A').toolCalls, 0);
    assert.equal(get('math-large-product/C').success, true);
    assert.equal(get('math-large-product/D').success, true);
    assert.equal(get('recall-codename/A').retrievalRecall, null);
    for (const c of ['B', 'C', 'D']) {
      assert.equal(get(`recall-codename/${c}`).retrievalRecall, 1, c);
      assert.equal(get(`recall-codename/${c}`).success, true, c);
    }
    assert.equal(run.summary.find((s: any) => s.config === 'A').retrievalRecall, null);
    assert.equal(JSON.stringify([ws().memory.counts(), ws().listConversations().length]), ownerBefore);
    assert.ok((await o.get('/api/lab/runs')).json.some((r: { id: string; isFixture: boolean }) => r.id === id && r.isFixture));
  });

  test('progress is streamed and runs can be cancelled and deleted', async () => {
    const start = await o.post('/api/lab/runs', { configs: ['A', 'B', 'C', 'D'], provider: 'fixture', model: 'fixture-reader', repetitions: 2 });
    const id = start.json.id as string;
    const progress = raw(h.port, { path: `/api/lab/runs/${id}/events`, headers: { cookie: o.cookie, 'x-cognition-csrf': o.csrf } });
    await waitFor(async () => (await o.get(`/api/lab/runs/${id}`)).json.results.length >= 1, 10_000, 5);
    assert.equal((await o.post(`/api/lab/runs/${id}/cancel`)).json.cancelled, true);
    const run = await waitForRun(id);
    assert.equal(run.status, 'cancelled');
    const stream = await progress;
    assert.match(String(stream.headers['content-type']), /text\/event-stream/);
    const updates = stream.body.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert.ok(updates.length >= 2);
    assert.equal(updates.at(-1).status, 'cancelled');
    assert.equal(updates.at(-1).total, labTasks().length * 4 * 2);
    assert.ok(run.results.length < labTasks().length * 4 * 2);
    assert.equal((await o.post(`/api/lab/runs/${id}/cancel`)).json.cancelled, false);
    assert.equal((await o.del(`/api/lab/runs/${id}`)).json.deleted, true);
    assert.equal((await o.get(`/api/lab/runs/${id}`)).status, 404);
    assert.equal((h.app.systemDb.prepare('SELECT COUNT(*) AS n FROM lab_results WHERE run_id = ?').get(id) as { n: number }).n, 0);
  });

  test('unknown models and providers are rejected up front', async () => {
    const m = await o.post('/api/lab/runs', { configs: ['A'], provider: 'fixture', model: 'nope' });
    assert.equal(m.status, 400);
    assert.equal(m.json.error.code, 'model_not_found');
    const p = await o.post('/api/lab/runs', { configs: ['A'], provider: 'ollama', model: 'qwen3:4b' });
    assert.equal(p.status, 400);
    const bad = await o.post('/api/lab/runs', { configs: ['E'], provider: 'fixture', model: 'fixture-reader' });
    assert.equal(bad.status, 400);
    assert.ok(Array.isArray((await o.get('/api/lab/tasks')).json));
  });
});
