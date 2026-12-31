/**
 * One part of the Atlas on its own page: a module, a field, a topic, or what
 * several modules share. The map shows which concept comes before which. The list
 * is a glossary: every concept with its definition, in the order the lectures or
 * topics bring them.
 *
 * All of them are the same page, so it only has to be learnt once.
 */
import { button, plural } from '../../components';
import { boardAge } from '../../features/atlas/board-age';
import {
  bridges,
  conceptLabel,
  EMPTY_FILTERS,
  evidenceFor,
  filterRelations,
  modulesFor,
  type AtlasGraph,
} from '../../features/atlas/graph';
import { newDraft, renderRelationEditor } from '../../features/atlas/relation-editor';
import type { AtlasThematicGroup, AtlasTopic, AtlasTopicsModel } from '../../features/atlas/topics';
import type { ProjectionRecord } from '../../contracts/manifest';
import { contentsWords } from '../../features/module/labels';
import { nonNull, normalizeUnitRecord, orderModuleUnits, readModuleRecord, type UnitRecordView } from '../../features/module/model';
import { asString, asText } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { agentMenu, type AgentMenuItem } from './agent-menu';
import { renderConceptMap } from './concept-map';
import { conceptNames } from './concept-names';
import type { OrderLink } from './order-layout';
import { pageIndex } from './page-index';
import {
  deskHead, deskHeading, deskPage, deskRow, deskTabs, growingList, moduleLongTitle, moduleName, pullDown, searchField, sideGroup,
  sideRow, textLink, unitLabel, type Choice, type Crumb, type UnitLabel,
} from './parts';
import { peek } from './peek';
import { conceptPeeks, listed } from './peek-cards';

export type PartView = 'map' | 'list';
type Only = 'all' | 'no-definition' | 'not-connected';

const views = new WeakMap<object, Map<string, PartView>>();
interface PartSearch { query: string; only: Only }
const searches = new WeakMap<object, Map<string, PartSearch>>();

/** Map or list, remembered for each part and pane. */
export function setPartView(leaf: object, key: string, value: PartView): void {
  views.set(leaf, (views.get(leaf) ?? new Map<string, PartView>()).set(key, value));
}

interface PartGroup {
  readonly title: string;
  /** What stands at the right of the heading, such as the lecture's number. */
  readonly fact?: string;
  readonly ids: readonly string[];
  readonly unitId?: string;
  readonly repeated?: ReadonlySet<string>;
  /** The lecture or topic itself. */
  readonly open?: () => unknown;
}

export interface AtlasPart {
  readonly key: string;
  readonly title: string;
  readonly crumbs: readonly Crumb[];
  /** Where its concepts come from: "from 11 lectures", "in 5 topics". */
  readonly from: string;
  readonly ids: readonly string[];
  readonly groups: readonly PartGroup[];
  /** The module kept in the address when a concept opens from here. */
  readonly module: string | null;
  readonly under: (id: string) => string;
  /** The same line for a concept that belongs to another part. */
  readonly elsewhere: (id: string) => string;
  /** What it shows first. Without a word here, the map when there is an order to draw. */
  readonly starts?: PartView;
}

/* ───────────────────────── what belongs to a part ─────────────────────── */

/** Go to a field or topic, or back to the start page. Back returns to the place this was opened from. */
export function openAtlasPart(view: AtlasScreenHost, id: string | null): void {
  view.plugin.router.recordLocalStep(view.leaf);
  view.concepts.homeAxis = 'topics';
  view.concepts.selectedTopic = id;
  view.render();
  view.contentEl.scrollTop = 0;
  view.contentEl.querySelector?.<HTMLElement>('h1')?.focus?.({ preventScroll: true });
}

/** The start page itself, wherever in the Atlas the reader is. */
export function openAtlasStart(view: AtlasScreenHost): void {
  const { concept, module, lens } = view.state;
  if (!concept && !module && lens === 'prerequisites') { openAtlasPart(view, null); return; }
  view.concepts.selectedTopic = null;
  view.go({ concept: null, module: null, lens: 'prerequisites' });
}

function modulesOf(view: AtlasScreenHost, graph: AtlasGraph, id: string): string {
  return listed(modulesFor(graph, id).map((module) => moduleName(view.plugin.store.get(module.id))));
}

