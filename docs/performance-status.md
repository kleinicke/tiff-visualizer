# Load-performance status and next steps

Handoff notes from the load-speed work on branch `perf/tiff-load-speed`
(2026-10-08/09, five rounds), so later work can resume without rediscovering
the state. Read
`performance-method.md` first; everything here was measured that way: warm
median in a real VS Code (`scripts/benchmark-vscode.mjs`), pixels verified
identical unless stated.

Machine caveat: M1 Pro, 16 GB, heavy swap, and background load averages of
5–16 from system indexers and other builds during most runs. Treat totals as
±15 %; the per-phase `[Perf]` numbers (decode, upload) are steadier than
end-to-end times. Long single-window runs get throttled (see the practical
notes); compare batched runs only.

## Integer previews, float ranges and CPU rendering, 29 December 2026

A raw little-endian tile with 32-bit samples could enter the floating-point
preview decoder even when its sample format was signed or unsigned integer.
For example, the bit pattern for unsigned 10 produced about 1.4 × 10⁻⁴⁴.
The fast path now requires a floating-point sample format. Compare the
same integer tiles in both byte orders, through a single decoder and the
preview pool. Check the sample under the pointer as well as the canvas.
The Rust regression is `raw_tile_previews_observe_the_32_bit_sample_format`.

Two separate experiments used the M1 Pro and VS Code 1.151 against
`28ae2f83`. The table gives warm medians in milliseconds. Use
`scripts/benchmark-vscode.mjs`, alternate builds in fresh windows and skip
each first iteration. The last column counts pairs with a faster measured
phase, either decode or render.

| TIFF | Phase | Phase time | Time to visible | Faster pairs |
| --- | --- | ---: | ---: | ---: |
| Raw float32, 5,120 × 5,120 | Decode | 19.5 → 14.5 | 286 → 248.5 | 18/24 |
| Raw float32, 8,192 × 8,192 | Decode | 49.5 → 42 | 607 → 547 | 22/24 |
| Raw float32, 16,384 × 8,192, preview | Decode | 117 → 101 | 241 → 219.5 | 18/24 |
| Raw gray16, 16,389 × 8,241 | Render | 488.5 → 394 | 900 → 816 | 14/16 |
| Deflate gray16, 16,411 × 1,051 | Render | 57 → 46.5 | 201.5 → 177.5 | 16/16 |
| Deflate RGB16, 1,051 × 16,411 | Render | 84 → 71 | 378 → 359 | 16/16 |
| Deflate RGBA8, 16,411 × 1,051 | Render | 81 → 65 | 227.5 → 217.5 | 15/16 |

**Float range.** Use `ITER=4` in 16 windows in ABBA BAAB BAAB ABBA order.
Repeat the 5,120-square depth map in both dimensions, trimming to size.
Use one strip at 8,192 square and 16-row strips elsewhere. For 4,096 or
more samples the SIMD scan substitutes a known finite value for invalid
inputs and counts the valid ones independently. Check with
`npm run test:rust-stats`, including all-invalid planes, late finite samples
and both signs of zero. The first 8,192-square open had a slower visible
median (643 → 682.5) even with faster decoding (52 → 48). An unchanged
RGB8 control also moved by 7.5 ms on warm opens. Website and JetBrains
server tests in Chromium showed little change in frame time. Attribute
only the measured scan savings to this change. Other CPUs need testing.

**CPU fallback.** Use `ITER=5` in eight windows in BAAB ABBA order. Use
little-endian strips of 127 rows for raw gray16 with values in [20, 65515],
and 125 rows for level-1 Deflate with a full range and variable RGBA alpha.
These images exceed the test GPU's texture size on one axis. Eligible
integer images of at least 16,777,216 pixels use one reusable band of
about 1 MiB or less for the canvas upload. The largest case previously
needed a temporary 515 MiB RGBA frame. The first visible median there
went from 903.5 to 826 ms in four pairs. A GPU-rendered RGB8 control
split the warm pairs evenly. Check `test/image-renderer-bytes-test.js`
and `test/web/wide-image-capture.spec.ts` for byte comparisons and the
last partial band after range changes. The export path still returns a
complete frame.

## Large local TIFFs in VS Code, 29 December 2026

Switching images used to send the entire next TIFF through the webview,
even if opening it in a new editor would only send a preview. Both paths
can now start from incoming strips or a host preview. A validated single
image that fits at full resolution skips the host preview worker. On
uncompressed unsigned 8- and 16-bit strips the worker can seek directly
to the remaining preview rows once it has seen both possible extremes.
Alpha does not count towards the RGB range. A late extreme, narrower
range or floating-point data can still require scanning the whole raster.

Warm medians in ms on VS Code 1.151 against `b1bb48ea`. The open and
switch columns use the viewer's `visible` time. The last column is the
median of the longest gaps between animation frames during a switch.

| Raw TIFF | Separate editor | Next in collection | Frame gap |
| --- | ---: | ---: | ---: |
| RGB8 photo, 48,384 × 3,024 | 186 → 149 | 669.5 → 89 | 96.5 → 16.9 |
| RGB8, early extremes, 48,771 × 2,757 | 168.5 → 134.5 | 603.5 → 75 | 77.3 → 16.3 |
| RGBA8, late extremes, 65,537 × 1,171 | 172 → 165.5 | 414 → 98.5 | 46.8 → 17.2 |
| Gray16, narrow range, 32,778 × 4,119 | 163 → 152.5 | 363 → 104.5 | 43.1 → 13.3 |
| Float32, 16,384 × 8,192 | 249 → 259 | 881 → 218 | 102.7 → 21.2 |
| Float32, 8,192 × 8,192, full resolution | 595.5 → 492.5 | 513 → 445.5 | 201.8 → 100.7 |

Run `scripts/benchmark-vscode.mjs` with `ITER=5`, once for individual
opens and once with `SCENARIO=collection` for ArrowRight switches. Use
eight fresh windows per experiment in ABBA BAAB order. Skip each first
round, leaving 16 comparisons per file. Use contiguous little-endian
strips, 16 rows for the repeated photo and larger depth map, one strip
for the smaller depth map and 127 rows for the synthetic integers.
For the latter, keep values 20 codes inside the range and put the
extremes in the first or last three rows as indicated. Alternate
transparent and opaque alpha.

The five preview cases won all 80 warm switch comparisons. The smaller
depth map still needs every sample and won 11 of 16. Separate opens
showed smaller gains. A second run from the same directory put the
larger float file at 257.5 → 228 ms and the photo at 202 → 151.5 ms.
The float result varied with load. A separate 216-open check of smaller
integer files found changes of at most 5 ms in either direction.

Repeating the collection run with both builds in the same directory
confirmed all 120 preview wins, including first switches. Full-resolution
switches varied. On the 8,192-square float file the first switch took
473.5 → 501.5 ms in eight pairs and repeat switches took 420 → 383.5 ms.
The first switch was also slower in a smaller four-file collection.
Frame gaps typically shrank, but do not assume faster full-resolution
switching. When testing the first switch, verify the on-screen counter.
An early collection update used to race the creation of that control,
which could leave the arrow keys inactive until another host update.

For 1:1 detail, narrow crops of wide uncompressed rasters can use
concurrent row reads on desktop. Eleven requests from the photo at the
recorded viewport read 2.30 MiB instead of 104.46 MiB, taking 2.57 ms
instead of 7.34 ms in the host reader over 18 warm pairs. Keep contiguous
reads for browser crops where individual File slices cost more. During
rapid switching, check the preview and visible 1:1 pixels against the
old build and the original rows. Include a file edit during transfer
and a retry after an edit. Both must discard the partial image.


## Floating-point TIFF predictors and EXR, 29 December 2026

A single-channel TIFF with floating-point prediction (Predictor 3)
recovers the bytes of each row by taking a running sum. EXR ZIP and RLE
need the same operation with a bias. The SIMD path now shifts lanes using
contiguous shuffle indices and computes four 16-byte sums per group.
Only the carry between vectors is serial. The scalar tail and the
multi-channel predictor are unchanged.

Warm medians in ms against `f68faf00`. The decoder column times one WASM
instance processing prepacked ranges. It excludes file reads, packing,
scheduling and rendering. The other columns include those stages. VS Code 1.151 uses the visible time in the viewer log.
Website and JetBrains use a GPU fence and the next frame in Chromium.
The JetBrains run uses the Java ViewerServer and excludes IDE startup.

| Image | Decoder | VS Code | Website | JetBrains host |
| --- | ---: | ---: | ---: | ---: |
| Deflate strips | 183.51 → 178.26 | 217 → 208.5 | 147 → 165 | 239.5 → 235.5 |
| Deflate tiles | 162.48 → 155.81 | 222.5 → 211 | 143 → 128 | 229 → 228.5 |
| LZW strips | 126.07 → 120.18 | 226.5 → 225.5 | 157.5 → 156.5 | 311.5 → 289 |
| LZW tiles | 136.06 → 130.22 | 225 → 225 | 145 → 134 | 295 → 261.5 |
| Zstd tiles | 104.99 → 100.64 | 223 → 219 | 120.5 → 135.5 | 243 → 244.5 |
| Zstd float64 | — | 223.5 → 222 | 134.5 → 140.5 | 245 → 244.5 |
| EXR ZIP | 266.46 → 259.83 | 252.5 → 250.5 | 145.5 → 147 | 258 → 255 |
| 105 MP TIFF | — | 583.5 → 552.5 | 506.5 → 540.5 | 396.5 → 391 |
| 419 MP TIFF | 1611.94 → 1525.05 | 578 → 559.5 | 394.5 → 383.5 | 453.5 → 444 |
| Raw control | — | 233 → 232.5 | 160.5 → 163 | 223.5 → 226 |

The 419 MP image opens at 1/8 resolution. It reached the screen sooner
in 15 of 20 warm VS Code pairs, 14 of 16 website pairs and 13 of 16
JetBrains pairs. The 105 MP image opens at full resolution. Its results
varied, as did those for the smaller files. The faster decoder alone
does not predict the time to the first image.

First opens were noisy. In eight pairs of fresh VS Code profiles the
tiled LZW decode took 92.5 → 131 ms, slower in every pair. With both
builds run from the same directory and worker tracing enabled, 16 new
pairs gave 99 → 96 ms, faster in ten pairs. The slowest worker finished
sooner in 12. In another 16 pairs, each in a fresh Chromium process with
the file and decoder bytes in memory, WASM compilation took 4.16 → 4.02 ms
and the slowest worker 44.46 → 39.56 ms. The decoded 100 MiB raster was
identical across all 64 LZW strip and tile runs in Chromium. There is no
consistent first-open speedup.

For the decoder comparison, save the old `media/wasm` directory, compile
the new build and run `RANGE_MIB=10 ITER=13 node scripts/benchmark-tiff-ranges.mjs
<old-media-wasm> <files...>` on 5120 × 5120 float images from the codec
matrix. For the 20480 × 20480, 64-row Deflate TIFF use `PREVIEW=8 ITER=7`
with the same range size. The EXR row uses the same batching and run order
with `decode_exr_zip_f32_blocks`. Alternate builds for each range and run,
exclude the first pass, compare every output byte and check the preview
extrema. For the host runs use `BATCH=0 ITER=6` in eight VS Code sessions
(ABBA BAAB) and 17 interleaved opens per build in each browser host.

Forty complete RGBA readbacks matched between builds across ten files
at default settings and with gamma and brightness adjusted. Compare
fresh browser launches in the same order. On this machine the first
gamma render and later renders of one Deflate image differ by one
shade at 28 of 26,214,400 pixels even with two copies of the old build.

## Packed RGBA TIFFs, 29 December 2026

The renderer, histogram and picker can read 8- and 16-bit integer RGB
plus alpha directly from the interleaved pixels. Keeping a second set of
four planes doubled raster storage. Contiguous uncompressed pixels can
now share the input buffer. Scattered strips, padded tiles and swapped
16-bit samples still need assembly or conversion. The decoder checks
layout and byte counts first. Grayscale data bands keep their selectors.

Warm median time to the visible image in ms against `33aa3455`. VS Code
1.151 ran `scripts/benchmark-vscode.mjs` in eight sessions (ABBA BAAB),
five opens per file per session, 16 warm measurements per build. All 520
opens finished without a fallback. The website and Java ViewerServer each
ran 338 opens in Chromium, 12 warm pairs per file, measured through a GPU
fence. The server test excludes IDE startup. Background load varied, so
read the small differences against the unchanged three-channel control.

| TIFF | VS Code | Website | JetBrains host |
| --- | ---: | ---: | ---: |
| 4096² RGBA8 raw | 265.5 → 217.5 | 205.5 → 128.5 | 284.5 → 206.5 |
| 3584² RGBA16 raw | 345 → 235 | 253 → 160 | 301.5 → 224.5 |
| Raw big-endian tiles | 392.5 → 291.5 | 246 → 182.5 | 356.5 → 259 |
| PackBits strips | 368 → 286.5 | 246.5 → 184.5 | 337.5 → 256.5 |
| PackBits big-endian tiles | 388.5 → 287.5 | 271.5 → 197 | 353 → 258 |
| Deflate strips | 218 → 195.5 | 154.5 → 104 | 256.5 → 228 |
| Deflate tiles | 198 → 197 | 137.5 → 102.5 | 255 → 225 |
| LZW strips | 218 → 199 | 139 → 113 | 269 → 228 |
| Rotated big-endian LZW | 324.5 → 226 | 223 → 148 | 346 → 262 |
| 3584² RGB16 raw control | 208 → 199.5 | 128.5 → 134 | 211.5 → 210.5 |

The 16-bit files share a 3584 × 3584 colour ramp spanning 10922–50242
and alpha values of 0, 32767 and 65535. Use 16-row strips, `tiffcp`
with `-c zip:2`, `-c lzw:2` or `-c packbits`, 256² raw tiles, 128²
Deflate tiles and 256 × 128 PackBits tiles. The rotated variant has
orientation 6. The raw RGBA16 image arrived sooner in all 40 warm pairs
across the three hosts. Both PackBits layouts improved in 15 of 16
VS Code pairs. Tiled Deflate in VS Code was flat.

In a separate trial, overlapping reads with PackBits decompression saved
22 ms on the 98 MiB RGBA16 strips and 23 ms on the tiles in VS Code.
Streaming 100 MiB RGBA8 added 20 ms on strips and 7 ms on tiles there.
Only 16-bit RGBA joins RGB16 and float32 under the existing PackBits
thresholds.

A separate 64-open VS Code run measured webview backing storage after
garbage collection via CDP `Runtime.getHeapUsage` (four measurements per
build and file). The 98 MiB RGBA16 raster went from 198 to 100 MiB on
raw, swapped raw tiles, LZW and both PackBits layouts. Raw RGBA8 went
from 130 to 66 MiB and a 4032 × 3024 RGBA8 photo from 95 to 48.5 MiB.
The RGB16 control stayed at 75.5 MiB. This measures retained buffers in
one webview. GPU and process memory are outside the measurement.

Alpha used to set the initial Auto range on some compressed files.
Switching to RGB24 and back changed the contrast. The decoder and viewer
now measure the three colour channels, preserving the original fourth
sample. A 3-page LZMA fixture has RGB 100–163 and alpha 60000 on page
one. Its first render now matches the uncompressed equivalent and the
render after switching modes. `test/web/tiff-page-ranges.spec.ts`
checks both ends of each ramp and the alpha values in both page directions.

Decoded samples and metadata matched across 58 generated layouts
(1,712,454,329 sample bytes). Of 510 full-resolution frame comparisons
on 51 files, 28 changed as expected and matched uncompressed references.
Another 160 captures checked larger images for repeatability, including
100 comparisons between equivalent encodings. Each file was opened twice
and captured at load, Auto, RGB24, Auto again and gamma adjustment.

## PNG sample decoding, 29 December 2026

