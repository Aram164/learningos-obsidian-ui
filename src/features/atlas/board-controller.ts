/**
 * One serialized lifecycle for editable Atlas boards (P3 steps 19, 21; ADR-024, ADR-025).
 * The vault port is the only host surface; tests drive a fake port.
 */
import { sha256Hex } from '../../infrastructure/text-hash';
import {
  extractTemplateGeometry, mergeBoards, parseBoard, parseSidecar, resolveSidecarState,
  serializeBoard, sidecarFor,
  type BoardLayoutConflict, type BoardSidecar, type CanvasData, type MergeMigrations,
} from './board-merge';

export interface BoardCatalogEntry {
  kind: string;
  id: string;
  title?: string;
  parent_kind?: string | null;
  parent_id?: string | null;
  template_path: string;
  working_path: string;
  sha256: string;
  concept_count?: number;
  relation_count?: number;
}

/**
 * The board a plain Atlas opening means (P4 step 23): the named module when
 * the route provides one, else the one explicitly current program/semester.
 * Ambiguity yields null — the select then says "Choose a board".
 */
export function defaultBoardEntry(
  catalog: readonly BoardCatalogEntry[],
  moduleId: string | null,
  currentSemester: { id?: unknown; program_id?: unknown } | null,
): BoardCatalogEntry | null {
  if (moduleId) {
    const module = catalog.find((entry) => entry.kind === 'module' && entry.id === moduleId);
    if (module) return module;
  }
  if (typeof currentSemester?.id === 'string' && typeof currentSemester?.program_id === 'string') {
    const wanted = `${currentSemester.program_id}--${currentSemester.id}`;
    const matches = catalog.filter((entry) => entry.kind === 'semester' && entry.id === wanted);
    if (matches.length === 1) return matches[0] ?? null;
  }
  return null;
}

export interface BoardVaultPort {
  read(path: string): Promise<string | null>;
  create(path: string, text: string): Promise<void>;
  /** Atomic read-modify-write; `fn` returns null to refuse without writing. */
  process(path: string, fn: (latest: string) => string | null): Promise<boolean>;
  openLeaf(path: string): Promise<void>;
  managedCanvasOpen(): Promise<boolean>;
  isManagedCanvasOpenSync(): boolean;
}

export class ManagedCanvasOpenError extends Error {
  constructor() {
    super('Close all managed Atlas boards before modifying them.');
    this.name = 'ManagedCanvasOpenError';
  }
}

export type BoardResult =
  | { ok: true; action: 'opened' | 'created' | 'refreshed' | 'portal-target' }
  | { ok: false; reason: string };

export type BoardRefreshPreview = {
  readonly ok: true;
  readonly workingText: string;
  readonly templateText: string;
  readonly ownershipText: string;
  readonly changes: readonly string[];
};

export function sidecarPath(entry: BoardCatalogEntry): string {
  return `boards/atlas/.state/${entry.kind}/${entry.id}.json`;
}

export function advancedBoardAvailable(settingEnabled: boolean, pluginEnabled: boolean): boolean {
  return settingEnabled && pluginEnabled;
}

const SCOPE_KINDS = new Set(['global', 'domain', 'semester', 'module', 'lecture', 'exam']);
const SCOPE_ID = /^[a-z0-9][a-z0-9._-]*$/;

function validPaths(entry: BoardCatalogEntry): boolean {
  if (!SCOPE_KINDS.has(entry.kind) || !SCOPE_ID.test(entry.id)) return false;
  const suffix = `${entry.kind}/${entry.id}.canvas`;
  return entry.template_path === `generated/atlas/templates/${suffix}`
    && entry.working_path === `boards/atlas/${suffix}`;
}

function verifiedTemplate(entry: BoardCatalogEntry, text: string | null): CanvasData | null {
  if (text === null || sha256Hex(text) !== entry.sha256) return null;
  const template = parseBoard(text);
  if (!template || !mergeBoards([], {}, template).ok) return null;
  return template;
}

