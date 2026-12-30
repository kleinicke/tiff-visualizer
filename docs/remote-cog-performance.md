# Remote COG loading

The remote reader was implemented independently; no code from the Source
Cooperative viewer was incorporated.

Rust interprets every directory. `RangedTiff` (`media/modules/ranged-tiff.ts`)
only moves bytes: it reads the page directories, the tag values stored outside
them, and the parts of the tile-offset and byte-count arrays that a view needs.
For a page or a region, Rust (`remote_tiff_page_head`) writes the header of a
small standalone TIFF whose block index lists only the requested blocks. The
blocks are appended to it, and the decoders that open local files decode the
result. Remote and local files therefore show the same samples for every
compression, photometric interpretation and sample type. geotiff.js is loaded
only if the Rust decoder refuses a page.

Neighbouring blocks are read in one request (gaps up to 4 KiB, at most 4 MiB per
request). A request that fails with 429, 5xx or a dropped connection is repeated
up to three times.

Range requests bypass the browser HTTP cache and use a bounded 16 MiB memory
cache for directory/index chunks. Tile downloads run with up to 16 concurrent
requests, reduced for larger blocks; the strip workers decompress them.
Retained original sample planes support both redraws and the color picker.
Supported scalar tiles use the existing GPU renderer and are copied into the
persistent overview or retained 2D detail canvases. Colormaps use the CPU path.
Local and remote range readers share the directory cache. The local preview threshold remains 130 MP.

An image whose smallest level is still too large to read at once gets its
automatic display range from about nine blocks spread over it. They are requested
beside the first block, which waits for them, and are painted later without
another request. Large blocks reduce their number, to 16 million samples in all.

Measured in Chromium in December 2026 with three Sentinel-2 bands (10980 x 10980,
1024-pixel tiles, overviews cut off) from a server with a 100 ms round trip and
10 MB/s per connection, medians of three:

| Scene | First pixels, one block | First pixels, nine blocks | All tiles | Range, one block | Range, nine blocks | Range of the whole image |
| --- | --- | --- | --- | --- | --- | --- |
| Large clouds | 1.25 s | 1.56 s | 11.3 / 11.2 s | 54 to 6484 | 1 to 18920 | 1 to 18920 |
| Half empty | 1.14 s | 1.34 s | 9.1 / 9.0 s | 63 to 12864 | 1 to 17208 | 1 to 17240 |
| Small clouds | 1.26 s | 1.63 s | 11.6 / 11.6 s | 88 to 15120 | 1 to 17784 | 1 to 17816 |

## Measurement, September 2026

Sample: `data.source.coop/luddaludwig/potential-agc-combustion-ssp585-v0/AGC_final.tif`
(21.4 GB, 463832 × 111320 pixels). Its smallest stored overview still contains
50.4 million pixels, spread over 203 tiles. The original URL returned HTTP 404
when checked on 30 December 2026. The measurements below are historical.

The directory now opens with one 16 KiB range request instead of fetching about
3.2 MB of index metadata. This is directory traffic, not total image traffic.

Real VS Code measurements opened the URL and waited for all 203 overview tiles
to commit. Each session had three opens; the first was discarded from warm
results. Wall time includes the URL-opening command and completion polling.

| Build | First session open | Two warm opens |
| --- | --- | --- |
| Before | 63.8 s | 55.8–59.2 s |
| After | 13.9 s | 7.3–10.3 s |

These are diagnostic observations, not a controlled speedup ratio: load average
was about 13 before and 9 after, above the performance-method threshold. Network
and cache state also vary. The unrelated browser viewer was not timed in this
same experiment. `[Perf]` for remote files reports initial setup; `[Refine]`
reports tile completion, so setup alone must not be presented as image load time.

## Website URL opens, December 2026

For a TIFF suffix the website requests the first 16 KiB while identifying the
file. It gives the decoder that block once, only when Content-Range and the body
length confirm the requested interval and the file size. Hidden or inconsistent
range metadata forces a fresh read. When the server returns the whole image
with HTTP 200, the website and VS Code URL command keep that response for the
download. The VS Code command keeps cancellation connected to the original
request. Standalone format checks still read only a bounded prefix.

