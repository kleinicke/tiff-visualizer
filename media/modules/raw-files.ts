import { rememberLayout, readRawLayout, readRememberedLayouts, type RawLayout, type RememberedLayout } from '../../shared/raw-layout.js';
import { selectedFile } from './selected-file.js';

/** The registry's name for files without a header. */
export const RAW_DATA = 'Raw data';
/** The format hint that opens any file as one. */
export const RAW_HINT = 'raw';

/** How many bytes `src` has. */
export async function sizeOfFile(src: string, signal?: AbortSignal): Promise<number> {
	const { readFileRange } = await import('./ranged-source.js');
	const source = selectedFile(src)?.source;
	if (source) { return source.size; }
	try {
		return (await readFileRange(src, 0, 1, signal)).total;
	} catch (error) {
		if (signal?.aborted) { throw error; }
		// A host without ranges; the file is read whole later on as well.
		return (await (await fetch(src, { signal })).blob()).size;
	}
}

/** What the user said about the files without a header, by resource and by size. */
export class RawFiles {
	private readonly layouts = new Map<string, RawLayout>();
	private remembered: RememberedLayout[] = [];

	/** `save` keeps the answers for the next session. */
	constructor(private readonly save: (remembered: RememberedLayout[]) => void) {}

	/** Take over what the host kept, and the file a reloaded tab showed. */
	restore(remembered: unknown, shown?: any): void {
		this.remembered = readRememberedLayouts(remembered);
		const layout = readRawLayout(shown?.layout);
		if (layout && typeof shown.resource === 'string') { this.layouts.set(shown.resource, layout); }
	}

	of(resource: string): RawLayout | undefined { return this.layouts.get(resource); }

	/** The most recent answer. */
	get last(): RawLayout | undefined { return this.remembered[0]; }

	/** The layout of `resource`; a file as large as one described before has the same. */
	assume(resource: string, size: number): RawLayout | null {
		const known = this.layouts.get(resource);
		if (known) { return known; }
		const layout = readRawLayout(this.remembered.find(entry => entry.size === size));
		if (layout) { this.layouts.set(resource, layout); }
		return layout;
	}

	set(resource: string, layout: RawLayout, size: number): void {
		this.layouts.set(resource, layout);
		this.remembered = rememberLayout(this.remembered, layout, size);
		this.save(this.remembered);
	}
}