A native PNG preview can appear while the worker is still decoding the
samples used for measurements and display adjustments. Measure both.
The WASM band reader now reconstructs rows with SIMD after the PNG crate
inflates them. This applies to non-interlaced, non-animated images with
3, 4, 6 or 8 stored bytes per pixel, at least 1 MiB decoded, and rows of
512 bytes to 1 MiB. Indexed images and transparency keys use the existing
reader. If the fast path stops, the regular reader handles partial rows
and checksum recovery. It skips any complete bands already delivered.

Warm medians in ms, using the same viewer bundles with the original
decoder from `fa525ebf` and the rebuilt decoder. Website and JetBrains
figures measure a completed frame in Chromium. The JetBrains measurement
includes the Java server and excludes IDE startup.

| PNG | VS Code preview | VS Code samples ready | Website | JetBrains host |
| --- | ---: | ---: | ---: | ---: |
| 5120 × 5120 RGB16 depth | 85.5 → 86 | 492.5 → 454 | 322 → 314.5 | 433 → 401.5 |
| 2048 × 2048 RGB16 | 107 → 101.5 | 224 → 209 | 112 → 107.5 | 226.5 → 220 |
| 2048 × 2048 gray16 control | 76.5 → 67.5 | 139 → 130 | 63 → 62 | 177 → 180 |

The `scripts/benchmark-vscode.mjs` run used VS Code 1.151, eight sessions
in ABBA BAAB order, five files, six opens each. Session load started at
4.49–5.00 on ten cores. All 240 opens reported a frame. After discarding
the first open of each file in each session, depth samples were ready
earlier in 17 of 20 pairs. The native preview barely changed. On both
browser hosts, the decoder was faster in all 16 warm pairs for each RGB16
file. The depth frame arrived earlier in 15 of 16 pairs on the Java host,
and in only 8 of 16 on the website. Rendering varied enough to obscure
the website gain.

In isolation the WASM decoder took 181.72 → 159.01 ms on that depth file
and 85.81 → 36.76 ms on its 8-bit version (22 warm runs per build).
An 8-bit PNG displayed by the browser can bypass this work entirely.
A 25 MP photograph spent most of its time inflating, with little change
overall (204.69 → 200.48 ms).

`npm run test:png-bands` checks all five filters, odd widths, recovered
rows and the original sample values. A larger differential run matched
6,351 cases including 6,276 damaged inputs, comparing dimensions, full
destination bytes, rows returned and errors. The two builds matched all
72 full-resolution RGBA comparisons on 18 images, with default settings
and after a gamma change, twice each. The core WASM file grew by 7,458 bytes.

## Opening one page of a large local TIFF, 29 December 2026

A rebuilt page keeps the directory and its values ahead of the image
blocks. The decoder can plan strips and read tags from that prefix.
JPEG and JPEG 2000 still need the encoded blocks for inspection. When
blocks are contiguous and in directory order, workers read their own
ranges directly, avoiding a second copy of the encoded page. An eligible
uncompressed raster can serve as the sample array itself. For local
VS Code files the host can send just that raster in 1 MiB pieces, up to
four in flight. A failed transfer must never trigger a whole-stack retry.
Scattered pages, crops and sparse files retain their existing assembly path.

Median warm time to a visible first frame in milliseconds, before → after,
compared with `1c6b4349`. VS Code 1.151 ran 16 warm opens per build per
file. Chromium and the JetBrains Java host with Chromium ran 12 each,
alternating builds. JetBrains figures exclude IDE startup.

| Two-page TIFF unless noted | VS Code | Browser | JetBrains host |
| --- | ---: | ---: | ---: |
| Float32, uncompressed | 508 → 381.5 | 248.5 → 227 | 431.5 → 292.5 |
| Float32, ImageJ uncompressed | 570.5 → 390 | 299 → 203 | 375.5 → 292.5 |
| Float32, PackBits | 661.5 → 524.5 | 328.5 → 212 | 534 → 377.5 |
| Float32, LZW | 416 → 359 | 222.5 → 169 | 337 → 299.5 |
| Float32, Deflate strips | 385 → 368.5 | 211 → 173.5 | 368 → 307.5 |
| Float32, Deflate tiles | — | 215.5 → 170 | 340 → 306.5 |
| RGB8, uncompressed | 269.5 → 235.5 | 108 → 103 | 272.5 → 226 |
| RGB8, LZW | 301 → 263 | 130 → 121 | 268 → 254.5 |
| Single-page uncompressed control | 349.5 → 333.5 | 186.5 → 218 | 265 → 267.5 |

The M1 Pro was busy. The one-minute load average at VS Code start
varied from 6 to 51 on ten cores. Treat small changes as inconclusive.
On the last four sessions alone, uncompressed float took 461 → 368.5 ms,
ImageJ 548.5 → 393 ms and PackBits 661.5 → 505 ms. The single-page
control took 335 → 353 ms. First opens varied too much for a claim.

To reproduce, write the codec matrix's `depth_f32_none_rows16.tif`
and its vertical flip as two 5120 × 5120 planes with 16 rows per
strip. Use tifffile's ImageJ mode with axes ZYX for the contiguous
stack. Use `tiffcp -L` with `-c packbits -r 32`, `-c lzw:3 -r 16`
or `-c zip:3 -t -w 256 -l 256`. Use the matrix's
`depth_multipage_f32_deflate.tif` for stripped Deflate. Repeat the
two-page setup with `photo_rgb8_none_rows16.tif` and `-c lzw:1 -r 32`.
Run `ITER=5 BATCH=3 node scripts/benchmark-vscode.mjs` with `BENCH_DIR`
pointing at the eight timed files, in ABBA BAAB session order. Discard
each file's first open in each session.

All 470 comparable page and crop decodes matched the full-page path
on sample bytes and metadata, including 62 direct reads. The browser
matched both before and after a gamma change on ten files, twice each.
In VS Code, `SCENARIO=pages PAGE_STEPS=1 TIFF_PERF_CAPTURE=1` and
`SCENARIO=collection TIFF_PERF_CAPTURE=1` matched all 24 captures on
12 smaller two-page files, including BigTIFF and big-endian float.

## Projecting a stack and changing slices, 28 December 2026

A maximum or minimum now keeps the precision of the winning sample even
if the visible plane fits in float32. Sums and means accumulate in double
precision. Missing samples affect only their own pixels. Dense images
save a four-byte count per sample, or 16 MiB for one 2048 × 2048 plane.
The WASM functions work on spans of at most 65,536 samples. Small planes
and older cached modules can still use the TypeScript path.

Compared with `8d496bd0` on an M1 Pro. Start with the top-left 2048 × 2048
of the codec matrix's `depth_f32_none_rows16.tif`. For planes 0 through 5,
roll the rows by 119 times the plane index and add 0.25 times that index.
Keep the NaNs and use three test pixels to check the results. Use 16 rows
per strip and `tiffcp -L -c lzw:3 -r 16` for the compressed copy. For the
uint16 version, replace NaNs with zero, multiply by 64 and clamp. For
float64, crop to 1024 × 1024 and add 0.1 in double precision.

On an open stack, choose Maximum, Mean, Minimum and Sum in that order.
Time from the request until the overlay shows the result and two animation
frames have elapsed. Drop the first cycle in each session. The table shows
medians over all four operations in eight sessions per host, alternating
builds in both orders. Each build has 48 warm actions per stack in VS Code
1.151 and 64 in Chromium. Load exceeded five on ten cores, so small
differences are inconclusive. These times exclude opening the file.

| Six-plane stack | VS Code (ms) | Browser (ms) |
| --- | ---: | ---: |
| TIFF, float32, uncompressed | 349.5 → 297.5 | 201.5 → 166.9 |
| TIFF, float32, LZW predictor 3 | 241.5 → 197.9 | 167.3 → 128.3 |
| TIFF, uint16, uncompressed | 254.8 → 201.2 | 152.6 → 120.9 |
| NPY, float32 | 410.5 → 362.1 | 234.6 → 193.6 |
| NPY, float64 | 225.8 → 214.9 | 124.1 → 117.5 |
| NRRD, float32 | 409.3 → 351.6 | 234.1 → 200.7 |

Check the four operations separately. An intermediate build improved
the combined median but slowed LZW Sum in the browser. Moving the final
precision and finite-count checks into WASM brought Sum down from
168.4 to 150.7 ms against the original build.

On a same-size slice the viewer can reuse the WebGL canvas. This keeps
the viewport and avoids switching renderers on a round trip. All TIFF
renders matched exactly. Across the 24 projections, 147 of 352,321,536
RGBA components changed by one level in both hosts, all on NPY and NRRD
images that previously switched to CPU rendering. Alpha and the source
samples checked at each step matched. The CPU-only renders matched exactly.

## Reading TIFF LZW codes in groups, 28 December 2026

A single 64-bit load covers four 9–12 bit codes at any bit offset. If
they are four literals and the dictionary has room before the next width
change, emit the bytes and their dictionary positions together. Otherwise,
consume the codes individually from that word. A Clear discards the
lookahead, and short tails must have enough bits for the next code before
padding. Keeping the dictionary indexed by output position mattered. A
variant that treated literals and strings alike improved some photos but
regressed random inputs by up to 45%.

Compared with `0c548e1e` on an M1 Pro. `ITER=14 node
scripts/benchmark-tiff-ranges.mjs <old-media-wasm> <files...>` alternates
builds within one process, verifies equal raw output, and discards the
first pair. The warm median for a single decoder fell 7–20% across 11
LZW files in the TIFF codec matrix. The VS Code column measures time to
visible pixels with normal worker selection, 20 warm opens per build
across eight sessions in 1.151.

| TIFF | Range decode (ms) | VS Code visible (ms) |
| --- | ---: | ---: |
| Depth float32, predictor 1, 64 rows | 190.4 → 172.0 | 293.5 → 271.5 |
| Depth float32, predictor 3, 16 rows | 145.5 → 129.5 | 280.5 → 262.5 |
| Depth float32, predictor 3, 256 px tiles | 163.3 → 145.6 | 271.5 → 266 |
| FFmpeg RGB24 | 128.4 → 102.6 | 302.5 → 290 |
| RGB8, predictor 2, 32 rows | 34.7 → 32.3 | 165 → 160.5 |

The single-worker FFmpeg file also improved in the other hosts. FFmpeg
RGB24 went from 248 to 229 ms on the website and 418 to 392 ms with the
JetBrains Java host in Chromium, 16 warm opens per build.
For smaller photos that use eight workers, a repeat with 80 warm opens
per build found little visible change. Grayscale stayed at 84 ms on the
website and went from 201 to 200 ms on the Java host. RGB with predictor
2 went from 95.5 to 98 ms on the website and 213 to 210 ms on the Java host.
The uncompressed control was 175 → 179 ms in VS Code. Cold startup
varied too much to draw a conclusion.

Cross-checks included exact output against libtiff or the input arrays
for 26 TIFFs (692,914,176 bytes), width changes and Clears at every bit
offset against weezl, malformed streams, and a synthetic six-plane CZI
built from 12 LZW blocks. Both whole and ranged CZI reads preserved all
3,145,728 sample values. The TIFF WASM binary grew by 328 bytes.

## Streaming PackBits and releasing the source, 28 December 2026

A full file in memory still uses one PackBits decoder. While a large file
arrives, the pool can finish decoding earlier by starting on the first
strips or tile rows. Two ranges per worker were enough to overlap the read.
Splitting a 32 MiB float image cost time and a 64 MiB one broke even. Three
huge strips also gave little overlap. The new route requires at least
16 bands, 80 MiB of decoded data and 32 MiB of input. It applies to
single-channel float32 and RGB16 with top-left orientation, interleaved
samples and predictor 1.
The bounded preview and detail paths have their own policy.

Warm median milliseconds against `440d3e51` on an M1 Pro follow. Compare
within a column. VS Code 1.151 measures the extension's visible time.
The website starts at file selection and the JetBrains Java smoke server
test starts at page navigation in Chromium, excluding IDE startup. Both
browser tests end at the first animation frame after the GPU fence.

| PackBits input | VS Code visible | Website frame | JetBrains host frame |
| --- | ---: | ---: | ---: |
| `depth_f32_packbits_rows32.tif` | 299.5 → 280 | 218.5 → 173.5 | 293 → 244.5 |
| Same pixels, 16-row strips, directory at end | 298 → 287 | 217 → 186.5 | 293.5 → 261.5 |
| Same pixels, 256 × 256 tiles | 298.5 → 284.5 | 222 → 171.5 | 309 → 255 |
| Same size with non-finite values replaced by zero | 234 → 236 | 172 → 124 | 264 → 228.5 |
| 4096 × 4096 random RGB16 | 274 → 265 | 196.5 → 168.5 | 280 → 243.5 |
| 4096 × 4096 float32 control, unchanged route | 228 → 227 | 164.5 → 162.5 | 259 → 257.5 |

- Use `scripts/benchmark-vscode.mjs` with `BENCH_DIR` pointing to the
  six inputs, `ITER=7 BATCH=6`. Eight windows in ABBA BAAB order gave
  24 warm opens per file per build, 336 opens in total and zero timer
  fallbacks. Load was 4.3–6.5 at window start. Small differences are
  uncertain. A separate interleaved trial favoured streaming on 19 of 20
  matched opens of the 32-row depth image. In a streamed trace the decode
  interval includes waiting for more bytes, so it can grow as total time falls.
- Use `scripts/benchmark-web.mjs` with `WEB_REFERENCE` and `ITER=13`.
  Each browser test alternated the builds, with 12 warm pairs per file.
  Every enabled input reached the frame earlier in all 12 pairs on both hosts.
- Generate variants from the 5120 × 5120 single-channel float32 depth
  image in `tiff-codec-tag-matrix` with libtiff `tiffcp -L -c packbits`
  and either `-s -r 16` or `-t -w 256 -l 256`. Keep one copy with
  the directory at the end and move the directory ahead of the blocks for
  the tiled comparison. Use `npm run test:strip-parallel -- /path/to/*.tif`
  to compare to the whole decoder. The independent check decoded back
  with `tiffcp -c none` and compared SHA-256 of every sample byte.
  Seven browser inputs matched the reference build on full RGBA readback,
  both with default settings and with gamma and brightness changed.

A streamed image can skip transferring its source to the bootstrap worker.
The page then held the entire file through both the stream and the early
message filter's closure. Clearing just the stream saved zero bytes.
Release the filter when the viewer takes over, and drop the stream's
reference once a claimed read settles. This preserves borrowed samples and
allows multipage sources to stay with their processor.

In isolated VS Code 1.151 webviews, let the file settle, collect garbage
twice and read `Runtime.getHeapUsage().backingStorageSize` on the second
collection. Two opens of each 100 MiB float image per build gave 131.26 →
101.98 MiB for Deflate and 139.66 → 101.98 MiB for LZW, freeing the
29.28 and 37.68 MiB encoded inputs. Uncompressed and PackBits stayed
within 0.02 MiB of the baseline. An intermediate build that streamed
PackBits without this fix kept an extra 100.78 MiB. This measures buffers
retained while the file is open. Process memory and peak allocation also
depend on the workers, graphics driver and garbage collection.

A separate uncompressed trial avoided the bootstrap worker for native
float32 views. The decode label fell from 16 to 8 ms but display statistics
then took 11 ms. Scanning arriving bands also failed to improve both
one-strip and many-strip images consistently over 448 opens. The worker
remains in use.

## LZMA TIFF strips and tiles, 28 December 2026

The extended codec build now reads XZ streams directly from each compressed
block with `lzma-rust2`. The core TIFF module is byte-identical to
`9b2747da`. Reusing the previous decoder's dictionary helped the libtiff RGB
file by 6% and left the largest file within measurement noise.

These are warm medians in milliseconds before → after, with the same files
from `tiff-codec-tag-matrix` on both builds.

| Input | One WASM decoder | VS Code visible | Website frame | JetBrains host frame |
| --- | ---: | ---: | ---: | ---: |
| `depth_f32_lzma_pred3_rows32.tif` | 2322 → 1711 | 699 → 625 | 569 → 468 | 617 → 523 |
| `photo_imagemagick_gray_lzma.tif` | 293 → 221 | 244 → 238 | 183 → 162 | 278 → 263 |
| `photo_libtiff_lzma_pred2_rows32.tif` | 568 → 474 | 368 → 299 | 243 → 210 | 345 → 312 |
| `photo_rgb8_lzma_pred2_rows32.tif` | 516 → 412 | 297 → 278 | 218 → 183 | 308 → 295 |

