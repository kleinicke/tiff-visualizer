//! OpenEXR ZSTD compression (method 13, OpenEXR 3.4 and newer).
//!
//! The `exr` crate predates this method, so a file that uses it is rewritten
//! as the same file stored uncompressed: every chunk is decoded here and the
//! headers, chunk order and offset tables are rebuilt around the raw bytes.
//! ZSTD stores one scanline per chunk, as uncompressed files do, so the chunk
//! table keeps its length and everything else in the file stays as it was.
//!
//! A chunk follows OpenEXR's `internal_zstd.c`: a 24-byte prefix (the magic
//! `zstd-exr`, wire format 1 or 2, flags, payload size), then one zstd frame
//! holding one or two segments of `u64` length plus byte-plane shuffled data.
//! The unshuffled bytes are every 16-bit channel row of the chunk followed by
//! every 32-bit one; wire format 2 with flag 1 also stores each row as
//! differences between neighbouring samples. A chunk without the magic was
//! stored raw because compression would not have made it smaller.
//!
//! Deep images keep the clear "cannot decode yet" error.

use crate::formats::exr_htj2k::{HTJ2K256, HTJ2K32};
use crate::DecodeError;
use std::io::{Cursor, Read};

const ZSTD: u8 = 13;
const MAGIC: u64 = 8_248_453_963_162_350_458;
const PREFIX: usize = 24;

struct Channel {
    /// 2 for half, 4 for float and uint.
    bytes: usize,
    x_sampling: i32,
    y_sampling: i32,
}

struct Part {
    /// Where this header's `compression` value lies in the file.
    compression_at: usize,
    zstd: bool,
    /// HTJ2K (either chunk height); see `exr_htj2k`.
    htj2k: bool,
    channels: Vec<Channel>,
    window: [i32; 4],
    tiles: Option<Tiles>,
    deep: bool,
    chunk_count: Option<usize>,
    /// Scanlines per chunk: one for ZSTD, 32 or 256 for HTJ2K.
    lines: usize,
}

impl Part {
    /// Whether this part's chunks are rewritten.
    fn rewritten(&self) -> bool {
        self.zstd || self.htj2k
    }
}

#[derive(Clone, Copy)]
struct Tiles {
    width: u32,
    height: u32,
    /// 0 one level, 1 mipmap, 2 ripmap.
    mode: u8,
    round_up: bool,
}

fn corrupt(what: &str) -> DecodeError {
    // `EXR ...: invalid:` tells the webview the file is damaged, so it does
    // not retry it with the JavaScript reader.
    DecodeError::new(format!("EXR ZSTD file: invalid: {what}"))
}

fn le_i32(data: &[u8], at: usize) -> Result<i32, DecodeError> {
    data.get(at..at + 4)
        .map(|b| i32::from_le_bytes(b.try_into().unwrap_or([0; 4])))
        .ok_or_else(|| corrupt("it ends early"))
}

fn le_u64(data: &[u8], at: usize) -> Result<u64, DecodeError> {
    data.get(at..at + 8)
        .map(|b| u64::from_le_bytes(b.try_into().unwrap_or([0; 8])))
        .ok_or_else(|| corrupt("it ends early"))
}

fn c_string_end(data: &[u8], at: usize) -> Result<usize, DecodeError> {
    data.get(at..)
        .and_then(|rest| rest.iter().position(|&b| b == 0))
        .map(|len| at + len)
        .ok_or_else(|| corrupt("a header name is not terminated"))
}

fn parse_channels(value: &[u8]) -> Result<Vec<Channel>, DecodeError> {
    let mut channels = Vec::new();
    let mut pos = 0;
    while value.get(pos).is_some_and(|&b| b != 0) {
        let name_end = c_string_end(value, pos)?;
        let kind = le_i32(value, name_end + 1)?;
        let x_sampling = le_i32(value, name_end + 9)?;
        let y_sampling = le_i32(value, name_end + 13)?;
        let bytes = match kind {
            1 => 2,
            0 | 2 => 4,
            _ => return Err(corrupt("a channel has an unknown sample type")),
        };
        if x_sampling < 1 || y_sampling < 1 {
            return Err(corrupt("a channel has a sampling rate below 1"));
        }
        channels.push(Channel {
            bytes,
            x_sampling,
            y_sampling,
        });
        pos = name_end + 17;
    }
    Ok(channels)
}

