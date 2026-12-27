"""What psd-tools makes of two opaque layers in each blend mode, as test/goldens/blend-modes.json.

Run this again after raising psd-tools (see make_psd_adjustments.py):

    python scripts/differential/make_blend_modes.py
"""
import json
from itertools import product
from pathlib import Path

import numpy as np
from psd_tools.composite.blend import BLEND_FUNC
from psd_tools.constants import BlendMode

# The viewer's own Subtract and Divide are raw arithmetic.
NAMES = {BlendMode.SUBTRACT: 'photoshop-subtract', BlendMode.DIVIDE: 'photoshop-divide'}
SKIPPED = {BlendMode.PASS_THROUGH, BlendMode.DISSOLVE}


def pairs():
    """Every pair of some grays, then colors over colors."""
    steps = [0, 1, 40, 63, 64, 100, 127, 128, 155, 200, 254, 255]
    grays = [([b] * 3, [s] * 3) for b, s in product(steps, steps)]
    colors = [[255, 0, 0], [30, 200, 90], [12, 40, 230], [250, 240, 20], [128, 128, 128], [90, 60, 75], [255, 255, 255], [0, 0, 0]]
    below, source = zip(*grays, *product(colors, colors))
    return np.array(below), np.array(source)


if __name__ == '__main__':
    below, source = pairs()
    modes = {}
    for mode, blend in BLEND_FUNC.items():
        if mode in SKIPPED:
            continue
        result = blend((below[None] / 255).astype(np.float32), (source[None] / 255).astype(np.float32))
        modes[NAMES.get(mode, mode.name.lower().replace('_', ' '))] = np.rint(np.clip(result, 0, 1) * 255).astype(int).ravel().tolist()
    output = {'source': 'psd-tools, see scripts/differential/make_blend_modes.py', 'below': below.ravel().tolist(), 'layer': source.ravel().tolist(), 'modes': modes}
    path = Path(__file__).parents[2] / 'test/goldens/blend-modes.json'
    path.write_text(json.dumps(output, separators=(',', ':')) + '\n')
    print(f'{path.name}: {len(modes)} modes, {path.stat().st_size} bytes')
