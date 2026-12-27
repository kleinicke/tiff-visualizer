import { expect, test } from '@playwright/test';

import { cziFile } from './czi-file';
import { automation, captureViewerMessages, collectProblems } from './viewer-automation';

/** Three sections of a slide, shown one by one or at their places on it. */
test('the scenes of a slide show together at their positions', async ({ page }) => {
  await captureViewerMessages(page);
  const problems = collectProblems(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const buffer = cziFile([
    { x: 1000, y: 500, width: 20, height: 10, at: { S: 0 }, fill: 50 },
    { x: 1030, y: 505, width: 20, height: 10, at: { S: 1 }, fill: 100 },
    { x: 1000, y: 520, width: 10, height: 10, at: { S: 2 }, fill: 200 },
  ]);
  await page.locator('#web-file-input').setInputFiles({ name: 'slide.czi', mimeType: '', buffer });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const size = async () => { const { width, height } = await automation(page, 'inspect'); return [width, height]; };
  expect(await size(), 'a slide opens on its first scene').toEqual([20, 10]);

  const image = page.locator('body > canvas:not(.measure-overlay)').first();
  const entry = page.getByRole('menuitem', { name: 'Show All Scenes Together' });
  await image.click({ button: 'right' });
  await entry.click();
  await expect.poll(size).toEqual([50, 30]);
  const mean = async (x: number, y: number) => (await automation(page, 'region', { x, y, width: 5, height: 5 })).rows.at(-1).mean;
  expect(await mean(2, 2)).toBe(50);
  expect(await mean(40, 7)).toBe(100);
  expect(await mean(2, 22)).toBe(200);
  expect(await mean(22, 0), 'the glass between them').toBe(0);

  const scenes = page.locator('.dataset-overlay [data-nav-key="all-scenes"] select');
  await expect(scenes.locator('option')).toHaveText(['All scenes', 'Scene 1', 'Scene 2', 'Scene 3']);
  await image.click({ button: 'right' });
  await expect(entry).toHaveCount(0);
  await page.keyboard.press('Escape');
  await scenes.selectOption({ label: 'Scene 3' });
  await expect.poll(size).toEqual([10, 10]);
  await expect(page.locator('.dataset-overlay [data-axis="Scene"] input[type=range]')).toHaveValue('2');
  expect(problems).toEqual([]);
});
