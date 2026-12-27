/**
 * The display range Auto mode keeps while stepping through the planes of one
 * file or series (the `keepPlaneRange` setting), so that brightness can be
 * compared between them. Each plane is drawn with the range the one before it
 * was shown with; `refit` gives the shown plane its own range, which the
 * following planes then keep. The viewer holds one of these for the image on
 * screen; processors that decode something else have their own, which is off.
 */
type Range = { min: number; max: number };

/** Selectors that show another quantity, not another place or time of the same one. */
const QUANTITIES = ['HDU', 'C', 'Color', 'Component', 'Array'];

/** What a decoder's plane measures; a range is only kept between planes that agree in it. */
export function planeQuantity(metadata: Record<string, any>): string {
	const indices = metadata.selectedIndices ?? {};
	return JSON.stringify([metadata.variable, metadata.unit, ...QUANTITIES.map(name => indices[name])]);
}

export class HeldRange {
	private _plane: string | null = null;
	private _quantity = '';
	private _shown: (Range & { of: string }) | null = null;
	private _held: Range | null = null;
	private _series: string | null = null;

	constructor(private readonly _enabled: () => boolean = () => false) { }

	/** Another file opens. */
	forget(): void {
		this._plane = this._shown = this._held = this._series = null;
	}

	/** A step within files shown together; another series or channel starts afresh. */
	enterSeries(series: string): void {
		if (this._series !== null && this._series !== series) { this.forget(); }
		this._series = series;
	}

	/** The range kept for `plane`, which shows `quantity`; null when it uses its own. */
	at(plane: string, quantity: string): Range | null {
		if (plane !== this._plane) {
			const shown = this._shown;
			this._plane = plane;
			this._quantity = quantity;
			// An empty plane has no range worth keeping. Turned on later, the
			// setting starts from the plane shown then.
			this._held = this._enabled() && shown?.of === quantity && shown.max > shown.min ? { min: shown.min, max: shown.max } : null;
		}
		return this._enabled() ? this._held : null;
	}

	/** Auto mode drew the plane last asked for with `range`. */
	drawn(range: Range | null | undefined): void {
		if (range) { this._shown = { min: range.min, max: range.max, of: this._quantity }; }
	}

	/** Use the shown plane's own range from here on. */
	refit(): void { this._held = null; }
}
