import { memo } from 'react';

/**
 * The COGNITION wordmark — "Chamfer".
 * Monoline capitals constructed on a 100-unit cap height from straight strokes and 45° cuts,
 * like the bevelled edges of an instrument. One accent only: the lower-left chamfer of the first
 * O is lit in Solar — light catching the edge. No emblem, no monogram: the word is the identity.
 *
 * Optical sizing: thinner strokes at display sizes, heavier at interface sizes, so the mark keeps
 * the same visual weight from the navigation rail to the welcome screen.
 */
const H = 100;
const K = 20; // chamfer depth
const GLYPH_W: Record<string, number> = { C: 76, O: 80, G: 80, N: 80, T: 74 };

function build(s: number, gap: number) {
  const box = (w: number) => [s / 2, w - s / 2, s / 2, H - s / 2] as const;
  const glyph = (ch: string): [string, number] => {
    const w = ch === 'I' ? s : GLYPH_W[ch];
    const [x0, x1, y0, y1] = box(w);
    const k = K;
    switch (ch) {
      case 'O':
        return [`M${x0 + k},${y0}L${x1 - k},${y0}L${x1},${y0 + k}L${x1},${y1 - k}L${x1 - k},${y1}L${x0 + k},${y1}L${x0},${y1 - k}L${x0},${y0 + k}Z`, w];
      case 'C':
        return [`M${x1},${y0 + k}L${x1 - k},${y0}L${x0 + k},${y0}L${x0},${y0 + k}L${x0},${y1 - k}L${x0 + k},${y1}L${x1 - k},${y1}L${x1},${y1 - k}`, w];
      case 'G': {
        const ym = H * 0.54;
        return [`M${x1},${y0 + k}L${x1 - k},${y0}L${x0 + k},${y0}L${x0},${y0 + k}L${x0},${y1 - k}L${x0 + k},${y1}L${x1 - k},${y1}L${x1},${y1 - k}L${x1},${ym}L${x0 + w * 0.5},${ym}`, w];
      }
      case 'N':
        return [`M${x0},${H}L${x0},${y0}L${x1},${y1}L${x1},0`, w];
      case 'I':
        return [`M${s / 2},0L${s / 2},${H}`, w];
      case 'T':
        return [`M0,${y0}L${w},${y0}M${w / 2},${y0}L${w / 2},${H}`, w];
      default:
        return ['', 0];
    }
  };
  let x = 0;
  const paths: string[] = [];
  let accent = '';
  'COGNITION'.split('').forEach((ch, i) => {
    const [d, w] = glyph(ch);
    paths.push(`<path transform="translate(${x.toFixed(2)},0)" d="${d}"/>`);
    if (i === 1) {
      const [x0, , , y1] = box(w);
      accent = `M${(x + x0).toFixed(2)},${y1 - K}L${(x + x0 + K).toFixed(2)},${y1}`;
    }
    x += w + gap;
  });
  return { width: x - gap, paths: paths.join(''), accent };
}

const cache = new Map<string, ReturnType<typeof build>>();

export type WordmarkSize = 'rail' | 'compact' | 'display' | 'hero';
const OPTICAL: Record<WordmarkSize, { stroke: number; gap: number }> = {
  rail: { stroke: 13, gap: 34 },
  compact: { stroke: 11, gap: 32 },
  display: { stroke: 8.5, gap: 32 },
  hero: { stroke: 7.5, gap: 32 },
};

export const Wordmark = memo(function Wordmark({ size = 'rail', className, title = 'COGNITION', lit: litProp }: { size?: WordmarkSize; className?: string; title?: string; lit?: boolean }) {
  // The Solar accent is specified for display sizes only; at interface sizes it reads as a glitch.
  const lit = litProp ?? (size === 'display' || size === 'hero');
  const { stroke, gap } = OPTICAL[size];
  const key = `${stroke}:${gap}`;
  let g = cache.get(key);
  if (!g) {
    g = build(stroke, gap);
    cache.set(key, g);
  }
  const pad = stroke;
  return (
    <svg className={`wordmark wordmark--${size} ${className ?? ''}`} viewBox={`${-pad} ${-pad} ${g.width + pad * 2} ${H + pad * 2}`} role="img" aria-label={title} focusable="false">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
        strokeLinejoin="miter"
        strokeMiterlimit={1.5}
        strokeLinecap="square"
        dangerouslySetInnerHTML={{ __html: g.paths }}
      />
      {lit && <path className="wordmark__lit" d={g.accent} fill="none" strokeWidth={stroke} strokeLinecap="square" />}
    </svg>
  );
});
