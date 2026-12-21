import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { ApprovalDTO } from '@cognition/contracts';
import { resolveInside } from '../src/tools/builtin.ts';
import type { GatewayHooks, ToolContext } from '../src/tools/gateway.ts';
import { MathError, evaluateExpression } from '../src/tools/math.ts';
import { type Client, type Harness, ofType, startApp, tempDir, waitFor } from './helpers.ts';

describe('math evaluator', () => {
  const ev = (s: string) => evaluateExpression(s).result;

  test('integer arithmetic is exact at any size', () => {
    assert.deepEqual(evaluateExpression('123456789*987654321'), { result: '121932631112635269', exact: true });
    assert.equal(ev('2^64'), '18446744073709551616');
    assert.equal(ev('48271 * 65537 - 1234'), '3163535293');
    assert.equal(ev('7^23'), '27368747340080916343');
    assert.equal(ev('99999999999999999999 + 1'), '100000000000000000000');
  });

  test('precedence, associativity and unary minus', () => {
    assert.equal(ev('2+3*4'), '14');
    assert.equal(ev('(2+3)*4'), '20');
    assert.equal(ev('10-2-3'), '5');
    assert.equal(ev('2^3^2'), '512');
    assert.equal(ev('-2^2'), '-4');
    assert.equal(ev('(-2)^2'), '4');
    assert.equal(ev('2*-3'), '-6');
    assert.equal(ev('--5'), '5');
    assert.equal(ev('+7'), '7');
    assert.equal(ev('100/8/5'), '2.5');
    assert.equal(ev('7/2'), '3.5');
    assert.equal(ev('10 % 3'), '1');
    assert.equal(ev('2^-1'), '0.5');
    assert.equal(ev('0.1+0.2'), '0.3');
    assert.equal(ev('1e3 + 1'), '1001');
    assert.equal(ev('3 × 4 ÷ 2 − 1'), '5');
    assert.equal(ev('2**10'), '1024');
    assert.equal(ev('sqrt(16) + max(1, 5, 3) + abs(-2)'), '11');
    assert.equal(ev('round(pi * 100)'), '314');
    assert.deepEqual(evaluateExpression('1/3'), { result: '0.333333333333333', exact: false });
  });

  test('division by zero and malformed input raise MathError', () => {
    for (const [src, msg] of [
      ['1/0', /Division by zero/],
      ['5 % 0', /Division by zero/],
      ['', /end of expression/],
      ['1+', /end of expression/],
      ['(1+2', /closing parenthesis/],
      ['1 2', /Unexpected/],
      ['2^5000', /Exponent too large/],
      ['9^4000', /too large to display/],
      ['1e400', /not a finite number/],
      ['sqrt 4', /needs parentheses/],
      ['1'.repeat(501), /too long/],
    ] as const) {
      assert.throws(() => evaluateExpression(src), (e: unknown) => e instanceof MathError && msg.test((e as Error).message), src);
    }
  });

  test('identifiers outside the whitelist are rejected, including prototype names', () => {
    for (const src of ['process', 'x + 1', 'constructor', 'constructor(1)+1', '__proto__', '__proto__(1)', 'eval(1)', 'Math.PI', 'require("fs")', 'globalThis', 'this', 'hasOwnProperty(1)', 'valueOf()', 'toString()', 'process.exit(1)', '1; process']) {
      assert.throws(() => evaluateExpression(src), MathError, src);
    }
  });
});

