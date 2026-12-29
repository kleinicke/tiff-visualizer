// Shared type shapes used across multiple webview modules. Only add shapes
// here that are genuinely duplicated between files; format/module-local
// shapes should stay in their own file.

/**
 * Options accepted by ImageRenderer.render() (normalization-helper.ts) and
 * threaded through by every format processor's render*WithSettings() path.
 */
export interface RenderOptions {
  nanColor?: { r: number; g: number; b: number };
  flipY?: boolean;
  typeMin?: number;
  typeMax?: number;
  /** The sample gamma mode paints white, where that is not `typeMax`. */
  gammaMax?: number;
  rgbAs24BitGrayscale?: boolean;
  /** A TIFF region can carry original 9–16 bit unsigned values in Float32Array. */
  uint16Samples?: boolean;
  planarData?: any;
  collectHistogram?: boolean;
  renderHistogramResult?: any;
  channels?: number;
  /**
   * Whether a sample beyond the colour samples is alpha (default true).
   *
   * Only the file knows. TIFF says so in ExtraSamples (tag 338): 1 or 2 mean
   * alpha, 0 means "unspecified" — which is what GDAL writes for an ordinary
   * multi-band raster. Assuming alpha there renders a 2-band Int16 COG almost
   * entirely transparent, because its second band is data, not coverage.
   */
  extraSamplesAreAlpha?: boolean;
  /** Float samples whose colours already contain their alpha (EXR); see `withoutMultipliedAlpha`. */
  premultipliedAlpha?: boolean;
  /**
   * The file's "this pixel holds no measurement" sentinel — GDAL_NODATA (TIFF
   * tag 42113). Rendered like NaN, since that is what it means; already
   * excluded from auto-normalize statistics.
   */
  nodataValue?: number;
}

/** A large CPU render can write into the final canvas in bounded bands.
 * The view decides when it is safe to draw, after checking the load generation. */
export interface CanvasBands {
  width: number;
  height: number;
  draw(context: CanvasRenderingContext2D): void;
}

/**
 * Options passed into a processor's deferred-render / render*WithSettings()
 * entry points. These originate from the webview's updateSettings message
 * handling and are forwarded into the format-specific render pipeline
 * (which further narrows/extends them into a RenderOptions for
 * ImageRenderer.render()).
 */
export interface DeferredRenderOptions {
  targetCanvas?: HTMLCanvasElement;
  deferBands?: (bands: CanvasBands) => void;
  collectHistogram?: boolean;
  placeholderImageData?: ImageData;
  renderHistogramResult?: any;
  topDown?: boolean;
  typeMin?: number;
  typeMax?: number;
  gammaMax?: number;
  /** Whether the sample after the colours is opacity; see RenderOptions. */
  extraSamplesAreAlpha?: boolean;
}

/** Basic min/max statistics for image data. */
export interface Stats {
  min: number;
  max: number;
}

/**
 * Result shape shared by every decoder that produces a numeric raster with a
 * numeric domain and free-form metadata: FITS, NetCDF, DICOM, CZI, ND2, LIF,
 * SDT, and (via the same Rust `DecodedArray` struct) PFM, NetPBM and NPY.
 *
 * This used to live in `scientific-format-parsers.ts` alongside the TypeScript
 * parsers. Those parsers are all gone — decoding happens in Rust — so the
 * interface outlived its file and moved here.
 */
export interface ScientificDecodedImage {
	width: number;
	height: number;
	channels: number;
	/** f32, or the source's own unsigned 8/16-bit type where it holds every value. */
	data: Float32Array | Uint8Array | Uint16Array;
	/**
	 * `data` at full precision, for readouts, when the float32 carrier rounds
	 * some sample (float64, 64-bit and large 32-bit integers, scaled values).
	 */
	exactData?: Float64Array;
	/** False when the decode worker did not keep the file for another plane. */
	sourceRetained?: boolean;
	metadata: Record<string, any>;
	numericDomain: {
		bitsPerSample: number;
		sampleFormat: 1 | 2 | 3;
		typeMin: number;
		typeMax: number;
		sourceNumericType: 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float32' | 'float64';
	};
	/**
	 * Sample statistics computed once inside the Rust decoder (see
	 * `DecodedArray::finalize_stats` in `crates/image-decoders/src/lib.rs`), ported
	 * from `ImageStatsCalculator.calculateFloatStats` / `.calculateIntegerStats`.
	 * Always present for the seven Rust-decoded formats — consume this instead
	 * of rescanning with `ImageStatsCalculator` on the load path.
	 */
	stats: Stats;
	/** ICC profile to show the samples with, when they are not sRGB (JPEG XL). */
	displayProfile?: Uint8Array;
	nonFiniteCount: number;
	validCount: number;
	decodeTimings?: { name: string, durationMs: number }[];
}
