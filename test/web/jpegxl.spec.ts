import { test, expect, type Page } from '@playwright/test';
import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

const FILES = 'test-samples/jxl/';

const row = (page: Page, axis: string) => page.locator(`.dataset-overlay [data-axis="${axis}"]`);
const pixel = async (page: Page, x: number, y: number) => (await automation(page, 'pixel', { x, y })).values;

test('a JPEG XL animation steps through its frames and plays at its own speed', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'animation6.jxl');
  const slider = row(page, 'Frame').locator('input[type=range]');
  await expect(slider).toHaveAttribute('max', '5');
  const samples = async () => Promise.all([[2, 2], [20, 20], [40, 40]].map(([x, y]) => pixel(page, x, y)));
  const first = await samples();
  await slider.fill('1');
  await expect.poll(samples).not.toEqual(first);
  await slider.fill('0');
  await expect.poll(samples).toEqual(first);
  await row(page, 'Frame').getByRole('button', { name: /^Play/ }).click();
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(1);
});

test('the depth beside a JPEG XL picture opens with its own values', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'g16_depthf16.jxl');
  const select = page.locator('.dataset-overlay').locator('label', { hasText: /^Channel\b/ }).locator('select');
  await select.selectOption({ label: 'Depth' });
  await expect.poll(() => pixel(page, 1, 0)).toEqual([-2556]);
});

for (const gpu of [true, false]) {
  test(`a Display P3 JPEG XL keeps its colours and its stored values (${gpu ? 'WebGL' : 'CPU'})`, async ({ page }) => {
    await captureViewerMessages(page);
    await openInViewer(page, FILES + 'cs_p3_xyb.jxl');
    await automation(page, 'display', { settings: {
      gpuAcceleration: gpu, displayColormap: 'none', normalization: { autoNormalize: false, gammaMode: false, min: 0, max: 65535 },
      gamma: { in: 1, out: 1 }, brightness: { offset: 0 },
    } });
    const at = (x: number) => pixel(page, x, 4) as Promise<number[]>;
    const drawn = async () => {
      const { png } = await automation(page, 'capture');
      return page.evaluate(async source => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + source;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        return Array.from({ length: 12 }, (_, x) => [...context.getImageData(x, 4, 1, 1).data.subarray(0, 3)]);
      }, png);
    };
    const pixels = await drawn();
    let moved = 0;
    for (const [x, seen] of pixels.entries()) {
      const stored = (await at(x)).map(value => value / 65535);
      p3ToSrgb(stored).forEach((want, c) => {
        // The curves have 256 steps, so a dark channel may be a few levels off.
        expect(Math.abs(seen[c] - want), `pixel ${x}, channel ${c}`).toBeLessThanOrEqual(6);
        moved = Math.max(moved, Math.abs(want - stored[c] * 255));
      });
    }
    // The conversion is visible, or this test would prove nothing.
    expect(moved).toBeGreaterThan(12);
  });
}

test('TIFF and DICOM files with JPEG XL inside decode in the worker', async ({ page }) => {
  await page.addInitScript(() => {
    const replies = (window as any).__replies = [] as { ok: boolean, decodedWith?: string }[];
    const add = Worker.prototype.addEventListener;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
      if (message?.format && message.buffer) {
        add.call(this, 'message', ((event: MessageEvent) => {
          if (event.data?.id === message.id && !event.data.type) { replies.push({ ok: event.data.ok, decodedWith: event.data.result?.decodedWith }); }
        }) as EventListener);
      }
      return (post as any).call(this, message, ...rest);
    } as any;
  });
  await captureViewerMessages(page);
  for (const file of ['test-samples/jxl_u16.tif', FILES + 'rgba_opaque_lossy.tif', 'test-samples/scientific/synthetic-ct-jpegxl.dcm']) {
    await page.evaluate(() => { const replies = (window as any).__replies; if (replies) { replies.length = 0; } });
    await openInViewer(page, file);
    const replies = await page.evaluate(() => (window as any).__replies);
    expect(replies.length, file).toBeGreaterThan(0);
    expect(replies.at(-1), file).toEqual({ ok: true, decodedWith: expect.stringContaining('worker') });
  }
});

test('the Metadata panel lists the Exif tags of a JPEG XL file', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'exif_brob.jxl');
  await page.evaluate(() => window.postMessage({ type: 'toggleMetadata' }, location.origin));
  const panel = page.locator('.metadata-panel, #metadata-panel').first();
  await expect(panel).toContainText('Pixelmator Pro');
});

test('a JPEG XL file cut short shows what it holds and says so', async ({ page }) => {
  await captureViewerMessages(page);
  await openInViewer(page, FILES + 'cut_depth.jxl');
  await expect(page.getByText(/The JPEG XL file is cut short or damaged/).first()).toBeVisible();
});

/** Display P3 (sRGB curve) in 0..1 as sRGB levels. */
function p3ToSrgb(rgb: number[]): number[] {
  const [r, g, b] = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return [
    1.22494 * r - 0.22494 * g,
    -0.042057 * r + 1.042057 * g,
    -0.019638 * r - 0.078636 * g + 1.098274 * b,
  ].map(v => Math.min(1, Math.max(0, v))).map(v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}
