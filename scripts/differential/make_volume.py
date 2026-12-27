"""NRRD, MetaImage and MRC volumes, compared with pynrrd, SimpleITK and mrcfile.

Every variant is stored orientation: first axis across, second down. The plane
in the middle is checked, not only the first one.
"""
import itertools
import struct

import mrcfile
import nrrd
import numpy as np
import SimpleITK as sitk

from corpus import H, W, samples

INTEGERS = ['u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8']


def order_name(order):
    return 'le' if order == '<' else 'be'


def make(c):
    def add(name, plane, volume_format, **indices):
        options = {'numpyDataset': True, 'volumeFormat': volume_format, 'sourceCacheKey': name, 'indices': indices}
        c.add(name, plane, options=options, decoder='npy', label=f'{name}{"".join(f"-{k}{v}" for k, v in indices.items())}')

    # ---- NRRD: `data` is indexed [x, y, z], as pynrrd returns it.
    def write_nrrd(name, data, header, **indices):
        nrrd.write(str(c.path(name)), data, header)
        return nrrd.read(str(c.path(name)))[0]

    for dt, order, encoding in itertools.product([*INTEGERS, 'f4', 'f8'], '<>', ['raw', 'gzip']):
        name = f'{dt}-{order_name(order)}-{encoding}.nrrd'
        with c.variant(name):
            data = samples(dt, W, H, 3)
            back = write_nrrd(name, data.astype(data.dtype.newbyteorder(order)),
                              {'encoding': encoding, 'endian': 'little' if order == '<' else 'big'})
            add(name, back[..., 1].T, 'NRRD', Z=1)
    for dt in ['i2', 'u4', 'f8']:
        name = f'{dt}-ascii.nrrd'
        with c.variant(name):
            back = write_nrrd(name, samples(dt, W, H, 2, special=False), {'encoding': 'ascii'})
            add(name, back[..., 1].T, 'NRRD', Z=1)
    for dt in ['u1', 'u2']:
        name = f'rgb-{dt}.nrrd'
        with c.variant(name):
            back = write_nrrd(name, samples(dt, 3, W, H, 2), {'kinds': ['RGB-color', 'domain', 'domain', 'domain']})
            add(name, back[..., 1].transpose(2, 1, 0), 'NRRD', Z=1)
    with c.variant('gradients.nrrd'):
        back = write_nrrd('gradients.nrrd', samples('i2', 7, W, H, 2), {'kinds': ['list', 'domain', 'domain', 'domain']})
        for component in [0, 5]:
            add('gradients.nrrd', back[component, ..., 1].T, 'NRRD', Z=1, Component=component)
    with c.variant('vectors.nrrd'):
        back = write_nrrd('vectors.nrrd', samples('f4', 3, W, H, 2), {'kinds': ['vector', 'domain', 'domain', 'domain']})
        add('vectors.nrrd', back[2, ..., 1].T, 'NRRD', Z=1, Component=2)
    with c.variant('frames.nrrd'):
        back = write_nrrd('frames.nrrd', samples('u2', W, H, 2, 3), {'kinds': ['space', 'space', 'space', 'time']})
        add('frames.nrrd', back[..., 1, 2].T, 'NRRD', Z=1, T=2)
    with c.variant('image.nrrd'):
        add('image.nrrd', write_nrrd('image.nrrd', samples('u1', W, H), {}).T, 'NRRD')
    with c.variant('byte-skip.nrrd'):
        data = samples('i4', W, H, 2)
        c.path('byte-skip.nrrd').write_bytes(
            f'NRRD0004\r\n# comment\r\ntype: int\r\ndimension: 3\r\nsizes: {W} {H} 2\r\nendian: little\r\nencoding: raw\r\nbyte skip: -1\r\n\r\n'.encode()
            + b'anything' + data.tobytes(order='F'))
        add('byte-skip.nrrd', nrrd.read(str(c.path('byte-skip.nrrd')))[0][..., 1].T, 'NRRD', Z=1)

    # ---- MetaImage: `data` is indexed [z, y, x(, channel)], as SimpleITK returns it.
    def write_mha(name, data, vector=False, compress=False):
        sitk.WriteImage(sitk.GetImageFromArray(data, isVector=vector), str(c.path(name)), compress)
        return sitk.GetArrayFromImage(sitk.ReadImage(str(c.path(name))))

    for dt, compress in itertools.product([*INTEGERS, 'f4', 'f8'], [False, True]):
        name = f'{dt}{"-zlib" if compress else ""}.mha'
        with c.variant(name):
            add(name, write_mha(name, samples(dt, 3, H, W), compress=compress)[1], 'MetaImage', Z=1)
    for dt in ['i2', 'u4', 'f4', 'f8']:
        name = f'{dt}-be.mha'
        with c.variant(name):
            data = samples(dt, 2, H, W)
            kind = {'i2': 'SHORT', 'u4': 'UINT', 'f4': 'FLOAT', 'f8': 'DOUBLE'}[dt]
            c.path(name).write_bytes(
                f'ObjectType = Image\nNDims = 3\nBinaryData = True\nBinaryDataByteOrderMSB = True\nCompressedData = False\nDimSize = {W} {H} 2\n'
                f'ElementType = MET_{kind}\nElementDataFile = LOCAL\n'.encode() + data.astype(f'>{dt}').tobytes())
            add(name, sitk.GetArrayFromImage(sitk.ReadImage(str(c.path(name))))[1], 'MetaImage', Z=1)
    with c.variant('text.mha'):
        data = samples('i2', 2, H, W)
        c.path('text.mha').write_text(
            f'ObjectType = Image\nNDims = 3\nBinaryData = False\nDimSize = {W} {H} 2\nElementType = MET_SHORT\nElementDataFile = LOCAL\n'
            + ' '.join(map(str, data.ravel())) + '\n')
        add('text.mha', sitk.GetArrayFromImage(sitk.ReadImage(str(c.path('text.mha'))))[1], 'MetaImage', Z=1)
    for dt in ['u1', 'u2']:
        with c.variant(f'rgb-{dt}.mha'):
            add(f'rgb-{dt}.mha', write_mha(f'rgb-{dt}.mha', samples(dt, 2, H, W, 3), vector=True)[1], 'MetaImage', Z=1)
    with c.variant('displacement.mha'):
        back = write_mha('displacement.mha', samples('f4', 2, H, W, 3), vector=True)
        add('displacement.mha', back[1, ..., 2], 'MetaImage', Z=1, Component=2)
    with c.variant('image.mha'):
        add('image.mha', write_mha('image.mha', samples('u1', H, W)), 'MetaImage')

    # ---- MRC: `data` is indexed [section, row, column], as mrcfile returns it.
    for dt, order in itertools.product(['i1', 'i2', 'u2', 'f2', 'f4'], '<>'):
        name = f'{dt}-{order_name(order)}.mrc'
        with c.variant(name):
            with mrcfile.new(c.path(name), overwrite=True) as mrc:
                data = samples(dt, 3, H, W)
                mrc.set_data(data.astype(data.dtype.newbyteorder(order)))
            back = mrcfile.read(c.path(name))
            assert back.dtype.byteorder in (order, '|') or order == '<'
            add(name, back[1], 'MRC', Z=1)
    with c.variant('volumes.mrc'):
        with mrcfile.new(c.path('volumes.mrc'), overwrite=True) as mrc:
            mrc.set_data(samples('i2', 2, 3, H, W))
        add('volumes.mrc', mrcfile.read(c.path('volumes.mrc'))[1, 2], 'MRC', Z=2, Volume=1)
    with c.variant('extended.mrc'):
        with mrcfile.new(c.path('extended.mrc'), overwrite=True) as mrc:
            mrc.set_data(samples('f4', 2, H, W))
            mrc.set_extended_header(np.zeros(77, 'V16'))
        add('extended.mrc', mrcfile.read(c.path('extended.mrc'))[1], 'MRC', Z=1)
    with c.variant('image.mrc'):
        with mrcfile.new(c.path('image.mrc'), overwrite=True) as mrc:
            mrc.set_data(samples('f4', H, W))
        add('image.mrc', mrcfile.read(c.path('image.mrc')), 'MRC')
    # IMOD writes unsigned bytes in mode 0 and says so in its own header field.
    with c.variant('imod-bytes.mrc'):
        with mrcfile.new(c.path('imod-bytes.mrc'), overwrite=True) as mrc:
            mrc.set_data(samples('i1', 2, H, W))
        raw = bytearray(c.path('imod-bytes.mrc').read_bytes())
        raw[152:160] = struct.pack('<ii', 1146047817, 0)
        c.path('imod-bytes.mrc').write_bytes(raw)
        add('imod-bytes.mrc', mrcfile.read(c.path('imod-bytes.mrc'))[1].view(np.uint8), 'MRC', Z=1)
