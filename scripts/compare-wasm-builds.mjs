#!/usr/bin/env node
/**
 * Decode the same files with TWO WebAssembly builds and compare every sample.
 *
 * This is the tool that catches decoder regressions, and it is worth more than
 * any timing script: a change that is 3x faster and 0.001% wrong is a bad
 * change, and only a sample-by-sample comparison against a known-good build
 * will tell you which you have.
 *
 * It found, in one session: a strip path that returned a quarter of the samples
 * for 16-bit floats, and a +/-1 shift in JPEG output caused by enabling SIMD.
 * Neither was visible in any timing number or in the existing test suite.
 *
 *   # build a reference before your change, keep it somewhere
 *   npm run build:wasm && mkdir -p /tmp/ref && cp media/wasm/tiff-wasm.* /tmp/ref/
 *
 *   # after the change
 *   node scripts/compare-wasm-builds.mjs --old /tmp/ref --new media/wasm \
 *        test-samples/*.tif
 *
 * Options:
 *   --old <dir>   directory holding tiff-wasm.js + the .wasm (required)
 *   --new <dir>   defaults to media/wasm
 *   --with-codecs retry TIFF external-codec markers using codec-wasm and
 *                 jxl-wasm from the respective build directories
 *   --decoder     tiff (default) | exr | dicom | png16 | fits | netcdf | czi
 *
 * NaN compares equal to NaN here: it is a legitimate sample value in scientific
 * data, and === would report every NaN as a difference.
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
function flag(name, fallback) {
	const i = args.indexOf(name);
	if (i < 0) return fallback;
	const value = args[i + 1];
	args.splice(i, 2);
	return value;
}
const oldRoot = flag('--old');
const newRoot = flag('--new', 'media/wasm');
const decoder = flag('--decoder', 'tiff');
const withCodecs = args.includes('--with-codecs');
const files = args.filter(a => !a.startsWith('--'));

if (!oldRoot || !files.length) {
	console.error('usage: compare-wasm-builds.mjs --old <dir> [--new <dir>] [--decoder <name>] <file>...');
	process.exit(2);
}

const ENTRY = {
	tiff: 'decode_tiff',
	exr: 'decode_exr_fast',
	dicom: 'decode_dicom_fast',
	png16: 'decode_png16_fast',
	fits: 'decode_fits_fast',
	netcdf: 'decode_netcdf_fast',
	czi: 'decode_czi_fast',
};
const entry = ENTRY[decoder];
if (!entry) { console.error(`unknown --decoder ${decoder}`); process.exit(2); }

/** wasm-pack "web" glue needs its payload handed over explicitly under Node. */
async function load(root, name = 'tiff-wasm') {
	const dir = path.resolve(root);
	const glue = path.join(dir, name + '.js');
	// wasm-pack writes tiff-wasm_bg.wasm; the build:wasm script renames it.
	const payload = [name + '.wasm', name + '_bg.wasm']
		.map(n => path.join(dir, n)).find(p => fs.existsSync(p));
	if (!payload) throw new Error(`no .wasm payload in ${dir}`);
	const module = await import(glue);
	await module.default({ module_or_path: fs.readFileSync(payload) });
	return module;
}

const A = await load(oldRoot);
const B = await load(newRoot);

// Honor only the decoder's explicit external-codec signal. A corrupt
// stream or regression in a supported path must still fail the comparison.
async function decodeFile(module, root, bytes) {
	try {
		return module[entry](bytes);
	} catch (error) {
		const codec = /\[external-codec:([^\]]+)\]/.exec(String(error))?.[1];
		if (!withCodecs || decoder !== 'tiff' || !codec) throw error;
		const fallback = await load(root, codec === 'JPEG XL' ? 'jxl-wasm' : 'codec-wasm');
		return fallback[entry](bytes);
	}
}

let failures = 0;
for (const file of files) {
	const bytes = new Uint8Array(fs.readFileSync(file));
	// These methods move the samples. Capture dimensions before freeing
	// each result, including when a later decode or extraction fails.
	async function decode(module, root) {
		const result = await decodeFile(module, root, bytes);
		try {
			const label = `${result.width}x${result.height}x${result.channels}@${result.bits_per_sample ?? result.bit_depth ?? '?'}`;
			const samples = decoder === 'png16' ? result.take_data_as_u16()
				: (result.take_data_as_f32 || result.get_data_as_f32).call(result);
			const metadata = decoder === 'tiff' ? {
				sampleFormat: result.sample_format, photometric: result.photometric_interpretation,
				tags: result.all_tags_json, geo: result.geo_json, ome: result.ome_xml, pages: result.page_directory_json,
			} : {};
			return { label, samples, metadata };
		} finally { result.free?.(); }
	}
	let a;
	let b;
	try {
		a = await decode(A, oldRoot);
		b = await decode(B, newRoot);
	} catch (error) {
		console.log(`ERROR      ${path.basename(file).padEnd(34)} ${error}`);
		failures++;
		continue;
	}
	if (a.label !== b.label) {
		console.log(`LAYOUT     ${path.basename(file).padEnd(34)} old=${a.label} new=${b.label}`);
		failures++;
		continue;
	}
	const changed = Object.keys(a.metadata).filter(key => a.metadata[key] !== b.metadata[key]);
	if (changed.length) {
		console.log(`METADATA   ${path.basename(file).padEnd(34)} ${changed.join(', ')}`);
		failures++;
		continue;
	}
	const { label, samples: da } = a;
	const db = b.samples;

	let firstDiff = -1;
	let diffCount = 0;
	let maxAbs = 0;
	if (da.length !== db.length) {
		firstDiff = -2;
	} else {
		for (let i = 0; i < da.length; i++) {
			const x = da[i];
			const y = db[i];
			if (Object.is(x, y)) continue;
			if (firstDiff < 0) firstDiff = i;
			diffCount++;
			const delta = Math.abs(x - y);
			if (delta > maxAbs) maxAbs = delta;
		}
	}

	if (firstDiff === -1) {
		console.log(`IDENTICAL  ${path.basename(file).padEnd(34)} ${label} n=${da.length}`);
	} else if (firstDiff === -2) {
		failures++;
		console.log(`LENGTH     ${path.basename(file).padEnd(34)} old=${da.length} new=${db.length}`);
	} else {
		failures++;
		const pct = (diffCount / da.length * 100).toFixed(3);
		console.log(`DIFFERS    ${path.basename(file).padEnd(34)} ${label} ${diffCount}/${da.length} (${pct}%) `
			+ `maxAbs=${maxAbs} first@${firstDiff} old=${da[firstDiff]} new=${db[firstDiff]}`);
	}
}

console.log(`\n${files.length - failures}/${files.length} identical`);
process.exit(failures ? 1 : 0);
