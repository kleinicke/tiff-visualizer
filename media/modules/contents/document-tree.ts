/**
 * XML and JSON documents as rows of a tree and as indented text. Metadata is
 * often stored as one long line of either: OME-XML in a TIFF, the settings of
 * a microscope, a JSON string in HDF5.
 */
import type { TagEntry } from '../tiff-tag-utils.js';

export type DocumentKind = 'xml' | 'json';

/** Documents longer than this are shown as text only. */
const TREE_MAX_CHARACTERS = 40_000_000;

/** What kind of document `text` starts and ends like; null for any other text. */
export function documentKind(text: string): DocumentKind | null {
	// A long value is looked at from its ends only.
	const start = text.slice(0, 200).trimStart();
	const end = text.slice(-200).trimEnd().replace(/\0+$/, '').trimEnd();
	if (/^<[?!a-z_]/i.test(start) && end.endsWith('>')) { return 'xml'; }
	return (start.startsWith('{') && end.endsWith('}')) || (start.startsWith('[') && end.endsWith(']')) ? 'json' : null;
}

/** A number of a JSON text that a double cannot hold, as it is written. */
class WrittenNumber { constructor(readonly source: string) { } }

function parseJson(text: string): unknown {
	const reviver = (_key: string, value: unknown, context?: { source?: string }): unknown =>
		typeof value === 'number' && !(Math.abs(value) <= Number.MAX_SAFE_INTEGER) && context?.source ? new WrittenNumber(context.source) : value;
	return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}

function parseXml(text: string): Document {
	const document = new DOMParser().parseFromString(text, 'application/xml');
	const error = document.getElementsByTagName('parsererror')[0];
	if (error) { throw new Error(error.textContent || 'not well-formed'); }
	return document;
}

/** Characters no document uses, which some writers pad theirs with. */
function trimmed(text: string): string { return text.replace(/^[\s\0\ufeff]+|[\s\0]+$/g, ''); }

const row = (depth: number, name: string, value: string): TagEntry => ({ tag: null, name, group: '', value, depth, kind: 'element' });

function jsonRows(rows: TagEntry[], name: string, value: unknown, depth: number): void {
	if (value === null || typeof value !== 'object' || value instanceof WrittenNumber) {
		rows.push(row(depth, name, value instanceof WrittenNumber ? value.source : String(value)));
		return;
	}
	const list = Array.isArray(value);
	const members = list ? value.map((item, index): [string, unknown] => [String(index), item]) : Object.entries(value);
	const simple = members.every(([, item]) => item === null || typeof item !== 'object' || item instanceof WrittenNumber);
	// `[0.1, 0.2, 0.3]` reads better on one line.
	if (list && simple && members.length <= 16) {
		rows.push(row(depth, name, `[${value.map(item => item instanceof WrittenNumber ? item.source : JSON.stringify(item)).join(', ')}]`));
		return;
	}
	rows.push({ ...row(depth, name, `${members.length.toLocaleString()} ${list ? 'item' : 'field'}${members.length === 1 ? '' : 's'}`), kind: 'sequence' });
	for (const [key, item] of members) { jsonRows(rows, key, item, depth + 1); }
}

/** The text directly inside an element, not that of the elements in it. */
function ownText(element: Element): string {
	let text = '';
	for (const node of element.childNodes) {
		if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) { text += node.nodeValue; }
	}
	return text.trim();
}

function xmlRows(rows: TagEntry[], element: Element, depth: number): void {
	const text = ownText(element);
	const attributes = [...element.attributes].filter(attribute => !/^xmlns(?::|$)|^xsi:/.test(attribute.name));
	if (!attributes.length && !element.children.length) {
		rows.push(row(depth, element.tagName, text));
		return;
	}
	const summary = text || attributes.map(attribute => `${attribute.name}=${attribute.value}`).join('  ');
	const container: TagEntry = { ...row(depth, element.tagName, summary), kind: 'sequence' };
	rows.push(container);
	for (const attribute of attributes) { rows.push(row(depth + 1, attribute.name, attribute.value)); }
	if (text && element.children.length) { rows.push(row(depth + 1, 'text', text)); }
	for (const child of element.children) { xmlRows(rows, child, depth + 1); }
}

/** The document as rows, those of a small one opened; null when it cannot be read as one. */
export function documentRows(text: string, kind: DocumentKind): TagEntry[] | null {
	if (text.length > TREE_MAX_CHARACTERS) { return null; }
	const rows: TagEntry[] = [];
	try {
		if (kind === 'json') {
			const value = parseJson(trimmed(text));
			if (value === null || typeof value !== 'object') { return null; }
			for (const [name, item] of Object.entries(value)) { jsonRows(rows, name, item, 0); }
		} else {
			xmlRows(rows, parseXml(trimmed(text)).documentElement, 0);
		}
	} catch { return null; }
	const small = rows.length <= 200;
	for (const entry of rows) { if (entry.kind === 'sequence') { entry.startsOpen = small || entry.depth === 0; } }
	return rows;
}

/** A JSON text with a line per value; numbers and strings stay as they are written. */
function indentedJson(text: string): string {
	let out = '', depth = 0;
	const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
	const line = (): string => `\n${'  '.repeat(Math.max(0, depth))}`;
	for (let at = 0; at < tokens.length; at++) {
		const token = tokens[at];
		if (token === '{' || token === '[') {
			const closing = token === '{' ? '}' : ']';
			if (tokens[at + 1] === closing) { out += token + closing; at++; continue; }
			depth++;
			out += token + line();
		} else if (token === '}' || token === ']') {
			depth--;
			out += line() + token;
		} else {
			out += token === ',' ? `,${line()}` : token === ':' ? ': ' : token;
		}
	}
	return out;
}

const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function indentedNode(node: Node, depth: number, out: string[]): void {
	const indent = '  '.repeat(depth);
	if (node instanceof Element) {
		const attributes = [...node.attributes].map(({ name, value }) => ` ${name}="${escaped(value).replace(/"/g, '&quot;')}"`).join('');
		const children = [...node.childNodes].filter(child => child.nodeType !== Node.TEXT_NODE || child.nodeValue!.trim());
		if (!children.length) { out.push(`${indent}<${node.tagName}${attributes}/>`); return; }
		if (children.every(child => child.nodeType === Node.TEXT_NODE)) {
			out.push(`${indent}<${node.tagName}${attributes}>${escaped(node.textContent!.trim())}</${node.tagName}>`);
			return;
		}
		out.push(`${indent}<${node.tagName}${attributes}>`);
		for (const child of children) { indentedNode(child, depth + 1, out); }
		out.push(`${indent}</${node.tagName}>`);
	} else if (node.nodeType === Node.TEXT_NODE) {
		out.push(indent + escaped(node.nodeValue!.trim()));
	} else {
		out.push(indent + new XMLSerializer().serializeToString(node));
	}
}

/** The document with one element or value per line; as it is when it cannot be read. */
export function indentedDocument(text: string, kind: DocumentKind): string {
	const plain = trimmed(text);
	try {
		if (kind === 'json') { JSON.parse(plain); return indentedJson(plain); }
		const out: string[] = [];
		const declaration = /^<\?xml[^>]*\?>/.exec(plain)?.[0];
		if (declaration) { out.push(declaration); }
		for (const node of parseXml(plain).childNodes) { indentedNode(node, 0, out); }
		return out.join('\n');
	} catch { return text; }
}
