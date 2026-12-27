//! The blend modes of layered documents that `blend.rs` and `exact.rs` share:
//! `blendUnitValue` and `blendDocumentColor` from
//! `media/modules/layer-compositor.ts`, term for term. `DOCUMENT_MODE_NUMBERS`
//! there numbers the modes.

use super::exact::{js_clamp_unit, js_max, js_min};

/// Whether a mode chooses or mixes whole colors, not channels.
pub(crate) fn is_whole_color(mode: u32) -> bool {
    matches!(mode, 19 | 22 | 31..=34 | 39..=49)
}

/// One channel on the unit range. Photoshop's rounding decides the edge cases.
pub(crate) fn blend_document_unit(b: f64, s: f64, mode: u32) -> f64 {
    match mode {
        // Color Burn
        17 if b >= 1.0 => 1.0,
        17 if s <= 0.0 => 0.0,
        17 => 1.0 - js_min(1.0, (1.0 - b) / s),
        // Linear Burn
        18 => js_max(0.0, b + s - 1.0),
        // Color Dodge
        20 if b <= 0.0 => 0.0,
        20 if s >= 1.0 => 1.0,
        20 => js_min(1.0, b / (1.0 - s)),
        // Linear Dodge
        21 => js_min(1.0, b + s),
        // Soft Light
        23 if s <= 0.5 => b - (1.0 - 2.0 * s) * b * (1.0 - b),
        23 => {
            let lifted = if b <= 0.25 {
                ((16.0 * b - 12.0) * b + 4.0) * b
            } else {
                b.sqrt()
            };
            b + (2.0 * s - 1.0) * (lifted - b)
        }
        // Hard Light
        24 if s <= 0.5 => 2.0 * b * s,
        24 => 1.0 - 2.0 * (1.0 - b) * (1.0 - s),
        // Vivid Light: unlike Color Burn and Color Dodge, black and white of
        // the layer win.
        25 if s <= 0.0 => 0.0,
        25 if s >= 1.0 => 1.0,
        25 if s <= 0.5 => 1.0 - js_min(1.0, (1.0 - b) / (2.0 * s)),
        25 => js_min(1.0, b / (2.0 * (1.0 - s))),
        // Linear Light
        26 => js_max(0.0, js_min(1.0, b + 2.0 * s - 1.0)),
        // Pin Light
        27 if s <= 0.5 => js_min(b, 2.0 * s),
        27 => js_max(b, 2.0 * s - 1.0),
        // Hard Mix: a sum of exactly one is white only over the lighter half.
        28 => f64::from(b + s > 1.0 + 1e-5 || b + s >= 1.0 - 1e-5 && b > 0.5),
        // Photoshop's Subtract
        29 => js_max(0.0, b - s),
        // Photoshop's Divide
        30 if s <= 0.0 => f64::from(b > 0.0),
        30 => js_min(1.0, b / s),
        // GIMP's Soft Light, Grain Extract and Grain Merge
        36 => (1.0 - b) * (b * s) + b * (1.0 - (1.0 - b) * (1.0 - s)),
        37 => js_clamp_unit(b - s + 128.0 / 255.0),
        38 => js_clamp_unit(b + s - 128.0 / 255.0),
        _ => s,
    }
}

/// GIMP's division: nothing stays nothing, and no result is infinite.
fn safe_divide(a: f64, b: f64) -> f64 {
    if a.abs() <= 1e-6 {
        0.0
    } else {
        js_max(-1e6, js_min(1e6, a / b))
    }
}

/// `blendUnclampedUnit`: GIMP 2.10's formulas where they may leave the range;
/// `None` for the modes that have no other formula there.
pub(crate) fn blend_unclamped_unit(b: f64, s: f64, mode: u32) -> Option<f64> {
    Some(match mode {
        17 => 1.0 - safe_divide(1.0 - b, s),
        18 => b + s - 1.0,
        20 => safe_divide(b, 1.0 - s),
        21 => b + s,
        25 if s <= 0.5 => js_max(0.0, 1.0 - safe_divide(1.0 - b, 2.0 * s)),
        25 => js_min(1.0, safe_divide(b, 2.0 * (1.0 - s))),
        26 => b + 2.0 * s - 1.0,
        28 => f64::from(b + s >= 1.0),
        29 => b - s,
        30 => safe_divide(b, s),
        37 => b - s + 0.5,
        38 => b + s - 0.5,
        _ => return None,
    })
}

