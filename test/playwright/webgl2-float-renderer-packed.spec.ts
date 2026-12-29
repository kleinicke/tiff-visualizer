import { test, expect } from '@playwright/test';
import { buildSync } from 'esbuild';
import path from 'path';

// Three-channel images are uploaded as a one-channel texture three texels wide
// per pixel, because the GPU expands RGB to RGBA during an ordinary upload.
// The packed layout must draw exactly what the RGB texture draws. The RGB path
// is forced by reporting a MAX_TEXTURE_SIZE too small for the packed width
// (but large enough for the image), which is the renderer's own fallback rule.
// Too wide for the packed layout, the samples go back to back into a
// four-channel texture (linear layout), which must draw the same too, both
// for an exact texture shape and for one with a padded last row.
test('packed and linear RGB textures render identically to RGB textures', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgl2-float-renderer.ts')],
		bundle: true,
		write: false,
		format: 'iife',
		globalName: 'FloatRendererTest',
		platform: 'browser',
		target: 'chrome100',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const results = await page.evaluate(() => {
		const Renderer = (window as any).FloatRendererTest.WebGL2FloatRenderer;
		const output: { label: string; layouts: string[]; differences: number }[] = [];
		// Keep one context per layout. Creating 72 contexts here repeatedly
		// compiles the same shaders and can evict other canvases on the page.
		const target = () => ({ renderer: new Renderer(), canvas: document.createElement('canvas') });
		const targets = { packed: target(), linear: target(), rgb: target() };
		for (const [width, height] of [[37, 23], [40, 20]]) {
			const pixels = width * height;
			const make = (Carrier: any, scale: number) => {
				const data = new Carrier(pixels * 3);
				for (let i = 0; i < data.length; i++) { data[i] = ((i * 37) % 251) * scale; }
				return data;
			};
			const floats = make(Float32Array, 0.01);
			floats[5] = NaN;
			floats[3 * 40 + 1] = Infinity;
			const cases = [
				{ name: 'rgb8', data: make(Uint8Array, 1), isFloat: false, typeMax: 255, min: 0, max: 250 },
				{ name: 'rgb16', data: make(Uint16Array, 257), isFloat: false, typeMax: 65535, min: 0, max: 64250 },
				{ name: 'rgb32f', data: floats, isFloat: true, typeMax: 1, min: 0, max: 2.5 },
			];
			const proto = WebGL2RenderingContext.prototype as any;
			const original = proto.getParameter;
			const draw = (params: any, layout: 'packed' | 'linear' | 'rgb') => {
				proto.getParameter = function (this: WebGL2RenderingContext, name: number) {
					return layout !== 'packed' && name === this.MAX_TEXTURE_SIZE ? width * 2 : original.call(this, name);
				};
				try {
					const { renderer, canvas } = targets[layout];
					renderer.allowLinearRgb = layout !== 'rgb';
					if (!renderer.render(canvas, params)) { throw new Error(`render failed for ${params.label}`); }
					const copy = document.createElement('canvas');
					copy.width = width; copy.height = height;
					const context = copy.getContext('2d')!;
					context.drawImage(canvas, 0, 0);
					const taken = renderer.texturePacked ? 'packed' : renderer.textureLinear ? 'linear' : 'rgb';
					return { taken, pixels: Array.from(context.getImageData(0, 0, width, height).data) };
				} finally {
					proto.getParameter = original;
				}
			};
			for (const item of cases) {
				for (const rgbAs24BitGrayscale of [false, true]) {
					// Packed depth uses the combined 24-bit value. A single
					// channel's range clips nearly the whole reference to white.
					const max = rgbAs24BitGrayscale ? 0xffffff : item.max;
					const typeMax = rgbAs24BitGrayscale ? 0xffffff : item.typeMax;
					const data = rgbAs24BitGrayscale && item.isFloat ? floats.map((v: number) => v * 100) : item.data;
					for (const flipY of [false, true]) {
						const params = {
							label: `${width}x${height} ${item.name} rgb24=${rgbAs24BitGrayscale} flip=${flipY}`,
							// A fresh array keeps every upload under test, even on a settings change.
							data: data.slice(), width, height, channels: 3, isFloat: item.isFloat,
							min: item.min, max, typeMax, flipY,
							nanColor: { r: 255, g: 0, b: 255 },
							settings: {
								normalization: { min: item.min, max, autoNormalize: false, gammaMode: false },
								gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, rgbAs24BitGrayscale,
								displayColormap: 'none',
							},
						};
						const packed = draw(params, 'packed');
						const linear = draw(params, 'linear');
						const rgb = draw(params, 'rgb');
						if (new Set(rgb.pixels).size < 20) { throw new Error(`flat reference for ${params.label}`); }
						let differences = 0;
						for (let i = 0; i < rgb.pixels.length; i++) {
							if (packed.pixels[i] !== rgb.pixels[i] || linear.pixels[i] !== rgb.pixels[i]) { differences++; }
						}
						output.push({ label: params.label, layouts: [packed.taken, linear.taken, rgb.taken], differences });
					}
				}
			}
		}
		for (const { renderer } of Object.values(targets)) { renderer.dispose(); }
		return output;
	});
	for (const result of results) {
		expect(result.layouts, `${result.label}: layouts taken`).toEqual(['packed', 'linear', 'rgb']);
		expect(result.differences, `${result.label}: differing bytes`).toBe(0);
	}
});

