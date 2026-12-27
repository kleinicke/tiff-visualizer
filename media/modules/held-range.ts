/**
 * The display range Auto mode keeps while stepping through the planes of one
 * file (the `holdPlaneRange` switch). Each plane is drawn with the range the
 * one before it was shown with, so brightness can be compared between them.
 * Choosing any other range in the normalization menu fits the shown plane, and
 * the following planes keep that one.
 */
import type { AutoRange } from '../../shared/display-experiments.js';
import { experimentOn } from './experiment-flag.js';

type Range = NonNullable<AutoRange['range']>;

/** Selectors that show another quantity, not another place or time of the same one. */
const QUANTITIES = ['HDU', 'C', 'Color', 'Component', 'Array'];

function quantity(metadata: Record<string, any>): string {
	const indices = metadata.selectedIndices ?? {};
	return JSON.stringify([metadata.variable, metadata.format, ...QUANTITIES.map(name => indices[name])]);
}

export class HeldRange {
	private _shown: (Range & { of: string }) | null = null;
	private _held: Range | null = null;

	/** Another file opens. */
	forget(): void {
		this._shown = null;
		this._held = null;
	}

	/** Another plane was decoded and is about to be drawn. */
	planeChanged(metadata: Record<string, any>): void {
		const shown = this._shown;
		// An empty plane has no range worth keeping. Turned on later, the
		// switch starts from the plane shown then.
		this._held = experimentOn('holdPlaneRange') && shown && shown.of === quantity(metadata) && shown.max > shown.min ? { min: shown.min, max: shown.max } : null;
	}

	/** Auto mode drew the plane with `range`. */
	drawn(range: Range | undefined, metadata: Record<string, any>): void {
		if (range) { this._shown = { min: range.min, max: range.max, of: quantity(metadata) }; }
	}

	/** Use the shown plane's own range from here on. */
	refit(): void { this._held = null; }

	get range(): Range | null { return experimentOn('holdPlaneRange') ? this._held : null; }
}
