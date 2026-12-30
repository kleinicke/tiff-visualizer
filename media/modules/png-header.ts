/**
 * An already probed PNG header can tell us to start the exact sample
 * decoder during the file read. This is only a scheduling hint. The PNG
 * processor checks the actual file again, including transparency and APNG.
 * Ordinary 8-bit photos should never start a worker on the strength of the
 * filename alone.
 */
export function pngNeedsWorker(bytes?: Uint8Array): boolean {
	if (!bytes || bytes.byteLength < 29 || bytes[24] === 8) { return false; }
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a
		&& header.getUint32(8) === 13 && header.getUint32(12) === 0x49484452
		&& (bytes[24] === 16 || bytes[24] === 4 || bytes[24] === 2 || bytes[24] === 1);
}
