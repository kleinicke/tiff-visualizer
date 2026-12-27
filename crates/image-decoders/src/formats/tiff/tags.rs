use super::pages::{
    page_directory, TiffPageKind, SUBFILE_REDUCED_RESOLUTION as REDUCED_RESOLUTION,
};
use crate::cfa_safe_bytes;
use crate::formats::metadata::json_escape;
use std::io::Cursor;
use tiff::decoder::Decoder;
use tiff::tags::Tag;

/// Render any TIFF tag value as a human-readable string, regardless of its
/// underlying type. Falls back to `Debug` for the rarer/deprecated variants
/// (e.g. `RationalBig`) so this stays correct as the `tiff` crate's
/// `#[non_exhaustive]` `Value` enum grows.
fn value_to_display_string(value: &tiff::decoder::ifd::Value) -> String {
    use tiff::decoder::ifd::Value;
    match value {
        Value::Byte(v) => v.to_string(),
        Value::Short(v) => v.to_string(),
        Value::SignedByte(v) => v.to_string(),
        Value::SignedShort(v) => v.to_string(),
        Value::Signed(v) => v.to_string(),
        Value::SignedBig(v) => v.to_string(),
        Value::Unsigned(v) => v.to_string(),
        Value::UnsignedBig(v) => v.to_string(),
        Value::Float(v) => v.to_string(),
        Value::Double(v) => v.to_string(),
        Value::Rational(n, d) if *d != 0 => format!("{}/{} ({:.6})", n, d, *n as f64 / *d as f64),
        Value::Rational(n, d) => format!("{}/{}", n, d),
        Value::SRational(n, d) if *d != 0 => format!("{}/{} ({:.6})", n, d, *n as f64 / *d as f64),
        Value::SRational(n, d) => format!("{}/{}", n, d),
        Value::Ascii(s) => s.trim_end_matches('\0').to_string(),
        Value::Ifd(v) => format!("IFD@{}", v),
        Value::IfdBig(v) => format!("IFD@{}", v),
        Value::List(items) => items
            .iter()
            .map(value_to_display_string)
            .collect::<Vec<_>>()
            .join(", "),
        other => format!("{:?}", other),
    }
}

/// Recursively serialize every tag in `entries` (and, for `ExifDirectory` /
/// `GpsDirectory` pointer tags, the sub-IFD they point to) into `out` as JSON
/// object fragments. This walks the raw tag map generically, so it surfaces
/// every tag present in the file rather than a curated subset.
fn append_ifd_tags(
    decoder: &mut Decoder<Cursor<&[u8]>>,
    entries: Vec<(tiff::tags::Tag, tiff::decoder::ifd::Value)>,
    group: &str,
    out: &mut Vec<String>,
) {
    for (tag, value) in entries {
        if matches!(tag, Tag::ExifDirectory | Tag::GpsDirectory) {
            if let Ok(ptr) = value.clone().into_ifd_pointer() {
                if let Ok(subdir) = decoder.read_directory(ptr) {
                    let sub_entries: Vec<_> = decoder
                        .read_directory_tags(&subdir)
                        .tag_iter()
                        .filter_map(|r| r.ok())
                        .collect();
                    let sub_group = if matches!(tag, Tag::ExifDirectory) {
                        "Exif"
                    } else {
                        "GPS"
                    };
                    append_ifd_tags(decoder, sub_entries, sub_group, out);
                    continue;
                }
            }
        }

        out.push(format!(
            "{{\"tag\":{},\"name\":\"{}\",\"group\":\"{}\",\"value\":\"{}\"}}",
            tag.to_u16(),
            json_escape(&format!("{:?}", tag)),
            json_escape(group),
            json_escape(&value_to_display_string(&value))
        ));
    }
}

/// Dump every tag in the file's main IFD (plus any Exif/GPS sub-IFD) as a JSON
/// array. Independent of whichever specialized pixel-decode path is used, so
/// it's recomputed cheaply (a handful of IFD entries, not the pixel data)
/// wherever a `TiffResult` is built.
pub(crate) fn extract_all_tags_json(data: &[u8]) -> String {
    extract_page_tags_json(data, 0)
}

pub(crate) fn extract_ome_xml(data: &[u8]) -> String {
    let data = cfa_safe_bytes(data);
    let mut decoder = match Decoder::new(Cursor::new(data.as_ref())) {
        Ok(d) => d,
        Err(_) => return String::new(),
    };
    let description = decoder
        .get_tag_ascii_string(tiff::tags::Tag::ImageDescription)
        .unwrap_or_default();
    let trimmed = description.trim_start_matches('\u{feff}').trim_start();
    // The recommended OME-TIFF header includes a warning XML comment before
    // the OME root, so detection must not require OME to be the first token.
    if trimmed.contains("<OME") || trimmed.contains(":OME") {
        description
    } else {
        String::new()
    }
}

/// Tags that describe the image rather than the layout of one level, which
/// writers such as GDAL store only on the full-resolution page: GeoTIFF's
/// placement and keys, and GDAL's band scales, units and names.
const FULL_RESOLUTION_TAGS: [u16; 7] = [33550, 33922, 34264, 34735, 34736, 34737, 42112];
/// The same for ImageDescription and GDAL_NODATA, but a level may carry its own.
const INHERITED_TAGS: [u16; 2] = [270, 42113];

