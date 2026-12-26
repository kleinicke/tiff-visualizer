use crate::formats::metadata::push_generic_attr_row;
use crate::DecodeError;
use crate::ExrResult;
use exr::prelude::FlatSamples;
use std::io::Cursor;
use std::mem;

/// Dump every EXR header attribute (image + layer) as JSON, generically:
/// each named `Option<T>` field on `ImageAttributes`/`LayerAttributes` plus
/// the crate's own catch-all `other` maps for custom/vendor attributes, so
/// nothing an EXR file carries is left out.
pub(crate) fn extract_exr_tags_json(
    image_attrs: &exr::meta::header::ImageAttributes,
    layer_attrs: &exr::meta::header::LayerAttributes,
) -> String {
    let mut out = Vec::new();
    const GROUP: &str = "EXR";

    macro_rules! opt_field {
        ($field:expr, $name:expr) => {
            if let Some(v) = &$field {
                push_generic_attr_row(&mut out, GROUP, $name, format!("{:?}", v));
            }
        };
    }

    push_generic_attr_row(
        &mut out,
        GROUP,
        "displayWindow",
        format!("{:?}", image_attrs.display_window),
    );
    push_generic_attr_row(
        &mut out,
        GROUP,
        "pixelAspect",
        format!("{}", image_attrs.pixel_aspect),
    );
    opt_field!(image_attrs.chromaticities, "chromaticities");
    opt_field!(image_attrs.time_code, "timeCode");
    for (key, value) in image_attrs.other.iter() {
        push_generic_attr_row(&mut out, GROUP, &key.to_string(), format!("{:?}", value));
    }

    opt_field!(layer_attrs.layer_name, "layerName");
    push_generic_attr_row(
        &mut out,
        GROUP,
        "layerPosition",
        format!("{:?}", layer_attrs.layer_position),
    );
    push_generic_attr_row(
        &mut out,
        GROUP,
        "screenWindowCenter",
        format!("{:?}", layer_attrs.screen_window_center),
    );
    push_generic_attr_row(
        &mut out,
        GROUP,
        "screenWindowWidth",
        format!("{}", layer_attrs.screen_window_width),
    );
    opt_field!(layer_attrs.white_luminance, "whiteLuminance");
    opt_field!(layer_attrs.adopted_neutral, "adoptedNeutral");
    opt_field!(
        layer_attrs.rendering_transform_name,
        "renderingTransformName"
    );
    opt_field!(
        layer_attrs.look_modification_transform_name,
        "lookModificationTransformName"
    );
    opt_field!(layer_attrs.horizontal_density, "horizontalDensity");
    opt_field!(layer_attrs.owner, "owner");
    opt_field!(layer_attrs.comments, "comments");
    opt_field!(layer_attrs.capture_date, "captureDate");
    opt_field!(layer_attrs.utc_offset, "utcOffset");
    opt_field!(layer_attrs.longitude, "longitude");
    opt_field!(layer_attrs.latitude, "latitude");
    opt_field!(layer_attrs.altitude, "altitude");
    opt_field!(layer_attrs.focus, "focus");
    opt_field!(layer_attrs.exposure, "exposure");
    opt_field!(layer_attrs.aperture, "aperture");
    opt_field!(layer_attrs.iso_speed, "isoSpeed");
    opt_field!(layer_attrs.environment_map, "environmentMap");
    opt_field!(layer_attrs.film_key_code, "filmKeyCode");
    opt_field!(layer_attrs.wrap_mode_name, "wrapModeName");
    opt_field!(layer_attrs.frames_per_second, "framesPerSecond");
    opt_field!(layer_attrs.multi_view_names, "multiViewNames");
    opt_field!(layer_attrs.world_to_camera, "worldToCamera");
    opt_field!(
        layer_attrs.world_to_normalized_device,
        "worldToNormalizedDevice"
    );
    opt_field!(layer_attrs.deep_image_state, "deepImageState");
    opt_field!(layer_attrs.original_data_window, "originalDataWindow");
    opt_field!(layer_attrs.view_name, "viewName");
    opt_field!(layer_attrs.software_name, "softwareName");
    opt_field!(layer_attrs.near_clip_plane, "nearClipPlane");
    opt_field!(layer_attrs.far_clip_plane, "farClipPlane");
    opt_field!(
        layer_attrs.horizontal_field_of_view,
        "horizontalFieldOfView"
    );
    opt_field!(layer_attrs.vertical_field_of_view, "verticalFieldOfView");
    for (key, value) in layer_attrs.other.iter() {
        push_generic_attr_row(&mut out, GROUP, &key.to_string(), format!("{:?}", value));
    }

    format!("[{}]", out.join(","))
}

/// Compressed-block plan for the common scientific EXR shape that can be
/// decoded by the webview's shared WASM worker pool in parallel.
///
/// Keep this deliberately narrow. The ordinary `exr` crate decoder remains
/// the compatibility path for multipart, tiled, deep, multi-channel, half,
/// uint, subsampled, and non-ZIP16 images.
pub(crate) fn zip_f32_plan(
    data: &[u8],
    group: u32,
) -> Result<Option<crate::ExrZipPlan>, DecodeError> {
    zip_f32_plan_labelled(data, group, "")
}

/// [`zip_f32_plan`] for the group labelled `label` when the file has one, else
/// for `group`.
pub(crate) fn zip_f32_plan_labelled(
    data: &[u8],
    group: u32,
    label: &str,
) -> Result<Option<crate::ExrZipPlan>, DecodeError> {
    use exr::meta::attribute::{LineOrder, SampleType};
    use exr::prelude::Compression;

    // ZSTD and HTJ2K files take the full decode, which rewrites them first.
    if crate::formats::exr_zstd::needs_rewrite(data) {
        return Ok(None);
    }
    // Subsampled channels have no ZIP plan (and the crate's block reader
    // refuses them); the eager decode shows them.
    if exr::meta::MetaData::read_from_buffered(Cursor::new(data), false).is_ok_and(|metadata| {
        metadata
            .headers
            .iter()
            .any(crate::formats::exr_subsampled::has_subsampled_channels)
    }) {
        return Ok(None);
    }
    let reader = exr::block::read(Cursor::new(data), false)
        .map_err(|e| DecodeError::new(format!("Failed to read EXR header: {e}")))?;
    let metadata = reader.meta_data();
    // The same part and channels, in the same order, as `decode_exr_impl` shows.
    let Some((part, selection, metadata_json)) =
        exr_choose_part_group(&metadata.headers, group, label)
    else {
        return Ok(None);
    };
    // Luminance/chroma images are converted to RGB by the full decoder.
    if selection.luminance_chroma {
        return Ok(None);
    }
    let single_part = metadata.headers.len() == 1;
    let header = &metadata.headers[part];
    // The plan's caller allocates the whole output before any block is
    // inflated, so a damaged data window must fail here, as the full decode does.
    check_exr_part_size(header, data.len())?;
    // ZIP16 blocks are inflated by our own code; the other scanline codecs by
    // the `exr` crate's block decoder in each worker, which needs the file's
    // headers and so the plain single-part layout below.
    let compression = match header.compression {
        Compression::ZIP16 => 3,
        Compression::RLE => 1,
        Compression::ZIP1 => 2,
        Compression::PIZ => 4,
        Compression::PXR24 => 5,
        Compression::B44 => 6,
        Compression::B44A => 7,
        _ => return Ok(None),
    };
    let lines_per_block = header.compression.scan_lines_per_block() as u32;
    if header.deep
        || metadata.requirements.is_single_layer_and_tiled
        || (compression != 3 && !single_part)
        || header.line_order != LineOrder::Increasing
        || header.channels.list.is_empty()
    {
        return Ok(None);
    }
    // Every channel, displayed or not, must be full resolution: the blocks are
    // then rows of `width` samples per channel, one channel after another.
    if header
        .channels
        .list
        .iter()
        .any(|channel| channel.sampling.0 != 1 || channel.sampling.1 != 1)
    {
        return Ok(None);
    }
    let channel_kinds: Vec<u32> = header
        .channels
        .list
        .iter()
        .map(|channel| match channel.sample_type {
            SampleType::U32 => EXR_U32,
            SampleType::F16 => EXR_F16,
            SampleType::F32 => EXR_F32,
        })
        .collect();
    let channel = &header.channels.list[0];
    let channel_names: Vec<String> = header
        .channels
        .list
        .iter()
        .map(|channel| channel.name.to_string())
        .collect();
    let width = header.layer_size.0;
    let height = header.layer_size.1;
    if width == 0 || height == 0 || width.checked_mul(height).is_none() {
        return Ok(None);
    }
    let data_y = header.own_attributes.layer_position.1;
    let all_tags_json = extract_exr_tags_json(&header.shared_attributes, &header.own_attributes);
    let channel_name = channel.name.to_string();

    // The first pass keeps only each block's size: the caller already holds
    // the file, so in the usual layout the plan names where each block lies
    // instead of copying every block into a second file-sized buffer. The
    // blocks of one part of a multi-part file are joined instead.
    let Some(blocks) = read_zip_blocks(reader, part, !single_part)? else {
        return Ok(None);
    };
    let ZipBlocks {
        counts,
        y_coordinates,
        compressed: joined,
    } = blocks;
    if counts.is_empty() {
        return Ok(None);
    }
    let offsets = if single_part {
        block_offsets_in_file(data, &counts, &y_coordinates)
    } else {
        Vec::new()
    };
    // Everything before the offset table: magic, version and headers.
    let header_bytes = if compression == 3 {
        Vec::new()
    } else {
        match offsets.first() {
            Some(&first) => {
                let table = (first as usize - 8).checked_sub(counts.len() * 8);
                match table {
                    Some(table) => data[..table].to_vec(),
                    None => return Ok(None),
                }
            }
            None => return Ok(None),
        }
    };
    let compressed = if !single_part {
        joined
    } else if offsets.is_empty() {
        let reader = exr::block::read(Cursor::new(data), false)
            .map_err(|e| DecodeError::new(format!("Failed to read EXR header: {e}")))?;
        match read_zip_blocks(reader, part, true)? {
            Some(joined) if joined.counts == counts => joined.compressed,
            _ => return Ok(None),
        }
    } else {
        Vec::new()
    };

    Ok(Some(crate::ExrZipPlan {
        width: width as u32,
        height: height as u32,
        data_y,
        channel_name,
        channel_names,
        channel_kinds,
        selection: selection
            .source_indices
            .iter()
            .map(|index| index.map_or(-1, |index| i32::try_from(index).unwrap_or(-1)))
            .collect(),
        displayed_names: selection.displayed_names,
        compressed,
        offsets,
        counts,
        y_coordinates,
        all_tags_json,
        metadata_json,
        compression,
        lines_per_block,
        header: header_bytes,
    }))
}

struct ZipBlocks {
    counts: Vec<u32>,
    y_coordinates: Vec<i32>,
    /// Every block joined, when asked for.
    compressed: Vec<u8>,
}

/// The scanline blocks of part `part` in stored order, or `None` for any
/// other kind of block in that part.
fn read_zip_blocks(
    reader: exr::block::reader::Reader<Cursor<&[u8]>>,
    part: usize,
    join: bool,
) -> Result<Option<ZipBlocks>, DecodeError> {
    use exr::block::chunk::{CompressedBlock, CompressedScanLineBlock};

    let chunks = reader
        .all_chunks(false)
        .map_err(|e| DecodeError::new(format!("Failed to read EXR chunk table: {e}")))?;
    let chunk_capacity = chunks.len();
    let mut compressed = Vec::new();
    let mut counts = Vec::with_capacity(chunk_capacity);
    let mut y_coordinates = Vec::with_capacity(chunk_capacity);
    for chunk in chunks {
        let chunk =
            chunk.map_err(|e| DecodeError::new(format!("Failed to read EXR chunk: {e}")))?;
        if chunk.layer_index != part {
            continue;
        }
        let CompressedBlock::ScanLine(CompressedScanLineBlock {
            y_coordinate,
            compressed_pixels_le,
        }) = chunk.compressed_block
        else {
            return Ok(None);
        };
        let count = u32::try_from(compressed_pixels_le.len())
            .map_err(|_| DecodeError::new("EXR compressed block is too large"))?;
        y_coordinates.push(y_coordinate);
        counts.push(count);
        if join {
            compressed.extend_from_slice(&compressed_pixels_le);
        }
    }
    Ok(Some(ZipBlocks {
        counts,
        y_coordinates,
        compressed,
    }))
}

/// Where each block's compressed bytes start in `data`, or nothing when the
/// file is not the plain single-part layout: the offset table, then every
/// block after its 4-byte y and 4-byte size, one after another to the end of
/// the file. The table must point at exactly those positions and each block
/// header must repeat the y and size the reader returned, so the offsets name
/// the bytes the reader read.
fn block_offsets_in_file(data: &[u8], counts: &[u32], y_coordinates: &[i32]) -> Vec<u32> {
    let stored = counts
        .iter()
        .try_fold(0usize, |sum, &count| sum.checked_add(count as usize + 8));
    let table_bytes = counts.len().checked_mul(8);
    let (Some(stored), Some(table_bytes)) = (stored, table_bytes) else {
        return Vec::new();
    };
    let Some(first) = data.len().checked_sub(stored) else {
        return Vec::new();
    };
    let Some(table) = first.checked_sub(table_bytes) else {
        return Vec::new();
    };
    let mut offsets = Vec::with_capacity(counts.len());
    let mut position = first;
    for (index, (&count, &y)) in counts.iter().zip(y_coordinates).enumerate() {
        let entry = table + index * 8;
        let listed = u64::from_le_bytes(data[entry..entry + 8].try_into().unwrap_or_default());
        let matches = listed == position as u64
            && data[position..position + 4] == y.to_le_bytes()
            && data[position + 4..position + 8] == count.to_le_bytes();
        let Ok(offset) = u32::try_from(position + 8) else {
            return Vec::new();
        };
        if !matches {
            return Vec::new();
        }
        offsets.push(offset);
        position += 8 + count as usize;
    }
    offsets
}

/// Inflate a contiguous group of one-channel Float32 ZIP16 blocks. The caller
/// distributes disjoint groups across Web Workers and concatenates the raw
/// little-endian float bytes in row order.
pub(crate) fn decode_zip_f32_blocks(
    blob: &[u8],
    counts: &[u32],
    rows: &[u32],
    width: u32,
) -> Result<Vec<u8>, DecodeError> {
    let row_bytes = (width as usize)
        .checked_mul(4)
        .ok_or_else(|| DecodeError::new("EXR ZIP output size overflow"))?;
    decode_zip_blocks(blob, counts, rows, row_bytes)
}

