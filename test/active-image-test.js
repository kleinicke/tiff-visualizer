const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const moduleUrl = name => pathToFileURL(path.resolve('out/media/modules', `${name}.js`)).href;

async function main() {
  const { imageRaster, imageLayer } = await import(moduleUrl('active-image'));
  const data = new Float32Array([-2, NaN, Infinity, 0.5]);
  const raw = { data, width: 2, height: 2, channels: 1 };
  const raster = imageRaster(raw, { isFloat: true, typeMax: 65535, sourceNumericType: 'int16' });
  assert.equal(raster.data, data, 'no pixel copy');
  assert.equal(raster.sourceNumericType, 'int16', 'source type remains separate from its float carrier');
  const layer = imageLayer({ raster, readPixel: () => '', pixelDisplay: 'float' }, 'source', 'file://source');
  assert.equal(layer.data, data);
  assert.ok(Number.isNaN(layer.data[1]));
  assert.equal(layer.data[2], Infinity);
  assert.equal(imageLayer({ raster: null }, 'streamed', 'url'), null);
  // Integers shown as float32 join a layer stack as the f32 they stand for.
  const words = { ...raster, data: new Uint16Array([0, 1, 4095, 65535]), sourceNumericType: 'uint16' };
  const widened = imageLayer({ raster: words, readPixel: () => '', pixelDisplay: 'float' }, 'source', 'file://source').data;
  assert.deepEqual(widened, new Float32Array([0, 1, 4095, 65535]));
  assert.equal(imageLayer({ raster: words, readPixel: () => '', pixelDisplay: 'float' }, 'again', 'file://source').data, widened, 'widened once');

  for (const [file, name, extra] of [
    ['pfm', 'PfmProcessor', {}], ['hdr', 'HdrProcessor', {}],
    ['npy', 'NpyProcessor', { dtype: '<i2' }], ['ppm', 'PpmProcessor', { maxval: 1023 }],
    ['png', 'PngProcessor', { bitDepth: 16, maxValue: 65535 }],
  ]) {
    const module = await import(moduleUrl(`${file}-processor`));
    const processor = Object.create(module[name].prototype);
    processor.heldRange = { at: () => null };
    processor._lastRaw = { ...raw, ...extra };
    processor._decodedStats = { min: -2, max: 0.5 };
    const snapshot = processor.captureDecoded();
    assert.ok(snapshot, `${file}: supports decoded snapshots`);
    assert.equal(snapshot.bytes, data.byteLength, `${file}: reports the samples it retains`);
    processor._lastRaw = null;
    processor._decodedStats = { min: 100, max: 200 };
    snapshot.restore();
    assert.equal(processor.activeImage.raster.data, data, `${file}: restores exact source buffer`);
    if (['pfm', 'npy', 'ppm'].includes(file)) assert.equal(processor._decodedStats.min, -2, `${file}: statistics follow the cached pixels`);
    assert.equal(processor._isInitialLoad, true);
    assert.ok(processor._pendingRenderData, `${file}: restores deferred-render input`);
  }
  const { ScientificArrayProcessor } = await import(moduleUrl('scientific-array-processor'));
  const scientific = Object.create(ScientificArrayProcessor.prototype);
  scientific.config = { workerFormat: 'dicom' };
  scientific.heldRange = { at: () => null };
  scientific._lastRaw = raw;
  scientific.metadata = { frameIndex: 3 };
  scientific.numericDomain = { typeMax: 4095, sourceNumericType: 'int16' };
  const snapshot = scientific.captureDecoded();
  scientific.metadata = {}; scientific._lastRaw = null;
  scientific.numericDomain = { typeMax: 1, sourceNumericType: 'float32' };
  snapshot.restore();
  assert.equal(scientific.metadata.frameIndex, 3);
  assert.equal(scientific.activeImage.raster.typeMax, 4095);

  const { TiffProcessor } = await import(moduleUrl('tiff-processor'));
  const tiff = Object.create(TiffProcessor.prototype);
  Object.assign(tiff, { heldRange: { at: () => null }, settingsManager: { settings: {} }, pageDirectory: [], rawTiffData: { data, image: { getWidth: () => 2, getHeight: () => 2 }, rasters: [data], ifd: { width: 2, height: 2, t258: 16, t339: 2, t277: 1 } },
    _lastAllTags: [{ tag: 42113, value: '-2' }], _gdalNodata: -2, _extraSamplesAreAlpha: false,
    _sourceBuffer: new ArrayBuffer(12), _sourceBufferSrc: 'first.tif', _regionSourceGeneration: 0,
    _regionSampleCache: new Map(), _regionSampleCacheBytes: 0, _regionRenderKeys: new Map(),
  });
  const renderOptions = { collectHistogram: true, targetCanvas: {}, placeholderImageData: {} };
  const rendered = {};
  tiff.renderTiffWithSettings = async (image, rasters, options) => {
    assert.equal(image, tiff.rawTiffData.image);
    assert.equal(rasters, tiff.rawTiffData.rasters);
    assert.equal(options, renderOptions, 'TIFF must forward canvas and histogram options');
    return rendered;
  };
  assert.equal(await tiff.renderWithSettings(renderOptions), rendered);

  const { ExrProcessor } = await import(moduleUrl('exr-processor'));
  const exr = Object.create(ExrProcessor.prototype);
  exr.settingsManager = { settings: {} };
  exr.rawExrData = { width: 2, height: 2 };
  exr.renderExrToCanvas = (settings, options) => {
    assert.equal(settings, exr.settingsManager.settings);
    assert.equal(options, renderOptions, 'EXR must forward options on initial and subsequent renders');
    return rendered;
  };
  exr._pendingRenderData = {}; exr._isInitialLoad = true;
  assert.equal(exr.renderWithSettings(renderOptions), rendered);
  assert.equal(exr._pendingRenderData, null);
  assert.equal(exr.renderWithSettings(renderOptions), rendered);

  // A settings-only re-render of a tile reuses its cached samples; an evicted
  // or foreign-page entry falls back to decoding (null here).
  const tile = { x: 4, y: 8, width: 2, height: 2 };
  const cachedTile = { pageIndex: 0, x: 4, y: 8, width: 2, height: 2, channels: 1, sampleFormat: 1, bitsPerSample: 16, data: new Float32Array(4) };
  tiff._regionSampleCache.set('0:4:8:2:2', cachedTile);
  tiff._regionRenderKeys.set('0:4:8:2:2', '0:4:8:2:2');
  assert.equal(tiff._retainedRenderRegion(0, tile).data, cachedTile.data, 'cached tile samples are reused');
  assert.equal(tiff._retainedRenderRegion(0, tile).bitsPerSample, 16);
  assert.equal(tiff._retainedRenderRegion(1, tile), null, 'another page never reuses the tile');
  tiff._regionSampleCache.delete('0:4:8:2:2');
  assert.equal(tiff._retainedRenderRegion(0, tile), null, 'an evicted tile decodes again');

  const tiffSnapshot = tiff.captureDecoded();
  assert.equal(tiffSnapshot.bytes, data.byteLength + 12, 'a TIFF snapshot counts its samples once and its source buffer');
  tiff._gdalNodata = 99; tiff._lastAllTags = []; tiff._sourceBufferSrc = 'second.tif';
  tiff.rawTiffData = null; tiff._regionSampleCache.set('stale', {});
  tiffSnapshot.restore();
  assert.equal(tiff.activeImage.raster.data, data);
  assert.equal(tiff._gdalNodata, -2, 'no-data meaning belongs to the cached source');
  assert.equal(tiff._lastAllTags[0].tag, 42113);
  assert.equal(tiff._sourceBufferSrc, 'first.tif', 'region reads must not use the next file');
  assert.equal(tiff._regionSampleCache.size, 0, 'old viewport samples cannot survive restoration');

  {
    const { retainedBytes } = await import(moduleUrl('active-image'));
    const shared = new ArrayBuffer(64);
    const planes = [new Float32Array(shared, 0, 8), new Float32Array(shared, 32, 8)];
    assert.equal(retainedBytes({ planes, data: new Uint16Array(shared) }, shared), 64, 'views of one buffer count it once');
    assert.equal(retainedBytes({ data: new Uint8Array(new ArrayBuffer(100), 10, 5) }), 100, 'a view keeps its whole buffer alive');
    assert.equal(retainedBytes(null, undefined, { width: 3, tags: [{ value: 'x' }] }), 0);
    let expanded = 0;
    const lazy = { rgbe: new Uint8Array(8), get data() { expanded++; return new Float32Array(64); } };
    assert.equal(retainedBytes(lazy), 8, 'only stored fields count');
    assert.equal(expanded, 0, 'measuring must not build lazily expanded data');
  }

  global.window = { addEventListener() {} };
  {
    // RGB EXR without alpha is stored as three samples; consumers that showed
    // the padded opaque alpha still see it, and rendering keeps the carrier.
    const { imageMeasurement, imageHistogram } = await import(moduleUrl('active-image'));
    const exrModule = await import(moduleUrl('exr-processor'));
    const exr = Object.create(exrModule.ExrProcessor.prototype);
    const rgb = new Float32Array([0.25, NaN, -1, 2, Infinity, 0.5]);
    exr.rawExrData = { width: 2, height: 1, data: rgb, channels: 3, type: 1015, format: 1023, isFloat: true, channelNames: ['B', 'G', 'R'], impliedAlpha: true };
    const active = exr.activeImage;
    assert.equal(active.raster.data, rgb, 'the stored carrier is not padded');
    assert.equal(active.raster.channels, 3);
    assert.equal(active.readPixel(0, 0), '0.250000 NaN -1.000000 α:1.000000');
    assert.deepEqual(exr.getPixelValue(1, 0), [2, Infinity, 0.5, 1]);
    const histogram = imageHistogram(active);
    assert.equal(histogram.rawData, rgb, 'the histogram reads the carrier without a copy');
    assert.equal(histogram.channels, 3);
    for (const source of [imageMeasurement(active, 'rgb.exr'), imageLayer(active, 'rgb', 'file://rgb.exr')]) {
      assert.equal(source.channels, 4);
      assert.equal(source.data.length, 8);
      assert.deepEqual(Array.from(source.data.subarray(4)), [2, Infinity, 0.5, 1]);
      assert.ok(Number.isNaN(source.data[1]));
      assert.equal(source.data[3], 1);
    }
  }

  global.document = { body: { classList: { add() {}, remove() {} } } };
  const { MouseHandler } = await import(moduleUrl('mouse-handler'));
  let image = { raster, pixelDisplay: 'float', readPixel: () => '0.25 0.5 1 α:0.3' };
  const picker = new MouseHandler({ isMac: false, settings: {
    normalization: { gammaMode: true }, colorPickerShowModified: true,
    gamma: { in: 1, out: 1 }, brightness: { offset: 1 },
  } }, { postMessage() {} }, () => image);
  assert.equal(picker._getColorAtPixel(0, 0, 1, 1), '0.500000 1.000000 2.000000 α:0.300000');
  image = { ...image, pixelDisplay: 'byte', readPixel: () => '064 128 255 α:0.50' };
  assert.equal(picker._getColorAtPixel(0, 0, 1, 1), '128 255 255 α:0.50');
  image = { ...image, pixelDisplay: 'native', readPixel: () => 'new image' };
  assert.equal(picker._getColorAtPixel(0, 0, 1, 1), 'new image', 'switching replaces the source without stale processor probing');
  console.log('Active image: source domains, zero-copy layers, cache restoration and pixel inspection passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
