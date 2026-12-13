"use strict";

// The main viewer and each worker need separate WASM instances and heaps.
// Share only the immutable compiled code, including concurrent first opens.
let pending: Promise<WebAssembly.Module | null> | undefined;

async function compile(): Promise<WebAssembly.Module | null> {
	const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup;
	if (warmup?.wasmModulePromise) {
		try {
			const module = await warmup.wasmModulePromise;
			if (module) { return module; }
		} catch { /* use the packaged resource */ }
	}
	const url = (globalThis as any).__tiffVisualizerVendorAssets?.wasm;
	if (!url) { return null; }
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 3000);
	try {
		const response = await fetch(url, { signal: controller.signal });
		if (!response.ok) { return null; }
		if (typeof WebAssembly.compileStreaming === 'function' &&
			response.headers.get('Content-Type')?.toLowerCase() === 'application/wasm') {
			return await WebAssembly.compileStreaming(response);
		}
		return await WebAssembly.compile(await response.arrayBuffer());
	} finally {
		clearTimeout(timer);
	}
}

/** Let callers use their existing fallback URLs or bytes after a failed load.
 * Do not retain failures across opens, or reject an unobserved prefetch. */
export function sharedTiffModule(): Promise<WebAssembly.Module | null> {
	pending ??= compile().catch((): null => null).then(module => {
		if (!module) { pending = undefined; }
		return module;
	});
	return pending;
}
