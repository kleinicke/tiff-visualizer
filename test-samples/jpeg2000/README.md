# JPEG 2000 variants

Small files with structure the ordinary samples do not have. Written with
OpenJPEG 2.5.4, Pillow (`pil_*`) and OpenJPH (`ht_*`); where no encoder writes a
variant (`ppt_*`, `ppm_*`, `plm`, `poc_main`, `roi_maxshift`, `mct_not_in_tile0`,
`tile_97_in_53`, `coc_*`) the packets of an OpenJPEG file were rearranged, and
OpenJPEG decodes the result.

`expected.json` holds the SHA-256 of the decoded samples as little-endian int32,
interleaved. They were compared with OpenJPEG's when they were recorded: equal
for lossless files, within 1 for `ht_lossy_g_0.01` and `tile_97_in_53`, and equal
to a floating-point conversion of OpenJPEG's samples for the YCbCr and CMYK
files. `trunc_tiles_60` differs in the missing tiles, which are mid-gray here and
black there. Checked by `test/jpeg2000-variants-test.mjs`.

The `geo_*.jp2` files are written by GDAL 3 (rasterio): `geo_utm` with a GeoJP2
box, the others with GMLJP2 only, one in degrees and one in a system that puts
the northing first. Checked in `jpeg2000_boxes.rs`.

The `tiff_*.tif` files hold one JPEG 2000 strip each that differs from what the
TIFF tags declare: a fourth component, a block wider than the image, 16-bit
samples in an 8-bit file, YCbCr under Aperio's compression 33003 with an RGB
photometric tag, and RGB (the codestream's own transform) under a YCbCr tag.
