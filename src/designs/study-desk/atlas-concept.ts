/**
 * One concept, in the order a learner asks: what is it, where does it sit, where
 * do I study it, how do I practise it. Who recorded what, and when, is one fold
 * at the end of the page.
 */
import { revealInScroller } from '../../accessibility/reveal';
import { formatUnderstoodDate, UNDERSTOOD_OFFERED } from '../../application/understood-state';
import { button, disclosure, icon, plural } from '../../components';
import type { ModuleConceptEvidence, ProjectionRecord } from '../../contracts/manifest';
import {
  conceptLabel,
  evidenceFor,
  filtersActive,
  modulesFor,
  neighbourhood,
  type AtlasGraph,
} from '../../features/atlas/graph';
import { bestReference, renderInspector } from '../../features/atlas/inspector';
import { noteWords } from '../../features/atlas/note-words';
import { renderPracticeReview } from '../../features/atlas/practice';
import { newDraft, renderRelationEditor } from '../../features/atlas/relation-editor';
import { applyFocus, renderFilters, renderResultsInto } from '../../features/atlas/shell';
import { buildAtlasTopics, type AtlasTopicsModel } from '../../features/atlas/topics';
import { asLabel, asString, asText } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { agentMenu } from './agent-menu';
import { openAtlasStart } from './atlas-part';
import { conceptNames } from './concept-names';
import { renderConceptHood, renderRelatedIdeas, type ConceptPlace } from './concept-hood';
import {
  chevron,
  coverOf,
  deskHead,
  deskPage,
  deskRow,
  growingList,
  moduleName,
  sideGroup,
  sideRow,
  stageName,
  textLink,
  unitLabel,
  type Crumb,
} from './parts';
import { peek } from './peek';
import { conceptPeeks, lecturePeek, notePeek } from './peek-cards';
import { unitWork } from './study-work';
import { setUnitMode } from './unit-mode';

const PEER_INITIAL_LIMIT = 12;
const STUDY_INITIAL_LIMIT = 6;
const PRACTICE_INITIAL_LIMIT = 4;
const SIDE_INITIAL_LIMIT = 4;
const openRecords = new WeakMap<object, boolean>();
// A detour belongs to this pane. Question identity remains with the practice bank.
const returns = new WeakMap<object, {
  concept: string; module: string | null; note: string; item: string; label: string; bank: string;
}>();

type Ask = (request: string, kind: string) => void;

function evidenceField(row: ModuleConceptEvidence, key: 'unit_id' | 'stage_id' | 'note_id'): string | null {
  const value = (row as unknown as Record<string, unknown>)[key];
  return typeof value === 'string' && value ? value : null;
}

function titleOf(record: ProjectionRecord | null | undefined, id: string): string {
  return record ? asLabel(record) : id;
}

/** Everything the agent can be asked about this concept, in one menu. */
function renderAgentMenu(actions: HTMLElement, { view, graph, id, title }: ConceptPlace, ask: Ask, modules: string): void {
  const aliases = graph.conceptById.get(id)?.aliases ?? [];
  agentMenu(actions, title, [
    {
      label: 'Explain it',
      note: 'In the words of your lectures',
      run: () => ask(`Explain "${title}" (${id}) in the context of my modules (${modules || 'Atlas'}).`, 'atlas-explain-concept'),
    },
    {
      label: 'Write a definition',
      note: 'Short, with its source in your materials',
      run: () => ask(`Draft a concise, cited definition for the concept "${title}" (${id}) using my linked materials.`, 'atlas-draft-definition'),
    },
    {
      label: 'Check the connections',
      note: 'Looks for missing or wrong ones',
      run: () => ask(`Review the prerequisites, dependents, and semantic links for "${title}" (${id}) and suggest any missing or misordered connections.`, 'atlas-check-connections'),
    },
    {
      label: 'Check the names',
      note: 'Other names, or the same idea recorded twice',
      run: () => ask(`Audit the aliases and possible duplicate concept entries for "${title}" (${id}). Current aliases: ${aliases.join(', ') || 'none'}.`, 'atlas-audit-aliases'),
    },
  ], [{ label: 'Connect it yourself', note: 'Add a connection by hand', run: () => { view.editor = newDraft(id); view.render(); } }]);
}

