//! EXR parts with subsampled channels, which the `exr` crate's image reader
//! refuses: luminance/chroma images (`Y` with `RY` and `BY` at half
//! resolution in both directions, as OpenEXR's `RgbaOutputFile` writes them
//! with `WRITE_YC`/`WRITE_YCA`) and any other channel stored at a coarser
//! sampling.
//!
//! The blocks are read and decompressed here, block by block, with the
//! crate's own decompressors (which already lay subsampled lines out
//! correctly). A luminance/chroma image is then converted to RGB exactly as
//! OpenEXR's `RgbaInputFile` does (`ImfRgbaYca.cpp`): the same 27-tap chroma
//! reconstruction filters, the same half-precision rounding after each step,
//! the same edge handling and the same correction of over-saturated pixels,
//! so the viewer shows the colours every OpenEXR-based tool shows. Any other
//! subsampled channel is shown by repeating each sample over the pixels it
//! covers.

use crate::DecodeError;
use exr::block::chunk::{Chunk, CompressedBlock, CompressedScanLineBlock};
use exr::block::UncompressedBlock;
use exr::meta::attribute::SampleType;
use exr::prelude::{f16, FlatSamples};
use std::io::Cursor;

/// One decoded channel at its own sampling: `width / x_sampling` by
/// `height / y_sampling` samples.
pub(crate) struct SampledChannel {
    pub(crate) samples: FlatSamples,
    pub(crate) x_sampling: usize,
    pub(crate) y_sampling: usize,
}

/// True when any channel of `header` is stored below full resolution.
pub(crate) fn has_subsampled_channels(header: &exr::meta::header::Header) -> bool {
    header
        .channels
        .list
        .iter()
        .any(|channel| channel.sampling.0 != 1 || channel.sampling.1 != 1)
}

fn sample_bytes(kind: SampleType) -> usize {
    match kind {
        SampleType::F16 => 2,
        SampleType::F32 | SampleType::U32 => 4,
    }
}

