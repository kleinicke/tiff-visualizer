import { unzipSync } from 'fflate';
import { decodeLayerPixels, getLayerMaskImageData, getLayerRealMaskImageData, initializeCanvas, readPsd } from 'ag-psd';
import { Inflate } from 'pako';
import UPNG from 'upng-js';
import type { DecodedLayeredPreview, LayeredRasterAsset, LayerNodeKind, LayerNodeSummary, LayeredDocumentSummary, LayeredPixelArray } from './layered-document.js';
import { blendModeStandIn, drawsBlendModeExactly, gimpBlendMode, gimpCompositing, importedBlendMode } from './document-blend-modes.js';
import { composite as compositeLayers, type Layer, type LayerAdjustment, type LayerCompositing } from './layer-compositor.js';
import { decodeKritaPaintDevice, fillWithPixel, KRITA_MASK, kritaColorSpaceLoss, kritaPixel } from './krita-paint-device.js';
import { paintPsdFill, psdFillColor, rasterizeVectorMask, vectorMaskBounds } from './psd-fills.js';
import { releaseBuffer } from './release-buffer.js';

const MAX_PREVIEW_PIXELS = 150_000_000;
const MAX_PREVIEW_BYTES = 600 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 512 * 1024 * 1024;
/** Real profiles stay below 4 MB; a damaged one must not fill the memory. */
const MAX_ICC_BYTES = 16 * 1024 * 1024;
/** The layer rasters of one document; past it the browser's tab would run out of memory. */
const MAX_LAYER_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_PSD_MEMORY_BYTES = 768 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

let psdCanvasInitialized = false;

function ensurePsdImageDataFactory(): void {
	if (psdCanvasInitialized) { return; }
	// readPsd(useImageData=true) only needs the ImageData factory. Supplying it
	// keeps decoding DOM-free and worker-safe, including for 8-bit RGBA data.
	initializeCanvas(
		(width: number, height: number) => ({ width, height }) as HTMLCanvasElement,
		(width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
	);
	psdCanvasInitialized = true;
}

function assertDimensions(width: number, height: number, bytesPerPixel = 4): void {
	if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
		throw new Error(`Invalid preview dimensions: ${width}x${height}`);
	}
	const pixels = width * height;
	if (!Number.isSafeInteger(pixels) || pixels > MAX_PREVIEW_PIXELS || pixels * bytesPerPixel > MAX_PREVIEW_BYTES) {
		throw new Error(`Preview dimensions exceed the safety limit: ${width}x${height}`);
	}
}

type PngRgbaDecoder = (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array } | null;
let fastPngRgba: PngRgbaDecoder | null = null;

/**
 * Where the core WebAssembly is loaded (the layered decode worker), embedded
 * PNGs decode in Rust, ~3.5x faster and byte for byte UPNG's `toRGBA8`; the
 * decoder returns null for the PNGs it leaves to UPNG.
 */
export function setFastPngRgbaDecoder(decoder: PngRgbaDecoder | null): void {
	fastPngRgba = decoder;
}

/**
 * Decodes `rows` rows of one PSD layer to RGBA (the Rust
 * `decode_psd_composite_rows`): `blob` holds each channel's rows in turn,
 * row `y` of channel `c` being `counts[c * rows + y]` bytes, and channel `c`
 * lands in RGBA sample `targets[c]`. With compression 2 or 3 (ZIP, as
 * Photoshop stores 16 and 32-bit layers; `decode_psd_zip_layer`) all rows of
 * channel `c` are one stream of `counts[c]` bytes. Samples of `depth` bits
 * come back as little-endian bytes. Throws when a row does not fill the width.
 */
export type PsdRowsDecoder = (
	blob: Uint8Array, counts: Uint32Array, width: number, rows: number,
	targets: Uint8Array, compression: number, grayscale: boolean, depth: PsdDepth,
) => Uint8Array;

type PsdDepth = 8 | 16 | 32;
type PsdLayerPixels = Uint8ClampedArray | Uint16Array | Float32Array;

let psdRowsDecoder: PsdRowsDecoder | null = null;

/**
 * Where the core WebAssembly is loaded (the layered decode worker), the
 * pixels of plain RGB and grayscale PSD layers decode in Rust, byte for
 * byte ag-psd's (`psdLayerRowPlan`), about ten times faster.
 */
export function setPsdRowsDecoder(decoder: PsdRowsDecoder | null): void {
	psdRowsDecoder = decoder;
}

