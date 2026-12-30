/**
 * HEIC photos through a decoder the computer already has.
 *
 * The viewer ships no HEVC decoder (HEVC is patent-licensed). Rust reads the
 * HEIF container (crates/image-decoders/src/formats/heif.rs) and says where
 * the HEVC tiles are; WebCodecs hands them to the browser engine, which
 * passes them to the operating system or the GPU. Where the engine finds no
 * such decoder, the caller may ask the host instead (system-decode.ts).
 */

type Range = [offset: number, length: number];

export interface HeicPicture {
    /** Size after `transforms`. */
    width: number;
    height: number;
    storedWidth: number;
    storedHeight: number;
    codec: string;
    config: Range;
    bitDepth: number;
    tileWidth: number;
    tileHeight: number;
    columns: number;
    rows: number;
    tiles: Range[][];
    transforms: HeicTransform[];
    /** CICP code points of the container's `nclx` colour box. */
    colour: { primaries: number; transfer: number; matrix: number; fullRange: boolean } | null;
    /** CICP primaries matching the container's ICC profile. */
    iccPrimaries: number | null;
}

export type HeicTransform =
    | { rotate: 90 | 180 | 270 } // anticlockwise
    | { mirror: 'vertical' | 'horizontal' }
    | { crop: [x: number, y: number, width: number, height: number] };

export interface HeicPlan extends HeicPicture {
    alpha?: HeicPicture;
    premultiplied?: boolean;
}

/** No decoder on this side can show the picture; the file itself is fine. */
export class HevcUnavailableError extends Error {
    constructor(detail: string) {
        super(detail);
        this.name = 'HevcUnavailableError';
    }
}

/** A hardware decoder that stops answering must not leave the viewer loading. */
const DECODE_TIMEOUT_MS = 20_000;

const PRIMARIES: Record<number, string> = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' };
const TRANSFERS: Record<number, string> = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1', 16: 'pq', 18: 'hlg' };
const MATRICES: Record<number, string> = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' };

/** The container's colour description, which takes the place of the stream's own. */
export function heicColorSpace(picture: HeicPicture): VideoColorSpaceInit | undefined {
    const { colour, iccPrimaries } = picture;
    if (!colour && !iccPrimaries) return undefined;
    // An ICC profile describes the RGB result only: HEIF's defaults (BT.601
    // matrix, full range) cover the step before it.
    return {
        primaries: PRIMARIES[iccPrimaries ?? colour!.primaries] ?? null,
        transfer: (iccPrimaries ? 'iec61966-2-1' : TRANSFERS[colour!.transfer]) ?? null,
        matrix: colour ? MATRICES[colour.matrix] ?? null : 'smpte170m',
        fullRange: colour ? colour.fullRange : true,
    } as VideoColorSpaceInit;
}

function tileBytes(file: Uint8Array, ranges: Range[]): Uint8Array {
    if (ranges.length === 1) return file.subarray(ranges[0][0], ranges[0][0] + ranges[0][1]);
    const out = new Uint8Array(ranges.reduce((sum, range) => sum + range[1], 0));
    let at = 0;
    for (const [offset, length] of ranges) { out.set(file.subarray(offset, offset + length), at); at += length; }
    return out;
}

function context(width: number, height: number): OffscreenCanvasRenderingContext2D {
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not get canvas context');
    return ctx;
}

/** Decode every tile and draw it at its place in the stored (untransformed) picture. */
async function decodeTiles(file: Uint8Array, picture: HeicPicture, signal?: AbortSignal): Promise<OffscreenCanvasRenderingContext2D> {
    if (typeof VideoDecoder !== 'function') throw new HevcUnavailableError('this browser has no video decoder interface');
    const config: VideoDecoderConfig = {
        codec: picture.codec,
        codedWidth: picture.tileWidth,
        codedHeight: picture.tileHeight,
        description: file.slice(picture.config[0], picture.config[0] + picture.config[1]),
        colorSpace: heicColorSpace(picture),
    };
    let supported = false;
    try { supported = (await VideoDecoder.isConfigSupported(config)).supported === true; } catch { /* an unknown profile */ }
    if (!supported) throw new HevcUnavailableError(`the browser engine cannot decode ${picture.codec}`);
    signal?.throwIfAborted();

    const ctx = context(picture.storedWidth, picture.storedHeight);
    let shown = 0;
    let decoder: VideoDecoder | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
        await new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => reject(new HevcUnavailableError('the HEVC decoder did not answer')), DECODE_TIMEOUT_MS);
            onAbort = () => reject(signal!.reason);
            signal?.addEventListener('abort', onAbort, { once: true });
            decoder = new VideoDecoder({
                output: frame => {
                    // The timestamp carries the tile index: decoders may reorder.
                    const x = (frame.timestamp % picture.columns) * picture.tileWidth;
                    const y = Math.floor(frame.timestamp / picture.columns) * picture.tileHeight;
                    try {
                        ctx.drawImage(frame, x, y);
                        // Some WebCodecs versions ignore Display P3 primaries
                        // and return the P3 channel values in an SD video frame.
                        // Convert only those tiles. A correctly tagged frame
                        // has already been converted by drawImage.
                        if (config.colorSpace?.primaries === PRIMARIES[12] &&
                            config.colorSpace.transfer === 'iec61966-2-1' &&
                            frame.colorSpace.primaries !== PRIMARIES[12]) {
                            const w = Math.min(picture.tileWidth, picture.storedWidth - x);
                            const h = Math.min(picture.tileHeight, picture.storedHeight - y);
                            const pixels = ctx.getImageData(x, y, w, h);
                            ctx.putImageData(new ImageData(pixels.data, w, h, { colorSpace: 'display-p3' }), x, y);
                        }
                        shown++;
                    } catch (error) { reject(error); }
                    // Hardware decoders own few frames and stall until they are returned.
                    finally { frame.close(); }
                },
                error: error => reject(new HevcUnavailableError(error.message)),
            });
            decoder.configure(config);
            picture.tiles.forEach((ranges, index) => decoder!.decode(new EncodedVideoChunk({
                type: 'key', timestamp: index, data: tileBytes(file, ranges),
            })));
            decoder.flush().then(resolve, error => reject(new HevcUnavailableError(String(error?.message ?? error))));
        });
    } finally {
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
        if (decoder && decoder.state !== 'closed') decoder.close();
    }
    if (shown !== picture.tiles.length) {
        throw new HevcUnavailableError(`the HEVC decoder returned ${shown} of ${picture.tiles.length} tiles`);
    }
    return ctx;
}

