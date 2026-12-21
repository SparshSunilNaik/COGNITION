import { expect, test } from '@playwright/test';
import { send, signIn, waitIdle } from './helpers';

test.describe('Interface — conversation journeys (fixture provider)', () => {
  test('unauthenticated visitors see the locked screen, not data', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('COGNITION is locked.')).toBeVisible();
    await expect(page.locator('.composer')).toHaveCount(0);
  });

  test('welcome screen renders the wordmark, truthful model state and a focused composer', async ({ page }) => {
    await signIn(page);
    await expect(page.getByRole('heading', { level: 1 }).getByRole('img', { name: 'COGNITION' })).toBeVisible();
    await expect(page.getByText('Beyond the model.')).toBeVisible();
    await expect(page.locator('.welcome__presence')).toContainText('test fixture, not a real model');
    await expect(page.getByRole('textbox', { name: 'Message COGNITION' })).toBeFocused();
  });

  test('sending a message streams a response that persists across reload', async ({ page }) => {
    await signIn(page);
    await send(page, 'Hello there, persistence check');
    await expect(page.locator('.turn--user').last()).toContainText('Hello there, persistence check');
    await waitIdle(page);
    await expect(page.locator('.turn--assistant').last()).toContainText('Fixture response to: Hello there, persistence check');
    await expect(page).toHaveURL(/#\/c\/cnv_/);
    await page.reload();
    await expect(page.locator('.turn--assistant').last()).toContainText('Fixture response to: Hello there, persistence check');
    await expect(page.locator('.turn--assistant .gutter').last()).toContainText('fixture-reader');
  });

  test('deliberate turn plans, runs the calculator and shows verified activity', async ({ page }) => {
    await signIn(page);
    await send(page, 'What is 123456789 * 987654321?');
    await waitIdle(page);
    const last = page.locator('.turn--assistant').last();
    await expect(last).toContainText('121932631112635269');
    await last.locator('.activity__toggle').click();
    await expect(last.locator('.activity__body')).toContainText('Calculator');
    await expect(last.locator('.activity__toggle')).toContainText('Verified');
    await expect(last.locator('.gutter')).toContainText('Deliberate');
  });

  test('Escape stops a streaming response and keeps the partial text', async ({ page }) => {
    await signIn(page);
    await send(page, 'Stream slowly please [[fixture:slow]]');
    await expect(page.locator('.composer__send--stop')).toBeVisible();
    await expect(page.locator('.turn--assistant').last().locator('.md')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await waitIdle(page);
    await expect(page.locator('.turn--assistant').last()).toContainText('Stopped — partial response kept.');
  });

  test('provider failures are explained in plain language', async ({ page }) => {
    await signIn(page);
    await send(page, 'Break please [[fixture:unreachable]]');
    await waitIdle(page);
    await expect(page.locator('.turn__error').last()).toContainText('isn’t reachable');
  });

  test('approval flow: a memory is saved only after approval', async ({ page }) => {
    await signIn(page);
    await send(page, 'Remember that my favourite planet is Saturn');
    const card = page.getByRole('alertdialog');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Remember');
    await expect(card.getByRole('button', { name: 'Approve' })).toBeFocused();
    await card.getByRole('button', { name: 'Approve' }).click();
    await waitIdle(page);
    await page.goto('/#/architect/memory');
    await expect(page.getByText('my favourite planet is Saturn').first()).toBeVisible();
  });

  test('declining an approval stores nothing', async ({ page }) => {
    await signIn(page);
    await send(page, 'Remember that my locker code is pineapple');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Decline' }).click();
    await waitIdle(page);
    await page.goto('/#/architect/memory');
    await expect(page.locator('.arch-body')).not.toContainText('locker code is pineapple');
  });

  test('⌘K palette lists conversations and opens one', async ({ page }) => {
    await signIn(page);
    await send(page, 'Palette target conversation');
    await waitIdle(page);
    await page.goto('/#/');
    await page.keyboard.press('ControlOrMeta+k');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('combobox').fill('Palette target');
    await expect(dialog.getByRole('option', { name: /Palette target conversation/ }).first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.locator('.turn--user').first()).toContainText('Palette target conversation');
  });

  test('navigating home while a send is in flight keeps URL and screen in sync', async ({ page }) => {
    await signIn(page);
    const box = page.getByRole('textbox', { name: 'Message COGNITION' }).first();
    await box.fill('Race condition probe');
    await box.press('Enter');
    await page.evaluate(() => {
      location.hash = '#/';
    });
    await page.waitForTimeout(1500);
    const hash = await page.evaluate(() => location.hash);
    const onWelcome = await page.locator('.welcome').count();
    expect(onWelcome === 1 ? hash === '#/' || hash === '' : hash.startsWith('#/c/')).toBe(true);
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('dialog').getByRole('combobox').fill('Race condition probe');
    await expect(page.getByRole('dialog').getByRole('option', { name: /Race condition probe/ }).first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.locator('.turn--user').first()).toContainText('Race condition probe');
  });

  test('model picker shows provider state and selection', async ({ page }) => {
    await signIn(page);
    await page.locator('.model-picker__btn').first().click();
    const menu = page.getByRole('menu', { name: 'Models' });
    await expect(menu).toContainText('Test fixture — not a real model');
    await expect(menu.getByRole('menuitemradio', { name: /fixture-reader/ })).toHaveAttribute('aria-checked', 'true');
    // Regression: the menu must not be clipped by the composer's chamfered frame (clip-path also clips hit-testing).
    const box = (await menu.boundingBox())!;
    const topIsReachable = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role="menu"]'), [box.x + box.width / 2, box.y + 8]);
    expect(topIsReachable).toBe(true);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('immersion mode keeps continuity and exits with Escape', async ({ page }) => {
    await signIn(page);
    await send(page, 'Continuity into immersion');
    await waitIdle(page);
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await expect(page.locator('.immersion')).toBeVisible();
    await expect(page.locator('.immersion__query')).toContainText('Continuity into immersion');
    await page.locator('.immersion').click({ position: { x: 20, y: 300 } });
    await page.keyboard.press('Escape');
    await expect(page.locator('.rail')).toBeVisible();
    await expect(page.locator('.turn--user').last()).toContainText('Continuity into immersion');
  });

  test('immersion shows pending approvals truthfully and lets you decide there', async ({ page }) => {
    await signIn(page);
    await send(page, 'Remember that my kite is yellow');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await expect(page.locator('.immersion')).toBeVisible();
    await expect(page.locator('.immersion__wait')).toContainText('Waiting for your approval');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });

  test('markdown rendering: code, tables, math and safe links', async ({ page }) => {
    await signIn(page);
    await send(page, 'Show rich formatting [[fixture:markdown]]');
    await waitIdle(page);
    const md = page.locator('.turn--assistant').last().locator('.md');
    await expect(md.locator('figure.code')).toBeVisible();
    await expect(md.locator('.hljs-keyword').first()).toBeVisible();
    await expect(md.locator('table')).toBeVisible();
    await expect(md.locator('.katex').first()).toBeVisible();
    await expect(md.locator('a[href^="javascript"]')).toHaveCount(0);
    await expect(md.locator('script')).toHaveCount(0);
  });

  test('responsive: no horizontal scrolling at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    await send(page, 'Narrow screen check');
    await waitIdle(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
