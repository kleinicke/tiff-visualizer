"use strict";

import { UNCALIBRATED, type Calibration } from './types.js';

/**
 * Spatial calibration.
 *
 * ImageJ generally asks the user to set the scale by hand. We should not have
 * to: TIFF has carried resolution tags since 1986 and OME-TIFF states physical
 * pixel size explicitly, so in most cases the answer is already in the file.
 * Auto-populating it — and saying where the number came from — removes the most
 * common source of silently wrong measurements, which is a forgotten or
 * mistyped scale.
 *
 * No unit conversion is attempted between different source units. Source
 * metadata disagrees about spelling ("um", "µm", "micron", "MICROMETER") often
 * enough that normalising by guesswork would eventually corrupt a number
 * without anyone noticing.
 */

/** TIFF ResolutionUnit values. */
const RESOLUTION_UNIT_NONE = 1;
const RESOLUTION_UNIT_INCH = 2;
const RESOLUTION_UNIT_CENTIMETER = 3;

/** Coerce a TIFF rational, array, or scalar tag into a number. */
function tagNumber(value: unknown): number | undefined {
	if (typeof value === 'number') { return Number.isFinite(value) ? value : undefined; }
	if (Array.isArray(value)) {
		if (value.length === 1) { return tagNumber(value[0]); }
		// Rationals arrive as [numerator, denominator] from some decoders.
		if (value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number') {
			return value[1] !== 0 ? value[0] / value[1] : undefined;
		}
		return tagNumber(value[0]);
	}
	return undefined;
}

/**
 * The unit ImageJ writes into its ImageDescription (`unit=\u00B5m`), or null.
 *
 * ImageJ only has two TIFF ResolutionUnit values to offer (inch, centimetre),
 * so for anything else it writes ResolutionUnit "none" and keeps the real unit
 * here, with non-ASCII characters as literal `\uXXXX` escapes. XResolution is
 * still pixels per that unit. "pixel" is ImageJ's word for "not calibrated".
 */
export function imageJUnit(description: unknown): string | null {
	return imageJField(description, 'unit');
}

/** One `key=value` line of an ImageJ description, `\uXXXX` escapes decoded, or null. */
function imageJField(description: unknown, key: string): string | null {
	const text = String(description ?? '').replace(/\0/g, '');
	if (!text.startsWith('ImageJ=')) { return null; }
	const line = text.split(/\r?\n/).find(entry => entry.startsWith(`${key}=`));
	if (!line) { return null; }
	const unit = line.slice(key.length + 1).replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex) => String.fromCharCode(parseInt(hex, 16))).trim();
	return unit && !/^(pixels?|px)$/i.test(unit) ? unit : null;
}

/**
 * Derive calibration from baseline TIFF resolution tags.
 *
 * XResolution/YResolution are *pixels per unit*, so pixel size is their
 * reciprocal. ResolutionUnit 1 ("no absolute unit") is explicitly meaningless
 * as a physical scale and is rejected rather than being reported as inches.
 */
export function calibrationFromTiffTags(ifd: Record<string, unknown> | null | undefined): Calibration | null {
	if (!ifd) { return null; }
	const xResolution = tagNumber(ifd.t282);
	const yResolution = tagNumber(ifd.t283);
	const declaredUnit = tagNumber(ifd.t296);
	const unitTag = declaredUnit ?? RESOLUTION_UNIT_INCH;

	if (!xResolution || !yResolution || xResolution <= 0 || yResolution <= 0) { return null; }
	// ImageJ's own unit applies when the tag says "none" (or a decoder dropped it).
	const imageJ = declaredUnit === undefined || declaredUnit === RESOLUTION_UNIT_NONE ? imageJUnit(ifd.t270) : null;
	if (unitTag === RESOLUTION_UNIT_NONE && !imageJ) { return null; }
	// ImageJ writes `yunit=` when the vertical unit differs; one unit for both
	// axes would then report areas in a unit neither axis uses.
	const imageJYUnit = imageJ ? imageJField(ifd.t270, 'yunit') : null;
	if (imageJYUnit && imageJYUnit !== imageJ) { return null; }

	const unit = imageJ ? imageJ
		: unitTag === RESOLUTION_UNIT_CENTIMETER ? 'cm'
			: unitTag === RESOLUTION_UNIT_INCH ? 'inch'
				: null;
	if (!unit) { return null; }

	// A 1×1 resolution is the default a writer emits when it has nothing to say;
	// treating it as "one pixel is one inch" would be actively misleading.
	// ImageJ writes a unit only for a calibrated image, so with one, 1×1 is a
	// real scale: one pixel per micron.
	if (xResolution === 1 && yResolution === 1 && !imageJ) { return null; }

	return {
		pixelWidth: 1 / xResolution,
		pixelHeight: 1 / yResolution,
		unit,
		origin: 'tiff-resolution',
	};
}

