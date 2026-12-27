"""What GIMP 2.10 makes of every layer mode and composite setting, as test/goldens/gimp-blends.json.

Needs `gimp-console-2.10` (Debian and Ubuntu: `apt install gimp`), which draws
the reference pictures in about a minute:

    python scripts/differential/make_gimp_blends.py
"""
import base64
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

ROOT = Path(__file__).parents[2]
WIDTH, HEIGHT = 16, 10
# GimpLayerMode: the modes of GIMP 2.8, then those of 2.10 but for Behind, Erase and their kin.
LEGACY = [0, *range(3, 22)]
MODERN = [*range(23, 29), *range(30, 57)]
# mode, opacity, composite space, blend space (1 linear, 2 perceptual), composite mode (1 union, 2 clip to backdrop)
CASES = [(mode, 60, 0, 0, 0) for mode in LEGACY + MODERN] + [
    (mode, 75, *settings) for mode in (28, 30, 31, 33, 44) for settings in [(1, 1, 1), (1, 2, 2), (2, 1, 1), (2, 2, 2), (2, 0, 0)]
]

SCRIPT = """
(define (reference name mode opacity space blend region)
  (let* ((image (car (gimp-file-load 1 "{folder}/below.png" "below.png")))
         (layer (car (gimp-file-load-layer 1 image "{folder}/layer.png"))))
    (gimp-image-insert-layer image layer 0 0)
    (gimp-layer-set-mode layer mode)
    (gimp-layer-set-opacity layer opacity)
    (if (> space 0) (gimp-layer-set-composite-space layer space))
    (if (> blend 0) (gimp-layer-set-blend-space layer blend))
    (if (> region 0) (gimp-layer-set-composite-mode layer region))
    (file-png-save 1 image (car (gimp-image-merge-visible-layers image 1)) name "x" 0 9 0 0 0 0 0)
    (gimp-image-delete image)))
"""


def pixels(seed):
    """Random colors, some gray or at the ends of the range, over every kind of alpha."""
    random = np.random.default_rng(seed)
    color = random.integers(0, 256, (HEIGHT, WIDTH, 3))
    color[random.random((HEIGHT, WIDTH, 3)) < 0.12] = 0
    color[random.random((HEIGHT, WIDTH, 3)) < 0.12] = 255
    gray = random.random((HEIGHT, WIDTH)) < 0.1
    color[gray] = color[gray][:, :1]
    alpha = random.integers(1, 256, (HEIGHT, WIDTH, 1))
    alpha[:, : WIDTH // 2] = 255
    alpha[-1, -3:] = 0
    return np.concatenate([color, alpha], axis=2).astype(np.uint8)


def encoded(array):
    return base64.b64encode(array.tobytes()).decode()


def main():
    images = {'below': pixels(1), 'layer': pixels(2)[:, ::-1]}
    with TemporaryDirectory() as folder:
        for name, array in images.items():
            Image.fromarray(array, 'RGBA').save(f'{folder}/{name}.png')
        calls = [f'(reference "{folder}/{index}.png" {" ".join(map(str, case))})' for index, case in enumerate(CASES)]
        Path(folder, 'run.scm').write_text(SCRIPT.replace('{folder}', folder) + '\n'.join(calls), encoding='utf-8')
        subprocess.run(['gimp-console-2.10', '-idf', '--batch-interpreter', 'plug-in-script-fu-eval',
                        '-b', f'(load "{folder}/run.scm")', '-b', '(gimp-quit 1)'], check=True, stdout=subprocess.DEVNULL)
        cases = [
            dict(zip(('mode', 'opacity', 'compositeSpace', 'blendSpace', 'compositeMode'), case),
                 result=encoded(np.asarray(Image.open(f'{folder}/{index}.png').convert('RGBA'))))
            for index, case in enumerate(CASES)
        ]
    lines = ',\n'.join('\t\t' + json.dumps(case) for case in cases)
    text = f'{{\n\t"width": {WIDTH},\n\t"height": {HEIGHT},\n'
    text += ''.join(f'\t"{name}": "{encoded(array)}",\n' for name, array in images.items())
    (ROOT / 'test/goldens/gimp-blends.json').write_text(f'{text}\t"cases": [\n{lines}\n\t]\n}}\n', encoding='utf-8')
    print(f'{len(cases)} cases')


if __name__ == '__main__':
    main()