/** "Lecture 5", "Lectures 5 and 7", "Session 2 and 4 more": where a concept is taught, on one line. */
function placeWords(places: readonly UnitLabel[]): string {
  const [first] = places;
  if (!first) return '';
  if (places.length === 1) return first.place;
  const word = first.number ? first.place.replace(/\s*\d+$/, '') : '';
  if (!word || places.some(({ place, number }) => place !== `${word} ${number}`)) return `${first.place} and ${places.length - 1} more`;
  return `${word === 'Kapitel' ? word : `${word}s`} ${listed(places.map(({ number }) => number ?? ''), 3)}`;
}

export function modulePart(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel, moduleId: string): AtlasPart {
  const { store } = view.plugin;
  const record = store.get(moduleId) ?? null;
  const module = readModuleRecord(record, moduleId);
  const units: readonly UnitRecordView[] = module
    ? orderModuleUnits(module, store.unitsFor(moduleId, null).map((row) => normalizeUnitRecord(row)).filter(nonNull))
    : [];
  const ids = graph.conceptsByModule.get(moduleId) ?? [];
  const taught = new Map(ids.map((id) => {
    const named = new Set(evidenceFor(graph, moduleId, id).map((row) => asString(row.unit_id)));
    const places = units.filter((unit) => named.has(unit.id));
    // An exam block goes through everything again. It is a place only for what no lecture teaches.
    const lessons = places.filter((unit) => unit.record.kind !== 'exam-block');
    return [id, { lessons, first: lessons[0] ?? places[0] ?? null }] as const;
  }));
  const label = (unit: UnitRecordView) => unitLabel(unit.record, record);
  const rest = ids.filter((id) => !taught.get(id)?.first);
  const lessons = units.filter((unit) => ids.some((id) => taught.get(id)?.lessons.includes(unit)));
  const contents = contentsWords(lessons.map((unit) => unit.record));
  return {
    key: moduleId,
    title: record ? moduleLongTitle(record) : moduleId,
    crumbs: [{ label: record ? moduleName(record) : moduleId }],
    from: contents ? `from ${contents}` : '',
    ids,
    module: moduleId,
    under: (id) => placeWords((taught.get(id)?.lessons ?? []).map(label)),
    elsewhere: (id) => modulesOf(view, graph, id) || (topics.topicsByConcept.get(id)?.[0]?.title ?? ''),
    groups: [
      ...units.map((unit): PartGroup => {
        const { title, place, number } = label(unit);
        return {
          title,
          fact: number ? place : '',
          unitId: unit.id,
          ids: ids.filter((id) => taught.get(id)?.first === unit || taught.get(id)?.lessons.includes(unit)),
          ...(unit.record.kind === 'exam-block' ? {} : {
            repeated: new Set(ids.filter((id) => taught.get(id)?.lessons.includes(unit) && taught.get(id)?.first !== unit)),
          }),
          open: () => view.plugin.nav.openUnit(unit.id),
        };
      }),
      { title: units.length ? 'In no lecture yet' : '', ids: rest },
    ].filter((group) => group.ids.length),
  };
}

function fieldPart(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel, field: AtlasThematicGroup): AtlasPart {
  return {
    key: field.id,
    title: field.title,
    crumbs: [{ label: field.title }],
    from: `in ${plural(field.topics.length, 'topic')}`,
    ids: [...new Set(field.topics.flatMap((topic) => topic.concepts.map(({ id }) => id)))],
    module: null,
    under: (id) => modulesOf(view, graph, id),
    elsewhere: (id) => topics.topicsByConcept.get(id)?.[0]?.domainTitle ?? '',
    groups: field.topics.map((topic) => ({ title: topic.title, ids: topic.concepts.map(({ id }) => id), open: () => openAtlasPart(view, topic.id) })),
  };
}

function topicPart(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel, topic: AtlasTopic): AtlasPart {
  const field = topics.groups.find((group) => group.id === topic.domainId);
  const ids = topic.concepts.map(({ id }) => id);
  return {
    key: topic.id,
    title: topic.title,
    crumbs: [...(field ? [{ label: field.title, go: () => openAtlasPart(view, field.id) }] : []), { label: topic.title }],
    from: '',
    ids,
    module: null,
    under: (id) => modulesOf(view, graph, id),
    elsewhere: (id) => topics.topicsByConcept.get(id)?.[0]?.title ?? '',
    groups: [{ title: '', ids }],
  };
}

/** The part of a long title before its explanation: "Polars fluency" of "Polars fluency, with pandas behaviour". */
const shortName = (module: ProjectionRecord | null | undefined): string => moduleName(module).split(/,\s|:\s/)[0] ?? '';