/// EXR pixel types, as the file stores them.
pub(crate) const EXR_U32: u32 = 0;
pub(crate) const EXR_F16: u32 = 1;
pub(crate) const EXR_F32: u32 = 2;

fn exr_sample_bytes(kind: u32) -> usize {
    if kind == EXR_F16 {
        2
    } else {
        4
    }
}

/// Inflate ZIP16 blocks of `row_bytes`-byte rows, returning those rows' bytes.
fn decode_zip_blocks(
    blob: &[u8],
    counts: &[u32],
    rows: &[u32],
    row_bytes: usize,
) -> Result<Vec<u8>, DecodeError> {
    if counts.len() != rows.len() || row_bytes == 0 {
        return Err(DecodeError::new("Invalid EXR ZIP block range"));
    }
    let total_rows = rows.iter().try_fold(0usize, |sum, &value| {
        sum.checked_add(value as usize)
            .ok_or_else(|| DecodeError::new("EXR ZIP row count overflow"))
    })?;
    let total_bytes = total_rows
        .checked_mul(row_bytes)
        .ok_or_else(|| DecodeError::new("EXR ZIP output size overflow"))?;
    let mut output = Vec::with_capacity(total_bytes);
    let mut input_offset = 0usize;

    for (&count, &row_count) in counts.iter().zip(rows) {
        let input_end = input_offset
            .checked_add(count as usize)
            .filter(|&end| end <= blob.len())
            .ok_or_else(|| DecodeError::new("EXR ZIP block exceeds its compressed range"))?;
        let expected = (row_count as usize)
            .checked_mul(row_bytes)
            .ok_or_else(|| DecodeError::new("EXR ZIP block size overflow"))?;
        let source = &blob[input_offset..input_end];
        let mut bytes = if source.len() == expected {
            source.to_vec()
        } else {
            let options = zune_inflate::DeflateOptions::default()
                .set_limit(expected)
                .set_size_hint(expected);
            let mut decoder = zune_inflate::DeflateDecoder::new_with_options(source, options);
            decoder
                .decode_zlib()
                .map_err(|_| DecodeError::new("Malformed EXR ZIP block"))?
        };
        if bytes.len() != expected {
            return Err(DecodeError::new(
                "EXR ZIP block decompressed to the wrong size",
            ));
        }
        if source.len() != expected {
            exr_zip_differences_to_samples(&mut bytes);
            exr_zip_interleave_byte_blocks(&mut bytes);
        }
        output.extend_from_slice(&bytes);
        input_offset = input_end;
    }
    if input_offset != blob.len() {
        return Err(DecodeError::new(
            "EXR ZIP range contains trailing compressed bytes",
        ));
    }
    Ok(output)
}

/// Rows of a multi-channel ZIP16 image as `decode_exr_impl` shows them: the
/// `selection` (indices into the file's channel order; -1 for a missing
/// channel, filled with 1.0) interleaved per pixel as f32 (half floats and
/// integers converted as `decode_exr_impl` converts them), with
/// `compute_min_max_f32`'s range over them. The ranges of row bands merge by
/// min and max into the whole image's range.
pub(crate) fn decode_zip_f32_blocks_selected(
    blob: &[u8],
    counts: &[u32],
    rows: &[u32],
    width: u32,
    kinds: &[u32],
    selection: &[i32],
) -> Result<(Vec<f32>, f64, f64), DecodeError> {
    check_exr_selection(kinds, selection)?;
    let width = width as usize;
    let (plane_starts, row_bytes) = exr_row_layout(width, kinds)?;
    let bytes = decode_zip_blocks(blob, counts, rows, row_bytes)?;
    select_rows(&bytes, row_bytes, &plane_starts, width, kinds, selection)
}

/// Where each channel's run of `width` samples starts within a decoded row,
/// and the row's size: channels one after another, as EXR stores them.
fn exr_row_layout(width: usize, kinds: &[u32]) -> Result<(Vec<usize>, usize), DecodeError> {
    let mut plane_starts = Vec::with_capacity(kinds.len());
    let mut row_bytes = 0usize;
    for &kind in kinds {
        plane_starts.push(row_bytes);
        row_bytes = width
            .checked_mul(exr_sample_bytes(kind))
            .and_then(|bytes| row_bytes.checked_add(bytes))
            .ok_or_else(|| DecodeError::new("EXR block output size overflow"))?;
    }
    Ok((plane_starts, row_bytes))
}

fn check_exr_selection(kinds: &[u32], selection: &[i32]) -> Result<(), DecodeError> {
    if selection.is_empty()
        || kinds.iter().any(|&kind| kind > EXR_F32)
        || selection
            .iter()
            .any(|&index| usize::try_from(index).is_ok_and(|index| index >= kinds.len()))
    {
        return Err(DecodeError::new("Invalid EXR channel selection"));
    }
    Ok(())
}

/// Blocks of any scanline codec the `exr` crate reads, decompressed by its
/// own block decoder (as its image reader does for `decode_exr_impl`), then
/// selected and converted as [`decode_zip_f32_blocks_selected`] does. The
/// blocks are the consecutive ones starting at `y_coordinates[0]`.
pub(crate) fn decode_blocks_selected(
    header: &[u8],
    blob: &[u8],
    counts: &[u32],
    y_coordinates: &[i32],
    width: u32,
    kinds: &[u32],
    selection: &[i32],
) -> Result<(Vec<f32>, f64, f64), DecodeError> {
    use exr::block::chunk::{Chunk, CompressedBlock, CompressedScanLineBlock};
    use exr::block::UncompressedBlock;

    check_exr_selection(kinds, selection)?;
    // The block decoder returns native-endian samples; `select_rows` reads
    // little-endian ones, which is what every supported target stores.
    if cfg!(target_endian = "big") {
        return Err(DecodeError::new(
            "EXR block plan needs a little-endian host",
        ));
    }
    if counts.len() != y_coordinates.len() || counts.is_empty() {
        return Err(DecodeError::new("Invalid EXR block range"));
    }
    let meta = exr::meta::MetaData::read_from_buffered(Cursor::new(header), false)
        .map_err(|e| DecodeError::new(format!("Failed to read EXR header: {e}")))?;
    let part = match meta.headers.as_slice() {
        [part] => part,
        _ => return Err(DecodeError::new("EXR block plan needs a single-part file")),
    };
    let width = width as usize;
    if part.layer_size.0 != width || part.channels.list.len() != kinds.len() {
        return Err(DecodeError::new("EXR blocks do not match their header"));
    }
    let (plane_starts, row_bytes) = exr_row_layout(width, kinds)?;
    let lines = part.compression.scan_lines_per_block();
    let mut bytes = Vec::new();
    let mut input_offset = 0usize;
    for (index, (&count, &y)) in counts.iter().zip(y_coordinates).enumerate() {
        // Consecutive blocks only: the rows are concatenated in this order.
        let expected_y = i64::from(y_coordinates[0]) + (index * lines) as i64;
        if i64::from(y) != expected_y {
            return Err(DecodeError::new("EXR blocks are not consecutive"));
        }
        let input_end = input_offset
            .checked_add(count as usize)
            .filter(|&end| end <= blob.len())
            .ok_or_else(|| DecodeError::new("EXR block exceeds its compressed range"))?;
        let chunk = Chunk {
            layer_index: 0,
            compressed_block: CompressedBlock::ScanLine(CompressedScanLineBlock {
                y_coordinate: y,
                compressed_pixels_le: blob[input_offset..input_end].to_vec(),
            }),
        };
        let block = UncompressedBlock::decompress_chunk(chunk, &meta, false)
            .map_err(|e| DecodeError::new(format!("Malformed EXR block: {e}")))?;
        let rows = block.index.pixel_size.1;
        if block.index.pixel_size.0 != width || block.data.len() != rows * row_bytes {
            return Err(DecodeError::new("EXR block decompressed to the wrong size"));
        }
        if bytes.is_empty() {
            bytes = block.data;
        } else {
            bytes.extend_from_slice(&block.data);
        }
        input_offset = input_end;
    }
    if input_offset != blob.len() {
        return Err(DecodeError::new(
            "EXR range contains trailing compressed bytes",
        ));
    }
    select_rows(&bytes, row_bytes, &plane_starts, width, kinds, selection)
}

/// Decoded rows (`row_bytes` each, channel runs at `plane_starts`) shown as
/// `decode_exr_impl` shows them: the `selection` interleaved per pixel as f32,
/// with `compute_min_max_f32`'s range over them.
fn select_rows(
    bytes: &[u8],
    row_bytes: usize,
    plane_starts: &[usize],
    width: usize,
    kinds: &[u32],
    selection: &[i32],
) -> Result<(Vec<f32>, f64, f64), DecodeError> {
    let total_rows = bytes.len() / row_bytes;
    let out_channels = selection.len();
    let mut output = vec![0.0f32; total_rows * width * out_channels];
    for row in 0..total_rows {
        let source_row = &bytes[row * row_bytes..(row + 1) * row_bytes];
        let target_row = &mut output[row * width * out_channels..(row + 1) * width * out_channels];
        for (out_channel, &index) in selection.iter().enumerate() {
            // A negative index is a channel the file lacks: shown as 1.0.
            let Ok(index) = usize::try_from(index) else {
                for x in 0..width {
                    target_row[x * out_channels + out_channel] = 1.0;
                }
                continue;
            };
            let kind = kinds[index];
            let start = plane_starts[index];
            let plane = &source_row[start..start + width * exr_sample_bytes(kind)];
            let targets = target_row
                .iter_mut()
                .skip(out_channel)
                .step_by(out_channels);
            if kind == EXR_F16 {
                for (target, sample) in targets.zip(plane.as_chunks::<2>().0) {
                    *target =
                        exr::prelude::f16::from_bits(u16::from_le_bytes([sample[0], sample[1]]))
                            .to_f32();
                }
            } else if kind == EXR_F32 {
                for (target, sample) in targets.zip(plane.as_chunks::<4>().0) {
                    *target = f32::from_le_bytes([sample[0], sample[1], sample[2], sample[3]]);
                }
            } else {
                #[allow(clippy::cast_precision_loss)] // as decode_exr_impl converts integers
                for (target, sample) in targets.zip(plane.as_chunks::<4>().0) {
                    *target =
                        u32::from_le_bytes([sample[0], sample[1], sample[2], sample[3]]) as f32;
                }
            }
        }
    }
    #[allow(clippy::cast_possible_truncation)] // bounded by the decoded image size
    let (min, max) = crate::pipeline::stats::compute_min_max_f32(
        &output,
        width as u32,
        total_rows as u32,
        out_channels as u32,
    );
    Ok((output, min, max))
}

fn exr_zip_differences_to_samples(bytes: &mut [u8]) {
    if bytes.len() < 2 {
        return;
    }
    let mut previous = bytes[0] as i16;
    for byte in &mut bytes[1..] {
        let sample = (previous + *byte as i16 - 128) as u8;
        *byte = sample;
        previous = sample as i16;
    }
}

fn exr_zip_interleave_byte_blocks(bytes: &mut [u8]) {
    let separated = bytes.to_vec();
    let split = separated.len().div_ceil(2);
    let (first, second) = separated.split_at(split);
    for index in 0..second.len() {
        bytes[index * 2] = first[index];
        bytes[index * 2 + 1] = second[index];
    }
    if first.len() > second.len() {
        bytes[bytes.len() - 1] = first[first.len() - 1];
    }
}

/// Refuse a part whose decoded channels the file could not plausibly hold.
/// The `exr` reader allocates every channel's samples from the header's data
/// window before it reads a block, so a damaged 2 KB file declaring a
/// 738-million-pixel row aborted the process instead of failing. Real files
/// stay far below the bound: even DWA, which stores one DC value per 8x8
/// block before zlib, compresses a flat image by well under 2^17.
fn check_exr_part_size(
    header: &exr::meta::header::Header,
    file_len: usize,
) -> Result<(), DecodeError> {
    use exr::compression::Compression;
    const FLOOR_BYTES: u64 = 256 << 20;
    // The most each codec can expand its input. Deflate stops near 1032:1;
    // RLE spends two bytes on a run of at most 128; PIZ's Huffman run code
    // spends at least nine bits on 255 repeated 16-bit values; B44 stores a
    // flat 4x4 half block in three bytes. DWA keeps one DC value per 8x8
    // block before deflating it, and newer codecs get the same allowance.
    let max_ratio: u64 = match header.compression {
        Compression::Uncompressed => 1,
        Compression::RLE => 64,
        Compression::B44 | Compression::B44A => 16,
        Compression::ZIP1 | Compression::ZIP16 | Compression::PXR24 => 1 << 11,
        Compression::PIZ => 1 << 10,
        _ => 1 << 17,
    };
    // Stored bytes: a subsampled channel keeps one sample per sampling cell.
    let (width, height) = (header.layer_size.0 as u64, header.layer_size.1 as u64);
    let decoded: u64 = header
        .channels
        .list
        .iter()
        .map(|channel| {
            let bytes = match channel.sample_type {
                exr::meta::attribute::SampleType::F16 => 2,
                _ => 4,
            };
            let columns = width.div_ceil(channel.sampling.0.max(1) as u64);
            let rows = height.div_ceil(channel.sampling.1.max(1) as u64);
            columns.saturating_mul(rows).saturating_mul(bytes)
        })
        .fold(0u64, u64::saturating_add);
    let limit = (file_len as u64).saturating_mul(max_ratio).max(FLOOR_BYTES);
    if decoded > limit {
        return Err(DecodeError::new(format!(
            "EXR data window {}x{} is too large for a {} byte file; the header is likely damaged",
            header.layer_size.0, header.layer_size.1, file_len
        )));
    }
    Ok(())
}

/// Decode an EXR, showing the channel group `group` of
/// [`exr_choose_part_group`] (clamped; 0 is the default display).
pub(crate) fn decode_exr_impl(
    data: &[u8],
    planar: bool,
    group: u32,
) -> Result<ExrResult, DecodeError> {
    decode_exr_labelled(data, planar, group, "")
}