function decodePngRgba(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
	const fast = fastPngRgba?.(bytes);
	if (fast) {
		assertDimensions(fast.width, fast.height, 4);
		return fast;
	}
	// Check the declared size before upng-js sizes its buffers and loops from
	// it: a damaged IHDR claiming 2^31 columns kept it busy for minutes.
	if (bytes.length < 24 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
		throw new Error('Embedded PNG has no IHDR header');
	}
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const pngWidth = header.getUint32(16), pngHeight = header.getUint32(20);
	assertDimensions(pngWidth, pngHeight, 4);
	if (bytes.length >= 29) {
		const depth = bytes[24], colorType = bytes[25], interlace = bytes[28];
		const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
		if (!channels || ![1, 2, 4, 8, 16].includes(depth) || interlace > 1) { throw new Error('Embedded PNG has an invalid IHDR header'); }
		// Deflate expands at most ~1032:1, so image data far larger than that
		// many times its IDAT bytes cannot be there; refuse before inflating.
		let idat = 0;
		for (let offset = 8; offset + 8 <= bytes.length;) {
			const length = header.getUint32(offset);
			if (offset + 12 + length > bytes.length) { throw new Error('Embedded PNG is truncated or damaged: a chunk runs past its end'); }
			if (bytes[offset + 4] === 0x49 && bytes[offset + 5] === 0x44 && bytes[offset + 6] === 0x41 && bytes[offset + 7] === 0x54) { idat += length; }
			offset += 12 + length;
		}
		const rowBytes = Math.ceil(pngWidth * channels * depth / 8) + 1;
		if (rowBytes * pngHeight > idat * 1032 + 1024) { throw new Error('Embedded PNG is truncated or damaged: its image data is too short for its size'); }
	}
	const encoded = new Uint8Array(bytes.byteLength);
	encoded.set(bytes);
	let png: ReturnType<typeof UPNG.decode>, frames: ArrayBuffer[];
	try {
		png = UPNG.decode(encoded.buffer);
		assertDimensions(png.width, png.height, 4);
		frames = UPNG.toRGBA8(png);
	} catch (error) {
		// upng-js and pako throw strings, or fail inside on damaged data.
		throw new Error(`Embedded PNG could not be decoded: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!frames?.[0] || frames[0].byteLength < png.width * png.height * 4) { throw new Error('Embedded PNG contains no decodable frame'); }
	return { width: png.width, height: png.height, data: new Uint8Array(frames[0], 0, png.width * png.height * 4) };
}

/** The ICC profile of a PNG file (`iCCP`), if it has one that unpacks. */
function pngIccProfile(png: Uint8Array): Uint8Array | undefined {
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	for (let at = 8; at + 12 <= png.length;) {
		const length = view.getUint32(at), type = view.getUint32(at + 4), end = at + 8 + length;
		if (end > png.length || type === 0x49444154) { return undefined; } // 'IDAT'
		if (type === 0x69434350) { // 'iCCP': name, 0, method, zlib data
			const name = png.subarray(at + 8, end).indexOf(0);
			if (name < 0) { return undefined; }
			const inflater = new Inflate({ chunkSize: 65536 });
			const chunks: Uint8Array[] = [];
			let size = 0;
			inflater.onData = chunk => {
				if ((size += (chunk as Uint8Array).length) > MAX_ICC_BYTES) { throw new Error('ICC profile is too large'); }
				chunks.push(chunk as Uint8Array);
			};
			try { inflater.push(png.subarray(at + 10 + name, end), true); } catch { return undefined; }
			if (inflater.err) { return undefined; }
			const profile = new Uint8Array(size);
			let offset = 0;
			for (const chunk of chunks) { profile.set(chunk, offset); offset += chunk.length; }
			return profile;
		}
		at = end + 4;
	}
	return undefined;
}

function xmlAttribute(source: string, name: string): string | undefined {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const match = source.match(new RegExp(`\\b${escaped}\\s*=\\s*["']([^"']*)["']`, 'i'));
	return match?.[1];
}

function decodeXml(bytes: Uint8Array | undefined): string {
	if (!bytes) { return ''; }
	return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function countMatches(source: string, expression: RegExp): number {
	let count = 0;
	while (expression.exec(source)) { count++; }
	return count;
}

/**
 * The start and end tags named `names` in document order. Quoted attribute
 * values may hold ">" (Qt, which writes Krita's files, does not escape it);
 * comments, CDATA and processing instructions are skipped.
 */
function* xmlTags(xml: string, names: string): Generator<{ tag: string; closing: boolean; empty: boolean; attrs: Record<string, string> }> {
	const tags = new RegExp(`<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<\\?[\\s\\S]*?\\?>|<\\s*(\\/?)\\s*(${names})\\b((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'gi');
	let match: RegExpExecArray | null;
	while ((match = tags.exec(xml))) {
		if (!match[2]) { continue; }
		yield { tag: match[2].toLowerCase(), closing: match[1] === '/', empty: /\/\s*$/.test(match[3]), attrs: parseXmlAttributes(match[3]) };
	}
}

interface OraXmlNode {
	tag: 'stack' | 'layer';
	attrs: Record<string, string>;
	children: OraXmlNode[];
}

function decodeXmlEntity(value: string): string {
	return value.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, entity => {
		const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
		if (named[entity]) { return named[entity]; }
		const hex = /^&#x([0-9a-f]+);$/i.exec(entity);
		const decimal = /^&#(\d+);$/.exec(entity);
		const code = hex ? parseInt(hex[1], 16) : decimal ? parseInt(decimal[1], 10) : NaN;
		return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
	});
}

function parseXmlAttributes(source: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const expression = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let match: RegExpExecArray | null;
	while ((match = expression.exec(source))) { attrs[match[1]] = decodeXmlEntity(match[2] ?? match[3] ?? ''); }
	return attrs;
}

/** Minimal, worker-safe parser for the stack/layer subset defined by OpenRaster. */
function parseOraTree(xml: string): OraXmlNode[] {
	const roots: OraXmlNode[] = [];
	const stack: OraXmlNode[] = [];
	let nodeCount = 0;
	for (const { tag, closing, empty, attrs } of xmlTags(xml, 'stack|layer')) {
		if (closing) {
			if (tag === 'stack' && stack.length) { stack.pop(); }
			continue;
		}
		const node: OraXmlNode = { tag: tag as 'stack' | 'layer', attrs, children: [] };
		if (++nodeCount > 100_000) { throw new Error('OpenRaster layer tree exceeds the node safety limit'); }
		const parent = stack[stack.length - 1];
		(parent ? parent.children : roots).push(node);
		if (tag === 'stack' && !empty) {
			if (stack.length >= 4096) { throw new Error('OpenRaster group nesting exceeds the safety limit'); }
			stack.push(node);
		}
	}
	return roots.length === 1 && roots[0].tag === 'stack' && !roots[0].attrs.name ? roots[0].children : roots;
}

function oraNumber(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function oraVisible(value: string | undefined): boolean { return value !== 'hidden'; }

function oraBlendMode(value: string | undefined): string {
	if (!value || value === 'svg:src-over' || value === 'normal') { return 'normal'; }
	const normalized = value.replace(/^svg:/, '').replace(/^krita:/, '');
	const aliases: Record<string, string> = {
		'multiply': 'multiply', 'screen': 'screen', 'overlay': 'overlay',
		'darken': 'darken', 'darken-only': 'darken', 'lighten': 'lighten', 'lighten-only': 'lighten',
		'difference': 'difference', 'diff': 'difference', 'exclusion': 'exclusion',
	};
	return aliases[normalized] || value;
}

/** Source blend mode of a group whose children composite onto the stack below it. */
const PASS_THROUGH = 'pass through';

function editableBlendMode(value: string | undefined): string {
	return oraBlendMode(value);
}

interface NumericLayerSidecar {
	sourcePath: string;
	dataPath: string;
	storage: 'uint8' | 'uint16' | 'float32' | 'float64';
	numericType: NonNullable<LayeredRasterAsset['sourceNumericType']>;
	width: number;
	height: number;
	channels: number;
	typeMax: number;
	isFloat: boolean;
	x: number;
	y: number;
}

function restoreNumericLayerSidecars(files: Record<string, Uint8Array>, assets: LayeredRasterAsset[], warnings: string[]): void {
	const manifestBytes = files['tiff-visualizer/numeric-layers.json'];
	if (!manifestBytes) { return; }
	try {
		const parsed = JSON.parse(new TextDecoder().decode(manifestBytes));
		if (parsed?.version !== 1 || !Array.isArray(parsed.layers)) { throw new Error('unsupported manifest version'); }
		let restored = 0;
		for (const entry of parsed.layers as NumericLayerSidecar[]) {
			const asset = assets.find(candidate => candidate.sourcePath === entry.sourcePath);
			const bytes = files[entry.dataPath];
			if (!asset || !bytes || !Number.isInteger(entry.width) || !Number.isInteger(entry.height)
				|| !Number.isInteger(entry.channels) || entry.width <= 0 || entry.height <= 0 || entry.channels < 1 || entry.channels > 4) { continue; }
			const count = entry.width * entry.height * entry.channels;
			const buffer = bytes.slice().buffer;
			let data: LayeredPixelArray;
			if (entry.storage === 'uint8') { data = new Uint8Array(buffer); }
			else if (entry.storage === 'uint16') { data = new Uint16Array(buffer); }
			else if (entry.storage === 'float64') { data = new Float64Array(buffer); }
			else { data = new Float32Array(buffer); }
			if (data.length !== count) { continue; }
			Object.assign(asset, {
				data, width: entry.width, height: entry.height, channels: entry.channels,
				isFloat: entry.isFloat, typeMax: entry.typeMax, sourceNumericType: entry.numericType,
				x: entry.x, y: entry.y, support: 'native' as const,
			});
			restored++;
		}
		if (restored) { warnings.push(`${restored} high-precision raster layer${restored === 1 ? '' : 's'} restored with exact Scientific Image Visualizer sample data`); }
	} catch (error) {
		warnings.push(`Scientific Image Visualizer high-precision layer metadata could not be restored: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/** Throws once the rasters of one document's layers would exceed `MAX_LAYER_BYTES`. */
function layerBudget(): (bytes: number) => void {
	let used = 0;
	return bytes => {
		if (used + bytes > MAX_LAYER_BYTES) { throw new Error('its pixels would exceed the memory limit for one document'); }
		used += bytes;
	};
}

function decodeOraResult(
	buffer: ArrayBuffer,
	previewName: string,
	decoded: { width: number; height: number; data: Uint8Array },
	xml: string,
	declaredWidth: number,
	declaredHeight: number,
	layersOnly = false,
): DecodedLayeredPreview {
	const xmlRoots = parseOraTree(xml);
	const sourcePaths = new Set<string>();
	const collectPaths = (nodes: OraXmlNode[]) => nodes.forEach(node => {
		if (node.tag === 'layer' && node.attrs.src) { sourcePaths.add(node.attrs.src.replace(/\\/g, '/').replace(/^\.\//, '')); }
		collectPaths(node.children);
	});
	collectPaths(xmlRoots);
	const layerFiles = unzipSelected(buffer, name => sourcePaths.has(name) || name.startsWith('tiff-visualizer/'));
	const assets: LayeredRasterAsset[] = [];
	const warnings: string[] = [];
	if (!xml.trim()) { warnings.push('OpenRaster stack.xml is missing; only the integrated preview is available'); }
	let nodeSequence = 0;
	const reserve = layerBudget();
	const buildNodes = (nodes: OraXmlNode[], groupPath: string[] = [], groupIds: string[] = [], parentId: string | undefined = undefined, inheritedX = 0, inheritedY = 0): LayerNodeSummary[] => nodes.map(node => {
		const id = `ora-node-${nodeSequence++}`;
		const name = node.attrs.name || (node.tag === 'stack' ? 'Group' : `Layer ${nodeSequence}`);
		const x = inheritedX + Math.trunc(oraNumber(node.attrs.x, 0));
		const y = inheritedY + Math.trunc(oraNumber(node.attrs.y, 0));
		const opacity = Math.max(0, Math.min(1, oraNumber(node.attrs.opacity, 1)));
		const visible = oraVisible(node.attrs.visibility);
		const sourceMode = oraBlendMode(node.attrs['composite-op']);
		// OpenRaster's default isolation="auto" isolates a stack only when its
		// opacity or composite-op needs it; otherwise its children blend
		// straight onto the layers below (pass-through).
		const blendMode = node.tag === 'stack' && sourceMode === 'normal' && opacity >= 1 && (node.attrs.isolation || 'auto') !== 'isolate'
			? PASS_THROUGH : sourceMode;
		const support = drawsBlendModeExactly(blendMode) ? 'native' : 'approximate';
		if (!drawsBlendModeExactly(blendMode)) { warnings.push(`“${name}” uses ${blendMode}; reconstruction currently approximates it as ${blendModeStandIn(blendMode)}`); }
		const summary: LayerNodeSummary = { id, name, kind: node.tag === 'stack' ? 'group' : 'raster', support, visible, opacity, blendMode, left: x, top: y };
		if (node.tag === 'stack') {
			assets.push({ nodeId: id, name, sourcePath: '', kind: 'group', parentId, width: declaredWidth, height: declaredHeight, x: 0, y: 0, opacity, visible, blendMode, groupPath, groupIds, support });
			summary.children = buildNodes(node.children, [...groupPath, name], [...groupIds, id], id, x, y);
			return summary;
		}
		const path = (node.attrs.src || '').replace(/\\/g, '/').replace(/^\.\//, '');
		const bytes = layerFiles[path];
		if (!bytes) {
			summary.support = 'unsupported'; summary.warnings = [`Missing layer entry: ${path || '(none)'}`];
			warnings.push(`Layer “${name}” has no decodable source entry`);
			return summary;
		}
		try {
			const png = decodePngRgba(bytes);
			reserve(png.data.length);
			summary.width = png.width; summary.height = png.height;
			assets.push({ nodeId: id, name, sourcePath: path, kind: 'raster', parentId, data: png.data, width: png.width, height: png.height, x, y, opacity, visible, blendMode, groupPath, groupIds, support });
		} catch (error) {
			summary.support = 'unsupported'; summary.warnings = [error instanceof Error ? error.message : String(error)];
			warnings.push(`Layer “${name}” could not be decoded: ${summary.warnings[0]}`);
		}
		return summary;
	});
	const root = buildNodes(xmlRoots);
	restoreNumericLayerSidecars(layerFiles, assets, warnings);
	const document: LayeredDocumentSummary = {
		format: 'ora', width: declaredWidth, height: declaredHeight, bitDepth: 8, colorMode: 'RGBA',
		previewKind: 'merged', previewIsAuthoritative: previewName === MERGED_IMAGE &&
			(layersOnly || (decoded.width === declaredWidth && decoded.height === declaredHeight)),
		previewWidth: decoded.width, previewHeight: decoded.height, layerCount: assets.length, rasterLayerCount: rasterAssetCount(assets), root, warnings,
		...(previewName === MERGED_IMAGE ? {} : { compositeMissing: true }),
	};
	return {
		...decoded, channels: 4, bitDepth: 8, sampleFormat: 1,
		layerAssets: assets,
		formatLabel: 'OpenRaster integrated preview', formatType: 'ora', document,
		metadata: { container: 'ZIP', previewEntry: previewName, previewAuthoritative: document.previewIsAuthoritative, layerCount: assets.length, documentWidth: declaredWidth, documentHeight: declaredHeight, layersOnly },
	};
}

interface KraXmlNode {
	attrs: Record<string, string>;
	children: KraXmlNode[];
	masks: Record<string, string>[];
}

function parseKraTree(xml: string): KraXmlNode[] {
	const roots: KraXmlNode[] = [], stack: KraXmlNode[] = [];
	let count = 0;
	for (const { tag, closing, empty, attrs } of xmlTags(xml, 'layer|mask')) {
		if (closing) { if (tag === 'layer' && stack.length) { stack.pop(); } continue; }
		if (++count > 100_000) { throw new Error('Krita layer tree exceeds the node safety limit'); }
		if (tag === 'mask') {
			stack[stack.length - 1]?.masks.push(attrs);
			continue;
		}
		const node: KraXmlNode = { attrs, children: [], masks: [] };
		const parent = stack[stack.length - 1];
		(parent ? parent.children : roots).push(node);
		if (!empty) { stack.push(node); }
	}
	return roots;
}

function kraEntryPath(files: Record<string, Uint8Array>, documentName: string, filename: string, suffix = ''): string | undefined {
	const normalized = filename.replace(/\\/g, '/').replace(/^\/+/, '') + suffix;
	const candidates = [`${documentName}/layers/${normalized}`, `layers/${normalized}`];
	return candidates.find(path => !!files[path]) || Object.keys(files).find(path => path.endsWith(`/layers/${normalized}`));
}

function filterConfigParams(xml: string): Record<string, string> {
	const params: Record<string, string> = {};
	const expression = /<(?:param|property)\b([^>]*)>([\s\S]*?)<\/(?:param|property)\s*>/gi;
	let match: RegExpExecArray | null, count = 0;
	while ((match = expression.exec(xml))) {
		if (++count > 10_000) { throw new Error('Filter configuration exceeds the parameter safety limit'); }
		const name = parseXmlAttributes(match[1]).name;
		if (name) { params[name] = decodeXmlEntity(match[2].replace(/<[^>]*>/g, '').trim()); }
	}
	return params;
}

function configNumber(params: Record<string, string>, names: string[], fallback: number): number {
	for (const name of names) {
		const value = Number(params[name]);
		if (Number.isFinite(value)) { return value; }
	}
	return fallback;
}

function configBool(params: Record<string, string>, names: string[], fallback = false): boolean {
	for (const name of names) {
		if (!(name in params)) { continue; }
		return /^(?:1|true|yes|on)$/i.test(params[name]);
	}
	return fallback;
}

/** Translate the stable/common subset of Krita filter configurations. */
function kraAdjustment(filterName: string | undefined, xml: string): LayerAdjustment | undefined {
	const id = (filterName || xmlAttribute(xml, 'name') || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
	const params = filterConfigParams(xml);
	if (id === 'levels') {
		const compact = (params.lightness || '').split(';').map(Number);
		const values = compact.length >= 5 && compact.every(Number.isFinite) ? compact : [
			configNumber(params, ['blackvalue'], 0) / 255,
			configNumber(params, ['whitevalue'], 255) / 255,
			configNumber(params, ['gammavalue'], 1),
			configNumber(params, ['outblackvalue'], 0) / 255,
			configNumber(params, ['outwhitevalue'], 255) / 255,
		];
		return { type: 'levels', rgb: { shadowInput: values[0] * 255, highlightInput: values[1] * 255, midtoneInput: values[2], shadowOutput: values[3] * 255, highlightOutput: values[4] * 255 } };
	}
	if (['hsvadjustment', 'huesaturation', 'hsladjustment'].includes(id)) {
		const colorizeEnabled = configBool(params, ['colorize']);
		const values = {
			hue: configNumber(params, ['h', 'hue'], 0),
			saturation: configNumber(params, ['s', 'saturation'], colorizeEnabled ? 100 : 0),
			lightness: configNumber(params, ['v', 'l', 'lightness', 'value'], 0),
		};
		return colorizeEnabled
			? { type: 'hue/saturation', master: { hue: 0, saturation: 0, lightness: 0 }, colorize: values, colorizeEnabled: true }
			: { type: 'hue/saturation', master: values, colorize: { hue: 0, saturation: 100, lightness: 0 }, colorizeEnabled: false };
	}
	if (id === 'invert') { return { type: 'invert' }; }
	if (id === 'threshold') { return { type: 'threshold', level: configNumber(params, ['threshold', 'level', 'value'], 128) }; }
	if (id === 'posterize') { return { type: 'posterize', levels: configNumber(params, ['steps', 'levels', 'value'], 4) }; }
	if (['brightnesscontrast', 'brightnessandcontrast'].includes(id)) {
		return { type: 'brightness/contrast', brightness: configNumber(params, ['brightness'], 0), contrast: configNumber(params, ['contrast'], 0), formula: 'gimp' };
	}
	if (id === 'colorbalance') {
		const range = (prefix: string) => ({
			cyanRed: configNumber(params, [`${prefix}_cyan_red`, `${prefix}CyanRed`, `cyan_red_${prefix}`], 0),
			magentaGreen: configNumber(params, [`${prefix}_magenta_green`, `${prefix}MagentaGreen`, `magenta_green_${prefix}`], 0),
			yellowBlue: configNumber(params, [`${prefix}_yellow_blue`, `${prefix}YellowBlue`, `yellow_blue_${prefix}`], 0),
		});
		return { type: 'color balance', shadows: range('shadows'), midtones: range('midtones'), highlights: range('highlights'), preserveLuminosity: configBool(params, ['preserve_luminosity', 'preserveLuminosity'], true) };
	}
	return undefined;
}

/** Where a layer's or mask's paint device starts on the canvas; whole pixels in Krita. */
function kraNodePosition(attrs: Record<string, string | undefined>): { x: number; y: number } {
	return { x: Math.trunc(oraNumber(attrs.x, 0)), y: Math.trunc(oraNumber(attrs.y, 0)) };
}

/**
 * Krita's "inherit alpha" disables the alpha channel in `channelflags`, a
 * '1'/'0' string per colour-space channel with alpha last (BGRA, GrayA, CMYKA).
 */
function kraInheritsAlpha(attrs: Record<string, string | undefined>): boolean {
	const flags = attrs.channelflags || '';
	return (flags.length > 1 && flags[flags.length - 1] === '0') || attrs.alphainheritance === '1' || attrs.inheritalpha === '1' || attrs.clipping === '1';
}

/** `nodetype` since syntax version 2; version 1 has `layertype`, empty for paint layers. */
function kraNodeType(attrs: Record<string, string | undefined>): string {
	return (attrs.nodetype ?? (attrs.layertype || 'paintlayer')).toLowerCase();
}

/** A solid fill layer, the one generator drawn here. */
function kraIsFill(attrs: Record<string, string | undefined>): boolean {
	return kraNodeType(attrs) === 'generatorlayer' && attrs.generatorname === 'color';
}

function kraHasPixels(attrs: Record<string, string | undefined>): boolean {
	return kraNodeType(attrs) === 'paintlayer' || kraIsFill(attrs);
}

interface KraFrame { file: string; x: number; y: number }

/**
 * The frame an animated layer or mask shows at `time`: the last key at or
 * before it, with the frame's own file and offset (KisRasterKeyframeChannel).
 */
function kraFrameAt(keyframes: string, time: number): KraFrame | undefined {
	let current: KraFrame | undefined, frame: KraFrame | undefined, frameTime = -Infinity;
	for (const { tag, closing, attrs } of xmlTags(keyframes, 'keyframe|offset')) {
		if (closing) { continue; }
		if (tag === 'offset') { if (current) { Object.assign(current, kraNodePosition(attrs)); } continue; }
		current = attrs.frame ? { file: attrs.frame, x: 0, y: 0 } : undefined;
		const at = oraNumber(attrs.time, 0);
		// Files begin with a key at 0; without one, the first key is shown early.
		if (current && (!frame || (at <= time ? at > frameTime || frameTime > time : at < frameTime))) { frame = current; frameTime = at; }
	}
	return frame;
}

/** The colour of a solid fill layer (generator "color") as R, G and B from 0 to 1. */
function kraFillColor(config: string): [number, number, number] | undefined {
	const attrs = parseXmlAttributes(/<(?:s?RGB|Gray)\b([^>]*)>/.exec(config)?.[1] || '');
	const gray = Number(attrs.g);
	const color = [attrs.r ?? gray, gray, attrs.b ?? gray].map(Number);
	return attrs.g !== undefined && color.every(Number.isFinite) ? color.map(value => Math.max(0, Math.min(1, value))) as [number, number, number] : undefined;
}

type RasterMask = NonNullable<LayeredRasterAsset['rasterMask']>;

/** Two masks as one: their product where both have pixels. */
function multiplyMasks(a: RasterMask, b: RasterMask): RasterMask {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	const width = Math.max(1, Math.min(a.x + a.width, b.x + b.width) - x), height = Math.max(1, Math.min(a.y + a.height, b.y + b.height) - y);
	const data = new Uint8Array(width * height);
	const sample = (mask: RasterMask, column: number, row: number) =>
		column < mask.width && row < mask.height ? mask.data[row * mask.width + column] : 0;
	for (let row = 0, target = 0; row < height; row++) {
		for (let column = 0; column < width; column++, target++) {
			data[target] = Math.round(sample(a, x - a.x + column, y - a.y + row) * sample(b, x - b.x + column, y - b.y + row) / 255);
		}
	}
	return { data, width, height, channels: 1, typeMax: 255, x, y };
}

/** `ProjectionBackgroundColor`, which Krita paints below all layers, unless it is transparent. */
function kraCanvasBackground(xml: string, colorSpace: string): ReturnType<typeof kritaPixel> {
	const encoded = /<ProjectionBackgroundColor\b[^>]*\bColorData="([^"]*)"/.exec(xml)?.[1];
	if (!encoded) { return undefined; }
	let bytes: Uint8Array;
	try { bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0)); } catch { return undefined; }
	const pixel = kritaPixel(bytes, colorSpace);
	return pixel?.data[3] ? pixel : undefined;
}

function decodeKraResult(
	buffer: ArrayBuffer,
	previewName: string,
	decoded: { width: number; height: number; data: Uint8Array },
	xml: string,
	declaredWidth: number,
	declaredHeight: number,
	layersOnly = false,
): DecodedLayeredPreview {
	const roots = parseKraTree(xml);
	const documentName = xmlAttribute(xml, 'name') || '';
	const imageColorSpace = xmlAttribute(xml, 'colorspacename') || 'RGBA';
	const lossyColorSpaces = new Set<string>();
	const entries: Record<string, string>[] = [];
	const collect = (nodes: KraXmlNode[]) => nodes.forEach(node => { entries.push(node.attrs, ...node.masks); collect(node.children); });
	collect(roots);

	// The keyframe lists come first: only the frames on display are unpacked.
	const layerEntry = (name: string) => /(?:^|\/)layers\/([^/]+)$/.exec(name)?.[1];
	const keyframeFiles = new Set(entries.map(attrs => attrs.keyframes).filter(Boolean));
	const animation = keyframeFiles.size ? unzipSelected(buffer, name => keyframeFiles.has(layerEntry(name) || '') || name.endsWith('/animation/index.xml')) : {};
	const animationIndex = Object.keys(animation).find(name => name.endsWith('/animation/index.xml'));
	const currentTime = [xml, animationIndex ? decodeXml(animation[animationIndex]) : '']
		.map(source => /<currentTime\b[^>]*\bvalue="(-?\d+)"/.exec(source)?.[1]).find(value => value !== undefined);
	const frames = new Map<Record<string, string>, KraFrame>();
	for (const attrs of entries) {
		const keyframePath = attrs.keyframes && kraEntryPath(animation, documentName, attrs.keyframes);
		const frame = keyframePath ? kraFrameAt(decodeXml(animation[keyframePath]), Number(currentTime ?? 0)) : undefined;
		if (frame) { frames.set(attrs, frame); }
	}
	const wanted = new Set<string>();
	for (const attrs of entries) {
		const frame = frames.get(attrs);
		if (frame) { wanted.add(frame.file).add(`${frame.file}.defaultpixel`); }
		if (!attrs.filename) { continue; }
		for (const suffix of ['', '.pixelselection']) if (!frame || !frame.file.startsWith(attrs.filename + suffix)) {
			wanted.add(attrs.filename + suffix).add(`${attrs.filename + suffix}.defaultpixel`);
		}
		wanted.add(`${attrs.filename}.filterconfig`);
	}
	const files = unzipSelected(buffer, name => name.startsWith('tiff-visualizer/') || name.endsWith('/annotations/icc') || wanted.has(layerEntry(name) || ''));
	// The layers are in the document's colours. The merged image says its own.
	const documentProfile = layersOnly && /^(RGBA|GRAYA)(16)?$/.test(imageColorSpace) ? files[Object.keys(files).find(name => name.endsWith('/annotations/icc')) || ''] : undefined;
	const profile = layersOnly ? { iccProfile: documentProfile, iccChannels: imageColorSpace.startsWith('GRAY') ? 1 as const : 3 as const } : {};

	const assets: LayeredRasterAsset[] = [], warnings: string[] = [];
	const reserve = layerBudget();
	/** The stored pixels of a node, at the frame on display; undefined without any. */
	const readDevice = (attrs: Record<string, string>, colorSpace: string) => {
		const suffix = colorSpace === KRITA_MASK ? '.pixelselection' : '';
		const frame = frames.get(attrs);
		const path = attrs.filename && (frame ? kraEntryPath(files, documentName, frame.file) : kraEntryPath(files, documentName, attrs.filename, suffix));
		if (!path) { return undefined; }
		const defaultPath = kraEntryPath(files, documentName, frame ? frame.file : attrs.filename + suffix, '.defaultpixel');
		return { path, ...decodeKritaPaintDevice(files[path], declaredWidth, declaredHeight, colorSpace, frame ?? kraNodePosition(attrs), defaultPath ? files[defaultPath] : undefined, reserve) };
	};
	const readMask = (attrs: Record<string, string>): RasterMask | undefined => {
		const device = readDevice(attrs, KRITA_MASK);
		return device && { data: device.data as Uint8Array, width: device.width, height: device.height, channels: 1, typeMax: 255, x: device.x, y: device.y };
	};
	const maskType = (mask: Record<string, string>) => (mask.nodetype || '').toLowerCase();
	const canvasFill = (pixel: ArrayLike<number>, typeMax: number) => {
		reserve(declaredWidth * declaredHeight * (typeMax === 255 ? 4 : 8));
		const data = typeMax === 255 ? new Uint8Array(declaredWidth * declaredHeight * 4) : new Uint16Array(declaredWidth * declaredHeight * 4);
		fillWithPixel(data, pixel);
		return { data, typeMax, x: 0, y: 0, width: declaredWidth, height: declaredHeight };
	};

	/** The visible transparency masks of a node, multiplied into its own. */
	const applyTransparencyMasks = (asset: LayeredRasterAsset, node: KraXmlNode): void => {
		for (const mask of node.masks) {
			if (maskType(mask) !== 'transparencymask' || mask.visible === '0' || !mask.filename) { continue; }
			const owner = asset.kind === 'group' ? `group “${asset.name}”` : `“${asset.name}”`;
			try {
				const raster = readMask(mask);
				if (!raster) { warnings.push(`Transparency mask for ${owner} has no pixel data`); continue; }
				asset.rasterMask = asset.rasterMask ? multiplyMasks(asset.rasterMask, raster) : raster;
			} catch (error) { warnings.push(`Transparency mask for ${owner} could not be decoded: ${error instanceof Error ? error.message : String(error)}`); }
		}
	};
	/** The visible filter masks of a layer, as adjustments clipped to it. */
	const filterMasks = (node: KraXmlNode, owner: LayeredRasterAsset): LayeredRasterAsset[] => {
		const filters: LayeredRasterAsset[] = [];
		node.masks.forEach((mask, index) => {
			if (maskType(mask) !== 'filtermask' || mask.visible === '0' || !mask.filename) { return; }
			const configPath = kraEntryPath(files, documentName, mask.filename, '.filterconfig');
			const adjustment = configPath ? kraAdjustment(mask.filtername, decodeXml(files[configPath])) : undefined;
			if (!adjustment) {
				warnings.push(`Krita filter mask “${mask.name || mask.filename}” uses unsupported filter “${mask.filtername || 'unknown'}”`);
				return;
			}
			filters.push({
				nodeId: mask.uuid || `${owner.nodeId}-filter-${index}`, name: mask.name || mask.filtername || `Filter ${index + 1}`,
				sourcePath: configPath || '', kind: 'adjustment', adjustment, parentId: owner.parentId,
				width: declaredWidth, height: declaredHeight, x: 0, y: 0, opacity: 1, visible: true, blendMode: 'normal',
				groupPath: owner.groupPath, groupIds: owner.groupIds, support: 'approximate', clipped: true, rasterMask: readMask(mask),
			});
		});
		return filters;
	};

	/** Assets of a node before its transparency masks, for clones of it: its filter masks, then itself. */
	const sources = new Map<string, { asset: LayeredRasterAsset; filters: LayeredRasterAsset[] }>();
	const clones: { node: KraXmlNode; asset: LayeredRasterAsset; summary: LayerNodeSummary }[] = [];
	let sequence = 0;
	const build = (nodes: KraXmlNode[], parentId?: string, groupPath: string[] = [], groupIds: string[] = [], passedOpacity = 1): LayerNodeSummary[] => nodes.map((node, nodeIndex) => {
		const attrs = node.attrs, id = attrs.uuid || `kra-node-${sequence++}`, name = attrs.name || `Layer ${sequence}`;
		const { x, y } = kraNodePosition(attrs);
		const nodeType = kraNodeType(attrs);
		const isFill = kraIsFill(attrs), isClone = nodeType === 'clonelayer';
		const kind: LayerNodeKind = nodeType === 'grouplayer' ? 'group' : kraHasPixels(attrs) || isClone ? 'raster' : nodeType === 'shapelayer' || nodeType.includes('vector') ? 'vector' : nodeType === 'adjustmentlayer' ? 'adjustment' : 'unknown';
		const visible = attrs.visible !== '0';
		const passThrough = kind === 'group' && attrs.passthrough === '1';
		// Krita gives the opacity of a pass-through group to each of its
		// children and ignores its masks (KisProjectionLeaf).
		const ownOpacity = passedOpacity * Math.max(0, Math.min(1, oraNumber(attrs.opacity, 255) / 255)), opacity = passThrough ? 1 : ownOpacity;
		const blendMode = passThrough ? PASS_THROUGH : editableBlendMode(attrs.compositeop);
		const support: LayerNodeSummary['support'] = kind === 'group' || kind === 'raster' ? (drawsBlendModeExactly(blendMode) ? 'native' : 'approximate') : 'unsupported';
		const summary: LayerNodeSummary = { id, name, kind, support, visible, opacity, blendMode, left: x, top: y };
		if ((kind === 'group' || kind === 'raster') && !drawsBlendModeExactly(blendMode)) { warnings.push(`“${name}” uses Krita's ${blendMode}; reconstruction currently approximates it as ${blendModeStandIn(blendMode)}`); }
		for (const mask of node.masks) {
			const type = maskType(mask);
			if (mask.visible !== '0' && (type === 'transformmask' || type === 'colorizemask' || (type === 'filtermask' && kind === 'group'))) {
				warnings.push(`The ${type.replace('mask', ' mask')} of “${name}” is not applied`);
			}
		}
		// Every surface has its position on the canvas already applied, and a
		// layer without pixels of its own covers the canvas.
		const asset: LayeredRasterAsset = {
			nodeId: id, name, sourcePath: '', kind: kind === 'group' || kind === 'adjustment' ? kind : 'raster', parentId,
			width: declaredWidth, height: declaredHeight, x: 0, y: 0, opacity, visible, blendMode, groupPath, groupIds, support,
		};
		if (kind === 'group') {
			if (passThrough && ownOpacity < 1) { warnings.push(`The opacity of pass-through group “${name}” is given to its layers, as Krita does`); }
			if (passThrough && node.masks.some(mask => maskType(mask) === 'transparencymask' && mask.visible !== '0')) { warnings.push(`The mask of pass-through group “${name}” is ignored, as in Krita`); }
			if (!passThrough) { applyTransparencyMasks(asset, node); }
			assets.push(asset);
			sources.set(id, { asset, filters: [] });
			summary.children = build(node.children, id, [...groupPath, name], [...groupIds, id], passThrough ? ownOpacity : 1);
			return summary;
		}
		if (kind === 'adjustment' && attrs.filename) {
			const configPath = kraEntryPath(files, documentName, attrs.filename, '.filterconfig');
			const adjustment = configPath ? kraAdjustment(attrs.filtername, decodeXml(files[configPath])) : undefined;
			if (adjustment) {
				summary.support = 'approximate';
				assets.push({ ...asset, sourcePath: configPath || '', adjustment, support: 'approximate', rasterMask: readMask(attrs) });
			} else {
				warnings.push(`Krita adjustment layer “${name}” uses unsupported filter “${attrs.filtername || 'unknown'}”`);
			}
			return summary;
		}
		if (kind !== 'raster' || (!attrs.filename && !isClone)) {
			warnings.push(`Krita ${nodeType || 'unknown'} node “${name}” is not an ordinary paint layer`);
			return summary;
		}
		if (kraInheritsAlpha(attrs)) {
			asset.clipped = true;
			if (nodes.slice(nodeIndex + 1).filter(sibling => !kraInheritsAlpha(sibling.attrs)).length > 1) {
				// Krita clips to everything below in the group, not to the nearest layer.
				asset.support = 'approximate'; summary.support = 'approximate';
				warnings.push(`Krita layer “${name}” inherits alpha from several layers and is clipped to the nearest one`);
			}
		}
		if (isClone) {
			assets.push(asset);
			clones.push({ node, asset, summary });
			return summary;
		}
		try {
			if (isFill) {
				const configPath = kraEntryPath(files, documentName, attrs.filename, '.filterconfig');
				const color = configPath && kraFillColor(decodeXml(files[configPath]));
				if (!color) { throw new Error('its colour could not be read'); }
				const typeMax = imageColorSpace.endsWith('16') && !imageColorSpace.endsWith('F16') ? 65535 : 255;
				Object.assign(asset, canvasFill([...color, 1].map(value => Math.round(value * typeMax)), typeMax), { sourcePath: configPath, rasterMask: readMask(attrs) });
			} else {
				const colorSpace = attrs.colorspacename || imageColorSpace;
				const device = readDevice(attrs, colorSpace);
				if (!device) { throw new Error(`Missing paint data for ${attrs.filename}`); }
				const { path, ...raster } = device;
				Object.assign(asset, raster, { sourcePath: path });
				if (kritaColorSpaceLoss(colorSpace)) {
					lossyColorSpaces.add(colorSpace);
					asset.support = 'approximate'; summary.support = 'approximate';
				}
			}
			const filters = filterMasks(node, asset);
			sources.set(id, { asset: { ...asset }, filters });
			applyTransparencyMasks(asset, node);
			// layerAssets are source-order (top-to-bottom), so attached filter
			// masks precede the paint layer they affect.
			assets.push(...filters, asset);
		} catch (error) {
			summary.support = 'unsupported';
			summary.warnings = [error instanceof Error ? error.message : String(error)];
			warnings.push(`Krita ${isFill ? 'fill' : 'paint'} layer “${name}” could not be decoded: ${summary.warnings[0]}`);
		}
		return summary;
	});
	const root = build(roots);
	resolveKraClones(clones, assets, sources, applyTransparencyMasks, filterMasks, warnings);

	const reduced = [...lossyColorSpaces].filter(id => kritaColorSpaceLoss(id) === 'reduced');
	const converted = [...lossyColorSpaces].filter(id => kritaColorSpaceLoss(id) === 'converted');
	if (reduced.length) { warnings.push(`Krita ${reduced.join(', ')} layers are shown and composited as 8-bit sRGB; their original samples are not kept`); }
	if (converted.length) { warnings.push(`Krita ${converted.join(', ')} layers are converted to RGB without their colour profile and composited as RGB`); }
	const layerCount = flattenNodeCount(root);
	const background = kraCanvasBackground(xml, imageColorSpace);
	if (background) {
		const id = 'kra-canvas-background', name = 'Canvas background';
		assets.push({ nodeId: id, name, sourcePath: '', kind: 'raster', ...canvasFill(background.data, background.typeMax), opacity: 1, visible: true, blendMode: 'normal', groupPath: [], groupIds: [], support: 'native' });
		root.push({ id, name, kind: 'raster', support: 'native', visible: true, opacity: 1, blendMode: 'normal', left: 0, top: 0 });
	}
	restoreNumericLayerSidecars(files, assets, warnings);
	const document: LayeredDocumentSummary = {
		format: 'kra', width: declaredWidth, height: declaredHeight, bitDepth: 8, colorMode: xmlAttribute(xml, 'colorspacename') || 'RGBA',
		previewKind: 'merged', previewIsAuthoritative: previewName === MERGED_IMAGE && (layersOnly || decoded.width === declaredWidth && decoded.height === declaredHeight),
		previewWidth: decoded.width, previewHeight: decoded.height, layerCount, rasterLayerCount: rasterAssetCount(assets), root, warnings,
		...(previewName === MERGED_IMAGE ? {} : { compositeMissing: true }),
	};
	return { ...decoded, ...profile, channels: 4, bitDepth: 8, sampleFormat: 1, layerAssets: assets, formatLabel: 'Krita integrated preview', formatType: 'kra', document, metadata: { container: 'ZIP', previewEntry: previewName, previewAuthoritative: document.previewIsAuthoritative, layerCount: document.layerCount, editableNodeCount: assets.length, documentWidth: declaredWidth, documentHeight: declaredHeight, layersOnly } };
}

/**
 * Gives each clone layer the pixels of its source, moved by its own position.
 * A clone draws its source before (clonetype 1) or after its masks (0), but
 * never its opacity or blend mode (KisCloneLayer::original). The buffers are
 * shared. A cloned group brings a copy of the layers in it.
 */
function resolveKraClones(
	clones: { node: KraXmlNode; asset: LayeredRasterAsset; summary: LayerNodeSummary }[],
	assets: LayeredRasterAsset[],
	sources: Map<string, { asset: LayeredRasterAsset; filters: LayeredRasterAsset[] }>,
	applyTransparencyMasks: (asset: LayeredRasterAsset, node: KraXmlNode) => void,
	filterMasks: (node: KraXmlNode, owner: LayeredRasterAsset) => LayeredRasterAsset[],
	warnings: string[],
): void {
	const pending = new Map(clones.map(clone => [clone.asset.nodeId, clone]));
	// Groups and adjustments cover the canvas; only their masks have a place.
	const moved = (asset: LayeredRasterAsset, { x, y }: { x: number; y: number }): LayeredRasterAsset => ({
		...asset, ...(asset.data && { x: asset.x + x, y: asset.y + y }),
		rasterMask: asset.rasterMask && { ...asset.rasterMask, x: asset.rasterMask.x + x, y: asset.rasterMask.y + y },
	});
	const resolve = (clone: typeof clones[number]): void => {
		const { node, asset, summary } = clone, { attrs } = node, id = asset.nodeId;
		pending.delete(id);
		const sourceId = attrs.clonefromuuid && !/^\{?[0-]*\}?$/.test(attrs.clonefromuuid)
			? attrs.clonefromuuid : assets.find(candidate => candidate.name === attrs.clonefrom && candidate.kind !== 'adjustment')?.nodeId ?? '';
		const waiting = pending.get(sourceId);
		if (waiting) { resolve(waiting); }
		const source = sources.get(sourceId), index = assets.indexOf(asset);
		if (!source || source.asset.groupIds.includes(id) || asset.groupIds.includes(sourceId)) {
			assets.splice(index, 1);
			summary.support = 'unsupported';
			warnings.push(`Krita clone layer “${asset.name}” is not shown because its source “${attrs.clonefrom || 'unknown'}” is missing or not supported`);
			return;
		}
		const offset = kraNodePosition(attrs), masked = attrs.clonetype !== '1';
		const drawn = masked ? assets.find(candidate => candidate.nodeId === sourceId) || source.asset : source.asset;
		const { data, typeMax, width, height, x, y, rasterMask, kind, sourcePath } = moved(drawn, offset);
		Object.assign(asset, { data, typeMax, width, height, x, y, rasterMask: masked || kind !== 'group' ? rasterMask : undefined, kind, sourcePath: kind === 'group' ? '' : `${sourcePath}#${id}` });
		if (source.asset.support === 'approximate') { asset.support = 'approximate'; summary.support = 'approximate'; }
		const own = { parentId: asset.parentId, groupPath: asset.groupPath, groupIds: asset.groupIds };
		const inherited = masked ? source.filters.map(filter => ({ ...moved(filter, offset), ...own, nodeId: `${id}/${filter.nodeId}` })) : [];
		const filters = [...filterMasks(node, asset), ...inherited];
		sources.set(id, { asset: { ...asset }, filters });
		applyTransparencyMasks(asset, node);
		const children: LayeredRasterAsset[] = kind !== 'group' ? [] : assets.filter(candidate => candidate.groupIds.includes(sourceId)).map(child => {
			const depth = child.groupIds.indexOf(sourceId);
			const renamed = (value: string) => value === sourceId ? id : `${id}/${value}`;
			return {
				...moved(child, offset), nodeId: `${id}/${child.nodeId}`, sourcePath: child.sourcePath && `${child.sourcePath}#${id}`,
				parentId: child.parentId && renamed(child.parentId),
				groupIds: [...asset.groupIds, ...child.groupIds.slice(depth).map(renamed)],
				groupPath: [...asset.groupPath, asset.name, ...child.groupPath.slice(depth + 1)],
			};
		});
		assets.splice(index, 1, ...filters, asset, ...children);
	};
	for (const clone of clones) { if (pending.has(clone.asset.nodeId)) { resolve(clone); } }
}

function unzipSelected(buffer: ArrayBuffer, wanted: (name: string) => boolean): Record<string, Uint8Array> {
	let selectedBytes = 0;
	return unzipSync(new Uint8Array(buffer), {
		filter(file) {
			const safeName = file.name.replace(/\\/g, '/');
			if (safeName.startsWith('/') || safeName.split('/').includes('..')) {
				throw new Error(`Unsafe ZIP entry path: ${file.name}`);
			}
			if (!wanted(safeName)) { return false; }
			if (file.originalSize > MAX_ZIP_ENTRY_BYTES) {
				throw new Error(`ZIP entry is too large: ${file.name}`);
			}
			selectedBytes += file.originalSize;
			if (selectedBytes > MAX_ZIP_ENTRY_BYTES) {
				throw new Error('Selected ZIP preview entries exceed the memory limit');
			}
			return true;
		},
	});
}

/** The full-size flattened image that ORA and KRA documents carry. */
const MERGED_IMAGE = 'mergedimage.png';

/** Layers with pixels in an ORA or KRA document, from its layer tree alone. */
function countArchiveRasterLayers(format: 'ora' | 'kra', xml: string): number {
	let count = 0;
	for (const { tag, closing, attrs } of xmlTags(xml, 'layer')) {
		if (tag === 'layer' && !closing && (format === 'ora' ? !!attrs.src : kraHasPixels(attrs))) { count++; }
	}
	return count;
}

function archivePreviewResult(
	format: 'ora' | 'kra',
	buffer: ArrayBuffer,
	options: { previewOnly?: boolean; layersOnly?: boolean } = {},
): DecodedLayeredPreview {
	const previewOnly = options.previewOnly === true;
	const layersOnly = options.layersOnly === true;
	const smallPreview = format === 'ora' ? 'Thumbnails/thumbnail.png' : 'preview.png';
	const wantedNames = format === 'ora'
		? new Set([MERGED_IMAGE, smallPreview, 'stack.xml', 'mimetype'])
		: new Set([MERGED_IMAGE, smallPreview, 'documentinfo.xml', 'maindoc.xml', 'mimetype']);
	const files = unzipSelected(buffer, name => wantedNames.has(name));
	const previewName = files[MERGED_IMAGE] ? MERGED_IMAGE : smallPreview;
	const previewBytes = files[previewName];
	const xmlName = format === 'ora' ? 'stack.xml' : 'maindoc.xml';
	const xml = decodeXml(files[xmlName]);
	const rasterLayerCount = countArchiveRasterLayers(format, xml);
	// Without a merged image the layers themselves are the picture.
	if (!layersOnly && !previewBytes && !rasterLayerCount) {
		throw new Error(`${format.toUpperCase()} contains no integrated preview image`);
	}
	const decodedPreview = previewBytes && !layersOnly ? decodePngRgba(previewBytes) : undefined;
	const profile = previewBytes && pngIccProfile(previewBytes);
	const previewProfile = profile ? { iccProfile: profile, iccChannels: 3 as const } : {};
	const declaredWidth = Number(xmlAttribute(xml, 'w') || xmlAttribute(xml, 'width') || decodedPreview?.width);
	const declaredHeight = Number(xmlAttribute(xml, 'h') || xmlAttribute(xml, 'height') || decodedPreview?.height);
	assertDimensions(declaredWidth, declaredHeight, 4);
	const decoded = decodedPreview || { width: declaredWidth, height: declaredHeight, data: new Uint8Array() };
	const isFullSize = decoded.width === declaredWidth && decoded.height === declaredHeight;
	const containerWarnings: string[] = [];
	if (format === 'ora') {
		const mime = decodeXml(files.mimetype).trim();
		if (mime !== 'image/openraster') { containerWarnings.push(mime ? `Unexpected OpenRaster MIME marker: ${mime}` : 'OpenRaster MIME marker is missing'); }
	}
	if (!isFullSize) {
		containerWarnings.push(`Embedded preview is ${decoded.width}x${decoded.height}; document canvas is ${declaredWidth}x${declaredHeight}`);
	}
	if (!previewOnly) {
		const result = format === 'ora'
			? decodeOraResult(buffer, previewName, decoded, xml, declaredWidth, declaredHeight, layersOnly)
			: decodeKraResult(buffer, previewName, decoded, xml, declaredWidth, declaredHeight, layersOnly);
		result.document.warnings.unshift(...containerWarnings);
		return { ...previewProfile, ...result };
	}
	const warnings = [...containerWarnings];
	if (!xml.trim()) { warnings.unshift(`${format === 'ora' ? 'OpenRaster stack.xml' : 'Krita maindoc.xml'} is missing; only the integrated preview is available`); }
	const layerCount = countMatches(xml, /<layer\b/gi);
	const document: LayeredDocumentSummary = {
		format, width: declaredWidth, height: declaredHeight, bitDepth: 8,
		colorMode: format === 'kra' ? xmlAttribute(xml, 'colorspacename') || 'RGBA' : 'RGBA',
		previewKind: 'merged', previewIsAuthoritative: previewName === MERGED_IMAGE && isFullSize,
		previewWidth: decoded.width, previewHeight: decoded.height, layerCount, rasterLayerCount, root: [], warnings,
		...(previewName === MERGED_IMAGE ? {} : { compositeMissing: true }),
	};
	return {
		...decoded, ...previewProfile, channels: 4, bitDepth: 8, sampleFormat: 1, layerAssets: [],
		formatLabel: format === 'ora' ? 'OpenRaster integrated preview' : 'Krita integrated preview',
		formatType: format, document,
		metadata: {
			container: 'ZIP', previewEntry: previewName,
			previewAuthoritative: document.previewIsAuthoritative, layerCount,
			documentWidth: declaredWidth, documentHeight: declaredHeight, previewOnly,
		},
	};
}

function psdLayerKind(layer: any): LayerNodeKind {
	if (Array.isArray(layer.children)) { return 'group'; }
	if (layer.text) { return 'text'; }
	if (layer.placedLayer || layer.linkedFile) { return 'smart-object'; }
	if (layer.vectorMask || layer.vectorFill || layer.vectorStroke) { return 'vector'; }
	if (layer.adjustment) { return 'adjustment'; }
	return 'raster';
}

/** The effects Photoshop draws: single effects are objects, repeatable ones lists, each with its own switch. */
function activePsdEffects(layer: any): string[] {
	const effects = layer.effects;
	if (!effects || effects.disabled) { return []; }
	return Object.keys(effects).filter(key => {
		const value = effects[key];
		return Array.isArray(value) ? value.some(item => item?.enabled) : !!value && typeof value === 'object' && !!value.enabled;
	});
}

/** Modes in which Photoshop applies the fill opacity differently from the opacity. */
const PSD_FILL_MODES = new Set(['color burn', 'linear burn', 'color dodge', 'linear dodge', 'vivid light', 'linear light', 'hard mix', 'difference']);

/**
 * Opacity times fill opacity: both act alike on a layer's own pixels, except
 * for its effects and the modes above (`psdFillApproximated`).
 */
function psdLayerOpacity(layer: any): number {
	const part = (value: unknown) => Number.isFinite(value) ? Math.max(0, Math.min(1, Number(value))) : 1;
	return part(layer.opacity) * part(layer.fillOpacity);
}

function psdFillApproximated(layer: any): boolean {
	return Number.isFinite(layer.fillOpacity) && layer.fillOpacity < 1 && (PSD_FILL_MODES.has(layer.blendMode) || activePsdEffects(layer).length > 0);
}

/**
 * Notes that name the layers they concern. Equal notes of many layers become
 * one: a document with forty Soft Light layers needs a single line.
 */
class LayerNotes {
	private readonly notes = new Map<string, { names: string[]; text: (subject: string, plural: boolean) => string }>();
	add(name: string, text: (subject: string, plural: boolean) => string): void {
		const key = text('', false), note = this.notes.get(key);
		if (note) { note.names.push(name); } else { this.notes.set(key, { names: [name], text }); }
	}
	lines(): string[] {
		return [...this.notes.values()].map(({ names, text }) => {
			if (names.length === 1) { return text(`“${names[0]}”`, false); }
			const shown = names.slice(0, 3).map(name => `“${name}”`).join(', ');
			return text(`${names.length} layers (${shown}${names.length > 3 ? ', …' : ''})`, true);
		});
	}
}

function summarizePsdLayers(layers: any[] | undefined, colorMode: number, bitDepth: number, path = 'layer'): LayerNodeSummary[] {
	if (!Array.isArray(layers)) { return []; }
	return layers.map((layer, index) => {
		const kind = psdLayerKind(layer), filled = drawablePsdFill(layer, bitDepth);
		const adjustmentSupported = !!supportedPsdAdjustment(layer.adjustment, colorMode);
		const children = summarizePsdLayers(layer.children, colorMode, bitDepth, `${path}-${index}`);
		const node: LayerNodeSummary = {
			id: `${path}-${index}`,
			name: String(layer.name || `Layer ${index + 1}`),
			kind,
			support: (psdFillApproximated(layer) || !drawsBlendModeExactly(editableBlendMode(layer.blendMode))) && (kind === 'group' || kind === 'raster') ? 'approximate' : kind === 'group' ? 'native' : kind === 'adjustment' ? (adjustmentSupported ? 'approximate' : 'unsupported') : layer.imageData?.data ? (kind === 'raster' ? 'native' : 'cached-raster') : filled ? 'approximate' : 'unsupported',
			visible: !layer.hidden,
			opacity: psdLayerOpacity(layer),
			blendMode: layer.blendMode || 'normal',
			left: layer.left,
			top: layer.top,
			width: Number.isFinite(layer.right) && Number.isFinite(layer.left) ? layer.right - layer.left : undefined,
			height: Number.isFinite(layer.bottom) && Number.isFinite(layer.top) ? layer.bottom - layer.top : undefined,
		};
		if (children.length) { node.children = children; }
		return node;
	});
}

interface PixelRect { x: number; y: number; width: number; height: number }

/** A mask of one value over a rectangle. */
function solidMask(rect: PixelRect, value: number): { data: Uint8Array; width: number; height: number; x: number; y: number } {
	assertDimensions(rect.width, rect.height, 1);
	return { data: new Uint8Array(rect.width * rect.height).fill(value), width: rect.width, height: rect.height, x: rect.x, y: rect.y };
}

/**
 * The mask that limits a layer: Photoshop stores the rendered combination of
 * pixel and vector mask as the user mask, and the pixel mask alone as the
 * "real" one, which only counts where the first has no pixels.
 */
function activePsdMask(layer: any): any {
	if (layer.mask && (layer.mask.imageData?.data || !layer.realMask?.imageData?.data)) { return layer.mask; }
	return layer.realMask || layer.mask;
}

/**
 * A PSD user mask stores only its bounding rectangle; everything outside it
 * takes the mask's default colour. A density below one lets part of the layer
 * through where the mask is black, inside and outside the rectangle. Where
 * the outside is not black, the mask is widened to `cover` (the layer's
 * pixels, or the canvas for an adjustment) so that area stays visible.
 */
function psdMaskAsset(layer: any, layerLeft: number, layerTop: number, bitDepth: number, cover: PixelRect): LayeredRasterAsset['rasterMask'] | undefined {
	const mask = activePsdMask(layer);
	if (!mask || mask.disabled) { return undefined; }
	const parameters = layer.mask || mask;
	const stored = parameters.userMaskDensity ?? parameters.vectorMaskDensity ?? 1;
	const density = Number.isFinite(stored) ? Math.max(0, Math.min(1, stored)) : 1;
	const through = (value: number) => density === 1 ? value : Math.round(255 - density * (255 - value));
	if (!mask.imageData?.data) {
		// "Hide All" is stored as an empty rectangle in the default colour
		// black (and "Reveal All" as one in white, which needs no mask).
		const empty = Number(mask.right) === Number(mask.left) && Number(mask.bottom) === Number(mask.top);
		if (!empty || mask.fromVectorData || layer.vectorMask || Number(mask.defaultColor) !== 0) { return undefined; }
		return { ...solidMask(density < 1 ? cover : { ...cover, width: 1, height: 1 }, through(0)), channels: 1, typeMax: 255 };
	}
	const source = mask.imageData.data as ArrayLike<number>, width = mask.imageData.width, height = mask.imageData.height, pixels = width * height;
	const channels = Math.max(1, Math.floor(source.length / Math.max(1, pixels)));
	const maximum = bitDepth === 32 ? 1 : bitDepth === 16 ? 65535 : 255;
	const relative = !!mask.positionRelativeToLayer;
	const x = Math.trunc(Number(mask.left || 0) + (relative ? layerLeft : 0));
	const y = Math.trunc(Number(mask.top || 0) + (relative ? layerTop : 0));
	const outside = through(Math.max(0, Math.min(255, Math.round(Number(mask.defaultColor) || 0))));
	const left = outside ? Math.min(x, cover.x) : x, top = outside ? Math.min(y, cover.y) : y;
	const right = outside ? Math.max(x + width, cover.x + cover.width) : x + width;
	const bottom = outside ? Math.max(y + height, cover.y + cover.height) : y + height;
	const fullWidth = right - left, fullHeight = bottom - top;
	// An empty black mask hides the whole layer: one black sample does that too.
	if (fullWidth <= 0 || fullHeight <= 0) { return { data: new Uint8Array(1), width: 1, height: 1, channels: 1, typeMax: 255, x, y }; }
	assertDimensions(fullWidth, fullHeight, 1);
	const data = new Uint8Array(fullWidth * fullHeight);
	if (outside) { data.fill(outside); }
	for (let row = 0; row < height; row++) {
		const target = (row + y - top) * fullWidth + (x - left);
		for (let column = 0; column < width; column++) {
			data[target + column] = through(Math.max(0, Math.min(255, Math.round(Number(source[(row * width + column) * channels]) * 255 / maximum))));
		}
	}
	return { data, width: fullWidth, height: fullHeight, channels: 1, typeMax: 255, x: left, y: top };
}

/** Whether Photoshop stored the vector mask of a layer as pixels, on its own or combined with the pixel mask. */
function hasRenderedVectorMask(layer: any): boolean {
	return !!layer.mask?.imageData?.data && !layer.mask.disabled && !!(layer.mask.fromVectorData || layer.realMask);
}

function intersectRects(a: PixelRect, b: PixelRect): PixelRect {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}

/** The mask of a layer with its vector mask, which is drawn here where the file holds no rendered version. */
function psdLayerMask(layer: any, left: number, top: number, bitDepth: number, cover: PixelRect): RasterMask | undefined {
	const stored = psdMaskAsset(layer, left, top, bitDepth, cover), vectorMask = layer.vectorMask;
	// The cached pixels of a shape already have its outline.
	if (!vectorMask || vectorMask.disable || hasRenderedVectorMask(layer) || (layer.vectorFill && layer.imageData?.data)) { return stored; }
	const density = layer.mask?.vectorMaskDensity ?? 1, bounds = vectorMaskBounds(vectorMask);
	const first = vectorMask.paths?.[0]?.operation, inside = !vectorMask.invert && density === 1 && first !== 'subtract' && first !== 'intersect';
	const limit = inside && bounds ? {
		x: Math.floor(bounds.x), y: Math.floor(bounds.y),
		width: Math.ceil(bounds.x + bounds.width) - Math.floor(bounds.x), height: Math.ceil(bounds.y + bounds.height) - Math.floor(bounds.y),
	} : cover;
	const rect = intersectRects(cover, limit);
	if (!rect.width || !rect.height) { return { ...solidMask({ x: cover.x, y: cover.y, width: 1, height: 1 }, 0), channels: 1, typeMax: 255 }; }
	const data = rasterizeVectorMask(vectorMask, rect);
	if (!data) { return stored; }
	if (density < 1) { data.forEach((value, index) => { data[index] = Math.round(255 - density * (255 - value)); }); }
	const drawn: RasterMask = { data, ...rect, channels: 1, typeMax: 255 };
	return stored ? multiplyMasks(stored, drawn) : drawn;
}

/** The rectangle a gradient fill is laid out in: the shape's outline, the black mask around the fill, or the canvas. */
function psdFillAnchor(layer: any, canvas: PixelRect): PixelRect {
	const outline = layer.vectorMask && !layer.vectorMask.disable && vectorMaskBounds(layer.vectorMask);
	if (outline) { return outline; }
	const mask = layer.mask;
	return mask && !mask.disabled && Number(mask.defaultColor) === 0 && mask.right > mask.left && mask.bottom > mask.top
		? { x: mask.left, y: mask.top, width: mask.right - mask.left, height: mask.bottom - mask.top } : canvas;
}

/** A shape or fill layer the viewer can draw, with its fill switched on. */
function drawablePsdFill(layer: any, bitDepth: number): boolean {
	return !!layer.vectorFill && bitDepth !== 32 && layer.vectorFill.type !== 'pattern' && layer.vectorFill.type !== 'noise' && layer.vectorStroke?.fillEnabled !== false;
}

const PSD_NAMED_CHANNELS = ['rgb', 'red', 'green', 'blue'] as const;
const PSD_DEFAULT_LEVELS = { shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 };

/**
 * ag-psd lists Levels and Curves per channel (0 is the composite, then the
 * document's colour channels); the layer model names the first four. Levels
 * omits trailing default channels, which read as the default; an absent
 * curve stays absent.
 */
function namedPsdChannels(value: any): any {
	if (!Array.isArray(value.channels)) { return value; }
	const { channels, ...named } = value;
	PSD_NAMED_CHANNELS.forEach((name, index) => {
		const channel = channels[index];
		if (value.type === 'levels') { named[name] = channel ? { ...channel } : { ...PSD_DEFAULT_LEVELS }; }
		else if (Array.isArray(channel) && channel.length) { named[name] = channel; }
	});
	return named;
}

const isDefaultPsdLevels = (channel: any) => !channel || Object.entries(PSD_DEFAULT_LEVELS).every(([key, value]) => (channel[key] ?? value) === value);
const isDefaultPsdCurve = (channel: any) => !Array.isArray(channel) || !channel.length || channel.every((point: any) => point.input === point.output);

/**
 * Levels and Curves name the document's own channels after the composite. A
 * grayscale document has one, which is the whole picture here; the inks of
 * CMYK are not the red, green and blue this viewer composites.
 */
function psdChannelsForColorMode(value: any, colorMode: number): any | undefined {
	if (colorMode === 3 || !Array.isArray(value.channels)) { return value; }
	const isDefault = value.type === 'levels' ? isDefaultPsdLevels : isDefaultPsdCurve;
	const [composite, first] = value.channels;
	if (colorMode === 1 || colorMode === 8) { return { ...value, channels: [isDefault(first) ? composite : first] }; }
	return value.channels.slice(1).every(isDefault) ? value : undefined;
}

function supportedPsdAdjustment(value: any, colorMode: number): LayerAdjustment | undefined {
	if (!value || !['levels', 'curves', 'hue/saturation', 'brightness/contrast', 'exposure', 'invert', 'channel mixer', 'color balance', 'black & white', 'threshold', 'posterize', 'gradient map'].includes(value.type)) { return undefined; }
	// Curves drawn with the pencil tool are lookup tables, which the layer model cannot edit.
	if (value.type === 'curves' && !value.channels && value.values) { return undefined; }
	if (value.type === 'levels' || value.type === 'curves') {
		value = psdChannelsForColorMode(value, colorMode);
		if (!value) { return undefined; }
		value = namedPsdChannels(value);
	}
	if (value.type === 'hue/saturation') {
		// ag-psd reports the Colorize checkbox as `colorize` and its values as
		// `colorization`, with the hue in Photoshop's 0..360 range.
		const { colorize, colorization, ...rest } = value;
		return {
			...rest,
			colorizeEnabled: colorize === true,
			colorize: {
				hue: Number(colorization?.hue || 0),
				saturation: Number(colorization?.saturation ?? 100),
				lightness: Number(colorization?.lightness || 0),
			},
		} as LayerAdjustment;
	}
	if (value.type === 'gradient map') {
		const toRgb = (color: any): { r: number; g: number; b: number } => {
			if (Number.isFinite(color?.r)) { return { r: color.r, g: color.g, b: color.b }; }
			if (Number.isFinite(color?.fr)) { return { r: color.fr * 255, g: color.fg * 255, b: color.fb * 255 }; }
			if (Number.isFinite(color?.k)) { const gray = 255 - color.k; return { r: gray, g: gray, b: gray }; }
			return { r: 0, g: 0, b: 0 };
		};
		return {
			type: 'gradient map', reverse: !!value.reverse,
			stops: Array.isArray(value.colorStops) ? value.colorStops.map((stop: any) => ({
				position: Math.max(0, Math.min(1, Number(stop.location || 0))), color: toRgb(stop.color),
			})) : undefined,
		};
	}
	return value as LayerAdjustment;
}

/** Whether a layer's "Blend If" sliders are moved: every range is black-black-white-white by default. */
function hasPsdBlendIf(ranges: any): boolean {
	if (!ranges) { return false; }
	const moved = (range: any) => Array.isArray(range) && range.length === 4 && range.some(value => value !== 0) && (range[0] !== 0 || range[1] !== 0 || range[2] !== 255 || range[3] !== 255);
	return moved(ranges.compositeGrayBlendSource) || moved(ranges.compositeGraphBlendDestinationRange)
		|| (ranges.ranges || []).some((range: any) => moved(range.sourceRange) || moved(range.destRange));
}

/** Clips an artboard's group to its rectangle and returns its background, unless that is transparent. */
function psdArtboard(artboard: any, group: LayeredRasterAsset, canvas: PixelRect, bitDepth: number, colorMode: number, reserve: (bytes: number) => void): LayeredRasterAsset | undefined {
	const { left, top, right, bottom } = artboard.rect;
	const rect = intersectRects({ x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) }, canvas);
	if (!rect.width || !rect.height) { return undefined; }
	const clip: RasterMask = { ...solidMask(rect, 255), channels: 1, typeMax: 255 };
	group.rasterMask = group.rasterMask ? multiplyMasks(group.rasterMask, clip) : clip;
	const white = { r: 255, g: 255, b: 255 }, black = { r: 0, g: 0, b: 0 };
	// As scripts recorded in Photoshop set them: 1 white, 2 black, 3 transparent, 4 other.
	const color = artboard.backgroundType === 1 ? white : artboard.backgroundType === 2 ? black : artboard.backgroundType === 3 ? undefined : artboard.color;
	if (!psdFillColor(color) || bitDepth === 32) { return undefined; }
	const typeMax = bitDepth === 16 ? 65535 : 255;
	reserve(rect.width * rect.height * (typeMax === 255 ? 4 : 8));
	return {
		nodeId: `${group.nodeId}-background`, name: 'Artboard background', sourcePath: '', kind: 'raster', parentId: group.nodeId,
		data: paintPsdFill({ type: 'color', color }, rect, rect, typeMax, colorMode), ...rect, channels: 4, isFloat: false, typeMax,
		sourceNumericType: typeMax === 255 ? 'uint8' : 'uint16', opacity: 1, visible: true, blendMode: 'normal',
		groupPath: [...group.groupPath, group.name], groupIds: [...group.groupIds, group.nodeId], support: 'native',
	};
}

function buildPsdAssets(layers: any[] | undefined, notes: LayerNotes, bitDepth: number, colorMode: number, canvas: PixelRect, reserve: (bytes: number) => void, parentId?: string, groupPath: string[] = [], groupIds: string[] = [], path = 'psd'): LayeredRasterAsset[] {
	if (!Array.isArray(layers)) { return []; }
	const assets: LayeredRasterAsset[] = [];
	for (let index = 0; index < layers.length; index++) {
		const layer = layers[index], id = Number.isFinite(layer.id) ? `psd-${layer.id}` : `${path}-${index}`;
		const name = String(layer.name || `Layer ${index + 1}`), kind = psdLayerKind(layer);
		const opacity = psdLayerOpacity(layer);
		const visible = !layer.hidden, blendMode = editableBlendMode(layer.blendMode);
		// Photoshop modes the compositors lack (dodge, burn, light, HSL, ...)
		// render as normal; say so instead of badging the layer exact.
		const modeExact = drawsBlendModeExactly(blendMode) && !psdFillApproximated(layer);
		if (!drawsBlendModeExactly(blendMode)) { notes.add(name, (subject, plural) => `${subject} ${plural ? 'use' : 'uses'} ${blendMode}; reconstruction currently approximates ${plural ? 'them' : 'it'} as ${blendModeStandIn(blendMode)}`); }
		if (psdFillApproximated(layer)) { notes.add(name, subject => `The fill opacity of ${subject} is applied like the ordinary opacity`); }
		const activeMask = activePsdMask(layer), maskParameters = layer.mask || activeMask;
		if (maskParameters?.userMaskFeather || maskParameters?.vectorMaskFeather) { notes.add(name, subject => `PSD mask feathering on ${subject} is not reconstructed`); }
		if (hasPsdBlendIf(layer.blendingRanges)) { notes.add(name, subject => `The "Blend If" ranges of ${subject} are not applied`); }
		if (layer.channelBlendingRestrictions?.length) { notes.add(name, subject => `The channel restrictions of ${subject} are not applied`); }
		if (layer.blendClippendElements === false && layers[index + 1]?.clipping) { notes.add(name, subject => `Layers clipped to ${subject} blend individually in Photoshop, but as a group here`); }
		const effectNames = activePsdEffects(layer);
		if (effectNames.length) { notes.add(name, subject => `PSD layer effects on ${subject} (${effectNames.join(', ')}) are not reconstructed; cached pixels or the integrated preview may include them`); }
		if (kind === 'group') {
			const group: LayeredRasterAsset = { nodeId: id, name, sourcePath: '', kind: 'group', parentId, width: 1, height: 1, x: 0, y: 0, opacity, visible, blendMode, groupPath, groupIds, support: !modeExact ? 'approximate' : 'native', clipped: !!layer.clipping, rasterMask: psdLayerMask(layer, 0, 0, bitDepth, canvas) };
			assets.push(group);
			if (layer.artboard?.rect) {
				const background = psdArtboard(layer.artboard, group, canvas, bitDepth, colorMode, reserve);
				if (background) { assets.push(background); }
			}
			assets.push(...buildPsdAssets(layer.children, notes, bitDepth, colorMode, canvas, reserve, id, [...groupPath, name], [...groupIds, id], id));
			continue;
		}
		const left = Math.trunc(Number(layer.left || 0)), top = Math.trunc(Number(layer.top || 0));
		const adjustment = supportedPsdAdjustment(layer.adjustment, colorMode);
		if (layer.adjustment) {
			const supported = !!adjustment;
			if (!supported) { notes.add(name, (subject, plural) => `PSD ${plural ? 'adjustments' : 'adjustment'} ${subject} (${layer.adjustment.type || 'unknown'}) ${plural ? 'are' : 'is'} inspect-only`); }
			assets.push({ nodeId: id, name, sourcePath: '', kind: 'adjustment', adjustment, parentId, width: 1, height: 1, x: 0, y: 0, opacity, visible, blendMode, groupPath, groupIds, support: supported ? 'approximate' : 'unsupported', clipped: !!layer.clipping, rasterMask: psdLayerMask(layer, left, top, bitDepth, canvas) });
			continue;
		}
		if (!layer.imageData?.data && drawablePsdFill(layer, bitDepth)) {
			const rasterMask = psdLayerMask(layer, left, top, bitDepth, canvas);
			const rect = rasterMask ? intersectRects(rasterMask, canvas) : canvas, typeMax = bitDepth === 16 ? 65535 : 255;
			if (!rect.width || !rect.height) { continue; }
			reserve(rect.width * rect.height * (typeMax === 255 ? 4 : 8));
			const data = paintPsdFill(layer.vectorFill, rect, psdFillAnchor(layer, canvas), typeMax, colorMode);
			if (data) {
				if (layer.vectorStroke?.strokeEnabled) { notes.add(name, subject => `The stroke of ${subject} is not drawn`); }
				const exact = modeExact && layer.vectorFill.type === 'color' && colorMode === 3 && !layer.vectorStroke?.strokeEnabled;
				assets.push({
					nodeId: id, name, sourcePath: '', kind: 'raster', parentId, data, ...rect, channels: 4, isFloat: false, typeMax,
					sourceNumericType: typeMax === 255 ? 'uint8' : 'uint16', opacity, visible, blendMode, groupPath, groupIds,
					support: exact ? 'native' : 'approximate', clipped: !!layer.clipping, rasterMask,
				});
				continue;
			}
		}
		if (!layer.imageData?.data) { notes.add(name, (subject, plural) => `PSD ${kind} ${plural ? 'layers' : 'layer'} ${subject} ${plural ? 'have' : 'has'} no cached raster pixels`); continue; }
		const data = layer.imageData.data as LayeredPixelArray;
		assets.push({
			nodeId: id, name, sourcePath: '', kind: 'raster', parentId, data,
			width: layer.imageData.width, height: layer.imageData.height, channels: 4,
			isFloat: bitDepth === 32, typeMax: bitDepth === 32 ? 1 : bitDepth === 16 ? 65535 : 255,
			sourceNumericType: bitDepth === 32 ? 'float32' : bitDepth === 16 ? 'uint16' : 'uint8',
			x: left, y: top, opacity, visible, blendMode, groupPath, groupIds,
			support: !modeExact ? 'approximate' : kind === 'raster' ? 'native' : 'cached-raster', clipped: !!layer.clipping,
			rasterMask: psdLayerMask(layer, left, top, bitDepth, { x: left, y: top, width: layer.imageData.width, height: layer.imageData.height }),
		});
	}
	return assets;
}

/**
 * The layers `buildPsdAssets` will return with pixels, from a structure read
 * with `skipLayerImageData`: ag-psd decodes a layer's image only for
 * non-empty bounds, adjustments carry none, and fills are drawn here.
 */
function countPsdRasterLayers(layers: any[] | undefined, bitDepth: number): number {
	if (!Array.isArray(layers)) { return 0; }
	let count = 0;
	for (const layer of layers) {
		if (Array.isArray(layer.children)) { count += countPsdRasterLayers(layer.children, bitDepth); continue; }
		if (layer.adjustment) { continue; }
		if (Number(layer.right || 0) > Number(layer.left || 0) && Number(layer.bottom || 0) > Number(layer.top || 0)) { count++; } else if (drawablePsdFill(layer, bitDepth)) { count++; }
	}
	return count;
}

function flattenNodeCount(nodes: LayerNodeSummary[]): number {
	let count = 0;
	for (const node of nodes) { count += 1 + flattenNodeCount(node.children || []); }
	return count;
}

/**
 * Where the rows of one PSD layer's RGBA raster lie in the document.
 * Channel-major, like a composite plan: row `y` of channel `c` is
 * `counts[c * height + y]` bytes at `offsets[c * height + y]`.
 */
interface RowPlan {
	width: number;
	height: number;
	/** RGBA sample each channel lands in. */
	targets: Uint8Array;
	grayscale: boolean;
	/**
	 * 0 raw, 1 PackBits; 2 and 3 are ZIP without and with prediction, with
	 * one offset and count per channel.
	 */
	compression: number;
	depth: PsdDepth;
	offsets: Float64Array;
	counts: Uint32Array;
}

/**
 * The row plan of a layer read with `useRawData` whose pixels the Rust row
 * decoder reproduces exactly, or null for ag-psd to decode it: RGB or
 * grayscale, non-empty bounds, every pixel channel a colour or transparency
 * channel at most once, all stored alike: raw at exactly the layer's size, as
 * PackBits whose row-length table and rows lie inside the channel, or ZIP. In
 * those cases ag-psd can neither fail nor warn; channels without data are skipped by
 * both, and the planes they would fill keep ag-psd's values (colour 0, alpha
 * 255 without a transparency channel). A row that does not fill the width,
 * or a damaged ZIP stream, fails the Rust decode, and the viewer then decodes with ag-psd after all.
 */
function psdLayerRowPlan(layer: any, buffer: ArrayBuffer): RowPlan | null {
	const raw = layer.rawData;
	const depth: PsdDepth = raw?.bitsPerChannel;
	if (!raw || (depth !== 8 && depth !== 16 && depth !== 32) || (raw.colorMode !== 3 && raw.colorMode !== 1)) { return null; }
	const width = Math.max(0, (layer.right || 0) - (layer.left || 0));
	const height = Math.max(0, (layer.bottom || 0) - (layer.top || 0));
	if (!width || !height) { return null; }
	const grayscale = raw.colorMode === 1;
	const allowed = grayscale ? [0, -1] : [0, 1, 2, -1];
	const pixelChannels = (raw.channels as { id: number; compression: number; data?: Uint8Array }[])
		.filter(channel => channel.id !== -2 && channel.id !== -3 && channel.data);
	if (!pixelChannels.length) { return null; }
	const compression = pixelChannels[0].compression;
	if (compression < 0 || compression > 3) { return null; }
	const seen = new Set<number>();
	for (const channel of pixelChannels) {
		if (!allowed.includes(channel.id) || seen.has(channel.id) || channel.compression !== compression
			|| channel.data!.buffer !== buffer) { return null; }
		seen.add(channel.id);
	}
	const targets = new Uint8Array(pixelChannels.map(channel => channel.id === -1 ? 3 : channel.id));
	if (compression >= 2) {
		// One stream per channel, decoded in one call: keep that within what
		// the WebAssembly heap can take.
		if (width * height * depth / 2 > PSD_ZIP_LAYER_BYTES) { return null; }
		return {
			width, height, targets, grayscale, compression, depth,
			offsets: Float64Array.from(pixelChannels, channel => channel.data!.byteOffset),
			counts: Uint32Array.from(pixelChannels, channel => channel.data!.byteLength),
		};
	}
	const rowBytes = width * depth / 8;
	const offsets = new Float64Array(pixelChannels.length * height);
	const counts = new Uint32Array(pixelChannels.length * height);
	const lengthSize = raw.large ? 4 : 2;
	for (let c = 0; c < pixelChannels.length; c++) {
		const data = pixelChannels[c].data!;
		if (compression === 0) {
			if (data.byteLength !== rowBytes * height) { return null; }
			for (let y = 0; y < height; y++) {
				offsets[c * height + y] = data.byteOffset + y * rowBytes;
				counts[c * height + y] = rowBytes;
			}
			continue;
		}
		const table = height * lengthSize;
		if (table > data.byteLength) { return null; }
		const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
		let position = table;
		for (let y = 0; y < height; y++) {
			const length = lengthSize === 4 ? view.getUint32(y * 4, false) : view.getUint16(y * 2, false);
			offsets[c * height + y] = data.byteOffset + position;
			counts[c * height + y] = length;
			position += length;
		}
		if (position > data.byteLength) { return null; }
	}
	return { width, height, targets, grayscale, compression, depth, offsets, counts };
}

/** Output rows per call of the row decoder: a few MB, so its heap stays small. */
const PSD_ROW_BAND_BYTES = 4 * 1024 * 1024;

/** Largest RGBA raster of a ZIP layer decoded in Rust. */
const PSD_ZIP_LAYER_BYTES = 512 * 1024 * 1024;

/**
 * A planned layer's RGBA pixels, decoded band by band from `buffer` by the
 * row decoder. Throws where ag-psd would have decoded a short row.
 */
function decodePsdLayerRows(plan: RowPlan, buffer: ArrayBuffer, decoder: PsdRowsDecoder): PsdLayerPixels {
	const { width, height, targets, offsets, compression, grayscale, depth } = plan;
	const bytes = new Uint8Array(buffer);
	const channels = targets.length;
	const Samples = depth === 32 ? Float32Array : depth === 16 ? Uint16Array : Uint8ClampedArray;
	const samples = (decoded: Uint8Array) =>
		new Samples(decoded.buffer as ArrayBuffer, decoded.byteOffset, decoded.byteLength / Samples.BYTES_PER_ELEMENT);
	if (compression >= 2) {
		const blob = new Uint8Array(plan.counts.reduce((sum, count) => sum + count, 0));
		let at = 0;
		offsets.forEach((offset, c) => {
			blob.set(bytes.subarray(offset, offset + plan.counts[c]), at);
			at += plan.counts[c];
		});
		return samples(decoder(blob, plan.counts, width, height, targets, compression, grayscale, depth));
	}
	const data = new Samples(width * height * 4);
	const rowsPerBand = Math.max(1, Math.floor(PSD_ROW_BAND_BYTES / (width * depth / 2)));
	for (let first = 0; first < height; first += rowsPerBand) {
		const rows = Math.min(rowsPerBand, height - first);
		const counts = new Uint32Array(channels * rows);
		let total = 0;
		for (let c = 0; c < channels; c++) {
			for (let y = 0; y < rows; y++) { total += counts[c * rows + y] = plan.counts[c * height + first + y]; }
		}
		const blob = new Uint8Array(total);
		for (let c = 0, at = 0; c < channels; c++) {
			for (let y = 0; y < rows; y++) {
				const offset = offsets[c * height + first + y];
				const count = counts[c * rows + y];
				blob.set(bytes.subarray(offset, offset + count), at);
				at += count;
			}
		}
		const band = decoder(blob, counts, width, rows, targets, compression, grayscale, depth);
		data.set(samples(band), first * width * 4);
		// Garbage once copied; free it now rather than at the next collection.
		releaseBuffer(band);
	}
	return data;
}

/** Layer rasters decoded while the document arrived, by their first row's offset. */
export type PsdPrefetchedRows = Map<number, { plan: RowPlan; data: PsdLayerPixels }>;

function samePlan(a: RowPlan, b: RowPlan): boolean {
	const same = (x: ArrayLike<number>, y: ArrayLike<number>) => {
		if (x.length !== y.length) { return false; }
		for (let i = 0; i < x.length; i++) { if (x[i] !== y[i]) { return false; } }
		return true;
	};
	return a.width === b.width && a.height === b.height && a.grayscale === b.grayscale && a.compression === b.compression && a.depth === b.depth
		&& same(a.targets, b.targets) && same(a.offsets, b.offsets) && same(a.counts, b.counts);
}

interface PrefetchLayer { top: number; left: number; bottom: number; right: number; channels: { id: number; start: number; length: number }[]; end: number }

/**
 * Decodes the plain layers of a PSD/PSB while its layer and mask section
 * arrives in order: each layer's rows as soon as its channel data is in,
 * planned from the layer records parsed here. The document read afterwards
 * (`layersOnly`, `prefetchedRows`) takes a raster only where ag-psd's own
 * plan for the layer is the same, so a record this parser misreads costs
 * time, never pixels: the rows decode from the same bytes either way.
 */
export class PsdLayerPrefetch {
	readonly rows: PsdPrefetchedRows = new Map();
	private layers: PrefetchLayer[] | null | undefined;
	private next = 0;
	private readonly view: DataView;

	constructor(private readonly bytes: Uint8Array, private readonly decoder: PsdRowsDecoder) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	/** Bytes before `received` are final. */
	advance(received: number): void {
		if (this.layers === undefined) { this.layers = this.parse(received); }
		const layers = this.layers;
		if (!layers) { return; }
		while (this.next < layers.length && layers[this.next].end <= received) { this.decode(layers[this.next++]); }
	}

	/** The layer records, undefined while they have not all arrived, null if unusable. */
	private parse(received: number): PrefetchLayer[] | null | undefined {
		const view = this.view;
		const has = (end: number) => end <= received;
		if (!has(34)) { return undefined; }
		const version = view.getUint16(4);
		if (view.getUint32(0) !== 0x38425053 || (version !== 1 && version !== 2)
			|| view.getUint16(22) !== 8 || (view.getUint16(24) !== 3 && view.getUint16(24) !== 1)) { return null; }
		const large = version === 2;
		const lengthAt = (at: number) => large ? view.getUint32(at) * 0x100000000 + view.getUint32(at + 4) : view.getUint32(at);
		let at = 30 + view.getUint32(26);
		if (!has(at + 4)) { return undefined; }
		at += 4 + view.getUint32(at);
		const lengthSize = large ? 8 : 4;
		// Layer and mask section length, layer info length, layer count.
		if (!has(at + 2 * lengthSize + 2)) { return undefined; }
		at += 2 * lengthSize;
		const count = Math.abs(view.getInt16(at));
		at += 2;
		const layers: PrefetchLayer[] = [];
		for (let i = 0; i < count; i++) {
			if (!has(at + 18)) { return undefined; }
			const layer: PrefetchLayer = {
				top: view.getInt32(at), left: view.getInt32(at + 4), bottom: view.getInt32(at + 8), right: view.getInt32(at + 12),
				channels: [], end: 0,
			};
			const channels = view.getUint16(at + 16);
			at += 18;
			if (!has(at + channels * (2 + lengthSize) + 16)) { return undefined; }
			for (let c = 0; c < channels; c++) {
				layer.channels.push({ id: view.getInt16(at), start: 0, length: lengthAt(at + 2) });
				at += 2 + lengthSize;
			}
			// Blend signature and key, opacity, clipping, flags, filler, extra data.
			at += 12;
			at += 4 + view.getUint32(at);
			layers.push(layer);
		}
		for (const layer of layers) {
			for (const channel of layer.channels) {
				channel.start = at;
				at += channel.length;
			}
			layer.end = at;
		}
		return at <= this.bytes.length ? layers : null;
	}

	private decode(layer: PrefetchLayer): void {
		const channels = [];
		for (const { id, start, length } of layer.channels) {
			let compression = 0;
			let data: Uint8Array | undefined;
			if (length >= 2) {
				compression = this.view.getUint16(start);
				// ag-psd re-reads a shifted compression; leave such a layer to it.
				if (compression > 3) { return; }
				if (length > 2) { data = this.bytes.subarray(start + 2, start + length); }
			}
			channels.push({ id, compression, data });
		}
		const { top, left, bottom, right } = layer;
		const plan = psdLayerRowPlan({ top, left, bottom, right, rawData: { bitsPerChannel: 8, colorMode: this.view.getUint16(24), channels, large: this.view.getUint16(4) === 2 } }, this.bytes.buffer as ArrayBuffer);
		if (!plan) { return; }
		try {
			this.rows.set(plan.offsets[0], { plan, data: decodePsdLayerRows(plan, this.bytes.buffer as ArrayBuffer, this.decoder) });
		} catch {
			// The document read decodes it again and decides.
		}
	}
}

/** At least the bytes ag-psd allocates for a layer's raster and masks. */
function psdLayerPixelBytes(layer: any): number {
	const raw = layer.rawData;
	if (!raw) { return 0; }
	const bytes = Math.max(1, Number(raw.bitsPerChannel) / 8);
	const area = (node: any) => Math.max(0, (node?.right || 0) - (node?.left || 0)) * Math.max(0, (node?.bottom || 0) - (node?.top || 0));
	return area(layer) * bytes * (raw.colorMode === 4 ? 9 : 4) + (area(layer.mask) + area(layer.realMask)) * bytes * 4;
}

function forEachPsdLayer(layers: any[] | undefined, visit: (layer: any) => void): void {
	if (!Array.isArray(layers)) { return; }
	for (const layer of layers) {
		if (Array.isArray(layer.children)) { forEachPsdLayer(layer.children, visit); }
		visit(layer);
	}
}

/**
 * Decodes the layers of a document read with `useRawData` as reading it
 * without would have, the pixels of the layers `psdLayerRowPlan` accepts with
 * the row decoder and the rest with ag-psd. False when the rasters come near
 * ag-psd's memory limit, where only its own accounting decides what fails,
 * or a planned layer has a short row: the caller then reads the document
 * the ordinary way.
 */
function decodePsdLayersFromRaw(psd: any, buffer: ArrayBuffer, decoder: PsdRowsDecoder, prefetched?: PsdPrefetchedRows): boolean {
	let total = 0;
	forEachPsdLayer(psd.children, layer => { total += psdLayerPixelBytes(layer); });
	if (total > MAX_PSD_MEMORY_BYTES - 128 * 1024 * 1024) { return false; }
	let failed = false;
	forEachPsdLayer(psd.children, layer => {
		if (failed || !layer.rawData) { return; }
		const plan = psdLayerRowPlan(layer, buffer);
		try {
			if (!plan) {
				decodeLayerPixels(layer, true);
				return;
			}
			try {
				const ready = prefetched?.get(plan.offsets[0]);
				prefetched?.delete(plan.offsets[0]);
				const data = ready && samePlan(ready.plan, plan) ? ready.data : decodePsdLayerRows(plan, buffer, decoder);
				layer.imageData = { width: plan.width, height: plan.height, data };
			} catch {
				failed = true;
				return;
			}
			// ag-psd decodes the masks after the pixels; a failing mask leaves
			// the one after it undecoded.
			if (layer.mask) {
				const mask = getLayerMaskImageData(layer);
				if (mask) { layer.mask.imageData = mask; }
			}
			if (layer.realMask) {
				const mask = getLayerRealMaskImageData(layer);
				if (mask) { layer.realMask.imageData = mask; }
			}
		} catch {
			// As ag-psd: a broken layer keeps what decoded before the failure.
		} finally {
			delete layer.rawData;
		}
	});
	return !failed;
}

/**
 * Messages ag-psd logs (with `debug`) when it reads past the bytes it was
 * given, or past the end of a section: in a document read only up to its
 * layer and mask section (`layerSectionOnly`), either may mean it wanted
 * bytes the whole file would have had.
 */
const PSD_READ_PAST_SECTION = /exceed\w* (buffer|section)/i;

/** Thrown for a section-only read the whole file must decode instead. */
export const PSD_LAYER_SECTION_INCOMPLETE = 'PSD layer section read is incomplete: unexpected end of file';

function decodePsdPreview(
	buffer: ArrayBuffer,
	psb: boolean,
	options: { previewOnly?: boolean; layersOnly?: boolean; skipComposite?: boolean; layerSectionOnly?: boolean; prefetchedRows?: PsdPrefetchedRows } = {},
): DecodedLayeredPreview {
	if (options.layersOnly !== true || options.layerSectionOnly !== true) { return decodePsdDocument(buffer, psb, options); }
	// `buffer` ends shortly after the layer and mask section, which holds
	// everything a layers-only read uses. It decodes as the whole file
	// would unless ag-psd reads past that section (malformed lengths) or the
	// document has no layers (then ag-psd reads the composite after it).
	let readPastSection = false;
	const watch = { debug: true, log: (message: unknown) => { if (PSD_READ_PAST_SECTION.test(String(message))) { readPastSection = true; } } };
	let decoded: DecodedLayeredPreview;
	try {
		decoded = decodePsdDocument(buffer, psb, options, watch);
	} catch {
		readPastSection = true;
	}
	if (readPastSection || !decoded!.document.root.length) { throw new Error(PSD_LAYER_SECTION_INCOMPLETE); }
	return decoded!;
}

function decodePsdDocument(
	buffer: ArrayBuffer,
	psb: boolean,
	options: { previewOnly?: boolean; layersOnly?: boolean; skipComposite?: boolean; prefetchedRows?: PsdPrefetchedRows } = {},
	readerOptions: Record<string, unknown> = {},
): DecodedLayeredPreview {
	ensurePsdImageDataFactory();
	let layerDecodeWarning = '';
	let psd: any;
	const previewOnly = options.previewOnly === true;
	const layersOnly = options.layersOnly === true;
	// The document structure alone: the viewer decodes the composite itself.
	const skipComposite = layersOnly || (previewOnly && options.skipComposite === true);
	// Layer pixels decode in Rust where it is loaded (`setPsdRowsDecoder`).
	if (layersOnly && psdRowsDecoder) {
		const rawPsd = readPsd(buffer, {
			useImageData: true, useRawData: true, skipCompositeImageData: true, skipThumbnail: true,
			skipLinkedFilesData: true, logMissingFeatures: false, totalMemoryLimit: MAX_PSD_MEMORY_BYTES, ...readerOptions,
		});
		if (decodePsdLayersFromRaw(rawPsd, buffer, psdRowsDecoder, options.prefetchedRows)) { psd = rawPsd; }
	}
	try {
		psd ??= readPsd(buffer, {
			useImageData: true, skipLayerImageData: previewOnly, skipCompositeImageData: skipComposite, skipThumbnail: true,
			skipLinkedFilesData: true, logMissingFeatures: false, totalMemoryLimit: MAX_PSD_MEMORY_BYTES, ...readerOptions,
		});
	} catch (error) {
		if (previewOnly || layersOnly) { throw error; }
		// A valid integrated preview remains useful when decoding every layer would
		// exceed the bounded memory budget or encounters an unsupported payload.
		layerDecodeWarning = `PSD editable layers were unavailable: ${error instanceof Error ? error.message : String(error)}`;
		psd = readPsd(buffer, {
			useImageData: true, skipLayerImageData: true, skipThumbnail: true,
			skipLinkedFilesData: true, logMissingFeatures: false, totalMemoryLimit: MAX_PSD_MEMORY_BYTES,
		});
	}
	if (!skipComposite && !psd.imageData?.data) { throw new Error('PSD contains no decodable composite image'); }
	const bitDepth = Number(psd.bitsPerChannel || 8);
	// A composite decoded elsewhere has three deep samples where none is alpha.
	assertDimensions(psd.width, psd.height, bitDepth === 32 ? (skipComposite ? 12 : 16) : bitDepth === 16 ? (skipComposite ? 6 : 8) : 4);
	const data = skipComposite ? new Uint8Array() : psd.imageData.data as LayeredPixelArray;
	const root = summarizePsdLayers(psd.children, Number(psd.colorMode), bitDepth);
	const layerCount = flattenNodeCount(root);
	const colorModes: Record<number, string> = { 0: 'Bitmap', 1: 'Grayscale', 2: 'Indexed', 3: 'RGB', 4: 'CMYK', 7: 'Multichannel', 8: 'Duotone', 9: 'Lab' };
	const colorMode = colorModes[Number(psd.colorMode)] || `Mode ${psd.colorMode}`;
	const warnings: string[] = [];
	if (layerDecodeWarning) { warnings.push(layerDecodeWarning); }
	if (Number(psd.colorMode) !== 3) { warnings.push(`${colorMode} is converted to RGB by the PSD decoder; exact Photoshop color-management parity is unavailable`); }
	if (bitDepth !== 8) { warnings.push(`${bitDepth}-bit PSD layers depend on decoder conversion and may not match Photoshop exactly`); }
	const notes = new LayerNotes();
	const layerAssets = previewOnly ? [] : buildPsdAssets(psd.children, notes, bitDepth, Number(psd.colorMode), { x: 0, y: 0, width: psd.width, height: psd.height }, layerBudget());
	warnings.push(...notes.lines());
	// Saved without "Maximize Compatibility": the stored composite is a
	// placeholder, white or a note saying so, and VersionInfo tells.
	const compositeMissing = psd.imageResources?.versionInfo?.hasRealMergedData === false;
	const document: LayeredDocumentSummary = {
		format: psb ? 'psb' : 'psd', width: psd.width, height: psd.height, bitDepth, colorMode,
		previewKind: 'integrated', previewIsAuthoritative: !compositeMissing,
		previewWidth: psd.width, previewHeight: psd.height,
		layerCount, root, warnings,
		...(previewOnly ? { rasterLayerCount: countPsdRasterLayers(psd.children, bitDepth) } : {}),
		...(compositeMissing ? { compositeMissing: true } : {}),
	};
	return {
		width: psd.width, height: psd.height, channels: 4, bitDepth,
		sampleFormat: bitDepth === 32 ? 3 : 1,
		data,
		layerAssets,
		// ag-psd exposes the PSD sibling sequence in compositing order: raster
		// bases precede their clipped adjustment layers.
		layerOrder: 'bottom-to-top',
		formatLabel: `${psb ? 'Photoshop PSB' : 'Photoshop PSD'} composite`,
		formatType: psb ? 'psb' : 'psd',
		document,
		// A copy: ag-psd's is a view of the whole file.
		iccProfile: psd.imageResources?.iccProfile?.slice(),
		iccChannels: colorMode === 'Grayscale' || colorMode === 'Duotone' ? 1 : 3,
		metadata: {
			colorMode, bitDepth, layerCount, editableNodeCount: layerAssets.length,
			previewAuthoritative: !compositeMissing,
			decoder: 'ag-psd',
			previewOnly,
			layersOnly,
		},
	};
}

function findPngEnd(bytes: Uint8Array, start: number): number | null {
	let offset = start + 8;
	while (offset + 12 <= bytes.length) {
		const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
		if (length > MAX_PREVIEW_BYTES || offset + 12 + length > bytes.length) { return null; }
		const a = bytes[offset + 4], b = bytes[offset + 5], c = bytes[offset + 6], d = bytes[offset + 7];
		offset += 12 + length;
		if (a === 73 && b === 69 && c === 78 && d === 68) { return offset; }
	}
	return null;
}

function decodeAffinityPreview(buffer: ArrayBuffer): DecodedLayeredPreview {
	const bytes = new Uint8Array(buffer);
	if (bytes.length < 4 || bytes[0] !== 0 || bytes[1] !== 0xff || bytes[2] !== 0x4b || bytes[3] !== 0x41) {
		throw new Error('Invalid Affinity document signature');
	}
	let best: { bytes: Uint8Array; width: number; height: number } | null = null;
	for (let start = bytes.indexOf(PNG_SIGNATURE[0], 4); start >= 0 && start <= bytes.length - PNG_SIGNATURE.length; start = bytes.indexOf(PNG_SIGNATURE[0], start + 1)) {
		let matches = true;
		for (let i = 0; i < PNG_SIGNATURE.length; i++) {
			if (bytes[start + i] !== PNG_SIGNATURE[i]) { matches = false; break; }
		}
		if (!matches || start + 24 > bytes.length) { continue; }
		const view = new DataView(bytes.buffer, bytes.byteOffset + start + 16, 8);
		const width = view.getUint32(0, false), height = view.getUint32(4, false);
		try { assertDimensions(width, height, 4); } catch { continue; }
		const end = findPngEnd(bytes, start);
		if (!end) { continue; }
		if (!best || width * height > best.width * best.height) {
			best = { bytes: bytes.slice(start, end), width, height };
		}
		start = end - 1;
	}
	if (!best) { throw new Error('This Affinity document holds no thumbnail, and its own data cannot be read. Turn on "Save thumbnails with documents" in Affinity, or export a TIFF or PSD'); }
	const decoded = decodePngRgba(best.bytes);
	const warnings = [`This is the ${decoded.width} x ${decoded.height} thumbnail Affinity saved; the document itself is proprietary and cannot be read. Export a TIFF or PSD (which keeps the layers) to see it in full`];
	const document: LayeredDocumentSummary = {
		format: 'affinity', width: decoded.width, height: decoded.height, bitDepth: 8,
		colorMode: 'Unknown (embedded RGBA preview)', previewKind: 'embedded',
		previewIsAuthoritative: false, previewWidth: decoded.width, previewHeight: decoded.height,
		layerCount: 0, root: [], warnings,
	};
	return {
		...decoded, channels: 4, bitDepth: 8, sampleFormat: 1,
		formatLabel: 'Affinity thumbnail', formatType: 'affinity', document,
		metadata: { previewAuthoritative: false, previewWidth: decoded.width, previewHeight: decoded.height, decoder: 'embedded PNG scanner' },
	};
}

class XcfReader {
	view: DataView;
	bytes: Uint8Array;
	version: number;
	pointerBytes: number;
	constructor(buffer: ArrayBuffer, version: number) {
		this.view = new DataView(buffer); this.bytes = new Uint8Array(buffer);
		this.version = version; this.pointerBytes = version >= 11 ? 8 : 4;
	}
	check(offset: number, length: number): void {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > this.view.byteLength) {
			throw new Error('XCF structure points outside the file');
		}
	}
	u8(offset: number): number { this.check(offset, 1); return this.view.getUint8(offset); }
	u32(offset: number): number { this.check(offset, 4); return this.view.getUint32(offset, false); }
	i32(offset: number): number { this.check(offset, 4); return this.view.getInt32(offset, false); }
	f32(offset: number): number { this.check(offset, 4); return this.view.getFloat32(offset, false); }
	pointer(offset: number): number {
		if (this.pointerBytes === 4) { return this.u32(offset); }
		this.check(offset, 8);
		const value = this.view.getBigUint64(offset, false);
		if (value > BigInt(Number.MAX_SAFE_INTEGER)) { throw new Error('XCF pointer exceeds JavaScript safe integer range'); }
		return Number(value);
	}
	string(offset: number): { value: string; next: number } {
		const length = this.u32(offset); offset += 4;
		if (length === 0) { return { value: '', next: offset }; }
		this.check(offset, length);
		return { value: new TextDecoder().decode(this.bytes.subarray(offset, offset + Math.max(0, length - 1))), next: offset + length };
	}
}

interface XcfProperties {
	next: number;
	compression?: number;
	opacity?: number;
	visible?: boolean;
	offsetX?: number;
	offsetY?: number;
	mode?: number;
	group?: boolean;
	itemPath?: number[];
	colormap?: Uint8Array;
	iccProfile?: Uint8Array;
	/** PROP_COMPOSITE_MODE: 1 union, 2 clip to backdrop, 3 clip to layer, 4 intersection. */
	compositeMode?: number;
	/** GimpLayerColorSpace: 1 linear, 2 as stored, 3 Lab. */
	compositeSpace?: number;
	blendSpace?: number;
	/** PROP_APPLY_MASK: whether the layer mask takes effect. */
	applyMask?: boolean;
}

interface XcfEffect {
	name: string;
	operation: string;
	visible: boolean;
	opacity: number;
	adjustment?: LayerAdjustment;
}

function readXcfProperties(reader: XcfReader, start: number): XcfProperties {
	const out: XcfProperties = { next: start };
	let offset = start;
	for (let count = 0; count < 100_000; count++) {
		const type = reader.u32(offset), length = reader.u32(offset + 4); offset += 8;
		if (type === 0) { out.next = offset; return out; }
		reader.check(offset, length);
		if (type === 17 && length >= 1) { out.compression = reader.u8(offset); }
		else if (type === 6 && length >= 4) { out.opacity = reader.u32(offset) / 255; }
		else if (type === 33 && length >= 4) { out.opacity = reader.f32(offset); }
		else if (type === 8 && length >= 4) { out.visible = reader.u32(offset) !== 0; }
		else if (type === 15 && length >= 8) { out.offsetX = reader.i32(offset); out.offsetY = reader.i32(offset + 4); }
		else if (type === 7 && length >= 4) { out.mode = reader.u32(offset); }
		else if (type === 29) { out.group = true; }
		else if (type === 11 && length >= 4) { out.applyMask = reader.u32(offset) !== 0; }
		else if (type === 35 && length >= 4) { out.compositeMode = reader.i32(offset); }
		else if (type === 36 && length >= 4) { out.compositeSpace = reader.i32(offset); }
		else if (type === 37 && length >= 4) { out.blendSpace = reader.i32(offset); }
		else if (type === 30 && length % 4 === 0) {
			out.itemPath = [];
			for (let i = 0; i < length; i += 4) { out.itemPath.push(reader.u32(offset + i)); }
		}
		else if (type === 21) { // PROP_PARASITES
			for (let at = offset; at < offset + length;) {
				const parasite = reader.string(at), size = reader.u32(parasite.next + 4), data = parasite.next + 8;
				reader.check(data, size);
				if (parasite.value === 'icc-profile') { out.iccProfile = reader.bytes.slice(data, data + size); }
				at = data + size;
			}
		}
		else if (type === 1 && length >= 4) {
			const countColors = Math.min(256, reader.u32(offset));
			reader.check(offset + 4, countColors * 3);
			out.colormap = reader.bytes.slice(offset + 4, offset + 4 + countColors * 3);
		}
		offset += length;
	}
	throw new Error('XCF property list exceeds the safety limit');
}

function xcfEffectAdjustment(operation: string, args: Record<string, string | number | boolean>): LayerAdjustment | undefined {
	const preserved = args['tiff-visualizer-adjustment'];
	if (typeof preserved === 'string') {
		try {
			const value = JSON.parse(preserved) as LayerAdjustment;
			if (value && typeof value === 'object' && typeof value.type === 'string') { return value; }
		} catch {
			// Continue with interoperable GEGL arguments if an unrelated writer
			// happens to use the same argument name with invalid data.
		}
	}
	const op = operation.toLowerCase().replace(/^(?:gegl|gimp):/, '').replace(/_/g, '-');
	const number = (names: string[], fallback: number): number => {
		for (const name of names) {
			const value = Number(args[name]);
			if (Number.isFinite(value)) { return value; }
		}
		return fallback;
	};
	if (op === 'brightness-contrast') {
		return { type: 'brightness/contrast', brightness: number(['brightness'], 0) * 100, contrast: number(['contrast'], 0) * 100, formula: 'gimp' };
	}
	if (op === 'exposure') {
		return { type: 'exposure', exposure: number(['exposure'], 0), offset: -number(['black-level', 'black_level'], 0), gamma: 1 };
	}
	if (['invert', 'invert-linear', 'invert-gamma', 'value-invert'].includes(op)) { return { type: 'invert' }; }
	if (op === 'threshold') { return { type: 'threshold', level: number(['value', 'threshold'], 0.5) * 255 }; }
	if (op === 'posterize') { return { type: 'posterize', levels: number(['levels'], 4), formula: 'gimp' }; }
	if (['hue-chroma', 'hue-saturation'].includes(op)) {
		return { type: 'hue/saturation', master: { hue: number(['hue'], 0), saturation: number(['chroma', 'saturation'], 0), lightness: number(['lightness'], 0) }, colorize: { hue: 0, saturation: 100, lightness: 0 }, colorizeEnabled: false };
	}
	if (op === 'saturation') {
		return { type: 'hue/saturation', master: { hue: 0, saturation: (number(['scale'], 1) - 1) * 100, lightness: 0 }, colorize: { hue: 0, saturation: 100, lightness: 0 }, colorizeEnabled: false };
	}
	if (op === 'levels') {
		return {
			type: 'levels',
			rgb: {
				shadowInput: number(['in-low', 'in_low'], 0) * 255, highlightInput: number(['in-high', 'in_high'], 1) * 255,
				midtoneInput: 1, shadowOutput: number(['out-low', 'out_low'], 0) * 255, highlightOutput: number(['out-high', 'out_high'], 1) * 255,
			},
		};
	}
	if (['channel-mixer', 'mono-mixer'].includes(op)) {
		const gain = (names: string[], fallback: number) => number(names, fallback) * 100;
		if (op === 'mono-mixer') {
			return { type: 'channel mixer', monochrome: true, gray: { red: gain(['red', 'red-gain'], 0.4), green: gain(['green', 'green-gain'], 0.4), blue: gain(['blue', 'blue-gain'], 0.2), constant: 0 } };
		}
		return {
			type: 'channel mixer',
			red: { red: gain(['rr-gain', 'red-red'], 1), green: gain(['rg-gain', 'red-green'], 0), blue: gain(['rb-gain', 'red-blue'], 0), constant: gain(['red-offset'], 0) },
			green: { red: gain(['gr-gain', 'green-red'], 0), green: gain(['gg-gain', 'green-green'], 1), blue: gain(['gb-gain', 'green-blue'], 0), constant: gain(['green-offset'], 0) },
			blue: { red: gain(['br-gain', 'blue-red'], 0), green: gain(['bg-gain', 'blue-green'], 0), blue: gain(['bb-gain', 'blue-blue'], 1), constant: gain(['blue-offset'], 0) },
		};
	}
	if (op === 'color-balance') {
		const range = (name: string) => ({
			cyanRed: number([`${name}-cyan-red`, `${name}-cyan_red`], 0) * 100,
			magentaGreen: number([`${name}-magenta-green`, `${name}-magenta_green`], 0) * 100,
			yellowBlue: number([`${name}-yellow-blue`, `${name}-yellow_blue`], 0) * 100,
		});
		return { type: 'color balance', shadows: range('shadows'), midtones: range('midtones'), highlights: range('highlights'), preserveLuminosity: args['preserve-luminosity'] !== false };
	}
	return undefined;
}

function decodeXcfEffect(reader: XcfReader, pointer: number): XcfEffect {
	let cursor = pointer;
	const name = reader.string(cursor); cursor = name.next;
	const icon = reader.string(cursor); cursor = icon.next;
	const operation = reader.string(cursor); cursor = operation.next;
	if (reader.version >= 22) { cursor = reader.string(cursor).next; }
	let visible = true, opacity = 1;
	const args: Record<string, string | number | boolean> = {};
	for (let count = 0; count < 100_000; count++) {
		const type = reader.u32(cursor), length = reader.u32(cursor + 4); cursor += 8;
		if (type === 0) { break; }
		reader.check(cursor, length);
		const end = cursor + length;
		if (type === 8 && length >= 4) { visible = reader.u32(cursor) !== 0; }
		else if (type === 33 && length >= 4) { opacity = Math.max(0, Math.min(1, reader.f32(cursor))); }
		else if (type === 45 && length >= 8) {
			const argumentName = reader.string(cursor); let valueCursor = argumentName.next;
			const argumentType = reader.u32(valueCursor); valueCursor += 4;
			if ([1, 5].includes(argumentType) && valueCursor + 4 <= end) { args[argumentName.value] = reader.i32(valueCursor); }
			else if ([2, 7].includes(argumentType) && valueCursor + 4 <= end) { args[argumentName.value] = argumentType === 2 ? reader.u32(valueCursor) !== 0 : reader.u32(valueCursor); }
			else if (argumentType === 3 && valueCursor + 4 <= end) { args[argumentName.value] = reader.f32(valueCursor); }
			else if ([4, 6].includes(argumentType) && valueCursor + 4 <= end) {
				const value = reader.string(valueCursor);
				if (value.next <= end) { args[argumentName.value] = value.value; }
			}
		}
		cursor = end;
	}
	return { name: name.value || operation.value, operation: operation.value, visible, opacity, adjustment: xcfEffectAdjustment(operation.value, args) };
}

function decodeXcfRle(reader: XcfReader, start: number, pixelCount: number, bpp: number): Uint8Array {
	// Reads the bytes directly (not through reader.u8, ~10x slower per byte)
	// with the same bounds checks and errors.
	const output = new Uint8Array(pixelCount * bpp);
	const bytes = reader.bytes, end = bytes.length;
	const outside = () => new Error('XCF structure points outside the file');
	if (!Number.isSafeInteger(start) || start < 0) { throw outside(); }
	let input = start;
	for (let channel = 0; channel < bpp; channel++) {
		let written = 0;
		while (written < pixelCount) {
			if (input >= end) { throw outside(); }
			const opcode = bytes[input++];
			if (opcode <= 126) {
				if (input >= end) { throw outside(); }
				const length = opcode + 1, value = bytes[input++];
				if (written + length > pixelCount) { throw new Error('Invalid XCF RLE run'); }
				for (let i = 0; i < length; i++) { output[(written++ * bpp) + channel] = value; }
			} else if (opcode === 127) {
				if (input + 2 >= end) { throw outside(); }
				const length = bytes[input] * 256 + bytes[input + 1]; input += 2;
				const value = bytes[input++];
				if (length <= 0 || written + length > pixelCount) { throw new Error('Invalid XCF long RLE run'); }
				for (let i = 0; i < length; i++) { output[(written++ * bpp) + channel] = value; }
			} else {
				let length = 256 - opcode;
				if (opcode === 128) {
					if (input + 1 >= end) { throw outside(); }
					length = bytes[input] * 256 + bytes[input + 1]; input += 2;
				}
				if (length <= 0 || written + length > pixelCount) { throw new Error('Invalid XCF RLE literal'); }
				reader.check(input, length);
				for (let i = 0; i < length; i++) { output[(written++ * bpp) + channel] = bytes[input++]; }
			}
		}
	}
	return output;
}

/** A zlib stream of exactly `byteCount` bytes; stops as soon as it holds more. */
function inflateExactly(payload: Uint8Array, byteCount: number): Uint8Array {
	const output = new Uint8Array(byteCount), wrongSize = 'XCF zlib tile decoded to an unexpected size';
	const inflater = new Inflate({ chunkSize: Math.min(65536, byteCount + 1) });
	let written = 0;
	inflater.onData = chunk => {
		if (written + chunk.length > byteCount) { throw new Error(wrongSize); }
		output.set(chunk, written);
		written += chunk.length;
	};
	inflater.push(payload, true);
	if (inflater.err) { throw new Error(`XCF zlib tile is damaged: ${inflater.msg || inflater.err}`); }
	if (written !== byteCount) { throw new Error(wrongSize); }
	return output;
}

function decodeXcfTile(reader: XcfReader, pointer: number, pixelCount: number, bpp: number, compression: number, nextPointer?: number): Uint8Array {
	const byteCount = pixelCount * bpp;
	// A view: tiles are only read (copied into the layer or converted).
	if (compression === 0) { reader.check(pointer, byteCount); return reader.bytes.subarray(pointer, pointer + byteCount); }
	if (compression === 1) { return decodeXcfRle(reader, pointer, pixelCount, bpp); }
	if (compression === 2) {
		const payloadEnd = nextPointer && nextPointer > pointer ? nextPointer : reader.view.byteLength;
		reader.check(pointer, payloadEnd - pointer);
		return inflateExactly(reader.bytes.subarray(pointer, payloadEnd), byteCount);
	}
	throw new Error(`Unsupported XCF compression: ${compression}`);
}

/**
 * A decoded tile's pixels as RGBA in the layer: RGB(A) (types 0, 1), gray
 * (2, 3) or indexed (4, 5; missing colormap entries are black), with alpha
 * from the odd types and full otherwise.
 */
function writeXcfTileRgba(pixels: Uint8Array | Uint16Array, raw: Uint8Array | Uint16Array, tx: number, ty: number, tw: number, th: number, layerWidth: number, bpp: number, type: number, colormap?: Uint8Array): void {
	const hasAlpha = type === 1 || type === 3 || type === 5, opaque = pixels instanceof Uint16Array ? 65535 : 255;
	if (type === 1 && bpp === 4) {
		// RGBA already: copy whole rows.
		for (let y = 0; y < th; y++) { pixels.set(raw.subarray(y * tw * 4, (y + 1) * tw * 4), ((ty + y) * layerWidth + tx) * 4); }
		return;
	}
	for (let y = 0; y < th; y++) {
		let source = y * tw * bpp, dest = ((ty + y) * layerWidth + tx) * 4;
		for (let x = 0; x < tw; x++, source += bpp, dest += 4) {
			if (type === 0 || type === 1) {
				pixels[dest] = raw[source]; pixels[dest + 1] = raw[source + 1]; pixels[dest + 2] = raw[source + 2];
				pixels[dest + 3] = hasAlpha ? raw[source + 3] : opaque;
			} else if (type === 2 || type === 3) {
				const v = raw[source];
				pixels[dest] = v; pixels[dest + 1] = v; pixels[dest + 2] = v;
				pixels[dest + 3] = hasAlpha ? raw[source + 1] : opaque;
			} else {
				const index = raw[source] * 3;
				pixels[dest] = colormap?.[index] || 0; pixels[dest + 1] = colormap?.[index + 1] || 0; pixels[dest + 2] = colormap?.[index + 2] || 0;
				pixels[dest + 3] = hasAlpha ? raw[source + 1] : opaque;
			}
		}
	}
}

/** The compositor's layers for decoded nodes, bottom to top, exactly as Layers installs them. */
function compositorStack(bottomToTop: LayeredRasterAsset[]): Layer[] {
	return bottomToTop.map(asset => ({
		id: asset.nodeId,
		data: asset.data,
		width: asset.width,
		height: asset.height,
		channels: asset.channels ?? 4,
		isFloat: asset.isFloat ?? false,
		typeMax: asset.typeMax ?? 255,
		offsetX: asset.x,
		offsetY: asset.y,
		opacity: asset.opacity,
		visible: asset.visible,
		blendMode: importedBlendMode(asset.blendMode),
		sourceBlendMode: asset.blendMode,
		compositing: asset.compositing,
		kind: asset.kind,
		adjustment: asset.adjustment,
		parentId: asset.parentId,
		clipped: asset.clipped,
		rasterMask: asset.rasterMask ? {
			data: asset.rasterMask.data, width: asset.rasterMask.width, height: asset.rasterMask.height,
			channels: asset.rasterMask.channels, typeMax: asset.rasterMask.typeMax, offsetX: asset.rasterMask.x, offsetY: asset.rasterMask.y,
		} : undefined,
	}));
}

/** A composite as RGBA in the document's depth; integers are rounded and clamped, non-finite samples become 0. */
function compositeRaster(rendered: ReturnType<CompositeLayers>, bitDepth: number): LayeredPixelArray {
	const { data, channels, width, height } = rendered, pixels = width * height;
	const maximum = bitDepth === 32 ? 1 : bitDepth === 16 ? 65535 : 255;
	const scale = maximum / (rendered.typeMax || maximum);
	const output = bitDepth === 32 ? new Float32Array(pixels * 4) : bitDepth === 16 ? new Uint16Array(pixels * 4) : new Uint8Array(pixels * 4);
	const sample = bitDepth === 32
		? (value: number) => value * scale
		: (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.round(value * scale))) : 0;
	for (let pixel = 0; pixel < pixels; pixel++) {
		const source = pixel * channels, target = pixel * 4;
		output[target] = sample(data[source]);
		output[target + 1] = sample(data[source + (channels >= 3 ? 1 : 0)]);
		output[target + 2] = sample(data[source + (channels >= 3 ? 2 : 0)]);
		output[target + 3] = channels === 4 ? sample(data[source + 3]) : channels === 2 ? sample(data[source + 1]) : channels === 1 && !Number.isFinite(data[source]) ? 0 : maximum;
	}
	return output;
}

