import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import { expectGimpResults, expectGroupParity, expectPhotoshopResults } from './photoshop-results';

// Headless CI runners (GitHub ubuntu-latest) have no usable WebGPU: with
// --enable-unsafe-webgpu they still hand out an adapter, then Dawn fails at
// first real use with "A valid external Instance reference no longer exists".
// These tests are a real-GPU gate, so skip instead of failing there — the probe
// therefore has to submit actual GPU work, not just ask for an adapter.
async function hasWebGpuAdapter(page: import('@playwright/test').Page): Promise<boolean> {
	return page.evaluate(async () => {
		const gpu = (navigator as any).gpu;
		if (!gpu) { return false; }
		try {
			const adapter = await gpu.requestAdapter();
			if (!adapter) { return false; }
			const device = await adapter.requestDevice();
			if (!device) { return false; }
			let lost = false;
			device.lost.then(() => { lost = true; });
			const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
			device.queue.writeBuffer(buffer, 0, new Uint8Array(16));
			const texture = device.createTexture({
				size: { width: 1, height: 1 }, format: 'rgba8unorm',
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			});
			const encoder = device.createCommandEncoder();
			encoder.beginRenderPass({
				colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
			}).end();
			device.queue.submit([encoder.finish()]);
			await device.queue.onSubmittedWorkDone();
			buffer.destroy(); texture.destroy(); device.destroy();
			return !lost;
		} catch { return false; }
	});
}

// A runner can also lose its GPU mid-test, after the probe passed. The same
// Dawn/adapter failures then surface as the compositor's error string.
// Chromium's headless shell gives a SwiftShader adapter whose canvas has no
// shared-image backing; the compositor reports that as an unavailable canvas.
const GPU_UNAVAILABLE = /valid external Instance|device (is |was )?lost|no adapter|adapter is unavailable|navigator\.gpu is unavailable|requestDevice|canvas texture is unavailable/i;

function skipWhenGpuDied(error: string | undefined): void {
	test.skip(!!error && GPU_UNAVAILABLE.test(error), `WebGPU became unusable on this runner: ${error}`);
}

// Software rasterizers and shared CI hardware are several times slower than a
// developer machine, so timing gates scale rather than turning into flakes.
const performanceScale = process.env.CI ? 4 : 1;

async function loadChannelCompositor(page: import('@playwright/test').Page): Promise<void> {
	const bundle = buildSync({
		stdin: {
			contents: "export * from './channel-composite'; export * from './webgpu-channel-compositor';",
			resolveDir: path.join(__dirname, '..', '..', 'media', 'modules'),
		},
		bundle: true, write: false, format: 'iife', globalName: 'ChannelTest', platform: 'browser', target: 'chrome120',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
}

test('a dropped WebGPU canvas keeps channel compositing on the CPU', async ({ page }) => {
	await loadChannelCompositor(page);
	const result = await page.evaluate(async () => {
		const { WebGPUChannelCompositor, compositeChannels } = (window as any).ChannelTest;
		const errors: string[] = [];
		let destroyed = 0;
		const device = {
			destroy() { destroyed++; },
			pushErrorScope() {},
			async popErrorScope() { throw new DOMException('Instance dropped in popErrorScope', 'OperationError'); },
		};
		Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
			requestAdapter: async () => ({ requestDevice: async () => device }),
			getPreferredCanvasFormat: () => 'rgba8unorm',
		} });
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...args: any[]) {
			return type === 'webgpu' ? { configure() {}, getCurrentTexture: () => ({ createView() {} }) }
				: original.call(this, type, ...args);
		} as typeof original;
		const gpu = new WebGPUChannelCompositor((message: string) => errors.push(message));
		const ready = await Promise.all([gpu.initialize(), gpu.initialize()]);
		const planes = [{ index: 0, width: 2, height: 1, data: Float32Array.of(10, 0) }];
		const settings = [{ visible: true, color: '#ff0000', min: 0, max: 10, opacity: 1, colormap: 'none' }];
		const image = gpu.render(planes, settings, 2, 1) ?? compositeChannels(planes, settings, 2, 1);
		return { ready, destroyed, unavailable: gpu.isUnavailable(), errors, pixels: Array.from(image.data) };
	});
	expect(result.errors).toHaveLength(1);
	expect(result.errors[0]).toContain('canvas texture is unavailable');
	expect(result.errors[0]).toContain('Instance dropped in popErrorScope');
	expect(result.ready).toEqual([false, false]);
	expect(result.destroyed).toBe(1);
	expect(result.unavailable).toBe(true);
	expect(result.pixels).toEqual([255, 0, 0, 255, 0, 0, 0, 255]);
});

