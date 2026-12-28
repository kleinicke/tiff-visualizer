<!--
JetBrains Marketplace and IDE plugin description. The source of truth.

build.gradle.kts converts this file (GitHub-flavoured Markdown) to HTML and
writes it into plugin.xml's <description>. Every upload replaces the Marketplace
page with it, so do not edit the description on the Marketplace website.
HTML comments like this one are stripped before conversion.

Where to add things:
  - New file format ........ the format list under the title, a row in
                             "Sample types", and "Not yet supported" if partial
  - New viewer feature ..... "Features" (one bullet, bold name first)
  - New dataset navigation . "Multi-dimensional data"
  - New limitation ......... "Requirements and limitations"
  - Release notes .......... NOT here: <change-notes> in plugin.xml

Only describe what works inside the JetBrains host. This plugin embeds the
standalone web viewer in JCEF, so VS Code-only features (explorer commands,
image collections, comparison panel, DICOM folder import) do not belong here.

Marketplace rules (best-practices-for-listing): the first 40 characters must be
an English summary; no marketing adjectives or unverifiable claims.
-->

Inspect scientific, HDR and standard images in editor tabs: exact pixel values, normalization, gamma and exposure. Decoding runs locally in Rust compiled to WebAssembly; image data is never uploaded.

Supports TIFF/OME-TIFF (including multi-file OME filesets), OpenEXR, NumPy NPY/NPZ, NIfTI-1/2, NRRD, MetaImage, MRC, Zarr and OME-Zarr folders, safetensors, PyTorch, MATLAB, raw data without a header, FITS, DICOM, NetCDF (classic and NetCDF-4), HDF5, Zeiss CZI, Nikon ND2, Leica LIF, LOF and LAS X projects (XLEF), Becker & Hickl SDT, Radiance HDR, PFM, Sintel DPT, PPM/PGM/PBM/PAM, SGI RGB, TGA, JPEG XL, JPEG XR, JPEG 2000, PNG, JPEG, WebP, AVIF, BMP, ICO and camera raw photos (DNG, CR2, CR3, NEF, ARW, RAF and others). Layered documents from OpenRaster, Krita, Photoshop PSD/PSB, GIMP XCF and Affinity are previewed too.

## Sample types

| Format | uint8 | uint16 | float16 | float32 | Notes |
| --- | :-: | :-: | :-: | :-: | --- |
| TIFF / OME-TIFF | Yes | Yes | Yes | Yes | Multi-page TIFF and multi-file OME C/Z/T navigation |
| EXR | No | No | Yes | Yes | HDR floating point |
| NPY / NPZ | Yes | Yes | Yes | Yes | Also float64 and signed/unsigned integers up to 64 bit |
| NIfTI-1/2 | Yes | Yes | No | Yes | Scalar and RGB(A) volumes in `.nii` and `.nii.gz` files |
| safetensors / PyTorch | Yes | Yes | Yes | Yes | Every tensor by name; `.pt` and `.pth` are read without executing anything in them |
| MATLAB | Yes | Yes | No | Yes | Numeric variables of version 5 to 7 `.mat` files |
| Zarr / OME-Zarr | Yes | Yes | Yes | Yes | Folders of versions 2 and 3; only the chunks on screen are read |
| Camera raw | Yes | Yes | No | No | The camera's own JPEG opens first; the sensor values load on request |
| Raw data | Yes | Yes | Yes | Yes | You enter width, height and number type |
| NRRD / MetaImage / MRC | Yes | Yes | No | Yes | Scalar, vector and RGB(A) `.nrrd`, `.mha`, `.mrc`, `.mrcs` and `.ccp4` volumes |
| FITS / DICOM / NetCDF / CZI / ND2 / LIF / SDT | Yes | Yes | No | Yes | Numeric HDUs, DICOM frames, NetCDF variables, microscopy stacks, FLIM/TCSPC histograms |
| HDR | No | No | No | Yes | Radiance RGBE, decoded to float32 |
| PFM | No | No | No | Yes | Portable Float Map |
| Sintel DPT | No | No | No | Yes | Depth in metres, detected by header if the file type is unassigned |
| PPM / PGM / PBM / PAM | Yes | Yes | No | No | PBM is 1-bit, shown as 8-bit; PAM greyscale or RGB, with or without alpha |
| PNG | Yes | Yes | No | No | Palette PNGs become 8-bit RGBA |
| SGI RGB | Yes | Yes | No | No | Uncompressed and RLE, grey or RGB with optional alpha |
| JPEG / WebP / AVIF / BMP / ICO / TGA | Yes | No | No | No | 8-bit |
| JPEG XL | Yes | Yes | No | Yes | At the file's own sample type |
| JPEG XR | Yes | Yes | No | Yes | Including scene-referred float |
| JPEG 2000 | Yes | Yes | No | No | Native precision: a 12-bit band normalizes against 4095 |
| ORA / KRA / PSD / PSB / XCF / Affinity | Yes | PSD/PSB | No | PSD/PSB | Embedded previews; common layer stacks are composed |

