import { button, disclosure, filterTabs, icon, plural } from '../../components';
import {
  bridges,
  buildAtlasGraph,
  conceptLabel,
  EMPTY_FILTERS,
  filterRelations,
  isLiveAtlasConcept,
  type AtlasConcept,
  type AtlasGraph,
} from '../../features/atlas/graph';
import { boardAge } from '../../features/atlas/board-age';
import { collectQuestions, openQuestions } from '../../features/atlas/questions';
import { newDraft, renderRelationEditor } from '../../features/atlas/relation-editor';
import {
  buildAtlasTopics,
  searchAtlasConceptsWithTopics,
  type AtlasTopic,
  type AtlasTopicsModel,
} from '../../features/atlas/topics';
import { asLabel, asString, asText } from '../../projection/readers';
import { compareStrings } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { renderDeskAtlasConcept } from './atlas-concept';
import { renderDeskAtlasModule, setAtlasModuleMode } from './atlas-map';
import { renderDeskAtlasNotes } from './atlas-notes';
import { chevron, coverOf, deskHead, deskPage, deskRow, moduleName, sideGroup, textLink } from './parts';

const SEARCH_PAGE_SIZE = 12;
const TOPIC_INITIAL_CONCEPTS = 8;
const UNASSIGNED_INITIAL_CONCEPTS = 12;
const searchLimitByLeaf = new WeakMap<object, { query: string; limit: number }>();
const expandedTopicsByLeaf = new WeakMap<object, Set<string>>();

/**
 * Study Desk v4 Atlas router (Figma V4-A Topics-first Home, V3-B/B' Module Map & List, V4-B Concept Page).
 *
 * Corpus lenses (`domains`, `bridges`, `diagnostics`) fall through (`false`) so
 * their full classic screens stay reachable and restyled under Study Desk.
 */
export function renderDeskAtlas(view: AtlasScreenHost): boolean {
  if (!view.plugin.store.ready) return false;
  if (view.state.lens === 'domains') {
    return renderDeskAtlasNotes(view);
  }
  if (view.state.lens === 'bridges' || view.state.lens === 'diagnostics') {
    return false;
  }
  const graph = buildAtlasGraph(view.plugin.store);
  if (view.state.concept) {
    return renderDeskAtlasConcept(view, graph, view.state.concept);
  }
  if (view.state.module) {
    return renderDeskAtlasModule(view, graph, view.state.module);
  }
  renderDeskAtlasHome(view, graph);
  return true;
}

function moduleAtlasStats(graph: AtlasGraph, moduleId: string) {
  const ids = graph.conceptsByModule.get(moduleId) ?? [];
  const total = ids.length;
  let defined = 0;
  let connected = 0;
  for (const id of ids) {
    if (asText(graph.conceptById.get(id)?.record?.description)) defined += 1;
    const hasEdge = (graph.prerequisiteEdges.get(id)?.length ?? 0) > 0
      || (graph.dependentEdges.get(id)?.length ?? 0) > 0
      || (graph.semanticEdges.get(id)?.length ?? 0) > 0;
    if (hasEdge) connected += 1;
  }
  return { total, defined, connected };
}

function renderCoverageBar(parent: HTMLElement, label: string, count: number, total: number): void {
  const row = parent.createDiv({ cls: 'sd-atlas-cov-row' });
  row.createSpan({ cls: 'sd-row-facts', text: label });
  const track = row.createSpan({ cls: 'sd-atlas-cov-track', attr: { 'aria-hidden': 'true' } });
  const fill = track.createSpan({ cls: 'sd-atlas-cov-fill' });
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  fill.style.width = `${pct}%`;
  row.createSpan({ cls: 'sd-row-facts sd-atlas-cov-num', text: `${count}/${total}` });
}

function expandedSetFor(leaf: object): Set<string> {
  let set = expandedTopicsByLeaf.get(leaf);
  if (!set) {
    set = new Set();
    expandedTopicsByLeaf.set(leaf, set);
  }
  return set;
}