/// Decode the channels of scanline part `part` that `wanted` marks, each at
/// its own sampling, in the part's channel order (`None` for the others).
pub(crate) fn read_sampled_channels(
    data: &[u8],
    part: usize,
    wanted: &[bool],
) -> Result<Vec<Option<SampledChannel>>, DecodeError> {
    // The crate's block reader validates the headers and refuses subsampled
    // channels, so the chunks are located through the offset table here.
    let meta = exr::meta::MetaData::read_from_buffered(Cursor::new(data), false)
        .map_err(|e| DecodeError::new(format!("Failed to read EXR header: {e}")))?;
    let header = meta
        .headers
        .get(part)
        .ok_or_else(|| DecodeError::new("EXR part index out of range"))?;
    let width = header.layer_size.0;
    let height = header.layer_size.1;
    if width == 0 || height == 0 {
        return Err(DecodeError::new("EXR has empty dimensions"));
    }
    let origin = header.own_attributes.layer_position;
    let channels = &header.channels.list;
    if wanted.len() != channels.len() {
        return Err(DecodeError::new(
            "EXR channel selection does not match its part",
        ));
    }
    // OpenEXR requires a subsampled channel's samples to line up with the
    // data window: its origin and size are multiples of the sampling.
    for channel in channels {
        let (xs, ys) = (channel.sampling.0, channel.sampling.1);
        if xs == 0
            || ys == 0
            || origin.0.rem_euclid(xs as i32) != 0
            || origin.1.rem_euclid(ys as i32) != 0
            || !width.is_multiple_of(xs)
            || !height.is_multiple_of(ys)
        {
            return Err(DecodeError::new(format!(
                "EXR channel {} is subsampled {xs}x{ys}, which does not fit its {width}x{height} data window",
                channel.name
            )));
        }
    }
    let mut planes: Vec<Option<SampledChannel>> = channels
        .iter()
        .zip(wanted)
        .map(|(channel, &wanted)| {
            wanted.then(|| {
                let count = (width / channel.sampling.0) * (height / channel.sampling.1);
                SampledChannel {
                    samples: match channel.sample_type {
                        SampleType::F16 => FlatSamples::F16(vec![f16::ZERO; count]),
                        SampleType::F32 => FlatSamples::F32(vec![0.0; count]),
                        SampleType::U32 => FlatSamples::U32(vec![0; count]),
                    },
                    x_sampling: channel.sampling.0,
                    y_sampling: channel.sampling.1,
                }
            })
        })
        .collect();

    let offsets = part_chunk_offsets(data, &meta.headers, part)?;
    // The crate's decompressors lay subsampled lines out correctly but expect
    // `bytes_per_pixel` times the block's pixels; a copy of the metadata
    // carries each block's true average instead.
    let mut block_meta = meta.clone();
    let mut rows_seen = 0usize;
    for offset in offsets {
        let mut cursor = Cursor::new(data);
        cursor.set_position(offset);
        let chunk = Chunk::read(&mut cursor, &meta)
            .map_err(|e| DecodeError::new(format!("Failed to read EXR chunk: {e}")))?;
        if chunk.layer_index != part {
            return Err(DecodeError::new(
                "EXR offset table points at another part's chunk",
            ));
        }
        let CompressedBlock::ScanLine(CompressedScanLineBlock {
            compressed_pixels_le,
            ..
        }) = &chunk.compressed_block
        else {
            return Err(DecodeError::new(
                "EXR subsampled channels are only valid in scanline images",
            ));
        };
        let bounds = header
            .get_block_data_indices(&chunk.compressed_block)
            .and_then(|indices| header.get_absolute_block_pixel_coordinates(indices))
            .map_err(|e| DecodeError::new(format!("Invalid EXR block: {e}")))?;
        let first_row = usize::try_from(bounds.position.y())
            .map_err(|_| DecodeError::new("Invalid EXR block position"))?;
        let rows = bounds.size.height();
        if first_row + rows > height {
            return Err(DecodeError::new("EXR block lies outside its data window"));
        }
        // The decompressed size of this block, subsampled lines counted.
        let mut raw_size = 0usize;
        for row in first_row..first_row + rows {
            for channel in channels {
                if row.is_multiple_of(channel.sampling.1) {
                    raw_size += width / channel.sampling.0 * sample_bytes(channel.sample_type);
                }
            }
        }
        // A block that would not compress is stored raw, at exactly that
        // size; the crate expects the full-resolution size instead.
        let (bytes, little_endian) = if compressed_pixels_le.len() == raw_size {
            (compressed_pixels_le.clone(), true)
        } else if matches!(
            header.compression,
            exr::prelude::Compression::B44 | exr::prelude::Compression::B44A
        ) {
            // The crate's B44 reader sizes subsampled channels wrongly.
            (
                decompress_b44(compressed_pixels_le, channels, first_row, rows, width)?,
                true,
            )
        } else {
            let pixels = width * rows;
            if pixels == 0 || !raw_size.is_multiple_of(pixels) {
                return Err(DecodeError::new(
                    "EXR subsampled block layout is not supported",
                ));
            }
            block_meta.headers[part].channels.bytes_per_pixel = raw_size / pixels;
            let block = UncompressedBlock::decompress_chunk(chunk, &block_meta, false)
                .map_err(|e| DecodeError::new(format!("Failed to decode EXR block: {e}")))?;
            (block.data, cfg!(target_endian = "little"))
        };
        if bytes.len() != raw_size {
            return Err(DecodeError::new(
                "EXR block decompressed to the wrong size for its subsampled channels",
            ));
        }
        let mut offset = 0usize;
        for row in first_row..first_row + rows {
            for (channel, plane) in channels.iter().zip(planes.iter_mut()) {
                if !row.is_multiple_of(channel.sampling.1) {
                    continue;
                }
                let count = width / channel.sampling.0;
                let size = count * sample_bytes(channel.sample_type);
                let line = &bytes[offset..offset + size];
                offset += size;
                let Some(plane) = plane else {
                    continue;
                };
                let start = row / channel.sampling.1 * count;
                store_line(&mut plane.samples, start, line, little_endian);
            }
        }
        rows_seen += rows;
    }
    if rows_seen != height {
        return Err(DecodeError::new("EXR is missing scanline blocks"));
    }
    Ok(planes)
}

