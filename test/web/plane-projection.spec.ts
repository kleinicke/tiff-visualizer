import { tiffStack } from './tiff-stack';
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/** Projections from the right-click menu; opening a stack still shows one plane. */
for (const file of ['synthetic-stack.czi', 'synthetic-stack.lif', 'synthetic-stack.nd2', 'synthetic-cube.fits', '../volumes/pattern_f32_zlib.mha', '../volumes/pattern_i16_gzip.nrrd']) {
  test(`${path.basename(file)} shows a stack as one picture`, async ({ page }) => {
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const { inspect } = await openInViewer(page, `test-samples/scientific/${file}`);
    const overlay = page.locator('.dataset-overlay');
    const slider = overlay.locator('[data-axis="Z"], [data-axis="Frame"], [data-axis="Axis 3"]');
    const axis = (await slider.getAttribute('data-axis'))!;
    const input = slider.locator('input[type=range]');
    const count = Number(await input.getAttribute('max')) + 1;
    const means = async () => {
      const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height }).catch(() => null);
      return region?.rows?.[0]?.mean as number | undefined;
    };
    const planes: number[] = [];
    for (let index = 0; index < count; index++) {
      await input.fill(String(index));
      await expect(overlay).not.toHaveClass(/loading/);
      let mean: number | undefined;
      await expect.poll(async () => { mean = await means(); return mean !== undefined && mean !== planes.at(-1); }).toBe(true);
      planes.push(mean!);
    }

    await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: `Maximum Projection over ${axis}` }).click();
    const row = overlay.locator('[data-nav-key="projection"] select');
    await expect(row).toBeVisible();
    await expect(overlay.locator('.dataset-note')).toHaveText(`Maximum of ${count} planes along ${axis}`);
    await row.selectOption({ label: 'Mean projection' });
    await expect(overlay.locator('.dataset-note')).toHaveText(`Mean of ${count} planes along ${axis}`);
    await expect.poll(means).toBeCloseTo(planes.reduce((sum, value) => sum + value, 0) / count, 2);
    await row.selectOption({ label: 'Sum projection' });
    await expect.poll(means).toBeCloseTo(planes.reduce((sum, value) => sum + value, 0), 1);

    // Back to the plane it started from.
    await row.selectOption({ label: 'Single planes' });
    await expect(row).toHaveCount(0);
    await expect(input).toHaveValue(String(count - 1));
    await expect.poll(means).toBeCloseTo(planes[count - 1], 3);
    expect(problems).toEqual([]);
  });
}

test('a channel composite projects every channel', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await openInViewer(page, 'test-samples/scientific/synthetic-stack.czi');
  await page.evaluate(() => window.postMessage({ type: 'toggleChannels' }, '*'));
  const panel = page.locator('.channels-panel');
  await expect(panel.locator('.channel-row')).toHaveCount(2, { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Composite' }).click();
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Maximum Projection over Z' }).click();
  await expect(page.locator('.dataset-overlay .dataset-note')).toContainText('Maximum of');
  await expect(panel.getByRole('button', { name: 'Composite' })).toHaveClass(/active/);
  await expect(panel.locator('.channel-row')).toHaveCount(2);
  expect(problems).toEqual([]);
});

async function openNpyStack(page: Page) {
  await captureViewerMessages(page);
  const header = "{'descr': '<u2', 'fortran_order': False, 'shape': (3, 40, 50), }".padEnd(117) + '\n';
  const data = new Uint16Array(3 * 40 * 50).map((_, i) => [100, 300, 200][Math.floor(i / 2000)]);
  const buffer = Buffer.concat([Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, header.length, 0]), Buffer.from(header, 'latin1'), Buffer.from(data.buffer)]);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'stack.npy', mimeType: '', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Maximum Projection over/ }).click();
  await expect(page.locator('.dataset-overlay .dataset-note')).toContainText('Maximum of 3 planes');
}

test('a NumPy stack projects too', async ({ page }) => {
  const timings: string[] = [];
  page.on('console', message => {
    if (message.text().startsWith('[Perf] NPY/NPZ:')) timings.push(message.text());
  });
  await openNpyStack(page);
  // One initial (deferred) render, then one immediate projection.
  await expect.poll(() => timings.filter(line => line.includes(' | visible ')).length).toBe(2);
  expect((await automation(page, 'region', { x: 0, y: 0, width: 50, height: 40 })).rows[0].mean).toBe(300);
});

