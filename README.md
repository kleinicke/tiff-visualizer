# Scientific Image Visualizer

Open TIFFs, camera photos, scientific datasets and high dynamic range images in
VS Code. Inspect pixel values, adjust contrast, measure regions and compare
images side by side. Zoom into a large scan to see the original pixels.

![Inspecting an image in VS Code](https://github.com/kleinicke/tiff-visualizer/releases/download/v1.0.0/TiffVisualizerVSCode.gif)

## Getting started

Open a file in VS Code. If another editor handles it, right-click the file in
Explorer and choose **Visualizer → Open as Image**. Use the same command for
formats such as MATLAB, NRRD and PyTorch.

- Move the pointer over the image to read coordinates and pixel values in
  the status bar. Click the range, brightness or gamma to adjust the display.
- Press `G` to open the histogram. Drag the handles to set the contrast range,
  or use **Find pixels** to highlight pixels with a particular value.
- Press `I` to inspect metadata, statistics and file contents.
- Press `A` to measure a line or region. Press `?` for all shortcuts.

![Display options for a floating-point image](assets/tiffVisualizerFloatOptions.png)

## Supported formats

| Image or dataset | Formats |
| --- | --- |
| [TIFF and large scans](docs/formats.md#tiff-and-ome-tiff) | TIFF, BigTIFF, OME-TIFF, GeoTIFF, SVS, QPTIFF, SCN, STK, LSM |
| [Photos and graphics](docs/formats.md#png-jpeg-and-the-browser-formats) | PNG, JPEG, JPEG-LS, JPEG 2000, JPEG XL, JPEG XR, WebP, AVIF, HEIC, BMP, ICO, TGA, SGI RGB, PNM, PAM |
| [Camera raw](docs/formats.md#camera-raw) | DNG, CR2, CR3, NEF, ARW, RAF, RW2, ORF and others |
| [HDR and depth](docs/formats.md#exr) | OpenEXR, Radiance HDR, PFM, PHM, PF4, Sintel DPT |
| [Microscopy](docs/datasets.md) | CZI, ND2, LIF, LOF, XLEF, SDT, OME-Zarr, [Xenium](docs/xenium.md) |
| [Medical images and volumes](docs/formats.md#nifti-1-and-nifti-2) | DICOM, NIfTI, NRRD, MetaImage, MRC, CCP4 |
| [Astronomy and scientific data](docs/formats.md#fits-dicom-netcdf-czi-nd2-lif-and-sdt) | FITS, NetCDF, HDF5, Zarr |
| [Arrays and tensors](docs/formats.md#npy--npz) | NumPy (NPY, NPZ), MATLAB, safetensors, PyTorch, [raw binary data](docs/formats.md#raw-data) |
| [Layered documents](docs/formats.md#layered-documents) | Photoshop, Krita, OpenRaster, GIMP and Affinity previews |

See the [format guide](docs/formats.md) for sample types, compression,
supported variants and limitations. HEIC needs an HEVC decoder on your computer.
For a folder of DICOM slices or a Zarr dataset, run **Open Folder as DICOM
Dataset** or **Open Folder as Zarr Dataset** from the Command Palette.

## Inspect and measure

- **Large images.** The viewer can open a reduced overview and load detail
  as you zoom. This works even for TIFFs too large to fit on a single canvas.
  Both tiled and strip-based TIFFs are supported, including LZW, Deflate,
  PackBits, Zstd, JPEG and CCITT fax.
- **Stacks and channels.** Move through pages, slices, time points and series.
  Combine [channels](docs/channels.md) using a separate color and range for
  each, or show a maximum intensity projection of a stack.
- **Measurements.** Draw regions, plot intensity along a line and count
  particles. Use the scale in the file or set your own. Exchange ImageJ regions
  and export results as CSV or Excel. See the [measurement guide](docs/measure.md).
- **Metadata.** Search headers, browse tables and plot columns. In a FITS
  catalog, select a row to find the object in the image. See
  [file contents](docs/viewing.md#metadata-panel).
- **Barcodes.** Choose **Scan Barcodes** in the right-click menu to read QR
  codes and other barcodes locally with [Tapirscan](https://tapirscan.dev).

## Compare images

Choose **Add Images to Collection** to step through related files in one tab.
You can add individual images, folders or wildcard matches.

![Browsing a collection of images](https://github.com/kleinicke/tiff-visualizer/releases/download/v1.0.0/Collection.gif)

- To keep two images in view, run **Select Image for Side-by-Side Compare**,
  open the second image and run **Compare Side by Side with Selected**.
- To overlay images, apply a mask or inspect their difference, choose
  **Open Layers View**. Add images with **+**. In this view the pixel readout
  describes the composite. The [layers guide](docs/layers.md) explains how
  imported layers and effects are handled.

> **Medical use.** DICOM support is provided for developer, research, and scientific visualization workflows. This extension is not a certified or cleared medical device and is not intended for diagnosis, treatment planning, clinical decision-making, or other clinical use. Do not rely on it as the sole means of viewing or interpreting medical images.

## Documentation and other ways to use the viewer

Run **Scientific Image Visualizer: Show Documentation** in VS Code to read the
[guides](docs/index.md) offline. Start with [keyboard shortcuts](docs/getting-started.md),
[display ranges and gamma](docs/rendering.md) or [troubleshooting](docs/troubleshooting.md).

- Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=kleinicke.tiff-visualizer),
  [Open VSX](https://open-vsx.org/extension/kleinicke/tiff-visualizer) or the
  [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/34426-scientific-image-visualizer).
- Open local files in the [browser viewer](https://images.f-kleinicke.de/).
- Use [Python, REST or MCP](docs/python-rest-mcp.md) to show files or arrays,
  inspect values and capture previews.

[Report an issue or suggest a format](https://github.com/kleinicke/tiff-visualizer/issues).
An example file helps reproduce problems.
