#!/usr/bin/env node
/**
 * Measure the standalone viewer on a machine WITHOUT a GPU.
 *
 * Cloud machines, many VMs and remote desktops have no graphics card, so
 * Chromium draws WebGL with SwiftShader (a CPU rasterizer) and composites the
 * page in software. This script forces exactly that configuration, so it
 * measures the same thing on a workstation with a GPU as on a cloud machine.
 *
 *   npm run web:build
 *   npm run benchmark:no-gpu                             # generated corpus
 *   node scripts/benchmark-no-gpu.mjs path/to/a.tif ...  # your own files
 *   ITER=6 ONLY=5120 node scripts/benchmark-no-gpu.mjs
 *   RENDERER=default node scripts/benchmark-no-gpu.mjs   # whatever the machine has
 *   AUTOMATED=1 node scripts/benchmark-no-gpu.mjs        # keep WebGL on the software rasterizer
 *   node scripts/benchmark-no-gpu.mjs --fixtures         # only generate the corpus, print its folder
 *
 * Per file it reports
 *   first pixel  the viewer's own `visible` time: file chosen -> image painted
 *   full load    file chosen -> full-resolution image drawn and presented
 *   zoom / pan   time between animation frames while a scripted gesture runs
 *   display      one gamma change -> re-rendered image presented
 *
 * Frame times are the intervals between animation frames while one input is
 * applied per frame. Chromium only starts a new frame once the previous one has
 * been drawn, so a slow software rasterizer shows up as long intervals. A step
 * that also redraws the WebGL canvas waits for a GPU fence first.
 *
 * The first iteration is reported as cold; the rest as a warm median. Read
 * docs/performance-method.md before drawing conclusions from one run, and check
 * `uptime`: a software rasterizer uses every core, so a busy machine changes
 * these numbers far more than it changes a GPU's.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iterations = Math.max(2, Number(process.env.ITER || 4));
const renderer = process.env.RENDERER || 'software';
const only = String(process.env.ONLY || '').split(',').map(v => v.trim()).filter(Boolean);
const port = Number(process.env.PORT || 4375);
// Not under test-results/: Playwright empties that folder on every test run.
const fixtureDir = process.env.NO_GPU_FIXTURES || path.join(os.tmpdir(), 'tiff-no-gpu-fixtures');
const resultFile = process.env.RESULT || path.join(root, 'test-results', 'benchmark-no-gpu-result.json');
const GESTURE_STEPS = Number(process.env.STEPS || 40);

// `--disable-gpu` is what a machine without a usable graphics card ends up
// with: software compositing, and WebGL through SwiftShader.
const SOFTWARE_ARGS = ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
// The viewer keeps WebGL on a software rasterizer for automated browsers (so CI
// still tests the shaders) and gives a person the CPU renderer. Hide the
// automation flag to measure what a person gets; AUTOMATED=1 measures WebGL.
const PERSON_ARGS = process.env.AUTOMATED === '1' ? [] : ['--disable-blink-features=AutomationControlled'];

/** Deterministic noise, so every machine generates byte-identical fixtures. */
function lcg(seed) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
}

/** Uncompressed single-strip little-endian TIFF. */
function writeTiff(file, width, height, channels, bits, sampleFormat, fill) {
  const bytesPerSample = bits / 8;
  const rowBytes = width * channels * bytesPerSample;
  const tags = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, channels, bits], [259, 3, 1, 1],
    [262, 3, 1, channels === 3 ? 2 : 1], [273, 4, 1, 0], [277, 3, 1, channels], [278, 4, 1, height],
    [279, 4, 1, rowBytes * height], [284, 3, 1, 1], [339, 3, channels, sampleFormat],
  ];
  const ifdEnd = 8 + 2 + tags.length * 12 + 4;
  // Three SHORTs do not fit a tag's value field; they live after the IFD.
  const extra = channels === 3 ? 12 : 0;
  const dataOffset = Math.ceil((ifdEnd + extra) / 8) * 8;
  const header = Buffer.alloc(dataOffset);
  header.write('II'); header.writeUInt16LE(42, 2); header.writeUInt32LE(8, 4);
  header.writeUInt16LE(tags.length, 8);
  let extraAt = ifdEnd;
  tags.forEach(([tag, type, count, value], index) => {
    const at = 10 + index * 12;
    header.writeUInt16LE(tag, at); header.writeUInt16LE(type, at + 2); header.writeUInt32LE(count, at + 4);
    if (tag === 273) { header.writeUInt32LE(dataOffset, at + 8); }
    else if (count === 3) {
      header.writeUInt32LE(extraAt, at + 8);
      for (let i = 0; i < 3; i++) { header.writeUInt16LE(value, extraAt + i * 2); }
      extraAt += 6;
    } else if (type === 3) { header.writeUInt16LE(value, at + 8); }
    else { header.writeUInt32LE(value, at + 8); }
  });
  const out = fs.openSync(file, 'w');
  fs.writeSync(out, header);
  const Carrier = sampleFormat === 3 ? Float32Array : bits === 16 ? Uint16Array : Uint8Array;
  const band = 256;
  for (let y0 = 0; y0 < height; y0 += band) {
    const rows = Math.min(band, height - y0);
    const samples = new Carrier(rows * width * channels);
    fill(samples, y0, rows);
    fs.writeSync(out, Buffer.from(samples.buffer, 0, samples.byteLength));
  }
  fs.closeSync(out);
}

