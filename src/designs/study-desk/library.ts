import { button, disclosure, empty, icon, plural, projectedExcerpt } from '../../components';
import {
  classifySourceAccess,
  classifySourcesOnce,
  LIBRARY_ACCESS_FILTERS,
  matchesAccessFilter,
  tallyClassifiedAccessFilters,
  type LibraryAccessFilter,
  type SourceAccess,
} from '../../features/library/access';
import {
  readLibraryRecord,
  readLibraryRecords,
  readRelatedRecords,
  SOURCE_FILTER_DIMENSIONS,
  type LibraryRecordView,
} from '../../features/library/model';
import { asLabel, asString } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { LibraryScreenHost } from '../screens';
import { chevron, deskHead, deskHeading, deskPage, deskRow, deskTabs, moduleName, sideGroup, sideRow, textLink } from './parts';
import { shelfCover } from '../../features/module/labels';
import { peek } from './peek';

type LibraryHomeTab = 'shelves' | 'all' | 'packs' | 'folders';
const shelfFilterByLeaf = new WeakMap<
  object,
  { query: string; access: LibraryAccessFilter; inUnitOnly: boolean; type: string }
>();

function hasActiveSourceFilters(view: LibraryScreenHost): boolean {
  const f = view.filters;
  return Boolean(view.query.trim() || view.accessFilter !== 'all' || f.domain || f.topic || f.purpose || f.form || f.use);
}

function accessOptionsFor(view: LibraryScreenHost) {
  return { isDirectory: (path: string) => view.plugin.isMaterialFolder(path) };
}

function renderSourceRowWithActions(
  sheet: HTMLElement,
  view: LibraryScreenHost,
  source: LibraryRecordView,
  access: SourceAccess,
  options: {
    readonly fromGroupId?: string | null;
    readonly units?: number;
  } = {},
): void {
  const { plugin } = view;
  const { nav } = plugin;
  const wrap = sheet.createDiv({
    cls: 'sd-library-source-row',
    attr: {
      'data-record-id': source.id,
      'data-access': access.badges.join('|'),
    },
  });

  const byline = [
    source.authors.join(', ') || source.organization,
    source.year,
    source.sourceType ? source.sourceType.replaceAll('-', ' ') : '',
    options.units ? plural(options.units, 'lecture') : '',
  ].filter(Boolean).join(' · ');

  const openDetail = () => {
    view.selectedElementId = source.id;
    void nav.openSourceDetail(
      source.id,
      options.fromGroupId ?? view.groupId,
      view.query,
      view.facet,
      { ...view.filters },
    );
  };

  const mainBtn = deskRow(wrap, 'sd-source-row sd-library-source-main', `Open source: ${source.title}`, openDetail);
  mainBtn.setAttr('data-record-id', source.id);
  peek(mainBtn, () => ({ title: source.title, text: source.summary || source.purpose || byline,
    facts: [['Access', access.badges.join(', ')]] }));
  const rowCopy = mainBtn.createSpan({ cls: 'sd-row-copy' });
  rowCopy.createSpan({ cls: 'sd-unit-title', text: source.title });
  if (byline) rowCopy.createSpan({ cls: 'sd-row-facts', text: byline });

  const badgeRow = rowCopy.createSpan({ cls: 'sd-library-access-badges' });
  for (const badge of access.badges) {
    const isWarn = badge === 'Local copy missing' || badge === 'Local availability unknown';
    badgeRow.createSpan({
      cls: `sd-chip sd-library-access-badge${access.isRecordOnly ? ' is-record-only' : ''}${isWarn ? ' is-warning' : ''}`,
      text: badge,
    });
  }

  const actionsWrap = wrap.createDiv({ cls: 'sd-library-row-actions' });
  for (const action of access.actions) {
    const btn = button(
      actionsWrap,
      action.label,
      () => {
        if (action.kind === 'local') {
          plugin.openMaterialPath(action.target);
        } else {
          plugin.openResource({ url: action.target });
        }
      },
      'quiet',
    );
    btn.addClass('sd-library-dest-action');
    btn.setAttr('aria-label', action.ariaLabel);
    btn.setAttr('data-access-action', action.kind);
  }
  chevron(mainBtn);
}

