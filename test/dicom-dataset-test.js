'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const ts = require('typescript');
const { URI, Utils } = require('vscode-uri');

function compileTs(sourcePath) {
	const output = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
		fileName: sourcePath,
	}).outputText;
	const loaded = new Module(sourcePath, module);
	loaded.filename = sourcePath;
	loaded.paths = Module._nodeModulePaths(path.dirname(sourcePath));
	loaded._compile(output, sourcePath);
	return loaded.exports;
}

function loadDicomDatasetModule() {
	const sourcePath = path.join(__dirname, '..', 'src', 'imagePreview', 'dicomDataset.ts');
	const manifestModule = compileTs(path.join(__dirname, '..', 'src', 'util', 'dicomManifest.ts'));
	const source = fs.readFileSync(sourcePath, 'utf8');
	const output = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
		fileName: sourcePath,
	}).outputText;
	const vscodeStub = {
		Uri: URI,
		FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
		workspace: {
			fs: {
				async readDirectory(uri) {
					return (await fs.promises.readdir(uri.fsPath, { withFileTypes: true }))
						.map(entry => [entry.name, entry.isDirectory() ? 2 : 1]);
				},
				async stat(uri) { return { size: (await fs.promises.stat(uri.fsPath)).size }; },
				async readFile(uri) { return fs.promises.readFile(uri.fsPath); },
			},
		},
	};
	const originalLoad = Module._load;
	Module._load = function (request, parent, isMain) {
		if (request === 'vscode') { return vscodeStub; }
		if (request === '../util/dicomManifest') { return manifestModule; }
		if (request === './source-push') { return { readLocalPrefix: async (uri, length) => fs.readFileSync(uri.fsPath).subarray(0, length) }; }
		return originalLoad.call(this, request, parent, isMain);
	};
	try {
		const loaded = new Module(sourcePath, module);
		loaded.filename = sourcePath;
		loaded.paths = Module._nodeModulePaths(path.dirname(sourcePath));
		loaded._compile(output, sourcePath);
		return loaded.exports;
	} finally {
		Module._load = originalLoad;
	}
}

const SAMPLES = path.join(__dirname, '..', 'test-samples', 'scientific');

/** The distinct positions a series offers must be as many as its images. */
function assertAllReachable(series) {
	const positions = new Set(series.planes.map(plane => series.axes.map(axis => plane.coordinates[axis.key]).join(',')));
	assert.strictEqual(positions.size, series.planes.length, `${series.label}: every image needs its own position`);
}

