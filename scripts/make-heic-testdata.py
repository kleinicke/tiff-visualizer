"""Write the small HEIC fixtures in test-samples/ (needs `pip install pillow-heif`).

Every file shows the same picture: four coloured corners on a gradient, so a
wrong tile order, turn or mirror is visible in any corner. The grid files are
assembled here because encoders do not write small ones; phones store photos
the same way, as a grid of HEVC tiles.
"""
import io
import struct
import sys
from pathlib import Path

import numpy as np
import pillow_heif
from PIL import Image

pillow_heif.register_heif_opener()
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent / 'test-samples')
TILE = 128
W, H = 300, 200


def picture():
    y, x = np.mgrid[0:H, 0:W]
    a = np.zeros((H, W, 3), np.uint8)
    a[..., 0], a[..., 1], a[..., 2] = x * 255 // (W - 1), y * 255 // (H - 1), 128
    a[:64, :96], a[:64, -96:] = (230, 30, 30), (30, 200, 40)
    a[-64:, :96], a[-64:, -96:] = (30, 60, 230), (240, 220, 40)
    return a


def box(kind, *parts):
    body = b''.join(parts)
    return struct.pack('>I', len(body) + 8) + kind + body


def full(kind, version, *parts):
    return box(kind, bytes([version, 0, 0, 0]), *parts)


def encode(pixels, mode='RGB'):
    out = io.BytesIO()
    Image.fromarray(pixels, mode).save(out, 'HEIF', quality=95)
    return out.getvalue()


def hevc_parts(heic):
    """The configuration record and the picture data of a one-picture file."""
    at = heic.index(b'hvcC')
    config = heic[at + 4:at - 4 + struct.unpack('>I', heic[at - 4:at])[0]]
    at = heic.rindex(b'mdat')
    return config, heic[at + 4:at - 4 + struct.unpack('>I', heic[at - 4:at])[0]]


def grid(pixels, *transforms):
    rows, columns = -(-H // TILE), -(-W // TILE)
    padded = np.pad(pixels, ((0, rows * TILE - H), (0, columns * TILE - W), (0, 0)), 'edge')
    tiles = [hevc_parts(encode(padded[r * TILE:(r + 1) * TILE, c * TILE:(c + 1) * TILE].copy()))
             for r in range(rows) for c in range(columns)]
    assert len({config for config, _ in tiles}) == 1, 'tiles need one decoder setup'
    data = [bytes([0, 0, rows - 1, columns - 1]) + struct.pack('>HH', W, H)] + [tile for _, tile in tiles]
    count = len(data)
    infe = lambda i, kind: full(b'infe', 2, struct.pack('>HH', i, 0), kind, b'\0')
    items = b''.join(infe(i + 1, b'grid' if i == 0 else b'hvc1') for i in range(count))
    nclx = box(b'colr', b'nclx', struct.pack('>HHHB', 1, 13, 6, 0x80))
    properties = [full(b'ispe', 0, struct.pack('>II', W, H)), full(b'ispe', 0, struct.pack('>II', TILE, TILE)),
                  box(b'hvcC', tiles[0][0]), nclx, *transforms]
    own = [1, 4] + [5 + i for i in range(len(transforms))]
    ipma = struct.pack('>I', count) + struct.pack('>HB', 1, len(own)) + bytes(own)
    ipma += b''.join(struct.pack('>HB', i + 2, 3) + bytes([2, 0x83, 4]) for i in range(count - 1))

    def head(start):
        iloc, offset = struct.pack('>BBH', 0x44, 0, count), start
        for i, blob in enumerate(data):
            iloc += struct.pack('>HHHII', i + 1, 0, 1, offset, len(blob))
            offset += len(blob)
        meta = full(b'meta', 0,
                    full(b'hdlr', 0, b'\0' * 4, b'pict', b'\0' * 13), full(b'pitm', 0, struct.pack('>H', 1)),
                    full(b'iinf', 0, struct.pack('>H', count), items),
                    full(b'iref', 0, box(b'dimg', struct.pack(f'>HH{count - 1}H', 1, count - 1, *range(2, count + 1)))),
                    box(b'iprp', box(b'ipco', *properties), full(b'ipma', 0, ipma)), full(b'iloc', 0, iloc))
        return box(b'ftyp', b'heic', b'\0' * 4, b'mif1heic') + meta

    return head(len(head(0)) + 8) + box(b'mdat', *data)


base = picture()
yy, xx = np.mgrid[0:H, 0:W]
alpha = np.where((xx - W // 2) ** 2 + (yy - H // 2) ** 2 < 80 ** 2, 255, 90).astype(np.uint8)
files = {
    'heic_single.heic': encode(base),
    'heic_alpha.heic': encode(np.dstack([base, alpha]), 'RGBA'),
    'heic_grid.heic': grid(base),
    # Turned a quarter anticlockwise, as a phone held upright stores it, then mirrored.
    'heic_grid_rotated.heic': grid(base, box(b'irot', b'\x01')),
    'heic_grid_rotated_mirrored.heic': grid(base, box(b'irot', b'\x03'), box(b'imir', b'\x00')),
    'heic_grid_cropped.heic': grid(base, box(b'clap', struct.pack('>8i', 200, 1, 100, 1, -50, 1, 50, 1))),
}
Image.fromarray(base).save(OUT / 'heic_reference.png', optimize=True)
for name, content in files.items():
    (OUT / name).write_bytes(content)
    shown = Image.open(io.BytesIO(content))
    print(name, len(content), shown.size, shown.mode, shown.getpixel((4, 4)), shown.getpixel((shown.width - 5, 4)))
