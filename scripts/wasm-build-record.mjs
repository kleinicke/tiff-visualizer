#!/usr/bin/env node
/**
 * Which Rust sources the committed decoder modules were built from.
 *
 * Compilers on different computers give slightly different modules for the same
 * sources, so rebuilding them without need would change tracked files.
 * `media/wasm/build-record.json` holds, for each module, a hash of its sources
 * and one of its files:
 *
 *   --build          (npm run compile) rebuild the modules whose sources or files
 *                    differ from the record, and leave the others alone
 *   --check          (npm run test:wasm-record) fail when a module does not come
 *                    from the sources in this checkout
 *   --record NAME    (npm run build:wasm*) note the build that just finished
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const recordPath = path.join(root, 'media', 'wasm', 'build-record.json');
const SHARED = ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'crates', 'scripts/wasm-rustflags.sh', 'scripts/strip-wasm-names.mjs'];
const MODULES = {
	tiff: { command: 'build:wasm', sources: 'wasm/tiff-decoder' },
	codec: { command: 'build:wasm:codecs', sources: 'wasm/tiff-decoder' },
	jxl: { command: 'build:wasm:jxl', sources: 'wasm/jxl-decoder' },
	raw: { command: 'build:wasm:raw', sources: 'wasm/raw-decoder' },
};
const SOURCE = /\.(?:rs|toml|lock|sh|mjs|icc|c|h)$/;

/** The source files at or below `relative`, without build output. */
function sourceFiles(relative) {
	const full = path.join(root, relative);
	if (!fs.statSync(full).isDirectory()) { return [relative]; }
	return fs.readdirSync(full, { withFileTypes: true })
		.filter(entry => entry.isDirectory() ? !/^(?:target|pkg.*|node_modules|tests|benches|examples)$/.test(entry.name) : SOURCE.test(entry.name))
		.flatMap(entry => sourceFiles(`${relative}/${entry.name}`));
}

function hash(files) {
	const digest = createHash('sha256');
	for (const file of files.sort()) {
		let bytes = fs.readFileSync(path.join(root, file));
		// Git may check text out with other line ends.
		if (!file.endsWith('.wasm')) { bytes = Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1'); }
		digest.update(`${file}\0${bytes.length}\0`).update(bytes);
	}
	return digest.digest('hex');
}

function current(name) {
	const files = [`media/wasm/${name}-wasm.js`, `media/wasm/${name}-wasm.wasm`];
	return {
		sources: hash([...SHARED, MODULES[name].sources].flatMap(sourceFiles)),
		files: files.every(file => fs.existsSync(path.join(root, file))) ? hash(files) : null,
	};
}

const readRecord = () => {
	try { return JSON.parse(fs.readFileSync(recordPath, 'utf8')); } catch { return {}; }
};

/** Why the module has to be built again, or null. */
function outdated(name) {
	const recorded = readRecord()[name], now = current(name);
	if (!now.files) { return 'it is missing'; }
	if (!recorded) { return 'its build was not recorded'; }
	if (recorded.sources !== now.sources) { return 'the Rust sources changed since it was built'; }
	return recorded.files === now.files ? null : 'its files are not the ones that were built';
}

const [mode, name] = process.argv.slice(2);
if (mode === '--record' && MODULES[name]) {
	const record = { ...readRecord(), [name]: current(name) };
	const ordered = Object.fromEntries(Object.keys(MODULES).filter(key => record[key]).map(key => [key, record[key]]));
	fs.writeFileSync(recordPath, `${JSON.stringify(ordered, null, 2)}\n`);
} else if (mode === '--build' || mode === '--check') {
	let failed = false;
	for (const [module, { command }] of Object.entries(MODULES)) {
		const reason = outdated(module);
		if (!reason) {
			console.log(`✅ ${module}-wasm was built from these sources`);
		} else if (mode === '--check') {
			console.error(`❌ ${module}-wasm: ${reason}. Run \`npm run compile\`, and commit media/wasm including build-record.json.`);
			failed = true;
		} else {
			console.log(`🔨 ${module}-wasm: ${reason}; running npm run ${command}`);
			const { status } = spawnSync('npm', ['run', command], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
			if (status !== 0) { process.exit(status ?? 1); }
		}
	}
	if (failed) { process.exit(1); }
} else {
	console.error('Usage: node scripts/wasm-build-record.mjs --build | --check | --record tiff|codec|jxl|raw');
	process.exit(2);
}
