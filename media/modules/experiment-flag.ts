import type { ExperimentKey } from '../../shared/experiments.js';

/**
 * Whether a design experiment (shared/experiments.ts) is on in this document,
 * read from the `data-experiment-*` attribute that the host and the viewer set
 * on `<html>`. Dependency-free so that unbundled modules can use it; always
 * false in workers.
 */
export function experimentOn(key: ExperimentKey): boolean {
	if (typeof document === 'undefined') return false;
	return document.documentElement.hasAttribute(`data-experiment-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`);
}
