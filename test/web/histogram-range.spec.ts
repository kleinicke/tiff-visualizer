import { expect, test, type Locator, type Page } from '@playwright/test';
import * as path from 'node:path';

const GRAY16 = 'codec_ref_u16.tif', FLOAT = 'codec_ref_f32.tif', RGB8 = 'codec_ref_rgb8.tif';

async function open(page: Page, name: string) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples', name));
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.evaluate(() => {
    const seen: unknown[] = (window as any).displaySettings = [];
    window.addEventListener('message', event => { if (event.data?.type === 'updateSettings') seen.push(structuredClone(event.data.settings.normalization)); });
  });
  await page.evaluate(() => window.postMessage({ type: 'toggleHistogram' }, '*'));
  await expect(low(page)).toBeVisible();
}
const low = (page: Page) => page.getByRole('slider', { name: 'Lowest value shown' });
const high = (page: Page) => page.getByRole('slider', { name: 'Highest value shown' });
const reset = (page: Page) => page.getByRole('button', { name: 'Reset range' });
const value = (handle: Locator) => handle.evaluate(element => Number(element.getAttribute('aria-valuenow')));
const settings = (page: Page) => page.evaluate(() => (window as any).displaySettings as { min: number; max: number; autoNormalize: boolean; gammaMode: boolean }[]);
const lastSettings = async (page: Page) => (await settings(page)).at(-1);
/** Brightness of the image on the screen: its upper left part, which the panel does not cover. */
async function picture(page: Page): Promise<number> {
  const box = (await page.locator('canvas:not(.histogram-canvas):not([class*="ruler"])').evaluateAll(all => all
    .map(canvas => canvas.getBoundingClientRect()).filter(rect => rect.width > 30)
    .map(({ x, y, width, height }) => ({ x, y, width, height }))))[0];
  const shot = await page.screenshot({ clip: { ...box, width: box.width / 2, height: box.height / 2 } });
  return page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data.reduce((sum, sample) => sum + sample, 0);
  }, shot.toString('base64'));
}
async function press(page: Page, handle: Locator) {
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  return { x, y };
}

for (const file of [GRAY16, FLOAT, RGB8]) {
  test(`dragging a handle on ${file} changes the picture while it moves, and Reset range restores it`, async ({ page }) => {
    await open(page, file);
    await expect(reset(page)).toBeHidden();
    const before = await picture(page);
    const start = { low: await value(low(page)), high: await value(high(page)) };
    const { x, y } = await press(page, high(page));
    await page.mouse.move(x - 60, y, { steps: 6 });
    await expect.poll(() => picture(page)).toBeGreaterThan(before);
    const halfway = await picture(page);
    await page.mouse.move(x - 150, y, { steps: 6 });
    await expect.poll(() => picture(page)).toBeGreaterThan(halfway);
    await page.mouse.up();
    const dragged = await value(high(page));
    expect(dragged).toBeLessThan(start.low + (start.high - start.low) * 0.6);
    await expect.poll(() => lastSettings(page)).toMatchObject({ max: dragged, autoNormalize: false, gammaMode: false });
    expect(await value(low(page))).toBe(start.low);
    await expect(page.locator('.histogram-labels span').last()).toHaveText(await high(page).getAttribute('aria-valuetext') ?? '');
    await reset(page).click();
    await expect.poll(() => picture(page)).toBe(before);
    await expect(reset(page)).toBeHidden();
    expect({ low: await value(low(page)), high: await value(high(page)) }).toEqual(start);
  });
}

test('a click, a shaky press and the plot itself leave the range alone', async ({ page }) => {
  await open(page, GRAY16);
  const { x, y } = await press(page, low(page));
  await page.mouse.move(x + 3, y + 20);
  await page.mouse.up();
  const plot = (await page.locator('.histogram-canvas').boundingBox())!;
  await page.mouse.move(plot.x + 100, plot.y + 60);
  await page.mouse.down();
  await page.mouse.move(plot.x + 200, plot.y + 60, { steps: 4 });
  await page.mouse.up();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(200);
  expect(await settings(page)).toEqual([]);
});

