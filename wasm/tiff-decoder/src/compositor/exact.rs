//! `compositePrepared` from `media/modules/layer-compositor.ts`, bit for bit,
//! for its common RGBA paths: 4-channel layers in every document mode, with
//! masks and clipping, and level/curve and hue/saturation adjustments.
//!
//! The TypeScript compositor stores samples in `Float32Array`s and computes in
//! doubles. This does the same (f32 storage, f64 arithmetic with the same
//! operation order, no fused operations), and `js_min`/`js_max` keep
//! `Math.min`/`Math.max`'s NaN and signed-zero rules, so every stored sample
//! equals the TypeScript one. `RgbaLayerCompositor` (f32 arithmetic) is faster
//! still but only close. The caller decides eligibility and falls back to
//! TypeScript for everything else (arithmetic and mask modes, other channel
//! counts, the remaining adjustments).

use super::document::{
    blend_document_color, blend_document_unit, blend_unclamped_unit, is_whole_color, root_of,
};
use wasm_bindgen::prelude::*;

/// `Math.max(a, b)`: NaN if either is NaN, and +0 above -0.
pub(super) fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else if b > a || a.is_sign_negative() {
        // Here b > a, or they are equal zeros/values with a possibly -0.
        b
    } else {
        a
    }
}

/// `Math.min(a, b)`: NaN if either is NaN, and -0 below +0.
pub(super) fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else if b < a {
        b
    } else if a.is_sign_negative() {
        a
    } else {
        b
    }
}

/// `Math.max(0, Math.min(1, value))`.
pub(super) fn js_clamp_unit(value: f64) -> f64 {
    js_max(0.0, js_min(1.0, value))
}

/// JavaScript's `!value` for a number: zero (either sign) or NaN.
fn js_falsy(value: f64) -> bool {
    value == 0.0 || value.is_nan()
}

/// A `Float32Array` store.
// Rounding to f32 is the point: it is what the TypeScript arrays do.
#[allow(clippy::cast_possible_truncation)]
fn store(value: f64) -> f32 {
    value as f32
}

fn compose_normal_channel(below: f64, source: f64, sa: f64, da: f64, oa: f64) -> f64 {
    if da <= 0.0 || sa >= 1.0 {
        return source;
    }
    if !below.is_finite() || !source.is_finite() {
        return f64::NAN;
    }
    (source * sa + below * da * (1.0 - sa)) / oa
}

fn blend_document_value(below: f64, source: f64, mode: u32, type_max: f64) -> f64 {
    let max = if type_max.is_finite() && type_max > 0.0 {
        type_max
    } else {
        1.0
    };
    match mode {
        1 => below * source / max,
        2 => max - ((max - below) * (max - source) / max),
        3 => {
            if below <= max * 0.5 {
                2.0 * below * source / max
            } else {
                max - 2.0 * (max - below) * (max - source) / max
            }
        }
        4 => js_min(below, source),
        5 => js_max(below, source),
        6 => (below - source).abs(),
        7 => below + source - 2.0 * below * source / max,
        0 => source,
        _ => blend_document_unit(below / max, source / max, mode) * max,
    }
}

/// `compositeWholeColor`: one invalid channel leaves no color to compare.
fn compose_whole_color(
    below: [f64; 3],
    source: [f64; 3],
    mode: u32,
    (sa, da, oa): (f64, f64, f64),
    type_max: f64,
) -> [f64; 3] {
    if !below.iter().chain(&source).all(|value| value.is_finite()) {
        return [f64::NAN; 3];
    }
    let blended = blend_document_color(below, source, mode, type_max, false);
    std::array::from_fn(|channel| {
        ((1.0 - sa) * da * below[channel]
            + (1.0 - da) * sa * source[channel]
            + da * sa * blended[channel])
            / oa
    })
}

#[allow(clippy::too_many_arguments)] // The TypeScript helper's parameter list.
fn compose_document_channel(
    below: f64,
    source: f64,
    mode: u32,
    sa: f64,
    da: f64,
    oa: f64,
    type_max: f64,
) -> f64 {
    if da <= 0.0 {
        return source;
    }
    if mode == 0 {
        return compose_normal_channel(below, source, sa, da, oa);
    }
    if !below.is_finite() || !source.is_finite() {
        return f64::NAN;
    }
    let blended = blend_document_value(below, source, mode, type_max);
    ((1.0 - sa) * da * below + (1.0 - da) * sa * source + da * sa * blended) / oa
}

fn sample_lut(table: &[f32], value: f64, type_max: f64) -> f64 {
    let last = f64::from(u32::try_from(table.len() - 1).unwrap_or(u32::MAX));
    let position = js_max(0.0, js_min(last, value * last / type_max));
    if position.is_nan() {
        // `table[NaN]` is undefined in JavaScript, and so is the arithmetic.
        return f64::NAN;
    }
    let low = position.floor();
    let high = js_min(last, low + 1.0);
    let fraction = position - low;
    let at = |index: f64| f64::from(table[lut_index(index)]);
    at(low) + (at(high) - at(low)) * fraction
}

