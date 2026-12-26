import { manifestFreshness } from '../../components';
import type { UnitShellHost } from './ports';
import {
  button,
  disclosure,
  empty,
  pageHeader,
  section,
} from '../../components';
import {
  asLabel as projectedLabel,
  asString as projectedString,
} from '../../projection/readers';
import {
  type UnitRecordView,
  type StageRecordView,
  type StudyMapView,
  type MaterialOptionView,
  readUnitRecord,
  readStudyMap,
  readMaterialOptions,
  stageProgress,
} from './model';
import { renderMaterialOverview } from './materials';
import { renderLearningRouteRail } from '../learning-route';
import { StructuralEditModal, UnitMapImportModal } from './map-import';
import { asPlanTemplate } from '../plan-template';
import { readStudySequence, StudySequenceModal } from './sequence';

export function render(
  view: UnitShellHost,
): void {
    const root = view.contentEl;

    root.empty();
    manifestFreshness(root, view.plugin.store);
    root.addClass(
      'los-root',
      'los-unit-view',
    );

    const routeUnitId =
      view.unitId;

    const projectedUnit =
      routeUnitId
        ? view.plugin.store.get(
          routeUnitId,
        )
        : null;

    const unit = readUnitRecord(
      projectedUnit,
      routeUnitId,
    );

    if (!unit) {
      empty(
        root,
        'Unit unavailable',
        'Return to its module.',
      );

      return;
    }

    const module =
      view.plugin.store.get(
        unit.moduleId,
      );

    const project =
      view.plugin.store.projectForUnit(
        unit.record,
      );

    const ownerLabel =
      projectedLabel(
        project,
        projectedLabel(
          module,
          unit.moduleId,
        ),
      );

    const header = pageHeader(
      root,
      `${ownerLabel} · ${unit.kind}`,
      unit.title,
      unit.scope,
    );

    const headerActions =
      header.createDiv({
        cls: 'los-actions',
      });

    if (project) {
      button(
        headerActions,
        'Back to project',
        () => view.plugin.nav.back(),
        'quiet',
      );
    } else {
      button(
        headerActions,
        'Back to module',
        () => view.plugin.nav.openModule(
          unit.moduleId,
        ),
        'quiet',
      );
    }

    /* Figma 14:502 puts one Secondary action at the top right of the unit and
     * it is this one. It used to live only at the bottom of the overflow menu,
     * six items down, which is not where you reach for the thing you do at the
     * end of every session. It is listed once, here.
     *
     * A unit with no ordered stages has nothing to study yet, so it offers no
     * End session and says so instead (UI audit REV-02). Ending a session
     * stays one command away for everything else. */
    const studiable = readStudyMap(view.plugin.store.mapForUnit(unit.id) ?? {}).stages.length > 0;
    if (studiable) {
      button(
        headerActions,
        'End session',
        () => view.plugin.reviewSessionEnd(),
        'info',
      );
    } else {
      headerActions.createSpan({
        cls: 'los-micro los-unit-session-state',
        text: 'Not studying here yet: this unit has no study map.',
        attr: { role: 'status' },
      });
    }

    const sourceMap =
      view.plugin.store.sourceMap(
        unit.moduleId,
      );

    const materialOptions =
      readMaterialOptions(
        sourceMap?.sources,
        unit.id,
        unit.record.source_selections,
      );

    const materialSynthesis =
      view.plugin.store.materialSynthesisForUnit(
        unit.id,
      );

    const hasMaterialOverview =
      unit.knowledgeNodes.length > 0
      || materialOptions.length > 0
      || materialSynthesis !== null;

    /* Handoff §7.5 gives `/learn/:unit` one job: ordered stages on the left,
     * the selected stage in the centre. The knowledge map and the complete
     * menu are Figma screen 11 (Source menu); stacking them above the layout
     * put two full-width sections between the learner and the thing the route
     * is named after. They stay on the page and stay complete — WORKFLOWS.md
     * step 7 says a study map never replaces or truncates the menu — they just
     * stop leading it. A unit with no map still opens on the menu, because
     * there the menu is the whole account of what the lecture offers. */
    const renderMaterials = (includeMenu = true): void => {
      if (!hasMaterialOverview) return;

      renderMaterialOverview(
        view,
        root,
        unit,
        materialOptions,
        materialSynthesis,
        includeMenu,
      );
    };

    const projectedStudyMap =
      view.plugin.store.mapForUnit(
        unit.id,
      );

    if (!projectedStudyMap) {
      renderMaterials();

      /* The producer decides whether this unit is owed a map; the interface
       * only reports it. A complete material menu says what may be used, not
       * in what order or against what proof, so it never discharges the
       * obligation (OPERATOR.md rule 6). */
      const owed = unit.needsStudyMap;

      const missing = section(
        root,
        owed ? 'Study map required' : 'Personal study path (optional)',
      );

      const projectId =
        projectedString(project?.id)
        ?? undefined;

      const componentId =
        unit.componentId
        ?? undefined;

      const words = missingMapWords(owed, hasMaterialOverview);

      empty(
        missing,
        words.title,
        words.text,
        words.action,
        () => view.plugin.askAiScoped(
          words.request,
          {
            moduleId: unit.moduleId,
            projectId,
            unitId: unit.id,
            componentId,
          },
        ),
      );

      // Planning a map starts from material; with none mapped here, the
      // module's sources are the place to look (UI audit REV-02).
      if (!hasMaterialOverview && !project) {
        button(missing, 'Open module resources',
          () => view.plugin.nav.openModuleDetail(unit.moduleId, null, 'resources'), 'quiet')
          .addClass('los-unit-module-resources');
      }

      /* The other half of "the core imports it only after review": the place
       * to apply a map that has already been through the audit. Authoring
       * happens elsewhere; this is the gate, and it refuses anything that is
       * not on the current creation template. */
      openMapImport(
        view,
        missing,
        unit,
        false,
      );

      view.renderArtifacts(
        root,
        unit,
      );

      return;
    }

    const durableStudyMap = readStudyMap(projectedStudyMap);
    const { studyMap, temporary } = sittingStudyMap(view, unit.id, durableStudyMap);

    /* Deriving the first stage here rather than testing `.length` is what lets
     * the compiler carry "this map has stages" through the rest of the render;
     * the two conditions are equivalent. */
    const firstStage = studyMap.stages[0];

    if (!firstStage) {
      renderMaterials();

      const bare = section(
        root,
        'Study map needs stages',
      );

      empty(
        bare,
        'This study map has no stages yet',
        'Stage authoring belongs to the core — import a map or add stages there, then rebuild views.',
      );

      view.renderArtifacts(
        root,
        unit,
      );

      return;
    }

    const stage = selectedStage(view, unit.id, studyMap, firstStage, Boolean(temporary));

    renderPlanControls(
      view,
      root,
      unit,
      durableStudyMap,
      studyMap,
      Boolean(temporary),
      materialOptions,
    );

    /* 14:502 is an eyebrow, a title and one action — no third line. The
     * summary that stood here restated the stage count, the completed count
     * and the current stage title, all three of which the rail and the stage
     * head now state where the eye already is. */
    const layout = root.createDiv({
      cls: 'los-unit-layout',
    });

    view.renderRail(
      layout,
      unit,
      studyMap,
      stage,
    );

    view.renderStage(
      layout,
      unit,
      studyMap,
      stage,
    );

    renderMaterials(false);

    const more = disclosure(
      root,
      'Unit artifacts and evidence',
      'los-unit-extras',
    );

    view.renderArtifacts(
      more,
      unit,
    );
  }

