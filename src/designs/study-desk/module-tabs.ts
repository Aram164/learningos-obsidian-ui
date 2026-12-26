/**
 * The other pages of a module: its plan, its materials, and its exam with the
 * facts around it. They keep the two columns of the contents page.
 */
import { button, plural, projectedExcerpt } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { moduleSemester } from '../../features/module/labels';
import { examinationLabel, statusLabel } from '../../features/module/logistics';
import {
  normalizeWorkspaceRecord, readSourceEntries, type AcademicDeadlineView, type ModuleRecordView, type SourceEntryView,
} from '../../features/module/model';
import { examSittings, localToday, spokenDate } from '../../features/module/sittings';
import {
  MATERIAL_PURPOSES, MATERIAL_TYPES, materialTypeDef, resolvePurpose, resolveType, targetOf,
  type MaterialTypeKey, type PurposeKey,
} from '../../features/unit/material-purpose';
import { readableReason } from '../../features/unit/material-words';
import { asLabel, asRecords, asString, asStrings } from '../../projection/readers';
import { foldCase } from '../../sorting';
import type { ModuleDetailScreenHost } from '../screens';
import { leadingPlace, modulePlaces, renderPlace } from './module-places';
import { materialObject } from './objects';
import { pageIndex } from './page-index';
import { deskHeading, deskRow, deskTabs, moduleName, searchField, sideGroup, sideRow, unitLabel } from './parts';
import { peek } from './peek';
import { listed } from './peek-cards';
import { planWords } from './plan-words';

type Records = ModuleDetailScreenHost['plugin']['store'];

function known(store: Records, ids: Iterable<string | null>): ProjectionRecord[] {
  return [...ids].flatMap((id) => {
    const record = id ? store.get(id) : null;
    return record ? [record] : [];
  });
}

/* ───────────────────────────────── the plan ────────────────────────────── */

export function renderModulePlan(layout: HTMLElement, view: ModuleDetailScreenHost, record: ProjectionRecord, module: ModuleRecordView): void {
  const { plugin } = view;
  const { store } = plugin;
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-modules-side' });
  const places = modulePlaces(view, module);
  if (places.length) {
    const section = main.createDiv({ cls: 'sd-exam-preparation' });
    const leading = leadingPlace(places);
    for (const place of places) renderPlace(section, view, record, place, place === leading);
  }

  // A plan is shown in its own words. Nothing on this page picks a step out of it.
  const plans = store.workspacesForModule(module.id).map((row) => normalizeWorkspaceRecord(row));
  for (const plan of plans) {
    const sheet = main.createDiv({ cls: 'sd-plan-text' });
    const head = sheet.createDiv({ cls: 'sd-section-head' });
    deskHeading(head, asLabel(plan));
    const { path } = plan;
    if (typeof path === 'string' && path) button(head, 'Open the plan note', () => plugin.openAuthoredPath(path), 'quiet');
    const next = planWords(store, plan.next_action, 1600);
    if (next) {
      sheet.createEl('h3', { cls: 'sd-eyebrow', text: 'Next' });
      sheet.createEl('p', { cls: 'sd-reading', text: next });
    }
    const aim = planWords(store, plan.objective, 900);
    if (aim) {
      sheet.createEl('h3', { cls: 'sd-eyebrow', text: 'What it is for' });
      sheet.createEl('p', { cls: 'sd-note', text: aim });
    }
  }
  if (!plans.length) {
    const none = main.createDiv({ cls: 'sd-plan-text' });
    deskHeading(none, 'No plan written yet');
    none.createEl('p', { cls: 'sd-note', text: 'The lectures and their stages are the plan for now.' });
  }

  renderExamDates(side, view, module);
  const today = localToday();
  const ahead = view.deadlinesFor(module).filter((row) => row.kind !== 'exam' && (row.endDate || row.startDate) >= today);
  if (ahead.length) {
    const dates = sideGroup(side, 'Coming up', () => view.selectTab('logistics'));
    for (const row of ahead.slice(0, 3)) sideRow(dates, row.label, () => view.selectTab('logistics'), { under: deadlineDay(row) });
  }
  const { stages_total: total, stages_complete: done } = store.progress(module.id);
  if (done) sideGroup(side, 'So far', () => view.selectTab('units')).createEl('p', { cls: 'sd-note', text: `${done} of ${total} stages done` });
  const others = known(store, new Set(plans.flatMap((plan) => asStrings(plan.module_ids)))).filter((other) => other.id !== module.id);
  if (others.length) {
    const group = sideGroup(side, 'Also in this plan');
    for (const other of others) sideRow(group, moduleName(other), () => plugin.nav.openModule(asString(other.id) ?? ''));
  }
}

/* ─────────────────────────────── the materials ─────────────────────────── */

