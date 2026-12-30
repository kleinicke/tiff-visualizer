# Third-Party Notices

This extension incorporates components from the following open source projects.

---

## Tapirscan

Used for barcode and QR code scanning (`Scan Barcodes`).

- **Homepage**: https://tapirscan.dev
- **Source**: https://github.com/kleinicke/tapirscan
- **License**: MIT OR Apache-2.0

---

## jxl-rs (JPEG XL decoder)

Decodes JPEG XL files (`.jxl`) and JPEG XL data in TIFF and DICOM files,
compiled to WebAssembly.

- **Homepage**: https://github.com/libjxl/jxl-rs
- **License**: BSD-3-Clause

Copyright (c) the JPEG XL Project Authors.

---

## rawler (camera raw decoder)

Reads the sensor values of camera raw photos. It is the only LGPL component and
sits in a WebAssembly module of its own, `media/wasm/raw-wasm.wasm`, which can
be rebuilt with a changed version of the library and exchanged. The source with
our changes and the steps are in `crates/rawler` of this extension's repository;
see `crates/rawler/VENDORING.md` there.

- **Homepage**: https://github.com/dnglab/dnglab
- **Source**: https://github.com/kleinicke/tiff-visualizer/tree/main/crates/rawler
- **License**: LGPL-2.1 (`crates/rawler/LICENSE`)

Copyright (c) Daniel Vogelbacher, Pedro Côrte-Real and contributors.

---

## brotli-decompressor (Rust crate)

Unpacks the Exif data of JPEG XL files.

- **Homepage**: https://github.com/dropbox/rust-brotli-decompressor
- **License**: BSD-3-Clause OR MIT

Copyright (c) 2016 Dropbox, Inc.

---

## tiff (Rust crate)

Used as the primary TIFF decoder, compiled to WebAssembly.

- **Homepage**: https://github.com/image-rs/image-tiff
- **License**: MIT

---

## fdeflate (Rust crate)

Inflates zlib streams in TIFF Deflate strips and tiles and OpenEXR ZIP blocks.

- **Homepage**: https://github.com/image-rs/fdeflate
- **License**: MIT OR Apache-2.0

---

## zrip (Rust crate)

Decodes Zstandard-compressed TIFF strips and tiles (compression 50000).

- **Homepage**: https://github.com/paddor/zrip
- **License**: MIT

---

## lerc-reader (Rust crate)

Pure-Rust decoder for LERC-compressed TIFF strips and tiles (compression 34887).

- **Homepage**: https://github.com/i-norden/lerc-rust
- **License**: MIT OR Apache-2.0

---

## JXRLib / jpegxr-pure-rs (vendored at crates/jpegxr)

