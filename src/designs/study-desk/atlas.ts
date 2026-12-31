/**
 * The Atlas starts with search and recent work. Browse all topics or the
 * modules to revise. A field, a topic, a module and what several modules share
 * open as one kind of page, a map and a list (`atlas-part.ts`).
 */
import { button, disclosure, plural } from '../../components';
import { resolveResumeTarget } from '../../features/home/model';
import { setUnitMode } from './unit-mode';
import { boardAge } from '../../features/atlas/board-age';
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
import { collectQuestions, openQuestions, questionDestination, targetSentence } from '../../features/atlas/questions';
import { newDraft, renderRelationEditor } from '../../features/atlas/relation-editor';
import { buildAtlasTopics, searchAtlasConceptsWithTopics, type AtlasTopicsModel } from '../../features/atlas/topics';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asLabel, asString, asText } from '../../projection/readers';
import { compareStrings } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { renderDeskAtlasChecks } from './atlas-checks';
import { renderDeskAtlasConcept } from './atlas-concept';
import { renderDeskAtlasNotes } from './atlas-notes';
import { modulePart, openAtlasPart, renderDeskAtlasModule, renderDeskAtlasPart, renderDeskAtlasShared, type AtlasPart } from './atlas-part';
import { atlasSwitch } from './atlas-switch';
import { conceptNames, runningName } from './concept-names';
import { pageIndex } from './page-index';
import {
  chevron, coverOf, deskHead, deskPage, deskRow, deskTabs, growingList, labelControl, moduleLongTitle, moduleName,
  moreRow, searchField, sideGroup, sideRow, textLink, unitLabel,
} from './parts';
import { peek, type PeekCard } from './peek';
import { conceptPeeks, listed } from './peek-cards';

const FOUND_AT_ONCE = 12;
const NAMES_IN_A_TOPIC = 5;
const SIDE_ROWS = 5;
const searchLimits = new WeakMap<object, { readonly query: string; limit: number }>();

interface Start {
  readonly view: AtlasScreenHost;
  readonly graph: AtlasGraph;
  readonly topics: AtlasTopicsModel;
  readonly preview: (id: string) => PeekCard | null;
}

export function renderDeskAtlas(view: AtlasScreenHost): boolean {
  const { store } = view.plugin;
  if (!store.ready) return false;
  const { lens, concept, module } = view.state;
  if (lens === 'domains') return renderDeskAtlasNotes(view);
  const graph = buildAtlasGraph(store);
  if (lens === 'diagnostics') return renderDeskAtlasChecks(view, graph);
  const topics = buildAtlasTopics(store, graph);
  if (lens === 'bridges') return renderDeskAtlasShared(view, graph, topics);
  if (concept) return renderDeskAtlasConcept(view, graph, concept);
  if (module) return renderDeskAtlasModule(view, graph, topics, module);
  if (!renderDeskAtlasPart(view, graph, topics)) renderStart({ view, graph, topics, preview: conceptPeeks(store, graph) });
  return true;
}

const openConcept = (view: AtlasScreenHost, id: string) => view.go({ concept: id, module: null, lens: 'prerequisites' });