describe('tool gateway', () => {
  let h: Harness;
  let o: Client;
  let root: string;
  let outside: string;
  const noHooks: GatewayHooks = { onApprovalRequested: () => {}, onApprovalResolved: () => {}, onStarted: () => {} };

  function ctx(over: Partial<ToolContext> = {}): ToolContext {
    const ws = h.app.workspaces.owner();
    return { db: ws.db, principal: 'owner', workspaceId: ws.id, cycleId: null, signal: AbortSignal.timeout(5_000), services: { ...h.app.servicesFor(ws), memory: ws.memory, retriever: ws.retriever }, userText: '', ...over };
  }
  const exec = (tool: string, args: unknown, c: Partial<ToolContext> = {}, autoApprove = false) => h.app.gateway.execute({ tool, args }, ctx(c), noHooks, { approvalTimeoutMs: 5_000, autoApprove });

  before(async () => {
    h = await startApp();
    o = await h.owner();
    root = path.join(h.home, 'files');
    outside = tempDir('cognition-outside-');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'hello notes');
    fs.mkdirSync(path.join(root, 'sub'));
    fs.symlinkSync(outside, path.join(root, 'link'));
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
  });
  after(async () => {
    await h.close();
    fs.rmSync(outside, { recursive: true, force: true });
  });

  test('files.read reads inside the sandbox', async () => {
    const r = await exec('files.read', { path: 'notes.txt' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.output, { path: 'notes.txt', bytes: 11, text: 'hello notes' });
    const l = await exec('files.list', {});
    assert.equal(l.ok, true);
    assert.ok((l.output as { files: { name: string }[] }).files.some((f) => f.name === 'notes.txt'));
  });

  test('path traversal, absolute paths, symlink escapes and NUL bytes are rejected', async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ['files.read', { path: '../owner.token' }, 'path_outside_sandbox'],
      ['files.read', { path: 'sub/../../system.db' }, 'path_outside_sandbox'],
      ['files.read', { path: '/etc/passwd' }, 'path_outside_sandbox'],
      ['files.read', { path: path.join(outside, 'secret.txt') }, 'path_outside_sandbox'],
      ['files.read', { path: 'C:\\Windows\\win.ini' }, 'path_outside_sandbox'],
      ['files.read', { path: 'link/secret.txt' }, 'path_outside_sandbox'],
      ['files.read', { path: 'leak.txt' }, 'path_outside_sandbox'],
      ['files.read', { path: 'notes.txt\0.png' }, 'invalid_path'],
      ['files.read', { path: '   ' }, 'invalid_path'],
      ['files.list', { dir: '..' }, 'path_outside_sandbox'],
      ['files.list', { dir: 'link' }, 'path_outside_sandbox'],
    ];
    for (const [tool, args, code] of cases) {
      const r = await exec(tool, args);
      assert.equal(r.ok, false, JSON.stringify(args));
      assert.equal(r.error?.code, code, JSON.stringify(args));
      assert.ok(!JSON.stringify(r).includes('TOP SECRET'));
    }
    assert.throws(() => resolveInside(root, '../x'), { code: 'path_outside_sandbox' });
    assert.equal(resolveInside(root, 'sub/new.txt'), path.join(fs.realpathSync(root), 'sub', 'new.txt'));
  });

  test('files.write stays inside the sandbox even through symlinked directories', async () => {
    const ok = await exec('files.write', { path: 'sub/new.txt', content: 'fresh' }, {}, true);
    assert.equal(ok.ok, true);
    assert.equal(fs.readFileSync(path.join(root, 'sub', 'new.txt'), 'utf8'), 'fresh');
    for (const p of ['../escape.txt', 'link/pwn.txt', 'link/../../escape2.txt']) {
      const r = await exec('files.write', { path: p, content: 'pwned' }, {}, true);
      assert.equal(r.ok, false, p);
      assert.equal(r.error?.code, 'path_outside_sandbox', p);
    }
    assert.deepEqual(fs.readdirSync(outside), ['secret.txt']);
    assert.ok(!fs.existsSync(path.join(h.home, 'escape.txt')));
  });

  test('policy checks fail closed: unknown, forbidden, disabled and invalid arguments', async () => {
    assert.equal((await exec('shell.exec', { cmd: 'ls' })).error?.code, 'unknown_tool');
    assert.equal((await exec('files.read', { path: 'notes.txt' }, { principal: 'guest', services: {} })).error?.code, 'forbidden');
    assert.equal((await exec('brain.search', { query: 'x' }, { principal: 'guest', services: {} })).error?.code, 'forbidden');
    assert.equal((await exec('math.evaluate', { expression: '1+1', extra: true })).error?.code, 'invalid_args');
    assert.equal((await exec('files.read', { path: 'notes.txt' }, { services: {} })).error?.code, 'unavailable');
    const bad = await exec('math.evaluate', { expression: 'constructor(1)+1' });
    assert.equal(bad.ok, false);
    assert.match(bad.summary, /Unknown symbol/);
    h.app.settings.update({ tools: { 'math.evaluate': false } });
    try {
      assert.equal((await exec('math.evaluate', { expression: '1+1' })).error?.code, 'disabled');
      const tools = await o.get('/api/tools');
      assert.equal(tools.json.find((t: any) => t.name === 'math.evaluate').enabled, false);
    } finally {
      h.app.settings.update({ tools: { 'math.evaluate': true } });
    }
    assert.equal((await exec('math.evaluate', { expression: '1+1' })).ok, true);
  });

  test('a completed execution with the same idempotency key is reused, not repeated', async () => {
    const c = ctx();
    const key = `test-key-${Date.now()}`;
    const first = await h.app.gateway.execute({ tool: 'math.evaluate', args: { expression: '6*7' }, idempotencyKey: key }, c, noHooks, { approvalTimeoutMs: 1000 });
    const second = await h.app.gateway.execute({ tool: 'math.evaluate', args: { expression: '6*7' }, idempotencyKey: key }, c, noHooks, { approvalTimeoutMs: 1000 });
    assert.equal(first.reused, false);
    assert.equal(second.reused, true);
    assert.equal(second.executionId, first.executionId);
    assert.deepEqual(second.output, first.output);
    assert.equal((c.db.prepare('SELECT COUNT(*) AS n FROM tool_executions WHERE idempotency_key = ?').get(key) as { n: number }).n, 1);
  });

  test('approval-gated tools need an active cycle', async () => {
    const r = await exec('memory.remember', { title: 't', content: 'c' });
    assert.equal(r.error?.code, 'approval_unavailable');
  });
});

