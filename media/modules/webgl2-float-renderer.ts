"use strict";
import { afterGpuWork } from './webgl-sync.js';

import { NormalizationHelper } from './normalization-helper.js';
import { PerfTrace } from './perf-trace.js';
import { LABEL_COLORMAP } from './colormap-choices.js';
import { getColormapLut } from './colormaps.js';
import type { DisplayTransform } from './icc-display.js';

/** Concrete typed-array types actually passed in as pixel data by callers. */
type TypedPixelData = Uint8Array | Uint16Array | Float32Array;

interface PixelEncoding {
	/** Packed Radiance RGBE uses an integer RGBA texture with float semantics. */
	rgbeScales?: Float32Array;
	/** Explicit RGBA coverage. Packed RGB and scientific extra bands stay opaque. */
	alphaMax?: number;
	/** The colours already contain the alpha (EXR); see `withoutMultipliedAlpha` in normalization-helper.ts. */
	premultipliedAlpha?: boolean;
	/**
	 * Opaque integer colour data drawn through the CPU renderer's own
	 * per-sample table (`ImageRenderer.colorTables`), so the canvas holds
	 * exactly its bytes. Used where that renderer's output differs from the
	 * shader's arithmetic: a display colormap set on a colour image.
	 */
	exactColorTable?: { color: Uint8Array | Uint8ClampedArray; bits: 8 | 16 };
	/** The file's colour profile, applied to the rendered bytes except a colormap's. */
	displayTransform?: DisplayTransform;
}

export interface CanRenderParams extends PixelEncoding {
	data: TypedPixelData;
	width: number;
	height: number;
	channels: number;
	isFloat: boolean;
	settings: any;
	collectHistogram?: boolean;
}

export interface RenderParams extends PixelEncoding {
	data: TypedPixelData;
	width: number;
	height: number;
	channels?: number;
	isFloat?: boolean;
	min: number;
	max: number;
	typeMin?: number;
	typeMax: number;
	settings: any;
	nanColor: { r: number; g: number; b: number; a?: number };
	/** GDAL_NODATA sentinel; drawn in nanColor, as the CPU path does. */
	nodataValue?: number;
	/** One-channel samples are painted as `mirrorPivot - v`; the range is given for those. */
	mirrorPivot?: number;
	flipY?: boolean;
}

const isUintCarrier = (data: ArrayBufferView): boolean =>
	data instanceof Uint16Array || data instanceof Uint8Array || data instanceof Uint8ClampedArray;

/**
 * `isFloat` picks the display arithmetic, the carrier picks the texture: the
 * scientific formats show uint8 and uint16 samples like the f32 they were
 * once widened to, from a texture of a quarter or half the size.
 */
const usesFloatTexture = (params: { data: ArrayBufferView, isFloat?: boolean }): boolean =>
	params.data instanceof Float32Array || (params.isFloat !== false && !isUintCarrier(params.data));

type TextureFormat = 'r32f' | 'rgb32f' | 'rgba32f' | 'r16ui' | 'rgb16ui' | 'rgba16ui' | 'r8ui' | 'rgb8ui' | 'rgba8ui' | '';

const validatedUploadPixelsByFormat = new Map<string, number>();
const validatedColormapUploads = new Set<string>();

let lateFailureHandler: (() => void) | null = null;

interface TranslucentFrame { texture: WebGLTexture; framebuffer: WebGLFramebuffer; width: number; height: number }

/** The renderer that drew a canvas last, for `readWebGLCanvasPixels`. */
const renderersByCanvas = new WeakMap<HTMLCanvasElement, WebGL2FloatRenderer>();

/**
 * readPixels of a WebGL canvas as RGBA bytes, unpremultiplied. The renderer's
 * canvas is premultiplied; after a translucent draw this reads the colours it
 * drew before premultiplying them, which an unpremultiplied canvas returned.
 */
export function readWebGLCanvasPixels(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext,
	x: number, y: number, width: number, height: number, out: Uint8Array): void {
	const frame = renderersByCanvas.get(canvas)?.frame;
	if (frame) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, frame.framebuffer); }
	gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
	if (frame) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); }
}

/** Canvases the page drew on through a 2D context. WebGL cannot draw on such a
 * canvas, but that says nothing about WebGL itself. */
const canvasesWith2d = new WeakSet<HTMLCanvasElement>();
export function noteCanvas2d(canvas: HTMLCanvasElement): void { canvasesWith2d.add(canvas); }
export function canvasHolds2d(canvas: HTMLCanvasElement | null | undefined): boolean {
	return !!canvas && canvasesWith2d.has(canvas);
}

/**
 * WebGL drawn by a CPU rasterizer: Chromium's SwiftShader and Mesa's llvmpipe,
 * which stand in for a graphics card on cloud machines, VMs and remote desktops.
 */
const SOFTWARE_RASTERIZER = /swiftshader|llvmpipe|softpipe/i;
/** Null until the first context has been asked; the answer holds for the page. */
let softwareRasterizer: boolean | null = null;

