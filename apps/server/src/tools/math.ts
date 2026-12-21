/**
 * Safe arithmetic evaluator — a small Pratt parser. No `eval`, no identifiers beyond a fixed
 * whitelist of constants and functions. Integer-only expressions using + - * ^ are evaluated
 * exactly with BigInt, so large products are correct (a common failure of small models).
 */

type Node =
  | { t: 'num'; v: string }
  | { t: 'neg'; e: Node }
  | { t: 'bin'; op: string; l: Node; r: Node }
  | { t: 'call'; fn: string; args: Node[] }
  | { t: 'const'; name: string };

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
  ln: Math.log,
  log: Math.log10,
  log2: Math.log2,
  exp: Math.exp,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export class MathError extends Error {}

function tokenize(src: string): string[] {
  const s = src.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\*\*/g, '^');
  if (s.length > 500) throw new MathError('Expression is too long');
  const tokens: string[] = [];
  const re = /\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+|[a-z_][a-z0-9_]*|[-+*/^%(),])/giy;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(s))) {
    tokens.push(m[1].toLowerCase());
    last = re.lastIndex;
  }
  if (s.slice(last).trim()) throw new MathError(`Unexpected input near “${s.slice(last, last + 10)}”`);
  return tokens;
}

const BP: Record<string, number> = { '+': 10, '-': 10, '*': 20, '/': 20, '%': 20, '^': 30 };

function parse(tokens: string[]): Node {
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const expr = (rbp: number): Node => {
    let left = nud(next());
    while (i < tokens.length && BP[peek()] !== undefined && BP[peek()] > rbp) {
      const op = next();
      left = { t: 'bin', op, l: left, r: expr(op === '^' ? BP[op] - 1 : BP[op]) };
    }
    return left;
  };
  const nud = (tok: string | undefined): Node => {
    if (tok === undefined) throw new MathError('Unexpected end of expression');
    if (/^(\d|\.)/.test(tok)) return { t: 'num', v: tok };
    if (tok === '-') return { t: 'neg', e: expr(25) };
    if (tok === '+') return expr(25);
    if (tok === '(') {
      const e = expr(0);
      if (next() !== ')') throw new MathError('Missing closing parenthesis');
      return e;
    }
    if (Object.hasOwn(FUNCS, tok)) {
      if (next() !== '(') throw new MathError(`${tok} needs parentheses`);
      const args: Node[] = [];
      if (peek() !== ')') {
        do args.push(expr(0));
        while (peek() === ',' && next());
      }
      if (next() !== ')') throw new MathError('Missing closing parenthesis');
      return { t: 'call', fn: tok, args };
    }
    if (Object.hasOwn(CONSTS, tok)) return { t: 'const', name: tok };
    throw new MathError(`Unknown symbol “${tok}”`);
  };
  const root = expr(0);
  if (i < tokens.length) throw new MathError(`Unexpected “${tokens[i]}”`);
  return root;
}

function isIntegerOnly(n: Node): boolean {
  switch (n.t) {
    case 'num':
      return /^\d+$/.test(n.v);
    case 'neg':
      return isIntegerOnly(n.e);
    case 'bin':
      return ['+', '-', '*', '^'].includes(n.op) && isIntegerOnly(n.l) && isIntegerOnly(n.r);
    default:
      return false;
  }
}

function evalBig(n: Node): bigint {
  switch (n.t) {
    case 'num':
      return BigInt(n.v);
    case 'neg':
      return -evalBig(n.e);
    case 'bin': {
      const l = evalBig(n.l);
      const r = evalBig(n.r);
      if (n.op === '+') return l + r;
      if (n.op === '-') return l - r;
      if (n.op === '*') return l * r;
      if (r < 0n) throw new MathError('negative exponent');
      if (r > 4096n) throw new MathError('Exponent too large');
      return l ** r;
    }
    default:
      throw new MathError('not integer');
  }
}

function evalNum(n: Node): number {
  switch (n.t) {
    case 'num':
      return Number(n.v);
    case 'const':
      return CONSTS[n.name];
    case 'neg':
      return -evalNum(n.e);
    case 'call':
      return FUNCS[n.fn](...n.args.map(evalNum));
    case 'bin': {
      const l = evalNum(n.l);
      const r = evalNum(n.r);
      switch (n.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          if (r === 0) throw new MathError('Division by zero');
          return l / r;
        case '%':
          if (r === 0) throw new MathError('Division by zero');
          return l % r;
        default:
          return l ** r;
      }
    }
  }
}

export function evaluateExpression(src: string): { result: string; exact: boolean } {
  const ast = parse(tokenize(src));
  if (isIntegerOnly(ast)) {
    try {
      const v = evalBig(ast);
      const s = v.toString();
      if (s.length > 2000) throw new MathError('Result is too large to display');
      return { result: s, exact: true };
    } catch (err) {
      if (err instanceof MathError && err.message !== 'negative exponent') throw err;
    }
  }
  const v = evalNum(ast);
  if (!Number.isFinite(v)) throw new MathError('Result is not a finite number');
  const rounded = Math.abs(v) < 1e15 ? Number(v.toPrecision(15)) : v;
  return { result: String(rounded), exact: Number.isInteger(rounded) && Math.abs(rounded) < Number.MAX_SAFE_INTEGER };
}