fn luminosity(color: [f64; 3]) -> f64 {
    0.3 * color[0] + 0.59 * color[1] + 0.11 * color[2]
}

fn lowest(color: [f64; 3]) -> f64 {
    js_min(js_min(color[0], color[1]), color[2])
}

fn highest(color: [f64; 3]) -> f64 {
    js_max(js_max(color[0], color[1]), color[2])
}

fn saturation(color: [f64; 3]) -> f64 {
    highest(color) - lowest(color)
}

/// A color with its spread of channels set, darkest channel at zero.
fn with_saturation(color: [f64; 3], saturation: f64) -> [f64; 3] {
    let (low, high) = (lowest(color), highest(color));
    let scale = if high > low {
        saturation / (high - low)
    } else {
        0.0
    };
    color.map(|value| (value - low) * scale)
}

/// A color moved to a luminosity, desaturated as far as it leaves the range.
fn with_luminosity(color: [f64; 3], target: f64) -> [f64; 3] {
    let shift = target - luminosity(color);
    let shifted = color.map(|value| value + shift);
    let (low, high) = (lowest(shifted), highest(shifted));
    let from_low = if low < 0.0 {
        target / (target - low)
    } else {
        1.0
    };
    let from_high = if high > 1.0 {
        (1.0 - target) / (high - target)
    } else {
        1.0
    };
    let scale = js_min(js_min(1.0, from_low), from_high);
    shifted.map(|value| js_clamp_unit(target + (value - target) * scale))
}

fn gimp_luminance(color: [f64; 3]) -> f64 {
    0.222_488_4 * color[0] + 0.716_903_69 * color[1] + 0.060_607_91 * color[2]
}

/// `blendGimpColor`: the modes that change one property of a color, on the unit
/// range. The `LCh` modes and Luminance take linear light.
fn blend_gimp_color(b: [f64; 3], s: [f64; 3], mode: u32, unclamped: bool) -> [f64; 3] {
    let scaled = |color: [f64; 3], scale: f64, offset: f64| color.map(|v| v * scale + offset);
    let (b_high, b_low, s_high, s_low) = (highest(b), lowest(b), highest(s), lowest(s));
    match mode {
        // HSV Hue
        39 if s_high - s_low <= 1e-6 => return b,
        39 => {
            let scale = (b_high - b_low) / (s_high - s_low);
            return scaled(s, scale, b_high - s_high * scale);
        }
        // HSV Saturation
        40 => {
            let saturation = if s_high > 0.0 {
                (s_high - s_low) / s_high
            } else {
                0.0
            };
            // GIMP 2.8 takes gray for red.
            if b_high - b_low <= 1e-6 {
                let other = b_high * (1.0 - saturation);
                return if unclamped {
                    [b_high; 3]
                } else {
                    [b_high, other, other]
                };
            }
            let scale = saturation * b_high / (b_high - b_low);
            return scaled(b, scale, (1.0 - scale) * b_high);
        }
        // HSL Color
        41 => {
            let (b_light, s_light) = ((b_high + b_low) / 2.0, (s_high + s_low) / 2.0);
            if s_light <= 1e-6 || 1.0 - s_light <= 1e-6 {
                return [b_light; 3];
            }
            let scale = js_min(b_light, 1.0 - b_light) / js_min(s_light, 1.0 - s_light);
            return scaled(s, scale, b_light - s_light * scale);
        }
        // HSV Value
        42 if b_high > 1e-6 => return scaled(b, s_high / b_high, 0.0),
        42 => return [s_high; 3],
        // Luma Darken Only, Luma Lighten Only
        43 if gimp_luminance(b) <= gimp_luminance(s) => return b,
        44 if gimp_luminance(b) >= gimp_luminance(s) => return b,
        43 | 44 => return s,
        // Luminance
        45 => return scaled(b, safe_divide(gimp_luminance(s), gimp_luminance(b)), 0.0),
        _ => {}
    }
    let ([bl, ba, bb], [sl, sa, sb]) = (linear_to_lab(b), linear_to_lab(s));
    let chroma = |a: f64, b: f64| (a * a + b * b).sqrt();
    let (b_chroma, s_chroma) = (chroma(ba, bb), chroma(sa, sb));
    match mode {
        // LCh Hue
        46 if s_chroma > 1e-3 => {
            lab_to_linear([bl, b_chroma * sa / s_chroma, b_chroma * sb / s_chroma])
        }
        // LCh Chroma
        47 if b_chroma > 1e-3 => {
            lab_to_linear([bl, s_chroma * ba / b_chroma, s_chroma * bb / b_chroma])
        }
        46 | 47 => b,
        // LCh Color
        48 => lab_to_linear([bl, sa, sb]),
        // LCh Lightness
        _ => lab_to_linear([sl, ba, bb]),
    }
}

