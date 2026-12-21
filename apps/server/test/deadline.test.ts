import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type Harness, startApp, waitFor } from './helpers.ts';

describe('deadline vs human approval', () => {
  let h: Harness;
  before(async () => {
    h = await startApp();
  });
  after(async () => {
    await h.close();
  });

  test('the cycle deadline pauses while waiting for an approval decision', async () => {
    const ws = h.app.workspaces.owner();
    const conv = ws.createConversation({ title: 'deadline' });
    const { cycleId } = h.app.kernel.start(ws, {
      conversationId: conv.id,
      content: 'Remember that my mug is orange',
      attachments: [],
      depth: 'auto',
      provider: 'fixture',
      model: 'fixture-reader',
      overrides: { budget: { deadlineMs: 5_000, approvalTimeoutMs: 60_000 } },
    });
    await waitFor(() => !!ws.db.prepare("SELECT 1 FROM approvals WHERE cycle_id = ? AND status = 'pending'").get(cycleId), 5_000);
    // Wait longer than the whole deadline while the human "thinks".
    await new Promise((r) => setTimeout(r, 5_600));
    const a = ws.db.prepare("SELECT id FROM approvals WHERE cycle_id = ? AND status = 'pending'").get(cycleId) as { id: string } | undefined;
    assert.ok(a, 'approval still pending after the deadline duration');
    h.app.gateway.decide(ws.db, a.id, 'approve');
    await waitFor(() => ['completed', 'failed', 'cancelled'].includes((ws.db.prepare('SELECT status FROM cycles WHERE id = ?').get(cycleId) as { status: string }).status), 8_000);
    const row = ws.db.prepare('SELECT status FROM cycles WHERE id = ?').get(cycleId) as { status: string };
    assert.equal(row.status, 'completed');
    assert.ok(ws.memory.list().items.some((m) => /mug is orange/.test(m.content)));
  });
});
