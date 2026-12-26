/**
 * Every material of one lecture, grouped by what it is for, then by what it is,
 * best first.
 *
 * Search and three pull-downs stay in reach while the list scrolls, and the side
 * column says where in it you are. A row says in words which stages use it; the
 * lecture's idea map and reviewed comparison stay one fold away.
 */
import { disclosure, icon } from '../../components';
import { asRecords, asString } from '../../projection/readers';
import { compareStrings } from '../../sorting';
import { renderMaterialOverview } from '../../features/unit/materials';
import {
  lectureMaterialsFacts,
  lectureMaterialsFor as buildLectureMaterialList,
} from '../../features/unit/lecture-materials';
import {
  groupByPurpose,
  lectureLayout,
  matchesFilter,
  materialTypeDef,
  MATERIAL_TYPES,
  NO_FILTER,
  purposeDef,
  type LectureMaterial,
  type LectureLayout,
  type MaterialFilter,
  type MaterialTypeKey,
  type PurposeGroup,
  type PurposeKey,
  type WhereFilter,
} from '../../features/unit/material-purpose';
import type { MaterialOptionView, StudyMapView, UnitRecordView } from '../../features/unit/model';
import type { UnitScreenHost } from '../screens';
import { availabilityOf, renderMaterialRow, shortTitle, type MaterialRowContext } from './material-row';
import { materialsState, setFilter, type MaterialsState } from './materials-state';
import { pageIndex } from './page-index';
import { labelControl, pullDown, searchField, sideGroup, sideRow, stageName, textLink, type Choice } from './parts';
import { setUnitMode } from './unit-mode';
import { revealInScroller, revealStart } from '../../accessibility/reveal';

export { lectureMaterialsFacts };

export interface LectureMaterialsContext {
  readonly view: UnitScreenHost;
  readonly unit: UnitRecordView;
  /** The durable plan: a sitting's temporary order never changes what the lecture holds. */
  readonly durable: StudyMapView;
  readonly options: readonly MaterialOptionView[];
  readonly expected: Readonly<Record<string, number>>;
}

/** Every material of this lecture, read once from the projection. */
export function lectureMaterialsFor(view: UnitScreenHost, unit: UnitRecordView, durable: StudyMapView, options: readonly MaterialOptionView[]): LectureMaterial[] {
  return buildLectureMaterialList(view.plugin.store, unit, durable, options);
}

function whereOf(context: MaterialRowContext, material: LectureMaterial): Exclude<WhereFilter, 'anywhere'> {
  const kind = availabilityOf(context, material).kind;
  return kind === 'local' ? 'local' : kind === 'remote' ? 'web' : 'missing';
}

function haystack(context: MaterialRowContext, material: LectureMaterial): string {
  const source = material.sourceId ? context.view.plugin.store.get(material.sourceId) : null;
  return [
    material.title, asString(source?.title), material.locator, material.why,
    materialTypeDef(material.type).plural, purposeDef(material.purpose).label,
  ].filter(Boolean).join(' ');
}

/* ───────────────────────────────── screen ──────────────────────────────── */