async function testNestedCompressedFolder(scanDicomFolder) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dicom-folder-'));
	try {
		// The layout of a hospital disc: patient, study and series folders.
		const compressed = fs.readdirSync(SAMPLES).filter(name => /^synthetic-ct-.*\.dcm$/.test(name));
		assert.ok(compressed.length >= 9, 'the compressed DICOM fixtures are part of the repository');
		compressed.forEach((name, index) => {
			const folder = path.join(root, 'DICOM', 'PA000001', 'ST000001', `SE00000${index % 3}`);
			fs.mkdirSync(folder, { recursive: true });
			fs.copyFileSync(path.join(SAMPLES, name), path.join(folder, `IM${index}`));
		});
		fs.writeFileSync(path.join(root, 'README.TXT'), 'not an image '.repeat(100));
		fs.mkdirSync(path.join(root, '.hidden'));
		fs.copyFileSync(path.join(SAMPLES, 'synthetic-ct.dcm'), path.join(root, '.hidden', 'IM0'));
		const manifest = await scanDicomFolder(URI.file(root));
		const files = new Set(manifest.series.flatMap(series => series.planes.map(plane => plane.resourceUri)));
		assert.strictEqual(files.size, compressed.length, 'every compressed file in every subfolder is found');
		assert.strictEqual(manifest.skippedFiles, undefined);
		console.log(`✅ Nested folder with ${compressed.length} compressed DICOM files`);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

/** Reading a prefix must give what reading the whole file gives. */
async function testHeaderPrefix({ parseDicomImageHeader, readDicomImageHeader }) {
	const element = (group, tag, vr, value, long = false) => {
		const head = Buffer.alloc(long ? 12 : 8);
		head.writeUInt16LE(group, 0); head.writeUInt16LE(tag, 2); head.write(vr, 4, 'latin1');
		if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
		return Buffer.concat([head, value]);
	};
	const undefinedLength = (group, tag, vr, content) => {
		const out = element(group, tag, vr, Buffer.alloc(0), true);
		out.writeUInt32LE(0xffffffff, 8);
		return Buffer.concat([out, content, Buffer.from([0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0])]);
	};
	const text = value => Buffer.from(value.length % 2 ? `${value} ` : value, 'utf8');
	const bValue = Buffer.alloc(8); bValue.writeDoubleLE(1000);
	// An undefined-length UN sequence holds implicit VR elements.
	const implicitItem = Buffer.concat([
		Buffer.from([0xfe, 0xff, 0x00, 0xe0, 0xff, 0xff, 0xff, 0xff]),
		Buffer.from([0x08, 0x00, 0x60, 0x00, 0x04, 0x00, 0x00, 0x00]), Buffer.from('CTXX'),
		Buffer.from([0xfe, 0xff, 0x0d, 0xe0, 0, 0, 0, 0]),
	]);
	const file = Buffer.concat([
		Buffer.alloc(128), Buffer.from('DICM'),
		element(0x0002, 0x0010, 'UI', text('1.2.840.10008.1.2.1')),
		element(0x0008, 0x0005, 'CS', text('ISO_IR 192')),
		element(0x0008, 0x0060, 'CS', text('MR')),
		element(0x0008, 0x103e, 'LO', text('Schädel t2')),
		element(0x0009, 0x0010, 'UV', Buffer.alloc(8), true),
		undefinedLength(0x0009, 0x0011, 'UN', implicitItem),
		element(0x0009, 0x0012, 'OB', Buffer.alloc(100_000), true), // a long private header
		element(0x0018, 0x9087, 'FD', bValue),
		element(0x0020, 0x000e, 'UI', text('1.2.3')),
		element(0x0028, 0x0010, 'US', Buffer.from([4, 0])),
		element(0x0028, 0x0011, 'US', Buffer.from([5, 0])),
		element(0x7fe0, 0x0010, 'OW', Buffer.alloc(3_000_000), true),
	]);
	const whole = parseDicomImageHeader(file);
	assert.ok(whole.hasPixelData);
	assert.deepStrictEqual([whole.rows, whole.columns, whole.modality, whole.seriesDescription, whole.bValue],
		[4, 5, 'MR', 'Schädel t2', 1000]);
	const lengths = [];
	const read = async length => { lengths.push(length); return file.subarray(0, length); };
	assert.deepStrictEqual(await readDicomImageHeader(file.length, read), whole);
	assert.ok(Math.max(...lengths) < file.length, 'the pixel data is not read');

	lengths.length = 0;
	const other = Buffer.alloc(5_000_000, 0x41);
	assert.strictEqual(await readDicomImageHeader(other.length, async length => { lengths.push(length); return other.subarray(0, length); }), null);
	assert.strictEqual(lengths.length, 1, 'other files are recognized by their first bytes');

	// Without the preamble, and declared implicit but written explicit.
	const facts = header => [header?.transferSyntax, header?.rows, header?.columns, header?.hasPixelData];
	assert.deepStrictEqual(facts(parseDicomImageHeader(file.subarray(128))), facts(whole));
	assert.deepStrictEqual(facts(parseDicomImageHeader(file.subarray(132))), facts(whole));
	const misnamed = Buffer.from(file);
	misnamed.write('1.2.840.10008.1.2\0\0\0', misnamed.indexOf('1.2.840.10008.1.2.1'), 'latin1');
	assert.deepStrictEqual(facts(parseDicomImageHeader(misnamed)), ['1.2.840.10008.1.2', 4, 5, true]);

	const deflated = fs.readFileSync(path.join(SAMPLES, 'synthetic-ct-deflated.dcm'));
	const reference = parseDicomImageHeader(fs.readFileSync(path.join(SAMPLES, 'synthetic-ct-codec-ref.dcm')));
	const inflated = await readDicomImageHeader(deflated.length, async length => deflated.subarray(0, length));
	assert.ok(inflated.hasPixelData);
	assert.deepStrictEqual([inflated.rows, inflated.columns], [reference.rows, reference.columns]);
	console.log('✅ DICOM headers read from a prefix, deflated ones included');
}

function testTransferSyntaxParity({ DECODABLE_TRANSFER_SYNTAXES }) {
	const rust = fs.readFileSync(path.join(__dirname, '..', 'crates', 'image-decoders', 'src', 'formats', 'dicom.rs'), 'utf8');
	const encoding = rust.slice(rust.indexOf('fn parse_dicom_context'), rust.indexOf('Compressed or unsupported DICOM Transfer Syntax'));
	const known = new Set(encoding.match(/1\.2\.840\.10008\.1\.2[.\d]*/g));
	assert.deepStrictEqual([...DECODABLE_TRANSFER_SYNTAXES].sort(), [...known].sort(),
		'the folder scan and the decoder must know the same transfer syntaxes');
}

function testRepeatedPositions(buildDicomManifest, findDatasetPlane) {
	const image = (index, z, extra = {}) => ({
		resourceUri: `f${index}`, path: `f${index}`,
		header: { studyUid: 's', seriesUid: 'a', sopUid: `i${index}`, seriesNumber: 1, rows: 4, columns: 4, frames: 1, hasPixelData: true,
			instanceNumber: index + 1, position: [0, 0, z], orientation: [1, 0, 0, 0, 1, 0], transferSyntax: '1.2.840.10008.1.2.1', ...extra },
	});
	const series = images => {
		const manifest = buildDicomManifest(images, 'x', 'x');
		assert.strictEqual(manifest.series.length, 1);
		assertAllReachable(manifest.series[0]);
		return manifest;
	};
	const range = count => Array.from({ length: count }, (_, i) => i);

	const fmri = series(range(200).map(i => image(i, 0, { acquisitionNumber: i + 1 }))).series[0];
	assert.deepStrictEqual(fmri.axes.map(axis => [axis.label, axis.size]), [['Slice', 1], ['Volume', 200]]);
	assert.strictEqual(fmri.planes.find(plane => plane.coordinates.repeat === 7).resourceUri, 'f7');

	const diffusion = series(range(90).map(i => image(i, (i % 30) * 3, { bValue: [1000, 0, 500][Math.floor(i / 30)] }))).series[0];
	assert.deepStrictEqual(diffusion.axes[1], { key: 'repeat', label: 'b-value', size: 3, valueLabels: ['0', '500', '1000'] });
	assert.strictEqual(diffusion.planes.find(plane => plane.coordinates.z === 2 && plane.coordinates.repeat === 0).resourceUri, 'f32');

	// Trigger times drift between slices, so the axis has no value labels.
	const cine = series(range(250).map(i => image(i, Math.floor(i / 25) * 8, { triggerTime: (i % 25) * 40 + Math.floor(i / 25) }))).series[0];
	assert.deepStrictEqual(cine.axes[1], { key: 'repeat', label: 'Trigger time (ms)', size: 25 });

	series(range(12).map(i => image(i, i % 4, { instanceNumber: undefined })));
	series(range(12).map(i => image(i, i % 4, { temporalPosition: i < 8 ? Math.floor(i / 4) + 1 : undefined })));

	// One slice scanned twice: the other slices stay reachable on the second step.
	const uneven = series([image(0, 0), image(1, 1), image(2, 2), image(3, 1)]);
	const found = findDatasetPlane(uneven, 0, { z: 2, repeat: 1 });
	assert.deepStrictEqual([found.plane.resourceUri, found.coordinates], ['f2', { z: 2, repeat: 0 }]);
	assert.strictEqual(findDatasetPlane(uneven, 0, { z: 1, repeat: 1 }).plane.resourceUri, 'f3');

	assert.strictEqual(series(range(4).map(i => image(i, i, { sopUid: '1.2.3' }))).series[0].planes.length, 4, 'a constant UID is no duplicate');
	assert.strictEqual(series(range(4).map(i => image(i, i, { orientation: [1, i % 2 ? 1e-6 : -1e-6, 0, 0, 1, 0] }))).series[0].planes.length, 4);
	const planes = buildDicomManifest([image(0, 0), image(1, 0, { orientation: [1, 0, 0, 0, 0, -1] })], 'x', 'x');
	assert.strictEqual(planes.series.length, 2, 'axial and coronal images stay apart');

	const studies = buildDicomManifest([
		image(0, 0, { studyUid: 'new', studyDate: '20240102', seriesDescription: 't2_tse_sag', modality: 'MR' }),
		image(1, 0, { studyUid: 'old', studyDate: '20230102', studyDescription: 'Knee', seriesUid: 'b', seriesNumber: 4 }),
	], 'x', 'x');
	assert.deepStrictEqual(studies.series.map(entry => entry.label), ['Knee 2023-01-02 · Series 4', '2024-01-02 · Series 1 · MR · t2_tse_sag']);

	const scout = image(0, 0, { seriesUid: 'scout', seriesNumber: 1 });
	const scan = range(3).map(i => image(i + 1, i, { seriesUid: 'scan', seriesNumber: 2 }));
	const ordered = buildDicomManifest([scout, ...scan], 'x', 'x');
	assert.deepStrictEqual(ordered.series.map(entry => entry.planes.length), [1, 3], 'series keep the order of the scan');
	assert.strictEqual(ordered.initialSeriesIndex, 1, 'the series with the most slices opens');
	assert.deepStrictEqual(ordered.initialCoordinates, { z: 0 });
	assert.strictEqual(studies.initialSeriesIndex, 0);

	const video = image(9, 9, { transferSyntax: '1.2.840.10008.1.2.4.102' });
	assert.strictEqual(buildDicomManifest([image(0, 0), video], 'x', 'x').skippedFiles, 1);
	assert.throws(() => buildDicomManifest([video], 'x', 'x'), /cannot open, such as video/);
	console.log('✅ Repeated slice positions, tolerant grouping, series labels and skipped files');
}

/** Mosaics: how many slices a header states, and a series for them beside the stored images. */
function testMosaics({ parseDicomImageHeader, buildDicomManifest }, findDatasetPlane) {
	const element = (tag, vr, value) => {
		const long = vr === 'OB' || vr === 'OW';
		const head = Buffer.alloc(long ? 12 : 8);
		head.writeUInt16LE(tag >>> 16, 0);
		head.writeUInt16LE(tag & 0xffff, 2);
		head.write(vr, 4, 'latin1');
		if (long) { head.writeUInt32LE(value.length, 8); } else { head.writeUInt16LE(value.length, 6); }
		return Buffer.concat([head, value]);
	};
	const us = value => Buffer.from(new Uint16Array([value]).buffer);
	const words = (...values) => Buffer.from(new Uint32Array(values).buffer);
	const csa = Buffer.concat([Buffer.from('SV10'), Buffer.alloc(12), Buffer.from('NumberOfImagesInMosaic'.padEnd(64, '\0')),
		words(1, 0, 10, 6, 77), words(8, 8, 77, 8), Buffer.from('30     \0')]);
	const slicesOf = (type, ...elements) => parseDicomImageHeader(Buffer.concat([
		Buffer.alloc(128), Buffer.from('DICM'), element(0x00020010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0')),
		element(0x00080008, 'CS', Buffer.from(type)), ...elements.filter(([tag]) => tag < 0x00280000).map(args => element(...args)),
		element(0x00280010, 'US', us(384)), element(0x00280011, 'US', us(384)),
		...elements.filter(([tag]) => tag > 0x00280000).map(args => element(...args)), element(0x7fe00010, 'OW', Buffer.alloc(2)),
	])).mosaicSlices;
	const type = 'ORIGINAL\\PRIMARY\\M\\MOSAIC ';
	assert.strictEqual(slicesOf(type, [0x0019100a, 'US', us(36)]), 36);
	assert.strictEqual(slicesOf(type, [0x00291010, 'OB', csa]), 30);
	assert.strictEqual(slicesOf(type), undefined);
	assert.strictEqual(slicesOf(type, [0x0019100a, 'US', us(26 * 26)]), undefined, '384 is no multiple of 26');
	assert.strictEqual(slicesOf('ORIGINAL\\PRIMARY\\M ', [0x0019100a, 'US', us(36)]), undefined);

	const manifest = buildDicomManifest([1, 2, 3].map(volume => ({
		resourceUri: `v${volume}`, path: `v${volume}`,
		header: { studyUid: 's', seriesUid: 'a', sopUid: `i${volume}`, seriesNumber: 1, rows: 384, columns: 384, frames: 1, hasPixelData: true,
			acquisitionNumber: volume, position: [0, 0, 0], orientation: [1, 0, 0, 0, 1, 0], transferSyntax: '1.2.840.10008.1.2.1', mosaicSlices: 36 },
	})), 'x', 'x');
	assert.deepStrictEqual(manifest.series.map(series => series.label), ['Series 1', 'Series 1 · single slices']);
	assert.strictEqual(manifest.series[0].planes.length, 3);
	assert.deepStrictEqual(manifest.series[1].axes.map(axis => [axis.label, axis.size]), [['Slice', 36], ['Volume', 3]]);
	const { plane } = findDatasetPlane(manifest, 1, { z: 5, repeat: 2 });
	assert.deepStrictEqual([plane.resourceUri, plane.frameIndex], ['v3', 6]);
	console.log('✅ Siemens mosaics offer their single slices');

	const ul = value => words(value);
	const slide = (columns, rows, frames, organization) => parseDicomImageHeader(Buffer.concat([
		Buffer.alloc(128), Buffer.from('DICM'), element(0x00020010, 'UI', Buffer.from('1.2.840.10008.1.2.1\0')),
		element(0x00209311, 'CS', Buffer.from(organization)), element(0x00280008, 'IS', Buffer.from(String(frames).padStart(6))),
		element(0x00280010, 'US', us(256)), element(0x00280011, 'US', us(256)),
		element(0x00480006, 'UL', ul(columns)), element(0x00480007, 'UL', ul(rows)), element(0x7fe00010, 'OW', Buffer.alloc(2)),
	]));
	assert.deepStrictEqual(slide(1000, 700, 12, 'TILED_FULL').slideSize, [1000, 700]);
	assert.strictEqual(slide(1000, 700, 11, 'TILED_FULL').slideSize, undefined);
	assert.deepStrictEqual(slide(1000, 700, 11, 'TILED_SPARSE').slideSize, [1000, 700]);
	assert.strictEqual(slide(60000, 50000, 46060, 'TILED_FULL').slideSize, undefined);
	const levels = [[60000, 50000, 46060], [1000, 700, 12], [4000, 2800, 176]].map(([columns, rows, frames], index) => ({
		resourceUri: `l${index}`, path: `l${index}`,
		header: { ...slide(columns, rows, frames, 'TILED_FULL'), seriesUid: 'a', sopUid: `i${index}`, seriesNumber: 3 },
	}));
	const pyramid = buildDicomManifest(levels, 'x', 'x').series;
	assert.deepStrictEqual(pyramid.map(series => series.label), ['Series 3', 'Series 3 · whole slide']);
	assert.deepStrictEqual(pyramid[1].axes, [{ key: 'level', label: 'Zoom level', size: 2, valueLabels: ['4000 × 2800', '1000 × 700'] }]);
	assert.deepStrictEqual(pyramid[1].planes.map(plane => [plane.resourceUri, plane.frameIndex]), [['l2', 176], ['l1', 12]]);
	console.log('✅ Zoom levels of a whole-slide image are offered as pictures');
}

async function main() {
	const { parseDicomImageHeader, scanDicomFolder, buildDicomManifest } = loadDicomDatasetModule();
	const manifestModule = compileTs(path.join(__dirname, '..', 'src', 'util', 'dicomManifest.ts'));
	const { findDatasetPlane } = compileTs(path.join(__dirname, '..', 'shared', 'dataset.ts'));
	await testNestedCompressedFolder(scanDicomFolder);
	await testHeaderPrefix(manifestModule);
	testTransferSyntaxParity(manifestModule);
	testRepeatedPositions(buildDicomManifest, findDatasetPlane);
	testMosaics(manifestModule, findDatasetPlane);
	const synthetic = fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'scientific', 'synthetic-ct.dcm'));
	const header = parseDicomImageHeader(synthetic);
	assert.ok(header?.hasPixelData);
	assert.strictEqual(header.transferSyntax, '1.2.840.10008.1.2.1');
	assert.strictEqual(header.windowCenter, -640);
	assert.strictEqual(header.windowWidth, 1500);
	assert.strictEqual(header.photometricInterpretation, 'MONOCHROME2');

	const realFolder = '/Users/florian/Projects/cursor/test_data/testfiles/scientific/MRT OSG Februar 2023';
	if (fs.existsSync(realFolder)) {
		const firstReal = fs.readdirSync(realFolder).map(name => path.join(realFolder, name)).find(file => fs.statSync(file).isFile());
		const realHeader = parseDicomImageHeader(fs.readFileSync(firstReal));
		assert.ok(realHeader, 'real extensionless DICOM header should parse');
		assert.ok(realHeader.hasPixelData, 'real extensionless DICOM should expose pixel data');
		const manifest = await scanDicomFolder(URI.file(realFolder));
		assert.strictEqual(manifest.kind, 'dicom');
		assert.strictEqual(manifest.series.length, 4);
		assert.deepStrictEqual(manifest.series.map(series => series.planes.length), [44, 26, 26, 36]);
		assert.ok(manifest.series.every(series => series.axes[0].key === 'z'));
		assert.ok(manifest.series.every(series => series.planes.every((plane, z) => plane.coordinates.z === z && plane.format === 'dicom')));
		assert.ok(manifest.series.flatMap(series => series.planes).every(plane => !Utils.basename(URI.parse(plane.resourceUri)).includes('.')));
		console.log('✅ Real DICOM folder: four spatially ordered MR series (44, 26, 26, 36 slices)');
	} else {
		console.log('⏭️  Skipped: the private MR study is not on this computer');
	}

	const jpegFolder = '/Users/florian/Projects/cursor/test_data/testfiles/scientific';
	const jpegFixture = path.join(jpegFolder, '0002.DCM');
	if (fs.existsSync(jpegFixture)) {
		const jpegHeader = parseDicomImageHeader(fs.readFileSync(jpegFixture));
		assert.ok(jpegHeader?.hasPixelData, 'JPEG Baseline DICOM should be recognized from its header');
		assert.strictEqual(jpegHeader.transferSyntax, '1.2.840.10008.1.2.4.50');
		assert.strictEqual(jpegHeader.frames, 96);
		const manifest = await scanDicomFolder(URI.file(jpegFolder));
		const frameSeries = manifest.series.find(series => series.axes.some(axis => axis.key === 'frame'));
		assert.ok(frameSeries, 'multi-frame DICOM should expose a Frame axis');
		assert.deepStrictEqual(frameSeries.axes.map(axis => axis.key), ['frame']);
		assert.strictEqual(frameSeries.axes.find(axis => axis.key === 'frame').size, 96);
		assert.strictEqual(frameSeries.planes.length, 96);
		assert.deepStrictEqual(frameSeries.planes.map(plane => plane.frameIndex), Array.from({ length: 96 }, (_, i) => i));
		console.log('✅ Real JPEG Baseline DICOM: 96-frame dataset axis');
	} else {
		console.log('⏭️  Skipped: the private JPEG Baseline file is not on this computer');
	}

	// Host-independent grouping, as the website's folder picker uses it.
	const axial = [1, 0, 0, 0, 1, 0];
	const slice = (name, z, extra = {}) => ({
		resourceUri: `scan/${name}`, path: `scan/${name}`,
		header: { studyUid: 's', seriesUid: 'ct', sopUid: name, seriesNumber: 2, rows: 4, columns: 4, frames: 1,
			transferSyntax: '1.2.840.10008.1.2.1', hasPixelData: true, position: [0, 0, z], orientation: axial, modality: 'CT', ...extra },
	});
	const built = buildDicomManifest([
		slice('b.dcm', 5), slice('a.dcm', 10), slice('c.dcm', 0),
		{ ...slice('copy-of-c.dcm', 0), header: { ...slice('c.dcm', 0).header } },
		slice('scout.dcm', 0, { seriesUid: 'scout', seriesNumber: 1, sopUid: 'scout', modality: 'MR' }),
	], 'scan', 'scan');
	assert.deepStrictEqual(built.series.map(series => series.label), ['Series 1 · MR', 'Series 2 · CT']);
	assert.deepStrictEqual(built.series[1].planes.map(plane => plane.resourceUri), ['scan/c.dcm', 'scan/b.dcm', 'scan/a.dcm']);
	assert.deepStrictEqual(built.series[1].axes, [{ key: 'z', label: 'Slice', size: 3 }]);
	assert.throws(() => buildDicomManifest([], 'empty', 'empty'), /No DICOM images/);
	console.log('✅ Host-independent DICOM series grouping, slice order and duplicate removal');

	console.log('✅ Extensionless DICOM detection and dataset manifest grouping');
}

main().catch(error => {
	console.error('❌ DICOM dataset test failed:');
	console.error(error);
	process.exit(1);
});