/// `rootOf`: the third or fifth root by Newton's method, from above.
pub(crate) fn root_of(x: f64, degree: u32) -> f64 {
    let n = f64::from(degree);
    let mut y = js_max(1.0, x.sqrt());
    loop {
        let square = y * y;
        let power = if degree == 3 { square } else { square * square };
        let next = ((n - 1.0) * y + x / power) / n;
        if next < y {
            y = next;
        } else {
            return y;
        }
    }
}

/// Linear sRGB to CIE Lab with its D50 white, and back.
fn linear_to_lab([r, g, b]: [f64; 3]) -> [f64; 3] {
    let curve = |v: f64| {
        if v > 216.0 / 24389.0 {
            root_of(v, 3)
        } else {
            (24389.0 / 27.0 * v + 16.0) / 116.0
        }
    };
    let x =
        curve(0.436_074_7 / 0.96422 * r + 0.385_064_9 / 0.96422 * g + 0.143_080_4 / 0.96422 * b);
    let y = curve(0.222_504_5 * r + 0.716_878_6 * g + 0.060_616_9 * b);
    let z =
        curve(0.013_932_2 / 0.82521 * r + 0.097_104_5 / 0.82521 * g + 0.714_173_3 / 0.82521 * b);
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}

fn lab_to_linear([l, a, b]: [f64; 3]) -> [f64; 3] {
    let inverse = |v: f64| {
        if v > 6.0 / 29.0 {
            v * v * v
        } else {
            (116.0 * v - 16.0) * 27.0 / 24389.0
        }
    };
    let fy = (l + 16.0) / 116.0;
    let x = 0.96422 * inverse(fy + a / 500.0);
    let y = inverse(fy);
    let z = 0.82521 * inverse(fy - b / 200.0);
    [
        3.133_856_1 * x - 1.616_866_7 * y - 0.490_614_6 * z,
        -0.978_768_4 * x + 1.916_141_5 * y + 0.033_454 * z,
        0.071_945_3 * x - 0.228_991_4 * y + 1.405_242_7 * z,
    ]
}

/// The whole-color modes, on values from 0 to `max`.
pub(crate) fn blend_document_color(
    below: [f64; 3],
    source: [f64; 3],
    mode: u32,
    max: f64,
    unclamped: bool,
) -> [f64; 3] {
    match mode {
        // Darker Color
        19 if luminosity(source) < luminosity(below) => return source,
        // Lighter Color
        22 if luminosity(source) > luminosity(below) => return source,
        19 | 22 => return below,
        _ => {}
    }
    let (b, s) = (below.map(|v| v / max), source.map(|v| v / max));
    let result = match mode {
        39..=49 => blend_gimp_color(b, s, mode, unclamped),
        // Hue
        31 => with_luminosity(with_saturation(s, saturation(b)), luminosity(b)),
        // Saturation
        32 => with_luminosity(with_saturation(b, saturation(s)), luminosity(b)),
        // Color
        33 => with_luminosity(s, luminosity(b)),
        // Luminosity
        _ => with_luminosity(b, luminosity(s)),
    };
    result.map(|value| value * max)
}
