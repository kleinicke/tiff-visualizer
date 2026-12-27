use crate::DecodeError;
use crate::PngResult;
use std::io::{BufRead, Cursor, Seek};

/// The frame buffer size, which png reports as `None` when it overflows usize.
pub(crate) fn output_buffer_size<R: BufRead + Seek>(
    reader: &png::Reader<R>,
) -> Result<usize, DecodeError> {
    reader
        .output_buffer_size()
        .ok_or_else(|| DecodeError::new("PNG frame is too large for this platform"))
}

pub(crate) fn decode_png16_impl(data: &[u8]) -> Result<PngResult, DecodeError> {
    let start_time = crate::time::now_ms();
    let cursor = Cursor::new(data);
    let limits = png::Limits {
        bytes: 512 * 1024 * 1024,
    };
    let decoder = png::Decoder::new_with_limits(cursor, limits);
    let mut reader = decoder
        .read_info()
        .map_err(|e| DecodeError::new(format!("Failed to read PNG info: {}", e)))?;
    let read_info_time = crate::time::now_ms() - start_time;

    if reader.output_color_type().1 != png::BitDepth::Sixteen {
        return Err(DecodeError::new(
            "Rust PNG fast path only supports 16-bit PNG output",
        ));
    }

    // Decode directly into the final aligned storage. A 5120 x 5120 RGB16
    // image would otherwise keep a second 150 MiB frame alive for conversion.
    let decode_start = crate::time::now_ms();
    let mut values = vec![0u16; output_buffer_size(&reader)? / 2];
    let byte_len = std::mem::size_of_val(values.as_slice());
    // SAFETY: u16 has no padding or invalid bit patterns. The exclusive
    // byte view has the same extent as the allocation and lower alignment.
    let raw = unsafe { std::slice::from_raw_parts_mut(values.as_mut_ptr().cast::<u8>(), byte_len) };
    let info = reader
        .next_frame(raw)
        .map_err(|e| DecodeError::new(format!("Failed to decode PNG frame: {}", e)))?;
    let decode_time = crate::time::now_ms() - decode_start;

    let channels = match info.color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::Rgb => 3,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => {
            return Err(DecodeError::new(
                "Rust PNG fast path does not support indexed 16-bit PNG",
            ))
        }
    };

    let expected_values = (info.width as usize)
        .checked_mul(info.height as usize)
        .and_then(|v| v.checked_mul(channels as usize))
        .ok_or_else(|| DecodeError::new("PNG dimensions overflow"))?;
    if expected_values > values.len() || info.buffer_size() / 2 < expected_values {
        return Err(DecodeError::new(
            "PNG decoded byte count is smaller than expected",
        ));
    }

    let convert_start = crate::time::now_ms();
    values.truncate(expected_values);
    for value in &mut values {
        *value = u16::from_be(*value);
    }
    let (values, channels, color_type) = apply_transparency_key(
        values,
        channels,
        info.color_type,
        reader.info().trns.as_deref(),
        u16::MAX,
    );
    let convert_time = crate::time::now_ms() - convert_start;
    let total_time = crate::time::now_ms() - start_time;

    Ok(PngResult {
        width: info.width,
        height: info.height,
        channels,
        bit_depth: 16,
        color_type: png_color_type_to_u32(color_type),
        data_u16: values,
        timing_read_info_ms: read_info_time,
        timing_decode_ms: decode_time,
        timing_convert_ms: convert_time,
        timing_total_ms: total_time,
    })
}

