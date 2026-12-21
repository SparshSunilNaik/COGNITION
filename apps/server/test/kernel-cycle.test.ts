import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { CycleEvent } from '@cognition/contracts';
import { Workspace } from '../src/workspace.ts';
import { type Client, type Harness, ofType, startApp, tempDir, types, waitFor } from './helpers.ts';

let h: Harness;
let o: Client;

before(async () => {
  h = await startApp();
  o = await h.owner();
});
after(async () => {
  await h.close();
});

function indexOf(events: CycleEvent[], pred: (e: CycleEvent) => boolean): number {
  const i = events.findIndex(pred);
  assert.ok(i >= 0, `expected event not found in ${types(events).join(',')}`);
  return i;
}

function assertOrdered(events: CycleEvent[], preds: ((e: CycleEvent) => boolean)[]) {
  const idx = preds.map((p) => indexOf(events, p));
  for (let i = 1; i < idx.length; i++) assert.ok(idx[i - 1] < idx[i], `event order violated at step ${i}: ${types(events).join(',')}`);
}

const is = (t: string, extra: (e: any) => boolean = () => true) => (e: CycleEvent) => e.type === t && extra(e);

function assertWellFormed(events: CycleEvent[], cycleId: string) {
  assert.equal(events[0].type, 'cycle.started');
  events.forEach((e, i) => {
    assert.equal(e.cycleId, cycleId);
    assert.equal(e.seq, i + 1, 'seq must be contiguous from 1');
  });
  const terminals = events.filter((e) => ['cycle.completed', 'cycle.failed', 'cycle.cancelled'].includes(e.type));
  assert.equal(terminals.length, 1);
  assert.equal(events.at(-1), terminals[0]);
}

function visibleText(events: CycleEvent[]): string {
  const lastReset = events.map((e) => e.type).lastIndexOf('message.reset');
  return ofType(events.slice(lastReset + 1), 'message.delta')
    .map((e) => e.text)
    .join('');
}

function cycleRow(cycleId: string) {
  return h.app.workspaces.owner().db.prepare('SELECT * FROM cycles WHERE id = ?').get(cycleId) as Record<string, any>;
}

