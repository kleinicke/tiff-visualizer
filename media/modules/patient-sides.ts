/**
 * The side of the patient at the left, right, top and bottom edge of the shown
 * slice, as the decoder reads it from the file (see patient_sides.rs).
 */
export type PatientSides = readonly [left: string, right: string, top: string, bottom: string];

/** Whether both pictures lie the same way, small tilts aside. */
export function sameSides(a: PatientSides, b: PatientSides): boolean {
	return a.every((side, index) => side[0] === b[index][0]);
}

interface Area { left: number; top: number; right: number; bottom: number }

/** Keeps the letters off the edge they name. */
const MARGIN = 6;
/** On a smaller picture the letters would run into each other. */
const SMALLEST = 72;
/** Room for one letter. */
const LETTER = 24;

/** The part of `image` on screen, where the letters go; null when it is too small for them. */
export function lettersArea(image: Area, viewer: Area): Area | null {
	const area = {
		left: Math.max(image.left, viewer.left), top: Math.max(image.top, viewer.top),
		right: Math.min(image.right, viewer.right), bottom: Math.min(image.bottom, viewer.bottom),
	};
	return area.right - area.left >= SMALLEST && area.bottom - area.top >= SMALLEST ? area : null;
}

/**
 * Where the top letter goes, `x` across: under the slice controls that would
 * cover it, else at `top`.
 */
export function clearOf(panels: readonly Area[], x: number, top: number): number {
	return [...panels].sort((a, b) => a.top - b.top).reduce((y, panel) =>
		panel.left < x + LETTER && panel.right > x - LETTER && panel.top < y + LETTER && panel.bottom > y ? panel.bottom : y, top);
}

/** The letters over the displayed image. They stay in view when a zoomed image reaches past the window. */
export class PatientSidesOverlay {
	private readonly root = document.createElement('div');
	private readonly letters = ['left', 'right', 'top', 'bottom'].map(edge => {
		const letter = document.createElement('span');
		letter.dataset.edge = edge;
		return letter;
	});
	private sides: PatientSides | null = null;
	private handle = 0;
	/** Slice controls change their height when folded or when a file has other axes. */
	private readonly panels = new ResizeObserver(() => this.scheduleRedraw());

	constructor(private readonly host: {
		getImageElement: () => HTMLElement | null;
		/** Viewer pixels taken by the host's own fixed chrome. */
		getInsets: () => { top: number; bottom: number };
	}) {
		this.root.className = 'patient-sides-overlay';
		this.root.hidden = true;
		this.root.append(...this.letters);
		document.body.append(this.root);
		window.addEventListener('scroll', () => this.scheduleRedraw(), { capture: true, passive: true });
		window.addEventListener('resize', () => this.scheduleRedraw());
		// The end of dragging those controls.
		window.addEventListener('pointerup', () => this.scheduleRedraw(), true);
	}

	/** Null hides them. */
	setSides(sides: PatientSides | null): void {
		this.sides = sides;
		// At once: the letters of the last slice must not stand beside the next one.
		sides?.forEach((side, index) => { this.letters[index].textContent = side; });
		if (!sides) { this.root.hidden = true; }
		this.scheduleRedraw();
	}

	scheduleRedraw(): void {
		if (this.handle || (!this.sides && this.root.hidden)) { return; }
		this.handle = requestAnimationFrame(() => { this.handle = 0; this.place(); });
	}

	private place(): void {
		const image = this.sides ? this.host.getImageElement()?.getBoundingClientRect() : undefined;
		const insets = this.host.getInsets();
		const area = image && lettersArea(image, {
			left: 0, top: insets.top, right: document.documentElement.clientWidth, bottom: window.innerHeight - insets.bottom,
		});
		this.root.hidden = !area;
		if (!area) { return; }
		const { style } = this.root;
		style.left = `${area.left + MARGIN}px`;
		style.top = `${area.top + MARGIN}px`;
		style.width = `${area.right - area.left - 2 * MARGIN}px`;
		style.height = `${area.bottom - area.top - 2 * MARGIN}px`;
		const controls = [...document.querySelectorAll('.dataset-overlay')];
		for (const panel of controls) { this.panels.observe(panel); }
		const top = clearOf(controls.map(panel => panel.getBoundingClientRect()), (area.left + area.right) / 2, area.top);
		const letter = this.letters[2];
		letter.style.top = `${top - area.top}px`;
		letter.hidden = top > area.bottom - 2 * LETTER;
	}
}
