//! Accumulate one bounded span of a stack projection. The caller retains the
//! planes and accumulator outside WASM. Strict comparisons preserve the first
//! sign of zero, and infinities participate just as they do in a single plane.
use wasm_bindgen::prelude::*;

macro_rules! projection {
    ($ty:ty, $extrema:ident, $sum:ident) => {
        #[wasm_bindgen]
        pub fn $extrema(best: &mut [$ty], plane: &[$ty], maximum: bool) {
            // The unconditional assignments and bitwise OR let LLVM select
            // values in SIMD lanes, including when a lane has no value yet.
            if maximum {
                for (value, &sample) in best.iter_mut().zip(plane) {
                    *value = if (sample > *value) | value.is_nan() {
                        sample
                    } else {
                        *value
                    };
                }
            } else {
                for (value, &sample) in best.iter_mut().zip(plane) {
                    *value = if (sample < *value) | value.is_nan() {
                        sample
                    } else {
                        *value
                    };
                }
            }
        }

        /// Ignore NaNs for both the sum and the mean. An empty missing-count
        /// slice avoids an allocation for dense images. Return true when the
        /// caller needs to start counting gaps from this span.
        #[wasm_bindgen]
        pub fn $sum(values: &mut [f64], plane: &[$ty], missing: &mut [u32]) -> bool {
            if !missing.is_empty() {
                for ((value, missing), &v) in values.iter_mut().zip(missing).zip(plane) {
                    *missing += u32::from(v.is_nan());
                    *value += if v.is_nan() { 0.0 } else { f64::from(v) };
                }
                return false;
            }
            let mut gaps = 0u32;
            for (value, &v) in values.iter_mut().zip(plane) {
                gaps |= u32::from(v.is_nan());
                *value += if v.is_nan() { 0.0 } else { f64::from(v) };
            }
            gaps != 0
        }
    };
}

projection!(f32, projection_extrema_f32, projection_sum_f32);
projection!(f64, projection_extrema_f64, projection_sum_f64);

/// Finish a span of a double-precision projection. Return its count of
/// finite values, with the top bit set if the float32 display buffer
/// cannot preserve every finite value. The caller sends at most 65536.
#[wasm_bindgen]
pub fn projection_finish_f64(values: &mut [f64], missing: &[u32], planes: u32, mean: bool) -> u32 {
    if !missing.is_empty() {
        for (v, &gaps) in values.iter_mut().zip(missing) {
            let count = planes.saturating_sub(gaps);
            if count == 0 {
                *v = f64::NAN;
            } else if mean {
                *v /= f64::from(count);
            }
        }
    } else if mean {
        for v in values.iter_mut() {
            *v /= f64::from(planes);
        }
    }

    let mut valid = 0;
    let mut rounded = 0;
    for &v in values.iter() {
        let finite = v.is_finite();
        valid += u32::from(finite);
        rounded |= u32::from(finite & (f64::from(v as f32) != v));
    }
    valid | (rounded << 31)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extrema_skip_missing_and_preserve_ties() {
        let mut high = [f32::NAN, -0.0, 9.0, -2.0, 7.0];
        projection_extrema_f32(&mut high, &[4.0, 0.0, f32::NAN, f32::INFINITY, 3.0], true);
        assert_eq!(high, [4.0, -0.0, 9.0, f32::INFINITY, 7.0]);
        assert!(high[1].is_sign_negative());
        let mut low = [f64::NAN, 0.0, 16_777_218.0, 2.0, -1.0];
        projection_extrema_f64(
            &mut low,
            &[1.0, -0.0, 16_777_217.0, f64::NEG_INFINITY, f64::NAN],
            false,
        );
        assert_eq!(low, [1.0, 0.0, 16_777_217.0, f64::NEG_INFINITY, -1.0]);
        assert!(low[1].is_sign_positive());
    }

    #[test]
    fn add_tracks_missing_samples_only_when_needed() {
        let mut sum = [0.0; 3];
        assert!(!projection_sum_f32(
            &mut sum,
            &[1.0, 2.0, 16_777_216.0],
            &mut []
        ));
        assert!(projection_sum_f64(
            &mut sum,
            &[f64::NAN, 0.25, 1.0],
            &mut []
        ));
        assert_eq!(sum, [1.0, 2.25, 16_777_217.0]);
        let mut missing = [1, 0, 0];
        assert!(!projection_sum_f32(
            &mut sum,
            &[f32::NAN, 0.5, 2.0],
            &mut missing
        ));
        assert!(!projection_sum_f64(
            &mut sum,
            &[0.25, f64::NAN, 4.0],
            &mut missing
        ));
        assert_eq!(missing, [2, 1, 0]);
        assert_eq!(sum, [1.25, 2.75, 16_777_223.0]);
    }

    #[test]
    fn finish_counts_finite_doubles_before_display_rounding() {
        let mut values = [8.0, 7.0, 0.0, f64::INFINITY, f64::MAX];
        let flags = projection_finish_f64(&mut values, &[2, 0, 4, 0, 3], 4, true);
        assert_eq!(flags, (1 << 31) | 3);
        assert_eq!(values[..2], [4.0, 1.75]);
        assert!(values[2].is_nan());
        assert_eq!(values[3], f64::INFINITY);
        assert_eq!(values[4], f64::MAX);
        let mut dense = [4.0, -0.0, f64::NEG_INFINITY, f64::NAN];
        assert_eq!(projection_finish_f64(&mut dense, &[], 2, true), 2);
        assert_eq!(dense[0], 2.0);
        assert!(dense[1].is_sign_negative());
        let mut sum = [2.0, 16_777_217.0, 0.0];
        let flags = projection_finish_f64(&mut sum, &[0, 2, 3], 3, false);
        assert_eq!(flags, (1 << 31) | 2);
        assert_eq!(sum[1], 16_777_217.0);
        assert!(sum[2].is_nan());
    }
}
