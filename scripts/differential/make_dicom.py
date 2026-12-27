"""DICOM written with pydicom, read back with pydicom and pylibjpeg; values after the modality rescale."""
import itertools

import imagecodecs
import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.pixels import pixel_array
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