/** A depth-like surface: smooth structure, an edge, fine noise and a few NaNs. */
function depthFill(width, height, scale, convert) {
  const random = lcg(width * 31 + height);
  return (samples, y0, rows) => {
    for (let r = 0; r < rows; r++) {
      const y = (y0 + r) / height;
      for (let x = 0; x < width; x++) {
        const u = x / width;
        let value = 2 + Math.sin(u * 9) * Math.cos(y * 7) + (u + y > 1.1 ? 1.5 : 0) + random() * 0.02;
        if (convert === 'float' && random() < 0.0005) { value = NaN; }
        samples[r * width + x] = convert === 'float' ? value * scale : Math.round((value / 5) * 65535);
      }
    }
  };
}

function photoFill(width, height) {
  const random = lcg(width + height * 17);
  return (samples, y0, rows) => {
    for (let r = 0; r < rows; r++) {
      const y = (y0 + r) / height;
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const at = (r * width + x) * 3;
        const noise = random() * 24;
        samples[at] = 110 + 100 * Math.sin(u * 12 + y * 3) + noise;
        samples[at + 1] = 120 + 90 * Math.cos(y * 10 - u * 2) + noise;
        samples[at + 2] = 100 + 110 * Math.sin((u + y) * 6) + noise;
      }
    }
  };
}

const CORPUS = [
  { name: 'photo-rgb8-4000x3000.tif', group: 'typical', make: file => writeTiff(file, 4000, 3000, 3, 8, 1, photoFill(4000, 3000)) },
  { name: 'depth-f32-1920x1080.tif', group: 'typical', make: file => writeTiff(file, 1920, 1080, 1, 32, 3, depthFill(1920, 1080, 1, 'float')) },
  { name: 'gray-u16-4096x4096.tif', group: 'typical', make: file => writeTiff(file, 4096, 4096, 1, 16, 1, depthFill(4096, 4096, 1, 'uint')) },
  { name: 'depth-f32-5120x5120.tif', group: 'large', make: file => writeTiff(file, 5120, 5120, 1, 32, 3, depthFill(5120, 5120, 1, 'float')) },
  { name: 'depth-f32-10240x10240.tif', group: 'large', make: file => writeTiff(file, 10240, 10240, 1, 32, 3, depthFill(10240, 10240, 1, 'float')) },
];

function corpusFiles() {
  fs.mkdirSync(fixtureDir, { recursive: true });
  const entries = [{ name: 'house.tif', group: 'small', file: path.join(root, 'test-samples', 'house.tif') }];
  for (const entry of CORPUS) {
    const file = path.join(fixtureDir, entry.name);
    if (!fs.existsSync(file)) {
      process.stdout.write(`generating ${entry.name} ... `);
      entry.make(file + '.partial');
      fs.renameSync(file + '.partial', file);
      console.log(`${(fs.statSync(file).size / 1048576).toFixed(0)} MB`);
    }
    entries.push({ name: entry.name, group: entry.group, file });
  }
  return entries;
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) { return null; }
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}
function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null;
}

