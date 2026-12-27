"""DICOM written with pydicom, read back with pydicom and pylibjpeg; values after the modality rescale."""
import io
import itertools
import zlib

import imagecodecs
import numpy as np
import pydicom
from PIL import Image
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.pixels import apply_modality_lut, pixel_array
from pydicom.uid import (CTImageStorage, DeflatedExplicitVRLittleEndian, ExplicitVRBigEndian, ExplicitVRLittleEndian,
                         ImplicitVRLittleEndian, JPEG2000Lossless, JPEGBaseline8Bit, JPEGLosslessSV1, JPEGLSLossless, RLELossless)

from corpus import H, W, rng, samples, smooth


def dataset(syntax, shape, **tags):
    ds, meta = Dataset(), FileMetaDataset()
    meta.MediaStorageSOPClassUID = ds.SOPClassUID = CTImageStorage
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID = '1.2.3.4'
    meta.TransferSyntaxUID, meta.ImplementationClassUID = syntax, '1.2.3'
    ds.file_meta = meta
    ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.Modality = '1.2.3', '1.2.3.5', 'OT'
    ds.Rows, ds.Columns = shape[:2]
    ds.SamplesPerPixel, ds.PhotometricInterpretation = (3, 'RGB') if len(shape) == 3 else (1, 'MONOCHROME2')
    if len(shape) == 3:
        ds.PlanarConfiguration = 0
    for key, value in tags.items():
        setattr(ds, key, value)
    return ds


def depth(dtype, stored=None):
    dt = np.dtype(dtype)
    bits = dt.itemsize * 8
    return dict(BitsAllocated=bits, BitsStored=stored or bits, HighBit=(stored or bits) - 1, PixelRepresentation=int(dt.kind == 'i'))


