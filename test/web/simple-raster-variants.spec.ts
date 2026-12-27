import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Header variants of the simple formats, from the file picker to the samples behind the cursor. */
const floats = (...values: number[]) => Buffer.from(Float32Array.from(values).buffer);
const CASES: { name: string; bytes: Buffer; pixels: (number | null)[][] }[] = [
  // Half floats, bottom row first: 1 and -2 below 0.5 and 65504.
  { name: 'half.phm', bytes: Buffer.concat([Buffer.from('Ph\n2 2\n-1\n'), Buffer.from(Uint16Array.of(0x3c00, 0xc000, 0x3800, 0x7bff).buffer)]),
    pixels: [[0.5], [65504], [1], [-2]] },
  { name: 'alpha.pf4', bytes: Buffer.concat([Buffer.from('PF4\n1 2\n-1\n'), floats(1, 2, 3, 0.5, 5, 6, 7, 1)]),
    pixels: [[5, 6, 7, 1], [1, 2, 3, 0.5]] },
  { name: 'text.pnm', bytes: Buffer.from('\ufeffP2\r\n2 1\r\n300\r\n7 299\r\n', 'utf16le'), pixels: [[7], [299]] },
  { name: 'bands.pam', bytes: Buffer.concat([Buffer.from('P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGBN\nENDHDR\n'), Buffer.from([10, 20, 30, 0])]),
    pixels: [[10, 20, 30, 0]] },
];

for (const { name, bytes, pixels } of CASES) {
  test(`${name} shows its stored samples`, async ({ page }) => {
    const problems = collectProblems(page);
    await captureViewerMessages(page);
    await page.goto('/');
    await page.locator('#web-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: bytes });
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    const { width, height } = await automation(page, 'inspect');
    const seen = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) { seen.push((await automation(page, 'pixel', { x, y })).values); }
    }
    expect(seen).toEqual(pixels);
    if (name === 'bands.pam') {
      // The fourth band is data, not opacity: the pixel is painted.
      const alpha = await page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas.scale-to-fit')!;
        const copy = document.createElement('canvas');
        copy.width = copy.height = 1;
        const context = copy.getContext('2d')!;
        context.drawImage(canvas, 0, 0);
        return context.getImageData(0, 0, 1, 1).data[3];
      });
      expect(alpha).toBe(255);
    }
    expect(problems).toEqual([]);
  });
}
