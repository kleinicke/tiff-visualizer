/** Asks how the samples of a file without a header are laid out. */
import { mountView } from '../../ui/mount.js';
import RawLayoutForm from '../../ui/components/RawLayout.svelte';
import { RAW_TYPES, type RawLayout, type RawType } from '../../shared/raw-layout.js';

const RAW_TYPE_CODES = Object.keys(RAW_TYPES) as RawType[];
export interface RawLayoutRequest {
	name: string;
	size: number;
	layout: RawLayout;
	/** The file is on screen already, so the form stays open to try other answers. */
	shown: boolean;
	apply(layout: RawLayout): void;
}
export interface RawLayoutModel {
	request: RawLayoutRequest | null;
	types: readonly RawType[];
	close(): void;
}

export class RawLayoutPanel {
	private view: ReturnType<typeof mountView<RawLayoutModel>> | null = null;

	open(request: RawLayoutRequest): void {
		this.show({
			...request,
			apply: layout => {
				if (!request.shown) { this.close(); }
				request.apply(layout);
			},
		});
	}

	close(): void { if (this.view) { this.show(null); } }

	private show(request: RawLayoutRequest | null): void {
		const model: RawLayoutModel = { request, types: RAW_TYPE_CODES, close: () => this.close() };
		if (this.view) { this.view.update(model); } else { this.view = mountView(RawLayoutForm, model); }
	}
}
