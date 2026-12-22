import fs from 'node:fs';
import path from 'node:path';
import type { ConversationDTO, MessageDTO, MessageStatus, Principal } from '@cognition/contracts';
import { type DB, openDatabase, tx } from './db/database.ts';
import { ObjectiveStore } from './executive/objectives.ts';
import { Embedder, Retriever } from './memory/retrieval.ts';
import { MemoryStore } from './memory/store.ts';
import { ProcedureRegistry } from './procedures/registry.ts';
import { newId, now, safeJson, sha256 } from './util.ts';

interface MsgRow {
  id: string;
  conversation_id: string;
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  cycle_id: string | null;
  meta: string;
  created_at: number;
}

export function msgDTO(r: MsgRow): MessageDTO {
  return { id: r.id, conversationId: r.conversation_id, role: r.role, content: r.content, status: r.status, cycleId: r.cycle_id, createdAt: r.created_at, meta: safeJson(r.meta, {}) };
}

/**
 * One principal's isolated cognitive space. The owner has one; each guest session gets its own,
 * stored in a separate SQLite file. Nothing in a Workspace can reach another Workspace's data.
 */
export class Workspace {
  readonly id: string;
  readonly kind: Principal;
  readonly db: DB;
  readonly file: string;
  readonly memory: MemoryStore;
  readonly retriever: Retriever;
  readonly objectives: ObjectiveStore;
  readonly procedures: ProcedureRegistry;
  readonly filesRoot: string | null;

  constructor(opts: { id: string; kind: Principal; file: string; filesRoot: string | null; embedder: Embedder | null }) {
    this.id = opts.id;
    this.kind = opts.kind;
    this.file = opts.file;
    this.db = openDatabase(opts.file, 'workspace');
    this.memory = new MemoryStore(this.db);
    this.retriever = new Retriever(this.memory, opts.embedder);
    this.objectives = new ObjectiveStore(this.db);
    this.procedures = new ProcedureRegistry(this.db);
    this.procedures.seed();
    this.filesRoot = opts.filesRoot;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }

  // ───────────── conversations ─────────────

