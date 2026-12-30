/**
 * Leica LAS X projects: an `.xlef` (or `.xlcf`) names the images of a project,
 * each described by an `.xlif` beside the `.lof` or TIFF files with its pixels.
 *
 * The LIF decoder shows such a project without knowing about it. The files
 * are offered to it as one LIF: a header listing every image, then one memory
 * block per image whose bytes are read from the image's own files on demand.
 * With byte ranges, opening a project reads only descriptions and headers.
 */
import type { DecodeWorkerLike } from './decode-worker-client.js';
import { DecoderVerdict, RangedFile, readFileRange } from './ranged-source.js';
import { siblingUrl, type RangeSource } from './selected-file.js';

/** `LMS_Object_File`, its versions and the block size stand in front of an object file's pixels. */
const OBJECT_FILE_HEAD = 62;
const PARALLEL_READS = 8;
const MAX_FILES = 20_000;
/** The one TIFF frame read last, and a few before it for channels stored one per file. */
const CACHED_FRAMES = 4;

type Reader = (start: number, length: number, signal?: AbortSignal) => Promise<Uint8Array>;
interface Segment { start: number, length: number, read: Reader }
interface ProjectImage { xml: string, size: number, read: Reader }
interface Folder { name: string, entries: (Folder | ProjectImage)[] }
export interface LasXProject { file: RangedFile, missing: string[] }

/** Runs at most `PARALLEL_READS` of the given reads at once. */
function limiter(free: number) {
	const waiting: (() => void)[] = [];
	return async <T>(run: () => Promise<T>): Promise<T> => {
		if (free > 0) { free--; } else { await new Promise<void>(resolve => waiting.push(resolve)); }
		try { return await run(); } finally {
			const next = waiting.shift();
			if (next) { next(); } else { free++; }
		}
	};
}

function xmlText(bytes: Uint8Array): string {
	const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0);
	return new TextDecoder(utf16 ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8').decode(bytes);
}

function child(node: Element | null | undefined, ...path: string[]): Element | null {
	let at: Element | null = node ?? null;
	for (const name of path) { at = at && [...at.children].find(item => item.localName === name) || null; }
	return at;
}
function childrenNamed(node: Element | null, name: string): Element[] {
	return node ? [...node.children].filter(item => item.localName === name) : [];
}
const attributeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const countAttribute = (node: Element | null, name: string): number => {
	const value = Number(node?.getAttribute(name));
	return Number.isSafeInteger(value) && value >= 0 ? value : 0;
};

/** A path as LAS X writes it: with backslashes, and special characters as `%20`. */
function projectPath(path: string): string {
	let plain = path;
	try { plain = decodeURIComponent(path); } catch { /* a plain percent sign */ }
	return plain.replace(/\\/g, '/');
}
const fileName = (path: string): string => path.split('/').pop() || path;

class ProjectReader {
	readonly missing: string[] = [];
	private _files = 0;
	private readonly _limited: ReturnType<typeof limiter>;
	private readonly _frames = new Map<string, Promise<Uint8Array>>();
	private _lastFile?: { url: string, body: Promise<Blob> };

	constructor(private readonly worker: DecodeWorkerLike, private readonly signal: AbortSignal | undefined,
		private readonly ranges: boolean) {
		this._limited = limiter(ranges ? PARALLEL_READS : 1);
	}

	/** On hosts without byte ranges, slice a complete response. Keep at most
	 * one file across plane changes and never interpret a partial reply as one. */
	private async _read(url: string, start: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
		if (this.ranges) { return (await readFileRange(url, start, length, signal)).bytes; }
		if (this._lastFile?.url !== url) {
			const body = fetch(url, { signal }).then(response => {
				if (response.status !== 200) { throw new Error(`answered ${response.status}`); }
				return response.blob();
			});
			this._lastFile = { url, body };
			body.catch(() => { if (this._lastFile?.body === body) { this._lastFile = undefined; } });
		}
		const blob = await this._lastFile.body;
		signal?.throwIfAborted();
		if (start + length > blob.size) { throw new DecoderVerdict('Incomplete LAS X image file'); }
		return new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
	}

	private async _whole(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
		if (this._lastFile?.url === url) { return (await this._lastFile.body).arrayBuffer(); }
		const response = await fetch(url, { signal });
		if (!response.ok) { throw new Error(`answered ${response.status}`); }
		return response.arrayBuffer();
	}

