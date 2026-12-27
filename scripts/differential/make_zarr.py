"""Zarr 2, Zarr 3 and OME-Zarr folders written and read back with zarr-python."""
import itertools
import shutil

import numcodecs
import numpy as np
import xarray as xr
import zarr
from zarr import codecs as z3

from corpus import H, W, samples, smooth

DTYPES = ['b1', 'u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8', 'f2', 'f4', 'f8']
CHUNKS = (13, 16)


def make(c):
    def folder(name):
        shutil.rmtree(c.path(name), ignore_errors=True)
        return str(c.path(name))

    def expect(name, plane, indices=None, label=None):
        c.add(name, plane, options={'indices': indices or {}}, label=label)

    def v2(name, a, chunks=None, **options):
        with c.variant(name):
            z = zarr.create_array(folder(name), shape=a.shape, dtype=a.dtype, chunks=chunks or CHUNKS, zarr_format=2, **options)
            z[...] = a
            expect(name, zarr.open_array(c.path(name), mode='r')[...])

    def v3(name, a, chunks=None, **options):
        with c.variant(name):
            z = zarr.create_array(folder(name), shape=a.shape, dtype=a.dtype, chunks=chunks or CHUNKS, zarr_format=3, **options)
            z[...] = a
            expect(name, zarr.open_array(c.path(name), mode='r')[...])

    for dt, order in itertools.product(DTYPES, '<>'):
        if order == '>' and np.dtype(dt).itemsize == 1:
            continue
        a = samples(dt, H, W)
        tag = f'{dt}-{"le" if order == "<" else "be"}'
        v2(f'v2-{tag}.zarr', a.astype(np.dtype(dt).newbyteorder(order)))
        v3(f'v3-{tag}.zarr', a, serializer=z3.BytesCodec(endian='little' if order == '<' else 'big'))

    # Compressible samples, or the codecs would store them as they are.
    a = smooth('u2', H * 5, W * 5)
    big = (64, 80)
    blosc = [(cname, shuffle) for cname in ('lz4', 'lz4hc', 'blosclz', 'zlib', 'zstd') for shuffle in (0, 1, 2)]
    for cname, shuffle in blosc:
        v2(f'v2-blosc-{cname}-{shuffle}.zarr', a, big, compressors=numcodecs.Blosc(cname, 5, shuffle))
        v3(f'v3-blosc-{cname}-{shuffle}.zarr', a, big,
           compressors=z3.BloscCodec(cname=cname, shuffle=['noshuffle', 'shuffle', 'bitshuffle'][shuffle]))
    for tag, codec in {'none': None, 'zlib': numcodecs.Zlib(5), 'gzip': numcodecs.GZip(5), 'zstd': numcodecs.Zstd(3),
                       'lz4': numcodecs.LZ4()}.items():
        v2(f'v2-{tag}.zarr', a, big, compressors=codec)
        v2(f'v2-{tag}-fortran.zarr', a, big, compressors=codec, order='F')
    f = smooth('f4', H, W)
    for tag, data, filters in [
        ('delta', a, [numcodecs.Delta('<u2')]),
        ('delta-narrow', smooth('i4', H, W, top=100), [numcodecs.Delta('<i4', '<i2')]),
        ('delta-float', smooth('f8', H, W).round(2), [numcodecs.Delta('<f8')]),
        ('shuffle', a, [numcodecs.Shuffle(2)]),
        ('scale-offset', f, [numcodecs.FixedScaleOffset(offset=0, scale=1000, dtype='<f4', astype='<u2')]),
        ('quantize', f, [numcodecs.Quantize(digits=2, dtype='<f4')]),
        ('bitround', f, [numcodecs.BitRound(8)]),
        ('astype', f, [numcodecs.AsType('<f8', '<f4')]),
        ('packbits', samples('b1', H, W), [numcodecs.PackBits()]),
        ('crc32', a, [numcodecs.CRC32()]),
        ('adler32', a, [numcodecs.Adler32()]),
        ('fletcher32', a, [numcodecs.Fletcher32()]),
    ]:
        v2(f'v2-filter-{tag}.zarr', data, filters=filters, compressors=numcodecs.Zlib(1))
    v2('v2-nested.zarr', a, big, chunk_key_encoding={'name': 'v2', 'separator': '/'})
    v3('v3-v2-keys.zarr', a, big, chunk_key_encoding={'name': 'v2', 'separator': '.'})
    v3('v3-dot-keys.zarr', a, big, chunk_key_encoding={'name': 'default', 'separator': '.'})
    v3('v3-none.zarr', a, big, compressors=None)
    v3('v3-gzip.zarr', a, big, compressors=z3.GzipCodec())
    v3('v3-zstd-checksum.zarr', a, big, compressors=z3.ZstdCodec(checksum=True))
    v3('v3-crc32c.zarr', a, big, compressors=[z3.ZstdCodec(), z3.Crc32cCodec()])
    v3('v3-transpose.zarr', a, big, filters=z3.TransposeCodec(order=(1, 0)))
    v3('v3-sharded.zarr', a, (16, 20), shards=(64, 80))
    for place, tag in [('start', 'first'), ('end', 'transposed')]:
        name = f'v3-sharded-index-{tag}.zarr'
        with c.variant(name):
            sharding = z3.ShardingCodec(chunk_shape=(16, 20), index_location=place, codecs=[
                z3.TransposeCodec(order=(1, 0)), z3.BytesCodec(endian='big'), z3.ZstdCodec()])
            z = zarr.create_array(folder(name), shape=a.shape, dtype=a.dtype, chunks=(64, 80), serializer=sharding, compressors=None)
            z[...] = a
            expect(name, zarr.open_array(c.path(name), mode='r')[...])

    # Chunks that were never written have the fill value.
    for version, fill, dt in itertools.product((2, 3), (7, np.nan, -np.inf), ('f4', 'f8', 'i2')):
        if dt == 'i2' and fill != 7:
            continue
        name = f'v{version}-holes-{dt}-{fill}.zarr'
        with c.variant(name):
            z = zarr.create_array(folder(name), shape=(H, W), dtype=dt, chunks=(8, 8), zarr_format=version, fill_value=fill)
            z[3:12, 5:9] = 3
            expect(name, z[...])
    with c.variant('v3-sharded-holes.zarr'):
        z = zarr.create_array(folder('v3-sharded-holes.zarr'), shape=(64, 64), dtype='u2', chunks=(8, 8), shards=(32, 32), fill_value=9)
        z[10:20, 5:9] = 3
        expect('v3-sharded-holes.zarr', z[...])

    # More axes, and colour in the last one.
    for version in (2, 3):
        stack = samples('u2', 4, 5, H, W)
        name = f'v{version}-4d.zarr'
        with c.variant(name):
            z = zarr.create_array(folder(name), shape=stack.shape, dtype='u2', chunks=(3, 2, 13, 16), zarr_format=version)
            z[...] = stack
            expect(name, z[0, 0])
            expect(name, z[3, 4], {'Axis 0': 3, 'Axis 1': 4}, f'{name}-last')
        colour = samples('u1', 3, H, W, 3)
        name = f'v{version}-colour.zarr'
        with c.variant(name):
            z = zarr.create_array(folder(name), shape=colour.shape, dtype='u1', chunks=(2, 13, 16, 2), zarr_format=version)
            z[...] = colour
            expect(name, z[1], {'Axis 0': 1})
        waves = samples('f4', H, W, 2).view('c8')[..., 0]
        name = f'v{version}-complex.zarr'
        with c.variant(name):
            z = zarr.create_array(folder(name), shape=waves.shape, dtype='c8', chunks=CHUNKS, zarr_format=version)
            z[...] = waves
            expect(name, z[...].real, {'Component': 1})

    write_xarray(c, folder, expect)
    write_ome(c, folder, expect)