/**
 * The one place the interface applies a reviewed study map.
 *
 * It carries the file's path to `unit.map.import` and nothing else: Core reads
 * the file, checks it against the creation template and the study-map schema,
 * and refuses it whole. The SOP's coverage audit is unchanged and still
 * happens before this point.
 */
export function openMapImport(
  view: UnitShellHost,
  parent: HTMLElement,
  unit: UnitRecordView,
  replacing: boolean,
): void {
  const actions = parent.createDiv({
    cls: 'los-actions',
  });

  button(
    actions,
    replacing
      ? 'Replace with reviewed map'
      : 'Import reviewed map',
    () => new UnitMapImportModal(
      view.app,
      {
        unitId: unit.id,
        unitTitle: unit.title,
        replacing,
        template: async () => asPlanTemplate(
          await view.plugin.gateway.planTemplate(
            'curriculum',
            unit.title,
            {
              unitId: unit.id,
              moduleId: unit.moduleId,
            },
          ),
        ),
        // Read-only: it writes nothing, so it does not go through the write
        // queue and needs no snapshot guard of its own.
        preview: (file, replace, overrides) => view.plugin.gateway.previewUnitMapImport(
          unit.id,
          file,
          replace,
          overrides,
        ),
        check: (file, replace, overrides) => view.plugin.gateway.checkUnitMapImport(
          unit.id,
          file,
          replace,
          overrides,
        ),
        submit: (review) => view.plugin.mutate(
          () => view.plugin.gateway.importUnitMap(review),
        ),
      },
    ).open(),
    replacing ? 'quiet' : 'cta',
  );
}

