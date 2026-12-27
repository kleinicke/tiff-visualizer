import { expect, test } from '@playwright/test';

import { captureViewerMessages, collectProblems } from './viewer-automation';

test('regions and binary layers stored in an ND2 are drawn on request and become ROIs', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles('test-samples/scientific/synthetic-regions.nd2');
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await page.evaluate(() => window.postMessage({ type: 'toggleMeasure' }, '*'));
  await page.getByRole('tab', { name: 'ROIs' }).click();
  const layer = page.locator('.measure-stored-layer');
  await expect(layer).toHaveCount(2);
  await expect(layer.first()).toContainText('2 objects');

  // Green pixels of the layer on the overlay: none before it is asked for.
  const tinted = () => page.evaluate(() => {
    let count = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      const { width, height } = canvas;
      if (!/overlay/.test(canvas.className) || !width || !height) { continue; }
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
      for (let i = 0; i < data.length; i += 4) { if (data[i + 3] > 80 && data[i + 1] > 200 && data[i] < 160 && data[i + 2] < 60) { count++; } }
    }
    return count;
  });
  expect(await tinted()).toBe(0);
  await layer.first().getByRole('checkbox').check();
  await expect.poll(tinted).toBeGreaterThan(50);
  const both = await tinted();
  // The third frame has only one of the two objects.
  await page.locator('[data-axis="T"] input[type=range]').fill('1');
  await expect(layer.first()).toContainText('1 object');
  await expect.poll(tinted).toBeLessThan(both);
  await expect.poll(tinted).toBeGreaterThan(50);

  await page.getByRole('button', { name: 'Add 3 regions' }).click();
  await expect(page.locator('.measure-roi-list .measure-roi-row')).toHaveCount(3);
  await layer.first().getByRole('button', { name: 'Add as ROIs' }).click();
  await expect(page.locator('.measure-roi-list .measure-roi-row')).toHaveCount(4);
  await expect(page.locator('.measure-roi-list input').last()).toHaveValue('Nuclei 1');
  expect(problems).toEqual([]);
});
