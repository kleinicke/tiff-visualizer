#!/usr/bin/env -S uv run --quiet --with numpy --with OpenEXR --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "OpenEXR>=3.4"]
# ///
"""Regenerate the EXR HTJ2K fixtures (OpenEXR 3.4+ compression 10 and 11).

Each HTJ2K file has an UNCOMPRESSED TWIN that OpenEXR wrote from the pixels it
read back from the HTJ2K file, so a decoder that matches the twin matches
OpenEXR's own decode. The half samples include NaN, infinities, negative zero
and the extremes of the range, which exercise the codestream's binary-complement
transform; a 32-bit file checks that the viewer refuses that case by name.

Usage:
    scripts/make-exr-htj2k-testdata.py [OUTPUT_DIR]
"""

import sys
from pathlib import Path

import numpy as np
import OpenEXR

out = Path(sys.argv[1] if len(sys.argv) > 1 else "test-samples")
rng = np.random.default_rng(34)


def tiles(size):
    description = OpenEXR.TileDescription()
    description.xSize = size
    description.ySize = size
    description.mode = OpenEXR.ONE_LEVEL
    return description


def half_channels(names, height, width):
    """Smooth enough for HTJ2K to compress (OpenEXR stores a chunk raw when it
    would not shrink), with a little noise and every special half value."""
    channels = {}
    rows, columns = np.mgrid[0:height, 0:width]
    for index, name in enumerate(names):
        values = np.sin(columns / (7 + index) + index) * np.cos(rows / 5) * 30 * (index + 1) - 5
        values = (values + rng.standard_normal((height, width)) * 0.05).astype(np.float16)
        spots = rng.choice(height * width, 6, replace=False)
        values.flat[spots] = [np.nan, np.inf, -np.inf, -0.0, 6e-8, -65504]
        channels[name] = values
    return channels


def write_pair(name, header, channels):
    compressed = out / f"exr_htj2k_{name}_ht.exr"
    with OpenEXR.File(header, channels) as image:
        image.write(str(compressed))
    with OpenEXR.File(str(compressed)) as image:
        back = {key: np.asarray(channel.pixels) for key, channel in image.channels().items()}
        header = dict(header, compression=OpenEXR.NO_COMPRESSION)
    with OpenEXR.File(header, back) as image:
        image.write(str(out / f"exr_htj2k_{name}_none.exr"))


# 40 rows of 32-line chunks: a full chunk and a short last one. Six channels:
# RGB through the codestream's colour transform, and more components than a
# colour space has.
write_pair(
    "scanline",
    {"compression": OpenEXR.HTJ2K32_COMPRESSION, "type": OpenEXR.scanlineimage},
    half_channels(["R", "G", "B", "A", "depth.Z", "N"], 40, 23),
)
# Edge tiles narrower and shorter than the tile size.
write_pair(
    "tiled",
    {"compression": OpenEXR.HTJ2K256_COMPRESSION, "type": OpenEXR.tiledimage, "tiles": tiles(32)},
    half_channels("RGB", 45, 50),
)
with OpenEXR.File(
    {"compression": OpenEXR.HTJ2K256_COMPRESSION, "type": OpenEXR.scanlineimage},
    {"Y": rng.standard_normal((4, 5)).astype(np.float32)},
) as image:
    image.write(str(out / "exr_htj2k_float_ht.exr"))