/// An integral LUT position as an index.
// `sample_lut` clamps to the table and floors before indexing.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn lut_index(position: f64) -> usize {
    position as usize
}

/// One prepared hue/saturation band (`PreparedHueBand`).
#[derive(Clone, Copy)]
struct HueBand {
    hue: f64,
    saturation_step: f64,
    lightness_step: f64,
    center: f64,
    configured: bool,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
}

impl HueBand {
    const FIELDS: usize = 9;

    fn read(values: &[f64]) -> Self {
        HueBand {
            hue: values[0],
            saturation_step: values[1],
            lightness_step: values[2],
            center: values[3],
            configured: values[4] != 0.0,
            a: values[5],
            b: values[6],
            c: values[7],
            d: values[8],
        }
    }

    /// `preparedBandWeight`.
    fn weight(&self, hue: f64) -> f64 {
        if !self.configured {
            let distance = (((hue - self.center + 540.0) % 360.0) - 180.0).abs();
            return if distance <= 30.0 {
                1.0
            } else if distance >= 60.0 {
                0.0
            } else {
                (60.0 - distance) / 30.0
            };
        }
        let (a, b, c, d) = (self.a, self.b, self.c, self.d);
        let mut weight = 0.0;
        let mut candidate = hue - 360.0;
        while candidate <= hue + 720.0 {
            if !(candidate < a || candidate > d) {
                let value = if candidate < b {
                    (candidate - a) / js_max(1e-6, b - a)
                } else if candidate <= c {
                    1.0
                } else {
                    (d - candidate) / js_max(1e-6, d - c)
                };
                weight = js_max(weight, value);
            }
            candidate += 360.0;
        }
        js_clamp_unit(weight)
    }
}

/// A prepared hue/saturation adjustment (`PreparedHue`).
pub(crate) struct Hue {
    colorize: Option<(f64, f64, f64)>,
    master: Option<HueBand>,
    bands: Vec<HueBand>,
}

impl Hue {
    /// `[colorize?, hue, saturation, delta, master?, ...band, ...bands]`, each band `HueBand::FIELDS` values.
    pub(crate) fn read(values: &[f64]) -> Result<Self, JsValue> {
        let head = 5 + HueBand::FIELDS;
        if values.len() < head || !(values.len() - head).is_multiple_of(HueBand::FIELDS) {
            return Err(JsValue::from_str("Malformed hue/saturation parameters"));
        }
        Ok(Hue {
            colorize: (values[0] != 0.0).then_some((values[1], values[2], values[3])),
            master: (values[4] != 0.0).then(|| HueBand::read(&values[5..head])),
            bands: values[head..]
                .as_chunks::<{ HueBand::FIELDS }>()
                .0
                .iter()
                .map(|band| HueBand::read(band))
                .collect(),
        })
    }