/** True when this context's shaders run on the CPU instead of a GPU. */
export function isSoftwareRasterizer(gl: WebGL2RenderingContext): boolean {
	const info = gl.getExtension('WEBGL_debug_renderer_info');
	return SOFTWARE_RASTERIZER.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

/**
 * Whether to draw through a software rasterizer anyway.
 *
 * Pushing every pixel through SwiftShader measured 2-3x slower than the CPU
 * renderer (a 4000x3000 RGB image became visible after 816 ms instead of
 * 307 ms, a display change took 308 ms instead of 94 ms), so a person gets the
 * CPU renderer there. Automated browsers keep WebGL: CI machines have no GPU
 * either, and the shader path must stay under test on them.
 */
function softwareWebGLAllowed(): boolean {
	return (globalThis as { navigator?: { webdriver?: boolean } }).navigator?.webdriver === true;
}

/**
 * Called when the deferred upload check finds that the GPU rejected an image
 * already reported as rendered. The renderer has disabled the failing path by
 * then, so rendering again takes the CPU path.
 */
export function setWebGLLateFailureHandler(handler: (() => void) | null): void {
	lateFailureHandler = handler;
}

let contextLostHandler: ((canvas: HTMLCanvasElement) => void) | null = null;
/** Called when the browser or the GPU took away a canvas's WebGL context. */
export function setWebGLContextLostHandler(handler: ((canvas: HTMLCanvasElement) => void) | null): void {
	contextLostHandler = handler;
}

/** Whether a canvas drawn here lost its context, and with it its pixels. */
export function canvasContextLost(canvas: HTMLCanvasElement | null | undefined): boolean {
	return !!canvas && !!renderersByCanvas.get(canvas)?.gl?.isContextLost();
}

/** Free the GPU memory of a canvas drawn here. It can only be replaced then. Returns what happened. */
export function releaseCanvasContext(canvas: HTMLCanvasElement | null | undefined): string {
	const gl = canvas && renderersByCanvas.get(canvas)?.gl;
	if (!gl) { return 'skipped: not drawn with WebGL'; }
	if (gl.isContextLost()) { return 'released'; }
	const extension = gl.getExtension('WEBGL_lose_context');
	if (!extension) { return 'skipped: WEBGL_lose_context is missing'; }
	extension.loseContext();
	return gl.isContextLost() ? 'released' : 'without effect';
}

let webGLGivenUp = false;
/** Draw every later image of this page on the CPU. */
export function giveUpWebGL(): void { webGLGivenUp = true; }

/**
 * Small WebGL2 renderer for the hot scientific-image paths:
 * scalar/float RGB/uint16 data rendered directly to the visible canvas.
 *
 * It is intentionally narrow. Unsupported settings should fall back to the CPU
 * ImageRenderer path rather than growing hidden behavior differences.
 */
/**
 * Shape of a four-channel texture holding `samples` RGB samples back to back,
 * or null when it does not fit. Prefers an exact shape, so the samples upload
 * in one call without padding.
 */
export function linearRgbTextureShape(samples: number, maxTextureSize: number): { width: number; height: number } | null {
	const texels = Math.ceil(samples / 4);
	const minWidth = Math.ceil(texels / maxTextureSize);
	if (minWidth > maxTextureSize) { return null; }
	if (samples % 4 === 0) {
		for (let width = Math.min(maxTextureSize, texels); width >= minWidth; width--) {
			if (texels % width === 0 && texels / width <= maxTextureSize) { return { width, height: texels / width }; }
		}
	}
	const width = Math.min(maxTextureSize, texels);
	const height = Math.ceil(texels / width);
	return height <= maxTextureSize ? { width, height } : null;
}

export class WebGL2FloatRenderer {
	canvas: HTMLCanvasElement | null;
	gl: WebGL2RenderingContext | null;
	program: WebGLProgram | null;
	texture: WebGLTexture | null;
	dummyFloatTexture: WebGLTexture | null;
	dummyUintTexture: WebGLTexture | null;
	colormapTexture: WebGLTexture | null;
	/** R8UI, 256 texels per row: output byte per sample value (see `exactColorTable`). */
	tableTexture: WebGLTexture | null;
	tableSource: Uint8Array | Uint8ClampedArray | null;
	/** RGBA32F, 256 texels: `DisplayTransform.curves`. */
	profileTexture: WebGLTexture | null;
	profileSource: Float32Array | null;
	vao: WebGLVertexArrayObject | null;
	textureData: TypedPixelData | null;
	textureFormat: TextureFormat;
	/** Three-channel data uploaded as a one-channel texture three texels wide per pixel. */
	texturePacked: boolean;
	/** Three-channel data uploaded back to back into a four-channel texture. */
	textureLinear: boolean;
	/** Allows the linear layout; tests turn it off to draw the native RGB reference. */
	allowLinearRgb: boolean;
	colormapName: string;
	textureWidth: number;
	textureHeight: number;
	failed: boolean;
	rgb32fFailed: boolean;
	uintTextureFailed: boolean;
	/** Upload whose error check waits until after the frame (see `_scheduleUploadCheck`). */
	pendingUploadCheck: { validationKey: string; pixels: number } | null;
	/**
	 * The last translucent draw before premultiplication, canvas-sized RGBA8:
	 * the bytes an unpremultiplied canvas would hold, kept for readback.
	 */
	frame: TranslucentFrame | null;
	premultiplyProgram: WebGLProgram | null;

	constructor() {
		this.canvas = null;
		this.gl = null;
		this.program = null;
		this.texture = null;
		this.dummyFloatTexture = null;
		this.dummyUintTexture = null;
		this.colormapTexture = null;
		this.tableTexture = null;
		this.tableSource = null;
		this.profileTexture = null;
		this.profileSource = null;
		this.vao = null;
		this.textureData = null;
		this.textureFormat = '';
		this.texturePacked = false;
		this.textureLinear = false;
		this.allowLinearRgb = true;
		this.colormapName = '';
		this.textureWidth = 0;
		this.textureHeight = 0;
		this.failed = false;
		this.rgb32fFailed = false;
		this.uintTextureFailed = false;
		this.pendingUploadCheck = null;
		this.frame = null;
		this.premultiplyProgram = null;
	}

	canRender(params: CanRenderParams): boolean {
		if (params.settings?.gpuAcceleration === false) { return false; }
		if (softwareRasterizer && !softwareWebGLAllowed()) { return false; }
		if (this.failed || webGLGivenUp) { return false; }
		if (!ArrayBuffer.isView(params.data)) { return false; }
		// A buffer shorter than the image cannot be uploaded; trying would fail
		// and switch this texture path off for every later image too.
		if (!params.rgbeScales && params.data.length < params.width * params.height * Math.max(1, params.channels ?? 1)) { return false; }
		// RGB24 on RGBA ignores the fourth channel, as in the CPU renderer.
		// The RGBA shader would draw ordinary colour instead.
		if (params.settings?.rgbAs24BitGrayscale && params.channels === 4) { return false; }
		const wantsRgb24 = params.settings?.rgbAs24BitGrayscale && params.channels === 3;
		const wantsScalar = params.channels === 1;
		// Debayering happens on the CPU inside NormalizationHelper.render(), which
		// this path bypasses. Decline so the mosaic is not shown as raw grayscale.
		const debayer = params.settings?.debayer;
		if (debayer?.enabled && params.channels === 1 && debayer.view !== 'mosaic') { return false; }
		const wantsColor = !wantsRgb24 && (params.channels === 3 || params.channels === 4);
		// Integer-domain data (NPY/FITS/DICOM i16/i32/u32) rides in a Float32Array
		// with isFloat=false; it uploads as a float texture like any f32 carrier.
		if (params.rgbeScales) {
			if (this.uintTextureFailed || !params.isFloat || params.channels !== 3 ||
				!(params.data instanceof Uint8Array) || params.data.length !== params.width * params.height * 4 ||
				params.rgbeScales.length !== 256) { return false; }
		} else if (usesFloatTexture(params)) {
			if (params.data.BYTES_PER_ELEMENT !== 4) { return false; }
			if (wantsRgb24 && this.rgb32fFailed) { return false; }
			if (!wantsScalar && !wantsRgb24 && !wantsColor) { return false; }
		} else {
			// Both widths upload as native integer textures; the shader samples a
			// usampler2D and normalizes with typeMax, so it does not care which.
			if (this.uintTextureFailed || !isUintCarrier(params.data)) { return false; }
			if (!wantsScalar && !wantsRgb24 && !wantsColor) { return false; }
			// The CPU leaves a colour image's colours alone under a colormap. Only
			// its exact table reproduces those bytes; the shader's float range
			// arithmetic can round a level differently. Samples shown as float
			// (`isFloat`) use the shader's arithmetic whatever their carrier.
			if (!params.isFloat && params.settings?.displayColormap && params.settings.displayColormap !== 'none' && !wantsScalar
				&& !(wantsColor && this._exactTableFits(params))) { return false; }
		}
		return typeof WebGL2RenderingContext !== 'undefined';
	}

	/**
	 * @returns true when WebGL rendered the canvas
	 */
	render(canvas: HTMLCanvasElement, params: RenderParams): boolean {
		try {
			const setupStart = performance.now();
			// Coverage alpha and holes for pixels with no value both need a
			// canvas that can be transparent.
			if (!this._ensureContext(canvas, !!params.alphaMax || nanAlpha(params.nanColor) < 255)) { return false; }
			PerfTrace.mark('webgl-context-setup');
			PerfTrace.detail('webgl-context-setup-detail', performance.now() - setupStart);
			const gl = this.gl as WebGL2RenderingContext;
			const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
			if (params.width > maxTextureSize || params.height > maxTextureSize) {
				console.warn(`[WebGL2FloatRenderer] Image ${params.width}x${params.height} exceeds max texture size ${maxTextureSize}; using CPU renderer`);
				return false;
			}
			if (canvas.width !== params.width || canvas.height !== params.height) {
				canvas.width = params.width;
				canvas.height = params.height;
			}

			const textureFormat = this._getTextureFormat(params);
			this._uploadTextureIfNeeded(params.data, params.width, params.height, textureFormat);
			this._uploadColormapIfNeeded(params.settings?.displayColormap || 'none');
			this._uploadTableIfNeeded(params.exactColorTable);
			this._uploadProfileIfNeeded(params.displayTransform);
			this._draw(params);
			PerfTrace.mark('render-webgl');
			if (this.pendingUploadCheck) { this._scheduleUploadCheck(params); }
			return true;
		} catch (error) {
			this.pendingUploadCheck = null;
			this._disableAfterFailure(this._getTextureFormat(params), !!params.settings?.rgbAs24BitGrayscale && params.channels === 3, error);
			return false;
		}
	}

	_disableAfterFailure(textureFormat: TextureFormat, rgb24: boolean, error: unknown): void {
		if (textureFormat.endsWith('ui')) {
			this.uintTextureFailed = true;
			console.warn('[WebGL2FloatRenderer] Disabled uint16 GPU path after render failure:', error);
			return;
		}
		if (rgb24) {
			this.rgb32fFailed = true;
			console.warn('[WebGL2FloatRenderer] Disabled RGB24 GPU path after render failure:', error);
			return;
		}
		this.failed = true;
		console.warn('[WebGL2FloatRenderer] Disabled after render failure:', error);
	}

	_scheduleUploadCheck(params: RenderParams): void {
		const check = this.pendingUploadCheck as { validationKey: string; pixels: number };
		this.pendingUploadCheck = null;
		const gl = this.gl as WebGL2RenderingContext;
		// Avoid retaining the pixel array if another image replaces it.
		const format = this.textureFormat;
		const rgb24 = !!params.settings?.rgbAs24BitGrayscale && params.channels === 3;
		afterGpuWork(gl, () => this.gl === gl, () => {
			const error = gl.getError();
			if (error === gl.NO_ERROR) {
				validatedUploadPixelsByFormat.set(check.validationKey, Math.max(check.pixels, validatedUploadPixelsByFormat.get(check.validationKey) || 0));
				return;
			}
			this._disableAfterFailure(format, rgb24, new Error(`Float texture upload failed: WebGL error ${error}`));
			this.textureData = null;
			lateFailureHandler?.();
		});
	}

	dispose(): void {
		const gl = this.gl;
		if (gl) {
			if (this.texture) { gl.deleteTexture(this.texture); }
			if (this.dummyFloatTexture) { gl.deleteTexture(this.dummyFloatTexture); }
			if (this.dummyUintTexture) { gl.deleteTexture(this.dummyUintTexture); }
			if (this.colormapTexture) { gl.deleteTexture(this.colormapTexture); }
			if (this.tableTexture) { gl.deleteTexture(this.tableTexture); }
			if (this.profileTexture) { gl.deleteTexture(this.profileTexture); }
			if (this.program) { gl.deleteProgram(this.program); }
			if (this.premultiplyProgram) { gl.deleteProgram(this.premultiplyProgram); }
			if (this.vao) { gl.deleteVertexArray(this.vao); }
			this._releaseFrame();
		}
		if (this.canvas && renderersByCanvas.get(this.canvas) === this) { renderersByCanvas.delete(this.canvas); }
		this.canvas = null;
		this.gl = null;
		this.program = null;
		this.premultiplyProgram = null;
		this.texture = null;
		this.dummyFloatTexture = null;
		this.dummyUintTexture = null;
		this.colormapTexture = null;
		this.tableTexture = null;
		this.tableSource = null;
		this.profileTexture = null;
		this.profileSource = null;
		this.vao = null;
		this.textureData = null;
		this.textureFormat = '';
		this.texturePacked = false;
		this.textureLinear = false;
		this.colormapName = '';
		this.textureWidth = 0;
		this.textureHeight = 0;
	}

	_ensureContext(canvas: HTMLCanvasElement, alpha = false): boolean {
		if (this.gl && this.canvas === canvas && this.program && this.texture && this.vao) {
			return !alpha || !!this.gl.getContextAttributes()?.alpha;
		}
		this.dispose();
		// Always with alpha: every opaque draw writes alpha 1, which displays and
		// reads back exactly as an opaque canvas, and a later switch to the
		// transparent no-value colour can stay on this context.
		// Premultiplied: with unpremultiplied alpha Chromium keeps the drawing
		// buffer in a texture of its own and premultiplies it into the shared
		// buffers it displays, one more canvas-sized texture (100 MB at 5120x5120)
		// for as long as the image is shown. Opaque draws are the same bytes
		// either way; translucent ones go through `frame` (see `_draw`).
		const gl = canvas.getContext('webgl2', {
			alpha: true,
			antialias: false,
			depth: false,
			stencil: false,
			preserveDrawingBuffer: true,
			premultipliedAlpha: true
		});
		if (!gl) {
			// A colormap on RGB draws on the CPU and leaves a 2D canvas behind;
			// switching WebGL off for good then kept every later image on the CPU.
			if (!canvasesWith2d.has(canvas)) { this.failed = true; }
			return false;
		}

		canvas.addEventListener('webglcontextlost', () => contextLostHandler?.(canvas), { once: true });
		if (softwareRasterizer === null) {
			softwareRasterizer = isSoftwareRasterizer(gl);
			if (softwareRasterizer && !softwareWebGLAllowed()) {
				console.info('[WebGL2FloatRenderer] WebGL is drawn by a software rasterizer here; using the CPU renderer');
			}
		}
		if (softwareRasterizer && !softwareWebGLAllowed()) {
			// The caller draws on the CPU instead; give the rasterizer's memory back.
			gl.getExtension('WEBGL_lose_context')?.loseContext();
			return false;
		}

		// Context attributes are fixed by the canvas's first user.
		if (alpha && !gl.getContextAttributes()?.alpha) { return false; }
		// Dithering changes scientific display pixels by one level on hardware GPUs.
		gl.disable(gl.DITHER);
		const program = this._createProgram(gl);
		const vao = gl.createVertexArray();
		const texture = gl.createTexture();
		const dummyFloatTexture = gl.createTexture();
		const dummyUintTexture = gl.createTexture();
		const colormapTexture = gl.createTexture();
		const tableTexture = gl.createTexture();
		if (!program || !vao || !texture || !dummyFloatTexture || !dummyUintTexture || !colormapTexture || !tableTexture) {
			this.failed = true;
			return false;
		}

		gl.bindVertexArray(vao);
		const vertexBuffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
			-1, -1, 0, 1,
			1, -1, 1, 1,
			-1, 1, 0, 0,
			1, 1, 1, 0
		]), gl.STATIC_DRAW);
		const stride = 4 * 4;
		const posLoc = gl.getAttribLocation(program, 'a_position');
		const texLoc = gl.getAttribLocation(program, 'a_texCoord');
		gl.enableVertexAttribArray(posLoc);
		gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, stride, 0);
		gl.enableVertexAttribArray(texLoc);
		gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, stride, 2 * 4);

		gl.bindTexture(gl.TEXTURE_2D, texture);
		setNearestClamp(gl);

		gl.bindTexture(gl.TEXTURE_2D, dummyFloatTexture);
		setNearestClamp(gl);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array([0]));

		gl.bindTexture(gl.TEXTURE_2D, dummyUintTexture);
		setNearestClamp(gl);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array([0]));

		gl.bindTexture(gl.TEXTURE_2D, colormapTexture);
		setNearestClamp(gl);

		gl.bindTexture(gl.TEXTURE_2D, tableTexture);
		setNearestClamp(gl);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array([0]));

		this.canvas = canvas;
		this.gl = gl;
		this.program = program;
		this.texture = texture;
		this.dummyFloatTexture = dummyFloatTexture;
		this.dummyUintTexture = dummyUintTexture;
		this.colormapTexture = colormapTexture;
		this.tableTexture = tableTexture;
		this.vao = vao;
		return true;
	}

	_uploadTextureIfNeeded(data: TypedPixelData, width: number, height: number, textureFormat: TextureFormat): void {
		const gl = this.gl as WebGL2RenderingContext;
		if (this.textureData === data && this.textureWidth === width && this.textureHeight === height && this.textureFormat === textureFormat) {
			PerfTrace.detail('webgl-texture-upload-skipped', 0);
			return;
		}
		const start = performance.now();
		const setupStart = performance.now();
		// Immutable storage with one level. A texture specified by texImage2D
		// may later get more levels, so ANGLE on Metal allocated the whole mip
		// chain for it (133 MB instead of 100 for a 5120x5120 R32F image) and
		// zero-filled it before the upload. Immutable storage cannot be
		// respecified, so every upload starts from a new texture object.
		if (this.texture) { gl.deleteTexture(this.texture); }
		this.texture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		setNearestClamp(gl);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		PerfTrace.detail('webgl-texture-upload-setup', performance.now() - setupStart);
		const uploadStart = performance.now();
		// The GPU has no three-channel formats (Metal, via ANGLE): RGB uploads
		// are expanded to RGBA during upload, which measured 66ms against 28ms
		// for the same 5120x5120 RGB8 bytes uploaded as one channel. Upload them
		// as a one-channel texture three texels wide per pixel instead; the
		// shader fetches the three texels. Falls back when that is too wide.
		const rgb = textureFormat === 'rgb8ui' || textureFormat === 'rgb16ui' || textureFormat === 'rgb32f';
		const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
		const packed = rgb && width * 3 <= maxTextureSize;
		// Wider images keep the samples back to back in a four-channel
		// texture (native on the GPU, so no expansion either); the shader
		// fetches the two texels holding a pixel's three samples.
		const linear = !packed && rgb && this.allowLinearRgb && data.length === width * height * 3
			? linearRgbTextureShape(data.length, maxTextureSize) : null;
		// Allocating the texture and then filling it measured 2-2.6x faster than
		// one texImage2D with data (Chromium/ANGLE, Vulkan and SwiftShader): 400 MB
		// of R32F took 127 ms instead of 335 ms, and the GPU caught up sooner.
		const specifyAndUpload = (internal: number, w: number, h: number, format: number, type: number, pixels: TypedPixelData) => {
			gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
			uploadRows(gl, 0, w, h, format, type, pixels);
		};
		if (packed) {
			const packedFormat = textureFormat === 'rgb8ui' ? [gl.R8UI, gl.RED_INTEGER, gl.UNSIGNED_BYTE]
				: textureFormat === 'rgb16ui' ? [gl.R16UI, gl.RED_INTEGER, gl.UNSIGNED_SHORT]
					: [gl.R32F, gl.RED, gl.FLOAT];
			specifyAndUpload(packedFormat[0], width * 3, height, packedFormat[1], packedFormat[2], data);
		} else if (linear) {
			const [internal, format, type] = textureFormat === 'rgb8ui' ? [gl.RGBA8UI, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE]
				: textureFormat === 'rgb16ui' ? [gl.RGBA16UI, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT]
					: [gl.RGBA32F, gl.RGBA, gl.FLOAT];
			const rowSamples = linear.width * 4;
			if (linear.width * linear.height * 4 === data.length) {
				specifyAndUpload(internal, linear.width, linear.height, format, type, data);
			} else {
				// No exact shape: whole rows straight from the samples, then the
				// last partial row from a small zero-padded copy.
				gl.texStorage2D(gl.TEXTURE_2D, 1, internal, linear.width, linear.height);
				const fullRows = Math.floor(data.length / rowSamples);
				if (fullRows > 0) {
					uploadRows(gl, 0, linear.width, fullRows, format, type, data.subarray(0, fullRows * rowSamples));
				}
				if (fullRows < linear.height) {
					const Carrier = data.constructor as { new(length: number): TypedPixelData };
					const tail = new Carrier(rowSamples);
					tail.set(data.subarray(fullRows * rowSamples) as any);
					gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, fullRows, linear.width, 1, format, type, tail);
				}
			}
		} else {
			switch (textureFormat) {
				case 'rgb32f':
					specifyAndUpload(gl.RGB32F, width, height, gl.RGB, gl.FLOAT, data);
					break;
				case 'rgba32f':
					specifyAndUpload(gl.RGBA32F, width, height, gl.RGBA, gl.FLOAT, data);
					break;
				case 'r16ui':
					specifyAndUpload(gl.R16UI, width, height, gl.RED_INTEGER, gl.UNSIGNED_SHORT, data);
					break;
				case 'rgb16ui':
					specifyAndUpload(gl.RGB16UI, width, height, gl.RGB_INTEGER, gl.UNSIGNED_SHORT, data);
					break;
				case 'rgba16ui':
					specifyAndUpload(gl.RGBA16UI, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, data);
					break;
				case 'r8ui':
					specifyAndUpload(gl.R8UI, width, height, gl.RED_INTEGER, gl.UNSIGNED_BYTE, data);
					break;
				case 'rgb8ui':
					specifyAndUpload(gl.RGB8UI, width, height, gl.RGB_INTEGER, gl.UNSIGNED_BYTE, data);
					break;
				case 'rgba8ui':
					specifyAndUpload(gl.RGBA8UI, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, data);
					break;
				default:
					specifyAndUpload(gl.R32F, width, height, gl.RED, gl.FLOAT, data);
			}
		}
		const layoutSuffix = packed ? '-packed' : linear ? '-linear' : '';
		PerfTrace.detail(`webgl-texImage2D-${textureFormat}${layoutSuffix}`, performance.now() - uploadStart);
		const pixels = width * height;
		const validationKey = `${textureFormat}${layoutSuffix}`;
		const validatedPixels = validatedUploadPixelsByFormat.get(validationKey) || 0;
		if (pixels > validatedPixels) {
			this.pendingUploadCheck = { validationKey, pixels };
			PerfTrace.detail('webgl-texture-upload-error-check-deferred', 0);
		} else {
			PerfTrace.detail('webgl-texture-upload-error-check-skipped', 0);
		}
		this.textureData = data;
		this.textureWidth = width;
		this.textureHeight = height;
		this.textureFormat = textureFormat;
		this.texturePacked = packed;
		this.textureLinear = !!linear;
		PerfTrace.mark('webgl-texture-upload');
		console.log(`[WebGL2] Float texture upload took ${(performance.now() - start).toFixed(2)}ms`);
	}

	_getTextureFormat(params: PixelEncoding & { channels?: number; isFloat?: boolean; settings?: any; data?: TypedPixelData }): TextureFormat {
		if (params.rgbeScales) { return 'rgba8ui'; }
		const channels = params.channels || 1;
		const wantsRgb24 = params.settings?.rgbAs24BitGrayscale && channels === 3;
		if (!params.data || usesFloatTexture({ data: params.data, isFloat: params.isFloat })) {
			if (wantsRgb24 || channels === 3) { return 'rgb32f'; }
			if (channels === 4) { return 'rgba32f'; }
			return 'r32f';
		}
		// 8-bit samples get an 8-bit texture rather than being widened to 16: the
		// upload is a third of the bytes and needs no conversion pass.
		const eightBit = params.data?.BYTES_PER_ELEMENT === 1;
		if (wantsRgb24 || channels === 3) { return eightBit ? 'rgb8ui' : 'rgb16ui'; }
		if (channels === 4) { return eightBit ? 'rgba8ui' : 'rgba16ui'; }
		return eightBit ? 'r8ui' : 'r16ui';
	}

	/** An exact table needs opaque output and integer samples its rows cover. */
	_exactTableFits(params: CanRenderParams): boolean {
		const table = params.exactColorTable;
		if (!table || params.alphaMax || params.rgbeScales) { return false; }
		const bits = params.data.BYTES_PER_ELEMENT === 1 ? 8 : 16;
		return table.bits === bits && table.color.length === (bits === 8 ? 256 : 65536);
	}

	_uploadTableIfNeeded(table: RenderParams['exactColorTable']): void {
		if (!table || this.tableSource === table.color) { return; }
		const gl = this.gl as WebGL2RenderingContext;
		gl.activeTexture(gl.TEXTURE3);
		gl.bindTexture(gl.TEXTURE_2D, this.tableTexture);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		const color = table.color instanceof Uint8Array ? table.color
			: new Uint8Array(table.color.buffer, table.color.byteOffset, table.color.length);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 256, color.length / 256, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, color);
		this.tableSource = table.color;
	}

	_uploadProfileIfNeeded(transform: DisplayTransform | undefined): void {
		if (!transform || this.profileSource === transform.curves) { return; }
		const gl = this.gl as WebGL2RenderingContext;
		this.profileTexture ??= gl.createTexture();
		gl.activeTexture(gl.TEXTURE4);
		gl.bindTexture(gl.TEXTURE_2D, this.profileTexture);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 1, 0, gl.RGBA, gl.FLOAT, transform.curves);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		this.profileSource = transform.curves;
	}

	_uploadColormapIfNeeded(colormapName: string): void {
		if (!colormapName || colormapName === 'none') {
			this.colormapName = 'none';
			return;
		}
		if (this.colormapName === colormapName) { return; }
		const start = performance.now();
		const lut = getColormapLut(colormapName);
		if (!lut) {
			this.colormapName = 'none';
			return;
		}
		const gl = this.gl as WebGL2RenderingContext;
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, this.colormapTexture);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, lut);
		if (!validatedColormapUploads.has(colormapName)) {
			const error = gl.getError();
			if (error !== gl.NO_ERROR) {
				throw new Error(`Colormap texture upload failed: WebGL error ${error}`);
			}
			validatedColormapUploads.add(colormapName);
		}
		this.colormapName = colormapName;
		PerfTrace.detail('webgl-colormap-upload', performance.now() - start);
	}

	_draw(params: PixelEncoding & { min: number; max: number; typeMin?: number; typeMax: number; settings: any; nanColor: { r: number; g: number; b: number }; channels?: number; isFloat?: boolean; flipY?: boolean; nodataValue?: number; mirrorPivot?: number }): void {
		const gl = this.gl as WebGL2RenderingContext;
		const program = this.program as WebGLProgram;
		const settings = params.settings || {};
		const textureFormat = this.textureFormat;
		const isUintTexture = textureFormat.endsWith('ui');
		const isGammaMode = settings.normalization?.gammaMode || false;
		const isIdentity = NormalizationHelper.isIdentityTransformation(settings);
		const stats = Number.isFinite(params.min) && Number.isFinite(params.max)
			? { min: params.min, max: params.max }
			: null;
		let displayMin;
		let displayMax;
		let gammaExponent = 1.0;
		if (isGammaMode && isIdentity) {
			displayMin = params.typeMin ?? 0;
			displayMax = params.typeMax;
		} else {
			const range = NormalizationHelper.getNormalizationRange(settings, stats, params.typeMax,
				params.isFloat !== false && !(settings.rgbAs24BitGrayscale && params.channels === 3), params.typeMin ?? 0);
			displayMin = range.min;
			displayMax = range.max;
		}
		if (isGammaMode && !isIdentity) {
			const range = NormalizationHelper.getEffectiveVisualizationRange(settings, params.typeMin ?? 0, params.typeMax);
			displayMin = range.min;
			displayMax = range.max;
			const gammaIn = settings.gamma?.in ?? 1.0;
			const gammaOut = settings.gamma?.out ?? 1.0;
			gammaExponent = gammaIn / gammaOut;
		}
		const range = displayMax - displayMin;

		const stateStart = performance.now();
		// Before the draw's texture bindings: making the frame binds a texture.
		const translucent = ((params.channels || 1) === 4 && (params.alphaMax ?? 0) > 0) || nanAlpha(params.nanColor) < 255;
		const frame = translucent ? this._ensureFrame() : null;
		if (!frame) { this._releaseFrame(); }
		gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
		gl.useProgram(program);
		gl.bindVertexArray(this.vao);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, isUintTexture ? this.dummyFloatTexture : this.texture);
		// Integer uploads leave the float sampler free for the Rust decoder's
		// 256 exact RGBE multipliers. No additional texture unit is required.
		if (params.rgbeScales) {
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 256, 1, 0, gl.RED, gl.FLOAT, params.rgbeScales);
		}
		gl.uniform1i(gl.getUniformLocation(program, 'u_rgbe'), params.rgbeScales ? 1 : 0);
		gl.uniform1i(gl.getUniformLocation(program, 'u_dataFloat'), 0);
		gl.activeTexture(gl.TEXTURE1);
		gl.bindTexture(gl.TEXTURE_2D, this.colormapTexture);
		gl.uniform1i(gl.getUniformLocation(program, 'u_colormap'), 1);
		gl.activeTexture(gl.TEXTURE2);
		gl.bindTexture(gl.TEXTURE_2D, isUintTexture ? this.texture : this.dummyUintTexture);
		gl.uniform1i(gl.getUniformLocation(program, 'u_dataUint'), 2);
		gl.activeTexture(gl.TEXTURE3);
		gl.bindTexture(gl.TEXTURE_2D, this.tableTexture);
		gl.uniform1i(gl.getUniformLocation(program, 'u_table'), 3);
		// A sampler must not share a unit with one of another type, used or not.
		gl.uniform1i(gl.getUniformLocation(program, 'u_profileCurves'), 4);
		gl.activeTexture(gl.TEXTURE4);
		gl.bindTexture(gl.TEXTURE_2D, params.displayTransform ? this.profileTexture : this.dummyFloatTexture);
		gl.uniform1i(gl.getUniformLocation(program, 'u_useProfile'), params.displayTransform ? 1 : 0);
		if (params.displayTransform) {
			gl.uniformMatrix3fv(gl.getUniformLocation(program, 'u_profileMatrix'), false, params.displayTransform.matrix);
		}
		gl.uniform1f(gl.getUniformLocation(program, 'u_min'), displayMin);
		gl.uniform1f(gl.getUniformLocation(program, 'u_invRange'), range > 0 ? 1.0 / range : 0.0);
		gl.uniform1f(gl.getUniformLocation(program, 'u_gammaExponent'), gammaExponent);
		gl.uniform1i(gl.getUniformLocation(program, 'u_flipY'), params.flipY ? 1 : 0);
		const channels = params.channels || 1;
		const renderMode = settings.rgbAs24BitGrayscale && channels === 3
			? (isUintTexture ? 4 : 2)
			: (channels >= 3 ? (isUintTexture ? 5 : 3) : (isUintTexture ? 1 : 0));
		gl.uniform1i(gl.getUniformLocation(program, 'u_renderMode'), renderMode);
		gl.uniform1i(gl.getUniformLocation(program, 'u_tableRgb'), renderMode === 5 && params.exactColorTable ? 1 : 0);
		gl.uniform1f(gl.getUniformLocation(program, 'u_alphaMax'), channels === 4 ? params.alphaMax ?? 0 : 0);
		gl.uniform1i(gl.getUniformLocation(program, 'u_premultiplied'), channels === 4 && params.premultipliedAlpha ? 1 : 0);
		gl.uniform1i(gl.getUniformLocation(program, 'u_packedRgb'), this.texturePacked ? 1 : 0);
		gl.uniform1i(gl.getUniformLocation(program, 'u_linearRgb'), this.textureLinear ? 1 : 0);
		gl.uniform2i(gl.getUniformLocation(program, 'u_imageSize'), this.textureWidth, this.textureHeight);
		gl.uniform1i(gl.getUniformLocation(program, 'u_useColormap'), !!settings.displayColormap && settings.displayColormap !== 'none' ? 1 : 0);
		gl.uniform1i(gl.getUniformLocation(program, 'u_labels'), settings.displayColormap === LABEL_COLORMAP ? 1 : 0);
		gl.uniform1f(gl.getUniformLocation(program, 'u_rgb24ChannelDivisor'), textureFormat === 'rgb16ui' && params.isFloat === false ? 257.0 : 1.0);
		gl.uniform1i(gl.getUniformLocation(program, 'u_mirror'), params.mirrorPivot === undefined ? 0 : 1);
		gl.uniform1f(gl.getUniformLocation(program, 'u_pivot'), params.mirrorPivot ?? 0);
		const nodata = Number(params.nodataValue);
		gl.uniform1i(gl.getUniformLocation(program, 'u_hasNodata'), Number.isFinite(nodata) ? 1 : 0);
		gl.uniform1f(gl.getUniformLocation(program, 'u_nodata'), Number.isFinite(nodata) ? nodata : 0);
		gl.uniform4f(
			gl.getUniformLocation(program, 'u_nanColor'),
			params.nanColor.r / 255,
			params.nanColor.g / 255,
			params.nanColor.b / 255,
			nanAlpha(params.nanColor) / 255
		);
		PerfTrace.detail('webgl-draw-state', performance.now() - stateStart);
		const drawStart = performance.now();
		if (frame) {
			// The canvas is premultiplied. Draw the unpremultiplied colours as
			// before, then premultiply them as Chromium did when it displayed an
			// unpremultiplied canvas, so the shown and copied pixels match.
			gl.bindFramebuffer(gl.FRAMEBUFFER, frame.framebuffer);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.useProgram(this.premultiplyProgram);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, frame.texture);
			gl.uniform1i(gl.getUniformLocation(this.premultiplyProgram as WebGLProgram, 'u_frame'), 0);
		}
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		this._noteDrawn(gl.canvas as HTMLCanvasElement);
		PerfTrace.detail('webgl-draw-submit', performance.now() - drawStart);
		const flushStart = performance.now();
		gl.flush();
		PerfTrace.detail('webgl-flush', performance.now() - flushStart);
	}

	/** This renderer drew `canvas` last: readbacks and lost contexts are its concern now. */
	_noteDrawn(canvas: HTMLCanvasElement): void {
		const previous = renderersByCanvas.get(canvas);
		if (previous && previous !== this) { previous._releaseFrame(); }
		renderersByCanvas.set(canvas, this);
	}

	_ensureFrame(): TranslucentFrame {
		const gl = this.gl as WebGL2RenderingContext;
		const width = gl.canvas.width;
		const height = gl.canvas.height;
		if (this.frame && this.frame.width === width && this.frame.height === height) { return this.frame; }
		this._releaseFrame();
		// The strip's four corners from the vertex index, so no attribute.
		this.premultiplyProgram ||= this._linkProgram(gl, `#version 300 es
void main() {
	gl_Position = vec4(float((gl_VertexID & 1) * 2 - 1), float((gl_VertexID >> 1) * 2 - 1), 0.0, 1.0);
}`, `#version 300 es
precision highp float;
uniform sampler2D u_frame;
out vec4 outColor;
void main() {
	vec4 color = texelFetch(u_frame, ivec2(gl_FragCoord.xy), 0);
	outColor = vec4(color.rgb * color.a, color.a);
}`);
		const texture = gl.createTexture();
		const framebuffer = gl.createFramebuffer();
		if (!this.premultiplyProgram || !texture || !framebuffer) {
			if (texture) { gl.deleteTexture(texture); }
			if (framebuffer) { gl.deleteFramebuffer(framebuffer); }
			throw new Error('Could not create the translucent frame');
		}
		gl.bindTexture(gl.TEXTURE_2D, texture);
		setNearestClamp(gl);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		this.frame = { texture, framebuffer, width, height };
		return this.frame;
	}

	_releaseFrame(): void {
		if (this.frame && this.gl) {
			this.gl.deleteFramebuffer(this.frame.framebuffer);
			this.gl.deleteTexture(this.frame.texture);
		}
		this.frame = null;
	}

	_createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
		return this._linkProgram(gl, `#version 300 es
in vec2 a_position;
in vec2 a_texCoord;
out vec2 v_texCoord;
void main() {
	v_texCoord = a_texCoord;
	gl_Position = vec4(a_position, 0.0, 1.0);
}`, `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp usampler2D;
uniform sampler2D u_dataFloat;
uniform usampler2D u_dataUint;
uniform sampler2D u_colormap;
// Output byte per sample value, 256 per row; see exactColorTable.
uniform usampler2D u_table;
uniform bool u_tableRgb;
uniform float u_min;
uniform float u_invRange;
uniform float u_gammaExponent;
uniform float u_rgb24ChannelDivisor;
uniform float u_alphaMax;
uniform bool u_premultiplied;
uniform bool u_flipY;
uniform int u_renderMode;
uniform bool u_useColormap;
uniform bool u_labels;
uniform vec4 u_nanColor;
// The file's "no measurement here" sentinel (GDAL_NODATA), or NaN when the
// file declares none — a NaN uniform never equals a sample, so the test below
// costs one comparison and changes nothing for files without one.
uniform float u_nodata;
uniform bool u_hasNodata;
// A display-only inversion paints u_pivot - v (see white-is-zero.ts).
uniform bool u_mirror;
uniform float u_pivot;
// Tone curves and matrix of the file's colour profile; see icc-display.ts.
uniform bool u_useProfile;
uniform sampler2D u_profileCurves;
uniform mat3 u_profileMatrix;
// Three-channel data stored three texels wide per pixel (see the upload).
uniform bool u_packedRgb;
uniform bool u_rgbe;
// Three-channel data stored back to back, four samples per texel.
uniform bool u_linearRgb;
uniform ivec2 u_imageSize;
in vec2 v_texCoord;
out vec4 outColor;
// The texel NEAREST sampling would pick for texCoord, as an integer coordinate.
ivec2 packedPixel(vec2 texCoord) {
	return clamp(ivec2(floor(texCoord * vec2(u_imageSize))), ivec2(0), u_imageSize - 1);
}
// The texel holding linear sample index, in a texture of the given size.
ivec2 linearTexel(int index, ivec2 size) {
	int texel = min(index, size.x * size.y - 1);
	return ivec2(texel % size.x, texel / size.x);
}
vec3 pickLinear(vec4 first, vec4 second, int offset) {
	float samples[8] = float[8](first.r, first.g, first.b, first.a, second.r, second.g, second.b, second.a);
	return vec3(samples[offset], samples[offset + 1], samples[offset + 2]);
}
vec3 sampleFloatRgb(vec2 texCoord) {
	if (u_linearRgb) {
		ivec2 p = packedPixel(texCoord);
		int start = (p.y * u_imageSize.x + p.x) * 3;
		ivec2 size = textureSize(u_dataFloat, 0);
		return pickLinear(texelFetch(u_dataFloat, linearTexel(start >> 2, size), 0),
			texelFetch(u_dataFloat, linearTexel((start >> 2) + 1, size), 0), start & 3);
	}
	if (!u_packedRgb) { return texture(u_dataFloat, texCoord).rgb; }
	ivec2 p = packedPixel(texCoord);
	int x = p.x * 3;
	return vec3(texelFetch(u_dataFloat, ivec2(x, p.y), 0).r,
		texelFetch(u_dataFloat, ivec2(x + 1, p.y), 0).r,
		texelFetch(u_dataFloat, ivec2(x + 2, p.y), 0).r);
}
vec3 sampleUintRgb(vec2 texCoord) {
	if (u_rgbe) {
		uvec4 rgbe = texture(u_dataUint, texCoord);
		return vec3(rgbe.rgb) * texelFetch(u_dataFloat, ivec2(int(rgbe.a), 0), 0).r;
	}
	if (u_linearRgb) {
		ivec2 p = packedPixel(texCoord);
		int start = (p.y * u_imageSize.x + p.x) * 3;
		ivec2 size = textureSize(u_dataUint, 0);
		return pickLinear(vec4(texelFetch(u_dataUint, linearTexel(start >> 2, size), 0)),
			vec4(texelFetch(u_dataUint, linearTexel((start >> 2) + 1, size), 0)), start & 3);
	}
	if (!u_packedRgb) { return vec3(texture(u_dataUint, texCoord).rgb); }
	ivec2 p = packedPixel(texCoord);
	int x = p.x * 3;
	return vec3(float(texelFetch(u_dataUint, ivec2(x, p.y), 0).r),
		float(texelFetch(u_dataUint, ivec2(x + 1, p.y), 0).r),
		float(texelFetch(u_dataUint, ivec2(x + 2, p.y), 0).r));
}
// As labelColorIndex in colormaps.ts.
int labelIndex(float value) {
	int label = int(floor(abs(value) + 0.5));
	return label == 0 ? 0 : (label - 1) % 255 + 1;
}
float applyGamma(float value) {
	float normalized = clamp((value - u_min) * u_invRange, 0.0, 1.0);
	if (abs(u_gammaExponent - 1.0) > 0.0001) {
		normalized = pow(normalized, u_gammaExponent);
	}
	return normalized;
}
void shade() {
	vec2 texCoord = u_flipY ? vec2(v_texCoord.x, 1.0 - v_texCoord.y) : v_texCoord;
	if (u_renderMode == 2 || u_renderMode == 4) {
		vec3 sampleRgb = u_renderMode == 2
			? sampleFloatRgb(texCoord)
			: sampleUintRgb(texCoord);
		if (isnan(sampleRgb.r) || isinf(sampleRgb.r) || isnan(sampleRgb.g) || isinf(sampleRgb.g) || isnan(sampleRgb.b) || isinf(sampleRgb.b)
			|| (u_hasNodata && (sampleRgb.r == u_nodata || sampleRgb.g == u_nodata || sampleRgb.b == u_nodata))) {
			outColor = u_nanColor;
			return;
		}
		float r8 = floor(clamp(sampleRgb.r / u_rgb24ChannelDivisor, 0.0, 255.0) + 0.5);
		float g8 = floor(clamp(sampleRgb.g / u_rgb24ChannelDivisor, 0.0, 255.0) + 0.5);
		float b8 = floor(clamp(sampleRgb.b / u_rgb24ChannelDivisor, 0.0, 255.0) + 0.5);
		float value24 = r8 * 65536.0 + g8 * 256.0 + b8;
		float gray = applyGamma(value24);
		outColor = vec4(vec3(gray), 1.0);
		return;
	}
	if (u_renderMode == 3 || u_renderMode == 5) {
		vec3 sampleRgb = u_renderMode == 3
			? sampleFloatRgb(texCoord)
			: sampleUintRgb(texCoord);
		if (u_tableRgb) {
			// Integer lookups, then k / 255 stores exactly k in the UNORM8 canvas.
			uvec3 s = uvec3(sampleRgb);
			uvec3 k = uvec3(
				texelFetch(u_table, ivec2(int(s.r & 255u), int(s.r >> 8u)), 0).r,
				texelFetch(u_table, ivec2(int(s.g & 255u), int(s.g >> 8u)), 0).r,
				texelFetch(u_table, ivec2(int(s.b & 255u), int(s.b >> 8u)), 0).r);
			outColor = vec4(vec3(k) / 255.0, 1.0);
			return;
		}
		if (isnan(sampleRgb.r) || isinf(sampleRgb.r) || isnan(sampleRgb.g) || isinf(sampleRgb.g) || isnan(sampleRgb.b) || isinf(sampleRgb.b)
			|| (u_hasNodata && (sampleRgb.r == u_nodata || sampleRgb.g == u_nodata || sampleRgb.b == u_nodata))) {
			// No value and no coverage: nothing is there.
			bool empty = u_premultiplied && isnan(sampleRgb.r) && texture(u_dataFloat, texCoord).a == 0.0;
			outColor = empty ? vec4(0.0) : u_nanColor;
			return;
		}
		float alpha = 1.0;
		if (u_alphaMax > 0.0) {
			float coverage = u_renderMode == 3 ? texture(u_dataFloat, texCoord).a : float(texture(u_dataUint, texCoord).a);
			if (!isnan(coverage) && !isinf(coverage)) { alpha = clamp(coverage / u_alphaMax, 0.0, 1.0); }
		}
		outColor = vec4(
			applyGamma(sampleRgb.r),
			applyGamma(sampleRgb.g),
			applyGamma(sampleRgb.b),
			alpha
		);
		if (u_premultiplied) {
			// In bytes, as the CPU renderer's withoutMultipliedAlpha.
			vec4 k = floor(outColor * 255.0 + 0.5);
			k.a = max(k.a, max(k.r, max(k.g, k.b)));
			if (k.a > 0.0) { k.rgb = floor(k.rgb * 255.0 / k.a + 0.5); }
			outColor = k / 255.0;
		}
		return;
	}
	float value = u_renderMode == 1
		? float(texture(u_dataUint, texCoord).r)
		: texture(u_dataFloat, texCoord).r;
	if (u_renderMode == 0) {
		vec4 sampleValue = texture(u_dataFloat, texCoord);
		if (isnan(sampleValue.r) || isinf(sampleValue.r) || isnan(sampleValue.g) || isinf(sampleValue.g) || isnan(sampleValue.b) || isinf(sampleValue.b)) {
			outColor = u_nanColor;
			return;
		}
	}
	if (u_hasNodata && value == u_nodata) {
		outColor = u_nanColor;
		return;
	}
	if (u_labels) {
		outColor = vec4(texelFetch(u_colormap, ivec2(labelIndex(value), 0), 0).rgb, 1.0);
		return;
	}
	float normalized = applyGamma(u_mirror ? u_pivot - value : value);
	if (u_useColormap) {
		outColor = vec4(texture(u_colormap, vec2(normalized, 0.5)).rgb, 1.0);
		return;
	}
	// Match the CPU's Math.round before the driver converts to UNORM8.
	// Hardware conversion may round intermediate values differently.
	float byteValue = floor(normalized * 255.0 + 0.5);
	outColor = vec4(vec3(byteValue / 255.0), 1.0);
}
void main() {
	shade();
	bool scalar = u_renderMode == 2 || u_renderMode == 4 || (u_useColormap && u_renderMode < 2);
	if (!u_useProfile || scalar) { return; }
	ivec3 k = ivec3(floor(outColor.rgb * 255.0 + 0.5));
	vec3 linear = clamp(u_profileMatrix * vec3(
		texelFetch(u_profileCurves, ivec2(k.r, 0), 0).r,
		texelFetch(u_profileCurves, ivec2(k.g, 0), 0).g,
		texelFetch(u_profileCurves, ivec2(k.b, 0), 0).b), 0.0, 1.0);
	outColor.rgb = mix(12.92 * linear, 1.055 * pow(linear, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, linear));
}`);
	}

	_linkProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram | null {
		const vertex = this._compileShader(gl, gl.VERTEX_SHADER, vertexSource);
		const fragment = this._compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
		if (!vertex || !fragment) { return null; }
		const program = gl.createProgram();
		if (!program) { return null; }
		gl.attachShader(program, vertex);
		gl.attachShader(program, fragment);
		gl.linkProgram(program);
		gl.deleteShader(vertex);
		gl.deleteShader(fragment);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			console.warn('[WebGL2FloatRenderer] Program link failed:', gl.getProgramInfoLog(program));
			gl.deleteProgram(program);
			return null;
		}
		return program;
	}

	_compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
		const shader = gl.createShader(type);
		if (!shader) { return null; }
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
			console.warn('[WebGL2FloatRenderer] Shader compile failed:', gl.getShaderInfoLog(shader));
			gl.deleteShader(shader);
			return null;
		}
		return shader;
	}
}