def make(c):
    def write(name, ds, pixels, keyword='PixelData', frames=None, expected=None, tolerance=0):
        with c.variant(name):
            setattr(ds, keyword, pixels)
            if keyword == 'PixelData':
                ds['PixelData'].VR = 'OW' if ds.BitsAllocated > 8 else 'OB'
            ds.save_as(c.path(name), enforce_file_format=True)
            read = pydicom.dcmread(c.path(name))
            a = expected if expected is not None else pixel_array(read) if keyword == 'PixelData' else read.pixel_array
            slope, intercept = float(read.get('RescaleSlope', 1)), float(read.get('RescaleIntercept', 0))
            if (slope, intercept) != (1, 0):
                a = a.astype('f8') * slope + intercept
            for frame in frames or [None]:
                c.add(name, a if frame is None else a[frame], tolerance=tolerance, label=frames and f'{name}#{frame}',
                      options={'frameIndex': frame} if frames else None)

    for (label, syntax), dt in itertools.product(
            dict(implicit=ImplicitVRLittleEndian, explicit=ExplicitVRLittleEndian, deflated=DeflatedExplicitVRLittleEndian,
                 big=ExplicitVRBigEndian).items(), ['u1', 'i1', 'u2', 'i2', 'u4', 'i4']):
        data = samples(dt, H, W + 1)
        raw = data.astype(data.dtype.newbyteorder('>' if label == 'big' else '<')).tobytes()
        # Without pylibjpeg's opinion: the file must hold what was written.
        write(f'{label}-{dt}.dcm', dataset(syntax, data.shape, **depth(dt)), raw, expected=data)
    for stored, signed in itertools.product([8, 10, 12, 14, 15], [False, True]):
        dt = 'i2' if signed else 'u2'
        low, high = (-(1 << stored - 1), 1 << stored - 1) if signed else (0, 1 << stored)
        data = rng(f'stored{stored}{signed}').integers(low, high, (H, W)).astype(dt)
        write(f'stored{stored}-{dt}.dcm', dataset(ExplicitVRLittleEndian, data.shape, **depth(dt, stored)), data.tobytes())
    for name, slope, intercept in [('ct', '1', '-1024'), ('half', '0.5', '0'), ('pet', '1.7324', '0'), ('negative', '-1', '4095'), ('tiny', '1e-6', '0')]:
        for dt in ('u2', 'i2'):
            data = samples(dt, H, W)
            write(f'rescale-{name}-{dt}.dcm', dataset(ExplicitVRLittleEndian, data.shape, RescaleSlope=slope, RescaleIntercept=intercept, **depth(dt)), data.tobytes())
    for dt, keyword in [('f4', 'FloatPixelData'), ('f8', 'DoubleFloatPixelData')]:
        ds = dataset(ExplicitVRLittleEndian, (H, W), BitsAllocated=np.dtype(dt).itemsize * 8)
        write(f'float-{dt}.dcm', ds, samples(dt, H, W).tobytes(), keyword)

    codecs = dict(
        rle=(RLELossless, None), jpegls=(JPEGLSLossless, imagecodecs.jpegls_encode),
        lossless=(JPEGLosslessSV1, imagecodecs.ljpeg_encode),
        jpeg2000=(JPEG2000Lossless, lambda a: imagecodecs.jpeg2k_encode(a, codecformat='j2k', level=0, reversible=True)))
    for (label, (syntax, encode)), stored, colour in itertools.product(codecs.items(), [8, 12, 16], [False, True]):
        if colour and (stored != 8 or label == 'lossless'):
            continue
        dt = 'u1' if stored == 8 else 'u2'
        data = smooth(dt, H, W + 1, *([3] if colour else []), top=(1 << stored) - 1)
        name = f'{label}-{stored}bit{"-rgb" if colour else ""}.dcm'
        with c.variant(name):
            ds = dataset(syntax, data.shape, **depth(dt, stored))
            if label == 'rle':
                ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
                ds.PixelData = data.tobytes()
                ds.compress(RLELossless)
                pixels = ds.PixelData
            else:
                pixels = encapsulate([bytes(encode(data))])
            write(name, ds, pixels, expected=data)
    gray = smooth('u1', H, W + 1)
    write('jpeg-baseline.dcm', dataset(JPEGBaseline8Bit, gray.shape, **depth('u1')),
          encapsulate([imagecodecs.jpeg8_encode(gray, level=90)]), tolerance=2)

    stack = samples('u2', 3, H, W)
    write('frames.dcm', dataset(ExplicitVRLittleEndian, (H, W), NumberOfFrames=3, **depth('u2')), stack.tobytes(), frames=[0, 1, 2])
    write('frames-jpegls.dcm', dataset(JPEGLSLossless, (H, W), NumberOfFrames=3, **depth('u2')),
          encapsulate([bytes(imagecodecs.jpegls_encode(f)) for f in stack]), frames=[0, 1, 2], expected=stack)
    bits = samples('b1', 3, H, W)
    ds = dataset(ExplicitVRLittleEndian, (H, W), NumberOfFrames=3, BitsAllocated=1, BitsStored=1, HighBit=0, PixelRepresentation=0)
    write('frames-1bit.dcm', ds, np.packbits(bits.reshape(-1), bitorder='little').tobytes(), frames=[0, 1, 2], expected=bits)
    rgb = samples('u1', H, W + 1, 3)
    write('rgb.dcm', dataset(ExplicitVRLittleEndian, rgb.shape, **depth('u1')), rgb.tobytes())
    write('rgb-planar.dcm', dataset(ExplicitVRLittleEndian, rgb.shape, PlanarConfiguration=1, **depth('u1')), np.moveaxis(rgb, -1, 0).tobytes())

    values(write)
    containers(c, write)


def item(**tags):
    ds = Dataset()
    for key, value in tags.items():
        setattr(ds, key, value)
    return ds


