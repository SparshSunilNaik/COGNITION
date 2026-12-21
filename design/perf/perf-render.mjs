import { chromium } from 'playwright';
import fs from 'node:fs';
const [base, home] = process.argv.slice(2);
const secret = fs.readFileSync(home + '/owner.token', 'utf8').trim();
const { url } = await (await fetch(base + '/api/auth/claim-code', { method: 'POST', headers: { authorization: 'Bearer ' + secret } })).json();
const b = await chromium.launch(); const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url); await page.waitForSelector('.welcome');
const out = {};
for (let run = 0; run < 3; run++) {
  await page.goto(base + '/#/'); await page.waitForSelector('.welcome');
  const t0 = Date.now();
  await page.evaluate(() => { location.hash = '#/c/cnv_longperf0001'; });
  await page.waitForFunction(() => document.querySelectorAll('.turn').length >= 400 && document.querySelectorAll('.turn--assistant .md table').length > 0, null, { timeout: 30000, polling: 16 });
  out[`openMs_run${run + 1}`] = Date.now() - t0;
}
// Scroll smoothness: sample frame intervals while scrolling to the top.
const frames = await page.evaluate(async () => {
  const el = document.querySelector('.stage'); const ts = []; let last = performance.now();
  await new Promise((done) => { let n = 0; const step = () => { const t = performance.now(); ts.push(t - last); last = t; el.scrollTop = Math.max(0, el.scrollTop - 400); if (++n < 120) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
  ts.sort((a, b) => a - b); return { p50: +ts[60].toFixed(1), p95: +ts[114].toFixed(1), max: +ts[119].toFixed(1) };
});
out.scrollFrameMs = frames;
out.domNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
out.jsHeapMB = await page.evaluate(() => performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null);
console.log(JSON.stringify(out));
await b.close();
