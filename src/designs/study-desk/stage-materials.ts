/**
 * One stage's materials, drawn with the one Material row: in the open book and in
 * each stage's list on the road.
 *
 * Triage first. What the stage requires comes first; what helps follows, by
 * what it is for, then type, best first; what the stage keeps for reference waits
 * in one folded line at the end. Inside each part the order is the lecture page's
 * rank with this stage's own triage first, so a material ranks the same way
 * wherever its row appears.
 */
import { filterTabs, plural } from '../../components';
import { namesOf, splitStage, type StageSplit } from '../../features/unit/lecture-materials';
import {
  groupByPurpose,
  type LectureMaterial,
  type PurposeGroup,
  type PurposeKey,
} from '../../features/unit/material-purpose';
import type { StageResourceView } from '../../features/stage-resources';
import type { StageRecordView, StudyMapView, UnitRecordView } from '../../features/unit/model';
import type { UnitScreenHost } from '../screens';
import { hasMaterialAccess, renderMaterialRow, type MaterialRowContext } from './material-row';
import { keepFold, materialsState, openInStage, type MaterialsState } from './materials-state';

export { namesOf, splitStage, type StageSplit };

export interface StageMaterialsContext {
  readonly view: UnitScreenHost;
  readonly unit: UnitRecordView;
  /** The durable plan: what every material's `uses` is indexed by. */
  readonly durable: StudyMapView;
  readonly stage: StageRecordView;
  /** Every material of the lecture, built once per render. */
  readonly materials: readonly LectureMaterial[];
  readonly expected: Readonly<Record<string, number>>;
}

function rowContext(context: StageMaterialsContext, state: MaterialsState): MaterialRowContext {
  return {
    view: context.view,
    unit: context.unit,
    stages: context.durable.stages,
    expected: context.expected,
    stage: context.stage,
    open: openInStage(state, context.stage.id),
    refresh: () => context.view.render(),
  };
}

function rows(parent: HTMLElement, materials: readonly LectureMaterial[], context: MaterialRowContext, group?: PurposeGroup): void {
  const list = parent.createDiv({ cls: 'sd-stage-rows' });
  const bestFit = group?.bestFit;
  // Respect the stage's ranking across types when the strongest match is unavailable.
  const alternative = bestFit && !hasMaterialAccess(context, bestFit)
    ? group.materials.find((item) => hasMaterialAccess(context, item)) : null;
  const ordered = alternative ? [alternative, ...materials.filter((item) => item !== alternative)] : materials;
  for (const material of ordered) renderMaterialRow(list, material, context, {
    compact: true, bestFit: material === bestFit, alternative: material === alternative,
  });
}

/** What the stage keeps for reference: one quiet line, never in the way. */
function renderKept(parent: HTMLElement, kept: readonly LectureMaterial[], context: MaterialRowContext, state: MaterialsState): void {
  if (!kept.length) return;
  const fold = parent.createEl('details', { cls: 'sd-kept' });
  keepFold(fold, state, `kept:${context.stage?.id ?? ''}`, kept.some((material) => context.open.has(material.key)));
  const summary = fold.createEl('summary', { cls: 'sd-kept-summary' });
  summary.createSpan({ cls: 'sd-turn', attr: { 'aria-hidden': 'true' } });
  const copy = summary.createSpan({ cls: 'sd-kept-copy' });
  copy.createSpan({ text: 'Kept for reference' });
  copy.createSpan({ cls: 'sd-row-facts', text: namesOf(kept) });
  rows(fold, kept, context);
}

/** The material a placement of this stage stands for. */
export function placedMaterial(
  materials: readonly LectureMaterial[],
  stageId: string,
  resource: StageResourceView,
): LectureMaterial | null {
  return materials.find((material) => material.placements.some((placement) => placement.stageId === stageId
    && (placement.resource === resource || placement.resource.record === resource.record))) ?? null;
}

const FOR_PURPOSE: Readonly<Record<PurposeKey, string>> = {
  lecture: 'from the lecture', intuition: 'for intuition', theory: 'for theory', practice: 'for practice',
  build: 'to build', deeper: 'going deeper', reference: 'for reference',
};

