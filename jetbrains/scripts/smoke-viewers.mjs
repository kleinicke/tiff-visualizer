import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { access, readFile, mkdir, rm, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin/java') : 'java';
const classpath = [path.join(root, 'build/classes/java/main'), path.join(root, 'build/resources/main')].join(path.delimiter);
if (process.argv.length < 3) throw new Error('Pass image sample paths');
const exportDir = path.join(root, 'build/release-evidence');
await mkdir(exportDir, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [kind, sample] of process.argv.slice(2).map(sample => ['image', sample])) {
    if (!sample) throw new Error('Pass image sample paths');
    const host = spawn(java, ['-cp', classpath, path.join(root, 'scripts/smoke-server.java'), path.resolve(sample), kind, exportDir], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      const line = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Java host startup timed out')), 30000);
        host.stdout.once('data', data => { clearTimeout(timeout); resolve(data); });
        host.once('error', error => { clearTimeout(timeout); reject(error); });
        host.once('exit', code => { clearTimeout(timeout); reject(new Error(`Java host exited: ${code}`)); });
      });
      const page = await browser.newPage();
      await page.setViewportSize({ width: 856, height: 900 });
      const failures = [];
      const sourceResponses = [];
      const sourceTags = [];
      const ranges = [];
      page.on('response', response => {
        const endpoint = new URL(response.url()).pathname.split('/').pop();
        if (endpoint === 'source' || endpoint === 'rows') {
          ranges.push(response.headers()['content-range']);
          sourceTags.push([response.headers().etag, response.request().headers()['if-match']]);
          sourceResponses.push({ status: response.status(), size: Number(response.headers()['content-length']),
            ...(endpoint === 'rows' ? { rows: true } : {}) });
        }
      });
      page.on('pageerror', error => failures.push(error.message));
      page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
      page.on('response', response => { if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
      await page.goto(line.toString().trim());
      await page.waitForFunction(() => document.documentElement.dataset.jetbrainsFileDelivered === 'true');
      // Optional large scalar TIFF fixture. Exercise the versioned file reads
      // without trying to export the entire raster as a PNG.
      if (sample === process.env.TIFF_RAW_PREVIEW_SAMPLE) {
        await page.locator('[data-resolution="preview"]').waitFor();
        const opened = sourceResponses.length;
        await page.evaluate(() => window.postMessage({ type: 'setScale', scale: 1 }, '*'));
        await page.waitForFunction(() => document.querySelector('[data-resolution="detail"]')?.textContent === '1:1'
          && !document.querySelector('.nav-overlay')?.classList.contains('dataset-overlay--loading'));
        assert.ok(opened >= 3 && sourceResponses.length > opened);
        const size = (await stat(sample)).size;
        assert.ok(sourceResponses.every(r => r.status === (r.rows ? 200 : 206) && r.size > 0 && r.size < size));
        const [tag] = sourceTags[0];
        assert.ok(tag && sourceTags.slice(1).every(([actual, expected]) => actual === tag && expected === tag));
        assert.deepEqual(failures, []);
        console.log(`${path.basename(sample)}: preview and 1:1 detail used ${sourceResponses.length} versioned reads`);
        await page.close();
        continue;
      }
      if (kind === 'image') {
        await page.waitForFunction(() => {
          const canvas = document.querySelector('body > canvas:not(.measure-overlay)');
          return canvas && canvas.width > 1 && canvas.height > 1;
        });
      }
      if (kind === 'image') {
        await page.waitForFunction(() => window.scientificImageHost?.snapshot().ready);
        const size = (await stat(sample)).size;
        assert.equal(await page.evaluate(() => window.scientificImageHost.snapshot().fileSize), size);
        // An optional C-order stack can exercise the same versioned reads
        // as a raw NIfTI. A large 2D NumPy matrix still needs every byte.
        if (sample === process.env.TIFF_NPY_STACK_SAMPLE || (/\.nii$/i.test(sample) && size >= 8 * 1024 * 1024)) {
          const [probe, plane] = sourceResponses;
          assert.equal(sourceResponses.length, 2);
          assert.deepEqual(probe, { status: 206, size: 4096 });
          assert.ok(plane.status === 206 && plane.size > 0 && plane.size < size);
          const [tag] = sourceTags[0];
          assert.ok(tag);
          assert.deepEqual(sourceTags[1], [tag, tag]);
        } else if (sample === process.env.TIFF_PARALLEL_SAMPLE || sourceResponses.length === 3) {
          assert.ok(!/\.tiff?$/i.test(sample) && size >= 64 * 1024 * 1024 && size <= 256 * 1024 * 1024);
          const mid = Math.floor(size / 2);
          assert.deepEqual(sourceResponses[0], { status: 206, size: 4096 });
          assert.deepEqual(ranges.slice(1).sort(), [`bytes 0-${mid - 1}/${size}`, `bytes ${mid}-${size - 1}/${size}`]);
          const [tag] = sourceTags[0];
          assert.ok(tag);
          assert.deepEqual(sourceTags.slice(1), [[tag, tag], [tag, tag]]);
        } else {
          assert.deepEqual(sourceResponses, [{ status: 206, size: Math.min(4096, size) }, { status: 200, size }],
            'one header probe and one viewer request should supply the image');
          if (/\.tiff?$/i.test(sample) && size <= 256 * 1024 * 1024) {
            const [tag] = sourceTags[0];
            assert.ok(tag);
            assert.deepEqual(sourceTags[1], [tag, tag], 'the full read must match the probed revision');
            const modules = await page.evaluate(() => performance.getEntriesByType('resource')
              .filter(entry => entry.name.endsWith('/tiff-wasm.wasm')).length);
            assert.equal(modules, 1, 'the host and viewer must share one core module');
          }
        }
        await page.waitForFunction(() => /^\d+x\d+$/.test(document.getElementById('web-status-size').textContent));
        await page.evaluate(() => {
          const canvas = document.querySelector('body > canvas:not(.measure-overlay)');
          const size = document.getElementById('web-status-size');
          const dimensions = size.textContent;
          const observer = new MutationObserver(() => {});
          observer.observe(document.getElementById('web-status-bar'), { childList: true, subtree: true, attributes: true });
          const rect = canvas.getBoundingClientRect();
          canvas.dispatchEvent(new MouseEvent('mouseenter', { clientX: rect.left + 10, clientY: rect.top + 10 }));
          if (size.textContent === dimensions) throw new Error('Pixel readout did not appear');
          canvas.dispatchEvent(new MouseEvent('mouseleave'));
          if (size.textContent !== dimensions) throw new Error('Dimensions were not restored after mouse leave');
          const changes = observer.takeRecords();
          observer.disconnect();
          if (changes.some(record => record.target !== size)) throw new Error('Pixel hover rewrote unrelated status controls');
          const bar = document.querySelector('.web-status-bar');
          if (bar.scrollWidth <= bar.clientWidth && Math.abs(bar.lastElementChild.getBoundingClientRect().right - bar.getBoundingClientRect().right) > 2) {
            throw new Error('Status controls are not aligned to the right');
          }
        });
        await page.evaluate(() => {
          const host = window.scientificImageHost;
          const item = id => host.snapshot().statusItems.find(entry => entry.id === id);
          host.adjust('range', [0.000001, 0.000002]);
          if (item('normalization').text !== 'Norm: [1.000e-6, 2.000e-6]') throw new Error('Scientific range lost precision');
          if (item('gamma').visible || item('exposure').visible) throw new Error('Inactive gamma controls remained visible');
          host.adjust('range', [1.000001, 1.000002]);
          if (item('normalization').text !== 'Norm: [1.000001, 1.000002]') throw new Error('Narrow range endpoints collapsed');
        });
        await page.evaluate(() => window.scientificImageHost.adjust('range', [0, 128]));
        const range = await page.evaluate(() => window.scientificImageHost.snapshot().normalization);
        if (range.max !== 128 || range.autoNormalize) throw new Error('Native range adjustment not applied');
        await page.evaluate(() => window.scientificImageHost.adjust('gamma', [1, 2.2]));
        const gamma = await page.evaluate(() => window.scientificImageHost.snapshot());
        if (gamma.gamma.in !== 1 || !gamma.normalization.gammaMode) throw new Error('Native gamma adjustment not applied');
        await page.evaluate(() => window.scientificImageHost.adjust('auto', []));
        await page.evaluate(() => {
          window.__nativeStatus = [];
          window.jetbrainsConnectStatus(json => window.__nativeStatus.push(JSON.parse(json)));
          const items = window.__nativeStatus.at(-1).statusItems;
          if (!items.some(item => item.id === 'size' && item.text.includes('x'))) throw new Error('Native status snapshot omitted dimensions');
          document.documentElement.classList.add('jetbrains-native-status');
          window.scientificImageHost.statusAction('gamma');
        });
        if (await page.locator('.web-status-bar').isVisible()) throw new Error('Duplicate viewer status bar remained visible');
        if (!await page.locator('#web-control-popover').isVisible()) throw new Error('Native gamma action failed to open settings');
        await page.locator('#web-control-popover input[name="gammaIn"]').fill('1.8');
        await page.locator('#web-control-popover button[type="submit"]').click();
        await page.waitForFunction(() => window.__nativeStatus.at(-1)?.gamma.in === 1.8);
        await page.evaluate(() => {
          window.jetbrainsDisconnectStatus();
          document.documentElement.classList.remove('jetbrains-native-status');
        });
        if (await page.locator('.web-toolbar').isVisible()) throw new Error('Website branding leaked into IDE');
        if (await page.locator('#web-status-options').isVisible() || await page.locator('#web-status-layers').isVisible()) throw new Error('Website-only status actions leaked into IDE');
        if (!await page.locator('.web-status-bar').isVisible()) throw new Error('Contextual status controls are missing');
        await page.evaluate(() => {
          const panel = document.createElement('div');
          panel.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:100px;overflow:auto;z-index:999999';
          const content = document.createElement('div');
          content.style.cssText = 'width:1000px;height:1000px';
          panel.append(content);
          document.body.append(panel);
          try {
            const pan = (dx, dy) => window.jetbrainsPan(50 / innerWidth, 50 / innerHeight, dx, dy);
            pan(0, 0.8); pan(0, 0.8);
            if (panel.scrollTop !== 1) throw new Error('Small native pan deltas were lost');
            pan(12, 8);
            if (panel.scrollLeft !== 12 || panel.scrollTop !== 9) throw new Error('Native pan missed the scrollable panel');
            panel.addEventListener('wheel', event => event.preventDefault(), { passive: false, once: true });
            pan(0, 20);
            if (panel.scrollTop !== 9) throw new Error('Native pan ignored a custom wheel handler');
          } finally { panel.remove(); }
        });
      }
      // Exercise the real export pipeline, validate the PNG header and reopen
      // the saved file through the shared file-input path.
      const dimensions = await page.evaluate(async () => {
        const canvas = document.querySelector('body > canvas:not(.measure-overlay)');
        const reference = document.createElement('canvas');
        reference.width = canvas.width; reference.height = canvas.height;
        const ctx = reference.getContext('2d'); ctx.drawImage(canvas, 0, 0);
        window.__exportPixels = Array.from(ctx.getImageData(0, 0, reference.width, reference.height).data);
        return [canvas.width, canvas.height];
      });

      const exported = path.join(exportDir, `${path.basename(sample).replace(/\.[^.]+$/, '')}-export.png`);
      await rm(exported, { force: true });
      await page.evaluate(() => window.scientificImageHost.command('exportLayers'));
      // Single-channel images also offer a PNG with the color bar; the plain PNG is chosen first.
      const popover = page.locator('#web-control-popover');
      await popover.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
      if (await popover.isVisible()) await popover.getByRole('button', { name: 'Export' }).click();
      for (let wait = 0; wait < 150 && !await access(exported).then(() => true, () => false); wait++) await page.waitForTimeout(100);
      const bytes = await readFile(exported);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], dimensions);
      await page.evaluate(async encoded => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], { type: 'image/png' }));
        const decoded = document.createElement('canvas'); decoded.width = bitmap.width; decoded.height = bitmap.height;
        const ctx = decoded.getContext('2d'); ctx.drawImage(bitmap, 0, 0); bitmap.close();
        const pixels = ctx.getImageData(0, 0, decoded.width, decoded.height).data;
        if (pixels.length !== window.__exportPixels.length || pixels.some((v, i) => v !== window.__exportPixels[i])) throw new Error('PNG export pixels differ from displayed image');
      }, bytes.toString('base64'));
      await page.evaluate(() => { window.__previousCanvas = document.querySelector('body > canvas:not(.measure-overlay)'); });
      // PNGs share one gamma, so undo the one set above before opening the exported PNG.
      await page.evaluate(() => window.scientificImageHost.adjust('gamma', [2.2, 2.2]));
      await page.locator('#web-file-input').setInputFiles(exported);
      // Opaque PNGs can remain a native image until the first pixel read.
      // Verify the replacement itself, including the deferred readback path.
      await page.waitForFunction(() => {
        const current = document.querySelector('body > canvas:not(.measure-overlay), body > img.scale-to-fit');
        return current && !window.__previousCanvas.isConnected && document.body.classList.contains('ready')
          && (!(current instanceof HTMLImageElement) || (current.complete && current.naturalWidth > 0));
      });
      await page.evaluate(([width, height]) => {
        const current = document.querySelector('body > canvas:not(.measure-overlay), body > img.scale-to-fit');
        const size = current instanceof HTMLImageElement
          ? [current.naturalWidth, current.naturalHeight] : [current.width, current.height];
        if (size[0] !== width || size[1] !== height) throw new Error('Reopened PNG dimensions differ');
        const copy = document.createElement('canvas');
        copy.width = width; copy.height = height;
        const ctx = copy.getContext('2d');
        ctx.drawImage(current, 0, 0);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        if (pixels.some((v, i) => v !== window.__exportPixels[i])) throw new Error('Reopened PNG pixels differ');
      }, dimensions);
      await page.reload();
      await page.waitForFunction(() => document.body.classList.contains('ready') && document.documentElement.dataset.jetbrainsFileDelivered === 'true');
      console.log(`${path.basename(sample)}: PNG export dimensions, pixel equality and reopen passed`);
      // Svelte keeps the legal navigation mounted; embedded-host CSS hides it.
      if (await page.locator('.web-legal-nav:visible, .bottom-right-nav:visible').count()) throw new Error('Website legal navigation leaked into IDE');
      if (failures.length) throw new Error(failures.join('\n'));
      await page.screenshot({ path: path.join(root, `build/${kind}-smoke.png`) });
      console.log(`${kind}: selected file decoded and rendered through the Java host`);
      await page.close();
    } finally { host.stdin.end('\n'); host.kill(); }
  }
} finally { await browser.close(); }
