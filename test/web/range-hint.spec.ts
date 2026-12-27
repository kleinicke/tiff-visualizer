import { expect, test, type Page } from '@playwright/test';

const WIDTH = 64, HEIGHT = 48;
type Samples = (index: number) => number;
const ramp = (from: number, to: number): Samples => index => Math.round(from + (to - from) * (index % (WIDTH * HEIGHT)) / (WIDTH * HEIGHT - 1));
function pgm(maximum: number, sample: Samples, channels = 1) {
  const data = Buffer.alloc(WIDTH * HEIGHT * channels * (maximum > 255 ? 2 : 1));
  for (let index = 0; index < WIDTH * HEIGHT * channels; index++) {
    if (maximum > 255) data.writeUInt16BE(sample(index), index * 2); else data[index] = sample(index);
  }
  return Buffer.concat([Buffer.from(`P${channels === 3 ? 6 : 5}\n${WIDTH} ${HEIGHT}\n${maximum}\n`), data]);
}
function colorPfm(sample: Samples) {
  return Buffer.concat([Buffer.from(`PF\n${WIDTH} ${HEIGHT}\n-1.0\n`), Buffer.from(Float32Array.from({ length: WIDTH * HEIGHT * 3 }, (_, index) => sample(index)).buffer)]);
}
function npy(sample: Samples) {
  const text = `{'descr': '<u2', 'fortran_order': False, 'shape': (${HEIGHT}, ${WIDTH}), }`;
  const header = Buffer.from(text.padEnd(117) + '\n'), head = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 118, 0]);
  return Buffer.concat([head, header, Buffer.from(Uint16Array.from({ length: WIDTH * HEIGHT }, (_, index) => sample(index)).buffer)]);
}

const hint = (page: Page) => page.locator('.range-hint');
const mode = (page: Page) => page.evaluate(() => (window as any).normalization);
async function open(page: Page, files: Record<string, Buffer>) {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.evaluate(() => window.addEventListener('message', event => { if (event.data?.type === 'updateSettings') (window as any).normalization = event.data.settings.normalization; }));
  await page.locator('#web-file-input').setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, mimeType: '', buffer })));
  await expect(page.locator('body')).toHaveClass(/ready/, { timeout: 30_000 });
}

for (const [name, file, text] of [
  ['12-bit samples in 16 bits', { 'camera.pgm': pgm(65535, ramp(85, 2416)) }, 'Values run from 85 to 2416'],
  ['a mask of class numbers', { 'mask.pgm': pgm(255, index => index % 7 === 0 ? 3 : 0) }, 'Values run from 0 to 3'],
  ['samples near the top of the range', { 'top.pgm': pgm(65535, ramp(62000, 65000)) }, 'Values run from 62000 to 65000'],
  ['float colors from 0 to 255', { 'white.pfm': colorPfm(ramp(0, 255)) }, 'Values run from 0 to 255'],
] as const) {
  test(`${name}: the hint names the range, and Fit range shows the picture`, async ({ page }) => {
    await open(page, file);
    await expect(hint(page)).toContainText(text);
    expect((await mode(page)).autoNormalize).toBe(false);
    await page.getByRole('button', { name: 'Fit range' }).click();
    await expect(hint(page)).toHaveCount(0);
    await expect.poll(async () => (await mode(page)).autoNormalize).toBe(true);
    await page.waitForTimeout(400);
    await expect(hint(page)).toHaveCount(0);
  });
}

test('a few outliers do not count, so the fitted picture is not flat again', async ({ page }) => {
  await open(page, { 'hot.pgm': pgm(65535, index => index === 700 ? 65535 : ramp(100, 3000)(index)) });
  await expect(hint(page)).toContainText('Most values run from 10');
  await page.getByRole('button', { name: 'Fit range' }).click();
  await expect.poll(async () => (await mode(page)).gammaMode).toBe(false);
  const { autoNormalize, max } = await mode(page);
  expect(autoNormalize).toBe(false);
  expect(max).toBeLessThan(3001);
  await expect(hint(page)).toHaveCount(0);
});

for (const [name, file] of [
  ['an ordinary picture', { 'gray.pgm': pgm(65535, ramp(0, 65535)) }],
  ['a dark picture with one bright part', { 'lamp.pgm': pgm(255, index => index < 100 ? 240 : 4) }],
  ['a picture that is all black', { 'black.pgm': pgm(65535, () => 0) }],
  ['a photo that was stored dark', { 'night.ppm': pgm(255, ramp(0, 12), 3) }],
  ['a blank page', { 'page.pgm': pgm(255, ramp(246, 255)) }],
  ['an automatic range', { 'camera.npy': npy(ramp(85, 2416)) }],
] as const) {
  test(`${name} shows no hint`, async ({ page }) => {
    await open(page, file);
    await page.waitForTimeout(700);
    await expect(hint(page)).toHaveCount(0);
  });
}

test('another display setting takes the hint away, and closing it silences the next file', async ({ page }) => {
  const dark = pgm(65535, ramp(85, 2416));
  await open(page, { 'one.pgm': dark, 'two.pgm': dark, 'three.pgm': dark });
  await expect(hint(page)).toBeVisible();
  await page.evaluate(() => window.postMessage({ type: 'updateSettings', settings: { brightness: { offset: 5 } } }, '*'));
  await expect(hint(page)).toHaveCount(0);
  await page.evaluate(() => window.postMessage({ type: 'updateSettings', settings: { brightness: { offset: 0 } } }, '*'));
  await page.locator('.web-image-tab').nth(1).click();
  await expect(hint(page)).toBeVisible();
  await page.getByRole('button', { name: 'Close range hint' }).click();
  await expect(hint(page)).toHaveCount(0);
  await page.locator('.web-image-tab').nth(2).click();
  await page.waitForTimeout(700);
  await expect(hint(page)).toHaveCount(0);
});
