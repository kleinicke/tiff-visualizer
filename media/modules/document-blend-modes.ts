/** Blend modes of layered documents that the compositors draw as Normal, and how each export format names them. */

import { isDocumentBlendMode, type Layer } from './layer-compositor.js';

export type BlendExportFormat = 'psd' | 'xcf' | 'kra' | 'ora';

interface DocumentMode {
	psd: string;
	/** Krita's KoCompositeOpRegistry id, as its own PSD import maps it. */
	kra: string;
	/** GimpLayerMode, as GIMP's PSD plug-in maps it (perceptual blending). */
	xcf: number;
	/** W3C compositing name, where one exists. */
	ora?: string;
}

const MODES: DocumentMode[] = [
	{ psd: 'dissolve', kra: 'dissolve', xcf: 1 },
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
	{ psd: 'subtract', kra: 'subtract', xcf: 34 },
	{ psd: 'divide', kra: 'divide', xcf: 41 },
	{ psd: 'hue', kra: 'hue', xcf: 24, ora: 'svg:hue' },
	{ psd: 'saturation', kra: 'saturation', xcf: 25, ora: 'svg:saturation' },
	{ psd: 'color', kra: 'color', xcf: 26, ora: 'svg:color' },
	{ psd: 'luminosity', kra: 'luminize', xcf: 27, ora: 'svg:luminosity' },
];
/** Further GIMP modes with the same meaning, so an XCF layer reaches the other formats. */
const XCF_ALIASES: Record<number, number> = { 7: 33, 8: 34, 11: 24, 12: 25, 13: 26, 14: 27, 15: 41, 16: 42, 17: 43, 18: 44, 19: 45, 37: 24, 38: 25, 39: 26, 40: 27, 56: 27 };

const byName = new Map<string, DocumentMode>();
for (const mode of MODES) {
	for (const name of [mode.psd, mode.kra, `gimp-${mode.xcf}`, mode.ora, mode.ora?.replace('svg:', '')]) { if (name) { byName.set(name, mode); } }
}
for (const [alias, target] of Object.entries(XCF_ALIASES)) { byName.set(`gimp-${alias}`, byName.get(`gimp-${target}`)!); }

const PASS_THROUGH_NAME = /^pass[ -]?through$/i;

/**
 * The document's own mode of a layer that is drawn as Normal only because the
 * compositors lack it; undefined once the user picked a mode (which clears
 * `sourceBlendMode`) and for modes that are drawn as they are.
 */
export function undrawnSourceMode(layer: Layer): string | undefined {
	const source = layer.sourceBlendMode;
	if (!source || (layer.blendMode || 'normal') !== 'normal' || isDocumentBlendMode(source) || PASS_THROUGH_NAME.test(source)) { return undefined; }
	return source;
}

/** The mode id to write for such a layer, or undefined when `format` has no equal mode. */
export function exportedSourceMode(layer: Layer, format: BlendExportFormat): string | number | undefined {
	const source = undrawnSourceMode(layer);
	if (!source) { return undefined; }
	const known = byName.get(source)?.[format];
	if (known !== undefined) {
		// A GIMP mode keeps its exact variant (legacy, HSV or LCh) in a new XCF.
		const own = format === 'xcf' ? /^gimp-(\d+)$/.exec(source) : null;
		return own ? Number(own[1]) : known;
	}
	if (format === 'xcf') { const own = /^gimp-(\d+)$/.exec(source); return own ? Number(own[1]) : undefined; }
	return undefined;
}