/** Runs in the page before any viewer code. */
function installProbe() {
  const probe = window.__noGpu = { start: 0, run: null, rerender: null, lines: [] };
  document.addEventListener('change', event => {
    if (event.target?.id === 'web-file-input') { probe.run = null; probe.start = performance.now(); }
  }, true);
  /** Resolve once everything submitted to the GPU so far is on screen. */
  probe.presented = () => new Promise(resolve => {
    const canvas = document.querySelector('body > canvas:not(.measure-overlay), canvas.pyramid-base');
    let gl = null;
    try { gl = canvas?.getContext('webgl2') ?? null; } catch { /* a 2D canvas */ }
    const fence = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) { gl.flush(); }
    const poll = () => {
      if (fence) {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) { setTimeout(poll, 2); return; }
        gl.deleteSync(fence);
      }
      requestAnimationFrame(() => requestAnimationFrame(() => resolve({
        gpu: !!fence, canvas: canvas ? [canvas.width, canvas.height] : null,
      })));
    };
    poll();
  });
  const info = console.info;
  console.info = function (line, ...rest) {
    info.call(console, line, ...rest);
    if (typeof line !== 'string' || !line.startsWith('[Perf]')) { return; }
    probe.lines.push(line);
    if (line.includes('Settings re-render') || line.includes('Skipped no-op')) {
      probe.rerender?.(line);
      return;
    }
    if (!probe.start || !line.includes(' | visible ')) { return; }
    const begin = probe.start;
    probe.start = 0;
    const logged = performance.now() - begin;
    probe.presented().then(state => { probe.run = { line, logged, frame: performance.now() - begin, ...state }; });
  };
  /** One input per animation frame; returns the interval before each frame. */
  probe.gesture = (steps, apply) => new Promise(resolve => {
    const frames = [];
    let previous = 0;
    let index = 0;
    const tick = now => {
      if (previous) { frames.push(now - previous); }
      previous = now;
      if (index < steps) {
        apply(index++);
        requestAnimationFrame(tick);
      } else {
        // The last input still has to reach the screen.
        requestAnimationFrame(last => { frames.push(last - previous); resolve(frames.slice(1)); });
      }
    };
    requestAnimationFrame(tick);
  });
  probe.zoom = (steps, direction) => {
    const target = document.querySelector('body.container');
    const x = innerWidth / 2 + 37, y = innerHeight / 2 + 21;
    return probe.gesture(steps, () => target.dispatchEvent(new WheelEvent('wheel', {
      deltaY: -12 * direction, deltaMode: 0, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true,
    })));
  };
  probe.pan = steps => probe.gesture(steps, index => window.scrollBy(index < steps / 2 ? 24 : -24, index < steps / 2 ? 16 : -16));
  /** A display change redraws every pixel through the shader. */
  probe.display = async gammaOut => {
    const begin = performance.now();
    const line = new Promise(resolve => { probe.rerender = resolve; });
    window.postMessage({ type: 'updateSettings', settings: { gamma: { in: 2.2, out: gammaOut } }, reason: 'benchmark' }, location.origin);
    const logged = await line;
    probe.rerender = null;
    const state = await probe.presented();
    return { ms: performance.now() - begin, line: logged, gpu: state.gpu };
  };
}

async function measureFile(browser, origin, entry) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(installProbe);
  const runs = [];
  try {
    for (let iteration = 0; iteration < iterations; iteration++) {
      if (iteration) { await page.reload(); } else { await page.goto(origin); }
      await page.locator('#web-file-input').waitFor({ state: 'attached' });
      await page.waitForFunction(() => !JSON.parse(document.querySelector('#image-preview-settings').dataset.settings).src);
      await page.locator('#web-file-input').setInputFiles(entry.file);
      await page.waitForFunction(() => !!window.__noGpu.run, null, { timeout: 180_000 });
      // Large images open as a preview and refine afterwards; let that settle
      // so the gestures below move the image a user would be looking at.
      await page.waitForTimeout(entry.group === 'large' ? 1500 : 400);
      const run = await page.evaluate(() => window.__noGpu.run);
      for (const key of ['read', 'decode', 'render', 'total', 'visible']) {
        const match = run.line.match(new RegExp(`${key} ([0-9.]+)ms`));
        run[key] = match ? Number(match[1]) : null;
      }
      run.hash = createHash('sha256').update(await page.screenshot()).digest('hex').slice(0, 16);
      run.zoomIn = await page.evaluate(steps => window.__noGpu.zoom(steps, 1), GESTURE_STEPS);
      run.pan = await page.evaluate(steps => window.__noGpu.pan(steps), GESTURE_STEPS);
      run.zoomOut = await page.evaluate(steps => window.__noGpu.zoom(steps, -1), GESTURE_STEPS);
      run.display = [];
      for (const gamma of [1.8, 2.0, 2.4, 2.2]) {
        run.display.push(await page.evaluate(value => window.__noGpu.display(value), gamma));
      }
      runs.push(run);
    }
  } finally {
    await page.close();
  }
  return runs;
}

