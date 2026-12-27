import { expect, test, type Page } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

/**
 * All image tabs of VS Code share a limited number of WebGL contexts. A hidden
 * image gives its context back, and one that lost its context, by that or
 * because the browser took it, is drawn again instead of staying blank.
 */
const FILE = 'test-samples/zstd_ref_f32.tif';

test.beforeEach(({ page }) => captureViewerMessages(page));

const setVisible = (page: Page, visible: boolean) =>
  page.evaluate(value => window.postMessage({ type: 'viewVisibility', visible: value }, window.origin), visible);
const contextState = (page: Page) => page.evaluate(() => {
  const gl = document.querySelector<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')?.getContext('webgl2');
  return !gl ? 'none' : gl.isContextLost() ? 'lost' : 'live';
});
const capture = async (page: Page) => (await automation(page, 'capture')).png;

test('a hidden image gives its WebGL context back and is drawn again when shown', async ({ page }) => {
  await openInViewer(page, FILE);
  await expect.poll(() => contextState(page)).toBe('live');
  const before = await capture(page);

  await setVisible(page, false);
  await expect.poll(() => contextState(page), { timeout: 20_000 }).toBe('lost');
  await expect(page.locator('html')).toHaveAttribute('data-canvas-release', 'released');
  // A settings change waits for the image to be shown.
  await page.evaluate(() => window.postMessage({ type: 'updateSettings', settings: {} }, window.origin));
  await page.waitForTimeout(200);
  expect(await contextState(page)).toBe('lost');

  await setVisible(page, true);
  await expect.poll(() => contextState(page)).toBe('live');
  expect(await capture(page)).toBe(before);
});

test('a hidden image without its context still answers a capture request', async ({ page }) => {
  await openInViewer(page, FILE);
  const before = await capture(page);
  await setVisible(page, false);
  await expect.poll(() => contextState(page), { timeout: 20_000 }).toBe('lost');
  expect(await capture(page)).toBe(before);
});

test('an image whose context the browser takes away is drawn again', async ({ page }) => {
  await openInViewer(page, FILE);
  const before = await capture(page);
  const lose = () => page.evaluate(() => {
    document.querySelector<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')!
      .getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await lose();
  await expect.poll(() => contextState(page)).toBe('live');
  expect(await capture(page)).toBe(before);
  // Lost again right away: this GPU cannot hold the image, so the CPU draws it.
  await lose();
  await expect.poll(() => contextState(page)).toBe('none');
  expect(await capture(page)).toBe(before);
});
