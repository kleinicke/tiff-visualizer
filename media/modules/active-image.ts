import type { ViewSwitch } from './view-switches.js';
import type { DeferredRenderOptions } from './types';
import type { MeasurementSource } from './measure/types';
import type { HistogramOptions, HistogramSnapshot } from './histogram-types';
import type { LayerInput } from './layer-manager';

/** The decoded image exposed to consumers, independent of its file container. */
export interface ActiveImage {
  /** The colour filter pattern the file names for its raw samples, as displayed. */
  cfaPattern?: string;
  /** Label numbers that `raster` holds only as palette colours; what measurements read. */
  labels?: ActiveImage['raster'];
  raster: Pick<LayerInput, 'data' | 'width' | 'height' | 'channels' | 'isFloat' | 'typeMax' | 'sourceNumericType'> | null;
  stats?: { min: number; max: number } | null;
  typeMin?: number;
  nodataValue?: number;
  /** Unit of a single-channel image's values where the file states one ("HU"). */
  unit?: string;
  /** PET: the standardised uptake value (SUV) of a value is this times it. */
  uptakeFactor?: number;
  planar?: ArrayLike<number>[];
  page?: number;
  pageCount?: number;
  histogram?: HistogramSnapshot | null;
  sampleHistogram?: () => ImageData | null;
  readPixel: (x: number, y: number, width: number, height: number) => string;
  pixelDisplay: 'float' | 'byte' | 'tiff' | 'native';
  /**
   * A constant alpha the image reports but `raster` does not store (RGB EXR).
   * Rendering, statistics and the histogram use the stored RGB; measurements,
   * automation samples and layers see it as a fourth channel, built on demand.
   */
  impliedAlpha?: number;
  /** The colours of `raster` already contain its alpha (EXR). Layers get straight ones. */
  premultipliedAlpha?: boolean;
  /**
   * The channels the file stores when `raster` expands them: a browser-decoded
   * 8-bit PNG or JPEG is RGBA even when the file is grey (1), grey and alpha
   * (2) or RGB (3). Automation pixel samples and `inspect` report this layout.
   */
  storedChannels?: number;
  /**
   * How the renderer paints `raster` where that differs from its layout: one
   * selected band of several is one channel, `inverted` paints the lowest value
   * lightest (WhiteIsZero, MONOCHROME1), and `isFloat` is the domain the display
   * range is applied in. `gammaMax` is the white of gamma mode where a camera
   * fills only part of the sample type.
   */
  display?: { channels: number; inverted?: boolean; isFloat?: boolean; gammaMax?: number };
}

export function imageRaster(
  raw: { data: ArrayLike<number>; width: number; height: number; channels: number } | null | undefined,
  domain: Pick<LayerInput, 'isFloat' | 'typeMax' | 'sourceNumericType'>,
): ActiveImage['raster'] {
  if (!raw?.data) return null;
  const sourceNumericType = domain.sourceNumericType ?? (
    raw.data instanceof Uint16Array ? 'uint16' :
    raw.data instanceof Uint8Array || raw.data instanceof Uint8ClampedArray ? 'uint8' :
    raw.data instanceof Float64Array ? 'float64' : 'float32'
  );
  return { data: raw.data, width: raw.width, height: raw.height, channels: raw.channels, ...domain, sourceNumericType };
}

/** RGB samples with the image's implied alpha appended, as the source-sample consumers expect. */
function withImpliedAlpha(image: ActiveImage): ActiveImage['raster'] {
  const raster = image.raster;
  const alpha = image.impliedAlpha;
  if (!raster?.data || alpha === undefined || raster.channels !== 3) return raster;
  const pixels = raster.width * raster.height;
  const rgb = raster.data;
  // Integer ids do not all fit a 32-bit float.
  const data = rgb instanceof Uint32Array ? new Float64Array(pixels * 4) : new Float32Array(pixels * 4);
  for (let pixel = 0, from = 0, to = 0; pixel < pixels; pixel++, from += 3, to += 4) {
    data[to] = rgb[from]; data[to + 1] = rgb[from + 1]; data[to + 2] = rgb[from + 2]; data[to + 3] = alpha;
  }
  return { ...raster, data, channels: 4 };
}

const layerSamples = new WeakMap<object, Float32Array>();

/**
 * Compositors pick their arithmetic by the carrier. Integers that display as
 * float32 (`isFloat`) therefore join a layer stack widened, once per raster.
 */
function widenedForLayer(raster: NonNullable<ActiveImage['raster']>): Float32Array {
  const source = raster.data as Uint8Array | Uint16Array;
  let samples = layerSamples.get(source);
  if (!samples) { layerSamples.set(source, samples = Float32Array.from(source)); }
  return samples;
}

const straightSamples = new WeakMap<object, Float32Array>();

/**
 * The straight colours a layer stack composes, for samples that contain their
 * alpha. Light without coverage gets as much alpha as it is bright. The samples
 * themselves come back when every pixel is opaque.
 */
