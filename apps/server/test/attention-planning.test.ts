import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { maybeCompress } from '../src/attention/compression.ts';
import { type HistoryMessage, TokenEstimator, assembleContext, extractConstraints, systemPrompt } from '../src/attention/working-memory.ts';
import { parsePlan, planSchema } from '../src/executive/planner.ts';
import { decideDepth } from '../src/kernel/depth.ts';
import { Workspace } from '../src/workspace.ts';
import { type Client, type Harness, ofType, startApp, tempDir, types } from './helpers.ts';

const est = (s: string) => new TokenEstimator().estimate(s);
const ALL = { memory: true, planning: true, tools: true, reflection: true, consolidation: true, compression: true, attention: true };

function longHistory(n: number, constraint?: string): HistoryMessage[] {
  const out: HistoryMessage[] = [];
  let seq = 1;
  if (constraint) out.push({ id: `m${seq}`, seq: seq++, role: 'user', content: constraint });
  for (let i = 0; i < n; i++) {
    out.push({ id: `m${seq}`, seq: seq++, role: i % 2 ? 'assistant' : 'user', content: `Message ${i}: ${'filler text about tidal energy and medieval bridges '.repeat(4)}` });
  }
  return out;
}

function baseInput(over: Partial<Parameters<typeof assembleContext>[0]> = {}): Parameters<typeof assembleContext>[0] {
  return {
    system: systemPrompt({ guest: false, tools: [] }),
    constraints: [],
    memories: [],
    toolResults: [],
    attachments: [],
    summary: null,
    history: [],
    current: 'Name three primary colours.',
    contextTokens: 2048,
    reserveOutput: 512,
    strategy: 'attention',
    estimate: est,
    ...over,
  };
}

describe('constraint extraction', () => {
  test('standing instructions are extracted, questions and ordinary statements are not', () => {
    assert.deepEqual(extractConstraints('Always answer in British English. What is the weather like?'), ['Always answer in British English.']);
    assert.deepEqual(extractConstraints('From now on, keep your answers under 30 words.'), ['From now on, keep your answers under 30 words.']);
    assert.deepEqual(extractConstraints("Never use the word 'basically'."), ["Never use the word 'basically'."]);
    assert.deepEqual(extractConstraints('Call me Sam.'), ['Call me Sam.']);
    assert.deepEqual(extractConstraints('Should I always do my homework first?'), []);
    assert.deepEqual(extractConstraints('I never liked jazz. The sky is blue.'), []);
    assert.deepEqual(extractConstraints('Only.'), []);
    const many = Array.from({ length: 8 }, (_, i) => `Always remember rule number ${i}.`).join(' ');
    assert.equal(extractConstraints(many).length, 5);
  });
});

