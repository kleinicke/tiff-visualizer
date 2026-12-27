#!/usr/bin/env python3
"""Write the tile-compressed FITS fixtures in test-samples/scientific.

Needs astropy. Each compressed file has an uncompressed reference so a decode
can be compared sample for sample:

- synthetic-gradient-rice.fits.fz: synthetic-gradient.fits (16-bit with
  BSCALE/BZERO) under RICE_1, one row per tile.
- synthetic-float-gzip2.fits.fz: a float32 image stored losslessly with
  GZIP_2 in 16 x 8 tiles; its reference is synthetic-float.fits.
- synthetic-float-dither.fits.fz: the same float32 image quantized with
  SUBTRACTIVE_DITHER_1 under RICE_1 (lossy, so it is compared with the values
  astropy decodes, recorded in synthetic-float-dither.expected.txt).
- synthetic-gradient-hcompress.fits.fz: synthetic-gradient.fits under
  lossless HCOMPRESS_1 in 16 x 12 tiles.
- synthetic-hcompress-smooth.fits.fz: a signed int32 image under lossy
  HCOMPRESS_1 (SCALE 3, SMOOTH) in 20 x 16 tiles, compared with astropy's
  decode in synthetic-hcompress-smooth.expected.txt.
- synthetic-mask-plio.fits.fz: an integer mask with runs, single pixels and
  values above 4095 under PLIO_1; expected values in
  synthetic-mask-plio.expected.txt.
- synthetic-cube-rice.fits.fz: synthetic-cube.fits (a 24 x 20 x 5 int16
  cube) under RICE_1 in 16 x 10 x 2 tiles, so planes share tiles.
- synthetic-cube-dither.fits.fz: a 16 x 12 x 4 float32 cube quantized with
  SUBTRACTIVE_DITHER_1 in tiles three planes deep; astropy's decode is
  synthetic-cube-dither-decompressed.fits.
- synthetic-ramp-rice-float.fits.fz: a 40 x 24 float32 ramp (each row
  1 to 40) under RICE_1 with quantize_level 0, in 40 x 12 tiles. astropy
  stores such integer-valued floats as Rice integers without ZSCALE, and
  each row start is a jump whose unary code runs past 32 zero bits.
"""
import warnings
from pathlib import Path

import numpy as np
from astropy.io import fits

warnings.filterwarnings("ignore")
OUT = Path(__file__).resolve().parent.parent / "test-samples" / "scientific"


def compressed(data, header=None, **options):
    hdu = fits.CompImageHDU(data, **options)
    # Set after construction: given to the constructor with raw integers,
    # astropy drops BSCALE/BZERO instead of storing them.
    for key, value in (header or {}).items():
        hdu.header[key] = value
    return fits.HDUList([fits.PrimaryHDU(), hdu])


def main():
    with fits.open(OUT / "synthetic-gradient.fits", do_not_scale_image_data=True) as source:
        raw = source[0].data.copy()
        header = fits.Header()
        for key in ("BSCALE", "BZERO", "BUNIT", "OBJECT"):
            if key in source[0].header:
                header[key] = source[0].header[key]
    hdus = compressed(raw, header, compression_type="RICE_1")
    hdus.writeto(OUT / "synthetic-gradient-rice.fits.fz", overwrite=True, checksum=False)

    y, x = np.mgrid[0:24, 0:40]
    rng = np.random.default_rng(2026)
    image = (np.sin(x / 6.0) * np.cos(y / 5.0) * 100 + rng.normal(0, 0.5, x.shape)).astype(np.float32)
    image[5, 7] = np.nan
    fits.PrimaryHDU(image).writeto(OUT / "synthetic-float.fits", overwrite=True)
    compressed(image, compression_type="GZIP_2", quantize_level=0, tile_shape=(8, 16)).writeto(
        OUT / "synthetic-float-gzip2.fits.fz", overwrite=True)
    path = OUT / "synthetic-float-dither.fits.fz"
    compressed(image, compression_type="RICE_1", quantize_method=1, dither_seed=42).writeto(
        path, overwrite=True)
    decoded = fits.getdata(path, 1)
    # Bottom row first, as FITS stores rows; 'nan' for nulls.
    values = " ".join("nan" if np.isnan(v) else repr(float(v)) for v in decoded.ravel())
    (OUT / "synthetic-float-dither.expected.txt").write_text(values + "\n")

    compressed(raw, header, compression_type="HCOMPRESS_1", tile_shape=(12, 16)).writeto(
        OUT / "synthetic-gradient-hcompress.fits.fz", overwrite=True, checksum=False)

    y, x = np.mgrid[0:30, 50:0:-1]
    signed = (400 * np.sin(x / 7.0) + 300 * np.cos(y / 4.0) + rng.normal(0, 9, x.shape) - 200)
    write_expected(
        "synthetic-hcompress-smooth",
        compressed(signed.astype(np.int32), compression_type="HCOMPRESS_1",
                   hcomp_scale=3, hcomp_smooth=True, tile_shape=(16, 20)))

    mask = np.zeros((21, 45), np.int32)
    mask[3:9, 4:30] = 5
    mask[12, :] = 9000
    mask[15:20, 40:45] = 70000
    mask[0, 0] = 1
    mask[20, 44] = 4096
    write_expected("synthetic-mask-plio", compressed(mask, compression_type="PLIO_1"))
    write_cubes()

    ramp = np.tile(np.arange(1, 41, dtype=np.float32), (24, 1))
    compressed(ramp, compression_type="RICE_1", quantize_level=0, tile_shape=(12, 40)).writeto(
        OUT / "synthetic-ramp-rice-float.fits.fz", overwrite=True)


def write_cubes():
    rng = np.random.default_rng(7)
    planes = np.arange(5)[:, None, None] * 5000
    cube = (rng.integers(0, 3000, size=(5, 20, 24)) + planes).astype(np.int16)
    fits.PrimaryHDU(cube).writeto(OUT / "synthetic-cube.fits", overwrite=True)
    compressed(cube, compression_type="RICE_1", tile_shape=(2, 10, 16)).writeto(
        OUT / "synthetic-cube-rice.fits.fz", overwrite=True)
    floats = rng.normal(100, 10, size=(4, 12, 16)).astype(np.float32)
    path = OUT / "synthetic-cube-dither.fits.fz"
    compressed(floats, compression_type="RICE_1", tile_shape=(3, 12, 16), quantize_level=8,
               quantize_method=1, dither_seed=3).writeto(path, overwrite=True)
    decoded = fits.getdata(path, 1).astype(np.float32)
    fits.PrimaryHDU(decoded).writeto(OUT / "synthetic-cube-dither-decompressed.fits", overwrite=True)


def write_expected(name, hdus):
    path = OUT / f"{name}.fits.fz"
    hdus.writeto(path, overwrite=True, checksum=False)
    decoded = fits.getdata(path, 1)
    # Bottom row first, as FITS stores rows.
    (OUT / f"{name}.expected.txt").write_text(" ".join(str(int(v)) for v in decoded.ravel()) + "\n")


if __name__ == "__main__":
    main()