/** The purposes of a lecture's materials, said for a whole module. */
const PURPOSE_WORDS: Readonly<Record<PurposeKey, readonly [label: string, says: string]>> = {
  lecture: ['The course', 'What the course itself gives you.'],
  intuition: ['Intuition', 'Why it works, in pictures and plain words.'],
  theory: ['Theory', 'The textbooks and the full argument.'],
  practice: ['Practice', 'Problems to work, and past exams.'],
  build: ['Build it', 'Code it and run it.'],
  deeper: ['Going deeper', 'Beyond the course. Never required.'],
  reference: ['Reference', 'To look things up.'],
};

/** What a role means where the group's name does not say it already. */
const ROLE_WORDS: Readonly<Record<string, string>> = {
  spine: 'The main book', 'first-exposure': 'For a first look', derivation: 'Step by step', 'exam-preparation': 'For the exam', candidate: 'Not judged yet',
};

/** From this many on, a mixed group also names its types. The lecture's page draws the line at the same place. */
const LONG_GROUP = 10;

interface ModuleSource {
  readonly entry: SourceEntryView;
  readonly source: ProjectionRecord;
  readonly type: MaterialTypeKey;
  readonly purpose: PurposeKey;
}

const searches = new WeakMap<object, { readonly moduleId: string; query: string }>();

function readSource(entry: SourceEntryView, source: ProjectionRecord): ModuleSource {
  const sourceType = foldCase(asString(source.source_type) ?? '') || null;
  const loose = sourceType === 'other';
  const facts = {
    depth: null, scope: null, triages: [], role: entry.role, sourceType, hasSource: true, target: targetOf(source),
    // A collection of homework or past exams is recorded as "other"; its role says which.
    format: loose && entry.role === 'exam-preparation' ? 'exam' : null,
    kind: loose && entry.role === 'practice' ? 'practise' : null,
  } as const;
  // The role alone decides the group: another course's slides are a reference here.
  return { entry, source, type: resolveType(facts), purpose: resolvePurpose({ ...facts, sourceType: null }) };
}

export function renderModuleSources(layout: HTMLElement, view: ModuleDetailScreenHost, record: ProjectionRecord, module: ModuleRecordView): void {
  const { store } = view.plugin;
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-modules-side sd-mat-side' });
  const partOf = new Map(store.unitsFor(module.id).map((unit) => [asString(unit.id), asString(unit.component_id)]));
  const inPart = (entry: SourceEntryView) => !view.componentId
    || asRecords(entry.record.unit_routes).some((route) => partOf.get(asString(route.unit_id) ?? asString(route.unit)) === view.componentId);
  const all = readSourceEntries(store.sourceMap(module.id)?.sources).filter(inPart).flatMap((entry) => {
    const source = entry.sourceId ? store.get(entry.sourceId) : null;
    return source ? [readSource(entry, source)] : [];
  });

  let state = searches.get(view.leaf);
  if (state?.moduleId !== module.id) {
    state = { moduleId: module.id, query: '' };
    searches.set(view.leaf, state);
  }
  const search = state;
  const tools = main.createDiv({ cls: 'sd-page-tools' });
  searchField(tools, 'Find a book, a video, an author', search.query, (query) => { search.query = query; draw(); }, { label: 'Find a material of this module' });
  if (module.components.length) {
    deskTabs(tools, view.contentEl, 'Module components', [['', 'All'], ...module.components.map((part) => [part.id, part.title] as const)],
      view.componentId ?? '', (id) => view.selectComponent(id || null));
  }
  const body = main.createDiv({ cls: 'sd-mat-sheet' });

  const draw = () => {
    body.empty();
    side.empty();
    const words = foldCase(search.query.trim()).split(/\s+/).filter(Boolean);
    const found = all.filter(({ entry, source, type }) => {
      const hay = foldCase([asLabel(source), source.authors, source.organization, entry.why, materialTypeDef(type).plural].flat().filter(Boolean).join(' '));
      return words.every((word) => hay.includes(word));
    });
    if (!found.length) {
      body.createEl('p', { cls: 'sd-quiet sd-inset', text: words.length ? `Nothing here matches “${search.query.trim()}”.` : 'No materials are linked to this module yet.' });
      return;
    }
    const parts = MATERIAL_PURPOSES.flatMap(({ key }) => {
      const rows = found.filter((row) => row.purpose === key).sort((a, b) =>
        Number(b.entry.role === 'spine') - Number(a.entry.role === 'spine') || b.entry.distinctUnitCount - a.entry.distinctUnitCount);
      return rows.length ? [{ label: PURPOSE_WORDS[key][0], count: String(rows.length), part: renderPurpose(body, view, record, key, rows) }] : [];
    });
    pageIndex(view.contentEl, side, 'Material groups', parts.map(({ label, count, part }) => ({ label, count, part: () => part })));
  };
  draw();
}

