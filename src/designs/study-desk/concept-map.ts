/**
 * The learning order of a part of the Atlas, drawn like the drawing on a concept's
 * own page: cards, and arrows from what comes first to what builds on it.
 *
 * Every line is a recorded prerequisite. Resting on a card lights the way through
 * it: everything that leads there, and everything it leads to.
 */
import { conceptLabel, type AtlasGraph } from '../../features/atlas/graph';
import type { AtlasScreenHost } from '../screens';
import { arrangeOrder, type OrderGroup, type OrderLink } from './order-layout';
import { peek, type PeekCard } from './peek';

export interface ConceptMap {
  readonly view: AtlasScreenHost;
  readonly graph: AtlasGraph;
  readonly links: readonly OrderLink[];
  /** The quiet line under a name: the lecture that teaches it, the module it comes from. */
  readonly under: (id: string) => string;
  /** Concepts that belong to another part and stand here because a line leads to them. */
  readonly away: ReadonlySet<string>;
  readonly open: (id: string) => unknown;
  readonly preview: (id: string) => PeekCard | null;
}

function reach(start: string, links: readonly OrderLink[], from: 'from' | 'to', to: 'from' | 'to'): Set<string> {
  const found = new Set([start]);
  for (const id of found) for (const link of links) if (link[from] === id) found.add(link[to]);
  return found;
}

interface DrawnLine {
  readonly path: SVGPathElement;
  readonly links: readonly OrderLink[];
}

/** The arrows of one group. Cards grow with their names, so the ends are measured, and again when they change. */
function drawLines(view: AtlasScreenHost, group: HTMLElement, { lines }: OrderGroup, places: ReadonlyMap<string, HTMLElement>): DrawnLine[] {
  const doc = group.ownerDocument;
  if (!doc?.createElementNS || typeof ResizeObserver !== 'function') return [];
  const ns = 'http://www.w3.org/2000/svg';
  const sheet = doc.createElementNS(ns, 'svg');
  sheet.setAttribute('aria-hidden', 'true');
  sheet.setAttribute('class', 'sd-concept-arrows');
  group.prepend(sheet);
  const drawn = lines.map((line) => ({ line, path: sheet.appendChild(doc.createElementNS(ns, 'path')) }));
  const observer = new ResizeObserver(() => {
    const frame = group.getBoundingClientRect();
    for (const { line, path } of drawn) {
      const from = places.get(line.from);
      const to = places.get(line.to);
      if (!from || !to) continue;
      const start = from.getBoundingClientRect();
      const end = to.getBoundingClientRect();
      const passes = !from.hasAttribute('data-concept-id');
      const arrives = to.hasAttribute('data-concept-id');
      const x = start.right - frame.left + (passes ? 0 : 5);
      const y = start.top + start.height / 2 - frame.top;
      const u = end.left - frame.left - (arrives ? 7 : 0);
      const v = end.top + end.height / 2 - frame.top;
      const middle = (x + u) / 2;
      // A line that passes a column first runs straight through its place there.
      const lead = passes ? `M${start.left - frame.left} ${y} H${x}` : `M${x} ${y}`;
      path.setAttribute('d', `${lead} C${middle} ${y} ${middle} ${v} ${u} ${v}${arrives ? ' m-6 -5 6 5 -6 5' : ''}`);
    }
  });
  observer.observe(group);
  for (const place of places.values()) observer.observe(place);
  view.addRenderCleanup(() => observer.disconnect());
  return drawn.map(({ line, path }) => ({ path, links: line.links }));
}

export function renderConceptMap(parent: HTMLElement, map: ConceptMap): void {
  const { view, graph, links, under, away, open, preview } = map;
  const nameOf = (id: string) => conceptLabel(graph, id);
  const groups = arrangeOrder(links, nameOf);
  const circle = groups.flatMap((group) => group.circle);
  if (circle.length) {
    parent.createEl('p', {
      cls: 'sd-callout',
      text: `Some connections go round in a circle, so they give no order: ${circle.map(nameOf).join(', ')}.`,
    });
  }
  const board = parent.createDiv({ cls: 'sd-concept-map' });
  const cards = new Map<string, HTMLElement>();
  const lines: DrawnLine[] = [];

  const light = (id: string | null) => {
    const before = id ? reach(id, links, 'to', 'from') : new Set<string>();
    const after = id ? reach(id, links, 'from', 'to') : new Set<string>();
    board.toggleClass('is-tracing', Boolean(id));
    for (const [key, card] of cards) card.toggleClass('is-on', before.has(key) || after.has(key));
    for (const line of lines) {
      const on = line.links.some(({ from, to }) => (before.has(from) && before.has(to)) || (after.has(from) && after.has(to)));
      line.path.classList.toggle('is-on', on);
      // The lit way lies on top of the others.
      if (on) line.path.parentNode?.appendChild(line.path);
    }
  };

  for (const group of groups) {
    const drawing = board.createDiv({ cls: 'sd-map-group' });
    drawing.style.setProperty('--sd-columns', String(group.columns.length));
    const places = new Map<string, HTMLElement>();
    for (const slots of group.columns) {
      const column = drawing.createDiv({ cls: 'sd-map-column' });
      for (const { key, concept } of slots) {
        if (!concept) {
          places.set(key, column.createDiv({ cls: 'sd-map-pass', attr: { 'aria-hidden': 'true' } }));
          continue;
        }
        const card = column.createEl('button', {
          cls: `sd-atlas-node-card is-clickable${away.has(concept) ? ' is-away' : ''}`,
          attr: { type: 'button', 'data-concept-id': concept, 'data-los-focus-id': `concept:${concept}` },
        });
        card.createEl('strong', { text: nameOf(concept) });
        const place = under(concept);
        if (place) card.createSpan({ cls: 'sd-map-under', text: place });
        const needs = links.filter((link) => link.to === concept).map((link) => nameOf(link.from));
        if (needs.length) card.createSpan({ cls: 'los-sr-only', text: `Needs ${needs.join(', ')}` });
        card.addEventListener('mouseenter', () => light(concept));
        card.addEventListener('mouseleave', () => light(null));
        card.addEventListener('focus', () => light(concept));
        card.addEventListener('blur', () => light(null));
        card.addEventListener('click', () => {
          view.selectedElementId = `concept:${concept}`;
          open(concept);
        });
        peek(card, () => preview(concept), 'below');
        cards.set(concept, card);
        places.set(key, card);
      }
    }
    lines.push(...drawLines(view, drawing, group, places));
  }
}
