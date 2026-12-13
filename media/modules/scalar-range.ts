import { scalar_range_f32, scalar_range_u16, scalar_range_u8 } from '../wasm/tiff-wasm.js';

// Reuse a bounded region of WASM memory across chunks. The original buffer
// remains the decode result and transfers to the viewer without a copy.
export function scalarRange(data: Float32Array | Uint16Array | Uint8Array) {
	const chunk = (512 * 1024) / data.BYTES_PER_ELEMENT;
	const ceiling = data instanceof Float32Array ? Infinity : data instanceof Uint16Array ? 65535 : 255;
	let min = Infinity, max = -Infinity, nonFiniteCount = 0;
	for (let i = 0; i < data.length; i += chunk) {
		const part = data.subarray(i, i + chunk);
		const [lo, hi, bad] = part instanceof Float32Array ? scalar_range_f32(part)
			: part instanceof Uint16Array ? scalar_range_u16(part) : scalar_range_u8(part);
		if (lo < min) min = lo;
		if (hi > max) max = hi;
		nonFiniteCount += bad;
		if (min === 0 && max === ceiling) break;
	}
	return { min, max, validCount: data.length - nonFiniteCount, nonFiniteCount };
}
