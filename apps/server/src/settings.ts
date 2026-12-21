import { Settings, type Settings as SettingsT } from '@cognition/contracts';
import type { DB } from './db/database.ts';
import { now, safeJson } from './util.ts';

export const DEFAULT_SETTINGS: SettingsT = {
  defaultProvider: 'ollama',
  defaultModel: '',
  embeddingModel: 'nomic-embed-text:latest',
  contextTokens: 8192,
  temperature: 0.6,
  subsystems: {
    memory: true,
    planning: true,
    tools: true,
    reflection: true,
    consolidation: true,
    compression: true,
    attention: true,
  },
  consolidationMode: 'review',
  budget: {
    maxModelCalls: 4,
    maxToolCalls: 5,
    maxPlanSteps: 5,
    maxOutputTokens: 4096,
    deadlineMs: 240_000,
    approvalTimeoutMs: 300_000,
  },
  providers: {
    ollama: { baseUrl: 'http://127.0.0.1:11434', enabled: true },
    openaiCompatible: [
      { id: 'mlx', label: 'MLX server', baseUrl: 'http://127.0.0.1:8080', enabled: false },
      { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', enabled: false },
    ],
  },
  voice: { sttEndpoint: '', ttsEnabled: true },
  universalBrain: { enabled: false, command: '', args: [] },
  tools: {},
};

/** Owner settings, persisted in the system database. Validated on every read and write. */
export class SettingsStore {
  private cache: SettingsT | null = null;
  private listeners = new Set<(s: SettingsT) => void>();
  private db: DB;

  constructor(db: DB) {
    this.db = db;
  }

  get(): SettingsT {
    if (this.cache) return this.cache;
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'settings'").get() as { value: string } | undefined;
    const stored = safeJson<Partial<SettingsT>>(row?.value, {});
    const merged = deepMerge(DEFAULT_SETTINGS, stored);
    const parsed = Settings.safeParse(merged);
    this.cache = parsed.success ? parsed.data : DEFAULT_SETTINGS;
    return this.cache;
  }

  update(patch: Partial<SettingsT>): SettingsT {
    const next = Settings.parse(deepMerge(this.get(), patch));
    this.db
      .prepare("INSERT INTO settings(key, value, updated_at) VALUES ('settings', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(JSON.stringify(next), now());
    this.cache = next;
    for (const l of this.listeners) l(next);
    return next;
  }

  onChange(fn: (s: SettingsT) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getSecret(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(`secret:${key}`) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSecret(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(`secret:${key}`, value, now());
  }
}

/** Objects merge recursively; arrays and primitives replace. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === undefined) return base;
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== 'object' || base === null || typeof patch !== 'object' || patch === null) {
    return patch as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = deepMerge((base as Record<string, unknown>)[k], v);
  }
  return out as T;
}
