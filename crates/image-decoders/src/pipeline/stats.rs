macro_rules! le_bytes_fn {
    ($(#[$doc:meta])* $name:ident, $t:ty) => {
        $(#[$doc])*
        #[must_use]
        pub fn $name(data: &[$t]) -> Vec<u8> {
            const WIDTH: usize = std::mem::size_of::<$t>();
            let mut bytes = vec![0u8; data.len() * WIDTH];
            let (chunks, _) = bytes.as_chunks_mut::<WIDTH>();
            for (chunk, &value) in chunks.iter_mut().zip(data) {
                *chunk = value.to_le_bytes();
            }
            bytes
        }
    };
}

// Fixed-width chunk stores compile to wide copies; a per-byte `extend` or a
// `flat_map` over `to_le_bytes` is several times slower on large rasters.
le_bytes_fn!(
    /// Little-endian bytes of a `u16` raster.
    u16_to_le_bytes,
    u16
);
le_bytes_fn!(
    /// Little-endian bytes of a `u32` raster.
    u32_to_le_bytes,
    u32
);
le_bytes_fn!(
    /// Little-endian bytes of a `u64` raster.
    u64_to_le_bytes,
    u64
);
le_bytes_fn!(
    /// Little-endian bytes of an `i16` raster.
    i16_to_le_bytes,
    i16
);
le_bytes_fn!(
    /// Little-endian bytes of an `i32` raster.
    i32_to_le_bytes,
    i32
);
le_bytes_fn!(
    /// Little-endian bytes of an `i64` raster.
    i64_to_le_bytes,
    i64
);

pub fn compute_stats_u8(data: &[u8]) -> (u8, u8) {
    let mut min = u8::MAX;
    let mut max = u8::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_u16(data: &[u16]) -> (u16, u16) {
    let mut min = u16::MAX;
    let mut max = u16::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_u32(data: &[u32]) -> (u32, u32) {
    let mut min = u32::MAX;
    let mut max = u32::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_u64(data: &[u64]) -> (u64, u64) {
    let mut min = u64::MAX;
    let mut max = u64::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_i8(data: &[i8]) -> (i8, i8) {
    let mut min = i8::MAX;
    let mut max = i8::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_i16(data: &[i16]) -> (i16, i16) {
    let mut min = i16::MAX;
    let mut max = i16::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_i32(data: &[i32]) -> (i32, i32) {
    let mut min = i32::MAX;
    let mut max = i32::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

pub fn compute_stats_i64(data: &[i64]) -> (i64, i64) {
    let mut min = i64::MAX;
    let mut max = i64::MIN;
    for &v in data {
        min = min.min(v);
        max = max.max(v);
    }
    (min, max)
}

/// Finite min/max over every sample; `(inf, -inf)` when there is none.
#[must_use]
pub fn compute_stats_f32(data: &[f32]) -> (f64, f64) {
    let (min, max, _) = finite_range_mono_f32(data);
    (f64::from(min), f64::from(max))
}

/// Finite min/max over every sample; `(inf, -inf)` when there is none.
#[must_use]
pub fn compute_stats_f64(data: &[f64]) -> (f64, f64) {
    // Four lanes with selects instead of a branch per sample, as in
    // `finite_range_mono_f32`, so the loop vectorizes.
    const LANES: usize = 4;
    const EXPONENT: u64 = 0x7ff0_0000_0000_0000;
    let mut mins = [f64::INFINITY; LANES];
    let mut maxs = [f64::NEG_INFINITY; LANES];
    let (blocks, tail) = data.as_chunks::<LANES>();
    for block in blocks {
        for lane in 0..LANES {
            let value = block[lane];
            let is_finite = value.to_bits() & EXPONENT != EXPONENT;
            let low = if is_finite { value } else { f64::INFINITY };
            let high = if is_finite { value } else { f64::NEG_INFINITY };
            mins[lane] = if low < mins[lane] { low } else { mins[lane] };
            maxs[lane] = if high > maxs[lane] { high } else { maxs[lane] };
        }
    }
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    for lane in 0..LANES {
        min = min.min(mins[lane]);
        max = max.max(maxs[lane]);
    }
    for &value in tail {
        if value.is_finite() {
            min = min.min(value);
            max = max.max(value);
        }
    }
    (min, max)
}

// ---------------------------------------------------------------------------
// ImageStatsCalculator port (media/modules/normalization-helper.ts).
//
// These back the render-hot-path stats used by every format processor
// (min/max normalization) plus the on-demand "extended" stats (mean/std/
// valid & non-finite counts) shown in the Metadata panel. See
// The WASM adapter exposes these through `compute_image_stats_f32/u8/u16`;
// the plain-Rust logic lives here so it stays testable without a wasm runtime.
// ---------------------------------------------------------------------------

/// Full statistics accumulated over the scanned samples of an image. The WASM
/// adapter mirrors this as its small `ImageStats` result; native Rust callers
/// can use this struct directly.
pub struct RawImageStats {
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub std: f64,
    pub valid_count: f64,
    pub non_finite_count: f64,
    pub total_count: f64,
}

/// The subset needed while decoding an image for its first render. Extended
/// mean/std statistics are calculated on demand by the metadata UI; doing
/// those f64 accumulations here made every large RGB decode pay for work whose
/// result was immediately discarded.
pub struct ImageRange {
    pub min: f64,
    pub max: f64,
    pub valid_count: f64,
    pub non_finite_count: f64,
}

/// How many leading channels of a pixel participate in stats scanning.
/// Mirrors the `scanChannels` convention shared by `calculateFloatStats`,
/// `calculateIntegerStats`, and `calculateExtendedStats` in the TS source:
/// channels <= 2 (mono, or gray+alpha where alpha must NOT skew the range)
/// scan just the first sample; channels >= 3 (RGB[A]) scan the first three,
/// ignoring any alpha/extra samples beyond that.
#[inline]
fn scan_channels(channels: u32) -> u32 {
    if channels <= 2 {
        1
    } else {
        channels.min(3)
    }
}

/// Min/max only, over the same scanned channels as `compute_image_range_f32`,
/// without the valid/non-finite counts.
///
/// Kept separate because the counting version cannot vectorize: `f32::min` has
/// NaN-propagation semantics and `is_finite()` adds a per-sample branch, which
/// together measured ~90ms on a 26M-sample mono image -- slower than the
/// JavaScript scan it was meant to replace. This version uses plain `<`/`>`
/// comparisons, which are false for NaN (so NaN is skipped exactly as
/// `Number.isFinite` skips it) and which LLVM turns into SIMD min/max. The rare
/// infinity case is fixed up with a second, careful pass rather than paid for on
/// every sample.
pub fn compute_min_max_f32(data: &[f32], width: u32, height: u32, channels: u32) -> (f64, f64) {
    let pixels = (width as usize).saturating_mul(height as usize);
    let stride = channels as usize;
    let scanned = scan_channels(channels) as usize;
    let mut min = f32::INFINITY;
    let mut max = f32::NEG_INFINITY;

    if stride <= 1 {
        for &value in &data[..pixels.min(data.len())] {
            if value < min {
                min = value;
            }
            if value > max {
                max = value;
            }
        }
    } else {
        for pixel in data.chunks(stride).take(pixels) {
            for &value in pixel.iter().take(scanned) {
                if value < min {
                    min = value;
                }
                if value > max {
                    max = value;
                }
            }
        }
    }

    // Infinities are legal float samples but must not become the display range;
    // the comparison loop above cannot exclude them, so redo the scan carefully
    // in that (rare) case only.
    if min.is_infinite() || max.is_infinite() {
        let range = compute_image_range_f32(data, width, height, channels);
        return (range.min, range.max);
    }
    (min as f64, max as f64)
}

pub fn compute_image_range_f32(data: &[f32], width: u32, height: u32, channels: u32) -> ImageRange {
    let pixels = (width as usize).saturating_mul(height as usize);
    let stride = channels as usize;
    let scanned = scan_channels(channels) as usize;
    let mut min = f32::INFINITY;
    let mut max = f32::NEG_INFINITY;
    let mut valid_count = 0usize;
    let mut non_finite_count = 0usize;

    // Mono float arrays are common (depth NPY/PFM/TIFF) and large. Avoid the
    // generic chunks/take iterator and per-sample f32->f64 conversion in this
    // bandwidth-bound path; every representable source extreme remains exact
    // when converted to f64 once at the end.
    if stride == 1 || stride == scanned {
        // Every sample is scanned (mono, or RGB): one flat pass. Samples past
        // the end of a short buffer count as non-finite, as below.
        let expected = pixels.saturating_mul(stride.max(1));
        let present = expected.min(data.len());
        let (lo, hi, finite) = finite_range_mono_f32(&data[..present]);
        min = lo;
        max = hi;
        valid_count = finite;
        non_finite_count = present - finite + expected.saturating_sub(present);
    } else {
        for pixel in data.chunks(stride.max(1)).take(pixels) {
            for &value in pixel.iter().take(scanned) {
                if value.is_finite() {
                    min = min.min(value);
                    max = max.max(value);
                    valid_count += 1;
                } else {
                    non_finite_count += 1;
                }
            }
            non_finite_count += scanned.saturating_sub(pixel.len());
        }
        let present_pixels = if stride == 0 {
            0
        } else {
            data.len().div_ceil(stride).min(pixels)
        };
        non_finite_count += pixels
            .saturating_sub(present_pixels)
            .saturating_mul(scanned);
    }

    ImageRange {
        min: min as f64,
        max: max as f64,
        valid_count: valid_count as f64,
        non_finite_count: non_finite_count as f64,
    }
}

/// Finite min/max and finite count of `data`, branch-free so it vectorizes.
///
/// Eight independent lanes, each replacing a non-finite sample by the
/// identity of the reduction (`+inf` for min, `-inf` for max) through a select
/// rather than a branch, and counting finite samples with an integer test of
/// the exponent bits. The per-sample branch it replaces kept LLVM from
/// vectorizing and dominated the decode of large float arrays.
pub(crate) fn finite_range_mono_f32(data: &[f32]) -> (f32, f32, usize) {
    const LANES: usize = 8;
    const EXPONENT: u32 = 0x7f80_0000;
    let mut mins = [f32::INFINITY; LANES];
    let mut maxs = [f32::NEG_INFINITY; LANES];
    let mut finite = [0u32; LANES];
    let (blocks, tail) = data.as_chunks::<LANES>();
    for block in blocks {
        for lane in 0..LANES {
            let value = block[lane];
            let is_finite = value.to_bits() & EXPONENT != EXPONENT;
            finite[lane] += u32::from(is_finite);
            let low = if is_finite { value } else { f32::INFINITY };
            let high = if is_finite { value } else { f32::NEG_INFINITY };
            mins[lane] = if low < mins[lane] { low } else { mins[lane] };
            maxs[lane] = if high > maxs[lane] { high } else { maxs[lane] };
        }
    }
    let mut min = f32::INFINITY;
    let mut max = f32::NEG_INFINITY;
    let mut count: usize = finite.iter().map(|&lane| lane as usize).sum();
    for lane in 0..LANES {
        if mins[lane] < min {
            min = mins[lane];
        }
        if maxs[lane] > max {
            max = maxs[lane];
        }
    }
    for &value in tail {
        if value.is_finite() {
            count += 1;
            if value < min {
                min = value;
            }
            if value > max {
                max = value;
            }
        }
    }
    (min, max, count)
}

pub fn compute_image_range_uint<T>(data: &[T], width: u32, height: u32, channels: u32) -> ImageRange
where
    T: Copy + Into<u32>,
{
    let pixels = (width as usize).saturating_mul(height as usize);
    let stride = channels as usize;
    let scanned = scan_channels(channels) as usize;
    // Integer min/max, converted to f64 once at the end: the per-sample f64
    // conversion through a chunk iterator could not vectorize.
    let mut low = u32::MAX;
    let mut high = u32::MIN;
    let mut valid_count = 0usize;
    if stride <= 1 || stride == scanned {
        let present = &data[..pixels.saturating_mul(stride.max(1)).min(data.len())];
        for &value in present {
            let value: u32 = value.into();
            low = low.min(value);
            high = high.max(value);
        }
        valid_count = present.len();
    } else {
        for pixel in data.chunks(stride).take(pixels) {
            for &value in pixel.iter().take(scanned) {
                let value: u32 = value.into();
                low = low.min(value);
                high = high.max(value);
                valid_count += 1;
            }
        }
    }
    let (min, max) = if valid_count == 0 {
        (f64::INFINITY, f64::NEG_INFINITY)
    } else {
        (f64::from(low), f64::from(high))
    };

    ImageRange {
        min,
        max,
        valid_count: valid_count as f64,
        non_finite_count: 0.0,
    }
}

/// Shared f32 accumulation pass, ported from `calculateFloatStats` /
/// `calculateExtendedStats`. Non-finite samples (NaN, +Inf, -Inf) are
/// excluded from min/max/mean/std and counted separately — this is the
/// documented correctness invariant for this project (see CLAUDE.md's
/// `!Number.isFinite()` rule). Out-of-bounds reads (a `data` shorter than
/// `width * height * channels` implies) are treated the same as the TS
/// version's `undefined` reads: counted as non-finite, never touching
/// min/max/sum.
///
/// `extended` selects the "no valid samples" min/max fallback to match the
/// two different TS call sites: `calculateFloatStats` leaves the seeded
/// +/-Infinity in place (matches `compute_stats_f32` above), while
/// `calculateExtendedStats` reports NaN instead, consistent with its
/// NaN mean/std. Every other field (mean/std/counts) is computed the same
/// way regardless of `extended`; the two TS non-extended methods simply
/// never read them.
pub fn compute_image_stats_f32_impl(
    data: &[f32],
    width: u32,
    height: u32,
    channels: u32,
    extended: bool,
) -> RawImageStats {
    let len = (width as u64) * (height as u64);
    let scan_ch = scan_channels(channels);

    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut valid_count: f64 = 0.0;
    let mut non_finite_count: f64 = 0.0;

    for i in 0..len {
        let base = i * (channels as u64);
        for c in 0..scan_ch {
            let idx = (base + c as u64) as usize;
            let sample = data.get(idx).copied();
            match sample {
                Some(v) if v.is_finite() => {
                    let v64 = v as f64;
                    if v64 < min {
                        min = v64;
                    }
                    if v64 > max {
                        max = v64;
                    }
                    sum += v64;
                    sum_sq += v64 * v64;
                    valid_count += 1.0;
                }
                _ => {
                    non_finite_count += 1.0;
                }
            }
        }
    }

    let total_count = (len * (scan_ch as u64)) as f64;
    let mean = if valid_count > 0.0 {
        sum / valid_count
    } else {
        f64::NAN
    };
    let variance = if valid_count > 0.0 {
        (sum_sq / valid_count - mean * mean).max(0.0)
    } else {
        f64::NAN
    };
    let std = variance.sqrt();

    let (out_min, out_max) = if extended {
        if valid_count > 0.0 {
            (min, max)
        } else {
            (f64::NAN, f64::NAN)
        }
    } else {
        (min, max)
    };

    RawImageStats {
        min: out_min,
        max: out_max,
        mean,
        std,
        valid_count,
        non_finite_count,
        total_count,
    }
}

/// Shared unsigned-integer accumulation pass, ported from
/// `calculateIntegerStats`. Integers have no non-finite concept, so
/// `non_finite_count` is always 0 and `valid_count == total_count`.
///
/// `rgb_as_24bit` (only takes effect when `channels >= 3`, matching the TS
/// `rgbAs24Bit && channels >= 3` guard) packs the first three channels of
/// each pixel into one value as `(r << 16) | (g << 8) | b`, ignoring any
/// 4th (alpha) channel — the same packing `calculateIntegerStats` uses for
/// the depth-as-RGB24 render mode. Otherwise the plain `scan_channels`
/// convention applies, same as the float path.
pub fn compute_image_stats_uint_impl<T>(
    data: &[T],
    width: u32,
    height: u32,
    channels: u32,
    rgb_as_24bit: bool,
) -> RawImageStats
where
    T: Copy + Into<u32>,
{
    let len = (width as u64) * (height as u64);

    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut valid_count: f64 = 0.0;

    if rgb_as_24bit && channels >= 3 {
        for i in 0..len {
            let idx = (i * (channels as u64)) as usize;
            let (r, g, b) = match (data.get(idx), data.get(idx + 1), data.get(idx + 2)) {
                (Some(&r), Some(&g), Some(&b)) => (r, g, b),
                _ => continue,
            };
            let val24 = ((r.into()) << 16) | ((g.into()) << 8) | (b.into());
            let v64 = val24 as f64;
            if v64 < min {
                min = v64;
            }
            if v64 > max {
                max = v64;
            }
            sum += v64;
            sum_sq += v64 * v64;
            valid_count += 1.0;
        }

        return RawImageStats {
            min,
            max,
            mean: if valid_count > 0.0 {
                sum / valid_count
            } else {
                f64::NAN
            },
            std: if valid_count > 0.0 {
                (sum_sq / valid_count - (sum / valid_count) * (sum / valid_count))
                    .max(0.0)
                    .sqrt()
            } else {
                f64::NAN
            },
            valid_count,
            non_finite_count: 0.0,
            total_count: valid_count,
        };
    }

    let scan_ch = scan_channels(channels);
    for i in 0..len {
        let base = i * (channels as u64);
        for c in 0..scan_ch {
            let idx = (base + c as u64) as usize;
            let Some(&v) = data.get(idx) else { continue };
            let v64: u32 = v.into();
            let v64 = v64 as f64;
            if v64 < min {
                min = v64;
            }
            if v64 > max {
                max = v64;
            }
            sum += v64;
            sum_sq += v64 * v64;
            valid_count += 1.0;
        }
    }

    let mean = if valid_count > 0.0 {
        sum / valid_count
    } else {
        f64::NAN
    };
    let variance = if valid_count > 0.0 {
        (sum_sq / valid_count - mean * mean).max(0.0)
    } else {
        f64::NAN
    };

    RawImageStats {
        min,
        max,
        mean,
        std: variance.sqrt(),
        valid_count,
        non_finite_count: 0.0,
        total_count: valid_count,
    }
}

#[cfg(test)]
mod finite_range_tests {
    use super::{compute_stats_f32, compute_stats_f64};

    #[test]
    fn float_ranges_skip_non_finite_samples_in_blocks_and_tails() {
        // Lengths around the lane widths, with the extremes at every position.
        for len in 0..40usize {
            for extreme in 0..len {
                let mut f64s: Vec<f64> = (0..len).map(|i| i as f64).collect();
                f64s[extreme] = -1e300;
                let mut f32s: Vec<f32> = f64s.iter().map(|&v| v.max(-1e30) as f32).collect();
                for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
                    let other = (extreme + 1) % len;
                    let mut with_bad = f64s.clone();
                    with_bad[other] = bad;
                    let expected_min = with_bad
                        .iter()
                        .copied()
                        .filter(|v| v.is_finite())
                        .fold(f64::INFINITY, f64::min);
                    let expected_max = with_bad
                        .iter()
                        .copied()
                        .filter(|v| v.is_finite())
                        .fold(f64::NEG_INFINITY, f64::max);
                    assert_eq!(
                        compute_stats_f64(&with_bad),
                        (expected_min, expected_max),
                        "f64 {len} {extreme}"
                    );
                    let mut bad32 = f32s.clone();
                    bad32[other] = bad as f32;
                    let finite = bad32.iter().copied().filter(|v| v.is_finite());
                    let want = (
                        f64::from(finite.clone().fold(f32::INFINITY, f32::min)),
                        f64::from(finite.fold(f32::NEG_INFINITY, f32::max)),
                    );
                    assert_eq!(compute_stats_f32(&bad32), want, "f32 {len} {extreme}");
                }
                f32s[extreme] = 0.0;
            }
        }
        assert_eq!(compute_stats_f64(&[]), (f64::INFINITY, f64::NEG_INFINITY));
    }
}
