/**
 * Screenshots of the deployed showcase, for review (design/screenshots/showcase/).
 *   node site/scripts/capture-deployed.mjs [https://sparshsunilnaik.github.io/COGNITION/]
 */
import { chromium } from '@playwright/test';
import path from 'node:path';
const base = process.argv[2] ?? 'https://sparshsunilnaik.github.io/COGNITION/';
const out = path.resolve(import.meta.dirname, '../../design/screenshots/showcase');
const browser = await chromium.launch();
const shot = async (p, name) => p.screenshot({ path: `${out}/${name}.png` });

for (const [w, h] of [[1440, 900], [1470, 956], [1920, 1080], [1920, 1200]]) {
  const p = await browser.newPage({ viewport: { width: w, height: h } });
  await p.goto(base);
  await p.waitForTimeout(4200);
  await shot(p, `hero-${w}x${h}`);
  await p.close();
}
const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(base);
await p.waitForTimeout(3500);
for (const id of ['intro', 'architecture', 'memory', 'tools', 'modes', 'laboratory', 'privacy', 'start', 'github']) {
  await p.evaluate((i) => document.getElementById(i)?.scrollIntoView({ block: 'start' }), id);
  await p.waitForTimeout(1500);
  await shot(p, `section-${id}`);
}
// The demonstration in use: a scenario sent from the showcase, waiting for the visitor's approval.
await p.evaluate(() => document.getElementById('demo')?.scrollIntoView({ block: 'start' }));
await p.waitForTimeout(800);
await p.getByRole('button', { name: /Remember something/ }).click();
const frame = p.frameLocator('iframe[title="COGNITION interactive demonstration"]');
await frame.getByRole('button', { name: /^Approve/ }).waitFor({ timeout: 30000 });
await p.evaluate(() => document.querySelector('.demo__device')?.scrollIntoView({ block: 'center' }));
await p.waitForTimeout(800);
await shot(p, 'demo-approval');
await frame.getByRole('button', { name: /^Approve/ }).click();
await frame.locator('.msg-actions').first().waitFor({ timeout: 45000 });
await p.waitForTimeout(800);
await shot(p, 'demo-approved');
const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await m.goto(base);
await m.waitForTimeout(4200);
await shot(m, 'phone-hero');
await m.evaluate(() => document.getElementById('demo')?.scrollIntoView({ block: 'start' }));
await m.waitForTimeout(1500);
await shot(m, 'phone-demo');
await browser.close();
console.log('done');
