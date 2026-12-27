use wasm_bindgen::JsValue;

pub(crate) fn rgb_to_hsl_f32(red: f32, green: f32, blue: f32) -> (f32, f32, f32) {
    let maximum = red.max(green).max(blue);
    let minimum = red.min(green).min(blue);
    let delta = maximum - minimum;
    let lightness = (maximum + minimum) * 0.5;
    if delta <= 0.0 {
        return (0.0, 0.0, lightness);
    }
    let raw_hue = if maximum == red {
        ((green - blue) / delta).rem_euclid(6.0)
    } else if maximum == green {
        (blue - red) / delta + 2.0
    } else {
        (red - green) / delta + 4.0
    };
    let saturation = delta / (1.0 - (2.0 * lightness - 1.0).abs()).max(1e-6);
    ((raw_hue * 60.0).rem_euclid(360.0), saturation, lightness)
}

pub(crate) fn hsl_to_rgb_f32(hue: f32, saturation: f32, lightness: f32) -> [f32; 3] {
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let section = hue.rem_euclid(360.0) / 60.0;
    let x = chroma * (1.0 - (section.rem_euclid(2.0) - 1.0).abs());
    let (red, green, blue) = if section < 1.0 {
        (chroma, x, 0.0)
    } else if section < 2.0 {
        (x, chroma, 0.0)
    } else if section < 3.0 {
        (0.0, chroma, x)
    } else if section < 4.0 {
        (0.0, x, chroma)
    } else if section < 5.0 {
        (x, 0.0, chroma)
    } else {
        (chroma, 0.0, x)
    };
    let offset = lightness - chroma * 0.5;
    [red + offset, green + offset, blue + offset]
}

fn clamp_unit_f32(value: f32) -> f32 {
    value.clamp(0.0, 1.0)
}

fn luminance_f32(color: [f32; 3]) -> f32 {
    0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]
}

/// The luminosity of Photoshop and of the PDF blend modes, on encoded values.
fn document_luminosity(color: [f32; 3]) -> f32 {
    0.3 * color[0] + 0.59 * color[1] + 0.11 * color[2]
}

/// A color moved to a luminosity, desaturated as far as it leaves the range.
fn with_luminosity(color: [f32; 3], luminosity: f32) -> [f32; 3] {
    let shift = luminosity - document_luminosity(color);
    let shifted = color.map(|value| value + shift);
    let low = shifted[0].min(shifted[1]).min(shifted[2]);
    let high = shifted[0].max(shifted[1]).max(shifted[2]);
    let mut scale: f32 = 1.0;
    if low < 0.0 {
        scale = scale.min(luminosity / (luminosity - low));
    }
    if high > 1.0 {
        scale = scale.min((1.0 - luminosity) / (high - luminosity));
    }
    shifted.map(|value| luminosity + (value - luminosity) * scale)
}

pub(crate) fn validate_direct_adjustment(
    operation: u32,
    parameters: &[f32],
) -> Result<(), JsValue> {
    let valid = match operation {
        5 => parameters.len() >= 17,
        6 => parameters.len() >= 10,
        7 => parameters.len() >= 10,
        8 => parameters.len() >= 2,
        9 => parameters.len() >= 3,
        10 => parameters.len() == 256 * 3,
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err(JsValue::from_str(
            "Invalid Rust/Wasm direct adjustment operation or parameters",
        ))
    }
}

pub(crate) fn apply_direct_adjustment(
    operation: u32,
    parameters: &[f32],
    color: [f32; 3],
) -> [f32; 3] {
    let [mut red, mut green, mut blue] = color;
    match operation {
        5 => {
            let source = [red, green, blue];
            let mix = |base: usize| {
                source[0] * parameters[base] / 100.0
                    + source[1] * parameters[base + 1] / 100.0
                    + source[2] * parameters[base + 2] / 100.0
                    + parameters[base + 3] / 100.0
            };
            if parameters[0] > 0.5 {
                let gray = mix(13);
                red = gray;
                green = gray;
                blue = gray;
            } else {
                red = mix(1);
                green = mix(5);
                blue = mix(9);
            }
        }
        6 => {
            let original_lightness = rgb_to_hsl_f32(red, green, blue).2;
            let light = luminance_f32([red, green, blue]);
            let weights = [
                clamp_unit_f32((0.5 - light) * 2.0),
                1.0 - (light - 0.5).abs() * 2.0,
                clamp_unit_f32((light - 0.5) * 2.0),
            ];
            for (range, &weight) in weights.iter().enumerate() {
                let base = range * 3;
                red += parameters[base] / 100.0 * weight;
                green += parameters[base + 1] / 100.0 * weight;
                blue += parameters[base + 2] / 100.0 * weight;
            }
            if parameters[9] > 0.5 {
                let (hue, saturation, _) = rgb_to_hsl_f32(
                    clamp_unit_f32(red),
                    clamp_unit_f32(green),
                    clamp_unit_f32(blue),
                );
                [red, green, blue] = hsl_to_rgb_f32(hue, saturation, original_lightness);
            }
        }
        7 => {
            let maximum = red.max(green).max(blue);
            let minimum = red.min(green).min(blue);
            let delta = maximum - minimum;
            let sextant = if delta <= 0.0 {
                0.0
            } else if maximum == red {
                ((green - blue) / delta).rem_euclid(6.0)
            } else if maximum == green {
                (blue - red) / delta + 2.0
            } else {
                (red - green) / delta + 4.0
            };
            let low = (sextant as usize).min(5);
            let weight = parameters[low]
                + (parameters[(low + 1) % 6] - parameters[low]) * (sextant - low as f32);
            let gray = clamp_unit_f32(minimum + delta * weight / 100.0);
            [red, green, blue] = if parameters[6] > 0.5 {
                with_luminosity([parameters[7], parameters[8], parameters[9]], gray)
            } else {
                [gray; 3]
            };
        }
        8 => {
            let steps = parameters[1];
            let gray = (document_luminosity([red, green, blue]) * steps + 0.5).floor() / steps;
            let value = if gray * 255.0 + 1e-3 >= parameters[0] {
                1.0
            } else {
                0.0
            };
            red = value;
            green = value;
            blue = value;
        }
        9 => {
            let levels = parameters[0].round().clamp(2.0, 255.0);
            let steps = parameters[1];
            let quantize = |value: f32| {
                if parameters[2] > 0.5 {
                    return (clamp_unit_f32(value) * (levels - 1.0) + 0.5).floor() / (levels - 1.0);
                }
                let sample = (clamp_unit_f32(value) * steps + 0.5).floor();
                (sample / (steps + 1.0) * levels + 1e-3).floor() / (levels - 1.0)
            };
            red = quantize(red);
            green = quantize(green);
            blue = quantize(blue);
        }
        10 => {
            let position = clamp_unit_f32(luminance_f32([red, green, blue])) * 255.0;
            let low = position.floor() as usize;
            let high = (low + 1).min(255);
            let fraction = position - low as f32;
            for channel in 0..3 {
                let base = channel * 256;
                let value = parameters[base + low]
                    + (parameters[base + high] - parameters[base + low]) * fraction;
                match channel {
                    0 => red = value,
                    1 => green = value,
                    _ => blue = value,
                }
            }
        }
        _ => {}
    }
    [
        clamp_unit_f32(red),
        clamp_unit_f32(green),
        clamp_unit_f32(blue),
    ]
}
