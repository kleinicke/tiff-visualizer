/**
 * Large FITS cubes, multi-extension files and NetCDF files open by range (Rust
 * `SparseFile`, driven by media/modules/ranged-source.ts). Every plane read
 * that way must equal the whole-file decode bit for bit, planes beyond 4 GB
 * must be reachable, and `readsInRanges` must keep single images on the
 * whole-file read.
 *
 * Run with: node test/ranged-datasets-test.js (after `npm run compile`)
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const NEED = /\[need-range:(\d+):(\d+)\]/g;

/** Repeats the page's loop: decode, read what is asked for, decode again. */
function rangedDecoder(decodeRanged, read, size) {
	const pieces = [];
	const stats = { bytesRead: 0, trips: 0 };
	const decode = options => {
		for (let trip = 0; trip <= 256; trip++) {
			const blob = Buffer.concat(pieces.map(piece => piece.bytes));
			try {
				const result = decodeRanged(new Uint8Array(blob), Float64Array.from(pieces.map(p => p.offset)),
					Uint32Array.from(pieces.map(p => p.bytes.length)), size, JSON.stringify(options));
				stats.trips = trip;
				return result;
			} catch (error) {
				const needed = [...String(error?.message ?? error).matchAll(NEED)];
				if (!needed.length) { throw error; }
				for (const need of needed) {
					const [offset, length] = [Number(need[1]), Number(need[2])];
					assert.ok(length > 0 && offset + length <= size, `asked for ${offset}+${length} of ${size} bytes`);
					stats.bytesRead += length;
					pieces.push({ offset, bytes: read(offset, length) });
				}
			}
		}
		throw new Error('too many reads');
	};
	return { decode, stats };
}

const FIELDS = ['width', 'height', 'channels', 'bits_per_sample', 'sample_format', 'type_min', 'type_max', 'source_numeric_type', 'metadata_json'];
function assertSame(whole, ranged, label) {
	for (const key of FIELDS) { assert.deepEqual(ranged[key], whole[key], `${label}: ${key}`); }
	assert.ok(Buffer.from(whole.take_data_as_f32().buffer).equals(Buffer.from(ranged.take_data_as_f32().buffer)), `${label}: samples differ`);
}

function fitsHdu(cards, data = Buffer.alloc(0)) {
	const header = [...cards, 'END'].map(card => card.padEnd(80)).join('');
	const pad = length => Math.ceil(length / 2880) * 2880;
	return Buffer.concat([Buffer.from(header.padEnd(pad(header.length)), 'latin1'), data, Buffer.alloc(pad(data.length) - data.length)]);
}
const card = (key, value) => `${key.padEnd(8)}= ${typeof value === 'number' ? String(value).padStart(20) : value}`;
const axes = shape => [card('NAXIS', shape.length), ...shape.map((size, i) => card(`NAXIS${i + 1}`, size))];
function shorts(count, seed) {
	const data = Buffer.alloc(count * 2);
	for (let i = 0; i < count; i++) { data.writeInt16BE(((i * 7919 + seed) % 65536) - 32768, i * 2); }
	return data;
}

function planes(metadataJson) {
	const list = [{}];
	for (const selector of JSON.parse(metadataJson).selectors || []) {
		const size = selector.size ?? selector.labels?.length ?? 1;
		for (const index of new Set([size >> 1, size - 1])) { list.push({ [selector.name]: index }); }
	}
	return list;
}

/** Every NetCDF sample by range, and one plane of a 40 GB file. */
async function compareNetcdf(core, samples) {
	const codec = await import(path.join(root, 'media', 'wasm', 'codec-wasm.js'));
	await codec.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', 'codec-wasm.wasm')) });
	let compared = 0;
	for (const name of fs.readdirSync(samples).filter(name => /\.(?:nc|h5)$/.test(name))) {
		const file = fs.readFileSync(path.join(samples, name));
		const wasm = file[0] === 0x89 ? codec : core;
		const whole = options => wasm.decode_netcdf_fast(new Uint8Array(file), JSON.stringify(options));
		const ranged = rangedDecoder(wasm.decode_netcdf_ranged, (offset, length) => file.subarray(offset, offset + length), file.length);
		for (const { name: variableName } of JSON.parse(whole({}).metadata_json).variables) {
			let first;
			try { first = whole({ variableName }); } catch (error) {
				assert.throws(() => ranged.decode({ variableName }), thrown => String(thrown) === String(error));
				continue;
			}
			for (const indices of planes(first.metadata_json)) {
				assertSame(whole({ variableName, indices }), ranged.decode({ variableName, indices }), `${name} ${variableName} ${JSON.stringify(indices)}`);
				compared++;
			}
		}
	}
	assert.ok(compared > 60, `only ${compared} NetCDF planes compared`);

	// CDF-5, `t(time, y, x)` of int16: 10000 steps of 2000 x 1000.
	const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32BE(value); return b; };
	const u64 = value => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(value)); return b; };
	const text = value => Buffer.concat([u64(value.length), Buffer.from(value.padEnd(Math.ceil(value.length / 4) * 4, '\0'))]);
	const shape = [10_000, 1000, 2000];
	const planeBytes = shape[1] * shape[2] * 2;
	const header = begin => Buffer.concat([Buffer.from('CDF\x05', 'latin1'), u64(0),
		u32(10), u64(3), ...['time', 'y', 'x'].flatMap((name, i) => [text(name), u64(shape[i])]), u32(0), u64(0),
		u32(11), u64(1), text('t'), u64(3), u64(0), u64(1), u64(2), u32(0), u64(0), u32(3), u64(planeBytes * shape[0]), u64(begin)]);
	const start = header(0).length;
	const head = header(start);
	const huge = rangedDecoder(core.decode_netcdf_ranged, (offset, length) => {
		const bytes = Buffer.alloc(length);
		for (let i = 0; i < length; i++) {
			const at = offset + i;
			const plane = Math.floor((at - start) / planeBytes);
			bytes[i] = at < start ? head[at] : (at - start) % 2 ? plane & 255 : plane >> 8;
		}
		return bytes;
	}, start + planeBytes * shape[0]);
	const last = huge.decode({ indices: { time: 9999 } }).take_data_as_f32();
	assert.ok(last.length === 2_000_000 && last.every(value => value === 9999), 'the last step of a 40 GB variable');
	assert.ok(huge.stats.bytesRead < planeBytes + 300_000, `read ${huge.stats.bytesRead} bytes for one step`);
	return compared;
}