def values(write):
    """Where a stored sample is not the value: rescale in functional groups, dose, tables, odd widths."""
    stack = rng('enhanced').integers(0, 4096, (4, H, W)).astype('u2')
    for name, slopes in [('shared', None), ('per-frame', [1, 2, 0.5, 3])]:
        for undefined in (False, True):
            ds = dataset(ImplicitVRLittleEndian if undefined else ExplicitVRLittleEndian, (H, W), NumberOfFrames=4, **depth('u2', 12))
            transform = lambda slope: [item(RescaleSlope=str(slope), RescaleIntercept='-1024', RescaleType='HU')]
            shared, frames = Dataset(), [item(FrameContentSequence=[item(StackID='1')]) for _ in stack]
            shared.PixelMeasuresSequence = [item(PixelSpacing=[0.5, 0.25], SliceThickness='2')]
            if slopes:
                for frame, slope in zip(frames, slopes):
                    frame.PixelValueTransformationSequence = transform(slope)
            else:
                shared.PixelValueTransformationSequence = transform(1)
            ds.SharedFunctionalGroupsSequence, ds.PerFrameFunctionalGroupsSequence = [shared], frames
            for sequence in (ds['SharedFunctionalGroupsSequence'], ds['PerFrameFunctionalGroupsSequence']):
                sequence.is_undefined_length = undefined
                for entry in sequence.value:
                    entry.is_undefined_length_sequence_item = undefined
            write(f'enhanced-{name}{"-undefined-length" if undefined else ""}.dcm', ds, stack.tobytes(), frames=range(4),
                  expected=stack * np.reshape(slopes or [1] * 4, (4, 1, 1)) - 1024.0)

    dose = samples('u4', 2, H, W)
    write('dose.dcm', dataset(ExplicitVRLittleEndian, (H, W), NumberOfFrames=2, DoseGridScaling='3.0e-8', DoseUnits='GY', **depth('u4')),
          dose.tobytes(), frames=[0, 1], expected=dose * 3.0e-8)

    for name, dt, first in [('', 'u2', 100), ('-signed', 'i2', -500)]:
        data = rng(f'lut{dt}').integers(first - 50, first + 1100, (H, W)).astype(dt)
        table = (np.linspace(0, 1, 1000) ** 2 * 65535).astype('u2')
        ds = dataset(ExplicitVRLittleEndian, data.shape, **depth(dt))
        lut = item(ModalityLUTType='US')
        lut.add_new('LUTDescriptor', 'SS' if first < 0 else 'US', [1000, first, 16])
        lut.add_new('LUTData', 'OW', table.tobytes())
        ds.ModalityLUTSequence = [lut]
        write(f'modality-lut{name}.dcm', ds, data.tobytes(), expected=apply_modality_lut(data, ds))

    for dt in ('u8', 'i8'):
        data = samples(dt, H, W)
        write(f'explicit-{dt}.dcm', dataset(ExplicitVRLittleEndian, data.shape, **depth(dt)), data.tobytes(), expected=data)
    data = samples('u4', H, W)
    # One segment per byte, the highest first; pydicom writes no 32-bit RLE.
    segments = [imagecodecs.packbits_encode(plane.tobytes()) for plane in np.moveaxis(data.astype('>u4').view('u1').reshape(H, W, 4), -1, 0)]
    offsets = 64 + np.cumsum([0] + [len(s) for s in segments[:-1]])
    header = np.array([4, *offsets] + [0] * 11, '<u4').tobytes()
    write('rle-32bit.dcm', dataset(RLELossless, data.shape, **depth('u4')), encapsulate([header + b''.join(segments)]), expected=data)

    # Bits Stored 12 in the upper bits of 16; and the same High Bit over samples that are right-aligned after all.
    data = rng('high bit').integers(0, 4096, (H, W)).astype('u2')
    for name, stored in [('left-aligned', data << 4), ('wrong-high-bit', data)]:
        write(f'{name}.dcm', dataset(ExplicitVRLittleEndian, data.shape, BitsAllocated=16, BitsStored=12, HighBit=15, PixelRepresentation=0),
              stored.tobytes(), expected=data)

    # PS3.3 C.7.6.3.1.2 with the middle and the top value of 10 bits; pydicom converts 8-bit samples only.
    ybr = rng('ybr10').integers(0, 1024, (H, W, 3)).astype('u2')
    y, cb, cr = np.moveaxis(ybr.astype('f8') - [0, 512, 512], -1, 0)
    rgb = np.stack([y + 1.402 * cr, y - (0.114 * 1.772 * cb + 0.299 * 1.402 * cr) / 0.587, y + 1.772 * cb], -1)
    write('ybr-full-10bit.dcm', dataset(ExplicitVRLittleEndian, ybr.shape, PhotometricInterpretation='YBR_FULL', **depth('u2', 10)),
          ybr.tobytes(), expected=np.floor(rgb + 0.5).clip(0, 1023), tolerance=1)