export function renderLectureMaterials(main: HTMLElement, side: HTMLElement, context: LectureMaterialsContext): void {
  const { view, unit, durable, options } = context;
  const state = materialsState(view.leaf, unit.id);
  const all = lectureMaterialsFor(view, unit, durable, options);
  const layout = lectureLayout(all.length);
  const rowContext = (stageIndex: number | null): MaterialRowContext => ({
    view, unit, stages: durable.stages, expected: context.expected,
    stage: stageIndex === null ? null : durable.stages[stageIndex] ?? null,
    open: state.open,
    refresh: () => view.render(),
  });
  // A stage that left the plan since the filter was set stops filtering.
  if (state.filter.stage !== null && !durable.stages[state.filter.stage]) setFilter(state, { ...state.filter, stage: null });

  const pinned = main.createDiv({ cls: 'sd-mat-pinned' });
  // #25: opened from a stage, the way back to that stage is one click away.
  const returnIndex = state.returnStageId ? durable.stages.findIndex((row) => row.id === state.returnStageId) : -1;
  const returnStage = returnIndex >= 0 ? durable.stages[returnIndex] : undefined;
  if (returnStage) {
    const returnStageId = returnStage.id;
    const back = pinned.createEl('button', { cls: 'sd-mat-return is-clickable', attr: { type: 'button' } });
    icon(back.createSpan({ cls: 'sd-chevron' }), 'chevron-left');
    back.createSpan({ text: `Back to stage ${returnIndex + 1}, ${stageName(returnStage.title)}` });
    back.addEventListener('click', () => {
      view.recordStep?.();
      state.returnStageId = null;
      setUnitMode(view.leaf, unit.id, 'session');
      if (view.stageId === returnStageId) view.render();
      else void view.selectStage(returnStageId);
    });
  }
  const toolbar = pinned.createDiv({ cls: 'sd-mat-toolbar', attr: { role: 'search' } });
  const choose = (change: Partial<MaterialFilter>) => { setFilter(state, { ...state.filter, ...change }); redraw(); };
  searchField(toolbar, 'Find a material, a book, a page', state.filter.query, (query) => choose({ query }), {
    label: 'Find a material in this lecture', cls: 'sd-mat-search-input',
  });
  const presentTypes = MATERIAL_TYPES.filter((type) => all.some((material) => material.type === type.key));
  // #25: the plan's own place and the stage being shown are different facts. The
  // menu names the first in words, the capsule shows the second.
  const stageChoice = pullDown(toolbar, 'Stage', [
    ['', 'All stages'],
    ...durable.stages.map((stage, index): Choice => [
      String(index),
      `${index + 1}. ${stageName(stage.title)}${stage.id === durable.currentStageId ? ' (you are here)' : ''}`,
      `Stage ${index + 1}`,
    ]),
  ], state.filter.stage === null ? '' : String(state.filter.stage), (value) => choose({ stage: value === '' ? null : Number(value) }));
  stageChoice.setAttr('data-los-focus-key', 'mat-stage');
  pullDown(toolbar, 'Type', [
    ['', 'All types'],
    ...presentTypes.map((type): Choice => [type.key, type.plural]),
  ], state.filter.type ?? '', (value) => choose({ type: (value || null) as MaterialTypeKey | null }));
  pullDown(toolbar, 'Where', [
    ['anywhere', 'Anywhere'], ['local', 'On this Mac'], ['web', 'On the web'], ['missing', 'Copy missing'],
  ], state.filter.where, (value) => choose({ where: value as WhereFilter }));
  const count = toolbar.createSpan({ cls: 'sd-mat-count', attr: { 'aria-live': 'polite' } });

  const note = pinned.createDiv({ cls: 'sd-mat-note' });
  const sheet = main.createDiv({ cls: 'sd-mat-sheet' });
  const extras = main.createDiv({ cls: 'sd-folds' });
  const synthesis = view.plugin.store.materialSynthesisForUnit(unit.id);
  if (unit.knowledgeNodes.length || synthesis) {
    const more = disclosure(extras, synthesis ? 'Idea map and reviewed comparison' : 'Idea map of this lecture', 'sd-fold');
    renderMaterialOverview(view, more, unit, [...options], synthesis, false);
  }

  const draw = () => {
    const filter = state.filter;
    const stageIndex = filter.stage;
    const context = rowContext(stageIndex);
    const universe = stageIndex === null ? all : all.filter((material) => material.uses[stageIndex]);
    const narrowed = (filter.query.trim() || filter.type || filter.where !== 'anywhere')
      ? { ...filter, stage: null } : null;
    const shown = (material: LectureMaterial) => !narrowed
      || matchesFilter(material, narrowed, (row) => whereOf(context, row), (row) => haystack(context, row));
    const visible = universe.filter(shown);
    const allMatchingCount = narrowed ? all.filter(shown).length : all.length;
    count.setText(`${visible.length} of ${all.length}`);
    // The whole list needs no count: the line under the title has it.
    count.toggleClass('is-whole', visible.length === all.length);
    renderNote(note, state, context, universe, all.length, visible.length, allMatchingCount, narrowed);
    sheet.empty();
    side.empty();
    const groups = groupByPurpose(universe, stageIndex);
    if (!universe.length) {
      sheet.createEl('p', { cls: 'sd-quiet', text: 'This lecture has no materials yet: no stage places one, and the module offers none for it.' });
    } else if (layout === 'flat') {
      renderFlat(sheet, groups, context, shown, narrowed);
    } else {
      for (const group of groups) renderGroup(sheet, group, context, state, shown, narrowed);
    }
    renderSide(side, state, context, groups, layout, shown, narrowed, all, durable, pinned);
  };

  // #26: an explicit filter change shows the start of its results just below
  // the pinned toolbar; focus stays in the control that changed. Nothing moves
  // when the start is already in view, and row disclosures never get here.
  const redraw = () => { draw(); revealStart(view.contentEl, sheet, pinned); };
  draw();
}

