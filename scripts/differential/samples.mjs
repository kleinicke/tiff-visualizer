const ARRAYS = {
	u1: Uint8Array, i1: Int8Array, u2: Uint16Array, i2: Int16Array, u4: Uint32Array, i4: Int32Array,
	u8: BigUint64Array, i8: BigInt64Array, f4: Float32Array, f8: Float64Array,
};

function referenceSamples({ bytes, dtype }) {
	const Type = ARRAYS[dtype];
	if (!Type) { throw new Error(`no reader for reference type ${dtype}`); }
	return new Type(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

/**
 * `decoded`: { width, height, channels, data, exactData? }, interleaved.
 *
 * equal      every sample is the reference's (as a float64)
 * rounded    every sample is the reference's rounded to float32, the viewer's carrier
 * different  anything else, including another shape
 */
export function compareSamples(decoded, expected) {
	const shape = `${decoded.width}x${decoded.height}x${decoded.channels}`;
	const wanted = `${expected.width}x${expected.height}x${expected.channels}`;
	if (shape !== wanted) { return { status: 'different', detail: `shape ${shape}, reference ${wanted}` }; }
	const reference = referenceSamples(expected);
	for (const [name, data] of [['samples', decoded.data], ...(decoded.exactData ? [['exact samples', decoded.exactData]] : [])]) {
		if (data.length !== reference.length) { return { status: 'different', detail: `${data.length} ${name}, reference ${reference.length}` }; }
	}
	const tolerance = expected.tolerance ?? 0;
	let wrong = 0, first = -1, rounded = false;
	for (let i = 0; i < reference.length; i++) {
		const want = Number(reference[i]);
		const got = decoded.data[i], exact = decoded.exactData ? decoded.exactData[i] : got;
		if (Object.is(exact, want) || exact === want || (exact !== exact && want !== want)) {
			// Beside exact samples the float32 carrier is only drawn, so it may
			// miss the last digit; the readouts take the exact ones.
			if (!decoded.exactData || got === Math.fround(want) || (got !== got && want !== want)
				|| Math.abs(got - want) <= Math.abs(want) * 2 ** -22) { continue; }
		} else if (got === Math.fround(want) && !decoded.exactData) { rounded = true; continue; }
		else if (tolerance && Math.abs(got - want) <= tolerance) { continue; }
		wrong++;
		if (first < 0) { first = i; }
	}
	if (wrong) {
		const pixel = Math.floor(first / expected.channels);
		const at = `x ${pixel % expected.width}, y ${Math.floor(pixel / expected.width)}, channel ${first % expected.channels}`;
		return { status: 'different', detail: `${(100 * wrong / reference.length).toFixed(1)}% of samples, first at ${at}: ${decoded.exactData?.[first] ?? decoded.data[first]}, reference ${reference[first]}` };
	}
	return { status: rounded ? 'rounded' : 'equal', detail: '' };
}
