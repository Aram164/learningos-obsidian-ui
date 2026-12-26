/**
 * The Library: shelves first, then every source, the reading lists and the files
 * themselves. A list of sources is grouped by what they are, and a search looks
 * through all of them at once.
 */
import { empty, plural, projectedExcerpt } from '../../components';
import {
  classifySourcesOnce, matchesAccessFilter, tallyClassifiedAccessFilters, type LibraryAccessFilter, type SourceAccess,
} from '../../features/library/access';
import {
  readLibraryRecords, readRelatedRecords, SOURCE_FILTER_DIMENSIONS, type LibraryRecordView,
} from '../../features/library/model';
import { shelfCover } from '../../features/module/labels';
import { materialTypeDef, type MaterialTypeKey } from '../../features/unit/material-purpose';
import { asLabel, asString } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { LibraryScreenHost } from '../screens';
import { readingListRow, renderDeskReadingList, renderReadingLists } from './library-lists';
import { renderDeskSource } from './library-source';
import { pageIndex } from './page-index';
import { deskHead, deskHeading, deskPage, deskTabs, growingList, pullDown, searchField, sideGroup, sideRow, textLink, type Choice } from './parts';
import { peek } from './peek';
import { accessChoice, sourceKind, sourceRow } from './source-row';

type LibraryHomeTab = 'shelves' | 'all' | 'packs' | 'folders';
type Classified = { readonly source: LibraryRecordView; readonly access: SourceAccess };
interface ShelfState { query: string; access: LibraryAccessFilter; inUnitOnly: boolean }

const shelfStates = new WeakMap<object, Map<string, ShelfState>>();
const ROWS_PER_KIND = 8;
const RESULTS_AT_ONCE = 40;
const FACET_WORDS: Readonly<Record<string, string>> = { domain: 'Any subject', topic: 'Any topic', purpose: 'Any purpose', form: 'Any form', use: 'Any use' };

function hasActiveSourceFilters(view: LibraryScreenHost): boolean {
  const { domain, topic, purpose, form, use } = view.filters;
  return Boolean(view.query.trim() || view.accessFilter !== 'all' || domain || topic || purpose || form || use);
}

function accessOptionsFor(view: LibraryScreenHost) {
  return { isDirectory: (path: string) => view.plugin.isMaterialFolder(path) };
}

