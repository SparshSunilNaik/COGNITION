import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { SYSTEM_MIGRATIONS, WORKSPACE_MIGRATIONS, type Migration } from './migrations.ts';

export type DB = DatabaseSync;
export type SchemaKind = 'system' | 'workspace';

const txDepth = new WeakMap<DB, number>();

/**
 * Opens a SQLite database with COGNITION's durability settings and applies pending migrations.
 * WAL for concurrent readers, foreign keys enforced, synchronous=NORMAL (safe with WAL).
 */
export function openDatabase(file: string, kind: SchemaKind): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* best effort */
    }
  }
  migrate(db, kind === 'system' ? SYSTEM_MIGRATIONS : WORKSPACE_MIGRATIONS);
  return db;
}

export function schemaVersion(db: DB): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

/** Applies migrations in order, each inside its own transaction. Refuses to open a database from the future. */
export function migrate(db: DB, migrations: Migration[]): void {
  const current = schemaVersion(db);
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) {
    throw new Error(`Database schema version ${current} is newer than this build supports (${latest}). Upgrade COGNITION or restore a backup.`);
  }
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${m.version} (${m.name}) failed: ${(err as Error).message}`);
    }
  }
}

/**
 * Runs `fn` atomically. Nested calls become SAVEPOINTs so inner failures roll back only
 * their own work while the outer transaction decides the final outcome.
 */
export function tx<T>(db: DB, fn: () => T): T {
  // A transaction opened outside tx() is treated as an outer level, so we nest with a savepoint.
  const prev = txDepth.get(db) ?? 0;
  const depth = prev || (db.isTransaction ? 1 : 0);
  const sp = `sp_${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  txDepth.set(db, depth + 1);
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error('tx() callbacks must be synchronous');
    db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (err) {
    db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  } finally {
    txDepth.set(db, prev);
  }
}

/** Integrity check used by diagnostics and restore verification. */
export function integrityCheck(db: DB): { ok: boolean; detail: string } {
  const rows = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  const detail = rows.map((r) => r.integrity_check).join('; ');
  return { ok: detail === 'ok' && fk.length === 0, detail: fk.length ? `${detail}; ${fk.length} foreign key violations` : detail };
}

/** Consistent online snapshot of a live database (VACUUM INTO is transactional). */
export function snapshotTo(db: DB, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  if (fs.existsSync(target)) throw new Error(`Snapshot target already exists: ${target}`);
  db.prepare('VACUUM INTO ?').run(target);
  fs.chmodSync(target, 0o600);
}
