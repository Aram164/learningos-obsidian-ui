import {
  Plugin,
  Notice,
  type WorkspaceLeaf,
} from 'obsidian';
import * as fs from 'node:fs';
import { open } from 'node:fs/promises';
import * as nodePath from 'node:path';

import { APPLICATION_VIEW_TYPES, detachApplication, registerApplication } from './app/registration';
import { BASE_VIEWS_DESIGN_ID, normalizeInterfaceDesign } from './app/interface-design';
import { moduleOfRoute } from './app/active-place';
import { AppNavigator } from './app/navigator';
import { ApplicationRouter } from './app/router';
import { UnitNoteModal } from './app/unit-note-modal';
import type { UnitView } from './views/unit-view';
import { VIEW_UNIT } from './constants';
import { runtimeContractVersion, runtimeSourceFingerprint } from './build-identity';
import {
  DraftStore,
  normalizeUiDrafts,
  type ComposerDraft,
  type UnitNoteDraft,
} from './application/draft-store';
import type { AbilityDraft } from './application/ability-drafts';
import { projectPluginStateForRestore, RESTORE_STAGING_DIR, verifiedPluginState } from './application/plugin-state-restore';
import { AbilityHorizon } from './application/ability-horizon';
import { PracticeSessionStore } from './application/practice-state';
import { UnderstoodState } from './application/understood-state';
import { ShelvingChoiceStore } from './features/shelving/selection';
import {
  createExclusiveFile,
  ensureExistingRegularFileDurable,
  ensureSafeVaultPath,
  replaceFileAtomically,
  resolveExistingSafeVaultPath,
} from './infrastructure/exclusive-file';
import { strictParseJson } from './projection/strict-json';
import {
  canArchiveStaleRecovery,
  evidenceSha256,
  isPublishedUncertainty,
  parseRestoreBlockedRecord,
  RecoveryPersistenceUncertainError,
  RecoveryWriteAuthorityError,
  SettingsGatewayRecoveryStore,
  StartupIntegrityError,
  projectionSettlement,
  validatePersistedGatewayRecoveryArchive,
  validateRawGatewayRecoveryArchive,
  type ArchivedRecoveryEntryV1,
  type GatewayRecoveryState,
  type RecoveryPersistenceVerifier,
  type RecoverySemanticFailureOutcome,
  type RecoveryWriteUncertainty,
  type RecoveryWriteUncertaintyKind,
  type SettingsSaveMode,
  type StartupIntegrityFault,
  type StartupIntegrityKind,
} from './application/gateway-recovery';
import type { AppSurface, LearningOSSettings } from './app/surface';
import type { ApplicationRouteV1 } from './contracts/route-v1';
import {
  GatewayError,
  asSessionReview,
  isProjectionConflict,
} from './contracts/gateway-v1';
import type { GatewaySuccessV2 } from './contracts/gateway-v2';
import {
  DEFAULT_SETTINGS, VIEW_ABILITIES, VIEW_NAV, VIEW_REVIEW,
} from './constants';
import {
  GATEWAY_RECOVERY_BLOCKED,
  GATEWAY_RECOVERY_NOTICE,
  GatewayClient,
  explicitAiContext,
  newGatewayIdentity,
} from './gateway-client';
import { AIActionClient } from './infrastructure/ai-action-client';
import { readBuildInfo, type BuildInfo } from './infrastructure/build-info';
import { vaultIdentity, type VaultIdentity } from './infrastructure/vault-identity';
import {
  storeEnvelope,
  type DiagnosticEvent,
} from './infrastructure/trace-context';
import {
  LosRuntime,
  type LosCallback,
  type PythonResolution,
} from './infrastructure/los-runtime';
import { ResourceOpener, type NoteView } from './infrastructure/resource-opener';
import { MaterialTree } from './infrastructure/material-tree';
import type { PageDestination } from './infrastructure/resource-target';
import { ManifestStore } from './manifest-store';
import { SessionEndModal } from './settings';
import type { ProjectionRecord } from './contracts/manifest';
import { asString } from './projection/readers';

/** One notice that names the fact without quoting any payload bytes. */
function startupIntegrityNotice(fault: StartupIntegrityFault): string {
  switch (fault.kind) {
    case 'malformed-settings':
      return 'LearningOS refused to load its settings because data.json is not strict JSON. Canonical writes and settings saves are blocked; the file is preserved exactly as found. Open Diagnostics → Gateway recovery, repair or restore the file, then restart Obsidian.';
    case 'archive-corrupt':
      return 'LearningOS found archived Gateway evidence that fails integrity verification. Canonical writes and settings saves are blocked and the file is preserved exactly as found. Open Diagnostics → Gateway recovery for the failing row.';
    case 'durability-unconfirmed':
      return 'LearningOS could not confirm that its settings file is durably stored. Canonical writes and settings saves are blocked; restart Obsidian after checking the disk.';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type SettingsSaveOutcome =
  | 'persisted'
  | 'skipped-inactive'
  | 'refused-uncertain'
  | 'refused-integrity';

interface VerifiedRecoverySnapshot {
  version: number;
  gatewayRecovery: unknown;
  gatewayRecoveryArchive: unknown;
}

interface SettingsSaveCoordinator {
  generation: number;
  tail: Promise<void>;
  recoveryVersion: number;
  verifiedRecovery: VerifiedRecoverySnapshot | null;
  /**
   * Set once a required-recovery save published bytes whose authority could not
   * be confirmed.  It is deliberately process-wide and sticky: a replacement
   * plugin instance inherits it, and only a fresh process (a real app restart)
   * clears it by reading the file from disk again.
   */
  uncertainty: RecoveryWriteUncertainty | null;
  /**
   * Set once startup could not prove the persisted file is valid (G01a).
   * Sticky like `uncertainty`: a replacement instance inherits it, and only a
   * fresh process that finds strictly valid bytes may clear it.
   */
  startupFault: StartupIntegrityFault | null;
}

interface LearningOSProcessState {
  __learningosUiSettingsCoordinators?: Map<string, SettingsSaveCoordinator>;
}

/*
 * Plugin instances overlap during disable/re-enable: an old child callback can
 * arrive after a new instance has loaded.  Keep one process-wide save queue
 * and lease per vault so the old instance cannot write stale `data.json` over
 * the new one.  `globalThis` deliberately survives a bundle reload in the same
 * Obsidian process; a module-local map would not.
 */
const processState = globalThis as typeof globalThis & LearningOSProcessState;
const settingsCoordinators = processState.__learningosUiSettingsCoordinators
  ?? new Map<string, SettingsSaveCoordinator>();
processState.__learningosUiSettingsCoordinators = settingsCoordinators;

function settingsCoordinator(vaultRoot: string): SettingsSaveCoordinator {
  const existing = settingsCoordinators.get(vaultRoot);
  if (existing) {
    existing.recoveryVersion ??= 0;
    if (!('verifiedRecovery' in existing)) {
      (existing as { verifiedRecovery: VerifiedRecoverySnapshot | null }).verifiedRecovery = null;
    }
    if (!('uncertainty' in existing)) {
      (existing as { uncertainty: RecoveryWriteUncertainty | null }).uncertainty = null;
    }
    if (!('startupFault' in existing)) {
      (existing as { startupFault: StartupIntegrityFault | null }).startupFault = null;
    }
    return existing;
  }
  const created: SettingsSaveCoordinator = {
    generation: 0,
    tail: Promise.resolve(),
    recoveryVersion: 0,
    verifiedRecovery: null,
    uncertainty: null,
    startupFault: null,
  };
  settingsCoordinators.set(vaultRoot, created);
  return created;
}

function cloneJsonValue<T>(value: T): T {
  return value === undefined ? (undefined as T) : (JSON.parse(JSON.stringify(value)) as T);
}

function cloneSettings(settings: LearningOSSettings): LearningOSSettings {
  return cloneJsonValue(settings);
}

/**
 * Key-order independent rendering used to compare a persisted document with the
 * one this instance published.  Object key order is not meaning; a settings
 * writer that reformats JSON has not changed what it stored.
 */
function canonicalJsonValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJsonValue).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(record[key])}`)
    .join(',')}}`;
}

/**
 * `implements AppSurface` is load-bearing, not decoration. Views and feature
 * modules now depend on that interface instead of on this class, so it is the
 * declared contract between them; this clause is what fails the build if the
 * two drift apart in either direction.
 */
function restoreBlockedNotice(classification: string): string {
  switch (classification) {
    case 'stale':
      return 'LearningOS restored an unresolved write whose Core guards are stale and will not replay it. Open Diagnostics → Gateway recovery.';
    case 'inconsistent-confirmation':
      return 'LearningOS found a persisted confirmation that has no matching Core receipt; execution is refused. Open Diagnostics → Gateway recovery.';
    case 'conflict':
      return 'Core reported a receipt or identity conflict for an unresolved write; execution is refused. Open Diagnostics → Gateway recovery.';
    case 'unavailable':
      return 'Core history was unavailable while checking an unresolved write. Open Diagnostics → Gateway recovery to re-check Core evidence.';
    default:
      return 'LearningOS found an unreadable record of an unfinished write and will not send anything until it is reviewed. Open Diagnostics → Gateway recovery.';
  }
}

export class LearningOSUI extends Plugin implements AppSurface {
  declare store: ManifestStore;
  declare nav: AppNavigator;
  declare router: ApplicationRouter;
  declare gateway: GatewayClient;
  declare aiActions: AIActionClient;
  declare drafts: DraftStore;
  declare runtime: LosRuntime;
  declare resources: ResourceOpener;
  declare materials: MaterialTree;
  declare settings: LearningOSSettings;
  declare activeNav: string;
  /** The route behind `activeNav`, so the sidebar can mark the module it is in. */
  private activeRoute: ApplicationRouteV1 | null = null;
  declare recovery: SettingsGatewayRecoveryStore;
  declare abilityHorizon: AbilityHorizon;
  /** Shelving ticks for this load only: a restart is the honest boundary. */
  declare shelvingChoices: ShelvingChoiceStore;
  /** Per-load Practice working store: outlives redraws, never persisted. */
  declare practiceState: PracticeSessionStore;
  /** Per-load private "Understood" marks for the visible screen; never persisted. */
  declare understood: UnderstoodState;

  lastAiPrompt = '';
  /** Set when startup found an unusable record; the app registers read-only. */
  recoveryBlocked = false;

