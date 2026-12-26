/**
 * The modules, and one module as a book opened at its contents.
 *
 * The list groups what is open now, what is left from earlier semesters and what
 * runs beside the degree. A module page names the exam plan or the lecture you
 * can go on with, then lists its lectures like a table of contents.
 */
import { plural } from '../../components';
import { resolveResumeTarget } from '../../features/home/model';
import { todayItems } from '../../features/home/focus';
import { nonNull, normalizeUnitRecord, orderModuleUnits, readModuleRecord, readSourceEntries, type ModuleTab, type UnitRecordView } from '../../features/module/model';
import { examinationLabel } from '../../features/module/logistics';
import { CONTENTS, contentsWords, moduleSemester, semesterWords } from '../../features/module/labels';
import type { ProjectionRecord } from '../../contracts/manifest';
import type { ManifestStore } from '../../manifest-store';
import { asLabel, asRecords, asString, asText } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { LearnScreenHost, ModuleDetailScreenHost, ModuleListScreenHost } from '../screens';
import {
  coverOf, deskHead, deskHeading, deskPage, deskRow, deskTabs, moduleLongTitle, moduleName, moduleState,
  moreRow, searchField, sideGroup, sideRow, stageBars, unitLabel,
} from './parts';
import { currentSemesterKey, unitWork } from './study-work';
import { moduleBook } from './objects';
import { peek } from './peek';
import { conceptPeeks, lecturePeek, modulePeek } from './peek-cards';
import { leadingPlace, modulePlaces, renderPlace } from './module-places';
import { renderExamDates, renderModuleDates, renderModulePlan, renderModuleSources } from './module-tabs';

const AREAS = [
  ['all', 'All'], ['program-bachelors', 'Bachelor’s'], ['program-skills', 'Skills'],
  ['program-job', 'Job'], ['projects', 'Thesis & projects'],
] as const;

type Area = typeof AREAS[number][0];
const moduleFilters = new WeakMap<object, { initial: Area; area: Area }>();

function areaOf(module: ProjectionRecord): string {
  return module.kind === 'project' ? 'projects' : asString(module.area_id) ?? '';
}

export function renderDeskModuleList(view: ModuleListScreenHost): boolean {
  if (view.groupId) return false;
  renderModules(view, 'all', view.query, (query) => { view.query = query; });
  return true;
}

/** Old program and Learn links land on the same screen with their area selected. */
export function renderDeskLearn(view: LearnScreenHost): boolean {
  const area = view.programId === 'program-thesis-projects' ? 'projects' : AREAS.find(([key]) => key === view.programId)?.[0];
  if (!area || area === 'all') return false;
  renderModules(view, area);
  return true;
}

/* ───────────────────────────────── the list ────────────────────────────── */

/** Where a module belongs, for a row that stands among others of its kind. */
function moduleTerm(store: ManifestStore, module: ProjectionRecord): string {
  const semester = moduleSemester(store, module);
  if (semester) return semester;
  if (module.kind === 'project') return '';
  return module.area_id === 'program-job' ? 'Job' : module.area_id === 'program-skills' ? 'Skills' : '';
}

function moduleRow(parent: HTMLElement, store: ManifestStore, module: ProjectionRecord, term: boolean, open: () => unknown): void {
  const id = asString(module.id) ?? '';
  const state = moduleState(store, module);
  const title = moduleLongTitle(module);
  const row = deskRow(parent, 'sd-module-row', `Open module: ${asLabel(module)}${state ? `. ${state}` : ''}`, open);
  row.setAttrs({ 'data-cover': coverOf(module), 'data-record-id': id });
  row.createSpan({ cls: 'sd-object', attr: { 'data-object': 'book', 'aria-hidden': 'true' } });
  const copy = row.createSpan({ cls: 'sd-row-copy' });
  copy.createEl('strong', { cls: 'sd-row-title', text: title });
  const units = store.unitsFor(id);
  const facts = [term ? moduleTerm(store, module) : '', contentsWords(units) || (units.length ? plural(units.length, 'unit') : '')].filter(Boolean).join(', ');
  if (facts) copy.createSpan({ cls: 'sd-row-facts', text: facts });
  const { stages_total: total, stages_complete: done } = store.progress(id);
  const progress = row.createSpan({ cls: 'sd-row-next sd-module-progress' });
  if (total && done) {
    const bars = Math.min(10, total);
    stageBars(progress, bars, done === total ? bars : Math.min(bars - 1, Math.round(bars * done / total)));
  }
  // Open is what every module of this list is, so only another state is said.
  progress.createSpan({ text: module.is_actionable !== true ? state
    : !total ? 'No study plan yet' : done ? `${done} of ${total} stages done` : plural(total, 'stage') });
  peek(row, () => modulePeek(store, module));
}