function rasterAssetCount(assets: LayeredRasterAsset[] | undefined): number {
	return assets?.filter(asset => asset.kind !== 'group' && !!asset.data).length ?? 0;
}

/** The layer's own composite settings, where GIMP lets it have some; a negative one repeats the mode's default. */
function xcfCompositing(mode: number, props: XcfProperties): LayerCompositing | undefined {
	const defaults = gimpCompositing(mode);
	if (mode < 23 || !defaults) { return defaults; }
	const space = Math.abs(props.compositeSpace ?? 0), blendSpace = Math.abs(props.blendSpace ?? 0), region = Math.abs(props.compositeMode ?? 0);
	return {
		...defaults,
		linearMix: space ? space !== 2 : defaults.linearMix,
		linearBlend: blendSpace ? blendSpace !== 2 : defaults.linearBlend,
		keepsAlpha: region ? region === 2 : defaults.keepsAlpha,
	};
}

type CompositeLayers = typeof compositeLayers;

/** An XCF up to its composite: the reconstructed preview needs `finish(composite(stack))`. */
interface PreparedXcf {
	stack: Layer[];
	width: number;
	height: number;
	finish(rendered: ReturnType<CompositeLayers> | null): DecodedLayeredPreview;
}

/** How an XCF stores each channel sample, from the header's precision field. */
interface XcfSampleFormat { bytes: 1 | 2 | 4 | 8; float: boolean; linear: boolean; label: string }