def write_xarray(c, folder, expect):
    """Packed numbers and missing samples, which xarray turns into physical ones."""
    values = smooth('f4', H, W) * 50 - 10
    values[3:6, 4:9] = np.nan
    dataset = xr.Dataset({'temperature': (('lat', 'lon'), values)},
                         coords={'lat': np.linspace(-60, 60, H), 'lon': np.linspace(0, 90, W)})
    for version, consolidated in itertools.product((2, 3), (True, False)):
        for tag, encoding in {'packed': dict(dtype='i2', scale_factor=0.01, add_offset=5.0, _FillValue=-999),
                              'masked': dict(_FillValue=-9999.0), 'plain': {}}.items():
            name = f'xarray-v{version}-{tag}{"" if consolidated else "-separate"}.zarr'
            with c.variant(name):
                dataset.to_zarr(folder(name), zarr_format=version, consolidated=consolidated, encoding={'temperature': encoding})
                expected = xr.open_zarr(c.path(name), consolidated=consolidated)['temperature'].values
                c.add(name, expected, options={'indices': {}}, tolerance=1e-5 if tag == 'packed' else 0)


def write_ome(c, folder, expect):
    """Images with resolution levels, by the text of the specification."""
    image = np.stack([smooth('u2', H * 3, W * 3, top=1000 * (i + 1)) for i in range(6)]).reshape(2, 3, H * 3, W * 3)
    axes = [dict(name='c', type='channel'), dict(name='z', type='space', unit='micrometer'),
            dict(name='y', type='space', unit='micrometer'), dict(name='x', type='space', unit='micrometer')]
    for version, wells in [('0.4', False), ('0.5', False), ('0.5', True)]:
        name = f'ome-{version}{"-plate" if wells else ""}.zarr'
        with c.variant(name):
            root = zarr.open_group(folder(name), mode='w', zarr_format=2 if version == '0.4' else 3)
            groups = [root]
            if wells:
                root.attrs['ome'] = dict(version=version, plate=dict(wells=[dict(path='A/1'), dict(path='A/10')]))
                groups = []
                for well in ('A/1', 'A/10', 'A/2'):
                    g = root.create_group(well)
                    g.attrs['ome'] = dict(version=version, well=dict(images=[dict(path='0')]))
                    groups.append(g.create_group('0'))
            for number, group in enumerate(groups):
                scales = [dict(path=str(level), coordinateTransformations=[
                    dict(type='scale', scale=[1, 2.0, 0.5 * 2**level, 0.5 * 2**level])]) for level in range(3)]
                meta = dict(multiscales=[dict(version=version, name='cells', axes=axes, datasets=scales)],
                            omero=dict(channels=[dict(label='DAPI', color='0000FF', window=dict(start=0, end=900)),
                                                 dict(label='GFP', color='00FF00', window=dict(start=0, end=900))],
                                       rdefs=dict(defaultZ=1)))
                group.attrs.update(meta if version == '0.4' else dict(ome=dict(version=version, **meta)))
                for level in range(3):
                    reduced = (image + number)[..., ::2**level, ::2**level]
                    group.create_array(str(level), shape=reduced.shape, dtype='u2', chunks=(1, 2, 32, 32))[...] = reduced
            expect(name, image[0, 1])
            expect(name, image[1, 2], {'C': 1, 'Z': 2}, f'{name}-last')
            c.add(name, image[1, 2][::2, ::2], options={'indices': {'C': 1, 'Z': 2}, 'factor': 2}, label=f'{name}-half')
            c.add(name, image[1, 2][::8, ::8], options={'indices': {'C': 1, 'Z': 2}, 'factor': 8}, label=f'{name}-eighth')
            if wells:
                expect(name, image[0, 1] + 2, {'Image': 1}, f'{name}-second-well')
    with c.variant('ome-colour.zarr'):
        colour = smooth('u1', H, W, 3).transpose(2, 0, 1)
        root = zarr.open_group(folder('ome-colour.zarr'), mode='w', zarr_format=2)
        root.attrs['multiscales'] = [dict(version='0.3', axes=['c', 'y', 'x'], datasets=[dict(path='s0')])]
        root.create_array('s0', shape=colour.shape, dtype='u1', chunks=(1, 16, 16))[...] = colour
        expect('ome-colour.zarr', colour.transpose(1, 2, 0))
        expect('ome-colour.zarr', colour[2], {'Layout': 1, 'C': 2}, 'ome-colour.zarr-blue')