function renderTopicConceptChips(
  parent: HTMLElement,
  view: AtlasScreenHost,
  topicsModel: AtlasTopicsModel,
  bucketKey: string,
  concepts: readonly AtlasConcept[],
  initialLimit: number,
  currentTopicId: string | null,
): void {
  const expandedSet = expandedSetFor(view.leaf);
  const chips = parent.createDiv({ cls: 'sd-concept-chips sd-atlas-topic-chips' });

  const draw = (focusTarget?: 'first-new' | 'toggle') => {
    chips.empty();
    const expanded = expandedSet.has(bucketKey) || concepts.length <= initialLimit;
    const visible = expanded ? concepts : concepts.slice(0, initialLimit);
    const rendered: HTMLButtonElement[] = [];

    for (const concept of visible) {
      const otherTopics = (topicsModel.topicsByConcept.get(concept.id) ?? [])
        .filter((topic) => topic.id !== currentTopicId);
      const chip = button(
        chips,
        concept.label,
        () => view.go({ concept: concept.id, module: null, lens: 'prerequisites' }),
        'quiet',
      );
      chip.addClass('sd-concept-chip');
      chip.setAttr('data-topic-concept', concept.id);
      if (otherTopics.length > 0) {
        chip.createSpan({
          cls: 'sd-atlas-multi-dot',
          text: `+${otherTopics.length}`,
          attr: { 'aria-hidden': 'true' },
        });
        chip.setAttr(
          'title',
          `${concept.label} — also in ${otherTopics.map((topic) => topic.title).join(', ')}`,
        );
        chip.setAttr(
          'aria-label',
          `${concept.label} (also in ${otherTopics.map((topic) => topic.title).join(', ')})`,
        );
      }
      rendered.push(chip);
    }

    if (concepts.length > initialLimit) {
      const remaining = concepts.length - initialLimit;
      const toggle = button(
        chips,
        expanded ? 'Show fewer' : `Show ${remaining} more`,
        () => {
          if (expanded) {
            expandedSet.delete(bucketKey);
            draw('toggle');
          } else {
            expandedSet.add(bucketKey);
            draw('first-new');
          }
        },
        'quiet',
      );
      toggle.addClass('sd-concept-chip', 'sd-concept-chip-more');
      toggle.setAttr('aria-expanded', String(expanded));
      if (focusTarget === 'toggle') toggle.focus({ preventScroll: true });
    }
    if (focusTarget === 'first-new') {
      rendered[initialLimit]?.focus({ preventScroll: true });
    }
  };

  draw();
}

function renderTopicCard(
  parent: HTMLElement,
  view: AtlasScreenHost,
  topicsModel: AtlasTopicsModel,
  topic: AtlasTopic,
  highlighted: boolean,
): void {
  const card = parent.createDiv({
    cls: `sd-atlas-topic-card${highlighted ? ' is-highlighted' : ''}`,
    attr: { 'data-topic-id': topic.id },
  });
  const top = card.createDiv({ cls: 'sd-atlas-topic-top' });
  top.createEl('h3', { cls: 'sd-heading sd-atlas-topic-title', text: topic.title });
  top.createSpan({ cls: 'sd-chip', text: plural(topic.conceptCount, 'concept') });
  renderTopicConceptChips(
    card,
    view,
    topicsModel,
    topic.id,
    topic.concepts,
    highlighted ? topic.concepts.length : TOPIC_INITIAL_CONCEPTS,
    topic.id,
  );
}

