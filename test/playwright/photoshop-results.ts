import { expect, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import fs from 'fs';
import path from 'path';
import { composite, type Layer } from '../../media/modules/layer-compositor';
import { gimpBlendMode, gimpCompositing, importedBlendMode } from '../../media/modules/document-blend-modes';

type Stack = Record<string, unknown>[];
const COMMON = { height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' };

/** 8-bit RGB triples as an opaque layer. */
function raster(id: string, pixels: number[], blendMode = 'normal') {
	return { ...COMMON, id, kind: 'raster', width: pixels.length / 3, blendMode, pixels };
}

/** Render one-line stacks with a GPU compositor: their RGBA bytes, or the error that kept it from rendering. */
async function renderStacks(page: Page, module: string, compositorClass: string, stacks: Stack[]): Promise<number[][] | string> {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', `${module}.ts`)],
		bundle: true, write: false, format: 'iife', globalName: 'PhotoshopTest', platform: 'browser', target: 'chrome100',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	return page.evaluate(async ({ stacks, compositorClass }) => {
		const settings = {
			gpuAcceleration: true, normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: true },
			gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
		};
		const width = stacks[0][0].width as number;
		const context = new OffscreenCanvas(width, 1).getContext('2d', { willReadFrequently: true })!;
		const outputs: number[][] = [];
		const compositor = new (window as any).PhotoshopTest[compositorClass]();
		try {
			for (const stack of stacks) {
				const layers = stack.map(layer => {
					if (layer.rgba) { return { ...layer, data: Uint8Array.from(layer.rgba as number[]) }; }
					if (!layer.pixels) { return layer; }
					const data = new Uint8Array(width * 4).fill(255);
					(layer.pixels as number[]).forEach((value, index) => { data[Math.floor(index / 3) * 4 + index % 3] = value; });
					return { ...layer, data };
				}).map(layer => layer.rasterMask ? { ...layer, rasterMask: { ...layer.rasterMask as object, data: Uint8Array.from((layer.rasterMask as any).data) } } : layer);
				context.drawImage(await compositor.render(layers, width, 1, 1, settings, { r: 0, g: 0, b: 0 }, true), 0, 0);
				outputs.push(Array.from(context.getImageData(0, 0, width, 1).data));
				context.clearRect(0, 0, width, 1);
			}
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		} finally { compositor.dispose(); }
		return outputs;
	}, { stacks, compositorClass });
}

function readGolden(name: string) {
	return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'goldens', name), 'utf8'));
}

function expectClose(actual: number[], expected: number[], label: string) {
	const worst = Math.max(...expected.map((value, sample) => Math.abs(actual[Math.floor(sample / 3) * 4 + sample % 3] - value)));
	expect(worst, label).toBeLessThanOrEqual(2);
}

/**
 * Compare a GPU compositor with test/goldens/psd-adjustments.json (8-bit) and
 * blend-modes.json; the Node tests of the same names do so for the CPU ones.
 * Returns the error that kept it from rendering, if any.
 */
export async function expectPhotoshopResults(page: Page, module: string, compositorClass: string): Promise<string | undefined> {
	const adjustments = readGolden('psd-adjustments.json').depths[0], blends = readGolden('blend-modes.json');
	const width = adjustments.pixels.length / 3, modes = Object.entries<number[]>(blends.modes);
	const adjusted = await renderStacks(page, module, compositorClass, adjustments.cases.map(({ adjustment }: any) =>
		[raster('base', adjustments.pixels), { ...COMMON, id: 'adjustment', kind: 'adjustment', width, adjustment }]));
	if (typeof adjusted === 'string') { return adjusted; }
	const blended = await renderStacks(page, module, compositorClass, modes.map(([mode]) => [raster('below', blends.below), raster('layer', blends.layer, mode)]));
	if (typeof blended === 'string') { return blended; }
	adjustments.cases.forEach(({ adjustment, pixels }: any, index: number) => expectClose(adjusted[index], pixels, JSON.stringify(adjustment)));
	modes.forEach(([mode, pixels], index) => expectClose(blended[index], pixels, mode));
	return undefined;
}

/**
 * Compare a GPU compositor with the TypeScript one on groups: pass-through ones
 * with opacity and mask, nested, and isolated ones after each other.
 */
