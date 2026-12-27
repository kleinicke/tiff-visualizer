#!/usr/bin/env -S uv run --quiet --with-requirements scripts/differential/requirements.txt --script
"""Regenerate `synthetic-regions.nd2`: regions and binary layers in an ND2.

Two time points (0 and 1000 ms) of two stage positions, 48 x 32 pixels. No
library writes ND2, so the file is built with the helpers of
`scripts/differential/make_microscopy.py`, and the `nd2` package must read the
objects and regions that went in. `synthetic-regions.expected.json` holds, for
each frame, the pixels of every object of the binary layer "Nuclei".
"""
import json
import struct
import sys
import zlib
from pathlib import Path

import nd2
import numpy as np

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT / "scripts" / "differential"))
from make_microscopy import f64, level, lv, nd2_file, nd2_loop, text, u32  # noqa: E402

OUT = ROOT / "test-samples" / "scientific"
W, H = 48, 32
RECTANGLE, ELLIPSE, POLYGON, BEZIER, CIRCLE = 3, 4, 5, 6, 9


def flag(name, value):
    return lv(1, name, bytes([value]))


def state(time, centre, box=(0, 0), points=(), rotation=0.0, enabled=1):
    return [f64("m_dTimeMs", time), flag("m_bEnabled", enabled), f64("m_dCenterX", centre[0]), f64("m_dCenterY", centre[1]),
            f64("m_dCenterZ", 0), f64("m_dRotationZ", rotation),
            level("m_sBoxShape", [f64("m_dSizeX", box[0]), f64("m_dSizeY", box[1]), f64("m_dSizeZ", 0)]),
            level("m_sExtrudedShape", [f64("m_dSizeZ", 0), u32("m_vectBasePoints_Size", len(points)),
                                       *(level(f"m_vectBasePoints_{i}", [f64("x", x), f64("y", y)]) for i, (x, y) in enumerate(points))])]


def region(number, shape, label, colour, *states):
    info = level("m_sInfo", [u32("m_uiShapeType", shape), u32("m_uiInterpType", 1), u32("m_uiCookie", 0), u32("m_uiColor", colour),
                             text("m_wsLabel", label), u32("m_uiScope", 1)])
    return [u32("m_uiId", number), info, text("m_wsGUID", f"{{{number}}}"), u32("m_vectAnimParams_Size", len(states)),
            *(level(f"m_vectAnimParams_{i}", s) for i, s in enumerate(states))]


def roi_chunk():
    shared = [
        region(1, RECTANGLE, "Cell", 0x0000FF, state(0, (-0.5, -0.5), (0.5, 0.25))),
        region(2, ELLIPSE, "Moving", 0x00FF00, state(0, (0, 0), (0.25, 0.5)), state(1000, (0.5, 0.25), (0.25, 0.5))),
        region(3, POLYGON, "", 0xFF0000, state(0, (0.5, 0.5), points=[(-0.25, -0.25), (0.25, -0.25), (0, 0.25)])),
        region(4, BEZIER, "Curve", 0, state(0, (0, 0), points=[(0, 0), (0.1, 0.1), (0.2, 0)])),
        region(5, RECTANGLE, "Off", 0, state(0, (0, 0), (0.5, 0.5), enabled=0)),
    ]
    second = region(6, CIRCLE, "Bleach", 0x00FFFF, state(0, (0, 0), (8 / W * 2, 8 / H * 2)))
    return level("RoiMetadata_v1", [
        u32("m_vectGlobal_Size", len(shared)), *(level(f"m_vectGlobal_{i}", r) for i, r in enumerate(shared)),
        u32("m_vect2PerMPoint_Size", 2), level("m_vect2PerMPoint_0", [u32("Size", 0)]),
        level("m_vect2PerMPoint_1", [u32("Size", 1), level("0", second)])])


