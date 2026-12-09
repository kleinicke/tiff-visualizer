#!/usr/bin/env -S uv run --quiet --with pillow --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow"]
# ///
"""Write the tiled CCITT fax fixtures.

TIFF 6.0 allows CCITT compression (2, 3 and 4) in a tiled layout: every tile
is its own fax stream, `TileWidth` pels wide and `TileLength` rows tall, and
the edge tiles are encoded at full tile size with padding past the image.
Scanners and document pipelines write this shape, and the decoder once read
only `StripOffsets` for CCITT, so these files failed with "missing
StripOffsets".

Pillow writes the bilevel reference as an uncompressed strip TIFF; libtiff's
`tiffcp` re-encodes it as 256x256 tiles. The image is 600x340, so the tile grid
is 3x2 and the right and bottom edge tiles are only partly inside the image.
The drawing crosses every tile boundary, so a misplaced or uncropped tile
shows up as a pixel mismatch against the reference.

    ccitt_tiled_ref.tif       uncompressed, BlackIsZero, one strip
    ccitt_tiled_g4.tif        Group 4 (compression 4), 256x256 tiles
    ccitt_tiled_g3_2d.tif     Group 3 2D (compression 3, T4Options = 1)
    ccitt_tiled_g4_lsb.tif    Group 4 with FillOrder = 2 (LSB first)
    ccitt_tiled_g3_1d_miniswhite.tif
                              Group 3 1D (compression 3, T4Options = 0),
                              WhiteIsZero
    ccitt_tiled_g3_{1d,2d}_fill.tif, ccitt_strips_g3_{1d,2d}_fill.tif
                              Group 3 with fill bits (T4Options bit 2)

Usage (needs `tiffcp` on PATH):
    pixi exec -s libtiff -s pillow -s python -- python scripts/make-ccitt-tiled-testdata.py [OUTPUT_DIR]

Defaults to ../test-samples relative to this script.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

WIDTH, HEIGHT = 600, 340
TILE = 256
MINISWHITE = "ccitt_tiled_g3_1d_miniswhite.tif"


def draw_reference() -> Image.Image:
    """A deterministic bilevel drawing that crosses every tile boundary."""
    img = Image.new("1", (WIDTH, HEIGHT), 0)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, WIDTH - 1, HEIGHT - 1], outline=1, width=3)
    d.line([0, 0, WIDTH - 1, HEIGHT - 1], fill=1, width=5)
    d.line([0, HEIGHT - 1, WIDTH - 1, 0], fill=1, width=2)
    d.ellipse([200, 90, 420, 300], outline=1, width=7)
    for i in range(0, WIDTH, 23):
        d.line([i, 250, i + 11, 330], fill=1, width=1)
    # Fine checker over the corner where four tiles meet.
    for y in range(230, 290):
        for x in range(230, 290):
            if (x // 3 + y // 3) % 2 == 0:
                img.putpixel((x, y), 1)
    # Content inside the right and bottom edge tiles' visible parts.
    d.rectangle([540, 270, 595, 335], fill=1)
    d.text((520, 20), "EDGE", fill=1)
    d.text((20, 300), "tiled CCITT", fill=1)
    return img


def main() -> None:
    out_dir = (
        Path(sys.argv[1])
        if len(sys.argv) > 1
        else Path(__file__).resolve().parent.parent / "test-samples"
    )
    out_dir.mkdir(parents=True, exist_ok=True)

    reference = out_dir / "ccitt_tiled_ref.tif"
    draw_reference().save(reference, compression="raw")

    variants = {
        "ccitt_tiled_g4.tif": ["-c", "g4"],
        "ccitt_tiled_g3_2d.tif": ["-c", "g3:2d"],
        "ccitt_tiled_g4_lsb.tif": ["-c", "g4", "-f", "lsb2msb"],
        # T4Options bit 2: zero fill before each EOL, as fax software writes.
        "ccitt_tiled_g3_1d_fill.tif": ["-c", "g3:1d:fill"],
        "ccitt_tiled_g3_2d_fill.tif": ["-c", "g3:2d:fill"],
    }
    tiling = ["-t", "-w", str(TILE), "-l", str(TILE)]
    for name, args in variants.items():
        subprocess.run(["tiffcp", *args, *tiling, str(reference), str(out_dir / name)], check=True)

    # WhiteIsZero, the photometric most fax writers use: store inverted
    # samples under PhotometricInterpretation 0 so the displayed image stays
    # the same as the reference.
    with tempfile.TemporaryDirectory() as tmp:
        inverted = Path(tmp) / "miniswhite.tif"
        # ImageChops.invert does not flip mode "1" images, so go through "L".
        flipped = ImageOps.invert(draw_reference().convert("L"))
        flipped.convert("1", dither=Image.Dither.NONE).save(inverted, compression="raw")
        patch_photometric(inverted, 0)
        subprocess.run(
            ["tiffcp", "-c", "g3:1d", *tiling, str(inverted), str(out_dir / MINISWHITE)],
            check=True,
        )
    strip_variants = {
        "ccitt_strips_g3_1d_fill.tif": ["-c", "g3:1d:fill"],
        "ccitt_strips_g3_2d_fill.tif": ["-c", "g3:2d:fill"],
    }
    for name, args in strip_variants.items():
        subprocess.run(["tiffcp", *args, "-r", "64", str(reference), str(out_dir / name)], check=True)

    for name in [reference.name, *variants, *strip_variants, MINISWHITE]:
        print(out_dir / name)


def patch_photometric(path: Path, value: int) -> None:
    """Rewrite tag 262 in a little-endian classic TIFF's first IFD."""
    data = bytearray(path.read_bytes())
    assert data[:4] == b"II*\x00", "expected a little-endian classic TIFF"
    ifd = int.from_bytes(data[4:8], "little")
    count = int.from_bytes(data[ifd : ifd + 2], "little")
    for i in range(count):
        entry = ifd + 2 + i * 12
        if int.from_bytes(data[entry : entry + 2], "little") == 262:
            data[entry + 8 : entry + 10] = value.to_bytes(2, "little")
            path.write_bytes(bytes(data))
            return
    raise ValueError("no PhotometricInterpretation tag")


if __name__ == "__main__":
    main()
