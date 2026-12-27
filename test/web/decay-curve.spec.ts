import { expect, test } from '@playwright/test';

import { automation, captureViewerMessages, collectProblems, openInViewer } from './viewer-automation';

/** The decay curve panel of a lifetime image, against the image's own time bins. */
for (const file of ['synthetic-flim.sdt', 'synthetic-flim-zip.sdt']) {
  test(`${file} shows the photons over time`, async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await captureViewerMessages(page);
    const problems = collectProblems(page);
    const { inspect } = await openInViewer(page, `test-samples/scientific/${file}`);
    const canvas = page.locator('body > canvas:not(.measure-overlay)').first();
    await expect(page.locator('.decay-panel')).toHaveCount(0);
    await canvas.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show Decay Curve' }).click();
    const panel = page.locator('.decay-panel');
    await expect(panel).toContainText('Whole image');

    const pixel = { x: 3, y: 2 };
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + (pixel.x + 0.5) / inspect.width * box.width, box.y + (pixel.y + 0.5) / inspect.height * box.height);
    await expect(panel).toContainText(`Pixel ${pixel.x}, ${pixel.y}`);
    await panel.getByRole('button', { name: 'Copy' }).click();
    await expect(panel).toContainText('Copied as CSV');
    const rows = (await page.evaluate(() => navigator.clipboard.readText())).split('\n').slice(1).map(line => line.split(',').map(Number));

    // The photons of a curve are the image's intensities.
    const region = async (args: object) => (await automation(page, 'region', args as Record<string, unknown>)).rows[0];
    const whole = { x: 0, y: 0, width: inspect.width, height: inspect.height };
    const sum = (column: number) => rows.reduce((total, row) => total + row[column], 0);
    expect(sum(2)).toBeCloseTo((await region(whole)).mean * inspect.width * inspect.height, 3);

    // A click shows that time bin, whose image agrees with the curve.
    const plot = panel.locator('svg');
    const at = (await plot.boundingBox())!;
    await plot.click({ position: { x: at.width * (3.5 / rows.length), y: 40 } });
    await expect(page.locator('.dataset-overlay [data-axis="T"] input')).toHaveValue('3');
    await expect.poll(async () => (await region(whole).catch(() => null))?.mean).toBeCloseTo(rows[3][2] / (inspect.width * inspect.height), 4);
    await expect.poll(async () => (await region({ ...pixel, width: 1, height: 1 }).catch(() => null))?.mean).toBe(rows[3][1]);
    await expect(panel.locator('.decay-shown')).toHaveCount(1);

    // A selected ROI takes the place of the whole image.
    await page.evaluate(() => window.postMessage({ type: 'toggleMeasure' }, '*'));
    await page.locator('.measure-tool', { hasText: /^Rect/ }).click();
    await page.mouse.move(box.x + box.width * 0.02, box.y + box.height * 0.02);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 4 });
    await page.mouse.up();
    await expect(panel).toContainText('ROI 1');
    await expect(panel).not.toContainText('Whole image');
    await panel.getByRole('button', { name: 'Close decay curve' }).click();
    await expect(panel).toBeHidden();
    expect(problems).toEqual([]);
  });
}
