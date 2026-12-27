//! JavaScript-facing adapter for `scientific-image-decoders`.
//!
//! Keep this module deliberately boring: it translates Rust errors to
//! `JsValue` and exposes the stable API expected by the extension. All byte
//! parsing and pixel decoding belongs in the dependency crate.

use scientific_image_decoders as core;
use wasm_bindgen::prelude::*;

/// Installed when the module starts: a first panic without the hook would leave
/// the thread panicking, and installing it afterwards aborts every later call.
#[wasm_bindgen(start)]
fn start() {
    #[cfg(feature = "console_error_panic_hook")]
    console_error_panic_hook::set_once();
}

fn js_error(error: core::DecodeError) -> JsValue {
    JsValue::from_str(error.message())
}

#[wasm_bindgen]
pub struct DecodedArray {
    inner: core::DecodedArray,
}

impl From<core::DecodedArray> for DecodedArray {
    fn from(inner: core::DecodedArray) -> Self {
        Self { inner }
    }
}

#[wasm_bindgen]
impl DecodedArray {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    #[wasm_bindgen(getter)]
    pub fn bits_per_sample(&self) -> u32 {
        self.inner.bits_per_sample()
    }
    #[wasm_bindgen(getter)]
    pub fn sample_format(&self) -> u32 {
        self.inner.sample_format()
    }
    #[wasm_bindgen(getter)]
    pub fn type_min(&self) -> f64 {
        self.inner.type_min()
    }
    #[wasm_bindgen(getter)]
    pub fn type_max(&self) -> f64 {
        self.inner.type_max()
    }
    #[wasm_bindgen(getter)]
    pub fn source_numeric_type(&self) -> String {
        self.inner.source_numeric_type()
    }
    #[wasm_bindgen(getter)]
    pub fn sample_kind(&self) -> u32 {
        self.inner.sample_kind()
    }
    /// Whether `take_exact_f64` holds samples float32 would round.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn has_exact(&self) -> bool {
        self.inner.has_exact()
    }
    /// The full-precision samples, laid out as the carrier; empty when the
    /// carrier is exact or once taken.
    pub fn take_exact_f64(&mut self) -> Vec<f64> {
        self.inner.take_exact_f64()
    }
    #[wasm_bindgen(getter)]
    pub fn format_label(&self) -> String {
        self.inner.format_label()
    }
    #[wasm_bindgen(getter)]
    pub fn metadata_json(&self) -> String {
        self.inner.metadata_json()
    }
    #[wasm_bindgen(getter)]
    pub fn data_min(&self) -> f64 {
        self.inner.data_min()
    }
    #[wasm_bindgen(getter)]
    pub fn data_max(&self) -> f64 {
        self.inner.data_max()
    }
    #[wasm_bindgen(getter)]
    pub fn non_finite_count(&self) -> f64 {
        self.inner.non_finite_count()
    }
    #[wasm_bindgen(getter)]
    pub fn valid_count(&self) -> f64 {
        self.inner.valid_count()
    }
    #[wasm_bindgen(getter)]
    pub fn data_len(&self) -> usize {
        self.inner.data_len()
    }
    #[wasm_bindgen(getter)]
    pub fn source_data_offset(&self) -> usize {
        self.inner.source_data_offset()
    }
    #[wasm_bindgen(getter)]
    pub fn can_reuse_source(&self) -> bool {
        self.inner.can_reuse_source()
    }
    pub fn discard_data(&mut self) {
        self.inner.discard_data();
    }

    /// Consume the decoded carrier while copying it directly into a
    /// JavaScript-owned buffer. Unlike returning `Vec<T>`, wasm-bindgen does
    /// not allocate a second JS typed array here; callers can reuse the source
    /// ArrayBuffer that was already transferred into the decode worker.
    pub fn copy_data_as_f32_into(&mut self, target: &js_sys::Float32Array) -> Result<(), JsValue> {
        let data = self.inner.take_data_as_f32().map_err(js_error)?;
        if target.length() < data.len() as u32 {
            return Err(JsValue::from_str(
                "Float32 target is smaller than decoded data",
            ));
        }
        target.subarray(0, data.len() as u32).copy_from(&data);
        Ok(())
    }

    pub fn copy_data_as_u8_into(&mut self, target: &js_sys::Uint8Array) -> Result<(), JsValue> {
        self.inner
            .with_data_as_u8(|data| {
                if target.length() < data.len() as u32 {
                    return Err(JsValue::from_str(
                        "Uint8 target is smaller than decoded data",
                    ));
                }
                target.subarray(0, data.len() as u32).copy_from(data);
                Ok(())
            })
            .map_err(js_error)?
    }

    pub fn copy_data_as_u16_into(&mut self, target: &js_sys::Uint16Array) -> Result<(), JsValue> {
        self.inner
            .with_data_as_u16(|data| {
                if target.length() < data.len() as u32 {
                    return Err(JsValue::from_str(
                        "Uint16 target is smaller than decoded data",
                    ));
                }
                target.subarray(0, data.len() as u32).copy_from(data);
                Ok(())
            })
            .map_err(js_error)?
    }

    pub fn take_data_as_f32(&mut self) -> Result<Vec<f32>, JsValue> {
        self.inner.take_data_as_f32().map_err(js_error)
    }

    pub fn take_data_as_u8(&mut self) -> Result<js_sys::Uint8Array, JsValue> {
        self.inner
            .with_data_as_u8(|data| js_sys::Uint8Array::from(data))
            .map_err(js_error)
    }

    pub fn take_data_as_u16(&mut self) -> Result<js_sys::Uint16Array, JsValue> {
        self.inner
            .with_data_as_u16(|data| js_sys::Uint16Array::from(data))
            .map_err(js_error)
    }

    /// Hands f32 samples over as the u8 or u16 the file stores when every
    /// value allows it; changes `sample_kind`, so call it before reading that.
    pub fn narrow_integers(&mut self) -> bool {
        self.inner.narrow_integers()
    }
}

#[wasm_bindgen]
pub struct JpegResult {
    inner: core::JpegResult,
}

#[wasm_bindgen]
impl JpegResult {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    pub fn take_data_as_u8(&mut self) -> Vec<u8> {
        self.inner.take_data_as_u8()
    }
}

#[wasm_bindgen]
pub struct HdrResult {
    inner: core::HdrResult,
}

#[wasm_bindgen]
impl HdrResult {
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    #[wasm_bindgen(getter)]
    pub fn all_tags_json(&self) -> String {
        self.inner.all_tags_json()
    }
    pub fn take_data_as_f32(&mut self) -> Vec<f32> {
        self.inner.take_data_as_f32()
    }
    pub fn take_metadata_as_f64(&mut self) -> Vec<f64> {
        self.inner.take_metadata_as_f64()
    }
}

#[wasm_bindgen]
pub struct PngResult {
    inner: core::PngResult,
}