/** The reader's own mark. Pressing it again takes the mark back. */
function renderUnderstoodMark(parent: HTMLElement, { view, id }: ConceptPlace): void {
  if (!UNDERSTOOD_OFFERED) return;
  const { understood } = view.plugin;
  const control = parent.createEl('button', { cls: 'sd-understood is-clickable', attr: { type: 'button' } });
  icon(control.createSpan({ cls: 'sd-understood-check' }), 'check');
  const words = control.createSpan();
  const show = () => {
    const date = understood.mark(id);
    control.setAttr('aria-pressed', String(Boolean(date)));
    words.setText(date ? `Understood on ${formatUnderstoodDate(date)}` : 'Mark as understood');
  };
  control.addEventListener('click', () => { void understood.toggle(id, !understood.mark(id)); });
  understood.ensureLoaded(id, show);
  show();
}

interface StudyPlace {
  /** Lecture first, then the stage inside it: the order he meets them in. */
  readonly order: readonly [string, number];
  readonly module: ProjectionRecord | null;
  /** Back returns to the row by this name (E10). */
  readonly focusId: string;
  readonly label: string;
  readonly title: string;
  readonly where: string;
  readonly unit: ProjectionRecord | null;
  readonly open: () => unknown;
}

/** Every stage and note a module names for this concept, in course order. */
function studyPlaces({ view, graph, id }: ConceptPlace, modules: readonly string[]): StudyPlace[] {
  const { store, nav } = view.plugin;
  return modules.flatMap((moduleId) => {
    const module = store.get(moduleId) ?? null;
    const moduleTitle = titleOf(module, moduleId);
    return evidenceFor(graph, moduleId, id).flatMap((row): StudyPlace[] => {
      const unitId = evidenceField(row, 'unit_id');
      const stageId = evidenceField(row, 'stage_id');
      const noteId = evidenceField(row, 'note_id');
      if (stageId && unitId) {
        const unit = store.get(unitId) ?? null;
        const stage = titleOf(store.stage(stageId) ?? store.get(stageId), stageId);
        const index = (unitWork(store, unitId)?.map.stages ?? []).findIndex((candidate) => candidate.id === stageId);
        return [{
          order: [unitId, index],
          module,
          unit,
          focusId: `evidence:${moduleId}:${unitId}:${stageId}`,
          label: `${moduleTitle}: stage ${stage}`,
          title: stageName(stage),
          where: [moduleName(module), unit ? unitLabel(unit, module).place : unitId, index >= 0 ? `stage ${index + 1}` : ''].filter(Boolean).join(', '),
          open: () => nav.openUnit(unitId, stageId, (leaf) => setUnitMode(leaf, unitId, 'session')),
        }];
      }
      if (!noteId) return [];
      const note = store.get(noteId);
      return [{
        order: ['', 0],
        module,
        unit: null,
        focusId: `evidence:${moduleId}:note:${noteId}`,
        label: `${moduleTitle}: note ${titleOf(note, noteId)}`,
        title: note ? noteWords(note).name : noteId,
        where: `${moduleName(module)}, note`,
        open: () => (note ? nav.openRecord(note) : undefined),
      }];
    }).sort((left, right) => compareStrings(left.order[0], right.order[0]) || left.order[1] - right.order[1]);
  });
}

function renderStudyPlaces(main: HTMLElement, { view, id }: ConceptPlace, places: readonly StudyPlace[]): void {
  const section = main.createDiv({ cls: 'sd-atlas-study' });
  section.createEl('h2', { cls: 'sd-heading', text: 'Where you study it' });
  if (!places.length) {
    section.createEl('p', { cls: 'sd-quiet', text: 'No lecture is linked to this concept yet.' });
    return;
  }
  const list = section.createDiv({ cls: 'sd-atlas-study-items' });
  growingList(list, view.leaf, `study:${id}`, places, STUDY_INITIAL_LIMIT, (place) => {
    const row = list.createEl('button', {
      cls: 'los-item sd-row sd-atlas-study-row is-clickable',
      attr: { type: 'button', 'data-los-focus-id': place.focusId, 'aria-label': place.label },
    });
    row.createSpan({ cls: 'sd-object', attr: { 'aria-hidden': 'true', 'data-object': 'book', 'data-cover': coverOf(place.module) } });
    const copy = row.createDiv({ cls: 'sd-row-copy' });
    copy.createEl('strong', { cls: 'sd-row-strong', text: place.title });
    copy.createDiv({ cls: 'sd-row-facts', text: place.where });
    chevron(row);
    const { unit } = place;
    if (unit) peek(row, () => lecturePeek(view.plugin.store, unit));
    row.addEventListener('click', () => {
      view.selectedElementId = place.focusId;
      void place.open();
    });
    return row;
  });
}

