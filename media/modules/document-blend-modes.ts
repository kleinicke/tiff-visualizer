/** The names each layered format has for a blend mode, and the mode the compositors draw for it. */

import { isDocumentBlendMode, type Layer } from './layer-compositor.js';

export type BlendExportFormat = 'psd' | 'xcf' | 'kra' | 'ora';

interface DocumentMode {
	/** Compositor mode, where it is not the PSD name; null if there is none. */
	drawn?: string | null;
	psd: string;
	/** Krita's KoCompositeOpRegistry id, as its own PSD import maps it. */
	kra: string;
	/** GimpLayerMode, as GIMP's PSD plug-in maps it (perceptual blending). */
	xcf: number;
	/** W3C compositing name, where one exists. */
	ora?: string;
}

const MODES: DocumentMode[] = [
	{ psd: 'dissolve', drawn: null, kra: 'dissolve', xcf: 1 },
	{ psd: 'color burn', kra: 'burn', xcf: 43, ora: 'svg:color-burn' },
	{ psd: 'linear burn', kra: 'linear_burn', xcf: 53 },
	{ psd: 'darker color', kra: 'darker color', xcf: 54 },
	{ psd: 'color dodge', kra: 'dodge', xcf: 42, ora: 'svg:color-dodge' },
	{ psd: 'linear dodge', kra: 'linear_dodge', xcf: 33, ora: 'svg:plus' },
	{ psd: 'lighter color', kra: 'lighter color', xcf: 55 },
	{ psd: 'soft light', kra: 'soft_light', xcf: 45, ora: 'svg:soft-light' },
	{ psd: 'hard light', kra: 'hard_light', xcf: 44, ora: 'svg:hard-light' },
	{ psd: 'vivid light', kra: 'vivid_light', xcf: 48 },
	{ psd: 'linear light', kra: 'linear light', xcf: 50 },
	{ psd: 'pin light', kra: 'pin_light', xcf: 49 },
	{ psd: 'hard mix', kra: 'hard_mix_photoshop', xcf: 51 },
	{ psd: 'subtract', drawn: 'photoshop-subtract', kra: 'subtract', xcf: 34 },
	{ psd: 'divide', drawn: 'photoshop-divide', kra: 'divide', xcf: 41 },
	{ psd: 'hue', kra: 'hue', xcf: 24, ora: 'svg:hue' },
	{ psd: 'saturation', kra: 'saturation', xcf: 25, ora: 'svg:saturation' },
	{ psd: 'color', kra: 'color', xcf: 26, ora: 'svg:color' },
	{ psd: 'luminosity', kra: 'luminize', xcf: 27, ora: 'svg:luminosity' },
];
/** Further GIMP modes with the same meaning, so an XCF layer reaches the other formats. */
const XCF_ALIASES: Record<number, number> = { 7: 33, 8: 34, 11: 24, 12: 25, 13: 26, 14: 27, 15: 41, 16: 42, 17: 43, 18: 44, 19: 45, 37: 24, 38: 25, 39: 26, 40: 27, 56: 27 };

/**
 * GIMP modes with a formula of their own: hue, saturation, color and value in
 * HSV or LCh, soft light without the square root, and luminance weights that
 * are not Photoshop's.
 */
const GIMP_VARIANTS = new Set([11, 12, 13, 14, 19, 24, 25, 26, 27, 37, 38, 39, 40, 45, 54, 55, 56].map(mode => `gimp-${mode}`));

const byName = new Map<string, DocumentMode>();
for (const mode of MODES) {
	for (const name of [mode.psd, mode.kra, `gimp-${mode.xcf}`, mode.ora, mode.ora?.replace('svg:', '')]) { if (name) { byName.set(name, mode); } }
}
for (const [alias, target] of Object.entries(XCF_ALIASES)) { byName.set(`gimp-${alias}`, byName.get(`gimp-${target}`)!); }

// Krita has two more names for Linear Dodge.
for (const name of ['add', 'plus']) { byName.set(name, byName.get('linear dodge')!); }

const byDrawnMode = new Map(MODES.map(mode => [drawnBy(mode), mode]));
// The raw sum and difference look the same as these where they stay in range.
byDrawnMode.set('add', byName.get('linear dodge')!);
byDrawnMode.set('subtract', byName.get('subtract')!);

function drawnBy(mode: DocumentMode): string | null { return mode.drawn === undefined ? mode.psd : mode.drawn; }

const PASS_THROUGH_NAME = /^pass[ -]?through$/i;

/** The compositor mode for a mode name from any of the formats, or undefined if only Normal can stand in. */
export function drawnBlendMode(source: string | undefined): string | undefined {
	if (!source || PASS_THROUGH_NAME.test(source)) { return 'normal'; }
	const known = byName.get(source);
	if (known) { return drawnBy(known) ?? undefined; }
	return isDocumentBlendMode(source) ? source : undefined;
}

/** Whether the drawn mode follows the source application's formula. */
export function drawsBlendModeExactly(source: string | undefined): boolean {
	return drawnBlendMode(source) !== undefined && !GIMP_VARIANTS.has(source || '');
}

/** The mode an imported layer is drawn with. The original stays in `sourceBlendMode`. */
export function importedBlendMode(source: string | undefined): string { return drawnBlendMode(source) ?? 'normal'; }

/** What a blend mode that is not drawn exactly looks like instead, for a warning. */
export function blendModeStandIn(source: string | undefined): string {
	return importedBlendMode(source).replace('photoshop-', '');
}

/**
 * The document's own mode of a layer that is drawn as Normal only because the
 * compositors lack it; undefined once the user picked a mode (which clears
 * `sourceBlendMode`) and for modes that are drawn.
 */
export function undrawnSourceMode(layer: Layer): string | undefined {
	const source = layer.sourceBlendMode;
	return source && (layer.blendMode || 'normal') === 'normal' && drawnBlendMode(source) === undefined ? source : undefined;
}

/**
 * The name to write for a layer's mode, or undefined when `format` has no equal
 * mode. Normal and the modes every format has, Multiply
 * to Exclusion, are left to the writers.
 */
export function exportedSourceMode(layer: Layer, format: BlendExportFormat): string | number | undefined {
	const source = undrawnSourceMode(layer);
	const mode = source ? byName.get(source) : byDrawnMode.get(layer.blendMode || 'normal');
	if (format === 'xcf') {
		// A GIMP mode keeps its exact variant (legacy, HSV or LCh) in a new XCF.
		const original = source ?? (mode && byName.get(layer.sourceBlendMode || '') === mode ? layer.sourceBlendMode : undefined);
		const own = /^gimp-(\d+)$/.exec(original || '');
		if (own) { return Number(own[1]); }
	}
	return mode?.[format];
}

/** The layer's mode as its document or the menu names it, when `format` can only write Normal instead. */
export function droppedBlendMode(layer: Layer, format: BlendExportFormat): string | undefined {
	const mode = layer.blendMode || 'normal', source = undrawnSourceMode(layer);
	if (exportedSourceMode(layer, format) !== undefined || !source && (mode === 'normal' || isDocumentBlendMode(mode) && !byDrawnMode.has(mode))) { return undefined; }
	return source ?? (byDrawnMode.has(mode) ? blendModeStandIn(mode) : mode);
}
