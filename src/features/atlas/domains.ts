import { renderPracticeReview } from './practice';
import { renderClaimReview } from '../claims/claim-panel';
import { button, empty, factList, filterTabs, pageHeader } from '../../components';
import { withRenderFocus } from '../../accessibility/render-focus';
import { enableButtonGroupKeyboardNavigation } from '../../accessibility/button-group';
import type { AppNavigator } from '../../app/navigator';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asStrings, asText, isRecord } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import { CROSS_DOMAIN, domainLabel, domainRank, noteDomain, readDomainCatalog } from './domain-model';
import type { AtlasHost, DomainAtlasState } from './ports';

const ROLE_LABELS: Readonly<Record<string, string>> = {
  crosswalk: 'Crosswalk', reference: 'Reference', synthesis: 'Synthesis', derivation: 'Derivation',
  'exercise-bank': 'Exercise bank', 'mock-exam': 'Mock exam', implementation: 'Implementation', question: 'Question',
};
const AUTHOR_LABELS: Readonly<Record<string, string>> = {
  user: 'User authored', mixed: 'Mixed authorship', 'operator-drafted': 'Operator draft',
  external: 'External authorship',
  unrecorded: 'Authorship unrecorded',
};
const INITIAL_ROWS = 20;
interface DomainRow {
  readonly id: string;
  readonly title: string;
  readonly notes: ProjectionRecord[];
  readonly shelves: ProjectionRecord[];
}
interface DomainIndex {
  readonly domains: DomainRow[];
  readonly notes: readonly ProjectionRecord[];
  readonly sources: ReadonlyMap<string, ProjectionRecord>;
}
const count = (amount: number, singular: string, plural = singular.endsWith('shelf') ? `${singular.slice(0, -5)}shelves` : `${singular}s`) => `${amount} ${amount === 1 ? singular : plural}`;
const roleOf = (record: ProjectionRecord) => asText(record.role) ?? 'unrecorded';
const authorOf = (record: ProjectionRecord) => asText(record.authorship) ?? 'unrecorded';
const roleLabel = (role: string) => ROLE_LABELS[role] ?? role;
const authorLabel = (author: string) => AUTHOR_LABELS[author] ?? author;
const title = (record: ProjectionRecord) => asText(record.title) ?? asText(record.id) ?? 'Untitled record';
const prose = (value: unknown) => {
  const text = asText(value)?.trim() ?? '';
  return text.startsWith('<!--') ? '' : text;
};
const byTitle = (a: ProjectionRecord, b: ProjectionRecord) => compareStrings(title(a), title(b))
  || compareStrings(asText(a.id) ?? '', asText(b.id) ?? '');

function domainIndex(host: AtlasHost): DomainIndex {
  const notes = host.plugin.store.of('note');
  const shelves = [...host.plugin.store.catalogues(), ...host.plugin.store.topicPacks()];
  // Labels and order are Core's published catalog; the UI never re-derives a
  // bucket when the projection published one.
  const catalog = readDomainCatalog(host.plugin.store);
  const rank = domainRank(catalog);
  const ids = new Set(catalog.map((row) => row.id));
  for (const note of notes) ids.add(noteDomain(note));
  for (const shelf of shelves) ids.add(asText(shelf.domain) ?? CROSS_DOMAIN);
  const ordered = [...ids].sort((a, b) => rank(a) - rank(b) || compareStrings(a, b));
  return {
    notes,
    domains: ordered.map((id) => ({ id, title: domainLabel(catalog, id),
      notes: notes.filter((note) => noteDomain(note) === id).sort(byTitle),
      shelves: shelves.filter((shelf) => (asText(shelf.domain) ?? CROSS_DOMAIN) === id).sort(byTitle),
    })),
    sources: new Map(host.plugin.store.sources().flatMap((source) => {
      const id = asText(source.id);
      return id ? [[id, source] as const] : [];
    })),
  };
}
function entries(shelf: ProjectionRecord): ReadonlyArray<Record<string, unknown>> {
  return Array.isArray(shelf.entries) ? shelf.entries.filter(isRecord) : [];
}
function shelfCounts(shelf: ProjectionRecord): string {
  const rows = entries(shelf);
  return `${count(rows.length, 'ordered entry', 'ordered entries')} · ${count(new Set(rows.map((row) => asText(row.source)).filter(Boolean)).size, 'source')}`;
}
function matches(query: string, fields: unknown[]): boolean {
  const words = foldCase(query).split(/\s+/).filter(Boolean);
  const haystack = foldCase(fields.map((field) => typeof field === 'string' ? field : '').join(' '));
  return words.every((word) => haystack.includes(word));
}
function noteMatches(note: ProjectionRecord, state: DomainAtlasState, wholeDomainMatches: boolean): boolean {
  return (!state.role || roleOf(note) === state.role) && (!state.authorship || authorOf(note) === state.authorship)
    && (wholeDomainMatches || matches(state.query, [title(note), note.domain, note.role, roleLabel(roleOf(note)),
      authorLabel(authorOf(note)), note.state, prose(note.summary)]));
}
function shelfMatches(shelf: ProjectionRecord, query: string, index: DomainIndex): boolean {
  return matches(query, [title(shelf), shelf.domain, shelf.purpose, prose(shelf.summary),
    ...entries(shelf).flatMap((entry) => {
      const source = index.sources.get(asText(entry.source) ?? '');
      return [entry.group, entry.why, source ? title(source) : entry.source, ...asStrings(source?.authors)];
    })]);
}

