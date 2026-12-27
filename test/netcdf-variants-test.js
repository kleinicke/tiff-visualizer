/**
 * NetCDF and HDF5 files as real products write them, against the values
 * `scripts/make-hdf5-testdata.py` puts in: every compression, cell bounds
 * before the data, axes of equal length without netCDF-C's hidden attribute,
 * unpadded records, and files still being written.
 *
 * Run with: node test/netcdf-variants-test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sample = name => new Uint8Array(fs.readFileSync(path.join(root, 'test-samples', 'scientific', name)));

async function load(name) {
	const wasm = await import(path.join(root, 'media', 'wasm', `${name}.js`));
	await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', `${name}.wasm`)) });
	return (file, options = {}) => {
		const result = wasm.decode_netcdf_fast(sample(file), JSON.stringify(options));
		return { width: result.width, height: result.height, type: result.source_numeric_type,
			metadata: JSON.parse(result.metadata_json), data: Array.from(result.take_data_as_f32()) };
	};
}

function checkFilters(decode) {
	const value = (y, x) => (y >= 8 && y < 16 ? 7 : (37 * y + 11 * x) % 500);
	const field = Array.from({ length: 480 }, (_, i) => value(Math.floor(i / 24), i % 24));
	const first = decode('synthetic-filters.h5');
	const names = first.metadata.variables.map(variable => variable.name);
	assert.ok(names.length > 40, `${names.length} datasets`);
	assert.deepEqual(names, [...names].sort(new Intl.Collator('en', { numeric: true }).compare), 'datasets are listed by name');
	for (const name of names) {
		if (name.startsWith('bzip2')) {
			assert.throws(() => decode('synthetic-filters.h5', { variableName: name }), /bzip2, which is not supported yet/);
			continue;
		}
		const { data, width, height } = decode('synthetic-filters.h5', { variableName: name });
		assert.deepEqual([width, height], [24, 20], name);
		assert.deepEqual(data, name === 'half' ? field.map(v => v / 4) : name === 'flags' ? field.map(v => v % 2) : field, name);
	}
	return names.length;
}

function checkClimate(decode, file) {
	const ta = decode(file, { indices: { time: 2, plev: 1 } });
	assert.equal(ta.metadata.variable, 'ta', 'opens the field that varies over time, not the cell bounds');
	assert.deepEqual(ta.metadata.dimensions.map(({ name, size }) => [name, size]), [['time', 4], ['plev', 4], ['lat', 6], ['lon', 8]]);
	assert.deepEqual(ta.data, Array.from({ length: 48 }, (_, i) => 2100 + 10 * Math.floor(i / 8) + i % 8));
	const labels = indices => decode(file, { indices }).metadata.selectors.map(selector => selector.valueLabel);
	assert.deepEqual(labels({ time: 0, plev: 0 }), ['2000-01-16 12:00', '1000 hPa']);
	assert.deepEqual(labels({ time: 1, plev: 3 }), ['2000-02-15 00:00', '0.1 hPa']);
	const variables = ta.metadata.variables.map(variable => variable.name);
	assert.deepEqual([...variables].sort(), ['orog', 'ta', 'time_bnds']);
	assert.equal(variables.at(-1), 'time_bnds', 'supporting variables come last');
	const orog = decode(file, { variableName: 'orog' });
	assert.deepEqual(orog.metadata.dimensions.map(dimension => dimension.name), ['lat', 'lon']);
	assert.deepEqual(orog.data, Array.from({ length: 48 }, (_, i) => i));
	const attributes = Object.fromEntries(ta.metadata.attributes.map(({ group, entries }) => [group, Object.fromEntries(entries)]));
	assert.equal(attributes['Global attributes'].title, 'Größe in µm');
	assert.equal(attributes['Variable attributes'].long_name, 'Air temperature');
}

async function main() {
	const [core, codec] = [await load('tiff-wasm'), await load('codec-wasm')];
	const count = checkFilters(codec);
	checkClimate(codec, 'synthetic-climate-nc4.nc');
	checkClimate(core, 'synthetic-climate.nc');

	const records = core('synthetic-odd-records.nc');
	assert.deepEqual([records.width, records.height, records.type], [3, 5, 'int8'], 'the record count follows from the file size');
	assert.deepEqual(records.data, Array.from({ length: 15 }, (_, i) => i - 7), 'a single record variable is stored without padding');
	console.log(`✅ NetCDF variants: ${count} HDF5 datasets, climate files and unpadded records`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
