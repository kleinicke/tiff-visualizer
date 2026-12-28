[← Documentation index](./index.md)

# Getting started

## Opening an image

Click any supported file in the Explorer. For the formats this extension owns
outright — TIFF, EXR, NPY, FITS, DICOM, NetCDF, PFM, PPM, HDR, TGA, JXL and the
layered document formats — the viewer opens automatically.

PNG, JPEG, BMP, ICO, WebP and AVIF use the same default editor as the
scientific formats, including before/after previews opened from Git.

If an existing editor association selects another viewer, use **Right-click →
Open With… → Configure default editor → Scientific Image Visualizer**. This
also updates associations saved under the former `tiffVisualizer.previewEditor.option`
identifier.

Open a Sintel depth map (`.dpt`) directly. On disk, the viewer checks the header
and length first so that a spectroscopy table still opens as text. If another
editor opens the depth map, right-click it in Explorer and choose
**Visualizer → Open as Image**. Use that command for NRRD, MATLAB and PyTorch
files too.

## Opening an image from a URL

**Scientific Image Visualizer: Open Image from URL…** takes an `https://`
link and opens the image behind it. Scientific imagery increasingly lives at a
URL — a STAC catalogue hands out `https://` hrefs to Sentinel-2 bands, for
instance — and this saves downloading a file by hand before you can look at it.

The viewer reads a small prefix of the response and identifies supported
formats from their binary signature. The URL may therefore have no extension,
use a download endpoint, or even have a misleading suffix. A detected TIFF
still stays remote and range-backed; other detected formats use their normal
decoder. If the host blocks the probe or the format has no distinctive header,
the filename and browser-native fallback remain in effect.

TIFF stays at its original URL and is read in ranges so large tiled files can
stream only the required blocks. Other formats are fetched into the extension's
own storage. Nothing is written into your workspace. These copies are deleted
after 30 days, and the oldest earlier when they exceed 1 GB together. **Clear
Downloaded Images…** deletes them at once. Files open in a tab are kept.

The same works in the [browser version](https://images.f-kleinicke.de): paste a
link into the box on the start screen, or append `?url=<link>` to the address,
which makes a viewer link you can share. The bytes travel from the host to your
browser and nowhere else — which also means a host that refuses cross-origin
reads cannot be worked around; download the file in that case.

## The editor

The viewer fills the editor tab. There is no sidebar and no tool palette by
default — everything is either in the status bar, in the right-click menu, or in
a panel you open explicitly. Nothing overlays your image until you ask for it.

| Where | What you get |
| --- | --- |
| Status bar (bottom) | Size, pixel position, zoom, normalization range, gamma, brightness, histogram toggle, layers toggle, file size |
| Right-click in the image | The full command menu for the current image |
| Command Palette | Every command, prefixed **Scientific Image Visualizer:** |
| Panels | Histogram, Metadata, Measure, Channels, Debayer, Layers — each opened by command, right-click menu or status bar click |

Most status bar entries are clickable. Clicking the zoom entry resets zoom;
clicking the normalization entry prompts for a range; clicking gamma or
brightness prompts for values.

On the [website](https://images.f-kleinicke.de) the same entries sit in a strip
along the bottom of the page. **Options** there opens the right-click menu, so
every image action can be reached from the keyboard, and the zoom entry opens a
list of zoom levels with **Zoom in** and **Zoom out** buttons; **Whole image** in
that list is the reset. `Esc` closes a menu or a settings popover and returns
to the entry that opened it.

## Moving around

| Action | Input |
| --- | --- |
| Zoom | `Ctrl` (`Option` on macOS) + mouse wheel, trackpad or touch-screen pinch, or **Zoom In** / **Zoom Out**. With **Toggle Scroll to Zoom** on, the wheel zooms without a modifier |
| Reset zoom to fit | Click the zoom status bar entry, or **Reset Zoom** |
| Pan | Click and drag |
| Inspect a pixel | Hover — the value appears in the status bar |

Zoom is centred on the cursor, and past a certain zoom level the viewer switches
to nearest-neighbour sampling so individual pixels stay crisp and countable
rather than being blurred by interpolation.

## Keyboard shortcuts

These are active when a Scientific Image Visualizer tab has focus. The single
letters work the same in VS Code, on the website and in JetBrains, on any
keyboard layout:

| Shortcut | Action |
| --- | --- |
| `G` | Toggle histogram (VS Code on Windows and Linux also: `Ctrl` + `H`) |
| `I` | Toggle metadata panel (VS Code on Windows and Linux also: `Ctrl` + `M`) |
| `A` | Toggle measure panel (VS Code also: `Ctrl`/`Cmd` + `Shift` + `M`) |
| `Ctrl`/`Cmd` + `Shift` + `I` | Copy image information to clipboard (VS Code) |
| `?` | List every shortcut |
| `←` / `→` | Step through the dataset, collection, or TIFF pages (see below) |
| `[` / `]` or `PageUp` / `PageDown` | Previous / next page of a multi-page TIFF, or CZI channel |

The arrow keys pick one target, in this order: the primary dimension of a
[multi-dimensional dataset](./datasets.md) if one is loaded, otherwise the
[collection](./collections.md) if it holds more than one image, otherwise the
Z planes of a [CZI](./formats.md) stack, otherwise the pages of a multi-page
TIFF. They are ignored while you are typing in a panel
field.

Inside the [measure panel](./measure.md) single letters select tools: `V`
select, `R` rect, `E` ellipse, `P` polygon, `F` freehand, `L` line, `N` points,
`W` wand, `B` brush.

## A first pass on a float image

If you open a 32-bit float TIFF or an EXR and see a black or white rectangle,
nothing is wrong — the data simply does not live in 0–1. Do this:

1. Press `G` to show the histogram and see where the values are.
2. Click the normalization entry in the status bar and enter a range that covers
   them, or use auto-normalization to fit the actual min/max.
3. If the image is linear-light (rendered output, HDR capture), set gamma to
   2.2 out so it looks the way it would on a display.

[Normalization, gamma and brightness](./rendering.md) explains what each control
actually does to the numbers.

## Where settings live

Settings persist for the lifetime of the VS Code window and apply to every image
you open in it. They are not written to your workspace or user settings, and
they reset when the window closes. Per-format defaults mean a float TIFF and a
uint8 PNG start from sensible but different places.

A few preferences are real VS Code settings and do persist: scroll-to-zoom,
fit behaviour, the scale bar anchor, navigation keys, channel colours and
groups, the cell-table paths and `tiffVisualizer.gpuAcceleration` (default on).
The [command reference](./commands.md#settings) lists them all; see
[troubleshooting](./troubleshooting.md) for when to turn GPU acceleration off.
