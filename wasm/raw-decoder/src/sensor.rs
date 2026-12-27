//! One photo: decoded, cropped to the picture, turned upright.

use crate::color::{camera_to_srgb, encode, Matrix};
use rawler::decoders::{Orientation, RawDecodeParams, RawMetadata};
use rawler::imgop::chromatic_adaption::adapt_bradford;
use rawler::imgop::matrix::transform_1d;
use rawler::imgop::xyz::Illuminant;
use rawler::rawimage::{RawImage, RawImageData, RawPhotometricInterpretation};
use rawler::rawsource::RawSource;
use scientific_image_decoders::pattern_from_name;
use std::fmt::Write;
use std::sync::Arc;

/// The mosaics the viewer can turn into colours (`demosaic.rs`), and which of
/// its channels a colour of rawler's is.
const PATTERNS: [&str; 6] = ["rggb", "bggr", "grbg", "gbrg", "xtrans", "quad_rggb"];

/// No sensor is this large; a damaged size must not ask for all memory.
const MAX_SAMPLES: usize = 1 << 30;

#[derive(Default)]
pub struct Sensor {
    pub width: usize,
    pub height: usize,
    pub channels: usize,
    pub samples: Vec<u16>,
    /// The samples of the few files that store floats.
    pub floats: Vec<f32>,
    pattern: Option<Mosaic>,
    black: f32,
    white: f32,
    /// Factors for red, green and blue; the smallest is 1.
    gains: [f32; 3],
    matrix: Option<Matrix>,
    /// Brightness that lets the brightest hundredth of the picture reach white.
    exposure: f32,
    /// Already white balanced and in sRGB.
    developed: bool,
    make: String,
    model: String,
    bits: usize,
    fields: Vec<(&'static str, String)>,
}

struct Mosaic {
    name: &'static str,
    offset_x: usize,
    offset_y: usize,
}

impl Sensor {
    /// `pattern` (absent without a mosaic), its offsets, the levels, `gains`,
    /// `matrix` (camera to linear sRGB, by rows), `exposure`, `bits`, `camera`
    /// and `fields` for the metadata panel.
    pub fn metadata(&self) -> String {
        let mut json = String::from("{");
        if let Some(Mosaic {
            name,
            offset_x,
            offset_y,
        }) = &self.pattern
        {
            let _ = write!(
                json,
                r#""pattern":"{name}","offsetX":{offset_x},"offsetY":{offset_y},"#
            );
        }
        if let Some(matrix) = &self.matrix {
            let values: Vec<_> = matrix.iter().flatten().map(|&v| number(v)).collect();
            let _ = write!(json, r#""matrix":[{}],"#, values.join(","));
        }
        let gains = self.gains.map(number).join(",");
        let _ = write!(
            json,
            r#""black":{},"white":{},"gains":[{gains}],"exposure":{},"developed":{},"bits":{},"camera":{},"fields":["#,
            number(self.black),
            number(self.white),
            number(self.exposure),
            self.developed,
            self.bits,
            quoted(&camera_name(&self.make, &self.model)),
        );
        for (index, (name, value)) in self.fields.iter().enumerate() {
            let comma = if index > 0 { "," } else { "" };
            let _ = write!(json, "{comma}[{},{}]", quoted(name), quoted(value));
        }
        json.push_str("]}");
        json
    }
}

fn number(value: f32) -> String {
    if value.is_finite() {
        value.to_string()
    } else {
        "0".into()
    }
}

fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// "Canon EOS R5", also for cameras that repeat the make in the model.
fn camera_name(make: &str, model: &str) -> String {
    let first = make.split_whitespace().next().unwrap_or_default();
    if !first.is_empty() && model.to_lowercase().starts_with(&first.to_lowercase()) {
        model.trim().to_string()
    } else {
        format!("{} {}", make.trim(), model.trim())
            .trim()
            .to_string()
    }
}

/// Decode the sensor values of a camera raw file.
pub fn read_sensor(file: Vec<u8>) -> Result<Sensor, String> {
    let params = RawDecodeParams::default();
    let source = RawSource::new_from_shared_vec(Arc::new(file));
    let decoder = rawler::get_decoder(&source).map_err(|error| error.to_string())?;
    let metadata = decoder.raw_metadata(&source, &params).ok();
    let image = decoder
        .raw_image(&source, &params, false)
        .map_err(|error| error.to_string())?;
    drop(decoder);
    drop(source);
    prepare(image, metadata.as_ref())
}

fn prepare(mut image: RawImage, metadata: Option<&RawMetadata>) -> Result<Sensor, String> {
    let (width, height, channels) = (image.width, image.height, image.cpp);
    let count = width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(channels))
        .filter(|&count| count > 0 && count <= MAX_SAMPLES)
        .ok_or("The photo has an impossible size")?;
    if channels != 1 && channels != 3 {
        return Err(format!(
            "Photos with {channels} values per pixel are not supported"
        ));
    }
    let orientation = metadata
        .and_then(|m| m.exif.orientation)
        .map_or(image.orientation, Orientation::from_u16);
    let area = [image.crop_area, image.active_area]
        .into_iter()
        .flatten()
        .map(|r| [r.p.x, r.p.y, r.d.w, r.d.h])
        .find(|&[x, y, w, h]| {
            w > 0
                && h > 0
                && x.checked_add(w).is_some_and(|end| end <= width)
                && y.checked_add(h).is_some_and(|end| end <= height)
        })
        .unwrap_or([0, 0, width, height]);
    let shape = Shape {
        width,
        channels,
        area,
        orientation,
    };

