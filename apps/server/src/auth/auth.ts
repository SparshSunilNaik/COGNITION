import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Principal } from '@cognition/contracts';
import { type DB, tx } from '../db/database.ts';
import { newId, now, sha256 } from '../util.ts';

export const SESSION_COOKIE = 'cognition_session';
const OWNER_TTL = 30 * 24 * 3600_000;
const GUEST_TTL = 12 * 3600_000;
const CLAIM_TTL = 5 * 60_000;

export interface Session {
  idHash: string;
  principal: Principal;
  guestSpace: string | null;
  csrf: string;
  expiresAt: number;
}

/**
 * Local authentication.
 *  - The owner secret lives in `<home>/owner.token` (0600). Only processes running as the owner
 *    can read it; the launcher uses it to mint a single-use claim code for the browser.
 *  - Browser sessions are random 256-bit tokens in an HttpOnly, SameSite=Strict cookie. Only a
 *    SHA-256 hash is stored, so a copied database cannot be used to hijack sessions.
 *  - Every mutating request also needs the per-session CSRF token in a header.
 */
export class Auth {
  private db: DB;
  readonly ownerSecret: string;
  private unlockAttempts: number[] = [];

  constructor(db: DB, home: string) {
    this.db = db;
    this.ownerSecret = loadOrCreateOwnerSecret(home);
  }

  checkOwnerSecret(candidate: string | undefined): boolean {
    if (!candidate) return false;
    const a = Buffer.from(sha256(candidate));
    const b = Buffer.from(sha256(this.ownerSecret));
    return timingSafeEqual(a, b);
  }

  createClaimCode(): string {
    const code = randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO claim_codes (code_hash, expires_at) VALUES (?, ?)').run(sha256(code), now() + CLAIM_TTL);
    this.db.prepare('DELETE FROM claim_codes WHERE expires_at < ?').run(now() - 3600_000);
    return code;
  }

  /** Consumes a claim code exactly once and returns a new owner session token. */
  redeemClaimCode(code: string): { token: string; session: Session } | null {
    if (!code || code.length > 100) return null;
    return tx(this.db, () => {
      const r = this.db.prepare('UPDATE claim_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').run(now(), sha256(code), now());
      if (!r.changes) return null;
      return this.createSession('owner', null);
    });
  }

  createSession(principal: Principal, guestSpace: string | null): { token: string; session: Session } {
    const token = randomBytes(32).toString('base64url');
    const csrf = randomBytes(24).toString('base64url');
    const t = now();
    const expiresAt = t + (principal === 'owner' ? OWNER_TTL : GUEST_TTL);
    this.db
      .prepare('INSERT INTO auth_sessions (id_hash, principal, guest_space, csrf, created_at, expires_at, last_seen_at) VALUES (?,?,?,?,?,?,?)')
      .run(sha256(token), principal, guestSpace, csrf, t, expiresAt, t);
    return { token, session: { idHash: sha256(token), principal, guestSpace, csrf, expiresAt } };
  }

  lookup(token: string | undefined): Session | null {
    if (!token || token.length > 200) return null;
    const r = this.db.prepare('SELECT * FROM auth_sessions WHERE id_hash = ?').get(sha256(token)) as
      | { id_hash: string; principal: Principal; guest_space: string | null; csrf: string; expires_at: number; last_seen_at: number }
      | undefined;
    if (!r) return null;
    if (r.expires_at < now()) {
      this.db.prepare('DELETE FROM auth_sessions WHERE id_hash = ?').run(r.id_hash);
      return null;
    }
    if (now() - r.last_seen_at > 60_000) this.db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE id_hash = ?').run(now(), r.id_hash);
    return { idHash: r.id_hash, principal: r.principal, guestSpace: r.guest_space, csrf: r.csrf, expiresAt: r.expires_at };
  }

  /** Constant-time comparison of the origin-bound request key. */
  keyMatches(session: Session, key: string): boolean {
    const a = Buffer.from(sha256(key));
    const b = Buffer.from(sha256(session.csrf));
    return timingSafeEqual(a, b);
  }

  stillValid(idHash: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM auth_sessions WHERE id_hash = ? AND expires_at > ?').get(idHash, now());
  }

  revokeAllOwnerSessions(): void {
    this.db.prepare("DELETE FROM auth_sessions WHERE principal = 'owner'").run();
  }

