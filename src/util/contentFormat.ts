import { resolveFormat } from '../../media/modules/format-registry';
import { sniffImageFormat, type DetectedImageFormat } from './imageFormatSniffer';

/**
 * The format of a file whose name says otherwise (a PNG called `scan.tif`) or
 * says nothing the viewer knows (`stack.ome`, `scan.dcm.1`); null when name
 * and leading bytes agree or the bytes are not distinctive.
 */
export function contentFormatMismatch(path: string, prefix: Uint8Array): DetectedImageFormat | null {
	const detected = sniffImageFormat(prefix);
	if (!detected) { return null; }
	const named = resolveFormat(path);
	const actual = resolveFormat('', detected.hint);
	if (!actual) { return null; }
	const isNifti = /\.nii(?:\.gz)?$/i.test(path);
	if (named?.kind === actual.kind && named.layeredFormat === actual.layeredFormat
		&& (actual.kind !== 'npy' || isNifti === (detected.hint === 'nii'))) { return null; }
	// Dual files start as a TIFF and are also valid DICOM: go by their name.
	if (named?.kind === 'dicom' && String.fromCharCode(...prefix.subarray(128, 132)) === 'DICM') { return null; }
	return detected;
}
