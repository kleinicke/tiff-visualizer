/**
 * Display ranges that a file suggests for Auto mode in place of its minimum
 * and maximum. They belong to the image, not to the session settings, so they
 * never carry over to the next file. Used by the viewer and its hosts.
 */
export interface AutoRange {
	label: string;
	/** Absent for the image's own minimum and maximum. */
	range?: { min: number; max: number };
}

export const FULL_RANGE: AutoRange = { label: 'Full range' };
/** The range of the plane before, which `keepPlaneRange` draws this one with. */
export const KEPT_RANGE = 'Kept range';
/** The shown plane's own range, for the planes after it as well. */
export const FIT_PLANE: AutoRange = { label: 'Fit this plane' };

/**
 * The ranges to offer for the shown image; `shown` is what the viewer reported
 * it is drawn with.
 */
export function offeredRanges(metadata: Record<string, any> | null | undefined, shown?: { min?: number; max?: number; label?: string } | null): AutoRange[] {
	const ranges = autoRanges(metadata);
	return shown?.label === KEPT_RANGE && shown.min !== undefined && shown.max !== undefined
		? [{ label: KEPT_RANGE, range: { min: shown.min, max: shown.max } }, FIT_PLANE, ...ranges] : ranges;
}

/**
 * The ranges Auto mode can use for this image, the default first; empty when
 * only the minimum and maximum apply. `metadata` is what the decoder reports:
 * a CZI has the range last set in ZEN, a DICOM lists the windows stored in the file, a TIFF from ImageJ has the range
 * it was saved with, and the viewer adds the zscale range of a FITS image (zscale.ts).
 */
export function autoRanges(metadata: Record<string, any> | null | undefined): AutoRange[] {
	if (metadata?.format === 'FITS' && metadata.zscale) {
		return [{ label: 'zscale', range: metadata.zscale }, FULL_RANGE];
	}
	if (metadata?.format === 'CZI' && metadata.savedRange?.max > metadata.savedRange?.min) {
		return [FULL_RANGE, { label: 'Saved in ZEN', range: metadata.savedRange }];
	}
	if (metadata?.imageJRange) {
		return [{ label: 'Saved in ImageJ', range: metadata.imageJRange }, FULL_RANGE];
	}
	if (metadata?.format !== 'DICOM' || !Array.isArray(metadata.windows)) { return []; }
	const ranges: AutoRange[] = [];
	for (const { name, center, width, min, max } of metadata.windows) {
		const label = `${name || 'Window'} ${center}/${width}`;
		if (max > min && !ranges.some(range => range.label === label)) { ranges.push({ label, range: { min, max } }); }
	}
	return ranges.length ? [...ranges, FULL_RANGE] : [];
}
