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

    write_headers(c)
    write_records(c)
    write_archives(c)
    write_sparse(c)


def write_headers(c):
    """Dictionaries other programs and old versions write; numpy reads them all."""
    a = samples('i2', H, W)
    for tag, text in {
        'python2': f"{{'descr': '<i2', 'fortran_order': False, 'shape': ({H}L, {W}L), }}",
        'spaced': f"{{'descr' : '<i2' , 'fortran_order' : False , 'shape' : ( {H} , {W} ) }}",
        'double-quoted': f'{{"shape":({H},{W}),"descr":"<i2","fortran_order":False}}',
        'long-name': f"{{'descr': 'int16', 'fortran_order': False, 'shape': ({H}, {W}), }}",
        'no-order': f"{{'descr': '|i2', 'fortran_order': False, 'shape': ({H}, {W}), }}",
    }.items():
        name = f'header-{tag}.npy'
        with c.variant(name):
            head = text.ljust(117).encode() + b'\n'
            c.path(name).write_bytes(b'\x93NUMPY\x01\x00' + len(head).to_bytes(2, 'little') + head + a.tobytes())
            c.add(name, np.load(c.path(name)), options=dataset(name))

    # Every channel of trailing axes that are no colour, in both orders.
    for shape, fortran in itertools.product([(H, W, 2), (2, H, W, 5)], [False, True]):
        name = f'channels-{"x".join(map(str, shape))}{"-fortran" if fortran else ""}.npy'
        with c.variant(name):
            a = samples('f4', *shape)
            np.save(c.path(name), np.asfortranarray(a) if fortran else a)
            axis = len(shape) - 1
            for channel in range(shape[-1]):
                c.add(name, a[(1,) * (len(shape) - 3)][..., channel], label=f'{name}:{channel}',
                      options=dict(dataset(name), indices={'Layout': 1, 'Axis 0': 1, f'Axis {axis}': channel}))


def write_records(c):
    dtype = np.dtype([('depth', '<f4'), ('conf', 'u1'), ('normal', '>i2', (3,)), ('tag', 'S3'), ('in', [('a', '<f8'), ('b', '?')])], align=False)
    for tag, dt, fortran in [('packed', dtype, False), ('aligned', np.dtype(dtype.descr, align=True), False), ('fortran', dtype, True)]:
        name = f'record-{tag}.npy'
        with c.variant(name):
            a = np.zeros((H, W), dt)
            a['depth'], a['conf'], a['normal'] = samples('f4', H, W), samples('u1', H, W), samples('i2', H, W, 3)
            a['in']['a'], a['in']['b'] = samples('f8', H, W), samples('b1', H, W)
            np.save(c.path(name), np.asfortranarray(a) if fortran else a)
            b = np.load(c.path(name))
            for i, plane in enumerate([b['depth'], b['conf'], b['normal'], b['in']['a'], b['in']['b']]):
                c.add(name, plane, label=f'{name}:{i}', options=dict(dataset(name), indices={'Field': i}))


def write_archives(c):
    # Dates count their unit; "not a time" has no value.
    for dt in ['<M8[s]', '>M8[ns]', '<m8[D]', '<m8[25us]']:
        name = f'date-{dt[1:].replace("[", "-").strip("]")}-{"le" if dt[0] == "<" else "be"}.npy'
        with c.variant(name):
            count = samples('i4', H, W).astype('i8') * 1000
            a = count.astype(dt)
            a[0, 1] = 'NaT'
            np.save(c.path(name), a)
            want = np.load(c.path(name)).view(dt[0] + 'i8').astype('f8')
            want[np.isnat(a)] = np.nan
            c.add(name, want, options=dataset(name))


def write_sparse(c):
    """scipy.sparse.save_npz, whose members are written here by name: SciPy is no requirement."""
    r = np.random.default_rng(5)
    rows, columns = H * 2, W * 3
    for dt in ['f4', 'f8', 'i4', 'u1', 'c8', 'b1']:
        dense = np.where(r.random((rows, columns)) < 0.2, samples(dt, rows, columns, special=False) if dt != 'c8' else samples('f4', rows, columns, special=False) * (1 + 2j), 0).astype(dt)
        row, column = np.nonzero(dense)
        parts = {
            'csr': dict(indices=column.astype('i4'), indptr=np.r_[0, np.cumsum((dense != 0).sum(1))].astype('i4'), data=dense[row, column]),
            'coo': dict(row=row.astype('i4'), col=column.astype('i8'), data=dense[row, column]),
        }
        column, row = np.nonzero(dense.T)
        parts['csc'] = dict(indices=row.astype('i4'), indptr=np.r_[0, np.cumsum((dense != 0).sum(0))].astype('i4'), data=dense[row, column])
        blocks = dense.reshape(rows // 2, 2, columns // 3, 3).swapaxes(1, 2)
        y, x = np.nonzero((blocks != 0).any((2, 3)))
        parts['bsr'] = dict(indices=x.astype('i4'), indptr=np.r_[0, np.cumsum(np.bincount(y, minlength=rows // 2))].astype('i4'), data=blocks[y, x])
        for layout, members in parts.items():
            name = f'sparse-{layout}-{dt}.npz'
            with c.variant(name):
                np.savez_compressed(c.path(name), format=layout.encode(), shape=np.array([rows, columns]), **members)
                c.add(name, np.abs(dense.astype('c16')).astype('f4') if dt == 'c8' else dense, options=dataset(name))
    name = 'sparse-dia.npz'
    with c.variant(name):
        offsets, data = np.array([0, -2, 3], 'i4'), samples('f4', 3, columns - 2, special=False)
        np.savez(c.path(name), format='dia', shape=np.array([rows, columns]), offsets=offsets, data=data)
        dense = np.zeros((rows, columns), 'f4')
        for diagonal, k in zip(data, offsets):
            for j, value in enumerate(diagonal):
                if 0 <= j - k < rows:
                    dense[j - k, j] = value
        c.add(name, dense, options=dataset(name))
    name = 'sparse-duplicates.npz'
    with c.variant(name):
        row, column, data = np.array([1, 1, 2]), np.array([3, 3, 0]), np.array([1.5, 2, 4], 'f4')
        np.savez(c.path(name), format='coo', shape=np.array([rows, columns]), row=row, col=column, data=data)
        dense = np.zeros((rows, columns), 'f4')
        np.add.at(dense, (row, column), data)
        c.add(name, dense, options=dataset(name))
