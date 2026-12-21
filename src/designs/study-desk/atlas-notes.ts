import { enableButtonGroupKeyboardNavigation } from '../../accessibility/button-group';
import { withRenderFocus } from '../../accessibility/render-focus';
import { button, empty, factList, filterTabs, icon, plural, projectedExcerpt } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { CROSS_DOMAIN, domainLabel, domainRank, noteDomain, readDomainCatalog } from '../../features/atlas/domain-model';
import { renderAtlasVariants } from '../../features/atlas/domains';
import {
  matchNoteWithReasons,
  noteAuthorLabel,
  noteAuthorOf,
  noteProse,
  noteRoleLabel,
  noteRoleOf,
  noteTitle,
  organizeDomainNotes,
  type NoteFragmentGroup,
  type NoteSearchHit,
} from '../../features/atlas/notes-organization';
import type { DomainAtlasState } from '../../features/atlas/ports';
import { renderPracticeReview } from '../../features/atlas/practice';
import { renderClaimReview } from '../../features/claims/claim-panel';
import { asStrings, asText, isRecord } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { deskHead, deskPage } from './parts';

const INITIAL_STANDALONE_ROWS = 24;
const INITIAL_SHELF_ENTRIES = 20;

interface DomainRow {
  readonly id: string;
  readonly title: string;
  readonly notes: ProjectionRecord[];
  readonly shelves: ProjectionRecord[];
}

interface DeskDomainIndex {
  readonly domains: DomainRow[];
  readonly notes: readonly ProjectionRecord[];
  readonly sources: ReadonlyMap<string, ProjectionRecord>;
  readonly concepts: ReadonlyMap<string, ProjectionRecord>;
}

const count = (amount: number, singular: string, pluralWord?: string): string => {
  if (pluralWord) return `${amount} ${amount === 1 ? singular : pluralWord}`;
  return singular.endsWith('shelf')
    ? `${amount} ${amount === 1 ? singular : `${singular.slice(0, -5)}shelves`}`
    : plural(amount, singular);
};

const byTitle = (a: ProjectionRecord, b: ProjectionRecord) =>
  compareStrings(noteTitle(a), noteTitle(b))
  || compareStrings(asText(a.id) ?? '', asText(b.id) ?? '');

function buildDeskDomainIndex(host: AtlasScreenHost): DeskDomainIndex {
  const { store } = host.plugin;
  const notes = store.of('note');
  const shelves = [...store.catalogues(), ...store.topicPacks()];
  const catalog = readDomainCatalog(store);
  const rank = domainRank(catalog);
  const ids = new Set(catalog.map((row) => row.id));
  for (const note of notes) ids.add(noteDomain(note));
  for (const shelf of shelves) ids.add(asText(shelf.domain) ?? CROSS_DOMAIN);
  const ordered = [...ids].sort((a, b) => rank(a) - rank(b) || compareStrings(a, b));

  const sources = new Map<string, ProjectionRecord>();
  for (const source of store.sources()) {
    const id = asText(source.id);
    if (id) sources.set(id, source);
  }
  const concepts = new Map<string, ProjectionRecord>();
  for (const concept of store.of('concept')) {
    const id = asText(concept.id);
    if (id) concepts.set(id, concept);
  }

  return {
    notes,
    domains: ordered.map((id) => ({
      id,
      title: domainLabel(catalog, id),
      notes: notes.filter((note) => noteDomain(note) === id).sort(byTitle),
      shelves: shelves.filter((shelf) => (asText(shelf.domain) ?? CROSS_DOMAIN) === id).sort(byTitle),
    })),
    sources,
    concepts,
  };
}

function shelfEntries(shelf: ProjectionRecord): ReadonlyArray<Record<string, unknown>> {
  return Array.isArray(shelf.entries) ? shelf.entries.filter(isRecord) : [];
}

function shelfCounts(shelf: ProjectionRecord): string {
  const rows = shelfEntries(shelf);
  const distinct = new Set(rows.map((row) => asText(row.source)).filter(Boolean)).size;
  return `${count(rows.length, 'ordered entry', 'ordered entries')} · ${plural(distinct, 'source')}`;
}

