const { build: esbuild, context } = require('esbuild');
const sveltePlugin = require('./scripts/svelte-plugin.cjs');
const { patchHyparquetEncoding } = require('./esbuild-hyparquet-patch.js');
async function build(config) {
  if (isWatch) {
    const ctx = await context(config);
    await ctx.watch();
  } else {
    await esbuild(config);
  }
}
const fs = require('fs');
const path = require('path');

const isWatch = process.argv.includes('--watch');
// An older tapirscan installs successfully but has a different WASM layout.
// Check the actual export before removing the last build or writing any
// bundles. Otherwise F5 can launch a new extension with old decode workers.
let scanWasm;
try {
  scanWasm = require.resolve('tapirscan/wasm/scan.wasm');
} catch (error) {
  console.error('Cannot find tapirscan/wasm/scan.wasm. Run npm ci in tiff-visualizer after switching revisions, then build again.');
  throw error;
}
if (process.argv.includes('--clean')) {
  require('rimraf').rimrafSync(path.join(__dirname, 'out'));
}
fs.rmSync(path.join(__dirname, 'media', 'chunks'), { recursive: true, force: true });

// Build extension for Node.js (desktop)
const extensionBuildOptions = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  platform: 'node',
  target: 'node16',
  external: ['vscode'],
  sourcemap: true,
};

// Build extension for browser (web)
const extensionWebBuildOptions = require('./scripts/extension-web-build.cjs');

// Build AppStateManager separately for testing
const appStateManagerBuildOptions = {
  entryPoints: ['src/imagePreview/appStateManager.ts'],
  bundle: true,
  outfile: 'out/src/imagePreview/appStateManager.js',
  platform: 'node',
  target: 'node16',
  external: ['vscode'],
  sourcemap: true,
  format: 'cjs'
};

// A processor family is a dynamic import whose chunk statically imports
// further chunks, so a fresh webview fetched them one level at a time. Record
// each lazily imported module's chunk closure; the host lists the opened
// format's closure as modulepreload links so all of it is fetched at once.
const modulePreloadMapPlugin = {
  name: 'module-preload-map',
  setup(pluginBuild) {
    pluginBuild.onEnd(async result => {
      const outputs = result.metafile?.outputs;
      if (!outputs) { return; }
      const closure = (file, seen = new Set()) => {
        if (seen.has(file) || !outputs[file]) { return seen; }
        seen.add(file);
        for (const entry of outputs[file].imports) {
          if (entry.kind === 'import-statement') { closure(entry.path, seen); }
        }
        return seen;
      };
      const relative = file => path.relative('media', file).split(path.sep).join('/');
      const map = {};
      for (const [file, output] of Object.entries(outputs)) {
        if (!file.endsWith('.js')) { continue; }
        if (output.entryPoint === 'media/imagePreview.ts') {
          map[''] = [...closure(file)].filter(name => name !== file).map(relative);
          for (const entry of output.imports) {
            if (entry.kind !== 'dynamic-import' || !outputs[entry.path]?.entryPoint) { continue; }
            const name = path.basename(outputs[entry.path].entryPoint).replace(/\.[^.]+$/, '');
            map[name] = [...closure(entry.path)].map(relative);
          }
        }
      }
      if (!isWatch && !result.errors.length) {
        const { bundleStartup } = require('./scripts/bundle-startup.cjs');
        await bundleStartup(outputs, map, path.join(__dirname, 'media'));
      }
      fs.mkdirSync(path.join(__dirname, 'media', 'chunks'), { recursive: true });
      fs.writeFileSync(path.join(__dirname, 'media', 'chunks', 'preload.json'), JSON.stringify(map));
    });
  },
};

// Build webview scripts
const webviewBuildOptions = {
  plugins: [sveltePlugin(), modulePreloadMapPlugin],
  metafile: true,
  conditions: ['browser'],
  entryPoints: ['media/imagePreview.ts'],
  bundle: true,
  outdir: 'media',
  entryNames: 'imagePreview.bundle',
  chunkNames: 'chunks/[name]-[hash]',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  splitting: true,
  minify: !isWatch,
};