/// `B44Compressor::uncompress` for one scanline block: every HALF channel
/// as 4x4 blocks of 14 (or, for a flat block, 3) bytes, every other channel
/// raw, one channel after another; returned as little-endian scanlines.
fn decompress_b44(
    compressed: &[u8],
    channels: &[exr::meta::attribute::ChannelDescription],
    first_row: usize,
    rows: usize,
    width: usize,
) -> Result<Vec<u8>, DecodeError> {
    let short = || DecodeError::new("EXR B44 block is shorter than its pixels");
    let mut input = compressed;
    // Each channel's samples in this block, as 16-bit words (two per 32-bit
    // sample, in file byte order).
    let mut planes: Vec<Vec<u16>> = Vec::with_capacity(channels.len());
    for channel in channels {
        let (xs, ys) = (channel.sampling.0, channel.sampling.1);
        let nx = width / xs;
        let ny = (first_row..first_row + rows)
            .filter(|row| row.is_multiple_of(ys))
            .count();
        if channel.sample_type != SampleType::F16 {
            let count = nx * ny * 2;
            let bytes = input.get(..count * 2).ok_or_else(short)?;
            planes.push(
                bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                    .collect(),
            );
            input = &input[count * 2..];
            continue;
        }
        let mut plane = vec![0u16; nx * ny];
        for y in (0..ny).step_by(4) {
            for x in (0..nx).step_by(4) {
                let mut s = [0u16; 16];
                if *input.get(2).ok_or_else(short)? >= 13 << 2 {
                    unpack3(&input[..3], &mut s);
                    input = &input[3..];
                } else {
                    unpack14(input.get(..14).ok_or_else(short)?, &mut s);
                    input = &input[14..];
                }
                if channel.quantize_linearly {
                    // `pLinear` channels (OpenEXR writes its chroma this way)
                    // were compressed as 8 ln(x).
                    for value in &mut s {
                        *value = b44_log(*value);
                    }
                }
                for dy in 0..4.min(ny - y) {
                    for dx in 0..4.min(nx - x) {
                        plane[(y + dy) * nx + x + dx] = s[dy * 4 + dx];
                    }
                }
            }
        }
        planes.push(plane);
    }
    let mut out = Vec::new();
    let mut positions = vec![0usize; channels.len()];
    for row in first_row..first_row + rows {
        for ((channel, plane), position) in channels.iter().zip(&planes).zip(&mut positions) {
            if !row.is_multiple_of(channel.sampling.1) {
                continue;
            }
            let words = width / channel.sampling.0
                * if channel.sample_type == SampleType::F16 {
                    1
                } else {
                    2
                };
            for &word in &plane[*position..*position + words] {
                out.extend_from_slice(&word.to_le_bytes());
            }
            *position += words;
        }
    }
    Ok(out)
}

/// OpenEXR's `logTable` entry for a half: 8 ln(x), 0 for negative and
/// non-finite values.
fn b44_log(bits: u16) -> u16 {
    let value = f16::from_bits(bits);
    if !value.is_finite() || value.to_f32() < 0.0 {
        return 0;
    }
    f16::from_f32((8.0 * f64::from(value.to_f32()).ln()) as f32).to_bits()
}

fn b44_sign(value: u16) -> u16 {
    if value & 0x8000 != 0 {
        value & 0x7fff
    } else {
        !value
    }
}

/// A 14-byte B44 block: the first sample and 6-bit differences scaled by
/// `shift`, as `unpack14` computes them in 16-bit arithmetic.
fn unpack14(b: &[u8], s: &mut [u16; 16]) {
    let b: Vec<u32> = b.iter().map(|&byte| u32::from(byte)).collect();
    s[0] = ((b[0] << 8) | b[1]) as u16;
    let shift = b[2] >> 2;
    let bias = (0x20u32 << shift) as u16 as u32;
    let step = |previous: u16, bits: u32| -> u16 {
        u32::from(previous)
            .wrapping_add((bits & 0x3f) << shift)
            .wrapping_sub(bias) as u16
    };
    s[4] = step(s[0], (b[2] << 4) | (b[3] >> 4));
    s[8] = step(s[4], (b[3] << 2) | (b[4] >> 6));
    s[12] = step(s[8], b[4]);
    s[1] = step(s[0], b[5] >> 2);
    s[5] = step(s[4], (b[5] << 4) | (b[6] >> 4));
    s[9] = step(s[8], (b[6] << 2) | (b[7] >> 6));
    s[13] = step(s[12], b[7]);
    s[2] = step(s[1], b[8] >> 2);
    s[6] = step(s[5], (b[8] << 4) | (b[9] >> 4));
    s[10] = step(s[9], (b[9] << 2) | (b[10] >> 6));
    s[14] = step(s[13], b[10]);
    s[3] = step(s[2], b[11] >> 2);
    s[7] = step(s[6], (b[11] << 4) | (b[12] >> 4));
    s[11] = step(s[10], (b[12] << 2) | (b[13] >> 6));
    s[15] = step(s[14], b[13]);
    for value in s.iter_mut() {
        *value = b44_sign(*value);
    }
}

/// A 3-byte B44 block: sixteen copies of one sample.
fn unpack3(b: &[u8], s: &mut [u16; 16]) {
    let value = b44_sign((u16::from(b[0]) << 8) | u16::from(b[1]));
    s.fill(value);
}

/// Where the end of the header list is: the magic number and version, then
/// each header's attributes (`name\0type\0size value`) up to an empty name,
/// and after the headers of a multi-part file one more empty header.
fn headers_end(data: &[u8]) -> Option<usize> {
    let version = u32::from_le_bytes(data.get(4..8)?.try_into().ok()?);
    let multi_part = version & 0x1000 != 0;
    let mut position = 8usize;
    let terminated = |position: usize| -> Option<usize> {
        let length = data.get(position..)?.iter().position(|&byte| byte == 0)?;
        Some(position + length + 1)
    };
    loop {
        // One header.
        loop {
            if *data.get(position)? == 0 {
                position += 1;
                break;
            }
            position = terminated(position)?;
            position = terminated(position)?;
            let size = i32::from_le_bytes(data.get(position..position + 4)?.try_into().ok()?);
            position = position.checked_add(4 + usize::try_from(size).ok()?)?;
        }
        if !multi_part {
            return Some(position);
        }
        if *data.get(position)? == 0 {
            return Some(position + 1);
        }
    }
}

