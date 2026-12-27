/**
 * The viewer's decode workers, running in Node exactly as the page runs them:
 * the built bundles, the committed WebAssembly, the same messages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const media = name => path.join(root, 'media', name);
const compiled = {};
const wasmModule = name => compiled[name] ??= new WebAssembly.Module(fs.readFileSync(media(`wasm/${name}.wasm`)));
/** Longer than any decode of these small files; a hang must not stop the run. */
const TIMEOUT_MS = 20_000;

const BUNDLES = { png: 'pngDecodeWorker', layered: 'layeredDecodeWorker', other: 'decodeWorker' };
const bundleOf = format => format.startsWith('png') || format === 'jpeg' ? 'png' : ['psd', 'psb', 'xcf', 'kra', 'ora'].includes(format) ? 'layered' : 'other';

export class DecodeWorker {
	#workers = new Map();
	#next = 1;

	#start(kind) {
		const bundle = media(`${BUNDLES[kind]}.bundle.js`);
		if (!fs.existsSync(bundle)) { throw new Error(`${bundle} is missing; run npm run compile:quick`); }
		const source = `import { parentPort } from 'node:worker_threads';
			globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer), location: { href: 'about:blank' } };
			console.warn = console.log = () => {};
			${fs.readFileSync(bundle, 'utf8')}
			parentPort.on('message', data => self.onmessage({ data }));`;
		const worker = new Worker(new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
		const ready = new Promise((resolve, reject) => {
			worker.on('message', data => data?.type === 'ready' && resolve());
			worker.once('error', reject);
		});
		worker.on('message', data => data?.type === 'need-codec-module'
			&& worker.postMessage({ type: 'codec-module', codecModule: wasmModule('codec-wasm') }));
		worker.postMessage({ type: 'init', tiffWasmModule: wasmModule('tiff-wasm') });
		if (kind === 'other') { worker.postMessage({ type: 'jxl-module', jxlModule: wasmModule('jxl-wasm') }); }
		return { worker, ready };
	}

