/**
 * The pieces every Study Desk screen is built from (Figma frame 15, "The rules
 * every screen follows"): a breadcrumb head, Literata titles, whole-row targets,
 * one spine colour per module, and one filled action per view.
 */
import { button, filterTabs, icon, manifestFreshness } from '../../components';
import type { ManifestStore } from '../../manifest-store';
import {
  coverOf,
  moduleFacts,
  moduleLongTitle,
  moduleName,
  moduleShort,
  moduleState,
  stageName,
  unitLabel,
  type Cover,
  type UnitLabel,
} from '../../features/module/labels';
import type { ApplicationRouter } from '../../app/router';
import type { DesignView } from '../screens';

export {
  coverOf,
  moduleFacts,
  moduleLongTitle,
  moduleName,
  moduleShort,
  moduleState,
  stageName,
  unitLabel,
  type Cover,
  type UnitLabel,
};
const pageClasses = new WeakMap<HTMLElement, string>();

/** Start a page. Classes from another design's last draw stay inert: every rule is scoped. */
export function deskPage(root: HTMLElement, name: string, store: Pick<ManifestStore, 'stale' | 'error'>): HTMLElement {
  const previous = pageClasses.get(root);
  if (previous) root.removeClass(previous);
  root.onscroll = null;
  root.empty();
  manifestFreshness(root, store);
  root.addClass('los-root', 'sd-page', `sd-${name}`);
  pageClasses.set(root, `sd-${name}`);
  return root;
}

/** Remove Study Desk frame classes before a classic view renders in the same leaf. */
export function clearDeskPage(root: HTMLElement): void {
  const previous = pageClasses.get(root);
  if (previous) {
    root.removeClass(previous);
    pageClasses.delete(root);
  }
  root.removeClass('sd-page');
}

export interface Crumb {
  readonly label: string;
  readonly go?: () => unknown;
}

const watched = new WeakSet<HTMLElement>();

/**
 * The toolbar gets its hairline only while something has scrolled under it.
 * The page is still empty here, and reading its scroll position now would make
 * the browser lay it out empty and lose the reader's place: so it waits a frame.
 */
function watchScroll(root: HTMLElement): void {
  const mark = () => root.toggleClass('is-scrolled', (root.scrollTop ?? 0) > 6);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(mark); else mark();
  if (watched.has(root)) return;
  watched.add(root);
  root.addEventListener('scroll', mark, { passive: true });
}

/**
 * The toolbar: where you are on the left, the page's views in the middle, a
 * couple of plain actions on the right. `centre` fills the middle when a page
 * has more than one view.
 */
export function deskHead(
  parent: HTMLElement,
  crumbs: readonly Crumb[],
  view: DesignView & { readonly plugin: { readonly router: ApplicationRouter } },
  centre: ((slot: HTMLElement) => unknown) | null = null,
): HTMLElement {
  watchScroll(parent);
  const bar = parent.createDiv({ cls: 'sd-toolbar' });
  const location = bar.createDiv({ cls: 'sd-location' });
  const { leaf, plugin: { router } } = view;
  const history = location.createDiv({ cls: 'sd-history', attr: { role: 'group', 'aria-label': 'Navigation history' } });
  for (const [direction, label, glyph] of [['back', 'Back', 'chevron-left'], ['forward', 'Forward', 'chevron-right']] as const) {
    const control = history.createEl('button', { cls: 'sd-history-button', attr: { type: 'button', 'aria-label': label } });
    control.disabled = !router.paneHistoryAvailable(leaf, direction);
    icon(control.createSpan(), glyph);
    control.addEventListener('click', () => { void router.movePaneHistory(leaf, direction); });
  }
  const trail = location.createEl('nav', { cls: 'sd-crumbs', attr: { 'aria-label': 'Location' } });
  crumbs.forEach((crumb, index) => {
    if (index) icon(trail.createSpan({ cls: 'sd-crumb-sep' }), 'chevron-right');
    const last = index === crumbs.length - 1;
    if (crumb.go && !last) {
      trail.createEl('button', { cls: 'sd-crumb is-clickable', text: crumb.label, attr: { type: 'button' } })
        .addEventListener('click', () => crumb.go?.());
    } else {
      trail.createSpan({ cls: `sd-crumb${last ? ' is-current' : ''}`, text: crumb.label, ...(last ? { attr: { 'aria-current': 'page' } } : {}) });
    }
  });
  if (centre) centre(bar.createDiv({ cls: 'sd-toolbar-centre' }));
  return bar.createDiv({ cls: 'sd-toolbar-actions' });
}

