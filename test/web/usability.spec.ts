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
  await expect(page.locator('#web-more-menu button:visible').first()).toBeFocused();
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

test('colormaps are chosen from a list, and none removes the colormap', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const prompts: string[] = [];
  page.on('dialog', dialog => { prompts.push(dialog.message()); void dialog.dismiss(); });
  const applyItem = async () => {
    await canvas(page).click({ button: 'right' });
    return page.getByRole('menuitem', { name: /^Apply Colormap…/ });
  };
  await (await applyItem()).click();
  const list = page.getByRole('combobox', { name: 'Colormap', exact: true });
  await expect(list.locator('option')).toContainText(['Viridis', 'Hot', 'Labels', 'None (remove the colormap)']);
  await expect(list).toHaveValue('viridis');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(await applyItem()).toHaveText('Apply Colormap… (viridis)');
  await page.keyboard.press('Escape');
  await (await applyItem()).click();
  await page.getByRole('combobox', { name: 'Colormap', exact: true }).selectOption('none');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(await applyItem()).toHaveText('Apply Colormap…');
  await page.keyboard.press('Escape');

  // Decoding a colour-mapped image back to values asks everything in one form.
  await page.evaluate(() => (window as any).acquireVsCodeApi().postMessage({ type: 'executeCommand', command: 'tiffVisualizer.convertColormapToFloat' }));
  await expect(page.locator('#web-control-title')).toHaveText('Decode colormap to values');
  await page.getByLabel('Value at the start of the colormap').fill('5');
  await page.getByLabel('Value at the end of the colormap').fill('2');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.web-toast-region')).toContainText('must be greater');
  expect(prompts, 'no browser prompt is used').toEqual([]);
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
  await page.getByRole('menuitem', { name: 'Show Histogram', exact: true }).click();
  await expect(page.locator('.histogram-overlay')).toBeVisible();
  await canvas(page).click({ button: 'right', position: { x: 5, y: 5 } });
  await page.getByRole('menuitem', { name: 'Show Measure Panel', exact: true }).click();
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
  await page.getByRole('menuitem', { name: 'Show Measure Panel', exact: true }).click();
  const panel = page.locator('.measure-panel');
  await expect(panel.getByRole('tab', { name: 'Tools', exact: true })).toHaveAttribute('aria-selected', 'true');
  await panel.getByRole('tab', { name: 'ROIs', exact: true }).click();
  await expect(panel.getByRole('tab', { name: 'ROIs', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('tab', { name: 'Tools', exact: true })).toHaveAttribute('aria-selected', 'false');
  await expect(panel.getByRole('button', { name: 'Mask', exact: true })).toHaveAttribute('aria-pressed', /true|false/);
  await panel.getByRole('button', { name: 'Close the measure panel', exact: true }).click();
  await expect(panel).toBeHidden();
});

test('zoom remains clickable while the image scrolls horizontally', async ({ page }) => {
  await open(page, path.resolve('test-samples/house.tif'));
  const zoom = page.locator('#web-status-zoom');
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 5 }, '*'));
  await expect(zoom).toHaveText('500%');
  // A freshly scrolled page can put the horizontal scrollbar over these buttons.
  await page.evaluate(() => window.scrollTo(200, 200));
  expect(await page.evaluate(() => window.scrollX)).toBeGreaterThan(0);
  await zoom.click();
  const menu = page.locator('#web-control-popover');
  await expect(menu.getByRole('combobox')).toBeVisible();
  await menu.getByRole('combobox').selectOption('10');
  await menu.locator('button[type="submit"]').click();
  await expect(zoom).toHaveText('1000%');
  await zoom.click();
  await expect(menu.getByRole('combobox')).toBeVisible();
});

