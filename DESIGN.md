# LearningOS UI design system v2

The interface carries usability while the core carries meaning.

## Principles

1. **Module-first, not focus-exclusive.** A resume card is useful, but every
   current module and unit remains reachable. Independent stage state is never
   flattened into one global path.
2. **Colour is chosen once and expressed through semantic tokens.** Wine is
   the scheme: warm paper, a berry brand, and richer green, blue and amber for
   meaning. It is the only LearningOS scheme (Aram, 2026-11-29); dark colours
   follow Obsidian's own light/dark mode, which is host behaviour and not a
   LearningOS theme, and native fields follow that mode. Every component
   resolves colour through `--los-*` tokens, declared only in `00-tokens.css`
   (the scheme and its dark counterpart) and `25-palettes.css` (the scheme
   restated for Obsidian's own frame while Study Desk is on);
   `plugin/styles.css` is composed by `build-styles.mjs`. No component names a
   raw colour.

   Green means applied or supported, blue means information or nearby, and
   amber means attention or uncertainty. The brand stays distinct from all
   three semantic hues. Colour always repeats a visible word or state, never
   grants evidence. The scheme and its dark counterpart pass numeric WCAG AA
   pairs: 4.5:1 for ordinary text, including status, selected, raised and
   semantic surfaces, and 3:1 for interactive boundaries. Quiet decorative
   borders need not compete with editable controls.

3. **No orphan links or dumps.** Typed chips, cards and exact source actions
   show why a record matters in the current module/unit/stage.
4. **One stage workspace at a time.** Stage rail, exact work, and scratch are
   adjacent in wide panes and stack cleanly as the pane narrows.
5. **Keyboard and motion restraint.** Native buttons/inputs, visible focus
   rings, semantic labels, and `prefers-reduced-motion` support are mandatory.
6. **Honest emptiness.** Missing maps, artifacts, proposals and offline CLI
   states explain the next safe action without inventing completion.

7. **Progressive disclosure.** Show what is needed now, then nearby context,
   then technical detail only on request. Record IDs, operator metadata,
   coordination prose, past dates and diagnostics are available but never
   default. A screen that presents every valid fact at one weight has made no
   decision on the learner's behalf.
8. **One filled action per visible context.** Primary is a filled accent
   button, secondary is a neutral outline, tertiary is a text or menu item.
   Secondary operations live in a `•••` overflow rather than competing with the
   two the learner came for.

## Interface design

Study Desk is the only interface design (Aram, 2026-11-29). Nothing chooses
between designs: there is no Settings control, no sidebar toggle and no
command, and a saved retired or unknown `uiDesign` value (`'focus'`,
`'classic'`) normalizes to `'study-desk'`. A design changes how things are
drawn and nothing else: the same manifest, routes, gateway writes and drafts.
Shared base renderers in `src/views/` and `src/features/` remain the fallback
for destinations Study Desk does not override. **Study Desk** (Figma
`OYWzCiANiWjVWwwu5GTYrz`) is warm paper with Literata for reading, an open-book
session and a map-first Atlas; its colour scheme is the default (principle 2).
How the design is applied, and which file draws which page:
[docs/interface-designs.md](docs/interface-designs.md).

### How Study Desk looks (refined 2026-12-26)

Where a pattern further down describes another look, this list wins.

1. **Three depths, no more.** The desk, a sheet on it, a card raised from either.
   A thing is raised because it is to be taken up: the place you are in, the
   material to start with. No boxes inside boxes.
2. **Colour has two jobs.** Rose marks where you are and where to start. Wine
   fills the one main action of a page. Everything else is ink. Book cloth says
   which field a module, shelf or textbook belongs to.
3. **Two voices.** The serif is for titles and for what is read; the system
   face is for controls, lists and facts. Sentence case everywhere, no spaced
   capitals.
4. **Facts are words.** "6 stages and 29 materials", not dots, percentages or
   rows of pills. A count stands only where it helps to choose.
5. **Things look like what they are.** A book, a slide, a sheet and a page are
   small drawings by kind, never an icon on a coloured tile.
6. **A list is rows.** The whole row opens. The name comes first, one line under
   it says what it is; details unfold in place.
7. **One bar on every page:** back and forward, where you are, the views of this
   page in the middle, its actions on the right.
8. **The side column leads.** Contents, related things, the way on. It never
   repeats the main column.
9. **What is missing is said** in one sentence with the way to mend it, never
   drawn as an empty box.
10. **A narrow window loses nothing.** Up to 720 px the side column goes below,
    the search has its own line, and the first crumb gives way to the nearest.

### Lecture review and practice (v7, 2026-12-31)

The editable [lecture review](https://www.figma.com/design/OYWzCiANiWjVWwwu5GTYrz/Study-Desk?node-id=166-2384)
and [focused practice](https://www.figma.com/design/OYWzCiANiWjVWwwu5GTYrz/Study-Desk?node-id=166-2576)
frames use the Apple macOS 26 library. The plugin uses Study Desk tokens and
Obsidian controls so the same interactions fit narrow panes and host themes.

- **Atlas** leads with search, recent concepts and a current lecture when known.
  *Browse all topics* expands in place. Map highlights matches in context.
  List keeps the query and rebuilds the lecture index from visible groups.
  Count one concept once for the course and once in each lecture that uses it.
  Label later appearances *Used again*. Group peers by course and lecture.
  Show intervening concepts for both directions of a two-step connection.
- **Abilities** keeps the search term and uses aliases of explicitly linked
  concepts. Lead with the teaching stage and prerequisites. *Show on ability
  map* names a destination regardless of the previous screen.
- **Practice** starts with a single prompt. The selected question belongs to
  one bank and one item ID. Moving between questions or following a prerequisite
  earns no credit. *All questions* opens the index. *Verify stored answers*
  opens the separate review flow. The original note remains the answer source.
- **Stage materials** separates relevance from availability. Keep an unavailable
  match visible and lead with an available alternative from the same purpose
  when one exists. Compare preserves the query between lecture scopes. Closing
  it restores focus to the visible stage menu or the current heading.

## Navigation

Seven permanent destinations: **Home, Modules, Learn, Library, Atlas, Garden,
Review.** Projects routes to Modules. (Amended 2026-10-01: Atlas opens on Concepts;
Review carries a live count, which is the length of the same
queue Review lists and never a second tally.) Modules begins with open academic
modules across semesters and opens full-page details. Bachelor's, Skills, Job, and Thesis & projects remain
sub-areas inside Learn. Capture, the Future Master's Planning
boundary, Diagnostics, and *Rebuild projection* live under **More** —
maintenance is never mixed with study destinations.

## Primary patterns

- **Home**: one Continue card carrying the resumable stage and the only filled
  primary action on the screen, followed by a short **Today** list and a short
  **Continue elsewhere** list. Home is not the module catalogue, project
  dashboard, or queue overview. Capture and structural Search remain secondary
  actions; boundaries, full coordination detail and maintenance controls are
  *not* on Home.
- **Program**: current/past semester facts and module cards. Academic status is
  never applied to skills/projects.
- **Modules**: open academic module list → full-page module detail. The list is
  independent of the current semester: enrolled courses from earlier semesters
  stay visible until their own status becomes completed, dropped or archived.
  Semester is context in the detail, never a gate on the list. Thematic-group
  routes remain available, with membership projected by Core rather than
  inferred from titles or paths. Back restores the list, selected row and scroll position. The
  detail keeps four tabs — Overview / Units / Resources / Logistics — with
  **Units** the default for any module that has them. The header carries one
  line of facts (`semester · credits · exam`); institution, code, status and
  examination prose live in Logistics.
- **Unit**: a two-column workspace — stage rail | current stage. **Add note**
  follows the stage list and opens a temporary unit/session-note modal rather
  than permanently splitting the workspace. The stage action bar keeps one
  primary action and a `•••` overflow holding pause, skip, prerequisite gap,
  shelving, scoped AI and session end; the completion rule ("finish only
  when…") is stated beside that action, derived from the criteria the producer
  authored. Resource feedback collapses into a per-resource rate
  menu. `Done when` criteria are interactive checkboxes whose ticks are
  UI-owned working state — the core still learns only "complete", from
  `stage-progress`.

  **The stage shows one current action** (revised 2026-09-04, Figma 05).
  Order is stage target → `Done when` → **Current work** → the collapsed
  catalogue → the action bar. *Current work* promotes the single `required-now`
  resource; an unranked pre-v2 row counts as primary, never as deprioritised.
  Everything else collapses to one line that states the true total and the
  triage split — *"All 5 materials · 1 required · 1 if stuck · 3 preserved for
  depth/reference"* — because collapsing a list may never make a source
  unreachable or uncountable.

  **Current work is one material card** (amended 2026-09-23, Figma B1 · 11:291).
  The card states the material's purpose, its title, its kind and exact
  locator, and where it is — in words: *Local file*, *In the vault*, *Remote*,
  *Local copy missing* or *Not available* — before anything is opened.
  *Why this one* (the authored rationale, with coverage on route cards) opens
  only on request. A local copy's bounded excerpt is read from Core
  (`material.span --extract`, snapshot-bound) only when the learner asks for
  it; remote material is never fetched, and a missing copy says so. A
  locator-only placement still reaches its openable source (*Open source*).
  The heading counts *N required*, and the completion rule ends with
  *Completing it records progress, not a learner attempt*: stage completion is
  study progress and never ability evidence.

  **The session stays inside its module.** A concept bridge whose related unit
  belongs to another module is not listed in the lecture; it is counted
  (*"2 connections in other modules"*) with *Open in Atlas*, where both ends and
  the path between them are on screen.

- **Compare materials**: the drawer behind *Compare all* (rewritten 2026-09-23,
  Figma B1a · 70:985; supersedes the purpose/type filter drawer). A short rail
  on the left, one group's cards on the right. *What you need* partitions the
  stage's own placements by the producer's triage — **Required now**, **If
  stuck**, **For reference** (an unranked pre-v2 row counts as required, never
  as deprioritised) — and the rail states the reconciliation outright
  (*"2 + 0 + 3 = 5 on this stage"*), so showing one group never hides or
  uncounts a material. It opens on the most urgent group actually present; an
  empty group says where the materials are. *Beyond this stage* keeps **This
  lecture's full menu** (counted material-type disclosures, closed initially,
  with compact expandable rows and search that reveals matching types) and **All of** the course (other lectures' routes, with
  *Go to lecture* and never a cross-unit choice) one click away. Every card is
  the Current-work card shape: purpose, exact locator, availability in words,
  *Why this one* on demand, the bounded excerpt on request. Selection stays
  `unit.source-selection.set` with its snapshot guard, and it changes the
  current route only — it never deletes or hides a source record. Cross-course
  relationships are not offered here: they live in the Atlas.
  The menu stays on the page instead when there is no stage to open a drawer
  from (no study map, or a map with no stages), because there it is the whole
  account of what the lecture offers.
- **Job learning**: `program-job` is an ordinary non-semester learning area.
  Its modules use the same manifest, search, module detail, unit workspace,
  study-map, note, AI-action, gateway, and receipt paths as every other module.
  The `Job` badge is presentation only; there is no Job-specific dashboard,
  access grant, schema, plan profile, or write path.
- **Study maps**: the Unit surface applies a reviewed map through
  `unit.map.import` — the dialog names the standard the importer will enforce
  and carries a path, never file content, so the SOP's coverage audit stays a
  human gate that happens first. A map that predates the creation template says
  so under *Unit artifacts and evidence*, next to the action that replaces it.
- **Review**: every decision queue in one destination — ready to shelve, inbox,
  units needing a map, the Garden. Amended 2026-09-23 (Figma B2 · 11:334): a
  short selection list and **one open item at a time**, showing its claim or
  decision, its evidence, its effect, and the actions it supports. The queue
  is Core's `review_items` exactly as projected, Core's own ability conflicts
  (an ability whose reasons say later work is conflicting), and the learner's
  unconfirmed ability drafts, labelled *draft, not recorded* — nothing is
  synthesized from counts, status, layout or age, and the Figma entries are
  illustrative only. The open item is the leaf state, so a restored Review
  reopens it. **Confirm & record** is the only control that writes an ability
  record, and it sends exactly the record on screen: `learner.ability-observation.append`
  for a worked attempt, `ability.candidate.append` for a tentative connection,
  both admitted over the `ui` channel only, with
  `confirmation_ref = conversation://learningos-app/<idempotency key>` (the
  Review gesture's own request). It is disabled until Core's shape checks are
  met (reviewed ability, active workspace, result, activity, assistance, work
  pointer, claim); Core checks everything again and its refusal keeps the
  draft.
- **Atlas** (concept-first workspace, Figma page 159:2, amended 2026-10-01):
  one navigation destination, with **Concepts / Notes & shelves / Abilities**
  in that order. Fresh entry opens concept search and recent concepts. Browse
  all uses stable title order and explicit linked-note counts from the same
  projection links as concept context. A selected concept has a bounded
  authored prerequisite/dependent graph, linked notes nearby, and disclosures
  for semantic context, paths, provenance, questions, relation editing, the
  full text outline and every omitted record. Semantic relations never become
  preparation order. All existing lenses and deep links remain valid.
  **Open board** opens the selected semester, module, lecture or exam in
  native Canvas. The list and inspector contain keyboard-accessible relation,
  path, evidence, history and authoring actions. **Refresh board** previews a
  merge after all managed boards are closed. Optional Advanced Canvas portals
  use the same working boards. **Practice** loads item IDs and proof status
  on demand. The original note is the answer review surface, and confirming
  the verification preview sends one guarded write.

  Compact Back/Forward controls revisit concept selections within each pane,
  restoring the route and per-record search/disclosures. Initial deep links
  have no invented previous entry; same-concept filters, lenses and disclosures
  add no steps. The trail is view-owned, and application/native history retains
  its existing semantics.

  Notes & shelves separates durable notes from source shelves. Domain membership
  follows the published path buckets, including unknown/unfiled domains. Compact
  role/authorship filters expose every projected value. Stable rows open an
  explicit note inspector; sources, lifecycle and provenance are disclosed.
  Source shelves retain authored entry order, duplicates, recorded groups and
  rationale. Every note, shelf, entry and source folder remains reachable; the
  generated text overview is available through Atlas tools.

  Abilities uses the bounded, snapshot-bound `ability.context` horizon (50
  initial records), with honest loaded/total counts and explicit focused
  expansion. All loaded groups occupy named regions on one plane; every
  ability ID appears once. Compact nodes and curved preparation arrows reuse
  the current tokens and Obsidian typography. One-hop attention uses the
  transitively reduced preparation edges; complete AND/OR route membership
  remains in Routes. Selection opens a compact action dock, with Details
  explicit. Reviewed bridges are a separate disclosed layer and never become
  preparation reachability. Folding removes a branch's display claim; other
  expanded paths and retained/selected anchors keep shared targets visible.
  Reopening preserves identity and position.

  A single camera transforms nodes, arrows and bridge bands. Background drag
  pans; focused wheel/two-finger scrolling pans. Pinch or Ctrl/Meta/Alt plus
  wheel zoom anchors at the pointer; unfocused scrolling stays with the page.
  Outside-transform controls
  offer zoom, Fit all, Fit selection/group and List. Search locates loaded
  records without silently expanding Core's horizon. Keyboard operation and
  full titles remain available. Camera/fold/layer attention is view-owned,
  stays outside route history, survives ordinary redraws, and cleans up on
  replacement/close. Attention grants no mastery, evidence, transfer or credit;
  ability writes continue through Review only.

  Below 65% zoom the plane keeps graph shapes and accessible record names while
  hiding tiny prose; a readable group/count navigator outside the transform
  offers a fit action for every loaded group. Group fitting includes its heading
  and bridge-band area. Focused ability responses are admitted only when their
  snapshot and focus match the current horizon and requested identity; mismatches
  remain explicit failures with retry/read-again actions.
- **Diagnostics**: contract versions, projection freshness (`✓ current`,
  `● stale`, `? core unavailable`), resolved Python interpreter and its
  attempted paths. Under More, never on Home.
- **Global Search**: a manifest-only overlay available from every application
  route. It searches projected concepts and aliases, modules, units, stage
  titles, note metadata and concept links, sources, topic packs and linked
  workspaces. Stage results name the course and lecture and open the exact
  stage. The current route stays in place until selection. Full-text and OCR
  search remain in Omnisearch.
- **Library**: **Learning Sources** and **Topic Packs** are distinct top-level
  collections. Each follows thematic groups → full-page list → full-page detail,
  with no automatic first selection and no permanent detail column. Topic Packs
  expose one explicit purpose and preserve canonical manual entry order; they
  are not a source type. Back restores collection, group, query, filters,
  selected row and scroll. Omnisearch remains an optional full-text/OCR fallback.
- **Shelving**: native selected-item review; apply is explicit and delegated to
  the core. AI may explain or propose but cannot broadly write. Amended
  2026-11-12 (Plan B): each row shows its box, title, kind and destination,
  rationale, and **Text that will be written** — the item's `content`, collapsed
  after twelve lines behind *Show all* — with any diff after it as a supplement.
  The items shown, the guard and the snapshot an approval carries come from one
  store read, and an approval queued behind a newer projection is not sent. A
  tick belongs to the item ID and a fingerprint of everything Core acts on
  (kind, title, destination, rationale, diff, content, metadata). Core's
  defaults apply until the learner's first touch; after it an unchanged item
  keeps its choice, and a changed or new item is unticked and marked *Changed
  since you looked* (amber) or *New* (blue), the word carrying the meaning. One
  status line states what a refresh did: *Kept your choice on N items. M changed
  since you looked and are now unticked: ‹titles›. K new items are unticked.*
  Choices are per unit in plugin memory: they survive a refresh, a refusal and a
  closed tab, and clear on restart and for applied IDs. A Prepare without items
  shows the packet path under *Waiting for proposal items* with *Ask AI to
  propose items*, a unit-scoped request that ends at proposal creation. An item
  with no text to write, or with a field outside Core's closed schema, offers no
  tick, and its row says why. *Approve selected changes* is disabled while its
  write is pending and enabled again by a refusal.
- **Inbox**: zero-friction text/file capture through `los.py capture`; the
  interface never asks the learner to choose a canonical destination.
- **Garden and atlas**: the managed Garden Base and projected Domain Atlas are
  first-class navigation targets, not hidden vault furniture. Reopening a
  target reveals its existing tab instead of multiplying identical tabs.
- **Boundaries**: Future Master's Planning is the sole curriculum boundary.
  No quarantined content is loaded to render it.

## Components and tokens

Spacing uses `--los-1` through `--los-6` on a 4 px scale. Body copy is 14 px,
page headings are capped at 28 px and section headings are 17 px — the three
heading sizes are the tokens `--los-h1/h2/h3-size`, which a design sets on its
root; a design never forces type with `!important`. Normal controls are at
least 36 px high, fields 38 px, grouped segments 32 px and sidebar rows 40 px.
Surfaces use 12–24 px padding; sections use 24–32 px gaps. Radii are 8, 12 and
18 px. Fields use contrast-checked strong boundaries; reading surfaces use
quieter token borders. Pane padding contracts naturally.

Every button-like primitive explicitly resets theme appearance, size,
alignment, line height, wrapping, hover, focus, and disabled behavior. Shared
variants are primary (`--cta`), secondary (default), quiet, row, and tertiary.
Row actions keep the whole label readable with normal word wrapping; they never
allow character-by-character wrapping. Shared primitives also include badges,
typed chips, fact lists, workspace/unit cards, empty states, sections, page
headers, filter tabs, `disclosure()` and `overflowMenu()`.

Layout and section choices share one rounded group with a raised selected
segment, visible focus and native `aria-pressed` buttons. Arrow keys move
focus; Enter activates; Tab leaves the group. Wrapping keeps every label
reachable in narrow panes. Library keeps its existing List/Columns behaviour.

The active macOS 26 references in Figma are genuine linked Apple Sidebar Item
`113:209` (Large, Selected) and Segmented Controls `113:1488` / `119:146`.
Their comfortable row height, grouped selection and readable labels inform
LearningOS's own reusable adaptation. The reference board is `119:121`;
the token-bound switcher variants are `119:108` / `119:113`. Native references
retain SF Pro; LearningOS mock-ups use Inter, and Obsidian uses its inherited
UI font and existing icons. Apple assets are not embedded in the plugin.

**Amended 2026-08-03: the always-visible ownership footer is retired.** It
stated architecture policy under every screen, which made the product read as
internal tooling rather than a study cockpit. The statement is now made once,
in Settings → About and on the Diagnostics view; `OWNERSHIP_STATEMENT` is the
single copy. This supersedes the earlier "always-visible ownership footer"
primitive.

**Borders carry meaning.** Strong borders mark selection, focus, an editable
area, or a boundary that needs review. Browsing rows use quiet rounded surfaces,
subtle token borders, and whitespace so each target is easy to distinguish.
Raised surfaces emphasize the Continue card, stage workspace, selected Library
detail, and modals. Navigation labels and icons align to a stable left edge.

Copy is sentence case and action-led: *Resume stage*, *Add note*, *Complete
stage*, *Attach selected file*, *Approve selected changes*, *End learning
session*. The learner is never asked for IDs or filing destinations while
working.

Stage notes and Inbox text retain explicit UI-owned drafts while the learner
navigates. Draft status is visible beside the editor; a successful core write
clears the corresponding draft. The draft is convenience state only and never
becomes a second canonical record.

Material copies outside the repository vault open in the operating system's
default application. Vault-native Markdown, PDF, Canvas, and Base files open in
Obsidian; authored registry files unsupported by Obsidian open externally with
clear success or failure feedback.

## Responsive and accessibility contract

Home keeps one reading column; row actions stack at narrow pane widths.
Library retains full wrapped place labels, placing the inspector below the
list before places move above it. Unit uses rail/current stage, contracts the
rail at 980 px of content width and stacks it at 700 px; the stage list remains
scrollable and complete. Atlas moves the inspector below the graph at 980 px,
and stacks list cells at 600 px. Review stacks at 850 px, and its whole
collapse — split, detail padding, badge and eyebrow — is one
`@container los-view (max-width: 850px)` block in `28-review-split.css`.
These depend on the pane's content width, including splits in a wide window. Modals use their
available viewport, keep navigation and close controls reachable, and retain
material totals and reconciliation at narrow widths.

Presentation redraws retain the focused search field's text, caret, selection
and scroll, and restore the corresponding button inside its own labelled
group. Restoration is scoped to the same leaf and never steals another
control's focus. Fixture regressions cover mid-string typing, replacing a
selection, repeated input, multiple leaves and group activation. Library's
existing in-place filtering and disclosure-state handling remain authoritative.
A material row's disclosure is UI-local state: it toggles in place without a
redraw, so the focused chevron or primary button itself survives expand and
collapse, and every copy of the material in the same disclosure scope moves
together while other panes and stages keep their own state.
Native controls carry accessible labels and token focus rings. Loading and
empty/error states use the same headers, readable copy and safe action controls.
Reduced motion removes hover transitions.

## Anti-patterns

Atlas uses the Library browsing pattern: persistent domains, breadcrumbs,
compact rows and an adjacent preview. A title previews a concept; Map opens
its authored connections, with Back to concepts retaining the browse path.
The domain picker and Recently visited remain available when the place rail collapses at 900 px;
list and preview stack below 600 px. Notes and ordered shelves scroll within
their panels so choosing a record does not send the workspace header away.

Concept browse paths come only from explicit note links and projected note
folders. Nested folders offer subdomains; flat domains open their concepts
directly. Not yet grouped retains every concept with no linked note folder.
These overlapping browse aliases never classify the concept canonically,
create graph edges, filter authored prerequisites, or imply learner evidence.
Ability selection actions precede the canvas; Details and Routes retain the
camera, while Fit selection explicitly frames the selected neighbourhood. Full titles wrap
inside the camera nodes, and viewport resizing preserves its centre.

- one learning path dominating or hiding the curriculum;
- a metric wall, generic source sea, or raw wikilink list;
- direct canonical parsing/writing in UI code;
- AI identity inferred from the active file;
- scalar mastery or universal source ratings;
- ability evidence inferred from stage completion, shared concept tags or
  tentative connections;
- inaccessible click-only containers for primary actions;
- hardcoded colour, layout that requires a wide window, or a plugin-only fact.