  /**
   * One writer for `data.json`, in arrival order and across plugin instances.
   *
   * Drafts, navigation, settings toggles and now the recovery record all live
   * in the same file, and each used to call `saveData(this.settings)` on its
   * own. Two of those in flight together is a lost update: whichever `await`
   * resolved last wrote the object it had captured. For a debounced draft save
   * that is a mild annoyance; for the record that says a write may be in
   * flight, it is the difference between recovering and duplicating.
   *
   * Each queued task serializes settings only when its turn begins, then
   * awaits the rejecting adapter write. The queue orders saves without
   * capturing an obsolete settings object before their turn begins.
   */
  private settingsCoordinator: SettingsSaveCoordinator | null = null;
  private lifecycleGeneration = 0;
  private lifecycleLive = false;
  private refreshRequested = false;
  /** A queued refresh some caller needs even if the file looks unchanged. */
  private refreshForced = false;
  private refreshTask: Promise<void> | null = null;
  private readonly confirmingAbilityDrafts = new Set<string>();

  isLifecycleActive(): boolean {
    return this.lifecycleLive
      && this.settingsCoordinator?.generation === this.lifecycleGeneration;
  }

  private desktopVaultBasePath(): string {
    try {
      const base = (this.app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
      return typeof base === 'string' && base.trim().length > 0 ? base : '';
    } catch {
      return '';
    }
  }

  private syncVerifiedRecoveryFromDiskSnapshot(coordinator: SettingsSaveCoordinator): void {
    // While a publication is unverified, the file is not authority: adopting it
    // would let the replacement instance 'clear' uncertainty by starting.
    if (coordinator.uncertainty) return;
    coordinator.recoveryVersion += 1;
    coordinator.verifiedRecovery = {
      version: coordinator.recoveryVersion,
      gatewayRecovery: cloneJsonValue(this.settings.gatewayRecovery ?? null),
      gatewayRecoveryArchive: cloneJsonValue(this.settings.gatewayRecoveryArchive ?? []),
    };
  }

  private async writePluginSettingsBytes(
    relative: string,
    text: string,
    mode: SettingsSaveMode,
    payload: LearningOSSettings,
  ): Promise<void> {
    if (this.writeSettingsAtomically) {
      await this.writeSettingsAtomically(relative, text);
      return;
    }
    const base = this.desktopVaultBasePath();
    if (base) {
      const target = await ensureSafeVaultPath(base, relative);
      await replaceFileAtomically(target, text);
      return;
    }
    const hasRecoveryState = (payload.gatewayRecovery !== null && payload.gatewayRecovery !== undefined)
      || (Array.isArray(payload.gatewayRecoveryArchive) && payload.gatewayRecoveryArchive.length > 0)
      || this.settingsCoordinator?.verifiedRecovery?.gatewayRecovery != null
      || (this.settingsCoordinator?.verifiedRecovery?.gatewayRecoveryArchive as unknown[] | undefined)?.length;
    if (mode === 'required-recovery' || hasRecoveryState) {
      throw new Error(
        'Atomic plugin settings persistence requires a desktop vault filesystem path; canonical recovery state was not written non-atomically.',
      );
    }
    await this.app.vault.adapter.write(relative, text);
  }

  /**
   * One settings save, serialized on the process-wide queue.
   *
   * A required-recovery save is not finished when the write returns.  The
   * published bytes must still prove that they carry the recovery authority the
   * transition claimed — the archive row with its evidence digest, or the
   * cleared slot with its archive intact.  That proof runs *inside* this queue
   * turn, before `verifiedRecovery` advances and before the recovery store may
   * authorize the transition.  Otherwise a later autosave would write a
   * clearance (or an archive row) that was never verified on disk.
   *
   * Publication failures are split in two: a failure before `rename(2)` leaves
   * the previous file untouched and may be rolled back; a failure after it —
   * including an unverifiable publication — latches process-wide uncertainty,
   * after which no writer touches `data.json` until an app restart re-reads it.
   */
  private enqueueSettingsSaveWithOutcome(
    value: LearningOSSettings,
    { mode = 'best-effort', requireOwner = true, verify = null }: {
      mode?: SettingsSaveMode;
      requireOwner?: boolean;
      verify?: RecoveryPersistenceVerifier | null;
    } = {},
  ): Promise<SettingsSaveOutcome> {
    const coordinator = this.settingsCoordinator;
    if (!coordinator) {
      if (mode === 'required-recovery') {
        return Promise.reject(new Error('Settings save coordinator is unavailable; required recovery save refused.'));
      }
      return Promise.resolve('skipped-inactive');
    }
    if (coordinator.startupFault) {
      return this.refuseStartupIntegritySave(coordinator.startupFault, mode);
    }
    if (mode === 'required-recovery' && !this.isLifecycleActive()) {
      return Promise.reject(new Error('Plugin lifecycle is inactive; required recovery settings save refused.'));
    }
    if (coordinator.uncertainty) return this.refuseUncertainSave(coordinator, mode);
    const generation = this.lifecycleGeneration;
    const save = async (): Promise<SettingsSaveOutcome> => {
      // A queued save can be overtaken by a publication that failed while it
      // waited; it must not write over the bytes nobody could verify.
      if (coordinator.uncertainty) return this.refuseUncertainSave(coordinator, mode);
      // A startup fault discovered while this save waited refuses it too: the
      // file on disk is the only evidence, and a write would replace it.
      if (coordinator.startupFault) {
        return this.refuseStartupIntegritySave(coordinator.startupFault, mode);
      }
      if (mode === 'required-recovery') {
        if (!this.isLifecycleActive() || coordinator.generation !== generation) {
          throw new Error('Plugin lifecycle became inactive before required recovery settings save could execute.');
        }
      } else if (requireOwner && (!this.lifecycleLive || coordinator.generation !== generation)) {
        return 'skipped-inactive';
      }
      const { dir: directory } = this.manifest ?? {};
      if (!directory) {
        throw new Error('Obsidian did not provide the plugin settings directory.');
      }
      const verified = coordinator.verifiedRecovery;
      const toSerialize: LearningOSSettings = mode === 'required-recovery' || !verified
        ? cloneSettings(value)
        : {
            ...cloneSettings(value),
            gatewayRecovery: cloneJsonValue(verified.gatewayRecovery),
            gatewayRecoveryArchive: cloneJsonValue(verified.gatewayRecoveryArchive) as unknown[],
          };
      const text = JSON.stringify(toSerialize, null, 2);
      const relative = `${directory}/data.json`;
      try {
        await this.writePluginSettingsBytes(relative, text, mode, toSerialize);
      } catch (error: unknown) {
        if (mode === 'required-recovery' && isPublishedUncertainty(error)) {
          this.latchRecoveryWriteUncertainty(coordinator, 'durability-unconfirmed', mode, error);
        }
        throw error;
      }
      if (mode === 'required-recovery') {
        const mismatch = await this.verifyPublishedRecoveryAuthority(relative, text, verify);
        if (mismatch !== null) {
          const error = new RecoveryPersistenceUncertainError(mismatch.message, mismatch.outcome);
          this.latchRecoveryWriteUncertainty(coordinator, 'semantic-verification-failed', mode, error);
          throw error;
        }
        coordinator.recoveryVersion += 1;
        coordinator.verifiedRecovery = {
          version: coordinator.recoveryVersion,
          gatewayRecovery: cloneJsonValue(toSerialize.gatewayRecovery ?? null),
          gatewayRecoveryArchive: cloneJsonValue(toSerialize.gatewayRecoveryArchive ?? []),
        };
      }
      return 'persisted';
    };
    const run = coordinator.tail.then(save, save);
    coordinator.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Best-effort saves may be declined while uncertain; required ones must fail loudly. */
  private refuseUncertainSave(
    coordinator: SettingsSaveCoordinator,
    mode: SettingsSaveMode,
  ): Promise<SettingsSaveOutcome> {
    const uncertainty = coordinator.uncertainty!;
    if (mode === 'required-recovery') {
      return Promise.reject(new RecoveryWriteAuthorityError(uncertainty));
    }
    return Promise.resolve('refused-uncertain');
  }

  /** Startup corruption refuses every writer; required ones must fail loudly. */
  private refuseStartupIntegritySave(
    fault: StartupIntegrityFault,
    mode: SettingsSaveMode,
  ): Promise<SettingsSaveOutcome> {
    if (mode === 'required-recovery') {
      return Promise.reject(new StartupIntegrityError(fault));
    }
    return Promise.resolve('refused-integrity');
  }

  /**
   * Prove the published file carries both the intended document and the
   * transition's recovery authority.  Returns the failure text, or `null` when
   * the publication is verified.  Never enqueues: it is called inside a turn.
   */
  private async verifyPublishedRecoveryAuthority(
    relative: string,
    intendedText: string,
    verify: RecoveryPersistenceVerifier | null,
  ): Promise<{ readonly message: string; readonly outcome: RecoverySemanticFailureOutcome } | null> {
    let persisted: string | null;
    try {
      persisted = await this.readPersistedSettingsText(relative);
    } catch (error: unknown) {
      return {
        message: `the published settings file could not be read back: ${errorMessage(error)}`,
        outcome: 'unreadable-or-unverified',
      };
    }
    if (persisted === null) {
      return {
        message: 'the published settings file is absent after publication',
        outcome: 'unreadable-or-unverified',
      };
    }
    let parsed: unknown;
    try {
      parsed = strictParseJson(persisted);
    } catch (error: unknown) {
      return {
        message: `the persisted settings file is not strict JSON: ${errorMessage(error)}`,
        outcome: 'unreadable-or-unverified',
      };
    }
    if (verify) {
      let verified = false;
      try {
        verified = await verify();
      } catch (error: unknown) {
        return {
          message: `the persisted recovery authority check failed: ${errorMessage(error)}`,
          outcome: 'unreadable-or-unverified',
        };
      }
      if (!verified) {
        return {
          message: 'the persisted bytes do not authorize this recovery transition',
          outcome: 'different-persisted-document',
        };
      }
    }
    try {
      const intended = JSON.parse(intendedText) as unknown;
      if (canonicalJsonValue(parsed) !== canonicalJsonValue(intended)) {
        return {
          message: 'the persisted settings bytes do not match the intended settings document',
          outcome: 'different-persisted-document',
        };
      }
    } catch (error: unknown) {
      return {
        message: `the persisted settings document could not be compared: ${errorMessage(error)}`,
        outcome: 'unreadable-or-unverified',
      };
    }
    return null;
  }

  /** First cause wins: the latched diagnosis is the one Diagnostics must show. */
  private latchRecoveryWriteUncertainty(
    coordinator: SettingsSaveCoordinator,
    kind: RecoveryWriteUncertaintyKind,
    mode: SettingsSaveMode,
    error: unknown,
  ): void {
    if (coordinator.uncertainty) return;
    coordinator.uncertainty = {
      kind,
      message: errorMessage(error),
      at: new Date().toISOString(),
      mode,
    };
    if (this.settingsCoordinator !== coordinator) return;
    this.recoveryBlocked = true;
    this.notify('LearningOS published plugin settings but could not verify the recovery authority it wrote. Canonical writes and settings saves are blocked, and the file is preserved as-is; restart Obsidian to re-verify it from disk.');
    this.redrawApplicationViews();
  }

  /** Test/port hook for exclusive plugin-state creation; production uses desktop fs O_EXCL. */
  createExclusivePluginState: ((vaultRelativePath: string, text: string) => Promise<void>) | null = null;
  /** Test/port hook for atomic `data.json` replacement; production uses desktop fs `replaceFileAtomically`. */
  declare writeSettingsAtomically?: ((vaultRelativePath: string, text: string) => Promise<void>) | null;

  /**
   * Atomic create-if-absent publication for restored plugin state (R04 / F7.5).
   *
   * Serializes onto the existing `coordinator.tail` queue without replacing
   * exclusive `O_CREAT|O_EXCL` + `link(2)` creation with an overwrite. If
   * physical publication succeeds (`published === true`) and directory sync or
   * post-publication verification fails, latches process-wide uncertainty and
   * adopts the restored recovery state in memory without advancing
   * `verifiedRecovery` so unload/autosave/replacement instances can never
   * overwrite the restored bytes with `DEFAULT_SETTINGS`.
   */
  async publishRestoredPluginState(settings: LearningOSSettings): Promise<void> {
    const coordinator = this.settingsCoordinator;
    if (coordinator?.startupFault) {
      throw new StartupIntegrityError(coordinator.startupFault);
    }
    if (coordinator?.uncertainty) {
      throw new RecoveryWriteAuthorityError(coordinator.uncertainty);
    }
    if (coordinator && !this.isLifecycleActive()) {
      throw new Error('Plugin lifecycle is inactive; plugin-state restore publication refused.');
    }
    const { dir } = this.manifest ?? {};
    if (!dir) throw new Error('Obsidian did not provide the plugin settings directory.');
    const relative = `${dir}/data.json`;
    const toPublish = cloneSettings(settings);
    const text = JSON.stringify(toPublish, null, 2);
    const generation = this.lifecycleGeneration;

    const publishTurn = async (): Promise<void> => {
      if (coordinator?.startupFault) {
        throw new StartupIntegrityError(coordinator.startupFault);
      }
      if (coordinator?.uncertainty) {
        throw new RecoveryWriteAuthorityError(coordinator.uncertainty);
      }
      if (coordinator && (!this.isLifecycleActive() || coordinator.generation !== generation)) {
        throw new Error('Plugin lifecycle became inactive before plugin-state restore could publish.');
      }
      try {
        if (this.createExclusivePluginState) {
          await this.createExclusivePluginState(relative, text);
        } else {
          const base = this.desktopVaultBasePath();
          if (!base) {
            throw new Error('Plugin-state restore requires a local filesystem for atomic creation; refusing non-atomic publication.');
          }
          const target = await ensureSafeVaultPath(base, relative);
          await createExclusiveFile(target, text);
        }
      } catch (error: unknown) {
        if (coordinator && isPublishedUncertainty(error)) {
          if (this.settings) Object.assign(this.settings, cloneSettings(toPublish));
          this.latchRecoveryWriteUncertainty(coordinator, 'durability-unconfirmed', 'required-recovery', error);
        }
        throw error;
      }
      if (coordinator) {
        const mismatch = await this.verifyPublishedRecoveryAuthority(
          relative,
          text,
          async () => (await validatePersistedGatewayRecoveryArchive(toPublish.gatewayRecoveryArchive)).ok,
        );
        if (mismatch !== null) {
          if (this.settings && mismatch.outcome !== 'different-persisted-document') {
            Object.assign(this.settings, cloneSettings(toPublish));
          }
          const error = new RecoveryPersistenceUncertainError(mismatch.message, mismatch.outcome);
          this.latchRecoveryWriteUncertainty(coordinator, 'semantic-verification-failed', 'required-recovery', error);
          throw error;
        }
      }
      if (this.settings) {
        Object.assign(this.settings, cloneSettings(toPublish));
      }
      if (coordinator) {
        this.syncVerifiedRecoveryFromDiskSnapshot(coordinator);
      }
    };

    if (!coordinator) {
      await publishTurn();
      return;
    }
    const run = coordinator.tail.then(publishTurn, publishTurn);
    coordinator.tail = run.then(() => undefined, () => undefined);
    await run;
  }

  persistSettingsWithOutcome(
    mode: SettingsSaveMode = 'best-effort',
    verify: RecoveryPersistenceVerifier | null = null,
  ): Promise<SettingsSaveOutcome> {
    if (!this.isLifecycleActive()) {
      if (mode === 'required-recovery') {
        return Promise.reject(new Error('Plugin lifecycle is inactive; required recovery settings save refused.'));
      }
      return Promise.resolve('skipped-inactive');
    }
    // The settings object is deliberately read when this queued task starts,
    // so two rapid saves serialize the newest state instead of old snapshots.
    return this.enqueueSettingsSaveWithOutcome(this.settings, { mode, verify });
  }

  async persistSettings(
    mode: SettingsSaveMode = 'best-effort',
    verify: RecoveryPersistenceVerifier | null = null,
  ): Promise<void> {
    await this.persistSettingsWithOutcome(mode, verify);
  }

  /**
   * Read the persisted settings document strictly, before any normalization.
   *
   * `loadData()` runs a lenient `JSON.parse`: duplicate keys silently keep the
   * last value, and a file it cannot parse becomes `null` — indistinguishable
   * from a fresh install.  Recovery integrity starts from the bytes, so this
   * reads them through the same O_NOFOLLOW boundary the write uses and refuses
   * anything that is not strict JSON.
   */
  private async readStartupSettings(): Promise<
    | { readonly kind: 'absent' }
    | { readonly kind: 'invalid'; readonly message: string }
    | { readonly kind: 'valid'; readonly text: string; readonly value: Record<string, unknown> }
  > {
    const { dir } = this.manifest ?? {};
    if (!dir) return { kind: 'invalid', message: 'Obsidian did not provide the plugin settings directory.' };
    let text: string | null;
    try {
      text = await this.readPersistedSettingsText(`${dir}/data.json`);
    } catch (error: unknown) {
      return { kind: 'invalid', message: `the settings file could not be read: ${errorMessage(error)}` };
    }
    if (text === null) return { kind: 'absent' };
    let parsed: unknown;
    try {
      parsed = strictParseJson(text);
    } catch (error: unknown) {
      return { kind: 'invalid', message: `the settings file is not strict JSON (${errorMessage(error)})` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { kind: 'invalid', message: 'the settings file is not a JSON object.' };
    }
    return { kind: 'valid', text, value: parsed as Record<string, unknown> };
  }

  /**
   * Re-establish that the bytes startup just accepted are durable.
   *
   * A restart is the documented way out of an unverified publication, so it
   * has to prove the same facts the publication would have: the file still
   * holds these bytes, its data and directory entries are synced, and a
   * re-read agrees.  A non-desktop port has no durability boundary to offer;
   * it is not asked to pretend it has one.
   */
  private async verifyStartupSettingsDurability(text: string): Promise<void> {
    if (this.writeSettingsAtomically || this.createExclusivePluginState) return;
    const base = this.desktopVaultBasePath();
    const { dir } = this.manifest ?? {};
    if (!base || !dir) return;
    const relative = `${dir}/data.json`;
    try {
      const target = resolveExistingSafeVaultPath(base, relative);
      if (target === null) {
        this.flagStartupIntegrityFault(
          'malformed-settings',
          'the settings file disappeared during startup verification.',
        );
        return;
      }
      // `resolveExistingSafeVaultPath` already proved every segment exists and
      // is non-symlink; `ensureSafeVaultPath` therefore creates nothing and
      // synchronizes the top-down ancestor directory chain (F01a) before
      // `ensureExistingRegularFileDurable` syncs the file and immediate parent.
      await ensureSafeVaultPath(base, relative);
      if (!await ensureExistingRegularFileDurable(target, text)) {
        this.flagStartupIntegrityFault(
          'malformed-settings',
          'the settings file changed during startup verification.',
        );
      }
    } catch (error: unknown) {
      this.flagStartupIntegrityFault('durability-unconfirmed', errorMessage(error));
    }
  }

  /** First cause wins; the fault is process-wide so a replacement inherits it. */
  private flagStartupIntegrityFault(kind: StartupIntegrityKind, message: string): void {
    const coordinator = this.settingsCoordinator;
    if (!coordinator) return;
    if (!coordinator.startupFault) {
      coordinator.startupFault = { kind, message, at: new Date().toISOString() };
    }
    this.recoveryBlocked = true;
  }

  /**
   * Read the settings file back through the same boundary the write used.
   *
   * A host-supplied atomic writer (`writeSettingsAtomically`) is tested through
   * the adapter; the desktop path reads the real file with `O_NOFOLLOW` and
   * refuses symlinked or non-regular targets, exactly like the archive check.
   */
  private async readPersistedSettingsText(relative: string): Promise<string | null> {
    if (!this.writeSettingsAtomically && !this.createExclusivePluginState) {
      const base = this.desktopVaultBasePath();
      if (base) {
        // Read-only containment: verification must not create directories or
        // fsync parents.  A read that mutates the filesystem turns a transient
        // EIO into a false 'authority missing' verdict.
        const target = resolveExistingSafeVaultPath(base, relative);
        if (target === null) return null;
        const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
        const handle = await open(target, flags);
        try {
          const openedStat = await handle.stat();
          if (!openedStat.isFile()) throw new Error('Settings target is not a regular file.');
          return await handle.readFile('utf8');
        } finally {
          await handle.close();
        }
      }
    }
    const adapter = this.app.vault.adapter;
    try {
      // Read directly rather than testing `exists` first: `exists` is an
      // app-facing seam that degrades surfaces may stub out, while the bytes
      // that matter are whatever `read` returns right now.
      return await adapter.read(relative);
    } catch (error: unknown) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw error;
    }
  }

  private async restoreStagedPluginState(): Promise<void> {
    const { dir } = this.manifest ?? {};
    if (!dir) return;
    const adapter = this.app.vault.adapter;
    const staging = RESTORE_STAGING_DIR;
    if (await adapter.exists(`${dir}/restore-plugin-state`)) {
      throw new Error('Legacy restore staging inside the plugin directory must be moved to .obsidian/learningos-ui-restore/ before restore.');
    }
    // The operator stages a verified backup separately from the active file.
    // An active file always wins, including after a successful first load.
    if (!await adapter.exists(staging) || await adapter.exists(`${dir}/data.json`)) return;
    // Provenance binding: the restored Core's declared data contract must
    // match the staged backup's provenance, and staged files must not be
    // symlinks (local-filesystem trust boundary, checked with lstat).
    let expectedContractVersion: number | null = null;
    try {
      const contractText = await adapter.read('system/contracts/data-contract.yaml');
      const match = /^contract_version:\s*(\d+)\s*$/m.exec(contractText);
      expectedContractVersion = match ? Number(match[1]) : null;
    } catch { expectedContractVersion = null; }
    if (expectedContractVersion === null) {
      throw new Error('Restore requires the restored Core data contract (system/contracts/data-contract.yaml) to verify the staged backup against.');
    }
    const basePath = adapter.getBasePath();
    if (basePath) {
      for (const staged of [staging, `${staging}/manifest.json`, `${staging}/data.json`]) {
        const stat = fs.lstatSync(nodePath.join(basePath, staged), { throwIfNoEntry: false });
        if (stat?.isSymbolicLink()) {
          throw new Error('Staged restore files must not be symlinks.');
        }
      }
    }
    const source = verifiedPluginState(
      await adapter.read(`${staging}/manifest.json`),
      await adapter.read(`${staging}/data.json`),
      { expectedContractVersion },
    );
    if (!await this.store.load() || this.store.stale || !this.store.snapshotId) {
      throw new Error('Restore requires a validated Core projection in the restored vault.');
    }
    const current = await this.gateway.call(['bootstrap', '--brief', '--json']);
    if (current.snapshot_id !== this.store.snapshotId) {
      throw new Error('The restored vault projection needs to be regenerated before plugin-state restore.');
    }
    const result = await projectPluginStateForRestore(source, {
      executableExists: (path) => {
        try {
          if (!nodePath.isAbsolute(path) || !fs.statSync(path).isFile()) return false;
          fs.accessSync(path, fs.constants.X_OK);
          return true;
        } catch (_) { return false; }
      },
      providerIds: new Set(this.aiActions.providers().filter((row) => row.available === true)
        .flatMap((row) => typeof row.id === 'string' ? [row.id] : [])),
      stageCriteria: (unitId, stageId) => {
        const stage = this.store.stage(stageId);
        if (!stage || stage.unit_id !== unitId) return null;
        return Array.isArray(stage.done_when) ? stage.done_when.filter((item): item is string => typeof item === 'string') : [];
      },
      verifyGateway: (entry) => this.gateway.verifyRestoredEnvelope(entry),
      verifyAiPrepare: (record) => this.aiActions.verifyRestoredPrepare(record),
    });
    if (!this.isLifecycleActive()) return;
    if (await adapter.exists(`${dir}/data.json`)) throw new Error('Plugin state appeared during restore.');
    await this.publishRestoredPluginState(result.settings);
    if (!this.isLifecycleActive()) return;
    const { gatewayAction, restored, normalized, reset, dropped, blocked } = result.report;
    this.notify(`LearningOS restored plugin state. Gateway recovery: ${gatewayAction}. `
      + [restored, normalized, reset, dropped, blocked].map((rows, index) =>
        rows.length ? `${['Restored', 'Normalized', 'Reset', 'Dropped', 'Blocked'][index]}: ${rows.join(', ')}.` : '').filter(Boolean).join(' '));
  }

  async onload(): Promise<void> {
    const coordinator = settingsCoordinator(
      this.app.vault.adapter.getBasePath(),
    );
    this.settingsCoordinator = coordinator;
    this.lifecycleGeneration = coordinator.generation + 1;
    coordinator.generation = this.lifecycleGeneration;
    this.lifecycleLive = true;
    // A prior instance may still have one physical save in progress.  It owns
    // the queue position before this load, so wait for it rather than reading
    // and later overwriting a half-settled settings file.
    await coordinator.tail;
    if (!this.isLifecycleActive()) return;
    const startupRead = await this.readStartupSettings();
    if (!this.isLifecycleActive()) return;
    let loadedSettings: Partial<LearningOSSettings> | null = null;
    if (startupRead.kind === 'valid') {
      loadedSettings = startupRead.value as Partial<LearningOSSettings>;
    } else if (startupRead.kind === 'absent') {
      // First installs and ports have no file yet; the host loader is the only
      // source then.  A file that exists is never read through it: lenient
      // parsing is exactly what this startup path must not trust.
      loadedSettings = await this.loadData<Partial<LearningOSSettings> | null>();
      if (!this.isLifecycleActive()) return;
    } else {
      this.flagStartupIntegrityFault('malformed-settings', startupRead.message);
    }
    if (startupRead.kind === 'valid' && !coordinator.startupFault) {
      await this.verifyStartupSettingsDurability(startupRead.text);
      if (!this.isLifecycleActive()) return;
    }
    const savedSettings = (loadedSettings ?? {}) as Partial<LearningOSSettings>;
    const savedUiDesign = savedSettings.uiDesign;
    const archiveValidation = await validatePersistedGatewayRecoveryArchive(
      savedSettings.gatewayRecoveryArchive,
    );
    if (!this.isLifecycleActive()) return;
    if (!archiveValidation.ok) {
      this.flagStartupIntegrityFault('archive-corrupt', archiveValidation.reason);
    }

    this.settings = {
      ...DEFAULT_SETTINGS,
      ...savedSettings,
      uiDesign: savedUiDesign === BASE_VIEWS_DESIGN_ID
        ? BASE_VIEWS_DESIGN_ID
        : normalizeInterfaceDesign(savedUiDesign),
      uiDrafts: normalizeUiDrafts(savedSettings.uiDrafts),
      gatewayRecoveryArchive: archiveValidation.ok
        ? (archiveValidation.entries.map((entry) => cloneJsonValue(entry)) as unknown[])
        : (savedSettings.gatewayRecoveryArchive === undefined
          ? []
          : (cloneJsonValue(savedSettings.gatewayRecoveryArchive) as unknown[])),
    };
    // Only bytes that passed strict parsing and full archive verification may
    // seed the snapshot a later autosave merges into.  When no file exists yet,
    // wait until staged restore (if any) finishes so a failed restore never
    // leaves a clear `verifiedRecovery` snapshot able to clobber restored bytes.
    if (loadedSettings && !coordinator.startupFault) {
      this.syncVerifiedRecoveryFromDiskSnapshot(coordinator);
    }
    this.drafts = new DraftStore(this.settings, () => this.persistSettings('best-effort'));
    this.recovery = new SettingsGatewayRecoveryStore(
      this.settings,
      (mode = 'required-recovery', verify) => this.persistSettings(mode, verify),
      undefined,
      () => this.settingsCoordinator?.uncertainty ?? null,
    );
    this.store = new ManifestStore(this.app, () => this.isLifecycleActive());
    this.runtime = new LosRuntime(this.app, () => this.settings.pythonPath);
    this.resources = new ResourceOpener(this.app);
    this.materials = new MaterialTree(this.app);
    this.gateway = new GatewayClient(this);
    this.aiActions = new AIActionClient(this);
    try {
      if (!loadedSettings && startupRead.kind !== 'invalid' && !coordinator.startupFault) {
        await this.restoreStagedPluginState();
      }
    } catch (error: unknown) {
      if (coordinator.uncertainty) {
        await this.recovery.load().catch(() => undefined);
        this.refreshRecoveryBlocked();
      }
      this.notify(`LearningOS plugin-state restore stopped: ${errorMessage(error)}`);
      throw error;
    }
    if (!this.isLifecycleActive()) return;
    if (!loadedSettings && !coordinator.startupFault && !coordinator.uncertainty) {
      this.syncVerifiedRecoveryFromDiskSnapshot(coordinator);
    }
    const recoveryState = await this.recovery.load(loadedSettings ? archiveValidation : undefined);
    if (!this.isLifecycleActive()) return;
    if (coordinator.startupFault) {
      // Startup could not prove the file it read is the file it may keep.
      // Every writer is refused above; this state is for the person.
      this.refreshRecoveryBlocked();
      this.notify(startupIntegrityNotice(coordinator.startupFault));
    } else if (coordinator.uncertainty) {
      // A replacement instance must not clear a publication the process could
      // not verify.  The file stays untouched; only a new Obsidian process
      // re-reads it and decides what the bytes actually say.
      this.refreshRecoveryBlocked();
      this.notify('LearningOS is holding an unverified settings publication from an earlier plugin instance. Canonical writes stay blocked until Obsidian restarts and re-reads the file.');
    }
    this.shelvingChoices = new ShelvingChoiceStore();
    this.practiceState = new PracticeSessionStore({
      store: this.store,
      gateway: this.gateway,
      newVerificationIdentity: () => newGatewayIdentity('practice.verification.record'),
      // #29: rebuild views + reload the store so a practice read can retry
      // against a current snapshot. A view refresh, never a canonical write.
      refreshProjection: () => this.gateway.enqueue(async () => {
        this.gateway.assertLifecycleActive();
        await this.gateway.call(['generate'], { expectJson: false });
        await this.reloadStore();
      }),
      recoveryBlocked: () => this.recoveryBlocked,
      gatewayRecoveryState: () => this.gatewayRecoveryState(),
      mutate: (action) => this.mutate(action),
      isLifecycleActive: () => this.isLifecycleActive(),
      isElementMounted: (element) => this.isElementMounted(element),
    });
    this.understood = new UnderstoodState({
      gateway: this.gateway,
      mutate: (action, options) => this.mutate(action, options),
      redraw: () => this.redrawApplicationViews(),
      notify: (message) => this.notify(message),
    });
    this.abilityHorizon = new AbilityHorizon({
      gateway: this.gateway,
      store: this.store,
      horizonChanged: () => this.redrawAbilitySurfaces(),
    });
    this.router = new ApplicationRouter(this);
    this.nav = new AppNavigator(
      this.app,
      this.router,
      this.store,
      this.settings,
      this.drafts,
      this.resources,
    );
    await this.store.load();
    if (!this.isLifecycleActive()) return;
    // UI audit SET-01: the status bar stays visible on every tab, native note
    // handoffs included, so a test vault is never mistaken for the live one.
    const vaultBadge = this.addStatusBarItem();
    vaultBadge.addClass('los-root', 'los-vault-badge');
    this.vaultBadge = vaultBadge;
    this.refreshVaultBadge();
    registerApplication(this);
    await this.resumeInterruptedWrite(recoveryState);
  }

  /** Every Notice the gateway and recovery paths raise goes through here. */
  notify(message: string): void {
    if (!this.isLifecycleActive()) return;
    new Notice(message);
  }

  /**
   * Finish, or refuse to finish, whatever the last session left in flight.
   *
   * The order is deliberate: settings, then the recovery record, then the
   * projection, and only then a replay — a replay decided before the projection
   * loaded could not reconcile its own receipt.
   */
  private async resumeInterruptedWrite(state: GatewayRecoveryState): Promise<void> {
    if (this.settingsCoordinator?.startupFault || this.settingsCoordinator?.uncertainty) {
      this.recoveryBlocked = true;
      return;
    }
    if (state.kind === 'clear') return;
    if (state.kind === 'malformed') {
      this.recoveryBlocked = true;
      this.notify('LearningOS found an unreadable record of an unfinished write and will not send anything until it is reviewed. Open Diagnostics → Gateway recovery.');
      return;
    }
    if (state.kind === 'archive-corrupt') {
      // The startup fault already explained this in one notice; keep the
      // block and let Diagnostics carry the detail.
      this.recoveryBlocked = true;
      return;
    }
    if (state.kind === 'restore-blocked') {
      this.recoveryBlocked = true;
      this.notify(restoreBlockedNotice(state.classification));
      return;
    }
    if (state.kind === 'ai-prepare') {
      if (state.record.phase === 'blocked') {
        this.recoveryBlocked = true;
        this.notify(GATEWAY_RECOVERY_BLOCKED);
        return;
      }
      await this.settleInterruptedPrepare(false);
      return;
    }
    const phase = state.entry.record.phase;
    if (phase === 'blocked' || phase === 'recovering') {
      // `recovering` was persisted before the automatic replay started. If the
      // process then died, another automatic replay on every launch would make
      // the promised one-retry limit unbounded. Both states wait for the
      // learner's explicit Diagnostics action; the original bytes remain.
      this.recoveryBlocked = true;
      this.notify(GATEWAY_RECOVERY_BLOCKED);
      return;
    }
    if (phase === 'confirmed') {
      // Settings JSON is evidence, not authority.  Ask Core's idempotency
      // ledger for the exact committed receipt without running the handler;
      // only then may projection reconciliation clear the record and draft.
      try {
        const confirmation = await this.gateway.settle(
          await this.gateway.verifyConfirmedEnvelope(),
        );
        await this.finishConfirmedWrite(confirmation);
      } catch (error: unknown) {
        // A failed projection must not reject plugin startup: Diagnostics is
        // the recovery surface, so it has to remain registered and reachable.
        this.refreshRecoveryBlocked();
        this.notify(errorMessage(error));
      }
      return;
    }
    this.notify(GATEWAY_RECOVERY_NOTICE);
    try {
      await this.gateway.enqueue(async () => {
        const outcome = await this.gateway.recoverPreparedEnvelope();
        const confirmation = await this.gateway.settle(outcome);
        await this.finishConfirmedWrite(confirmation);
      });
    } catch (error: unknown) {
      this.refreshRecoveryBlocked();
      if (!this.recovery.unresolved) {
        this.practiceState?.noteGatewaySettlement({
          kind: 'settled-without-confirmation',
          message: errorMessage(error),
        });
        this.redrawApplicationViews();
      }
      this.notify(errorMessage(error));
    }
  }

  onunload(): void {
    this.confirmingAbilityDrafts.clear();
    this.drafts?.dispose();
    this.shelvingChoices?.clear();
    this.practiceState?.clear?.();
    this.resources?.clearPendingReturns?.();
    if (this.isLifecycleActive() && this.settings) {
      // This final snapshot preserves non-recovery user/draft fields onto the
      // coordinator's latest verified recovery fields so unload can never
      // resurrect cleared requests or drop archived rows.
      void this.enqueueSettingsSaveWithOutcome(cloneSettings(this.settings), {
        mode: 'best-effort',
        requireOwner: false,
      }).catch(() => undefined);
    }
    this.lifecycleLive = false;
    detachApplication(this);
  }

  scheduleDraftSave(): void {
    this.drafts.scheduleSave();
  }

  /*
   * Legacy `uiDrafts.stages` recovery remains on `DraftStore.getUnitNote` /
   * `clearUnitNote` so pre-existing unsaved stage drafts in `data.json` are
   * recovered into the unit note and cleaned up once saved; the uncalled
   * `DraftStore.getStage/setStage/clearStage` methods were removed after
   * confirming no production code writes new stage drafts.
   */
  getUnitNoteDraft(
    unitId: string,
    stages: ProjectionRecord[] = [],
  ): UnitNoteDraft {
    return this.drafts.getUnitNote(unitId, stages);
  }
  setUnitNoteDraft(
    unitId: string,
    title: string,
    text: string,
    expectedRevisions: Readonly<Record<string, number>> = {},
    recoveredStages: Readonly<Record<string, string>> = {},
  ): void {
    this.drafts.setUnitNote(unitId, title, text, expectedRevisions, recoveredStages);
  }
  clearUnitNoteDraft(
    unitId: string,
    recoveredStages: Readonly<Record<string, string>> = {},
    match: { title: string; text: string } | null = null,
  ): void {
    this.drafts.clearUnitNote(unitId, recoveredStages, match);
  }
  openUnitNote(
    unit: ProjectionRecord,
    studyMap: ProjectionRecord | null,
  ): UnitNoteModal {
    const modal = new UnitNoteModal(this.app, this, unit, studyMap);
    modal.open();
    return modal;
  }
  getSelectedStage(unitId: string): string | null {
    return this.drafts.getSelectedStage(unitId);
  }
  setSelectedStage(
    unitId: string,
    stageId: string | null,
  ): void {
    this.drafts.setSelectedStage(unitId, stageId);
  }
  /** Done-when ticks are UI-owned working state: they help the learner see how
   *  far through a stage's criteria they are, and are never a second record of
   *  completion. The core still learns only "complete" from `stage-progress`. */
  getDoneWhen(unitId: string, stageId: string, criteria: readonly string[] = []): boolean[] {
    return this.drafts.getDoneWhen(unitId, stageId, criteria);
  }
  setDoneWhen(
    unitId: string,
    stageId: string,
    index: number,
    checked: boolean,
    criteria: readonly string[] = [],
  ): void {
    this.drafts.setDoneWhen(unitId, stageId, index, checked, criteria);
  }
  clearDoneWhen(unitId: string, stageId: string): void {
    this.drafts.clearDoneWhen(unitId, stageId);
  }
  getInboxDraft() { return this.drafts.getInbox(); }
  setInboxDraft(title: string, text: string): void {
    this.drafts.setInbox(title, text);
  }
  clearInboxDraft(match: ComposerDraft | null = null): void {
    this.drafts.clearInbox(match);
  }
  getGardenDraft() { return this.drafts.getGarden(); }
  setGardenDraft(title: string, text: string): void {
    this.drafts.setGarden(title, text);
  }
  clearGardenDraft(match: ComposerDraft | null = null): void {
    this.drafts.clearGarden(match);
  }
  listAbilityDrafts(): AbilityDraft[] {
    return this.drafts.listAbilityDrafts();
  }
  saveAbilityDraft(draft: AbilityDraft): void {
    this.drafts.saveAbilityDraft(draft);
    this.redrawAbilitySurfaces();
  }
  saveAbilityDraftEdit(draft: AbilityDraft): AbilityDraft {
    const saved = this.drafts.saveAbilityDraftEdit(draft);
    this.redrawAbilitySurfaces();
    return saved;
  }
  discardAbilityDraft(id: string, updatedAt: string | null = null): void {
    this.drafts.discardAbilityDraft(id, updatedAt);
    this.redrawAbilitySurfaces();
  }
  isAbilityDraftConfirming(id: string): boolean {
    return this.confirmingAbilityDrafts.has(id);
  }
  async confirmAbilityDraft(id: string, action: () => Promise<unknown>): Promise<boolean> {
    if (this.confirmingAbilityDrafts.has(id)) return false;
    this.confirmingAbilityDrafts.add(id);
    this.redrawAbilitySurfaces();
    try {
      await this.mutate(action);
      return true;
    } finally {
      this.confirmingAbilityDrafts.delete(id);
      this.redrawAbilitySurfaces();
    }
  }
  /** The surfaces that read the ability horizon or the ability drafts. */
  private redrawAbilitySurfaces(): void {
    if (!this.isLifecycleActive()) return;
    for (const type of [VIEW_ABILITIES, VIEW_REVIEW, VIEW_NAV]) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) leaf.view?.render?.();
    }
  }
  /** Settle an interrupted AI request preparation and say how it ended. */
  private async settleInterruptedPrepare(allowManualRetry = true): Promise<void> {
    try {
      const settled = await this.aiActions.settleInterruptedPrepare(allowManualRetry);
      this.refreshRecoveryBlocked();
      if (settled.kind === 'prepared') {
        await this.reloadStore();
        if (!this.recovery.unresolved) {
          this.practiceState?.noteGatewaySettlement({ kind: 'settled-without-confirmation' });
        }
        this.notify('An interrupted AI request was confirmed; it is ready in the Garden.');
      } else if (settled.kind === 'not-prepared') {
        if (!this.recovery.unresolved) {
          this.practiceState?.noteGatewaySettlement({
            kind: 'settled-without-confirmation',
            message: errorMessage(settled.error),
          });
          this.redrawApplicationViews();
        }
        this.notify(`An interrupted AI request was not prepared, so nothing was kept: ${errorMessage(settled.error)}`);
      } else {
        this.notify(GATEWAY_RECOVERY_BLOCKED);
      }
    } catch (error: unknown) {
      this.refreshRecoveryBlocked();
      if (!this.recovery.unresolved) {
        this.practiceState?.noteGatewaySettlement({
          kind: 'settled-without-confirmation',
          message: errorMessage(error),
        });
        this.redrawApplicationViews();
      }
      this.notify(errorMessage(error));
    }
  }