describe('approval flow', () => {
  let h: Harness;
  let o: Client;
  before(async () => {
    h = await startApp();
    o = await h.owner();
  });
  after(async () => {
    await h.close();
  });

  const semantic = () => h.app.workspaces.owner().memory.list({ status: 'all', kind: 'semantic', limit: 500 }).items;

  test('approve: the memory is stored with user provenance; repeat and unknown decisions are rejected', async () => {
    const conv = await o.conversation();
    const { cycleId, assistantMessage } = await o.send(conv, 'remember that my favourite colour is teal');
    const pre = await o.events(cycleId, { until: (e) => e.type === 'approval.requested' });
    const approval = ofType(pre, 'approval.requested')[0].approval as ApprovalDTO;
    assert.equal(approval.tool, 'memory.remember');
    assert.equal(approval.status, 'pending');
    assert.equal(approval.risk, 'write');
    assert.match(approval.reason, /my favourite colour is teal/);
    const ws = h.app.workspaces.owner();
    assert.equal((ws.db.prepare('SELECT status FROM cycles WHERE id = ?').get(cycleId) as { status: string }).status, 'awaiting_approval');
    assert.deepEqual((await o.get('/api/approvals')).json.map((a: ApprovalDTO) => a.id), [approval.id]);
    assert.deepEqual((await o.get(`/api/conversations/${conv}`)).json.pendingApprovals.map((a: ApprovalDTO) => a.id), [approval.id]);
    assert.ok(!semantic().some((m) => /teal/.test(m.content)));

    const d = await o.post(`/api/approvals/${approval.id}`, { decision: 'approve' });
    assert.equal(d.status, 200);
    assert.deepEqual(d.json, { ok: true, status: 'approved' });
    const rest = await o.events(cycleId, { after: pre.at(-1)!.seq });
    assert.ok(ofType(rest, 'approval.resolved').some((e) => e.decision === 'approved'));
    assert.ok(ofType(rest, 'step.updated').some((e) => e.status === 'succeeded'));
    assert.equal(rest.at(-1)!.type, 'cycle.completed');

    const stored = semantic().filter((m) => m.content === 'my favourite colour is teal');
    assert.equal(stored.length, 1);
    assert.equal(stored[0].status, 'active');
    assert.equal(stored[0].source, 'user');
    assert.equal(stored[0].origin, 'observed');
    assert.equal(stored[0].cycleId, cycleId);
    assert.ok(stored[0].evidence.some((e) => e.note === 'approved by user'));
    assert.equal(ws.getMessage(assistantMessage.id)!.meta.tools?.[0]?.ok, true);
    assert.equal((ws.db.prepare("SELECT COUNT(*) AS n FROM tool_executions WHERE cycle_id = ? AND tool = 'memory.remember' AND status = 'succeeded'").get(cycleId) as { n: number }).n, 1);

    const again = await o.post(`/api/approvals/${approval.id}`, { decision: 'deny' });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'already_decided');
    assert.equal((await o.post('/api/approvals/apr_doesnotexist', { decision: 'approve' })).status, 404);
    assert.equal((await o.post(`/api/approvals/${approval.id}`, { decision: 'maybe' })).status, 400);
  });

  test('deny: the step is denied, nothing about the fact is stored, and the answer claims no save', async () => {
    const conv = await o.conversation();
    const { cycleId, assistantMessage } = await o.send(conv, 'remember that my bicycle is green');
    const pre = await o.events(cycleId, { until: (e) => e.type === 'approval.requested' });
    const approval = ofType(pre, 'approval.requested')[0].approval as ApprovalDTO;
    assert.equal((await o.post(`/api/approvals/${approval.id}`, { decision: 'deny' })).json.status, 'denied');
    const rest = await o.events(cycleId, { after: pre.at(-1)!.seq });
    assert.ok(ofType(rest, 'approval.resolved').some((e) => e.decision === 'denied'));
    assert.ok(ofType(rest, 'step.updated').some((e) => e.status === 'denied'));
    assert.equal(rest.at(-1)!.type, 'cycle.completed');
    const evaluation = ofType(rest, 'evaluation.completed')[0];
    assert.notEqual(evaluation.verdict, 'pass');
    assert.ok(evaluation.checks.some((c) => c.name === 'acknowledges failed steps' && !c.ok));
    const consolidation = ofType(rest, 'consolidation.completed')[0];
    assert.equal(consolidation.promoted, 0);
    assert.ok(consolidation.notes.some((n) => /not approved/.test(n)));

    const ws = h.app.workspaces.owner();
    const everything = ws.memory.export().memories;
    assert.ok(!everything.some((m) => /bicycle/i.test(`${m.title} ${m.content} ${m.situation ?? ''}`)), JSON.stringify(everything.map((m) => m.content)));
    const search = await ws.retriever.search('what colour is my bicycle', { includePending: true });
    assert.equal(search.candidates.filter((c) => /bicycle/i.test(c.memory.content)).length, 0);
    const answer = ws.getMessage(assistantMessage.id)!.content;
    assert.doesNotMatch(answer, /\b(saved|stored|remembered)\b/i);
    const step = ws.objectives.list().find((x) => x.cycleId === cycleId)!.steps[0];
    assert.equal(step.status, 'denied');
    assert.equal((ws.db.prepare("SELECT COUNT(*) AS n FROM tool_executions WHERE cycle_id = ? AND tool = 'memory.remember'").get(cycleId) as { n: number }).n, 0);
  });

  test('an unanswered approval expires after approvalTimeoutMs and can no longer be decided', async () => {
    const ws = h.app.workspaces.owner();
    const conv = ws.createConversation({ title: 'timeout' });
    const started = h.app.kernel.start(ws, {
      conversationId: conv.id,
      content: 'remember that my umbrella is yellow',
      attachments: [],
      depth: 'auto',
      provider: 'fixture',
      model: 'fixture-reader',
      overrides: { budget: { approvalTimeoutMs: 150 } },
    });
    const events = await o.events(started.cycleId);
    const requested = ofType(events, 'approval.requested')[0].approval as ApprovalDTO;
    assert.ok(requested.expiresAt - requested.createdAt === 150);
    assert.ok(ofType(events, 'approval.resolved').some((e) => e.decision === 'expired'));
    assert.ok(ofType(events, 'step.updated').some((e) => e.status === 'failed'));
    assert.equal(events.at(-1)!.type, 'cycle.completed');
    assert.equal((ws.db.prepare('SELECT status FROM approvals WHERE id = ?').get(requested.id) as { status: string }).status, 'expired');
    const late = await o.post(`/api/approvals/${requested.id}`, { decision: 'approve' });
    assert.equal(late.status, 409);
    assert.ok(!ws.memory.export().memories.some((m) => /umbrella/.test(m.content)));
  });

  test('cancelling while awaiting approval expires the approval and cancels the cycle', async () => {
    const conv = await o.conversation();
    const { cycleId } = await o.send(conv, 'remember that my hat is red');
    const pre = await o.events(cycleId, { until: (e) => e.type === 'approval.requested' });
    const approval = ofType(pre, 'approval.requested')[0].approval as ApprovalDTO;
    assert.equal((await o.post(`/api/cycles/${cycleId}/cancel`)).json.cancelled, true);
    const rest = await o.events(cycleId, { after: pre.at(-1)!.seq });
    assert.equal(rest.at(-1)!.type, 'cycle.cancelled');
    const ws = h.app.workspaces.owner();
    await waitFor(() => (ws.db.prepare('SELECT status FROM approvals WHERE id = ?').get(approval.id) as { status: string }).status === 'expired');
    assert.equal((await o.post(`/api/approvals/${approval.id}`, { decision: 'approve' })).status, 409);
    const obj = ws.objectives.list().find((x) => x.cycleId === cycleId)!;
    assert.equal(obj.status, 'interrupted');
    assert.equal(obj.steps[0].status, 'cancelled');
  });
});
