// Display policy shared by every host. No DOM or IDE dependencies.
export interface NormalizationSettings {
	min: number;
	max: number;
	autoNormalize: boolean;
	gammaMode: boolean;
}

export interface GammaSettings {
	in: number;
	out: number;
}

export interface BrightnessSettings {
	offset: number;
}

export interface DisplaySettings {
	normalization: NormalizationSettings;
	gamma: GammaSettings;
	brightness: BrightnessSettings;
	rgbAs24BitGrayscale: boolean;
	scale24BitFactor: number; // Divide 24-bit values by this for display (default 1000)
	normalizedFloatMode: boolean; // Convert uint images to normalized float (0-1 range)
}

// Image format types for per-format settings
export type ImageFormatType = 'png' | 'jpg' | 'ppm' | 'tiff-float' | 'tiff-float-gray' | 'tiff-int' | 'tiff-int-saved-range' | 'tiff-int-signed' | 'tiff-int-wide' | 'tiff-uint16' | 'exr-float' | 'exr-color' | 'pfm' | 'pfm-gray' | 'hdr' | 'npy-float' | 'npy-uint' | 'sgi' | 'tga' | 'webp' | 'avif' | 'heic' | 'camera-raw' | 'bmp' | 'ico' | 'jxl' | 'jxl-float' | 'jxr' | 'jxr-color' | 'jxr-hdr' | 'jp2' | 'jp2-color' | 'fits' | 'dicom' | 'dicom-color' | 'netcdf' | 'czi' | 'czi-color' | 'nd2' | 'nd2-color' | 'lif' | 'lif-color' | 'sdt' | 'zarr' | 'ora' | 'kra' | 'psd' | 'psd-float' | 'psb' | 'psb-float' | 'xcf' | 'affinity';

/** Authored images retain their display range; scientific arrays use their data range. */
const GAMMA_FORMATS: ReadonlySet<string> = new Set([
  'tiff-int', 'ppm', 'png', 'jpg', 'sgi', 'tga', 'webp', 'avif', 'heic', 'camera-raw', 'bmp', 'ico', 'jxl',
  'ora', 'kra', 'psd', 'psd-float', 'psb', 'psb-float', 'xcf', 'affinity', 'tiff-float', 'pfm', 'hdr', 'exr-color',
  'jxr-color', 'jxr-hdr', 'jp2-color', 'dicom-color', 'czi-color', 'nd2-color', 'lif-color',
]);

/** Formats that hold linear light, which the screen does not: 1.0 is white and gamma is applied. */
const LINEAR_FORMATS: ReadonlySet<string> = new Set(['exr-color', 'hdr', 'pfm', 'jxr-hdr', 'psd-float', 'psb-float']);

/** Scientific formats whose colour pictures of 8 bits per sample open as they were stored. */
const STORED_COLOR_FORMATS: ReadonlySet<string> = new Set(['jxr', 'jp2', 'dicom', 'czi', 'nd2', 'lif']);

/**
 * The settings key of a decoded picture. Pictures with 8 bits per colour show
 * the recorded colours, like a PNG, and an HDR colour picture is linear light;
 * gray and 16-bit samples of the same format are measurements. The colours of a
 * palette are meant for the screen, whatever their depth.
 */
export function pictureFormat(format: string, picture: { channels: number; bitsPerSample: number; sampleFormat: number; hdrWhite?: unknown; palette?: unknown }): string {
  if (picture.hdrWhite) { return `${format}-hdr`; }
  const recorded = picture.channels >= 3 && picture.sampleFormat === 1 && (picture.bitsPerSample <= 8 || !!picture.palette);
  return recorded && STORED_COLOR_FORMATS.has(format) ? `${format}-color` : format;
}

export function defaultDisplaySettings(format?: string): DisplaySettings {
  const gammaMode = format !== undefined && GAMMA_FORMATS.has(format);
  return {
    normalization: { min: 0, max: 1, autoNormalize: format !== undefined && !gammaMode, gammaMode },
    gamma: { in: format !== undefined && LINEAR_FORMATS.has(format) ? 1 : 2.2, out: 2.2 },
    brightness: { offset: 0 },
    rgbAs24BitGrayscale: false,
    scale24BitFactor: 1000,
    normalizedFloatMode: false,
  };
}

/** The mode a format opens in, for going back to it from a manual range. */
export function defaultDisplayMode(format?: string): 'auto' | 'gamma' {
  return format !== undefined && GAMMA_FORMATS.has(format) ? 'gamma' : 'auto';
}

/** Decide whether to scan samples before the decoder knows the array dtype. */
export function needsDisplayRange({ normalization }: DisplaySettings): boolean {
  return !normalization.gammaMode && normalization.autoNormalize !== false;
}

export function numpyRangeModes(get: (format: 'npy-float' | 'npy-uint') => DisplaySettings) {
  return { float: needsDisplayRange(get('npy-float')), uint: needsDisplayRange(get('npy-uint')) };
}

export function copyDisplaySettings(settings: DisplaySettings): DisplaySettings {
  return { ...settings, normalization: { ...settings.normalization }, gamma: { ...settings.gamma }, brightness: { ...settings.brightness } };
}

/** Changing modes preserves the manual range, including when disabling a mode. */
export function setDisplayMode(settings: DisplaySettings, mode: 'manual' | 'auto' | 'gamma'): void {
  settings.normalization.autoNormalize = mode === 'auto';
  settings.normalization.gammaMode = mode === 'gamma';
}
