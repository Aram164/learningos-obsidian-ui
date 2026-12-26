import type { AtlasScreenHost } from '../screens';

/** Draw only direct prerequisites. Measure the actual cards, since rationale
 * length, font and pane width all affect the endpoints. The stacked layout
 * has the same reading order and explicit relation text without crossing lines. */
export function conceptArrows(
  view: AtlasScreenHost,
  grid: HTMLElement,
  before: HTMLElement,
  center: HTMLElement,
  after: HTMLElement,
): void {
  const doc = grid.ownerDocument;
  if (!doc?.createElementNS || typeof ResizeObserver !== 'function') return;
  const ns = 'http://www.w3.org/2000/svg';
  const lines = doc.createElementNS(ns, 'svg');
  lines.setAttribute('aria-hidden', 'true');
  lines.setAttribute('class', 'sd-concept-arrows');
  grid.appendChild(lines);
  const links = [
    ...Array.from(before.querySelectorAll<HTMLElement>('.sd-atlas-rel-card'), (card) => [card, center] as const),
    ...Array.from(after.querySelectorAll<HTMLElement>('.sd-atlas-rel-card'), (card) => [center, card] as const),
  ].map(([from, to]) => ({ from, to, path: lines.appendChild(doc.createElementNS(ns, 'path')) }));
  const observer = new ResizeObserver(() => {
    const bounds = grid.getBoundingClientRect();
    for (const { from, to, path } of links) {
      const start = from.getBoundingClientRect();
      const end = to.getBoundingClientRect();
      const x = start.right - bounds.left + 5;
      const y = start.top + start.height / 2 - bounds.top;
      const u = end.left - bounds.left - 7;
      const v = end.top + end.height / 2 - bounds.top;
      const mid = (x + u) / 2;
      path.setAttribute('d', u <= x ? '' :
        `M${x} ${y} C${mid} ${y} ${mid} ${v} ${u} ${v} m-6 -5 6 5 -6 5`);
    }
  });
  observer.observe(grid);
  for (const { from, to } of links) {
    observer.observe(from);
    observer.observe(to);
  }
  view.addRenderCleanup(() => observer.disconnect());
}