	/** The images and folders the file at `url` describes. */
	async folder(url: string, name: string, opened: readonly string[] = []): Promise<Folder> {
		if (++this._files > MAX_FILES) { throw new DecoderVerdict('This LAS X project refers to too many files'); }
		const document = new DOMParser().parseFromString(
			xmlText(new Uint8Array(await this._limited(() => this._whole(url, this.signal)))), 'text/xml');
		const element = child(document.documentElement, 'Element');
		if (!element) { throw new DecoderVerdict('The file is damaged or does not describe a LAS X project'); }
		const folder: Folder = { name: element.getAttribute('Name') || name, entries: [] };
		if (child(element, 'Data', 'Image')) {
			const image = await this._image(element, url, folder.name);
			if (image) { folder.entries.push(image); }
			return folder;
		}
		const inside = [...opened, url];
		const references = childrenNamed(child(element, 'Children'), 'Reference')
			.map(reference => projectPath(reference.getAttribute('File') || '')).filter(Boolean);
		const read = await Promise.all(references.map(async path => {
			const target = siblingUrl(url, path);
			if (target && inside.includes(target)) { return null; }
			try {
				if (!target) { throw new Error('not at hand'); }
				if (/\.xl(if|ef|cf)$/i.test(path)) { return await this.folder(target, fileName(path), inside); }
				throw new Error('not a LAS X description');
			} catch (error) {
				this.signal?.throwIfAborted();
				console.warn(`[LAS X] ${path}:`, error);
				this.missing.push(fileName(path));
				return null;
			}
		}));
		for (const entry of read) { if (entry) { folder.entries.push(entry); } }
		return folder;
	}

	/** An image of the project, or null when the files with its pixels are not there. */
	private async _image(element: Element, url: string, name: string): Promise<ProjectImage | null> {
		const memory = child(element, 'Memory');
		const frames = [...memory?.children ?? []].filter(block => block.getAttribute('File')).map(block => {
			const path = projectPath(block.getAttribute('File')!);
			return { path, url: siblingUrl(url, path), start: countAttribute(block, 'Offset'), length: countAttribute(block, 'Size') };
		});
		const description = child(element, 'Data', 'Image', 'ImageDescription');
		const first = frames[0];
		if (!first || !description) { return null; }
		const xml = new XMLSerializer().serializeToString(description);
		try {
			if (!first.url) { throw new Error('not at hand'); }
			const target = first.url;
			if (/\.lof$/i.test(first.path)) {
				const bytes = await this._limited(() => this._read(target, 0, OBJECT_FILE_HEAD, this.signal));
				const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
				if (view.getUint32(0, true) !== 0x70 || bytes[53] !== 0x2a) { throw new Error('not a Leica object file'); }
				return { xml, size: Number(view.getBigUint64(54, true)),
					read: (start, length, signal) => this._read(target, OBJECT_FILE_HEAD + start, length, signal) };
			}
			if (frames.some(frame => !/\.tiff?$/i.test(frame.path))) { throw new Error('its pixels are neither in LOF nor in TIFF files'); }
			await this._limited(() => this._read(target, 0, 8, this.signal));
			const size = frames.reduce((end, frame) => Math.max(end, frame.start + frame.length), countAttribute(memory, 'Size'));
			return { xml, size, read: async (start, length, signal) => {
				const out = new Uint8Array(length);
				for (const frame of frames) {
					const from = Math.max(start, frame.start), to = Math.min(start + length, frame.start + frame.length);
					if (from >= to) { continue; }
					const samples = await this._frame(frame, signal);
					out.set(samples.subarray(from - frame.start, to - frame.start), from - start);
				}
				return out;
			} };
		} catch (error) {
			this.signal?.throwIfAborted();
			console.warn(`[LAS X] ${name}, ${first.path}:`, error);
			this.missing.push(fileName(first.path));
			return null;
		}
	}

	/** The samples of a TIFF frame as the image's memory block would store them. */
	private _frame(frame: { path: string, url?: string, length: number }, signal?: AbortSignal): Promise<Uint8Array> {
		const key = frame.url || frame.path;
		let samples = this._frames.get(key);
		if (!samples) {
			samples = (async () => {
				if (!frame.url) { throw new Error('The file is not at hand'); }
				const response = await this.worker.decode('tiff', await this._whole(frame.url, signal));
				if (!response?.ok) { throw new Error(String(response?.error || 'The decoder is not available')); }
				return frameBytes(response.result, frame.length);
			})();
			samples.catch(() => this._frames.delete(key));
		}
		// The most recently used frame is the last to go.
		this._frames.delete(key);
		this._frames.set(key, samples);
		if (this._frames.size > CACHED_FRAMES) { this._frames.delete(this._frames.keys().next().value!); }
		return samples.catch(error => {
			signal?.throwIfAborted();
			throw new Error(`${fileName(frame.path)}: ${error instanceof Error ? error.message : error}`);
		});
	}
}

