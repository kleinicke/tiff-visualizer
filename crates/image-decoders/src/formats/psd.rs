//! The merged (composite) image of an 8-bit RGB or grayscale Photoshop
//! document, in row ranges, so the viewer can decode it across its worker
//! pool.
//!
//! The viewer's PSD reader is ag-psd; its composite is the authoritative
//! preview, so these rows must equal ag-psd's output byte for byte:
//!
//! - The output is RGBA, starting from opaque black.
//! - The channel list is R, G, B (grayscale: gray alone), then channels 3 and
//!   up when the header names more than three, or else channel 3 (alpha)
//!   when the layer count is negative ("global alpha"). List entry `i` goes to
//!   output byte `list[i]` of each pixel; entries past the fourth, or aimed
//!   past alpha, are skipped. Grayscale then copies gray into green and blue.
//! - `PackBits` rows stop writing at `width`; a source byte read past the row's
//!   end is 0, header 128 is skipped. ag-psd's write position runs on across
//!   rows, so a row that fills fewer than `width` pixels shifts every later
//!   row. Such files are rejected here (decoding fails) and stay with ag-psd.
//! - With global alpha the white matte is removed in f64 and stored through a
//!   `Uint8ClampedArray` (clamped, ties to even).

use std::borrow::Cow;

use crate::DecodeError;

/// Where each composite row of each channel starts.
pub struct PsdCompositePlan {
    pub width: u32,
    pub height: u32,
    /// The output byte (0-3) each planned channel lands in.
    pub targets: Vec<u8>,
    /// Gray in byte 0, copied into green and blue after decoding.
    pub grayscale: bool,
    /// The document's layer count is negative; see the module comment.
    pub global_alpha: bool,
    /// 0 raw, 1 `PackBits`.
    pub compression: u32,
    /// `targets.len() * height` byte offsets, channel-major: row `y` of
    /// planned channel `c` starts at `row_offsets[c * height + y]`.
    pub row_offsets: Vec<u64>,
    /// The matching row lengths in bytes.
    pub row_counts: Vec<u32>,
}

/// What decoding a range of composite rows needs from the plan.
pub struct PsdRowLayout<'a> {
    pub width: usize,
    /// The plan's `targets`.
    pub targets: &'a [u8],
    /// 0 raw, 1 `PackBits`.
    pub compression: u32,
    pub global_alpha: bool,
    pub grayscale: bool,
}

/// Random access to a document's bytes. The plan reads only the header,
/// three section lengths and the composite's row-length table, so a caller
/// whose bytes live outside this memory (the viewer's file, in JavaScript)
/// copies those few ranges instead of the whole document.
pub trait PsdBytes {
    /// The document's length in bytes.
    fn len(&self) -> usize;
    /// Whether the document has no bytes.
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// `length` bytes at `offset`; `offset + length` is within `len()`.
    fn read(&self, offset: usize, length: usize) -> Cow<'_, [u8]>;
}

impl PsdBytes for [u8] {
    fn len(&self) -> usize {
        <[u8]>::len(self)
    }
    fn read(&self, offset: usize, length: usize) -> Cow<'_, [u8]> {
        Cow::Borrowed(&self[offset..offset + length])
    }
}

struct Reader<'a, S: PsdBytes + ?Sized> {
    data: &'a S,
    offset: usize,
}

