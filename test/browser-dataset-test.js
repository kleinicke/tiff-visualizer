const assert = require('assert');
const fs = require('fs');
const { buildSync } = require('esbuild');

const bundle = buildSync({
  entryPoints: ['web/browser-dataset.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const loaded = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, require);
const { createDicomFrameDataset, createOmeDataset, findDatasetPlane, positionOfFrame } = loaded.exports;

const urlBundle = buildSync({
  entryPoints: ['src/util/remoteImageUrl.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const loadedUrl = { exports: {} };
new Function('module', 'exports', 'require', urlBundle.outputFiles[0].text)(loadedUrl, loadedUrl.exports, require);
const { normalizeRemoteImageUrl } = loadedUrl.exports;

const historyBundle = buildSync({
  entryPoints: ['src/util/urlHistory.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const loadedHistory = { exports: {} };
new Function('module', 'exports', 'require', historyBundle.outputFiles[0].text)(loadedHistory, loadedHistory.exports, require);
const { normalizeUrlHistory, rememberUrl, UrlHistoryCursor } = loadedHistory.exports;

const encodedImageUrl = 'https%3A%2F%2Fdata.source.coop%2Ftge-labs%2Faef%2Fv1%2Fannual%2F2017%2F10N%2Fx1a7tdgjoh7rfvkxc-0000008192-0000000000.tiff&mode=single&bands=1&zoom=12.09&lat=35.231944&lon=-120.68416';
assert.equal(
  normalizeRemoteImageUrl(encodedImageUrl),
  'https://data.source.coop/tge-labs/aef/v1/annual/2017/10N/x1a7tdgjoh7rfvkxc-0000008192-0000000000.tiff',
  'encoded image URLs should be decoded without the source viewer state',
);

assert.deepEqual(
  normalizeUrlHistory(['https://a.test/one.tif', 12, '', 'https://a.test/two.tif', 'https://a.test/one.tif']),
  ['https://a.test/two.tif', 'https://a.test/one.tif'],
  'URL history should discard invalid rows and move duplicates to the newest position',
);
assert.deepEqual(
  rememberUrl(['https://a.test/one.tif', 'https://a.test/two.tif'], 'https://a.test/three.tif', 2),
  ['https://a.test/two.tif', 'https://a.test/three.tif'],
  'URL history should retain only its newest configured entries',
);
const historyCursor = new UrlHistoryCursor(['one', 'two']);
assert.equal(historyCursor.previous('unfinished'), 'two');
assert.equal(historyCursor.previous('ignored while traversing'), 'one');
assert.equal(historyCursor.next(), 'two');
assert.equal(historyCursor.next(), 'unfinished', 'Down past the newest URL should restore the original draft');
assert.equal(historyCursor.next(), null);
assert.equal(
  normalizeRemoteImageUrl('https://example.com/image.tif?token=abc&part=1'),
  'https://example.com/image.tif?token=abc&part=1',
  'ordinary image URL query parameters must be preserved',
);
const escapedSentinelUrl = 'https%3A%2F%2Fsentinel-cogs.s3.us-west-2.amazonaws.com%2Fsentinel-s2-l2a-cogs%2F32%2FU%2FQD%2F2023%2F6%2FS2A\\_32UQD\\_20230612\\_0\\_L2A%2FB01.tif&mode=single&bands=1';
assert.equal(
  normalizeRemoteImageUrl(escapedSentinelUrl),
  'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/32/U/QD/2023/6/S2A_32UQD_20230612_0_L2A/B01.tif',
  'Markdown-escaped underscores should not turn into path separators',
);

const dicom = createDicomFrameDataset({ name: 'volume.dcm', url: 'blob:volume' }, 3);
assert.ok(dicom, 'multi-frame DICOM should create a browser dataset');
assert.equal(dicom.series[0].planes.length, 3);
assert.deepEqual(dicom.series[0].planes.map(plane => plane.frameIndex), [0, 1, 2]);
assert.equal(findDatasetPlane(dicom, 0, { frame: 2 }).plane.frameIndex, 2);
assert.equal(createDicomFrameDataset({ name: 'single.dcm', url: 'blob:single' }, 1), null);

const groupedDicom = createDicomFrameDataset(
  { name: 'combined.dcm', url: 'blob:combined' },
  5,
  ['Series 4', 'Series 4', 'Series 6', 'Series 6', 'Series 6'],
);
assert.ok(groupedDicom, 'labeled multi-frame DICOM should create a browser dataset');
assert.deepEqual(groupedDicom.series.map(series => series.label), ['Series 4', 'Series 6']);
assert.deepEqual(groupedDicom.series.map(series => series.planes.length), [2, 3]);
assert.deepEqual(groupedDicom.series[1].planes.map(plane => plane.frameIndex), [2, 3, 4]);
assert.equal(findDatasetPlane(groupedDicom, 1, { frame: 1 }).plane.frameIndex, 3);

// Enhanced DICOM: stored frames 0-4 are two segments, slices out of order.
const segmented = createDicomFrameDataset({ name: 'seg.dcm', url: 'blob:seg' }, 5, undefined, {
  groups: ['1: Liver', '2: Tumor'],
  frames: [[1, 1, 0], [0, 2, 0], [0, 0, 0], [0, 1, 0], [1, 0, 0]],
});
assert.deepEqual(segmented.series.map(series => series.label), ['1: Liver', '2: Tumor']);
assert.deepEqual(segmented.series[0].axes.map(axis => [axis.label, axis.size]), [['Slice', 3]]);
assert.deepEqual([0, 1, 2].map(z => findDatasetPlane(segmented, 0, { z }).plane.frameIndex), [2, 3, 1]);
assert.deepEqual(positionOfFrame(segmented.series, 0), { seriesIndex: 1, coordinates: { z: 1, t: 0 } });
const cine = createDicomFrameDataset({ name: 'cine.dcm', url: 'blob:cine' }, 2, undefined, {
  groups: [''], frames: [[0, 0, 1], [0, 0, 0]], repeat: 'b-value', repeatValues: ['0', '1000'],
});
assert.deepEqual(cine.series[0].axes, [{ key: 't', label: 'b-value', size: 2, valueLabels: ['0', '1000'] }]);
assert.equal(createDicomFrameDataset({ name: 'v.dcm', url: 'blob:v' }, 3, undefined, { groups: [''], frames: [[0, 0, 0]] }).series[0].axes[0].key,
  'frame', 'a layout that does not cover the frames is ignored');

const ome = createOmeDataset({
  uuid: 'dataset-1',
  currentPageIndex: 0,
  series: [{
    imageId: 'Image:0',
    imageName: 'Z stack',
    sizeC: 1,
    sizeZ: 2,
    sizeT: 1,
    planes: [
      { fileName: 'z0.tif', c: 0, z: 0, t: 0, ifd: 0 },
      { fileName: 'z1.tif', c: 0, z: 1, t: 0, ifd: 0 },
    ],
  }],
}, [
  { name: 'z0.tif', url: 'blob:z0' },
  { name: 'z1.tif', url: 'blob:z1' },
], { name: 'z0.tif', url: 'blob:z0' });
assert.ok(ome, 'selected OME files should create a browser dataset');
assert.equal(findDatasetPlane(ome.manifest, 0, { c: 0, z: 1, t: 0 }).plane.src, 'blob:z1');

const html = fs.readFileSync('web/index.html', 'utf8') + fs.readFileSync('web/App.svelte', 'utf8') + fs.readFileSync('web/ViewerChrome.svelte', 'utf8');
const tabs = fs.readFileSync('web/ImageTabs.svelte', 'utf8');
const css = fs.readFileSync('web/website.css', 'utf8');
const host = fs.readFileSync('web/browser-host.ts', 'utf8');
const netlify = fs.readFileSync('netlify.toml', 'utf8');
const imagePreview = fs.readFileSync('media/imagePreview.ts', 'utf8');
const extensionPreview = fs.readFileSync('src/imagePreview/imagePreview.ts', 'utf8');
const imagePreviewCss = fs.readFileSync('media/imagePreview.css', 'utf8');
const commands = fs.readFileSync('src/imagePreview/commands.ts', 'utf8');
const zoomController = fs.readFileSync('media/modules/zoom-controller.ts', 'utf8');
const webVendorAssets = fs.readFileSync('web/vendor-assets.js', 'utf8');
const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));
assert.match(html, /class="web-drop-zone"/, 'the empty state should be centered on a large drop target');
assert.doesNotMatch(html, /data-web-action="close-control"/, 'display popovers should not need a close button');
assert.match(css, /> canvas:not\(\.scale-to-fit\)[\s\S]*?max-height: none !important/, 'zoomed canvases must not retain fit-mode height limits');
assert.match(css, /> canvas:not\(\.scale-to-fit\)[\s\S]*?flex: none;[\s\S]*?max-width: none !important/, 'zoomed canvases must not be flex-shrunk back to the viewport');
assert.match(css, /body\.web-app\s*\{[\s\S]*?margin:\s*0;[\s\S]*?overflow:\s*hidden;/, 'fit mode must not create page scrollbars from browser body defaults');
assert.match(css, /html:has\(\.web-app\.web-has-image\.web-image-zoomed\) \{ overflow: auto; \}/, 'explicit zoom must pan the document, matching the shared zoom controller');
assert.match(css, /:root\s*\{[^}]*--viewer-bottom-inset:\s*28px/, 'the website should reserve its fixed status bar');
assert.match(css, /html:not\(\.jetbrains-host, \.web-compare-pane\)\s*\{[^}]*--viewer-bottom-inset:\s*55px/, 'the narrow website should also reserve the separate legal line');
assert.match(css, /\.jetbrains-native-status\s*\{[^}]*--viewer-bottom-inset:\s*0px/, 'native status should release the web status bar space');
assert.match(css, /--context-menu-bottom-inset:\s*var\(--viewer-bottom-inset\)/, 'the context menu should share the host inset');
assert.match(css, /\.web-app \.dataset-overlay \{ top: 58px; \}/, 'dataset navigation should sit below the website toolbar');
assert.match(host, /!controlPopover\.contains\(target as Node\)/, 'display popovers should close after an outside click');
assert.match(host, /activeControlPopover === kind[\s\S]*?closeControlPopover\(\)/, 'clicking the active status control should close its popover');
assert.doesNotMatch(html, /"resourceUri":"welcome\.png"/, 'the overview should not start a placeholder decode');
assert.match(html, /data-web-command="tiffVisualizer\.openAsPointCloud"/, 'supported depth images should retain the point-cloud action');
assert.match(html, /<footer[^>]*web-status-bar[\s\S]*?data-status-action="options"[\s\S]*?data-status-action="layers"/, 'Options should be the first website status-bar action');
assert.match(html, /data-supported-formats/, 'the file-opening surface should expose its supported formats');
assert.match(html, /data-web-action="loading-log"/, 'the quiet More menu should expose the loading log');
assert.match(html, /<nav class="web-actions"[^>]*>[\s\S]*data-web-action="open-url"[\s\S]*<\/nav>/,
	'the URL opener should remain directly visible in the top toolbar');
// More carries Open URL only for phones with an image open, where the toolbar hides it (website.css).
assert.match(html, /<div class="web-more-menu"[^>]*>[\s\S]*class="web-more-open-url" data-web-action="open-url"/,
	'the phone-only URL opener in More should be marked so wide windows hide it');
assert.match(html, /id="web-url-dialog-input"[\s\S]*?Use ↑\/↓/, 'URL history should remain available while an image is open');
assert.doesNotMatch(host, /window\.prompt\('Open an image from a link'/, 'opening another URL should use the history-aware dialog');
assert.match(html, /id="web-image-tabs-shell"[^>]*hidden/, 'the toolbar should reserve its free space for open image tabs');
assert.match(html, /id="web-image-tabs-previous"[\s\S]*?id="web-image-tabs"[^>]*role="tablist"[\s\S]*?id="web-image-tabs-next"/, 'overflowing image tabs should have scroll controls on both sides');
assert.doesNotMatch(html, /id="web-file-summary"/, 'the current filename should not be repeated below the website title');
assert.match(host, /openEntries\(nextFiles\.map[\s\S]*?files\.push\(\.\.\.entries/, 'opening more files should add tabs instead of replacing the current collection');
assert.match(host, /new UrlHistoryCursor\(urlHistory\)/, 'the website URL field should retain draft-preserving history navigation');
assert.match(commands, /createInputBox\(\)/, 'the extension URL prompt should be one text field');
assert.doesNotMatch(commands, /createQuickPick<UrlQuickPickItem>/,
  'saved extension URLs must not be rendered as a selectable list');
assert.match(commands, /onDidAccept\(\(\) => finish\(input\.value\.trim\(\)/,
  'the extension must submit only the URL visibly present in its input field');
const urlHistoryKeys = packageJson.contributes.keybindings.filter(binding =>
  binding.command === 'tiffVisualizer.urlHistoryPrevious' || binding.command === 'tiffVisualizer.urlHistoryNext');
assert.deepEqual(urlHistoryKeys.map(binding => binding.key), ['up', 'down'],
  'the hidden extension URL history should be traversable with Up and Down');
assert.match(host, /resourceUri: canonicalUrl/, 'remote TIFFs should retain their HTTP URL for range-backed decoding');
assert.match(host, /detected\?\.hint === 'tiff'/,
  'remote TIFF routing should follow its header even when the URL has no TIFF suffix');
assert.match(host, /formatHint: entry\.formatHint/,
  'content-derived browser hints must reach the shared decoder router');
assert.match(commands, /probeImageHeader\(fetchImage, parsed\.toString\(\), probeController\.signal, \{ keepFullResponse: true \}\)/,
  'the extension URL command should identify content before choosing streaming or download');
assert.match(host, /switchTo\(firstNewIndex, false, true\)/, 'new images should explicitly start fitted to the whole scene');
assert.match(tabs, /class="web-image-tab-select"/, 'each open image should receive a selectable tab');
assert.match(host, /closeImageAt\(index, true\)/, 'image tabs should be individually closable');
assert.doesNotMatch(tabs, /\{#if [^}]*entries\.length > 1[^}]*\}[\s\S]*?class="web-image-tab-close"/, 'the final image tab should retain its close button');
assert.match(host, /case 'toggleImage':[\s\S]*?case 'jumpToCollectionIndex':[\s\S]*?click-only/, 'shared viewer navigation must not switch website image tabs');
assert.match(css, /\.web-image-tabs \{[\s\S]*?overflow-x:\s*auto;/, 'overflowing image tabs should remain horizontally scrollable');
assert.match(html, /id="web-log-panel"[^>]*role="dialog"/, 'loading timings should live in a separate diagnostics panel');
assert.match(host, /loadingLog\.push\(line\)/, 'viewer output should be retained for the page session');
assert.match(host, /type: 'switchToImage',[\s\S]*?loadStartTime: Date\.now\(\)/, 'website totals should start when an image begins opening');
assert.match(host, /formatOpenedImageLine\(message\.value\)/, 'the website log should pair timings with file attributes');
assert.match(host, /if \(loadingLogArmed\) appendLoadingLog\(message\.value\)/, 'the welcome-image timing should stay out of the user loading log');
assert.match(imagePreview, /case 'switchToImage':[\s\S]*?extensionLoadStartTime = Number\(message\.loadStartTime\)/, 'switched images should use their own total-time clock');
assert.match(imagePreview, /if \(_pendingZoomState\) \{\s*zoomController\.restoreState\(_pendingZoomState\)/, 'an explicit fit state must not fall back to a persisted numeric zoom');
assert.match(zoomController, /scale: storedState\.scale \?\? 'fit'/,
  'host state without zoom fields must still fit a tiled scene instead of collapsing it');
assert.match(imagePreview, /if \(tiffProcessor\.isProgressiveRemoteBase\) \{ return levels; \}/,
  'a metadata-only single-level remote TIFF must install the visible-tile scene');
assert.match(imagePreview, /if \(tiffProcessor\._pendingRenderData\) \{ updateTiffPageOverlay\(true\); \}/,
  'TIFF metadata should expose its loading UI before deferred pixel rendering');
assert.match(extensionPreview, /workers:\s*\{[\s\S]*?'decodeWorker\.bundle\.js': decodeWorkerUri\.toString\(\)/,
  'code-split webview modules should receive the canonical worker URL');
assert.match(extensionPreview, /const nativeFormat = isTiff \? undefined : nativeFormatForPath\(lower\)/,
  'a TIFF identified behind a JPEG-like URL must not enter native JPEG bootstrap');
assert.match(webVendorAssets, /workers:\s*\{[\s\S]*?'decodeWorker\.bundle\.js': '\.\/media\/decodeWorker\.bundle\.js'/,
  'the standalone build should try its canonical worker URL before chunk-relative fallbacks');
assert.match(imagePreview, /resetVisibleTiming\(\);\s*initialLoadStartTime = performance\.now\(\);/, 'switched images should produce full per-format performance summaries');
assert.match(host, /type: 'showContextMenu'/, 'the Options status action should open the shared image menu');
assert.match(host, /getBoundingClientRect\(\)[\s\S]*?type: 'showContextMenu', x: anchor\.left, y: anchor\.top/, 'the shared image menu should originate at the Options button');
assert.match(imagePreview, /case 'showContextMenu':[\s\S]*?MouseEvent\('contextmenu'/, 'the shared viewer should open its real context menu on host request');
assert.match(fs.readFileSync('ui/context-menu.ts', 'utf8'), /getPropertyValue\('--context-menu-bottom-inset'\)/, 'context-menu placement should account for host UI below the image');
assert.doesNotMatch(imagePreview, /container\.addEventListener\('click'/, 'a single click on the container must not zoom, so website controls cannot bubble into click-to-zoom');
assert.match(zoomController, /handleDoubleClick\([\s\S]*?event\.target !== this\.imageElement/, 'double-click fit must only act on the image, not on website controls');
assert.match(imagePreviewCss, /max-height: calc\(100vh - 16px - var\(--context-menu-bottom-inset, 0px\)\)/, 'an over-tall context menu should scroll above host UI');
assert.match(host, /scientific-image-handoff-probe/, 'the browser host should wait for the 3D viewer before transferring a file');
assert.match(host, /scientific-image-depth/, 'the browser host should hand the selected depth image to the ready 3D viewer');
assert.match(netlify, /Cross-Origin-Opener-Policy = "same-origin-allow-popups"/, 'the deployed page must retain its 3D viewer popup connection');
assert.match(netlify, /connect-src 'self' https: blob: data:/, 'the deployed page must permit user-selected HTTPS image hosts');
assert.match(css, /--measure-scale-bar-bottom-inset:\s*var\(--viewer-bottom-inset\)/, 'the scale bar should share the host inset');
assert.match(fs.readFileSync('media/modules/scale-bar.ts', 'utf8'), /input\.viewportHeight - input\.bottomInset/, 'the shared scale bar should honor a host-provided bottom inset');
assert.match(fs.readFileSync('ui/components/MeasureSegment.svelte', 'utf8'), /pending\s*\?\s*'Analyzing objects…'/, 'pending analysis must not be described as zero accepted objects');

const { positionOfPage, omeSeries } = (() => {
  const shared = buildSync({ entryPoints: ['shared/dataset.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
  const module = { exports: {} };
  new Function('module', 'exports', shared.outputFiles[0].text)(module, module.exports);
  return module.exports;
})();
const partlyAvailable = omeSeries([
  { planes: [{ fileName: 'missing.tif' }] },
  { imageName: 'Second', sizeZ: 2, planes: [{ fileName: 'missing.tif' }, { fileName: 'here.tif', z: 1, ifd: 4 }] },
], plane => (plane.fileName === 'here.tif' ? 'file:///here.tif' : undefined));
assert.deepEqual(partlyAvailable.map(series => [series.id, series.planes.length]), [['Image:1', 1]], 'planes without a file, and series left empty, are dropped');
assert.deepEqual(positionOfPage(partlyAvailable, 'file:///here.tif', 4), { seriesIndex: 0, coordinates: { c: 0, z: 1, t: 0 } });
assert.deepEqual(positionOfPage(partlyAvailable, 'file:///other.tif', 0), { seriesIndex: 0, coordinates: { c: 0, z: 1, t: 0 } }, 'an unlisted page starts at the first plane');
assert.equal(createDicomFrameDataset({ name: 'v.dcm', url: 'blob:v' }, 3, ['a', '', 'b']).series.length, 1, 'an unlabelled frame keeps one series');
assert.deepEqual(findDatasetPlane(dicom, 9, { frame: 99 }).coordinates, { frame: 2 }, 'positions outside the dataset are clamped');
console.log('Browser dataset host tests passed');

// What the "open from link" field says before any request is made.
{
  const { describeRemoteImageUrlProblem } = loadedUrl.exports;
  for (const fine of ['https://example.com/scene.tif', 'http://localhost:8080/a.png', 'example.com/a.tif', '/samples/a.tif',
    './a.tif', 'http://127.0.0.1:4173/a.tif', 'https://[::1]/a.tif', 'https://user@data.example.org:8443/a.tif?x=1', 'localhost:8080/a.tif']) {
    assert.equal(describeRemoteImageUrlProblem(fine), null, `${fine} can be tried`);
  }
  assert.match(describeRemoteImageUrlProblem(''), /Enter a link/);
  assert.match(describeRemoteImageUrlProblem('   '), /Enter a link/);
  assert.match(describeRemoteImageUrlProblem('not a url'), /cannot contain spaces/);
  assert.match(describeRemoteImageUrlProblem('file:///tmp/scene.tif'), /file:\/\/ link points at this computer/);
  assert.match(describeRemoteImageUrlProblem('ftp://host.example/scene.tif'), /not ftp:\/\//);
  assert.match(describeRemoteImageUrlProblem('scene'), /does not look like a link/);
  assert.match(describeRemoteImageUrlProblem('https://scene'), /does not look like a link/);
}
