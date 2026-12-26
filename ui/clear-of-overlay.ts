/**
 * Keep a corner panel out from under a floating overlay.
 *
 * The dataset/frame navigation overlay sits centred at the top and draws above
 * the panels (z-index 1001). In a narrow editor the Metadata panel's top-right
 * corner reaches under it, hiding the panel header. While the panel sits where
 * its stylesheet puts it, this moves it down just below the overlay whenever
 * the two would overlap, and back when they no longer do. A panel the user has
 * dragged (an inline `left`) is left where they put it.
 */
const GAP = 8;
const MARGIN = 10;

export function clearOfOverlay(node: HTMLElement, selector: string) {
  let overlay: HTMLElement | null = null;
  let frame = 0;
  /** Where the stylesheet puts the panel's top edge, read while unmoved. */
  let naturalTop = 0;
  const resize = new ResizeObserver(() => schedule());
  const attributes = new MutationObserver(() => schedule());

  function release() {
    if (node.style.top) node.style.removeProperty('top');
    if (node.style.maxHeight) node.style.removeProperty('max-height');
  }

  function place() {
    frame = 0;
    if (node.style.left) return; // Dragged: the user chose the position.
    const found = document.querySelector<HTMLElement>(selector);
    if (found !== overlay) {
      if (overlay) { resize.unobserve(overlay); }
      attributes.disconnect();
      overlay = found;
      if (overlay) {
        resize.observe(overlay);
        attributes.observe(overlay, { attributes: true, attributeFilter: ['style', 'class'] });
      }
    }
    if (!overlay || node.getClientRects().length === 0 || overlay.getClientRects().length === 0) { release(); return; }
    const panel = node.getBoundingClientRect();
    if (!node.style.top) naturalTop = panel.top;
    const cover = overlay.getBoundingClientRect();
    const overlaps = cover.left < panel.right && cover.right > panel.left
      && cover.top < naturalTop + panel.height && cover.bottom > naturalTop;
    if (!overlaps) { release(); return; }
    // Only write on a change: these writes are style mutations this watches.
    const top = `${Math.round(cover.bottom + GAP)}px`;
    const maxHeight = `${Math.max(120, Math.round(innerHeight - cover.bottom - GAP - MARGIN))}px`;
    if (node.style.top !== top) node.style.top = top;
    if (node.style.maxHeight !== maxHeight) node.style.maxHeight = maxHeight;
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(place);
  }

  // The overlay may mount after the panel; body's direct children say when.
  const mounts = new MutationObserver(() => { if (document.querySelector(selector) !== overlay) schedule(); });
  mounts.observe(document.body, { childList: true });
  resize.observe(node);
  // Showing, hiding or dragging the panel changes its own style attribute;
  // the top and max-height written here do too, and are ignored.
  let seen = '';
  const own = new MutationObserver(() => {
    const state = `${node.style.display}|${node.style.left}|${node.className}`;
    if (state !== seen) { seen = state; schedule(); }
  });
  own.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
  addEventListener('resize', schedule);
  schedule();

  return {
    destroy() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      attributes.disconnect();
      mounts.disconnect();
      own.disconnect();
      removeEventListener('resize', schedule);
    },
  };
}