/// The shape and samples per row of a PNG that [`decode_png16_bands`] can
/// stream with the result of [`decode_png16_impl`], else `None`.
fn streamable_png16_shape<R: BufRead + Seek>(
    reader: &png::Reader<R>,
) -> Option<(Png16Shape, usize)> {
    let (color_type, depth) = reader.output_color_type();
    let info = reader.info();
    let channels: u32 = match color_type {
        png::ColorType::Grayscale => 1,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        png::ColorType::Indexed => return None,
    };
    if depth != png::BitDepth::Sixteen
        || info.interlaced
        || info.animation_control.is_some()
        || info.trns.is_some()
    {
        return None;
    }
    let line = (info.width as usize).checked_mul(channels as usize)?;
    if reader.output_line_size(info.width) != line.checked_mul(2) {
        return None;
    }
    Some((
        Png16Shape {
            width: info.width,
            height: info.height,
            channels,
            color_type: png_color_type_to_u32(color_type),
        },
        line,
    ))
}

/// Shape of a PNG that [`decode_png16_bands`] streams.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Png16Shape {
    pub width: u32,
    pub height: u32,
    pub channels: u32,
    pub color_type: u32,
}

/// The samples [`decode_png16_impl`] returns, delivered a band of rows at a
/// time (about `band_bytes` each), so a caller outside this heap (a WebAssembly host) can move each band
/// out while it decodes instead of holding the whole image here and copying
/// it out afterwards. `start` receives the shape before the first band; each
/// `band` call gets the index of its first row and native-endian samples.
///
/// Returns `Ok(false)` without calling either closure for a PNG this cannot
/// stream identically (not 16-bit, indexed, interlaced, animated, or with a
/// `tRNS` key that adds an alpha channel): decode those with
/// [`decode_png16_impl`].
///
/// # Errors
///
/// The errors of [`decode_png16_impl`] for a malformed or truncated stream,
/// and any error a closure returns. Bands already delivered are then invalid.
pub fn decode_png16_bands(
    data: &[u8],
    band_bytes: usize,
    start: impl FnOnce(Png16Shape) -> Result<(), DecodeError>,
    mut band: impl FnMut(usize, &[u16]) -> Result<(), DecodeError>,
) -> Result<bool, DecodeError> {
    let limits = png::Limits {
        bytes: 512 * 1024 * 1024,
    };
    let mut reader = png::Decoder::new_with_limits(Cursor::new(data), limits)
        .read_info()
        .map_err(|e| DecodeError::new(format!("Failed to read PNG info: {e}")))?;
    let Some((shape, line)) = streamable_png16_shape(&reader) else {
        return Ok(false);
    };
    // Validates the frame size against the platform, as the whole decode does.
    output_buffer_size(&reader)?;
    let rows = shape.height as usize;
    let band_rows = (band_bytes / (line * 2).max(1)).clamp(1, rows.max(1));
    start(shape)?;
    let mut values = vec![0u16; band_rows * line];
    let mut first = 0;
    while first < rows {
        let count = band_rows.min(rows - first);
        let samples = &mut values[..count * line];
        // SAFETY: u16 has no padding or invalid bit patterns, and the byte
        // view covers exactly the same allocation with lower alignment.
        let bytes = unsafe {
            std::slice::from_raw_parts_mut(samples.as_mut_ptr().cast::<u8>(), count * line * 2)
        };
        for row in bytes.chunks_exact_mut(line * 2) {
            if reader
                .read_row(row)
                .map_err(|e| DecodeError::new(format!("Failed to decode PNG frame: {e}")))?
                .is_none()
            {
                return Err(DecodeError::new(
                    "PNG decoded byte count is smaller than expected",
                ));
            }
        }
        for value in samples.iter_mut() {
            *value = u16::from_be(*value);
        }
        band(first, samples)?;
        first += count;
    }
    // Every row is read, so this only finishes the image data, as the whole
    // frame decode does after its last row.
    reader
        .read_row(&mut vec![0; line * 2])
        .map_err(|e| DecodeError::new(format!("Failed to decode PNG frame: {e}")))?;
    Ok(true)
}

