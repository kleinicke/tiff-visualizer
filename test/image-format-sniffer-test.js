const assert = require('assert');
const { buildSync } = require('esbuild');
const fs = require('fs');

const bundle = buildSync({
	entryPoints: ['src/util/imageFormatSniffer.ts'],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	write: false,
});
const loaded = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, require);
const { sniffImageFormat, filenameForDetectedFormat, readResponsePrefix, probeRemoteImage } = loaded.exports;

const bytes = (...values) => new Uint8Array(values);
const text = value => new TextEncoder().encode(value);

async function main() {
	assert.equal(sniffImageFormat(bytes(0x49, 0x49, 0x2a, 0x00)).hint, 'tiff');
	assert.equal(sniffImageFormat(bytes(0x4d, 0x4d, 0x00, 0x2b)).hint, 'tiff', 'BigTIFF is detected');
	assert.equal(sniffImageFormat(bytes(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)).hint, 'png');
	assert.equal(sniffImageFormat(bytes(0xff, 0xd8, 0xff)).hint, 'jpg');
	assert.equal(sniffImageFormat(bytes(0x76, 0x2f, 0x31, 0x01)).hint, 'exr');
	assert.equal(sniffImageFormat(bytes(0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59)).hint, 'npy');
	for (const magic of ['PF', 'Pf', 'PF4', 'PH', 'Ph', 'PH4']) {
		assert.equal(sniffImageFormat(text(`${magic}\n4 3\n-1.0\n`)).hint, 'pfm', magic);
	}
	assert.equal(sniffImageFormat(text('PF5\n4 3\n')), null);
	assert.equal(sniffImageFormat(text('P6\n4 3\n255\n')).hint, 'ppm');
	for (const [file, hint] of [['synthetic-stack.lif', 'lif'], ['synthetic-object.lof', 'lif'], ['synthetic-flim.sdt', 'sdt']]) {
		const header = fs.readFileSync(`test-samples/scientific/${file}`).subarray(0, 4096);
		assert.equal(sniffImageFormat(new Uint8Array(header)).hint, hint, `${file} is recognised by content`);
	}
	assert.equal(sniffImageFormat(text('RIFF1234WEBP')).hint, 'webp');
	assert.equal(sniffImageFormat(text('\0\0\0\x18ftypheic\0\0\0\0mif1heic')).hint, 'heic');
	assert.equal(sniffImageFormat(text('\0\0\0\x18ftypmif1\0\0\0\0mif1avif')).hint, 'avif', 'an AVIF that names the general HEIF brand first');
	assert.equal(filenameForDetectedFormat('IMG_1.HIF', { hint: 'heic', extension: 'heic', label: 'HEIC' }), 'IMG_1.HIF');
	for (const [signature, hint] of [['II*\0\x10\0\0\0CR\x02', 'cr2'], ['\0\0\0\x18ftypcrx \0\0\0\x01crx isom', 'cr3'],
		['FUJIFILMCCD-RAW 0201', 'raf'], ['IIRO\x08\0\0\0', 'orf'], ['IIU\0\x18\0\0\0', 'rw2'], ['\0MRM\0\0', 'mrw']]) {
		assert.equal(sniffImageFormat(text(signature)).hint, hint, `${hint} is recognised by content`);
	}
	// Most camera raw formats are TIFF files; there the name decides.
	assert.equal(sniffImageFormat(bytes(0x49, 0x49, 0x2a, 0x00), 'DSC_1.NEF').hint, 'nef');
	assert.equal(sniffImageFormat(bytes(0x49, 0x49, 0x2a, 0x00), 'https://example.org/a.dng?x=1').hint, 'dng');
	assert.equal(sniffImageFormat(bytes(0x49, 0x49, 0x2a, 0x00), 'a.tif').hint, 'tiff');
	assert.equal(filenameForDetectedFormat('DSC_1.NEF', { hint: 'nef', extension: 'nef', label: 'Camera raw' }), 'DSC_1.NEF');
	assert.equal(sniffImageFormat(bytes(0xff, 0x4f, 0xff, 0x51)).hint, 'jp2');
	assert.equal(sniffImageFormat(text('SIMPLE  =                    T')).hint, 'fits');
	const dicom = new Uint8Array(132); dicom.set(text('DICM'), 128);
	assert.equal(sniffImageFormat(dicom).hint, 'dicom');
	// PS3.10 lets the preamble hold a TIFF header ("dual personality" files).
	// The DICM marker must win, or the TIFF decoder gets a DICOM dataset.
	for (const tiffMagic of [[0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0], [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]]) {
		const dualPersonality = new Uint8Array(132);
		dualPersonality.set(tiffMagic, 0);
		dualPersonality.set(text('DICM'), 128);
		assert.equal(sniffImageFormat(dualPersonality).hint, 'dicom', 'a TIFF header in the DICOM preamble stays DICOM');
	}
	const tiffWithoutDicm = new Uint8Array(132);
	tiffWithoutDicm.set([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0], 0);
	assert.equal(sniffImageFormat(tiffWithoutDicm).hint, 'tiff', 'an ordinary TIFF longer than 132 bytes stays TIFF');
	assert.equal(sniffImageFormat(text('CDF\x01')).hint, 'netcdf');
	const hdf5 = bytes(0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a);
	assert.equal(sniffImageFormat(hdf5).hint, 'nc4');
	const userBlock = new Uint8Array(1024); userBlock.set(hdf5, 512);
	assert.equal(sniffImageFormat(userBlock).hint, 'nc4', 'HDF5 after a user block');
	assert.equal(sniffImageFormat(text('ZISRAWFILE')).hint, 'czi');
	assert.equal(sniffImageFormat(text('not an image')), null, 'unknown content is never guessed');
	assert.equal(sniffImageFormat(bytes(0x49, 0x49)), null, 'truncated signatures are harmless');

	const sgi = bytes(0x01, 0xda, 1, 2, 0, 3, 0, 4, 0, 2, 0, 3);
	assert.equal(sniffImageFormat(sgi).hint, 'rgb');
	assert.equal(filenameForDetectedFormat('image.RGBA', sniffImageFormat(sgi)), 'image.RGBA');
	assert.equal(filenameForDetectedFormat('download', sniffImageFormat(sgi)), 'download.rgb');
	assert.equal(sniffImageFormat(sgi.subarray(0, 4)), null);
	sgi[3] = 4;
	assert.equal(sniffImageFormat(sgi), null, 'invalid SGI sample size is not detected');

	const tiff = sniffImageFormat(bytes(0x49, 0x49, 0x2a, 0x00));
	assert.equal(filenameForDetectedFormat('download', tiff), 'download.tif');
	assert.equal(filenameForDetectedFormat('scene.TIFF', tiff), 'scene.TIFF');
	assert.equal(filenameForDetectedFormat('dem.geotiff', tiff), 'dem.geotiff');
	assert.equal(filenameForDetectedFormat('misleading.jpg', tiff), 'misleading.jpg.tif');

	// Signatures added for content whose name says nothing, each with a near miss.
	const at = (length, ...parts) => {
		const out = new Uint8Array(length);
		for (const [offset, value] of parts) { out.set(typeof value === 'string' ? Buffer.from(value, 'latin1') : value, offset); }
		return out;
	};
	const hint = value => sniffImageFormat(value)?.hint;
	assert.equal(hint(at(64, [0, '\x89HDF\r\n\x1a\n'])), 'nc4');
	assert.equal(hint(at(64, [0, '\x89HDF\n\n\x1a\n'])), undefined);
	assert.equal(hint(at(352, [0, [92, 1]], [344, 'n+1\0'])), 'nii');
	assert.equal(hint(at(352, [0, [92, 1]], [344, 'ni1\0'])), undefined, 'the pixels of an .hdr/.img pair are in the other file');
	assert.equal(hint(at(540, [0, [28, 2]], [4, 'n+2\0\r\n\x1a\n'])), 'nii');
	assert.equal(hint(at(64, [0, 'NRRD0004\n'])), 'nrrd');
	assert.equal(hint(at(64, [0, 'ObjectType = Image\n'])), 'mha');
	assert.equal(hint(at(64, [0, 'ObjectType = Tube\n'])), undefined);
	assert.equal(hint(at(1024, [208, 'MAP DA'])), 'mrc');
	assert.equal(hint(at(64, [0, [64, 1]], [8, '{"image":{"dtype"'])), 'safetensors');
	assert.equal(hint(at(64, [8, '{"image":{"dtype"'], [4, [1]])), undefined, 'a header of 4 GB');
	assert.equal(hint(at(512, [0, 'MATLAB 5.0 MAT-file'], [124, [0, 1, 0x49, 0x4d]])), 'mat');
	assert.equal(hint(at(1024, [0, 'MATLAB 7.3 MAT-file'], [124, [0, 2, 0x49, 0x4d]], [512, '\x89HDF\r\n\x1a\n'])), 'nc4');
	const member = name => at(96, [0, 'PK\x03\x04'], [26, [name.length]], [30, name]);
	assert.equal(hint(member('checkpoint/data.pkl')), 'pt');
	assert.equal(hint(member('checkpoint/other.pkl')), undefined);
	assert.equal(hint(at(64, [0, [8, 0, 5, 0]], [4, 'CS'])), 'dicom', 'DICOM without a preamble, explicit VR');
	assert.equal(hint(at(64, [0, [8, 0, 0, 0, 4, 0, 0, 0, 80, 0, 0, 0, 8, 0, 8, 0]])), 'dicom', 'and implicit VR');
	assert.equal(hint(at(64, [0, [8, 0, 5, 0, 7, 0, 9, 0]])), undefined, 'raw 16-bit samples 8, 5, 7, 9');
	assert.equal(hint(at(64, [0, 'BM'], [14, [40]])), 'bmp');
	assert.equal(hint(text('BMW drivers and other text that starts with these two letters')), undefined);
	assert.equal(hint(at(64, [0, [0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 104, 4, 0, 0, 22]])), 'ico');
	assert.equal(hint(new Uint8Array(Uint16Array.from({ length: 64 }, (_, i) => i).buffer)), undefined, 'raw 16-bit samples 0, 1, 2, 3');
	assert.equal(filenameForDetectedFormat('a.nc', sniffImageFormat(at(64, [0, '\x89HDF\r\n\x1a\n']))), 'a.nc');

	const response = new Response(new Uint8Array(20_000).fill(7));
	assert.equal((await readResponsePrefix(response, 4096)).length, 4096,
		'a server ignoring Range must not make the probe buffer its whole response');
	const originalFetch = global.fetch;
	try {
		for (const status of [200, 206]) {
			global.fetch = async (_url, options) => {
				assert.equal(options.headers.Range, 'bytes=0-4095');
				return new Response(bytes(0x49, 0x49, 0x2a, 0x00), {
					status, headers: { 'Accept-Ranges': 'bytes' },
				});
			};
			const probe = await probeRemoteImage('https://example.test/raw');
			assert.equal(probe.format.hint, 'tiff');
			assert.equal(probe.fullResponse, undefined);
			const download = await probeRemoteImage('https://example.test/raw', undefined, { keepFullResponse: true });
			if (status === 200) {
				assert.equal(download.fullResponse.bodyUsed, false);
				assert.deepEqual(new Uint8Array(await download.fullResponse.arrayBuffer()), bytes(0x49, 0x49, 0x2a, 0x00));
			} else {
				assert.equal(download.fullResponse, undefined);
				assert.equal(download.format.hint, 'tiff');
			}
			assert.equal(probe.supportsRanges, status === 206,
				'a full response must trigger download even when Accept-Ranges advertises support');
		}
		const body = bytes(0x49, 0x49, 0x2a, 0x00);
		for (const range of ['bytes 0-3/4', 'bytes 1-4/5', 'bytes 0-3/5', 'bytes 0-2/3', 'bytes 0-3/*', null]) {
			global.fetch = async (_url, options) => {
				assert.equal(options.headers.Range, 'bytes=0-16383');
				return new Response(body, { status: 206, headers: range ? { 'Content-Range': range } : {} });
			};
			const probe = await probeRemoteImage('https://example.test/a.tif', undefined, { rangeBytes: 16384 });
			assert.equal(probe.format.hint, 'tiff');
			if (range === 'bytes 0-3/4') {
				assert.deepEqual(probe.initialRange, { bytes: body, size: 4 });
			} else {
				assert.equal(probe.initialRange, undefined, 'cannot seed from ' + range);
			}
		}
	} finally { global.fetch = originalFetch; }
	console.log('Image header sniffing tests passed');
}

main().catch(error => { console.error(error); process.exit(1); });