/** What more than one module teaches, grouped by the modules that do. Seen from one module, or from all. */
function sharedPart(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel, moduleId: string | null): AtlasPart {
  const { store } = view.plugin;
  const groups = new Map<string, { readonly title: string; readonly ids: string[] }>();
  for (const { concept, modules } of bridges(graph)) {
    if (moduleId && !modules.some(({ id }) => id === moduleId)) continue;
    const title = listed(modules.map(({ id }) => shortName(store.get(id))), 4);
    const group = groups.get(title) ?? { title, ids: [] };
    groups.set(title, group);
    group.ids.push(concept.id);
  }
  const title = 'In more than one module';
  return {
    key: `shared:${moduleId ?? ''}`,
    title,
    crumbs: [...(moduleId ? [{ label: moduleName(store.get(moduleId)), go: () => view.go({ concept: null, module: moduleId, lens: 'prerequisites' }) }] : []), { label: title }],
    from: '',
    ids: [...groups.values()].flatMap(({ ids }) => ids),
    groups: [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || compareStrings(a.title, b.title)),
    module: null,
    under: (id) => modulesOf(view, graph, id),
    elsewhere: (id) => modulesOf(view, graph, id) || (topics.topicsByConcept.get(id)?.[0]?.title ?? ''),
    starts: 'list',
  };
}

interface Connections {
  readonly links: readonly OrderLink[];
  readonly away: ReadonlySet<string>;
  /** Everything in this part that has a connection of any kind. */
  readonly joined: ReadonlySet<string>;
  readonly total: number;
}

/** What is recorded between the concepts of a part, and the steps that lead into it or out of it. */
function connectionsOf(graph: AtlasGraph, ids: readonly string[]): Connections {
  const inside = new Set(ids);
  const links: OrderLink[] = [];
  const away = new Set<string>();
  const joined = new Set<string>();
  let total = 0;
  for (const edge of filterRelations(graph, '', EMPTY_FILTERS)) {
    const ends = [edge.from, edge.to];
    if (!ends.some((id) => inside.has(id))) continue;
    total += 1;
    for (const id of ends) if (inside.has(id)) joined.add(id);
    if (edge.layer !== 'strict' || !edge.prerequisiteId || !edge.dependentId) continue;
    links.push({ from: edge.prerequisiteId, to: edge.dependentId });
    for (const id of ends) if (!inside.has(id)) away.add(id);
  }
  return { links, away, joined, total };
}

/* ──────────────────────────────── the page ────────────────────────────── */

const hasDefinition = (graph: AtlasGraph, id: string): boolean => Boolean(asText(graph.conceptById.get(id)?.record?.description));

function asksFor(view: AtlasScreenHost, graph: AtlasGraph, part: AtlasPart, { links, joined }: Connections): AgentMenuItem[] {
  const { plugin } = view;
  if (!part.module || !plugin.settings.showAiRecommendation) return [];
  const total = part.ids.length;
  const defined = part.ids.filter((id) => hasDefinition(graph, id)).length;
  const connected = part.ids.filter((id) => joined.has(id)).length;
  const facts = {
    module_id: part.module,
    module_title: moduleName(plugin.store.get(part.module)),
    concept_count: String(total),
    defined_count: String(defined),
    connected_count: String(connected),
  };
  const missing = [total - defined && `${total - defined} without a definition`, total - connected && `${total - connected} not connected`].filter(Boolean);
  return [
    ...(total ? [{
      label: 'Check this map',
      note: 'Looks for missing or wrong connections',
      run: () => plugin.askAiScoped(
        `Review and improve the Atlas concept map for ${facts.module_title} (${part.module}): ${total} concepts (${defined} defined, ${connected} connected, ${links.length} intra-module prerequisite edges).`,
        { kind: 'atlas-module-map', ...facts },
      ),
    }] : []),
    ...(!total || missing.length ? [{
      label: total ? 'Fill what is missing' : 'Find its concepts',
      note: total ? missing.join(', ') : 'Reads the lectures and suggests them',
      run: () => plugin.askAiScoped(
        `Help map concepts, definitions, and prerequisite links for ${facts.module_title} (${part.module}). Currently ${total} concepts (${defined} defined, ${connected} connected).`,
        { kind: 'atlas-map-module', ...facts },
      ),
    }] : []),
  ];
}

