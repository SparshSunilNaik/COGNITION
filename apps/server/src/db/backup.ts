import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { APP_VERSION } from '../config.ts';
import { type DB, integrityCheck, schemaVersion, snapshotTo } from './database.ts';

export interface BackupManifest {
  format: 'cognition.backup';
  version: 1;
  appVersion: string;
  createdAt: string;
  files: { name: string; bytes: number; sha256: string; schemaVersion: number }[];
}

function fileSha(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Creates a consistent online backup of the system and owner databases (guest spaces are
 * transient and excluded). Snapshots use `VACUUM INTO`, so they are transactionally consistent
 * even while COGNITION is running. A manifest records checksums for later verification.
 */
export function createBackup(home: string, dbs: { name: string; db: DB }[]): { name: string; dir: string; manifest: BackupManifest } {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `backup-${stamp}`;
  const dir = path.join(home, 'backups', name);
  const tmp = `${dir}.partial`;
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  try {
    const files: BackupManifest['files'] = [];
    for (const { name: n, db } of dbs) {
      const target = path.join(tmp, n);
      snapshotTo(db, target);
      files.push({ name: n, bytes: fs.statSync(target).size, sha256: fileSha(target), schemaVersion: schemaVersion(db) });
    }
    const manifest: BackupManifest = { format: 'cognition.backup', version: 1, appVersion: APP_VERSION, createdAt: new Date().toISOString(), files };
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, dir);
    return { name, dir, manifest };
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

export function listBackups(home: string): { name: string; createdAt: string; bytes: number; files: number }[] {
  const root = path.join(home, 'backups');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((n) => n.startsWith('backup-') && !n.endsWith('.partial'))
    .map((n) => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(root, n, 'manifest.json'), 'utf8')) as BackupManifest;
        return { name: n, createdAt: m.createdAt, bytes: m.files.reduce((a, f) => a + f.bytes, 0), files: m.files.length };
      } catch {
        return null;
      }
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Verifies checksums and SQLite integrity of every file in a backup without modifying it. */
export function verifyBackup(home: string, name: string): { ok: boolean; problems: string[] } {
  if (!/^backup-[0-9TZ-]+$/.test(name)) return { ok: false, problems: ['Invalid backup name'] };
  const dir = path.join(home, 'backups', name);
  const problems: string[] = [];
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    return { ok: false, problems: ['Manifest missing or unreadable'] };
  }
  if (!Array.isArray(manifest?.files)) return { ok: false, problems: ['Manifest is malformed'] };
  for (const f of manifest.files) {
    if (typeof f?.name !== 'string' || !/^[A-Za-z0-9_-]+\.db$/.test(f.name)) {
      problems.push(`${String(f?.name)}: invalid file name`);
      continue;
    }
    const p = path.join(dir, path.basename(f.name));
    if (!fs.existsSync(p)) {
      problems.push(`${f.name}: missing`);
      continue;
    }
    if (fileSha(p) !== f.sha256) problems.push(`${f.name}: checksum mismatch`);
    try {
      const db = new DatabaseSync(p, { readOnly: true });
      try {
        const ic = integrityCheck(db);
        if (!ic.ok) problems.push(`${f.name}: ${ic.detail}`);
      } finally {
        db.close();
      }
    } catch (err) {
      problems.push(`${f.name}: not a readable database (${(err as Error).message})`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Restores a verified backup. MUST run while COGNITION is stopped. Current databases are moved
 * aside (never deleted) to `backups/pre-restore-<time>/` so a restore can itself be undone.
 */
export function restoreBackup(home: string, name: string): { restored: string[]; previousMovedTo: string } {
  const v = verifyBackup(home, name);
  if (!v.ok) throw new Error(`Backup failed verification: ${v.problems.join('; ')}`);
  const dir = path.join(home, 'backups', name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
  const aside = path.join(home, 'backups', `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
  const restored: string[] = [];
  for (const f of manifest.files) {
    const live = path.join(home, f.name);
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(live + suffix)) fs.renameSync(live + suffix, path.join(aside, f.name + suffix));
    }
    fs.copyFileSync(path.join(dir, f.name), live);
    fs.chmodSync(live, 0o600);
    restored.push(f.name);
  }
  return { restored, previousMovedTo: aside };
}
