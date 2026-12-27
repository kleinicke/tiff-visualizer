/**
 * The marker `decompress_block` and the DICOM codec dispatch use for a codec
 * that is not in this build. Changing it means changing `needed` in
 * `crates/image-decoders/src/formats/external_codec.rs` to match — the two
 * are one protocol. Kept free of imports so error handling can read the
 * marker without loading the codec module's glue.
 */
export const EXTERNAL_CODEC_PATTERN = /\[external-codec:([^\]]+)\]/;

/**
 * The codec named by an `[external-codec:…]` error, or null for any other
 * failure. A caller that gets null must NOT fetch the codec module: the decode
 * failed for some other reason and retrying would only download megabytes to
 * fail again.
 */
export function externalCodecName(error: unknown): string | null {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return EXTERNAL_CODEC_PATTERN.exec(message)?.[1] ?? null;
}
