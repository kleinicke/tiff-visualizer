/** What the metadata panel lists about a NumPy array or a volume beyond its pixels. */

const MAX_LISTED_ARRAYS = 100;
const DIRECTIONS: Record<string, string> = {
	L: 'left', R: 'right', P: 'posterior', A: 'anterior', I: 'inferior', S: 'superior',
};

const shapeText = (shape: unknown): string => Array.isArray(shape) ? (shape.length ? shape.join(' × ') : 'single value') : '';
/** Header numbers are often float32: show what was meant, not its rounding. */
const number = (value: unknown): string => typeof value === 'number' ? String(Number(value.toPrecision(7))) : '';

export function arrayFacts(metadata: Record<string, any> | null | undefined): Record<string, string> {
	const facts: Record<string, string> = {};
	if (!metadata) { return facts; }
	const add = (label: string, value: unknown) => {
		if (typeof value === 'string' && value) { facts[label] = value; }
	};
	add('Shape', shapeText(metadata.shape));

	// NumPy
	const arrays: any[] = Array.isArray(metadata.arrays) ? metadata.arrays : [];
	if (arrays.length > 1) { add('Array', metadata.array); }
	add('Field', metadata.field);
	add('Fields not shown', metadata.skippedFields);
	if (metadata.fortranOrder === true) { add('Order', 'Fortran (first axis fastest)'); }
	add('Unit', metadata.unit);
	add('Warning', metadata.warning);
	if (arrays.length > 1) {
		for (const entry of arrays.slice(0, MAX_LISTED_ARRAYS)) {
			add(`Member “${entry.name}”`, entry.unavailable ? `not shown: ${entry.unavailable}` : `${shapeText(entry.shape)}, ${entry.dtype}`);
		}
		if (arrays.length > MAX_LISTED_ARRAYS) { add('More members', String(arrays.length - MAX_LISTED_ARRAYS)); }
	}

	// NIfTI, NRRD, MetaImage and MRC
	if (Array.isArray(metadata.spacing) && metadata.spacing.length) {
		const unit = metadata.spatialUnit && metadata.spatialUnit !== 'unknown' ? ` ${metadata.spatialUnit}` : '';
		add('Voxel Size', metadata.spacing.slice(0, 3).map(number).join(' × ') + unit);
	}
	if (typeof metadata.axisCodes === 'string') {
		const [x, y, z] = [...metadata.axisCodes].map(code => DIRECTIONS[code] ?? code);
		add('Axis Directions', `${metadata.axisCodes} (x to ${x}, y to ${y}, slices to ${z})`);
	} else if (metadata.transform === 'none' && metadata.spacing?.length > 2) {
		add('Axis Directions', 'unknown (the file has no transform)');
	}
	if (metadata.transform && metadata.transform !== 'none') {
		add('Transform', metadata.space ? `${metadata.transform}, ${metadata.space}` : metadata.transform);
	}
	add('Time Step', metadata.timeStep !== undefined ? `${number(metadata.timeStep)} ${metadata.timeUnit ?? ''}`.trim() : '');
	if (metadata.slope !== undefined) { add('Scaling', `stored value × ${number(metadata.slope)} + ${number(metadata.intercept)}`); }
	if (Array.isArray(metadata.displayRange)) { add('Suggested Display Range', metadata.displayRange.map(number).join(' to ')); }
	add('Intent', [metadata.intent ?? (metadata.intentCode !== undefined ? `code ${metadata.intentCode}` : ''), metadata.intentName].filter(Boolean).join(', '));
	add('Stored Axes', metadata.storedAxes);
	add('Extended Header', metadata.extendedHeader);
	add('Description', metadata.description);
	const header = Object.entries(metadata.header ?? {});
	for (const [key, value] of header.slice(0, MAX_LISTED_ARRAYS)) { add(`Header “${key}”`, value); }
	if (header.length > MAX_LISTED_ARRAYS) { add('More Header Fields', String(header.length - MAX_LISTED_ARRAYS)); }
	return facts;
}
