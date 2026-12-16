# dicom-toolkit-jpeg2000 (vendored)

The pure-Rust JPEG 2000 decoder published as
[`dicom-toolkit-jpeg2000`](https://crates.io/crates/dicom-toolkit-jpeg2000)
0.5.0, from [knopkem/dicom-toolkit-rs](https://github.com/knopkem/dicom-toolkit-rs).
Licensed MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`). The root
`Cargo.toml` replaces the crates.io package with this copy through
`[patch.crates-io]`, so the dependency in `crates/image-decoders/Cargo.toml`
is unchanged.

## Why it is vendored

Tier-1 (EBCOT) entropy decoding of the code blocks is about 90% of a JPEG 2000
decode, and the code blocks are independent of each other, but the crate
decodes them one after the other on one thread. A 5120x5120 16-bit lossless
`.jp2` took 2.4 s in the webview. The viewer now decodes the code blocks in
shares across its worker pool and finishes the image once, and that needs an
entry point the published crate does not have.

## Changes from upstream

- `src/j2c/decode.rs`: a `CodeBlockSplit` on `TileDecodeContext`. `Whole` is
  the unchanged path. `Collect` decodes only the code blocks whose position in
  decoding order is congruent to `part` modulo `parts`, writes their
  dequantized coefficients into one contiguous buffer, block after block, and
  stops after tier 1. `Fill` copies every block back from the collected shares
  in place of decoding it, then runs the unchanged IDWT, colour transform and
  store. The arithmetic that produces each coefficient is the same in all
  three modes, so `Fill` yields exactly the samples of `Whole`; any mismatch
  between the shares and the codestream fails with `CodeBlockPartMismatch`.
  A `Collect` share allocates neither the image-sized sample planes nor the
  sub-band coefficient storage (`build::build`'s `allocate_coefficients`),
  since it writes only its own buffer; and `Fill` frees the collected shares
  once every block is back, before the IDWT allocates. A share of a
  26-megapixel image peaked at 243 MB of WASM heap before, 43 MB after.
- `src/lib.rs`: `Image::decode_code_block_part` and
  `Image::decode_native_from_parts`; `decode_native` shares its conversion
  code with the latter.
- `src/error.rs`: the `CodeBlockPartMismatch` variant; `src/j2c/mod.rs`
  re-exports `CodeBlockSplit` within the crate.
- `Cargo.toml`: the normalized crates.io manifest without the dev-dependencies
  on the other dicom-toolkit crates (the published package has no tests
  that use them), and without `openjph-htj2k` among the default features.
- `src/lib.rs`, `src/j2c/mod.rs`, `src/jp2/mod.rs`, `src/openjph_htj2k.rs`:
  decoding no longer routes HTJ2K codestreams to `openjph-core` 0.1.0, under
  any feature set (the workspace's `--all-features` CI build turns the
  feature on). That decoder never undoes the reversible or irreversible
  colour transform (a colour image comes out as Y/Cb/Cr) and reconstructs
  irreversible multi-level streams incorrectly. The crate's own HT block
  decoder is exact on lossless streams, colour included, and within a few
  codes of OpenJPEG on lossy ones, and it gives HTJ2K code-block shares too.
  The feature now only selects OpenJPH for encoding, which the viewer does
  not use. Test: `htj2k_colour_codestreams_decode_exactly` in
  `crates/image-decoders/tests/public_api.rs`.
- `src/j2c/mod.rs`: a bare codestream with five or more components gets no
  assumed colour space (`ColorSpace::Unknown`, one channel per component).
  Upstream assumed sRGB for every bare codestream of three or more
  components and then refused five or more with `TooManyChannels`, which
  failed OpenEXR HTJ2K chunks of five or more channels. Test:
  `htj2k_chunks_decode_like_their_uncompressed_twins` in
  `crates/image-decoders/src/formats/exr_zstd.rs`.
- `src/j2c/bitplane.rs`: `add_reconstruction_midpoints`. A code block whose
  coding passes stop above its last bit-plane is reconstructed at the
  midpoint (T.800 E.1.1.2, r = 1/2), as OpenJPEG and Kakadu do; upstream
  reconstructed at the floor. OpenJPEG 2.0 (GDCM) drops trailing passes whose
  midpoint already gives the exact samples, so pydicom's
  `MR_small_jp2klossless.dcm` and `693_J2KI.dcm` came out off by one or more
  without it. Blocks with every pass are untouched. Test:
  `midpoint_tests::truncated_blocks_reconstruct_at_the_midpoint`.

`crates/image-decoders/tests/public_api.rs`
(`jpeg2000_code_block_shares_match_whole_decode`) checks that shares finish to
the whole decode's samples for the committed samples.

## Updating

Apply an upstream update here and keep the changes above. If upstream gains a
parallel or split tier-1 API, switch to it and delete this directory, the
`[patch.crates-io]` entry and the `dicom-toolkit-jpeg2000` exclusions in the
`lint:rust` scripts, then rerun `npm run test:committed`.