  /** Metadata about an unresolved write, for Diagnostics. Never payload text. */
  gatewayRecoveryState(): GatewayRecoveryState {
    return this.recovery.state;
  }

  /**
   * The publication Diagnostics has to report, if the process is holding one.
   *
   * A recovery transition can leave bytes on disk that this process could not
   * verify.  That is not an unresolved write and not a clean state either: it
   * is a fact about the file, and the screen has to say so truthfully.
   */
  recoveryWriteUncertainty(): RecoveryWriteUncertainty | null {
    return this.settingsCoordinator?.uncertainty ?? null;
  }

  /** Whether startup could prove the persisted file valid, and why not. */
  recoveryStartupFault(): StartupIntegrityFault | null {
    return this.settingsCoordinator?.startupFault ?? null;
  }

  /**
   * Canonical writes stay blocked while either a transition or a publication
   * is unresolved; the second half is what a stale instance would otherwise
   * miss when a queued save fails after it already computed its flag.
   */
  private refreshRecoveryBlocked(): void {
    this.recoveryBlocked = this.recovery?.unresolved === true
      || this.settingsCoordinator?.uncertainty != null
      || this.settingsCoordinator?.startupFault != null;
  }

  /** Archived stale intents that were reviewed and removed from active recovery. */
  archivedRecovery(): readonly ArchivedRecoveryEntryV1[] {
    return this.recovery.archivedEntries();
  }