/** A round toolbar button; its name is its tooltip. */
export function toolButton(parent: HTMLElement, glyph: string, label: string, go: () => unknown): HTMLButtonElement {
  const control = parent.createEl('button', { cls: 'sd-tool is-clickable', attr: { type: 'button', 'aria-label': label } });
  icon(control.createSpan(), glyph);
  control.addEventListener('click', () => go());
  return control;
}

const thumbs = new WeakMap<HTMLElement, Map<string, { readonly left: number; readonly width: number }>>();

/**
 * A switch between views of one page. Choosing redraws the page, so the raised
 * part is carried over: it starts where it was and slides to where it is.
 */
export function deskTabs<T extends string>(
  parent: HTMLElement,
  page: HTMLElement,
  label: string,
  tabs: ReadonlyArray<readonly [T, string]>,
  active: T,
  choose: (value: T) => unknown,
  countOf: ((value: T) => number) | null = null,
): HTMLElement {
  const row = filterTabs(parent, label, tabs, active, choose, countOf);
  if (typeof requestAnimationFrame !== 'function' || typeof row.querySelector !== 'function') return row;
  requestAnimationFrame(() => {
    const thumb = row.querySelector<HTMLElement>('.is-active');
    if (!thumb?.offsetWidth) return;
    const known = thumbs.get(page) ?? new Map<string, { left: number; width: number }>();
    const from = known.get(label);
    const to = { left: thumb.offsetLeft, width: thumb.offsetWidth };
    known.set(label, to);
    thumbs.set(page, known);
    if (!from || from.left === to.left || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    thumb.animate(
      [{ translate: `${from.left - to.left}px 0`, width: `${from.width}px` }, { translate: '0 0', width: `${to.width}px` }],
      { duration: 240, easing: 'cubic-bezier(.2, .7, .2, 1)', pseudoElement: '::before' },
    );
  });
  return row;
}

/**
 * A native button that is the whole row, as on every list in this design. Its
 * own words name it; a `label` is only for a row that says more to the eye than
 * to the ear.
 */
export function deskRow(
  parent: HTMLElement,
  cls: string,
  label: string | null,
  open: () => unknown,
): HTMLButtonElement {
  const row = parent.createEl('button', {
    cls: `sd-row is-clickable ${cls}`.trim(),
    attr: { type: 'button' },
  });
  if (label) labelControl(row, label);
  row.addEventListener('click', () => open());
  return row;
}

/** The search field of a page. It looks and sits the same on every page that has one. */
export function searchField(
  parent: HTMLElement,
  words: string,
  value: string,
  changed: (value: string) => unknown,
  options: { readonly label?: string; readonly cls?: string } = {},
): HTMLInputElement {
  const field = parent.createEl('label', { cls: 'sd-search' });
  icon(field.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const input = field.createEl('input', {
    cls: `sd-search-input ${options.cls ?? ''}`.trim(),
    attr: { type: 'search', placeholder: words, 'aria-label': options.label ?? words },
  });
  input.value = value;
  input.addEventListener('input', () => changed(input.value));
  return input;
}

/** A choice of a pull-down: its value, its words in the menu, and shorter words for the capsule. */
export type Choice = readonly [value: string, words: string, short?: string];

/**
 * A pull-down as wide as the choice it shows. A native select sizes itself to its
 * longest option, so the capsule draws the chosen words itself and lays the real
 * select over them, transparent: keyboard, screen readers and the system menu
 * still meet the native control. The first choice is the one that filters nothing.
 */
export function pullDown(parent: HTMLElement, label: string, choices: readonly Choice[], value: string, chosen: ((value: string) => unknown) | null = null): HTMLSelectElement {
  const wrap = parent.createEl('label', { cls: 'sd-chip-select' });
  const shown = wrap.createSpan({ cls: 'sd-chip-select-text', attr: { 'aria-hidden': 'true' } });
  const select = wrap.createEl('select', { cls: 'sd-chip-select-input', attr: { 'aria-label': label } });
  for (const [key, text] of choices) select.createEl('option', { text, attr: { value: key } });
  select.value = value;
  icon(wrap.createSpan({ cls: 'sd-chip-select-glyph' }), 'chevron-down');
  const sync = () => {
    const choice = choices.find(([key]) => key === select.value) ?? choices[0];
    shown.setText(choice?.[2] ?? choice?.[1] ?? label);
    wrap.toggleClass('is-active', select.value !== choices[0]?.[0]);
  };
  select.addEventListener('change', () => { sync(); chosen?.(select.value); });
  sync();
  return select;
}

let controlLabelId = 0;

/** Obsidian uses aria-label as a hover tooltip. Reference the name instead. */
export function labelControl(control: HTMLElement, label: string): void {
  const id = `sd-control-label-${++controlLabelId}`;
  control.createSpan({ cls: 'los-sr-only', text: label, attr: { id } });
  control.setAttr('aria-labelledby', id);
}

export function chevron(parent: HTMLElement, name = 'chevron-right'): HTMLElement {
  return icon(parent.createSpan({ cls: 'sd-chevron' }), name);
}

/** A segmented bar that says how far along something is. Words beside it repeat the state. */
export function stageBars(parent: HTMLElement, total: number, done: number, current: number | null = null): HTMLElement {
  const bars = parent.createDiv({ cls: 'sd-bars', attr: { 'aria-hidden': 'true' } });
  for (let index = 0; index < total; index += 1) {
    const state = index === current ? 'is-current' : index < done ? 'is-done' : '';
    bars.createSpan({ cls: `sd-bar ${state}`.trim() });
  }
  return bars;
}

/**
 * A heading. One that leads somewhere is a button with a chevron, so the way to
 * the whole list stands where the list is named.
 */
export function deskHeading(
  parent: HTMLElement,
  title: string,
  open: (() => unknown) | null = null,
  tag: 'h2' | 'h3' = 'h2',
  cls = 'sd-heading',
): HTMLElement {
  const heading = parent.createEl(tag, { cls, ...(open ? {} : { text: title }) });
  if (open) {
    const link = heading.createEl('button', { cls: 'sd-heading-link is-clickable', attr: { type: 'button' } });
    link.createSpan({ text: title });
    chevron(link);
    link.addEventListener('click', () => open());
  }
  return heading;
}

/** A plain text link that reads as part of a sentence. */
export function textLink(parent: HTMLElement, label: string, go: () => unknown): HTMLButtonElement {
  const link = button(parent, label, go, 'tertiary');
  link.addClass('sd-link');
  return link;
}

/** A group in the side column: a small heading, which may lead to the whole list, and plain rows. */
export function sideGroup(parent: HTMLElement, title: string, open: (() => unknown) | null = null): HTMLElement {
  const group = parent.createDiv({ cls: 'sd-side-group' });
  deskHeading(group, title, open, 'h3', 'sd-eyebrow');
  return group;
}

/** One plain row of the side column: an optional glyph, a name, an optional fact on the right. */
export function sideRow(
  parent: HTMLElement,
  title: string,
  open: () => unknown,
  options: { readonly glyph?: string; readonly fact?: string; readonly under?: string; readonly label?: string } = {},
): HTMLButtonElement {
  const row = deskRow(parent, 'sd-side-row', options.label ?? null, open);
  if (options.glyph) icon(row.createSpan({ cls: 'sd-side-glyph' }), options.glyph);
  const copy = row.createDiv({ cls: 'sd-row-copy' });
  copy.createEl('strong', { text: title });
  if (options.under) copy.createDiv({ cls: 'sd-row-facts', text: options.under });
  if (options.fact) row.createSpan({ cls: 'sd-row-facts', text: options.fact });
  return row;
}

/** The rest of a list, at its end: "42 more". */
export function moreRow(parent: HTMLElement, words: string, open: () => unknown): HTMLButtonElement {
  const row = deskRow(parent, 'sd-side-row sd-more-row', null, open);
  row.createSpan({ text: words });
  return row;
}

const grown = new WeakMap<object, Set<string>>();

/**
 * A list that shows its first rows and, on request, the rest in place. What was
 * opened stays open in this pane, so Back still finds the row it left. `draw`
 * puts one row into `parent`.
 */
export function growingList<T>(
  parent: HTMLElement,
  pane: object,
  key: string,
  items: readonly T[],
  first: number,
  draw: (item: T) => HTMLElement,
): void {
  const open = grown.get(pane) ?? new Set<string>();
  grown.set(pane, open);
  // One row more takes no more room than the row that would announce it.
  if (open.has(key) || items.length <= first + 1) {
    for (const item of items) draw(item);
    return;
  }
  for (const item of items.slice(0, first)) draw(item);
  const more = moreRow(parent, `${items.length - first} more`, () => {
    open.add(key);
    more.remove();
    items.slice(first).map(draw)[0]?.focus({ preventScroll: true });
  });
}
