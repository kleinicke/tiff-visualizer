/**
 * Display defaults that are still being decided, each behind its switch in
 * `experiments.ts`. Two kinds:
 *
 * - `settingsFormat` gives some images a per-format settings key of their own,
 *   so they open with other defaults (`display-settings.ts`) while the rest of
 *   the format keeps its settings.
 * - `autoRanges` lists the display ranges a file suggests for Auto mode in
 *   place of its minimum and maximum. They belong to the image, not to the
 *   session settings, so they never carry over to the next file.
 *
 * With every switch off, the first answers `formatType` unchanged and the
 * second an empty list. No DOM or IDE dependencies.
 */
import type { ImageFormatType } from './display-settings';
import type { Experiments } from './experiments';

interface ImageDescription {
  formatType?: string;
  samplesPerPixel?: number;
  bitsPerSample?: number;
  sampleFormat?: number;
  displayedChannels?: unknown;
  [key: string]: unknown;
}

/** EXR layers that store data in channels named R, G and B. */
const DATA_LAYER = /(?:^|[._ -])(?:normals?|n|position|pos|p|uv|st|motion|velocity|vector|depth|z|id|crypto\w*)$/i;

/** Whether an EXR's shown channels are a picture: R, G and B of a layer that is not data. */
function isColorExr(info: ImageDescription): boolean {
  if ((info.samplesPerPixel ?? 0) < 3 || !Array.isArray(info.displayedChannels)) return false;
  const channels = info.displayedChannels.map(String);
  const split = channels.map(name => ({ layer: name.replace(/\.?[^.]*$/, ''), leaf: name.split('.').pop()!.toUpperCase() }));
  const has = (...leaves: string[]) => leaves.every(leaf => split.some(channel => channel.leaf === leaf));
  // Luminance with chroma differences (Y, RY, BY) is shown converted to RGB.
  return (has('R', 'G', 'B') || has('Y', 'RY', 'BY')) && !DATA_LAYER.test(split[0].layer);
}

/** The per-format settings key for an image the viewer described. */
export function settingsFormat(info: ImageDescription, experiments: Experiments): ImageFormatType {
  const format = info.formatType as ImageFormatType;
  const gray = info.samplesPerPixel === 1;
  if (experiments.exrGamma && format === 'exr-float' && isColorExr(info)) return 'exr-color';
  if (experiments.autoRange16BitGray && gray && (info.bitsPerSample ?? 8) > 8) {
    if (format === 'png') return 'png-gray16';
    if (format === 'ppm') return 'pgm-gray16';
  }
  if (experiments.autoRangeFloatGray && gray) {
    if (format === 'pfm') return 'pfm-gray';
    if (format === 'tiff-float') return 'tiff-float-gray';
  }
  return format;
}

/** Whether a PNG's first bytes (signature and IHDR) say one 16-bit grey channel. */
export function isGray16Png(head: Uint8Array | undefined): boolean {
  return !!head && head.length >= 26 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
    && head[24] === 16 && head[25] === 0;
}

export interface AutoRange {
  label: string;
  /** Absent for the image's own minimum and maximum. */
  range?: { min: number; max: number };
}

export const FULL_RANGE: AutoRange = { label: 'Full range' };

export const HELD_RANGE = 'Held range';

/** `ranges` of a plane that is shown with the range of the plane before it. */
export function withHeldRange(held: { min: number; max: number }, ranges: AutoRange[]): AutoRange[] {
  return [{ label: HELD_RANGE, range: { min: held.min, max: held.max } }, ...(ranges.length ? ranges : [{ label: 'Fit this plane' }])];
}

/** The ranges a host offers for the image it shows with the range `shown`. */
export function offeredRanges(metadata: Record<string, unknown> | null | undefined, experiments: Experiments,
  shown?: { min?: number; max?: number; label?: string } | null): AutoRange[] {
  const ranges = autoRanges(metadata, experiments);
  return shown?.label === HELD_RANGE && shown.min !== undefined && shown.max !== undefined
    ? withHeldRange({ min: shown.min, max: shown.max }, ranges) : ranges;
}

/**
 * The ranges Auto mode can use for this image, the default first; empty when
 * only the minimum and maximum apply. `metadata` is what the decoder reports.
 */
export function autoRanges(metadata: Record<string, unknown> | null | undefined, experiments: Experiments): AutoRange[] {
  const ranges: AutoRange[] = [];
  const add = (label: string, min: unknown, max: unknown) => {
    if (typeof min === 'number' && typeof max === 'number' && max > min) ranges.push({ label, range: { min, max } });
  };
  if (experiments.fitsZscale && metadata?.format === 'FITS' && Array.isArray(metadata.zscale)) {
    add('zscale', metadata.zscale[0], metadata.zscale[1]);
  }
  if (experiments.dicomFileWindow && metadata?.format === 'DICOM' && Array.isArray(metadata.windows)) {
    for (const window of metadata.windows as Record<string, unknown>[]) {
      const label = `${window?.name || 'Window'} ${window?.center}/${window?.width}`;
      if (!ranges.some(range => range.label === label)) add(label, window?.min, window?.max);
    }
  }
  return ranges.length ? [...ranges, FULL_RANGE] : [];
}
