//! Standalone lossless JPEG (ITU-T T.81 process 14, `SOF3`), and 12-bit
//! sequential JPEG (`SOF0`/`SOF1`, decoded by `jpeg_extended`).
//!
//! Browsers decode baseline and progressive JPEG only; given a lossless
//! codestream Chromium reports the image size and then draws nothing, so a
//! `.jpg` written by a scientific camera opened as an empty canvas. The
//! decoder is the one DICOM's lossless transfer syntaxes already use, so it
//! lives in the heavy-codec module and the core build asks for it through the
//! `[external-codec:…]` retry.

#[cfg(any(feature = "codec-jpegls", feature = "png"))]
use crate::{DecodeError, DecodedArray};

/// `SOF3` facts: precision, height, width, component count.
#[cfg_attr(not(feature = "codec-jpegls"), allow(dead_code))]
pub(crate) struct LosslessFrame {
    pub precision: u8,
    pub height: u16,
    pub width: u16,
    pub components: u8,
}

/// The marker segments before the first scan, as `(marker, body)` pairs.
fn segments(data: &[u8]) -> impl Iterator<Item = (u8, &[u8])> {
    let mut at = 2usize; // past SOI
    std::iter::from_fn(move || {
        while at + 4 <= data.len() {
            if data[at] != 0xff || data[at + 1] == 0xff || data[at + 1] == 0x00 {
                at += 1;
                continue;
            }
            let marker = data[at + 1];
            if (0xd0..=0xd9).contains(&marker) || marker == 0x01 {
                at += 2;
                continue;
            }
            let length = u16::from_be_bytes([data[at + 2], data[at + 3]]) as usize;
            let body = data.get(at + 4..at + 2 + length.max(2))?;
            at += 2 + length.max(2);
            if marker == 0xda {
                // Nothing after SOS is a header segment.
                at = data.len();
            }
            return Some((marker, body));
        }
        None
    })
}

pub(crate) fn lossless_frame(data: &[u8]) -> Option<LosslessFrame> {
    if !data.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let (_, sof) = segments(data).find(|(marker, _)| *marker == 0xc3)?;
    if sof.len() < 6 {
        return None;
    }
    Some(LosslessFrame {
        precision: sof[0],
        height: u16::from_be_bytes([sof[1], sof[2]]),
        width: u16::from_be_bytes([sof[3], sof[4]]),
        components: sof[5],
    })
}

/// The sample precision of a sequential Huffman DCT frame (`SOF0`/`SOF1`);
/// `None` for any other process, or when no frame header precedes the scan.
pub(crate) fn sequential_precision(data: &[u8]) -> Option<u8> {
    if !data.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    segments(data)
        .find_map(|(marker, body)| match marker {
            0xc0 | 0xc1 => Some(body.first().copied()),
            0xc2 | 0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf | 0xda => Some(None),
            _ => None,
        })
        .flatten()
}

/// A 12-bit sequential JPEG, which neither browsers nor zune-jpeg decode.
#[cfg(feature = "codec-jpegls")]
fn decode_extended(data: &[u8]) -> Result<DecodedArray, DecodeError> {
    use super::jpeg_extended;
    let mut image = jpeg_extended::decode(data)?;
    // As libjpeg does: three components are YCbCr unless marked RGB.
    if image.components == 3 && jpeg_extended::three_components_are_ycc(data) {
        jpeg_extended::ycc_to_rgb(&mut image.samples, image.precision);
    }
    Ok(DecodedArray::from_u16(
        image.width,
        image.height,
        u32::from(image.components),
        u32::from(image.precision),
        f64::from((1u32 << image.precision) - 1),
        format!("JPEG ({}-bit)", image.precision),
        image.samples,
    ))
}

