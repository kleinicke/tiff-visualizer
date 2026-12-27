# Design experiments

Some design changes are built but switched off, so they can be compared in the
real viewer before one is kept or dropped. Every switch is off by default, and
with all of them off the viewer behaves exactly as before. The list lives in
`shared/experiments.ts`; `npm run test:experiments` checks that the VS Code
settings, the registry and this page agree.

## Turning them on

- **VS Code:** Settings, search for `tiffVisualizer.experiments`. Only the
  switches that change something in VS Code are listed there.
- **Website:** More › Experiments…, or open the page with
  `?experiments=all` (or a comma-separated list such as
  `?experiments=panelTiling,groupedMoreMenu`). The choice is kept in the
  browser's local storage.
- **JetBrains:** right-click the image › Experiments…. The choice is stored with
  the per-format settings.

Changes apply immediately; nothing needs a reload except the VS Code
walkthrough, which appears on the Welcome page once its setting is on.

## The switches

| Switch | Hosts | What changes | Where to look |
| --- | --- | --- | --- |
| `shortcutHints` | all | Context-menu entries show their key (G, I, A, Ctrl+C…); a new "Keyboard Shortcuts" entry and the `?` key open a list of every shortcut. | Right-click the image. Press `?`. |
| `pageLandmarks` | all | A hidden heading names the open image and the canvas becomes one labelled image for screen readers. Nothing visible. | Screen reader or the accessibility tree. |
| `websiteWheelZoom` | website | Plain scrolling zooms by default. Turning "Toggle scroll to zoom" off once is still remembered. | Scroll over an image on the website. |
| `jetbrainsWheelZoom` | JetBrains | The same default in JetBrains IDEs. | Scroll over an image in a JetBrains editor. |
| `browserShortcuts` | website, JetBrains | G toggles the Histogram, I the Metadata panel and A the Measure panel, because browsers take Ctrl/Cmd+H and M. Keys follow the physical key position. | Press G, I, A with an image open. |
| `colormapPopover` | website, JetBrains | "Apply Colormap" and "Decode Colormap to Float" open one small form with a colormap list instead of typed prompts. | More › Apply Colormap. |
| `exportFormatChoice` | website, JetBrains | "Export current view" asks for the format (PNG, plus OpenRaster, GIMP, Krita or Photoshop when images are stacked with Layers) instead of choosing silently. | More › Export. |
| `panelTiling` | all | The Metadata panel stops above the Histogram instead of covering it (it keeps at least 160 px). | Open Histogram, then Metadata. |
| `compactPhoneToolbar` | website | Below 520 px wide with an image open, "Open URL" moves into More, so the image tabs keep readable names. | Narrow the window or use a phone. |
| `accessibleImageTabs` | website | Each image tab is one button; its × is part of the tab. Click × to close, middle-click or Delete also close. Fixes the nested-buttons accessibility finding. | Open two images on the website. |
| `groupedMoreMenu` | website | More gets File, Compare, Analyze, View and Help headings and gains Debayer… and Cells…. The menu scrolls if the window is short. | Open More. |
| `lightHistogramColors` | all | In light themes the R, G and B curves are translucent tints, so where they overlap they mix instead of turning black. | Light theme, colour image, Histogram. |
| `currentNameInExports` | all | Export warnings and written ORA/KRA/XCF documents say "Scientific Image Visualizer" instead of "TIFF Visualizer". Reading files back is unaffected. | Export a layered image as ORA or KRA. |
| `walkthrough` | VS Code | Adds a "Get started with Scientific Image Visualizer" walkthrough (open, histogram, normalization, measure). | Help › Welcome › Walkthroughs. |
| `exrGamma` | all | Colour EXR images open in gamma mode (linear samples shown for the screen, 1.0 is white) instead of being stretched from their minimum to their maximum. Depth, normals and other data layers keep Auto. | `render-with-lamp.exr`; unchanged: `render-depth-only.exr`. |
| `autoRange16BitGray` | all | One-channel 16-bit PNG and PGM files open with Auto range instead of 0 to 65535. | `depth-millimetres.png` and `.pgm`; downside: `dark-night-photo.png`. |
| `autoRangeFloatGray` | all | One-channel PFM and float TIFF files open with Auto range instead of 0 to 1. | `disparity.pfm`, `terrain-metres.tif`; downside: `probability-never-above-0.33.tif`. |
| `fitsZscale` | all | In Auto mode, FITS images use the zscale range astronomy viewers start with. The full range is in the normalization menu. | `galaxy-and-stars.fits`. |
| `dicomFileWindow` | all | In Auto mode, DICOM images use the first window stored in the file. The file's other windows and the full range are in the normalization menu. | `ct-series/`. |
| `netcdfNorthUp` | all | NetCDF maps stored from south to north are drawn with north at the top. The pixel readout adds the stored row. | `temperature-south-first.nc`; unchanged: `temperature-north-first.nc`. |
| `niftiMiddleSlice` | all | NIfTI volumes open on the middle Z slice instead of the first. | `brain-phantom.nii.gz`. |
| `netcdfMapAxes` | all | NetCDF maps stored as longitude by latitude are drawn with longitude across and latitude down, and so are maps with time as the last axis. Axes count as latitude and longitude by their units, `standard_name` or `axis`, or by name when they have no coordinate. Which way up the map then lies is the business of `netcdfNorthUp`. | `rain-lon-by-lat.nc`; unchanged: `temperature-south-first.nc`. |
| `fitsColor` | all | A FITS image with three planes that are red, green and blue opens as one colour picture; the selector still shows each colour alone. The planes are colours when `CTYPE3` says RGB or the third axis has no name, value, step or unit. | `color-nebula.fits`; unchanged: `fading-star.fits`; downside: `three-exposures.fits`. |
| `fitsCoordinates` | all | The pixel readout of FITS images adds the position DS9 shows, counted from 1 at the bottom left. | `galaxy-and-stars.fits`. |
| `holdPlaneRange` | all | In Auto mode, stepping through the planes of a FITS, NetCDF, NIfTI, NumPy, DICOM or microscopy file keeps the range of the plane before. "Fit this plane" in the normalization menu uses the shown plane's own range and keeps that from there on. Another HDU, variable, channel or colour gets its own range. TIFF pages are not included. | `fading-star.fits`, `rain-lon-by-lat.nc`. |

The last eleven change what a file looks like, never its samples.
Their sample files are in `test-samples/display-defaults/` (made by
`scripts/make-display-default-samples.py`), and
`test/display-defaults-common.cjs` lists what most of them show off and on; `test/web/plane-choices.spec.ts` covers the
last four.

## Decisions that are not switches

- **README text** (proposal 3): wording only; decide when the kept switches are known.
- **Command titles** ("Toggle Measure Panel", "Toggle Channels Panel"): static
  `package.json` titles, so keep or revert directly.
- **Settings UI** (hide `experimentalRegionDecode`, shorten the `cells.*`
  descriptions): static `package.json` text, so change directly.

## Removing an experiment

Keep it: make the behaviour unconditional, delete its `experimentOn` checks and
its entry in `shared/experiments.ts` and `package.json`, and update this page.
Drop it: delete the same entries and the code behind them.