function renderPurpose(parent: HTMLElement, view: ModuleDetailScreenHost, record: ProjectionRecord, key: PurposeKey, rows: readonly ModuleSource[]): HTMLElement {
  const section = parent.createDiv({ cls: 'sd-purpose', attr: { 'data-purpose': key } });
  const [label, says] = PURPOSE_WORDS[key];
  const head = section.createDiv({ cls: 'sd-purpose-title' });
  head.createEl('h2', { cls: 'sd-heading', text: label });
  head.createDiv({ cls: 'sd-purpose-says', text: says });
  const body = section.createDiv({ cls: 'sd-purpose-body' });
  const types = MATERIAL_TYPES.filter((type) => rows.some((row) => row.type === type.key));
  if (rows.length < LONG_GROUP || types.length < 2) {
    for (const row of rows) renderSourceRow(body, view, record, row, false);
    return section;
  }
  for (const type of types) {
    body.createDiv({ cls: 'sd-type-head', text: type.plural, attr: { role: 'heading', 'aria-level': '3' } });
    for (const row of rows.filter((candidate) => candidate.type === type.key)) renderSourceRow(body, view, record, row, true);
  }
  return section;
}

/** The lectures that use a source. An exam plan sends you back to them, so it is not one more. */
function lecturesOf(view: ModuleDetailScreenHost, entry: SourceEntryView): ProjectionRecord[] {
  return known(view.plugin.store, new Set(asRecords(entry.record.unit_routes).map((route) => asString(route.unit_id) ?? asString(route.unit))))
    .filter((unit) => unit.kind !== 'exam-block');
}

/** Those lectures as numbers: "2, 3, 5 to 9". */
function lectureNumbers(record: ProjectionRecord, units: readonly ProjectionRecord[]): string {
  const parts = new Set(units.map((unit) => unit.component_id));
  const numbers = units.map((unit) => Number(unitLabel(unit, record).number));
  if (parts.size !== 1 || numbers.some((number) => !number)) return listed(units.map((unit) => unitLabel(unit, record).place), 3);
  const runs: [number, number][] = [];
  for (const number of numbers.sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && number === last[1] + 1) last[1] = number;
    else runs.push([number, number]);
  }
  return runs.map(([from, to]) => (from === to ? `${from}` : to === from + 1 ? `${from}, ${to}` : `${from} to ${to}`)).join(', ');
}

function renderSourceRow(parent: HTMLElement, view: ModuleDetailScreenHost, record: ProjectionRecord, row: ModuleSource, typed: boolean): void {
  const { entry, source, type } = row;
  const id = asString(source.id) ?? '';
  const title = asLabel(source).replace(/\s+[—–]\s+/, ': ');
  const kind = materialTypeDef(type).singular;
  const why = readableReason(entry.why).lead;
  const lectures = lecturesOf(view, entry);
  const used = lectures.length ? `In ${plural(lectures.length, lectures.every((unit) => unit.kind === 'lecture') ? 'lecture' : 'unit')}` : '';
  const control = deskRow(parent, 'sd-source-row', `${title}, ${kind}`, () => view.plugin.nav.openLibrary(id));
  control.setAttr('data-record-id', id);
  materialObject(control.createSpan({ cls: 'sd-mrow-tile' }), type, source);
  const copy = control.createSpan({ cls: 'sd-row-copy' });
  const line = copy.createSpan({ cls: 'sd-mrow-title-line' });
  line.createSpan({ cls: 'sd-mrow-title', text: title });
  if (entry.role === 'spine') line.createSpan({ cls: 'sd-tag', text: 'Main book' });
  if (why) copy.createSpan({ cls: 'sd-source-says', text: why });
  const right = control.createSpan({ cls: 'sd-mrow-use' });
  if (used) right.createSpan({ cls: 'sd-mrow-stages', text: used });
  if (!typed) right.createSpan({ cls: 'sd-mrow-kind', text: kind });
  peek(control, () => ({
    title,
    text: why,
    facts: ([['Kind', kind], ['Role here', ROLE_WORDS[entry.role] ?? ''], ['Used in', lectureNumbers(record, lectures)]] as const)
      .filter(([, value]) => value),
  }));
}

/* ──────────────────────────── the exam and the facts ────────────────────── */

function deadlineDay(row: AcademicDeadlineView): string {
  const from = spokenDate(row.startDate);
  return row.endDate && row.endDate !== row.startDate ? `${from} to ${spokenDate(row.endDate)}` : from;
}

