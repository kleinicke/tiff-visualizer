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


if __name__ == "__main__":
    main()
