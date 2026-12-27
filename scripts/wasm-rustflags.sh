#!/bin/sh
# Prints the RUSTFLAGS of the WASM builds. Local paths are mapped to fixed ones,
# so that every computer builds the committed files from the same sources: the
# folder of Cargo, and the standard library's sources, which rustc names by
# their local path when the `rust-src` component is installed.
sources="$(rustc --print sysroot)/lib/rustlib/src/rust"
commit="$(rustc -vV | sed -n 's/^commit-hash: //p')"
echo "-C target-feature=+simd128 --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$sources=/rustc/$commit"