function renderStart(start: Start): void {
  const { view, graph, topics } = start;
  const { store, nav } = view.plugin;
  const live = graph.concepts.filter(isLiveAtlasConcept);
  const axis = view.concepts.homeAxis === 'courses' ? 'courses' : 'topics';

  const root = deskPage(view.contentEl, 'atlas-home', store);
  const actions = deskHead(root, [{ label: 'Atlas' }], view, (slot) => atlasSwitch(slot, root, nav, 'concepts', (target) => view.go(target)));
  button(actions, 'Add a connection', () => { view.editor = newDraft(); view.render(); }, 'quiet').addClass('sd-atlas-add');

  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Atlas', attr: { tabindex: '-1' } });
  const places = axis === 'topics' ? plural(topics.populatedTopicCount, 'topic')
    : plural(graph.modules.filter((module) => module.conceptCount > 0).length, 'module');
  const loose = axis === 'topics' ? topics.unassigned.length : 0;
  copy.createDiv({
    cls: 'sd-facts',
    text: `${plural(live.length, 'concept')} in ${places}, joined by ${plural(filterRelations(graph, '', EMPTY_FILTERS).length, 'connection')}${loose ? `. ${loose} without a topic` : ''}`,
  });
  if (view.editor) renderRelationEditor(root, view, graph, view.editor);

  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-atlas-home-side' });
  const tools = main.createDiv({ cls: 'sd-page-tools' });
  const input = searchField(tools, 'Find a concept, another name, a topic', view.query, (value) => { view.query = value; search(); },
    { label: 'Search concepts in Atlas', cls: 'sd-atlas-search-input' });
  deskTabs<'topics' | 'courses'>(tools, root, 'Browse Atlas by', [['topics', 'Topics'], ['courses', 'Courses']], axis, (next) => {
    if (next === axis) return;
    view.concepts.homeAxis = next;
    view.render();
  });
  const found = main.createDiv({ cls: 'sd-atlas-search-results' });
  const browse = main.createDiv({ cls: 'sd-atlas-browse' });
  const contents = side.createDiv({ cls: 'sd-atlas-contents' });
  const directory = 'topic-directory';
  let syncDirectory: (() => void) | undefined;
  const recent = (view.plugin.settings.atlasRecentConcepts ?? []).filter((id) => {
    const concept = graph.conceptById.get(id);
    return concept && isLiveAtlasConcept(concept);
  }).slice(0, 4);
  const resume = resolveResumeTarget(store);
  const unitId = asString(resume.unit?.id);
  const stageId = asString(resume.stage?.id);
  if (axis === 'topics') {
    if (unitId && stageId && resume.unit && resume.stage) {
      const row = deskRow(browse, 'sd-atlas-study-row', null,
        () => nav.openUnit(unitId, stageId, (leaf) => setUnitMode(leaf, unitId, 'session')));
      const label = unitLabel(resume.unit, resume.module);
      const copy = row.createDiv({ cls: 'sd-row-copy' });
      copy.createEl('strong', { cls: 'sd-row-strong', text: `Continue · ${asLabel(resume.stage)}` });
      copy.createDiv({ cls: 'sd-row-facts', text: [moduleName(resume.module), label.place, label.title].filter(Boolean).join(' · ') });
      chevron(row);
    }
    if (recent.length) {
      const group = browse.createDiv({ cls: 'sd-sheet sd-list-sheet sd-atlas-recents' });
      group.createDiv({ cls: 'sd-group-head' }).createEl('h2', { cls: 'sd-heading', text: 'Recently opened' });
      for (const id of recent) {
        const row = deskRow(group, 'sd-atlas-list-row', null, () => openConcept(view, id));
        row.createEl('strong', { cls: 'sd-row-strong', text: conceptLabel(graph, id) });
        chevron(row);
        peek(row, () => start.preview(id));
      }
    }
    const fold = disclosure(browse, 'Browse all topics', 'sd-fold sd-topic-directory', {
      open: view.concepts.disclosures.get(directory) === true,
      onToggle: (open) => {
        view.concepts.disclosures.set(directory, open);
        contents.hidden = !open || Boolean(view.query.trim());
        if (!contents.hidden) syncDirectory?.();
      },
    });
    syncDirectory = renderTopics(fold.createDiv({ cls: 'sd-atlas-browse' }), contents, root, start);
  } else renderCourses(browse, start);

  // What is found takes the place of what is browsed; nothing pushes the page down while typing.
  const search = (focusFrom?: number) => {
    const searching = Boolean(view.query.trim());
    browse.hidden = searching;
    const wasHidden = contents.hidden;
    contents.hidden = searching || view.concepts.disclosures.get(directory) !== true;
    renderFound(found, start, {
      focusFrom,
      grow: search,
      clear: () => { view.query = ''; input.value = ''; search(); input.focus(); },
    });
    if (wasHidden && !contents.hidden) syncDirectory?.();
  };
  input.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== 'ArrowDown') return;
    const first = found.querySelector<HTMLButtonElement>('button.sd-atlas-list-row');
    if (!first) return;
    event.preventDefault();
    first.focus();
  });
  search();

  renderSide(side, start, live);
}