function renderTopicsAxis(
  main: HTMLElement,
  view: AtlasScreenHost,
  topicsModel: AtlasTopicsModel,
): void {
  const selectedId = view.concepts.selectedTopic;
  const selectedTopic = selectedId ? topicsModel.topicById.get(selectedId) ?? null : null;

  if (selectedTopic) {
    const focusBar = main.createDiv({ cls: 'sd-atlas-topic-focus' });
    const focusHead = focusBar.createDiv({ cls: 'sd-section-head' });
    const copy = focusHead.createDiv({ cls: 'sd-row-copy' });
    copy.createSpan({ cls: 'sd-eyebrow', text: selectedTopic.domainTitle });
    copy.createEl('h2', { cls: 'sd-heading', text: selectedTopic.title });
    button(focusHead, 'All topics', () => {
      view.concepts.selectedTopic = null;
      view.render();
    }, 'quiet');
    renderTopicCard(focusBar, view, topicsModel, selectedTopic, true);
    return;
  }

  const headRow = main.createDiv({ cls: 'sd-section-head' });
  headRow.createEl('h2', { cls: 'sd-heading', text: 'Topics' });
  if (topicsModel.multiTopicCount > 0) {
    headRow.createSpan({
      cls: 'sd-row-facts',
      text: `${plural(topicsModel.multiTopicCount, 'concept')} appear across multiple topics`,
    });
  }

  if (topicsModel.groups.length) {
    for (const group of topicsModel.groups) {
      const section = main.createDiv({
        cls: 'sd-atlas-topic-group',
        attr: { 'data-thematic-group': group.id },
      });
      const gHead = section.createDiv({ cls: 'sd-atlas-topic-group-head' });
      gHead.createEl('h3', { cls: 'sd-eyebrow sd-atlas-group-label', text: group.title });
      gHead.createSpan({
        cls: 'sd-row-facts',
        text: `${plural(group.topics.length, 'topic')} · ${plural(group.conceptCount, 'concept')}`,
      });
      const grid = section.createDiv({ cls: 'sd-atlas-topic-grid' });
      for (const topic of group.topics) {
        renderTopicCard(grid, view, topicsModel, topic, false);
      }
    }
  } else if (!topicsModel.unassigned.length) {
    main.createEl('p', { cls: 'sd-quiet', text: 'No concepts are registered in the Atlas yet.' });
  }

  // D6: unassigned concepts always stay explicit and reachable, never hidden.
  if (topicsModel.unassigned.length) {
    const unassignedSection = main.createDiv({
      cls: 'sd-atlas-topic-group sd-atlas-topic-unassigned',
      attr: { 'data-thematic-group': 'unassigned' },
    });
    const uHead = unassignedSection.createDiv({ cls: 'sd-atlas-topic-group-head' });
    uHead.createEl('h3', { cls: 'sd-eyebrow sd-atlas-group-label', text: 'Unassigned' });
    uHead.createSpan({ cls: 'sd-row-facts', text: plural(topicsModel.unassigned.length, 'concept') });
    unassignedSection.createEl('p', {
      cls: 'sd-note',
      text: 'Concepts without a recorded topic yet — listed here so nothing is hidden.',
    });
    renderTopicConceptChips(
      unassignedSection,
      view,
      topicsModel,
      '__unassigned__',
      topicsModel.unassigned,
      UNASSIGNED_INITIAL_CONCEPTS,
      null,
    );
  }
}

