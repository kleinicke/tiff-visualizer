import { expect, test } from '@playwright/test';

import { cziFile } from './czi-file';
import { captureViewerMessages, collectProblems } from './viewer-automation';

test('the range set in ZEN can be picked and stays while stepping through slices', async ({ page }) => {
  const problems = collectProblems(page);
  await captureViewerMessages(page);
  const slice = (Z: number, dark: number, bright: number) => [
    { x: 0, y: 0, width: 20, height: 20, at: { Z }, fill: dark }, { x: 20, y: 0, width: 20, height: 20, at: { Z }, fill: bright }];
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles({ name: 'stack.czi', mimeType: '', buffer: cziFile(
    [...slice(0, 0, 200), ...slice(1, 0, 60)],
    { metadata: '<ImageDocument><Metadata><DisplaySetting><Channels><Channel><Low>0.2</Low><High>0.6</High></Channel></Channels></DisplaySetting></Metadata></ImageDocument>' }) });
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const bar = page.getByLabel('Image status and display controls');
  await expect(bar).toContainText('[0, 200]');
  await bar.locator('button', { hasText: '[0, 200]' }).click();
  await page.locator('select[name=autoRange]').selectOption('Saved in ZEN');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(bar).toContainText('[51, 153]');
  await page.locator('[data-axis="Z"] input[type=range]').fill('1');
  await expect(page.locator('[data-axis="Z"]')).toContainText('2');
  await expect(bar).toContainText('[51, 153]');
  expect(problems).toEqual([]);
});
