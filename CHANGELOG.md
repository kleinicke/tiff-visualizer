# Change Log

## 1.12.0

- Open large images faster and use less memory, especially for uncompressed,
  LZW, Deflate and PackBits TIFFs, EXR files and image stacks.
- Zoom into large scans, maps and slides without losing detail between zoom
  levels. The resolution indicator now describes the pixels on screen.
- Open more TIFFs, including fax scans, microscope slides and images with
  unusual bit depths or older JPEG compression.
- Drag the handles on the histogram to set the display range. Use **Find
  pixels** to see where values occur in the image.
- Inspect tables, plots, reports and linked data in **Metadata → Contents**.
  Select a star in a FITS catalog to locate it in the image, or pick it in
  the image to find its row.
- Read large integers and high-precision measurements more accurately. Display
  adjustments leave the underlying values unchanged.
- Browse slices and time points, combine microscope channels and make maximum
  intensity projections. Open NIfTI, NRRD, MetaImage and MRC volumes.
- Explore HDF5, NetCDF-4 and Zarr datasets, MATLAB arrays and PyTorch tensors.
  Open raw data by entering its dimensions and sample type.
- Open camera raw photos, inspect their sensor values and read more JPEG,
  JPEG 2000 and HEIC files. HEIC needs an HEVC decoder on your computer.
- Choose individual EXR layers and channels. Photoshop, Krita and GIMP files
  now show more of their layers, masks and effects.
- Start with a more useful contrast range for depth maps, HDR images and FITS
  files. DICOM and ImageJ images use their saved ranges when available.
- Read barcodes and QR codes directly from the image with **Scan Barcodes**.
- Press `G` for the histogram and `I` for metadata. On macOS, `Cmd+H` and
  `Cmd+M` once again hide and minimize the window. Explorer commands now
  appear under **Visualizer**.

## 1.11.1–1.11.5

- View Xenium images with cell outlines and gene transcripts. Overlay cell
  boundaries and measurements on other images.
- Improve the scale bar, measurements, channel controls and navigation of
  NumPy datasets.
- Zoom around the pointer and pan by dragging. Fix panning that continued
  after the mouse button was released.
- Open SGI RGB images and fix grayscale PNG pixel values.

## 1.11.0 (2026-09-06)

- Noticeable loading speedup for tiff, exr, png, jpg and other image formats by improving the startup procedure
- Add several additional tiff compression standards
- Read GeoTIFF georeferencing: named GeoKeys and a CRS label in the metadata panel, and map coordinates under the cursor
- Allow loading of massive tiff images. For images above 130 MP use lower resolution image combined with a high resolution area currently visible.
- Open standalone JPEG 2000 files (`.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`) at native precision
- Load images from url using command

## 1.10.0 (2026-08-22)

- Rename the Command Palette category and the settings section from "TIFF Visualizer" to "Scientific Image Visualizer".
- Massive rust rewrite
- Speedup through parallelism, rust, gpu and general optimizations
- Improve performance logs and automatic tests
- Add measurement palette for segmenting objects
- Add experimental debayering mode, to try out different debayering schemes.
- Improve DICOM reading and add CZI, nd2, lif compatibility
- Add documentation command to see
- Set max canvas size to 268 megapixel
- Created corresponding website version

## 1.9.0 (2026-07-24)

- Add a metadata panel with file details, image statistics, and EXIF/GPS tags.
- Expand TIFF decoding support and handle additional sample, compression, orientation, and metadata edge cases.
- Add multidimensional navigation for OME-TIFF, FITS, DICOM, and NetCDF datasets.
- Add embedded or saved previews for ORA, KRA, PSD/PSB, XCF, and Affinity Photo documents.
- Reconstruct editable layers from ORA, KRA, PSD/PSB, and XCF, including groups, masks, clipping, common blend modes, and compatible adjustment filters.
- Add layer/filter duplication, filter copying, undo/redo, persistent layer state, and responsive worker-based compositing.
- Add compatibility-aware export to PNG, PSD, GIMP 3 XCF, KRA, and ORA.

## 1.8.0 (2026-06-20)

- Support more tiff compression formats
- Improve colormap support
- Speed up loading and decoding by in average 30% by using WebGL2/GPU
- Use Rust/WASM for HDR, 16bit PNG, EXR and TIFF

## 1.7.0 (2026-06-14)

- Add more file formats: webp, hdr, jxl, tga, bmp and ico files
- Renamed extension to Scientific Image Visualizer
- Improving the collection feature to have multiple images next to each other.
- Adding a layer feature allowing to compose multiple images with each other.
- Reworked colormaps into a unified feature: apply a colormap (pseudocolor) to any single-channel image as a non-destructive render setting that also works in layers, and decode colormapped RGB images back to float through the central pipeline.

## 1.6.0 (2026-03-30)

- Add option to add multiple files to collection
- Stabilize quick switching between images

## 1.5.0 (2025-12-01)

- Use a centralized rendering pipeline
- Use Rust decoding for tiff and npy files
- Use native png and jpg decoding
- Speedup webview creation time
- Improve Histogram appearance
- Can convert 8 bit rgb images into 24 bit float images

## 1.4.0 (2025-11-12)

- Add support for OpenEXR (.exr) HDR image files
- Support for 16-bit half-float and 32-bit full-float EXR images using the parse-exr library with Single channel (grayscale/depth), RGB, and RGBA support
- Speed up normalization changes
- Add right click menu with previously hidden commands
- Allow color picker to show modified values
- Add simple histogram support

## 1.3.0 (2025-10-21)

- Allow manual normalizations for all data formats
- Simplify the normalization implementations
- Allow interpreting rgb uint8 images as 24 bit image
- Fix several implementation issues regarding the normalizations

## 1.2.0 (2025-09-09)

- Fix Image size visualization
- Allow masks to filter images
- Add option to switch NaN color to fuchsia
- Fix Image jumps to top left when starting to zoom in
- Add support for npy, png, jpg, pfm, ppm and pgm files

## 1.1.0 (2025-07-01)

- Add automatic float normalization and gamma/brightness settings for float images

## 1.0.0 (2025-06-15)

- Initial release of TIFF Visualizer.
