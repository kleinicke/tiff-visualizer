//! JPEG 2000 codestreams inside other containers: TIFF strips and tiles, DICOM
//! frames and EXR chunks.

use crate::DecodeError;
use hayro_jpeg2000::{CodingSummary, DecodeSettings, Image, RawBitmap};

/// Decode the codestream another container carries, as its samples: no colour
/// conversion, which is the container's to describe.
///
/// A codestream that is cut short is refused, because the containers have no
/// way to say that part of a picture is missing.
pub(crate) fn decode_embedded(
    codestream: &[u8],
    context: &str,
) -> Result<(RawBitmap, CodingSummary), DecodeError> {
    let image = Image::new(codestream, &DecodeSettings::default())
        .map_err(|e| DecodeError::new(format!("{context}: JPEG 2000 header: {e}")))?;
    let raw = image
        .decode_native()
        .map_err(|e| DecodeError::new(format!("{context}: JPEG 2000 decode failed: {e}")))?;
    if raw.report.incomplete_tiles > 0 {
        return Err(DecodeError::new(format!(
            "{context}: the JPEG 2000 data is cut short or damaged"
        )));
    }
    Ok((raw, image.coding_summary()))
}
