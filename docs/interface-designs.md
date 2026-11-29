# Interface design

Study Desk is the only interface design (Aram, 2026-11-29: keep Study Desk
only). A design changes how things are drawn and nothing else: same manifest,
routes, gateway writes and drafts. It may not add a write path, a route, or a
fact of its own.

## How it is applied

`src/app/interface-design.ts` holds the registry — one row, `study-desk`, with
the single default colour scheme — and the body marker. Like the palette, the
marker goes on `document.body`, because `los-root` is applied in ten places
including modals mounted outside the view tree. `applyInterfaceDesign` sets the
class `los-ui-study-desk` (which the stylesheet selects) and the attribute
`data-los-ui` on every body it is given, once at registration and again on
`onLayoutReady`. The class is what matters: Obsidian 1.15 paints a saved HTML
snapshot of the workspace while it starts, and that snapshot keeps only the
body's `class` and `style`, so a design held in an attribute was missing from it.
The mechanism is kept for that snapshot even though the design can no longer change.

Nothing chooses between designs: no Settings control, no sidebar toggle, no
command. `normalizeInterfaceDesign` returns `'study-desk'` for anything else, so
a saved `'focus'`, `'classic'`, unknown or missing value degrades to Study Desk at
load (`main.ts`). Classes a retired design or scheme left on the body are removed
on the next apply. `BASE_VIEWS_DESIGN_ID` (`'__base_views__'`) is a test-only
sentinel that removes the marker so regression suites exercise `src/views/*` and
`src/features/*` directly; it is never a saved value.

## Screens

`src/designs/screens.ts` lists what Study Desk may replace: `nav`, `home`,
`learn`, `moduleList`, `moduleDetail`, `unit`, `atlas`. Every one is optional;
anything left out, and any screen that returns `false`, falls through to the
shared base renderer in `src/views/`, which is how every capability stays
reachable. Study Desk draws Home, Modules, the lecture, the open-book session,
its materials and the Atlas; other destinations keep their feature renderer.

## Stylesheet

`src/styles/40-design-study-desk.css` is listed in `STYLESHEET_MODULES` in
`build-styles.mjs` and consists of exactly one top-level rule,
`body.los-ui-study-desk { … }`, using native nesting; a test enforces this so its
rules cannot leak into another context. Colours come from `--los-*` tokens only.
`00-tokens.css` holds the default scheme and its dark counterpart under
`.theme-dark`; `25-palettes.css` restates the default scheme in Obsidian's own
variable names for the host frame (title bar, tabs, ribbon, status bar) while
Study Desk is on — only the frame, a note keeps the host theme. Dark colours
follow Obsidian's light/dark mode; there is no LearningOS dark theme to select.

## Rules a design keeps

- **Reuse the feature logic.** Writes and pure domain models belong in
  `src/features/`, never duplicated across designs or imported across
  `src/designs/*`.
- **Everything stays reachable.** A capability the design does not redraw stays
  reachable through the shared feature renderer or a disclosure.
- **Boundary rules still bind:** `CLAUDE.md` and the anti-patterns in
  `DESIGN.md`. Regions and spines are presentation; they never become a graph
  edge, an evidence claim or a record.
- **View-owned attention stays view-owned.** Which tab is open is not a route.