/** Replace, re-sequence or adjust a plan: the same controls whichever design draws the plan. */
export function renderPlanControls(
  view: UnitShellHost,
  parent: HTMLElement,
  unit: UnitRecordView,
  durableStudyMap: StudyMapView,
  studyMap: StudyMapView,
  temporary: boolean,
  materialOptions: readonly MaterialOptionView[],
): void {
    const mapId = String(durableStudyMap.record.id);
    const durableIds = durableStudyMap.stages.map(s => s.id);
    const provenance = parent.createDiv({
      cls: 'los-map-provenance',
    });

    /* Keep the replacement gate visible with the map it replaces, including
     * at an 800 px window height. */
    provenance.createSpan({
      cls: 'los-micro',
      text:
        studyMap.planTemplateVersion === null
          ? 'This study map predates plan template v1. It stays readable; a replacement is imported from the current template.'
          : `Study map on plan template v${studyMap.planTemplateVersion}.`,
    });

    openMapImport(
      view,
      provenance,
      unit,
      true,
    );

    if (temporary) {
      provenance.createEl('p', { text: `Temporary sequence: ${studyMap.stages.length} of ${durableStudyMap.stages.length} stages for this sitting. Recording work or changing the snapshot expires this choice.` });
      button(provenance, 'Show full durable plan', () => { view.temporarySequence.clear(); view.render(); }, 'quiet');
    } else if (view.temporarySequence.notice) provenance.createEl('p', { text: view.temporarySequence.notice });
    button(provenance, 'Sequence for this sitting', () => {
      const snapshot = view.plugin.store.snapshotId;
      const lifetime = view.temporarySequence.generation;
      const isCurrent = () => view.unitId === unit.id && view.temporarySequence.generation === lifetime;
      if (!snapshot || view.plugin.store.stale) return;
      new StudySequenceModal(view.app, {
        studyMap: durableStudyMap,
        isCurrent,
        check: async ids => readStudySequence(await view.plugin.gateway.studySequence(unit.id, ids, snapshot), unit.id, mapId, snapshot, ids, durableIds),
        use: async preview => {
          if (!isCurrent()) throw new Error('The Unit view or sitting ended. Check a fresh sequence.');
          view.temporarySequence.use(preview, view.plugin.store.snapshotId, view.plugin.store.stale);
          view.render();
        },
      }).open();
    }, 'quiet');

    button(provenance, 'Adjust study plan', () => new StructuralEditModal(view.app, {
      studyMap: durableStudyMap, materials: materialOptions,
      check: edit => view.plugin.gateway.checkStructuralEdit(unit.id, edit),
      submit: review => view.plugin.mutate(() => view.plugin.gateway.importUnitMap(review)),
      discard: review => { void view.plugin.gateway.discardStructuralReview(review).catch(() => {}); },
    }).open(), 'quiet');

}

/** The durable map, or the temporary order chosen for this sitting. */
export function sittingStudyMap(
  view: Pick<UnitShellHost, 'plugin' | 'temporarySequence'>,
  unitId: string,
  durable: StudyMapView,
) {
  const temporary = view.temporarySequence.current(unitId, String(durable.record.id),
    durable.stages.map(s => s.id), view.plugin.store.snapshotId, view.plugin.store.stale);
  const studyMap: StudyMapView = temporary ? { ...durable,
    stages: temporary.stages.map(s => durable.stages.find(stage => stage.id === s.id)!) } : durable;
  return { studyMap, temporary };
}

/**
 * What a unit without an ordered map says, and what the agent is asked for.
 * The producer decides whether a map is owed (OPERATOR.md rule 6); this only words it.
 */
