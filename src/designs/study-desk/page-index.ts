/**
 * "On this page": a short table of contents in the side column of a long page.
 * It says where on the page you are while you scroll, and takes you to a part.
 */
import { sideGroup } from './parts';

export interface PageIndexEntry {
  readonly label: string;
  readonly count?: string;
  /** The part of the page, looked up when needed: opening a part may redraw it. */
  readonly part: () => HTMLElement | null | undefined;
  /** Whatever has to happen before the part can be shown, such as unfolding it. */
  readonly before?: () => unknown;
}

/** The height of the page's own bar. A page with more pinned under it says so in `band`. */
const TOOLBAR = 52;

export function pageIndex(
  root: HTMLElement,
  side: HTMLElement,
  label: string,
  entries: readonly PageIndexEntry[],
  band: () => number = () => TOOLBAR,
): (() => void) | undefined {
  if (entries.length < 2) return;
  const nav = sideGroup(side, 'On this page').createEl('nav', { cls: 'sd-index', attr: { 'aria-label': label } });
  const rows = entries.map((entry) => {
    const item = nav.createEl('button', { cls: 'sd-index-item is-clickable', attr: { type: 'button' } });
    item.createSpan({ cls: 'sd-index-label', text: entry.label });
    if (entry.count) item.createSpan({ cls: 'sd-index-count', text: entry.count });
    item.addEventListener('click', () => {
      entry.before?.();
      const part = entry.part();
      if (!part?.getBoundingClientRect || !root.scrollTo) return;
      const top = root.scrollTop + part.getBoundingClientRect().top - root.getBoundingClientRect().top - band() - 10;
      const calm = root.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches;
      root.scrollTo({ top, behavior: calm ? 'instant' : 'smooth' });
      if (part.hasAttribute('tabindex')) part.focus({ preventScroll: true });
    });
    return { entry, item };
  });
  const sync = () => {
    // A folded directory has no measurable sections. A replaced index may
    // also have a frame queued from the search before this one.
    if (side.hidden || !nav.isConnected) return;
    const line = root.getBoundingClientRect().top + band() + 24;
    const atEnd = root.scrollTop > 0 && root.scrollHeight - root.clientHeight - root.scrollTop <= 2;
    const reached = rows.filter(({ entry }) => (entry.part()?.getBoundingClientRect().top ?? Infinity) <= line);
    const current = atEnd ? rows.at(-1) : reached.at(-1) ?? rows[0];
    for (const row of rows) {
      if (row === current) row.item.setAttr('aria-current', 'location');
      else row.item.removeAttribute('aria-current');
    }
  };
  if (typeof root.getBoundingClientRect !== 'function') return;
  // The page's own listener slot: starting a page clears it.
  root.onscroll = sync;
  // Measured once the page is whole, never while it is being built.
  root.ownerDocument.defaultView?.requestAnimationFrame(sync);
  return sync;
}
