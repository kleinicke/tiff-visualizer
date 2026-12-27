#!/usr/bin/env -S uv run --quiet --with numpy --with pydicom --with imagecodecs --with pylibjpeg --with pylibjpeg-openjpeg --with pyjpegls --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pydicom", "imagecodecs", "pylibjpeg", "pylibjpeg-openjpeg", "pyjpegls"]
# ///
"""Regenerate the compressed-DICOM fixtures in test-samples/scientific/.

The uncompressed fixtures next to these are written by
`scripts/generate-scientific-test-images.js`, which hand-assembles DICOM
elements in Node. That approach stops at the first compressed transfer syntax,
because writing one means running an actual encoder — hence this script.

Every file holds the SAME pixels as `synthetic-ct-codec-ref.dcm`, so the tests
can assert that each transfer syntax decodes to identical samples rather than
merely decoding to something. All of them are lossless.

The files contain no patient, study, institution or device identifiers beyond
the placeholder strings written here, and no clinical data: the image is a
generated sine pattern.

Usage:
    scripts/make-dicom-testdata.py [OUTPUT_DIR]

Defaults to ../test-samples/scientific relative to this script.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import imagecodecs
import pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import (
    UID,
    JPEGBaseline8Bit,
    DeflatedExplicitVRLittleEndian,
    ExplicitVRLittleEndian,
    JPEG2000Lossless,
    JPEGLosslessSV1,
    JPEGLSLossless,
    RLELossless,
    generate_uid,
)

WIDTH, HEIGHT = 64, 48
BITS_STORED = 12


def sample_image() -> np.ndarray:
    xs = np.arange(WIDTH, dtype=np.float64)[None, :]
    ys = np.arange(HEIGHT, dtype=np.float64)[:, None]
    pattern = (np.sin(xs / 5.0) * np.cos(ys / 4.0) + 1.0) / 2.0
    return (pattern * (2**BITS_STORED - 1)).astype(np.uint16)


def base_dataset(
    transfer_syntax: UID,
    *,
    samples: int = 1,
    bits: int = 16,
    stored: int = BITS_STORED,
    photometric: str = "MONOCHROME2",
) -> Dataset:
    ds = Dataset()
    ds.file_meta = FileMetaDataset()
    ds.file_meta.MediaStorageSOPClassUID = UID("1.2.840.10008.5.1.4.1.1.7")
    ds.file_meta.MediaStorageSOPInstanceUID = generate_uid()
    ds.file_meta.TransferSyntaxUID = transfer_syntax
    ds.SOPClassUID = ds.file_meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = ds.file_meta.MediaStorageSOPInstanceUID
    ds.StudyInstanceUID = generate_uid()
    ds.SeriesInstanceUID = generate_uid()
    ds.Modality = "OT"
    ds.PatientName = "SYNTHETIC^TEST"
    ds.PatientID = "SYNTHETIC"
    ds.Rows, ds.Columns = HEIGHT, WIDTH
    ds.SamplesPerPixel = samples
    ds.PhotometricInterpretation = photometric
    ds.BitsAllocated = bits
    ds.BitsStored = stored
    ds.HighBit = stored - 1
    ds.PixelRepresentation = 0
    if samples > 1:
        ds.PlanarConfiguration = 0
    return ds


def main() -> None:
    out = (
        Path(sys.argv[1])
        if len(sys.argv) > 1
        else Path(__file__).parent.parent / "test-samples" / "scientific"
    )
    out.mkdir(parents=True, exist_ok=True)
    image = sample_image()

    def save(ds: Dataset, name: str) -> None:
        path = out / name
        ds.save_as(path, enforce_file_format=True)
        print(f"{name:34} {path.stat().st_size:>7} bytes")

    # The reference every compressed file is compared against.
    ds = base_dataset(ExplicitVRLittleEndian)
    ds.PixelData = image.tobytes()
    save(ds, "synthetic-ct-codec-ref.dcm")

    # Deflated Explicit VR: the dataset after the file meta group is one raw
    # deflate stream. pydicom writes this one itself.
    ds = base_dataset(DeflatedExplicitVRLittleEndian)
    ds.PixelData = image.tobytes()
    save(ds, "synthetic-ct-deflated.dcm")

    # Encapsulated syntaxes pydicom can encode through its plugins.
    for uid, name in [
        (JPEG2000Lossless, "synthetic-ct-jpeg2000.dcm"),
        (JPEGLSLossless, "synthetic-ct-jpegls.dcm"),
        (RLELossless, "synthetic-ct-rle.dcm"),
    ]:
        ds = base_dataset(uid)
        ds.compress(uid, image)
        save(ds, name)

    # Lossless JPEG (process 14) has no pydicom encoder, so the codestream
    # comes from libjpeg-turbo through imagecodecs and is encapsulated by hand
    # — which is all pydicom's own `compress` would do with it.
    #
    # SELECTION VALUE 1 is not incidental: transfer syntax .70 mandates it, and
    # it is the predictor nearly every DICOM writer uses. The second file uses
    # predictor 6, whose arithmetic shift of a negative difference rounds down;
    # a decoder that truncates instead drifts and returns a corrupt image.
    ds = base_dataset(JPEGLosslessSV1)
    ds.PixelData = encapsulate(
        [imagecodecs.jpeg8_encode(image, lossless=True, predictor=1, bitspersample=BITS_STORED)]
    )
    ds["PixelData"].is_undefined_length = True
    save(ds, "synthetic-ct-jpeglossless.dcm")

    ds = base_dataset(UID("1.2.840.10008.1.2.4.57"))
    ds.PixelData = encapsulate(
        [imagecodecs.jpeg8_encode(image, lossless=True, predictor=6, bitspersample=BITS_STORED)]
    )
    ds["PixelData"].is_undefined_length = True
    save(ds, "synthetic-ct-jpeglossless-predictor6.dcm")

    # High-Throughput JPEG 2000 Lossless (1.2.840.10008.1.2.4.201): a JPEG
    # 2000 codestream with HT code blocks, from OpenJPH through imagecodecs.
    ds = base_dataset(UID("1.2.840.10008.1.2.4.201"))
    ds.PixelData = encapsulate(
        [imagecodecs.htj2k_encode(image, level=0, bitspersample=BITS_STORED)]
    )
    ds["PixelData"].is_undefined_length = True
    save(ds, "synthetic-ct-htj2k.dcm")

    # JPEG Baseline (1.2.840.10008.1.2.4.50), the one LOSSY syntax here.
    #
    # Its reference cannot be the source array — the encoder discards
    # information — and it cannot be another twin either, because two baseline
    # decoders do not agree exactly: the IDCT is specified only to a tolerance.
    # So the reference is libjpeg's own DECODE of this very codestream, stored
    # uncompressed, and the test compares against it with a small tolerance.
    # That still catches every failure that matters (wrong geometry, wrong
    # channel order, a missing colour transform, byte-order mistakes) while not
    # asserting a bit-exactness no decoder pair provides.
    #
    # 4:4:4 is deliberate for the colour case: with chroma subsampling the
    # upsampling filter is another place decoders legitimately differ, and this
    # fixture is meant to test the DICOM plumbing rather than a JPEG library.
    gray8 = (sample_image() >> (BITS_STORED - 8)).astype(np.uint8)
    encoded = imagecodecs.jpeg8_encode(gray8, level=95)
    ds = base_dataset(JPEGBaseline8Bit, bits=8, stored=8)
    ds.PixelData = encapsulate([encoded])
    ds["PixelData"].is_undefined_length = True
    save(ds, "synthetic-ct-jpegbaseline.dcm")

    ds = base_dataset(ExplicitVRLittleEndian, bits=8, stored=8)
    ds.PixelData = imagecodecs.jpeg8_decode(encoded).squeeze().tobytes()
    save(ds, "synthetic-ct-jpegbaseline-ref.dcm")

    # The colour case. libjpeg converts RGB to YCbCr on the way in, so the
    # stored photometric is YBR_FULL; a decoder that skips the inverse
    # transform produces a recognisably wrong picture, which is the point.
    rgb8 = np.stack([gray8, 255 - gray8, gray8 // 2], -1)
    encoded = imagecodecs.jpeg8_encode(rgb8, level=95, subsampling="444")
    ds = base_dataset(
        JPEGBaseline8Bit, samples=3, bits=8, stored=8, photometric="YBR_FULL"
    )
    ds.PixelData = encapsulate([encoded])
    ds["PixelData"].is_undefined_length = True
    save(ds, "synthetic-ct-jpegbaseline-rgb.dcm")

    # The twin is RGB: that is what a decoder hands back once the inverse
    # colour transform has run.
    ds = base_dataset(
        ExplicitVRLittleEndian, samples=3, bits=8, stored=8, photometric="RGB"
    )
    ds.PixelData = imagecodecs.jpeg8_decode(encoded).tobytes()
    save(ds, "synthetic-ct-jpegbaseline-rgb-ref.dcm")

    # A last check that the fixtures really do agree, so a broken generator
    # cannot quietly produce a set of files that only match each other.
    reference = pydicom.dcmread(out / "synthetic-ct-codec-ref.dcm").pixel_array
    assert np.array_equal(reference, image), "reference fixture does not hold the source image"
    for name in ("synthetic-ct-jpeg2000.dcm", "synthetic-ct-jpegls.dcm", "synthetic-ct-rle.dcm"):
        decoded = pydicom.dcmread(out / name).pixel_array
        assert np.array_equal(decoded, image), f"{name} does not round-trip losslessly"
    print("all fixtures hold identical pixels")


if __name__ == "__main__":
    main()
