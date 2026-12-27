"""What psd-tools makes of single adjustments, as test/goldens/psd-adjustments.json.

psd-tools measured its formulas against Photoshop, which leaves no other
reference that runs without it. Run this again after raising psd-tools:

    python scripts/differential/make_psd_adjustments.py
"""
import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from psd_tools.composite import adjustments as psd
from psd_tools.constants import ColorMode

IDENTITY = dict(input_floor=0, input_ceiling=255, gamma=100, output_floor=0, output_ceiling=255)
RANGES = {
    'reds': (315, 345, 15, 45), 'yellows': (15, 45, 75, 105), 'greens': (75, 105, 135, 165),
    'cyans': (135, 165, 195, 225), 'blues': (195, 225, 255, 285), 'magentas': (255, 285, 315, 345),
}


def pixels(top):
    steps = [0, 40, 128, 200, 255]
    colors = [[r, g, b] for r in steps for g in steps for b in steps]
    return np.array(colors + [[v, v, v] for v in range(3, 255, 12)], dtype=np.float64)[None] / 255 * top


def levels(**channels):
    def record(name):
        given = channels.get(name, {})
        names = dict(shadowInput='input_floor', highlightInput='input_ceiling', shadowOutput='output_floor', highlightOutput='output_ceiling')
        values = {**IDENTITY, **{names[key]: value for key, value in given.items() if key in names}}
        values['gamma'] = given.get('midtoneInput', 1) * 100
        return SimpleNamespace(**values)
    return {'type': 'levels', **channels}, psd.apply_levels, dict(_data=[record(name) for name in ('rgb', 'red', 'green', 'blue')])


def curves(**channels):
    points = {index: channels[name] for index, name in enumerate(('rgb', 'red', 'green', 'blue')) if name in channels}
    return ({'type': 'curves', **{name: [dict(input=x, output=y) for x, y in value] for name, value in channels.items()}},
            psd.apply_curves, dict(points=points))


def brightness(b, c, legacy=False):
    return ({'type': 'brightness/contrast', 'brightness': b, 'contrast': c, 'useLegacy': legacy},
            psd.apply_brightnesscontrast, dict(brightness=b, contrast=c, use_legacy=legacy))


def exposure(e, offset, gamma):
    return {'type': 'exposure', 'exposure': e, 'offset': offset, 'gamma': gamma}, psd.apply_exposure, dict(exposure=e, exposure_offset=offset, gamma=gamma)


def hue(master=(0, 0, 0), colorize=None, **bands):
    def named(values, edges=()):
        return dict(zip('abcd', edges)) | dict(hue=values[0], saturation=values[1], lightness=values[2])
    adjustment = {'type': 'hue/saturation', 'master': named(master), **{name: named(values, RANGES[name]) for name, values in bands.items()}}
    if colorize:
        adjustment |= dict(colorize=named(colorize), colorizeEnabled=True)
    data = SimpleNamespace(enable=bool(colorize), colorization=colorize or (0, 0, 0), master=master, items=[(RANGES[name], values) for name, values in bands.items()])
    return adjustment, psd.apply_huesaturation, dict(_data=data)


def black_and_white(tint=None, **sliders):
    values = dict(reds=40, yellows=60, greens=40, cyans=60, blues=20, magentas=80) | sliders
    adjustment = {'type': 'black & white', **values}
    if tint:
        adjustment |= dict(useTint=True, tintColor=dict(zip('rgb', tint)))
    return adjustment, psd.apply_blackandwhite, dict(
        {name[:-1]: value for name, value in values.items()}, use_tint=bool(tint),
        tint_color=dict(zip((b'Rd  ', b'Grn ', b'Bl  '), tint)) if tint else None)


CASES = [
    levels(rgb=dict(shadowInput=20, highlightInput=230, midtoneInput=1.4, shadowOutput=10, highlightOutput=240), red=dict(midtoneInput=0.6), blue=dict(shadowInput=60)),
    curves(rgb=[(0, 0), (64, 30), (190, 220), (255, 255)], red=[(0, 40), (128, 100), (255, 230)], green=[(30, 0), (90, 200), (120, 60), (220, 255)]),
    brightness(60, 0), brightness(-90, 30), brightness(0, -50), brightness(150, 100),
    brightness(40, 35, True), brightness(-30, -60, True),
    exposure(1, 0, 1), exposure(-1.5, 0.05, 1.3), exposure(0.4, -0.1, 0.7),
    ({'type': 'invert'}, psd.apply_invert, {}),
    hue((30, 0, 0)), hue((-70, 45, 0)), hue((0, -60, 0)), hue((0, 0, 35)), hue((20, 10, -40)),
    hue(colorize=(210, 40, 15)), hue(colorize=(20, 80, -25)),
    hue(reds=(40, 0, 0), greens=(0, -70, 0)), hue(blues=(0, 0, 50), yellows=(0, 0, -45)), hue((10, 20, 5), cyans=(-30, -40, 0)),
    black_and_white(), black_and_white(reds=-50, yellows=120, cyans=200), black_and_white(tint=(225, 211, 179)),
    *[({'type': 'posterize', 'levels': n}, psd.apply_posterize, dict(posterize=n)) for n in (2, 4, 7, 32)],
    *[({'type': 'threshold', 'level': n}, psd.apply_threshold, dict(threshold=n)) for n in (1, 90, 128, 255)],
]

if __name__ == '__main__':
    output = {'source': 'psd-tools, see scripts/differential/make_psd_adjustments.py', 'depths': []}
    for depth, top in ((8, 255), (16, 65535)):
        image = np.rint(pixels(top))
        cases = []
        for adjustment, apply, fields in CASES:
            layer = SimpleNamespace(_psd=SimpleNamespace(depth=depth), **fields)
            result = np.clip(apply((image / top).astype(np.float32), ColorMode.RGB, layer), 0, 1)
            cases.append({'adjustment': adjustment, 'pixels': np.rint(result * top).astype(int).ravel().tolist()})
        output['depths'].append({'typeMax': top, 'pixels': image.astype(int).ravel().tolist(), 'cases': cases})
    path = Path(__file__).parents[2] / 'test/goldens/psd-adjustments.json'
    path.write_text(json.dumps(output, separators=(',', ':')) + '\n')
    print(f'{path.name}: {len(CASES)} adjustments, {path.stat().st_size} bytes')