const NUMBER = '[+-]?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?';
const FRACTION = new RegExp(`^\\s*(${NUMBER})\\s*/\\s*(${NUMBER})(?=\\s|$|\\()`, 'i');

/**
 * The number in a tag value as the tag list prints it. The Rust decoder writes
 * rationals as "1970051/1000000 (1.970051)": the exact fraction, then a
 * rounded decimal, so the fraction is the one to read. "300, 1" (numerator,
 * denominator) and plain numbers are the other shapes in use.
 */
function tagTextNumber(text: string): number | undefined {
	const fraction = FRACTION.exec(text);
	if (fraction) {
		const denominator = parseFloat(fraction[2]);
		return denominator !== 0 ? parseFloat(fraction[1]) / denominator : undefined;
	}
	const parts = text.split(',').map(part => parseFloat(part.trim()));
	if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] !== 0) {
		return parts[0] / parts[1];
	}
	return Number.isFinite(parts[0]) ? parts[0] : undefined;
}

/**
 * The pixel size that slide scanners and microscopes write into their own
 * metadata, in micrometres. Their resolution tags are missing or describe a
 * printed page.
 */
function calibrationFromInstrument(tags: { tag?: number | null; name?: string; value?: unknown }[]): Calibration | null {
	const text = (id: number) => String(tags.find(tag => tag?.tag === id)?.value ?? '');
	const description = text(270);
	const measured = (format: string, x: unknown, y: unknown = x, z?: unknown): Calibration | null => {
		const [pixelWidth, pixelHeight, depth] = [x, y, z].map(Number);
		return pixelWidth > 0 && pixelHeight > 0 && Number.isFinite(pixelWidth * pixelHeight)
			? { pixelWidth, pixelHeight, pixelDepth: depth > 0 ? depth : undefined, unit: 'µm', origin: 'tiff-metadata', format } : null;
	};
	const number = (pattern: string) => new RegExp(`${pattern}\\s*(${NUMBER})`, 'i').exec(description)?.[1];
	if (/^Aperio/i.test(description)) { return measured('Aperio', number('\\|\\s*MPP\\s*=')); }
	if (/<MetaData>[^]*<PlaneInfo>/.test(description)) {
		const property = (id: string) => new RegExp(`<prop [^>]*id="${id}"[^>]*value="([^"]*)"`).exec(description)?.[1];
		return property('spatial-calibration-state') === 'on' && /^(?:um|µm|microns?)$/i.test(property('spatial-calibration-units') ?? '')
			? measured('MetaMorph', property('spatial-calibration-x'), property('spatial-calibration-y')) : null;
	}
	if (/<scn\b/.test(description)) {
		// Sizes in nanometres. The file holds several images; this is the one with a level of the size shown.
		const width = Number.parseInt(text(256));
		for (const [image] of description.matchAll(/<image\b[^]*?<\/image>/g)) {
			const size = (tag: string) => {
				const found = new RegExp(`<${tag}\\b[^>]*>`).exec(image)?.[0] ?? '';
				return ['sizeX', 'sizeY'].map(axis => Number(new RegExp(`${axis}="([^"]*)"`).exec(found)?.[1]));
			};
			if (![...image.matchAll(/<(?:pixels|dimension)\b[^>]*sizeX="(\d+)"/g)].some(match => Number(match[1]) === width)) { continue; }
			const [pixels, view] = [size('pixels'), size('view')];
			return measured('Leica SCN', view[0] / pixels[0] / 1000, view[1] / pixels[1] / 1000);
		}
		return null;
	}
	if (/<DataObject\b[^>]*DPUfsImport/.test(description)) {
		// Rows, then columns, in millimetres; the first entry is the scan itself.
		const spacing = [...(/Name="DICOM_PIXEL_SPACING"[^>]*>([^<]*)</.exec(description)?.[1] ?? '').matchAll(new RegExp(NUMBER, 'gi'))];
		return measured('Philips', Number(spacing[1]?.[0]) * 1000, Number(spacing[0]?.[0]) * 1000);
	}
	const lsm = text(34412);
	const voxel = (axis: string) => Number(new RegExp(`VoxelSize${axis} = (${NUMBER}) m`, 'i').exec(lsm)?.[1]) * 1e6;
	return lsm ? measured('Zeiss LSM', voxel('X'), voxel('Y'), voxel('Z')) : null;
}