/// The file offsets of part `part`'s chunks, from its offset table.
fn part_chunk_offsets(
    data: &[u8],
    headers: &[exr::meta::header::Header],
    part: usize,
) -> Result<Vec<u64>, DecodeError> {
    let invalid = || DecodeError::new("EXR offset table is truncated");
    let mut table = headers_end(data).ok_or_else(invalid)?;
    for header in &headers[..part] {
        table = header
            .chunk_count
            .checked_mul(8)
            .and_then(|bytes| table.checked_add(bytes))
            .ok_or_else(invalid)?;
    }
    let count = headers[part].chunk_count;
    let bytes = count
        .checked_mul(8)
        .and_then(|bytes| data.get(table..table.checked_add(bytes)?))
        .ok_or_else(invalid)?;
    let offsets: Vec<u64> = bytes
        .as_chunks::<8>()
        .0
        .iter()
        .map(|entry| u64::from_le_bytes(*entry))
        .collect();
    if offsets
        .iter()
        .any(|&offset| offset == 0 || offset >= data.len() as u64)
    {
        // OpenEXR leaves a chunk it never wrote at 0: the file is incomplete.
        return Err(DecodeError::new("EXR is missing scanline blocks"));
    }
    Ok(offsets)
}

fn store_line(samples: &mut FlatSamples, start: usize, line: &[u8], little_endian: bool) {
    match samples {
        FlatSamples::F16(out) => {
            for (value, bytes) in out[start..].iter_mut().zip(line.as_chunks::<2>().0.iter()) {
                let bytes = [bytes[0], bytes[1]];
                *value = f16::from_bits(if little_endian {
                    u16::from_le_bytes(bytes)
                } else {
                    u16::from_ne_bytes(bytes)
                });
            }
        }
        FlatSamples::F32(out) => {
            for (value, bytes) in out[start..].iter_mut().zip(line.as_chunks::<4>().0.iter()) {
                let bytes = [bytes[0], bytes[1], bytes[2], bytes[3]];
                *value = if little_endian {
                    f32::from_le_bytes(bytes)
                } else {
                    f32::from_ne_bytes(bytes)
                };
            }
        }
        FlatSamples::U32(out) => {
            for (value, bytes) in out[start..].iter_mut().zip(line.as_chunks::<4>().0.iter()) {
                let bytes = [bytes[0], bytes[1], bytes[2], bytes[3]];
                *value = if little_endian {
                    u32::from_le_bytes(bytes)
                } else {
                    u32::from_ne_bytes(bytes)
                };
            }
        }
    }
}

/// A channel at full resolution: each sample repeated over the
/// `x_sampling` by `y_sampling` pixels it covers.
pub(crate) fn upsample(channel: SampledChannel, width: usize, height: usize) -> FlatSamples {
    let (xs, ys) = (channel.x_sampling, channel.y_sampling);
    if xs == 1 && ys == 1 {
        return channel.samples;
    }
    fn spread<T: Copy>(source: &[T], width: usize, height: usize, xs: usize, ys: usize) -> Vec<T> {
        let row_samples = width / xs;
        let mut out = Vec::with_capacity(width * height);
        for y in 0..height {
            let row = &source[y / ys * row_samples..][..row_samples];
            for x in 0..width {
                out.push(row[x / xs]);
            }
        }
        out
    }
    match channel.samples {
        FlatSamples::F16(values) => FlatSamples::F16(spread(&values, width, height, xs, ys)),
        FlatSamples::F32(values) => FlatSamples::F32(spread(&values, width, height, xs, ys)),
        FlatSamples::U32(values) => FlatSamples::U32(spread(&values, width, height, xs, ys)),
    }
}

/// A channel as half floats, as OpenEXR's RGBA interface reads every channel.
fn to_half(samples: FlatSamples) -> Vec<f16> {
    match samples {
        FlatSamples::F16(values) => values,
        FlatSamples::F32(values) => values.into_iter().map(f16::from_f32).collect(),
        FlatSamples::U32(values) => values
            .into_iter()
            .map(|v| f16::from_f32(v as f32))
            .collect(),
    }
}

