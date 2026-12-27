/**
 * Reads the sensor values of one camera raw photo and is thrown away: that
 * frees the decoder's memory (several times the file), and a damaged file
 * that makes the decoder panic takes nothing else down.
 */
import { decode_camera_raw, initSync } from './wasm/raw-wasm.js';

// See decode-worker.ts for why `self` is untyped.
declare const self: any;

self.onmessage = ({ data: { module, file } }: MessageEvent<{ module: WebAssembly.Module; file: ArrayBuffer }>) => {
	try {
		initSync({ module });
		const photo = decode_camera_raw(new Uint8Array(file));
		const { width, height, channels } = photo;
		const metadata = JSON.parse(photo.metadata);
		let data: Uint16Array;
		if (photo.is_float) {
			// Drawing and the readout work on whole numbers; the white level fills their range.
			const floats: Float32Array = photo.take_f32();
			const { black, white } = metadata;
			const scale = 65535 / Math.max(white, Number.MIN_VALUE);
			data = Uint16Array.from(floats, value => Math.max(0, Math.min(65535, Math.round(value * scale))));
			Object.assign(metadata, { black: black * scale, white: 65535, bits: 16 });
		} else {
			data = photo.take_u16();
		}
		self.postMessage({ ok: true, photo: { width, height, channels, data, ...metadata } }, [data.buffer]);
	} catch (error) {
		self.postMessage({ ok: false, error: String((error as Error)?.message ?? error) });
	}
};