Both local and remote TIFF readers group adjacent missing directory blocks
into reads of up to 256 KiB. They still cache 16 KiB blocks independently.
A contiguous 1 MiB plus 57 byte description took five requests, down from 65.
A pixel range within a completed block gets an independent copy. Opening the
40,000 × 40,000 COG over loopback transferred 68,296 bytes in two requests
through the initial view. Zooming and panning can request more data.

The following Chromium comparison alternated baseline `d8cb03fb` and the
updated website on the same fixtures. Playwright delayed each image response
by 40 ms. Service workers were blocked. Times run from navigation through two
animation frames after the viewer marked the image ready. The first navigation
used a fresh browser context for each build and sample. Warm times are medians
of seven more navigations. Every pair had matching canvas hashes.

| Sample | Requests before → after | First open (ms) | Warm (ms) |
| --- | --- | --- | --- |
| `deflate_pred3_f32.tif` | 3 → 1 | 754 → 653 | 597 → 527 |
| `ccitt_tiled_g4.tif` | 3 → 1 | 721 → 634 | 614 → 551 |
| `house.tif` (uncompressed) | 4 → 3 | 385 → 334 | 259 → 226 |
| `gray8_gama1.png` (HTTP 200) | 2 → 1 | 660 → 604 | 554 → 512 |
| `multipage_description_only.tif` (HTTP 200) | 2 → 1 | 682 → 673 | 564 → 524 |

The machine was busy (one-minute load average 13.73). Treat timings as
diagnostic. The repeatable benefit is fewer serial requests. Actual savings
depend on latency and the bytes already in the directory block. These results
do not establish a codec speedup or predict local IDE loading times.

## Correctness checks

- Every page and three regions of each TIFF in `test-samples` are read by range
  and compared with the decode of the complete file: samples, tags, placement and
  page kinds (`test:remote-tiff-source`).
- `test/web/remote-tiff.spec.ts` opens one file per codec and colour layout from
  a URL and from disk and compares the measurements and the rendered picture.
- Synthetic million-entry indices verify that opening does not fetch whole
  arrays; cancellation and HTTP range requirements have regression coverage.
- 80 core-supported TIFF fixtures produced identical samples with the previous
  and updated WASM builds. External-codec fixtures were excluded from that
  core-only comparison.
- Browser comparison checks every RGBA byte for a scalar GPU tile against CPU
  output, plus original picker values and CPU fallback.
- The browser test serves a sparse TIFF locally over HTTP ranges. It checks
  that all 40 tiles of a 41.9-megapixel overview appear, with less than 1 MiB
  transferred for its metadata and compressed pixels. Set `TIFF_REMOTE_SAMPLE`
  to the URL of a large tiled TIFF with overviews to exercise a live server.

Servers must support HTTP byte ranges. The website also needs CORS access; in
VS Code desktop the extension reads the ranges itself when a server refuses the
viewer. This change
cannot make a TIFF with no useful overviews cheap to decode at a distant zoom;
the compressed source blocks still determine how much data must be fetched.

## Navigation and redraw

Range requests use a shared queue rather than fixed request lanes. A free slot
takes useful work immediately, queued cancelled requests are removed, and
index/header reads have priority. Viewport changes can start their replacement
stream before obsolete decoding finishes. Tile selection remains center-first.

The complete loaded overview stays in its own canvas, under the bounded detail
cache. Panning moves these canvases together, so already-loaded coarse pixels
remain available while new detail is fetched. The experimental viewport-sized
GPU scene was removed after a navigation regression: it stopped painting the
persistent overview, making coarse coverage depend on the new renderer. Faster
normalization changes did not justify that regression or the added texture cache.

A browser regression uses a synthetic COG with a 50 MP lowest overview, waits
for that overview, then blocks every new image request. It zooms and pans across
several positions, checks actual screenshot pixels for visible image content,
and verifies that the underlying overview remains populated throughout.

Scientific multiband TIFFs retain Single band and RGB bands views. Red, green,
and blue can each select any declared data band; original samples remain
available for picking. Band and display changes redraw from cached samples;
cache misses can still require reads. Invalid vendor ExtraSamples values keep
the legacy interpretation instead of falsely declaring a scientific band stack.

Local detail still uses the region-rendering path and generated intermediate resolutions.
