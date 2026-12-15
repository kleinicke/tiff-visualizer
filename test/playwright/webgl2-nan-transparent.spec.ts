import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';
import path from 'path';

// The transparent no-value colour draws on the GPU. Pixels with a value must
// equal the GPU's opaque drawing byte for byte, and pixels with no value (NaN,
// Infinity, no-data sentinel) must be holes exactly where the CPU renderer
// makes them, for scalar, RGB, RGBA-with-coverage and colormapped images. The
// context is read with readPixels, so alpha is compared without premultiplying.
test('transparent no-value pixels draw on the GPU as the CPU renderer draws them', async ({ page }) => {
	const bundle = (entry: string, name: string) => buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', entry)],
		bundle: true, write: false, format: 'iife', globalName: name, platform: 'browser', target: 'chrome100',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle('webgl2-float-renderer.ts', 'FloatRendererTest') });
	await page.addScriptTag({ content: bundle('normalization-helper.ts', 'NormalizationTest') });
	const results = await page.evaluate(() => {
		const Renderer = (window as any).FloatRendererTest.WebGL2FloatRenderer;
		const { ImageRenderer } = (window as any).NormalizationTest;
		const width = 29, height = 17, pixels = width * height;
		const read = (canvas: HTMLCanvasElement) => {
			const gl = canvas.getContext('webgl2')!;
			const out = new Uint8Array(pixels * 4);
			gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
			return out;
		};
		const transparent = { r: 0, g: 0, b: 0, a: 0 };
		const black = { r: 0, g: 0, b: 0, a: 255 };
		const output: { label: string; holes: number; cpuHoles: number; valueDiffs: number; holeDiffs: number; rendered: boolean }[] = [];
		for (const channels of [1, 3, 4]) {
			for (const colormap of channels === 1 ? ['none', 'viridis'] : ['none']) {
				const data = new Float32Array(pixels * channels);
				for (let i = 0; i < data.length; i++) { data[i] = ((i * 37) % 251) / 100; }
				for (let p = 0; p < pixels; p += 7) { data[p * channels + (p % channels)] = p % 3 === 0 ? NaN : p % 3 === 1 ? Infinity : -9; }
				if (channels === 4) { for (let p = 0; p < pixels; p++) { data[p * 4 + 3] = (p % 5) / 4; } }
				const settings = {
					normalization: { min: 0, max: 2.5, autoNormalize: false, gammaMode: true },
					gamma: { in: 1, out: 2.2 }, brightness: { offset: 0.3 }, displayColormap: colormap,
				};
				const params = (nanColor: any) => ({
					data, width, height, channels, isFloat: true, min: 0, max: 2.5, typeMin: 0, typeMax: 1,
					alphaMax: channels === 4 ? 1 : undefined, nodataValue: -9, nanColor,
					settings: { ...settings, nanColor: nanColor.a === 0 ? 'transparent' : 'black' },
				});
				const draw = (nanColor: any) => {
					const canvas = document.createElement('canvas');
					const renderer = new Renderer();
					const ok = renderer.canRender(params(nanColor)) && renderer.render(canvas, params(nanColor));
					return { ok, pixels: ok ? read(canvas) : null };
				};
				const holesGpu = draw(transparent), opaqueGpu = draw(black);
				const cpu = ImageRenderer.render(data, width, height, channels, true, { min: 0, max: 2.5 },
					params(transparent).settings, { nanColor: transparent, typeMin: 0, typeMax: 1, nodataValue: -9 }).data;
				let holes = 0, cpuHoles = 0, valueDiffs = 0, holeDiffs = 0;
				if (holesGpu.ok && opaqueGpu.ok) {
					for (let y = 0; y < height; y++) {
						for (let x = 0; x < width; x++) {
							const g = ((height - 1 - y) * width + x) * 4;  // readPixels is bottom-up
							const c = (y * width + x) * 4;
							const isHole = holesGpu.pixels![g + 3] === 0 && opaqueGpu.pixels![g + 3] === 255;
							const p = y * width + x;
							const sample = Array.from(data.subarray(p * channels, p * channels + Math.min(channels, 3)));
							const noValue = sample.some(v => !Number.isFinite(v) || v === -9);
							if (noValue) {
								cpuHoles++;
								if (isHole) { holes++; }
								for (let k = 0; k < 4; k++) { if (holesGpu.pixels![g + k] !== cpu[c + k]) { holeDiffs++; } }
							} else {
								for (let k = 0; k < 4; k++) { if (holesGpu.pixels![g + k] !== opaqueGpu.pixels![g + k]) { valueDiffs++; } }
							}
						}
					}
				}
				output.push({ label: `c${channels} ${colormap}`, holes, cpuHoles, valueDiffs, holeDiffs, rendered: holesGpu.ok && opaqueGpu.ok });
			}
		}
		return output;
	});
	for (const r of results) {
		expect(r.rendered, `${r.label}: drawn on the GPU`).toBe(true);
		expect(r.cpuHoles, `${r.label}: fixture has holes`).toBeGreaterThan(0);
		expect(r.holes, `${r.label}: every no-value pixel is a hole`).toBe(r.cpuHoles);
		expect(r.holeDiffs, `${r.label}: holes equal the CPU renderer's`).toBe(0);
		expect(r.valueDiffs, `${r.label}: pixels with a value are unchanged`).toBe(0);
	}
});
