'use strict';

// Each wasm-bindgen JS glue file and its .wasm must come from the same build.
// Imports and exports carry per-build hashes (`__wbg_new_bb74001155cb8ca8`), so
// a glue/binary pair from different builds or wasm-bindgen versions fails at
// instantiation time in the viewer, typically only for the module that is
// lazily loaded (heavy codecs, JPEG XL). This check catches that statically:
// every function the binary imports must be defined by its glue, and every
// `wasm.<name>` the glue calls must be exported by the binary.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'media', 'wasm');
const pairs = fs.readdirSync(dir)
	.filter(name => name.endsWith('.js') && fs.existsSync(path.join(dir, name.replace(/\.js$/, '.wasm'))))
	.map(name => name.replace(/\.js$/, ''));
assert.ok(pairs.length >= 3, `expected the tiff, codec and jxl glue/binary pairs in ${dir}, found ${pairs.join(', ') || 'none'}`);

let failed = false;
for (const name of pairs) {
	const glue = fs.readFileSync(path.join(dir, `${name}.js`), 'utf8');
	const module = new WebAssembly.Module(fs.readFileSync(path.join(dir, `${name}.wasm`)));
	const defined = new Set(glue.match(/\b__wbg_[A-Za-z0-9_]+|\b__wbindgen_[A-Za-z0-9_]+/g) || []);
	const missingImports = WebAssembly.Module.imports(module)
		.filter(entry => entry.kind === 'function' && !defined.has(entry.name))
		.map(entry => `${entry.module}.${entry.name}`);
	const exported = new Set(WebAssembly.Module.exports(module).map(entry => entry.name));
	const called = new Set([...glue.matchAll(/(?<![\w$/.-])wasm\.([A-Za-z_$][\w$]*)/g)].map(match => match[1]));
	const missingExports = [...called].filter(entry => !exported.has(entry));
	if (missingImports.length || missingExports.length) {
		failed = true;
		console.error(`❌ ${name}: glue and binary are from different builds`);
		if (missingImports.length) console.error(`   binary imports not in the glue: ${missingImports.slice(0, 5).join(', ')}${missingImports.length > 5 ? ` (+${missingImports.length - 5})` : ''}`);
		if (missingExports.length) console.error(`   glue calls not exported by the binary: ${missingExports.slice(0, 5).join(', ')}${missingExports.length > 5 ? ` (+${missingExports.length - 5})` : ''}`);
	} else {
		console.log(`✅ ${name}: ${WebAssembly.Module.imports(module).length} imports and ${called.size} glue calls match`);
	}
}
if (failed) {
	console.error('Rebuild all WASM together: npm run build:wasm && npm run build:wasm:codecs && npm run compile:quick');
	process.exitCode = 1;
}
