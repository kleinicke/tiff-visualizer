"""PSD and OpenRaster: the stored composite, 8-bit RGBA as the viewer shows it."""
import io
import itertools
import zipfile

import numpy as np
from PIL import Image
from psd_tools import PSDImage
from psd_tools.constants import Compression

from corpus import H, W, samples, smooth


def make(c):
    for mode, codec in itertools.product(['L', 'RGB', 'CMYK'], ['RAW', 'RLE']):
        name = f'{mode}-{codec.lower()}.psd'
        with c.variant(name):
            n = {'L': 1, 'RGB': 3, 'CMYK': 4}[mode]
            data = samples('u1', H, W, n) if mode != 'CMYK' else smooth('u1', H, W, n)
            PSDImage.frompil(Image.fromarray(data[..., 0] if n == 1 else data, mode), getattr(Compression, codec)).save(str(c.path(name)))
            image = PSDImage.open(str(c.path(name))).topil(apply_icc=False)
            if mode == 'CMYK':
                continue
            c.add(name, np.asarray(image.convert('RGBA')), decoder='psd')
    with c.variant('merged.ora'):
        merged = Image.fromarray(samples('u1', H, W, 3))
        with zipfile.ZipFile(c.path('merged.ora'), 'w') as z:
            def store(name, image):
                out = io.BytesIO()
                image.save(out, 'PNG')
                z.writestr(name, out.getvalue())
            z.writestr('mimetype', 'image/openraster')
            z.writestr('stack.xml', f'<image w="{W}" h="{H}"><stack><layer src="data/layer0.png" x="0" y="0"/></stack></image>')
            store('data/layer0.png', merged)
            store('mergedimage.png', merged)
        c.add('merged.ora', np.asarray(merged.convert('RGBA')), decoder='ora')