function textMatches(query: string, fields: readonly unknown[]): boolean {
  const words = foldCase(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = foldCase(fields.map((field) => (typeof field === 'string' ? field : '')).join(' '));
  return words.every((word) => hay.includes(word));
}

function shelfMatches(shelf: ProjectionRecord, query: string, index: DeskDomainIndex): boolean {
  return textMatches(query, [
    noteTitle(shelf),
    shelf.domain,
    shelf.purpose,
    noteProse(shelf.summary),
    ...shelfEntries(shelf).flatMap((entry) => {
      const source = index.sources.get(asText(entry.source) ?? '');
      return [entry.group, entry.why, source ? noteTitle(source) : entry.source, ...asStrings(source?.authors)];
    }),
  ]);
}

function stateDisclosure(
  parent: HTMLElement,
  state: DomainAtlasState,
  key: string,
  label: string,
  cls: string,
): HTMLElement {
  const details = parent.createEl('details', { cls }) as HTMLDetailsElement;
  details.open = state.disclosures.get(key) === true;
  details.createEl('summary', { cls: 'los-domain-disclosure-summary', text: label })
    .addEventListener('click', () => state.disclosures.set(key, !details.open));
  details.addEventListener('toggle', () => state.disclosures.set(key, details.open));
  return details.createDiv({ cls: 'los-domain-disclosure-body' });
}

function renderReviewLine(note: ProjectionRecord): string {
  const parts = [
    noteAuthorLabel(noteAuthorOf(note)),
    noteRoleLabel(noteRoleOf(note)),
    asText(note.state),
    asText(note.semantic_review),
  ].filter(Boolean);
  return parts.join(' · ');
}

function renderWritingPreview(
  parent: HTMLElement,
  host: AtlasScreenHost,
  index: DeskDomainIndex,
  note: ProjectionRecord,
  outsideFilter: boolean,
  redraw: (focusNote?: string) => void,
): { outsideNotice: HTMLElement } {
  const noteId = asText(note.id) ?? '';
  const panel = parent.createEl('aside', {
    cls: 'los-domain-inspector sd-notes-preview',
    attr: { 'aria-label': 'Selected note preview' },
  });
  panel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    host.domains.selectedNote = null;
    redraw(noteId);
  });

  // 1. Human title + one-line authorship & review status.
  panel.createDiv({ cls: 'sd-eyebrow', text: 'Note preview' });
  panel.createEl('h3', { cls: 'sd-notes-preview-title', text: noteTitle(note) });
  panel.createDiv({
    cls: 'los-domain-note-meta sd-notes-preview-status',
    text: renderReviewLine(note),
  });

  const outsideNotice = panel.createDiv({
    cls: 'los-domain-empty los-domain-outside-filter',
    text: 'This selected note is outside the current filters.',
  });
  outsideNotice.hidden = !outsideFilter;

  // 2. Primary action: Open in Obsidian + Clear selection.
  const actions = panel.createDiv({ cls: 'los-actions sd-notes-preview-actions' });
  button(actions, 'Open in Obsidian', () => host.plugin.nav.openRecord(note), 'cta')
    .addClass('los-domain-open-note');
  button(actions, 'Clear selection', () => {
    host.domains.selectedNote = null;
    redraw(noteId);
  }, 'quiet');

  // 3. Writing-first excerpt / question BEFORE technical IDs and provenance.
  const excerptWrap = panel.createDiv({ cls: 'sd-notes-excerpt' });
  const summary = noteProse(note.summary);
  const question = isRecord(note.atlas_question) ? asText(note.atlas_question.text) : asText(note.atlas_question);
  if (summary) {
    excerptWrap.createEl('p', { cls: 'sd-reading', text: projectedExcerpt(summary, 520) });
  }
  if (question) {
    excerptWrap.createEl('p', { cls: 'sd-note', text: `Question: ${question}` });
  }
  if (!summary && !question) {
    excerptWrap.createEl('p', {
      cls: 'sd-quiet',
      text: 'No excerpt projected for this note — open in Obsidian to read the full writing.',
    });
  }

  // 4. Explicit linked concepts (with honest note-level link cue).
  const conceptIds = asStrings(note.concepts);
  const concepts = panel.createDiv({ cls: 'los-domain-note-concepts sd-notes-linked-concepts' });
  const cHead = concepts.createDiv({ cls: 'sd-notes-section-line' });
  cHead.createEl('h4', { text: `Linked concepts · ${conceptIds.length}` });
  if (conceptIds.length > 0) {
    cHead.createSpan({ cls: 'sd-row-facts', text: 'Linked at note level' });
  }
  if (!conceptIds.length) {
    concepts.createDiv({ cls: 'los-domain-empty', text: 'No explicit concept links are recorded.' });
  } else {
    const chipRow = concepts.createDiv({ cls: 'sd-concept-chips' });
    for (const id of conceptIds) {
      const concept = host.plugin.store.get(id);
      if (concept?.type === 'concept') {
        const chip = button(
          chipRow,
          noteTitle(concept),
          () => host.go({ concept: id, module: null, lens: 'prerequisites', depth: 1 }),
          'quiet',
        );
        chip.addClass('los-domain-open-concept', 'sd-concept-chip');
      } else {
        chipRow.createDiv({ cls: 'los-domain-source-unavailable', text: `${id} · unavailable in this projection` });
      }
    }
  }

  // 5. Practice & Claim review remain directly reachable.
  renderPracticeReview(panel, host.plugin, note);
  renderClaimReview(panel, {
    store: host.plugin.store,
    openNote: (cited) => { void host.plugin.nav.openRecord(cited); },
    inspectClaimPassage: (claim, anchor) => host.inspectClaimPassage(claim, anchor),
    recordClaimReview: (claim, verdict, options) => host.recordClaimReview(claim, verdict, options),
  }, note);

  // 6. Technical IDs, vault path, recorded sources, material analysis & evidence tucked inside Details.
  const detailsBody = stateDisclosure(
    panel,
    host.domains,
    `note:${noteId}:provenance`,
    'Details · IDs, path & provenance',
    'los-domain-note-provenance sd-notes-details',
  );
  factList(detailsBody, [
    ['Record ID', noteId || null],
    ['Vault path', asText(note.path)],
    ['Authorship', noteAuthorLabel(noteAuthorOf(note))],
    ['Role', noteRoleLabel(noteRoleOf(note))],
    ['Lifecycle', asText(note.state)],
    ['Semantic review', asText(note.semantic_review)],
    ['Reviewed', asText(note.reviewed)],
  ]);

  const sourceIds = asStrings(note.sources);
  detailsBody.createEl('h4', { text: `Recorded sources · ${sourceIds.length}` });
  if (!sourceIds.length) {
    detailsBody.createDiv({ cls: 'los-domain-empty', text: 'No direct note sources recorded.' });
  }
  for (const id of sourceIds) {
    const source = index.sources.get(id);
    if (source) {
      button(detailsBody, noteTitle(source), () => host.plugin.nav.openSourceDetail(id), 'tertiary')
        .addClass('los-domain-note-source');
    } else {
      detailsBody.createDiv({ cls: 'los-domain-source-unavailable', text: `${id} · unavailable in this projection` });
    }
  }

  if (isRecord(note.material_analysis)) {
    const analysis = note.material_analysis;
    factList(detailsBody, [
      ['Material', asText(analysis.material)],
      [
        'Observed range',
        isRecord(analysis.inspected_range)
          ? `${asText(analysis.inspected_range.start) ?? '?'}–${asText(analysis.inspected_range.end) ?? '?'}`
          : null,
      ],
      ['Analysis provenance', asText(analysis.resolution)],
      ['Analysis source', asText(analysis.source_id)],
    ]);
    const origin = analysis.reading_origin;
    if (isRecord(origin)) {
      const digest = asText(origin.record_sha256);
      const version = origin.version;
      factList(detailsBody, [[
        'Reading origin',
        [
          asText(origin.card),
          typeof version === 'number' ? `v${version}` : null,
          digest ? `record ${digest.slice(0, 12)}…` : null,
        ].filter((part): part is string => Boolean(part)).join(' · '),
      ]]);
    }
    const sourceId = asText(analysis.source_id);
    if (sourceId) {
      const source = index.sources.get(sourceId);
      if (source) {
        button(detailsBody, `Open analysis source: ${noteTitle(source)}`, () => host.plugin.nav.openSourceDetail(sourceId), 'tertiary')
          .addClass('los-domain-analysis-source');
      } else {
        detailsBody.createDiv({ cls: 'los-domain-source-unavailable', text: `${sourceId} · unavailable in this projection` });
      }
    }
  }

  const evidence = Array.isArray(note.evidence) ? note.evidence : [];
  if (evidence.length) {
    detailsBody.createEl('h4', { text: `Recorded evidence · ${evidence.length}` });
    for (const item of evidence) {
      detailsBody.createDiv({
        cls: 'los-domain-recorded-evidence',
        text: isRecord(item) && asText(item.type) && asText(item.ref)
          ? `${asText(item.type)} · ${asText(item.ref)}`
          : asText(item) ?? JSON.stringify(item),
      });
    }
  }

  return { outsideNotice };
}

