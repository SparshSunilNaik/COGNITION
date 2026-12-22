import type { Depth, DepthRequest, Subsystems } from '@cognition/contracts';

/**
 * Adaptive execution depth, decided deterministically (no model call):
 *  - direct:     greetings, chit-chat, self-contained questions → one model call
 *  - recall:     references to the user, the past, or stored knowledge → memory retrieval + one call
 *  - deliberate: arithmetic, dates/times, files, explicit multi-step or "remember" requests → plan + tools
 */
const GREETING = /^(hi|hello|hey|yo|hiya|good (morning|afternoon|evening)|thanks|thank you|cheers|ok(ay)?|cool|nice|great|bye|goodbye|gm|gn)\b[\s!.,?]*$/i;
const RECALL =
  /\b(remember(ed)?|recall|last time|earlier|before|previously|you told me|i told you|i said|i mentioned|my|mine|our|about me|do you know|what did|what was|what is my|who is my|where do i|preferences?|favou?rite|notes?)\b/i;
const ARITH = /\d\s*(?:[-+*/^×÷x]|\bplus\b|\bminus\b|\btimes\b|\bdivided by\b|\bto the power of\b)\s*\(?-?\d/i;
const TIME = /\b(today|tomorrow|yesterday|date|time is it|what time|weekday|day of the week|days? (from|after|until|ago)|weeks? (from|ago)|current(ly)? (date|time))\b/i;
const FILES = /\b(files?|folder|document|read the|write (a|the|to) file|save (it|this) (to|as))\b/i;
const REMEMBER = /\b(remember (that|this|my)|don['’]t forget|note that|save (this|that) to memory|keep in mind)\b/i;
const MULTISTEP = /\b(step[- ]by[- ]step|plan|first .* then|and then|calculate|compute|work out)\b/i;

export function decideDepth(fullText: string, requested: DepthRequest, subsystems: Subsystems): { depth: Depth; reason: string } {
  // Heuristics only need the opening of a message; bounding the input keeps every regex linear-time safe.
  const text = fullText.slice(0, 4000);
  const clampToAvailable = (d: Depth, reason: string): { depth: Depth; reason: string } => {
    if (d === 'deliberate' && !(subsystems.planning && subsystems.tools)) {
      return subsystems.memory ? { depth: 'recall', reason: `${reason} — planning/tools disabled, using recall` } : { depth: 'direct', reason: `${reason} — planning/tools disabled` };
    }
    if (d === 'recall' && !subsystems.memory) return { depth: 'direct', reason: `${reason} — memory disabled` };
    return { depth: d, reason };
  };
  if (requested !== 'auto') return clampToAvailable(requested, 'requested in the composer');
  const t = text.trim();
  if (t.length < 40 && GREETING.test(t)) return { depth: 'direct', reason: 'greeting or acknowledgement' };
  if (REMEMBER.test(t)) return clampToAvailable('deliberate', 'explicit request to remember');
  if (ARITH.test(t)) return clampToAvailable('deliberate', 'arithmetic detected');
  if (TIME.test(t)) return clampToAvailable('deliberate', 'needs the current date or time');
  if (FILES.test(t) && /\b(list|read|open|show|write|save|create)\b/i.test(t)) return clampToAvailable('deliberate', 'file operation requested');
  if (MULTISTEP.test(t) && t.length > 60 && /\d/.test(t)) return clampToAvailable('deliberate', 'multi-step task with quantities');
  if (RECALL.test(t)) return clampToAvailable('recall', 'refers to you, the past or stored knowledge');
  if (t.length > 120) return clampToAvailable('recall', 'substantial question — checking memory for relevant context');
  return { depth: 'direct', reason: 'self-contained message' };
}
