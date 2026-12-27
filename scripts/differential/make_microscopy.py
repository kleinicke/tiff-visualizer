"""Zeiss CZI, Leica LIF, Nikon ND2 and Becker & Hickl SDT.

No library writes the first three, so these are minimal files of our own that
czifile, readlif and nd2 open; what those readers return is the reference.
"""
import io
import itertools
import struct
import zlib
from pathlib import PurePath

import czifile
import imagecodecs
import liffile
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
        # Colour samples come last, the slices of a stack first.
        stack = data.ndim == 3 and data.shape[2] != 3
        n = data.shape[2] if data.ndim == 3 and not stack else 1
        rows, columns = data.shape[1:] if stack else data.shape[:2]
        dims = [('X', x, columns), ('Y', y, rows)] + [(axis, index, 1) for axis, index in axes.items()]
        if stack:
            dims.append(('Z', 0, data.shape[0]))
        entry = b'DV' + struct.pack('<iqii', {**PIXEL_TYPES, ('c8', 1): 10}[data.dtype.str[1:], n], at, 0, compression) + bytes(6) + struct.pack('<i', len(dims))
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

    # Acquisitions that do not fill a regular grid of single-plane tiles.
    def add(name, tiles, planes):
        with c.variant(name):
            c.path(name).write_bytes(czi(tiles))
            with czifile.CziFile(c.path(name)) as f:
                scene = next(iter(f.scenes.values()))
                read, axes = scene.asarray(), scene.dims
            for label, index, options, expected in planes:
                plane = read[tuple(slice(None) if axis in 'YX' else index.get(axis, 0) for axis in axes)]
                assert np.array_equal(plane.reshape(expected.shape), expected), f'czifile reads other samples: {label}'
                c.add(name, expected, decoder='czi', label=name + label, options={'indices': options} if options else None)

    a = samples('u2', 3, 2, H, W)  # Z, C, Y, X
    empty = np.zeros((H, W), 'u2')
    tile = lambda plane, x=0, y=0, **axes: (plane, x, y, axes, 0, plane.tobytes())
    # Channel 1 in the middle slice only: it is shown empty elsewhere, and the
    # file opens on its first tile where the lowest plane does not exist.
    add('sparse-grid.czi', [tile(a[z, 0], C=0, Z=z) for z in range(3)] + [tile(a[1, 1], C=1, Z=1)],
        [('#z1c1', dict(Z=1, C=1), dict(Z=1, C=1), a[1, 1]), ('#z2c1', dict(Z=2, C=1), dict(Z=2, C=1), empty)])
    add('sparse-start.czi', [tile(a[1, 0], C=0, Z=1), tile(a[0, 1], C=1, Z=0)],
        [('#opened', dict(Z=1, C=0), None, a[1, 0]), ('#z0c0', dict(), dict(Z=0, C=0), empty)])
    # A whole stack in one subblock, and a line scan whose rows are time points.
    add('stack-in-one-tile.czi', [(a[:, 0], 0, 0, {}, 0, a[:, 0].tobytes())],
        [(f'#z{z}', dict(Z=z), dict(Z=z), a[z, 0]) for z in range(3)])
    line = a[0, 0]
    with c.variant('line-scan.czi'):
        name = 'line-scan.czi'
        c.path(name).write_bytes(czi([(line[t:t + 1], 0, 0, dict(T=t), 0, line[t].tobytes()) for t in range(H)]))
        with czifile.CziFile(c.path(name)) as f:
            assert np.array_equal(np.squeeze(f.asarray()), line), 'czifile reads other samples'
        c.add(name, line, decoder='czi', label=name)
    # The tile with the higher mosaic index lies on top, wherever it is listed.
    with c.variant('mosaic-order.czi'):
        name = 'mosaic-order.czi'
        low, high = a[0, 0], a[1, 0]
        c.path(name).write_bytes(czi([tile(high, x=20, C=0, M=1), tile(low, C=0, M=0)]))
        c.add(name, np.concatenate([low[:, :20], high], axis=1), decoder='czi', label=name)
    # Complex samples are shown by their magnitude, to the last float32 digit.
    with c.variant('complex.czi'):
        name = 'complex.czi'
        wave = (samples('f4', H, W, seed='real') + 1j * samples('f4', H, W, seed='imaginary')).astype('c8')
        c.path(name).write_bytes(czi([(wave, 0, 0, {}, 0, wave.tobytes())]))
        with czifile.CziFile(c.path(name)) as f:
            read = np.squeeze(f.asarray())
        assert np.array_equal(read, wave, equal_nan=True), 'czifile reads other samples'
        c.add(name, np.abs(read), decoder='czi', label=name, tolerance=5e-4)