  listConversations(limit = 100): ConversationDTO[] {
    const rows = this.db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS n,
                (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY seq DESC LIMIT 1) AS preview
         FROM conversations c ORDER BY c.updated_at DESC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      model: (r.model as string) ?? null,
      provider: (r.provider as string) ?? null,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
      messageCount: r.n as number,
      preview: String(r.preview ?? '').slice(0, 140),
    }));
  }

  createConversation(input: { title?: string; model?: string | null; provider?: string | null }): ConversationDTO {
    const id = newId('cnv');
    const t = now();
    this.db.prepare('INSERT INTO conversations (id, title, model, provider, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(id, input.title || 'New conversation', input.model ?? null, input.provider ?? null, t, t);
    return this.getConversation(id)!;
  }

  getConversation(id: string): ConversationDTO | null {
    return this.listConversationsWhere('c.id = ?', [id])[0] ?? null;
  }

  private listConversationsWhere(where: string, args: string[]): ConversationDTO[] {
    const rows = this.db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS n,
                (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user' ORDER BY seq DESC LIMIT 1) AS preview
         FROM conversations c WHERE ${where}`,
      )
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      model: (r.model as string) ?? null,
      provider: (r.provider as string) ?? null,
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
      messageCount: r.n as number,
      preview: String(r.preview ?? '').slice(0, 140),
    }));
  }

  patchConversation(id: string, patch: { title?: string; model?: string; provider?: string }): ConversationDTO | null {
    const cur = this.getConversation(id);
    if (!cur) return null;
    this.db
      .prepare('UPDATE conversations SET title = ?, model = ?, provider = ?, updated_at = ? WHERE id = ?')
      .run(patch.title ?? cur.title, patch.model ?? cur.model, patch.provider ?? cur.provider, now(), id);
    return this.getConversation(id);
  }

  deleteConversation(id: string): boolean {
    return this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes > 0;
  }

  messages(conversationId: string, opts: { limit?: number; beforeSeq?: number } = {}): MessageDTO[] {
    const rows = (
      opts.beforeSeq
        ? this.db.prepare('SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq').all(conversationId, opts.beforeSeq, opts.limit ?? 500)
        : this.db.prepare('SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq').all(conversationId, opts.limit ?? 500)
    ) as unknown as MsgRow[];
    return rows.map(msgDTO);
  }

  history(conversationId: string): { id: string; seq: number; role: 'user' | 'assistant'; content: string }[] {
    return this.db
      .prepare("SELECT id, seq, role, content FROM messages WHERE conversation_id = ? AND status IN ('complete','interrupted','cancelled') AND content != '' ORDER BY seq")
      .all(conversationId) as { id: string; seq: number; role: 'user' | 'assistant'; content: string }[];
  }

  addMessage(m: { conversationId: string; role: 'user' | 'assistant'; content: string; status: MessageStatus; cycleId: string | null; meta?: MessageDTO['meta'] }): MessageDTO {
    return tx(this.db, () => {
      const id = newId('msg');
      const seq = ((this.db.prepare('SELECT MAX(seq) AS s FROM messages WHERE conversation_id = ?').get(m.conversationId) as { s: number | null }).s ?? 0) + 1;
      const t = now();
      this.db
        .prepare('INSERT INTO messages (id, conversation_id, seq, role, content, status, cycle_id, meta, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, m.conversationId, seq, m.role, m.content, m.status, m.cycleId, JSON.stringify(m.meta ?? {}), t);
      this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, m.conversationId);
      return msgDTO({ id, conversation_id: m.conversationId, seq, role: m.role, content: m.content, status: m.status, cycle_id: m.cycleId, meta: JSON.stringify(m.meta ?? {}), created_at: t });
    });
  }

  updateMessage(id: string, patch: { content?: string; status?: MessageStatus; meta?: MessageDTO['meta'] }): void {
    const sets: string[] = [];
    const args: (string | number)[] = [];
    if (patch.content !== undefined) {
      sets.push('content = ?');
      args.push(patch.content);
    }
    if (patch.status !== undefined) {
      sets.push('status = ?');
      args.push(patch.status);
    }
    if (patch.meta !== undefined) {
      sets.push('meta = ?');
      args.push(JSON.stringify(patch.meta));
    }
    if (!sets.length) return;
    this.db.prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
  }

  getMessage(id: string): MessageDTO | null {
    const r = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MsgRow | undefined;
    return r ? msgDTO(r) : null;
  }

  // ───────────── constraints & summaries (working memory) ─────────────

  activeConstraints(conversationId: string): { id: string; text: string }[] {
    return this.db.prepare('SELECT id, text FROM constraints WHERE conversation_id = ? AND active = 1 ORDER BY created_at').all(conversationId) as { id: string; text: string }[];
  }

  addConstraints(conversationId: string, texts: string[], sourceMessageId: string): number {
    const existing = new Set(this.activeConstraints(conversationId).map((c) => c.text.toLowerCase()));
    let added = 0;
    for (const t of texts) {
      if (existing.has(t.toLowerCase())) continue;
      this.db.prepare('INSERT INTO constraints (id, conversation_id, text, source_message_id, active, created_at) VALUES (?,?,?,?,1,?)').run(newId('con'), conversationId, t, sourceMessageId, now());
      added++;
    }
    // Bound the pinned set: keep the most recent 10.
    this.db
      .prepare('UPDATE constraints SET active = 0 WHERE conversation_id = ? AND active = 1 AND id NOT IN (SELECT id FROM constraints WHERE conversation_id = ? AND active = 1 ORDER BY created_at DESC LIMIT 10)')
      .run(conversationId, conversationId);
    return added;
  }

  setConstraintActive(id: string, active: boolean): boolean {
    return this.db.prepare('UPDATE constraints SET active = ? WHERE id = ?').run(active ? 1 : 0, id).changes > 0;
  }

  latestSummary(conversationId: string): { id: string; version: number; content: string; coversUntilSeq: number; method: string; stale: boolean; createdAt: number } | null {
    const r = this.db.prepare('SELECT * FROM summaries WHERE conversation_id = ? ORDER BY version DESC LIMIT 1').get(conversationId) as Record<string, unknown> | undefined;
    if (!r) return null;
    // A summary is stale if any message it covers changed or disappeared since it was written.
    const stale = !!r.stale || this.coveredHash(conversationId, r.covers_until_seq as number) !== r.source_hash;
    if (stale && !r.stale) this.db.prepare('UPDATE summaries SET stale = 1 WHERE id = ?').run(r.id as string);
    return { id: r.id as string, version: r.version as number, content: r.content as string, coversUntilSeq: r.covers_until_seq as number, method: r.method as string, stale, createdAt: r.created_at as number };
  }

  coveredHash(conversationId: string, untilSeq: number): string {
    const rows = this.db.prepare('SELECT id, content FROM messages WHERE conversation_id = ? AND seq <= ? ORDER BY seq').all(conversationId, untilSeq) as { id: string; content: string }[];
    return sha256(rows.map((r) => `${r.id}:${sha256(r.content)}`).join('|'));
  }

  addSummary(conversationId: string, content: string, coversUntilSeq: number, method: 'model' | 'extractive'): number {
    return tx(this.db, () => {
      const v = ((this.db.prepare('SELECT MAX(version) AS v FROM summaries WHERE conversation_id = ?').get(conversationId) as { v: number | null }).v ?? 0) + 1;
      this.db
        .prepare('INSERT INTO summaries (id, conversation_id, version, covers_until_seq, content, method, source_hash, stale, created_at) VALUES (?,?,?,?,?,?,?,0,?)')
        .run(newId('sum'), conversationId, v, coversUntilSeq, content, method, this.coveredHash(conversationId, coversUntilSeq), now());
      return v;
    });
  }

  /** Startup recovery for work interrupted by a crash or shutdown. */
  recover(): { cycles: number; messages: number; approvals: number; objectives: number } {
    return tx(this.db, () => {
      const cycles = this.db.prepare("UPDATE cycles SET status = 'interrupted', ended_at = ? WHERE status IN ('running','awaiting_approval')").run(now()).changes;
      const messages = this.db.prepare("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'").run().changes;
      const approvals = this.db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending'").run(now()).changes;
      this.db.prepare("UPDATE tool_executions SET status = 'failed', error = 'Interrupted by shutdown', ended_at = ? WHERE status = 'running'").run(now());
      const objectives = this.objectives.recoverInterrupted();
      return { cycles: Number(cycles), messages: Number(messages), approvals: Number(approvals), objectives };
    });
  }
}

/** Opens and caches workspaces. Guest workspaces live in their own files and can be destroyed. */
export class WorkspaceManager {
  private home: string;
  private embedder: Embedder | null;
  private ownerWs: Workspace | null = null;
  private guests = new Map<string, Workspace>();

  private isRegistered: (space: string) => boolean;

  constructor(home: string, embedder: Embedder | null, isRegistered: (space: string) => boolean = () => true) {
    this.home = home;
    this.embedder = embedder;
    this.isRegistered = isRegistered;
  }

  owner(): Workspace {
    if (!this.ownerWs) {
      this.ownerWs = new Workspace({ id: 'owner', kind: 'owner', file: path.join(this.home, 'owner.db'), filesRoot: path.join(this.home, 'files'), embedder: this.embedder });
      this.ownerWs.recover();
    }
    return this.ownerWs;
  }

  guestFile(spaceId: string): string {
    if (!/^gst_[a-z0-9]+$/.test(spaceId)) throw new Error('Invalid guest space id');
    return path.join(this.home, 'guests', `${spaceId}.db`);
  }

  guest(spaceId: string): Workspace {
    let ws = this.guests.get(spaceId);
    if (!ws) {
      // Never (re)create storage for a space that has ended — a late request must not resurrect it.
      if (!this.isRegistered(spaceId)) throw Object.assign(new Error('This guest session has ended'), { code: 'guest_ended' });
      ws = new Workspace({ id: spaceId, kind: 'guest', file: this.guestFile(spaceId), filesRoot: null, embedder: this.embedder });
      ws.recover();
      this.guests.set(spaceId, ws);
    }
    return ws;
  }

  /** Permanently deletes a guest workspace and its files. */
  destroyGuest(spaceId: string): void {
    const ws = this.guests.get(spaceId);
    ws?.close();
    this.guests.delete(spaceId);
    const file = this.guestFile(spaceId);
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
  }

  loadedGuests(): string[] {
    return [...this.guests.keys()];
  }

  closeAll(): void {
    this.ownerWs?.close();
    this.ownerWs = null;
    for (const ws of this.guests.values()) ws.close();
    this.guests.clear();
  }
}