function renderCoursesAxis(
  main: HTMLElement,
  view: AtlasScreenHost,
  graph: AtlasGraph,
): void {
  const { plugin } = view;
  const { store } = plugin;
  const openModules = store.modules()
    .filter((mod) => !mod.compatibility_only && mod.is_actionable === true)
    .sort((a, b) => compareStrings(asLabel(a), asLabel(b)));
  const otherModules = store.modules()
    .filter((mod) => !mod.compatibility_only && mod.is_actionable !== true && (graph.conceptsByModule.get(asString(mod.id) ?? '')?.length ?? 0) > 0)
    .sort((a, b) => compareStrings(asLabel(a), asLabel(b)));

  main.createEl('h2', { cls: 'sd-heading', text: 'Revise a module' });
  const boards = view.boardCatalog();
  if (openModules.length) {
    const grid = main.createDiv({ cls: 'sd-atlas-module-grid' });
    for (const mod of openModules) {
      const modId = asString(mod.id) ?? '';
      if (!modId) continue;
      const stats = moduleAtlasStats(graph, modId);
      const card = grid.createDiv({
        cls: 'sd-atlas-mod-card',
        attr: { 'data-cover': coverOf(mod), 'data-module-id': modId },
      });
      card.createDiv({ cls: 'sd-atlas-mod-stripe', attr: { 'aria-hidden': 'true' } });
      const cardTop = card.createDiv({ cls: 'sd-atlas-mod-top' });
      cardTop.createEl('h3', { cls: 'sd-heading', text: moduleName(mod) });
      cardTop.createSpan({ cls: 'sd-chip', text: plural(stats.total, 'concept') });

      if (stats.total > 0) {
        const bars = card.createDiv({ cls: 'sd-atlas-cov-bars' });
        renderCoverageBar(bars, 'Defined', stats.defined, stats.total);
        renderCoverageBar(bars, 'Connected', stats.connected, stats.total);
      } else {
        card.createEl('p', { cls: 'sd-note', text: 'No concepts linked to this module yet.' });
      }

      const cardActions = card.createDiv({ cls: 'sd-atlas-mod-actions' });
      button(cardActions, 'Open map', () => {
        setAtlasModuleMode(view.leaf, modId, 'map');
        view.go({ concept: null, module: modId, lens: 'prerequisites' });
      }, stats.total > 0 ? 'cta' : 'quiet');
      button(cardActions, 'Open list', () => {
        setAtlasModuleMode(view.leaf, modId, 'list');
        view.go({ concept: null, module: modId, lens: 'prerequisites' });
      }, 'quiet');
      const board = boards.find((entry) => entry.kind === 'module' && entry.id === modId);
      if (board) {
        textLink(cardActions, 'Open board', () => void view.openAtlasBoard(board));
        boardAge(card, view, board);
      }
      if (plugin.settings.showAiRecommendation && (stats.total === 0 || stats.defined < stats.total || stats.connected < stats.total)) {
        textLink(cardActions, 'Ask agent to map', () => {
          void plugin.askAiScoped(
            `Help map concepts, definitions, and prerequisite links for ${moduleName(mod)} (${modId}). Currently ${stats.total} concepts (${stats.defined} defined, ${stats.connected} connected).`,
            {
              kind: 'atlas-map-module',
              module_id: modId,
              module_title: moduleName(mod),
              concept_count: String(stats.total),
              defined_count: String(stats.defined),
              connected_count: String(stats.connected),
            },
          );
        });
      }
    }
  } else {
    main.createEl('p', { cls: 'sd-quiet', text: 'No open modules with concepts yet.' });
  }

  if (otherModules.length) {
    const earlier = disclosure(main, `Earlier and other modules · ${otherModules.length}`, 'sd-side-disclosure');
    const sheet = earlier.createDiv({ cls: 'sd-sheet' });
    for (const mod of otherModules) {
      const modId = asString(mod.id) ?? '';
      const count = graph.conceptsByModule.get(modId)?.length ?? 0;
      const row = deskRow(sheet, 'sd-atlas-list-row', `Open module map: ${moduleName(mod)}`, () =>
        view.go({ concept: null, module: modId, lens: 'prerequisites' }));
      const rowCopy = row.createSpan({ cls: 'sd-row-copy' });
      rowCopy.createSpan({ cls: 'sd-unit-title', text: moduleName(mod) });
      row.createSpan({ cls: 'sd-row-next', text: plural(count, 'concept') });
      chevron(row);
    }
  }
}