/** Atlas variants share one native, keyboard-accessible grouped control. */
export function renderAtlasVariants(
  parent: HTMLElement,
  nav: Pick<AppNavigator, 'openAbilities' | 'openAtlas'>,
  active: 'abilities' | 'concepts' | 'domains',
  go?: AtlasHost['go'],
): void {
  const variants = filterTabs(parent, 'Atlas views', [
    ['concepts', 'Concepts'], ['domains', 'Notes & shelves'], ['abilities', 'Abilities'],
  ] as const, active, (value) => {
    if (value === active) return;
    if (value === 'abilities') void nav.openAbilities();
    else if (go) go({ concept: null, module: null,
      lens: value === 'domains' ? 'domains' : 'prerequisites', depth: 1 });
    else void nav.openAtlas({ lens: value === 'domains' ? 'domains' : 'prerequisites' });
  });
  variants.addClass('los-atlas-variant-switch');
}

/** A native disclosure retains attention across a projection redraw. */
function disclosure(parent: HTMLElement, state: DomainAtlasState, key: string, label: string, cls: string): HTMLElement {
  const details = parent.createEl('details', { cls }) as HTMLDetailsElement;
  details.open = state.disclosures.get(key) === true;
  details.createEl('summary', { cls: 'los-domain-disclosure-summary', text: label })
    .addEventListener('click', () => state.disclosures.set(key, !details.open));
  details.addEventListener('toggle', () => state.disclosures.set(key, details.open));
  return details.createDiv({ cls: 'los-domain-disclosure-body' });
}
function showMore(parent: HTMLElement, state: DomainAtlasState, key: string, total: number, redraw: () => void, noun: string): number {
  const limit = state.limits.get(key) ?? INITIAL_ROWS;
  if (total > limit) button(parent, `Show all ${total} ${noun}`, () => {
    state.limits.set(key, total); redraw();
  }, 'tertiary').addClass('los-domain-show-more');
  return limit;
}
function renderNoteInspector(
  parent: HTMLElement,
  host: AtlasHost,
  index: DomainIndex,
  note: ProjectionRecord,
  outsideFilter: boolean,
  redraw: (focusNote?: string) => void,
): { outsideNotice: HTMLElement } {
  const noteId = asText(note.id) ?? '';
  const panel = parent.createEl('aside', { cls: 'los-domain-inspector', attr: { 'aria-label': 'Selected note' } });
  panel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    host.domains.selectedNote = null;
    redraw(noteId);
  });
  panel.createDiv({ cls: 'los-domain-inspector-kicker', text: 'Details & practice' });
  panel.createEl('h3', { text: title(note) });
  panel.createDiv({ cls: 'los-domain-note-meta', text: [roleLabel(roleOf(note)), authorLabel(authorOf(note)), asText(note.state)].filter(Boolean).join(' · ') });
  const outsideNotice = panel.createDiv({
    cls: 'los-domain-empty los-domain-outside-filter',
    text: 'This selected note is outside the current filters.',
  });
  outsideNotice.hidden = !outsideFilter;
  const actions = panel.createDiv({ cls: 'los-actions' });
  button(actions, 'Open note', () => host.plugin.nav.openRecord(note), 'quiet').addClass('los-domain-open-note');
  button(actions, 'Clear selection', () => {
    host.domains.selectedNote = null;
    redraw(noteId);
  }, 'tertiary');
  renderPracticeReview(panel, host.plugin, note);
  renderClaimReview(panel, {
    store: host.plugin.store,
    openNote: (cited) => { void host.plugin.nav.openRecord(cited); },
    inspectClaimPassage: (claim, anchor) => host.inspectClaimPassage(claim, anchor),
    recordClaimReview: (claim, verdict, options) => host.recordClaimReview(claim, verdict, options),
  }, note);
  const ids = asStrings(note.concepts);
  const concepts = panel.createDiv({ cls: 'los-domain-note-concepts' });
  concepts.createEl('h4', { text: `Linked concepts · ${ids.length}` });
  if (!ids.length) concepts.createDiv({ cls: 'los-domain-empty', text: 'No explicit concept links are recorded.' });
  for (const id of ids) {
    const concept = host.plugin.store.get(id);
    if (concept?.type === 'concept') button(concepts, title(concept), () => host.go({ concept: id, module: null, lens: 'prerequisites', depth: 1 }), 'tertiary')
      .addClass('los-domain-open-concept');
    else concepts.createDiv({ cls: 'los-domain-source-unavailable', text: `${id} · unavailable in this projection` });
  }
  const body = disclosure(panel, host.domains, `note:${note.id}:provenance`, 'Sources and provenance', 'los-domain-note-provenance');
  const summary = prose(note.summary);
  if (summary) body.createEl('p', { text: summary });
  factList(body, [['Authorship', authorLabel(authorOf(note))], ['Lifecycle', asText(note.state)],
    ['Semantic review', asText(note.semantic_review)], ['Reviewed', asText(note.reviewed)]]);
  const sourceIds = asStrings(note.sources);
  body.createEl('h4', { text: `Recorded sources · ${sourceIds.length}` });
  if (!sourceIds.length) body.createDiv({ cls: 'los-domain-empty', text: 'No direct note sources recorded.' });
  for (const id of sourceIds) {
    const source = index.sources.get(id);
    if (source) button(body, title(source), () => host.plugin.nav.openSourceDetail(id), 'tertiary').addClass('los-domain-note-source');
    else body.createDiv({ cls: 'los-domain-source-unavailable', text: `${id} · unavailable in this projection` });
  }
  if (isRecord(note.material_analysis)) {
    const analysis = note.material_analysis;
    factList(body, [['Material', asText(analysis.material)], ['Observed range', isRecord(analysis.inspected_range)
      ? `${asText(analysis.inspected_range.start) ?? '?'}–${asText(analysis.inspected_range.end) ?? '?'}` : null],
    ['Analysis provenance', asText(analysis.resolution)], ['Analysis source', asText(analysis.source_id)]]);
    const origin = analysis.reading_origin;
    if (isRecord(origin)) {
      // The origin a promotion recorded: which stored reading-card version
      // the paraphrase was admitted from. The card lives in the reading store,
      // not the vault, so it is named here rather than linked.
      const digest = asText(origin.record_sha256);
      const version = origin.version;
      factList(body, [['Reading origin', [
        asText(origin.card),
        typeof version === 'number' ? `v${version}` : null,
        digest ? `record ${digest.slice(0, 12)}…` : null,
      ].filter((part): part is string => Boolean(part)).join(' · ')]]);
    }
    const sourceId = asText(analysis.source_id);
    if (sourceId) {
      const source = index.sources.get(sourceId);
      if (source) button(body, `Open analysis source: ${title(source)}`, () => host.plugin.nav.openSourceDetail(sourceId), 'tertiary')
        .addClass('los-domain-analysis-source');
      else body.createDiv({ cls: 'los-domain-source-unavailable', text: `${sourceId} · unavailable in this projection` });
    }
  }
  const evidence = Array.isArray(note.evidence) ? note.evidence : [];
  if (evidence.length) {
    body.createEl('h4', { text: `Recorded evidence · ${evidence.length}` });
    for (const item of evidence) body.createDiv({ cls: 'los-domain-recorded-evidence', text: isRecord(item) && asText(item.type) && asText(item.ref)
      ? `${asText(item.type)} · ${asText(item.ref)}` : asText(item) ?? JSON.stringify(item) });
  }
  return { outsideNotice };
}
function renderNoteRows(
  list: HTMLElement,
  host: AtlasHost,
  domain: DomainRow,
  notes: ProjectionRecord[],
  selected: ProjectionRecord | undefined,
  redraw: (focusNote?: string) => void,
): void {
  const state = host.domains;
  list.setAttrs({
    role: 'group',
    'aria-label': `Notes in ${domain.title}`,
    'data-los-scroll': `notes:${domain.id}:${state.role ?? ''}:${state.authorship ?? ''}:${state.query}`,
  });
  if (!notes.length) empty(list, domain.notes.length ? 'No notes match these filters' : 'No notes published in this domain',
    'Choose another domain, adjust the note filters, or browse Source shelves.');
  const key = `notes:${domain.id}:${state.role ?? ''}:${state.authorship ?? ''}:${state.query}`;
  const limit = state.limits.get(key) ?? INITIAL_ROWS;
  for (const note of notes.slice(0, limit)) {
    const id = asText(note.id) ?? '';
    const row = list.createDiv({ cls: 'los-domain-note-row', attr: { 'data-note-id': id } });
    row.toggleClass('is-selected', note === selected);
    const choice = button(row, title(note), () => { state.selectedNote = id; redraw(); }, 'quiet');
    choice.addClass('los-domain-select-note');
    choice.setAttrs({
      'aria-pressed': String(note === selected),
      'data-los-tab': id,
      'data-row-key': `note:${id}`,
      'aria-label': `Details and practice: ${title(note)}`,
    });
    choice.createSpan({ cls: 'los-domain-note-meta', text: `${roleLabel(roleOf(note))} · ${authorLabel(authorOf(note))}` });
    // One open action per note on screen (UI audit NTS-02): the selected
    // note's lives in its details panel, so its row does not repeat it.
    if (note !== selected) {
      const open = button(row, 'Open', () => host.plugin.nav.openRecord(note), 'tertiary');
      open.addClass('los-domain-row-open');
      open.setAttr('aria-label', `Open note: ${title(note)}`);
    }
  }
  const footer = list.createDiv({ cls: 'los-domain-list-footer', text: `${Math.min(limit, notes.length)} of ${count(notes.length, 'note')} shown` });
  showMore(footer, state, key, notes.length, redraw, 'notes');
}
function renderShelves(parent: HTMLElement, host: AtlasHost, index: DomainIndex, domain: DomainRow, shelves: ProjectionRecord[], redraw: () => void): void {
  const state = host.domains;
  const section = parent.createDiv({ cls: 'los-domain-shelves' });
  const first = shelves[0];
  if (!first) {
    empty(section, domain.shelves.length ? 'No source shelves match this search' : 'No source shelves published in this domain',
      'Source folders remain available through Atlas tools.');
    return;
  }
  if (!shelves.some((shelf) => shelf.id === state.selectedShelf)) state.selectedShelf = asText(first.id);
  if (shelves.length > 1) {
    const choices = section.createDiv({ cls: 'los-domain-shelf-choices', attr: { role: 'group', 'aria-label': `Source shelves in ${domain.title}` } });
    enableButtonGroupKeyboardNavigation(choices, 'vertical');
    for (const shelf of shelves) {
      const id = asText(shelf.id) ?? '';
      const choice = button(choices, title(shelf), () => { state.selectedShelf = id; redraw(); }, 'quiet');
      choice.addClass('los-domain-shelf-choice');
      choice.setAttrs({ 'aria-pressed': String(shelf.id === state.selectedShelf), 'data-los-tab': id });
      choice.toggleClass('is-active', shelf.id === state.selectedShelf);
      choice.createSpan({ cls: 'los-domain-note-meta', text: shelfCounts(shelf) });
    }
  }
  const shelf = shelves.find((row) => row.id === state.selectedShelf) ?? first;
  const shelfId = asText(shelf.id) ?? '';
  const body = section.createDiv({ cls: 'los-domain-shelf', attr: { 'data-shelf-id': shelfId, 'data-los-scroll': `shelf:${shelfId}` } });
  body.createEl('h3', { text: title(shelf) });
  body.createDiv({ cls: 'los-domain-counts', text: shelfCounts(shelf) });
  const actions = body.createDiv({ cls: 'los-actions' });
  button(actions, 'Open shelf', () => host.plugin.nav.openRecord(shelf), 'tertiary').addClass('los-domain-open-shelf');
  const about = disclosure(body, state, `shelf:${shelfId}:about`, 'About this source shelf', 'los-domain-shelf-about');
  for (const text of new Set([prose(shelf.purpose), prose(shelf.summary)].filter(Boolean))) about.createEl('p', { text });
  const rows = entries(shelf);
  const key = `shelf:${shelfId}:entries`;
  const limit = state.limits.get(key) ?? INITIAL_ROWS;
  // Entry identity is its authored position, never source id: duplicates are placements.
  for (const [position, entry] of rows.slice(0, limit).entries()) {
    const id = asText(entry.source) ?? '';
    const source = index.sources.get(id);
    const row = body.createDiv({ cls: 'los-domain-entry-row', attr: { 'data-entry-index': String(position), 'data-source-id': id } });
    row.createSpan({ cls: 'los-domain-entry-number', text: String(position + 1), attr: { 'aria-label': `Position ${position + 1}` } });
    row.createEl('h4', { text: source ? title(source) : `${id || 'Source'} · unavailable in this projection`,
      cls: source ? 'los-domain-entry-title' : 'los-domain-source-unavailable' });
    const controls = row.createDiv({ cls: 'los-domain-entry-actions' });
    const group = prose(entry.group);
    if (group) controls.createSpan({ cls: 'los-domain-entry-group', text: group });
    const why = disclosure(controls, state, `shelf:${shelfId}:entry:${position}:why`, 'Why this source', 'los-domain-entry-rationale');
    why.createEl('p', { cls: 'los-domain-entry-why', text: prose(entry.why) || 'No rationale recorded for this placement.' });
    if (source) button(controls, 'Open source', () => host.plugin.nav.openSourceDetail(id), 'tertiary').addClass('los-domain-open-source');
  }
  const footer = body.createDiv({ cls: 'los-domain-list-footer', text: `${Math.min(limit, rows.length)} of ${count(rows.length, 'ordered entry', 'ordered entries')} shown` });
  showMore(footer, state, key, rows.length, redraw, 'entries');
  button(footer, 'All source folders', () => host.plugin.nav.openLibraryFolder([]), 'tertiary');
}
function renderResults(results: HTMLElement, host: AtlasHost, index: DomainIndex): (focusNote?: string) => void {
  const state = host.domains;
  const statusEl = results.createDiv({ cls: 'los-domain-search-status', attr: { role: 'status' } });
  const layout = results.createDiv({ cls: 'los-domain-layout' });
  const rail = layout.createDiv({ cls: 'los-domain-rail', attr: { role: 'group', 'aria-label': 'Knowledge domains' } });
  enableButtonGroupKeyboardNavigation(rail, 'vertical');
  const detail = layout.createDiv({ cls: 'los-domain-detail' });
  const heading = detail.createDiv({ cls: 'los-domain-detail-heading' });
  const controlsBar = detail.createDiv({ cls: 'los-domain-detail-controls' });
  const bodyEl = detail.createDiv({ cls: 'los-domain-detail-body' });

  let workspace: HTMLElement | null = null;
  let notesList: HTMLElement | null = null;
  let inspectorHost: HTMLElement | null = null;
  let renderedDomainId: string | null = null;
  let renderedCollection: 'notes' | 'shelves' | null = null;
  let renderedNoteId: string | null = null;
  let inspectorRef: { outsideNotice: HTMLElement } | null = null;

  const domainMatches = (domain: DomainRow) => matches(state.query, [domain.id, domain.title]);
  const visibleNotes = (domain: DomainRow) => domain.notes.filter((note) => noteMatches(note, state, domainMatches(domain)));
  const visibleShelves = (domain: DomainRow) => domain.shelves.filter((shelf) => domainMatches(domain) || shelfMatches(shelf, state.query, index));

  const redraw = (focusNote?: string) => {
    const filtering = Boolean(state.query.trim() || (state.collection === 'notes' && (state.role || state.authorship)));
    const searching = Boolean(state.query.trim());
    const visible = index.domains.filter((domain) => !filtering || (searching
      ? domainMatches(domain) || visibleNotes(domain).length || visibleShelves(domain).length
      : state.collection === 'notes' ? visibleNotes(domain).length : visibleShelves(domain).length));
    const searchScope = searching ? ` · ${count(index.domains.reduce((n, domain) => n + visibleNotes(domain).length, 0), 'matching note')}`
      + ` · ${count(index.domains.reduce((n, domain) => n + visibleShelves(domain).length, 0), 'matching source shelf')}` : '';
    const named = visible.slice(0, 3).map((domain) => domain.title).join(', ')
      + (visible.length > 3 ? ` and ${visible.length - 3} more` : '');
    const selectedTitle = index.domains.find((row) => row.id === state.selected)?.title;
    statusEl.setText(filtering
      ? `${count(visible.length, 'domain')} match${visible.length ? ` (${named})` : ''}${searchScope}.${selectedTitle ? ` Showing ${selectedTitle}, the domain you chose.` : ''}`
      : `${count(index.notes.length, 'note')} · ${count(index.domains.reduce((n, domain) => n + domain.shelves.length, 0), 'source shelf')}`);

    rail.empty();
    rail.createDiv({ cls: 'los-domain-rail-label', text: 'Domains' });
    for (const domain of index.domains.filter((row) => visible.includes(row) || row.id === state.selected)) {
      const choice = button(rail, domain.title, () => {
        if (state.selected !== domain.id) { state.selectedNote = null; state.selectedShelf = null; }
        state.selected = domain.id; host.render();
      }, 'quiet');
      choice.addClass('los-domain-choice');
      choice.toggleClass('is-active', domain.id === state.selected);
      choice.setAttrs({ 'aria-pressed': String(domain.id === state.selected), 'data-los-tab': domain.id });
      choice.createSpan({ cls: 'los-domain-choice-counts', text: `${count(domain.notes.length, 'note')} · ${count(domain.shelves.length, 'source shelf')}` });
      if (filtering && !visible.includes(domain)) choice.createSpan({ cls: 'los-domain-choice-empty', text: 'No filter matches' });
    }

    const domain = index.domains.find((row) => row.id === state.selected);
    if (!domain) {
      heading.empty();
      controlsBar.empty();
      bodyEl.empty();
      workspace = null;
      notesList = null;
      inspectorHost = null;
      renderedDomainId = null;
      renderedCollection = null;
      renderedNoteId = null;
      inspectorRef = null;
      return;
    }

    heading.empty();
    heading.createEl('h2', { text: domain.title });
    const notes = visibleNotes(domain), shelves = visibleShelves(domain);
    const full = state.collection === 'notes' ? domain.notes.length : domain.shelves.length;
    const shown = state.collection === 'notes' ? notes.length : shelves.length;
    heading.createDiv({ cls: 'los-domain-counts', text: `${filtering ? `${shown} of ` : ''}${count(full, state.collection === 'notes' ? 'note' : 'source shelf')}` });

    controlsBar.empty();
    filterTabs(controlsBar, 'Domain content', [['notes', 'Notes'], ['shelves', 'Source shelves']] as const, state.collection, (value) => {
      state.collection = value; host.render();
    }, searching ? (value) => value === 'notes' ? notes.length : shelves.length : null).addClass('los-domain-content-switch');
    if (searching && !shown) {
      const other = state.collection === 'notes' ? shelves.length : notes.length;
      if (other) button(controlsBar, `Show ${count(other, state.collection === 'notes' ? 'matching source shelf' : 'matching note')}`, () => {
        state.collection = state.collection === 'notes' ? 'shelves' : 'notes'; host.render();
      }, 'quiet').addClass('los-domain-other-matches');
      // UI audit NTS-01: the matches are elsewhere, so say where and go there
      // in one step. The chosen domain stays selected until the learner moves.
      const elsewhere = index.domains
        .filter((row) => row.id !== domain.id)
        .map((row) => ({ row, hits: state.collection === 'notes' ? visibleNotes(row).length : visibleShelves(row).length }))
        .filter(({ hits }) => hits > 0);
      if (elsewhere.length) {
        const callout = controlsBar.createDiv({ cls: 'los-callout los-domain-elsewhere', attr: { role: 'note' } });
        callout.createEl('p', { text: `Nothing in ${domain.title} matches “${state.query.trim()}”. It matches in:` });
        const actions = callout.createDiv({ cls: 'los-actions' });
        for (const { row, hits } of elsewhere.slice(0, 4)) {
          button(actions, `Show ${hits} in ${row.title}`, () => {
            state.selected = row.id; state.selectedNote = null; state.selectedShelf = null; host.render();
          }, 'quiet').setAttr('data-los-tab', `elsewhere:${row.id}`);
        }
      }
    }

    if (state.collection === 'notes') {
      const selected = domain.notes.find((note) => note.id === state.selectedNote);
      const nextNoteId = selected ? (asText(selected.id) ?? '') : null;
      if (renderedCollection !== 'notes' || !workspace || !notesList || !inspectorHost) {
        bodyEl.empty();
        workspace = bodyEl.createDiv({ cls: 'los-domain-note-workspace' });
        notesList = workspace.createDiv({ cls: 'los-domain-notes' });
        enableButtonGroupKeyboardNavigation(notesList, 'vertical');
        inspectorHost = workspace.createDiv({ cls: 'los-domain-inspector-host' });
        renderedNoteId = null;
        inspectorRef = null;
      }
      const listEl = notesList;
      withRenderFocus(workspace, () => {
        listEl.empty();
        renderNoteRows(listEl, host, domain, notes, selected, redraw);
      });
      workspace.toggleClass('has-selection', Boolean(selected));
      inspectorHost.hidden = !selected;
      const outsideFilter = Boolean(selected && !notes.includes(selected));
      if (!selected) {
        inspectorHost.empty();
        renderedNoteId = null;
        inspectorRef = null;
      } else if (renderedDomainId !== domain.id || renderedNoteId !== nextNoteId || !inspectorRef) {
        inspectorHost.empty();
        inspectorRef = renderNoteInspector(inspectorHost, host, index, selected, outsideFilter, redraw);
        renderedNoteId = nextNoteId;
      } else {
        inspectorRef.outsideNotice.hidden = !outsideFilter;
      }
      renderedDomainId = domain.id;
      renderedCollection = 'notes';
    } else {
      bodyEl.empty();
      workspace = null;
      notesList = null;
      inspectorHost = null;
      renderedNoteId = null;
      inspectorRef = null;
      renderShelves(bodyEl, host, index, domain, shelves, () => redraw());
      renderedDomainId = domain.id;
      renderedCollection = 'shelves';
    }

    if (focusNote) {
      const choice = Array.from(results.querySelectorAll<HTMLButtonElement>('button')).find((control) => control.getAttribute('data-los-tab') === focusNote);
      // A filtered-out selection has no row, so return to the domain choice.
      (choice ?? Array.from(results.querySelectorAll<HTMLButtonElement>('button')).find((control) => control.getAttribute('data-los-tab') === state.selected))?.focus({ preventScroll: true });
    }
  };

  redraw();
  return redraw;
}
function renderSourceDomains(root: HTMLElement, host: AtlasHost, index: DomainIndex): void {
  const body = disclosure(root, host.domains, 'atlas:tools', 'Atlas tools', 'los-domain-tools');
  const section = body.createDiv({ cls: 'los-domain-source-domains' });
  section.createEl('h2', { text: 'Source folders' });
  section.createEl('p', { text: 'Sources use their recorded thematic groups. A source may appear in more than one folder; these counts overlap.' });
  const actions = section.createDiv({ cls: 'los-actions' });
  button(actions, `All sources · ${index.sources.size}`, () => host.plugin.nav.openLibraryHome('sources'), 'quiet').addClass('los-domain-all-sources');
  button(actions, 'Search all sources', () => host.plugin.nav.openLibraryHome('sources', host.domains.query), 'quiet').addClass('los-domain-search-sources');
  const groups = host.plugin.store.thematicGroups();
  const groupIds = new Set(groups.map((group) => asText(group.id)).filter(Boolean));
  const list = section.createDiv({ cls: 'los-domain-source-groups' });
  for (const group of groups) {
    const id = asText(group.id);
    if (!id) continue;
    const amount = [...index.sources.values()].filter((source) => asStrings(source.thematic_group_ids).includes(id)).length;
    button(list, `${title(group)} · ${count(amount, 'source')}`,
      () => host.plugin.nav.openLibraryFolder([`domain:${id}`]), 'quiet').addClass('los-domain-source-group');
  }
  const unfiled = [...index.sources.values()].filter((source) => !asStrings(source.thematic_group_ids).some((id) => groupIds.has(id))).length;
  if (unfiled) button(list, `Unfiled · ${count(unfiled, 'source')}`,
    () => host.plugin.nav.openLibraryFolder(['shelf:unfiled']), 'quiet').addClass('los-domain-unfiled');
  button(body, 'Generated text overview', () => host.plugin.openVaultPath('generated/domain-atlas.md'), 'tertiary');
}
function noteFilter(parent: HTMLElement, cls: string, ariaLabel: string, allLabel: string, values: string[], selected: string | null,
  labelOf: (value: string) => string, choose: (value: string | null) => void, disabled: boolean): void {
  const select = parent.createEl('select', { cls, attr: { 'aria-label': ariaLabel } });
  select.createEl('option', { text: allLabel, attr: { value: '' } });
  for (const value of values) select.createEl('option', { text: labelOf(value), attr: { value } });
  select.value = selected ?? '';
  select.disabled = disabled;
  select.addEventListener('change', () => choose(select.value || null));
}
export function renderDomains(root: HTMLElement, host: AtlasHost): void {
  const header = pageHeader(root, '', 'Atlas');
  header.addClass('los-domain-header');
  const about = disclosure(header, host.domains, 'atlas:about', 'About Atlas', 'los-domain-about');
  about.createEl('p', { text: 'Browse explicitly linked concepts, published notes and ordered source shelves. Abilities shows authored preparation and recorded evidence. Browsing does not record learning progress or ability credit.' });
  renderAtlasVariants(root, host.plugin.nav, 'domains', (target) => host.go(target));
  if (!host.plugin.store.ready) {
    empty(root, 'Notes & shelves unavailable', 'The interface contract could not be loaded. Reopen this view when the projection is available.');
    return;
  }
  const index = domainIndex(host), state = host.domains;
  if (!index.domains.some((domain) => domain.id === state.selected)) state.selected = index.domains.find((domain) => domain.notes.length || domain.shelves.length)?.id ?? index.domains[0]?.id ?? null;
  if (!index.notes.some((note) => note.id === state.selectedNote)) state.selectedNote = null;
  if (state.role && !index.notes.some((note) => roleOf(note) === state.role)) state.role = null;
  if (state.authorship && !index.notes.some((note) => authorOf(note) === state.authorship)) state.authorship = null;
  const controls = root.createDiv({ cls: 'los-domain-controls' });
  const search = controls.createEl('input', { cls: 'los-domain-search', attr: { type: 'search', placeholder: 'Find a note or source shelf', 'aria-label': 'Search Notes & shelves' } });
  search.value = state.query;
  const results = root.createDiv({ cls: 'los-domain-results' });
  const update = renderResults(results, host, index);
  search.addEventListener('input', () => { state.query = search.value; update(); });
  const domainSelect = controls.createEl('select', { cls: 'los-domain-picker', attr: { 'aria-label': 'Knowledge domain' } });
  for (const domain of index.domains) domainSelect.createEl('option', { text: domain.title, attr: { value: domain.id } });
  domainSelect.value = state.selected ?? '';
  domainSelect.addEventListener('change', () => {
    state.selected = domainSelect.value; state.selectedNote = null; state.selectedShelf = null; update();
  });
  noteFilter(controls, 'los-domain-author-filter', 'Note authorship', 'All authors', [...new Set(index.notes.map(authorOf))].sort(compareStrings), state.authorship, authorLabel,
    (value) => { state.authorship = value; update(); }, state.collection === 'shelves');
  noteFilter(controls, 'los-domain-role-filter', 'Note type', 'All note types', [...new Set(index.notes.map(roleOf))].sort(compareStrings), state.role, roleLabel,
    (value) => { state.role = value; update(); }, state.collection === 'shelves');
  renderSourceDomains(root, host, index);
}
