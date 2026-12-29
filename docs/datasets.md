[← Documentation index](./index.md)

# Multi-dimensional datasets

Scientific images are frequently not one image. A microscopy acquisition has
channels, Z slices and time points; a CT study has slices and series; a climate
file has depth and time. This extension presents those as one logical image with
dimension controls, rather than as a folder of files sorted by name.

Navigate the primary dimension with `←` and `→`; the remaining dimensions get
their own controls in the viewer.

## NumPy (NPY / NPZ)

NumPy uses the same navigation panel as the microscopy formats. There is no
conversion or Python environment to configure.

For an NPZ containing depth predictions shaped `(3, 480, 640)`, RGB shaped
`(3, 480, 640, 3)`, and camera matrices:

1. Open the `.npz` with Scientific Image Visualizer.
2. Use **Array** to choose a prediction, ground truth, or RGB.
3. Use **Axis 0** to select view 0, 1 or 2. Each depth view is 640 × 480;
   each RGB view has three color channels.
4. Calibration matrices and `view_ids` are selectable numeric arrays too.
   Names such as `view_ids` do not automatically assign semantic axis labels.

**Layout** lets you correct ambiguous shapes, including channel-first images.
Switching arrays preserves slice positions on matching axes and selects the new
array's default layout. If an axis is shorter, its position is clamped to the last
available slice. Changing layout also retains axes that remain navigable.
Unsupported members do not stop other numeric arrays from opening. Only the
active member is fully decompressed, and its decompressed bytes are reused
while moving between slices.

## OME-TIFF

Reads OME-XML and exposes **image/series**, **channel (C)**, **Z slice** and
**timepoint (T)**.

Multi-file datasets are the interesting case: an OME dataset often spreads
planes across many physical TIFF files. The viewer presents the whole thing as
one image and transparently opens the right file and the right IFD as you change
C, Z or T. You navigate the experiment, not the filesystem.

`BinaryOnly` members automatically follow the metadata stored in a master
OME-TIFF or a companion `.ome` / `.ome.xml` file, so opening any member of a
dataset gets you the full dimensional structure.

Physical pixel sizes from OME-XML pre-fill the [measurement](./measure.md)
scale.

## DICOM

For a folder of DICOM files — including extensionless ones, which is the normal
case for exported studies — run **Scientific Image Visualizer: Open Folder as DICOM
Dataset**.

The viewer then:

- reads technical headers rather than trusting filenames
- groups images into **acquisition series**
- removes duplicate SOP instances
- orders slices **spatially**, not alphabetically

You pick a series and navigate its slices plus whatever other dimensions exist —
time, echo, and frame. Multi-frame objects, including JPEG Baseline compressed
ones, expose a **Frame** control.

The spatial ordering matters more than it sounds. Filename-sorted DICOM slices
are a well-known way to produce a stack that looks fine and is anatomically
scrambled.

> **Medical-use notice:** this is for developer, research and scientific
> visualization workflows. It is not a certified or cleared medical device and
> is not intended for diagnosis, treatment planning, clinical decision-making or
> other clinical use. Do not rely on it as the sole means of viewing or
> interpreting medical images.

## Multi-page TIFF

Plain multi-page TIFFs with no dimensional metadata are navigable by page with
`[` / `]` or `PageUp` / `PageDown`, and with the arrow keys when no dataset or
collection is loaded.

## Pyramidal TIFF (COG, whole-slide)

Some TIFFs store the same scene at several resolutions. These are overview
levels, not separate pages. Resolution selection is automatic: opening and
zooming choose an appropriate level, with original detail loaded over the
preview when the layout and memory budget allow it.

The resolution strip shows the level currently drawn in the viewport.
Its scale is independent of the display zoom percentage.

- **Preview 1/8** means one preview pixel spans eight original pixels along
  each axis.
- **Detail 1/4** replaces the preview label once finer patches are visible.
  **Detail 1:1** means those patches show original pixels. Other parts of the
  view can still be loading. Zoom out to the preview and its label returns.
- Hover the strip for the original dimensions and, when detail is visible,
  the number and size of the loaded tiles.

The title and resolution strip share one line. No scale readout is shown when
the preview is already 1:1. Click the title to collapse additional band or page
controls; the resolution strip stays visible.
Band and page selectors remain available when the file has multiple data bands
or separate images. There is no manual overview selector.

TIFFs with stored overviews generally open at full resolution up to about
40 megapixels if the canvas can hold them. Larger images use a suitable overview. Oversized pyramids use a
bounded set of detail tiles so the original image need not fit on one canvas.

Cursor positions always use original image coordinates. An overview readout is
labelled with its reduction; full-resolution values are reported when available.
Supported single-page grayscale and colour TIFFs without stored overviews
generate a preview when they exceed the canvas limits. Single-channel
Float32 images also do so above 130 megapixels. A 100 MP image that fits the canvas keeps the full-resolution
loading path. See the [format notes](./formats.md) for exact pixel reads.

