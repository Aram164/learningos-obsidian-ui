/**
 * Reveal what an explicit action produced inside its own scroll region
 * (#24 #26 #28 #35 #36): the smallest move that shows it, below any sticky
 * band, never a move when it is already in view. Scrolls are instant, so
 * reduced-motion settings are respected by construction.
 */

export interface RevealGeometry {
  /** Visible band of the scroller: its top (below any sticky band) and bottom. */
  readonly viewTop: number;
  readonly viewBottom: number;
  /** The span to show: the top of its first part and the bottom of its last. */
  readonly top: number;
  readonly bottom: number;
  readonly margin?: number;
}

/**
 * How far to scroll (positive = down). The top of the span wins over its
 * bottom: when both cannot fit, the top lands just below the band.
 */
export function revealDelta({ viewTop, viewBottom, top, bottom, margin = 8 }: RevealGeometry): number {
  if (top < viewTop) return top - viewTop - margin;
  if (bottom > viewBottom) return Math.max(0, Math.min(bottom - viewBottom + margin, top - viewTop - margin));
  return 0;
}

interface Box { getBoundingClientRect?(): { top: number; bottom: number; left: number; right: number } }
type Scroller = HTMLElement & Box;

function rect(node: Box | null | undefined) {
  return node && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
}

/**
 * Scroll `root` vertically so the span from `first` to `last` shows below
 * `sticky` (a pinned toolbar inside `root`), preferring the top of `first`.
 */
export function revealInScroller(
  root: Scroller,
  first: Box,
  last: Box = first,
  sticky: Box | null = null,
): number {
  const view = rect(root);
  const head = rect(first);
  const tail = rect(last);
  if (!view || !head || !tail) return 0;
  const band = rect(sticky);
  const delta = revealDelta({
    viewTop: band ? Math.max(view.top, band.bottom) : view.top,
    viewBottom: view.bottom,
    top: head.top,
    bottom: tail.bottom,
  });
  if (delta) root.scrollTop += delta;
  return delta;
}

/**
 * Where a new result set or a newly opened page begins (#26 #35): when its
 * start is out of view (above the band, or in the last `lead` pixels), move it
 * to just below the band; otherwise leave the scroll alone.
 */
export function startDelta({ viewTop, viewBottom, top, margin = 8, lead = 32 }:
  { viewTop: number; viewBottom: number; top: number; margin?: number; lead?: number }): number {
  return top < viewTop || top > viewBottom - lead ? top - viewTop - margin : 0;
}

export function revealStart(root: Scroller, target: Box, sticky: Box | null = null): number {
  const view = rect(root);
  const box = rect(target);
  if (!view || !box) return 0;
  const band = rect(sticky);
  const delta = startDelta({ viewTop: band ? Math.max(view.top, band.bottom) : view.top, viewBottom: view.bottom, top: box.top });
  if (delta) root.scrollTop += delta;
  return delta;
}

/** The nearest ancestor that scrolls vertically, or null where there is no layout. */
export function scrollParent(node: HTMLElement | null): HTMLElement | null {
  const view = node?.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== 'function') return null;
  for (let at = node?.parentElement ?? null; at; at = at.parentElement) {
    const overflow = view.getComputedStyle(at).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && at.scrollHeight > at.clientHeight) return at;
  }
  return null;
}

/** The horizontal twin, for column trails (#36). */
export function revealHorizontally(root: Scroller, target: Box): number {
  const view = rect(root);
  const box = rect(target);
  if (!view || !box) return 0;
  const delta = revealDelta({ viewTop: view.left, viewBottom: view.right, top: box.left, bottom: box.right });
  if (delta) root.scrollLeft = (root.scrollLeft || 0) + delta;
  return delta;
}