describe('context assembly', () => {
  test('stays within the token budget and keeps the newest messages', () => {
    const history = longHistory(60);
    const ctx = assembleContext(baseInput({ history }));
    assert.equal(ctx.budget, 2048 - 512);
    assert.ok(ctx.tokens <= ctx.budget, `${ctx.tokens} > ${ctx.budget}`);
    assert.ok(ctx.messagesIncluded > 0 && ctx.messagesIncluded < history.length);
    assert.equal(ctx.messagesTotal, history.length);
    const included = ctx.messages.slice(1, -1).map((m) => m.content);
    assert.deepEqual(included, history.slice(-ctx.messagesIncluded).map((m) => m.content));
    assert.equal(ctx.messages[0].role, 'system');
    assert.deepEqual(ctx.messages.at(-1), { role: 'user', content: 'Name three primary colours.' });
    const excluded = ctx.items.filter((i) => i.kind === 'message' && !i.included);
    assert.equal(excluded.length, history.length - ctx.messagesIncluded);
    assert.ok(excluded.every((i) => i.reason === 'exceeds context budget'));
  });

  test('attention pins constraints that recency drops once history is long', () => {
    const constraint = "For the rest of this conversation, always end every answer with the word 'Roger.'";
    const history = longHistory(60, constraint);
    const att = assembleContext(baseInput({ history, constraints: [constraint], strategy: 'attention' }));
    assert.match(att.messages[0].content, /<constraints>[\s\S]*Roger[\s\S]*<\/constraints>/);
    assert.ok(att.items.some((i) => i.kind === 'constraints' && i.included));
    const rec = assembleContext(baseInput({ history, constraints: [constraint], strategy: 'recency' }));
    assert.doesNotMatch(rec.messages[0].content, /<constraints>/);
    assert.ok(!rec.messages.some((m) => m.content.includes('Roger')));
    assert.ok(rec.tokens <= rec.budget);
    const short = assembleContext(baseInput({ history: longHistory(2, constraint), constraints: [constraint], strategy: 'recency' }));
    assert.ok(short.messages.some((m) => m.content === constraint));
  });

  test('a fresh summary replaces covered history under attention; a stale one is ignored', () => {
    const history = longHistory(20);
    const summary = { version: 3, content: '- User likes bridges', coversUntilSeq: 15, stale: false };
    const ctx = assembleContext(baseInput({ history, summary }));
    assert.equal(ctx.summaryVersion, 3);
    assert.match(ctx.messages[0].content, /<conversation_summary>[\s\S]*User likes bridges/);
    assert.equal(ctx.messagesTotal, 20);
    assert.ok(ctx.messagesIncluded <= 5);
    const stale = assembleContext(baseInput({ history, summary: { ...summary, stale: true } }));
    assert.equal(stale.summaryVersion, null);
    assert.doesNotMatch(stale.messages[0].content, /User likes bridges/);
    const rec = assembleContext(baseInput({ history, summary, strategy: 'recency' }));
    assert.equal(rec.summaryVersion, null);
  });

  test('attachments that do not fit are excluded and reported', () => {
    const ctx = assembleContext(baseInput({ attachments: [{ name: 'small.txt', text: 'tiny' }, { name: 'huge.txt', text: 'x'.repeat(20_000) }] }));
    const small = ctx.items.find((i) => i.ref === 'small.txt')!;
    const huge = ctx.items.find((i) => i.ref === 'huge.txt')!;
    assert.equal(small.included, true);
    assert.equal(huge.included, false);
    assert.match(ctx.messages.at(-1)!.content, /<attachment>\nname: small.txt\ntiny\n<\/attachment>/);
    assert.ok(ctx.tokens <= ctx.budget);
  });
});

