import type { PatientSides } from './patient-sides.js';
import { isRawVolume, volumeFormatOf } from './format-registry.js';
import type { RawLayout } from '../../shared/raw-layout.js';
import type { ActiveImage } from './active-image.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { FastRawWorkerClient } from './fast-raw-worker-client.js';

/** What the viewer needs of `NpyProcessor` to decode an array file as a layer. */
export interface VolumeProcessor {
	readonly activeImage: ActiveImage;
	readonly metadata: Record<string, any>;
	decodeWorker: DecodeWorkerLike | null;
	load(src: string, options: Record<string, any>): Promise<unknown>;
	resetForNewFile(): void;
}

/** The base image's plane controls: its decoder metadata. */
export type PlaneGuide = Record<string, any> | null | undefined;

interface Workers { raw: DecodeWorkerLike, volume: DecodeWorkerLike, dispose(): void }

interface VolumeLayer {
	processor: VolumeProcessor;
	src: string;
	options: Record<string, any>;
	/** The plane indices the layer shows, limited to the axes it can share. */
	shown: Record<string, number>;
	/** How the base image lies on screen: voxels stay on the voxels they belong to. */
	turn: number;
}

/** Axes that count planes, and the direction they are cut in. The Array, Layout and Component choices of an NPZ are each file's own. */
const PLANE_AXIS = /^(?:[XYZTUVW]|View|Axis \d+)$/;

function planeAxes(metadata: PlaneGuide): Map<string, { size: number, value: number }> {
	const selectors: any[] = Array.isArray(metadata?.selectors) ? metadata.selectors : [];
	return new Map(selectors.filter(selector => PLANE_AXIS.test(String(selector?.name)))
		.map(selector => [String(selector.name), { size: Number(selector.size), value: Number(selector.value) || 0 }]));
}

/** The base's position on every axis both files have at the same length. */
export function sharedPlaneIndices(base: PlaneGuide, own: PlaneGuide): Record<string, number> {
	const axes = planeAxes(own);
	return Object.fromEntries([...planeAxes(base)]
		.filter(([name, axis]) => axes.get(name)?.size === axis.size)
		.map(([name, axis]) => [name, axis.value]));
}

/**
 * Where a file opens after `previous`: on the same slice when both have the
 * same shape, so that scans and masks of one head can be compared. Volumes
 * need the same three spatial dimensions, a run and its anatomy differ in
 * time. Null when the file is already there or has another shape.
 */
export function carriedPlaneIndices(previous: PlaneGuide, own: PlaneGuide): Record<string, number> | null {
	const shapeOf = (metadata: PlaneGuide): number[] => {
		const shape: number[] = Array.isArray(metadata?.shape) ? metadata.shape.map(Number) : [];
		return Array.isArray(metadata?.voxelToWorld) ? shape.slice(0, 3) : shape;
	};
	const [before, now] = [shapeOf(previous), shapeOf(own)];
	if (now.length < 3 || before.length !== now.length || before.some((size, axis) => size !== now[axis])) { return null; }
	const indices = sharedPlaneIndices(previous, own);
	const views = planeAxes(previous), ownViews = planeAxes(own);
	if (views.has('View') && ownViews.has('View')) {
		// Where the other views were left counts too: the file opens in one of them.
		for (const name of ['X', 'Y', 'Z']) {
			const value = previous?.selectedIndices?.[name];
			if (value !== undefined) { indices[name] = Number(value); }
		}
	}
	const shown = own?.selectedIndices ?? {};
	return Object.entries(indices).some(([name, value]) => shown[name] !== value) ? indices : null;
}

const turnOf = (metadata: PlaneGuide): number => Number(metadata?.turn) || 0;

const sameIndices = (a: Record<string, number>, b: Record<string, number>): boolean =>
	Object.keys({ ...a, ...b }).every(name => (a[name] ?? 0) === (b[name] ?? 0));

/**
 * How the viewer opens an array file, by its content where that was recognised,
 * else its name: as a volume of `volumeFormat`, or with the NumPy reader when
 * that is empty. A `rawVolume` can be read slice by slice.
 */
export function arrayDecodeOptions(resourceUri: string, formatHint?: string): { volumeFormat: string, rawVolume: boolean } {
	return { volumeFormat: volumeFormatOf(resourceUri, formatHint), rawVolume: isRawVolume(resourceUri, formatHint) };
}