/**
 * Derive calibration from the flat tag list the metadata panel already builds.
 *
 * The WASM decoder and the geotiff.js fallback expose resolution tags under
 * different shapes but the same names, and both stringify their values, so
 * matching on the name and re-parsing is the one approach that works on both
 * paths without duplicating either decoder's tag walk.
 */
export function calibrationFromTagList(
	tags: { tag?: number | null; name?: string; value?: unknown }[] | null | undefined,
): Calibration | null {
	if (!Array.isArray(tags)) { return null; }
	const fromInstrument = calibrationFromInstrument(tags);
	if (fromInstrument) { return fromInstrument; }
	const find = (pattern: RegExp): number | undefined => {
		for (const tag of tags) {
			if (!tag?.name || !pattern.test(String(tag.name))) { continue; }
			const value = tagTextNumber(String(tag.value ?? '').trim());
			if (value !== undefined) { return value; }
		}
		return undefined;
	};

	return calibrationFromTiffTags({
		t282: find(/^xresolution$/i),
		t283: find(/^yresolution$/i),
		t296: find(/^resolutionunit$/i),
		t270: tags.find(tag => tag?.tag === 270 || tag?.name === 'ImageDescription')?.value,
	});
}

/** Derive calibration from parsed OME-TIFF metadata. */
export function calibrationFromOme(ome: {
	physicalSizeX?: number;
	physicalSizeY?: number;
	physicalSizeZ?: number;
	physicalSizeXUnit?: string;
	physicalSizeYUnit?: string;
	physicalSizeZUnit?: string;
} | null | undefined): Calibration | null {
	if (!ome) { return null; }
	const x = ome.physicalSizeX;
	const y = ome.physicalSizeY;
	if (!x || !y || !Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0) { return null; }

	const xUnit = ome.physicalSizeXUnit || 'µm';
	const yUnit = ome.physicalSizeYUnit || xUnit;
	// Anisotropic pixels are supported, but only when both axes agree on the
	// unit; mixed units would make area meaningless.
	if (yUnit !== xUnit) { return null; }

	// A z step in another unit (nm sections of a µm plane) cannot share the
	// unit field; leaving it out beats reporting it in the wrong unit.
	const zUnit = ome.physicalSizeZUnit || xUnit;
	const z = ome.physicalSizeZ;
	return {
		pixelWidth: x,
		pixelHeight: y,
		pixelDepth: zUnit === xUnit && z !== undefined && Number.isFinite(z) && z > 0 ? z : undefined,
		unit: xUnit,
		origin: 'ome',
	};
}

/**
 * Derive calibration from DICOM spacing tags.
 *
 * Pixel Spacing (0028,0030) is `row spacing\column spacing`: the first value is
 * the distance between the centres of adjacent *rows*, i.e. the vertical pixel
 * size, and the second the horizontal one. Getting that pair the wrong way round
 * is invisible on the square pixels of most CT/MR and wrong on everything else,
 * so the mapping is spelled out here rather than assumed.
 *
 * All DICOM spacing tags are millimetres by definition, which is why this is the
 * one source where a fixed unit string is safe.
 */
export function calibrationFromDicom(metadata: {
	pixelSpacing?: unknown;
	imagerPixelSpacing?: unknown;
	nominalScannedPixelSpacing?: unknown;
	sliceThickness?: unknown;
	spacingBetweenSlices?: unknown;
} | null | undefined): Calibration | null {
	if (!metadata) { return null; }

	// DICOM decimal strings are backslash-separated; the panel and worker paths
	// both hand them over as raw text.
	const values = (raw: unknown): number[] => String(raw ?? '')
		.split('\\')
		.map(part => parseFloat(part.trim()))
		.filter(value => Number.isFinite(value) && value > 0);
	const single = (raw: unknown): number | undefined => values(raw)[0];

	// Patient-plane spacing first; the detector-plane fallback is only right for
	// projection images, and then only approximately.
	const patient = values(metadata.pixelSpacing);
	const detector = values(metadata.imagerPixelSpacing);
	// A scanned film knows only the spacing of the scanner.
	const scanned = values(metadata.nominalScannedPixelSpacing);
	const spacing = [patient, detector].find(found => found.length >= 2) ?? scanned;
	if (spacing.length < 2) { return null; }

	// Spacing Between Slices is the reconstructed centre-to-centre distance and
	// is what a depth measurement needs; Slice Thickness only matches it when the
	// slices neither overlap nor leave gaps.
	const depth = single(metadata.spacingBetweenSlices) ?? single(metadata.sliceThickness);

	return {
		pixelWidth: spacing[1],
		pixelHeight: spacing[0],
		pixelDepth: depth,
		unit: 'mm',
		origin: spacing === patient ? 'dicom' : spacing === detector ? 'dicom-detector' : 'dicom-scanned',
	};
}

