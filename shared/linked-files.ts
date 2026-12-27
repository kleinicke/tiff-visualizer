/**
 * Where a file named inside another file may be. The names come from the open
 * file, which may be from anywhere: a network path or a URL in it is never
 * followed, because merely looking for it would contact its server.
 */

/** Paths to try in turn: relative ones start at the folder of the open file. Empty when the name is refused. */
export function linkedFileCandidates(name: string): string[] {
	const path = name.trim().replace(/\\/g, '/');
	// `\\server\share` and `//server/share`; `file:`, `http:` and any other scheme, but not the drive in `C:/`.
	if (!path || path.length > 4096 || path.startsWith('//') || /^[a-z][a-z0-9+.-]+:/i.test(path) || [...path].some(character => character < ' ')) { return []; }
	const base = path.split('/').pop() ?? '';
	if (!base || base === '.' || base === '..') { return []; }
	// Folders are often moved together with their files only: beside the open file is the second guess.
	return path === base ? [path] : [path, base];
}

/** Whether a candidate starts at the root of a drive or file system. */
export const isRooted = (path: string): boolean => /^(\/|[a-z]:)/i.test(path);

/** The answer to `findLinkedFiles`, or a request made by the viewer, reduced to what it may hold. */
export function readLinkedPaths(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string').slice(0, 1000) : [];
}
