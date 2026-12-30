// Compare standalone builds using real browser Files. Run npm run web:build
// first. Pass image paths, optionally setting WEB_REFERENCE to another built
// checkout. Reload between opens so the decoded-image cache cannot hide the decode.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve, basename } from 'node:path';
import { writeFile } from 'node:fs/promises';

const files = process.argv.slice(2).map(file => resolve(file));
const iterations = Number(process.env.ITER || 6);
if (!files.length || !Number.isSafeInteger(iterations) || iterations < 2) {
  throw new Error('Pass image paths and use ITER >= 2.');
}
const roots = process.env.WEB_REFERENCE ? [process.env.WEB_REFERENCE, process.cwd()] : [process.cwd()];
const servers = [];
const rows = [];
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chromium' });
try {
  for (const [index, cwd] of roots.entries()) {
    const port = 4373 + index;
    const server = spawn(process.execPath, ['scripts/serve-web.mjs'], {
      env: { ...process.env, PORT: String(port) }, cwd, stdio: ['ignore', 'pipe', 'inherit'],
    });
    servers.push(server);
    await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('Web server exited'); })]);
  }
  for (const file of files) {
    const pages = [];
    for (const index of roots.keys()) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      pages.push(page);
      const origin = 'http://127.0.0.1:' + (4373 + index);
      await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.addInitScript(() => {
        let start;
        document.addEventListener('change', event => {
          if (event.target.id === 'web-file-input') {
            window.run = null;
            start = performance.now();
          }
        }, true);
        const info = console.info;
        console.info = function (line, ...rest) {
          info.call(console, line, ...rest);
          // Older builds render a 1x1 PNG before the first file is opened.
          if (!start && typeof line === 'string' && line.startsWith('[Perf]') && line.includes(' | visible ')) window.overviewReady = true;
          if (!start || typeof line !== 'string' || !line.startsWith('[Perf]') || !line.includes(' | visible ')) return;
          const begin = start;
          start = undefined;
          const elapsed = () => Math.round(performance.now() - begin);
          const logged = elapsed();
          // A JPEG or opaque 8-bit PNG can stay in its native image element.
          // Don't force a readback or include the measurement overlay.
          const element = document.querySelector('body > img.scale-to-fit, body > canvas:not(.measure-overlay), canvas.pyramid-base');
          const canvas = element instanceof HTMLCanvasElement ? element : null;
          const nativeImage = element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0
            ? [element.naturalWidth, element.naturalHeight] : null;
          const gl = canvas?.getContext('webgl2');
          const fence = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          if (fence) gl.flush();
          function ready() {
            const status = fence && gl.clientWaitSync(fence, 0, 0);
            if (fence && status === gl.WAIT_FAILED) {
              gl.deleteSync(fence);
              window.run = { error: 'GPU synchronization failed' };
              return;
            }
            if (fence && status === gl.TIMEOUT_EXPIRED) {
              setTimeout(ready, 4);
              return;
            }
            if (fence) gl.deleteSync(fence);
            requestAnimationFrame(() => {
              window.run = { line, logged, frame: elapsed(), canvas: canvas ? [canvas.width, canvas.height] : null, nativeImage, gpu: !!fence };
            });
          }
          ready();
        };
      });
      await page.goto(origin);
      await page.locator('#web-file-input').waitFor({ state: 'attached' });
    }
    const runs = roots.map(() => []);
    for (let i = 0; i < iterations; i++) {
      const order = Array.from(pages.keys());
      if (i % 2) order.reverse();
      for (const index of order) {
        const page = pages[index];
        await page.bringToFront();
        if (i) await page.reload();
        await page.waitForFunction(() => window.overviewReady ||
          !JSON.parse(document.querySelector('#image-preview-settings').dataset.settings).src);
        await page.locator('#web-file-input').setInputFiles(file);
        await page.waitForFunction(() => !!window.run, null, { timeout: 60000 });
        const run = await page.evaluate(() => window.run);
        if (run.error) throw new Error(run.error + ' for ' + file);
        if (!run.canvas && !run.nativeImage) throw new Error('No displayed image for ' + file);
        for (const key of ['modules', 'read', 'decode', 'render', 'total', 'visible']) {
          const value = run.line.match(new RegExp(key + ' ([0-9.]+)ms'));
          run[key] = value ? Number(value[1]) : null;
        }
        run.modules ??= 0;
        run.readAndDecode = (run.read ?? 0) + (run.decode ?? 0);
        runs[index].push(run);
      }
    }
    for (const [index, page] of pages.entries()) {
      await page.close();
      const warm = runs[index].slice(1);
      const medians = {};
      for (const key of ['modules', 'read', 'decode', 'readAndDecode', 'render', 'total', 'visible', 'logged', 'frame']) {
        const a = warm.map(v => v[key]).filter(Number.isFinite).sort((a, b) => a - b);
        medians[key] = a.length === warm.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : null;
      }
      const build = index === roots.length - 1 ? 'current' : 'reference';
      rows.push({ file: basename(file), build, medians, runs: runs[index] });
      console.log(basename(file), build, JSON.stringify(medians), 'gpu', warm[0].gpu);
    }
    await writeFile(process.env.RESULT || 'benchmark-web-result.json', JSON.stringify(rows, null, 2));
  }
} finally {
  await browser.close();
  for (const server of servers) server.kill();
}