function renderModules(
  view: ModuleListScreenHost | LearnScreenHost,
  initial: Area,
  query = '',
  onQuery?: (query: string) => void,
): void {
  const { plugin: { store, nav }, leaf } = view;
  let filter = moduleFilters.get(leaf);
  if (!filter || filter.initial !== initial) {
    filter = { initial, area: initial };
    moduleFilters.set(leaf, filter);
  }
  const state = filter;
  const root = deskPage(view.contentEl, 'modules', store);
  let controls = root;
  deskHead(root, [{ label: 'Modules' }], view, (slot) => { controls = slot; });
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Modules' });
  const facts = copy.createDiv({ cls: 'sd-facts' });
  const layout = root.createDiv({ cls: 'sd-plan-layout sd-modules-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main sd-modules-body' });
  const tools = main.createDiv({ cls: 'sd-page-tools' });
  const input = searchField(tools, 'Find a module or lecture', query, (value) => { onQuery?.(value); draw(); });
  const body = main.createDiv({ cls: 'sd-modules-groups' });
  const upcoming = sideGroup(layout.createDiv({ cls: 'sd-side' }), 'Coming up');
  const dates = todayItems(view).filter((item) => item.actionLabel !== 'Open review');
  if (!dates.length) upcoming.createEl('p', { cls: 'sd-note', text: 'No dates ahead' });
  for (const item of dates) {
    const { action } = item;
    if (action) sideRow(upcoming, item.title, () => action(), { under: item.detail });
    else upcoming.createEl('p', { cls: 'sd-note', text: `${item.title}, ${item.detail}` });
  }
  const modules = store.modules().filter((module) => !module.compatibility_only)
    .sort((a, b) => compareStrings(asLabel(a), asLabel(b)));
  const current = currentSemesterKey(store);
  const open = (module: ProjectionRecord) => {
    const id = asString(module.id);
    if (!id) return;
    if ('selectedElementId' in view) view.selectedElementId = id;
    return nav.openModule(id);
  };
  function drawFilters() {
    controls.empty();
    deskTabs(controls, root, 'Module areas', AREAS, state.area, (area) => {
      state.area = area;
      draw();
      drawFilters();
      controls.querySelector?.<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    });
  }

  function draw() {
    body.empty();
    const needle = foldCase(input.value.trim());
    const scoped = modules.filter((module) => state.area === 'all' || areaOf(module) === state.area);
    const lectureMatches = new Map<ProjectionRecord, ProjectionRecord[]>();
    const shown = scoped.filter((module) => {
      const matches = needle && module.id ? store.unitsFor(module.id).filter((unit) => foldCase(asLabel(unit)).includes(needle)) : [];
      if (matches.length) lectureMatches.set(module, matches);
      return !needle || matches.length || foldCase(asLabel(module)).includes(needle);
    });
    const active = shown.filter((module) => module.is_actionable === true);
    const closed = shown.filter((module) => module.is_actionable !== true);
    facts.setText([`${active.length} open`, closed.length && `${closed.length} closed`].filter(Boolean).join(', '));
    if (!shown.length) {
      body.createEl('p', { cls: 'sd-quiet sd-inset', text: needle ? `No module or lecture matches “${input.value.trim()}”.` : 'No modules in this area.' });
      return;
    }

    const academics = active.filter((module) => module.kind === 'academic');
    const currentCourses = current ? academics.filter((module) => module.semester === current) : [];
    const past = academics.filter((module) => !currentCourses.includes(module));
    const projects = active.filter((module) => areaOf(module) === 'projects');
    const tracks = active.filter((module) => !academics.includes(module) && !projects.includes(module));
    const append = (parent: HTMLElement, rows: readonly ProjectionRecord[], term: boolean) => {
      for (const module of rows) {
        moduleRow(parent, store, module, term, () => open(module));
        for (const unit of lectureMatches.get(module) ?? []) {
          const id = asString(unit.id);
          if (!id) continue;
          const label = unitLabel(unit, module);
          const hit = deskRow(parent, 'sd-module-hit', asLabel(unit), () => nav.openUnit(id));
          hit.createSpan({ cls: 'sd-unit-number', text: label.number ?? '' });
          hit.createSpan({ cls: 'sd-row-copy', text: label.title });
          peek(hit, () => lecturePeek(store, unit));
        }
      }
    };
    const semester = store.currentSemester();
    const groups = [
      ['This semester', semester ? semesterWords(asLabel(semester)) : '', currentCourses, false],
      [currentCourses.length ? 'Still open from earlier semesters' : 'Open courses', '', past, true],
      ['Skills and job', '', tracks, true], ['Thesis and projects', '', projects, false],
    ] as const;
    for (const [title, when, rows, term] of groups) {
      if (!rows.length) continue;
      const group = body.createDiv({ cls: 'sd-sheet sd-list-sheet' });
      const head = group.createDiv({ cls: 'sd-group-head' });
      head.createEl('h2', { cls: 'sd-heading', text: title });
      if (when) head.createSpan({ cls: 'sd-row-facts', text: when });
      append(group, rows, term);
    }
    if (closed.length) {
      const details = body.createEl('details', { cls: 'sd-fold sd-more-modules' });
      details.open = Boolean(needle);
      details.createEl('summary', { cls: 'sd-more-summary', text: plural(closed.length, 'closed module') });
      append(details.createDiv({ cls: 'sd-sheet sd-list-sheet' }), closed, true);
    }
  }

  drawFilters();
  draw();
}