/// [`decode_exr_impl`] showing the group labelled `label` when the file has
/// one (the layer a user was viewing in the previous frame of a sequence),
/// else group `group`.
pub(crate) fn decode_exr_labelled(
    data: &[u8],
    planar: bool,
    group: u32,
    label: &str,
) -> Result<ExrResult, DecodeError> {
    use exr::prelude::*;

    let start_time = crate::time::now_ms();
    // ZSTD and HTJ2K (OpenEXR 3.4+) chunks are decoded here; the rest of the
    // decode reads the same file with raw chunks. Only a file whose headers
    // read cleanly and name one of them takes this path: any other damage
    // keeps the `exr` crate's error, which the webview's fallback relies on.
    let decompressed = if crate::formats::exr_zstd::needs_rewrite(data) {
        crate::formats::exr_zstd::decompress_zstd_parts(data)?
    } else {
        None
    };
    let rewritten = decompressed.is_some();
    let data = decompressed.as_deref().unwrap_or(data);
    // A rewritten HTJ2K part keeps its compression code over raw chunks.
    if let Some(name) = newer_exr_compression(data).filter(|_| !rewritten) {
        return Err(DecodeError::new(format!(
            "EXR uses {name} compression (OpenEXR 3.4 or newer), which this viewer cannot decode yet"
        )));
    }
    let headers = exr::meta::MetaData::read_from_buffered(Cursor::new(data), false)
        .map_err(|e| DecodeError::new(format!("Failed to decode EXR: {}", e)))?
        .headers;
    let Some((part, selection, metadata_json)) = exr_choose_part_group(&headers, group, label)
    else {
        return Err(DecodeError::new(
            if headers.iter().all(|header| header.deep) {
                "EXR holds only deep data, which this viewer cannot show"
            } else {
                "EXR has no displayable channels"
            },
        ));
    };
    check_exr_part_size(&headers[part], data.len())?;
    if selection.luminance_chroma
        || crate::formats::exr_subsampled::has_subsampled_channels(&headers[part])
    {
        return decode_exr_sampled_part(
            data,
            &headers[part],
            part,
            &selection,
            planar,
            metadata_json,
            start_time,
        );
    }
    // Only the shown channels are kept: a 16-channel multilayer render held
    // all 16 at full resolution to show four of them.
    let mut shown = vec![false; headers[part].channels.list.len()];
    for &index in selection.source_indices.iter().flatten() {
        shown[index] = true;
    }
    let image = ReadOnePart {
        read_channels: ReadShownChannels { shown },
        part,
    }
    .all_attributes()
    .from_buffered(Cursor::new(data))
    .map_err(|e| DecodeError::new(format!("Failed to decode EXR: {}", e)))?;
    let read_time = crate::time::now_ms() - start_time;
    let pack_start = crate::time::now_ms();

    let layer = image.layer_data;
    let width = layer.size.0;
    let height = layer.size.1;
    if width == 0 || height == 0 {
        return Err(DecodeError::new("EXR has empty dimensions"));
    }

    let channels = layer.channel_data.list;
    if channels.is_empty() {
        return Err(DecodeError::new("EXR has no flat channels"));
    }

    let pixel_count = width
        .checked_mul(height)
        .ok_or_else(|| DecodeError::new("EXR dimensions overflow"))?;
    let channel_names: Vec<String> = channels
        .iter()
        .map(|channel| channel.name.to_string())
        .collect();
    // The selection indexes the part's header channel list, which the decoded
    // channels follow.
    let listed = headers[part]
        .channels
        .list
        .iter()
        .map(|channel| channel.name.to_string());
    if !listed.eq(channel_names.iter().cloned()) {
        return Err(DecodeError::new(
            "EXR decoded channels differ from its header",
        ));
    }

    for &index in selection.source_indices.iter().flatten() {
        let channel = &channels[index];
        if channel.sampling.0 != 1 || channel.sampling.1 != 1 {
            return Err(DecodeError::new(
                "Subsampled EXR channels are not supported by the Rust fast path",
            ));
        }
        if channel.sample_data.len() < pixel_count {
            return Err(DecodeError::new(
                "EXR channel sample count is smaller than the image dimensions",
            ));
        }
    }

    let all_tags_json = extract_exr_tags_json(&image.attributes, &layer.attributes);
    let samples = channels
        .into_iter()
        .map(|channel| channel.sample_data)
        .collect();
    pack_exr_result(
        samples,
        &selection,
        planar,
        ExrPackInfo {
            width,
            height,
            channel_names,
            all_tags_json,
            metadata_json,
            start_time,
            read_time,
            pack_start,
        },
    )
}

/// [`decode_exr_labelled`] for a part the `exr` crate's image reader refuses:
/// one with subsampled channels, or a luminance/chroma image to show as
/// colour (see `exr_subsampled`).
fn decode_exr_sampled_part(
    data: &[u8],
    header: &exr::meta::header::Header,
    part: usize,
    selection: &ExrChannelSelection,
    planar: bool,
    metadata_json: String,
    start_time: f64,
) -> Result<ExrResult, DecodeError> {
    use crate::formats::exr_subsampled::{
        luminance_chroma_to_rgb, luminance_weights, read_sampled_channels, upsample,
    };

    let width = header.layer_size.0;
    let height = header.layer_size.1;
    if width.checked_mul(height).is_none() {
        return Err(DecodeError::new("EXR dimensions overflow"));
    }
    let channel_names: Vec<String> = header
        .channels
        .list
        .iter()
        .map(|channel| channel.name.to_string())
        .collect();
    let mut wanted = vec![false; channel_names.len()];
    for &index in selection.source_indices.iter().flatten() {
        wanted[index] = true;
    }
    let mut decoded = read_sampled_channels(data, part, &wanted)?;
    let read_time = crate::time::now_ms() - start_time;
    let pack_start = crate::time::now_ms();
    let mut take = |index: usize| {
        decoded[index]
            .take()
            .ok_or_else(|| DecodeError::new("EXR channel was not decoded"))
    };
    let samples: Vec<FlatSamples> = if selection.luminance_chroma {
        let indices: Vec<usize> = selection.source_indices.iter().flatten().copied().collect();
        let (y, ry, by) = (take(indices[0])?, take(indices[1])?, take(indices[2])?);
        let a = indices.get(3).map(|&index| take(index)).transpose()?;
        let yw = luminance_weights(header.shared_attributes.chromaticities);
        luminance_chroma_to_rgb(width, height, yw, y, ry, by, a)?
    } else {
        let mut planes = Vec::with_capacity(selection.source_indices.len());
        for source in &selection.source_indices {
            planes.push(match source {
                // A channel listed twice is decoded once; repeat it.
                Some(index) => match decoded[*index].take() {
                    Some(channel) => upsample(channel, width, height),
                    None => planes
                        .iter()
                        .zip(&selection.source_indices)
                        .find(|(_, other)| *other == source)
                        .map(|(plane, _): (&FlatSamples, _)| plane.clone())
                        .ok_or_else(|| DecodeError::new("EXR channel was not decoded"))?,
                },
                None => FlatSamples::F32(vec![1.0; width * height]),
            });
        }
        planes
    };
    // The planes are already in display order.
    let shown = ExrChannelSelection {
        source_indices: (0..samples.len()).map(Some).collect(),
        displayed_names: selection.displayed_names.clone(),
        luminance_chroma: false,
    };
    let all_tags_json = extract_exr_tags_json(&header.shared_attributes, &header.own_attributes);
    pack_exr_result(
        samples,
        &shown,
        planar,
        ExrPackInfo {
            width,
            height,
            channel_names,
            all_tags_json,
            metadata_json,
            start_time,
            read_time,
            pack_start,
        },
    )
}

/// What [`pack_exr_result`] reports besides the samples.
struct ExrPackInfo {
    width: usize,
    height: usize,
    channel_names: Vec<String>,
    all_tags_json: String,
    metadata_json: String,
    start_time: f64,
    read_time: f64,
    pack_start: f64,
}

/// The shown channels of `channels` (indexed like the part's channel list,
/// each `width * height` samples), interleaved, or kept planar, as an
/// [`ExrResult`] with their range.
fn pack_exr_result(
    mut channels: Vec<FlatSamples>,
    selection: &ExrChannelSelection,
    planar: bool,
    info: ExrPackInfo,
) -> Result<ExrResult, DecodeError> {
    let ExrPackInfo {
        width,
        height,
        channel_names,
        all_tags_json,
        metadata_json,
        start_time,
        read_time,
        pack_start,
    } = info;
    let pixel_count = width * height;
    // The output is always f32; `data_type` reports the source precision so the
    // viewer can describe a half-float file as half float.
    let all_half = selection
        .source_indices
        .iter()
        .flatten()
        .all(|&index| matches!(channels[index], FlatSamples::F16(_)));
    let output_channels = selection.source_indices.len();
    let format = if output_channels == 1 { 1028 } else { 1023 };
    if planar && output_channels > 1 {
        // Move the displayed channels out of the layer, once each, and range
        // them a band at a time over the same interleaved samples a whole
        // pack would scan.
        let mut held: Vec<FlatSamples> = Vec::new();
        let mut taken: Vec<(usize, usize)> = Vec::new();
        let sources = selection
            .source_indices
            .iter()
            .map(|source| {
                source.map(|index| {
                    if let Some(&(_, slot)) = taken.iter().find(|(from, _)| *from == index) {
                        slot
                    } else {
                        held.push(mem::replace(
                            &mut channels[index],
                            FlatSamples::F32(Vec::new()),
                        ));
                        taken.push((index, held.len() - 1));
                        held.len() - 1
                    }
                })
            })
            .collect();
        let planar = ExrPlanar {
            channels: held,
            sources,
            pixel_count,
        };
        let (range_min, range_max) = planar.range();
        let pack_time = crate::time::now_ms() - pack_start;
        let total_time = crate::time::now_ms() - start_time;
        return Ok(ExrResult {
            width: width as u32,
            height: height as u32,
            channels: output_channels as u32,
            data_f32: Vec::new(),
            channel_names_csv: channel_names.join(","),
            displayed_channels_csv: selection.displayed_names.join(","),
            format,
            data_min: range_min,
            data_max: range_max,
            data_type: if all_half { 1016 } else { 1015 },
            timing_read_ms: read_time,
            timing_pack_ms: pack_time,
            timing_total_ms: total_time,
            all_tags_json,
            metadata_json,
            planar: Some(planar),
        });
    }
    let interleaved = if output_channels == 1 {
        let source_index = selection.source_indices[0].ok_or_else(|| {
            DecodeError::new("EXR grayscale selection unexpectedly has no source channel")
        })?;
        let samples = mem::replace(&mut channels[source_index], FlatSamples::F32(Vec::new()));
        exr_samples_into_f32_vec(samples, pixel_count)
    } else {
        let mut interleaved = vec![0.0f32; pixel_count * output_channels];
        for (out_channel, source_index) in selection.source_indices.iter().enumerate() {
            if let Some(source_index) = source_index {
                copy_exr_channel_to_interleaved(
                    &channels[*source_index],
                    &mut interleaved,
                    out_channel,
                    output_channels,
                    pixel_count,
                );
            } else {
                fill_exr_interleaved_channel(
                    &mut interleaved,
                    out_channel,
                    output_channels,
                    pixel_count,
                    1.0,
                );
            }
        }
        interleaved
    };

    // Computed here rather than in the webview: the samples are already hot in
    // cache from the interleave above, and the JS fallback was a second full
    // pass over the whole image (~50ms at 5120x5120).
    let (range_min, range_max) = crate::pipeline::stats::compute_min_max_f32(
        &interleaved,
        width as u32,
        height as u32,
        output_channels as u32,
    );
    let pack_time = crate::time::now_ms() - pack_start;
    let total_time = crate::time::now_ms() - start_time;

    Ok(ExrResult {
        width: width as u32,
        height: height as u32,
        channels: output_channels as u32,
        data_f32: interleaved,
        channel_names_csv: channel_names.join(","),
        displayed_channels_csv: selection.displayed_names.join(","),
        format,
        data_min: range_min,
        data_max: range_max,
        data_type: if all_half { 1016 } else { 1015 },
        timing_read_ms: read_time,
        timing_pack_ms: pack_time,
        timing_total_ms: total_time,
        all_tags_json,
        metadata_json,
        planar: None,
    })
}

/// The name of a compression method added after the `exr` crate's set
/// (`HTJ2K`, lossless J2K, `ZSTD`), read from the first header's `compression`
/// attribute. The crate reports these as an unknown method, which tells the
/// user nothing about why an otherwise valid file does not open.
fn newer_exr_compression(data: &[u8]) -> Option<&'static str> {
    const ATTRIBUTE: &[u8] = b"compression\0compression\0";
    // Magic and version, then `name\0type\0size value` attributes until an
    // empty name ends the header.
    let mut pos = 8;
    while pos < data.len() && data[pos] != 0 {
        if data[pos..].starts_with(ATTRIBUTE) {
            let value = pos + ATTRIBUTE.len() + 4;
            return match data.get(value)? {
                10 => Some("HTJ2K (256-line)"),
                11 => Some("HTJ2K (32-line)"),
                12 => Some("lossless JPEG 2000"),
                _ => None,
            };
        }
        let name_end = pos + data.get(pos..)?.iter().position(|&b| b == 0)?;
        let type_end = name_end + 1 + data.get(name_end + 1..)?.iter().position(|&b| b == 0)?;
        let size_bytes: [u8; 4] = data.get(type_end + 1..type_end + 5)?.try_into().ok()?;
        let size = usize::try_from(i32::from_le_bytes(size_bytes)).ok()?;
        pos = (type_end + 5).checked_add(size)?;
    }
    None
}

struct ExrChannelSelection {
    source_indices: Vec<Option<usize>>,
    displayed_names: Vec<String>,
    /// `source_indices` are a luminance/chroma image's Y, RY and BY (and A),
    /// shown as the RGB(A) they encode.
    luminance_chroma: bool,
}

/// A luminance/chroma image among `members` (channel indices sharing one
/// layer prefix): its `Y`, `RY` and `BY`, and `A` when present, as OpenEXR's
/// RGBA interface finds them.
fn exr_luminance_chroma(channel_names: &[String], members: &[usize]) -> Option<Vec<usize>> {
    let find = |base: &str| {
        members
            .iter()
            .copied()
            .find(|&index| exr_base_channel_name(&channel_names[index]) == base)
    };
    let (y, ry, by) = (find("Y")?, find("RY")?, find("BY")?);
    let mut indices = vec![y, ry, by];
    indices.extend(find("A"));
    Some(indices)
}