function straightForLayer(samples: Float32Array, channels: number): Float32Array {
  const known = straightSamples.get(samples);
  if (known) { return known; }
  let straight = samples;
  const last = channels - 1;
  for (let i = 0; i < samples.length; i += channels) {
    const alpha = samples[i + last];
    if (alpha >= 1 || !Number.isFinite(alpha)) { continue; }
    if (alpha === 0 && !Number.isFinite(samples[i])) {
      // Around a part of a frame.
      if (straight === samples) { straight = samples.slice(); }
      straight.fill(0, i, i + channels);
      continue;
    }
    let brightest = 0;
    for (let c = 0; c < last; c++) { brightest = Math.max(brightest, samples[i + c]); }
    const cover = Math.max(alpha, Math.min(1, brightest));
    if (!(cover > 0)) { continue; }
    if (straight === samples) { straight = samples.slice(); }
    for (let c = 0; c < last; c++) { straight[i + c] = samples[i + c] / cover; }
    straight[i + last] = cover;
  }
  straightSamples.set(samples, straight);
  return straight;
}

export function imageLayer(image: ActiveImage | null | undefined, name: string, uri: string): LayerInput | null {
  const raster = image ? withImpliedAlpha(image) : null;
  if (!raster) return null;
  const { data } = raster;
  const widen = raster.isFloat && (data instanceof Uint8Array || data instanceof Uint16Array);
  const straighten = image!.premultipliedAlpha && data instanceof Float32Array;
  return { ...raster, ...(widen ? { data: widenedForLayer(raster) } : straighten ? { data: straightForLayer(data, raster.channels) } : {}), name, uri };
}

/** Holds immutable decoded buffers and a processor-owned restore operation. */
export interface DecodedSnapshot {
  width: number;
  height: number;
  /**
   * CPU bytes the snapshot keeps alive (`retainedBytes` of what `restore`
   * reinstalls). It holds no GPU resources: a restore renders and uploads again.
   */
  bytes: number;
  /** False when decoding again would now show something else, so the snapshot must not stand in. */
  stillCurrent?(): boolean;
  restore(): void;
}

/** Adapt source samples without allocating a second pixel buffer (except to add an implied alpha). */
export function imageMeasurement(image: ActiveImage | null | undefined, fileName?: string): MeasurementSource | null {
  const raster = image?.labels ?? (image ? withImpliedAlpha(image) : null);
  if (!image || !raster?.width || !raster.height) return null;
  return { ...raster, data: raster.data, typeMin: image.typeMin, nodataValue: image.nodataValue, uptakeFactor: image.uptakeFactor,
    storedChannels: raster.channels === 4 ? image.storedChannels : undefined, fileName, page: image.page, pageCount: image.pageCount };
}

export function imageHistogram(image: ActiveImage | null | undefined): HistogramOptions {
  const raster = image?.raster;
  if (!raster) return {};
  return { rawData: image.planar ? undefined : raster.data, planarData: image.planar,
    channels: raster.channels, isFloat: raster.sourceNumericType?.startsWith('float') ?? raster.isFloat,
    nodataValue: image.nodataValue, typeMax: raster.typeMax, gammaMax: image.display?.gammaMax,
    typeMin: image.typeMin, stats: image.stats };
}

/** Processor-owned rendering; the coordinator only installs its output. */
export interface ActiveImageProcessor {
  activeImage?: ActiveImage;
  captureDecoded?: () => DecodedSnapshot | null;
  config?: unknown;
  _lastRenderUsedWebGL?: boolean;
  /** Picks one of the ranges the file suggests for Auto mode (auto-ranges.ts). */
  setAutoRange?: (label: string) => void;
  renderWithSettings(options: DeferredRenderOptions): ImageData | null | Promise<ImageData | null>;
  /** The switches of view-switches.ts that this picture offers. */
  viewSwitches?: ViewSwitch[];
  /** Height of a pixel relative to its width on screen, where it is not 1. */
  pixelAspect?: number;
  /** Whether it shows its rows in reverse of the stored order. */
  rowsReversed?: boolean;
}

/**
 * Bytes of the distinct buffers reachable from `values`: typed arrays and
 * array buffers, directly or inside arrays and plain fields a few levels down
 * (rasters, planes, a TIFF's source and strip buffers). A view counts its whole
 * underlying buffer, which is what it keeps alive; buffers shared by several
 * views count once.
 */
export function retainedBytes(...values: unknown[]): number {
  const buffers = new Set<ArrayBufferLike>();
  const seen = new Set<object>();
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) { buffers.add(value.buffer); return; }
    if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)) {
      buffers.add(value);
      return;
    }
    if (depth >= 3) return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child, depth + 1);
      return;
    }
    // Stored fields only: a getter may build data on demand (HDR expands RGBE
    // to floats lazily), and only what is already built is retained.
    for (const field of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if ('value' in field) visit(field.value, depth + 1);
    }
  };
  for (const value of values) visit(value, 0);
  let total = 0;
  for (const buffer of buffers) total += buffer.byteLength;
  return total;
}
