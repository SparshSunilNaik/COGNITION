import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';
import type { ApprovalDTO } from '@cognition/contracts';
import { Client, type Harness, claimCode, ofType, raw, startApp, waitFor } from './helpers.ts';

const PASS = 'correct horse battery staple';

let h: Harness;
let owner: Client;
const ids = {
  conv: '',
  liveConv: '',
  mem: '',
  cycle: '',
  liveCycle: '',
  approval: '',
  objective: '',
  constraint: '',
  conflict: '',
};

before(async () => {
  h = await startApp();
  owner = await h.owner();
  ids.conv = await owner.conversation('Owner private conversation');
  const run = await owner.run(ids.conv, 'From now on, always answer in British English. What is 21 * 2?');
  ids.cycle = run.cycleId;
  ids.objective = h.app.workspaces.owner().objectives.list().find((x) => x.cycleId === run.cycleId)!.id;
  ids.constraint = h.app.workspaces.owner().activeConstraints(ids.conv)[0].id;
  ids.mem = (await owner.post('/api/memories', { title: 'Thesis codename', content: 'The codename of my thesis project is HALCYON-7.' })).json.memory.id;
  await owner.post('/api/memories', { title: 'Office', content: 'My office is in Building 4' });
  await owner.post('/api/memories', { title: 'Office', content: 'My office is in Building 9' });
  ids.conflict = h.app.workspaces.owner().memory.conflicts()[0].id;
  ids.liveConv = await owner.conversation('Owner pending approval');
  const pending = await owner.send(ids.liveConv, 'remember that my cat is called Miso');
  ids.liveCycle = pending.cycleId;
  const ev = await owner.events(pending.cycleId, { until: (e) => e.type === 'approval.requested' });
  ids.approval = (ofType(ev, 'approval.requested')[0].approval as ApprovalDTO).id;
});

after(async () => {
  (h.app.auth as unknown as { unlockAttempts: number[] }).unlockAttempts = [];
  // Decide in-process so teardown never depends on a (possibly revoked) client session.
  h.app.gateway.decide(h.app.workspaces.owner().db, ids.approval, 'deny');
  await h.close();
});

async function enterGuest(c: Client): Promise<{ oldCookie: string; space: string }> {
  const oldCookie = c.cookie;
  const r = await c.post('/api/guest/enter', { passphrase: PASS });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json.principal, 'guest');
  c.adopt(r);
  const s = await c.get('/api/session');
  assert.equal(s.json.principal, 'guest');
  return { oldCookie, space: s.json.guestSpace };
}

