import { expect, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import fs from 'fs';
import path from 'path';

/**
 * Run the 8-bit cases of test/goldens/psd-adjustments.json (see
 * test/psd-adjustments-test.js) through a GPU compositor. Returns the error
 * that kept it from rendering, if any.
 */
export async function expectPhotoshopAdjustments(page: Page, module: string, compositorClass: string): Promise<string | undefined> {
	const golden = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'goldens', 'psd-adjustments.json'), 'utf8')).depths[0];
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', `${module}.ts`)],
		bundle: true, write: false, format: 'iife', globalName: 'PsdAdjustmentTest', platform: 'browser', target: 'chrome100',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const results = await page.evaluate(async ({ pixels, cases, compositorClass }) => {
		const settings = {
			gpuAcceleration: true, normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: true },
			gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
		};
		const width = pixels.length / 3, data = new Uint8Array(width * 4).fill(255);
		pixels.forEach((value: number, index: number) => { data[Math.floor(index / 3) * 4 + index % 3] = value; });
		const common = { width, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' };
		const context = new OffscreenCanvas(width, 1).getContext('2d', { willReadFrequently: true })!;
		const outputs: number[][] = [];
		for (const { adjustment } of cases) {
			const compositor = new (window as any).PsdAdjustmentTest[compositorClass]();
			try {
				const canvas = await compositor.render([
					{ ...common, id: 'base', kind: 'raster', data }, { ...common, id: 'adjustment', kind: 'adjustment', adjustment },
				], width, 1, 1, settings, { r: 0, g: 0, b: 0 }, true);
				context.drawImage(canvas, 0, 0);
				outputs.push(Array.from(context.getImageData(0, 0, width, 1).data));
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			} finally { compositor.dispose(); }
		}
		return outputs;
	}, { ...golden, compositorClass });
	if (typeof results === 'string') { return results; }
	golden.cases.forEach(({ adjustment, pixels }: any, index: number) => {
		const worst = Math.max(...pixels.map((value: number, sample: number) => Math.abs(results[index][Math.floor(sample / 3) * 4 + sample % 3] - value)));
		expect(worst, JSON.stringify(adjustment)).toBeLessThanOrEqual(2);
	});
	return undefined;
}