/// The selection showing a luminance/chroma image as colour, its channels
/// named as the red, green and blue (and alpha) they become.
fn exr_luminance_chroma_selection(
    channel_names: &[String],
    indices: Vec<usize>,
) -> ExrChannelSelection {
    let prefix = exr_layer_prefix(&channel_names[indices[0]]);
    let displayed_names = ["R", "G", "B", "A"][..indices.len()]
        .iter()
        .map(|base| {
            if prefix.is_empty() {
                (*base).to_string()
            } else {
                format!("{prefix}.{base}")
            }
        })
        .collect();
    ExrChannelSelection {
        source_indices: indices.into_iter().map(Some).collect(),
        displayed_names,
        luminance_chroma: true,
    }
}

/// The red, green, blue (and alpha) channels a file opens on, all from ONE
/// layer: the root, else a layer renderers use for the finished picture, else
/// the first complete one. EXR stores names sorted, so picking each colour on
/// its own put `DiffuseLighting.R` beside the root `B`, a picture that exists
/// in no layer of the file, or gave an RGB render a cryptomatte's alpha.
fn exr_display_rgb(channel_names: &[String]) -> Option<Vec<usize>> {
    const PICTURE_LAYERS: [&str; 4] = ["combined", "beauty", "rgba", "main"];
    let layer_rgb = |layer: &str| {
        let find = |base: &str| {
            channel_names.iter().position(|name| {
                exr_base_channel_name(name) == base && exr_layer_prefix(name) == layer
            })
        };
        let mut indices = vec![find("R")?, find("G")?, find("B")?];
        indices.extend(find("A"));
        Some(indices)
    };
    if let Some(root) = layer_rgb("") {
        return Some(root);
    }
    let reds = || {
        channel_names
            .iter()
            .filter(|name| exr_base_channel_name(name) == "R")
            .map(|name| exr_layer_prefix(name))
    };
    reds()
        .filter(|layer| {
            let name = exr_base_channel_name(layer);
            name == "C" || PICTURE_LAYERS.contains(&name.to_ascii_lowercase().as_str())
        })
        .find_map(layer_rgb)
        .or_else(|| reds().find_map(layer_rgb))
}

fn select_exr_display_channels(channel_names: &[String]) -> ExrChannelSelection {
    // A file without alpha stays three channels: padding it with a constant
    // 1.0 cost a quarter more memory for every decoded RGB image. The
    // viewer reports that implied opaque alpha where it is shown.
    if let Some(indices) = exr_display_rgb(channel_names) {
        return ExrChannelSelection {
            displayed_names: indices
                .iter()
                .map(|&index| channel_names[index].clone())
                .collect(),
            source_indices: indices.into_iter().map(Some).collect(),
            luminance_chroma: false,
        };
    }

    let mut y = None;
    let mut a = None;
    for (index, name) in channel_names.iter().enumerate() {
        match exr_base_channel_name(name) {
            "A" => a.get_or_insert(index),
            "Y" | "Z" | "z" | "depth" | "Depth" | "DEPTH" => y.get_or_insert(index),
            _ if channel_names.len() == 1 => y.get_or_insert(index),
            _ => continue,
        };
    }

    // Luminance with subsampled chroma (OpenEXR's `WRITE_YC`/`WRITE_YCA`):
    // the colour it encodes, as every OpenEXR-based viewer shows it.
    if let Some(index) = y {
        let prefix = exr_layer_prefix(&channel_names[index]);
        let members: Vec<usize> = (0..channel_names.len())
            .filter(|&member| exr_layer_prefix(&channel_names[member]) == prefix)
            .collect();
        if exr_base_channel_name(&channel_names[index]) == "Y" {
            if let Some(indices) = exr_luminance_chroma(channel_names, &members) {
                return exr_luminance_chroma_selection(channel_names, indices);
            }
        }
    }

    if let Some(index) = y {
        return ExrChannelSelection {
            source_indices: vec![Some(index)],
            displayed_names: vec![channel_names[index].clone()],
            luminance_chroma: false,
        };
    }

    for (index, name) in channel_names.iter().enumerate() {
        let base = exr_base_channel_name(name);
        if base == "R" || base == "G" || base == "B" {
            return ExrChannelSelection {
                source_indices: vec![Some(index)],
                displayed_names: vec![channel_names[index].clone()],
                luminance_chroma: false,
            };
        }
    }

    // Nothing recognisable (an alpha-only matte, or AOVs with their own names
    // such as `c00`..`c11`): show the alpha channel, else the first channel,
    // as grayscale rather than refusing a file every other viewer opens.
    match a.or(if channel_names.is_empty() {
        None
    } else {
        Some(0)
    }) {
        Some(index) => ExrChannelSelection {
            source_indices: vec![Some(index)],
            displayed_names: vec![channel_names[index].clone()],
            luminance_chroma: false,
        },
        None => ExrChannelSelection {
            source_indices: Vec::new(),
            displayed_names: Vec::new(),
            luminance_chroma: false,
        },
    }
}

fn exr_base_channel_name(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or(name)
}

/// The layer a channel belongs to: everything before its last `.`, or ""
/// for a root channel (`ViewLayer.Normal.X` is in `ViewLayer.Normal`).
fn exr_layer_prefix(name: &str) -> &str {
    name.rfind('.').map_or("", |dot| &name[..dot])
}

/// The name of the "Channels" selector in the plane-navigation metadata.
pub(crate) const EXR_CHANNELS_SELECTOR: &str = "Channels";

/// One choice of the "Channels" selector: the channels it shows, in display
/// order, and its label.
pub(crate) struct ExrChannelGroup {
    pub(crate) label: String,
    selection: ExrChannelSelection,
}

/// Every way of looking at a file's channels, as the viewer's "Channels"
/// selector lists them.
///
/// Group 0 is always `select_exr_display_channels`, so a file opens exactly
/// as it did before the selector existed. Then, layer by layer (channels
/// sharing a prefix before their last `.`, in file order), each layer with a
/// red/green/blue set (plus alpha) or exactly three one-letter channels
/// (X/Y/Z normals and positions) is offered as one colour group, and every channel neither
/// group 0 nor such a group covers is offered on its own: the `Z` of an
/// RGBA+Z render, a Blender `ViewLayer.Depth.Z`, a four-channel motion
/// vector's components, named AOVs such as `albedo`. A plain RGB(A) file has
/// only group 0, so its viewer shows no selector.
pub(crate) fn exr_channel_groups(channel_names: &[String]) -> Vec<ExrChannelGroup> {
    let display = select_exr_display_channels(channel_names);
    if display.source_indices.is_empty() {
        return Vec::new();
    }
    let mut covered = vec![false; channel_names.len()];
    for &index in display.source_indices.iter().flatten() {
        covered[index] = true;
    }
    let display_set: Vec<usize> = display.source_indices.iter().flatten().copied().collect();
    let mut groups = vec![ExrChannelGroup {
        label: exr_selection_label(channel_names, &display),
        selection: display,
    }];

    let mut layers: Vec<&str> = Vec::new();
    for name in channel_names {
        let prefix = exr_layer_prefix(name);
        if !layers.contains(&prefix) {
            layers.push(prefix);
        }
    }
    for layer in layers {
        let members: Vec<usize> = (0..channel_names.len())
            .filter(|&index| exr_layer_prefix(&channel_names[index]) == layer)
            .collect();
        let luminance_chroma = exr_layer_composite(channel_names, &members)
            .is_none()
            .then(|| exr_luminance_chroma(channel_names, &members))
            .flatten();
        let composite = exr_layer_composite(channel_names, &members)
            .map(|composite| (composite, false))
            .or_else(|| luminance_chroma.clone().map(|composite| (composite, true)));
        if let Some((composite, is_luminance_chroma)) = composite {
            let mut sorted = composite.clone();
            sorted.sort_unstable();
            let mut shown = display_set.clone();
            shown.sort_unstable();
            if sorted != shown && composite.iter().any(|&index| !covered[index]) {
                for &index in &composite {
                    covered[index] = true;
                }
                groups.push(if is_luminance_chroma {
                    let selection = exr_luminance_chroma_selection(channel_names, composite);
                    ExrChannelGroup {
                        label: exr_selection_label(channel_names, &selection),
                        selection,
                    }
                } else {
                    exr_group(channel_names, composite)
                });
            }
        }
        // The luminance of a luminance/chroma image on its own; its chroma
        // channels, at half resolution, are only meaningful as colour.
        if let Some(indices) = luminance_chroma {
            let y = indices[0];
            if !groups.iter().any(|group| {
                !group.selection.luminance_chroma && group.selection.source_indices == [Some(y)]
            }) {
                groups.push(exr_group(channel_names, vec![y]));
            }
            for index in indices {
                covered[index] = true;
            }
        }
        for index in members {
            if !covered[index] {
                covered[index] = true;
                groups.push(exr_group(channel_names, vec![index]));
            }
        }
    }
    groups
}

/// A layer's channels shown together, in display order: its R, G, B (and A)
/// when it has them, else the components of a three-component vector layer.
fn exr_layer_composite(channel_names: &[String], members: &[usize]) -> Option<Vec<usize>> {
    let find = |base: &str| {
        members
            .iter()
            .copied()
            .find(|&index| exr_base_channel_name(&channel_names[index]) == base)
    };
    if let (Some(r), Some(g), Some(b)) = (find("R"), find("G"), find("B")) {
        let mut composite = vec![r, g, b];
        composite.extend(find("A"));
        return Some(composite);
    }
    // Three one-letter components (X/Y/Z normals and positions, U/V/W): one
    // vector, shown as colour. Three named AOVs stay separate.
    let vector = members.len() == 3
        && members
            .iter()
            .all(|&index| exr_base_channel_name(&channel_names[index]).chars().count() == 1);
    vector.then(|| members.to_vec())
}

fn exr_group(channel_names: &[String], indices: Vec<usize>) -> ExrChannelGroup {
    ExrChannelGroup {
        label: exr_group_label(channel_names, &indices),
        selection: ExrChannelSelection {
            displayed_names: indices
                .iter()
                .map(|&index| channel_names[index].clone())
                .collect(),
            source_indices: indices.into_iter().map(Some).collect(),
            luminance_chroma: false,
        },
    }
}

/// [`exr_group_label`], with a luminance/chroma image named by the colour it
/// shows (`RGBA`, `layer.RGB`).
fn exr_selection_label(channel_names: &[String], selection: &ExrChannelSelection) -> String {
    if selection.luminance_chroma {
        let bases: String = selection
            .displayed_names
            .iter()
            .map(|name| exr_base_channel_name(name))
            .collect();
        let prefix = exr_layer_prefix(&selection.displayed_names[0]);
        return if prefix.is_empty() {
            bases
        } else {
            format!("{prefix}.{bases}")
        };
    }
    let indices: Vec<usize> = selection.source_indices.iter().flatten().copied().collect();
    exr_group_label(channel_names, &indices)
}

/// A single channel by its full name; several by their shared layer and
/// their own names (`ViewLayer.Normal.XYZ`, or `RGBA` for root channels).
fn exr_group_label(channel_names: &[String], indices: &[usize]) -> String {
    if let [index] = indices {
        return channel_names[*index].clone();
    }
    let prefix = exr_layer_prefix(&channel_names[indices[0]]);
    let same_layer = indices
        .iter()
        .all(|&index| exr_layer_prefix(&channel_names[index]) == prefix);
    if !same_layer {
        return indices
            .iter()
            .map(|&index| channel_names[index].as_str())
            .collect::<Vec<_>>()
            .join(", ");
    }
    let bases: Vec<&str> = indices
        .iter()
        .map(|&index| exr_base_channel_name(&channel_names[index]))
        .collect();
    let joined = if bases.iter().all(|base| base.chars().count() == 1) {
        bases.concat()
    } else {
        bases.join(", ")
    };
    if prefix.is_empty() {
        joined
    } else {
        format!("{prefix}.{joined}")
    }
}

/// The name a part is listed under: its `name` attribute, else its position.
fn exr_part_name(header: &exr::meta::header::Header, index: usize) -> String {
    header
        .own_attributes
        .layer_name
        .as_ref()
        .map_or_else(|| format!("part {index}"), ToString::to_string)
}

/// Every channel group of every part a viewer can show (deep parts are
/// skipped), the requested one clamped into range, as the header index of
/// its part, its channels within that part, and the selector metadata.
///
/// A single-part file lists exactly [`exr_channel_groups`]. A multi-part file
/// lists each part's groups in turn, labelled with the part's name unless the
/// channel names already start with it (`beauty.RGBA`, `depth.Z`, and
/// `albedo.RGB` for a part `albedo` whose channels are `albedo.R` ...). Group
/// 0 is the first part's default display: the part a file always opened on.
/// A non-empty `label` naming one of the groups chooses it instead.
fn exr_choose_part_group(
    headers: &[exr::meta::header::Header],
    requested: u32,
    label: &str,
) -> Option<(usize, ExrChannelSelection, String)> {
    let shown: Vec<(usize, &exr::meta::header::Header)> = headers
        .iter()
        .enumerate()
        .filter(|(_, header)| !header.deep)
        .collect();
    let multi_part = shown.len() > 1;
    let mut groups: Vec<(usize, ExrChannelGroup)> = Vec::new();
    for (index, header) in &shown {
        let names: Vec<String> = header
            .channels
            .list
            .iter()
            .map(|channel| channel.name.to_string())
            .collect();
        let mut part_groups = exr_channel_groups(&names);
        // Only the first part's default display must stay the default. In a
        // later part it is dropped when other choices already show all of
        // its channels: a normals part lists `normal.XYZ`, not also its Y
        // alone as if it were luminance.
        if !groups.is_empty() && part_groups.len() > 1 {
            let covered = |index: &usize| {
                part_groups[1..]
                    .iter()
                    .any(|group| group.selection.source_indices.contains(&Some(*index)))
            };
            if part_groups[0]
                .selection
                .source_indices
                .iter()
                .flatten()
                .all(covered)
            {
                part_groups.remove(0);
            }
        }
        for mut group in part_groups {
            if multi_part {
                let part = exr_part_name(header, *index);
                if group.label != part && !group.label.starts_with(&format!("{part}.")) {
                    group.label = format!("{part}.{}", group.label);
                }
            }
            groups.push((*index, group));
        }
    }
    if groups.is_empty() {
        return None;
    }
    let chosen = groups
        .iter()
        .position(|(_, group)| !label.is_empty() && group.label == label)
        .unwrap_or_else(|| (requested as usize).min(groups.len() - 1));
    let part_name = multi_part.then(|| exr_part_name(&headers[groups[chosen].0], groups[chosen].0));
    let labels: Vec<&ExrChannelGroup> = groups.iter().map(|(_, group)| group).collect();
    let metadata = exr_groups_metadata_json(&labels, chosen, part_name.as_deref());
    let (part, group) = groups.swap_remove(chosen);
    Some((part, group.selection, metadata))
}