/* ──────────────────────────────── one module ───────────────────────────── */

export function renderDeskModuleDetail(view: ModuleDetailScreenHost): boolean {
  const { plugin } = view;
  const record = view.moduleId ? plugin.store.get(view.moduleId) : null;
  const module = readModuleRecord(record, view.moduleId);
  if (!record || !module) return false;
  const tab = view.tab ?? view.defaultTab(module);
  const root = deskPage(view.contentEl, 'module', plugin.store);
  const units = plugin.store.unitsFor(module.id);
  // Each view is called what it holds, and the side column's headings use the same words.
  const names: Readonly<Record<ModuleTab, string>> = {
    units: units.some((unit) => unit.kind === 'lecture') ? 'Lectures' : contentsHeading(units),
    overview: 'Plan',
    resources: 'Materials',
    logistics: module.examination.type ? 'Exam' : 'Facts',
  };
  const tabs = (['units', 'overview', 'resources', 'logistics'] as const).map((key) => [key, names[key]] as const);
  deskHead(root, [{ label: 'Modules', go: () => plugin.nav.openModules() }, { label: moduleName(record) }], view,
    (slot) => deskTabs(slot, root, 'Module sections', tabs, tab, (key) => view.selectTab(key)));

  const head = root.createDiv({ cls: 'sd-module-head' });
  moduleBook(head, record, module.semester.match(/\d{4}/)?.[0]);
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: moduleLongTitle(record) });
  const exam = module.examination.type ? foldFirst(examinationLabel(module.examination.type)) : '';
  const facts = [moduleTerm(plugin.store, record), module.credits ? `${module.credits} LP` : '', exam].filter(Boolean).join(', ');
  if (facts) copy.createDiv({ cls: 'sd-facts', text: facts });
  const layout = root.createDiv({ cls: 'sd-plan-layout sd-modules-layout' });
  if (tab === 'overview') renderModulePlan(layout, view, record, module);
  else if (tab === 'resources') renderModuleSources(layout, view, record, module);
  else if (tab === 'logistics') renderModuleDates(layout, view, module);
  else {
    const main = layout.createDiv({ cls: 'sd-plan-main' });
    const places = modulePlaces(view, module);
    if (places.length) {
      const section = main.createDiv({ cls: 'sd-exam-preparation' });
      const leading = leadingPlace(places);
      for (const place of places) renderPlace(section, view, record, place, place === leading);
    }
    renderContents(main, view, record, module);
    renderModuleSide(layout, view, module);
  }
  return true;
}

function foldFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** "Lectures", "Sessions", "Topics": what the units of this list are called, "Units" when they are mixed. */
function contentsHeading(units: readonly ProjectionRecord[]): string {
  const listed = units.filter((unit) => unit.kind !== 'exam-block');
  const kinds = new Set(listed.map((unit) => asString(unit.kind) ?? ''));
  if (kinds.has('lecture') && !listed.some((unit) => unit.kind === 'topic')) return 'Lectures';
  if (listed.length && listed.every((unit) => /^Session \d/.test(asLabel(unit)))) return 'Sessions';
  return kinds.size === 1 ? CONTENTS[[...kinds][0] ?? '']?.[1] ?? 'Units' : 'Units';
}

function renderModuleSide(
  layout: HTMLElement,
  view: ModuleDetailScreenHost,
  module: NonNullable<ReturnType<typeof readModuleRecord>>,
): void {
  const { plugin } = view;
  const side = layout.createDiv({ cls: 'sd-side sd-modules-side' });

  renderExamDates(side, view, module);
  const workspace = plugin.store.workspacesForModule(module.id).find((row) => row.is_open === true && asText(row.next_action));
  if (workspace) {
    const open = () => view.selectTab('overview');
    const row = sideRow(sideGroup(side, 'Plan', open), asLabel(workspace), open);
    peek(row, () => ({ title: asLabel(workspace), text: asText(workspace.next_action) }));
  }

  // M-02: concept membership and the way into the module's map in the Atlas.
  const conceptIds = [...new Set(
    plugin.store.moduleConceptEdges()
      .filter((edge) => edge.module_id === module.id)
      .map((edge) => edge.concept_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  )];
  const concepts = conceptIds.flatMap((id) => {
    const target = plugin.store.get(id);
    return target ? [{ id, title: asLabel(target) }] : [];
  });
  if (concepts.length) {
    const atlas = () => plugin.nav.openAtlas({ concept: null, module: module.id, lens: 'prerequisites' });
    const group = sideGroup(side, 'Concepts', atlas);
    const preview = conceptPeeks(plugin.store);
    concepts.sort((a, b) => compareStrings(a.title, b.title));
    for (const concept of concepts.slice(0, 6)) {
      const row = sideRow(group, concept.title, () =>
        plugin.nav.openAtlas({ concept: concept.id, module: module.id, lens: 'prerequisites' }));
      peek(row, () => preview(concept.id));
    }
    if (concepts.length > 6) moreRow(group, `${concepts.length - 6} more`, atlas);
  }

  const entries = readSourceEntries(plugin.store.sourceMap(module.id)?.sources);
  if (entries.length) {
    const open = () => view.selectTab('resources');
    sideRow(sideGroup(side, 'Materials', open), `${plural(entries.length, 'source')} for this module`, open);
  }
}

/* ──────────────────────────────── the contents ─────────────────────────── */

/** The table of contents. A module in two parts gets one list for each, so every list counts from one. */
function renderContents(
  main: HTMLElement,
  view: ModuleDetailScreenHost,
  record: ProjectionRecord,
  module: NonNullable<ReturnType<typeof readModuleRecord>>,
): void {
  const { plugin } = view;
  const rows = plugin.store.unitsFor(module.id, view.componentId);
  // An exam-preparation unit has its own card above (UI audit MOD-02).
  const units = orderModuleUnits(module, rows.filter((row) => row.kind !== 'exam-block')
    .map((row) => normalizeUnitRecord(row)).filter(nonNull));
  const longTitle = (id: string) => {
    const part = asRecords(record.components).find((row) => row.id === id);
    return asString(part?.title) ?? asString(part?.short_title) ?? '';
  };
  const parts = module.components.length && !view.componentId
    ? [
      ...module.components.map((part) => ({ title: longTitle(part.id), units: units.filter((unit) => unit.record.component_id === part.id) })),
      { title: 'Both parts together', units: units.filter((unit) => !module.components.some((part) => part.id === unit.record.component_id)) },
    ].filter((part) => part.units.length)
    : [{ title: view.componentId ? longTitle(view.componentId) : contentsHeading(units.map((unit) => unit.record)), units }];
  parts.forEach((part, index) => {
    const sheet = main.createDiv({ cls: 'sd-unit-sheet' });
    const head = sheet.createDiv({ cls: 'sd-section-head' });
    deskHeading(head, part.title || 'Units');
    if (!index && module.components.length) {
      const options: ReadonlyArray<readonly [string, string]> = [['', 'All'], ...module.components.map((row) => [row.id, row.title] as const)];
      deskTabs(head, view.contentEl, 'Module components', options, view.componentId ?? '', (id) => view.selectComponent(id || null));
    }
    if (!part.units.length) sheet.createEl('p', { cls: 'sd-quiet sd-inset', text: view.componentId ? 'Nothing in this part yet.' : 'No lectures recorded yet.' });
    const numbered = part.units.some((unit) => unitLabel(unit.record, record).number);
    for (const unit of part.units.filter((row) => row.status !== 'paused')) renderContentsRow(sheet, view, record, unit, numbered);
    const paused = part.units.filter((row) => row.status === 'paused');
    if (!paused.length) return;
    const fold = sheet.createEl('details', { cls: 'sd-fold los-paused-units' });
    fold.createEl('summary', { text: `Paused (${paused.length})` });
    const body = fold.createDiv({ cls: 'los-disclosure-body' });
    for (const unit of paused) renderContentsRow(body, view, record, unit, numbered);
  });
}

function renderContentsRow(parent: HTMLElement, view: ModuleDetailScreenHost, record: ProjectionRecord, unit: UnitRecordView, numbered: boolean): void {
  const { plugin } = view;
  // Only a pointer Core would resolve marks a row as here: an older projection
  // whose ids disagree on ownership marks nothing.
  const target = resolveResumeTarget(plugin.store);
  const here = Boolean(target.unit) && target.pointer.unit_id === unit.id;
  const work = unitWork(plugin.store, unit.id);
  const total = work?.map.stages.length ?? 0;
  const done = work?.done ?? 0;
  const label = unitLabel(plugin.store.get(unit.id), record);
  const row = deskRow(parent, `sd-unit-row${here ? ' is-here' : ''}`, `Open unit: ${unit.title}`, () => {
    view.selectedElementId = unit.id;
    return plugin.nav.openUnit(unit.id);
  });
  if (numbered) row.createSpan({ cls: 'sd-unit-number', text: label.number ?? '' });
  row.createSpan({ cls: 'sd-unit-title sd-row-title', text: label.title });
  row.createSpan({ cls: 'sd-leader', attr: { 'aria-hidden': 'true' } });
  const progress = !total ? (unit.record.needs_study_map ? 'Needs a study map' : 'No study plan yet')
    : done === total ? 'Done' : done ? `${done} of ${total} done` : plural(total, 'stage');
  row.createSpan({ cls: 'sd-row-next', text: here ? `You are here, ${progress}` : progress });
  row.setAttr('data-record-id', unit.id);
  peek(row, () => lecturePeek(plugin.store, unit.record));
}
