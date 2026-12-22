import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { MemoryStore } from '../memory/store.ts';
import type { Retriever } from '../memory/retrieval.ts';
import type { BrainAdapter } from '../integrations/universal-brain.ts';
import { evaluateExpression } from './math.ts';
import { trimEndChars } from '../util.ts';
import type { ToolDef, ToolRegistry } from './gateway.ts';

const MAX_FILE_BYTES = 200_000;

/** Resolves `rel` inside `root`, rejecting traversal, absolute paths, NUL bytes and symlink escapes. */
export function resolveInside(root: string, rel: string): string {
  if (typeof rel !== 'string' || !rel.trim() || rel.length > 255 || rel.includes('\0')) throw codeErr('invalid_path', 'Invalid file name');
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw codeErr('path_outside_sandbox', 'Absolute paths are not allowed');
  const rootReal = fs.realpathSync(root);
  const target = path.resolve(rootReal, rel);
  if (target !== rootReal && !target.startsWith(rootReal + path.sep)) throw codeErr('path_outside_sandbox', 'That path is outside the COGNITION files folder');
  let probe = target;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const real = fs.realpathSync(probe);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) throw codeErr('path_outside_sandbox', 'That path resolves outside the COGNITION files folder');
  return target;
}

function codeErr(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function weekday(d: Date, tz?: string): string {
  return d.toLocaleDateString('en-US', { weekday: 'long', timeZone: tz });
}

export function registerBuiltinTools(reg: ToolRegistry): void {
  reg.register({
    name: 'clock.now',
    title: 'Clock',
    description: 'Current date, time, weekday and time zone of this computer.',
    signature: '{}',
    input: z.object({}).strict(),
    risk: 'read',
    approval: 'never',
    principals: ['owner', 'guest'],
    timeoutMs: 1000,
    maxOutputChars: 1000,
    run: async () => {
      const d = new Date();
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return {
        iso: d.toISOString(),
        date: d.toLocaleDateString('en-CA', { timeZone: tz }),
        time: d.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false }),
        weekday: weekday(d, tz),
        timezone: tz,
      };
    },
    summarize: (o) => {
      const v = o as { date: string; time: string; weekday: string; timezone: string };
      return `${v.weekday} ${v.date}, ${v.time.slice(0, 5)} (${v.timezone})`;
    },
  });

  reg.register({
    name: 'math.evaluate',
    title: 'Calculator',
    description: 'Evaluates an arithmetic expression exactly (+ - * / ^ %, parentheses, sqrt, abs, round, min, max, log, ln, sin, cos, tan, pi, e). Integers are exact at any size.',
    signature: '{ "expression": string }',
    input: z.object({ expression: z.string().min(1).max(500) }).strict(),
    risk: 'read',
    approval: 'never',
    principals: ['owner', 'guest'],
    timeoutMs: 1000,
    maxOutputChars: 4000,
    run: async ({ expression }) => {
      const r = evaluateExpression(expression);
      return { expression, result: r.result, exact: r.exact };
    },
    summarize: (o) => {
      const v = o as { expression: string; result: string };
      return `${v.expression} = ${v.result.length > 40 ? v.result.slice(0, 40) + '…' : v.result}`;
    },
  });

  reg.register({
    name: 'calendar.offset',
    title: 'Calendar',
    description: 'Adds or subtracts a number of days from today (or from a given YYYY-MM-DD date) and returns the resulting date and weekday.',
    signature: '{ "days": integer, "from"?: "YYYY-MM-DD" }',
    input: z
      .object({
        days: z.number().int().min(-36500).max(36500),
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
      })
      .strict(),
    risk: 'read',
    approval: 'never',
    principals: ['owner', 'guest'],
    timeoutMs: 1000,
    maxOutputChars: 1000,
    run: async ({ days, from }) => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const base = from ? new Date(`${from}T12:00:00Z`) : new Date(`${new Date().toLocaleDateString('en-CA', { timeZone: tz })}T12:00:00Z`);
      if (Number.isNaN(base.getTime())) throw codeErr('invalid_date', 'Invalid date');
      const d = new Date(base.getTime() + days * 86_400_000);
      return { from: base.toISOString().slice(0, 10), days, date: d.toISOString().slice(0, 10), weekday: weekday(d, 'UTC') };
    },
    summarize: (o) => {
      const v = o as { from: string; days: number; date: string; weekday: string };
      return `${v.from} ${v.days >= 0 ? '+' : '−'} ${Math.abs(v.days)} days = ${v.weekday} ${v.date}`;
    },
  });

  reg.register({
    name: 'memory.search',
    title: 'Memory search',
    description: 'Searches this workspace’s stored memories by keyword and meaning.',
    signature: '{ "query": string }',
    input: z.object({ query: z.string().min(1).max(300) }).strict(),
    risk: 'read',
    approval: 'never',
    principals: ['owner', 'guest'],
    timeoutMs: 20_000,
    maxOutputChars: 6000,
    available: (ctx) => (ctx.services.retriever ? null : 'Memory is unavailable'),
    run: async ({ query }, ctx) => {
      const r = await (ctx.services.retriever as Retriever).search(query, { limit: 5, signal: ctx.signal });
      return { mode: r.mode, results: r.candidates.map((c) => ({ id: c.memory.id, title: c.memory.title, content: c.memory.content.slice(0, 600), kind: c.memory.kind })) };
    },
    summarize: (o) => `${(o as { results: unknown[] }).results.length} memories found`,
  });

  reg.register({
    name: 'memory.remember',
    title: 'Remember',
    description: 'Stores a short fact the user explicitly asked to be remembered. Always requires the user’s approval.',
    signature: '{ "title": string, "content": string }',
    input: z.object({ title: z.string().min(1).max(120), content: z.string().min(1).max(2000) }).strict(),
    risk: 'write',
    approval: 'always',
    principals: ['owner', 'guest'],
    timeoutMs: 20_000,
    maxOutputChars: 2000,
    available: (ctx) => (ctx.services.memory ? null : 'Memory is unavailable'),
    describeApproval: (i) => `Save to memory: “${i.content.slice(0, 160)}”`,
    run: async ({ title, content }, ctx) => {
      const store = ctx.services.memory as MemoryStore;
      // Provenance: content the user literally wrote is "observed"; anything paraphrased by the model is "interpreted".
      const norm = (x: string) => trimEndChars(x.toLowerCase().replace(/\s+/g, ' ').trim(), '.!');
      const wanted = norm(content);
      // The whole fact must appear in the user's own words (and be substantive) to count as “observed”.
      const literal = wanted.length >= 8 && norm(ctx.userText).includes(wanted);
      const r = store.create({
        kind: 'semantic',
        title,
        content,
        source: literal ? 'user' : 'conversation',
        origin: literal ? 'observed' : 'interpreted',
        evidence: [{ type: 'cycle', ref: ctx.cycleId ?? 'unknown', note: 'approved by user' }],
        cycleId: ctx.cycleId,
        retention: ctx.principal === 'guest' ? 'session' : 'durable',
        status: 'active',
      });
      return { id: r.memory.id, deduplicated: r.deduplicated, superseded: r.superseded.length, conflicts: r.conflictWith.length };
    },
    summarize: (o) => {
      const v = o as { deduplicated: boolean; superseded: number };
      return v.deduplicated ? 'Already remembered' : v.superseded ? 'Saved — replaced an older, conflicting memory' : 'Saved to memory';
    },
  });

  const filesAvailable = (ctx: { services: Record<string, unknown> }) =>
    typeof ctx.services.filesRoot === 'string' && fs.existsSync(ctx.services.filesRoot as string) ? null : 'The files folder is not available';

  reg.register({
    name: 'files.list',
    title: 'List files',
    description: 'Lists files in the COGNITION files folder (a sandboxed folder inside COGNITION’s data directory).',
    signature: '{ "dir"?: string }',
    input: z.object({ dir: z.string().max(255).optional() }).strict(),
    risk: 'read',
    approval: 'never',
    principals: ['owner'],
    timeoutMs: 3000,
    maxOutputChars: 8000,
    available: filesAvailable,
    run: async ({ dir }, ctx) => {
      const root = ctx.services.filesRoot as string;
      const target = dir ? resolveInside(root, dir) : fs.realpathSync(root);
      const entries = fs.readdirSync(target, { withFileTypes: true }).slice(0, 200);
      return {
        files: entries
          .filter((e) => !e.name.startsWith('.'))
          .map((e) => {
            const st = fs.statSync(path.join(target, e.name));
            return { name: e.name, type: e.isDirectory() ? 'dir' : 'file', bytes: st.size, modified: st.mtime.toISOString().slice(0, 16) };
          }),
      };
    },
    summarize: (o) => `${(o as { files: unknown[] }).files.length} items`,
  });

  reg.register({
    name: 'files.read',
    title: 'Read file',
    description: 'Reads a UTF-8 text file (up to 200 KB) from the COGNITION files folder.',
    signature: '{ "path": string }',
    input: z.object({ path: z.string().min(1).max(255) }).strict(),
    risk: 'read',
    approval: 'never',
    principals: ['owner'],
    timeoutMs: 3000,
    maxOutputChars: 24_000,
    available: filesAvailable,
    run: async ({ path: rel }, ctx) => {
      const target = resolveInside(ctx.services.filesRoot as string, rel);
      const st = fs.statSync(target);
      if (!st.isFile()) throw codeErr('not_a_file', 'Not a file');
      if (st.size > MAX_FILE_BYTES) throw codeErr('too_large', `File is larger than ${MAX_FILE_BYTES / 1000} KB`);
      const buf = fs.readFileSync(target);
      if (buf.includes(0)) throw codeErr('binary', 'That file is not text');
      return { path: rel, bytes: st.size, text: buf.toString('utf8') };
    },
    summarize: (o) => `Read ${(o as { path: string }).path} (${(o as { bytes: number }).bytes} bytes)`,
  });

  reg.register({
    name: 'files.write',
    title: 'Write file',
    description: 'Creates or overwrites a UTF-8 text file in the COGNITION files folder. Always requires the user’s approval.',
    signature: '{ "path": string, "content": string }',
    input: z.object({ path: z.string().min(1).max(255), content: z.string().max(MAX_FILE_BYTES) }).strict(),
    risk: 'write',
    approval: 'always',
    principals: ['owner'],
    timeoutMs: 3000,
    maxOutputChars: 1000,
    available: filesAvailable,
    describeApproval: (i) => `Write ${i.content.length.toLocaleString()} characters to files/${i.path}`,
    run: async ({ path: rel, content }, ctx) => {
      const target = resolveInside(ctx.services.filesRoot as string, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const existed = fs.existsSync(target);
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, target);
      return { path: rel, bytes: Buffer.byteLength(content), overwritten: existed };
    },
    summarize: (o) => `${(o as { overwritten: boolean }).overwritten ? 'Overwrote' : 'Created'} ${(o as { path: string }).path}`,
  });

  reg.register({
    name: 'brain.search',
    title: 'Universal Brain',
    description: 'Searches the owner’s Universal Brain memory store (read-only, optional integration).',
    signature: '{ "query": string }',
    input: z.object({ query: z.string().min(1).max(300) }).strict(),
    risk: 'external',
    approval: 'never',
    principals: ['owner'],
    timeoutMs: 20_000,
    maxOutputChars: 8000,
    available: (ctx) => {
      const b = ctx.services.brain as BrainAdapter | undefined;
      return b?.enabled ? null : 'Universal Brain is not enabled';
    },
    run: async ({ query }, ctx) => (ctx.services.brain as BrainAdapter).search(query, ctx.signal),
    summarize: (o) => `${((o as { results?: unknown[] }).results ?? []).length} results from Universal Brain`,
  });
}
