"""TIFF written and read back with tifffile/imagecodecs."""
import itertools
import struct

import imagecodecs
import numpy as np
import tifffile
from PIL import Image

from corpus import H, W, rng, samples, smooth

CODECS = {None: 1, 'lzw': 5, 'zlib': 8, 'packbits': 32773, 'zstd': 50000, 'lzma': 34925}
DTYPES = ['u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8', 'f2', 'f4', 'f8']

# What each codec's TIFF writer accepts, so that "not written" stays empty.
WRITABLE = {'jpeg2000': ['u1', 'u2', 'i2'], 'jpegxr': ['u1', 'u2', 'f4'], 'png': ['u1', 'u2'], 'jpegxl': ['u1', 'u2'], 'webp': ['u1']}


def encode(codec, data):
    return data if codec is None else getattr(imagecodecs, f'{codec}_encode')(data)


def tiff(width, height, strips, rows, tags, byteorder='<', tile=None):
    """One classic TIFF page from finished strips (or tiles of `tile` width and height) and `(tag, type, values)` entries, types 3, 4 and 7 only."""
    tags = sorted([(256, 4, [width]), (257, 4, [height]), *([] if any(tag[0] == 277 for tag in tags) else [(277, 3, [1])]),
                   *([(322, 4, [tile[0]]), (323, 4, [tile[1]])] if tile else [(278, 4, [rows])]),
                   (324 if tile else 273, 4, [0] * len(strips)), (325 if tile else 279, 4, [len(s) for s in strips]), *tags])
    at = 8 + 2 + 12 * len(tags) + 4
    size = {3: 2, 4: 4, 7: 1}
    kinds = {3: 'H', 4: 'I', 7: 'B'}
    extra = {}
    for tag, kind, values in tags:
        if size[kind] * len(values) > 4:
            extra[tag] = at
            at += size[kind] * len(values) + size[kind] * len(values) % 2
    offsets = [at + sum(len(s) for s in strips[:i]) for i in range(len(strips))]
    ifd, blocks = struct.pack(byteorder + 'H', len(tags)), b''
    for tag, kind, values in tags:
        values = offsets if tag in (273, 324) else values
        raw = struct.pack(f'{byteorder}{len(values)}{kinds[kind]}', *values)
        ifd += struct.pack(byteorder + 'HHI', tag, kind, len(values))
        ifd += struct.pack(byteorder + 'I', extra[tag]) if tag in extra else raw.ljust(4, b'\0')
        blocks += raw + b'\0' * (len(raw) % 2) if tag in extra else b''
    return (b'II*\0' if byteorder == '<' else b'MM\0*') + struct.pack(byteorder + 'I', 8) + ifd + b'\0' * 4 + blocks + b''.join(strips)