/// The luminance weights of the image's primaries (`RgbaYca::computeYw`),
/// in single precision as OpenEXR computes them: Rec. ITU-R BT.709 when the
/// header has no `chromaticities`.
pub(crate) fn luminance_weights(
    chromaticities: Option<exr::meta::attribute::Chromaticities>,
) -> [f32; 3] {
    let (red, green, blue, white) = match chromaticities {
        Some(c) => (
            (c.red.0, c.red.1),
            (c.green.0, c.green.1),
            (c.blue.0, c.blue.1),
            (c.white.0, c.white.1),
        ),
        None => ((0.64, 0.33), (0.30, 0.60), (0.15, 0.06), (0.3127, 0.3290)),
    };
    // `RGBtoXYZ(chromaticities, 1)`, operation by operation.
    let y = 1.0f32;
    let x_white = white.0 * y / white.1;
    let z_white = (1.0 - white.0 - white.1) * y / white.1;
    let d = red.0 * (blue.1 - green.1) + blue.0 * (green.1 - red.1) + green.0 * (red.1 - blue.1);
    let sr_n = x_white * (blue.1 - green.1)
        - green.0 * (y * (blue.1 - 1.0) + blue.1 * (x_white + z_white))
        + blue.0 * (y * (green.1 - 1.0) + green.1 * (x_white + z_white));
    let sg_n = x_white * (red.1 - blue.1)
        + red.0 * (y * (blue.1 - 1.0) + blue.1 * (x_white + z_white))
        - blue.0 * (y * (red.1 - 1.0) + red.1 * (x_white + z_white));
    let sb_n = x_white * (green.1 - red.1)
        - red.0 * (y * (green.1 - 1.0) + green.1 * (x_white + z_white))
        + green.0 * (y * (red.1 - 1.0) + red.1 * (x_white + z_white));
    let m01 = sr_n / d * red.1;
    let m11 = sg_n / d * green.1;
    let m21 = sb_n / d * blue.1;
    let sum = m01 + m11 + m21;
    let weights = [m01 / sum, m11 / sum, m21 / sum];
    if weights.iter().all(|w| w.is_finite()) {
        weights
    } else {
        // Degenerate primaries, which OpenEXR refuses: fall back to BT.709.
        luminance_weights(None)
    }
}

/// The chroma reconstruction filter's taps, at odd offsets -13..=13.
const CHROMA_TAPS: [f32; 14] = [
    0.002128, -0.007540, 0.019597, -0.043159, 0.087929, -0.186077, 0.627123, 0.627123, -0.186077,
    0.087929, -0.043159, 0.019597, -0.007540, 0.002128,
];

#[derive(Clone, Copy, Default)]
struct Rgba {
    r: f16,
    g: f16,
    b: f16,
    a: f16,
}

/// `std::max`/`std::min` as OpenEXR calls them: the first argument unless
/// the second is strictly greater (smaller), so a NaN behaves the same way.
fn max_f(a: f32, b: f32) -> f32 {
    if a < b {
        b
    } else {
        a
    }
}

fn min_f(a: f32, b: f32) -> f32 {
    if b < a {
        b
    } else {
        a
    }
}

fn filter(taps: impl Iterator<Item = f16>) -> f16 {
    let mut sum = 0.0f32;
    for (index, (value, weight)) in taps.zip(CHROMA_TAPS).enumerate() {
        let term = value.to_f32() * weight;
        sum = if index == 0 { term } else { sum + term };
    }
    f16::from_f32(sum)
}

fn yca_to_rgba(yw: [f32; 3], pixel: Rgba) -> Rgba {
    if pixel.r.to_f32() == 0.0 && pixel.b.to_f32() == 0.0 {
        // Both chroma channels zero: grey, exactly the luminance.
        return Rgba {
            r: pixel.g,
            g: pixel.g,
            b: pixel.g,
            a: pixel.a,
        };
    }
    let y = pixel.g.to_f32();
    let r = (pixel.r.to_f32() + 1.0) * y;
    let b = (pixel.b.to_f32() + 1.0) * y;
    let g = (y - r * yw[0] - b * yw[2]) / yw[1];
    Rgba {
        r: f16::from_f32(r),
        g: f16::from_f32(g),
        b: f16::from_f32(b),
        a: pixel.a,
    }
}

fn saturation(pixel: Rgba) -> f32 {
    let (r, g, b) = (pixel.r.to_f32(), pixel.g.to_f32(), pixel.b.to_f32());
    let max = max_f(r, max_f(g, b));
    let min = min_f(r, min_f(g, b));
    if max > 0.0 {
        1.0 - min / max
    } else {
        0.0
    }
}