/** The module's exam in the side column: "30 September, over", the latest sitting first. */
export function renderExamDates(side: HTMLElement, view: ModuleDetailScreenHost, module: ModuleRecordView): void {
  const sittings = examSittings(view.plugin.store.rows('academic_deadlines'), module.id, localToday());
  if (!module.examination.type && !sittings.length) return;
  const dates = () => view.selectTab('logistics');
  const exam = sideGroup(side, 'Exam', dates);
  if (!sittings.length) exam.createEl('p', { cls: 'sd-note', text: 'No date recorded yet' });
  for (const sitting of [...sittings].reverse()) {
    const state = sitting.withdrawn ? 'withdrawn' : sitting.past ? 'over' : '';
    const line = [spokenDate(sitting.date), state].filter(Boolean).join(', ');
    const row = sideRow(exam, line, dates, { label: `${sitting.label.replaceAll(' · ', ', ')}: ${line}` });
    row.addClass('sd-exam-sitting');
    row.toggleClass('is-quiet', sitting.withdrawn);
  }
}

const REGISTRATION: Readonly<Record<string, string>> = { withdrawn: 'Withdrawn', registered: 'Registered' };

function renderDates(parent: HTMLElement, module: ModuleRecordView, rows: readonly AcademicDeadlineView[], today: string): void {
  const list = parent.createDiv({ cls: 'sd-date-rows' });
  for (const row of rows) {
    const past = (row.endDate || row.startDate) < today;
    const window = row.kind === 'registration-window';
    const item = list.createDiv({ cls: `sd-date-row${row.registrationState === 'withdrawn' ? ' is-quiet' : ''}` });
    item.createSpan({ cls: 'sd-row-title sd-date-day', text: deadlineDay(row) });
    const copy = item.createDiv({ cls: 'sd-row-copy' });
    copy.createSpan({ cls: 'sd-date-label', text: [row.label.replaceAll(' · ', ', '), row.time?.replace('-', '–')].filter(Boolean).join(', ') });
    const said = window ? row.modules.find((entry) => entry.moduleId === module.id)?.action : asString(row.record.notes);
    if (said) copy.createSpan({ cls: 'sd-row-facts', text: said });
    const state = window ? (past ? 'Closed' : '') : REGISTRATION[row.registrationState] ?? '';
    item.createSpan({ cls: 'sd-row-next', text: [state, past && !window && state !== 'Withdrawn' ? (state ? 'over' : 'Over') : ''].filter(Boolean).join(', ') });
  }
}

export function renderModuleDates(layout: HTMLElement, view: ModuleDetailScreenHost, module: ModuleRecordView): void {
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-modules-side' });
  const today = localToday();
  const rows = view.deadlinesFor(module);
  const isPast = (row: AcademicDeadlineView) => (row.endDate || row.startDate) < today;
  const ahead = rows.filter((row) => !isPast(row));
  const past = rows.filter(isPast).reverse();
  if (ahead.length) {
    const sheet = main.createDiv({ cls: 'sd-date-sheet' });
    deskHeading(sheet, 'Ahead');
    renderDates(sheet, module, ahead, today);
  }
  if (past.length) {
    const sheet = main.createDiv({ cls: 'sd-date-sheet' });
    deskHeading(sheet, ahead.length ? 'Over' : 'Exam dates');
    // MOD-03: an old plan keeps the dates it was written with; this says what is true today.
    if (!ahead.length) sheet.createEl('p', { cls: 'sd-note', text: 'Every announced date is past. The plan keeps the dates it was written with.' });
    renderDates(sheet, module, past, today);
  }
  if (module.examination.notes) {
    const sheet = main.createDiv({ cls: 'sd-date-sheet' });
    deskHeading(sheet, 'Notes on the exam');
    sheet.createEl('p', { cls: 'sd-reading', text: projectedExcerpt(module.examination.notes, 1600) });
  }
  if (!rows.length && !module.examination.notes) {
    const sheet = main.createDiv({ cls: 'sd-date-sheet' });
    deskHeading(sheet, module.examination.type ? 'No date recorded yet' : 'No exam');
    sheet.createEl('p', { cls: 'sd-note', text: module.examination.type ? 'Dates appear here as soon as they are recorded.' : 'This module has no exam and no dates to keep.' });
  }
  const facts = sideGroup(side, 'About this module').createDiv({ cls: 'sd-fact-list' });
  for (const [label, value] of [
    ['Status', statusLabel(module.status)], ['Semester', moduleSemester(view.plugin.store, module.record)], ['Exam', module.examination.type && examinationLabel(module.examination.type)],
    ['Credits', module.credits], ['Code', module.code], ['Institution', module.institution],
  ] as const) {
    if (!value) continue;
    facts.createSpan({ cls: 'sd-fact-label', text: label });
    facts.createSpan({ text: String(value) });
  }
}
