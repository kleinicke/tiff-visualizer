import { DecodeWorkerClient } from './decode-worker-client.js';
import { profileName } from './icc-display.js';
import { cicpNames } from './tiff-tag-utils.js';
import type { TagEntry } from './tiff-tag-utils.js';

/** What the headers of a file say besides its pixels, for the Metadata panel. */
export interface ContainerDetails {
	fields: Record<string, string>;
	tags: TagEntry[];
}

/** The JSON of Rust's `image_details`: byte ranges are offset and length. */
interface DetailRows {
	rows: [string, string][];
	icc?: [number, number];
	exif?: [number, number];
	cicp?: [number, number];
}

async function readDetails(src: string, format: string): Promise<ContainerDetails> {
	const [bytes, { getWasmModule, extractExifTagsFromBlob }] = await Promise.all([
		DecodeWorkerClient.fetchArrayBuffer(src, undefined, `${format}-details`).then(buffer => new Uint8Array(buffer)),
		import('./tiff-wasm-wrapper.js'),
	]);
	const wasm = await getWasmModule();
	if (!wasm) { throw new Error('WebAssembly is not available'); }
	const { rows, icc, exif, cicp }: DetailRows = JSON.parse(wasm.image_details(bytes, format));
	const block = ([at, length]: [number, number]) => bytes.slice(at, at + length);
	const fields = Object.fromEntries(rows);
	if (cicp) { fields['Color encoding'] = cicpNames(...cicp); }
	if (icc) {
		let name = '';
		try { name = profileName(block(icc)); } catch { /* A damaged profile still shows as one. */ }
		fields['ICC profile'] = name || 'Embedded';
	}
	return { fields, tags: exif ? await extractExifTagsFromBlob(block(exif)) : [] };
}

/** Reads the details of the open file when they are first asked for. */
export class ContainerDetailsReader {
	private src: string | null = null;
	private details: ContainerDetails | null = null;

	/** @param onReady Called when details that were not there yet have been read. */
	constructor(private readonly onReady: () => void) {}

	/** The details of `src`, or null until they are read. */
	get(src: string, format: string): ContainerDetails | null {
		if (src !== this.src) {
			this.src = src;
			this.details = null;
			readDetails(src, format).then(details => {
				if (src !== this.src) { return; }
				this.details = details;
				this.onReady();
			}, error => console.warn(`[Metadata] Could not read the ${format} headers:`, error));
		}
		return this.details;
	}
}
