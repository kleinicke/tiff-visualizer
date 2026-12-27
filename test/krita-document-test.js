'use strict';

/** Krita documents: animation frames, clones, fills, the canvas background, colour spaces and layer extents. */

const assert = require('assert');
const path = require('path');
const { zipSync, strToU8 } = require('fflate');

const modules = path.join(__dirname, '..', 'out', 'media', 'modules');
const TILE = 64;

/** A paint device with raw tiles, each filled with one pixel: [x, y, pixel bytes]. */
function device(pixelSize, tiles) {
	const parts = [Buffer.from(`VERSION 2\nTILEWIDTH ${TILE}\nTILEHEIGHT ${TILE}\nPIXELSIZE ${pixelSize}\nDATA ${tiles.length}\n`)];
	for (const [x, y, pixel] of tiles) {
		const data = Buffer.alloc(TILE * TILE * pixelSize, Buffer.from(pixel));
		parts.push(Buffer.from(`${x},${y},LZF,${data.length + 1}\n`), Buffer.from([0]), data);
	}
	return new Uint8Array(Buffer.concat(parts));
}
const u16 = values => Array.from(new Uint8Array(Uint16Array.from(values).buffer));
// Krita stores 8-bit RGB as BGRA.
const RED = [0, 0, 255, 255], GREEN = [0, 255, 0, 255], BLUE = [255, 0, 0, 255], CLEAR = [0, 0, 0, 0];

