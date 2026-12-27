#!/usr/bin/env node
/**
 * Remove the `name` custom section from a wasm module, in place.
 *
 * wasm-pack leaves it in the release build: 261 KiB of tiff-wasm.wasm and
 * 88 KiB of jxl-wasm.wasm — around 7% of each — is Rust symbol names that
 * nothing reads at runtime. `wasm-opt --strip-debug` would also do it, but
 * that means depending on the binaryen toolchain at build time, which
 * wasm/tiff-decoder's Cargo.toml deliberately avoids. Deleting one custom
 * section is a small enough job to do here instead.
 *
 * Only `name` is removed. `target_features` stays — engines read it to
 * validate the SIMD the module was built with.
 *
 * What is lost: a wasm trap or panic reported to the console shows numeric
 * function indices rather than Rust names. Panic MESSAGES are unaffected —
 * those are strings in the data section. Set TIFF_WASM_KEEP_NAMES=1 to keep
 * the section while debugging one.
 *
 * The bindings beside a module are finished here too, see `finishBindings`.
 *
 * Usage: node scripts/strip-wasm-names.mjs FILE...
 */

import fs from 'node:fs';

/** Read a LEB128 unsigned integer, returning the value and the next offset. */
function readVarUint(bytes, offset) {
	let value = 0;
	let shift = 0;
	let byte;
	do {
		byte = bytes[offset++];
		value += (byte & 0x7f) * 2 ** shift;
		shift += 7;
	} while (byte & 0x80);
	return [value, offset];
}

/** The byte ranges of every top-level section, in order. */
function sections(bytes) {
	const found = [];
	let offset = 8; // magic + version
	while (offset < bytes.length) {
		const sectionStart = offset;
		const id = bytes[offset++];
		const [size, bodyStart] = readVarUint(bytes, offset);
		found.push({ id, sectionStart, bodyStart, end: bodyStart + size });
		offset = bodyStart + size;
	}
	return found;
}

export function stripNameSection(bytes) {
	const keep = [];
	let previousEnd = 0;
	for (const section of sections(bytes)) {
		if (section.id !== 0) { continue; }
		const [nameLength, nameStart] = readVarUint(bytes, section.bodyStart);
		if (bytes.toString('latin1', nameStart, nameStart + nameLength) !== 'name') { continue; }
		keep.push(bytes.subarray(previousEnd, section.sectionStart));
		previousEnd = section.end;
	}
	if (previousEnd === 0) { return null; }
	keep.push(bytes.subarray(previousEnd));
	return Buffer.concat(keep);
}

/**
 * wasm-bindgen can replace a module's instance (`schedule_reinit`), and objects
 * of the old one then throw instead of reading the new one's memory. Two gaps
 * are closed here: `free()` does not check, and would free whatever is at the
 * old address in the new memory; and the replacement waits for the next call,
 * whose arguments are by then already copied into the old memory, so
 * `reset_instance` does it at once. That also leaves a crashed instance alone.
 */
export function finishBindings(source) {
	if (!source.includes('export function reset_instance()')) { return source; }
	const classes = source.match(/^    free\(\) \{$/gm)?.length ?? 0;
	let frees = 0;
	let resets = 0;
	const finished = source
		.replace(/^( +)(__wbg_call_guard\(\);\n +)(wasm\.__wbg_\w+_free\(ptr, 0\);)$/gm, (_, indent, guard, free) => {
			frees += 1;
			return `${indent}${guard}if (this.__wbg_inst === __wbg_instance_id) ${free}`;
		})
		.replace(/^(export function reset_instance\(\) \{\n)[^}]*\}/m, (_, head) => {
			resets += 1;
			return `${head}    __wbg_reset_state();\n}`;
		});
	const done = frees === 0 && resets === 1 && source.includes('if (this.__wbg_inst === __wbg_instance_id) wasm.');
	if (!done && (frees !== classes || resets !== 1)) {
		throw new Error(`the bindings changed shape: ${frees} of ${classes} free() and ${resets} of 1 reset_instance() found`);
	}
	return finished;
}

function main() {
	const files = process.argv.slice(2);
	if (files.length === 0) {
		console.error('usage: strip-wasm-names.mjs FILE...');
		process.exit(2);
	}
	for (const file of files) {
		const bindings = file.replace(/\.wasm$/, '.js');
		if (fs.existsSync(bindings)) {
			fs.writeFileSync(bindings, finishBindings(fs.readFileSync(bindings, 'utf8')));
		}
	}
	if (process.env.TIFF_WASM_KEEP_NAMES === '1') {
		console.log('TIFF_WASM_KEEP_NAMES=1, keeping wasm symbol names');
		return;
	}
	for (const file of files) {
		const before = fs.readFileSync(file);
		const after = stripNameSection(before);
		if (!after) {
			console.log(`${file}: no name section`);
			continue;
		}
		fs.writeFileSync(file, after);
		const saved = before.length - after.length;
		console.log(`${file}: stripped names, ${(before.length / 1024).toFixed(0)} -> ${(after.length / 1024).toFixed(0)} KiB (-${(saved / 1024).toFixed(0)} KiB)`);
	}
}

main();
