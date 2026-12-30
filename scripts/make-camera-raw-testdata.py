"""Writes test-samples/camera_raw.dng: a camera raw photo as cameras store it.

The sensor sees four fields (red, green, blue, yellow) through a GRBG mosaic of
a made-up camera. A finished JPEG of the same scene lies beside the values, in
another size so that tests can tell the two apart. The camera was held upright:
both are stored lying on their side. Needs numpy and Pillow.
"""
import io
import struct
import sys

import numpy as np
from PIL import Image

WIDTH, HEIGHT = 288, 192
BLACK, WHITE = 512, 16383
NEUTRAL = (0.5, 1.0, 0.625)
# XYZ (D65) to camera; the camera sees linear sRGB, so this is sRGB's own matrix.
MATRIX = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252]
FIELDS = np.array([[[0.8, 0.02, 0.02], [0.02, 0.6, 0.02]], [[0.02, 0.05, 0.8], [0.8, 0.7, 0.02]]])


def entry(tag, kind, values):
    code, size = {"byte": ("B", 1), "ascii": ("B", 2), "short": ("H", 3), "long": ("I", 4), "rational": ("II", 5), "srational": ("ii", 10)}[kind]
    if kind.endswith("rational"):
        values = [part for value in values for part in (round(value * 10_000_000), 10_000_000)]
        return tag, size, len(values) // 2, struct.pack(f"<{len(values)}{code[0]}", *values)
    return tag, size, len(values), struct.pack(f"<{len(values)}{code}", *values)


def text(value):
    return (value + "\0").encode()


def directory(entries, at):
    """One IFD with the values that do not fit into it behind it."""
    entries = sorted(entries)
    data_at = at + 2 + 12 * len(entries) + 4
    head, data = struct.pack("<H", len(entries)), b""
    for tag, kind, count, value in entries:
        head += struct.pack("<HHI", tag, kind, count)
        if len(value) <= 4:
            head += value.ljust(4, b"\0")
        else:
            head += struct.pack("<I", data_at + len(data))
            data += value + b"\0" * (len(value) % 2)
    return head + struct.pack("<I", 0) + data


def main(path):
    linear = FIELDS.repeat(HEIGHT // 2, 0).repeat(WIDTH // 2, 1)
    channel = np.array([[1, 0], [2, 1]])[np.arange(HEIGHT)[:, None] % 2, np.arange(WIDTH) % 2]
    seen = np.take_along_axis(linear * NEUTRAL, channel[..., None], 2)[..., 0]
    mosaic = np.round(BLACK + seen * (WHITE - BLACK)).astype("<u2").tobytes()

    srgb = np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - 0.055)
    jpeg = io.BytesIO()
    Image.fromarray(np.round(srgb * 255).astype("uint8")[::2, ::2]).save(jpeg, "JPEG", quality=95, subsampling=0)
    jpeg = jpeg.getvalue()

    strips = 4096
    first = [
        entry(254, "long", [1]), entry(256, "long", [WIDTH // 2]), entry(257, "long", [HEIGHT // 2]),
        entry(258, "short", [8, 8, 8]), entry(259, "short", [7]), entry(262, "short", [6]),
        entry(271, "ascii", text("Example")), entry(272, "ascii", text("Example Camera One")),
        entry(273, "long", [strips]), entry(274, "short", [6]), entry(277, "short", [3]),
        entry(278, "long", [HEIGHT // 2]), entry(279, "long", [len(jpeg)]),
        entry(330, "long", [2048]), entry(50706, "byte", [1, 4, 0, 0]),
        entry(50708, "ascii", text("Example Camera One")), entry(50721, "srational", MATRIX),
        entry(50728, "rational", NEUTRAL), entry(50778, "short", [21]),
    ]
    second = [
        entry(254, "long", [0]), entry(256, "long", [WIDTH]), entry(257, "long", [HEIGHT]),
        entry(258, "short", [16]), entry(259, "short", [1]), entry(262, "short", [32803]),
        entry(273, "long", [strips + 65536]), entry(277, "short", [1]), entry(278, "long", [HEIGHT]),
        entry(279, "long", [len(mosaic)]), entry(33421, "short", [2, 2]), entry(33422, "byte", [1, 0, 2, 1]),
        entry(50714, "short", [BLACK]), entry(50717, "short", [WHITE]),
    ]
    file = bytearray(strips + 65536)
    for at, part in [(0, struct.pack("<2sHI", b"II", 42, 8)), (8, directory(first, 8)), (2048, directory(second, 2048)), (strips, jpeg)]:
        file[at:at + len(part)] = part
    assert len(file) == strips + 65536
    with open(path, "wb") as out:
        out.write(file + mosaic)


main(sys.argv[1] if len(sys.argv) > 1 else "test-samples/camera_raw.dng")
