/**
 * Asks the extension host to decode a file with a tool of the operating
 * system (src/imagePreview/system-image-decoder.ts). Only a host that has such
 * a tool offers it, through the `systemImageDecoder` setting; the website and
 * the embedded viewers have none.
 */

import { extensionOf } from './format-registry.js';

type HostChannel = { postMessage: (message: unknown) => unknown };

/** The host's own limit is shorter; this one covers a host that went away. */
const ANSWER_TIMEOUT_MS = 90_000;

let channel: HostChannel | null = null;
let nextId = 1;

export function setSystemDecodeChannel(host: HostChannel | null): void {
    channel = host;
}

export function systemDecodeAvailable(): boolean {
    return channel !== null;
}

/** The file as PNG bytes; the ending of `name` tells the tool what it holds. Rejects with the host's reason. */
export function requestSystemDecode(bytes: Uint8Array, signal?: AbortSignal, name = ''): Promise<Uint8Array> {
    const host = channel;
    if (!host) return Promise.reject(new Error('no system decoder is available'));
    const id = `system-decode-${nextId++}`;
    return new Promise((resolve, reject) => {
        const finish = (settle: () => void) => {
            clearTimeout(timer);
            window.removeEventListener('message', onMessage);
            signal?.removeEventListener('abort', onAbort);
            settle();
        };
        const onMessage = ({ data }: MessageEvent) => {
            if (data?.type !== 'systemDecodeResult' || data.id !== id) return;
            finish(() => data.bytes ? resolve(new Uint8Array(data.bytes)) : reject(new Error(String(data.error || 'the system decoder failed'))));
        };
        const onAbort = () => finish(() => reject(signal!.reason));
        const timer = setTimeout(() => finish(() => reject(new Error('the system decoder did not answer'))), ANSWER_TIMEOUT_MS);
        window.addEventListener('message', onMessage);
        signal?.addEventListener('abort', onAbort, { once: true });
        host.postMessage({ type: 'systemDecodeRequest', id, bytes, extension: extensionOf(name) });
    });
}
