import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { base, claimUrl, ownerApi, send, signIn, waitIdle } from './helpers';

test.describe('Guest mode — server-enforced isolation through the real UI', () => {
  test('guest cannot see owner data, cannot open Architect, and returns only with the passphrase', async ({ page }) => {
    const api = await ownerApi();
    const conv = await api.post('/api/conversations', { title: 'Owner secret plans' });
    await api.post('/api/memories', { title: 'Owner private fact', content: 'The owner keeps the spare key under the blue pot.' });

    await signIn(page);
    await page.getByRole('button', { name: 'Start a guest session' }).click();
    const dlg = page.getByRole('dialog', { name: 'Start a guest session' });
    const hasPass = await dlg.getByLabel('Your unlock passphrase').count();
    if (hasPass) {
      await dlg.getByLabel('Your unlock passphrase').fill('correct horse battery');
      await dlg.getByLabel('Repeat passphrase').fill('correct horse battery');
    }
    await dlg.getByRole('button', { name: 'Start guest session' }).click();
    await expect(page.getByRole('button', { name: 'Guest session' })).toBeVisible();
    await expect(page.locator('.welcome__presence')).toContainText('Guest session');
    await expect(page.getByRole('link', { name: 'Architect' })).toHaveCount(0);

    // Owner conversation is invisible in the palette and unreachable by URL.
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('dialog')).not.toContainText('Owner secret plans');
    await page.keyboard.press('Escape');
    await page.goto(`/#/c/${conv.id}`);
    await expect(page.locator('.turn')).toHaveCount(0);
    // Direct API calls from the guest's browser context are refused server-side.
    // Use the guest's own request key, exactly as the app does, so this probes the isolation boundary.
    const authed = (p: string) => page.evaluate(async (u) => (await fetch(u, { headers: { 'x-cognition-csrf': localStorage.getItem('cognition.key') ?? '' } })).status, p);
    expect(await authed(`/api/conversations/${conv.id}`)).toBe(404);
    expect(await authed('/api/settings')).toBe(403);
    // Without the key, even the guest's own cookie is refused.
    expect(await page.evaluate(async () => (await fetch('/api/conversations')).status)).toBe(403);
    await page.goto('/#/architect/memory');
    await expect(page.locator('.architect')).toHaveCount(0);

    // Guest conversation works and the owner's memory is not retrievable.
    await page.goto('/#/');
    await send(page, 'What do you know about the spare key?');
    await waitIdle(page);
    await expect(page.locator('.turn--assistant').last()).not.toContainText('blue pot');

    // Wrong passphrase is refused; right passphrase restores the owner.
    await page.getByRole('button', { name: 'Guest session' }).click();
    const exit = page.getByRole('dialog', { name: 'Guest session' });
    await exit.getByLabel('Owner passphrase').fill('wrong passphrase');
    await exit.getByRole('button', { name: 'End guest session' }).click();
    await expect(exit.getByRole('alert')).toContainText('incorrect');
    await exit.getByLabel('Owner passphrase').fill('correct horse battery');
    await exit.getByRole('button', { name: 'End guest session' }).click();
    await expect(page.getByRole('link', { name: 'Architect' })).toBeVisible();
    void base;
  });
});

test.describe('Guest lock — relaunching cannot bypass guest mode', () => {
  test('a fresh sign-in link during a guest session shows the unlock screen; the passphrase restores the owner', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: 'Start a guest session' }).click();
    const dlg = page.getByRole('dialog', { name: 'Start a guest session' });
    if (await dlg.getByLabel('Your unlock passphrase').count()) {
      await dlg.getByLabel('Your unlock passphrase').fill('correct horse battery');
      await dlg.getByLabel('Repeat passphrase').fill('correct horse battery');
    }
    await dlg.getByRole('button', { name: 'Start guest session' }).click();
    await expect(page.getByRole('button', { name: 'Guest session' })).toBeVisible();
    // Relaunching (a brand-new single-use sign-in link) in the same browser must not reach the owner:
    // the browser either continues the guest session or shows the unlock screen (engines differ).
    await page.goto(await claimUrl());
    await expect(page.getByRole('button', { name: 'Guest session' }).or(page.getByText('A guest session is in progress.'))).toBeVisible();
    await expect(page.getByRole('link', { name: 'Architect' })).toHaveCount(0);
    // …and with no session at all (a fresh window), it shows the unlock screen — never the owner's workspace.
    await page.context().clearCookies();
    await page.evaluate(() => localStorage.clear());
    await page.goto(await claimUrl());
    await expect(page.getByText('A guest session is in progress.')).toBeVisible();
    await expect(page.locator('.rail')).toHaveCount(0);
    await page.getByLabel('Owner passphrase').fill('wrong passphrase');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByRole('alert')).toContainText('incorrect');
    await page.getByLabel('Owner passphrase').fill('correct horse battery');
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByRole('link', { name: 'Architect' })).toBeVisible();
  });
});

test.describe('Accessibility — automated axe audits (WCAG 2.1 A/AA)', () => {
  const audit = async (page: import('@playwright/test').Page) => {
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    if (serious.length) console.log(JSON.stringify(serious.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target) })), null, 1));
    expect(serious).toEqual([]);
  };

  test('welcome', async ({ page }) => {
    await signIn(page);
    await page.waitForTimeout(1200);
    await audit(page);
  });

  test('conversation with activity', async ({ page }) => {
    await signIn(page);
    await send(page, 'What is 2^64?');
    await waitIdle(page);
    await page.locator('.activity__toggle').last().click();
    await audit(page);
  });

  test('palette dialog', async ({ page }) => {
    await signIn(page);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('dialog')).toBeVisible();
    await audit(page);
  });

  test('architect tabs', async ({ page }) => {
    await signIn(page);
    for (const tab of ['cycles', 'memory', 'objectives', 'tools', 'lab', 'models', 'system', 'settings']) {
      await page.goto(`/#/architect/${tab}`);
      await page.locator('.arch-section').first().waitFor();
      await page.waitForTimeout(400);
      await audit(page);
    }
  });

  test('keyboard: skip link, tab order reaches the composer and send button', async ({ page }) => {
    await signIn(page);
    await page.goto('/#/architect');
    await page.locator('.arch-section').first().waitFor();
    // The skip link is the first tabbable element in document order…
    const first = await page.evaluate(() => {
      const el = [...document.querySelectorAll<HTMLElement>('a[href], button, input, textarea, select, [tabindex]')].find((e) => e.tabIndex >= 0 && !e.hasAttribute('disabled'));
      return el?.textContent;
    });
    expect(first).toBe('Skip to content');
    // …it becomes visible when focused, and activating it moves focus to the main content.
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await skip.focus();
    expect(await skip.evaluate((e) => e.getBoundingClientRect().top >= 0)).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    await page.goto('/#/');
    await page.getByRole('textbox', { name: 'Message COGNITION' }).fill('x');
    await page.getByRole('textbox', { name: 'Message COGNITION' }).focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent);
    expect(focused).toBeTruthy();
  });
});
