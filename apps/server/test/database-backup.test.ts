import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { createBackup, restoreBackup, verifyBackup } from '../src/db/backup.ts';
import { integrityCheck, migrate, openDatabase, schemaVersion, tx } from '../src/db/database.ts';
import { SYSTEM_MIGRATIONS, WORKSPACE_MIGRATIONS } from '../src/db/migrations.ts';
import { type Client, type Harness, startApp, tempDir, waitFor } from './helpers.ts';

describe('migrations', () => {
  let dir: string;
  before(() => {
    dir = tempDir();
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('fresh databases are fully migrated with durability settings', () => {
    const ws = openDatabase(path.join(dir, 'w.db'), 'workspace');
    const sys = openDatabase(path.join(dir, 's.db'), 'system');
    try {
      assert.equal(schemaVersion(ws), WORKSPACE_MIGRATIONS.at(-1)!.version);
      assert.equal(schemaVersion(sys), SYSTEM_MIGRATIONS.at(-1)!.version);
      const tables = (ws.prepare("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as { name: string }[]).map((r) => r.name);
      for (const t of ['conversations', 'messages', 'cycles', 'cycle_events', 'memories', 'memories_fts', 'memory_embeddings', 'memory_conflicts', 'objectives', 'plan_steps', 'approvals', 'tool_executions', 'procedures', 'summaries', 'constraints']) assert.ok(tables.includes(t), t);
      const sysTables = (sys.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
      for (const t of ['auth_sessions', 'claim_codes', 'settings', 'guest_spaces', 'lab_runs', 'lab_results', 'audit_log']) assert.ok(sysTables.includes(t), t);
      assert.equal((ws.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
      assert.equal((ws.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
      assert.equal((fs.statSync(path.join(dir, 'w.db')).mode & 0o777).toString(8), '600');
      assert.deepEqual(integrityCheck(ws), { ok: true, detail: 'ok' });
      migrate(ws, WORKSPACE_MIGRATIONS);
      assert.equal(schemaVersion(ws), 1);
    } finally {
      ws.close();
      sys.close();
    }
  });

  test('a database from a newer build is refused', () => {
    const file = path.join(dir, 'future.db');
    openDatabase(file, 'workspace').close();
    const raw = new DatabaseSync(file);
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    assert.throws(() => openDatabase(file, 'workspace'), /schema version 99 is newer than this build supports \(1\)/);
  });

  test('a failing migration rolls back completely', () => {
    const db = new DatabaseSync(':memory:');
    try {
      assert.throws(() => migrate(db, [{ version: 1, name: 'broken', sql: 'CREATE TABLE a (x); THIS IS NOT SQL;' }]), /Migration 1 \(broken\) failed/);
      assert.equal(schemaVersion(db), 0);
      assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'a'").get(), undefined);
    } finally {
      db.close();
    }
  });
});

describe('transactions and constraints', () => {
  let db: ReturnType<typeof openDatabase>;
  before(() => {
    db = openDatabase(':memory:', 'workspace');
  });
  after(() => db.close());

  const titles = () => (db.prepare('SELECT title FROM conversations ORDER BY title').all() as { title: string }[]).map((r) => r.title);
  const add = (id: string) => db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, 0, 0)").run(id, id);

  test('a failing nested tx rolls back only its savepoint', () => {
    tx(db, () => {
      add('outer-1');
      assert.throws(() =>
        tx(db, () => {
          add('inner');
          tx(db, () => add('inner-deeper'));
          throw new Error('inner failure');
        }),
      );
      add('outer-2');
    });
    assert.deepEqual(titles(), ['outer-1', 'outer-2']);
  });

  test('a failing outer tx rolls back everything, including released savepoints', () => {
    assert.throws(() =>
      tx(db, () => {
        add('doomed-outer');
        tx(db, () => add('doomed-inner'));
        throw new Error('outer failure');
      }),
    );
    assert.deepEqual(titles(), ['outer-1', 'outer-2']);
    tx(db, () => add('after'));
    assert.deepEqual(titles(), ['after', 'outer-1', 'outer-2']);
  });

  test('async callbacks are refused', () => {
    assert.throws(() => tx(db, (async () => add('async')) as never), /must be synchronous/);
    assert.ok(!titles().includes('async'));
  });

  test('foreign keys are enforced', () => {
    assert.throws(() => db.prepare("INSERT INTO messages (id, conversation_id, seq, role, content, status, created_at) VALUES ('m', 'nope', 1, 'user', 'x', 'complete', 0)").run(), /FOREIGN KEY/);
    assert.throws(() => db.prepare("INSERT INTO messages (id, conversation_id, seq, role, content, status, created_at) VALUES ('m', 'after', 1, 'robot', 'x', 'complete', 0)").run(), /CHECK/);
  });
});

describe('conversation deletion cascades', () => {
  let h: Harness;
  let o: Client;
  before(async () => {
    h = await startApp();
    o = await h.owner();
  });
  after(async () => {
    await h.close();
  });

  test('deleting a conversation removes messages, cycles, events, plans, constraints and summaries', async () => {
    const conv = await o.conversation();
    const keep = await o.conversation();
    await o.run(conv, 'From now on, always answer briefly. What is 7 * 6?');
    await o.run(keep, 'What is 2 * 3?');
    const ws = h.app.workspaces.owner();
    ws.addSummary(conv, '- summary', 1, 'extractive');
    const tables: [string, string][] = [
      ['messages', 'SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?'],
      ['cycles', 'SELECT COUNT(*) AS n FROM cycles WHERE conversation_id = ?'],
      ['cycle_events', 'SELECT COUNT(*) AS n FROM cycle_events WHERE cycle_id IN (SELECT id FROM cycles WHERE conversation_id = ?)'],
      ['context_records', 'SELECT COUNT(*) AS n FROM context_records WHERE cycle_id IN (SELECT id FROM cycles WHERE conversation_id = ?)'],
      ['objectives', 'SELECT COUNT(*) AS n FROM objectives WHERE conversation_id = ?'],
      ['plan_steps', 'SELECT COUNT(*) AS n FROM plan_steps WHERE objective_id IN (SELECT id FROM objectives WHERE conversation_id = ?)'],
      ['constraints', 'SELECT COUNT(*) AS n FROM constraints WHERE conversation_id = ?'],
      ['summaries', 'SELECT COUNT(*) AS n FROM summaries WHERE conversation_id = ?'],
    ];
    const n = (sql: string, id: string) => (ws.db.prepare(sql).get(id) as { n: number }).n;
    for (const [t, sql] of tables) assert.ok(n(sql, conv) > 0, `${t} should have rows before delete`);
    const cycleIds = (ws.db.prepare('SELECT id FROM cycles WHERE conversation_id = ?').all(conv) as { id: string }[]).map((r) => r.id);
    const execs = (ws.db.prepare(`SELECT COUNT(*) AS n FROM tool_executions WHERE cycle_id IN (${cycleIds.map(() => '?').join(',')})`).get(...cycleIds) as { n: number }).n;
    assert.ok(execs > 0);

    assert.equal((await o.del(`/api/conversations/${conv}`)).status, 200);
    for (const [t, sql] of tables) assert.equal(n(sql, conv), 0, `${t} should be empty after delete`);
    assert.equal((ws.db.prepare(`SELECT COUNT(*) AS n FROM tool_executions WHERE cycle_id IN (${cycleIds.map(() => '?').join(',')})`).get(...cycleIds) as { n: number }).n, 0);
    for (const [t, sql] of tables.filter(([t]) => t !== 'constraints' && t !== 'summaries')) assert.ok(n(sql, keep) > 0, `${t} of the other conversation must survive`);
    assert.equal((await o.del(`/api/conversations/${conv}`)).status, 404);
    assert.deepEqual(integrityCheck(ws.db), { ok: true, detail: 'ok' });
  });

  test('deleting a conversation with a live cycle cancels it cleanly', async () => {
    const conv = await o.conversation();
    const { cycleId } = await o.send(conv, 'Tell me a long story [[fixture:slow]]');
    let streaming = false;
    const stream = o.events(cycleId, { timeoutMs: 3_000, onEvent: (e) => (streaming ||= e.type === 'message.delta') });
    await waitFor(() => streaming);
    assert.equal((await o.del(`/api/conversations/${conv}`)).status, 200);
    const all = await stream;
    assert.equal(all.at(-1)!.type, 'cycle.cancelled');
    assert.equal(h.app.kernel.activeCycleFor(conv), null);
    assert.equal((await o.get(`/api/cycles/${cycleId}/events`)).status, 404);
    assert.equal(h.app.workspaces.owner().getConversation(conv), null);
    assert.equal((await o.get('/api/health')).status, 200);
  });
});

describe('backup and restore', () => {
  let h: Harness;
  let o: Client;
  let home: string;
  let good = '';
  before(async () => {
    home = tempDir();
    h = await startApp({ home, keepHome: true });
    o = await h.owner();
  });
  after(async () => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  test('creates a verified backup through the API', async () => {
    await o.post('/api/memories', { title: 'Before backup', content: 'The spare key is under the blue flowerpot.' });
    const r = await o.post('/api/backups');
    assert.equal(r.status, 200);
    good = r.json.name;
    assert.match(good, /^backup-[0-9TZ-]+$/);
    assert.deepEqual(r.json.manifest.files.map((f: { name: string }) => f.name), ['system.db', 'owner.db']);
    for (const f of r.json.manifest.files) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
      assert.equal(f.schemaVersion, 1);
    }
    assert.ok((await o.get('/api/backups')).json.some((b: { name: string }) => b.name === good));
    const v = await o.post(`/api/backups/${good}/verify`);
    assert.deepEqual(v.json, { ok: true, problems: [] });
    assert.equal((fs.statSync(path.join(home, 'backups', good, 'owner.db')).mode & 0o777).toString(8), '600');
  });

  test('a tampered backup fails verification and cannot be restored', async () => {
    const r = await o.post('/api/backups');
    const name = r.json.name as string;
    const file = path.join(home, 'backups', name, 'owner.db');
    const original = fs.readFileSync(file);
    for (const offset of [100, original.length - 100, 18]) {
      const buf = Buffer.from(original);
      buf[offset] ^= 0xff;
      fs.writeFileSync(file, buf);
      const v = await o.post(`/api/backups/${name}/verify`);
      assert.equal(v.status, 200, `offset ${offset}: ${v.body}`);
      assert.equal(v.json.ok, false);
      assert.ok(v.json.problems.includes('owner.db: checksum mismatch'), `offset ${offset}`);
      assert.throws(() => restoreBackup(home, name), /failed verification/);
    }
    fs.writeFileSync(file, original);
    assert.equal((await o.post(`/api/backups/${name}/verify`)).json.ok, true);
    fs.writeFileSync(file, Buffer.from(original).fill(0x41, 0, 16));
    const notDb = await o.post(`/api/backups/${name}/verify`);
    assert.ok(notDb.json.problems.some((p: string) => /owner\.db: not a readable database/.test(p)));
    assert.deepEqual((await o.post('/api/backups/backup-1999-01-01T00-00-00-000Z/verify')).json, { ok: false, problems: ['Manifest missing or unreadable'] });
    assert.deepEqual((await o.post('/api/backups/backup-nope/verify')).json, { ok: false, problems: ['Invalid backup name'] });
    assert.deepEqual(verifyBackup(home, '../../etc'), { ok: false, problems: ['Invalid backup name'] });
  });

  test('a manifest naming files outside the backup is rejected before anything is restored', () => {
    const name = 'backup-2020-01-01T00-00-00-000Z';
    const dir = path.join(home, 'backups', name);
    fs.mkdirSync(dir, { recursive: true });
    const src = path.join(home, 'backups', good, 'owner.db');
    fs.copyFileSync(src, path.join(dir, 'escaped.db'));
    fs.copyFileSync(src, path.join(home, 'backups', 'escaped.db'));
    const sha = createHash('sha256').update(fs.readFileSync(src)).digest('hex');
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'cognition.backup', version: 1, appVersion: 'x', createdAt: '2020-01-01T00:00:00.000Z', files: [{ name: '../escaped.db', bytes: 1, sha256: sha, schemaVersion: 1 }] }));
    const v = verifyBackup(home, name);
    assert.equal(v.ok, false);
    assert.throws(() => restoreBackup(home, name), /failed verification/);
    assert.ok(!fs.existsSync(path.join(path.dirname(home), 'escaped.db')));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'cognition.backup', version: 1, files: 'nope' }));
    assert.equal(verifyBackup(home, name).ok, false);
  });

  test('restore (with the app stopped) brings back backed-up data and moves current files aside', async () => {
    await o.post('/api/memories', { title: 'After backup', content: 'The bike pump is in the garage loft.' });
    const conv = await o.conversation('created after backup');
    await h.close();

    const r = restoreBackup(home, good);
    assert.deepEqual(r.restored, ['system.db', 'owner.db']);
    assert.ok(r.previousMovedTo.startsWith(path.join(home, 'backups', 'pre-restore-')));
    assert.ok(fs.existsSync(path.join(r.previousMovedTo, 'owner.db')));
    assert.ok(fs.existsSync(path.join(r.previousMovedTo, 'system.db')));
    assert.equal((fs.statSync(path.join(home, 'owner.db')).mode & 0o777).toString(8), '600');

    const h2 = await startApp({ home, keepHome: true });
    try {
      const contents = h2.app.workspaces.owner().memory.export().memories.map((m) => m.content);
      assert.ok(contents.includes('The spare key is under the blue flowerpot.'));
      assert.ok(!contents.includes('The bike pump is in the garage loft.'));
      assert.equal(h2.app.workspaces.owner().getConversation(conv), null);
      const o2 = await h2.owner();
      assert.equal((await o2.get('/api/memories')).status, 200);
      const aside = openDatabase(path.join(r.previousMovedTo, 'owner.db'), 'workspace');
      try {
        assert.ok((aside.prepare("SELECT COUNT(*) AS n FROM memories WHERE content LIKE '%bike pump%'").get() as { n: number }).n === 1);
      } finally {
        aside.close();
      }
    } finally {
      await h2.close();
    }
  });
});

test('tx() nests safely inside a transaction it did not open, and leaves no residue', async () => {
  const { openDatabase: open, tx: t } = await import('../src/db/database.ts');
  const db = open(':memory:', 'workspace');
  db.exec("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('a','a',0,0)");
  db.exec('BEGIN');
  t(db, () => db.exec("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('b','b',0,0)"));
  db.exec('ROLLBACK');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM conversations').get() as { n: number }).n, 1);
  t(db, () => db.exec("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c','c',0,0)"));
  assert.equal(db.isTransaction, false);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM conversations').get() as { n: number }).n, 2);
});