test('WebGPU channel composites follow the samples across equal-sized slices', async ({ page }) => {
	await page.route('http://127.0.0.1/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
	await page.goto('http://127.0.0.1/');
	test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
	await loadChannelCompositor(page);
	const result = await page.evaluate(async () => {
		const { WebGPUChannelCompositor, compositeChannels } = (window as any).ChannelTest;
		const errors: string[] = [];
		const gpu = new WebGPUChannelCompositor((message: string) => errors.push(message));
		if (!await gpu.initialize()) { return { errors }; }
		const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
		const make = (red: number[], green: number[]) => [red, green].map((samples, index) => ({
			index, width: samples.length, height: 1, data: Float32Array.from(samples),
		}));
		const settings = ['#ff0000', '#00ff00'].map(color => ({ visible: true, color, min: 0, max: 10, opacity: 1, colormap: 'none' }));
		const outputs: Record<string, { actual: number[], expected: number[] }> = {};
		const check = (name: string, planes: ReturnType<typeof make>, options: object = {}) => {
			const width = planes[0].width;
			const image = gpu.render(planes, settings, width, 1, options);
			if (!image) { throw new Error('GPU declined ' + name); }
			ctx.canvas.width = width;
			ctx.drawImage(image, 0, 0);
			outputs[name] = {
				actual: Array.from(ctx.getImageData(0, 0, width, 1).data),
				expected: Array.from(compositeChannels(planes, settings, width, 1, options).data),
			};
		};
		const first = make([10, 0], [0, 10]);
		const next = make([0, 10], [10, 0]);
		check('first', first);
		check('next Z', next);
		check('solo', next, { soloIndex: 1 });
		check('both', next);
		check('one replaced', [next[0], first[1]]);
		settings[0].colormap = 'viridis';
		check('black point', make([0, -1, 0.0001, 10], [0, 0, 0, 0]));
		settings[0].colormap = 'none';
		check('finite endpoints', make([NaN, Infinity, -Infinity, 3.402823466e38, -3.402823466e38], Array(5).fill(NaN)),
			{ nanColor: [7, 15, 233] });
		const width = gpu.device.limits.maxTextureDimension2D + 1;
		const tooWide = make(Array(width).fill(10), Array(width).fill(0));
		const declined = gpu.render(tooWide, settings, width, 1) === null;
		await gpu.device.queue.onSubmittedWorkDone();
		gpu.dispose();
		return { errors, outputs, declined };
	});
	if (!result.outputs) { skipWhenGpuDied(result.errors[0]); }
	expect(result.outputs, result.errors.join('\n')).toBeDefined();
	for (const [name, pair] of Object.entries(result.outputs!)) {
		expect(pair.actual, name).toEqual(pair.expected);
	}
	expect(result.declined).toBe(true);
	expect(result.errors).toEqual([]);
});

test('WebGPU composites PSD-style colorize and screen stacks with strict parity', async ({ page }) => {
	const server = http.createServer((_request, response) => {
		response.setHeader('Content-Type', 'text/html');
		response.end('<!doctype html><meta charset="utf-8">');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		if (!address || typeof address === 'string') { throw new Error('Could not start WebGPU test origin'); }
		await page.goto(`http://127.0.0.1:${address.port}`);
		const bundle = buildSync({
			entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgpu-layer-compositor.ts')],
			bundle: true, write: false, format: 'iife', globalName: 'WebGpuLayerTest',
			platform: 'browser', target: 'chrome120',
		}).outputFiles[0].text;
		await page.addScriptTag({ content: bundle });
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const result = await page.evaluate(async () => {
			const Compositor = (window as any).WebGpuLayerTest.WebGPULayerCompositor;
			const compositor = new Compositor();
			const logs: string[] = [];
			compositor.setLogger((message: string) => logs.push(message));
			const common = {
				width: 2, height: 1, channels: 4, typeMax: 255,
				visible: true, opacity: 1, blendMode: 'normal',
			};
			const layers = [
				{ ...common, id: 'blue-gray', kind: 'raster', data: new Uint8Array([30, 30, 30, 255, 180, 180, 180, 128]) },
				{
					...common, id: 'blue-colorize', kind: 'adjustment', clipped: true,
					adjustment: { type: 'hue/saturation', colorizeEnabled: true, colorize: { hue: -131, saturation: 100, lightness: -20 } },
				},
				{ ...common, id: 'red-gray', kind: 'raster', data: new Uint8Array([80, 80, 80, 192, 220, 220, 220, 255]), blendMode: 'screen' },
				{
					...common, id: 'red-colorize', kind: 'adjustment', clipped: true,
					adjustment: { type: 'hue/saturation', colorizeEnabled: true, colorize: { hue: 0, saturation: 100, lightness: -30 } },
				},
			];
			const settings = {
				gpuAcceleration: true,
				normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: true },
				gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
			};
			try {
				const canvas = await compositor.render(layers, 2, 1, 1, settings, { r: 255, g: 0, b: 255 }, true);
				if (!canvas) { return { supported: false, error: 'No canvas' }; }
				// A slider can mutate adjustment objects while an asynchronous GPU
				// request is between command submission and strict CPU validation.
				// The request must retain its submission-time parameters.
				(layers[1] as any).adjustment.colorize.hue = -90;
				const queued = compositor.render(layers, 2, 1, 1, settings, { r: 255, g: 0, b: 255 }, true);
				await new Promise(resolve => setTimeout(resolve, 0));
				(layers[1] as any).adjustment.colorize.hue = -131;
				await queued;
				// A hidden raster still owns its clipped filters. Hiding the red
				// base must not attach its colorize filter to the blue base.
				layers[2].visible = false;
				await compositor.render(layers, 2, 1, 1, settings, { r: 255, g: 0, b: 255 }, true);
				layers[2].visible = true;
				await compositor.render([{
					id: 'auto', kind: 'raster', data: new Uint8Array([50, 200]),
					width: 2, height: 1, channels: 1, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal',
				}], 2, 1, 1, {
					...settings, normalization: { min: 0, max: 255, autoNormalize: true, gammaMode: false },
				}, { r: 255, g: 0, b: 255 }, true);
				await compositor.render(layers, 2, 1, 1, settings, { r: 255, g: 0, b: 255 }, true);
				const cachedUploads = compositor.pendingUpload(layers).count;
				compositor.dispose();
				const releasedUploads = compositor.pendingUpload(layers).count;
				await compositor.render(layers, 2, 1, 1, settings, { r: 255, g: 0, b: 255 }, true);
				return { supported: true, logs, cachedUploads, releasedUploads };
			} catch (error) {
				return { supported: false, error: error instanceof Error ? error.message : String(error) };
			} finally {
				compositor.dispose();
			}
		});
		skipWhenGpuDied(result.error);
		expect(result.supported, result.error).toBe(true);
		expect(result.logs, result.logs?.join('\n')).toEqual([]);
		expect(result.cachedUploads).toBe(0);
		expect(result.releasedUploads).toBeGreaterThan(0);
	} finally {
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

test('WebGPU preserves every filter, groups, masks, clipping, numeric types, and scientific modes', async ({ page }) => {
	const server = http.createServer((_request, response) => response.end('<!doctype html>'));
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		if (!address || typeof address === 'string') { throw new Error('Could not start WebGPU test origin'); }
		await page.goto(`http://127.0.0.1:${address.port}`);
		const bundle = buildSync({
			entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgpu-layer-compositor.ts')],
			bundle: true, write: false, format: 'iife', globalName: 'WebGpuLayerTest',
			platform: 'browser', target: 'chrome120',
		}).outputFiles[0].text;
		await page.addScriptTag({ content: bundle });
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const results = await page.evaluate(async () => {
			const Compositor = (window as any).WebGpuLayerTest.WebGPULayerCompositor;
			const settings = {
				gpuAcceleration: true,
				normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: true },
				gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
			};
			const adjustments = [
				{ type: 'levels', rgb: { shadowInput: 10, highlightInput: 220, midtoneInput: 1.2 } },
				{ type: 'curves', rgb: [{ input: 0, output: 0 }, { input: 100, output: 150 }, { input: 255, output: 255 }] },
				{ type: 'hue/saturation', master: { hue: 7, saturation: -4, lightness: 3 }, reds: { a: -30, b: -10, c: 20, d: 45, hue: 18, saturation: 12, lightness: -5 } },
				{ type: 'brightness/contrast', brightness: 12, contrast: -18 },
				{ type: 'exposure', exposure: 0.75, offset: -0.05, gamma: 1.3 },
				{ type: 'invert' },
				{ type: 'channel mixer', red: { red: 80, green: 20 }, green: { green: 70, blue: 30 }, blue: { red: 10, blue: 90 } },
				{ type: 'color balance', shadows: { cyanRed: -15 }, midtones: { magentaGreen: 20 }, highlights: { yellowBlue: -10 }, preserveLuminosity: true },
				{ type: 'black & white', reds: 35, yellows: 70, greens: 30, cyans: 55, blues: 15, magentas: 90 },
				{ type: 'threshold', level: 100 },
				{ type: 'posterize', levels: 5 },
				{ type: 'gradient map', reverse: true, stops: [
					{ position: 0, color: { r: 10, g: 20, b: 30 } },
					{ position: 1, color: { r: 250, g: 220, b: 180 } },
				] },
			];
			const output: any[] = [];
			for (let index = 0; index < adjustments.length; index++) {
				const compositor = new Compositor();
				const layers = [
					{
						id: `base-${index}`, kind: 'raster',
						data: new Uint8Array([64, 128, 192, 255, 192, 64, 128, 192, 24, 220, 96, 128, 240, 96, 16, 64]),
						width: 2, height: 2, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal',
					},
					{
						id: `filter-${index}`, kind: 'adjustment', adjustment: adjustments[index], clipped: true,
						width: 2, height: 2, channels: 4, typeMax: 255, visible: true, opacity: 0.83, blendMode: 'normal',
						rasterMask: { data: new Uint8Array([255, 128, 64, 192]), width: 2, height: 2, channels: 1, typeMax: 255 },
					},
				];
				try {
					await compositor.render(layers, 2, 2, 1, settings, { r: 255, g: 0, b: 255 }, true);
					output.push({ name: adjustments[index].type, ok: true });
				} catch (error) {
					output.push({ name: adjustments[index].type, ok: false, error: error instanceof Error ? error.message : String(error) });
				} finally { compositor.dispose(); }
			}
			const complex = new Compositor();
			const complexLayers = [
				{
					id: 'background', kind: 'raster', data: new Uint16Array([1000, 2000, 3000, 65535, 4000, 5000, 6000, 65535]),
					width: 2, height: 1, channels: 4, typeMax: 65535, visible: true, opacity: 1, blendMode: 'normal',
				},
				{
					id: 'group', kind: 'group', width: 2, height: 1, channels: 4, typeMax: 65535,
					visible: true, opacity: 0.7, blendMode: 'screen', offsetX: 0, offsetY: 0,
					rasterMask: { data: new Uint8Array([255, 128]), width: 2, height: 1, channels: 1, typeMax: 255 },
				},
				{
					id: 'child', parentId: 'group', kind: 'raster', data: new Float32Array([0.2, 0.4, 0.7, 1, 0.8, 0.1, 0.3, 0.5]),
					width: 2, height: 1, channels: 4, typeMax: 1, isFloat: true, visible: true, opacity: 1, blendMode: 'normal',
				},
				{
					id: 'child-invert', parentId: 'group', kind: 'adjustment', adjustment: { type: 'invert' }, clipped: true,
					width: 2, height: 1, channels: 4, typeMax: 1, visible: true, opacity: 0.2, blendMode: 'normal',
				},
			];
			try {
				await complex.render(complexLayers, 2, 1, 1, { ...settings, normalization: { ...settings.normalization, max: 65535 } }, { r: 255, g: 0, b: 255 }, true);
				output.push({ name: 'nested-group-numeric-mask', ok: true });
			} catch (error) {
				output.push({ name: 'nested-group-numeric-mask', ok: false, error: error instanceof Error ? error.message : String(error) });
			} finally { complex.dispose(); }
			for (const mode of ['add', 'subtract', 'raw-difference', 'raw-multiply', 'divide', 'min', 'max', 'average', 'mask']) {
				const compositor = new Compositor();
				const layers = [
					{ id: 'science-base', kind: 'raster', data: new Float32Array([10, 20]), width: 2, height: 1, channels: 1, typeMax: 100, isFloat: true, visible: true, opacity: 1, blendMode: 'normal' },
					{ id: `science-${mode}`, kind: 'raster', data: new Float32Array([2, 5]), width: 2, height: 1, channels: 1, typeMax: 100, isFloat: true, visible: true, opacity: 0.6, blendMode: mode, maskCondition: { op: 'gt', threshold: 3 } },
				];
				try {
					await compositor.render(layers, 2, 1, 1, { ...settings, normalization: { ...settings.normalization, max: 100 } }, { r: 255, g: 0, b: 255 }, true);
					output.push({ name: mode, ok: true });
				} catch (error) {
					output.push({ name: mode, ok: false, error: error instanceof Error ? error.message : String(error) });
				} finally { compositor.dispose(); }
			}
			for (const mode of ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference', 'exclusion']) {
				const compositor = new Compositor();
				const layers = [
					{ id: 'common-base', kind: 'raster', data: new Uint8Array([30, 120, 220, 192, 220, 80, 20, 255]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' },
					{ id: `common-${mode}`, kind: 'raster', data: new Uint8Array([200, 40, 100, 128, 40, 180, 230, 96]), width: 2, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 0.7, blendMode: mode },
				];
				try {
					await compositor.render(layers, 2, 1, 1, settings, { r: 255, g: 0, b: 255 }, true);
					output.push({ name: `common-${mode}`, ok: true });
				} catch (error) {
					output.push({ name: `common-${mode}`, ok: false, error: error instanceof Error ? error.message : String(error) });
				} finally { compositor.dispose(); }
			}
			const nan = new Compositor();
			try {
				await nan.render([
					{ id: 'nan-background', kind: 'raster', data: new Float32Array([0.2, 0.4]), width: 2, height: 1, channels: 1, typeMax: 1, isFloat: true, visible: true, opacity: 1, blendMode: 'normal' },
					{ id: 'nan-top', kind: 'raster', data: new Float32Array([Number.NaN, 0.8]), width: 2, height: 1, channels: 1, typeMax: 1, isFloat: true, visible: true, opacity: 1, blendMode: 'normal' },
				], 2, 1, 1, { ...settings, normalization: { ...settings.normalization, max: 1 } }, { r: 255, g: 0, b: 255 }, true);
				output.push({ name: 'nan-propagation-and-display', ok: true });
			} catch (error) {
				output.push({ name: 'nan-propagation-and-display', ok: false, error: error instanceof Error ? error.message : String(error) });
			} finally { nan.dispose(); }
			const labels = new Compositor(), labelSettings = { ...settings, displayColormap: 'labels' };
			const labelLayer = (data: Uint8Array | Uint16Array, typeMax: number) => [
				{ id: 'labels', kind: 'raster', data, width: 4, height: 1, channels: 1, typeMax, visible: true, opacity: 1, blendMode: 'normal' },
			];
			try {
				await labels.render(labelLayer(new Uint8Array([0, 3, 100, 255]), 255), 4, 1, 1, labelSettings, { r: 255, g: 0, b: 255 }, true);
				const large = labels.unsupportedReason(labelLayer(new Uint16Array([0, 3, 255, 40000]), 65535), labelSettings, 4, 1);
				output.push({ name: 'label-colors', ok: !!large, error: 'large label numbers need 32-bit surfaces' });
			} catch (error) {
				output.push({ name: 'label-colors', ok: false, error: error instanceof Error ? error.message : String(error) });
			} finally { labels.dispose(); }
			return output;
		});
		for (const result of results) { skipWhenGpuDied(result.error); }
		for (const result of results) { expect(result.ok, `${result.name}: ${result.error || 'failed'}`).toBe(true); }
	} finally {
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

test('WebGPU adjustments and blend modes give what Photoshop gives', async ({ page }) => {
	const server = http.createServer((_request, response) => {
		response.setHeader('Content-Type', 'text/html');
		response.end('<!doctype html><meta charset="utf-8">');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const error = await expectPhotoshopResults(page, 'webgpu-layer-compositor', 'WebGPULayerCompositor');
		skipWhenGpuDied(error);
		expect(error).toBeUndefined();
	} finally { server.close(); }
});

test('WebGPU composites groups like the TypeScript compositor', async ({ page }) => {
	const server = http.createServer((_request, response) => {
		response.setHeader('Content-Type', 'text/html');
		response.end('<!doctype html><meta charset="utf-8">');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const error = await expectGroupParity(page, 'webgpu-layer-compositor', 'WebGPULayerCompositor');
		skipWhenGpuDied(error);
		expect(error).toBeUndefined();
	} finally { server.close(); }
});

test('WebGPU blends GIMP layers as GIMP does', async ({ page }) => {
	const server = http.createServer((_request, response) => {
		response.setHeader('Content-Type', 'text/html');
		response.end('<!doctype html><meta charset="utf-8">');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const error = await expectGimpResults(page, 'webgpu-layer-compositor', 'WebGPULayerCompositor');
		skipWhenGpuDied(error);
		expect(error).toBeUndefined();
	} finally { server.close(); }
});

test('WebGPU renders a native 5000×5000 byte document within the interactive backend budget', async ({ page }) => {
	test.setTimeout(30_000 * performanceScale);
	const server = http.createServer((_request, response) => response.end('<!doctype html>'));
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		if (!address || typeof address === 'string') { throw new Error('Could not start WebGPU test origin'); }
		await page.goto(`http://127.0.0.1:${address.port}`);
		const bundle = buildSync({
			entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgpu-layer-compositor.ts')],
			bundle: true, write: false, format: 'iife', globalName: 'WebGpuLayerTest',
			platform: 'browser', target: 'chrome120',
		}).outputFiles[0].text;
		await page.addScriptTag({ content: bundle });
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const result = await page.evaluate(async () => {
			const Compositor = (window as any).WebGpuLayerTest.WebGPULayerCompositor;
			const compositor = new Compositor();
			const size = 5000;
			const data = new Uint8Array(size * size * 4);
			data.fill(96);
			for (let alpha = 3; alpha < data.length; alpha += 4) { data[alpha] = 255; }
			const started = performance.now();
			try {
				const layers = [{
					id: '5k', kind: 'raster', data,
					width: size, height: size, channels: 4, typeMax: 255,
					visible: true, opacity: 1, blendMode: 'normal',
				}];
				const settings = {
					gpuAcceleration: true,
					normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: true },
					gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
				};
				const pendingBefore = compositor.pendingUpload(layers);
				const cold = await compositor.renderWithMetrics(
					layers, size, size, 1, settings, { r: 255, g: 0, b: 255 }, true,
				);
				await compositor.renderWithMetrics(
					layers, size, size, 768 / size, settings, { r: 255, g: 0, b: 255 }, true,
				);
				const reused = await compositor.renderWithMetrics(
					layers, size, size, 1, settings, { r: 255, g: 0, b: 255 }, true,
				);
				return {
					ok: true, duration: performance.now() - started,
					cold: cold.timing, reused: reused.timing,
					pendingBefore, pendingAfter: compositor.pendingUpload(layers),
				};
			} catch (error) {
				return { ok: false, duration: performance.now() - started, error: error instanceof Error ? error.message : String(error) };
			} finally { compositor.dispose(); }
		});
		skipWhenGpuDied(result.error);
		expect(result.ok, result.error).toBe(true);
		expect(result.duration).toBeLessThan(10_000 * performanceScale);
		expect(result.reused?.surfaceCacheHit).toBe(true);
		expect(result.reused?.compositionCacheHit).toBe(true);
		expect(result.reused?.surfaceAllocationBytes).toBe(0);
		expect(result.reused?.uploadCount).toBe(0);
		expect(result.pendingBefore?.count).toBe(1);
		expect(result.pendingAfter?.count).toBe(0);
		test.info().annotations.push({
			type: 'performance',
			description: `5000×5000 cold: ${result.cold?.renderMs.toFixed(1)}ms, reused after preview: ${result.reused?.renderMs.toFixed(1)}ms`,
		});
	} finally {
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

test('WebGPU uploads large layers in bands and keeps every row', async ({ page }) => {
	const server = http.createServer((_request, response) => response.end('<!doctype html>'));
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		if (!address || typeof address === 'string') { throw new Error('Could not start WebGPU test origin'); }
		await page.goto(`http://127.0.0.1:${address.port}`);
		const bundle = buildSync({
			entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgpu-layer-compositor.ts')],
			bundle: true, write: false, format: 'iife', globalName: 'WebGpuLayerTest',
			platform: 'browser', target: 'chrome120',
		}).outputFiles[0].text;
		await page.addScriptTag({ content: bundle });
		test.skip(!(await hasWebGpuAdapter(page)), 'This runner exposes no WebGPU adapter');
		const result = await page.evaluate(async () => {
			const Compositor = (window as any).WebGpuLayerTest.WebGPULayerCompositor;
			const compositor = new Compositor();
			// 17.6 MB of RGBA bytes and a 3-channel copy expanded to the same
			// size: three 8 MB bands each, so band seams fall at rows 1906 and 3812.
			const width = 1100, height = 4000;
			const rgba = new Uint8Array(width * height * 4), rgb = new Uint8Array(width * height * 3);
			for (let row = 0; row < height; row++) {
				for (let column = 0; column < width; column++) {
					const pixel = row * width + column, value = (row * 7 + column) & 255;
					rgba.set([value, 255 - value, row & 255, 255], pixel * 4);
					rgb.set([row & 255, value, 255 - value], pixel * 3);
				}
			}
			const settings = {
				gpuAcceleration: true,
				normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: true },
				gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
			};
			const rows = [0, 1905, 1906, 3811, 3812, height - 1];
			const read = async (layers: unknown[]): Promise<number[][]> => {
				const { canvas, display } = await compositor.renderWithMetrics(
					layers, width, height, 1, settings, { r: 255, g: 0, b: 255 }, true,
				);
				const copy = document.createElement('canvas');
				copy.width = width; copy.height = height;
				const context = copy.getContext('2d') as CanvasRenderingContext2D;
				context.drawImage(canvas, 0, 0);
				compositor.releaseDisplay(display);
				return rows.map(row => Array.from(context.getImageData(5, row, 1, 1).data));
			};
			try {
				const base = { width, height, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' };
				const four = await read([{ ...base, id: 'rgba', kind: 'raster', data: rgba, channels: 4 }]);
				const three = await read([{ ...base, id: 'rgb', kind: 'raster', data: rgb, channels: 3 }]);
				const expected = (row: number) => { const value = (row * 7 + 5) & 255; return [value, 255 - value, row & 255, 255]; };
				const expectedRgb = (row: number) => { const value = (row * 7 + 5) & 255; return [row & 255, value, 255 - value, 255]; };
				return { ok: true, four, three, expectedFour: rows.map(expected), expectedThree: rows.map(expectedRgb) };
			} catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			} finally { compositor.dispose(); }
		});
		skipWhenGpuDied(result.error);
		expect(result.ok, result.error).toBe(true);
		expect(result.four).toEqual(result.expectedFour);
		expect(result.three).toEqual(result.expectedThree);
	} finally {
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
});

test('WebGPU availability waits for pipelines and completed work, and reset releases stale devices', async ({ page }) => {
	const bundle = buildSync({ entryPoints: [path.join(__dirname, '../../media/modules/webgpu-layer-compositor.ts')], bundle: true,
		write: false, format: 'iife', globalName: 'LifecycleTest', platform: 'browser' }).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const result = await page.evaluate(async () => {
		let release: () => void = () => {};
		let gate = new Promise<void>(resolve => { release = resolve; });
		let failSubmission = false;
		const devices: any[] = [];
		const makeDevice = () => {
			const device = { destroyed: false, destroy() { this.destroyed = true; }, lost: new Promise(() => {}), addEventListener() {},
				pushErrorScope() {}, popErrorScope: async () => null,
				queue: { writeTexture() {}, submit() {}, async onSubmittedWorkDone() { if (failSubmission) { throw new Error('submission failed'); } } },
				createTexture: () => ({ destroy() {}, createView: () => ({}) }), createCommandEncoder: () => ({ finish: () => ({}), beginRenderPass: () => ({ end() {} }) }) };
			devices.push(device); return device;
		};
		let requestGate = Promise.resolve();
		Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
			requestAdapter: async () => ({ requestDevice: async () => { const device = makeDevice(); await requestGate; return device; } }),
			getPreferredCanvasFormat: () => 'rgba8unorm',
		} });
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (type: string, ...args: any[]) {
			return type === 'webgpu' ? { configure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) } : original.call(this, type as any, ...args);
		} as any;
		const C = (window as any).LifecycleTest.WebGPULayerCompositor;
		const compositor = new C();
		compositor.createPipelines = async () => { await gate; return [{}, {}]; };
		compositor.createPipeline = compositor.createReductionPipeline = async () => { await gate; return {}; };
		let settled = 0;
		const first = compositor.isAvailable().then((value: boolean) => { settled++; return value; });
		await new Promise(resolve => setTimeout(resolve, 0));
		const second = compositor.isAvailable().then((value: boolean) => { settled++; return value; });
		await new Promise(resolve => setTimeout(resolve, 0));
		const settledBeforePipelines = settled;
		release(); const concurrent = await Promise.all([first, second]);
		compositor.dispose(); failSubmission = true;
		const failed = await compositor.isAvailable();
		const failedDeviceDestroyed = devices[devices.length - 1].destroyed;
		failSubmission = false; compositor.retry();
		const recovered = await compositor.isAvailable(); compositor.dispose();
		requestGate = new Promise<void>(resolve => { release = resolve; });
		const stale = compositor.isAvailable(); await new Promise(resolve => setTimeout(resolve, 0));
		const staleDevice = devices[devices.length - 1]; compositor.dispose();
		requestGate = Promise.resolve(); const current = await compositor.isAvailable();
		release(); const staleResult = await stale;
		const currentSurvived = compositor.device === devices[devices.length - 1] && !compositor.device.destroyed;
		compositor.dispose();
		return { settledBeforePipelines, concurrent, failed, failedDeviceDestroyed, recovered, current, staleResult, staleDestroyed: staleDevice.destroyed, currentSurvived };
	});
	expect(result).toEqual({ settledBeforePipelines: 0, concurrent: [true, true], failed: false, failedDeviceDestroyed: true,
		recovered: true, current: true, staleResult: false, staleDestroyed: true, currentSurvived: true });
});
