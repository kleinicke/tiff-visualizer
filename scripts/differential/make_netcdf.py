"""NetCDF-3 and NetCDF-4 written and read back with netCDF4; masked values are NaN.

The files have no latitude or longitude, so the viewer keeps their row order.
"""
import itertools

import netCDF4
import numpy as np

from corpus import H, W, samples


def make(c):
    def write(name, data, dtype, fmt='NETCDF4', attributes=None, fill=None, steps=(0,), raw=False, **kw):
        with c.variant(name):
            with netCDF4.Dataset(c.path(name), 'w', format=fmt) as ds:
                for axis, size in zip('tyx', data.shape):
                    ds.createDimension(axis, size)
                v = ds.createVariable('v', dtype, ('t', 'y', 'x'), fill_value=fill, **kw)
                v.set_auto_maskandscale(False)
                v[:] = data
                for key, value in (attributes or {}).items():
                    v.setncattr(key, value)
            with netCDF4.Dataset(c.path(name)) as ds:
                ds.set_always_mask(True)
                v = ds['v'][:]
            a = np.ma.getdata(v)
            mask = np.ma.getmaskarray(v)
            if mask.any():
                a = np.where(mask, np.nan, a.astype('f8'))
            for step in steps:
                c.add(name, a[step], label=f'{name}#{step}', options={'variable': 'v', 'indices': {'t': step}})

    classic, all_types = ['i1', 'i2', 'i4', 'f4', 'f8'], ['i1', 'u1', 'i2', 'u2', 'i4', 'u4', 'i8', 'u8', 'f4', 'f8']
    for fmt, dt in itertools.product(['NETCDF3_CLASSIC', 'NETCDF3_64BIT_OFFSET', 'NETCDF3_64BIT_DATA'], all_types):
        if dt in classic or fmt == 'NETCDF3_64BIT_DATA':
            write(f'{fmt[8:].lower()}-{dt}.nc', samples(dt, 3, H, W, special=False), dt, fmt, steps=(0, 2))
    for dt, endian, chunks, codec in itertools.product(all_types, ['little', 'big'], [None, (1, 10, 16), (2, 16, 16)], [None, 'zlib', 'zstd']):
        if codec and not chunks:
            continue
        for shuffle in [False, True] if codec == 'zlib' else [False]:
            write(f'nc4-{dt}-{endian}-{"contiguous" if not chunks else "x".join(map(str, chunks))}-{codec or "raw"}{"-shuffle" if shuffle else ""}.nc',
                  samples(dt, 3, H, W, special=False), dt, steps=(0, 2), endian=endian,
                  **(dict(chunksizes=chunks, compression=codec, **(dict(shuffle=shuffle) if codec == 'zlib' else {})) if chunks else dict(contiguous=True)))
    for fmt, dt in itertools.product(['NETCDF3_CLASSIC', 'NETCDF4'], ['i2', 'i4', 'f4']):
        data = samples(dt, 2, H, W, special=False)
        data[0, 3:6, 4:9] = -99
        tag = f'{fmt.lower()}-{dt}'
        write(f'fill-{tag}.nc', data, dt, fmt, fill=-99)
        write(f'missing-{tag}.nc', data, dt, fmt, dict(missing_value=np.array(-99, dt)))
        write(f'scale-{tag}.nc', data, dt, fmt, dict(scale_factor=0.01, add_offset=273.15), fill=-99)
        write(f'valid-{tag}.nc', data, dt, fmt, dict(valid_range=np.array([-500, 500], dt)))
