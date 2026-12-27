"""OpenEXR written and read back with the OpenEXR package. The viewer adds alpha 1 where there is none."""
import itertools

import numpy as np
import OpenEXR

from corpus import H, W, samples, smooth

LOSSLESS = ['NO', 'RLE', 'ZIPS', 'ZIP', 'PIZ']
LOSSY = {'PXR24': 2e-6, 'B44': 0.02, 'B44A': 0.02, 'DWAA': 0.02, 'DWAB': 0.02}


def make(c):
    def write(name, channels, order, header, tolerance=0):
        with c.variant(name):
            OpenEXR.File(header, {k: np.ascontiguousarray(v) for k, v in channels.items()}).write(str(c.path(name)))
            with OpenEXR.File(str(c.path(name)), separate_channels=True) as f:
                read = {k: v.pixels for k, v in f.channels().items()}
            c.add(name, np.stack([read[k].astype('f8') for k in order], -1), tolerance=tolerance)

    def header(codec, tiled=False, **more):
        h = dict(type=OpenEXR.tiledimage if tiled else OpenEXR.scanlineimage, compression=getattr(OpenEXR, f'{codec}_COMPRESSION'), **more)
        if tiled:
            t = OpenEXR.TileDescription()
            t.xSize = t.ySize = 16
            h['tiles'] = t
        return h

    for codec, dt, order, tiled in itertools.product(LOSSLESS + list(LOSSY), ['f2', 'f4', 'u4'], ['Y', 'RGB', 'RGBA'], [False, True]):
        if codec in LOSSY and dt == 'u4':
            continue
        lossless = codec in LOSSLESS or (codec in ('B44', 'B44A') and dt == 'f4') or (codec == 'PXR24' and dt == 'f2')
        make_plane = (lambda i: samples(dt, H, W, seed=f'plane{i}')) if lossless else (lambda i: smooth(dt, H, W, 4)[..., i])
        write(f'{codec.lower()}-{dt}-{order}-{"tile" if tiled else "scan"}.exr', {k: make_plane(i) for i, k in enumerate(order)}, order,
              header(codec, tiled), 0 if lossless else LOSSY[codec])
    planes = [samples('f4', H, W, seed=f'part{i}') for i in range(6)]
    # The colour layer is shown, whatever sorts before it.
    write('layers.exr', dict(zip(['R', 'G', 'B', 'albedo.R', 'albedo.G', 'albedo.B'], planes)), 'RGB', header('ZIP'))
    window = dict(dataWindow=(np.array([-7, -13], 'i4'), np.array([W - 8, H - 14], 'i4')), displayWindow=(np.array([0, 0], 'i4'), np.array([29, 29], 'i4')))
    for codec in ('ZIP', 'PIZ'):
        write(f'window-{codec.lower()}.exr', dict(zip('RGB', planes)), 'RGB', header(codec, **window))
        write(f'decreasing-{codec.lower()}.exr', dict(zip('RGB', planes)), 'RGB', header(codec, lineOrder=OpenEXR.DECREASING_Y))
