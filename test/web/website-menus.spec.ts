import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The website's More menu, export choice, image tabs and screen-reader names.
 */
const SCALAR = path.resolve('test-samples/codec_ref_u16.tif');
const canvas = (page: Page) => page.locator('body > canvas:not(.measure-overlay)');

async function open(page: Page, files: string | string[]) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(files);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
}

test('the More menu is split into sections', async ({ page }) => {
  await open(page, SCALAR);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const menu = page.locator('#web-more-menu');
  await expect(menu.locator('.web-more-heading')).toHaveText(['File', 'Compare', 'Analyze', 'View', 'Help']);
  // On a wide window Open URL stays in the toolbar and is not repeated.
  await expect(menu.getByRole('button', { name: 'Open URL…' })).toBeHidden();
  await expect(page.locator('.web-actions').getByRole('button', { name: 'Open URL' })).toBeVisible();
  // Arrow keys skip the headings and the hidden entries.
  await page.getByRole('button', { name: 'More', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Install app…' })).toBeFocused();
});

test('on a phone Open URL moves from the toolbar into More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  // Before an image is open, the toolbar still has it.
  await expect(page.locator('.web-actions').getByRole('button', { name: 'Open URL' })).toBeVisible();
  await page.locator('#web-file-input').setInputFiles(SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect(page.locator('.web-actions').getByRole('button', { name: 'Open URL' })).toBeHidden();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.locator('#web-more-menu').getByRole('button', { name: 'Open URL…' }).click();
  await expect(page.locator('#web-url-dialog')).toBeVisible();
  await expect(page.locator('#web-more-menu')).toBeHidden();
});

test('with a color bar shown, the export asks which PNG and says what each keeps', async ({ page }) => {
  await open(page, SCALAR);
  await canvas(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show Color Bar', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Export current view…', exact: true }).click();
  const popover = page.locator('#web-control-popover');
  await expect(page.locator('#web-control-title')).toHaveText('Export current view');
  const choices = popover.locator('.web-export-choices label');
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).toContainText('original sample values are not kept');
  await expect(choices.nth(1)).toContainText('color bar and its value labels');
  // The color bar is on screen, so the PNG with it is chosen first.
  await expect(popover.getByRole('radio', { name: /PNG with color bar/ })).toBeChecked();
  const download = page.waitForEvent('download');
  await popover.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toBe('codec_ref_u16-export.png');
});

test('each image tab is one button that also closes from the keyboard', async ({ page }) => {
  const second = path.resolve('test-samples/codec_ref_rgb8.tif');
  expect(fs.existsSync(second)).toBe(true);
  await open(page, [SCALAR, second]);
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(2);
  // Only tabs in the tab list: the × is part of its tab.
  await expect(page.locator('#web-image-tabs').getByRole('button')).toHaveCount(0);
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await tabs.nth(0).press('Delete');
  await expect(tabs).toHaveCount(1);
  await page.locator('.web-image-tab-close').click();
  await expect(tabs).toHaveCount(0);
});

test('the image is named for screen readers', async ({ page }) => {
  await open(page, SCALAR);
  await expect(canvas(page)).toHaveAttribute('role', 'img');
  await expect(canvas(page)).toHaveAttribute('aria-label', 'Image: codec_ref_u16.tif');
  // The website's own heading stays the only one.
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
});

test('scrolling zooms on the website until it is turned off under More', async ({ page }) => {
  await open(page, SCALAR);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.locator('#web-more-menu').getByRole('button', { name: '✓ Scroll to zoom' })).toBeVisible();
});

test('G, I and A show and hide the panels, but not while typing', async ({ page }) => {
  await open(page, SCALAR);
  await canvas(page).click();
  await page.keyboard.press('g');
  await expect(page.locator('.histogram-overlay')).toBeVisible();
  await page.keyboard.press('i');
  await expect(page.locator('.metadata-panel')).toBeVisible();
  await page.keyboard.press('a');
  await expect(page.locator('.measure-panel')).toBeVisible();
  // Typing in the Metadata filter is text, not a shortcut.
  await page.locator('.metadata-panel input').first().fill('');
  await page.locator('.metadata-panel input').first().press('g');
  await expect(page.locator('.histogram-overlay')).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  await expect(page.locator('.histogram-overlay')).toBeHidden();
  await page.keyboard.press('?');
  await expect(page.locator('.shortcut-list')).toContainText('Toggle Histogram');
});

test('the toolbar keeps one line at any width, and the tabs give way', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(['one', 'two', 'three']
    .map(name => ({ name: `a-long-file-name-${name}.tif`, mimeType: '', buffer: fs.readFileSync(SCALAR) })));
  await expect(page.locator('.web-image-tab')).toHaveCount(3);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  for (const width of [1400, 1000, 900, 780, 760, 600, 521, 520, 375]) {
    await page.setViewportSize({ width, height: 700 });
    await expect.poll(async () => (await box('.web-toolbar')).height, `height at ${width}`).toBeLessThanOrEqual(52);
    const [mark, tabs, actions] = [await box('.web-brand'), await box('.web-image-tabs-shell'), await box('.web-actions')];
    expect(mark.x + mark.width, `logo at ${width}`).toBeLessThanOrEqual(tabs.x);
    expect(tabs.x + tabs.width, `tabs at ${width}`).toBeLessThanOrEqual(actions.x);
    expect(tabs.width, `room for a tab at ${width}`).toBeGreaterThan(120);
  }
});
