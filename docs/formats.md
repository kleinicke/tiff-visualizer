[← Documentation index](./index.md)

# Supported formats

## Sample type matrix

The tables list sample widths in bits per channel. A 16-bit RGB image has
three 16-bit samples per pixel. The format notes below explain which
compression methods, layouts and conversions the viewer supports.

### TIFF, microscopy and volumes

| Format | Integer samples | Floating-point samples |
| --- | --- | --- |
| [TIFF, BigTIFF, OME-TIFF](#tiff-and-ome-tiff) and [GeoTIFF](#geotiff) | Signed or unsigned, 1–32 or 64 | 16, 32, 64 |
| [CZI](#fits-dicom-netcdf-czi-nd2-lif-and-sdt) | Unsigned 8 and 16, signed 32 | 32, 64, complex magnitude |
| ND2 | Unsigned 8, 16, 32 | 16, 32, 64 |
| LIF, LOF, XLEF | Unsigned 8, 16, 32 | 16, 32 |
| SDT photon histograms | Unsigned 16, 32 | 64 |
| [DICOM](#fits-dicom-netcdf-czi-nd2-lif-and-sdt) | 1-bit masks, 8, 16, 32, 64 | 32, 64 |
| [NIfTI-1 and NIfTI-2](#nifti-1-and-nifti-2) | Signed or unsigned, 8–64 | 32, 64, complex |
| [NRRD and MetaImage](#nrrd-metaimage-and-mrc) | Signed or unsigned, depending on type | 32, 64 |
| [MRC and CCP4](#nrrd-metaimage-and-mrc) | 8, 16 | 16, 32, complex |

For multi-file datasets see [dataset navigation](./datasets.md) and the
[Xenium guide](./xenium.md). In SDT files, the time bins hold photon counts.
The viewer can calculate an intensity or a mean arrival time for each pixel.

### Scientific data, arrays and tensors

| Format | Integer samples | Floating-point samples |
| --- | --- | --- |
| [FITS](#fits-dicom-netcdf-czi-nd2-lif-and-sdt) | 8, 16, 32, 64 | 32, 64 |
| [NetCDF](#fits-dicom-netcdf-czi-nd2-lif-and-sdt) | 8, 16, 32, 64, depending on version | 32, 64 |
| HDF5 | Signed and unsigned integers, booleans, enums | 16, 32, 64 |
| [NumPy NPY and NPZ](#npy--npz) | Signed or unsigned, 8–64, booleans | 16, 32, 64, complex |
| [MATLAB](#matlab) | Signed or unsigned, 8–64 | 32, 64, complex |
| [safetensors and PyTorch](#safetensors-and-pytorch) | Up to 64 | 16, bfloat16, 32, 64 |
| [Zarr and OME-Zarr](#zarr-folders) | Signed or unsigned, 8–64 | 16, 32, 64 |
| [Raw binary data](#raw-data) | Signed or unsigned, 8–64 | 16, 32, 64 |

### Photos, graphics, HDR and depth

| Format | Sample types and display |
| --- | --- |
| [OpenEXR](#exr) | 16- and 32-bit float, unsigned 32-bit integer channels including object IDs |
| [Radiance HDR](#hdr-pfm-ppmpgmpbmpam) | RGBE or XYZE converted to floating-point RGB |
| [PFM, PHM, PF4](#hdr-pfm-ppmpgmpbmpam) | 16- or 32-bit float |
| [Sintel DPT](#sintel-depth-dpt) | 32-bit float depth in metres |
| [PNG](#png-jpeg-and-the-browser-formats) | Up to 16 bits, including palette indices and transparency |
| [Camera raw](#camera-raw) | Embedded JPEG preview and sensor samples on supported cameras |
| [JPEG and JPEG-LS](#png-jpeg-and-the-browser-formats) | 8- and 12-bit JPEG, lossless JPEG and JPEG-LS up to 16 bits |
| [JPEG 2000](#jpeg-2000) | Signed or unsigned, 1–20 bits per component |
| [JPEG XL](#jpeg-xl) | Integers up to 24 bits and floating-point samples |
| [JPEG XR](#jpeg-xr) | Integer, fixed-point, half and single precision, including packed layouts |
| [AVIF](#png-jpeg-and-the-browser-formats) | 8 bits, also 10 or 12 bits for supported still images |
| [HEIC](#heic) | 8-bit display with a system HEVC decoder |
| WebP, BMP, ICO, TGA | 8-bit display |
| SGI RGB | Unsigned 8 or 16 bits |
| [PBM, PGM, PPM, PNM, PAM](#hdr-pfm-ppmpgmpbmpam) | Bilevel and unsigned samples up to 16 bits |
| [Layered documents](#layered-documents) | Previews and editable layers vary by format. Photoshop supports 8, 16 and 32 bits. |

## Opening files in VS Code

The viewer registers these file extensions with VS Code. For a different
default editor, choose **Open With… → Configure default editor**.

| File type | Registered extensions |
| --- | --- |
| TIFF and slide scans | `.tif` `.tiff` `.tf2` `.tf8` `.btf` `.geotiff` `.svs` `.qptiff` `.scn` `.stk` `.lsm` |
| Microscopy | `.czi` `.nd2` `.lif` `.lof` `.xlef` `.xlcf` `.xlif` `.sdt` `.xenium` |
| Medical images and volumes | `.dcm` `.dicom` `.nii` `.nii.gz` `.mha` `.mrc` `.mrcs` `.ccp4` |
| Scientific data and arrays | `.fits` `.fit` `.fts` `.fz` `.ftz` `.fits.gz` `.fit.gz` `.fts.gz` `.nc` `.nc4` `.cdf` `.h5` `.hdf5` `.npy` `.npz` `.safetensors` |
| HDR and depth | `.exr` `.hdr` `.rgbe` `.xyze` `.pfm` `.phm` `.pf4` `.dpt` |
| JPEG and related formats | `.jpg` `.jpeg` `.jpe` `.jfif` `.jif` `.jps` `.mpo` `.thm` `.jls` `.jp2` `.jpf` `.jpx` `.j2k` `.j2c` `.jpc` `.jph` `.jhc` `.jxl` `.jxr` `.wdp` `.hdp` |
| Camera raw | `.dng` `.cr2` `.cr3` `.nef` `.nrw` `.arw` `.srf` `.sr2` `.raf` `.rw2` `.rwl` `.orf` `.ori` `.pef` `.srw` `.3fr` `.fff` `.iiq` `.mrw` `.erf` `.dcr` `.kdc` `.mef` `.mos` |
| Other photos and graphics | `.png` `.apng` `.bmp` `.dib` `.ico` `.cur` `.webp` `.avif` `.heic` `.heif` `.hif` `.tga` `.icb` `.vda` `.rgb` `.rgba` `.sgi` `.bw` `.ppm` `.pgm` `.pbm` `.pnm` `.pam` |
| Layered documents | `.ora` `.kra` `.krz` `.psd` `.pdd` `.psdt` `.psb` `.xcf` `.afphoto` `.afdesign` `.afpub` `.af` |
| Other gzip files (up to 1 GiB unpacked) | `.tif.gz` `.tiff.gz` `.exr.gz` `.pfm.gz` `.ppm.gz` `.pgm.gz` `.pbm.gz` `.pam.gz` `.npy.gz` `.nc.gz` `.dcm.gz` `.mrc.gz` `.xcf.gz` |

- For NRRD, MATLAB and PyTorch files use **Visualizer → Open as Image** in
  Explorer. For a raw binary file run **Open Raw Data File…**.
- For DICOM and Zarr folders run **Open Folder as DICOM Dataset** or
  **Open Folder as Zarr Dataset**.
- Local [Sintel depth maps](#sintel-depth-dpt) open after a content check.
  Other `.dpt` files use the standard editor.

See [Getting started](./getting-started.md) for editor associations and URLs.

## How decoding works

The viewer keeps image data separate from display settings. Changing the
contrast range or gamma changes the picture. The pixel readout still shows
the image values. Some formats apply a scale, offset, lookup table or color
conversion when decoding. See the format notes for details.

The viewer can work directly with integer or floating-point samples. A
32-bit float is enough to draw most images, but it cannot represent every
32-bit integer or 64-bit value. For formats such as TIFF, NumPy, FITS and
NetCDF, the viewer can retain higher-precision data for pixel inspection
and measurements. For example, two adjacent object IDs can look identical
on screen yet have different values under the pointer.

For very large images, the first picture may be a reduced preview. When you
zoom in, the viewer loads finer detail for the visible area. The TIFF picker
marks an approximate value while it waits for the original pixel. Operations
on the entire preview, including its histogram, can still reflect the
reduced image. See [large TIFFs](#tiff-and-ome-tiff) and
[display ranges](./rendering.md).

## Format notes

### HEIC

HEIC photos hold HEVC-compressed pictures. HEVC is patent-licensed, so the
viewer includes no decoder for it. It reads the container itself (tiles, crop,
rotation, mirroring, colour, transparency) and gives the compressed tiles to a
decoder the computer already has:

1. The browser engine's, through WebCodecs. It uses the operating system or the
   graphics card. Chrome reports HEVC support on Macs; Windows may need "HEVC
   Video Extensions" from the Microsoft Store, and Linux needs a graphics card
   and driver with HEVC support. VS Code's own engine reported none on macOS
   (VS Code 1.151), although the same Mac's Chrome did.
2. In VS Code on macOS, the extension can also use the Mac image converter
   (`sips`). It tries this first for transparent photos because some hardware
   video decoders change opacity values. The standalone website relies on the
   browser, so partial transparency can differ there.

If neither works, the viewer says so. Pictures are shown as 8-bit sRGB, like a
JPEG in the browser; 10-bit photos lose their extra precision. HEIF files with
AV1 or JPEG data, HDR gain maps, depth maps and further pictures in the file
are not shown.

### Camera raw

Photos of Canon, Nikon, Sony, Fujifilm, Panasonic, Olympus, Pentax, Samsung,
Leica, Hasselblad, Phase One and other cameras, and DNG files. **View** in the plane control,
or `[` and `]`, chooses what is shown:

- **Embedded JPEG** opens first. Cameras store a finished JPEG beside the sensor
  values, and the viewer reads only that part of the file. It is the picture as
  the camera developed it, with 8 bits per color. If it is smaller than
  640 pixels, the photo opens with its sensor values instead.
- **Sensor values** are what the sensor counted, one color per pixel. The pixel readout
  shows the stored number and the color of its filter, such as `2817 G`; the
  histogram and measurements use the same numbers. The colors on screen are calculated
  while drawing, on the graphics card where there is one: black and white level,
  the camera's white balance, [debayering](./viewing.md#debayer-demosaic), the camera's color
  matrix, and a brightness at which the brightest hundredth of the photo reaches white.
  No noise reduction, sharpening, lens correction or tone curve is applied, so the
  picture looks plainer than the camera's own.
- **Converted by macOS** is offered in VS Code when the extension runs on a
  Mac. The `sips` tool of macOS develops the photo, for the cameras macOS knows. This too is
  a finished picture, not the sensor's values.

A photo without a JPEG opens with its sensor values. They are read by a separate decoder
of about 1.3 MB (compressed), which is loaded the first time it is needed. Cameras it does not know, and
layouts of color filters without a debayer pattern, get a message instead. A choice
of range in the status bar replaces the black and white level.
Files that end in `.raw` open as [raw data](#raw-data), unless their first bytes
are those of a Panasonic or Leica photo.

### TIFF and OME-TIFF

Decoded by a Rust/WebAssembly decoder, with a JavaScript fallback for files it
cannot yet handle. Handles horizontal and floating-point predictors, tiled and
stripped layouts, both planar configurations, multi-channel data, integer
samples of 1 to 32 and 64 bits, signed or unsigned, and floating-point samples
of 16, 32 and 64 bits, in every combination. Big TIFF (`tf8`, `btf`) is
included, and so are the TIFF files of slide scanners and microscopes: Aperio
`svs`, Akoya `qptiff`, Leica `scn`, MetaMorph `stk` and Zeiss `lsm`. The pixel
size that Aperio, Leica, Philips, MetaMorph and Zeiss write into their own
metadata sets the measurement scale. A stack with a directory for its first
plane only, as ImageJ writes above 4 GB, shows all its planes. Tiles that a
sparse GeoTIFF never wrote read as zeros, and byte counts
that a writer left out are worked out from the file.

Gray, RGB and multi-band samples keep their stored values. Palette, YCbCr, CMYK
and L\*a\*b\* (CIELab, ICCLab and ITULab) images are shown, and read out, as RGB.
For a palette image the readout also shows the stored number before the colour, as
in `index 1 (128 000 000)`, so land-cover maps and masks show their class. The
nodata value of such a file is one of these numbers and hides no colours.
SGI LogL and LogLuv images decode to luminance and linear RGB in floating point.

Compression: none, LZW, Deflate, PackBits, Zstd, LZMA, LERC (including GDAL's
LERC_DEFLATE and LERC_ZSTD), PNG-in-TIFF, JPEG (also lossless and 12-bit), JPEG
2000 (including the Aperio 33003/33004/33005 codes slide scanners write), JPEG
XR (34934, and the 22610 code Hamamatsu NDPI files use), JPEG XL (50002, and the
52546 that DNG 1.7 defines), WebP, SGILog, and CCITT Group 3/4 and Modified
Huffman fax (stripped or tiled). Every one of these is decoded in pure Rust, so
they work the same in VS Code Web as on the desktop. LERC is lossy when it was
written that way; the decoder reproduces the reconstruction its own encoder
defines. Pixels a LERC blob marks invalid read as NaN in float rasters, as
libtiff and GDAL do, and as zero in integer ones. JPEG 2000 decodes at its
native bit depth, so a 16-bit image stays 16-bit.

JPEG 2000, JPEG XR, LERC, LZMA, WebP and lossless or 12-bit JPEG are decoded by
a second WebAssembly module downloaded only when a file declares one of them —
see "How the decoder is packaged" below.

Old-style JPEG (compression 6) opens in the forms found in scanner archives: a
complete JPEG inside the file, a separate header, or bare tables with the image
in strips. Three-channel pages are read as YCbCr even where the file says RGB,
as libtiff does.

Some files with ordinary JPEG compression (7) say RGB in their tags although the
JPEG data states that it is YCbCr, by a JFIF or an Adobe marker. The JPEG data is
believed then, and the Metadata panel says so under **Colors**. Without such a
marker the tag decides.

Not decoded: lossless old-style JPEG stored as bare tables, and the legacy
PixarLog, ThunderScan, NeXT and JBIG codecs. Files using any of these
report the codec by name rather than failing silently.

A TIFF that is cut short or has damaged strips or tiles shows the part that can
be read. A notice and the Metadata panel say how much that is; the rest is NaN
in float images and 0 in integer ones, and does not count for the display range.
This needs the page directory, which some writers put at the end of the file.

Pixels that a mask page declares to be outside the scene, as GDAL writes them
for aerial images, are hidden: they have the no-value colour, read `nodata` and
do not count in the automatic range, the histogram and measurements. **Show
Masked Pixels** in the right-click menu shows them as they are stored, until the
next file is opened. A picture of more than 300 million samples (100 megapixels in
RGB) without smaller levels opens without its mask.

Multi-page files are navigable with `[` and `]`. OME-TIFF adds semantic
dimensions and multi-file datasets — see [datasets](./datasets.md).
A plane that the file set does not hold is marked as not available, and the
channel composite leaves it out and says so.
ImageJ TIFF hyperstacks also expose separate channel (C), slice (Z), and time
(T) controls when their declared dimensions match the stored pages.
A TIFF from ImageJ opens with the display range it was saved with, for each
channel of a composite. In the range menu it is called **Saved in ImageJ**, and
**Full range** beside it uses the minimum and maximum of the image. An 8-bit
image has a saved range only when its contrast was changed in ImageJ. Minimum
and maximum values that GDAL notes in a file are not used for display.

Scientific TIFFs with multiple data bands show a **Band** selector alongside
the page controls and automatic resolution readout. GDAL band names appear when available, and
auto-normalization adjusts to the selected band. RGB and grayscale-with-alpha
images retain their usual colour display. Click the navigator title to collapse
it to a compact header; click again to expand. Dragging still moves the panel,
and the focused title also responds to Enter or Space.

TIFF resolution tags and OME-XML physical pixel sizes are read automatically and
used to pre-fill the measurement scale, so an ROI area can come out in µm²
without you typing anything.

TIFFs with stored overviews (Cloud-Optimized GeoTIFF, whole-slide images) open
at the level that fits the window once the full image exceeds 40 megapixels,
and load detail as you zoom. This covers overviews stored as reduced-resolution
pages and those stored in the SubIFDs of any page, as pyramidal OME-TIFF and
tifffile's `subifds` do. Large files that hold several pages or levels are read
in parts, so only the image on screen is loaded.

Large single-page grayscale TIFFs can open without stored overviews. The
viewer generates a preview for signed and unsigned integer and floating-point
images of 8 to 64 bits when either side exceeds 32,767 pixels or the image exceeds
268,435,456 pixels. Float32 images also use this path above 130 megapixels.
WhiteIsZero images and 8- or 16-bit palette images such as land-cover maps are
included. This requires upright data with independently decodable strips
or tiles of at most 8 million pixels. Contiguous uncompressed strips can be
split into smaller bands, even when the file contains only one strip.

Colour TIFFs too large for a canvas open the same way: interleaved 8- or 16-bit
RGB and RGBA, and JPEG-compressed tiles or strips stored as YCbCr. The preview
and the zoomed detail hold the file's own pixels. In the browser viewer and
JetBrains IDEs, uncompressed little-endian RGB strips are read from the file as
needed, so such a file can be larger than memory allows; other colour layouts
are read into memory whole.

The preview samples a regular grid. Auto uses the finite minimum and maximum
across the original image, including pixels between grid points. For a raw
unsigned image, once both limits of the sample type have been found, the
viewer can skip directly to the remaining preview rows. Only the colour channels
contribute to the RGB range. As you zoom, the detail label replaces the
preview label when finer pixels appear.
The picker reads the original pixel on demand and labels approximate values
until the exact value arrives. The file stays unchanged. Compressed files stay
in memory. On desktop, eligible large local uncompressed TIFFs can serve detail
directly from disk. Histograms, layer operations and exports that use the loaded
raster operate on the preview. Streaming full-resolution export is unavailable
in this mode.

Fax scans too large for a browser canvas (more than 268 million pixels, or a
side above 32,767) open the same way. This covers single-page CCITT TIFFs stored
upright as tiles or strips of at most 8 million pixels each. The preview averages
the source pixels, so thin lines turn grey instead of disappearing, and zooming
in shows the original black and white pixels.

`WhiteIsZero` grayscale files are painted inverted, while the pixel picker, histogram and
measurements show the values stored in the file. With a colormap selected, the colormap
applies to the stored values. 1-bit pages are the exception and read as 0 (black) and 255
(white).

### JPEG XR

Standalone `.jxr`, `.wdp` and `.hdp` files, decoded by the same Rust codec that
handles JPEG XR inside TIFF ([crates/jpegxr](../crates/jpegxr), a vendored
translation of Microsoft's JXRLib). Grey and RGB(A) at 8, 16 and 32 bits are
supported, unsigned or IEEE float (half or single precision), so a
scene-referred float JPEG XR keeps its range rather than being flattened to
8-bit. A photo with 8 bits per colour opens with its stored colours. An HDR
picture, such as a Windows screenshot, opens in gamma mode with the brightest
colour of 99% of its pixels as white (never below 1.0); the pixel readout, the
histogram and measurements keep the stored values. Alpha stored as a separate plane in the
container is decoded with the colour samples.

The packed and fixed-point pixel formats are expanded to plain samples: 5:5:5
and 5:6:5 to 8 bits, 10:10:10 to 0..1023, RGBE and the 16- and 32-bit fixed-point
layouts to float, and black-and-white scans to 0 and 1. CMYK is shown as RGB,
and files with up to eight measured channels keep them all. Alpha may be a
separate plane or part of the image. A file that ends early shows the rows it
holds and says how many; the packed YUV layouts are refused by name.

### GeoTIFF

A GeoTIFF is an ordinary TIFF carrying a few extra tags, so these files open
like any other TIFF (the `.geotiff` suffix included) — what changes is what the viewer can tell you about them.

The GeoKeyDirectory (34735, with values indirected through 34736 and 34737) is
unpacked into named keys, so the metadata panel shows
`ProjectedCSTypeGeoKey — EPSG:32631 (WGS 84 / UTM zone 31N)` where a raw tag
dump shows `1, 1, 1, 8, 1024, 0, 1, 1, ...`. UTM zone names are computed from
the EPSG code, so all 120 WGS 84 zones are named; a code outside the handful
otherwise recognized reports its bare number rather than a guess.

Hovering a pixel reports its position in the raster's own coordinate system,
next to the pixel index. Georeferencing is read from ModelPixelScale (33550)
plus ModelTiepoint (33922), or from ModelTransformation (34264) when the raster
is rotated — 34264 wins where a file carries both, since the scale/tiepoint
pair cannot express rotation. GTRasterTypeGeoKey is honoured: PixelIsArea
anchors coordinates at a pixel's corner and so reads out its centre half a
pixel in, while PixelIsPoint is already a centre and is taken as-is.

Large files open at a stored overview, which carries none of these tags when
GDAL wrote it. The placement, band scales, units and names are then taken from
the full-resolution page, and positions are always those of the full image.

Two deliberate limits. A file with multiple tiepoints and no scale describes a
GCP warp rather than an affine placement, and that is declined rather than
approximated by its first point. And projected coordinates are NOT converted to
latitude/longitude — that needs the projection maths and a datum database, and
a wrong latitude would look entirely plausible. Rasters that are already
geographic do read out as lon/lat, because no projection is involved.

### JPEG 2000

Standalone `.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`, `.jph` and `.jhc`
files, decoded by the same Rust codec that handles JPEG 2000 inside TIFF
(compression 34712 and Aperio's 33003/33004/33005). Both spellings open: the
boxed JP2/JPX container and the bare SOC/SIZ codestream a `.j2k` holds.
High-throughput JPEG 2000 (HTJ2K, Part 15) codestreams decode through the same
path; lossless ones, colour included, match the encoder's samples exactly.

This exists mostly for remote sensing. Every Sentinel-2 L1C/L2A band inside a
`.SAFE` product is a standalone `.jp2`, and those files carry no wrapper to
describe their samples.

The decode is at NATIVE precision, and the precision is read off the
codestream rather than from the storage width — which matters more than it
sounds. A Sentinel-2 band is 12-bit data stored in 16-bit samples: normalizing
it against 65535 would render a perfectly correct decode at a sixteenth
brightness. The viewer normalizes against 4095 instead, and defaults such files
to auto-normalize, because reflectance values occupy only the low end of even
the 12-bit range.

Color files of up to 8 bits open with their stored colors, like a PNG. Gray
files, files with more than 8 bits, signed ones and files with a fourth
component that is not transparency, or more than four, open on the range of
their own values.

Samples of 1 to 20 bits decode, signed or unsigned, and components may differ in
both. Deeper ones are refused with a message.

Colours are shown as the file describes them: palette indices are looked up,
sYCC and YCCK are converted to RGB, and CMYK is shown as RGB without a colour
profile. The last of two or four components is transparency only if the file
says so; otherwise the picture is drawn opaque and the pixel readout lists the
component as another band. A file with more than four components gets a
**Component** selector: components 1 to 3 as RGB, or one at a time.

Images above 50 megapixels open reduced, from only the lower resolution levels
the file already contains, and load detail where you zoom in. The readout and
measurements still read the stored samples; the automatic display range comes
from the reduced picture. Files with a palette, with components of different
sizes, or with an image offset are always decoded whole.

The readout shows map coordinates for georeferenced files, from a GeoJP2 box or
else a GMLJP2 grid, in the file's own reference system. The capture resolution
box gives the pixel size for measuring and the scale bar. The Metadata panel
lists the reference system, XML boxes and Exif tags.

A file that is cut short opens as far as its data goes, with a message that
parts are missing. JPEG 2000 inside TIFF, DICOM and EXR is refused in that case.

### EXR

Half and full float, grayscale, RGB and RGBA, scanline or tiled, with any of
the classic compressions (none, RLE, ZIP, ZIPS, PIZ, PXR24, B44, B44A, DWAA,
DWAB). A file opens on its RGB(A) group, always from a single layer: the
channels without a layer name first, then a layer called `Combined`, `Beauty`,
`rgba`, `main` or `C`, then the first complete one. A file with only an alpha channel
or with custom channel names (render AOVs) opens on its first channel as
grayscale. When a file holds more than that, a **Channels** selector in the
navigation overlay lists everything else: the `Z` of an RGBA+Z render, each
layer of a Blender multilayer file (`ViewLayer.Depth.Z`, `ViewLayer.Normal.XYZ`
as colour, and so on), and each named AOV on its own. A layer with R, G and B
channels, or with three one-letter components such as X/Y/Z, is shown as one
colour image; any other channel is shown alone as grayscale. The shortcut shown
beside the selector steps through the list. A multi-part file lists every
part's channels the same way, named by part (`beauty.RGBA`, `depth.Z`), and
decodes only the part being shown; deep parts are skipped. A picked layer
carries over by name: the next file you open (the next frame of a render, say)
opens on the same layer when it has one, and on its default view otherwise.
Picking the default view again stops carrying a layer over.
Luminance/chroma files (`Y` with `RY` and `BY` at half resolution, as
OpenEXR's `RgbaOutputFile` writes them with `WRITE_YC`/`WRITE_YCA`) open as
colour, converted exactly as OpenEXR's own RGBA reader converts them, with the
luminance alone as a second choice; this works with every compression above,
and matches OpenEXR bit for bit except for the lossy DWA methods, which can
differ in the last bit of a half. Any other channel stored at a coarser
sampling is shown with each sample covering the pixels it stands for. ZSTD compression (OpenEXR 3.4 and newer) opens for
scanline and tiled images. HTJ2K (both chunk heights) opens for half
channels, bit for bit as OpenEXR decodes them; its decoder lives in the
separately loaded codec module, fetched only for such a file. HTJ2K on 32-bit
or subsampled channels, and ZSTD or HTJ2K on deep data, are reported by name
but cannot be decoded yet.

A colour picture whose header names other primaries than those of the screen,
such as ACES, opens with its stored numbers as they are. **Convert Colors to
sRGB** in the right-click menu shows it in the colours it was made with. Only
the picture changes, not the values. The choice stays for the files opened next,
in VS Code until it is closed, and leaves tabs that are already open as they are.

A file that is cut off, damaged in places or still being written shows the
blocks that are there. The missing ones are NaN, do not count for the range,
and a message says how many rows or tiles could be read. Integer channels, such
as object ids, are read out exactly, also above 16,777,216. The Metadata panel
lists every header attribute.

A file that stores only a part of its frame, such as a crop, opens at that
part's place in the full frame; the rest is empty and does not count for ranges,
histograms and measurements. **Show Full Frame** in the right-click menu switches
to the stored part alone and back. Pixel coordinates start at the top left of
what is shown. A file whose pixels are wider or taller than square, such as
anamorphic film, is drawn stretched to its real shape; **Show Real Pixel Shape**
switches that off. The values never change. Both choices stay for the files
opened next, in VS Code until it is closed.

The colours of an EXR with alpha already contain it. They are drawn that way, so
that glow without any alpha and soft edges keep their light. The readout shows
the stored values.

Color EXR images (R, G and B channels) open in gamma mode: 1.0 is white and the
linear samples get a gamma of 2.2. Values above 1 are real, not errors; lower the
exposure to see into them, or click the range in the status bar and choose
auto-normalize. Single channels, and layers named as depth, normals, position,
motion or ids, open auto-normalized to their own minimum and maximum.

### NIfTI-1 and NIfTI-2

Open single-file scalar `.nii` and gzip-compressed `.nii.gz` images with 1D to
4D data, also files compressed with `bgzip` or holding several gzip members. The Z and T controls select slices and time points. Integer
and floating-point voxel types are supported in either byte order; intensity
slope and intercept are applied to the displayed and inspected samples.
The worker retains the volume and decodes only the selected plane. Compressed
volumes are inflated once. Above 1 GiB only the compressed file stays in memory,
and each slice is unpacked from the nearest of the restart points noted on the
way through the file; the first jump far ahead waits until that point is
reached. The compressed file itself may have up to 2 GB. An uncompressed `.nii` has its slices read from the file one at a time.

The Metadata panel lists the volume's shape, voxel size, the directions its axes
point to (such as LAS), the transform, time step, intensity scaling, intent and
description. A volume opens on its middle Z slice, because the outer slices of a
scan are mostly empty; stepping to a volume or NumPy stack of the same shape stays
on the slice you were looking at. A NIfTI file whose intent code says that it
holds labels (1002) opens with the **Labels** colormap unless you chose another
one; files that do not say so stay gray. Slices are shown in stored voxel order: the viewer does not resample them,
and turns them only when asked. When the file says how the patient lies, **Turn**
shows them as brain viewers do, with the front or the top of the head up:
**Radiological** has the patient's left on the right and sagittal slices facing
left, **Neurological** is the mirror image. The choice stays
for the volumes opened after it, layers turn along, and the pixel readout keeps
naming the stored position; measurements and exports use the turned picture.
Letters at the edges name the sides of the patient when the file says how they
lie: **L** left, **R** right, **A** front (anterior), **P** back (posterior),
**S** top of the head (superior), **I** towards the feet (inferior). On a slice
tilted by more than about 20° a second letter follows, such as **AS**. They turn
with the picture, stay on screen when you zoom in, and are left out of exports.
**Hide Orientation Letters** in the right-click menu turns them off for all files.
**View** cuts the volume in the two other directions, named
Axial, Coronal and Sagittal when the file says how the patient lies and by the
voxel axes (XY, XZ, YZ) otherwise. Those views are stretched on screen to the
slice distance; exports, readouts and measurements keep one pixel per voxel.
Stepping through one of an uncompressed file reads one row per slice, or the
file whole (up to 1 GiB) when it cuts every row. Measurements use the spatial units and voxel spacing when the
displayed axes are orthogonal; unknown units or sheared axes remain uncalibrated.
Wide integers, float64 and scaled samples are drawn from a float32 carrier,
while the pixel readout and measurements report them exactly (scaled in
float64, as nibabel's `get_fdata` does). RGB24 and RGBA32 voxels
open as colour images and are never intensity-scaled. Dimensions beyond time
(vector and tensor components, such as displacement fields) get their own U, V
and W sliders. As in nibabel, the datatype decides the voxel layout when
`bitpix` disagrees, and a non-finite slope leaves samples unscaled. Complex
voxels get the same **Component** dropdown as complex NumPy arrays. Paired
`.hdr` / `.img` files are not supported.

CIFTI-2 files (`.dconn.nii`, `.pscalar.nii`, `.dtseries.nii` and so on) open as
their matrix, one stored row per image row. Dense ones have more rows than a
canvas holds and open on an overview that loads the stored values as you zoom.

### NRRD, MetaImage and MRC

These volumes open like NIfTI ones: one stored slice at a time, with sliders for
slices, time points and further dimensions, and no reorienting or resampling.
Uncompressed files are read slice by slice; compressed ones are unpacked once, or
above 1 GiB in parts, like NIfTI ones. Values stored inside each voxel are shown as a colour when the file
says so (or, in MetaImage, when there are three or four unsigned 8- or 16-bit
ones) and otherwise get a **Component** control.

- **NRRD** (`.nrrd`): VS Code and JetBrains IDEs leave this type to the 3D viewer;
  open it here through the Explorer's **Visualizer** menu, with **Open in Scientific Image Visualizer**
  in the project view of a JetBrains IDE, or in the browser viewer. Raw, gzip and text encoding, either byte order. Positions
  are shown as right, anterior, superior; patient spaces without a unit are in
  millimetres. bzip2 encoding is not supported.
- **MetaImage** (`.mha`): raw, zlib-compressed and text samples, either byte order.
- **MRC** (`.mrc`, `.mrcs`, `.ccp4`): 8-bit, 16-bit, half, float and complex
  modes, extended headers, image and volume stacks. The first stored row is on
  top, as in mrcfile; IMOD shows it at the bottom. The voxel size is given in
  nanometres. Modes 3 and 101 (complex 16-bit, 4-bit) are not supported. `.map`
  files are not claimed, because most are something else; give them the ending
  `.mrc` or `.ccp4` to open them.

Headers whose samples are in a second file (`.nhdr`, `.mhd`) are not supported.

### Raw data

A file that holds only samples cannot say how large its images are, so a small form
asks: width, height, number type, byte order, values per pixel, and how many bytes to
skip before the first image. The form starts from what the file's name says
(`scan_512x512x40_uint16.raw`), from your last answers, or from sizes that use up the
file exactly, and tells you how many images fit. Several images in one file get a
slider. A wrong width shows as slanted stripes: choose **Raw Data Layout…** in the
right-click menu to try other values while the image is on screen.

The answers are remembered. Another file of exactly the same size opens at once with
the same layout.

- **VS Code:** run **Open Raw Data File…**, or choose **Visualizer → Open as Raw Data**
  on a `.raw`, `.bin`, `.dat` or `.img` file in the Explorer. VS Code itself does not
  open `.raw` files in this viewer by default, because many are something else.
- **JetBrains IDEs:** right-click such a file in the project view and choose
  **Open in Scientific Image Visualizer**. For files with other endings, find the same
  action with **Find Action**.
- **Browser version:** open or drop the `.raw` file. Any other file the viewer does not
  recognise offers **Open as raw data…** below its message.

Packed 10- and 12-bit samples are not supported. The photos of cameras (`.cr2`, `.nef`, …)
open as [camera raw](#camera-raw).

### NPY / NPZ

Native NumPy parsing, no Python required. Open `.npy` or `.npz` directly with
Scientific Image Visualizer. NPZ supports stored and Deflate-compressed members
(including `numpy.savez_compressed`), ZIP64 sizes and data descriptors.

The shared dataset controls provide an **Array** dropdown for archive members,
**Layout** choices where channel interpretation is ambiguous, a **Field** dropdown
for structured arrays, and sliders for extra dimensions. Defaults interpret `(H, W)` as grayscale, `(N, H, W)` as a
stack, and `(N, H, W, 3/4)` as an RGB/RGBA batch. A trailing dimension of 1, 3 or
4 defaults to channels; choose **Grayscale / stack** if it represents a spatial
dimension instead. Choose **Channels first** for `(C, H, W)` or `(N, C, H, W)`, and
**Channels last, one at a time** for any other number of trailing channels, such
as `(H, W, 2)` flow fields or feature maps: a slider steps through them.
The **Channels** dropdown shows all of them together instead: the index of the
largest (argmax), the largest value, the mean, the norm, or the first 64 side by
side, with their stored values or each scaled to 0..1. Two channels can also be
shown as optical flow: colors as in the Middlebury benchmark, magnitude, or angle.
It works for the slices of a stack, too, up to 256 MB.
Axis numbers refer to the original NumPy shape and slice indices start at zero.

C-order and Fortran-order arrays, little/big-endian samples, and NPY versions
1–3 are supported. Numeric dtypes include `f2 f4 f8`, `u1 u2 u4 u8`,
`i1 i2 i4 i8`, booleans, and complex `c8 c16`. A complex array adds a
**Component** dropdown to show its magnitude, real part, imaginary part or phase
(in radians). Scalars and vectors are displayed as a single pixel
or row. `datetime64` and `timedelta64` arrays show the count of their unit, with
NaT as NaN. A structured array shows one numeric field at a time. Unsupported
object and string arrays are skipped during image selection; the Metadata panel
lists every member of an archive, with the reason for those not shown. Pickle is
never executed. A `scipy.sparse.save_npz` archive opens as its matrix; one too
large to fill in (512 MB, or a side above 32,767) shows how many stored entries
fall into each block. Image-sized members are preferred over small calibration matrices.

Only the selected plane is converted and scanned for display statistics. The
worker retains the source and the active inflated NPZ member for slice changes.
NPZ archives of 64 MB or more that hold several stored arrays are read one array
and plane at a time, and so is every local archive above 2 GB.
Ordinary C-order 2D float32 NPY files retain the zero-copy loading path. Uint8
and uint16 planes retain their integer storage; other types use the existing
float32 display carrier, with full-precision values kept for the readout
wherever float32 would round them.

A C-order 1D or 2D `.npy` array too large to open whole (more than 268 megapixels,
a side above 32,767 pixels, or more than 130 million samples) opens on an
overview and reads the stored elements for each view from the file as you
zoom; the sample readout always shows the stored value. This works for files
of any size, including above 4 GB. For uint8, uint16 and float32 the overview
is read in one pass over the file, so auto-normalization uses the range of
every sample. Other dtypes read only the overview's rows and normalize to
their range. Stacks keep plane navigation and read one plane at a time, also
from files above 4 GB.

See [multi-dimensional datasets](./datasets.md#numpy-npy--npz) for an example.

### safetensors and PyTorch

`.safetensors` files and the files `torch.save` writes (`.pt`, `.pth`) open like an NPZ
archive: **Array** lists every tensor by name, such as `model.0.weight`, with its shape
and type, and the same **Layout**, **Channels** and axis controls apply. bfloat16
values are shown exactly. Large files are read one tensor and plane at a time.

A PyTorch file describes its tensors in a pickle. The viewer reads that description as
data and never executes anything in it. Tensors in dictionaries, lists, whole pickled
modules and optimizer states are found; views such as a transposed tensor are shown as
PyTorch would. Quantized and sparse tensors are not supported, nor are files from before
PyTorch 1.6 (2020), which need to be saved again.

VS Code opens `.safetensors` by itself. `.pt` and `.pth` are also used by other tools, so
open them through the Explorer's **Visualizer** menu, or in the
browser version.

### MATLAB

`.mat` files of versions 5 to 7 open like an NPZ archive: **Array** lists every numeric
and logical variable, including those inside structures and cell arrays, such as
`camera.K` or `cells{2}`. An `H × W × 3` array opens in color. Every other dimension
after the first two gets a slider, numbered as in MATLAB (**Axis 3** is the third
dimension). Complex variables are listed twice, as real and imaginary part. Sparse
matrices, text and objects are named in the Metadata panel but not shown. Version 7.3
files are HDF5, where MATLAB exchanges rows and columns, and open that way with the [HDF5 reader](#fits-dicom-netcdf-czi-nd2-lif-and-sdt);
files from before MATLAB 5 (1996) are not supported.

VS Code leaves `.mat` to other tools, such as Unity's materials: open these files through
the Explorer's **Visualizer** menu, or in the browser version. JetBrains IDEs open them, and
`.pt` and `.pth` files, with **Open in Scientific Image Visualizer** in the project view.

### Zarr folders

A Zarr dataset is usually a folder with many small files. Run **Open Folder as
Zarr Dataset** from the command palette, or right-click a `.zarr` folder in
the Explorer and choose **Open as Zarr Dataset**. On the website, choose
**More → Open Zarr folder…** or drop the folder on the page. In a JetBrains IDE,
right-click the folder in the project view and choose
**Open in Scientific Image Visualizer**.

Versions 2 and 3 open, with sharding and consolidated metadata, compressed with
zlib, gzip, Zstandard, LZ4 or Blosc. A folder with several arrays lists them;
extra dimensions get plane controls. OME-Zarr (versions 0.1 to 0.5) names the
axes and channels and sets the pixel size for the scale bar and measurements.
Outside OME-Zarr, `scale_factor`, `add_offset` and `_FillValue` are applied as
xarray does.

Only the chunks on screen are read. Planes above 50 million samples open on a
reduced overview and load the stored values as you zoom. Damaged chunks stay
empty and are named in a warning.

### FITS, DICOM, NetCDF, CZI, ND2, LIF and SDT

These share a lifecycle: parse the container, list the numeric arrays it
holds, let you pick one, then treat it as an image with extra dimensions.

Their samples are drawn from a float32 carrier. Where float32 would round a
value (doubles, 64-bit and large 32-bit integers, scaled samples), FITS and
NetCDF, like NIfTI and NumPy arrays, also keep the full-precision values, so
the pixel readout and measurements report them exactly. Images float32 holds
exactly carry no second copy.

- **FITS** — numeric HDUs from astronomy pipelines, including tile-compressed
  images (`.fits.fz` from fpack/CFITSIO) with RICE, GZIP, HCOMPRESS (lossless
  or scaled, with or without smoothing), PLIO or no compression and dithered
  or plain float quantization. Data cubes (NAXIS3 and beyond, such as
  spectral or time axes), tile-compressed ones too, step through their planes
  with the plane control. Files with several images (`SCI`, `ERR`, `DQ`, …)
  open on the first one and list the others, with their names and sizes, under
  **HDU**. Whole files compressed with gzip (`.fits.gz`, `.fit.gz`, `.fts.gz`,
  `.ftz`) open directly. From 32 MB on, cubes and files with several images are
  read in parts: only the plane on screen is loaded, which also opens files
  larger than memory. Plane controls show the coordinate of a linear axis, such
  as a frequency, or the Stokes parameter, and the Metadata panel lists the
  header as written. The pixel readout adds the position as DS9 counts it, from
  1 at the bottom left, such as `225x179 (FITS 226,221)`. Images above 130 megapixels, or with a side above 32,767
  pixels, open on a reduced overview (every n-th sample) and load the stored
  values as you zoom. Files that are cut short, and `.fz` files with damaged
  tiles, show what can be read with a warning; the missing part stays empty.
  Images open on the zscale range known from DS9 and IRAF, so a few bright stars
  do not turn the sky black. Click the range in the status bar to choose the full
  range or set your own.
  Three planes that are red, green and blue, as Siril, PixInsight and ASTAP
  store them, open as one color picture. **Color** in the plane control, or
  `[` and `]`, switches between RGB, Red, Green and Blue and back. Planes count as
  colors when the third axis is named RGB, or has no name, value, step or unit;
  three separate exposures stored without any of these open in color as well.
  For raw images from colour cameras, the debayer panel starts with the
  pattern in the header (`BAYERPAT`, `XBAYROFF`, `YBAYROFF`, `ROWORDER`).
- **DICOM** — series, slices, frames, echoes and time points. Use
  **Open Folder as DICOM Dataset** for extensionless studies; the viewer reads
  headers rather than filenames, searches subfolders (up to 10,000 files),
  groups by series, drops duplicate SOP instances, and orders slices
  spatially. The series with the most slices opens first; the list keeps the order
  of the scan. Series list their description. Images that share a slice
  position, such as fMRI volumes, diffusion weightings or cardiac phases, get
  a control of their own. Enhanced multi-frame files are ordered the same way
  by what they say about each frame, and the segments of a segmentation are
  listed by name. A Siemens mosaic, which holds all slices of a volume in one
  image, opens as stored; **Series** also offers its single slices. A whole-slide microscopy image opens on
  its tiles; **Series** also offers **Whole slide**, the tiles put together, for
  zoom levels of up to 25 megapixels, and in a folder all such levels of the
  slide. Every compression the viewer decodes works in
  folders too. The website offers the same as **More → Open DICOM folder…**
  or drop the folder on the page.
  Notes, marks and regions kept in overlay planes, including those in unused
  bits of the pixels, stay hidden until you choose **Show Notes and Marks** in
  the right-click menu. They lie over the image and change neither values nor
  exports. Annotations in separate presentation state files are not read.
  Letters at the edges name the sides of the patient: **R** right, **L** left,
  **A** front, **P** back, **H** head and **F** feet. They come from the slice's
  directions or, in radiographs, from the letters in the file; a file with
  neither, and one of a four-legged animal, shows none.
  Colour pictures with 8 bits per colour or a colour palette open as they were
  recorded; gray images, such as CT and MRI, use the automatic range.
  Values are the physical ones: Rescale Slope and Intercept, per frame in
  enhanced multi-frame files, a Modality LUT, or the scaling of a dose grid.
  The pixel readout adds the unit the file states, such as `HU`, `Bq/ml` or
  `Gy`. For PET images in `Bq/ml` it adds the standardised uptake value (SUV,
  by body weight), as do the statistics of a selected ROI. The stored values stay
  as they are. The metadata panel shows the factor and what it was computed
  from, or what the file leaves out, which is common in anonymised files.
  A greyscale image opens with the first window the file stores, as medical
  viewers do. Click the range in the status bar to choose another stored window
  or the full range; the choice stays while you step through the series and
  ends with it. Files without a window open on their minimum and maximum.
  Pixel Padding stays readable but does not count in the automatic range,
  the histogram or measurements. Measurements take their scale from Pixel
  Spacing, the 2D regions of an ultrasound image, or the detector or film
  scanner spacing.
  `MONOCHROME1` images are painted inverted, while the pixel picker,
  histogram and measurements report the stored (rescaled) values.
  `PALETTE COLOR` images expand through their lookup tables (plain or
  segmented) to RGB in the palette's 8- or 16-bit entry depth. 8-bit
  `YBR_FULL` and uncompressed `YBR_FULL_422` convert to RGB. 1-bit
  segmentations (Bits Allocated 1) read as 0/1 masks, frame by frame.
- **NetCDF** — classic (v3) format: CDF-1, 64-bit offset CDF-2 and 64-bit
  data CDF-5, including CDF-5's unsigned and 64-bit integer types. Samples are
  masked and unpacked as netCDF4-python does: `_FillValue` (or the type's
  default fill, except for bytes, which have none), `missing_value`,
  `valid_range` / `valid_min` / `valid_max`, `scale_factor` / `add_offset`,
  and `_Unsigned` integers. A file opens on its first field rather than on
  coordinates, cell bounds or grid mappings, which are listed last. The plane
  controls show the coordinate at each step, with times as dates in the
  calendar the file names (`2000-02-15`, `850 hPa`). Regular X/Y variables
  render as rasters; MPAS `nCells` fields render on their unstructured cell
  polygons in an equirectangular mesh view. The variable's and the file's
  attributes are listed in the Metadata panel. From 32 MB on, only the plane
  on screen is read, so files larger than memory open. Maps whose rows are stored
  from south to north are turned so that north is at the top, and the readout adds
  the stored row. Maps stored on their side (longitude by latitude, or with time as
  the last axis) are turned upright. If you work with row numbers, turn off
  `tiffVisualizer.netcdfNorthUp`, or **North Up** in the right-click menu of such
  a map (**More > North up for NetCDF maps** on the website), which shows rows and
  columns as they are stored; JetBrains keeps the
  choice until the IDE is closed.
- **NetCDF-4 and HDF5** (`.nc`, `.nc4`, `.h5`, `.hdf5`) — NetCDF-4 files are HDF5 underneath and
  are read by a pure-Rust HDF5 reader with contiguous, compact and chunked
  storage and these filters: deflate, shuffle, Fletcher-32, LZF, SZIP,
  scale-offset, Zstandard, LZ4, bitshuffle, Blosc (all codecs except Snappy)
  and JPEG-LS. Another filter is named in the message. Variables, dimensions
  and attributes map onto the classic model, so selection, masking, scaling
  and planes behave the same; variables in groups are listed as `group/name`.
  Integers, floats (half precision too), booleans and enums are read. Plain
  HDF5 files without NetCDF conventions open too, with `phony_dim_N`
  dimensions as netCDF-C names them. Only the plane shown is decompressed, and
  from 128 MB on only its chunks are read from the file. The reader ships in
  the separately loaded codec module, so a classic file never downloads it.
  Compound datasets, strings, attributes and links are read as tables, texts
  and entries under [Contents](./viewing.md#contents-of-a-file). HDF5 2.0's new
  chunk layout (version 5) and the pixels of virtual and external datasets are
  not read; the files they name are listed as links.
- **ND2** — Nikon microscopy. Pixels live in one chunk per acquired frame,
  addressed by a flat sequence index; the multi-dimensional shape is
  reconstructed from the experiment loop descriptors, inner loops included, so
  a time series over stage positions with a Z stack presents as separate `T`,
  `P` and `Z` sliders, and channels carry their dye or filter names. Where a
  loop is present in the data but absent from the header, the leftover factor
  of the frame count is recovered as an extra innermost `Frame` axis rather
  than collapsing the file into an undifferentiated list of frames. A colour
  camera's plane is shown in colour at any bit depth; fluorescence channels are
  shown one at a time behind a `C` selector. Uncompressed and lossless frames
  decode. A frame that was never written stays selectable, is empty, and the
  controls say that it is missing. A run stopped early ends at its last stored
  step. A file that lost its index, for example because the acquisition
  crashed, is searched for its frames. **Regions and binary layers** that
  NIS-Elements stored are offered in the ROIs tab of the
  [Measure panel](./measure.md).

- **LIF** — Leica microscopy. One file holds many image series of different
  shapes, selected with the `S` slider. Addressing is entirely stride-driven
  (each channel and each dimension carries its own byte increment), so planar
  and interleaved layouts, Z stacks, time series and mosaics all decode
  through the same arithmetic. Scans without a Y axis (xz, xt) show Z or time
  as rows. Series whose data was never written are marked `(empty)`, and one
  the file ends in is marked `(incomplete)`. Single images that LAS X saves on their own
  (`.lof`) open the same way. A **LAS X project** opens from its `.xlef` file,
  which names the images; their pixels are read from the `.lof` or TIFF files
  beside it when an image is shown. Images whose files are missing are left out
  with a message, as are images stored as JPEG, PNG or BMP. In the browser, drop the
  whole project folder. `.xlif` and `.xlcf` files describe one image or one
  collection of a project and open too where the folder above them can be read.
  In Python, a project cannot open yet, because a session serves single files. Raw lifetime recordings (FLIM) are not shown; the
  controls name them. `.lifext` sidecars hold derived data such as histograms
  and are not needed to read pixels.

  ND2 and LIF files are read in parts: the chunk map, the metadata and the
  one frame (ND2), or the XML header, the memory-block headers and the bytes
  of the shown plane (LIF). A large file opens without being read whole, and
  stepping through planes reads only each new plane.

  **Projections.** In CZI, ND2, LIF and FITS files, in volumes (NIfTI, NRRD,
  MetaImage, MRC), in NumPy stacks and in multi-page TIFFs, the right-click
  menu has **Maximum Projection over Z** (or over T, a detector axis, ...). For
  OME-TIFF and ImageJ stacks the axes are those the file names; a plain TIFF
  whose pages have one size and one channel projects over its pages. It shows all
  planes of the axis as one picture; the axis' slider turns into a list with
  mean, sum and minimum, and **Single planes** to go back. Values, histogram and
  measurements are those of the projection, and a channel composite projects
  every channel. Planes missing from the file are left out and counted in the
  controls. Mosaics too large to hold whole, pyramidal TIFFs and TIFFs with a
  nodata value cannot be projected.

  **Overview.** A LIF with several series, or an ND2 with several stage
  positions, has **Overview of All Series…** (or **Positions…**) in the
  right-click menu: a small picture of each with its name, size and axes, taken
  from the middle of the stack in the first channel. Pictures are read as they
  scroll into view, each with its own contrast. Click one to show it.

- **CZI** — Zeiss microscopy (ZISRAW). Each plane is stored as its own
  subblock, so the overlay gives one slider per non-spatial axis (Z, C, T,
  Scene, Phase, ...; the tooltip names the letter ZEN uses) and mosaic tiles are assembled into the full frame. Arrow keys step through Z
  and `[` / `]` through channels, as for a dataset. Channel sliders are
  labelled with the dye name from the embedded metadata, scenes with their
  names, and pixel scaling is reported in micrometres. A plane that was never
  acquired is shown empty, and tiles that cannot be read are left out; the
  overlay says so. Pixels without a tile read 0 but do not count towards the
  value range. Slide scans that store photos of the slide's label and of the
  whole slide show them with **Slide Label and Overview…** in the right-click
  menu. A slide with several scenes (sections, wells) opens on the first one;
  **Show All Scenes Together** in the same menu puts them all at their places
  on the slide. It is not offered when the file records every scene at the same
  place. Line scans show one row per time point or slice. Uncompressed, JPEG, LZW, JPEG XR, Zstd-0/Zstd-1,
  and experimental CHUNKED subblocks decode. CHUNKED supports both zstd and
  LZ4 chunks plus the optional 16-bit hi-lo preprocessing.
  Only the file's directory and the subblocks a view needs are read, so a
  plane of a large stack opens without reading the whole file. Mosaics above
  50 megapixels of grey or 16.7 of colour (200 MB decoded) open at the stored pyramid level that fits the window and
  load finer levels for the visible region while zooming, like large TIFF
  pyramids; a mosaic without stored levels is reduced from its tiles. Up to 50
  megapixels, pointing at a pixel reads its exact value from the file.

  A 9 to 15-bit camera whose file states its bit depth (CZI, ND2, LIF) uses
  that range in gamma mode, 0 to 4095 for 12 bits, unless a sample is above it.
  Colour pictures with 8 bits per colour in these files open with their stored
  colours; gray and 16-bit ones use the automatic range.
  The range set in ZEN when a CZI was saved is offered as **Saved in ZEN** beside
  the automatic one, for each channel; it stays the same from slice to slice.

- **SDT** — Becker & Hickl FLIM/TCSPC measurements. Each spatial pixel stores
  a photon-arrival histogram rather than one intensity. The `Mode` control
  shows integrated intensity, a photon-weighted mean arrival time in
  nanoseconds, or one raw time bin selected with `T`; multi-block files add a
  `B` control and open on their first image, and blocks that hold several
  detector channels add `C`. Decay curves and other blocks without an image
  are drawn as one row per curve. Uncompressed, ZIP- and LZ4-compressed blocks
  are supported. Pixels without photons have no mean arrival time (NaN).
  Mean arrival is an exploratory visualization, not a fitted fluorescence
  lifetime. **Show Decay Curve** in the right-click menu plots the photons over
  time of the pixel under the pointer, beside those of the selected ROIs or the
  whole image, each scaled to its own peak. A click in the plot shows the image
  at that time, and **Copy** puts the counts on the clipboard as CSV.

See [datasets](./datasets.md) for navigation.

### Sintel depth (.dpt)

Open a depth map directly. For local files VS Code checks the signature,
dimensions and length before opening the image. Other `.dpt` files such as
spectroscopy tables or presentation templates go to the standard editor.
JetBrains checks the header when the IDE has no file type for the name.

If your editor already associates `.dpt` with another tool, use
**Visualizer → Open as Image** in the VS Code Explorer or
**Open in Scientific Image Visualizer** in the JetBrains project view.
On the website, drop the file as usual.

The viewer opens [MPI Sintel](https://sintel.is.tuebingen.mpg.de/depth) depth
maps as a single grayscale plane. Readouts and measurements use the original
float32 values in metres. The display range follows the image, as it does for
grayscale PFM. Optical flow files (.flo) share the same signature but contain
two values per pixel. The viewer checks the full plane length and rejects
flow files and incomplete depth maps.

### HDR, PFM, PPM/PGM/PBM/PAM

Small, plain formats with no surprises. HDR is Radiance RGBE expanded to
float32. HDR and color PFM hold linear light, so they open like color EXR: 1.0 is
white and a gamma of 2.2 is applied. Grayscale PFM opens on its own range. PFM is float32 (PHM half-float) with the scale-sign endianness
convention; programs disagree on what the size of the scale means, so the
stored values are shown and a scale other than 1 is named in the metadata. The
NetPBM family supports both binary and ASCII variants. PAM (`P7`) reads 1 to 4
samples per pixel, 8- or 16-bit: greyscale, greyscale with alpha, RGB, RGBA and
CMYK (shown as RGB); of a file with more, the **Band** control shows one at a
time. Its `BLACKANDWHITE` maps keep 1 as white, unlike PBM.

A file that is cut off, or still being written, shows the rows it has. The
viewer says how many are missing; they are NaN in HDR and PFM, 0 in the integer
formats, and do not count for the display range.

### PNG, JPEG and the browser formats

PNG carries real bit depth information, and 16-bit PNG is preserved rather than
being crushed to 8. JPEG, WebP, AVIF, BMP, ICO and TGA are decoded as 8-bit
image data. These formats are worth opening here mainly when you want pixel
inspection, the histogram, measurement, or comparison against a scientific
image. An AVIF with 10 or 12 bits per sample keeps them, unless it has
transparency, an animation, or HDR or wide-gamut colours: the browser rounds
those to 8 bits, and the format label says so. The Metadata panel lists what these files say about
themselves, such as Exif data, colour profile and coding.

An HDR PNG, or an HDR AVIF of 10 or 12 bits, stores brightness on the PQ or HLG
scale. **Interpret as Light (HDR)** in the right-click menu turns it into the
light it stands for: 203 nits, the level of white paper, is shown as white,
exposure brings back what is brighter, and the readout adds the pixel's
brightness in nits. HLG is shown as on a display with a peak of 1000 nits.
While it is off, the picture is the browser's conversion to the screen's colours,
and the readout, histogram and ranges keep the stored values of a PNG. An
AVIF also reads out its stored values while this is on. Ranges and colormaps
keep working on the stored values. The choice stays for the files opened next, in
VS Code until it is closed, and leaves tabs that are already open as they are.

Animated PNG, WebP and AVIF files play at their own speed when they open. The
pause button beside the **Frame** slider stops them at the frame on screen; the
slider and the arrow keys then show any other frame. Readout, histogram,
measurements and metadata belong to that frame, and a 16-bit PNG keeps its 16
bits. While the animation plays they stay at one frame, which a note names.
Changing brightness, range or colormap also stops at the frame on screen; played
again, every frame is drawn with that setting. Browsers without the
`ImageDecoder` interface can step through an animated PNG but show WebP and AVIF
as they always did.

Icon and cursor files hold the same picture in several sizes. The largest opens,
and the **Picture** control shows the others.

The pixels of a palette PNG are numbers that point into a table of colours, and
segmentation masks keep their class numbers there. The readout shows the number
before the colour, as in `index 1 (128 000 000)`. Choose **Use Palette Index as
Value** in the right-click menu to make the histogram, measurements and
colormaps (such as Labels) work on the numbers; the picture keeps its colours
until you pick a colormap.

The browser hands 8-bit PNG and JPEG pixels over as RGBA. Pixel values from the
Python, REST and MCP session (and `inspect`'s channel count) still follow what
the file stores: one value for a grey PNG, grey and alpha when a `tRNS` key
makes it transparent, RGB for JPEG and opaque RGB or palette PNG. Targa
reports grey, grey and alpha, RGB or RGBA from its header. WebP, AVIF, BMP and
ICO report RGB, or RGBA when any pixel is transparent; the browser does not say
whether they were grey. A 16-bit PNG `tRNS` key also adds alpha: 0 where the
stored samples equal the key, 65535 elsewhere, with the samples unchanged. The alpha byte of a 32-bit BMP without a bitfield
header is reserved by the format, and the browser shows those images opaque. JPEG, PNG and
WebP are shown in the orientation their Exif data asks for (the browser turns
JPEG and PNG; the viewer turns WebP, which the browser leaves as stored).

The browser converts colours to sRGB by the file's colour profile. For JPEGs
with a Display P3, Adobe RGB, camera, scanner or grey profile the viewer reads
the stored values itself and uses the profile only for display. CMYK JPEGs and
profiles built from lookup tables still show the browser's converted values.

JPEG and opaque PNG files above 268 megapixels, more than a browser canvas can
hold, open reduced and load detail where you zoom in. The readout and
measurements read the full-size pixels, after the browser's colour conversion.
The automatic display range comes from the reduced picture.

### How the decoder is packaged

The viewer loads specialized decoders as needed. For example, a JPEG XR
image, a JPEG XR tile inside a TIFF and a JPEG XR block inside a CZI file
all use the same decoder. JPEG XL and camera raw each have their own
WebAssembly module. Opening an ordinary uncompressed TIFF does not require
those modules.

### JPEG XL

Decoded by [jxl-rs](https://github.com/libjxl/jxl-rs) at the file's own sample
type: an 8-bit `.jxl` arrives as 8-bit, a 16-bit one as 16-bit, and a float one
as float32 with its range intact. Integers of 17 to 24 bits keep their exact
values. Animations and multi-page files have a **Frame** control, which plays
at the file's own speed, and files with more than colour in them, such as a
depth map, a thermal image or a mask, a **Channel** control. An integer
picture shows in the colours of its profile, while the readout keeps
the stored values; PQ and HLG pictures are drawn as they are stored. CMYK files
are shown as RGB without their profile. Alpha that is premultiplied in an
integer file is divided out; a float file keeps its stored values and is shown
on black.

The Metadata panel names the coding (lossy, repacked JPEG), the colour space and
the Exif tags, also from compressed metadata.

A file that is cut short shows the parts and the sharpness that arrived, with a
notice. What is missing is 0, or NaN in a float file.

Its decoder is a **separate WebAssembly module** from the one every other
format shares, downloaded the first time you open a `.jxl` or a TIFF/DICOM
declaring JPEG XL, and never otherwise
— it is large enough that carrying it in the main module would slow down every
TIFF open to no purpose. TIFF compressions 50002 and 52546 and DICOM transfer syntaxes
`.4.110`, `.4.111`, and `.4.112` decode with this module in the same background
worker, preserving page, metadata, sample-type, and Bits Stored handling. TIFF
blocks with extra bands, half floats and 9 to 15 bits are read as well.

### Layered documents

OpenRaster, Krita, Photoshop PSD/PSB (also `.pdd` and `.psdt`), GIMP XCF and Affinity files open
through their saved or embedded preview, and — where the format's layer data is
readable — can be composed layer by layer in the [layers view](./layers.md).
8- and 16-bit Lab, duotone and multichannel PSD/PSB documents, whose layers
the PSD reader cannot parse, open as their composite only: Lab converted to
sRGB (without the embedded profile), duotone in gray, and multichannel as its
inks printed on white: the document's spot colours, or cyan, magenta, yellow
and black where it names none. A multichannel document with one or two plain
channels shows the first one in gray. 16-bit documents keep 16-bit samples, and
32-bit colour documents hold light and open as bright as a colour EXR.

A PSD or PSB with saved selections, spot plates or more channels than its
picture shows has a **Channel** control that shows each stored channel on its
own, with the name it has in Photoshop. The values are the stored ones: 255 is
selected in a selection, and 0 is full ink in a CMYK, spot or multichannel
plate. The picture itself leaves spot plates of RGB and CMYK documents out.

Documents with an RGB or gray colour profile made of curves and a matrix, such
as Adobe RGB or Display P3, are shown in those colours, flattened and as
layers; the pixel values stay the stored ones. The Metadata panel names the
profile and says when it is not applied: CMYK and table-based profiles, and
32-bit documents. OpenRaster and Krita use the profile of the merged image for
the flattened view.

The rule this follows: an operation that cannot be reproduced exactly is
reported as approximated or unsupported rather than silently skipped. A
composite that looks slightly wrong with an explicit badge is more useful than
one that looks plausible and is wrong.

## Not supported

- HDF5 2.0 chunk layouts, and virtual or external datasets, in NetCDF-4 and
  HDF5 files
- Legacy (pre-2012) ND2 files, which use a different container entirely, and
  ND2 files written with Nikon's lossy compression
- Multi-file CZI sets. CZI subblocks decode when uncompressed or compressed
  with JPEG, LZW, JPEG XR, Zstd-0/Zstd-1, or experimental CHUNKED
- DICOM videos (MPEG-2, MPEG-4 and HEVC transfer syntaxes)
- Writing back to any scientific format — export targets are listed in
  [export](./export.md)

Small synthetic files for manual checks live in `test-samples/scientific/` in
the repository.
