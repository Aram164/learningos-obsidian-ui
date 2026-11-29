/**
 * Colour-scheme application.
 *
 * There is one scheme: `wine`, the base palette in `00-tokens.css`. It is the
 * absence of a marker rather than a value of one — nothing is written to the
 * body for it. Dark colours are not a LearningOS scheme: `.theme-dark` in
 * `00-tokens.css` follows Obsidian's own light/dark mode, which is host
 * behaviour. DESIGN.md principle 2 is what keeps this true: no component may
 * name a colour, so the root `--los-*` tokens are the whole scheme.
 *
 * The marker machinery stays for two reasons. Obsidian 1.15 paints a saved HTML
 * snapshot of the workspace while it starts, and that snapshot keeps only
 * `class` and `style` from `<body>`; and an earlier build could leave a retired
 * scheme's class (`los-palette-<id>`) on that same body. Applying the scheme
 * removes every one of them, so a learner who had chosen a retired scheme opens
 * on the default rather than on a class no shipped rule matches. The attribute
 * `data-los-palette` is still cleared and set for Diagnostics and snippet
 * authors, exactly as before.
 */

/** The one scheme. The list keeps its shape so `PaletteId` stays a named type. */
export const PALETTES = [
  ['wine', 'Wine — warm paper, berry brand (default)'],
] as const;

export type PaletteId = typeof PALETTES[number][0];

const KNOWN = new Set<string>(PALETTES.map(([id]) => id));

/** Schemes an earlier build offered. Each was its own `los-palette-<id>` body
 *  class, and `custom` set the marker while shipping no rule for it. They are
 *  remembered here only so applying the scheme can strip them. */
export const RETIRED_PALETTES: readonly string[] = [
  'graphite', 'indigo', 'ink', 'midnight', 'slate', 'carbon', 'lamplight', 'daylight', 'nightfall', 'custom',
];

/** Any value — a retired id, an unknown one, a missing one — resolves to the one scheme. */
export function normalizePalette(value: unknown): PaletteId {
  return typeof value === 'string' && KNOWN.has(value)
    ? value as PaletteId
    : 'wine';
}

/** The body class the stylesheet selects for a scheme. */
export function paletteClass(palette: string): string {
  return `los-palette-${palette}`;
}

function clearPaletteClasses(body: HTMLElement): void {
  for (const [id] of PALETTES) body.classList.remove(paletteClass(id));
  for (const id of RETIRED_PALETTES) body.classList.remove(paletteClass(id));
}

export function applyPalette(body: HTMLElement, value: unknown): PaletteId {
  const palette = normalizePalette(value);
  clearPaletteClasses(body);
  if (palette === 'wine') {
    body.removeAttribute('data-los-palette');
  } else {
    body.setAttribute('data-los-palette', palette);
    body.classList.add(paletteClass(palette));
  }
  return palette;
}

/**
 * Apply to every document that can host a `.los-root`, skipping what is not
 * there.
 *
 * One `document` is not enough. Obsidian 1.13.7 opens Settings in a window of
 * its own and supports popped-out leaves, so the body a control can reach and
 * the body the app is rendered into are not always the same element — and a
 * marker written to the wrong one persists correctly while appearing to do
 * nothing at all. Callers pass every body they can name; duplicates are
 * harmless because the write is idempotent.
 */
export function applyPaletteEverywhere(
  bodies: Iterable<HTMLElement | null | undefined>,
  value: unknown,
): PaletteId {
  const palette = normalizePalette(value);
  const seen = new Set<HTMLElement>();
  for (const body of bodies) {
    if (!body || seen.has(body)) continue;
    seen.add(body);
    applyPalette(body, palette);
  }
  return palette;
}

/** Leave no trace in the host DOM when the plugin unloads. */
export function clearPalette(body: HTMLElement): void {
  body.removeAttribute('data-los-palette');
  clearPaletteClasses(body);
}
