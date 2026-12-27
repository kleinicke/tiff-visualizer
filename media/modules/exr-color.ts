/** EXR layers that store data in channels named R, G and B. */
const DATA_LAYER = /(?:^|[._ -])(?:normals?|n|position|pos|p|uv|st|motion|velocity|vector|depth|z|id|crypto\w*)$/i;

/**
 * Whether the shown channels are a color picture: R, G and B of a layer that is
 * not data. Such an image opens with 1.0 as white and gamma; depth, normals and
 * other data open on their own range.
 */
export function isColorPicture(displayedChannels: string[] | undefined): boolean {
	const channels = (displayedChannels || []).map(name => ({ layer: name.replace(/\.?[^.]*$/, ''), leaf: name.split('.').pop()!.toUpperCase() }));
	const has = (...leaves: string[]) => leaves.every(leaf => channels.some(channel => channel.leaf === leaf));
	// Luminance with chroma differences (Y, RY, BY) is shown converted to RGB.
	return (has('R', 'G', 'B') || has('Y', 'RY', 'BY')) && !DATA_LAYER.test(channels[0].layer);
}