/// [`ReadFirstValidLayer`](exr::image::read::layers::ReadFirstValidLayer) for
/// one chosen part: only that part's blocks are decompressed.
struct ReadOnePart<C> {
    read_channels: C,
    part: usize,
}

struct OnePartReader<R> {
    channels: R,
    part: usize,
    attributes: exr::meta::header::LayerAttributes,
    size: exr::math::Vec2<usize>,
    encoding: exr::image::Encoding,
}

impl<'s, C> exr::image::read::image::ReadLayers<'s> for ReadOnePart<C>
where
    C: exr::image::read::layers::ReadChannels<'s>,
{
    type Layers =
        exr::image::Layer<<C::Reader as exr::image::read::layers::ChannelsReader>::Channels>;
    type Reader = OnePartReader<C::Reader>;

    fn create_layers_reader(
        &'s self,
        headers: &[exr::meta::header::Header],
    ) -> exr::error::Result<Self::Reader> {
        use exr::image::{Blocks, Encoding};
        use exr::meta::BlockDescription;
        let header = headers
            .get(self.part)
            .ok_or_else(|| exr::error::Error::Invalid("EXR part index".into()))?;
        Ok(OnePartReader {
            channels: self.read_channels.create_channels_reader(header)?,
            part: self.part,
            attributes: header.own_attributes.clone(),
            size: header.layer_size,
            encoding: Encoding {
                compression: header.compression,
                line_order: header.line_order,
                blocks: match header.blocks {
                    BlockDescription::ScanLines => Blocks::ScanLines,
                    BlockDescription::Tiles(tiles) => Blocks::Tiles(tiles.tile_size),
                },
            },
        })
    }
}

impl<R> exr::image::read::image::LayersReader for OnePartReader<R>
where
    R: exr::image::read::layers::ChannelsReader,
{
    type Layers = exr::image::Layer<R::Channels>;

    fn filter_block(
        &self,
        _: &exr::meta::MetaData,
        tile: exr::block::chunk::TileCoordinates,
        block: exr::block::BlockIndex,
    ) -> bool {
        block.layer == self.part && self.channels.filter_block(tile)
    }

    fn read_block(
        &mut self,
        headers: &[exr::meta::header::Header],
        block: exr::block::UncompressedBlock,
    ) -> exr::error::UnitResult {
        // The offset table placed this block in our part, but a damaged part
        // number inside the chunk can still name another one.
        if block.index.layer != self.part {
            return Err(exr::error::Error::Invalid(
                "block names a different part than its offset table".into(),
            ));
        }
        self.channels.read_block(&headers[self.part], block)
    }

    fn into_layers(self) -> Self::Layers {
        exr::image::Layer {
            channel_data: self.channels.into_channels(),
            attributes: self.attributes,
            size: self.size,
            encoding: self.encoding,
        }
    }
}

/// Every channel of a part, but samples only for the `shown` ones: the
/// others come back empty, keeping the decoded list in header order.
struct ReadShownChannels {
    shown: Vec<bool>,
}

struct ShownChannelsReader {
    channels: Vec<(
        exr::meta::attribute::ChannelDescription,
        Option<exr::image::read::samples::FlatSamplesReader>,
    )>,
}

impl exr::image::read::layers::ReadChannels<'_> for ReadShownChannels {
    type Reader = ShownChannelsReader;

    fn create_channels_reader(
        &self,
        header: &exr::meta::header::Header,
    ) -> exr::error::Result<Self::Reader> {
        use exr::image::read::any_channels::ReadSamples;
        let channels = header
            .channels
            .list
            .iter()
            .enumerate()
            .map(|(index, channel)| {
                let reader = if self.shown.get(index).copied().unwrap_or(false) {
                    Some(
                        exr::image::read::samples::ReadFlatSamples
                            .create_sample_reader(header, channel)?,
                    )
                } else {
                    None
                };
                Ok((channel.clone(), reader))
            })
            .collect::<exr::error::Result<_>>()?;
        Ok(ShownChannelsReader { channels })
    }
}

impl exr::image::read::layers::ChannelsReader for ShownChannelsReader {
    type Channels = exr::image::AnyChannels<FlatSamples>;

    fn filter_block(&self, tile: exr::block::chunk::TileCoordinates) -> bool {
        use exr::image::read::any_channels::SamplesReader;
        self.channels
            .iter()
            .filter_map(|(_, reader)| reader.as_ref())
            .any(|reader| reader.filter_block(tile))
    }

    fn read_block(
        &mut self,
        header: &exr::meta::header::Header,
        block: exr::block::UncompressedBlock,
    ) -> exr::error::UnitResult {
        use exr::image::read::any_channels::SamplesReader;
        // The crate slices each line out of the block without checking its
        // length, so a damaged header that disagrees with the stored block
        // would panic (an unrecoverable trap in WebAssembly).
        let needed = exr::block::lines::LineIndex::lines_in_block(block.index, &header.channels)
            .map(|(bytes, _)| bytes.end)
            .max()
            .unwrap_or(0);
        if needed > block.data.len() {
            return Err(exr::error::Error::Invalid(
                "block decompressed to fewer bytes than its header describes".into(),
            ));
        }
        for line in block.lines(&header.channels) {
            if let Some((_, Some(reader))) = self.channels.get_mut(line.location.channel) {
                reader.read_line(line)?;
            }
        }
        Ok(())
    }

    fn into_channels(self) -> Self::Channels {
        use exr::image::read::any_channels::SamplesReader;
        exr::image::AnyChannels {
            // Already in the header's (sorted) order.
            list: self
                .channels
                .into_iter()
                .map(|(channel, reader)| exr::image::AnyChannel {
                    sample_data: reader
                        .map_or(FlatSamples::F32(Vec::new()), SamplesReader::into_samples),
                    name: channel.name,
                    quantize_linearly: channel.quantize_linearly,
                    sampling: channel.sampling,
                })
                .collect(),
        }
    }
}

/// The requested group, clamped into range (as other plane selectors clamp an
/// out-of-range index), and the plane-navigation metadata describing it.
#[cfg(test)]
fn exr_choose_group(
    channel_names: &[String],
    requested: u32,
) -> Option<(ExrChannelSelection, String)> {
    let mut groups = exr_channel_groups(channel_names);
    if groups.is_empty() {
        return None;
    }
    let chosen = (requested as usize).min(groups.len() - 1);
    let metadata = exr_groups_metadata_json(&groups.iter().collect::<Vec<_>>(), chosen, None);
    Some((groups.swap_remove(chosen).selection, metadata))
}

/// `{"selectors":[{"name":"Channels",...}],"selectedIndices":{...},
/// "channelGroup":label}`: the same contract the CZI/ND2/LIF/SDT decoders
/// publish, so the viewer's plane overlay drives it unchanged.
fn exr_groups_metadata_json(
    groups: &[&ExrChannelGroup],
    chosen: usize,
    part: Option<&str>,
) -> String {
    use super::json_value::{to_json_string, JsonValue};
    #[allow(clippy::cast_precision_loss, reason = "a handful of channel groups")]
    let (size, value) = (groups.len() as f64, chosen as f64);
    let mut fields = vec![
        (
            "selectors".to_string(),
            JsonValue::Arr(vec![JsonValue::Obj(vec![
                (
                    "name".to_string(),
                    JsonValue::Str(EXR_CHANNELS_SELECTOR.to_string()),
                ),
                ("size".to_string(), JsonValue::Num(size)),
                ("value".to_string(), JsonValue::Num(value)),
                (
                    "labels".to_string(),
                    JsonValue::Arr(
                        groups
                            .iter()
                            .map(|group| JsonValue::Str(group.label.clone()))
                            .collect(),
                    ),
                ),
            ])]),
        ),
        (
            "selectedIndices".to_string(),
            JsonValue::Obj(vec![(
                EXR_CHANNELS_SELECTOR.to_string(),
                JsonValue::Num(value),
            )]),
        ),
        (
            "channelGroup".to_string(),
            JsonValue::Str(groups[chosen].label.clone()),
        ),
    ];
    if let Some(part) = part {
        fields.push(("exrPart".to_string(), JsonValue::Str(part.to_string())));
    }
    to_json_string(&JsonValue::Obj(fields))
}

/// A multi-channel EXR's displayed channels as decoded, interleaved on demand
/// (`decode_exr_planar_fast`).
pub struct ExrPlanar {
    /// Each displayed source channel once, in first-use order.
    channels: Vec<FlatSamples>,
    /// For each output channel, its entry in `channels`; `None` is shown as 1.
    sources: Vec<Option<usize>>,
    pixel_count: usize,
}

/// Pixels interleaved per band when ranging a planar image.
const PLANAR_RANGE_BAND: usize = 64 * 1024;

impl ExrPlanar {
    pub(crate) fn pixel_count(&self) -> usize {
        self.pixel_count
    }

    /// Interleave `out.len() / channels` pixels from `first`, as a whole
    /// pack writes them. False when the range runs past the image.
    pub(crate) fn pack_pixels_into(&self, first: usize, out: &mut [f32]) -> bool {
        let stride = self.sources.len();
        if stride == 0 || !out.len().is_multiple_of(stride) {
            return false;
        }
        let count = out.len() / stride;
        if first
            .checked_add(count)
            .is_none_or(|end| end > self.pixel_count)
        {
            return false;
        }
        for (out_channel, source) in self.sources.iter().enumerate() {
            match source {
                Some(slot) => copy_exr_channel_range_to_interleaved(
                    &self.channels[*slot],
                    out,
                    out_channel,
                    stride,
                    first,
                    count,
                ),
                None => fill_exr_interleaved_channel(out, out_channel, stride, count, 1.0),
            }
        }
        true
    }

    /// `compute_min_max_f32` of the whole interleaved image, a band at a time:
    /// the finite range over the scanned channels is the range of the bands'
    /// ranges.
    fn range(&self) -> (f64, f64) {
        let stride = self.sources.len();
        let mut band = vec![0.0f32; PLANAR_RANGE_BAND.min(self.pixel_count.max(1)) * stride];
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut first = 0;
        while first < self.pixel_count {
            let count = PLANAR_RANGE_BAND.min(self.pixel_count - first);
            let out = &mut band[..count * stride];
            self.pack_pixels_into(first, out);
            let (lo, hi) =
                crate::pipeline::stats::compute_min_max_f32(out, count as u32, 1, stride as u32);
            min = min.min(lo);
            max = max.max(hi);
            first += count;
        }
        (min, max)
    }
}

/// `copy_exr_channel_to_interleaved` for the pixels `first..first + count`,
/// written from the start of `out`.
fn copy_exr_channel_range_to_interleaved(
    samples: &FlatSamples,
    out: &mut [f32],
    out_channel: usize,
    output_channels: usize,
    first: usize,
    count: usize,
) {
    let pixels = out[..count * output_channels].chunks_exact_mut(output_channels);
    match samples {
        FlatSamples::F16(values) => {
            for (pixel, value) in pixels.zip(&values[first..first + count]) {
                pixel[out_channel] = value.to_f32();
            }
        }
        FlatSamples::F32(values) => {
            for (pixel, &value) in pixels.zip(&values[first..first + count]) {
                pixel[out_channel] = value;
            }
        }
        FlatSamples::U32(values) => {
            for (pixel, &value) in pixels.zip(&values[first..first + count]) {
                #[allow(
                    clippy::cast_precision_loss,
                    reason = "EXR u32 samples are defined to round to f32"
                )]
                {
                    pixel[out_channel] = value as f32;
                }
            }
        }
    }
}

/// Scatter one source channel into its interleaved slot. Walking the output
/// in whole pixels (`chunks_exact_mut`) with the source zipped alongside keeps
/// the per-sample index math and bounds checks out of the loop.
fn copy_exr_channel_to_interleaved(
    samples: &FlatSamples,
    out: &mut [f32],
    out_channel: usize,
    output_channels: usize,
    pixel_count: usize,
) {
    let pixels = out[..pixel_count * output_channels].chunks_exact_mut(output_channels);
    match samples {
        FlatSamples::F16(values) => {
            for (pixel, value) in pixels.zip(&values[..pixel_count]) {
                pixel[out_channel] = value.to_f32();
            }
        }
        FlatSamples::F32(values) => {
            for (pixel, &value) in pixels.zip(&values[..pixel_count]) {
                pixel[out_channel] = value;
            }
        }
        FlatSamples::U32(values) => {
            for (pixel, &value) in pixels.zip(&values[..pixel_count]) {
                #[allow(
                    clippy::cast_precision_loss,
                    reason = "EXR u32 samples are defined to round to f32"
                )]
                {
                    pixel[out_channel] = value as f32;
                }
            }
        }
    }
}

/// The per-index original of `copy_exr_channel_to_interleaved`, kept as the
/// test oracle.
#[cfg(test)]
fn copy_exr_channel_to_interleaved_reference(
    samples: &FlatSamples,
    out: &mut [f32],
    out_channel: usize,
    output_channels: usize,
    pixel_count: usize,
) {
    match samples {
        FlatSamples::F16(values) => {
            for i in 0..pixel_count {
                out[i * output_channels + out_channel] = values[i].to_f32();
            }
        }
        FlatSamples::F32(values) => {
            for i in 0..pixel_count {
                out[i * output_channels + out_channel] = values[i];
            }
        }
        FlatSamples::U32(values) => {
            for i in 0..pixel_count {
                out[i * output_channels + out_channel] = values[i] as f32;
            }
        }
    }
}

fn exr_samples_into_f32_vec(samples: FlatSamples, pixel_count: usize) -> Vec<f32> {
    match samples {
        FlatSamples::F16(values) => values
            .iter()
            .take(pixel_count)
            .map(|v| v.to_f32())
            .collect(),
        FlatSamples::F32(mut values) => {
            values.truncate(pixel_count);
            values
        }
        FlatSamples::U32(values) => values.iter().take(pixel_count).map(|&v| v as f32).collect(),
    }
}

