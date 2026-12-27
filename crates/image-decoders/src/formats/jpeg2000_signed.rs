//! Signed JPEG 2000 components, for every caller of
//! `dicom_toolkit_jpeg2000::Image::decode_native`: standalone files, DICOM
//! and TIFF blocks.

/// Signedness and precision of each component, from the SIZ segment that
/// follows SOC in the codestream (inside a JP2 container or bare).
fn siz_components(data: &[u8]) -> Vec<(bool, u8)> {
    let Some(start) = data.windows(4).position(|w| w == b"\xFF\x4F\xFF\x51") else {
        return Vec::new();
    };
    // SOC, then SIZ: marker, Lsiz, Rsiz, eight 32-bit sizes, Csiz.
    let siz = start + 2;
    let Some(count) = data.get(siz + 38..siz + 40) else {
        return Vec::new();
    };
    let count = usize::from(u16::from_be_bytes([count[0], count[1]]));
    (0..count)
        .map_while(|c| data.get(siz + 40 + 3 * c))
        .map(|&ssiz| (ssiz & 0x80 != 0, (ssiz & 0x7f) + 1))
        .collect()
}

/// `dicom_toolkit_jpeg2000` adds the DC level shift to every component, so a
/// signed one comes out offset by 2^(precision - 1) as if it were unsigned.
/// Take the offset back off and store those samples as two's complement at
/// the bitmap's own width. True when any component is signed.
pub(crate) fn restore_signed_components(
    codestream: &[u8],
    raw: &mut dicom_toolkit_jpeg2000::RawBitmap,
) -> bool {
    let components = siz_components(codestream);
    let channels = usize::from(raw.num_components);
    if components.len() != channels || !components.iter().any(|(signed, _)| *signed) {
        return false;
    }
    let offset = |c: usize| -> Option<i32> {
        let (signed, precision) = components[c];
        signed.then(|| 1i32 << (precision - 1))
    };
    if raw.bytes_per_sample == 1 {
        for (i, sample) in raw.data.iter_mut().enumerate() {
            if let Some(offset) = offset(i % channels) {
                *sample = (i32::from(*sample) - offset) as i8 as u8;
            }
        }
    } else {
        for (i, pair) in raw.data.as_chunks_mut::<2>().0.iter_mut().enumerate() {
            if let Some(offset) = offset(i % channels) {
                let value = i32::from(u16::from_le_bytes(*pair)) - offset;
                *pair = (value as i16).to_le_bytes();
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(codestream: &[u8]) -> dicom_toolkit_jpeg2000::RawBitmap {
        let settings = dicom_toolkit_jpeg2000::DecodeSettings::default();
        dicom_toolkit_jpeg2000::Image::new(codestream, &settings)
            .unwrap()
            .decode_native()
            .unwrap()
    }

    #[test]
    fn signed_samples_come_back_as_twos_complement() {
        let values: [i16; 6] = [-32768, -2016, -1, 0, 905, 32767];
        let pixels: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
        // No wavelet levels: the crate's own encoder is not exact through a
        // transform, and the sign handling is what is under test here.
        let options = dicom_toolkit_jpeg2000::EncodeOptions {
            num_decomposition_levels: 0,
            ..Default::default()
        };
        let codestream =
            dicom_toolkit_jpeg2000::encode(&pixels, 3, 2, 1, 16, true, &options).unwrap();
        let mut raw = decode(&codestream);
        assert!(restore_signed_components(&codestream, &mut raw));
        let decoded: Vec<i16> = raw
            .data
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| i16::from_le_bytes(*b))
            .collect();
        assert_eq!(decoded, values);

        let pixels = [0u8, 7, 200, 255];
        let codestream =
            dicom_toolkit_jpeg2000::encode(&pixels, 2, 2, 1, 8, false, &options).unwrap();
        let mut raw = decode(&codestream);
        assert!(!restore_signed_components(&codestream, &mut raw));
        assert_eq!(raw.data, pixels);
    }
}
