# pure_jpegli (vendored)

The pure-Rust lossless JPEG codec (ITU-T T.81 process 14) published as
[`pure_jpegli`](https://crates.io/crates/pure_jpegli) 2.1.0, from
[jpfielding/dicos.rs](https://github.com/jpfielding/dicos.rs). Licensed
MIT OR Apache-2.0, as declared in `Cargo.toml`. The root `Cargo.toml` replaces
the crates.io package with this copy through `[patch.crates-io]`, so the
dependency in `crates/image-decoders/Cargo.toml` is unchanged.

## Why it is vendored

Predictors 5, 6 and 7 halve a difference. T.81 Table H.1 (and libjpeg)
compute that with an arithmetic right shift, which rounds a negative
difference down; the published crate wrote `/ 2`, which rounds toward zero.
Every pixel with a negative odd difference came out one too high, and because
lossless JPEG predicts each sample from its decoded neighbours, the error
spread across the image. The viewer therefore refused predictors 5 and 6
outright. 2.1.0 is the latest release, so the fix has to live here.

## Changes from upstream

In `src/scan.rs`:

1. `predict` uses `>> 1` for selection values 5, 6 and 7 (7 adds two
   non-negative samples, so it was already correct; it is written the same way
   for consistency with the standard).
2. A unit test, `predictors_5_and_6_shift_negative_differences_down`.
3. `decode_scan_interleaved` decodes one scan of several components sampled
   1x1, each with its own Huffman table and predictor rows (T.81 H.1.1);
   `decode_scan` calls it with one component.

In `src/decode.rs` and `src/lib.rs`: the marker parse moved into
`parse_headers`, and a new public `decode_interleaved` returns frames of 1 to
4 components coded in one interleaved scan, pixel-interleaved in frame
component order, as DICOM lossless RGB (and colour lossless `.jpg`) store
them. `decode` still refuses colour frames. Its test,
`interleaved_colour_frames_decode_in_frame_order`, encodes with a test-side
interleaved encoder whose scan order is the reverse of the frame order.
Upstream decodes greyscale frames only.

`Cargo.toml` is the normalized crates.io manifest without the integration
tests and their `proptest` dev-dependency, which are not copied. The crate's
own unit tests run with `cargo test -p pure_jpegli`.

`test-samples/scientific/synthetic-ct-jpeglossless-predictor6.dcm` (encoded by
libjpeg-turbo) now decodes to exactly the samples of its uncompressed twin.

## Updating

If upstream releases a version with the same rounding, delete this directory,
the `[patch.crates-io]` entry and the `pure_jpegli` exclusions in the
`lint:rust` scripts, then rerun `npm run test:committed`. Until then, apply any
upstream update here and keep the change above.