/**
 * Volumes and NumPy stacks in the layer stack: a mask over its scan.
 *
 * Every volume keeps a processor, so following the base image to another slice
 * reads and inflates nothing again. They share a decode worker of their own,
 * because a decode worker holds one volume and the base image's must not lose
 * its volume to a layer.
 */
export class VolumeLayers {
	private readonly layers = new Map<string, VolumeLayer>();
	private workers: Workers | null = null;
	private guide: PlaneGuide = null;
	private following: Promise<void> | null = null;

	constructor(
		private readonly createProcessor: () => VolumeProcessor,
		private readonly createWorkers: () => Workers = () => {
			const volume = new DecodeWorkerClient();
			const raw = new FastRawWorkerClient(volume);
			return { raw, volume, dispose: () => { raw.dispose(); volume._teardown(); } };
		},
	) {}

	/** Decode `resourceUri` at the plane the base image shows. */
	async load(src: string, resourceUri: string, guide: PlaneGuide, rawLayout?: RawLayout): Promise<ActiveImage> {
		const processor = this.createProcessor();
		const options = { ...arrayDecodeOptions(resourceUri), ...(rawLayout ? { rawLayout } : {}) };
		this.workers ??= this.createWorkers();
		processor.decodeWorker = options.volumeFormat ? this.workers.volume : this.workers.raw;
		// The base's indices are a guess until this file's axes are known; the
		// decoder ignores axes it lacks and clamps the others.
		const guess = Object.fromEntries([...planeAxes(guide)].map(([name, axis]) => [name, axis.value]));
		const layer: VolumeLayer = { processor, src, options, shown: guess, turn: turnOf(guide) };
		await this.show(layer, guess);
		const shared = sharedPlaneIndices(guide, processor.metadata);
		const mismatched = [...planeAxes(processor.metadata)].some(([name, axis]) => axis.value !== (shared[name] ?? 0));
		if (mismatched) { await this.show(layer, shared); }
		layer.shown = shared;
		if (planeAxes(processor.metadata).size > 0) { this.layers.set(resourceUri, layer); }
		else if (this.layers.size === 0) { this.release(); }
		return processor.activeImage;
	}

	/** How the plane of a volume layer lies (`sides`), null when its file does not say; undefined for any other layer. */
	sidesOf(resourceUri: string): PatientSides | null | undefined {
		const layer = this.layers.get(resourceUri);
		return layer && (layer.processor.metadata?.sides ?? null);
	}

	/**
	 * Bring the volumes among `resourceUris` to the base's plane, reporting each
	 * one that moved, and let go of the others. While a step is decoding only
	 * the newest position is kept.
	 */
	follow(guide: PlaneGuide, resourceUris: ReadonlySet<string>, moved: (resourceUri: string, image: ActiveImage) => void): Promise<void> {
		for (const uri of this.layers.keys()) { if (!resourceUris.has(uri)) { this.layers.delete(uri); } }
		if (this.layers.size === 0) { this.release(); return Promise.resolve(); }
		this.guide = guide;
		this.following ??= this.catchUp(moved).finally(() => { this.following = null; });
		return this.following;
	}

	private async catchUp(moved: (resourceUri: string, image: ActiveImage) => void): Promise<void> {
		for (let settled = false; !settled;) {
			settled = true;
			for (const [uri, layer] of [...this.layers]) {
				const indices = sharedPlaneIndices(this.guide, layer.processor.metadata);
				const turn = turnOf(this.guide);
				if (turn === layer.turn && sameIndices(indices, layer.shown)) { continue; }
				settled = false;
				layer.shown = indices;
				layer.turn = turn;
				try {
					await this.show(layer, indices);
					if (this.layers.get(uri) === layer) { moved(uri, layer.processor.activeImage); }
				} catch (error) {
					console.error('Failed to move layer to the shown plane', uri, error);
					this.layers.delete(uri);
				}
			}
		}
	}

	private async show(layer: VolumeLayer, indices: Record<string, number>): Promise<void> {
		// An initial load is deferred, so nothing is rendered for the layer.
		(layer.processor as { _isInitialLoad?: boolean })._isInitialLoad = true;
		await layer.processor.load(layer.src, { ...layer.options, indices, turn: layer.turn });
	}

	private release(): void {
		this.workers?.dispose();
		this.workers = null;
	}
}
