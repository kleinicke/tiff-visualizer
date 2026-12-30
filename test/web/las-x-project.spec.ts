import { expect, test, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

const ROOT = 'test-samples/scientific/las-x-project';
/** As written by scripts/generate-las-x-project.mjs. */
const sample = (c: number, z: number, x: number, y: number) => 1000 * c + 100 * z + 2 * y + x;
const members = readdirSync(ROOT, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => path.join(entry.parentPath, entry.name));

const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;
const ready = (page: Page) => expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });

async function checkProject(page: Page): Promise<void> {
  await ready(page);
  const series = page.locator('[data-axis="S"] select');
  await expect(series.locator('option')).toHaveText(['Stack 1', 'Cells A/Tiles']);
  expect(await pixel(page, 5, 3)).toEqual([sample(0, 0, 5, 3)]);
  await page.locator('[data-axis="Z"] input[type=range]').fill('2');
  await expect.poll(() => pixel(page, 5, 3)).toEqual([sample(0, 2, 5, 3)]);
  await page.locator('[data-axis="C"] select').selectOption({ label: 'GFP' });
  await expect.poll(() => pixel(page, 5, 3)).toEqual([sample(1, 2, 5, 3)]);
  // The channels of the other image are a TIFF each.
  await series.selectOption({ label: 'Cells A/Tiles' });
  await expect.poll(async () => { const { width, height } = await automation(page, 'inspect'); return [width, height]; }).toEqual([20, 12]);
  // The channel stays picked.
  expect(await pixel(page, 19, 11)).toEqual([sample(1, 0, 19, 11) & 255]);
  await page.locator('[data-axis="C"] select').selectOption({ label: 'Cy3' });
  await expect.poll(() => pixel(page, 19, 11)).toEqual([sample(0, 0, 19, 11)]);
}

test('a LAS X project opens from its files picked together', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(members);
  await expect(page.locator('body')).toContainText('shown without the images whose files could not be read: Lost.lof');
  await checkProject(page);
  expect(problems.filter(problem => !problem.includes('Lost'))).toEqual([]);
});

test('a LAS X project opens from its dropped folder', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const files = members.map(file => ({ path: path.relative(path.dirname(ROOT), file).split(path.sep), bytes: [...readFileSync(file)] }));
  await page.evaluate(files => {
    type Tree = { [name: string]: Tree | File };
    const tree: Tree = {};
    for (const { path, bytes } of files) {
      let at = tree;
      for (const part of path.slice(0, -1)) { at = (at[part] ??= {}) as Tree; }
      const name = path[path.length - 1];
      at[name] = new File([new Uint8Array(bytes)], name);
    }
    const entry = (name: string, node: Tree | File): unknown => node instanceof File
      ? { name, isDirectory: false, file: (done: (file: File) => void) => done(node) }
      : { name, isDirectory: true, createReader: () => {
        let left = Object.entries(node).map(([child, value]) => entry(child, value));
        return { readEntries: (done: (entries: unknown[]) => void) => { done(left); left = []; } };
      } };
    const [name, folder] = Object.entries(tree)[0];
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { items: [{ webkitGetAsEntry: () => entry(name, folder) }], files: [], types: ['Files'] } });
    document.body.dispatchEvent(event);
  }, files);
  await checkProject(page);
});

test('a LAS X project without its image files says what is missing', async ({ page }) => {
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(path.join(ROOT, 'project.xlef'));
  await expect(page.locator('body')).toContainText('The image files of this LAS X project were not found');
});

test('LAS X planes and TIFF siblings work when the host returns the whole file for a range', async ({ page }) => {
  await captureViewerMessages(page);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (!String(input).startsWith('blob:') || !new Headers(init?.headers).has('Range')) {
        return original(input, init);
      }
      // Older VS Code webviews returned all the bytes with a 206 status,
      // including for the one-byte probe of the project XML.
      const bytes = await (await original(input, { signal: init?.signal })).arrayBuffer();
      return new Response(bytes, {
        status: 206, headers: { 'Content-Range': `bytes 0-${bytes.byteLength - 1}/${bytes.byteLength}` },
      });
    };
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(members);
  await checkProject(page);
});
