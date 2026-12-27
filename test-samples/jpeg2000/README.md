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