function renderAccessFilterBar(
  parent: HTMLElement,
  counts: ReadonlyMap<LibraryAccessFilter, number>,
  active: LibraryAccessFilter,
  onSelect: (next: LibraryAccessFilter) => void,
): void {
  const wrap = parent.createDiv({
    cls: 'sd-library-access-bar',
    attr: { role: 'group', 'aria-label': 'Filter by how it opens' },
  });
  for (const [id, label] of LIBRARY_ACCESS_FILTERS) {
    const count = counts.get(id) ?? 0;
    const isActive = active === id;
    const pill = button(
      wrap,
      `${label} · ${count}`,
      () => onSelect(id),
      isActive ? 'cta' : 'quiet',
    );
    pill.addClass('sd-library-access-pill');
    if (isActive) pill.addClass('is-active');
    pill.setAttrs({
      'aria-pressed': String(isActive),
      'data-access-filter': id,
      'data-los-tab': id,
    });
  }
}

/**
 * Study Desk Library (Figma E1 Shelves, V4-C All sources access filters, E2 Faceted shelf, E3 Source detail).
 * Keeps the Finder (`library-folder`) and all semantic facet/pack/catalogue
 * capabilities reachable without inventing any academic metadata.
 */
export function renderDeskLibrary(view: LibraryScreenHost): boolean {
  if (view.screen === 'home') {
    renderLibraryHome(view);
    return true;
  }
  if (view.screen === 'group' && view.collection === 'sources' && view.groupId) {
    return renderLibraryShelf(view, view.groupId);
  }
  if (view.screen === 'source-detail' && view.resourceId) {
    return renderLibrarySourceDetail(view, view.resourceId);
  }
  return false;
}

