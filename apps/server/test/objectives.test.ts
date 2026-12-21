import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type Client, type Harness, ofType, startApp, types } from './helpers.ts';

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
const count = (sql: string, ...args: (string | number)[]) => (ws().db.prepare(sql).get(...args) as { n: number }).n;

describe('objective recovery and resume', () => {
  test('resuming after an interruption re-runs only the unfinished step', async () => {
    const conv = await o.conversation();
    const first = await o.run(conv, "What is today's date and what is 12 * 12?");
    assert.equal(first.events.at(-1)!.type, 'cycle.completed');
    const obj = ws().objectives.list().find((x) => x.cycleId === first.cycleId)!;
    assert.equal(obj.status, 'completed');
    assert.deepEqual(obj.steps.map((s) => [s.tool, s.status, s.attempts]), [
      ['clock.now', 'succeeded', 1],
      ['math.evaluate', 'succeeded', 1],
    ]);
    const [s1, s2] = obj.steps;
    assert.equal(count('SELECT COUNT(*) AS n FROM tool_executions WHERE step_id IN (?, ?)', s1.id, s2.id), 2);

    ws().db.prepare("UPDATE objectives SET status = 'active' WHERE id = ?").run(obj.id);
    ws().db.prepare("UPDATE plan_steps SET status = 'running', result = NULL WHERE id = ?").run(s2.id);
    ws().db.prepare("UPDATE tool_executions SET status = 'running' WHERE step_id = ?").run(s2.id);
    const rec = ws().recover();
    assert.equal(rec.objectives, 1);
    const interrupted = ws().objectives.get(obj.id)!;
    assert.equal(interrupted.status, 'interrupted');
    assert.deepEqual(interrupted.steps.map((s) => s.status), ['succeeded', 'failed']);

    const res = await o.post(`/api/objectives/${obj.id}/resume`);
    assert.equal(res.status, 200, res.body);
    const events = await o.events(res.json.cycleId);
    assert.equal(events.at(-1)!.type, 'cycle.completed');
    assert.equal(ofType(events, 'plan.created')[0].objectiveId, obj.id);
    assert.ok(!ofType(events, 'model.started').some((e) => e.purpose === 'plan'));
    assert.deepEqual(ofType(events, 'tool.started').map((e) => e.tool), ['math.evaluate']);
    assert.ok(ofType(events, 'step.updated').every((e) => e.stepId === s2.id));

    assert.equal(count("SELECT COUNT(*) AS n FROM tool_executions WHERE step_id = ? AND status = 'succeeded'", s1.id), 1);
    assert.equal(count('SELECT COUNT(*) AS n FROM tool_executions WHERE step_id = ?', s1.id), 1);
    assert.equal(count('SELECT COUNT(*) AS n FROM tool_executions WHERE step_id = ?', s2.id), 2);
    assert.equal(count("SELECT COUNT(*) AS n FROM tool_executions WHERE step_id = ? AND status = 'succeeded'", s2.id), 1);
    const done = ws().objectives.get(obj.id)!;
    assert.equal(done.status, 'completed');
    assert.equal(done.cycleId, res.json.cycleId);
    assert.deepEqual(done.steps.map((s) => [s.status, s.attempts]), [
      ['succeeded', 1],
      ['succeeded', 2],
    ]);
    assert.match(ws().getMessage(res.json.assistantMessage.id)!.content, /144/);
  });

  test('a step whose execution already succeeded is reused even if its step row was lost', async () => {
    const conv = await o.conversation();
    const first = await o.run(conv, 'What is 99 * 99?');
    const obj = ws().objectives.list().find((x) => x.cycleId === first.cycleId)!;
    const step = obj.steps[0];
    ws().db.prepare("UPDATE objectives SET status = 'interrupted' WHERE id = ?").run(obj.id);
    ws().db.prepare("UPDATE plan_steps SET status = 'failed' WHERE id = ?").run(step.id);
    const res = await o.post(`/api/objectives/${obj.id}/resume`);
    const events = await o.events(res.json.cycleId);
    assert.equal(events.at(-1)!.type, 'cycle.completed');
    assert.equal(count('SELECT COUNT(*) AS n FROM tool_executions WHERE step_id = ?', step.id), 1);
    assert.equal(ofType(events, 'cycle.completed')[0].usage.toolCalls, 0);
    assert.equal(ws().objectives.get(obj.id)!.status, 'completed');
  });
});

