/** What a file without a header probably holds, judged by its name and its size. */
import type { RawLayout, RawType } from '../../shared/raw-layout.js';

export const imageBytes = (layout: RawLayout): number => layout.width * layout.height * layout.channels * Number(layout.type[1]);

/** Whether `layout` describes a file of `size` bytes, in words. */
export function describeFit(layout: RawLayout | null, size: number): { fits: boolean, text: string } {
	if (!layout) { return { fits: false, text: 'Enter a width and a height.' }; }
	const bytes = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'byte' : 'bytes'}`;
	const image = imageBytes(layout);
	const available = Math.max(0, size - layout.offset);
	const images = Math.floor(available / image);
	if (images < 1) { return { fits: false, text: `One image of this size needs ${bytes(image)}; the file has ${bytes(available)}${layout.offset ? ' after the header' : ''}.` }; }
	const left = available - images * image;
	return { fits: true, text: `${images === 1 ? 'One image' : `${images.toLocaleString('en-US')} images`}, ${left ? `${bytes(left)} left over` : 'exactly the size of the file'}.` };
}

/** The height that uses up the file at this width, or null when none does. */
export function fittingHeight(layout: RawLayout, size: number): number | null {
	const height = (size - layout.offset) / imageBytes({ ...layout, height: 1 });
	return Number.isInteger(height) && height > 0 ? height : null;
}

const TYPE_NAMES: ReadonlyArray<readonly [RegExp, RawType]> = [
	[/float16|half|(?:^|[^a-z])f16/, 'f2'], [/float64|double|(?:^|[^a-z])f64|64f/, 'f8'], [/float|(?:^|[^a-z])f32|32f/, 'f4'],
	[/uint8|(?:^|[^a-z])u8|8u|byte|(?:^|[^\d])8.?bit/, 'u1'], [/int8|(?:^|[^a-z])[si]8(?!\d)|8s/, 'i1'],
	[/uint16|ushort|(?:^|[^a-z])u16|16u|(?:^|[^\d])1[0246].?bit/, 'u2'], [/int16|short|(?:^|[^a-z])[si]16|16s/, 'i2'],
	[/uint32|(?:^|[^a-z])u32|32u/, 'u4'], [/int32|(?:^|[^a-z])[si]32|32s/, 'i4'],
];

/** What a name such as `scan_512x512x40_uint16.raw` says. */
export function layoutInName(name: string): Partial<RawLayout> {
	const text = name.toLowerCase().replace(/\.[^.]*$/, '');
	const sides = /(?:^|\D)(\d{1,6}) ?[x×] ?(\d{1,6})(?:\D|$)/.exec(text);
	const type = TYPE_NAMES.find(([pattern]) => pattern.test(text))?.[1];
	const channels = /(?:^|[^a-z])(rgba|bgra|rgb|bgr)(?:[^a-z]|$)/.exec(text)?.[1].length;
	const bigEndian = /(?:^|[^a-z])(?:be|big.?endian|msb)(?:[^a-z]|$)/.test(text);
	return {
		...(sides && Number(sides[1]) && Number(sides[2]) ? { width: Number(sides[1]), height: Number(sides[2]) } : {}),
		...(type ? { type } : {}), ...(channels ? { channels } : {}), ...(bigEndian ? { bigEndian } : {}),
	};
}

/** Width to height of common sensors and screens, the likeliest first. */
const RATIOS: ReadonlyArray<readonly [number, number]> = [[1, 1], [4, 3], [3, 2], [16, 9], [5, 4], [2, 1], [16, 10]];
const PIXELS: ReadonlyArray<readonly [RawType, number]> = [['u1', 1], ['u2', 1], ['f4', 1], ['u1', 3]];

const COMMON_SIZES: ReadonlySet<string> = new Set(['320x240', '640x480', '800x600', '1024x768', '1280x720', '1280x960', '1280x1024',
	'1600x1200', '1920x1080', '1920x1200', '2048x1536', '2560x1440', '2592x1944', '3840x2160', '4000x3000', '4096x3072', '6000x4000']);

/** Layouts of one image that use every byte of the file, for a click. */
export function likelyLayouts(size: number, limit = 6): RawLayout[] {
	const found: RawLayout[] = [];
	for (const [across, down] of RATIOS) {
		for (const [type, channels] of PIXELS) {
			const unit = Math.sqrt(size / (across * down * channels * Number(type[1])));
			if (Number.isInteger(unit) && unit * down >= 16) {
				found.push({ width: unit * across, height: unit * down, type, channels, offset: 0, bigEndian: false });
			}
		}
	}
	// Sizes that cameras, screens and detectors really have come first.
	const common = ({ width, height }: RawLayout) => COMMON_SIZES.has(`${width}x${height}`) || (width === height && Number.isInteger(Math.log2(width)));
	return [...found.filter(common), ...found.filter(layout => !common(layout))].slice(0, limit);
}

/** What the form starts with: the name's word first, then the last answers if they fit, then the size's. */
export function firstGuess(name: string, size: number, last?: RawLayout): RawLayout {
	const base: RawLayout = { width: 0, height: 0, type: 'u1', channels: 1, offset: 0, bigEndian: false };
	const named = layoutInName(name);
	if (named.width && named.height) {
		const guess = { ...base, ...named, width: named.width, height: named.height };
		if (named.type) { return guess; }
		const pixel = size / (guess.width * guess.height * guess.channels);
		const single = PIXELS.find(([type, channels]) => Number(type[1]) * channels === pixel && (channels === 1 || guess.channels === 1));
		return single ? { ...guess, type: single[0], channels: guess.channels * single[1] }
			: { ...guess, type: pixel % 2 === 0 ? 'u2' : 'u1' };
	}
	if (last && describeFit(last, size).fits) { return { ...last, ...named }; }
	const likely = likelyLayouts(size, 100).find(layout => !named.type || layout.type === named.type);
	return { ...base, ...(last ? { type: last.type, channels: last.channels, bigEndian: last.bigEndian } : {}), ...likely, ...named };
}