function matchesWords(query: string, source: LibraryRecordView, access: SourceAccess): boolean {
  const words = foldCase(query.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = foldCase([
    source.id, source.title, source.summary, source.purpose, source.organization, source.sourceType,
    ...source.aliases, ...source.authors, ...access.searchTerms,
  ].filter(Boolean).join(' '));
  return words.every((word) => hay.includes(word));
}

function lecturesOf(view: LibraryScreenHost, source: LibraryRecordView): number {
  return readRelatedRecords(view.plugin.store.related(source.id)).filter(({ type }) => type === 'unit').length;
}

export function renderDeskLibrary(view: LibraryScreenHost): boolean {
  const { screen, resourceId, topicPackId, catalogueId } = view;
  if (screen === 'home') { renderLibraryHome(view); return true; }
  if (screen === 'folder') return renderDeskFolders(view);
  if (screen === 'group' && view.collection === 'sources' && view.groupId) return renderLibraryShelf(view, view.groupId);
  if (screen === 'source-detail' && resourceId) return renderDeskSource(view, resourceId);
  if (screen === 'topic-pack-detail' && topicPackId) return renderDeskReadingList(view, topicPackId);
  if (screen === 'catalogue-detail' && catalogueId) return renderDeskReadingList(view, catalogueId);
  return false;
}

/** The four ways into the Library. The same switch stands on all four pages. */
function librarySwitch(slot: HTMLElement, root: HTMLElement, view: LibraryScreenHost, active: LibraryHomeTab): void {
  const { nav } = view.plugin;
  deskTabs<LibraryHomeTab>(slot, root, 'Library views', [['shelves', 'Shelves'], ['all', 'All sources'], ['packs', 'Reading lists'], ['folders', 'Folders']], active, (next) => {
    if (next === active) return;
    if (next === 'folders') { void nav.openLibraryFolder([]); return; }
    if (next === 'packs') { void nav.openLibraryHome('topic-packs'); return; }
    view.homeMode = next;
    if (next === 'shelves') {
      view.accessFilter = 'all';
      if (view.screen === 'home' && hasActiveSourceFilters(view)) { void view.clearSourceSearchAndFilters(); return; }
    }
    if (view.collection !== 'sources' || view.screen !== 'home') void nav.openLibraryHome('sources');
    else view.render();
  });
}

function libraryTitle(root: HTMLElement, facts: string): void {
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Library' });
  copy.createDiv({ cls: 'sd-facts', text: facts });
}

/** The folder browser keeps everything it does; the page around it is the Library's. */
function renderDeskFolders(view: LibraryScreenHost): boolean {
  const root = deskPage(view.contentEl, 'library-folders', view.plugin.store);
  deskHead(root, [{ label: 'Library', go: () => view.plugin.nav.openLibraryHome('sources') }, { label: 'Folders' }], view, (slot) => librarySwitch(slot, root, view, 'folders'));
  libraryTitle(root, 'The same sources as folders, and the files behind them');
  view.renderFinder(root.createDiv({ cls: 'sd-folders' }));
  return true;
}

function sourceSearch(tools: HTMLElement, view: LibraryScreenHost): void {
  searchField(tools, 'Find a book, a video, an author', view.query, (value) => {
    view.query = value;
    view.screen = 'home';
    view.groupId = null;
    void view.rememberSourceBrowser().then(() => view.render());
  }, { label: 'Search learning sources', cls: 'los-library-global-search' });
}

/** Grouped by what they are, the largest group first; the side column leads to each. */
function drawKinds(
  root: HTMLElement, main: HTMLElement, side: HTMLElement, view: LibraryScreenHost, key: string, rows: readonly Classified[],
  options: { readonly fromGroupId?: string; readonly units?: ReadonlyMap<string, number> } = {},
): void {
  const kinds = new Map<MaterialTypeKey, Classified[]>();
  for (const row of rows) {
    const kind = sourceKind(row.source);
    kinds.set(kind, [...(kinds.get(kind) ?? []), row]);
  }
  const unitsOf = ({ source }: Classified) => options.units?.get(source.id) ?? 0;
  const parts = [...kinds].sort(([left, a], [right, b]) => Number(left === 'other') - Number(right === 'other') || b.length - a.length).map(([kind, found]) => {
    const { plural: words } = materialTypeDef(kind);
    const section = main.createDiv({ cls: 'sd-notes-area sd-library-kind' });
    section.createEl('h2', { cls: 'sd-heading sd-purpose-title', text: words, attr: { tabindex: '-1' } });
    const list = section.createDiv({ cls: 'sd-notes-section' });
    found.sort((left, right) => unitsOf(right) - unitsOf(left) || compareStrings(left.source.title, right.source.title));
    growingList(list, view.leaf, `${key}:${kind}`, found, ROWS_PER_KIND, (row) => sourceRow(list, view, row.source, row.access, { fromGroupId: options.fromGroupId ?? null, units: unitsOf(row), typed: true }));
    return { label: words, count: String(found.length), part: () => section };
  });
  pageIndex(root, side, 'Kinds of source', parts);
}

function drawFound(main: HTMLElement, view: LibraryScreenHost, key: string, rows: readonly Classified[], options: { readonly fromGroupId?: string; readonly units?: ReadonlyMap<string, number> } = {}): void {
  const list = main.createDiv({ cls: 'sd-notes-section' });
  const sorted = [...rows].sort((left, right) => compareStrings(left.source.title, right.source.title));
  growingList(list, view.leaf, key, sorted, RESULTS_AT_ONCE, ({ source, access }) => sourceRow(list, view, source, access, { fromGroupId: options.fromGroupId ?? null, units: options.units?.get(source.id) ?? 0 }));
}

function searchInside(side: HTMLElement, view: LibraryScreenHost): void {
  const { nav } = view.plugin;
  const available = nav.fullTextAvailable();
  sideGroup(side, 'Search inside your files', available ? () => nav.openFullTextSearch() : null)
    .createEl('p', { cls: 'sd-note', text: available ? 'Find words inside your PDFs and notes.' : 'Enable Omnisearch to search inside PDFs and notes.' });
}

function renderAllSources(root: HTMLElement, view: LibraryScreenHost, all: readonly LibraryRecordView[]): void {
  const active = view.accessFilter;
  // Each source is classified once per render, so folder checks never repeat.
  const matched = classifySourcesOnce(all, accessOptionsFor(view)).filter(({ source, access }) => matchesWords(view.query, source, access));
  const scoped = matched.filter(({ source }) => view.sourceMatchesFilters(source));
  const pool = matched.filter(({ access }) => matchesAccessFilter(access, active)).map(({ source }) => source);
  const rows = scoped.filter(({ access }) => matchesAccessFilter(access, active));
  const chosen = SOURCE_FILTER_DIMENSIONS.filter(([dimension]) => view.filters[dimension]);

  const tools = root.createDiv({ cls: 'sd-page-tools sd-library-tools' });
  sourceSearch(tools, view);
  accessChoice(tools, tallyClassifiedAccessFilters(scoped), active, (next) => { view.accessFilter = next; view.render(); });
  const facets = root.createDiv({ cls: 'sd-page-tools sd-library-facets', attr: { role: 'group', 'aria-label': 'Narrow the list' } });
  for (const [dimension, label] of SOURCE_FILTER_DIMENSIONS) {
    const words = (value: string) => view.sourceFilterLabel(dimension, value);
    const tally = [...view.sourceFilterTally(pool, dimension).entries()].sort(([left], [right]) => compareStrings(words(left), words(right)));
    if (!tally.length && !view.filters[dimension]) continue;
    const choices: Choice[] = [['', FACET_WORDS[dimension] ?? label], ...tally.map(([value, amount]): Choice => [value, `${words(value)} (${amount})`, words(value)])];
    const select = pullDown(facets, `Filter by ${label}`, choices, view.filters[dimension], (value) => { void view.setSourceFilter(dimension, value); });
    select.addClass('los-library-facet-select');
    select.setAttr('data-facet', dimension);
  }
  const clear = () => { view.accessFilter = 'all'; void view.clearSourceSearchAndFilters(); };
  if (active !== 'all' || chosen.length) textLink(facets, 'Clear all', clear);

  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main sd-notes-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-mat-side' });
  if (!all.length) empty(main, 'No sources yet', 'What you study from appears here once it is recorded.');
  else if (!rows.length) {
    const relax = active !== 'all' && scoped.length > 0;
    empty(main, view.query.trim() ? `No source matches “${view.query.trim()}”` : 'No source fits these choices', 'Fewer words or fewer choices show more.',
      relax ? `Show all ${plural(scoped.length, 'source')}` : chosen.length || active !== 'all' ? 'Clear all choices' : 'Clear the search',
      () => { if (relax) { view.accessFilter = 'all'; view.render(); } else clear(); });
  } else {
    if (hasActiveSourceFilters(view)) main.createDiv({ cls: 'los-library-result-summary sd-facts sd-inset', text: `${rows.length} of ${plural(all.length, 'source')}`, attr: { role: 'status' } });
    if (view.query.trim()) drawFound(main, view, `library-search:${view.query}`, rows);
    else drawKinds(root, main, side, view, 'library-all', rows);
  }
  searchInside(side, view);
}

/** Row length distinguishes collection sizes. The number beside the title is exact. */
function shelfBooks(parent: HTMLElement, groupId: string, total: number): void {
  const count = Math.min(total, 24, Math.round(2.05 * total ** 0.45));
  const board = parent.createDiv({
    cls: `sd-shelf-board${count < 10 && count > 1 ? ' is-short' : ''}`,
    attr: { 'aria-hidden': 'true', 'data-cover': shelfCover(groupId) },
  });
  for (let index = 0; index < count; index += 1) board.createSpan({ cls: 'sd-shelf-spine' });
}

function renderShelves(main: HTMLElement, view: LibraryScreenHost, sources: readonly LibraryRecordView[]): void {
  const { store, nav } = view.plugin;
  const tools = main.createDiv({ cls: 'sd-page-tools' });
  sourceSearch(tools, view);
  accessChoice(tools, tallyClassifiedAccessFilters(classifySourcesOnce(sources, accessOptionsFor(view))), 'all', (next) => {
    view.accessFilter = next;
    view.homeMode = 'all';
    view.render();
  });
  const groups = store.thematicGroups();
  if (!groups.length) main.createEl('p', { cls: 'sd-note sd-inset', text: 'No shelves yet. All sources and Folders show what is there.' });
  const grid = main.createDiv({ cls: 'sd-shelf-grid' });
  for (const group of groups) {
    const groupId = asString(group.id) ?? '';
    const total = groupId ? store.sourcesForGroup(groupId).length : 0;
    const card = grid.createEl('button', { cls: 'sd-shelf-card is-clickable', attr: { type: 'button', 'aria-label': `Open shelf: ${asLabel(group)} (${plural(total, 'source')})` } });
    shelfBooks(card, groupId, total);
    const line = card.createDiv({ cls: 'sd-shelf-label' });
    line.createSpan({ cls: 'sd-row-title', text: asLabel(group) });
    line.createSpan({ cls: 'sd-row-facts', text: String(total) });
    const about = asString(group.description)?.trim();
    if (about) card.createEl('p', { cls: 'sd-note', text: projectedExcerpt(about, 240) });
    card.addEventListener('click', () => { if (groupId) void nav.openLibraryGroup('sources', groupId); });
  }
  const packs = readLibraryRecords(store.topicPacks());
  if (packs.length) {
    const section = main.createDiv({ cls: 'sd-notes-section sd-library-lists' });
    deskHeading(section, 'Reading lists', () => nav.openLibraryHome('topic-packs'));
    for (const pack of packs.slice(0, 3)) readingListRow(section, view, pack);
  }
}

function renderLibraryHome(view: LibraryScreenHost): void {
  const { store, nav } = view.plugin;
  const root = deskPage(view.contentEl, 'library', store);
  const sources = readLibraryRecords(store.sources());
  const active: LibraryHomeTab = view.collection === 'topic-packs' ? 'packs' : hasActiveSourceFilters(view) ? 'all' : view.homeMode;
  deskHead(root, [{ label: 'Library' }], view, (slot) => librarySwitch(slot, root, view, active));
  const shelves = store.thematicGroups().length;
  libraryTitle(root, active === 'packs'
    ? `${plural(store.topicPacks().length + store.catalogues().length, 'reading list')}: which sources to read, in order`
    : `${plural(sources.length, 'source')} on ${shelves === 1 ? '1 shelf' : `${shelves} shelves`}`);
  if (active === 'all') { renderAllSources(root, view, sources); return; }

  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: `sd-plan-main ${active === 'packs' ? 'sd-library-list-main' : 'sd-library-shelves'}` });
  const side = layout.createDiv({ cls: 'sd-side' });
  if (active === 'packs') renderReadingLists(main, view);
  else renderShelves(main, view, sources);

  const used = sources.map((source) => ({ source, units: lecturesOf(view, source) })).filter(({ units }) => units)
    .sort((left, right) => right.units - left.units || compareStrings(left.source.title, right.source.title));
  if (used.length) {
    const group = sideGroup(side, 'Used most in your lectures');
    for (const { source, units } of used.slice(0, 5)) {
      const row = sideRow(group, source.title, () => nav.openSourceDetail(source.id), { under: `In ${plural(units, 'lecture')}` });
      peek(row, () => ({ title: source.title, text: source.summary || source.purpose || source.authors.join(', ') }));
    }
  }
  searchInside(side, view);
}

