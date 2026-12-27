//! The blend modes of layered documents that `blend.rs` and `exact.rs` share:
//! `blendUnitValue` and `blendDocumentColor` from
//! `media/modules/layer-compositor.ts`, term for term. `DOCUMENT_MODE_NUMBERS`
//! there numbers the modes.

use super::exact::{js_clamp_unit, js_max, js_min};

/// Whether a mode chooses or mixes whole colors, not channels.
pub(crate) fn is_whole_color(mode: u32) -> bool {
    matches!(mode, 19 | 22 | 31..=34)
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
        _ => s,
    }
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

/// The whole-color modes, on values from 0 to `max`.
pub(crate) fn blend_document_color(
    below: [f64; 3],
    source: [f64; 3],
    mode: u32,
    max: f64,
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