  /**
   * Archive a definitively stale unconfirmed restore intent after live Core
   * re-verification confirms the receipt is still absent and guards are stale.
   */
  async archiveStaleRecovery(): Promise<void> {
    const state = this.recovery.state;
    if (!canArchiveStaleRecovery(state)) {
      new Notice('Only a verified stale unconfirmed request can be archived.');
      return;
    }
    const { evidence, validatedEntry, validatedPrepare, error: storedReason } = state;
    await this.gateway.enqueue(async () => {
      const current = this.recovery.state;
      if (current !== state || !canArchiveStaleRecovery(current)) {
        throw new Error('The active recovery state changed before archival began.');
      }
      let confirmedReason: string = storedReason;
      if (validatedEntry) {
        const verification = await this.gateway.verifyRestoredEnvelope(validatedEntry);
        if (verification.verdict === 'committed') {
          if (!verification.confirmation) {
            throw new GatewayError(
              'Core confirmed the request without returning a receipt.',
              null,
              { code: 'UNVERIFIED_CONFIRMATION', retryable: false },
            );
          }
          await this.recovery.promoteRestoredToConfirmed(
            'stale',
            validatedEntry,
            verification.confirmation,
          );
          await this.finishConfirmedWrite(verification.confirmation);
          return;
        }
        if (verification.verdict === 'current') {
          await this.recovery.promoteRestoredToBlocked(validatedEntry, 'stale');
          throw new Error('Core guards now match the stored request; it moved to replay-eligible instead of archiving.');
        }
        if (verification.verdict !== 'stale') {
          await this.recovery.markRestoreBlocked(
            verification.verdict,
            evidence,
            verification.reason,
            evidence,
          );
          throw new Error(verification.reason);
        }
        confirmedReason = verification.reason || storedReason;
      } else if (validatedPrepare) {
        const verification = await this.aiActions.verifyRestoredPrepare(validatedPrepare);
        if (verification.verdict === 'committed') {
          const nextPrepare = await this.recovery.promoteRestoredPrepare(validatedPrepare, 'recovering', 'stale');
          await this.gateway.call(['generate'], { expectJson: false });
          await this.recovery.clearAiPrepare(nextPrepare);
          await this.reloadStore();
          return;
        }
        if (verification.verdict === 'current') {
          await this.recovery.promoteRestoredPrepare(validatedPrepare, 'blocked', 'stale');
          throw new Error('Core snapshot now matches the stored AI prepare request; it moved to replay-eligible instead of archiving.');
        }
        if (verification.verdict !== 'stale') {
          await this.recovery.markRestoreBlocked(
            verification.verdict,
            evidence,
            verification.reason,
            evidence,
          );
          throw new Error(verification.reason);
        }
        confirmedReason = verification.reason || storedReason;
      }

      if (this.recovery.state !== current || !canArchiveStaleRecovery(this.recovery.state)) {
        throw new Error('The active recovery state changed during Core re-verification.');
      }

      const readPersistedSettingsText = (dataPath: string): Promise<string | null> => (
        this.readPersistedSettingsText(dataPath)
      );

      const verifyArchivedOnDisk = async (
        entry: ArchivedRecoveryEntryV1,
        phase: 'archived' | 'cleared',
      ): Promise<boolean> => {
        // Fail closed (G01 / G02): strict RFC 8259 parsing + pre-normalization
        // raw archive checks + derived metadata + active-slot phase check.
        // Let I/O and strict-JSON exceptions surface to `verifyPublishedRecoveryAuthority`
        // so unreadability/parse failure (`unreadable-or-unverified`) stays distinct
        // from a readable valid JSON document that disagrees (`different-persisted-document`).
        const dir = this.manifest?.dir;
        if (!dir) throw new Error('Obsidian did not provide the plugin settings directory.');
        const dataPath = `${dir}/data.json`;
        const raw = await readPersistedSettingsText(dataPath);
        if (raw === null) throw new Error('Published settings file is absent during archive verification.');
        const parsed = strictParseJson(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Persisted settings file is not a JSON object.');
        }
        const parsedObj = parsed as { gatewayRecoveryArchive?: unknown; gatewayRecovery?: unknown };
        const rawValidation = validateRawGatewayRecoveryArchive(parsedObj.gatewayRecoveryArchive);
        if (!rawValidation.ok) return false;
        const matches = rawValidation.entries.filter(
          (row) => row.archive_id === entry.archive_id || row.evidence_sha256 === entry.evidence_sha256,
        );
        if (matches.length !== 1) return false;
        const row = matches[0]!;
        if (row.schema_version !== 1
          || row.archive_id !== entry.archive_id
          || row.classification !== 'stale'
          || row.status !== 'abandoned-not-replayed'
          || row.capability !== entry.capability
          || row.request_id !== entry.request_id
          || row.idempotency_key !== entry.idempotency_key
          || row.created_at !== entry.created_at
          || row.evidence_sha256 !== entry.evidence_sha256) {
          return false;
        }
        if ((await evidenceSha256(row.evidence)) !== entry.evidence_sha256) {
          return false;
        }
        if (phase === 'archived') {
          const blocked = parseRestoreBlockedRecord(parsedObj.gatewayRecovery);
          if (!blocked || blocked.restore_blocked !== 'stale') return false;
          return (await evidenceSha256(blocked.evidence)) === entry.evidence_sha256;
        }
        return parsedObj.gatewayRecovery === null;
      };

      await this.recovery.archiveStaleIntent(evidence, confirmedReason, verifyArchivedOnDisk);
    }).catch((error: unknown) => {
      this.refreshRecoveryBlocked();
      this.redrawApplicationViews();
      throw error;
    });
    this.refreshRecoveryBlocked();
    this.redrawApplicationViews();
    new Notice(
      this.recovery.unresolved
        ? 'Recovery state updated; open Diagnostics → Gateway recovery for details.'
        : 'Stale unresolved request archived as non-executable evidence; canonical writes are unblocked.',
    );
  }
  /**
   * Retry the *same* request from Diagnostics. It never creates a new one:
   * the stored envelope is the only thing that can be sent, which is why the
   * screen offers no discard.
   */
  async retryRecoveredWrite(): Promise<void> {
    if (this.settingsCoordinator?.startupFault) {
      this.recoveryBlocked = true;
      new Notice(startupIntegrityNotice(this.settingsCoordinator.startupFault));
      return;
    }
    if (this.settingsCoordinator?.uncertainty) {
      this.recoveryBlocked = true;
      new Notice('LearningOS cannot replay or settle recovery while a prior plugin settings publication is unverified. Restart Obsidian to re-verify settings from disk.');
      return;
    }
    if (!this.recovery.unresolved) {
      new Notice('There is no unresolved Gateway write.');
      return;
    }
    const state = this.recovery.state;
    if (state.kind === 'archive-corrupt') {
      this.recoveryBlocked = true;
      new Notice(state.error);
      return;
    }
    if (state.kind === 'malformed') {
      new Notice('The stored record is unreadable, so LearningOS cannot replay it. It is kept exactly as written.');
      return;
    }
    if (state.kind === 'restore-blocked') {
      new Notice(state.error);
      return;
    }
    if (state.kind === 'ai-prepare') {
      await this.settleInterruptedPrepare();
      return;
    }
    try {
      await this.gateway.enqueue(async () => {
        const stored = this.recovery.replayable();
        if (!stored) return;
        if (stored.record.confirmation !== null) {
          const outcome = await this.gateway.verifyConfirmedEnvelope();
          const confirmation = await this.gateway.settle(outcome);
          await this.finishConfirmedWrite(confirmation);
          return;
        }
        const evidence = await this.gateway.verifyRestoredEnvelope(stored);
        if (evidence.verdict === 'committed') {
          if (!evidence.confirmation) {
            throw new GatewayError(
              'Core confirmed the request without returning a receipt.',
              null,
              { code: 'UNVERIFIED_CONFIRMATION', retryable: false },
            );
          }
          const confirmation = await this.gateway.settle({
            outcome: 'confirmed',
            confirmation: evidence.confirmation,
            recoveryOwner: stored,
          });
          await this.finishConfirmedWrite(confirmation);
          return;
        }
        if (evidence.verdict === 'stale' || evidence.verdict === 'conflict') {
          await this.recovery.markRestoreBlocked(
            evidence.verdict,
            stored.record,
            evidence.reason,
            stored,
          );
          throw new GatewayError(
            evidence.reason ?? restoreBlockedNotice(evidence.verdict),
            null,
            { code: evidence.verdict === 'stale' ? 'STALE_SNAPSHOT' : 'IDEMPOTENCY_CONFLICT', retryable: false },
          );
        }
        if (evidence.verdict === 'malformed' || evidence.verdict === 'unavailable') {
          const code = evidence.verdict === 'malformed' ? 'INVALID_REQUEST' : 'UNCONFIRMED';
          await this.recovery.markBlocked({ code, message: evidence.reason }, stored);
          throw new GatewayError(evidence.reason, null, { code, retryable: false });
        }
        const outcome = await this.gateway.recoverPreparedEnvelope();
        const confirmation = await this.gateway.settle(outcome);
        await this.finishConfirmedWrite(confirmation);
      });
      this.refreshRecoveryBlocked();
      if (!this.recovery.unresolved) this.redrawApplicationViews();
      new Notice('The recovered Gateway write is settled.');
    } catch (error: unknown) {
      this.refreshRecoveryBlocked();
      this.redrawApplicationViews();
      if (!this.recovery.unresolved) {
        this.practiceState?.noteGatewaySettlement({
          kind: 'settled-without-confirmation',
          message: errorMessage(error),
        });
      }
      new Notice(errorMessage(error));
    }
  }

