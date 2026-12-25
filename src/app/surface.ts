/**
 * What the application exposes to views and feature modules.
 *
 * Every view and five feature packages used to reach this surface by importing
 * `LearningOSUI` from `../main` and narrowing it with `Pick<>`. The narrowing
 * was real and deliberate — a view that needs two methods asked for two — but
 * the *dependency* was not narrowed at all: the declared type of a feature
 * module's host was the plugin class, so the module could not be read, typed or
 * tested without the entire plugin, and nothing stopped the next edit from
 * widening the Pick.
 *
 * The members below are exactly the union of what those `Pick<>` lists already
 * asked for — 58 of them, derived from the source rather than chosen, by
 * `scripts/emit-app-surface.mjs`. Nothing was added for symmetry, and the
 * things only the composition root needs (`registerView`, `addCommand`,
 * `addRibbonIcon`, `addSettingTab`) are deliberately absent: `app/registration.ts`
 * still takes the concrete `LearningOSUI`, which is correct, because wiring the
 * Obsidian host together is the one job that legitimately knows the whole thing.
 *
 * `LearningOSUI implements AppSurface` in main.ts is what keeps the two in
 * step. Remove a method the class still needs and the class stops compiling;
 * add one here that the class does not have and the same. That check is the
 * point of the file — a port nothing verifies is just a second place to edit.
 *
 * Navigation returns are `unknown` on purpose: callers navigate for the effect,
 * and a view that cannot see the leaf it opened cannot start depending on it.
 */
import type { WorkspaceLeaf } from 'obsidian';
import type { UnitNoteModal } from './unit-note-modal';
import type { AppNavigator } from './navigator';
import type { ApplicationRouter } from './router';
import type { ComposerDraft, UnitNoteDraft } from '../application/draft-store';
import type { AbilityDraft } from '../application/ability-drafts';
import type { AbilityHorizon } from '../application/ability-horizon';
import type {
  ArchivedRecoveryEntryV1,
  GatewayRecoveryState,
  RecoveryWriteUncertainty,
  StartupIntegrityFault,
} from '../application/gateway-recovery';
import type { PracticeSessionStore } from '../application/practice-state';
import type { UnderstoodState } from '../application/understood-state';
import type { ProjectionRecord } from '../contracts/manifest';
import type { MaterialEntry } from '../infrastructure/material-tree';
import type { PageDestination } from '../infrastructure/resource-target';
import type { GatewayClient } from '../gateway-client';
import type { AIActionClient } from '../infrastructure/ai-action-client';
import type { PythonResolution } from '../infrastructure/los-runtime';
import type { BuildInfo } from '../infrastructure/build-info';
import type { VaultIdentity } from '../infrastructure/vault-identity';
import type { NoteView, ResourceOpener } from '../infrastructure/resource-opener';
import type { ManifestStore } from '../manifest-store';
import type { ShelvingChoiceStore } from '../features/shelving/selection';
import type { LearningOSSettings } from './settings-contract';

export type { LearningOSSettings } from './settings-contract';

export interface AppSurface {
  // ------------------------------------------------------------ collaborators
  readonly store: ManifestStore;
  readonly gateway: GatewayClient;
  readonly aiActions: AIActionClient;
  readonly resources: ResourceOpener;
  readonly router: ApplicationRouter;
  /**
   * Every destination the app can open. A module that navigates declares
   * `Pick<AppNavigator, …>` here rather than inheriting twenty-eight methods
   * it does not use — which is the whole point of item 11.
   */
  readonly nav: AppNavigator;
  readonly settings: LearningOSSettings;
  /**
   * Core's ability horizon for the projection on screen, shared by the Atlas,
   * Review and the navigator so they cannot disagree. Read-only.
   */
  readonly abilityHorizon: AbilityHorizon;
  /**
   * The learner's Shelving ticks, per unit, for this plugin load only. They
   * outlive a closed tab and a refused approval, and never reach `data.json`.
   */
  readonly shelvingChoices: ShelvingChoiceStore;
  /** Per-load Practice working store; cleared on plugin unload. */
  readonly practiceState: PracticeSessionStore;
  /** Per-load private "Understood" marks for the visible screen; never persisted. */
  readonly understood: UnderstoodState;
  /**
   * Obsidian's own plugin manifest — read for the version in Diagnostics.
   * Optional at both levels because that is how the host declares it
   * (`runtime.d.ts`: `readonly manifest?: PluginManifest`). Declaring it
   * required was the first thing the `implements` clause rejected, which is a
   * fair demonstration of why the clause is there: the previous `Pick<>` had
   * inherited the optionality silently and Diagnostics already handles absence.
   */
  readonly manifest?: { version?: string };

  // ------------------------------------------------------------- the write path
  readonly recoveryBlocked: boolean;
  mutate<T>(
    action: () => T | PromiseLike<T>,
    options?: { reload?: boolean; healStaleProjection?: boolean },
  ): Promise<T>;
  /**
   * The single writer for `data.json`. Nothing calls `saveData` directly any
   * more: two unordered saves of the same settings object is a lost update,
   * and the record that says a write may be in flight is the one value that
   * cannot survive losing one.
   */
  persistSettings(): Promise<void>;
  notify(message: string): void;
  gatewayRecoveryState(): GatewayRecoveryState;
  /** A settings publication this process could not verify, if it holds one. */
  recoveryWriteUncertainty(): RecoveryWriteUncertainty | null;
  /** A persisted file startup could not prove valid, if it found one. */
  recoveryStartupFault(): StartupIntegrityFault | null;
  archivedRecovery(): readonly ArchivedRecoveryEntryV1[];
  retryRecoveredWrite(): Promise<void>;
  recheckRestoredEvidence(): Promise<void>;
  archiveStaleRecovery(): Promise<void>;
  generate(): Promise<void>;
  reviewSessionEnd(): Promise<unknown>;
  askAiScoped(
    request: string,
    context?: Record<string, string | undefined>,
  ): Promise<string>;

