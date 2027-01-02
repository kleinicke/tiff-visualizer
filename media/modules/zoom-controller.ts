"use strict";

import { PAN_DRAG_THRESHOLD, wheelShouldZoom, wheelZoomFactor } from './zoom-interaction.js';

import type { SettingsManager } from './settings-manager.js';

type VsCodeApi = { postMessage: (msg: any) => any, getState: () => any, setState: (s: any) => void };

type Scale = number | 'fit';

/**
 * Zoom Controller Module
 * Handles zoom, scale, pan, and viewport management
 */
export class ZoomController {
	settingsManager: SettingsManager;
	vscode: VsCodeApi;
	scale: Scale;
	initialState: any;
	container: HTMLElement;
	imageElement: HTMLElement | null;
	canvas: HTMLCanvasElement | null;
	hasLoadedImage: boolean;
	/**
	 * Height of a displayed pixel relative to its width. A volume cut across
	 * its slices has flat or tall pixels; everything else is 1. `scale` counts
	 * screen pixels per image pixel along x.
	 */
	pixelAspect = 1;
	/**
	 * Notified after every scale change. Overlays drawn in viewport coordinates
	 * (the ROI canvas and its scale bar) otherwise only refresh on scroll and
	 * resize, which a zoom on an image smaller than the viewport never produces.
	 */
	onScaleChanged: (() => void) | null = null;
	/** Pixels a fitted image leaves free on its right, for the color bar. */
	private reservedRight = 0;
	private gesture: { scale: number, anchor?: { x: number, y: number } } | null = null;
	/** With `scrollToZoom`: how far dragging has moved the image on an axis it has no scroll range on. */
	private panOffset = { x: 0, y: 0 };
	private endPan: (() => void) | null = null;
	private touchPinch: { distance: number, scale: number, x: number, y: number } | null = null;

	private viewport() {
		const style = getComputedStyle(this.container);
		const left = parseFloat(style.paddingLeft) || 0, right = parseFloat(style.paddingRight) || 0;
		const top = parseFloat(style.paddingTop) || 0, bottom = parseFloat(style.paddingBottom) || 0;
		const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight;
		return { width: Math.max(1, width - left - right), height: Math.max(1, height - top - bottom), left, top };
	}

	constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
		this.settingsManager = settingsManager;
		this.vscode = vscode;

		// Initialize state from VS Code
		// The host stores unrelated state in the same object (for example the web
		// build records its version before an image is opened). A truthy object is
		// therefore not evidence that zoom was ever saved. Missing zoom fields must
		// still mean "fit"; otherwise ordinary replaced elements happen to fit via
		// CSS while a tiled scene, which has no intrinsic layout size, collapses to
		// 0x0 and can never start its viewport requests.
		const storedState = vscode.getState() || {};
		const initialState = {
			...storedState,
			scale: storedState.scale ?? 'fit',
			offsetX: Number.isFinite(storedState.offsetX) ? storedState.offsetX : 0,
			offsetY: Number.isFinite(storedState.offsetY) ? storedState.offsetY : 0,
		};
		this.scale = initialState.scale;
		this.initialState = initialState;