#[cfg(feature = "codec-jpegls")]
pub(crate) fn decode(data: &[u8]) -> Result<DecodedArray, DecodeError> {
    let Some(frame) = lossless_frame(data) else {
        if sequential_precision(data).is_some() {
            return decode_extended(data);
        }
        return Err(DecodeError::new("Lossless JPEG: no SOF3 frame header"));
    };
    if !(1..=4).contains(&frame.components) {
        return Err(DecodeError::new(format!(
            "Lossless JPEG: {} components are not supported (1 to 4 are)",
            frame.components
        )));
    }
    if !(2..=16).contains(&frame.precision) {
        return Err(DecodeError::new(format!(
            "Lossless JPEG: invalid sample precision {}",
            frame.precision
        )));
    }
    let (samples, width, height, components) =
        jpegli::decode_interleaved(data, u32::from(frame.width), u32::from(frame.height))
            .map_err(|e| DecodeError::new(format!("Lossless JPEG decode: {e:?}")))?;
    let type_max = f64::from((1u32 << frame.precision) - 1);
    Ok(DecodedArray::from_u16(
        width,
        height,
        u32::from(components),
        u32::from(frame.precision),
        type_max,
        format!("Lossless JPEG ({}-bit)", frame.precision),
        samples,
    ))
}

#[cfg(all(not(feature = "codec-jpegls"), feature = "png"))]
pub(crate) fn decode(data: &[u8]) -> Result<DecodedArray, DecodeError> {
    if lossless_frame(data).is_none() {
        if sequential_precision(data).is_some_and(|p| p != 8) {
            return Err(super::external_codec::needed(
                "12-bit JPEG",
                "this 12-bit JPEG",
            ));
        }
        return Err(DecodeError::new("Lossless JPEG: no SOF3 frame header"));
    }
    Err(super::external_codec::needed(
        "lossless JPEG",
        "this lossless JPEG",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_header_is_found_past_app_segments() {
        let mut data = vec![0xff, 0xd8];
        // An APP1 segment with a fake marker byte inside its payload.
        data.extend_from_slice(&[0xff, 0xe1, 0x00, 0x06, 0xff, 0xc0, 0x00, 0x00]);
        data.extend_from_slice(&[
            0xff, 0xc3, 0x00, 0x0b, 12, 0x00, 0x1e, 0x00, 0x28, 1, 1, 0x11, 0,
        ]);
        data.extend_from_slice(&[0xff, 0xda, 0x00, 0x08, 1, 1, 0x00, 6, 0, 0]);
        let frame = lossless_frame(&data).unwrap();
        assert_eq!(
            (frame.precision, frame.height, frame.width, frame.components),
            (12, 30, 40, 1)
        );
        for cut in 0..data.len() {
            let _ = lossless_frame(&data[..cut]);
        }
        assert!(lossless_frame(&[0xff, 0xd8, 0xff, 0xc0, 0, 0x11]).is_none());
        assert_eq!(sequential_precision(&data), None);
        data[11] = 0xc1;
        assert_eq!(sequential_precision(&data), Some(12));
    }

    #[cfg(feature = "codec-jpegls")]
    #[test]
    fn twelve_bit_sequential_jpeg_decodes_with_its_own_range() {
        let data = include_bytes!("../../../../test-samples/extended-12bit.jpg");
        let mut decoded = decode(data).unwrap();
        assert_eq!(
            (decoded.width(), decoded.height(), decoded.channels()),
            (64, 48, 1)
        );
        assert_eq!(decoded.bits_per_sample(), 12);
        assert!((decoded.type_max() - 4095.0).abs() < f64::EPSILON);
        assert_eq!(decoded.take_data_as_u16().unwrap()[24 * 64 + 32], 1753);
    }

    #[cfg(feature = "codec-jpegls")]
    #[test]
    fn twelve_bit_lossless_round_trips_with_its_own_range() {
        let (width, height) = (37u32, 5u32);
        let pixels: Vec<u16> = (0..width * height)
            .map(|i| ((i * 97) % 4096) as u16)
            .collect();
        let mut encoded = Vec::new();
        let mut options = jpegli::EncodeOptions::default();
        options.precision = 12;
        jpegli::encode_with_options(&pixels, width, height, &options, &mut encoded).unwrap();
        let mut decoded = decode(&encoded).unwrap();
        assert_eq!(
            (decoded.width(), decoded.height(), decoded.channels()),
            (37, 5, 1)
        );
        assert_eq!(decoded.type_max(), 4095.0);
        assert_eq!(decoded.take_data_as_u16().unwrap(), pixels);
    }
}
