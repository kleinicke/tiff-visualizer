/**
 * A layers-only PSD/PSB decode reads the header, colour mode data, image
 * resources and the layer and mask section, and nothing after it: the
 * merged composite that ends the file (often a third of it or more) is
 * already decoded. `planPsdLayerSection` finds that section's end, and
 * `readPsdLayerSection` reads the file up to it, plus a small margin so
 * ag-psd's look-ahead near the end sees the file's own bytes, as a ranged
 * read whose chunks the layered worker can decode from as they arrive. In
 * VS Code the extension host pushes that range; elsewhere it is a `Range`
 * fetch or the browser/JetBrains source.
 *
 * The decoder checks that ag-psd stayed inside those bytes
 * (`layerSectionOnly`); a document that needs more is read whole instead.
 */
import { pushSourceRange } from './pushed-source.js';
import { readFileRange } from './ranged-source.js';
import { selectedFile } from './selected-file.js';

/** Read past the section's end, for ag-psd's signature and length peeks. */
export const PSD_SECTION_MARGIN = 64 * 1024;
/** The first read: header, colour mode data and usually the image resources. */
const HEAD_BYTES = 256 * 1024;
/** Not worth a separate read when the section is nearly the whole file. */
const MIN_SAVED_BYTES = 8 * 1024 * 1024;

type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

/**
 * Offset just past the layer and mask section of the PSD/PSB that `read`
 * returns bytes of, or null where it is not where ag-psd would look for it
 * or is empty (the whole file is read then).
 */
export async function psdLayerSectionEnd(read: ReadAt, size: number): Promise<number | null> {
	const u32 = async (offset: number) => {
		if (offset + 4 > size) { return null; }
		const bytes = await read(offset, 4);
		return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false);
	};
	if (size < 34) { return null; }
	const header = await read(0, 6);
	if (String.fromCharCode(header[0], header[1], header[2], header[3]) !== '8BPS') { return null; }
	const version = header[4] << 8 | header[5];
	if (version !== 1 && version !== 2) { return null; }
	const colorModeData = await u32(26);
	if (colorModeData === null) { return null; }
	const resourcesAt = 30 + colorModeData;
	const resources = await u32(resourcesAt);
	if (resources === null) { return null; }
	const sectionAt = resourcesAt + 4 + resources;
	let length: number | null;
	let lengthSize = 4;
	if (version === 2) {
		// ag-psd refuses a PSB section of 4 GB or more.
		if (await u32(sectionAt) !== 0) { return null; }
		length = await u32(sectionAt + 4);
		lengthSize = 8;
	} else {
		length = await u32(sectionAt);
	}
	if (!length) { return null; }
	const end = sectionAt + lengthSize + length;
	// A section that does not fit makes ag-psd look for it elsewhere.
	return end <= size ? end : null;
}

/** Where a layers-only read of a PSD/PSB stops, and the bytes already read. */
export interface PsdLayerSectionPlan {
	/** File size. */
	size: number;
	/** Bytes to read: the section's end plus the margin. */
	length: number;
	/** The file's first bytes (at most `length`). */
	head: Uint8Array;
}

/**
 * Plans reading `src` up to its layer and mask section's end plus the
 * margin, or resolves null when that saves little or the source answers no
 * ranged reads (the caller then reads the whole file).
 */
export async function planPsdLayerSection(src: string, signal?: AbortSignal): Promise<PsdLayerSectionPlan | null> {
	let head: Uint8Array;
	let size: number;
	try {
		({ bytes: head, total: size } = await readFileRange(src, 0, HEAD_BYTES, signal));
	} catch (error) {
		if (signal?.aborted) { throw error; }
		return null;
	}
	const read: ReadAt = async (offset, length) => {
		if (offset + length <= head.length) { return head.subarray(offset, offset + length); }
		const { bytes, total } = await readFileRange(src, offset, length, signal);
		if (total !== size || bytes.length !== length) { throw new Error('PSD changed while reading'); }
		return bytes;
	};
	const end = await psdLayerSectionEnd(read, size);
	if (end === null) { return null; }
	const length = Math.min(size, end + PSD_SECTION_MARGIN);
	if (size - length < MIN_SAVED_BYTES) { return null; }
	return { size, length, head: head.subarray(0, Math.min(head.length, length)) };
}

/**
 * Hands the planned bytes after the head to `take` in file order, as they
 * arrive; each chunk is the caller's to keep or transfer.
 */
export async function readPsdLayerSection(src: string, plan: PsdLayerSectionPlan, take: (chunk: Uint8Array) => void, signal?: AbortSignal): Promise<void> {
	const start = plan.head.length;
	if (start >= plan.length) { return; }
	const last = plan.length - 1;
	const source = selectedFile(src)?.source;
	// In VS Code the extension host pushes the range (~1 GB/s against ~390 MB/s
	// for the resource fetch). Its failure fails the read: the whole file then.
	const pushed = source ? null : pushSourceRange(src, plan.size, start, plan.length - start, take, signal);
	if (pushed) { return pushed; }
	let body: ReadableStream<Uint8Array>;
	if (source) {
		if (source.size !== plan.size) { throw new Error('PSD changed while reading'); }
		body = await source.stream(start, plan.length - start, signal);
	} else {
		const response = await fetch(src, { headers: { Range: `bytes=${start}-${last}` }, signal });
		if (response.status !== 206 || !response.body
			|| response.headers.get('content-range')?.toLowerCase() !== `bytes ${start}-${last}/${plan.size}`) {
			void response.body?.cancel().catch((): void => undefined);
			throw new Error('PSD changed or answered no range');
		}
		body = response.body;
	}
	const reader = body.getReader();
	let at = start;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) { break; }
		if (at + value.length > plan.length) {
			void reader.cancel().catch((): void => undefined);
			throw new Error('PSD range longer than requested');
		}
		at += value.length;
		take(value);
	}
	if (at !== plan.length) { throw new Error('PSD range shorter than requested'); }
}

/** The planned bytes in one buffer, for a decode on this thread. */
export async function readPsdLayerSectionBuffer(src: string, plan: PsdLayerSectionPlan, signal?: AbortSignal): Promise<ArrayBuffer> {
	const bytes = new Uint8Array(plan.length);
	bytes.set(plan.head);
	let at = plan.head.length;
	await readPsdLayerSection(src, plan, chunk => { bytes.set(chunk, at); at += chunk.length; }, signal);
	return bytes.buffer;
}