  /** Re-check Core read-only evidence for `unavailable` or `inconsistent-confirmation` restore blocks. */
  async recheckRestoredEvidence(): Promise<void> {
    const state = this.recovery.state;
    if (state.kind !== 'restore-blocked'
      || (state.classification !== 'unavailable' && state.classification !== 'inconsistent-confirmation')) {
      new Notice('No re-checkable restore evidence is pending.');
      return;
    }
    const { classification, evidence, validatedEntry, validatedPrepare } = state;
    if (!validatedEntry && !validatedPrepare) {
      new Notice('The stored restore evidence could not be validated locally and cannot be queried.');
      return;
    }
    try {
      await this.gateway.enqueue(async () => {
        if (validatedEntry) {
          const verification = await this.gateway.verifyRestoredEnvelope(validatedEntry);
          if (verification.verdict === 'committed') {
            if (!verification.confirmation) {
              throw new GatewayError(
                'Core confirmed the request without returning a receipt.',
                null,
                { code: 'UNVERIFIED_CONFIRMATION', retryable: false },
              );
            }
            await this.recovery.promoteRestoredToConfirmed(
              classification,
              validatedEntry,
              verification.confirmation,
            );
            await this.finishConfirmedWrite(verification.confirmation);
            return;
          }
          if (validatedEntry.record.confirmation !== null) {
            const nextKind = verification.verdict === 'current' || verification.verdict === 'stale'
              ? 'inconsistent-confirmation'
              : verification.verdict;
            const nextReason = verification.verdict === 'current' || verification.verdict === 'stale'
              ? 'Persisted confirmation still has no matching Core receipt; execution remains refused.'
              : verification.reason;
            await this.recovery.markRestoreBlocked(nextKind, evidence, nextReason, evidence);
            throw new GatewayError(nextReason, null, { code: 'UNCONFIRMED', retryable: false });
          }
          if (verification.verdict === 'current') {
            await this.recovery.promoteRestoredToBlocked(validatedEntry);
            return;
          }
          await this.recovery.markRestoreBlocked(
            verification.verdict,
            evidence,
            verification.reason,
            evidence,
          );
          throw new GatewayError(
            verification.reason ?? restoreBlockedNotice(verification.verdict),
            null,
            { code: 'UNCONFIRMED', retryable: false },
          );
        }
        if (validatedPrepare && classification === 'unavailable') {
          const verification = await this.aiActions.verifyRestoredPrepare(validatedPrepare);
          if (verification.verdict === 'committed') {
            const nextPrepare = await this.recovery.promoteRestoredPrepare(validatedPrepare, 'recovering');
            await this.gateway.call(['generate'], { expectJson: false });
            await this.recovery.clearAiPrepare(nextPrepare);
            await this.reloadStore();
            return;
          }
          if (verification.verdict === 'current') {
            await this.recovery.promoteRestoredPrepare(validatedPrepare, 'blocked');
            return;
          }
          await this.recovery.markRestoreBlocked(
            verification.verdict,
            evidence,
            verification.reason,
            evidence,
          );
          throw new GatewayError(
            verification.reason ?? restoreBlockedNotice(verification.verdict),
            null,
            { code: 'UNCONFIRMED', retryable: false },
          );
        }
      });
      this.refreshRecoveryBlocked();
      this.redrawApplicationViews();
      new Notice(
        this.recovery.unresolved
          ? 'Core evidence was updated; open Diagnostics → Gateway recovery for next steps.'
          : 'Core confirmed the prior write and LearningOS settled recovery.',
      );
    } catch (error: unknown) {
      this.refreshRecoveryBlocked();
      this.redrawApplicationViews();
      new Notice(errorMessage(error));
    }
  }

