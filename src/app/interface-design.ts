/**
 * Which interface design is on screen — Study Desk, the only one.
 *
 * A design is a complete way of presenting the same system: the same manifest,
 * routes, gateway writes and drafts, drawn differently. Study Desk is the only
 * shipped design (Aram, 2026-11-29: keep Study Desk only), so nothing chooses
 * between designs any more: no Settings control, no sidebar toggle, no
 * command. Every saved `uiDesign` value — a retired `'focus'` or `'classic'`,
 * an unknown id, a missing key — degrades to Study Desk, so a vault that chose
 * a retired design never opens unstyled.
 *
 * The registry keeps its shape (one row) because `src/designs/registry.ts`
 * names the design's screens by it, and the regression suites read it. Its
 * colour scheme is the single default, `wine`; see `src/app/palette.ts`.
 *
 * Like the palette, the design is a marker on `document.body`, and for the
 * same reason: `los-root` is applied in ten places including modals mounted
 * outside the view tree. Study Desk sets the class `los-ui-study-desk` (which
 * the stylesheet selects) and the attribute `data-los-ui` on `document.body`.
 * The class is the one that matters: Obsidian 1.15's startup snapshot keeps
 * only the body's `class` and `style`, so a design held in an attribute was
 * missing from the picture painted at every launch. The body-class mechanism
 * is kept for that snapshot even though the design can no longer change, and
 * the classes a retired design left behind are removed with it.
 * An internal test-only sentinel (`BASE_VIEWS_DESIGN_ID`) removes both and lets
 * base feature-view regression suites exercise `src/views/*` + `src/features/*`
 * directly.
 */
import { applyPaletteEverywhere, type PaletteId } from './palette';

export const BASE_VIEWS_DESIGN_ID = '__base_views__';

export interface InterfaceDesignInfo {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** The colour schemes this design is drawn for, in the order they are offered. */
  readonly palettes: readonly PaletteId[];
  readonly defaultPalette: PaletteId;
}

/** The one shipped design. `src/designs/registry.ts` names its screens. */
export const INTERFACE_DESIGNS: readonly InterfaceDesignInfo[] = [
  {
    id: 'study-desk',
    label: 'Study Desk',
    description: 'Warm paper, an open-book session, and an Atlas you walk through as a map.',
    palettes: ['wine'],
    defaultPalette: 'wine',
  },
];

/** Designs an earlier build could leave on the body, each as its own `los-ui-*` class. */
const RETIRED_DESIGN_IDS: readonly string[] = ['focus', 'classic'];

export const DEFAULT_INTERFACE_DESIGN = 'study-desk';

/** The settings the design marker reads. */
export interface InterfaceDesignSettings {
  uiDesign: string;
}

/** A stale, retired or hand-edited id degrades to Study Desk, never to an unstyled app. */
export function normalizeInterfaceDesign(value: unknown): string {
  return typeof value === 'string' && INTERFACE_DESIGNS.some((design) => design.id === value)
    ? value
    : DEFAULT_INTERFACE_DESIGN;
}

export function interfaceDesign(value: unknown): InterfaceDesignInfo {
  const id = normalizeInterfaceDesign(value);
  return INTERFACE_DESIGNS.find((design) => design.id === id) ?? INTERFACE_DESIGNS[0]!;
}

/** The colour scheme the design shows: its one default. Nothing is remembered per design. */
export function designPalette(settings: InterfaceDesignSettings): PaletteId {
  return interfaceDesign(settings.uiDesign).defaultPalette;
}

/** The body class the stylesheet selects for a design. */
export function designClass(id: string): string {
  return `los-ui-${id}`;
}

function clearDesignClasses(body: HTMLElement): void {
  for (const design of INTERFACE_DESIGNS) body.classList.remove(designClass(design.id));
  for (const id of RETIRED_DESIGN_IDS) body.classList.remove(designClass(id));
}

/** Apply the design and its scheme to every document that can host a `.los-root`. */
export function applyInterfaceDesign(
  bodies: Iterable<HTMLElement | null | undefined>,
  settings: InterfaceDesignSettings,
): string {
  const isBaseViews = settings.uiDesign === BASE_VIEWS_DESIGN_ID;
  const id = isBaseViews ? BASE_VIEWS_DESIGN_ID : normalizeInterfaceDesign(settings.uiDesign);
  const targets = [...new Set(bodies)];
  for (const body of targets) {
    if (!body) continue;
    clearDesignClasses(body);
    if (isBaseViews) {
      body.removeAttribute('data-los-ui');
    } else {
      body.setAttribute('data-los-ui', id);
      body.classList.add(designClass(id));
    }
  }
  applyPaletteEverywhere(targets, designPalette(settings));
  return id;
}

export function clearInterfaceDesign(body: HTMLElement): void {
  body.removeAttribute('data-los-ui');
  clearDesignClasses(body);
}
