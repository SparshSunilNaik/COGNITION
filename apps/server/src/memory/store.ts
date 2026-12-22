import type { MemoryDTO, MemoryKind, MemoryOrigin, MemorySource, MemoryStatus, Retention } from '@cognition/contracts';
import { type DB, tx } from '../db/database.ts';
import { detectInjection, detectSecrets, isSensitive } from '../security/content.ts';
import { newId, normalizeWhitespace, now, safeJson, sha256, trimEndChars } from '../util.ts';

export interface MemoryInput {
  kind: MemoryKind;
  title: string;
  content: string;
  situation?: string | null;
  objective?: string | null;
  actions?: string[];
  outcome?: string | null;
  evidence?: { type: string; ref: string; note?: string }[];
  entities?: string[];
  source: MemorySource;
  origin: MemoryOrigin;
  reliability?: number;
  sensitivity?: 'normal' | 'sensitive';
  status?: MemoryStatus;
  retention?: Retention;
  expiresAt?: number | null;
  conversationId?: string | null;
  cycleId?: string | null;
}

export interface CreateResult {
  memory: MemoryDTO;
  deduplicated: boolean;
  conflictWith: string[];
  superseded: string[];
  rejectedReason?: string;
}

interface Row {
  rowid?: number;
  id: string;
  kind: MemoryKind;
  title: string;
  content: string;
  situation: string | null;
  objective: string | null;
  actions: string;
  outcome: string | null;
  evidence: string;
  entities: string;
  source: MemorySource;
  origin: MemoryOrigin;
  reliability: number;
  sensitivity: 'normal' | 'sensitive';
  status: MemoryStatus;
  retention: Retention;
  expires_at: number | null;
  supersedes_id: string | null;
  conversation_id: string | null;
  cycle_id: string | null;
  content_hash: string;
  subject_key: string | null;
  flags: string;
  created_at: number;
  updated_at: number;
  has_embedding?: number;
}

export function contentHash(text: string): string {
  return sha256(trimEndChars(normalizeWhitespace(text.toLowerCase()), '.!?'));
}

/**
 * Deterministic subject extraction for contradiction detection, e.g.
 * "My favourite colour is teal" → { key: "user:favorite color", value: "teal" }.
 */
