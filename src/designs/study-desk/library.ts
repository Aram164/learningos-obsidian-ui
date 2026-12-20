import { button, disclosure, filterTabs, icon, plural, projectedExcerpt } from '../../components';
import {
  readLibraryRecord,
  readLibraryRecords,
  readRelatedRecords,
  type LibraryRecordView,
} from '../../features/library/model';
import { isFileShapedPath } from '../../infrastructure/resource-target';
import { asLabel, asString } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { LibraryScreenHost } from '../screens';
import { chevron, deskHead, deskPage, deskRow, moduleName, sideGroup, textLink } from './parts';

const SPINE_COVERS = ['wine', 'teal', 'ochre', 'moss', 'slate', 'plum', 'stone'] as const;

type LibraryHomeTab = 'shelves' | 'all' | 'packs' | 'folders';
const homeModeByLeaf = new WeakMap<object, 'shelves' | 'all'>();
const shelfFilterByLeaf = new WeakMap<object, { query: string; availability: 'all' | 'local' | 'online' | 'in-unit'; type: string }>();

function hasActiveSourceFilters(view: LibraryScreenHost): boolean {
  const f = view.filters;
  return Boolean(view.query.trim() || f.domain || f.topic || f.purpose || f.form || f.use);
}

/**
 * Study Desk Library (Figma E1 Shelves, E2 Faceted shelf, E3 Source detail).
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

function renderLibraryHome(view: LibraryScreenHost): void {
  const { plugin: { store, nav }, leaf } = view;
  const root = deskPage(view.contentEl, 'library', store);
  deskHead(root, [{ label: 'Library' }], view);

  const sources = readLibraryRecords(store.sources());
  const groups = store.thematicGroups();
  const packs = readLibraryRecords(store.topicPacks());

  const defaultMode: 'shelves' | 'all' = hasActiveSourceFilters(view) ? 'all' : (homeModeByLeaf.get(leaf) ?? 'shelves');
  const activeTab: LibraryHomeTab = view.collection === 'topic-packs' ? 'packs' : defaultMode;

  const head = root.createDiv({ cls: 'sd-title-row' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Library' });
  copy.createDiv({
    cls: 'sd-facts',
    text: [
      plural(sources.length, 'source'),
      plural(groups.length, 'shelf').replace(/shelfs$/, 'shelves'),
      packs.length ? plural(packs.length, 'curated pack') : null,
    ].filter(Boolean).join(' · '),
  });

  const controls = root.createDiv({ cls: 'sd-title-tools' });
  filterTabs<LibraryHomeTab>(
    controls,
    'Library views',
    [
      ['shelves', 'Shelves'],
      ['all', 'All sources'],
      ['packs', 'Curated packs'],
      ['folders', 'Folders'],
    ],
    activeTab,
    (next) => {
      if (next === 'folders') {
        void nav.openLibraryFolder([]);
      } else if (next === 'packs') {
        void nav.openLibraryHome('topic-packs');
      } else {
        homeModeByLeaf.set(leaf, next);
        if (view.collection !== 'sources') {
          void nav.openLibraryHome('sources');
        } else {
          view.render();
        }
      }
    },
  );

  if (activeTab === 'all') {
    const body = root.createDiv({ cls: 'sd-library-all' });
    view.renderSourceBrowser(body);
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
    // E1 Shelves 2-col grid with warm book-spine visual strip.
    if (groups.length) {
      const grid = main.createDiv({ cls: 'sd-shelf-grid' });
      groups.forEach((group, groupIndex) => {
        const groupId = asString(group.id) ?? '';
        const groupSources = groupId ? store.sourcesForGroup(groupId) : [];
        const card = grid.createEl('button', {
          cls: 'sd-shelf-card is-clickable',
          attr: { type: 'button', 'aria-label': `Open shelf: ${asLabel(group)} (${plural(groupSources.length, 'source')})` },
        });
        const spines = card.createDiv({ cls: 'sd-shelf-spines', attr: { 'aria-hidden': 'true' } });
        const count = Math.min(Math.max(groupSources.length, 2), 5);
        for (let i = 0; i < count; i += 1) {
          const cover = SPINE_COVERS[(groupIndex + i) % SPINE_COVERS.length] ?? 'wine';
          spines.createSpan({ cls: 'sd-shelf-spine', attr: { 'data-cover': cover } });
        }
        card.createEl('h2', { cls: 'sd-heading', text: asLabel(group) });
        card.createDiv({ cls: 'sd-row-facts', text: plural(groupSources.length, 'source') });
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
      main.createEl('h2', { cls: 'sd-heading', text: 'Curated packs' });
      const sheet = main.createDiv({ cls: 'sd-sheet' });
      for (const pack of packs.slice(0, 6)) {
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
      textLink(usedGroup, source.title, () => nav.openSourceDetail(source.id));
      usedGroup.createDiv({ cls: 'sd-row-facts', text: `In ${plural(units, 'lecture')}` });
    }
  }

  const fullText = sideGroup(side, 'Search inside files');
  if (nav.fullTextAvailable()) {
    fullText.createEl('p', { cls: 'sd-note', text: 'Find words inside PDFs and authored notes with Omnisearch.' });
    button(fullText, 'Open Omnisearch', () => nav.openFullTextSearch(), 'quiet');
  } else {
    fullText.createEl('p', { cls: 'sd-note', text: 'Omnisearch is not enabled in this vault. Structural search still works across all titles and metadata.' });
  }

  const foldersGroup = sideGroup(side, 'Browse by folder');
  foldersGroup.createEl('p', { cls: 'sd-note', text: 'Walk the projection tree by domain, module, and local file folder.' });
  textLink(foldersGroup, 'Open folder browser', () => nav.openLibraryFolder([]));
}

function renderLibraryShelf(view: LibraryScreenHost, groupId: string): boolean {
  const { plugin: { store, nav }, leaf } = view;
  const group = store.get(groupId);
  if (!group) return false;

  const allSources = readLibraryRecords(store.sourcesForGroup(groupId))
    .sort((a, b) => compareStrings(a.title, b.title));
  const usedUnitCount = new Map<string, number>();
  for (const source of allSources) {
    usedUnitCount.set(
      source.id,
      readRelatedRecords(store.related(source.id)).filter((rel) => rel.type === 'unit').length,
    );
  }

  let state = shelfFilterByLeaf.get(leaf);
  if (!state) {
    state = { query: view.query || '', availability: 'all', type: '' };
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
    attr: { type: 'search', placeholder: 'Filter this shelf', 'aria-label': 'Filter this shelf' },
  });
  input.value = currentState.query;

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

  const drawControls = () => {
    controls.empty();
    filterTabs(
      controls,
      'Shelf filters',
      [
        ['all', 'All'],
        ['local', 'Local copy'],
        ['online', 'Online'],
        ['in-unit', 'Used in lectures'],
      ] as const,
      currentState.availability,
      (next) => {
        currentState.availability = next;
        drawList();
        drawControls();
      },
    );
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
      });
    }
  };

  const drawList = () => {
    main.empty();
    const needle = foldCase(currentState.query.trim());
    const filtered = allSources.filter((source) => {
      if (currentState.availability === 'local' && !(source.materialPath && source.materialExists)) return false;
      if (currentState.availability === 'online' && !source.url) return false;
      if (currentState.availability === 'in-unit' && !(usedUnitCount.get(source.id) ?? 0)) return false;
      if (currentState.type && source.sourceType !== currentState.type) return false;
      if (!needle) return true;
      const hay = foldCase([source.title, ...source.authors, source.organization, source.sourceType, source.summary].join(' '));
      return hay.includes(needle);
    });
    facts.setText(`${filtered.length} of ${plural(allSources.length, 'source')} on this shelf`);
    if (!filtered.length) {
      main.createEl('p', { cls: 'sd-quiet', text: 'No sources on this shelf match these filters.' });
      return;
    }
    const sheet = main.createDiv({ cls: 'sd-sheet' });
    for (const source of filtered) {
      const units = usedUnitCount.get(source.id) ?? 0;
      const byline = [
        source.authors.join(', ') || source.organization,
        source.year,
        source.sourceType ? source.sourceType.replaceAll('-', ' ') : '',
      ].filter(Boolean).join(' · ');
      const row = deskRow(sheet, 'sd-source-row', `Open source: ${source.title}`, () =>
        nav.openSourceDetail(source.id, groupId));
      const rowCopy = row.createSpan({ cls: 'sd-row-copy' });
      rowCopy.createSpan({ cls: 'sd-unit-title', text: source.title });
      if (byline) rowCopy.createSpan({ cls: 'sd-row-facts', text: byline });
      const statusParts = [
        source.materialPath && source.materialExists ? 'Local' : source.url ? 'Online' : null,
        units ? `${plural(units, 'lecture')}` : null,
      ].filter(Boolean);
      if (statusParts.length) row.createSpan({ cls: 'sd-row-next', text: statusParts.join(' · ') });
      chevron(row);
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

  const fromGroup = view.groupId ? store.get(view.groupId) : null;
  const root = deskPage(view.contentEl, 'source-detail', store);
  const actions = deskHead(root, [
    { label: 'Library', go: () => nav.openLibraryHome('sources') },
    ...(fromGroup && view.groupId
      ? [{ label: asLabel(fromGroup), go: () => nav.openLibraryGroup('sources', view.groupId!) }]
      : []),
    { label: record.title },
  ], view);

  if (record.materialPath && record.materialExists) {
    button(
      actions,
      isFileShapedPath(record.materialPath) ? 'Open local copy' : 'Browse local copy',
      () => plugin.openMaterialPath(record.materialPath!),
      'cta',
    );
  } else if (record.url) {
    button(actions, 'Open online', () => plugin.openResource({ url: record.url! }), 'cta');
  }
  if (record.url && record.materialPath && record.materialExists) {
    button(actions, 'Open online', () => plugin.openResource({ url: record.url! }), 'quiet');
  }
  if (record.path) {
    button(actions, 'Open authored file', () => plugin.openAuthoredPath(record.path!), 'quiet');
  }

  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: record.title });
  const byline = [
    record.authors.join(', ') || record.organization,
    record.year,
    record.sourceType ? record.sourceType.replaceAll('-', ' ') : '',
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
    where.createDiv({
      cls: 'sd-row-facts',
      text: record.materialExists ? `Local copy available: ${record.materialPath}` : `Recorded local path unavailable: ${record.materialPath}`,
    });
  }
  if (record.url) {
    textLink(where, record.url, () => plugin.openResource({ url: record.url! }));
  }
  if (!record.materialPath && !record.url) {
    where.createEl('p', { cls: 'sd-note', text: 'No local file or URL recorded.' });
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