/** "1 textbook for intuition", or "2 for intuition and 1 for theory". */
function helpLine(groups: readonly PurposeGroup[]): string {
  const [only] = groups;
  if (only && groups.length === 1) {
    const [type] = only.types;
    const count = only.materials.length;
    const word = type && only.types.length === 1 ? (count === 1 ? type.type.singular : type.type.plural).toLowerCase() : 'materials';
    return `${count} ${word} ${FOR_PURPOSE[only.purpose.key]}`;
  }
  const parts = groups.map((group) => `${group.materials.length} ${FOR_PURPOSE[group.purpose.key]}`);
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * The open book's list, under the material to start with: the rest of what the
 * stage requires, then help folded under one line that says what kind of help
 * there is, then what the stage keeps for reference.
 */
export function renderSessionMaterials(
  parent: HTMLElement,
  context: StageMaterialsContext,
  current: StageResourceView | null,
): void {
  const { view, unit, stage } = context;
  const state = materialsState(view.leaf, unit.id);
  const row = rowContext(context, state);
  const split = splitStage(context.materials, context.durable, stage);
  const started = current ? placedMaterial(split.required, stage.id, current) : null;
  const also = split.required.filter((material) => material !== started);
  if (also.length) {
    const required = parent.createDiv({ cls: 'sd-leaf-part' });
    required.createEl('h2', { cls: 'sd-heading', text: current ? 'Also required' : 'Required for this stage' });
    rows(required, also, row);
  }
  if (split.helps.length) {
    const groups = groupByPurpose(split.helps, split.index);
    const chosen = state.stuck.get(stage.id);
    const active = groups.find((group) => group.purpose.key === chosen) ?? groups[0]!;
    const fold = parent.createEl('details', { cls: 'sd-leaf-part sd-stuck' });
    keepFold(fold, state, `stuck:${stage.id}`, split.helps.some((material) => row.open.has(material.key)));
    const summary = fold.createEl('summary', { cls: 'sd-stuck-summary' });
    const title = summary.createSpan({ cls: 'sd-heading', text: 'If you get stuck' });
    title.createSpan({ cls: 'sd-turn', attr: { 'aria-hidden': 'true' } });
    summary.createSpan({ cls: 'sd-row-facts', text: helpLine(groups) });
    if (groups.length > 1) {
      filterTabs(fold, 'What the helping materials are for',
        groups.map((group) => [group.purpose.key, group.purpose.label] as const),
        active.purpose.key,
        (key) => { state.stuck.set(stage.id, key); view.render(); });
    }
    // Inside a purpose, type then rank (D1): the row's second line names the type.
    rows(fold, active.types.flatMap((type) => type.materials), row, active);
  }
  renderKept(parent, split.kept, row, state);
}

/** One stage's list on the road: counted, what it requires first, every material once. */
export function renderStageMaterialList(parent: HTMLElement, context: StageMaterialsContext): void {
  const { view, unit, stage } = context;
  const split = splitStage(context.materials, context.durable, stage);
  const total = split.required.length + split.helps.length + split.kept.length;
  if (!total) return;
  const state = materialsState(view.leaf, unit.id);
  const row = rowContext(context, state);
  const fold = parent.createEl('details', { cls: 'sd-stop-materials' });
  keepFold(fold, state, `stage:${stage.id}`, [...split.required, ...split.helps, ...split.kept].some((material) => row.open.has(material.key)));
  const summary = fold.createEl('summary', { cls: 'sd-stop-summary' });
  summary.createSpan({ text: plural(total, 'material') });
  summary.createSpan({ cls: 'sd-turn', attr: { 'aria-hidden': 'true' } });
  const part = (label: string, materials: readonly LectureMaterial[]) => {
    if (!materials.length) return;
    fold.createDiv({ cls: 'sd-stage-part', text: label });
    rows(fold, materials, row);
  };
  part('Required', split.required);
  part('Helps', split.helps);
  renderKept(fold, split.kept, row, state);
}
