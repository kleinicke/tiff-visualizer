# Scientific Image Visualizer

Rust-based image decoding and GPU accelerated rendering for high-bit-depth, floating-point, scientific, and standard image files inside Visual Studio Code.

Supports TIFF/OME-TIFF (including embedded multi-file filesets), EXR, NPY/NPZ, NIfTI-1/2, NRRD, MetaImage, MRC, PNG, JPEG, WebP, AVIF, HDR, JXL, JPEG XR, JPEG 2000, SGI RGB, TGA, BMP, ICO, PPM, PFM, Sintel DPT, PBM, PGM, PAM, FITS (including fpack .fz and .fits.gz), DICOM, NetCDF (classic and NetCDF-4), HDF5, Zeiss CZI, Nikon ND2, Leica LIF/LOF, Becker & Hickl SDT, MATLAB, safetensors, PyTorch and Zarr. HEIC photos open where the computer or browser provides a decoder.
Layered creative documents
are previewed from OpenRaster, Krita, Photoshop PSD/PSB, GIMP XCF, and Affinity files.

The viewer supports 8-bit and 16-bit integer images as well as 16-bit and 32-bit floating-point images. You can inspect exact pixel values, normalize image data to custom ranges, adjust gamma and brightness, compare images, and export rendered or layered results. Decoding runs in Rust compiled to WebAssembly and compositing runs on the GPU, so large scientific images open and respond at native speed.

