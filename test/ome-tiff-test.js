/**
 * OME-XML parsing and C/Z/T -> TIFF IFD mapping tests.
 * Run with: node test/ome-tiff-test.js (after npm run compile:quick)
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

function loadOmeMetadataFileModule() {
	const file = path.join(__dirname, '..', 'src', 'imagePreview', 'omeMetadataFile.ts');
	const output = esbuild.buildSync({
		entryPoints: [file], bundle: true, format: 'cjs', platform: 'node', write: false,
	}).outputFiles[0].text;
	const loaded = { exports: {} };
	new Function('exports', 'require', 'module', '__filename', '__dirname', output)(loaded.exports, require, loaded, file, path.dirname(file));
	return loaded.exports;
}

async function main() {
	const {
		findOmeXmlInTags,
		omeCoordinatesToIfd,
		omeMissingPlaneMessage,
		omeIfdToCoordinates,
		parseOmeBinaryOnly,
		parseOmeXml,
		parseOmeXmlImages,
		parseImageJMetadata,
		parseImageJLabels,
		parseImageJRanges,
	} = await import(path.join('..', 'out', 'media', 'modules', 'ome-tiff.js').replace(/\\/g, '/'));
	const imageJ = parseImageJMetadata('ImageJ=1.11a\nimages=120\nchannels=2\nslices=60\nhyperstack=true\n', 256, 256, 120);
	assert.ok(imageJ);
	assert.equal(omeCoordinatesToIfd(imageJ, { c: 1, z: 12, t: 0 }), 25);
	assert.deepEqual(omeIfdToCoordinates(imageJ, 119), { c: 1, z: 59, t: 0 });
	assert.equal(parseImageJMetadata('ImageJ=1.11a\nimages=120\nchannels=2\nslices=60', 256, 256, 119), null);

	// ImageJ keeps channel names as slice labels in private tags 50838 (byte
	// counts) and 50839 (data). Build both the way ImageJ and tifffile write them.
	function imageJTags(labels, littleEndian) {
		const text = value => {
			const out = [];
			for (const character of value) { out.push(littleEndian ? [character.charCodeAt(0) & 255, character.charCodeAt(0) >> 8] : [character.charCodeAt(0) >> 8, character.charCodeAt(0) & 255]); }
			return out.flat();
		};
		const code = value => (littleEndian ? [...value].reverse().join('') : value);
		const word = value => (littleEndian ? [value & 255, 0, 0, 0] : [0, 0, 0, value]);
		const header = [...Buffer.from(code('IJIJ')), ...Buffer.from(code('info')), ...word(1), ...Buffer.from(code('labl')), ...word(labels.length)];
		const info = text('x=1');
		const records = labels.map(text);
		const data = [...header, ...info, ...records.flat()];
		const counts = [header.length, info.length, ...records.map(record => record.length)];
		return [
			{ tag: 50838, name: 'Unknown(50838)', group: 'TIFF', value: counts.join(', ') },
			{ tag: 50839, name: 'Unknown(50839)', group: 'TIFF', value: data.join(', ') },
		];
	}
	for (const littleEndian of [true, false]) {
		const labels = ['DAPI', 'Granzyme B', 'CD3e'];
		assert.deepEqual(parseImageJLabels(imageJTags(labels, littleEndian)), labels, `labels (${littleEndian ? 'II' : 'MM'})`);
	}
	assert.deepEqual(parseImageJLabels(imageJTags(['Ünï', ''], true)), ['Ünï', '']);
	assert.deepEqual(parseImageJLabels([]), []);

	// The display range an ImageJ file was saved with, one per channel of a composite.
	const rangeTags = (littleEndian, ...ranges) => {
		const head = Buffer.alloc(12 + ranges.length * 16);
		head.write(littleEndian ? 'JIJIgnar' : 'IJIJrang');
		head[littleEndian ? 'writeUInt32LE' : 'writeUInt32BE'](1, 8);
		ranges.flat().forEach((value, i) => head[littleEndian ? 'writeDoubleLE' : 'writeDoubleBE'](value, 12 + i * 8));
		return [{ tag: 50838, name: '', group: '', value: `12, ${ranges.length * 16}` }, { tag: 50839, name: '', group: '', value: [...head].join(', ') }];
	};
	const saved = 'ImageJ=1.54f\nmin=100.0\nmax=2500.5\n';
	assert.deepEqual(parseImageJRanges(saved), [{ min: 100, max: 2500.5 }]);
	for (const littleEndian of [true, false]) {
		assert.deepEqual(parseImageJRanges(saved, rangeTags(littleEndian, [1, 9], [-2.5, 7], [4, 4])), [{ min: 1, max: 9 }, { min: -2.5, max: 7 }, null]);
	}
	for (const none of ['', 'min=1\nmax=5', 'ImageJ=1.54f\n', 'ImageJ=1.54f\nmin=0.0\nmax=0.0\n', 'ImageJ=1.54f\nmin=5\nmax=1\n', 'ImageJ=1.54f\nmin=NaN\nmax=3\n']) {
		assert.deepEqual(parseImageJRanges(none), [], none);
	}
	assert.deepEqual(parseImageJLabels([{ tag: 50838, name: '', group: '', value: '4, 8' }, { tag: 50839, name: '', group: '', value: '1, 2, 3, 4' }]), [], 'wrong magic');
	const truncated = imageJTags(['DAPI', 'CD44'], true);
	truncated[1].value = truncated[1].value.split(', ').slice(0, 36).join(', ');
	assert.deepEqual(parseImageJLabels(truncated), ['DAPI'], 'truncated data keeps the records that are complete');

	const named = parseImageJMetadata('ImageJ=1.53v\nimages=3\nchannels=3\nmode=color\n', 8, 8, 3, ['DAPI', 'GFP', 'RFP']);
	assert.deepEqual(named.channels.map(channel => channel.name), ['DAPI', 'GFP', 'RFP']);
	// One label per plane of a hyperstack: the first C name the channels.
	const perPlane = parseImageJMetadata('ImageJ=1.53v\nimages=4\nchannels=2\nslices=2\n', 8, 8, 4, ['A', 'B', 'A', 'B']);
	assert.deepEqual(perPlane.channels.map(channel => channel.name), ['A', 'B']);
	assert.deepEqual(parseImageJMetadata('ImageJ=1.53v\nimages=3\nchannels=3\n', 8, 8, 3, ['only', 'two']).channels.map(channel => channel.name), ['', '', ''], 'a label count that fits neither is ignored');
	assert.deepEqual(parseImageJMetadata('ImageJ=1.53v\nimages=2\nchannels=2\n', 8, 8, 2, ['', '']).channels.map(channel => channel.name), ['', ''], 'all-empty labels are not names');

	const xml = `<?xml version="1.0" encoding="UTF-8"?>
	<ome:OME xmlns:ome="http://www.openmicroscopy.org/Schemas/OME/2016-06" Creator="Unit &amp; Integration">
	  <ome:Instrument ID="Instrument:0">
	    <ome:Objective ID="Objective:0" Manufacturer="Nikon" Model="Plan Apo" NominalMagnification="60" LensNA="1.4" Immersion="Oil"/>
	  </ome:Instrument>
	  <ome:Image ID="Image:0" Name="DAPI &amp; GFP stack">
	    <ome:ObjectiveSettings ID="Objective:0"/>
	    <ome:Pixels ID="Pixels:0" DimensionOrder="XYTCZ" Type="uint16" SizeX="64" SizeY="32" SizeC="2" SizeZ="3" SizeT="2"
	      PhysicalSizeX="0.108" PhysicalSizeXUnit="µm" PhysicalSizeY="0.108" PhysicalSizeYUnit="µm" PhysicalSizeZ="0.5" PhysicalSizeZUnit="µm">
	      <ome:Channel ID="Channel:0:0" Name="DAPI" Color="65535" SamplesPerPixel="1"/>
	      <ome:Channel ID="Channel:0:1" Name="GFP" Color="16711935" SamplesPerPixel="1"/>
	      <ome:TiffData IFD="9" FirstC="1" FirstZ="2" FirstT="1" PlaneCount="1"/>
	      <ome:TiffData IFD="0" FirstC="0" FirstZ="0" FirstT="0" PlaneCount="9"/>
	    </ome:Pixels>
	  </ome:Image>
	</ome:OME>`;

	const metadata = parseOmeXml(xml);
	assert.ok(metadata, 'namespace-prefixed OME XML should parse');
	assert.strictEqual(metadata.creator, 'Unit & Integration');
	assert.strictEqual(metadata.imageName, 'DAPI & GFP stack');
	assert.strictEqual(metadata.dimensionOrder, 'XYTCZ');
	assert.deepStrictEqual([metadata.planeSizeC, metadata.sizeZ, metadata.sizeT], [2, 3, 2]);
	assert.deepStrictEqual(metadata.channels.map(channel => channel.name), ['DAPI', 'GFP']);
	assert.strictEqual(metadata.channels[0].colorCss, '#0000ffff');
	assert.strictEqual(metadata.physicalSizeX, 0.108);
	assert.strictEqual(metadata.objective.model, 'Plan Apo');
	assert.strictEqual(metadata.objective.nominalMagnification, 60);
	assert.strictEqual(metadata.objective.lensNA, 1.4);

	// XYTCZ means T is fastest, then C, then Z. Explicit TiffData wins for
	// the final coordinate, while PlaneCount expands the other mapping.
	assert.strictEqual(omeCoordinatesToIfd(metadata, { c: 0, z: 0, t: 0 }), 0);
	assert.strictEqual(omeCoordinatesToIfd(metadata, { c: 0, z: 0, t: 1 }), 1);
	assert.strictEqual(omeCoordinatesToIfd(metadata, { c: 1, z: 0, t: 0 }), 2);
	assert.strictEqual(omeCoordinatesToIfd(metadata, { c: 1, z: 2, t: 1 }), 9);
	assert.deepStrictEqual(omeIfdToCoordinates(metadata, 9), { c: 1, z: 2, t: 1 });

	const extracted = findOmeXmlInTags([{ tag: 270, name: 'ImageDescription', group: 'TIFF', value: xml }]);
	assert.strictEqual(extracted, xml);
	assert.strictEqual(parseOmeXml('<not-ome/>'), null);
	const defaultMapping = parseOmeXml(
		'<OME><Image><Pixels DimensionOrder="XYZTC" SizeX="1" SizeY="1" SizeZ="2" SizeT="2" SizeC="1"><TiffData/></Pixels></Image></OME>'
	);
	assert.strictEqual(defaultMapping.tiffData[0].planeCount, 4, 'attribute-free TiffData maps every plane');
	assert.strictEqual(omeCoordinatesToIfd(defaultMapping, { c: 0, z: 1, t: 1 }), 3);

	// What other writers leave out or write differently.
	const pixels = (attributes, body) => `<OME><Image><Pixels DimensionOrder="XYCZT" SizeX="1" SizeY="1" SizeT="1" ${attributes}>${body}</Pixels></Image></OME>`;
	for (const channels of ['', '<Channel Name="colour"/>']) {
		const rgb = pixels('SizeC="3" SizeZ="2"', `${channels}<TiffData/>`);
		const bands = parseOmeXml(rgb, { samplesPerPixel: 3 });
		assert.strictEqual(bands.planeSizeC, 1, 'the bands of an RGB page are not planes');
		assert.strictEqual(omeCoordinatesToIfd(bands, { c: 0, z: 1, t: 0 }), 1);
		const pages = parseOmeXml(rgb, { samplesPerPixel: 1 });
		assert.strictEqual(pages.planeSizeC, 3, 'one-sample pages are planes');
		assert.strictEqual(omeCoordinatesToIfd(pages, { c: 0, z: 1, t: 0 }), 3);
	}
	const quoted = parseOmeXml(pixels('SizeC="2" SizeZ="1"',
		'<!-- <Channel Name="old"/> --><Channel Name="CD4>CD8" Color="65535"/><Channel Name=\'say "a" &#181;\'/><TiffData/>'));
	assert.deepStrictEqual(quoted.channels.map(channel => channel.name), ['CD4>CD8', 'say "a" µ']);
	assert.strictEqual(quoted.channels[0].color, 65535);
	const planeIn = (ifd, c, file) => `<TiffData IFD="${ifd}" FirstC="${c}"><UUID FileName="${file}">urn:uuid:${file}</UUID></TiffData>`;
	const itself = parseOmeXml(pixels('SizeC="2" SizeZ="1"', planeIn(1, 0, 'a.ome.tif') + planeIn(0, 1, 'a.ome.tif')));
	assert.strictEqual(omeCoordinatesToIfd(itself, { c: 0, z: 0, t: 0 }), 1, 'planes that all lie in one file lie in this one');
	const second = parseOmeXml(pixels('SizeC="2" SizeZ="1"', planeIn(0, 0, 'a.ome.tif') + planeIn(0, 1, 'b.ome.tif')), { fileName: 'b.ome.tif' });
	assert.deepStrictEqual(second.coordinateToIfd, { '1,0,0': 0 }, 'only the planes of the opened file are its own');

	const multiFile = parseOmeXml(
		'<OME UUID="urn:uuid:dataset"><Image ID="Image:0" Name="Fileset"><Pixels DimensionOrder="XYZTC" SizeX="1" SizeY="1" SizeZ="2" SizeT="1" SizeC="2">' +
		'<Channel Name="DAPI"/><Channel Name="GFP"/>' +
		'<TiffData IFD="0" FirstC="0" FirstZ="0" FirstT="0" PlaneCount="2"><UUID FileName="c0.ome.tif">urn:uuid:c0</UUID></TiffData>' +
		'<TiffData IFD="0" FirstC="1" FirstZ="0" FirstT="0" PlaneCount="2"><UUID FileName="c1.ome.tif">urn:uuid:c1</UUID></TiffData>' +
		'</Pixels></Image></OME>'
	);
	assert.strictEqual(multiFile.coordinateToPlane['0,1,0'].fileName, 'c0.ome.tif');
	assert.strictEqual(multiFile.coordinateToPlane['0,1,0'].ifd, 1);
	assert.strictEqual(multiFile.coordinateToPlane['1,0,0'].fileName, 'c1.ome.tif');
	assert.strictEqual(multiFile.coordinateToPlane['1,0,0'].uuid, 'urn:uuid:c1');

	// Exercise a real OME-TIFF when the shared scientific fixture repository is
	// present. The test remains portable for clean checkouts.
	const realFixture = '/Users/florian/Projects/cursor/test_data/testfiles/exampletiffs/4D-series.ome.tif';
	if (fs.existsSync(realFixture)) {
		const GeoTIFF = require('geotiff');
		const bytes = fs.readFileSync(realFixture);
		const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		const tiff = await GeoTIFF.fromArrayBuffer(arrayBuffer);
		const firstImage = await tiff.getImage(0);
		const real = parseOmeXml(firstImage.fileDirectory.ImageDescription);
		assert.ok(real);
		assert.deepStrictEqual([real.sizeC, real.sizeZ, real.sizeT], [1, 5, 7]);
		assert.strictEqual(await tiff.getImageCount(), 35);
		assert.strictEqual(omeCoordinatesToIfd(real, { c: 0, z: 4, t: 6 }), 34);

		const wasm = await import(path.join('..', 'media', 'wasm', 'tiff-wasm.js').replace(/\\/g, '/'));
		await wasm.default({ module_or_path: fs.readFileSync(path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm')) });
		const page34 = wasm.decode_tiff_page_fast(new Uint8Array(bytes), 34);
		assert.ok(page34.ome_xml.includes('<OME'), 'later-page WASM results must retain first-IFD OME-XML');
		assert.strictEqual(wasm.tiff_page_count(new Uint8Array(bytes)), 35);
		console.log('✅ Real 4D-series.ome.tif: C1 × Z5 × T7 maps to 35 IFDs');
	}

	const multiFileFixture = '/Users/florian/Projects/cursor/test_data/testfiles/exampletiffs/ometiff_testdata/tubhiswt-4D/tubhiswt_C0_TP0.ome.tif';
	if (fs.existsSync(multiFileFixture)) {
		const GeoTIFF = require('geotiff');
		const bytes = fs.readFileSync(multiFileFixture);
		const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		const tiff = await GeoTIFF.fromArrayBuffer(arrayBuffer);
		const firstImage = await tiff.getImage(0);
		const real = parseOmeXml(firstImage.fileDirectory.ImageDescription);
		assert.ok(real);
		assert.deepStrictEqual([real.planeSizeC, real.sizeZ, real.sizeT], [2, 10, 43]);
		assert.strictEqual(Object.keys(real.coordinateToPlane).length, 860);
		assert.strictEqual(new Set(Object.values(real.coordinateToPlane).map(plane => plane.fileName)).size, 86);
		assert.strictEqual(real.coordinateToPlane['1,9,42'].fileName, 'tubhiswt_C1_TP42.ome.tif');
		assert.strictEqual(real.coordinateToPlane['1,9,42'].ifd, 9);
		console.log('✅ Real tubhiswt-4D fileset: C2 × Z10 × T43 maps to 86 TIFF files');
	}

	const multipleRoot = '/Users/florian/Projects/cursor/test_data/testfiles/exampletiffs/ometiff_testdata/multiples';
	const multiImageFixture = path.join(multipleRoot, 'multi_image_node', 'TSeries-camp-005_Cycle00001_Ch1_000001.ome.tif');
	if (fs.existsSync(multiImageFixture)) {
		const GeoTIFF = require('geotiff');
		const bytes = fs.readFileSync(multiImageFixture);
		const tiff = await GeoTIFF.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
		const description = (await tiff.getImage(0)).fileDirectory.ImageDescription;
		const images = parseOmeXmlImages(description);
		assert.strictEqual(images.length, 3);
		assert.deepStrictEqual(images.map(image => image.imageName), ['Sequence:1', 'Sequence:2', 'Sequence:3']);
		assert.ok(images.every(image => Object.keys(image.coordinateToPlane).length === 8));
		assert.strictEqual(new Set(images.flatMap(image => Object.values(image.coordinateToPlane).map(plane => plane.fileName))).size, 24);
		assert.strictEqual(parseOmeXml(description).images.length, 3);
		const hostParsed = loadOmeMetadataFileModule().parseOmeDatasetXml(description);
		assert.strictEqual(hostParsed.series.length, 3);
		assert.ok(hostParsed.series.every(series => series.planes.length === 8));
		console.log('✅ Real multi-Image OME fileset: three series map all 24 TIFF files');
	}

	const masterBinaryFixture = path.join(multipleRoot, 'master', 'multifile-Z2.ome.tiff');
	const companionBinaryFixture = path.join(multipleRoot, 'companion', 'multifile-Z1.ome.tiff');
	if (fs.existsSync(masterBinaryFixture) && fs.existsSync(companionBinaryFixture)) {
		const GeoTIFF = require('geotiff');
		const readDescription = async file => {
			const bytes = fs.readFileSync(file);
			const tiff = await GeoTIFF.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
			return (await tiff.getImage(0)).fileDirectory.ImageDescription;
		};
		assert.deepStrictEqual(parseOmeBinaryOnly(await readDescription(masterBinaryFixture)), {
			metadataFile: 'multifile-Z1.ome.tiff',
			uuid: 'urn:uuid:d25bfea2-2708-4a4f-bcd9-8ab1ac478041',
		});
		assert.strictEqual(parseOmeBinaryOnly(await readDescription(companionBinaryFixture)).metadataFile, 'multifile.companion.ome');
		const companionImages = parseOmeXmlImages(fs.readFileSync(path.join(multipleRoot, 'companion', 'multifile.companion.ome'), 'utf8'));
		assert.strictEqual(companionImages.length, 1);
		assert.strictEqual(Object.keys(companionImages[0].coordinateToPlane).length, 5);
		const { parseOmeDatasetXml, tiffImageDescription } = loadOmeMetadataFileModule();
		const masterXml = tiffImageDescription(fs.readFileSync(path.join(multipleRoot, 'master', 'multifile-Z1.ome.tiff')));
		assert.strictEqual(parseOmeXmlImages(masterXml)[0].sizeZ, 5);
		assert.strictEqual(parseOmeDatasetXml(masterXml).series[0].planes.length, 5);
		console.log('✅ Real master-TIFF and companion-OME BinaryOnly references resolve metadata targets');
	}

	testFilesetIfdMapping(parseOmeXml, omeIfdToCoordinates);
	testMissingPlanes(parseOmeXml, omeCoordinatesToIfd, omeMissingPlaneMessage);

	// A damaged SizeT with a bare TiffData declared ten million planes, and
	// mapping each one never finished. Planes past the budget keep the
	// positional mapping.
	const started = Date.now();
	const damaged = parseOmeXml('<OME><Image ID="Image:0"><Pixels ID="P" DimensionOrder="XYZCT" Type="uint8" SizeX="4" SizeY="4" SizeC="1" SizeZ="1" SizeT="10000000"><TiffData/></Pixels></Image></OME>');
	assert.ok(Object.keys(damaged.coordinateToPlane).length <= 1 << 18);
	assert.strictEqual(omeCoordinatesToIfd(damaged, { c: 0, z: 0, t: 9999999 }), 9999999);
	assert.strictEqual(omeIfdToCoordinates(damaged, 5000000).t, 5000000);
	assert.ok(Date.now() - started < 5000);
	const { parseOmeDatasetXml: parseDataset } = loadOmeMetadataFileModule();
	const datasetStarted = Date.now();
	const dataset = parseDataset('<OME><Image ID="Image:0"><Pixels ID="P" DimensionOrder="XYZCT" Type="uint8" SizeX="4" SizeY="4" SizeC="1" SizeZ="1" SizeT="10000000"><TiffData/></Pixels></Image></OME>');
	assert.ok(dataset.series[0].planes.length <= 1 << 18);
	assert.ok(Date.now() - datasetStarted < 5000);
	console.log('✅ A damaged OME plane count does not stall the open');

	console.log('✅ OME metadata, namespace handling, entities, objective, channel colors, voxel sizes, and TiffData mappings');
}

main().catch(error => {
	console.error('❌ OME-TIFF test failed:');
	console.error(error);
	process.exit(1);
});

/**
 * OME-TIFF filesets: the local IFD map must contain only planes that live in
 * THIS file, and a file that declares no `<Channel>` elements must still map
 * its channels.
 *
 * Both were real bugs. External `TiffData` entries reference planes in sibling
 * files with IFD indices relative to those files; letting them into the local
 * map made the last one claim local IFD 0, so a 4D fileset reported its first
 * page as the wrong channel and timepoint and its Z slider moved nothing. And
 * `FirstC` was clamped against the channel-description count, which is -1 when
 * a file supplies none, collapsing every channel of a 3-channel image onto 0.
 */
