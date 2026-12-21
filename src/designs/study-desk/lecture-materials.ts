/**
 * Lecture · Materials (Figma OYWz… C2, C3, C4): every material of one lecture,
 * grouped by what it is for, then by what it is, best first.
 *
 * It replaces the stage × material matrix and the "full menu". Each of the
 * matrix's facts survives on the row as the stage dots; each of the menu's
 * choices survives in the opened row; the lecture's idea map and reviewed
 * comparison stay one disclosure away (decision I9).
 *
 * Short lists read flat; larger lists keep their ranked purpose groups open.
 * A pinned toolbar and purpose index keep long menus navigable.
 */
import { button, disclosure, icon } from '../../components';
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
import { availabilityOf, renderMaterialRow, renderStageDots, shortTitle, type MaterialRowContext } from './material-row';
import { materialsState, setFilter, type MaterialsState } from './materials-state';
import { sideGroup, textLink } from './parts';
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
    const back = button(pinned, `‹ Back to Stage ${returnIndex + 1}: ${returnStage.title}`, () => {
      view.recordStep?.();
      state.returnStageId = null;
      setUnitMode(view.leaf, unit.id, 'session');
      if (view.stageId === returnStageId) view.render();
      else void view.selectStage(returnStageId);
    }, 'quiet');
    back.addClass('sd-mat-return');
  }
  const toolbar = pinned.createDiv({ cls: 'sd-mat-toolbar', attr: { role: 'search' } });
  const field = toolbar.createEl('label', { cls: 'sd-mat-search' });
  icon(field.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const input = field.createEl('input', {
    cls: 'sd-mat-search-input',
    attr: { type: 'search', placeholder: 'Find a material, a book, a page', 'aria-label': 'Find a material in this lecture' },
  });
  input.value = state.filter.query;
  const presentTypes = MATERIAL_TYPES.filter((type) => all.some((material) => material.type === type.key));
  const stageChoice = chipSelect(toolbar, 'Stage', [
    ['', `Stage: All ${durable.stages.length}`],
    ...durable.stages.map((stage, index): [string, string] => [String(index), `Stage ${index + 1}: ${stage.title}`]),
  ], state.filter.stage === null ? '' : String(state.filter.stage));
  stageChoice.setAttr('data-los-focus-key', 'mat-stage');
  const typeChoice = chipSelect(toolbar, 'Type', [
    ['', 'Type: All'],
    ...presentTypes.map((type): [string, string] => [type.key, `Type: ${type.plural}`]),
  ], state.filter.type ?? '');
  const whereChoice = chipSelect(toolbar, 'Where', [
    ['anywhere', 'Where: Anywhere'], ['local', 'Where: On this Mac'], ['web', 'Where: On the web'], ['missing', 'Where: Missing a copy'],
  ], state.filter.where);
  toolbar.createSpan({ cls: 'sd-mat-flex' });
  const count = toolbar.createSpan({ cls: 'sd-mat-count', attr: { 'aria-live': 'polite' } });

  const note = pinned.createDiv({ cls: 'sd-mat-note' });
  const columns = pinned.createDiv({ cls: 'sd-mat-stage-head' });
  if (durable.stages.length > 9) {
    columns.createSpan({ cls: 'sd-mrow-stages', text: `Stages 1–${durable.stages.length}` });
  } else {
    const numbers = columns.createDiv({ cls: 'sd-dots', attr: { role: 'group', 'aria-label': 'Material use by stage' } });
    durable.stages.forEach((stage, index) => {
      // #25: the recorded plan position and the stage being viewed are
      // different facts; mark them differently and say which is which.
      const current = stage.id === durable.currentStageId;
      const viewing = state.filter.stage === index;
      const roles = [current ? 'current in your plan' : null, viewing ? 'shown here' : null].filter(Boolean);
      numbers.createSpan({
        cls: `sd-mat-stage-number${current ? ' is-current' : ''}${viewing ? ' is-viewing' : ''}`,
        text: String(index + 1),
        attr: {
          title: roles.length ? `${stage.title} · ${roles.join(' · ')}` : stage.title,
          ...(current ? { 'aria-current': 'step' } : {}),
        },
      });
    });
  }
  const sheet = main.createDiv({ cls: 'sd-sheet sd-mat-sheet' });
  const extras = main.createDiv({ cls: 'sd-mat-extras' });
  const synthesis = view.plugin.store.materialSynthesisForUnit(unit.id);
  if (unit.knowledgeNodes.length || synthesis) {
    const more = disclosure(extras, 'This lecture’s idea map and reviewed comparison', 'sd-side-disclosure');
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
    renderSide(side, state, context, groups, layout, shown, narrowed, all, durable, sheet, pinned);
  };

  // #26: an explicit filter change shows the start of its results just below
  // the pinned toolbar; focus stays in the control that changed. Nothing moves
  // when the start is already in view, and row disclosures never get here.
  const redraw = () => { draw(); revealStart(view.contentEl, sheet, pinned); };
  input.addEventListener('input', () => { setFilter(state, { ...state.filter, query: input.value }); redraw(); });
  stageChoice.addEventListener('change', () => {
    setFilter(state, { ...state.filter, stage: stageChoice.value === '' ? null : Number(stageChoice.value) });
    redraw();
  });
  typeChoice.addEventListener('change', () => {
    setFilter(state, { ...state.filter, type: (typeChoice.value || null) as MaterialTypeKey | null });
    redraw();
  });
  whereChoice.addEventListener('change', () => {
    setFilter(state, { ...state.filter, where: whereChoice.value as WhereFilter });
    redraw();
  });
  draw();
}

