/**
 * A decoder whose sample count disagrees with the size it reports has misread
 * the file. Shown anyway, the picture is silently wrong: shifted, or partly in
 * the colour for missing values.
 */
export function requireSampleCount(format: string, samples: number, width: number, height: number, channels: number): void {
	if (samples === width * height * channels) { return; }
	throw new Error(`The ${format.toUpperCase()} decoder returned ${samples.toLocaleString('en-US')} samples for a `
		+ `${width} × ${height} image with ${channels} channel${channels === 1 ? '' : 's'}. `
		+ 'The file is damaged, or uses a feature this viewer does not read correctly.');
}