function testFilesetIfdMapping(parseOmeXml, omeIfdToCoordinates) {
	const corpus = '/Users/florian/Projects/cursor/test_data/testfiles/scientific/openmicroscopy-ome-tiff';
	if (!fs.existsSync(corpus)) {
		console.log('⏭  OME-TIFF corpus not present, skipping fileset mapping checks');
		return;
	}
	const read = rel => {
		const raw = fs.readFileSync(path.join(corpus, rel)).toString('latin1');
		const start = raw.indexOf('<OME');
		return parseOmeXml(raw.slice(start, raw.indexOf('</OME>') + 6));
	};

	// Three channels, no <Channel> elements, three local IFDs.
	const plate = read('2003-FC/Iron-Plate.ome.tiff');
	assert.strictEqual(plate.planeSizeC, 3);
	assert.deepStrictEqual(
		[0, 1, 2].map(ifd => omeIfdToCoordinates(plate, ifd).c),
		[0, 1, 2],
		'each IFD must map to its own channel even with no channel descriptions');

	// A 4D fileset: only this file's ten Z planes are local, the other 850 are not.
	const fourD = read('2013-06/tubhiswt-4D/tubhiswt_C0_TP1.ome.tif');
	assert.strictEqual(Object.keys(fourD.ifdToCoordinate).length, 10,
		'only planes stored in this file may enter the local IFD map');
	assert.strictEqual(Object.keys(fourD.coordinateToPlane).length, 860,
		'every plane of the fileset must still be reachable for dataset navigation');
	assert.deepStrictEqual(
		[0, 1, 2].map(ifd => omeIfdToCoordinates(fourD, ifd).z),
		[0, 1, 2],
		'the local IFDs are consecutive Z slices');
	const first = omeIfdToCoordinates(fourD, 0);
	assert.strictEqual(first.c, 0, 'IFD 0 belongs to this file\'s channel, not a sibling\'s');

	console.log('✅ OME-TIFF fileset IFD mapping stays local and honours FirstC without channel elements');
}