- Save `codec-wasm.js` and `codec-wasm.wasm` from the reference build. Run
  `CODEC=1 ITER=10 node scripts/benchmark-tiff-ranges.mjs /path/to/reference /path/to/tiff-codec-tag-matrix/*lzma*.tif`.
  This alternates the modules on prepacked data and checks every output byte.
  The first call on the depth file took 2418 → 1756 ms. With `UNITS=6 ITER=16`,
  its first six strips took 18.8 → 14.9 ms warm.
- Run `scripts/benchmark-vscode.mjs` with `BENCH_DIR` pointing to the matrix,
  `ONLY=lzma ITER=9 BATCH=4`. VS Code 1.151 ran four fresh windows in
  reference, candidate, candidate, reference order. All 144 opens reported
  visible times without timer fallbacks. Each build has 16 warm opens per
  file. System load varied, so small end-to-end differences are uncertain.
- Use `scripts/benchmark-web.mjs` with `WEB_REFERENCE` and `ITER=11`.
  The browser numbers include the first animation frame after the GPU
  fence, with ten warm measurements per build. The website starts at file
  selection. The JetBrains measurement starts at page navigation in a fresh
  Chromium page backed by the Java smoke server, excluding IDE startup.
  Compare builds within each column because their starting points differ.

The 64 MiB dictionary limit still applies. An oversized decoded strip must
also have an XZ index that declares the extra data. A corrupt LZMA2 length
can otherwise look like a padded final strip. In addition to the Rust
checks, `scripts/compare-wasm-builds.mjs --with-codecs` matched all 211
TIFFs in the fixture and codec sets.

## Refinement at fractional viewport edges, 27 December 2026

At 2× zoom, scrolling 1,025 CSS pixels into a scan with a 1,024-pixel
viewport exposes source coordinates 512.5 through 1,024.5. The last half
pixel needs the next detail tile. Round both outer edges away from the
visible area and use the actual layout scale of each axis. The regression
in `test/web/huge-fax.spec.ts` checks the painted right edge as well as
the resolution label. The tooltip and label now use one tile count.

In a 3,840 × 2,160 viewport, the A0 fax could still stay at its 1/4
overview at 25.1–27.5% zoom. Half-resolution detail plus block alignment
exceeded the 32 MP limit. Where the source blocks align, the fax decoder
can average 3 × 3 source pixels instead and keep the original limit.
A 1/8 preview has a corresponding 1/6 fallback. The ordinary levels
retain priority. The browser test checks the averages and the return to
1/4 detail when it fits. The picker continues to use original samples.

The cache budget check uses the area of the intersecting block grid,
including the clipped last row and column. The progress label reads the
size of the set of overview blocks already painted. Neither operation
needs to allocate an array of tile addresses. For an 8,192 × 8,192 image
with 16 × 16 blocks, the budget check used to take about 25 ms and
counting 1,024 loaded blocks across the whole overview took about 23 ms.
Both took less than 0.01 ms in isolation in Node. These are CPU timings
for a deliberately dense grid. Decoding and painting visible tiles still
take time.

## Packed integer TIFFs, 27 December 2026

Compared with `61276797`. Grouping eight samples lets the compiler use
constant shifts on 9–15 bit integers. For horizontal differencing, unpack
the whole row first, then accumulate one component at a time, including
the partial group at the end. For 24-bit values without differencing only
the most significant byte of the widened word needs filling.

Synthetic strips, 3,403 × 4,400, 128 rows per strip, including row padding.
The mostly repeating input makes the Deflate files small. Generate byte
`x` in row `y` as `(((x >> 5) * 36 + (y >> 4)) ^ y) & 255`. Compress each
strip separately at level 1. The signed 12-bit case uses big-endian tags.
The LZW control is the small `shapes_lzw_12bps.tif` fixture.

All times are in ms. Node alternated two preloaded modules, timing
`decode_tiff_fast` with the whole file in memory. The first call per file
and the median of nine warm calls exclude extracting the samples into JS.
The web column measures local file selection through a WebGL fence and
the next animation frame in Chromium, median of seven warm page reloads
with `scripts/benchmark-web.mjs`.
The VS Code column uses four separate windows in ABBA order and the
median of eight warm opens per build per file. The first open of each
file in each window is excluded. It uses total time through rendering,
since some visible events used a timer instead of an animation frame.

| Input | First WASM call | Warm WASM | Web frame | VS Code total |
| --- | ---: | ---: | ---: | ---: |
| 10-bit raw | 136.6 → 17.4 | 122.4 → 6.8 | 217 → 121 | 350.5 → 215.5 |
| 12-bit raw | 98.4 → 7.2 | 98.2 → 7.4 | 189 → 111 | 328 → 208 |
| 12-bit Deflate | 110.4 → 20.2 | 110.7 → 20.0 | 202 → 95 | 276.5 → 149 |
| Signed 12-bit raw | 116.4 → 7.7 | 116.6 → 7.6 | 225 → 161 | 412.5 → 265 |
| 14-bit raw | 129.1 → 8.6 | 129.0 → 8.2 | 227 → 119 | 335 → 187.5 |
| 24-bit raw | 128.8 → 9.5 | 128.2 → 9.6 | 305 → 186 | 435 → 349.5 |
| Small 12-bit LZW | 1.2 → 0.8 | 0.27 → 0.10 | 69 → 70 | 119.5 → 124 |

The 10-bit file opened first among the large files. Its first browser
frame took 262 → 265 ms despite the much faster decode. A 2,049 × 1,024
12-bit Deflate file with Predictor 2 took 26.5 → 13.0 ms warm in WASM.
Original sample bytes and metadata matched across 7,680 generated cases
and all eleven large fixtures, including RGB and signed values.

## JetBrains startup, 27 December 2026

A fresh editor has its own origin. JCEF fetched 27 static imports of
`imagePreview.bundle.js` from the plugin's HTTP server on each open. The
JetBrains build now uses one ES module. Keep splitting for the website,
where optional code can stay off the network. The change costs about
0–2 MiB of JS heap at first display in the samples below.

Tested against `d9368ce6` with the packaged viewer resources in a JAR,
the plugin's Java server and a standalone window using PyCharm's JBR 25
and JCEF 144. This exercises desktop JCEF without the IDE editor chrome.
Time from creating the Java server through the viewer's visible event
includes browser startup and navigation. The viewer's own clock starts
roughly 155 ms into navigation. Compare first opens separately from
warm opens.

In a four-way rotation of 144 fresh editors, the single bundle won 21 of
30 warm pairs, with a median paired difference of 11 ms. Keeping a separate
Java cache of common scripts and WebAssembly saved only 4 ms with the single
bundle, measured against the original. The cache and a separate module
preload experiment were dropped.

After giving the strip worker an explicit URL, a second run compared the
two builds in ABBA order over 96 opens. The single bundle won 29 of 42
warm pairs with a median paired saving of 7 ms. Median times in ms for
the 5,120² files were 422 → 394 for tiled Deflate TIFF, 383 → 376 for
raw float TIFF, 425 → 429 for ZIP EXR, 383 → 382 for NPY and 588 → 583
for 16-bit PNG. The small TIFF control took 329 ms with either build.

## Browser file streams, 27 December 2026

A collection before the first byte stalled all four BYOB readers of a
100 MiB local file in Chrome 159 and Chromium 160. The pending promises
alone did not keep the readers alive. A control using default readers
completed. Keep BYOB readers reachable through the read, releasing them
in `finally`. All 120 reads across both browsers completed with collections
during the transfer. `test/web/file-stream-lifetime.spec.ts` holds the
bytes back until a collection and checks release after the read.

## Large uncompressed colour TIFFs, 27 December 2026

A single 32,801 × 245 strip exceeds the 8 MP block limit even though a
band of rows is easy to sample. With `df1380fa`, the four RGB and RGBA
8/16-bit fixtures had no overview. A validated, contiguous, single-page
raster now has bounded working bands, while the metadata still reports the
physical strip. The browser test checks all four original channels as the
detail level crosses 1/4, 1/2, 1:1 and back.

To isolate the crop cost, use the same updated WebAssembly in both Node
worker runs so both can open the image. Over 25 warm alternations, a
6,300 × 32 crop of little-endian 16-bit RGB took 2.26 ms through the
worker and 0.32 ms copying only the requested bytes. The equivalent 8-bit
RGB crop went from 1.17 to 0.12 ms. Big-endian 16-bit samples keep their
worker conversion. Warm overview times differed by less than 0.3 ms.
The direct sampler avoids a worker pool startup and also accepts RGBA
when the viewer reads the image in ranges. These are isolated timings.
First paint still depends on the host and the requested display scale.

## Planning EXR blocks from the original buffer, 27 December 2026

The planner in `3d4a9f7e` copied the complete file into WebAssembly to locate
its compressed blocks. The new planner reads the header and offset tables,
then at most 44 bytes per chunk. For a small image (up to 256 KiB) reading
the file once avoids many calls for tiny tiles. An incomplete table still
uses the stored chunk order.

In Node 24, alternate the old and new builds of `exr_zip_f32_plan_channels`
on the same bytes with group 0 and an empty label. With the 46 MB
`nl_01_depth.exr` first in a fresh instance, the module's linear memory
after planning fell from 45.5 to 1.75 MiB. The first call took 16.07 → 5.31 ms.
Median times over the next 20 calls were 1.36 → 0.22 ms and, on
`z_00_depth_002.exr`, 1.29 → 0.12 ms. These measurements cover planning
alone. File transfer, block decoding and drawing still dominate the open.

The two builds returned the same plans, declined the same inputs and
reported the same errors on 55,323 original and mutated EXRs. Run
`node test/exr-zip-pool-test.js` and `node test/exr-channels-test.js` to
compare decoded pixels and channel selections with the reference results.

## Raw TIFF, Deflate and EXR ZIP, 27 December 2026

Compare with `64fb8665`. For Deflate use the range benchmark below with
`ITER=11`. Each result includes every strip or tile of the image, in one
decoder. All 19 Deflate files in the local TIFF matrix matched byte for
byte. The warm medians fell by 14–24%.

| Image | First call per file, ms | Median of ten subsequent calls, ms |
| --- | ---: | ---: |
| 5120 × 5120 float32 depth, 64 rows per strip | 297.0 → 240.2 | 285.9 → 232.1 |
| Same depth, floating-point predictor, 12 rows | 220.0 → 185.9 | 218.4 → 185.7 |
| Same predictor, 256-pixel tiles | 204.6 → 167.4 | 201.7 → 166.0 |
| 4032 × 3024 RGB8 photo, horizontal predictor, 32 rows | 65.4 → 50.7 | 65.4 → 51.1 |
| Same photo, RGB16 with horizontal predictor | 105.7 → 85.9 | 105.2 → 84.4 |

The new path inflates an exact-sized zlib stream directly into the output
or a reusable predictor buffer. Only accept success after the end marker
and checksum. Retain the previous decoder for other inputs, including
gzip and last strips padded to their nominal height. In EXR ZIP, the
predictor accumulates across the two byte planes. A 16-byte sum followed
by toggling the high bit of the odd lanes removes the EXR bias. Write the
interleaved result directly into the rows of the whole job.

EXR ZIP reached the screen sooner in VS Code. In eight warm opens after
one cold open, `nl_01_depth.exr` took 102.5 → 89.5 ms to decode on eight
workers and 266.5 → 250 ms to appear. For `z_00_depth_002.exr` the times
were 84.5 → 70 ms and 247.5 → 228.5 ms. TIFF workers can overlap decode
with the transfer. The 256-pixel tiled depth image appeared in 232 → 215 ms,
but the 64-row file took 246.5 → 260.5 ms despite a shorter decode.
Repeating with the build order reversed showed the variability. The
64-row file appeared in 253.5 → 258 ms, the tiled one in 226 → 224 ms,
and the two EXRs in 267.5 → 283.5 ms and 253 → 241.5 ms. The raw depth
image with 19-byte gaps between strips went from 74.5 to 32 ms of decode
in that repeat, with nearly unchanged time to view (302 → 303 ms).

For a raw, single-channel float32 TIFF the browser can display the
original bytes directly if aligned. Getting the display range separately
on the page still took about 50 ms for 26 MP. Reusing the worker's bounded
WASM scan cut this to about 10 ms. With `WEB_REFERENCE` set to the older
built checkout, run `scripts/benchmark-web.mjs` with `ITER=13` on local
Files. Warm median time to the GPU fence for the 100 MiB depth image
fell from 200.5 to 155.5 ms in a single strip, and 199 to 169 ms in 320
contiguous strips. Keep the sentinel-aware scan for finite GDAL nodata.

A raw file with gaps or reordered strips needs a copy. Gather consecutive
runs into one result when the entire file is available. Preserve the file
for metadata and navigation. During streaming, let the strip pool work
as the bytes arrive unless the bootstrap already has a decode worker
waiting. A byte-addressed preview still requires contiguous storage.

## Fax, packed samples and LZW, 27 December 2026

Keep first paint, complete viewport refinement, and decode timing separate.
For CCITT, compare the WebAssembly modules immediately before and after
`f6bfd8b9`. Alternate builds, check every sample outside the timed section,
and reuse the compressed bytes. These are warm medians in Node over 24
repetitions per build, or 12 for the large preview.

| Image or operation | Earlier, ms | Updated, ms |
| --- | ---: | ---: |
| 3400 × 4400 scan, Group 4 | 7.30 | 5.01 |
| Same scan encoded as Group 3 1D | 7.20 | 6.32 |
| Same scan encoded as Group 3 2D with fill | 7.46 | 5.59 |
| Same scan tiled as Group 4 | 9.71 | 7.94 |
| A0 drawing, 4967 × 7022 preview | 48.83 | 24.37 |
| A0 drawing, 1920 × 1080 region | 0.73 | 0.32 |
| Generated 3403 × 4400, 1-bit raw | 52.13 | 1.76 |
| Generated 3403 × 4400, 2-bit raw | 53.05 | 1.44 |
| Generated 3403 × 4400, 4-bit raw | 58.48 | 2.69 |
| Generated 3403 × 4400, 4-bit Deflate | 61.27 | 4.47 |

The drawing could stay at preview resolution when opened directly at 26%
zoom in a 1920 × 1080 viewport. A full-resolution request exceeded the tile
budget. The intermediate detail levels in `b61946ec` keep that view within
budget. Test a fresh open and a 26% → 55% → 27% sequence with
`test/web/huge-fax.spec.ts`. Check the visible detail, its coverage and the
original sample under the cursor. An averaged display tile can never answer a
full-resolution sample request.

For LZW, run `scripts/benchmark-tiff-ranges.mjs` as described below, comparing
`19deebe6` with its parent. With 11 warm repetitions, all strips of a
4032 × 3024 RGB8 photograph took 121.9 → 113.5 ms without a predictor and
36.5 → 35.0 ms with horizontal differencing. The 5120 × 5120 float32 depth
image with Predictor 3 took 163.7 → 150.4 ms. End-to-end changes varied with
transfer and rendering. For parallel loads, use the number of workers and
their cumulative busy time in the trace. One worker can process many jobs.

## TIFF horizontal differencing, 27 December 2026

The WebAssembly decoder now reverses Predictor 2 for 8-bit data in 16-byte
vectors while writing the output. Each channel accumulates independently.
Rows shorter than 64 bytes, more than four components, and larger sample
widths keep the scalar loop. A trial with 16-bit SIMD barely changed the
grayscale result and slowed some multichannel cases, so it was dropped.

Run `npm run compile` and then
`node scripts/benchmark-tiff-ranges.mjs /path/to/reference file.tif ...`.
Use the core JS and WASM from `121c8227` as the reference. The script packs the
compressed strips or tiles once and alternates the two builds in Node. Times
include the raw WASM call and data transfer across its JS boundary. Each
result must match the reference bytes. These measurements cover a single
decoder, with no rendering or worker scheduling.