/**
 * Derive calibration from the pixel size a microscopy file (CZI, ND2, LIF)
 * declares.
 *
 * The files store it in different units; the parsers have already converted to
 * micrometres, which is the unit microscopy works in and avoids reporting a
 * sub-nanometre float for every measurement. ScalingZ becomes the depth so a
 * z-stack measures through-plane distances correctly.
 */
export function calibrationFromMicroscopy(metadata: {
	scalingXUm?: unknown;
	scalingYUm?: unknown;
	scalingZUm?: unknown;
	/** What the rows of the picture are when not Y: 'Z' or 'T' of a line scan. */
	rowAxis?: unknown;
} | null | undefined, origin: 'czi' | 'nd2' | 'lif' | 'zarr'): Calibration | null {
	if (!metadata) { return null; }
	const positive = (raw: unknown): number | undefined => {
		const value = typeof raw === 'number' ? raw : Number(raw);
		return Number.isFinite(value) && value > 0 ? value : undefined;
	};
	const width = positive(metadata.scalingXUm);
	// Rows of an xt scan are moments, not distances.
	if (metadata.rowAxis && !positive(metadata.scalingYUm)) { return null; }
	// A file that declares only one lateral scaling is square by definition.
	const height = positive(metadata.scalingYUm) ?? width;
	if (!width || !height) { return null; }
	return {
		pixelWidth: width,
		pixelHeight: height,
		pixelDepth: positive(metadata.scalingZUm),
		unit: 'µm',
		origin,
	};
}

/**
 * The pixel size of a JPEG 2000 with a capture resolution box, which counts
 * pixels per metre, in the unit that suits it: scans in micrometres, plans in
 * millimetres, orthophotos in metres.
 */
export function calibrationFromJpeg2000(metadata: { pixelSizeMetres?: unknown } | null | undefined): Calibration | null {
	const size = metadata?.pixelSizeMetres;
	if (!Array.isArray(size) || size.length !== 2 || !size.every(value => Number.isFinite(value) && value > 0)) { return null; }
	const larger = Math.max(...size);
	const [unit, perMetre] = larger < 1e-3 ? ['µm', 1e6] as const : larger < 0.1 ? ['mm', 1e3] as const : ['m', 1] as const;
	return { pixelWidth: size[0] * perMetre, pixelHeight: size[1] * perMetre, unit, origin: 'tiff-metadata', format: 'JPEG 2000' };
}

/**
 * Pick the best available automatic calibration.
 *
 * OME wins over baseline tags: when a file carries both, the OME block is the
 * one the acquisition software wrote deliberately, while the resolution tags
 * are often a print-DPI default left over from an export step.
 */
export function autoCalibration(
	ome: Parameters<typeof calibrationFromOme>[0],
	ifd: Parameters<typeof calibrationFromTiffTags>[0],
): Calibration {
	return calibrationFromOme(ome) || calibrationFromTiffTags(ifd) || { ...UNCALIBRATED };
}

/**
 * Calibration from a drawn line of known physical length — the "set scale"
 * workflow, used when the file carries no metadata but the image contains a
 * scale bar.
 *
 * Pixels are assumed square here, because a single line cannot separate the two
 * axes. A user with anisotropic pixels has to enter them directly.
 */
export function calibrationFromKnownDistance(
	pixelDistance: number,
	knownLength: number,
	unit: string,
): Calibration | null {
	if (!(pixelDistance > 0) || !(knownLength > 0)) { return null; }
	const size = knownLength / pixelDistance;
	return {
		pixelWidth: size,
		pixelHeight: size,
		unit: unit || 'px',
		origin: 'manual',
	};
}

/** Use a volume's spatial units and voxel geometry only when the two displayed axes
 * are orthogonal; the measurement model cannot represent shear. */
