//! Region and overview decoding for fax scans too large to decode whole.
//!
//! Every strip or tile of a CCITT page is an independent stream, so a rectangle
//! only needs the blocks it touches. The overview averages each block into its
//! output pixels as it goes: the full raster is never allocated, and one-pixel
//! lines stay visible as grey instead of being skipped.

use std::io::Cursor;

use tiff::decoder::Decoder;
use tiff::tags::Tag;

use super::codecs::CcittCoding;
use super::region::{TiffRegion, TiffRegionResult};
use crate::DecodeError;

/// A block is the smallest unit that can be read, even for one pixel.
const MAX_BLOCK_PIXELS: u64 = 8_000_000;

pub(crate) struct BilevelPlan {
    pub width: u32,
    pub height: u32,
    pub compression: u32,
    pub tiled: bool,
    /// The tile size, or the image width by `RowsPerStrip`.
    pub block_width: u32,
    pub block_height: u32,
    pub offsets: Vec<u64>,
    pub counts: Vec<u64>,
    coding: CcittCoding,
}

/// The plan for one-sample 1-bit fax pages stored upright in small enough
/// blocks, or `None`. Reads the directory only.
pub(crate) fn bilevel_plan(data: &[u8], page_index: u32) -> Option<BilevelPlan> {
    let mut decoder = Decoder::new(Cursor::new(data)).ok()?;
    if page_index > 0 {
        decoder.seek_to_image(page_index as usize).ok()?;
    }
    let (width, height) = decoder.dimensions().ok()?;
    let mut tag = |tag: Tag, default: u32| decoder.get_tag_u32(tag).unwrap_or(default);
    let compression = tag(Tag::Compression, 1);
    let photometric = tag(Tag::PhotometricInterpretation, u32::MAX);
    if !matches!(compression, 2..=4)
        || photometric > 1
        || tag(Tag::BitsPerSample, 1) != 1
        || tag(Tag::SamplesPerPixel, 1) != 1
        || tag(Tag::Orientation, 1) != 1
    {
        return None;
    }
    let fill_order = tag(Tag::FillOrder, 1);
    let t4_options = tag(Tag::Unknown(292), 0);
    let tile_width = tag(Tag::TileWidth, 0);
    let tile_length = tag(Tag::TileLength, 0);
    let rows_per_strip = tag(Tag::RowsPerStrip, height).min(height);
    let tiled = tile_width > 0 && tile_length > 0;
    let (block_width, block_height) = if tiled {
        (tile_width, tile_length)
    } else {
        (width, rows_per_strip)
    };
    if block_width == 0
        || block_height == 0
        || u64::from(block_width) * u64::from(block_height) > MAX_BLOCK_PIXELS
    {
        return None;
    }
    let (offsets_tag, counts_tag) = if tiled {
        (Tag::TileOffsets, Tag::TileByteCounts)
    } else {
        (Tag::StripOffsets, Tag::StripByteCounts)
    };
    let offsets = decoder.get_tag_u64_vec(offsets_tag).ok()?;
    let counts = decoder.get_tag_u64_vec(counts_tag).ok()?;
    let blocks = width.div_ceil(block_width) as usize * height.div_ceil(block_height) as usize;
    if offsets.len() != blocks || counts.len() != blocks {
        return None;
    }
    Some(BilevelPlan {
        width,
        height,
        compression,
        tiled,
        block_width,
        block_height,
        offsets,
        counts,
        coding: CcittCoding::new(compression, t4_options, photometric, fill_order),
    })
}

impl BilevelPlan {
    /// Decode one block into `pixels` (0 or 255, `block_width` per row).
    fn block(&self, data: &[u8], index: usize, pixels: &mut Vec<u8>) -> Result<(), DecodeError> {
        // A tile is padded to its full height; the last strip is not.
        let rows = if self.tiled {
            self.block_height
        } else {
            let first_row = u32::try_from(index)
                .map_or(u32::MAX, |strip| strip.saturating_mul(self.block_height));
            self.block_height.min(self.height.saturating_sub(first_row))
        };
        pixels.clear();
        // A byte count of zero marks a block that was never written.
        if self.counts[index] > 0 {
            let stream = usize::try_from(self.offsets[index])
                .ok()
                .zip(usize::try_from(self.counts[index]).ok())
                .and_then(|(start, count)| data.get(start..start.checked_add(count)?))
                .ok_or_else(|| DecodeError::new("CCITT: block byte range out of bounds"))?;
            self.coding
                .decode(stream, self.block_width, rows, pixels)
                .map_err(|e| DecodeError::new(format!("CCITT block {index} failed: {e:?}")))?;
        }
        pixels.resize(
            self.block_width as usize * rows as usize,
            self.coding.zero_sample(),
        );
        Ok(())
    }

    /// Call `visit(x, y, row)` for the part of every block row inside `region`.
    fn for_each_row(
        &self,
        data: &[u8],
        region: TiffRegion,
        mut visit: impl FnMut(u32, u32, &[u8]),
    ) -> Result<u32, DecodeError> {
        let across = self.width.div_ceil(self.block_width);
        let (right, bottom) = (region.x + region.width, region.y + region.height);
        let mut pixels = Vec::new();
        let mut blocks = 0;
        for block_row in region.y / self.block_height..=(bottom - 1) / self.block_height {
            for block_col in region.x / self.block_width..=(right - 1) / self.block_width {
                let index = block_row as usize * across as usize + block_col as usize;
                self.block(data, index, &mut pixels)?;
                blocks += 1;
                let (left, top) = (block_col * self.block_width, block_row * self.block_height);
                let x = left.max(region.x);
                let end = left.saturating_add(self.block_width).min(right);
                for y in top.max(region.y)..top.saturating_add(self.block_height).min(bottom) {
                    let start = (y - top) as usize * self.block_width as usize;
                    let row = &pixels[start + (x - left) as usize..start + (end - left) as usize];
                    visit(x, y, row);
                }
            }
        }
        Ok(blocks)
    }