export async function expectGroupParity(page: Page, module: string, compositorClass: string): Promise<string | undefined> {
	const width = 4, base = raster('base', [40, 200, 90, 180, 60, 30, 250, 250, 20, 10, 80, 240]);
	const shade = (id: string, parentId: string, blendMode = 'multiply') => ({ ...raster(id, [128, 64, 255, 90, 90, 90, 30, 220, 160, 255, 0, 120], blendMode), parentId });
	const invert = (parentId: string) => ({ ...COMMON, id: `invert-${parentId}`, kind: 'adjustment', width, adjustment: { type: 'invert' }, parentId, opacity: 0.8 });
	const group = (id: string, props: object) => ({ ...COMMON, id, kind: 'group', width, sourceBlendMode: 'pass through', ...props });
	const rasterMask = { data: [255, 0, 60, 190], width, height: 1, channels: 1, typeMax: 255 };
	const stacks: Stack[] = [
		[base, group('g', { opacity: 0.5 }), shade('a', 'g'), invert('g')],
		[base, group('g', { rasterMask }), invert('g'), shade('a', 'g', 'soft light')],
		[base, group('g', { opacity: 0.7, rasterMask }), shade('a', 'g'), group('inner', { parentId: 'g', opacity: 0.6 }), invert('inner'), shade('b', 'g', 'screen')],
		[base, group('one', { sourceBlendMode: undefined, opacity: 0.5 }), shade('a', 'one', 'normal'), group('two', { sourceBlendMode: undefined, blendMode: 'screen', rasterMask }), shade('b', 'two')],
	];
	const rendered = await renderStacks(page, module, compositorClass, stacks);
	if (typeof rendered === 'string') { return rendered; }
	stacks.forEach((stack, index) => {
		const layers = stack.map(layer => layer.pixels ? { ...layer, data: Uint8Array.from({ length: width * 4 }, (_, i) => i % 4 === 3 ? 255 : (layer.pixels as number[])[Math.floor(i / 4) * 3 + i % 4]) } : layer);
		expectClose(rendered[index], Array.from(composite(layers as unknown as Layer[], width, 1).data).filter((_, i) => i % 4 !== 3), `group stack ${index}`);
	});
	return undefined;
}

/**
 * Compare a GPU compositor with test/goldens/gimp-blends.json, as
 * gimp-blends-test.js does with the CPU ones. The canvas stores premultiplied
 * colors, so only solid pixels tell.
 */
export async function expectGimpResults(page: Page, module: string, compositorClass: string): Promise<string | undefined> {
	const golden = readGolden('gimp-blends.json'), width = golden.width * golden.height;
	const bytes = (text: string) => Array.from(Buffer.from(text, 'base64')), below = bytes(golden.below), above = bytes(golden.layer);
	const layer = { ...COMMON, kind: 'raster', width };
	const rendered = await renderStacks(page, module, compositorClass, golden.cases.map(({ mode, opacity, compositeSpace, blendSpace, compositeMode }: any) => {
		const source = gimpBlendMode(mode), compositing = gimpCompositing(mode)!;
		if (compositeSpace) { compositing.linearMix = compositeSpace === 1; }
		if (blendSpace) { compositing.linearBlend = blendSpace === 1; }
		if (compositeMode) { compositing.keepsAlpha = compositeMode === 2; }
		return [{ ...layer, id: 'below', rgba: below }, { ...layer, id: 'layer', rgba: above, opacity: opacity / 100, blendMode: importedBlendMode(source), compositing }];
	}));
	if (typeof rendered === 'string') { return rendered; }
	const isGray = (data: number[], at: number) => data[at] === data[at + 1] && data[at] === data[at + 2];
	golden.cases.forEach(({ result, ...settings }: any, index: number) => {
		const expected = bytes(result), LCh = settings.mode === 24 || settings.mode === 25;
		let worst = 0, compared = 0;
		for (let at = 0; at < expected.length; at += 4) {
			if (expected[at + 3] < 255 || LCh && (isGray(below, at) || isGray(above, at))) { continue; }
			compared++;
			for (let channel = 0; channel < 3; channel++) { worst = Math.max(worst, Math.abs(rendered[index][at + channel] - expected[at + channel])); }
		}
		expect(compared).toBeGreaterThan(40);
		expect(worst, JSON.stringify(settings)).toBeLessThanOrEqual(2);
	});
	return undefined;
}