test('the scale bar and wheel zoom can be switched without a command palette', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await open(page, path.resolve('test-samples/house.tif'));
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const zoom = page.locator('#web-status-zoom');
  const box = (await canvas(page).boundingBox())!;
  // Scrolling zooms on the website until it is turned off under More. The
  // menu scrolls on a short window, so its last entries stay reachable.
  const toggleWheelZoom = async (name: string) => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const toggle = page.getByRole('button', { name, exact: true });
    await toggle.scrollIntoViewIfNeeded();
    await toggle.click();
  };
  await toggleWheelZoom('✓ Scroll to zoom');
  await expect(page.locator('.web-toast-region')).toContainText('Scroll to zoom off');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  await expect(zoom).toHaveText('Whole Image');
  await toggleWheelZoom('Scroll to zoom');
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
  const scaleBar = async (entry: string) => {
    // The zoomed image extends past the window, so click a point rather than the element.
    await page.mouse.click(450, 200, { button: 'right' });
    await page.getByRole('menuitem', { name: entry, exact: true }).click();
  };
  await expect.poll(overlayPixels).toBeGreaterThan(0);
  await scaleBar('Hide Scale Bar');
  await expect.poll(overlayPixels).toBe(0);
  await scaleBar('Show Scale Bar');
  await expect.poll(overlayPixels).toBeGreaterThan(0);
});

for (const [name, width, height] of [['wide', 1280, 720], ['tablet', 700, 600], ['phone', 390, 844]] as const) {
  test(`Impressum and Datenschutz stay in reach in a ${name} window`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const legal = page.locator('.web-legal-nav a');
    // A click in the middle of each link reaches that link, whatever is open.
    const uncovered = () => legal.evaluateAll(links => links.map(link => {
      const box = link.getBoundingClientRect();
      return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === link;
    }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(legal).toHaveText(['Impressum', 'Datenschutz']);
    expect(await uncovered()).toEqual([true, true]);

    await page.locator('#web-file-input').setInputFiles(SCALAR);
    await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
    expect(await uncovered()).toEqual([true, true]);
    const bar = (await page.locator('.web-bottom-bar').boundingBox())!;
    const image = (await canvas(page).boundingBox())!;
    expect(image.y + image.height, 'the bar does not cover the fitted image').toBeLessThanOrEqual(bar.y);
    expect((await page.locator('#web-status-bar').boundingBox())!.width > width - 200, 'the controls keep their room').toBe(true);

    await canvas(page).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show Histogram', exact: true }).click();
    await expect(page.locator('.histogram-overlay')).toBeVisible();
    const histogram = (await page.locator('.histogram-overlay').boundingBox())!;
    expect(histogram.y + histogram.height).toBeLessThanOrEqual(bar.y);
    expect(await uncovered()).toEqual([true, true]);

    // Help and About moved into the menu, whose last entry clears the bar.
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const menu = page.locator('#web-more-menu');
    await expect(menu.getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/guide.html');
    await expect(menu.getByRole('link', { name: 'About' })).toHaveAttribute('href', 'https://f-kleinicke.de/');
    const box = (await menu.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    expect(await uncovered()).toEqual([true, true]);
  });
}

test('the link field says what is wrong with what was typed', async ({ page }) => {
  await page.route('https://pages.example/**', route => route.fulfill({
    status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Gallery</title>',
    headers: { 'access-control-allow-origin': '*' },
  }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const toasts = page.locator('.web-toast-region');
  const submit = async (text: string) => {
    await page.locator('#web-url-input').fill(text);
    await page.locator('.web-url-submit').click();
  };
  await submit('');
  await expect(toasts).toContainText('Enter a link to an image first');
  await submit('not a url');
  await expect(toasts).toContainText('A link cannot contain spaces');
  await submit('file:///tmp/scene.tif');
  await expect(toasts).toContainText('Use “Open files” or drop the file here instead');
  await submit('scene');
  await expect(toasts).toContainText('“scene” does not look like a link');
  // None of these started a request or opened a tab.
  await expect(toasts).not.toContainText('Downloading');
  await submit('https://pages.example/gallery/view?id=7');
  await expect(toasts).toContainText('is a web page, not an image file', { timeout: 15_000 });
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.locator('#web-empty-state')).toBeVisible();
});

test('the error view offers the next steps and retires image-only controls', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, { name: 'renamed.tif', mimeType: 'image/tiff', buffer: Buffer.from('hello\n') });
  const error = page.locator('.image-load-error');
  await expect(error).toContainText('This is not a TIFF file');
  await expect(error.getByRole('link', { name: 'Supported formats' })).toHaveAttribute('href', /docs\/formats\.md$/);
  await expect(error.locator('p')).toHaveCSS('user-select', 'text');
  for (const id of ['#web-status-options', '#web-status-layers']) {
    await expect(page.locator(id)).toBeDisabled();
    await expect(page.locator(id)).toHaveAttribute('title', 'Not available: this image could not be opened');
  }
  await error.getByRole('button', { name: 'Copy message' }).click();
  await expect(page.locator('.web-toast-region')).toContainText('Error message copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^renamed\.tif: This is not a TIFF file/);

  // "Open another file" is the page's ordinary picker; a good file clears the error state.
  const chooser = page.waitForEvent('filechooser');
  await error.getByRole('button', { name: 'Open another file' }).click();
  await (await chooser).setFiles(SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await expect(error).toBeHidden();
  await expect(page.locator('#web-status-options')).toBeEnabled();
  await expect(page.locator('#web-status-options')).toHaveAttribute('title', 'Show all image actions');
});

test('an export is named after the image it came from', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'Export current view…', exact: true }).click();
  await page.locator('#web-control-popover').getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toBe('codec_ref_u16-export.png');
});

test('the image menu names what its entries do on the website', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  await canvas(page).click({ button: 'right' });
  // The website has no Layers window: the entry asks for the images to stack.
  await expect(page.getByRole('menuitem', { name: 'Add Images as Layers…', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Open Layers View', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Copy Image Information', exact: true }).click();
  await expect(page.locator('.web-toast-region')).toContainText('Image information copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('File: codec_ref_u16.tif');
  expect(copied).toMatch(/Size: \d+ × \d+/);
});

test('the zoom popover steps in and out without leaving the keyboard', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const zoom = page.locator('#web-status-zoom');
  await expect(zoom).toHaveText('Whole Image');
  await zoom.click();
  const popover = page.locator('#web-control-popover');
  await popover.getByRole('button', { name: '+ Zoom in' }).click();
  await expect(zoom).not.toHaveText('Whole Image');
  const zoomedIn = await zoom.textContent();
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: '− Zoom out' }).click();
  await expect(zoom).not.toHaveText(zoomedIn!);
  // "Whole image" in the list is the reset.
  await popover.locator('select[name="scale"]').selectOption('fit');
  await popover.locator('.web-control-submit').click();
  await expect(zoom).toHaveText('Whole Image');
});