// WhiteIsZero and MONOCHROME1 images are subtracted in the shader. That must
// draw what the mirrored copy draws, and a new range must not upload again.
test('mirroring in the shader draws the same as a mirrored copy, from one upload', async ({ page }) => {
	const bundle = buildSync({
		stdin: {
			contents: `export * from './media/modules/webgl2-float-renderer.ts'; export * from './media/modules/white-is-zero.ts';`,
			resolveDir: path.join(__dirname, '..', '..'),
		},
		bundle: true,
		write: false,
		format: 'iife',
		globalName: 'FloatRendererTest',
		platform: 'browser',
		target: 'chrome100',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const results = await page.evaluate(() => {
		const { WebGL2FloatRenderer, mirrorDisplay, mirrorSamples } = (window as any).FloatRendererTest;
		const [width, height] = [64, 48];
		const fill = (Carrier: any, scale: number, offset = 0) =>
			new Carrier(width * height).map((_: number, i: number) => ((i * 37) % 251) * scale + offset);
		const floats = fill(Float32Array, 0.004);
		floats[5] = NaN;
		floats[9] = Infinity;
		const cases = [
			{ name: 'uint8', data: fill(Uint8Array, 1), isFloat: false, typeMin: 0, typeMax: 255, nodata: 37 },
			{ name: 'uint16', data: fill(Uint16Array, 261), isFloat: false, typeMin: 0, typeMax: 65535, nodata: 9657 },
			{ name: 'int16', data: fill(Float32Array, 130, -16000), isFloat: false, typeMin: -32768, typeMax: 32767, nodata: -16000 },
			{ name: 'float', data: floats, isFloat: true, typeMin: 0, typeMax: 1, nodata: undefined },
		];
		return cases.map(item => {
			const pivot = item.typeMin + item.typeMax;
			const span = item.typeMax - item.typeMin;
			const renderer = new WebGL2FloatRenderer();
			const canvas = document.createElement('canvas');
			const referenceRenderer = new WebGL2FloatRenderer();
			const reference = document.createElement('canvas');
			let differences = 0;
			let distinct = 0;
			const textures = new Set();
			for (const [low, high] of [[0, 1], [0.1, 0.8], [0.3, 0.6]]) {
				const { settings } = mirrorDisplay({
					isFloat: item.isFloat, pivot, stats: null,
					settings: {
						normalization: { min: item.typeMin + low * span, max: item.typeMin + high * span, autoNormalize: false, gammaMode: false },
						gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: 'none',
					},
				});
				const params = {
					width, height, channels: 1, isFloat: item.isFloat, settings,
					min: item.typeMin, max: item.typeMax, typeMin: item.typeMin, typeMax: item.typeMax,
					nanColor: { r: 255, g: 0, b: 255 },
				};
				const read = (target: HTMLCanvasElement) => {
					const copy = document.createElement('canvas');
					copy.width = width; copy.height = height;
					const context = copy.getContext('2d')!;
					context.drawImage(target, 0, 0);
					return context.getImageData(0, 0, width, height).data;
				};
				if (!renderer.render(canvas, { ...params, data: item.data, nodataValue: item.nodata, mirrorPivot: pivot })) { throw new Error('render failed'); }
				textures.add(renderer.texture);
				const shader = read(canvas);
				if (!referenceRenderer.render(reference, {
					...params, data: mirrorSamples(item.data, 1, pivot),
					nodataValue: item.nodata === undefined ? undefined : pivot - item.nodata,
				})) { throw new Error('reference failed'); }
				const copied = read(reference);
				differences += shader.filter((value, i) => value !== copied[i]).length;
				distinct = Math.max(distinct, new Set(shader).size);
			}
			renderer.dispose();
			referenceRenderer.dispose();
			return { name: item.name, differences, uploads: textures.size, varied: distinct > 20 };
		});
	});
	expect(results).toEqual(['uint8', 'uint16', 'int16', 'float'].map(name => ({ name, differences: 0, uploads: 1, varied: true })));
});

// Which decoded layouts take the GPU path. Integer-domain samples held in a
// Float32Array (NPY/FITS/DICOM i16/i32/u32) must not fall back to the CPU
// renderer; layouts the shader cannot draw must keep doing so.
test('canRender accepts integer-domain Float32 carriers and declines unsupported layouts', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgl2-float-renderer.ts')],
		bundle: true,
		write: false,
		format: 'iife',
		globalName: 'FloatRendererTest',
		platform: 'browser',
		target: 'chrome100',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const results = await page.evaluate(() => {
		const renderer = new (window as any).FloatRendererTest.WebGL2FloatRenderer();
		const base = { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false }, gamma: { in: 1, out: 1 }, displayColormap: 'none' };
		const gamma = { ...base, normalization: { ...base.normalization, gammaMode: true }, gamma: { in: 1.8, out: 2.2 } };
		const ask = (Carrier: any, channels: number, isFloat: boolean, settings: any = base) =>
			renderer.canRender({ data: new Carrier(4 * channels), width: 2, height: 2, channels, isFloat, settings });
		const canvas = document.createElement('canvas');
		if (!renderer.render(canvas, {
			data: new Float32Array([-32768, 0, 32767]), width: 3, height: 1, channels: 1, isFloat: false,
			typeMin: -32768, typeMax: 32767, min: -32768, max: 32767, nanColor: { r: 255, g: 0, b: 255 },
			settings: { ...gamma, gamma: { in: 1, out: 2.2 } },
		})) { throw new Error('signed gamma render failed'); }
		const ctx = document.createElement('canvas').getContext('2d')!;
		ctx.drawImage(canvas, 0, 0);
		const pixels = ctx.getImageData(0, 0, 3, 1).data;
		return {
			signedGamma: [pixels[0], pixels[4], pixels[8]],
			f32Float: ask(Float32Array, 1, true),
			f32IntDomain1: ask(Float32Array, 1, false),
			f32IntDomain3: ask(Float32Array, 3, false),
			f32IntDomain4: ask(Float32Array, 4, false),
			f32IntDomain2: ask(Float32Array, 2, false),
			f32IntDomain5: ask(Float32Array, 5, false),
			f32IntDomainGamma: ask(Float32Array, 1, false, gamma),
			f32FloatGamma: ask(Float32Array, 1, true, gamma),
			u8: ask(Uint8Array, 1, false),
			u16: ask(Uint16Array, 3, false),
			i16Carrier: ask(Int16Array, 1, false),
			f64Carrier: ask(Float64Array, 1, true),
			gpuOff: ask(Float32Array, 1, false, { ...base, gpuAcceleration: false }),
		};
	});
	expect(results).toEqual({
		signedGamma: [0, 186, 255],
		f32Float: true, f32IntDomain1: true, f32IntDomain3: true, f32IntDomain4: true,
		f32IntDomain2: false, f32IntDomain5: false, f32IntDomainGamma: true, f32FloatGamma: true,
		u8: true, u16: true, i16Carrier: false, f64Carrier: false, gpuOff: false,
	});
});

