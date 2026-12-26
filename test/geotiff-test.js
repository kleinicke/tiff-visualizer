/**
 * GeoTIFF georeferencing, end to end: Rust unpacks the key directory and the
 * model transform, and `media/modules/geo-reference.ts` turns that into the
 * string under the cursor.
 *
 * The Rust unit tests in `formats/tiff/geokeys.rs` cover the parsing rules
 * against synthesized directories. This covers the other half — real files
 * through the real WebAssembly module, and the pixel-to-coordinate arithmetic
 * the parser does not do — because the two halves fail differently: a correct
 * parser still shows the wrong place if the half-pixel convention or the
 * northing sign is applied wrongly here.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const samplesDir = path.join(__dirname, '..', 'test-samples');

async function main() {
	const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
	const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm');
	const geoJsPath = path.join(__dirname, '..', 'out', 'media', 'modules', 'geo-reference.js');
	if (!fs.existsSync(wasmBin) || !fs.existsSync(geoJsPath)) {
		console.log('⚠️  build outputs not found — run `npm run compile` first. Skipping.');
		return;
	}
	if (!fs.existsSync(path.join(samplesDir, 'geotiff_utm31n.tif'))) {
		console.log('⚠️  GeoTIFF fixtures not found — run scripts/make-geotiff-testdata.py. Skipping.');
		return;
	}

	const wasm = await import(wasmJs.replace(/\\/g, '/'));
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });
	const { parseGeoReference, formatMapPosition, mapCoordinate } =
		await import(geoJsPath.replace(/\\/g, '/'));

	console.log('🧪 Running GeoTIFF tests...\n');
	let count = 0;

	const geoOf = (file) => {
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
		return parseGeoReference(wasm.decode_tiff_fast(bytes).geo_json);
	};

	// --- A projected raster: CRS naming and the northing sign ----------------
	{
		const geo = geoOf('geotiff_utm31n.tif');
		assert.ok(geo, 'the UTM fixture is georeferenced');
		assert.strictEqual(geo.crs, 'EPSG:32631 (WGS 84 / UTM zone 31N)');
		assert.strictEqual(geo.isGeographic, false);
		assert.strictEqual(geo.unit, 'metre');

		// PixelIsArea: the tiepoint is the raster's top-left CORNER, so the
		// centre of pixel (0,0) is half a pixel — 5 m — into the raster.
		const first = mapCoordinate(geo, 0, 0);
		assert.strictEqual(first.x, 300005, 'easting is the corner plus half a pixel');
		assert.strictEqual(first.y, 5699995, 'northing is the corner MINUS half a pixel');

		// The sign trap: rows run down the image, northing runs up the map.
		const lower = mapCoordinate(geo, 0, 10);
		assert.ok(lower.y < first.y, 'moving DOWN the raster must DECREASE northing');
		assert.strictEqual(lower.y, 5699895);

		assert.strictEqual(formatMapPosition(geo, 0, 0), 'E 300005.00 m, N 5699995.00 m');
		console.log('✅ EPSG:32631 names its UTM zone, and northing decreases down the raster');
		count++;
	}

	// --- A geographic raster reads as lon/lat --------------------------------
	{
		const geo = geoOf('geotiff_wgs84.tif');
		assert.strictEqual(geo.crs, 'EPSG:4326 (WGS 84)');
		assert.strictEqual(geo.isGeographic, true);
		assert.strictEqual(formatMapPosition(geo, 0, 0), '49.995000°N 10.005000°E');
		console.log('✅ a geographic CRS reads as degrees with hemispheres');
		count++;
	}

	// --- ModelTransformation carries rotation --------------------------------
	{
		const geo = geoOf('geotiff_rotated.tif');
		assert.ok(geo.transform, 'the rotated fixture georeferences through 34264');
		// A rotated raster's row direction has an EAST component, which an
		// axis-aligned reading of scale+tiepoint would lose entirely.
		const origin = mapCoordinate(geo, 0, 0);
		const oneRowDown = mapCoordinate(geo, 0, 1);
		assert.ok(Math.abs(oneRowDown.x - origin.x) > 1,
			'moving down a rotated raster must also move east/west');
		console.log('✅ a rotated raster is placed through ModelTransformation');
		count++;
	}

	// --- PixelIsPoint gets no half-pixel shift -------------------------------
	{
		const geo = geoOf('geotiff_pixelispoint.tif');
		assert.strictEqual(geo.pixelIsPoint, true);
		const first = mapCoordinate(geo, 0, 0);
		// PixelIsPoint means the tiepoint already refers to the pixel's centre.
		// Shifting it again would move every sample by half a pixel — the
		// classic silent DEM-versus-imagery error.
		assert.strictEqual(first.x, -20, 'PixelIsPoint takes the tiepoint as-is');
		assert.strictEqual(first.y, 65);
		assert.strictEqual(formatMapPosition(geo, 0, 0), '65.000000°N 20.000000°W');
		console.log('✅ PixelIsPoint is sampled at the tiepoint, not half a pixel off');
		count++;
	}

	// --- A pyramid level describes the full image ----------------------------
	//
	// cog_utm_scaled.tif is GDAL's own COG output: the placement, the scales and
	// the band names are only on the first page, and large files open at a level.
	{
		const { parseGdalMetadata } = await import(path.join(__dirname, '..', 'out', 'media', 'modules', 'gdal-metadata.js').replace(/\\/g, '/'));
		const { parseAllTagsJson } = await import(path.join(__dirname, '..', 'out', 'media', 'modules', 'tiff-tag-utils.js').replace(/\\/g, '/'));
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, 'cog_utm_scaled.tif')));
		const describe = (decoded) => {
			const tags = parseAllTagsJson(decoded.all_tags_json);
			return { geo: parseGeoReference(decoded.geo_json), gdal: parseGdalMetadata(tags), tags };
		};
		const full = describe(wasm.decode_tiff_fast(bytes));
		assert.deepStrictEqual(full.geo.transform, [10, 0, 500000, 0, -10, 5000000]);
		assert.strictEqual(full.geo.crs, 'EPSG:32633 (WGS 84 / UTM zone 33N)');
		assert.deepStrictEqual(full.gdal.bands.map(band => [band.scale, band.offset, band.unit, band.description]),
			[[0.0001, -0.1, 'reflectance', 'B04'], [0.0001, 0, 'reflectance', 'B08']]);
		for (const [route, decoded] of [['decode', wasm.decode_tiff_page_fast(bytes, 1)], ['strip pool', wasm.tiff_strip_metadata_page(bytes, 1)]]) {
			const level = describe(decoded);
			assert.deepStrictEqual(level.geo, full.geo, `${route}: positions are the full image's`);
			assert.deepStrictEqual(level.gdal, full.gdal, `${route}: band scales, units and names`);
			const value = tag => level.tags.filter(entry => entry.tag === tag).map(entry => entry.value);
			assert.deepStrictEqual(value(256), ['64'], `${route}: the layout stays the level's own`);
			for (const tag of [33550, 42112, 42113]) { assert.strictEqual(value(tag).length, 1, `${route}: tag ${tag} once`); }
			assert.ok(level.tags.some(entry => entry.group === 'GeoKeys'));
		}
		console.log('✅ a pyramid level keeps the placement and band metadata of the full image');
		count++;
	}

	// --- A plain TIFF carries none of this -----------------------------------
	{
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, 'shapes_lzw_tiled.tif')));
		const raw = wasm.decode_tiff_fast(bytes).geo_json;
		assert.strictEqual(raw, '', 'a non-geo TIFF reports no georeferencing');
		assert.strictEqual(parseGeoReference(raw), null);
		assert.strictEqual(formatMapPosition(null, 0, 0), '',
			'no georeferencing produces no readout rather than a wrong one');
		console.log('✅ an ordinary TIFF reports no georeferencing');
		count++;
	}

	console.log(`\n🎉 All ${count} GeoTIFF checks passed.`);
}

main().catch(error => {
	console.error('❌ GeoTIFF test failed:');
	console.error(error);
	process.exit(1);
});
