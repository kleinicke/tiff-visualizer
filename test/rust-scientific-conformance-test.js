/**
 * Conformance tests for the Rust/WASM FITS, NetCDF, DICOM, and CZI decoders
 * (crates/image-decoders/src/formats/fits.rs, netcdf.rs, dicom.rs, czi.rs).
 *
 * Every case (real fixture, external-corpus fixture, or in-memory
 * synthesized buffer — see test/lib/decoder-cases.js for the full list and
 * synthesis helpers) is checked two ways:
 *
 *   (a) Rust output == the stored golden snapshot in test/goldens/ (see
 *       test/lib/golden-io.js; external-corpus cases' goldens live under
 *       test/goldens/external/). This is a REGRESSION check: it freezes
 *       whatever Rust produced at capture time and proves nothing about
 *       whether that output is correct — only that it has not silently
 *       changed. Regenerate deliberately with `npm run goldens:capture`.
 *
 *   (b) Where a case carries `expectedData`, samples are checked against
 *       independently hand-computed values (BSCALE/BZERO, scale_factor/
 *       add_offset, Rescale Slope/Intercept, signed and big-endian decoding).
 *       This is the CORRECTNESS check, and it is not redundant: a golden
 *       cannot flag a bug that was already present when it was captured.
 *
 * These decoders have no TypeScript counterpart: the `parseFits`,
 * `parseNetCdf`, `parseDicom` and `parseCzi` parsers they replaced have all
 * been deleted, so Rust is the single implementation and the differential
 * check that used to run here is gone.
 *
 * A real corpus file the decoder legitimately refuses (e.g. a FITS whose only
 * HDUs are tables, not images) is still a case: it is marked `expectError` and
 * its exact rejection message is asserted against the golden.
 *
 * Run with: node test/rust-scientific-conformance-test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { listCases, bufferToArrayBuffer } = require('./lib/decoder-cases');
const { assertMatchesGolden, expectsRejection } = require('./lib/golden-io');

/**
 * Checks `DecodedArray::finalize_stats` (crates/image-decoders/src/lib.rs) —
 * populated here via the shared `impl From<ScientificParsed> for
 * DecodedArray` in lib.rs, so this one check covers FITS, NetCDF, DICOM and
 * CZI — against `ImageStatsCalculator.calculateFloatStats` run independently
 * on the same taken samples. This is exactly the comparison
 * scientific-array-processor.ts's/pfm-processor.ts's load path relies on
 * implicitly by trusting the decoder's stats instead of rescanning.
 */
/**
 * The display windows a DICOM stores (media/modules/auto-ranges.ts). Checked
 * against the other fields here, then set aside, because the goldens record
 * the decoded image and a window never changes it.
 */
function checkWindows(id, metadata) {
	if (!metadata.windows) return;
	const [first] = metadata.windows;
	assert.deepStrictEqual([first.center, first.width], [metadata.windowCenter, metadata.windowWidth], `${id}: the first window is the file's default`);
	// DICOM PS3.3 C.11.2.1.2: a linear window spans width - 1.
	for (const window of metadata.windows) assert.strictEqual(window.max - window.min, window.width - 1, `${id}: window span`);
	delete metadata.windows;
}

function assertDecoderStats(rust, data, width, height, channels, label, ImageStatsCalculator) {
	const js = ImageStatsCalculator.calculateFloatStats(data, width, height, channels);
	assert.ok(Object.is(rust.data_min, js.min), `${label}: data_min — rust=${rust.data_min} js=${js.min}`);
	assert.ok(Object.is(rust.data_max, js.max), `${label}: data_max — rust=${rust.data_max} js=${js.max}`);
}

const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm');
const OUT = path.join(__dirname, '..', 'out', 'media', 'modules');
const moduleUrl = name => require('url').pathToFileURL(path.join(OUT, name)).href;

function getErrorMessage(fn) {
	try {
		fn();
		return null;
	} catch (e) {
		return String((e && e.message) || e);
	}
}