/* ─────────────────────────────── what is found ─────────────────────────── */

interface Finding {
  readonly focusFrom: number | undefined;
  readonly grow: (focusFrom: number) => void;
  readonly clear: () => void;
}

function renderFound(parent: HTMLElement, { view, graph, topics, preview }: Start, { focusFrom, grow, clear }: Finding): void {
  const { store } = view.plugin;
  parent.empty();
  const query = view.query.trim();
  if (!query) { searchLimits.delete(view.leaf); return; }
  const known = searchLimits.get(view.leaf);
  const paging = known?.query === query ? known : { query, limit: FOUND_AT_ONCE };
  searchLimits.set(view.leaf, paging);
  const matches = searchAtlasConceptsWithTopics(graph, topics, query, view.filters);
  const shown = matches.slice(0, paging.limit);
  const rest = matches.length - shown.length;

  const head = parent.createDiv({ cls: 'sd-section-head' });
  head.createSpan({
    cls: 'sd-row-facts',
    text: !matches.length ? `No concept, other name or topic matches “${query}”.`
      : rest ? `Showing ${shown.length} of ${plural(matches.length, 'concept')} matching “${query}”`
        : `${plural(matches.length, 'concept')} matching “${query}”`,
  });
  textLink(head, 'Clear', clear);
  if (!matches.length) return;

  const sheet = parent.createDiv({ cls: 'sd-sheet sd-list-sheet' });
  const rows = shown.map(({ concept, matchedAlias, matchedTopic }) => {
    const topic = topics.topicsByConcept.get(concept.id)?.[0]?.title ?? null;
    const modules = (graph.modulesByConcept.get(concept.id) ?? []).map((id) => moduleName(store.get(id)));
    const row = deskRow(sheet, 'sd-atlas-list-row', null, () => {
      view.selectedElementId = `found:${concept.id}`;
      openConcept(view, concept.id);
    });
    row.setAttrs({ 'data-preview-concept': concept.id, 'data-los-focus-id': `found:${concept.id}` });
    const copy = row.createDiv({ cls: 'sd-row-copy' });
    copy.createEl('strong', { cls: 'sd-row-strong', text: concept.label });
    copy.createDiv({
      cls: 'sd-row-facts',
      text: `${matchedAlias ? `Also called ${matchedAlias}. ` : ''}${[
        topic ?? 'No topic yet',
        matchedTopic && matchedTopic !== topic ? `also in ${matchedTopic}` : '',
        modules.length ? `taught in ${listed(modules)}` : '',
      ].filter(Boolean).join(', ')}`,
    });
    peek(row, () => preview(concept.id));
    return row;
  });
  if (rest) {
    const more = parent.createDiv({ cls: 'sd-atlas-search-more' });
    const show = (limit: number) => { paging.limit = limit; grow(shown.length); };
    button(more, `Show ${Math.min(rest, FOUND_AT_ONCE)} more`, () => show(paging.limit + FOUND_AT_ONCE), 'quiet');
    if (rest > FOUND_AT_ONCE) button(more, `Show all ${matches.length}`, () => show(matches.length), 'quiet');
  }
  if (focusFrom !== undefined) rows[focusFrom]?.focus({ preventScroll: true });
}

/* ───────────────────────────────── by topic ────────────────────────────── */

