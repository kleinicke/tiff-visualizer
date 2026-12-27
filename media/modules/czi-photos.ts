/** The pictures a slide scanner attaches to a CZI file, ready to show. */
import type { DecodedPhoto } from './czi-source.js';

export interface SlidePhoto {
	name: string;
	read(): Promise<HTMLCanvasElement>;
}

/** A photo as it is stored: 8-bit samples unchanged, deeper ones up to their brightest. */
export async function photoCanvas(photo: Blob | DecodedPhoto): Promise<HTMLCanvasElement> {
	const canvas = document.createElement('canvas');
	if (photo instanceof Blob) {
		const bitmap = await createImageBitmap(photo);
		canvas.width = bitmap.width; canvas.height = bitmap.height;
		canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
		bitmap.close();
		return canvas;
	}
	const { width, height, channels, data } = photo;
	canvas.width = width; canvas.height = height;
	const white = photo.numericDomain.typeMax === 255 ? 255 : photo.stats?.max || photo.numericDomain.typeMax;
	const image = new ImageData(width, height);
	const colour = channels >= 3;
	for (let pixel = 0; pixel < width * height; pixel++) {
		for (let c = 0; c < 3; c++) { image.data[pixel * 4 + c] = data[pixel * channels + (colour ? c : 0)] / white * 255; }
		image.data[pixel * 4 + 3] = 255;
	}
	canvas.getContext('2d')!.putImageData(image, 0, 0);
	return canvas;
}