Pure-Rust JPEG XR decoder, vendored from
[jpegxr-pure-rs](https://github.com/henriksson-lab/jpegxr-pure-rs) 0.1.0, which
is a translation of Microsoft's JXRLib. It was changed to decode without a
filesystem and to fix several decoding errors; the changes are listed in `crates/jpegxr/VENDORING.md`.

- **License**: BSD-3-Clause (New BSD), Copyright (c) 2009 Microsoft. The
  upstream licence text ships verbatim at `crates/jpegxr/LICENSE.md`.

---

## hayro-jpeg2000 (vendored at crates/hayro-jpeg2000)

Pure-Rust JPEG 2000 decoder for standalone files, TIFF strips and tiles
(compressions 34712 and Aperio's 33003/33004/33005), DICOM frames and EXR
HTJ2K chunks. Its HTJ2K block decoder comes from `dicom-toolkit-jpeg2000`
0.5.0.

- **Homepage**: https://crates.io/crates/hayro-jpeg2000 and
  https://crates.io/crates/dicom-toolkit-jpeg2000
- **License**: MIT OR Apache-2.0
- **Modified**: the changes are listed in `crates/hayro-jpeg2000/VENDORING.md`.

---

## pure_jpegls and pure_jpegli (Rust crates)

Pure-Rust JPEG-LS and lossless JPEG decoders, used for `.jls` and lossless
`.jpg` files and for the DICOM 1.2.840.10008.1.2.4.80/.81 and .57/.70 transfer
syntaxes.

- **Homepage**: https://crates.io/crates/pure_jpegls and
  https://crates.io/crates/pure_jpegli
- **License**: MIT OR Apache-2.0

---

## CFITSIO (HCOMPRESS and PLIO decoders)

`crates/image-decoders/src/formats/fits_hcompress.rs` is a Rust port of
CFITSIO's `fits_hdecompress.c` (H-transform decoder by R. White, Space
Telescope Science Institute, 1991-1994; Copyright (c) 1993 Association of
Universities for Research in Astronomy, produced under NASA Contract
No. NAS5-26555) and `pliocomp.c` (IRAF pixel-list decoder).

- **Homepage**: https://heasarc.gsfc.nasa.gov/fitsio/
- **Source**: https://github.com/HEASARC/cfitsio
- **License**:

```
Copyright (Unpublished--all rights reserved under the copyright laws of
the United States), U.S. Government as represented by the Administrator
of the National Aeronautics and Space Administration.  No copyright is
claimed in the United States under Title 17, U.S. Code.

Permission to freely use, copy, modify, and distribute this software
and its documentation without fee is hereby granted, provided that this
copyright notice and disclaimer of warranty appears in all copies.

DISCLAIMER:

THE SOFTWARE IS PROVIDED 'AS IS' WITHOUT ANY WARRANTY OF ANY KIND,
EITHER EXPRESSED, IMPLIED, OR STATUTORY, INCLUDING, BUT NOT LIMITED TO,
ANY WARRANTY THAT THE SOFTWARE WILL CONFORM TO SPECIFICATIONS, ANY
IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
PURPOSE, AND FREEDOM FROM INFRINGEMENT, AND ANY WARRANTY THAT THE
DOCUMENTATION WILL CONFORM TO THE SOFTWARE, OR ANY WARRANTY THAT THE
SOFTWARE WILL BE ERROR FREE.  IN NO EVENT SHALL NASA BE LIABLE FOR ANY
DAMAGES, INCLUDING, BUT NOT LIMITED TO, DIRECT, INDIRECT, SPECIAL OR
CONSEQUENTIAL DAMAGES, ARISING OUT OF, RESULTING FROM, OR IN ANY WAY
CONNECTED WITH THIS SOFTWARE, WHETHER OR NOT BASED UPON WARRANTY,
CONTRACT, TORT , OR OTHERWISE, WHETHER OR NOT INJURY WAS SUSTAINED BY
PERSONS OR PROPERTY OR OTHERWISE, AND WHETHER OR NOT LOSS WAS SUSTAINED
FROM, OR AROSE OUT OF THE RESULTS OF, OR USE OF, THE SOFTWARE OR
SERVICES PROVIDED HEREUNDER.
```

---

## lzma-rust2 (Rust crate)

Pure-Rust xz/LZMA decoder for LZMA-compressed TIFF strips and tiles
(compression 34925).

- **Homepage**: https://github.com/hasenbanck/lzma-rust2
- **License**: Apache-2.0

---

## geotiff.js

Used as the fallback TIFF decoder.

- **Homepage**: https://github.com/geotiffjs/geotiff.js
- **Author**: Fabian Schindler
- **License**: MIT

---

## pako

Used for zlib/deflate decompression.

- **Homepage**: https://github.com/nodeca/pako
- **License**: MIT and Zlib

---

## UPNG.js

Used for decoding 16-bit PNG images.

- **Homepage**: https://github.com/photopea/UPNG.js
- **License**: MIT

---

## ag-psd

Used for decoding Photoshop PSD and PSB composite images and document structure.

- **Homepage**: https://github.com/Agamnentzar/ag-psd
- **License**: MIT

---

## psd-tools

The formulas of several adjustment layers follow the measurements in psd-tools.
No code of the package is included.

- **Homepage**: https://github.com/psd-tools/psd-tools
- **License**: MIT

Copyright (c) 2019 Kota Yamaguchi

---

## fflate

Used for selective extraction of OpenRaster and Krita ZIP containers.

- **Homepage**: https://github.com/101arrowz/fflate
- **License**: MIT

---

## tslib

TypeScript runtime helpers.

- **Homepage**: https://github.com/Microsoft/tslib
- **License**: 0BSD (Zero-Clause BSD — no attribution required)

---

## vscode-uri

URI utilities for VS Code extensions.

- **Homepage**: https://github.com/microsoft/vscode-uri
- **License**: MIT