![tiff-visualizer](https://github.com/kleinicke/tiff-visualizer/releases/download/v1.0.0/TiffVisualizerVSCode.gif)

## Supported Sample Types

| Format                                                     | uint8 |  uint16 | float16 | float32 | Notes                                                                                                                                                                                                                               |
| ---------------------------------------------------------- | ----: | ------: | ------: | ------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TIFF / OME-TIFF                                            |   Yes |     Yes |     Yes |     Yes | Rust/WASM decoding; multi-page and multi-file OME C/Z/T navigation                                                                                                                                                                  |
| EXR                                                        |    No |      No |     Yes |     Yes | HDR floating-point format                                                                                                                                                                                                           |
| NPY / NPZ                                                  |   Yes |     Yes |     Yes |     Yes | Also supports float64 and signed/unsigned integers up to 64 bit                                                                                                                                                                     |
| FITS / DICOM / NetCDF / HDF5 / CZI / ND2 / LIF / SDT       |   Yes |     Yes |      No |     Yes | Numeric and tile-compressed HDUs, DICOM series/frames, classic and NetCDF-4 variables, microscopy stacks, and FLIM/TCSPC histograms                                                                                                                           |
| HDR                                                        |    No |      No |      No |     Yes | Radiance RGBE, decoded to float32                                                                                                                                                                                                   |
| PFM / PHM / PF4                                            |    No |      No |     Yes |     Yes | Portable Float Map                                                                                                                                                                                                                  |
| Sintel DPT                                                 |    No |      No |      No |     Yes | Single-channel depth in metres                                                                                                                                                                                                      |
| PPM / PGM / PBM / PNM / PAM                                |   Yes |     Yes |      No |      No | PBM is 1-bit, shown as 8-bit; PAM greyscale or RGB, with or without alpha                                                                                                                                                           |
| PNG                                                        |   Yes |     Yes |      No |      No | Palette PNGs become 8-bit RGB, or RGBA with a `tRNS` chunk                                                                                                                                                                          |
| SGI RGB (`.rgb`, `.rgba`, `.sgi`, `.bw`)                   |   Yes |     Yes |      No |      No | Uncompressed and RLE; grayscale and RGB with optional alpha                                                                                                                                                                         |
| JPEG / WebP / AVIF / HEIC / BMP / ICO / TGA                |   Yes |    AVIF |      No |      No | 8-bit image data; plain 10- and 12-bit AVIF keeps its full precision                                                                                                                                                                                                         |
| Camera raw (`.dng`, `.cr2`, `.cr3`, `.nef`, `.arw`, `.raf`, …) |   Yes |     Yes |      No |      No | The camera's own JPEG opens first; the sensor values load on request |
| Lossless JPEG (`.jpg`, grey or colour)                     |   Yes |     Yes |      No |      No | Decoded in Rust at its own precision (2-16 bit), as are 12-bit lossy and arithmetic-coded JPEG; hierarchical JPEG reports an error instead of a blank image                                                                                      |
| JPEG XL (`.jxl`)                                           |   Yes |     Yes |      No |     Yes | Decoded in Rust at the file's own sample type: 8/16-bit and float, grey or RGB(A)                                                                                                                                                   |
| JPEG XR (`.jxr`, `.wdp`, `.hdp`)                           |   Yes |     Yes |      No |     Yes | Decoded in Rust; 8/16/32-bit grey, RGB(A) and CMYK, including scene-referred float                                                                                                                                                        |
| JPEG 2000 (`.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`, `.jph`, `.jhc`) |   Yes |     Yes |      No |      No | Decoded in Rust at native precision; a 12-bit Sentinel-2 band normalizes against 4095, not 65535                                                                                                                                    |
| NIfTI-1/2                                                  |   Yes |     Yes |      No |     Yes | Scalar and RGB(A) `.nii` and `.nii.gz`; Z, time and vector-component navigation; see format notes for spatial and precision limits                                                                                                                      |
| safetensors / PyTorch                                      |   Yes |     Yes |     Yes |     Yes | Every tensor of `.safetensors`, `.pt` and `.pth` files; pickles are never executed; [details](docs/formats.md#safetensors-and-pytorch) |
| MATLAB (`.mat`)                                            |   Yes |     Yes |      No |     Yes | Numeric variables of version 5 to 7 files, also inside structures and cells; [details](docs/formats.md#matlab) |
| NRRD / MetaImage / MRC                                     |   Yes |     Yes |      No |     Yes | Scalar, vector and RGB(A) volumes in `.nrrd`, `.mha`, `.mrc`, `.mrcs` and `.ccp4` files; [details](docs/formats.md#nrrd-metaimage-and-mrc) |
| Raw data without a header (`.raw`, any file)               |   Yes |     Yes |     Yes |     Yes | You enter width, height and number type; [details](docs/formats.md#raw-data) |
| Zarr / OME-Zarr folders                                    |   Yes |     Yes |     Yes |     Yes | Versions 2 and 3, opened with **Open Folder as Zarr Dataset**; [details](docs/formats.md#zarr-folders) |
| Xenium (`.xenium`)                                         |     — |       — |       — |       — | 10x Genomics `morphology_focus` bundles; [details](docs/xenium.md)                                                                                                                                                                  |
| ORA / KRA / PSD / PSB / XCF / Affinity               |   Yes | PSD/PSB |      No | PSD/PSB | Saved/embedded previews; ORA, Krita paint layers, common XCF rasters, and PSD cached raster/group layers can also be composed; compatible PSD adjustments, Krita filter masks/layers, and XCF GIMP 3 layer effects are approximated |

Layered-document support reports approximated or unsupported operations instead of silently hiding them. Broader layer reconstruction and professional-tool compatibility are tracked in the [backlog](BACKLOG.md#5-layered-creative-document-formats-and-professional-layer-view).

Multi-file CZI sets, lossy-compressed ND2 frames and legacy (pre-2012) ND2 files are not yet supported. CZI decodes uncompressed, JPEG, LZW, JPEG XR, Zstd-0/Zstd-1, and experimental CHUNKED (zstd/LZ4) subblocks. DICOM decodes native, Deflated Explicit VR, RLE Lossless, JPEG Baseline, JPEG Extended (8- and 12-bit), JPEG-LS, JPEG 2000 (including High-Throughput JPEG 2000), JPEG XL, and lossless JPEG pixel data; JPEG XR and video transfer syntaxes are not yet supported.

Images above roughly 268 megapixels (for example 20480x20480) are larger than a browser canvas. TIFF, JPEG 2000, NumPy, FITS and CZI images of that size open on a reduced overview and load the original pixels where you zoom in. Other formats that large can be read and measured, but not displayed.
Small synthetic files for manual checks live in `test-samples/scientific/`.
Extensionless DICOM studies can be opened with **Scientific Image Visualizer: Open Folder as DICOM Dataset**. The viewer scans technical headers, groups images by series, removes duplicate SOP instances, and orders slices spatially. On the website, use **More → Open DICOM folder…** or drop the folder on the page; files are read locally. A dropped folder without DICOM images opens its images as tabs.

## Features

- **Fast and versatile TIFF Support**: TIFF decoding in [Rust](https://github.com/image-rs/image-tiff) compiled to WebAssembly. Opens high-bit-depth, floating-point, multi-channel, and compressed TIFF files: LZW, Deflate, PackBits, Zstd, LZMA, LERC (with GDAL's LERC_DEFLATE and LERC_ZSTD), PNG-in-TIFF, JPEG, JPEG 2000 (including Aperio's slide-scanner codes), JPEG XR, JPEG XL, WebP and CCITT fax, tiled or stripped.
- **Scientific Image Inspection**: Inspect uint8, uint16, float16, and float32 image data in grayscale, RGB, and RGBA images.
- **Dataset Navigation**: Browse DICOM series/slices and multi-file OME C/Z/T planes as one logical dataset while the viewer switches physical files transparently.
- **Interactive Pixel Values**: Hover over any pixel to see its exact value in the status bar. For multi-channel images, all channel values are displayed.
- **Dynamic Normalization**: Adjust the visualization range interactively, use automatic min/max normalization, or view integer images as normalized float values.
- **Gamma and Brightness Correction**: Adjust source gamma, target gamma, and brightness while preserving linear-space behavior.
- **Histogram View**: Show a histogram overlay to inspect the current image distribution while tuning the visualization.
- **Automatic GPU Rendering**: Normal images, HDR/scientific images, and collections prefer WebGPU automatically, then fall back to WebGL2 and CPU rendering. Layers View retains its explicit backend diagnostics and controls.
- **Image Collections**: Group related images in one preview and quickly move between them without opening a tab for every file. Add individual images, folders, paths, or wildcard matches from the command palette and editor context menu.
  ![collection](https://github.com/kleinicke/tiff-visualizer/releases/download/v1.0.0/Collection.gif)
- **Layers View**: Open one or more images in a dedicated Layers window for compositing and visual comparison. Imported layered documents retain collapsible nested groups, group visibility and Shift-solo controls, source-compatibility badges, inline renaming, editable/removable filters, persistent group expansion state, and keyboard undo/redo for layer/filter changes.
  Easily get the difference between two images or apply a mask onto one. This layer view allows dedicated compositions between multiple images. Basic compatibility with tools like photoshop.
- **Barcode and QR Scanning**: Turn on **Scan Barcodes** in the right-click menu to scan each image you view with [Tapirscan](https://tapirscan.dev). Each code is boxed on the image with its type and text below; select the text or press Copy. It reads QR Code, Data Matrix, PDF417, Aztec, MaxiCode, EAN, UPC, Code 128, Code 39, Code 93, ITF, Codabar and DataBar. Scanning runs locally and reads the image as displayed.
- **NaN Color**: Choose how NaN values are displayed.
- **Session-Wide Settings**: A single VS Code window keeps visualization settings across opened images.
- **VS Code Native Controls**: Most options are available from the right-click menu inside the webview, command palette, or clickable status bar entries.
- **Metadata panel** shows file info, image statistics (min/max/mean/std), Exif/GPS sub-IFD tags and the full DICOM header as a searchable tree.
- **File contents:** the Metadata panel also lists the tables, texts and links inside FITS, HDF5, NetCDF, DICOM and microscopy files. Tables of any length open in a window, columns can be drawn as curves, and the rows of a FITS catalog are marked in the image.
- **Multi-channel compositing**: Show several channels at once, each with its own tint, display range and opacity, added together the way emission combines at the detector — the "Composite" mode of Fiji or the "Display Adjustment" panel of Imaris. Channel names and colours come from the file where it provides them. Works both for interleaved multi-sample images and for OME-TIFF, CZI, ND2 and LIF, where each channel is a separate plane. Solo, per-channel auto-range (percentile, so one hot pixel cannot flatten the signal), and an optional colormap per channel. This is arithmetic over scientific channels, deliberately separate from the Layers view's authoring blend modes.
- **Measurement and quantitative analysis**: Draw regions of interest and measure them — area, perimeter, mean/StdDev/min/max, integrated density, centroid, fitted ellipse, Feret diameters, circularity — in physical units, with the scale read automatically from OME-TIFF or TIFF resolution tags. Includes an intensity profile along a line, a magic wand that previews its selection on hover and picks its own tolerance, thresholding with a draggable histogram, eighteen global and local auto-threshold methods shown side by side that preview on hover, a stability curve that makes a robust threshold visible instead of guessed, and particle analysis with watershed splitting. The threshold is painted over the image — red for what it selected, green for what survives the filters — so a segmentation can be checked rather than assumed. Statistics always run on the raw sample values, never on the displayed image, and NaN/Infinity are excluded and reported rather than silently counted as zero. ROIs are stored as a readable JSON file next to the image so they diff in review; ImageJ `.roi` and `RoiSet.zip` are supported for exchange. Results export as long/tidy CSV with full provenance, as German-locale CSV, or as `.xlsx`, optionally with a pandas starter script.
- **Use anywhere** Use the same viewer outside VS Code on the static website:
  https://images.f-kleinicke.de

## How to Use

Open a supported image file in VS Code and choose **Scientific Image Visualizer** if VS Code asks which editor to use.
Sintel depth maps (`.dpt`) open directly. For NRRD, MATLAB and PyTorch, or if another editor opens a depth map, right-click the file in Explorer and choose **Visualizer → Open as Image**.

Use the status bar or right-click menu to change normalization, gamma, brightness, histogram visibility, mask filters, and export options.

For browsing a related set of files, use **Add Images to Collection** from the command palette or Explorer context menu. The collection overlay shows the current image and lets you navigate or remove entries.

Use **Open Layers View** from the command palette or status bar to create a new Layers window from the currently displayed image. When viewing a collection, choose whether to use only the current image or stack the complete collection. Add further images using the Layers panel's **+** button or **Add Image as Layer**.

Layers View and collections are intentionally exclusive. If a Layers window is active, **Add Images to Collection** explains that the image should be added as a layer instead. Pixel inspection reports the rendered composite there; switching between original and modified source values is intentionally unavailable. A visible histogram follows layer edits using a bounded sample of the rendered composite, while a hidden histogram adds no readback or scheduled work.

For a full-feature comparison, run **Select Image for Side-by-Side Compare**, open the other image, and run **Compare Side by Side with Selected**. This uses VS Code's native editor-group layout with a complete Scientific Image Visualizer on each side, including HDR/scientific decoding, acceleration, histogram, and pixel inspection. VS Code's built-in image diff remains available for browser-native formats, but its internal image renderer cannot be replaced by a custom TIFF/HDR renderer. On the website, the same two commands are in the **More** menu and show both images in complete viewers side by side.

To measure something, open **Measure** from the right-click menu or press Ctrl/Cmd+Shift+M. Everything lives in that one panel; nothing about it is visible until you open it. Pick a tool, draw on the image, and the Results tab fills in — clicking a row highlights its ROI and vice versa.

Float Image Visualization Options:
![float-options](assets/tiffVisualizerFloatOptions.png)

## Multi-dimensional and multi-view images

- **OME-TIFF:** Navigate images/series, channels, Z slices, and timepoints from OME-XML. Multi-file datasets are presented as one logical image while C/Z/T changes transparently select the referenced TIFF and IFD. `BinaryOnly` members automatically follow metadata stored in a master OME-TIFF or companion `.ome`/`.ome.xml` file.
- **DICOM:** Use **Scientific Image Visualizer: Open Folder as DICOM Dataset**, select an acquisition series, and navigate its slices and available time, echo, and frame dimensions. Physical files remain grouped by DICOM identity instead of being mixed into a filename-sorted collection. Multi-frame objects, including JPEG Baseline objects, expose a Frame control.
- **Ordinary multi-page TIFF:** Navigate top-level pages even when no semantic dimension metadata is available.
- **CZI / ND2 / LIF:** Step through Z with the arrow keys and channels with `[` / `]`, or use one slider per axis; channel sliders show the dye name from the embedded metadata. Mosaic tiles are assembled into the full frame; mosaics too large to hold at once open at a stored pyramid level and load detail as you zoom. ND2 exposes time and stage-position axes; LIF adds an `S` slider for choosing among the image series in the file, and single Leica images (`.lof`) open too.
- **SDT:** Explore Becker & Hickl FLIM/TCSPC histograms as integrated intensity, mean photon-arrival time in nanoseconds, or a selected raw time bin. Multi-block files expose a block selector.
- **NetCDF / HDF5:** Select a numeric variable or dataset and move through its non-spatial dimensions. Regular X/Y arrays render as rasters; MPAS `nCells` fields render on their unstructured cell polygons in an equirectangular mesh view.

> **Medical-use notice:** DICOM support is provided for developer, research, and scientific visualization workflows. This extension is not a certified or cleared medical device and is not intended for diagnosis, treatment planning, clinical decision-making, or other clinical use. Do not rely on it as the sole means of viewing or interpreting medical images.

## Documentation

Full documentation ships with the extension: run **Scientific Image Visualizer: Show Documentation** from the Command Palette, or right-click inside an open image and choose **Show Documentation**. It opens in VS Code's markdown preview — no browser needed.

You can also read it on GitHub: [documentation index](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/index.md) — [formats](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/formats.md) · [viewing](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/viewing.md) · [normalization & gamma](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/rendering.md) · [measurement](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/measure.md) · [layers](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/layers.md) · [commands](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/commands.md) · [troubleshooting](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/troubleshooting.md)

## Companion website

A browser-based version is also available at [images.f-kleinicke.de](https://images.f-kleinicke.de/).

## Python, REST and MCP

Use the shared viewer from Python or a notebook with `show(path)` / `show(array)`,
or through authenticated local REST and MCP tools. Inspect original pixels,
adjust display ranges, measure regions and capture PNG previews.
See the [client guide](docs/python-rest-mcp.md) for checkout installation and examples.

## Feature Requests and Issues

If you have use cases that would be helpful for others or find problems, feel free to suggest them on the [GitHub repository](https://github.com/kleinicke/tiff-visualizer/issues).
I'm open adding more file formats that can serve you.

## Links

- **VS Code Marketplace:** [Install extension](https://marketplace.visualstudio.com/items?itemName=kleinicke.tiff-visualizer)
- **Open VSX:** [Install extension](https://open-vsx.org/extension/kleinicke/tiff-visualizer)
- **Jetbrains Marketplace:** [Install extension](https://plugins.jetbrains.com/plugin/34426-scientific-image-visualizer)
- **Website:** [images.f-kleinicke.de](https://images.f-kleinicke.de/)
- **Documentation:** [Read the docs](https://github.com/kleinicke/tiff-visualizer/blob/main/docs/index.md)
- **Standalone app:** Coming soon
- **More platforms:** Coming soon
- **Blog:** Coming soon
- **Videos:** Coming soon