def containers(c, write):
    """The same samples in frames cut into fragments, rare transfer syntaxes and damaged headers."""
    stack = samples('u2', 3, H, W)
    encoded = [bytes(imagecodecs.jpegls_encode(f)) for f in stack]
    for table in (False, True):
        write(f'frames-split{"-table" if table else ""}.dcm', dataset(JPEGLSLossless, (H, W), NumberOfFrames=3, **depth('u2')),
              encapsulate(encoded, fragments_per_frame=3, has_bot=table), frames=[0, 1, 2], expected=stack)

    def rewrite(name, source, change, expected):
        """A file pydicom would not write, made by changing the bytes of one it wrote."""
        with c.variant(name):
            c.path(name).write_bytes(change(c.path(source).read_bytes()))
            c.add(name, expected)

    # The last frame is cut off; the first two are whole.
    data = c.path('frames-jpegls.dcm').read_bytes()
    c.path('frames-cut.dcm').write_bytes(data[:-100])
    for frame in (0, 1):
        c.add('frames-cut.dcm', stack[frame], label=f'frames-cut.dcm#{frame}', options={'frameIndex': frame})

    def syntax(uid):
        """Declares another transfer syntax of the same padded length."""
        def change(data):
            at = data.index(b'\x02\x00\x10\x00UI')
            length = int.from_bytes(data[at + 6:at + 8], 'little')
            value = uid.encode().ljust(length, b'\0')
            assert len(value) == length
            return data[:at + 8] + value + data[at + 8 + length:]
        return change

    gray, rgb = samples('u2', H, W), samples('u1', H, W + 1, 3)
    bits = samples('b1', 2, H, W)

    def deflate(frame):
        z = zlib.compressobj(wbits=-15)
        return z.compress(frame) + z.flush()

    # JPEG 2000 stands in while writing: pydicom knows no encoder for these.
    for name, uid, pack in [('uncompressed', '1.2.840.10008.1.2.1.98', bytes), ('deflated', '1.2.840.10008.1.2.8.1', deflate)]:
        for label, data, frame, tags in [
                ('', gray, gray.tobytes(), depth('u2')),
                ('-planar', rgb, np.moveaxis(rgb, -1, 0).tobytes(), dict(depth('u1'), PlanarConfiguration=1)),
                ('-1bit', bits[1], np.packbits(bits[1].reshape(-1), bitorder='little').tobytes(),
                 dict(BitsAllocated=1, BitsStored=1, HighBit=0, PixelRepresentation=0))]:
            with c.variant(f'{name}{label}.dcm'):
                ds = dataset(JPEG2000Lossless, data.shape, **tags)
                ds.PixelData = encapsulate([pack(frame)])
                ds['PixelData'].VR = 'OB'
                ds.save_as(c.path('template'), enforce_file_format=True)
                rewrite(f'{name}{label}.dcm', 'template', syntax(uid), data)
                c.path('template').unlink()
    with c.variant('jpeg-progressive.dcm'):
        smooth_gray = smooth('u1', H, W + 1)
        out = io.BytesIO()
        Image.fromarray(smooth_gray).save(out, 'JPEG', quality=90, progressive=True)
        write('jpeg-progressive.dcm', dataset('1.2.840.10008.1.2.4.55', smooth_gray.shape, **depth('u1')), encapsulate([out.getvalue()]),
              expected=imagecodecs.jpeg8_decode(out.getvalue()), tolerance=2)

    # Without the preamble, with nothing before 'DICM', and with a transfer syntax the dataset does not follow.
    data = samples('u2', H, W + 1)
    rewrite('no-preamble-implicit.dcm', 'implicit-u2.dcm', lambda b: b[132:], data)
    rewrite('no-preamble-big.dcm', 'big-u2.dcm', lambda b: b[132:], data)
    rewrite('dicm-first.dcm', 'explicit-u2.dcm', lambda b: b[128:], data)
    rewrite('explicit-called-implicit.dcm', 'explicit-u2.dcm', syntax('1.2.840.10008.1.2'), data)
    # A 64-bit element has a four-byte length.
    ds = dataset(ExplicitVRLittleEndian, gray.shape, **depth('u2'))
    ds.add_new(0x00110010, 'LO', 'TEST')
    ds.add_new(0x00111001, 'UV', 2 ** 40)
    ds.add_new(0x00111002, 'SV', -2 ** 40)
    write('uv-sv.dcm', ds, gray.tobytes(), expected=gray)
