"""NIfTI-1, NIfTI-2 written and read back with nibabel; stored orientation, i across and j down."""
import gzip
import itertools
import struct
import zlib

import nibabel as nib
import numpy as np

from corpus import H, W, samples

OPTIONS = {'numpyDataset': True, 'niftiDataset': True, 'sourceCacheKey': 'corpus'}


def bgzip(raw, block=60):
    """`raw` as bgzip writes it: many small gzip members with a BC field and an empty last one."""
    out = b''
    for start in [*range(0, len(raw), block), len(raw)]:
        part = raw[start:start + block]
        deflate = zlib.compressobj(6, zlib.DEFLATED, -15)
        body = deflate.compress(part) + deflate.flush()
        out += b'\x1f\x8b\x08\x04' + bytes(5) + b'\xff' + struct.pack('<H2sHH', 6, b'BC', 2, len(body) + 25)
        out += body + struct.pack('<II', zlib.crc32(part), len(part))
    return out


def make(c):
    def write(name, data, cls, order='<', slope=None, inter=None):
        with c.variant(name):
            header = cls.header_class(endianness=order)
            header.set_data_dtype(data.dtype.newbyteorder(order))
            image = cls(data, np.diag([2, 3, 4, 1]), header)
            if slope is not None:
                # Store the samples as they are, with the scaling beside them.
                image.header.set_slope_inter(slope, inter)
            nib.save(image, c.path(name))
            a = np.asanyarray(nib.load(c.path(name)).dataobj)
            while a.ndim > 2:
                a = a[..., 0]
            c.add(name, np.atleast_2d(a.T), options=dict(OPTIONS, sourceCacheKey=name), decoder='npy')

    for dt, order, (label, cls), ext in itertools.product(
            ['u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8', 'f4', 'f8'], '<>', dict(n1=nib.Nifti1Image, n2=nib.Nifti2Image).items(), ['nii', 'nii.gz']):
        write(f'{label}-{dt}-{"le" if order == "<" else "be"}.{ext}', samples(dt, W, H, 3), cls, order)
    for dt, (slope, inter) in itertools.product(['u1', 'i2', 'i4', 'f4'], [(2, 0), (0.5, -10), (1.7324, 0.1)]):
        write(f'scaled-{dt}-{slope}-{inter}.nii', samples(dt, W, H, 2, special=False), nib.Nifti1Image, '<', slope, inter)
    write('volumes.nii', samples('i2', W, H, 3, 2), nib.Nifti1Image)

    # Files that are more than one gzip member, or have bytes after the last.
    whole = nib.Nifti1Image(samples('i2', W, H, 3), np.eye(4))
    raw = whole.to_bytes()
    for name, packed in {
        'bgzip.nii.gz': bgzip(raw),
        'members-2.nii.gz': gzip.compress(raw[:500]) + gzip.compress(raw[500:]),
        'members-equal.nii.gz': gzip.compress(raw[:len(raw) // 2]) + gzip.compress(raw[len(raw) // 2:]),
        'padded.nii.gz': gzip.compress(raw) + bytes(512),
        'trailing.nii.gz': gzip.compress(raw) + b'not gzip',
    }.items():
        with c.variant(name):
            c.path(name).write_bytes(packed)
            c.add(name, np.asanyarray(whole.dataobj)[..., 0].T, options=dict(OPTIONS, sourceCacheKey=name), decoder='npy')

    # Scale factors float32 cannot hold, or cannot apply without rounding twice.
    for slope, inter in [(0.1, 0), (1 / 3, 0.001), (1e-50, 0), (1e40, 0), (1e-3, 1e6)]:
        write(f'n2-scaled-{slope:.3g}-{inter}.nii', samples('i2', W, H, 2, special=False), nib.Nifti2Image, '<', slope, inter)

    write('one-dimension.nii', samples('f4', W, 1)[:, 0], nib.Nifti1Image)

    # CIFTI-2 matrices live in dimensions 5 and 6; the image is the stored matrix.
    for name, shape, code in [('cifti-pconn.nii', (W, H), 3003), ('cifti-one-map.nii', (1, H), 3006), ('cifti-one-row.nii', (W, 1), 3006), ('matrix-dims-5-6.nii', (W, H), 0)]:
        with c.variant(name):
            matrix = samples('f4', *shape)
            image = nib.Nifti2Image(matrix.reshape(1, 1, 1, 1, *shape), np.eye(4))
            image.header['intent_code'] = code
            nib.save(image, c.path(name))
            c.add(name, matrix.T, options=dict(OPTIONS, sourceCacheKey=name), decoder='npy')

    # Complex voxels: magnitude, real, imaginary and phase, scaled as nibabel does.
    views = [np.abs, np.real, np.imag, np.angle]
    for dt, order, slope in itertools.product(['c8', 'c16'], '<>', [None, 0.5]):
        name = f'complex-{dt}-{"le" if order == "<" else "be"}{"-scaled" if slope else ""}.nii'
        with c.variant(name):
            part = 'f4' if dt == 'c8' else 'f8'
            data = (samples(part, W, H, 2, special=False) + 1j * samples(part, W, H, 2, special=False)[::-1]).astype(dt)
            header = nib.Nifti1Header(endianness=order)
            header.set_data_dtype(data.dtype.newbyteorder(order))
            image = nib.Nifti1Image(data, np.eye(4), header)
            if slope:
                image.header.set_slope_inter(slope, 3)
            nib.save(image, c.path(name))
            stored = np.asanyarray(nib.load(c.path(name)).dataobj)[..., 1].T.astype('c16')
            for component, view in enumerate(views):
                c.add(name, view(stored).astype('f4'), label=f'{name}:{view.__name__}', options=dict(OPTIONS, sourceCacheKey=name, indices=dict(Z=1, Component=component)), decoder='npy')