/**
 * The precision field changed meaning across XCF versions: version 4 numbered
 * the formats 0-4, versions 5-6 used 100-550, and version 7 on store
 * GimpPrecision itself (perceptual is a non-linear TRC).
 */
function xcfSampleFormat(version: number, precision: number): XcfSampleFormat {
	const make = (bytes: 1 | 2 | 4 | 8, float: boolean, linear: boolean): XcfSampleFormat => ({
		bytes, float, linear,
		label: `${float ? (bytes === 2 ? 'half-float' : bytes === 8 ? 'double' : 'float') : `${bytes * 8}-bit integer`} ${linear ? 'linear' : 'non-linear'}`,
	});
	if (version < 4) { return make(1, false, false); }
	if (version === 4) {
		const v4: Record<number, XcfSampleFormat> = { 0: make(1, false, false), 1: make(2, false, false), 2: make(4, false, true), 3: make(2, true, true), 4: make(4, true, true) };
		if (v4[precision]) { return v4[precision]; }
	} else if (version <= 6) {
		const v5: Record<number, XcfSampleFormat> = {
			100: make(1, false, true), 150: make(1, false, false), 200: make(2, false, true), 250: make(2, false, false), 300: make(4, false, true),
			350: make(4, false, false), 400: make(2, true, true), 450: make(2, true, false), 500: make(4, true, true), 550: make(4, true, false),
		};
		if (v5[precision]) { return v5[precision]; }
	} else {
		const kinds: Record<number, [1 | 2 | 4 | 8, boolean]> = { 100: [1, false], 200: [2, false], 300: [4, false], 500: [2, true], 600: [4, true], 700: [8, true] };
		const base = Math.floor(precision / 100) * 100, trc = precision - base;
		if (kinds[base] && (trc === 0 || trc === 50 || trc === 75)) { return make(kinds[base][0], kinds[base][1], trc === 0); }
	}
	throw new Error(`Invalid XCF precision ${precision} for version ${version}`);
}

