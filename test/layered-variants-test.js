'use strict';

/** Layered documents as other programs write them: missing composites, odd masks, damaged layers, unknown modes. */

const assert = require('assert');
const path = require('path');
const { zipSync, strToU8 } = require('fflate');
const { writePsd } = require('ag-psd');

const modules = path.join(__dirname, '..', 'out', 'media', 'modules');
const bytesOf = (...pixels) => new Uint8Array(pixels.flat());
const arrayBuffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const raster = (name, pixels, extra = {}) => ({
	id: name, name, kind: 'raster', data: bytesOf(...pixels), width: pixels.length, height: 1, channels: 4, typeMax: 255,
	visible: true, opacity: 1, blendMode: 'normal', ...extra,
});
const group = (name, extra = {}) => ({ id: name, name, kind: 'group', width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal', ...extra });
const rendered = { width: 2, height: 1, data: new Uint8ClampedArray(8).fill(9) };

async function main() {
	const { decodeLayeredPreview } = await import(path.join(modules, 'layered-preview-decoders.js'));
	const { writeLayerDocument, analyzeLayerExports } = await import(path.join(modules, 'layer-document-writers.js'));
	const { importedBlendMode } = await import(path.join(modules, 'document-blend-modes.js'));
	const { unzipSync } = require('fflate');
	const open = (format, bytes, options) => decodeLayeredPreview(format, arrayBuffer(bytes), options);
	const asset = (document, name) => document.layerAssets.find(candidate => candidate.name === name);
	const psd = (children, extra = {}) => new Uint8Array(writePsd({
		width: 2, height: 1, imageData: { width: 2, height: 1, data: new Uint8ClampedArray(8).fill(255) }, children, ...extra,
	}));
	const psdImage = (...pixels) => ({ left: 0, top: 0, imageData: { width: pixels.length, height: 1, data: new Uint8ClampedArray(pixels.flat()) } });
	const red = [255, 0, 0, 255], blue = [0, 0, 255, 255], gray = [128, 128, 128, 255];

	// ">" inside an attribute value, a comment and CDATA leave the tree intact.
	for (const format of ['ora', 'kra']) {
		const files = unzipSync(writeLayerDocument(format, [raster('base', [red, red]), group('folder'), raster('inner', [blue, blue], { parentId: 'folder' })], 2, 1, rendered).data);
		const xml = format === 'ora' ? 'stack.xml' : 'maindoc.xml';
		const text = new TextDecoder().decode(files[xml]).replace('name="folder"', "name='a > b \"c\"'").replace(/<stack>|<layers>/, '$&<!-- <layer name="no"> --><![CDATA[<layer name="no">]]>');
		const document = open(format, zipSync({ ...files, [xml]: strToU8(text) }));
		assert.deepStrictEqual(document.document.root.map(node => [node.name, (node.children || []).map(child => child.name)]), [['a > b "c"', ['inner']], ['base', []]], format);
	}

	// Without a flattened image the layers are the picture.
	for (const format of ['ora', 'kra']) {
		const files = unzipSync(writeLayerDocument(format, [raster('base', [red, red]), raster('top', [blue, [0, 0, 0, 0]])], 2, 1, rendered).data);
		delete files['mergedimage.png'];
		const structure = open(format, zipSync(files), { previewOnly: true });
		assert.strictEqual(structure.document.compositeMissing, true);
		assert.strictEqual(structure.document.rasterLayerCount, 2);
		for (const name of ['Thumbnails/thumbnail.png', 'preview.png', '']) {
			delete files[name];
			const composed = open(format, zipSync(files));
			assert.deepStrictEqual(Array.from(composed.data), [...blue, ...red], `${format} without a merged image`);
			assert.strictEqual(composed.document.previewKind, 'reconstructed');
			assert.strictEqual(composed.document.previewIsAuthoritative, false);
		}
	}
	const uncomposed = psd([{ name: 'Base', ...psdImage(red, red) }, { name: 'Top', ...psdImage(blue) }], { imageResources: { versionInfo: { hasRealMergedData: false, writerName: '', readerName: '', fileVersion: 1 } } });
	assert.strictEqual(open('psd', uncomposed, { previewOnly: true }).document.compositeMissing, true);
	assert.deepStrictEqual(Array.from(open('psd', uncomposed).data), [...blue, ...red], 'the placeholder composite is not shown');
	assert.deepStrictEqual(Array.from(open('psd', uncomposed, { layersOnly: true, reconstruct: true }).data), [...blue, ...red]);
	const composedPsd = open('psd', psd([{ name: 'Base', ...psdImage(red, red) }], { imageResources: { versionInfo: { hasRealMergedData: true, writerName: '', readerName: '', fileVersion: 1 } } }));
	assert.strictEqual(composedPsd.document.compositeMissing, undefined);
	assert.deepStrictEqual(Array.from(composedPsd.data), Array(8).fill(255));

	// PSD masks.
	const masked = (mask, extra = {}) => asset(open('psd', psd([{ name: 'Masked', ...psdImage(red, red), mask, ...extra }])), 'Masked').rasterMask;
	const pixel = value => ({ width: 1, height: 1, data: new Uint8ClampedArray([value, value, value, 255]) });
	const coverage = mask => [0, 1].map(x => mask && x >= mask.x && x < mask.x + mask.width ? mask.data[x - mask.x] : 0);
	const empty = { left: 0, top: 0, right: 0, bottom: 0 };
	assert.deepStrictEqual(coverage(masked({ ...empty, defaultColor: 0 })), [0, 0], 'Hide All');
	assert.ok(masked({ ...empty, defaultColor: 0 }), 'Hide All is a mask');
	assert.strictEqual(masked({ ...empty, defaultColor: 255 }), undefined, 'Reveal All');
	assert.strictEqual(masked({ ...empty, defaultColor: 0, disabled: true }), undefined);
	assert.deepStrictEqual(coverage(masked({ left: 0, top: 0, right: 1, bottom: 1, defaultColor: 0, userMaskDensity: 0.4, imageData: pixel(255) })), [255, 153], 'density lets the layer through outside the mask too');
	assert.deepStrictEqual(coverage(masked({ left: 0, top: 0, right: 1, bottom: 1, defaultColor: 0, userMaskDensity: 1, imageData: pixel(100) })), [100, 0]);
	assert.deepStrictEqual(coverage(masked({ left: 0, top: 0, right: 1, bottom: 1, defaultColor: 0, imageData: pixel(40) }, { realMask: { left: 0, top: 0, right: 1, bottom: 1, defaultColor: 0, imageData: pixel(200) } })), [40, 0], 'the combined mask wins over the pixel mask alone');

	// Fill opacity, effects and grouped notes.
	const filled = open('psd', psd([
		{ name: 'Half', ...psdImage(red), opacity: 0.5, fillOpacity: 0.4 },
		{ name: 'Glowing', ...psdImage(red), fillOpacity: 0.4, effects: { outerGlow: { enabled: true, size: { units: 'Pixels', value: 3 }, color: { r: 1, g: 2, b: 3 }, blendMode: 'normal', opacity: 1 } } },
		{ name: 'Switched off', ...psdImage(red), effects: { outerGlow: { enabled: false, size: { units: 'Pixels', value: 3 }, color: { r: 1, g: 2, b: 3 }, blendMode: 'normal', opacity: 1 } } },
		...['a', 'b', 'c', 'd'].map(name => ({ name, ...psdImage(red), blendMode: 'dissolve' })),
	]));
	assert.ok(Math.abs(asset(filled, 'Half').opacity - 0.2) < 0.005);
	assert.strictEqual(asset(filled, 'Half').support, 'native');
	assert.strictEqual(asset(filled, 'Glowing').support, 'approximate');
	assert.strictEqual(filled.document.warnings.filter(warning => /layer effects/.test(warning)).length, 1);
	assert.ok(!filled.document.warnings.some(warning => /Switched off/.test(warning)));
	assert.deepStrictEqual(filled.document.warnings.filter(warning => /dissolve/.test(warning)), ['4 layers (“a”, “b”, “c”, …) use dissolve; reconstruction currently approximates them as normal']);

	// Channel 1 of a grayscale document is gray, not red; CMYK inks are refused.
	const curve = [{ input: 0, output: 255 }, { input: 255, output: 0 }];
	for (const [colorMode, expected] of [[3, { red: curve }], [1, { rgb: curve }]]) {
		const bytes = psd([{ name: 'Curves', adjustment: { type: 'curves', channels: [[], curve, [], []] } }]);
		new DataView(bytes.buffer).setUint16(24, colorMode);
		const { type, ...channels } = asset(open('psd', bytes, { layersOnly: true }), 'Curves').adjustment;
		assert.deepStrictEqual(channels, expected, `${type} in colour mode ${colorMode}`);
	}

	// XCF: a pass-through group's children act on the layers below it.
	const xcf = (layers, patch) => { const bytes = writeLayerDocument('xcf', layers, 2, 1, rendered).data.slice(); patch?.(new DataView(bytes.buffer), bytes); return bytes; };
	const shaded = xcf([raster('base', [[200, 100, 0, 255], red]), group('shading', { sourceBlendMode: 'pass through' }), raster('shade', [gray, gray], { parentId: 'shading', blendMode: 'multiply' })]);
	assert.deepStrictEqual(Array.from(open('xcf', shaded).data.slice(0, 4)), [100, 50, 0, 255]);

	// The colour profile is an image parasite, among others; linear images keep only its primaries.
	const word = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
	const text = value => Buffer.concat([word(value.length + 1), Buffer.from(`${value}\0`)]);
	const parasite = (name, data) => Buffer.concat([text(name), word(1), word(data.length), Buffer.from(data)]);
	const parasites = Buffer.concat([parasite('gimp-comment', [65, 0]), parasite('icc-profile', [7, 8, 9])]);
	const small = (version, precision) => {
		const pointer = value => version >= 11 ? Buffer.concat([word(0), word(value)]) : word(value);
		const parts = [], end = () => parts.reduce((sum, part) => sum + part.length, 0);
		const size = pointer(0).length, done = Buffer.alloc(8);
		parts.push(Buffer.from(version ? `gimp xcf v${String(version).padStart(3, '0')}\0` : 'gimp xcf file\0'), word(1), word(1), word(0));
		if (version >= 4) { parts.push(word(precision)); }
		parts.push(word(17), word(1), Buffer.from([0]), word(21), word(parasites.length), parasites, done);
		const layerAt = end() + 3 * size;
		parts.push(pointer(layerAt), pointer(0), pointer(0), word(1), word(1), word(0), text('a'), done);
		const hierarchyAt = end() + 2 * size;
		parts.push(pointer(hierarchyAt), pointer(0), word(1), word(1), word(3));
		const levelAt = end() + 2 * size;
		parts.push(pointer(levelAt), pointer(0), word(1), word(1));
		parts.push(pointer(end() + 2 * size), pointer(0), Buffer.from([10, 20, 30]));
		return open('xcf', new Uint8Array(Buffer.concat(parts)));
	};
	for (const [version, precision, profile] of [[0, 0, [7, 8, 9]], [12, 150, [7, 8, 9]], [12, 100, undefined], [12, 175, undefined]]) {
		const result = small(version, precision);
		assert.deepStrictEqual(result.iccProfile && Array.from(result.iccProfile), profile, `XCF ${version}, precision ${precision}`);
		if (precision !== 100) { assert.deepStrictEqual(Array.from(result.data), [10, 20, 30, 255]); }
	}

	// One damaged layer leaves the others; only a file without any readable one fails.
	const tileLists = view => {
		const found = [];
		// Hierarchy: width 2, height 1, 4 bytes per pixel, then the level pointer.
		for (let at = 0; at + 28 <= view.byteLength; at++) {
			if (view.getUint32(at) === 2 && view.getUint32(at + 4) === 1 && view.getUint32(at + 8) === 4) { found.push(Number(view.getBigUint64(at + 12)) + 8); }
		}
		return found;
	};
	const pair = [raster('base', [red, red]), raster('top', [blue, blue])];
	const damaged = open('xcf', xcf(pair, view => view.setBigUint64(tileLists(view)[0], 0xffffffn)));
	assert.deepStrictEqual(Array.from(damaged.data), [...red, ...red], 'the intact layer is shown');
	assert.strictEqual(damaged.document.root[0].support, 'unsupported');
	assert.ok(damaged.document.warnings.some(warning => /“top” could not be decoded/.test(warning)));
	assert.throws(() => open('xcf', xcf(pair, view => tileLists(view).forEach(at => view.setBigUint64(at, 0xffffffn)))), /outside the file/);
	const emptyLayer = open('xcf', xcf(pair, view => view.setBigUint64(tileLists(view)[0], 0n)));
	assert.deepStrictEqual(Array.from(emptyLayer.data), [...red, ...red], 'a level without tiles is an empty layer');
	assert.deepStrictEqual(emptyLayer.document.warnings, []);
	const newer = open('xcf', xcf(pair, (_view, bytes) => bytes.set(strToU8('031'), 10)));
	assert.deepStrictEqual(Array.from(newer.data), [...blue, ...blue]);
	assert.ok(newer.document.warnings.some(warning => /newer GIMP \(XCF version 31\)/.test(warning)));
	assert.strictEqual(open('xcf', xcf(pair, (_view, bytes) => bytes.set(strToU8('027'), 10))).document.warnings.length, 0);

	// Modes keep their name in formats that have them, and are reported where
	// it is lost. The ones the viewer draws as Normal do so too.
	const shown = importedBlendMode, moded = (id, sourceBlendMode) => raster(id, [gray, gray], { sourceBlendMode, blendMode: shown(sourceBlendMode) });
	const burning = [raster('base', [red, red]), moded('burn', 'color burn'), moded('pin', 'pin light'), moded('less', 'subtract'), moded('dots', 'dissolve')];
	for (const [format, ...modes] of [
		['psd', 'color burn', 'pin light', 'subtract', 'dissolve'], ['kra', 'burn', 'pin_light', 'subtract', 'dissolve'],
		['xcf', 'gimp-43', 'gimp-49', 'gimp-34', 'gimp-1'], ['ora', 'svg:color-burn', 'normal', 'normal', 'normal'],
	]) {
		const written = writeLayerDocument(format, burning, 2, 1, rendered), reopened = open(format, written.data);
		assert.deepStrictEqual(['burn', 'pin', 'less', 'dots'].map(id => asset(reopened, id).blendMode), modes, format);
		assert.deepStrictEqual(written.warnings.filter(warning => /was exported as normal/.test(warning)).sort(),
			format === 'ora' ? ['“dots” blend mode dissolve was exported as normal', '“less” blend mode subtract was exported as normal', '“pin” blend mode pin light was exported as normal'] : [], format);
		assert.strictEqual(analyzeLayerExports(burning).find(option => option.format === format).compatible, format !== 'ora', `${format} menu entry`);
		if (format !== 'ora') { assert.deepStrictEqual(modes.map(shown), ['color burn', 'pin light', 'photoshop-subtract', 'normal'], `${format} is drawn alike again`); }
	}
	// A mode picked in the viewer has no document name to fall back on.
	const picked = writeLayerDocument('xcf', [raster('light', [red, red], { blendMode: 'soft light' }), raster('ratio', [red, red], { blendMode: 'divide' })], 2, 1, rendered);
	assert.deepStrictEqual(['light', 'ratio'].map(id => asset(open('xcf', picked.data), id).blendMode), ['gimp-45', 'normal']);
	assert.ok(picked.warnings.includes('“ratio” blend mode divide was exported as normal'), 'the raw ratio is no document mode');
	const hsv = open('xcf', writeLayerDocument('xcf', [moded('hsv', 'gimp-11')], 2, 1, rendered).data);
	assert.deepStrictEqual([asset(hsv, 'hsv').blendMode, asset(hsv, 'hsv').support, shown('gimp-11')], ['gimp-11', 'native', 'gimp hue'], 'a GIMP mode keeps its variant');

	// Group masks reach the formats that have them.
	const maskedGroup = [group('folder', { rasterMask: { data: bytesOf([255, 40]), width: 2, height: 1, channels: 1, typeMax: 255, offsetX: 0, offsetY: 0 } }), raster('inner', [red, red], { parentId: 'folder' })];
	for (const format of ['psd', 'kra', 'ora', 'xcf']) {
		const written = writeLayerDocument(format, maskedGroup, 2, 1, rendered);
		const mask = asset(open(format, written.data), 'folder').rasterMask;
		if (format === 'psd' || format === 'kra') { assert.deepStrictEqual(Array.from(mask.data), [255, 40], `${format} group mask`); }
		else {
			assert.strictEqual(mask, undefined);
			assert.ok(written.warnings.some(warning => /mask/i.test(warning)), `${format} reports the group mask`);
			assert.strictEqual(analyzeLayerExports(maskedGroup).find(option => option.format === format).compatible, false);
		}
	}
	console.log('Layered document variants passed.');
}

main().catch(error => { console.error(error); process.exit(1); });
