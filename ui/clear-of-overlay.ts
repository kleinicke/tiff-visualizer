import { experimentOn } from '../media/modules/experiment-flag.js';

/**
 * Keep a corner panel out from under other floating panels.
 *
 * The dataset/frame navigation overlay sits centred at the top and draws above
 * the panels (z-index 1001). In a narrow editor the Metadata panel's top-right
 * corner reaches under it, hiding the panel header. While the panel sits where
 * its stylesheet puts it, this moves it down just below the overlay whenever
 * the two would overlap, and back when they no longer do. A panel the user has
 * dragged (an inline `left`) is left where they put it.
 *
 * With the design experiment `panelTiling` on, the panel also stops above the
 * panel named by `below` (the Histogram) instead of lying over it, wherever
 * either of them has been dragged. Its height follows every change: content
 * (sections opened or closed, filtering), either panel being shown, hidden,
 * resized or dragged, and the window being resized. The panel's body keeps
 * scrolling, so nothing becomes unreachable.
 *
 * This is the only writer of the panel's inline `top` and `max-height`; two
 * writers would undo each other on every resize.
 */
const GAP = 8;
const MARGIN = 10;
/** Shorter than this, a panel is unusable; a very small window keeps the overlap. */
const MIN_HEIGHT = 120;
/** Tiling keeps at least this much of the scrolling body visible. */
const LEAST_BODY = 48;

type Options = string | { above: string; below?: string };

export function clearOfOverlay(node: HTMLElement, options: Options) {
  const aboveSelector = typeof options === 'string' ? options : options.above;
  const belowSelector = typeof options === 'string' ? undefined : options.below;
  let overlay: HTMLElement | null = null;
  let lower: HTMLElement | null = null;
  let frame = 0;
  /** Where the stylesheet puts the panel's top edge, read while unmoved. */
  let naturalTop = 0;
  const resize = new ResizeObserver(() => schedule());
  const attributes = new MutationObserver(() => schedule());

  const shown = (element: HTMLElement | null): element is HTMLElement => !!element && element.getClientRects().length > 0;
  const crosses = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left;

  /** Watch the other panels: their size, position (style) and visibility. */
  function track() {
    const foundOverlay = document.querySelector<HTMLElement>(aboveSelector);
    const foundLower = belowSelector ? document.querySelector<HTMLElement>(belowSelector) : null;
    if (foundOverlay === overlay && foundLower === lower) return;
    for (const old of [overlay, lower]) if (old) resize.unobserve(old);
    attributes.disconnect();
    overlay = foundOverlay;
    lower = foundLower;
    for (const element of [overlay, lower]) {
      if (!element) continue;
      resize.observe(element);
      attributes.observe(element, { attributes: true, attributeFilter: ['style', 'class'] });
    }
  }

  /**
   * The panel's full height as if nothing limited it, and the least it can
   * shrink to: its fixed parts (header, filter) and a few lines of the
   * scrolling body.
   */
  function heights(): { natural: number; least: number } {
    const style = getComputedStyle(node);
    let fixed = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    let scrolling = 0;
    for (const child of Array.from(node.children) as HTMLElement[]) {
      if (getComputedStyle(child).overflowY === 'auto') scrolling += child.scrollHeight;
      else fixed += child.offsetHeight;
    }
    return { natural: fixed + scrolling, least: fixed + Math.min(scrolling, LEAST_BODY) };
  }

  function write(top: string, maxHeight: string) {
    // Only write on a change: these writes are style mutations this watches.
    if (node.style.top !== top) {
      if (top) node.style.top = top; else node.style.removeProperty('top');
    }
    if (node.style.maxHeight !== maxHeight) {
      if (maxHeight) node.style.maxHeight = maxHeight; else node.style.removeProperty('max-height');
    }
  }

  function place() {
    frame = 0;
    track();
    const dragged = !!node.style.left;
    const tiling = !!belowSelector && experimentOn('panelTiling');
    // Dragged: the user chose the position, and only tiling may limit it.
    if (dragged && !tiling) return;
    if (!shown(node)) { if (!dragged) write('', ''); return; }
    let top = dragged ? node.style.top : '';
    let limit = Infinity;

    // Below the navigation overlay, unless the user placed the panel.
    if (!dragged && shown(overlay)) {
      const panel = node.getBoundingClientRect();
      if (!node.style.top) naturalTop = panel.top;
      const cover = overlay.getBoundingClientRect();
      if (crosses(cover, panel) && cover.top < naturalTop + panel.height && cover.bottom > naturalTop) {
        top = `${Math.round(cover.bottom + GAP)}px`;
        limit = Math.max(MIN_HEIGHT, Math.round(innerHeight - cover.bottom - GAP - MARGIN));
      }
    }

    // Above the lower panel (design experiment `panelTiling`).
    if (tiling && shown(lower)) {
      const panel = node.getBoundingClientRect();
      const panelTop = top ? parseFloat(top) : panel.top;
      const other = lower.getBoundingClientRect();
      if (crosses(other, panel) && other.top > panelTop) {
        const room = Math.floor(other.top - panelTop - GAP);
        const { natural, least } = heights();
        if (natural > room) limit = Math.min(limit, Math.max(least, room));
      }
    }

    write(top, Number.isFinite(limit) ? `${limit}px` : '');
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(place);
  }

  // The other panels may mount after this one; body's direct children say when.
  const mounts = new MutationObserver(() => schedule());
  mounts.observe(document.body, { childList: true });
  // The experiment switches live on <html> as data attributes.
  const switches = new MutationObserver(() => schedule());
  switches.observe(document.documentElement, { attributes: true });
  // The panel's own size: content opened, closed or filtered, or shown. A
  // limited panel does not grow with its content, which then scrolls.
  resize.observe(node);
  // Showing, hiding or dragging the panel changes its own style attribute;
  // the top and max-height written here do too, and are ignored.
  let seen = '';
  const own = new MutationObserver(() => {
    const state = `${node.style.display}|${node.style.left}|${node.style.top}|${node.className}`;
    if (state !== seen) { seen = state; schedule(); }
  });
  own.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
  // A section opened while the panel is limited changes nothing that is
  // observed above, but its new height must be compared with the room.
  node.addEventListener('toggle', schedule, true);
  addEventListener('resize', schedule);
  schedule();

  return {
    update(next: Options) {
      if (JSON.stringify(next) !== JSON.stringify(options)) schedule();
    },
    destroy() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      attributes.disconnect();
      mounts.disconnect();
      switches.disconnect();
      own.disconnect();
      node.removeEventListener('toggle', schedule, true);
      removeEventListener('resize', schedule);
    },
  };
}