function halfBitsToFloat(bits: number): number {
	const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >> 10) & 0x1f, fraction = bits & 0x3ff;
	if (exponent === 0) { return sign * fraction * 2 ** -24; }
	if (exponent === 31) { return fraction ? NaN : sign * Infinity; }
	return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

/** Samples from 0 to 1 as 16 bits, for color encoded to sRGB if it is linear. */
function sixteenBits(value: number, linear: boolean): number {
	// Not a number is black, as a missing sample is.
	if (!(value > 0)) { return 0; }
	if (value >= 1) { return 65535; }
	return Math.round((linear ? value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055 : value) * 65535);
}

let linearSamples: Uint16Array | null = null;
/** `sixteenBits` of each linear 16-bit sample; between two of them the curve is straight. */
function linearSixteenBits(): Uint16Array {
	return linearSamples ??= Uint16Array.from({ length: 65537 }, (_, i) => sixteenBits(i / 65535, true));
}

/** Converts a tile's big-endian samples to 16-bit sRGB; alpha is always linear. */
function xcfSampleConverter(format: XcfSampleFormat): (raw: Uint8Array, channels: number, hasAlpha: boolean) => Uint16Array {
	const { bytes, float, linear } = format;
	const steps = linear ? linearSixteenBits() : null;
	const encode = (value: number) => {
		if (!(value > 0)) { return 0; }
		if (value >= 1) { return 65535; }
		const position = value * 65535, i = Math.floor(position);
		return Math.round(steps ? steps[i] + (steps[i + 1] - steps[i]) * (position - i) : position);
	};
	const halves = float && bytes === 2 ? [false, true].map(coded => Uint16Array.from({ length: 65536 }, (_, bits) => sixteenBits(halfBitsToFloat(bits), linear && coded))) : null;
	return (raw, channels, hasAlpha) => {
		const count = raw.length / bytes, output = new Uint16Array(count), view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
		for (let i = 0; i < count; i++) {
			const color = !hasAlpha || i % channels !== channels - 1;
			if (bytes === 2) {
				const bits = raw[2 * i] << 8 | raw[2 * i + 1];
				output[i] = halves ? halves[color ? 1 : 0][bits] : color && steps ? steps[bits] : bits;
				continue;
			}
			const value = bytes === 1 ? raw[i] / 255 : !float ? view.getUint32(4 * i) / 4294967295 : bytes === 4 ? view.getFloat32(4 * i) : view.getFloat64(8 * i);
			output[i] = color ? encode(value) : sixteenBits(value, false);
		}
		return output;
	};
}