function renderDeskAtlasHome(view: AtlasScreenHost, graph: AtlasGraph): void {
  const { plugin } = view;
  const { store, nav } = plugin;
  const topicsModel = buildAtlasTopics(store, graph);
  const liveConcepts = graph.concepts.filter(isLiveAtlasConcept);
  const axis: 'topics' | 'courses' = view.concepts.homeAxis === 'courses' ? 'courses' : 'topics';

  const root = deskPage(view.contentEl, 'atlas-home', store);
  const actions = deskHead(root, [{ label: 'Atlas' }], view);

  filterTabs<'concepts' | 'domains' | 'abilities'>(
    actions,
    'Atlas sections',
    [
      ['concepts', 'Concepts'],
      ['domains', 'Notes & shelves'],
      ['abilities', 'Abilities'],
    ],
    'concepts',
    (next) => {
      if (next === 'domains') view.go({ concept: null, module: null, lens: 'domains' });
      else if (next === 'abilities') void nav.openAbilities();
    },
  );

  const head = root.createDiv({ cls: 'sd-title-row' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Atlas' });
  copy.createDiv({
    cls: 'sd-facts',
    text: (axis === 'topics'
      ? [
        plural(liveConcepts.length, 'concept'),
        plural(topicsModel.populatedTopicCount, 'topic'),
        topicsModel.unassigned.length ? `${topicsModel.unassigned.length} unassigned` : null,
        plural(filterRelations(graph, '', EMPTY_FILTERS).length, 'connection'),
      ]
      : [
        plural(liveConcepts.length, 'concept'),
        plural(graph.modules.filter((m) => m.conceptCount > 0).length, 'module'),
        plural(filterRelations(graph, '', EMPTY_FILTERS).length, 'connection'),
      ]
    ).filter(Boolean).join(' · '),
  });
  const headTools = head.createDiv({ cls: 'sd-title-tools' });
  filterTabs<'topics' | 'courses'>(
    headTools,
    'Browse Atlas by',
    [
      ['topics', 'Topics'],
      ['courses', 'Courses'],
    ],
    axis,
    (next) => {
      if (next === axis) return;
      view.concepts.homeAxis = next;
      if (next === 'courses') view.concepts.selectedTopic = null;
      view.render();
    },
  );
  button(headTools, 'Add connection', () => { view.editor = newDraft(); view.render(); }, 'quiet');

  if (view.editor) {
    renderRelationEditor(root, view, graph, view.editor);
  }

  // Prominent search bar (honors pre-filled `view.query` from Global Search / Library)
  const searchWrap = root.createDiv({ cls: 'sd-atlas-search-wrap' });
  const searchField = searchWrap.createEl('label', { cls: 'sd-search sd-atlas-search' });
  icon(searchField.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const searchInput = searchField.createEl('input', {
    cls: 'sd-search-input sd-atlas-search-input',
    attr: {
      type: 'search',
      placeholder: 'Search concepts, aliases, or topics…',
      'aria-label': 'Search concepts in Atlas',
    },
  });
  searchInput.value = view.query;

  const searchResults = root.createDiv({ cls: 'sd-atlas-search-results' });
  const drawSearch = (focusFromIndex?: number) => {
    searchResults.empty();
    const trimmed = view.query.trim();
    if (!trimmed) {
      searchLimitByLeaf.delete(view.leaf);
      return;
    }
    let paging = searchLimitByLeaf.get(view.leaf);
    if (!paging || paging.query !== trimmed) {
      paging = { query: trimmed, limit: SEARCH_PAGE_SIZE };
      searchLimitByLeaf.set(view.leaf, paging);
    }
    const matches = searchAtlasConceptsWithTopics(graph, topicsModel, trimmed, view.filters);
    const shown = matches.slice(0, paging.limit);
    const remaining = matches.length - shown.length;
    const header = searchResults.createDiv({ cls: 'sd-section-head' });
    header.createSpan({
      cls: 'sd-row-facts',
      text: remaining > 0
        ? `Showing ${shown.length} of ${plural(matches.length, 'concept')} matching “${trimmed}”`
        : `${plural(matches.length, 'concept')} matching “${trimmed}”`,
    });
    textLink(header, 'Clear', () => {
      view.query = '';
      searchInput.value = '';
      searchLimitByLeaf.delete(view.leaf);
      drawSearch();
      searchInput.focus();
    });
    if (!matches.length) {
      searchResults.createEl('p', { cls: 'sd-note', text: 'No concept title, alias, or topic matches that query.' });
      return;
    }
    const sheet = searchResults.createDiv({ cls: 'sd-sheet' });
    const renderedRows: HTMLButtonElement[] = [];
    for (const hit of shown) {
      const { concept, matchedAlias, matchedTopic } = hit;
      const conceptTopics = topicsModel.topicsByConcept.get(concept.id) ?? [];
      const primaryTopic = conceptTopics[0]?.title ?? null;
      const mods = (graph.modulesByConcept.get(concept.id) ?? [])
        .map((id) => {
          const rec = store.get(id);
          return rec ? moduleName(rec) : id;
        })
        .slice(0, 3);
      const row = deskRow(sheet, 'sd-atlas-list-row', `Open concept: ${concept.label}`, () =>
        view.go({ concept: concept.id, module: null, lens: 'prerequisites' }));
      row.setAttr('data-preview-concept', concept.id);
      const rowCopy = row.createSpan({ cls: 'sd-row-copy' });
      rowCopy.createSpan({ cls: 'sd-unit-title', text: concept.label });
      rowCopy.createSpan({
        cls: 'sd-row-facts',
        text: [
          primaryTopic ?? 'Unassigned',
          mods.length ? mods.join(' · ') : null,
          matchedAlias ? `matched ${matchedAlias}` : null,
          matchedTopic && matchedTopic !== primaryTopic ? `in ${matchedTopic}` : null,
        ].filter(Boolean).join(' · '),
      });
      chevron(row);
      renderedRows.push(row);
    }
    // #33: never hide matches beyond the first page silently; keep query, order, and focus.
    if (remaining > 0) {
      const currentPaging = paging;
      const prevCount = shown.length;
      const step = Math.min(remaining, SEARCH_PAGE_SIZE);
      const footer = searchResults.createDiv({ cls: 'sd-checkin-actions sd-atlas-search-more' });
      const moreBtn = button(footer, `Show ${step} more`, () => {
        currentPaging.limit += SEARCH_PAGE_SIZE;
        drawSearch(prevCount);
      }, 'quiet');
      moreBtn.setAttr('aria-label', `Show ${step} more matching concepts`);
      if (remaining > SEARCH_PAGE_SIZE) {
        const allBtn = button(footer, `Show all ${matches.length}`, () => {
          currentPaging.limit = matches.length;
          drawSearch(prevCount);
        }, 'quiet');
        allBtn.setAttr('aria-label', `Show all ${matches.length} matching concepts`);
      }
    }
    if (focusFromIndex !== undefined) {
      renderedRows[focusFromIndex]?.focus({ preventScroll: true });
    }
  };
  searchInput.addEventListener('input', () => {
    view.query = searchInput.value;
    drawSearch();
  });
  searchInput.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      const first = searchResults.querySelector<HTMLButtonElement>('button.sd-atlas-list-row');
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  drawSearch();

  // Recently visited concept pills
  const recents = (plugin.settings.atlasRecentConcepts ?? [])
    .filter((id) => {
      const concept = graph.conceptById.get(id);
      return Boolean(concept && isLiveAtlasConcept(concept));
    })
    .slice(0, 6);
  if (recents.length) {
    const recentBar = root.createDiv({ cls: 'sd-atlas-recents' });
    recentBar.createSpan({ cls: 'sd-eyebrow', text: 'Recently visited' });
    const chips = recentBar.createDiv({ cls: 'sd-concept-chips' });
    for (const id of recents) {
      button(chips, conceptLabel(graph, id), () => view.go({ concept: id, module: null, lens: 'prerequisites' }), 'quiet')
        .addClass('sd-concept-chip');
    }
  }

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-atlas-home-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-atlas-home-side' });

  if (axis === 'topics') {
    renderTopicsAxis(main, view, topicsModel);
  } else {
    renderCoursesAxis(main, view, graph);
  }

  // Browse all & Atlas tools (collapsed)
  const boards = view.boardCatalog();
  const tools = disclosure(main, 'Browse all & Atlas tools', 'sd-side-disclosure');
  const toolActions = tools.createDiv({ cls: 'sd-checkin-actions' });
  button(toolActions, 'Bridges across modules', () => view.go({ concept: null, module: null, lens: 'bridges' }), 'quiet');
  button(toolActions, 'Atlas diagnostics', () => view.go({ concept: null, module: null, lens: 'diagnostics' }), 'quiet');
  button(toolActions, 'Notes & shelves', () => view.go({ concept: null, module: null, lens: 'domains' }), 'quiet');
  if (boards.length) {
    const boardList = tools.createDiv({ cls: 'sd-atlas-board-links' });
    boardList.createDiv({ cls: 'sd-eyebrow', text: `Canvas boards · ${boards.length}` });
    for (const board of boards) {
      textLink(boardList, `${board.title || board.id} (${plural(board.concept_count ?? 0, 'concept')})`, () =>
        void view.openAtlasBoard(board));
      boardAge(boardList, view, board);
    }
  }

  // RIGHT SIDEBAR
  // 1. SEE CONNECTIONS
  const bridgeList = bridges(graph);
  const connGroup = sideGroup(side, 'See connections');
  if (bridgeList.length) {
    connGroup.createDiv({
      cls: 'sd-row-facts',
      text: `${bridgeList.length} ${bridgeList.length === 1 ? 'concept appears' : 'concepts appear'} across multiple modules.`,
    });
    const chips = connGroup.createDiv({ cls: 'sd-concept-chips' });
    for (const item of bridgeList.slice(0, 5)) {
      button(chips, item.concept.label, () => view.go({ concept: item.concept.id, module: null, lens: 'prerequisites' }), 'quiet')
        .addClass('sd-concept-chip');
    }
    textLink(connGroup, 'Review all bridges', () => view.go({ concept: null, module: null, lens: 'bridges' }));
  } else {
    connGroup.createEl('p', { cls: 'sd-note', text: 'Shared concepts across modules appear here once linked.' });
  }
  const gardenEntries = store.gardenEntries();
  if (gardenEntries.length) {
    connGroup.createDiv({ cls: 'sd-eyebrow', text: 'From your Garden' });
    textLink(connGroup, asLabel(gardenEntries[0], 'Garden seed'), () => nav.openGarden());
  }

  // 2. COVERAGE & MAPPING (collapsed on Topics landing per Figma V4-A; open on Courses)
  const noDefCount = liveConcepts.filter((c) => !asText(c.record?.description)).length;
  const isolatedCount = liveConcepts.filter((c) =>
    (graph.prerequisiteEdges.get(c.id)?.length ?? 0) === 0
    && (graph.dependentEdges.get(c.id)?.length ?? 0) === 0
    && (graph.semanticEdges.get(c.id)?.length ?? 0) === 0,
  ).length;
  const questions = openQuestions(collectQuestions(store, graph));
  const coverageHost = axis === 'topics'
    ? disclosure(side, 'Coverage & mapping', 'sd-side-disclosure')
    : sideGroup(side, 'Needs the agent');
  coverageHost.createDiv({ cls: 'sd-row-facts', text: `${plural(noDefCount, 'concept')} without a definition` });
  coverageHost.createDiv({ cls: 'sd-row-facts', text: `${plural(isolatedCount, 'concept')} not connected yet` });
  if (topicsModel.unassigned.length) {
    coverageHost.createDiv({ cls: 'sd-row-facts', text: `${plural(topicsModel.unassigned.length, 'concept')} without a topic` });
  }
  if (questions.length) {
    coverageHost.createDiv({ cls: 'sd-row-facts', text: `${plural(questions.length, 'open question')}` });
  }
  if (plugin.settings.showAiRecommendation && (noDefCount > 0 || isolatedCount > 0)) {
    button(coverageHost, 'Ask the agent to map gaps', () => {
      void plugin.askAiScoped(
        `Help close Atlas authoring gaps: ${noDefCount} concepts without definitions and ${isolatedCount} unconnected concepts.`,
        {
          kind: 'atlas-gaps',
          no_definition_count: String(noDefCount),
          isolated_count: String(isolatedCount),
          open_questions_count: String(questions.length),
        },
      );
    }, 'quiet');
  }

  // 3. ABILITIES
  plugin.abilityHorizon.ensure();
  const brief = plugin.abilityHorizon.current();
  const abGroup = sideGroup(side, 'Abilities');
  abGroup.createEl('p', {
    cls: 'sd-note',
    text: brief
      ? `${brief.abilities.length} ${brief.abilities.length === 1 ? 'ability' : 'abilities'} tracked in your horizon.`
      : 'See what your concepts prepare you to do.',
  });
  textLink(abGroup, 'Open Ability map', () => nav.openAbilities());
}