async function openTiff(page: any, name: string, buffer: Buffer): Promise<void> {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'image/tiff', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}
const meanOf = (page: any) => async () => (await automation(page, 'region', { x: 0, y: 0, width: 40, height: 30 }).catch(() => null))?.rows?.[0]?.mean;
const project = async (page: any, axis: string) => {
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: `Maximum Projection over ${axis}` }).click();
};

test('an OME-TIFF stack projects over Z at the time point shown', async ({ page }) => {
  const problems = collectProblems(page);
  const ome = '<?xml version="1.0"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYZTC" Type="uint16" SizeX="40" SizeY="30" SizeZ="3" SizeC="1" SizeT="2"><TiffData/></Pixels></Image></OME>';
  await openTiff(page, 'stack.ome.tif', tiffStack([100, 500, 300, 1000, 65000, 4000], ome));
  const overlay = page.locator('.dataset-overlay');
  await expect.poll(meanOf(page)).toBe(100);
  await project(page, 'Z');
  await expect(overlay.locator('.dataset-note')).toHaveText('Maximum of 3 planes along Z');
  await expect.poll(meanOf(page)).toBe(500);
  await expect(overlay.locator('[data-axis="Z"] input')).toHaveCount(0);

  // Another time point is projected as well, and keeps large values exact.
  await overlay.locator('[data-axis="T"] input[type=range]').fill('1');
  await expect.poll(meanOf(page)).toBe(65000);
  const row = overlay.locator('[data-nav-key="projection"] select');
  await row.selectOption({ label: 'Sum projection' });
  await expect.poll(meanOf(page)).toBe(70000);
  await row.selectOption({ label: 'Mean projection' });
  await expect.poll(meanOf(page)).toBeCloseTo(70000 / 3, 1);
  await row.selectOption({ label: 'Minimum projection' });
  await expect.poll(meanOf(page)).toBe(1000);
  await row.selectOption({ label: 'Single planes' });
  await expect(overlay.locator('[data-axis="Z"] input')).toHaveValue('0');
  await expect(overlay.locator('.dataset-note')).not.toContainText('Minimum');
  await expect.poll(meanOf(page)).toBe(1000);
  expect(problems).toEqual([]);
});

test('a later TIFF page can need more precision than the visible page', async ({ page }) => {
  const problems = collectProblems(page);
  await openTiff(page, 'wide.tif', tiffStack([0, 16777217], '', 40, 30, 32));
  await expect.poll(meanOf(page)).toBe(0);
  await project(page, 'Page');
  await expect(page.locator('.dataset-overlay .dataset-note')).toHaveText('Maximum of 2 planes along Page');
  const pixel = async () => (await automation(page, 'pixel', { x: 0, y: 0 })).values[0];
  await expect.poll(pixel).toBe(16777217);
  await expect.poll(meanOf(page)).toBe(16777217);
  const select = page.locator('.dataset-overlay [data-nav-key="projection"] select');
  await select.selectOption({ label: 'Mean projection' });
  await expect.poll(pixel).toBe(8388608.5);
  await expect.poll(meanOf(page)).toBe(8388608.5);
  expect(problems).toEqual([]);
});

test('a TIFF projection never packs a wider page into the first page’s sample type', async ({ page }) => {
  await openTiff(page, 'mixed.tif', tiffStack([100, 100000], '', 40, 30, [16, 32]));
  await expect.poll(meanOf(page)).toBe(100);
  await project(page, 'Page');
  await expect(page.locator('.dataset-overlay .dataset-note')).toHaveText('Maximum of 2 planes along Page');
  await expect.poll(meanOf(page)).toBe(100000);
});

test('plain TIFF pages of one size project over the pages', async ({ page }) => {
  const problems = collectProblems(page);
  await openTiff(page, 'pages.tif', tiffStack([10, 40, 20, 30]));
  await expect.poll(meanOf(page)).toBe(10);
  await project(page, 'Page');
  await expect(page.locator('.dataset-overlay .dataset-note')).toHaveText('Maximum of 4 planes along Page');
  await expect.poll(meanOf(page)).toBe(40);
  await page.locator('.dataset-overlay [data-nav-key="projection"] select').selectOption({ label: 'Single planes' });
  await expect.poll(meanOf(page)).toBe(10);
  expect(problems).toEqual([]);
});

