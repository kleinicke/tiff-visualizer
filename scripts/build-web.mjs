import { build, transform } from 'esbuild';
import sveltePlugin from './svelte-plugin.cjs';
import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const { patchHyparquetEncoding } = createRequire(import.meta.url)('../esbuild-hyparquet-patch.js');

async function prerenderApp() {
  const outfile = `${outputDirectory}/.prerender-app.mjs`;
  await build({
    entryPoints: ['web/App.svelte'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'warning',
    plugins: [{
      name: 'svelte-server',
      setup(pluginBuild) {
        pluginBuild.onLoad({ filter: /\.svelte$/ }, async args => ({
          contents: compile(await readFile(args.path, 'utf8'), { filename: args.path, generate: 'server', css: 'external', dev: false }).js.code,
          loader: 'js',
        }));
      },
    }],
  });
  try {
    const { default: App } = await import(pathToFileURL(resolve(outfile)).href);
    return render(App).body;
  } finally {
    await rm(outfile, { force: true });
  }
}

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
    // Every IDE editor has its own origin. Opening a local file pays for
    // the entire static module graph over loopback each time. Assemble the
    // IDE viewer in one request. Keep optional web features lazy on the site.
    splitting: !jetbrains,
  }),
  // The Cells panel draws masks and reads cell tables in these workers.
  build({ ...browserBuild, entryPoints: ['media/xenium-tile-worker.ts'], outfile: `${mediaDirectory}/xeniumTileWorker.bundle.js`, format: 'esm' }),
  build({ ...browserBuild, entryPoints: ['media/xenium-cells-worker.ts'], outfile: `${mediaDirectory}/xeniumCellsWorker.bundle.js`, format: 'esm', plugins: [...browserBuild.plugins, patchHyparquetEncoding()] }),
  build({ ...browserBuild, entryPoints: ['media/barcode-worker.ts'], outfile: `${mediaDirectory}/barcodeWorker.bundle.js`, format: 'esm' }),
  build({ ...browserBuild, entryPoints: ['media/decode-worker.ts'], outfile: `${mediaDirectory}/decodeWorker.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/png-decode-worker.ts'], outfile: `${mediaDirectory}/pngDecodeWorker.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/layered-decode-worker.ts'], outfile: `${mediaDirectory}/layeredDecodeWorker.bundle.js`, format: 'esm' }),
	build({ ...browserBuild, entryPoints: ['media/camera-raw-worker.ts'], outfile: `${mediaDirectory}/cameraRawWorker.bundle.js`, format: 'esm' }),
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
// The website's page shell (toolbar, drop zone, examples) is static Svelte
// markup. Rendered here, it paints as soon as the stylesheets arrive instead
// of after browserHost.bundle.js has downloaded and run; browser-host.ts then
// hydrates it. The IDE build mounts its own small component as before.
const shell = jetbrains ? '' : await prerenderApp();
const page = jetbrains ? html : html.replace(/(<body\b[^>]*)>/, (_, open) => `${open} data-prerendered="app">${shell}`);
const websiteFiles = ['guide.html', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml', 'plausible-init.js', 'og.png', 'og.jpg'];
// og.jpg is the 1200x630 link preview (120 KB); link-preview crawlers such as
// WhatsApp skip large images, and og.png is 1.5 MB. og.png stays as the
// standalone suite's PNG-by-URL fixture.
await Promise.all([
  ...(jetbrains ? [] : websiteFiles.map(name => cp(`web/${name}`, `${outputDirectory}/${name}`))),
  cp('web/vendor-assets.js', `${outputDirectory}/vendor-assets.js`),
  cp('web/website.css', `${outputDirectory}/website.css`),
  cp('icon.png', `${outputDirectory}/icon.png`),
  cp('media/imagePreview.css', `${mediaDirectory}/imagePreview.css`),
  cp('media/geotiff.min.js', `${mediaDirectory}/geotiff.min.js`),
	cp('media/pako.min.js', `${mediaDirectory}/pako.min.js`),
  cp('media/loading.svg', `${mediaDirectory}/loading.svg`),
  cp('media/loading-dark.svg', `${mediaDirectory}/loading-dark.svg`),
  cp('media/loading-hc.svg', `${mediaDirectory}/loading-hc.svg`),
  cp('media/wasm', `${mediaDirectory}/wasm`, { recursive: true }),
]);
// After the folder copy: a compiled tree already holds this file in
// media/wasm, and two copies writing it at once failed CI with ENOENT on chmod.
await cp('node_modules/tapirscan/wasm/scan.wasm', `${mediaDirectory}/wasm/tapirscan.wasm`);

// One stylesheet instead of four: each was a render-blocking request, two of
// them under 1 KB. Concatenated in document order, inside media/ so the
// relative url()s of imagePreview.css still resolve.
const stylesheets = [...page.matchAll(/^\s*<link rel="stylesheet" href="\.\/([^"]+)">\n/gm)].map(match => match[1]);
const css = await Promise.all(stylesheets.map(file => readFile(`${outputDirectory}/${file}`, 'utf8')));
stylesheets.forEach((file, index) => {
  if (!file.startsWith('media/') && /url\(/.test(css[index])) {
    throw new Error(`${file} uses url(); merging it into media/viewer.css would break its relative paths`);
  }
});
// Minified because it is render-blocking. No targets: syntax stays as
// written, only whitespace and comments go (about a third of the bytes).
const viewerCss = await transform(css.join('\n'), { loader: 'css', minify: true });
await writeFile(`${mediaDirectory}/viewer.css`, viewerCss.code);
let merged = false;
const finalPage = page.replace(/^\s*<link rel="stylesheet" href="\.\/[^"]+">\n/gm, line => {
  if (merged) return '';
  merged = true;
  return line.replace(/href="[^"]+"/, 'href="./media/viewer.css"');
});
await writeFile(`${outputDirectory}/index.html`, finalPage);

for (const [, asset] of finalPage.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
  await access(`${outputDirectory}/${asset}`);
}

console.log(`Viewer built in ${outputDirectory}/`);
