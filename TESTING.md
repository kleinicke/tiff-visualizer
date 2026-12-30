# Testing Scientific Image Visualizer

Use the Node version from `.nvmrc` and the Rust toolchain from
`rust-toolchain.toml`. Run these commands from the repository root.

```bash
npm ci
npx playwright install chromium
npm run compile:quick
npm run typecheck
npm run lint
npm run test:committed
```

`compile:quick` bundles the checked-in WebAssembly decoders. After changing Rust
or merging changes to it, run `npm run compile` and include the updated files in
`media/wasm`, including `build-record.json`. The committed suite checks that the
decoders match their sources.

## Choose a test

| What changed | Commands |
| --- | --- |
| Display defaults and controls | `npm run test:behavior` and `npm run test:format-defaults` |
| TIFF decoding, full resolution versus split strips | `npm run test:tiff-sample-formats` and `npm run test:strip-parallel` |
| TIFF previews and zoom | `npm run test:tiff-preview`, `npm run test:tiff-color-preview` and `npm run test:tiff-detail-workers` |
| Damaged input | `npm run test:malformed-inputs` |
| Workers, WebGL and WebGPU | `npm run test:playwright` |
| Standalone viewer | `npm run test:web:formats` for the format matrix or `npm run test:web` for the full suite |
| VS Code desktop and Web | `npm run test:vscode:formats` and `npm run test:vscode-web:formats` |
| JetBrains host (JDK 21) | `jetbrains/scripts/test-host.sh`, `npm run test:jetbrains:formats` and `npm run test:jetbrains:truncated` |
| Python client | Follow the [Python CI steps](.github/workflows/python-client.yml) to build the viewer, install the package and test the session API. |

To run a single browser test after `npm run web:build`, use a filename or a
test title. For example, this runs the collection navigation tests.

```bash
npx playwright test --config web/playwright.config.ts --project=chromium collection-navigation
```

For the VS Code matrix, `FORMAT_FILTER=jxl npm run test:vscode:formats`
selects paths containing `jxl`. On headless Linux prefix the desktop test command
with `xvfb-run -a`. The JetBrains checks use the Java viewer server. Run the
plugin's Gradle tests separately for code that uses the IDE SDK.

## Check the package before a release

CI runs both VS Code format checks against a freshly unpacked VSIX. The
workspace supplies test fixtures and expected results. VS Code loads its
extension, workers and decoders from the package. Run the same check locally
in a temporary directory with the following shell commands.

```bash
work=$(mktemp -d)
npm run docs:check
npm exec -- vsce package --no-dependencies -o "$work/image.vsix"
unzip -q "$work/image.vsix" 'extension/*' -d "$work/image"
FORMAT_MATRIX_EXTENSION_PATH="$work/image/extension" npm run test:vscode:formats
FORMAT_MATRIX_EXTENSION_PATH="$work/image/extension" npm run test:vscode-web:formats
```

The web harness writes its test bundle into the unpacked copy. The VSIX
itself stays unchanged. Remove the temporary directory after testing.

## Verify image quality and speed

The format matrix compares dimensions, sample types, whole-image statistics
and rendered pixels with [expected results](test/web/goldens/format-matrix.json).
Investigate changes in the original values and the display before updating
a golden. Record why a new result is correct.

Run `npm run test:web:load-time` on an idle machine after the correctness
tests. For comparisons between builds, follow the
[performance method](docs/performance-method.md) and report first opens
separately from repeated opens.

## Comparison with Python reference readers

The [reference reader job](.github/workflows/reference-readers.yml) compares
samples from the viewer's workers with independent readers such as tifffile,
pydicom, astropy, netCDF4 and OpenEXR. It reports exact matches and matches
after rounding to float32 separately.

```bash
venv=$(mktemp -d)
python3.13 -m venv "$venv"
. "$venv/bin/activate"
python -m pip install -r scripts/differential/requirements.txt
npm run compile:quick
npm run test:reference-readers
```

If h5py reports that SZIP is unavailable, use an HDF5 build with libaec
support. For example, on a Mac with Homebrew HDF5 installed, rebuild the
pinned h5py version in the virtual environment before rerunning the test.

```bash
HDF5_DIR="$(brew --prefix hdf5)" python -m pip install --no-binary=h5py \
  --no-cache-dir --no-deps --force-reinstall "$(grep '^h5py==' scripts/differential/requirements.txt)"
```

To inspect a subset, run
`node scripts/differential/compare.mjs test-results/reference-corpus --only dicom/`.
Use `--json FILE` for individual results. Add variants to the format's
`make_<format>.py`. Each entry in
[known differences](scripts/differential/known-differences.json) records its
reason. Remove an entry once the run reports it as solved.

## Xenium fixture for the full suite

`npm run test:committed` runs the tests that ship with the repository.
`npm test` also checks the cell table and outlines from the 623-cell
[10x Genomics XOA 4.0 multimodal ovary example](https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/resources/xenium-example-data)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

Download the [29 MB sample archive](https://cf.10xgenomics.com/samples/xenium/4.0.0/Xenium_V1_MultiCellSeg_Human_Ovary_tiny/Xenium_V1_MultiCellSeg_Human_Ovary_tiny_outs.zip)
and extract it into
`test-samples/scientific/xenium/Xenium_V1_MultiCellSeg_Human_Ovary_tiny_outs/`.
The archive has no enclosing folder. The three files `cells.parquet`,
`cell_boundaries.parquet` and `nucleus_boundaries.parquet` should sit directly
in that directory. The extracted dataset is ignored by Git.

The archive tested here has SHA-256
`9b154a3c08360fe690c83e0e6a6710d0c5656ec93a6e3ff969b3950d291479b0`.
Run `npm run test:xenium-cells` to check the setup.
