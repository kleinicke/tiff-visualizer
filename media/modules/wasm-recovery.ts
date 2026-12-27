"use strict";

/** A failed decode that grew WASM memory this much costs its decoder instance. */
export const FAILED_DECODE_RETIRE_BYTES = 64 * 1024 * 1024;

/**
 * The page keeps its decoder instances for as long as it is open. A crash can
 * leave one in a bad state for every later image, and WASM memory never
 * shrinks, so a damaged file could cost gigabytes until the tab is closed.
 *
 * Returns `exports` with every function and class method watched: after a
 * crash, or a failure that grew the memory by much, `reset` starts a fresh
 * instance. The functions stay the same. Objects of the old instance throw an
 * error when used and can still be freed.
 */
export function recoverAfterFailure<T extends object>(exports: T, memoryBytes: () => number, reset: () => void): T {
	const watch = <R>(call: () => R): R => {
		const before = memoryBytes();
		try {
			return call();
		} catch (error) {
			if (error instanceof WebAssembly.RuntimeError || memoryBytes() - before >= FAILED_DECODE_RETIRE_BYTES) {
				reset();
			}
			throw error;
		}
	};
	const watchObject = (object: object): object => new Proxy(object, {
		get(target, key) {
			const value = Reflect.get(target, key, target);
			return typeof value === 'function' && key !== 'constructor'
				? (...args: unknown[]) => watch(() => value.apply(target, args)) : value;
		},
	});
	const watched = Object.entries(exports).map(([name, value]) => {
		if (typeof value !== 'function') { return [name, value]; }
		const isClass = typeof value.prototype?.free === 'function';
		return [name, isClass
			? new Proxy(value, { construct: (target, args) => watchObject(watch(() => new (target as any)(...args))) })
			: (...args: unknown[]) => watch(() => value(...args))];
	});
	return Object.fromEntries(watched);
}
