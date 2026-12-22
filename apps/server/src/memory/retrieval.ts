import type { MemoryDTO } from '@cognition/contracts';
import type { DB } from '../db/database.ts';
import type { ProviderRegistry } from '../providers/registry.ts';
import { type MemoryStore } from './store.ts';
import { now } from '../util.ts';

const STOPWORDS = new Set(
  'a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our should so than that the their them then there these they this to was we were what when where which who whom why will with would you your about tell please know remember recall'.split(
    ' ',
  ),
);

export function queryTerms(q: string): string[] {
  const terms = q
    .toLowerCase()
    .normalize('NFKD')
    .match(/[\p{L}\p{N}]+/gu);
  return [...new Set((terms ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t)))].slice(0, 24);
}

/** Builds a safe FTS5 MATCH expression: every term quoted (no operator injection), prefix-matched, OR-joined. */
export function ftsQuery(q: string): string | null {
  const terms = queryTerms(q);
  if (!terms.length) return null;
  return terms.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

export interface Candidate {
  memory: MemoryDTO;
  lexicalRank: number | null;
  lexicalScore: number | null;
  semanticScore: number | null;
  /** Fraction of the query's content terms that appear in the memory (absolute, not rank-relative). */
  coverage: number;
  fused: number;
}

/** Absolute lexical evidence: how many of the query's content terms (prefix-matched) a memory contains. */
export function termCoverage(terms: string[], m: MemoryDTO): number {
  if (!terms.length) return 0;
  const words = new Set(`${m.title} ${m.content} ${m.entities.join(' ')} ${m.situation ?? ''} ${m.outcome ?? ''}`.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]+/gu) ?? []);
  let hit = 0;
  for (const t of terms) {
    for (const w of words) {
      if (w.startsWith(t) || (t.length > 4 && t.startsWith(w) && w.length >= 4)) {
        hit++;
        break;
      }
    }
  }
  return hit / terms.length;
}

export interface SearchResult {
  candidates: Candidate[];
  mode: 'lexical' | 'hybrid' | 'none';
  ms: number;
  degraded?: string;
}

/** Embedding access with graceful degradation: any failure yields `null`, never an exception. */
export class Embedder {
  private registry: ProviderRegistry;
  private getConfig: () => { provider: string; model: string };
  lastError: string | null = null;
  disabledUntil = 0;

  constructor(registry: ProviderRegistry, getConfig: () => { provider: string; model: string }) {
    this.registry = registry;
    this.getConfig = getConfig;
  }

  get modelId(): string {
    const c = this.getConfig();
    return `${c.provider}/${c.model}`;
  }

  async embed(texts: string[], kind: 'query' | 'document', signal?: AbortSignal): Promise<number[][] | null> {
    const { provider, model } = this.getConfig();
    if (!model || Date.now() < this.disabledUntil) return null;
    if (!this.registry.has(provider)) {
      this.lastError = `Embedding provider ${provider} is not configured`;
      return null;
    }
    const p = this.registry.get(provider);
    if (!p.embed) {
      this.lastError = `${p.label} does not support embeddings`;
      return null;
    }
    const prefix = /nomic/i.test(model) ? (kind === 'query' ? 'search_query: ' : 'search_document: ') : '';
    try {
      const out = await p.embed(model, texts.map((t) => prefix + t.slice(0, 6000)), signal ?? AbortSignal.timeout(20_000));
      this.lastError = null;
      return out;
    } catch (err) {
      this.lastError = (err as Error).message;
      // Back off briefly so an unavailable embedder does not add latency to every turn.
      this.disabledUntil = Date.now() + 30_000;
      return null;
    }
  }
}

function toBlob(v: number[]): Uint8Array {
  return new Uint8Array(new Float32Array(v).buffer);
}

function fromBlob(b: Uint8Array): Float32Array {
  const copy = new Uint8Array(b);
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

function norm(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s) || 1;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>, nb?: number): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot / (norm(a) * (nb ?? norm(b)));
}

/**
 * Hybrid retrieval: SQLite FTS5 (BM25) fused with exact cosine similarity over local embeddings
 * using Reciprocal Rank Fusion. Lexical search is always available; semantic search is used only
 * when an embedding provider answers.
 */
export class Retriever {
  private store: MemoryStore;
  private embedder: Embedder | null;
  private index: { version: number; model: string; items: { id: string; vec: Float32Array; norm: number; status: string }[] } | null = null;

  constructor(store: MemoryStore, embedder: Embedder | null) {
    this.store = store;
    this.embedder = embedder;
  }

  get db(): DB {
    return this.store.db;
  }

