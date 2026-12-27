import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dicomSlice } from './dicom-slice';

test('opens a picked folder as one DICOM dataset with series and position-ordered slices', async ({ page }) => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dicom-folder-')), 'CT_scan');
  fs.mkdirSync(folder);
  // Extensionless files in shuffled name order: slices must sort by position.
  fs.writeFileSync(path.join(folder, 'IM0000'), dicomSlice(10, 300, 3));
  fs.writeFileSync(path.join(folder, 'IM0001'), dicomSlice(0, 100, 1));
  fs.writeFileSync(path.join(folder, 'IM0002'), dicomSlice(5, 200, 2));
  fs.writeFileSync(path.join(folder, 'scout.dcm'), dicomSlice(0, 999, 1, '1.2.3.5', 1));
  fs.writeFileSync(path.join(folder, 'README.txt'), 'not an image');

  await page.goto('/');
  await page.locator('[data-web-action="more"]').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-web-command="tiffVisualizer.openDicomFolder"]').click();
  await (await chooser).setFiles(folder);

  await expect(page.locator('.web-image-tab-select')).toHaveCount(1);
  await expect(page.locator('.web-image-tab-select')).toContainText('CT_scan/');
  const series = page.locator('.dataset-overlay select');
  await expect(series).toBeVisible();
  await expect(series.locator('option')).toHaveText(['Series 1 · CT', 'Series 2 · CT']);
  // The scout comes first by number, the scan has more slices.
  await expect(series.locator('option:checked')).toHaveText('Series 2 · CT');

  const valueAt = async () => {
    await expect(page.locator('body')).toHaveClass(/ready/);
    await page.mouse.move(500, 380);
    return (await page.locator('#web-status-size').textContent())?.trim().split(/\s+/).pop();
  };
  await expect.poll(valueAt).toBe('100');
  const slice = page.locator('.dataset-overlay input[type=range]');
  await expect(slice).toHaveAttribute('max', '2');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ArrowRight');
  await expect.poll(valueAt).toBe('200');
  await page.keyboard.press('ArrowRight');
  await expect.poll(valueAt).toBe('300');
});
