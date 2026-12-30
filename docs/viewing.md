[← Documentation index](./index.md)

# Viewing and inspecting

## Pixel inspection

Hover anywhere on the image. The status bar shows the pixel coordinate and the
sample value at that position — all channels for multi-channel images, at full
stored precision. This is the raw value from the file, not the value being
drawn.

**Toggle Color Picker: Show Modified Values** switches that behaviour: the
inspector then reports the value after normalization, gamma and brightness have
been applied. Use it when you are debugging the display pipeline itself, or
checking whether something is clipping. Switch back before you quote a number.

In the [layers view](./layers.md) inspection always reports the rendered
composite — there is no single source value to report, so the original/modified
switch is intentionally unavailable there.

**Copy Image Information to Clipboard** (`Ctrl`/`Cmd` + `Shift` + `I`) copies a
text summary of the current image: dimensions, format, bit depth, channels and
statistics. It is the fastest way to paste context into an issue or a message.

**Paste Position** takes a coordinate from the clipboard and moves the view to
it, which is how you get two people looking at the same pixel of the same file.

## Zoom and pan

Hold `Option` (macOS) or `Ctrl` and scroll to zoom, scroll to pan, pinch
(trackpad or touch screen) to zoom — zooming keeps the point under the cursor
or fingers in place as far as the scroll range allows — click the zoom status bar entry to fit the
image again.

Set `tiffVisualizer.scrollToZoom` to `true` to zoom with the wheel or trackpad
scroll alone, about the cursor, and to pan by dragging the image. Single clicks
do not zoom in either mode; double-click fits the image when scroll-to-zoom is
enabled. On the website and in JetBrains scroll-to-zoom is on by default; turn
it off under **More → Scroll to zoom** on the website. Turning the setting off clears any drag displacement while keeping the current zoom level. Drag
position is preserved with the viewer's zoom state when its tab is restored.

Use **Scientific Image Visualizer: Toggle Scroll to Zoom** in the Command Palette
for quick switching, or assign it a keyboard shortcut. The command updates an
existing workspace setting if present; otherwise it saves your user preference.
Open viewers apply the change immediately.

**Zoom In**, **Zoom Out** and
**Reset Zoom** are also commands, so they can be bound to your own keys.

Beyond a certain magnification the viewer stops interpolating and draws hard
pixel edges. Individual samples stay countable, which matters when you are
checking alignment or looking for single-pixel artefacts.

## Same brightness for every plane

In Auto mode every page, slice or time point gets its own brightness range, so a
fading star looks equally bright in each. Turn on **Keep Brightness Range Between
Planes** in the right-click menu (**More > Keep brightness between planes** on the
website, or `tiffVisualizer.keepPlaneRange`) to keep the range while you step. It
works for TIFF pages, FITS, NetCDF, NIfTI and other volumes, NumPy, DICOM frames
and series, CZI, ND2, LIF and SDT.

The status bar then shows **Kept range**. Click it and choose **Fit this plane** to
use the range of the plane on screen from there on. Another file, series, channel
or variable starts with its own range.

## Histogram

`G` (also `Ctrl` + `H` on Windows and Linux), or **Toggle Histogram**, or the status bar entry.

The histogram is a draggable overlay showing the distribution of the current
image. It is computed from raw sample values, and it updates as you change the
display settings so you can see where your normalization range sits relative to
the actual data.

- **Drag the two handles** to set the lowest value shown (black) and the highest
  value shown (white) while you watch the image. The numbers under the handles
  are the current range. Values outside it stay in the plot, dimmed.
- **Only a handle can be dragged**, and a small movement or a click does
  nothing. `Escape` during a drag puts the previous range back.
- **Reset range**, or a double-click on a handle, goes back to the automatic
  range the image had. The button appears once a range was set by hand.
- **With the keyboard**, `Tab` to a handle and use the arrow keys; `Shift` takes
  steps ten times as large.
- **Exact numbers** are still typed under the normalization entry in the status
  bar.
- **A very narrow range** zooms the plot to its surroundings, so the handles
  stay apart.

The handles are absent where the plot does not show the image's own values: with
a gamma curve or brightness applied, in the layers view, in channel composites
(use the sliders in the Channels panel), and in the 24-bit grayscale and
normalized float modes.

- **Scale toggle** switches between linear and square-root vertical scale.
  Sqrt is the default because scientific images are usually dominated by a huge
  background peak that flattens everything else in linear scale.
- **Per-channel display** — grayscale images show one distribution, RGB images
  show three.
- **Hover a bin** to read its value range and count.
- **Find pixels** lights up the pixels of the bar you point at and dims the rest
  of the image: one class of a mask, one distance in a depth image, or the
  outliers in the last bar. In a color image, a pixel lights up when any of its
  channels has the value. It is off until you press it, and does nothing in the
  layers view, in channel composites and in the 24-bit grayscale mode.

The practical use: open the histogram, see two clusters, drag the handles around
the one you care about.

When a histogram is visible in the layers view it follows your layer edits using
a bounded sample of the composite. A hidden histogram costs nothing — no
readback and no scheduled work.

## Metadata panel

`I` (also `Ctrl` + `M` on Windows and Linux), or **Toggle Metadata Panel**.

Collapsible sections:

- **Contents** — what else the file holds, for FITS, HDF5, NetCDF, DICOM, CZI,
  ND2 and LIF; see [below](#contents-of-a-file).
- **File** — path, size, format label, dimensions, bit depth, channels.
- **Statistics** — min, max, mean and standard deviation of the current image.
- **Tags** — every tag found in the file, grouped as TIFF, GeoKeys, Exif and
  GPS. Tags are listed generically rather than filtered to a known list, so
  vendor-specific and unusual tags show up instead of being hidden.

For DICOM the tags are the whole header, read when the panel opens: a
**File Meta** section for the File Meta Information group (0002) after the
preamble, and a **Dataset** section for everything else. Each row shows the tag
number, name, VR and value. Sequences and their items form a tree; click a row,
or use **Expand all** / **Collapse all**, to open them. Private elements are
labelled with their Private Creator and their tag numbers are highlighted.
Binary values show their length and first bytes. Large headers, such as
enhanced multi-frame files with thousands of per-frame items, scroll without
slowing the panel down.

The filter box above the sections narrows every section at once. It matches
names, tag numbers such as `(0028,0030)` or `0028,0030`, VRs and values; the
sequences and items that contain a match stay visible around it. `Escape`
clears the filter. Hover a row to copy that one tag.

A value that is an XML or JSON document, such as the OME-XML in a TIFF, has a
**Read** button that opens it as a tree.

### Contents of a file

Scientific files often hold tables, texts and links beside their pictures. The
**Contents** section lists them all, with their size and attributes, and says
why something cannot be shown. Click an entry:

- An **image** is shown in the viewer. The one on screen is highlighted.
- A **text** opens in a window. XML and JSON are shown as a tree with a filter,
  or indented with **Text**. A DICOM report reads as a report, and the settings
  of CZI, ND2 and LIF files are there in full.
- A **table** opens in the same window. Only the rows on screen are read, so a
  table with millions of rows opens as fast as a short one. **Go to row** and the
  arrow keys move through it.
- A **curve**, such as a spectrum, opens as one. Any column of numbers of a
  table can be drawn too: press **∿** in its header, or choose it under **Curve
  of** and what it is drawn **over**. Click the curve to go to its row.
- A document inside a **DICOM** file, such as a PDF, is saved as a file.
- A **link** to another place in the file goes there. A link to another file
  opens it: VS Code looks for it at its path and beside the open file, and
  the list says **not found** when it is in neither place. The website asks
  you to choose the file. Links to network folders and web addresses are not
  followed.

A file without an image, such as a FITS catalog or a DICOM report, opens the
same way: the list replaces the error message.

**Rows in the image.** Rows of a table that lists objects are marked with rings:
a FITS catalog on opening, any other table with **Mark in the image**. Click a
ring to go to its row, or a row to see where it is. The positions come from
columns such as `X_IMAGE` and `Y_IMAGE`, or in FITS from `RA` and `DEC` through
the image's world coordinates. Choose other columns, and whether pixels count
from 0 or 1, beside the switch.

A value too long for its row ends in "…". Click the row (or focus it and press
`Enter`) to open the whole value below it, wrapped and selectable; click again
to close it. DICOM values that the header listing shortens (text over 2,048
characters, more than 32 numbers, binary data) are read in full when opened,
and copying such a row copies the full value too. Binary values show their
first 4 KiB as hex.

If the frame or plane slider would cover the panel's header in a narrow
window, the panel moves down below it until you drag it elsewhere.

The panel stays open as you move to the next image. In VS Code it also opens
with the next file you open in a new tab, for the rest of the session, like the
histogram.

The copy button in the panel header copies all metadata and statistics as JSON.

## Debayer (demosaic)

**Debayer (Demosaic CFA Image)** opens a panel for raw sensor images stored as a
colour filter array — one sample per pixel, colour determined by position.

Patterns: **RGGB**, **BGGR**, **GRBG**, **GBRG** (standard Bayer),
**RGB-IR 4×4** (OmniVision-style), **X-Trans 6×6** (Fuji), **RCCB** and **RCCC**
(automotive, with clear sites), **RGBW** (panchromatic), and **Quad Bayer 4×4**
(tetracell).

Algorithms:

| Algorithm | Behaviour |
| --- | --- |
| **Malvar-He-Cutler** | Gradient-corrected linear. Best detail. 2×2 Bayer only; other patterns fall back to bilinear. |
| **Bilinear** | Plain linear interpolation. Works for every pattern. |
| **Nearest (no interpolation)** | Copies the nearest sampled site. Invents no values — **use this if you intend to measure the result.** |

The channel view buttons show **RGB**, the individual **R**, **G**, **B**
channels, the fourth **IR/clear/white** channel where the pattern has one, and
**Raw** — the undemosaiced mosaic exactly as stored. Per-channel gains are
available for a quick white balance.

The nearest-neighbour warning is worth repeating: every interpolating demosaic
algorithm fabricates two thirds of the colour data. That is fine for looking and
wrong for measuring.

For the sensor values of a [camera raw photo](./formats.md#camera-raw), the panel starts with the pattern, levels
and white balance of the file.

**Revert to Original Image** returns to the stored mosaic.

## Point clouds

**Open as Point Cloud** sends the currently selected single-channel image plane
as an NPY file to the **3D Point Cloud and Mesh Visualizer** extension
(`kleinicke.ply-visualizer`), which must be installed separately. It uses the
selected array, slice or frame and the decoded sample values, without display
normalization, gamma or colormaps. Any source format exposing a scalar decoded
plane can use this handoff; it is not limited to the 3D viewer's depth formats.

RGB images, channel composites, layer blends, unavailable original samples and
in-progress loads are rejected. Samples are written as float64 to preserve their
existing decoded precision, at the decoded plane's resolution. Camera intrinsics,
pose and matching RGB are not transferred; the 3D viewer retains its usual
camera-parameter workflow.

The intermediate file is kept in the extension's cache while the 3D tab is open
and removed when that tab closes in the same session. Files retained across an
editor shutdown remain available for restoring the tab. Invoking the command
with a file outside the active image preview retains the original format-specific
handoff.