function renderSingleNoteRow(
  parent: HTMLElement,
  host: AtlasScreenHost,
  hit: NoteSearchHit,
  selected: ProjectionRecord | undefined,
  redraw: (focusNote?: string) => void,
  options: { readonly showExcerpt?: boolean; readonly compactFragment?: boolean } = {},
): void {
  const { note, matchedConcepts } = hit;
  const id = asText(note.id) ?? '';
  const isSelected = note === selected;
  const row = parent.createDiv({
    cls: `los-domain-note-row sd-notes-row${options.compactFragment ? ' is-fragment' : ''}`,
    attr: { 'data-note-id': id },
  });
  row.toggleClass('is-selected', isSelected);

  const choice = button(row, '', () => {
    host.domains.selectedNote = id;
    redraw();
  }, 'quiet');
  choice.addClass('los-domain-select-note', 'sd-notes-row-select');
  choice.setAttrs({
    'aria-pressed': String(isSelected),
    'data-los-tab': id,
    'data-row-key': `note:${id}`,
    'aria-label': `Preview note: ${noteTitle(note)}`,
  });

  const copy = choice.createSpan({ cls: 'sd-row-copy' });
  copy.createSpan({ cls: 'sd-unit-title', text: noteTitle(note) });
  copy.createSpan({
    cls: 'los-domain-note-meta sd-row-facts',
    text: [
      noteAuthorLabel(noteAuthorOf(note)),
      noteRoleLabel(noteRoleOf(note)),
      asText(note.state),
    ].filter(Boolean).join(' · '),
  });

  if (matchedConcepts.length > 0) {
    copy.createSpan({
      cls: 'sd-notes-match-reason',
      text: `Matched via ${matchedConcepts.join(', ')}`,
    });
  } else if (options.showExcerpt) {
    const excerpt = noteProse(note.summary);
    if (excerpt) {
      copy.createSpan({ cls: 'sd-notes-row-excerpt', text: projectedExcerpt(excerpt, 150) });
    }
  }

  if (isSelected) {
    choice.createSpan({ cls: 'sd-notes-previewing', text: 'Previewing' });
  } else {
    const open = button(row, 'Open note', () => host.plugin.nav.openRecord(note), 'quiet');
    open.addClass('los-domain-row-open', 'sd-notes-row-open');
    open.setAttr('aria-label', `Open note: ${noteTitle(note)}`);
  }
}

