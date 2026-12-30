// Exercise the packaged Java file server in the real JetBrains browser, where
// response.blob() used to fail for large files even though Chromium tests passed.
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samples = process.argv.slice(2);
if (!samples.length) throw new Error('Pass at least one sample image path');
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java') : 'java';
const browser = await chromium.connectOverCDP(process.env.JCEF_ENDPOINT || 'http://127.0.0.1:9223', { noDefaults: true });
const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes('/image/'));
if (!page) throw new Error('Open an image in the isolated test IDE first');
const original = page.url();
try {
  await page.addInitScript(() => {
    window.__websiteShellMounted = false;
    const selector = '.web-toolbar,.web-empty-state,.web-legal-nav,.web-url-dialog';
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) window.__websiteShellMounted = true;
      }
    }).observe(document, { childList: true, subtree: true });
  });
  for (const sample of samples) {
    const server = spawn(java, ['-cp', [path.join(root, 'build/classes/java/main'), path.join(root, 'build/resources/main')].join(path.delimiter), path.join(root, 'scripts/smoke-server.java'), path.resolve(sample), 'image'], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      const url = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Server startup timed out')), 30000);
        server.stdout.once('data', data => { clearTimeout(timer); resolve(data.toString().trim()); });
        server.once('error', error => { clearTimeout(timer); reject(error); });
        server.once('exit', code => { clearTimeout(timer); reject(new Error(`Java host exited before startup (${code})`)); });
      });
      await page.goto(url);
      await page.waitForFunction(() => document.documentElement.dataset.jetbrainsFileDelivered === 'true', null, { timeout: 60000 });
      await page.waitForFunction(() => window.scientificImageHost?.snapshot().ready, null, { timeout: 60000 });
      const image = page.locator('body > canvas:not(.measure-overlay), body > .pyramid-scene > canvas.pyramid-base');
      await expect(image).toBeVisible({ timeout: 60000 });
      // The initial canvas for a large TIFF is inside the zoomable scene.
      const preview = page.locator('[data-resolution="preview"]');
      const zoomFixture = path.resolve(sample) === path.resolve(root, '../test-samples/large/preview_pool_f32.tif');
      if (zoomFixture) await expect(preview).toHaveText('1/4');
      if (zoomFixture || (/\.tiff?$/i.test(sample) && await preview.isVisible())) {
        const detail = page.locator('[data-resolution="detail"]');
        // The 2048px tiles can exceed the cache just above half scale on
        // Retina screens. Either detail level is valid there. Preview is not.
        const ratio = await page.evaluate(() => window.devicePixelRatio || 1);
        const scales = zoomFixture
          ? [[0.4 / ratio, '1/2'], [0.55 / ratio, /^(1\/2|1:1)$/], [1, '1:1'], [0.45 / ratio, '1/2'], [1, '1:1']]
          : [[1, '1:1']];
        const levels = [];
        for (const [scale, label] of scales) {
          await page.evaluate(value => window.postMessage({ type: 'setScale', scale: value }, '*'), scale);
          await expect.poll(() => page.locator('.pyramid-scene').evaluate(scene =>
            scene.getBoundingClientRect().width / Number(scene.dataset.sceneWidth))).toBeCloseTo(scale, 3);
          await expect(detail).toHaveText(label, { timeout: 60000 });
          await expect(detail).toBeVisible();
          await expect(preview).toHaveCount(0);
          await expect(page.locator('.nav-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 60000 });
          await expect(page.locator('.pyramid-tile').first()).toBeVisible();
          levels.push(await detail.innerText());
        }
        console.log('Zoom from preview to full detail passed in JCEF', levels);
      }
      if (sample.endsWith('.czi')) {
        const expected = await page.evaluate(() => {
          const sliders = [...document.querySelectorAll('.dataset-overlay input[type=range]')];
          const slider = sliders.at(-1);
          if (!slider) throw new Error('CZI navigation slider missing');
          const target = (Number(slider.value) + 2) % (Number(slider.max) + 1);
          for (let i = 0; i < 2; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
          return String(target);
        });
        await expect(page.locator('.dataset-overlay input[type=range]').last()).toHaveValue(expected);
        await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 30000 });
        await expect(page.locator('.dataset-overlay input[type=range]').last()).toHaveValue(expected);
        await page.evaluate(() => {
          window.__scrubFrames = 0;
          window.__scrubObserver = new MutationObserver(records => {
            for (const record of records) for (const node of record.addedNodes) {
              if (node instanceof HTMLCanvasElement && !node.classList.contains('measure-overlay')) window.__scrubFrames++;
            }
          });
          window.__scrubObserver.observe(document.body, { childList: true });
          window.__scrubTimer = setInterval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true })), 40);
        });
        try {
          await expect.poll(() => page.evaluate(() => window.__scrubFrames), { timeout: 15000 }).toBeGreaterThanOrEqual(2);
        } finally {
          await page.evaluate(() => { clearInterval(window.__scrubTimer); window.__scrubObserver.disconnect(); });
        }
        await expect(page.locator('.dataset-overlay')).not.toHaveClass(/dataset-overlay--loading/, { timeout: 30000 });
        console.log('CZI continuous preview, rapid navigation and loading-light reset passed in JCEF');
      }
      expect(await page.evaluate(() => window.__websiteShellMounted)).toBe(false);
      // The error panel stays mounted and hidden during a successful load.
      await expect(page.locator('[role=alert]:visible')).toHaveCount(0);
      console.log(`${path.basename(sample)}: ${await page.evaluate(() => window.scientificImageHost.snapshot().size)}, delivered and rendered; website shell never mounted`);
    } finally { server.kill(); }
  }
} finally {
  await page.goto(original).catch(() => {});
  await browser.close();
}
