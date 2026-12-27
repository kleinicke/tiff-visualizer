/** Shared, format-neutral description of a layered creative document. */

import type { LayerAdjustment, LayerCompositing } from './layer-compositor.js';

export type LayerSupportState = 'native' | 'cached-raster' | 'approximate' | 'inspect-only' | 'unsupported';

export type LayeredDocumentFormat = 'ora' | 'kra' | 'psd' | 'psb' | 'xcf' | 'affinity';

export type LayerNodeKind = 'group' | 'raster' | 'text' | 'vector' | 'smart-object' | 'adjustment' | 'fill' | 'filter' | 'unknown';

export interface LayerNodeSummary {
	id: string;
	name: string;
	kind: LayerNodeKind;
	support: LayerSupportState;
	visible: boolean;
	opacity: number;
	blendMode?: string;
	left?: number;
	top?: number;
	width?: number;
	height?: number;
	children?: LayerNodeSummary[];
	warnings?: string[];
}

export interface LayeredDocumentSummary {
	format: LayeredDocumentFormat;
	width: number;
	height: number;
	bitDepth: number;
	colorMode: string;
	previewKind: 'integrated' | 'merged' | 'embedded' | 'reconstructed';
	previewIsAuthoritative: boolean;
	previewWidth: number;
	previewHeight: number;
	layerCount: number;
	/**
	 * Layers that will carry pixels once the editable layers are decoded,
	 * known from the structure alone.
	 */
	rasterLayerCount?: number;
	root: LayerNodeSummary[];
	warnings: string[];
	/**
	 * The file was saved without its flattened image: what it holds instead is
	 * a placeholder or a thumbnail, and the picture is the composited layers.
	 */
	compositeMissing?: boolean;
	/** How the composited layers compare with the flattened image, over sampled pixels. */
	reconstruction?: { differentPixelRatio: number; maximumDifference: number };
}

export type LayeredPixelArray = Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array | Float64Array;

export interface LayeredRasterAsset {
	nodeId: string;
	name: string;
	sourcePath: string;
	kind?: 'raster' | 'group' | 'adjustment';
	adjustment?: LayerAdjustment;
	parentId?: string;
	data?: LayeredPixelArray;
	width: number;
	height: number;
	channels?: number;
	isFloat?: boolean;
	typeMax?: number;
	sourceNumericType?: 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float16' | 'float32' | 'float64';
	x: number;
	y: number;
	opacity: number;
	visible: boolean;
	blendMode: string;
	/** How a GIMP layer meets the ones below; absent for the usual blending of stored values. */
	compositing?: LayerCompositing;
	groupPath: string[];
	groupIds: string[];
	support: LayerSupportState;
	clipped?: boolean;
	rasterMask?: {
		data: Uint8Array;
		width: number;
		height: number;
		channels: number;
		typeMax: number;
		x: number;
		y: number;
	};
}

export interface DecodedLayeredPreview {
	width: number;
	height: number;
	channels: number;
	bitDepth: number;
	sampleFormat: 1 | 3;
	data: LayeredPixelArray;
	integratedData?: LayeredPixelArray;
	reconstructedData?: LayeredPixelArray;
	layerAssets?: LayeredRasterAsset[];
	/** Order used by layerAssets. The compositor itself always consumes bottom-to-top. */
	layerOrder?: 'top-to-bottom' | 'bottom-to-top';
	formatLabel: string;
	formatType: LayeredDocumentFormat;
	document: LayeredDocumentSummary;
	metadata: Record<string, string | number | boolean>;
	/** The ICC profile of `data` and the layers, and the components it describes (1 gray, 3 RGB). */
	iccProfile?: Uint8Array;
	iccChannels?: 1 | 3;
	decodeTimings?: { name: string; durationMs: number }[];
}