/// Every header, and the offset where the offset tables start.
fn parse_headers(data: &[u8]) -> Result<(Vec<Part>, usize, bool), DecodeError> {
    if data.len() < 8 || data[..4] != [0x76, 0x2f, 0x31, 0x01] {
        return Err(corrupt("the EXR magic number is missing"));
    }
    let flags = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    let single_tiled = flags & 0x200 != 0;
    let deep_file = flags & 0x800 != 0;
    let multipart = flags & 0x1000 != 0;
    let mut parts = Vec::new();
    let mut pos = 8;
    loop {
        let mut part = Part {
            compression_at: 0,
            zstd: false,
            htj2k: false,
            channels: Vec::new(),
            window: [0; 4],
            tiles: None,
            deep: deep_file,
            chunk_count: None,
            lines: 1,
        };
        let mut found_compression = false;
        while data.get(pos).is_some_and(|&b| b != 0) {
            let name_end = c_string_end(data, pos)?;
            let type_end = c_string_end(data, name_end + 1)?;
            let size = usize::try_from(le_i32(data, type_end + 1)?)
                .map_err(|_| corrupt("an attribute has a negative size"))?;
            let start = type_end + 5;
            let value = data
                .get(
                    start
                        ..start
                            .checked_add(size)
                            .ok_or_else(|| corrupt("size overflow"))?,
                )
                .ok_or_else(|| corrupt("an attribute runs past the end"))?;
            match &data[pos..name_end] {
                b"channels" => part.channels = parse_channels(value)?,
                b"compression" if size == 1 => {
                    part.compression_at = start;
                    part.zstd = value[0] == ZSTD;
                    part.htj2k = matches!(value[0], HTJ2K256 | HTJ2K32);
                    part.lines = if part.htj2k {
                        crate::formats::exr_htj2k::lines_per_chunk(value[0])
                    } else {
                        1
                    };
                    found_compression = true;
                }
                b"dataWindow" if size == 16 => {
                    for (index, slot) in part.window.iter_mut().enumerate() {
                        *slot = le_i32(value, index * 4)?;
                    }
                }
                b"tiles" if size == 9 => {
                    part.tiles = Some(Tiles {
                        width: le_i32(value, 0)? as u32,
                        height: le_i32(value, 4)? as u32,
                        mode: value[8] & 0x0f,
                        round_up: value[8] & 0x10 != 0,
                    });
                }
                b"type" => {
                    if value.starts_with(b"deep") {
                        part.deep = true;
                    }
                }
                b"chunkCount" if size == 4 => {
                    part.chunk_count = usize::try_from(le_i32(value, 0)?).ok();
                }
                _ => {}
            }
            pos = start + size;
        }
        if !found_compression {
            return Err(corrupt("a header has no compression attribute"));
        }
        if !multipart && !single_tiled && part.tiles.is_some() {
            // A single-part scanline file ignores a stray `tiles` attribute.
            part.tiles = None;
        }
        parts.push(part);
        pos += 1;
        if !multipart {
            break;
        }
        if data.get(pos) == Some(&0) {
            pos += 1;
            break;
        }
        if pos >= data.len() {
            return Err(corrupt("the header list is not terminated"));
        }
    }
    Ok((parts, pos, multipart))
}

/// Whether any part uses ZSTD or HTJ2K, so the file is rewritten before the
/// `exr` crate reads it.
pub(crate) fn needs_rewrite(data: &[u8]) -> bool {
    parse_headers(data).is_ok_and(|(parts, _, _)| parts.iter().any(Part::rewritten))
}

fn level_size(full: i64, level: i32, round_up: bool) -> Result<u32, DecodeError> {
    if !(0..31).contains(&level) {
        return Err(corrupt("a tile names an impossible level"));
    }
    let divisor = 1i64 << level;
    let size = if round_up {
        (full + divisor - 1) / divisor
    } else {
        full / divisor
    };
    u32::try_from(size.max(1)).map_err(|_| corrupt("the data window is too large"))
}