function renderPart(view: AtlasScreenHost, graph: AtlasGraph, part: AtlasPart): void {
  const { store, nav } = view.plugin;
  const connections = connectionsOf(graph, part.ids);
  const shown = views.get(view.leaf)?.get(part.key) ?? part.starts ?? (connections.links.length ? 'map' : 'list');
  const connect = () => { view.editor = newDraft(); view.render(); };

  const root = deskPage(view.contentEl, 'atlas-part', store);
  const home = () => openAtlasStart(view);
  const actions = deskHead(root, [{ label: 'Atlas', go: home }, ...part.crumbs], view, part.ids.length
    ? (slot) => deskTabs<PartView>(slot, root, `Show ${part.title} as`, [['map', 'Map'], ['list', 'List']], shown, (next) => {
      setPartView(view.leaf, part.key, next);
      view.render();
    })
    : null);
  const asks = asksFor(view, graph, part, connections);
  if (asks.length) agentMenu(actions, part.title, asks, [{ label: 'Connect two concepts yourself', note: 'Add a connection by hand', run: connect }]);
  else button(actions, 'Add a connection', connect, 'quiet').addClass('sd-atlas-add');

  const head = root.createDiv({ cls: 'sd-title-row sd-atlas-mod-head' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: part.title, attr: { tabindex: '-1' } });
  if (part.ids.length) copy.createDiv({
    cls: 'sd-facts',
    text: [
      [plural(part.ids.length, 'concept'), part.from].filter(Boolean).join(' '),
      connections.total ? `joined by ${plural(connections.total, 'connection')}` : '',
    ].filter(Boolean).join(', '),
  });
  const { module } = part;
  if (module) button(head.createDiv({ cls: 'sd-title-tools' }), 'Open the module', () => nav.openModule(module), 'quiet');
  if (view.editor) renderRelationEditor(root, view, graph, view.editor);

  if (!part.ids.length) {
    root.createEl('p', {
      cls: 'sd-quiet sd-inset',
      text: part.module
        ? 'No concept belongs to this module yet. They appear here once its lectures, notes or study plans name them.'
        : 'No concept is taught in more than one module yet.',
    });
    return;
  }
  const saved = searches.get(view.leaf) ?? new Map<string, PartSearch>();
  const search = saved.get(part.key) ?? { query: '', only: 'all' };
  saved.set(part.key, search);
  searches.set(view.leaf, saved);
  const tools = root.createDiv({ cls: 'sd-page-tools' });
  const input = searchField(tools, part.module ? 'Find a concept, definition or lecture' : 'Find a concept or a word in its definition',
    search.query, (value) => { search.query = value; refresh(); });
  const clear = button(tools, 'Clear search', () => { input.value = search.query = ''; refresh(); input.focus(); }, 'quiet');
  let needle = '';
  const matches = (group: PartGroup, id: string) => {
    if (!needle) return true;
    const concept = graph.conceptById.get(id);
    return [conceptLabel(graph, id), ...(concept?.aliases ?? []), asText(concept?.record?.description) ?? '',
      group.title, group.fact ?? ''].some((value) => foldCase(value).includes(needle));
  };
  const locator = root.createDiv({ cls: 'sd-part-locator', attr: { 'aria-live': 'polite' } });
  const refresh = () => {
    needle = foldCase(search.query.trim());
    clear.hidden = !needle;
    if (shown === 'list') { drawList?.(); return; }
    locator.empty();
    const hits = new Set<string>();
    if (!clear.hidden) for (const group of part.groups) {
      for (const id of group.ids) if (matches(group, id)) hits.add(id);
    }
    const cards = new Map<string, HTMLElement>();
    for (const card of Array.from(root.querySelectorAll?.<HTMLElement>('[data-concept-id]') ?? [])) {
      const id = card.getAttribute('data-concept-id') ?? '';
      card.toggleClass('is-found', hits.has(id));
      cards.set(id, card);
    }
    if (clear.hidden) return;
    locator.createSpan({ cls: 'sd-note', text: hits.size ? `${hits.size} ${hits.size === 1 ? 'match' : 'matches'}` : 'No matching concepts' });
    const show = (ids: string[]) => {
      for (const id of ids) {
        const card = cards.get(id);
        textLink(locator, conceptLabel(graph, id), () => {
          if (!card) { openConcept(view, part, id); return; }
          card.focus();
          card.scrollIntoView?.({ block: 'center', inline: 'center' });
        });
      }
    };
    const ids = [...hits];
    show(ids.slice(0, 6));
    if (ids.length > 6) {
      const more = button(locator, `Show all ${ids.length} matches`, () => {
        show(ids.slice(6));
        const firstNew = more.nextElementSibling as HTMLElement | null;
        more.remove();
        firstNew?.focus();
      }, 'quiet');
    }
  };
  const drawList = shown === 'list' ? renderList(root, view, graph, part, connections, tools, search, matches) : null;
  if (!drawList) renderMap(root, view, graph, part, connections, connect);
  refresh();
}