def objects(frame):
    """Label image: a square with a hole, and an object of two parts that touches the right edge."""
    labels = np.zeros((H, W), np.uint16)
    labels[4 + frame:12 + frame, 5:15] = 1
    labels[7 + frame:9 + frame, 8:11] = 0
    if frame != 2:
        labels[20:24, 40:48] = 7
        labels[26, 44:46] = 7
    return labels


def mask_chunk(labels):
    body = b""
    numbers = [n for n in np.unique(labels) if n]
    for n in numbers:
        rows = b""
        used = np.flatnonzero((labels == n).any(axis=1))
        columns = np.flatnonzero((labels == n).any(axis=0))
        for y in used:
            edges = np.flatnonzero(np.diff(np.pad(labels[y] == n, 1).astype(np.int8)))
            runs = edges.reshape(-1, 2)
            rows += struct.pack("<II", y, len(runs)) + b"".join(struct.pack("<II", a, b - a) for a, b in runs)
        body += struct.pack("<9I", n, columns[0], used[0], columns[-1], used[-1], len(rows) + 36, len(used), 0, 0) + rows
    stream = struct.pack("<7I", 3, W, H, len(numbers), len(body), 0, 0) + body
    return struct.pack("<I", len(stream)) + zlib.compress(stream)


def layer_list():
    item = ('<BinaryItem runtype="CLxListVariant"><Name runtype="CLxStringW" value="{0}"/><FileTag runtype="CLxStringW" value="{1}"/>'
            '<Color runtype="lx_uint32" value="{2}"/><ColorMode runtype="lx_uint32" value="0"/><State runtype="lx_uint32" value="1"/>'
            '<BinLayerID runtype="lx_uint32" value="{3}"/></BinaryItem>')
    return ('<?xml version="1.0" encoding="UTF-8"?><variant version="1.0"><BinaryMetadata_v1 runtype="CLxListVariant">'
            + item.format("Nuclei", "RleZipBinarySequence_1_v1", 0x00FF80, 1) + item.format("Unused", "RleZipBinarySequence_2_v1", 255, 2)
            + "</BinaryMetadata_v1></variant>").encode()


positions = level("Points", [level(f"i{i:010}", [f64("dPosX", 100 * i), f64("dPosY", 0), f64("dPosZ", 0), text("dPosName", name)])
                             for i, name in enumerate(["Left", "Right"])])
experiment = nd2_loop(1, [u32("uiCount", 2), f64("dStart", 0), f64("dPeriod", 1000), f64("dDuration", 2000)],
                      nd2_loop(2, [u32("uiCount", 2), positions]))
y, x = np.mgrid[:H, :W]
frames = np.stack([(1000 * f + 10 * y + x)[..., None] for f in range(4)]).astype(np.uint16)
masks = {f"CustomDataSeq|RleZipBinarySequence_1_v1|{f}!": mask_chunk(objects(f)) for f in range(4)}
masks |= {f"CustomDataSeq|RleZipBinarySequence_2_v1|{f}!": b"\0" for f in range(4)}
target = OUT / "synthetic-regions.nd2"
target.write_bytes(nd2_file(frames, experiment, 16, page=256, extra={
    "CustomData|RoiMetadata_v1!": roi_chunk(), "CustomDataVar|BinaryMetadata_v1!": layer_list(), **masks}))

with nd2.ND2File(target) as file:
    assert dict(file.sizes) == {"T": 2, "P": 2, "Y": H, "X": W}, file.sizes
    nuclei = file.binary_data[0]
    assert nuclei.name == "Nuclei"
    for f in range(4):
        assert np.array_equal(nuclei.data[f], objects(f)), "nd2 reads other objects"
    read = file.rois.values()
    assert [(r.info.label, int(r.info.shapeType)) for r in read] == [
        ("Cell", 3), ("Moving", 4), ("", 5), ("Curve", 6), ("Off", 3), ("Bleach", 9)], read
expected = [{str(n): np.flatnonzero(objects(f) == n).tolist() for n in np.unique(objects(f)) if n} for f in range(4)]
(OUT / "synthetic-regions.expected.json").write_text(json.dumps(expected, separators=(",", ":")) + "\n")
