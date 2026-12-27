import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, openInViewer } from './viewer-automation';

/**
 * A canvas above 2^28 pixels reads back as zeros, so a JPEG or PNG that large
 * showed its picture with a value of 0 everywhere. It now opens reduced and
 * reads its samples part by part. Small samples stand in for such files.
 */
for (const file of ['baseline-restart-interval.jpg', 'png_u8_rgb.png']) {
  test(`${file} measures the same when no canvas can hold it`, async ({ page }) => {
    await captureViewerMessages(page);
    const measured = async (scale: number) => {
      const { rows } = await automation(page, 'region', { x: 4 / scale, y: 2 / scale, width: 8 / scale, height: 6 / scale });
      return rows.map(({ mean, min, max }: Record<string, number>) => ({ mean, min, max }));
    };
    const { inspect: whole } = await openInViewer(page, 'test-samples/' + file);
    const expected = await measured(1);
    expect(expected.some(({ max }: { max: number }) => max > 0)).toBe(true);

    await page.addInitScript(area => {
      (globalThis as any).__tiffVisualizerMaxCanvasArea = area;
    }, Math.ceil(whole.width / 2) * Math.ceil(whole.height / 2));
    const { inspect } = await openInViewer(page, 'test-samples/' + file);
    await expect(page.locator('.pyramid-scene')).toHaveAttribute('data-scene-width', String(whole.width));
    expect([inspect.fullWidth, inspect.fullHeight]).toEqual([whole.width, whole.height]);
    expect([inspect.width, inspect.channels]).toEqual([Math.ceil(whole.width / 2), whole.channels]);
    expect(await measured(2)).toEqual(expected);
  });
}
