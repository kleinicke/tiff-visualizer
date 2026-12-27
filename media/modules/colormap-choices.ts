/** The colormaps that show a value range, in the order every picker lists them. */
export const COLORMAPS: readonly { value: string; label: string; description: string }[] = [
	{ value: 'viridis', label: 'Viridis', description: 'Purple-blue-green-yellow perceptually uniform colormap' },
	{ value: 'plasma', label: 'Plasma', description: 'Purple-pink-orange perceptually uniform colormap' },
	{ value: 'inferno', label: 'Inferno', description: 'Black-purple-orange-yellow perceptually uniform colormap' },
	{ value: 'magma', label: 'Magma', description: 'Black-purple-pink-yellow perceptually uniform colormap' },
	{ value: 'rdbu', label: 'Blue-white-red', description: 'Diverging colormap for differences and other signed data (RdBu_r)' },
	{ value: 'jet', label: 'Jet', description: 'Rainbow colormap (blue-cyan-green-yellow-red)' },
	{ value: 'hot', label: 'Hot', description: 'Black-red-orange-yellow-white colormap' },
	{ value: 'cool', label: 'Cool', description: 'Cyan-magenta colormap' },
	{ value: 'turbo', label: 'Turbo', description: 'Improved rainbow colormap' },
	{ value: 'gray', label: 'Gray', description: 'Grayscale colormap' },
];

/** Gives every whole number its own colour, whatever the display range is. */
export const LABEL_COLORMAP = 'labels';

/** What can be applied to an image: a range colormap, or label colours. */
export const DISPLAY_COLORMAPS: typeof COLORMAPS = [
	...COLORMAPS,
	{ value: LABEL_COLORMAP, label: 'Labels', description: 'One distinct color per whole number, for masks and segmentations; 0 stays black' },
];
