/** Remote TIFF regions must use byte ranges and preserve decoded samples. */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

async function main() {
	let source = fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'house.tif'));
	let bytesServed = 0;
	let rangeRequests = 0;
	const server = http.createServer((request, response) => {
		const match = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.range || ''));
		if (!match) {
			response.writeHead(200, { 'Content-Length': source.length, 'Accept-Ranges': 'bytes' });
			response.end(source);
			bytesServed += source.length;
			return;
		}
		const start = Number(match[1]);
		const end = Math.min(source.length - 1, Number(match[2]));
		const part = source.subarray(start, end + 1);
		rangeRequests++;
		bytesServed += part.length;
		response.writeHead(206, {
			'Content-Length': part.length,
			'Content-Range': `bytes ${start}-${end}/${source.length}`,
			'Accept-Ranges': 'bytes',
		});
		response.end(part);
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		const url = `http://127.0.0.1:${address.port}/house.tif`;
		global.window = {};
		global.navigator = { platform: 'Linux' };
		global.document = { body: {}, createElement: () => ({}) };
		global.ImageData = class ImageData {
			constructor(width, height) {
				this.width = width;
				this.height = height;
				this.data = new Uint8ClampedArray(width * height * 4);
			}
		};
		const { TiffProcessor } = await import(
			path.join('..', 'out', 'media', 'modules', 'tiff-processor.js').replace(/\\/g, '/')
		);
		const { RangedTiff } = await import('../out/media/modules/ranged-tiff.js');
		const { TiffRangeSource } = await import('../out/media/modules/remote-tiff-source.js');
		const wasm = await import(path.join('..', 'media', 'wasm', 'tiff-wasm.js').replace(/\\/g, '/'));
		const wasmBytes = fs.readFileSync(path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm'));
		await wasm.default({ module_or_path: wasmBytes });
		// The viewer's own copy of the module, compiled here instead of fetched.
		global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: WebAssembly.compile(wasmBytes) };
		/** Attach a file without decoding any of it, as a processor that is already showing it. */
		const openRemote = async (target, address) => {
			target._rangedTiff = await RangedTiff.open(new TiffRangeSource(address), wasm);
			target._rangedSrc = address;
			target._rangedRemotely = true;
			target.pageDirectory = target._rangedTiff.pageDirectory;
		};
		const processor = new TiffProcessor({ settings: {} }, null);
		processor.settingsManager.settings.remoteTiffUrl = url;
		await openRemote(processor, url);
		const actual = await processor._decodeRangedRegion(0, { x: 200, y: 200, width: 8, height: 8 });

		const expectedRegion = wasm.decode_tiff_region(source, 0, 200, 200, 8, 8);
		const expected = expectedRegion.take_data_as_f32();
		assert.deepStrictEqual(Array.from(actual.data), Array.from(expected), 'range and local decoders must return identical samples');
		processor._cacheRegionSamples(0, 200, 200, actual);
		const beforeRepeat = rangeRequests;
		const repeated = await processor._decodeRangedRegion(0, { x: 200, y: 200, width: 8, height: 8 });
		assert.deepStrictEqual(Array.from(repeated.data), Array.from(actual.data));
		assert.strictEqual(rangeRequests, beforeRepeat, 'retained tiles re-render without a second HTTP fetch');
		const cachedRegion = Array.from(processor._regionSampleCache.values())[0];
		assert.ok(cachedRegion.planes?.length,
			'remote samples should remain in their compact native planar arrays');
		assert.strictEqual(cachedRegion.data, undefined,
			'the picker cache must not retain the expanded Float32 render carrier too');
		assert.strictEqual(
			processor._readCachedPagePixel(0, 200, 200),
			Array.from(expected.slice(0, actual.channels)).join(' '),
			'the resident native tile should provide the pixel value synchronously',
		);
		assert.ok(rangeRequests > 0, 'the source was requested with HTTP Range');
		assert.ok(bytesServed < source.length, `region read transferred ${bytesServed}, full file is ${source.length}`);
		console.log(`✅ Remote region matched local pixels using ${bytesServed} / ${source.length} bytes`);

		// GDAL keeps placement, scales and band names on the first page only; a
		// remote file that opens at a level must report the same ones.
		source = fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'cog_utm_scaled.tif'));
		const geoUrl = `http://127.0.0.1:${address.port}/cog_utm_scaled.tif`;
		const described = [];
		for (const page of [0, 1]) {
			const remote = new TiffProcessor({ settings: { remoteTiffUrl: geoUrl } }, { postMessage() {} });
			await remote.load('unused', page);
			assert.strictEqual(remote.rawTiffData.ifd.width, page ? 64 : 128);
			assert.strictEqual(remote._gdalNodata, 0);
			described.push({ geo: remote.geoReference, gdal: remote.gdalMetadata });
		}
		assert.deepStrictEqual(described[0].gdal.bands.map(band => [band.scale, band.offset, band.unit, band.description]),
			[[0.0001, -0.1, 'reflectance', 'B04'], [0.0001, 0, 'reflectance', 'B08']]);
		assert.deepStrictEqual(described[0].geo.transform, [10, 0, 500000, 0, -10, 5000000]);
		assert.deepStrictEqual(described[1], described[0], 'a remote level keeps the metadata of the full image');
		console.log('✅ Remote pyramid level keeps placement and band metadata');

		source = fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'house.tif'));
		const progressive = await processor.load('unused', 0, {
			displayWidth: 100,
			maxAxis: 10000,
			maxArea: 100_000_000,
			maxBytes: 400_000_000,
			pixelBudget: 1,
		});
		assert.strictEqual(processor.isProgressiveRemoteBase, true);
		assert.strictEqual(processor.rawTiffData.data.length, 0,
			'progressive bootstrap must not materialize the selected level');
		assert.strictEqual(processor.getColorAtPixel(0, 0, 512, 512), '',
			'an unpainted progressive tile must not make cursor inspection throw');
		assert.deepStrictEqual([progressive.imageData.width, progressive.imageData.height], [1, 1],
			'progressive bootstrap must not allocate a full-size empty RGBA placeholder');
		console.log('✅ Oversized remote bootstrap returns metadata without decoding the whole overview');

		// The first block alone would set the contrast of the whole image.
		const { settings } = processor.settingsManager;
		const { normalization } = settings;
		settings.normalization = { autoNormalize: true, gammaMode: false };
		const blocks = new Map([['0:0', 100], ['0:20', 900], ['10:10', 50]]);
		const decodeRegion = processor._decodeRegionRaw;
		const level = processor.pageDirectory[0];
		const bootstrap = processor.rawTiffData;
		processor.pageDirectory[0] = { ...level, width: 30, height: 30, blockWidth: 10, blockHeight: 10 };
		processor.rawTiffData = { ...bootstrap, ifd: { ...bootstrap.ifd, t258: 16, t339: 1, t277: 1 } };
		processor._decodeRegionRaw = async (_page, rect) => ({ width: 10, height: 10, channels: 1, sampleFormat: 1, bitsPerSample: 16,
			data: new Float32Array(100).fill(blocks.get(`${rect.x}:${rect.y}`) ?? 200) });
		processor._lastStatistics = null;
		await processor.renderRegion(0, { x: 10, y: 10, width: 10, height: 10 });
		assert.deepStrictEqual(processor._lastStatistics, { min: 50, max: 900 }, 'the first range covers blocks across the image');
		processor._decodeRegionRaw = decodeRegion;
		processor.pageDirectory[0] = level;
		processor.rawTiffData = bootstrap;
		settings.normalization = normalization;
		console.log('✅ The first range of a large remote image comes from blocks across it');

		// A zoom transition may retain old and new detail concurrently, but the
		// overview remains visible around both. Detail eviction must therefore not
		// leave those lower-resolution areas without an immediate picker value.
		processor._clearRegionSampleCache();
		processor.pageIndex = 5;
		processor._regionSampleCacheMaxBytes = 16;
		const samples = values => ({
			width: 2, height: 1, channels: 1, sampleFormat: 2,
			data: new Float32Array(values),
		});
		processor._cacheRegionSamples(5, 0, 0, samples([31, 32]));
		processor._cacheRegionSamples(0, 0, 0, samples([1, 2]));
		processor._cacheRegionSamples(0, 2, 0, samples([3, 4]));
		assert.strictEqual(processor._readCachedPagePixel(5, 0, 0), '31',
			'the visible overview value must survive detail-cache pressure');
		assert.strictEqual(processor._readCachedPagePixel(0, 0, 0), null,
			'older detail is evicted before the still-visible overview');
		assert.strictEqual(processor._readCachedPagePixel(0, 2, 0), '3',
			'the newest detail tile remains immediately pickable');
		console.log('✅ Picker cache retains the visible overview before stale detail');

		// Abort while a retained file is resolving its directory. The old
		// request must never adopt the next load's signal or overwrite its page.
		const superseded = new AbortController();
		processor.loadSignal = superseded.signal;
		let finishMetadata;
		const metadata = processor._rangedTiff.metadata.bind(processor._rangedTiff);
		const started = new Promise(resolve => {
			processor._rangedTiff.metadata = page => new Promise(done => { finishMetadata = () => done(metadata(page)); resolve(); });
		});
		const oldLoad = processor.load('obsolete');
		await started;
		superseded.abort();
		processor.loadSignal = new AbortController().signal;
		processor.pageCount = 23;
		finishMetadata();
		await assert.rejects(oldLoad, error => error.name === 'AbortError');
		assert.equal(processor.pageCount, 23);
	} finally {
		await new Promise(resolve => server.close(resolve));
	}
}

main().catch(error => { console.error(error); process.exitCode = 1; });
