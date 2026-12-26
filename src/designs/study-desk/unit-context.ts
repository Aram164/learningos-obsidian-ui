/**
 * What every page of one lecture works from, and the steps between its pages:
 * the road through its stages, its materials, its notes, and a stage's open book.
 */
import { projectedExcerpt } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import type { StageResourceView } from '../../features/stage-resources';
import { routeForResource } from '../../features/unit/material-card';
import { NO_FILTER, type LectureMaterial } from '../../features/unit/material-purpose';
import { artifactLabel, readArtifacts, type MaterialOptionView, type StageRecordView, type StudyMapView, type UnitRecordView } from '../../features/unit/model';
import { hasDirectResourceTarget } from '../../infrastructure/resource-target';
import { asLabel } from '../../projection/readers';
import type { UnitScreenHost } from '../screens';
import { materialsState, setFilter } from './materials-state';
import { moduleName, sideGroup, sideRow, unitLabel, type Crumb } from './parts';
import { peek } from './peek';
import type { StageMaterialsContext } from './stage-materials';
import { setUnitMode, unitMode, type UnitMode } from './unit-mode';

export interface UnitContext {
  readonly view: UnitScreenHost;
  readonly unit: UnitRecordView;
  readonly durable: StudyMapView;
  readonly studyMap: StudyMapView;
  readonly temporary: boolean;
  readonly stage: StageRecordView;
  readonly options: MaterialOptionView[];
  /** The plan's write guard, for every write a row or stage offers. */
  readonly expected: Readonly<Record<string, number>>;
  /** Every material of the lecture, built once per render and only when drawn. */
  readonly materials: () => readonly LectureMaterial[];
}

export interface StageLook {
  readonly done: boolean;
  readonly here: boolean;
  /** Worth a word on the page; an ordinary stage has none. */
  readonly tag: string | null;
}

/** How a stage is drawn. Core decides what is done, open or current; this only names it. */
export function stageLook(stage: StageRecordView, hereId: string | null): StageLook {
  const done = stage.status === 'complete';
  const tag = stage.status === 'skipped' ? 'Skipped' : stage.status === 'paused' ? 'Paused' : null;
  return { done, here: !done && stage.id === hereId, tag };
}

/** Core's word on whether this lecture was ever worked on: it decides between Start and Continue. */
export function hasBegun(context: UnitContext): boolean {
  return context.durable.record.status !== 'not-started';
}

export function showMode(context: UnitContext, mode: Exclude<UnitMode, 'session'>): void {
  // #25: leaving a stage session is a step Back returns to. Switching the
  // lecture's own tabs (Stages, Materials, Notes) is not: it stays one place.
  if (unitMode(context.view.leaf, context.unit.id) === 'session') context.view.recordStep?.();
  // The lecture-wide Materials view is not "opened from a stage".
  if (mode === 'materials') materialsState(context.view.leaf, context.unit.id).returnStageId = null;
  setUnitMode(context.view.leaf, context.unit.id, mode);
  context.view.render();
}

/**
 * #25: Materials opened from a stage show that stage's materials (required
 * sources first, never hidden by a lecture-wide search) and keep a way back
 * to the stage. The lecture-wide filter is untouched by recorded progress.
 */
export function showStageMaterials(context: UnitContext): void {
  const { view, unit, durable, stage } = context;
  view.recordStep?.();
  const state = materialsState(view.leaf, unit.id);
  const index = durable.stages.findIndex((row) => row.id === stage.id);
  setFilter(state, { ...NO_FILTER, stage: index >= 0 ? index : null });
  state.returnStageId = stage.id;
  setUnitMode(view.leaf, unit.id, 'materials');
  view.render();
}

export function openStage(context: UnitContext, stageId: string): void {
  context.view.recordStep?.();
  setUnitMode(context.view.leaf, context.unit.id, 'session');
  if (context.stage.id === stageId) context.view.render();
  else void context.view.selectStage(stageId);
}

/** Where a lecture page is. Its Stages, Materials and Notes share one place: the switch says which. */
export function unitCrumbs(context: UnitContext, stage: string | null = null): Crumb[] {
  const { view, unit } = context;
  const module = view.plugin.store.get(unit.moduleId);
  return [
    { label: 'Modules', go: () => view.plugin.nav.openModules() },
    { label: moduleName(module), go: () => view.plugin.nav.openModule(unit.moduleId) },
    { label: unitLabel(unit.record, module).place, go: () => showMode(context, 'plan') },
    ...(stage ? [{ label: stage }] : []),
  ];
}

/** Open a placement by whichever target it has, the same order the classic card uses. */
export function placementOpener(
  context: UnitContext,
  resource: StageResourceView,
): { readonly record: ProjectionRecord; readonly go: () => unknown } | null {
  const { view } = context;
  const route = routeForResource(resource, context.options);
  const target = resource.canOpen ? resource.record : route?.canOpen ? route.record : null;
  if (target) return { record: target, go: () => view.plugin.openResource(target) };
  const source = resource.sourceId ? view.plugin.store.get(resource.sourceId) : null;
  return source && hasDirectResourceTarget(source) ? { record: source, go: () => view.plugin.openResource(source) } : null;
}

/** One stage's own materials, for the one Material row. */
export function stageMaterials(context: UnitContext, stage: StageRecordView): StageMaterialsContext {
  return {
    view: context.view, unit: context.unit, durable: context.durable, stage,
    materials: context.materials(), expected: context.expected,
  };
}

const KIT_GLYPHS: Readonly<Record<string, string>> = {
  ultimate_reference: 'file-text', exercise_bank: 'list-checks', mock_exam: 'graduation-cap',
};

function kitName(key: string): string {
  if (key === 'ultimate_reference') return 'Reference note';
  const label = artifactLabel(key);
  return `${label.charAt(0)}${label.slice(1).toLowerCase()}`;
}

/** A lecture's own reference note, exercises and mock exam: three plain rows, each saying what is in it. */
export function renderKit(side: HTMLElement, context: Pick<UnitContext, 'unit' | 'view'>): void {
  const { store, nav } = context.view.plugin;
  const kit = readArtifacts(context.unit.record.artifacts).named.flatMap(([key, id]) => {
    const record = store.get(id);
    return record ? [{ key, record }] : [];
  });
  if (!kit.length) return;
  const group = sideGroup(side, 'Lecture kit');
  for (const { key, record } of kit) {
    const name = kitName(key);
    const row = sideRow(group, name, () => nav.openRecord(record), { glyph: KIT_GLYPHS[key] ?? 'file-text', label: `${name}: ${asLabel(record)}` });
    peek(row, () => ({ title: asLabel(record), text: projectedExcerpt(record.summary, 240) }));
  }
}