/// Stored samples of an 8- or 16-bit greyscale/RGB(A) PNG, 8-bit ones
/// widened into the same u16 carrier with `bit_depth` 8. For files a browser
/// decode would colour-manage (gAMA, cHRM, iCCP): no transfer is applied here.
pub(crate) fn decode_png_samples_impl(data: &[u8]) -> Result<PngResult, DecodeError> {
    let start_time = crate::time::now_ms();
    let limits = png::Limits {
        bytes: 512 * 1024 * 1024,
    };
    let mut reader = png::Decoder::new_with_limits(Cursor::new(data), limits)
        .read_info()
        .map_err(|e| DecodeError::new(format!("Failed to read PNG info: {}", e)))?;
    let (color_type, depth) = reader.output_color_type();
    if depth == png::BitDepth::Sixteen {
        return decode_png16_impl(data);
    }
    let channels = match (color_type, depth) {
        (png::ColorType::Grayscale, png::BitDepth::Eight) => 1,
        (png::ColorType::Rgb, png::BitDepth::Eight) => 3,
        (png::ColorType::GrayscaleAlpha, png::BitDepth::Eight) => 2,
        (png::ColorType::Rgba, png::BitDepth::Eight) => 4,
        _ => {
            return Err(DecodeError::new(
                "Rust PNG sample path supports 8- and 16-bit greyscale or RGB(A) only",
            ))
        }
    };
    let read_info_time = crate::time::now_ms() - start_time;
    let decode_start = crate::time::now_ms();
    let mut raw = vec![0u8; output_buffer_size(&reader)?];
    let info = reader
        .next_frame(&mut raw)
        .map_err(|e| DecodeError::new(format!("Failed to decode PNG frame: {}", e)))?;
    let decode_time = crate::time::now_ms() - decode_start;
    let expected_values = (info.width as usize)
        .checked_mul(info.height as usize)
        .and_then(|v| v.checked_mul(channels as usize))
        .ok_or_else(|| DecodeError::new("PNG dimensions overflow"))?;
    let samples = raw
        .get(..expected_values)
        .ok_or_else(|| DecodeError::new("PNG decoded byte count is smaller than expected"))?;
    let convert_start = crate::time::now_ms();
    let values: Vec<u16> = samples.iter().map(|&v| u16::from(v)).collect();
    let (values, channels, color_type) = apply_transparency_key(
        values,
        channels,
        info.color_type,
        reader.info().trns.as_deref(),
        255,
    );
    let convert_time = crate::time::now_ms() - convert_start;
    Ok(PngResult {
        width: info.width,
        height: info.height,
        channels,
        bit_depth: 8,
        color_type: png_color_type_to_u32(color_type),
        data_u16: values,
        timing_read_info_ms: read_info_time,
        timing_decode_ms: decode_time,
        timing_convert_ms: convert_time,
        timing_total_ms: crate::time::now_ms() - start_time,
    })
}

/// A greyscale or RGB PNG's `tRNS` chunk names one sample value (one per
/// channel) that is fully transparent. Browsers honour it, so
/// the stored samples gain the alpha channel it implies: 0 for the keyed
/// value, `opaque` elsewhere. Other colour types pass through unchanged.
fn apply_transparency_key(
    values: Vec<u16>,
    channels: u32,
    color_type: png::ColorType,
    trns: Option<&[u8]>,
    opaque: u16,
) -> (Vec<u16>, u32, png::ColorType) {
    let (Some(trns), Some(expanded)) = (
        trns,
        match color_type {
            png::ColorType::Grayscale => Some(png::ColorType::GrayscaleAlpha),
            png::ColorType::Rgb => Some(png::ColorType::Rgba),
            _ => None,
        },
    ) else {
        return (values, channels, color_type);
    };
    let width = channels as usize;
    // The png crate keeps two big-endian bytes per channel for 16-bit
    // images and narrows the key to one byte per channel below that.
    let key: Vec<u16> = if opaque == u16::MAX {
        trns.as_chunks::<2>()
            .0
            .iter()
            .take(width)
            .map(|&pair| u16::from_be_bytes(pair))
            .collect()
    } else {
        trns.iter().take(width).map(|&v| u16::from(v)).collect()
    };
    if key.len() != width {
        return (values, channels, color_type);
    }
    let mut out = Vec::with_capacity(values.len() / width * (width + 1));
    for pixel in values.chunks_exact(width) {
        out.extend_from_slice(pixel);
        out.push(if pixel == key.as_slice() { 0 } else { opaque });
    }
    (out, channels + 1, expanded)
}