export function calibrationFromVolume(metadata: any, format: string): Calibration | null {
	if (!metadata || !['m', 'mm', 'µm', 'nm'].includes(metadata.spatialUnit)) { return null; }
	const spacing = metadata.spacing;
	if (!Array.isArray(spacing) || spacing.length < 2) { return null; }
	// The voxel axes shown as x and y; a coronal or sagittal view names them.
	const [i, j]: number[] = metadata.displayAxes ?? [0, 1];
	const k = 3 - i - j;
	let x = Number(spacing[i]), y = Number(spacing[j]);
	let z = Number(spacing[k]);
	const a = metadata.voxelToWorld;
	if (Array.isArray(a) && a.length === 12) {
		const column = (axis: number): number[] => [Number(a[axis]), Number(a[4 + axis]), Number(a[8 + axis])];
		const [vx, vy] = [column(i), column(j)];
		x = Math.hypot(...vx); y = Math.hypot(...vy);
		z = Math.hypot(...column(k));
		const dot = vx[0] * vy[0] + vx[1] * vy[1] + vx[2] * vy[2];
		if (!Number.isFinite(dot) || Math.abs(dot) > 1e-5 * x * y) { return null; }
	}
	if (!(x > 0) || !(y > 0) || !Number.isFinite(x) || !Number.isFinite(y)) { return null; }
	return { pixelWidth: x, pixelHeight: y, pixelDepth: z > 0 && Number.isFinite(z) ? z : undefined,
		unit: metadata.spatialUnit, origin: 'volume', format };
}

/** Human-readable one-line description, for the panel and for exports. */
export function describeCalibration(calibration: Calibration): string {
	if (calibration.origin === 'none') { return 'Uncalibrated — measurements are in pixels.'; }
	const square = Math.abs(calibration.pixelWidth - calibration.pixelHeight) < 1e-9;
	const size = square
		? `${formatNumber(calibration.pixelWidth)} ${calibration.unit}/px`
		: `${formatNumber(calibration.pixelWidth)} × ${formatNumber(calibration.pixelHeight)} ${calibration.unit}/px`;
	const sourceLabel = calibration.origin === 'ome' ? 'from OME metadata'
		: calibration.origin === 'tiff-resolution' ? 'from TIFF resolution tags'
		: calibration.origin === 'tiff-metadata' ? `from ${calibration.format} metadata`
			: calibration.origin === 'dicom' ? 'from DICOM Pixel Spacing'
				: calibration.origin === 'dicom-detector' ? 'from DICOM Imager Pixel Spacing (detector plane)'
				: calibration.origin === 'dicom-scanned' ? 'from DICOM Nominal Scanned Pixel Spacing (film plane)'
					: calibration.origin === 'czi' || calibration.origin === 'nd2' || calibration.origin === 'lif' || calibration.origin === 'zarr'
						? `from ${calibration.origin.toUpperCase()} scaling metadata`
						: calibration.origin === 'volume' ? `from ${calibration.format ?? 'volume'} voxel geometry`
						: calibration.origin === 'imported' ? 'from the ROI file'
						: 'set manually';
	return `${size} (${sourceLabel})`;
}

/** Unit for an area measurement, e.g. "µm²". */
export function areaUnit(calibration: Calibration): string {
	if (calibration.origin === 'none') { return 'px²'; }
	return `${calibration.unit}²`;
}

export function formatNumber(value: number, digits = 4): string {
	if (!Number.isFinite(value)) { return Number.isNaN(value) ? 'NaN' : (value > 0 ? '∞' : '−∞'); }
	if (value === 0) { return '0'; }
	const magnitude = Math.abs(value);
	if (magnitude < 1e-4 || magnitude >= 1e7) { return value.toExponential(Math.max(1, digits - 1)); }
	// Show enough digits to distinguish neighbouring pixels at any scale, but
	// never so many that the table becomes unreadable.
	const decimals = Math.max(0, digits - Math.max(1, Math.floor(Math.log10(magnitude)) + 1));
	const text = value.toFixed(decimals);
	// Trailing zeros are only insignificant after a decimal point: "1000" must stay "1000".
	return (text.includes('.') ? text.replace(/\.?0+$/, '') : text) || '0';
}

/**
 * Pick a scale-bar length that is a round number in the calibrated unit and
 * covers roughly the requested fraction of the visible width.
 */
export function chooseScaleBarLength(
	visibleWidthPixels: number,
	calibration: Calibration,
	targetFraction = 0.2,
): { lengthPixels: number; label: string } | null {
	if (calibration.origin === 'none' || !(visibleWidthPixels > 0)) { return null; }
	const targetPhysical = visibleWidthPixels * calibration.pixelWidth * targetFraction;
	if (!(targetPhysical > 0)) { return null; }

	const exponent = Math.floor(Math.log10(targetPhysical));
	const base = Math.pow(10, exponent);
	// 1, 2, 5, 10 — the standard set, so the bar always reads as a round number.
	const candidates = [base, base * 2, base * 5, base * 10];
	let best = candidates[0];
	for (const candidate of candidates) {
		if (Math.abs(candidate - targetPhysical) < Math.abs(best - targetPhysical)) { best = candidate; }
	}

	return {
		lengthPixels: best / calibration.pixelWidth,
		label: `${formatNumber(best)} ${calibration.unit}`,
	};
}