## Features

- **TIFF in Rust**: high-bit-depth, floating-point, multi-channel, tiled and stripped TIFF with LZW, Deflate, PackBits, Zstd, LZMA, LERC (including GDAL's LERC_DEFLATE and LERC_ZSTD), PNG-in-TIFF, JPEG, JPEG 2000, JPEG XR, JPEG XL, WebP or CCITT fax compression.
- **Pixel inspection**: hover over a pixel to see its exact value in the status bar, with every channel of multi-channel images.
- **Normalization**: automatic min/max, a custom range, or integer images viewed as normalized floats.
- **Gamma and exposure**: separate source and target gamma; exposure is applied in linear space.
- **Histogram and metadata**: histogram overlay, image statistics (min/max/mean/std), file information and Exif/GPS tags.
- **File contents**: tables, texts and links inside FITS, HDF5, NetCDF, DICOM and microscopy files, columns as curves, and the rows of a FITS catalog marked in the image.
- **Multi-channel compositing**: several channels at once, each with its own tint, display range and opacity, as in Fiji's Composite mode. Channel names and colors come from OME metadata. Solo, percentile auto-range and an optional colormap per channel.
- **Measurement**: regions of interest with area, perimeter, mean/StdDev/min/max, integrated density, centroid, fitted ellipse, Feret diameters and circularity, in physical units from OME-TIFF or TIFF resolution tags. Line intensity profiles, a magic wand, eighteen auto-threshold methods compared side by side, and particle analysis with watershed splitting. Statistics use the raw sample values and report NaN/Infinity instead of counting them as zero. ROIs save as JSON; ImageJ `.roi` and `RoiSet.zip` can be imported; results export as CSV or `.xlsx`.
- **Layers**: composite several images, for example to take a difference or apply a mask. Layered documents keep nested groups, visibility and filters; approximated or unsupported operations are reported, not hidden.
- **Compressed files**: TIFF, EXR, NumPy, NIfTI, FITS, NetCDF, DICOM, MRC, PFM, PPM and XCF files packed with gzip (`.nii.gz`, `.tif.gz`, …) open directly.
- **Files other tools use too**: Sintel DPT, NRRD, MATLAB, PyTorch and raw files and Zarr folders open with **Open in Scientific Image Visualizer** in the project view's context menu.
- **NaN color**: choose how NaN values are displayed.
- **Export**: save the rendered view as PNG.
- **Controls**: zoom, size, normalization, gamma and exposure are IDE status bar widgets; other actions are in the viewer's right-click menu.

## Multi-dimensional data

- **OME-TIFF**: series, channels, Z slices and timepoints from OME-XML. A multi-file dataset opened from its master file behaves as one image: changing C/Z/T reads the right file from the same folder and page. Opening a `BinaryOnly` member, whose metadata lives in another file, is not yet supported in this IDE.
- **Multi-page TIFF**: step through pages, even without dimension metadata.
- **DICOM**: frames of multi-frame objects, including JPEG Baseline.
- **CZI / ND2 / LIF**: arrow keys for Z, `[` and `]` for channels, or one slider per axis; channel sliders show the dye name. Mosaic tiles are assembled into the full frame. ND2 adds time and stage-position axes; LIF adds a series selector.
- **SDT**: FLIM/TCSPC histograms as integrated intensity, mean photon arrival time in nanoseconds, or a single time bin.
- **NetCDF**: pick a numeric variable and step through its non-spatial dimensions. X/Y grids render as rasters; MPAS `nCells` fields render as cell polygons. Maps open with north at the top; **North Up** in the right-click menu switches to the stored rows and columns.
- **FITS**: three planes that are red, green and blue open as one color picture; **Color** in the plane control shows each one alone.
- **Same brightness for every plane**: **Keep Brightness Range Between Planes** in the right-click menu, off by default.

## Requirements and limitations

- IDE build 2024.3 or later with JCEF (the default JetBrains Runtime). Tested in PyCharm.
- PNG, JPEG, BMP, ICO, WebP and AVIF keep the IDE's own image editor by default; switch to this viewer's editor tab to use it.
- Viewer settings and each file's view are kept for the IDE session, as in VS Code; they are not saved across IDE restarts.
- Not yet supported: multi-file CZI, lossy-compressed and pre-2012 ND2, and DICOM JPEG XR and video transfer syntaxes.
- Large supported TIFFs use an overview and load original detail when you zoom. Other large images can exceed the browser’s canvas or memory limits.
- DICOM folder import, image collections and side-by-side comparison are currently only in the VS Code extension.

**Medical-use notice:** DICOM support is intended for development, research and scientific visualization. This plugin is not a certified or cleared medical device and must not be used for diagnosis, treatment planning, clinical decisions or any other clinical use.

## Links

- [Source, issues and feature requests](https://github.com/kleinicke/tiff-visualizer/issues). Suggestions for more formats are welcome.
- [Documentation](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/index.md)
- [Web version](https://images.f-kleinicke.de/): the same viewer in the browser
