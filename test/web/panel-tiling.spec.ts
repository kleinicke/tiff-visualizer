import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

/**
 * The Metadata panel stops above the Histogram instead of lying over it, and
 * keeps scrolling while it is shorter than its content. Its height follows
 * sections being opened and closed, either panel being dragged, and the
 * window being resized.
 */
const HOUSE = path.resolve('test-samples/house.tif');

async function imageMenu(page: Page, entry: string) {
  await page.locator('#web-status-options').click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
}

const layout = (page: Page) => page.evaluate(() => {
  const metadata = document.querySelector<HTMLElement>('.metadata-panel')!.getBoundingClientRect();
  const histogram = document.querySelector<HTMLElement>('.histogram-overlay')!.getBoundingClientRect();
  const body = document.querySelector<HTMLElement>('.metadata-panel-body')!;
  return {
    overlap: metadata.bottom > histogram.top + 0.5 && metadata.top < histogram.bottom
      && metadata.left < histogram.right && metadata.right > histogram.left,
    scrollable: body.scrollHeight > body.clientHeight,
    scrollTop: body.scrollTop,
  };
});

async function settled(page: Page) {
  // Placement runs in the next animation frame.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return layout(page);
}

test('the Metadata panel stops above the Histogram and still scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 640 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(HOUSE);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await imageMenu(page, 'Show Histogram');
  await imageMenu(page, 'Show Metadata Panel');
  await expect(page.locator('.metadata-panel')).toBeVisible();

  let state = await settled(page);
  expect(state.overlap).toBe(false);
  expect(state.scrollable).toBe(true);

  // Both a wheel notch and small trackpad-style steps scroll the shortened panel.
  const body = await page.locator('.metadata-panel-body').boundingBox();
  await page.mouse.move(body!.x + body!.width / 2, body!.y + body!.height / 2);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 6);
  await expect.poll(async () => (await layout(page)).scrollTop).toBeGreaterThan(0);
  const afterSteps = (await layout(page)).scrollTop;
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await layout(page)).scrollTop).toBeGreaterThan(afterSteps);
  await page.mouse.wheel(0, -5000);

  // Closing and reopening sections never leaves the panel over the Histogram.
  for (const section of await page.locator('.metadata-panel-section > summary').all()) {
    await section.click();
    expect((await settled(page)).overlap).toBe(false);
    await section.click();
    expect((await settled(page)).overlap).toBe(false);
  }

  // Window sizes, with both panels where the stylesheet puts them.
  for (const height of [520, 900, 640]) {
    await page.setViewportSize({ width: 1000, height });
    state = await settled(page);
    expect(state.overlap, `window height ${height}`).toBe(false);
  }

  // Dragging the Histogram up shortens the panel during and after the drag.
  const header = await page.locator('.histogram-header').boundingBox();
  await page.mouse.move(header!.x + 40, header!.y + header!.height / 2);
  await page.mouse.down();
  await page.mouse.move(header!.x + 20, header!.y - 60, { steps: 8 });
  expect((await settled(page)).overlap).toBe(false);
  await page.mouse.up();
  state = await settled(page);
  expect(state.overlap).toBe(false);
  expect(state.scrollable).toBe(true);
});