  /** Computes embeddings for memories that lack one (or whose content changed). */
  async indexPending(limit = 64, signal?: AbortSignal): Promise<{ indexed: number; error?: string }> {
    if (!this.embedder) return { indexed: 0, error: 'No embedder configured' };
    const rows = this.db
      .prepare(
        `SELECT m.id, m.title, m.content, m.content_hash FROM memories m
         LEFT JOIN memory_embeddings e ON e.memory_id = m.id
         WHERE m.status IN ('active','pending_review') AND (e.memory_id IS NULL OR e.content_hash != m.content_hash OR e.model != ?)
         LIMIT ?`,
      )
      .all(this.embedder.modelId, limit) as { id: string; title: string; content: string; content_hash: string }[];
    if (!rows.length) return { indexed: 0 };
    const vecs = await this.embedder.embed(
      rows.map((r) => `${r.title}\n${r.content}`),
      'document',
      signal,
    );
    if (!vecs) return { indexed: 0, error: this.embedder.lastError ?? 'Embedding unavailable' };
    const ins = this.db.prepare(
      'INSERT INTO memory_embeddings (memory_id, model, dim, vector, content_hash, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET model=excluded.model, dim=excluded.dim, vector=excluded.vector, content_hash=excluded.content_hash, created_at=excluded.created_at',
    );
    rows.forEach((r, i) => {
      // The memory may have been deleted while embedding was in flight.
      if (this.store.get(r.id)) ins.run(r.id, this.embedder!.modelId, vecs[i].length, toBlob(vecs[i]), r.content_hash, now());
    });
    this.index = null;
    return { indexed: rows.length };
  }

  private vectorIndex() {
    const model = this.embedder?.modelId ?? '';
    if (this.index && this.index.version === this.store.version && this.index.model === model) return this.index;
    const rows = this.db
      .prepare(
        `SELECT e.memory_id AS id, e.vector, m.status FROM memory_embeddings e JOIN memories m ON m.id = e.memory_id
         WHERE e.model = ? AND e.content_hash = m.content_hash AND m.status IN ('active','pending_review')`,
      )
      .all(model) as { id: string; vector: Uint8Array; status: string }[];
    const items = rows.map((r) => {
      const vec = fromBlob(r.vector);
      return { id: r.id, vec, norm: norm(vec), status: r.status };
    });
    this.index = { version: this.store.version, model, items };
    return this.index;
  }

  async search(
    query: string,
    opts: { limit?: number; includePending?: boolean; semantic?: boolean; signal?: AbortSignal; minSemantic?: number } = {},
  ): Promise<SearchResult> {
    const t0 = performance.now();
    const limit = opts.limit ?? 12;
    const statuses = opts.includePending ? "('active','pending_review')" : "('active')";
    const lexical = new Map<string, { rank: number; score: number }>();
    const fts = ftsQuery(query);
    if (fts) {
      try {
        const rows = this.db
          .prepare(
            `SELECT m.id, bm25(memories_fts, 4.0, 1.0, 2.0) AS score FROM memories_fts
             JOIN memories m ON m.rowid = memories_fts.rowid
             WHERE memories_fts MATCH ? AND m.status IN ${statuses}
             ORDER BY score LIMIT 40`,
          )
          .all(fts) as { id: string; score: number }[];
        rows.forEach((r, i) => lexical.set(r.id, { rank: i + 1, score: -r.score }));
      } catch {
        /* malformed FTS input is already prevented by quoting; treat any residual failure as no lexical hits */
      }
    }

    const semantic = new Map<string, { rank: number; score: number }>();
    let mode: SearchResult['mode'] = fts ? 'lexical' : 'none';
    let degraded: string | undefined;
    if (opts.semantic !== false && this.embedder) {
      await this.indexPending(64, opts.signal).catch(() => undefined);
      const idx = this.vectorIndex();
      if (idx.items.length) {
        const qv = await this.embedder.embed([query], 'query', opts.signal);
        if (qv) {
          const min = opts.minSemantic ?? 0.5;
          const scored = idx.items
            .filter((it) => opts.includePending || it.status === 'active')
            .map((it) => ({ id: it.id, score: cosine(qv[0], it.vec, it.norm) }))
            .filter((s) => s.score >= min)
            .sort((a, b) => b.score - a.score)
            .slice(0, 40);
          scored.forEach((s, i) => semantic.set(s.id, { rank: i + 1, score: s.score }));
          mode = 'hybrid';
        } else {
          degraded = `Semantic search unavailable: ${this.embedder.lastError ?? 'embedding failed'}. Using lexical search.`;
        }
      }
    } else if (opts.semantic !== false) {
      degraded = 'No embedding provider configured. Using lexical search.';
    }

    const ids = new Set([...lexical.keys(), ...semantic.keys()]);
    const K = 60;
    const fusedList = [...ids].map((id) => {
      const l = lexical.get(id);
      const s = semantic.get(id);
      return { id, l, s, fused: (l ? 1 / (K + l.rank) : 0) + (s ? 1 / (K + s.rank) : 0) };
    });
    fusedList.sort((a, b) => b.fused - a.fused);
    const top = fusedList.slice(0, limit);
    const memories = new Map(this.store.getMany(top.map((t) => t.id)).map((m) => [m.id, m]));
    const maxLex = Math.max(1e-9, ...[...lexical.values()].map((v) => v.score));
    const terms = queryTerms(query);
    const candidates: Candidate[] = top
      .filter((t) => memories.has(t.id))
      .map((t) => ({
        memory: memories.get(t.id)!,
        coverage: termCoverage(terms, memories.get(t.id)!),
        lexicalRank: t.l?.rank ?? null,
        lexicalScore: t.l ? t.l.score / maxLex : null,
        semanticScore: t.s?.score ?? null,
        fused: t.fused,
      }));
    return { candidates, mode, ms: Math.round(performance.now() - t0), degraded };
  }
}
