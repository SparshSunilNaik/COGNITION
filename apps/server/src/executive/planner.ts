import { z } from 'zod';
import type { ToolDef } from '../tools/gateway.ts';
import type { ProcedureDef } from '../procedures/registry.ts';

export interface PlannedStep {
  title: string;
  tool: string;
  args: Record<string, unknown>;
}
export interface Plan {
  goal: string;
  steps: PlannedStep[];
}

export function planSchema(toolNames: string[], maxSteps: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      goal: { type: 'string' },
      steps: {
        type: 'array',
        maxItems: maxSteps,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            tool: { type: 'string', enum: toolNames.length ? toolNames : ['none'] },
            args: { type: 'object' },
          },
          required: ['title', 'tool', 'args'],
        },
      },
    },
    required: ['goal', 'steps'],
  };
}

export function plannerMessages(opts: { request: string; tools: ToolDef<any>[]; procedures: ProcedureDef[]; maxSteps: number; recent?: string }) {
  const toolLines = [
    ...opts.tools.map((t) => `- ${t.name} ${t.signature}: ${t.description}${t.approval === 'always' ? ' (asks the user first)' : ''}`),
    ...opts.procedures.map((p) => `- procedure:${p.id} ${p.signature}: ${p.description}`),
  ];
  const system = [
    'You are the planning component of COGNITION. You do NOT answer the user. You decide which tools must run before the answer is written, and output only JSON.',
    `Use at most ${opts.maxSteps} steps. Use only these tools, with exactly these argument shapes:`,
    toolLines.join('\n'),
    'Rules:',
    '- Use math.evaluate for any arithmetic beyond trivial mental math; put the full expression in one step.',
    '- Use clock.now or calendar.offset for anything about today, dates, weekdays or times — you do not know the current date.',
    '- Use memory.remember only when the user explicitly asks you to remember something.',
    '- If no tool is needed, return {"goal": "...", "steps": []}.',
    '- Never invent tools. Never include tools “just in case”.',
  ].join('\n');
  const user = `${opts.recent ? `RECENT CONTEXT: ${opts.recent}\n` : ''}REQUEST: ${opts.request}`;
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: user },
  ];
}

const RawPlan = z.object({
  goal: z.string().max(500).default(''),
  steps: z
    .array(
      z.object({
        title: z.string().max(300).default(''),
        tool: z.string().max(100),
        args: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .max(20),
});

/**
 * Parses and validates planner output. Model output is untrusted: unknown tools are dropped,
 * the step count is capped, and exact duplicate steps are removed. Arguments are validated
 * later by the tool gateway against each tool's schema.
 */
export function parsePlan(raw: string, allowed: Set<string>, maxSteps: number): { plan: Plan | null; error?: string; dropped: string[] } {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { plan: null, error: 'Planner returned no JSON object', dropped: [] };
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { plan: null, error: 'Planner returned malformed JSON', dropped: [] };
  }
  const parsed = RawPlan.safeParse(json);
  if (!parsed.success) return { plan: null, error: `Planner output failed validation: ${parsed.error.issues[0]?.message}`, dropped: [] };
  const dropped: string[] = [];
  const seen = new Set<string>();
  const steps: PlannedStep[] = [];
  for (const s of parsed.data.steps) {
    if (s.tool === 'none') continue;
    if (!allowed.has(s.tool)) {
      dropped.push(s.tool);
      continue;
    }
    const key = `${s.tool}:${JSON.stringify(s.args)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push({ title: s.title || s.tool, tool: s.tool, args: s.args });
    if (steps.length >= maxSteps) break;
  }
  return { plan: { goal: parsed.data.goal || 'Answer the request', steps }, dropped };
}
