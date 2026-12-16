//! Standalone JPEG 2000 files (`.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`).
//!
//! The codestream is the same one TIFF carries under compression 34712 (and
//! the Aperio codes 33003/33004/33005), so the decoding is
//! `dicom_toolkit_jpeg2000`'s; what this module adds is the mapping from a
//! bare file onto the decoded-array shape every other self-describing format
//! produces.
//!
//! This exists mainly for remote sensing. Every Sentinel-2 L1C/L2A band in a
//! `.SAFE` product is a standalone 12-bit-in-16 `.jp2`, and those files have no
//! TIFF wrapper to describe them — the sample layout has to come off the
//! codestream itself.
//!
//! `decode_native` rather than `decode` is deliberate, for the same reason as
//! in the TIFF strip path: the crate's other entry point scales everything to
//! 8-bit for display, which would throw away half of a 12- or 16-bit
//! scientific image.

use super::json_value::{to_json_string, JsonValue};
use super::scientific_common::ScientificParsed;
use crate::DecodeError;

/// The JP2 signature box: a 12-byte box whose type is `jP  `.
const JP2_MAGIC: &[u8] = b"\x00\x00\x00\x0C\x6A\x50\x20\x20";
/// A raw codestream instead of a JP2 container: SOC followed by SIZ.
const CODESTREAM_MAGIC: &[u8] = b"\xFF\x4F\xFF\x51";

/// True for both spellings: the boxed JP2/JPX container and the bare
/// codestream a `.j2k`/`.j2c`/`.jpc` file holds.
pub(crate) fn is_jpeg2000(data: &[u8]) -> bool {
    data.starts_with(JP2_MAGIC) || data.starts_with(CODESTREAM_MAGIC)
}

pub(crate) fn decode_jpeg2000_impl(data: &[u8]) -> Result<ScientificParsed, DecodeError> {
    let settings = dicom_toolkit_jpeg2000::DecodeSettings::default();
    let image = open_image(data, &settings)?;
    let mut raw = image
        .decode_native()
        .map_err(|e| DecodeError::new(format!("JPEG 2000 decode failed: {e:?}")))?;
    finish(data, &image, &mut raw)
}

/// Entropy-decode one share of the code blocks: those at positions congruent
/// to `part` modulo `parts` in decoding order. Nearly all of a JPEG 2000
/// decode is this step, and the shares are independent, so separate workers
/// can each take one; [`decode_jpeg2000_from_parts_impl`] then finishes the
/// image with exactly the samples [`decode_jpeg2000_impl`] returns.
pub(crate) fn jpeg2000_code_block_part_impl(
    data: &[u8],
    part: u32,
    parts: u32,
) -> Result<Vec<f32>, DecodeError> {
    let settings = dicom_toolkit_jpeg2000::DecodeSettings::default();
    open_image(data, &settings)?
        .decode_code_block_part(part, parts)
        .map_err(|e| DecodeError::new(format!("JPEG 2000 code-block share failed: {e:?}")))
}

/// Finish a decode from the shares of [`jpeg2000_code_block_part_impl`],
/// concatenated in `part` order, `part_lengths` giving each one's length.
pub(crate) fn decode_jpeg2000_from_parts_impl(
    data: &[u8],
    coefficients: Vec<f32>,
    part_lengths: &[usize],
) -> Result<ScientificParsed, DecodeError> {
    let settings = dicom_toolkit_jpeg2000::DecodeSettings::default();
    let image = open_image(data, &settings)?;
    let mut raw = image
        .decode_native_from_parts(coefficients, part_lengths)
        .map_err(|e| DecodeError::new(format!("JPEG 2000 decode failed: {e:?}")))?;
    finish(data, &image, &mut raw)
}

fn open_image<'a>(
    data: &'a [u8],
    settings: &dicom_toolkit_jpeg2000::DecodeSettings,
) -> Result<dicom_toolkit_jpeg2000::Image<'a>, DecodeError> {
    if !is_jpeg2000(data) {
        return Err(DecodeError::new(
            "Not a JPEG 2000 file (expected the JP2 signature box or an SOC/SIZ codestream)",
        ));
    }
    dicom_toolkit_jpeg2000::Image::new(data, settings)
        .map_err(|e| DecodeError::new(format!("JPEG 2000 header: {e:?}")))
}

