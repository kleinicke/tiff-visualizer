import { contentFormatMismatch } from '../../src/util/contentFormat.js';
import { extensionOf } from './format-registry.js';

/** Files that are often opened as images but hold something no decoder here reads. */
const OTHER_CONTENT: ReadonlyArray<readonly [name: string, offset: number, signature: string]> = [
	['a GIF', 0, 'GIF8'],
	['a PDF', 0, '%PDF-'],
	['a Canon CR2 raw photo', 8, 'CR\x02'],
	['a Canon CR3 raw photo', 4, 'ftypcrx '],
	['a Fujifilm raw photo', 0, 'FUJIFILMCCD-RAW'],
	['an NRRD volume', 0, 'NRRD000'],
	['a MetaImage header', 0, 'ObjectType = Image'],
	['an MRC map', 208, 'MAP '],
	['a MATLAB file', 0, 'MATLAB 5.0 MAT-file'],
	['a Parquet table', 0, 'PAR1'],
	['a 7z archive', 0, '7z\xbc\xaf\x27\x1c'],
	['compressed with bzip2', 0, 'BZh'],
	['compressed with zstd', 0, '\x28\xb5\x2f\xfd'],
	['compressed with xz', 0, '\xfd7zXZ\0'],
	['compressed with gzip', 0, '\x1f\x8b\x08'],
	['a ZIP archive', 0, 'PK\x03\x04'],
];

function byteCount(bytes: number): string {
	const units = ['bytes', 'KB', 'MB', 'GB'];
	const unit = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(1, bytes)) / 3));
	return `${(bytes / 1000 ** unit).toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

/**
 * What a file that would not open really is, from its first bytes; '' when
 * they say nothing the decoder's own message does not.
 */
export function describeUnreadableFile(path: string, prefix: Uint8Array): string {
	const text = String.fromCharCode(...prefix.subarray(0, 512));
	if (text.startsWith('version https://git-lfs.github.com/spec/')) {
		const size = Number(/^size (\d+)$/m.exec(text)?.[1]);
		return `This is a Git LFS pointer, not the image itself${size > 0 ? ` (${byteCount(size)})` : ''}. `
			+ 'Run "git lfs pull" in the repository to download it.';
	}
	if (/^(?:\xef\xbb\xbf)?\s*(?:<!doctype html|<html[\s>])/i.test(text)) {
		return 'This file is a web page, not an image. A download probably saved an error or sign-in page instead of the file.';
	}
	const extension = extensionOf(path);
	const named = extension ? `, although its name ends in ".${extension}"` : '';
	const other = OTHER_CONTENT.find(([, offset, signature]) => text.startsWith(signature, offset));
	// ZIP and gzip are also what NPZ, layered documents and .nii.gz are made of.
	if (other && !(/ZIP|gzip/.test(other[0]) && /^(?:npz|ora|kra|krz|afphoto|afdesign|afpub|af|gz)$/.test(extension))) {
		return `This file is ${other[0]}${named}. This viewer cannot open that.`;
	}
	const actual = contentFormatMismatch(path, prefix);
	return actual ? `This file contains ${actual.label} data${named}. Rename it to end in ".${actual.extension}" to open it.` : '';
}