| Input | First call per file, ms | Median of nine subsequent calls, ms |
| --- | ---: | ---: |
| 5120 × 5120 RGB Deflate | 78.2 → 62.2 | 51.7 → 43.5 |
| 4032 × 3024 RGB Deflate, strips | 76.0 → 70.1 | 70.8 → 67.2 |
| Same photo, Deflate, 128-pixel tiles | 78.0 → 79.7 | 78.5 → 74.2 |
| Same photo, LZW, strips | 40.4 → 36.7 | 40.4 → 36.1 |
| Same photo, LZW, 256-pixel tiles | 44.4 → 40.0 | 44.7 → 40.1 |
| Same photo, Zstandard, strips | 65.4 → 59.8 | 56.8 → 52.9 |
| 4032 × 3024 grayscale LZW | 22.5 → 23.4 | 21.5 → 19.3 |
| 5120 × 5120 grayscale Deflate, 16-bit control | 91.4 → 89.6 | 92.1 → 90.5 |

The same 5120-pixel RGB Deflate file took 5.98 → 4.34 ms for the first 40
strips (`UNITS=40 ITER=18`, median of 17 warm runs). All 155 whole-image
comparisons against the saved build matched for samples and metadata.

The one-minute load average was about 6.5. The Chromium comparison of local
Files with `scripts/benchmark-web.mjs` showed no clear change in time to the
next frame after GPU completion. Warm medians over seven reloads were
125 → 125 ms for the 5120-pixel RGB Deflate image and 94 → 94 ms for the
Zstandard photo. The VS Code session reported timer fallbacks on every open.
Treat these as diagnostic results only.

## Uploading the texture while the strips decode (2026-12-17, rejected)

Where a 10240² f32 deflate TIFF's first paint goes in VS Code 1.151
(`DETAILED_PERF_TRACING`, warm, quiet moments): streamed strip-pool decode
~155 ms (the range copies, `strip-assemble` ~48 ms, already hide behind the
workers), then render ~90–135 ms, of which the banded `texSubImage2D` is
80–125 ms and the WebGL context setup ~10 ms (13–46 ms on a session's first
open, whose upload took 160–470 ms). About 125 ms before the webview starts
are webview creation and host work.

Tried: the strip pool told the TIFF processor its output array before the
first range arrived; on the initial load the processor created the canvas,
its context and an immutable texture right away, uploaded each one-channel
range's rows as its samples were copied in, and the load returned that
canvas, so the render found the texture filled for the same array and
skipped its upload (render 135 → 1 ms). Two variants: uploading as each
range arrived, and holding the bands until every range was dispatched (a
streamed read dispatches from the main thread as bytes arrive).

It does not pay. Uploads and range copies share the main thread, so the
decode phase grew by about the upload time (median 158–198 → 276–366 ms;
`strip-assemble`, which then included the uploads, 47 → 160–300 ms). Five
interleaved fresh sessions per build, 4 opens each, load averages 26–31
throughout (another session benchmarking):

| | first open total | warm total, median (range) |
| --- | --- | --- |
| before | 834–1389 ms (median 920) | 445 / 676 / 515 ms per batch (400–1006) |
| upload as ranges arrive | 741–1879 ms (median 932) | 449 / 622 ms (402–974) |
| bands held until dispatched | 830 / 959 ms | 465 ms (394–642) |

Differences are within the noise of this load; nothing reliably faster, so
neither shipped (no identity or memory runs were made). It would also move
the 400 MB texture into the decode's webview peak. Worth retrying only with
the copies or the upload off the main thread (e.g. workers writing into a
shared output), which this experiment did not attempt.

## Per-process peaks of large opens; flushed upload bands (2026-12-17)

`phys_footprint` of every VS Code 1.151 process sampled every 10 ms
(`proc_pid_rusage`) during `SCENARIO=memory` opens, settled 4 s after the
`[Perf]` line, warm rounds. MB over the process's level before the open:

| File | GPU peak / settled | webview peak / settled | workbench peak | ext host peak | sum of peaks |
| --- | --- | --- | --- | --- | --- |
| 5120² u16 DICOM (52 MB) | 443 / 348 | 228 / 198 | 170 | 40 | 759 |
| eagle_af_5k.psd (160 MB) | 165 / 121 | 411 / 70 | 204 | 97 | 623 |
| 10240² f32 TIFF, deflate (80 MB file) | 1593 / 1250 | 1049 / 409 | 134 | 81 | 2113 |
| 8192² f32 TIFF, uncompressed (268 MB, host raw preview) | 1165 / 826 | 267 / – | 234 | 79 | 981 |
| 8192² gray16 PNG (47 MB) | 148 / 110 | 412 / 36 | 13 | 2 | 481 |
| nl_01_depth.exr (5120² f32) | 508 / 336 | 251 / – | 139 | 71 | 615 |
| nl_01_depth.npy (5120² f32) | 510 / 357 | 126 / 18 | 146 | 24 | 596 |
| 30 MP JPEG q90 | 99 / 67 | 160 / 40 | 18 | 1 | 269 |

The GPU process dominates whenever the image is drawn with WebGL. Settled is
the texture plus the canvas's two image-sized RGBA8 buffers (10240²: 419 +
2 × 419 MB). The peak adds the upload: one `texSubImage2D` for the whole image
made ANGLE (Metal) stage all of it, ~500 MB above the 400 MB texture for
10240² R32F in a standalone page. The webview peak of the 10K TIFF is the
strip-pool decode (output, worker heaps, results in flight); it lasts ~150 ms
and the pool retires afterwards. (–: the webview ended below its level
before the open, after collecting the previous file's garbage.)

Changed: textures of 16 MB and more are uploaded in 8 MiB row bands with a
`gl.flush()` after each (`uploadRows` in `webgl2-float-renderer.ts`). The
same texels arrive; the GPU process recycles its staging between bands.
Standalone (10240² R32F, four runs each): peak over base 903–930 MB in one
call, ~595 with 1 MiB bands, 659–676 with 2 MiB and 754–794 with 4 MiB, and
each finished the upload sooner (69–97 against 117–157 ms). Bands without
flushes changed nothing, which is what the 8 MB experiment of 2026-12-16
measured. In VS Code every band size from 1 to 16 MiB gave the same saving,
so the size was picked by the cold-open cost below.

VS Code 1.151, GPU process peak (absolute MB), before → after:

| File | before | after |
| --- | --- | --- |
| 10240² f32 deflate TIFF (warm, 13 opens / 7 opens) | 1756–1971 | 1662–1685 |
| 10240² f32 deflate TIFF, first open of a session (interleaved, 10 / 6) | 1863–1933 (one 1651) | 1655–1676 |
| 8192² f32 uncompressed TIFF (7 / 3 opens) | 1247–1499 | 1219–1226 |
| 5120² NPY / EXR, fresh session (interleaved) | 590–640 | 590–598 |

Settled memory is unchanged; after closing the 10K file the GPU process
stays ~10 MB higher. Warm opens take as long as before (10K total 384–475
against 388–435 ms, 8K render 63–80 against 55–63 ms, NPY/EXR unchanged).
The cost is the first large open of a session: interleaved fresh sessions
rendered the 10K file in 98–228 ms (median ~130) before, 145–242 (~170)
with 8 MiB bands and 153–309 (~220) with 2 MiB bands. Identity: canvas
hashes (full resolution, in bands), page screenshots at fit, 1:1 and 3×
zoom, after four display changes, and five pixel readouts per file were
identical for the eight files above plus an RGBA half EXR, a PAM and a
translucent BMP.

Tried and rejected:

- **Presenting through an OffscreenCanvas into a `bitmaprenderer` canvas**,
  shrinking the WebGL drawing buffer to 1×1 after each frame, so one of the
  two image-sized buffers goes (−W×H×4 bytes settled, e.g. 268 MB at 8K).
  Two blockers: Chromium caps a *resized* WebGL drawing buffer at 5760²
  pixels (`Reshape`'s area limit; only a context created at full size is
  exempt), so 8K images drew into a 5760² buffer and came out wrong; and at
  fit-to-window the compositor resamples an ImageBitmap slightly differently
  from a WebGL canvas (±1, a few up to 14, on ~1.5 % of screen pixels),
  while 1:1 and zoomed views matched. Not identical, so dropped.
- **Webview memory after closing**: in a quick open-close-open run the next
  editor reuses the webview renderer, which still holds the closed image's
  garbage (~400 MB for 10K) until V8 collects; with 30 s between editors
  each webview got its own process and it exited on close. Not a leak.

## Memory-leak sweep (2026-12-17)

Ordinary actions repeated 7–20 times in the standalone page (Chromium 1259,
Playwright + CDP: forced GC, then `Runtime.getHeapUsage`, DOM counters and
`footprint` of every Chromium process) and in VS Code 1.151
(`SCENARIO=memory`). Growth per repetition after the first (cold) one:

| Scenario | JS heap / ArrayBuffers | Processes |
| --- | --- | --- |
| Tabs: 5120² f32 TIFF, RGB PNG16, EXR, 5k PSD, u16 TIFF | +0.1 MB / 0 | flat |
| Tabs: 25 MP PNG, 30 MP JPEG, NPZ, JP2, FITS | +0.1 MB / 0 | renderer +30–50 MB for three rounds, then a 830–1070 MB sawtooth (bounded) |
| Colour maps, manual and auto range | 0 / 0 | flat (GPU +97 MB once) |
| Open and close Layers (5k PSD) | +0.1 MB / 0 | flat |
| Compare, open and exit | +0.1 MB / 0 | renderer +10–12 MB, linear |
| Open, close the tab, reopen (100 MB f32 TIFF) | +0.1 MB / 0 | flat |
| VS Code: open and close the editor, 28 times | 0 after GC | flat |

Fixed: closing the last tab kept the decoded image (100 MB for 5120² f32)
whenever anything had read pixels, because the measurement view
(`measurementSourceCache`, plus `scalarPlaneCache` and the channel planes)
was only invalidated by the next open. `clearImage` now drops them
(renderer after closing 242 → 144 MB, ArrayBuffers 102 → 2 MB);
`close-last-image-memory.spec.ts` covers it with a pixel readout.

Not leaks of the viewer, left alone:

- Compare: each pane is a new document, and compiling the 2.8 MB TIFF wasm
  module in it keeps ~3–4 MB in Blink's buffer partition after the frame is
  gone. A one-line page that only calls `WebAssembly.compileStreaming` on the
  same file reproduces it; blocking the wasm leaves ~1.7 MB per pane load.
  JS heap, documents and workers return to baseline.
- Large PNG/JPEG: Chromium's decoded-image cache (`cc/image_memory`,
  discardable) and the encoded bytes of the bootstrap `<img>` loads. It
  plateaus and is purgeable.
- Closing the Layers panel keeps the decoded layers (~290 MB) and the
  compositor surfaces (~1 GB in the GPU process for 5k) so reopening is
  instant; they go with the image. Bounded, but large.
- VS Code: after closing a PNG16 editor the GPU process stays ~95 MB higher
  until the next editor closes.

## Opening Layers on a large PSD (2026-12-16)

`eagle_af_5k.psd` (5000², three raster layers, 153 MB), VS Code 1.151, "Open
Layers" clicked in an open viewer, timed from the click to the final WebGPU
composite. Before: ~2.7 s warm. Marks and a webview CPU profile split it:

- ~175 ms in the click handler, mostly the thumbnail's alpha scan over every
  pixel of the 25 MP placeholder layer, then ~190 ms placeholder composite,
  both before the deferred read even started (it waited for `setTimeout 0`);
- ~420 ms to read the file again (plain `fetch`, no Content-Length from the
  webview resource server, so no preallocated read);
- ~650 ms ag-psd `layersOnly` decode in the layered worker;
- ~400 ms panel refresh: three more full alpha scans for thumbnails;
- ~1.1 s final composite, of which ~1.0 s was `expandBytes` copying each
  `Uint8ClampedArray` layer value by value (GPU time 60–100 ms).

Changes: the WebGPU compositor uploads a clamped RGBA layer as a byte view of
the same buffer (`bytesOf`); thumbnail bounds come from `opaqueBounds`, which
stops scanning a row at the columns already known to be inside (one pixel per
row for an opaque layer; randomized against the full scan in
`test:layers-panel`); the parked read starts in the click itself; and in the
layered worker, where the core WASM is loaded, ag-psd reads the document with
`useRawData` and the pixels of plain 8-bit RGB/grayscale layers decode in
Rust (`decode_psd_composite_rows`, 4 MB bands, `setPsdRowsDecoder`). Other
layers, masks and anything unusual stay with ag-psd; a row Rust cannot
reproduce sends the whole document back to the ordinary ag-psd read.
`test:psd-layer-rows` checks the result against ag-psd byte for byte (pixels,
masks, metadata) on ag-psd-written PSD/PSB, the repository samples and the
benchmark PSDs, plus a short and an empty row. The worker frees the source
right after posting the layers.

Decoding the layers on the strip pool instead was faster (~700 ms total) but
raised the webview peak by ~100–250 MB: the main thread held the source and
all layer outputs while the workers ran. The single-worker decode costs
~300 ms and keeps the shape of the old ag-psd path.

