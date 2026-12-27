/** The names each layered format has for a blend mode, and the mode the compositors draw for it. */

import { isDocumentBlendMode, type Layer, type LayerCompositing } from './layer-compositor.js';

export type BlendExportFormat = 'psd' | 'xcf' | 'kra' | 'ora';

interface DocumentMode {
	/** Compositor mode, where it is not the PSD name; null if there is none. */
	drawn?: string | null;
	psd?: string;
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
	{ drawn: 'gimp grain extract', kra: 'grain_extract', xcf: 46 },
	{ drawn: 'gimp grain merge', kra: 'grain_merge', xcf: 47 },
	{ psd: 'hue', kra: 'hue', xcf: 24, ora: 'svg:hue' },
	{ psd: 'saturation', kra: 'saturation', xcf: 25, ora: 'svg:saturation' },
	{ psd: 'color', kra: 'color', xcf: 26, ora: 'svg:color' },
	{ psd: 'luminosity', kra: 'luminize', xcf: 27, ora: 'svg:luminosity' },
];
/** Further GIMP modes with the same meaning, so an XCF layer reaches the other formats. */
const XCF_ALIASES: Record<number, number> = { 5: 45, 7: 33, 8: 34, 11: 24, 12: 25, 13: 26, 14: 27, 15: 41, 16: 42, 17: 43, 18: 44, 19: 45, 20: 46, 21: 47, 37: 24, 38: 25, 39: 26, 40: 27, 56: 27 };

/** The GIMP modes with a formula of their own: other formats have the entry of `MODES` in their place, if any. */
const GIMP_FORMULAS: Record<string, number[]> = {
	'gimp soft light': [5, 19, 45], 'gimp grain extract': [20, 46], 'gimp grain merge': [21, 47],
	'gimp hue': [11, 37], 'gimp saturation': [12, 38], 'gimp color': [13, 39], 'gimp value': [14, 40],
	'gimp luma darken': [54], 'gimp luma lighten': [55], 'gimp luminance': [56],
	'gimp lch hue': [24], 'gimp lch chroma': [25], 'gimp lch color': [26], 'gimp lch lightness': [27],
};
const drawnByGimpMode = new Map<string, string>(Object.entries(GIMP_FORMULAS).flatMap(([drawn, modes]) => modes.map(mode => [`gimp-${mode}`, drawn] as [string, string])));

/** GimpLayerMode numbers of GIMP 2.10 for the modes that every format has. */
export const GIMP_MODERN_MODES: Record<string, number> = { normal: 28, overlay: 23, multiply: 30, screen: 31, difference: 32, darken: 35, lighten: 36, exclusion: 52 };
const GIMP_MODE_NAMES = new Map<number, string>([
	[0, 'normal'], [3, 'multiply'], [4, 'screen'], [6, 'difference'], [9, 'darken'], [10, 'lighten'],
	// The default for new groups since GIMP 2.10.
	[61, 'pass through'],
	...Object.entries(GIMP_MODERN_MODES).map(([name, mode]) => [mode, name] as const),
]);

/** The name of a GimpLayerMode: the common one, or "gimp-" and its number. */
export function gimpBlendMode(mode: number): string { return GIMP_MODE_NAMES.get(mode) ?? `gimp-${mode}`; }

const GIMP_LINEAR_BLENDS = new Set([24, 25, 26, 27, 30, 33, 34, 41, 56]);

/**
 * How GIMP composites a layer of mode `mode` unless the layer says otherwise:
 * the modes of GIMP 2.10 mix by alpha in linear light, and all but Normal and
 * its kin draw only over what is already there.
 */
export function gimpCompositing(mode: number): LayerCompositing | undefined {
	const legacy = mode < 23, keepsAlpha = legacy ? mode > 2 : mode !== 28 && mode !== 29 && mode < 58;
	if (mode === 61 || legacy && !keepsAlpha) { return undefined; }
	return legacy ? { keepsAlpha, legacyAlpha: true } : { linearMix: true, linearBlend: GIMP_LINEAR_BLENDS.has(mode), keepsAlpha, unclamped: true };
}

const byName = new Map<string, DocumentMode>();
for (const mode of MODES) {
	for (const name of [mode.psd, mode.kra, `gimp-${mode.xcf}`, mode.ora, mode.ora?.replace('svg:', '')]) { if (name) { byName.set(name, mode); } }
}
for (const [alias, target] of Object.entries(XCF_ALIASES)) { byName.set(`gimp-${alias}`, byName.get(`gimp-${target}`)!); }

// Krita has two more names for Linear Dodge.
for (const name of ['add', 'plus']) { byName.set(name, byName.get('linear dodge')!); }

const byDrawnMode = new Map(MODES.map(mode => [drawnBy(mode), mode]));
// The raw sum and difference look the same as these where they stay in range.
for (const [drawn, [mode]] of Object.entries(GIMP_FORMULAS)) { if (!byDrawnMode.has(drawn)) { byDrawnMode.set(drawn, byName.get(`gimp-${mode}`)!); } }
byDrawnMode.set('add', byName.get('linear dodge')!);
byDrawnMode.set('subtract', byName.get('subtract')!);

function drawnBy(mode: DocumentMode): string | null { return mode.drawn === undefined ? mode.psd! : mode.drawn; }

const PASS_THROUGH_NAME = /^pass[ -]?through$/i;

/** The compositor mode for a mode name from any of the formats, or undefined if only Normal can stand in. */
export function drawnBlendMode(source: string | undefined): string | undefined {
	if (!source || PASS_THROUGH_NAME.test(source)) { return 'normal'; }
	const own = drawnByGimpMode.get(source);
	if (own) { return own; }
	const known = byName.get(source);
	if (known) { return drawnBy(known) ?? undefined; }
	return isDocumentBlendMode(source) ? source : undefined;
}

/** Whether the drawn mode follows the source application's formula. */
export function drawsBlendModeExactly(source: string | undefined): boolean {
	return drawnBlendMode(source) !== undefined;
}

/** The mode an imported layer is drawn with. The original stays in `sourceBlendMode`. */
export function importedBlendMode(source: string | undefined): string { return drawnBlendMode(source) ?? 'normal'; }

/** What a blend mode that is not drawn exactly looks like instead, for a warning. */
export function blendModeStandIn(source: string | undefined): string {
	return importedBlendMode(source).replace(/^photoshop-|^gimp /, '');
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