# ---- LIF ----

def lif_channel(bits=16, tag=0, at=0):
    return (f'<ChannelDescription DataType="0" ChannelTag="{tag}" Resolution="{bits}" NameOfMeasuredQuantity="" Min="0" Max="1" Unit="" '
            f'LUTName="Gray" IsLUTInverted="0" BytesInc="{at}" BitInc="0"/>')


def lif_file(channels, dims, block):
    """`dims`: (dimension id, count, bytes between steps); ids 1-4 are X Y Z T."""
    xml = ('<LMSDataContainerHeader Version="2"><Element Name="corpus.lif"><Memory Size="0" MemoryBlockID="MemBlock_0"/><Children>'
           '<Element Name="series" UniqueID="u"><Data><Image TextDescription=""><ImageDescription><Channels>' + ''.join(channels)
           + '</Channels><Dimensions>'
           + ''.join(f'<DimensionDescription DimID="{d}" NumberOfElements="{n}" Origin="0" Length="1e-5" Unit="m" BitInc="0" BytesInc="{inc}"/>' for d, n, inc in dims)
           + f'</Dimensions></ImageDescription></Image></Data><Memory Size="{len(block)}" MemoryBlockID="MemBlock_1"/><Children/></Element>'
           '</Children></Element></LMSDataContainerHeader>')
    name = 'MemBlock_1'
    text = xml.encode('utf-16-le')
    return (struct.pack('<IIBI', 0x70, len(text) + 5, 0x2A, len(xml)) + text
            + struct.pack('<IIBQBI', 0x70, 14 + 2 * len(name), 0x2A, len(block), 0x2A, len(name)) + name.encode('utf-16-le') + block)


def object_file(channels, dims, block, container=True):
    """One image as LAS X autosaves it (.lof): the pixels, then the description."""
    def framed(text):
        data = text.encode('utf-16-le')
        return struct.pack('<IIBI', 0x70, len(data) + 5, 0x2A, len(text)) + data

    lif = lif_file(channels, dims, b'')
    xml = lif[13:].decode('utf-16-le', 'ignore')
    data = xml[xml.index('<Data>'):xml.index('</Data>') + len('</Data>')]
    if container:
        data = ('<LMSDataContainerHeader Version="2"><Element Name="series" UniqueID="u">' + data
                + f'<Memory Size="{len(block)}" MemoryBlockID="MemBlock_7"/></Element></LMSDataContainerHeader>')
    return framed('LMS_Object_File') + struct.pack('<BIBIBQ', 0x2A, 2, 0x2A, 0, 0x2A, len(block)) + block + framed(data)


