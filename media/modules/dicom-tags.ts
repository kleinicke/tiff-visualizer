/**
 * The full DICOM header for the Metadata panel.
 *
 * Decoding keeps only the attributes it needs for pixels. This reads every
 * data element (File Meta Information and dataset, sequences and private
 * tags included) through Rust's `dicom_tags`, and only when the panel asks,
 * so ordinary opens pay nothing. A large multi-frame file is read only up to
 * `HEADER_READ_BYTES`: the header precedes Pixel Data, and Rust reports Pixel
 * Data that runs past the read as its length rather than as damage.
 *
 * Long values are shortened in the listing (text past 2,048 characters,
 * number lists past 32 values, binary past 16 bytes). Such rows carry
 * `loadFull`, which asks Rust for that one value whole from the same bytes;
 * the bytes of the last file read are kept for it.
 */
import { readFileRange } from './ranged-source.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import type { TagEntry } from './tiff-tag-utils.js';

const HEADER_READ_BYTES = 32 * 1024 * 1024;
const DEFLATED_UID = '1.2.840.10008.1.2.1.99';
const CACHE_ENTRIES = 4;

interface DicomTagRow {
	section: 'File Meta' | 'Dataset';
	tag: string;
	vr: string;
	name: string;
	value: string;
	depth: number;
	kind: 'element' | 'sequence' | 'item';
	private: boolean;
	cut: boolean;
}

type Walk = (bytes: Uint8Array) => Promise<string>;
type ValueOf = (bytes: Uint8Array, index: number) => Promise<string>;

export interface DicomHeader {
	tags: TagEntry[];
	/** Shown beside the tags when the walk stopped early. */
	note?: string;
}

export const DICOM_FILE_META_GROUP = 'DICOM File Meta';
export const DICOM_DATASET_GROUP = 'DICOM Dataset';

const cache = new Map<string, Promise<DicomHeader>>();
/** Bytes of the most recently read file, for `loadFull`. */
let lastBytes: { src: string, bytes: Promise<Uint8Array> } | null = null;

function bytesOf(src: string): Promise<Uint8Array> {
	if (lastBytes?.src !== src) {
		const bytes = headerBytes(src);
		bytes.catch(() => { if (lastBytes?.src === src) { lastBytes = null; } });
		lastBytes = { src, bytes };
	}
	return lastBytes.bytes;
}

async function headerBytes(src: string): Promise<Uint8Array> {
	try {
		const { bytes, total } = await readFileRange(src, 0, HEADER_READ_BYTES);
		if (bytes.length >= total) { return bytes; }
		// A deflated dataset is one stream; a prefix of it cannot be walked.
		const meta = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
		if (!meta.includes(DEFLATED_UID)) { return bytes; }
	} catch {
		// No range support (or no selected-file source): read it whole.
	}
	return new Uint8Array(await DecodeWorkerClient.fetchArrayBuffer(src, undefined, 'dicom-tags'));
}

export function toTagEntries(json: string, loadFull?: (index: number) => Promise<string>): DicomHeader {
	const parsed = JSON.parse(json) as { rows: DicomTagRow[], truncated: boolean, warning: string | null };
	const tags: TagEntry[] = parsed.rows.map((row, index) => ({
		tag: row.kind === 'item' ? null : Number.parseInt(row.tag.replace(/[^0-9A-F]/gi, ''), 16),
		id: row.tag,
		name: row.name,
		group: row.section === 'File Meta' ? DICOM_FILE_META_GROUP : DICOM_DATASET_GROUP,
		value: row.value,
		vr: row.vr,
		depth: row.depth,
		kind: row.kind,
		private: row.private,
		...(row.cut && loadFull ? { loadFull: () => loadFull(index) } : {}),
	}));
	const notes = [
		parsed.warning ? `Header read stopped: ${parsed.warning}` : '',
		parsed.truncated ? `Showing the first ${tags.length.toLocaleString()} elements` : '',
	].filter(Boolean);
	return notes.length ? { tags, note: notes.join(' · ') } : { tags };
}

/** The parsed header of `src`, read once and kept for the last few files. */
export function loadDicomHeader(src: string, walk: Walk, valueOf: ValueOf): Promise<DicomHeader> {
	const cached = cache.get(src);
	if (cached) { return cached; }
	const loadFull = async (index: number) => valueOf(await bytesOf(src), index);
	const pending = bytesOf(src).then(walk).then(json => toTagEntries(json, loadFull));
	pending.catch(() => cache.delete(src));
	cache.set(src, pending);
	while (cache.size > CACHE_ENTRIES) { cache.delete(cache.keys().next().value as string); }
	return pending;
}