fn fill_exr_interleaved_channel(
    out: &mut [f32],
    out_channel: usize,
    output_channels: usize,
    pixel_count: usize,
    value: f32,
) {
    for pixel in out[..pixel_count * output_channels].chunks_exact_mut(output_channels) {
        pixel[out_channel] = value;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use exr::prelude::f16;

    #[test]
    fn rgb_without_alpha_selects_three_channels() {
        let names = |list: &[&str]| list.iter().map(ToString::to_string).collect::<Vec<_>>();
        let rgb = select_exr_display_channels(&names(&["B", "G", "R"]));
        assert_eq!(rgb.source_indices, vec![Some(2), Some(1), Some(0)]);
        assert_eq!(rgb.displayed_names, names(&["R", "G", "B"]));
        let rgba = select_exr_display_channels(&names(&["A", "B", "G", "R"]));
        assert_eq!(
            rgba.source_indices,
            vec![Some(3), Some(2), Some(1), Some(0)]
        );
        assert_eq!(rgba.displayed_names, names(&["R", "G", "B", "A"]));
    }

    #[test]
    fn default_view_never_mixes_layers() {
        // Channel lists as renderers write them. EXR stores names sorted, so
        // a layer before `R` in the alphabet comes first.
        for (channels, expected) in [
            // Unreal Movie Render Queue
            (
                "A ActorHitProxyMask00.A ActorHitProxyMask00.B ActorHitProxyMask00.G \
                 ActorHitProxyMask00.R B G R",
                "R G B A",
            ),
            // Redshift
            (
                "A B DiffuseLighting.B DiffuseLighting.G DiffuseLighting.R G R Z",
                "R G B A",
            ),
            // A lone component of another layer
            ("AO.R B G R", "R G B"),
            // RGB render with cryptomatte: its alpha is not the image's
            (
                "B G R Z crypto_object00.A crypto_object00.B crypto_object00.G crypto_object00.R",
                "R G B",
            ),
            // Blender with an ambient occlusion pass
            (
                "ViewLayer.AO.B ViewLayer.AO.G ViewLayer.AO.R ViewLayer.Combined.A \
                 ViewLayer.Combined.B ViewLayer.Combined.G ViewLayer.Combined.R",
                "ViewLayer.Combined.R ViewLayer.Combined.G ViewLayer.Combined.B \
                 ViewLayer.Combined.A",
            ),
            (
                "Ao.B Ao.G Ao.R beauty.B beauty.G beauty.R",
                "beauty.R beauty.G beauty.B",
            ),
            // No layer that names itself the picture: the first complete one
            (
                "A.R Diffuse.B Diffuse.G Diffuse.R Specular.A Specular.B Specular.G Specular.R",
                "Diffuse.R Diffuse.G Diffuse.B",
            ),
        ] {
            let names: Vec<String> = channels.split_whitespace().map(String::from).collect();
            let shown = select_exr_display_channels(&names).displayed_names;
            assert_eq!(shown, expected.split_whitespace().collect::<Vec<_>>());
            // The rest stays in the selector: every channel is in some group.
            let groups = exr_channel_groups(&names);
            for index in 0..names.len() {
                assert!(
                    groups
                        .iter()
                        .any(|group| group.selection.source_indices.contains(&Some(index))),
                    "{} is offered",
                    names[index]
                );
            }
        }
    }

    #[test]
    fn newer_compressions_are_named() {
        let header = |compression: u8| {
            let mut file = vec![0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0];
            file.extend_from_slice(b"channels\0chlist\0\x01\0\0\0\0");
            file.extend_from_slice(b"compression\0compression\0\x01\0\0\0");
            file.push(compression);
            file.push(0);
            file
        };
        assert_eq!(
            newer_exr_compression(&header(12)),
            Some("lossless JPEG 2000")
        );
        assert_eq!(newer_exr_compression(&header(10)), Some("HTJ2K (256-line)"));
        assert_eq!(newer_exr_compression(&header(3)), None);
        assert_eq!(newer_exr_compression(&header(11)[..30]), None);
        // HTJ2K now decodes (see `exr_htj2k`); lossless JPEG 2000 is named.
        let error = decode_exr_impl(&header(12), false, 0)
            .err()
            .expect("refused");
        assert!(
            error.message().contains("lossless JPEG 2000 compression"),
            "{}",
            error.message()
        );
    }

    #[test]
    fn unrecognised_channel_names_still_display() {
        let names = |list: &[&str]| list.iter().map(ToString::to_string).collect::<Vec<_>>();
        let alpha = select_exr_display_channels(&names(&["A"]));
        assert_eq!(alpha.source_indices, vec![Some(0)]);
        let aovs = select_exr_display_channels(&names(&["c00", "c01", "c02", "c03"]));
        assert_eq!(aovs.source_indices, vec![Some(0)]);
        assert_eq!(aovs.displayed_names, names(&["c00"]));
        assert!(select_exr_display_channels(&[]).source_indices.is_empty());
    }

    #[test]
    fn planar_results_match_the_eager_pack() {
        for name in [
            "exr_alpha_only.exr",
            "exr_named_aovs.exr",
            "exr_zip_pool_f32.exr",
            "exr_zip_rgba_half_id.exr",
            "exr_zip_rgbaz_f32.exr",
        ] {
            let path = format!("{}/../../test-samples/{name}", env!("CARGO_MANIFEST_DIR"));
            let data = std::fs::read(path).expect("sample");
            let mut eager = decode_exr_impl(&data, false, 0).expect("decodes");
            let mut planar = decode_exr_impl(&data, true, 0).expect("decodes");
            assert_eq!(
                planar.data_min.to_bits(),
                eager.data_min.to_bits(),
                "{name}"
            );
            assert_eq!(
                planar.data_max.to_bits(),
                eager.data_max.to_bits(),
                "{name}"
            );
            assert_eq!(planar.channels, eager.channels, "{name}");
            let expected = eager.take_data_as_f32();
            let stride = planar.channels as usize;
            if planar.planar.is_some() {
                // Bands of awkward sizes, then the whole-image take.
                let mut banded = vec![0.0f32; expected.len()];
                let pixels = expected.len() / stride;
                let mut first = 0;
                for band in [1usize, 3, 7].into_iter().cycle() {
                    if first >= pixels {
                        break;
                    }
                    let count = band.min(pixels - first);
                    assert!(planar.pack_pixels_into(
                        first,
                        &mut banded[first * stride..(first + count) * stride]
                    ));
                    first += count;
                }
                assert_eq!(bits(&banded), bits(&expected), "{name}");
                assert!(!planar.pack_pixels_into(pixels, &mut [0.0; 4][..stride]));
            }
            assert_eq!(bits(&planar.take_data_as_f32()), bits(&expected), "{name}");
        }
    }

    #[test]
    fn a_planar_range_spans_its_bands() {
        // More pixels than one range band, with non-finite values, an alpha
        // channel the range skips, an implied channel and a repeated source.
        let n = PLANAR_RANGE_BAND * 2 + 37;
        let red: Vec<f16> = (0..n)
            .map(|i| match i % 1001 {
                0 => f16::NAN,
                1 => f16::INFINITY,
                _ => f16::from_f32((i % 977) as f32 * 0.25 - 40.0),
            })
            .collect();
        let green: Vec<f32> = (0..n)
            .map(|i| if i == n - 1 { 9000.0 } else { (i % 13) as f32 })
            .collect();
        let alpha: Vec<u32> = (0..n).map(|i| (i % 5) as u32 * 100_000).collect();
        for sources in [
            vec![Some(0), Some(1), Some(1), Some(2)],
            vec![Some(0), Some(1), None],
            vec![Some(2), Some(0)],
        ] {
            let planar = ExrPlanar {
                channels: vec![
                    FlatSamples::F16(red.clone()),
                    FlatSamples::F32(green.clone()),
                    FlatSamples::U32(alpha.clone()),
                ],
                sources: sources.clone(),
                pixel_count: n,
            };
            let stride = sources.len();
            let mut eager = vec![0.0f32; n * stride];
            for (channel, source) in sources.iter().enumerate() {
                match source {
                    Some(slot) => copy_exr_channel_to_interleaved(
                        &planar.channels[*slot],
                        &mut eager,
                        channel,
                        stride,
                        n,
                    ),
                    None => fill_exr_interleaved_channel(&mut eager, channel, stride, n, 1.0),
                }
            }
            let mut packed = vec![0.0f32; n * stride];
            assert!(planar.pack_pixels_into(0, &mut packed));
            assert_eq!(bits(&packed), bits(&eager));
            let (min, max) = planar.range();
            let (emin, emax) =
                crate::pipeline::stats::compute_min_max_f32(&eager, n as u32, 1, stride as u32);
            assert_eq!(
                (min.to_bits(), max.to_bits()),
                (emin.to_bits(), emax.to_bits())
            );
        }
    }

    #[test]
    #[allow(clippy::float_cmp, reason = "exact half and float samples")]
    fn alpha_only_and_named_aov_files_decode_as_grayscale() {
        let read = |name: &str| {
            let path = format!("{}/../../test-samples/{name}", env!("CARGO_MANIFEST_DIR"));
            decode_exr_impl(&std::fs::read(path).expect("sample"), false, 0).expect("decodes")
        };
        let mut alpha = read("exr_alpha_only.exr");
        assert_eq!((alpha.width, alpha.height, alpha.channels), (4, 3, 1));
        assert_eq!(alpha.displayed_channels_csv, "A");
        let samples = alpha.take_data_as_f32();
        assert_eq!(samples[0], 0.0);
        assert_eq!(samples[11], 1.0);

        let mut aovs = read("exr_named_aovs.exr");
        assert_eq!(aovs.channel_names_csv, "albedo,emission");
        assert_eq!(aovs.displayed_channels_csv, "albedo");
        let expected: Vec<f32> = (0..12u8).map(f32::from).collect();
        assert_eq!(aovs.take_data_as_f32(), expected);
    }

    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "deterministic test data"
    )]
    fn sources(n: usize) -> Vec<FlatSamples> {
        let f32s = [
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            -0.0,
            0.0,
            1.5e-40,
            3.4e38,
        ];
        vec![
            FlatSamples::F32(
                (0..n)
                    .map(|i| f32s[i % f32s.len()] * (i % 3) as f32)
                    .collect(),
            ),
            FlatSamples::F16((0..n).map(|i| f16::from_bits((i * 2731) as u16)).collect()),
            FlatSamples::U32((0..n).map(|i| u32::MAX - (i as u32) * 70001).collect()),
        ]
    }

    fn bits(v: &[f32]) -> Vec<u32> {
        v.iter().map(|x| x.to_bits()).collect()
    }

    #[test]
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        clippy::cast_sign_loss,
        clippy::float_cmp,
        reason = "deterministic test data; zero extremes compare by value on purpose"
    )]
    fn channel_interleave_matches_reference() {
        for n in [0usize, 1, 5, 64, 1001] {
            for samples in sources(n + 3) {
                for channels in 2..=4usize {
                    for slot in 0..channels {
                        let mut fast = vec![7.0f32; n * channels];
                        let mut slow = fast.clone();
                        copy_exr_channel_to_interleaved(&samples, &mut fast, slot, channels, n);
                        copy_exr_channel_to_interleaved_reference(
                            &samples, &mut slow, slot, channels, n,
                        );
                        assert_eq!(bits(&fast), bits(&slow), "n {n} ch {channels} slot {slot}");
                    }
                }
            }
        }
    }

    #[test]
    fn constant_channel_fill_writes_only_its_slot() {
        let mut out = vec![0.0f32; 4 * 3];
        fill_exr_interleaved_channel(&mut out, 2, 3, 4, 1.0);
        assert_eq!(
            out,
            [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]
        );
    }

    #[test]
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        clippy::cast_sign_loss,
        clippy::float_cmp,
        reason = "deterministic test data; zero extremes compare by value on purpose"
    )]
    fn single_channel_conversion_matches_per_sample_conversion() {
        for samples in sources(20) {
            let expected: Vec<f32> = match &samples {
                FlatSamples::F16(v) => v.iter().take(17).map(|x| x.to_f32()).collect(),
                FlatSamples::F32(v) => v[..17].to_vec(),
                FlatSamples::U32(v) => v.iter().take(17).map(|&x| x as f32).collect(),
            };
            assert_eq!(
                bits(&exr_samples_into_f32_vec(samples, 17)),
                bits(&expected)
            );
        }
    }
}

#[cfg(test)]
mod zip_plan_tests {
    use super::*;

    fn decode_planned(data: &[u8], plan: &crate::ExrZipPlan) -> Vec<u8> {
        let joined;
        let blocks: &[u8] = if plan.offsets.is_empty() {
            &plan.compressed
        } else {
            let mut gathered = Vec::new();
            for (&offset, &count) in plan.offsets.iter().zip(&plan.counts) {
                gathered.extend_from_slice(&data[offset as usize..(offset + count) as usize]);
            }
            joined = gathered;
            &joined
        };
        let rows: Vec<u32> = plan
            .y_coordinates
            .iter()
            .map(|&y| 16.min(plan.height - (y - plan.data_y) as u32))
            .collect();
        decode_zip_f32_blocks(blocks, &plan.counts, &rows, plan.width).expect("blocks decode")
    }

