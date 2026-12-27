import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/**
 * CZI, ND2 and LIF keep each channel as a plane of its own. The composite
 * must fetch the other channels at the shown Z, and the channel selector and
 * the panel must stay one control. In these files every channel is the same
 * ramp at another level, so the last pixel is the sum of the channels' tints.
 */
const CASES = [
  { file: 'test-samples/scientific/synthetic-stack.czi', names: ['DAPI', 'GFP'], mean: 155.5 },
  { file: 'test-samples/scientific/synthetic-stack.lif', names: ['Ch0', 'Ch1'], mean: 1111.5 },
  { file: 'test-samples/scientific/synthetic-stack.nd2', names: null, mean: null },
];

/** The last pixel as shown. */
const lastPixel = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')!;
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  return Array.from(context.getImageData(copy.width - 1, copy.height - 1, 1, 1).data.slice(0, 3));
});

for (const { file, names, mean } of CASES) {
  test(`${path.basename(file)} shows its channels as a composite`, async ({ page }) => {
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const { inspect } = await openInViewer(page, file);
    await page.evaluate(() => window.postMessage({ type: 'toggleChannels' }, '*'));
    const panel = page.locator('.channels-panel');
    await expect(panel.locator('.channel-row')).toHaveCount(2, { timeout: 15_000 });
    if (names) { for (const name of names) { await expect(panel).toContainText(name); } }
    const composite = panel.getByRole('button', { name: 'Composite' });
    await expect(composite, 'the view starts with one channel').not.toHaveClass(/active/);

    const tints = await panel.locator('.channel-swatch').evaluateAll(inputs => inputs.map(input => {
      const value = parseInt((input as HTMLInputElement).value.slice(1), 16);
      return [value >> 16, value >> 8 & 255, value & 255];
    }));
    expect(tints[0]).not.toEqual(tints[1]);
    await composite.click();
    await expect.poll(() => lastPixel(page)).toEqual([0, 1, 2].map(i => Math.min(255, tints[0][i] + tints[1][i])));

    // The selector solos within the composite, also after a step along Z.
    const overlay = page.locator('.dataset-overlay');
    const channel = overlay.locator('label', { hasText: /^C\b/ });
    if (names) { await channel.locator('select').selectOption({ index: 1 }); } else { await channel.locator('input[type=range]').fill('1'); }
    await expect.poll(() => lastPixel(page)).toEqual(tints[1]);
    // No frame in between shows one channel in grey.
    await page.evaluate(() => {
      const seen = new Set<string>();
      (window as any).seenPixels = seen;
      const read = () => {
        for (const canvas of document.querySelectorAll<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')) {
          if (!canvas.offsetParent && canvas.style.display === 'none') { continue; }
          const copy = document.createElement('canvas');
          copy.width = copy.height = 1;
          const context = copy.getContext('2d')!;
          context.drawImage(canvas, canvas.width - 1, canvas.height - 1, 1, 1, 0, 0, 1, 1);
          seen.add(Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3)).join(','));
        }
      };
      const look = () => {
        read();
        requestAnimationFrame(() => setTimeout(look, 0));
      };
      look();
      // Also each canvas at the moment it is put in place, whatever the timing.
      new MutationObserver(read).observe(document.body, { childList: true });
    });
    await overlay.locator('label', { hasText: /^(Z|Frame)\b/ }).locator('input[type=range]').fill('1');
    await expect(overlay).not.toHaveClass(/loading/);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => [...(window as any).seenPixels])).toEqual([tints[1].join(',')]);
    await expect.poll(() => lastPixel(page)).toEqual(tints[1]);
    await panel.locator('.channel-row').nth(1).getByRole('button', { name: 'Solo' }).click();
    await expect.poll(() => lastPixel(page)).toEqual([0, 1, 2].map(i => Math.min(255, tints[0][i] + tints[1][i])));

    // Off again: the plane the selector is on.
    await composite.click();
    if (mean !== null) {
      await expect.poll(async () => {
        const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height }).catch(() => null);
        return region?.rows?.[0]?.mean;
      }).toBeCloseTo(mean, 3);
    }
    await expect.poll(async () => new Set(await lastPixel(page)).size, 'shown in grey').toBe(1);
    expect(problems).toEqual([]);
  });
}

test('stepping Z in an OME-TIFF composite never shows one channel in grey', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await openInViewer(page, 'test-samples/ome_3ch_z.ome.tif');
  await page.evaluate(() => window.postMessage({ type: 'toggleChannels' }, '*'));
  const panel = page.locator('.channels-panel');
  await expect(panel.locator('.channel-row')).toHaveCount(3, { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Composite' }).click();
  // A colour chosen by hand belongs to the file, so the step keeps it.
  await panel.locator('.channel-swatch').first().fill('#ff00ff');
  const coloured = () => page.evaluate(() => (window as any).anyColour());
  await page.evaluate(() => {
    const w = window as any;
    w.anyColour = () => [...document.querySelectorAll<HTMLCanvasElement>('body > canvas:not(.measure-overlay)')].every(canvas => {
      const copy = document.createElement('canvas');
      copy.width = canvas.width; copy.height = canvas.height;
      const context = copy.getContext('2d')!;
      context.drawImage(canvas, 0, 0);
      const { data } = context.getImageData(0, 0, copy.width, copy.height);
      return data.some((value, i) => i % 4 === 0 && (value !== data[i + 1] || value !== data[i + 2]));
    });
  });
  await expect.poll(coloured).toBe(true);
  await page.evaluate(() => {
    const w = window as any;
    w.shown = [];
    new MutationObserver(() => w.shown.push(w.anyColour())).observe(document.body, { childList: true });
  });
  const z = page.locator('.dataset-overlay [data-axis="Z"]');
  await z.locator('input[type=range]').fill('1');
  await expect(z.locator('.dataset-axis-value')).toHaveText('2 / 2');
  await expect.poll(() => page.evaluate(() => (window as any).shown.length)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).shown)).not.toContain(false);
  await expect(panel.locator('.channel-swatch').first()).toHaveValue('#ff00ff');
  expect(problems).toEqual([]);
});
