import { trimEndChars } from '../util.ts';
/**
 * Deterministic outcome evaluation. Every check is computed from observable evidence (tool
 * results, constraints, the answer text). Model self-assessment is never used as proof.
 */
export interface EvaluationCheck {
  name: string;
  ok: boolean;
  detail: string;
  severity: 'fail' | 'warn';
  correction?: string;
}

export interface EvaluationInput {
  question: string;
  answer: string;
  toolOutcomes: { tool: string; ok: boolean; output: unknown; summary: string; errorCode?: string }[];
  constraints: string[];
  memoriesUsed: { content: string }[];
}

const digitsOnly = (s: string) => s.replace(/[\s,_ ]/g, '');

export function evaluateOutcome(input: EvaluationInput): { verdict: 'pass' | 'warn' | 'fail'; checks: EvaluationCheck[] } {
  const checks: EvaluationCheck[] = [];
  const answer = input.answer.trim();

  checks.push({ name: 'non-empty answer', ok: answer.length > 0, detail: answer.length ? `${answer.length} characters` : 'The model returned no visible text', severity: 'fail', correction: 'Write a complete answer.' });
  checks.push({ name: 'no reasoning leak', ok: !/<\/?think>/i.test(answer), detail: 'Checks that no raw reasoning markup reached the answer', severity: 'fail' });

  for (const t of input.toolOutcomes.filter((o) => o.ok)) {
    const out = t.output as Record<string, unknown> | null;
    if (t.tool === 'math.evaluate' && out && typeof out.result === 'string') {
      const expected = digitsOnly(out.result);
      const present = digitsOnly(answer).includes(expected) || answer.includes(out.result);
      checks.push({
        name: 'uses calculator result',
        ok: present,
        detail: present ? `Answer contains ${out.result}` : `Answer does not contain the computed result ${out.result}`,
        severity: 'fail',
        correction: `The calculator computed ${out.expression} = ${out.result}. State this exact result.`,
      });
    }
    if (t.tool === 'calendar.offset' && out && typeof out.date === 'string') {
      const present = answer.includes(String(out.date)) || answer.toLowerCase().includes(String(out.weekday).toLowerCase());
      checks.push({
        name: 'uses calendar result',
        ok: present,
        detail: present ? `Answer mentions ${out.weekday} ${out.date}` : `Answer omits the computed date ${out.weekday} ${out.date}`,
        severity: 'fail',
        correction: `The calendar tool computed ${out.weekday}, ${out.date}. Use exactly this.`,
      });
    }
    if (t.tool === 'clock.now' && out && /\b(today|date|day|time)\b/i.test(input.question)) {
      const present = [out.date, out.weekday, String(out.time ?? '').slice(0, 5)].some((v) => v && answer.toLowerCase().includes(String(v).toLowerCase()));
      checks.push({ name: 'uses clock result', ok: present, detail: present ? 'Answer reflects the clock reading' : 'Answer does not reflect the clock reading', severity: 'warn', correction: `The clock reads ${out.weekday} ${out.date} ${out.time} (${out.timezone}).` });
    }
  }

  const claimsSave = /\b(i(?:'ve| have)? (?:saved|stored|remembered|noted|written|wrote|created the file))\b/i.test(answer);
  const savedOk = input.toolOutcomes.some((o) => o.ok && (o.tool === 'memory.remember' || o.tool === 'files.write'));
  if (claimsSave) {
    checks.push({
      name: 'no unsupported action claims',
      ok: savedOk,
      detail: savedOk ? 'Claimed action is backed by a successful tool execution' : 'Answer claims to have saved something, but no save succeeded',
      severity: 'fail',
      correction: 'Nothing was saved. Do not claim that anything was saved or written.',
    });
  }
  const denied = input.toolOutcomes.filter((o) => !o.ok);
  if (denied.length) {
    const acknowledges = /\b(couldn['’]t|could not|unable|didn['’]t|did not|declined|denied|failed|not (?:able|saved|run)|wasn['’]t)\b/i.test(answer);
    checks.push({
      name: 'acknowledges failed steps',
      ok: acknowledges,
      detail: acknowledges ? 'Answer acknowledges that a step did not complete' : `${denied.length} step(s) failed or were declined, and the answer does not say so`,
      severity: 'warn',
      correction: `These steps did not complete: ${denied.map((d) => `${d.tool} (${d.summary})`).join('; ')}. Say so plainly.`,
    });
  }

  for (const c of input.constraints) {
    const words = c.match(/\b(?:under|fewer than|less than|at most|no more than|max(?:imum)?(?: of)?)\s+(\d{1,4})\s+words\b/i);
    if (words) {
      const limit = Number(words[1]);
      const count = answer.split(/\s+/).filter(Boolean).length;
      checks.push({ name: 'word limit', ok: count <= limit, detail: `${count} words (limit ${limit})`, severity: 'fail', correction: `Answer in at most ${limit} words.` });
    }
    const start = c.match(/\b(?:start|begin) (?:every|each|your|all)?\s*(?:answer|response|reply|message)s? with\s+["“']([^"”']{1,40})["”']/i);
    if (start) {
      const ok = answer.toLowerCase().startsWith(start[1].toLowerCase());
      checks.push({ name: 'required opening', ok, detail: ok ? `Starts with “${start[1]}”` : `Does not start with “${start[1]}”`, severity: 'fail', correction: `Begin the answer with exactly “${start[1]}”.` });
    }
    const end = c.match(/\b(?:end|finish) (?:every|each|your|all)?\s*(?:answer|response|reply|message)s? with\s+["“']([^"”']{1,40})["”']/i);
    if (end) {
      const ok = trimEndChars(answer, ' \n\t.!').toLowerCase().endsWith(trimEndChars(end[1].toLowerCase(), '.!'));
      checks.push({ name: 'required closing', ok, detail: ok ? `Ends with “${end[1]}”` : `Does not end with “${end[1]}”`, severity: 'fail', correction: `End the answer with exactly “${end[1]}”.` });
    }
    const never = c.match(/\b(?:never|don['’]t|do not) (?:use|say|mention|write) (?:the word )?["“']([^"”']{1,40})["”']/i);
    if (never) {
      const ok = !answer.toLowerCase().includes(never[1].toLowerCase());
      checks.push({ name: 'forbidden word', ok, detail: ok ? `Avoids “${never[1]}”` : `Uses “${never[1]}”`, severity: 'fail', correction: `Do not use “${never[1]}”.` });
    }
  }

  if (input.memoriesUsed.length) {
    const terms = new Set(
      input.memoriesUsed
        .flatMap((m) => m.content.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])
        .filter((w) => !/^(that|this|with|from|have|they|their|what|when|where|which|user|about|would)$/.test(w)),
    );
    const qTerms = new Set(input.question.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
    const distinctive = [...terms].filter((t) => !qTerms.has(t));
    const grounded = distinctive.some((t) => answer.toLowerCase().includes(t));
    checks.push({ name: 'grounded in retrieved memory', ok: grounded || distinctive.length === 0, detail: grounded ? 'Answer uses information from retrieved memory' : 'Answer does not use retrieved memory (may be fine)', severity: 'warn' });
  }

  const fail = checks.some((c) => !c.ok && c.severity === 'fail');
  const warn = checks.some((c) => !c.ok && c.severity === 'warn');
  return { verdict: fail ? 'fail' : warn ? 'warn' : 'pass', checks };
}
