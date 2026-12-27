/** How the samples of a file without a header are laid out, as the user said it. */
export interface RawLayout {
	width: number;
	height: number;
	/** NumPy's code for the number type, without its byte order. */
	type: RawType;
	/** Values stored side by side for each pixel. */
	channels: number;
	/** Bytes before the first image. */
	offset: number;
	bigEndian: boolean;
}

/** The answers for files of `size` bytes; the most recent ones come first in a list. */
export type RememberedLayout = RawLayout & { size: number };

export const RAW_TYPES = {
	u1: '8-bit unsigned (uint8)', u2: '16-bit unsigned (uint16)', i2: '16-bit signed (int16)',
	f4: '32-bit float (float32)', f8: '64-bit float (float64)', f2: '16-bit float (float16)',
	i1: '8-bit signed (int8)', u4: '32-bit unsigned (uint32)', i4: '32-bit signed (int32)',
	u8: '64-bit unsigned (uint64)', i8: '64-bit signed (int64)',
} as const;
export type RawType = keyof typeof RAW_TYPES;

const REMEMBERED = 20;
const whole = (value: unknown, least: number): value is number => Number.isSafeInteger(value) && (value as number) >= least;

/** `value` as a layout, or null when it is none: it comes from storage or from a form. */
export function readRawLayout(value: any): RawLayout | null {
	if (!value || !whole(value.width, 1) || !whole(value.height, 1) || !whole(value.channels, 1) || value.channels > 1024
		|| !whole(value.offset, 0) || !Object.keys(RAW_TYPES).includes(value.type)) { return null; }
	return { width: value.width, height: value.height, type: value.type, channels: value.channels, offset: value.offset, bigEndian: value.bigEndian === true };
}

export function readRememberedLayouts(value: unknown): RememberedLayout[] {
	return (Array.isArray(value) ? value : []).slice(0, REMEMBERED).flatMap(entry => {
		const layout = readRawLayout(entry);
		return layout && whole(entry.size, 1) ? [{ ...layout, size: entry.size }] : [];
	});
}

export function rememberLayout(remembered: readonly RememberedLayout[], layout: RawLayout, size: number): RememberedLayout[] {
	return [{ ...layout, size }, ...remembered.filter(entry => entry.size !== size)].slice(0, REMEMBERED);
}
