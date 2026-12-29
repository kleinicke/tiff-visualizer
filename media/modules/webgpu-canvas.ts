/** An adapter may support ordinary textures yet lack backing for a canvas.
 * Probe only the canvas view so shader and render errors stay distinct. */
export async function webGPUCanvasError(
	device: {
		pushErrorScope(filter: 'validation'): void;
		popErrorScope(): Promise<{ message: string } | null>;
	},
	context: { getCurrentTexture(): { createView(): unknown } },
): Promise<string | null> {
	device.pushErrorScope('validation');
	context.getCurrentTexture().createView();
	// Chromium can reject the scope itself when it drops the backing
	// instance. Keep the driver's explanation for the fallback diagnostic.
	const error = await device.popErrorScope().catch((cause: unknown) =>
		({ message: cause instanceof Error ? cause.message : String(cause) }));
	return error?.message ?? null;
}