  /**
   * Interpreter resolution, in order: an explicitly configured path, the POSIX
   * venv, the Windows venv, then the PATH names. Reported rather than guessed —
   * when a write button dies, Diagnostics has to be able to say which binary
   * was tried and where it looked.
   */
  /** The plugin's own version, kept off the `manifest.` access path so the
   *  contract-key test cannot mistake it for a projection field. */
  uiVersion(): string {
    const info = this.manifest;
    return info?.version || 'unknown';
  }

  readBuildInfo(): BuildInfo {
    const pluginInfo = this.manifest as unknown as {
      readonly dir?: string;
      readonly id?: string;
    } | undefined;
    let basePath = '';
    try {
      basePath = this.app.vault.adapter.getBasePath();
    } catch (_) {
      basePath = '';
    }
    return readBuildInfo({
      basePath,
      pluginDir: pluginInfo?.dir,
      pluginId: pluginInfo?.id,
      uiVersion: this.uiVersion(),
    });
  }

  /** The identity compiled into *this* running bundle — see build-identity.ts. */
  runtimeBuildIdentity(): { fingerprint: string; contractVersion: number } {
    return {
      fingerprint: runtimeSourceFingerprint(),
      contractVersion: runtimeContractVersion(),
    };
  }

  resolvePython(): PythonResolution {
    return this.runtime.resolvePython();
  }

