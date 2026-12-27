import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Zarr folders: picked, dropped, and one too large to read whole. */

const sample = (name: string) => path.resolve(__dirname, '../../test-samples/zarr', name);
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const slider = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"] input[type=range]`);

async function pick(page: Page, folder: string): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-web-action="more"]').click();
  await page.getByRole('button', { name: 'Open Zarr folder…' }).click();
  await (await chooser).setFiles(folder);
}

async function start(page: Page): Promise<string[]> {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/');
  return problems;
}

test('a picked OME-Zarr folder opens with its channels and planes', async ({ page }) => {
  const problems = await start(page);
  await pick(page, sample('cells.ome.zarr'));
  await expect(page.locator('body')).toHaveClass(/ready/);
  const info = await automation(page, 'inspect');
  expect([info.width, info.height]).toEqual([60, 40]);
  expect(await pixel(page, 7, 3)).toEqual([187]);
  await slider(page, 'Z').fill('2');
  await expect.poll(() => pixel(page, 7, 3)).toEqual([2187]);
  await page.locator('.dataset-overlay [data-axis="C"] select').selectOption({ label: 'GFP' });
  await expect.poll(() => pixel(page, 7, 3)).toEqual([12187]);
  expect(problems).toEqual([]);
});

test('a dropped Zarr folder opens the same way, and arrays are chosen by name', async ({ page }) => {
  const problems = await start(page);
  // Playwright cannot drop a real folder: a stand-in with the same interface.
  const files: Record<string, number[]> = {};
  const root = sample('results.zarr');
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const file = path.join(entry.parentPath, entry.name);
      files[path.relative(root, file).split(path.sep).join('/')] = [...fs.readFileSync(file)];
    }
  }
  await page.evaluate(files => {
    const folder = (at: string, name: string): any => ({
      name, isDirectory: true,
      getFile: (path: string, _: unknown, ok: (entry: any) => void, fail: () => void) => files[path]
        ? ok({ file: (ok: (file: File) => void) => ok(new File([new Uint8Array(files[path])], path.split('/').pop()!)) }) : fail(),
      getDirectory: (path: string, _: unknown, ok: (entry: any) => void) => ok(folder(`${path}/`, path.split('/').pop()!)),
      createReader: () => {
        const names = new Map(Object.keys(files).filter(key => key.startsWith(at)).map(key => key.slice(at.length).split('/')).map(parts => [parts[0], parts.length > 1]));
        let batches = [[...names].map(([name, isDirectory]) => ({ name, isDirectory }))];
        return { readEntries: (ok: (entries: any[]) => void) => ok(batches.shift() ?? []) };
      },
    });
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { files: [], items: [{ webkitGetAsEntry: () => folder('', 'results.zarr') }] } });
    document.body.dispatchEvent(event);
  }, files);
  await expect(page.locator('body')).toHaveClass(/ready/);
  // The picture, not the list of scores, which comes later by name.
  expect(await pixel(page, 8, 5)).toEqual([5.25]);
  await expect(page.locator('.dataset-overlay')).toContainText('run1/depth');
  await slider(page, 'Axis 0').fill('3');
  await expect.poll(() => pixel(page, 8, 5)).toEqual([305.25]);
  expect(problems).toEqual([]);
});

test('a large image opens at a stored resolution and reads the finer ones on demand', async ({ page }) => {
  const logs: string[] = [];
  page.on('console', message => logs.push(message.text()));
  const problems = await start(page);
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zarr-')), 'slide.zarr');
  const write = (name: string, data: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), data instanceof Uint8Array ? data : JSON.stringify(data));
  };
  const side = 16384, chunk = 512, levels = [1, 2, 4, 8];
  write('.zgroup', { zarr_format: 2 });
  write('.zattrs', { multiscales: [{ version: '0.4', axes: [{ name: 'y', type: 'space' }, { name: 'x', type: 'space' }], datasets: levels.map((_, i) => ({ path: String(i) })) }] });
  levels.forEach((factor, i) => {
    write(`${i}/.zarray`, { zarr_format: 2, shape: [side / factor, side / factor], chunks: [chunk, chunk], dtype: '|u1', compressor: null, filters: null, order: 'C', fill_value: 10 + i, dimension_separator: '/' });
    // One stored chunk in the middle; the rest was never written.
    const middle = side / factor / 2 / chunk;
    write(`${i}/${middle}/${middle}`, new Uint8Array(chunk * chunk).fill(200 + i));
  });
  try {
    await pick(page, root);
    const scene = page.locator('.pyramid-scene');
    await expect(scene).toBeVisible();
    await expect(scene).toHaveAttribute('data-scene-width', String(side));
    // The overview is the coarsest level that fills a window, not the full image.
    expect((await automation(page, 'inspect')).width).toBe(side / 8);
    expect(await pixel(page, 5, 5)).toEqual([13]);
    await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
    await expect.poll(() => logs.some(line => line.includes('[Tiles] painted Full')), { timeout: 15_000 }).toBe(true);
    // The pointer reads the full resolution, whose stored chunk holds 200.
    const box = (await scene.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30);
    await expect(page.locator('body')).toContainText(/82\d\dx82\d\d\s+200/);
  } finally {
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
  }
  expect(problems).toEqual([]);
});

test('a folder without Zarr metadata says so', async ({ page }) => {
  await start(page);
  await pick(page, path.resolve(__dirname, '../../test-samples/raw'));
  await expect(page.locator('#web-toast-region')).toContainText('holds no Zarr metadata');
});