function renderTopics(parent: HTMLElement, contents: HTMLElement, root: HTMLElement, { view, graph, topics, preview }: Start): (() => void) | undefined {
  const sheets = new Map<string, HTMLElement>();
  const names = (card: HTMLElement, key: string, concepts: readonly AtlasConcept[], topicId: string | null) => conceptNames(card, {
    view, graph, key, ids: concepts.map(({ id }) => id), first: NAMES_IN_A_TOPIC, attribute: 'data-topic-concept',
    open: (id) => openConcept(view, id),
    preview: (id) => {
      const others = (topics.topicsByConcept.get(id) ?? []).filter((topic) => topic.id !== topicId).map(({ title }) => title);
      const card = preview(id);
      return card && others.length ? { ...card, facts: [...(card.facts ?? []), ['Also in', others.join(', ')]] } : card;
    },
  });
  const field = (id: string, title: string): { readonly sheet: HTMLElement; readonly head: HTMLElement } => {
    const sheet = parent.createDiv({ cls: 'sd-sheet sd-atlas-topic-group', attr: { 'data-thematic-group': id, tabindex: '-1' } });
    const head = sheet.createDiv({ cls: 'sd-section-head' });
    head.createEl('h2', { cls: 'sd-heading', text: title });
    sheets.set(id, sheet);
    return { sheet, head };
  };

  for (const group of topics.groups) {
    const { sheet, head } = field(group.id, group.title);
    const ordered = group.topics.some((topic) => topic.concepts.some(({ id }) =>
      graph.prerequisiteEdges.get(id)?.length || graph.dependentEdges.get(id)?.length));
    const way = head.createEl('button', { cls: 'sd-way is-clickable', attr: { type: 'button', 'data-los-focus-id': `field:${group.id}` } });
    way.createSpan({ text: ordered ? 'Map' : 'List', attr: { 'aria-hidden': 'true' } });
    labelControl(way, `${ordered ? 'Map' : 'List'} of ${group.title}`);
    chevron(way);
    way.addEventListener('click', () => {
      view.selectedElementId = `field:${group.id}`;
      openAtlasPart(view, group.id);
    });
    const grid = sheet.createDiv({ cls: 'sd-atlas-topic-grid' });
    for (const topic of group.topics) {
      const card = grid.createDiv({ cls: 'sd-atlas-topic-card', attr: { 'data-topic-id': topic.id } });
      const top = card.createDiv({ cls: 'sd-atlas-topic-top' });
      const name = top.createEl('h3').createEl('button', {
        cls: 'sd-atlas-topic-name is-clickable', text: topic.title,
        attr: { type: 'button', 'data-open-topic': topic.id, 'data-los-focus-id': `topic:${topic.id}` },
      });
      name.addEventListener('click', () => {
        view.selectedElementId = `topic:${topic.id}`;
        openAtlasPart(view, topic.id);
      });
      name.setAttr('aria-label', `Open topic · ${topic.title}`);
      top.createSpan({ cls: 'sd-row-facts', text: plural(topic.conceptCount, 'concept') });
      names(card, topic.id, topic.concepts, topic.id);
    }
  }
  // A concept without a topic is said, never left out.
  if (topics.unassigned.length) {
    const { sheet } = field('unassigned', 'Without a topic');
    sheet.addClass('sd-atlas-topic-unassigned');
    names(sheet, 'unassigned', topics.unassigned, null);
  }
  if (!sheets.size) parent.createEl('p', { cls: 'sd-quiet sd-inset', text: 'No concepts are in the Atlas yet.' });
  return pageIndex(root, contents, 'Fields of the Atlas', [
    ...topics.groups.map((group) => ({ label: group.title, count: plural(group.topics.length, 'topic'), part: () => sheets.get(group.id) })),
    ...(topics.unassigned.length ? [{ label: 'Without a topic', count: plural(topics.unassigned.length, 'concept'), part: () => sheets.get('unassigned') }] : []),
  ]);
}

/* ──────────────────────────────── by module ────────────────────────────── */

interface Course {
  readonly module: ProjectionRecord;
  readonly id: string;
  readonly part: AtlasPart;
}