/** One line that says what a stage filter shows, with honest ways to widen or reset it (#27). */
function renderNote(
  note: HTMLElement,
  state: MaterialsState,
  context: MaterialRowContext,
  universe: readonly LectureMaterial[],
  total: number,
  visibleCount: number,
  allMatchingCount: number,
  narrowed: Narrowed,
): void {
  note.empty();
  const index = state.filter.stage;
  note.toggleClass('is-empty', index === null);
  if (index === null) return;
  const uses = universe.map((material) => material.uses[index]);
  const required = uses.filter((use) => use === 'required').length;
  const helps = uses.filter((use) => use === 'helps').length;
  const kept = uses.filter((use) => use === 'deferred' || use === 'reference').length;
  const breakdown = [
    required ? `${required} required` : '', helps ? `${helps} that ${helps === 1 ? 'helps' : 'help'}` : '', kept ? `${kept} kept for reference` : '',
  ].filter(Boolean).join(', ') || 'nothing yet';
  const revealAfterRefresh = () => {
    const root = context.view.contentEl;
    const nextSheet = root.querySelector?.<HTMLElement>('.sd-mat-sheet');
    const nextPinned = root.querySelector?.<HTMLElement>('.sd-mat-pinned');
    if (nextSheet) revealStart(root, nextSheet, nextPinned ?? null);
  };
  if (!narrowed) {
    note.createSpan({ text: `What stage ${index + 1} uses: ${breakdown}.` });
    const showAll = textLink(note, `Show all ${total}`, () => {
      setFilter(state, NO_FILTER);
      context.refresh();
      revealAfterRefresh();
    });
    showAll.setAttrs({ 'data-los-focus-key': 'mat-note-show-all', 'data-los-focus-return': 'mat-stage' });
    return;
  }
  note.createSpan({ text: `Stage ${index + 1} uses ${breakdown}; ${visibleCount} of ${universe.length} match ${matchWords(narrowed)}.` });
  const clearLabel = allMatchingCount > visibleCount
    ? `Clear stage filter (${allMatchingCount} ${allMatchingCount === 1 ? 'match' : 'matches'})`
    : 'Clear stage filter';
  const clearStage = textLink(note, clearLabel, () => {
    setFilter(state, { ...state.filter, stage: null });
    context.refresh();
    revealAfterRefresh();
  });
  clearStage.setAttrs({ 'data-los-focus-key': 'mat-note-clear-stage', 'data-los-focus-return': 'mat-stage' });
  const showAll = textLink(note, `Show all ${total}`, () => {
    setFilter(state, NO_FILTER);
    context.refresh();
    revealAfterRefresh();
  });
  showAll.setAttrs({ 'data-los-focus-key': 'mat-note-show-all', 'data-los-focus-return': 'mat-stage' });
}

/* ───────────────────────────────── groups ──────────────────────────────── */

type Narrowed = MaterialFilter | null;

/** From this many materials on, a mixed group names its types above their rows. */
const LONG_GROUP = 10;

function matchWords(filter: MaterialFilter): string {
  const query = filter.query.trim();
  return query ? `“${query}”` : 'these filters';
}