describe('guest mode', () => {
  let g1: Client;
  let g2: Client;
  let space1 = '';
  let space2 = '';

  test('entering guest mode requires a passphrase to be set first', async () => {
    const r = await owner.post('/api/guest/enter', {});
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'passphrase_required');
    assert.equal((await owner.get('/api/settings')).status, 200);
  });

  test('entering guest mode revokes every owner session and locks sign-in', async () => {
    g1 = await h.owner();
    const { oldCookie, space } = await enterGuest(g1);
    space1 = space;
    assert.match(space1, /^gst_[a-z0-9]+$/);
    assert.ok(fs.existsSync(h.app.workspaces.guestFile(space1)));
    const stale = await raw(h.port, { path: '/api/conversations', headers: { cookie: oldCookie } });
    assert.equal(stale.status, 401);
    // The owner's session in another browser ends too…
    assert.equal((await owner.get('/api/settings')).status, 401);
    // …and relaunching the app (a fresh sign-in link) cannot create a new owner session.
    const code = await claimCode(h);
    const claim = await raw(h.port, { path: `/auth/claim?code=${encodeURIComponent(code)}` });
    assert.equal(claim.status, 302);
    assert.equal(claim.headers.location, '/?auth=locked');
    assert.equal(claim.headers['set-cookie'], undefined);
    assert.equal((await raw(h.port, { path: '/api/session' })).json.locked, true);
  });

  test('listings never include owner data', async () => {
    assert.deepEqual((await g1.get('/api/conversations')).json, []);
    assert.deepEqual((await g1.get('/api/objectives')).json, []);
    assert.deepEqual((await g1.get('/api/cycles')).json, []);
    assert.deepEqual((await g1.get('/api/approvals')).json, []);
    assert.deepEqual((await g1.get('/api/tool-executions')).json, []);
    assert.deepEqual((await g1.get('/api/memories/conflicts')).json, []);
    assert.equal((await g1.get('/api/memories?status=all')).json.total, 0);
    assert.equal((await g1.get(`/api/memories?q=${encodeURIComponent('HALCYON thesis codename')}`)).json.total, 0);
    assert.equal((await g1.get('/api/memories/export')).json.memories.length, 0);
    assert.equal((await g1.get(`/api/cycles?conversationId=${ids.conv}`)).json.length, 0);
  });

  test('direct access to owner ids is 404 for every verb', async () => {
    const attempts: [string, string, unknown?][] = [
      ['GET', `/api/conversations/${ids.conv}`],
      ['PATCH', `/api/conversations/${ids.conv}`, { title: 'pwned' }],
      ['DELETE', `/api/conversations/${ids.conv}`],
      ['POST', `/api/conversations/${ids.conv}/messages`, { content: 'hi' }],
      ['GET', `/api/memories/${ids.mem}`],
      ['PATCH', `/api/memories/${ids.mem}`, { content: 'pwned' }],
      ['DELETE', `/api/memories/${ids.mem}`],
      ['GET', `/api/cycles/${ids.cycle}`],
      ['GET', `/api/cycles/${ids.cycle}/events`],
      ['GET', `/api/cycles/${ids.liveCycle}/events`],
      ['POST', `/api/approvals/${ids.approval}`, { decision: 'approve' }],
      ['POST', `/api/objectives/${ids.objective}/pause`],
      ['POST', `/api/objectives/${ids.objective}/cancel`],
      ['POST', `/api/objectives/${ids.objective}/resume`],
      ['PATCH', `/api/constraints/${ids.constraint}`, { active: false }],
      ['POST', `/api/memories/conflicts/${ids.conflict}/resolve`, { keep: 'a' }],
    ];
    for (const [method, p, body] of attempts) {
      const r = await g1.req(method, p, body);
      assert.equal(r.status, 404, `${method} ${p} → ${r.status} ${r.body}`);
      assert.ok(!/HALCYON|Owner private|Miso/.test(r.body), `${method} ${p} leaked owner data`);
    }
    const cancel = await g1.post(`/api/cycles/${ids.liveCycle}/cancel`);
    assert.deepEqual(cancel.json, { cancelled: false });

    const ws = h.app.workspaces.owner();
    assert.equal(ws.getConversation(ids.conv)!.title, 'Owner private conversation');
    assert.equal(ws.memory.get(ids.mem)!.content, 'The codename of my thesis project is HALCYON-7.');
    assert.equal((ws.db.prepare('SELECT status FROM approvals WHERE id = ?').get(ids.approval) as { status: string }).status, 'pending');
    assert.equal(h.app.kernel.activeCycleFor(ids.liveConv), ids.liveCycle);
    assert.equal(ws.objectives.get(ids.objective)!.status, 'completed');
    assert.equal(ws.activeConstraints(ids.conv).length, 1);
  });

  test('owner-only routes are forbidden to guests', async () => {
    const routes: [string, string, unknown?][] = [
      ['GET', '/api/settings'],
      ['PATCH', '/api/settings', { temperature: 1 }],
      ['GET', '/api/lab/tasks'],
      ['GET', '/api/lab/runs'],
      ['POST', '/api/lab/runs', { configs: ['A'], provider: 'fixture', model: 'fixture-reader' }],
      ['GET', '/api/lab/runs/lab_x'],
      ['GET', '/api/diagnostics'],
      ['GET', '/api/backups'],
      ['POST', '/api/backups'],
      ['POST', '/api/backups/backup-x/verify'],
      ['POST', '/api/memories/import', { format: 'cognition.memories', memories: [] }],
      ['GET', '/api/guests'],
      ['DELETE', `/api/guests/${space1}`],
      ['POST', '/api/auth/passphrase', { passphrase: 'new passphrase 123' }],
      ['POST', '/api/guest/enter', { passphrase: PASS }],
      ['GET', '/api/integrations/brain'],
      ['POST', '/api/integrations/brain/test'],
      ['POST', '/api/procedures/exact-arithmetic/1/status', { status: 'retired' }],
    ];
    for (const [method, p, body] of routes) {
      const r = await g1.req(method, p, body);
      assert.equal(r.status, 403, `${method} ${p} → ${r.status}`);
      assert.equal(r.json.error.code, 'forbidden');
    }
    assert.equal(h.app.settings.get().temperature, 0.6);
  });

  test('guest tools exclude files and Universal Brain, even when the planner proposes them', async () => {
    const tools = (await g1.get('/api/tools')).json.map((t: { name: string }) => t.name) as string[];
    assert.ok(!tools.some((t) => t.startsWith('files.')));
    assert.ok(!tools.includes('brain.search'));
    assert.ok(tools.includes('math.evaluate') && tools.includes('memory.remember'));
    const ownerTools = h.app.gateway.visible({ services: h.app.servicesFor(h.app.workspaces.owner()), principal: 'owner' }).map((t) => t.name);
    assert.ok(ownerTools.includes('files.read') && ownerTools.includes('brain.search'));

    const conv = await g1.conversation();
    const { events } = await g1.run(conv, 'Please list my files');
    assert.ok(ofType(events, 'plan.rejected').some((e) => /files\.list/.test(e.reason)));
    assert.ok(!ofType(events, 'tool.started').some((e) => e.tool.startsWith('files.')));
    assert.equal(events.at(-1)!.type, 'cycle.completed');
  });

  test('guest cycles never retrieve owner memories', async () => {
    const conv = await g1.conversation();
    const { events, assistantMessage } = await g1.run(conv, 'What is the codename of my thesis project?');
    assert.deepEqual(ofType(events, 'memory.retrieved')[0].hits, []);
    const msg = (await g1.get(`/api/conversations/${conv}`)).json.messages.find((m: { id: string }) => m.id === assistantMessage.id);
    assert.doesNotMatch(msg.content, /HALCYON/);
    const m = await g1.post('/api/memories', { title: 'Guest note', content: 'The guest likes origami cranes.' });
    assert.equal(m.json.memory.retention, 'session');
    assert.equal(h.app.workspaces.owner().memory.export().memories.some((x) => /origami/.test(x.content)), false);
  });

  test('two guest sessions are isolated from each other', async () => {
    // Only one guest session is offered at a time through the UI; isolation between guest spaces
    // is still enforced by the server, so a second space is created directly here.
    space2 = h.app.auth.newGuestSpace();
    h.app.workspaces.guest(space2);
    const s2 = h.app.auth.createSession('guest', space2);
    g2 = new Client(h, `cognition_session=${s2.token}`, s2.session.csrf);
    assert.notEqual(space1, space2);
    const c1 = (await g1.get('/api/conversations')).json as { id: string }[];
    assert.ok(c1.length > 0);
    assert.deepEqual((await g2.get('/api/conversations')).json, []);
    assert.equal((await g2.get(`/api/conversations/${c1[0].id}`)).status, 404);
    const mem1 = (await g1.get('/api/memories')).json.items[0].id;
    assert.equal((await g2.get(`/api/memories/${mem1}`)).status, 404);
    assert.equal((await g2.get(`/api/memories?q=origami`)).json.total, 0);
    const g1Cycle = (await g1.get('/api/cycles')).json[0].id;
    assert.equal((await g2.get(`/api/cycles/${g1Cycle}/events`)).status, 404);
    const g2conv = await g2.conversation('g2 only');
    assert.equal((await g1.get(`/api/conversations/${g2conv}`)).status, 404);
  });

  test('exit: wrong passphrase is refused; correct passphrase restores the owner and deletes the guest file', async () => {
    const conv = await g1.conversation();
    const live = await g1.send(conv, 'Tell me a long story [[fixture:slow]]');
    await g1.events(live.cycleId, { until: (e) => e.type === 'message.delta' });

    const wrong = await g1.post('/api/guest/exit', { passphrase: 'not the passphrase' });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.json.error.code, 'wrong_passphrase');
    const file = h.app.workspaces.guestFile(space1);
    assert.ok(fs.existsSync(file));
    const guestCookie = g1.cookie;
    const ok = await g1.post('/api/guest/exit', { passphrase: PASS });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.principal, 'owner');
    g1.adopt(ok);
    for (const f of [file, `${file}-wal`, `${file}-shm`]) assert.ok(!fs.existsSync(f), `${f} still exists`);
    assert.equal((await raw(h.port, { path: '/api/conversations', headers: { cookie: guestCookie } })).status, 401);
    assert.equal((await g1.get('/api/settings')).status, 200);
    assert.ok(((await g1.get('/api/conversations')).json as { id: string }[]).some((c) => c.id === ids.conv));
    assert.ok(!h.app.auth.guestSpaces().some((s) => s.id === space1));
    await waitFor(() => h.app.kernel.activeCycleFor(conv) === null, 3_000);
    assert.equal((await raw(h.port, { path: '/api/session' })).json.locked, false);
  });

  test('clear wipes the guest workspace, even with a response streaming', async () => {
    const conv = await g2.conversation('to be wiped');
    await g2.post('/api/memories', { title: 'Wipe me', content: 'Ephemeral guest fact about kites.' });
    const live = await g2.send(conv, 'Tell me a long story [[fixture:slow]]');
    await g2.events(live.cycleId, { until: (e) => e.type === 'message.delta' });
    const oldCookie = g2.cookie;
    const oldFile = h.app.workspaces.guestFile(space2);
    const r = await g2.post('/api/guest/clear');
    assert.equal(r.status, 200);
    assert.equal(r.json.principal, 'guest');
    g2.adopt(r);
    const s = await g2.get('/api/session');
    assert.notEqual(s.json.guestSpace, space2);
    space2 = s.json.guestSpace;
    assert.ok(!fs.existsSync(oldFile));
    assert.equal((await raw(h.port, { path: '/api/conversations', headers: { cookie: oldCookie } })).status, 401);
    assert.deepEqual((await g2.get('/api/conversations')).json, []);
    assert.equal((await g2.get('/api/memories?status=all')).json.total, 0);
    await waitFor(() => h.app.kernel.activeCycleFor(conv) === null, 3_000);
    const fresh = await g2.conversation();
    const after = await g2.run(fresh, 'hello');
    assert.equal(after.events.at(-1)!.type, 'cycle.completed');
  });

  test('exit is rate limited after five attempts', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await g2.post('/api/guest/exit', { passphrase: `wrong guess ${i}` });
      assert.equal(r.status, 403, `attempt ${i + 1}`);
    }
    const limited = await g2.post('/api/guest/exit', { passphrase: PASS });
    assert.equal(limited.status, 429);
    assert.equal(limited.json.error.code, 'rate_limited');
    assert.equal((await g2.get('/api/session')).json.principal, 'guest');
  });

  test('the owner can list and delete guest spaces, revoking their sessions', async () => {
    const list = (await g1.get('/api/guests')).json as { id: string; sessions: number }[];
    const entry = list.find((x) => x.id === space2)!;
    assert.equal(entry.sessions, 1);
    const file = h.app.workspaces.guestFile(space2);
    assert.equal((await g1.del(`/api/guests/${space2}`)).status, 200);
    assert.equal((await g2.get('/api/conversations')).status, 401);
    assert.ok(!fs.existsSync(file));
    assert.equal((await g1.del('/api/guests/bad.id')).status, 404);
  });

  test('the owner workspace is intact after all guest activity', async () => {
    const ws = h.app.workspaces.owner();
    assert.ok(ws.getConversation(ids.conv));
    assert.ok(ws.memory.get(ids.mem));
    assert.equal(h.app.kernel.activeCycleFor(ids.liveConv), ids.liveCycle);
    const d = await g1.post(`/api/approvals/${ids.approval}`, { decision: 'deny' });
    assert.equal(d.json.status, 'denied');
    const ev = await g1.events(ids.liveCycle);
    assert.equal(ev.at(-1)!.type, 'cycle.completed');
  });

  test('while locked, only the passphrase unlocks the owner, and unlocking ends guest sessions', async () => {
    const gx = await h.owner();
    const entered = await gx.post('/api/guest/enter', {});
    assert.equal(entered.status, 200);
    gx.adopt(entered);
    const guestSpace = (await gx.get('/api/session')).json.guestSpace as string;
    (h.app.auth as unknown as { unlockAttempts: number[] }).unlockAttempts = [];
    const wrong = await raw(h.port, { method: 'POST', path: '/api/auth/unlock', headers: { 'content-type': 'application/json', origin: h.origin }, body: JSON.stringify({ passphrase: 'nope nope nope' }) });
    assert.equal(wrong.status, 403);
    const ok = await raw(h.port, { method: 'POST', path: '/api/auth/unlock', headers: { 'content-type': 'application/json', origin: h.origin }, body: JSON.stringify({ passphrase: PASS }) });
    assert.equal(ok.status, 200);
    const owner2 = new Client(h, ok.headers['set-cookie']![0].split(';')[0], ok.json.csrf);
    assert.equal((await owner2.get('/api/settings')).status, 200);
    assert.equal((await gx.get('/api/conversations')).status, 401);
    assert.ok(!fs.existsSync(h.app.workspaces.guestFile(guestSpace)));
    assert.equal((await raw(h.port, { path: '/api/session' })).json.locked, false);
  });
});