A/B/A/B/A/B, ITER=5, cold run discarded, load 5–7: warm click-to-composite
median 2662 → 939 ms (layer names 1641 → 713 ms; cold 2.8–3.2 s → 1.3–1.4 s).
Peak `phys_footprint` per open (no hashing in these runs): webview renderer
median 1269 → 1016 MB (cold open 1840 → 1634), GPU process 1809 → 1828
(within A's 1709–1828 spread), all processes 3815 → 3795. Identity: the
composite canvas, every layer's pixels, masks and metadata, the thumbnails
and the panel text hash the same in 30/30 VS Code opens and in Chromium
(web build, WebGPU on Metal). The remaining time is the second file read
(~400 ms), the row decode (~300 ms) and the final composite's uploads
(~170 ms of ~225 ms).

### Reading only the layer section, decoding while it arrives

ag-psd with `skipCompositeImageData` never reads past the layer and mask
section, yet the Layers view read the whole file again: 160 MB for
`eagle_af_5k.psd`, whose section ends at 116.6 MB (73 %). In VS Code the
read took ~300 ms for those 116 MB (~390 MB/s), and the decode waited for
all of it.

`psd-layer-section.ts` now reads the first 256 KB, finds the section's end
(4-byte lengths in PSD, 8-byte in PSB) and reads up to it plus 64 KB with a
ranged read: a `Range` request to the webview resource URI (VS Code answers
206; the `Content-Range` must name exactly the requested bytes and the file
size) or the browser/JetBrains `RangeSource`. Files that would save less
than 8 MB, sections that do not fit the file, and any failure read the whole
file as before. The shortened buffer decodes with `layerSectionOnly`:
ag-psd runs with `debug`/`log`, and a read past the buffer or the section,
any exception, or a document without layers throws
`PSD_LAYER_SECTION_INCOMPLETE`, so the processor reads the whole file
instead.

The chunks go to the layered worker as they arrive
(`DecodeWorkerClient.decodeStreamed`, `stream-chunk`/`stream-end`; the
30 s timeout starts at the end of the input). There `PsdLayerPrefetch`
parses the layer records and decodes each plain layer's rows in Rust as
soon as its channel data is in. The ag-psd read at the end takes a
prefetched raster only where its own row plan for that layer is identical,
so a misread record costs time, not pixels. The worker frees each chunk and
each decoded row band once it is copied (`releaseBuffer`). A worker trace of
a warm open: the first layer's bytes arrive ~170 ms into the read, each layer
decodes in 100–120 ms while later bytes arrive, and the layers are posted
~500 ms after the read starts. Before, the read alone took ~300–420 ms
before any decoding started.

Four interleaved A/B sessions (ITER=6, cold run discarded, load 5–20 because
of system daemons). Warm click-to-composite medians were
962/1111/1089/1123 → 893/902/854/960 ms, and layer names
706/783/762/793 → 590/599/559/647 ms. The webview renderer's peak
`phys_footprint` medians were 1073/1078/1060 → 1064/1088/1096 MB, within
the per-run spread of ±80 MB. The GPU process stayed at 1828 MB.
Identity: the composite, every layer's pixels, masks and metadata, the
document summary, the thumbnails, the panel text and a screenshot hash the
same in 12/12 VS Code opens and in Chromium (web build).
`test:psd-layer-rows` checks section-only decodes (with the margin, and
ending exactly at the section) against whole-file decodes for the generated
PSD/PSB, the repository samples and the benchmark PSDs. It also checks that
an overlong channel and a layerless document read the whole file, and it
feeds `PsdLayerPrefetch` in 37 steps.

Rejected: decoding the rows on 1–3 extra band workers while the section
streams in (in row bands or whole layers, the workers ending with the
stream, outputs freed after copying). Click-to-composite fell to
~620–740 ms, but the renderer peak rose by 100–170 MB in every
configuration. Workers that were started but did no decoding did not raise
it. The next lever is the transport: the extension host's source push
reaches ~1 GB/s against ~390 MB/s for the resource fetch, so pushing the
section would deliver the first layer ~100 ms sooner (done, below).

### The extension host pushes the layer section (2026-12-17)

In VS Code, `readPsdLayerSection` now asks the extension host for the
section (`sourceRangeRequest` with the source's push token: the page
bootstrap's `pushToken`, or the latest switch offer). `pushSourceRange` in
`src/imagePreview/source-push.ts` checks that the file still has the
offered size and posts `sourceRangeChunk` messages of 1 MB, at most four
awaiting delivery, and detaches each piece's buffer once its post settles
(the 3D viewer's `webviewTransport` pattern). The chunks go to the layered
worker as before. A host error, an out-of-order chunk, a 5 s stall or an
unknown token fails the read, so the whole file is read instead; the
256 KB head stays a `Range` fetch, and the browser and JetBrains keep their
range sources. A range push runs beside the whole-file pushes; a newer
range request, a matching `sourceRangeCancel` or a new page stops it.

`eagle_af_5k.psd` in VS Code 1.151, four interleaved A/B sessions of
seven opens each (cold open discarded, load 4–10, memory 77–83 % free).
The A sessions ran the same build with the bootstrap's push token hidden,
so they used the `Range` fetch (~250–300 ms for 116.6 MB). Medians per
session, click → layer names: 518/519/525/518 → 420/420/431/426 ms;
click → final native composite: 738/738/733/735 → 634/634/641/654 ms.
Peak `phys_footprint` (interval maximum, reset just before the click),
medians over 24 opens: webview renderer 1132 (1049–1211) → 979
(924–1071) MB; GPU process 1863 → 1863 MB; extension host +0 → +37 MB
over its pre-click footprint (at most +65), back below that afterwards.
Identity: the layered worker's posted results (all three layers' pixels
and the document metadata with any masks, timing fields excluded), the preview
plane, the thumbnails, the panel text, layer names, full-image region
statistics of the composite and a screenshot of the webview hash the same
in 12 opens (6 A, 6 B). `test:source-push` and `test:pushed-source` cover
the host and viewer sides.

## Peak memory while large files open (2026-12-16)

One file per format, 26–30 MP (XCF only 1600², the largest available), opened
one after another in VS Code 1.151, two rounds. A sampler read
`phys_footprint` (`proc_pid_rusage`) every 10 ms for the extension host, the
webview renderer (all webviews share one, so its base drifts upward through a
run) and the GPU process; "settled" is 4 s after the `[Perf]` line, "closed"
after the editor closed and a forced GC. MB, second round:

| File | MB | ext host base → peak | webview base → peak / settled / closed | GPU peak / settled / closed |
| --- | ---: | --- | --- | --- |
| pred1_f32_none.tif | 100 | 89 → 193 | 363 → 567 / 520 / 469 | 875 / 646 / 156 |
| pred1_u16_deflate.tif | 15 | 88 → 118 | 466 → 692 / 426 / 343 | 733 / 577 / 162 |
| photo_25mp.png | 43 | 88 → 90 | 332 → 571 / 428 / 303 | 341 / 304 / 196 |
| nl_01_depth_norm_u16.png | 16 | 88 → 88 | 302 → 754 / 543 / 526 | 342 / 309 / 198 |
| photo_30mp_q90.jpg | 11 | 88 → 88 | 513 → 683 / 542 / 359 | 229 / 218 / 166 |
| nl_01_depth.exr / .pfm / .npy / .fits | 46–100 | 89 → 165–190 | +80–360 | ~900 / 650 / 160 |
| nl_01_depth.npz | 100 | 89 → 178 | 352 → 811 / 388 / 357 | 877 / 643 / 157 |
| eagle_af_5k.psd (before) | 153 | 88 → 215 | 356 → 1217 / 1104 / 654 | 306 / 297 / 159 |
| eagle_af_5k.psd (after) | 153 | 134 → 312 | 187 → 554–626 / 282–291 / 185–190 | |
| nl_01_depth_norm_u16.jp2 (before) | 8.6 | 100 → 110 | 317 → **2517** / 890 / 860 | 883 / 643 / 162 |
| nl_01_depth_norm_u16.jp2 (after) | 8.6 | 140 → 157 | 173 → **838** / 203 / 179 | 883 / 635 / 149 |
| depth_u16_5120.dcm | 52 | 88 → 190 | 860 → 927 / 607 / 374 | 902 / 646 / 165 |
| photo_25mp.webp / .avif | 7 / 4 | 88 → 90 | +300–400 | 287 / 263 / 187 |

The extension host's pushed-source chunks cost about the file size and fall
back afterwards. The GPU process held ~470 MB over its base for a 105 MB R32F
texture while a float image was open (peak ~+700–760 MB) and returned it on
close. `vmmap` of the GPU process with pred1_f32_none.tif (5120², ANGLE Metal)
listed what it was:

| Resource | MB | Status |
| --- | ---: | --- |
| R32F image texture, allocated with `texImage2D(null)` | 133.5 | ANGLE gave the mutable texture its whole mip chain (+33 MB, zero-filled). `texStorage2D` with one level: 100 MB |
| Unpremultiplied back buffer (`premultipliedAlpha: false`) | 100 | Chromium kept the drawing buffer in its own texture and premultiplied it into the shared buffers. Gone with a premultiplied context |
| Two `WebGLDrawingBuffer` IOSurfaces, BGRA8 at canvas size | 2 × 100 | Inherent to a full-size `preserveDrawingBuffer` canvas; `preserveDrawingBuffer: false` measured worse (+110 MB, another shared image) |
| Transfer buffer, small textures | ~20 | |

Upload staging is not part of it: uploading in 8 MB bands only lowered the
peak by ~40 MB. Opaque draws (alpha 1) are the same bytes on a premultiplied
canvas. Translucent draws (RGBA coverage, transparent no-value colour) draw
the unpremultiplied colours into an RGBA8 frame and premultiply them in a
second pass, which matches Chromium's own premultiplication exactly (a
`round(c·a/255)` result never lies on a .5 tie); `readWebGLCanvasPixels`
reads that frame, so export and histogram readbacks are unchanged. The frame
exists only while a translucent image is shown, so its memory equals the old
back buffer there.

GPU process over its base, VS Code 1.151, three opens each, MB:

| File | peak before → after | settled before → after | closed |
| --- | --- | --- | --- |
| pred1_f32_none.tif | 690–740 → 475–495 | 465–477 → 330–345 | ±12 |
| nl_01_depth.exr | 755–757 → 460–482 | 466–477 → 332–350 | ±10 |

Identical output: capture hashes in VS Code for 3000² float32, uint16, RGB8
and RGB float32 crops and 1000² RGBA8/RGBA16/RGBA float32 and NaN crops
across the six settings steps (48 of 48 equal), and in Chromium capture,
export and page-screenshot hashes for those files, including transparent and
half-transparent no-value colours (192 of 192 equal). Warm medians, four
opens each in alternating sessions: open total 250/234 → 226/219 ms, render
32/31 → 29/30 ms; range/colormap steps unchanged (4–9 ms, auto range 54–57).

The WebGL2 layer compositor had the same waste. In VS Code 1.151 on this Mac
the Layers view picks WebGPU, so the WebGL2 compositor runs only where WebGPU
is unavailable (measured by hiding `navigator.gpu`, which is the real fallback)
or when chosen under Rendering diagnostics. With eagle_af_5k.psd (5000², three
layers) it allocated 23 RGBA8 textures, 1263 MB before mip chains: ten
5000² composite surfaces, three 4999² layer textures and ten 768² preview
surfaces, all through `texImage2D(null)`, plus the `premultipliedAlpha: false`
back buffer. Textures now use `texStorage2D` with one level. The context is
premultiplied: the display pass draws into the spare surface of the
final composite's ping-pong pair (a dedicated RGBA8 frame only for float
compositions) and a second pass premultiplies it onto the canvas. `vmmap`:
IOAccelerator (graphics) 2.0 → 1.5 GB. GPU process over its base, nine opens
each in alternating sessions, MB (median):

| eagle_af_5k.psd, WebGL2 compositor | before | after |
| --- | ---: | ---: |
| Peak while the Layers view opens | 2848 | 1890 |
| Peak during layer toggles | 2606 | 2051 |
| Settled | 2372 | 1810 |
| After nine layer toggles | 2365 | 1803 |
| Closed | 99 | 98 |

Identical output: the visible canvas hash after opening and each of nine
steps (hide/show, opacity 50 and 30, multiply, screen, back to normal) was
the same in all 18 sessions, and in Chromium (ANGLE Metal and SwiftShader,
each version in its own browser) 53 of 53 cases matched for every byte
alpha/colour pair, opacity, all 16 blend modes over translucent and opaque
bases, masks, groups and clipping, float, uint16 and colormapped layers, and
preview scales, read through the 2D canvas, the histogram downscale and
`createImageBitmap`. Export uses the CPU compositor and is not affected.
Warm medians (wall / compositor total, ms): opening Layers 319/107 → 299/90,
hide/show 111/96 → 110/92, opacity 67/44 → 45/35, blend modes 115/95 →
115/91.

The WebGPU layer compositor (`webgpu-layer-compositor.ts`), which VS Code
picks by default, already used single-level RGBA8 textures for byte
documents. With eagle_af_5k.psd it held five 5000² RGBA8 surfaces (two
ping-pong, three isolation scratch for the clipping layer; 477 MB), three
4999² RGBA8 layer textures (286 MB) and the 5000² canvas. `vmmap` of the GPU
process showed where the rest went: 382 MB of shared memory, which is
Chromium's writeTexture staging. Each whole-layer write got its own 95 MB
block, and the blocks stayed for reuse. Three changes:

