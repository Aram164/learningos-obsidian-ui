/**
 * Concepts as one running line: "Convexity; Chain rule; and 16 more". Every name
 * is a link, and resting on it says what the concept is. What the reader opened
 * stays open in this pane, so Back finds the name it left.
 */
import { button } from '../../components';
import { conceptLabel, type AtlasGraph } from '../../features/atlas/graph';
import type { AtlasScreenHost } from '../screens';
import { peek, type PeekCard } from './peek';

const opened = new WeakMap<object, Set<string>>();

export interface ConceptNames {
  readonly view: AtlasScreenHost;
  readonly graph: AtlasGraph;
  /** Names this line among the others of the pane. */
  readonly key: string;
  readonly ids: readonly string[];
  readonly preview: (id: string) => PeekCard | null;
  readonly open: (id: string) => unknown;
  /** So many stand there until the reader asks for the rest. All of them when absent. */
  readonly first?: number;
  /** The attribute that carries the concept's id. */
  readonly attribute?: string;
}

/** One name of the line. A button cannot break across two lines, and a long name has to, like any words. */
export function runningName(line: HTMLElement, text: string, open: () => unknown): HTMLElement {
  const name = line.createEl('a', { cls: 'sd-concept-chip', text, attr: { role: 'link', tabindex: '0' } });
  name.addEventListener('click', () => open());
  name.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    open();
  });
  return name;
}

export function conceptNames(parent: HTMLElement, { view, graph, key, ids, preview, open, first = ids.length, attribute = 'data-concept-id' }: ConceptNames): void {
  const known = opened.get(view.leaf) ?? new Set<string>();
  opened.set(view.leaf, known);
  const line = parent.createDiv({ cls: 'sd-concept-chips' });
  const draw = (focus: 'first-new' | 'toggle' | null = null) => {
    line.empty();
    const all = known.has(key) || ids.length <= first;
    const drawn = (all ? ids : ids.slice(0, first)).map((id) => {
      const place = `${key}:${id}`;
      const name = runningName(line, conceptLabel(graph, id), () => {
        view.selectedElementId = place;
        open(id);
      });
      name.setAttrs({ [attribute]: id, 'data-los-focus-id': place });
      peek(name, () => preview(id), 'below');
      return name;
    });
    if (ids.length > first) {
      const toggle = button(line, all ? 'Show fewer' : `Show ${ids.length - first} more here`, () => {
        if (all) known.delete(key); else known.add(key);
        draw(all ? 'toggle' : 'first-new');
      }, 'quiet');
      toggle.addClass('sd-concept-chip-more');
      toggle.setAttr('aria-expanded', String(all));
      const heading = parent.querySelector?.('h3, h2')?.textContent;
      if (heading) toggle.setAttr('aria-label', `${toggle.textContent} · ${heading}`);
      if (focus === 'toggle') toggle.focus({ preventScroll: true });
    }
    if (focus === 'first-new') drawn[first]?.focus({ preventScroll: true });
  };
  draw();
}