/** Canonical digest of one board object: sorted-key JSON, order-independent. */
export function boardObjectSha256(object: Record<string, unknown>): string {
  const canonical = (value: unknown): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) as string;
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  };
  return sha256Hex(canonical(object));
}

function formatPreviewChanges(
  previousManagedIds: readonly string[],
  nextManagedIds: readonly string[],
  working: CanvasData,
  mergedCanvas: CanvasData,
  migrations: MergeMigrations,
  layoutConflicts: readonly BoardLayoutConflict[] = [],
): string[] {
  const before = new Map([...(working.nodes ?? []), ...(working.edges ?? [])].map((object) => [String(object.id), object]));
  const after = new Map([...(mergedCanvas.nodes ?? []), ...(mergedCanvas.edges ?? [])].map((object) => [String(object.id), object]));
  const migratedOldIds = new Set(migrations.nodes.map((m) => m.fromId));
  const migratedNewIds = new Set(migrations.nodes.map((m) => m.toId));
  const coveredAuthoredEdges = new Set<string>();
  const changes: string[] = [];

  for (const mig of migrations.nodes) {
    const touching = migrations.repointedEdges.filter(
      (edge) => (edge.fromBefore === mig.fromId && edge.fromAfter === mig.toId)
        || (edge.toBefore === mig.fromId && edge.toAfter === mig.toId),
    );
    for (const edge of touching) coveredAuthoredEdges.add(edge.edgeId);
    const geometryNote = mig.geometryOutcome === 'preserved'
      ? 'preserve geometry' : 'reflow to the new template position';
    if (touching.length > 0) {
      const edgeIds = touching.map((edge) => edge.edgeId).join(', ');
      changes.push(
        `Migrate ${mig.fromId} → ${mig.toId} (${geometryNote}; repoint ${touching.length} authored edge(s): ${edgeIds})`,
      );
    } else {
      changes.push(`Migrate ${mig.fromId} → ${mig.toId} (${geometryNote})`);
    }
  }
  for (const edge of migrations.repointedEdges) {
    if (!coveredAuthoredEdges.has(edge.edgeId)) {
      changes.push(
        `Repoint authored edge ${edge.edgeId} (${edge.fromBefore}→${edge.toBefore} to ${edge.fromAfter}→${edge.toAfter})`,
      );
    }
  }
  for (const id of new Set([...previousManagedIds, ...nextManagedIds])) {
    if (migratedOldIds.has(id) || migratedNewIds.has(id)) continue;
    if (!before.has(id) && after.has(id)) changes.push(`Add ${id}`);
    else if (!after.has(id) && before.has(id)) changes.push(`Remove ${id}`);
    else if (JSON.stringify(before.get(id)) !== JSON.stringify(after.get(id))) changes.push(`Update ${id}`);
  }
  // Stacking order lives in the node-array order, not in any single object:
  // compare the relative order of surviving nodes (migrations applied).
  const migrationTarget = new Map(migrations.nodes.map((m) => [m.fromId, m.toId]));
  const afterNodeIds = new Set((mergedCanvas.nodes ?? []).map((n) => String(n.id)));
  const survivorBefore = (working.nodes ?? [])
    .map((n) => migrationTarget.get(String(n.id)) ?? String(n.id))
    .filter((id) => afterNodeIds.has(id));
  const survivorSet = new Set(survivorBefore);
  const survivorAfter = (mergedCanvas.nodes ?? [])
    .map((n) => String(n.id))
    .filter((id) => survivorSet.has(id));
  if (JSON.stringify(survivorBefore) !== JSON.stringify(survivorAfter)) {
    const beforeIndex = new Map(survivorBefore.map((id, i) => [id, i]));
    const shifted = survivorAfter.filter((id, i) => beforeIndex.get(id) !== i).length;
    changes.push(
      `Adjust stacking order (${shifted} surviving object(s) change relative order; generated groups settle beneath their cards)`,
    );
  }
  if (layoutConflicts.length > 0) {
    const examples = layoutConflicts.slice(0, 3)
      .map((c) => `${c.generatedId} overlaps ${c.protectedId}`).join('; ');
    const more = layoutConflicts.length > 3 ? `; and ${layoutConflicts.length - 3} more` : '';
    changes.push(
      `Layout conflict detected: ${layoutConflicts.length} generated card(s) overlap preserved content (${examples}${more}). Your content will not be moved.`,
    );
  }
  return changes;
}

