//! Whole files compressed with gzip, such as `.fits.gz` and `.nii.gz`.

use std::io::Read;

use crate::DecodeError;

/// Largest file [`gunzip`] writes out.
const LIMIT: usize = 1 << 30;

/// Whether the bytes start with the gzip signature.
pub(crate) fn is_gzip(data: &[u8]) -> bool {
    data.starts_with(&[0x1f, 0x8b])
}

/// The file inside a gzip stream, which may consist of several members, as
/// bgzip and appending tools write it.
pub(crate) fn gunzip(data: &[u8]) -> Result<Vec<u8>, DecodeError> {
    gunzip_up_to(data, LIMIT)
}

fn gunzip_up_to(data: &[u8], limit: usize) -> Result<Vec<u8>, DecodeError> {
    let mut out: Vec<u8> = Vec::new();
    // The last four bytes hold the size, a hint a corrupt file can fake: bound
    // the reservation by it and by the amplification.
    if let Some(tail) = data.last_chunk::<4>() {
        let hint = u32::from_le_bytes(*tail) as usize;
        if hint <= (256 << 20).min(data.len().saturating_mul(256)) {
            let _ = out.try_reserve_exact(hint + 32);
        }
    }
    let mut stream = flate2::read::MultiGzDecoder::new(data).take(limit as u64 + 1);
    stream.read_to_end(&mut out).map_err(|e| {
        DecodeError::new(format!("The gzip compression is damaged or cut short: {e}"))
    })?;
    if out.len() > limit {
        return Err(DecodeError::new(
            "The gzip-compressed file holds more than 1 GiB; decompress it to open it",
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn member(bytes: &[u8]) -> Vec<u8> {
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder.write_all(bytes).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn every_member_is_read_and_damage_is_reported() {
        let plain: Vec<u8> = (0..5000u32).flat_map(u32::to_le_bytes).collect();
        let mut split = member(&plain[..777]);
        split.extend(member(&plain[777..]));
        for packed in [member(&plain), split] {
            assert_eq!(gunzip(&packed).unwrap(), plain);
            assert!(gunzip(&packed[..packed.len() - 20]).is_err());
        }
    }

    #[test]
    fn a_small_file_cannot_fill_the_memory() {
        let packed = member(&vec![0u8; 1 << 20]);
        assert_eq!(gunzip_up_to(&packed, 1 << 20).unwrap().len(), 1 << 20);
        let error = gunzip_up_to(&packed, (1 << 20) - 1).unwrap_err();
        assert!(error.to_string().contains("1 GiB"));
    }
}