/** Exercise banks and mock exams, with their questions on request. */
function renderPractice(main: HTMLElement, { view, id }: ConceptPlace, notes: readonly ProjectionRecord[]): void {
  if (!notes.length) return;
  const section = main.createDiv({ cls: 'sd-atlas-practice' });
  section.createEl('h2', { cls: 'sd-heading', text: 'Practise it' });
  growingList(section, view.leaf, `practice:${id}`, notes, PRACTICE_INITIAL_LIMIT, (note) => {
    const entry = section.createDiv({ cls: 'sd-atlas-practice-note' });
    const words = noteWords(note);
    const row = deskRow(entry, 'sd-atlas-practice-row', null, () => view.plugin.nav.openRecord(note));
    row.createSpan({ cls: 'sd-object', attr: { 'aria-hidden': 'true', 'data-object': 'sheet' } });
    const copy = row.createDiv({ cls: 'sd-row-copy' });
    copy.createEl('strong', { cls: 'sd-row-strong', text: words.name });
    if (words.under) copy.createDiv({ cls: 'sd-row-facts', text: words.under });
    peek(row, () => notePeek(note));
    entry.setAttr('data-bank', note.id ?? '');
    renderPracticeReview(entry, view.plugin, note, (item, bank) => {
      if (item && note.id) returns.set(view.leaf, {
        concept: id, module: view.state.module, note: note.id, item: item.item_id, label: item.label, bank,
      });
      else if (returns.get(view.leaf)?.note === note.id) returns.delete(view.leaf);
    });
    return row;
  });
}

/** Only when an ability names this concept: an empty section would say nothing. */
function renderAbilities(main: HTMLElement, { view, id }: ConceptPlace): void {
  const { abilityHorizon, nav } = view.plugin;
  abilityHorizon.ensure();
  const abilities = abilityHorizon.current()?.abilities.filter((ability) => ability.concept_ids.includes(id)) ?? [];
  if (!abilities.length) return;
  const section = main.createDiv({ cls: 'sd-atlas-abilities' });
  section.createEl('h2', { cls: 'sd-heading', text: 'What you should be able to do' });
  for (const ability of abilities) {
    const row = deskRow(section, 'sd-atlas-ability-row', null, () => nav.openAbilities({ ability: ability.id, detail: true }));
    const copy = row.createDiv({ cls: 'sd-row-copy' });
    copy.createEl('strong', { cls: 'sd-row-strong', text: ability.title });
    copy.createDiv({
      cls: 'sd-row-facts',
      text: ability.evidence.length ? `${plural(ability.evidence.length, 'recorded attempt')}, ${ability.state}` : 'No attempt recorded yet',
    });
    chevron(row);
  }
}

/** Concepts the same lectures teach. Sharing a lecture says nothing about order (ADR-016). */
function renderPeers(
  main: HTMLElement,
  { view, graph, id, preview }: ConceptPlace,
  modules: readonly string[],
  units: ReadonlySet<string>,
): void {
  const linked = new Set([id]);
  for (const edges of [graph.prerequisiteEdges, graph.dependentEdges, graph.semanticEdges]) {
    for (const edge of edges.get(id) ?? []) {
      linked.add(edge.from);
      linked.add(edge.to);
    }
  }
  const groups = new Map<string, { label: string; ids: Set<string> }>();
  const peers = new Set<string>();
  const { store } = view.plugin;
  for (const moduleId of modules) {
    const module = store.get(moduleId);
    for (const other of graph.conceptsByModule.get(moduleId) ?? []) {
      if (linked.has(other)) continue;
      for (const row of evidenceFor(graph, moduleId, other)) {
        const unitId = evidenceField(row, 'unit_id');
        if (!unitId || !units.has(unitId)) continue;
        const key = `${moduleId}:${unitId}`;
        if (!groups.has(key)) {
          const unit = store.get(unitId);
          const where = unit ? unitLabel(unit, module) : null;
          groups.set(key, { label: [moduleName(module), where?.place, where?.title ?? 'Lecture title unavailable'].filter(Boolean).join(' · '), ids: new Set() });
        }
        groups.get(key)?.ids.add(other);
        peers.add(other);
      }
    }
  }
  if (!peers.size) return;
  const fold = disclosure(main, `Also in the same lecture (${peers.size})`, 'sd-fold sd-atlas-tray');
  fold.createEl('p', { cls: 'sd-note', text: 'They share a lecture with it. That says nothing about the order.' });
  for (const [key, group] of groups) {
    fold.createEl('h3', { cls: 'sd-placement', text: group.label });
    conceptNames(fold, {
      view, graph, preview, key: `peers:${id}:${key}`, ids: [...group.ids], first: PEER_INITIAL_LIMIT,
      attribute: 'data-peer-concept', open: (peer) => view.go({ concept: peer }),
    });
  }
}

