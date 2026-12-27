/** Where a point of the picture is seen: not under a panel, nor at the edge of the view. */
export type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
type Point = { x: number, y: number };

/** Pixels an object moved into view should have around it. */
const ROOM = 60;

/** Distance from a point to the nearest panel or edge of the view; 0 under a panel or outside the view. */
export function clearance({ x, y }: Point, view: Box, panels: readonly Box[]): number {
	let least = Math.max(0, Math.min(x - view.left, y - view.top, view.right - x, view.bottom - y));
	for (const { left, top, right, bottom } of panels) {
		least = Math.min(least, Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)));
	}
	return least;
}

/** The nearest point of the view with enough room around it, or with the most room there is. */
export function freePoint(from: Point, view: Box, panels: readonly Box[]): Point {
	const steps = 40;
	let best = { x: (view.left + view.right) / 2, y: (view.top + view.bottom) / 2 }, bestRoom = -1, bestWay = 0;
	for (let row = 1; row < steps; row++) {
		for (let column = 1; column < steps; column++) {
			const point = { x: view.left + (view.right - view.left) * column / steps, y: view.top + (view.bottom - view.top) * row / steps };
			const room = Math.min(ROOM, clearance(point, view, panels)), way = Math.hypot(point.x - from.x, point.y - from.y);
			if (room > bestRoom || room === bestRoom && way < bestWay) { best = point; bestRoom = room; bestWay = way; }
		}
	}
	return best;
}
