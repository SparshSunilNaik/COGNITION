import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

export const base = () => process.env.E2E_BASE ?? 'http://127.0.0.1:7499';
const home = () => process.env.E2E_HOME!;

export async function claimUrl(): Promise<string> {
  const secret = fs.readFileSync(path.join(home(), 'owner.token'), 'utf8').trim();
  const res = await fetch(`${base()}/api/auth/claim-code`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } });
  if (!res.ok) throw new Error(`claim-code failed: ${res.status}`);
  return ((await res.json()) as { url: string }).url;
}

/** Signs a browser page in as the owner using the same single-use flow as the launcher. */
export async function signIn(page: Page, hash = '#/'): Promise<void> {
  await page.goto(await claimUrl());
  await page.waitForURL(/127\.0\.0\.1:\d+\/(#.*)?$/);
  if (hash !== '#/') await page.goto(`/${hash}`);
  await page.locator('.rail, .welcome, .immersion').first().waitFor();
}

/** Minimal API client authenticated as the owner (for setup/teardown, not for assertions about UI). */
export async function ownerApi() {
  const url = await claimUrl();
  const claim = await fetch(url, { redirect: 'manual' });
  const cookie = (claim.headers.get('set-cookie') ?? '').split(';')[0];
  const sess = (await (await fetch(`${base()}/api/session`, { headers: { cookie } })).json()) as { csrf: string };
  const headers = { cookie, 'content-type': 'application/json', 'x-cognition-csrf': sess.csrf, origin: base() };
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${base()}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  return { get: (p: string) => call('GET', p), post: (p: string, b: unknown = {}) => call('POST', p, b), patch: (p: string, b: unknown) => call('PATCH', p, b), del: (p: string, b?: unknown) => call('DELETE', p, b) };
}

export async function send(page: Page, text: string) {
  const box = page.getByRole('textbox', { name: 'Message COGNITION' }).first();
  await box.fill(text);
  await box.press('Enter');
}

/** Waits until the latest response has fully finished (not merely until a stop button is absent). */
export async function waitIdle(page: Page) {
  await page.waitForFunction(
    () => {
      const turns = document.querySelectorAll('.turn--assistant');
      const last = turns[turns.length - 1];
      return !!last && last.getAttribute('data-status') !== 'streaming' && !document.querySelector('.composer__send--stop');
    },
    null,
    { timeout: 30_000, polling: 50 },
  );
}
