import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * First-use friction: what the page says when a file cannot be shown, and
 * whether its menus, forms and light theme behave as a newcomer expects.
 */
const SCALAR = path.resolve('test-samples/codec_ref_u16.tif');
const canvas = (page: Page) => page.locator('body > canvas:not(.measure-overlay)');

async function open(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles(file);
}

test('a file that is not an image is reported by its extension', async ({ page }) => {
  await open(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello world\n') });
  await expect(page.locator('body')).toHaveClass(/(^|\s)error(\s|$)/);
  await expect(page.locator('.image-load-error')).toContainText('".txt" files are not an image format this viewer can open');
});

test('an empty file is named instead of opening a tab', async ({ page }) => {
  await open(page, { name: 'capture.tif', mimeType: 'image/tiff', buffer: Buffer.alloc(0) });
  await expect(page.locator('.web-toast-region')).toContainText('capture.tif is empty (0 bytes)');
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.locator('#web-empty-state')).toBeVisible();
});

test('empty files in a selection are skipped and the rest open', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-file-input').setInputFiles([
    { name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) },
    { name: 'scalar.tif', mimeType: 'image/tiff', buffer: fs.readFileSync(SCALAR) },
  ]);
  await expect(page.locator('.web-toast-region')).toContainText('empty.png is empty (0 bytes)');
  await expect(page.getByRole('tab')).toHaveCount(1);
  await expect(canvas(page)).toBeVisible();
});

test('a .tif that is not a TIFF says so without decoder internals', async ({ page }) => {
  await open(page, { name: 'renamed.tif', mimeType: 'image/tiff', buffer: Buffer.from('hello\n') });
  await expect(page.locator('.image-load-error')).toContainText('This is not a TIFF file, or its header is damaged');
  await expect(page.locator('.image-load-error')).not.toContainText('geotiff.js');
});

test('a streamed TIFF the browser cannot fetch explains the next step', async ({ page }) => {
  // The probe and the stream both fail the way a cross-origin refusal does.
  await page.route('https://images.example/**', route => route.abort('failed'));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('#web-url-input').fill('https://images.example/blocked.tif');
  await page.locator('.web-url-submit').click();
  await expect(page.locator('.image-load-error')).toContainText('opening the local copy always works', { timeout: 20_000 });
});

test('Escape closes the More menu and returns focus to its button', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#web-more-menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.locator('#web-more-menu button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#web-more-menu')).toBeHidden();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toBeFocused();
});

test('the invisible file inputs are not keyboard tab stops', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  for (const id of ['#web-file-input', '#web-import-input']) {
    await expect(page.locator(id)).toHaveAttribute('tabindex', '-1');
  }
  // Tabbing through the whole page never lands on one of them.
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.classList.contains('web-file-input'))).toBe(false);
  }
});

test('typing a display range selects Manual and applies it', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const status = page.locator('#web-status-normalization');
  await expect(status).toContainText('Auto-Norm');
  await status.click();
  await expect(page.locator('input[name="mode"][value="auto"]')).toBeChecked();
  await page.locator('input[name="minimum"]').fill('100');
  await expect(page.locator('input[name="mode"][value="manual"]')).toBeChecked();
  await page.locator('input[name="maximum"]').fill('5000');
  await page.locator('.web-control-submit').click();
  await expect(page.locator('#web-control-popover')).toBeHidden();
  await expect(status).toContainText('100');
  await expect(status).toContainText('5000');
  await expect(status).not.toContainText('Auto-Norm');
});

test('a mistyped colormap name is refused and a valid one is applied', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const answers = ['virdis', ' Viridis '];
  const prompts: string[] = [];
  page.on('dialog', dialog => { prompts.push(dialog.message()); void dialog.accept(answers.shift()); });
  const applyItem = async () => {
    await canvas(page).click({ button: 'right' });
    return page.getByRole('menuitem', { name: /^Apply Colormap…/ });
  };
  await (await applyItem()).click();
  await expect(page.locator('.web-toast-region')).toContainText('"virdis" is not a colormap');
  expect(prompts[0]).toContain('hot');
  expect(prompts[0]).toContain('none');
  await expect(await applyItem()).toHaveText('Apply Colormap…');
  await page.keyboard.press('Escape');
  await (await applyItem()).click();
  await expect(await applyItem()).toHaveText('Apply Colormap… (viridis)');
});