function renderLibraryShelf(view: LibraryScreenHost, groupId: string): boolean {
  const { plugin: { store, nav }, leaf } = view;
  const group = store.get(groupId);
  if (!group) return false;
  const sources = readLibraryRecords(store.sourcesForGroup(groupId));
  const classified = classifySourcesOnce(sources, accessOptionsFor(view));
  const units = new Map(sources.map((source) => [source.id, lecturesOf(view, source)]));
  const known = shelfStates.get(leaf) ?? new Map<string, ShelfState>();
  shelfStates.set(leaf, known);
  const state = known.get(groupId) ?? { query: view.query || '', access: 'all', inUnitOnly: false };
  known.set(groupId, state);

  const root = deskPage(view.contentEl, 'library-shelf', store);
  deskHead(root, [{ label: 'Library', go: () => nav.openLibraryHome('sources') }, { label: asLabel(group) }], view);
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: asLabel(group) });
  const facts = copy.createDiv({ cls: 'sd-facts', attr: { role: 'status' } });
  const tools = root.createDiv({ cls: 'sd-page-tools' });
  const input = searchField(tools, 'Search this shelf', state.query, (value) => { state.query = value; draw(); });
  const choices = tools.createDiv({ cls: 'sd-library-choices' });
  const layout = root.createDiv({ cls: 'sd-plan-layout' });

  const draw = () => {
    const before = classified.filter(({ source, access }) => (!state.inUnitOnly || (units.get(source.id) ?? 0) > 0) && matchesWords(state.query, source, access));
    const rows = before.filter(({ access }) => matchesAccessFilter(access, state.access));
    facts.setText(rows.length === sources.length ? plural(sources.length, 'source') : `${rows.length} of ${plural(sources.length, 'source')}`);
    choices.empty();
    accessChoice(choices, tallyClassifiedAccessFilters(before), state.access, (next) => { state.access = next; draw(); });
    pullDown(choices, 'Used in lectures', [['', 'All of them'], ['used', 'In my lectures']], state.inUnitOnly ? 'used' : '', (value) => { state.inUnitOnly = value === 'used'; draw(); });
    if (state.access !== 'all' || state.inUnitOnly || state.query.trim()) {
      textLink(choices, 'Clear all', () => { Object.assign(state, { query: '', access: 'all', inUnitOnly: false }); input.value = ''; draw(); });
    }
    layout.empty();
    const main = layout.createDiv({ cls: 'sd-plan-main sd-notes-main' });
    const side = layout.createDiv({ cls: 'sd-side sd-mat-side' });
    if (!rows.length) main.createEl('p', { cls: 'sd-note sd-inset', text: sources.length ? 'Nothing on this shelf fits.' : 'This shelf is still empty.' });
    else if (state.query.trim()) drawFound(main, view, `shelf:${groupId}:${state.query}`, rows, { fromGroupId: groupId, units });
    else drawKinds(root, main, side, view, `shelf:${groupId}`, rows, { fromGroupId: groupId, units });
    const others = store.thematicGroups().filter((other) => asString(other.id) && asString(other.id) !== groupId);
    if (others.length) {
      const list = sideGroup(side, 'Other shelves');
      for (const other of others) {
        const id = asString(other.id) ?? '';
        sideRow(list, asLabel(other), () => nav.openLibraryGroup('sources', id), { fact: String(store.sourcesForGroup(id).length) });
      }
    }
  };
  draw();
  return true;
}
