import { expect, test, type Page } from '@playwright/test';

/** An icon or cursor of one-colour pictures, `[side, blue, green, red, alpha]`, as 32-bit bitmaps. */
function icon(kind: 1 | 2, pictures: number[][]): Buffer {
  const bodies = pictures.map(([side, ...pixel]) => {
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);
    header.writeInt32LE(side, 4);
    header.writeInt32LE(side * 2, 8);
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    return Buffer.concat([header, Buffer.alloc(side * side * 4, Buffer.from(pixel)), Buffer.alloc(Math.ceil(side / 32) * 4 * side)]);
  });
  const directory = Buffer.alloc(6 + 16 * bodies.length);
  directory.writeUInt16LE(kind, 2);
  directory.writeUInt16LE(bodies.length, 4);
  let at = directory.length;
  bodies.forEach((body, index) => {
    const entry = 6 + 16 * index;
    directory.set([pictures[index][0], pictures[index][0]], entry);
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(kind === 1 ? 32 : 2, entry + 6);
    directory.writeUInt32LE(body.length, entry + 8);
    directory.writeUInt32LE(at, entry + 12);
    at += body.length;
  });
  return Buffer.concat([directory, ...bodies]);
}

async function open(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.goto('/');
  await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

/** Size and first pixel of the image shown. */
const shown = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.scale-to-fit')!;
  const copy = document.createElement('canvas');
  [copy.width, copy.height] = [canvas.width, canvas.height];
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  return [canvas.width, canvas.height, ...context.getImageData(0, 0, 1, 1).data].join(' ');
});

test('shows every picture of an icon', async ({ page }) => {
  await open(page, 'app.ico', icon(1, [[16, 0, 0, 255, 255], [48, 255, 0, 0, 255], [32, 0, 255, 0, 255]]));
  // The largest first, as the browser picks it.
  await expect.poll(() => shown(page)).toBe('48 48 0 0 255 255');
  const choice = page.locator('[data-nav-key$=":Picture"] select');
  await expect(choice.locator('option')).toHaveText(['16 × 16, 32-bit', '48 × 48, 32-bit', '32 × 32, 32-bit']);
  await choice.selectOption({ label: '16 × 16, 32-bit' });
  await expect.poll(() => shown(page)).toBe('16 16 255 0 0 255');
  await choice.selectOption({ label: '32 × 32, 32-bit' });
  await expect.poll(() => shown(page)).toBe('32 32 0 255 0 255');
  // Another file starts afresh, without the choice.
  await page.locator('#web-file-input').setInputFiles({ name: 'one.ico', mimeType: 'application/octet-stream', buffer: icon(1, [[24, 9, 8, 7, 255]]) });
  await expect.poll(() => shown(page)).toBe('24 24 7 8 9 255');
  await expect(choice).toBeHidden();
});

test('opens a cursor and names its hot spot', async ({ page }) => {
  await open(page, 'arrow.cur', icon(2, [[32, 1, 2, 3, 255]]));
  await expect.poll(() => shown(page)).toBe('32 32 3 2 1 255');
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  await expect(page.locator('.metadata-panel')).toContainText('32 × 32, 32-bit, hot spot 1 2');
});