fn desaturate(pixel: Rgba, f: f32, yw: [f32; 3]) -> Rgba {
    let (r, g, b) = (pixel.r.to_f32(), pixel.g.to_f32(), pixel.b.to_f32());
    // `rgbMax` stays a half in OpenEXR; every input already is one.
    let max = max_f(r, max_f(g, b));
    let mut out = Rgba {
        r: f16::from_f32(max_f(max - (max - r) * f, 0.0)),
        g: f16::from_f32(max_f(max - (max - g) * f, 0.0)),
        b: f16::from_f32(max_f(max - (max - b) * f, 0.0)),
        a: pixel.a,
    };
    let y_in = r * yw[0] + g * yw[1] + b * yw[2];
    let y_out = out.r.to_f32() * yw[0] + out.g.to_f32() * yw[1] + out.b.to_f32() * yw[2];
    if y_out > 0.0 {
        let scale = y_in / y_out;
        out.r = f16::from_f32(out.r.to_f32() * scale);
        out.g = f16::from_f32(out.g.to_f32() * scale);
        out.b = f16::from_f32(out.b.to_f32() * scale);
    }
    out
}

/// `RgbaYca::fixSaturation` for one row between its neighbours.
fn fix_saturation(yw: [f32; 3], above: &[Rgba], row: &[Rgba], below: &[Rgba], out: &mut [Rgba]) {
    let n = row.len();
    let mut a2 = saturation(above[0]);
    let mut a1 = a2;
    let mut b2 = saturation(below[0]);
    let mut b1 = b2;
    for i in 0..n {
        let a0 = a1;
        a1 = a2;
        let b0 = b1;
        b1 = b2;
        if i < n - 1 {
            a2 = saturation(above[i + 1]);
            b2 = saturation(below[i + 1]);
        }
        let s_mean = min_f(1.0, 0.25 * (a0 + a2 + b0 + b2));
        let pixel = row[i];
        let s = saturation(pixel);
        if s > s_mean {
            let s_max = min_f(1.0, 1.0 - (1.0 - s_mean) * 0.25);
            if s > s_max {
                out[i] = desaturate(pixel, s_max / s, yw);
                continue;
            }
        }
        out[i] = pixel;
    }
}

/// RGB(A) planes, as half floats, of a luminance/chroma image: `y` (and `a`)
/// at full resolution, `ry` and `by` at half resolution in both directions.
/// `width` and `height` are even and the data window starts on even
/// coordinates, as OpenEXR requires of such files.
pub(crate) fn luminance_chroma_to_rgb(
    width: usize,
    height: usize,
    yw: [f32; 3],
    y: SampledChannel,
    ry: SampledChannel,
    by: SampledChannel,
    a: Option<SampledChannel>,
) -> Result<Vec<FlatSamples>, DecodeError> {
    if (y.x_sampling, y.y_sampling) != (1, 1)
        || (ry.x_sampling, ry.y_sampling) != (2, 2)
        || (by.x_sampling, by.y_sampling) != (2, 2)
        || a.as_ref()
            .is_some_and(|a| (a.x_sampling, a.y_sampling) != (1, 1))
    {
        return Err(DecodeError::new(
            "EXR luminance/chroma channels use a sampling other than full-resolution Y with RY and BY at half resolution",
        ));
    }
    let has_alpha = a.is_some();
    let y = to_half(y.samples);
    let ry = to_half(ry.samples);
    let by = to_half(by.samples);
    let a = a.map(|a| to_half(a.samples));
    let one = f16::from_f32(1.0);
    let chroma_width = width / 2;

    // `readYCAScanLine` for every even row: the row's chroma with the odd
    // columns filled by the horizontal filter. Columns left of the image
    // repeat the first sample and columns right of it the last.
    let even_rows = height / 2;
    let mut horizontal = vec![(f16::ZERO, f16::ZERO); even_rows * width];
    for row in 0..even_rows {
        let ry_row = &ry[row * chroma_width..][..chroma_width];
        let by_row = &by[row * chroma_width..][..chroma_width];
        let at = |samples: &[f16], column: isize| -> f16 {
            let column = column.clamp(0, width as isize - 2) as usize;
            samples[column / 2]
        };
        let out = &mut horizontal[row * width..][..width];
        for (column, value) in out.iter_mut().enumerate() {
            *value = if column % 2 == 1 {
                let taps = |samples: &[f16]| {
                    filter((0..14).map(|k| at(samples, column as isize - 13 + 2 * k as isize)))
                };
                (taps(ry_row), taps(by_row))
            } else {
                (ry_row[column / 2], by_row[column / 2])
            };
        }
    }

    // A row outside the image reads the first row above it and the
    // second-to-last row (the last row with chroma) below it.
    let clamp_row = |row: isize| -> usize {
        if row < 0 {
            0
        } else if row > height as isize - 1 {
            height - 2
        } else {
            row as usize
        }
    };
    // Row `row` (possibly outside the image) converted to RGB before the
    // saturation correction: chroma from the row itself on even rows, from
    // the vertical filter over the even rows around it on odd rows.
    let rgb_row = |row: isize, out: &mut [Rgba]| {
        let source = clamp_row(row);
        for column in 0..width {
            let (r, b) = if row.rem_euclid(2) == 0 {
                horizontal[source / 2 * width + column]
            } else {
                let taps = |pick: fn((f16, f16)) -> f16| {
                    filter((0..14).map(|k| {
                        let even = clamp_row(row - 13 + 2 * k as isize);
                        pick(horizontal[even / 2 * width + column])
                    }))
                };
                (taps(|c| c.0), taps(|c| c.1))
            };
            let index = source * width + column;
            out[column] = yca_to_rgba(
                yw,
                Rgba {
                    r,
                    g: y[index],
                    b,
                    a: a.as_ref().map_or(one, |a| a[index]),
                },
            );
        }
    };

    let pixels = width * height;
    let mut planes: Vec<Vec<f16>> = (0..if has_alpha { 4 } else { 3 })
        .map(|_| Vec::with_capacity(pixels))
        .collect();
    let mut window = [
        vec![Rgba::default(); width],
        vec![Rgba::default(); width],
        vec![Rgba::default(); width],
    ];
    rgb_row(-1, &mut window[0]);
    rgb_row(0, &mut window[1]);
    let mut fixed = vec![Rgba::default(); width];
    for row in 0..height {
        rgb_row(row as isize + 1, &mut window[2]);
        fix_saturation(yw, &window[0], &window[1], &window[2], &mut fixed);
        for pixel in &fixed {
            planes[0].push(pixel.r);
            planes[1].push(pixel.g);
            planes[2].push(pixel.b);
            if has_alpha {
                planes[3].push(pixel.a);
            }
        }
        window.rotate_left(1);
    }
    Ok(planes.into_iter().map(FlatSamples::F16).collect())
}

