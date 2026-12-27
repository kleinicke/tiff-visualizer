# pure_jpegls (vendored)

The pure-Rust JPEG-LS codec (ITU-T T.87) published as
[`pure_jpegls`](https://crates.io/crates/pure_jpegls) 2.1.0, from
[jpfielding/dicos.rs](https://github.com/jpfielding/dicos.rs). Licensed
MIT OR Apache-2.0, as declared in `Cargo.toml`. The root `Cargo.toml` replaces
the crates.io package with this copy through `[patch.crates-io]`, so the
dependency in `crates/image-decoders/Cargo.toml` is unchanged.

## Why it is vendored

The published crate decodes greyscale and planar colour (ILV 0, one scan per
component) only. DICOM JPEG-LS colour from DCMTK, GDCM and CharLS is usually
line-interleaved (ILV 1) or sample-interleaved (ILV 2), so those frames failed
to open. 2.1.0 is the latest release, so the decoding has to live here.

## Changes from upstream

`src/decode.rs`:

1. `read_sos` reads scans of up to four components (each with mapping
   selector 0), checks the segment length against Ns, and accepts ILV 1 and 2
   for multi-component scans. A single-component scan must still be ILV 0.
2. `decode_image` sends a scan that holds every component to the new
   `decode_scan_interleaved`, which writes the same planar output as ILV 0.
   By line, each component's line is decoded in turn with its own previous
   line and run index and the shared context statistics. By sample, a pixel
   enters run mode only when every component is flat, the run continues while
   all components match, and the interrupting pixel codes each component in
   run context 0 against the sample above (CharLS's reading of T.87).
3. The line loop of `decode_scan_t87` moved into `decode_line` and the
   regular-mode sample into `decode_regular`, so both scan kinds share them.
4. Tests: `interleaved_scans_match_charls` (CharLS 2.x streams, ILV 1 and 2,
   lossless and NEAR 2), and `sos_component_count_is_validated_against_the_frame`
   now expects InvalidData for an Ns that disagrees with the segment length.

`src/run_mode.rs`: `decode_run_length` (the run-length reader, public to the
crate) and `decode_run_interruption_sample` for sample-interleaved runs.

`Cargo.toml` is the normalized crates.io manifest without the integration
tests and their `proptest` dev-dependency, which are not copied. The crate's
unit tests run with `cargo test -p pure_jpegls`.

Checked against CharLS (through pyjpegls) on 126 streams: 1x1 to 64x200,
8, 10, 12 and 16 bits, random, smooth and nearly flat images, ILV 0/1/2,
NEAR 0 and 2; every sample matched.

## Updating

If upstream adds interleaved decoding, delete this directory, the
`[patch.crates-io]` entry and the `pure_jpegls` exclusions in the `lint:rust`
scripts, then rerun `npm run test:committed`.
