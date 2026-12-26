//! The zscale display range of IRAF and DS9: the values a straight line
//! fitted to the sorted samples spans, steepened by the contrast. A few
//! saturated stars or hot pixels do not move it, unlike the plain maximum.

const SAMPLES: usize = 1000;
const CONTRAST: f64 = 0.25;
const MAX_REJECT: f64 = 0.5;
const MIN_PIXELS: usize = 5;
const REJECT_SIGMA: f64 = 2.5;
const MAX_ITERATIONS: usize = 5;

fn gcd(a: usize, b: usize) -> usize {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

/// About [`SAMPLES`] finite samples spread over the picture. The step has no
/// common factor with the width, so the samples do not share a few columns.
fn sample(data: &[f32], width: usize) -> Vec<f64> {
    let mut step = (data.len() / SAMPLES).max(1);
    while gcd(step, width.max(1)) != 1 {
        step += 1;
    }
    let spread: Vec<f64> = data
        .iter()
        .step_by(step)
        .filter(|v| v.is_finite())
        .map(|&v| f64::from(v))
        .collect();
    // A frame that is mostly blank: look at every sample instead.
    if step > 1 && spread.len() < SAMPLES / 4 {
        let finite: Vec<f64> = data
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| f64::from(v))
            .collect();
        let step = (finite.len() / SAMPLES).max(1);
        return finite.into_iter().step_by(step).collect();
    }
    spread
}

/// The zscale limits of `data`, or `None` when no sample is finite or all
/// sampled values are equal (the caller then keeps the full range).
pub(crate) fn zscale(data: &[f32], width: usize) -> Option<(f64, f64)> {
    let mut samples = sample(data, width);
    samples.sort_by(f64::total_cmp);
    let (low, high) = limits(&samples)?;
    (high > low).then_some((low, high))
}

/// The line fit over sorted samples, with the constants and the rejection
/// rule of astropy's `ZScaleInterval`.
#[allow(
    clippy::cast_precision_loss,
    reason = "at most a few thousand samples are counted"
)]
fn limits(samples: &[f64]) -> Option<(f64, f64)> {
    let count = samples.len();
    let (&first, &last) = (samples.first()?, samples.last()?);
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a share of a small positive count"
    )]
    let share = |part: f64| (count as f64 * part) as usize;
    let min_good = MIN_PIXELS.max(share(MAX_REJECT));
    let grow = share(0.01).max(1);
    let mut bad = vec![false; count];
    let mut good = count;
    let mut last_good = count + 1;
    let mut slope = 0.0;
    for _ in 0..MAX_ITERATIONS {
        if good >= last_good || good < min_good {
            break;
        }
        let kept = || {
            samples
                .iter()
                .enumerate()
                .filter(|&(i, _)| !bad[i])
                .map(|(i, &v)| (i as f64, v))
        };
        let n = good as f64;
        let mean_x = kept().map(|(x, _)| x).sum::<f64>() / n;
        let mean_y = kept().map(|(_, y)| y).sum::<f64>() / n;
        let var_x = kept().map(|(x, _)| (x - mean_x).powi(2)).sum::<f64>();
        let covariance = kept()
            .map(|(x, y)| (x - mean_x) * (y - mean_y))
            .sum::<f64>();
        slope = if var_x > 0.0 { covariance / var_x } else { 0.0 };
        let residual = |x: f64, y: f64| y - (mean_y + slope * (x - mean_x));
        // The residuals of a least-squares line average to zero.
        let sigma = (kept().map(|(x, y)| residual(x, y).powi(2)).sum::<f64>() / n).sqrt();
        let threshold = REJECT_SIGMA * sigma;
        let marked: Vec<bool> = samples
            .iter()
            .enumerate()
            .map(|(i, &v)| bad[i] || residual(i as f64, v).abs() > threshold)
            .collect();
        // Reject the neighbours of a rejected sample as well.
        let after = (grow - 1) / 2;
        for (i, flag) in bad.iter_mut().enumerate() {
            let end = (i + after + 1).min(count);
            let start = (i + after + 1).saturating_sub(grow).min(end);
            *flag = marked[start..end].contains(&true);
        }
        last_good = good;
        good = bad.iter().filter(|&&b| !b).count();
    }
    if good < min_good {
        return Some((first, last));
    }
    let slope = slope / CONTRAST;
    let centre = (count - 1) / 2;
    let median = f64::midpoint(samples[centre], samples[count / 2]);
    Some((
        first.max(median - (centre as f64 - 1.0) * slope),
        last.min(median + (count - centre) as f64 * slope),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reference limits from astropy 8 `ZScaleInterval().get_limits`.
    #[test]
    fn matches_astropy() {
        // Repeating sky levels plus 100 bright values: the bright end is rejected.
        let sky: Vec<f64> = (0..900).map(|i| 1000.0 + f64::from(i % 60)).collect();
        let stars = (0..100).map(|i| 5000.0 + 300.0 * f64::from(i));
        let mut samples: Vec<f64> = sky.into_iter().chain(stars).collect();
        samples.sort_by(f64::total_cmp);
        let (low, high) = limits(&samples).unwrap();
        assert!((low - ASTROPY.0).abs() < 1e-6, "{low}");
        assert!((high - ASTROPY.1).abs() < 1e-6, "{high}");
    }
    const ASTROPY: (f64, f64) = (1000.0, 1_166.590_607_565_569_4);

    #[test]
    fn blank_and_flat_frames_have_no_range() {
        assert!(zscale(&[f32::NAN; 64], 8).is_none());
        assert!(zscale(&[], 8).is_none());
        assert!(zscale(&[7.0; 5000], 50).is_none());
    }
}