  // -------------------------------------------------------------- diagnostics
  uiVersion(): string;
  /** Read installed `build-info.json` beside the bundle, with `'unavailable'` fallback. */
  readBuildInfo(): BuildInfo;
  /** Which vault this is (UI audit SET-01/SET-02). */
  vaultIdentity(): VaultIdentity;
  /** Re-apply the status-bar vault label after its setting changes. */
  refreshVaultBadge(): void;
  /** The fingerprint and contract version compiled into this running bundle. */
  runtimeBuildIdentity(): { fingerprint: string; contractVersion: number };
  resolvePython(): PythonResolution;

  // ------------------------------------------ opening things outside the app
  openResource(resource: ProjectionRecord): unknown;
  /*
   * A stage can name where in a document its work is. The destination has to
   * survive the whole call path or it is not carried at all: these two
   * delegates accepted and forwarded only `path`, so the page option and the
   * external-viewer instruction were dropped on the real plugin route while
   * ResourceOpener's own tests passed (review
   * workbench/audits/repair-review-2026-09-13, R2).
   */
  openVaultPath(path: string, destination?: PageDestination | null): unknown;
  openAuthoredPath(path: string): unknown;
  /** Open a vault note at a Core-reported line (reading view by default) and
   * return to the originating leaf + control when its tab closes. */
  openNoteAt(
    path: string,
    view: NoteView,
    origin?: HTMLElement | null,
    returnLabel?: string | null,
  ): Promise<unknown>;
  /** Reveal `originLeaf` and focus its matching `data-los-focus-id` control if present. */
  revealLeafFocus(originLeaf: WorkspaceLeaf, focusId?: string | null): boolean;
  /** True when `element` still belongs to a mounted workspace view. */
  isElementMounted(element: HTMLElement | null | undefined): boolean;
  openMaterialPath(path: string, destination?: PageDestination | null): unknown;
  openMaterialReferencePath(path: string, destination: PageDestination): unknown;
  copyText(value: string): void;

  /*
   * Browsing `materials/` — the three reads the Library's folder browser needs.
   *
   * A source record carries ONE material URI, so the projection cannot say that
   * `source-aml-ss26-lectures` holds `lecture-slides/` beside
   * `exercise-slides/`. That distinction exists only on disk, and it is exactly
   * the one a learner navigates by, so the folder browser descends past the
   * record. Containment is enforced host-side in `MaterialTree`; a path that
   * escapes `materials/` reads as empty rather than throwing.
   */
  isMaterialFolder(path: string): boolean;
  listMaterialFolder(path: string): MaterialEntry[];
  materialFolderCount(path: string): number;

  // ------------------------------------------------------------------- drafts
  scheduleDraftSave(): void;
  getSelectedStage(unitId: string): string | null;
  setSelectedStage(unitId: string, stageId: string | null): void;
  /**
   * `criteria` is what the ticks certify. Marks are stored against the text of
   * each criterion, so a revision that rewords one drops its mark instead of
   * carrying it over to a different requirement (2026-09-05 audit, F08).
   */
  getDoneWhen(unitId: string, stageId: string, criteria?: readonly string[]): boolean[];
  setDoneWhen(
    unitId: string,
    stageId: string,
    index: number,
    checked: boolean,
    criteria?: readonly string[],
  ): void;
  clearDoneWhen(unitId: string, stageId: string): void;
  getUnitNoteDraft(unitId: string, stages?: ProjectionRecord[]): UnitNoteDraft;
  setUnitNoteDraft(
    unitId: string,
    title: string,
    text: string,
    expectedRevisions?: Readonly<Record<string, number>>,
    recoveredStages?: Readonly<Record<string, string>>,
  ): void;
  /**
   * `match` is what makes clearing safe after an awaited write: the draft goes
   * only if it is still the text that was sent, so a learner who kept typing
   * while the note saved does not lose the newer version to the success path.
   */
  clearUnitNoteDraft(
    unitId: string,
    recoveredStages?: Readonly<Record<string, string>>,
    match?: { title: string; text: string } | null,
  ): void;
  openUnitNote(
    unit: ProjectionRecord,
    studyMap: ProjectionRecord | null,
  ): UnitNoteModal;
  getInboxDraft(): ComposerDraft;
  setInboxDraft(title: string, text: string): void;
  clearInboxDraft(match?: ComposerDraft | null): void;
  getGardenDraft(): ComposerDraft;
  setGardenDraft(title: string, text: string): void;
  clearGardenDraft(match?: ComposerDraft | null): void;
  /*
   * Ability claims and possible connections drafted but not yet confirmed.
   * UI-owned: a draft is never a learner attempt, and only Review's
   * "Confirm & record" turns one into a Core record.
   */
  listAbilityDrafts(): AbilityDraft[];
  saveAbilityDraft(draft: AbilityDraft): void;
  saveAbilityDraftEdit(draft: AbilityDraft): AbilityDraft;
  discardAbilityDraft(id: string, updatedAt?: string | null): void;
  isAbilityDraftConfirming(id: string): boolean;
  confirmAbilityDraft(id: string, action: () => Promise<unknown>): Promise<boolean>;
}
