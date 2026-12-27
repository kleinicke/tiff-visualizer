"""A folder of small image files, each beside the samples a reference reader returns.

`manifest-<format>.json` lists them; `compare.mjs` decodes every file with the
viewer's own decoders and compares. Expected samples are stored as height x
width x channels, row 0 on top, little-endian, in the reference's own type.
"""
import contextlib
import io
import json
import traceback
import zlib
from pathlib import Path

import numpy as np

H, W = 29, 37


class Corpus:
    def __init__(self, root, kind):
        self.kind, self.folder, self.root = kind, Path(root) / kind, Path(root)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.entries, self.skipped = [], []

    @contextlib.contextmanager
    def variant(self, name):
        """A variant the installed writer cannot produce is reported at the end, after all others."""
        try:
            yield
        except Exception as error:  # noqa: BLE001 - every writer raises its own types
            self.skipped.append(f'{self.kind}/{name}: {type(error).__name__}: {str(error).strip()[:160]}')
            if isinstance(error, (NameError, AttributeError, AssertionError)):
                traceback.print_exc()

    def path(self, name):
        return self.folder / name

    def add(self, name, expected, *, options=None, tolerance=0, decoder=None, label=None):
        """`expected`: HxW or HxWxC as the reference reader returned it.

        `tolerance` is absolute, for lossy codecs whose decoders may round differently.
        """
        a = np.asarray(expected)
        a = a[..., None] if a.ndim == 2 else a
        assert a.ndim == 3, f'{name}: expected samples have shape {a.shape}'
        if a.dtype == bool:
            a = a.astype(np.uint8)
        if a.dtype.kind == 'f' and a.dtype.itemsize not in (4, 8):
            a = a.astype(np.float32 if a.dtype.itemsize == 2 else np.float64)
        a = np.ascontiguousarray(a).astype(a.dtype.newbyteorder('<'))
        key = f'{self.kind}/{label or name}'
        assert all(e['id'] != key for e in self.entries), f'{key} is listed twice'
        samples = f'{self.kind}/{len(self.entries)}.samples'
        (self.root / samples).write_bytes(a.tobytes())
        entry = dict(id=key, file=f'{self.kind}/{name}', decoder=decoder or self.kind, samples=samples,
                     dtype=a.dtype.str[1:], height=a.shape[0], width=a.shape[1], channels=a.shape[2])
        if options:
            entry['options'] = options
        if tolerance:
            entry['tolerance'] = tolerance
        self.entries.append(entry)

    def finish(self):
        (self.root / f'manifest-{self.kind}.json').write_text(json.dumps(dict(entries=self.entries, skipped=self.skipped)))
        print(f'{self.kind}: {len(self.entries)} variants' + (f', {len(self.skipped)} not written' if self.skipped else ''))
        for line in self.skipped:
            print(f'  not written: {line}')
        return len(self.skipped)


def rng(name):
    """Stable per variant, so adding one does not change the others."""
    return np.random.default_rng(zlib.crc32(name.encode()))


def samples(dtype, *shape, seed='samples', special=True):
    """Noise over the whole range of `dtype`, with its extremes and, for floats, NaN and infinities."""
    dt, r = np.dtype(dtype), rng(f'{seed}{dtype}{shape}')
    if dt.kind == 'b':
        return r.random(shape) < 0.5
    if dt.kind in 'iu':
        info = np.iinfo(dt)
        a = r.integers(info.min, info.max, shape, dtype=dt.newbyteorder('='), endpoint=True)
        a.flat[:2] = info.min, info.max
        return a.astype(dt)
    a = (r.normal(size=shape) * 1000).astype(dt)
    if special:
        a.flat[:6] = np.nan, np.inf, -np.inf, -0.0, np.finfo(dt).smallest_subnormal, np.finfo(dt).max
    return a


def smooth(dtype, *shape, top=None):
    """A gradient with a little texture: content the lossy and run-length codecs are made for."""
    h, w = shape[:2]
    y, x = np.mgrid[0:h, 0:w]
    planes = [((np.sin(x / 7 + c) + np.cos(y / 5 - c)) / 4 + 0.5) for c in range(int(np.prod(shape[2:], dtype=int)))]
    a = np.stack(planes, -1).reshape(shape)
    dt = np.dtype(dtype)
    return a.astype(dt) if dt.kind == 'f' else (a * (top or np.iinfo(dt).max)).astype(dt)


def buffer(write):
    out = io.BytesIO()
    write(out)
    return out.getvalue()