fn png_color_type_to_u32(color_type: png::ColorType) -> u32 {
    match color_type {
        png::ColorType::Grayscale => 0,
        png::ColorType::Rgb => 2,
        png::ColorType::Indexed => 3,
        png::ColorType::GrayscaleAlpha => 4,
        png::ColorType::Rgba => 6,
    }
}

/// Packed grayscale retains its source domain. Palette entries are RGB(A) bytes.
pub struct LowBitPng {
    pub width: u32,
    pub height: u32,
    pub bit_depth: u32,
    pub color_type: u32,
    pub data: Vec<u8>,
}

/// Decode 1-, 2- and 4-bit PNGs, including padded rows and Adam7 passes.
///
/// # Errors
/// Returns an error for invalid PNGs and other bit depths.
pub fn decode_png_low(data: &[u8]) -> Result<LowBitPng, DecodeError> {
    let limits = png::Limits {
        bytes: 512 * 1024 * 1024,
    };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(data), limits);
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder
        .read_info()
        .map_err(|e| DecodeError::new(format!("Failed to read PNG info: {e}")))?;
    let depth = reader.info().bit_depth as u32;
    if !matches!(depth, 1 | 2 | 4) {
        return Err(DecodeError::new("Expected a packed PNG"));
    }
    let gray = reader.info().color_type == png::ColorType::Grayscale;
    let mut samples = vec![0; output_buffer_size(&reader)?];
    let frame = reader
        .next_frame(&mut samples)
        .map_err(|e| DecodeError::new(format!("Failed to decode PNG frame: {e}")))?;
    samples.truncate(frame.buffer_size());
    if gray {
        // EXPAND scales grayscale to 0..255 and adds binary alpha for tRNS.
        // Every possible value is an exact multiple of 255, 85 or 17.
        let step = 255 / ((1u8 << depth) - 1);
        for sample in &mut samples {
            *sample /= step;
        }
    }
    Ok(LowBitPng {
        width: frame.width,
        height: frame.height,
        bit_depth: if gray { depth } else { 8 },
        color_type: png_color_type_to_u32(frame.color_type),
        data: samples,
    })
}