/** A filter chip: a native select, so it is keyboard- and screen-reader-ready as it stands. */
/**
 * A filter chip (Figma `Chip / Filter`): it is as wide as the choice it shows.
 * A native select sizes itself to its longest option, so the chip draws the
 * chosen label itself and lays the real select over it, transparent: keyboard,
 * screen readers and the system menu still meet the native control.
 */
function chipSelect(parent: HTMLElement, label: string, choices: readonly (readonly [string, string])[], value: string): HTMLSelectElement {
  const wrap = parent.createEl('label', { cls: 'sd-chip-select' });
  const shown = wrap.createSpan({ cls: 'sd-chip-select-text', attr: { 'aria-hidden': 'true' } });
  const select = wrap.createEl('select', { cls: 'sd-chip-select-input', attr: { 'aria-label': label } });
  for (const [key, text] of choices) select.createEl('option', { text, attr: { value: key } });
  select.value = value;
  icon(wrap.createSpan({ cls: 'sd-chip-select-glyph' }), 'chevron-down');
  const sync = () => {
    shown.setText(choices.find(([key]) => key === select.value)?.[1] ?? choices[0]?.[1] ?? label);
    wrap.toggleClass('is-active', select.value !== '' && select.value !== 'anywhere');
  };
  select.addEventListener('change', sync);
  sync();
  return select;
}

/** C3's callout: what a stage filter shows, and honest actions to widen or reset (#27). */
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
    required ? `${required} required` : '', helps ? `${helps} that help` : '', kept ? `${kept} kept for reference` : '',
  ].filter(Boolean).join(', ') || 'nothing yet';
  const revealAfterRefresh = () => {
    const root = context.view.contentEl;
    const nextSheet = root.querySelector?.<HTMLElement>('.sd-mat-sheet');
    const nextPinned = root.querySelector?.<HTMLElement>('.sd-mat-pinned');
    if (nextSheet) revealStart(root, nextSheet, nextPinned ?? null);
  };
  icon(note.createSpan({ cls: 'sd-mat-note-glyph' }), 'info');
  const copy = note.createSpan({ cls: 'sd-mat-note-copy' });
  if (!narrowed) {
    copy.createSpan({ text: `Showing what stage ${index + 1} uses: ${breakdown}. ` });
    const showAll = textLink(copy, `Show all ${total}`, () => {
      setFilter(state, NO_FILTER);
      context.refresh();
      revealAfterRefresh();
    });
    showAll.setAttrs({ 'data-los-focus-key': 'mat-note-show-all', 'data-los-focus-return': 'mat-stage' });
    return;
  }
  copy.createSpan({
    text: `Stage ${index + 1} uses ${breakdown}; ${visibleCount} of ${universe.length} match ${matchWords(narrowed)}. `,
  });
  const clearLabel = allMatchingCount > visibleCount
    ? `Clear stage filter (${allMatchingCount} ${allMatchingCount === 1 ? 'match' : 'matches'})`
    : 'Clear stage filter';
  const clearStage = textLink(copy, clearLabel, () => {
    setFilter(state, { ...state.filter, stage: null });
    context.refresh();
    revealAfterRefresh();
  });
  clearStage.setAttrs({ 'data-los-focus-key': 'mat-note-clear-stage', 'data-los-focus-return': 'mat-stage' });
  copy.createSpan({ text: ' · ' });
  const showAll = textLink(copy, `Show all ${total}`, () => {
    setFilter(state, NO_FILTER);
    context.refresh();
    revealAfterRefresh();
  });
  showAll.setAttrs({ 'data-los-focus-key': 'mat-note-show-all', 'data-los-focus-return': 'mat-stage' });
}

/* ───────────────────────────────── groups ──────────────────────────────── */

type Narrowed = MaterialFilter | null;

function matchWords(filter: MaterialFilter): string {
  const query = filter.query.trim();
  return query ? `“${query}”` : 'these filters';
}