describe('cognitive state transitions', () => {
  test('direct depth: greeting runs one model call without retrieval or planning', async () => {
    const conv = await o.conversation();
    const { cycleId, events, assistantMessage, userMessage } = await o.run(conv, 'hello');
    assertWellFormed(events, cycleId);
    assert.equal(ofType(events, 'depth.decided')[0].depth, 'direct');
    assert.ok(!types(events).includes('memory.retrieved'));
    assert.ok(!types(events).includes('plan.created'));
    assertOrdered(events, [
      is('cycle.started'),
      is('depth.decided'),
      is('context.assembled'),
      is('model.started', (e) => e.purpose === 'respond'),
      is('message.delta'),
      is('model.completed'),
      is('evaluation.completed'),
      is('consolidation.completed'),
      is('message.completed', (e) => e.status === 'complete'),
      is('cycle.completed'),
    ]);
    assert.equal(ofType(events, 'model.started').length, 1);
    const row = cycleRow(cycleId);
    assert.equal(row.status, 'completed');
    assert.equal(row.depth, 'direct');
    assert.ok(row.ended_at >= row.started_at);
    assert.equal(JSON.parse(row.usage).modelCalls, 1);
    const ws = h.app.workspaces.owner();
    assert.equal(ws.getMessage(userMessage.id)!.status, 'complete');
    assert.equal(ws.getMessage(assistantMessage.id)!.status, 'complete');
  });

  test('recall depth: memory retrieval precedes context assembly', async () => {
    const conv = await o.conversation();
    const { cycleId, events } = await o.run(conv, 'What is my favourite colour?');
    assertWellFormed(events, cycleId);
    assert.equal(ofType(events, 'depth.decided')[0].depth, 'recall');
    assertOrdered(events, [is('depth.decided'), is('memory.retrieved'), is('context.assembled'), is('model.started'), is('cycle.completed')]);
    assert.ok(!types(events).includes('plan.created'));
    assert.equal(cycleRow(cycleId).depth, 'recall');
  });

  test('deliberate depth (rule-based plan): unambiguous arithmetic is planned without a model call', async () => {
    const conv = await o.conversation();
    const { cycleId, events, assistantMessage } = await o.run(conv, 'What is 17 * 23?');
    assertWellFormed(events, cycleId);
    assert.equal(ofType(events, 'depth.decided')[0].depth, 'deliberate');
    assert.equal(ofType(events, 'model.started').filter((e) => e.purpose === 'plan').length, 0);
    assert.equal(ofType(events, 'plan.created')[0].source, 'rules');
    assertOrdered(events, [
      is('depth.decided'),
      is('plan.created'),
      is('step.updated', (e) => e.status === 'running'),
      is('tool.started', (e) => e.tool === 'math.evaluate'),
      is('tool.completed', (e) => e.ok === true),
      is('step.updated', (e) => e.status === 'succeeded'),
      is('context.assembled'),
      is('model.started', (e) => e.purpose === 'respond'),
      is('evaluation.completed', (e) => e.verdict === 'pass'),
      is('cycle.completed'),
    ]);
    const msg = h.app.workspaces.owner().getMessage(assistantMessage.id)!;
    assert.match(msg.content, /391/);
    assert.equal(msg.meta.depth, 'deliberate');
    assert.deepEqual(msg.meta.tools?.map((t) => [t.tool, t.ok]), [['math.evaluate', true]]);
    const usage = ofType(events, 'cycle.completed')[0].usage;
    assert.equal(usage.modelCalls, 1);
    assert.equal(usage.toolCalls, 1);
  });

  test('deliberate depth (model plan): plan, tool step and response happen in order', async () => {
    const conv = await o.conversation();
    const { cycleId, events, assistantMessage } = await o.run(conv, 'Please work this out step by step: 12 * 7 - 9 eggs remain?');
    assertWellFormed(events, cycleId);
    assert.equal(ofType(events, 'depth.decided')[0].depth, 'deliberate');
    assertOrdered(events, [
      is('depth.decided'),
      is('model.started', (e) => e.purpose === 'plan'),
      is('model.completed', (e) => e.purpose === 'plan'),
      is('plan.created', (e) => e.source === 'model'),
      is('tool.started', (e) => e.tool === 'math.evaluate'),
      is('tool.completed', (e) => e.ok === true),
      is('context.assembled'),
      is('model.started', (e) => e.purpose === 'respond'),
      is('cycle.completed'),
    ]);
    assert.match(h.app.workspaces.owner().getMessage(assistantMessage.id)!.content, /75/);
    const usage = ofType(events, 'cycle.completed')[0].usage;
    assert.equal(usage.modelCalls, 2);
    assert.equal(usage.toolCalls, 1);
  });

  test('cycle detail persists non-ephemeral events and the context record', async () => {
    const conv = await o.conversation();
    const { cycleId } = await o.run(conv, 'hello there');
    const d = await o.get(`/api/cycles/${cycleId}`);
    assert.equal(d.status, 200);
    assert.equal(d.json.status, 'completed');
    assert.equal(d.json.live, false);
    const persisted: string[] = d.json.events.map((e: CycleEvent) => e.type);
    assert.ok(!persisted.includes('message.delta'));
    assert.ok(!persisted.includes('model.reasoning'));
    assert.equal(persisted[0], 'cycle.started');
    assert.equal(persisted.at(-1), 'cycle.completed');
    assert.ok(d.json.context && Array.isArray(d.json.context.items));
    const list = await o.get(`/api/cycles?conversationId=${conv}`);
    assert.deepEqual(
      list.json.map((c: any) => [c.id, c.status]),
      [[cycleId, 'completed']],
    );
  });

  test('Workspace.recover marks in-flight work interrupted and expires approvals', () => {
    const dir = tempDir();
    const ws = new Workspace({ id: 'owner', kind: 'owner', file: path.join(dir, 'w.db'), filesRoot: null, embedder: null });
    try {
      const conv = ws.createConversation({ title: 't' });
      const t = Date.now();
      ws.db
        .prepare("INSERT INTO cycles (id, conversation_id, status, subsystems, budget, started_at) VALUES ('cyc_a', ?, 'running', '{}', '{}', ?), ('cyc_b', ?, 'awaiting_approval', '{}', '{}', ?), ('cyc_c', ?, 'completed', '{}', '{}', ?)")
        .run(conv.id, t, conv.id, t, conv.id, t);
      const streaming = ws.addMessage({ conversationId: conv.id, role: 'assistant', content: 'partial', status: 'streaming', cycleId: 'cyc_a' });
      const done = ws.addMessage({ conversationId: conv.id, role: 'assistant', content: 'done', status: 'complete', cycleId: 'cyc_c' });
      ws.db.prepare("INSERT INTO approvals (id, cycle_id, tool, args, reason, risk, status, created_at, expires_at) VALUES ('apr_1', 'cyc_b', 'memory.remember', '{}', 'r', 'write', 'pending', ?, ?)").run(t, t + 60_000);
      ws.db.prepare("INSERT INTO tool_executions (id, cycle_id, tool, args, status, started_at) VALUES ('exe_1', 'cyc_a', 'math.evaluate', '{}', 'running', ?)").run(t);
      const obj = ws.objectives.create({ conversationId: conv.id, cycleId: 'cyc_a', title: 'goal', constraints: [], steps: [{ title: 's', tool: 'math.evaluate', args: { expression: '1+1' } }] });
      ws.objectives.updateStep(obj.steps[0].id, { status: 'running' });

      const r = ws.recover();
      assert.deepEqual(r, { cycles: 2, messages: 1, approvals: 1, objectives: 1 });
      assert.equal(ws.getMessage(streaming.id)!.status, 'interrupted');
      assert.equal(ws.getMessage(streaming.id)!.content, 'partial');
      assert.equal(ws.getMessage(done.id)!.status, 'complete');
      const statuses = Object.fromEntries((ws.db.prepare('SELECT id, status FROM cycles').all() as { id: string; status: string }[]).map((x) => [x.id, x.status]));
      assert.deepEqual(statuses, { cyc_a: 'interrupted', cyc_b: 'interrupted', cyc_c: 'completed' });
      assert.equal((ws.db.prepare("SELECT status FROM approvals WHERE id = 'apr_1'").get() as { status: string }).status, 'expired');
      assert.equal((ws.db.prepare("SELECT status FROM tool_executions WHERE id = 'exe_1'").get() as { status: string }).status, 'failed');
      const o2 = ws.objectives.get(obj.id)!;
      assert.equal(o2.status, 'interrupted');
      assert.equal(o2.steps[0].status, 'failed');
      assert.deepEqual(ws.recover(), { cycles: 0, messages: 0, approvals: 0, objectives: 0 });
    } finally {
      ws.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('streaming', () => {
  test('deltas concatenate exactly to the persisted assistant message', async () => {
    const conv = await o.conversation();
    const { events, assistantMessage } = await o.run(conv, 'Please describe the sea in a sentence');
    const text = visibleText(events);
    assert.ok(text.length > 0);
    const persisted = h.app.workspaces.owner().getMessage(assistantMessage.id)!;
    assert.equal(persisted.content, text);
    assert.equal(ofType(events, 'message.delta').every((e) => e.messageId === assistantMessage.id), true);
  });

  test('SSE replay with ?after= and Last-Event-ID for a finished cycle (memory and database)', async () => {
    const conv = await o.conversation();
    const { cycleId, events } = await o.run(conv, 'hello friend');
    const k = 3;
    const replay = await o.events(cycleId, { after: k });
    assert.deepEqual(replay, events.filter((e) => e.seq > k));
    const viaHeader = await o.events(cycleId, { lastEventId: k });
    assert.deepEqual(viaHeader.map((e) => e.seq), replay.map((e) => e.seq));

    (h.app.kernel as unknown as { live: Map<string, unknown> }).live.delete(cycleId);
    const fromDb = await o.events(cycleId, { after: k });
    assert.ok(fromDb.length > 0);
    assert.ok(fromDb.every((e) => e.seq > k));
    assert.ok(!fromDb.some((e) => e.type === 'message.delta'));
    assert.deepEqual(
      fromDb.map((e) => e.seq),
      events.filter((e) => e.seq > k && e.type !== 'message.delta' && e.type !== 'model.reasoning').map((e) => e.seq),
    );
    assert.equal(fromDb.at(-1)!.type, 'cycle.completed');
  });

  test('SSE replay with ?after= for a live cycle resumes contiguously', async () => {
    const conv = await o.conversation();
    const { cycleId } = await o.send(conv, 'Tell me a long story [[fixture:slow]]');
    let deltas = 0;
    const first = await o.events(cycleId, { until: (e) => e.type === 'message.delta' && ++deltas === 2 });
    const k = first.at(-1)!.seq;
    const second = await o.events(cycleId, { after: k, until: (e) => e.type === 'message.delta' });
    assert.equal(second[0].seq, k + 1);
    second.forEach((e, i) => assert.equal(e.seq, k + 1 + i));
    assert.equal((await o.post(`/api/cycles/${cycleId}/cancel`)).json.cancelled, true);
    const rest = await o.events(cycleId, { after: second.at(-1)!.seq });
    assert.equal(rest.at(-1)!.type, 'cycle.cancelled');
  });

  test('message.reset discards leaked reasoning; no </think> text is ever persisted', async () => {
    const conv = await o.conversation();
    const { events, assistantMessage } = await o.run(conv, 'Tell me a fact [[fixture:leak]]');
    assert.ok(types(events).includes('message.reset'));
    const persisted = h.app.workspaces.owner().getMessage(assistantMessage.id)!.content;
    assert.equal(persisted, visibleText(events));
    assert.ok(!persisted.includes('</think>'));
    assert.ok(!persisted.includes('private musing'));
    assert.match(persisted, /Fixture response to: Tell me a fact/);
  });

  test('message.reset immediately clears leaked text already flushed to the database', async () => {
    const ws = h.app.workspaces.owner();
    const conv = ws.createConversation({ title: 'leak' });
    const started = h.app.kernel.start(ws, { conversationId: conv.id, content: 'Tell me a fact [[fixture:leak]]', attachments: [], depth: 'direct', provider: 'fixture', model: 'fixture-reader' });
    const atReset: string[] = [];
    let finished = false;
    h.app.kernel.subscribe(ws, started.cycleId, 0, (e) => {
      if (e.type === 'message.reset') atReset.push(ws.getMessage(started.assistantMessage.id)!.content);
      if (e.type === 'cycle.completed') finished = true;
    });
    await waitFor(() => finished);
    assert.equal(atReset.length, 1);
    assert.ok(!atReset[0].includes('priv'), `leaked text was still persisted at reset: ${JSON.stringify(atReset[0])}`);
  });
});

describe('cancellation and budgets', () => {
  test('cancel during streaming ends the cycle quickly and keeps the partial text', async () => {
    const conv = await o.conversation();
    const { cycleId, assistantMessage } = await o.send(conv, 'Tell me a long story [[fixture:slow]]');
    let deltas = 0;
    const pre = await o.events(cycleId, { until: (e) => e.type === 'message.delta' && ++deltas === 3 });
    const t0 = Date.now();
    const c = await o.post(`/api/cycles/${cycleId}/cancel`);
    assert.equal(c.status, 200);
    assert.equal(c.json.cancelled, true);
    const rest = await o.events(cycleId, { after: pre.at(-1)!.seq, timeoutMs: 2_000 });
    assert.ok(Date.now() - t0 < 2_000);
    const all = [...pre, ...rest];
    const cancelled = ofType(all, 'cycle.cancelled')[0];
    assert.ok(cancelled);
    assert.equal(cancelled.reason, 'Stopped by user');
    assert.ok(ofType(all, 'message.completed').some((e) => e.status === 'cancelled'));
    const msg = h.app.workspaces.owner().getMessage(assistantMessage.id)!;
    assert.equal(msg.status, 'cancelled');
    assert.ok(msg.content.length > 0);
    assert.equal(msg.content, visibleText(all));
    assert.equal(cycleRow(cycleId).status, 'cancelled');
    assert.equal((await o.post(`/api/cycles/${cycleId}/cancel`)).json.cancelled, false);
    const next = await o.run(conv, 'hello');
    assert.equal(next.events.at(-1)!.type, 'cycle.completed');
  });

  test('deadline budget override fails the cycle with code "deadline"', async () => {
    const ws = h.app.workspaces.owner();
    const conv = ws.createConversation({ title: 'deadline' });
    const t0 = Date.now();
    const r = await h.app.kernel.runToCompletion(ws, {
      conversationId: conv.id,
      content: 'Tell me a long story [[fixture:slow]]',
      attachments: [],
      depth: 'direct',
      provider: 'fixture',
      model: 'fixture-reader',
      overrides: { budget: { deadlineMs: 300 } },
    });
    assert.ok(Date.now() - t0 < 2_000);
    assert.equal(r.status, 'failed');
    assert.equal(r.error?.code, 'deadline');
    assert.match(r.error!.message, /longer than/);
    assert.equal(cycleRow(r.cycleId).status, 'failed');
    assert.equal(JSON.parse(cycleRow(r.cycleId).error).code, 'deadline');
    const msgs = ws.messages(conv.id);
    assert.equal(msgs[1].status, 'error');
    assert.equal(msgs[1].meta.error?.code, 'deadline');
  });

  test('model-call budget is enforced', async () => {
    const ws = h.app.workspaces.owner();
    const conv = ws.createConversation({ title: 'budget' });
    const r = await h.app.kernel.runToCompletion(ws, {
      conversationId: conv.id,
      content: 'Please work this out step by step: 12 * 12 apples?',
      attachments: [],
      depth: 'auto',
      provider: 'fixture',
      model: 'fixture-reader',
      overrides: { budget: { maxModelCalls: 1 } },
    });
    // The model planner needs two calls (plan + respond); with a budget of one it is skipped.
    assert.equal(r.status, 'completed');
    assert.equal(r.usage.modelCalls, 1);
    assert.equal(r.toolOutcomes.length, 0);
  });
});

describe('provider errors', () => {
  test('unreachable provider fails the cycle with a user-readable message', async () => {
    const conv = await o.conversation();
    const { cycleId, events, assistantMessage } = await o.run(conv, 'hi [[fixture:unreachable]]');
    const failed = ofType(events, 'cycle.failed')[0];
    assert.equal(failed.error.code, 'provider_unreachable');
    assert.match(failed.error.message, /isn[’']t reachable/);
    assert.doesNotMatch(failed.error.message, /\bat \S+:\d+|Error:/);
    const msg = h.app.workspaces.owner().getMessage(assistantMessage.id)!;
    assert.equal(msg.status, 'error');
    assert.equal(msg.meta.error?.code, 'provider_unreachable');
    assert.equal(cycleRow(cycleId).status, 'failed');
  });

  test('provider HTTP error fails the cycle with a readable message', async () => {
    const conv = await o.conversation();
    const { events } = await o.run(conv, 'hi [[fixture:error]]');
    const failed = ofType(events, 'cycle.failed')[0];
    assert.equal(failed.error.code, 'provider_http_error');
    assert.match(failed.error.message, /returned an error: fixture: simulated provider failure/);
  });

  test('unknown model fails with model_not_found; unknown provider is rejected with 400', async () => {
    const conv = await o.conversation();
    const { events } = await o.run(conv, 'hello', { model: 'no-such-model' });
    const failed = ofType(events, 'cycle.failed')[0];
    assert.equal(failed.error.code, 'provider_model_not_found');
    assert.match(failed.error.message, /“no-such-model” isn[’']t installed/);
    const conv2 = await o.conversation();
    const r = await o.post(`/api/conversations/${conv2}/messages`, { content: 'hello', provider: 'nope' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'provider_unavailable');
  });

  test('a second message while a cycle is active is rejected with 409', async () => {
    const conv = await o.conversation();
    const { cycleId } = await o.send(conv, 'Tell me a long story [[fixture:slow]]');
    const r = await o.post(`/api/conversations/${conv}/messages`, { content: 'are you there?' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'busy');
    await o.post(`/api/cycles/${cycleId}/cancel`);
    await o.events(cycleId);
    const msgs = h.app.workspaces.owner().messages(conv);
    assert.equal(msgs.length, 2);
    assert.ok(!msgs.some((m) => m.content === 'are you there?'));
  });

  test('message endpoint answers 202 Accepted with the new cycle', async () => {
    const conv = await o.conversation();
    const r = await o.post(`/api/conversations/${conv}/messages`, { content: 'hello' });
    assert.equal(r.status, 202);
    assert.match(r.json.cycleId, /^cyc_/);
    await o.events(r.json.cycleId);
  });
});

describe('concurrency', () => {
  test('three conversations streaming simultaneously all complete with their own answers', async () => {
    const prompts = ['What is 6 * 7?', 'hello there', 'What is 1234 * 5678?'];
    const convs = await Promise.all(prompts.map(() => o.conversation()));
    const started = await Promise.all(convs.map((c, i) => o.send(c, prompts[i])));
    const results = await Promise.all(started.map((s) => o.events(s.cycleId)));
    const ws = h.app.workspaces.owner();
    results.forEach((events, i) => {
      assert.equal(events.at(-1)!.type, 'cycle.completed', `conversation ${i}`);
      assertWellFormed(events, started[i].cycleId);
      const msg = ws.getMessage(started[i].assistantMessage.id)!;
      assert.equal(msg.content, visibleText(events));
      assert.equal(msg.conversationId, convs[i]);
    });
    assert.match(ws.getMessage(started[0].assistantMessage.id)!.content, /\b42\b/);
    assert.match(ws.getMessage(started[1].assistantMessage.id)!.content, /Fixture response to: hello there/);
    assert.match(ws.getMessage(started[2].assistantMessage.id)!.content, /7006652/);
    assert.equal(new Set(started.map((s) => s.cycleId)).size, 3);
    for (const c of convs) assert.equal(ws.messages(c).length, 2);
  });
});