function renderFragmentGroup(
  parent: HTMLElement,
  host: AtlasScreenHost,
  group: NoteFragmentGroup,
  selected: ProjectionRecord | undefined,
  redraw: (focusNote?: string) => void,
): void {
  const state = host.domains;
  const hasSelectedChild = Boolean(selected && group.fragments.some((hit) => hit.note === selected));
  const stored = state.disclosures.get(group.disclosureKey);
  const isOpen = group.autoExpand || hasSelectedChild || stored === true;
  const focusKey = `notes-group:${group.disclosureKey}`;

  const wrap = parent.createDiv({
    cls: 'sd-notes-group',
    attr: {
      'data-fragment-group': group.disclosureKey,
      'data-fragment-count': String(group.fragments.length),
    },
  });
  wrap.toggleClass('is-open', isOpen);

  const headBtn = button(wrap, '', () => {
    state.disclosures.set(group.disclosureKey, !isOpen);
    redraw();
  }, 'quiet');
  headBtn.addClass('sd-notes-group-head');
  headBtn.setAttrs({
    'aria-expanded': String(isOpen),
    'data-los-focus-key': focusKey,
  });

  const countText = group.fragments.length < group.totalInGroup
    ? `${group.fragments.length} of ${group.totalInGroup}`
    : String(group.fragments.length);
  const headCopy = headBtn.createSpan({ cls: 'sd-row-copy' });
  headCopy.createSpan({
    cls: 'sd-unit-title',
    text: `${group.title} · ${countText}`,
  });
  const facts = [
    group.pageSpan,
    group.sourceTitle,
    `${plural(group.fragments.length, 'section')}`,
  ].filter(Boolean).join(' · ');
  headCopy.createSpan({ cls: 'sd-row-facts', text: facts });
  headBtn.createSpan({
    cls: 'sd-notes-group-state',
    text: isOpen ? 'Hide' : 'Expand',
  });

  if (isOpen) {
    const body = wrap.createDiv({ cls: 'sd-notes-group-body' });
    for (const hit of group.fragments) {
      renderSingleNoteRow(body, host, hit, selected, redraw, { compactFragment: true });
    }
  }
}

function renderDeskNotesList(
  list: HTMLElement,
  host: AtlasScreenHost,
  index: DeskDomainIndex,
  domain: DomainRow,
  hits: readonly NoteSearchHit[],
  selected: ProjectionRecord | undefined,
  redraw: (focusNote?: string) => void,
): void {
  const state = host.domains;
  const searching = Boolean(state.query.trim());
  list.setAttrs({
    role: 'group',
    'aria-label': `Notes in ${domain.title}`,
    'data-los-scroll': `notes:${domain.id}:${state.role ?? ''}:${state.authorship ?? ''}:${state.query}`,
  });

  if (!hits.length) {
    empty(
      list,
      domain.notes.length ? 'No notes match these filters' : 'No notes published in this domain',
      'Choose another domain, clear the authorship or role filters, or browse Source shelves.',
    );
    return;
  }

  const organized = organizeDomainNotes(domain.id, domain.notes, hits, index.sources, searching);

  // N1: targeted search orders strictly by match relevance (exact title ->
  // partial title -> linked concept/alias -> metadata), keeping expanded
  // lecture fragment groups in numeric page order inside their relevance tier.
  if (searching) {
    const sec = list.createDiv({ cls: 'sd-notes-section sd-notes-search-section' });
    const head = sec.createDiv({ cls: 'sd-notes-section-head' });
    head.createEl('h3', { cls: 'sd-heading', text: 'Search matches' });
    head.createSpan({ cls: 'sd-chip', text: String(organized.totalNotes) });
    const sheet = sec.createDiv({ cls: 'sd-sheet' });
    for (const item of organized.rankedSearchItems) {
      if (item.kind === 'group') {
        renderFragmentGroup(sheet, host, item.group, selected, redraw);
      } else {
        renderSingleNoteRow(sheet, host, item.hit, selected, redraw, { showExcerpt: true });
      }
    }
    list.createDiv({
      cls: 'los-domain-list-footer sd-row-facts',
      text: `${count(organized.totalNotes, 'note')} matching in ${domain.title}`,
    });
    return;
  }

  // 1. Working notes ("My working notes") lead by default without hiding mixed/operator notes.
  if (organized.working.length > 0) {
    const sec = list.createDiv({ cls: 'sd-notes-section sd-notes-working-section' });
    const head = sec.createDiv({ cls: 'sd-notes-section-head' });
    head.createEl('h3', { cls: 'sd-heading', text: 'My working notes' });
    head.createSpan({ cls: 'sd-chip', text: String(organized.working.length) });
    const sheet = sec.createDiv({ cls: 'sd-sheet' });
    for (const hit of organized.working) {
      renderSingleNoteRow(sheet, host, hit, selected, redraw, { showExcerpt: true });
    }
  }

  // 2. Lecture reference groups (collapsed by shared explicit document + source + context IDs).
  if (organized.fragmentGroups.length > 0) {
    const sec = list.createDiv({ cls: 'sd-notes-section sd-notes-fragments-section' });
    const head = sec.createDiv({ cls: 'sd-notes-section-head' });
    head.createEl('h3', { cls: 'sd-heading', text: 'Lecture references' });
    const fragTotal = organized.fragmentGroups.reduce((sum, g) => sum + g.fragments.length, 0);
    head.createSpan({
      cls: 'sd-row-facts',
      text: `${plural(organized.fragmentGroups.length, 'group')} · ${plural(fragTotal, 'section')}`,
    });
    const sheet = sec.createDiv({ cls: 'sd-sheet' });
    for (const group of organized.fragmentGroups) {
      renderFragmentGroup(sheet, host, group, selected, redraw);
    }
  }

  // 3. Remaining standalone notes (mixed syntheses, crosswalks, exercise banks, single references).
  if (organized.standalone.length > 0) {
    const sec = list.createDiv({ cls: 'sd-notes-section sd-notes-other-section' });
    const hasHeadingAbove = organized.working.length > 0 || organized.fragmentGroups.length > 0;
    if (hasHeadingAbove) {
      const head = sec.createDiv({ cls: 'sd-notes-section-head' });
      head.createEl('h3', { cls: 'sd-heading', text: 'Other notes & syntheses' });
      head.createSpan({ cls: 'sd-chip', text: String(organized.standalone.length) });
    }
    const key = `notes:${domain.id}:${state.role ?? ''}:${state.authorship ?? ''}:${state.query}`;
    const limit = state.limits.get(key) ?? INITIAL_STANDALONE_ROWS;
    const sheet = sec.createDiv({ cls: 'sd-sheet' });
    for (const hit of organized.standalone.slice(0, limit)) {
      renderSingleNoteRow(sheet, host, hit, selected, redraw, { showExcerpt: true });
    }
    if (organized.standalone.length > limit) {
      const moreBar = sec.createDiv({ cls: 'los-domain-list-footer' });
      moreBar.createSpan({
        cls: 'sd-row-facts',
        text: `Showing ${limit} of ${organized.standalone.length}`,
      });
      button(moreBar, `Show all ${organized.standalone.length} notes`, () => {
        state.limits.set(key, organized.standalone.length);
        redraw();
      }, 'quiet').addClass('los-domain-show-more');
    }
  }

  list.createDiv({
    cls: 'los-domain-list-footer sd-row-facts',
    text: `${count(organized.totalNotes, 'note')} in ${domain.title}`,
  });
}