/// An 8-bit RGBA picture.
pub struct PngRgba8 {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// Decode a PNG to 8-bit RGBA exactly as UPNG's `toRGBA8` (the layered
/// document decoders' PNG reader) does: 16-bit samples keep their high byte,
/// palettes and `tRNS` expand to RGBA, transparency matches the full-depth
/// value. Grayscale below 8 bits (where UPNG ignores row padding),
/// interlaced images below 8 bits (UPNG misplaces 1-bit Adam7 pixels) and
/// animated PNGs are errors, and stay with UPNG.
pub(crate) fn decode_png_rgba8_impl(data: &[u8]) -> Result<PngRgba8, DecodeError> {
    let limits = png::Limits {
        bytes: 768 * 1024 * 1024,
    };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(data), limits);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| DecodeError::new(format!("Failed to read PNG info: {e}")))?;
    let info = reader.info();
    if info.animation_control.is_some() {
        return Err(DecodeError::new("Animated PNGs are left to UPNG"));
    }
    if (info.color_type == png::ColorType::Grayscale || info.interlaced)
        && (info.bit_depth as u8) < 8
    {
        return Err(DecodeError::new(
            "Grayscale or interlaced below 8 bits is left to UPNG",
        ));
    }
    let mut raw = vec![0u8; output_buffer_size(&reader)?];
    let frame = reader
        .next_frame(&mut raw)
        .map_err(|e| DecodeError::new(format!("Failed to decode PNG frame: {e}")))?;
    if frame.bit_depth != png::BitDepth::Eight {
        return Err(DecodeError::new("PNG did not expand to 8 bits"));
    }
    let pixels = (frame.width as usize)
        .checked_mul(frame.height as usize)
        .ok_or_else(|| DecodeError::new("PNG dimensions overflow"))?;
    let mut out = vec![0u8; pixels * 4];
    let take = |channels: usize| -> Result<&[u8], DecodeError> {
        raw.get(..pixels * channels)
            .ok_or_else(|| DecodeError::new("PNG decoded fewer bytes than expected"))
    };
    match frame.color_type {
        png::ColorType::Rgba => out.copy_from_slice(take(4)?),
        png::ColorType::Rgb => {
            for (pixel, rgb) in out
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(take(3)?.as_chunks::<3>().0)
            {
                pixel[..3].copy_from_slice(rgb);
                pixel[3] = 255;
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for (pixel, ga) in out
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(take(2)?.as_chunks::<2>().0)
            {
                pixel.copy_from_slice(&[ga[0], ga[0], ga[0], ga[1]]);
            }
        }
        png::ColorType::Grayscale => {
            for (pixel, &gray) in out.as_chunks_mut::<4>().0.iter_mut().zip(take(1)?) {
                pixel.copy_from_slice(&[gray, gray, gray, 255]);
            }
        }
        png::ColorType::Indexed => {
            return Err(DecodeError::new("PNG palette did not expand"));
        }
    }
    Ok(PngRgba8 {
        width: frame.width,
        height: frame.height,
        data: out,
    })
}

#[cfg(test)]
mod sample_tests {
    use super::decode_png_samples_impl;

    fn encode(color: png::ColorType, depth: png::BitDepth, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, 2, 2);
            encoder.set_color(color);
            encoder.set_depth(depth);
            encoder.set_source_gamma(png::ScaledFloat::new(1.0));
            encoder
                .write_header()
                .unwrap()
                .write_image_data(data)
                .unwrap();
        }
        out
    }

    #[test]
    fn eight_bit_samples_are_stored_values() {
        let png = encode(
            png::ColorType::GrayscaleAlpha,
            png::BitDepth::Eight,
            &[1, 128, 2, 255, 3, 0, 4, 9],
        );
        let mut result = decode_png_samples_impl(&png).unwrap();
        assert_eq!((result.channels, result.bit_depth), (2, 8));
        assert_eq!(result.take_data_as_u16(), vec![1, 128, 2, 255, 3, 0, 4, 9]);

        let wide = encode(
            png::ColorType::Grayscale,
            png::BitDepth::Sixteen,
            &[0, 1, 1, 0, 255, 255, 0, 2],
        );
        let mut result = decode_png_samples_impl(&wide).unwrap();
        assert_eq!(result.bit_depth, 16);
        assert_eq!(result.take_data_as_u16(), vec![1, 256, 65535, 2]);
    }

    fn encode_keyed(
        color: png::ColorType,
        depth: png::BitDepth,
        key: &[u8],
        data: &[u8],
    ) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, 2, 2);
            encoder.set_color(color);
            encoder.set_depth(depth);
            encoder.set_source_gamma(png::ScaledFloat::new(1.0));
            encoder.set_trns(key.to_vec());
            encoder
                .write_header()
                .unwrap()
                .write_image_data(data)
                .unwrap();
        }
        out
    }

    #[test]
    fn a_transparency_key_becomes_an_alpha_channel() {
        let gray16 = encode_keyed(
            png::ColorType::Grayscale,
            png::BitDepth::Sixteen,
            &[1, 0],
            &[0, 1, 1, 0, 255, 255, 1, 0],
        );
        let mut result = decode_png_samples_impl(&gray16).unwrap();
        assert_eq!((result.channels, result.color_type), (2, 4));
        assert_eq!(
            result.take_data_as_u16(),
            vec![1, 65535, 256, 0, 65535, 65535, 256, 0]
        );

        let rgb8 = encode_keyed(
            png::ColorType::Rgb,
            png::BitDepth::Eight,
            &[0, 1, 0, 2, 0, 3],
            &[1, 2, 3, 1, 2, 4, 9, 9, 9, 1, 2, 3],
        );
        let mut result = decode_png_samples_impl(&rgb8).unwrap();
        assert_eq!(
            (result.channels, result.color_type, result.bit_depth),
            (4, 6, 8)
        );
        assert_eq!(
            result.take_data_as_u16(),
            vec![1, 2, 3, 0, 1, 2, 4, 255, 9, 9, 9, 255, 1, 2, 3, 0]
        );

        // Without a key the samples and colour type are as stored.
        let plain = encode(
            png::ColorType::Rgb,
            png::BitDepth::Eight,
            &[1, 2, 3, 1, 2, 4, 9, 9, 9, 1, 2, 3],
        );
        assert_eq!(decode_png_samples_impl(&plain).unwrap().channels, 3);
    }
}

