import { expect, type Page } from '@playwright/test';

/**
 * Records everything a page asks the network for. The showcase and its demonstration must only ever
 * load their own static files: no other origin, no localhost, and no /api requests on the wire (the
 * demonstration answers those inside the page).
 */
export function watchNetwork(page: Page) {
  const foreign: string[] = [];
  const api: string[] = [];
  const failed: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    const here = new URL(page.url() === 'about:blank' ? r.url() : page.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:') return;
    if (u.origin !== here.origin) foreign.push(r.url());
    if (/\/(api|auth)\//.test(u.pathname)) api.push(r.url());
  });
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => failed.push(`failed ${r.url()} ${r.failure()?.errorText ?? ''}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return {
    foreign,
    api,
    failed,
    errors,
    expectClean() {
      expect(foreign, 'requests to other origins').toEqual([]);
      expect(api, 'API requests on the network').toEqual([]);
      expect(failed, 'failed or 4xx/5xx requests').toEqual([]);
      expect(errors, 'console errors').toEqual([]);
    },
  };
}

export const REPO = 'https://github.com/SparshSunilNaik/COGNITION';
