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
let beforeAnswer;
const questions = [];
const vscode = {
	Uri, TabInputCustom, TabInputText: class {}, FileType: { File: 1, Directory: 2 },
	workspace: { fs: {
		createDirectory: async uri => { await fs.mkdir(uri.fsPath, { recursive: true }); },
		writeFile: (uri, bytes) => fs.writeFile(uri.fsPath, bytes),
		readDirectory: async uri => (await fs.readdir(uri.fsPath, { withFileTypes: true })).map(entry => [entry.name, entry.isDirectory() ? 2 : 1]),
		stat: async uri => { const { size, mtimeMs } = await fs.stat(uri.fsPath); return { type: 1, size, mtime: mtimeMs }; },
		delete: async uri => { await ((await fs.stat(uri.fsPath)).isDirectory() ? fs.rmdir(uri.fsPath) : fs.unlink(uri.fsPath)); },
	} },
	window: {
		tabGroups: { all: [{ tabs }] },
		showInformationMessage: async text => { questions.push(text); },
		showWarningMessage: async (text, { detail }) => { questions.push(`${text} ${detail}`); await beforeAnswer?.(); return answer; },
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
		const state = new Map();
		const context = {
			globalStorageUri: new Uri(storage),
			globalState: {
				get: key => state.get(key),
				update: async (key, value) => value === undefined ? state.delete(key) : state.set(key, value),
			},
		};
		const folder = path.join(storage, 'downloads');
		const store = (scene, text) => storeDownload(context, `https://example.org/${scene}/B04.jp2`, 'B04.jp2', Buffer.from(text));
		await pruneDownloads(context);
		const one = await store('scene1', 'one');
		const two = await store('scene2', 'two');
		assert.equal(await fs.readFile(one.fsPath, 'utf8'), 'one', 'a file of the same name keeps its own copy');
		// Before downloads were tracked, a file in storage might equally be a user's export.
		const legacy = path.join(folder, 'legacy.png');
		await fs.writeFile(legacy, 'untracked');
		const results = ['B04.jp2.rois.json', 'B04-intensity.csv', 'B04.png', 'B04-RoiSet.zip'];
		const inTwo = name => path.join(path.dirname(two.fsPath), name);
		for (const name of results) { await fs.writeFile(inTwo(name), 'user data'); }
		const checkResults = async () => {
			assert.equal(await fs.readFile(legacy, 'utf8'), 'untracked');
			for (const name of results) { assert.equal(await fs.readFile(inTwo(name), 'utf8'), 'user data'); }
		};
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 31 * day;
			await pruneDownloads(context, two);
		} finally { Date.now = realNow; }
		await checkResults();
		await assert.rejects(fs.stat(path.dirname(one.fsPath)), { code: 'ENOENT' });
		assert.equal(await fs.readFile(two.fsPath, 'utf8'), 'two');

		await store('scene1', 'one');
		tabs.push({ input: new TabInputCustom(two) });
		await clearDownloads(context);
		assert.match(questions.at(-1), /^Delete 1 downloaded image \(0\.0 MB\)\? .* 1 still open in a tab is kept\.$/);
		assert.equal(await fs.readFile(one.fsPath, 'utf8'), 'one', 'nothing goes without a yes');
		answer = 'Delete';
		await clearDownloads(context);
		await assert.rejects(fs.stat(one.fsPath), { code: 'ENOENT' });
		await checkResults();
		await clearDownloads(context);
		assert.match(questions.at(-1), /no downloaded images to delete/);
		tabs.length = 0;
		const edited = await store('edited', 'original');
		await fs.writeFile(edited.fsPath, 'edited by the user');
		const justOpened = await store('opened', 'view');
		const changed = await store('changed', 'old');
		beforeAnswer = async () => {
			tabs.push({ input: new TabInputCustom(justOpened) });
			await fs.writeFile(changed.fsPath, 'modified while the dialog was open');
		};
		await clearDownloads(context);
		await assert.rejects(fs.stat(two.fsPath), { code: 'ENOENT' });
		await checkResults();
		assert.equal(await fs.readFile(edited.fsPath, 'utf8'), 'edited by the user');
		assert.equal(await fs.readFile(justOpened.fsPath, 'utf8'), 'view');
		assert.equal(await fs.readFile(changed.fsPath, 'utf8'), 'modified while the dialog was open');
	} finally {
		await fs.rm(storage, { recursive: true });
	}
	console.log('✅ Downloads from URLs have their own folders and are pruned by age and size');
})();