    let mut sensor = Sensor {
        channels,
        make: std::mem::take(&mut image.clean_make),
        model: std::mem::take(&mut image.clean_model),
        black: average(&image.blacklevel.as_vec()),
        white: image
            .whitelevel
            .as_vec()
            .into_iter()
            .fold(f32::INFINITY, f32::min),
        gains: [1.0; 3],
        exposure: 1.0,
        fields: metadata.map(fields).unwrap_or_default(),
        ..Sensor::default()
    };
    (sensor.width, sensor.height) = shape.size();

    if let RawPhotometricInterpretation::Cfa(config) = &image.photometric {
        if channels == 1 {
            let cfa = &config.cfa;
            let colour = |x: usize, y: usize| {
                let [x, y] = shape.like(x, y);
                cfa.color_at(y, x)
            };
            sensor.pattern = Some(mosaic(colour).ok_or_else(|| {
                format!("The colour filter layout {} is not supported", cfa.name)
            })?);
        }
    }
    if sensor.pattern.is_some() || channels == 3 {
        let colours = daylight_matrix(&image).as_ref().and_then(camera_to_srgb);
        sensor.matrix = colours.map(|(matrix, _)| matrix);
        sensor.gains = balance(image.wb_coeffs, colours.map(|(_, daylight)| daylight));
    }

