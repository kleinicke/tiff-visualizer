# Scientific Image Visualizer for JetBrains

Standalone image plugin, version 0.5.0, ID `imagevisualizer`.
Builds solely from this repository. The independent 3D plugin lives in
`ply-visualizer/jetbrains`; neither plugin requires the other at build time.

## Build and try

Requires JDK 21, Node 24, root npm dependencies (`npm ci`) and the existing
WASM artifacts used by the website build.

```sh
cd jetbrains
./gradlew test buildPlugin
./gradlew verifyPlugin
./gradlew runIde
```

Install `build/distributions/scientific-image-visualizer-jetbrains-0.4.4.zip`
using Settings → Plugins → gear → Install Plugin from Disk, then restart.
Remove the old `Scientific Image and 3D Visualizers` prototype first: its old ID
means it is not replaced automatically. The standalone 3D Visualizer can remain installed.

The development IDE opens `../../test_data`; override with
`-PviewerTestProject=/absolute/path`. JCEF debugging uses port 9223 in `runIde` only.

## Shared viewer

Gradle runs `node scripts/build-web.mjs --jetbrains` from the repository root.
It builds directly into the plugin resources, independently of `web-dist`.
The website and IDE share the file list, format detection, settings and viewer
commands. The IDE entry point in `viewer.js` adds native gestures, status
callbacks and startup. Worker code, WASM and rendering are shared with VS Code.

Each editor serves its selected file on a private loopback URL. The host reads
up to 4 KiB to identify it while the viewer modules load. For TIFFs up to
256 MiB it also starts a conditional read against that revision. The viewer
takes over the same stream and compiled WebAssembly module when ready.
Larger TIFFs keep the range-based preview path. For uncompressed NIfTI
volumes from 8 MiB, the shared Rust decoder uses the initial header to
request only the chosen Z/T plane. Gzip volumes are inflated once and
kept for navigation.

All three hosts share preview planning and sampling for large scalar TIFFs.
Eligible files have a contiguous little-endian raw raster or contiguous
Deflate, PackBits or Zstd strips without prediction that occupy at least 98%
of the uncompressed size. The sampler scans every value for the display range
and retains a reduced image. Zoom and inspection read the original rows or
strips on demand. More heavily compressed files retain parallel decoding.
The website reads from the selected File. The IDE sends conditional byte
ranges to the editor server, which checks file identity, size and timestamps
to avoid combining a preview with detail from a changed file. For narrow
uncompressed crops the server packs just the requested row spans into one
response. Only the shared viewer interprets those bytes as image samples.

VS Code's Node-based preview workers and sibling-file access require
separate host capabilities. The single-file plugin does not register Xenium
directories. Compound names such as `.nii.gz` are registered as patterns.

## Files opened on request

Sintel depth maps use a file type detector that checks the header and file size
when the IDE has no association for `.dpt`. The project view action also opens
depth maps when another tool has claimed the extension.

NRRD, MATLAB, PyTorch and raw files are left to other tools, as in VS Code, and a
Zarr dataset is a folder. **Open in Scientific Image Visualizer** in the project
view (`OpenInViewerAction`) opens them. A Zarr folder is opened through its
metadata file, because the IDE has no editors for folders; the editor server then
serves the files of that folder, and nothing outside it.

## Scope and validation

Image associations are generated from this repository's VS Code manifest:
`node scripts/register-formats.mjs --check`. Common built-in image types retain
their IDE identity and alternative editor. Geometry formats are not registered.
All viewer assets are bundled locally, including workers and WASM.
Native image status widgets, macOS pan/pinch adapters and the image engine are retained.

Compatibility starts at build 243 with no artificial upper build limit.
Plugin Verifier passes PyCharm 2024.3.5 and 2026.2.3; future IDE API changes
can still require updates. JCEF is required. Display settings and view state persist for the IDE session (`ViewerSessionState`). Exports are sent to `ViewerServer` and saved by `ExportDialog`; browser downloads behave differently in each JCEF version.
Format registration does not establish full variant support in this host.

Without a local IDE, `scripts/test-host.sh` compiles and runs the tests for
the IDE-independent host classes with a plain JDK; CI runs it on every build.

After a Gradle build, run the Java-host browser smoke check:

```sh
node scripts/smoke-viewers.mjs /absolute/path/sample.tif
```

This exercises image loading, status updates, gamma/range changes and the pan
bridge. To test conditional reads, supply a single-strip uncompressed scalar
TIFF larger than 256 MiB that opens at a reduced resolution.

```sh
export TIFF_RAW_PREVIEW_SAMPLE=/absolute/path/large.tif
node scripts/smoke-viewers.mjs "$TIFF_RAW_PREVIEW_SAMPLE"
```

`npm run test:jetbrains:formats` (from the repository root) opens every file of
the website format matrix through the real `ViewerServer` and compares decoded
data and rendering with `test/web/goldens/format-matrix.json`. It needs only a
JDK 21; CI runs it.

A clean IDE install and physical trackpad checks are still needed.
See [release checklist](RELEASE.md) for the remaining publication gates and
[prototype history](PROTOTYPE-HISTORY.md) for earlier development results.

## Marketplace description

[DESCRIPTION.md](DESCRIPTION.md) is the Marketplace page and the IDE plugin
description. The build writes it into `plugin.xml`, and each upload replaces the
Marketplace text with it. Update it whenever a user-visible feature, format or
limitation changes in this host; its header says which section to use. Release
notes stay in `<change-notes>` in `plugin.xml`.

## Release signing

Use the signing environment variables listed in RELEASE.md, or pass
`-PsigningDirectory=/absolute/private/directory` containing `chain.crt` and
`private.pem` to `signPlugin verifyPluginSignature`. Keep private keys outside
source control. Dependency notices are collected automatically from the local
npm and Cargo dependency installations during packaging.

Verify an installed IDE without downloading another SDK with
`./gradlew verifyPlugin -PverificationIde=/Applications/PyCharm.app`.

Local builds and tests use the installed `/Applications/PyCharm.app` (override with
`-PlocalIde=/path/to/IDE`). Verification defaults to that same current IDE; older
IDE versions are no longer downloaded or tested. The declared minimum compatibility
version is unchanged; historical verification does not validate future changes.
