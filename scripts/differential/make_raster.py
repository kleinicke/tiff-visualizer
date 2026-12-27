"""PBM, PGM, PPM, PAM, PFM, Radiance HDR, TGA, SGI and PNG."""
import itertools
import struct
import zlib

import imagecodecs
import netpbmfile
import numpy as np
from PIL import Image

from corpus import H, W, rng, samples, smooth


def make(c):
    def netpbm(name, data, maxval=None, decoder='ppm', expected=None, **kw):
        with c.variant(name):
            netpbmfile.imwrite(c.path(name), data, maxval=maxval, **kw)
            a = netpbmfile.imread(c.path(name))
            c.add(name, a if expected is None else expected, decoder=decoder)

    bits = samples('b1', H, W)
    for magic in ('P1', 'P4'):
        with c.variant(f'{magic}.pbm'):
            netpbmfile.imwrite(c.path(f'{magic}.pbm'), bits, magicnumber=magic, maxval=1)
            # A set bit is black; the viewer shows black as 0 and white as 255.
            c.add(f'{magic}.pbm', np.where(netpbmfile.imread(c.path(f'{magic}.pbm')) > 0, 0, 255).astype('u1'), decoder='ppm')
    for (magic, n), top in itertools.product([('P2', 1), ('P5', 1), ('P3', 3), ('P6', 3)], [1, 15, 200, 255, 256, 1023, 65535]):
        data = rng(f'{magic}{top}').integers(0, top, (H, W, n) if n > 1 else (H, W), endpoint=True).astype('u1' if top < 256 else 'u2')
        netpbm(f'{magic}-max{top}.{"pgm" if n == 1 else "ppm"}', data, top, magicnumber=magic)
    for n, dt in itertools.product([1, 2, 3, 4], ['u1', 'u2']):
        tuple_type = {1: 'GRAYSCALE', 2: 'GRAYSCALE_ALPHA', 3: 'RGB', 4: 'RGB_ALPHA'}[n]
        data = samples(dt, H, W, n)
        netpbm(f'P7-{n}ch-{dt}.pam', data, int(np.iinfo(dt).max), magicnumber='P7', tupltype=tuple_type, expected=data)

    for dt in ('u1', 'u2'):
        name = f'P7-cmyk-{dt}.pam'
        with c.variant(name):
            ink = samples(dt, H, W, 4)
            full = int(np.iinfo(dt).max)
            c.path(name).write_bytes(f'P7\nWIDTH {W}\nHEIGHT {H}\nDEPTH 4\nMAXVAL {full}\nTUPLTYPE CMYK\nENDHDR\n'.encode()
                                     + ink.astype(np.dtype(dt).newbyteorder('>')).tobytes())
            light = full - ink.astype('i8')
            c.add(name, ((light[..., :3] * light[..., 3:] + full // 2) // full).astype(dt), decoder='ppm')

    for n, order, half in itertools.product([1, 3, 4], '<>', [False, True]):
        name = f'{n}ch-{"half-" if half else ""}{"le" if order == "<" else "be"}.pfm'
        if n == 4 or half:
            with c.variant(name):
                data = samples('f2' if half else 'f4', H, W, n)
                magic = {1: 'Pf', 3: 'PF', 4: 'PF4'}[n].replace('F', 'H' if half else 'F').replace('f', 'h' if half else 'f')
                c.path(name).write_bytes(f'{magic}\n{W} {H}\n{"-1.0" if order == "<" else "1.0"}\n'.encode()
                                         + data[::-1].astype(order + ('f2' if half else 'f4')).tobytes())
                c.add(name, data.astype('f4'), decoder='pfm')
            continue
        with c.variant(name):
            data = samples('f4', H, W, n)
            # Rows run from the bottom up.
            c.path(name).write_bytes(f'{"PF" if n == 3 else "Pf"}\n{W} {H}\n{"-1.0" if order == "<" else "1.0"}\n'.encode()
                                     + data[::-1].astype(order + 'f4').tobytes())
            a = netpbmfile.imread(c.path(name))
            assert np.array_equal(a.reshape(data.shape), data, equal_nan=True) or np.array_equal(a.reshape(data.shape)[::-1], data, equal_nan=True)
            c.add(name, data, decoder='pfm')

    for width, rle in itertools.product([W, 7], [True, False]):
        name = f'{width}{"-rle" if rle else ""}.hdr'
        with c.variant(name):
            data = smooth('f4', H, width, 3) * np.exp2(rng(name).integers(-20, 20, (H, width, 1))).astype('f4')
            c.path(name).write_bytes(imagecodecs.rgbe_encode(data, header=True, rle=rle))
            c.add(name, imagecodecs.rgbe_decode(c.path(name).read_bytes(), header=True), decoder='hdr')

    for mode, rle, orientation in itertools.product(['L', 'LA', 'RGB', 'RGBA', 'P'], [None, 'tga_rle'], [1, -1]):
        name = f'{mode}{"-rle" if rle else ""}-{"top" if orientation < 0 else "bottom"}.tga'
        with c.variant(name):
            n = {'L': 1, 'LA': 2, 'RGB': 3, 'RGBA': 4, 'P': 1}[mode]
            data = np.repeat(samples('u1', H, 13, n), 3, axis=1)[:, :W]
            image = Image.fromarray(data[..., 0] if n == 1 else data, 'P' if mode == 'P' else None)
            if mode == 'P':
                image.putpalette(rng('tga palette').integers(0, 256, 768).astype('u1').tobytes())
            image.save(c.path(name), compression=rle, orientation=orientation)
            c.add(name, np.asarray(Image.open(c.path(name)).convert('RGBA')), decoder='tga')

    for bpc, n in itertools.product([1, 2], [1, 3, 4]):
        name = f'{n}ch-{bpc * 8}bit.sgi'
        with c.variant(name):
            data = samples(f'u{bpc}', H, W, n)
            # Planar, big-endian, bottom row first.
            head = struct.pack('>HBBHHHHii', 474, 0, bpc, 3 if n > 1 else 2, W, H, n, 0, 256 ** bpc - 1)
            c.path(name).write_bytes(head.ljust(512, b'\0') + np.moveaxis(data, -1, 0)[:, ::-1].astype(f'>u{bpc}').tobytes())
            if bpc == 1:
                assert np.array_equal(np.asarray(Image.open(c.path(name))).reshape(data.shape), data)
            c.add(name, data, decoder='sgi')

    # Run-length rows without the closing zero, as FFmpeg writes them.
    with c.variant('rle-unterminated.sgi'):
        data = samples('u1', H, W, 1).reshape(H, W)
        rows = [b''.join(bytes([128 | len(part)]) + part for part in (row[i:i + 100].tobytes() for i in range(0, W, 100))) for row in data[::-1]]
        starts = 512 + 8 * H + np.cumsum([0] + [len(row) for row in rows[:-1]])
        head = struct.pack('>HBBHHHHii', 474, 1, 1, 2, W, H, 1, 0, 255).ljust(512, b'\0')
        c.path('rle-unterminated.sgi').write_bytes(head + starts.astype('>u4').tobytes() + np.array([len(row) for row in rows], '>u4').tobytes() + b''.join(rows))
        c.add('rle-unterminated.sgi', data, decoder='sgi')

    # PNG: every colour type and depth, each row with another filter, plain and interlaced.
    for (kind, n), depth, interlace in itertools.product({0: 1, 2: 3, 4: 2, 6: 4}.items(), [1, 2, 4, 8, 16], [0, 1]):
        if depth < 8 and kind:
            continue
        name = f'type{kind}-{depth}bit{"-interlaced" if interlace else ""}.png'
        with c.variant(name):
            data = rng(name).integers(0, 1 << depth, (H, W, n)).astype('u2' if depth == 16 else 'u1')
            c.path(name).write_bytes(png(data, depth, kind, interlace))
            if depth >= 8:
                assert np.array_equal(imagecodecs.png_decode(c.path(name).read_bytes()).reshape(data.shape), data)
            c.add(name, data, decoder='png-low' if depth < 8 else f'png{depth}')


def png(data, depth, kind, interlace):
    n = data.shape[2]
    step = max(1, n * depth // 8)
    passes = [(0, 0, 8, 8), (0, 4, 8, 8), (4, 0, 8, 4), (0, 2, 4, 4), (2, 0, 4, 2), (0, 1, 2, 2), (1, 0, 2, 1)] if interlace else [(0, 0, 1, 1)]
    out = b''
    for y0, x0, dy, dx in passes:
        part = data[y0::dy, x0::dx]
        above = None
        for y, row in enumerate(part if part.size else []):
            raw = np.frombuffer(row.astype('>u2').tobytes() if depth == 16 else row.tobytes() if depth == 8
                                else imagecodecs.packints_encode(row.reshape(-1), depth), 'u1').astype(int)
            above = np.zeros_like(raw) if above is None else above
            left, corner = [np.concatenate([np.zeros(step, int), v])[:len(raw)] for v in (raw, above)]
            p = left + above - corner
            pa, pb, pc = abs(p - left), abs(p - above), abs(p - corner)
            paeth = np.where((pa <= pb) & (pa <= pc), left, np.where(pb <= pc, above, corner))
            predicted = [0, left, above, (left + above) // 2, paeth][y % 5]
            out += bytes([y % 5]) + ((raw - predicted) & 255).astype('u1').tobytes()
            above = raw

    def chunk(tag, body):
        return struct.pack('>I', len(body)) + tag + body + struct.pack('>I', zlib.crc32(tag + body))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', data.shape[1], data.shape[0], depth, kind, 0, 0, interlace))
            + chunk(b'IDAT', zlib.compress(out)) + chunk(b'IEND', b''))