test('RGB24 maps 8-bit, 16-bit and float views into the same depth range', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgl2-float-renderer.ts')],
		bundle: true, write: false, format: 'iife', globalName: 'Rgb24Test', platform: 'browser',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const frames = await page.evaluate(() => {
		const Renderer = (window as any).Rgb24Test.WebGL2FloatRenderer;
		return [Uint8Array, Uint16Array, Float32Array].map(Carrier => {
			const scale = Carrier === Uint16Array ? 257 : 1;
			const data = new Carrier(32).subarray(5, 14);
			data.set(Carrier === Float32Array ? [-10, 0, 0, 127.5, 0, 0, 255, 255, 300]
				: [0, 0, 0, 128, 0, 0, 255, 255, 255].map(v => v * scale));
			const renderer = new Renderer();
			const canvas = document.createElement('canvas');
			const settings = {
				normalization: { autoNormalize: false, gammaMode: true },
				gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, rgbAs24BitGrayscale: true,
			};
			if (!renderer.render(canvas, {
				data, width: 3, height: 1, channels: 3, isFloat: Carrier === Float32Array,
				min: 0, max: 0xffffff, typeMax: 0xffffff, settings, nanColor: { r: 255, g: 0, b: 255 },
			})) { throw new Error('RGB24 render failed'); }
			const context = document.createElement('canvas').getContext('2d')!;
			context.drawImage(canvas, 0, 0);
			return Array.from(context.getImageData(0, 0, 3, 1).data);
		});
	});
	for (const pixels of frames) {
		expect(pixels).toEqual([0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
	}
});

test('packed RGBE is pixel-identical to float RGB before and after settings changes', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgl2-float-renderer.ts')],
		bundle: true, write: false, format: 'iife', globalName: 'HdrTest', platform: 'browser',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const differences = await page.evaluate(() => {
		const Renderer = (window as any).HdrTest.WebGL2FloatRenderer;
		const width = 257, height = 13;
		const rgbe = new Uint8Array(width * height * 4);
		const floats = new Float32Array(width * height * 3);
		const scales = Float32Array.from({ length: 256 }, (_, e) => e ? 2 ** (e - 128) / 255 : 0);
		for (let i = 0; i < width * height; i++) {
			const e = i < 256 ? i : 121 + i % 12;
			rgbe.set([i * 13 + 19, i * 31, 255 - i, e], i * 4);
			for (let c = 0; c < 3; c++) floats[i * 3 + c] = rgbe[i * 4 + c] * scales[e];
		}
		const makeRenderer = (data: Uint8Array | Float32Array, rgbeScales?: Float32Array) => {
			const renderer = new Renderer();
			const canvas = document.createElement('canvas');
			const copy = document.createElement('canvas');
			copy.width = width; copy.height = height;
			const ctx = copy.getContext('2d')!;
			return (gamma: number, flipY: boolean) => {
				const params = {
					data, width, height, channels: 3, isFloat: true, rgbeScales, flipY,
					min: 0, max: 1, typeMax: 1, nanColor: { r: 255, g: 0, b: 255 },
					settings: {
						normalization: { autoNormalize: false, gammaMode: true },
						gamma: { in: 1, out: gamma }, brightness: { offset: 0 },
					},
				};
				if (!renderer.canRender(params) || !renderer.render(canvas, params)) throw new Error('HDR upload failed');
				ctx.drawImage(canvas, 0, 0);
				return ctx.getImageData(0, 0, width, height).data;
			};
		};
		const packed = makeRenderer(rgbe, scales);
		const reference = makeRenderer(floats);
		return [1, 2.2, 0.6].map(gamma => {
			const expected = reference(gamma, gamma !== 1);
			const actual = packed(gamma, gamma !== 1);
			if (!expected.some((v, i) => i % 4 !== 3 && v > 0 && v < 255)) throw new Error('Blank reference');
			return actual.reduce((n, v, i) => n + Number(v !== expected[i]), 0);
		});
	});
	expect(differences).toEqual([0, 0, 0]);
});

