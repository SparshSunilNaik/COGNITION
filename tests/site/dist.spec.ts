import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The published site must contain nothing personal or secret. It is built from synthetic recordings;
 * this scans every built file to make sure nothing machine- or owner-specific slipped in.
 */
const dist = path.resolve('site/dist');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : [path.join(dir, d.name)]));

test('built site contains no personal data, secrets or machine paths', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'file scan runs once');
  expect(fs.existsSync(path.join(dist, 'index.html')), 'run npm run site:build first').toBe(true);
  const text = files(dist)
    .filter((f) => /\.(html|js|css|json|svg|txt|map)$/.test(f))
    .map((f) => [path.relative(dist, f), fs.readFileSync(f, 'utf8')] as const);
  expect(text.length).toBeGreaterThan(5);
  const forbidden: [string, RegExp][] = [
    ['home directory paths', /\/Users\/[a-z]|\/home\/[a-z]+\/|C:\\\\Users\\\\/i],
    ['an email address', /[a-z0-9._%+-]+@(?!media|keyframes|supports|font-face|import|layer|container|property|charset|page|namespace|apply|tailwind|vite|types|babel|fontsource|axe-core|playwright|cognition|vitejs|react)[a-z0-9-]+\.(?:in|com|org|net|io|dev|edu|ac\.in)\b/i],
    ['an IANA time zone (the recording ran in UTC)', /\b(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][a-z_]+/],
    ['a session token file', /owner\.token/],
    ['an API key', /\bsk-[A-Za-z0-9]{16,}|\bghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/],
    ['a private key', /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/],
    ['a request key or claim code', /#k=[A-Za-z0-9_-]{16,}|claim\?code=[A-Za-z0-9_-]{8,}/],
  ];
  // Extra private terms (names, places, institutions) can be supplied locally without committing them:
  //   SITE_PRIVATE_TERMS="term1,term2" npm run site:test
  for (const t of (process.env.SITE_PRIVATE_TERMS ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    forbidden.push(['a private term', new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')]);
  }
  for (const [file, body] of text) {
    for (const [what, re] of forbidden) expect(re.test(body), `${what} in ${file}: ${body.match(re)?.[0]}`).toBe(false);
    // The owner's handle may appear only as part of the public repository or Pages address.
    const handles = body.match(/.{0,24}sparsh.{0,40}/gi) ?? [];
    for (const h of handles) expect(/github\.com\/SparshSunilNaik\/COGNITION|sparshsunilnaik\.github\.io\/COGNITION/i.test(h), `${file}: ${h}`).toBe(true);
  }
});

test('both pages carry a Content-Security-Policy that keeps connections same-origin', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'file scan runs once');
  for (const page of ['index.html', 'demo/index.html']) {
    const html = fs.readFileSync(path.join(dist, page), 'utf8');
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
    expect(csp, page).toContain("connect-src 'self'");
    expect(csp, page).toContain("default-src 'self'");
    expect(csp, page).not.toContain('unsafe-eval');
  }
});

test('the site build is separate from the local application', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'file scan runs once');
  // The local server never serves the showcase, and the showcase ships no server code.
  const server = fs.readFileSync(path.resolve('apps/server/src/config.ts'), 'utf8');
  expect(server).not.toMatch(/site\/dist/);
  const js = files(dist).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  expect(js).not.toMatch(/node:sqlite|node:fs|node:child_process/);
});