test('keyboard focus is ringed on the toolbar and the status bar', async ({ page }) => {
  await open(page, SCALAR);
  await expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
  const ring = (selector: string) => page.locator(selector).evaluate(element => {
    const style = getComputedStyle(element);
    return `${style.outlineStyle} ${style.outlineWidth}`;
  });
  // Arriving by keyboard draws the 2px ring; a pointer click does not.
  await page.keyboard.press('Tab');
  for (const selector of ['.web-actions button:first-child', '.web-more-button', '#web-status-zoom', '#web-status-normalization']) {
    await page.locator(selector).focus();
    expect(await ring(selector), selector).toBe('solid 2px');
  }
  await page.locator('.web-more-button').click();
  expect(await ring('.web-more-button')).not.toBe('solid 2px');
});

const RGB = path.resolve('test-samples/codec_ref_rgb8.tif');
const ready = (page: Page) => expect(page.locator('body')).toHaveClass(/(^|\s)ready(\s|$)/, { timeout: 30_000 });
const imageMenu = async (page: Page, entry: string) => {
  // Options opens the image menu wherever the panels happen to sit.
  await page.locator('#web-status-options').click();
  await page.getByRole('menuitem', { name: entry, exact: true }).click();
};

test('panels are named regions and their unlabeled controls have names', async ({ page }) => {
  await open(page, RGB);
  await ready(page);
  // The brand link is named by the text it shows, and that text is the page heading.
  await expect(page.locator('.web-brand')).not.toHaveAttribute('aria-label');
  await expect(page.getByRole('heading', { level: 1, name: 'Scientific Image Visualizer' })).toBeVisible();
  await imageMenu(page, 'Show Histogram');
  await expect(page.getByRole('region', { name: 'Histogram', exact: true })).toBeVisible();
  await imageMenu(page, 'Show Metadata Panel');
  await expect(page.getByRole('region', { name: 'Metadata', exact: true })).toBeVisible();
  await imageMenu(page, 'Show Channels Panel');
  const channels = page.getByRole('region', { name: 'Channels', exact: true });
  await expect(channels).toBeVisible();
  await expect(channels.getByRole('checkbox', { name: 'Include Red in the composite', exact: true })).toBeVisible();
  await expect(channels.locator('input[type="color"][aria-label="Red tint"]')).toBeVisible();
  await imageMenu(page, 'Show Measure Panel');
  await expect(page.getByRole('region', { name: 'Measure', exact: true })).toBeVisible();
  await imageMenu(page, 'Hide Channels Panel');
  await expect(channels).toBeHidden();
  await imageMenu(page, 'Show Channels Panel');
  await expect(channels).toBeVisible();
});

