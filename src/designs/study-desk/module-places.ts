/**
 * Where a module can be taken up again: its exam plans, else the one lecture
 * Core offers next. Both the contents page and the plan page show it.
 */
import { button } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { resolveResumeTarget } from '../../features/home/model';
import { nonNull, normalizeUnitRecord, orderModuleUnits, type ModuleRecordView, type UnitRecordView } from '../../features/module/model';
import type { ModuleDetailScreenHost } from '../screens';
import { deskRow, labelControl, stageName, unitLabel } from './parts';
import { unitWork } from './study-work';
import { setUnitMode } from './unit-mode';

export interface ModulePlace {
  readonly unit: UnitRecordView;
  readonly work: ReturnType<typeof unitWork>;
  /** The saved place to go on from. */
  readonly here: boolean;
  /** Core has work on record here. A mere candidate is a shortcut, never evidence of progress. */
  readonly going: boolean;
  readonly exam: boolean;
}

export function modulePlaces(view: ModuleDetailScreenHost, module: ModuleRecordView): readonly ModulePlace[] {
  const { store } = view.plugin;
  const pointer = resolveResumeTarget(store).unit?.id;
  const ordered = (rows: readonly ProjectionRecord[]) => orderModuleUnits(module, rows.map((row) => normalizeUnitRecord(row)).filter(nonNull));
  const exams = ordered(store.unitsFor(module.id, null).filter((row) => row.kind === 'exam-block'));
  let units: readonly UnitRecordView[] = exams;
  if (!exams.length) {
    const rows = ordered(store.unitsFor(module.id, view.componentId));
    const next = rows.find((unit) => unit.id === pointer) ?? rows.find((unit) => store.mapForUnit(unit.id)?.is_study_candidate === true);
    units = next && unitWork(store, next.id)?.next ? [next] : [];
  }
  return units.map((unit) => {
    const work = unitWork(store, unit.id);
    const here = unit.id === pointer;
    return { unit, work, here, going: here || work?.next?.status === 'active' || (work?.done ?? 0) > 0, exam: exams.length > 0 };
  });
}

/** The one place that carries a page's main action: the one you are in, or the first that can start. */
export function leadingPlace(places: readonly ModulePlace[]): ModulePlace | null {
  const open = places.filter((place) => place.work?.next);
  return open.find((place) => place.here) ?? open.find((place) => place.going) ?? open[0] ?? null;
}

/** Straight into the stage. */
export function placeButton(parent: HTMLElement, view: ModuleDetailScreenHost, place: ModulePlace, leading: boolean): void {
  const next = place.work?.next;
  if (!next) return;
  const words = place.going ? 'Continue' : 'Start';
  const go = button(parent, words, () => {
    view.selectedElementId = place.unit.id;
    return view.plugin.nav.openUnit(place.unit.id, next.id, (leaf) => setUnitMode(leaf, place.unit.id, 'session'));
  }, leading ? 'cta' : '');
  go.addClass('sd-exam-action');
  labelControl(go, `${words}: ${stageName(next.title)}`);
}

export function openPlan(view: ModuleDetailScreenHost, unitId: string): unknown {
  view.selectedElementId = unitId;
  return view.plugin.nav.openUnit(unitId, null, (leaf) => setUnitMode(leaf, unitId, 'plan'));
}

/** One place as a raised card. The card opens the plan; its button goes straight to the stage. */
export function renderPlace(parent: HTMLElement, view: ModuleDetailScreenHost, record: ProjectionRecord, place: ModulePlace, leading: boolean): void {
  const { unit, work, here, going, exam } = place;
  const stages = work?.map.stages ?? [];
  const next = work?.next;
  const label = unitLabel(unit.record, record);
  const card = parent.createDiv({ cls: 'sd-card sd-exam-item' });
  const row = deskRow(card, 'sd-exam-row', `Open the plan: ${unit.title}`, () => openPlan(view, unit.id));
  const copy = row.createSpan({ cls: 'sd-row-copy' });
  // Rose says where you are, and nothing else on the card may.
  const marked = here || going;
  const kicker = here ? 'You are here' : going ? 'In progress' : exam ? 'Exam preparation' : label.place;
  if (marked || !label.title.startsWith(kicker)) copy.createSpan({ cls: marked ? 'sd-here' : 'sd-row-facts', text: kicker });
  copy.createSpan({ cls: 'sd-unit-title sd-heading', text: label.title });
  copy.createSpan({ cls: 'sd-row-facts', text: next
    ? `Stage ${stages.indexOf(next) + 1} of ${stages.length}: ${stageName(next.title)}`
    : stages.length ? `${work?.done} of ${stages.length} stages done`
      : unit.record.needs_study_map ? 'Needs a study map' : 'No study plan yet' });
  placeButton(card, view, place, leading);
}
