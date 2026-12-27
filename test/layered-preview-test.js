'use strict';

const assert = require('assert');
const path = require('path');
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');
const UPNG = require('upng-js');
const { writePsd } = require('ag-psd');
const pako = require('pako');

function rgbaPng(width, height, rgba) {
	const pixels = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) { pixels.set(rgba, i * 4); }
	return pixelPng(width, height, pixels);
}

function pixelPng(width, height, pixels) {
	const encoded = new Uint8Array(UPNG.encode([pixels.buffer], width, height, 0));
	// upng-js omits the optional-to-its-own-decoder IEND CRC; embedded-file
	// scanners need a structurally complete PNG stream.
	const complete = new Uint8Array(encoded.length + 4);
	complete.set(encoded);
	complete.set([0xae, 0x42, 0x60, 0x82], encoded.length);
	return complete;
}

function asArrayBuffer(bytes) {
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/**
 * A one-tile Krita paint device. Like KisTileCompressor2: an uncompressed tile
 * (flag 0) is the interleaved pixels, an LZF tile (flag 1) compresses the
 * byte planes (here as LZF literal runs).
 */
function kraPaintDevice(pixelSize, pixels, lzf = false, tileX = 0) {
	const pixelCount = 64 * 64;
	const tile = new Uint8Array(pixelCount * pixelSize);
	if (!lzf) {
		tile.set(pixels);
		const header = Buffer.from(`VERSION 2\nTILEWIDTH 64\nTILEHEIGHT 64\nPIXELSIZE ${pixelSize}\nDATA 1\n${tileX},0,LZF,${tile.length + 1}\n`);
		return Buffer.concat([header, Buffer.from([0]), Buffer.from(tile)]);
	}
	for (let source = 0; source < pixels.length; source++) {
		const pixel = Math.floor(source / pixelSize), byte = source % pixelSize;
		tile[byte * pixelCount + pixel] = pixels[source];
	}
	const runs = [];
	for (let at = 0; at < tile.length; at += 32) { const run = tile.subarray(at, Math.min(tile.length, at + 32)); runs.push(Buffer.from([run.length - 1]), Buffer.from(run)); }
	const body = Buffer.concat(runs);
	const header = Buffer.from(`VERSION 2\nTILEWIDTH 64\nTILEHEIGHT 64\nPIXELSIZE ${pixelSize}\nDATA 1\n${tileX},0,LZF,${body.length + 1}\n`);
	return Buffer.concat([header, Buffer.from([1]), body]);
}

function buildMinimalXcf(compression = 0) {
	const bytes = [];
	const labels = new Map();
	const patches = [];
	const raw = values => bytes.push(...values);
	const u32 = value => bytes.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
	const pointer = label => { patches.push({ offset: bytes.length, label }); u32(0); };
	const label = name => labels.set(name, bytes.length);
	const string = value => { const encoded = Buffer.from(`${value}\0`); u32(encoded.length); raw(encoded); };
	const prop = (type, values) => { u32(type); u32(values.length); raw(values); };
	const propU32 = (type, value) => { u32(type); u32(4); u32(value); };
	const endProps = () => { u32(0); u32(0); };

	raw(Buffer.from('gimp xcf file\0'));
	u32(2); u32(1); u32(0); // canvas and RGB base type
	prop(17, [compression]);
	endProps();
	pointer('layer'); u32(0); // layer pointer list
	u32(0); // empty channel pointer list

	label('layer');
	u32(2); u32(1); u32(1); string('Synthetic RGBA');
	propU32(6, 255); propU32(8, 1); propU32(7, 0); endProps();
	pointer('hierarchy'); u32(0);

	label('hierarchy');
	u32(2); u32(1); u32(4); pointer('level'); u32(0);
	label('level');
	u32(2); u32(1); pointer('tile'); u32(0);
	label('tile');
	const pixels = [255, 0, 0, 255, 0, 255, 0, 128];
	if (compression === 0) { raw(pixels); }
	else if (compression === 1) { raw([254, 255, 0, 254, 0, 255, 254, 0, 0, 254, 255, 128]); }
	else if (compression === 2) { raw(pako.deflate(Uint8Array.from(pixels))); }

	for (const patch of patches) {
		const value = labels.get(patch.label);
		if (value === undefined) { throw new Error(`Missing XCF label ${patch.label}`); }
		bytes[patch.offset] = (value >>> 24) & 255;
		bytes[patch.offset + 1] = (value >>> 16) & 255;
		bytes[patch.offset + 2] = (value >>> 8) & 255;
		bytes[patch.offset + 3] = value & 255;
	}
	return Uint8Array.from(bytes);
}

function buildEffectXcf() {
	const bytes = [], labels = new Map(), patches = [];
	const raw = values => bytes.push(...values);
	const u32 = value => bytes.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
	const f32 = value => { const data = Buffer.alloc(4); data.writeFloatBE(value); raw(data); };
	const pointer = label => { patches.push({ offset: bytes.length, label }); raw([0, 0, 0, 0, 0, 0, 0, 0]); };
	const zeroPointer = () => raw([0, 0, 0, 0, 0, 0, 0, 0]);
	const label = name => labels.set(name, bytes.length);
	const string = value => { const encoded = Buffer.from(`${value}\0`); u32(encoded.length); raw(encoded); };
	const endProps = () => { u32(0); u32(0); };
	const filterFloat = (name, value) => {
		const payload = [], encoded = Buffer.from(`${name}\0`);
		const pushU32 = number => payload.push((number >>> 24) & 255, (number >>> 16) & 255, (number >>> 8) & 255, number & 255);
		pushU32(encoded.length); payload.push(...encoded); pushU32(3);
		const data = Buffer.alloc(4); data.writeFloatBE(value); payload.push(...data);
		u32(45); u32(payload.length); raw(payload);
	};

	raw(Buffer.from('gimp xcf v020\0'));
	u32(1); u32(1); u32(0); u32(150);
	u32(17); u32(1); raw([0]); endProps();
	pointer('layer'); zeroPointer(); zeroPointer();

	label('layer');
	u32(1); u32(1); u32(1); string('Effect pixels');
	u32(6); u32(4); u32(255); u32(8); u32(4); u32(1); u32(7); u32(4); u32(0); endProps();
	pointer('hierarchy'); zeroPointer(); pointer('effect'); zeroPointer();

	label('effect');
	string('Brightness/Contrast'); string(''); string('gegl:brightness-contrast');
	filterFloat('brightness', 0.25); filterFloat('contrast', 0.5); endProps(); zeroPointer();

	label('hierarchy');
	u32(1); u32(1); u32(4); pointer('level'); zeroPointer();
	label('level');
	u32(1); u32(1); pointer('tile'); zeroPointer();
	label('tile'); raw([64, 64, 64, 255]);

	for (const patch of patches) {
		const value = labels.get(patch.label);
		if (value === undefined) { throw new Error(`Missing XCF label ${patch.label}`); }
		bytes[patch.offset + 4] = (value >>> 24) & 255;
		bytes[patch.offset + 5] = (value >>> 16) & 255;
		bytes[patch.offset + 6] = (value >>> 8) & 255;
		bytes[patch.offset + 7] = value & 255;
	}
	return Uint8Array.from(bytes);
}

async function main() {
	const decoderPath = path.join(__dirname, '..', 'out', 'media', 'modules', 'layered-preview-decoders.js');
	const { decodeLayeredPreview } = await import(decoderPath);
	const writerPath = path.join(__dirname, '..', 'out', 'media', 'modules', 'xcf-writer.js');
	const { writeLayerStackAsXcf } = await import(writerPath);
	const documentWriterPath = path.join(__dirname, '..', 'out', 'media', 'modules', 'layer-document-writers.js');
	const { analyzeLayerExports, writeLayerDocument } = await import(documentWriterPath);
	const png = rgbaPng(2, 1, [12, 34, 56, 255]);

	const ora = zipSync({
		'mimetype': strToU8('image/openraster'),
		'mergedimage.png': png,
		'stack.xml': strToU8('<image w="2" h="1"><stack><stack name="Group"><layer name="Pixels" src="data/layer0.png"/></stack></stack></image>'),
		'data/layer0.png': png,
	});
	const oraResult = decodeLayeredPreview('ora', asArrayBuffer(ora), { reconstruct: true });
	assert.deepStrictEqual([oraResult.width, oraResult.height, oraResult.document.layerCount], [2, 1, 2]);
	assert.strictEqual(oraResult.document.previewIsAuthoritative, true);
	assert.strictEqual(oraResult.document.root[0].name, 'Group');
	assert.strictEqual(oraResult.document.root[0].children[0].name, 'Pixels');
	assert.strictEqual(oraResult.layerAssets[0].kind, 'group');
	assert.strictEqual(oraResult.layerAssets[1].groupPath[0], 'Group');
	assert.strictEqual(oraResult.layerAssets[1].groupIds.length, 1);
	assert.strictEqual(oraResult.layerAssets[1].parentId, oraResult.layerAssets[0].nodeId);
	assert.strictEqual(oraResult.layerAssets[1].support, 'native');
	assert.deepStrictEqual(Array.from(oraResult.reconstructedData), Array.from(oraResult.data));
	const oraPreviewOnly = decodeLayeredPreview('ora', asArrayBuffer(ora), { previewOnly: true });
	assert.deepStrictEqual(Array.from(oraPreviewOnly.data), Array.from(oraResult.data));
	assert.strictEqual(oraPreviewOnly.layerAssets.length, 0);
	assert.strictEqual(oraPreviewOnly.metadata.previewOnly, true);
	const oraLayersOnly = decodeLayeredPreview('ora', asArrayBuffer(ora), { layersOnly: true });
	assert.strictEqual(oraLayersOnly.data.length, 0);
	assert.strictEqual(oraLayersOnly.layerAssets.length, 2);
	assert.strictEqual(oraLayersOnly.reconstructedData, undefined, 'the layers are composed only when asked for');
	assert.strictEqual(oraLayersOnly.metadata.layersOnly, true);

	const groupedMerged = rgbaPng(2, 1, [64, 64, 0, 255]);
	const groupedOra = zipSync({
		'mimetype': strToU8('image/openraster'),
		'mergedimage.png': groupedMerged,
		'stack.xml': strToU8('<image w="2" h="1"><stack><stack name="Half" opacity="0.5"><layer name="Green" src="data/green.png"/><layer name="Red" src="data/red.png"/></stack><layer name="Background" src="data/black.png"/></stack></image>'),
		'data/green.png': rgbaPng(2, 1, [0, 255, 0, 128]),
		'data/red.png': rgbaPng(2, 1, [255, 0, 0, 255]),
		'data/black.png': rgbaPng(2, 1, [0, 0, 0, 255]),
	});
	const grouped = decodeLayeredPreview('ora', asArrayBuffer(groupedOra), { reconstruct: true });
	assert.deepStrictEqual(Array.from(grouped.reconstructedData), [64, 64, 0, 255, 64, 64, 0, 255], 'group opacity uses an isolated group surface');
	assert.deepStrictEqual(Array.from(grouped.reconstructedData), Array.from(grouped.data));

	// OpenRaster isolation="auto" (the default) composites a full-opacity
	// normal stack as pass-through: its multiply child darkens the layers below.
	const passThroughStack = isolation => zipSync({
		'mimetype': strToU8('image/openraster'),
		'mergedimage.png': rgbaPng(2, 1, [100, 50, 0, 255]),
		'stack.xml': strToU8(`<image w="2" h="1"><stack><stack name="Shading"${isolation}><layer name="Shade" src="data/shade.png" composite-op="svg:multiply"/></stack><layer name="Background" src="data/orange.png"/></stack></image>`),
		'data/shade.png': rgbaPng(2, 1, [128, 128, 128, 255]),
		'data/orange.png': rgbaPng(2, 1, [200, 100, 0, 255]),
	});
	const autoIsolation = decodeLayeredPreview('ora', asArrayBuffer(passThroughStack('')), { reconstruct: true });
	assert.deepStrictEqual(Array.from(autoIsolation.reconstructedData.slice(0, 4)), [100, 50, 0, 255], 'auto isolation multiplies onto the background');
	assert.strictEqual(autoIsolation.layerAssets.find(asset => asset.kind === 'group').blendMode, 'pass through');
	assert.strictEqual(autoIsolation.layerAssets.find(asset => asset.kind === 'group').support, 'native');
	assert.deepStrictEqual(Array.from(autoIsolation.reconstructedData), Array.from(autoIsolation.data));
	const isolatedStack = decodeLayeredPreview('ora', asArrayBuffer(passThroughStack(' isolation="isolate"')), { reconstruct: true });
	assert.deepStrictEqual(Array.from(isolatedStack.reconstructedData.slice(0, 4)), [128, 128, 128, 255], 'an isolated stack multiplies against transparency');

	// Writers keep pass-through groups, and only those, in every layered format.
	const groupLayers = passThrough => [
		{ id: 'g', kind: 'group', name: 'Group', width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal', ...(passThrough ? { sourceBlendMode: 'pass through' } : {}) },
		{ id: 'c', kind: 'raster', name: 'Child', parentId: 'g', data: new Uint8Array([128, 128, 128, 255, 128, 128, 128, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'multiply' },
	];
	const groupRendered = { width: 2, height: 1, data: new Uint8ClampedArray(8) };
	for (const format of ['ora', 'kra', 'psd', 'xcf']) {
		for (const passThrough of [true, false]) {
			const reopened = decodeLayeredPreview(format, asArrayBuffer(writeLayerDocument(format, groupLayers(passThrough), 2, 1, groupRendered).data));
			const groupAsset = reopened.layerAssets.find(asset => asset.kind === 'group');
			assert.strictEqual(groupAsset.blendMode === 'pass through', passThrough, `${format} ${passThrough ? 'keeps' : 'does not invent'} pass-through`);
		}
	}

	const kra = zipSync({
		'mimetype': strToU8('application/x-krita'),
		'mergedimage.png': png,
		'maindoc.xml': strToU8('<DOC><IMAGE width="2" height="1"><layer name="Pixels"/></IMAGE></DOC>'),
	});
	const kraResult = decodeLayeredPreview('kra', asArrayBuffer(kra));
	assert.deepStrictEqual([kraResult.width, kraResult.height, kraResult.document.layerCount], [2, 1, 1]);

	const kraWithPaint = zipSync({
		'mimetype': strToU8('application/x-krita'),
		'mergedimage.png': png,
		'maindoc.xml': strToU8('<DOC><IMAGE name="Paint Test" colorspacename="RGBA" width="2" height="1"><layers><layer name="Pixels" nodetype="paintlayer" filename="layer2" x="1" y="0" opacity="255" visible="1" compositeop="multiply"><masks><mask name="Mask" nodetype="transparencymask" filename="mask3" x="-1" y="0" visible="1"/></masks></layer></layers></IMAGE></DOC>'),
		'Paint Test/layers/layer2': kraPaintDevice(4, [0, 0, 255, 255, 0, 255, 0, 255]),
		'Paint Test/layers/layer2.defaultpixel': Uint8Array.from([0, 0, 0, 0]),
		'Paint Test/layers/mask3.pixelselection': kraPaintDevice(1, [0, 255]),
		'Paint Test/layers/mask3.pixelselection.defaultpixel': Uint8Array.from([0]),
	});
	const paintedKra = decodeLayeredPreview('kra', asArrayBuffer(kraWithPaint));
	assert.strictEqual(paintedKra.layerAssets.length, 1);
	assert.strictEqual(paintedKra.layerAssets[0].blendMode, 'multiply');
	assert.deepStrictEqual([paintedKra.document.root[0].left, paintedKra.document.root[0].top], [1, 0]);
	// Tiles count from the layer's and the mask's own position (KisPaintDevice
	// x/y): one pixel to the right for the layer, one to the left for the mask.
	// A layer has the size of its tiles on the canvas.
	assert.deepStrictEqual([paintedKra.layerAssets[0].x, paintedKra.layerAssets[0].y, paintedKra.layerAssets[0].width], [1, 0, 1]);
	assert.deepStrictEqual(Array.from(paintedKra.layerAssets[0].data), [255, 0, 0, 255]);
	assert.deepStrictEqual([paintedKra.layerAssets[0].rasterMask.x, paintedKra.layerAssets[0].rasterMask.y], [0, 0]);
	assert.deepStrictEqual(Array.from(paintedKra.layerAssets[0].rasterMask.data.slice(0, 2)), [255, 0]);
	const kraMoved = (x, tileX) => decodeLayeredPreview('kra', asArrayBuffer(zipSync({
		'mimetype': strToU8('application/x-krita'),
		'mergedimage.png': png,
		'maindoc.xml': strToU8(`<DOC><IMAGE name="Moved" colorspacename="RGBA" width="2" height="1"><layers><layer name="Group" nodetype="grouplayer" opacity="255" visible="1"><layers><layer name="Hue" nodetype="adjustmentlayer" filename="hue" filtername="hsvadjustment" x="${x}" y="0" visible="1" opacity="255"/><layer name="Pixels" nodetype="paintlayer" filename="paint" x="${x}" y="0" opacity="255" visible="1"><masks><mask name="Mask" nodetype="transparencymask" filename="mask" x="${x}" y="0" visible="1"/><mask name="Levels" nodetype="filtermask" filename="levels" filtername="levels" x="${x}" y="0" visible="1"/></masks></layer></layers><masks><mask name="Group mask" nodetype="transparencymask" filename="mask" x="${x}" y="0" visible="1"/></masks></layer></layers></IMAGE></DOC>`),
		'Moved/layers/paint': kraPaintDevice(4, [0, 0, 255, 255, 0, 255, 0, 255], false, tileX),
		'Moved/layers/hue.filterconfig': strToU8('<params version="1"><param name="h">45</param></params>'),
		'Moved/layers/levels.filterconfig': strToU8('<params version="2"><param name="lightness">0.1;0.9;1.2;0;1</param></params>'),
		...Object.fromEntries(['mask', 'hue', 'levels'].map(name => [`Moved/layers/${name}.pixelselection`, kraPaintDevice(1, [255, 7], false, tileX)])),
	}))).layerAssets;
	const inPlace = kraMoved(0, 0);
	assert.deepStrictEqual(inPlace.map(asset => [asset.name, Array.from(asset.rasterMask.data)]), ['Group', 'Hue', 'Levels', 'Pixels'].map(name => [name, [255, 7]]));
	assert.deepStrictEqual(kraMoved(64, -64), inPlace, 'moving every device and its tiles in opposite directions changes nothing');
	// Krita names difference "diff" and stores inherit alpha as a disabled alpha
	// flag in channelflags (BGRA order, alpha last).
	const kraKritaIds = (xmlLayers) => decodeLayeredPreview('kra', asArrayBuffer(zipSync({
		'mimetype': strToU8('application/x-krita'),
		'mergedimage.png': png,
		'maindoc.xml': strToU8(`<DOC><IMAGE name="Ids" colorspacename="RGBA" width="2" height="1"><layers>${xmlLayers}</layers></IMAGE></DOC>`),
		'Ids/layers/top': kraPaintDevice(4, [0, 0, 255, 255, 0, 255, 0, 255]),
		'Ids/layers/mid': kraPaintDevice(4, [255, 0, 0, 255, 0, 0, 0, 0]),
		'Ids/layers/base': kraPaintDevice(4, [0, 255, 0, 255, 0, 0, 0, 0]),
	})));
	const kritaIds = kraKritaIds('<layer name="Top" nodetype="paintlayer" filename="top" opacity="255" visible="1" compositeop="diff" channelflags="1110"/><layer name="Base" nodetype="paintlayer" filename="base" opacity="255" visible="1" compositeop="normal" channelflags=""/>');
	assert.deepStrictEqual(kritaIds.layerAssets.map(asset => [asset.name, asset.blendMode, asset.support, !!asset.clipped]), [['Top', 'difference', 'native', true], ['Base', 'normal', 'native', false]]);
	assert.deepStrictEqual(kritaIds.document.warnings, []);
	const kritaDeepInherit = kraKritaIds('<layer name="Top" nodetype="paintlayer" filename="top" opacity="255" visible="1" compositeop="normal" channelflags="1110"/><layer name="Mid" nodetype="paintlayer" filename="mid" opacity="255" visible="1" compositeop="normal"/><layer name="Base" nodetype="paintlayer" filename="base" opacity="255" visible="1" compositeop="normal"/>');
	assert.strictEqual(kritaDeepInherit.layerAssets[0].support, 'approximate', 'inherit alpha over two layers is not a PSD clip');
	assert.ok(kritaDeepInherit.document.warnings.some(warning => /inherits alpha/.test(warning)));
	// Pixel layouts from Krita's sources: LZF tiles hold byte planes, raw tiles
	// interleaved pixels; U8/U16 RGB is BGRA, float RGB is RGBA, little-endian.
	const kraDeep = (colorSpace, pixelSize, pixel, lzf) => decodeLayeredPreview('kra', asArrayBuffer(zipSync({
		'mimetype': strToU8('application/x-krita'),
		'mergedimage.png': png,
		'maindoc.xml': strToU8(`<DOC><IMAGE name="Deep" colorspacename="RGBA" width="2" height="1"><layers><layer name="Top" nodetype="paintlayer" filename="top" opacity="255" visible="1" compositeop="normal" colorspacename="${colorSpace}"/></layers></IMAGE></DOC>`),
		'Deep/layers/top': kraPaintDevice(pixelSize, pixel, lzf),
	})));
	const le = (type, values) => { const out = new Uint8Array(values.length * (type === 'u16' ? 2 : 4)), view = new DataView(out.buffer); values.forEach((v, i) => type === 'u16' ? view.setUint16(i * 2, v, true) : view.setFloat32(i * 4, v, true)); return Array.from(out); };
	for (const lzf of [false, true]) {
		const u8 = kraDeep('RGBA', 4, [30, 20, 10, 255, 1, 2, 3, 4], lzf).layerAssets[0];
		assert.deepStrictEqual(Array.from(u8.data.slice(0, 8)), [10, 20, 30, 255, 3, 2, 1, 4], `RGBA ${lzf ? 'LZF' : 'raw'}`);
		assert.strictEqual(u8.support, 'native');
		const u16 = kraDeep('RGBA16', 8, le('u16', [0, 32896, 65535, 65535, 65535, 0, 0, 32896]), lzf);
		assert.deepStrictEqual(Array.from(u16.layerAssets[0].data), [65535, 32896, 0, 65535, 0, 0, 65535, 32896], `RGBA16 ${lzf ? 'LZF' : 'raw'}`);
		assert.strictEqual(u16.layerAssets[0].support, 'native');
		assert.strictEqual(u16.layerAssets[0].typeMax, 65535);
		assert.deepStrictEqual(u16.document.warnings, []);
		const f32 = kraDeep('RGBAF32', 16, le('f32', [1, 0.5, 0, 0.5, 0, 0, 1, 1]), lzf).layerAssets[0];
		assert.deepStrictEqual(Array.from(f32.data.slice(0, 8)), [255, 188, 0, 128, 0, 0, 255, 255], `RGBAF32 ${lzf ? 'LZF' : 'raw'}`);
		const grayA = kraDeep('GRAYA', 2, [100, 200, 7, 255], lzf).layerAssets[0];
		assert.deepStrictEqual(Array.from(grayA.data.slice(0, 8)), [100, 100, 100, 200, 7, 7, 7, 255], `GRAYA ${lzf ? 'LZF' : 'raw'}`);
		assert.strictEqual(grayA.support, 'native');
	}
	const unknownSpace = kraDeep('XYZA16', 8, new Array(8).fill(255), false);
	assert.strictEqual(unknownSpace.layerAssets.length, 0);
	assert.ok(unknownSpace.document.warnings.some(warning => warning.includes('XYZA16 is not supported')));
	const kritaMode = mode => kraKritaIds(`<layer name="Top" nodetype="paintlayer" filename="top" opacity="255" visible="1" compositeop="${mode}"/><layer name="Base" nodetype="paintlayer" filename="base" opacity="255" visible="1" compositeop="normal"/>`);
	assert.strictEqual(kritaMode('dodge').layerAssets[0].support, 'native');
	assert.strictEqual(kritaMode('penumbra a').layerAssets[0].support, 'approximate');
	assert.ok(kritaMode('penumbra a').document.warnings.some(warning => warning.includes("Krita's penumbra a; reconstruction currently approximates it as normal")), 'unsupported Krita modes warn');
	const kritaPass = kraKritaIds('<layer name="Folder" nodetype="grouplayer" opacity="128" visible="1" passthrough="1"><layers><layer name="Top" nodetype="paintlayer" filename="top" opacity="128" visible="1" compositeop="multiply"/></layers></layer><layer name="Base" nodetype="paintlayer" filename="base" opacity="255" visible="1" compositeop="normal"/>');
	assert.deepStrictEqual(['Folder', 'Top', 'Base'].map(name => Math.round(kritaPass.layerAssets.find(asset => asset.name === name).opacity * 255)), [255, 64, 255], 'Krita gives the opacity of a pass-through group to its layers');
	const kraPreviewOnly = decodeLayeredPreview('kra', asArrayBuffer(kraWithPaint), { previewOnly: true });
	assert.deepStrictEqual(Array.from(kraPreviewOnly.data), Array.from(paintedKra.data));
	assert.strictEqual(kraPreviewOnly.layerAssets.length, 0);
	assert.strictEqual(kraPreviewOnly.metadata.previewOnly, true);
	const kraLayersOnly = decodeLayeredPreview('kra', asArrayBuffer(kraWithPaint), { layersOnly: true });
	assert.strictEqual(kraLayersOnly.data.length, 0);
	assert.strictEqual(kraLayersOnly.layerAssets.length, 1);
	assert.deepStrictEqual(Array.from(kraLayersOnly.layerAssets[0].data.slice(0, 8)), Array.from(paintedKra.layerAssets[0].data.slice(0, 8)));
	assert.strictEqual(kraLayersOnly.metadata.layersOnly, true);

	const filteredKra = decodeLayeredPreview('kra', asArrayBuffer(zipSync({
		'mimetype': strToU8('application/x-krita'),
		'mergedimage.png': png,
		'maindoc.xml': strToU8('<DOC><IMAGE name="Filter Test" colorspacename="RGBA" width="2" height="1"><layers><layer name="Global hue" nodetype="adjustmentlayer" filename="layer1" filtername="hsvadjustment" visible="1" opacity="255"/><layer name="Pixels" nodetype="paintlayer" filename="layer2" visible="1" opacity="255"><masks><mask name="Local levels" nodetype="filtermask" filename="mask3" filtername="levels" visible="1"/></masks></layer></layers></IMAGE></DOC>'),
		'Filter Test/layers/layer1.filterconfig': strToU8('<params version="1"><param name="h">45</param><param name="s">20</param><param name="v">-5</param><param name="colorize">false</param></params>'),
		'Filter Test/layers/layer2': kraPaintDevice(4, [0, 0, 255, 255, 0, 255, 0, 255]),
		'Filter Test/layers/mask3.filterconfig': strToU8('<params version="2"><param name="lightness">0.1;0.9;1.2;0;1</param></params>'),
	})));
	const kraAdjustments = filteredKra.layerAssets.filter(asset => asset.kind === 'adjustment');
	assert.deepStrictEqual(kraAdjustments.map(asset => asset.adjustment.type), ['hue/saturation', 'levels']);
	assert.strictEqual(kraAdjustments.find(asset => asset.name === 'Local levels').clipped, true);
	assert.strictEqual(kraAdjustments.find(asset => asset.name === 'Local levels').adjustment.rgb.midtoneInput, 1.2);

	const affinityBytes = new Uint8Array(8 + png.length);
	affinityBytes.set([0, 255, 75, 65], 0);
	affinityBytes.set(png, 8);
	const affinity = decodeLayeredPreview('affinity', affinityBytes.buffer);
	assert.deepStrictEqual([affinity.width, affinity.height], [2, 1]);
	assert.strictEqual(affinity.document.previewIsAuthoritative, false);

	const imageData = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]) };
	const psdBytes = new Uint8Array(writePsd({ width: 2, height: 1, imageData, children: [{ name: 'Pixels', left: 0, top: 0, imageData }] }));
	const psd = decodeLayeredPreview('psd', asArrayBuffer(psdBytes));
	assert.deepStrictEqual([psd.width, psd.height, psd.document.layerCount], [2, 1, 1]);
	assert.strictEqual(psd.document.previewIsAuthoritative, true);
	assert.strictEqual(psd.layerOrder, 'bottom-to-top');
	assert.strictEqual(psd.layerAssets.length, 1);
	assert.deepStrictEqual(Array.from(psd.layerAssets[0].data), Array.from(imageData.data));
	const psdPreviewOnly = decodeLayeredPreview('psd', asArrayBuffer(psdBytes), { previewOnly: true });
	assert.deepStrictEqual(Array.from(psdPreviewOnly.data), Array.from(imageData.data));
	assert.strictEqual(psdPreviewOnly.layerAssets.length, 0);
	assert.strictEqual(psdPreviewOnly.metadata.previewOnly, true);
	const psdLayersOnly = decodeLayeredPreview('psd', asArrayBuffer(psdBytes), { layersOnly: true });
	assert.strictEqual(psdLayersOnly.data.length, 0);
	assert.strictEqual(psdLayersOnly.layerAssets.length, 1);
	assert.deepStrictEqual(Array.from(psdLayersOnly.layerAssets[0].data), Array.from(imageData.data));
	assert.strictEqual(psdLayersOnly.metadata.layersOnly, true);
	// The structure read predicts the layers that will carry pixels, which
	// the viewer shows before it decodes them (on opening Layers).
	const emptyImage = { width: 0, height: 0, data: new Uint8ClampedArray(0) };
	const structured = [
		new Uint8Array(writePsd({ width: 2, height: 1, imageData, children: [
			{ name: 'Base', left: 0, top: 0, imageData },
			{ name: 'Empty', left: 0, top: 0, imageData: emptyImage },
			{ name: 'Levels', adjustment: { type: 'levels', rgb: { shadowInput: 0, highlightInput: 200, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 } } },
			{ name: 'Group', children: [{ name: 'Inner', left: 1, top: 0, imageData: { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) } }, { name: 'Inner group', children: [] }] },
		] })),
		psdBytes,
		...['test-samples/e2e/pattern.psd'].map(file => new Uint8Array(require('fs').readFileSync(path.join(__dirname, '..', file)))),
	];
	for (const bytes of structured) {
		const full = decodeLayeredPreview('psd', asArrayBuffer(bytes));
		const preview = decodeLayeredPreview('psd', asArrayBuffer(bytes), { previewOnly: true });
		assert.strictEqual(preview.document.rasterLayerCount, full.layerAssets.filter(asset => asset.kind !== 'group' && !!asset.data).length, 'PSD raster layer count from the structure');
	}
	assert.strictEqual(decodeLayeredPreview('psd', asArrayBuffer(structured[0]), { previewOnly: true }).document.rasterLayerCount, 2);
	// Modes the compositors draw are badged exact, the others are not.
	for (const [mode, support] of [['color dodge', 'native'], ['subtract', 'native'], ['hue', 'native'], ['dissolve', 'approximate']]) {
		const decoded = decodeLayeredPreview('psd', asArrayBuffer(new Uint8Array(writePsd({ width: 2, height: 1, imageData, children: [
			{ name: 'Base', left: 0, top: 0, imageData },
			{ name: 'Top', left: 0, top: 0, imageData, blendMode: mode },
			{ name: 'Group', blendMode: mode, children: [{ name: 'Inner', left: 0, top: 0, imageData }] },
		] }))));
		assert.deepStrictEqual(decoded.layerAssets.filter(asset => asset.name !== 'Base' && asset.name !== 'Inner').map(asset => [asset.name, asset.blendMode, asset.support]), [['Top', mode, support], ['Group', mode, support]], mode);
		assert.deepStrictEqual(decoded.document.root.filter(node => node.name !== 'Base').map(node => node.support), [support, support], `${mode} summary`);
		assert.strictEqual(decoded.document.warnings.some(warning => warning.includes(`2 layers (“Top”, “Group”) use ${mode}`)), support !== 'native', `${mode} warning`);
	}
	const adjustedPsdBytes = new Uint8Array(writePsd({
		width: 2, height: 1, imageData,
		children: [
			{ name: 'Levels', adjustment: { type: 'levels', rgb: { shadowInput: 0, highlightInput: 200, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 } } },
			{ name: 'Pixels', left: 0, top: 0, imageData },
		],
	}));
	const adjustedPsd = decodeLayeredPreview('psd', asArrayBuffer(adjustedPsdBytes));
	const adjustmentAsset = adjustedPsd.layerAssets.find(asset => asset.kind === 'adjustment');

	// A PSD mask keeps only its bounding box; outside it the default colour
	// applies. White outside must leave the rest of the layer visible.
	const maskedPsd = (defaultColor, adjustment) => decodeLayeredPreview('psd', asArrayBuffer(new Uint8Array(writePsd({
		width: 4, height: 1, imageData: { width: 4, height: 1, data: new Uint8ClampedArray(16) },
		children: [{ name: 'Masked', left: 0, top: 0, ...(adjustment ? { adjustment } : { imageData: { width: 4, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]) } }),
			mask: { left: 1, top: 0, right: 2, bottom: 1, defaultColor, imageData: { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) } } }],
	}))));
	for (const [defaultColor, expected] of [[255, [255, 0, 255, 255]], [0, [0, 0, 0, 0]]]) {
		const mask = maskedPsd(defaultColor).layerAssets[0].rasterMask;
		const coverage = [0, 1, 2, 3].map(x => x >= mask.x && x < mask.x + mask.width ? mask.data[x - mask.x] : 0);
		assert.deepStrictEqual(coverage, expected, `PSD mask with default colour ${defaultColor}`);
	}
	const clippedGroupPsd = decodeLayeredPreview('psd', asArrayBuffer(new Uint8Array(writePsd({
		width: 2, height: 1, imageData,
		children: [{ name: 'Base', left: 0, top: 0, imageData }, { name: 'Clipped group', clipping: true, children: [{ name: 'Inside', left: 0, top: 0, imageData }] }],
	}))));
	assert.strictEqual(clippedGroupPsd.layerAssets.find(asset => asset.kind === 'group').clipped, true, 'a PSD group clipped to the layer below stays clipped');
	// A mask on the group itself hides its children, in normal and in
	// pass-through groups.
	const maskedGroupPsd = blendMode => decodeLayeredPreview('psd', asArrayBuffer(new Uint8Array(writePsd({
		width: 2, height: 1, imageData,
		children: [{ name: 'Masked group', blendMode, mask: { left: 1, top: 0, right: 2, bottom: 1, defaultColor: 255, imageData: { width: 1, height: 1, data: new Uint8ClampedArray([64, 64, 64, 255]) } }, children: [{ name: 'Inside', left: 0, top: 0, imageData }] }],
	})))).layerAssets;
	for (const blendMode of ['normal', 'pass through']) {
		const [maskedGroup, inside] = maskedGroupPsd(blendMode);
		assert.strictEqual(inside.parentId, maskedGroup.nodeId);
		assert.deepStrictEqual([maskedGroup.rasterMask.x, maskedGroup.rasterMask.y, maskedGroup.rasterMask.width, Array.from(maskedGroup.rasterMask.data)], [0, 0, 2, [255, 64]], `mask of a ${blendMode} group`);
		assert.strictEqual(maskedGroup.support, 'native');
	}
	const adjustmentMask = maskedPsd(255, { type: 'invert' }).layerAssets[0].rasterMask;
	assert.deepStrictEqual([adjustmentMask.x, adjustmentMask.width, Array.from(adjustmentMask.data)], [0, 4, [255, 0, 255, 255]], 'an adjustment mask widens to the canvas');
	assert.strictEqual(adjustmentAsset.adjustment.type, 'levels');
	assert.strictEqual(adjustmentAsset.support, 'approximate');
	const colorizedPsdBytes = new Uint8Array(writePsd({
		width: 2, height: 1, imageData,
		children: [{
			name: 'Colorize', clipping: true,
			adjustment: { type: 'hue/saturation', colorize: true, colorization: { hue: -131, saturation: 100, lightness: -50 }, master: { hue: 0, saturation: 0, lightness: 0 } },
		}, { name: 'Pixels', left: 0, top: 0, imageData }],
	}));
	const colorizedPsd = decodeLayeredPreview('psd', asArrayBuffer(colorizedPsdBytes));
	const colorizeAsset = colorizedPsd.layerAssets.find(asset => asset.kind === 'adjustment');
	// PSD stores the colorize hue as -180..180; it reads back in Photoshop's 0..360 range.
	assert.deepStrictEqual(colorizeAsset.adjustment.colorize, { hue: 229, saturation: 100, lightness: -50 });
	assert.strictEqual(colorizeAsset.adjustment.colorizeEnabled, true);
	assert.strictEqual(colorizeAsset.clipped, true);
	const extendedAdjustmentsPsd = decodeLayeredPreview('psd', asArrayBuffer(new Uint8Array(writePsd({
		width: 2, height: 1, imageData,
		children: [
			{ name: 'Exposure', clipping: true, adjustment: { type: 'exposure', exposure: 1, offset: 0, gamma: 1 } },
			{ name: 'Invert', clipping: true, adjustment: { type: 'invert' } },
			{ name: 'Pixels', left: 0, top: 0, imageData },
		],
	}))));
	assert.strictEqual(extendedAdjustmentsPsd.layerAssets.find(asset => asset.name === 'Exposure').adjustment.type, 'exposure');
	assert.strictEqual(extendedAdjustmentsPsd.layerAssets.find(asset => asset.name === 'Invert').adjustment.type, 'invert');
	const psbBytes = new Uint8Array(writePsd({ width: 2, height: 1, imageData, children: [{ name: 'Pixels', left: 0, top: 0, imageData }] }, { psb: true }));
	const psb = decodeLayeredPreview('psb', asArrayBuffer(psbBytes));
	assert.deepStrictEqual([psb.width, psb.height, psb.document.layerCount], [2, 1, 1]);
	assert.strictEqual(psb.formatType, 'psb');

	for (const compression of [0, 1, 2]) {
		const xcf = decodeLayeredPreview('xcf', asArrayBuffer(buildMinimalXcf(compression)));
		assert.deepStrictEqual([xcf.width, xcf.height, xcf.document.layerCount], [2, 1, 1]);
		assert.deepStrictEqual(Array.from(xcf.data.slice(0, 4)), [255, 0, 0, 255]);
		assert.deepStrictEqual(Array.from(xcf.data.slice(4, 8)), [0, 255, 0, 128]);
		assert.strictEqual(xcf.document.previewKind, 'reconstructed');
		assert.strictEqual(xcf.layerAssets.length, 1);
		assert.deepStrictEqual(Array.from(xcf.layerAssets[0].data.slice(4, 8)), [0, 255, 0, 128]);
		assert.strictEqual(xcf.layerAssets[0].support, 'native');
	}
	const effectXcf = decodeLayeredPreview('xcf', asArrayBuffer(buildEffectXcf()));
	const xcfEffect = effectXcf.layerAssets.find(asset => asset.kind === 'adjustment');
	assert.strictEqual(xcfEffect.adjustment.type, 'brightness/contrast');
	assert.strictEqual(xcfEffect.adjustment.brightness, 25);
	assert.strictEqual(xcfEffect.adjustment.contrast, 50);
	assert.strictEqual(xcfEffect.clipped, true);

	const exported = writeLayerStackAsXcf([
		{ id: 'background', kind: 'raster', name: 'Background', data: new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
		{ id: 'group', kind: 'group', name: 'Group', width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 0.5, blendMode: 'screen' },
		{ id: 'paint', parentId: 'group', kind: 'raster', name: 'Paint', data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'multiply', rasterMask: { data: new Uint8Array([255, 0]), width: 2, height: 1, channels: 1, typeMax: 255 } },
	], 2, 1);
	const exportedXcf = decodeLayeredPreview('xcf', asArrayBuffer(exported.data));
	assert.strictEqual(exportedXcf.document.layerCount, 3);
	assert.strictEqual(exportedXcf.layerAssets.find(asset => asset.kind === 'group').blendMode, 'screen');
	const exportedPaint = exportedXcf.layerAssets.find(asset => asset.name === 'Paint');
	assert.strictEqual(exportedPaint.parentId, exportedXcf.layerAssets.find(asset => asset.kind === 'group').nodeId);
	assert.strictEqual(exportedPaint.blendMode, 'multiply');
	assert.deepStrictEqual(Array.from(exportedPaint.data.slice(3, 8)), [255, 0, 255, 0, 0], 'raster mask is baked into exported XCF alpha');
	assert.ok(exported.warnings.some(warning => warning.includes('baked into alpha')));

	// Overlay and Exclusion export as GIMP 2.10 modes: legacy 5 is GIMP's old
	// soft-light "Overlay" and there is no legacy Exclusion.
	for (const [mode, expected] of [['overlay', 23], ['exclusion', 52]]) {
		const written = writeLayerStackAsXcf([{ id: 'only', kind: 'raster', name: 'Only', data: new Uint8Array([1, 2, 3, 255]), width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: mode }], 1, 1).data;
		const view = new DataView(written.buffer, written.byteOffset, written.byteLength);
		let found;
		for (let offset = 0; offset + 12 <= written.length && found === undefined; offset++) {
			if (view.getUint32(offset) === 7 && view.getUint32(offset + 4) === 4) { found = view.getUint32(offset + 8); }
		}
		assert.strictEqual(found, expected, `${mode} is written as GIMP mode ${expected}`);
		assert.strictEqual(decodeLayeredPreview('xcf', asArrayBuffer(written)).layerAssets[0].blendMode, mode);
	}
	// High bit-depth GIMP images: one uncompressed 2x1 RGBA layer in the given
	// precision (version 7 stores GimpPrecision), samples big-endian.
	const highPrecisionXcf = (version, precision, bytes, encode) => {
		const parts = [], u32 = value => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value); return b; };
		const tag = `gimp xcf v${String(version).padStart(3, '0')}\0`;
		const samples = [[1, 0.5, 0.25, 1], [0, 0.2158, 1, 0.5]];
		const tile = new Uint8Array(2 * 4 * bytes);
		samples.flat().forEach((value, index) => encode(new DataView(tile.buffer), index * bytes, value));
		const name = strToU8('Deep\0');
		// Offsets: header 30, image props 17 (compression 0, end), layer list 8, channel list 4.
		const layerAt = 30 + 17 + 8 + 4;
		const layer = [u32(2), u32(1), u32(1), u32(name.length), name, u32(0), u32(0)];
		const layerBytes = layer.reduce((sum, part) => sum + part.length, 0) + 8;
		const hierarchyAt = layerAt + layerBytes, levelAt = hierarchyAt + 20, tileAt = levelAt + 16;
		parts.push(strToU8(tag), u32(2), u32(1), u32(0), u32(precision), u32(17), u32(1), new Uint8Array([0]), u32(0), u32(0), u32(layerAt), u32(0), u32(0));
		parts.push(...layer, u32(hierarchyAt), u32(0));
		parts.push(u32(2), u32(1), u32(4 * bytes), u32(levelAt), u32(0));
		parts.push(u32(2), u32(1), u32(tileAt), u32(0), tile);
		const total = parts.reduce((sum, part) => sum + part.length, 0), out = new Uint8Array(total);
		let at = 0; for (const part of parts) { out.set(part, at); at += part.length; }
		assert.strictEqual(new DataView(out.buffer).getUint32(30 + 17), layerAt, 'fixture layout');
		return out;
	};
	const halfBits = value => { const f = new Float32Array([value]), i = new Uint32Array(f.buffer)[0]; const e = ((i >> 23) & 0xff) - 127 + 15; return e <= 0 ? 0 : ((i >> 16) & 0x8000) | (e << 10) | ((i >> 13) & 0x3ff); };
	for (const [label, version, precision, bytes, encode, linear] of [
		['u16 non-linear', 7, 250, 2, (v, at, x) => v.setUint16(at, Math.round(x * 65535)), false],
		['u32 linear', 7, 300, 4, (v, at, x) => v.setUint32(at, Math.round(x * 4294967295)), true],
		['half linear', 7, 500, 2, (v, at, x) => v.setUint16(at, halfBits(x)), true],
		['float perceptual', 7, 675, 4, (v, at, x) => v.setFloat32(at, x), false],
		['double linear', 7, 700, 8, (v, at, x) => v.setFloat64(at, x), true],
		['v4 float', 4, 4, 4, (v, at, x) => v.setFloat32(at, x), true],
		['v6 u16 gamma', 6, 250, 2, (v, at, x) => v.setUint16(at, Math.round(x * 65535)), false],
	]) {
		const decoded = decodeLayeredPreview('xcf', asArrayBuffer(highPrecisionXcf(version, precision, bytes, encode)));
		const deep = decoded.layerAssets.find(asset => asset.name === 'Deep');
		const encoded = x => linear ? x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055 : x;
		const expected = [encoded(1), encoded(0.5), encoded(0.25), 1, encoded(0), encoded(0.2158), encoded(1), 0.5];
		assert.ok(deep.data instanceof Uint16Array && decoded.data instanceof Uint16Array && decoded.bitDepth === 16, label);
		// A half float has fewer digits than 16 bits.
		expected.forEach((value, index) => assert.ok(Math.abs(deep.data[index] - value * 65535) <= (label.startsWith('half') ? 20 : 1), `${label}: sample ${index} is ${deep.data[index]}`));
		assert.deepStrictEqual(Array.from(decoded.data), Array.from(deep.data), `${label}: the picture has the layer's precision`);
		const kept = label.includes('u16');
		assert.strictEqual(deep.support, kept ? 'native' : 'approximate', label);
		assert.strictEqual(decoded.document.warnings.some(warning => warning.includes('16-bit sRGB')), !kept, `${label} warning`);
	}
	// The picture alone needs only the layers that show; Layers reads them all.
	const partlyHidden = asArrayBuffer(writeLayerStackAsXcf([
		{ id: 'base', kind: 'raster', name: 'Base', data: new Uint8Array([9, 8, 7, 255]), width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
		{ id: 'folder', kind: 'group', name: 'Folder', width: 1, height: 1, channels: 4, typeMax: 255, visible: false, opacity: 1, blendMode: 'normal' },
		{ id: 'inner', parentId: 'folder', kind: 'raster', name: 'Inner', data: new Uint8Array([99, 98, 97, 255]), width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
		{ id: 'invert', parentId: 'folder', kind: 'adjustment', name: 'Invert', clipped: true, adjustment: { type: 'invert' }, width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
	], 1, 1).data);
	const pictureOnly = decodeLayeredPreview('xcf', partlyHidden, { previewOnly: true }), layersOnly = decodeLayeredPreview('xcf', partlyHidden, { layersOnly: true });
	assert.deepStrictEqual([Array.from(pictureOnly.data), pictureOnly.layerAssets, pictureOnly.document.rasterLayerCount], [[9, 8, 7, 255], [], 2]);
	assert.deepStrictEqual([layersOnly.data.length, layersOnly.layerAssets.map(asset => asset.name)], [0, decodeLayeredPreview('xcf', partlyHidden).layerAssets.map(asset => asset.name)]);
	assert.strictEqual(layersOnly.layerAssets.length, 4);
	assert.throws(() => decodeLayeredPreview('xcf', asArrayBuffer(highPrecisionXcf(7, 999, 4, (v, at, x) => v.setFloat32(at, x)))), /Invalid XCF precision 999/);
	// Layer masks: decoded when PROP_APPLY_MASK is set, in the image precision.
	const maskedXcf = (apply, precision = 150, bytes = 1, encode = (v, at, x) => v.setUint8(at, Math.round(x * 255))) => {
		const chunks = [], u32 = value => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, value); return b; };
		let size = 0; const patches = [];
		const push = (...parts) => { const at = size; for (const part of parts) { chunks.push(part); size += part.length; } return at; };
		const pointer = () => { const slot = push(u32(0)); return target => patches.push([slot, target]); };
		const samples = (values) => { const tile = new Uint8Array(values.length * bytes); values.forEach((value, index) => encode(new DataView(tile.buffer), index * bytes, value)); return tile; };
		push(strToU8('gimp xcf v007\0'), u32(2), u32(1), u32(0), u32(precision), u32(17), u32(1), new Uint8Array([0]), u32(0), u32(0));
		const layerPointer = pointer(); push(u32(0), u32(0));
		const name = strToU8('Masked\0');
		layerPointer(push(u32(2), u32(1), u32(1), u32(name.length), name, u32(11), u32(4), u32(apply ? 1 : 0), u32(0), u32(0)));
		const hierarchyPointer = pointer(), maskPointer = pointer(); push(u32(0));
		hierarchyPointer(push(u32(2), u32(1), u32(4 * bytes)));
		const levelPointer = pointer(); push(u32(0));
		levelPointer(push(u32(2), u32(1)));
		const tilePointer = pointer(); push(u32(0));
		tilePointer(push(samples([1, 0, 0, 1, 0, 0, 1, 1])));
		const maskName = strToU8('Mask\0');
		maskPointer(push(u32(2), u32(1), u32(maskName.length), maskName, u32(0), u32(0)));
		const maskHierarchy = pointer(); maskHierarchy(push(u32(2), u32(1), u32(bytes)));
		const maskLevel = pointer(); push(u32(0)); maskLevel(push(u32(2), u32(1)));
		const maskTile = pointer(); push(u32(0)); maskTile(push(samples([0.5, 1])));
		const out = new Uint8Array(size); let at = 0; for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
		const view = new DataView(out.buffer); for (const [slot, target] of patches) { view.setUint32(slot, target); }
		return out;
	};
	const appliedMask = decodeLayeredPreview('xcf', asArrayBuffer(maskedXcf(true)));
	const masked = appliedMask.layerAssets.find(asset => asset.name === 'Masked');
	assert.deepStrictEqual(Array.from(masked.rasterMask.data), [128, 255], 'mask samples per layer pixel');
	assert.deepStrictEqual([masked.rasterMask.x, masked.rasterMask.y, masked.rasterMask.width, masked.rasterMask.height], [0, 0, 2, 1]);
	assert.strictEqual(masked.support, 'native');
	assert.deepStrictEqual(Array.from(appliedMask.data.slice(0, 8)), [255, 0, 0, 128, 0, 0, 255, 255], 'the preview applies the mask');
	assert.ok(!appliedMask.document.warnings.some(warning => /mask/i.test(warning)));
	const unappliedMask = decodeLayeredPreview('xcf', asArrayBuffer(maskedXcf(false)));
	assert.strictEqual(unappliedMask.layerAssets.find(asset => asset.name === 'Masked').rasterMask, undefined, 'a disabled mask has no effect');
	assert.deepStrictEqual(Array.from(unappliedMask.data.slice(0, 4)), [255, 0, 0, 255]);
	// A linear float mask is coverage: 0.5 stays 0.5 rather than being sRGB-encoded.
	const floatMask = decodeLayeredPreview('xcf', asArrayBuffer(maskedXcf(true, 600, 4, (v, at, x) => v.setFloat32(at, x))));
	assert.deepStrictEqual(Array.from(floatMask.layerAssets.find(asset => asset.name === 'Masked').rasterMask.data), [128, 255]);
	// GIMP 2.10+ layer modes keep their blend, in linear light where alpha mixes.
	const modernXcf = (mode, alpha) => {
		const bytes = writeLayerStackAsXcf([
			{ id: 'base', kind: 'raster', name: 'Base', data: new Uint8Array([200, 100, 50, 255, 20, 40, 60, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
			{ id: 'top', kind: 'raster', name: 'Top', data: new Uint8Array([128, 128, 128, alpha, 255, 0, 0, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'multiply', compositing: { keepsAlpha: true, legacyAlpha: true } },
		], 2, 1).data.slice();
		// Rewrite the top layer's PROP_MODE (type 7, length 4, legacy multiply 3).
		const view = new DataView(bytes.buffer);
		for (let offset = 0; offset + 12 <= bytes.length; offset++) {
			if (view.getUint32(offset) === 7 && view.getUint32(offset + 4) === 4 && view.getUint32(offset + 8) === 3) { view.setUint32(offset + 8, mode); return bytes; }
		}
		throw new Error('PROP_MODE not found');
	};
	// A group's own GIMP mode is badged like a layer's: unknown modes render as normal.
	const groupModeXcf = (mode) => {
		const bytes = writeLayerStackAsXcf([
			{ id: 'base', kind: 'raster', name: 'Base', data: new Uint8Array([200, 100, 50, 255, 20, 40, 60, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
			{ id: 'g', kind: 'group', name: 'Group', width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'multiply', compositing: { keepsAlpha: true, legacyAlpha: true } },
			{ id: 'inner', kind: 'raster', name: 'Inner', parentId: 'g', data: new Uint8Array([128, 128, 128, 255, 255, 0, 0, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
		], 2, 1).data.slice();
		const view = new DataView(bytes.buffer);
		for (let offset = 0; offset + 12 <= bytes.length; offset++) {
			if (view.getUint32(offset) === 7 && view.getUint32(offset + 4) === 4 && view.getUint32(offset + 8) === 3) { view.setUint32(offset + 8, mode); return bytes; }
		}
		throw new Error('group PROP_MODE not found');
	};
	for (const mode of [3, 30, 45]) {
		assert.strictEqual(decodeLayeredPreview('xcf', asArrayBuffer(groupModeXcf(mode))).document.root.find(node => node.name === 'Group').support, 'native', `group mode ${mode} is exact`);
	}
	for (const mode of [1, 58]) {
		const decoded = decodeLayeredPreview('xcf', asArrayBuffer(groupModeXcf(mode)));
		assert.strictEqual(decoded.document.root.find(node => node.name === 'Group').support, 'approximate', `group mode ${mode}`);
		assert.strictEqual(decoded.layerAssets.find(asset => asset.name === 'Group').support, 'approximate', `group asset mode ${mode}`);
		assert.ok(decoded.document.warnings.some(warning => warning.includes(`GIMP mode ${mode}`)));
	}
	// GIMP writes an item path (property 30) only for layers inside a group, and
	// lists every layer in one sequence. A second group's children must still
	// find their parent, whose visibility and mask decide whether they show.
	const raster = (id, parentId, rgba) => ({ id, parentId, kind: 'raster', name: id, data: new Uint8Array([...rgba, ...rgba]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' });
	const group = (id, visible) => ({ id, kind: 'group', name: id, width: 2, height: 1, channels: 4, typeMax: 255, visible, opacity: 1, blendMode: 'normal' });
	const twoGroups = writeLayerStackAsXcf([
		raster('base', undefined, [10, 20, 30, 255]),
		group('lower group', false), raster('lower child', 'lower group', [200, 0, 0, 255]),
		group('upper group', true), raster('upper child', 'upper group', [0, 0, 0, 0]),
	], 2, 1).data.slice();
	const twoGroupsView = new DataView(twoGroups.buffer);
	let paths = 0;
	for (let offset = 0; offset + 12 <= twoGroups.length; offset++) {
		if (twoGroupsView.getUint32(offset) === 30 && [4, 8].includes(twoGroupsView.getUint32(offset + 4))) { paths++; }
	}
	assert.strictEqual(paths, 2, 'only the children of groups have an item path, or GIMP turns the stack upside down');
	const gimpGroups = decodeLayeredPreview('xcf', asArrayBuffer(twoGroups));
	const gimpAsset = name => gimpGroups.layerAssets.find(asset => asset.name === name);
	for (const position of ['upper', 'lower']) {
		assert.strictEqual(gimpAsset(`${position} child`).parentId, gimpAsset(`${position} group`).nodeId, `the ${position} group keeps its child`);
	}
	assert.deepStrictEqual(gimpGroups.document.root.map(node => node.name), ['upper group', 'lower group', 'base']);
	assert.deepStrictEqual(Array.from(gimpGroups.data.slice(0, 4)), [10, 20, 30, 255], 'the child of a hidden group stays hidden');
	const linearMultiply = decodeLayeredPreview('xcf', asArrayBuffer(modernXcf(30, 255)));
	const top = linearMultiply.layerAssets.find(asset => asset.name === 'Top');
	assert.strictEqual(top.blendMode, 'multiply', 'GIMP 2.10 Multiply (30) is a multiply layer, not normal');
	assert.strictEqual(top.support, 'native');
	assert.deepStrictEqual(linearMultiply.document.warnings, []);
	assert.deepStrictEqual(Array.from(linearMultiply.data.slice(0, 4)), [99, 46, 20, 255], 'multiplied in linear light, as GIMP does');
	const hardNormal = decodeLayeredPreview('xcf', asArrayBuffer(modernXcf(28, 255)));
	assert.strictEqual(hardNormal.layerAssets.find(asset => asset.name === 'Top').support, 'native', 'opaque GIMP 2.10 Normal is exact');
	assert.strictEqual(hardNormal.document.warnings.length, 0);
	const softNormal = decodeLayeredPreview('xcf', asArrayBuffer(modernXcf(28, 128)));
	assert.strictEqual(softNormal.layerAssets.find(asset => asset.name === 'Top').support, 'native');
	assert.deepStrictEqual(Array.from(softNormal.data.slice(0, 4)), [169, 115, 99, 255], 'translucent GIMP 2.10 Normal composites in linear light');

	const exportLayers = [
		{ id: 'base', kind: 'raster', name: 'Base', data: new Uint8Array([30, 60, 90, 255, 100, 120, 140, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 0.5, blendMode: 'normal' },
		{ id: 'levels', kind: 'adjustment', name: 'Levels', width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 0.23, blendMode: 'normal', clipped: true, adjustment: { type: 'levels', rgb: { shadowInput: 10, highlightInput: 240, shadowOutput: 3, highlightOutput: 250, midtoneInput: 1.35 } } },
		{ id: 'curves', kind: 'adjustment', name: 'Curves', width: 1, height: 1, channels: 4, typeMax: 255, visible: false, opacity: 0.57, blendMode: 'normal', clipped: true, adjustment: { type: 'curves', rgb: [{ input: 0, output: 8 }, { input: 96, output: 140 }, { input: 255, output: 245 }], red: [{ input: 0, output: 0 }, { input: 255, output: 220 }] } },
		{ id: 'hue', kind: 'adjustment', name: 'Hue', width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 0.81, blendMode: 'normal', clipped: true, adjustment: { type: 'hue/saturation', master: { hue: -37, saturation: 24, lightness: -8 }, colorize: { hue: 212, saturation: 68, lightness: 11 }, colorizeEnabled: true } },
	];
	const renderedExport = { width: 2, height: 1, data: new Uint8ClampedArray([22, 55, 88, 255, 100, 122, 144, 255]) };
	const compatibility = analyzeLayerExports(exportLayers);
	assert.deepStrictEqual(compatibility.map(option => option.format), ['png', 'psd', 'xcf', 'kra', 'ora']);
	assert.ok(compatibility.find(option => option.format === 'psd').compatible, 'PSD reports native compatibility for Levels');

	const exportedPng = writeLayerDocument('png', exportLayers, 2, 1, renderedExport);
	assert.deepStrictEqual(Array.from(exportedPng.data.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
	const exportedOraDocument = decodeLayeredPreview('ora', asArrayBuffer(writeLayerDocument('ora', exportLayers, 2, 1, renderedExport).data));
	assert.deepStrictEqual(Array.from(exportedOraDocument.data.slice(0, 4)), [22, 55, 88, 255]);
	assert.strictEqual(exportedOraDocument.layerAssets.filter(asset => asset.kind === 'raster').length, 1);
	const exportedKraDocument = decodeLayeredPreview('kra', asArrayBuffer(writeLayerDocument('kra', exportLayers, 2, 1, renderedExport).data));
	assert.deepStrictEqual(Array.from(exportedKraDocument.data.slice(0, 4)), [22, 55, 88, 255]);
	assert.ok(exportedKraDocument.layerAssets.some(asset => asset.kind === 'adjustment' && asset.adjustment.type === 'levels'), 'KRA keeps compatible clipped filter masks editable');
	const differenceKra = writeLayerDocument('kra', [
		{ id: 'base', kind: 'raster', name: 'Base', data: new Uint8Array([30, 60, 90, 255, 100, 120, 140, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
		{ id: 'top', kind: 'raster', name: 'Top', data: new Uint8Array([200, 10, 90, 255, 0, 0, 0, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'difference' },
	], 2, 1, renderedExport).data;
	assert.match(strFromU8(unzipSync(differenceKra)['maindoc.xml']), /name="Top"[^>]*compositeop="diff"/, 'Krita reads difference as "diff"');
	// OpenRaster requires mimetype first and stored, and a thumbnail of at most 256 px.
	const wideRendered = { width: 600, height: 30, data: new Uint8ClampedArray(600 * 30 * 4).fill(200) };
	const wideOra = writeLayerDocument('ora', [{ id: 'w', kind: 'raster', name: 'Wide', data: new Uint8Array(600 * 30 * 4).fill(200), width: 600, height: 30, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' }], 600, 30, wideRendered).data;
	assert.strictEqual(strFromU8(wideOra.subarray(30, 38)), 'mimetype', 'mimetype is the first entry');
	assert.strictEqual(new DataView(wideOra.buffer, wideOra.byteOffset).getUint16(8, true), 0, 'mimetype is stored uncompressed');
	const thumbnail = UPNG.decode(unzipSync(wideOra)['Thumbnails/thumbnail.png'].slice().buffer);
	assert.deepStrictEqual([thumbnail.width, thumbnail.height], [256, 13]);
	const kraPreview = UPNG.decode(unzipSync(writeLayerDocument('kra', [{ id: 'w', kind: 'raster', name: 'Wide', data: new Uint8Array(600 * 30 * 4).fill(200), width: 600, height: 30, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' }], 600, 30, wideRendered).data)['preview.png'].slice().buffer);
	assert.deepStrictEqual([kraPreview.width, kraPreview.height], [256, 13]);
	// A damaged layer PNG fails that layer quickly: a huge declared width or a
	// chunk length past the end used to keep upng-js busy for minutes.
	const goodLayerPng = unzipSync(wideOra)['data/layer-0.png'];
	for (const [label, damage] of [
		['2^31 columns', bytes => new DataView(bytes.buffer).setUint32(16, 0x8000001e)],
		['IDAT past the end', bytes => { const view = new DataView(bytes.buffer); for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) { if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') { view.setUint32(at, 0x9a000000); return; } } }],
		['invalid interlace', bytes => { bytes[28] = 7; }],
	]) {
		const damaged = goodLayerPng.slice(); damage(damaged);
		const files = unzipSync(wideOra); files['data/layer-0.png'] = damaged;
		const started = Date.now();
		const decoded = decodeLayeredPreview('ora', asArrayBuffer(zipSync(files)));
		assert.ok(Date.now() - started < 2000, `${label} is rejected quickly`);
		assert.ok(decoded.document.warnings.some(warning => warning.includes('could not be decoded')), `${label} warns`);
	}
	// What KraConverter/KisKraLoader insist on before reading any layer.
	const kraMaindoc = strFromU8(unzipSync(differenceKra)['maindoc.xml']);
	assert.match(kraMaindoc, /<!DOCTYPE DOC /, 'Krita rejects a maindoc without the DOC doctype');
	assert.match(kraMaindoc, /<DOC [^>]*syntaxVersion="2\.0"/, 'a missing syntaxVersion reads as 3, "too new"');
	assert.match(kraMaindoc, /<IMAGE mime="application\/x-kra"/, 'Krita skips an IMAGE without its mime');
	assert.strictEqual(new Set([...kraMaindoc.matchAll(/uuid="([^"]+)"/g)].map(match => match[1])).size, 2, 'each layer has its own uuid');
	assert.strictEqual(decodeLayeredPreview('kra', asArrayBuffer(differenceKra)).layerAssets.find(asset => asset.name === 'Top').blendMode, 'difference');

	const numericLayers = [
		{ id: 'numeric-base', kind: 'raster', name: 'PSD base', data: new Uint8Array([10, 20, 30, 255]), width: 1, height: 1, channels: 4, typeMax: 255, sourceNumericType: 'uint8', visible: true, opacity: 1, blendMode: 'normal' },
		{ id: 'int8', kind: 'raster', name: 'Signed 8', data: new Float32Array([-128, 0, 127]), width: 3, height: 1, channels: 1, typeMax: 127, isFloat: true, sourceNumericType: 'int8', visible: true, opacity: 1, blendMode: 'normal', offsetX: -1, offsetY: 0 },
		{ id: 'int16', kind: 'raster', name: 'Signed 16', data: new Float32Array([-32768, -1, 32767]), width: 3, height: 1, channels: 1, typeMax: 32767, isFloat: true, sourceNumericType: 'int16', visible: true, opacity: 1, blendMode: 'normal', offsetX: 1, offsetY: 1 },
		{ id: 'float16', kind: 'raster', name: 'Half float', data: new Float32Array([-2, 0.5, 4]), width: 1, height: 1, channels: 3, typeMax: 1, isFloat: true, sourceNumericType: 'float16', visible: true, opacity: 1, blendMode: 'screen', offsetX: 0, offsetY: 1 },
		{ id: 'float32', kind: 'raster', name: 'Float 32', data: new Float32Array([Math.PI, NaN]), width: 1, height: 1, channels: 2, typeMax: 1, isFloat: true, sourceNumericType: 'float32', visible: true, opacity: 0.5, blendMode: 'normal', offsetX: 1, offsetY: 0 },
		{ id: 'uint16', kind: 'raster', name: 'Unsigned 16', data: new Uint16Array([0, 32768, 65535]), width: 3, height: 1, channels: 1, typeMax: 65535, isFloat: false, sourceNumericType: 'uint16', visible: false, opacity: 1, blendMode: 'multiply', offsetX: 2, offsetY: -1 },
	];
	const numericRendered = { width: 4, height: 3, data: new Uint8ClampedArray(4 * 3 * 4) };
	const expectedNumeric = new Map(numericLayers.slice(1).map(layer => [layer.name, layer]));
	for (const format of ['ora', 'kra']) {
		const written = writeLayerDocument(format, numericLayers, 4, 3, numericRendered);
		assert.ok(written.warnings.some(warning => warning.includes('retained exact samples')), `${format} reports its exact-sample sidecar`);
		const reopened = decodeLayeredPreview(format, asArrayBuffer(written.data));
		assert.ok(reopened.document.warnings.some(warning => warning.includes('restored with exact')), `${format} reports restored exact samples`);
		for (const [name, expected] of expectedNumeric) {
			const restored = reopened.layerAssets.find(asset => asset.name === name);
			assert.ok(restored, `${format} restores ${name}`);
			assert.strictEqual(restored.sourceNumericType, expected.sourceNumericType);
			assert.deepStrictEqual([restored.width, restored.height, restored.channels, restored.x, restored.y], [expected.width, expected.height, expected.channels, expected.offsetX, expected.offsetY]);
			const actual = Array.from(restored.data);
			const wanted = Array.from(expected.data);
			assert.strictEqual(actual.length, wanted.length);
			for (let index = 0; index < wanted.length; index++) {
				if (Number.isNaN(wanted[index])) { assert.ok(Number.isNaN(actual[index]), `${format} keeps NaN in ${name}`); }
				else { assert.strictEqual(actual[index], wanted[index], `${format} keeps sample ${index} in ${name}`); }
			}
		}
	}
	const numericCompatibility = analyzeLayerExports(numericLayers);
	assert.strictEqual(numericCompatibility.find(option => option.format === 'psd').compatible, false, '8-bit PSD writer does not claim numeric fidelity');
	assert.match(numericCompatibility.find(option => option.format === 'kra').detail, /exact samples/, 'KRA explains the exact TIFF Visualizer round trip');

	const exportedPsdDocument = decodeLayeredPreview('psd', asArrayBuffer(writeLayerDocument('psd', exportLayers, 2, 1, renderedExport).data));
	assert.deepStrictEqual(Array.from(exportedPsdDocument.data.slice(0, 4)), [22, 55, 88, 255]);
	assert.strictEqual(exportedPsdDocument.layerOrder, 'bottom-to-top', 'PSD decoder declares ag-psd compositing order correctly');
	const psdManagerOrder = exportedPsdDocument.layerAssets;
	assert.deepStrictEqual(psdManagerOrder.map(asset => asset.name), ['Base', 'Levels', 'Curves', 'Hue'], 'PSD filters remain attached above their raster after reopening');
	assert.deepStrictEqual(psdManagerOrder.find(asset => asset.name === 'Levels').adjustment.rgb, exportLayers[1].adjustment.rgb, 'PSD keeps edited Levels values');
	assert.deepStrictEqual(psdManagerOrder.find(asset => asset.name === 'Curves').adjustment, exportLayers[2].adjustment, 'PSD keeps edited curve points');
	assert.deepStrictEqual(psdManagerOrder.find(asset => asset.name === 'Hue').adjustment.colorize, exportLayers[3].adjustment.colorize, 'PSD keeps edited colorize values');
	assert.strictEqual(psdManagerOrder.find(asset => asset.name === 'Hue').adjustment.colorizeEnabled, true, 'PSD keeps Colorize enabled');
	assert.ok(Math.abs(exportedPsdDocument.layerAssets.find(asset => asset.name === 'Base').opacity - 0.5) < 0.01, 'PSD keeps fractional layer opacity');
	const exportedModernXcf = writeLayerDocument('xcf', exportLayers, 2, 1, renderedExport);
	assert.match(new TextDecoder('ascii').decode(exportedModernXcf.data.slice(0, 14)), /gimp xcf v022/);
	const modernXcfDocument = decodeLayeredPreview('xcf', asArrayBuffer(exportedModernXcf.data));
	assert.strictEqual(modernXcfDocument.layerOrder, 'bottom-to-top');
	assert.deepStrictEqual(modernXcfDocument.layerAssets.map(asset => asset.name), ['Base', 'Levels', 'Curves', 'Hue'], 'XCF preserves base-to-top filter order');
	assert.deepStrictEqual(modernXcfDocument.layerAssets.slice(1).map(asset => Math.round(asset.opacity * 100)), [23, 57, 81], 'XCF preserves filter strength');
	assert.deepStrictEqual(modernXcfDocument.layerAssets.slice(1).map(asset => asset.visible), [true, false, true], 'XCF preserves filter visibility');
	assert.ok(modernXcfDocument.layerAssets.some(asset => asset.kind === 'adjustment' && asset.adjustment.type === 'levels'), 'GIMP 3 XCF keeps mapped layer effects editable');
	assert.deepStrictEqual(modernXcfDocument.layerAssets.find(asset => asset.name === 'Curves').adjustment, exportLayers[2].adjustment, 'XCF keeps editable curve points on extension round trips');
	assert.deepStrictEqual(modernXcfDocument.layerAssets.find(asset => asset.name === 'Hue').adjustment, exportLayers[3].adjustment, 'XCF keeps the complete hue/colorize model on extension round trips');
	const colorizedXcf = decodeLayeredPreview('xcf', asArrayBuffer(writeLayerDocument('xcf', [
		{ id: 'gray', kind: 'raster', name: 'Gray', data: new Uint8Array([128, 128, 128, 255]), width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
		{ id: 'colorize', kind: 'adjustment', name: 'Colorize', width: 1, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal', clipped: true, adjustment: { type: 'hue/saturation', master: { hue: 0, saturation: 0, lightness: 0 }, colorize: { hue: 210, saturation: 80, lightness: 0 }, colorizeEnabled: true } },
	], 1, 1, { width: 1, height: 1, data: new Uint8ClampedArray([26, 77, 230, 255]) }).data));
	assert.notStrictEqual(colorizedXcf.data[0], colorizedXcf.data[2], 'XCF initial preview applies colorizing effects instead of showing the grayscale raster source');

	console.log('Layered preview decoders passed: ORA, KRA, PSD/PSB, XCF, and Affinity.');
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});
