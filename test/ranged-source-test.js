#!/usr/bin/env node
/** What `RangedFile` reads, keeps and refuses, with a scripted decoder. */
const assert = require('assert');
const { buildSync } = require('esbuild');

const bundle = buildSync({ entryPoints: ['media/modules/ranged-source.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
const loaded = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, require);
const { RangedFile, RangeUnavailable, DecoderVerdict } = loaded.exports;

const SIZE = 64 * 1024 * 1024;
let requests = [];
globalThis.fetch = async (_src, { headers }) => {
	const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
	requests.push([from, to - from + 1]);
	return new Response(new Uint8Array(to - from + 1), { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${SIZE}` } });
};
/** Needs `ranges`, then answers `verdict` or succeeds. */
const decoder = (ranges, verdict) => ({
	async decode(_format, _blob, { rangedOffsets, rangedLengths }) {
		const missing = ranges.find(([offset, length]) => !rangedOffsets.some((o, i) => o <= offset && offset + length <= o + rangedLengths[i]));
		if (missing) { return { ok: false, error: `[need-range:${missing[0]}:${missing[1]}]` }; }
		return verdict ? { ok: false, error: verdict } : { ok: true, result: 'plane' };
	},
});

async function main() {
	const file = await RangedFile.open('blob:test');
	requests = [];

	// Channels interleaved in one frame: the second one reads nothing.
	const frame = [1000, 20 * 1024 * 1024];
	assert.equal(await file.decode(decoder([[0, 100], frame]), 'nd2', {}), 'plane');
	assert.deepEqual(requests, [[0, 100], frame]);
	assert.equal(await file.decode(decoder([[0, 100], frame]), 'nd2', {}), 'plane');
	assert.equal(requests.length, 2, 'the last frame is kept');

	// A refusal is final and costs no further read.
	await assert.rejects(file.decode(decoder([[0, 100]], 'lossy compression is not supported'), 'nd2', {}),
		error => error instanceof DecoderVerdict && /lossy/.test(error.message));
	assert.equal(requests.length, 2);

	// A decoder that needs everything is better served by the whole-file path.
	await assert.rejects(file.decode(decoder([[0, SIZE]]), 'nd2', {}), RangeUnavailable);
	assert.equal(requests.length, 2);
	console.log('✅ Ranged reads: last frame kept, refusals final, whole-file requests handed over');
}
main().catch(error => { console.error(error); process.exit(1); });