- Layer pixels are written in 8 MB bands with at most four in flight
  (`flushUploads`, before the render's submit). Expansion of RGB, grey and
  float data also waits until then, so only one expanded copy exists.
  Shared memory 382 → 123 MB.
- The clip base of an isolated group or clipping stack lives in the level's
  free ping-pong surface, which the isolated result is blended into only
  afterwards. Two scratch surfaces instead of three: −95 MB, or −190 MB for
  float compositions.
- `releaseDisplay` unconfigures the canvas once imagePreview has drawn it
  into the 2D canvas. Before, the 5000² presentation texture stayed until the
  next render (−95 MB IOSurface in a Chromium probe).

Not changed, because they did not help: reconfiguring only on size changes
(the canvas kept more), a separate preview canvas, dropping `COPY_SRC` from
the canvas, and mapped staging buffers (same footprint as writeTexture).
GPU process over its base, seven alternating sessions each, MB (median):

| eagle_af_5k.psd, WebGPU compositor | before | after |
| --- | ---: | ---: |
| Peak while the Layers view opens | 1907 | 1553 |
| Settled | 1730 | 1277 |
| Peak during layer toggles | 1890 | 1531 |
| After nine layer toggles | 1740 | 1286 |
| Closed | 221 | 219 |

Identical output: the visible canvas hash after opening and each of nine
steps matched in VS Code, and in Chromium on Metal 108 of 108 cases
matched, read through the 2D canvas and `createImageBitmap`, including the 8
existing parity errors with the same messages. The cases cover byte, RGB,
grey, two-channel, uint16, float32/64 and NaN layers, all 17 blend modes,
masks, nested groups, clipping, 11 adjustments, auto range, colormap, gamma
and preview scales, plus layers of 2600×1700 that take several bands in
every texture format. Warm medians (wall / compositor total, ms): opening
Layers 2735/741 → 2701/721, hide/show 111/107 → 110/107, opacity 62/59 →
60/58, blend modes 113/107 → 112/107. The open's GPU wait falls from ~270 to
~120 ms, because the uploads are done before the submit.

JPEG 2000 was the worst peak by far: 2.2 GB over base for an 8.6 MB file,
and ~550 MB kept after closing. Both came from WASM heaps, which never shrink:

- Each of the eight code-block share workers grew to 243 MB to return 12 MB:
  a `Collect` share still allocated the image-sized sample plane (105 MB) and
  the sub-band coefficient storage (105 MB) it never touches. It now skips
  both; a share peaks at 43 MB (Node probe of the codec module).
- The finish (`decode_jpeg2000_from_parts`: fill, IDWT, output) ran in the
  page's codec instance, whose heap grew to 487 MB and stayed for the
  webview's life. It now runs in the first pool worker after the other
  workers are terminated, and `Fill` frees the collected shares before the
  IDWT (heap 412 MB); the pool retires afterwards, so the memory goes back
  with the worker. The shares move to it by transfer, without a page copy.

Samples: hash identical to the single-call decode for the 26 MP file (Node);
the format-matrix goldens (Playwright, including the forced share cases, and
VS Code) and `jpeg2000_code_block_shares_match_whole_decode` pass. Speed,
VS Code 1.151, ITER=7, A/B/A/B (load 10–12): JPEG 2000 warm 1159 / 1155 →
916 / 931 ms (decode 1017–1026 → 790–801), cold 1705 → 1264; the TIFF
controls unchanged (238–240 and 158–168 ms).

The PSD open was next: ~+950 MB webview peak and ~+860 MB settled for a
5000² 8-bit RGB document. A heap snapshot at settled showed the composite
(95 MB) and three canvas-sized RGBA layer rasters (3 × 95 MB) in
`_lastRaw.layerAssets`: after the composite, a deferred `layersOnly` ag-psd
decode ran over every layer even when the Layers view was never opened. A
PSD/PSB now parks that decode until Layers opens or a saved layer stack
restores (`layersWanted` / `requestDeferredLayers`), and reads the file again
then, since holding the 153 MB source would cost as much. The overlay still
offers "Open Layers" with the raster-layer count, which the structure parse
predicts (`rasterLayerCount`, checked against the full decode by
`test:layered-formats`). The strip pool also retires after a composite of
64 MB or more, giving back its eight WASM heaps. Same-session VS Code 1.151
measurement, webview renderer, three opens each (closed = 2 s after closing
and a forced GC; the rest is freed 10–15 s later in both): peak
1014–1027 → 554–626 MB, settled 916–921 → 282–291, closed 474–481 → 185–190.
Pool output hashes are unchanged for `eagle.psd`, `eagle_af_5k.psd` and
`eagle.layers.psd`; the PSD format-matrix goldens (Playwright and VS Code),
`psd-color-modes` and `test:psd-composite-pool` pass, and
`psd-layers-on-demand` checks that no layer decode starts before Layers
opens. Speed, ITER=9, A/B/A/B/A/B (load 6–9): warm total medians
458 / 383 / 325 → 349 / 353 / 333 ms, decode 32 / 43 / 40 → 26 / 37 / 36.
Opening Layers on a large PSD now pays the file read before the layer
decode (~0.6 s of ag-psd for this file, as before, just later).

NPZ and 16-bit PNG came next, both about +450 MB over base. Timestamped
marks from the page and workers against the 10 ms footprint samples showed
where it went:

- NPZ (one stored `<f4` array, 100 MB): the pushed source (~+125 MB with its
  chunks), then the decode worker's `NumpyDataset` copied the archive into
  its WASM heap (100 MB), decoded the samples there (100 MB) and copied them
  out to JS (100 MB). A single stored, unencrypted, non-ZIP64 `.npy` member
  is now viewed in place by the fast raw worker (`storedNpzMember`), as a
  plain `.npy` already was; misaligned samples are moved back within the
  buffer. Every other archive still goes to the Rust dataset. The bootstrap
  warms the fast raw worker and starts the speculative decode for `.npz`.
- PNG16 (5120² RGB, 15.6 MB file, 150 MB of samples): `decode_png16_fast`
  decoded the whole image into the WASM heap and `take_data_as_u16` copied
  it to JS. `decode_png16_into` now writes 1 MB row bands straight into a
  `Uint16Array` the worker allocates, so the heap holds only the file; PNGs
  with tRNS, Adam7 or a palette still decode whole. The worker retires only
  when its heap actually grew by 64 MB.

Same harness, VS Code 1.151, three rounds, webview renderer base → peak
(over base) / settled / closed, MB:

| File | before | after |
| --- | --- | --- |
| nl_01_depth.npz | +361 / +444 / +391, settled 240–304, closed ≈ base | +147 / +202 / +128, settled 240–314, closed ≈ base |
| nl_01_depth_norm_u16.png, cold renderer | 0 → 548 | 0 → 429 |
| nl_01_depth_norm_u16.png, warm | +322 / +202, settled 275–378 | +173 / +149, settled 280–401 |

The PNG16 "closed" value after the first round (~+85) is collection timing:
the next round closes at its base again, before and after. Output: the
real files' samples, stats and metadata hash identical to the Rust decoders
(Node), the displayed pixels of 3000² crops of both files hash identical
through six range/colormap/auto-range steps in VS Code
(`TIFF_PERF_CAPTURE=1`, old build vs new), the web format matrix passes,
and `band_tests` compare every colour type and band size with the whole
decode. Speed, ITER=5, A/B/A/B/A/B (load 10–28), warm totals: NPZ
313 / 301 / 288 → 246 / 202 ms (decode 72–85 → 14–16), PNG16
438 / 438 / 384 → 346 / 353 ms (decode 233–276 → 199–211).

Left, by size: the PSD peak itself (source 153 MB, composite 95 MB, the
pool's per-worker band copies and the 95 MB 2D canvas), the GPU float
overhead above, the pushed-source chunks (~+125 MB in the webview for a
100 MB file, plus ~+140 MB in the workbench renderer that relays them), and
PNG16's bootstrap `<img>` decode for the first paint (~+165 MB transient).

## PNG first paint: no progressive decodes (2026-12-16)

The bootstrap `<img>` (native first paint) is what a default-settings PNG16
shows; the precise samples only back the picker and statistics. Footprint
sampling (`proc_pid_rusage` every ~14 ms, webview renderer + GPU process) and
a CDP trace attribute the cost:

- 5120² RGB16 (15 MB): one Chromium decode, ~+110 MB in the webview renderer
  at ~100 ms, freed when the GPU process takes the image (~260 ms); the GPU
  then holds ~+95 MB while the image is shown (hiding it frees 80–90 MB).
  No ImageBitmap or canvas is involved. The peak is set afterwards by the
  samples plus that texture, not by the transient. Without the native first
  paint the WebGL path holds +400 MB in the GPU process instead (+690 MB for
  8K), so the `<img>` is the cheapest display and stays.
- 8192² gray16 (121 MB, generated): the file is still arriving at the first
  paint, so Chromium painted it progressively: a partial decode (a full
  256 MB RGBA bitmap) at 253 ms, then a second full decode after `load`
  (456 ms), both alive together and competing with the Rust decode.

`media/imagePreview.css` now keeps a PNG `#native-fast-preview` hidden
while the body has `loading`, which the bootstrap removes on the image's
`load` event, so a PNG gets exactly one browser decode. JPEG and the other
native formats may still paint progressively. The visible change: a PNG too
large to arrive before the first frame shows the spinner instead of its top
rows until it has loaded (the complete image appeared slightly earlier,
~905 vs ~970 ms, in the traced 8K open).

VS Code 1.151, A/B/A/B (load 5–11), webview renderer + GPU process, MB:

| File | sum peak over pre-open, warm median | cold renderer peak | warm total | warm visible |
| --- | --- | --- | --- | --- |
| big8k_gray16.png, before | 893 (769–1076) | 1225 / 1231 | 1418 ms | 447 ms |
| big8k_gray16.png, after | 626 (558–753) | 963 / 974 | 1377 ms | 346 ms |
| nl_01_depth_norm_u16.png, before | 202 | 422 / 422 | 368 ms | 91 ms |
| nl_01_depth_norm_u16.png, after | 199 | 429 / 424 | 369 ms | 87 ms |

The 15 MB file is unchanged: it arrives before the first paint, so it never
had a partial decode. Its one decode cannot go without giving up the native
first paint (~80 ms visible vs ~360 ms from the samples). The displayed
`<img>` pixels (drawn to a canvas, SHA-256) and the samples (full-image
statistics plus four pixel readouts) are identical before and after for both
files.

## Format survey and JPEG 2000 code-block shares (2026-12-15)

One large file per format, opened in VS Code 1.151 (`benchmark-vscode.mjs`,
BATCH=7, ITER=6: cold = first open, warm = median of the other five; load
averages 5–7). Totals are first open to full-resolution image; `vis` is the
first paint (an earlier native preview for some formats).

| File | MB | read | decode | cold | warm | warm vis | engine |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| nl_01_depth_norm_u16.jp2 (before) | 8.2 | 1 | 2452 | 2924 | 2625 | 2626 | jp2 (main) |
| nl_01_depth_norm_u16.jp2 (after) | 8.2 | 1 | 643–678 | 1250–1374 | 762–795 | 768–809 | jp2 (main) + codec pool |
| nl_01_depth.jxl | 24.8 | 1 | 1083 | 1766 | 1231 | 1236 | jxl (worker) |
| eagle_af_5k.psd | 152.6 | 143 | 70 | 558 | 605 | 653 | |
| eagle_af_5k.psd (alone, before / after) | 152.6 | 25–28 / 32–35 | 60–61 / 32–44 | 825–849 / 740–848 | 358–370 / 325–364 | | psd (worker) |
| eagle.layers_2.xcf (before) | 29.3 | 7 | 411 | 665 | 536 | 552 | |
| eagle.layers_2.xcf (after, exact Rust bands) | 29.3 | 6 | 160 | 536 | 250 | 254 | xcf (worker) |
| 00001_01.ome.tiff | 126.1 | 75 | 136 | 737 | 477 | 489 | wasm (worker) |
| Intro.lif | 577.4 | 0 | 0 | 442 | 418 | 418 | |
| task4_comparison.png | 90.6 | 186 | 0 | 985 | 514 | 243 | |
| nl_01_depth_x2.tif | 76.6 | 1 | 152 | 803 | 387 | 398 | |
| nl_01_depth_norm.bmp | 75.0 | 170 | 0 | 450 | 485 | 209 | |
| nl_01_depth_norm_u16.png | 14.9 | 29 | 229 | 379 | 369 | 79 | png16 (worker) |
| nl_01_depth_norm_rgb_u16.ppm | 150.0 | 36 | 23 | 473 | 259 | 264 | |
| nl_01_depth.fits | 100.0 | 0 | 62 | 257 | 252 | 256 | |
| nl_01_depth.npz | 100.0 | 1 | 52 | 249 | 249 | 252 | |
| VL5_RLE.dcm | 23.4 | 1 | 108 | 260 | 246 | 249 | |
| nl_01_depth.exr | 43.9 | 1 | 83 | 219 | 232 | 237 | |
| pred1_f32_deflate.tif | 37.5 | 1 | 74 | 192 | 221 | 222 | |
| nl_01_depth.hdr | 21.4 | 0 | 68 | 246 | 215 | 224 | |
| nl_01_depth.npy | 100.0 | 19 | 14 | 206 | 201 | 207 | |
| nl_01_depth.pfm | 100.0 | 5 | 22 | 188 | 200 | 204 | |
| nl_01_depth_norm.tga | 75.0 | 17 | 38 | 444 | 198 | 209 | |
| nl_01_depth_norm_u16.pgm | 50.0 | 0 | 17 | 215 | 174 | 176 | |
| eagle.ora | 6.4 | 1 | 72 | 147 | 148 | 156 | |
| eagle_af.webp | 0.7 | 5 | 0 | 147 | 147 | 57 | |
| 190821_L1_IRS-Akt_CS2003.nd2 | 376.3 | 0 | 0 | 140 | 144 | 147 | |
| storage_rgb_uint16.avif | 0.6 | 0 | 0 | 386 | 140 | 54 | |
| 2026-06-22_Article…kra | 7.4 | 1 | 56 | 144 | 136 | 142 | kra |
| 2-capzbHi1858….czi | 87.2 | 0 | 0 | 197 | 125 | 129 | |
| standalone_gray16.jxr | 0.0 | 1 | 31 | 122 | 119 | 125 | jxr (main) |
| nl_01_depth_flim.sdt | 8.0 | 1 | 15 | 341 | 110 | 111 | |
| channel.nc | 5.3 | 1 | 8 | 104 | 100 | 109 | |
| nl_01_depth_preview.pam | 1.0 | 1 | 13 | 113 | 100 | 102 | |
| eagle_af.afphoto | 3.6 | 1 | 18 | 451 | 93 | 99 | |
| pattern_i16.nii | 0.0 | 12 | 3 | 92 | 94 | 101 | |
| nifti-example4d.nii.gz | 0.3 | 1 | 4 | 89 | 93 | 96 | |
| nl_01_depth_preview.ico | 0.3 | 0 | 0 | 82 | 91 | 56 | |
| nl_01_depth_preview.psb | 0.1 | 1 | 18 | 177 | 89 | 99 | |
| gradient-rgb-u16-none.rgb | 0.2 | 0 | 1 | 101 | 87 | 99 | |
| synthetic-float-gzip2.fits.fz | 0.0 | 1 | 4 | 101 | 86 | 95 | |

Caveats: `test.pbm` measured 1.2 s only when it followed the 90 MB PNG's close
(98 ms otherwise, 30 ms of webview work), and `DSC_0325.JPG` (93 MB) is raw
float data with a `.JPG` name, not a JPEG; it never produced a `[Perf]` line.
A real 30 MP JPEG (`benchmark-photo/photo_30mp_q90.jpg`) opens in ~100 ms
warm; see "Large JPEG" below.

**JPEG 2000** was the outlier at ~320 ms/MB. 88 % of a native decode is tier-1
(`bitplane::handle_coding_passes`), and code blocks are independent. The
decoder (then `dicom-toolkit-jpeg2000`, since replaced) gained
a split: each codec-pool worker (`jp2-blocks` job) entropy-decodes every
`n`-th code block and returns the dequantized coefficients; the main thread's
`decode_jpeg2000_from_parts` copies them back into place and runs the
unchanged IDWT/colour/store/output code. Files under 1 MiB, HTJ2K (OpenJPH)
and any failing share take the single-call path. Output is bit-identical: the
5120×5120 file's samples match in WASM (Node) and natively, as do 18 other
`.jp2`/`.j2k` files and 18 OpenJPEG-encoded variants (tiles, precincts, four
progression orders, lossy 9/7, layers, SOP/EPH, 2–8 levels, 16-bit,
subsampled). WASM for the big file: whole 2.25 s; one share of seven ~300 ms;
concat 13 ms; finish 170 ms. Warm VS Code open 2625 → 762–795 ms, cold
2924 → 1250–1374 ms (the cold open also boots and instantiates the codec pool).

DICOM frames in JPEG 2000 take the same path from 1 MiB of codestream: the
decode worker keeps the file and hands the page the frame and the header, and
`decode_dicom_from_parts` finishes. A 13.6-megapixel 12-bit frame (12 MB) opened
in 1.13–1.17 s cold and 0.93–0.98 s warm, against 2.22–2.24 s and 1.98–2.04 s
(headless Chromium, 4-core cloud machine, 3 workers; not measured on a Mac).

The decoder is now `hayro-jpeg2000` 0.6.0 (vendored, see
`crates/hayro-jpeg2000/VENDORING.md`), whose tier-1 and wavelet are faster. Old
and new codec module in Node 22 on a 4-core cloud machine, best of three, in ms;
a share is one of four, the lossless samples are identical:

| 2560x2560 file | whole | share | finish |
| --- | --- | --- | --- |
| gray 16-bit lossless | 1815 -> 1337 | 425 -> 319 | 107 -> 57 |
| RGB 8-bit lossless | 1874 -> 1344 | 396 -> 286 | 286 -> 213 |
| RGB 8-bit lossy | 745 -> 534 | 101 -> 77 | 352 -> 238 |
| gray 16-bit HTJ2K | 182 -> 126 | 18 -> 17 | 109 -> 66 |

Not measured on a desktop or in the webview.

**JPEG XL** (second, ~50 ms/MB) is 80 % `ModularChannelDecoder::decode_row`
inside jxl-rs (native 790 ms, WASM ~1080 ms). Modular groups are independent
after the global tree, so the same share approach would work, but it needs
group-level entry points in jxl-rs, a git dependency on a fork; not attempted.
**XCF** (411 ms decode) already composites in bands on nested workers; see
the next section for the Rust compositor that replaced its JavaScript bands.

## XCF: exact Rust composite in the band workers (2026-12-15)

`eagle.layers_2.xcf` (1600², 3 uncompressed RGBA layers, each with clipped
Levels, Curves and colorized Hue/Saturation). A trace of the warm VS Code open
showed that the layer decode was not the cost (37 ms, the tiles are
uncompressed): the eight band workers spent ~300 ms each on the JavaScript
composite, because every open starts a fresh webview and so JIT-cold workers
(the same band takes ~140 ms in warm Node workers).

`ExactRgbaComposite` (`wasm/tiff-decoder/src/compositor/exact.rs`) replays
`compositePrepared` for its common RGBA cases: 4-channel 8-bit/float layers in
the normal and full-canvas document fast paths, clipping bases, and
levels/curves (LUT) and hue/saturation adjustments, clipped or not. It stores
f32 and computes in f64 in the TypeScript operation order, with `Math.min`/
`Math.max` NaN and signed-zero rules, so every sample is bit-identical; the
TypeScript side still prepares LUTs and hue bands and decides eligibility
(masks, arithmetic/mask modes, other channel counts, offset document layers
and direct adjustments stay in JavaScript). The existing f32
`RgbaLayerCompositor` (Layers View) is faster still but only close, so it was
not reused. The layered worker posts the core module to its band workers
(`band-init`), which composite through it once instantiated. Uncompressed
RGBA tiles are now copied row by row from a view of the file.

Warm VS Code open (cold = first open, warm = median of the rest; load
averages 2–4). Phases are from a run with `DETAILED_PERF_TRACING` and extra
timers; decode and totals from an untraced run (before ITER=7, after ITER=9):

| Phase | Before | After |
| --- | ---: | ---: |
| layer decode (`decode-xcf-layers`) | 34–38 ms | 10–12 ms |
| per-band composite (8 bands) | 276–337 ms | 75–86 ms |
| band wall (slice, transfer, boot, composite) | 328–372 ms | 113–145 ms |
| merge + byte conversion | 21–27 ms | 20–24 ms |
| decode | 416 ms | 160 ms |
| warm total / visible | 513 / 527 ms | 250 / 254 ms |
| cold total | 782 ms | 536 ms |

Single-threaded in Node the Rust composite takes ~400 ms (JavaScript ~1000 ms
warm, 1500 ms cold): 6 LUT passes ~165 ms, 3 hue passes ~120 ms, statistics and
alpha scaling ~57 ms. Pixels: the eagle composite hash and layer hashes are
unchanged, and `test/exact-rgba-compositor-test.js` (in `test:committed`)
compares 800 random stacks (offsets, opacities, every document mode, clipped
and unclipped adjustments, NaN/Infinity floats, ineligible layers that must
fall back) against JavaScript bit for bit. Left: fusing consecutive adjustment
passes per pixel, the ~35 ms between band compute and band wall, and the
17 ms byte conversion on the layered worker.

## PSD: plan without copying the file into WASM (2026-12-15)

The survey's 605 ms (read 143) for `eagle_af_5k.psd` was the batch: opened
alone it takes ~350 ms warm with ~30 ms read, and ~180 ms of that is the
webview floor every 150 MB file pays (PPM: 259 ms). A traced open
(`DETAILED_PERF_TRACING` plus timers) showed the composite path's real costs:

- `psd_composite_plan` took 18–24 ms on the main thread (38 ms first call in
  Node), because wasm-bindgen copies a `&[u8]` argument: the whole 152 MB went
  into the main-thread instance's memory (growing it, and keeping it) to read a
  header and a 100 kB row-length table. The plan now reads through `PsdBytes`;
  the binding implements it on the `Uint8Array` and copies only the ranges it
  reads. Plan 0–1 ms, and 152 MB less retained memory.
- The rows were cut only after `pool.ensure()` resolved, so the hand-off of
  the source to the structure parse waited for the strip-pool boot. Ranges are
  now cut for the pool's target size first; the pool wait (12–17 ms) overlaps.
- The 8 bands (625 rows) take 40–49 ms each in cold workers. PackBits on a
  photo is mostly runs of a few bytes, bound by their unpredictable lengths:
  `unpack_bits` now writes a run of up to 16 bytes as one 16-byte block into a
  per-channel plane with slack (exact path for longer runs and near the end),
  then interleaves. Native band 20.5 → 9.6 ms; WASM first call 43 → 20 ms,
  warm 22 → 12 ms.

VS Code 1.151, alone, ITER=9, two alternating pairs (load 2–9): decode
60–61 → 32–44 ms, warm total 358–370 → 325–364 ms (the totals overlap under
load; decode does not). Pixels: hashes of the pool output equal ag-psd's for
`eagle.psd`, `eagle_af.psd` and `eagle_af_5k.psd`, and equal the previous
decoder's for the three `eagle.layers*.psd` that ag-psd rejects; a unit test
compares 3000 random rows (raw/PackBits, runs to 128, short, overlong and
truncated rows, 128 headers) with the old strided decoder.

Not applicable or not worth it: the XCF exact compositor does not touch the PSD
open (the stored composite is shown; layer compositing in the layered worker
already uses it). Streaming decode during the read cannot start early: the
composite is the file's last 27 % and its channel planes are sequential, and
the read finishes ~30 ms after the webview starts. No large PSB exists in the
corpus (`nl_01_depth_preview.psb` is 57 kB). Left: the cold strip-pool boot
(~60 ms from load start), ~10 ms of main-thread WASM wrapper import before the
plan, and the 20 ms canvas upload.

## Large JPEG: pixels read back in a worker (2026-12-15)

A JPEG over 100 k pixels is shown as the browser's `<img>` and its samples
were read only when needed (`nativePixels` in `png-processor.ts`). The first
range, colormap or full-image measurement therefore ran `drawImage` +
`getImageData` on the webview thread, which makes Chromium decode the whole
file in software there. Now, once the idle-time Exif fetch has the file's
bytes (the standalone page already holds them), `jpeg-readback.ts` decodes
them in a short-lived worker (`createImageBitmap` + `OffscreenCanvas`
`getImageData`) and stores the result as the lazy readback. A settings render
that arrives while the worker runs awaits it; anything that fails keeps the
main-thread readback.

**Identical pixels, except gain maps.** The `<img>` readback and the worker
readback were compared byte for byte in Playwright's Chromium and in VS Code
1.151 (Electron 43, Chrome 150): EXIF orientations 2/3/5/6/7/8, 4:2:0/4:2:2/
4:4:4, progressive, greyscale with and without ICC, CMYK with and without ICC,
Adobe RGB, Display P3 (macOS and iPhone profiles, also on the 30 MP photo),
Rec. 2020 and a 1×1 image — all identical. An iPhone photo with an HDR gain
map (`IMG_0272.jpeg`, MPF with two images) differs by one level in 341 k
samples: Chromium applies the gain map to an `<img>` but not to
`createImageBitmap` (the same file with MPF stripped matches). Files whose
headers carry an MPF or ISO 21496-1 APP2 segment or `hdrgm` XMP therefore
keep the main-thread readback. `test/web/jpeg-readback.spec.ts` checks the
oriented samples, that no full-size main-thread readback happens, and the
MPF exclusion.

VS Code 1.151, `SCENARIO=settings ITER=4` (first step `range 0..20` 500 ms
after the open; cold = first open; load averages 2–3):

| File | First range change, before | after | Longest task after |
| --- | ---: | ---: | ---: |
| photo_30mp_q90.jpg (6720×4480, 10.6 MB) | 220–267 ms | 35–67 ms (warm 35–45) | 0 ms (68 ms cold) |
| IMG_0272.jpeg (4032×3024, gain map) | 284–290 ms | 268–299 ms (unchanged, by design) | same |

Opens are unchanged (warm total 92–119 ms, visible 58–92 ms before and
after); the webview's own work is ~8 ms because the bootstrap `<img>` paints
first. The worker takes ~180 ms for 30 MP and briefly holds the decoded
bitmap and canvas; the main thread then keeps the 4-byte-per-pixel readback
(120 MB for 30 MP) from first paint on rather than from the first adjustment.
`createImageBitmap(imgElement)` was tried for gain-map files: it ignores the
gain map too and decodes synchronously on the main thread (131 ms for 30 MP).

## Compressed volumes: first plane before the rest (2026-12-27)

A gzip volume (`.nii.gz`, `.mrc.gz`, gzip NRRD) of 16 MiB or more unpacked shows
its first plane once that much is unpacked (`VolumeDataset` in
`formats/raw_volume.rs`). The worker unpacks the rest in 4 MiB steps between
requests. A request for a plane more than a quarter of the volume ahead
unpacks all of it with the faster one-shot decoder. A volume in several gzip
members, or whose stored length does not fit its header, is unpacked whole as
before. The checksum is compared at the end, so a file damaged behind its first
planes opens and reports the damage at the next plane chosen.

Headless Chromium on a 4-core cloud machine, `webview` of two runs each; not
measured on a Mac:

| File | Before | After |
| --- | ---: | ---: |
| 256 × 320 × 320 int16, 37 MB (52 MB unpacked) | 342–370 ms | 85–88 ms |
| 90 × 90 × 60 × 400 int16, 276 MB (389 MB unpacked) | 2361–2409 ms | 403–409 ms |

In Node, jumping straight to the middle slice of the first file takes 250 ms
(198 ms when all of it was unpacked on opening). Unpacking the rest in steps
takes 0.29 s and 2.2 s.

## Large multi-frame DICOM by range (2026-12-27)

A local DICOM file of 64 MiB or more with several frames opens from its header
and the frame on screen (`readsInRanges`, `formats/dicom_ranged.rs`). That needs
uncompressed frames, or compressed ones with a Basic or Extended Offset Table;
without a table, with a deflated dataset or with JPEG XL frames the file is read
whole as before.

Standalone site in headless Chromium on a 4-core cloud machine, local file,
fresh page, two runs each. **Not measured on a Mac or in VS Code.**

| File | Whole | By range |
| --- | --- | --- |
| 140 frames of 512 x 512, uncompressed, 73 MB | 143–170 ms | 66–69 ms |
| 950 frames of 512 x 512, uncompressed, 498 MB | 782–785 ms | 65–74 ms |
| 35 frames of 3328 x 2560, JPEG 2000, 297 MB | 1337–1338 ms | 919–948 ms |

A later frame costs one read of its bytes: 19 to 35 ms for the uncompressed
files, and about 1.1 s of decoding for JPEG 2000 either way.

## NPZ archives by range (2026-12-27)

A local NPZ archive of 64 MiB or more with several stored arrays, and any above
2 GB, opens like an `.npy` stack: its directory, the header of each array and
the plane on screen are read (`npzOpensInRanges`, `NumpyDataset::decode_ranged`).
A smaller compressed or sparse archive is still read whole, because the inflated
array is kept for slice changes, and so is one with a single array, which the
fast raw worker views in place.

Standalone site in headless Chromium on a 4-core cloud machine, local file,
fresh page, two runs each, whole read against ranges. **Not measured on a Mac or
in VS Code.**

| Archive | Whole | By range |
| --- | --- | --- |
| Eight 3-megapixel float32 arrays, 100 MB | 205–247 ms | 111–112 ms |
| Two float32 stacks, 500 MB | 795–915 ms | 112–117 ms |
| Two float32 stacks, 3.25 GB | cannot be read | 113–118 ms |

## NumPy dataset navigation (2026-10-11)

NPY/NPZ now feeds the shared dataset selectors. An indexed Rust session retains
source bytes and one inflated member, converts only the requested plane, and
returns native u8/u16 storage where possible. Ordinary C-order 2D float32 NPY
keeps its existing speculative zero-copy path. The compatibility raster API and
its goldens are unchanged.

A synthetic stored NPZ with eight 1024 × 1024 float32 arrays (32 MiB) was opened
five times per build in real VS Code. The first open was discarded from warm
medians. Baseline: cold 387 ms; four warm opens median 153 ms, range 147–190 ms;
warm decode median 26 ms. Current: cold 480 ms; warm median 143 ms, range
120–210 ms; decode 15 ms. Load averages were 4.56 and 7.10 respectively. These
ranges overlap: **no demonstrated end-to-end speedup**, despite less decode work.
The selected plane's 1,048,576 samples matched the baseline exactly, as did the
existing f32, u8 RGB and u16 NPY fixtures. No goldens were recaptured.

Browser tests verify that array/layout/slice selection uses the existing panel,
slice requests transfer zero source bytes, compressed and Fortran data retain
correct values, and the no-worker fallback works. The full numerical suite was
attempted; the external DICOM conformance set lacks the golden for
`dicom-fixture-external-mrt-osg-februar-2023-series-4-and-6-anonymized-dcm`.

## Round 5: the remaining idea list, each tried and measured

The machine was busy throughout (load averages 5–40: Spotlight indexing
and the main VS Code window), so numbers are alternating A/B runs of the
same build pair.

| Idea | Outcome | Commit |
| --- | --- | --- |
| ND2/LIF ranged reads | 395 MB ND2: cold 7494 → 442 ms, warm 2667 → 466 ms (1.1 MB read); 605 MB LIF cold 5926 → 952 ms (5 MB, 19 reads); 138 MB ND2 warm 357 → 296 ms | a6fe9e9 |
| CZI detail tiles on the strip pool | 1/4 level 212 → 162 ms, full resolution 229 → 184 ms (1.4 GB: 379 → 203 ms) | a6fe9e9 |
| Native first paint (a6fe9e9), measured | 25 MP PNG webview work 307–344 → 248 ms, total 552–594 → 517–571 ms; large JPEGs unchanged (already lazy) | — |
| DICOM series: prefetch the next slice | one ~10 ms read saved per step | a6fe9e9 |
| Cold opens | see below; the layer compositor worker now starts after the first image (nl_01_depth.tif warm 221–248 → 208–213 ms) | a6fe9e9 |
| Upload before the settings round trip | rejected: the round trip is ~2 ms (`await-settings` is a phase mark covering everything since load start, not a wait) | — |
| EXR streaming into the ZIP pool | rejected: warm opens got slower (303–412 vs 264–286 ms, three rounds); only 14–29 ms of reading remains when the viewer starts, and copying block ranges on the main thread competes with the arriving chunks. Kept as `target/perf-exp/exr-streaming-rejected.patch` (stream plan, block cutter and its exactness test: 21 files identical) | — |
| Statistics while the source arrives | not built: same limit as EXR streaming (the file has mostly arrived before the viewer starts) and it would duplicate the Rust statistics conventions in the bootstrap | — |

Notes:

- **Ranged reads** are generic: Rust `SparseFile` (scientific_common.rs)
  holds the pieces read so far and a decoder that needs more answers
  `[need-range:OFFSET:LENGTH]`; `ranged-source.ts` reads and retries, keeping
  small pieces per file. A Range request through the VS Code webview costs
  ~8 ms; the pushed whole-file read is faster only for small, page-cached
  files, and ranged wins as soon as the file is large or not cached.
- **Cold opens**: resource timings show the extra ~250–300 ms of a first open
  is VS Code creating the webview (time origin 175–199 ms after the host's
  open, against 23–26 ms warm) plus compiling our bundles (~60 ms). The
  extension itself activates on startup, outside the measured path.
- LIF needs one read per memory block header before the plane (no index in
  the format); 19 reads for the 605 MB file. Reading the XML's block sizes
  instead would need the block order, which the format does not promise.

## Round 4: layered documents, DICOM, EXR, TGA/BMP, scrubbing

The machine was too loaded for a full batched corpus run at the end of this
round (load averages 10–16 from an unrelated VS Code window and Spotlight;
one cold open took 90 s), so these are per-file numbers from the commits,
each measured against the build before it.

| Change | Before | After | Commit |
| --- | --- | --- | --- |
| XCF preview (`eagle.layers_2.xcf`): composite in row bands on nested workers, direct RLE tile reads | ~1300 ms | ~510 ms | a6fe9e9 |
| ORA / KRA editable layers (Node decode): row copies, `copyWithin` default fill | ~480 / ~390 ms | ~420 / ~225 ms | a6fe9e9 |
| Collection burst ending on a warm-worker format | 30 s timeout | 80–950 ms | a6fe9e9 (bug) |
| JPEG XL 7.4 MB read (now pushed, also JXR/JP2/ND2/LIF/SDT) | ~46 ms | ~13 ms | a6fe9e9 |
| PSD 5000² canvas upload (`putImageData` at every size) | ~60 ms | ~20 ms | a6fe9e9 |
| DICOM decode, 79 files (8/16-bit lookup table in Rust) | 2167 ms | 919 ms | a6fe9e9 |
| EXR ZIP on the pool for any channel count and type, warm open: RGB 2736² float / RGBA 1600² / 13-channel render | 641 / 223 / 284 ms | 282 / 132 / 172 ms | a6fe9e9 |
| Same, decode only: half-float RGB 2736² | 193 ms | 104 ms | a6fe9e9 |
| DICOM multi-frame step (50 MB MR study, standalone) | ~60 ms | ~21 ms | a6fe9e9 |
| TGA 75 MB (standalone, warm) | ~165 ms | ~125 ms | a6fe9e9 |
| BMP 75 MB (standalone, warm) | ~300 ms | ~140 ms | a6fe9e9 |
| 16-bit PNG in VS Code: duplicate render beside the native first paint | ~530 ms | 0 | a6fe9e9 (bug) |
| CZI 126 MB z-stack (VS Code, warm): reads one plane's subblocks | 330 ms | 137 ms | a6fe9e9 |
| CZI 505 MB / 1.4 GB JPEG XR mosaics | error (plane too large) | ~200–400 ms standalone, overview + detail on zoom | a6fe9e9 |

Notes:

- **Dataset slider scrubbing** (a6fe9e9) was a responsiveness bug rather
  than a decode cost. Every slider step posted `navigateDataset`, and each
  answer started a file load that either terminated the worker busy with
  the previous plane (the next one then paid a cold boot) or queued behind
  it. The plane the slider was dropped on appeared only after every
  intermediate plane. Now one plane request is in flight at a time and the
  newest position waits. DICOM frames of one file also keep the file in
  the decode worker (`cacheSourceInWorker`, as CZI/ND2/LIF/SDT did). Before
  that, every step re-read the whole file, which in VS Code meant a webview
  resource fetch of the full study.
- **Native first paint was never adopted in VS Code** (a6fe9e9).
  `bootstrapImageFor` compared the bootstrap `<img>`'s DOM-normalized
  `src` (`file+.vscode-resource…`) with the host's `Uri.toString()`
  (`file%2B…`), so PNG/JPEG/WebP/AVIF/ICO always decoded a second time
  beside the painted image. The native-display paths had never run in VS
  Code. They are now covered by a standalone simulation
  (`test/web/native-first-paint.spec.ts`: identical readouts) and adoption
  is one-shot.
- **BMP** (24-bit, sRGB/default headers) is always read directly, also
  behind a native first paint: waiting for Chromium's own `<img>` decode
  of a 75 MB BMP took over a second in VS Code.
- The standalone viewer labelled every BMP/AVIF/ICO as WebP (format taken
  from the `blob:` URL); fixed with the BMP change.
- Dataset steps reported their `[Perf]` total from the original file open;
  they now time from the step.

## Round 3: transport, PSD, layered PNGs (warm, batched corpus)

`target/perf-exp/corpus3.txt` (start of round 3) against
`target/perf-exp/corpus6.txt` (end), same 49 files:

| File | Before | After | Main change |
| --- | --- | --- | --- |
| PSD 152 MB (`eagle_af_5k.psd`) | 790 ms | ~405 ms | pushed source, composite on the strip pool |
| KRA 7.4 MB | 333 ms | ~149 ms | embedded PNGs in Rust (decode 198 → ~55 ms) |
| ORA 6.4 MB | 278 ms | ~153 ms | embedded PNGs in Rust (decode 145 → ~70 ms) |
| PPM 16-bit 150 MB | 575 ms | ~256 ms | pushed source |
| NPZ 100 MB | 738 ms | ~223 ms | pushed source, no main-thread fallback |
| NPY / PFM 100 MB | 373 / 352 ms | ~228 / ~230 ms | pushed source |
| FITS 100 MB | 376 ms | ~293 ms | pushed source |
| TGA 75 MB | 353 ms | ~224 ms | pushed source |
| TIFF float 100 MB (`pred1_f32_none.tif`) | 355 ms | ~259 ms | pushed source (still streamed into the pool) |
| CZI 87 MB | 292 ms | ~222 ms | pushed source |
| HDR 21 MB | 440 ms | ~383 ms | pushed source |
| PGM 50 MB | 203 ms | ~157 ms | pushed source |

Small files (< 2 MB) are unchanged at ~80–110 ms; their time is webview and
bundle startup.

Collection switches (arrow keys through a folder collection; measured with a
temporary next-image command, three rounds over six 44–150 MB files):

| File | Read: fetch → pushed | Switch total: fetch → pushed |
| --- | --- | --- |
| FITS 100 MB | 208–427 → 102–127 ms | 288–561 → 198–236 ms |
| PFM 100 MB | 202–765 → ~100 ms | 277–844 → ~180 ms |
| PPM 16-bit 150 MB | ~300 → 124–148 ms | 389–505 → 217–370 ms |
| EXR 44 MB | 86–147 → 49–67 ms | 206–348 → 177–251 ms |

With the next image prefetched (eac2323) the same switches take ~95–140 ms
(read ~0 ms), except the first one after opening the collection.

## Rounds 1–2: what improved (warm opens unless noted)

| Format / case | Before | After | Main change |
| --- | --- | --- | --- |
| TIFF 8-bit RGB, predictor 2, deflate (`pred2_rgb8_deflate.tif`) | 394 ms | ~190 ms | zune-inflate, strip-pool planes, packed RGB upload |
| TIFF 100 MP float (`pred1_f32_none.tif`) | 1054 ms | ~480 ms | streamed decode into the strip pool while reading |
| TIFF `nl_01_depth.tif` | 329 ms | ~209 ms | streaming + pool |
| TIFF 20480² bounded preview | ~23 s | ~0.67 s | preview decoded on the pool, streamed |
| Tiled JPEG (YCbCr) TIFF 8192² | 5.5 s (geotiff.js) | ~0.8 s | Rust block decode, pool ranges |
| 10000² palette/RGB TIFF via decode worker | 1330 ms | ~744 ms | Rust plane split (453 → 0 ms), linear RGBA texture (upload 302 → 117 ms) |
| Predictor 3 float decode | — | 1.5–1.65x | SIMD prefix sum + plane transpose to LE |
| Deflate strips | — | 1.13–1.39x | zune-inflate one-shot, flate2 fallback |
| Radiance HDR (21 MB) | 591 ms | ~306 ms | GPU render of RGB, scanline ranges on the pool |
| EXR ZIP (workers) | ~95 ms | ~63 ms | block statistics in Rust |
| FITS 100 MB | 449 ms | ~374 ms | byte-swap fast path, vectorized stats (decode 103 → 28 ms) |
| NPY 100 MB | 383 ms | ~339 ms | vectorized stats, fast JS scan (decode 78 → 15 ms) |
| PPM 16-bit | — | decode 309 → 39 ms | vectorized stats |
| ORA (and anything opened after a layered file) | 2008 ms | ~254 ms | layered decode worker was never started |
| XCF (Node, decode only) | 1548 ms | ~1158 ms | dead composite removed, allocation-free hue/sat |
| JPEG XL lossless 640×480 | ~247 ms (4 files) | ~242 ms | jxl-rs 0.7 (marginal, kept for upstream fixes) |

Commits (oldest first): 1f762cf (codecs, strip pool, packed RGB upload),
2d98ed2 (TIFF streaming), 1ce9ea5 (HDR/FITS/NPY/PPM/EXR), 842fa80 (bounded
previews, tiled JPEG, Rust planes, wide RGB textures), 02d3586 (layered
documents), 519d6c3 (jxl-rs 0.7), 99aec9c (pushed sources), eac2323
(collection push and prefetch), 6067735 (PSD composite pool), b71ec83
(layered PNGs in Rust). Each has its own regression
test (`test:strip-pool-planes`, `test:exr-zip-pool`, `test:hdr-pool`,
`test:tiff-preview-pool`, `test:tiff-jpeg-tiled`, `test:tiff-stream-decode`,
`test:decode-worker-return-source`, `test:tiff-result-planes`, the
`webgl2-float-renderer-packed` Playwright spec, `test:source-push`,
`test:decode-worker-boot-race`, `test:psd-composite-pool`,
`test:png-rgba8`, `test:pushed-source`).

### How the pushed source works (99aec9c, eac2323)

For local files of 1 MB or more in formats the bootstrap reads whole, the
host reads the source with Node right after writing the page's HTML and
posts 8 MB `sourceChunk` messages tagged with the page token
(`src/imagePreview/source-push.ts`). The bootstrap assembles them into one
buffer, which large TIFFs also stream from. Without a chunk for 5 s it
requests again (`sourceRequest` with its token and the first missing
byte); after three tries or an error chunk it fetches the resource URI as
before. Remote and browser hosts keep fetching. The webview channel then
runs at ~1 GB/s instead of ~520 MB/s.

Lost chunks (fixed): VS Code holds messages for a loading page until its
`load` event or 200 ms after writing the HTML, whichever comes first, and
the head stylesheets hold back the bootstrap script past that, so chunks
pushed early could reach a page with no listener and vanish (reproduced:
1 of 40 PSD opens beside a live viewer read for 5.2 s, then re-requested
from byte 0). The page's first `<head>` script is now an inbox
(`shared/viewer-inbox.ts`) that keeps every message in order; the bootstrap
claims its chunks from it and the viewer takes the rest when it listens.
The previous workaround, pushing only on the bootstrap's request, started
the push ~40 ms later; the early push opens as fast or faster (warm, same
session: PPM 150 MB 283 -> 260 ms, NPY 100 MB 243 -> 203, TIFF 29 MB 218
-> 208, PSD 152 MB 365 -> 366), with no re-request in 120 opens.
`test:viewer-inbox` covers the ordering.

Collection switches use the same host side. `switchToImage` carries an offer
(token and size); `media/modules/pushed-source.ts` requests it only when a
processor reads the source (`DecodeWorkerClient.fetchArrayBuffer`), so an
image served from the viewer's cache costs no read, and every newer switch
or aborted load cancels the request in flight. After each switch the host
also offers the next image in the direction of travel (≤ 256 MB, with size
and mtime, `prefetchSource`); the viewer requests it once the current image
has loaded, and a switch to that unchanged file uses it. Only one request
may run at a time, since each replaces the host's previous push; the module
keeps a prefetch claimed by a switch apart from the next offer, which
arrives before the switch reads its source.

## Tried and rejected (do not repeat without a new angle)

- **wasm-opt -O3/-O4**: no speed change, only −9 % size.
- **png 0.18, zune-png**: no gain on 16-bit PNG; serial inflate dominates
  (zune-png retried in round 4: ~15 % on the inflate at best).
- **zlib-rs**: same speed as zune-inflate, +39 KB.
- **JIT warm-up of workers**: halves the first decode in Node, no effect in
  the VS Code webview.
- **6 instead of 8 pool workers**: no gain.
- **Specialized Rust plane split variants**: slower than the generic one.
- **PSD composite outside ag-psd**: tried twice, in Rust and as a tight
  byte-exact JavaScript PackBits decoder (it must reproduce ag-psd quirks: the
  output position runs on across rows, white-matte removal with global alpha).
  Both run at ~270 ms against ag-psd's ~255 ms. Strided 4-channel byte writes
  over 100 MB dominate. Only parallel decoding would help (see below).
- **Exact fmod removal in XCF hue/saturation**: bit-exact but no measurable
  change. The XCF cost is 9 GIMP filters × 2.56 M pixels at ~13 ns per call.
- **Pushing the source later** (after the viewer asks for initial data):
  the bundle loads faster but the data then arrives later; same totals. The
  webview channel is the bottleneck either way.
- **One posted buffer instead of 8 MB chunks**: same speed for 100 MB, slower
  for 150 MB, and no streaming. 2 and 32 MB chunks: no difference.
- **Per-format settings for the bootstrap's `computeStats`** (NPY after a
  gamma-mode file): no measurable change.
- **Faster JS finite min/max** (4 accumulators, poisoned-sum finiteness):
  60 → 44–51 ms per 25 M floats in Node; the scan is near memory-bound in
  JS. WASM SIMD would first copy 100 MB in. Not worth it alone.
- **Lazy pixel readback for 8-bit PNG** like large JPEGs: would save
  ~300 ms of `getImageData` for a 25 MP PNG (visible is already ~110 ms),
  but the measurement source never materializes a lazy image (large JPEGs
  already have no measurement source), so it would regress measurements.
  A worker-side `createImageBitmap` + `OffscreenCanvas` readback keeps the
  data but needs proof that alpha PNGs read back identically.

- **HDR as RGBE expanded in the shader** (idea 1 of round 3): GLSL does not
  promise a correctly rounded `mantissa × scale` (the driver may fuse or
  reorder), so bit-exactness against the CPU decode cannot be guaranteed.
  Shelved unless displayed values may differ in the last ulp.
- **A faster tga-js-style byte loop** for TGA: ~48 ms; whole-word reads via
  `DataView` reach ~30 ms, where the 100 MB output's first-touch page faults
  (~10 ms) are a large share.

## Where the remaining time goes

From `target/perf-exp/corpus6.txt`:

- **Small files (< 2 MB): ~80–110 ms**, nearly all webview creation and
  bundle start (HTML set → iframe navigation ~25 ms → inline scripts
  ~30–45 ms → main bundle `initialize()` ~60 ms). Little left to gain.
- **Large raw arrays (100 MB NPY/PFM/FITS): ~230–290 ms.** The read is now
  ~1 GB/s; statistics (~45–60 ms, serial JS or Rust after the read) and the
  float texture upload (~30–40 ms) remain.
- **XCF: ~510 ms** (was ~1.3 s): the banded composite on 8 workers; the
  per-band work is still JavaScript GIMP adjustments and blending.
- **BMP 75 MB: ~140 ms** in the standalone viewer (direct row read,
  also in VS Code).
- **HDR 21 MB: ~380 ms**: decoding is ~100 ms on the pool; uploading
  5120² × RGB float (314 MB) takes ~125 ms and cannot shrink without
  changing the displayed precision.
- **Very large TIFFs** (`nl_01_depth_x2.tif`, 10240² float): pool decode
  ~155 ms, assembly ~50 ms, upload ~125 ms: proportional to the data.
- **16-bit PNG: ~430 ms** total, visible at ~70 ms (progressive native first).
- **NPZ/decode-worker latency**: the decode request sometimes waits 20–150 ms
  in the worker's queue (`xp-post-to-recv`); seen only under memory
  pressure, also before this work.
- **Third visit in a collection**: cycling six 100 MB files, the third visit
  of NPY/PPM decodes in ~330/190 ms instead of ~60 ms (the JS scan itself,
  in the worker), with fetch and push alike. Node repeats it in 57–73 ms;
  likely memory pressure from the viewer's cached decodes (several 100 MB
  images) on this swapping machine.

