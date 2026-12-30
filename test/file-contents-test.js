/**
 * What a file holds besides its picture: the list's rows, documents as trees,
 * curves, the columns that say where a table's rows are, and linked names.
 *
 * Run with: node test/file-contents-test.js
 */
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

function load(entry) {
	const bundle = buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false });
	const loaded = { exports: {} };
	new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, require);
	return loaded.exports;
}
const contents = 'media/modules/contents';
const { documentKind, opensAsDocument } = load(`${contents}/document-kind.ts`);
const { documentRows, indentedDocument } = load(`${contents}/document-tree.ts`);
const { contentsRows, isWorthListing } = load(`${contents}/contents-rows.ts`);
const { curveOf, rowNear, traceCurve } = load(`${contents}/curve-plot.ts`);
const { findPlace, TableMarks } = load(`${contents}/table-marks.ts`);
const { clearance, freePoint } = load(`${contents}/free-point.ts`);
const { TableSource } = load(`${contents}/table-source.ts`);
const { linkedFileCandidates, isRooted, readLinkedPaths } = load('shared/linked-files.ts');

// --- documents ---
assert.equal(documentKind('<?xml version="1.0"?><OME/>\0'), 'xml');
assert.equal(documentKind(' {"a": 1}\n'), 'json');
assert.equal(documentKind('[1, 2]'), 'json');
for (const text of ['', 'a < b > c', '{unfinished', '<5 mm', 'plain']) { assert.equal(documentKind(text), null, text); }
const long = JSON.stringify({ text: 'x'.repeat(100) });
assert.equal(opensAsDocument(long), true);
assert.equal(opensAsDocument('[1, 2, 3]'), false, 'a short value is read where it is');
assert.equal(opensAsDocument(`${long.slice(0, 90)}…`), false);
assert.equal(opensAsDocument(`${long.slice(0, 90)}…`, true), true, 'only the start of a cut value is known');

const json = '{"id":12345678901234567890,"scan":{"range":[0.10,2.5],"steps":[{"n":1},{"n":2}]},"none":null,"empty":{}}';
assert.deepEqual(documentRows(json, 'json').map(({ name, value, depth, kind }) => [depth, name, value, kind]), [
	[0, 'id', '12345678901234567890', 'element'],
	[0, 'scan', '2 fields', 'sequence'],
	[1, 'range', '[0.1, 2.5]', 'element'],
	[1, 'steps', '2 items', 'sequence'],
	[2, '0', '1 field', 'sequence'],
	[3, 'n', '1', 'element'],
	[2, '1', '1 field', 'sequence'],
	[3, 'n', '2', 'element'],
	[0, 'none', 'null', 'element'],
	[0, 'empty', '0 fields', 'sequence'],
]);
const indented = indentedDocument(json, 'json');
assert.ok(indented.includes('"id": 12345678901234567890') && indented.includes('0.10'), 'numbers stay as they are written');
assert.deepEqual(JSON.parse(indented), JSON.parse(json));
assert.equal(indentedDocument('{"text": "a,b:{c}\\"["}', 'json'), '{\n  "text": "a,b:{c}\\"["\n}');
assert.equal(indentedDocument('{broken}', 'json'), '{broken}');
assert.equal(documentRows('{broken}', 'json'), null);

// --- the list ---
const list = { truncated: false, entries: [
	{ id: '/', name: 'File', kind: 'group', depth: 0, attributes: [['title', 'Scan']] },
	{ id: '/image', name: 'image', kind: 'image', depth: 0, info: '4 × 3 uint8', table: true, select: { variableName: 'image' }, attributes: [['unit', 'K']] },
	{ id: '/group', name: 'group', kind: 'group', depth: 0 },
	{ id: '/group/log', name: 'log', kind: 'text', depth: 1, value: 'first line', info: '20 characters' },
	{ id: '/group/far', name: 'far', kind: 'link', depth: 1, target: { file: 'other.h5', place: '/data' } },
	{ id: '/group/x', name: 'x', kind: 'other', depth: 1, note: 'cannot be shown' },
] };
const ran = [];
const built = contentsRows(list, new Map([['other.h5', false]]), (entry, action) => ran.push([entry.id, action]));
assert.equal(built.rows.length, built.entries.length);
assert.deepEqual(built.rows.map(({ depth, name, value }) => [depth, name, value]), [
	[0, 'File', ''], [1, 'Attributes', '1'], [2, 'title', 'Scan'],
	[0, 'image', '4 × 3 uint8'], [1, 'Values as a table', ''], [1, 'unit', 'K'],
	[0, 'group', ''], [1, 'log', '20 characters'], [1, 'far', 'other.h5, /data (not found)'], [1, 'x', 'cannot be shown'],
]);
for (const row of built.rows) { row.open?.run(); }
assert.deepEqual(ran, [['/image', 'show'], ['/image', 'table'], ['/group/log', 'text'], ['/group/far', 'link']]);
assert.equal(isWorthListing({ entries: [list.entries[1]] }), false, 'one image is what is on screen');
assert.equal(isWorthListing({ entries: [list.entries[3]] }), true);
assert.equal(isWorthListing({ entries: [] }), false);