#[wasm_bindgen]
impl PngResult {
    /// Rows the file holds; the others are 0.
    #[wasm_bindgen(getter)]
    pub fn rows_present(&self) -> u32 {
        self.inner.rows_present()
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    #[wasm_bindgen(getter)]
    pub fn bit_depth(&self) -> u32 {
        self.inner.bit_depth()
    }
    #[wasm_bindgen(getter)]
    pub fn color_type(&self) -> u32 {
        self.inner.color_type()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_read_info_ms(&self) -> f64 {
        self.inner.timing_read_info_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_decode_ms(&self) -> f64 {
        self.inner.timing_decode_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_convert_ms(&self) -> f64 {
        self.inner.timing_convert_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_total_ms(&self) -> f64 {
        self.inner.timing_total_ms()
    }
    pub fn take_data_as_u16(&mut self) -> Vec<u16> {
        self.inner.take_data_as_u16()
    }
}

#[wasm_bindgen]
pub struct ExrResult {
    inner: core::ExrResult,
    /// The last band `pack_pixels` interleaved, read by the caller through
    /// `memory`.
    scratch: Vec<f32>,
}

#[wasm_bindgen]
impl ExrResult {
    /// The exact samples of an integer image with values an f32 rounds;
    /// empty otherwise.
    pub fn take_exact_u32(&mut self) -> Vec<u32> {
        self.inner.take_exact_u32()
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    #[wasm_bindgen(getter)]
    pub fn channel_names_csv(&self) -> String {
        self.inner.channel_names_csv()
    }
    #[wasm_bindgen(getter)]
    pub fn displayed_channels_csv(&self) -> String {
        self.inner.displayed_channels_csv()
    }
    #[wasm_bindgen(getter)]
    pub fn format(&self) -> u32 {
        self.inner.format()
    }
    #[wasm_bindgen(getter)]
    pub fn data_type(&self) -> u32 {
        self.inner.data_type()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_read_ms(&self) -> f64 {
        self.inner.timing_read_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_pack_ms(&self) -> f64 {
        self.inner.timing_pack_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_total_ms(&self) -> f64 {
        self.inner.timing_total_ms()
    }

    #[wasm_bindgen(getter)]
    pub fn data_min(&self) -> f64 {
        self.inner.data_min()
    }

    #[wasm_bindgen(getter)]
    pub fn data_max(&self) -> f64 {
        self.inner.data_max()
    }
    #[wasm_bindgen(getter)]
    pub fn all_tags_json(&self) -> String {
        self.inner.all_tags_json()
    }
    /// The "Channels" selector in the plane-navigation `selectors` /
    /// `selectedIndices` shape, plus the shown group's `channelGroup` label.
    #[wasm_bindgen(getter)]
    pub fn metadata_json(&self) -> String {
        self.inner.metadata_json()
    }
    pub fn take_data_as_f32(&mut self) -> Vec<f32> {
        self.inner.take_data_as_f32()
    }

    /// Whether `pack_pixels` serves this result (`decode_exr_planar_fast` of a
    /// multi-channel image); otherwise `take_data_as_f32` holds the samples.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn planar(&self) -> bool {
        self.inner.is_planar()
    }

    /// The module's memory, which `pack_pixels` points into.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn memory(&self) -> JsValue {
        wasm_bindgen::memory()
    }

    /// Interleave `count` pixels from `first_pixel` of a planar result
    /// (`decode_exr_planar_fast`) and return where they start in `memory`.
    /// The caller must copy them out before any other call into the module.
    pub fn pack_pixels(&mut self, first_pixel: usize, count: usize) -> Result<*const f32, JsValue> {
        let samples = count
            .checked_mul(self.inner.channels() as usize)
            .ok_or_else(|| JsValue::from_str("EXR band is too large"))?;
        self.scratch.resize(samples, 0.0);
        if !self.inner.pack_pixels_into(first_pixel, &mut self.scratch) {
            return Err(JsValue::from_str("EXR band is outside the image"));
        }
        Ok(self.scratch.as_ptr())
    }
}

#[wasm_bindgen]
pub struct TiffResult {
    inner: core::TiffResult,
}

#[wasm_bindgen]
impl TiffResult {
    /// See `core::TiffResult::take_palette_index`.
    pub fn take_palette_index(&mut self) -> Vec<u8> {
        self.inner.take_palette_index()
    }
    /// See `core::TiffResult::mislabeled_jpeg`.
    #[wasm_bindgen(getter)]
    pub fn mislabeled_jpeg(&self) -> bool {
        self.inner.mislabeled_jpeg()
    }
    /// See `core::TiffResult::incomplete_json`.
    #[wasm_bindgen(getter)]
    pub fn incomplete_json(&self) -> String {
        self.inner.incomplete_json()
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    #[wasm_bindgen(getter)]
    pub fn bits_per_sample(&self) -> u32 {
        self.inner.bits_per_sample()
    }
    #[wasm_bindgen(getter)]
    pub fn sample_format(&self) -> u32 {
        self.inner.sample_format()
    }
    #[wasm_bindgen(getter)]
    pub fn sample_kind(&self) -> u32 {
        self.inner.sample_kind()
    }
    #[wasm_bindgen(getter)]
    pub fn data_len(&self) -> usize {
        self.inner.data_len()
    }
    #[wasm_bindgen(getter)]
    pub fn min_value(&self) -> f64 {
        self.inner.min_value()
    }
    #[wasm_bindgen(getter)]
    pub fn max_value(&self) -> f64 {
        self.inner.max_value()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_metadata_ms(&self) -> f64 {
        self.inner.timing_metadata_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_decode_ms(&self) -> f64 {
        self.inner.timing_decode_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_convert_ms(&self) -> f64 {
        self.inner.timing_convert_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_stats_ms(&self) -> f64 {
        self.inner.timing_stats_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn timing_pack_ms(&self) -> f64 {
        self.inner.timing_pack_ms()
    }
    #[wasm_bindgen(getter)]
    pub fn compression(&self) -> u32 {
        self.inner.compression()
    }
    #[wasm_bindgen(getter)]
    pub fn predictor(&self) -> u32 {
        self.inner.predictor()
    }
    #[wasm_bindgen(getter)]
    pub fn photometric_interpretation(&self) -> u32 {
        self.inner.photometric_interpretation()
    }
    #[wasm_bindgen(getter)]
    pub fn planar_configuration(&self) -> u32 {
        self.inner.planar_configuration()
    }
    #[wasm_bindgen(getter)]
    pub fn rows_per_strip(&self) -> u32 {
        self.inner.rows_per_strip()
    }
    #[wasm_bindgen(getter)]
    pub fn strip_count(&self) -> u32 {
        self.inner.strip_count()
    }
    #[wasm_bindgen(getter)]
    pub fn strip_byte_count_total(&self) -> f64 {
        self.inner.strip_byte_count_total()
    }
    #[wasm_bindgen(getter)]
    pub fn strip_byte_count_max(&self) -> f64 {
        self.inner.strip_byte_count_max()
    }
    #[wasm_bindgen(getter)]
    pub fn tile_width(&self) -> u32 {
        self.inner.tile_width()
    }
    #[wasm_bindgen(getter)]
    pub fn tile_length(&self) -> u32 {
        self.inner.tile_length()
    }
    #[wasm_bindgen(getter)]
    pub fn tile_count(&self) -> u32 {
        self.inner.tile_count()
    }
    #[wasm_bindgen(getter)]
    pub fn direct_decode(&self) -> bool {
        self.inner.direct_decode()
    }
    #[wasm_bindgen(getter)]
    pub fn ome_xml(&self) -> String {
        self.inner.ome_xml()
    }
    /// GeoTIFF georeferencing as JSON — the unpacked key directory's CRS plus
    /// the raster-to-model transform. Empty for a TIFF that carries none.
    #[wasm_bindgen(getter)]
    pub fn geo_json(&self) -> String {
        self.inner.geo_json()
    }
    /// What the file's other images are — pages, pyramid overviews, or masks —
    /// as JSON. Empty for a file with no readable directory. See
    /// `formats::tiff::pages`.
    #[wasm_bindgen(getter)]
    pub fn page_directory_json(&self) -> String {
        self.inner.page_directory_json()
    }
    #[wasm_bindgen(getter)]
    pub fn all_tags_json(&self) -> String {
        self.inner.all_tags_json()
    }
    pub fn get_data_bytes(&self) -> Vec<u8> {
        self.inner.get_data_bytes()
    }
    pub fn get_data_as_f32(&self) -> Vec<f32> {
        self.inner.get_data_as_f32()
    }
    pub fn take_data_as_f32(&mut self) -> Vec<f32> {
        self.inner.take_data_as_f32()
    }
    pub fn take_data_as_u8(&mut self) -> Vec<u8> {
        self.inner.take_data_as_u8()
    }
    /// Whether `take_exact_bytes` holds the stored int32/uint32/float64
    /// samples the f32 carrier rounds. Read after `take_data_as_f32`.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn has_exact(&self) -> bool {
        self.inner.has_exact()
    }
    /// The stored samples as little-endian bytes; empty when not kept.
    pub fn take_exact_bytes(&mut self) -> Vec<u8> {
        self.inner.take_exact_bytes()
    }

    /// Channel planes of a u8/u16 result as bytes (empty when not applicable).
    /// Read before taking the data.
    #[must_use]
    pub fn planes_u8(&self) -> Vec<u8> {
        self.inner.planes_as_bytes()
    }

    /// Channel planes of an f32 result (empty when not applicable). Read
    /// before taking the data.
    #[must_use]
    pub fn planes_f32(&self) -> Vec<f32> {
        self.inner.planes_as_f32()
    }
}

#[wasm_bindgen]
pub struct DemosaicResult {
    inner: core::DemosaicResult,
}

#[wasm_bindgen]
impl DemosaicResult {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width()
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height()
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels()
    }
    #[wasm_bindgen(getter)]
    pub fn gain_r(&self) -> f32 {
        self.inner.gain_r()
    }
    #[wasm_bindgen(getter)]
    pub fn gain_g(&self) -> f32 {
        self.inner.gain_g()
    }
    #[wasm_bindgen(getter)]
    pub fn gain_b(&self) -> f32 {
        self.inner.gain_b()
    }
    pub fn take_data(&mut self) -> Vec<f32> {
        self.inner.take_data()
    }
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn demosaic(
    data: &[f32],
    width: u32,
    height: u32,
    pattern: &str,
    algorithm: &str,
    offset_x: u32,
    offset_y: u32,
    black: f32,
    white: f32,
    auto_wb: bool,
    gain_r: f32,
    gain_g: f32,
    gain_b: f32,
) -> Result<DemosaicResult, JsValue> {
    core::demosaic(
        data, width, height, pattern, algorithm, offset_x, offset_y, black, white, auto_wb, gain_r,
        gain_g, gain_b,
    )
    .map(|inner| DemosaicResult { inner })
    .map_err(js_error)
}

/// RGBA of some rows of a camera's mosaic; see `develop_rows`.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn develop_mosaic_rows(
    mosaic: &[u16],
    width: usize,
    skip: usize,
    rows: usize,
    pattern: &str,
    algorithm: &str,
    offset_x: u32,
    offset_y: u32,
    black: f32,
    white: f32,
    gain_r: f32,
    gain_g: f32,
    gain_b: f32,
    matrix: &[f32],
    table: &[u8],
) -> Result<Vec<u8>, JsValue> {
    let how = core::Development {
        algorithm,
        pattern,
        offset: (offset_x, offset_y),
        black,
        white,
        gains: [gain_r, gain_g, gain_b],
        matrix,
        table,
    };
    core::develop_rows(mosaic, width, skip, rows, &how).map_err(js_error)
}

#[wasm_bindgen]
pub fn jpeg_damage_note(data: &[u8]) -> String {
    core::jpeg_damage_note(data)
}

/// The stored samples of a grey (1 channel) or colour (3) JPEG.
#[wasm_bindgen]
pub fn decode_jpeg_samples(data: &[u8], channels: u32) -> Result<JpegResult, JsValue> {
    core::decode_jpeg_with_channels(data, channels)
        .map(|inner| JpegResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_jpeg_fast(data: &[u8]) -> Result<JpegResult, JsValue> {
    core::decode_jpeg_fast(data)
        .map(|inner| JpegResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_tiff(data: &[u8]) -> Result<TiffResult, JsValue> {
    core::decode_tiff(data)
        .map(|inner| TiffResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn tiff_page_count(data: &[u8]) -> Result<u32, JsValue> {
    core::tiff_page_count(data).map_err(js_error)
}

/// One rectangle of one page, decoded on its own.
///
/// The cost follows the rectangle rather than the image, which is what lets a
/// viewport of a gigapixel scene be shown at full resolution. Returns an error
/// for layouts that are only decoded whole; the caller falls back to
/// `decode_tiff_page`.
#[wasm_bindgen]
pub struct TiffRegionJs {
    inner: core::TiffRegionResult,
}

#[wasm_bindgen]
impl TiffRegionJs {
    #[wasm_bindgen(getter)]
    pub fn x(&self) -> u32 {
        self.inner.region.x
    }
    #[wasm_bindgen(getter)]
    pub fn y(&self) -> u32 {
        self.inner.region.y
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.region.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.region.height
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels
    }
    #[wasm_bindgen(getter)]
    pub fn bits_per_sample(&self) -> u32 {
        self.inner.bits_per_sample
    }
    #[wasm_bindgen(getter)]
    pub fn sample_format(&self) -> u32 {
        self.inner.sample_format
    }
    /// Strips or tiles actually read. The number a caller watches to confirm
    /// the cost is following the window and not the file.
    #[wasm_bindgen(getter)]
    pub fn blocks_decoded(&self) -> u32 {
        self.inner.blocks_decoded
    }
    /// Moves the samples out; a second call returns an empty array, as with the
    /// other decode results.
    pub fn take_data_as_f32(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.inner.data_f32)
    }
    #[wasm_bindgen(getter)]
    pub fn has_exact(&self) -> bool {
        !self.inner.exact.is_empty()
    }
    /// The stored samples, as `TiffResult::take_exact_bytes`.
    pub fn take_exact_bytes(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.exact)
    }
    /// See `core::TiffResult::take_palette_index`.
    pub fn take_palette_index(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.palette_index)
    }
}

#[wasm_bindgen]
pub fn decode_tiff_region(
    data: &[u8],
    page_index: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
) -> Result<TiffRegionJs, JsValue> {
    core::decode_tiff_region(data, page_index, x, y, width, height)
        .map(|inner| TiffRegionJs { inner })
        .map_err(js_error)
}

/// A TIFF source retained inside WebAssembly for repeated viewport reads.
///
/// Taking ownership of the binding's Vec avoids a second full-source copy.
/// The retained source also reuses the current page's parsed block index.
#[wasm_bindgen]
pub struct TiffRegionDecoder {
    source: core::TiffRegionSource,
}

#[wasm_bindgen]
impl TiffRegionDecoder {
    #[wasm_bindgen(constructor)]
    pub fn new(data: Vec<u8>) -> Self {
        Self {
            source: core::TiffRegionSource::new(data),
        }
    }

    pub fn decode(
        &mut self,
        page_index: u32,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<TiffRegionJs, JsValue> {
        self.source
            .decode(
                page_index,
                core::TiffRegion {
                    x,
                    y,
                    width,
                    height,
                },
            )
            .map(|inner| TiffRegionJs { inner })
            .map_err(js_error)
    }

    /// Return a byte tile without widening line art to floats for display.
    pub fn decode_fax_display(
        &mut self,
        page_index: u32,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        reduction: u32,
    ) -> Result<Vec<u8>, JsValue> {
        self.source
            .decode_fax_display(
                page_index,
                core::TiffRegion {
                    x,
                    y,
                    width,
                    height,
                },
                reduction,
            )
            .map_err(js_error)
    }
}

/// Whether a page can be served a region at a time, without decoding anything.
#[wasm_bindgen]
pub fn tiff_region_decode_available(data: &[u8], page_index: u32) -> bool {
    core::tiff_region_decode_available(data, page_index)
}

/// Classify every image in a TIFF's IFD chain without decoding pixels. Used
/// when a page directory is wanted for a file that was not decoded through
/// this module (or before deciding which page to decode).
#[wasm_bindgen]
pub fn tiff_page_directory(data: &[u8]) -> String {
    core::tiff_page_directory_json(data)
}

#[wasm_bindgen]
pub fn decode_tiff_page(data: &[u8], page_index: u32) -> Result<TiffResult, JsValue> {
    core::decode_tiff_page(data, page_index)
        .map(|inner| TiffResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn extract_exif_tags(data: &[u8]) -> String {
    core::extract_exif_tags(data)
}

#[wasm_bindgen]
pub fn tiff_preview_reduction(data: &[u8]) -> u32 {
    core::tiff_preview_reduction(data)
}

#[wasm_bindgen]
pub fn decode_tiff_preview(data: &[u8]) -> Result<TiffResult, JsValue> {
    core::decode_tiff_preview(data)
        .map(|inner| TiffResult { inner })
        .map_err(js_error)
}

/// `decode_tiff_preview` without pixels or range, for the strip pool.
///
/// # Errors
///
/// A TIFF with no bounded preview route.
#[wasm_bindgen]
pub fn tiff_preview_header(data: &[u8]) -> Result<TiffResult, JsValue> {
    core::tiff_preview_header(data)
        .map(|inner| TiffResult { inner })
        .map_err(js_error)
}

/// One strip range's preview rows and the finite range of its samples.
#[wasm_bindgen]
pub struct TiffPreviewRangeResult {
    inner: core::TiffPreviewRange,
}

#[wasm_bindgen]
impl TiffPreviewRangeResult {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn min(&self) -> f32 {
        self.inner.min
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn max(&self) -> f32 {
        self.inner.max
    }
    /// One-shot: the preview samples are moved out.
    pub fn take_data(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.inner.data)
    }
}

/// Owned scratch for one file-backed TIFF band. The host writes directly
/// into the current memory buffer at the offset returned by input_ptr.
#[wasm_bindgen]
pub struct TiffPreviewInput {
    plan: core::TiffFloatStripPlan,
    bytes: Vec<u8>,
}

#[wasm_bindgen]
impl TiffPreviewInput {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn memory(&self) -> JsValue {
        wasm_bindgen::memory()
    }

    /// The caller must discard its view before any other WASM call.
    pub fn input_ptr(&mut self, length: usize) -> Result<*mut u8, JsValue> {
        if length == 0 || length > 32 * 1024 * 1024 {
            return Err(JsValue::from_str("Invalid preview band length"));
        }
        self.bytes.resize(length, 0);
        Ok(self.bytes.as_mut_ptr())
    }

    pub fn sample(
        &mut self,
        counts: &[u32],
        first: u32,
        rows: u32,
        step: u32,
    ) -> Result<TiffPreviewRangeResult, JsValue> {
        if rows == 0 || (self.plan.compression != 1 && rows != self.plan.rows_per_strip) {
            return Err(JsValue::from_str("Invalid preview band height"));
        }
        // Validated contiguous raw strips can be sampled in smaller bands.
        self.plan.rows_per_strip = rows;
        core::decode_tiff_preview_range(&self.bytes, counts, first, &self.plan, step)
            .map(|inner| TiffPreviewRangeResult { inner })
            .map_err(js_error)
    }
}

/// The bounded preview rows of one strip range, decoded unit by unit.
///
/// # Errors
///
/// A malformed or truncated range, as a JavaScript string.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn decode_tiff_preview_range(
    blob: &[u8],
    counts: &[u32],
    first_strip: u32,
    width: u32,
    height: u32,
    channels: u32,
    bits_per_sample: u32,
    compression: u32,
    rows_per_strip: u32,
    predictor: u32,
    sample_format: u32,
    little_endian: bool,
    planar_configuration: u32,
    orientation: u32,
    tile_width: u32,
    tile_length: u32,
    blocks_across: u32,
    lerc_additional_compression: u32,
    photometric_interpretation: u32,
    reduction: u32,
) -> Result<TiffPreviewRangeResult, JsValue> {
    let plan = core::TiffFloatStripPlan {
        width,
        height,
        channels,
        bits_per_sample,
        compression,
        predictor,
        sample_format,
        planar_configuration,
        orientation,
        photometric_interpretation,
        little_endian,
        rows_per_strip,
        tile_width,
        tile_length,
        blocks_across,
        lerc_additional_compression,
        offsets: Vec::new(),
        counts: Vec::new(),
        // Workers receive JPEG blocks already completed with their tables.
        jpeg_tables: Vec::new(),
    };
    core::decode_tiff_preview_range(blob, counts, first_strip, &plan, reduction)
        .map(|inner| TiffPreviewRangeResult { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn decode_tiff_fast(data: &[u8]) -> Result<TiffResult, JsValue> {
    core::decode_tiff_fast(data)
        .map(|inner| TiffResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_tiff_page_fast(data: &[u8], page_index: u32) -> Result<TiffResult, JsValue> {
    core::decode_tiff_page_fast(data, page_index)
        .map(|inner| TiffResult { inner })
        .map_err(js_error)
}

/// `decode_exr_fast` that leaves a multi-channel image planar, for the
/// caller to interleave in bands with `pack_pixels`.
#[wasm_bindgen]
pub fn decode_exr_planar_fast(data: &[u8]) -> Result<ExrResult, JsValue> {
    core::decode_exr_planar_fast(data)
        .map(|inner| ExrResult {
            inner,
            scratch: Vec::new(),
        })
        .map_err(js_error)
}

/// `decode_exr_planar_fast` (or, without `planar`, `decode_exr_fast`) showing
/// channel group `group` of the result's "Channels" selector, or the group
/// labelled `label` when the file has one ("" for none).
#[wasm_bindgen]
pub fn decode_exr_channels(
    data: &[u8],
    group: u32,
    label: &str,
    planar: bool,
) -> Result<ExrResult, JsValue> {
    core::decode_exr_channels_fast(data, group, label, planar)
        .map(|inner| ExrResult {
            inner,
            scratch: Vec::new(),
        })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_exr_fast(data: &[u8]) -> Result<ExrResult, JsValue> {
    core::decode_exr_fast(data)
        .map(|inner| ExrResult {
            inner,
            scratch: Vec::new(),
        })
        .map_err(js_error)
}

/// Metadata plus the independently compressed scanline blocks for the common
/// single-channel Float32 ZIP16 EXR layout. `None` means the caller must use
/// the full compatibility decoder.
#[wasm_bindgen]
pub struct ExrZipPlanJs {
    inner: core::ExrZipPlan,
}

#[wasm_bindgen]
impl ExrZipPlanJs {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    #[wasm_bindgen(getter)]
    pub fn data_y(&self) -> i32 {
        self.inner.data_y
    }
    #[wasm_bindgen(getter)]
    pub fn channel_name(&self) -> String {
        self.inner.channel_name.clone()
    }
    /// Every channel, in the file's (block) order.
    #[wasm_bindgen(getter)]
    pub fn channel_names(&self) -> Vec<String> {
        self.inner.channel_names.clone()
    }
    /// Each channel's pixel type: 0 u32, 1 half, 2 float.
    #[wasm_bindgen(getter)]
    pub fn channel_kinds(&self) -> Vec<u32> {
        self.inner.channel_kinds.clone()
    }
    /// The displayed channels as indices into `channel_names` (-1: shown as 1.0).
    #[wasm_bindgen(getter)]
    pub fn selection(&self) -> Vec<i32> {
        self.inner.selection.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn displayed_names(&self) -> Vec<String> {
        self.inner.displayed_names.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn counts(&self) -> Vec<u32> {
        self.inner.counts.clone()
    }
    /// Each block's start in the planned file.
    #[wasm_bindgen(getter)]
    pub fn offsets(&self) -> Vec<u32> {
        self.inner.offsets.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn y_coordinates(&self) -> Vec<i32> {
        self.inner.y_coordinates.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn all_tags_json(&self) -> String {
        self.inner.all_tags_json.clone()
    }
    /// As `ExrResult.metadata_json`.
    #[wasm_bindgen(getter)]
    pub fn metadata_json(&self) -> String {
        self.inner.metadata_json.clone()
    }
    /// The OpenEXR compression id of the blocks. ZIP16 (3) scanline blocks,
    /// which come without a header, go to `decode_exr_zip_f32_blocks_*`, all
    /// others to `decode_exr_blocks_selected` with `take_header`.
    #[wasm_bindgen(getter)]
    pub fn compression(&self) -> u32 {
        self.inner.compression
    }
    #[wasm_bindgen(getter)]
    pub fn lines_per_block(&self) -> u32 {
        self.inner.lines_per_block
    }
    /// Blocks side by side: 1, or the tiles in a row of tiles.
    #[wasm_bindgen(getter)]
    pub fn blocks_across(&self) -> u32 {
        self.inner.blocks_across
    }
    /// The shown part's header bytes, empty for ZIP16 scanlines.
    pub fn take_header(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.header)
    }
}

#[wasm_bindgen]
pub fn exr_zip_f32_plan(data: &js_sys::Uint8Array) -> Result<Option<ExrZipPlanJs>, JsValue> {
    core::exr_zip_plan_from(&JsImageBytes(data), 0, "")
        .map(|plan| plan.map(|inner| ExrZipPlanJs { inner }))
        .map_err(js_error)
}

/// `exr_zip_f32_plan` for channel group `group` (as `decode_exr_channels`
/// numbers them).
#[wasm_bindgen]
pub fn exr_zip_f32_plan_channels(
    data: &js_sys::Uint8Array,
    group: u32,
    label: &str,
) -> Result<Option<ExrZipPlanJs>, JsValue> {
    core::exr_zip_plan_from(&JsImageBytes(data), group, label)
        .map(|plan| plan.map(|inner| ExrZipPlanJs { inner }))
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_exr_zip_f32_blocks(
    blob: &[u8],
    counts: &[u32],
    rows: &[u32],
    width: u32,
) -> Result<Vec<u8>, JsValue> {
    core::decode_exr_zip_f32_blocks(blob, counts, rows, width)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// f32 samples and their finite min/max: displayed EXR ZIP16 channels, or a
/// converted TIFF strip range.
#[wasm_bindgen]
pub struct F32RangeResult {
    data: Vec<f32>,
    min: f64,
    max: f64,
    // Stored int32/uint32/float64 samples when f32 rounds one (TIFF ranges).
    exact: Vec<u8>,
}

#[wasm_bindgen]
impl F32RangeResult {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn min(&self) -> f64 {
        self.min
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn max(&self) -> f64 {
        self.max
    }
    /// The samples; moved out, so a second call returns an empty array.
    pub fn take_data(&mut self) -> Vec<f32> {
        std::mem::take(&mut self.data)
    }
    /// Whether `take_exact_bytes` holds the range's stored samples.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn has_exact(&self) -> bool {
        !self.exact.is_empty()
    }
    /// The stored little-endian int32, uint32 or float64 samples, in the
    /// layout of `take_data`, when f32 rounds one of them; empty otherwise.
    pub fn take_exact_bytes(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.exact)
    }
    /// Moves the samples into the start of a JavaScript-owned array instead
    /// of allocating a new one, so a worker can assemble its range in place.
    ///
    /// # Errors
    ///
    /// The target is shorter than the samples.
    pub fn copy_data_into(&mut self, target: &js_sys::Float32Array) -> Result<u32, JsValue> {
        let data = std::mem::take(&mut self.data);
        let length = u32::try_from(data.len()).map_err(|_| JsValue::from_str("range too large"))?;
        if target.length() < length {
            return Err(JsValue::from_str(
                "Float32 target is smaller than the range",
            ));
        }
        target.subarray(0, length).copy_from(&data);
        Ok(length)
    }
}

/// # Errors
///
/// Malformed or truncated blocks, or a selection outside the channels.
#[wasm_bindgen]
pub fn decode_exr_zip_f32_blocks_selected(
    blob: &[u8],
    counts: &[u32],
    rows: &[u32],
    width: u32,
    kinds: &[u32],
    selection: &[i32],
) -> Result<F32RangeResult, JsValue> {
    core::decode_exr_zip_f32_blocks_selected(blob, counts, rows, width, kinds, selection)
        .map(|(data, min, max)| F32RangeResult {
            data,
            min,
            max,
            exact: Vec::new(),
        })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Consecutive scanline blocks of a PIZ, RLE, ZIP1, PXR24 or B44 EXR,
/// decompressed by the `exr` crate's block decoder and shown as
/// `decode_exr_zip_f32_blocks_selected` shows ZIP16 blocks.
///
/// # Errors
///
/// Malformed blocks, blocks out of order, or a selection outside the channels.
#[wasm_bindgen]
pub fn decode_exr_blocks_selected(
    header: &[u8],
    blob: &[u8],
    counts: &[u32],
    y_coordinates: &[i32],
    width: u32,
    kinds: &[u32],
    selection: &[i32],
) -> Result<F32RangeResult, JsValue> {
    core::decode_exr_blocks_selected(header, blob, counts, y_coordinates, width, kinds, selection)
        .map(|(data, min, max)| F32RangeResult {
            data,
            min,
            max,
            exact: Vec::new(),
        })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// # Errors
///
/// Malformed or truncated blocks, as a JavaScript string.
#[wasm_bindgen]
pub fn decode_exr_zip_f32_blocks_stats(
    blob: &[u8],
    counts: &[u32],
    rows: &[u32],
    width: u32,
) -> Result<RawRangeResult, JsValue> {
    core::decode_exr_zip_f32_blocks_with_range(blob, counts, rows, width)
        .map(|core::RawStripRange { data, range }| RawRangeResult {
            data,
            planes: Vec::new(),
            range,
        })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// [`decode_png16_fast`] that also takes 8-bit samples, for a PNG whose
/// stored values a browser decode would colour-manage.
#[wasm_bindgen]
pub fn decode_png_samples_fast(data: &[u8]) -> Result<PngResult, JsValue> {
    core::decode_png_samples_fast(data)
        .map(|inner| PngResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_png16_fast(data: &[u8]) -> Result<PngResult, JsValue> {
    core::decode_png16_fast(data)
        .map(|inner| PngResult { inner })
        .map_err(js_error)
}

/// [`decode_png16_fast`] written straight into JavaScript memory: after the
/// header, `allocate(width, height, channels, colorType)` returns a
/// `Uint16Array` of `width * height * channels` samples, which is filled a
/// band of rows at a time. The image is never held in this heap as a whole,
/// nor copied out of it afterwards. Returns how many rows the file holds; the
/// rest of the array is left alone. `undefined`, without calling `allocate`, is a PNG this cannot stream; decode that with
/// [`decode_png16_fast`].
///
/// # Errors
///
/// As [`decode_png16_fast`], or when `allocate` throws or returns no
/// large enough `Uint16Array`.
#[wasm_bindgen]
pub fn decode_png16_into(
    data: &[u8],
    allocate: &js_sys::Function,
) -> Result<Option<usize>, JsValue> {
    let target = PngTarget::<js_sys::Uint16Array>::default();
    core::decode_png16_bands(
        data,
        1 << 20,
        |shape| target.allocate(shape, allocate, js_sys::Uint16Array::length),
        |first, samples| {
            let (array, start, end) = target.range(first, samples.len())?;
            array.subarray(start, end).copy_from(samples);
            Ok(())
        },
    )
    .map_err(js_error)
}

/// As [`decode_png16_into`], for an 8-bit PNG and a `Uint8Array`.
///
/// # Errors
///
/// As [`decode_png16_into`].
#[wasm_bindgen]
pub fn decode_png8_into(
    data: &[u8],
    allocate: &js_sys::Function,
) -> Result<Option<usize>, JsValue> {
    let target = PngTarget::<js_sys::Uint8Array>::default();
    core::decode_png8_bands(
        data,
        1 << 20,
        |shape| target.allocate(shape, allocate, js_sys::Uint8Array::length),
        |first, samples| {
            let (array, start, end) = target.range(first, samples.len())?;
            array.subarray(start, end).copy_from(samples);
            Ok(())
        },
    )
    .map_err(js_error)
}

/// The frames of an animated PNG as whole pictures, see [`core::PngAnimation`].
#[wasm_bindgen]
pub struct PngFrames(core::PngAnimation);

#[wasm_bindgen]
impl PngFrames {
    /// # Errors
    /// Malformed PNGs and those without an animation.
    #[wasm_bindgen(constructor)]
    pub fn new(data: &[u8]) -> Result<Self, JsValue> {
        core::PngAnimation::new(data).map(Self).map_err(js_error)
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn count(&self) -> u32 {
        self.0.frames()
    }

    /// # Errors
    /// An index outside the animation, and files damaged before that frame.
    pub fn read(&mut self, index: u32) -> Result<PngResult, JsValue> {
        self.0
            .frame(index)
            .map(|inner| PngResult { inner })
            .map_err(js_error)
    }
}

/// The JavaScript array a PNG is decoded into, and its samples per row.
struct PngTarget<A>(std::cell::OnceCell<(A, usize)>);

impl<A> Default for PngTarget<A> {
    fn default() -> Self {
        Self(std::cell::OnceCell::new())
    }
}

impl<A: wasm_bindgen::JsCast> PngTarget<A> {
    fn allocate(
        &self,
        shape: core::Png16Shape,
        allocate: &js_sys::Function,
        length: impl Fn(&A) -> u32,
    ) -> Result<(), core::DecodeError> {
        let line = shape.width as usize * shape.channels as usize;
        let samples = line * shape.height as usize;
        let array = allocate
            .call4(
                &JsValue::NULL,
                &shape.width.into(),
                &shape.height.into(),
                &shape.channels.into(),
                &shape.color_type.into(),
            )
            .ok()
            .and_then(|value| value.dyn_into::<A>().ok())
            .filter(|array| length(array) as usize >= samples)
            .ok_or_else(|| core::DecodeError::new("PNG sample target unavailable"))?;
        // The shape arrives once, so the cell is always empty here.
        let _ = self.0.set((array, line));
        Ok(())
    }

    /// The array and the sample range of `count` samples from row `first` on.
    fn range(&self, first: usize, count: usize) -> Result<(&A, u32, u32), core::DecodeError> {
        let (array, line) = self
            .0
            .get()
            .ok_or_else(|| core::DecodeError::new("PNG sample target unavailable"))?;
        let index = |at: usize| {
            u32::try_from(at).map_err(|_| core::DecodeError::new("PNG too large for a typed array"))
        };
        Ok((array, index(first * line)?, index(first * line + count)?))
    }
}

#[wasm_bindgen]
pub struct LowBitPngJs {
    pub width: u32,
    pub height: u32,
    pub bit_depth: u32,
    pub color_type: u32,
    pub rows_present: u32,
    samples: Vec<u8>,
}

impl From<core::LowBitPng> for LowBitPngJs {
    fn from(png: core::LowBitPng) -> Self {
        Self {
            width: png.width,
            height: png.height,
            bit_depth: png.bit_depth,
            color_type: png.color_type,
            rows_present: png.rows_present,
            samples: png.data,
        }
    }
}

#[wasm_bindgen]
impl LowBitPngJs {
    pub fn take_data(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.samples)
    }
}

/// # Errors
/// Returns an error for invalid images or a PNG with a depth above four.
#[wasm_bindgen]
pub fn decode_png_low(data: &[u8]) -> Result<LowBitPngJs, JsValue> {
    core::decode_png_low(data).map(Into::into).map_err(js_error)
}

/// # Errors
/// Returns an error for invalid images or a PNG without a palette.
#[wasm_bindgen]
pub fn decode_png_index(data: &[u8]) -> Result<LowBitPngJs, JsValue> {
    core::decode_png_index(data)
        .map(Into::into)
        .map_err(js_error)
}

/// A PNG decoded to 8-bit RGBA.
#[wasm_bindgen]
pub struct PngRgba8Js {
    inner: core::PngRgba8,
}

#[wasm_bindgen]
impl PngRgba8Js {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    /// The RGBA bytes; moved out, so a second call returns an empty array.
    pub fn take_data(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.data)
    }
}

/// # Errors
///
/// Malformed PNGs, animated PNGs, and grayscale or interlaced images below
/// 8 bits.
#[wasm_bindgen]
pub fn decode_png_rgba8(data: &[u8]) -> Result<PngRgba8Js, JsValue> {
    core::decode_png_rgba8(data)
        .map(|inner| PngRgba8Js { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// A document left in JavaScript memory: the plan copies only the few ranges
/// it reads, instead of the whole file into this module's memory (152 MB for
/// a 5000² document, which the main-thread instance would then keep).
struct JsImageBytes<'a>(&'a js_sys::Uint8Array);

impl core::ImageBytes for JsImageBytes<'_> {
    fn len(&self) -> usize {
        self.0.length() as usize
    }
    #[allow(clippy::cast_possible_truncation)] // within `len()`, which is a u32
    fn read(&self, offset: usize, length: usize) -> std::borrow::Cow<'_, [u8]> {
        std::borrow::Cow::Owned(
            self.0
                .subarray(offset as u32, (offset + length) as u32)
                .to_vec(),
        )
    }
}

/// Composite row offsets of an RGB or grayscale Photoshop document, for the
/// parallel decode.
#[wasm_bindgen]
pub struct PsdCompositePlanJs {
    inner: core::PsdCompositePlan,
}

#[wasm_bindgen]
impl PsdCompositePlanJs {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    /// The output byte (0-3) each planned channel lands in.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn targets(&self) -> Vec<u8> {
        self.inner.targets.clone()
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn grayscale(&self) -> bool {
        self.inner.grayscale
    }
    /// Lab samples, converted to sRGB by the row decoder.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn lab(&self) -> bool {
        self.inner.lab
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn global_alpha(&self) -> bool {
        self.inner.global_alpha
    }
    /// Bits per sample: 8, 16 or 32.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn depth(&self) -> u16 {
        self.inner.depth
    }
    /// 0 raw, 1 PackBits.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn compression(&self) -> u32 {
        self.inner.compression
    }
    /// `channels * height` row starts, channel-major.
    #[wasm_bindgen(getter)]
    #[must_use]
    #[allow(clippy::cast_precision_loss)] // offsets are within a loaded file, far below 2^53
    pub fn row_offsets(&self) -> Vec<f64> {
        self.inner
            .row_offsets
            .iter()
            .map(|&offset| offset as f64)
            .collect()
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn row_counts(&self) -> Vec<u32> {
        self.inner.row_counts.clone()
    }
}

/// # Errors
///
/// Not an RGB or grayscale PSD/PSB with a raw or `PackBits` composite, or
/// truncated.
#[wasm_bindgen]
pub fn psd_composite_plan(data: &js_sys::Uint8Array) -> Result<PsdCompositePlanJs, JsValue> {
    core::psd_composite_plan(&JsImageBytes(data))
        .map(|inner| PsdCompositePlanJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// # Errors
///
/// Counts that do not match the blob, or a row that does not fill the width.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)] // flat arguments are the worker job's fields
pub fn decode_psd_composite_rows(
    blob: &[u8],
    counts: &[u32],
    width: u32,
    rows: u32,
    targets: &[u8],
    compression: u32,
    global_alpha: bool,
    grayscale: bool,
    lab: bool,
    depth: u16,
    skip_opaque_alpha: bool,
) -> Result<Vec<u8>, JsValue> {
    let layout = core::PsdRowLayout {
        width: width as usize,
        targets,
        compression,
        global_alpha,
        grayscale,
        lab,
        depth,
        skip_opaque_alpha,
    };
    core::decode_psd_composite_rows(blob, counts, rows, &layout)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// The RGBA samples of a layer with ZIP channels, `lengths` bytes each.
///
/// # Errors
///
/// A stream that is damaged or does not hold exactly the layer's samples.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)] // as `decode_psd_composite_rows`
pub fn decode_psd_zip_layer(
    blob: &[u8],
    lengths: &[u32],
    width: u32,
    rows: u32,
    targets: &[u8],
    grayscale: bool,
    depth: u16,
    predicted: bool,
) -> Result<Vec<u8>, JsValue> {
    let layout = core::PsdRowLayout {
        width: width as usize,
        targets,
        compression: 2,
        global_alpha: false,
        grayscale,
        lab: false,
        depth,
        skip_opaque_alpha: false,
    };
    core::decode_psd_zip_layer(blob, lengths, rows, &layout, predicted).map_err(js_error)
}

/// A whole PSD/PSB composite from `decode_psd_composite`.
#[wasm_bindgen]
pub struct PsdCompositeJs {
    inner: core::PsdComposite,
}

#[wasm_bindgen]
impl PsdCompositeJs {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    /// 8, or 16 when `take_data` holds little-endian `u16` samples.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn depth(&self) -> u16 {
        self.inner.depth
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn lab(&self) -> bool {
        self.inner.lab
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn grayscale(&self) -> bool {
        self.inner.grayscale
    }
    /// How many inks of a multichannel document the picture is printed with.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn inks(&self) -> u32 {
        self.inner.inks
    }
    /// The RGBA samples; empty once taken.
    pub fn take_data(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.data)
    }
}

/// The channels stored in a PSD/PSB's merged image, from `psd_channels`.
#[wasm_bindgen]
pub struct PsdChannelListJs {
    inner: core::PsdChannelList,
}

#[wasm_bindgen]
impl PsdChannelListJs {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn names(&self) -> Vec<String> {
        self.inner.names.clone()
    }
    /// How many channels are the picture's own colours and transparency.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn in_picture(&self) -> usize {
        self.inner.in_picture
    }
}

/// # Errors
///
/// Not a PSD/PSB, a bitmap document, or truncated.
#[wasm_bindgen]
pub fn psd_channels(data: &js_sys::Uint8Array) -> Result<PsdChannelListJs, JsValue> {
    core::psd_channels(&JsImageBytes(data))
        .map(|inner| PsdChannelListJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// One channel of a PSD/PSB's merged image, from `decode_psd_channel`.
#[wasm_bindgen]
pub struct PsdChannelJs {
    inner: core::PsdChannel,
}

#[wasm_bindgen]
impl PsdChannelJs {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    /// 8, 16 or 32: bytes, little-endian `u16`, or little-endian `f32`.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn depth(&self) -> u16 {
        self.inner.depth
    }
    /// The samples; empty once taken.
    pub fn take_data(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.data)
    }
}

/// # Errors
///
/// No such channel, an unknown compression, or damaged rows.
#[wasm_bindgen]
pub fn decode_psd_channel(data: &js_sys::Uint8Array, index: u32) -> Result<PsdChannelJs, JsValue> {
    core::decode_psd_channel(&JsImageBytes(data), index)
        .map(|inner| PsdChannelJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// The whole composite of an 8- or 16-bit RGB, grayscale, duotone,
/// multichannel or Lab PSD/PSB as RGBA: the path for the colour modes
/// ag-psd refuses.
///
/// # Errors
///
/// Another mode or depth, an unknown compression, or a damaged row.
#[wasm_bindgen]
pub fn decode_psd_composite(data: &[u8]) -> Result<PsdCompositeJs, JsValue> {
    core::decode_psd_composite(data)
        .map(|inner| PsdCompositeJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Scanline offsets of an HDR file, for the parallel decode.
#[wasm_bindgen]
pub struct HdrScanlinePlanJs {
    inner: core::HdrScanlinePlan,
}

#[wasm_bindgen]
impl HdrScanlinePlanJs {
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn exposure(&self) -> f32 {
        self.inner.exposure
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn gamma(&self) -> f32 {
        self.inner.gamma
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn all_tags_json(&self) -> String {
        self.inner.all_tags_json.clone()
    }
    /// `height + 1` scanline start offsets (the last is the end).
    #[wasm_bindgen(getter)]
    #[must_use]
    #[allow(clippy::cast_precision_loss)] // offsets are within a loaded file, far below 2^53
    pub fn offsets(&self) -> Vec<f64> {
        self.inner
            .offsets
            .iter()
            .map(|&offset| offset as f64)
            .collect()
    }
}

/// # Errors
///
/// The same header and RLE errors as `decode_hdr_fast`.
#[wasm_bindgen]
pub fn hdr_scanline_plan(data: &[u8]) -> Result<HdrScanlinePlanJs, JsValue> {
    core::hdr_scanline_plan(data)
        .map(|inner| HdrScanlinePlanJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// # Errors
///
/// Malformed or truncated scanlines.
#[wasm_bindgen]
pub fn decode_hdr_rows(blob: &[u8], width: u32, rows: u32) -> Result<Vec<f32>, JsValue> {
    core::decode_hdr_rows(blob, width, rows).map_err(|e| JsValue::from_str(&e.to_string()))
}

/// # Errors
///
/// Malformed or truncated scanlines.
#[wasm_bindgen]
pub fn decode_hdr_rgbe_rows(blob: &[u8], width: u32, rows: u32) -> Result<RawRangeResult, JsValue> {
    let result = core::decode_hdr_rgbe_rows(blob, width, rows).map_err(js_error)?;
    Ok(RawRangeResult {
        data: result.data,
        planes: Vec::new(),
        range: Some((f64::from(result.min), f64::from(result.max))),
    })
}

/// # Errors
///
/// Incomplete pixels or oversized output.
#[wasm_bindgen]
pub fn expand_hdr_rgbe(bytes: &[u8]) -> Result<Vec<f32>, JsValue> {
    core::expand_hdr_rgbe(bytes).map_err(js_error)
}

#[wasm_bindgen]
pub fn hdr_exponent_scales() -> Vec<f32> {
    core::hdr_exponent_scales().to_vec()
}

#[wasm_bindgen]
pub fn decode_hdr_fast(data: &[u8]) -> Result<HdrResult, JsValue> {
    core::decode_hdr_fast(data)
        .map(|inner| HdrResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_pfm_fast(data: &[u8], top_down: bool) -> Result<DecodedArray, JsValue> {
    core::decode_pfm_fast(data, top_down)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_pfm_display_fast(data: &[u8], top_down: bool) -> Result<DecodedArray, JsValue> {
    core::decode_pfm_display_fast(data, top_down)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_ppm_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_ppm_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

/// `band` picks one of a PAM's more than four bands.
#[wasm_bindgen]
pub fn decode_ppm_display_fast(data: Vec<u8>, band: Option<u32>) -> Result<DecodedArray, JsValue> {
    match band {
        Some(band) => core::decode_netpbm_band(&data, band),
        None => core::decode_ppm_display_owned(data),
    }
    .map(Into::into)
    .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_npy_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_npy_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_npy_display_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_npy_display_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

/// Standalone JPEG XR (`.jxr`, `.wdp`, `.hdp`). The TIFF path decodes the same
/// codestream under compression 34934; this reads the pixel format off the
/// codestream itself, there being no TIFF tags to describe it.
///
/// Present only in the codec module: the decoder is 189 KiB and no other
/// format in the core build needs it.
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
pub fn decode_jpegxr_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_jpegxr_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

/// Standalone JPEG 2000 (`.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`). The
/// TIFF path decodes the same codestream under compression 34712; this reads
/// the geometry and precision off the codestream itself, there being no TIFF
/// tags to describe them.
///
/// Present only in the codec module, for the same reason as JPEG XR above: no
/// format in the core build needs the JPEG 2000 decoder.
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
pub fn decode_jpeg2000_fast(data: &[u8], view: Option<u32>) -> Result<DecodedArray, JsValue> {
    core::decode_jpeg2000_fast(data, jpeg2000_request(view, None))
        .map(Into::into)
        .map_err(js_error)
}

fn jpeg2000_request(view: Option<u32>, reduction: Option<u8>) -> core::Jpeg2000Request {
    core::Jpeg2000Request {
        view,
        reduction: reduction.unwrap_or(0),
        region: None,
    }
}

/// A JPEG 2000 file kept in this module's memory while its regions are read.
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
pub struct Jpeg2000Source {
    data: Vec<u8>,
}

#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
impl Jpeg2000Source {
    #[wasm_bindgen(constructor)]
    pub fn new(data: Vec<u8>) -> Self {
        Self { data }
    }

    /// Width, height, and how often the picture can be halved, 0 when it can
    /// only be decoded whole.
    pub fn layout(&self) -> Result<Vec<u32>, JsValue> {
        let (width, height, reductions) = core::jpeg2000_layout(&self.data).map_err(js_error)?;
        Ok(vec![width, height, u32::from(reductions)])
    }

    /// The samples of a rectangle of the picture halved `reduction` times.
    pub fn region(
        &self,
        reduction: u8,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        view: Option<u32>,
    ) -> Result<DecodedArray, JsValue> {
        core::decode_jpeg2000_fast(
            &self.data,
            core::Jpeg2000Request {
                region: Some([x, y, width, height]),
                ..jpeg2000_request(view, Some(reduction))
            },
        )
        .map(Into::into)
        .map_err(js_error)
    }
}

/// What a file holds besides its picture (`formats/contents.rs`): the list,
/// a text, rows of a table, a column or an embedded file.
///
/// Present only in the codec module, whose HDF5 reader it needs: opening a
/// picture asks for none of this.
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
pub struct ContentsAnswer {
    inner: core::ContentsAnswer,
}

#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
impl ContentsAnswer {
    #[wasm_bindgen(getter)]
    pub fn json(&self) -> String {
        self.inner.json.clone()
    }
    pub fn take_numbers(&mut self) -> Vec<f64> {
        std::mem::take(&mut self.inner.numbers)
    }
    pub fn take_bytes(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.bytes)
    }
}

/// See `core::read_contents_ranged`.
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
pub fn read_contents_ranged(
    blob: Vec<u8>,
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    request_json: &str,
) -> Result<ContentsAnswer, JsValue> {
    core::read_contents_ranged(blob, offsets, lengths, file_size, request_json)
        .map(|inner| ContentsAnswer { inner })
        .map_err(js_error)
}

/// One share of a JPEG 2000 file's code blocks, entropy-decoded, for a strip
/// worker; see `core::jpeg2000_code_block_part`. In both builds so the core
/// glue the workers load exports it; only the codec module implements it.
#[wasm_bindgen]
pub fn jpeg2000_code_block_part(
    data: &[u8],
    part: u32,
    parts: u32,
    view: Option<u32>,
    reduction: Option<u8>,
) -> Result<Vec<f32>, JsValue> {
    core::jpeg2000_code_block_part(data, part, parts, jpeg2000_request(view, reduction))
        .map_err(js_error)
}

/// Finish a JPEG 2000 decode from every worker's share, concatenated in
/// `part` order; the result equals `decode_jpeg2000_fast`'s.
#[wasm_bindgen]
pub fn decode_jpeg2000_from_parts(
    data: &[u8],
    coefficients: Vec<f32>,
    part_lengths: &[u32],
    view: Option<u32>,
    reduction: Option<u8>,
) -> Result<DecodedArray, JsValue> {
    let lengths: Vec<usize> = part_lengths.iter().map(|&length| length as usize).collect();
    core::decode_jpeg2000_from_parts(
        data,
        coefficients,
        &lengths,
        jpeg2000_request(view, reduction),
    )
    .map(Into::into)
    .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_fits_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_fits_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

/// The file inside a gzip stream of one or more members.
#[wasm_bindgen]
pub fn gunzip(data: &[u8]) -> Result<Vec<u8>, JsValue> {
    core::gunzip(data).map_err(js_error)
}

/// A FITS cube's plane: `{"indices":{"Axis 3":k,...}}`.
#[wasm_bindgen]
pub fn decode_fits_plane(data: &[u8], options_json: &str) -> Result<DecodedArray, JsValue> {
    core::decode_fits_plane_fast(data, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_netcdf_fast(data: Vec<u8>, options_json: &str) -> Result<DecodedArray, JsValue> {
    core::decode_netcdf_owned(data, options_json)
        .map(Into::into)
        .map_err(js_error)
}

/// `decode_netcdf_fast` on a partially read file; see `decode_nd2_ranged`.
#[wasm_bindgen]
pub fn decode_netcdf_ranged(
    blob: Vec<u8>,
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_netcdf_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_dicom_fast(data: &[u8], frame_index: u32) -> Result<DecodedArray, JsValue> {
    core::decode_dicom_fast(data, frame_index)
        .map(Into::into)
        .map_err(js_error)
}

/// A JPEG 2000 frame of a DICOM file to decode in several workers; see
/// `core::dicom_jpeg2000_frame`.
#[wasm_bindgen]
pub struct DicomJpeg2000Frame {
    inner: core::DicomJpeg2000Frame,
}

#[wasm_bindgen]
impl DicomJpeg2000Frame {
    /// The file up to its Pixel Data. One-shot.
    pub fn take_header(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.header)
    }

    /// One-shot.
    pub fn take_codestream(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.codestream)
    }
}

/// `decode_dicom_fast` on a partially read file; see `decode_nd2_ranged`.
#[wasm_bindgen]
pub fn decode_dicom_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_dicom_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

/// `dicom_jpeg2000_frame` on a partially read file.
#[wasm_bindgen]
pub fn dicom_jpeg2000_frame_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    frame_index: u32,
    min_bytes: usize,
) -> Result<Option<DicomJpeg2000Frame>, JsValue> {
    core::dicom_jpeg2000_frame_ranged(blob, offsets, lengths, file_size, frame_index, min_bytes)
        .map(|frame| frame.map(|inner| DicomJpeg2000Frame { inner }))
        .map_err(js_error)
}

/// Undefined for frames that are not JPEG 2000 or are below `min_bytes`.
#[wasm_bindgen]
pub fn dicom_jpeg2000_frame(
    data: &[u8],
    frame_index: u32,
    min_bytes: usize,
) -> Result<Option<DicomJpeg2000Frame>, JsValue> {
    core::dicom_jpeg2000_frame(data, frame_index, min_bytes)
        .map(|frame| frame.map(|inner| DicomJpeg2000Frame { inner }))
        .map_err(js_error)
}

/// Finish such a frame from every worker's share, concatenated in `part`
/// order; the result equals `decode_dicom_fast`'s. Codec module only.
#[wasm_bindgen]
pub fn decode_dicom_from_parts(
    header: &[u8],
    codestream: &[u8],
    frame_index: u32,
    coefficients: Vec<f32>,
    part_lengths: &[u32],
) -> Result<DecodedArray, JsValue> {
    let lengths: Vec<usize> = part_lengths.iter().map(|&length| length as usize).collect();
    core::decode_dicom_from_parts(header, codestream, frame_index, coefficients, &lengths)
        .map(Into::into)
        .map_err(js_error)
}

/// Every data element of a DICOM file as JSON, for the Metadata panel. Runs
/// only when the panel asks; see `formats/dicom_tags.rs` for the shape.
#[wasm_bindgen]
pub fn dicom_tags(data: &[u8]) -> String {
    core::dicom_tags_json(data)
}

/// One value of the `dicom_tags` listing in full, by row index.
#[wasm_bindgen]
pub fn dicom_tag_value(data: &[u8], index: u32) -> String {
    core::dicom_tag_value(data, index as usize)
}

#[wasm_bindgen]
pub fn decode_czi_fast(data: &[u8], options_json: &str) -> Result<DecodedArray, JsValue> {
    core::decode_czi_fast(data, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_npy_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_npy_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_volume_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_volume_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_nd2_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_nd2_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_lif_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_lif_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_fits_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
    options_json: &str,
) -> Result<DecodedArray, JsValue> {
    core::decode_fits_ranged(blob, offsets, lengths, file_size, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn camera_raw_plan_ranged(
    blob: &[u8],
    offsets: &[f64],
    lengths: &[u32],
    file_size: f64,
) -> Result<String, JsValue> {
    core::camera_raw_plan_ranged(blob, offsets, lengths, file_size).map_err(js_error)
}

#[wasm_bindgen]
pub fn heic_plan(data: &[u8]) -> Result<String, JsValue> {
    core::heic_plan(data).map_err(js_error)
}

/// Linear RGB or RGBA samples in other primaries (x and y of red, green, blue
/// and white) as linear sRGB.
///
/// # Errors
///
/// Samples that are not RGB or RGBA, or primaries that span no colour space.
#[wasm_bindgen]
pub fn linear_rgb_to_srgb(
    samples: &[f32],
    channels: usize,
    primaries: &[f32],
) -> Result<Vec<f32>, JsValue> {
    core::linear_rgb_to_srgb(samples, channels, primaries).map_err(js_error)
}

fn hdr_encoding(
    transfer: u32,
    primaries: &[f32],
    bits: u32,
    full_range: bool,
) -> Result<core::HdrEncoding<'_>, JsValue> {
    Ok(core::HdrEncoding {
        transfer: core::HdrTransfer::from_cicp(transfer)
            .ok_or_else(|| JsValue::from_str("Colour: neither PQ nor HLG"))?,
        primaries,
        bits,
        full_range,
    })
}

/// PQ (CICP transfer 16) or HLG (18) samples for the default display settings,
/// 1 being white paper.
///
/// # Errors
///
/// Unsupported transfers, depths, channel counts or primaries.
#[wasm_bindgen]
pub fn hdr_to_display(
    samples: &[u16],
    channels: usize,
    transfer: u32,
    primaries: &[f32],
    bits: u32,
    full_range: bool,
) -> Result<Vec<f32>, JsValue> {
    let encoding = hdr_encoding(transfer, primaries, bits, full_range)?;
    core::hdr_to_display(samples, channels, &encoding).map_err(js_error)
}

/// The luminance of one PQ or HLG pixel in nits.
///
/// # Errors
///
/// Unsupported transfers, depths, channel counts or primaries.
#[wasm_bindgen]
pub fn hdr_pixel_nits(
    pixel: &[u16],
    transfer: u32,
    primaries: &[f32],
    bits: u32,
    full_range: bool,
) -> Result<f32, JsValue> {
    let encoding = hdr_encoding(transfer, primaries, bits, full_range)?;
    core::hdr_pixel_nits(pixel, &encoding).map_err(js_error)
}

/// Rows `first..end` of a 10 or 12-bit picture given as Y'CbCr planes, as RGB
/// of the same depth. `y` starts at row `first`, `u` and `v` at `chroma_first`.
///
/// # Errors
///
/// An unsupported matrix, or planes without the rows this needs.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)] // a WASM signature takes no struct
#[allow(clippy::fn_params_excessive_bools)]
pub fn yuv_rows_to_rgb16(
    y: &[u16],
    u: &[u16],
    v: &[u16],
    strides: &[u32],
    first: usize,
    end: usize,
    chroma_first: usize,
    width: u32,
    height: u32,
    halved_columns: bool,
    halved_rows: bool,
    bits: u32,
    matrix: u16,
    full_range: bool,
) -> Result<Vec<u16>, JsValue> {
    let &[y_stride, u_stride, v_stride] = strides else {
        return Err(JsValue::from_str("YUV: three planes are needed"));
    };
    let plane = |samples, stride: u32, first| core::PlaneRows {
        samples,
        stride: stride as usize,
        first,
    };
    let layout = core::YuvLayout {
        width,
        height,
        halved: (halved_columns, halved_rows),
        bits,
        matrix,
        full_range,
    };
    let planes = [
        plane(y, y_stride, first),
        plane(u, u_stride, chroma_first),
        plane(v, v_stride, chroma_first),
    ];
    core::yuv_rows_to_rgb16(planes, first..end, &layout).map_err(js_error)
}

#[wasm_bindgen]
pub fn image_details(data: &[u8], format: &str) -> Result<String, JsValue> {
    core::image_details(data, format).map_err(js_error)
}

#[wasm_bindgen]
pub fn czi_header(head: &[u8]) -> Result<String, JsValue> {
    core::czi_header(head).map_err(js_error)
}

/// See `core::czi_attachments`.
#[wasm_bindgen]
pub fn czi_attachments(segment: &[u8]) -> Result<String, JsValue> {
    core::czi_attachments(segment).map_err(js_error)
}

#[wasm_bindgen]
pub fn czi_layout(
    directory: &[u8],
    metadata: &[u8],
    options_json: &str,
) -> Result<String, JsValue> {
    core::czi_layout(directory, metadata, options_json).map_err(js_error)
}

#[wasm_bindgen]
pub fn czi_region_plan(directory: &[u8], options_json: &str) -> Result<String, JsValue> {
    core::czi_region_plan(directory, options_json).map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_czi_region(
    directory: &[u8],
    options_json: &str,
    blob: &[u8],
    offsets: &[u32],
) -> Result<DecodedArray, JsValue> {
    core::decode_czi_region(directory, options_json, blob, offsets)
        .map(Into::into)
        .map_err(js_error)
}

/// One subblock of a CZI plane; see `scientific_image_decoders::CziTile`.
#[wasm_bindgen]
pub struct CziTile(core::CziTile);

#[wasm_bindgen]
impl CziTile {
    #[wasm_bindgen(getter)]
    pub fn x(&self) -> u32 {
        self.0.x
    }
    #[wasm_bindgen(getter)]
    pub fn y(&self) -> u32 {
        self.0.y
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.0.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.0.height
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.0.channels
    }
    #[wasm_bindgen(getter)]
    pub fn bytes_per_sample(&self) -> u32 {
        self.0.bytes_per_sample
    }
    #[wasm_bindgen(getter)]
    pub fn min(&self) -> f64 {
        self.0.min
    }
    #[wasm_bindgen(getter)]
    pub fn max(&self) -> f64 {
        self.0.max
    }
    #[wasm_bindgen(getter)]
    pub fn complete(&self) -> bool {
        self.0.complete
    }
    /// The samples, little-endian. A one-shot move.
    pub fn take_bytes(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.0.bytes)
    }
}

#[wasm_bindgen]
pub fn decode_czi_tile(options_json: &str, blob: &[u8]) -> Result<CziTile, JsValue> {
    core::decode_czi_tile(options_json, blob)
        .map(CziTile)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_nd2_fast(data: &[u8], options_json: &str) -> Result<DecodedArray, JsValue> {
    core::decode_nd2_fast(data, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_lif_fast(data: &[u8], options_json: &str) -> Result<DecodedArray, JsValue> {
    core::decode_lif_fast(data, options_json)
        .map(Into::into)
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_sdt_fast(data: &[u8], options_json: &str) -> Result<DecodedArray, JsValue> {
    core::decode_sdt_fast(data, options_json)
        .map(Into::into)
        .map_err(js_error)
}

/// Views of one SDT file, which keep its last block decompressed.
#[wasm_bindgen]
#[derive(Default)]
pub struct SdtViews {
    inner: core::SdtViews,
}

#[wasm_bindgen]
impl SdtViews {
    #[wasm_bindgen(constructor)]
    pub fn new() -> SdtViews {
        Self::default()
    }

    pub fn decode(&mut self, data: &[u8], options_json: &str) -> Result<DecodedArray, JsValue> {
        self.inner
            .decode(data, options_json)
            .map(Into::into)
            .map_err(js_error)
    }

    /// Photon counts per time bin, summed over rows of pixels (`y, x, length`).
    pub fn curve(
        &mut self,
        data: &[u8],
        options_json: &str,
        spans: &[u32],
    ) -> Result<Vec<f64>, JsValue> {
        self.inner
            .curve(data, options_json, spans)
            .map_err(js_error)
    }
}

// --- Parallel decoding, one strip or tile ROW per unit of work -------------
//
// `tiff_float_strip_plan` is called once (cheap: it only parses the IFD) to
// learn the layout. The caller then slices the file per worker and each worker
// calls `decode_tiff_float_strip_range` with just its own units' blocks.
//
// A UNIT is a strip, or a whole tile row: both are full-width bands, so a
// worker's output drops into the image at one offset. `blocks_per_unit` says
// how many entries of `offsets`/`counts` each unit consumes.

#[wasm_bindgen]
pub struct TiffFloatStripPlanJs {
    inner: core::TiffFloatStripPlan,
}

#[wasm_bindgen]
impl TiffFloatStripPlanJs {
    #[must_use]
    pub fn preview_input(&self) -> TiffPreviewInput {
        TiffPreviewInput {
            plan: self.inner.clone(),
            bytes: Vec::new(),
        }
    }

    /// `JPEGTables` to complete each JPEG block with before decoding it; empty
    /// when there are none or the file is not JPEG-compressed.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn jpeg_tables(&self) -> Vec<u8> {
        self.inner.jpeg_tables.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.inner.channels
    }
    #[wasm_bindgen(getter)]
    pub fn bits_per_sample(&self) -> u32 {
        self.inner.bits_per_sample
    }
    #[wasm_bindgen(getter)]
    pub fn compression(&self) -> u32 {
        self.inner.compression
    }
    #[wasm_bindgen(getter)]
    pub fn rows_per_strip(&self) -> u32 {
        self.inner.rows_per_strip
    }
    #[wasm_bindgen(getter)]
    pub fn predictor(&self) -> u32 {
        self.inner.predictor
    }
    #[wasm_bindgen(getter)]
    pub fn sample_format(&self) -> u32 {
        self.inner.sample_format
    }
    #[wasm_bindgen(getter)]
    pub fn planar_configuration(&self) -> u32 {
        self.inner.planar_configuration
    }
    #[wasm_bindgen(getter)]
    pub fn orientation(&self) -> u32 {
        self.inner.orientation
    }
    #[wasm_bindgen(getter)]
    pub fn photometric_interpretation(&self) -> u32 {
        self.inner.photometric_interpretation
    }
    #[wasm_bindgen(getter)]
    pub fn little_endian(&self) -> bool {
        self.inner.little_endian
    }
    #[wasm_bindgen(getter)]
    pub fn tile_width(&self) -> u32 {
        self.inner.tile_width
    }
    #[wasm_bindgen(getter)]
    pub fn tile_length(&self) -> u32 {
        self.inner.tile_length
    }
    /// All plane blocks across one full-width band.
    #[wasm_bindgen(getter)]
    pub fn blocks_per_unit(&self) -> u32 {
        self.inner.blocks_per_unit() as u32
    }
    #[wasm_bindgen(getter)]
    pub fn blocks_across(&self) -> u32 {
        self.inner.blocks_across
    }
    #[wasm_bindgen(getter)]
    pub fn lerc_additional_compression(&self) -> u32 {
        self.inner.lerc_additional_compression
    }
    /// Units of work, NOT blocks: tile rows for a tiled file.
    #[wasm_bindgen(getter)]
    pub fn strip_count(&self) -> u32 {
        (self.inner.offsets.len() as u32) / self.blocks_per_unit().max(1)
    }
    /// Blocks in the file, which is what `offsets`/`counts` list.
    #[wasm_bindgen(getter)]
    pub fn block_count(&self) -> u32 {
        self.inner.offsets.len() as u32
    }
    /// Strip byte offsets as f64 (exact for any offset below 2^53, which covers
    /// BigTIFF in practice and avoids BigInt64Array plumbing on the JS side).
    #[wasm_bindgen(getter)]
    pub fn offsets(&self) -> Vec<f64> {
        self.inner.offsets.iter().map(|v| *v as f64).collect()
    }
    #[wasm_bindgen(getter)]
    pub fn counts(&self) -> Vec<f64> {
        self.inner.counts.iter().map(|v| *v as f64).collect()
    }
}

#[wasm_bindgen]
pub fn tiff_float_strip_plan(data: &[u8]) -> Option<TiffFloatStripPlanJs> {
    core::tiff_float_strip_plan(data).map(|inner| TiffFloatStripPlanJs { inner })
}

/// `tiff_float_strip_plan` for any zero-based page of a multi-image file.
#[wasm_bindgen]
pub fn tiff_float_strip_plan_page(data: &[u8], page_index: u32) -> Option<TiffFloatStripPlanJs> {
    core::tiff_float_strip_plan_page(data, page_index).map(|inner| TiffFloatStripPlanJs { inner })
}

/// Decode the units `[first_strip, first_strip + counts.len() / blocks_per_unit)`.
///
/// `blob` is those units' blocks' compressed bytes concatenated in order;
/// `counts` their individual lengths, one entry per BLOCK. The geometry
/// arguments come from the plan; `tile_width`/`tile_length` are zero for a
/// stripped file, in which case a unit is one strip.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn decode_tiff_float_strip_range(
    blob: &[u8],
    counts: &[u32],
    first_strip: u32,
    width: u32,
    height: u32,
    channels: u32,
    bits_per_sample: u32,
    compression: u32,
    rows_per_strip: u32,
    predictor: u32,
    sample_format: u32,
    little_endian: bool,
    planar_configuration: u32,
    orientation: u32,
    tile_width: u32,
    tile_length: u32,
    blocks_across: u32,
    lerc_additional_compression: u32,
    photometric_interpretation: u32,
) -> Result<Vec<f32>, JsValue> {
    let plan = core::TiffFloatStripPlan {
        width,
        height,
        channels,
        bits_per_sample,
        compression,
        predictor,
        sample_format,
        planar_configuration,
        orientation,
        photometric_interpretation,
        little_endian,
        rows_per_strip,
        tile_width,
        tile_length,
        blocks_across,
        lerc_additional_compression,
        offsets: Vec::new(),
        counts: Vec::new(),
        // Workers receive JPEG blocks already completed with their tables.
        jpeg_tables: Vec::new(),
    };
    core::decode_tiff_float_strip_range(blob, counts, first_strip, &plan)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// `decode_tiff_float_strip_range` with the finite min/max of the returned
/// samples computed in Rust.
///
/// # Errors
///
/// A malformed or truncated strip range, as a JavaScript string.
#[wasm_bindgen]
// Same flat wire arguments as `decode_tiff_float_strip_range`; workers pass
// plan fields individually rather than a JS object.
#[allow(clippy::too_many_arguments)]
pub fn decode_tiff_float_strip_range_stats(
    blob: &[u8],
    counts: &[u32],
    first_strip: u32,
    width: u32,
    height: u32,
    channels: u32,
    bits_per_sample: u32,
    compression: u32,
    rows_per_strip: u32,
    predictor: u32,
    sample_format: u32,
    little_endian: bool,
    planar_configuration: u32,
    orientation: u32,
    tile_width: u32,
    tile_length: u32,
    blocks_across: u32,
    lerc_additional_compression: u32,
    photometric_interpretation: u32,
) -> Result<F32RangeResult, JsValue> {
    let plan = core::TiffFloatStripPlan {
        width,
        height,
        channels,
        bits_per_sample,
        compression,
        predictor,
        sample_format,
        planar_configuration,
        orientation,
        photometric_interpretation,
        little_endian,
        rows_per_strip,
        tile_width,
        tile_length,
        blocks_across,
        lerc_additional_compression,
        offsets: Vec::new(),
        counts: Vec::new(),
        // Workers receive JPEG blocks already completed with their tables.
        jpeg_tables: Vec::new(),
    };
    core::decode_tiff_float_strip_range_with_range(blob, counts, first_strip, &plan)
        .map(|range| F32RangeResult {
            data: range.samples,
            min: range.min,
            max: range.max,
            exact: range.exact,
        })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub struct TiffStripMetadataJs {
    inner: core::TiffStripMetadata,
}

#[wasm_bindgen]
impl TiffStripMetadataJs {
    #[wasm_bindgen(getter)]
    pub fn rows_per_strip(&self) -> u32 {
        self.inner.rows_per_strip
    }
    #[wasm_bindgen(getter)]
    pub fn page_count(&self) -> u32 {
        self.inner.page_count
    }
    #[wasm_bindgen(getter)]
    pub fn photometric_interpretation(&self) -> u32 {
        self.inner.photometric_interpretation
    }
    #[wasm_bindgen(getter)]
    pub fn mislabeled_jpeg(&self) -> bool {
        self.inner.mislabeled_jpeg
    }
    #[wasm_bindgen(getter)]
    pub fn all_tags_json(&self) -> String {
        self.inner.all_tags_json.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn ome_xml(&self) -> String {
        self.inner.ome_xml.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn geo_json(&self) -> String {
        self.inner.geo_json.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn page_directory_json(&self) -> String {
        self.inner.page_directory_json.clone()
    }
}

/// Tags and page count for a strip-parallel decode. Parses the IFD only — the
/// pixels come from `decode_tiff_float_strip_range` on the worker pool.
#[wasm_bindgen]
pub fn tiff_strip_metadata(data: &[u8]) -> Result<TiffStripMetadataJs, JsValue> {
    core::tiff_strip_metadata(data)
        .map(|inner| TiffStripMetadataJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// `tiff_strip_metadata` with the tags of any zero-based page.
#[wasm_bindgen]
pub fn tiff_strip_metadata_page(
    data: &[u8],
    page_index: u32,
) -> Result<TiffStripMetadataJs, JsValue> {
    core::tiff_strip_metadata_page(data, page_index)
        .map(|inner| TiffStripMetadataJs { inner })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Like `decode_tiff_float_strip_range`, but returns native little-endian
/// sample bytes so the caller can wrap them in the carrier type its pipeline
/// expects with no conversion pass.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn decode_tiff_strip_range_raw(
    blob: &[u8],
    counts: &[u32],
    first_strip: u32,
    width: u32,
    height: u32,
    channels: u32,
    bits_per_sample: u32,
    compression: u32,
    rows_per_strip: u32,
    predictor: u32,
    sample_format: u32,
    little_endian: bool,
    planar_configuration: u32,
    orientation: u32,
    tile_width: u32,
    tile_length: u32,
    blocks_across: u32,
    lerc_additional_compression: u32,
    photometric_interpretation: u32,
) -> Result<Vec<u8>, JsValue> {
    let plan = core::TiffFloatStripPlan {
        width,
        height,
        channels,
        bits_per_sample,
        compression,
        predictor,
        sample_format,
        planar_configuration,
        orientation,
        photometric_interpretation,
        little_endian,
        rows_per_strip,
        tile_width,
        tile_length,
        blocks_across,
        lerc_additional_compression,
        offsets: Vec::new(),
        counts: Vec::new(),
        // Workers receive JPEG blocks already completed with their tables.
        jpeg_tables: Vec::new(),
    };
    core::decode_tiff_strip_range_raw(blob, counts, first_strip, &plan)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// A decoded range's native little-endian sample bytes, their min/max and,
/// optionally, its channel planes (TIFF strips, HDR rows and EXR ZIP blocks).
#[wasm_bindgen]
pub struct RawRangeResult {
    data: Vec<u8>,
    planes: Vec<u8>,
    range: Option<(f64, f64)>,
}

#[wasm_bindgen]
impl RawRangeResult {
    /// False when the carrier has no Rust-side scan; the caller then scans.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn has_range(&self) -> bool {
        self.range.is_some()
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn min(&self) -> f64 {
        self.range.map_or(f64::INFINITY, |range| range.0)
    }
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn max(&self) -> f64 {
        self.range.map_or(f64::NEG_INFINITY, |range| range.1)
    }
    /// One-shot: the bytes are moved out.
    pub fn take_data(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.data)
    }
    /// One-shot like `take_data`, but into the start of a JavaScript-owned
    /// array, so a worker can assemble its range in place. Returns the byte
    /// count.
    ///
    /// # Errors
    ///
    /// The target is shorter than the bytes.
    pub fn copy_data_into(&mut self, target: &js_sys::Uint8Array) -> Result<u32, JsValue> {
        let data = std::mem::take(&mut self.data);
        let length = u32::try_from(data.len()).map_err(|_| JsValue::from_str("range too large"))?;
        if target.length() < length {
            return Err(JsValue::from_str("Uint8 target is smaller than the range"));
        }
        target.subarray(0, length).copy_from(&data);
        Ok(length)
    }
    /// One-shot: the channel planes, plane after plane, when they were asked
    /// for (`output_channels` > 1); empty otherwise.
    pub fn take_planes(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.planes)
    }
}

/// `decode_tiff_strip_range_raw` with the range's min/max computed in Rust and,
/// when `output_channels` > 1, the channel planes split out as well. Pass 0 or
/// 1 to skip the planes.
///
/// # Errors
///
/// A malformed or truncated strip range, as a JavaScript string.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn decode_tiff_strip_range_raw_stats(
    blob: &[u8],
    counts: &[u32],
    first_strip: u32,
    width: u32,
    height: u32,
    channels: u32,
    bits_per_sample: u32,
    compression: u32,
    rows_per_strip: u32,
    predictor: u32,
    sample_format: u32,
    little_endian: bool,
    planar_configuration: u32,
    orientation: u32,
    tile_width: u32,
    tile_length: u32,
    blocks_across: u32,
    lerc_additional_compression: u32,
    photometric_interpretation: u32,
    output_channels: u32,
) -> Result<RawRangeResult, JsValue> {
    let plan = core::TiffFloatStripPlan {
        width,
        height,
        channels,
        bits_per_sample,
        compression,
        predictor,
        sample_format,
        planar_configuration,
        orientation,
        photometric_interpretation,
        little_endian,
        rows_per_strip,
        tile_width,
        tile_length,
        blocks_across,
        lerc_additional_compression,
        offsets: Vec::new(),
        counts: Vec::new(),
        // Workers receive JPEG blocks already completed with their tables.
        jpeg_tables: Vec::new(),
    };
    core::decode_tiff_strip_range_raw_with_range(blob, counts, first_strip, &plan)
        .map(|core::RawStripRange { data, range }| {
            let planes = if output_channels > 1 {
                core::split_sample_planes(
                    &data,
                    output_channels as usize,
                    (bits_per_sample / 8).max(1) as usize,
                )
            } else {
                Vec::new()
            };
            RawRangeResult {
                data,
                planes,
                range,
            }
        })
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn remote_tiff_header(header: &[u8]) -> Result<String, JsValue> {
    core::remote_tiff_header(header).map_err(js_error)
}
#[wasm_bindgen]
pub fn remote_tiff_ifd(header: &[u8], data: &[u8], offset: f64) -> Result<String, JsValue> {
    if !offset.is_finite() || offset < 0.0 || offset.fract() != 0.0 || offset > 9007199254740991.0 {
        return Err(JsValue::from_str("Invalid TIFF directory offset"));
    }
    core::remote_tiff_ifd(header, data, offset as u64).map_err(js_error)
}
#[wasm_bindgen]
pub fn remote_tiff_index_values(
    data: &[u8],
    item_bytes: usize,
    little: bool,
) -> Result<Vec<f64>, JsValue> {
    core::remote_tiff_index_values(data, item_bytes, little).map_err(js_error)
}

/// The page directory of a TIFF read by range, from each directory's `facts`.
#[wasm_bindgen]
pub fn remote_tiff_page_directory(facts: &[f64]) -> String {
    core::remote_tiff_page_directory(facts)
}

/// Planes that follow a single directory: how many it says there are, and the
/// bytes of a strip and of a plane. Empty for an ordinary page.
#[wasm_bindgen]
pub fn remote_tiff_stack_planes(
    header: &[u8],
    ifd: &[u8],
    values: &[u8],
) -> Result<Vec<f64>, JsValue> {
    let stack = core::remote_tiff_stack_planes(header, ifd, values).map_err(js_error)?;
    Ok(stack.map_or(Vec::new(), Vec::from))
}

/// How many planes of that stack the file holds, or 0 when they are not there.
#[wasm_bindgen]
pub fn remote_tiff_stack_planes_held(
    stack: &[f64],
    offsets: &[f64],
    counts: &[f64],
    file_size: f64,
) -> f64 {
    stack.try_into().map_or(0.0, |stack| {
        core::remote_tiff_stack_planes_held(stack, offsets, counts, file_size)
    })
}

/// The start of a TIFF holding one page, or a window of its blocks. `window`
/// is column, row, columns and rows, in blocks; the caller appends the blocks.
#[wasm_bindgen]
pub fn remote_tiff_page_head(
    header: &[u8],
    ifd: &[u8],
    values: &[u8],
    window: &[u32],
    counts: &[f64],
) -> Result<Vec<u8>, JsValue> {
    let &[column, row, columns, rows] = window else {
        return Err(JsValue::from_str("Invalid TIFF block window"));
    };
    let window = core::RemoteTiffWindow {
        column,
        row,
        columns,
        rows,
    };
    core::remote_tiff_page_head(header, ifd, values, window, counts).map_err(js_error)
}

/// A TIFF without pixels describing one page, after the page it reduces when
/// `parent_ifd` is not empty.
#[wasm_bindgen]
pub fn remote_tiff_metadata_file(
    header: &[u8],
    parent_ifd: &[u8],
    parent_values: &[u8],
    ifd: &[u8],
    values: &[u8],
) -> Result<Vec<u8>, JsValue> {
    let pages = [(parent_ifd, parent_values), (ifd, values)];
    let first = usize::from(parent_ifd.is_empty());
    core::remote_tiff_metadata_file(header, &pages[first..]).map_err(js_error)
}

/// Standalone lossless JPEG. The core build reports `[external-codec:…]`;
/// the heavy-codec build decodes it.
#[wasm_bindgen]
pub fn decode_jpeg_lossless_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_jpeg_lossless_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

/// A TGA or BMP decoded to top-down RGBA8, with what the file declared.
#[wasm_bindgen]
pub struct RgbaRasterResult {
    inner: core::RgbaRaster,
}

#[wasm_bindgen]
impl RgbaRasterResult {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.inner.width
    }
    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.inner.height
    }
    #[wasm_bindgen(getter)]
    pub fn pixel_depth(&self) -> u32 {
        self.inner.pixel_depth
    }
    #[wasm_bindgen(getter)]
    pub fn is_grey(&self) -> bool {
        self.inner.is_grey
    }
    #[wasm_bindgen(getter)]
    pub fn run_length(&self) -> bool {
        self.inner.run_length
    }
    #[wasm_bindgen(getter)]
    pub fn has_alpha(&self) -> bool {
        self.inner.has_alpha
    }
    /// Rows the file holds, in stored order.
    #[wasm_bindgen(getter)]
    pub fn rows_present(&self) -> u32 {
        self.inner.rows_present
    }
    /// The first of them in the raster.
    #[wasm_bindgen(getter)]
    pub fn first_row(&self) -> u32 {
        self.inner.first_row
    }
    /// One-shot move of the RGBA8 raster.
    pub fn take_rgba(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inner.rgba)
    }
}

#[wasm_bindgen]
pub fn decode_tga_rgba(data: &[u8]) -> Result<RgbaRasterResult, JsValue> {
    core::decode_tga_rgba(data)
        .map(|inner| RgbaRasterResult { inner })
        .map_err(js_error)
}

#[wasm_bindgen]
pub fn decode_bmp_rgba(data: &[u8]) -> Result<RgbaRasterResult, JsValue> {
    core::decode_bmp_rgba(data)
        .map(|inner| RgbaRasterResult { inner })
        .map_err(js_error)
}

/// Decode one picture of an icon, the largest without `index`. `describe`
/// first receives its index and the names of all pictures, one per line.
#[wasm_bindgen]
pub fn decode_icon(
    data: &[u8],
    index: Option<u32>,
    describe: &js_sys::Function,
) -> Result<RgbaRasterResult, JsValue> {
    let icon = core::decode_icon(data, index.map(|at| at as usize)).map_err(js_error)?;
    describe.call2(
        &JsValue::NULL,
        &JsValue::from(icon.index as u32),
        &JsValue::from(icon.names.join("\n")),
    )?;
    Ok(RgbaRasterResult { inner: icon.raster })
}

#[wasm_bindgen]
pub fn decode_sgi_fast(data: &[u8]) -> Result<DecodedArray, JsValue> {
    core::decode_sgi_fast(data)
        .map(Into::into)
        .map_err(js_error)
}

/// Persistent NIfTI source. Take ownership of wasm-bindgen's input allocation
/// so a raw volume does not need a second full-size copy in linear memory.
#[wasm_bindgen]
pub struct VolumeDataset {
    inner: core::VolumeDataset,
}
#[wasm_bindgen]
impl VolumeDataset {
    #[wasm_bindgen(constructor)]
    /// `options_json` matters only for a file without a header: it holds the layout.
    pub fn new(data: Vec<u8>, options_json: Option<String>) -> Result<VolumeDataset, JsValue> {
        let options = options_json.as_deref().unwrap_or("{}");
        Ok(Self {
            inner: core::VolumeDataset::open(data, options).map_err(js_error)?,
        })
    }
    /// Unpack up to `length` further bytes of a large compressed volume, of
    /// which `decode` unpacks only what it needs. False once all are.
    pub fn unpack_more(&mut self, length: usize) -> Result<bool, JsValue> {
        self.inner.unpack_more(length).map_err(js_error)
    }
    pub fn decode(&mut self, options_json: &str) -> Result<DecodedArray, JsValue> {
        self.inner
            .decode(options_json)
            .map(Into::into)
            .map_err(js_error)
    }
}

/// A Zarr folder, whose files the page reads (`media/modules/zarr-source.ts`).
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
pub struct ZarrDataset {
    inner: core::ZarrDataset,
}
#[cfg(feature = "heavy-codecs")]
#[wasm_bindgen]
impl ZarrDataset {
    /// `documents_json` maps the path of each metadata file to its text.
    #[wasm_bindgen(constructor)]
    pub fn new(documents_json: &str) -> Result<ZarrDataset, JsValue> {
        let inner = core::ZarrDataset::new(documents_json).map_err(js_error)?;
        Ok(Self { inner })
    }
    /// The metadata of the selected plane and the size of its resolutions.
    pub fn describe(&self, options_json: &str) -> Result<String, JsValue> {
        self.inner.describe(options_json).map_err(js_error)
    }
    /// A rectangle of the selected plane; fails with `[need-chunks]` and a
    /// list of the parts of files to read first.
    pub fn region(
        &mut self,
        options_json: &str,
        parts_json: &str,
        blob: &[u8],
    ) -> Result<DecodedArray, JsValue> {
        self.inner
            .region(options_json, parts_json, blob)
            .map(Into::into)
            .map_err(js_error)
    }
}

/// Persistent NumPy source: index once, inflate the active member once.
#[wasm_bindgen]
pub struct NumpyDataset {
    inner: core::NumpyDataset,
}
#[wasm_bindgen]
impl NumpyDataset {
    #[wasm_bindgen(constructor)]
    pub fn new(data: Vec<u8>) -> Result<NumpyDataset, JsValue> {
        Ok(Self {
            inner: core::NumpyDataset::new(data).map_err(js_error)?,
        })
    }
    pub fn decode(&mut self, options_json: &str) -> Result<DecodedArray, JsValue> {
        self.inner
            .decode(options_json)
            .map(Into::into)
            .map_err(js_error)
    }
}

#[wasm_bindgen]
pub fn decode_numpy_selected(data: Vec<u8>, options_json: &str) -> Result<DecodedArray, JsValue> {
    core::NumpyDataset::new(data)
        .and_then(|mut dataset| dataset.decode(options_json))
        .map(Into::into)
        .map_err(js_error)
}

/// Swap byte order in a bounded chunk of TIFF or NetPBM samples.
#[wasm_bindgen]
pub fn swap_sample_bytes(data: &mut [u8], width: usize) {
    core::swap_sample_bytes(data, width);
}