## Ideas with potential, roughly by expected value

1. **HDR as RGBE on the GPU** (shelved in round 4, see rejected: exactness
   cannot be guaranteed in GLSL): a 5120² HDR decodes to 314 MB of RGB float
   whose upload alone takes ~125 ms. Uploading the RLE-decoded RGBE bytes
   (4 bytes per pixel) and expanding them in the shader would cut upload and
   pool output to a third. The decoder computes `mantissa × scale[e]` with
   `scale[e] = 2^(e−128) / 255` in f32 (`formats/hdr.rs`), so the shader must
   use the same 256-entry table from the CPU and one f32 multiply, and the
   result must be checked bit for bit against the CPU decode (GLSL does not
   promise correctly rounded arithmetic). The CPU float raster (stats,
   histogram, inspection, measurements) would then be derived lazily — a
   larger change to the HDR processor.
2. **Wide single-channel images** (> MAX_TEXTURE_SIZE): the linear texture
   layout from 842fa80 generalizes to one-channel data.
3. **Cold opens** (mostly outside our control, see round 5): smaller main
   bundle (628 KB) or deferring more of it would trim the ~60 ms compile.
4. **LIF block walk**: if a corpus shows the XML lists memory blocks in file
   order, their sizes would give every block offset in one read.

## Practical notes for the next session