/** Who recorded what: sources, questions, retired connections, and the search over all of them. */
function renderRecord(
  main: HTMLElement, { view, graph, id }: ConceptPlace, detailsShown: boolean, banks: readonly ProjectionRecord[],
): void {
  const fold = disclosure(main, 'Sources and history', 'sd-fold sd-atlas-record', {
    open: filtersActive(view.filters) || openRecords.get(view.leaf) === true,
    onToggle: (open) => openRecords.set(view.leaf, open),
  });
  // One details panel at a time: a selected connection has it, under the drawing.
  if (!detailsShown) renderInspector(fold, view, graph, neighbourhood(graph, id, { depth: 1 }),
    new Set(banks.map((note) => note.id ?? '')));
  const tools = fold.createDiv({ cls: 'sd-atlas-record-tools' });
  tools.createEl('h3', { cls: 'los-atlas-section-title', text: 'Find any connection' });
  renderFilters(tools, view, graph);
  renderResultsInto(tools.createDiv({ cls: 'sd-atlas-filtered-results' }), view, graph);
  const connect = button(tools, 'Connect this concept', () => {
    view.inspectorOrigin = 'connect-action';
    view.editor = newDraft(id);
    view.render();
  }, 'quiet');
  connect.setAttr('data-row-key', 'connect-action');
}

function renderSide(
  side: HTMLElement,
  { view, graph, id, title }: ConceptPlace,
  model: AtlasTopicsModel,
  notes: readonly ProjectionRecord[],
  modules: readonly string[],
  units: ReadonlySet<string>,
): void {
  const { store, nav } = view.plugin;
  if (notes.length) {
    const group = sideGroup(side, 'Your notes');
    growingList(group, view.leaf, `notes:${id}`, notes, SIDE_INITIAL_LIMIT, (note) => {
      const words = noteWords(note);
      const row = sideRow(group, words.name, () => nav.openRecord(note), { under: words.under });
      peek(row, () => notePeek(note));
      return row;
    });
  }

  const topics = model.topicsByConcept.get(id) ?? [];
  const topicGroup = sideGroup(side, 'Topics');
  topics.forEach((topic, index) => {
    const row = sideRow(topicGroup, topic.title, () => {
      view.concepts.homeAxis = 'topics';
      view.concepts.selectedTopic = topic.id;
      view.go({ concept: null, module: null, lens: 'prerequisites' });
    });
    row.addClass(index ? 'sd-atlas-topic-tag' : 'sd-atlas-primary-topic');
    row.setAttr(index ? 'data-secondary-topic' : 'data-primary-topic', topic.id);
  });
  if (!topics.length) topicGroup.createEl('p', { cls: 'sd-note', text: 'No topic recorded yet.' });

  const aliases = (graph.conceptById.get(id)?.aliases ?? []).filter((alias) => foldCase(alias) !== foldCase(title));
  if (aliases.length) sideGroup(side, 'Also called').createEl('p', { cls: 'sd-note', text: aliases.join(', ') });

  if (modules.length) {
    const group = sideGroup(side, 'On the map of');
    for (const moduleId of modules) {
      const module = store.get(moduleId);
      sideRow(group, module ? moduleName(module) : moduleId, () => view.go({ concept: null, module: moduleId, lens: 'prerequisites' }));
    }
  }

  const boards = view.boardCatalog().filter((board) => board.kind === 'lecture' && units.has(board.id));
  if (boards.length) {
    const group = sideGroup(side, 'Lecture boards');
    growingList(group, view.leaf, `boards:${id}`, boards, SIDE_INITIAL_LIMIT, (board) => {
      const unit = store.get(board.id);
      const module = store.get(asString(unit?.module_id) ?? '');
      const words = unit ? unitLabel(unit, module) : null;
      return sideRow(group, words?.title ?? board.title ?? board.id, () => void view.openAtlasBoard(board),
        words ? { under: [moduleName(module), words.place].filter(Boolean).join(', ') } : {});
    });
  }

  const wanted = foldCase(title);
  const seeds = store.gardenEntries()
    .filter((entry) => foldCase(`${asLabel(entry)} ${asString(entry.summary) ?? ''}`).includes(wanted));
  if (seeds.length) {
    const group = sideGroup(side, 'From your Garden', () => nav.openGarden());
    for (const seed of seeds.slice(0, 2)) sideRow(group, asLabel(seed, 'Garden seed'), () => nav.openGarden(seed.id));
  }
}

