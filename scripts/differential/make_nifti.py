"""NIfTI-1, NIfTI-2 written and read back with nibabel; stored orientation, i across and j down."""
import itertools

import nibabel as nib
import numpy as np

from corpus import H, W, samples

OPTIONS = {'numpyDataset': True, 'niftiDataset': True, 'sourceCacheKey': 'corpus'}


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
            c.add(name, a.T, options=dict(OPTIONS, sourceCacheKey=name), decoder='npy')

    for dt, order, (label, cls), ext in itertools.product(
            ['u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8', 'f4', 'f8'], '<>', dict(n1=nib.Nifti1Image, n2=nib.Nifti2Image).items(), ['nii', 'nii.gz']):
        write(f'{label}-{dt}-{"le" if order == "<" else "be"}.{ext}', samples(dt, W, H, 3), cls, order)
    for dt, (slope, inter) in itertools.product(['u1', 'i2', 'i4', 'f4'], [(2, 0), (0.5, -10), (1.7324, 0.1)]):
        write(f'scaled-{dt}-{slope}-{inter}.nii', samples(dt, W, H, 2, special=False), nib.Nifti1Image, '<', slope, inter)
    write('volumes.nii', samples('i2', W, H, 3, 2), nib.Nifti1Image)