export function extractSubject(text: string): { key: string; value: string } | null {
  const t = trimEndChars(normalizeWhitespace(text.slice(0, 2000)), '.!');
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/favourite/g, 'favorite')
      .replace(/colour/g, 'color')
      .replace(/\s+/g, ' ')
      .trim();
  let m = t.match(/^(?:remember that\s+)?my ([a-z][a-z' -]{1,40}?) (?:is|are|was|=)\s+(.{1,200})$/i);
  if (m) return { key: `user:${norm(m[1])}`, value: norm(m[2]) };
  m = t.match(/^(?:remember that\s+)?i (live|work|study) (?:in|at|for) (.{1,120})$/i);
  if (m) return { key: `user:${m[1].toLowerCase()}s at`, value: norm(m[2]) };
  m = t.match(/^(?:remember that\s+)?(?:the )?([a-z0-9][\w' -]{1,40}?)(?:'s| of) ([a-z][a-z -]{1,30}?) (?:is|are|was) (.{1,200})$/i);
  if (m) return { key: `${norm(m[1])}:${norm(m[2])}`, value: norm(m[3]) };
  return null;
}

export function toDTO(r: Row): MemoryDTO {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    content: r.content,
    situation: r.situation,
    objective: r.objective,
    actions: safeJson(r.actions, []),
    outcome: r.outcome,
    evidence: safeJson(r.evidence, []),
    entities: safeJson(r.entities, []),
    source: r.source,
    origin: r.origin,
    reliability: r.reliability,
    sensitivity: r.sensitivity,
    status: r.status,
    retention: r.retention,
    expiresAt: r.expires_at,
    supersedesId: r.supersedes_id,
    conversationId: r.conversation_id,
    cycleId: r.cycle_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    hasEmbedding: !!r.has_embedding,
    flags: safeJson(r.flags, []),
  };
}

const SELECT = `SELECT m.*, (SELECT 1 FROM memory_embeddings e WHERE e.memory_id = m.id) AS has_embedding FROM memories m`;

export class MemoryStore {
  readonly db: DB;
  /** Bumps on every write so derived caches (vector index) can invalidate. */
  version = 0;
  private onWrite: (id: string) => void;

  constructor(db: DB, onWrite: (id: string) => void = () => {}) {
    this.db = db;
    this.onWrite = onWrite;
  }

  get(id: string): MemoryDTO | null {
    const r = this.db.prepare(`${SELECT} WHERE m.id = ?`).get(id) as Row | undefined;
    return r ? toDTO(r) : null;
  }

  getMany(ids: string[]): MemoryDTO[] {
    if (!ids.length) return [];
    const rows = this.db.prepare(`${SELECT} WHERE m.id IN (${ids.map(() => '?').join(',')})`).all(...ids) as unknown as Row[];
    const byId = new Map(rows.map((r) => [r.id, toDTO(r)]));
    return ids.map((id) => byId.get(id)).filter((m): m is MemoryDTO => !!m);
  }

  list(opts: { kind?: MemoryKind; status?: MemoryStatus | 'all'; limit?: number; offset?: number } = {}): { items: MemoryDTO[]; total: number } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.kind) {
      where.push('m.kind = ?');
      args.push(opts.kind);
    }
    if (opts.status && opts.status !== 'all') {
      where.push('m.status = ?');
      args.push(opts.status);
    } else if (!opts.status) {
      where.push("m.status IN ('active','pending_review')");
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM memories m ${w}`).get(...args) as { n: number }).n;
    const rows = this.db
      .prepare(`${SELECT} ${w} ORDER BY m.updated_at DESC LIMIT ? OFFSET ?`)
      .all(...args, Math.min(opts.limit ?? 50, 500), opts.offset ?? 0) as unknown as Row[];
    return { items: rows.map(toDTO), total };
  }

  counts(): Record<string, number> {
    const rows = this.db.prepare('SELECT kind, status, COUNT(*) AS n FROM memories GROUP BY kind, status').all() as { kind: string; status: string; n: number }[];
    const out: Record<string, number> = {};
    for (const r of rows) out[`${r.kind}.${r.status}`] = r.n;
    return out;
  }

  /**
   * Creates a memory with deduplication, secret screening, injection flagging and
   * contradiction detection. Returns what happened so callers can report it truthfully.
   */
  create(input: MemoryInput): CreateResult {
    const text = `${input.title}\n${input.content}`;
    const secrets = detectSecrets(text);
    if (secrets.length) {
      throw Object.assign(new Error(`Refusing to store what looks like a secret (${secrets.join(', ')}).`), { code: 'secret_detected' });
    }
    const hash = contentHash(input.content);
    const flags: string[] = [];
    const injection = detectInjection(text);
    if (injection.length) flags.push('instruction-like');
    const sensitivity = input.sensitivity ?? (isSensitive(text) ? 'sensitive' : 'normal');
    // Untrusted, instruction-like content never becomes active memory without review.
    let status: MemoryStatus = input.status ?? 'active';
    if (injection.length && status === 'active' && input.source !== 'user') status = 'pending_review';

    return tx(this.db, () => {
      const dup = this.db
        .prepare(`${SELECT} WHERE m.content_hash = ? AND m.kind = ? AND m.status IN ('active','pending_review') LIMIT 1`)
        .get(hash, input.kind) as Row | undefined;
      if (dup) {
        this.db.prepare('UPDATE memories SET updated_at = ?, reliability = MIN(1, reliability + 0.05) WHERE id = ?').run(now(), dup.id);
        return { memory: toDTO({ ...dup, updated_at: now() }), deduplicated: true, conflictWith: [], superseded: [] };
      }
      const subject = input.kind === 'semantic' ? extractSubject(input.content) : null;
      const conflicts: Row[] = subject
        ? (this.db
            .prepare(`${SELECT} WHERE m.subject_key = ? AND m.status = 'active' AND m.content_hash != ?`)
            .all(subject.key, hash) as unknown as Row[])
        : [];
      const id = newId('mem');
      const t = now();
      const superseded: string[] = [];
      let supersedesId: string | null = null;
      const explicitUser = input.source === 'user' && input.origin === 'observed';
      if (conflicts.length && !explicitUser && status === 'active') status = 'pending_review';
      this.db
        .prepare(
          `INSERT INTO memories (id, kind, title, content, situation, objective, actions, outcome, evidence, entities, source, origin,
            reliability, sensitivity, status, retention, expires_at, supersedes_id, conversation_id, cycle_id, content_hash, subject_key, flags, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          input.kind,
          input.title.slice(0, 200),
          input.content,
          input.situation ?? null,
          input.objective ?? null,
          JSON.stringify(input.actions ?? []),
          input.outcome ?? null,
          JSON.stringify(input.evidence ?? []),
          JSON.stringify((input.entities ?? []).slice(0, 20)),
          input.source,
          input.origin,
          input.reliability ?? (input.origin === 'observed' ? 0.8 : 0.55),
          sensitivity,
          status,
          input.retention ?? 'durable',
          input.expiresAt ?? null,
          null,
          input.conversationId ?? null,
          input.cycleId ?? null,
          hash,
          subject?.key ?? null,
          JSON.stringify(flags),
          t,
          t,
        );
      // Only an *active* newer user statement supersedes; one still awaiting review just records the conflict.
      const supersedes = explicitUser && status === 'active';
      for (const c of conflicts) {
        const resolution = supersedes ? 'superseded-by-newer-user-statement' : null;
        this.db
          .prepare('INSERT INTO memory_conflicts (id, memory_a, memory_b, kind, detail, resolution, created_at, resolved_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(newId('mcf'), c.id, id, 'value-mismatch', `“${subject!.key}” was “${extractSubject(c.content)?.value ?? '?'}”, now “${subject!.value}”`, resolution, t, resolution ? t : null);
        if (supersedes) {
          this.db.prepare("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(t, c.id);
          superseded.push(c.id);
          supersedesId = c.id;
        }
      }
      if (supersedesId) this.db.prepare('UPDATE memories SET supersedes_id = ? WHERE id = ?').run(supersedesId, id);
      this.version++;
      this.onWrite(id);
      return { memory: this.get(id)!, deduplicated: false, conflictWith: conflicts.map((c) => c.id), superseded };
    });
  }

  update(id: string, patch: Partial<Pick<MemoryDTO, 'title' | 'content' | 'entities' | 'sensitivity' | 'status' | 'reliability'>>): MemoryDTO | null {
    const cur = this.get(id);
    if (!cur) return null;
    if (patch.content || patch.title) {
      const secrets = detectSecrets(`${patch.title ?? cur.title}\n${patch.content ?? cur.content}`);
      if (secrets.length) throw Object.assign(new Error(`Refusing to store what looks like a secret (${secrets.join(', ')}).`), { code: 'secret_detected' });
    }
    const content = patch.content ?? cur.content;
    const flags = new Set(cur.flags);
    // A human edit or approval is a review: clear the review flag but keep provenance.
    if (patch.status === 'active') flags.delete('instruction-like');
    this.db
      .prepare(
        `UPDATE memories SET title = ?, content = ?, entities = ?, sensitivity = ?, status = ?, reliability = ?, content_hash = ?, subject_key = ?, flags = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.title ?? cur.title,
        content,
        JSON.stringify(patch.entities ?? cur.entities),
        patch.sensitivity ?? cur.sensitivity,
        patch.status ?? cur.status,
        patch.reliability ?? (patch.content ? Math.max(cur.reliability, 0.85) : cur.reliability),
        contentHash(content),
        cur.kind === 'semantic' ? (extractSubject(content)?.key ?? null) : null,
        JSON.stringify([...flags, ...(patch.content ? ['user-corrected'] : [])].filter((v, i, a) => a.indexOf(v) === i)),
        now(),
        id,
      );
    if (patch.content || patch.title) this.db.prepare('DELETE FROM memory_embeddings WHERE memory_id = ?').run(id);
    if (patch.status === 'active' && cur.status !== 'active') this.resolveOnApproval(id);
    this.version++;
    this.onWrite(id);
    return this.get(id);
  }

  /** When a reviewed memory becomes active, older active memories with the same subject are superseded by it. */
  private resolveOnApproval(id: string): void {
    const m = this.db.prepare('SELECT subject_key, content_hash FROM memories WHERE id = ?').get(id) as { subject_key: string | null; content_hash: string } | undefined;
    if (!m?.subject_key) return;
    const older = this.db.prepare("SELECT id FROM memories WHERE subject_key = ? AND status = 'active' AND id != ? AND content_hash != ?").all(m.subject_key, id, m.content_hash) as { id: string }[];
    const t = now();
    for (const o of older) {
      this.db.prepare("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(t, o.id);
      this.db.prepare('UPDATE memories SET supersedes_id = ? WHERE id = ?').run(o.id, id);
      this.db
        .prepare("UPDATE memory_conflicts SET resolution = 'superseded-on-approval', resolved_at = ? WHERE resolved_at IS NULL AND ((memory_a = ? AND memory_b = ?) OR (memory_a = ? AND memory_b = ?))")
        .run(t, o.id, id, id, o.id);
    }
  }

  /** Hard delete. FTS rows and embeddings are removed by trigger and cascade. */
  delete(id: string): boolean {
    const r = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    if (r.changes) {
      this.version++;
      this.onWrite(id);
    }
    return r.changes > 0;
  }

  deleteAll(): number {
    const r = this.db.prepare('DELETE FROM memories').run();
    this.version++;
    return Number(r.changes);
  }

  /** Removes memories whose retention has lapsed. */
  expire(at = now()): number {
    const r = this.db.prepare("DELETE FROM memories WHERE retention = 'expires' AND expires_at IS NOT NULL AND expires_at < ?").run(at);
    if (r.changes) this.version++;
    return Number(r.changes);
  }

  conflicts(): { id: string; a: MemoryDTO | null; b: MemoryDTO | null; kind: string; detail: string; resolution: string | null; createdAt: number }[] {
    const rows = this.db.prepare('SELECT * FROM memory_conflicts ORDER BY created_at DESC LIMIT 100').all() as {
      id: string;
      memory_a: string;
      memory_b: string;
      kind: string;
      detail: string;
      resolution: string | null;
      created_at: number;
    }[];
    return rows.map((r) => ({ id: r.id, a: this.get(r.memory_a), b: this.get(r.memory_b), kind: r.kind, detail: r.detail, resolution: r.resolution, createdAt: r.created_at }));
  }

  resolveConflict(id: string, keep: 'a' | 'b' | 'both'): boolean {
    const c = this.db.prepare('SELECT * FROM memory_conflicts WHERE id = ?').get(id) as { memory_a: string; memory_b: string } | undefined;
    if (!c) return false;
    tx(this.db, () => {
      if (keep !== 'both') {
        const loser = keep === 'a' ? c.memory_b : c.memory_a;
        const winner = keep === 'a' ? c.memory_a : c.memory_b;
        this.db.prepare("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(now(), loser);
        this.db.prepare("UPDATE memories SET status = 'active', updated_at = ? WHERE id = ?").run(now(), winner);
      }
      this.db.prepare('UPDATE memory_conflicts SET resolution = ?, resolved_at = ? WHERE id = ?').run(`owner-kept-${keep}`, now(), id);
    });
    this.version++;
    return true;
  }

  export(): { format: 'cognition.memories'; version: 1; exportedAt: number; memories: MemoryDTO[] } {
    const rows = this.db.prepare(`${SELECT} ORDER BY m.created_at`).all() as unknown as Row[];
    return { format: 'cognition.memories', version: 1, exportedAt: now(), memories: rows.map(toDTO) };
  }

  /** Imports exported memories. Imported items keep provenance but are marked as imports. */
  import(data: unknown): { imported: number; skipped: number } {
    const d = data as { format?: string; memories?: Partial<MemoryDTO>[] };
    if (d?.format !== 'cognition.memories' || !Array.isArray(d.memories)) throw Object.assign(new Error('Not a COGNITION memory export'), { code: 'invalid_import' });
    let imported = 0;
    let skipped = 0;
    tx(this.db, () => {
      for (const m of d.memories!.slice(0, 10_000)) {
        if (!m.title || !m.content || (m.kind !== 'semantic' && m.kind !== 'episodic')) {
          skipped++;
          continue;
        }
        try {
          const r = this.create({
            kind: m.kind,
            title: String(m.title).slice(0, 200),
            content: String(m.content).slice(0, 8000),
            situation: m.situation ?? null,
            objective: m.objective ?? null,
            actions: Array.isArray(m.actions) ? m.actions.map(String).slice(0, 20) : [],
            outcome: m.outcome ?? null,
            evidence: [...(Array.isArray(m.evidence) ? m.evidence : []), { type: 'import', ref: m.id ?? 'unknown' }],
            entities: Array.isArray(m.entities) ? m.entities.map(String) : [],
            source: 'import',
            origin: m.origin === 'observed' ? 'observed' : 'interpreted',
            reliability: typeof m.reliability === 'number' ? Math.min(m.reliability, 0.8) : 0.6,
            status: m.status === 'active' ? 'active' : 'pending_review',
          });
          if (r.deduplicated) skipped++;
          else imported++;
        } catch {
          skipped++;
        }
      }
    });
    return { imported, skipped };
  }
}
