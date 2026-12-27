"""Regenerate test-samples/jpegxr: one small file per JPEG XR pixel layout.

The files are written by Microsoft's jxrlib, because the common encoders only
write RGB order without padding. On Debian and Ubuntu:

    apt install libjxr-dev && python3 scripts/jpegxr-samples/generate.py

It also writes test-samples/standalone_hdr_screenshot.jxr, laid out like the
HDR screenshots of Windows. Every sample follows from its position (`value` below), and
test/jpegxr-formats-test.js computes the same values, so no expected samples
are stored.
"""
import pathlib
import subprocess
import tempfile

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / 'test-samples' / 'jpegxr'
W, H = 13, 20
FAMILY = '24c3dd6f034efe4bb1853d77768dc9'
YONLY, YUV444, CMYK, NCOMPONENT = 0, 3, 4, 6
NONE, PLANAR, INTERLEAVED = 0, 2, 3


def value(channels):
    """Channel k at (x, y), between 0 and 1008."""
    y, x = np.mgrid[0:H, 0:W]
    return np.stack([((x * (3 + 2 * k) + y * (5 + k) + 17 * k * k + 11) * 97) % 1009 for k in range(channels)], -1)


def u8(channels):
    return (value(channels) // 4).astype('u1')


def u16(channels):
    return (value(channels) * 65).astype('<u2')


def fixed(channels, dtype, one):
    # -2 to 2 in steps that both fixed-point types and the encoder keep.
    return ((value(channels) // 8 - 63) * (one // 32)).astype(dtype)


def screenshot():
    """Linear light where 1.0 is 80 nits: a white desktop at 200, a dark window and a 1000 nit lamp."""
    image = np.ones((64, 96, 4), '<f2')
    image[..., :3] = 2.5
    image[10:40, 10:60, :3] = 0.5
    image[50:54, 80:84, :3] = 12.5
    image[60, 90, :3] = 2.5, -0.125, -0.0625
    return image


def main():
    OUT.mkdir(exist_ok=True)
    bgr = u8(4)[..., [2, 1, 0, 3]]
    half = (value(4) / 256 - 1).astype('<f2')
    single = (value(4) / 256 - 1).astype('<f4')
    y, x = np.mgrid[0:H, 0:W]
    packed = (x * 7919 + y * 4099).astype('u4')
    rgbe = np.concatenate([u8(3) | 128, 120 + u8(1) // 16], -1).astype('u1')
    files = [
        ('bgr24', bgr[..., :3], '0c', NONE, YUV444), ('bgrx32', bgr, '0e', NONE, YUV444),
        ('rgbx32', u8(4), '956b8cd9fe3ed647bb25eb1748ab0cf1', NONE, YUV444),
        ('bgra32-planar', bgr, '0f', PLANAR, YUV444), ('bgra32-interleaved', bgr, '0f', INTERLEAVED, YUV444),
        ('rgba64-interleaved', u16(4), '16', INTERLEAVED, YUV444), ('pbgra32', bgr, '10', PLANAR, YUV444),
        ('rgbx64-half', half, '42', NONE, YUV444), ('rgba64-half-interleaved', half, '3a', INTERLEAVED, YUV444),
        ('rgbx128-float', single, '1b', NONE, YUV444),
        ('gray16-fixed', fixed(1, '<i2', 1 << 13), '13', NONE, YONLY), ('rgb48-fixed', fixed(3, '<i2', 1 << 13), '12', NONE, YUV444),
        ('rgbx64-fixed', fixed(4, '<i2', 1 << 13), '40', NONE, YUV444), ('rgba128-fixed', fixed(4, '<i4', 1 << 24), '1e', PLANAR, YUV444),
        ('cmyk32', u8(4), '1c', NONE, CMYK), ('cmyk64', u16(4), '1f', NONE, CMYK), ('cmyka40', u8(5), '2c', PLANAR, CMYK),
        ('channels4', u8(4), '21', NONE, NCOMPONENT), ('channels5', u16(5), '28', NONE, NCOMPONENT),
        ('rgb555', (packed & 0x7fff).astype('<u2'), '09', NONE, YUV444), ('rgb565', packed.astype('<u2'), '0a', NONE, YUV444),
        ('rgb101010', (packed * 9973 & 0x3fffffff).astype('<u4'), '14', NONE, YUV444), ('rgbe', rgbe, '3d', NONE, YUV444),
        ('black-white', np.packbits((x * 3 + y * 5) % 7 < 3, axis=1), '05', NONE, YONLY),
        ('frequency-order', u16(3), '15', NONE, YUV444, 1),
    ]
    with tempfile.TemporaryDirectory() as work:
        encode = f'{work}/encode'
        subprocess.run(['cc', '-w', '-D__ANSI__', '-DDISABLE_PERF_MEASUREMENT', '-I/usr/include/jxrlib',
                        str(pathlib.Path(__file__).with_name('encode.c')), '-o', encode, '-ljxrglue', '-ljpegxr', '-lm'], check=True)
        def write(path, samples, width, height, guid, alpha, color, frequency=0):
            raw = samples.tobytes()
            pathlib.Path(f'{work}/raw').write_bytes(raw)
            subprocess.run([encode, f'{work}/raw', str(path), guid if len(guid) == 32 else FAMILY + guid,
                            str(width), str(height), str(len(raw) // height), str(alpha), str(color), str(frequency)], check=True)

        for name, samples, guid, alpha, color, *frequency in files:
            write(OUT / f'{name}.jxr', samples, W, H, guid, alpha, color, *frequency)
        write(OUT.parent / 'standalone_hdr_screenshot.jxr', screenshot(), 96, 64, '3a', PLANAR, YUV444)


if __name__ == '__main__':
    main()
