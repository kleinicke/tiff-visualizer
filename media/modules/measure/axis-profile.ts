import { measureRoi } from './statistics.js';
import type { Calibration, MeasurementSource, Roi } from './types.js';

/** A slider of the open file, such as its slices or time points. */
export interface ProfileAxis {
	readonly key: string;
	readonly label: string;
	readonly size: number;
	readonly value: number;
	/** False for a position without a plane. */
	readonly available?: (index: number) => boolean;
	readonly go: (index: number) => void;
}

interface AxisProfileHost {
	getSource(): MeasurementSource | null;
	getCalibration(): Calibration;
	getAxes(): readonly ProfileAxis[];
	changed(): void;
}

interface AxisProfileResult {
	readonly roiId: string;
	readonly roiName: string;
	readonly axisKey: string;
	readonly axisLabel: string;
	readonly size: number;
	/** Mean under the ROI per channel and position; NaN where nothing was measured. */
	readonly mean: readonly Float64Array[];
	readonly min: readonly Float64Array[];
	readonly max: readonly Float64Array[];
	/** Positions measured so far. */
	readonly done: number;
	/** The file it belongs to, to offer it only there. */
	readonly fileName?: string;
}

/** A plane that takes longer than this to appear ends the run. */
const GIVE_UP_MS = 15_000;
const MAX_CHANNELS = 4;

/** The samples of a source; two planes never share them. */
const samplesOf = (source: MeasurementSource | null): unknown => source?.data ?? source?.planar?.[0];

/**
 * Measures one ROI at every position of a slider.
 *
 * It steps the viewer itself through the positions and measures what is shown,
 * so it works the same for every format, and goes back afterwards.
 */
export class AxisProfiler {
	result: AxisProfileResult | null = null;
	running = false;
	private roi: Roi | null = null;
	private origin = 0;
	private expected = 0;
	private samples: unknown = null;
	private giveUp: ReturnType<typeof setTimeout> | undefined;
	private stepping: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly host: AxisProfileHost) {}

	/** The sliders of the open file, without those for choosing from a list. */
	axes(): readonly ProfileAxis[] { return this.host.getAxes().filter(axis => axis.size > 1); }

	start(roi: Roi, key: string): void {
		this.cancel();
		const axis = this.axis(key);
		const source = this.host.getSource();
		if (!axis || !source) { return; }
		const channels = Math.min(source.channels || 1, MAX_CHANNELS);
		const empty = (): Float64Array[] => Array.from({ length: channels }, () => new Float64Array(axis.size).fill(NaN));
		this.result = { roiId: roi.id, roiName: roi.name, axisKey: key, axisLabel: axis.label, size: axis.size,
			mean: empty(), min: empty(), max: empty(), done: 0, fileName: source.fileName };
		this.roi = roi;
		this.running = true;
		this.origin = this.expected = axis.value;
		this.record(source);
	}

	/** Stop where it is and keep what was measured. */
	cancel(): void { this.finish(false); }

	/** The viewer shows another plane, or an image of another file. */
	imageChanged(): void {
		if (!this.running) { return; }
		const source = this.host.getSource();
		// Something else about the same plane changed; its successor is still loading.
		if (!source || samplesOf(source) === this.samples) { return; }
		this.record(source);
	}

	private axis(key: string): ProfileAxis | undefined { return this.host.getAxes().find(axis => axis.key === key); }

	private record(source: MeasurementSource): void {
		clearTimeout(this.giveUp);
		const { result, roi } = this;
		const axis = result && this.axis(result.axisKey);
		// Someone moved the slider meanwhile, or opened another file.
		if (!result || !roi || !axis || axis.size !== result.size || axis.value !== this.expected) { this.finish(false); return; }
		this.samples = samplesOf(source);
		const shared = {};
		for (let channel = 0; channel < result.mean.length; channel++) {
			const row = measureRoi(roi, source, this.host.getCalibration(), channel, shared);
			result.mean[channel][axis.value] = row.mean ?? NaN;
			result.min[channel][axis.value] = row.min ?? NaN;
			result.max[channel][axis.value] = row.max ?? NaN;
		}
		this.result = { ...result, done: result.done + 1 };
		let next = axis.value;
		do { next = (next + 1) % axis.size; } while (next !== this.origin && axis.available?.(next) === false);
		if (next === this.origin) { this.finish(true); return; }
		this.host.changed();
		this.giveUp = setTimeout(() => this.finish(false), GIVE_UP_MS);
		this.goLater(next);
	}

	/** Step once the plane on screen has settled: planes are measured while they are installed. */
	private goLater(position: number): void {
		const { axisKey } = this.result!;
		this.expected = position;
		this.stepping = setTimeout(() => this.axis(axisKey)?.go(position), 0);
	}

	private finish(completed: boolean): void {
		clearTimeout(this.giveUp);
		if (!this.running) { return; }
		clearTimeout(this.stepping);
		this.running = false;
		this.roi = null;
		this.samples = null;
		if (completed) { this.goLater(this.origin); }
		this.host.changed();
	}
}

/** One line per position; positions count from 1 as beside the slider. */
export function axisProfileCsv(result: AxisProfileResult): string {
	const several = result.mean.length > 1;
	const columns = result.mean.flatMap((_, channel) => ['mean', 'min', 'max'].map(name => several ? `${name}_${channel}` : name));
	const lines = [[result.axisLabel.replace(/[",\r\n]/g, ' '), ...columns].join(',')];
	for (let i = 0; i < result.size; i++) {
		const values = result.mean.flatMap((mean, channel) => [mean[i], result.min[channel][i], result.max[channel][i]]);
		lines.push([i + 1, ...values.map(value => Number.isNaN(value) ? '' : value)].join(','));
	}
	return lines.join('\n') + '\n';
}