- Build: `export PATH=$HOME/.cargo/bin:/opt/homebrew/bin:$HOME/.nvm/versions/node/v24.19.0/bin:$PATH`;
  `npm run compile` rebuilds all three WASM modules (wasm-pack is now the arm64
  Homebrew build). `npm run compile:quick` for TS-only changes.
- Single-file trace: `ONLY=<file> ITER=4 node scripts/benchmark-vscode.mjs`
  (set `DETAILED_PERF_TRACING = true` in `media/modules/perf-trace.ts` for
  phase details, never commit it). `BENCH_DIR=<dir>` for other folders.
  `KEEP_TEMP=1` keeps the run's VS Code profile and logs (deleted otherwise;
  they used to pile up at 20–140 MB each).
- Whole corpus: `caffeinate -d -i env BATCH=7 ITER=3 node
  scripts/benchmark-vscode.mjs` (a fresh window per 7 files). One long
  window gets throttled after a few minutes (visible ~700 ms / ~1.7 s on
  every file, even 0.1 MB WebPs) and its numbers are worthless.
- Verifying a pushed source: temporarily hash the assembled buffer in the
  bootstrap and print it in the `[Perf]` label; compare with a Node hash of
  the file.
- Benchmarking collection switches: nothing triggers a switch from outside
  the webview, so temporarily register a command calling
  `activePreview.toggleToNextImage()` (never commit it) and drive it with a
  runner like `target/perf-exp/runner-switch.cjs` (opens a collection with
  `browseAndAddToCollection`, then steps through it and prints each
  switch's new `[Perf]` lines).
- Node profiling of JS decoders: `node --cpu-prof` on a small driver script
  importing `out/media/modules/*.js`. Unstripped WASM with symbols is in
  `wasm/*/pkg/*_bg.wasm` after a build.
- Browser-only timing without VS Code (useful when VS Code itself is the
  noise): a throwaway Playwright spec under `target/perf-exp/webspec/` that
  opens a file through `#web-file-input` and collects `[Perf]` console
  lines, with `web/playwright.config.ts` reused (`open-one.spec.ts`,
  `dicom-steps.spec.ts`). Use Node 24 first on `PATH`; Homebrew's newer
  Node breaks Playwright's config loader.
- Scientific conformance has two DICOM cases without goldens ("MRT OSG
  Februar 2023 …"); they are pre-existing and fail `test:rust-scientific`
  independently of this work.
