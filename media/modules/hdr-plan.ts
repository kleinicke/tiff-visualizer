/** A transferable snapshot of the Rust scanline index. Its offsets belong
 * to the exact source buffer returned in the same worker response. */
export interface HdrPlan {
	width: number;
	height: number;
	offsets: Float64Array;
	exposure: number;
	gamma: number;
	allTagsJson: string;
}

export function planHdr(bytes: Uint8Array, build: (bytes: Uint8Array) => any): HdrPlan | null {
	if (typeof build !== 'function') return null;
	let plan;
	try {
		plan = build(bytes);
		return {
			width: plan.width, height: plan.height, offsets: plan.offsets,
			exposure: plan.exposure, gamma: plan.gamma, allTagsJson: plan.all_tags_json,
		};
	} catch {
		return null;
	} finally {
		plan?.free();
	}
}