test('gamma changes preserve RGBA coverage and leave non-alpha fourth samples opaque', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgl2-float-renderer.ts')],
		bundle: true, write: false, format: 'iife', globalName: 'AlphaTest', platform: 'browser',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const frames = await page.evaluate(() => {
		const Renderer = (window as any).AlphaTest.WebGL2FloatRenderer;
		return [Uint8Array, Uint16Array, Float32Array].flatMap(Carrier => {
			const typeMax = Carrier === Uint16Array ? 65535 : Carrier === Uint8Array ? 255 : 1;
			const data = new Carrier([0, 128, 255].flatMap(a => [1, 0, 0, a / 255].map(n => n * typeMax)));
			const renderer = new Renderer();
			const canvas = document.createElement('canvas');
			return [typeMax, undefined].map(alphaMax => {
				if (!renderer.render(canvas, {
					data, width: 3, height: 1, channels: 4, isFloat: Carrier === Float32Array,
					min: 0, max: typeMax, typeMax, alphaMax, nanColor: { r: 255, g: 0, b: 255 },
					settings: { normalization: { gammaMode: true }, gamma: { in: 1, out: 2.2 } },
				})) { throw new Error('RGBA render failed'); }
				const context = document.createElement('canvas').getContext('2d')!;
				context.drawImage(canvas, 0, 0);
				const bytes = context.getImageData(0, 0, 3, 1).data;
				return [bytes[3], bytes[7], bytes[11]];
			});
		});
	});
	for (let i = 0; i < frames.length; i++) expect(frames[i]).toEqual(i % 2 ? [255, 255, 255] : [0, 128, 255]);
});