export function missingMapWords(owed: boolean, hasMaterials: boolean): {
  readonly title: string;
  readonly text: string;
  readonly action: string;
  readonly request: string;
} {
  if (!owed) {
    return {
      title: 'No personal path selected',
      text: 'This unit is complete, archived, or belongs to a module you are no longer studying. Create a path only if you want progress tracking anyway.',
      action: 'Build optional path with AI',
      request: 'Propose an optional personal study-map JSON document using only materials I choose from this unit material overview. Do not replace or summarize the overview, and do not write files; include exact source actions and done-when criteria.',
    };
  }
  return {
    title: 'This unit has no ordered study map',
    text: hasMaterials
      ? 'The material menu above says what may be used. A map says in what order and against what proof, and it is what makes progress trackable. AI may propose one; the core imports it only after review.'
      : 'No material is mapped to this unit yet, so there is nothing to order here. The module’s own sources are listed on its Resources tab. AI may propose a scoped map; the core imports it only after review.',
    action: 'Create map with AI',
    request: 'Propose one study-map JSON document for this unit, ordered over the materials in its overview. Do not replace or summarize the overview, and do not write files; include exact source actions and done-when criteria.',
  };
}

/** The stage on screen: the view's choice if it still exists, else the map's current one. */
export function selectedStage(
  view: Pick<UnitShellHost, 'plugin' | 'stageId'>,
  unitId: string,
  studyMap: StudyMapView,
  firstStage: StageRecordView,
  temporary: boolean,
): StageRecordView {
    const stageIds = new Set(
      studyMap.stages.map(
        (stage) => stage.id,
      ),
    );

    if (
      !view.stageId
      || !stageIds.has(view.stageId)
    ) {
      view.stageId =
        (
          studyMap.currentStageId
          && stageIds.has(
            studyMap.currentStageId,
          )
        )
          ? studyMap.currentStageId
          : firstStage.id;

      if (!temporary) view.plugin.setSelectedStage(unitId, view.stageId);
    }

    return studyMap.stages.find(
        (candidate) =>
          candidate.id
          === view.stageId,
      )
      ?? firstStage;
}

export function renderRail(
  view: UnitShellHost,

    layout: HTMLElement,
    unit: UnitRecordView,
    studyMap: StudyMapView,
    current: StageRecordView,
  ): void {
    const { done: completedCount } = stageProgress(studyMap.stages);

    const temporary = view.temporarySequence.active;
    const fullMap = readStudyMap(view.plugin.store.mapForUnit(unit.id)!);
    const { done: fullCompleted } = stageProgress(fullMap.stages);
    const currentIndex = studyMap.stages.findIndex(
      (stage) => stage.id === current.id,
    );
    const rail = renderLearningRouteRail(layout, {
      title: view.temporarySequence.active ? 'For this sitting' : 'Stages',
      ariaLabel: 'Ordered learning stages',
      progressLabel: temporary ? 'Completion for this sitting' : 'Overall learning route progress',
      showProgress: false,
      titleMeta: temporary ? [
        `For this sitting: ${completedCount} of ${studyMap.stages.length} complete`,
        `Full plan: ${fullCompleted} of ${fullMap.stages.length} complete`,
      ] : `${completedCount} of ${studyMap.stages.length} complete`,
      completed: completedCount,
      selectedId: current.id,
      items: studyMap.stages.map((stage, index) => ({
        id: stage.id,
        number: index + 1,
        title: stage.title,
        state: stage.status,
        marker: stage.status === 'complete'
          ? 'Complete'
          : stage.status === 'skipped'
            ? 'Skipped'
            : index === currentIndex
              ? `Done when · ${stage.doneWhen.length} criteria`
              : index > currentIndex
                ? 'Not started'
                : '',
      })),
      select: (stageId) => { void view.selectStage(stageId); },
    });

    const stageRecords =
      studyMap.stages.map(
        (stage) => stage.record,
      );

    const add = button(
      rail,
      'Add note',
      () => view.plugin.openUnitNote(
        unit.record,
        studyMap.record,
      ),
      'quiet',
    );

    add.addClass(
      'los-add-unit-note',
    );

    const draft =
      view.plugin.getUnitNoteDraft(
        unit.id,
        stageRecords,
      );

    if (
      typeof draft.text === 'string'
      && draft.text.trim()
    ) {
      rail.createDiv({
        cls:
          'los-micro los-unit-note-draft',
        text:
          'Unsaved unit-note draft kept locally.',
      });
    }
  }
