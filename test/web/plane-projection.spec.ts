import { expect, test } from '@playwright/test';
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

test('a NumPy stack projects too', async ({ page }) => {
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
  expect((await automation(page, 'region', { x: 0, y: 0, width: 50, height: 40 })).rows[0].mean).toBe(300);
});