function renderDeskShelves(
  parent: HTMLElement,
  host: AtlasScreenHost,
  index: DeskDomainIndex,
  domain: DomainRow,
  shelves: ProjectionRecord[],
  redraw: () => void,
): void {
  const state = host.domains;
  const section = parent.createDiv({ cls: 'los-domain-shelves' });
  const first = shelves[0];
  if (!first) {
    empty(
      section,
      domain.shelves.length ? 'No source shelves match this search' : 'No source shelves published in this domain',
      'Source folders remain available through Atlas tools.',
    );
    return;
  }
  if (!shelves.some((shelf) => shelf.id === state.selectedShelf)) state.selectedShelf = asText(first.id);
  if (shelves.length > 1) {
    const choices = section.createDiv({
      cls: 'los-domain-shelf-choices',
      attr: { role: 'group', 'aria-label': `Source shelves in ${domain.title}` },
    });
    enableButtonGroupKeyboardNavigation(choices, 'vertical');
    for (const shelf of shelves) {
      const id = asText(shelf.id) ?? '';
      const choice = button(choices, noteTitle(shelf), () => { state.selectedShelf = id; redraw(); }, 'quiet');
      choice.addClass('los-domain-shelf-choice');
      choice.setAttrs({ 'aria-pressed': String(shelf.id === state.selectedShelf), 'data-los-tab': id });
      choice.toggleClass('is-active', shelf.id === state.selectedShelf);
      choice.createSpan({ cls: 'los-domain-note-meta', text: shelfCounts(shelf) });
    }
  }

  const shelf = shelves.find((row) => row.id === state.selectedShelf) ?? first;
  const shelfId = asText(shelf.id) ?? '';
  const body = section.createDiv({
    cls: 'los-domain-shelf',
    attr: { 'data-shelf-id': shelfId, 'data-los-scroll': `shelf:${shelfId}` },
  });
  body.createEl('h3', { text: noteTitle(shelf) });
  body.createDiv({ cls: 'los-domain-counts', text: shelfCounts(shelf) });
  const actions = body.createDiv({ cls: 'los-actions' });
  button(actions, 'Open shelf', () => host.plugin.nav.openRecord(shelf), 'quiet').addClass('los-domain-open-shelf');
  const about = stateDisclosure(body, state, `shelf:${shelfId}:about`, 'About this source shelf', 'los-domain-shelf-about');
  for (const text of new Set([noteProse(shelf.purpose), noteProse(shelf.summary)].filter(Boolean))) {
    about.createEl('p', { text });
  }

  const rows = shelfEntries(shelf);
  const key = `shelf:${shelfId}:entries`;
  const limit = state.limits.get(key) ?? INITIAL_SHELF_ENTRIES;
  for (const [position, entry] of rows.slice(0, limit).entries()) {
    const id = asText(entry.source) ?? '';
    const source = index.sources.get(id);
    const row = body.createDiv({
      cls: 'los-domain-entry-row',
      attr: { 'data-entry-index': String(position), 'data-source-id': id },
    });
    row.createSpan({ cls: 'los-domain-entry-number', text: String(position + 1), attr: { 'aria-label': `Position ${position + 1}` } });
    row.createEl('h4', {
      text: source ? noteTitle(source) : `${id || 'Source'} · unavailable in this projection`,
      cls: source ? 'los-domain-entry-title' : 'los-domain-source-unavailable',
    });
    const controls = row.createDiv({ cls: 'los-domain-entry-actions' });
    const group = noteProse(entry.group);
    if (group) controls.createSpan({ cls: 'los-domain-entry-group', text: group });
    const why = stateDisclosure(controls, state, `shelf:${shelfId}:entry:${position}:why`, 'Why this source', 'los-domain-entry-rationale');
    why.createEl('p', { cls: 'los-domain-entry-why', text: noteProse(entry.why) || 'No rationale recorded for this placement.' });
    if (source) {
      button(controls, 'Open source', () => host.plugin.nav.openSourceDetail(id), 'tertiary')
        .addClass('los-domain-open-source');
    }
  }
  const footer = body.createDiv({
    cls: 'los-domain-list-footer',
    text: `${Math.min(limit, rows.length)} of ${count(rows.length, 'ordered entry', 'ordered entries')} shown`,
  });
  if (rows.length > limit) {
    button(footer, `Show all ${rows.length} entries`, () => {
      state.limits.set(key, rows.length);
      redraw();
    }, 'tertiary').addClass('los-domain-show-more');
  }
  button(footer, 'All source folders', () => host.plugin.nav.openLibraryFolder([]), 'tertiary');
}

