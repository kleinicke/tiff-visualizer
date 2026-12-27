#!/usr/bin/env python3
"""Write test-samples/zarr: python scripts/make-zarr-samples.py (needs scripts/differential/requirements.txt)"""
import shutil
from pathlib import Path

import numcodecs
import numpy as np
import zarr
from zarr import codecs

OUT = Path(__file__).parent.parent / 'test-samples' / 'zarr'
shutil.rmtree(OUT, ignore_errors=True)
OUT.mkdir(parents=True)

# OME-Zarr 0.5 on Zarr 3, sharded: sample = 10000 c + 1000 z + 60 y + x.
c, z, y, x = np.ogrid[0:2, 0:3, 0:40, 0:60]
cells = (10000 * c + 1000 * z + 60 * y + x).astype('u2')
root = zarr.open_group(OUT / 'cells.ome.zarr', mode='w', zarr_format=3)
space = [dict(name=name, type='space', unit='micrometer') for name in 'zyx']
root.attrs['ome'] = dict(version='0.5', multiscales=[dict(
    name='cells', axes=[dict(name='c', type='channel'), *space],
    datasets=[dict(path=str(level), coordinateTransformations=[
        dict(type='scale', scale=[1, 2.0, 0.25 * 2**level, 0.25 * 2**level])]) for level in range(2)])],
    omero=dict(channels=[dict(label='DAPI', color='0000FF', active=True), dict(label='GFP', color='00FF00', active=True)]))
for level in range(2):
    a = cells[..., ::2**level, ::2**level]
    root.create_array(str(level), shape=a.shape, dtype=a.dtype, chunks=(1, 1, 10, 15), shards=(1, 3, 40, 60),
                      compressors=codecs.BloscCodec(cname='zstd', shuffle='shuffle'))[...] = a

# Zarr 2 without a summary, as an older script leaves it: two arrays in groups.
root = zarr.open_group(OUT / 'results.zarr', mode='w', zarr_format=2)
root.create_array('run1/score', shape=(3,), dtype='f4', chunks=(3,), compressors=None)[...] = [0.5, 0.25, 1]
t, y, x = np.ogrid[0:4, 0:24, 0:32]
root.create_array('run1/depth', shape=(4, 24, 32), dtype='<f4', chunks=(2, 10, 12),
                  compressors=numcodecs.Blosc('lz4', 5, 2))[...] = 100 * t + y + x / 32
