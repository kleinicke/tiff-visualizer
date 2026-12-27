#!/usr/bin/env node
/**
 * Decode the corpus of `make.py` with the viewer's own workers and compare
 * every sample with what the Python reference readers returned.
 *
 *   npm run compile:quick
 *   python scripts/differential/make.py /tmp/corpus
 *   node scripts/differential/compare.mjs /tmp/corpus [--only TEXT] [--table FILE] [--json FILE]
 *
 * `known-differences.json` holds the accepted differences with their reasons.
 * Anything else that differs or is refused fails the run. An entry that is
 * equal by now is only reported, so a decoder fix is not blocked by this list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DecodeWorker, stripPoolRasters } from './viewer-decoders.mjs';
import { compareSamples } from './samples.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = name => { const at = args.indexOf(name); return at < 0 ? undefined : args.splice(at, 2)[1]; };
const only = option('--only'), table = option('--table'), json = option('--json');
const corpus = args[0];
if (!corpus) { console.error('usage: compare.mjs CORPUS [--only TEXT] [--table FILE] [--json FILE]'); process.exit(2); }

const manifests = fs.readdirSync(corpus).filter(name => /^manifest-.*\.json$/.test(name)).sort();
if (!manifests.length) { console.error(`${corpus} holds no manifest; run make.py first`); process.exit(2); }
const entries = manifests.flatMap(name => JSON.parse(fs.readFileSync(path.join(corpus, name), 'utf8')).entries)
	.filter(entry => !only || entry.id.includes(only));
const known = JSON.parse(fs.readFileSync(path.join(here, 'known-differences.json'), 'utf8'));
// `*` stands for any text, `?` for one character.
const patterns = Object.entries(known).map(([pattern, reason]) => ({ pattern, reason, equal: 0, used: 0,
	test: new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.') + '$') }));

const worker = new DecodeWorker();
const results = [];
for (const entry of entries) {
	const file = path.join(corpus, entry.file);
	const bytes = entry.decoder === 'zarr' ? null : fs.readFileSync(file);
	const expected = { ...entry, bytes: fs.readFileSync(path.join(corpus, entry.samples)) };
	const check = async (id, decode) => {
		let status, detail = '';
		try {
			const decoded = await decode();
			if (!decoded) { return; }
			({ status, detail } = compareSamples(decoded, expected));
		} catch (error) {
			status = 'refused';
			detail = String(error?.message ?? error).slice(0, 200);
		}
		const match = patterns.find(p => p.test.test(id));
		if (match) { match[status === 'equal' || status === 'rounded' ? 'equal' : 'used']++; }
		results.push({ id, format: id.split('/')[0], status, detail, known: status !== 'equal' && status !== 'rounded' ? match?.reason : undefined });
	};
	await check(entry.id, () => bytes ? worker.decode(entry.decoder, bytes, entry.options) : worker.zarr(file, entry.options));
	if (entry.decoder === 'tiff' && !entry.options) { await check(entry.id + ' [strip pool]', () => stripPoolRasters(bytes)); }
}
await worker.stop();

const columns = ['equal', 'rounded', 'different', 'refused'];
const rows = [...new Set(results.map(r => r.format))].map(format => {
	const mine = results.filter(r => r.format === format);
	return [format, ...columns.map(status => mine.filter(r => r.status === status).length), mine.filter(r => r.known).length];
});
rows.push(['all', ...rows[0]?.slice(1).map((_, i) => rows.reduce((sum, row) => sum + row[i + 1], 0)) ?? []]);
const failures = results.filter(r => (r.status === 'different' || r.status === 'refused') && !r.known);
// Listed, found in the corpus, and equal in every variant.
const solved = patterns.filter(p => p.equal && !p.used);
/** One line per kind of difference: hundreds of variants usually share one cause. */
function grouped(list) {
	const groups = new Map();
	for (const r of list) {
		const key = `${r.format} ${r.status} ${r.detail.replace(/[-+]?[\d.]+(e[-+]?\d+)?/g, '#')}`;
		groups.set(key, [...groups.get(key) ?? [], r]);
	}
	return [...groups.values()].map(([first, ...rest]) => `- \`${first.id}\` ${first.status}: ${first.detail}`
		+ (rest.length ? ` (and ${rest.length} like it: ${rest.slice(0, 4).map(r => r.id.split('/')[1]).join(', ')}${rest.length > 4 ? ', ...' : ''})` : ''));
}
const text = [
	'| Format | Equal | Equal as float32 | Different | Refused | Known |', '| --- | ---: | ---: | ---: | ---: | ---: |',
	...rows.map(row => `| ${row.join(' | ')} |`), '',
	failures.length ? `**${failures.length} new differences**` : 'No new differences.',
	...grouped(failures),
	...(solved.length ? ['', 'Solved, so these entries of known-differences.json can go:', ...solved.map(p => `- \`${p.pattern}\``)] : []),
].join('\n');
console.log(text);
if (table) { fs.writeFileSync(table, text + '\n'); }
if (json) { fs.writeFileSync(json, JSON.stringify(results, null, 1)); }
process.exitCode = failures.length ? 1 : 0;