function frameBytes(decoded: { data: Float32Array | Uint16Array | Uint8Array, exactData?: ArrayBufferView, channels: number, bitsPerSample: number, sampleFormat: number }, length: number): Uint8Array {
	let data: Float32Array | Uint16Array | Uint8Array = decoded.data;
	const stored = decoded.bitsPerSample / 8;
	if (data.BYTES_PER_ELEMENT !== stored && decoded.sampleFormat !== 3 && stored <= 2) {
		data = stored === 1 ? Uint8Array.from(data) : Uint16Array.from(data);
	}
	if (data.BYTES_PER_ELEMENT !== stored || (stored === 4) !== (decoded.sampleFormat === 3)) {
		throw new Error(`${decoded.bitsPerSample}-bit samples are not supported in a LAS X project`);
	}
	// Some gray frames are written as colour TIFFs.
	if (decoded.channels === 3 && data.byteLength === 3 * length) {
		const colour = data;
		data = data.slice(0, colour.length / 3);
		for (let i = 0; i < data.length; i++) { data[i] = colour[3 * i]; }
	}
	if (data.byteLength !== length) { throw new Error(`It holds ${data.byteLength} bytes of pixels where the project names ${length}`); }
	return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

const held = (bytes: Uint8Array): Segment =>
	({ start: 0, length: bytes.length, read: async (start, length) => bytes.slice(start, start + length) });

function utf16(text: string): Uint8Array {
	const units = Uint16Array.from(text, unit => unit.charCodeAt(0));
	return new Uint8Array(units.buffer);
}

/** The project as one LIF of version 2. */
function asLif(root: Folder): Segment[] {
	const blocks: Segment[] = [];
	const element = (entry: ProjectImage, name: string): string => {
		const id = `LasX_${blocks.length / 2}`;
		const text = utf16(id);
		const header = new Uint8Array(22 + text.length);
		const view = new DataView(header.buffer);
		view.setUint32(0, 0x70, true);
		view.setUint32(4, header.length - 8, true);
		header[8] = 0x2a;
		view.setBigUint64(9, BigInt(entry.size), true);
		header[17] = 0x2a;
		view.setUint32(18, id.length, true);
		header.set(text, 22);
		blocks.push(held(header), { start: 0, length: entry.size, read: entry.read });
		return `<Element Name="${attributeText(name)}"><Data><Image>${entry.xml}</Image></Data><Memory Size="${entry.size}" MemoryBlockID="${id}"/></Element>`;
	};
	const list = (folder: Folder): string => folder.entries.map(entry => {
		if (!('entries' in entry)) { return element(entry, folder.name); }
		const only = entry.entries.length === 1 ? entry.entries[0] : null;
		// The description of one image is no folder of its own.
		if (only && !('entries' in only)) { return element(only, entry.name); }
		return entry.entries.length ? `<Element Name="${attributeText(entry.name)}"><Children>${list(entry)}</Children></Element>` : '';
	}).join('');
	const xml = utf16(`<LMSDataContainerHeader Version="2"><Element Name="${attributeText(root.name)}"><Children>${list(root)}</Children></Element></LMSDataContainerHeader>`);
	const header = new Uint8Array(13 + xml.length);
	const view = new DataView(header.buffer);
	view.setUint32(0, 0x70, true);
	view.setUint32(4, header.length - 8, true);
	header[8] = 0x2a;
	view.setUint32(9, xml.length / 2, true);
	header.set(xml, 13);
	let start = 0;
	return [held(header), ...blocks].map(segment => {
		const placed = { ...segment, start };
		start += segment.length;
		return placed;
	});
}

function segmentSource(segments: Segment[]): RangeSource {
	const last = segments[segments.length - 1];
	const size = last.start + last.length;
	const read = async (start: number, length: number, signal?: AbortSignal): Promise<Uint8Array> => {
		const out = new Uint8Array(length);
		for (const segment of segments) {
			const from = Math.max(start, segment.start), to = Math.min(start + length, segment.start + segment.length);
			if (from >= to) { continue; }
			try {
				out.set(await segment.read(from - segment.start, to - from, signal), from - start);
			} catch (error) {
				signal?.throwIfAborted();
				// Reading the project file whole would not help.
				throw new DecoderVerdict(`Could not read a file of this LAS X project. ${error instanceof Error ? error.message : error}`);
			}
		}
		return out;
	};
	return { size, read, stream: async (start, length, signal) => new Blob([new Uint8Array(await read(start, length, signal))]).stream() };
}

/** The project `url` describes. Throws when none of its images can be read. */
export async function openLasXProject(url: string, worker: DecodeWorkerLike, signal?: AbortSignal, ranges = true): Promise<LasXProject> {
	const reader = new ProjectReader(worker, signal, ranges);
	const root = await reader.folder(url, 'LAS X project');
	const segments = asLif(root);
	if (segments.length === 1) {
		const [first, ...more] = reader.missing;
		throw new DecoderVerdict(first
			? `The image files of this LAS X project were not found: ${first}${more.length ? ` and ${more.length} more` : ''}. Keep them in their folders and open the .xlef file; in the browser, drop the whole project folder.`
			: 'This LAS X project holds no images');
	}
	return { file: RangedFile.ofSource(url, segmentSource(segments)), missing: reader.missing };
}