const xeniumViewerBuildOptions = {
  plugins: [sveltePlugin()],
  conditions: ['browser'],
  entryPoints: ['media/xenium-viewer.ts'],
  bundle: true,
  outdir: 'media',
  entryNames: 'xeniumViewer.bundle',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const xeniumCellsWorkerBuildOptions = {
  entryPoints: ['media/xenium-cells-worker.ts'],
  bundle: true,
  outfile: 'media/xeniumCellsWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  plugins: [patchHyparquetEncoding()],
  minify: !isWatch,
};

const xeniumTileWorkerBuildOptions = {
  entryPoints: ['media/xenium-tile-worker.ts'],
  bundle: true,
  outfile: 'media/xeniumTileWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

// Barcode scanner worker, fetched only once scanning is switched on.
const barcodeWorkerBuildOptions = {
  entryPoints: ['media/barcode-worker.ts'],
  bundle: true,
  outfile: 'media/barcodeWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

// Build the decode worker (runs format decoders off the webview UI thread).
// ESM preserves import.meta.url used by bundled WASM/worker dependencies.
const decodeWorkerBuildOptions = {
  entryPoints: ['media/decode-worker.ts'],
  bundle: true,
  outfile: 'media/decodeWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const pngDecodeWorkerBuildOptions = {
  entryPoints: ['media/png-decode-worker.ts'],
  bundle: true,
  outfile: 'media/pngDecodeWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const layeredDecodeWorkerBuildOptions = {
  entryPoints: ['media/layered-decode-worker.ts'],
  bundle: true,
  outfile: 'media/layeredDecodeWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const cameraRawWorkerBuildOptions = {
  entryPoints: ['media/camera-raw-worker.ts'],
  bundle: true,
  outfile: 'media/cameraRawWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const layeredPreviewFallbackBuildOptions = {
  entryPoints: ['media/layered-preview-fallback.ts'],
  bundle: true,
  outfile: 'media/layeredPreviewFallback.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const layerDocumentWriterBuildOptions = {
  entryPoints: ['media/layer-document-writer-entry.ts'],
  bundle: true,
  outfile: 'media/layerDocumentWriter.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const imagejRoiBuildOptions = {
  entryPoints: ['media/imagej-roi-entry.ts'],
  bundle: true,
  outfile: 'media/imagejRoi.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

// Pool member for parallel TIFF strip decoding. Bundled separately (rather than
// reusing decodeWorker) because the pool spawns N of these and each one
// instantiates its own WASM module; keeping it minimal keeps that cost down.
const stripDecodeWorkerBuildOptions = {
  entryPoints: ['media/strip-decode-worker.ts'],
  bundle: true,
  outfile: 'media/stripDecodeWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
  minify: !isWatch,
};

const fastRawWorkerBuildOptions = {
  entryPoints: ['media/fast-raw-worker.ts'],
  // Classic worker. initSync receives a compiled module, never a relative URL.
  define: { 'import.meta.url': 'self.location.href' },
  bundle: true,
  outfile: 'media/fastRawWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'iife',
  minify: !isWatch,
};

// Dedicated editable-layer compositor worker. Keeping this separate from the
// decode worker prevents a long document decode from delaying layer gestures.
const layerCompositorWorkerBuildOptions = {
  entryPoints: ['media/layer-compositor-worker.ts'],
  bundle: true,
  outfile: 'media/layerCompositorWorker.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  // This worker is loaded from a Blob URL. Classic workers remain available
  // on VS Code's opaque webview origins where module Blob workers are blocked.
  // WASM bytes are explicitly transferred by the client, so the generated
  // glue's import.meta URL fallback is neither needed nor executed.
  format: 'iife',
  supported: { 'import-meta': false },
  logOverride: { 'empty-import-meta': 'silent' },
  minify: !isWatch,
};

// Build the comparison panel webview script (classic script, no imports/exports).
const comparisonPanelBuildOptions = {
  plugins: [sveltePlugin()],
  conditions: ['browser'],
  entryPoints: ['media/comparisonPanel.ts'],
  bundle: true,
  outfile: 'media/comparisonPanel.bundle.js',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'iife',
  minify: !isWatch,
};

// Compile each media module individually (no bundling) to out/media/ so
// Node-based tests under test/ can `import` them directly without pulling in
// the browser-bundled versions.
function findMediaTsFiles(dir) {
  let files = [];
  if (fs.existsSync(dir)) {
    const items = fs.readdirSync(dir);
    for (const item of items) {
      const fullPath = path.join(dir, item);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        files = files.concat(findMediaTsFiles(fullPath));
      } else if (item.endsWith('.ts')) {
        files.push(fullPath);
      }
    }
  }
  return files;
}

const mediaModuleTsFiles = [
  ...findMediaTsFiles('media/modules'),
  'media/imagePreview.ts',
  'media/xenium-viewer.ts',
  'media/xenium-tile-worker.ts',
  'media/xenium-cells-worker.ts',
  'media/decode-worker.ts',
  'media/png-decode-worker.ts',
  'media/layered-decode-worker.ts',
  'media/layered-preview-fallback.ts',
  'media/layer-document-writer-entry.ts',
  'media/imagej-roi-entry.ts',
  'media/strip-decode-worker.ts',
  'media/fast-raw-worker.ts',
  'media/layer-compositor-worker.ts',
  'media/comparisonPanel.ts',
];

// The shared modules that those files import at run time, for the same tests.
const sharedModulesBuildOptions = {
  entryPoints: ['shared/display-settings.ts', 'shared/viewer-settings.ts'],
  bundle: false,
  outdir: 'out/shared',
  platform: 'neutral',
  target: 'es2020',
  format: 'esm',
};

const mediaModulesBuildOptions = {
  entryPoints: mediaModuleTsFiles,
  bundle: false,
  outdir: 'out/media',
  outbase: 'media',
  platform: 'browser',
  target: 'es2020',
  sourcemap: true,
  format: 'esm',
};

// Build tests if they exist
const testBuildOptions = {
  entryPoints: [],
  bundle: true,
  outdir: 'out/test',
  platform: 'node',
  target: 'node16',
  external: [
    'vscode',
    'assert',
    'mocha',
    'chai',
    'vscode-extension-tester',
    'selenium-webdriver',
    'keytar',
    '@aws-sdk/client-s3',
    'monocart-coverage-reports',
    'unzipper',
    'c8'
  ],
  sourcemap: true,
  format: 'cjs'
};

// Find test files recursively
function findTestFiles(dir) {
  let testFiles = [];
  if (fs.existsSync(dir)) {
    const items = fs.readdirSync(dir);
    for (const item of items) {
      const fullPath = path.join(dir, item);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        testFiles = testFiles.concat(findTestFiles(fullPath));
      } else if (item.endsWith('.test.ts')) {
        testFiles.push(fullPath);
      }
    }
  }
  return testFiles;
}

const testFiles = findTestFiles('test');
if (testFiles.length > 0) {
  testBuildOptions.entryPoints = testFiles;
  console.log('Found test files:', testFiles);
}

function copyMediaAssets() {
  // Mirror the wasm-pack output into out/media/wasm.
  //
  // The webview runs the esbuild bundles, which inline the glue, so it does
  // not need this. The Node-based tests do: they import the tsc/esbuild output
  // under out/media/modules/, where `tiff-wasm-wrapper.js`'s static import of
  // '../wasm/tiff-wasm.js' resolves to out/media/wasm/tiff-wasm.js. Without
  // the copy that import is an unresolved-module error at load time.
  const wasmSrcDir = path.join(__dirname, 'media/wasm');
  const wasmDstDir = path.join(__dirname, 'out/media/wasm');
  if (fs.existsSync(wasmSrcDir)) {
    fs.mkdirSync(wasmDstDir, { recursive: true });
    for (const name of fs.readdirSync(wasmSrcDir)) {
      fs.copyFileSync(path.join(wasmSrcDir, name), path.join(wasmDstDir, name));
    }
    console.log('Copied media/wasm ->', path.relative(__dirname, wasmDstDir));
  } else {
    console.warn('WARNING: media/wasm not found; run `npm run build:wasm` first');
  }
}

async function buildAll() {
  try {
    // Copy required media assets from node_modules
    copyMediaAssets();

    // Build extension for Node.js
    await build(extensionBuildOptions);
    await build({
      ...extensionBuildOptions,
      entryPoints: ['src/imagePreview/raw-preview-worker.ts'],
      outfile: 'out/raw-preview-worker.mjs',
      format: 'esm',
    });
    console.log('Extension (Node.js) built successfully');

    // Build extension for browser
    await build(extensionWebBuildOptions);
    console.log('Extension (Web) built successfully');

    // Build AppStateManager separately for testing
    await build(appStateManagerBuildOptions);
    console.log('AppStateManager built successfully');

    // Build webview scripts
    await build(webviewBuildOptions);
    console.log('Webview scripts built successfully');

    await build(xeniumViewerBuildOptions);
    console.log('Xenium viewer built successfully');

    await build(xeniumTileWorkerBuildOptions);
    console.log('Xenium tile worker built successfully');

    await build(xeniumCellsWorkerBuildOptions);
    console.log('Xenium cells worker built successfully');

    await build(barcodeWorkerBuildOptions);
    fs.copyFileSync(scanWasm, path.join(__dirname, 'media/wasm/tapirscan.wasm'));
    // Copied by builds before Tapirscan 2; git ignores it, but a package would not.
    fs.rmSync(path.join(__dirname, 'media/wasm/tapirscan-medium.wasm'), { force: true });
    console.log('Barcode worker built successfully');

    // Build decode worker
    await build(decodeWorkerBuildOptions);
    console.log('Decode worker built successfully');

    await build(pngDecodeWorkerBuildOptions);
    console.log('PNG decode worker built successfully');

    await build(layeredDecodeWorkerBuildOptions);
    console.log('Layered decode worker built successfully');

    await build(cameraRawWorkerBuildOptions);
    console.log('Camera raw worker built successfully');

    await build(layeredPreviewFallbackBuildOptions);
    console.log('Layered preview fallback built successfully');

    await build(layerDocumentWriterBuildOptions);
    console.log('Layer document writer built successfully');

    await build(imagejRoiBuildOptions);
    console.log('ImageJ ROI bundle built successfully');

    await build(stripDecodeWorkerBuildOptions);
    console.log('Strip decode worker built successfully');

    await build(fastRawWorkerBuildOptions);
    console.log('Fast raw worker built successfully');

    await build(layerCompositorWorkerBuildOptions);
    console.log('Layer compositor worker built successfully');

    // Build comparison panel webview script
    await build(comparisonPanelBuildOptions);
    console.log('Comparison panel built successfully');

    // Compile individual media modules (unbundled) for Node-based tests
    await build(mediaModulesBuildOptions);
    await build(sharedModulesBuildOptions);
    // Mark the output as ESM so Node doesn't have to sniff/reparse each file
    fs.writeFileSync(path.join(__dirname, 'out/media/package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n');
    console.log('Media modules (unbundled) built successfully');

    // Build tests if they exist
    if (testBuildOptions.entryPoints.length > 0) {
      await build(testBuildOptions);
      console.log('Tests built successfully');
    }
  } catch (error) {
    console.error('Build failed:', error);
    process.exit(1);
  }
}

buildAll();
