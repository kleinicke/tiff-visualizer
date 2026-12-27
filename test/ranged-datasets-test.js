/**
 * Large FITS cubes, multi-extension files, NetCDF files, multi-frame DICOM
 * files and NPZ archives open by range (Rust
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
function rangedDecoder(decodeRanged, read, size, pieces = []) {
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

/** A region (every second sample of a part) must hold the samples of the whole picture. */
function assertRegion(whole, decodeRegion, label) {
	const { width, height, channels } = whole;
	const samples = whole.take_data_as_f32();
	const region = { x: width >> 3, y: height >> 3, width: Math.max(1, width >> 2), height: Math.max(1, height >> 2), factor: 2 };
	const part = decodeRegion(region);
	assert.deepEqual([part.width, part.height, part.channels], [region.width, region.height, channels], `${label}: region size`);
	assert.deepEqual(JSON.parse(part.metadata_json).imageSize, [width, height], `${label}: full size`);
	const expected = new Float32Array(region.width * region.height * channels);
	for (let i = 0; i < expected.length; i++) {
		const x = Math.floor(i / channels) % region.width, y = Math.floor(i / channels / region.width);
		expected[i] = samples[((region.y + y) * 2 * width + (region.x + x) * 2) * channels + i % channels];
	}
	assert.ok(Buffer.from(expected.buffer).equals(Buffer.from(part.take_data_as_f32().buffer)), `${label}: region differs`);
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

/** NPZ archives: every array read by range equals the whole-file decode, also past 4 GB. */
function compareArchives(wasm, { npzOpensInRanges, NPZ_END_BYTES, NPZ_RANGE_MIN_BYTES }) {
	const { npy, npz, researchEntries } = require('./lib/numpy-dataset-fixtures.cjs');
	const samples = decoded => decoded.sample_kind === 1 ? decoded.take_data_as_u8()
		: decoded.sample_kind === 2 ? decoded.take_data_as_u16() : decoded.take_data_as_f32();
	const entries = [...researchEntries(120, 160), ['long', npy([2, 90, 100], { dtype: '>u2' })], ['fortran', npy([70, 80], { fortran: true })]];
	let compared = 0;
	for (const [label, variant] of Object.entries({ stored: {}, descriptor: { descriptor: true }, zip64: { zip64: true }, compressed: { compressed: true } })) {
		const file = npz(entries, variant);
		const whole = new wasm.NumpyDataset(file);
		const count = JSON.parse(whole.decode('{}').metadata_json).selectors[0].size;
		for (let array = 0; array < count; array++) {
			const reader = rangedDecoder(wasm.decode_npy_ranged, (offset, length) => file.subarray(offset, offset + length), file.length);
			for (const indices of [{ Array: array }, { Array: array, 'Axis 0': 1 }, { Array: array, Layout: 1 }]) {
				const expected = whole.decode(JSON.stringify({ indices }));
				const ranged = reader.decode({ indices });
				for (const key of FIELDS) { assert.deepEqual(ranged[key], expected[key], `${label} ${array}: ${key}`); }
				assert.deepEqual(samples(ranged), samples(expected), `${label} ${array}: samples`);
				compared++;
			}
			if (!variant.compressed) { assert.ok(reader.stats.bytesRead < file.length, `${label} ${array}: read ${reader.stats.bytesRead} of ${file.length}`); }
		}
	}

	// An archive of 9 GB, of which only headers and one plane exist. The second
	// member's local header lies past 4 GB, so its offset is in ZIP64 fields.
	const planeBytes = 1000 * 2000, planes = 2300;
	const header = npy([0], { dtype: '|u1' });
	const text = `{'descr': '|u1', 'fortran_order': False, 'shape': (${planes}, 1000, 2000), }`;
	const array = Buffer.concat([header.subarray(0, 8), Buffer.from([118, 0]), Buffer.from(text.padEnd(117) + '\n', 'latin1')]);
	const memberBytes = array.length + planes * planeBytes;
	const parts = [];
	const directory = [];
	let at = 0;
	for (const name of ['a.npy', 'b.npy']) {
		const zip64 = Buffer.alloc(28);
		zip64.writeUInt16LE(1); zip64.writeUInt16LE(24, 2);
		zip64.writeBigUInt64LE(BigInt(memberBytes), 4); zip64.writeBigUInt64LE(BigInt(memberBytes), 12); zip64.writeBigUInt64LE(BigInt(at), 20);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(28, 28);
		const record = Buffer.alloc(46);
		record.writeUInt32LE(0x02014b50); record.writeUInt32LE(0xffffffff, 20); record.writeUInt32LE(0xffffffff, 24);
		record.writeUInt16LE(name.length, 28); record.writeUInt16LE(28, 30); record.writeUInt32LE(0xffffffff, 42);
		const start = Buffer.concat([local, Buffer.from(name), zip64, array]);
		parts.push({ at, bytes: start });
		directory.push(record, Buffer.from(name), zip64);
		at += start.length - array.length + memberBytes;
	}
	const end64 = Buffer.alloc(56 + 20 + NPZ_END_BYTES);
	const records = Buffer.concat(directory);
	end64.writeUInt32LE(0x06064b50); end64.writeBigUInt64LE(2n, 32);
	end64.writeBigUInt64LE(BigInt(records.length), 40); end64.writeBigUInt64LE(BigInt(at), 48);
	end64.writeUInt32LE(0x07064b50, 56); end64.writeBigUInt64LE(BigInt(at + records.length), 64);
	end64.writeUInt32LE(0x06054b50, 76); end64.writeUInt16LE(0xffff, 86); end64.writeUInt32LE(0xffffffff, 88); end64.writeUInt32LE(0xffffffff, 92);
	parts.push({ at, bytes: Buffer.concat([records, end64]) });
	const size = at + records.length + end64.length;
	const samplesAt = parts[1].at + parts[1].bytes.length;
	const read = (offset, length) => {
		const bytes = Buffer.alloc(length);
		if (offset >= samplesAt && offset < at) { bytes.fill(Math.floor((offset - samplesAt) / planeBytes) % 251); }
		for (const part of parts) {
			const from = Math.max(offset, part.at), to = Math.min(offset + length, part.at + part.bytes.length);
			if (from < to) { part.bytes.copy(bytes, from - offset, from - part.at, to - part.at); }
		}
		return bytes;
	};
	const huge = rangedDecoder(wasm.decode_npy_ranged, read, size);
	const last = huge.decode({ indices: { Array: 1, 'Axis 0': planes - 1 } }).take_data_as_u8();
	assert.ok(last.length === planeBytes && last.every(value => value === (planes - 1) % 251), 'the last plane of a 9 GB archive');
	assert.ok(huge.stats.bytesRead < planeBytes + 100_000, `read ${huge.stats.bytesRead} bytes for one plane`);

	const opens = (file, bytes) => npzOpensInRanges(file.subarray(0, 4096), file.subarray(-NPZ_END_BYTES), bytes);
	const several = npz(entries), single = npz(entries.slice(0, 1));
	assert.ok(opens(several, NPZ_RANGE_MIN_BYTES), 'several stored arrays');
	assert.ok(!opens(several, NPZ_RANGE_MIN_BYTES - 1), 'a small archive');
	assert.ok(!opens(single, 1e9) && opens(single, 3e9), 'one array: only when no page can hold the file');
	assert.ok(!opens(npz(entries, { compressed: true }), 1e9) && opens(npz(entries, { compressed: true }), 3e9), 'compressed arrays likewise');
	assert.ok(!opens(entries[0][1], 1e9), 'a plain array is no archive');
	console.log(`✅ ranged NPZ: ${compared} planes identical; a plane past 4 GB took ${huge.stats.trips} reads`);
}

/** Multi-frame DICOM: every frame read by range equals the whole-file decode, also past 2 GB. */
function compareDicom(wasm, { readsInRanges, DICOM_RANGE_MIN_BYTES }) {
	const element = (group, tag, vr, value) => {
		const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value.length % 2 ? value + (vr === 'UI' ? '\0' : ' ') : value, 'latin1');
		const long = ['OB', 'OW', 'OV', 'SQ'].includes(vr);
		const head = Buffer.alloc(long ? 12 : 8);
		head.writeUInt16LE(group); head.writeUInt16LE(tag, 2); head.write(vr, 4, 'latin1');
		if (long) { head.writeUInt32LE(bytes.length, 8); } else { head.writeUInt16LE(bytes.length, 6); }
		return Buffer.concat([head, bytes]);
	};
	const u16 = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
	const item = (bytes, tag = 0xe000) => {
		const head = Buffer.alloc(8);
		head.writeUInt16LE(0xfffe); head.writeUInt16LE(tag, 2); head.writeUInt32LE(bytes.length, 4);
		return Buffer.concat([head, bytes]);
	};
	const [rows, columns, frames] = [40, 60, 9];
	// The header, with a rescale of its own for each frame.
	const header = (syntax, bits, count = frames, extra = []) => {
		const groups = Array.from({ length: count }, (_, i) => item(element(0x0028, 0x9145, 'SQ', item(Buffer.concat([
			element(0x0028, 0x1052, 'DS', String(-i)), element(0x0028, 0x1053, 'DS', String(i + 1)),
		])))));
		return Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), element(0x0002, 0x0010, 'UI', syntax),
			element(0x0028, 0x0002, 'US', u16(1)), element(0x0028, 0x0004, 'CS', 'MONOCHROME2'), element(0x0028, 0x0008, 'IS', String(count)),
			element(0x0028, 0x0010, 'US', u16(rows)), element(0x0028, 0x0011, 'US', u16(columns)),
			element(0x0028, 0x0100, 'US', u16(bits)), element(0x0028, 0x0101, 'US', u16(bits)), element(0x0028, 0x0102, 'US', u16(bits - 1)),
			element(0x0028, 0x0103, 'US', u16(0)), element(0x5200, 0x9230, 'SQ', Buffer.concat(groups)), ...extra]);
	};
	const pixelElement = length => { const head = element(0x7fe0, 0x0010, length === 0xffffffff ? 'OB' : 'OW', Buffer.alloc(0)); head.writeUInt32LE(length, 8); return head; };
	const samples = shorts(rows * columns * frames, 5);
	const NATIVE = '1.2.840.10008.1.2.1', ITEMS = '1.2.840.10008.1.2.1.98';
	const stored = Array.from({ length: frames }, (_, i) => samples.subarray(i * rows * columns * 2, (i + 1) * rows * columns * 2));
	// Two fragments each, so only a table tells the frames apart.
	const fragments = stored.map(frame => Buffer.concat([item(frame.subarray(0, 1000)), item(frame.subarray(1000))]));
	const table = Buffer.alloc(frames * 4);
	fragments.reduce((at, frame, i) => { table.writeUInt32LE(at, i * 4); return at + frame.length; }, 0);
	const badTable = Buffer.from(table);
	badTable.writeUInt32LE(4000, 8);
	const [offsets, lengths] = [Buffer.alloc(frames * 8), Buffer.alloc(frames * 8)];
	stored.forEach((frame, i) => { offsets.writeBigUInt64LE(BigInt(i * (frame.length + 8)), i * 8); lengths.writeBigUInt64LE(BigInt(frame.length), i * 8); });
	const end = item(Buffer.alloc(0), 0xe0dd);
	const compressed = (tableBytes, items, extra) => Buffer.concat([header(ITEMS, 16, frames, extra), pixelElement(0xffffffff), item(tableBytes), ...items, end]);
	const native = Buffer.concat([header(NATIVE, 16), pixelElement(samples.length), samples]);
	const files = {
		native,
		'one bit': Buffer.concat([header(NATIVE, 1), pixelElement(2700), samples.subarray(0, 2700)]),
		'offset table': compressed(table, fragments),
		'extended offset table': compressed(Buffer.alloc(0), stored.map(frame => item(frame)), [element(0x7fe0, 0x0001, 'OV', offsets), element(0x7fe0, 0x0002, 'OV', lengths)]),
		'wrong offset table': compressed(badTable, stored.map(frame => item(frame))),
		'no table': compressed(Buffer.alloc(0), stored.map(frame => item(frame))),
		'cut short': native.subarray(0, native.length - 6000),
	};
	let compared = 0;
	for (const [label, file] of Object.entries(files)) {
		// Seeded with the first bytes, as the page does.
		const start = file.indexOf(Buffer.from([0xe0, 0x7f, 0x10, 0])) + 12;
		for (let frame = 0; frame < frames; frame++) {
			let whole;
			try { whole = wasm.decode_dicom_fast(file, frame); } catch (error) { whole = String(error); }
			let wholeReads = 0;
			const reader = rangedDecoder((blob, at, sizes, size, options) => wasm.decode_dicom_ranged(blob, at, sizes, size, options),
				(offset, length) => { if (length === file.length) { wholeReads++; } return file.subarray(offset, offset + length); }, file.length, [{ offset: 0, bytes: file.subarray(0, start) }]);
			let ranged;
			try { ranged = reader.decode({ frameIndex: frame }); } catch (error) { ranged = String(error); }
			if (typeof whole === 'string') { assert.equal(ranged, whole, `${label} ${frame}`); } else { assertSame(whole, ranged, `${label} ${frame}`); }
			const expected = /wrong|no table/.test(label) || (label === 'cut short' && frame >= frames - 2);
			assert.equal(wholeReads > 0, expected, `${label} ${frame}: reads the file ${expected ? 'whole' : 'in part'}`);
			compared++;
		}
	}

	// The last frame of a 3.8 GB file, which no page can hold.
	const count = 800_000;
	const long = header(NATIVE, 16, 2);
	const digits = long.indexOf(Buffer.from([0x28, 0, 0x08, 0, 0x49, 0x53]));
	const longHeader = Buffer.concat([long.subarray(0, digits), element(0x0028, 0x0008, 'IS', String(count)), long.subarray(digits + 10),
		pixelElement(count * rows * columns * 2)]);
	const size = longHeader.length + count * rows * columns * 2;
	const reader = rangedDecoder(wasm.decode_dicom_ranged, (offset, length) => {
		const bytes = Buffer.alloc(length, 7);
		if (offset < longHeader.length) { longHeader.copy(bytes, 0, offset); }
		return bytes;
	}, size);
	const last = reader.decode({ frameIndex: count - 1 });
	assert.equal(JSON.parse(last.metadata_json).frameIndex, count - 1);
	assert.ok(last.take_data_as_f32().every(value => value === 0x0707), 'the last frame of a file beyond 2 GB');
	assert.ok(reader.stats.bytesRead < 1_200_000, `read ${reader.stats.bytesRead} bytes for one frame`);

	const opens = (file, bytes = DICOM_RANGE_MIN_BYTES) => readsInRanges(file.subarray(0, 1024 * 1024), bytes);
	assert.ok(opens(files.native) && opens(files['offset table']) && opens(files['extended offset table']), 'files that say where their frames are');
	assert.ok(!opens(files.native, DICOM_RANGE_MIN_BYTES - 1), 'a small file');
	assert.ok(!opens(files['no table']), 'compressed frames without a table');
	assert.ok(!opens(header(NATIVE, 16, 1)), 'a single frame');
	console.log(`✅ ranged DICOM: ${compared} frames identical; a frame past 2 GB took ${reader.stats.trips} reads`);
}