def make(c):
    def write(name, data, expected=None, tolerance=0, pages=None, **kw):
        with c.variant(name):
            tifffile.imwrite(c.path(name), data, metadata=None, **kw)
            with tifffile.TiffFile(c.path(name)) as f:
                for index in pages or [0]:
                    page = f.pages[index]
                    a = page.asarray() if expected is None else expected
                    if page.planarconfig == 2 and page.samplesperpixel > 1 and expected is None:
                        a = np.moveaxis(a, 0, -1)
                    c.add(name, a, tolerance=tolerance, options={'pageIndex': index} if pages else None,
                          label=f'{name}#{index}' if pages else None)

    # Every sample type, codec, predictor and layout, in both byte orders.
    for dt, n, codec, tiled, order in itertools.product(
            DTYPES, [1, 3], [None, 'zlib', 'lzw', 'zstd', 'packbits', 'lzma'], [False, True], '<>'):
        for predictor in [None, 2, 3] if codec in ('zlib', 'lzw', 'zstd') else [None]:
            if (predictor == 3) != (predictor is not None and dt[0] == 'f'):
                continue
            data = samples(dt, H, W, n) if n > 1 else samples(dt, H, W)
            write(f'{dt}-{n}ch-{codec or "raw"}-p{predictor or 1}-{"tile" if tiled else "strip"}-{"le" if order == "<" else "be"}.tif',
                  data, photometric='rgb' if n == 3 else 'minisblack', compression=codec, predictor=predictor,
                  byteorder=order, **(dict(tile=(16, 16)) if tiled else dict(rowsperstrip=10)))

    # Channel counts and what the extra ones are declared to be.
    for dt, n, codec, planar, tiled in itertools.product(['u1', 'u2', 'f4'], [2, 3, 4, 5], [None, 'zlib'], [1, 2], [False, True]):
        photometric = 'rgb' if n >= 3 else 'minisblack'
        extra = n - (3 if n >= 3 else 1)
        for kind in ['unspecified', 'unassalpha'] if extra else [None]:
            data = samples(dt, H, W, n, special=False)
            write(f'layout-{dt}-{n}ch-{kind or "plain"}-{codec or "raw"}-planar{planar}-{"tile" if tiled else "strip"}.tif',
                  data if planar == 1 else np.moveaxis(data, -1, 0), photometric=photometric, compression=codec,
                  predictor=2 if codec and dt != 'f4' else None, planarconfig=planar,
                  extrasamples=[kind] + ['unspecified'] * (extra - 1) if kind else None,
                  **(dict(tile=(16, 16)) if tiled else dict(rowsperstrip=10)))

    # Depths tifffile does not write compressed: packed samples and small palettes.
    def packed(name, data, bits, expected, codec=None, tags=(), photometric=1, byteorder='<'):
        with c.variant(name):
            rows = [imagecodecs.packints_encode(row.reshape(-1), bits) for row in data]
            strips = [encode(codec, b''.join(rows[y:y + 10])) for y in range(0, len(rows), 10)]
            c.path(name).write_bytes(tiff(data.shape[1], data.shape[0], strips, 10, [
                (258, 3, [bits]), (259, 3, [CODECS[codec]]), (262, 3, [photometric]), *tags], byteorder))
            c.add(name, expected)

    def readable(name, stored, photometric=1):
        """tifffile must agree on the stored samples before they count as the reference."""
        a = tifffile.imread(c.path(name))
        assert np.array_equal(a, stored), f'{name}: tifffile reads other samples'

    for bits, codec, order in itertools.product([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 20, 24, 28, 31], CODECS, '<>'):
        dt = 'u1' if bits <= 8 else 'u2' if bits <= 16 else 'u4'
        if bits == 24 and order == '<':
            continue  # packints writes the bits of a sample from the highest down, which whole bytes only are in 'MM' files.
        data = rng(f'bits{bits}').integers(0, 1 << bits, (H, W)).astype(dt)
        name = f'gray{bits}-{codec or "raw"}-{"le" if order == "<" else "be"}.tif'
        # The viewer shows bilevel images as black and white.
        packed(name, data, bits, data * 255 if bits == 1 else data, codec, byteorder=order)
        with c.variant(name + ' read back'):
            readable(name, data)
        # Reversed bit order, as fax hardware writes it.
        reverse = bytes(int(f'{byte:08b}'[::-1], 2) for byte in range(256))
        if codec in (None, 'zlib'):
            with c.variant('fill2-' + name):
                strips = [encode(codec, b''.join(imagecodecs.packints_encode(row, bits) for row in data[y:y + 10])).translate(reverse)
                          for y in range(0, H, 10)]
                c.path('fill2-' + name).write_bytes(tiff(W, H, strips, 10, [
                    (258, 3, [bits]), (259, 3, [CODECS[codec]]), (262, 3, [1]), (266, 3, [2])], order))
                c.add('fill2-' + name, data * 255 if bits == 1 else data)
    for bits, codec in itertools.product([1, 2, 4, 8], CODECS):
        data = rng(f'index{bits}').integers(0, 1 << bits, (H, W)).astype('u1')
        colormap = rng(f'palette{bits}').integers(0, 65536, (3, 1 << bits)).astype('u2')
        packed(f'palette{bits}-{codec or "raw"}.tif', data, bits, np.moveaxis(colormap[:, data] >> 8, 0, -1).astype('u1'),
               codec, [(320, 3, colormap.reshape(-1).tolist())], 3)
    colormap = rng('palette').integers(0, 65536, (3, 256)).astype('u2')
    for codec, tiled in itertools.product([None, 'zlib', 'lzw', 'zstd'], [False, True]):
        data = samples('u1', H, W)
        write(f'palette-{codec or "raw"}-{"tile" if tiled else "strip"}.tif', data, expected=np.moveaxis(colormap[:, data] >> 8, 0, -1).astype('u1'),
              photometric='palette', colormap=colormap, compression=codec, **(dict(tile=(16, 16)) if tiled else {}))

    # Bilevel fax codecs, written by libtiff through Pillow.
    for codec in ['group3', 'group4', 'tiff_lzw', 'tiff_adobe_deflate', 'packbits', 'raw']:
        with c.variant(f'bilevel-{codec}.tif'):
            y, x = np.mgrid[0:H, 0:W]
            data = (x // 5 + y // 3) % 2 == 0
            Image.fromarray(data).save(c.path(f'bilevel-{codec}.tif'), compression=codec)
            c.add(f'bilevel-{codec}.tif', np.asarray(Image.open(c.path(f'bilevel-{codec}.tif'))).astype('u1') * 255)

    # Orientation is applied: row 0 is the top of the scene.
    data = samples('u1', H, W, 3)
    turned = {1: data, 2: data[:, ::-1], 3: data[::-1, ::-1], 4: data[::-1], 5: data.swapaxes(0, 1),
              6: data[::-1].swapaxes(0, 1), 7: data[::-1, ::-1].swapaxes(0, 1), 8: data[:, ::-1].swapaxes(0, 1)}
    for orientation, expected in turned.items():
        for codec in (None, 'zlib'):
            write(f'orientation{orientation}-{codec or "raw"}.tif', data, expected=expected, photometric='rgb', compression=codec,
                  rowsperstrip=10, extratags=[(274, 'H', 1, orientation, True)])

    # Codecs from the heavy module, at settings that keep every sample.
    for dt, codec, n in itertools.product(['u1', 'u2', 'i2', 'f4'], ['lerc', 'jpeg2000', 'jpegxr', 'png', 'jpegxl', 'webp'], [1, 3]):
        args = dict(jpeg2000=dict(level=0, reversible=True), jpegxr=dict(level=1.0), jpegxl=dict(lossless=True), webp=dict(lossless=True)).get(codec)
        if dt not in WRITABLE.get(codec, DTYPES) or (codec == 'webp' and n == 1):
            continue
        data = samples(dt, 32, 48, n, special=False) if n > 1 else samples(dt, 32, 48, special=False)
        write(f'{codec}-{dt}-{n}ch.tif', data, photometric='rgb' if n == 3 else 'minisblack', compression=codec,
              compressionargs=args, tile=(16, 16))
    for n in (1, 3):
        data = smooth('u1', 32, 48, n) if n > 1 else smooth('u1', 32, 48)
        write(f'jpeg-{n}ch.tif', data, photometric='rgb' if n == 3 else 'minisblack', compression='jpeg',
              compressionargs=dict(level=90), tile=(16, 16), tolerance=2)

    # JPEG blocks of more than 8 bits: lossless as DNG and scanners write it, 12-bit lossy as GDAL's NBITS=12.
    def deep_jpeg(name, data, bits, coded_bits, order='<', fold=1, lossy=False, tiled=False, photometric=None, tables=False):
        """`fold`: the frame is that much narrower, with that many times the components, as in a DNG mosaic."""
        with c.variant(name):
            data = data.astype('u2')
            n = data.shape[2] if data.ndim == 3 else 1
            photometric = photometric or (2 if n == 3 else 1)

            def encoded(block):
                block = np.ascontiguousarray(block)
                if fold > 1:
                    block = block.reshape(block.shape[0], -1, fold)
                if lossy:
                    space = dict(colorspace='RGB', outcolorspace='YCbCr' if photometric == 6 else 'RGB') if n == 3 else {}
                    return imagecodecs.jpeg8_encode(block, level=95, bitspersample=coded_bits, **space)
                return imagecodecs.jpeg8_encode(block, lossless=True, predictor=6, bitspersample=coded_bits)

            tags = [(258, 3, [bits] * n), (259, 3, [7]), (262, 3, [photometric]), (277, 3, [n])]
            if tiled:
                padded = np.pad(data, [(0, -data.shape[0] % 16), (0, -data.shape[1] % 32)] + [(0, 0)] * (data.ndim - 2), mode='edge')
                blocks = [encoded(padded[y:y + 16, x:x + 32]) for y in range(0, padded.shape[0], 16) for x in range(0, padded.shape[1], 32)]
                file = tiff(data.shape[1], data.shape[0], blocks, None, tags, order, tile=(32, 16))
            else:
                blocks = [encoded(data[y:y + 10]) for y in range(0, data.shape[0], 10)]
                stored = blocks
                if tables:
                    # The quantisation tables move from the blocks to the JPEGTables tag, as libtiff writes them.
                    stored, shared = [], b''
                    for block in blocks:
                        rest, shared, at = block[:2], b'', 2
                        while block[at + 1] != 0xda:
                            end = at + 2 + int.from_bytes(block[at + 2:at + 4], 'big')
                            if block[at + 1] == 0xdb:
                                shared += block[at:end]
                            else:
                                rest += block[at:end]
                            at = end
                        stored.append(rest + block[at:])
                    tags.append((347, 7, b'\xff\xd8' + shared + b'\xff\xd9'))
                file = tiff(data.shape[1], data.shape[0], stored, 10, tags, order)
            c.path(name).write_bytes(file)
            if lossy:
                # The coded blocks themselves are the reference: each is read by libjpeg-turbo.
                rows = [imagecodecs.jpeg8_decode(b, **(dict(outcolorspace='RGB') if n == 3 else {})) for b in blocks]
                data = np.concatenate(rows)
            c.add(name, data, tolerance=2 if lossy else 0)

    for (bits, coded), order, tiled in itertools.product([(16, 16), (16, 12), (12, 12), (14, 14)], '<>', [False, True]):
        for n in (1, 3):
            data = rng(f'deep-{bits}-{n}').integers(0, 1 << coded, (33, 46, n)[:3 if n > 1 else 2])
            deep_jpeg(f'jpeg-lossless-{coded}in{bits}-{n}ch-{"tiles" if tiled else "strips"}-{"le" if order == "<" else "be"}.tif', data, bits, coded, order, tiled=tiled)
        deep_jpeg(f'jpeg-lossless-{coded}in{bits}-mosaic-{"tiles" if tiled else "strips"}-{"le" if order == "<" else "be"}.tif',
                  rng('mosaic').integers(0, 1 << coded, (33, 46)), bits, coded, order, fold=2, tiled=tiled)
    for bits, n in itertools.product([12, 16], [1, 3]):
        y, x = np.mgrid[:33, :46]
        data = x * 60 + y * 30 if n == 1 else np.dstack([x * 60, y * 90, (x + y) * 40])
        deep_jpeg(f'jpeg-12bit-in{bits}-{n}ch.tif', data, bits, 12, lossy=True)
        deep_jpeg(f'jpeg-12bit-in{bits}-{n}ch-tables.tif', data, bits, 12, lossy=True, tables=True)
        if n == 3:
            deep_jpeg(f'jpeg-12bit-in{bits}-ycbcr.tif', data, bits, 12, lossy=True, photometric=6)

    # Containers: BigTIFF, several pages of different kinds, one-pixel images.
    for dt, order in itertools.product(['u1', 'u2', 'f4'], '<>'):
        write(f'big-{dt}-{"le" if order == "<" else "be"}.tif', samples(dt, H, W), bigtiff=True, byteorder=order, compression='zlib')
        write(f'stack-{dt}-{"le" if order == "<" else "be"}.tif', samples(dt, 4, H, W), photometric='minisblack', byteorder=order,
              compression='lzw', pages=[0, 1, 3])
    for shape in [(1, 1), (1, W), (H, 1)]:
        for codec in (None, 'zlib'):
            write(f'shape-{shape[0]}x{shape[1]}-{codec or "raw"}.tif', samples('u2', *shape, 1)[..., 0] if shape != (1, 1) else np.array([[513]], 'u2'), compression=codec)

    # MinIsWhite keeps its stored numbers; only the drawing is inverted.
    for dt in ('u1', 'u2'):
        write(f'miniswhite-{dt}.tif', samples(dt, H, W), photometric='miniswhite', compression='zlib')