		// DOM elements
		this.container = document.body;
		this.imageElement = null;
		this.canvas = null;
		this.hasLoadedImage = false;
	}

	/**
	 * Set the image element reference
	 */
	setImageElement(element: HTMLElement) {
		this.imageElement = element;
	}

	/**
	 * Set the canvas reference
	 */
	setCanvas(canvas: HTMLCanvasElement) {
		this.canvas = canvas;
	}

	_getNaturalSize(element: HTMLElement): { width: number, height: number } {
		const anyElement = element as any;
		const sceneWidth = Number(element.dataset?.sceneWidth);
		const sceneHeight = Number(element.dataset?.sceneHeight);
		return {
			width: sceneWidth > 0 ? sceneWidth : (anyElement.naturalWidth || anyElement.width || 0),
			height: sceneHeight > 0 ? sceneHeight : (anyElement.naturalHeight || anyElement.height || 0)
		};
	}

	/**
	 * Mark that image has been loaded
	 */
	setImageLoaded() {
		this.hasLoadedImage = true;
	}

	/**
	 * Update scale with new value
	 */
	updateScale(newScale: number | string, anchor?: { x: number, y: number }, destination = anchor) {
		if (!this.imageElement || !this.hasLoadedImage || !this.imageElement.parentElement) {
			return;
		}

		const constants = this.settingsManager.constants;
		const wasInFitMode = this.scale === 'fit';
		if (this.container.classList.contains('web-app')) {
			this.container.classList.toggle('web-image-zoomed', newScale !== 'fit');
		}
		const viewport = this.viewport();
		// Viewport point that keeps its image content in place: the cursor or pinch
		// midpoint when given, otherwise the view center (zoom commands).
		const centerX = anchor?.x ?? viewport.left + viewport.width / 2;
		const centerY = anchor?.y ?? viewport.top + viewport.height / 2;

		if (newScale === 'fit') {
			this.scale = 'fit';
			this.imageElement.classList.add('scale-to-fit');
			this.imageElement.classList.remove('pixelated');
			// The stylesheet keeps the canvas's own proportions in fit mode.
			this.imageElement.style.objectFit = this.pixelAspect === 1 ? '' : 'fill';
			// Clear inline sizing and transforms when returning to fit
			this.imageElement.style.transform = '';
			this.imageElement.style.transformOrigin = '';
			this.imageElement.style.width = '';
			this.imageElement.style.height = '';
			this.imageElement.style.margin = '';
			// A pyramid scene is a normal element rather than a replaced img/canvas,
			// so object-fit cannot size it. Give it the same fitted dimensions here;
			// numeric zooms below continue to operate in full-resolution scene space.
			// The same applies to an image smaller than the view: CSS never enlarges it, so a
			// small image would sit tiny in the middle of the canvas. Fit enlarges it to fill the view.
			const natural = this._getNaturalSize(this.imageElement);
			const width = natural.width, height = natural.height * this.pixelAspect;
			const toView = width > 0 && height > 0
				? Math.min(constants.MAX_SCALE, Math.max(1, viewport.width - 20) / width, Math.max(1, viewport.height - 20) / height)
				: 1;
			// With `fitUpscale` off, only the web app enlarges (as before); everything else is capped at its natural size.
			const centeredFit = this.fitUpscale || this.container.classList.contains('web-app') ? toView : Math.min(1, toView);
			// Room is taken only where the centered image leaves too little, and never on a very narrow view.
			const reserve = width > 0 && this.reservedRight * 3 <= viewport.width
				&& (viewport.width - width * centeredFit) / 2 < this.reservedRight;
			const fit = reserve ? Math.min(centeredFit, (viewport.width - this.reservedRight - 10) / width) : centeredFit;
			const fitUpscaled = this.fitUpscale && fit > 1;
			if (fitUpscaled && fit >= constants.PIXELATION_THRESHOLD) { this.imageElement.classList.add('pixelated'); }
			if (reserve || fitUpscaled || this.pixelAspect !== 1 || this.imageElement.classList.contains('pyramid-scene') || this.container.classList.contains('web-app')) {
				this.imageElement.style.width = `${width * fit}px`;
				this.imageElement.style.height = `${height * fit}px`;
				this.imageElement.style.margin = 'auto';
				if (reserve) { this.imageElement.style.marginRight = `${this.reservedRight}px`; }
			}
			window.scrollTo(0, 0);
			this.panOffset = { x: 0, y: 0 };
			this.imageElement.style.translate = '';
			// Clear zoom fields but keep other state (peerImageUris, etc.)
			const existing = this.vscode.getState() || {};
			this.vscode.setState({ ...existing, scale: 'fit', offsetX: 0, offsetY: 0, panX: 0, panY: 0 });
		} else {
			const oldScale = this.scale;
			this.scale = this._clamp(newScale as number, this._minimumScale(), constants.MAX_SCALE);
			if (this.scale >= constants.PIXELATION_THRESHOLD) {
				this.imageElement.classList.add('pixelated');
			} else {
				this.imageElement.classList.remove('pixelated');
			}

			// Compute the image-space point under the viewport center before scaling
			const { width: naturalWidth, height: storedHeight } = this._getNaturalSize(this.imageElement);
			const naturalHeight = storedHeight * this.pixelAspect;
			const prevScale = (wasInFitMode)
				? (this.imageElement.clientWidth / naturalWidth)
				: (oldScale as number);

			// Viewport center in document coordinates
			const viewportCenterX = window.scrollX + centerX;
			const viewportCenterY = window.scrollY + centerY;
			// Element top-left in document coordinates
			const rectBefore = this.imageElement.getBoundingClientRect();
			const elemLeftDoc = window.scrollX + rectBefore.left;
			const elemTopDoc = window.scrollY + rectBefore.top;
			// Image-space center point
			const centerXImage = (viewportCenterX - elemLeftDoc) / prevScale;
			const centerYImage = (viewportCenterY - elemTopDoc) / prevScale;

			// Switch to layout-based scaling: remove fit class and set explicit size
			this.imageElement.classList.remove('scale-to-fit');
			this.imageElement.style.transform = '';
			this.imageElement.style.transformOrigin = '';
			this.imageElement.style.width = `${naturalWidth * this.scale}px`;
			this.imageElement.style.height = `${naturalHeight * this.scale}px`;

			// Center when smaller than viewport, remove margins when scrollable
			const canScrollX = naturalWidth * this.scale > viewport.width;
			const canScrollY = naturalHeight * this.scale > viewport.height;
			this.imageElement.style.marginLeft = canScrollX ? '0' : 'auto';
			this.imageElement.style.marginRight = canScrollX ? '0' : 'auto';
			this.imageElement.style.marginTop = canScrollY ? '0' : 'auto';
			this.imageElement.style.marginBottom = canScrollY ? '0' : 'auto';

			if (!this.scrollToZoom) { this.panOffset = { x: 0, y: 0 }; }
			this.applyPanOffset();

			// Recalculate element position after layout change
			const rectAfter = this.imageElement.getBoundingClientRect();
			const elemLeftDocAfter = window.scrollX + rectAfter.left;
			const elemTopDocAfter = window.scrollY + rectAfter.top;

			// Scale and pan in one layout update. The midpoint can move even
			// when the image is too small for the browser to scroll on one axis.
			const targetX = destination?.x ?? centerX;
			const targetY = destination?.y ?? centerY;
			let newScrollX = centerXImage * this.scale + elemLeftDocAfter - targetX;
			let newScrollY = centerYImage * this.scale + elemTopDocAfter - targetY;

			// Clamp scroll positions to valid ranges
			const scrolling = document.scrollingElement || this.container;
			const maxScrollX = Math.max(0, scrolling.scrollWidth - document.documentElement.clientWidth);
			const maxScrollY = Math.max(0, scrolling.scrollHeight - document.documentElement.clientHeight);
			newScrollX = Math.min(Math.max(0, newScrollX), maxScrollX);
			newScrollY = Math.min(Math.max(0, newScrollY), maxScrollY);

			window.scrollTo(newScrollX, newScrollY);

			if (this.scrollToZoom) {
				// Whatever the scroll range could not absorb is taken by the offset, which keeps the image point under the cursor.
				const rectNow = this.imageElement.getBoundingClientRect();
				this.panOffset.x += targetX - (rectNow.left + centerXImage * this.scale);
				this.panOffset.y += targetY - (rectNow.top + centerYImage * this.scale);
				this.clampPan();
				this.applyPanOffset();
			}

			// Merge zoom fields into existing state to avoid erasing app-level fields
			const existing = this.vscode.getState() || {};
			this.vscode.setState({ ...existing, scale: this.scale, offsetX: window.scrollX, offsetY: window.scrollY, panX: this.panOffset.x, panY: this.panOffset.y });
		}

		this.vscode.postMessage({
			type: 'zoom',
			value: this.scale
		});

		this.onScaleChanged?.();
	}

	/**
	 * Zoom in to next level
	 */
	zoomIn() {
		if (!this.imageElement || !this.hasLoadedImage) {
			return;
		}

		if (this.scale === 'fit') {
			this.firstZoom();
		}

		const zoomLevels = this.settingsManager.constants.ZOOM_LEVELS;
		let i = 0;
		for (; i < zoomLevels.length; ++i) {
			if (zoomLevels[i] > (this.scale as number)) {
				break;
			}
		}
		this.updateScale(zoomLevels[i] || this.settingsManager.constants.MAX_SCALE);
	}

	/**
	 * Zoom out to previous level
	 */
	zoomOut() {
		if (!this.imageElement || !this.hasLoadedImage) {
			return;
		}

		if (this.scale === 'fit') {
			this.firstZoom();
		}

		const zoomLevels = this.settingsManager.constants.ZOOM_LEVELS;
		let i = zoomLevels.length - 1;
		for (; i >= 0; --i) {
			if (zoomLevels[i] < (this.scale as number)) {
				break;
			}
		}
		this.updateScale(zoomLevels[i] || this._minimumScale());
	}

	/**
	 * Calculate first zoom level based on current display size
	 */
	firstZoom() {
		if (!this.imageElement || !this.hasLoadedImage) {
			return;
		}
		const { width } = this._getNaturalSize(this.imageElement);
		this.scale = this.imageElement.clientWidth / width;
		this.updateScale(this.scale);
	}

	/** Recalculate fit even when a resize crosses the image's natural size. */
	refit() {
		if (this.scale === 'fit') { this.updateScale('fit'); }
	}

	/** Keep room on the right of a fitted image; 0 gives it the whole view again. */
	reserveRight(pixels: number) {
		if (pixels === this.reservedRight) { return; }
		this.reservedRight = pixels;
		this.refit();
	}

	/** Reset zoom to fit. */
	resetZoom() {
		this.updateScale('fit');
	}

	/**
	 * Handle mouse wheel events for zooming
	 */
	handleWheelZoom(e: WheelEvent, ctrlPressed: boolean, altPressed: boolean) {
		if (!this.imageElement || !this.hasLoadedImage) {
			return;
		}

		const scrollToZoom = this.scrollToZoom;
		if (!wheelShouldZoom(e, scrollToZoom, this.settingsManager.isMac, ctrlPressed, altPressed)) { return; }

		e.preventDefault();
		e.stopPropagation();
		if (this.gesture || this.touchPinch) { return; }
		if (!e.deltaY) { return; }

		if (this.scale === 'fit') {
			this.firstZoom();
		}

		const smooth = scrollToZoom || (this.container.classList.contains('web-app') && !document.documentElement.classList.contains('jetbrains-host'));
		const factor = wheelZoomFactor(e, this.viewport().height, smooth, this.settingsManager.constants.SCALE_PINCH_FACTOR);
		// Both modes zoom about the cursor; normal mode can only hold it within the scroll range.
		this.updateScale((this.scale as number) * factor, { x: e.clientX, y: e.clientY });
	}

	/** `tiffVisualizer.fitUpscale` (default on): Fit enlarges an image smaller than the view. */
	get fitUpscale(): boolean { return this.settingsManager.settings.fitUpscale !== false; }

	/** `tiffVisualizer.scrollToZoom`: the wheel zooms about the cursor and dragging the image pans it. */
	get scrollToZoom(): boolean { return this.settingsManager.settings.scrollToZoom === true; }

	/** Disabling drag-pan also removes its translation, including an unfinished drag. */
	applyInteractionSettings(): void {
		if (this.scrollToZoom) { return; }
		this.endPan?.();
		if (!this.panOffset.x && !this.panOffset.y) { return; }
		this.panOffset = { x: 0, y: 0 };
		this.applyPanOffset();
		this.saveState();
	}

	/** Double-click fits the image only when scroll-to-zoom is enabled. */
	handleDoubleClick(event: MouseEvent): void {
		if (!this.scrollToZoom || !this.hasLoadedImage || event.button !== 0 || event.target !== this.imageElement) { return; }
		event.preventDefault();
		this.endPan?.();
		this.updateScale('fit');
	}

	/**
	 * Start panning by dragging, including at fit. `pointerId` is the pointer of the
	 * press (a mousedown does not say which it was): capturing it keeps the drag going
	 * when the cursor leaves the window, where the webview would otherwise stop
	 * receiving events.
	 */
	beginPan(event: MouseEvent, pointerId: number | null = null): boolean {
		if (!this.scrollToZoom || !this.hasLoadedImage || (event.button !== 0 && event.button !== 1)) { return false; }
		this.endPan?.();
		event.preventDefault();
		let last = { x: event.clientX, y: event.clientY };
		let moved = false;
		this.container.classList.add('panning');
		let capturedId: number | null = null;
		// Capture on the element that was pressed, not an ancestor: a captured pointer retargets the
		// click and double-click that follow to the capturing element, and double-click fits only
		// when it lands on the image.
		let captureTarget: Element = this.container;
		const move = (e: MouseEvent) => {
			// A release outside the webview is never delivered to it. The next move
			// then arrives with no button down, which is the only sign the drag ended.
			if (e.buttons === 0) { up(); return; }
			if (!moved && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < ZoomController.DRAG_THRESHOLD) { return; }
			moved = true;
			const dx = e.clientX - last.x, dy = e.clientY - last.y;
			this.panBy(dx, dy);
			last = { x: e.clientX, y: e.clientY };
		};
		const up = () => {
			window.removeEventListener('mousemove', move, true);
			window.removeEventListener('mouseup', up, true);
			window.removeEventListener('blur', up);
			if (capturedId !== null) {
				captureTarget.removeEventListener('lostpointercapture', up);
				if (captureTarget.hasPointerCapture(capturedId)) { captureTarget.releasePointerCapture(capturedId); }
			}
			this.endPan = null;
			this.container.classList.remove('panning');
			if (moved) { this.saveState(); }
		};
		this.endPan = up;
		// As in the Xenium scene, capture ends the drag if it is taken away.
		if (pointerId !== null) {
			try {
				captureTarget = (event.target as Element | null) ?? this.container;
				captureTarget.setPointerCapture(pointerId);
				capturedId = pointerId;
				captureTarget.addEventListener('lostpointercapture', up);
			} catch { /* the pointer is no longer active: fall back to window events */ }
		}
		window.addEventListener('mousemove', move, true);
		window.addEventListener('mouseup', up, true);
		window.addEventListener('blur', up);
		return true;
	}

	static readonly DRAG_THRESHOLD = PAN_DRAG_THRESHOLD;

	/** The image point at the viewport center, including scroll and drag displacement. */
	getRelativeCenter(): { x: number; y: number } {
		const rect = this.imageElement?.getBoundingClientRect();
		if (!rect?.width || !rect.height) { return { x: 0.5, y: 0.5 }; }
		const viewport = this.viewport();
		return {
			x: (viewport.left + viewport.width / 2 - rect.left) / rect.width,
			y: (viewport.top + viewport.height / 2 - rect.top) / rect.height,
		};
	}

	/** Position a copied image point using whichever pan mechanism is enabled. */
	centerOn(relativeX: number, relativeY: number): void {
		if (!this.imageElement || !Number.isFinite(relativeX) || !Number.isFinite(relativeY)) { return; }
		const rect = this.imageElement.getBoundingClientRect();
		const viewport = this.viewport();
		const dx = viewport.left + viewport.width / 2 - (rect.left + relativeX * rect.width);
		const dy = viewport.top + viewport.height / 2 - (rect.top + relativeY * rect.height);
		if (this.scrollToZoom) { this.panBy(dx, dy); }
		else { window.scrollBy(-dx, -dy); }
		this.saveState();
	}

	/**
	 * Move the image by the drag distance. A moved offset returns to zero first, then the page
	 * scrolls, and whatever scrolling cannot absorb (the page edge) becomes the offset.
	 */
	private panBy(dx: number, dy: number) {
		const back = (offset: number, delta: number) => (offset * delta < 0 ? Math.sign(delta) * Math.min(Math.abs(delta), Math.abs(offset)) : 0);
		const returnX = back(this.panOffset.x, dx), returnY = back(this.panOffset.y, dy);
		this.panOffset.x += returnX;
		this.panOffset.y += returnY;
		const wantX = dx - returnX, wantY = dy - returnY;
		const beforeX = window.scrollX, beforeY = window.scrollY;
		window.scrollBy(0 - wantX, 0 - wantY);
		this.panOffset.x += wantX + (window.scrollX - beforeX);
		this.panOffset.y += wantY + (window.scrollY - beforeY);
		this.clampPan();
		this.applyPanOffset();
	}

	private applyPanOffset() {
		if (!this.imageElement) { return; }
		const scrollX = window.scrollX, scrollY = window.scrollY;
		const { x, y } = this.panOffset;
		this.imageElement.style.translate = x || y ? `${x}px ${y}px` : '';
		// Translation can shrink scrollable overflow. Flush layout before measuring
		// the browser's clamped scroll position, then absorb that axis into translation.
		this.imageElement.getBoundingClientRect();
		const clampedX = window.scrollX !== scrollX, clampedY = window.scrollY !== scrollY;
		if (this.scrollToZoom && (clampedX || clampedY)) {
			window.scrollTo(clampedX ? 0 : window.scrollX, clampedY ? 0 : window.scrollY);
			if (clampedX) { this.panOffset.x -= scrollX; }
			if (clampedY) { this.panOffset.y -= scrollY; }
			this.imageElement.style.translate = `${this.panOffset.x}px ${this.panOffset.y}px`;
		}
		this.onScaleChanged?.();
	}

	/** Keep some of the image in view however far it is dragged. */
	private clampPan() {
		if (!this.imageElement) { return; }
		const keep = 32;
		const viewport = this.viewport();
		const rect = this.imageElement.getBoundingClientRect();
		// Clamp the displayed edges, including any scroll absorbed into translation.
		const applied = this.imageElement.style.translate.split(' ');
		const baseLeft = rect.left - (parseFloat(applied[0]) || 0);
		const baseTop = rect.top - (parseFloat(applied[1]) || 0);
		this.panOffset.x = Math.min(viewport.left + viewport.width - keep - baseLeft,
			Math.max(viewport.left + keep - rect.width - baseLeft, this.panOffset.x));
		this.panOffset.y = Math.min(viewport.top + viewport.height - keep - baseTop,
			Math.max(viewport.top + keep - rect.height - baseTop, this.panOffset.y));
	}

	/** Safari emits GestureEvents for trackpad pinches instead of ctrl-wheel. */
	handleGesture(event: Event & { scale?: number, clientX?: number, clientY?: number }) {
		if (!this.imageElement || !this.hasLoadedImage) { return; }
		if (event.type === 'gestureend') {
			if (this.gesture || this.touchPinch) { event.preventDefault(); }
			this.gesture = null;
			return;
		}
		if (!this.gesture && !this.touchPinch && !this.isImageSurface(event.target)) { return; }
		event.preventDefault();
		// iOS can send both streams. Only touch events report both fingers.
		if (this.touchPinch) { return; }
		if (event.type === 'gesturestart') {
			const scale = this.imageElement.getBoundingClientRect().width / this._getNaturalSize(this.imageElement).width;
			const anchor = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
				? { x: event.clientX!, y: event.clientY! } : undefined;
			this.gesture = { scale, anchor };
			return;
		}
		if (this.gesture && Number.isFinite(event.scale) && event.scale! > 0) {
			this.updateScale(this.gesture.scale * event.scale!, this.gesture.anchor);
		}
	}

	/**
	 * Two-finger pinch on touch screens. The image point under the fingers'
	 * midpoint stays under it, so dragging both fingers pans while pinching.
	 * One-finger drags stay with native scrolling.
	 */
	handleTouch(event: TouchEvent) {
		if (!this.imageElement || !this.hasLoadedImage) { return; }
		const touches = Array.from(event.touches);
		if (event.type === 'touchcancel' || touches.length !== 2 || !touches.every(touch => this.isImageSurface(touch.target))) {
			this.touchPinch = null;
			return;
		}
		const [a, b] = touches;
		const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
		if (!(distance > 0)) { return; }
		if (event.cancelable) { event.preventDefault(); }
		this.gesture = null;
		const x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2;
		if (event.type === 'touchstart' || !this.touchPinch) {
			if (this.scale === 'fit') { this.firstZoom(); }
			this.touchPinch = { distance, scale: this.scale as number, x, y };
			return;
		}
		const pinch = this.touchPinch;
		// If native scrolling has already begun, the browser moves the image.
		const destination = event.cancelable ? { x, y } : undefined;
		this.updateScale(pinch.scale * distance / pinch.distance, { x: pinch.x, y: pinch.y }, destination);
		pinch.x = x;
		pinch.y = y;
	}

	/** Touches on panels, toolbars and controls must not zoom the image behind them. */
	private isImageSurface(target: EventTarget | null) {
		const element = target as Element | null;
		return !!element && (
			element === this.container || element === document.documentElement ||
			!!this.imageElement?.contains(element) || !!element.closest?.('.measure-overlay'));
	}

	/**
	 * Apply initial zoom and scroll position
	 */
	applyInitialZoom() {
		this.updateScale(this.scale);

		if (this.initialState.scale !== 'fit') {
			window.scrollTo(this.initialState.offsetX, this.initialState.offsetY);
		}
		this.restorePan(this.initialState);
	}

	/**
	 * Save current state
	 */
	saveState() {
		const existing = this.vscode.getState() || {};
		this.vscode.setState({
			...existing,
			scale: this.scale,
			offsetX: window.scrollX,
			offsetY: window.scrollY,
			panX: this.panOffset.x,
			panY: this.panOffset.y
		});
	}

	/**
	 * Get current zoom state for image switching
	 */
	getCurrentState() {
		return {
			scale: this.scale,
			x: window.scrollX,
			y: window.scrollY,
			panX: this.panOffset.x,
			panY: this.panOffset.y
		};
	}

	/**
	 * Restore zoom state after image switching
	 */
	restoreState(state: any) {
		if (state && state.scale !== undefined) {
			this.updateScale(state.scale);
			// updateScale has already laid out the image. Waiting a frame here
			// can overwrite the user's first zoom or pan on the new image.
			if (state.x !== undefined && state.y !== undefined) {
				window.scrollTo(state.x, state.y);
			}
			this.restorePan(state);
		}
	}

	private restorePan(state: { panX?: number; panY?: number }): void {
		this.panOffset = {
			x: this.scrollToZoom && Number.isFinite(state.panX) ? state.panX! : 0,
			y: this.scrollToZoom && Number.isFinite(state.panY) ? state.panY! : 0,
		};
		this.clampPan();
		this.applyPanOffset();
		this.saveState();
	}

	/**
	 * The smallest zoom this image can take.
	 *
	 * `MIN_SCALE` (10%) suits an image of ordinary size; on a very large one it
	 * is above the scale that fits the window, so the reader cannot zoom out far
	 * enough to see the whole picture — 10% of a 20000-pixel raster is still
	 * 2000 pixels wide. Whatever the constant says, it must always be possible
	 * to get the whole image on screen, with a little room past that.
	 */
	_minimumScale(): number {
		const constants = this.settingsManager.constants;
		if (!this.imageElement) { return constants.MIN_SCALE; }
		const { width, height } = this._getNaturalSize(this.imageElement);
		if (!(width > 0 && height > 0)) { return constants.MIN_SCALE; }
		const fit = Math.min(
			this.container.clientWidth / width,
			this.container.clientHeight / (height * this.pixelAspect),
		);
		if (!(fit > 0)) { return constants.MIN_SCALE; }
		return Math.min(constants.MIN_SCALE, fit / 2);
	}

	/**
	 * Clamp a value between min and max
	 * @private
	 */
	_clamp(value: number, min: number, max: number): number {
		return Math.min(Math.max(value, min), max);
	}
}
