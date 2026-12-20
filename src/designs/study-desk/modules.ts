import { button, filterTabs, icon, plural, projectedExcerpt } from '../../components';
import { resolveResumeTarget } from '../../features/home/model';
import { todayItems } from '../../features/home/focus';
import { MODULE_TABS, nonNull, normalizeUnitRecord, orderModuleUnits, readModuleRecord, readSourceEntries } from '../../features/module/model';
import { examinationLabel } from '../../features/module/logistics';
import { renderModuleUnitGroups } from '../../features/module/detail';
import { examSittings, localToday, sittingText, stageStateWords } from '../../features/module/sittings';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asLabel, asString, asText } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { LearnScreenHost, ModuleDetailScreenHost, ModuleListScreenHost } from '../screens';
import { chevron, coverOf, deskHead, deskPage, deskRow, moduleLongTitle, moduleName, moduleRow, moduleShort, sideGroup, stageBars, textLink, unitLabel } from './parts';
import { currentSemesterKey, unitWork } from './study-work';
import { setUnitMode } from './unit-mode';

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
  deskHead(root, [{ label: 'Modules' }], view);
  const head = root.createDiv({ cls: 'sd-title-row' });
  const copy = head.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Modules' });
  const facts = copy.createDiv({ cls: 'sd-facts' });
  const field = head.createEl('label', { cls: 'sd-search' });
  icon(field.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const input = field.createEl('input', {
    cls: 'sd-search-input',
    attr: { type: 'search', placeholder: 'Find a module or lecture', 'aria-label': 'Find a module or lecture' },
  });
  input.value = query;
  const controls = root.createDiv({ cls: 'sd-title-tools' });
  const layout = root.createDiv({ cls: 'sd-plan-layout sd-modules-layout' });
  const body = layout.createDiv({ cls: 'sd-modules-body' });
  const side = layout.createDiv({ cls: 'sd-side sd-modules-side' });
  const upcoming = sideGroup(side, 'Coming up');
  const dates = todayItems(view).filter((item) => item.actionLabel !== 'Open review');
  if (!dates.length) upcoming.createEl('p', { cls: 'sd-note', text: 'No dates ahead.' });
  for (const item of dates) {
    if (item.action) textLink(upcoming, item.title, item.action);
    else upcoming.createSpan({ text: item.title });
    upcoming.createDiv({ cls: 'sd-row-facts', text: item.detail });
  }
  const modules = store.modules().filter((module) => !module.compatibility_only)
    .sort((a, b) => compareStrings(asLabel(a), asLabel(b)));
  const actionable = modules.filter((module) => module.is_actionable === true);
  const current = currentSemesterKey(store);
  const counts = AREAS.map(([key, label]) => {
    const count = actionable.filter((module) => areaOf(module) === key).length;
    return [key, key === 'all' ? label : `${label} · ${count}`] as const;
  });
  const open = (module: ProjectionRecord) => {
    const id = asString(module.id);
    if (!id) return;
    if ('selectedElementId' in view) view.selectedElementId = id;
    return nav.openModule(id);
  };
  function drawFilters() {
    controls.empty();
    filterTabs(controls, 'Module areas', counts, state.area, (area) => {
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
    facts.setText(`${active.length} open · ${closed.length} closed`);
    if (!shown.length) {
      body.createEl('p', { cls: 'sd-quiet', text: needle ? `No module or lecture matches “${input.value.trim()}”.` : 'No modules in this area.' });
      return;
    }

    const academics = active.filter((module) => module.kind === 'academic');
    const currentCourses = current ? academics.filter((module) => module.semester === current) : [];
    const past = academics.filter((module) => !currentCourses.includes(module));
    const projects = active.filter((module) => areaOf(module) === 'projects');
    const tracks = active.filter((module) => !academics.includes(module) && !projects.includes(module));
    const append = (parent: HTMLElement, rows: readonly ProjectionRecord[]) => {
      for (const module of rows) {
        moduleRow(parent, store, module, () => open(module));
        for (const unit of lectureMatches.get(module) ?? []) {
          const id = asString(unit.id);
          if (!id) continue;
          const hit = deskRow(parent, 'sd-module-hit', asLabel(unit), () => nav.openUnit(id));
          hit.createSpan({ cls: 'sd-row-copy', text: asLabel(unit) });
          chevron(hit);
        }
      }
    };
    const groups = [
      [store.currentSemester() ? `This semester · ${asLabel(store.currentSemester())}` : 'This semester', currentCourses],
      [currentCourses.length ? 'Still open from earlier semesters' : 'Open courses', past],
      ['Skills and job', tracks], ['Thesis and projects', projects],
    ] as const;
    for (const [title, rows] of groups) {
      if (!rows.length) continue;
      const group = body.createDiv({ cls: 'sd-sheet sd-module-list' });
      group.createEl('h2', { cls: 'sd-group-head', text: `${title} · ${rows.length}` });
      append(group, rows);
    }
    if (closed.length) {
      const details = body.createEl('details', { cls: 'sd-more-modules' });
      details.open = Boolean(needle);
      details.createEl('summary', { cls: 'sd-more-summary', text: `${closed.length} closed module${closed.length === 1 ? '' : 's'}` });
      append(details.createDiv({ cls: 'sd-sheet sd-module-list' }), closed);
    }
  }

  input.addEventListener('input', () => { onQuery?.(input.value); draw(); });
  drawFilters();
  draw();
}

export function renderDeskModuleDetail(view: ModuleDetailScreenHost): boolean {
  const { plugin } = view;
  const record = view.moduleId ? plugin.store.get(view.moduleId) : null;
  const module = readModuleRecord(record, view.moduleId);
  if (!record || !module) return false;
  const tab = view.tab ?? view.defaultTab(module);
  const short = moduleShort(record);
  const root = deskPage(view.contentEl, 'module', plugin.store);
  deskHead(root, [{ label: 'Modules', go: () => plugin.nav.openModules() }, { label: moduleName(record) }], view);

  const head = root.createDiv({ cls: 'sd-module-head', attr: { 'data-cover': coverOf(record) } });
  const cover = head.createDiv({ cls: 'sd-book', attr: { 'aria-hidden': 'true' } });
  cover.createDiv({ cls: 'sd-book-title', text: short });
  if (module.semester) cover.createDiv({ cls: 'sd-book-foot', text: module.semester.replace(/^sose-/i, 'Summer ').replace(/^wise-/i, 'Winter ') });
  const copy = head.createDiv({ cls: 'sd-module-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: moduleLongTitle(record) });
  const facts = view.headline(module);
  if (facts) copy.createDiv({ cls: 'sd-facts', text: facts });
  const headControls = copy.createDiv({ cls: 'sd-module-head-controls' });
  filterTabs(headControls, 'Module sections',
    [...MODULE_TABS].sort(([a], [b]) => (a === 'units' ? -1 : b === 'units' ? 1 : 0)), tab, (key) => view.selectTab(key));
  const orderedAll = orderModuleUnits(
    module,
    plugin.store.unitsFor(module.id, null).map((row) => normalizeUnitRecord(row)).filter(nonNull),
  );
  const nextCandidate = orderedAll.find((unit) => plugin.store.mapForUnit(unit.id)?.is_study_candidate === true);
  if (nextCandidate && tab === 'units') {
    const nextWork = unitWork(plugin.store, nextCandidate.id);
    const nextStage = nextWork?.next ?? null;
    button(
      headControls,
      `Continue ${unitLabel(nextCandidate.record, record).place}`,
      () => nextStage
        ? plugin.nav.openUnit(nextCandidate.id, nextStage.id, (leaf) => setUnitMode(leaf, nextCandidate.id, 'session'))
        : plugin.nav.openUnit(nextCandidate.id),
      'cta',
    ).addClass('sd-module-continue');
  }

  if (tab === 'overview') view.renderOverview(root, module);
  else if (tab === 'resources') view.renderSources(root, module);
  else if (tab === 'logistics') view.renderLogistics(root, module);
  else {
    const layout = root.createDiv({ cls: 'sd-plan-layout sd-modules-layout' });
    const main = layout.createDiv({ cls: 'sd-plan-main' });
    renderExamPreparation(main, view, record, module);
    renderUnitSheet(main, view, record, module);
    renderModuleSide(layout, view, record, module);
  }
  return true;
}

function renderModuleSide(
  layout: HTMLElement,
  view: ModuleDetailScreenHost,
  _record: ProjectionRecord,
  module: NonNullable<ReturnType<typeof readModuleRecord>>,
): void {
  const { plugin } = view;
  const side = layout.createDiv({ cls: 'sd-side sd-modules-side' });

  const workspace = plugin.store.workspacesForModule(module.id)
    .find((row) => row.is_open === true && asText(row.next_action));
  if (workspace) {
    const plan = sideGroup(side, 'Your plan');
    plan.createEl('strong', { text: asLabel(workspace) });
    plan.createEl('p', { cls: 'sd-note', text: projectedExcerpt(asText(workspace.next_action) ?? '', 320) });
    textLink(plan, 'Open plan', () => view.selectTab('overview'));
  }

  const sittings = examSittings(plugin.store.rows('academic_deadlines'), module.id, localToday());
  if (module.examination.type || sittings.length) {
    const exam = sideGroup(side, 'Exam');
    if (module.examination.type) {
      exam.createEl('strong', { text: examinationLabel(module.examination.type) });
    }
    if (sittings.length) {
      for (const sitting of sittings.slice(0, 2)) {
        exam.createDiv({ cls: 'sd-row-facts', text: sittingText(sitting) });
      }
    } else {
      exam.createDiv({ cls: 'sd-row-facts', text: 'No sitting date recorded.' });
    }
    textLink(exam, 'Open logistics', () => view.selectTab('logistics'));
  }

  // M-02: Concept membership & direct bridge into the module's Atlas map.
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
  const conceptGroup = sideGroup(side, concepts.length ? `Concepts · ${concepts.length}` : 'Concepts');
  if (concepts.length) {
    const chips = conceptGroup.createDiv({ cls: 'sd-concept-chips' });
    for (const concept of concepts.slice(0, 8)) {
      button(
        chips,
        concept.title,
        () => plugin.nav.openAtlas({ concept: concept.id, module: module.id, lens: 'prerequisites' }),
        'quiet',
      ).addClass('sd-concept-chip');
    }
    if (concepts.length > 8) {
      conceptGroup.createDiv({ cls: 'sd-row-facts', text: `+ ${concepts.length - 8} more in this module` });
    }
  } else {
    conceptGroup.createEl('p', { cls: 'sd-note', text: 'No concepts linked to this module yet.' });
  }
  textLink(conceptGroup, 'Open in Atlas', () =>
    plugin.nav.openAtlas({ concept: null, module: module.id, lens: 'prerequisites' }));

  const sourceMap = plugin.store.sourceMap(module.id);
  const sourceEntries = readSourceEntries(sourceMap?.sources);
  if (sourceEntries.length) {
    const byRole = new Map<string, number>();
    for (const entry of sourceEntries) {
      byRole.set(entry.role, (byRole.get(entry.role) ?? 0) + 1);
    }
    const materials = sideGroup(side, `Materials · ${sourceEntries.length}`);
    for (const [role, count] of [...byRole.entries()].slice(0, 4)) {
      materials.createDiv({ cls: 'sd-row-facts', text: `${role.replaceAll('-', ' ')} · ${plural(count, 'source')}` });
    }
    textLink(materials, 'Open all materials', () => view.selectTab('resources'));
  }
}

/**
 * Exam preparation leads the module page. The projected unit kind says which
 * units prepare the exam; the study map's declared current stage says what to
 * do next. Lectures follow in their authored order, unchanged.
 *
 * UI audit 2026-12-05: the title gets the first line and the action is one
 * word, Continue (MOD-01); the next stage carries Core's own status
 * (HOME-02); the announced sittings say which are past, so an old plan's
 * dates are not read as today's (MOD-03); and an exam-preparation unit lives
 * here only, with its plan overview beside its resume (MOD-02).
 */
function renderExamPreparation(
  root: HTMLElement,
  view: ModuleDetailScreenHost,
  record: ProjectionRecord,
  module: NonNullable<ReturnType<typeof readModuleRecord>>,
): void {
  const { plugin } = view;
  const exams = orderModuleUnits(module, plugin.store.unitsFor(module.id, null)
    .filter((row) => row.kind === 'exam-block')
    .map((row) => normalizeUnitRecord(row)).filter(nonNull));
  if (!exams.length) return;
  const section = root.createDiv({ cls: 'sd-exam-preparation' });
  section.createDiv({ cls: 'sd-eyebrow', text: 'Exam preparation' });
  const sittings = examSittings(plugin.store.rows('academic_deadlines'), module.id, localToday());
  if (sittings.length) {
    section.createDiv({ cls: 'sd-row-facts sd-exam-sittings', text: `Sittings: ${sittings.map(sittingText).join('; ')}` });
    if (sittings.every((sitting) => sitting.past)) {
      section.createEl('p', {
        cls: 'sd-note sd-exam-archived',
        text: 'Every announced sitting is past, so this plan is shown as it was written. Dates in its stage titles are the plan’s own.',
      });
    }
  }
  const target = resolveResumeTarget(plugin.store);
  const pointerUnitId = target.unit ? target.pointer.unit_id : null;
  for (const unit of exams) {
    const work = unitWork(plugin.store, unit.id);
    const stages = work?.map.stages ?? [];
    const done = work?.done ?? 0;
    const label = unitLabel(plugin.store.get(unit.id), record);
    const next = work?.next ?? null;
    const finished = stages.length > 0 && done === stages.length;
    const item = section.createDiv({ cls: 'sd-exam-item' });
    const here = pointerUnitId !== null && pointerUnitId === unit.id;
    const row = deskRow(item, `sd-unit-row sd-exam-row${here ? ' is-here' : ''}`,
      next ? `Continue ${unit.title}: ${next.title}` : `Open unit: ${unit.title}`, () => {
        view.selectedElementId = unit.id;
        return next
          ? plugin.nav.openUnit(unit.id, next.id, (leaf) => setUnitMode(leaf, unit.id, 'session'))
          : plugin.nav.openUnit(unit.id);
      });
    const copy = row.createSpan({ cls: 'sd-row-copy' });
    copy.createSpan({ cls: 'sd-unit-title', text: label.title });
    const facts = [
      stages.length ? `${done} of ${stages.length} stages completed` : null,
      next ? `Next: stage ${stages.indexOf(next) + 1}, ${next.title} · ${stageStateWords(next.status)}` : null,
    ].filter(Boolean).join(' · ');
    if (facts) copy.createSpan({ cls: 'sd-row-facts', text: facts });
    if (stages.length) stageBars(copy, stages.length, done);
    row.createSpan({
      cls: `sd-row-next sd-exam-action${finished ? ' is-done' : ''}`,
      text: !work ? (unit.record.needs_study_map === true ? 'Needs a study map' : 'No study plan yet')
        : finished ? 'Done' : next ? 'Continue' : 'Open plan',
    });
    chevron(row);
    if (next) {
      const overview = textLink(item, 'Plan overview', () => {
        view.selectedElementId = unit.id;
        return plugin.nav.openUnit(unit.id, null, (leaf) => setUnitMode(leaf, unit.id, 'plan'));
      });
      overview.addClass('sd-exam-overview');
      overview.setAttr('aria-label', `Plan overview: ${unit.title}`);
    }
  }
}

function renderUnitSheet(
  root: HTMLElement,
  view: ModuleDetailScreenHost,
  record: ProjectionRecord,
  module: NonNullable<ReturnType<typeof readModuleRecord>>,
): void {
  const { plugin } = view;
  if (module.components.length) {
    const options: Array<readonly [string, string]> = [['', 'All components'], ...module.components.map((row) => [row.id, row.title] as const)];
    filterTabs(root, 'Module components', options, view.componentId ?? '', (id) => view.selectComponent(id || null));
  }
  const rows = plugin.store.unitsFor(module.id, view.componentId);
  // An exam-preparation unit has its own section above (UI audit MOD-02).
  const units = orderModuleUnits(module, rows.filter((row) => row.kind !== 'exam-block')
    .map((row) => normalizeUnitRecord(row)).filter(nonNull));
  if (!units.length) {
    if (rows.some((row) => row.kind === 'exam-block')) return;
    root.createEl('p', { cls: 'sd-quiet', text: 'No units in this component. Choose All components.' });
    return;
  }
  // Only a pointer Core would resolve marks a row as here: an older projection
  // whose ids disagree on ownership marks nothing.
  const target = resolveResumeTarget(plugin.store);
  const pointerUnitId = target.unit ? target.pointer.unit_id : null;
  const sheet = root.createDiv({ cls: 'sd-sheet sd-unit-sheet' });
  renderModuleUnitGroups(sheet, units, (parent, unit) => {
    const work = unitWork(plugin.store, unit.id);
    const stages = work?.map.stages ?? [];
    const done = work?.done ?? 0;
    const label = unitLabel(plugin.store.get(unit.id), record);
    const here = pointerUnitId !== null && pointerUnitId === unit.id;
    const row = deskRow(parent, `sd-unit-row${here ? ' is-here' : ''}`, `Open unit: ${unit.title}`, () => {
      view.selectedElementId = unit.id;
      return plugin.nav.openUnit(unit.id);
    });
    row.createSpan({ cls: 'sd-unit-number', text: label.number ?? '·' });
    const copy = row.createSpan({ cls: 'sd-row-copy' });
    const titleLine = copy.createSpan({ cls: 'sd-unit-title-line' });
    titleLine.createSpan({ cls: 'sd-unit-title', text: label.title });
    if (here) titleLine.createSpan({ cls: 'sd-here-pill', text: 'You are here' });
    if (stages.length) copy.createSpan({ cls: 'sd-row-facts', text: `${done} of ${stages.length} stages completed` });
    if (stages.length) stageBars(row, stages.length, done);
    row.createSpan({
      cls: `sd-row-next${done === stages.length && stages.length ? ' is-done' : ''}`,
      text: !work ? (unit.record.needs_study_map === true ? 'Needs a study map' : 'No study plan yet')
        : done === stages.length && stages.length ? 'Done'
          : work.next ? `Stage ${stages.indexOf(work.next) + 1} · ${work.next.title}` : 'No open stage',
    });
    chevron(row);
  });
}