/// How many tiles a single-part tiled file holds, over all its levels.
fn tile_count(part: &Part, tiles: Tiles) -> Result<usize, DecodeError> {
    let full_w = i64::from(part.window[2]) - i64::from(part.window[0]) + 1;
    let full_h = i64::from(part.window[3]) - i64::from(part.window[1]) + 1;
    if full_w <= 0 || full_h <= 0 || tiles.width == 0 || tiles.height == 0 {
        return Err(corrupt("the tiled data window is empty"));
    }
    let levels = |full: i64| -> Result<i32, DecodeError> {
        let mut count = 1;
        while level_size(full, count - 1, tiles.round_up)? > 1 {
            count += 1;
        }
        Ok(count)
    };
    let per_level = |lx: i32, ly: i32| -> Result<usize, DecodeError> {
        let w = level_size(full_w, lx, tiles.round_up)?;
        let h = level_size(full_h, ly, tiles.round_up)?;
        Ok(w.div_ceil(tiles.width) as usize * h.div_ceil(tiles.height) as usize)
    };
    let mut total = 0usize;
    match tiles.mode {
        0 => total = per_level(0, 0)?,
        1 => {
            for level in 0..levels(full_w.max(full_h))? {
                total += per_level(level, level)?;
            }
        }
        2 => {
            for ly in 0..levels(full_h)? {
                for lx in 0..levels(full_w)? {
                    total += per_level(lx, ly)?;
                }
            }
        }
        _ => return Err(corrupt("the tiles use an unknown level mode")),
    }
    Ok(total)
}

/// The sample count of each channel on every line of one chunk: a scanline
/// chunk is one line, and every line of a tile holds the same counts.
struct Grid {
    lines: usize,
    counts: Vec<usize>,
}

fn scanline_grid(part: &Part, y: i32) -> Result<Grid, DecodeError> {
    let width = i64::from(part.window[2]) - i64::from(part.window[0]) + 1;
    if width <= 0 || y < part.window[1] || y > part.window[3] {
        return Err(corrupt("a scanline lies outside the data window"));
    }
    // A chunk of several lines (HTJ2K) starts on a multiple of its height
    // and stops at the window's last line. Those parts have no subsampling.
    let from_top = i64::from(y) - i64::from(part.window[1]);
    if from_top % part.lines as i64 != 0 {
        return Err(corrupt("a chunk starts between chunk boundaries"));
    }
    let lines = (i64::from(part.window[3]) - i64::from(y) + 1).min(part.lines as i64) as usize;
    let counts = part
        .channels
        .iter()
        .map(|channel| {
            if y % channel.y_sampling == 0 {
                (width / i64::from(channel.x_sampling)) as usize
            } else {
                0
            }
        })
        .collect();
    Ok(Grid { lines, counts })
}

fn tile_grid(part: &Part, tiles: Tiles, coords: [i32; 4]) -> Result<Grid, DecodeError> {
    let [tx, ty, lx, ly] = coords;
    let full_w = i64::from(part.window[2]) - i64::from(part.window[0]) + 1;
    let full_h = i64::from(part.window[3]) - i64::from(part.window[1]) + 1;
    if full_w <= 0 || full_h <= 0 || tiles.width == 0 || tiles.height == 0 || tx < 0 || ty < 0 {
        return Err(corrupt("a tile has an impossible position"));
    }
    let level_w = level_size(full_w, lx, tiles.round_up)?;
    let level_h = level_size(full_h, ly, tiles.round_up)?;
    let x0 = u64::from(tx as u32) * u64::from(tiles.width);
    let y0 = u64::from(ty as u32) * u64::from(tiles.height);
    if x0 >= u64::from(level_w) || y0 >= u64::from(level_h) {
        return Err(corrupt("a tile lies outside its level"));
    }
    let w = (u64::from(level_w) - x0).min(u64::from(tiles.width)) as usize;
    let h = (u64::from(level_h) - y0).min(u64::from(tiles.height)) as usize;
    Ok(Grid {
        lines: h,
        counts: part.channels.iter().map(|_| w).collect(),
    })
}

