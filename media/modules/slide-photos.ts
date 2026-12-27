/**
 * Photos a slide scanner stores beside the picture: the slide's label and the
 * slide as a whole. They show in a panel of their own; the image stays.
 */
import { mountView } from '../../ui/mount.js';
import SlidePhotos from '../../ui/components/SlidePhotos.svelte';
import type { SlidePhoto } from './czi-photos.js';

export interface SlidePhotosModel {
	visible: boolean;
	photos: { name: string, canvas: HTMLCanvasElement | null, error: string }[];
	close(): void;
}

export class SlidePhotosPanel {
	private view: ReturnType<typeof mountView<SlidePhotosModel>> | null = null;
	private model: SlidePhotosModel = { visible: false, photos: [], close: () => this.close() };
	private opened: readonly SlidePhoto[] | null = null;

	open(photos: readonly SlidePhoto[]): void {
		if (this.opened !== photos) {
			this.opened = photos;
			this.model.photos = photos.map(({ name }): SlidePhotosModel['photos'][number] => ({ name, canvas: null, error: '' }));
			photos.forEach((photo, index) => {
				const settle = (result: { canvas?: HTMLCanvasElement, error?: string }) => {
					if (this.opened !== photos) { return; }
					this.model.photos = this.model.photos.map((entry, at) => at === index ? { ...entry, ...result } : entry);
					this.render();
				};
				photo.read().then(canvas => settle({ canvas }),
					error => settle({ error: `Could not be read: ${error instanceof Error ? error.message : String(error)}` }));
			});
		}
		this.model.visible = true;
		this.render();
	}

	close(): void {
		if (!this.view) { return; }
		this.model.visible = false;
		// The next file has photos of its own.
		this.model.photos = [];
		this.opened = null;
		this.render();
	}

	private render(): void {
		const model = { ...this.model };
		if (this.view) { this.view.update(model); } else { this.view = mountView(SlidePhotos, model); }
	}
}
