mod arithmetic_decoder;
pub(crate) mod arithmetic_encoder;
mod bitplane;
pub(crate) mod bitplane_encode;
mod build;
mod codestream;
pub(crate) mod codestream_write;
mod decode;
pub(crate) mod encode;
pub(crate) mod fdwt;
pub(crate) mod forward_mct;
mod ht_block_decode;
mod ht_block_encode;
mod ht_encode_tables;
mod ht_tables;
mod idwt;
mod mct;
pub(crate) mod packet_encode;
mod progression;
pub(crate) mod quantize;
mod rect;
mod segment;
mod tag_tree;
pub(crate) mod tag_tree_encode;
mod tile;

use super::jp2::colr::{ColorSpace, ColorSpecificationBox, EnumeratedColorspace};
use super::jp2::ImageBoxes;
use crate::error::{bail, FormatError, MarkerError, Result};
use crate::j2c::codestream::markers;
use crate::reader::BitReader;
use crate::{resolve_alpha_and_color_space, DecodeSettings, Image};

use crate::math::{SimdBuffer, SIMD_WIDTH};
pub(crate) use codestream::Header;
pub(crate) use decode::decode;
pub(crate) use decode::CodeBlockSplit;
pub use decode::DecoderContext;

pub(crate) struct ParsedCodestream<'a> {
    pub(crate) header: Header<'a>,
    pub(crate) data: &'a [u8],
}

#[derive(Debug, Clone)]
pub(crate) struct ComponentData {
    pub(crate) container: SimdBuffer<{ SIMD_WIDTH }>,
    pub(crate) bit_depth: u8,
}

pub(crate) fn parse<'a>(stream: &'a [u8], settings: &DecodeSettings) -> Result<Image<'a>> {
    let parsed_codestream = parse_raw(stream, settings)?;
    let header = &parsed_codestream.header;
    let mut boxes = ImageBoxes::default();

    // If we are just decoding a raw codestream, we assume greyscale or
    // RGB. Five or more components (an EXR chunk's channels, a multispectral
    // TIFF tile) have no colour space: they stay `Unknown`, one channel per
    // component, instead of failing the RGB channel-count check.
    let cs = match header.component_infos.len() {
        0..3 => Some(ColorSpace::Enumerated(EnumeratedColorspace::Greyscale)),
        3 | 4 => Some(ColorSpace::Enumerated(EnumeratedColorspace::Srgb)),
        _ => None,
    };

    boxes.color_specification = cs.map(|color_space| ColorSpecificationBox { color_space });

    let (color_space, has_alpha) =
        resolve_alpha_and_color_space(&boxes, &parsed_codestream.header, settings)?;
    Ok(Image {
        codestream: parsed_codestream.data,
        header: parsed_codestream.header,
        boxes,
        settings: *settings,
        color_space,
        has_alpha,
    })
}

pub(crate) fn parse_raw<'a>(
    stream: &'a [u8],
    settings: &DecodeSettings,
) -> Result<ParsedCodestream<'a>> {
    let mut reader = BitReader::new(stream);

    let marker = reader.read_marker()?;
    if marker != markers::SOC {
        bail!(MarkerError::Expected("SOC"));
    }

    let header = codestream::read_header(&mut reader, settings)?;
    let code_stream_data = reader.tail().ok_or(FormatError::MissingCodestream)?;

    Ok(ParsedCodestream {
        header,
        data: code_stream_data,
    })
}
