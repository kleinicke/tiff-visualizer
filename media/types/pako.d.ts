declare module 'pako' {
    function inflate(data: Uint8Array | ArrayBuffer, options?: { to?: 'string' }): Uint8Array;
    function inflateRaw(data: Uint8Array | ArrayBuffer, options?: { to?: 'string' }): Uint8Array;
    function deflate(data: Uint8Array | ArrayBuffer, options?: unknown): Uint8Array;
    function deflateRaw(data: Uint8Array | ArrayBuffer, options?: unknown): Uint8Array;

    /** Streaming inflate: `onData` receives each full output chunk. */
    class Inflate {
        constructor(options?: { chunkSize?: number });
        err: number;
        msg: string;
        onData: (chunk: Uint8Array) => void;
        push(data: Uint8Array | ArrayBuffer, finish?: boolean): boolean;
    }

    const pako: { inflate: typeof inflate; inflateRaw: typeof inflateRaw; deflate: typeof deflate; deflateRaw: typeof deflateRaw };
    export default pako;
    export { Inflate, inflate, inflateRaw, deflate, deflateRaw };
}