function summarize(entry, runs) {
  const warm = runs.slice(1);
  const frames = key => warm.flatMap(run => run[key]);
  const display = warm.flatMap(run => run.display.map(step => step.ms));
  return {
    file: entry.name, group: entry.group, mb: fs.statSync(entry.file).size / 1048576,
    canvas: runs[0].canvas, webgl: runs[0].gpu,
    cold: { firstPixel: runs[0].visible, fullLoad: runs[0].frame },
    warm: {
      firstPixel: median(warm.map(run => run.visible)), fullLoad: median(warm.map(run => run.frame)),
      read: median(warm.map(run => run.read)), decode: median(warm.map(run => run.decode)), render: median(warm.map(run => run.render)),
      zoomFrame: median([...frames('zoomIn'), ...frames('zoomOut')]),
      zoomFrameP95: percentile([...frames('zoomIn'), ...frames('zoomOut')], 0.95),
      panFrame: median(frames('pan')), panFrameP95: percentile(frames('pan'), 0.95),
      display: median(display), displayP95: percentile(display, 0.95),
    },
    hashes: [...new Set(runs.map(run => run.hash))],
  };
}

async function main() {
  if (process.argv.includes('--fixtures')) {
    // Generate the corpus and print where it is, for benchmark-vscode.mjs.
    corpusFiles();
    console.log(fixtureDir);
    return;
  }
  if (!fs.existsSync(path.join(root, 'web-dist', 'index.html'))) {
    throw new Error('No web-dist/. Run `npm run web:build` first.');
  }
  const requested = process.argv.slice(2).filter(argument => !argument.startsWith('--'));
  let entries = requested.length
    ? requested.map(file => ({ name: path.basename(file), group: 'custom', file: path.resolve(file) }))
    : corpusFiles();
  if (only.length) { entries = entries.filter(entry => only.some(part => entry.name.includes(part))); }
  if (!entries.length) { throw new Error('No files to measure.'); }

  const [load] = os.loadavg();
  const cores = os.cpus().length;
  if (load > cores / 2) {
    console.warn(`WARNING: load average ${load.toFixed(1)} on ${cores} cores. Software rendering uses every core; these numbers will be contention.`);
  }

  const server = spawn(process.execPath, ['scripts/serve-web.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('Web server exited'); })]);
  const browser = await chromium.launch({
    args: [...(renderer === 'software' ? SOFTWARE_ARGS : []), ...PERSON_ARGS],
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}),
  });
  const rows = [];
  fs.mkdirSync(path.dirname(resultFile), { recursive: true });
  try {
    const origin = `http://127.0.0.1:${port}`;
    const probe = await browser.newPage();
    const gpu = await probe.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        renderer: gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'no WebGL2',
        maxTextureSize: gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 0,
        cores: navigator.hardwareConcurrency,
      };
    });
    await probe.close();
    const software = /swiftshader|llvmpipe|software|basic render/i.test(gpu.renderer);
    if (renderer === 'software' && !software) {
      throw new Error(`Asked for software rendering but WebGL reports "${gpu.renderer}".`);
    }
    console.log(`WebGL renderer: ${gpu.renderer}`);
    console.log(`max texture ${gpu.maxTextureSize}, ${cores} cores, load ${load.toFixed(1)}, ${iterations} iterations (first is cold)\n`);

    const pad = (value, width) => String(value ?? '-').padStart(width);
    const ms = value => value === null || value === undefined ? '-' : value >= 100 ? value.toFixed(0) : value.toFixed(1);
    console.log('file'.padEnd(28) + pad('MB', 6) + pad('cold px', 9) + pad('first px', 9) + pad('full', 8)
      + pad('zoom', 8) + pad('p95', 7) + pad('pan', 7) + pad('p95', 7) + pad('display', 9));
    for (const entry of entries) {
      const runs = await measureFile(browser, origin, entry);
      const row = { ...summarize(entry, runs), runs };
      rows.push(row);
      console.log(entry.name.slice(0, 27).padEnd(28) + pad(row.mb.toFixed(0), 6) + pad(ms(row.cold.firstPixel), 9)
        + pad(ms(row.warm.firstPixel), 9) + pad(ms(row.warm.fullLoad), 8) + pad(ms(row.warm.zoomFrame), 8)
        + pad(ms(row.warm.zoomFrameP95), 7) + pad(ms(row.warm.panFrame), 7) + pad(ms(row.warm.panFrameP95), 7)
        + pad(ms(row.warm.display), 9) + (row.webgl ? '' : '  (no WebGL canvas)'));
      fs.writeFileSync(resultFile, JSON.stringify({ renderer: gpu, software, load, cores, iterations, rows }, null, 2));
    }
    console.log(`\nAll times in ms. Warm values are medians of iterations 2..${iterations}. Detail: ${resultFile}`);
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch(error => { console.error(error); process.exit(1); });