/** A purpose is a heading with one line on what it is for; the whole of it folds the group. */
function groupHead(
  parent: HTMLElement,
  group: PurposeGroup,
  folded: boolean,
  says: string,
  toggle: () => void,
): void {
  const head = parent.createEl('button', {
    cls: 'sd-purpose-head is-clickable',
    attr: { type: 'button', 'aria-expanded': String(!folded), 'data-los-focus-key': `purpose-head:${group.purpose.key}` },
  });
  head.addEventListener('click', toggle);
  const title = head.createSpan({ cls: 'sd-heading', text: group.purpose.label });
  title.createSpan({ cls: 'sd-turn', attr: { 'aria-hidden': 'true' } });
  head.createSpan({ cls: 'sd-purpose-says', text: says });
  labelControl(head, `${group.purpose.label}. ${says} ${folded ? 'Open' : 'Fold'} the group.`);
}

function revealOpenedGroup(root: HTMLElement, id: string): void {
  const section = root.querySelector?.<HTMLElement>(`#${id}`);
  const head = section?.querySelector<HTMLElement>('.sd-purpose-head');
  if (!section || !head) return;
  const first = section.querySelector<HTMLElement>('.sd-purpose-body .sd-mrow') ?? section;
  revealInScroller(root, head, first, root.querySelector<HTMLElement>('.sd-mat-pinned'));
}

function renderGroup(
  sheet: HTMLElement,
  group: PurposeGroup,
  context: MaterialRowContext,
  state: MaterialsState,
  shown: (material: LectureMaterial) => boolean,
  narrowed: Narrowed,
): void {
  const key = group.purpose.key;
  const total = group.materials.length;
  const matches = group.materials.filter(shown);
  const whole = !narrowed || state.whole.has(key);
  const explicit = state.folded.get(key);
  const folded = explicit ?? Boolean(narrowed && !matches.length && !whole);
  const section = sheet.createDiv({ cls: 'sd-purpose', attr: { 'data-purpose': key, id: purposeAnchor(context.unit.id, key) } });
  let says = folded ? `${total} ${total === 1 ? 'material' : 'materials'}, folded away.` : group.purpose.says;
  if (narrowed && !whole) {
    says = matches.length === total ? `All ${total} match ${matchWords(narrowed)}.`
      : matches.length ? `${matches.length} of ${total} match ${matchWords(narrowed)}.`
        : `No match for ${matchWords(narrowed)}. Open the group to see all of them.`;
  }
  groupHead(section, group, folded, says, () => {
    if (folded && narrowed && !matches.length) state.whole.add(key);
    state.folded.set(key, !folded);
    context.refresh();
    // #24: a group opened at the lower edge shows at least its first row.
    if (folded) revealOpenedGroup(context.view.contentEl, purposeAnchor(context.unit.id, key));
  });
  if (folded) return;
  const body = section.createDiv({ cls: 'sd-purpose-body' });
  const include = (material: LectureMaterial) => whole || shown(material);
  // Types stand together in one fixed order. A long, mixed group also names them,
  // and then its rows need not; in a short one the word on each row is enough.
  if (group.showTypes && total >= LONG_GROUP) {
    for (const type of group.types) {
      const rows = type.materials.filter(include);
      if (!rows.length) continue;
      body.createDiv({ cls: 'sd-type-head', text: type.type.plural, attr: { role: 'heading', 'aria-level': '3' } });
      for (const material of rows) renderMaterialRow(body, material, context, { bestFit: group.bestFit === material, typed: true });
    }
  } else {
    for (const material of group.types.flatMap((type) => type.materials).filter(include)) {
      renderMaterialRow(body, material, context, { bestFit: group.bestFit === material });
    }
  }
  if (narrowed && !whole && matches.length < total) {
    const more = body.createDiv({ cls: 'sd-purpose-more' });
    textLink(more, `Show all ${total} in ${group.purpose.label}`, () => {
      state.whole.add(key);
      context.refresh();
    });
  }
}

/** Six or fewer: one list, still in study order and ranked, each row saying what it is for. */
function renderFlat(
  sheet: HTMLElement,
  groups: readonly PurposeGroup[],
  context: MaterialRowContext,
  shown: (material: LectureMaterial) => boolean,
  narrowed: Narrowed,
): void {
  const list = sheet.createDiv({ cls: 'sd-mat-flat' });
  let drawn = 0;
  for (const group of groups) {
    for (const material of group.materials.filter(shown)) {
      const row = renderMaterialRow(list, material, context, { purpose: group.purpose.label });
      row.setAttr('data-purpose', group.purpose.key);
      drawn += 1;
    }
  }
  if (!drawn && narrowed) sheet.createEl('p', { cls: 'sd-quiet', text: `Nothing here matches ${matchWords(narrowed)}.` });
}

