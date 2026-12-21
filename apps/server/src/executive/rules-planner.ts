import type { Plan, PlannedStep } from './planner.ts';

/**
 * Deterministic fast-path planner. Handles requests whose plan is unambiguous — a bare
 * arithmetic expression, a day offset, today's date/time, an explicit “remember that …” —
 * without spending a model call. Anything else returns null and goes to the model planner.
 * Precision over recall: a rule fires only when the whole request fits its pattern.
 */
const ARITH_PREFIX = /^(?:please\s+)?(?:what(?:'s| is)|compute|calculate|evaluate|work out|how much is|solve)\s+/i;
const ARITH_SUFFIX = /(?:\s*(?:\?|exactly|precisely|please|give (?:me )?the exact (?:number|answer|result|value)|\.|!))+\s*$/i;
const ARITH_BODY = /^[\d\s+\-*/^×÷().,%]+$/;
const OPERATOR = /\d\s*[-+*/^×÷%]\s*[\d(]/;
const REMEMBER = /^(?:please\s+)?(?:remember|note|keep in mind|don['’]t forget)(?:\s+that)?[:,]?\s+(.{3,400}?)[.!]?$/i;
const TODAY = /\b(?:what(?:'s| is) (?:the )?(?:date|time|day)(?: (?:today|now|it is))?|today['’]s date|what day is (?:it|today)|current (?:date|time)|what time is it)\b/i;
const OFFSET = /\b(?:in\s+(\d{1,5})\s+(day|week)s?|(\d{1,5})\s+(day|week)s?\s+(?:from now|from today|after today|later|ahead)|(\d{1,5})\s+(day|week)s?\s+ago)\b/i;
const RELDAY = /\b(tomorrow|yesterday)\b/i;
const DATE_Q = /\b(?:day|date|weekday|when|which day)\b/i;

export function rulesPlan(request: string, usable: Set<string>, maxSteps: number): Plan | null {
  const text = request.trim().replace(/\s+/g, ' ');
  if (text.length > 400) return null;
  const steps: PlannedStep[] = [];

  const rem = text.match(REMEMBER);
  if (rem && usable.has('memory.remember') && !/[?]/.test(text)) {
    const fact = rem[1].trim();
    steps.push({ title: 'Store the fact in memory', tool: 'memory.remember', args: { title: fact.slice(0, 80), content: fact } });
    return { goal: `Remember: ${fact.slice(0, 100)}`, steps };
  }

  // Compound requests (“X and what is Y”) are not fully covered by any single rule.
  if (/\b(?:and|then|also)\s+(?:what|how|who|where|when|which|calculate|compute|tell|remember)\b/i.test(text) || (text.match(/\?/g) ?? []).length > 1) return null;

  const body = text.replace(ARITH_PREFIX, '').replace(ARITH_SUFFIX, '').replace(/(\d),(?=\d{3}\b)/g, '$1');
  if (ARITH_BODY.test(body) && OPERATOR.test(body) && usable.has('math.evaluate')) {
    steps.push({ title: 'Evaluate the arithmetic exactly', tool: 'math.evaluate', args: { expression: body.trim().replace(/×/g, '*').replace(/÷/g, '/') } });
    return { goal: `Compute ${body.trim()}`, steps };
  }

  // From here on, any arithmetic left in the request means no date/time rule covers it.
  if (OPERATOR.test(text)) return null;
  if (DATE_Q.test(text) && usable.has('calendar.offset')) {
    const m = text.match(OFFSET);
    if (m) {
      const n = Number(m[1] ?? m[3] ?? m[5]);
      const unit = (m[2] ?? m[4] ?? m[6]).toLowerCase();
      const days = (unit === 'week' ? 7 : 1) * n * (m[5] ? -1 : 1);
      steps.push({ title: `Find the date ${Math.abs(days)} days ${days < 0 ? 'ago' : 'from today'}`, tool: 'calendar.offset', args: { days } });
    } else {
      const r = text.match(RELDAY);
      if (r) steps.push({ title: `Find ${r[1].toLowerCase()}’s date`, tool: 'calendar.offset', args: { days: r[1].toLowerCase() === 'tomorrow' ? 1 : -1 } });
    }
  }
  if (!steps.length && TODAY.test(text) && usable.has('clock.now')) {
    steps.push({ title: 'Read the current date and time', tool: 'clock.now', args: {} });
  }
  if (!steps.length) return null;
  return { goal: text.slice(0, 120), steps: steps.slice(0, maxSteps) };
}
