'use strict';

const assert = require('assert');
const path = require('path');

function layer(id, name, groupPath = [], groupIds = []) {
	return {
		id,
		name,
		width: 1,
		height: 1,
		data: new Float32Array([0]),
		groupPath,
		groupIds,
	};
}

async function main() {
	const panelPath = path.join(__dirname, '..', 'out', 'media', 'modules', 'layer-panel-model.js');
	const { adjustmentLabel, adjustmentSummary, buildLayerDisplayTree, clippingTarget, opaqueBounds } = await import(panelPath);

	// Thumbnail crop: the box of every pixel with alpha above 0 (NaN is not),
	// the whole layer when none has, as a scan of every pixel finds it.
	const scanBounds = (data, width, height, channels) => {
		let left = width, top = height, right = 0, bottom = 0;
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			if (!(Number(data[(y * width + x) * channels + channels - 1]) > 0)) { continue; }
			left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
		}
		return right <= left || bottom <= top ? { left: 0, top: 0, right: width, bottom: height } : { left, top, right, bottom };
	};
	let seed = 12345;
	const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
	for (let trial = 0; trial < 400; trial++) {
		const width = 1 + Math.floor(random() * 23), height = 1 + Math.floor(random() * 17), channels = random() < 0.5 ? 2 : 4;
		const data = channels === 2 && random() < 0.5 ? new Float32Array(width * height * channels) : new Uint8ClampedArray(width * height * channels);
		const density = [0, 0.002, 0.03, 0.3, 1][trial % 5];
		for (let i = 0; i < width * height; i++) {
			const roll = random();
			data[i * channels + channels - 1] = roll < density ? (data instanceof Float32Array && roll < density / 3 ? NaN : 1 + Math.floor(roll * 200)) : 0;
		}
		assert.deepStrictEqual(opaqueBounds(data, width, height, channels), scanBounds(data, width, height, channels), `thumbnail bounds, trial ${trial}`);
	}
	const layers = [
		layer('background', 'Background'),
		layer('nested-low', 'Nested low', ['Art', 'Details'], ['art-a', 'details-a']),
		layer('nested-high', 'Nested high', ['Art', 'Details'], ['art-a', 'details-a']),
		layer('art-top', 'Art top', ['Art'], ['art-a']),
		layer('other-art', 'Other art', ['Art'], ['art-b']),
		layer('foreground', 'Foreground'),
	];

	const tree = buildLayerDisplayTree(layers);
	assert.deepStrictEqual(tree.map(item => item.kind === 'layer' ? item.layer.id : item.key), [
		'foreground', 'art-b', 'art-a', 'background',
	]);

	const otherArt = tree[1];
	assert.strictEqual(otherArt.kind, 'group');
	assert.strictEqual(otherArt.name, 'Art');
	assert.deepStrictEqual(otherArt.layers.map(item => item.id), ['other-art']);

	const art = tree[2];
	assert.strictEqual(art.kind, 'group');
	assert.deepStrictEqual(art.layers.map(item => item.id), ['art-top', 'nested-high', 'nested-low']);
	assert.strictEqual(art.items[0].kind, 'layer');
	assert.strictEqual(art.items[0].layer.id, 'art-top');
	assert.strictEqual(art.items[1].kind, 'group');
	assert.strictEqual(art.items[1].key, 'details-a');
	assert.deepStrictEqual(art.items[1].items.map(item => item.layer.id), ['nested-high', 'nested-low']);

	assert.notStrictEqual(otherArt.key, art.key, 'same-named groups with distinct source ids remain separate');

	const firstClass = buildLayerDisplayTree([
		layer('background', 'Background'),
		{ ...layer('group', 'Editable group'), kind: 'group', data: undefined, opacity: 0.5 },
		{ ...layer('child-low', 'Child low'), parentId: 'group' },
		{ ...layer('child-high', 'Child high'), parentId: 'group' },
	]);
	assert.deepStrictEqual(firstClass.map(item => item.kind === 'group' ? item.key : item.layer.id), ['group', 'background']);
	assert.strictEqual(firstClass[0].group.opacity, 0.5);
	assert.deepStrictEqual(firstClass[0].items.map(item => item.layer.id), ['child-high', 'child-low']);

	const adjustmentStack = [
		{ ...layer('base', 'Grayscale channel'), channels: 4 },
		{ ...layer('levels', 'Levels 1'), kind: 'adjustment', data: undefined, clipped: true,
			adjustment: { type: 'levels', rgb: { shadowInput: 3, highlightInput: 200, midtoneInput: 1.2 } } },
		{ ...layer('hue', 'Hue 1'), kind: 'adjustment', data: undefined, clipped: true,
			adjustment: { type: 'hue/saturation', colorize: { hue: -131, saturation: 100, lightness: -50 } } },
	];
	assert.strictEqual(clippingTarget(adjustmentStack, 1).id, 'base');
	assert.strictEqual(clippingTarget(adjustmentStack, 2).id, 'base');
	assert.strictEqual(adjustmentLabel(adjustmentStack[2].adjustment), 'Hue/Saturation · Colorize');
	assert.strictEqual(adjustmentSummary(adjustmentStack[1].adjustment), 'Input 3–200 · γ 1.20');
	assert.strictEqual(adjustmentSummary(adjustmentStack[2].adjustment), 'Colorize · H -131° · S 100 · L -50');
	assert.strictEqual(adjustmentLabel({ type: 'channel mixer' }), 'Channel Mixer');
	assert.strictEqual(adjustmentSummary({ type: 'exposure', exposure: 1.5, gamma: 0.8 }), 'Exposure 1.5 EV · Gamma 0.80');
	const adjustmentTree = buildLayerDisplayTree(adjustmentStack);
	assert.deepStrictEqual(adjustmentTree.map(item => item.layer.id), ['base']);
	assert.deepStrictEqual(adjustmentTree[0].effects.map(item => item.layer.id), ['levels', 'hue']);
	console.log('Layers panel hierarchy passed: ordering, nesting, descendants, and stable source group ids.');
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});