    /// `applyAdjustmentPixel` for a prepared hue adjustment, on one RGBA pixel.
    // The TypeScript names, `===` comparisons and `(max + min) / 2` (not
    // `f64::midpoint`), kept term for term so the result is bit-identical.
    #[allow(
        clippy::many_single_char_names,
        clippy::float_cmp,
        clippy::manual_midpoint
    )]
    pub(crate) fn apply(&self, pixel: &mut [f32], type_max: f64, amount: f64) {
        let original_red = f64::from(pixel[0]);
        let original_green = f64::from(pixel[1]);
        let original_blue = f64::from(pixel[2]);
        let mut r = original_red / type_max;
        let mut g = original_green / type_max;
        let mut b = original_blue / type_max;
        let master = self.master.as_ref();
        let veil = match (self.colorize, master) {
            (None, Some(master)) => master.lightness_step,
            _ => 0.0,
        };
        if veil > 0.0 {
            r = r * (1.0 - veil) + veil;
            g = g * (1.0 - veil) + veil;
            b = b * (1.0 - veil) + veil;
        } else if veil < 0.0 {
            r *= 1.0 + veil;
            g *= 1.0 + veil;
            b *= 1.0 + veil;
        }
        let max = js_max(js_max(r, g), b);
        let min = js_min(js_min(r, g), b);
        let delta = max - min;
        let mut hue = 0.0;
        let mut lightness = (max + min) / 2.0;
        if !js_falsy(delta) {
            hue = 60.0
                * if max == r {
                    ((g - b) / delta) % 6.0
                } else if max == g {
                    (b - r) / delta + 2.0
                } else {
                    (r - g) / delta + 4.0
                };
        }
        let mut saturation = if js_falsy(delta) {
            0.0
        } else {
            delta / (1.0 - (2.0 * lightness - 1.0).abs())
        };
        hue = (hue + 360.0) % 360.0;
        if let Some((colorize_hue, colorize_saturation, shift)) = self.colorize {
            hue = colorize_hue;
            saturation = colorize_saturation;
            lightness = if shift < 0.0 {
                lightness * (1.0 + shift)
            } else {
                lightness + (1.0 - lightness) * shift
            };
        } else {
            let (mut turn, mut light, mut vivid) = (0.0, 0.0, 0.0);
            for band in &self.bands {
                let weight = band.weight(hue);
                if weight <= 0.0 {
                    continue;
                }
                turn += band.hue * weight;
                light = js_max(-1.0, js_min(1.0, light + band.lightness_step * weight));
                let step = band.saturation_step * weight;
                vivid = if vivid > 0.0 && step > 0.0 {
                    vivid + step - vivid * step
                } else {
                    js_max(-1.0, js_min(1.0, vivid + step))
                };
            }
            if light != 0.0 {
                let mut value = lightness + saturation * js_min(lightness, 1.0 - lightness);
                let mut purity = if value > 0.0 {
                    2.0 * (1.0 - lightness / value)
                } else {
                    0.0
                };
                if light > 0.0 {
                    purity *= 1.0 - light;
                } else {
                    value *= 1.0 + light * purity;
                    let inverse = 1.0 / (purity + 1e-3);
                    let divisor = -light - inverse + 1e-3;
                    purity = if divisor == 0.0 {
                        1.0
                    } else {
                        js_clamp_unit(1.0 + (inverse - 1.0) / divisor)
                    };
                }
                lightness = value * (1.0 - purity / 2.0);
                let room = js_min(lightness, 1.0 - lightness);
                saturation = if room > 0.0 {
                    (value - lightness) / room
                } else {
                    0.0
                };
            }
            let base = master.map_or(0.0, |master| master.saturation_step);
            for step in [base, vivid] {
                saturation = js_clamp_unit(if step > 0.0 {
                    saturation / (1.0 - step + 0.01)
                } else {
                    saturation * (1.0 + step)
                });
            }
            lightness = js_clamp_unit(lightness);
            let master_hue = master.map_or(0.0, |master| master.hue);
            hue = ((hue + turn + master_hue) % 360.0 + 360.0) % 360.0;
        }
        let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
        let x = chroma * (1.0 - ((hue / 60.0) % 2.0 - 1.0).abs());
        let m = lightness - chroma / 2.0;
        let (red, green, blue) = if hue < 60.0 {
            (chroma, x, 0.0)
        } else if hue < 120.0 {
            (x, chroma, 0.0)
        } else if hue < 180.0 {
            (0.0, chroma, x)
        } else if hue < 240.0 {
            (0.0, x, chroma)
        } else if hue < 300.0 {
            (x, 0.0, chroma)
        } else {
            (chroma, 0.0, x)
        };
        let adjusted_red = (red + m) * type_max;
        let adjusted_green = (green + m) * type_max;
        let adjusted_blue = (blue + m) * type_max;
        pixel[0] = store(original_red + (adjusted_red - original_red) * amount);
        pixel[1] = store(original_green + (adjusted_green - original_green) * amount);
        pixel[2] = store(original_blue + (adjusted_blue - original_blue) * amount);
    }
}

/// A 4-channel layer's samples, as the TypeScript code reads them (`Number(x)`).
trait Sample: Copy {
    fn value(self) -> f64;
}

impl Sample for u8 {
    fn value(self) -> f64 {
        f64::from(self)
    }
}

impl Sample for u16 {
    fn value(self) -> f64 {
        f64::from(self)
    }
}

impl Sample for f32 {
    fn value(self) -> f64 {
        f64::from(self)
    }
}

/// Where a layer sits on the canvas, and the part of it that is visible.
struct Placement {
    width: usize,
    offset_x: i64,
    offset_y: i64,
    x_start: usize,
    y_start: usize,
    x_end: usize,
    y_end: usize,
}

/// The mask of the layer that is added next (`rasterMaskFactor`).
struct Mask {
    data: Vec<u8>,
    width: usize,
    height: usize,
    channels: usize,
    type_max: f64,
    offset_x: i64,
    offset_y: i64,
    invert: bool,
}

impl Mask {
    fn factor(&self, x: usize, y: usize) -> f64 {
        let inside = |canvas: usize, offset: i64, size: usize| {
            usize::try_from(i64::try_from(canvas).ok()? - offset)
                .ok()
                .filter(|at| *at < size)
        };
        let (Some(x), Some(y)) = (
            inside(x, self.offset_x, self.width),
            inside(y, self.offset_y, self.height),
        ) else {
            return f64::from(self.invert);
        };
        let value = f64::from(self.data[(y * self.width + x) * self.channels]);
        let factor = js_clamp_unit(value / self.type_max);
        if self.invert {
            1.0 - factor
        } else {
            factor
        }
    }
}

/// `compositingFlags`: mix by alpha, or blend, in linear light; keep the alpha below.
const LINEAR_MIX: u32 = 1;
const LINEAR_BLEND: u32 = 2;
const KEEP_ALPHA: u32 = 4;
const LEGACY_ALPHA: u32 = 8;
const UNCLAMPED: u32 = 16;

/// `legacyWeight`: the share GIMP 2.8 gives a layer over an alpha below.
fn legacy_weight(weight: f64, alpha: f64, below: f64) -> f64 {
    let shared = if below < alpha {
        weight / alpha * below
    } else {
        weight
    };
    shared / (below + (1.0 - below) * shared)
}