async function main() {
	if (!fs.existsSync(wasmBin)) {
		console.log('⚠️  media/wasm/tiff-wasm.wasm not found — run `npm run build:wasm` first. Skipping.');
		return;
	}

	const mod = await import(wasmJs.replace(/\\/g, '/'));
	await mod.default({ module_or_path: fs.readFileSync(wasmBin) });

	// The heavy-codec module, for the DICOM transfer syntaxes whose codecs the
	// core build does not carry. Decoding through the same routing the webview
	// uses keeps the goldens meaningful: the samples still have to match, and
	// the `[external-codec:…]` contract is exercised rather than assumed.
	const codecBin = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.wasm');
	const codecJs = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.js');
	let codecMod = null;
	if (fs.existsSync(codecBin)) {
		codecMod = await import(codecJs.replace(/\\/g, '/'));
		await codecMod.default({ module_or_path: fs.readFileSync(codecBin) });
	} else {
		console.log('⚠️  media/wasm/codec-wasm.wasm not found — run `npm run build:wasm:codecs`. JPEG 2000/JPEG-LS DICOM will fail.');
	}
	const jxlBin = path.join(__dirname, '..', 'media', 'wasm', 'jxl-wasm.wasm');
	const jxlJs = path.join(__dirname, '..', 'media', 'wasm', 'jxl-wasm.js');
	let jxlMod = null;
	if (fs.existsSync(jxlBin)) {
		jxlMod = await import(jxlJs.replace(/\\/g, '/'));
		await jxlMod.default({ module_or_path: fs.readFileSync(jxlBin) });
	} else {
		console.log('⚠️  media/wasm/jxl-wasm.wasm not found — run `npm run build:wasm:jxl`. JPEG XL DICOM will fail.');
	}
	const heavyCodecCases = new Set();
	const jxlCodecCases = new Set();

	let ImageStatsCalculator = null;
	if (fs.existsSync(path.join(OUT, 'normalization-helper.js'))) {
		({ ImageStatsCalculator } = await import(moduleUrl('normalization-helper.js')));
	} else {
		console.log('⚠️  out/media/modules/normalization-helper.js not found — run `npm run compile` first. Skipping decoder-stats checks.\n');
	}

	console.log('🧪 Running Rust/WASM FITS/NetCDF/DICOM/CZI conformance tests...\n');
	let count = 0;

	/** Decodes with Rust and captures the destructive take_data_as_f32()
	 * result exactly once, returning { rust, rustData } so every subsequent
	 * comparison, absolute-value check, and golden check reuses the same
	 * typed-array reference rather than re-calling the destructive method. */
	function decodeWith(module, kase) {
		if (kase.format === 'fits') { return module.decode_fits_fast(new Uint8Array(kase.bytes)); }
		if (kase.format === 'netcdf') { return module.decode_netcdf_fast(new Uint8Array(kase.bytes), JSON.stringify(kase.options)); }
		if (kase.format === 'czi') { return module.decode_czi_fast(new Uint8Array(kase.bytes), JSON.stringify(kase.options)); }
		return module.decode_dicom_fast(new Uint8Array(kase.bytes), (kase.options.frameIndex || 0) >>> 0);
	}

	/** The viewer takes unsigned 8/16-bit samples in their own type: only when
	 * that changes none of them, and then always. */
	const narrowed = new Set();
	function checkNarrowed(module, kase, samples) {
		const result = decodeWith(module, kase);
		if (typeof result.narrow_integers !== 'function') { result.free(); return; }
		const bits = { uint8: 8, uint16: 16 }[result.source_numeric_type];
		const fits = !!bits && !result.has_exact && result.type_min >= 0 && result.type_max < 2 ** bits
			&& samples.every(value => Number.isInteger(value) && !Object.is(value, -0) && value >= 0 && value <= result.type_max);
		assert.strictEqual(result.narrow_integers(), fits, `${kase.id}: narrowed`);
		assert.strictEqual(result.sample_kind, fits ? (bits === 8 ? 1 : 2) : 0, `${kase.id}: narrowed carrier`);
		assert.strictEqual(result.data_len, samples.length, `${kase.id}: narrowed length`);
		if (fits) {
			const Carrier = bits === 8 ? Uint8Array : Uint16Array;
			const data = bits === 8 ? result.take_data_as_u8() : result.take_data_as_u16();
			assert.ok(data instanceof Carrier);
			assert.deepStrictEqual(Float32Array.from(data), samples, `${kase.id}: narrowed samples`);
			// The JPEG XL module only hands samples over.
			if (module !== jxlMod) {
				const again = decodeWith(module, kase), target = new Carrier(samples.length + 3);
				again.narrow_integers();
				if (bits === 8) { again.copy_data_as_u8_into(target); } else { again.copy_data_as_u16_into(target); }
				assert.deepStrictEqual(target.subarray(0, samples.length), data, `${kase.id}: narrowed samples copied`);
				again.free();
			}
			narrowed.add(bits);
		}
		result.free();
	}

	function decodeRust(kase) {
		let rust, module = mod;
		try {
			rust = decodeWith(mod, kase);
		} catch (error) {
			const codec = /\[external-codec:([^\]]+)\]/.exec(String(error?.message ?? error))?.[1];
			if (!codec) { throw error; }
			if (codec === 'JPEG XL' && jxlMod) {
				jxlCodecCases.add(`${kase.id}:${codec}`);
				rust = decodeWith(module = jxlMod, kase);
			} else if (codecMod) {
				heavyCodecCases.add(`${kase.id}:${codec}`);
				rust = decodeWith(module = codecMod, kase);
			} else {
				throw error;
			}
		}
		const rustData = rust.take_data_as_f32();
		checkNarrowed(module, kase, rustData);
		return { rust, rustData };
	}

	function checkCase(kase) {
		let rust = null;
		let rustData = null;
		const rustError = getErrorMessage(() => {
			const decoded = decodeRust(kase);
			rust = decoded.rust;
			rustData = decoded.rustData;
		});

		if (rustError !== null) {
			assert.ok(expectsRejection(kase), `${kase.id}: unexpected rejection "${rustError}"`);
			assertMatchesGolden(kase, { error: rustError });
			console.log(`✅ ${kase.id} rejected: "${rustError}"`);
			return;
		}
		assert.ok(!expectsRejection(kase), `${kase.id}: expected a rejection but decoded successfully`);

		const rustMeta = JSON.parse(rust.metadata_json);

		if (kase.expectedMeta) {
			if (kase.expectedMeta.dataLength !== undefined) {
				assert.strictEqual(rustData.length, kase.expectedMeta.dataLength, `${kase.id}: data length`);
			}
			if (kase.expectedMeta.variable !== undefined) {
				assert.strictEqual(rustMeta.variable, kase.expectedMeta.variable, `${kase.id}: metadata.variable`);
			}
			if (kase.expectedMeta.variables !== undefined) {
				assert.deepStrictEqual(rustMeta.variables.map(v => v.name), kase.expectedMeta.variables, `${kase.id}: metadata.variables`);
			}
			if (kase.expectedMeta.frameRate !== undefined) {
				assert.strictEqual(rustMeta.frameRate, kase.expectedMeta.frameRate, `${kase.id}: metadata.frameRate`);
			}
		}

		// --- Absolute correctness -----------------------------------------
		// Independently hand-computed expected values (BSCALE/BZERO,
		// scale_factor/add_offset, Rescale Slope/Intercept, signed/
		// big-endian bit decoding, etc.) — NOT derived from either
		// implementation. This is what would catch a bug both TS and Rust
		// share (or a bug that was already present when a golden was
		// captured, which a golden comparison can never flag, since a
		// golden only proves output is unchanged since capture — it has no
		// opinion on whether that output was ever right).
		if (kase.expectedData) {
			for (let i = 0; i < kase.expectedData.length; i++) {
				assert.ok(Object.is(rustData[i], kase.expectedData[i]),
					`${kase.id}: Rust sample ${i} = ${rustData[i]}, expected ${kase.expectedData[i]} — decode bug?`);
			}
		}

		checkWindows(kase.id, rustMeta);

		// Golden check: only proves Rust's decoded output/metadata hasn't
		// changed since capture, not that it's correct — that's what the
		// TS-vs-Rust and (where present) absolute-value checks above do.
		assertMatchesGolden(kase, {
			width: rust.width, height: rust.height, channels: rust.channels, data: rustData,
			metadata: rustMeta,
			numericDomain: {
				bitsPerSample: rust.bits_per_sample,
				sampleFormat: rust.sample_format,
				typeMin: rust.type_min,
				typeMax: rust.type_max,
				sourceNumericType: rust.source_numeric_type,
			},
			formatLabel: rust.format_label,
		});
		if (ImageStatsCalculator) {
			assertDecoderStats(rust, rustData, rust.width, rust.height, rust.channels, kase.id, ImageStatsCalculator);
		}

		console.log(`✅ ${kase.id} -> ${rust.width}x${rust.height} ch=${rust.channels} type=${rust.source_numeric_type}`);
	}

	// Every case runs before a failure ends the test: the external files exist on
	// one computer only, so a run there has to name all of them at once.
	const failures = [];
	for (const kase of listCases().filter(c => c.format === 'fits' || c.format === 'netcdf' || c.format === 'dicom' || c.format === 'czi')) {
		try {
			checkCase(kase);
			count++;
		} catch (error) {
			console.log(`❌ ${error.message}`);
			failures.push(kase.id);
		}
	}
	assert.deepStrictEqual(failures, [], 'cases that failed, each described above');

	assert.deepStrictEqual([...narrowed].sort(), [16, 8], 'both unsigned types were narrowed by some case');

	// Which cases the CORE module could not decode, and why. Pinning the set
	// both ways: an addition means the core grew (or lost) a codec without the
	// split being reconsidered, and a removal means the `[external-codec:…]`
	// routing quietly stopped being exercised.
	if (codecMod) {
		assert.deepStrictEqual([...heavyCodecCases].sort().join('\n'), [
			'dicom-fixture-synthetic-ct-htj2k-dcm:JPEG 2000',
			'dicom-fixture-synthetic-ct-jpeg2000-dcm:JPEG 2000',
			'dicom-fixture-synthetic-ct-jpeglossless-dcm:JPEG-LS',
			// Predictor 6, whose rounding the vendored decoder now follows.
			'dicom-fixture-synthetic-ct-jpeglossless-predictor6-dcm:JPEG-LS',
			'dicom-fixture-synthetic-ct-jpegls-dcm:JPEG-LS',
			// NetCDF-4 is HDF5 underneath; its reader is only in the codec module.
			'netcdf-fixture-synthetic-climate-nc4-nc:HDF5',
			'netcdf-fixture-synthetic-stack-nc4-nc:HDF5',
			'netcdf-fixture-synthetic-temperature-nc4-nc:HDF5',
			'netcdf-hdf5-signature-unsupported:HDF5',
		].join('\n'), 'exactly the JPEG 2000 / JPEG-LS DICOM and NetCDF-4 fixtures should need the codec module');
		console.log(`✅ ${heavyCodecCases.size} DICOM and NetCDF-4 fixtures routed to the heavy codec module`);
	}
	if (jxlMod) {
		assert.deepStrictEqual([...jxlCodecCases].sort().join('\n'),
			'dicom-fixture-synthetic-ct-jpegxl-dcm:JPEG XL',
			'exactly the JPEG XL DICOM fixture should need the JXL module');
		console.log('✅ the JPEG XL DICOM fixture routed to the dedicated JXL module');
	}

	console.log(`\n🎉 All ${count} Rust/WASM FITS/NetCDF/DICOM/CZI conformance checks passed.\n`);
}

main().catch(err => {
	console.error('❌ Rust/WASM FITS/NetCDF/DICOM/CZI conformance test failed:');
	console.error(err);
	process.exit(1);
});
