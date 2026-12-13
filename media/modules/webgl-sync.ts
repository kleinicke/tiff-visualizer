/**
 * A frame callback can run while the GPU is still drawing. Wait for the
 * commands already submitted before a synchronous getError or readPixels.
 * Timers also run in hidden webviews where animation frames can stop.
 */
export function afterGpuWork(gl: WebGL2RenderingContext, active: () => boolean, run: () => void): void {
	const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
	if (fence) { gl.flush(); }
	const deadline = performance.now() + 750;
	const poll = () => {
		const current = active() && !gl.isContextLost();
		if (fence) {
			// Bound retries so a stalled fence cannot suppress error recovery.
			if (current && performance.now() < deadline && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
				setTimeout(poll, 12);
				return;
			}
			gl.deleteSync(fence);
		}
		if (current) { run(); }
	};
	setTimeout(poll, fence ? 12 : 32);
}