function purposeAnchor(unitId: string, key: PurposeKey): string {
  return `sd-materials-${unitId}-${key}`.replace(/[^A-Za-z0-9_-]/g, '-');
}

/* ────────────────────────────────── side ───────────────────────────────── */

function renderSide(
  side: HTMLElement,
  state: MaterialsState,
  context: MaterialRowContext,
  groups: readonly PurposeGroup[],
  layout: LectureLayout,
  shown: (material: LectureMaterial) => boolean,
  narrowed: Narrowed,
  all: readonly LectureMaterial[],
  durable: StudyMapView,
  pinned: HTMLElement,
): void {
  const root = context.view.contentEl;
  root.onscroll = null;
  if (layout !== 'flat') {
    pageIndex(root, side, 'Material groups', groups.map((group) => {
      const matches = group.materials.filter(shown).length;
      const all = group.materials.length;
      const part = () => root.querySelector?.<HTMLElement>(`#${purposeAnchor(context.unit.id, group.purpose.key)}`);
      return {
        label: group.purpose.label,
        count: narrowed && matches !== all ? `${matches} of ${all}` : String(all),
        part,
        before: () => {
          if (part()?.querySelector('.sd-purpose-head')?.getAttribute('aria-expanded') !== 'false') return;
          state.folded.set(group.purpose.key, false);
          context.refresh();
        },
      };
    }), () => pinned.offsetHeight);
  }

  if (narrowed && all.length > 30) {
    const byStage = durable.stages
      .map((stage, index) => ({ stage, index, count: all.filter((material) => material.uses[index] && shown(material)).length }))
      .filter((row) => row.count > 0);
    const group = sideGroup(side, 'Matches by stage');
    for (const row of byStage) {
      const item = group.createEl('button', { cls: 'sd-index-item is-clickable', attr: { type: 'button' } });
      item.createSpan({ cls: 'sd-index-label', text: `${row.index + 1}. ${stageName(row.stage.title)}` });
      item.createSpan({ cls: 'sd-index-count', text: String(row.count) });
      item.addEventListener('click', () => { setFilter(state, { ...state.filter, stage: row.index }); context.refresh(); });
    }
    const rest = durable.stages.length - byStage.length;
    if (rest) group.createDiv({ cls: 'sd-side-small', text: `${rest === durable.stages.length ? 'No' : rest} ${rest === 1 && rest !== durable.stages.length ? 'other stage has' : 'other stages have'} no match.` });
  }

  sideGroup(side, 'A good order').createEl('p', {
    cls: 'sd-note',
    text: layout === 'flat'
      ? 'The lecture first, reference last. Your own picks come before what the stages require.'
      : 'Start with the lecture. If an idea does not click, take one Intuition source, then go straight to Practice. Theory is for when you want the full argument; Going deeper can wait for after the exam.',
  });

  renderPicks(side, context, all);
}

/** Your picks: every choice the learner made for this lecture, matched to its row or named on its own. */
function renderPicks(side: HTMLElement, context: MaterialRowContext, all: readonly LectureMaterial[]): void {
  const picked = all.filter((material) => material.picked);
  const pickedRoutes = new Set(picked.map((material) => material.route?.routeId).filter(Boolean));
  const loose = asRecords(context.unit.record.source_selections).filter((selection) => {
    const routeId = asString(selection.route_id);
    return !routeId || !pickedRoutes.has(routeId);
  });
  if (!picked.length && !loose.length) return;
  const group = sideGroup(side, 'Your picks');
  for (const material of [...picked].sort((a, b) => compareStrings(a.title, b.title))) {
    sideRow(group, material.title, () => { context.open.add(material.key); context.refresh(); });
  }
  for (const selection of loose) {
    const sourceId = asString(selection.source_id);
    const source = sourceId ? context.view.plugin.store.get(sourceId) : null;
    const name = source ? shortTitle(String(source.title ?? sourceId)) : sourceId ?? 'A material';
    group.createDiv({ cls: 'sd-side-small', text: [name, asString(selection.locator)].filter(Boolean).join(', ') });
  }
}
