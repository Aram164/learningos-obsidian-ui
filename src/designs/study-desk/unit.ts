/**
 * One lecture. Its pages share a frame: the road through its stages, all its
 * materials, its notes. Working on a stage opens the book (session.ts).
 */
import { button, icon, overflowMenu, plural } from '../../components';
import type { LectureMaterial } from '../../features/unit/material-purpose';
import { readStudyMap, readUnitRecord } from '../../features/unit/model';
import { selectedStage, sittingStudyMap } from '../../features/unit/shell';
import { stageMaterialOptions } from '../../features/unit/stage';
import type { UnitScreenHost } from '../screens';
import { lectureMaterialsFor, renderLectureMaterials } from './lecture-materials';
import { renderRoad, renderRoadFolds, renderRoadSide, roadFacts } from './lecture-road';
import { chevron, deskHead, deskHeading, deskPage, deskRow, deskTabs, moduleName, stageName, unitLabel } from './parts';
import { renderSession } from './session';
import { openStage, renderKit, showMode, unitCrumbs, type UnitContext } from './unit-context';
import { unitMode } from './unit-mode';
import { renderUnplannedUnit } from './unit-unplanned';

type LecturePage = 'plan' | 'materials' | 'notes';

export function renderDeskUnit(view: UnitScreenHost): boolean {
  view.contentEl.removeClass('sd-lecture-materials');
  const projectedUnit = view.unitId ? view.plugin.store.get(view.unitId) : null;
  const unit = readUnitRecord(projectedUnit, view.unitId);
  const projectedMap = unit ? view.plugin.store.mapForUnit(unit.id) : null;
  if (!unit) return false;
  if (!projectedMap) return renderUnplannedUnit(view, unit, false);
  const durable = readStudyMap(projectedMap);
  const { studyMap, temporary } = sittingStudyMap(view, unit.id, durable);
  const first = studyMap.stages[0];
  if (!first) return renderUnplannedUnit(view, unit, true);
  const stage = selectedStage(view, unit.id, studyMap, first, Boolean(temporary));
  const options = stageMaterialOptions(view, unit);
  let materials: readonly LectureMaterial[] | null = null;
  const context: UnitContext = {
    view, unit, durable, studyMap, temporary: Boolean(temporary), stage, options,
    expected: view.plugin.store.artifactGuard(unit.id, typeof studyMap.record.id === 'string' ? studyMap.record.id : null),
    materials: () => (materials ??= lectureMaterialsFor(view, unit, durable, options)),
  };
  const mode = unitMode(view.leaf, unit.id);
  if (mode === 'session') renderSession(context);
  else renderLecture(context, mode);
  return true;
}

function pageFacts(context: UnitContext, page: LecturePage): string {
  if (page === 'plan') return roadFacts(context);
  const stages = plural(context.durable.stages.length, 'stage');
  if (page === 'materials') return `${plural(context.materials().length, 'material')} for ${stages}, the best ones first`;
  const notes = context.view.plugin.store.unitNoteSections(context.unit.id).length;
  return notes ? `${plural(notes, 'recorded note')} in ${stages}` : 'Nothing recorded yet';
}

function renderLecture(context: UnitContext, page: LecturePage): void {
  const { view, unit, studyMap } = context;
  const { store, nav } = view.plugin;
  const module = store.get(unit.moduleId);
  const root = deskPage(view.contentEl, 'plan', store);
  const actions = deskHead(root, unitCrumbs(context), view, (slot) => deskTabs(
    slot, root, 'Plan view',
    [['plan', 'Stages'], ['materials', 'Materials'], ['notes', 'Notes']] as const,
    page, (next) => { showMode(context, next); },
  ));
  overflowMenu(actions, [
    ['Write a note', () => view.plugin.openUnitNote(unit.record, studyMap.record)],
    [`Concepts of ${moduleName(module)}`, () => nav.openAtlas({ concept: null, module: unit.moduleId, lens: 'prerequisites' })],
  ], 'More for this lecture');
  button(actions, 'End session', () => view.plugin.reviewSessionEnd(), 'quiet');
  const head = root.createDiv({ cls: 'sd-title-copy' });
  head.createEl('h1', { cls: 'sd-title', text: unitLabel(unit.record, module).title });
  head.createDiv({ cls: 'sd-facts', text: pageFacts(context, page) });
  const layout = root.createDiv({ cls: `sd-plan-layout is-${page}` });
  const main = layout.createDiv({ cls: 'sd-plan-main' });
  const side = layout.createDiv({ cls: `sd-side${page === 'materials' ? ' sd-mat-side' : ''}` });
  if (context.temporary) {
    main.createDiv({ cls: 'sd-callout', text: `For this sitting: ${studyMap.stages.length} of ${context.durable.stages.length} stages. Recording work or a new snapshot ends this order.` });
  }
  if (page === 'materials') {
    root.addClass('sd-lecture-materials');
    renderLectureMaterials(main, side, {
      view, unit, durable: context.durable, options: context.options, expected: context.expected,
    });
  } else if (page === 'notes') {
    renderNotes(main, side, context);
  } else {
    renderRoad(main, context);
    renderRoadFolds(main, context);
    renderRoadSide(side, context);
  }
}

/** The lecture's one note, then what each stage has recorded. */
function renderNotes(main: HTMLElement, side: HTMLElement, context: UnitContext): void {
  const { view, unit, studyMap } = context;
  const { store } = view.plugin;
  const { text } = view.plugin.getUnitNoteDraft(unit.id, studyMap.stages.map((row) => row.record));
  const draft = typeof text === 'string' ? text.trim() : '';
  const card = main.createDiv({ cls: 'sd-card sd-notes-card' });
  deskHeading(card, 'Your note');
  card.createEl('p', {
    cls: draft ? 'sd-reading' : 'sd-note',
    text: draft ? draft.slice(0, 360) : 'One note stays with this lecture. Write while you work; it is kept on this Mac until you record it.',
  });
  button(card, draft ? 'Continue' : 'Write', () => view.plugin.openUnitNote(unit.record, studyMap.record), 'cta');

  const sections = store.unitNoteSections(unit.id);
  const list = main.createDiv({ cls: 'sd-notes-stages' });
  deskHeading(list, 'By stage');
  studyMap.stages.forEach((row, index) => {
    const count = sections.filter((entry) => entry.stage_ids.includes(row.id)).length;
    const line = deskRow(list, 'sd-note-stage-row', `Open stage ${index + 1}: ${stageName(row.title)}`, () => openStage(context, row.id));
    line.createSpan({ cls: 'sd-unit-number', text: String(index + 1) });
    line.createSpan({ cls: 'sd-row-copy sd-row-title', text: stageName(row.title) });
    if (count) {
      const fact = line.createSpan({ cls: 'sd-row-facts sd-note-count' });
      icon(fact.createSpan({ cls: 'sd-side-glyph' }), 'file-text');
      fact.createSpan({ text: plural(count, 'note') });
    }
    chevron(line);
  });
  renderKit(side, context);
}