test('layer rows name their controls and keep their small print readable', async ({ page }) => {
  await open(page, RGB);
  await ready(page);
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#web-status-layers').click();
  await (await chooser).setFiles(path.resolve('test-samples/codec_ref_rgb16.tif'));
  const layers = page.getByRole('region', { name: 'Layers', exact: true });
  await expect(layers).toBeVisible({ timeout: 30_000 });
  await expect(layers.locator('.layer-row')).toHaveCount(2, { timeout: 30_000 });
  for (const selector of ['.layer-visible', '.layer-blend', '.layer-opacity']) {
    for (const control of await layers.locator(`.layer-row ${selector}`).all()) {
      await expect(control, selector).toHaveAttribute('aria-label', /\S/);
    }
  }
  // The text is dimmed by opacity, which the colour-only helper cannot see.
  const dimmed = (selector: string) => layers.locator(selector).first().evaluate(element => Number(getComputedStyle(element).opacity));
  expect(await dimmed('.layer-dimensions')).toBeGreaterThanOrEqual(0.8);
  expect(await dimmed('.layer-base-tag')).toBeGreaterThanOrEqual(0.8);
});

test('the light theme keeps the per-channel histogram statistics readable', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('scientific-image-visualizer.theme', 'light'));
  await open(page, RGB);
  await ready(page);
  await imageMenu(page, 'Show Histogram');
  const items = page.locator('.histogram-stat-line:not(.histogram-stat-nan) .histogram-stat-item');
  await expect(items).toHaveCount(3);
  for (let index = 1; index <= 3; index++) {
    const selector = `.histogram-stat-line:not(.histogram-stat-nan) .histogram-stat-item:nth-child(${index})`;
    expect(await contrast(page, selector), selector).toBeGreaterThan(4.5);
  }
});

test('a keyboard user keeps their place when menus, popovers and panels close', async ({ page }) => {
  await open(page, SCALAR);
  await ready(page);
  const options = page.locator('#web-status-options');

  // Options → Show Histogram, with the keyboard only.
  await options.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  for (let step = 0; step < 30 && !(await page.getByRole('menuitem', { name: 'Show Histogram', exact: true }).evaluate(item => item === document.activeElement)); step++) {
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  const histogram = page.locator('.histogram-overlay');
  await expect(histogram).toBeVisible();
  await expect(options).toBeFocused();

  // Tab reaches the panel from there, and closing it hands focus back.
  let before = '';
  for (let step = 0; step < 20; step++) {
    before = await page.evaluate(() => document.activeElement?.id || '');
    await page.keyboard.press('Tab');
    if (await histogram.evaluate(panel => panel.contains(document.activeElement))) break;
  }
  expect(await histogram.evaluate(panel => panel.contains(document.activeElement)), 'Tab reaches the histogram').toBe(true);
  await histogram.locator('.histogram-close').focus();
  await page.keyboard.press('Enter');
  await expect(histogram).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe(before);

  // Escape in a settings popover returns to the status entry that opened it.
  const normalization = page.locator('#web-status-normalization');
  await normalization.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#web-control-popover')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(page.locator('#web-control-popover')).toBeHidden();
  await expect(normalization).toBeFocused();
  // Applying the form does the same.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.locator('#web-control-popover')).toBeHidden();
  await expect(normalization).toBeFocused();
});

test('arrow keys walk the Measure sections and the More menu', async ({ page }) => {
  await open(page, SCALAR);
  await ready(page);
  await imageMenu(page, 'Show Measure Panel');
  const panel = page.locator('.measure-panel');
  const tab = (name: string) => panel.getByRole('tab', { name, exact: true });
  await tab('Tools').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab('ROIs')).toBeFocused();
  await expect(tab('ROIs')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(tab('Scale')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tab('Tools')).toBeFocused();
  await expect(tab('Tools')).toHaveAttribute('aria-selected', 'true');

  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.focus();
  await page.keyboard.press('Enter');
  const entries = page.locator('#web-more-menu > :is(button, a):visible');
  await page.keyboard.press('ArrowDown');
  await expect(entries.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(entries.last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
});

test('a phone-sized start page shows every toolbar action and keeps its links off the content', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  for (const name of ['Open URL', 'More']) {
    const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
    expect(box.x + box.width, name).toBeLessThanOrEqual(390);
    expect(box.height, `${name} stays on one line`).toBeLessThan(48);
  }
  // The links sit on an opaque strip across the bottom, not on the examples.
  const strip = await page.locator('.web-legal-nav').evaluate(nav => {
    const style = getComputedStyle(nav);
    const box = nav.getBoundingClientRect();
    return { background: style.backgroundColor, width: box.width, bottom: innerHeight - box.bottom };
  });
  expect(strip.background).not.toMatch(/rgba\(.*, 0\)|transparent/);
  expect(strip.width).toBe(390);
  expect(strip.bottom).toBe(0);
});

test('on a short window the image menu opens over the toolbar with every entry reachable', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 400 });
  await open(page, RGB);
  await ready(page);
  await page.locator('#web-status-options').click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const first = menu.getByRole('menuitem').first();
  const onTop = await first.evaluate(item => {
    const box = item.getBoundingClientRect();
    return item === document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  });
  expect(onTop, 'the first entry is not hidden behind the toolbar').toBe(true);
  await first.click();
  await expect(page.getByRole('region', { name: 'Channels', exact: true })).toBeVisible();
});