test('upload checks poll without blocking, release fences and recover from GPU errors', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'webgl2-float-renderer.ts')],
		bundle: true, write: false, format: 'iife', globalName: 'UploadTest', platform: 'browser',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	const results = await page.evaluate(async () => {
		const api = (window as any).UploadTest;
		const output = [];
		for (const mode of ['busy', 'disposed', 'unavailable', 'failed', 'success']) {
			const renderer = new api.WebGL2FloatRenderer();
			const canvas = document.createElement('canvas');
			const gl = canvas.getContext('webgl2')!;
			const events: string[] = [];
			const release = gl.deleteSync.bind(gl);
			let polls = 0;
			gl.clientWaitSync = (_fence, flags, timeout) => {
				events.push(`poll ${flags} ${timeout}`);
				if (mode === 'failed') { return gl.WAIT_FAILED; }
				return ++polls < 3 ? gl.TIMEOUT_EXPIRED : gl.CONDITION_SATISFIED;
			};
			gl.deleteSync = fence => { events.push('release'); release(fence); };
			if (mode === 'unavailable') { gl.fenceSync = () => null; }
			api.setWebGLLateFailureHandler(() => events.push('fallback'));
			const params = {
				data: Float32Array.of(0, 1), width: 2, height: 1, channels: 1, isFloat: true,
				min: 0, max: 1, typeMax: 1, nanColor: { r: 255, g: 0, b: 0 },
				settings: { normalization: { min: 0, max: 1 }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } },
			};
			if (!renderer.render(canvas, params)) { throw new Error('render failed'); }
			gl.getError = () => { events.push('check'); return mode === 'success' ? gl.NO_ERROR : gl.OUT_OF_MEMORY; };
			if (mode === 'disposed') { renderer.dispose(); }
			for (let i = 0; i < 100 && !events.includes(mode === 'disposed' ? 'release' : 'check'); i++) {
				await new Promise(resolve => setTimeout(resolve, 10));
			}
			output.push({ mode, events, disabled: renderer.failed });
			renderer.dispose();
		}
		return output;
	});
	const polled = ['poll 0 0', 'poll 0 0', 'poll 0 0', 'release', 'check'];
	expect(results).toEqual([
		{ mode: 'busy', events: [...polled, 'fallback'], disabled: true },
		{ mode: 'disposed', events: ['release'], disabled: false },
		{ mode: 'unavailable', events: ['check', 'fallback'], disabled: true },
		{ mode: 'failed', events: ['poll 0 0', 'release', 'check', 'fallback'], disabled: true },
		{ mode: 'success', events: polled, disabled: false },
	]);
});

test('two-tone detection waits for the current GPU paint and drops stale reads', async ({ page }) => {
	const bundle = buildSync({
		entryPoints: [path.join(__dirname, '..', '..', 'media', 'modules', 'two-tone-downscale.ts')],
		bundle: true, write: false, format: 'iife', globalName: 'ToneTest', platform: 'browser',
	}).outputFiles[0].text;
	await page.addScriptTag({ content: bundle });
	await page.evaluate(() => {
		const watcher = new (window as any).ToneTest.TwoToneDownscale();
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 256;
		canvas.style.cssText = 'width:16px;height:16px';
		document.body.appendChild(canvas);
		const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true })!;
		gl.clearColor(1, 1, 1, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
		const state = (window as any).tone = { polls: 0, reads: 0, released: 0, ready: false };
		const read = gl.readPixels.bind(gl);
		const release = gl.deleteSync.bind(gl);
		gl.clientWaitSync = () => {
			state.polls++;
			return state.ready ? gl.CONDITION_SATISFIED : gl.TIMEOUT_EXPIRED;
		};
		gl.deleteSync = sync => { state.released++; release(sync); };
		gl.readPixels = ((...args: any[]) => {
			state.reads++;
			(read as any)(...args);
		}) as typeof gl.readPixels;
		state.cancel = () => watcher.release(canvas);
		state.resume = () => watcher.watch(canvas);
		watcher.watch(canvas);
	});
	await page.waitForFunction(() => (window as any).tone.polls >= 2);
	await page.evaluate(() => (window as any).tone.cancel());
	await page.waitForFunction(() => (window as any).tone.released > 0);
	expect(await page.evaluate(() => (window as any).tone.reads)).toBe(0);
	await page.evaluate(() => { (window as any).tone.ready = true; (window as any).tone.resume(); });
	await expect(page.locator('canvas')).toHaveAttribute('data-smoothed', 'true');
	expect(await page.evaluate(() => (window as any).tone.reads)).toBe(64);
});