    let short = || "The photo ends before its last row".to_string();
    match std::mem::replace(&mut image.data, RawImageData::Integer(Vec::new())) {
        RawImageData::Integer(data) if data.len() >= count => {
            sensor.bits = 16;
            sensor.samples = shape.cut(data);
        }
        RawImageData::Float(data) if data.len() >= count => {
            sensor.bits = 32;
            sensor.floats = shape.cut(data);
        }
        _ => return Err(short()),
    }
    if sensor.white > sensor.black && sensor.white < 65_536.0 && sensor.bits == 16 {
        sensor.bits = (1..=16)
            .find(|bits| sensor.white < (1u32 << bits) as f32)
            .unwrap_or(16);
    }
    if sensor.pattern.is_some() || channels == 3 {
        sensor.exposure = if sensor.floats.is_empty() {
            exposure(&sensor, |i| f32::from(sensor.samples[i]))
        } else {
            exposure(&sensor, |i| sensor.floats[i])
        };
    }
    if channels == 3 {
        develop(&mut sensor);
    }
    Ok(sensor)
}

fn average(values: &[f32]) -> f32 {
    if values.is_empty() {
        0.0
    } else {
        values.iter().sum::<f32>() / values.len() as f32
    }
}

/// Which of the viewer's patterns `colour` is, and from where in it.
fn mosaic(colour: impl Fn(usize, usize) -> usize) -> Option<Mosaic> {
    // 12 is a multiple of every period.
    let same = |name: &str, dx: usize, dy: usize| {
        let pattern = pattern_from_name(name);
        let p = pattern.period;
        (0..12).all(|y| {
            (0..12)
                .all(|x| usize::from(pattern.grid[(y + dy) % p * p + (x + dx) % p]) == colour(x, y))
        })
    };
    PATTERNS.iter().find_map(|&name| {
        // The four 2x2 names are the four offsets of one layout.
        let offsets = match pattern_from_name(name).period {
            2 => 1,
            period => period,
        };
        (0..offsets * offsets)
            .map(|i| (i % offsets, i / offsets))
            .find(|&(dx, dy)| same(name, dx, dy))
            .map(|(offset_x, offset_y)| Mosaic {
                name,
                offset_x,
                offset_y,
            })
    })
}

/// XYZ to camera colours in daylight.
fn daylight_matrix(image: &RawImage) -> Option<Matrix> {
    let (illuminant, flat) = image.color_matrix_find_first([
        Illuminant::D65,
        Illuminant::D55,
        Illuminant::D50,
        Illuminant::D75,
        Illuminant::Daylight,
        Illuminant::Flash,
        Illuminant::C,
        Illuminant::B,
        Illuminant::A,
    ])?;
    let matrix = transform_1d::<3, 3>(&flat)?;
    Some(match illuminant {
        Illuminant::D65 => matrix,
        // rawler has no white point for these two; they are close to D55.
        Illuminant::Daylight | Illuminant::Flash => {
            adapt_bradford(&Illuminant::D55, &Illuminant::D65, &matrix)
        }
        other => adapt_bradford(&other, &Illuminant::D65, &matrix),
    })
}

/// The camera's white balance, or daylight's when it noted none. The smallest
/// factor is 1, so that overexposed areas stay white.
fn balance(camera: [f32; 4], daylight: Option<[f32; 3]>) -> [f32; 3] {
    // No light needs factors as far apart as 16; such a balance was misread.
    let usable = |gains: &[f32; 3]| {
        let most = gains.iter().fold(0.0, |a: f32, &b| a.max(b));
        most.is_finite() && gains.iter().all(|&g| g > 1e-6 && g * 16.0 > most)
    };
    let gains = Some([camera[0], camera[1], camera[2]])
        .filter(usable)
        .or(daylight.filter(usable))
        .unwrap_or([1.0; 3]);
    let least = gains.into_iter().fold(f32::INFINITY, f32::min);
    gains.map(|gain| gain / least)
}

/// The factor that brings 99 of 100 values to at most white. Cameras expose
/// for the highlights, so most photos are far too dark without one.
fn exposure(sensor: &Sensor, sample: impl Fn(usize) -> f32) -> f32 {
    const BINS: usize = 4096;
    let range = sensor.white - sensor.black;
    if range <= 0.0 || !range.is_finite() {
        return 1.0;
    }
    let pattern = sensor
        .pattern
        .as_ref()
        .map(|mosaic| (mosaic, pattern_from_name(mosaic.name)));
    let mut histogram = [0u32; BINS + 1];
    let mut total = 0u32;
    // Both steps are odd, so every colour of the mosaic is met equally often.
    let step = (((sensor.width * sensor.height) as f64 / 1e6).sqrt() as usize) | 1;
    for y in (0..sensor.height).step_by(step) {
        for x in (0..sensor.width).step_by(step) {
            for c in 0..sensor.channels {
                let colour = pattern.as_ref().map_or(c, |(mosaic, pattern)| {
                    let p = pattern.period;
                    usize::from(
                        pattern.grid[(y + mosaic.offset_y) % p * p + (x + mosaic.offset_x) % p],
                    )
                });
                let value = sample((y * sensor.width + x) * sensor.channels + c);
                let value = (value - sensor.black) / range * sensor.gains[colour];
                histogram[(value.clamp(0.0, 1.0) * BINS as f32) as usize] += 1;
                total += 1;
            }
        }
    }
    let mut above = 0;
    let bin = (0..=BINS)
        .rev()
        .find(|&bin| {
            above += histogram[bin];
            above > total / 100
        })
        .unwrap_or(BINS);
    (BINS as f32 / (bin as f32 + 1.0)).clamp(1.0, 16.0)
}

/// Finished colours for photos without a mosaic (small raw formats, linear
/// DNG), as 16-bit sRGB.
fn develop(sensor: &mut Sensor) {
    let range = sensor.white - sensor.black;
    let scale = if range > 0.0 {
        sensor.exposure / range
    } else {
        1.0 / 65_535.0
    };
    let gains = sensor.gains.map(|gain| gain * scale);
    let matrix =
        sensor
            .matrix
            .take()
            .unwrap_or([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]);
    let curve: Vec<u16> = (0..=65_535u16)
        .map(|v| (encode(f32::from(v) / 65_535.0) * 65_535.0 + 0.5) as u16)
        .collect();
    let black = sensor.black;
    let finish = |pixel: [f32; 3]| {
        let camera: [f32; 3] =
            std::array::from_fn(|c| ((pixel[c] - black) * gains[c]).clamp(0.0, 1.0));
        matrix.map(|row| {
            let linear: f32 = row.iter().zip(camera).map(|(m, v)| m * v).sum();
            curve[(linear.clamp(0.0, 1.0) * 65_535.0 + 0.5) as usize]
        })
    };
    if sensor.floats.is_empty() {
        for pixel in sensor.samples.as_chunks_mut::<3>().0 {
            *pixel = finish(pixel.map(f32::from));
        }
    } else {
        let floats = std::mem::take(&mut sensor.floats);
        sensor.samples = floats
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|&pixel| finish(pixel))
            .collect();
    }
    sensor.developed = true;
    sensor.black = 0.0;
    sensor.white = 65_535.0;
    sensor.gains = [1.0; 3];
    sensor.exposure = 1.0;
    sensor.bits = 16;
}

