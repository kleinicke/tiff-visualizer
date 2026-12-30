import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sample = (name: string) => readFileSync(join(__dirname, '../../test-samples/scientific', name));

async function open(page: Page, name: string, buffer: Buffer) {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/ready/);
}

async function openMetadata(page: Page) {
  await page.locator('body > canvas:not(.measure-overlay)').click({ button: 'right' });
  await page.getByText('Show Metadata Panel', { exact: true }).click();
  return page.locator('.metadata-panel');
}

for (const name of ['synthetic-climate.nc', 'synthetic-climate-nc4.nc']) {
  test(`${name}: the plane controls name the time and level on screen`, async ({ page }) => {
    await open(page, name, sample(name));
    const time = page.locator('.dataset-axis[data-axis="time"]');
    const level = page.locator('.dataset-axis[data-axis="plev"]');
    await expect(time.locator('.dataset-axis-reading')).toHaveText('2000-01-16 12:00');
    await expect(level.locator('.dataset-axis-reading')).toHaveText('1000 hPa');
    await time.locator('input').fill('1');
    await time.locator('input').dispatchEvent('input');
    await expect(time.locator('.dataset-axis-reading')).toHaveText('2000-02-15 00:00');
    await expect(time.locator('.dataset-axis-reading')).toBeVisible();
    await expect(level.locator('.dataset-axis-reading')).toHaveText('1000 hPa');
  });
}

// The last name says nothing: only the content tells that it is HDF5.
for (const [name, title] of [['fields.h5', 'HDF5'], ['fields.hdf5', 'HDF5'], ['fields.dat', 'NetCDF']]) {
  test(`${name}: an HDF5 file switches between its datasets`, async ({ page }) => {
    await open(page, name, sample('synthetic-filters.h5'));
    const overlay = page.locator('.dataset-overlay');
    await expect(overlay).toContainText(title);
    const datasets = overlay.locator('select').first();
    const shown = await datasets.inputValue();
    const other = await datasets.locator('option').evaluateAll((options, shown) =>
      (options as HTMLOptionElement[]).map(option => option.value).find(value => value !== shown && !/bzip2/.test(value))!, shown);
    await datasets.selectOption(other);
    await expect(overlay).not.toHaveClass(/dataset-overlay--loading/);
    await expect(page.locator('body')).toHaveClass(/ready/);
    await expect(datasets).toHaveValue(other);
    await expect(page.getByText('Rename it to end in')).toHaveCount(0);
  });
}

test('the Metadata panel lists the attributes of the variable and the file', async ({ page }) => {
  await open(page, 'climate.nc', sample('synthetic-climate.nc'));
  const panel = await openMetadata(page);
  const variable = panel.locator('details', { has: page.locator('summary', { hasText: /^Variable attributes \(/ }) });
  await expect(variable.locator('.metadata-panel-row').filter({ hasText: 'long_name' })).toContainText('Air temperature');
  await panel.locator('summary', { hasText: /^Global attributes \(1\)/ }).click();
  await expect(panel.locator('.metadata-panel-row').filter({ hasText: 'title' })).toContainText('Größe in µm');
});

test('a classic file above 32 MB opens one plane at a time', async ({ page }) => {
  // CDF-1, `t(time, y, x)` of int16: 40 steps of 1000 x 500; step i holds i.
  const [steps, height, width] = [40, 500, 1000];
  const u32 = (value: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(value); return b; };
  const text = (value: string) => Buffer.concat([u32(value.length), Buffer.from(value.padEnd(Math.ceil(value.length / 4) * 4, '\0'))]);
  const planeBytes = height * width * 2;
  const header = (begin: number) => Buffer.concat([Buffer.from('CDF\x01', 'latin1'), u32(0),
    u32(10), u32(3), text('time'), u32(steps), text('y'), u32(height), text('x'), u32(width), u32(0), u32(0),
    u32(11), u32(1), text('t'), u32(3), u32(0), u32(1), u32(2), u32(0), u32(0), u32(3), u32(planeBytes * steps), u32(begin)]);
  const head = header(header(0).length);
  const planes = Array.from({ length: steps }, (_, step) => {
    const plane = Buffer.alloc(planeBytes);
    for (let i = 0; i < planeBytes; i += 2) { plane.writeInt16BE(step, i); }
    return plane;
  });
  await page.addInitScript(() => {
    const sent: [string, number][] = (window as any).__sent = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.format && message.buffer) { sent.push([message.format, message.buffer.byteLength]); }
      return (post as any).call(this, message, ...rest);
    } as any;
  });
  await open(page, 'large.nc', Buffer.concat([head, ...planes]));
  const slider = page.locator('.dataset-axis[data-axis="time"] input');
  await slider.fill('39');
  await slider.dispatchEvent('input');
  const sent = () => page.evaluate(() => (window as any).__sent as [string, number][]);
  await expect.poll(async () => (await sent()).filter(([, bytes]) => bytes >= planeBytes).length).toBeGreaterThan(1);
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/);
  expect((await sent()).every(([format, bytes]) => format === 'netcdf-ranged' && bytes < 3 * planeBytes)).toBe(true);
});

test('the last metadata section stays above both layouts of the status bar', async ({ page }) => {
  await open(page, 'climate.nc', sample('synthetic-climate.nc'));
  const panel = await openMetadata(page);
  const last = panel.locator('summary', { hasText: /^Global attributes \(1\)/ });
  // A wide panel fits beside the navigation controls. With less room it
  // moves below them, and the legal links can occupy a second bottom row.
  for (const width of [1440, 1280, 840, 480, 1080]) {
    await page.setViewportSize({ width, height: 640 });
    await expect.poll(() => panel.evaluate(async node => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return node.getBoundingClientRect().bottom
        <= document.querySelector('.web-bottom-bar')!.getBoundingClientRect().top;
    }), { message: `Metadata clears the status bar at ${width}px` }).toBe(true);
    await last.click();
    await expect(panel.locator('.metadata-panel-row').filter({ hasText: 'title' })).toContainText('Größe in µm');
    await last.click();
  }
});
