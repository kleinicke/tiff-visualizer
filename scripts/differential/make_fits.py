"""FITS written and read back with astropy. Row 0 of the viewer is the last row of the file."""
import itertools

import numpy as np
from astropy.io import fits

from corpus import H, W, samples, smooth


def make(c):
    def write(name, hdus, expected=None, planes=None, tolerance=0):
        with c.variant(name):
            fits.HDUList(hdus).writeto(c.path(name), overwrite=True)
            with fits.open(c.path(name)) as f:
                data = np.array(next(h for h in f if h.data is not None and getattr(h.data, 'ndim', 0) >= 2).data)
            for plane in planes or [None]:
                a = data if plane is None else data[plane]
                c.add(name, (a if expected is None else expected)[::-1], tolerance=tolerance,
                      label=None if plane is None else f'{name}#{plane}', options=None if plane is None else {'indices': {'Axis 3': plane}})

    for dt in ['u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8', 'f4', 'f8']:
        data = samples(dt, H, W)
        write(f'{dt}.fits', [fits.PrimaryHDU(data)])
        write(f'{dt}-extension.fits', [fits.PrimaryHDU(), fits.ImageHDU(data)])
        write(f'{dt}-cube.fits', [fits.PrimaryHDU(samples(dt, 4, H, W))], planes=[0, 1, 3])
    for dt, scale, zero in itertools.product(['i2', 'i4'], [0.5, 1.7324], [0, 100.25]):
        hdu = fits.PrimaryHDU(samples('f4', H, W, special=False).astype('f4'))
        hdu.scale(np.dtype(dt).name, bscale=scale, bzero=zero)
        name = f'scaled-{dt}-{scale}-{zero}.fits'
        with c.variant(name):
            hdu.writeto(c.path(name), overwrite=True)
            # astropy scales 16-bit samples in float32; the viewer keeps float64.
            with fits.open(c.path(name), do_not_scale_image_data=True) as f:
                c.add(name, (f[0].data.astype('f8') * scale + zero)[::-1])
    for dt in ('u1', 'i2', 'i4'):
        data = samples(dt, H, W)
        data[3:6, 4:9] = 7
        hdu = fits.PrimaryHDU(data)
        hdu.header['BLANK'] = 7
        write(f'blank-{dt}.fits', [hdu], expected=np.where(data == 7, np.nan, data.astype('f8')))
    for codec, dt in itertools.product(['RICE_1', 'GZIP_1', 'GZIP_2', 'PLIO_1', 'HCOMPRESS_1', 'NOCOMPRESS'], ['u1', 'i2', 'i4', 'f4']):
        if codec == 'PLIO_1' and dt == 'f4':
            continue
        data = smooth(dt, 32, 48, **({} if dt == 'f4' else dict(top=250)))
        # Unquantized floats need a codec that keeps every bit.
        level = 0 if dt == 'f4' and codec.startswith('GZIP') else 16
        tolerance = 1e-6 if dt == 'f4' and level else 0
        write(f'tile-{codec}-{dt}.fits', [fits.PrimaryHDU(), fits.CompImageHDU(
            data, compression_type=codec, tile_shape=(16, 16), quantize_level=level)], tolerance=tolerance)
    # Compressed as a whole, and unsigned masks in PLIO.
    write('i2.fits.gz', [fits.PrimaryHDU(samples('i2', H, W))])
    write('f4-cube.fits.gz', [fits.PrimaryHDU(samples('f4', 4, H, W))], planes=[0, 3])
    write('tile-PLIO_1-u2.fits', [fits.PrimaryHDU(), fits.CompImageHDU(
        smooth('u2', 32, 48, top=250), compression_type='PLIO_1', tile_shape=(16, 16))])
    # Every image of a multi-extension file.
    name = 'extensions.fits'
    with c.variant(name):
        stack = {'SCI': samples('f4', H, W), 'ERR': samples('f8', H, W), 'DQ': samples('u2', H + 3, W + 2)}
        fits.HDUList([fits.PrimaryHDU()] + [fits.ImageHDU(a, name=key) for key, a in stack.items()]).writeto(c.path(name), overwrite=True)
        for i, a in enumerate(stack.values()):
            c.add(name, a[::-1], label=f'{name}#{i}', options={'indices': {'HDU': i}})
