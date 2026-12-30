#!/usr/bin/env bash
# The decoder modules with overflow checks, for tests only: in the browser sizes
# have 32 bits, and a multiplication that wraps there passes unnoticed in the
# release build and in native tests. Writes to target/wasm-checked/.
#
#   npm run build:wasm:checked && node test/malformed-inputs-test.mjs --modules target/wasm-checked
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/target/wasm-checked"
mkdir -p "$out"
export RUSTFLAGS="-C target-feature=+simd128"
export CARGO_PROFILE_RELEASE_OVERFLOW_CHECKS=true
export CARGO_TARGET_DIR="$PWD/target/wasm-checked-build"
build() { # crate, bindings name, module name, wasm-pack arguments
	(cd "wasm/$1" && wasm-pack build --target web --release --out-dir "$out/pkg-$3" --out-name "$2" "${@:4}")
	cp "$out/pkg-$3/$2.js" "$out/$3-wasm.js"
	cp "$out/pkg-$3/${2}_bg.wasm" "$out/$3-wasm.wasm"
}
build tiff-decoder tiff_wasm tiff
build tiff-decoder tiff_wasm codec --features heavy-codecs
build jxl-decoder jxl_wasm jxl
build raw-decoder raw_wasm raw