impl<'a, S: PsdBytes + ?Sized> Reader<'a, S> {
    fn bytes(&mut self, length: usize) -> Result<Cow<'a, [u8]>, DecodeError> {
        let end = self
            .offset
            .checked_add(length)
            .filter(|end| *end <= self.data.len())
            .ok_or_else(|| DecodeError::new("PSD: truncated file"))?;
        let bytes = self.data.read(self.offset, length);
        self.offset = end;
        Ok(bytes)
    }
    fn u16(&mut self) -> Result<u16, DecodeError> {
        let b = self.bytes(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }
    fn u32(&mut self) -> Result<u32, DecodeError> {
        let b = self.bytes(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    /// A section length: 4 bytes, or 8 in a PSB (whose high word must be 0,
    /// as ag-psd requires).
    fn section_length(&mut self, large: bool) -> Result<usize, DecodeError> {
        if large && self.u32()? != 0 {
            return Err(DecodeError::new(
                "PSD: sections over 4 GB are not supported",
            ));
        }
        Ok(self.u32()? as usize)
    }
    /// Moves past `length` bytes without reading them.
    fn skip(&mut self, length: usize) -> Result<(), DecodeError> {
        self.offset = self
            .offset
            .checked_add(length)
            .filter(|end| *end <= self.data.len())
            .ok_or_else(|| DecodeError::new("PSD: truncated file"))?;
        Ok(())
    }
}

/// The plan for an 8-bit RGB or grayscale composite stored raw or as `PackBits`. Anything
/// else (other color modes or depths, unknown compression) is an error, and
/// the caller keeps decoding the document with ag-psd.
pub(crate) fn psd_composite_plan<S: PsdBytes + ?Sized>(
    data: &S,
) -> Result<PsdCompositePlan, DecodeError> {
    let mut reader = Reader { data, offset: 0 };
    if *reader.bytes(4)? != *b"8BPS" {
        return Err(DecodeError::new("PSD: missing 8BPS signature"));
    }
    let version = reader.u16()?;
    if version != 1 && version != 2 {
        return Err(DecodeError::new("PSD: unknown version"));
    }
    let large = version == 2;
    reader.skip(6)?;
    let header_channels = reader.u16()?;
    let height = reader.u32()?;
    let width = reader.u32()?;
    let depth = reader.u16()?;
    let color_mode = reader.u16()?;
    let grayscale = color_mode == 1;
    if (color_mode != 3 && !grayscale) || depth != 8 || width == 0 || height == 0 {
        return Err(DecodeError::new(
            "PSD: only 8-bit RGB and grayscale composites are planned",
        ));
    }

    // Color mode data, then image resources.
    for _ in 0..2 {
        let length = reader.u32()? as usize;
        reader.skip(length)?;
    }
    // Layer and mask information: only the sign of the layer count matters.
    let layer_and_mask = reader.section_length(large)?;
    let section_end = reader
        .offset
        .checked_add(layer_and_mask)
        .filter(|end| *end <= data.len())
        .ok_or_else(|| DecodeError::new("PSD: truncated layer section"))?;
    let mut global_alpha = false;
    if layer_and_mask > 0 && reader.section_length(large)? > 0 {
        global_alpha = reader.u16()?.cast_signed() < 0;
    }
    reader.offset = section_end;

    let compression = u32::from(reader.u16()?);
    if compression > 1 {
        return Err(DecodeError::new("PSD: unsupported composite compression"));
    }
    let mut list: Vec<u16> = if grayscale { vec![0] } else { vec![0, 1, 2] };
    if header_channels > 3 {
        list.extend(3..header_channels);
    } else if global_alpha {
        list.push(3);
    }
    let listed = list.len();
    let height_rows = height as usize;
    let mut lengths = Vec::with_capacity(listed * height_rows);
    if compression == 1 {
        // One read for the whole table: each read may be a copy across the
        // JavaScript boundary.
        let entry = if large { 4 } else { 2 };
        let table_bytes = (listed * height_rows)
            .checked_mul(entry)
            .ok_or_else(|| DecodeError::new("PSD: truncated file"))?;
        let table = reader.bytes(table_bytes)?;
        if large {
            let (entries, _) = table.as_chunks::<4>();
            lengths.extend(entries.iter().map(|b| u32::from_be_bytes(*b)));
        } else {
            let (entries, _) = table.as_chunks::<2>();
            lengths.extend(entries.iter().map(|b| u32::from(u16::from_be_bytes(*b))));
        }
    } else {
        lengths.resize(listed * height_rows, width);
    }
    // Only list entries 0-3 aimed at bytes 0-3 are decoded, and those form a
    // prefix of the list (targets rise by at least one per entry).
    let targets: Vec<u8> = list
        .iter()
        .take(4)
        .take_while(|&&target| target <= 3)
        .map(|&target| u8::try_from(target).unwrap_or(u8::MAX))
        .collect();
    let channels = targets.len();
    let mut row_offsets = Vec::with_capacity(channels * height_rows);
    let mut row_counts = Vec::with_capacity(channels * height_rows);
    let mut offset = reader.offset as u64;
    for (index, &length) in lengths.iter().enumerate() {
        if index < channels * height_rows {
            row_offsets.push(offset);
            row_counts.push(length);
        }
        offset += u64::from(length);
    }
    // ag-psd reads (and skips) every listed channel; a file too short for
    // them fails there, so it is not planned here either.
    if offset > data.len() as u64 {
        return Err(DecodeError::new("PSD: composite rows extend past the file"));
    }
    Ok(PsdCompositePlan {
        width,
        height,
        targets,
        grayscale,
        global_alpha,
        compression,
        row_offsets,
        row_counts,
    })
}

/// Decode `rows` composite rows to RGBA. `blob` holds those rows' bytes for
/// each planned channel in turn (channel-major, as in the plan), `counts`
/// their lengths in the same order, `targets` the plan's output bytes.
///
/// # Errors
///
/// Lengths that do not match `blob`, or a `PackBits` row that does not fill
/// exactly `width` pixels (ag-psd would shift the rows after it).
pub(crate) fn decode_psd_composite_rows(
    blob: &[u8],
    counts: &[u32],
    rows: usize,
    layout: &PsdRowLayout,
) -> Result<Vec<u8>, DecodeError> {
    let PsdRowLayout {
        width,
        targets,
        compression,
        global_alpha,
        grayscale,
    } = *layout;
    let channels = targets.len();
    if channels == 0
        || channels > 4
        || targets.iter().any(|&t| t > 3)
        || counts.len() != channels * rows
    {
        return Err(DecodeError::new("PSD rows: counts do not match the range"));
    }
    // Where each channel's rows start in `blob`; rows are then decoded one
    // image row at a time, every channel into its own plane, and interleaved.
    let mut cursors = [0usize; 4];
    let mut position = 0usize;
    for (channel, cursor) in cursors.iter_mut().enumerate().take(channels) {
        *cursor = position;
        for &count in &counts[channel * rows..(channel + 1) * rows] {
            position = position
                .checked_add(count as usize)
                .filter(|end| *end <= blob.len())
                .ok_or_else(|| DecodeError::new("PSD rows: blob is shorter than its counts"))?;
        }
    }
    // Planes no channel lands in keep ag-psd's starting value: opaque black.
    // Each plane has `BLOCK` bytes of slack after the row for `unpack_bits`'
    // whole-block writes.
    let stride = width + BLOCK;
    let mut planes = vec![0u8; stride * 4];
    planes[3 * stride..].fill(255);
    let mut out = vec![0u8; width * rows * 4];
    for (y, row) in out.chunks_exact_mut(width * 4).enumerate() {
        for (channel, cursor) in cursors.iter_mut().enumerate().take(channels) {
            let count = counts[channel * rows + y] as usize;
            let source = &blob[*cursor..*cursor + count];
            *cursor += count;
            let target = usize::from(targets[channel]);
            let plane = &mut planes[target * stride..(target + 1) * stride];
            let written = if compression == 1 {
                unpack_bits(source, plane, width)
            } else {
                let copied = source.len().min(width);
                plane[..copied].copy_from_slice(&source[..copied]);
                source.len()
            };
            if written != width {
                return Err(DecodeError::new(
                    "PSD rows: a row does not fill the image width",
                ));
            }
        }
        let plane = |index: usize| &planes[index * stride..index * stride + width];
        let (red, green, blue, alpha) = (plane(0), plane(1), plane(2), plane(3));
        // Grayscale copies gray into green and blue.
        let (green, blue) = if grayscale { (red, red) } else { (green, blue) };
        for ((((pixel, &r), &g), &b), &a) in row
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(red)
            .zip(green)
            .zip(blue)
            .zip(alpha)
        {
            *pixel = [r, g, b, a];
        }
        if global_alpha {
            remove_white_matte(row);
        }
    }
    Ok(out)
}

/// Run length that `unpack_bits` writes as one whole block.
const BLOCK: usize = 16;

/// ag-psd's `PackBits` loop for one row of one channel, into
/// `plane[..width]`. Returns how many pixels it wrote (at most `width`); a
/// source byte read past the row's end is 0, header 128 is skipped. Once the
/// row is full the rest of the source cannot write anything, so decoding
/// stops there.
///
/// Photographs are mostly runs of a few bytes, and their unpredictable
/// lengths, not the copying, cost the time. A run of up to `BLOCK` bytes is
/// therefore written as one whole block (a literal's next `BLOCK` source
/// bytes, or the repeated byte `BLOCK` times) and the position advances by
/// its length; the bytes past it are overwritten by the next run or lie in
/// `plane`'s slack. Runs near the source's end and longer runs take the
/// exact path.
fn unpack_bits(source: &[u8], plane: &mut [u8], width: usize) -> usize {
    debug_assert!(plane.len() >= width + BLOCK);
    let mut x = 0usize;
    let mut i = 0usize;
    while i < source.len() && x < width {
        let header = source[i];
        let literal = header < 128;
        let length = if literal {
            usize::from(header) + 1
        } else {
            usize::from(header.wrapping_neg()) + 1
        };
        if header != 128 && length <= BLOCK && i + 1 + BLOCK <= source.len() {
            let block: [u8; BLOCK] = if literal {
                source[i + 1..i + 1 + BLOCK]
                    .try_into()
                    .unwrap_or([0; BLOCK])
            } else {
                [source[i + 1]; BLOCK]
            };
            plane[x..x + BLOCK].copy_from_slice(&block);
            x = (x + length).min(width);
            i += if literal { 1 + length } else { 2 };
        } else if header > 128 {
            let value = source.get(i + 1).copied().unwrap_or(0);
            let stop = (x + length).min(width);
            plane[x..stop].fill(value);
            x = stop;
            i += 2;
        } else if literal {
            let length = length.min(width - x);
            let start = i + 1;
            let available = source.len().saturating_sub(start).min(length);
            plane[x..x + available].copy_from_slice(&source[start..start + available]);
            plane[x + available..x + length].fill(0);
            x += length;
            i = start + length;
        } else {
            i += 1;
        }
    }
    x
}

/// ag-psd's "remove weird white matte" for global-alpha composites.
fn remove_white_matte(rgba: &mut [u8]) {
    for pixel in rgba.as_chunks_mut::<4>().0 {
        let alpha = pixel[3];
        if alpha != 0 && alpha != 255 {
            let ra = 1.0 / (f64::from(alpha) / 255.0);
            let inv_a = 255.0 * (1.0 - ra);
            for value in &mut pixel[..3] {
                *value = clamp_u8(f64::from(*value) * ra + inv_a);
            }
        }
    }
}

/// `Uint8ClampedArray` element conversion: NaN to 0, clamp, round half to even.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)] // clamped to 0..=255
fn clamp_u8(value: f64) -> u8 {
    if value.is_nan() {
        0
    } else {
        value.clamp(0.0, 255.0).round_ties_even() as u8
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn literal_and_repeat_runs_fill_a_row() {
        // 2 literals (header 1), then 3 repeats of 9 (header 254 = -2).
        let mut row = vec![0u8; 5 + BLOCK];
        let written = unpack_bits(&[1, 7, 8, 254, 9], &mut row, 5);
        assert_eq!(written, 5);
        assert_eq!(row[..5], [7, 8, 9, 9, 9]);
    }

    #[test]
    fn runs_stop_at_the_width_and_short_rows_are_rejected() {
        let mut row = vec![0u8; 2 + BLOCK];
        assert_eq!(unpack_bits(&[253, 5], &mut row, 2), 2);
        assert_eq!(unpack_bits(&[0, 5], &mut row, 2), 1);
        // A literal run past the source's end reads zeros; 128 is skipped.
        let mut row = vec![9u8; 4 + BLOCK];
        assert_eq!(unpack_bits(&[128, 3, 4], &mut row, 4), 4);
        assert_eq!(row[..4], [4, 0, 0, 0]);
        let layout = PsdRowLayout {
            width: 2,
            targets: &[0, 1, 2],
            compression: 1,
            global_alpha: false,
            grayscale: false,
        };
        let error = decode_psd_composite_rows(&[0, 5, 0, 5, 0, 5], &[2, 2, 2], 1, &layout);
        assert!(error.is_err());
    }

    #[test]
    fn matte_matches_uint8_clamped_rounding() {
        // alpha 128: ra = 255 / 128 = 1.9921875 and inv_a = 255 * (1 - ra) =
        // -253.0078125, both exact, so 200 -> 145.4296875 and 129 -> 3.984375.
        let mut pixel = [200u8, 129, 0, 128];
        remove_white_matte(&mut pixel);
        assert_eq!(pixel, [145, 4, 0, 128]);
        assert_eq!(clamp_u8(2.5), 2);
        assert_eq!(clamp_u8(3.5), 4);
        assert_eq!(clamp_u8(f64::NAN), 0);
    }

    /// The previous decoder: `PackBits` straight into every fourth byte of
    /// the RGBA rows, channel by channel. The planar decoder must match it.
    fn reference_rows(
        blob: &[u8],
        counts: &[u32],
        rows: usize,
        layout: &PsdRowLayout,
    ) -> Option<Vec<u8>> {
        let width = layout.width;
        let mut out = vec![0u8; width * rows * 4];
        for pixel in out.as_chunks_mut::<4>().0 {
            pixel[3] = 255;
        }
        let mut position = 0usize;
        for (index, &count) in counts.iter().enumerate() {
            let channel = usize::from(layout.targets[index / rows]);
            let y = index % rows;
            let end = position + count as usize;
            let source = blob.get(position..end)?;
            position = end;
            let row = &mut out[y * width * 4..(y + 1) * width * 4];
            let written = if layout.compression == 1 {
                let at = |i: usize| source.get(i).copied().unwrap_or(0);
                let (mut x, mut i) = (0usize, 0usize);
                while i < source.len() {
                    let header = source[i];
                    if header > 128 {
                        i += 1;
                        let value = at(i);
                        let stop = (x + usize::from(header.wrapping_neg()) + 1).min(width);
                        while x < stop {
                            row[x * 4 + channel] = value;
                            x += 1;
                        }
                    } else if header < 128 {
                        for _ in 0..=header {
                            if x >= width {
                                break;
                            }
                            i += 1;
                            row[x * 4 + channel] = at(i);
                            x += 1;
                        }
                    }
                    i += 1;
                }
                x
            } else {
                for (x, &value) in source.iter().take(width).enumerate() {
                    row[x * 4 + channel] = value;
                }
                source.len()
            };
            if written != width {
                return None;
            }
        }
        if layout.grayscale {
            for pixel in out.as_chunks_mut::<4>().0 {
                pixel[1] = pixel[0];
                pixel[2] = pixel[0];
            }
        }
        if layout.global_alpha {
            remove_white_matte(&mut out);
        }
        Some(out)
    }

    #[test]
    fn planar_rows_match_the_strided_reference() {
        let mut state = 0x9e37_79b9_u32;
        let mut next = move |bound: u32| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state % bound
        };
        let byte = |value: u32| u8::try_from(value).unwrap();
        let target_sets: [&[u8]; 5] = [&[0, 1, 2], &[0, 1, 2, 3], &[0], &[0, 3], &[0, 1]];
        let mut matched = 0;
        for case in 0..3000 {
            let width = 1 + next(if case % 4 == 0 { 400 } else { 40 }) as usize;
            let rows = 1 + next(6) as usize;
            let targets = target_sets[next(5) as usize];
            let compression = u32::from(next(4) != 0);
            let layout = PsdRowLayout {
                width,
                targets,
                compression,
                global_alpha: next(2) == 0,
                grayscale: next(3) == 0,
            };
            let mut blob = Vec::new();
            let mut counts = Vec::new();
            for _ in 0..targets.len() * rows {
                let start = blob.len();
                if compression == 0 {
                    let length = if next(20) == 0 { width + 1 } else { width };
                    blob.extend((0..length).map(|_| byte(next(256))));
                } else {
                    // Mostly well-formed rows, sometimes short, overlong,
                    // with 128 headers or a literal cut off by the row end.
                    let mut x = 0;
                    while x < width || next(30) == 0 {
                        match next(10) {
                            0 => blob.push(128),
                            1..=4 => {
                                // Repeats are 2..=128 long; some exceed a block.
                                let run = 2 + if next(6) == 0 { next(127) } else { next(8) };
                                blob.push(byte(257 - run));
                                blob.push(byte(next(256)));
                                x += run as usize;
                            }
                            _ => {
                                let run = 1 + if next(6) == 0 { next(128) } else { next(17) };
                                blob.push(byte(run - 1));
                                let present = if next(25) == 0 { next(run) } else { run };
                                blob.extend((0..present).map(|_| byte(next(256))));
                                x += run as usize;
                            }
                        }
                        if next(60) == 0 {
                            break;
                        }
                    }
                }
                counts.push(u32::try_from(blob.len() - start).unwrap());
            }
            let expected = reference_rows(&blob, &counts, rows, &layout);
            let actual = decode_psd_composite_rows(&blob, &counts, rows, &layout).ok();
            assert_eq!(actual, expected, "case {case}");
            matched += usize::from(expected.is_some());
        }
        // Both outcomes must be exercised.
        assert!(matched > 500 && matched < 2900, "{matched} decoded");
    }
}