function sourceSearch(toolbar: HTMLElement, view: LibraryScreenHost): void {
  const searchField = toolbar.createEl('label', { cls: 'sd-search sd-library-search' });
  icon(searchField.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const input = searchField.createEl('input', {
    cls: 'sd-search-input los-library-global-search',
    attr: {
      type: 'search',
      placeholder: 'Find a book, a video, an author',
      'aria-label': 'Search learning sources',
    },
  });
  input.value = view.query;
  input.addEventListener('input', async () => {
    view.query = input.value;
    view.screen = 'home';
    view.groupId = null;
    await view.rememberSourceBrowser();
    view.render();
  });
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

function renderAllSourcesBody(
  root: HTMLElement,
  view: LibraryScreenHost,
  all: readonly LibraryRecordView[],
): void {
  const { plugin: { nav } } = view;
  const accessOpts = accessOptionsFor(view);
  const currentAccess = view.accessFilter;
  const body = root.createDiv({ cls: 'sd-library-all' });

  // Search bar + Full text / OCR
  const toolbar = body.createDiv({ cls: 'sd-library-toolbar' });
  sourceSearch(toolbar, view);

  if (nav.fullTextAvailable()) {
    const ocr = button(toolbar, 'Full text / OCR', () => nav.openFullTextSearch(), 'quiet');
    ocr.setAttr('aria-label', 'Search full text and OCR content');
  }

  // L3: classify each source ONCE per render so host folder checks never repeat.
  const classifiedAll = classifySourcesOnce(all, accessOpts);

  // Faceted + search candidates before access filter so pill counts reflect the current scope.
  const words = foldCase(view.query.trim()).split(/\s+/).filter(Boolean);
  const matchesQuery = (source: LibraryRecordView, access: SourceAccess): boolean => {
    if (!words.length) return true;
    const hay = foldCase([
      source.id,
      source.title,
      source.summary,
      source.purpose,
      source.organization,
      source.sourceType,
      ...source.aliases,
      ...source.authors,
      ...access.searchTerms,
    ].filter(Boolean).join(' '));
    return words.every((word) => hay.includes(word));
  };

  const queryMatched = classifiedAll.filter(({ source, access }) => matchesQuery(source, access));
  const scopedBeforeAccess = queryMatched.filter(({ source }) => view.sourceMatchesFilters(source));

  // Quick-access filter bar ("What can I open right now?", Figma V4-C)
  const accessCounts = tallyClassifiedAccessFilters(scopedBeforeAccess);
  renderAccessFilterBar(body, accessCounts, currentAccess, (next) => {
    view.accessFilter = next;
    view.render();
  });

  // Peer facet selects (Domain, Topic, Purpose, Form, Current use)
  const facets = body.createDiv({
    cls: 'los-library-peer-facets sd-library-peer-facets',
    attr: { 'aria-label': 'Learning Source facets' },
  });
  // Tally each peer facet against sources matching the current access pill & query.
  const accessPool = queryMatched
    .filter(({ access }) => matchesAccessFilter(access, currentAccess))
    .map(({ source }) => source);
  for (const [dimension, label] of SOURCE_FILTER_DIMENSIONS) {
    const control = facets.createDiv({ cls: 'los-library-peer-facet' });
    control.createEl('label', { cls: 'los-library-facet-label', text: label });
    const select = control.createEl('select', {
      cls: 'los-library-facet-select',
      attr: { 'data-facet': dimension, 'aria-label': `Filter by ${label}` },
    });
    const tally = view.sourceFilterTally(accessPool, dimension);
    select.createEl('option', {
      text: `All ${foldCase(label)}`,
      attr: { value: '' },
    });
    const ordered = [...tally.entries()].sort((left, right) =>
      compareStrings(view.sourceFilterLabel(dimension, left[0]), view.sourceFilterLabel(dimension, right[0])));
    for (const [value, count] of ordered) {
      select.createEl('option', {
        text: `${view.sourceFilterLabel(dimension, value)} (${count})`,
        attr: { value },
      });
    }
    select.value = view.filters[dimension];
    select.addEventListener('change', () => {
      void view.setSourceFilter(dimension, select.value);
    });
  }

  // Active filter chips + single Clear all
  const activeFacets = SOURCE_FILTER_DIMENSIONS.filter(([dim]) => Boolean(view.filters[dim]));
  if (currentAccess !== 'all' || activeFacets.length) {
    const activeWrap = body.createDiv({
      cls: 'los-library-active-filters',
      attr: { 'aria-label': 'Active Library filters' },
    });
    if (currentAccess !== 'all') {
      const label = LIBRARY_ACCESS_FILTERS.find(([id]) => id === currentAccess)?.[1] ?? currentAccess;
      const chip = button(activeWrap, `Access: ${label} ×`, () => {
        view.accessFilter = 'all';
        view.render();
      }, 'quiet');
      chip.addClass('los-library-filter-chip');
    }
    for (const [dimension, label] of activeFacets) {
      const value = view.filters[dimension];
      const chip = button(
        activeWrap,
        `${label}: ${view.sourceFilterLabel(dimension, value)} ×`,
        () => void view.setSourceFilter(dimension, ''),
        'quiet',
      );
      chip.addClass('los-library-filter-chip');
    }
    button(activeWrap, 'Clear all', () => {
      view.accessFilter = 'all';
      void view.clearSourceSearchAndFilters();
    }, 'quiet');
  }

  const rows = scopedBeforeAccess
    .filter(({ access }) => matchesAccessFilter(access, currentAccess))
    .sort((left, right) => compareStrings(left.source.title, right.source.title));

  body.createDiv({
    cls: 'los-library-result-summary sd-facts',
    text: `${rows.length} of ${plural(all.length, 'source')}`,
  });

  if (!all.length) {
    empty(body, 'No Learning Sources', 'The Core projection currently contains no source records.');
    return;
  }

  if (!rows.length) {
    const canRelaxAccess = currentAccess !== 'all' && scopedBeforeAccess.length > 0;
    const onlyQuery = currentAccess === 'all' && !activeFacets.length && Boolean(view.query.trim());
    const resetLabel = canRelaxAccess
      ? `Show all access types (${plural(scopedBeforeAccess.length, 'source')})`
      : onlyQuery
        ? 'Clear search'
        : 'Clear all filters';
    empty(
      body,
      'No matching sources',
      'No source matches the current access, facet, and search combination.',
      resetLabel,
      () => {
        view.accessFilter = 'all';
        if (canRelaxAccess) {
          view.render();
        } else {
          void view.clearSourceSearchAndFilters();
        }
      },
    );
    return;
  }

  const sheet = body.createDiv({ cls: 'sd-sheet sd-library-source-sheet' });
  for (const { source, access } of rows) {
    renderSourceRowWithActions(sheet, view, source, access);
  }
}

function renderLibraryHome(view: LibraryScreenHost): void {
  const { plugin: { store, nav } } = view;
  const root = deskPage(view.contentEl, 'library', store);

  const sources = readLibraryRecords(store.sources());
  const groups = store.thematicGroups();
  const packs = readLibraryRecords(store.topicPacks());

  const defaultMode: 'shelves' | 'all' = hasActiveSourceFilters(view) ? 'all' : view.homeMode;
  const activeTab: LibraryHomeTab = view.collection === 'topic-packs' ? 'packs' : defaultMode;

  deskHead(root, [{ label: 'Library' }], view, (slot) => deskTabs<LibraryHomeTab>(
    slot, root,
    'Library views',
    [
      ['shelves', 'Shelves'],
      ['all', 'All sources'],
      ['packs', 'Packs'],
      ['folders', 'Folders'],
    ],
    activeTab,
    (next) => {
      if (next === 'folders') {
        void nav.openLibraryFolder([]);
      } else if (next === 'packs') {
        void nav.openLibraryHome('topic-packs');
      } else {
        view.homeMode = next;
        if (next === 'shelves') {
          view.accessFilter = 'all';
          if (hasActiveSourceFilters(view)) {
            void view.clearSourceSearchAndFilters();
            return;
          }
        }
        if (view.collection !== 'sources') {
          void nav.openLibraryHome('sources');
        } else {
          view.render();
        }
      }
    },
  ));

  const head = root.createDiv({ cls: 'sd-title-row' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Library' });
  copy.createDiv({
    cls: 'sd-facts',
    text: activeTab === 'packs' ? plural(packs.length, 'curated pack')
      : `${plural(sources.length, 'source')} on ${plural(groups.length, 'shelf').replace(/shelfs$/, 'shelves')}`,
  });

  // Unified Study Desk All-sources browser — eliminates the duplicate Library header & tabs (§03).
  if (activeTab === 'all') {
    renderAllSourcesBody(root, view, sources);
    return;
  }

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-library-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-library-side' });

  if (activeTab === 'packs') {
    main.createEl('h2', { cls: 'sd-heading', text: 'Curated packs' });
    if (!packs.length) {
      main.createEl('p', { cls: 'sd-quiet', text: 'No curated packs are projected yet.' });
    } else {
      const sheet = main.createDiv({ cls: 'sd-sheet' });
      for (const pack of packs) {
        const row = deskRow(sheet, 'sd-source-row', `Open curated pack: ${pack.title}`, () => nav.openTopicPackDetail(pack.id));
        const rowCopy = row.createSpan({ cls: 'sd-row-copy' });
        rowCopy.createSpan({ cls: 'sd-unit-title', text: pack.title });
        if (pack.summary) rowCopy.createSpan({ cls: 'sd-row-facts', text: projectedExcerpt(pack.summary, 180) });
        row.createSpan({ cls: 'sd-row-next', text: plural(pack.entries.length, 'source') });
        chevron(row);
      }
    }
  } else {
    const toolbar = main.createDiv({ cls: 'sd-library-toolbar sd-shelf-tools' });
    sourceSearch(toolbar, view);
    const accessCounts = tallyClassifiedAccessFilters(classifySourcesOnce(sources, accessOptionsFor(view)));
    const quickBar = toolbar.createEl('details', { cls: 'sd-library-quick-access' });
    quickBar.createEl('summary', { cls: 'los-btn', text: 'Any kind' });
    quickBar.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        quickBar.open = false;
        quickBar.querySelector('summary')?.focus();
      }
    });
    quickBar.addEventListener('focusout', (event) => {
      if (!quickBar.contains(event.relatedTarget as Node | null)) quickBar.open = false;
    });
    renderAccessFilterBar(quickBar, accessCounts, 'all', (next) => {
      view.accessFilter = next;
      view.homeMode = 'all';
      view.render();
    });

    if (groups.length) {
      const grid = main.createDiv({ cls: 'sd-shelf-grid' });
      groups.forEach((group) => {
        const groupId = asString(group.id) ?? '';
        const groupSources = groupId ? store.sourcesForGroup(groupId) : [];
        const card = grid.createEl('button', {
          cls: 'sd-shelf-card is-clickable',
          attr: { type: 'button', 'aria-label': `Open shelf: ${asLabel(group)} (${plural(groupSources.length, 'source')})` },
        });
        shelfBooks(card, groupId, groupSources.length);
        const line = card.createDiv({ cls: 'sd-shelf-label' });
        line.createSpan({ cls: 'sd-row-title', text: asLabel(group) });
        line.createSpan({ cls: 'sd-row-facts', text: String(groupSources.length) });
        if (typeof group.description === 'string' && group.description.trim()) {
          card.createEl('p', { cls: 'sd-note', text: projectedExcerpt(group.description, 140) });
        }
        card.addEventListener('click', () => {
          if (groupId) void nav.openLibraryGroup('sources', groupId);
        });
      });
    } else {
      main.createEl('p', { cls: 'sd-quiet', text: 'No shelves are projected yet. Switch to All sources or Folders to browse.' });
    }

    if (packs.length) {
      const sheet = main.createDiv({ cls: 'sd-curated-packs' });
      deskHeading(sheet, 'Curated packs', () => nav.openLibraryHome('topic-packs'));
      for (const pack of packs.slice(0, 3)) {
        const row = deskRow(sheet, 'sd-source-row', `Open curated pack: ${pack.title}`, () => nav.openTopicPackDetail(pack.id));
        const rowCopy = row.createSpan({ cls: 'sd-row-copy' });
        rowCopy.createSpan({ cls: 'sd-unit-title', text: pack.title });
        if (pack.summary) rowCopy.createSpan({ cls: 'sd-row-facts', text: projectedExcerpt(pack.summary, 140) });
        row.createSpan({ cls: 'sd-row-next', text: plural(pack.entries.length, 'source') });
        chevron(row);
      }
    }
  }

  // Right sidebar: Used most in your lectures, Search inside files, Browse by folder.
  const usage = sources
    .map((source) => {
      const units = readRelatedRecords(store.related(source.id)).filter((rel) => rel.type === 'unit').length;
      return { source, units };
    })
    .filter((entry) => entry.units > 0)
    .sort((a, b) => b.units - a.units || compareStrings(a.source.title, b.source.title));
  if (usage.length) {
    const usedGroup = sideGroup(side, 'Used most in your lectures');
    for (const { source, units } of usage.slice(0, 5)) {
      const row = sideRow(usedGroup, source.title, () => nav.openSourceDetail(source.id), { under: `In ${plural(units, 'lecture')}` });
      peek(row, () => ({ title: source.title, text: source.summary || source.purpose || source.authors.join(', ') }));
    }
  }

  const available = nav.fullTextAvailable();
  const fullText = sideGroup(side, 'Search inside your files', available ? () => nav.openFullTextSearch() : null);
  fullText.createEl('p', { cls: 'sd-note', text: available
    ? 'Find words inside your PDFs and notes.'
    : 'Enable Omnisearch to search inside PDFs and notes.' });
}

function renderLibraryShelf(view: LibraryScreenHost, groupId: string): boolean {
  const { plugin: { store, nav }, leaf } = view;
  const group = store.get(groupId);
  if (!group) return false;

  const accessOpts = accessOptionsFor(view);
  const allSources = readLibraryRecords(store.sourcesForGroup(groupId))
    .sort((a, b) => compareStrings(a.title, b.title));
  // L3: classify shelf sources once per render.
  const classifiedShelf = classifySourcesOnce(allSources, accessOpts);
  const usedUnitCount = new Map<string, number>();
  for (const source of allSources) {
    usedUnitCount.set(
      source.id,
      readRelatedRecords(store.related(source.id)).filter((rel) => rel.type === 'unit').length,
    );
  }

  let state = shelfFilterByLeaf.get(leaf);
  if (!state) {
    state = { query: view.query || '', access: 'all', inUnitOnly: false, type: '' };
    shelfFilterByLeaf.set(leaf, state);
  }
  const currentState = state;

  const root = deskPage(view.contentEl, 'library-shelf', store);
  deskHead(root, [
    { label: 'Library', go: () => nav.openLibraryHome('sources') },
    { label: asLabel(group) },
  ], view);

  const head = root.createDiv({ cls: 'sd-title-row' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: asLabel(group) });
  const facts = copy.createDiv({ cls: 'sd-facts' });
  const searchField = head.createEl('label', { cls: 'sd-search' });
  icon(searchField.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const input = searchField.createEl('input', {
    cls: 'sd-search-input',
    attr: { type: 'search', placeholder: 'Filter this shelf…', 'aria-label': 'Filter this shelf' },
  });
  input.value = currentState.query;

  const accessHost = root.createDiv({ cls: 'sd-library-shelf-access' });
  const controls = root.createDiv({ cls: 'sd-title-tools' });
  const layout = root.createDiv({ cls: 'sd-plan-layout sd-library-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-library-side' });

  const types = [...new Set(allSources.map((s) => s.sourceType).filter(Boolean))].sort(compareStrings);
  const typeCounts = new Map<string, number>();
  for (const s of allSources) {
    const key = s.sourceType || 'other';
    typeCounts.set(key, (typeCounts.get(key) ?? 0) + 1);
  }

  const matchesNonAccess = (source: LibraryRecordView, access: SourceAccess): boolean => {
    if (currentState.inUnitOnly && !(usedUnitCount.get(source.id) ?? 0)) return false;
    if (currentState.type && source.sourceType !== currentState.type) return false;
    const needle = foldCase(currentState.query.trim());
    if (!needle) return true;
    const hay = foldCase([
      source.title,
      ...source.authors,
      source.organization,
      source.sourceType,
      source.summary,
      ...access.searchTerms,
    ].join(' '));
    return hay.includes(needle);
  };

  const drawControls = () => {
    accessHost.empty();
    const preAccess = classifiedShelf.filter(({ source, access }) => matchesNonAccess(source, access));
    const counts = tallyClassifiedAccessFilters(preAccess);
    renderAccessFilterBar(accessHost, counts, currentState.access, (next) => {
      currentState.access = next;
      drawList();
      drawControls();
    });

    controls.empty();
    const inUnitToggle = button(
      controls,
      'Used in lectures',
      () => {
        currentState.inUnitOnly = !currentState.inUnitOnly;
        drawList();
        drawControls();
      },
      currentState.inUnitOnly ? 'cta' : 'quiet',
    );
    inUnitToggle.setAttr('aria-pressed', String(currentState.inUnitOnly));

    if (types.length > 1) {
      const sel = controls.createEl('select', {
        cls: 'sd-compact-stage-select',
        attr: { 'aria-label': 'Filter by source type' },
      });
      sel.createEl('option', { text: 'All types', attr: { value: '' } });
      for (const t of types) {
        const opt = sel.createEl('option', { text: t.replaceAll('-', ' '), attr: { value: t } });
        if (currentState.type === t) opt.selected = true;
      }
      sel.addEventListener('change', () => {
        currentState.type = sel.value;
        drawList();
        drawControls();
      });
    }
    if (currentState.access !== 'all' || currentState.inUnitOnly || currentState.type || currentState.query.trim()) {
      textLink(controls, 'Clear all', () => {
        currentState.access = 'all';
        currentState.inUnitOnly = false;
        currentState.type = '';
        currentState.query = '';
        input.value = '';
        drawList();
        drawControls();
      });
    }
  };

  const drawList = () => {
    main.empty();
    const filtered = classifiedShelf
      .filter(({ source, access }) => matchesNonAccess(source, access) && matchesAccessFilter(access, currentState.access));
    facts.setText(`${filtered.length} of ${plural(allSources.length, 'source')} on this shelf`);
    if (!filtered.length) {
      main.createEl('p', { cls: 'sd-quiet', text: 'No sources on this shelf match these filters.' });
      return;
    }
    const sheet = main.createDiv({ cls: 'sd-sheet sd-library-source-sheet' });
    for (const { source, access } of filtered) {
      renderSourceRowWithActions(sheet, view, source, access, {
        fromGroupId: groupId,
        units: usedUnitCount.get(source.id) ?? 0,
      });
    }
  };

  const breakdown = sideGroup(side, 'On this shelf');
  for (const [type, count] of [...typeCounts.entries()].sort((a, b) => b[1] - a[1])) {
    breakdown.createDiv({ cls: 'sd-row-facts', text: `${type.replaceAll('-', ' ')} · ${count}` });
  }
  const otherShelves = store.thematicGroups().filter((row) => asString(row.id) !== groupId);
  if (otherShelves.length) {
    const others = sideGroup(side, 'Other shelves');
    for (const other of otherShelves.slice(0, 6)) {
      const otherId = asString(other.id);
      if (otherId) textLink(others, asLabel(other), () => nav.openLibraryGroup('sources', otherId));
    }
  }

  input.addEventListener('input', () => {
    currentState.query = input.value;
    drawList();
    drawControls();
  });
  drawControls();
  drawList();
  return true;
}

function renderLibrarySourceDetail(view: LibraryScreenHost, resourceId: string): boolean {
  const { plugin } = view;
  const { store, nav } = plugin;
  const raw = store.get(resourceId);
  const record = readLibraryRecord(raw);
  if (!record) return false;

  const access = classifySourceAccess(record, accessOptionsFor(view));
  const fromGroup = view.groupId ? store.get(view.groupId) : null;
  const root = deskPage(view.contentEl, 'source-detail', store);
  const actions = deskHead(root, [
    { label: 'Library', go: () => nav.openLibraryHome('sources') },
    ...(fromGroup && view.groupId
      ? [{ label: asLabel(fromGroup), go: () => nav.openLibraryGroup('sources', view.groupId!) }]
      : []),
    { label: record.title },
  ], view);

  access.actions.forEach((action, index) => {
    const btn = button(
      actions,
      action.label,
      () => {
        if (action.kind === 'local') plugin.openMaterialPath(action.target);
        else plugin.openResource({ url: action.target });
      },
      index === 0 ? 'cta' : 'quiet',
    );
    btn.setAttr('data-access-action', action.kind);
  });
  if (record.path) {
    button(actions, 'Open authored file', () => plugin.openAuthoredPath(record.path!), 'quiet');
  }

  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: record.title });
  const byline = [
    record.authors.join(', ') || record.organization,
    record.year,
    record.sourceType ? record.sourceType.replaceAll('-', ' ') : '',
    ...access.badges,
  ].filter(Boolean).join(' · ');
  if (byline) copy.createDiv({ cls: 'sd-facts', text: byline });

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-library-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-library-side' });

  if (record.summary) {
    main.createEl('p', { cls: 'sd-reading', text: projectedExcerpt(record.summary, 600) });
  }

  // Where you use it: related units grouped by module.
  const related = readRelatedRecords(store.related(record.id));
  const units = related.filter((rel) => rel.type === 'unit');
  const byModule = new Map<string, LibraryRecordView[]>();
  for (const unit of units) {
    const modId = asString(unit.record.module_id) ?? '__other__';
    const list = byModule.get(modId) ?? [];
    list.push(unit);
    byModule.set(modId, list);
  }
  main.createEl('h2', { cls: 'sd-heading', text: 'Where you use it' });
  if (byModule.size) {
    for (const [modId, modUnits] of byModule.entries()) {
      const mod = modId !== '__other__' ? store.get(modId) : null;
      const sheet = main.createDiv({ cls: 'sd-sheet' });
      if (mod) {
        const modHead = sheet.createDiv({ cls: 'sd-group-head sd-source-use-head' });
        textLink(modHead, moduleName(mod), () => nav.openModule(modId));
      }
      for (const unit of modUnits) {
        const row = deskRow(sheet, 'sd-source-row', `Open lecture: ${unit.title}`, () => nav.openUnit(unit.id));
        const rowCopy = row.createSpan({ cls: 'sd-row-copy' });
        rowCopy.createSpan({ cls: 'sd-unit-title', text: unit.title });
        chevron(row);
      }
    }
  } else {
    main.createEl('p', { cls: 'sd-quiet', text: 'Not placed on any lecture stage yet.' });
  }

  // Contextual evaluation ("Your verdict"), strictly from recorded schema fields.
  if (record.evaluations.length) {
    main.createEl('h2', { cls: 'sd-heading', text: 'Your verdict' });
    for (const evaluation of record.evaluations) {
      const card = main.createDiv({ cls: 'sd-card sd-verdict-card' });
      const tags = [...evaluation.roles, ...(evaluation.level ? [evaluation.level] : [])];
      if (tags.length) {
        const chipRow = card.createDiv({ cls: 'sd-concept-chips' });
        for (const tag of tags) chipRow.createSpan({ cls: 'sd-chip', text: tag.replaceAll('-', ' ') });
      }
      if (evaluation.strengths.length) {
        card.createDiv({ cls: 'sd-eyebrow', text: 'Strengths' });
        for (const item of evaluation.strengths) card.createEl('p', { cls: 'sd-note', text: item });
      }
      if (evaluation.weaknesses.length) {
        card.createDiv({ cls: 'sd-eyebrow', text: 'Weaknesses' });
        for (const item of evaluation.weaknesses) card.createEl('p', { cls: 'sd-note', text: item });
      }
      if (evaluation.usefulSections.length) {
        card.createDiv({ cls: 'sd-eyebrow', text: 'Useful sections' });
        for (const item of evaluation.usefulSections) {
          card.createEl('p', {
            cls: 'sd-note',
            text: item.note ? `${item.section} — ${item.note}` : item.section,
          });
        }
      }
    }
  }

  view.renderAttachments(main, record);
  view.renderRelated(main, record);

  // Right sidebar: Where it is, Shelves, Technical details.
  const where = sideGroup(side, 'Where it is');
  if (record.materialPath) {
    const localNote = access.hasLocal
      ? `${access.localLabel ?? 'Local copy'}: ${record.materialPath}`
      : access.localUnknown
        ? `Recorded local path (availability unknown): ${record.materialPath}`
        : `Recorded local copy missing on disk: ${record.materialPath}`;
    where.createDiv({ cls: 'sd-row-facts', text: localNote });
  }
  if (record.url) {
    textLink(where, record.url, () => plugin.openResource({ url: record.url! }));
  }
  if (access.isRecordOnly) {
    where.createEl('p', {
      cls: 'sd-note',
      text: 'Record only — no local file or URL is recorded.',
    });
  } else if (access.localMissing && !access.hasOnline) {
    where.createEl('p', {
      cls: 'sd-note',
      text: 'Local file is not currently available on disk, and no URL is recorded.',
    });
  } else if (access.localUnknown && !access.hasOnline) {
    where.createEl('p', {
      cls: 'sd-note',
      text: 'Local file availability is not verified by this projection, and no URL is recorded.',
    });
  }

  const memberships = view.shelfIndex().get(record.id) ?? [];
  const thematicIds = Array.isArray(record.record.thematic_group_ids) ? record.record.thematic_group_ids : [];
  if (thematicIds.length || memberships.length) {
    const shelves = sideGroup(side, 'Shelves');
    for (const id of thematicIds) {
      if (typeof id !== 'string') continue;
      const group = store.get(id);
      if (group) textLink(shelves, asLabel(group), () => nav.openLibraryGroup('sources', id));
    }
    for (const membership of memberships) {
      textLink(shelves, membership.shelf.title, () =>
        membership.shelf.type === 'topic-pack'
          ? nav.openTopicPackDetail(membership.shelf.id)
          : nav.openCatalogueDetail(membership.shelf.id));
    }
  }

  view.renderTechnical(disclosure(side, 'Technical details', 'sd-side-disclosure'), record);
  return true;
}
