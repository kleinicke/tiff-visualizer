/** Where a point of the picture is seen: not under a panel, nor at the edge of the view. */
type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

/** Distance from a point to the nearest panel or edge; 0 under a panel or outside the view. */
export function clearance(x: number, y: number, width: number, height: number, panels: readonly Box[]): number {
	let least = Math.max(0, Math.min(x, y, width - x, height - y));
	for (const { left, top, right, bottom } of panels) {
		least = Math.min(least, Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)));
	}
	return least;
}

/** The point of the view with the most room around it. */
export function freePoint(width: number, height: number, panels: readonly Box[]): { x: number, y: number } {
	const steps = 24;
	let best = { x: width / 2, y: height / 2 }, most = clearance(best.x, best.y, width, height, panels);
	for (let row = 1; row < steps; row++) {
		for (let column = 1; column < steps; column++) {
			const x = width * column / steps, y = height * row / steps;
			const room = clearance(x, y, width, height, panels);
			if (room > most) { most = room; best = { x, y }; }
		}
	}
	return best;
}