/** Purpose-group header (Figma `Data / Purpose header`, 35:642): the whole header folds the group. */
function groupHead(
  parent: HTMLElement,
  group: PurposeGroup,
  folded: boolean,
  counted: string,
  says: string,
  toggle: () => void,
): void {
  const head = parent.createEl('button', {
    cls: 'sd-purpose-head is-clickable',
    attr: {
      type: 'button', 'aria-expanded': String(!folded), 'data-los-focus-key': `purpose-head:${group.purpose.key}`,
      'aria-label': `${group.purpose.label}, ${counted}. ${folded ? 'Open' : 'Fold'} the group.`,
    },
  });
  head.addEventListener('click', toggle);
  icon(head.createSpan({ cls: 'sd-purpose-tile' }), group.purpose.icon);
  const text = head.createSpan({ cls: 'sd-purpose-text' });
  const line = text.createSpan({ cls: 'sd-purpose-title-line' });
  line.createSpan({ cls: 'sd-purpose-title', text: group.purpose.label });
  line.createSpan({ cls: 'sd-purpose-count', text: counted });
  text.createSpan({ cls: 'sd-purpose-says', text: says });
  icon(head.createSpan({ cls: 'sd-purpose-chevron' }), folded ? 'chevron-right' : 'chevron-down');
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
  const best = total > 1 ? ' Best first.' : '';
  let counted = String(total);
  let says = `${group.purpose.says}${best}`;
  if (narrowed && !whole) {
    counted = matches.length === total ? String(total) : `${matches.length} of ${total}`;
    says = matches.length
      ? matches.length === total
        ? `All ${total} match ${matchWords(narrowed)}.${best}`
        : `${matches.length} match ${matchWords(narrowed)}. The other ${total - matches.length} stay one click away.${best}`
      : `No match for ${matchWords(narrowed)}. Open the group to see all of them.`;
  }
  groupHead(section, group, folded, counted, says, () => {
    if (folded && narrowed && !matches.length) state.whole.add(key);
    state.folded.set(key, !folded);
    context.refresh();
    // #24: a group opened at the lower edge shows at least its first row.
    if (folded) revealOpenedGroup(context.view.contentEl, purposeAnchor(context.unit.id, key));
  });
  if (folded) return;
  const body = section.createDiv({ cls: 'sd-purpose-body' });
  const include = (material: LectureMaterial) => whole || shown(material);
  if (group.showTypes) {
    for (const type of group.types) {
      const rows = type.materials.filter(include);
      if (!rows.length) continue;
      const sub = body.createDiv({ cls: 'sd-type-head', attr: { role: 'heading', 'aria-level': '3' } });
      sub.createSpan({ cls: 'sd-type-label', text: type.type.plural });
      sub.createSpan({ cls: 'sd-type-count', text: rows.length === type.materials.length ? String(rows.length) : `${rows.length} of ${type.materials.length}` });
      sub.createSpan({ cls: 'sd-type-rule', attr: { 'aria-hidden': 'true' } });
      for (const material of rows) renderMaterialRow(body, material, context, { bestFit: group.bestFit === material });
    }
  } else {
    for (const material of group.materials.filter(include)) {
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
  sheet: HTMLElement,
  pinned: HTMLElement,
): void {
  const root = context.view.contentEl;
  root.onscroll = null;
  if (layout !== 'flat' && groups.length) {
    const index = sideGroup(side, 'On this page').createEl('nav', { cls: 'sd-index', attr: { 'aria-label': 'Material groups' } });
    const entries: Array<{ button: HTMLButtonElement; anchor: HTMLElement }> = [];
    for (const group of groups) {
      const matches = group.materials.filter(shown).length;
      const item = index.createEl('button', {
        cls: 'sd-index-item is-clickable',
        attr: { type: 'button' },
      });
      icon(item.createSpan({ cls: 'sd-index-glyph' }), group.purpose.icon);
      item.createSpan({ cls: 'sd-index-label', text: group.purpose.label });
      item.createSpan({ cls: 'sd-index-count', text: narrowed && matches !== group.materials.length ? `${matches} of ${group.materials.length}` : String(group.materials.length) });
      const id = purposeAnchor(context.unit.id, group.purpose.key);
      const anchor = sheet.querySelector?.<HTMLElement>(`#${id}`);
      if (anchor) entries.push({ button: item, anchor });
      item.addEventListener('click', () => {
        if (anchor?.querySelector('.sd-purpose-head')?.getAttribute('aria-expanded') === 'false') {
          state.folded.set(group.purpose.key, false);
          context.refresh();
        }
        const section = root.querySelector?.<HTMLElement>(`#${id}`);
        if (!section || !section.getBoundingClientRect || !root.scrollTo) return;
        const top = root.scrollTop + section.getBoundingClientRect().top - root.getBoundingClientRect().top - pinned.offsetHeight - 8;
        const reducedMotion = root.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches;
        root.scrollTo({ top, behavior: reducedMotion ? 'instant' : 'smooth' });
      });
    }
    const syncIndex = () => {
      const line = pinned.getBoundingClientRect().bottom + 12;
      const atEnd = root.scrollTop > 0 && root.scrollHeight - root.clientHeight - root.scrollTop <= 2;
      const current = atEnd ? entries.at(-1) : entries.filter(({ anchor }) => anchor.getBoundingClientRect().top <= line).at(-1) ?? entries[0];
      for (const entry of entries) {
        if (entry === current) entry.button.setAttr('aria-current', 'location');
        else entry.button.removeAttribute('aria-current');
      }
    };
    if (typeof pinned.getBoundingClientRect === 'function') {
      root.onscroll = syncIndex;
      syncIndex();
    }
  }

  if (narrowed && all.length > 30) {
    const byStage = durable.stages
      .map((stage, index) => ({ stage, index, count: all.filter((material) => material.uses[index] && shown(material)).length }))
      .filter((row) => row.count > 0);
    const group = sideGroup(side, 'Matches by stage');
    for (const row of byStage) {
      const item = group.createEl('button', { cls: 'sd-index-item is-clickable', attr: { type: 'button', 'aria-label': `Show stage ${row.index + 1}` } });
      item.createSpan({ cls: 'sd-index-label', text: `${row.index + 1} · ${row.stage.title}` });
      item.createSpan({ cls: 'sd-index-count', text: String(row.count) });
      item.addEventListener('click', () => { setFilter(state, { ...state.filter, stage: row.index }); context.refresh(); });
    }
    const rest = durable.stages.length - byStage.length;
    if (rest) group.createDiv({ cls: 'sd-side-small', text: `${rest === durable.stages.length ? 'No' : rest} ${rest === 1 && rest !== durable.stages.length ? 'other stage has' : 'other stages have'} no match.` });
  }

  const legend = sideGroup(side, `Used in stages 1–${durable.stages.length}`).createDiv({ cls: 'sd-legend' });
  for (const [use, words] of [['required', 'Required in that stage'], ['helps', 'Helps in that stage'], ['reference', 'Kept for reference there'], [null, 'Not used in that stage']] as const) {
    const line = legend.createDiv({ cls: 'sd-legend-line' });
    renderStageDots(line, [use]);
    line.createSpan({ text: words });
  }

  if (layout !== 'flat') {
    sideGroup(side, 'A good order').createEl('p', { cls: 'sd-note', text: 'Start with the lecture. If an idea does not click, take one Intuition source, then go straight to Practice. Theory is for when you want the full argument; Going deeper can wait for after the exam.' });
    sideGroup(side, 'How each group is ordered').createEl('p', { cls: 'sd-note', text: 'Inside each type, best first: your picks, then what this lecture’s stages require, then what more of its stages use. The best row of the whole group is marked Best fit; a tie gets no mark.' });
  } else {
    sideGroup(side, 'How this list is ordered').createEl('p', { cls: 'sd-note', text: 'In study order, the lecture first and reference last; inside each kind, your picks, then what the stages require, then what more of them use.' });
  }

  renderPicks(side, context, all);
}

/** Your picks: every choice the learner made for this lecture, matched to its row or named on its own. */
function renderPicks(side: HTMLElement, context: MaterialRowContext, all: readonly LectureMaterial[]): void {
  const group = sideGroup(side, 'Your picks');
  const picked = all.filter((material) => material.picked);
  const pickedRoutes = new Set(picked.map((material) => material.route?.routeId).filter(Boolean));
  const loose = asRecords(context.unit.record.source_selections).filter((selection) => {
    const routeId = asString(selection.route_id);
    return !routeId || !pickedRoutes.has(routeId);
  });
  if (!picked.length && !loose.length) {
    group.createEl('p', { cls: 'sd-note is-faint', text: 'None yet. “Choose for this lecture” on any material marks it as yours, and it moves to the top of its type.' });
    return;
  }
  for (const material of [...picked].sort((a, b) => compareStrings(a.title, b.title))) {
    textLink(group, material.title, () => { context.open.add(material.key); context.refresh(); }).addClass('sd-link-quiet');
  }
  for (const selection of loose) {
    const sourceId = asString(selection.source_id);
    const source = sourceId ? context.view.plugin.store.get(sourceId) : null;
    const name = source ? shortTitle(String(source.title ?? sourceId)) : sourceId ?? 'A material';
    group.createDiv({ cls: 'sd-side-small', text: [name, asString(selection.locator)].filter(Boolean).join(' · ') });
  }
}