/** The newest XCF version checked against GIMP's loader. */
const NEWEST_KNOWN_XCF = 27;

function decodeXcfPreview(buffer: ArrayBuffer, options: LayeredDecodeOptions): DecodedLayeredPreview {
	const prepared = prepareXcfPreview(buffer, options);
	return prepared.finish(options.layersOnly ? null : compositeLayers(prepared.stack, prepared.width, prepared.height));
}

function readXcfLayerHeader(reader: XcfReader, start: number) {
	const width = reader.u32(start), height = reader.u32(start + 4), type = reader.u32(start + 8);
	assertDimensions(width, height, 4);
	const name = reader.string(start + 12);
	const props = readXcfProperties(reader, name.next);
	const hierarchyPointer = reader.pointer(props.next);
	const maskPointer = reader.pointer(props.next + reader.pointerBytes);
	return { width, height, type, name, props, hierarchyPointer, maskPointer, next: props.next + 2 * reader.pointerBytes };
}

/**
 * `previewOnly` reads the layers that show, for the picture alone;
 * `layersOnly` reads all of them and leaves the picture out.
 */
function prepareXcfPreview(buffer: ArrayBuffer, options: LayeredDecodeOptions = {}): PreparedXcf {
	const signature = new TextDecoder('ascii').decode(new Uint8Array(buffer, 0, Math.min(14, buffer.byteLength)));
	if (!signature.startsWith('gimp xcf ')) { throw new Error('Invalid XCF signature'); }
	const tag = signature.slice(9, 13);
	const version = tag === 'file' ? 0 : Number(tag.slice(1));
	if (!Number.isInteger(version) || version < 0) { throw new Error(`Unsupported XCF version tag: ${tag}`); }
	const reader = new XcfReader(buffer, version);
	let offset = 14;
	const width = reader.u32(offset), height = reader.u32(offset + 4), baseType = reader.u32(offset + 8); offset += 12;
	const precision = version >= 4 ? reader.u32(offset) : 150;
	if (version >= 4) { offset += 4; }
	assertDimensions(width, height, 4);
	const sampleFormat = xcfSampleFormat(version, precision);
	const displayBytes = sampleFormat.bytes === 1 && !sampleFormat.linear || baseType === 2;
	const toSixteenBits = displayBytes ? null : xcfSampleConverter(sampleFormat), bitDepth = displayBytes ? 8 : 16;
	const reserve = layerBudget();
	const imageProps = readXcfProperties(reader, offset); offset = imageProps.next;
	/**
	 * A layer mask channel as one byte per layer pixel. Its samples use the
	 * image precision but are coverage, so linear masks get no sRGB encoding.
	 */
	const readXcfMask = (pointer: number, layerWidth: number, layerHeight: number): Uint8Array => {
		const maskWidth = reader.u32(pointer), maskHeight = reader.u32(pointer + 4);
		if (maskWidth !== layerWidth || maskHeight !== layerHeight) { throw new Error('mask size differs from its layer'); }
		const maskName = reader.string(pointer + 8);
		const maskProps = readXcfProperties(reader, maskName.next);
		const hierarchy = reader.pointer(maskProps.next);
		if (!hierarchy || reader.u32(hierarchy) !== maskWidth || reader.u32(hierarchy + 4) !== maskHeight || reader.u32(hierarchy + 8) !== sampleFormat.bytes) { throw new Error('unsupported mask hierarchy'); }
		const level = reader.pointer(hierarchy + 12);
		if (!level || reader.u32(level) !== maskWidth || reader.u32(level + 4) !== maskHeight) { throw new Error('unsupported mask level'); }
		const tilesAcross = Math.ceil(maskWidth / 64), tileCount = tilesAcross * Math.ceil(maskHeight / 64);
		const pointers: number[] = [];
		for (let tile = 0, cursor = level + 8; tile <= tileCount; tile++, cursor += reader.pointerBytes) {
			const tilePointer = reader.pointer(cursor); if (!tilePointer) { break; } pointers.push(tilePointer);
		}
		if (pointers.length !== tileCount) { throw new Error('mask tile count does not match its size'); }
		const output = new Uint8Array(maskWidth * maskHeight);
		for (let tile = 0; tile < tileCount; tile++) {
			const tx = (tile % tilesAcross) * 64, ty = Math.floor(tile / tilesAcross) * 64;
			const tw = Math.min(64, maskWidth - tx), th = Math.min(64, maskHeight - ty);
			const raw = decodeXcfTile(reader, pointers[tile], tw * th, sampleFormat.bytes, compression, pointers[tile + 1]);
			const bytes = sampleFormat.bytes === 1 ? raw : Uint8Array.from(toSixteenBits!(raw, 1, true), value => Math.round(value / 257));
			for (let y = 0; y < th; y++) { output.set(bytes.subarray(y * tw, y * tw + tw), (ty + y) * maskWidth + tx); }
		}
		return output;
	};
	/**
	 * A raster layer's pixels as RGBA. A level without tiles is an empty layer
	 * and stays transparent; after a damaged tile the ones before it are kept.
	 */
	const readXcfLayerPixels = (hierarchyPointer: number, layerWidth: number, layerHeight: number, type: number): { pixels: Uint8Array | Uint16Array; tiles: number; present: number; damaged?: unknown } => {
		const hierarchyWidth = reader.u32(hierarchyPointer), hierarchyHeight = reader.u32(hierarchyPointer + 4), bpp = reader.u32(hierarchyPointer + 8);
		const channels = [3, 4, 1, 2, 1, 2][type] ?? 0, sampleBytes = type === 4 || type === 5 ? 1 : sampleFormat.bytes;
		if (hierarchyWidth !== layerWidth || hierarchyHeight !== layerHeight || !channels || bpp !== channels * sampleBytes) { throw new Error('Unsupported XCF layer hierarchy'); }
		const levelPointer = reader.pointer(hierarchyPointer + 12);
		if (!levelPointer) { throw new Error('XCF layer has no pixel level'); }
		if (reader.u32(levelPointer) !== layerWidth || reader.u32(levelPointer + 4) !== layerHeight) { throw new Error('Unsupported XCF level dimensions'); }
		const tilesAcross = Math.ceil(layerWidth / 64), tiles = tilesAcross * Math.ceil(layerHeight / 64);
		const tilePointers: number[] = [];
		for (let cursor = levelPointer + 8; tilePointers.length <= tiles && cursor + reader.pointerBytes <= buffer.byteLength; cursor += reader.pointerBytes) {
			const pointer = reader.pointer(cursor); if (!pointer) { break; } tilePointers.push(pointer);
		}
		const samples = layerWidth * layerHeight * 4;
		reserve(samples * bitDepth / 8);
		const pixels = displayBytes ? new Uint8Array(samples) : new Uint16Array(samples);
		if (!tilePointers.length) { return { pixels, tiles, present: 0 }; }
		if (tilePointers.length > tiles) { throw new Error('XCF tile count does not match layer dimensions'); }
		let damaged: unknown = tilePointers.length < tiles ? new Error('XCF tile count does not match layer dimensions') : undefined;
		let present = 0;
		for (let tile = 0; tile < tilePointers.length; tile++) {
			const tx = (tile % tilesAcross) * 64, ty = Math.floor(tile / tilesAcross) * 64;
			const tw = Math.min(64, layerWidth - tx), th = Math.min(64, layerHeight - ty);
			let raw: Uint8Array;
			try { raw = decodeXcfTile(reader, tilePointers[tile], tw * th, bpp, compression, tilePointers[tile + 1]); }
			catch (error) { damaged = error; break; }
			writeXcfTileRgba(pixels, toSixteenBits?.(raw, channels, type % 2 === 1) ?? raw, tx, ty, tw, th, layerWidth, channels, type, imageProps.colormap);
			present++;
		}
		if (!present) { throw damaged; }
		return { pixels, tiles, present, ...(damaged === undefined ? {} : { damaged }) };
	};
	// Whole numbers of 16 bits stay as they are.
	const converted = !displayBytes && (sampleFormat.linear || sampleFormat.bytes !== 2 || sampleFormat.float);
	const precisionWarning = converted ? [`GIMP ${sampleFormat.label} layers are shown and composited as 16-bit sRGB; their original samples are not kept`] : [];
	const compression = imageProps.compression ?? 1;
	const layerPointers: number[] = [];
	let listCut = false;
	for (let count = 0; count < 100_000; count++, offset += reader.pointerBytes) {
		if (offset + reader.pointerBytes > buffer.byteLength) { listCut = true; break; }
		const pointer = reader.pointer(offset); if (!pointer) { offset += reader.pointerBytes; break; }
		layerPointers.push(pointer);
	}
	// Skip the channel pointer list for this first raster-preview implementation.
	const layers: { node: LayerNodeSummary; pixels?: Uint8Array | Uint16Array; mask?: Uint8Array; effects: XcfEffect[]; type: number; opacity: number; x: number; y: number; width: number; height: number; mode: number; compositing?: LayerCompositing; parentId?: string; groupPath: string[]; groupIds: string[] }[] = [];
	const warnings: string[] = [...precisionWarning];
	// Newer versions only add properties, which carry their length, and
	// pointers after the ones read here.
	if (version > NEWEST_KNOWN_XCF) { warnings.push(`Written by a newer GIMP (XCF version ${version}); some features may be missing`); }
	if (listCut) { warnings.push('The file ends inside its layer list; later layers are missing'); }
	let firstLayerError: unknown;
	const groupsByPath = new Map<string, { id: string; names: string[]; ids: string[] }>();
	const hiddenGroups = new Set<string>();
	let topLevelCount = 0, rasterLayerCount = 0, unread = 0;
	for (let index = 0; index < layerPointers.length; index++) {
		let header: ReturnType<typeof readXcfLayerHeader>;
		try { header = readXcfLayerHeader(reader, layerPointers[index]); }
		catch (error) {
			// Like GIMP, load the layers that are intact.
			firstLayerError ??= error;
			warnings.push(`Layer ${index + 1} could not be read: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		const { width: layerWidth, height: layerHeight, type, name, props, hierarchyPointer, maskPointer } = header;
		let cursor = header.next;
		const effects: XcfEffect[] = [];
		if (version >= 20) {
			for (let effectIndex = 0; effectIndex < 10_000 && cursor + reader.pointerBytes <= buffer.byteLength; effectIndex++, cursor += reader.pointerBytes) {
				const effectPointer = reader.pointer(cursor);
				if (!effectPointer) { break; }
				try { effects.push(decodeXcfEffect(reader, effectPointer)); }
				catch (error) { warnings.push(`An effect on layer “${name.value || `Layer ${index + 1}`}” could not be decoded: ${error instanceof Error ? error.message : String(error)}`); }
			}
		}
		const mode = props.mode ?? 0;
		// A layer without an item path is top-level. GIMP counts those among
		// themselves, so children listed in between must not advance the number.
		const itemPath = props.itemPath || [topLevelCount++];
		const parentPath = itemPath.slice(0, -1).join('/');
		const parent = groupsByPath.get(parentPath);
		const blendMode = gimpBlendMode(mode);
		const node: LayerNodeSummary = {
			id: `xcf-layer-${index}`, name: name.value || `Layer ${index + 1}`,
			kind: props.group ? 'group' : 'raster', support: props.group || drawsBlendModeExactly(blendMode) ? 'native' : 'approximate',
			visible: props.visible !== false, opacity: props.opacity ?? 1, blendMode,
			left: props.offsetX || 0, top: props.offsetY || 0, width: layerWidth, height: layerHeight,
		};
		const hidden = !node.visible || !!parent && hiddenGroups.has(parent.id);
		if (props.group && hidden) { hiddenGroups.add(node.id); }
		let pixels: Uint8Array | Uint16Array | undefined;
		if (!props.group && hierarchyPointer) { rasterLayerCount++; }
		if (!props.group && hierarchyPointer && options.previewOnly && hidden) {
			unread++;
		} else if (!props.group && hierarchyPointer) {
			try {
				const layer = readXcfLayerPixels(hierarchyPointer, layerWidth, layerHeight, type);
				pixels = layer.pixels;
				if (layer.damaged !== undefined) {
					node.support = 'approximate';
					warnings.push(`Layer “${node.name}” is damaged; ${layer.present} of ${layer.tiles} tiles are shown: ${layer.damaged instanceof Error ? layer.damaged.message : String(layer.damaged)}`);
				}
			} catch (error) {
				firstLayerError ??= error;
				node.support = 'unsupported';
				warnings.push(`Layer “${node.name}” could not be decoded: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		if (converted && !props.group && pixels) { node.support = 'approximate'; }
		if (mode !== 61 && Math.abs(props.compositeMode ?? 0) > 2) {
			node.support = 'approximate';
			warnings.push(`${props.group ? 'Group' : 'Layer'} “${node.name}” hides what lies outside it below (“${Math.abs(props.compositeMode!) === 3 ? 'Clip to layer' : 'Intersection'}”), which is not drawn`);
		}
		if (Math.abs(props.blendSpace ?? 0) === 3 && (mode < 24 || mode > 27)) {
			node.support = 'approximate';
			warnings.push(`${props.group ? 'Group' : 'Layer'} “${node.name}” blends in Lab, which is approximated in linear light`);
		}
		if (!drawsBlendModeExactly(blendMode) && !props.group) { warnings.push(`Layer “${node.name}” blend mode ${mode} is approximated as ${blendModeStandIn(blendMode)}`); }
		if (props.group && blendMode !== PASS_THROUGH) { warnings.push(`Group “${node.name}” is composited as an isolated editable surface after opening Layers View`); }
		// A group's own mode blends its isolated result like a layer's would.
		if (props.group && !drawsBlendModeExactly(blendMode)) {
			node.support = 'approximate';
			warnings.push(`Group “${node.name}” uses GIMP mode ${mode}, approximated here as ${blendModeStandIn(blendMode)}`);
		}
		let mask: Uint8Array | undefined;
		if (maskPointer && props.applyMask && !(options.previewOnly && hidden)) {
			try { mask = readXcfMask(maskPointer, layerWidth, layerHeight); }
			catch (error) {
				node.support = 'approximate';
				warnings.push(`Layer mask on “${node.name}” could not be decoded: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		for (const effect of effects) if (!effect.adjustment) { warnings.push(`Layer effect “${effect.name}” (${effect.operation}) on “${node.name}” is not supported by the compositor`); }
		if (!props.group && !hierarchyPointer) { warnings.push(`Layer “${node.name}” has no decodable raster payload`); }
		const groupPath = parent?.names || [], groupIds = parent?.ids || [];
		layers.push({ node, pixels, mask, effects, type, compositing: xcfCompositing(mode, props), opacity: props.opacity ?? 1, x: props.offsetX || 0, y: props.offsetY || 0, width: layerWidth, height: layerHeight, mode, parentId: parent?.id, groupPath, groupIds });
		if (props.group) { groupsByPath.set(itemPath.join('/'), { id: node.id, names: [...groupPath, node.name], ids: [...groupIds, node.id] }); }
	}
	// Nothing readable: the file is damaged rather than partly so.
	if (firstLayerError !== undefined && !unread && !layers.some(layer => layer.pixels)) { throw firstLayerError; }
	const colorMode = baseType === 0 ? 'RGB' : baseType === 1 ? 'Grayscale' : 'Indexed';
	const nodesByParent = new Map<string | undefined, LayerNodeSummary[]>();
	for (const layer of layers) {
		const siblings = nodesByParent.get(layer.parentId) || []; siblings.push(layer.node); nodesByParent.set(layer.parentId, siblings);
	}
	for (const layer of layers) if (layer.node.kind === 'group') { layer.node.children = nodesByParent.get(layer.node.id) || []; }
	const root = nodesByParent.get(undefined) || layers.map(layer => layer.node);
	const layerAssets: LayeredRasterAsset[] = [];
	// XCF layer pointers are top-to-bottom. Build the editable stack directly
	// in bottom-to-top compositor order. Within each drawable, GIMP's effect
	// pointer order matches our base-to-top adjustment order.
	for (let index = layers.length - 1; index >= 0; index--) {
		const layer = layers[index];
		const rasterMask = layer.mask ? { data: layer.mask, width: layer.width, height: layer.height, channels: 1, typeMax: 255, x: layer.x, y: layer.y } : undefined;
		if (layer.node.kind === 'group') {
			layerAssets.push({
				nodeId: layer.node.id, name: layer.node.name, sourcePath: '', kind: 'group', parentId: layer.parentId,
				width, height, x: 0, y: 0, opacity: layer.opacity, visible: layer.node.visible, blendMode: layer.node.blendMode || 'normal', compositing: layer.compositing,
				groupPath: layer.groupPath, groupIds: layer.groupIds, support: layer.node.support, rasterMask,
			});
		} else if (layer.pixels) {
			layerAssets.push({
				nodeId: layer.node.id, name: layer.node.name, sourcePath: `xcf-layer-${index}`, kind: 'raster', parentId: layer.parentId,
				data: layer.pixels, typeMax: displayBytes ? 255 : 65535, width: layer.width, height: layer.height, x: layer.x, y: layer.y,
				opacity: layer.opacity, visible: layer.node.visible, blendMode: layer.node.blendMode || 'normal', compositing: layer.compositing,
				groupPath: layer.groupPath, groupIds: layer.groupIds, support: layer.node.support, rasterMask,
			});
		} else {
			// Its effects would find the layer below.
			continue;
		}
		for (let effectIndex = 0; effectIndex < layer.effects.length; effectIndex++) {
			const effect = layer.effects[effectIndex];
			if (!effect.adjustment) { continue; }
			layerAssets.push({
				nodeId: `${layer.node.id}-effect-${effectIndex}`, name: effect.name, sourcePath: `xcf-effect-${index}-${effectIndex}`,
				kind: 'adjustment', adjustment: effect.adjustment, parentId: layer.parentId,
				width, height, x: 0, y: 0, opacity: effect.opacity, visible: effect.visible, blendMode: 'normal',
				groupPath: layer.groupPath, groupIds: layer.groupIds, support: 'approximate', clipped: true,
			});
		}
	}
	const document: LayeredDocumentSummary = {
		format: 'xcf', width, height, bitDepth, colorMode,
		previewKind: 'reconstructed', previewIsAuthoritative: warnings.length === 0,
		previewWidth: width, previewHeight: height, layerCount: layers.length, rasterLayerCount, root, warnings,
	};
	// XCF has no flattened image. Its initial view is the composite of the
	// stack that Layers opens, including imported effects, groups and clipping.
	const finish = (rendered: ReturnType<CompositeLayers> | null): DecodedLayeredPreview => {
		return {
			width, height, channels: 4, bitDepth, sampleFormat: 1, data: rendered ? compositeRaster(rendered, bitDepth) : new Uint8Array(),
			formatLabel: 'GIMP XCF reconstructed preview', formatType: 'xcf', document, layerAssets: options.previewOnly ? [] : layerAssets,
			layerOrder: 'bottom-to-top',
			// Linear and perceptual images use the profile's primaries with other curves.
			iccProfile: sampleFormat.linear || precision % 100 === 75 ? undefined : imageProps.iccProfile, iccChannels: baseType === 1 ? 1 : 3,
			metadata: { xcfVersion: version, colorMode, precision, sampleFormat: sampleFormat.label, compression, layerCount: layers.length, previewAuthoritative: document.previewIsAuthoritative },
		};
	};
	return { stack: compositorStack(layerAssets), width, height, finish };
}

type BandCompositor = (stack: Layer[], width: number, height: number) => Promise<ReturnType<CompositeLayers> | null>;
let bandCompositor: BandCompositor | null = null;

/**
 * Where workers are available (the layered decode worker), an XCF preview's
 * composite runs in row bands on several of them (layer-compositor-bands.ts),
 * identical to the single composite; null keeps it on this thread.
 */
export function setBandCompositor(compositor: BandCompositor | null): void {
	bandCompositor = compositor;
}

export interface LayeredDecodeOptions {
	previewOnly?: boolean;
	layersOnly?: boolean;
	skipComposite?: boolean;
	layerSectionOnly?: boolean;
	prefetchedRows?: PsdPrefetchedRows;
	/** Also composite the layers, as `reconstructedData`. */
	reconstruct?: boolean;
}

/**
 * The layers to composite after a decode: when asked for, or when the
 * document was saved without its flattened image and is all layers.
 */
function reconstructionStack(result: DecodedLayeredPreview, options: LayeredDecodeOptions): Layer[] | null {
	if (options.previewOnly || result.document.previewKind === 'reconstructed') { return null; }
	if (!options.reconstruct && (options.layersOnly || !result.document.compositeMissing)) { return null; }
	const assets = result.layerAssets || [];
	if (!rasterAssetCount(assets)) { return null; }
	return compositorStack(result.layerOrder === 'bottom-to-top' ? assets : [...assets].reverse());
}

function withReconstruction(result: DecodedLayeredPreview, rendered: ReturnType<CompositeLayers>): DecodedLayeredPreview {
	const { document } = result;
	if (!document.compositeMissing) { return { ...result, reconstructedData: compositeRaster(rendered, result.bitDepth) }; }
	// The picture is all layers, so it has their precision.
	const bitDepth = rendered.typeMax === 65535 && !rendered.isFloat ? 16 : result.bitDepth;
	const raster = compositeRaster(rendered, bitDepth);
	const label = result.formatLabel.replace(/(composite|integrated preview)$/, 'layers');
	return {
		...result, data: raster, bitDepth, width: document.width, height: document.height, formatLabel: label,
		document: {
			...document, bitDepth, previewKind: 'reconstructed', previewIsAuthoritative: false,
			previewWidth: document.width, previewHeight: document.height,
			warnings: ['Saved without a flattened image; the picture is composed from the layers', ...document.warnings.filter(warning => !warning.startsWith('Embedded preview is '))],
		},
		metadata: { ...result.metadata, previewAuthoritative: false },
	};
}

/** `decodeLayeredPreview`, with composites run by the band compositor when one is set. */
export async function decodeLayeredPreviewAsync(format: string, buffer: ArrayBuffer, options: LayeredDecodeOptions = {}): Promise<DecodedLayeredPreview> {
	if (!bandCompositor) { return decodeLayeredPreview(format, buffer, options); }
	const started = performance.now();
	const run = async (stack: Layer[], width: number, height: number) =>
		await bandCompositor!(stack, width, height) ?? compositeLayers(stack, width, height);
	if (format !== 'xcf') {
		const result = decodeDocument(format, buffer, options);
		const stack = reconstructionStack(result, options);
		const complete = stack ? withReconstruction(result, await run(stack, result.document.width, result.document.height)) : result;
		complete.decodeTimings = [{ name: `decode-${format}-preview`, durationMs: performance.now() - started }];
		return complete;
	}
	const prepared = prepareXcfPreview(buffer, options);
	const prepareMs = performance.now() - started;
	const result = prepared.finish(options.layersOnly ? null : await run(prepared.stack, prepared.width, prepared.height));
	result.decodeTimings = [
		{ name: 'decode-xcf-preview', durationMs: performance.now() - started },
		{ name: 'decode-xcf-layers', durationMs: prepareMs },
	];
	return result;
}

function decodeDocument(format: string, buffer: ArrayBuffer, options: LayeredDecodeOptions): DecodedLayeredPreview {
	switch (format) {
		case 'ora': return archivePreviewResult('ora', buffer, options);
		case 'kra': return archivePreviewResult('kra', buffer, options);
		case 'psd': return decodePsdPreview(buffer, false, options);
		case 'psb': return decodePsdPreview(buffer, true, options);
		case 'xcf': return decodeXcfPreview(buffer, options);
		case 'affinity': return decodeAffinityPreview(buffer);
		default: throw new Error(`Unknown layered document format: ${format}`);
	}
}

export function decodeLayeredPreview(format: string, buffer: ArrayBuffer, options: LayeredDecodeOptions = {}): DecodedLayeredPreview {
	const started = performance.now();
	const decoded = decodeDocument(format, buffer, options);
	const stack = reconstructionStack(decoded, options);
	const result = stack ? withReconstruction(decoded, compositeLayers(stack, decoded.document.width, decoded.document.height)) : decoded;
	result.decodeTimings = [{ name: `decode-${format}-preview`, durationMs: performance.now() - started }];
	return result;
}