/** Apply crop, rotation and mirroring in file order. */
export function applyHeicTransforms(source: OffscreenCanvasRenderingContext2D, transforms: HeicTransform[]): OffscreenCanvasRenderingContext2D {
    let current = source;
    for (const transform of transforms) {
        const { width: w, height: h } = current.canvas;
        let next: OffscreenCanvasRenderingContext2D;
        if ('crop' in transform) {
            const [x, y, width, height] = transform.crop;
            next = context(width, height);
            next.setTransform(1, 0, 0, 1, -x, -y);
        } else if ('mirror' in transform) {
            next = context(w, h);
            if (transform.mirror === 'vertical') next.setTransform(1, 0, 0, -1, 0, h);
            else next.setTransform(-1, 0, 0, 1, w, 0);
        } else {
            next = transform.rotate === 180 ? context(w, h) : context(h, w);
            if (transform.rotate === 90) next.setTransform(0, -1, 1, 0, 0, w);
            else if (transform.rotate === 180) next.setTransform(-1, 0, 0, -1, w, h);
            else next.setTransform(0, 1, -1, 0, h, 0);
        }
        next.drawImage(current.canvas, 0, 0);
        current = next;
    }
    return current;
}

async function readPicture(file: Uint8Array, picture: HeicPicture, signal?: AbortSignal): Promise<ImageData> {
    const ctx = applyHeicTransforms(await decodeTiles(file, picture, signal), picture.transforms);
    return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/**
 * The main picture as 8-bit sRGB with straight alpha, the way the browser
 * shows a JPEG. Throws `HevcUnavailableError` when this side has no decoder.
 */
export async function decodeHeic(file: Uint8Array, plan: HeicPlan, signal?: AbortSignal): Promise<{ image: ImageData; hasAlpha: boolean }> {
    const image = await readPicture(file, plan, signal);
    if (!plan.alpha) return { image, hasAlpha: false };
    // Alpha is a second grey picture. Joining it after the readback keeps the
    // colour under partial alpha exact.
    const alpha = await readPicture(file, plan.alpha, signal);
    if (alpha.width !== image.width || alpha.height !== image.height) return { image, hasAlpha: false };
    for (let i = 3; i < image.data.length; i += 4) {
        const a = alpha.data[i - 3];
        image.data[i] = a;
        if (plan.premultiplied && a > 0 && a < 255) {
            for (let c = i - 3; c < i; c++) image.data[c] = image.data[c] * 255 / a;
        }
    }
    return { image, hasAlpha: true };
}

/** What to tell the reader when neither the browser engine nor the host can decode. */
export function hevcUnavailableMessage(userAgent: string, systemError?: string): string {
    // VS Code's Electron lacks HEVC even where Chrome on the same computer has it.
    const advice = /Electron|\bCode\//.test(userAgent)
        ? 'The browser engine inside VS Code offers none. The website, images.f-kleinicke.de, may open the photo in Chrome or Edge on this computer.'
        : /Windows/.test(userAgent)
        ? 'On Windows, installing "HEVC Video Extensions" from the Microsoft Store usually adds one.'
        : /Mac OS X/.test(userAgent)
            ? 'macOS includes one, but this browser does not use it.'
            : 'On Linux this needs a graphics card and driver with HEVC support.';
    return 'this photo is HEVC-compressed, and no usable HEVC decoder was found. '
        + `The viewer does not include one because HEVC is patent-licensed. ${advice} `
        + 'Converting the photo to JPEG or PNG always works.'
        + (systemError ? ` (System converter: ${systemError})` : '');
}