fn finish(
    data: &[u8],
    image: &dicom_toolkit_jpeg2000::Image<'_>,
    raw: &mut dicom_toolkit_jpeg2000::RawBitmap,
) -> Result<ScientificParsed, DecodeError> {
    let color_space = format!("{:?}", image.color_space());

    let width = raw.width;
    let height = raw.height;
    let channels = raw.num_components as u32;
    // The samples are unpacked to whole bytes by `decode_native`, so the
    // storage width is what the reader must use; `bit_depth` is the codestream's
    // own precision (12 for Sentinel-2) and is what the value range comes from.
    let bit_depth = raw.bit_depth as u32;
    if channels == 0 || channels > 4 {
        return Err(DecodeError::new(format!(
            "JPEG 2000 images with {} components are not supported",
            channels
        )));
    }
    if !matches!(raw.bytes_per_sample, 1 | 2) || bit_depth == 0 || bit_depth > 16 {
        return Err(DecodeError::new(format!(
            "JPEG 2000 bit depth {} is not supported",
            bit_depth
        )));
    }

    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(channels as usize))
        .and_then(|n| n.checked_mul(raw.bytes_per_sample as usize))
        .ok_or_else(|| DecodeError::new("JPEG 2000: image dimensions overflow"))?;
    if raw.data.len() < expected {
        return Err(DecodeError::new(format!(
            "JPEG 2000: decoded {} bytes, expected {}",
            raw.data.len(),
            expected
        )));
    }

    let signed = super::jpeg2000_signed::restore_signed_components(data, raw);
    // `decode_native` emits native-endian samples, and every target this runs
    // on is little-endian.
    let out: Vec<f32> = match (raw.bytes_per_sample, signed) {
        (1, false) => raw.data[..expected].iter().map(|v| *v as f32).collect(),
        (1, true) => raw.data[..expected]
            .iter()
            .map(|v| *v as i8 as f32)
            .collect(),
        (_, false) => raw.data[..expected]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_le_bytes([b[0], b[1]]) as f32)
            .collect(),
        (_, true) => raw.data[..expected]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32)
            .collect(),
    };

    // A 12-bit Sentinel-2 band normalizes against 4095, not 65535: the stored
    // width is 16 bits but only `bit_depth` of them carry signal, and using the
    // storage width would render every such image at a sixteenth brightness.
    let (type_min, type_max) = if signed {
        let half = 2f64.powi(bit_depth as i32 - 1);
        (-half, half - 1.0)
    } else {
        (0.0, 2f64.powi(bit_depth as i32) - 1.0)
    };
    let source_numeric_type = match (raw.bytes_per_sample, signed) {
        (1, false) => "uint8",
        (1, true) => "int8",
        (_, false) => "uint16",
        (_, true) => "int16",
    };

    let metadata = vec![
        ("width".to_string(), JsonValue::Num(width as f64)),
        ("height".to_string(), JsonValue::Num(height as f64)),
        ("channels".to_string(), JsonValue::Num(channels as f64)),
        ("colorSpace".to_string(), JsonValue::Str(color_space)),
        (
            "bitsPerSample".to_string(),
            JsonValue::Num(bit_depth as f64),
        ),
        (
            "storageBitsPerSample".to_string(),
            JsonValue::Num((raw.bytes_per_sample as f64) * 8.0),
        ),
        (
            "container".to_string(),
            JsonValue::Str(
                if data.starts_with(JP2_MAGIC) {
                    "JP2 box structure"
                } else {
                    "raw codestream"
                }
                .to_string(),
            ),
        ),
    ];

    Ok(ScientificParsed {
        width,
        height,
        channels,
        // The reader's storage width, not the codestream precision: the caller
        // uses this to size samples, and `type_max` above already carries the
        // real precision.
        bits_per_sample: (raw.bytes_per_sample as u32) * 8,
        // Signed components (Ssiz bit 7) come back as two's complement.
        sample_format: if signed { 2 } else { 1 },
        type_min,
        type_max,
        source_numeric_type: source_numeric_type.to_string(),
        metadata_json: to_json_string(&JsonValue::Obj(metadata)),
        data: out,
        exact: Vec::new(),
    })
}
