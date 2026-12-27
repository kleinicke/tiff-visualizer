"""Zeiss CZI, Leica LIF, Nikon ND2 and Becker & Hickl SDT.

No library writes the first three, so these are minimal files of our own that
czifile, readlif and nd2 open; what those readers return is the reference.
"""
import itertools
import struct

import czifile
import imagecodecs
import nd2
import numpy as np
import sdtfile
from readlif.reader import LifFile

from corpus import H, W, samples


def make(c):
    make_czi(c)
    make_lif(c)
    make_nd2(c)
    make_sdt(c)


# ---- CZI ----

PIXEL_TYPES = {('u1', 1): 0, ('u2', 1): 1, ('f4', 1): 2, ('u1', 3): 3, ('u2', 3): 4}


def czi_segment(name, body):
    body += b'\0' * (-len(body) % 32)
    return name.encode().ljust(16, b'\0') + struct.pack('<qq', len(body), len(body)) + body


def czi(tiles):
    """`tiles`: (samples in stored order, x, y, {axis: index}, compression, encoded bytes)."""
    out, entries, at = [], [], 32 + 512
    for data, x, y, axes, compression, encoded in tiles:
        n = data.shape[2] if data.ndim == 3 else 1
        dims = [('X', x, data.shape[1]), ('Y', y, data.shape[0])] + [(axis, index, 1) for axis, index in axes.items()]
        entry = b'DV' + struct.pack('<iqii', PIXEL_TYPES[data.dtype.str[1:], n], at, 0, compression) + bytes(6) + struct.pack('<i', len(dims))
        for axis, start, size in dims:
            entry += axis.encode().ljust(4, b'\0') + struct.pack('<iifi', start, size, float(start), size)
        entries.append(entry)
        out.append(czi_segment('ZISRAWSUBBLOCK', (struct.pack('<iiq', 0, 0, len(encoded)) + entry).ljust(256, b'\0') + encoded))
        at += len(out[-1])
    xml = b'<ImageDocument><Metadata/></ImageDocument>'
    out.append(czi_segment('ZISRAWMETADATA', struct.pack('<ii', len(xml), 0).ljust(256, b'\0') + xml))
    out.append(czi_segment('ZISRAWDIRECTORY', struct.pack('<i', len(entries)).ljust(128, b'\0') + b''.join(entries)))
    head = struct.pack('<iiii', 1, 0, 0, 0) + b'\1' * 32 + struct.pack('<iqqiq', 0, at + len(out[-2]), at, 0, 0)
    return czi_segment('ZISRAWFILE', head.ljust(512, b'\0')) + b''.join(out)


def make_czi(c):
    def zstd1(raw, split):
        if split:
            raw = raw[0::2] + raw[1::2]
        return (b'\3\1\1' if split else b'\1') + imagecodecs.zstd_encode(raw)

    codecs = dict(raw=(0, lambda a: a.tobytes()), jxr=(4, lambda a: imagecodecs.jpegxr_encode(a, level=1.0)),
                  zstd0=(5, lambda a: imagecodecs.zstd_encode(a.tobytes())),
                  zstd1=(6, lambda a: zstd1(a.tobytes(), False)), zstd1split=(6, lambda a: zstd1(a.tobytes(), True)))
    for (dt, n), (codec, (number, encode)) in itertools.product(PIXEL_TYPES, codecs.items()):
        # imagecodecs cannot write the BGR pixel formats Zeiss uses for colour.
        if (codec == 'zstd1split' and dt != 'u2') or (codec == 'jxr' and (dt == 'f4' or n == 3)):
            continue
        name = f'{dt}-{n}ch-{codec}.czi'
        with c.variant(name):
            channels = [0] if n == 3 else [0, 1]
            planes = {(z, ch): samples(dt, H, W, *([3] if n == 3 else []), seed=f'{z}{ch}') for z in range(2) for ch in channels}
            c.path(name).write_bytes(czi([
                (part, x, 0, dict(C=ch, Z=z), number, bytes(encode(np.ascontiguousarray(part))))
                for (z, ch), plane in planes.items() for x, part in ((0, plane[:, :20]), (20, plane[:, 20:]))]))
            with czifile.CziFile(c.path(name)) as f:
                read = f.asarray().reshape(2, len(channels), H, W, n)
            for (z, ch), plane in planes.items():
                # Colour is stored BGR; czifile and the viewer both show RGB.
                stored = read[z, ch, ..., ::-1] if n == 3 else read[z, ch, ..., 0]
                assert np.array_equal(stored, plane, equal_nan=True), 'czifile reads other samples'
                c.add(name, read[z, ch], decoder='czi', label=f'{name}#z{z}c{ch}',
                      options={'indices': {'Z': z, 'C': ch}})


