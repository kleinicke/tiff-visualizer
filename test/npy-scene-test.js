/**
 * A NumPy matrix too large to open whole is read from the file in pieces
 * (media/modules/npy-scene.ts). Every level rectangle must hold exactly the
 * stored elements the whole-file decoder returns at the same positions:
 *
 *   - for each dtype and byte order the decoder accepts, with and without a
 *     trailing channel axis;
 *   - through each read strategy: one band, the host's packed rows, and
 *     concurrent row reads, never reading far more than the rectangle needs;
 *   - only C-order 2D matrices past the size limits are taken; stacks, small
 *     arrays, Fortran order and truncated files keep their existing paths.
 *
 * Run with: node test/npy-scene-test.js (after `npm run compile:quick`)
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const moduleUrl = name => pathToFileURL(path.join(root, 'out', 'media', 'modules', name)).href;

function npy(dtype, shape, fill, fortran = false) {
	const bytes = Number(/\d+$/.exec(dtype)[0]);
	let text = `{'descr': '${dtype}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
	const start = Math.ceil((10 + text.length + 1) / 64) * 64;
	text = text.padEnd(start - 11, ' ') + '\n';
	const count = shape.reduce((a, b) => a * b, 1);
	const file = new Uint8Array(start + count * bytes);
	file.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, text.length & 0xff, text.length >> 8]);
	file.set(Buffer.from(text, 'latin1'), 10);
	const view = new DataView(file.buffer, start);
	const le = dtype[0] !== '>';
	const kind = dtype[1];
	for (let i = 0; i < count; i++) {
		const value = fill(i);
		const at = i * bytes;
		if (kind === 'f') {
			if (bytes === 8) { view.setFloat64(at, value, le); } else if (bytes === 4) { view.setFloat32(at, value, le); } else { view.setUint16(at, value & 0x7bff, le); }
		} else if (kind === 'b') { view.setUint8(at, value & 1);
		} else if (bytes === 1) { view.setUint8(at, value & 0xff);
		} else if (bytes === 2) { view.setUint16(at, value & 0xffff, le);
		} else if (bytes === 4) { view.setUint32(at, value >>> 0, le);
		} else { view.setBigUint64(at, BigInt(value >>> 0), le); }
	}
	return file;
}

function reader(file, withRows) {
	const stats = { reads: 0, rows: 0, bytes: 0 };
	const base = {
		async read(offset, length) {
			stats.reads++; stats.bytes += length;
			await null;
			return file.slice(offset, offset + length);
		},
	};
	if (withRows) {
		base.readRows = async (start, stride, width, count) => {
			stats.rows++; stats.bytes += width * count;
			const out = new Uint8Array(width * count);
			for (let i = 0; i < count; i++) { out.set(file.subarray(start + i * stride, start + i * stride + width), i * width); }
			return out.buffer;
		};
	}
	return { reader: base, stats };
}

async function main() {
	const wasm = await import(pathToFileURL(path.join(root, 'media', 'wasm', 'tiff-wasm.js')).href);
	await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', 'tiff-wasm.wasm')) });
	const { ciftiScenePlane, npyScenePlane, isNpyStack, parseNpyHeader } = await import(moduleUrl('npy-header.js'));
	const { npySceneFactors, readNpyRegion, scanNpyPlane } = await import(moduleUrl('npy-scene.js'));
	const { sampleRawPreview } = await import(moduleUrl('native-tiff.js'));
	const decode = bytes => {
		const result = wasm.decode_npy_fast(bytes);
		const out = { width: result.width, height: result.height, channels: result.channels, data: result.take_data_as_f32() };
		result.free();
		return out;
	};

	const transpose = ({ width, height, channels, data }) => ({ width: height, height: width, channels,
		data: data.map((_, i) => data[(i % height) * width + Math.floor(i / height)]) });

	// One row past the canvas side limit, so a small file is still "too large".
	const WIDTH = 32801;
	const fill = i => (i * 2654435761) >>> 7;
	const float = i => i % 977 === 5 ? NaN : i % 1013 === 7 ? -Infinity : ((i * 37) % 100003) / 7 - 5000;
	const layouts = [
		['|u1', [53, WIDTH], fill], ['|b1', [53, WIDTH], fill], ['|i1', [53, WIDTH], fill],
		['<u2', [53, WIDTH], fill], ['>u2', [53, WIDTH], fill], ['<i2', [53, WIDTH], fill],
		['<u4', [41, WIDTH], fill], ['>i4', [41, WIDTH], fill], ['<i8', [29, WIDTH], fill],
		['<f2', [53, WIDTH], fill], ['<f4', [53, WIDTH], float], ['>f4', [53, WIDTH], float],
		['<f8', [29, WIDTH], float], ['>f8', [29, WIDTH], float],
		['|u1', [53, WIDTH, 3], fill], ['<u2', [41, WIDTH, 4], fill], ['<f4', [41, WIDTH, 3], float], ['<f4', [41, WIDTH, 1], float],
		// Tall enough that sampled rows lie more than a band apart.
		['|u1', [700, 40000], fill],
		// Fortran order: stored column by column.
		['|u1', [53, WIDTH], fill, true], ['>u2', [53, WIDTH], fill, true], ['<u2', [53, WIDTH], fill, true],
		['<f4', [53, WIDTH], float, true], ['<f8', [29, WIDTH], float, true],
	];
	let regions = 0;
	for (const [dtype, shape, values, fortran = false] of layouts) {
		const file = npy(dtype, shape, values, fortran);
		const label = `${dtype} ${shape.join('x')}${fortran ? ' Fortran' : ''}`;
		const plane = npyScenePlane(file.subarray(0, 4096), file.length);
		assert.ok(plane, `${label}: taken as a scene`);
		assert.equal(isNpyStack(file.subarray(0, 4096), Math.max(file.length, 8 * 1024 * 1024)), true, `${label}: host reads it in ranges`);
		const whole = fortran ? transpose(decode(npy(dtype, [shape[1], shape[0]], values))) : decode(file);
		assert.deepEqual([plane.width, plane.height, plane.channels], [whole.width, whole.height, whole.channels], `${label}: layout`);
		const [height, width] = shape;
		// The whole-array scan: the same grid elements, and the range of every finite sample.
		for (const factor of [2, 16]) {
			const { reader: source } = reader(file, false);
			const scan = await scanNpyPlane(wasm, sampleRawPreview, source, plane, factor);
			const scanned = /^[<|]u[12]$|^<f4$/.test(dtype) && (dtype !== '<f4' || whole.channels === 1);
			assert.equal(!!scan, scanned, `${label}: scanned as stored`);
			if (!scan) { continue; }
			const levelWidth = Math.ceil(width / factor), levelHeight = Math.ceil(height / factor);
			assert.equal(scan.data.length, levelWidth * levelHeight * whole.channels, `${label} /${factor}: scan size`);
			for (let y = 0; y < levelHeight; y++) {
				for (let x = 0; x < levelWidth; x++) {
					for (let c = 0; c < whole.channels; c++) {
						const stored = whole.data[(y * factor * width + x * factor) * whole.channels + c];
						const got = scan.data[(y * levelWidth + x) * whole.channels + c];
						if (!Object.is(got, stored)) { assert.fail(`${label} /${factor} scan (${x},${y},${c}) is ${got}, stored ${stored}`); }
					}
				}
			}
			let min = Infinity, max = -Infinity;
			for (const value of whole.data) { if (Number.isFinite(value)) { if (value < min) { min = value; } if (value > max) { max = value; } } }
			assert.deepEqual([scan.min, scan.max], [min, max], `${label} /${factor}: range of all samples`);
			assert.equal(scan.bytesRead, file.length - plane.dataOffset, `${label}: read once`);
			regions++;
		}
		for (const factor of [1, 2, 4, 16]) {
			const levelWidth = Math.ceil(width / factor), levelHeight = Math.ceil(height / factor);
			const rects = [
				{ x: 0, y: 0, width: Math.min(levelWidth, 300), height: Math.min(levelHeight, 20) },
				{ x: levelWidth - 7, y: levelHeight - Math.min(3, levelHeight), width: 7, height: Math.min(3, levelHeight) },
				{ x: Math.floor(levelWidth / 2), y: 1, width: Math.min(513, levelWidth - Math.floor(levelWidth / 2)), height: levelHeight - 1 },
				{ x: 0, y: 0, width: levelWidth, height: levelHeight },
			];
			for (const rect of rects) {
				for (const withRows of [false, true]) {
					const { reader: source, stats } = reader(file, withRows);
					const piece = await readNpyRegion(source, plane, factor, rect).catch(e => { throw new Error(`${label} /${factor} ${JSON.stringify(rect)} ${plane.width}x${plane.height}: ${e.message}`); });
					const got = decode(new Uint8Array(piece.buffer));
					assert.deepEqual([got.width, got.height, got.channels], [rect.width, rect.height, whole.channels], `${label} /${factor}: size`);
					for (let y = 0; y < rect.height; y++) {
						for (let x = 0; x < rect.width; x++) {
							const from = ((rect.y + y) * factor * width + (rect.x + x) * factor) * whole.channels;
							const to = (y * rect.width + x) * whole.channels;
							for (let c = 0; c < whole.channels; c++) {
								if (!Object.is(got.data[to + c], whole.data[from + c])) {
									assert.fail(`${label} /${factor} rect ${JSON.stringify(rect)} rows=${withRows}: (${x},${y},${c}) is ${got.data[to + c]}, stored ${whole.data[from + c]}`);
								}
							}
						}
					}
					assert.equal(piece.bytesRead, stats.bytes, `${label}: reported bytes`);
					const needed = rect.width * rect.height * factor * plane.itemBytes * plane.channels;
					assert.ok(stats.bytes <= Math.max(8 * 1024 * 1024, 2 * needed), `${label} /${factor}: read ${stats.bytes} bytes for ${needed}`);
					regions++;
				}
			}
		}
	}

	// The three read strategies each ran on the tall layout.
	{
		const file = npy('|u1', [700, 40000], fill);
		const plane = npyScenePlane(file.subarray(0, 4096), file.length);
		const overview = { x: 0, y: 0, width: 2500, height: 44 };
		const rows = reader(file, true);
		await readNpyRegion(rows.reader, plane, 16, overview);
		assert.deepEqual([rows.stats.rows, rows.stats.reads], [1, 0], 'host rows read the overview in one request');
		const plain = reader(file, false);
		await readNpyRegion(plain.reader, plane, 16, overview);
		assert.equal(plain.stats.reads, 44, 'one read per sampled row otherwise');
		assert.equal(plain.stats.bytes, 44 * (2499 * 16 + 1), 'only the sampled rows are read');
		const tile = reader(file, false);
		await readNpyRegion(tile.reader, plane, 1, { x: 512, y: 0, width: 512, height: 512 });
		assert.equal(tile.stats.reads, 512, 'a narrow tile of a wide matrix reads its own columns');
		const band = reader(file, false);
		await readNpyRegion(band.reader, plane, 1, { x: 0, y: 100, width: 40000, height: 64 });
		assert.equal(band.stats.reads, 1, 'adjacent rows are one read');
	}

	// What is not taken.
	const header = (dtype, shape, fortran) => npy(dtype, shape.map(() => 1), () => 0, fortran) && (() => {
		const file = npy(dtype, [1, 1], () => 0);
		const text = `{'descr': '${dtype}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': (${shape.join(', ')}), }`;
		const start = Math.ceil((10 + text.length + 1) / 64) * 64;
		const out = new Uint8Array(start);
		out.set(file.subarray(0, 8));
		out[8] = (start - 10) & 0xff; out[9] = (start - 10) >> 8;
		out.set(Buffer.from(text.padEnd(start - 11, ' ') + '\n', 'latin1'), 10);
		return out;
	})();
	const GB = 2 ** 30;
	assert.ok(npyScenePlane(header('<f4', [24000, 24000]), 3 * GB), 'a 576 MP float matrix');
	assert.ok(npyScenePlane(header('<f8', [70000, 70000]), 40 * GB), 'a matrix past 4 GB');
	assert.ok(npyScenePlane(header('<f4', [12000, 12000]), GB), '144 M samples open as a scene');
	assert.equal(npyScenePlane(header('<f4', [8000, 8000]), GB), null, 'an ordinary matrix opens whole');
	assert.equal(npyScenePlane(header('|u1', [8000, 8000, 3]), GB) !== null, true, '192 M samples of RGB');
	assert.equal(npyScenePlane(header('<f4', [24000, 24000]), GB), null, 'a truncated file');
	assert.ok(npyScenePlane(header('<f4', [24000, 24000], true), 3 * GB).columnMajor, 'Fortran order');
	assert.equal(npyScenePlane(header('|u1', [24000, 24000, 3], true), 3 * GB), null, 'Fortran order with channels');
	assert.equal(isNpyStack(header('<f4', [9, 2000, 2000], true), 3 * GB), false, 'a Fortran-order stack');
	assert.equal(npyScenePlane(header('<f4', [5, 24000, 24000]), 20 * GB), null, 'a stack keeps plane navigation');
	assert.equal(npyScenePlane(header('<c8', [24000, 24000]), 6 * GB), null, 'complex values');
	assert.equal(npyScenePlane(header('<U4', [24000, 24000]), 12 * GB), null, 'text');
	assert.equal(isNpyStack(header('<f4', [5, 2000, 2000]), 80e6), true, 'stacks still read in ranges');
	assert.equal(isNpyStack(header('<f4', [8000, 8000]), GB), false, 'ordinary matrices are still read whole');
	assert.equal(isNpyStack(header('<f4', [9, 24000, 24000]), 20 * GB), true, 'a stack past 4 GB reads one plane at a time');
	assert.equal(isNpyStack(header('<f4', [100000, 3]), 1.3e6), true, 'a small file too long for a canvas');
	assert.equal(isNpyStack(header('<f4', [500, 3]), 1.3e6), false, 'a small matrix is read whole');
	assert.deepEqual((({ width, height }) => [width, height])(npyScenePlane(header('<f4', [100000]), 1.3e6)), [100000, 1], 'a long vector is one row');
	assert.ok(parseNpyHeader(header('<f4', [3, 4]).buffer), 'test headers are valid');

	// Python literals NumPy accepts; Rust reads the same ones (npy_header.rs).
	const literal = text => Uint8Array.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, text.length & 0xff, text.length >> 8, ...Buffer.from(text, 'latin1')]).buffer;
	for (const text of [
		"{'descr' : '<i2' , 'fortran_order' : False , 'shape' : ( 2L , 3L ) }",
		'{"shape":[2,3],"fortran_order":False,"descr":"<i2"}',
	]) {
		const { dtype, shape } = parseNpyHeader(literal(text));
		assert.deepEqual([dtype, shape], ['<i2', [2, 3]], text);
	}
	assert.equal(parseNpyHeader(literal("{'descr': 'float32', 'fortran_order': False, 'shape': (2, 3), }")).dtype, '=f4');
	assert.equal(parseNpyHeader(literal("{'descr': '<f4', 'shape': (2, 3), }")), null, 'an undeclared order');
	assert.equal(parseNpyHeader(literal("{'descr': [('a', '<f4')], 'fortran_order': False, 'shape': (2, 3), }")), null, 'records open in Rust');

	// CIFTI-2 matrices: dimensions 5 and 6 of a NIfTI-2 header.
	const cifti = (columns, rows, { slope = 1, little = true, type = 16, first = 1 } = {}) => {
		const bytes = new Uint8Array(544);
		const view = new DataView(bytes.buffer);
		view.setInt32(0, 540, little);
		bytes.set([0x6e, 0x2b, 0x32, 0], 4);
		view.setInt16(12, type, little);
		[6, first, 1, 1, 1, columns, rows, 1].forEach((n, i) => view.setBigInt64(16 + i * 8, BigInt(n), little));
		view.setBigInt64(168, 640n, little);
		view.setFloat64(176, slope, little);
		return bytes;
	};
	for (const little of [true, false]) {
		assert.deepEqual(ciftiScenePlane(cifti(3, 91282, { little }), 5e6),
			{ dtype: little ? '<f4' : '>f4', itemBytes: 4, width: 3, height: 91282, channels: 1, dataOffset: 640, channelAxis: false });
	}
	assert.equal(ciftiScenePlane(cifti(3, 91282), 640 + 3 * 91282 * 4 - 1), null, 'a truncated matrix');
	assert.equal(ciftiScenePlane(cifti(360, 360), 5e6), null, 'a parcellated matrix opens whole');
	assert.equal(ciftiScenePlane(cifti(3, 91282, { slope: 2 }), 5e6), null, 'a scaled matrix');
	assert.equal(ciftiScenePlane(cifti(3, 91282, { type: 32 }), 5e6), null, 'complex values');
	assert.equal(ciftiScenePlane(cifti(3, 91282, { first: 2 }), 5e7), null, 'an ordinary volume');

	assert.deepEqual(npySceneFactors(24000, 24000), [1, 2, 4, 8, 16]);
	assert.deepEqual(npySceneFactors(16384, 16384), [1, 2, 4, 8]);
	assert.deepEqual(npySceneFactors(70000, 100), [1, 2, 4], 'a level never exceeds the canvas side');

	console.log(`ok - NumPy scene regions hold the stored elements (${layouts.length} layouts, ${regions} regions)`);
}

main().catch(error => { console.error(error); process.exit(1); });
