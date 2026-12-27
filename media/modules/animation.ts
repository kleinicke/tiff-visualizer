import { straightSamples, type StraightSamples } from './straight-alpha-decode.js';

/** Browsers show a frame this short, or shorter, for a tenth of a second. */
const SHORTEST_MS = 10;
const SHORT_FRAME_MS = 100;
/** How often a hidden animation looks whether it is shown again. */
const HIDDEN_POLL_MS = 250;

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** The frames of an animated PNG, WebP or AVIF as the browser decodes them. */
export class Film {
	private readonly durations: number[] = [];
	private exact: ImageDecoder | null = null;

	private constructor(
		private readonly decoder: ImageDecoder,
		private readonly bytes: ArrayBuffer,
		private readonly type: string,
		readonly count: number,
		/** How often the file asks to be played; Infinity for ever. */
		readonly plays: number,
	) {}

	/** Null for a still picture, and where the browser has no `ImageDecoder`. */
	static async open(bytes: ArrayBuffer, type: string): Promise<Film | null> {
		if (typeof ImageDecoder !== 'function') { return null; }
		let decoder: ImageDecoder | null = null;
		try {
			decoder = new ImageDecoder({ data: bytes, type });
			await decoder.tracks.ready;
			await decoder.completed;
			const track = decoder.tracks.selectedTrack;
			if (track && track.frameCount > 1) {
				return new Film(decoder, bytes, type, track.frameCount, track.repetitionCount + 1);
			}
		} catch (error) {
			console.warn('[Film] The browser does not hand out the frames of this animation:', error);
		}
		decoder?.close();
		return null;
	}

	/** Frame `index` as the browser shows it; the caller closes it. */
	async frame(index: number): Promise<VideoFrame> {
		const { image } = await this.decoder.decode({ frameIndex: index });
		const duration = (image.duration ?? 0) / 1000;
		this.durations[index] = duration > SHORTEST_MS ? duration : SHORT_FRAME_MS;
		return image;
	}

	/** How long frame `index` is shown, in milliseconds. */
	async duration(index: number): Promise<number> {
		if (this.durations[index] === undefined) { (await this.frame(index)).close(); }
		return this.durations[index];
	}

	/** The stored 8-bit samples of frame `index`, or null when only the picture can be read. */
	async samples(index: number): Promise<StraightSamples | null> {
		try {
			this.exact ??= new ImageDecoder({ data: this.bytes, type: this.type, premultiplyAlpha: 'none', colorSpaceConversion: 'none' } as ImageDecoderInit);
			const { image } = await this.exact.decode({ frameIndex: index });
			try { return await straightSamples(image); } finally { image.close(); }
		} catch {
			return null;
		}
	}

	/** Frame `index` painted on a canvas of its own. */
	async canvas(index: number): Promise<HTMLCanvasElement> {
		const image = await this.frame(index);
		const canvas = document.createElement('canvas');
		canvas.width = image.displayWidth;
		canvas.height = image.displayHeight;
		canvas.getContext('2d', { willReadFrequently: true })?.drawImage(image, 0, 0);
		image.close();
		return canvas;
	}

	close(): void {
		this.decoder.close();
		this.exact?.close();
	}
}

/** What the navigation row and the Metadata panel say about frame `index`, whose samples are loaded. */
export async function frameMetadata(film: Film | null, count: number, index: number, held: boolean): Promise<Record<string, any>> {
	let duration: number | undefined;
	try { duration = await film?.duration(index); } catch { /* the frame itself was read by another decoder */ }
	return {
		selectors: [{ name: 'Frame', size: count, value: index }],
		// Without a position the animation plays; a position holds that frame.
		selectedIndices: held ? { Frame: index } : {},
		samplesOf: index,
		animation: `frame ${index + 1} of ${count}${duration ? `, shown for ${Math.round(duration)} ms` : ''}`,
		...(duration ? { frameRate: 1000 / duration } : {}),
	};
}

export interface FilmHost {
	/** Whether the picture on screen can be the film's own, unchanged by any setting. */
	asStored(): boolean;
	/** Paint `image`, frame `index`, over the picture on screen. */
	draw(image: VideoFrame, index: number): void;
	/** Leave frame `index` on screen and read its samples. */
	hold(index: number): void;
	/** Playback started, stopped or changed its speed. */
	changed(): void;
}

/** Plays a film at its own speed, until it is stopped or a setting changes how it must look. */
export class FilmPlayback {
	playing = false;
	/** Frames per second of the frame on screen, or the speed chosen instead. */
	rate = 10;
	private shown = 0;
	private chosenRate: number | null = null;
	private run = 0;
	private visible = true;

	constructor(private readonly host: FilmHost) {}

	setVisible(visible: boolean): void { this.visible = visible; }

	setRate(rate: number): void {
		if (!(rate > 0)) { return; }
		this.rate = this.chosenRate = rate;
		this.host.changed();
	}

	/** Stop without touching the picture: something else is about to replace it. */
	stop(): void {
		this.run++;
		this.chosenRate = null;
		if (!this.playing) { return; }
		this.playing = false;
		this.host.changed();
	}

	/** Stop at the frame on screen. */
	pause(): void {
		if (!this.playing) { return; }
		this.stop();
		this.host.hold(this.shown);
	}

	start(film: Film, from: number): void {
		this.stop();
		this.playing = true;
		this.shown = from;
		void this.play(film, from, this.run);
	}

	private async play(film: Film, from: number, run: number): Promise<void> {
		let due = performance.now();
		let passes = 1;
		for (let index = from; ; index++) {
			if (index === film.count) {
				if (passes++ >= film.plays) { break; }
				index = 0;
			}
			let image: VideoFrame;
			try {
				image = await film.frame(index);
			} catch (error) {
				if (run === this.run) { console.warn(`[FilmPlayback] Stopped before frame ${index + 1}:`, error); }
				break;
			}
			try {
				await wait(Math.max(0, due - performance.now()));
				while (run === this.run && (!this.visible || document.hidden)) {
					await wait(HIDDEN_POLL_MS);
					due = performance.now();
				}
				if (run !== this.run) { return; }
				if (!this.host.asStored()) { break; }
				this.shown = index;
				const recorded = 1000 / await film.duration(index);
				if (run !== this.run) { return; }
				this.rate = this.chosenRate ?? recorded;
				this.host.draw(image, index);
			} finally {
				image.close();
			}
			due = Math.max(due + 1000 / this.rate, performance.now());
		}
		if (run === this.run) { this.pause(); }
	}
}
