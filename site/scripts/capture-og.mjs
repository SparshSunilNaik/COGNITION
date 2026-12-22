/**
 * Renders the social preview image (site/public/og.png, 1200×630) from the showcase hero itself.
 *   node site/scripts/capture-og.mjs [http://127.0.0.1:5180/COGNITION/]
 */
import { chromium } from '@playwright/test';
import path from 'node:path';
const base = process.argv[2] ?? 'http://127.0.0.1:5180/COGNITION/';
const browser = await chromium.launch();
const p = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
await p.goto(base);
await p.addStyleTag({
  content: `.nav,.hero__spec,.hero__links,.hero__actions,.hero__cue,.hero__lead,.rules,.hero__frame{display:none!important}
  .hero{min-height:630px!important;height:630px;padding:0!important;align-items:center}
  .hero__inner{padding:0 72px!important;max-width:none!important}
  .hero__grid{grid-template-columns:1fr!important}
  .hero__kicker{margin-bottom:40px!important}`,
});
await p.waitForTimeout(800);
await p.screenshot({ path: path.resolve(import.meta.dirname, '../public/og.png') });
await browser.close();
console.log('wrote site/public/og.png');
