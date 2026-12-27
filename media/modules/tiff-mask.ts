/**
 * Mask pages of a TIFF (GeoTIFFs of aerial images have them, because JPEG has
 * no alpha): pixels where the mask is 0 lie outside the scene. They become NaN,
 * which every consumer already leaves out: the renderer paints it in the
 * no-value colour, and statistics, histogram and measurements skip it.
 */

/** Largest decoded picture whose samples are copied for its mask, in samples. */
export const MASKED_SAMPLES_MAX = 300_000_000;

interface DecodedSamples {
	width: number;
	height: number;
	channels: number;
	data: ArrayLike<number>;
	exactData?: ArrayLike<number>;
}

/**
 * `decoded` with every sample outside the mask NaN. `mask` has one sample per
 * pixel and is not 0 inside. Integers move to a float carrier that holds them
 * exactly, and what described the whole picture (range, planes) is left out.
 */
export function hideMaskedPixels<T extends DecodedSamples>(decoded: T, mask: ArrayLike<number>): T & { masked: true } {
	const { width, height, channels } = decoded;
	if (mask.length !== width * height) { return decoded as T & { masked: true }; }
	const hide = <C extends Float32Array | Float64Array>(samples: C): C => {
		for (let pixel = 0, at = 0; pixel < mask.length; pixel++, at += channels) {
			if (!mask[pixel]) { samples.fill(NaN, at, at + channels); }
		}
		return samples;
	};
	const { min: _min, max: _max, rasters: _rasters, planes: _planes, ...rest } = decoded as T & Record<string, unknown>;
	return {
		...rest,
		data: hide(Float32Array.from(decoded.data)),
		...(decoded.exactData ? { exactData: hide(Float64Array.from(decoded.exactData)) } : {}),
		masked: true,
	} as unknown as T & { masked: true };
}