// --- curves ---
const values = Float64Array.from({ length: 100_000 }, (_unused, row) => Math.sin(row / 5000));
values[70_001] = 50;
const drawn = [];
const context = { moveTo: (x, y) => drawn.push([x, y]), lineTo: (x, y) => drawn.push([x, y]) };
const curve = curveOf(values, null);
traceCurve(context, curve, 300, 100);
assert.ok(drawn.length <= 301 * 4, `${drawn.length} points for 300 pixels`);
assert.ok(drawn.some(([x, y]) => y < 0.001 && Math.floor(x) === Math.floor(70_001 / 99_999 * 300)), 'a single high row is not lost');
assert.equal(rowNear(curve, 0.5), 50_000);
const wavelengths = Float64Array.from([400, 500, 700]);
assert.equal(rowNear(curveOf(Float64Array.from([1, 2, 3]), wavelengths), 0.4), 1);
assert.equal(rowNear(curveOf(Float64Array.from([1, 2, 3]), Float64Array.from([700, 400, 500])), 0), 1, 'unordered positions');
assert.equal(curveOf(Float64Array.from([NaN, Infinity]), null), null);
drawn.length = 0;
traceCurve({ moveTo: () => drawn.push('gap'), lineTo: () => undefined }, curveOf(Float64Array.from([1, NaN, 2, 3]), null), 100, 100);
assert.equal(drawn.length, 2, 'a missing value leaves a gap');

// --- where a table's rows are ---
const columns = names => names.map(name => ({ name, unit: '', type: 'float64', description: '', numeric: name !== 'NAME', values: name === 'LIST' ? 4 : 1 }));
assert.deepEqual(findPlace(columns(['RA', 'DEC', 'X_IMAGE', 'Y_IMAGE']), true), { x: 2, y: 3, unit: 'from-1' }, 'pixels before the sky');
assert.deepEqual(findPlace(columns(['NAME', 'RAJ2000', 'DEJ2000']), true), { x: 1, y: 2, unit: 'sky' });
assert.deepEqual(findPlace(columns(['xcentroid', 'ycentroid']), true), { x: 0, y: 1, unit: 'from-0' });
assert.deepEqual(findPlace(columns(['x', 'y']), true), { x: 0, y: 1, unit: 'from-1' });
assert.deepEqual(findPlace(columns(['x', 'y']), false), { x: 0, y: 1, unit: 'from-0' });
assert.equal(findPlace(columns(['RA', 'DEC']), false), null, 'only FITS says where the sky is');
assert.equal(findPlace(columns(['NAME', 'LIST']), true), null);

const picked = [];
const marks = new TableMarks(Float64Array.from([10, 10, 20, 10, NaN, NaN, -5, 3]), row => picked.push(row));
assert.equal(marks.countIn(30, 30), 2);
assert.equal(marks.at(2), null);
assert.equal(marks.onClick({ x: 18, y: 10 }, null, 4), true);
assert.equal(marks.onClick({ x: 15, y: 25 }, null, 4), false, 'nothing within ten pixels on screen');
assert.deepEqual([picked, marks.selected], [[1], 1]);

const window = { left: 20, top: 316, right: 740, bottom: 756 }, panel = { left: 780, top: 70, right: 1260, bottom: 760 };
const view = { left: 0, top: 60, right: 1280, bottom: 770 };
assert.equal(clearance({ x: 400, y: 500 }, view, [window, panel]), 0, 'under the window');
assert.equal(clearance({ x: 400, y: 70 }, view, [window, panel]), 10);
const free = freePoint({ x: 1000, y: 200 }, view, [window, panel]);
assert.ok(clearance(free, view, [window, panel]) >= 60 && free.x > 650, `a small step out from under the panel: ${JSON.stringify(free)}`);
const tight = freePoint({ x: 0, y: 0 }, view, [{ left: 0, top: 0, right: 1280, bottom: 700 }]);
assert.ok(tight.y > 700, `the most room there is: ${JSON.stringify(tight)}`);

// --- names of linked files ---
assert.deepEqual(linkedFileCandidates('data\\raw\\scan.h5'), ['data/raw/scan.h5', 'scan.h5']);
assert.deepEqual(linkedFileCandidates('scan.h5'), ['scan.h5']);
assert.deepEqual(linkedFileCandidates('C:\\data\\scan.h5'), ['C:/data/scan.h5', 'scan.h5']);
assert.ok(isRooted('C:/data/scan.h5') && isRooted('/data/scan.h5') && !isRooted('data/scan.h5'));
for (const refused of ['\\\\server\\share\\x.h5', '//server/x.h5', '\\/server/x.h5', 'https://example.org/x.h5', 'file:///etc/passwd', 'vscode-remote://x/y', '', '..', 'folder/', 'a\0b']) {
	assert.deepEqual(linkedFileCandidates(refused), [], refused);
}
assert.deepEqual(readLinkedPaths(['a', 1, null, 'b']), ['a', 'b']);
assert.deepEqual(readLinkedPaths('a'), []);

// --- rows are read by the page, and only those last asked for ---
(async () => {
	const asked = [];
	const reader = {
		rows: async (_id, first, count) => {
			asked.push(first);
			// Long rows come in parts.
			const rows = Array.from({ length: Math.min(count, 150, 1000 - first) }, (_unused, at) => [String(first + at)]);
			return { columns: columns(['ID']), total: 1000, first, rows };
		},
		column: async () => Float64Array.of(1),
	};
	const settled = () => new Promise(resolve => setTimeout(resolve, 5));
	const table = new TableSource({ id: 't', name: 't', kind: 'table', depth: 0 }, reader, () => undefined);
	table.open();
	await settled();
	assert.deepEqual([table.total, table.row(199), table.row(200)], [1000, ['199'], null]);
	table.want(210, 230); table.want(410, 430); table.want(810, 830);
	await settled();
	assert.equal(table.row(405), null, 'scrolled past');
	assert.deepEqual([table.row(999), asked], [['999'], [0, 150, 200, 350, 800, 950]]);
	assert.equal(table.column(0), table.column(0));
	reader.rows = async () => { throw new Error('gone'); };
	table.want(600, 610);
	await settled();
	assert.equal(table.error, 'gone');
	console.log('File contents: lists, documents, curves, marks, linked names and paged rows verified.');
})();
