#!/usr/bin/env python3
"""Write the comparison corpus: python scripts/differential/make.py OUT [format ...]"""
import importlib
import sys
import warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from corpus import Corpus  # noqa: E402


def build(root, name):
    warnings.simplefilter('ignore')
    corpus = Corpus(root, name)
    importlib.import_module(f'make_{name}').make(corpus)
    return corpus.finish()


if __name__ == '__main__':
    root = Path(sys.argv[1])
    # Other make_*.py scripts write goldens for the tests and have no corpus.
    names = sys.argv[2:] or sorted(p.stem[5:] for p in Path(__file__).parent.glob('make_*.py')
                                   if '\ndef make(' in p.read_text(encoding='utf-8'))
    root.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor() as pool:
        skipped = sum(job.result() for job in [pool.submit(build, root, name) for name in names])
    # A variant that silently disappears would be a check that silently stopped.
    sys.exit(1 if skipped else 0)