async function main() {
	const { readsInRanges, DATASET_RANGE_MIN_BYTES, DATASET_PROBE_BYTES, DICOM_RANGE_MIN_BYTES } = await import(path.join(root, 'out', 'media', 'modules', 'ranged-datasets.js'));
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
			assertRegion(wasm.decode_fits_plane(new Uint8Array(file), JSON.stringify({ indices })), region => ranged.decode({ indices, region }), `${name} ${JSON.stringify(indices)}`);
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

	// A 4.8 GB image: its size first, then single regions. FITS stores the bottom row first.
	const mosaicHeader = fitsHdu(['SIMPLE  =                    T', card('BITPIX', 16), ...axes([40_000, 60_000])]);
	const mosaicSize = mosaicHeader.length + Math.ceil(40_000 * 60_000 * 2 / 2880) * 2880;
	const mosaic = rangedDecoder(wasm.decode_fits_ranged, (offset, length) => {
		const bytes = Buffer.alloc(length);
		for (let i = 0; i < length; i++) {
			const at = offset + i - mosaicHeader.length;
			const value = Math.floor(at / 80_000) % 251 * 100 + Math.floor(at / 2) % 40_000 % 97;
			bytes[i] = at < 0 ? mosaicHeader[offset + i] : at % 2 ? value & 255 : value >> 8;
		}
		return bytes;
	}, mosaicSize);
	const opened = mosaic.decode({ scene: true });
	assert.deepEqual([opened.width, opened.height, JSON.parse(opened.metadata_json).imageSize], [1, 1, [40_000, 60_000]], 'a mosaic answers with its size');
	const corner = mosaic.decode({ region: { x: 39_990, y: 100, width: 10, height: 3, factor: 1 } }).take_data_as_f32();
	assert.deepEqual([...corner], Array.from({ length: 30 }, (_, i) => (59_899 - Math.floor(i / 10)) % 251 * 100 + (39_990 + i % 10) % 97), 'a region of a mosaic past 4 GB');
	assert.ok(mosaic.stats.bytesRead < 1_000_000, `read ${mosaic.stats.bytesRead} bytes for one region`);
	assert.ok(readsInRanges(mosaicHeader, mosaicSize), 'an image too large to show whole');

	const netcdfPlanes = await compareNetcdf(wasm, samples);
	compareDicom(wasm, { readsInRanges, DICOM_RANGE_MIN_BYTES });
	compareArchives(wasm, require('../out/media/modules/npy-header.js'));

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