function renderAtlasTools(root: HTMLElement, host: AtlasScreenHost, index: DeskDomainIndex): void {
  const body = stateDisclosure(root, host.domains, 'atlas:tools', 'Atlas tools', 'los-domain-tools');
  const section = body.createDiv({ cls: 'los-domain-source-domains' });
  section.createEl('h2', { text: 'Source folders' });
  section.createEl('p', { text: 'Sources use their recorded thematic groups. A source may appear in more than one folder; these counts overlap.' });
  const actions = section.createDiv({ cls: 'los-actions' });
  button(actions, `All sources · ${index.sources.size}`, () => host.plugin.nav.openLibraryHome('sources'), 'quiet')
    .addClass('los-domain-all-sources');
  button(actions, 'Search all sources', () => host.plugin.nav.openLibraryHome('sources', host.domains.query), 'quiet')
    .addClass('los-domain-search-sources');
  const groups = host.plugin.store.thematicGroups();
  const list = section.createDiv({ cls: 'los-domain-source-groups' });
  for (const group of groups) {
    const id = asText(group.id);
    if (!id) continue;
    const amount = [...index.sources.values()].filter((s) => asStrings(s.thematic_group_ids).includes(id)).length;
    button(list, `${noteTitle(group)} · ${plural(amount, 'source')}`, () => host.plugin.nav.openLibraryFolder([`domain:${id}`]), 'quiet')
      .addClass('los-domain-source-group');
  }
  button(body, 'Generated text overview', () => host.plugin.openVaultPath('generated/domain-atlas.md'), 'tertiary');
}

/**
 * Study Desk v4 Notes & shelves screen (Figma V4-D, Phase D / D9):
 * - "My working notes" first + visible `Mine` shortcut without hiding mixed or operator drafts.
 * - Safe lecture-reference grouping strictly by explicit shared source/document/context IDs.
 * - Concept-matched note search (`Matched via <Concept>`).
 * - Writing-first preview (title, 1-line status, Open in Obsidian, excerpt) before technical Details.
 */
