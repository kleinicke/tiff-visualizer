import { expect, test, type Page } from '@playwright/test';
import * as path from 'node:path';

async function open(page: Page, name: string) {
  const lit: number[] = [];
  page.on('console', message => { const found = /Histogram highlight .* (\d+) lit\)/.exec(message.text()); if (found) lit.push(Number(found[1])); });
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles(path.resolve('test-samples', name));
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
  await page.evaluate(() => window.postMessage({ type: 'toggleHistogram' }, '*'));
  await expect(page.locator('.histogram-stat-item').first()).not.toBeEmpty();
  return lit;
}
const light = (page: Page) => page.locator('.histogram-highlight');
async function point(page: Page, share: number) {
  const plot = (await page.locator('.histogram-canvas').boundingBox())!;
  await page.mouse.move(plot.x + 5 + share * (plot.width - 10), plot.y + 60);
}
async function counts(page: Page) {
  const rows = await page.locator('.histogram-tooltip div:not(:first-child)').allInnerTexts();
  return rows.map(row => Number(row.replace(/[^\d]/g, '')));
}

for (const [name, settings] of [
  ['codec_ref_u16.tif', { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false } }],
  ['codec_ref_f32.tif', { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false } }],
  ['codec_ref_u16.tif', { normalization: { min: 9000, max: 30000, autoNormalize: false, gammaMode: false } }],
  ['codec_ref_u16.tif', { normalization: { min: 0, max: 1, autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 2.2 } }],
] as const) {
  test(`${name} with ${JSON.stringify(settings)} lights up as many pixels as the bar counts`, async ({ page }) => {
    const lit = await open(page, name);
    await page.evaluate(settings => window.postMessage({ type: 'updateSettings', settings }, '*'), settings);
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Find pixels' }).click();
    for (const share of [0.001, 0.31, 0.52, 0.77, 0.999]) {
      const before = lit.length;
      await point(page, share);
      await expect(light(page)).toBeVisible();
      await expect.poll(() => lit.length).toBeGreaterThan(before);
      expect(lit.at(-1), `at ${share}`).toBe((await counts(page))[0]);
    }
    await page.mouse.move(20, 400);
    await expect(light(page)).toHaveCount(0);
  });
}

test('after a handle was dragged the bars reach past the range and still light up their own pixels', async ({ page }) => {
  const lit = await open(page, 'codec_ref_u16.tif');
  const high = (await page.locator('.histogram-handle.high').boundingBox())!;
  const x = high.x + high.width / 2, y = high.y + high.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 110, y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Reset range' })).toBeVisible();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Find pixels' }).click();
  for (const share of [0.2, 0.45, 0.8, 0.95]) {
    const before = lit.length;
    await point(page, share);
    await expect.poll(() => lit.length).toBeGreaterThan(before);
    expect(lit.at(-1), `at ${share}`).toBe((await counts(page))[0]);
  }
});

test('the header buttons stay on one line while the range can be reset', async ({ page }) => {
  await open(page, 'codec_ref_u16.tif');
  await page.locator('.histogram-handle.high').press('Shift+ArrowLeft');
  await expect(page.getByRole('button', { name: 'Reset range' })).toBeVisible();
  for (let press = 0; press < 2; press++) {
    const header = page.locator('.histogram-header');
    expect(await header.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    for (const button of await page.locator('.histogram-button').all()) expect((await button.boundingBox())!.height).toBeLessThan(26);
    await page.locator('.histogram-scale').click();
  }
});

test('nothing lights up until it is turned on, and turning it off takes the light away', async ({ page }) => {
  await open(page, 'codec_ref_u16.tif');
  await point(page, 0.5);
  await page.waitForTimeout(200);
  await expect(light(page)).toHaveCount(0);
  const button = page.getByRole('button', { name: 'Find pixels' });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await point(page, 0.5);
  await expect(light(page)).toBeVisible();
  await button.click();
  await expect(light(page)).toHaveCount(0);
});