#[cfg(test)]
mod tests {
    use crate::formats::exr::decode_exr_impl;
    use exr::prelude::f16;

    fn sample(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/../../test-samples/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .expect("fixture")
    }

    fn labels(metadata_json: &str) -> Vec<String> {
        // The fixtures' labels hold no quotes or brackets.
        let start = metadata_json.find("\"labels\":[").expect("labels") + 10;
        let end = start + metadata_json[start..].find(']').expect("labels end");
        metadata_json[start..end]
            .split(',')
            .map(|label| label.trim_matches('"').to_string())
            .collect()
    }

    fn planar_samples(result: &crate::ExrResult) -> Vec<f32> {
        let planar = result.planar.as_ref().expect("planar");
        let mut out = vec![0.0; planar.pixel_count() * result.channels as usize];
        assert!(planar.pack_pixels_into(0, &mut out));
        out
    }

    /// OpenEXR wrote each fixture with `RgbaOutputFile` (`WRITE_YCA` and
    /// ZIP; `WRITE_YC` and B44, whose chroma is stored as `pLinear`, with a
    /// data window at (-4, 2)), and the `_ref` file with what its
    /// `RgbaInputFile` read back from it, as plain RGB(A) halves. The colour
    /// shown must be that reading, bit for bit, on both decode paths.
    #[test]
    fn luminance_chroma_matches_openexr() {
        for (name, reference, channels) in [
            (
                "exr_luminance_chroma_zip.exr",
                "exr_luminance_chroma_zip_ref.exr",
                4,
            ),
            (
                "exr_luminance_chroma_b44.exr",
                "exr_luminance_chroma_b44_ref.exr",
                3,
            ),
        ] {
            let ours = decode_exr_impl(&sample(name), false, 0).unwrap();
            let theirs = decode_exr_impl(&sample(reference), false, 0).unwrap();
            assert_eq!(ours.channels, channels, "{name}");
            assert_eq!(
                (ours.width, ours.height),
                (theirs.width, theirs.height),
                "{name}"
            );
            let bits = |values: &[f32]| values.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
            assert_eq!(bits(&ours.data_f32), bits(&theirs.data_f32), "{name}");
            assert_eq!(ours.data_type, 1016, "{name} is half float");
            assert_eq!(
                (ours.data_min, ours.data_max),
                (theirs.data_min, theirs.data_max)
            );
            let colour = if channels == 4 { "RGBA" } else { "RGB" };
            assert_eq!(labels(&ours.metadata_json), [colour, "Y"], "{name}");
            assert_eq!(
                ours.displayed_channels_csv,
                ["R", "G", "B", "A"][..channels as usize].join(",")
            );

            let planar = decode_exr_impl(&sample(name), true, 0).unwrap();
            assert_eq!(
                bits(&planar_samples(&planar)),
                bits(&ours.data_f32),
                "{name} planar"
            );

            // The luminance on its own is the file's Y channel.
            let luminance = decode_exr_impl(&sample(name), false, 1).unwrap();
            assert_eq!(
                (
                    luminance.channels,
                    luminance.displayed_channels_csv.as_str()
                ),
                (1, "Y")
            );
            assert!(luminance.data_f32.iter().all(|v| v.is_finite()));
        }
    }