/// The picture's place in the stored values.
struct Shape {
    /// Stored pixels per row.
    width: usize,
    channels: usize,
    /// x, y, width and height.
    area: [usize; 4],
    orientation: Orientation,
}

impl Shape {
    fn flips(&self) -> (bool, bool, bool) {
        // (transpose, flip horizontally, flip vertically) of the upright picture.
        match self.orientation {
            Orientation::Normal | Orientation::Unknown => (false, false, false),
            Orientation::HorizontalFlip => (false, true, false),
            Orientation::Rotate180 => (false, true, true),
            Orientation::VerticalFlip => (false, false, true),
            Orientation::Transpose => (true, false, false),
            Orientation::Rotate90 => (true, true, false),
            Orientation::Transverse => (true, true, true),
            Orientation::Rotate270 => (true, false, true),
        }
    }

    /// Of the upright picture.
    fn size(&self) -> (usize, usize) {
        let [_, _, w, h] = self.area;
        if self.flips().0 {
            (h, w)
        } else {
            (w, h)
        }
    }

    /// A stored pixel of the same colour as `x`, `y` (below 12) of the upright
    /// picture, which may be smaller than that.
    fn like(&self, x: usize, y: usize) -> [usize; 2] {
        let (transpose, flip_x, flip_y) = self.flips();
        let (w, h) = self.size();
        // Every layout repeats after 48 pixels.
        let x = if flip_x { w + 47 - x } else { x };
        let y = if flip_y { h + 47 - y } else { y };
        let [left, top, ..] = self.area;
        if transpose {
            [left + y, top + x]
        } else {
            [left + x, top + y]
        }
    }

    /// The picture alone, upright.
    fn cut<T: Copy + Default>(&self, mut data: Vec<T>) -> Vec<T> {
        let [left, top, w, h] = self.area;
        let n = self.channels;
        let (transpose, flip_x, flip_y) = self.flips();
        let row = self.width * n;
        if !transpose {
            // In place: every row moves towards the start.
            for y in 0..h {
                let from = (top + y) * row + left * n;
                data.copy_within(from..from + w * n, y * w * n);
            }
            data.truncate(w * h * n);
            if flip_x && flip_y && n == 1 {
                data.reverse();
            } else {
                if flip_x {
                    for line in data.chunks_exact_mut(w * n) {
                        for x in 0..w / 2 {
                            for c in 0..n {
                                line.swap(x * n + c, (w - 1 - x) * n + c);
                            }
                        }
                    }
                }
                if flip_y {
                    for y in 0..h / 2 {
                        let (above, below) = data.split_at_mut((h - 1 - y) * w * n);
                        above[y * w * n..(y + 1) * w * n].swap_with_slice(&mut below[..w * n]);
                    }
                }
            }
            data.shrink_to_fit();
            return data;
        }
        // Blocks that fit the cache; one pixel per stored row is slow otherwise.
        const BLOCK: usize = 64;
        let mut out = vec![T::default(); w * h * n];
        for block_y in (0..w).step_by(BLOCK) {
            for block_x in (0..h).step_by(BLOCK) {
                for y in block_y..(block_y + BLOCK).min(w) {
                    let stored_x = left + if flip_y { w - 1 - y } else { y };
                    for x in block_x..(block_x + BLOCK).min(h) {
                        let stored_y = top + if flip_x { h - 1 - x } else { x };
                        let from = stored_y * row + stored_x * n;
                        let to = (y * h + x) * n;
                        out[to..to + n].copy_from_slice(&data[from..from + n]);
                    }
                }
            }
        }
        out
    }
}

