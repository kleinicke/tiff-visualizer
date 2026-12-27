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
	assert.equal(sniffImageFormat(text('PF\n4 3\n-1.0\n')).hint, 'pfm');
	assert.equal(sniffImageFormat(text('P6\n4 3\n255\n')).hint, 'ppm');
	for (const [file, hint] of [['synthetic-stack.lif', 'lif'], ['synthetic-flim.sdt', 'sdt']]) {
		const header = fs.readFileSync(`test-samples/scientific/${file}`).subarray(0, 4096);
		assert.equal(sniffImageFormat(new Uint8Array(header)).hint, hint, `${file} is recognised by content`);
	}
	assert.equal(sniffImageFormat(text('RIFF1234WEBP')).hint, 'webp');
	assert.equal(sniffImageFormat(text('\0\0\0\x18ftypheic\0\0\0\0mif1heic')).hint, 'heic');
	assert.equal(sniffImageFormat(text('\0\0\0\x18ftypmif1\0\0\0\0mif1avif')).hint, 'avif', 'an AVIF that names the general HEIF brand first');
	assert.equal(filenameForDetectedFormat('IMG_1.HIF', { hint: 'heic', extension: 'heic', label: 'HEIC' }), 'IMG_1.HIF');
	assert.equal(sniffImageFormat(bytes(0xff, 0x4f, 0xff, 0x51)).hint, 'jp2');
	assert.equal(sniffImageFormat(text('SIMPLE  =                    T')).hint, 'fits');
	const dicom = new Uint8Array(132); dicom.set(text('DICM'), 128);
	assert.equal(sniffImageFormat(dicom).hint, 'dicom');
	assert.equal(sniffImageFormat(text('CDF\x01')).hint, 'netcdf');
	const hdf5 = bytes(0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a);
	assert.equal(sniffImageFormat(hdf5).hint, 'netcdf');
	const userBlock = new Uint8Array(1024); userBlock.set(hdf5, 512);
	assert.equal(sniffImageFormat(userBlock).hint, 'netcdf', 'HDF5 after a user block');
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
			assert.equal(probe.supportsRanges, status === 206,
				'a full response must trigger download even when Accept-Ranges advertises support');
		}
	} finally { global.fetch = originalFetch; }
	console.log('Image header sniffing tests passed');
}

main().catch(error => { console.error(error); process.exit(1); });