export interface BoardReconciliationPreview {
  readonly ok: true;
  readonly entry: BoardCatalogEntry;
  readonly workingSha256: string;
  readonly sidecarText: string;
  readonly establishedIds: readonly string[];
  readonly verifiedNewIds: readonly string[];
  readonly ambiguousIds: readonly string[];
  readonly authoredIds: readonly string[];
  readonly geometryDecision: 'post-refresh' | 'before-cleared';
  readonly settledSidecar: BoardSidecar;
}

export class BoardController {
  private lane: Promise<unknown> = Promise.resolve();

  constructor(private readonly port: BoardVaultPort) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lane.then(task, task);
    this.lane = run.then(() => undefined, () => undefined);
    return run;
  }

  openBoard(entry: BoardCatalogEntry, templateText: string | null): Promise<BoardResult> {
    return this.enqueue(() => this.openBoardNow(entry, templateText));
  }

  previewRefresh(entry: BoardCatalogEntry): Promise<BoardRefreshPreview | { ok: false; reason: string }> {
    return this.enqueue(async () => {
      if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
      if (await this.port.managedCanvasOpen()) {
        return { ok: false, reason: 'Close all managed Atlas boards before refreshing, and leave the Atlas pane open.' };
      }
      const [templateText, workingText, ownershipText] = await Promise.all([
        this.port.read(entry.template_path), this.port.read(entry.working_path), this.port.read(sidecarPath(entry)),
      ]);
      const template = verifiedTemplate(entry, templateText);
      const working = workingText === null ? null : parseBoard(workingText);
      const ownership = ownershipText === null ? null : parseSidecar(ownershipText);
      if (!template || !working || !ownership || templateText === null || workingText === null || ownershipText === null) {
        return { ok: false, reason: 'The board, template or ownership record is unavailable. Rebuild views and inspect the files.' };
      }
      const reconciled = resolveSidecarState(ownership, sha256Hex(workingText));
      if (!reconciled.ok) return reconciled;
      const effective = reconciled.settledSidecar;
      const merge = mergeBoards(effective.managed_ids, working, template, effective.template_geometry);
      if (!merge.ok) return merge;
      const changes = formatPreviewChanges(
        effective.managed_ids, merge.managedIds, working, merge.canvas, merge.migrations,
        merge.layoutConflicts,
      );
      return { ok: true, workingText, templateText, ownershipText, changes };
    });
  }

  refreshBoard(
    entry: BoardCatalogEntry, templateText: string | null, previewText: string, ownershipText?: string,
  ): Promise<BoardResult> {
    return this.enqueue(() => this.refreshBoardNow(entry, templateText, previewText, ownershipText));
  }

  /**
   * Reviewed third-digest reconciliation (R09/RF-1): when the working board
   * matches neither the pre- nor post-refresh digest, the operator reviews
   * the current bytes and confirms their digest. Evidence is archived
   * non-destructively, the working board is left byte-identical, and the
   * sidecar settles to its pre-refresh ownership (no unowned ids adopted).
   */
  /**
   * Centralized pending-refresh settlement (FIX-02): evidence is archived
   * before settlement, settlement is CAS-conditional on the expected sidecar,
   * and the working digest is verified before and after. If the board changes
   * during settlement, the original journal is reinstated so recovery
   * evidence is never silently lost.
   */
  private async settlePendingRefresh(args: {
    entry: BoardCatalogEntry;
    expectedWorkingSha256: string;
    expectedSidecarText: string;
    settledSidecarText: string;
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
    const statePath = sidecarPath(args.entry);
    const pre = await this.port.read(args.entry.working_path);
    if (pre === null || sha256Hex(pre) !== args.expectedWorkingSha256) {
      return { ok: false, reason: 'Board changed during reconciliation. Review it before opening.' };
    }
    const settled = await this.port.process(statePath, (latest) =>
      latest === args.expectedSidecarText ? args.settledSidecarText : null);
    if (!settled) {
      return { ok: false, reason: 'Diverged board ownership could not be settled. Try again.' };
    }
    const post = await this.port.read(args.entry.working_path);
    if (post === null || sha256Hex(post) !== args.expectedWorkingSha256) {
      // Reinstate the journal: the settled sidecar must not stand against
      // working bytes nobody reviewed.
      await this.port.process(statePath, (latest) =>
        latest === args.settledSidecarText ? args.expectedSidecarText : null).catch(() => false);
      return { ok: false, reason: 'Board changed during reconciliation. Review it before opening.' };
    }
    return { ok: true };
  }

  /** Preview a third-digest reconciliation without writing anything (FIX-01/FIX-03). */
  previewReconciliation(
    entry: BoardCatalogEntry,
  ): Promise<BoardReconciliationPreview | { ok: false; reason: string }> {
    return this.enqueue(() => this.previewReconciliationBody(entry));
  }

  private async previewReconciliationBody(
    entry: BoardCatalogEntry,
  ): Promise<BoardReconciliationPreview | { ok: false; reason: string }> {
      if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
      const statePath = sidecarPath(entry);
      const [sidecarText, workingText] = await Promise.all([
        this.port.read(statePath), this.port.read(entry.working_path),
      ]);
      if (sidecarText === null || workingText === null) {
        return { ok: false, reason: 'Board or ownership record is unavailable.' };
      }
      const sidecar = parseSidecar(sidecarText);
      if (!sidecar?.pending_refresh) {
        return { ok: false, reason: 'There is no interrupted board refresh to reconcile.' };
      }
      const pending = sidecar.pending_refresh;
      const workingSha256 = sha256Hex(workingText);
      if (workingSha256 === pending.before_working_sha256 || workingSha256 === pending.after_working_sha256) {
        return { ok: false, reason: 'Board matches a known refresh digest; reopen it to settle normally.' };
      }
      const workingBoard = parseBoard(workingText);
      if (!workingBoard) {
        return { ok: false, reason: 'Board is malformed; nothing was settled. Inspect the board file before reconciling.' };
      }
      const objects = [...(workingBoard.nodes ?? []), ...(workingBoard.edges ?? [])];
      const presentIds = new Set(objects.map((o) => String(o.id)));
      const beforeIds = new Set(sidecar.managed_ids);
      const evidenceById = new Map((pending.object_evidence ?? []).map((row) => [row.id, row]));
      const objectsById = new Map(objects.map((o) => [String(o.id), o as Record<string, unknown>]));
      const verifiedNewIds: string[] = [];
      const ambiguousIds: string[] = [];
      for (const id of pending.after_managed_ids) {
        if (beforeIds.has(id) || !presentIds.has(id)) continue;
        const evidence = evidenceById.get(id);
        const object = objectsById.get(id);
        if (evidence?.afterSha256 && object && boardObjectSha256(object) === evidence.afterSha256) {
          verifiedNewIds.push(id);
        } else {
          ambiguousIds.push(id);
        }
      }
      const authoredIds = [...presentIds].filter((id) => !beforeIds.has(id)
        && !pending.after_managed_ids.includes(id));
      const postWrite = verifiedNewIds.length > 0;
      const settledManagedIds = postWrite
        ? [...new Set([...sidecar.managed_ids, ...verifiedNewIds])]
        : sidecar.managed_ids;
      const settledSidecar = sidecarFor(
        postWrite ? pending.target_template_sha256 : sidecar.template_sha256,
        settledManagedIds,
        postWrite ? pending.after_template_geometry : undefined,
      );
      return {
        ok: true, entry, workingSha256, sidecarText,
        establishedIds: sidecar.managed_ids.filter((id) => presentIds.has(id)),
        verifiedNewIds, ambiguousIds, authoredIds,
        geometryDecision: postWrite ? 'post-refresh' as const : 'before-cleared' as const,
        settledSidecar,
      };
  }

  /** Apply exactly the reviewed reconciliation preview (FIX-03). */
  applyReconciliation(preview: BoardReconciliationPreview): Promise<BoardResult> {
    return this.enqueue(() => this.applyReconciliationBody(preview));
  }

  reconcileDivergedBoard(
    entry: BoardCatalogEntry,
    reviewedWorkingSha256: string,
  ): Promise<BoardResult> {
    return this.enqueue(async () => {
      const preview = await this.previewReconciliationBody(entry);
      if (!preview.ok) return preview;
      if (preview.workingSha256 !== reviewedWorkingSha256) {
        return { ok: false, reason: 'Board changed since review. Review the current board again.' };
      }
      return this.applyReconciliationBody(preview);
    });
  }

  private async applyReconciliationBody(preview: BoardReconciliationPreview): Promise<BoardResult> {
    const { entry } = preview;
    const statePath = sidecarPath(entry);
    const [sidecarText, workingText] = await Promise.all([
      this.port.read(statePath), this.port.read(entry.working_path),
    ]);
    if (sidecarText === null || workingText === null
      || sidecarText !== preview.sidecarText
      || sha256Hex(workingText) !== preview.workingSha256) {
      return { ok: false, reason: 'Board or ownership changed since review. Review the reconciliation again.' };
    }
    const evidencePath = `${statePath}.evidence-${preview.workingSha256.slice(0, 12)}.json`;
    if (await this.port.read(evidencePath) === null) {
      const sidecar = parseSidecar(sidecarText);
      await this.port.create(evidencePath, JSON.stringify({
        kind: 'atlas-diverged-refresh-evidence',
        working_path: entry.working_path,
        working_sha256: preview.workingSha256,
        pending_refresh: sidecar?.pending_refresh ?? null,
        verified_new_ids: preview.verifiedNewIds,
        ambiguous_ids: preview.ambiguousIds,
      }) + '\n');
    }
    const settled = await this.settlePendingRefresh({
      entry,
      expectedWorkingSha256: preview.workingSha256,
      expectedSidecarText: preview.sidecarText,
      settledSidecarText: JSON.stringify(preview.settledSidecar) + '\n',
    });
    if (!settled.ok) return settled;
    return { ok: true, action: 'refreshed' };
  }

  private async openBoardNow(entry: BoardCatalogEntry, templateText: string | null): Promise<BoardResult> {
    if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
    const existing = await this.port.read(entry.working_path);
    if (existing !== null) {
      // An existing board may carry an interrupted refresh: reconcile its
      // ownership before exposing it to editing, or refuse to open it.
      const statePath = sidecarPath(entry);
      const ownershipText = await this.port.read(statePath);
      if (ownershipText !== null) {
        const sidecar = parseSidecar(ownershipText);
        if (!sidecar) {
          return { ok: false, reason: 'Board ownership cannot be verified. Inspect the board and ownership record before opening.' };
        }
        const reconciled = resolveSidecarState(sidecar, sha256Hex(existing));
        if (!reconciled.ok) return reconciled;
        if (reconciled.state !== 'clean') {
          // Recheck the working digest before clearing the journal: settling
          // the sidecar first would destroy the pending_refresh evidence if
          // the board changed underneath us.
          const preCheck = await this.port.read(entry.working_path);
          if (preCheck === null || sha256Hex(preCheck) !== sha256Hex(existing)) {
            return { ok: false, reason: 'Board changed during recovery. Review it before opening.' };
          }
          const settledText = JSON.stringify(reconciled.settledSidecar) + '\n';
          const settled = await this.port.process(statePath, (latest) =>
            latest === ownershipText ? settledText : null);
          if (!settled) {
            return { ok: false, reason: 'Interrupted board ownership could not be reconciled. Try again.' };
          }
          const recheck = await this.port.read(entry.working_path);
          if (recheck === null || sha256Hex(recheck) !== sha256Hex(existing)) {
            return { ok: false, reason: 'Board changed during recovery. Review it before opening.' };
          }
        }
      }
      await this.port.openLeaf(entry.working_path);
      return { ok: true, action: 'opened' };
    }
    const template = verifiedTemplate(entry, templateText);
    if (!template || templateText === null) {
      return { ok: false, reason: 'Board template is unavailable or changed. Rebuild views and try again.' };
    }
    const currentTemplate = await this.port.read(entry.template_path);
    if (currentTemplate === null || currentTemplate !== templateText) {
      return { ok: false, reason: 'Board template is unavailable or changed. Rebuild views and try again.' };
    }
    const managed = [...(template.nodes ?? []), ...(template.edges ?? [])].map((node) => String(node.id));
    const geom = extractTemplateGeometry(template);
    const ownership = JSON.stringify(sidecarFor(entry.sha256, managed, geom)) + '\n';
    const state = sidecarPath(entry);
    if (await this.port.read(state) === null) {
      await this.port.create(state, ownership);
    } else if (!await this.port.process(state, () => ownership)) {
      return { ok: false, reason: 'The board ownership record could not be replaced. Try again.' };
    }
    await this.port.create(entry.working_path, templateText);
    await this.port.openLeaf(entry.working_path);
    return { ok: true, action: 'created' };
  }

  private async refreshBoardNow(
    entry: BoardCatalogEntry, templateText: string | null, previewText: string, ownershipText?: string,
  ): Promise<BoardResult> {
    if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
    if (await this.port.managedCanvasOpen()) {
      return {
        ok: false,
        reason: 'Close all managed Atlas boards before refreshing, and leave the Atlas pane open.',
      };
    }
    const template = verifiedTemplate(entry, templateText);
    if (!template || templateText === null) {
      return { ok: false, reason: 'Board template is unavailable or changed. Rebuild views and try again.' };
    }
    const currentTemplate = await this.port.read(entry.template_path);
    if (currentTemplate === null || currentTemplate !== templateText) {
      return { ok: false, reason: 'Board template changed since the preview. Review it again.' };
    }
    const statePath = sidecarPath(entry);
    let sidecarText = await this.port.read(statePath);
    if (ownershipText !== undefined && sidecarText !== ownershipText) {
      return { ok: false, reason: 'Board ownership changed since the preview. Review it again.' };
    }
    const sidecar: BoardSidecar | null = sidecarText ? parseSidecar(sidecarText) : null;
    if (!sidecar || sidecarText === null) {
      return {
        ok: false,
        reason: 'Board ownership cannot be verified. Reopen it and review before refreshing.',
      };
    }

    // Step 0: Reconcile any interrupted pending_refresh against current working bytes before acting.
    const currentWorkingText = await this.port.read(entry.working_path);
    if (currentWorkingText === null) {
      return { ok: false, reason: 'Working board is missing. Reopen the board first.' };
    }
    const reconciled = resolveSidecarState(sidecar, sha256Hex(currentWorkingText));
    if (!reconciled.ok) return reconciled;
    if (currentWorkingText !== previewText) {
      return { ok: false, reason: 'Board changed. Reopen it and review before refreshing.' };
    }
    const settledBaseline = reconciled.settledSidecar;
    if (reconciled.state !== 'clean') {
      const recoveredSidecarText = JSON.stringify(settledBaseline) + '\n';
      const expectedBeforeRecover = sidecarText;
      const recovered = await this.port.process(statePath, (latest) =>
        latest === expectedBeforeRecover ? recoveredSidecarText : null);
      if (!recovered) {
        return { ok: false, reason: 'Interrupted board ownership could not be reconciled. Try again.' };
      }
      sidecarText = recoveredSidecarText;
    }

    const previewBoard = parseBoard(previewText);
    if (!previewBoard) {
      return { ok: false, reason: 'Board is malformed; nothing was written.' };
    }
    const preMerged = mergeBoards(
      settledBaseline.managed_ids, previewBoard, template, settledBaseline.template_geometry,
    );
    if (!preMerged.ok) return { ok: false, reason: preMerged.reason };

    const afterText = serializeBoard(preMerged.canvas);
    const beforeSha = sha256Hex(previewText);
    const afterSha = sha256Hex(afterText);
    const afterGeom = extractTemplateGeometry(template);
    // Object-level evidence for ids the refresh newly introduces: a later
    // reconciliation may adopt such an id only when the object on the
    // diverged board is byte-identical (canonical form) to what this
    // refresh produced. Presence alone never establishes ownership.
    const beforeIdSet = new Set(settledBaseline.managed_ids);
    const afterObjects = new Map(
      [...(preMerged.canvas.nodes ?? []), ...(preMerged.canvas.edges ?? [])].map((o) => [String(o.id), o]),
    );
    const beforeObjects = new Map(
      [...(previewBoard.nodes ?? []), ...(previewBoard.edges ?? [])].map((o) => [String(o.id), o]),
    );
    const objectEvidence = preMerged.managedIds
      .filter((id) => !beforeIdSet.has(id))
      .flatMap((id) => {
        const afterObj = afterObjects.get(id);
        if (!afterObj) return [];
        const beforeObj = beforeObjects.get(id);
        return [{
          id,
          kind: 'fromNode' in afterObj ? 'edge' as const : 'node' as const,
          beforeSha256: beforeObj ? boardObjectSha256(beforeObj as Record<string, unknown>) : null,
          afterSha256: boardObjectSha256(afterObj as Record<string, unknown>),
        }];
      });
    const pendingSidecar = sidecarFor(
      settledBaseline.template_sha256,
      settledBaseline.managed_ids,
      settledBaseline.template_geometry,
      {
        before_working_sha256: beforeSha,
        after_working_sha256: afterSha,
        target_template_sha256: entry.sha256,
        after_managed_ids: preMerged.managedIds,
        after_template_geometry: afterGeom,
        object_evidence: objectEvidence,
      },
    );
    const pendingSidecarText = JSON.stringify(pendingSidecar) + '\n';

    // Step 1: Persist pending refresh intent (before/after hashes + ownership) before touching working board.
    const expectedSidecarText = sidecarText;
    const staged = await this.port.process(statePath, (latest) =>
      latest === expectedSidecarText ? pendingSidecarText : null);
    if (!staged) {
      return { ok: false, reason: 'Board ownership changed before refresh could stage. Review it again.' };
    }

    // Step 2: Apply the reviewed working-board update.
    let failure: string | null = null;
    let abortedBeforeWrite = false;
    let wrote = false;
    const rollbackCleanSidecar = async (): Promise<void> => {
      const cleanText = JSON.stringify(settledBaseline) + '\n';
      try {
        await this.port.process(statePath, (latest) =>
          latest === pendingSidecarText ? cleanText : null);
      } catch {
        // If rollback write fails, pending_refresh still matches beforeSha on next reconciliation.
      }
    };
    try {
      wrote = await this.port.process(entry.working_path, (latest) => {
        if (this.port.isManagedCanvasOpenSync()) {
          abortedBeforeWrite = true;
          throw new ManagedCanvasOpenError();
        }
        if (latest !== previewText) {
          abortedBeforeWrite = true;
          failure = 'Board changed. Reopen it and review before refreshing.';
          return null;
        }
        return afterText;
      });
    } catch (error) {
      if (abortedBeforeWrite) await rollbackCleanSidecar();
      if (error instanceof ManagedCanvasOpenError) {
        return {
          ok: false,
          reason: 'Close all managed Atlas boards before refreshing, and leave the Atlas pane open.',
        };
      }
      throw error;
    }
    if (!wrote) {
      if (abortedBeforeWrite) await rollbackCleanSidecar();
      return { ok: false, reason: failure ?? 'Board refresh was refused.' };
    }

    // Step 3: Verify the resulting working-board hash.
    const postWriteText = await this.port.read(entry.working_path);
    if (postWriteText === null || sha256Hex(postWriteText) !== afterSha) {
      return {
        ok: false,
        reason: 'Working board post-write digest verification failed; pending refresh state retained for inspection.',
      };
    }

    // Step 4: Finalize the sidecar and clear pending state.
    const finalSidecarText = JSON.stringify(sidecarFor(entry.sha256, preMerged.managedIds, afterGeom)) + '\n';
    const settled = await this.port.process(statePath, (latest) =>
      latest === pendingSidecarText ? finalSidecarText : null);
    if (!settled) {
      return {
        ok: false,
        reason: 'Board merged and verified, but ownership finalization was interrupted. Refresh again to recover.',
      };
    }
    return { ok: true, action: 'refreshed' };
  }

  /**
   * Point a parent board's managed child link at the editable child board
   * (step 21). Refuses if the parent has an unresolved interrupted refresh.
   */
  useEditableChild(
    parent: BoardCatalogEntry,
    child: BoardCatalogEntry,
  ): Promise<BoardResult> {
    return this.enqueue(async () => {
      if (!validPaths(parent) || !validPaths(child)
          || child.parent_kind !== parent.kind || child.parent_id !== parent.id) {
        return { ok: false, reason: 'The selected board is not a child of that parent.' };
      }
      if (await this.port.managedCanvasOpen()) {
        return {
          ok: false,
          reason: 'Close all managed Atlas boards before changing a portal target.',
        };
      }
      const parentSidecarText = await this.port.read(sidecarPath(parent));
      if (parentSidecarText !== null) {
        const parentSidecar = parseSidecar(parentSidecarText);
        if (!parentSidecar) {
          return { ok: false, reason: 'Board ownership cannot be verified. Review before changing a portal target.' };
        }
        if (parentSidecar.pending_refresh) {
          return { ok: false, reason: 'Complete or recover the interrupted board refresh before changing a portal target.' };
        }
      }
      if (await this.port.read(child.working_path) === null) {
        return { ok: false, reason: 'Create the editable child board first (Open board on the child scope).' };
      }
      const childNodeId = `los-scope-${child.kind}--${child.id}`;
      let failure: string | null = null;
      let wrote: boolean;
      try {
        wrote = await this.port.process(parent.working_path, (latest) => {
          if (this.port.isManagedCanvasOpenSync()) throw new ManagedCanvasOpenError();
          const board = parseBoard(latest);
          if (!board) { failure = 'Board is malformed; nothing was written.'; return null; }
          const nodes = (board.nodes ?? []).map((node) => {
            if (node.id !== childNodeId) return node;
            if (node.file !== child.template_path && node.file !== child.working_path) {
              failure = 'The child link no longer points at an accepted target.';
              return node;
            }
            return { ...node, file: child.working_path };
          });
          if (failure) return null;
          if (!nodes.some((node) => node.id === childNodeId)) {
            failure = 'This board has no link to that child scope.';
            return null;
          }
          return serializeBoard({ ...board, nodes });
        });
      } catch (error) {
        if (error instanceof ManagedCanvasOpenError) {
          return {
            ok: false,
            reason: 'Close all managed Atlas boards before changing a portal target.',
          };
        }
        throw error;
      }
      if (!wrote) return { ok: false, reason: failure ?? 'Portal target change was refused.' };
      return { ok: true, action: 'portal-target' };
    });
  }
}
