"""NPY and NPZ written and read back with numpy."""
import itertools

import numpy as np

from corpus import H, W, samples

DTYPES = ['b1', 'u1', 'i1', 'u2', 'i2', 'u4', 'i4', 'u8', 'i8', 'f2', 'f4', 'f8']


def dataset(name):
    return {'numpyDataset': True, 'sourceCacheKey': name}


def make(c):
    def plane(a):
        """What the viewer opens on: the first plane, a last axis of 3 or 4 as colour."""
        colour = a.ndim > 2 and a.shape[-1] in (3, 4)
        while a.ndim > (3 if colour else 2):
            a = a[0]
        return a

    for dt, order, fortran in itertools.product(DTYPES, '<>', [False, True]):
        if order == '>' and np.dtype(dt).itemsize == 1:
            continue
        tag = f'{dt}-{"le" if order == "<" else "be"}{"-fortran" if fortran else ""}'
        for shape in [(H, W), (H, W, 3), (3, H, W), (H, W, 4), (2, 3, H, W)]:
            name = f'{tag}-{"x".join(map(str, shape))}.npy'
            with c.variant(name):
                a = samples(dt, *shape).astype(np.dtype(dt).newbyteorder(order))
                np.save(c.path(name), np.asfortranarray(a) if fortran else a)
                c.add(name, plane(np.load(c.path(name))), options=dataset(name))
        with c.variant(f'{tag}.npz'):
            a = samples(dt, H, W).astype(np.dtype(dt).newbyteorder(order))
            (np.savez_compressed if fortran else np.savez)(c.path(f'{tag}.npz'), first=a)
            c.add(f'{tag}.npz', np.load(c.path(f'{tag}.npz'))['first'], options=dataset(f'{tag}.npz'))