describe('summaries', () => {
  let ws: Workspace;
  let dir: string;
  before(() => {
    dir = tempDir();
    ws = new Workspace({ id: 'owner', kind: 'owner', file: path.join(dir, 's.db'), filesRoot: null, embedder: null });
  });
  after(() => {
    ws.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('latestSummary becomes stale when a covered message changes', () => {
    const conv = ws.createConversation({ title: 's' });
    const msgs = Array.from({ length: 6 }, (_, i) => ws.addMessage({ conversationId: conv.id, role: i % 2 ? 'assistant' : 'user', content: `message ${i}`, status: 'complete', cycleId: null }));
    const v = ws.addSummary(conv.id, '- summary', 4, 'extractive');
    assert.equal(v, 1);
    assert.equal(ws.latestSummary(conv.id)!.stale, false);
    ws.updateMessage(msgs[5].id, { content: 'edited after the summary window' });
    assert.equal(ws.latestSummary(conv.id)!.stale, false);
    ws.updateMessage(msgs[1].id, { content: 'edited inside the summary window' });
    const s = ws.latestSummary(conv.id)!;
    assert.equal(s.stale, true);
    assert.equal((ws.db.prepare('SELECT stale FROM summaries WHERE id = ?').get(s.id) as { stale: number }).stale, 1);
    ws.updateMessage(msgs[1].id, { content: 'message 1' });
    assert.equal(ws.latestSummary(conv.id)!.stale, true);
    assert.equal(ws.addSummary(conv.id, '- newer', 4, 'extractive'), 2);
    assert.equal(ws.latestSummary(conv.id)!.stale, false);
  });

  test('maybeCompress writes an extractive summary when no provider is available', async () => {
    const conv = ws.createConversation({ title: 'c' });
    for (let i = 0; i < 12; i++) ws.addMessage({ conversationId: conv.id, role: i % 2 ? 'assistant' : 'user', content: `Point ${i}. ${'detail '.repeat(60)}`, status: 'complete', cycleId: null });
    const r = await maybeCompress(ws, conv.id, { provider: null, model: 'x', contextTokens: 1024, estimate: est });
    assert.deepEqual(r, { version: 1, method: 'extractive' });
    const s = ws.latestSummary(conv.id)!;
    assert.equal(s.method, 'extractive');
    assert.equal(s.coversUntilSeq, 6);
    assert.match(s.content, /- User: Point 0\./);
    assert.equal(await maybeCompress(ws, conv.id, { provider: null, model: 'x', contextTokens: 1024, estimate: est }), null);
  });
});

describe('depth decision', () => {
  test('deterministic depth with clamping when subsystems are disabled', () => {
    assert.equal(decideDepth('hello!', 'auto', ALL).depth, 'direct');
    assert.equal(decideDepth('What is my favourite colour?', 'auto', ALL).depth, 'recall');
    assert.equal(decideDepth('What is 17 * 23?', 'auto', ALL).depth, 'deliberate');
    assert.equal(decideDepth('What day of the week is it today?', 'auto', ALL).depth, 'deliberate');
    assert.equal(decideDepth('remember that I like tea', 'auto', ALL).depth, 'deliberate');
    assert.equal(decideDepth('Why is the sky blue?', 'auto', ALL).depth, 'direct');
    assert.equal(decideDepth('What is 17 * 23?', 'auto', { ...ALL, planning: false }).depth, 'recall');
    assert.equal(decideDepth('What is 17 * 23?', 'auto', { ...ALL, planning: false, memory: false }).depth, 'direct');
    assert.equal(decideDepth('hello', 'deliberate', ALL).depth, 'deliberate');
    assert.equal(decideDepth('hello', 'recall', { ...ALL, memory: false }).depth, 'direct');
  });
});

describe('planner output parsing', () => {
  const allowed = new Set(['math.evaluate', 'clock.now', 'memory.remember']);

  test('rejects missing, malformed and schema-invalid plans', () => {
    assert.deepEqual(parsePlan('I would use the calculator', allowed, 5), { plan: null, error: 'Planner returned no JSON object', dropped: [] });
    assert.equal(parsePlan('{"goal": "x", "steps": [', allowed, 5).error, 'Planner returned no JSON object');
    assert.equal(parsePlan('{"goal": "x", "steps": [}', allowed, 5).error, 'Planner returned malformed JSON');
    assert.match(parsePlan('{"goal": "x", "steps": "not-a-list"}', allowed, 5).error!, /failed validation/);
    assert.match(parsePlan('{"goal": "x", "steps": [{"title": "t"}]}', allowed, 5).error!, /failed validation/);
    assert.match(parsePlan(`{"goal": "x", "steps": ${JSON.stringify(Array.from({ length: 21 }, () => ({ tool: 'clock.now' })))}}`, allowed, 5).error!, /failed validation/);
  });

  test('drops unknown tools, skips "none", dedupes, caps steps and strips code fences', () => {
    const raw = '```json\n' + JSON.stringify({
      goal: 'Compute things',
      steps: [
        { title: 'a', tool: 'math.evaluate', args: { expression: '1+1' } },
        { title: 'dup', tool: 'math.evaluate', args: { expression: '1+1' } },
        { title: 'shell', tool: 'shell.exec', args: { cmd: 'rm -rf /' } },
        { title: 'nothing', tool: 'none', args: {} },
        { tool: 'clock.now' },
        { title: 'b', tool: 'math.evaluate', args: { expression: '2+2' } },
        { title: 'c', tool: 'math.evaluate', args: { expression: '3+3' } },
      ],
    }) + '\n```';
    const r = parsePlan(raw, allowed, 3);
    assert.deepEqual(r.dropped, ['shell.exec']);
    assert.equal(r.plan!.goal, 'Compute things');
    assert.deepEqual(
      r.plan!.steps.map((s) => [s.title, s.tool, s.args]),
      [
        ['a', 'math.evaluate', { expression: '1+1' }],
        ['clock.now', 'clock.now', {}],
        ['b', 'math.evaluate', { expression: '2+2' }],
      ],
    );
    assert.equal(parsePlan('{"steps": []}', allowed, 3).plan!.goal, 'Answer the request');
  });

  test('plan schema restricts tools to the allowed set and the step cap', () => {
    const s = planSchema(['math.evaluate'], 4) as any;
    assert.deepEqual(s.properties.steps.items.properties.tool.enum, ['math.evaluate']);
    assert.equal(s.properties.steps.maxItems, 4);
    assert.deepEqual((planSchema([], 2) as any).properties.steps.items.properties.tool.enum, ['none']);
  });
});

describe('planning and working memory in live cycles', () => {
  let h: Harness;
  let o: Client;
  before(async () => {
    h = await startApp();
    o = await h.owner();
  });
  after(async () => {
    await h.close();
  });

  test('an invalid plan is rejected with plan.rejected and the cycle still answers', async () => {
    const conv = await o.conversation();
    const { events, assistantMessage } = await o.run(conv, 'What is 2 + 2? [[fixture:invalid-plan]]');
    const rejected = ofType(events, 'plan.rejected');
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason, /no JSON object|malformed|validation/);
    assert.ok(!types(events).includes('plan.created'));
    assert.ok(!types(events).includes('tool.started'));
    assert.equal(events.at(-1)!.type, 'cycle.completed');
    const msg = h.app.workspaces.owner().getMessage(assistantMessage.id)!;
    assert.equal(msg.status, 'complete');
    assert.match(msg.content, /Fixture response to: What is 2 \+ 2\?/);
  });

  test('constraints are pinned per conversation, enforced by reflection with one bounded retry, and can be deactivated', async () => {
    const conv = await o.conversation();
    const first = await o.run(conv, "From now on, always end every answer with 'Roger.'");
    assert.deepEqual(ofType(first.events, 'constraints.updated')[0].constraints, ["From now on, always end every answer with 'Roger.'"]);
    const second = await o.run(conv, 'Name a primary colour');
    assert.ok(ofType(second.events, 'constraints.updated').length === 1);
    const ev = ofType(second.events, 'evaluation.completed')[0];
    assert.equal(ev.retried, true);
    assert.ok(ev.checks.some((c) => c.name === 'required closing'));
    assert.ok(ofType(second.events, 'message.reset').some((e) => /Reflection/.test(e.reason)));
    assert.ok(ofType(second.events, 'model.started').some((e) => e.purpose === 'retry'));
    assert.ok(ofType(second.events, 'model.started').length <= 2);
    const d = await o.get(`/api/conversations/${conv}`);
    assert.equal(d.json.constraints.length, 1);
    const p = await o.patch(`/api/constraints/${d.json.constraints[0].id}`, { active: false });
    assert.equal(p.status, 200);
    const third = await o.run(conv, 'Name another primary colour');
    assert.equal(ofType(third.events, 'constraints.updated').length, 0);
    assert.equal((await o.patch('/api/constraints/con_nope', { active: false })).status, 404);
    const other = await o.conversation();
    const fourth = await o.run(other, 'Name a primary colour');
    assert.equal(ofType(fourth.events, 'constraints.updated').length, 0);
  });
});