  isLocked(): boolean {
    return !!this.db.prepare("SELECT 1 FROM settings WHERE key = 'state:locked' AND value = '1'").get();
  }

  setLocked(v: boolean): void {
    this.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('state:locked', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(v ? '1' : '0', now());
  }

  /** Marks a claim code used without creating a session (sign-in is locked). */
  consumeClaimCode(code: string): void {
    if (code && code.length <= 100) this.db.prepare('UPDATE claim_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL').run(now(), sha256(code));
  }

  guestSpaceExists(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM guest_spaces WHERE id = ?').get(id);
  }

  revoke(idHash: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE id_hash = ?').run(idHash);
  }

  revokeGuestSpace(space: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE guest_space = ?').run(space);
  }

  newGuestSpace(): string {
    const id = newId('gst').replace(/_/, '_').toLowerCase();
    this.db.prepare('INSERT INTO guest_spaces (id, created_at, last_active_at) VALUES (?,?,?)').run(id, now(), now());
    return id;
  }

  guestSpaces(): { id: string; createdAt: number; sessions: number }[] {
    return (
      this.db
        .prepare('SELECT g.id, g.created_at, (SELECT COUNT(*) FROM auth_sessions s WHERE s.guest_space = g.id AND s.expires_at > ?) AS n FROM guest_spaces g ORDER BY g.created_at DESC')
        .all(now()) as { id: string; created_at: number; n: number }[]
    ).map((r) => ({ id: r.id, createdAt: r.created_at, sessions: r.n }));
  }

  deleteGuestSpaceRecord(id: string): void {
    this.db.prepare('DELETE FROM guest_spaces WHERE id = ?').run(id);
  }

  /** Guest spaces with no live session for 12h are eligible for deletion. */
  staleGuestSpaces(): string[] {
    return (
      this.db
        .prepare('SELECT g.id FROM guest_spaces g WHERE NOT EXISTS (SELECT 1 FROM auth_sessions s WHERE s.guest_space = g.id AND s.expires_at > ?) AND g.created_at < ?')
        .all(now(), now() - GUEST_TTL) as { id: string }[]
    ).map((r) => r.id);
  }

  // ───────── owner passphrase (required to leave guest mode) ─────────

  hasPassphrase(): boolean {
    return !!this.db.prepare("SELECT 1 FROM settings WHERE key = 'secret:passphrase'").get();
  }

  setPassphrase(passphrase: string): void {
    const salt = randomBytes(16);
    const hash = scryptSync(passphrase.normalize('NFKC'), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    this.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('secret:passphrase', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(`scrypt$${salt.toString('base64')}$${hash.toString('base64')}`, now());
  }

  /** Verifies the passphrase with rate limiting (5 attempts per minute). */
  verifyPassphrase(passphrase: string): { ok: boolean; retryAfterMs?: number } {
    const t = now();
    this.unlockAttempts = this.unlockAttempts.filter((a) => t - a < 60_000);
    if (this.unlockAttempts.length >= 5) return { ok: false, retryAfterMs: 60_000 - (t - this.unlockAttempts[0]) };
    this.unlockAttempts.push(t);
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'secret:passphrase'").get() as { value: string } | undefined;
    if (!row) return { ok: false };
    const [, saltB64, hashB64] = row.value.split('$');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = scryptSync(passphrase.normalize('NFKC'), Buffer.from(saltB64, 'base64'), 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const ok = actual.length === expected.length && timingSafeEqual(actual, expected);
    if (ok) this.unlockAttempts = [];
    return { ok };
  }

  /** Security-relevant events (never content). */
  audit(principal: Principal | null, action: string, detail?: Record<string, unknown>): void {
    this.db.prepare('INSERT INTO audit_log (at, principal, action, detail) VALUES (?,?,?,?)').run(now(), principal, action, detail ? JSON.stringify(detail) : null);
  }

  purgeExpired(): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(now());
  }
}

export function loadOrCreateOwnerSecret(home: string): string {
  const file = path.join(home, 'owner.token');
  try {
    const s = fs.readFileSync(file, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch {
    /* create below */
  }
  const s = randomBytes(32).toString('base64url');
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && !(k in out)) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function sessionCookie(token: string, maxAgeMs: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
