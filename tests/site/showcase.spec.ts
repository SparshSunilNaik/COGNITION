import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { REPO, watchNetwork } from './helpers';

test.describe('public showcase', () => {
  test('loads under the /COGNITION/ base path with every asset, no errors and no foreign requests', async ({ page, baseURL }) => {
    const net = watchNetwork(page);
    await page.goto('./');
    expect(new URL(page.url()).pathname).toBe('/COGNITION/');
    await expect(page.getByRole('img', { name: 'COGNITION' }).first()).toBeVisible();
    await expect(page.locator('.hero__tagline')).toHaveText('Beyond the model.');
    await expect(page.getByText('A local-first cognitive architecture that gives language models persistent memory, structured planning and permissioned tools.').first()).toBeVisible();
    // Every lazy image loads from the base path.
    for (const id of ['memory', 'tools', 'modes']) {
      await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
    }
    const images = await page.locator('img').evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src));
    for (const src of images) {
      expect(new URL(src).pathname.startsWith('/COGNITION/'), src).toBe(true);
      const r = await page.request.get(src);
      expect(r.status(), src).toBe(200);
    }
    for (const href of ['favicon.svg', 'og.png', 'demo/']) expect((await page.request.get(new URL(href, baseURL).href)).status(), href).toBe(200);
    net.expectClean();
  });

  test('the five primary actions exist and lead somewhere real', async ({ page }) => {
    await page.goto('./');
    const hero = page.locator('.hero');
    await expect(hero.getByRole('link', { name: 'Try the interactive demo' })).toHaveAttribute('href', '#demo');
    await expect(hero.getByRole('link', { name: 'Explore COGNITION' })).toHaveAttribute('href', '#intro');
    await expect(hero.getByRole('link', { name: 'Explore the architecture' })).toHaveAttribute('href', '#architecture');
    await expect(hero.getByRole('link', { name: 'Run locally' })).toHaveAttribute('href', '#start');
    await expect(hero.getByRole('link', { name: /View GitHub/ })).toHaveAttribute('href', REPO);
    await hero.getByRole('link', { name: 'Explore the architecture' }).click();
    await expect(page.locator('#architecture')).toBeInViewport();
  });

  test('no broken links: every in-page anchor has a target and every outbound link is the repository', async ({ page, baseURL }) => {
    await page.goto('./');
    const hrefs = await page.locator('a[href]').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('href')!))]);
    expect(hrefs.length).toBeGreaterThan(20);
    for (const h of hrefs) {
      if (h.startsWith('#')) {
        expect(await page.locator(h).count(), `target of ${h}`).toBe(1);
      } else if (h.startsWith('http')) {
        expect(h.startsWith(REPO), h).toBe(true);
        if (h.includes('/blob/main/')) {
          const file = h.split('/blob/main/')[1];
          const fs = await import('node:fs');
          expect(fs.existsSync(file), `${file} exists in the repository`).toBe(true);
        }
      } else {
        const url = new URL(h, new URL('./', baseURL)).href;
        expect((await page.request.get(url)).status(), url).toBe(200);
      }
    }
  });

  test('navigation highlights the section in view and the mobile menu opens and closes', async ({ page }) => {
    await page.goto('./');
    await page.locator('.nav__sections').getByRole('link', { name: 'Laboratory' }).click();
    await expect(page.locator('.nav__sections a[aria-current]')).toHaveText('Laboratory');
    await page.setViewportSize({ width: 390, height: 844 });
    const menu = page.getByRole('button', { name: 'Menu' });
    await expect(menu).toBeVisible();
    await menu.click();
    await expect(page.locator('#nav-sheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#nav-sheet')).toBeHidden();
    await menu.click();
    await page.locator('#nav-sheet').getByRole('link', { name: 'Privacy' }).click();
    await expect(page.locator('#nav-sheet')).toBeHidden();
    await expect(page.locator('#privacy')).toBeInViewport();
  });

  for (const [w, h] of [
    [390, 844],
    [768, 1024],
    [1440, 900],
    [1470, 956],
    [1920, 1080],
    [1920, 1200],
  ]) {
    test(`responsive at ${w}×${h}: no horizontal overflow, hero readable`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('./');
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await expect(page.locator('.hero__mark svg')).toBeVisible();
      const box = await page.locator('.hero__mark svg').boundingBox();
      expect(box!.width).toBeLessThanOrEqual(w);
      if (w < 720) await expect(page.locator('.demo__mobile').getByRole('link', { name: 'Launch the demonstration' })).toBeVisible();
      else await expect(page.locator('.demo__device')).toBeVisible();
    });
  }

  test('the embedded demonstration does not take focus or scroll the page on its own', async ({ page }) => {
    await page.goto('./');
    await page.locator('#demo').scrollIntoViewIfNeeded();
    const frame = page.frameLocator('iframe[title="COGNITION interactive demonstration"]');
    await expect(frame.locator('.starter').first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
    await page.locator('.nav__sections').getByRole('link', { name: 'Laboratory' }).click();
    await expect(page.locator('#laboratory')).toBeInViewport();
  });

  test('laboratory results are the measured ones, labelled preliminary', async ({ page }) => {
    await page.goto('./#laboratory');
    const lab = page.locator('#laboratory');
    for (const v of ['31%', '63%', '81%', '94%', '72 s', '64 s', '31 s', '28 s']) await expect(lab.getByText(v, { exact: true }).first()).toBeAttached();
    await expect(lab).toContainText('preliminary results');
    await expect(lab).toContainText('16, deterministically scored');
    await expect(lab).toContainText('One per configuration');
    await expect(lab).toContainText('Qwen3 4B');
    await lab.getByText('Show the summary as a table').click();
    await expect(lab.locator('table tbody tr')).toHaveCount(4);
  });

  test('copy buttons copy the commands', async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium-only in Playwright');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('./#start');
    await page.locator('#start .code__copy').last().click();
    await expect(page.locator('#start .code__copy').last()).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npm run up\nnpm run status\nnpm run stop');
  });

  test('reduced motion: everything in the hero is visible immediately', async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto('./');
    for (const sel of ['.hero__kicker', '.hero__tagline', '.hero__actions', '.hero__spec', '.wordmark__lit']) {
      expect(await page.locator(sel).first().evaluate((e) => getComputedStyle(e).opacity), sel).toBe('1');
    }
    expect(await page.locator('.hero__mark svg g path').first().evaluate((e) => getComputedStyle(e).strokeDashoffset)).toMatch(/^0(px)?$/);
    await ctx.close();
  });

  test('accessibility: no axe violations (WCAG 2.1 A/AA)', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('./');
    await page.evaluate(() => document.querySelectorAll('[data-reveal]').forEach((e) => e.classList.add('in')));
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('iframe').analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });

  test('keyboard: skip link, focusable scenarios and arrow-key mode tabs', async ({ page, browserName }) => {
    await page.goto('./');
    // Safari moves between links with Option+Tab.
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.locator('#modes').scrollIntoViewIfNeeded();
    await page.getByRole('tab', { name: /Interface/ }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: /Immersion/ })).toBeFocused();
    await expect(page.getByRole('tab', { name: /Immersion/ })).toHaveAttribute('aria-selected', 'true');
  });
});
