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


if __name__ == '__main__':
    main()