function courseRow(parent: HTMLElement, view: AtlasScreenHost, { module, id, part }: Course): void {
  const row = deskRow(parent, 'sd-module-row sd-atlas-mod-card', null, () => {
    view.selectedElementId = `course:${id}`;
    view.go({ concept: null, module: id, lens: 'prerequisites' });
  });
  row.setAttrs({ 'data-cover': coverOf(module), 'data-module-id': id, 'data-los-focus-id': `course:${id}` });
  row.createSpan({ cls: 'sd-object', attr: { 'data-object': 'book', 'aria-hidden': 'true' } });
  const copy = row.createDiv({ cls: 'sd-row-copy' });
  copy.createEl('strong', { cls: 'sd-row-title', text: moduleLongTitle(module) });
  copy.createDiv({ cls: 'sd-row-facts', text: [plural(part.ids.length, 'concept'), part.from].filter(Boolean).join(' ') });
}

function renderCourses(parent: HTMLElement, { view, graph, topics }: Start): void {
  const courses = view.plugin.store.modules()
    .filter((module) => !module.compatibility_only)
    .flatMap((module): Course[] => {
      const id = asString(module.id);
      return id ? [{ module, id, part: modulePart(view, graph, topics, id) }] : [];
    })
    .sort((a, b) => b.part.ids.length - a.part.ids.length || compareStrings(moduleLongTitle(a.module), moduleLongTitle(b.module)));
  const open = courses.filter(({ module }) => module.is_actionable === true);
  const mapped = open.filter(({ part }) => part.ids.length);
  const empty = open.filter(({ part }) => !part.ids.length);
  const earlier = courses.filter(({ module, part }) => module.is_actionable !== true && part.ids.length);

  if (mapped.length) {
    const sheet = parent.createDiv({ cls: 'sd-sheet sd-list-sheet' });
    sheet.createDiv({ cls: 'sd-group-head' }).createEl('h2', { cls: 'sd-heading', text: 'Revise a module' });
    for (const course of mapped) courseRow(sheet, view, course);
  } else parent.createEl('p', { cls: 'sd-quiet sd-inset', text: 'No open module has concepts yet.' });
  if (empty.length) {
    const words = parent.createDiv({ cls: 'sd-concept-chips sd-inset' });
    words.createSpan({ text: 'No concepts yet: ' });
    for (const { module, id } of empty) runningName(words, moduleName(module), () => view.go({ concept: null, module: id, lens: 'prerequisites' }));
  }
  if (earlier.length) {
    const fold = disclosure(parent, `Closed modules (${earlier.length})`, 'sd-fold sd-more-modules', foldState(view, 'closed'));
    const sheet = fold.createDiv({ cls: 'sd-sheet sd-list-sheet' });
    for (const course of earlier) courseRow(sheet, view, course);
  }
}

/** A fold that stays as the reader left it, also after Back. */
function foldState(view: AtlasScreenHost, key: string, opened: () => unknown = () => undefined): { readonly open: boolean; onToggle(open: boolean): void } {
  return {
    open: view.concepts.disclosures.get(key) === true,
    onToggle: (open) => { view.concepts.disclosures.set(key, open); if (open) opened(); },
  };
}

/* ─────────────────────────────── the side column ───────────────────────── */