def make_lif(c):
    for dt, channels in itertools.product(['u1', 'u2'], [1, 2]):
        name = f'{dt}-{channels}ch.lif'
        with c.variant(name):
            a = samples(dt, 2, 3, channels, H, W)  # T, Z, C, Y, X
            size = a.itemsize
            plane = H * W * size
            c.path(name).write_bytes(lif_file(
                [lif_channel(size * 8, at=i * plane) for i in range(channels)],
                [(1, W, size), (2, H, W * size), (3, 3, plane * channels), (4, 2, 3 * plane * channels)], a.tobytes()))
            image = LifFile(str(c.path(name))).get_image(0)
            for t, z, ch in itertools.product([0, 1], [0, 2], range(channels)):
                read = np.asarray(image.get_frame(z=z, t=t, c=ch))
                assert np.array_equal(read, a[t, z, ch]), 'readlif reads other samples'
                c.add(name, read, decoder='lif', label=f'{name}#t{t}z{z}c{ch}', options={'indices': {'S': 0, 'T': t, 'Z': z, 'C': ch}})

    # Layouts readlif does not know; liffile is the reference.
    def add(name, channels, dims, block, planes):
        with c.variant(name):
            write = {'.lif': lif_file, '.lof': object_file}.get(PurePath(name).suffix)
            c.path(name).write_bytes(write(channels, dims, block))
            with liffile.LifFile(c.path(name)) as f:
                read = f.images[0].asarray()
            for label, index, options in planes:
                c.add(name, read[index], decoder='lif', label=name + label, options={'indices': options} if options else None)

    colour = samples('u1', H, W, 3, seed='colour').tobytes()
    size = [(1, W, 3), (2, H, 3 * W)]
    # Red, green and blue have the tags 1, 2 and 3, wherever they are stored.
    add('rgb.lif', [lif_channel(8, tag, at) for at, tag in enumerate((1, 2, 3))], size, colour, [('', ..., None)])
    add('rgb.lof', [lif_channel(8, tag, at) for at, tag in enumerate((1, 2, 3))], size, colour, [('', ..., None)])
    add('bgr.lif', [lif_channel(8, tag, at) for at, tag in enumerate((3, 2, 1))], size, colour, [('', ..., None)])
    lines = samples('u2', H, W, seed='lines').tobytes()
    add('xz.lif', [lif_channel()], [(1, W, 2), (3, H, 2 * W)], lines, [('', ..., None)])
    add('xt.lif', [lif_channel()], [(1, W, 2), (4, H, 2 * W)], lines, [('', ..., None)])
    stack = samples('u2', 2, 3, H, W, seed='loops')
    add('excitation-loop.lif', [lif_channel()], [(1, W, 2), (2, H, 2 * W), (9, 3, 2 * W * H), (11, 2, 6 * W * H)], stack.tobytes(),
        [(f'#l{loop}e{e}', (loop, e), {'Loop': loop, 'Excitation': e}) for loop, e in itertools.product(range(2), range(3))])
    add('10-and-12-bit.lif', [lif_channel(10), lif_channel(12, at=2 * W * H)], [(1, W, 2), (2, H, 2 * W)],
        (stack[0, :2] & 1023).tobytes(), [(f'#c{i}', i, {'C': i}) for i in range(2)])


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