#[cfg(test)]
mod band_tests {
    use super::{decode_png16_bands, decode_png16_impl, Png16Shape};

    fn encode(width: u32, height: u32, color: png::ColorType, trns: bool) -> Vec<u8> {
        let samples = width as usize * height as usize * color.samples() * 2;
        let data: Vec<u8> = (0..samples)
            .map(|i| u8::try_from((i * 37 + i / 7) % 251).unwrap())
            .collect();
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(color);
            encoder.set_depth(png::BitDepth::Sixteen);
            if trns {
                encoder.set_trns(vec![0, 37, 0, 74, 0, 111]);
            }
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&data)
                .unwrap();
        }
        out
    }

    fn bands(png: &[u8], band_bytes: usize) -> Option<(Png16Shape, Vec<u16>, usize)> {
        let shape = std::cell::Cell::new(None::<Png16Shape>);
        let mut values = Vec::new();
        let mut calls = 0;
        let streamed = decode_png16_bands(
            png,
            band_bytes,
            |found| {
                shape.set(Some(found));
                Ok(())
            },
            |first, samples| {
                let found = shape.get().unwrap();
                assert_eq!(
                    first * found.width as usize * found.channels as usize,
                    values.len()
                );
                values.extend_from_slice(samples);
                calls += 1;
                Ok(())
            },
        )
        .unwrap();
        streamed.then(|| (shape.get().unwrap(), values, calls))
    }

    #[test]
    fn bands_equal_the_whole_frame_decode() {
        for color in [
            png::ColorType::Grayscale,
            png::ColorType::GrayscaleAlpha,
            png::ColorType::Rgb,
            png::ColorType::Rgba,
        ] {
            for (width, height) in [(1, 1), (7, 5), (33, 17)] {
                let png = encode(width, height, color, false);
                let whole = decode_png16_impl(&png).unwrap();
                for band_bytes in [0, 1, 40, 1 << 20] {
                    let (shape, values, calls) = bands(&png, band_bytes).unwrap();
                    assert_eq!(
                        (shape.width, shape.height, shape.channels, shape.color_type),
                        (whole.width, whole.height, whole.channels, whole.color_type)
                    );
                    assert_eq!(values, whole.data_u16);
                    if band_bytes <= 1 {
                        assert_eq!(calls, height as usize);
                    }
                }
            }
        }
    }

    #[test]
    fn keyed_and_truncated_images_are_not_streamed() {
        assert!(bands(&encode(3, 3, png::ColorType::Rgb, true), 1 << 20).is_none());
        let png = encode(9, 9, png::ColorType::Grayscale, false);
        let cut = &png[..png.len() - 40];
        assert!(decode_png16_impl(cut).is_err());
        let error = decode_png16_bands(cut, 1 << 20, |_| Ok(()), |_, _| Ok(()));
        assert!(error.is_err());
    }
}
