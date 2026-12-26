/**
 * A lecture as a road: from the lecture before, through its stages, to the one
 * after. The stage you are in is a raised card with its first step on it; every
 * other stage is a stop, and opens its own materials in place.
 */
import { button, disclosure, icon, plural } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { currentWorkResource } from '../../features/stage-resources';
import { placeWords } from '../../features/unit/material-words';
import { materialTypeDef } from '../../features/unit/material-purpose';
import { readArtifacts, stageProgress, type StageRecordView } from '../../features/unit/model';
import { renderPlanControls } from '../../features/unit/shell';
import { asLabel, asString } from '../../projection/readers';
import { materialObject } from './objects';
import { chevron, deskRow, sideGroup, sideRow, stageName, unitLabel } from './parts';
import { peek } from './peek';
import { conceptPeeks, lecturePeek, listed } from './peek-cards';
import { placedMaterial, renderStageMaterialList } from './stage-materials';
import { hasBegun, orderedUnits } from './study-work';
import { openStage, renderKit, stageLook, stageMaterials, type UnitContext } from './unit-context';

/** "6 stages and 29 materials. Every stage is exam-critical." */
export function roadFacts(context: UnitContext): string {
  const { stages } = context.studyMap;
  const { done } = stageProgress(stages);
  const materials = plural(context.materials().length, 'material');
  const reached = done === 0 ? `${plural(stages.length, 'stage')} and ${materials}.`
    : done === stages.length ? `All ${plural(stages.length, 'stage')} done, ${materials}.`
      : `${done} of ${plural(stages.length, 'stage')} done, ${materials}.`;
  return allCritical(context) ? `${reached} Every stage is exam-critical.` : reached;
}

function allCritical(context: UnitContext): boolean {
  return context.studyMap.stages.every((stage) => stage.examCritical);
}

/** Where the road comes from, and where it goes on. */
function neighbour(parent: HTMLElement, context: UnitContext, record: ProjectionRecord, way: 'from' | 'on'): void {
  const { store, nav } = context.view.plugin;
  const { number, place, title } = unitLabel(record, store.get(context.unit.moduleId));
  const link = parent.createEl('button', { cls: `sd-road-end is-${way} is-clickable`, attr: { type: 'button' } });
  if (way === 'from') {
    link.createSpan({ text: number ? `From ${place}, ${title}` : `From ${title}` });
  } else {
    link.createSpan({ cls: 'sd-road-word', text: number ? `On to ${place}` : 'On to' });
    const name = link.createSpan({ cls: 'sd-road-next', text: title });
    chevron(name);
  }
  link.addEventListener('click', () => { void nav.openUnit(asString(record.id) ?? ''); });
  peek(link, () => lecturePeek(store, record), 'below');
}

export function renderRoad(parent: HTMLElement, context: UnitContext): void {
  const { view, unit, studyMap } = context;
  const order = orderedUnits(view.plugin.store, unit.moduleId, unit.componentId);
  const position = order.findIndex((row) => row.id === unit.id);
  const before = position > 0 ? order[position - 1] : undefined;
  const after = position >= 0 ? order[position + 1] : undefined;
  const road = parent.createDiv({ cls: 'sd-road' });
  if (before) neighbour(road, context, before, 'from');
  const route = road.createDiv({ cls: 'sd-route', attr: { role: 'list', 'aria-label': 'Stages in order' } });
  studyMap.stages.forEach((stage, index) => renderStop(route, context, stage, index));
  if (after) neighbour(road, context, after, 'on');
}

function renderStop(route: HTMLElement, context: UnitContext, stage: StageRecordView, index: number): void {
  const look = stageLook(stage, context.studyMap.currentStageId);
  const stop = route.createDiv({
    cls: `sd-stop${look.done ? ' is-done' : ''}${look.here ? ' is-here' : ''}`,
    attr: { role: 'listitem', 'aria-label': `Stage ${index + 1}${look.done ? ', done' : look.here ? ', you are here' : ''}` },
  });
  const marker = stop.createDiv({ cls: 'sd-stop-marker', attr: { 'aria-hidden': 'true' } });
  if (look.done) icon(marker.createSpan(), 'check');
  else marker.createSpan({ text: String(index + 1) });
  const body = stop.createDiv({ cls: 'sd-stop-body' });
  const tags = (line: HTMLElement) => {
    if (look.tag) line.createSpan({ cls: 'sd-tag', text: look.tag });
    if (stage.examCritical && !allCritical(context)) line.createSpan({ cls: 'sd-tag', text: 'Exam-critical' });
  };
  if (look.here) {
    const line = body.createDiv({ cls: 'sd-stop-here' });
    line.createSpan({ cls: 'sd-here', text: 'You are here' });
    tags(line);
    body.createEl('h2', { cls: 'sd-heading', text: stageName(stage.title) });
    if (stage.objective) body.createEl('p', { cls: 'sd-reading', text: stage.objective });
    renderFirstStep(body, context, stage);
  } else {
    const head = body.createEl('button', {
      cls: 'sd-stop-head is-clickable',
      attr: { type: 'button', 'aria-label': `Open stage: ${stageName(stage.title)}` },
    });
    const line = head.createSpan({ cls: 'sd-stop-line' });
    line.createEl('strong', { cls: 'sd-heading', text: stageName(stage.title) });
    tags(line);
    if (stage.objective) head.createSpan({ cls: 'sd-stop-says', text: stage.objective });
    head.addEventListener('click', () => openStage(context, stage.id));
  }
  renderStageMaterialList(body, stageMaterials(context, stage));
}

