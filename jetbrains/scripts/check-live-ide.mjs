// Tests the actual JCEF page; native Save/Cancel/Overwrite dialogs are manual.
import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const browser = await chromium.connectOverCDP(process.env.JCEF_ENDPOINT || 'http://127.0.0.1:9223', { noDefaults: true });
const lightEdit = process.argv.includes('--light-edit');
try {
  const pages = browser.contexts().flatMap(context => context.pages()).filter(page => page.url().includes('/image/index.html'));
  if (!pages.length) throw new Error('Open an image in the isolated IDE first');
  let nativeStatusEditors = 0;
  for (const [index, page] of pages.entries()) {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.reload();
    await page.waitForFunction(() => document.body.classList.contains('ready') && window.scientificImageHost?.snapshot().size);
    await expect(page.locator('.web-toolbar')).toBeHidden();
    await expect(page.locator('[role=alert]:visible')).toHaveCount(0);
    await page.evaluate(() => window.scientificImageHost.adjust('gamma', [1.8, 2.2]));
    await expect.poll(() => page.evaluate(() => window.scientificImageHost.snapshot().gamma.in)).toBe(1.8);
    await page.evaluate(() => window.scientificImageHost.adjust('auto', []));
    // Capture what the page hands to the IDE without opening its save dialog.
    await page.evaluate(() => {
      window.__exportResult = null;
      window.__fetch = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).startsWith('../export?')) return window.__fetch(url, options);
        window.__exportResult = { bytes: Array.from(options.body) };
        return Promise.resolve(new Response(null, { status: 204 }));
      };
      window.scientificImageHost.command('exportLayers');
    });
    // Single-channel images also offer a PNG with the color bar; the plain PNG is chosen first.
    const popover = page.locator('#web-control-popover');
    await popover.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
    if (await popover.isVisible()) await popover.getByRole('button', { name: 'Export' }).click();
    await page.waitForFunction(() => window.__exportResult);
    const result = await page.evaluate(() => { window.fetch = window.__fetch; return window.__exportResult; });
    expect(Buffer.from(result.bytes).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const directory = path.resolve('jetbrains/build/release-evidence');
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, `jcef-export-${index}.png`), Buffer.from(result.bytes));
    await page.screenshot({ path: path.join(directory, `jcef-image-${index}.png`) });
    // The native widgets connect asynchronously after the first status update.
    const nativeStatus = await page.evaluate(() => document.documentElement.classList.contains('jetbrains-native-status'));
    const status = page.locator('.web-status-bar');
    if (nativeStatus) {
      await expect(status).toBeHidden();
      nativeStatusEditors++;
    } else {
      await expect(status).toBeVisible();
      await expect(status).toContainText(await page.evaluate(() => window.scientificImageHost.snapshot().size));
    }
    expect(errors).toEqual([]);
    console.log(`JCEF editor ${index}: gamma, export and reload passed`);
  }
  if (lightEdit) expect(nativeStatusEditors, 'LightEdit uses the embedded status bar').toBe(0);
  else expect(nativeStatusEditors, 'At least the selected editor must use native status widgets').toBeGreaterThan(0);
  console.log(`${nativeStatusEditors} editor(s) connected to native status widgets`);
} finally { await browser.close(); }