    pub fn region(&self, data: &[u8], region: TiffRegion) -> Result<TiffRegionResult, DecodeError> {
        let region = region
            .clamped_to(self.width, self.height)
            .ok_or_else(|| DecodeError::new("Region decode: the region is outside the image"))?;
        let width = region.width as usize;
        let mut samples = vec![0.0f32; width * region.height as usize];
        let blocks_decoded = self.for_each_row(data, region, |x, y, row| {
            let start = (y - region.y) as usize * width + (x - region.x) as usize;
            for (out, &value) in samples[start..start + row.len()].iter_mut().zip(row) {
                *out = f32::from(value);
            }
        })?;
        Ok(TiffRegionResult {
            region,
            channels: 1,
            bits_per_sample: 8,
            sample_format: 1,
            data_f32: samples,
            blocks_decoded,
        })
    }

    /// The page shrunk by `reduction`, each pixel the average of the source
    /// pixels it covers, with the smallest and largest source value.
    pub fn overview(&self, data: &[u8], reduction: u32) -> Result<(Vec<u8>, u8, u8), DecodeError> {
        let width = self.width.div_ceil(reduction) as usize;
        let height = self.height.div_ceil(reduction) as usize;
        let mut sums = vec![0u32; width * height];
        let (mut min, mut max) = (u8::MAX, u8::MIN);
        let whole = TiffRegion {
            x: 0,
            y: 0,
            width: self.width,
            height: self.height,
        };
        self.for_each_row(data, whole, |x, y, mut row| {
            let line = (y / reduction) as usize * width;
            let mut cell = (x / reduction) as usize;
            let mut take = (reduction - x % reduction) as usize;
            while !row.is_empty() {
                let (head, tail) = row.split_at(take.min(row.len()));
                for &value in head {
                    sums[line + cell] += u32::from(value);
                    min = min.min(value);
                    max = max.max(value);
                }
                row = tail;
                cell += 1;
                take = reduction as usize;
            }
        })?;
        // How many source pixels each output column and row covers.
        let spans = |size: u32| {
            (0..size.div_ceil(reduction)).map(move |i| reduction.min(size - i * reduction))
        };
        let areas =
            spans(self.height).flat_map(|tall| spans(self.width).map(move |wide| wide * tall));
        let pixels = sums
            .iter()
            .zip(areas)
            // An average of values up to 255 fits a byte.
            .map(|(&sum, area)| u8::try_from((sum + area / 2) / area).unwrap_or(u8::MAX))
            .collect();
        Ok((pixels, min, max))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLES: [&str; 8] = [
        "ccitt_tiled_g4.tif",
        "ccitt_tiled_g3_1d_fill.tif",
        "ccitt_tiled_g3_2d_fill.tif",
        "ccitt_tiled_g3_1d_miniswhite.tif",
        "ccitt_tiled_g4_lsb.tif",
        "ccitt_tiled_g3_2d.tif",
        "ccitt_strips_g3_1d_fill.tif",
        "ccitt_strips_g3_2d_fill.tif",
    ];

    fn sample(name: &str) -> Vec<u8> {
        std::fs::read(format!("../../test-samples/{name}")).expect(name)
    }

    #[test]
    fn region_and_overview_match_the_whole_page() {
        for name in SAMPLES {
            let data = sample(name);
            let full = crate::formats::tiff::decode_tiff_impl(&data, true, 0).expect(name);
            let plan = bilevel_plan(&data, 0).expect(name);
            let (width, height) = (full.width as usize, full.height as usize);

            // A rectangle crossing block borders, and one reaching past the edge.
            for (x, y) in [(5, 7), (full.width - 50, full.height - 30)] {
                let rect = TiffRegion {
                    x,
                    y,
                    width: 301,
                    height: 203,
                };
                let part = plan.region(&data, rect).expect(name);
                for row in 0..part.region.height {
                    for col in 0..part.region.width {
                        let value = full.data[(y + row) as usize * width + (x + col) as usize];
                        let got = part.data_f32[(row * part.region.width + col) as usize];
                        assert!(
                            (got - f32::from(value)).abs() < f32::EPSILON,
                            "{name} at {col},{row}"
                        );
                    }
                }
            }

            for reduction in [2u32, 8] {
                let (pixels, min, max) = plan.overview(&data, reduction).expect(name);
                let step = reduction as usize;
                let columns = width.div_ceil(step);
                assert_eq!(pixels.len(), columns * height.div_ceil(step));
                for (i, &pixel) in pixels.iter().enumerate() {
                    let (left, top) = (i % columns * step, i / columns * step);
                    let covered: Vec<u32> = (top..height.min(top + step))
                        .flat_map(|y| (left..width.min(left + step)).map(move |x| (x, y)))
                        .map(|(x, y)| u32::from(full.data[y * width + x]))
                        .collect();
                    let count = u32::try_from(covered.len()).expect("small cell");
                    let mean = (covered.iter().sum::<u32>() + count / 2) / count;
                    assert_eq!(u32::from(pixel), mean, "{name} overview pixel {i}");
                }
                assert_eq!(Some(&min), full.data.iter().min());
                assert_eq!(Some(&max), full.data.iter().max());
            }
        }
    }

    #[test]
    fn ordinary_scans_keep_the_whole_page_decode() {
        for name in SAMPLES {
            assert_eq!(crate::tiff_preview_reduction(&sample(name)), 0, "{name}");
        }
    }
}