def nd2_file(frames, experiment, significant, *, missing=(), lossless=False, colour=False, extra={}, page=4096):
    """`missing`: frames that were never written; `colour`: one plane of three components; `extra`: further chunks by name; chunks start on multiples of `page`."""
    count, h, w, n = frames.shape
    bits = frames.itemsize * 8
    out = bytearray(struct.pack('<IIQ', 0x0ABECEDA, 32, 64) + b'ND2 FILE SIGNATURE CHUNK NAME01!' + b'Ver3.0'.ljust(64, b'\0'))
    chunks = []

    def add(name, payload, padded=False):
        out.extend(bytes(-len(out) % page))
        chunks.append((name, len(out), len(payload)))
        label = (name.encode() + b'\0').ljust(page - 24 if padded else 0, b'\0')
        out.extend(struct.pack('<IIQ', 0x0ABECEDA, len(label), len(payload)) + label + payload)

    add('ImageAttributesLV!', level('SLxImageAttributes', [
        u32('uiWidth', w), u32('uiWidthBytes', w * n * bits // 8), u32('uiHeight', h), u32('uiComp', n), u32('uiBpcInMemory', bits),
        u32('uiBpcSignificant', significant), u32('uiSequenceCount', count), u32('uiTileWidth', w), u32('uiTileHeight', h),
        lv(2, 'eCompression', struct.pack('<i', 0 if lossless else 2)), f64('dCompressionParam', -1), u32('uiVirtualComponents', n),
        u32('ePixelType', 2 if frames.dtype.kind == 'f' else 1)]))
    for i, frame in enumerate(frames):
        if i not in missing:
            stored = zlib.compress(frame.tobytes()) if lossless else frame.tobytes()
            add(f'ImageDataSeq|{i}!', struct.pack('<d', 1000 * i) + stored, padded=True)
    components, n = (n, 1) if colour else (1, n)
    planes = [level(f'a{i}', [u32('uiCompCount', components), u32('uiSampleIndex', i), u32('uiColor', 0xff << 8 * i), text('sDescription', f'Ch{i}'),
                              text('sOpticalConfigName', f'Ch{i}')]) for i in range(n)]
    add('ImageMetadataSeqLV|0!', level('SLxPictureMetadata', [
        f64('dTimeMSec', 0), f64('dTimeAbsolute', 2459000.5), lv(1, 'bCalibrated', b'\1'), f64('dCalibration', 0.5), f64('dAspect', 1),
        level('sPicturePlanes', [u32('uiCount', n), u32('uiCompCount', n * components), level('sPlaneNew', planes)])]))
    add('ImageMetadataLV!', level('SLxExperiment', experiment))
    for name, payload in extra.items():
        add(name, payload)
    out.extend(bytes(-len(out) % page))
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

    for name, options in {'lossless.nd2': dict(lossless=True), 'missing-frame.nd2': dict(missing=[2]), 'stopped-early.nd2': dict(missing=[3, 4, 5])}.items():
        with c.variant(name):
            frames = samples('u2', 6, H, W, 2, seed=name)
            c.path(name).write_bytes(nd2_file(frames, experiment, 16, **options))
            with nd2.ND2File(c.path(name)) as f:
                sizes, read = dict(f.sizes), f.asarray()
            read = read.reshape(-1, 3, 2, H, W)
            if name == 'stopped-early.nd2':
                # The viewer ends the time axis at the last stored step instead of offering empty ones.
                read = read[:1]
            for t, z in itertools.product(range(len(read)), range(3)):
                c.add(name, read[t, z, 1], decoder='nd2', label=f'{name}#t{t}z{z}', options={'indices': {'T': t, 'Z': z, 'C': 1}})
    for dt in ['u1', 'u2']:
        name = f'colour-{dt}.nd2'
        with c.variant(name):
            frames = samples(dt, 6, H, W, 3, seed=name)
            c.path(name).write_bytes(nd2_file(frames, experiment, 8 * frames.itemsize, colour=True))
            with nd2.ND2File(c.path(name)) as f:
                assert f.sizes.get('S') == 3, f'nd2 reads the axes as {dict(f.sizes)}'
                read = f.asarray()
            c.add(name, read[1, 2], decoder='nd2', options={'indices': {'T': 1, 'Z': 2}})


# ---- SDT ----

# Fields of the measurement description: width and height, then the routing columns and rows.
SDT_SCAN, SDT_IMAGE = 173, 309


def sdt_file(counts, fields, blocks):
    """`fields`: {offset: values} of the measurement description; `blocks`: (type, channel, stored bytes, unpacked size)."""
    out = io.BytesIO()
    sdtfile.sdtwrite(out, counts, 12.5e-9)
    out = bytearray(out.getvalue())
    measurement, = struct.unpack_from('<i', out, 24)
    for at, values in fields.items():
        struct.pack_into(f'<{len(values)}i', out, measurement + at, *values)
    del out[struct.unpack_from('<i', out, 14)[0]:]
    struct.pack_into('<H', out, 18, len(blocks))
    for kind, channel, stored, size in blocks:
        at = len(out) + 22
        out += struct.pack('<BBIIHhII', 0, 0, at, at + len(stored), kind, 0, channel, size) + stored
    return bytes(out)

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
    counts = samples('u2', H, W, 16, seed='sdt') % 200
    raw = counts.tobytes()
    block = (0x13, 0, raw, len(raw))
    routed = samples('u2', 3, H, W, 16, seed='routed') % 200
    decay = counts.sum((0, 1)).astype('u2')
    photons = counts.sum(-1).astype('u4')
    for name, fields, blocks, planes in [
        # In FIFO image mode the scan size is left at 1 x 1.
        ('fifo.sdt', {SDT_SCAN: (1, 1, 1, 1), SDT_IMAGE: (W, H, 1, 1)}, [block], [('', 0, ..., None)]),
        ('lz4.sdt', {}, [(0x4013, 0, imagecodecs.lz4f_encode(raw), len(raw))], [('', 0, ..., None)]),
        ('routed.sdt', {SDT_SCAN: (W, H, 3, 1)}, [(0x13, 0, routed.tobytes(), routed.nbytes)], [(f'#c{i}', 0, i, {'C': i}) for i in range(3)]),
        # Opens on the image; the decay in front of it is one curve.
        ('decay-first.sdt', {}, [(0x03, 0, decay.tobytes(), decay.nbytes), block], [('', 1, ..., None)]),
        ('photons.sdt', {}, [(0x1a3, 0, photons.tobytes(), photons.nbytes), block], [('#image', 1, ..., None)]),
    ]:
        with c.variant(name):
            c.path(name).write_bytes(sdt_file(counts, fields, blocks))
            with sdtfile.SdtFile(c.path(name)) as f:
                for label, index, part, options in planes:
                    read = np.asarray(f.blocks[index].asarray())[part]
                    c.add(name, read.reshape(H, W, 16).sum(-1), decoder='sdt', label=name + label, options={'indices': options} if options else None)