test('Escape gives up a drag, and a double-click on a handle resets the range', async ({ page }) => {
  await open(page, GRAY16);
  const before = await picture(page);
  let { x, y } = await press(page, low(page));
  await page.mouse.move(x + 90, y, { steps: 5 });
  await expect.poll(() => picture(page)).not.toBe(before);
  await page.keyboard.press('Escape');
  await page.mouse.move(x + 120, y);
  await page.mouse.up();
  await expect.poll(() => picture(page)).toBe(before);
  await expect(reset(page)).toBeHidden();

  ({ x, y } = await press(page, low(page)));
  await page.mouse.move(x + 90, y, { steps: 5 });
  await page.mouse.up();
  await expect(reset(page)).toBeVisible();
  const set = { ...(await lastSettings(page))! };
  // From a range set by hand, Escape goes back to that range.
  ({ x, y } = await press(page, high(page)));
  await page.mouse.move(x - 60, y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => lastSettings(page)).toMatchObject({ min: set.min, max: set.max, autoNormalize: false });
  await expect.poll(async () => [await value(low(page)), await value(high(page))]).toEqual([set.min, set.max]);
  await low(page).dblclick();
  await expect.poll(() => picture(page)).toBe(before);
});

test('the handles cannot cross, and arrow keys move them', async ({ page }) => {
  await open(page, GRAY16);
  const { x, y } = await press(page, low(page));
  await page.mouse.move(x + 600, y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => await value(high(page)) - await value(low(page))).toBe(1);
  await reset(page).click();
  await expect(reset(page)).toBeHidden();
  const start = await value(low(page));
  await low(page).focus();
  await page.keyboard.press('ArrowRight');
  const once = await value(low(page));
  expect(once).toBeGreaterThan(start);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => await value(low(page)) - once).toBeGreaterThan((once - start) * 5);
  await expect(low(page)).toBeFocused();
  await expect.poll(async () => (await lastSettings(page))?.min).toBe(await value(low(page)));
});

test('a narrow range keeps its handles apart and values outside it in the plot', async ({ page }) => {
  await open(page, GRAY16);
  const full = await value(high(page));
  await page.evaluate(max => (document.querySelector('.histogram-overlay') && window.postMessage({ type: 'updateSettings', settings: { normalization: { min: 1000, max, autoNormalize: false, gammaMode: false } } }, '*')), 1000 + Math.round(full / 100));
  await expect.poll(() => value(low(page))).toBe(1000);
  const [a, b] = [(await low(page).boundingBox())!, (await high(page).boundingBox())!];
  expect(b.x - a.x).toBeGreaterThan(30);
  const max = Number(await high(page).getAttribute('aria-valuemax'));
  expect(max).toBeGreaterThan(1000 + full / 100);
  expect(max).toBeLessThan(full);
});

test('a gamma curve hides the handles, because the plot no longer shows the image values', async ({ page }) => {
  await open(page, GRAY16);
  await page.evaluate(() => window.postMessage({ type: 'updateSettings', settings: { normalization: { min: 0, max: 1, autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 2.2 } } }, '*'));
  await expect(low(page)).toHaveCount(0);
  await expect(page.locator('.histogram-labels span').last()).not.toBeEmpty();
});

test.describe('Touch histogram', () => {
  test.use({ hasTouch: true });

  test('double-tapping a histogram handle resets both endpoints', async ({ page }) => {
    await open(page, GRAY16);
    const limits = async () => [await value(low(page)), await value(high(page))];
    const original = await limits();
    await low(page).press('Shift+ArrowRight');
    await high(page).press('Shift+ArrowLeft');
    await expect(reset(page)).toBeVisible();
    await high(page).tap();
    await high(page).tap();
    await expect(reset(page)).toBeHidden();
    await expect.poll(limits).toEqual(original);
  });
});