/// The uncompressed chunk, in OpenEXR's packed layout (each line holds every
/// channel's samples, one channel after another).
fn decode_chunk(chunk: &[u8], channels: &[Channel], grid: &Grid) -> Result<Vec<u8>, DecodeError> {
    let too_large = || corrupt("a chunk is too large");
    let mut line_bytes = 0usize;
    let mut line_half = 0usize;
    for (count, channel) in grid.counts.iter().zip(channels) {
        let bytes = count.checked_mul(channel.bytes).ok_or_else(too_large)?;
        line_bytes = line_bytes.checked_add(bytes).ok_or_else(too_large)?;
        if channel.bytes == 2 {
            line_half += bytes;
        }
    }
    // Sizes come from the header; nothing below loops over lines until the
    // chunk is known to hold that many bytes.
    let total = line_bytes.checked_mul(grid.lines).ok_or_else(too_large)?;
    let split = line_half * grid.lines;
    if chunk.len() < PREFIX || le_u64(chunk, 0)? != MAGIC {
        if chunk.len() != total {
            return Err(corrupt("a stored chunk has the wrong size"));
        }
        return Ok(chunk.to_vec());
    }
    let format = u32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]);
    let flags = u32::from_le_bytes([chunk[12], chunk[13], chunk[14], chunk[15]]);
    let delta = match (format, flags) {
        (1, 0) => false,
        (2, flags) if flags & !1 == 0 => flags == 1,
        _ => return Err(corrupt("a chunk uses an unknown ZSTD wire format")),
    };
    let payload = le_u64(chunk, 16)?;
    if payload != (chunk.len() - PREFIX) as u64 {
        return Err(corrupt("a chunk's ZSTD payload has the wrong size"));
    }
    // The inner stream is the chunk plus at most two 8-byte segment lengths.
    let limit = total as u64 + 16;
    let mut inner = Vec::with_capacity((total + 16).min(1 << 24));
    ruzstd::decoding::StreamingDecoder::new(Cursor::new(&chunk[PREFIX..]))
        .map_err(|e| DecodeError::new(format!("EXR ZSTD chunk: invalid: {e:?}")))?
        .take(limit + 1)
        .read_to_end(&mut inner)
        .map_err(|e| DecodeError::new(format!("EXR ZSTD chunk: invalid: {e:?}")))?;
    if inner.len() as u64 > limit {
        return Err(corrupt("a chunk decompresses to more than it should"));
    }

    // Unshuffle the segments into the sorted layout.
    let rest = total - split;
    let segments: &[(usize, usize)] = if split > 0 && rest > 0 {
        &[(split, 2), (rest, 4)]
    } else if split == 0 {
        &[(total, 4)]
    } else {
        &[(total, 2)]
    };
    if inner.len() != total + 8 * segments.len() {
        return Err(corrupt("a chunk decompresses to the wrong size"));
    }
    let mut sorted = vec![0u8; total];
    let mut read = 0usize;
    let mut write = 0usize;
    for &(len, element) in segments {
        if le_u64(&inner, read)? != len as u64 {
            return Err(corrupt("a chunk segment has the wrong length"));
        }
        read += 8;
        let planes = inner
            .get(read..read + len)
            .ok_or_else(|| corrupt("a chunk segment is cut short"))?;
        let elements = len / element;
        let target = &mut sorted[write..write + len];
        for (plane, bytes) in planes
            .chunks_exact(elements.max(1))
            .enumerate()
            .take(element)
        {
            for (index, &byte) in bytes.iter().enumerate() {
                target[index * element + plane] = byte;
            }
        }
        read += len;
        write += len;
    }

    // Each 16-bit row, then each 32-bit row, in line order: undo the
    // differences, then put the row back where the packed layout keeps it.
    let mut packed = vec![0u8; total];
    let mut source = 0usize;
    for element in [2usize, 4] {
        for line in 0..grid.lines {
            let mut at = line * line_bytes;
            for (count, channel) in grid.counts.iter().zip(channels) {
                let len = count * channel.bytes;
                if channel.bytes == element {
                    let row = &mut sorted[source..source + len];
                    if delta {
                        undo_delta(row, element);
                    }
                    packed[at..at + len].copy_from_slice(row);
                    source += len;
                }
                at += len;
            }
        }
    }
    Ok(packed)
}