test('menu entries name what they do next', async ({ page }) => {
  await open(page, SCALAR);
  await ready(page);
  const entries = async () => {
    await page.locator('#web-status-options').click();
    await expect(page.getByRole('menu')).toBeVisible();
    // The shortcut beside an entry is not part of its name.
    const names = await page.getByRole('menuitem').evaluateAll(items => items.map(item =>
      Array.from(item.childNodes).filter(node => !(node instanceof HTMLElement && node.tagName === 'KBD')).map(node => node.textContent).join('')));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    return names;
  };
  expect(await entries()).toEqual(expect.arrayContaining(['Show Histogram', 'Show Metadata Panel', 'Show Color Bar']));
  await imageMenu(page, 'Show Histogram');
  await imageMenu(page, 'Show Metadata Panel');
  expect(await entries()).toEqual(expect.arrayContaining(['Hide Histogram', 'Hide Metadata Panel']));
  // Closed with its own button, a panel is offered again.
  await page.locator('.metadata-panel-close').click();
  await imageMenu(page, 'Hide Histogram');
  await expect(page.locator('.histogram-overlay')).toBeHidden();
  expect(await entries()).toEqual(expect.arrayContaining(['Show Histogram', 'Show Metadata Panel']));

  await imageMenu(page, 'Show Measure Panel');
  await expect(page.locator('.measure-panel')).toBeVisible();
  await imageMenu(page, 'Hide Measure Panel');
  await expect(page.locator('.measure-panel')).toBeHidden();
  expect(await entries()).toContain('Show Measure Panel');

  // Without a pixel size no bar is drawn, so the entry offers one and says why there is none.
  for (let attempt = 0; attempt < 2; attempt++) {
    await imageMenu(page, 'Show Scale Bar');
    await expect(page.locator('.web-toast').filter({ hasText: 'no physical pixel size' })).toHaveCount(attempt + 1);
  }

  // Modes show or hide nothing; a check mark says they are on.
  const more = page.getByRole('button', { name: 'More', exact: true });
  // Scroll to zoom starts on, the light theme off.
  for (const [mode, on] of [['Scroll to zoom', true], ['Light theme', false]] as const) {
    const steps = [[mode, `✓ ${mode}`], [`✓ ${mode}`, mode]];
    for (const [before, after] of on ? steps.reverse() : steps) {
      await more.click();
      await page.getByRole('button', { name: before, exact: true }).click();
      await more.click();
      await expect(page.getByRole('button', { name: after, exact: true })).toBeVisible();
      await more.click();
    }
  }
});