/// `LayerCompositing` of the next blended layers, with the light tables.
#[derive(Default)]
struct Compositing {
    flags: u32,
    decode: Vec<f64>,
    encode: Vec<f64>,
}

impl Compositing {
    fn has(&self, flag: u32) -> bool {
        self.flags & flag != 0
    }

    /// `lookUpLight`.
    // The caller passes values from 0 to 1, so the index is in the table.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss
    )]
    fn look_up(table: &[f64], value: f64) -> f64 {
        let steps = table.len() - 1;
        let position = value * steps as f64;
        let i = (position as usize).min(steps - 1);
        table[i] + (table[i + 1] - table[i]) * (position - i as f64)
    }

    fn decode_light(&self, value: f64, type_max: f64) -> f64 {
        let unit = value / type_max;
        type_max
            * if value < 0.0 {
                unit / 12.92
            } else if value <= type_max {
                Self::look_up(&self.decode, unit)
            } else {
                // `brightToLinear`
                let x = (unit + 0.055) / 1.055;
                let root = root_of(x, 5);
                x * x * root * root
            }
    }

    fn encode_light(&self, value: f64, type_max: f64) -> f64 {
        let unit = value / type_max;
        type_max
            * if value < 0.0 {
                unit * 12.92
            } else if value <= type_max {
                Self::look_up(&self.encode, unit)
            } else {
                // `brightToSrgb`
                let root = root_of(unit, 3);
                1.055 * root * root.sqrt().sqrt() - 0.055
            }
    }

    /// `compositeWithLight`.
    fn compose(
        &self,
        below: [f64; 3],
        source: [f64; 3],
        mode: u32,
        (sa, da): (f64, f64),
        type_max: f64,
    ) -> [f64; 3] {
        if !below.iter().chain(&source).all(|value| value.is_finite()) {
            return [f64::NAN; 3];
        }
        let (linear_mix, linear_blend) = (self.has(LINEAR_MIX), self.has(LINEAR_BLEND));
        let light = |color: [f64; 3]| color.map(|value| self.decode_light(value, type_max));
        let encoded = |color: [f64; 3]| color.map(|value| self.encode_light(value, type_max));
        let unclamped = self.has(UNCLAMPED);
        let channel = |b: f64, s: f64| {
            if !unclamped {
                return blend_document_value(b, s, mode, type_max);
            }
            let (b, s) = (b / type_max, s / type_max);
            type_max
                * blend_unclamped_unit(b, s, mode)
                    .unwrap_or_else(|| blend_document_value(b, s, mode, 1.0))
        };
        let blend = |b: [f64; 3], s: [f64; 3]| {
            if is_whole_color(mode) {
                blend_document_color(b, s, mode, type_max, unclamped)
            } else {
                std::array::from_fn(|i| channel(b[i], s[i]))
            }
        };
        let (light_below, light_source) = (light(below), light(source));
        let blended = if linear_blend {
            blend(light_below, light_source)
        } else {
            blend(below, source)
        };
        let blended = match (linear_blend, linear_mix) {
            (false, true) => light(blended),
            (true, false) => encoded(blended),
            _ => blended,
        };
        let (under, over) = if linear_mix {
            (light_below, light_source)
        } else {
            (below, source)
        };
        let oa = sa + da * (1.0 - sa);
        let mixed = std::array::from_fn(|i| {
            if self.has(KEEP_ALPHA) {
                under[i] * (1.0 - sa) + blended[i] * sa
            } else {
                ((1.0 - sa) * da * under[i] + (1.0 - da) * sa * over[i] + da * sa * blended[i]) / oa
            }
        });
        if linear_mix {
            encoded(mixed)
        } else {
            mixed
        }
    }
}

/// One RGBA `compositePrepared` call: the canvas accumulates layer by layer.
#[wasm_bindgen]
pub struct ExactRgbaComposite {
    width: usize,
    height: usize,
    type_max: f64,
    data: Vec<f32>,
    covered: Vec<f32>,
    covered_count: f64,
    /// The clipping base's alpha (`clippingBase`), for clipped layers.
    clip: Option<Vec<f32>>,
    mask: Option<Mask>,
    compositing: Compositing,
    min: f64,
    max: f64,
}

#[wasm_bindgen]
impl ExactRgbaComposite {
    /// A transparent `width` × `height` canvas; `type_max` is the output type maximum.
    ///
    /// # Errors
    ///
    /// Fails when the canvas size overflows.
    #[wasm_bindgen(constructor)]
    pub fn new(width: usize, height: usize, type_max: f64) -> Result<ExactRgbaComposite, JsValue> {
        let pixels = width
            .checked_mul(height)
            .filter(|pixels| pixels.checked_mul(4).is_some())
            .ok_or_else(|| JsValue::from_str("Composite dimensions overflow"))?;
        Ok(ExactRgbaComposite {
            width,
            height,
            type_max,
            data: vec![0.0; pixels * 4],
            covered: vec![0.0; pixels],
            covered_count: 0.0,
            clip: None,
            mask: None,
            compositing: Compositing::default(),
            min: 0.0,
            max: 0.0,
        })
    }

