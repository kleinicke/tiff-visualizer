import { expect, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import fs from 'fs';
import path from 'path';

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
		for (const stack of stacks) {
			const layers = stack.map(layer => {
				if (!layer.pixels) { return layer; }
				const data = new Uint8Array(width * 4).fill(255);
				(layer.pixels as number[]).forEach((value, index) => { data[Math.floor(index / 3) * 4 + index % 3] = value; });
				return { ...layer, data };
			});
			const compositor = new (window as any).PhotoshopTest[compositorClass]();
			try {
				context.drawImage(await compositor.render(layers, width, 1, 1, settings, { r: 0, g: 0, b: 0 }, true), 0, 0);
				outputs.push(Array.from(context.getImageData(0, 0, width, 1).data));
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			} finally { compositor.dispose(); }
		}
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
