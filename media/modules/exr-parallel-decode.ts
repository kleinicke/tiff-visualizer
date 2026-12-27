"use strict";

import type { DecodeWorkerLike } from './decode-worker-client.js';
import { decodeExrZipBlocks, type ExrZipBlockPlan } from './strip-parallel-decode.js';
import { PerfTrace } from './perf-trace.js';

export interface ParallelExrResult {
	width: number;
	height: number;
	data: Float32Array;
	format: number;
	type: number;
	channelNames: string[];
	displayedChannels: string[];
	flipY: boolean;
	allTagsJson: string;
	/** The "Channels" selector (`selectors` / `selectedIndices`). */
	metadata?: Record<string, any>;
	stats: { min: number; max: number };
	channels: number;
	decodedWith: string;
	decodeTimings: { name: string; durationMs: number }[];
}

/** Decode guarded single-part scanline EXRs (ZIP16, and PIZ, RLE, ZIP1, PXR24 or B44 with the exr crate's block decoder; any channels, half or float) across workers. */
export async function tryParallelExrDecode(
	buffer: ArrayBuffer,
	worker: DecodeWorkerLike | null | undefined,
	options: { channelGroup?: number; channelLabel?: string } = {},
): Promise<{ result: ParallelExrResult | null; source: ArrayBuffer }> {
	// A source that arrives before the worker has booted (a file picked in the
	// standalone viewer does) would otherwise skip the parallel path entirely.
	if (worker && !worker.canDecode('exr-zip-plan')) { await worker.whenBooting?.(); }
	if (!worker?.canDecode('exr-zip-plan') || buffer.byteLength === 0) {
		return { result: null, source: buffer };
	}
	const response = await worker.decode('exr-zip-plan', buffer, options);
	const plan = response?.ok ? response.result : null;
	let source: ArrayBuffer | null = plan?.source instanceof ArrayBuffer
		? plan.source
		: response?.buffer instanceof ArrayBuffer ? response.buffer : new ArrayBuffer(0);
	if (!plan?.supported) { return { result: null, source: source! }; }

	// The planner names where each block lies in the file it was given instead
	// of copying them all, unless the layout is unusual. The block plan is then
	// the only holder of the file, and the pool lets go of it once each worker
	// has a copy of its blocks: the file is not kept through the decode.
	const inFile = plan.offsets instanceof Uint32Array && plan.offsets.length > 0;
	const blocks: ExrZipBlockPlan = {
		width: Number(plan.width),
		height: Number(plan.height),
		dataY: Number(plan.dataY),
		counts: plan.counts,
		yCoordinates: plan.yCoordinates,
		compressed: inFile ? new Uint8Array(source!) : plan.compressed,
		offsets: inFile ? plan.offsets : undefined,
		channelKinds: plan.channelKinds instanceof Uint32Array ? plan.channelKinds : undefined,
		selection: plan.selection instanceof Int32Array ? plan.selection : undefined,
		compression: Number(plan.compression ?? 3),
		linesPerBlock: Number(plan.linesPerBlock ?? 16),
		header: plan.header instanceof Uint8Array ? plan.header : undefined,
	};
	plan.source = null;
	plan.compressed = null;
	if (inFile) { source = null; }
	const decoded = await decodeExrZipBlocks(blocks);
	if (!decoded) {
		// Declined before dispatch: the file is intact. After a failed range it
		// is gone and the caller reads it again.
		const intact = inFile ? blocks.compressed.buffer as ArrayBuffer : source!;
		return { result: null, source: intact.byteLength ? intact : new ArrayBuffer(0) };
	}
	source = null;
	worker.retireAfterDecode?.();
	PerfTrace.mark('decode-worker(exr)');
	PerfTrace.detail('decode-exr-zip-plan', Number(plan.planMs || 0));
	PerfTrace.detail('decode-exr-zip-workers', decoded.durationMs);
	const channelName = String(plan.channelName || 'Y');
	// As decode_exr_fast reports them: every channel, and the displayed ones.
	const channelNames: string[] = Array.isArray(plan.channelNames) ? plan.channelNames.map(String) : [channelName];
	const displayedChannels: string[] = Array.isArray(plan.displayedChannels) ? plan.displayedChannels.map(String) : [channelName];
	return {
		// The parallel result is complete; do not retain the original 44-100MB
		// source through deferred rendering.
		source: new ArrayBuffer(0),
		result: {
			width: Number(plan.width),
			height: Number(plan.height),
			data: decoded.data,
			format: decoded.channels === 1 ? 1028 : 1023,
			// Samples are f32 either way; the type names the source precision.
			type: sourceIsHalf(plan.channelKinds, plan.selection) ? 1016 : 1015,
			channelNames,
			displayedChannels,
			flipY: false,
			allTagsJson: String(plan.allTagsJson || '[]'),
			metadata: plan.metadata && typeof plan.metadata === 'object' ? plan.metadata : undefined,
			stats: { min: decoded.min, max: decoded.max },
			channels: decoded.channels,
			decodedWith: `wasm (${decoded.workers} EXR ${EXR_CODECS[Number(plan.compression ?? 3)] ?? 'block'} workers)`,
			decodeTimings: [
				{ name: 'decode-exr-zip-plan', durationMs: Number(plan.planMs || 0) },
				{ name: 'decode-exr-zip-workers', durationMs: decoded.durationMs },
			],
		},
	};
}

/** OpenEXR compression ids, as the block plan reports them. */
const EXR_CODECS: Record<number, string> = { 1: 'RLE', 2: 'ZIP1', 3: 'ZIP', 4: 'PIZ', 5: 'PXR24', 6: 'B44', 7: 'B44A' };

/** True when every displayed source channel is half float (EXR pixel type 1). */
function sourceIsHalf(kinds: unknown, selection: unknown): boolean {
	if (!(kinds instanceof Uint32Array) || !(selection instanceof Int32Array)) { return false; }
	const shown = Array.from(selection).filter(index => index >= 0);
	return shown.length > 0 && shown.every(index => kinds[index] === 1);
}