  /**
   * Run the CLI. `stdin` carries a capability envelope when there is one.
   *
   * Envelopes go down stdin rather than a `--payload-file` temp file: a temp
   * file would put canonical intent on disk on every write, including the
   * ones that fail, leaving cleanup as a thing that can be forgotten.
   */
  runLos(args: string[], callback: LosCallback, stdin?: string, traceParent?: string): void {
    this.runtime.run(args, callback, stdin, traceParent);
  }

  /**
   * Best-effort UI-side span sink (track #2, Phase 4A): appends to the same
   * disposable trace store Core writes, so one operation reads as one
   * stream. Never throws, never blocks, never carries payload text — a
   * failing sink is silently invisible, exactly like Core's.
   */
  diagnostics(event: DiagnosticEvent): void {
    try {
      const base = this.app.vault.adapter.getBasePath?.();
      if (typeof base !== 'string' || !base.trim()) return;
      const dir = nodePath.join(base, 'operations', 'diagnostics');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        nodePath.join(dir, 'traces.jsonl'),
        `${JSON.stringify(storeEnvelope(event))}\n`,
        'utf8',
      );
    } catch (_) { /* diagnostics must never break the app */ }
  }

  /** Redraw open LearningOS views only, never unrelated Obsidian tabs. */
  private redrawApplicationViews(): void {
    if (!this.isLifecycleActive()) return;
    for (const type of APPLICATION_VIEW_TYPES) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) leaf.view?.render?.();
    }
  }

  async reloadStore() {
    this.gateway.assertLifecycleActive();
    const ok = await this.store.load();
    this.gateway.assertLifecycleActive();
    this.redrawApplicationViews();
    if (!ok) throw new Error(this.store.error);
  }

  /**
   * Event-driven refreshes share the mutation queue and coalesce bursts.
   *
   * `ifChanged` is for speculative triggers such as window focus. Re-reading
   * and re-validating the whole manifest and redrawing every view on each
   * focus froze Obsidian for 0.5–1.4 s every time it came back to the front
   * (measured 2026-11-20 with an 18 MB manifest), although the projection had
   * not moved. A vault event for the manifest file is not speculative and
   * always reloads.
   */
  requestManifestRefresh({ ifChanged = false }: { ifChanged?: boolean } = {}): void {
    if (!this.isLifecycleActive()) return;
    this.refreshRequested = true;
    if (!ifChanged) this.refreshForced = true;
    if (this.refreshTask) return;
    this.refreshTask = Promise.resolve().then(() => this.gateway.enqueue(async () => {
      while (this.refreshRequested && this.isLifecycleActive()) {
        this.refreshRequested = false;
        const forced = this.refreshForced;
        this.refreshForced = false;
        try {
          if (!forced && await this.store.unchangedSinceLoad()) continue;
          await this.reloadStore();
        }
        catch (error: unknown) { this.notify(errorMessage(error)); }
      }
    })).catch((error: unknown) => this.notify(errorMessage(error)))
      .finally(() => {
        this.refreshTask = null;
        if (this.refreshRequested && this.isLifecycleActive()) {
          this.requestManifestRefresh({ ifChanged: !this.refreshForced });
        }
      });
  }

  /** Reload without throwing: the snapshot now visible, or null. */
  private async observedSnapshot(): Promise<string | null> {
    const ok = await this.store.load();
    this.gateway.assertLifecycleActive();
    this.redrawApplicationViews();
    return ok ? this.store.snapshotId : null;
  }

  /**
   * Turn a receipt into an observation, then retire the record.
   *
   * A receipt says Core committed. It does not say this vault can see the
   * result — the projection is a separate artifact, and a write recovered after
   * a crash is very likely to be looking at a stale one. So the manifest is
   * reloaded, rebuilt once if it disagrees, and only a manifest that actually
   * loads retires the record. If it never does, the record stays and blocks:
   * an unobservable write is not a finished one, and starting a new write on
   * top of it is how the duplicate would come back.
   */
  private async finishConfirmedWrite(
    confirmation: GatewaySuccessV2 | null,
  ): Promise<void> {
    if (!confirmation) return;
    this.gateway.assertLifecycleActive();
    const owner = this.recovery.replayable();
    if (!owner || owner.record.phase !== 'confirmed'
        || owner.envelope.request_id !== confirmation.request_id
        || owner.envelope.idempotency_key !== confirmation.idempotency_key
        || owner.envelope.capability !== confirmation.capability) {
      throw new Error('The confirmed result no longer owns the Gateway recovery request.');
    }
    let observed = await this.observedSnapshot();
    this.gateway.assertLifecycleActive();
    let rebuildError: unknown = null;
    if (observed !== confirmation.snapshot_after) {
      new Notice('LearningOS is rebuilding the projection so the confirmed write becomes visible.');
      try {
        await this.gateway.call(['generate'], { expectJson: false });
      } catch (error: unknown) {
        rebuildError = error;
        // Reload once anyway: another process may already have published the
        // receipt's snapshot while this rebuild was failing.
      }
      observed = await this.observedSnapshot();
      this.gateway.assertLifecycleActive();
    }
    let facts: ReturnType<typeof projectionSettlement>;
    try {
      facts = projectionSettlement(await this.gateway.projectionObservation(confirmation));
      // Core may observe a publication newer than the preflight reload.
      // Reload it, then re-observe once if another publication overtook us.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!facts.writeCompleted || !facts.settled || facts.currentSnapshotId === null) break;
        observed = await this.observedSnapshot();
        this.gateway.assertLifecycleActive();
        if (observed === facts.currentSnapshotId || attempt === 1) break;
        facts = projectionSettlement(await this.gateway.projectionObservation(confirmation));
      }
    } catch (error: unknown) {
      rebuildError = error;
      facts = { writeCompleted: false, settled: false, currentSnapshotId: null,
        reason: 'projection-observation-failed' };
    }
    this.gateway.assertLifecycleActive();
    const failedToEstablishCurrentProjection = observed === null
      || !facts.writeCompleted || !facts.settled
      || facts.currentSnapshotId !== observed;
    if (failedToEstablishCurrentProjection) {
      const detail = observed === null
        ? (this.store.error || 'the projection could not be reloaded')
        : `Core could not establish settlement at ${observed}: ${facts.reason}; ${errorMessage(rebuildError)}`;
      await this.recovery.markBlocked({
        code: 'PROJECTION_FAILED',
        message: detail,
      }, owner);
      this.recoveryBlocked = true;
      throw new GatewayError(
        'LearningOS committed the write but cannot load a projection that shows it. Your draft was kept. Open Diagnostics → Gateway recovery.',
        null,
        { code: 'PROJECTION_FAILED', retryable: true },
      );
    }
    if (observed !== confirmation.snapshot_after) {
      new Notice('Recovered the prior write; newer canonical changes are also present.');
    }
    await this.recovery.settleConfirmed(owner);
    this.refreshRecoveryBlocked();
    if (
      owner.envelope.capability === 'unit.map.import'
      && !this.recovery.unresolved
      && !this.recoveryBlocked
    ) {
      const file = owner.envelope.payload.file;
      if (typeof file === 'string' && file) {
        await this.gateway.discardStructuralReview({ file }).catch(() => {});
      }
    }
    if (
      owner.envelope.capability === 'learner.ability-observation.append'
      || owner.envelope.capability === 'ability.candidate.append'
    ) {
      this.redrawAbilitySurfaces();
    }
    // The record retired, so the recovery actually settled: only now may the
    // stream claim it. Restart paths stashed no trace and emit nothing here.
    this.gateway.noteSettlementObserved(confirmation);
    this.practiceState?.noteGatewaySettlement({
      kind: 'confirmed',
      requestId: confirmation.request_id,
      idempotencyKey: confirmation.idempotency_key,
      capability: confirmation.capability,
    });
  }

  /** The active destination is a display fact, so the Navigator is the only
   *  thing it redraws — never the working view the learner is reading. */
  setActiveNav(key: string, route: ApplicationRouteV1 | null = null): void {
    this.activeNav = key;
    this.activeRoute = route;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_NAV)) leaf.view?.render?.();
  }

  /** The module the place on screen belongs to, or null outside a module. */
  get activeModule(): string | null {
    return moduleOfRoute(this.store, this.activeRoute);
  }

  /**
   * Navigation moved to `AppNavigator` on 2026-08-21 (engineering review item
   * 11). What stood here was twenty-eight methods, most of them one line into
   * `this.router.navigate(...)`, and they were the reason every view held the
   * whole plugin: a view that wanted one destination had to declare a
   * dependency on the class that owned all of them. `this.nav` is that
   * collaborator; views now take it (or a `Pick<>` of it) instead.
   */

  /**
   * One transaction at a time, across every view. A per-view `busy` flag only
   * ever protected the view that owned it — a stage completion and an inbox
   * capture started from different leaves could still overlap, each carrying an
   * `--expected-snapshot` the other had already invalidated.
   */
  async mutate<T>(
    action: () => T | PromiseLike<T>,
    { reload = true, healStaleProjection = true }:
      { reload?: boolean; healStaleProjection?: boolean } = {},
  ): Promise<T> {
    // Uncertainty blocks here as well as at the store, so a replacement
    // instance that never recomputed its flag still refuses to start work.
    if (this.settingsCoordinator?.uncertainty || this.settingsCoordinator?.startupFault) {
      this.recoveryBlocked = true;
    }
    if (this.recoveryBlocked) {
      this.notify(GATEWAY_RECOVERY_BLOCKED);
      throw new GatewayError(
        'LearningOS has an unresolved Gateway write and will not start another until it is settled. Open Diagnostics → Gateway recovery.',
        null,
        { code: 'RECOVERY_REQUIRED', retryable: false },
      );
    }
    return this.gateway.enqueue(async () => {
      try {
        this.gateway.assertMutationAllowed();
        const result = await action();
        this.gateway.assertLifecycleActive();
        /*
         * Reconciliation is keyed on the record, not on what the action
         * happened to return. Several call sites wrap the capability call in
         * something larger — the inbox capture follows its write with a
         * `generate` — so the confirmation never reaches this line, and a
         * value-based check silently skipped reconciliation and left the next
         * write refused. The record is the fact; the return value is an
         * accident of how the caller composed its action.
         */
        const pending = this.recovery.replayable();
        if (pending?.record.phase === 'confirmed') {
          await this.finishConfirmedWrite(pending.record.confirmation);
        } else if (reload) {
          await this.reloadStore();
        }
        return result;
      } catch (error: unknown) {
        if (!healStaleProjection || !isProjectionConflict(error)) throw error;
        await this.refreshAfterConflict();
        throw error;
      }
    });
  }

  /**
   * The core refuses a write whose snapshot is behind the authored tree and
   * says "reload before writing" — but the app's reload re-reads
   * `generated/manifest.json`, which is exactly as stale as the snapshot that
   * was just refused. Only rebuilding the projection moves it forward.
   *
   * This is the normal case, not an edge one: planning happens in Claude, so
   * canonical files change between app sessions by design. Without this the
   * first write after any authoring session fails, and the advice on screen
   * does not fix it.
   *
   * Refresh only. Exit code 3 also represents an artifact-revision conflict;
   * automatically replaying the write after adopting fresh revisions would
   * defeat that guard and could overwrite concurrent work. The learner's
   * draft stays intact for one deliberate reconciliation and retry.
   */
  private async refreshAfterConflict(): Promise<void> {
    new Notice('Canonical files changed since this view loaded — refreshing them. Your draft was kept; review it before retrying.');
    await this.gateway.call(['generate'], { expectJson: false });
    await this.reloadStore();
  }

  async generate() {
    try {
      await this.gateway.enqueue(async () => {
        this.gateway.assertLifecycleActive();
        await this.gateway.call(['validate'], { expectJson: false });
        await this.gateway.call(['generate'], { expectJson: false });
        await this.reloadStore();
      });
      new Notice('LearningOS projection rebuilt.');
    } catch (error: unknown) {
      new Notice(errorMessage(error));
    }
  }

  async reviewSessionEnd() {
    try {
      const review = asSessionReview(await this.mutate(
        () => this.gateway.endSession(),
      ));
      // Sitting state expires only when the sitting actually ends (a
      // successful session commit), never on review entry, review failure,
      // or closing without committing.
      new SessionEndModal(this.app, this, review, () => {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_UNIT)) {
          (leaf.view as UnitView).clearTemporarySequence();
        }
      }).open();
      return review;
    } catch (error: unknown) {
      new Notice(errorMessage(error));
      return null;
    }
  }

  async openVaultPath(path: string, destination: PageDestination | null = null) {
    return this.resources.openVaultPath(path, destination);
  }
  /**
   * Open a vault note at a Core-reported line, by default in reading view,
   * and return to the leaf holding `origin` when that note's tab closes.
   */
  async openNoteAt(
    path: string,
    view: NoteView,
    origin: HTMLElement | null = null,
    returnLabel: string | null = null,
  ) {
    const originLeaf = origin ? this.resources.leafContaining(origin) : null;
    const focusId = origin?.getAttribute?.('data-los-focus-id') ?? null;
    const leaf = await this.resources.openVaultPath(path, null, view);
    if (leaf && originLeaf) {
      this.resources.returnWhenClosed(leaf, originLeaf, focusId);
      if (returnLabel) {
        new Notice(`Opened ${view.mode === 'preview' ? 'read-only' : 'for editing'} — close this tab to return to ${returnLabel}.`);
      }
    }
    return leaf;
  }
  /** Reveal `originLeaf` and focus its matching `data-los-focus-id` control if present. */
  revealLeafFocus(originLeaf: WorkspaceLeaf, focusId: string | null = null): boolean {
    return this.resources.revealLeafFocus(originLeaf, focusId);
  }
  /** True when `element` still belongs to a mounted workspace view. */
  isElementMounted(element: HTMLElement | null | undefined): boolean {
    return this.resources.isElementMounted(element);
  }
  async openExternalPath(
    path: string,
    successMessage = 'Opened in the default app.',
  ): Promise<boolean> {
    return this.resources.openExternalPath(path, successMessage);
  }
  openMaterialPath(path: string, destination: PageDestination | null = null) {
    return this.resources.openMaterialPath(path, destination);
  }
  openMaterialReferencePath(path: string, destination: PageDestination) {
    return this.resources.openMaterialReferencePath(path, destination);
  }
  openAuthoredPath(path: string) {
    return this.resources.openAuthoredPath(path);
  }
  isMaterialFolder(path: string) {
    return this.materials.isDirectory(path);
  }
  listMaterialFolder(path: string) {
    return this.materials.list(path);
  }
  materialFolderCount(path: string) {
    return this.materials.count(path);
  }
  openRecord(record: ProjectionRecord | null | undefined) {
    if (!record) return;
    const recordId = asString(record.id);
    if (record.type === 'unit' && recordId) return this.nav.openUnit(recordId);
    if (record.type === 'module' && recordId) return this.nav.openModule(recordId);
    if (record.type === 'project' && recordId) return this.nav.openProject(recordId);
    if (record.type === 'program' && recordId) return this.nav.openProgram(recordId);
    if (record.type === 'source' && recordId) return this.nav.openSourceDetail(recordId);
    if (record.type === 'topic-pack' && recordId) return this.nav.openTopicPackDetail(recordId);
    if (record.type === 'collection' && recordId) return this.nav.openCatalogueDetail(recordId);
    if (record.type === 'note' || record.type === 'concept') {
      if (record.path) return this.openAuthoredPath(record.path);
      return this.nav.openLibraryFiltered(record.type);
    }
    if (record.type === 'workspace') {
      if (record.project_id) return this.nav.openProject(record.project_id);
      const unit = (record.unit_ids || [])
        .map((id: string) => this.store.get(id))
        .find(Boolean);
      if (unit?.id) return this.nav.openUnit(unit.id);
      const module = (record.module_ids || [])
        .map((id: string) => this.store.get(id))
        .find(Boolean);
      return module?.id ? this.nav.openModule(module.id) : this.nav.openHome();
    }
    if (record.path) return this.openAuthoredPath(record.path);
  }
  openResource(resource: ProjectionRecord) {
    return this.resources.openResource(resource, this);
  }
  private vaultBadge: HTMLElement | null = null;

  /** Which vault this is: an explicit label, a temporary test vault, or neither. */
  vaultIdentity(): VaultIdentity {
    const adapter = this.app.vault.adapter as { getBasePath?: () => string };
    return vaultIdentity(adapter.getBasePath?.() ?? '', this.settings.vaultLabel);
  }

  /** Show, update or hide the status-bar vault label after a settings change. */
  refreshVaultBadge(): void {
    const badge = this.vaultBadge;
    if (!badge) return;
    const identity = this.vaultIdentity();
    badge.empty();
    badge.style.display = identity.label ? '' : 'none';
    if (!identity.label) return;
    badge.setText(`${identity.label} · ${identity.shortPath}`);
    badge.setAttr('aria-label', `LearningOS vault: ${identity.label} at ${identity.path}`);
    badge.setAttr('title', identity.path);
  }

  copyText(value: string): void {
    this.resources.copyText(value);
  }

  async askAiScoped(
    request: string,
    context: Record<string, string | undefined> = {},
  ): Promise<string> {
    const envelope = explicitAiContext(this, context);
    const prompt = `${request}\n\nLearningOS explicit context (authoritative):\n${JSON.stringify(envelope, null, 2)}\n\nThe active file is supplementary context only. Use only action-specific LearningOS capabilities for writes; never infer a global course or learning path.`;
    this.lastAiPrompt = prompt;
    const agent = this.app.plugins?.plugins?.['agentic-copilot'];
    if (agent?.sendToChat) await agent.sendToChat(prompt);
    else { this.copyText(prompt); new Notice('Scoped prompt copied. Open Agentic Copilot to continue.'); }
    return prompt;
  }
}

export default LearningOSUI;