/// How the photo was taken, for the metadata panel.
fn fields(metadata: &RawMetadata) -> Vec<(&'static str, String)> {
    let exif = &metadata.exif;
    let ratio = |n: u32, d: u32| (n > 0 && d > 0).then(|| f64::from(n) / f64::from(d));
    let short = |value: f64| format!("{}", (value * 100.0).round() / 100.0);
    let mut out = Vec::new();
    let mut add = |name, value: Option<String>| {
        if let Some(value) = value.filter(|value| !value.trim().is_empty()) {
            out.push((name, value.trim().to_string()));
        }
    };
    add("Lens", exif.lens_model.clone());
    add(
        "Exposure time",
        exif.exposure_time
            .as_ref()
            .and_then(|t| ratio(t.n, t.d))
            .map(|t| {
                if t < 0.3 {
                    format!("1/{} s", (1.0 / t).round())
                } else {
                    format!("{} s", short(t))
                }
            }),
    );
    add(
        "Aperture",
        exif.fnumber
            .as_ref()
            .and_then(|f| ratio(f.n, f.d))
            .map(|f| format!("f/{}", short(f))),
    );
    add(
        "ISO",
        exif.iso_speed_ratings
            .map(u32::from)
            .filter(|&iso| iso != 65_535)
            .or(exif.iso_speed)
            .map(|iso| iso.to_string()),
    );
    add(
        "Focal length",
        exif.focal_length
            .as_ref()
            .and_then(|f| ratio(f.n, f.d))
            .map(|f| format!("{} mm", short(f))),
    );
    add("Taken", exif.date_time_original.clone());
    out
}

#[cfg(test)]
mod tests {
    use super::balance;
    use rawler::decompressors::ljpeg::LjpegDecompressor;

    #[test]
    fn a_misread_white_balance_gives_way_to_daylight() {
        let daylight = Some([1.8, 1.0, 1.7]);
        assert_eq!(balance([2.0, 1.0, 172.0, 1.0], daylight), [1.8, 1.0, 1.7]);
        assert_eq!(balance([2.0, 1.0, 1.5, 1.0], daylight), [2.0, 1.0, 1.5]);
        assert_eq!(balance([f32::NAN; 4], None), [1.0; 3]);
    }

    #[test]
    fn prediction_starts_afresh_after_a_restart_marker() {
        // 2 x 2 pixels of 12 bits; code 0 is "no change", code 10 one bit of it.
        let mut file = vec![0xff, 0xd8, 0xff, 0xc3, 0, 11, 12, 0, 2, 0, 2, 1, 0, 0x11, 0];
        file.extend([0xff, 0xc4, 0, 21, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        file.extend([0, 0, 0, 0, 0, 0, 1, 0xff, 0xdd, 0, 4, 0, 2]);
        file.extend([0xff, 0xda, 0, 8, 1, 0, 0, 1, 0, 0]);
        // +1 and 0; after the marker 0 and +1.
        file.extend([0b1010_1111, 0xff, 0xd0, 0b0101_1111, 0xff, 0xd9]);
        let mut out = [0u16; 4];
        LjpegDecompressor::new(&file)
            .and_then(|d| d.decode(&mut out, 0, 2, 2, 2, false))
            .unwrap();
        assert_eq!(out, [2049, 2049, 2048, 2049]);
    }
}