function renderSide(side: HTMLElement, { view, graph, topics, preview }: Start, live: readonly AtlasConcept[]): void {
  const { plugin } = view;
  const { store, nav, settings } = plugin;
  const conceptRow = (group: HTMLElement, id: string) =>
    peek(sideRow(group, conceptLabel(graph, id), () => openConcept(view, id)), () => preview(id));

  const shared = bridges(graph);
  if (shared.length) {
    const open = () => view.go({ concept: null, module: null, lens: 'bridges' });
    const group = sideGroup(side, 'In more than one module', open);
    for (const { concept } of shared.slice(0, SIDE_ROWS)) conceptRow(group, concept.id);
    if (shared.length > SIDE_ROWS) moreRow(group, 'View all shared concepts', open);
  }

  const ideas = store.gardenEntries();
  if (ideas.length) {
    const group = sideGroup(side, 'From your Garden', () => nav.openGarden());
    for (const idea of ideas.slice(0, 3)) sideRow(group, asLabel(idea, 'Garden seed'), () => nav.openGarden(idea.id));
  }

  const questions = openQuestions(collectQuestions(store, graph));
  if (questions.length) {
    const group = sideGroup(side, 'Your open questions');
    growingList(group, view.leaf, 'questions', questions, SIDE_ROWS, (question) => {
      const target = question.targetPresent ? questionDestination(question.target) : null;
      const note = store.get(question.noteId);
      return sideRow(group, question.title, () => (target ? openConcept(view, target) : note && nav.openRecord(note)),
        { under: targetSentence(graph, question.target) });
    });
  }

  const bare = live.filter((concept) => !asText(concept.record?.description)).length;
  const alone = live.filter(({ id }) => [graph.prerequisiteEdges, graph.dependentEdges, graph.semanticEdges].every((edges) => !edges.get(id)?.length)).length;
  const checks = sideGroup(side, 'Check the Atlas', () => view.go({ concept: null, module: null, lens: 'diagnostics' }));
  for (const [count, words] of [[bare, 'without a definition'], [alone, 'not connected yet'], [topics.unassigned.length, 'without a topic']] as const) {
    if (count) checks.createEl('p', { cls: 'sd-note', text: `${plural(count, 'concept')} ${words}` });
  }
  if (settings.showAiRecommendation && (bare || alone)) {
    sideRow(checks, 'Ask the agent to fill this in', () => plugin.askAiScoped(
      `Help close Atlas authoring gaps: ${bare} concepts without definitions and ${alone} unconnected concepts.`,
      { kind: 'atlas-gaps', no_definition_count: String(bare), isolated_count: String(alone), open_questions_count: String(questions.length) },
    ));
  }
  renderBoards(side, view);
}

const BOARD_KINDS: ReadonlyArray<readonly [kind: string, title: string]> = [
  ['global', 'Everything'], ['semester', 'Semesters'], ['domain', 'Areas'], ['module', 'Modules'], ['lecture', 'Lectures'], ['exam', 'Exams'],
];

/** The same concepts on canvases he can arrange. Their age is looked up only once they are on show. */
function renderBoards(side: HTMLElement, view: AtlasScreenHost): void {
  const { store } = view.plugin;
  const boards = view.boardCatalog();
  if (!boards.length) return;
  let drawn = false;
  const draw = () => {
    if (drawn) return;
    drawn = true;
    body.createEl('p', { cls: 'sd-note', text: 'The same concepts on a canvas, where you can move them.' });
    for (const [kind, title] of BOARD_KINDS) {
      const group = boards.filter((board) => board.kind === kind);
      if (!group.length) continue;
      body.createEl('h4', { cls: 'sd-side-label', text: title });
      growingList(body, view.leaf, `boards:${kind}`, group, 3, (board) => {
        const record = store.get(board.id);
        const module = kind === 'lecture' ? store.get(asString(record?.module_id) ?? '') : null;
        const lecture = kind === 'lecture' && record ? unitLabel(record, module) : null;
        const row = sideRow(body, lecture?.title ?? (kind === 'module' && record ? moduleName(record) : board.title ?? board.id),
          () => view.openAtlasBoard(board), {
            under: lecture ? [moduleName(module), lecture.place].filter(Boolean).join(', ') : '',
            fact: board.concept_count ? String(board.concept_count) : '',
          });
        boardAge(body, view, board);
        return row;
      });
    }
  };
  const state = foldState(view, 'boards', () => draw());
  const body = disclosure(side, 'Boards to arrange', 'sd-fold', state);
  if (state.open) draw();
}