function openConcept(view: AtlasScreenHost, part: AtlasPart, id: string): void {
  view.go({ concept: id, module: part.module && part.ids.includes(id) ? part.module : null, lens: 'prerequisites' });
}

function renderMap(root: HTMLElement, view: AtlasScreenHost, graph: AtlasGraph, part: AtlasPart, { links, away, joined }: Connections, connect: () => void): void {
  const preview = conceptPeeks(view.plugin.store, graph);
  const drawn = new Set(links.flatMap(({ from, to }) => [from, to]));
  if (links.length) {
    const sheet = root.createDiv({ cls: 'sd-sheet sd-part-map', attr: { role: 'group', 'aria-label': 'Learning order' } });
    const top = sheet.createDiv({ cls: 'sd-section-head' });
    top.createEl('h2', { cls: 'sd-heading', text: 'Learning order' });
    top.createSpan({ cls: 'sd-note', text: 'What stands further left comes first' });
    renderConceptMap(sheet, {
      view, graph, links, away, preview,
      under: (id) => (away.has(id) ? part.elsewhere(id) : part.under(id)),
      open: (id) => openConcept(view, part, id),
    });
  }
  const layout = root.createDiv({ cls: 'sd-plan-layout sd-part-rest' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  if (!links.length) {
    const words = main.createEl('p', { cls: 'sd-quiet sd-inset', text: 'No order is recorded between these concepts yet. ' });
    textLink(words, 'Add a connection', connect);
  }
  const names = (title: string, ids: readonly string[]) => {
    if (!ids.length) return;
    const section = main.createDiv({ cls: 'sd-part-names' });
    section.createEl('h2', { cls: 'sd-heading', text: title });
    conceptNames(section, { view, graph, preview, key: `${part.key}:${title}`, ids, open: (id) => openConcept(view, part, id) });
  };
  names('Related, without an order', part.ids.filter((id) => !drawn.has(id) && joined.has(id)));
  names('Not connected yet', part.ids.filter((id) => !drawn.has(id) && !joined.has(id)));
  renderBoards(layout.createDiv({ cls: 'sd-side' }), view, part);
}

/** The same concepts on an Obsidian canvas, where they can be moved around. */
function renderBoards(side: HTMLElement, view: AtlasScreenHost, part: AtlasPart): void {
  const { store } = view.plugin;
  if (!part.module) return;
  const boards = view.boardCatalog();
  const whole = boards.find((entry) => entry.kind === 'module' && entry.id === part.module);
  const lectures = boards.filter((entry) => entry.kind === 'lecture' && entry.parent_id === part.module && entry.concept_count !== 0);
  if (!whole && !lectures.length) return;
  const group = sideGroup(side, 'Boards to arrange');
  group.createEl('p', { cls: 'sd-note', text: 'The same concepts on a canvas, where you can move them.' });
  if (whole) {
    sideRow(group, 'The whole module', () => view.openAtlasBoard(whole));
    boardAge(group, view, whole);
  }
  const module = store.get(part.module);
  growingList(group, view.leaf, `boards:${part.module}`, lectures, 3, (board) => {
    const unit = store.get(board.id);
    const label = unit ? unitLabel(unit, module) : null;
    return sideRow(group, label?.title ?? board.title ?? board.id, () => view.openAtlasBoard(board), label?.number ? { under: label.place } : {});
  });
}

function renderList(
  root: HTMLElement, view: AtlasScreenHost, graph: AtlasGraph, part: AtlasPart, { joined }: Connections,
  tools: HTMLElement, search: PartSearch, matches: (group: PartGroup, id: string) => boolean,
): () => void {
  const { store } = view.plugin;
  const preview = conceptPeeks(store, graph);
  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-mat-side' });
  const undefinedCount = part.ids.filter((id) => !hasDefinition(graph, id)).length;
  const loose = part.ids.filter((id) => !joined.has(id)).length;
  const choices: Choice[] = [['all', 'All concepts']];
  if (undefinedCount) choices.push(['no-definition', `Without a definition (${undefinedCount})`, 'Without a definition']);
  if (loose) choices.push(['not-connected', `Not connected yet (${loose})`, 'Not connected yet']);
  if (choices.length > 1) {
    pullDown(tools, 'Which concepts', choices, search.only, (value) => { search.only = value as Only; draw(); });
  } else search.only = 'all';
  const body = main.createDiv({ cls: 'sd-part-list' });

  function draw(): void {
    body.empty();
    side.empty();
    root.onscroll = null;
    const entries = [];
    const needle = foldCase(search.query.trim());
    const wanted = (id: string) => {
      if (search.only === 'no-definition' && hasDefinition(graph, id)) return false;
      if (search.only === 'not-connected' && joined.has(id)) return false;
      return true;
    };
    for (const group of part.groups) {
      const ids = group.ids.filter((id) => wanted(id) && matches(group, id)).sort((a, b) =>
        Number(group.repeated?.has(a) ?? false) - Number(group.repeated?.has(b) ?? false)
        || compareStrings(conceptLabel(graph, a), conceptLabel(graph, b)));
      if (!ids.length) continue;
      const sheet = body.createDiv({ cls: 'sd-sheet sd-list-sheet', attr: { tabindex: '-1' } });
      if (group.title) sheet.setAttrs({ role: 'region', 'aria-label': [group.fact, group.title].filter(Boolean).join(' · ') });
      entries.push({ label: group.fact || group.title, count: String(ids.length), part: () => sheet });
      if (group.title) {
        const top = sheet.createDiv({ cls: 'sd-group-head' });
        deskHeading(top, group.title, group.open);
        if (group.fact) top.createSpan({ cls: 'sd-row-facts', text: group.fact });
      }
      let placement = '';
      for (const id of ids) {
        const next = group.repeated?.has(id) ? 'Used again' : 'Introduced here';
        if (group.repeated && next !== placement) {
          placement = next;
          sheet.createEl('h3', { cls: 'sd-placement', text: placement });
        }
        const focus = `concept:${id}:${group.unitId ?? group.title}`;
        const row = deskRow(sheet, 'sd-atlas-list-row', null, () => {
          view.selectedElementId = focus;
          openConcept(view, part, id);
        });
        row.setAttr('data-los-focus-id', focus);
        const copy = row.createDiv({ cls: 'sd-row-copy' });
        copy.createEl('strong', { cls: 'sd-row-strong', text: conceptLabel(graph, id) });
        const definition = asText(graph.conceptById.get(id)?.record?.description);
        copy.createDiv({ cls: `sd-gloss${definition ? '' : ' is-missing'}`, text: definition ?? 'No definition yet' });
        if (!joined.has(id)) row.createSpan({ cls: 'sd-row-next', text: 'Not connected yet' });
        peek(row, () => {
          const card = preview(id);
          return card?.facts?.length ? { title: card.title, facts: card.facts } : null;
        });
      }
    }
    pageIndex(root, side, `Parts of ${part.title}`, entries);
    if (part.module && part.groups.length < 2) renderBoards(side, view, part);
    if (!entries.length) body.createEl('p', { cls: 'sd-quiet sd-inset', text: needle ? `Nothing here matches “${search.query.trim()}”.` : 'No concept is left in this choice.' });
  }
  return draw;
}

export function renderDeskAtlasModule(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel, moduleId: string): boolean {
  renderPart(view, graph, modulePart(view, graph, topics, moduleId));
  return true;
}

/** The concepts that join the modules. */
export function renderDeskAtlasShared(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel): boolean {
  renderPart(view, graph, sharedPart(view, graph, topics, view.state.module));
  return true;
}

/** The field or topic the reader narrowed the start page to. False when nothing is chosen, or it is gone. */
export function renderDeskAtlasPart(view: AtlasScreenHost, graph: AtlasGraph, topics: AtlasTopicsModel): boolean {
  const id = view.concepts.selectedTopic;
  const topic = id ? topics.topicById.get(id) : null;
  const field = id ? topics.groups.find((group) => group.id === id) : null;
  if (topic) renderPart(view, graph, topicPart(view, graph, topics, topic));
  else if (field) renderPart(view, graph, fieldPart(view, graph, topics, field));
  return Boolean(topic ?? field);
}