/// Undo the differences between neighbouring samples of one row.
fn undo_delta(row: &mut [u8], element: usize) {
    if element == 2 {
        let mut previous = 0u16;
        for sample in row.as_chunks_mut::<2>().0 {
            previous = previous.wrapping_add(u16::from_le_bytes(*sample));
            *sample = previous.to_le_bytes();
        }
    } else {
        let mut previous = 0u32;
        for sample in row.as_chunks_mut::<4>().0 {
            previous = previous.wrapping_add(u32::from_le_bytes(*sample));
            *sample = previous.to_le_bytes();
        }
    }
}

/// `data` rewritten without ZSTD or HTJ2K, or `None` when no part uses them.
///
/// A ZSTD part becomes an uncompressed one. An HTJ2K part keeps its
/// compression and chunk heights, but every chunk holds its raw samples: the
/// `exr` crate reads a chunk exactly the size of its raw data as stored raw,
/// as OpenEXR writes one that would not compress.
pub(crate) fn decompress_zstd_parts(data: &[u8]) -> Result<Option<Vec<u8>>, DecodeError> {
    let (parts, tables_at, multipart) = parse_headers(data)?;
    if !parts.iter().any(Part::rewritten) {
        return Ok(None);
    }
    if let Some(part) = parts.iter().find(|part| part.rewritten() && part.deep) {
        let name = if part.zstd { "ZSTD" } else { "HTJ2K" };
        return Err(DecodeError::new(format!(
            "EXR uses {name} compression for deep data, which this viewer cannot decode yet"
        )));
    }
    for part in parts.iter().filter(|part| part.htj2k) {
        let channels: Vec<_> = part
            .channels
            .iter()
            .map(|channel| (channel.bytes, channel.x_sampling, channel.y_sampling))
            .collect();
        if let Some(error) = crate::formats::exr_htj2k::unsupported_channels(&channels)
            .or_else(crate::formats::exr_htj2k::codec_missing)
        {
            return Err(error);
        }
    }

    // Offset table lengths.
    let mut tables = Vec::with_capacity(parts.len());
    let mut pos = tables_at;
    for part in &parts {
        let count = match (part.chunk_count, part.tiles) {
            (Some(count), _) => count,
            (None, None) if !multipart => {
                let height = i64::from(part.window[3]) - i64::from(part.window[1]) + 1;
                usize::try_from(height)
                    .map_err(|_| corrupt("the data window is empty"))?
                    .div_ceil(part.lines)
            }
            (None, Some(tiles)) if !multipart => tile_count(part, tiles)?,
            _ => return Err(corrupt("a part has no chunk count")),
        };
        if count > data.len() / 8 {
            return Err(corrupt("the offset table is larger than the file"));
        }
        let mut offsets = Vec::with_capacity(count);
        for index in 0..count {
            offsets.push(le_u64(data, pos + index * 8)?);
        }
        pos += count * 8;
        tables.push(offsets);
    }
    let body_at = pos;

    // Every chunk, in the order the file stores them.
    let mut order: Vec<(u64, usize, usize)> = tables
        .iter()
        .enumerate()
        .flat_map(|(part, offsets)| {
            offsets
                .iter()
                .enumerate()
                .map(move |(index, &offset)| (offset, part, index))
        })
        .collect();
    order.sort_unstable();

    let mut out = Vec::with_capacity(data.len() * 2);
    out.extend_from_slice(&data[..body_at]);
    for part in &parts {
        if part.zstd {
            out[part.compression_at] = 0;
        }
    }
    let mut new_tables: Vec<Vec<u64>> = tables.iter().map(|t| vec![0; t.len()]).collect();
    for (offset, part_index, index) in order {
        // OpenEXR marks a chunk that was never written with offset 0.
        if offset == 0 {
            continue;
        }
        let part = &parts[part_index];
        let mut at = usize::try_from(offset).map_err(|_| corrupt("an offset is too large"))?;
        if at < body_at {
            return Err(corrupt("a chunk offset points into the headers"));
        }
        new_tables[part_index][index] = out.len() as u64;
        let chunk_start = at;
        if multipart {
            if le_i32(data, at)? as usize != part_index {
                return Err(corrupt("a chunk names the wrong part"));
            }
            at += 4;
        }
        let coordinate_bytes = if part.tiles.is_some() { 16 } else { 4 };
        let size = usize::try_from(le_i32(data, at + coordinate_bytes)?)
            .map_err(|_| corrupt("a chunk has a negative size"))?;
        let payload_at = at + coordinate_bytes + 4;
        let payload = data
            .get(payload_at..payload_at.saturating_add(size))
            .ok_or_else(|| corrupt("a chunk runs past the end of the file"))?;
        if !part.rewritten() {
            out.extend_from_slice(&data[chunk_start..payload_at + size]);
            continue;
        }
        let grid = match part.tiles {
            Some(tiles) => {
                let coords = [
                    le_i32(data, at)?,
                    le_i32(data, at + 4)?,
                    le_i32(data, at + 8)?,
                    le_i32(data, at + 12)?,
                ];
                tile_grid(part, tiles, coords)?
            }
            None => scanline_grid(part, le_i32(data, at)?)?,
        };
        let raw = if part.htj2k {
            crate::formats::exr_htj2k::decode_chunk(
                payload,
                part.channels.len(),
                grid.counts.first().copied().unwrap_or(0),
                grid.lines,
            )?
        } else {
            decode_chunk(payload, &part.channels, &grid)?
        };
        out.extend_from_slice(&data[chunk_start..at + coordinate_bytes]);
        let raw_size = i32::try_from(raw.len()).map_err(|_| corrupt("a chunk is too large"))?;
        out.extend_from_slice(&raw_size.to_le_bytes());
        out.extend_from_slice(&raw);
    }
    let mut table_pos = tables_at;
    for table in &new_tables {
        for &offset in table {
            out[table_pos..table_pos + 8].copy_from_slice(&offset.to_le_bytes());
            table_pos += 8;
        }
    }
    Ok(Some(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../test-samples/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .expect("fixture")
    }

    /// Files written by OpenEXR 3.5 with ZSTD and again uncompressed: the
    /// rewrite must give back the uncompressed file byte for byte. The
    /// scanline file mixes half, float and uint channels (two segments, the
    /// delta wire format, and noisy rows OpenEXR stores raw); the tiled one
    /// has edge tiles narrower than the tile size; the stored one has rows so
    /// short that OpenEXR keeps them without compression.
    #[test]
    fn zstd_chunks_rewrite_to_the_uncompressed_file() {
        for name in ["exr_zstd_mixed", "exr_zstd_tiled", "exr_zstd_stored"] {
            let zstd = sample(&format!("{name}_zstd.exr"));
            let none = sample(&format!("{name}_none.exr"));
            assert!(needs_rewrite(&zstd) && !needs_rewrite(&none), "{name}");
            let rewritten = decompress_zstd_parts(&zstd).unwrap().expect("rewritten");
            assert!(
                rewritten == none,
                "{name} differs from the uncompressed file"
            );
            assert!(decompress_zstd_parts(&none).unwrap().is_none());
        }
    }

    #[test]
    fn zstd_images_decode_like_their_uncompressed_twins() {
        use crate::formats::exr::decode_exr_impl;
        for name in ["exr_zstd_mixed", "exr_zstd_tiled", "exr_zstd_stored"] {
            let zstd = decode_exr_impl(&sample(&format!("{name}_zstd.exr")), false, 0).unwrap();
            let none = decode_exr_impl(&sample(&format!("{name}_none.exr")), false, 0).unwrap();
            assert_eq!((zstd.width, zstd.height), (none.width, none.height));
            assert_eq!(zstd.data_f32, none.data_f32, "{name}");
        }
    }

    #[test]
    fn damaged_zstd_chunks_fail_cleanly() {
        let zstd = sample("exr_zstd_mixed_zstd.exr");
        for cut in [zstd.len() - 1, zstd.len() / 2, 400] {
            assert!(decompress_zstd_parts(&zstd[..cut]).is_err(), "cut at {cut}");
        }
        let mut flipped = zstd.clone();
        let last = flipped.len() - 5;
        flipped[last] ^= 0x55;
        let _ = decompress_zstd_parts(&flipped);
    }

    /// Files written by OpenEXR 3.5 with HTJ2K, and their uncompressed twins
    /// written from OpenEXR's own decode: every channel group must match bit
    /// for bit (NaN, infinities, negative zero and the range's extremes
    /// included). The scanline file has a full and a short chunk and six
    /// channels, RGB through the colour transform; the tiled one has edge
    /// tiles. Both mix coded chunks with chunks OpenEXR stored raw.
    #[cfg(feature = "codec-jpeg2000")]
    #[test]
    fn htj2k_chunks_decode_like_their_uncompressed_twins() {
        use crate::formats::exr::decode_exr_labelled;
        for (name, groups) in [("scanline", 3), ("tiled", 1)] {
            let ht = sample(&format!("exr_htj2k_{name}_ht.exr"));
            let none = sample(&format!("exr_htj2k_{name}_none.exr"));
            assert!(needs_rewrite(&ht) && !needs_rewrite(&none), "{name}");
            for group in 0..groups {
                let a = decode_exr_labelled(&ht, false, group, "").unwrap();
                let b = decode_exr_labelled(&none, false, group, "").unwrap();
                assert_eq!(
                    (a.width, a.height, a.channels),
                    (b.width, b.height, b.channels)
                );
                let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
                assert!(
                    bits(&a.data_f32) == bits(&b.data_f32),
                    "{name} group {group}"
                );
            }
        }
    }

    #[cfg(feature = "codec-jpeg2000")]
    #[test]
    fn damaged_htj2k_chunks_fail_cleanly() {
        let ht = sample("exr_htj2k_scanline_ht.exr");
        for cut in [ht.len() - 1, ht.len() / 2, 600] {
            assert!(decompress_zstd_parts(&ht[..cut]).is_err(), "cut at {cut}");
        }
        for at in (500..ht.len()).step_by(97) {
            let mut flipped = ht.clone();
            flipped[at] ^= 0x41;
            let _ = crate::formats::exr::decode_exr_labelled(&flipped, false, 0, "");
        }
    }

    /// The core build names the codec, so the webview retries the file in the
    /// codec module.
    #[cfg(not(feature = "codec-jpeg2000"))]
    #[test]
    fn htj2k_without_the_codec_asks_for_it() {
        let error = crate::formats::exr::decode_exr_labelled(
            &sample("exr_htj2k_scanline_ht.exr"),
            false,
            0,
            "",
        )
        .err()
        .expect("refused");
        assert!(
            error.message().starts_with("[external-codec:JPEG 2000]"),
            "{}",
            error.message()
        );
    }

    /// 32-bit channels are refused by name in every build, before the codec
    /// module is asked for.
    #[test]
    fn htj2k_float_channels_are_refused_by_name() {
        let error = crate::formats::exr::decode_exr_labelled(
            &sample("exr_htj2k_float_ht.exr"),
            false,
            0,
            "",
        )
        .err()
        .expect("refused");
        assert!(
            error.message().contains("HTJ2K compression for 32-bit"),
            "{}",
            error.message()
        );
    }

    /// A damaged file that is not ZSTD keeps the `exr` crate's own error:
    /// the webview's fallback reads that error, and a ZSTD-specific one sent
    /// it into a loop.
    #[test]
    fn damaged_headers_of_other_files_keep_the_crate_error() {
        let mut data = sample("exr_named_aovs.exr");
        assert!(!needs_rewrite(&data));
        let len = data.len();
        data[60..len.min(400)].fill(0xff);
        assert!(!needs_rewrite(&data));
        let error = crate::formats::exr::decode_exr_impl(&data, false, 0)
            .err()
            .expect("refused");
        assert!(!error.message().contains("ZSTD"), "{}", error.message());
    }
}
