import { renderStageContext, renderArtifacts } from '../features/unit/context';
import { renderStage, renderActionBar } from '../features/unit/stage';
import { render, renderRail } from '../features/unit/shell';
import {
  ItemView,
  Notice,
  type WorkspaceLeaf,
} from 'obsidian';
import { VIEW_UNIT } from '../constants';
import { TemporaryStudySequence } from '../features/unit/sequence';
import { drawDesignScreen } from '../designs/registry';
import { setUnitMode, unitMode, type UnitMode } from '../designs/study-desk/unit-mode';
import { materialsState, setFilter } from '../features/unit/materials-state';
import type { MaterialFilter } from '../features/unit/material-purpose';

const UNIT_LOCAL = Symbol('unit-local-state');

import {
  UnitRecordView,
  StageRecordView,
  StudyMapView,
  UnitPlugin,
  errorMessage,
  readUnitViewState,
} from '../features/unit/model';
import { withRenderFocus } from '../accessibility/render-focus';

/**
 * The Unit is where learning actually happens, so it gets the strictest
 * discipline: a stage rail and one current-work panel. Notes are added once
 * after a learning session from the action at the end of the rail; they never
 * occupy a permanent panel or become mandatory per stage.
 */
export class UnitView extends ItemView {
  readonly plugin: UnitPlugin;

  unitId: string | null;

  stageId: string | null;

  private mutationPending = false;
  readonly temporarySequence = new TemporaryStudySequence();

  clearTemporarySequence(): void { this.temporarySequence.clear(); this.render(); }
  async onClose(): Promise<void> { this.temporarySequence.clear(); }

  constructor(
    leaf: WorkspaceLeaf,
    plugin: UnitPlugin,
  ) {
    super(leaf);

    this.plugin = plugin;
    this.unitId = null;
    this.stageId = null;
  }

  getViewType(): string {
    return VIEW_UNIT;
  }

  getDisplayText(): string {
    return 'LearningOS · Unit';
  }

  async setState(
    state: unknown = {},
  ): Promise<void> {
    const parsed =
      readUnitViewState(state);

    const nextUnitId =
      parsed.unitId
      ?? this.unitId;

    if (nextUnitId !== this.unitId) {
      this.temporarySequence.clear();
      this.stageId = null;
    }

    this.unitId = nextUnitId;

    const requestedStageId =
      parsed.hasStageId
        ? parsed.stageId ?? null
        : null;

    const selectedStageId =
      this.unitId
        ? this.plugin.getSelectedStage(
          this.unitId,
        )
        : null;

    this.stageId =
      requestedStageId
      ?? selectedStageId
      ?? this.stageId;

    this.render();
  }

  readonly recordStep = (): void => { this.plugin.router.recordLocalStep(this.leaf); };

  /**
   * #25: the unit pane's working state beside its route — which view of the
   * lecture is showing (plan, session, materials, notes), the materials
   * filter and the stage the materials were opened from — so Back and Forward
   * return to it. Recorded progress is never part of this.
   */
  captureLocalState(): unknown {
    if (!this.unitId) return undefined;
    const materials = materialsState(this.leaf, this.unitId);
    return {
      [UNIT_LOCAL]: true,
      unitId: this.unitId,
      mode: unitMode(this.leaf, this.unitId),
      filter: { ...materials.filter },
      returnStageId: materials.returnStageId,
    };
  }

  restoreLocalState(state: unknown): void {
    if (!state || typeof state !== 'object' || (state as Record<symbol, unknown>)[UNIT_LOCAL] !== true) return;
    const local = state as { unitId: string; mode: UnitMode; filter: MaterialFilter; returnStageId: string | null };
    if (local.unitId !== this.unitId) return;
    setUnitMode(this.leaf, local.unitId, local.mode);
    const materials = materialsState(this.leaf, local.unitId);
    setFilter(materials, { ...local.filter });
    materials.returnStageId = local.returnStageId;
    this.render();
  }

  getState(): {
    unitId: string | null;
    stageId: string | null;
  } {
    return {
      unitId: this.unitId,
      stageId: this.temporarySequence.active && this.unitId ? this.plugin.getSelectedStage(this.unitId) : this.stageId,
    };
  }

  async onOpen(): Promise<void> {
    const state =
      readUnitViewState(
        this.leaf.getViewState().state,
      );

    this.unitId =
      state.unitId
      ?? this.unitId;

    const selectedStageId =
      this.unitId
        ? this.plugin.getSelectedStage(
          this.unitId,
        )
        : null;

    this.stageId =
      (
        state.hasStageId
          ? state.stageId ?? null
          : null
      )
      ?? selectedStageId
      ?? this.stageId;

    this.render();
  }

    render(): void {
    // #24: a redraw (a fold, a filter) keeps keyboard focus on the same control.
    withRenderFocus(this.contentEl, () => {
      if (drawDesignScreen(this.plugin, 'unit', this)) return;
      render(this);
    });
  }

    renderRail(
    layout: HTMLElement,
    unit: UnitRecordView,
    studyMap: StudyMapView,
    current: StageRecordView,
  ): void {
    renderRail(this, layout, unit, studyMap, current);
  }

    renderStage(
    layout: HTMLElement,
    unit: UnitRecordView,
    studyMap: StudyMapView,
    stage: StageRecordView,
  ): void {
    renderStage(this, layout, unit, studyMap, stage);
  }

  /**
   * One primary action and one menu. The primary is filled; nothing else on
   * this screen may be.
   */
    renderActionBar(
    root: HTMLElement,
    unit: UnitRecordView,
    stage: StageRecordView,
    expectedRevisions: Readonly<Record<string, number>>,
  ): void {
    renderActionBar(this, root, unit, stage, expectedRevisions);
  }

    renderStageContext(
    center: HTMLElement,
    unit: UnitRecordView,
    studyMap: StudyMapView,
    stage: StageRecordView,
  ): void {
    renderStageContext(this, center, unit, studyMap, stage);
  }

    renderArtifacts(
    root: HTMLElement,
    unit: UnitRecordView,
  ): void {
    renderArtifacts(this, root, unit);
  }

  /**
   * Every write goes through the plugin-wide queue, so two clicks in two views
   * can no longer race the same `--expected-snapshot`.
   */
  async mutate(
    action: () => Promise<unknown>,
    onConfirmed:
      (() => void) | null = null,
  ): Promise<void> {
    if (this.mutationPending) {
      new Notice(
        'A LearningOS write is already running.',
      );

      return;
    }

    if (this.plugin.gateway.isBusy) {
      new Notice(
        'Queued behind the running LearningOS write.',
      );
    }

    this.mutationPending = true;

    try {
      await this.plugin.mutate(
        action,
      );

      onConfirmed?.();
      this.render();
    } catch (error: unknown) {
      new Notice(
        errorMessage(error),
      );
    } finally {
      this.mutationPending = false;
    }
  }

  async selectStage(
    stageId: string,
  ): Promise<void> {
    const unitId =
      this.unitId;

    if (!unitId) {
      new Notice(
        'This unit is no longer available.',
      );

      return;
    }

    this.stageId = stageId;
    if (this.temporarySequence.active) { this.render(); return; }

    this.plugin.setSelectedStage(
      unitId,
      stageId,
    );

    await this.leaf.setViewState({
      type: VIEW_UNIT,
      active: true,
      state: {
        unitId,
        stageId,
      },
    });
  }
}
