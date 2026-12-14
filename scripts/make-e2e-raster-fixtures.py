#!/usr/bin/env python3
"""Writes the browser-image and simple raster fixtures used by the format-matrix
end-to-end test (test/web/format-matrix.spec.ts) into test-samples/e2e/.

Every file carries the same asymmetric 64x40 pattern so a flipped, transposed or
channel-swapped render changes the golden thumbnail. Requires Pillow with WebP
and AVIF support. The layered and NIfTI fixtures come from
scripts/make-e2e-layered-fixtures.mjs.
"""
from pathlib import Path

from PIL import Image

OUT = Path(__file__).resolve().parent.parent / 'test-samples' / 'e2e'
W, H = 64, 40


def pattern(alpha=False):
    image = Image.new('RGBA' if alpha else 'RGB', (W, H))
    pixels = image.load()
    for y in range(H):
        for x in range(W):
            r = x * 4
            g = y * 6
            b = 200 if ((x // 8) + (y // 8)) % 2 else 40
            if x < 8 and y < 8:  # Top-left marker reveals flips.
                r, g, b = 255, 255, 255
            pixel = (r, g, b, 255 - x * 2) if alpha else (r, g, b)
            pixels[x, y] = pixel
    return image


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    rgb = pattern()
    rgba = pattern(alpha=True)
    rgb.save(OUT / 'pattern.jpg', quality=95, subsampling=0)
    rgb.save(OUT / 'pattern.webp', lossless=True)
    rgb.save(OUT / 'pattern.avif', quality=100)
    rgb.save(OUT / 'pattern.bmp')
    rgba.save(OUT / 'pattern_rgba.tga', rle=True)
    rgb.save(OUT / 'pattern.sgi')
    rgb.save(OUT / 'pattern.ico', sizes=[(W, H)], bitmap_format='bmp')
    geotiff_nodata()


def geotiff_nodata():
    """A float32 GeoTIFF with a GDAL_NODATA block and one NaN: statistics,
    histogram and rendering must all leave both out (needs numpy, tifffile)."""
    import numpy as np
    import tifffile
    y, x = np.mgrid[0:24, 0:32].astype(np.float32)
    data = (x * 0.5 + y * 0.25 - 3).astype(np.float32)
    data[2:6, 3:9] = -9999
    data[10, 10] = np.nan
    tifffile.imwrite(OUT / 'geotiff_nodata_f32.tif', data,
                     extratags=[(42113, 's', 0, '-9999', False)])


if __name__ == '__main__':
    main()