/** The first thing to take up in the stage you are in, and the one filled action of the page. */
function renderFirstStep(parent: HTMLElement, context: UnitContext, stage: StageRecordView): void {
  const start = currentWorkResource(stage.resources);
  const row = parent.createDiv({ cls: 'sd-stop-start' });
  const material = start ? placedMaterial(context.materials(), stage.id, start) : null;
  if (start) {
    if (material) materialObject(row, material.type, material.sourceId ? context.view.plugin.store.get(material.sourceId) : null);
    const copy = row.createDiv({ cls: 'sd-row-copy' });
    copy.createSpan({ cls: 'sd-row-strong', text: start.label });
    copy.createSpan({
      cls: 'sd-row-facts',
      text: [material ? materialTypeDef(material.type).singular : '', placeWords(start.locator)].filter(Boolean).join(', '),
    });
  }
  button(row, hasBegun(context.durable) ? 'Continue' : 'Start', () => openStage(context, stage.id), 'cta');
}

/** The side column: the lecture's own notes and exercises, and what it teaches. */
export function renderRoadSide(side: HTMLElement, context: UnitContext): void {
  const { view, unit, durable, studyMap } = context;
  const { store, nav } = view.plugin;
  renderKit(side, context);
  const taught = new Map<string, number[]>();
  durable.stages.forEach((stage, index) => {
    for (const id of stage.concepts) taught.set(id, [...(taught.get(id) ?? []), index + 1]);
  });
  for (const id of unit.knowledgeNodes.flatMap((node) => node.conceptIds)) if (!taught.has(id)) taught.set(id, []);
  const concepts = [...taught].flatMap(([id, stages]) => {
    const record = store.get(id);
    return record ? [{ id, title: asLabel(record), stages }] : [];
  });
  if (concepts.length) {
    const card = conceptPeeks(store);
    const group = sideGroup(side, 'Concepts', () => nav.openAtlas({ concept: null, module: unit.moduleId, lens: 'prerequisites' }));
    for (const { id, title, stages } of concepts) {
      const row = sideRow(group, title, () => nav.openAtlas({ concept: id, module: unit.moduleId, lens: 'prerequisites' }));
      const where = stages.length ? `Stage${stages.length > 1 ? 's' : ''} ${listed(stages.map(String), 3)} of this lecture` : null;
      peek(row, () => card(id, where));
    }
  }
  const draft = view.plugin.getUnitNoteDraft(unit.id, studyMap.stages.map((stage) => stage.record));
  if (typeof draft.text === 'string' && draft.text.trim()) {
    sideRow(sideGroup(side, 'Your note'), 'Continue your draft', () => view.plugin.openUnitNote(unit.record, studyMap.record), {
      glyph: 'square-pen', under: 'Kept on this Mac until you record it',
    });
  }
}

/** Under the road: what is rarely needed, folded away. */
export function renderRoadFolds(parent: HTMLElement, context: UnitContext): void {
  const { view, unit, durable, studyMap } = context;
  const { store, nav } = view.plugin;
  const folds = parent.createDiv({ cls: 'sd-folds' });
  renderPlanControls(view, disclosure(folds, 'Adjust this plan', 'sd-fold'), unit, durable, studyMap, context.temporary, context.options);
  const others = readArtifacts(unit.record.artifacts).other.flatMap((id) => {
    const record = store.get(id);
    return record ? [record] : [];
  });
  if (!others.length) return;
  const more = disclosure(folds, others.length === 1 ? '1 more note' : `${others.length} more notes`, 'sd-fold');
  for (const record of others) {
    const row = deskRow(more, 'sd-plain-row', `Open ${asLabel(record)}`, () => nav.openRecord(record));
    row.createSpan({ cls: 'sd-row-copy', text: asLabel(record) });
    chevron(row);
  }
}