    /// The plan locates blocks in a plain file and joins them otherwise; both
    /// describe the same samples.
    #[test]
    fn zip_plan_locates_blocks_or_joins_them() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../test-samples/exr_zip_pool_f32.exr"
        );
        let file = std::fs::read(path).expect("sample");
        let plan = zip_f32_plan(&file, 0).expect("plan").expect("eligible");
        assert_eq!(plan.offsets.len(), plan.counts.len());
        assert!(plan.compressed.is_empty());
        let in_place = decode_planned(&file, &plan);

        // Trailing bytes break the "blocks run to the end of the file" layout.
        let mut padded = file.clone();
        padded.extend_from_slice(&[0; 9]);
        let joined_plan = zip_f32_plan(&padded, 0).expect("plan").expect("eligible");
        assert!(joined_plan.offsets.is_empty());
        assert_eq!(joined_plan.counts, plan.counts);
        assert_eq!(decode_planned(&padded, &joined_plan), in_place);
    }

    fn sample_bits(v: &[f32]) -> Vec<u32> {
        v.iter().map(|x| x.to_bits()).collect()
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(ToString::to_string).collect()
    }

    fn group_summary(list: &[&str]) -> Vec<(String, Vec<String>)> {
        exr_channel_groups(&names(list))
            .into_iter()
            .map(|group| (group.label, group.selection.displayed_names))
            .collect()
    }

    /// The channels of a Blender multilayer render, as EXR stores them
    /// (sorted by name).
    const MULTILAYER: &[&str] = &[
        "ViewLayer.Combined.A",
        "ViewLayer.Combined.B",
        "ViewLayer.Combined.G",
        "ViewLayer.Combined.R",
        "ViewLayer.Depth.Z",
        "ViewLayer.Normal.X",
        "ViewLayer.Normal.Y",
        "ViewLayer.Normal.Z",
        "ViewLayer.Vector.W",
        "ViewLayer.Vector.X",
        "ViewLayer.Vector.Y",
        "ViewLayer.Vector.Z",
    ];

    #[test]
    fn channel_groups_keep_the_default_display_first() {
        // A plain colour file has nothing else to show: no selector.
        assert_eq!(group_summary(&["A", "B", "G", "R"]).len(), 1);
        assert_eq!(group_summary(&["B", "G", "R"])[0].0, "RGB");
        assert_eq!(group_summary(&["Y"]).len(), 1);

        // RGBA + Z: the depth is the second choice.
        let rgbaz = group_summary(&["A", "B", "G", "R", "Z"]);
        assert_eq!(
            rgbaz,
            vec![
                ("RGBA".to_string(), names(&["R", "G", "B", "A"])),
                ("Z".to_string(), names(&["Z"])),
            ]
        );

        // Named AOVs: each its own choice, the first being today's display.
        let aovs = group_summary(&["albedo", "emission", "z"]);
        assert_eq!(aovs.len(), 3);
        assert_eq!(aovs[0].1, names(&["z"]));
        assert_eq!(aovs[1].1, names(&["albedo"]));

        let layers = group_summary(MULTILAYER);
        let labels: Vec<&str> = layers.iter().map(|(label, _)| label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "ViewLayer.Combined.RGBA",
                "ViewLayer.Depth.Z",
                "ViewLayer.Normal.XYZ",
                "ViewLayer.Vector.W",
                "ViewLayer.Vector.X",
                "ViewLayer.Vector.Y",
                "ViewLayer.Vector.Z",
            ]
        );
        assert_eq!(
            layers[2].1,
            names(&[
                "ViewLayer.Normal.X",
                "ViewLayer.Normal.Y",
                "ViewLayer.Normal.Z"
            ])
        );

        // A second colour layer is offered as colour, not as three channels.
        let two = group_summary(&[
            "Diffuse.B",
            "Diffuse.G",
            "Diffuse.R",
            "Glossy.B",
            "Glossy.G",
            "Glossy.R",
        ]);
        assert_eq!(
            two.iter()
                .map(|(label, _)| label.as_str())
                .collect::<Vec<_>>(),
            ["Diffuse.RGB", "Glossy.RGB"]
        );
        assert_eq!(two[1].1, names(&["Glossy.R", "Glossy.G", "Glossy.B"]));
    }

    #[test]
    fn channel_group_metadata_clamps_and_lists_every_group() {
        let (selection, metadata) =
            exr_choose_group(&names(&["A", "B", "G", "R", "Z"]), 9).expect("groups");
        assert_eq!(selection.displayed_names, names(&["Z"]));
        assert_eq!(
            metadata,
            r#"{"selectors":[{"name":"Channels","size":2,"value":1,"labels":["RGBA","Z"]}],"selectedIndices":{"Channels":1},"channelGroup":"Z"}"#
        );
    }

    const MULTILAYER_FIXTURE: &str = "exr_multilayer_aovs.exr";
    const FIXTURE_SIZE: (usize, usize) = (8, 6);

    /// Channel `k`'s sample at pixel `i` in the multilayer fixture. Every value
    /// is exact in half precision; the depth (stored as f32) has a far
    /// background value and a NaN.
    #[allow(clippy::cast_precision_loss, reason = "small exact fixture values")]
    fn fixture_sample(k: usize, i: usize) -> f32 {
        if MULTILAYER[k] == "ViewLayer.Depth.Z" {
            return match i {
                0 => 1.0e10,
                1 => f32::NAN,
                _ => 2.0 + i as f32 * 0.25,
            };
        }
        (k * 100 + i) as f32 / 8.0 - 20.0
    }

    fn multilayer_fixture_bytes() -> Vec<u8> {
        use exr::prelude::*;
        let (width, height) = FIXTURE_SIZE;
        let channels: Vec<AnyChannel<FlatSamples>> = MULTILAYER
            .iter()
            .enumerate()
            .map(|(k, name)| {
                let values = (0..width * height).map(|i| fixture_sample(k, i));
                let samples = if *name == "ViewLayer.Depth.Z" {
                    FlatSamples::F32(values.collect())
                } else {
                    FlatSamples::F16(values.map(f16::from_f32).collect())
                };
                AnyChannel::new(*name, samples)
            })
            .collect();
        let layer = Layer::new(
            (width, height),
            LayerAttributes::named(""),
            Encoding {
                compression: Compression::ZIP16,
                blocks: Blocks::ScanLines,
                line_order: LineOrder::Increasing,
            },
            AnyChannels::sort(SmallVec::from_vec(channels)),
        );
        let mut bytes = Vec::new();
        Image::from_layer(layer)
            .write()
            .to_buffered(Cursor::new(&mut bytes))
            .expect("fixture writes");
        bytes
    }

    fn fixture_path() -> String {
        format!(
            "{}/../../test-samples/{MULTILAYER_FIXTURE}",
            env!("CARGO_MANIFEST_DIR")
        )
    }

    /// Rewrites the committed fixture: `cargo test -p scientific-image-decoders
    /// --all-features write_multilayer_fixture -- --ignored`.
    #[test]
    #[ignore = "rewrites test-samples/exr_multilayer_aovs.exr"]
    fn write_multilayer_fixture() {
        std::fs::write(fixture_path(), multilayer_fixture_bytes()).expect("fixture written");
    }

    /// Every group of the committed multilayer fixture decodes to exactly its
    /// source channels, eagerly, planar and through the ZIP block plan.
    #[test]
    fn every_channel_group_decodes_its_own_channels() {
        let file = std::fs::read(fixture_path()).expect("fixture");
        let pixels = FIXTURE_SIZE.0 * FIXTURE_SIZE.1;
        let groups = exr_channel_groups(&names(MULTILAYER));
        assert_eq!(groups.len(), 7);
        for (index, group) in groups.iter().enumerate() {
            let group_index = u32::try_from(index).expect("small");
            let mut eager = decode_exr_impl(&file, false, group_index).expect("decodes");
            let mut planar = decode_exr_impl(&file, true, group_index).expect("decodes");
            let shown = group.selection.displayed_names.len();
            assert_eq!(eager.channels as usize, shown);
            assert_eq!(
                eager.displayed_channels_csv,
                group.selection.displayed_names.join(",")
            );
            assert!(eager
                .metadata_json
                .contains(&format!(r#""selectedIndices":{{"Channels":{index}}}"#)));
            let samples = eager.take_data_as_f32();
            let mut expected = Vec::with_capacity(pixels * shown);
            for i in 0..pixels {
                for name in &group.selection.displayed_names {
                    let k = MULTILAYER.iter().position(|n| n == name).expect("named");
                    let value = fixture_sample(k, i);
                    let stored = if *name == "ViewLayer.Depth.Z" {
                        value
                    } else {
                        exr::prelude::f16::from_f32(value).to_f32()
                    };
                    expected.push(stored);
                }
            }
            assert_eq!(
                sample_bits(&samples),
                sample_bits(&expected),
                "group {index}"
            );
            assert_eq!(
                sample_bits(&planar.take_data_as_f32()),
                sample_bits(&expected)
            );
            assert_eq!(
                (planar.data_min.to_bits(), planar.data_max.to_bits()),
                (eager.data_min.to_bits(), eager.data_max.to_bits())
            );

            let plan = zip_f32_plan(&file, group_index)
                .expect("plan")
                .expect("eligible");
            assert_eq!(plan.displayed_names, group.selection.displayed_names);
            assert_eq!(plan.metadata_json, eager.metadata_json);
            let blocks: Vec<u8> = if plan.offsets.is_empty() {
                plan.compressed.clone()
            } else {
                plan.offsets
                    .iter()
                    .zip(&plan.counts)
                    .flat_map(|(&offset, &count)| {
                        file[offset as usize..(offset + count) as usize].to_vec()
                    })
                    .collect()
            };
            let rows: Vec<u32> = plan
                .y_coordinates
                .iter()
                .map(|&y| 16.min(plan.height - (y - plan.data_y) as u32))
                .collect();
            let (planned, min, max) = decode_zip_f32_blocks_selected(
                &blocks,
                &plan.counts,
                &rows,
                plan.width,
                &plan.channel_kinds,
                &plan.selection,
            )
            .expect("blocks decode");
            assert_eq!(sample_bits(&planned), sample_bits(&expected));
            assert_eq!(
                (min.to_bits(), max.to_bits()),
                (eager.data_min.to_bits(), eager.data_max.to_bits())
            );
        }
        // The default display is unchanged by the selector.
        let mut default = decode_exr_impl(&file, false, 0).expect("decodes");
        assert_eq!(
            default.displayed_channels_csv,
            "ViewLayer.Combined.R,ViewLayer.Combined.G,ViewLayer.Combined.B,ViewLayer.Combined.A"
        );
        assert_eq!(default.take_data_as_f32().len(), pixels * 4);
    }

    #[test]
    fn damaged_data_windows_fail_instead_of_allocating() {
        let mut data = std::fs::read(multipart_path()).expect("fixture");
        let key = b"dataWindow\0box2i\0\x10\0\0\0";
        let at = data
            .windows(key.len())
            .position(|window| window == key)
            .expect("dataWindow")
            + key.len();
        // xMax of the first part: 738 million pixels per row.
        data[at + 8..at + 12].copy_from_slice(&738_197_511i32.to_le_bytes());
        let started = std::time::Instant::now();
        let error = decode_exr_impl(&data, false, 0).err().expect("refused");
        assert!(error.message().contains("too large"), "{}", error.message());
        assert!(started.elapsed().as_secs() < 2);
    }

    /// A ZIP file cannot expand past deflate's ratio, so a widened data window
    /// that would still pass the generic allowance is refused before the
    /// crate allocates 4.8 GB for it.
    #[test]
    fn damaged_data_windows_respect_the_codec_ratio() {
        let path = format!(
            "{}/../../test-samples/exr_zip_rgbaz_f32.exr",
            env!("CARGO_MANIFEST_DIR")
        );
        let mut data = std::fs::read(path).expect("fixture");
        let key = b"dataWindow\0box2i\0\x10\0\0\0";
        let at = data
            .windows(key.len())
            .position(|window| window == key)
            .expect("dataWindow")
            + key.len();
        data[at + 8..at + 12].copy_from_slice(&999_999i32.to_le_bytes());
        let error = decode_exr_impl(&data, false, 0).err().expect("refused");
        assert!(error.message().contains("too large"), "{}", error.message());
    }

    /// The block planner's caller allocates the whole output before inflating
    /// anything, so the planner refuses a widened data window too. It used to
    /// plan a 30 KB ZIP EXR claiming 100000 x 1250 floats, and the page
    /// reserved 500 MB before the blocks failed.
    #[test]
    fn the_block_planner_refuses_damaged_data_windows() {
        let path = format!(
            "{}/../../test-samples/exr_zip_pool_f32.exr",
            env!("CARGO_MANIFEST_DIR")
        );
        let mut data = std::fs::read(path).expect("fixture");
        let key = b"dataWindow\0box2i\0\x10\0\0\0";
        let at = data
            .windows(key.len())
            .position(|window| window == key)
            .expect("dataWindow")
            + key.len();
        data[at + 8..at + 12].copy_from_slice(&99_999i32.to_le_bytes());
        let error = zip_f32_plan(&data, 0).err().expect("refused");
        assert!(error.message().contains("too large"), "{}", error.message());
    }

    /// A damaged attribute name in the last part leaves its blocks shorter
    /// than the header describes; reading them reports an error where the
    /// crate's line slicing used to panic.
    #[test]
    fn blocks_shorter_than_their_header_are_errors() {
        let mut data = std::fs::read(multipart_path()).expect("fixture");
        let key = b"name\0string\0";
        let at = data
            .windows(key.len())
            .rposition(|window| window == key)
            .expect("name attribute");
        data[at + 9..at + 13].copy_from_slice(&[0, 0x10, 0, 0]);
        for group in 0..8 {
            let _ = decode_exr_impl(&data, false, group);
        }
    }

    /// The writer still produces the committed fixture's samples.
    #[test]
    fn multilayer_fixture_matches_its_generator() {
        let committed = std::fs::read(fixture_path()).expect("fixture");
        let generated = multilayer_fixture_bytes();
        for group in 0..7 {
            let mut a = decode_exr_impl(&committed, false, group).expect("decodes");
            let mut b = decode_exr_impl(&generated, false, group).expect("decodes");
            assert_eq!(
                sample_bits(&a.take_data_as_f32()),
                sample_bits(&b.take_data_as_f32())
            );
        }
    }

    /// The multi-part fixture: (part name, compression, channels). Part
    /// `albedo` prefixes its channels with its own name, as Nuke writes them;
    /// its PIZ compression keeps it off the ZIP block plan.
    const MULTIPART: &[(&str, bool, &[&str])] = &[
        ("beauty", true, &["A", "B", "G", "R"]),
        ("depth", true, &["Z"]),
        ("normal", true, &["X", "Y", "Z"]),
        ("albedo", false, &["albedo.B", "albedo.G", "albedo.R"]),
    ];
    const MULTIPART_FIXTURE: &str = "exr_multipart_aovs.exr";

    /// Part `p`, channel `c` at pixel `i`; exact in half precision. The depth
    /// part is f32 and holds a NaN.
    #[allow(clippy::cast_precision_loss, reason = "small exact fixture values")]
    fn multipart_sample(p: usize, c: usize, i: usize) -> f32 {
        if MULTIPART[p].0 == "depth" && i == 3 {
            return f32::NAN;
        }
        (p * 100 + c * 10) as f32 + i as f32 * 0.25 - 50.0
    }

    fn multipart_fixture_bytes() -> Vec<u8> {
        use exr::prelude::*;
        let (width, height) = FIXTURE_SIZE;
        let layers: Vec<Layer<AnyChannels<FlatSamples>>> = MULTIPART
            .iter()
            .enumerate()
            .map(|(p, (name, zip, channels))| {
                let list: Vec<AnyChannel<FlatSamples>> = channels
                    .iter()
                    .enumerate()
                    .map(|(c, channel)| {
                        let values = (0..width * height).map(|i| multipart_sample(p, c, i));
                        let samples = if *name == "depth" {
                            FlatSamples::F32(values.collect())
                        } else {
                            FlatSamples::F16(values.map(f16::from_f32).collect())
                        };
                        AnyChannel::new(*channel, samples)
                    })
                    .collect();
                Layer::new(
                    (width, height),
                    LayerAttributes::named(*name),
                    Encoding {
                        compression: if *zip {
                            Compression::ZIP16
                        } else {
                            Compression::PIZ
                        },
                        blocks: Blocks::ScanLines,
                        line_order: LineOrder::Increasing,
                    },
                    AnyChannels::sort(SmallVec::from_vec(list)),
                )
            })
            .collect();
        let attributes = ImageAttributes::new(IntegerBounds::from_dimensions((width, height)));
        let mut bytes = Vec::new();
        Image::from_layers(attributes, layers)
            .write()
            .to_buffered(Cursor::new(&mut bytes))
            .expect("fixture writes");
        bytes
    }

    fn multipart_path() -> String {
        format!(
            "{}/../../test-samples/{MULTIPART_FIXTURE}",
            env!("CARGO_MANIFEST_DIR")
        )
    }

    /// Rewrites the committed fixture: `cargo test -p scientific-image-decoders
    /// --all-features write_multipart_fixture -- --ignored`.
    #[test]
    #[ignore = "rewrites test-samples/exr_multipart_aovs.exr"]
    fn write_multipart_fixture() {
        std::fs::write(multipart_path(), multipart_fixture_bytes()).expect("fixture written");
    }

    /// Every part's groups are listed, and each decodes to exactly its own
    /// part's channels, eagerly, planar and (for ZIP16 parts) from the plan.
    #[test]
    fn every_part_of_a_multipart_file_is_listed_and_decodes() {
        let file = std::fs::read(multipart_path()).expect("fixture");
        assert_eq!(
            sample_bits(
                &decode_exr_impl(&file, false, 2)
                    .expect("decodes")
                    .take_data_as_f32()
            ),
            sample_bits(
                &decode_exr_impl(&multipart_fixture_bytes(), false, 2)
                    .expect("decodes")
                    .take_data_as_f32()
            ),
            "the committed fixture is the generator's"
        );
        // (label, part, channels in display order as (part, channel) indices)
        let expected: [(&str, usize, &[usize]); 4] = [
            ("beauty.RGBA", 0, &[3, 2, 1, 0]),
            ("depth.Z", 1, &[0]),
            ("normal.XYZ", 2, &[0, 1, 2]),
            ("albedo.RGB", 3, &[2, 1, 0]),
        ];
        let pixels = FIXTURE_SIZE.0 * FIXTURE_SIZE.1;
        for (group, (label, part, order)) in expected.iter().enumerate() {
            let group_index = u32::try_from(group).expect("small");
            let mut eager = decode_exr_impl(&file, false, group_index).expect("decodes");
            assert!(
                eager.metadata_json.contains(&format!(
                    r#""channelGroup":"{label}","exrPart":"{}""#,
                    MULTIPART[*part].0
                )),
                "{}",
                eager.metadata_json
            );
            assert!(
                eager
                    .metadata_json
                    .contains(r#""labels":["beauty.RGBA","depth.Z","normal.XYZ","albedo.RGB"]"#),
                "{}",
                eager.metadata_json
            );
            let samples = eager.take_data_as_f32();
            let mut wanted = Vec::with_capacity(pixels * order.len());
            for i in 0..pixels {
                for &c in *order {
                    let value = multipart_sample(*part, c, i);
                    wanted.push(if MULTIPART[*part].0 == "depth" {
                        value
                    } else {
                        exr::prelude::f16::from_f32(value).to_f32()
                    });
                }
            }
            assert_eq!(sample_bits(&samples), sample_bits(&wanted), "{label}");
            let mut planar = decode_exr_impl(&file, true, group_index).expect("decodes");
            assert_eq!(
                sample_bits(&planar.take_data_as_f32()),
                sample_bits(&wanted)
            );

            let plan = zip_f32_plan(&file, group_index).expect("plan");
            let Some(plan) = plan else {
                assert!(!MULTIPART[*part].1, "{label}: a ZIP16 part keeps its plan");
                continue;
            };
            assert!(plan.offsets.is_empty(), "multi-part blocks are joined");
            assert_eq!(plan.metadata_json, eager.metadata_json);
            let rows: Vec<u32> = plan
                .y_coordinates
                .iter()
                .map(|&y| 16.min(plan.height - (y - plan.data_y) as u32))
                .collect();
            let (planned, min, max) = decode_zip_f32_blocks_selected(
                &plan.compressed,
                &plan.counts,
                &rows,
                plan.width,
                &plan.channel_kinds,
                &plan.selection,
            )
            .expect("blocks decode");
            assert_eq!(sample_bits(&planned), sample_bits(&wanted), "{label} plan");
            assert_eq!(
                (min.to_bits(), max.to_bits()),
                (eager.data_min.to_bits(), eager.data_max.to_bits())
            );
        }
        // A label chooses its group in any file that has it, and falls back
        // to the requested group in one that does not.
        let labelled = decode_exr_labelled(&file, false, 0, "normal.XYZ").expect("decodes");
        assert!(labelled
            .metadata_json
            .contains(r#""selectedIndices":{"Channels":2}"#));
        let missing = decode_exr_labelled(&file, false, 1, "ViewLayer.Depth.Z").expect("decodes");
        assert!(missing
            .metadata_json
            .contains(r#""channelGroup":"depth.Z""#));
        let plan = zip_f32_plan_labelled(&file, 0, "depth.Z")
            .expect("plan")
            .expect("eligible");
        assert_eq!(plan.displayed_names, ["Z"]);
        let other = std::fs::read(fixture_path()).expect("fixture");
        let same_layer =
            decode_exr_labelled(&other, false, 0, "ViewLayer.Depth.Z").expect("decodes");
        assert_eq!(same_layer.displayed_channels_csv, "ViewLayer.Depth.Z");
        // A single-part file reports no part name.
        let single = decode_exr_impl(&std::fs::read(fixture_path()).expect("fixture"), false, 0)
            .expect("decodes");
        assert!(!single.metadata_json.contains("exrPart"));
    }

    /// Every scanline codec the block plan takes decodes, block range by block
    /// range, to exactly the samples and range of the whole-image decoder.
    #[test]
    fn block_plan_matches_the_full_decode_for_every_codec() {
        use exr::prelude::*;
        let (width, height) = (301usize, 77usize);
        #[allow(clippy::cast_precision_loss, reason = "test pattern")]
        let value = |k: usize, i: usize| -> f32 {
            match i % 997 {
                5 => f32::NAN,
                7 => f32::INFINITY,
                11 => f32::NEG_INFINITY,
                _ => {
                    ((i % width) as f32 * 0.013 + (i / width) as f32 * 0.07 + k as f32).sin() * 40.0
                }
            }
        };
        for compression in [
            Compression::PIZ,
            Compression::RLE,
            Compression::ZIP1,
            Compression::PXR24,
            Compression::B44,
            Compression::B44A,
        ] {
            let half = |k: usize| {
                FlatSamples::F16(
                    (0..width * height)
                        .map(|i| f16::from_f32(value(k, i)))
                        .collect(),
                )
            };
            #[allow(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "test pattern"
            )]
            let channels = vec![
                AnyChannel::new("R", half(0)),
                AnyChannel::new("G", half(1)),
                AnyChannel::new("B", half(2)),
                AnyChannel::new(
                    "Z",
                    FlatSamples::F32((0..width * height).map(|i| value(3, i)).collect()),
                ),
                AnyChannel::new(
                    "id",
                    FlatSamples::U32(
                        (0..width * height)
                            .map(|i| (i * 2_654_435_761) as u32)
                            .collect(),
                    ),
                ),
            ];
            let layer = Layer::new(
                (width, height),
                LayerAttributes::named(""),
                Encoding {
                    compression,
                    blocks: Blocks::ScanLines,
                    line_order: LineOrder::Increasing,
                },
                AnyChannels::sort(SmallVec::from_vec(channels)),
            );
            let mut file = Vec::new();
            Image::from_layer(layer)
                .write()
                .to_buffered(Cursor::new(&mut file))
                .expect("writes");
            let groups = exr_channel_groups(&["B", "G", "R", "Z", "id"].map(String::from));
            for group in 0..u32::try_from(groups.len()).expect("small") {
                let label = format!("{compression:?} group {group}");
                let mut eager = decode_exr_impl(&file, false, group).expect("decodes");
                let expected = eager.take_data_as_f32();
                let plan = zip_f32_plan(&file, group).expect("plan").expect(&label);
                assert_ne!(plan.compression, 3, "{label}");
                assert!(
                    !plan.header.is_empty() && !plan.offsets.is_empty(),
                    "{label}"
                );
                assert_eq!(
                    plan.lines_per_block as usize,
                    compression.scan_lines_per_block()
                );
                let block = |index: usize| {
                    let offset = plan.offsets[index] as usize;
                    &file[offset..offset + plan.counts[index] as usize]
                };
                // The whole image in one call, and split across three ranges.
                let n = plan.counts.len();
                for cuts in [vec![0, n], vec![0, 1, n / 2, n]] {
                    let mut samples = Vec::new();
                    let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
                    for range in cuts.windows(2).filter(|range| range[0] < range[1]) {
                        let blob: Vec<u8> = (range[0]..range[1])
                            .flat_map(|i| block(i).to_vec())
                            .collect();
                        let (part, part_min, part_max) = decode_blocks_selected(
                            &plan.header,
                            &blob,
                            &plan.counts[range[0]..range[1]],
                            &plan.y_coordinates[range[0]..range[1]],
                            plan.width,
                            &plan.channel_kinds,
                            &plan.selection,
                        )
                        .expect(&label);
                        samples.extend(part);
                        min = min.min(part_min);
                        max = max.max(part_max);
                    }
                    assert_eq!(sample_bits(&samples), sample_bits(&expected), "{label}");
                    assert_eq!(
                        (min.to_bits(), max.to_bits()),
                        (eager.data_min.to_bits(), eager.data_max.to_bits()),
                        "{label}"
                    );
                }
                // Blocks out of order or cut short are refused.
                let blob: Vec<u8> = [1, 0].iter().flat_map(|&i| block(i).to_vec()).collect();
                assert!(decode_blocks_selected(
                    &plan.header,
                    &blob,
                    &[plan.counts[1], plan.counts[0]],
                    &[plan.y_coordinates[1], plan.y_coordinates[0]],
                    plan.width,
                    &plan.channel_kinds,
                    &plan.selection,
                )
                .is_err());
                let short = &block(0)[..block(0).len() / 2];
                assert!(decode_blocks_selected(
                    &plan.header,
                    short,
                    &[u32::try_from(short.len()).expect("small")],
                    &plan.y_coordinates[..1],
                    plan.width,
                    &plan.channel_kinds,
                    &plan.selection,
                )
                .is_err());
            }
        }
    }

    /// Measurement helpers (not tests): `EXR_BENCH=/tmp/x.exr cargo test
    /// --release -p scientific-image-decoders --all-features bench_ -- --ignored
    /// --nocapture`. `bench_write_large_multilayer` writes a 2048x2048 PIZ
    /// file with 16 half channels; `bench_decode_group_zero` decodes its
    /// default group and reports time and peak resident memory.
    #[test]
    #[ignore = "measurement helper"]
    fn bench_write_large_multilayer() {
        use exr::prelude::*;
        let path = std::env::var("EXR_BENCH").expect("EXR_BENCH");
        let (width, height) = (2048usize, 2048usize);
        let names = [
            "L.Combined.A",
            "L.Combined.B",
            "L.Combined.G",
            "L.Combined.R",
            "L.Depth.Z",
            "L.Normal.X",
            "L.Normal.Y",
            "L.Normal.Z",
            "L.Vector.W",
            "L.Vector.X",
            "L.Vector.Y",
            "L.Vector.Z",
            "L.Diff.B",
            "L.Diff.G",
            "L.Diff.R",
            "L.Mist.Z",
        ];
        #[allow(clippy::cast_precision_loss, reason = "test pattern")]
        let channels: Vec<AnyChannel<FlatSamples>> = names
            .iter()
            .enumerate()
            .map(|(k, name)| {
                AnyChannel::new(
                    *name,
                    FlatSamples::F16(
                        (0..width * height)
                            .map(|i| f16::from_f32(((i % width) as f32 * 0.01 + k as f32).sin()))
                            .collect(),
                    ),
                )
            })
            .collect();
        let layer = Layer::new(
            (width, height),
            LayerAttributes::named(""),
            Encoding {
                compression: Compression::PIZ,
                blocks: Blocks::ScanLines,
                line_order: LineOrder::Increasing,
            },
            AnyChannels::sort(SmallVec::from_vec(channels)),
        );
        Image::from_layer(layer)
            .write()
            .to_file(&path)
            .expect("writes");
    }

    fn peak_rss_kib() -> u64 {
        std::fs::read_to_string("/proc/self/status")
            .ok()
            .and_then(|status| {
                status
                    .lines()
                    .find(|line| line.starts_with("VmHWM:"))
                    .and_then(|line| line.split_whitespace().nth(1)?.parse().ok())
            })
            .unwrap_or(0)
    }

    #[test]
    #[ignore = "measurement helper"]
    fn bench_decode_group_zero() {
        let path = std::env::var("EXR_BENCH").expect("EXR_BENCH");
        let group: u32 = std::env::var("EXR_GROUP")
            .ok()
            .and_then(|g| g.parse().ok())
            .unwrap_or(0);
        let file = std::fs::read(path).expect("file");
        let before = peak_rss_kib();
        let start = std::time::Instant::now();
        let mut result = decode_exr_impl(&file, true, group).expect("decodes");
        let elapsed = start.elapsed();
        let peak = peak_rss_kib();
        let samples = result.take_data_as_f32();
        println!(
            "BENCH group {group}: {:.1} ms, peak RSS +{} MiB (file {} MiB, {} samples)",
            elapsed.as_secs_f64() * 1000.0,
            (peak - before) / 1024,
            file.len() / (1024 * 1024),
            samples.len()
        );
    }
}
