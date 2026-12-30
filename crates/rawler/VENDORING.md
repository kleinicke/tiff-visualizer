# rawler (vendored)

A decoder for camera raw photos, vendored from version 0.8.0 on
[crates.io](https://crates.io/crates/rawler), part of
[dnglab](https://github.com/dnglab/dnglab). Licensed LGPL-2.1; `LICENSE` is the
upstream file, unchanged.

## Why it is vendored rather than depended on

The published crate does not run on `wasm32-unknown-unknown`: it needs a source
of randomness it never uses, and reading a Canon CR3 file panics when it asks
for the time. Its build script also embeds a lens database of no use here.

## Changes from upstream

1. **`Cargo.toml`** is trimmed: no build script, binaries, benches or developer
   features, and `uuid` without `v4`, which needs randomness.
2. **`data/cameras.toml`** is what the build script wrote: every file of the
   upstream `data/cameras` in one. `src/decoders/mod.rs` includes it directly.
3. **`src/lens.rs`** has an empty lens database. Lens names are not shown, and its test
   expects none.
4. **`src/decompressors/crx/decoder.rs`** no longer measures its own time.
5. **`src/decompressors/ljpeg`** reads files with restart markers, as Samsung
   phones write them. They came out as noise.
6. **`src/decoders/cr2.rs`** sets the black level of Canon's small raw photos to
   0. The camera subtracted it already, and a second time tinted them green.
7. **`src/formats/tiff`** compares a tag's length with the file before it
   reserves memory. Some phones write tags that claim gigabytes.
8. Removed: `src/bin`, `src/devtools/rawdb.rs`, tests, benches and test data,
   and the log output of the unit tests, which needs another crate.

## The license and replacing the library

Everything that uses this crate is in one WebAssembly module,
`media/wasm/raw-wasm.wasm`, built from `wasm/raw-decoder`. No other module
contains any of it. To use a changed version, edit the files here and run
`npm run build:wasm:raw`, then exchange that one file in the installed extension.

## Updating

Download the crate from crates.io, copy `src` and `LICENSE`, apply the changes
above and join the camera files again. The crate is excluded from Clippy and
formatting to keep it comparable with upstream. Then run `cargo test -p raw-wasm`
and `npm run build:wasm:raw`, and open photos of several cameras.