/** Rows per `texSubImage2D` call: about 8 MiB of samples. */
const UPLOAD_BAND_BYTES = 8 * 1024 * 1024;
/** Below this a texture is uploaded in one call. */
const BANDED_UPLOAD_MIN_BYTES = 16 * 1024 * 1024;

/**
 * Uploads `h` rows of `pixels` (tightly packed, `UNPACK_ALIGNMENT` 1) to the
 * bound texture from row `y`, in bands of about 8 MiB with a flush after
 * each. One call for the whole image made the GPU process stage all of it
 * before the copy into the texture: a 10240x10240 R32F upload peaked ~500 MB
 * above the 400 MB texture (Chromium/ANGLE Metal). Flushed bands let it
 * recycle the staging as it goes: the GPU process peak of that open in VS Code
 * fell ~250 MB (~110 MB at 8192x8192). Warm opens took as long as before; the
 * first large open of a session renders ~50 ms slower (2 MiB bands: ~90 ms,
 * for the same saving in VS Code). Unflushed bands did not help. The texels
 * are the same either way.
 */
function uploadRows(gl: WebGL2RenderingContext, y: number, w: number, h: number,
	format: number, type: number, pixels: TypedPixelData): void {
	if (pixels.byteLength < BANDED_UPLOAD_MIN_BYTES || h < 2) {
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, h, format, type, pixels);
		return;
	}
	const rowElements = pixels.length / h;
	const rows = Math.max(1, Math.floor(UPLOAD_BAND_BYTES / (rowElements * pixels.BYTES_PER_ELEMENT)));
	for (let row = 0; row < h; row += rows) {
		const band = Math.min(rows, h - row);
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y + row, w, band, format, type,
			pixels.subarray(row * rowElements, (row + band) * rowElements));
		gl.flush();
	}
}

function setNearestClamp(gl: WebGL2RenderingContext): void {
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** Alpha of the colour for pixels with no value: 0 for 'transparent', else opaque. */

function nanAlpha(color: { r: number; g: number; b: number; a?: number }): number {
	return color.a ?? 255;
}
