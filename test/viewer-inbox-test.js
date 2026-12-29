'use strict';
/**
 * VS Code may hand a still-loading webview page the messages it held for it
 * 200 ms after writing the HTML, before the page's scripts listen (head
 * stylesheets hold them back). The host pushes the source while the page
 * boots, so the page's first script keeps every message (shared/viewer-inbox.ts):
 * the source bootstrap claims its chunks, the viewer takes the rest. A chunk
 * dropped there stalled an open for seconds. This checks that nothing posted
 * early is lost or reordered, that claimed chunks are not kept twice, and that
 * nothing is kept once the viewer listens.
 *
 * Run with: node test/viewer-inbox-test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

function loadInboxModule() {
	const file = path.join(__dirname, '..', 'shared/viewer-inbox.ts');
	const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
	}).outputText;
	const loaded = { exports: {} };
	new Function('exports', 'require', 'module', output)(loaded.exports, require, loaded);
	return loaded.exports;
}

const { VIEWER_INBOX_SCRIPT, VIEWER_INBOX_GLOBAL, takeViewerInbox } = loadInboxModule();

function page() {
	const win = new EventTarget();
	win.origin = 'vscode-webview://page';
	const post = (data, origin = win.origin) => win.dispatchEvent(new MessageEvent('message', { data, origin }));
	return { win, post };
}

const chunk = (token, offset, length) => ({ type: 'sourceChunk', token, offset, bytes: new Uint8Array(length).fill(offset & 255) });

// Messages before the page's first script are VS Code's to hold; from then on
// the inbox keeps them in order.
{
	const { win, post } = page();
	new Function('window', VIEWER_INBOX_SCRIPT)(win);
	assert.ok(win[VIEWER_INBOX_GLOBAL], 'the script installs the inbox');

	post(chunk('page', 0, 4));
	post({ type: 'restoreHistogramState', isVisible: true });
	post(chunk('other', 0, 4));
	post(chunk('page', 4, 4));
	post({ type: 'evil' }, 'https://elsewhere.example');

	// The bootstrap installs its listener, then claims its own chunks in the same task.
	const received = [];
	const onChunk = event => {
		if (event.data?.type === 'sourceChunk' && event.data.token === 'page') received.push(event.data.offset);
	};
	win.addEventListener('message', onChunk);
	const isOwn = message => message?.type === 'sourceChunk' && message.token === 'page';
	for (const data of win[VIEWER_INBOX_GLOBAL].claim(isOwn)) onChunk({ data });
	assert.deepEqual(received, [0, 4], 'early chunks reach the bootstrap in file order');

	// A later chunk goes straight to the bootstrap; the inbox does not keep a second reference.
	post(chunk('page', 8, 4));
	assert.deepEqual(received, [0, 4, 8]);
	post({ type: 'updateImageCollectionOverlay', data: { totalImages: 1 } });

	// The viewer takes everything else, in arrival order, and the inbox stops.
	const viewerMessages = [];
	win.addEventListener('message', event => viewerMessages.push(event.data));
	const original = win[VIEWER_INBOX_GLOBAL];
	const early = takeViewerInbox(win);
	assert.deepEqual(early.map(message => message.type === 'sourceChunk' ? `chunk:${message.token}` : message.type),
		['restoreHistogramState', 'chunk:other', 'updateImageCollectionOverlay'],
		'the viewer gets every other early message in order, and none from another origin');
	assert.equal(win[VIEWER_INBOX_GLOBAL], undefined);
	// The bootstrap can still reference this inbox. Its filter closes
	// over the source reader, including the whole file and its promise.
	assert.deepEqual(original.messages, []);
	assert.deepEqual(original.claimed, []);
	post({ type: 'setScale', scale: 1 });
	assert.deepEqual(viewerMessages.map(message => message.type), ['setScale']);
	assert.deepEqual(takeViewerInbox(win), [], 'taking twice returns nothing');
}

// A page without the script (standalone site, JetBrains, Python) has nothing to take.
{
	const { win } = page();
	assert.deepEqual(takeViewerInbox(win), []);
}

// The page's HTML runs the inbox before any stylesheet or other script.
{
	const source = fs.readFileSync(path.join(__dirname, '..', 'src/imagePreview/imagePreview.ts'), 'utf8');
	const head = source.slice(source.indexOf('<head>'), source.indexOf('</head>'));
	const inbox = head.indexOf('VIEWER_INBOX_SCRIPT');
	assert.ok(inbox > 0, 'the editor page includes the inbox script');
	for (const later of ['<link', '<script', 'modulePreloads']) {
		const index = head.indexOf(later, head.indexOf('</script>', inbox));
		assert.ok(index === -1 || index > inbox, `${later} comes after the inbox`);
	}
	assert.ok(head.slice(0, inbox).indexOf('<link') === -1, 'no stylesheet before the inbox');
	assert.match(head.slice(0, inbox), /<script nonce="\$\{nonce\}">\$\{$/, 'the inbox script carries the page nonce');
}

// Run the actual inline reader, feeding some bytes before it runs and
// the rest after startup. Both deliveries use the same stream.
async function checkBootstrap() {
	const source = fs.readFileSync(path.join(__dirname, '..', 'src/imagePreview/imagePreview.ts'), 'utf8');
	const reader = source.slice(source.indexOf('const createStream ='), source.indexOf('const imageBufferPromise ='));
	const start = new Function('window', 'inbox', 'pushedBytes', 'pushToken', 'hostPushes', 'streamBytes',
		reader.replace("${sourceStart === 'raw-preview'}", 'true') + '\nreturn { stream: imageStream, result: readPushed(imageStream) };');
	const open = (size, ...early) => {
		const { win, post } = page();
		new Function('window', VIEWER_INBOX_SCRIPT)(win);
		for (const message of early) post(message);
		const active = start(win, win[VIEWER_INBOX_GLOBAL], size, 'page', true, size);
		assert.deepEqual(takeViewerInbox(win), []);
		return { post, ...active };
	};
	const complete = chunk('page', 0, 7);
	assert.strictEqual(await open(7, complete).result, complete.bytes.buffer, 'adopt a single complete chunk');
	const preview = { ...chunk('page', 0, 0), rawPreview: { pixels: Uint8Array.of(7) } };
	const raw = open(7, preview);
	assert.strictEqual((await raw.result).byteLength, 0);
	assert.strictEqual(raw.stream.rawPreview.pixels[0], 7);

	const first = chunk('page', 0, 3);
	const { stream, result, post } = open(7, first);
	await stream.whenAvailable(3);
	assert.strictEqual(stream.received, 3);
	if (typeof ArrayBuffer.prototype.transfer === 'function') {
		assert.strictEqual(first.bytes.byteLength, 0, 'release copied bytes before the next piece arrives');
	}
	const storage = Uint8Array.of(1, 2, 3, 4, 5);
	post({ ...chunk('page', 3, 0), bytes: storage.subarray(1) });
	assert.deepStrictEqual([...new Uint8Array(await result)], [0, 0, 0, 2, 3, 4, 5]);
	assert.strictEqual(storage.byteLength, 5, 'leave siblings of a slice intact');
	await assert.rejects(open(7, chunk('page', 0, 0)).result, /invalid.*chunk/i);
}
checkBootstrap().then(() => console.log('viewer inbox: early messages claimed once, copied buffers released, original views kept'))
	.catch(error => { console.error(error); process.exitCode = 1; });