async function main() {
	const { decodeLayeredPreview } = await import(path.join(modules, 'layered-preview-decoders.js'));
	const open = (layers, files, { image = '', extra = '', size = [128, 64], options } = {}) => {
		const bytes = zipSync({
			mimetype: strToU8('application/x-krita'),
			'maindoc.xml': strToU8(`<DOC><IMAGE name="Doc" colorspacename="RGBA" width="${size[0]}" height="${size[1]}" ${image}><layers>${layers}</layers>${extra}</IMAGE></DOC>`),
			...Object.fromEntries(Object.entries(files).map(([name, data]) => [`Doc/${name}`, typeof data === 'string' ? strToU8(data) : Uint8Array.from(data)])),
		});
		return decodeLayeredPreview('kra', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), options);
	};
	const layer = (name, attrs = '', masks = '') => `<layer name="${name}" uuid="{${name}}" nodetype="paintlayer" filename="${name}" opacity="255" visible="1" compositeop="normal" ${attrs}><masks>${masks}</masks></layer>`;
	const asset = (result, name) => result.layerAssets.find(candidate => candidate.name === name);
	const place = ({ x, y, width, height }) => [x, y, width, height];
	const pixel = (result, x, y = 0) => Array.from(result.data.slice((y * result.width + x) * 4, (y * result.width + x) * 4 + 4));

	// A layer has the size of its tiles, unless the pixels around them are visible.
	const spread = { 'layers/a': device(4, [[64, 0, RED], [-640, 0, RED]]) };
	const small = open(layer('a'), spread);
	assert.deepStrictEqual(place(asset(small, 'a')), [64, 0, 64, 64]);
	assert.deepStrictEqual([pixel(small, 63), pixel(small, 64)], [CLEAR, [255, 0, 0, 255]]);
	const surrounded = open(layer('a'), { ...spread, 'layers/a.defaultpixel': GREEN });
	assert.deepStrictEqual(place(asset(surrounded, 'a')), [0, 0, 128, 64]);
	assert.deepStrictEqual([pixel(surrounded, 63), pixel(surrounded, 64)], [[0, 255, 0, 255], [255, 0, 0, 255]]);
	const empty = open(layer('a') + layer('b'), { 'layers/a': device(4, []), 'layers/b': device(4, [[0, 0, BLUE]]) });
	assert.deepStrictEqual(place(asset(empty, 'a')), [0, 0, 1, 1]);
	assert.deepStrictEqual(pixel(empty, 0), [0, 0, 255, 255]);

	// The layers come with the document's colour profile.
	const tagged = open(layer('a'), { ...spread, 'annotations/icc': [1, 2, 3] }, { options: { layersOnly: true } });
	assert.deepStrictEqual([Array.from(tagged.iccProfile), tagged.iccChannels], [[1, 2, 3], 3]);

	// The frame on display is the last key at or before the current time, with its own offset.
	const keyframes = '<keyframes><channel name="content"><keyframe frame="a.f3" time="30"/><keyframe frame="a" time="0"><offset x="0" y="0"/></keyframe><keyframe frame="a.f2" time="10"><offset x="64" y="0"/></keyframe></channel></keyframes>';
	const frames = { 'layers/a.keyframes.xml': keyframes, 'layers/a': device(4, [[0, 0, RED]]), 'layers/a.f2': device(4, [[0, 0, GREEN]]), 'layers/a.f3': device(4, [[0, 0, BLUE]]) };
	const animated = time => open(layer('a', 'keyframes="a.keyframes.xml"'), frames, { extra: `<animation><currentTime type="value" value="${time}"/></animation>` });
	assert.deepStrictEqual([[0, 0], [9, 0], [10, 64], [29, 64], [99, 0]].map(([time, x]) => pixel(animated(time), x)),
		[[255, 0, 0, 255], [255, 0, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
	const indexed = open(layer('a', 'keyframes="a.keyframes.xml"'), { ...frames, 'animation/index.xml': '<animation><currentTime type="value" value="12"/></animation>' });
	assert.deepStrictEqual(pixel(indexed, 64), [0, 255, 0, 255]);
	const maskFrames = '<keyframes><channel name="content"><keyframe frame="m.pixelselection" time="0"/><keyframe frame="m.pixelselection.f1" time="5"/></channel></keyframes>';
	const animatedMask = open(layer('a', '', '<mask name="m" nodetype="transparencymask" filename="m" visible="1" keyframes="m.keyframes.xml"/>'), {
		'layers/a': device(4, [[0, 0, RED]]), 'layers/m.keyframes.xml': maskFrames, 'layers/m.pixelselection': device(1, [[0, 0, [255]]]), 'layers/m.pixelselection.f1': device(1, [[0, 0, [51]]]),
	}, { extra: '<animation><currentTime value="7"/></animation>' });
	assert.deepStrictEqual(pixel(animatedMask, 0), [255, 0, 0, 51]);

	// Krita paints the canvas background under everything.
	const background = value => open(layer('a'), { 'layers/a': device(4, [[64, 0, RED]]) }, { extra: `<ProjectionBackgroundColor ColorData="${value}"/>` });
	const white = background('/////w==');
	assert.deepStrictEqual([pixel(white, 0), pixel(white, 64)], [[255, 255, 255, 255], [255, 0, 0, 255]]);
	assert.deepStrictEqual(white.document.root.map(node => node.name), ['a', 'Canvas background']);
	assert.strictEqual(background('////AA==').layerAssets.length, 1, 'a transparent background is no layer');
	assert.strictEqual(background('not base64!').layerAssets.length, 1);

	// Several transparency masks on one layer multiply.
	const mask = (name, attrs = 'visible="1"') => `<mask name="${name}" nodetype="transparencymask" filename="${name}" ${attrs}/>`;
	const maskFiles = { 'layers/m1.pixelselection': device(1, [[0, 0, [128]]]), 'layers/m2.pixelselection': device(1, [[0, 0, [100]], [64, 0, [100]]]) };
	const masked = open(layer('a', '', mask('m1') + mask('m2')), { 'layers/a': device(4, [[0, 0, RED], [64, 0, RED]]), ...maskFiles });
	assert.deepStrictEqual([pixel(masked, 0), pixel(masked, 64)], [[255, 0, 0, 50], CLEAR]);

	// Solid fills have a colour and a selection.
	const fill = '<layer name="f" uuid="{f}" nodetype="generatorlayer" generatorname="color" filename="f" opacity="255" visible="1" compositeop="normal"/>';
	const config = '<params version="1"><param type="color" name="color"><![CDATA[<!DOCTYPE color><color channeldepth="U8"><RGB r="1" g="0.501960813999176" b="0" space="sRGB built-in"/></color>]]></param></params>';
	const filled = open(fill, { 'layers/f.filterconfig': config, 'layers/f.pixelselection': device(1, [[64, 0, [255]]]) });
	assert.deepStrictEqual([pixel(filled, 0), pixel(filled, 64)], [CLEAR, [255, 128, 0, 255]]);

	// A clone draws its source at an offset, with (0) or without (1) the source's masks.
	const clone = (name, source, attrs = '') => `<layer name="${name}" uuid="{${name}}" nodetype="clonelayer" clonefrom="${source}" clonefromuuid="{${source}}" filename="${name}" opacity="255" visible="1" compositeop="normal" ${attrs}/>`;
	const paint = { 'layers/a': device(4, [[0, 0, RED]]), 'layers/m1.pixelselection': device(1, [[0, 0, [128]]]) };
	const cloned = open(clone('c', 'a', 'clonetype="0" x="64" y="0"') + layer('a', '', mask('m1')), paint);
	assert.deepStrictEqual([pixel(cloned, 0), pixel(cloned, 64)], [[255, 0, 0, 128], [255, 0, 0, 128]]);
	assert.strictEqual(asset(cloned, 'c').data, asset(cloned, 'a').data, 'the pixels are shared');
	assert.deepStrictEqual(pixel(open(clone('c', 'a', 'clonetype="1" x="64" y="0"') + layer('a', '', mask('m1')), paint), 64), [255, 0, 0, 255]);
	const hidden = open(clone('c2', 'c', 'x="0" y="0"') + clone('c', 'a', 'visible="0" x="64" y="0"') + layer('a', 'visible="0"'), paint);
	assert.deepStrictEqual([pixel(hidden, 0), pixel(hidden, 64)], [CLEAR, [255, 0, 0, 255]], 'a clone of a clone, with hidden sources');
	const folder = `<layer name="g" uuid="{g}" nodetype="grouplayer" opacity="255" visible="1" filename="g"><layers>${layer('a')}</layers></layer>`;
	const group = open(clone('c', 'g', 'opacity="128" x="64" y="0"') + folder, paint);
	assert.deepStrictEqual([pixel(group, 0), pixel(group, 64)], [[255, 0, 0, 255], [255, 0, 0, 128]]);
	assert.strictEqual(new Set(group.layerAssets.map(item => item.nodeId)).size, 4);
	const orphan = open(clone('c', 'nowhere') + clone('d', 'e') + clone('e', 'd') + layer('a'), paint);
	assert.deepStrictEqual(orphan.layerAssets.map(item => item.name), ['a']);
	assert.strictEqual(orphan.document.warnings.filter(warning => /its source/.test(warning)).length, 3);

	// Colour spaces: inks and Lab become RGB, and 16-bit samples stay.
	const space = (id, size, stored) => open(layer('a', `colorspacename="${id}"`), { 'layers/a': device(size, [[0, 0, stored]]) });
	const cmyk = space('CMYK', 5, [255, 0, 51, 0, 255]);
	assert.deepStrictEqual(pixel(cmyk, 0), [0, 255, 204, 255]);
	assert.strictEqual(asset(cmyk, 'a').support, 'approximate');
	const deepCmyk = space('CMYKAU16', 10, u16([65535, 0, 0, 32768, 65535]));
	assert.deepStrictEqual([deepCmyk.bitDepth, ...pixel(deepCmyk, 0)], [16, 0, 32767, 32767, 65535]);
	// sRGB red is Lab (D50) 54.29, 80.81, 69.89; within a level of 8-bit.
	const lab = pixel(space('LABA', 8, u16([54.29, 80.81, 69.89].map((value, index) => index ? (value + 128) * 257 : value * 655.35).concat(65535))), 0);
	[65535, 0, 0, 65535].forEach((value, channel) => assert.ok(Math.abs(lab[channel] - value) <= 257, `Lab red ${lab}`));
	assert.deepStrictEqual(pixel(space('LABAU8', 4, [255, 128, 128, 255]), 0).map(value => value > 252), [true, true, true, true]);
	const deep = space('RGBA16', 8, u16([1, 2, 3, 65535]));
	assert.deepStrictEqual([deep.data.constructor.name, ...pixel(deep, 0)], ['Uint16Array', 3, 2, 1, 65535]);

	// Files from before Krita's second syntax version name the type "layertype".
	const old = open('<layer name="a" layertype="paintlayer" filename="a" opacity="255" visible="1"/>', { 'layers/a': device(4, [[0, 0, RED]]) });
	assert.deepStrictEqual(pixel(old, 0), [255, 0, 0, 255]);
	console.log('Krita documents passed.');
}

main().catch(error => { console.error(error); process.exit(1); });