    fn placement(
        &self,
        len: usize,
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
    ) -> Result<Placement, JsValue> {
        if width
            .checked_mul(height)
            .and_then(|pixels| pixels.checked_mul(4))
            != Some(len)
        {
            return Err(JsValue::from_str("Layer length does not match its size"));
        }
        let clamp = |value: i64, limit: usize| -> usize {
            usize::try_from(value.max(0)).map_or(limit, |value| value.min(limit))
        };
        let (offset_x, offset_y) = (i64::from(offset_x), i64::from(offset_y));
        let extent = |size: usize| i64::try_from(size).unwrap_or(i64::MAX);
        Ok(Placement {
            width,
            offset_x,
            offset_y,
            x_start: clamp(offset_x, self.width),
            y_start: clamp(offset_y, self.height),
            x_end: clamp(offset_x.saturating_add(extent(width)), self.width),
            y_end: clamp(offset_y.saturating_add(extent(height)), self.height),
        })
    }

    /// `coverInvalidPixel`.
    fn cover_invalid(&mut self, pixel: usize) {
        if self.covered[pixel] <= 0.0 || self.covered[pixel].is_nan() {
            self.covered_count += 1.0;
        }
        let at = pixel * 4;
        self.data[at..at + 3].fill(f32::NAN);
        self.covered[pixel] = 1.0;
        self.data[at + 3] = 1.0;
    }

