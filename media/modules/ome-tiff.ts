"use strict";

import type { TagEntry } from './tiff-tag-utils.js';

export type OmeAxis = 'C' | 'Z' | 'T';

export interface OmeChannel {
	id?: string;
	name: string;
	color?: number;
	colorCss?: string;
	samplesPerPixel: number;
}

export interface OmeObjective {
	id?: string;
	manufacturer?: string;
	model?: string;
	serialNumber?: string;
	nominalMagnification?: number;
	lensNA?: number;
	immersion?: string;
	correction?: string;
}

export interface OmeCoordinates {
	c: number;
	z: number;
	t: number;
}

export interface OmeTiffData {
	ifd: number;
	firstC: number;
	firstZ: number;
	firstT: number;
	planeCount: number;
	fileName?: string;
	uuid?: string;
}

export interface OmePlaneSource extends OmeCoordinates {
	ifd: number;
	fileName?: string;
	uuid?: string;
}

export interface OmeMetadata {
	metadataFormat?: 'ImageJ';
	xml: string;
	creator?: string;
	uuid?: string;
	imageId?: string;
	imageName?: string;
	pixelsId?: string;
	dimensionOrder: string;
	sizeX: number;
	sizeY: number;
	sizeC: number;
	sizeZ: number;
	sizeT: number;
	/** Number of independently stored channel planes (RGB samples may share one plane). */
	planeSizeC: number;
	pixelType?: string;
	physicalSizeX?: number;
	physicalSizeXUnit?: string;
	physicalSizeY?: number;
	physicalSizeYUnit?: string;
	physicalSizeZ?: number;
	physicalSizeZUnit?: string;
	timeIncrement?: number;
	timeIncrementUnit?: string;
	channels: OmeChannel[];
	objective?: OmeObjective;
	objectiveSettingsId?: string;
	tiffData: OmeTiffData[];
	expectedPlaneCount: number;
	coordinateToIfd: Record<string, number>;
	ifdToCoordinate: Record<string, OmeCoordinates>;
	coordinateToPlane: Record<string, OmePlaneSource>;
	/** Every logical Image represented by the same OME-XML document. */
	images?: OmeMetadata[];
}

export interface OmeBinaryOnly {
	metadataFile: string;
	uuid?: string;
}

type Attributes = Record<string, string>;

function decodeXml(value: string): string {
	return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_whole, entity: string) => {
		const lower = entity.toLowerCase();
		if (lower === 'amp') { return '&'; }
		if (lower === 'lt') { return '<'; }
		if (lower === 'quot') { return '"'; }
		if (lower === 'apos') { return "'"; }
		const radix = lower.startsWith('#x') ? 16 : 10;
		const digits = lower.slice(radix === 16 ? 2 : 1);
		const codePoint = parseInt(digits, radix);
		return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : _whole;
	});
}

function parseAttributes(source: string): Attributes {
	const out: Attributes = {};
	const pattern = /([\w:.-]+)\s*=\s*(["'])([\s\S]*?)\2/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(source))) {
		const rawName = match[1];
		const localName = rawName.includes(':') ? rawName.slice(rawName.lastIndexOf(':') + 1) : rawName;
		out[localName] = decodeXml(match[3]);
	}
	return out;
}

function startTags(xml: string, localName: string): Attributes[] {
	const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`<(?:[\\w.-]+:)?${escaped}\\b([^>]*)>`, 'gi');
	const out: Attributes[] = [];
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(xml))) { out.push(parseAttributes(match[1])); }
	return out;
}

function firstStartTag(xml: string, localName: string): Attributes | null {
	return startTags(xml, localName)[0] || null;
}

function firstElementBody(xml: string, localName: string): string {
	const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(
		`<(?:[\\w.-]+:)?${escaped}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escaped}\\s*>`,
		'i',
	);
	return pattern.exec(xml)?.[1] || '';
}

function elements(xml: string, localName: string): { attributes: Attributes, body: string }[] {
	const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`<(?:[\\w.-]+:)?${escaped}\\b([^>]*?)(?:\\/\\s*>|>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escaped}\\s*>)`, 'gi');
	const out: { attributes: Attributes, body: string }[] = [];
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(xml))) { out.push({ attributes: parseAttributes(match[1]), body: match[2] || '' }); }
	return out;
}