# ---- LIF ----

def make_lif(c):
    for dt, channels in itertools.product(['u1', 'u2'], [1, 2]):
        name = f'{dt}-{channels}ch.lif'
        with c.variant(name):
            a = samples(dt, 2, 3, channels, H, W)  # T, Z, C, Y, X
            size = a.itemsize
            plane = H * W * size
            dims = [(1, W, size), (2, H, W * size), (3, 3, plane * channels), (4, 2, 3 * plane * channels)]
            xml = ('<LMSDataContainerHeader Version="2"><Element Name="corpus.lif"><Memory Size="0" MemoryBlockID="MemBlock_0"/><Children>'
                   '<Element Name="series" UniqueID="u"><Data><Image TextDescription=""><ImageDescription><Channels>'
                   + ''.join(f'<ChannelDescription DataType="0" ChannelTag="0" Resolution="{size * 8}" NameOfMeasuredQuantity="" Min="0" Max="1" Unit="" '
                             f'LUTName="Gray" IsLUTInverted="0" BytesInc="{i * plane}" BitInc="0"/>' for i in range(channels))
                   + '</Channels><Dimensions>'
                   + ''.join(f'<DimensionDescription DimID="{d}" NumberOfElements="{n}" Origin="0" Length="1e-5" Unit="m" BitInc="0" BytesInc="{inc}"/>' for d, n, inc in dims)
                   + f'</Dimensions></ImageDescription></Image></Data><Memory Size="{a.nbytes}" MemoryBlockID="MemBlock_1"/><Children/></Element>'
                   '</Children></Element></LMSDataContainerHeader>')
            block = 'MemBlock_1'
            text = xml.encode('utf-16-le')
            c.path(name).write_bytes(
                struct.pack('<IIBI', 0x70, len(text) + 5, 0x2A, len(xml)) + text
                + struct.pack('<IIBQBI', 0x70, 14 + 2 * len(block), 0x2A, a.nbytes, 0x2A, len(block)) + block.encode('utf-16-le') + a.tobytes())
            image = LifFile(str(c.path(name))).get_image(0)
            for t, z, ch in itertools.product([0, 1], [0, 2], range(channels)):
                read = np.asarray(image.get_frame(z=z, t=t, c=ch))
                assert np.array_equal(read, a[t, z, ch]), 'readlif reads other samples'
                c.add(name, read, decoder='lif', label=f'{name}#t{t}z{z}c{ch}', options={'indices': {'S': 0, 'T': t, 'Z': z, 'C': ch}})


# ---- ND2 ----

def lv(kind, name, payload):
    return bytes([kind, len(name) + 1]) + (name + '\0').encode('utf-16-le') + payload


def u32(name, v):
    return lv(3, name, struct.pack('<I', v))


def f64(name, v):
    return lv(6, name, struct.pack('<d', v))


def text(name, v):
    return lv(8, name, (v + '\0').encode('utf-16-le'))


def level(name, items):
    head = lv(11, name, b'')
    body, start = b''.join(items), len(head) + 12
    offsets = [start + sum(len(i) for i in items[:k]) for k in range(len(items))]
    return head + struct.pack('<IQ', len(items), start + len(body)) + body + struct.pack(f'<{len(items)}Q', *offsets)


def nd2_loop(kind, parameters, inner=None):
    items = [u32('eType', kind), text('wsApplicationDesc', ''), level('uLoopPars', parameters), u32('uiRepeatCount', 1), u32('uiNextLevelCount', int(bool(inner)))]
    return items + ([level('ppNextLevelEx', [level('', inner)])] if inner else [])


