import { build } from 'esbuild';
import sveltePlugin from './svelte-plugin.cjs';
import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const { patchHyparquetEncoding } = createRequire(import.meta.url)('../esbuild-hyparquet-patch.js');

const jetbrains = process.argv.includes('--jetbrains');
const outputDirectory = jetbrains ? 'jetbrains/build/viewer-resources/viewers/image' : 'web-dist';
const mediaDirectory = `${outputDirectory}/media`;

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(`${mediaDirectory}/wasm`, { recursive: true });

const browserBuild = {
  bundle: true,
  plugins: [sveltePlugin()],
  conditions: ['browser'],
  minify: true,
  platform: 'browser',
  target: 'es2020',
  sourcemap: false,
  logLevel: 'info',
};

await Promise.all([
  build({
    ...browserBuild,
    entryPoints: [jetbrains ? 'jetbrains/viewer.js' : 'web/browser-host.ts'],
    define: { __JETBRAINS_BUILD__: String(jetbrains) },
    outfile: `${outputDirectory}/browserHost.bundle.js`,
    format: 'iife',
  }),
  build({
    ...browserBuild,
    entryPoints: ['media/imagePreview.ts'],
    outdir: mediaDirectory,
    entryNames: 'imagePreview.bundle',
    chunkNames: 'chunks/[name]-[hash]',
    format: 'esm',
    splitting: true,
  }),
  // The Cells panel draws masks and reads cell tables in these workers.
  build({ ...browserBuild, entryPoints: ['media/xenium-tile-worker.ts'], outfile: `${mediaDirectory}/xeniumTileWorker.bundle.js`, format: 'esm' }),
  build({ ...browserBuild, entryPoints: ['media/xenium-cells-worker.ts'], outfile: `${mediaDirectory}/xeniumCellsWorker.bundle.js`, format: 'esm', plugins: [...browserBuild.plugins, patchHyparquetEncoding()] }),
  build({ ...browserBuild, entryPoints: ['media/barcode-worker.ts'], outfile: `${mediaDirectory}/barcodeWorker.bundle.js`, format: 'esm' }),
  build({ ...browserBuild, entryPoints: ['media/decode-worker.ts'], outfile: `${mediaDirectory}/decodeWorker.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/png-decode-worker.ts'], outfile: `${mediaDirectory}/pngDecodeWorker.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/layered-decode-worker.ts'], outfile: `${mediaDirectory}/layeredDecodeWorker.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/layered-preview-fallback.ts'], outfile: `${mediaDirectory}/layeredPreviewFallback.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/layer-document-writer-entry.ts'], outfile: `${mediaDirectory}/layerDocumentWriter.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/imagej-roi-entry.ts'], outfile: `${mediaDirectory}/imagejRoi.bundle.js`, format: 'esm' }),
  build({ ...browserBuild, entryPoints: ['media/strip-decode-worker.ts'], outfile: `${mediaDirectory}/stripDecodeWorker.bundle.js`, format: 'esm' }),
  build({ ...browserBuild, entryPoints: ['media/fast-raw-worker.ts'], define: { 'import.meta.url': 'self.location.href' }, outfile: `${mediaDirectory}/fastRawWorker.bundle.js`, format: 'iife' }),
  build({
    ...browserBuild,
    entryPoints: ['media/layer-compositor-worker.ts'],
    outfile: `${mediaDirectory}/layerCompositorWorker.bundle.js`,
    format: 'iife',
    supported: { 'import-meta': false },
    logOverride: { 'empty-import-meta': 'silent' },
  }),
]);

// Host-specific resources are selected at build time. The IDE shares
// the web entry markup and worker bundles while staying fully offline.
const template = await readFile('web/index.html', 'utf8');
const parts = template.split('<!-- website-only -->');
const html = parts.shift() + parts.map(part => {
  const [site, viewer] = part.split('<!-- end-website-only -->');
  if (viewer === undefined) throw new Error('Unclosed website-only block');
  return jetbrains ? viewer : site + viewer;
}).join('');
if (jetbrains && /https?:\/\//.test(html)) throw new Error('External link in embedded viewer markup');
const websiteFiles = ['guide.html', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml', 'plausible-init.js', 'og.png'];
await Promise.all([
  writeFile(`${outputDirectory}/index.html`, html),
  ...(jetbrains ? [] : websiteFiles.map(name => cp(`web/${name}`, `${outputDirectory}/${name}`))),
  cp('web/vendor-assets.js', `${outputDirectory}/vendor-assets.js`),
  cp('web/website.css', `${outputDirectory}/website.css`),
  cp('icon.png', `${outputDirectory}/icon.png`),
  cp('media/imagePreview.css', `${mediaDirectory}/imagePreview.css`),
  cp('media/geotiff.min.js', `${mediaDirectory}/geotiff.min.js`),
	cp('media/pako.min.js', `${mediaDirectory}/pako.min.js`),
	cp('media/upng.min.js', `${mediaDirectory}/upng.min.js`),
	cp('media/parse-exr.js', `${mediaDirectory}/parse-exr.js`),
  cp('media/loading.svg', `${mediaDirectory}/loading.svg`),
  cp('media/loading-dark.svg', `${mediaDirectory}/loading-dark.svg`),
  cp('media/loading-hc.svg', `${mediaDirectory}/loading-hc.svg`),
  cp('media/wasm', `${mediaDirectory}/wasm`, { recursive: true }),
  cp('node_modules/tapirscan/wasm/medium.wasm', `${mediaDirectory}/wasm/tapirscan-medium.wasm`),
]);

for (const [, asset] of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
  await access(`${outputDirectory}/${asset}`);
}

console.log(`Viewer built in ${outputDirectory}/`);
