/**
 * The little XML the viewer needs to read image metadata (OME-XML, GDAL): find
 * elements by local name, with their attributes and body. Attribute values may
 * hold a literal `>`, as XML allows, and commented-out elements are not read.
 * Not a general parser: elements of one name are expected not to nest.
 */

export type XmlAttributes = Record<string, string>;

export interface XmlElement {
	attributes: XmlAttributes;
	body: string;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The rest of a start tag after its name; a quoted value is taken whole. */
const TAG_REST = `(?:[^>"']|"[^"]*"|'[^']*')`;

export function decodeXmlEntities(value: string): string {
	return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
		const lower = entity.toLowerCase();
		if (!lower.startsWith('#')) { return NAMED_ENTITIES[lower]; }
		const codePoint = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
		return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : whole;
	});
}

/** Drop comments, which can hold elements that must not be read. */
export function stripXmlComments(xml: string): string {
	return xml.includes('<!--') ? xml.replace(/<!--[\s\S]*?-->/g, '') : xml;
}

/** Attributes by local name, with their entities decoded. */
export function xmlAttributes(source: string): XmlAttributes {
	const attributes: XmlAttributes = {};
	const pattern = /([\w:.-]+)\s*=\s*(["'])([\s\S]*?)\2/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(source))) {
		attributes[match[1].slice(match[1].lastIndexOf(':') + 1)] = decodeXmlEntities(match[3]);
	}
	return attributes;
}

/** The attributes of every start tag with this local name. */
export function xmlStartTags(xml: string, localName: string): XmlAttributes[] {
	const pattern = new RegExp(`<(?:[\\w.-]+:)?${localName}(?![\\w:.-])(${TAG_REST}*)>`, 'gi');
	return Array.from(xml.matchAll(pattern), match => xmlAttributes(match[1]));
}

/** Every element with this local name. The body is the source text between its tags. */
export function xmlElements(xml: string, localName: string): XmlElement[] {
	const pattern = new RegExp(
		`<(?:[\\w.-]+:)?${localName}(?![\\w:.-])(${TAG_REST}*?)(?:\\/\\s*>|>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${localName}\\s*>)`, 'gi');
	return Array.from(xml.matchAll(pattern), match => ({ attributes: xmlAttributes(match[1]), body: match[2] || '' }));
}
