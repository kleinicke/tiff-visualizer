"""NetCDF-3 and NetCDF-4 written and read back with netCDF4; masked values are NaN.

The files have no latitude or longitude, so the viewer keeps their row order.
"""
import itertools

import h5py
import hdf5plugin as plugin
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
    for fmt in ['NETCDF3_CLASSIC', 'NETCDF4']:
        data = samples('i1', 2, H, W, special=False)
        data[0, 2, :2] = [-127, -1]
        write(f'unsigned-{fmt.lower()}.nc', data, 'i1', fmt, dict(_Unsigned='true', scale_factor=0.5))
        write(f'bytes-{fmt.lower()}.nc', data, 'i1', fmt)

    # Filters HDF5 has only as plugins, read back by h5py.
    filters = {
        'szip': dict(compression='szip'), 'lz4': plugin.LZ4(), 'zstd': plugin.Zstd(),
        'bitshuffle': plugin.Bitshuffle(cname='none'), 'bitshuffle-lz4': plugin.Bitshuffle(cname='lz4'),
        'bitshuffle-zstd': plugin.Bitshuffle(cname='zstd'),
        **{f'blosc-{codec}-{shuffle}': plugin.Blosc(cname=codec, shuffle=shuffle)
           for codec in ('blosclz', 'lz4', 'zlib', 'zstd') for shuffle in range(3)},
    }
    for (name, options), dt in itertools.product(filters.items(), ['u1', 'i2', 'f2', 'f4', 'f8']):
        path = f'h5-{name}-{dt}.h5'
        with c.variant(path):
            with h5py.File(c.path(path), 'w') as f:
                f.create_dataset('v', data=samples(dt, 1, H, W, special=False)[0], chunks=(H - 3, W - 2), **options)
            with h5py.File(c.path(path)) as f:
                c.add(path, f['v'][:], label=path, options={'variable': 'v'})
