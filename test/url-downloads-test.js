/**
 * Where "Open Image from URL" stores a download, and which it deletes.
 *
 * Run with: node test/url-downloads-test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');

function load(entry, modules = {}) {
	const bundle = buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false, external: Object.keys(modules) });
	const loaded = { exports: {} };
	new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, name => modules[name]);
	return loaded.exports;
}
const { downloadPath, staleDownloads, DOWNLOADS_MAX_BYTES, DOWNLOADS_MAX_AGE_MS } = load('src/util/urlDownloads.ts');

/** As much of VS Code as the stored files need, on a real folder. */
class Uri {
	constructor(file) { this.fsPath = file; }
	toString() { return `file://${this.fsPath}`; }
	static parse(text) { return new Uri(text.slice('file://'.length)); }
	static joinPath(uri, ...parts) { return new Uri(path.join(uri.fsPath, ...parts)); }
}
class TabInputCustom { constructor(uri) { this.uri = uri; } }
const tabs = [];
let answer;
const questions = [];
const vscode = {
	Uri, TabInputCustom, TabInputText: class {}, FileType: { File: 1, Directory: 2 },
	workspace: { fs: {
		createDirectory: async uri => { await fs.mkdir(uri.fsPath, { recursive: true }); },
		writeFile: (uri, bytes) => fs.writeFile(uri.fsPath, bytes),
		readDirectory: async uri => (await fs.readdir(uri.fsPath, { withFileTypes: true })).map(entry => [entry.name, entry.isDirectory() ? 2 : 1]),
		stat: async uri => { const { size, mtimeMs } = await fs.stat(uri.fsPath); return { size, mtime: mtimeMs }; },
		delete: async uri => { await ((await fs.stat(uri.fsPath)).isDirectory() ? fs.rmdir(uri.fsPath) : fs.unlink(uri.fsPath)); },
	} },
	window: {
		tabGroups: { all: [{ tabs }] },
		showInformationMessage: async text => { questions.push(text); },
		showWarningMessage: async (text, { detail }) => { questions.push(`${text} ${detail}`); return answer; },
	},
};

(async () => {
	const place = async (url, name) => (await downloadPath(url, name)).join('/');
	const first = await place('https://example.org/scene1/B04.jp2', 'B04.jp2');
	assert.match(first, /^[0-9a-f]{12}\/B04\.jp2$/);
	assert.notEqual(await place('https://example.org/scene2/B04.jp2', 'B04.jp2'), first);
	assert.equal(await place('https://example.org/scene1/B04.jp2', 'B04.jp2'), first, 'the same address reuses its file');

	// The name comes from the server and must not lead out of the folder.
	const file = async name => (await downloadPath('https://example.org', name))[1];
	assert.equal(await file('../../settings.json'), '_.._settings.json');
	assert.equal(await file('..\\..\\a.png'), '_.._a.png');
	assert.equal(await file('..'), 'image');
	assert.equal(await file('a:b?.png'), 'a_b_.png');
	const long = await file(`${'x'.repeat(300)}.jp2`);
	assert.ok(long.length === 120 && long.endsWith('.jp2'));

	const now = 1e12;
	const day = 24 * 60 * 60 * 1000;
	const download = (id, days, size) => ({ id, size, mtime: now - days * day });
	const stale = (downloads, open = []) => staleDownloads(downloads, now, new Set(open)).map(({ id }) => id);
	assert.equal(DOWNLOADS_MAX_AGE_MS, 30 * day);
	assert.deepEqual(stale([]), []);
	assert.deepEqual(stale([download('new', 1, 10), download('old', 31, 10), download('older', 40, 10)]), ['older', 'old']);
	// Too much altogether: the oldest go until the rest fits.
	const half = DOWNLOADS_MAX_BYTES / 2;
	assert.deepEqual(stale([download('a', 3, half), download('b', 2, half), download('c', 1, half)]), ['a']);
	// A file that a tab shows stays, and an older one that is not shown goes.
	assert.deepEqual(stale([download('a', 3, half), download('b', 2, half), download('c', 1, half)], ['a']), ['b']);
	assert.deepEqual(stale([download('only', 0, DOWNLOADS_MAX_BYTES * 2)], ['only']), []);

	const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'url-downloads-'));
	try {
		const { storeDownload, pruneDownloads, clearDownloads } = load('src/imagePreview/urlDownloads.ts', { vscode });
		const context = { globalStorageUri: new Uri(storage) };
		const folder = path.join(storage, 'downloads');
		const store = (scene, text) => storeDownload(context, `https://example.org/${scene}/B04.jp2`, 'B04.jp2', Buffer.from(text));
		await pruneDownloads(context);
		const one = await store('scene1', 'one');
		const two = await store('scene2', 'two');
		assert.equal(await fs.readFile(one.fsPath, 'utf8'), 'one', 'a file of the same name keeps its own copy');
		// An older version stored files without a folder of their own.
		await fs.writeFile(path.join(folder, 'legacy.png'), 'x');
		const longAgo = new Date(Date.now() - 31 * day);
		for (const old of [one.fsPath, path.join(folder, 'legacy.png')]) { await fs.utimes(old, longAgo, longAgo); }
		await pruneDownloads(context);
		assert.deepEqual(await fs.readdir(folder), [path.basename(path.dirname(two.fsPath))], 'old files go, with their folders');

		await store('scene1', 'one');
		tabs.push({ input: new TabInputCustom(two) });
		await clearDownloads(context);
		assert.match(questions.at(-1), /^Delete 1 downloaded image \(0\.0 MB\)\? .* 1 still open in a tab is kept\.$/);
		assert.equal((await fs.readdir(folder)).length, 2, 'nothing goes without a yes');
		answer = 'Delete';
		await clearDownloads(context);
		assert.deepEqual(await fs.readdir(folder), [path.basename(path.dirname(two.fsPath))]);
		await clearDownloads(context);
		assert.match(questions.at(-1), /no downloaded images to delete/);
	} finally {
		await fs.rm(storage, { recursive: true });
	}
	console.log('✅ Downloads from URLs have their own folders and are pruned by age and size');
})();