/** The field or topic this concept was opened from, while the pane still holds it. */
function openedFrom({ view, id }: ConceptPlace, topics: AtlasTopicsModel): Crumb[] {
  const from = view.concepts.selectedTopic;
  const topic = (topics.topicsByConcept.get(id) ?? []).find((entry) => entry.id === from || entry.domainId === from);
  if (!topic) return [];
  return [{
    label: topic.id === from ? topic.title : topic.domainTitle,
    go: () => view.go({ concept: null, module: null, lens: 'prerequisites' }),
  }];
}

/** The definition, or an honest line that there is none and what to read instead (ATL-06). */
function renderDefinition(main: HTMLElement, { view, graph, id, title }: ConceptPlace, notes: readonly ProjectionRecord[], ask: Ask): void {
  const { nav, settings } = view.plugin;
  const definition = asText(graph.conceptById.get(id)?.record?.description);
  const lead = main.createDiv({ cls: `sd-atlas-def-card${definition ? '' : ' is-compact'}` });
  if (definition) {
    lead.createEl('p', { cls: 'sd-lede', text: definition });
    return;
  }
  const words = lead.createEl('p', { cls: 'sd-note' });
  words.createSpan({ text: 'No definition is written for this concept yet. ' });
  const reference = bestReference(notes, title);
  if (reference) {
    words.createSpan({ text: 'Read about it in ' });
    textLink(words, noteWords(reference).name, () => nav.openRecord(reference));
    words.createSpan({ text: '. ' });
  }
  if (settings.showAiRecommendation) {
    textLink(words, 'Ask the agent to draft it', () =>
      ask(`Draft a concise, cited definition for "${title}" (${id}) using my linked materials.`, 'atlas-draft-definition'));
  }
}

/**
 * The concept page (Figma 162:2904). Whatever it looks like, it keeps the named
 * stage rows Back returns to (E10), each authored reason word for word and an
 * honest absence (D10, D15), the full connection record with pin, veto, retract,
 * restore, edit and evidence (ADR-024), and the scoped requests to the agent.
 */
