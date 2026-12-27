export interface StraightSamples { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number }

/** The RGBA samples of a frame decoded without premultiplying; null when it holds something else. */
export async function straightSamples(frame: VideoFrame): Promise<StraightSamples | null> {
    const format = String(frame.format);
    if (!/^(RGB|BGR)[AX]$/.test(format)) return null;
    if (!frame.visibleRect) return null;
    const { width, height } = frame.visibleRect;
    const data = new Uint8ClampedArray(width * height * 4);
    await frame.copyTo(data, { layout: [{ offset: 0, stride: width * 4 }] });
    const swap = format.startsWith('BGR');
    const opaque = format.endsWith('X');
    if (swap || opaque) {
        for (let i = 0; i < data.length; i += 4) {
            if (swap) { const blue = data[i]; data[i] = data[i + 2]; data[i + 2] = blue; }
            if (opaque) data[i + 3] = 255;
        }
    }
    return { data, width, height };
}

/**
 * The stored 8-bit samples of an image with alpha (PNG, WebP, AVIF). Canvas readback is
 * premultiplied, so under partial alpha it rounds colour (a stored
 * (81, 73, 142, α 175) reads back as (82, 73, 141)) and a fully transparent
 * pixel loses it. `ImageDecoder` can hand over straight alpha, and is faster
 * than a canvas round trip; where it is missing the canvas path remains.
 */
export async function decodeStraightAlpha(bytes: ArrayBuffer, type: string): Promise<StraightSamples | null> {
    if (typeof ImageDecoder !== 'function') return null;
    let decoder: ImageDecoder | null = null;
    let frame: VideoFrame | null = null;
    try {
        // premultiplyAlpha is in the WebCodecs spec but not yet in TS's DOM lib.
        const init = { data: bytes, type, premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
        decoder = new ImageDecoder(init as ImageDecoderInit);
        frame = (await decoder.decode()).image;
        return await straightSamples(frame);
    } catch (error) {
        console.warn('[decodeStraightAlpha] Straight-alpha decode unavailable, reading the canvas:', error);
        return null;
    } finally {
        frame?.close();
        decoder?.close();
    }
}