async function main() {
	const { readsInRanges, DATASET_RANGE_MIN_BYTES, DATASET_PROBE_BYTES } = await import(path.join(root, 'out', 'media', 'modules', 'ranged-datasets.js'));
	const wasm = await import(path.join(root, 'media', 'wasm', 'tiff-wasm.js'));
	await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', 'tiff-wasm.wasm')) });

	const samples = path.join(root, 'test-samples', 'scientific');
	const files = {
		'extensions.fits': Buffer.concat([
			fitsHdu(['SIMPLE  =                    T', card('BITPIX', 8), ...axes([])]),
			fitsHdu(["XTENSION= 'IMAGE   '", card('BITPIX', 16), ...axes([300, 200, 5]), card('PCOUNT', 0), card('GCOUNT', 1), "EXTNAME = 'SCI     '"], shorts(300 * 200 * 5, 1)),
			fitsHdu(["XTENSION= 'IMAGE   '", card('BITPIX', 16), ...axes([300, 200]), card('PCOUNT', 0), card('GCOUNT', 1), "EXTNAME = 'ERR     '"], shorts(300 * 200, 9)),
		]),
	};
	for (const name of fs.readdirSync(samples).filter(name => /\.(?:fits|fz)$/.test(name))) { files[name] = fs.readFileSync(path.join(samples, name)); }
	let compared = 0;
	for (const [name, file] of Object.entries(files)) {
		let first;
		try { first = wasm.decode_fits_plane(new Uint8Array(file), '{}'); } catch { continue; }
		const ranged = rangedDecoder(wasm.decode_fits_ranged, (offset, length) => file.subarray(offset, offset + length), file.length);
		for (const indices of planes(first.metadata_json)) {
			assertSame(wasm.decode_fits_plane(new Uint8Array(file), JSON.stringify({ indices })), ranged.decode({ indices }), `${name} ${JSON.stringify(indices)}`);
			compared++;
		}
	}
	assert.ok(compared > 10, `only ${compared} planes compared`);

	// One plane of a 6.4 GB cube, without the 6.4 GB.
	const shape = [800, 1000, 1000, 4];
	const header = fitsHdu(['SIMPLE  =                    T', card('BITPIX', 16), ...axes(shape)]);
	const planeBytes = shape[0] * shape[1] * 2;
	const huge = header.length + Math.ceil(planeBytes * 4000 / 2880) * 2880;
	const cube = rangedDecoder(wasm.decode_fits_ranged, (offset, length) => {
		const bytes = Buffer.alloc(length);
		for (let i = 0; i < length; i++) {
			const at = offset + i;
			const plane = Math.floor((at - header.length) / planeBytes);
			bytes[i] = at < header.length ? header[at] : (at - header.length) % 2 ? plane & 255 : plane >> 8;
		}
		return bytes;
	}, huge);
	const last = cube.decode({ indices: { 'Axis 3': 999, 'Axis 4': 3 } }).take_data_as_f32();
	assert.ok(last.length === 800_000 && last.every(value => value === 3999), 'the last plane of a cube beyond 4 GB');
	assert.ok(cube.stats.bytesRead < planeBytes + 100_000, `read ${cube.stats.bytesRead} bytes for one plane`);

	const netcdfPlanes = await compareNetcdf(wasm, samples);

	// Which files open by range.
	assert.ok(readsInRanges(header, huge), 'a cube');
	assert.ok(!readsInRanges(header, DATASET_RANGE_MIN_BYTES - 1), 'a small cube');
	const image = fitsHdu(['SIMPLE  =                    T', card('BITPIX', -32), ...axes([4096, 4096])]);
	const imageBytes = 4096 * 4096 * 4;
	assert.ok(!readsInRanges(image, image.length + imageBytes), 'a single image');
	assert.ok(readsInRanges(image, 4 * imageBytes), 'an image before further extensions');
	assert.ok(!readsInRanges(Buffer.from([0x1f, 0x8b, 8, 0]), huge), 'a compressed file');
	assert.ok(!readsInRanges(header.subarray(0, 80), huge), 'a header longer than the probe');
	assert.ok(readsInRanges(Buffer.concat([files['extensions.fits'].subarray(0, DATASET_PROBE_BYTES)]), huge), 'an empty primary HDU');
	const hdf5 = Buffer.from('\x89HDF\r\n\x1a\n', 'latin1');
	assert.ok(readsInRanges(hdf5, 1e9) && !readsInRanges(hdf5, 1e8), 'large HDF5 files');
	assert.ok(readsInRanges(Buffer.from('CDF\x05', 'latin1'), 1e8) && !readsInRanges(Buffer.from('CDF\x05', 'latin1'), 1e6), 'large classic NetCDF files');
	console.log(`✅ ranged NetCDF: ${netcdfPlanes} planes identical`);
	console.log(`✅ ranged FITS: ${compared} planes identical; a plane past 4 GB took ${cube.stats.trips} reads`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