def nd2_file(frames, experiment, significant):
    count, h, w, n = frames.shape
    bits = frames.itemsize * 8
    out = bytearray(struct.pack('<IIQ', 0x0ABECEDA, 32, 64) + b'ND2 FILE SIGNATURE CHUNK NAME01!' + b'Ver3.0'.ljust(64, b'\0'))
    chunks = []

    def add(name, payload, padded=False):
        out.extend(bytes(-len(out) % 4096))
        chunks.append((name, len(out), len(payload)))
        label = (name.encode() + b'\0').ljust(4096 - 24 if padded else 0, b'\0')
        out.extend(struct.pack('<IIQ', 0x0ABECEDA, len(label), len(payload)) + label + payload)

    add('ImageAttributesLV!', level('SLxImageAttributes', [
        u32('uiWidth', w), u32('uiWidthBytes', w * n * bits // 8), u32('uiHeight', h), u32('uiComp', n), u32('uiBpcInMemory', bits),
        u32('uiBpcSignificant', significant), u32('uiSequenceCount', count), u32('uiTileWidth', w), u32('uiTileHeight', h),
        lv(2, 'eCompression', struct.pack('<i', 2)), f64('dCompressionParam', -1), u32('uiVirtualComponents', n),
        u32('ePixelType', 2 if frames.dtype.kind == 'f' else 1)]))
    for i, frame in enumerate(frames):
        add(f'ImageDataSeq|{i}!', struct.pack('<d', 1000 * i) + frame.tobytes(), padded=True)
    planes = [level(f'a{i}', [u32('uiCompCount', 1), u32('uiSampleIndex', i), u32('uiColor', 0xff << 8 * i), text('sDescription', f'Ch{i}'),
                              text('sOpticalConfigName', f'Ch{i}')]) for i in range(n)]
    add('ImageMetadataSeqLV|0!', level('SLxPictureMetadata', [
        f64('dTimeMSec', 0), f64('dTimeAbsolute', 2459000.5), lv(1, 'bCalibrated', b'\1'), f64('dCalibration', 0.5), f64('dAspect', 1),
        level('sPicturePlanes', [u32('uiCount', n), u32('uiCompCount', n), level('sPlaneNew', planes)])]))
    add('ImageMetadataLV!', level('SLxExperiment', experiment))
    out.extend(bytes(-len(out) % 4096))
    at = len(out)
    table = b''.join(name.encode() + struct.pack('<QQ', where, size) for name, where, size in chunks)
    table += b'ND2 CHUNK MAP SIGNATURE 0000001!' + struct.pack('<QQ', at, 0)
    out.extend(struct.pack('<IIQ', 0x0ABECEDA, 33, len(table)) + b'ND2 FILEMAP SIGNATURE NAME 0001!\0' + table)
    out.extend(b'ND2 CHUNK MAP SIGNATURE 0000001!' + struct.pack('<Q', at))
    return bytes(out)


def make_nd2(c):
    z_loop = nd2_loop(4, [u32('uiCount', 3), f64('dZLow', 0), f64('dZHigh', 2), f64('dZStep', 1), f64('dZHome', 0), lv(2, 'iType', struct.pack('<i', 0))])
    experiment = nd2_loop(1, [u32('uiCount', 2), f64('dStart', 0), f64('dPeriod', 1000), f64('dDuration', 2000)], z_loop)
    for (dt, significant), n in itertools.product([('u1', 8), ('u2', 16), ('u2', 12), ('f4', 32)], [1, 2]):
        name = f'{dt}-{significant}bit-{n}ch.nd2'
        with c.variant(name):
            frames = samples(dt, 6, H, W + 1, n, special=False)
            if significant == 12:
                frames &= 4095
            c.path(name).write_bytes(nd2_file(frames, experiment, significant))
            with nd2.ND2File(c.path(name)) as f:
                sizes, read = dict(f.sizes), f.asarray()
            assert (sizes.get('T'), sizes.get('Z')) == (2, 3), f'nd2 reads the axes as {sizes}'
            read = read.reshape(2, 3, n, H, W + 1)
            assert np.array_equal(read, np.moveaxis(frames, -1, 1).reshape(read.shape)), 'nd2 reads other samples'
            for t, z, ch in itertools.product([0, 1], [0, 2], range(n)):
                c.add(name, read[t, z, ch], decoder='nd2', label=f'{name}#t{t}z{z}c{ch}', options={'indices': {'T': t, 'Z': z, 'C': ch}})


# ---- SDT ----

def make_sdt(c):
    for dt, compress in itertools.product(['u2', 'u4'], [False, True]):
        name = f'{dt}{"-zip" if compress else ""}.sdt'
        with c.variant(name):
            counts = (samples(dt, H, W, 16) % 200).astype(dt)
            sdtfile.sdtwrite(c.path(name), counts, 12.5e-9, compress=compress)
            with sdtfile.SdtFile(c.path(name)) as f:
                read = np.asarray(f.blocks[0].asarray()).reshape(H, W, 16)
            # The view it opens on: photons per pixel.
            c.add(name, read.sum(-1), decoder='sdt')