## CZI

Zeiss microscopy stacks. The overlay gives one slider per non-spatial axis
(Z, C, T, ...), and channel sliders are labelled with the dye name read from the
embedded metadata.

- `←` / `→` step through **Z**, so a stack scrubs like a dataset does. They wrap
  at either end, and defer to a dataset or a multi-image collection if one is
  loaded.
- `[` / `]` or `PageUp` / `PageDown` step through **channels**.

The overlay repeats these bindings under the sliders. Dragging a slider updates
the image continuously rather than on release: one plane loads at a time and the
newest handle position is kept as the trailing request, so the image tracks the
handle as fast as the machine allows and always settles on the released value.

Mosaic tiles are assembled into the full frame rather than offered as a
selectable axis. Uncompressed, JPEG, LZW, JPEG XR and Zstd subblocks decode; see
[formats](./formats.md).

Pixel scaling from the CZI metadata is adopted as the measure
[calibration](./measure.md) in micrometres, including ScalingZ as the slice
depth, so a stack draws a real scale bar and measures in µm without being told
the scale.

Stepping planes re-decodes from bytes the decode worker keeps between requests,
so only the first plane of a file pays the read cost.

## NetCDF and HDF5

Classic (v3) NetCDF and NetCDF-4 (HDF5). Select a numeric **variable**, then move through its
non-spatial dimensions.

- Regular X/Y arrays render as rasters.
- **MPAS** `nCells` fields render on their unstructured cell polygons in an
  equirectangular mesh view — unstructured climate model output does not fit a
  raster grid, so it is drawn as the polygons it actually is.

NetCDF-4 files open through a pure-Rust HDF5 reader in the codec module,
which loads only for them. Variables in groups appear as `group/name`.

Other HDF5 files (`.h5`, `.hdf5`), as h5py writes them, open the same way: the
dropdown lists every numeric dataset that can be shown. A last dimension of 3 or 4
values of 8 or 16 bits is shown as color.

Everything else in the file is under **Contents** in the Metadata panel (`I`):
groups, attributes, tables, texts and links to other files. Columns of the same
length beside each other are also offered as one table. See
[Contents of a file](./viewing.md#contents-of-a-file).

## FITS

Numeric HDUs are listed for selection and then behave like any other image, with
full float support and the usual normalization controls — which matter here more
than most places, since astronomical dynamic range rarely survives a naive 0–255
mapping.

Tables, spectra and catalogs of the file are under **Contents** in the Metadata
panel (`I`), and the rows of a catalog are marked in the image. See
[Contents of a file](./viewing.md#contents-of-a-file).

### Playing an axis

The play button beside a slider steps through its slices, frames or time points
as a film, from the end back to the start. The speed starts at 10 per second, or
at the rate a DICOM file was recorded with, and can be changed while it plays. No
plane is skipped: a file that loads more slowly plays more slowly. Moving the
slider stops it.

### Keyboard layouts and preferred navigation keys

On US keyboards the default hints remain `[ ]`, `← →`, `< >`, and `{ }`.
Type those symbols normally (the last two pairs use Shift on US keyboards).
On other layouts, navigation selects distinct unshifted pairs near those
positions: bracket-position keys, comma/period, then semicolon/quote. For example,
a German layout uses `Ü +`, `← →`, `, .`, and `Ö Ä`. Unavailable or reported dead
keys are skipped in favour of another pair, with PageUp/PageDown and Home/End as
fallbacks. The hints show the selected keys.

A lone slice slider uses control 2's keys; a lone dropdown keeps control 1's keys.
Literal `[ ]`, `< >`, `{ }` remain alternatives for the corresponding defaults.
PageUp/PageDown also work for control 1 unless that pair is assigned elsewhere.
File collections keep the left/right arrows.

Layout lookup is optional. Without it, the familiar US defaults are shown until
an observed unmodified punctuation key identifies a different layout. Hints and
bindings update together when the layout changes.

In VS Code/Cursor, set **Scientific Image Visualizer: Navigation Shortcuts**
(`tiffVisualizer.navigationShortcuts`) in user settings to choose preferred keys:

```json
"tiffVisualizer.navigationShortcuts": {
  "1": ["KeyJ", "KeyK"],
  "2": ["ArrowLeft", "ArrowRight"],
  "3": ["Shift+KeyJ", "Shift+KeyK"]
}
```

Each pair is previous/next for that control position. Physical codes such as
`KeyJ` follow key positions; single characters such as `j` or `ü` follow the
character. `Shift+` is supported. Ctrl/Command/Alt combinations are reserved for
host shortcuts. Hints update immediately with setting changes. Custom pairs
replace the defaults and their aliases for that position; remove a pair to
restore its defaults. Invalid pairs fall back to defaults. Avoid duplicate
bindings and shortcuts already used by other viewer tools. These preferences
apply to all image formats, and VS Code persists them in the settings scope you
choose. Other hosts use the same automatic layout-aware defaults.
