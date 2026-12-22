import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { watchNetwork } from './helpers';

const lastTurn = (page: Page) => page.locator('.turn').last();
async function ask(page: Page, text: string) {
  await page.locator('textarea').fill(text);
  await page.keyboard.press('Enter');
}
/** Starts a new conversation and waits until the welcome screen is really there. */
async function newChat(page: Page) {
  await page.locator('.rail__brand').click();
  await expect(page.locator('.starter').first()).toBeVisible();
}
async function done(page: Page, n = 1) {
  await page.waitForFunction((k) => document.querySelectorAll('.msg-actions').length >= k, n, { timeout: 45_000 });
}

test.describe('interactive demonstration (no backend)', () => {
  test('is clearly labelled and works with no COGNITION server anywhere', async ({ page }) => {
    const net = watchNetwork(page);
    await page.goto('demo/');
    await expect(page.locator('.demo-bar')).toContainText('Interactive demonstration');
    await expect(page.locator('.demo-bar')).toContainText('no AI runs here');
    await expect(page.locator('.welcome__presence')).toContainText('recordings');
    await expect(page.locator('.welcome__presence')).toContainText('no AI runs in your browser');
    await expect(page.locator('.starter')).toHaveCount(3);
    // Nothing on the page is listening anywhere: a health probe to a local COGNITION would be a leak.
    const probes = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /:7099\b|:11434\b|localhost/.test(n)));
    expect(probes).toEqual([]);
    net.expectClean();
  });

  test('a recorded scenario replays the real cycle, labelled as recorded', async ({ page }) => {
    const net = watchNetwork(page);
    await page.goto('demo/');
    await page.locator('.starter', { hasText: '7^23' }).click();
    await expect(page.locator('.trace')).toBeVisible();
    await done(page);
    await expect(lastTurn(page)).toContainText('27368747340080916343');
    await expect(page.locator('.gutter__model').last()).toHaveText('qwen3:4b (recorded)');
    net.expectClean();
  });

  test('approval is the visitor’s decision: approve stores a demo memory that recall then finds', async ({ page }) => {
    const net = watchNetwork(page);
    await page.goto('demo/');
    await page.locator('.starter', { hasText: 'ultramarine' }).click();
    await page.getByRole('button', { name: /^Approve/ }).click();
    await done(page);
    await page.goto('demo/#/architect/memory');
    await expect(page.getByText(/favourite colour is ultramarine/).first()).toBeVisible();
    await page.goto('demo/#/');
    await ask(page, 'What’s my favourite colour?');
    await done(page);
    await expect(lastTurn(page)).toContainText('ultramarine');
    net.expectClean();
  });

  test('declining is honoured: nothing is stored and recall says so', async ({ page }) => {
    await page.goto('demo/');
    await page.locator('.starter', { hasText: 'ultramarine' }).click();
    await page.getByRole('button', { name: 'Decline' }).click();
    await done(page);
    await expect(lastTurn(page)).toContainText(/declined|nothing was saved/i);
    await newChat(page);
    await ask(page, 'What’s my favourite colour?');
    await done(page);
    await expect(lastTurn(page)).not.toContainText('ultramarine is');
    await expect(lastTurn(page)).toContainText(/found nothing|nothing relevant/i);
    await expect(page.locator('.gutter__model').last()).toHaveText('scripted (demo)');
  });

  test('typed arithmetic and dates run COGNITION’s real calculator and calendar in the browser', async ({ page }) => {
    await page.goto('demo/');
    await ask(page, 'What is 2^128 - 1?');
    await done(page);
    await expect(lastTurn(page)).toContainText('340282366920938463463374607431768211455');
    await expect(page.locator('.gutter__model').last()).toHaveText('scripted (demo)');
    await newChat(page);
    await ask(page, 'What day of the week will it be 100 days from today?');
    await done(page);
    const expected = await page.evaluate(() => {
      const base = new Date(`${new Date().toLocaleDateString('en-CA')}T12:00:00Z`);
      return new Date(base.getTime() + 100 * 86_400_000).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    });
    await expect(lastTurn(page)).toContainText(expected);
  });

  test('free text that needs a model is answered honestly, not faked', async ({ page }) => {
    await page.goto('demo/');
    await ask(page, 'Tell me a story about a lighthouse.');
    await done(page);
    await expect(lastTurn(page)).toContainText('no language model is running in your browser');
  });

  test('stop works on a replay', async ({ page }) => {
    await page.goto('demo/');
    await ask(page, 'Write a TypeScript function that clamps a number to a range, with a short table of edge cases.');
    await expect(page.locator('.trace')).toBeVisible();
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await expect(page.locator('.turn__note').last()).toContainText('Stopped');
  });

  test('every Architect section renders from the demonstration data without errors', async ({ page }) => {
    const net = watchNetwork(page);
    await page.goto('demo/');
    for (const tab of ['cycles', 'memory', 'objectives', 'tools', 'lab', 'models', 'system', 'settings']) {
      await page.goto(`demo/#/architect/${tab}`);
      await expect(page.locator('.arch-tabs [aria-current="page"]')).toBeVisible();
      await page.waitForTimeout(500);
      await expect(page.locator('.arch-error, [role="alert"]')).toHaveCount(0);
    }
    await page.goto('demo/#/architect/lab');
    await expect(page.locator('.lab-run').first()).toBeVisible();
    await expect(page.locator('.lab-run').first()).toContainText('qwen3:4b');
    net.expectClean();
  });

  test('Immersion opens the latest exchange', async ({ page }) => {
    await page.goto('demo/');
    await page.locator('.starter', { hasText: '7^23' }).click();
    await done(page);
    await page.keyboard.press('Meta+Shift+F');
    await expect(page.locator('.immersion')).toBeVisible();
    await expect(page.locator('.immersion')).toContainText('27368747340080916343');
  });

  test('the showcase drives the embedded demonstration', async ({ page }) => {
    const net = watchNetwork(page);
    await page.goto('./#demo');
    await page.getByRole('button', { name: /Exact arithmetic/ }).click();
    const frame = page.frameLocator('iframe[title="COGNITION interactive demonstration"]');
    await expect(frame.locator('.turn').last()).toContainText('27368747340080916343', { timeout: 45_000 });
    await page.getByRole('button', { name: /Architect: memory/ }).click();
    await expect(frame.locator('.arch-tabs [aria-current="page"]')).toHaveText('Memory');
    net.expectClean();
  });

  test('deep links from small screens run a scenario', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('./#demo');
    const link = page.locator('.demo__mobile-list a', { hasText: 'Exact arithmetic' });
    await link.click();
    await expect(page).toHaveURL(/\/COGNITION\/demo\//);
    await expect(page.locator('.turn').last()).toContainText('27368747340080916343', { timeout: 45_000 });
  });

  test('accessibility: the demonstration page has no axe violations', async ({ page }) => {
    await page.goto('demo/');
    await page.locator('.starter').first().waitFor();
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
