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
    rgb_1bit()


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


def rgb_1bit():
    """1-bit RGB, contiguous strips, tiles and planar: each sample is 0 or 1
    (pixel (x, y) has red x & 1, green y & 1, blue (x + y) // 2 & 1)."""
    import numpy as np
    import tifffile
    y, x = np.mgrid[0:19, 0:37]
    data = np.stack([x & 1, y & 1, (x + y) // 2 & 1], axis=-1).astype(np.uint8)
    kw = dict(bitspersample=1, photometric='rgb')
    tifffile.imwrite(OUT / 'rgb_1bit_strips.tif', data, rowsperstrip=4, **kw)
    tifffile.imwrite(OUT / 'rgb_1bit_tiles.tif', data, tile=(16, 16), **kw)
    tifffile.imwrite(OUT / 'rgb_1bit_planar.tif', np.ascontiguousarray(data.transpose(2, 0, 1)),
                     planarconfig='separate', rowsperstrip=4, **kw)


if __name__ == '__main__':
    main()