test('the channels of an OME-TIFF composite are projected together', async ({ page }) => {
  const problems = collectProblems(page);
  const ome = '<?xml version="1.0"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06"><Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYZCT" Type="uint16" SizeX="40" SizeY="30" SizeZ="2" SizeC="2" SizeT="1"><Channel ID="Channel:0:0" Name="A"/><Channel ID="Channel:0:1" Name="B"/><TiffData/></Pixels></Image></OME>';
  await openTiff(page, 'composite.ome.tif', tiffStack([100, 200, x => x < 10 ? 900 : 0, x => x >= 30 ? 900 : 0], ome));
  await page.evaluate(() => window.postMessage({ type: 'toggleChannels' }, '*'));
  const panel = page.locator('.channels-panel');
  await expect(panel.locator('.channel-row')).toHaveCount(2, { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Composite' }).click();
  await project(page, 'Z');
  await expect(page.locator('.dataset-overlay .dataset-note')).toHaveText('Maximum of 2 planes along Z');
  await expect(page.locator('.dataset-overlay')).not.toHaveClass(/loading/);
  await expect(panel.getByRole('button', { name: 'Composite' })).toHaveClass(/active/);
  await page.mouse.move(640, 360);
  await expect.poll(meanOf(page)).toBe(200);
  // Channel B is bright on the left in one plane and on the right in the other.
  const greens = () => page.locator('body > canvas:not(.measure-overlay)').first().evaluate(canvas => {
    const copy = document.createElement('canvas');
    copy.width = 40; copy.height = 30;
    const context = copy.getContext('2d')!;
    context.drawImage(canvas as HTMLCanvasElement, 0, 0, 40, 30);
    return [2, 20, 37].map(x => Math.max(...context.getImageData(x, 15, 1, 1).data.slice(0, 3)));
  });
  await panel.locator('.channel-row', { hasText: 'B' }).getByRole('button', { name: 'Solo' }).click();
  await expect.poll(async () => { const [left, middle, right] = await greens(); return left > 200 && right > 200 && middle < 50; }).toBe(true);
  expect(problems).toEqual([]);
});

test('a change in NumPy projection type waits for its own display settings', async ({ page }) => {
  const problems = collectProblems(page);
  await openNpyStack(page);
  await expect.poll(meanOf(page)).toBe(300);
  const held = await page.evaluate(() => new Promise<number>(resolve => {
    const post = window.postMessage;
    const replies: unknown[] = [];
    const select = (label: string) => {
      const input = document.querySelector<HTMLSelectElement>('[data-nav-key="projection"] select')!;
      input.value = [...input.options].find(option => option.text === label)!.value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    window.postMessage = (...args) => {
      const message = args[0];
      if (message?.type !== 'updateSettings' || !message.isInitialRender) {
        Reflect.apply(post, window, args);
        return;
      }
      replies.push(message);
      if (replies.length !== 1) return;
      setTimeout(() => select('Sum projection'), 0);
      setTimeout(() => {
        window.postMessage = post;
        for (const reply of replies) window.postMessage(reply, location.origin);
        resolve(replies.length);
      }, 450);
    };
    select('Mean projection');
  }));
  expect(held).toBe(1);
  await expect.poll(meanOf(page)).toBe(600);
  await expect(page.locator('.dataset-overlay .dataset-note')).toContainText('Sum of 3 planes');
  expect(problems).toEqual([]);
});

test('a NumPy projection keeps the precision of later planes', async ({ page }) => {
  await captureViewerMessages(page);
  const header = "{'descr': '<f8', 'fortran_order': False, 'shape': (4, 40, 50), }".padEnd(117) + '\n';
  const data = new Float64Array(4 * 40 * 50);
  data.fill(16777217, 3 * 40 * 50);
  const buffer = Buffer.concat([Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, header.length, 0]), Buffer.from(header, 'latin1'), Buffer.from(data.buffer)]);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'wide.npy', mimeType: '', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect.poll(meanOf(page)).toBe(0);
  await page.locator('body > canvas:not(.measure-overlay)').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Maximum Projection over/ }).click();
  await expect(page.locator('.dataset-overlay .dataset-note')).toContainText('Maximum of 4 planes');
  await expect.poll(meanOf(page)).toBe(16777217);
  await page.locator('.dataset-overlay [data-nav-key="projection"] select').selectOption({ label: 'Mean projection' });
  await expect.poll(meanOf(page)).toBe(4194304.25);
});