function positiveInt(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeInt(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function finiteNumber(value: string | undefined): number | undefined {
	if (value === undefined || value === '') { return undefined; }
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

function coordinateKey(coordinates: OmeCoordinates): string {
	return `${coordinates.c},${coordinates.z},${coordinates.t}`;
}

function axisSize(metadata: Pick<OmeMetadata, 'planeSizeC' | 'sizeZ' | 'sizeT'>, axis: string): number {
	if (axis === 'C') { return metadata.planeSizeC; }
	if (axis === 'Z') { return metadata.sizeZ; }
	return metadata.sizeT;
}

function normalizedPlaneAxes(dimensionOrder: string): OmeAxis[] {
	const axes = dimensionOrder.toUpperCase().replace(/X|Y/g, '').split('')
		.filter((axis): axis is OmeAxis => axis === 'C' || axis === 'Z' || axis === 'T');
	for (const axis of ['Z', 'C', 'T'] as OmeAxis[]) {
		if (!axes.includes(axis)) { axes.push(axis); }
	}
	return axes;
}

function linearIndex(metadata: Pick<OmeMetadata, 'dimensionOrder' | 'planeSizeC' | 'sizeZ' | 'sizeT'>, coordinates: OmeCoordinates): number {
	let index = 0;
	let stride = 1;
	for (const axis of normalizedPlaneAxes(metadata.dimensionOrder)) {
		const value = axis === 'C' ? coordinates.c : axis === 'Z' ? coordinates.z : coordinates.t;
		index += value * stride;
		stride *= axisSize(metadata, axis);
	}
	return index;
}

function coordinatesForLinearIndex(metadata: Pick<OmeMetadata, 'dimensionOrder' | 'planeSizeC' | 'sizeZ' | 'sizeT'>, rawIndex: number): OmeCoordinates {
	let index = Math.max(0, rawIndex);
	const coordinates: OmeCoordinates = { c: 0, z: 0, t: 0 };
	for (const axis of normalizedPlaneAxes(metadata.dimensionOrder)) {
		const size = Math.max(1, axisSize(metadata, axis));
		const value = index % size;
		index = Math.floor(index / size);
		if (axis === 'C') { coordinates.c = value; }
		else if (axis === 'Z') { coordinates.z = value; }
		else { coordinates.t = value; }
	}
	return coordinates;
}

function channelIndexForFirstC(channels: OmeChannel[], firstC: number, planeSizeC: number): number {
	let sampleOffset = 0;
	for (let index = 0; index < channels.length; index++) {
		if (firstC === sampleOffset || firstC === index) { return index; }
		sampleOffset += Math.max(1, channels[index].samplesPerPixel);
	}
	// `Channel` elements are OPTIONAL. Clamping to `channels.length - 1` gave
	// -1 for a file that declares none, so every FirstC collapsed to 0 and all
	// of a 3-channel image's IFDs claimed the same coordinate. Without channel
	// descriptions, FirstC already IS the plane index.
	const upper = Math.max(channels.length, planeSizeC) - 1;
	return Math.max(0, Math.min(upper, firstC));
}

/** Convert the OME signed 32-bit RGBA integer to a CSS #RRGGBBAA color. */
export function omeColorToCss(color: number | undefined): string | undefined {
	if (!Number.isFinite(color)) { return undefined; }
	const rgba = Number(color) >>> 0;
	return `#${rgba.toString(16).padStart(8, '0')}`;
}

export function findOmeXmlInTags(tags: TagEntry[]): string | undefined {
	for (const tag of tags || []) {
		const isDescription = tag.tag === 270 || /(^|\b)ImageDescription\b/i.test(String(tag.name || ''));
		if (!isDescription) { continue; }
		const value = String(tag.value || '').replace(/^\uFEFF/, '').trim();
		if (/(?:<\?xml[\s\S]*?\?>\s*)?<(?:(?:[\w.-]+):)?OME\b/i.test(value)) { return value; }
	}
	return undefined;
}

/** The most TiffData planes mapped one by one, across a document's TiffData. */
const MAX_MAPPED_PLANES = 1 << 18;

function parseOmeImage(source: string, ome: Attributes, image: Attributes, imageBody: string): OmeMetadata | null {
	const pixelsBody = firstElementBody(imageBody, 'Pixels') || imageBody;
	const pixels = firstStartTag(imageBody, 'Pixels');
	if (!pixels) { return null; }

	const dimensionOrder = /^[XYZCT]{5}$/i.test(pixels.DimensionOrder || '')
		? pixels.DimensionOrder.toUpperCase()
		: 'XYZCT';
	const sizeC = positiveInt(pixels.SizeC, 1);
	const sizeZ = positiveInt(pixels.SizeZ, 1);
	const sizeT = positiveInt(pixels.SizeT, 1);

	const channelAttrs = startTags(pixelsBody, 'Channel');
	const channels: OmeChannel[] = channelAttrs.map((attrs, index) => {
		const color = finiteNumber(attrs.Color);
		return {
			id: attrs.ID,
			name: attrs.Name || attrs.Fluor || `Channel ${index + 1}`,
			color,
			colorCss: omeColorToCss(color),
			samplesPerPixel: positiveInt(attrs.SamplesPerPixel, 1),
		};
	});
	const storedChannelCount = channels.length || sizeC;
	const summedSamples = channels.reduce((sum, channel) => sum + channel.samplesPerPixel, 0);
	const planeSizeC = summedSamples === sizeC ? storedChannelCount : sizeC;

	const objectiveSettings = firstStartTag(imageBody, 'ObjectiveSettings');
	const objectiveSettingsId = objectiveSettings?.ID;
	const objectives = startTags(source, 'Objective');
	const objectiveAttrs = objectives.find(candidate => objectiveSettingsId && candidate.ID === objectiveSettingsId)
		|| objectives[0];
	const objective: OmeObjective | undefined = objectiveAttrs ? {
		id: objectiveAttrs.ID,
		manufacturer: objectiveAttrs.Manufacturer,
		model: objectiveAttrs.Model,
		serialNumber: objectiveAttrs.SerialNumber,
		nominalMagnification: finiteNumber(objectiveAttrs.NominalMagnification),
		lensNA: finiteNumber(objectiveAttrs.LensNA),
		immersion: objectiveAttrs.Immersion,
		correction: objectiveAttrs.Correction,
	} : undefined;

	const metadata: OmeMetadata = {
		xml: source,
		creator: ome.Creator,
		uuid: ome.UUID,
		imageId: image.ID,
		imageName: image.Name,
		pixelsId: pixels.ID,
		dimensionOrder,
		sizeX: positiveInt(pixels.SizeX, 1),
		sizeY: positiveInt(pixels.SizeY, 1),
		sizeC,
		sizeZ,
		sizeT,
		planeSizeC,
		pixelType: pixels.Type,
		physicalSizeX: finiteNumber(pixels.PhysicalSizeX),
		physicalSizeXUnit: pixels.PhysicalSizeXUnit,
		physicalSizeY: finiteNumber(pixels.PhysicalSizeY),
		physicalSizeYUnit: pixels.PhysicalSizeYUnit,
		physicalSizeZ: finiteNumber(pixels.PhysicalSizeZ),
		physicalSizeZUnit: pixels.PhysicalSizeZUnit,
		timeIncrement: finiteNumber(pixels.TimeIncrement),
		timeIncrementUnit: pixels.TimeIncrementUnit,
		channels,
		objective,
		objectiveSettingsId,
		tiffData: [],
		expectedPlaneCount: planeSizeC * sizeZ * sizeT,
		coordinateToIfd: {},
		ifdToCoordinate: {},
		coordinateToPlane: {},
	};

	metadata.tiffData = elements(pixelsBody, 'TiffData').map(element => {
		const attrs = element.attributes;
		const uuidElement = elements(element.body, 'UUID')[0];
		const uuid = uuidElement?.attributes || {};
		return {
			ifd: nonNegativeInt(attrs.IFD, 0),
			firstC: channelIndexForFirstC(channels, nonNegativeInt(attrs.FirstC, 0), metadata.planeSizeC),
			firstZ: nonNegativeInt(attrs.FirstZ, 0),
			firstT: nonNegativeInt(attrs.FirstT, 0),
			// Per the OME-TIFF specification, an attribute-free TiffData covers all
			// planes; once IFD is explicitly supplied, the default becomes one.
			planeCount: positiveInt(attrs.PlaneCount, attrs.IFD === undefined ? metadata.expectedPlaneCount : 1),
			fileName: uuid.FileName,
			uuid: uuidElement?.body.trim() || undefined,
		};
	});

	if (metadata.tiffData.length > 0) {
		// SizeT, SizeZ and PlaneCount come straight from the XML. A damaged
		// value (SizeT="10000000" with a bare <TiffData/>) made this loop build
		// tens of millions of map entries and the open never finished; no TIFF
		// holds that many pages, so planes past the budget keep the positional
		// mapping `omeCoordinatesToIfd` falls back to.
		let budget = MAX_MAPPED_PLANES;
		for (const mapping of metadata.tiffData) {
			const firstCoordinates = { c: mapping.firstC, z: mapping.firstZ, t: mapping.firstT };
			const firstLinear = linearIndex(metadata, firstCoordinates);
			// A TiffData carrying a FileName describes a plane in ANOTHER file,
			// and its IFD index is relative to that file. Letting those entries
			// into the local maps meant the last external entry claimed local
			// IFD 0: a 4D fileset reported its first page as C1/T42, so the Z
			// slider computed pages that did not exist and appeared to do
			// nothing, and a 2-channel fileset mapped both channels onto the one
			// page it actually contains. `coordinateToPlane` still records every
			// entry — that is the map the multi-file dataset path needs.
			// A fileset's TiffData reference every plane by UUID, INCLUDING the
			// planes in this very file. Treating a self-reference as external
			// emptied the local map, so a file that does contain its own pages
			// had to fall back to a positional guess. A reference is local when
			// it names no file, or when the UUID it names is this document's.
			const isLocal = !mapping.fileName
				|| (!!metadata.uuid && mapping.uuid === metadata.uuid);
			const planes = Math.min(mapping.planeCount, budget);
			budget -= planes;
			for (let offset = 0; offset < planes; offset++) {
				const coordinates = coordinatesForLinearIndex(metadata, firstLinear + offset);
				const ifd = mapping.ifd + offset;
				if (isLocal) {
					metadata.coordinateToIfd[coordinateKey(coordinates)] = ifd;
					metadata.ifdToCoordinate[String(ifd)] = coordinates;
				}
				metadata.coordinateToPlane[coordinateKey(coordinates)] = { ...coordinates, ifd, fileName: mapping.fileName, uuid: mapping.uuid };
			}
		}
	}

	return metadata;
}

export function parseOmeXmlImages(xml: string | undefined | null): OmeMetadata[] {
	const source = String(xml || '').replace(/^\uFEFF/, '').trim();
	if (!/<(?:(?:[\w.-]+):)?OME\b/i.test(source)) { return []; }
	const ome = firstStartTag(source, 'OME') || {};
	return elements(source, 'Image')
		.map(image => parseOmeImage(source, ome, image.attributes, image.body))
		.filter((image): image is OmeMetadata => !!image);
}

export function parseOmeXml(xml: string | undefined | null): OmeMetadata | null {
	const images = parseOmeXmlImages(xml);
	if (images.length === 0) { return null; }
	images[0].images = images.map(image => {
		const copy: OmeMetadata = { ...image };
		delete copy.images;
		return copy;
	});
	return images[0];
}

/**
 * The slice labels ImageJ keeps in its private IJMetadata tags.
 *
 * Tag 50839 holds the data: a header (magic plus one `type, count` pair per
 * kind of record) followed by the records, and tag 50838 lists the byte length
 * of the header and then of every record in order. A `labl` record is a UTF-16
 * string, in the file's byte order. In a hyperstack the labels are those of the
 * first Z/T plane's channels, which is where ImageJ users put channel names.
 *
 * Anything malformed yields an empty list rather than an error: names are a
 * convenience and the image must open without them.
 */
export function parseImageJLabels(tags: ReadonlyArray<{ tag: number | null; name: string; value: string }>): string[] {
	const find = (id: number) => (tags || []).find(entry => entry?.tag === id || entry?.name === `Unknown(${id})`);
	const numbers = (value: string | undefined) => (String(value || '').match(/\d+/g) || []).map(Number);
	const counts = numbers(find(50838)?.value);
	const bytes = Uint8Array.from(numbers(find(50839)?.value));
	if (counts.length < 2 || bytes.length < 4) { return []; }
	const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
	// "IJIJ" read as a big-endian integer; a little-endian file stores it reversed.
	const littleEndian = magic === 'JIJI';
	if (magic !== 'IJIJ' && !littleEndian) { return []; }

	const headerSize = counts[0];
	if (headerSize < 12 || (headerSize - 4) % 8 !== 0 || headerSize > bytes.length) { return []; }
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const labels: string[] = [];
	let countIndex = 1;
	let offset = headerSize;
	for (let position = 4; position < headerSize; position += 8) {
		const code = String.fromCharCode(bytes[position], bytes[position + 1], bytes[position + 2], bytes[position + 3]);
		const type = littleEndian ? [...code].reverse().join('') : code;
		const records = view.getUint32(position + 4, littleEndian);
		for (let record = 0; record < records; record++) {
			const length = counts[countIndex++];
			if (!Number.isInteger(length) || offset + length > bytes.length) { return labels; }
			if (type === 'labl') {
				let text = '';
				for (let at = offset; at + 1 < offset + length; at += 2) {
					text += String.fromCharCode(view.getUint16(at, littleEndian));
				}
				labels.push(text.replace(/\0+$/, '').trim());
			}
			offset += length;
		}
	}
	return labels;
}

/**
 * ImageJ hyperstacks store channel-fastest C/Z/T planes in TIFF IFD order.
 * `labels` are its slice labels (see `parseImageJLabels`); the first `C` of
 * them name the channels when there is one label per plane, or per channel.
 */
export function parseImageJMetadata(description: string, width: number, height: number, pageCount: number, labels: readonly string[] = []): OmeMetadata | null {
	if (!description.startsWith('ImageJ=')) { return null; }
	const fields = Object.fromEntries(description.replace(/\0/g, '').split(/\r?\n/).map(line => {
		const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)];
	}));
	const count = (key: string) => fields[key] === undefined ? 1 : Number(fields[key]);
	const c = count('channels'), z = count('slices'), t = count('frames');
	const planes = c * z * t;
	if (![c, z, t, width, height].every(value => Number.isSafeInteger(value) && value > 0)
		|| planes !== pageCount || Number(fields.images) !== planes) { return null; }
	const usable = labels.length === planes || labels.length === c;
	const channelNames = usable && labels.slice(0, c).some(label => !!label) ? labels.slice(0, c) : [];
	return {
		metadataFormat: 'ImageJ', xml: '', dimensionOrder: 'XYCZT',
		sizeX: width, sizeY: height, sizeC: c, planeSizeC: c, sizeZ: z, sizeT: t,
		channels: Array.from({ length: c }, (_unused, index) => ({ name: channelNames[index] || '', samplesPerPixel: 1 })),
		tiffData: [], expectedPlaneCount: planes,
		coordinateToIfd: {}, ifdToCoordinate: {}, coordinateToPlane: {},
	};
}

/** Locate the external metadata document referenced by a BinaryOnly OME block. */
export function parseOmeBinaryOnly(xml: string | undefined | null): OmeBinaryOnly | null {
	const source = String(xml || '').replace(/^\uFEFF/, '').trim();
	if (!/<(?:(?:[\w.-]+):)?OME\b/i.test(source)) { return null; }
	const binaryOnly = elements(source, 'BinaryOnly')[0]?.attributes;
	if (!binaryOnly?.MetadataFile) { return null; }
	return { metadataFile: binaryOnly.MetadataFile, uuid: binaryOnly.UUID };
}

/**
 * The page of the open file holding a plane, or null when the file does not
 * hold it. A plane the XML gives no page for is looked up by position, but not
 * when the XML says otherwise: that it is in another file of a set, or that the
 * page at that position is a different plane (an interrupted acquisition).
 */
export function omeCoordinatesToIfd(metadata: OmeMetadata, coordinates: OmeCoordinates, pageCount = Infinity): number | null {
	const safe: OmeCoordinates = {
		c: Math.max(0, Math.min(metadata.planeSizeC - 1, Math.trunc(coordinates.c))),
		z: Math.max(0, Math.min(metadata.sizeZ - 1, Math.trunc(coordinates.z))),
		t: Math.max(0, Math.min(metadata.sizeT - 1, Math.trunc(coordinates.t))),
	};
	const mapped = metadata.coordinateToIfd[coordinateKey(safe)];
	if (mapped !== undefined) { return mapped; }
	const positional = linearIndex(metadata, safe);
	if (positional >= pageCount || metadata.ifdToCoordinate[String(positional)]) { return null; }
	// Without any plane of its own, the open file cannot be told from the
	// others of its set, so position is all there is to go by.
	const knowsOwnPlanes = Object.keys(metadata.ifdToCoordinate).length > 0;
	return knowsOwnPlanes && metadata.coordinateToPlane[coordinateKey(safe)] ? null : positional;
}

/** "GFP is not in this file (it is in b.ome.tif)", for a plane without a page. */
export function omeMissingPlaneMessage(metadata: OmeMetadata, axis: OmeAxis, coordinates: OmeCoordinates): string {
	const index = coordinates[axis.toLowerCase() as keyof OmeCoordinates];
	const name = axis === 'C' ? metadata.channels[index]?.name || `Channel ${index + 1}` : `${axis} ${index + 1}`;
	const fileName = metadata.coordinateToPlane[coordinateKey(coordinates)]?.fileName;
	return `${name} is not in this file${fileName ? ` (it is in ${fileName})` : ''}`;
}

export function omeIfdToCoordinates(metadata: OmeMetadata, ifd: number): OmeCoordinates {
	return metadata.ifdToCoordinate[String(ifd)] || coordinatesForLinearIndex(metadata, ifd);
}