describe('objective transitions', () => {
  function makeObjective(conversationId: string) {
    return ws().objectives.create({ conversationId, cycleId: null, title: 'Compute 6 * 7', constraints: [], steps: [{ title: 'multiply', tool: 'math.evaluate', args: { expression: '6*7' } }] });
  }

  test('pause, resume and illegal transitions', async () => {
    const conv = await o.conversation();
    const obj = makeObjective(conv);
    assert.equal(obj.status, 'active');
    const p = await o.post(`/api/objectives/${obj.id}/pause`);
    assert.equal(p.status, 200);
    assert.equal(p.json.status, 'paused');
    assert.equal((await o.post(`/api/objectives/${obj.id}/pause`)).status, 200);
    const r = await o.post(`/api/objectives/${obj.id}/resume`);
    assert.equal(r.status, 200);
    const events = await o.events(r.json.cycleId);
    assert.equal(events.at(-1)!.type, 'cycle.completed');
    assert.ok(types(events).includes('tool.completed'));
    assert.equal(ws().objectives.get(obj.id)!.status, 'completed');
    for (const action of ['pause', 'cancel', 'resume']) {
      const x = await o.post(`/api/objectives/${obj.id}/${action}`);
      assert.equal(x.status, 409, action);
      assert.equal(x.json.error.code, 'invalid_transition');
    }
    assert.equal(ws().objectives.transition(obj.id, 'active'), false);
    assert.equal(ws().objectives.get(obj.id)!.status, 'completed');
  });

  test('cancel is terminal and cancels pending steps', async () => {
    const conv = await o.conversation();
    const obj = makeObjective(conv);
    const c = await o.post(`/api/objectives/${obj.id}/cancel`);
    assert.equal(c.status, 200);
    assert.equal(c.json.status, 'cancelled');
    assert.equal(c.json.steps[0].status, 'cancelled');
    assert.equal((await o.post(`/api/objectives/${obj.id}/resume`)).status, 409);
    assert.equal((await o.post(`/api/objectives/${obj.id}/pause`)).status, 409);
    assert.equal(ws().objectives.transition(obj.id, 'active'), false);
  });

  test('an interrupted objective cannot be paused but can be cancelled', async () => {
    const conv = await o.conversation();
    const obj = makeObjective(conv);
    assert.equal(ws().objectives.transition(obj.id, 'interrupted'), true);
    assert.equal((await o.post(`/api/objectives/${obj.id}/pause`)).status, 409);
    assert.equal((await o.post(`/api/objectives/${obj.id}/cancel`)).json.status, 'cancelled');
  });

  test('unknown objectives are 404 for every action', async () => {
    for (const action of ['pause', 'cancel', 'resume']) {
      const r = await o.post(`/api/objectives/obj_doesnotexist/${action}`);
      assert.equal(r.status, 404, action);
    }
  });

  test('resuming while the conversation is busy is rejected', async () => {
    const conv = await o.conversation();
    const obj = makeObjective(conv);
    await o.post(`/api/objectives/${obj.id}/pause`);
    const busy = await o.send(conv, 'Tell me a long story [[fixture:slow]]');
    const r = await o.post(`/api/objectives/${obj.id}/resume`);
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'busy');
    await o.post(`/api/cycles/${busy.cycleId}/cancel`);
    await o.events(busy.cycleId);
    assert.equal(ws().objectives.get(obj.id)!.status, 'paused');
  });
});
