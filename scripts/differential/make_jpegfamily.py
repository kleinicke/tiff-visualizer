"""Lossless JPEG, JPEG-LS, JPEG 2000, JPEG XL and JPEG XR as files of their own, through imagecodecs."""
import itertools

import imagecodecs
import numpy as np

from corpus import H, W, rng, samples, smooth


def make(c):
    def write(name, decoder, encoded, decode, tolerance=0, **options):
        with c.variant(name):
            data = encoded()
            c.path(name).write_bytes(data)
            c.add(name, decode(data), decoder=decoder, tolerance=tolerance, options=options)

    for bits, n, container, signed in itertools.product([8, 10, 12, 16], [1, 3, 4], ['jp2', 'j2k'], [False, True]):
        dt = ('i' if signed else 'u') + ('1' if bits == 8 else '2')
        low, high = (-(1 << bits - 1), 1 << bits - 1) if signed else (0, 1 << bits)
        name = f'{"s" if signed else "u"}{bits}-{n}ch.{container}'
        data = rng(name).integers(low, high, (H, W, n)[:3 if n > 1 else 2]).astype(dt)
        write(name, 'jp2', lambda: imagecodecs.jpeg2k_encode(data, codecformat=container, level=0, bitspersample=bits, reversible=True), imagecodecs.jpeg2k_decode)
    for n in (1, 3):
        data = smooth('u1', 64, 80, n)
        write(f'lossy-{n}ch.jp2', 'jp2', lambda: imagecodecs.jpeg2k_encode(data if n > 1 else data[..., 0], codecformat='jp2', level=45, reversible=False),
              imagecodecs.jpeg2k_decode, 1)
        write(f'ht-{n}ch.j2k', 'jp2', lambda: imagecodecs.htj2k_encode(data if n > 1 else data[..., 0], reversible=True), imagecodecs.htj2k_decode)

    for dt, n in itertools.product(['u1', 'u2', 'f4'], [1, 2, 3, 4]):
        data = smooth(dt, H, W, n) if dt == 'f4' else samples(dt, H, W, n)
        for container in (False, True):
            write(f'{dt}-{n}ch{"-boxed" if container else ""}.jxl', 'jxl', lambda: imagecodecs.jpegxl_encode(
                data if n > 1 else data[..., 0], lossless=True, usecontainer=container), imagecodecs.jpegxl_decode)

    for dt, n in itertools.product(['u1', 'u2', 'f2', 'f4'], [1, 3, 4]):
        data = smooth(dt, H, W, n)
        write(f'{dt}-{n}ch.jxr', 'jxr', lambda: imagecodecs.jpegxr_encode(data if n > 1 else data[..., 0], level=1.0), imagecodecs.jpegxr_decode)
        write(f'{dt}-{n}ch-q90.jxr', 'jxr', lambda: imagecodecs.jpegxr_encode(data if n > 1 else data[..., 0], level=0.9), imagecodecs.jpegxr_decode,
              dict(u1=2, u2=256).get(dt, 0.01))

    # Lossless JPEG by libjpeg-turbo, JPEG-LS by CharLS.
    for bits, n in itertools.product([2, 5, 8, 10, 12, 16], [1, 3, 4]):
        dt = 'u1' if bits <= 8 else 'u2'
        shape = (H, W, n) if n > 1 else (H, W)
        noise = rng(f'jpeg-{bits}-{n}').integers(0, 1 << bits, shape).astype(dt)
        ramp = (np.arange(noise.size).reshape(shape) // n * 3 % (1 << bits)).astype(dt)
        for name, data, predictor in [(f'u{bits}-{n}ch-p{p}', noise if p % 2 else ramp, p) for p in (range(1, 8) if bits in (8, 16) else [1, 7])]:
            write(f'{name}.jpg', 'jpeg-lossless', lambda: imagecodecs.jpeg8_encode(data, lossless=True, predictor=predictor, bitspersample=bits), imagecodecs.jpeg8_decode)
        for name, data in (('noise', noise), ('ramp', ramp)):
            for near in (0, 2) if bits >= 8 else (0,):
                write(f'u{bits}-{n}ch-{name}-near{near}.jls', 'jpeg-lossless', lambda: imagecodecs.jpegls_encode(data, level=near, bitspersample=bits), imagecodecs.jpegls_decode)
    # Ordinary JPEG, as decoded when its colour profile rules the browser out.
    for n, subsampling, quality in itertools.product((1, 3), ('444', '422', '420', '440', '411'), (30, 90, 100)):
        if n == 1 and subsampling != '444':
            continue
        data = smooth('u1', H, W, n) if quality < 100 else samples('u1', H, W, n)
        write(f'u8-lossy-{n}ch-{subsampling}-q{quality}.jpg', 'jpeg', lambda: imagecodecs.jpeg8_encode(
            data if n > 1 else data[..., 0], level=quality, **(dict(subsampling=subsampling) if n > 1 else {})), imagecodecs.jpeg8_decode, channels=n)
    # 12-bit lossy JPEG by libjpeg-turbo.
    for subsampling in (None, '444', '422', '420', '440', '411'):
        data = np.ascontiguousarray((smooth('u2', H, W, 3) >> 4)[..., slice(None) if subsampling else 0])
        write(f'u12-lossy-{subsampling or "grey"}.jpg', 'jpeg-lossless', lambda: imagecodecs.jpeg8_encode(
            data, level=90, bitspersample=12, **(dict(subsampling=subsampling) if subsampling else {})), imagecodecs.jpeg8_decode)
    for spiff, planar in ((True, False), (False, True)):
        data = smooth('u1', H, W, 3)
        write(f'u8-3ch-{"spiff" if spiff else "planar"}.jls', 'jpeg-lossless', lambda: imagecodecs.jpegls_encode(
            np.moveaxis(data, -1, 0) if planar else data, planar=planar, spiff=spiff), lambda encoded: data)
    for transformation in (1, 2, 3):
        data = smooth('u1', H, W, 3)
        write(f'u8-3ch-hp{transformation}.jls', 'jpeg-lossless', lambda: imagecodecs.jpegls_encode(data, transformation=transformation), lambda encoded: data)