	/** Send one request; resolves to the worker's reply, whether it could decode or not. */
	async request(format, bytes, options = {}) {
		const kind = bundleOf(format);
		if (!this.#workers.has(kind)) { this.#workers.set(kind, this.#start(kind)); }
		const { worker, ready } = this.#workers.get(kind);
		await ready;
		if (format === 'jp2' || format === 'jpeg-lossless') {
			// The page sends these files here only together with their codec.
			worker.postMessage({ type: 'codec-module', codecModule: wasmModule('codec-wasm') });
			options = { ...options, codec: true };
		}
		const id = this.#next++;
		const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		const reply = await new Promise((resolve, reject) => {
			const finish = (settle, value) => { clearTimeout(timer); worker.off('message', onMessage); worker.off('error', onError); settle(value); };
			const onMessage = data => data?.id === id && data.type !== 'need-codec-module' && finish(resolve, data);
			const onError = error => finish(reject, error);
			const timer = setTimeout(() => finish(reject, new Error(`no answer within ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
			worker.on('message', onMessage);
			worker.on('error', onError);
			worker.postMessage({ id, format, buffer, options, suppliesCodec: true }, [buffer]);
		}).catch(async error => { await this.#drop(kind); throw error; });
		// A decoder that crashed is not trusted with the next file.
		if (!reply.ok && /unreachable|out of bounds|recursive use/.test(reply.error)) { await this.#drop(kind); }
		return reply;
	}

	/** Decode a whole file; returns interleaved samples or throws the worker's error. */
	async decode(format, bytes, options = {}) {
		const reply = await this.request(format, bytes, options);
		if (!reply.ok && format === 'tiff' && reply.error.startsWith('[external-codec:JPEG XL]')) {
			// The page decodes a JPEG XL TIFF with that module itself.
			const { 'jxl-wasm': jxl } = await loadModules();
			const result = jxl.decode_tiff_page(new Uint8Array(bytes), options.pageIndex || 0);
			try { return { width: result.width, height: result.height, channels: result.channels, data: result.get_data_as_f32() }; }
			finally { result.free(); }
		}
		if (!reply.ok) { throw new Error(reply.error); }
		return interleaved(format, reply.result);
	}

	/** The plane of a Zarr folder that `indices` select, read as the page reads it. */
	async zarr(folder, { indices = {}, factor = 1 } = {}) {
		const { ZarrSource } = await import(pathToFileURL(path.join(root, 'out/media/modules/zarr-source.js')).href);
		const { readZarrDocuments } = await import(pathToFileURL(path.join(root, 'out/media/modules/zarr-folder.js')).href);
		const read = key => fs.promises.readFile(path.join(folder, key)).catch(error => {
			if (error.code === 'ENOENT' || error.code === 'EISDIR') { return null; }
			throw error;
		});
		const source = new ZarrSource({
			documents: () => readZarrDocuments({
				text: async key => (await read(key))?.toString('utf8') ?? null,
				list: async key => (await fs.promises.readdir(path.join(folder, key), { withFileTypes: true }))
					.map(entry => ({ name: entry.name, directory: entry.isDirectory() })),
			}),
			read: async ({ key, offset = 0, end, length }) => {
				const bytes = await read(key);
				if (!bytes || !length) { return bytes && new Uint8Array(bytes); }
				const start = end ? bytes.length - length : offset;
				return new Uint8Array(bytes.subarray(start, start + length));
			},
		}, { canDecode: () => true, decode: (format, buffer, options) => this.request(format, new Uint8Array(buffer), options) });
		return source.region(indices, factor);
	}

	async #drop(kind) {
		const entry = this.#workers.get(kind);
		this.#workers.delete(kind);
		await entry?.worker.terminate();
	}

	async stop() { for (const kind of [...this.#workers.keys()]) { await this.#drop(kind); } }
}

function interleaved(format, result) {
	const data = result.decodedData ?? result.data;
	const width = result.width ?? result.shape?.[0], height = result.height ?? result.shape?.[1];
	return { width, height, channels: result.channels ?? data.length / (width * height), data, exactData: result.exactData };
}

let modules;
function loadModules() {
	return modules ??= (async () => {
		const loaded = {};
		for (const name of ['tiff-wasm', 'codec-wasm', 'jxl-wasm']) {
			loaded[name] = await import(pathToFileURL(media(`wasm/${name}.js`)).href);
			await loaded[name].default({ module_or_path: wasmModule(name) });
		}
		return loaded;
	})();
}

/**
 * The samples of a TIFF decoded the way the strip pool does for large files:
 * planned once, decoded in two independent ranges, put together. Null when the
 * file has no such plan, which the viewer then decodes whole.
 */
export async function stripPoolRasters(source) {
	const { 'tiff-wasm': core, 'codec-wasm': codec } = await loadModules();
	const { packTiffRange } = await import(pathToFileURL(path.join(root, 'out/media/modules/strip-parallel-decode.js')).href);
	const bytes = new Uint8Array(source);
	let plan;
	try { plan = core.tiff_float_strip_plan(bytes); } catch { return null; }
	if (!plan) { return null; }
	try {
		if (plan.orientation !== 1 || plan.strip_count < 2) { return null; }
		const { width, height, strip_count: units, blocks_per_unit: perUnit } = plan;
		const channels = plan.photometric_interpretation === 5 ? 3 : plan.channels;
		const data = new Float32Array(width * height * channels);
		const middle = units >> 1;
		for (const [first, last] of [[0, middle], [middle, units]]) {
			const { blob, rangeCounts } = packTiffRange(bytes, plan.offsets, plan.counts, first * perUnit, last * perUnit, plan.jpeg_tables);
			const args = [blob, rangeCounts, first, width, height, plan.channels, plan.bits_per_sample, plan.compression,
				plan.rows_per_strip, plan.predictor, plan.sample_format, plan.little_endian, plan.planar_configuration, plan.orientation,
				plan.tile_width, plan.tile_length, plan.blocks_across, plan.lerc_additional_compression, plan.photometric_interpretation];
			let samples;
			try { samples = core.decode_tiff_float_strip_range(...args); }
			catch (error) {
				if (!/\[external-codec:/.test(String(error?.message ?? error))) { throw error; }
				samples = codec.decode_tiff_float_strip_range(...args);
			}
			data.set(samples, first * plan.rows_per_strip * width * channels);
		}
		return { width, height, channels, data };
	} finally { plan.free(); }
}
