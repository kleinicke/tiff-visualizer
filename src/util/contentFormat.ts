import { resolveFormat, volumeFormatOf } from '../../media/modules/format-registry';
import { sniffImageFormat, type DetectedImageFormat } from './imageFormatSniffer';

/**
 * The format of a file whose name says otherwise (a PNG called `scan.tif`) or
 * says nothing the viewer knows (`stack.ome`, `scan.dcm.1`); null when name
 * and leading bytes agree or the bytes are not distinctive.
 */
export function contentFormatMismatch(path: string, prefix: Uint8Array): DetectedImageFormat | null {
	const detected = sniffImageFormat(prefix, path);
	if (!detected) { return null; }
	const named = resolveFormat(path);
	const actual = resolveFormat('', detected.hint);
	if (!actual) { return null; }
	if (named?.kind === actual.kind && named.layeredFormat === actual.layeredFormat
		&& (actual.kind !== 'npy' || volumeFormatOf(path) === volumeFormatOf('', detected.hint))) { return null; }
	return detected;
}
