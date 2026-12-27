"use strict";

/**
 * What a decoder reports when it could read only part of a file: a download
 * cut short, a render still being written, a damaged block. The samples are
 * the full size; the missing ones are NaN in float images and 0 in integer
 * ones, and neither counts for the reported range.
 */
export interface IncompleteImage {
	present: number;
	total: number;
	unit: 'rows' | 'tiles';
}

/** `value` when it is a well-formed report, however it crossed the worker. */
export function incompleteImage(value: unknown): IncompleteImage | null {
	const report = value as Partial<IncompleteImage> | null | undefined;
	return report && Number.isFinite(report.present) && Number.isFinite(report.total)
		&& report.present! < report.total! && (report.unit === 'rows' || report.unit === 'tiles')
		? report as IncompleteImage : null;
}

/** The report about the image a format's processor holds, wherever it keeps it. */
export function shownIncomplete(processor: object | null | undefined): IncompleteImage | null {
	const { rawTiffData, _lastRaw, metadata } = (processor ?? {}) as Record<string, any>;
	return incompleteImage(rawTiffData?.incomplete ?? _lastRaw?.incomplete ?? _lastRaw?.metadata?.incomplete ?? metadata?.incomplete);
}

/** The report of a raster with `present` of its `total` rows; undefined when they are all there. */
export function missingRows(present: number, total: number): IncompleteImage | undefined {
	return present < total ? { present, total, unit: 'rows' } : undefined;
}

/** The one sentence about it, for the notice and the metadata panel. */
export function incompleteImageText({ present, total, unit }: IncompleteImage): string {
	return `Only ${present.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${unit} could be read`;
}

/**
 * Tell the user, once per opened file, that the image shown is not complete.
 * Processors call this where they report the format of an initial load. The
 * wording leaves open why: the file may simply still be being written.
 */
export function reportIncompleteImage(host: { postMessage: (message: any) => any } | null | undefined, value: unknown): void {
	const report = incompleteImage(value);
	if (!report || !host) { return; }
	host.postMessage({
		type: 'showMessage',
		level: 'warning',
		message: `${incompleteImageText(report)}. The file may be cut off or still being written; the rest of the image is empty.`,
	});
}

/**
 * What a decoder's metadata adds to the metadata panel: its text and numbers
 * under their own names, and the report of an incomplete image as a sentence.
 */
export function extraMetadataFields(metadata: Record<string, any> | null | undefined): Record<string, string> {
	const fields: Record<string, string> = {};
	const incomplete = incompleteImage(metadata?.incomplete);
	if (incomplete) { fields['Incomplete'] = incompleteImageText(incomplete); }
	for (const [name, value] of Object.entries(metadata ?? {})) {
		if (typeof value === 'string' || typeof value === 'number') { fields[name] = String(value); }
	}
	return fields;
}
