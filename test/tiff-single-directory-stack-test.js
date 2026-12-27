/** Stacks that have a directory for their first plane only: every plane must be listed and read. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const WIDTH = 50, HEIGHT = 40, PLANES = 6;
const sample = (plane, x, y) => 1000 * plane + 50 * y + x;

/** A 16-bit TIFF of one directory with all planes behind it, and the tags that say so. */
function stack({ little = true, extra = [], rows = HEIGHT, gap = 0, planes = PLANES, wholeCount = false }) {
	const pixels = Buffer.alloc(planes * WIDTH * HEIGHT * 2);
	for (let i = 0; i < pixels.length / 2; i++) {
		const value = sample(Math.floor(i / (WIDTH * HEIGHT)), i % WIDTH, Math.floor(i / WIDTH) % HEIGHT);
		if (little) { pixels.writeUInt16LE(value, i * 2); } else { pixels.writeUInt16BE(value, i * 2); }
	}
	const u16 = (buffer, value, at) => little ? buffer.writeUInt16LE(value, at) : buffer.writeUInt16BE(value, at);
	const u32 = (buffer, value, at) => little ? buffer.writeUInt32LE(value, at) : buffer.writeUInt32BE(value, at);
	const strips = Math.ceil(HEIGHT / rows), stripBytes = rows * WIDTH * 2, start = 4096;
	const list = values => { const bytes = Buffer.alloc(values.length * 4); values.forEach((value, i) => u32(bytes, value, i * 4)); return bytes; };
	const offsets = Array.from({ length: strips }, (_, i) => start + i * (stripBytes + gap));
	const counts = Array.from({ length: strips }, (_, i) => wholeCount ? pixels.length : Math.min(stripBytes, WIDTH * HEIGHT * 2 - i * stripBytes));
	const tags = [[256, 4, [WIDTH]], [257, 4, [HEIGHT]], [258, 3, [16]], [259, 3, [1]], [262, 3, [1]], [273, 4, offsets], [277, 3, [1]], [278, 4, [rows]], [279, 4, counts], ...extra]
		.sort((a, b) => a[0] - b[0]);
	const file = Buffer.alloc(start + pixels.length);
	file.write(little ? 'II' : 'MM'); u16(file, 42, 2); u32(file, 8, 4); u16(file, tags.length, 8);
	let values = 10 + tags.length * 12 + 4;
	tags.forEach(([tag, type, value], i) => {
		const at = 10 + i * 12;
		const bytes = Buffer.isBuffer(value) ? value : list(value);
		const count = type === 2 ? bytes.length : type === 5 ? bytes.length / 8 : value.length;
		u16(file, tag, at); u16(file, type, at + 2); u32(file, count, at + 4);
		if (type === 3 && count === 1) { u16(file, value[0], at + 8); }
		else if (bytes.length <= 4) { bytes.copy(file, at + 8); }
		else { bytes.copy(file, values); u32(file, values, at + 8); values += bytes.length + (bytes.length & 1); }
	});
	assert.ok(values <= start);
	pixels.copy(file, start);
	return file;
}
const text = value => Buffer.from(`${value}\0`);
const imagej = images => [270, 2, text(`ImageJ=1.54f\nimages=${images}\nchannels=2\nslices=${images / 2}\nhyperstack=true\n`)];

async function main() {
	global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm')) };
	const { getWasmModule } = await import('../out/media/modules/tiff-wasm-wrapper.js');
	const wasm = await getWasmModule();
	const { RangedTiff } = await import('../out/media/modules/ranged-tiff.js');
	const { MemoryByteSource } = await import('../out/media/modules/tiff-byte-source.js');
	const { countTiffImages } = await import('../out/media/modules/ranged-datasets.js');
	const open = file => RangedTiff.open(new MemoryByteSource(new Uint8Array(file).buffer), wasm);
	const images = file => countTiffImages((offset, length) => new Uint8Array(file.subarray(offset, offset + length)), 4);

	const cases = {
		'an ImageJ stack': { little: false, extra: [imagej(PLANES)] },
		'an ImageJ stack in strips': { extra: [imagej(PLANES)], rows: 16 },
		'a MetaMorph stack': { extra: [[33629, 5, Buffer.alloc(PLANES * 8)]], rows: 7 },
		'a volume': { extra: [[32997, 4, [PLANES]]], wholeCount: true },
		'a shortened tifffile stack': { extra: [[270, 2, text(`{"shape": [2, 3, ${HEIGHT}, ${WIDTH}], "truncated": true}`)]] },
	};
	for (const [name, options] of Object.entries(cases)) {
		const file = stack(options);
		const tiff = await open(file);
		assert.equal(tiff.chainLength, PLANES, name);
		assert.ok(tiff.pageDirectory.every(page => page.kind === 'image' && page.width === WIDTH && page.height === HEIGHT), name);
		assert.ok(await images(file) > 1, `${name} is read in parts`);
		for (let plane = 0; plane < PLANES; plane++) {
			for (const rect of [null, { x: 3, y: 18, width: 20, height: 9 }]) {
				const part = await tiff.read(plane, rect);
				const decoded = wasm.decode_tiff_page(part.bytes, 0);
				const data = decoded.get_data_as_f32();
				for (let y = 0; y < part.height; y++) {
					for (let x = 0; x < part.width; x++) { assert.equal(data[y * part.width + x], sample(plane, part.x + x, part.y + y), `${name}, plane ${plane}`); }
				}
				decoded.free();
			}
		}
		await tiff.metadata(PLANES - 1);
	}

	const short = stack({ extra: [imagej(PLANES)] });
	assert.equal((await open(short.subarray(0, 4096 + 4.5 * WIDTH * HEIGHT * 2))).chainLength, 4, 'planes that are cut off are not listed');
	assert.equal((await open(stack({ extra: [imagej(PLANES)], rows: 16, gap: 2 }))).chainLength, 1, 'strips with gaps say nothing about further planes');
	assert.equal((await open(stack({ extra: [imagej(PLANES)], planes: 1 }))).chainLength, 1);
	const plain = stack({ extra: [[270, 2, text('images=6')]] });
	assert.equal((await open(plain)).chainLength, 1);
	assert.equal(await images(plain), 1);
	console.log('Every plane of a stack behind one directory is listed and read.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