/** WCAG contrast of an element's text against the first opaque background behind it. */
async function contrast(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate(element => {
    const parse = (value: string) => {
      const parts = (value.match(/[\d.]+/g) || []).map(Number);
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const luminance = (c: { r: number; g: number; b: number }) => {
      const channel = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
    };
    let background = { r: 255, g: 255, b: 255, a: 1 };
    for (let node: Element | null = element; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color.a >= 0.99) { background = color; break; }
    }
    const a = luminance(parse(getComputedStyle(element).color));
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

test('the light theme keeps panel text readable', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('scientific-image-visualizer.theme', 'light'));
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect(page.locator('html')).toHaveClass(/web-light/);
  expect(await contrast(page, '.web-actions button:first-child'), 'Open files button').toBeGreaterThan(4.5);
  await canvas(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Toggle Histogram', exact: true }).click();
  await expect(page.locator('.histogram-overlay')).toBeVisible();
  await canvas(page).click({ button: 'right', position: { x: 5, y: 5 } });
  await page.getByRole('menuitem', { name: 'Measure…', exact: true }).click();
  await expect(page.locator('.measure-panel')).toBeVisible();
  for (const selector of ['.measure-title', '.measure-tab.active', '.measure-tab:not(.active)', '.measure-tool:not(.active)',
    '.histogram-labels span', '.histogram-close']) {
    expect(await contrast(page, selector), selector).toBeGreaterThan(4.5);
  }
});

test('status controls explain themselves and panel controls have names', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect(page.locator('#web-status-normalization')).toHaveAttribute('title', /^Auto-normalize.*Click to change normalization settings\.$/);
  await expect(page.locator('#web-status-zoom')).toHaveAttribute('title', 'Click to choose a zoom level');
  await canvas(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Measure…', exact: true }).click();
  const panel = page.locator('.measure-panel');
  await expect(panel.getByRole('tab', { name: 'Tools', exact: true })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('tab', { name: 'ROIs', exact: true }).click();
  await expect(panel.getByRole('tab', { name: 'ROIs', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('tab', { name: 'Tools', exact: true })).toHaveAttribute('aria-selected', 'false');
  await expect(panel.getByRole('button', { name: 'Mask', exact: true })).toHaveAttribute('aria-pressed', /true|false/);
  await panel.getByRole('button', { name: 'Close the measure panel', exact: true }).click();
  await expect(panel).toBeHidden();
});

test('the scale bar and wheel zoom can be switched without a command palette', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await open(page, path.resolve('test-samples/house.tif'));
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const zoom = page.locator('#web-status-zoom');
  const box = (await canvas(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await expect(zoom).toHaveText('Whole Image');
  // The menu scrolls on a short window, so its last entries stay reachable.
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Toggle scroll to zoom', exact: true });
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await expect(page.locator('.web-toast-region')).toContainText('Scroll to zoom on');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await expect(zoom).not.toHaveText('Whole Image');

  // house.tif carries a resolution, so its scale bar is drawn on the overlay;
  // the menu entry hides it and brings it back.
  const overlayPixels = () => page.locator('canvas.measure-overlay').evaluate((overlay: HTMLCanvasElement) => {
    // With nothing to draw the overlay is taken out of the page rather than cleared.
    if (getComputedStyle(overlay).display === 'none') return 0;
    const data = overlay.getContext('2d')!.getImageData(0, 0, overlay.width, overlay.height).data;
    let drawn = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) drawn++;
    return drawn;
  });
  const toggleScaleBar = async () => {
    // The zoomed image extends past the window, so click a point rather than the element.
    await page.mouse.click(450, 200, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Toggle Scale Bar', exact: true }).click();
  };
  await expect.poll(overlayPixels).toBeGreaterThan(0);
  await toggleScaleBar();
  await expect.poll(overlayPixels).toBe(0);
  await toggleScaleBar();
  await expect.poll(overlayPixels).toBeGreaterThan(0);
});

test('the legal links do not print across an open panel', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await canvas(page).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Toggle Histogram', exact: true }).click();
  const histogram = page.locator('.histogram-overlay');
  await expect(histogram).toBeVisible();
  // Wherever a link overlaps the histogram, the histogram is what is on top.
  const covered = await page.evaluate(() => {
    const panel = document.querySelector('.histogram-overlay')!;
    const bounds = panel.getBoundingClientRect();
    return Array.from(document.querySelectorAll('.web-legal-nav a')).map(link => {
      const box = link.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const overlaps = x > bounds.left && x < bounds.right && y > bounds.top && y < bounds.bottom;
      return { overlaps, onTop: overlaps ? panel.contains(document.elementFromPoint(x, y)) : true };
    });
  });
  expect(covered.some(link => link.overlaps), 'the fixture overlaps at this window size').toBe(true);
  expect(covered.every(link => link.onTop)).toBe(true);
});