    /// `compositeNormalLayerFast` for a 4-channel layer on the RGBA canvas.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    fn normal<T: Sample>(
        &mut self,
        source: &[T],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        let place = self.placement(source.len(), width, height, offset_x, offset_y)?;
        for y in place.y_start..place.y_end {
            let layer_y = canvas_to_layer(y, place.offset_y);
            for x in place.x_start..place.x_end {
                let pixel = y * self.width + x;
                let di = pixel * 4;
                let si = (layer_y * place.width + canvas_to_layer(x, place.offset_x)) * 4;
                let source_alpha = source[si + 3].value() / alpha_divisor;
                if !source_alpha.is_finite() {
                    self.cover_invalid(pixel);
                    continue;
                }
                let sa = js_clamp_unit(source_alpha * opacity);
                if sa <= 0.0 {
                    continue;
                }
                let da = f64::from(self.covered[pixel]);
                let oa = sa + da * (1.0 - sa);
                let s0 = source[si].value() * value_scale;
                let s1 = source[si + 1].value() * value_scale;
                let s2 = source[si + 2].value() * value_scale;
                if da <= 0.0 {
                    self.data[di] = store(s0);
                    self.data[di + 1] = store(s1);
                    self.data[di + 2] = store(s2);
                    self.covered_count += 1.0;
                } else {
                    for (channel, value) in [s0, s1, s2].into_iter().enumerate() {
                        let below = f64::from(self.data[di + channel]);
                        self.data[di + channel] =
                            store(compose_normal_channel(below, value, sa, da, oa));
                    }
                }
                self.covered[pixel] = store(oa);
                self.data[di + 3] = store(oa);
            }
        }
        Ok(())
    }

    /// The general loop of `compositePrepared`: any document mode and place,
    /// with the current mask and clipping base.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript values.
    fn blended<T: Sample>(
        &mut self,
        source: &[T],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        mode: u32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
        clipped: bool,
    ) -> Result<(), JsValue> {
        let place = self.placement(source.len(), width, height, offset_x, offset_y)?;
        let whole_color = is_whole_color(mode);
        for y in place.y_start..place.y_end {
            let layer_y = canvas_to_layer(y, place.offset_y);
            for x in place.x_start..place.x_end {
                let pixel = y * self.width + x;
                let di = pixel * 4;
                let si = (layer_y * place.width + canvas_to_layer(x, place.offset_x)) * 4;
                let mask = self.mask.as_ref().map_or(1.0, |mask| mask.factor(x, y));
                let own = source_alpha(source[si + 3].value(), mask * opacity, alpha_divisor);
                let clip = match &self.clip {
                    Some(clip) if clipped => f64::from(clip[pixel]),
                    _ => 1.0,
                };
                if own <= 0.0 || clip <= 0.0 {
                    continue;
                }
                if !own.is_finite() || !clip.is_finite() {
                    self.cover_invalid(pixel);
                    continue;
                }
                let mut sa = own * clip;
                if sa <= 0.0 {
                    continue;
                }
                let da = f64::from(self.covered[pixel]);
                let keep_alpha = self.compositing.has(KEEP_ALPHA);
                if js_falsy(da) && keep_alpha {
                    continue;
                }
                if self.compositing.has(LEGACY_ALPHA) {
                    sa = legacy_weight(sa, source[si + 3].value() / alpha_divisor, da);
                }
                let oa = if keep_alpha { da } else { sa + da * (1.0 - sa) };
                // `sampleLayer` goes through a `Float32Array`.
                let color: [f64; 3] = std::array::from_fn(|channel| {
                    f64::from(store(source[si + channel].value() * value_scale))
                });
                let below: [f64; 3] =
                    std::array::from_fn(|channel| f64::from(self.data[di + channel]));
                let result = if self.compositing.flags != 0 && da > 0.0 {
                    self.compositing
                        .compose(below, color, mode, (sa, da), self.type_max)
                } else if whole_color && da > 0.0 {
                    compose_whole_color(below, color, mode, (sa, da, oa), self.type_max)
                } else {
                    std::array::from_fn(|channel| {
                        let (below, color) = (below[channel], color[channel]);
                        compose_document_channel(below, color, mode, sa, da, oa, self.type_max)
                    })
                };
                for (channel, value) in result.into_iter().enumerate() {
                    self.data[di + channel] = store(value);
                }
                if js_falsy(da) {
                    self.covered_count += 1.0;
                }
                self.covered[pixel] = store(oa);
                self.data[di + 3] = store(oa);
            }
        }
        Ok(())
    }

    /// `compositeDocumentLayerFast`: a canvas-sized layer at the origin.
    fn document<T: Sample>(
        &mut self,
        source: &[T],
        mode: u32,
        opacity: f64,
        maximum: f64,
        value_scale: f64,
    ) -> Result<(), JsValue> {
        if source.len() != self.data.len() {
            return Err(JsValue::from_str("Document layer must cover the canvas"));
        }
        let whole_color = is_whole_color(mode);
        for pixel in 0..self.covered.len() {
            let offset = pixel * 4;
            let source_alpha = js_clamp_unit(source[offset + 3].value() / maximum * opacity);
            if !source_alpha.is_finite() {
                self.cover_invalid(pixel);
                continue;
            }
            if source_alpha <= 0.0 {
                continue;
            }
            let da = f64::from(self.covered[pixel]);
            let oa = source_alpha + da * (1.0 - source_alpha);
            if da <= 0.0 {
                for channel in 0..3 {
                    self.data[offset + channel] =
                        store(source[offset + channel].value() * value_scale);
                }
                self.covered_count += 1.0;
            } else if whole_color {
                let result = compose_whole_color(
                    std::array::from_fn(|channel| f64::from(self.data[offset + channel])),
                    std::array::from_fn(|channel| source[offset + channel].value() * value_scale),
                    mode,
                    (source_alpha, da, oa),
                    self.type_max,
                );
                for channel in 0..3 {
                    self.data[offset + channel] = store(result[channel]);
                }
            } else {
                for channel in 0..3 {
                    let foreground = source[offset + channel].value() * value_scale;
                    let background = f64::from(self.data[offset + channel]);
                    self.data[offset + channel] = store(compose_document_channel(
                        background,
                        foreground,
                        mode,
                        source_alpha,
                        da,
                        oa,
                        self.type_max,
                    ));
                }
            }
            self.covered[pixel] = store(oa);
            self.data[offset + 3] = store(oa);
        }
        Ok(())
    }

    /// `layerAlphaSurface` of an unmasked 4-channel layer, as the clipping base.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    fn clip_from<T: Sample>(
        &mut self,
        source: &[T],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        coverage: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        let place = self.placement(source.len(), width, height, offset_x, offset_y)?;
        let mut alpha = vec![0.0; self.covered.len()];
        for y in place.y_start..place.y_end {
            let layer_y = canvas_to_layer(y, place.offset_y);
            for x in place.x_start..place.x_end {
                let base = (layer_y * place.width + canvas_to_layer(x, place.offset_x)) * 4;
                let mask = self.mask.as_ref().map_or(1.0, |mask| mask.factor(x, y));
                alpha[y * self.width + x] = store(source_alpha(
                    source[base + 3].value(),
                    mask * coverage,
                    alpha_divisor,
                ));
            }
        }
        self.clip = Some(alpha);
        Ok(())
    }

    /// Composite a 4-channel 8-bit layer with `compositeNormalLayerFast`.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn add_normal_u8(
        &mut self,
        source: &[u8],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        self.normal(
            source,
            width,
            height,
            offset_x,
            offset_y,
            opacity,
            value_scale,
            alpha_divisor,
        )
    }

    /// Composite a 4-channel float layer with `compositeNormalLayerFast`.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn add_normal_f32(
        &mut self,
        source: &[f32],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        self.normal(
            source,
            width,
            height,
            offset_x,
            offset_y,
            opacity,
            value_scale,
            alpha_divisor,
        )
    }

    /// Composite a 4-channel 16-bit layer with `compositeNormalLayerFast`.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn add_normal_u16(
        &mut self,
        source: &[u16],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        self.normal(
            source,
            width,
            height,
            offset_x,
            offset_y,
            opacity,
            value_scale,
            alpha_divisor,
        )
    }

    /// Composite a canvas-sized 8-bit layer with `compositeDocumentLayerFast`.
    /// Modes: 0 normal, 1 multiply, 2 screen, 3 overlay, 4 darken, 5 lighten,
    /// 6 difference, 7 exclusion.
    ///
    /// # Errors
    ///
    /// Fails unless the layer is canvas-sized RGBA.
    pub fn add_document_u8(
        &mut self,
        source: &[u8],
        mode: u32,
        opacity: f64,
        maximum: f64,
        value_scale: f64,
    ) -> Result<(), JsValue> {
        self.document(source, mode, opacity, maximum, value_scale)
    }

    /// `add_document_u8` for a float layer.
    ///
    /// # Errors
    ///
    /// Fails unless the layer is canvas-sized RGBA.
    pub fn add_document_f32(
        &mut self,
        source: &[f32],
        mode: u32,
        opacity: f64,
        maximum: f64,
        value_scale: f64,
    ) -> Result<(), JsValue> {
        self.document(source, mode, opacity, maximum, value_scale)
    }

    /// `add_document_u8` for a 16-bit layer.
    ///
    /// # Errors
    ///
    /// Fails unless the layer is canvas-sized RGBA.
    pub fn add_document_u16(
        &mut self,
        source: &[u16],
        mode: u32,
        opacity: f64,
        maximum: f64,
        value_scale: f64,
    ) -> Result<(), JsValue> {
        self.document(source, mode, opacity, maximum, value_scale)
    }

    /// Blend an 8-bit layer that has a mask, a clipping base or a place of its own.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn add_blended_u8(
        &mut self,
        source: &[u8],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        mode: u32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
        clipped: bool,
    ) -> Result<(), JsValue> {
        self.blended(
            source,
            width,
            height,
            offset_x,
            offset_y,
            mode,
            opacity,
            value_scale,
            alpha_divisor,
            clipped,
        )
    }

    /// `add_blended_u8` for a float layer.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn add_blended_f32(
        &mut self,
        source: &[f32],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        mode: u32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
        clipped: bool,
    ) -> Result<(), JsValue> {
        self.blended(
            source,
            width,
            height,
            offset_x,
            offset_y,
            mode,
            opacity,
            value_scale,
            alpha_divisor,
            clipped,
        )
    }

    /// `add_blended_u8` for a 16-bit layer.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn add_blended_u16(
        &mut self,
        source: &[u16],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        mode: u32,
        opacity: f64,
        value_scale: f64,
        alpha_divisor: f64,
        clipped: bool,
    ) -> Result<(), JsValue> {
        self.blended(
            source,
            width,
            height,
            offset_x,
            offset_y,
            mode,
            opacity,
            value_scale,
            alpha_divisor,
            clipped,
        )
    }

    /// `compositingFlags` for the next blended layers; without flags the tables
    /// may be empty.
    ///
    /// # Errors
    ///
    /// Fails when the flags need tables that are not there.
    pub fn set_compositing(
        &mut self,
        flags: u32,
        decode: Vec<f64>,
        encode: Vec<f64>,
    ) -> Result<(), JsValue> {
        if flags != 0 && (decode.len() < 2 || encode.len() < 2) {
            return Err(JsValue::from_str("Linear compositing needs its tables"));
        }
        self.compositing = Compositing {
            flags,
            decode,
            encode,
        };
        Ok(())
    }

    /// The mask for the next layer or adjustment, until `clear_mask`. Its first
    /// channel counts.
    ///
    /// # Errors
    ///
    /// Fails when the mask is shorter than its size says.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript fields.
    pub fn set_mask(
        &mut self,
        data: Vec<u8>,
        width: usize,
        height: usize,
        channels: usize,
        type_max: f64,
        offset_x: i32,
        offset_y: i32,
        invert: bool,
    ) -> Result<(), JsValue> {
        let needed = width
            .checked_mul(height)
            .and_then(|pixels| pixels.checked_mul(channels));
        if channels == 0 || needed.is_none_or(|needed| data.len() < needed) {
            return Err(JsValue::from_str("Mask length does not match its size"));
        }
        self.mask = Some(Mask {
            data,
            width,
            height,
            channels,
            type_max,
            offset_x: i64::from(offset_x),
            offset_y: i64::from(offset_y),
            invert,
        });
        Ok(())
    }

    /// The next layers have no mask.
    pub fn clear_mask(&mut self) {
        self.mask = None;
    }

    /// Make an 8-bit layer's alpha the clipping base.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn clip_to_u8(
        &mut self,
        source: &[u8],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        coverage: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        self.clip_from(
            source,
            width,
            height,
            offset_x,
            offset_y,
            coverage,
            alpha_divisor,
        )
    }

    /// Make a float layer's alpha the clipping base.
    ///
    /// # Errors
    ///
    /// Fails when the layer's length does not match `width` × `height` × 4.
    #[allow(clippy::too_many_arguments)] // Mirrors the TypeScript parameters.
    pub fn clip_to_f32(
        &mut self,
        source: &[f32],
        width: usize,
        height: usize,
        offset_x: i32,
        offset_y: i32,
        coverage: f64,
        alpha_divisor: f64,
    ) -> Result<(), JsValue> {
        self.clip_from(
            source,
            width,
            height,
            offset_x,
            offset_y,
            coverage,
            alpha_divisor,
        )
    }

    /// No clipping base (the next layer is not clipped).
    pub fn clear_clip(&mut self) {
        self.clip = None;
    }

    /// Whether there is a clipping base (`clipSurface` for a clipped layer).
    #[must_use]
    pub fn has_clip(&self) -> bool {
        self.clip.is_some()
    }

    /// The per-pixel strength of an adjustment, or `None` where it does nothing.
    fn amount(&self, pixel: usize, opacity: f64, clipped: bool) -> Option<f64> {
        if js_falsy(f64::from(self.covered[pixel])) {
            return None;
        }
        let clip_coverage = match (&self.clip, clipped) {
            (Some(clip), true) => {
                if clip[pixel] > 0.0 {
                    1.0
                } else {
                    0.0
                }
            }
            _ => 1.0,
        };
        let mask = self.mask.as_ref().map_or(1.0, |mask| {
            mask.factor(pixel % self.width, pixel / self.width)
        });
        let amount = opacity * mask * clip_coverage;
        (amount > 0.0).then_some(amount)
    }

    /// A per-channel adjustment: tables for red, green and blue of one length.
    ///
    /// # Errors
    ///
    /// Fails unless `tables` holds three tables.
    pub fn apply_lut(
        &mut self,
        tables: &[f32],
        opacity: f64,
        clipped: bool,
    ) -> Result<(), JsValue> {
        if tables.is_empty() || !tables.len().is_multiple_of(3) {
            return Err(JsValue::from_str("Expected three tables of one length"));
        }
        let size = tables.len() / 3;
        for pixel in 0..self.covered.len() {
            let Some(amount) = self.amount(pixel, opacity, clipped) else {
                continue;
            };
            let at = pixel * 4;
            for channel in 0..3 {
                let original = f64::from(self.data[at + channel]);
                let table = &tables[channel * size..(channel + 1) * size];
                let adjusted = sample_lut(table, original, self.type_max);
                self.data[at + channel] = store(original + (adjusted - original) * amount);
            }
        }
        Ok(())
    }

    /// A hue/saturation adjustment; see `Hue::read` for the parameter layout.
    ///
    /// # Errors
    ///
    /// Fails when `parameters` is malformed.
    pub fn apply_hue(
        &mut self,
        parameters: &[f64],
        opacity: f64,
        clipped: bool,
    ) -> Result<(), JsValue> {
        let hue = Hue::read(parameters)?;
        for pixel in 0..self.covered.len() {
            let Some(amount) = self.amount(pixel, opacity, clipped) else {
                continue;
            };
            let at = pixel * 4;
            hue.apply(&mut self.data[at..at + 4], self.type_max, amount);
        }
        Ok(())
    }

    /// The end of `compositePrepared`: alpha in the type range, and statistics.
    pub fn finish(&mut self) {
        let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
        for (pixel, covered) in self
            .data
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(&self.covered)
        {
            pixel[3] = store(f64::from(pixel[3]) * self.type_max);
            if js_falsy(f64::from(*covered)) {
                continue;
            }
            for value in &pixel[..3] {
                let value = f64::from(*value);
                if value.is_finite() {
                    min = js_min(min, value);
                    max = js_max(max, value);
                }
            }
        }
        if min == f64::INFINITY {
            (min, max) = (0.0, 0.0);
        }
        self.min = min;
        self.max = max;
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn covered_count(&self) -> f64 {
        self.covered_count
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn min(&self) -> f64 {
        self.min
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn max(&self) -> f64 {
        self.max
    }

    /// The composite's samples (moved out; call once, after `finish`).
    #[must_use]
    pub fn take_data(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.data)
    }
}

/// `sourceAlphaAt` within the layer: its alpha times mask and opacity.
fn source_alpha(alpha: f64, coverage: f64, alpha_divisor: f64) -> f64 {
    if coverage <= 0.0 {
        return 0.0;
    }
    let alpha = alpha / alpha_divisor;
    if alpha.is_finite() {
        js_clamp_unit(alpha * coverage)
    } else {
        f64::NAN
    }
}

/// A canvas coordinate inside a layer placed at `offset`, as a layer index.
// Only called for canvas coordinates inside the layer, so the result is in 0..size.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn canvas_to_layer(canvas: usize, offset: i64) -> usize {
    (i64::try_from(canvas).unwrap_or(i64::MAX) - offset) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_min_max_keep_javascript_zero_and_nan_rules() {
        assert!(js_max(0.0, -0.0).is_sign_positive());
        assert!(js_max(-0.0, 0.0).is_sign_positive());
        assert!(js_min(0.0, -0.0).is_sign_negative());
        assert!(js_min(-0.0, 0.0).is_sign_negative());
        assert!(js_max(f64::NAN, 1.0).is_nan());
        assert!(js_min(1.0, f64::NAN).is_nan());
        assert!(js_clamp_unit(f64::NAN).is_nan());
        assert!((js_clamp_unit(2.0) - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn lut_samples_interpolate_and_propagate_nan() {
        let table: Vec<f32> = (0..256u16).map(|value| f32::from(value) * 2.0).collect();
        assert!((sample_lut(&table, 10.5, 255.0) - 21.0).abs() < 1e-12);
        assert!((sample_lut(&table, 300.0, 255.0) - 510.0).abs() < 1e-12);
        assert!(sample_lut(&table, f64::NAN, 255.0).is_nan());
    }
}
