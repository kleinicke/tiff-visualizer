/** Regression tests for the retained multiresolution scene. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

class FakeClassList {
	constructor() { this.values = new Set(); }
	add(...names) { names.forEach(name => this.values.add(name)); }
	remove(...names) { names.forEach(name => this.values.delete(name)); }
	contains(name) { return this.values.has(name); }
}

class FakeElement {
	constructor(tagName) {
		this.tagName = tagName.toUpperCase();
		this.children = [];
		this.parentNode = null;
		this.style = {};
		this.dataset = {};
		this.classList = new FakeClassList();
		this.width = 0;
		this.height = 0;
		this.clientWidth = 0;
		this._className = '';
	}
	set className(value) {
		this._className = value;
		this.classList = new FakeClassList();
		String(value).split(/\s+/).filter(Boolean).forEach(name => this.classList.add(name));
	}
	get className() { return this._className; }
	appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
	remove() {
		if (!this.parentNode) return;
		this.parentNode.children = this.parentNode.children.filter(child => child !== this);
		this.parentNode = null;
	}
	getContext(kind) {
		if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
		return { clearRect: () => {}, putImageData: (...args) => { this.lastPut = args; } };
	}
}

async function main() {
	const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'imagePreview.css'), 'utf8');
	assert.match(css, /\.pyramid-scene\s*\{[^}]*isolation:\s*isolate/s,
		'tile z-indices must not escape above fixed navigation controls');
	console.log('✅ Pyramid detail cannot cover the fixed resolution controls');

	global.document = { createElement: tag => new FakeElement(tag) };
	const { PyramidScene } = await import(
		path.join('..', 'out', 'media', 'modules', 'pyramid-scene.js').replace(/\\/g, '/')
	);

	// The source strip is wide enough that retaining its entire width would
	// discard detail immediately above 50% zoom. Paint only visible columns.
	{
		const { scenePageDirectory, groupStripColumns } = await import('../out/media/modules/tiff-pages.js');
		const source = { index: 0, width: 20480, height: 20480, blockWidth: 20480, blockHeight: 64, reduction: 1 };
		const [level] = scenePageDirectory([source, { index: 1, parent: 0, reduction: 8, generated: true }]);
		const tiled = scenePageDirectory([{ ...source, blockWidth: 512, blockHeight: 256 },
			{ index: 1, parent: 0, reduction: 8, generated: true }]);
		assert.deepStrictEqual(tiled.slice(2).map(item => [item.reduction, item.blockWidth, item.blockHeight]),
			[[2, 256, 128], [4, 128, 64]]);
		const missing = [ [4096, 64], [4096, 0], [2048, 64], [6144, 64] ]
			.map(([x, y]) => ({ x, y, width: 2048, height: 64 }));
		assert.deepStrictEqual(groupStripColumns(missing), [
			{ x: 2048, y: 64, width: 6144, height: 64 },
			{ x: 4096, y: 0, width: 2048, height: 64 },
		], 'one cropped request per stored strip, in centre-first order');
		const bands = [3, 2, 4, 1, 5, 0, 6, 8, 9].map(n => ({
			x: n === 9 ? 2048 : 0, y: n * 64, width: 2048, height: n === 9 ? 7 : 64,
		}));
		const combined = groupStripColumns(bands, 16384);
		assert.deepStrictEqual(combined.map(({ y, height }) => [y, height]),
			[[192, 64], [0, 192], [256, 192], [512, 64], [576, 7]],
			'keep the centre first and avoid crossing gaps or unlike spans');
		assert.deepStrictEqual(groupStripColumns(bands, 16384, 2), bands,
			'bound original sample count at reduced levels');
		const edge = [{ ...bands[0] }, { ...bands[7] }, { ...bands[8], x: 0 }];
		assert.strictEqual(groupStripColumns(edge, 16384)[1].height, 71);
		assert.strictEqual(bands[1].height, 64, 'the display grid remains unchanged');
		const wide = new PyramidScene(new FakeElement('canvas'), source.width, source.height);
		const view = { x: 8192, y: 0, width: 2048.5, height: 2048 };
		assert.strictEqual(wide.canRetain(source, view), false);
		assert.strictEqual(wide.canRetain(level, view), true);
		for (let y = 0; y < view.height; y += 64) {
			const strip = { x: 0, y, width: source.width, height: 64 };
			wide.commitRegion(level, strip, { ...strip, data: [] }, { ...strip, x: view.x, width: view.width });
		}
		assert.strictEqual(wide.missingRect(level, view), null);
		assert.strictEqual(wide.tilePixels, 4096 * 2048, 'include the fractional right edge');
		assert.ok(wide.missingRect(level, { ...view, x: 0 }), 'offscreen columns were not retained');
		assert.strictEqual(wide.element.children[1].lastPut[1], -view.x);
	}

	const full = { index: 0, width: 40000, height: 40000, reduction: 1, blockWidth: 512, blockHeight: 512 };
	const half = { index: 1, width: 20000, height: 20000, reduction: 2, blockWidth: 512, blockHeight: 512 };
	const base = new FakeElement('canvas');
	base.width = 5000; base.height = 5000; base.className = 'scale-to-fit';
	const scene = new PyramidScene(base, full.width, full.height, 4 * 512 * 512);

	assert.strictEqual(scene.element.dataset.sceneWidth, '40000');
	assert.strictEqual(base.parentNode, scene.element, 'overview is owned by the stable scene');
	assert.strictEqual(base.style.width, '100%');
	console.log('✅ The overview and detail share one full-resolution scene transform');

	const baseLevel = { index: 5, width: 5000, height: 5000, reduction: 8, blockWidth: 512, blockHeight: 512 };
	const baseMissing = scene.missingBaseRects(baseLevel, { x: 0, y: 0, width: 1024, height: 512 });
	assert.strictEqual(baseMissing.length, 2);
	const baseImageData = { width: 512, height: 512, data: new Uint8ClampedArray(512 * 512 * 4) };
	scene.commitBaseRegion(baseLevel, baseMissing[0], baseImageData);
	assert.deepStrictEqual(scene.baseLoadedSummary(baseLevel, { x: 0, y: 0, width: 1024, height: 512 }), {
		blocks: 1, totalBlocks: 2, pixels: 512 * 512,
	});
	assert.strictEqual(base.lastPut[1], baseMissing[0].x);
	assert.strictEqual(base.lastPut[2], baseMissing[0].y);
	assert.strictEqual(scene.baseBlockCount, 1);
	scene.commitBaseRegion(baseLevel, baseMissing[0], baseImageData);
	assert.strictEqual(scene.baseBlockCount, 1, 'repainting a block does not double-count it');
	scene.commitBaseRegion(baseLevel, baseMissing[1], baseImageData);
	assert.strictEqual(scene.baseBlockCount, 2);
	scene.clearBase();
	assert.strictEqual(scene.baseBlockCount, 0, 'progress resets with the base image');
	console.log('✅ A remote overview can paint and report each base block independently');

	const progressive = scene.missingRects(full, { x: 0, y: 0, width: 1024, height: 1024 });
	assert.strictEqual(progressive.length, 4);
	assert.ok(progressive.every(rect => rect.width === 512 && rect.height === 512),
		'a streamed request is divided on independently decodable block boundaries');
	assert.strictEqual(scene.canRetain(full, { x: 0, y: 0, width: 1024, height: 1024 }), true);
	assert.strictEqual(scene.canRetain(full, { x: 0, y: 0, width: 1536, height: 1024 }), false,
		'a detail viewport larger than the cache is rejected before it can evict itself');
	// Reject an enormous fine level without allocating a list of its
	// tiles. A fractional edge still counts the entire intersected tile.
	const partial = { ...full, width: 1031, height: 521 };
	const exact = new PyramidScene(new FakeElement('canvas'), 1031, 521, 519 * 521);
	assert.strictEqual(exact.canRetain(partial, { x: 512, y: 0, width: 513, height: 513 }), true);
	assert.strictEqual(exact.canRetain(partial, { x: 511.5, y: 0, width: 513, height: 513 }), false);
	const tinyBlocks = { ...full, blockWidth: 16, blockHeight: 16 };
	const enormous = new PyramidScene(new FakeElement('canvas'), full.width, full.height);
	enormous._addresses = () => { throw new Error('enumerated 6.25 million blocks to reject a viewport'); };
	assert.strictEqual(enormous.canRetain(tinyBlocks, { x: 0, y: 0, width: 40000, height: 40000 }), false);
	console.log('✅ Remote detail can paint block-by-block within the cache budget');

	const request = scene.missingRect(full, { x: 520, y: 20, width: 100, height: 100 });
	assert.deepStrictEqual(request, { x: 512, y: 0, width: 512, height: 512 });
	const imageData = { width: 512, height: 512, data: new Uint8ClampedArray(512 * 512 * 4) };
	scene.commitRegion(full, request, imageData);
	assert.strictEqual(scene.tileCount, 1);
	assert.deepStrictEqual(scene.loadedBounds(full, { x: 500, y: 0, width: 600, height: 600 }), request,
		'patch status describes pixels that have actually arrived');
	assert.deepStrictEqual(scene.loadedSummary(full, { x: 500, y: 0, width: 600, height: 600 }), {
		blocks: 1, pixels: 512 * 512, bounds: request,
	});
	assert.strictEqual(scene.missingRect(full, { x: 530, y: 30, width: 50, height: 50 }), null,
		'a loaded block is retained across nearby zoom/pan requests');
	console.log('✅ Loaded blocks are retained and reused instead of flashing back to an overview');

	const halfRequest = { x: 0, y: 0, width: 512, height: 512 };
	scene.commitRegion(half, halfRequest, imageData);
	const tiles = scene.element.children.filter(child => child.classList.contains('pyramid-tile'));
	const fullTile = tiles.find(tile => tile.style.zIndex === '999999');
	const halfTile = tiles.find(tile => tile.style.zIndex === '999998');
	assert.ok(fullTile && halfTile);
	assert.ok(Number(fullTile.style.zIndex) > Number(halfTile.style.zIndex),
		'finer pixels always win independent of decode arrival order');
	assert.strictEqual(scene.finestVisibleLevel([full, half], { x: 520, y: 20, width: 50, height: 50 }), full);
	assert.strictEqual(scene.finestVisibleLevel([full, half], { x: 500, y: 20, width: 100, height: 50 }), half,
		'the status must not claim a fine level that covers only part of the view');
	console.log('✅ Finer retained tiles always cover coarser tiles deterministically');

	assert.strictEqual(scene.retainOnlyLevel(half.index), 1);
	assert.strictEqual(scene.tileCount, 1);
	assert.ok(scene.element.children.includes(halfTile));
	assert.ok(!scene.element.children.includes(fullTile));
	console.log('✅ Transition tiles converge atomically to one selected resolution');

	for (let column = 2; column < 8; column++) {
		const rect = { x: column * 512, y: 0, width: 512, height: 512 };
		scene.commitRegion(full, rect, imageData);
	}
	assert.ok(scene.tilePixels <= 4 * 512 * 512, 'LRU cache stays inside its pixel budget');
	console.log('✅ The retained tile cache has a hard memory budget');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