export function renderDeskAtlasNotes(host: AtlasScreenHost): boolean {
  const { store, nav } = host.plugin;
  const root = deskPage(host.contentEl, 'atlas-notes', store);
  deskHead(root, [{ label: 'Atlas' }], host);

  const head = root.createDiv({ cls: 'sd-title-row' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Atlas' });

  const index = buildDeskDomainIndex(host);
  const state = host.domains;
  if (!index.domains.some((d) => d.id === state.selected)) {
    state.selected = index.domains.find((d) => d.notes.length || d.shelves.length)?.id ?? index.domains[0]?.id ?? null;
  }
  if (!index.notes.some((n) => n.id === state.selectedNote)) state.selectedNote = null;
  if (state.role && !index.notes.some((n) => noteRoleOf(n) === state.role)) state.role = null;
  if (state.authorship && !index.notes.some((n) => noteAuthorOf(n) === state.authorship)) state.authorship = null;

  const totalShelves = index.domains.reduce((n, d) => n + d.shelves.length, 0);
  copy.createDiv({
    cls: 'sd-facts',
    text: `${count(index.notes.length, 'note')} · ${count(totalShelves, 'source shelf')}`,
  });

  const navRow = root.createDiv({ cls: 'sd-title-tools' });
  renderAtlasVariants(navRow, nav, 'domains', (target) => host.go(target));

  // Search + Mine quick shortcut + authorship & role filters
  const controls = root.createDiv({ cls: 'los-domain-controls sd-notes-controls' });
  const searchField = controls.createEl('label', { cls: 'sd-search sd-notes-search' });
  icon(searchField.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const search = searchField.createEl('input', {
    cls: 'sd-search-input los-domain-search',
    attr: {
      type: 'search',
      placeholder: 'Search notes, linked concepts, or shelves…',
      'aria-label': 'Search Notes & shelves',
    },
  });
  search.value = state.query;

  const quickAuthHost = controls.createDiv({
    cls: 'sd-notes-quick-auth',
    attr: { role: 'group', 'aria-label': 'Quick authorship filter' },
  });

  const authorSelect = controls.createEl('select', {
    cls: 'los-domain-author-filter sd-compact-stage-select',
    attr: { 'aria-label': 'Note authorship' },
  });
  authorSelect.createEl('option', { text: 'All authors', attr: { value: '' } });
  for (const value of [...new Set(index.notes.map(noteAuthorOf))].sort(compareStrings)) {
    authorSelect.createEl('option', { text: noteAuthorLabel(value), attr: { value } });
  }
  authorSelect.value = state.authorship ?? '';

  const roleSelect = controls.createEl('select', {
    cls: 'los-domain-role-filter sd-compact-stage-select',
    attr: { 'aria-label': 'Note type' },
  });
  roleSelect.createEl('option', { text: 'All note types', attr: { value: '' } });
  for (const value of [...new Set(index.notes.map(noteRoleOf))].sort(compareStrings)) {
    roleSelect.createEl('option', { text: noteRoleLabel(value), attr: { value } });
  }
  roleSelect.value = state.role ?? '';

  const results = root.createDiv({ cls: 'los-domain-results sd-notes-results' });
  const statusEl = results.createDiv({ cls: 'los-domain-search-status sd-facts', attr: { role: 'status' } });
  const layout = results.createDiv({ cls: 'los-domain-layout sd-notes-layout' });
  const rail = layout.createDiv({ cls: 'los-domain-rail sd-notes-rail', attr: { role: 'group', 'aria-label': 'Knowledge domains' } });
  enableButtonGroupKeyboardNavigation(rail, 'vertical');
  const detail = layout.createDiv({ cls: 'los-domain-detail sd-notes-detail' });
  const heading = detail.createDiv({ cls: 'los-domain-detail-heading sd-notes-detail-heading' });
  const controlsBar = detail.createDiv({ cls: 'los-domain-detail-controls' });
  const bodyEl = detail.createDiv({ cls: 'los-domain-detail-body' });

  let workspace: HTMLElement | null = null;
  let notesList: HTMLElement | null = null;
  let inspectorHost: HTMLElement | null = null;
  let renderedDomainId: string | null = null;
  let renderedCollection: 'notes' | 'shelves' | null = null;
  let renderedNoteId: string | null = null;
  let inspectorRef: { outsideNotice: HTMLElement } | null = null;

  const domainMatches = (domain: DomainRow) => textMatches(state.query, [domain.id, domain.title]);
  const visibleNoteHits = (domain: DomainRow): NoteSearchHit[] => {
    const whole = domainMatches(domain);
    const hits: NoteSearchHit[] = [];
    for (const note of domain.notes) {
      if (state.role && noteRoleOf(note) !== state.role) continue;
      if (state.authorship && noteAuthorOf(note) !== state.authorship) continue;
      const hit = matchNoteWithReasons(note, state.query, index.concepts, whole);
      if (hit) hits.push(hit);
    }
    return hits;
  };
  const visibleShelves = (domain: DomainRow) =>
    domain.shelves.filter((shelf) => domainMatches(domain) || shelfMatches(shelf, state.query, index));

  const drawQuickAuth = (domain: DomainRow | undefined, updateFn: () => void) => {
    quickAuthHost.empty();
    const userCount = (domain?.notes ?? index.notes).filter((n) => noteAuthorOf(n) === 'user').length;
    const isMine = state.authorship === 'user';
    const isAll = !state.authorship;

    const allBtn = button(quickAuthHost, 'All', () => {
      state.authorship = null;
      authorSelect.value = '';
      updateFn();
    }, isAll ? 'cta' : 'quiet');
    allBtn.addClass('sd-notes-quick-pill');
    allBtn.setAttrs({ 'aria-pressed': String(isAll), 'data-los-tab': 'auth:all' });

    const mineBtn = button(quickAuthHost, `Mine · ${userCount}`, () => {
      state.authorship = isMine ? null : 'user';
      authorSelect.value = state.authorship ?? '';
      updateFn();
    }, isMine ? 'cta' : 'quiet');
    mineBtn.addClass('sd-notes-quick-pill', 'sd-notes-mine-pill');
    mineBtn.setAttrs({ 'aria-pressed': String(isMine), 'data-los-tab': 'auth:mine' });
  };

  const redraw = (focusNote?: string) => {
    const filtering = Boolean(state.query.trim() || (state.collection === 'notes' && (state.role || state.authorship)));
    const searching = Boolean(state.query.trim());
    const visible = index.domains.filter((domain) => !filtering || (searching
      ? domainMatches(domain) || visibleNoteHits(domain).length > 0 || visibleShelves(domain).length > 0
      : state.collection === 'notes' ? visibleNoteHits(domain).length > 0 : visibleShelves(domain).length > 0));

    const matchingNotesTotal = index.domains.reduce((n, d) => n + visibleNoteHits(d).length, 0);
    const matchingShelvesTotal = index.domains.reduce((n, d) => n + visibleShelves(d).length, 0);
    const searchScope = searching
      ? ` · ${count(matchingNotesTotal, 'matching note')} · ${count(matchingShelvesTotal, 'matching source shelf')}`
      : '';
    const named = visible.slice(0, 3).map((d) => d.title).join(', ')
      + (visible.length > 3 ? ` and ${visible.length - 3} more` : '');
    const selectedDomain = index.domains.find((row) => row.id === state.selected);
    statusEl.setText(filtering
      ? `${count(visible.length, 'domain')} match${visible.length ? ` (${named})` : ''}${searchScope}.${selectedDomain ? ` Showing ${selectedDomain.title}.` : ''}`
      : `${count(index.notes.length, 'note')} · ${count(totalShelves, 'source shelf')}`);

    drawQuickAuth(selectedDomain, () => redraw());
    authorSelect.disabled = state.collection === 'shelves';
    roleSelect.disabled = state.collection === 'shelves';

    rail.empty();
    rail.createDiv({ cls: 'los-domain-rail-label', text: 'Domains' });
    for (const domain of index.domains.filter((row) => visible.includes(row) || row.id === state.selected)) {
      const choice = button(rail, domain.title, () => {
        if (state.selected !== domain.id) {
          state.selectedNote = null;
          state.selectedShelf = null;
        }
        state.selected = domain.id;
        host.render();
      }, 'quiet');
      choice.addClass('los-domain-choice');
      choice.toggleClass('is-active', domain.id === state.selected);
      choice.setAttrs({ 'aria-pressed': String(domain.id === state.selected), 'data-los-tab': domain.id });
      choice.createSpan({
        cls: 'los-domain-choice-counts',
        text: `${count(domain.notes.length, 'note')} · ${count(domain.shelves.length, 'source shelf')}`,
      });
      if (filtering && !visible.includes(domain)) {
        choice.createSpan({ cls: 'los-domain-choice-empty', text: 'No filter matches' });
      }
    }

    if (!selectedDomain) {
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

    const noteHits = visibleNoteHits(selectedDomain);
    const shelves = visibleShelves(selectedDomain);
    const full = state.collection === 'notes' ? selectedDomain.notes.length : selectedDomain.shelves.length;
    const shown = state.collection === 'notes' ? noteHits.length : shelves.length;

    heading.empty();
    heading.createEl('h2', { cls: 'sd-heading', text: selectedDomain.title });
    heading.createDiv({
      cls: 'los-domain-counts sd-row-facts',
      text: `${filtering ? `${shown} of ` : ''}${count(full, state.collection === 'notes' ? 'note' : 'source shelf')}`,
    });

    controlsBar.empty();
    filterTabs(
      controlsBar,
      'Domain content',
      [['notes', 'Notes'], ['shelves', 'Source shelves']] as const,
      state.collection,
      (value) => {
        state.collection = value;
        host.render();
      },
      searching ? (value) => (value === 'notes' ? noteHits.length : shelves.length) : null,
    ).addClass('los-domain-content-switch');

    if (searching && !shown) {
      const other = state.collection === 'notes' ? shelves.length : noteHits.length;
      if (other) {
        button(
          controlsBar,
          `Show ${count(other, state.collection === 'notes' ? 'matching source shelf' : 'matching note')}`,
          () => {
            state.collection = state.collection === 'notes' ? 'shelves' : 'notes';
            host.render();
          },
          'quiet',
        ).addClass('los-domain-other-matches');
      }
      const elsewhere = index.domains
        .filter((row) => row.id !== selectedDomain.id)
        .map((row) => ({
          row,
          hits: state.collection === 'notes' ? visibleNoteHits(row).length : visibleShelves(row).length,
        }))
        .filter(({ hits }) => hits > 0);
      if (elsewhere.length) {
        const callout = controlsBar.createDiv({ cls: 'los-callout los-domain-elsewhere', attr: { role: 'note' } });
        callout.createEl('p', { text: `Nothing in ${selectedDomain.title} matches “${state.query.trim()}”. It matches in:` });
        const actions = callout.createDiv({ cls: 'los-actions' });
        for (const { row, hits } of elsewhere.slice(0, 4)) {
          button(actions, `Show ${hits} in ${row.title}`, () => {
            state.selected = row.id;
            state.selectedNote = null;
            state.selectedShelf = null;
            host.render();
          }, 'quiet').setAttr('data-los-tab', `elsewhere:${row.id}`);
        }
      }
    }

    if (state.collection === 'notes') {
      const selected = selectedDomain.notes.find((note) => note.id === state.selectedNote);
      const nextNoteId = selected ? (asText(selected.id) ?? '') : null;
      if (renderedCollection !== 'notes' || !workspace || !notesList || !inspectorHost) {
        bodyEl.empty();
        workspace = bodyEl.createDiv({ cls: 'los-domain-note-workspace sd-notes-workspace' });
        notesList = workspace.createDiv({ cls: 'los-domain-notes sd-notes-list' });
        enableButtonGroupKeyboardNavigation(notesList, 'vertical');
        inspectorHost = workspace.createDiv({ cls: 'los-domain-inspector-host sd-notes-preview-host' });
        renderedNoteId = null;
        inspectorRef = null;
      }
      const listEl = notesList;
      withRenderFocus(workspace, () => {
        listEl.empty();
        renderDeskNotesList(listEl, host, index, selectedDomain, noteHits, selected, redraw);
      });
      workspace.toggleClass('has-selection', Boolean(selected));
      inspectorHost.hidden = !selected;
      const outsideFilter = Boolean(selected && !noteHits.some((h) => h.note === selected));
      if (!selected) {
        inspectorHost.empty();
        renderedNoteId = null;
        inspectorRef = null;
      } else if (renderedDomainId !== selectedDomain.id || renderedNoteId !== nextNoteId || !inspectorRef) {
        inspectorHost.empty();
        inspectorRef = renderWritingPreview(inspectorHost, host, index, selected, outsideFilter, redraw);
        renderedNoteId = nextNoteId;
      } else {
        inspectorRef.outsideNotice.hidden = !outsideFilter;
      }
      renderedDomainId = selectedDomain.id;
      renderedCollection = 'notes';
    } else {
      bodyEl.empty();
      workspace = null;
      notesList = null;
      inspectorHost = null;
      renderedNoteId = null;
      inspectorRef = null;
      renderDeskShelves(bodyEl, host, index, selectedDomain, shelves, () => redraw());
      renderedDomainId = selectedDomain.id;
      renderedCollection = 'shelves';
    }

    if (focusNote) {
      const choice = Array.from(results.querySelectorAll<HTMLButtonElement>('button'))
        .find((control) => control.getAttribute('data-los-tab') === focusNote);
      (choice ?? Array.from(results.querySelectorAll<HTMLButtonElement>('button'))
        .find((control) => control.getAttribute('data-los-tab') === state.selected))?.focus({ preventScroll: true });
    }
  };

  search.addEventListener('input', () => {
    state.query = search.value;
    redraw();
  });
  authorSelect.addEventListener('change', () => {
    state.authorship = authorSelect.value || null;
    redraw();
  });
  roleSelect.addEventListener('change', () => {
    state.role = roleSelect.value || null;
    redraw();
  });

  redraw();
  renderAtlasTools(root, host, index);
  return true;
}
