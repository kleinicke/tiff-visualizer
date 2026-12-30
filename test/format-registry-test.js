/**
 * Keeps the format registry and package.json's editor selectors in agreement.
 *
 * Adding a format used to mean editing the dispatch chain in imagePreview.ts,
 * the worker's switch, and the `customEditors` selectors in package.json, with
 * nothing checking that they matched. A format registered in package.json but
 * missing from the dispatch opens an editor that cannot decode the file; one
 * present in the dispatch but missing from package.json is simply never
 * reachable. Both failures are silent.
 *
 * Run with: node test/format-registry-test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

function selectorExtensions(packageJson) {
	const found = new Set();
	for (const editor of packageJson.contributes.customEditors) {
		// Bundle manifests open their own viewer rather than a registered decoder.
		if (editor.viewType === 'tiffVisualizer.xeniumViewer') { continue; }
		for (const selector of editor.selector) {
			// "*.{tif,tiff,...}" or "*.ext"
			const match = /\*\.\{([^}]*)\}|\*\.([A-Za-z0-9]+)$/.exec(selector.filenamePattern);
			if (!match) { continue; }
			const list = match[1] ? match[1].split(',') : [match[2]];
			for (const raw of list) {
				const extension = raw.trim().toLowerCase();
				if (extension) { found.add(extension); }
			}
		}
	}
	return found;
}

async function main() {
	const registryPath = path.join(__dirname, '..', 'out', 'media', 'modules', 'format-registry.js');
	if (!fs.existsSync(registryPath)) {
		console.log('⚠️  out/media/modules/format-registry.js not found — run `npm run compile` first. Skipping.');
		return;
	}
	const { FORMATS, COMPOUND_EXTENSIONS, allExtensions, isFolderImage, isImageFileName, resolveFormat, extensionOf, isTiffPath, layeredFormatOf, opensUnwrapped, unwrappedPath, undecodableImageMessage } =
		await import(registryPath.replace(/\\/g, '/'));
	const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

	console.log('🧪 Running format registry tests...\n');
	let count = 0;

	// --- registry internal consistency ---------------------------------------
	{
		const seen = new Map();
		for (const entry of FORMATS) {
			assert.ok(entry.kind && entry.label && entry.extensions.length > 0,
				`every entry needs a kind, label and at least one extension: ${JSON.stringify(entry)}`);
			for (const extension of entry.extensions) {
				assert.ok(!extension.startsWith('.'), `extensions are stored without a dot: '${extension}'`);
				assert.strictEqual(extension, extension.toLowerCase(), `extensions are lower-case: '${extension}'`);
				assert.ok(!seen.has(extension),
					`'.${extension}' is claimed twice (${seen.get(extension)} and ${entry.label})`);
				seen.set(extension, entry.label);
			}
			if (entry.kind === 'layered') {
				assert.ok(entry.layeredFormat, `layered entry '${entry.label}' needs a layeredFormat discriminator`);
			} else {
				assert.ok(!entry.layeredFormat, `non-layered entry '${entry.label}' must not set layeredFormat`);
			}
		}
		console.log(`✅ registry is internally consistent (${FORMATS.length} entries, ${seen.size} extensions)`);
		count++;
	}

	// --- package.json agreement ----------------------------------------------
	{
		const declared = selectorExtensions(packageJson);
		const registered = new Set(allExtensions());

		// NRRD is left to the 3D viewer, which opens it by default; two defaults would make
		// VS Code ask. `.pt`, `.pth` and `.mat` are also text files, of Zope, Python and Unity,
		// and `.dpt` also names spectroscopy tables and presentation templates.
		// DPT is tried automatically and falls back after checking the header.
		const onRequest = ['nrrd', 'pt', 'pth', 'mat'];
		const menu = packageJson.contributes.menus['visualizer.submenu'];
		const open = menu.find(item => item.command === 'tiffVisualizer.openImageFile');
		const pattern = /resourceExtname =~ \/(.+)\/i$/.exec(open.when);
		assert.ok(pattern, 'Open as Image must select extensions case-insensitively');
		const offered = new RegExp(pattern[1], 'i');
		assert.deepStrictEqual([...registered].filter(e => offered.test('.' + e)).sort(), ['dpt', ...onRequest].sort());
		const NOT_BY_DEFAULT = [...onRequest, 'raw', 'zarr'];
		const missingFromPackage = [...registered].filter(e => !declared.has(e) && !NOT_BY_DEFAULT.includes(e)).sort();
		assert.ok(NOT_BY_DEFAULT.every(e => !declared.has(e)));
		assert.deepStrictEqual(missingFromPackage, [],
			`the registry decodes these but package.json never opens them: ${missingFromPackage.join(', ')}`);

		const missingFromRegistry = [...declared].filter(e => !registered.has(e)).sort();
		assert.deepStrictEqual(missingFromRegistry, [],
			`package.json opens these but no decoder is registered, so they would fail to load: ${missingFromRegistry.join(', ')}`);

		console.log(`✅ package.json selectors and the registry agree on all ${declared.size} extensions`);
		count++;
	}

	// The Explorer entries name every extension, so a new format reaches them too.
	{
		const menu = packageJson.contributes.menus['visualizer.submenu'];
		const listed = menu.filter(item => /resourceFilename =~/.test(item.when) && item.command !== 'tiffVisualizer.openZarrFolder');
		assert.equal(listed.length, 2, 'Add Image to Visualizer Collection, Add Image as Layer');
		// A folder named scan.tif should offer the folder action just once.
		const folders = menu.filter(item => item.command === 'tiffVisualizer.browseAndAddToCollection' && item.when.startsWith('explorerResourceIsFolder && '));
		assert.equal(folders.length, 1, 'one collection action for folders');
		const raw = menu.find(item => item.command === 'tiffVisualizer.openRawFile');
		assert.ok(raw.when.startsWith('!explorerResourceIsFolder && '), 'raw data is opened from a file');
		const zarr = menu.find(item => item.command === 'tiffVisualizer.openZarrFolder');
		assert.ok(zarr.when.includes('explorerResourceIsFolder && resourceExtname'), 'a .zarr path is a folder');
		assert.ok(zarr.when.includes('!explorerResourceIsFolder && resourceFilename'), 'Zarr metadata is a file');
		for (const { command, when } of listed) {
			assert.ok(when.startsWith('!explorerResourceIsFolder && '), command + ' needs an image file');
			const pattern = new RegExp(/resourceFilename =~ \/(.*?)\/i/.exec(when)[1], 'i');
			// A Zarr dataset is a folder, which has a command of its own.
			const missing = [...allExtensions(), ...COMPOUND_EXTENSIONS].filter(extension => extension !== 'zarr' && !pattern.test(`image.${extension}`));
			assert.deepStrictEqual(missing, [], `"${command}" is missing for ${missing.join(', ')}`);
			for (const name of ['a.ppg', 'a.txt', 'a.gz', 'tif']) { assert.ok(!pattern.test(name), `"${command}" is not offered for ${name}`); }
		}
		console.log('✅ the Explorer entries cover every extension');
		count++;
	}

	// --- resolution behaviour -------------------------------------------------
	{
		assert.strictEqual(resolveFormat('/x/a.TIF').kind, 'tiff', 'extension match is case-insensitive');
		assert.strictEqual(resolveFormat('/x/a.ome.tif').kind, 'tiff', 'compound names use the last extension');
		assert.strictEqual(resolveFormat('/x/a.psd').layeredFormat, 'psd');
		// A counter in 16-bit samples begins like an icon; a TIFF's name is wrong instead.
		assert.strictEqual(resolveFormat('/x/a.raw', 'ico').label, 'Raw data');
		assert.strictEqual(resolveFormat('/x/a.raw', 'tiff').kind, 'tiff');
		assert.ok(isImageFileName('a.raw') && !isFolderImage('a.raw') && isFolderImage('a.tif'));
		assert.strictEqual(layeredFormatOf('/x/a.afphoto'), 'affinity');
		assert.strictEqual(layeredFormatOf('/x/a.tif'), null, 'a TIFF is not a layered document');
		assert.ok(isTiffPath('/x/a.btf'), 'BigTIFF spellings count as TIFF');
		for (const name of ['scan.BTF', 'photo.sgi', 'brain.nii.gz', 'm31.FITS.gz', 'm31.fit.gz', 'm31.ftz', 'a.b.tif', 'stack.ome.TIF.gz', 'x.npy.gz']) { assert.ok(isImageFileName(name), `${name} is collected from a folder`); }
		for (const name of ['IM000001', 'notes.txt', 'data.gz', 'tif']) { assert.ok(!isImageFileName(name), `${name} is not collected from a folder`); }
		assert.ok(isTiffPath('/x/dem.GeoTIFF'), 'the .geotiff suffix opens as TIFF');
		for (const name of ['slide.svs', 'panel.qptiff', 'slide.scn', 'cells.STK', 'cells.lsm']) { assert.ok(isTiffPath(name), `${name} opens as TIFF`); }
		assert.strictEqual(resolveFormat('/x/m31.fits.gz').kind, 'fits', 'a compressed FITS file opens as FITS');
		assert.deepStrictEqual(COMPOUND_EXTENSIONS.filter(suffix => !packageJson.contributes.customEditors.some(editor =>
			editor.selector.some(({ filenamePattern }) => filenamePattern === `*.${suffix}`))), [], 'package.json opens every compound suffix');
		assert.strictEqual(resolveFormat('/x/a.ome.tif.gz').kind, 'tiff', 'a compressed TIFF opens as TIFF');
		assert.strictEqual(resolveFormat('/x/a.zip.gz'), null);
		assert.deepStrictEqual(['a.tif.gz', 'https://x/a.TIF.GZ?v=1#z', 'a.nii.gz', 'a.fits.gz', 'a.tif', 'a.gz'].map(opensUnwrapped),
			[true, true, false, false, false, false], 'FITS and NIfTI decoders unpack their files themselves');
		assert.deepStrictEqual(['a.b.tif.gz', 'https://x/a.TIF.GZ?v=1', 'a.nii.gz'].map(unwrappedPath), ['a.b.tif', 'https://x/a.TIF?v=1', 'a.nii.gz']);
		assert.strictEqual(resolveFormat('/x/unknown.xyz'), null, 'unknown extensions resolve to null');
		assert.strictEqual(extensionOf('/x/noextension'), '', 'a name without a dot has no extension');

		// The extensionless-DICOM heuristic is deliberate and narrow; it used to
		// be the trailing arm of a long if/else chain where it read as a general
		// catch-all.
		assert.strictEqual(resolveFormat('/x/IM00001').kind, 'dicom',
			'extensionless files are treated as DICOM instances');
		assert.strictEqual(resolveFormat('/x/a.png', 'dicom').kind, 'dicom',
			'an explicit format hint overrides the extension');
		assert.strictEqual(resolveFormat('/x/download', 'psd').layeredFormat, 'psd',
			'a concrete signature hint retains the correct layered-document parser');
		console.log('✅ resolution handles case, compound names, hints and the extensionless-DICOM rule');
		count++;
	}

	// --- the message for a file the browser's decoder refused too -------------
	{
		assert.match(undecodableImageMessage('/x/notes.txt'), /"\.txt" files are not an image format/,
			'an unclaimed extension is named in the message');
		assert.match(undecodableImageMessage('vscode-resource://host/x/archive.ZIP?version=1'), /"\.zip"/,
			'the extension is read from URIs, lower-cased');
		assert.match(undecodableImageMessage('/x/photo.bmp'), /could not be decoded as an image/,
			'a claimed extension is reported as an unreadable image, not as an unknown format');
		assert.match(undecodableImageMessage('/x/notes.txt', 'png'), /could not be decoded as an image/,
			'a format hint counts as recognised');
		console.log('✅ undecodable files get a message that names the problem');
		count++;
	}

	console.log(`\n🎉 All ${count} format registry checks passed.\n`);
}

main().catch(error => {
	console.error('❌ Format registry test failed:');
	console.error(error);
	process.exit(1);
});
