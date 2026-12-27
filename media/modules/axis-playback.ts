/** Plays a slider of the navigation overlay as a film, whatever format owns it. */

interface PlayedAxis {
	readonly size: number;
	readonly value: number;
	/** False for a position without a plane. */
	readonly available?: (index: number) => boolean;
	readonly go: (index: number) => void;
}

export interface PlaybackHost {
	/** The axis with this key, or undefined while the viewer shows none. */
	axis(key: string): PlayedAxis | undefined;
	/** Whether the plane asked for last is still loading. */
	loading(): boolean;
	/** Playback started, stopped or changed its speed. */
	changed(): void;
}

export const PLAYBACK_RATES: readonly number[] = [2, 5, 10, 15, 24, 30, 60];
/** How often to look whether a plane has arrived. */
const POLL_MS = 8;
/** A plane that takes longer than this to be shown ends the film. */
const GIVE_UP_MS = 10_000;

export class AxisPlayback {
	/** Key of the axis that plays, or null. */
	playing: string | null = null;
	/** Planes per second, if they load that fast: none is skipped. */
	rate = 10;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private size = 0;
	private shown = 0;
	private expected = 0;
	private askedAt = 0;
	private due = 0;

	constructor(private readonly host: PlaybackHost) {}

	toggle(key: string, rate = this.rate): void {
		const wasPlaying = this.playing === key;
		this.stop();
		const axis = this.host.axis(key);
		if (wasPlaying || !axis || axis.size < 2) { return; }
		this.playing = key;
		this.rate = rate;
		this.size = axis.size;
		this.shown = this.expected = axis.value;
		this.askedAt = this.due = performance.now();
		this.host.changed();
		this.schedule(0);
	}

	setRate(rate: number): void {
		if (!(rate > 0)) { return; }
		this.rate = rate;
		this.due = performance.now();
		this.host.changed();
	}

	stop(): void {
		clearTimeout(this.timer);
		if (this.playing === null) { return; }
		this.playing = null;
		this.host.changed();
	}

	private schedule(delay: number): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.step(), delay);
	}

	private step(): void {
		if (this.playing === null) { return; }
		const axis = this.host.axis(this.playing);
		if (axis && axis.size !== this.size) { this.stop(); return; }
		const now = performance.now();
		// Some formats take their controls away while a plane loads.
		const waiting = !axis || this.host.loading() || (axis.value === this.shown && this.shown !== this.expected);
		if (waiting) {
			if (now - this.askedAt > GIVE_UP_MS) { this.stop(); } else { this.schedule(POLL_MS); }
			return;
		}
		// Someone else moved the axis, or another file took over: leave it there.
		if (axis.value !== this.expected) { this.stop(); return; }
		if (now < this.due) { this.schedule(this.due - now); return; }
		let next = axis.value;
		do { next = (next + 1) % axis.size; } while (next !== axis.value && axis.available?.(next) === false);
		if (next === axis.value) { this.stop(); return; }
		this.shown = axis.value;
		this.expected = next;
		this.askedAt = now;
		// Late planes delay the film instead of making the next ones hurry.
		const interval = 1000 / this.rate;
		this.due = Math.max(this.due + interval, now);
		axis.go(next);
		this.schedule(Math.max(POLL_MS, this.due - now));
	}
}