export function renderDeskAtlasConcept(view: AtlasScreenHost, graph: AtlasGraph, conceptId: string): boolean {
  const { plugin } = view;
  const { store } = plugin;
  const concept = graph.conceptById.get(conceptId) ?? null;
  const title = concept?.label ?? conceptLabel(graph, conceptId);
  const place: ConceptPlace = { view, graph, id: conceptId, title, preview: conceptPeeks(store, graph) };
  const modules = modulesFor(graph, conceptId).map((module) => module.id);
  const detailsAsked = view.focusInspector;

  const root = deskPage(view.contentEl, 'atlas-concept', store);
  const topics = buildAtlasTopics(store, graph);
  const moduleId = view.state.module;
  const module = moduleId ? store.get(moduleId) : null;
  const actions = deskHead(root, [
    { label: 'Atlas', go: () => openAtlasStart(view) },
    ...(module ? [{ label: moduleName(module), go: () => view.go({ concept: null, module: moduleId, lens: 'prerequisites' }) }] : openedFrom(place, topics)),
    { label: title },
  ], view);

  const moduleNames = modules.map((id) => { const record = store.get(id); return record ? moduleName(record) : id; }).join(', ');
  const ask: Ask = (request, kind) => {
    void plugin.askAiScoped(request, {
      kind,
      concept_id: conceptId,
      concept_title: title,
      modules: moduleNames,
      aliases: (concept?.aliases ?? []).join(', '),
      prerequisites: (graph.prerequisiteEdges.get(conceptId) ?? []).map((edge) => edge.prerequisiteId ?? edge.from).join(', '),
      dependents: (graph.dependentEdges.get(conceptId) ?? []).map((edge) => edge.dependentId ?? edge.to).join(', '),
    });
  };
  renderAgentMenu(actions, place, ask, moduleNames);

  if (concept?.deprecatedRecord) {
    const replacement = asString(concept.deprecatedRecord.replaced_by);
    const callout = root.createDiv({ cls: 'sd-callout' });
    callout.createSpan({ text: replacement ? 'This concept is no longer used. It was replaced by ' : 'This concept is no longer used.' });
    if (replacement) textLink(callout, conceptLabel(graph, replacement), () => view.go({ concept: replacement, module: null }));
  }
  if (view.editor) renderRelationEditor(root, view, graph, view.editor);

  const layout = root.createDiv({ cls: 'sd-plan-layout sd-atlas-concept-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-atlas-concept-side' });

  const head = main.createDiv({ cls: 'sd-title-row' });
  head.createDiv({ cls: 'sd-title-copy' })
    .createEl('h1', { cls: 'sd-title', text: title, attr: { tabindex: '-1', 'data-atlas-focus-heading': 'true' } });
  renderUnderstoodMark(head.createDiv({ cls: 'sd-title-tools' }), place);

  // The notes about this concept first, then his own before the agent's.
  const wanted = foldCase(title);
  const rank = (note: ProjectionRecord) => (foldCase(asLabel(note)).includes(wanted) ? 0 : 3)
    + (note.authorship === 'user' ? 0 : note.authorship === 'mixed' ? 1 : 2);
  const notes = store.of('note')
    .filter((note) => Array.isArray(note.concepts) && note.concepts.includes(conceptId))
    .sort((left, right) => rank(left) - rank(right) || compareStrings(asLabel(left), asLabel(right)));
  const practice = notes.filter((note) => note.role === 'exercise-bank' || note.role === 'mock-exam');
  const units = new Set(modules.flatMap((id) => evidenceFor(graph, id, conceptId)
    .flatMap((row) => evidenceField(row, 'unit_id') ?? [])));

  const back = returns.get(view.leaf);
  if (back && back.concept !== conceptId && store.get(back.note)?.concepts?.includes(back.concept)
      && plugin.practiceState.noteState(back.note).selectedQuestion === back.item) {
    button(main, `Return to question ${back.label} · ${back.bank}`, async () => {
      const leaf = await plugin.nav.openAtlas({
        concept: back.concept, module: back.module, lens: 'prerequisites',
      }, view.leaf);
      if (leaf !== view.leaf) return;
      const bank = Array.from(root.querySelectorAll<HTMLElement>('[data-bank]')).find((node) => node.getAttribute('data-bank') === back.note);
      const prompt = Array.from(bank?.querySelectorAll<HTMLElement>('[data-question-id]') ?? [])
        .find((node) => node.getAttribute('data-question-id') === back.item);
      prompt?.focus();
      prompt?.scrollIntoView?.({ block: 'center' });
    }, 'quiet').addClass('sd-return-question');
  }
  renderDefinition(main, place, notes, ask);
  const details = renderConceptHood(main, place);
  renderRelatedIdeas(main, place);
  renderStudyPlaces(main, place, studyPlaces(place, modules));
  renderPractice(main, place, practice);
  renderAbilities(main, place);
  renderPeers(main, place, modules, units);
  renderRecord(main, place, Boolean(details), practice);
  renderSide(side, place, topics, notes.filter((note) => !practice.includes(note)), modules, units);

  applyFocus(root, view);
  if (detailsAsked && details) revealInScroller(root, details, details, root.querySelector?.<HTMLElement>('.sd-toolbar'));
  return true;
}