    /// A channel stored at a coarser sampling than the image (here a FLOAT
    /// `mask` at 2x2 beside full-resolution R, G, B, written by OpenEXR's
    /// `OutputFile`) is shown with each sample over the pixels it covers.
    #[test]
    fn subsampled_channel_repeats_its_samples() {
        let data = sample("exr_subsampled_mask.exr");
        let colour = decode_exr_impl(&data, false, 0).unwrap();
        assert_eq!(labels(&colour.metadata_json), ["RGB", "mask"]);
        let (width, height) = (colour.width as usize, colour.height as usize);
        assert_eq!((width, height), (24, 20));
        for y in 0..height {
            for x in 0..width {
                let pixel = &colour.data_f32[(y * width + x) * 3..][..3];
                assert_eq!(pixel, [x as f32 * 0.25, y as f32 * 0.5, 1.0]);
            }
        }
        let mask = decode_exr_impl(&data, false, 1).unwrap();
        assert_eq!((mask.channels, mask.data_type), (1, 1015));
        for y in 0..height {
            for x in 0..width {
                let expected = (y / 2 * 100 + x / 2) as f32 + 0.5;
                assert_eq!(mask.data_f32[y * width + x], expected, "({x}, {y})");
            }
        }
    }

    /// How luminance/chroma channels are listed: the colour first, then the
    /// luminance alone; chroma is never offered alone.
    #[test]
    fn luminance_chroma_groups() {
        let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
        let listed = |list: &[&str]| {
            crate::formats::exr::exr_channel_groups(&names(list))
                .into_iter()
                .map(|group| group.label)
                .collect::<Vec<_>>()
        };
        assert_eq!(listed(&["A", "BY", "RY", "Y"]), ["RGBA", "Y"]);
        assert_eq!(listed(&["BY", "RY", "Y", "Z"]), ["RGB", "Y", "Z"]);
        assert_eq!(
            listed(&["beauty.BY", "beauty.RY", "beauty.Y", "depth.Z"]),
            ["beauty.RGB", "beauty.Y", "depth.Z"]
        );
        // An RGB file with a separate luminance/chroma layer.
        assert_eq!(
            listed(&["B", "G", "R", "preview.BY", "preview.RY", "preview.Y"]),
            ["RGB", "preview.RGB", "preview.Y"]
        );
        // Luminance without chroma stays a grey image.
        assert_eq!(listed(&["A", "Y"]), ["Y", "A"]);
    }

    /// `b44_log` against OpenEXR's generated table:
    /// `EXR_B44_LOG_TABLE=log.bin` (65536 little-endian u16).
    #[test]
    #[ignore]
    fn b44_log_matches_openexr_table() {
        let table = std::fs::read(std::env::var("EXR_B44_LOG_TABLE").unwrap()).unwrap();
        let mut differing = 0;
        for (bits, entry) in table.as_chunks::<2>().0.iter().enumerate() {
            let expected = u16::from_le_bytes([entry[0], entry[1]]);
            if super::b44_log(bits as u16) != expected {
                differing += 1;
            }
        }
        assert_eq!(differing, 0);
    }

    /// Compare decodes with OpenEXR's `RgbaInputFile` dumps (RGBA halves per
    /// pixel): `EXR_YCA_PAIRS=a.exr:a.raw,b.exr:b.raw`.
    #[test]
    #[ignore]
    fn matches_openexr_dumps() {
        let pairs = std::env::var("EXR_YCA_PAIRS").expect("EXR_YCA_PAIRS");
        let mut failures = 0;
        for pair in pairs.split(',') {
            let (exr, raw) = pair.split_once(':').unwrap();
            let result = decode_exr_impl(&std::fs::read(exr).unwrap(), false, 0).unwrap();
            let reference: Vec<f32> = std::fs::read(raw)
                .unwrap()
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| f16::from_bits(u16::from_le_bytes([b[0], b[1]])).to_f32())
                .collect();
            let channels = result.channels as usize;
            let pixels = (result.width * result.height) as usize;
            let mut worst = 0.0f32;
            let mut differing = 0;
            for pixel in 0..pixels {
                for c in 0..channels {
                    let ours = result.data_f32[pixel * channels + c];
                    let theirs = reference[pixel * 4 + c];
                    if ours.to_bits() != theirs.to_bits() && !(ours.is_nan() && theirs.is_nan()) {
                        differing += 1;
                        worst = worst.max((ours - theirs).abs());
                    }
                }
            }
            println!(
                "{exr}: {}x{}x{channels} {} differing samples, worst {worst} meta {}",
                result.width, result.height, differing, result.metadata_json
            );
            if differing > 0 {
                failures += 1;
            }
        }
        assert_eq!(failures, 0);
    }
}
