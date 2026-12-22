/**
 * Captures the showcase's product screenshots from the interactive demonstration — COGNITION's real
 * web client rendering the recorded session (synthetic data). Run against `npm run site:dev`.
 *
 *   node site/scripts/capture-shots.mjs [http://127.0.0.1:5180/COGNITION/]
 */
import { chromium } from '@playwright/test';
import path from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:5180/COGNITION/';
const out = path.resolve(import.meta.dirname, '../src/assets/shots');
const conv = { code: 'cnv_0mxy1odhh4ff85e958f7f', bike: 'cnv_0mxy1m9jufe353768c336', math: 'cnv_0mxy1lqeq26bb05bac4fc' };
const browser = await chromium.launch();
const jpeg = { type: 'jpeg', quality: 82 };

async function page(w = 1440, h = 900, dpr = 1.5) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  await p.goto(`${base}demo/`);
  await p.waitForSelector('.starter');
  await p.waitForTimeout(500);
  return p;
}
const settle = (p, ms = 900) => p.waitForTimeout(ms);

let p = await page();
await p.screenshot({ ...jpeg, path: `${out}/welcome.jpg` });

// Interface: one conversation, two recorded turns (exact arithmetic, then recall).
await p.locator('.starter', { hasText: '7^23' }).click();
await p.locator('.msg-actions').first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('What do you know about my cargo bike project?');
await p.keyboard.press('Enter');
await p.waitForFunction(() => document.querySelectorAll('.msg-actions').length >= 2, null, { timeout: 60000 });
await settle(p);
await p.evaluate(() => document.querySelector('#main')?.scrollTo?.(0, 0));
await p.evaluate(() => document.querySelectorAll('*').forEach((el) => el.scrollHeight > el.clientHeight + 4 && getComputedStyle(el).overflowY !== 'visible' && (el.scrollTop = 0)));
await settle(p, 400);
await p.screenshot({ ...jpeg, path: `${out}/interface.jpg` });

await p.goto(`${base}demo/#/immersion/${conv.bike}`);
await settle(p, 1400);
await p.screenshot({ ...jpeg, path: `${out}/immersion.jpg` });

await p.goto(`${base}demo/#/architect/cycles`);
await settle(p, 1400);
await p.screenshot({ ...jpeg, path: `${out}/architect-cycles.jpg` });

await p.goto(`${base}demo/#/architect/memory`);
await settle(p, 1400);
await p.getByText('Helios cargo bike project').first().click();
await settle(p, 800);
await p.screenshot({ ...jpeg, path: `${out}/architect-memory.jpg`, clip: { x: 84, y: 395, width: 1272, height: 505 } });

// The approval moment: a fresh “remember” request waiting for a decision.
await p.goto(`${base}demo/#/`);
await p.waitForSelector('.starter');
await p.locator('.starter', { hasText: 'ultramarine' }).click();
await p.getByRole('button', { name: /^Approve/ }).waitFor();
await settle(p, 700);
await p.screenshot({ ...jpeg, path: `${out}/approval.jpg`, clip: { x: 372, y: 128, width: 760, height: 352 } });

// Phone poster for small screens.
p = await page(390, 760, 2);
await p.screenshot({ ...jpeg, path: `${out}/welcome-phone.jpg` });

await browser.close();
console.log(`Screenshots written to ${path.relative(process.cwd(), out)}`);
