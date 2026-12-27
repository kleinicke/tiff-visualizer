"""What psd-tools makes of fills and vector masks that a PSD stores as descriptions, as test/goldens/psd-fills.json.

ag-psd writes each case as a document, so node_modules has to be installed.
Run this again after raising psd-tools (see make_psd_adjustments.py):

    python scripts/differential/make_psd_fills.py
"""
import base64
import json
import subprocess
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from psd_tools import PSDImage

ROOT = Path(__file__).parents[2]
WIDTH, HEIGHT = 40, 28
WRITE = """
const { writePsd } = require('ag-psd');
const fs = require('fs');
for (const [index, children] of JSON.parse(fs.readFileSync(0, 'utf8')).entries()) {
	const data = new Uint8ClampedArray(%d * %d * 4);
	fs.writeFileSync(`${process.argv[1]}/${index}.psd`, Buffer.from(writePsd({ width: %d, height: %d, imageData: { width: %d, height: %d, data }, children }))); }
""" % (WIDTH, HEIGHT, WIDTH, HEIGHT, WIDTH, HEIGHT)

RED, BLUE, GOLD, TEAL = ({'r': r, 'g': g, 'b': b} for r, g, b in [(230, 30, 20), (20, 40, 240), (250, 200, 40), (0, 128, 120)])


def stops(*colors):
    return [{'color': color, 'location': at, 'midpoint': 0.5} for color, at in colors]


def gradient(**extra):
    return {
        'type': 'solid', 'name': 'g', 'smoothness': 1, 'style': 'linear', 'angle': 0, 'scale': 1,
        'colorStops': stops((RED, 0), (GOLD, 0.35), (BLUE, 1)),
        'opacityStops': [{'opacity': 1, 'location': 0, 'midpoint': 0.5}, {'opacity': 1, 'location': 1, 'midpoint': 0.5}],
        **extra,
    }


def knot(x, y, dx=0, dy=0):
    return {'linked': True, 'points': [x - dx, y - dy, x, y, x + dx, y + dy]}


def path(*knots, operation='combine', **extra):
    return {'open': False, 'fillRule': 'even-odd', 'knots': list(knots), **({'operation': operation} if operation else {}), **extra}


def box(left, top, right, bottom, **extra):
    return path(knot(left, top), knot(right, top), knot(right, bottom), knot(left, bottom), **extra)


def ellipse(x, y, rx, ry, **extra):
    k = 0.5522847498
    return path(knot(x, y - ry, k * rx, 0), knot(x + rx, y, 0, k * ry), knot(x, y + ry, -k * rx, 0), knot(x - rx, y, 0, -k * ry), **extra)


def cases():
    def fill(content, **extra):
        return [{'name': 'fill', 'vectorFill': content, **extra}]

    yield 'solid', fill({'type': 'color', 'color': RED})
    for name, color in {'cmyk': {'c': 200, 'm': 30, 'y': 90, 'k': 40}, 'hsb': {'h': 200 / 360, 's': 0.6, 'b': 0.8}, 'gray': {'k': 77}, 'lab': {'l': 0.6, 'a': 0.3, 'b': -0.4}}.items():
        yield f'solid {name}', fill({'type': 'color', 'color': color})
    for style, angle in product(['linear', 'radial', 'angle', 'reflected', 'diamond'], [0, 90, -37.5]):
        yield f'{style} at {angle}', fill(gradient(style=style, angle=angle))
    for method in ['perceptual', 'linear', 'smooth']:
        yield method, fill(gradient(interpolationMethod=method, angle=20))
    yield 'plain mix', fill(gradient(smoothness=0))
    yield 'scaled and moved', fill(gradient(scale=0.6, angle=130, offset={'x': 0.1, 'y': -0.2}))
    yield 'radial, reversed', fill(gradient(style='radial', scale=1.4, reverse=True))
    yield 'hard edge', fill(gradient(colorStops=stops((RED, 0), (GOLD, 0.5), (BLUE, 0.5), (TEAL, 1))))
    yield 'fading', fill(gradient(opacityStops=[{'opacity': 1, 'location': 0.2, 'midpoint': 0.5}, {'opacity': 0.1, 'location': 0.9, 'midpoint': 0.5}]))
    shapes = {
        # psd-tools cuts a shape at its bounds, rounded, so these end on whole pixels.
        'kite': [path(knot(5, 12.3), knot(17.6, 3), knot(34, 9.7), knot(21.2, 25))], 'ellipse': [ellipse(20, 13, 13, 9)], 'over the edge': [ellipse(2, 26, 15, 11)],
        'hole': [ellipse(20, 14, 15, 11), ellipse(21, 13, 6, 5, operation=None)],
        **{op: [ellipse(15, 13, 11, 9), box(14, 6.5, 35, 22, operation=op)] for op in ['combine', 'subtract', 'intersect', 'exclude']},
    }
    for name, paths in shapes.items():
        yield f'shape: {name}', fill({'type': 'color', 'color': TEAL}, vectorMask={'paths': paths})
    yield 'gradient in a shape', fill(gradient(angle=45), vectorMask={'paths': shapes['ellipse']})
    pixels = [value for y in range(20) for x in range(30) for value in (x * 8, y * 12, 90, 255)]
    yield 'pixels in a vector mask', [{'name': 'pixels', 'left': 3, 'top': 2, 'imageData': {'width': 30, 'height': 20, 'data': pixels}, 'vectorMask': {'paths': shapes['ellipse']}}]


if __name__ == '__main__':
    named = list(cases())
    results = []
    with TemporaryDirectory() as folder:
        subprocess.run(['node', '-e', WRITE, folder], input=json.dumps([layers for _, layers in named]), text=True, cwd=ROOT, check=True)
        for index, (name, layers) in enumerate(named):
            image = np.asarray(PSDImage.open(f'{folder}/{index}.psd').composite(force=True).convert('RGBA'))
            results.append({'name': name, 'layers': layers, 'rgba': base64.b64encode(image.tobytes()).decode()})
    output = {'source': 'psd-tools, see scripts/differential/make_psd_fills.py', 'width': WIDTH, 'height': HEIGHT, 'cases': results}
    target = ROOT / 'test/goldens/psd-fills.json'
    target.write_text(json.dumps(output, separators=(',', ':')) + '\n')
    print(f'{target.name}: {len(results)} cases, {target.stat().st_size} bytes')