/** A plane the open file does not hold has no page; it must not borrow another plane's. */
function testMissingPlanes(parseOmeXml, omeCoordinatesToIfd, omeMissingPlaneMessage) {
	const own = 'urn:uuid:1', other = 'urn:uuid:2';
	const document = (tiffData, root = '', order = 'XYCZT', size = 'SizeC="2" SizeZ="1" SizeT="3"') => parseOmeXml(`<OME ${root}><Image><Pixels DimensionOrder="${order}" Type="uint16" SizeX="8" SizeY="8" ${size}><Channel ID="0" Name="DAPI"/><Channel ID="1" Name="GFP"/>${tiffData}</Pixels></Image></OME>`);
	const plane = (c, t, ifd, uuid = '') => `<TiffData FirstC="${c}" FirstZ="0" FirstT="${t}" IFD="${ifd}" PlaneCount="1">${uuid}</TiffData>`;

	// An interrupted acquisition without c1 t1: position 3 is c0 t2.
	const interrupted = document([[0, 0], [1, 0], [0, 1], [0, 2], [1, 2]].map(([c, t], ifd) => plane(c, t, ifd)).join(''));
	assert.strictEqual(omeCoordinatesToIfd(interrupted, { c: 1, z: 0, t: 1 }), null);
	assert.strictEqual(omeCoordinatesToIfd(interrupted, { c: 1, z: 0, t: 2 }), 4);
	assert.strictEqual(omeMissingPlaneMessage(interrupted, 'T', { c: 1, z: 0, t: 1 }), 'T 2 is not in this file');

	// One file per channel, seen from the first file.
	const uuid = (value, name) => `<UUID FileName="${name}">${value}</UUID>`;
	const perChannel = document([0, 1].flatMap(c => [0, 1, 2].map(t =>
		plane(c, t, t, c ? uuid(other, 'b.ome.tif') : uuid(own, 'a.ome.tif')))).join(''), `UUID="${own}"`);
	for (let t = 0; t < 3; t++) {
		assert.strictEqual(omeCoordinatesToIfd(perChannel, { c: 0, z: 0, t }, 3), t);
		assert.strictEqual(omeCoordinatesToIfd(perChannel, { c: 1, z: 0, t }, 3), null);
	}
	assert.strictEqual(omeMissingPlaneMessage(perChannel, 'C', { c: 1, z: 0, t: 0 }), 'GFP is not in this file (it is in b.ome.tif)');

	// Writers that describe only the first plane keep the positional rule, as
	// far as the file has pages.
	const sloppy = document('<TiffData IFD="0"/>');
	assert.strictEqual(omeCoordinatesToIfd(sloppy, { c: 1, z: 0, t: 2 }, 6), 5);
	assert.strictEqual(omeCoordinatesToIfd(sloppy, { c: 1, z: 0, t: 2 }, 5), null);

	// Every plane order, with each complete or absent form of TiffData.
	const sizes = { C: 2, Z: 3, T: 4 };
	for (const axes of ['CZT', 'CTZ', 'ZCT', 'ZTC', 'TCZ', 'TZC']) {
		for (const tiffData of ['', '<TiffData/>', '<TiffData IFD="0" PlaneCount="24"/>', '<TiffData FirstC="0" FirstZ="0" FirstT="0" IFD="0" PlaneCount="24"/>']) {
			const complete = document(tiffData, '', `XY${axes}`, 'SizeC="2" SizeZ="3" SizeT="4"');
			for (let index = 0; index < 24; index++) {
				const at = {};
				let rest = index;
				for (const axis of axes) { at[axis.toLowerCase()] = rest % sizes[axis]; rest = Math.floor(rest / sizes[axis]); }
				assert.strictEqual(omeCoordinatesToIfd(complete, at, 24), index, `XY${axes} ${tiffData}`);
			}
		}
	}
	console.log('✅ A plane missing from an OME-TIFF has no page instead of another plane\'s');
}