/// Move `decoder` to a zero-based page. For a pyramid level, returns the page
/// it reduces, as in [`super::pages::page_directory`].
fn seek_to_page(
    decoder: &mut Decoder<Cursor<&[u8]>>,
    data: &[u8],
    page_index: u32,
) -> tiff::TiffResult<Option<u32>> {
    let first_width = decoder.dimensions()?.0;
    for _ in 0..page_index {
        decoder.next_image()?;
    }
    // Only a marked or a smaller tiled image can be a level. Not asking for
    // the others spares a long stack another walk over its directories.
    let marked = decoder.get_tag_u64(Tag::NewSubfileType).unwrap_or(0) & REDUCED_RESOLUTION != 0;
    let smaller =
        decoder.dimensions()?.0 < first_width && decoder.get_tag_u64(Tag::TileWidth).is_ok();
    if page_index == 0 || !(marked || smaller) {
        return Ok(None);
    }
    Ok(page_directory(data)
        .get(page_index as usize)
        .filter(|page| page.kind == TiffPageKind::Overview)
        .and_then(|page| page.parent))
}

fn current_ifd_entries(
    decoder: &mut Decoder<Cursor<&[u8]>>,
) -> Vec<(tiff::tags::Tag, tiff::decoder::ifd::Value)> {
    decoder
        .image_ifd()
        .tag_iter()
        .filter_map(|r| r.ok())
        .collect()
}

/// Every tag of a page. A pyramid level reports the georeferencing and the
/// band metadata of the image it reduces: the viewer opens large files at a
/// level, and positions and values still mean what the full image says.
pub(crate) fn extract_page_tags_json(data: &[u8], page_index: u32) -> String {
    // Without this the Metadata panel comes back empty for every CFA file.
    let data = cfa_safe_bytes(data);
    let mut decoder = match Decoder::new(Cursor::new(data.as_ref())) {
        Ok(d) => d,
        Err(_) => return "[]".to_string(),
    };
    let Ok(full_image) = seek_to_page(&mut decoder, data.as_ref(), page_index) else {
        return "[]".to_string();
    };
    let mut entries = current_ifd_entries(&mut decoder);
    let mut out = Vec::new();
    if let Some(full_image) = full_image {
        entries.retain(|(tag, _)| !FULL_RESOLUTION_TAGS.contains(&tag.to_u16()));
        append_ifd_tags(&mut decoder, entries.clone(), "TIFF", &mut out);
        if decoder.seek_to_image(full_image as usize).is_ok() {
            let mut inherited = current_ifd_entries(&mut decoder);
            inherited.retain(|(tag, _)| {
                FULL_RESOLUTION_TAGS.contains(&tag.to_u16())
                    || (INHERITED_TAGS.contains(&tag.to_u16())
                        && !entries.iter().any(|(own, _)| own == tag))
            });
            append_ifd_tags(&mut decoder, inherited, "TIFF", &mut out);
        }
    } else {
        append_ifd_tags(&mut decoder, entries, "TIFF", &mut out);
    }
    // GeoTIFF's key directory is a flat integer array pointing into two other
    // tags; shown raw it is unreadable, which is what a plain tag dump gives.
    // Unpacked here so the panel can show "EPSG:32631 (WGS 84 / UTM zone 31N)"
    // where the raw dump showed "1, 1, 1, 8, 1024, 0, 1, 1, ...".
    if let Some(geo) = read_geo_reference(&mut decoder) {
        for key in &geo.keys {
            out.push(format!(
                "{{\"tag\":null,\"name\":\"{}\",\"group\":\"GeoKeys\",\"value\":\"{}\"}}",
                json_escape(&key.name),
                json_escape(&key.value)
            ));
        }
    }
    format!("[{}]", out.join(","))
}

/// Read the six GeoTIFF tags off `decoder` and unpack them.
///
/// Every one is optional and a missing one is ordinary rather than an error —
/// a non-geo TIFF has none of them, and a geo one may carry the key directory
/// with no georeferencing (a CRS but no placement) or the reverse.
pub(crate) fn read_geo_reference(
    decoder: &mut Decoder<Cursor<&[u8]>>,
) -> Option<super::geokeys::GeoReference> {
    let directory = decoder.get_tag_u16_vec(Tag::Unknown(34735)).ok()?;
    let doubles = decoder
        .get_tag_f64_vec(Tag::Unknown(34736))
        .unwrap_or_default();
    let ascii = decoder
        .get_tag_ascii_string(Tag::Unknown(34737))
        .unwrap_or_default();
    let pixel_scale = decoder
        .get_tag_f64_vec(Tag::Unknown(33550))
        .unwrap_or_default();
    let tiepoint = decoder
        .get_tag_f64_vec(Tag::Unknown(33922))
        .unwrap_or_default();
    let transformation = decoder
        .get_tag_f64_vec(Tag::Unknown(34264))
        .unwrap_or_default();
    super::geokeys::parse_geo_reference(
        &directory,
        &doubles,
        &ascii,
        &pixel_scale,
        &tiepoint,
        &transformation,
    )
}

/// The georeferencing as JSON for the webview's coordinate readout, or an
/// empty string when the file carries none. A pyramid level answers with the
/// full image's: cursor positions are always those of the full image.
pub(crate) fn extract_geo_json(data: &[u8], page_index: u32) -> String {
    let data = cfa_safe_bytes(data);
    let mut decoder = match Decoder::new(Cursor::new(data.as_ref())) {
        Ok(d) => d,
        Err(_) => return String::new(),
    };
    match seek_to_page(&mut decoder, data.as_ref(), page_index) {
        Ok(None) => {}
        Ok(Some(full_image)) if decoder.seek_to_image(full_image as usize).is_ok() => {}
        _ => return String::new(),
    }
    match read_geo_reference(&mut decoder) {
        Some(geo) => geo.to_json(),
        None => String::new(),
    }
}
