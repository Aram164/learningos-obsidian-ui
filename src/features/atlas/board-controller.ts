/**
 * One serialized lifecycle for editable Atlas boards (P3 steps 19, 21; ADR-024, ADR-025).
 * The vault port is the only host surface; tests drive a fake port.
 */
import { sha256Hex } from '../../infrastructure/text-hash';
import { strictParseJson } from '../../projection/strict-json';
import {
  extractTemplateGeometry, isReservedBoardId, mergeBoards, parseBoard, parseSidecar, resolveSidecarState,
  serializeBoard, sidecarFor, validateCanvasObjectIdentities,
  type BoardLayoutConflict, type BoardSidecar, type CanvasData, type MergeMigrations,
  type NodeGeometry,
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

export interface RecoveryArtifactExpectation {
  readonly path: string;
  readonly expectedText: string;
}

export interface BoardVaultPort {
  read(path: string): Promise<string | null>;
  create(path: string, text: string): Promise<void>;
  /** Atomic read-modify-write; `fn` returns null to refuse without writing. */
  process(path: string, fn: (latest: string) => string | null): Promise<boolean>;
  createRecoveryEvidence(path: string, text: string): Promise<void>;
  replaceRecoveryJournal(
    path: string,
    expectedText: string | null,
    nextText: string,
    options?: { readonly beforeCommit?: () => Promise<boolean> },
  ): Promise<boolean>;
  /**
   * Conditional durable ownership-sidecar replacement (A01a/A01b):
   * `expectedText === null` is exclusive create-if-absent; otherwise the
   * current regular-file bytes must match before atomic replacement.
   * Throws `published: true` uncertainty if bytes may have been published but
   * durability could not be confirmed.
   */
  replaceOwnershipSidecar(path: string, expectedText: string | null, nextText: string): Promise<boolean>;
  /** Re-establish file and ancestor-directory durability for existing artifacts. */
  ensureRecoveryArtifactsDurable(artifacts: readonly RecoveryArtifactExpectation[]): Promise<void>;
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

export type BoardFailureCode =
  | 'diverged-pending-refresh'
  | 'active-settlement-journal'
  | 'evidence-integrity-conflict'
  | 'ownership-integrity-conflict'
  | 'recovery-durability-unavailable';

export type BoardFailure = {
  ok: false;
  reason: string;
  reasonCode?: BoardFailureCode;
  reconcilable?: boolean;
};

export type BoardResult =
  | { ok: true; action: 'opened' | 'created' | 'refreshed' | 'portal-target' }
  | BoardFailure;

export type BoardRefreshPreview = {
  readonly ok: true;
  readonly workingText: string;
  readonly templateText: string;
  readonly ownershipText: string;
  readonly changes: readonly string[];
  readonly uncertainGeometryIds: readonly string[];
};

export function sidecarPath(entry: BoardCatalogEntry): string {
  return `boards/atlas/.state/${entry.kind}/${entry.id}.json`;
}

export function settlementJournalPath(entry: BoardCatalogEntry): string {
  return `boards/atlas/.state/${entry.kind}/${entry.id}.settlement.json`;
}

export function settlementEvidencePath(entry: BoardCatalogEntry, settlementId: string): string {
  return `boards/atlas/.state/${entry.kind}/${entry.id}.evidence-${settlementId}.json`;
}

export function advancedBoardAvailable(settingEnabled: boolean, pluginEnabled: boolean): boolean {
  return settingEnabled && pluginEnabled;
}

const SCOPE_KINDS = new Set(['global', 'domain', 'semester', 'module', 'lecture', 'exam']);
const SCOPE_ID = /^[a-z0-9][a-z0-9._-]*$/;
const HEX64_RE = /^[a-f0-9]{64}$/;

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

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) as string;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

/** Canonical digest of one board object: sorted-key JSON, order-independent. */
export function boardObjectSha256(object: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(object));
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

export type SettlementPhase = 'prepared' | 'verified' | 'reverted';
export type SettlementKind = 'promote-after' | 'rollback-before' | 'reviewed-divergence';

export interface ReviewedReconciliationRecord {
  readonly established_ids: readonly string[];
  readonly adoption_candidate_ids: readonly string[];
  readonly approved_adoption_ids: readonly string[];
  readonly ambiguous_ids: readonly string[];
  readonly authored_ids: readonly string[];
  readonly geometry_uncertain_ids: readonly string[];
  readonly reviewed_identity_sha256: string;
}

export interface BoardSettlementJournal {
  schema_version: 1;
  kind: 'atlas-settlement-journal';
  board_kind: string;
  board_id: string;
  working_path: string;
  sidecar_path: string;
  evidence_path: string;
  settlement_id: string;
  settlement_kind: SettlementKind;
  phase: SettlementPhase;
  expected_working_sha256: string;
  expected_sidecar_sha256: string;
  settled_sidecar_sha256: string;
}

export interface BoardSettlementEvidence {
  schema_version: 1;
  kind: 'atlas-settlement-evidence';
  board_kind: string;
  board_id: string;
  working_path: string;
  sidecar_path: string;
  settlement_id: string;
  settlement_kind: SettlementKind;
  expected_working_sha256: string;
  expected_sidecar_sha256: string;
  settled_sidecar_sha256: string;
  expected_sidecar_text: string;
  settled_sidecar_text: string;
  reviewed_reconciliation?: ReviewedReconciliationRecord;
}

export type BoardRecoveryAction =
  | 'finalize-verified'
  | 'complete-prepared'
  | 'rollback-sidecar'
  | 'mark-reverted';

export type BoardRecoveryInspection =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'completed-journal';
      readonly phase: 'verified' | 'reverted';
      readonly journal: BoardSettlementJournal;
      readonly journalText: string;
    }
  | {
      readonly kind: 'needs-recovery';
      readonly action: BoardRecoveryAction;
      readonly journal: BoardSettlementJournal;
      readonly journalText: string;
      readonly evidence: BoardSettlementEvidence;
    }
  | {
      readonly kind: 'refused';
      readonly reason: string;
      readonly reasonCode: BoardFailureCode;
    };

export interface ReconciliationDecision {
  readonly approvedAdoptionIds: readonly string[];
}

export interface ReconciliationProposal {
  readonly approvedAdoptionIds: readonly string[];
  readonly establishedIds: readonly string[];
  readonly adoptionCandidateIds: readonly string[];
  readonly ambiguousIds: readonly string[];
  readonly authoredIds: readonly string[];
  readonly geometryUncertainIds: readonly string[];
  readonly targetManagedIds: readonly string[];
  readonly proposedSidecarSha256: string;
  readonly reviewedIdentitySha256: string;
}

export interface BoardReconciliationPlan {
  readonly establishedIds: readonly string[];
  readonly adoptionCandidateIds: readonly string[];
  readonly approvedAdoptionIds: readonly string[];
  readonly ambiguousIds: readonly string[];
  readonly authoredIds: readonly string[];
  readonly geometryUncertainIds: readonly string[];
  readonly targetTemplateSha256: string;
  readonly targetManagedIds: readonly string[];
  readonly settledSidecar: BoardSidecar;
  readonly settledSidecarText: string;
  readonly settledSidecarSha256: string;
  readonly reviewedIdentitySha256: string;
}

export interface BoardReconciliationPreview {
  readonly ok: true;
  readonly entry: BoardCatalogEntry;
  readonly workingSha256: string;
  readonly sidecarText: string;
  readonly sidecarSha256: string;
  readonly establishedIds: readonly string[];
  readonly adoptionCandidateIds: readonly string[];
  readonly ambiguousIds: readonly string[];
  readonly authoredIds: readonly string[];
  readonly geometryUncertainIds: readonly string[];
  readonly geometryPolicyNote: 'conservative-baseline-uncertain';
  readonly defaultPlan: BoardReconciliationPlan;
}

const JOURNAL_KEYS = new Set([
  'schema_version',
  'kind',
  'board_kind',
  'board_id',
  'working_path',
  'sidecar_path',
  'evidence_path',
  'settlement_id',
  'settlement_kind',
  'phase',
  'expected_working_sha256',
  'expected_sidecar_sha256',
  'settled_sidecar_sha256',
]);

const EVIDENCE_KEYS = new Set([
  'schema_version',
  'kind',
  'board_kind',
  'board_id',
  'working_path',
  'sidecar_path',
  'settlement_id',
  'settlement_kind',
  'expected_working_sha256',
  'expected_sidecar_sha256',
  'settled_sidecar_sha256',
  'expected_sidecar_text',
  'settled_sidecar_text',
  'reviewed_reconciliation',
]);

const REVIEWED_RECONCILIATION_KEYS = new Set([
  'established_ids',
  'adoption_candidate_ids',
  'approved_adoption_ids',
  'ambiguous_ids',
  'authored_ids',
  'geometry_uncertain_ids',
  'reviewed_identity_sha256',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function uniqueStringList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.every((item) => typeof item === 'string' && item.length > 0)
    && new Set(value).size === value.length;
}

function parseReviewedReconciliationRecord(raw: unknown): ReviewedReconciliationRecord | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== REVIEWED_RECONCILIATION_KEYS.size
    || !keys.every((k) => REVIEWED_RECONCILIATION_KEYS.has(k))) {
    return null;
  }
  if (typeof raw.reviewed_identity_sha256 !== 'string' || !HEX64_RE.test(raw.reviewed_identity_sha256)) {
    return null;
  }
  if (!uniqueStringList(raw.established_ids)
    || !uniqueStringList(raw.adoption_candidate_ids)
    || !uniqueStringList(raw.approved_adoption_ids)
    || !uniqueStringList(raw.ambiguous_ids)
    || !uniqueStringList(raw.authored_ids)
    || !uniqueStringList(raw.geometry_uncertain_ids)) {
    return null;
  }
  if (!raw.established_ids.every(isReservedBoardId)
    || !raw.adoption_candidate_ids.every(isReservedBoardId)
    || !raw.approved_adoption_ids.every(isReservedBoardId)
    || !raw.ambiguous_ids.every(isReservedBoardId)
    || !raw.geometry_uncertain_ids.every((id) => isReservedBoardId(id) && !id.startsWith('los-rel-'))) {
    return null;
  }
  return raw as unknown as ReviewedReconciliationRecord;
}

function verifyPersistedSettlementSemantics(
  journal: BoardSettlementJournal,
  expectedSidecar: BoardSidecar,
  settledSidecarText: string,
  reviewed: ReviewedReconciliationRecord | undefined,
): boolean {
  const pending = expectedSidecar.pending_refresh;
  if (!pending) return false;
  const settledSidecar = parseSidecar(settledSidecarText);
  if (!settledSidecar || settledSidecar.pending_refresh !== undefined) return false;

  if (journal.settlement_kind === 'promote-after' || journal.settlement_kind === 'rollback-before') {
    if (reviewed !== undefined) return false;
    const resolved = resolveSidecarState(expectedSidecar, journal.expected_working_sha256);
    if (!resolved.ok) return false;
    if (journal.settlement_kind === 'promote-after' && resolved.state !== 'promoted-after') return false;
    if (journal.settlement_kind === 'rollback-before' && resolved.state !== 'rolled-back-before') return false;
    return JSON.stringify(resolved.settledSidecar) + '\n' === settledSidecarText;
  }

  if (!reviewed) return false;
  if (journal.expected_working_sha256 === pending.before_working_sha256
    || journal.expected_working_sha256 === pending.after_working_sha256) {
    return false;
  }
  const beforeSet = new Set(expectedSidecar.managed_ids);
  const afterManagedSet = new Set(pending.after_managed_ids);
  const estSet = new Set(reviewed.established_ids);
  const orderedEstablished = expectedSidecar.managed_ids.filter((id) => estSet.has(id));
  if (orderedEstablished.length !== reviewed.established_ids.length
    || canonicalJson(orderedEstablished) !== canonicalJson([...reviewed.established_ids])) {
    return false;
  }
  const evidenceById = new Map((pending.object_evidence ?? []).map((row) => [row.id, row]));
  const candidateSet = new Set(reviewed.adoption_candidate_ids);
  const ambiguousSet = new Set(reviewed.ambiguous_ids);
  for (const id of reviewed.adoption_candidate_ids) {
    if (beforeSet.has(id) || !afterManagedSet.has(id) || ambiguousSet.has(id)) return false;
    const ev = evidenceById.get(id);
    if (!ev || !ev.afterSha256) return false;
  }
  for (const id of reviewed.ambiguous_ids) {
    if (beforeSet.has(id) || !afterManagedSet.has(id)) return false;
  }
  const orderedCandidates = pending.after_managed_ids.filter((id) => candidateSet.has(id));
  const orderedAmbiguous = pending.after_managed_ids.filter((id) => ambiguousSet.has(id));
  if (canonicalJson(orderedCandidates) !== canonicalJson([...reviewed.adoption_candidate_ids])
    || canonicalJson(orderedAmbiguous) !== canonicalJson([...reviewed.ambiguous_ids])) {
    return false;
  }
  for (const id of reviewed.authored_ids) {
    if (beforeSet.has(id) || afterManagedSet.has(id)) return false;
  }
  const journalScopeEntry: BoardCatalogEntry = {
    kind: journal.board_kind,
    id: journal.board_id,
    template_path: `generated/atlas/templates/${journal.board_kind}/${journal.board_id}.canvas`,
    working_path: journal.working_path,
    sha256: pending.target_template_sha256,
  };
  const rebuilt = finalizeReconciliationPlan({
    entry: journalScopeEntry,
    sidecar: expectedSidecar,
    sidecarSha256: journal.expected_sidecar_sha256,
    workingSha256: journal.expected_working_sha256,
    establishedIds: reviewed.established_ids,
    adoptionCandidateIds: reviewed.adoption_candidate_ids,
    ambiguousIds: reviewed.ambiguous_ids,
    authoredIds: reviewed.authored_ids,
    baseUncertainNodeIds: reviewed.established_ids.filter((id) => !id.startsWith('los-rel-')),
    approvedAdoptionIds: reviewed.approved_adoption_ids,
    isNodeId: (id) => !id.startsWith('los-rel-') && evidenceById.get(id)?.kind === 'node',
  });
  if (!rebuilt.ok) return false;
  return rebuilt.plan.reviewedIdentitySha256 === reviewed.reviewed_identity_sha256
    && canonicalJson([...rebuilt.plan.approvedAdoptionIds]) === canonicalJson([...reviewed.approved_adoption_ids])
    && canonicalJson([...rebuilt.plan.geometryUncertainIds]) === canonicalJson([...reviewed.geometry_uncertain_ids])
    && rebuilt.plan.settledSidecarText === settledSidecarText
    && rebuilt.plan.settledSidecarSha256 === journal.settled_sidecar_sha256;
}

export function parseSettlementJournal(
  text: string,
  entry: BoardCatalogEntry,
): BoardSettlementJournal | null {
  try {
    const raw = strictParseJson(text, {
      forbiddenNormalizedKeys: null,
      validateEnvelopeJson: false,
    }) as unknown;
    if (!isPlainRecord(raw)) return null;
    const keys = Object.keys(raw);
    if (keys.length !== JOURNAL_KEYS.size || !keys.every((k) => JOURNAL_KEYS.has(k))) return null;
    if (raw.schema_version !== 1 || raw.kind !== 'atlas-settlement-journal') return null;
    if (raw.board_kind !== entry.kind || raw.board_id !== entry.id) return null;
    if (raw.working_path !== entry.working_path || raw.sidecar_path !== sidecarPath(entry)) return null;
    if (typeof raw.settlement_id !== 'string' || !HEX64_RE.test(raw.settlement_id)) return null;
    if (raw.evidence_path !== settlementEvidencePath(entry, raw.settlement_id)) return null;
    if (
      raw.settlement_kind !== 'promote-after'
      && raw.settlement_kind !== 'rollback-before'
      && raw.settlement_kind !== 'reviewed-divergence'
    ) return null;
    if (raw.phase !== 'prepared' && raw.phase !== 'verified' && raw.phase !== 'reverted') return null;
    if (typeof raw.expected_working_sha256 !== 'string' || !HEX64_RE.test(raw.expected_working_sha256)) return null;
    if (typeof raw.expected_sidecar_sha256 !== 'string' || !HEX64_RE.test(raw.expected_sidecar_sha256)) return null;
    if (typeof raw.settled_sidecar_sha256 !== 'string' || !HEX64_RE.test(raw.settled_sidecar_sha256)) return null;
    return raw as unknown as BoardSettlementJournal;
  } catch {
    return null;
  }
}

export function parseSettlementEvidence(
  text: string,
  journal: BoardSettlementJournal,
): BoardSettlementEvidence | null {
  try {
    const raw = strictParseJson(text, {
      forbiddenNormalizedKeys: null,
      validateEnvelopeJson: false,
    }) as unknown;
    if (!isPlainRecord(raw)) return null;
    if (!Object.keys(raw).every((k) => EVIDENCE_KEYS.has(k))) return null;
    if (raw.schema_version !== 1 || raw.kind !== 'atlas-settlement-evidence') return null;
    if (raw.board_kind !== journal.board_kind || raw.board_id !== journal.board_id) return null;
    if (raw.working_path !== journal.working_path || raw.sidecar_path !== journal.sidecar_path) return null;
    if (raw.settlement_id !== journal.settlement_id || raw.settlement_kind !== journal.settlement_kind) return null;
    if (raw.expected_working_sha256 !== journal.expected_working_sha256) return null;
    if (raw.expected_sidecar_sha256 !== journal.expected_sidecar_sha256) return null;
    if (raw.settled_sidecar_sha256 !== journal.settled_sidecar_sha256) return null;
    if (typeof raw.expected_sidecar_text !== 'string'
        || sha256Hex(raw.expected_sidecar_text) !== journal.expected_sidecar_sha256) return null;
    const expectedSidecar = parseSidecar(raw.expected_sidecar_text);
    if (expectedSidecar === null) return null;
    if (typeof raw.settled_sidecar_text !== 'string'
        || sha256Hex(raw.settled_sidecar_text) !== journal.settled_sidecar_sha256
        || parseSidecar(raw.settled_sidecar_text) === null) return null;
    let reviewed: ReviewedReconciliationRecord | undefined;
    if (raw.reviewed_reconciliation !== undefined) {
      const parsedReviewed = parseReviewedReconciliationRecord(raw.reviewed_reconciliation);
      if (!parsedReviewed) return null;
      reviewed = parsedReviewed;
    }
    const intentPayload: Record<string, unknown> = {
      board_kind: raw.board_kind,
      board_id: raw.board_id,
      working_path: raw.working_path,
      sidecar_path: raw.sidecar_path,
      settlement_kind: raw.settlement_kind,
      expected_working_sha256: raw.expected_working_sha256,
      expected_sidecar_sha256: raw.expected_sidecar_sha256,
      settled_sidecar_sha256: raw.settled_sidecar_sha256,
      expected_sidecar_text: raw.expected_sidecar_text,
      settled_sidecar_text: raw.settled_sidecar_text,
    };
    if (raw.reviewed_reconciliation !== undefined) {
      intentPayload.reviewed_reconciliation = raw.reviewed_reconciliation;
    }
    if (sha256Hex(canonicalJson(intentPayload)) !== journal.settlement_id) return null;
    if (!verifyPersistedSettlementSemantics(journal, expectedSidecar, raw.settled_sidecar_text, reviewed)) {
      return null;
    }
    return raw as unknown as BoardSettlementEvidence;
  } catch {
    return null;
  }
}

function buildSettlementIntent(args: {
  entry: BoardCatalogEntry;
  settlementKind: SettlementKind;
  expectedWorkingSha256: string;
  expectedSidecarText: string;
  settledSidecarText: string;
  reviewedReconciliation?: ReviewedReconciliationRecord;
}): {
  settlementId: string;
  evidencePath: string;
  evidenceText: string;
  preparedJournal: BoardSettlementJournal;
  preparedJournalText: string;
} {
  const expectedSidecarSha256 = sha256Hex(args.expectedSidecarText);
  const settledSidecarSha256 = sha256Hex(args.settledSidecarText);
  const intentPayload: Record<string, unknown> = {
    board_kind: args.entry.kind,
    board_id: args.entry.id,
    working_path: args.entry.working_path,
    sidecar_path: sidecarPath(args.entry),
    settlement_kind: args.settlementKind,
    expected_working_sha256: args.expectedWorkingSha256,
    expected_sidecar_sha256: expectedSidecarSha256,
    settled_sidecar_sha256: settledSidecarSha256,
    expected_sidecar_text: args.expectedSidecarText,
    settled_sidecar_text: args.settledSidecarText,
  };
  if (args.reviewedReconciliation !== undefined) {
    intentPayload.reviewed_reconciliation = args.reviewedReconciliation;
  }
  const settlementId = sha256Hex(canonicalJson(intentPayload));
  const evidencePath = settlementEvidencePath(args.entry, settlementId);
  const evidenceRecord: BoardSettlementEvidence = {
    schema_version: 1,
    kind: 'atlas-settlement-evidence',
    board_kind: args.entry.kind,
    board_id: args.entry.id,
    working_path: args.entry.working_path,
    sidecar_path: sidecarPath(args.entry),
    settlement_id: settlementId,
    settlement_kind: args.settlementKind,
    expected_working_sha256: args.expectedWorkingSha256,
    expected_sidecar_sha256: expectedSidecarSha256,
    settled_sidecar_sha256: settledSidecarSha256,
    expected_sidecar_text: args.expectedSidecarText,
    settled_sidecar_text: args.settledSidecarText,
    ...(args.reviewedReconciliation ? { reviewed_reconciliation: args.reviewedReconciliation } : {}),
  };
  const preparedJournal: BoardSettlementJournal = {
    schema_version: 1,
    kind: 'atlas-settlement-journal',
    board_kind: args.entry.kind,
    board_id: args.entry.id,
    working_path: args.entry.working_path,
    sidecar_path: sidecarPath(args.entry),
    evidence_path: evidencePath,
    settlement_id: settlementId,
    settlement_kind: args.settlementKind,
    phase: 'prepared',
    expected_working_sha256: args.expectedWorkingSha256,
    expected_sidecar_sha256: expectedSidecarSha256,
    settled_sidecar_sha256: settledSidecarSha256,
  };
  return {
    settlementId,
    evidencePath,
    evidenceText: JSON.stringify(evidenceRecord) + '\n',
    preparedJournal,
    preparedJournalText: JSON.stringify(preparedJournal) + '\n',
  };
}

function finalizeReconciliationPlan(args: {
  entry: BoardCatalogEntry;
  sidecar: BoardSidecar;
  sidecarSha256: string;
  workingSha256: string;
  establishedIds: readonly string[];
  adoptionCandidateIds: readonly string[];
  ambiguousIds: readonly string[];
  authoredIds: readonly string[];
  baseUncertainNodeIds: readonly string[];
  approvedAdoptionIds: readonly string[];
  isNodeId: (id: string) => boolean;
}): { ok: true; plan: BoardReconciliationPlan } | BoardFailure {
  const pending = args.sidecar.pending_refresh;
  if (!pending) {
    return { ok: false, reason: 'There is no interrupted board refresh to reconcile.' };
  }
  const candidateSet = new Set(args.adoptionCandidateIds);
  const seenApproved = new Set<string>();
  for (const id of args.approvedAdoptionIds) {
    if (typeof id !== 'string' || !candidateSet.has(id) || seenApproved.has(id)) {
      return {
        ok: false,
        reason: `Reconciliation approval contains unverified, ambiguous, or duplicate object id: ${String(id)}.`,
      };
    }
    seenApproved.add(id);
  }
  const approvedAdoptionIds = [...seenApproved].sort();
  // Owner decision A3: surviving established ids plus explicitly approved
  // adoption ids. Absent old ids are excluded and unapproved reserved objects
  // never enter managed ownership.
  const targetManagedIds = [...new Set([...args.establishedIds, ...approvedAdoptionIds])];
  const approvedNodeIds = approvedAdoptionIds.filter((id) => args.isNodeId(id));

  // Conservative mixed-generation policy (A03 + Amendment 05):
  // pre-existing surviving managed nodes retain uncertain geometry status and
  // never receive target_template geometry globally. Only newly adopted nodes
  // with verified geometry outside pending.after_geometry_uncertain_ids carry
  // template geometry when explicitly approved.
  const pendingUncertain = new Set(pending.after_geometry_uncertain_ids ?? []);
  const geometryUncertainIds = [...new Set([
    ...(args.sidecar.geometry_uncertain_ids ?? []).filter((id) => targetManagedIds.includes(id)),
    ...args.baseUncertainNodeIds,
    ...approvedNodeIds.filter((id) => pendingUncertain.has(id)),
  ])].sort();
  const uncertainSet = new Set(geometryUncertainIds);

  let settledGeometry: Record<string, NodeGeometry> | undefined;
  if (approvedNodeIds.length > 0 && pending.after_template_geometry) {
    const picked = Object.fromEntries(
      approvedNodeIds
        .filter((id) => !uncertainSet.has(id) && pending.after_template_geometry![id] !== undefined)
        .map((id) => [id, pending.after_template_geometry![id]!]),
    );
    if (Object.keys(picked).length > 0) settledGeometry = picked;
  }

  const targetTemplateSha256 = approvedAdoptionIds.length > 0
    ? pending.target_template_sha256
    : args.sidecar.template_sha256;
  const settledSidecar = sidecarFor(
    targetTemplateSha256,
    targetManagedIds,
    settledGeometry,
    undefined,
    geometryUncertainIds,
  );
  const settledSidecarText = JSON.stringify(settledSidecar) + '\n';
  const settledSidecarSha256 = sha256Hex(settledSidecarText);
  const reviewedIdentitySha256 = sha256Hex(canonicalJson({
    boardKind: args.entry.kind,
    boardId: args.entry.id,
    workingPath: args.entry.working_path,
    sidecarPath: sidecarPath(args.entry),
    workingSha256: args.workingSha256,
    sidecarSha256: args.sidecarSha256,
    establishedIds: args.establishedIds,
    adoptionCandidateIds: args.adoptionCandidateIds,
    approvedAdoptionIds,
    ambiguousIds: args.ambiguousIds,
    authoredIds: args.authoredIds,
    geometryUncertainIds,
    targetManagedIds,
    targetTemplateSha256,
    proposedSidecarSha256: settledSidecarSha256,
  }));
  return {
    ok: true,
    plan: {
      establishedIds: args.establishedIds,
      adoptionCandidateIds: args.adoptionCandidateIds,
      approvedAdoptionIds,
      ambiguousIds: args.ambiguousIds,
      authoredIds: args.authoredIds,
      geometryUncertainIds,
      targetTemplateSha256,
      targetManagedIds,
      settledSidecar,
      settledSidecarText,
      settledSidecarSha256,
      reviewedIdentitySha256,
    },
  };
}

function buildReconciliationPlanFromValidated(args: {
  entry: BoardCatalogEntry;
  sidecar: BoardSidecar;
  sidecarSha256: string;
  workingBoard: CanvasData;
  workingSha256: string;
  approvedAdoptionIds: readonly string[];
}): { ok: true; plan: BoardReconciliationPlan } | BoardFailure {
  const pending = args.sidecar.pending_refresh;
  if (!pending) {
    return { ok: false, reason: 'There is no interrupted board refresh to reconcile.' };
  }
  const identityCheck = validateCanvasObjectIdentities(args.workingBoard);
  if (!identityCheck.ok) {
    return { ok: false, reason: identityCheck.reason };
  }
  const workingNodeById = new Map<string, Record<string, unknown>>();
  for (const node of args.workingBoard.nodes ?? []) {
    workingNodeById.set(String(node.id), node as Record<string, unknown>);
  }
  const workingEdgeById = new Map<string, Record<string, unknown>>();
  for (const edge of args.workingBoard.edges ?? []) {
    workingEdgeById.set(String(edge.id), edge as Record<string, unknown>);
  }
  const presentIds = new Set([...identityCheck.nodeIds, ...identityCheck.edgeIds]);
  const beforeIds = new Set(args.sidecar.managed_ids);
  const afterManagedSet = new Set(pending.after_managed_ids);

  const evidenceById = new Map<string, NonNullable<typeof pending.object_evidence>[number]>();
  for (const row of pending.object_evidence ?? []) {
    if (evidenceById.has(row.id) || !afterManagedSet.has(row.id) || !row.afterSha256) {
      return { ok: false, reason: 'Pending refresh object evidence violates uniqueness or scope invariants.' };
    }
    evidenceById.set(row.id, row);
  }

  const adoptionCandidateIds: string[] = [];
  const ambiguousIds: string[] = [];
  for (const id of pending.after_managed_ids) {
    if (beforeIds.has(id) || !presentIds.has(id)) continue;
    const wNode = workingNodeById.get(id);
    const wEdge = workingEdgeById.get(id);
    const evidence = evidenceById.get(id);
    const actualObject = wNode ?? wEdge;
    const actualKind = wNode ? 'node' : 'edge';
    if (evidence?.afterSha256 && evidence.kind === actualKind && actualObject
        && boardObjectSha256(actualObject) === evidence.afterSha256) {
      adoptionCandidateIds.push(id);
    } else {
      ambiguousIds.push(id);
    }
  }
  const establishedIds = args.sidecar.managed_ids.filter((id) => presentIds.has(id));
  const authoredIds = [...presentIds].filter((id) => !beforeIds.has(id) && !afterManagedSet.has(id));
  const survivingPreExistingNodes = args.sidecar.managed_ids.filter((id) => workingNodeById.has(id));
  return finalizeReconciliationPlan({
    entry: args.entry,
    sidecar: args.sidecar,
    sidecarSha256: args.sidecarSha256,
    workingSha256: args.workingSha256,
    establishedIds,
    adoptionCandidateIds,
    ambiguousIds,
    authoredIds,
    baseUncertainNodeIds: survivingPreExistingNodes,
    approvedAdoptionIds: args.approvedAdoptionIds,
    isNodeId: (id) => workingNodeById.has(id),
  });
}

/**
 * The only permitted settled ownership for a given board state is derived here
 * independently of the caller: promote-after / rollback-before from the pending
 * record itself, reviewed-divergence by re-running the reviewed plan from the
 * actual working bytes and the recorded approval ids. A caller-supplied
 * transition that does not reproduce these bytes is refused.
 */
function rederiveSettledSidecarText(args: {
  entry: BoardCatalogEntry;
  sidecar: BoardSidecar;
  sidecarText: string;
  workingText: string;
  workingSha256: string;
  settlementKind: SettlementKind;
  reviewedReconciliation?: ReviewedReconciliationRecord | undefined;
}): string | null {
  if (!args.sidecar.pending_refresh) return null;
  if (args.settlementKind === 'promote-after' || args.settlementKind === 'rollback-before') {
    const resolved = resolveSidecarState(args.sidecar, args.workingSha256);
    if (!resolved.ok) return null;
    if (args.settlementKind === 'promote-after' && resolved.state !== 'promoted-after') return null;
    if (args.settlementKind === 'rollback-before' && resolved.state !== 'rolled-back-before') return null;
    return JSON.stringify(resolved.settledSidecar) + '\n';
  }
  const reviewed = args.reviewedReconciliation;
  if (!reviewed) return null;
  const board = parseBoard(args.workingText);
  if (!board) return null;
  const rebuilt = buildReconciliationPlanFromValidated({
    entry: args.entry,
    sidecar: args.sidecar,
    sidecarSha256: sha256Hex(args.sidecarText),
    workingBoard: board,
    workingSha256: args.workingSha256,
    approvedAdoptionIds: reviewed.approved_adoption_ids,
  });
  if (!rebuilt.ok) return null;
  const plan = rebuilt.plan;
  const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
    canonicalJson([...a]) === canonicalJson([...b]);
  if (reviewed.reviewed_identity_sha256 !== plan.reviewedIdentitySha256
    || !sameIds(reviewed.established_ids, plan.establishedIds)
    || !sameIds(reviewed.adoption_candidate_ids, plan.adoptionCandidateIds)
    || !sameIds(reviewed.approved_adoption_ids, plan.approvedAdoptionIds)
    || !sameIds(reviewed.ambiguous_ids, plan.ambiguousIds)
    || !sameIds(reviewed.authored_ids, plan.authoredIds)
    || !sameIds(reviewed.geometry_uncertain_ids, plan.geometryUncertainIds)) {
    return null;
  }
  return plan.settledSidecarText;
}

type TerminalDriftCause = 'journal' | 'working' | 'ownership' | 'evidence';

/**
 * A resting ownership record matches the journal's completed base either
 * byte-exactly, or as the same settled record carrying a newer pending
 * refresh (a legitimate post-settlement edit cycle).
 */
function sidecarMatchesCompletedOrStagedBase(
  currentSidecarText: string,
  restingSha: string,
  restingText: string,
): boolean {
  if (sha256Hex(currentSidecarText) === restingSha) return true;
  const restingSidecar = parseSidecar(restingText);
  const currentSidecar = parseSidecar(currentSidecarText);
  if (!restingSidecar || !currentSidecar || restingSidecar.pending_refresh || !currentSidecar.pending_refresh) {
    return false;
  }
  const strippedCurrent = sidecarFor(
    currentSidecar.template_sha256,
    currentSidecar.managed_ids,
    currentSidecar.template_geometry,
    undefined,
    currentSidecar.geometry_uncertain_ids,
  );
  return canonicalJson(strippedCurrent) === canonicalJson(restingSidecar);
}

export class BoardController {
  private lane: Promise<unknown> = Promise.resolve();

  constructor(private readonly port: BoardVaultPort) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lane.then(task, task);
    this.lane = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Inspect persisted settlement journal & evidence strictly without filesystem writes (Amendment 03). */
  inspectBoardRecovery(entry: BoardCatalogEntry): Promise<BoardRecoveryInspection> {
    return this.enqueue(() => this.inspectBoardRecoveryNow(entry));
  }

  /** Execute crash recovery described by the persisted settlement journal (Amendment 02). */
  recoverBoardSettlement(
    entry: BoardCatalogEntry,
  ): Promise<{ ok: true; recovered: boolean } | BoardFailure> {
    return this.enqueue(() => this.recoverBoardSettlementNow(entry));
  }

  private async inspectBoardRecoveryNow(entry: BoardCatalogEntry): Promise<BoardRecoveryInspection> {
    if (!validPaths(entry)) {
      return {
        kind: 'refused',
        reason: 'Board paths do not match the selected scope.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const journalPath = settlementJournalPath(entry);
    const journalText = await this.port.read(journalPath);
    if (journalText === null) return { kind: 'none' };

    const journal = parseSettlementJournal(journalText, entry);
    if (!journal) {
      return {
        kind: 'refused',
        reason: 'Active Atlas settlement journal is malformed or invalid. Inspect recovery state before continuing.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const [evidenceText, sidecarText, workingText] = await Promise.all([
      this.port.read(journal.evidence_path),
      this.port.read(sidecarPath(entry)),
      this.port.read(entry.working_path),
    ]);
    const evidence = evidenceText === null ? null : parseSettlementEvidence(evidenceText, journal);
    if (!evidence) {
      return {
        kind: 'refused',
        reason: 'Active Atlas settlement journal references missing or invalid recovery evidence.',
        reasonCode: 'active-settlement-journal',
      };
    }
    if (sidecarText === null) {
      return {
        kind: 'refused',
        reason: 'Board ownership record is missing while a settlement journal exists.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const sidecarSha = sha256Hex(sidecarText);
    if (journal.phase === 'verified') {
      if (!sidecarMatchesCompletedOrStagedBase(sidecarText, journal.settled_sidecar_sha256, evidence.settled_sidecar_text)) {
        return {
          kind: 'refused',
          reason: 'Board ownership no longer matches the verified settlement journal.',
          reasonCode: 'active-settlement-journal',
        };
      }
      return { kind: 'completed-journal', phase: 'verified', journal, journalText };
    }
    if (journal.phase === 'reverted') {
      if (!sidecarMatchesCompletedOrStagedBase(sidecarText, journal.expected_sidecar_sha256, evidence.expected_sidecar_text)) {
        return {
          kind: 'refused',
          reason: 'Board ownership no longer matches the reverted settlement journal.',
          reasonCode: 'active-settlement-journal',
        };
      }
      return { kind: 'completed-journal', phase: 'reverted', journal, journalText };
    }

    if (workingText === null) {
      return {
        kind: 'refused',
        reason: 'Working board is missing while an active settlement journal is prepared.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const workingSha = sha256Hex(workingText);
    if (workingSha === journal.expected_working_sha256) {
      const expectedSidecar = parseSidecar(evidence.expected_sidecar_text);
      const rederived = expectedSidecar === null ? null : rederiveSettledSidecarText({
        entry,
        sidecar: expectedSidecar,
        sidecarText: evidence.expected_sidecar_text,
        workingText,
        workingSha256: workingSha,
        settlementKind: journal.settlement_kind,
        reviewedReconciliation: evidence.reviewed_reconciliation,
      });
      if (rederived === null || rederived !== evidence.settled_sidecar_text) {
        return {
          kind: 'refused',
          reason: 'Active Atlas settlement journal claims an ownership transition that is not authorized by the board and pending refresh evidence.',
          reasonCode: 'active-settlement-journal',
        };
      }
    }
    if (workingSha === journal.expected_working_sha256 && sidecarSha === journal.settled_sidecar_sha256) {
      return { kind: 'needs-recovery', action: 'finalize-verified', journal, journalText, evidence };
    }
    if (workingSha === journal.expected_working_sha256 && sidecarSha === journal.expected_sidecar_sha256) {
      return { kind: 'needs-recovery', action: 'complete-prepared', journal, journalText, evidence };
    }
    if (workingSha !== journal.expected_working_sha256 && sidecarSha === journal.settled_sidecar_sha256) {
      return { kind: 'needs-recovery', action: 'rollback-sidecar', journal, journalText, evidence };
    }
    if (workingSha !== journal.expected_working_sha256 && sidecarSha === journal.expected_sidecar_sha256) {
      return { kind: 'needs-recovery', action: 'mark-reverted', journal, journalText, evidence };
    }
    return {
      kind: 'refused',
      reason: 'Active Atlas settlement journal conflicts with current board ownership state.',
      reasonCode: 'active-settlement-journal',
    };
  }

  /**
   * Journal CAS outcome. Only `published: true` (or bytes that cannot be read
   * back) is post-publication uncertainty; a plain refusal is a safe
   * pre-publication abort and a thrown non-publication error is a plain failure.
   */
  private async transitionJournalOutcome(
    journalPath: string,
    expectedText: string | null,
    journal: BoardSettlementJournal,
    phase: SettlementPhase,
    beforeCommit?: () => Promise<boolean>,
  ): Promise<
    | { kind: 'published'; nextText: string }
    | { kind: 'refused' }
    | { kind: 'uncertain'; nextText: string }
    | { kind: 'failed' }
  > {
    const nextText = JSON.stringify({ ...journal, phase }) + '\n';
    try {
      const replaced = await this.port.replaceRecoveryJournal(
        journalPath,
        expectedText,
        nextText,
        beforeCommit !== undefined ? { beforeCommit } : undefined,
      );
      if (!replaced) return { kind: 'refused' };
    } catch (error: unknown) {
      if ((error as { published?: unknown }).published === true) {
        return { kind: 'uncertain', nextText };
      }
      return { kind: 'failed' };
    }
    const persisted = await this.port.read(journalPath).catch(() => null);
    if (persisted !== nextText) return { kind: 'uncertain', nextText };
    return { kind: 'published', nextText };
  }

  private durabilityUnavailable(reason: string): BoardFailure {
    return { ok: false, reason, reasonCode: 'recovery-durability-unavailable' };
  }

  /**
   * Conditional replacement through the durable ownership boundary. A
   * post-publication failure is uncertainty, never a rollback claim.
   */
  private async replaceOwnershipDurably(
    statePath: string,
    expectedText: string | null,
    nextText: string,
  ): Promise<{ ok: true; replaced: boolean } | { ok: false; failure: BoardFailure }> {
    try {
      return {
        ok: true,
        replaced: await this.port.replaceOwnershipSidecar(statePath, expectedText, nextText),
      };
    } catch (error: unknown) {
      if ((error as { published?: unknown }).published === true) {
        return {
          ok: false,
          failure: this.durabilityUnavailable(
            'Board ownership may have been published, but its durability could not be confirmed. Inspect the board and ownership record before continuing.',
          ),
        };
      }
      throw error;
    }
  }

  private terminalDriftFailure(
    cause: TerminalDriftCause,
    targetPhase: 'verified' | 'reverted',
  ): BoardFailure {
    if (cause === 'journal') {
      return {
        ok: false,
        reason: 'Active settlement journal changed before its terminal transition; state remains active for recovery.',
        reasonCode: 'active-settlement-journal',
      };
    }
    if (cause === 'evidence') {
      return {
        ok: false,
        reason: 'Settlement evidence changed before the terminal transition; refusing to finalize from unverified evidence.',
        reasonCode: 'active-settlement-journal',
      };
    }
    if (cause === 'ownership') {
      return {
        ok: false,
        reason: 'Board ownership changed before the terminal transition; refusing to overwrite an unexpected ownership state.',
        reasonCode: 'active-settlement-journal',
      };
    }
    return {
      ok: false,
      reason: targetPhase === 'verified'
        ? 'Working board changed before the settlement journal could be finalized; the journal remains prepared for recovery.'
        : 'Working board no longer matches the diverged state recorded for this settlement; the journal remains prepared for recovery.',
      reasonCode: 'active-settlement-journal',
    };
  }

  /**
   * Central terminal observation and transition (A02a, residual A01b).
   *
   * Re-verifies journal identity, immutable evidence, the exact ownership bytes
   * and the required working digest, establishes durability, re-observes after
   * every durability await, then publishes the terminal journal phase and
   * re-observes the persisted result.
   *
   * `verified` requires the working board to still match
   * `expected_working_sha256` and the settled ownership text; `reverted`
   * requires a diverged working board and the expected ownership text, with an
   * optional conditional ownership restore first (`rollback-sidecar`).
   */
  private async finalizeTerminalTransition(args: {
    entry: BoardCatalogEntry;
    journal: BoardSettlementJournal;
    journalText: string;
    targetPhase: 'verified' | 'reverted';
    restoreOwnership?: { fromText: string; toText: string };
    allowUnchangedWorkingForAbort?: boolean;
  }): Promise<
    | { ok: true }
    | { ok: false; kind: 'refused' | 'uncertain' | 'failed'; cause: TerminalDriftCause | 'durability'; failure: BoardFailure }
  > {
    const journalPath = settlementJournalPath(args.entry);
    const statePath = sidecarPath(args.entry);
    type TerminalObservation = {
      sidecarText: string | null;
      workingText: string | null;
      evidenceText: string | null;
      journalText: string | null;
    };
    const refuse = (
      cause: TerminalDriftCause,
    ): { ok: false; kind: 'refused'; cause: TerminalDriftCause; failure: BoardFailure } => ({
      ok: false, kind: 'refused', cause, failure: this.terminalDriftFailure(cause, args.targetPhase),
    });

    const evidenceText = await this.port.read(args.journal.evidence_path).catch(() => null);
    if (evidenceText === null) return refuse('evidence');
    const evidence = parseSettlementEvidence(evidenceText, args.journal);
    if (!evidence) return refuse('evidence');
    const expectedSidecarText = args.targetPhase === 'verified'
      ? evidence.settled_sidecar_text
      : evidence.expected_sidecar_text;

    if (await this.port.read(journalPath).catch(() => null) !== args.journalText) {
      return refuse('journal');
    }

    if (args.restoreOwnership) {
      const restored = await this.replaceOwnershipDurably(
        statePath, args.restoreOwnership.fromText, args.restoreOwnership.toText);
      if (!restored.ok) {
        return { ok: false, kind: 'uncertain', cause: 'ownership', failure: restored.failure };
      }
      if (!restored.replaced) return refuse('ownership');
    }

    const observe = async (): Promise<TerminalObservation> => ({
      sidecarText: await this.port.read(statePath).catch(() => null),
      workingText: await this.port.read(args.entry.working_path).catch(() => null),
      evidenceText: await this.port.read(args.journal.evidence_path).catch(() => null),
      journalText: await this.port.read(journalPath).catch(() => null),
    });
    const drift = (seen: TerminalObservation): TerminalDriftCause | null => {
      if (seen.journalText !== args.journalText) return 'journal';
      if (seen.evidenceText !== evidenceText) return 'evidence';
      if (seen.sidecarText !== expectedSidecarText) return 'ownership';
      if (seen.workingText === null) return 'working';
      const workingSha = sha256Hex(seen.workingText);
      if (args.targetPhase === 'verified') {
        if (workingSha !== args.journal.expected_working_sha256) return 'working';
      } else if (!args.allowUnchangedWorkingForAbort && workingSha === args.journal.expected_working_sha256) {
        return 'working';
      }
      if (args.targetPhase === 'verified') {
        const expectedSidecar = parseSidecar(evidence.expected_sidecar_text);
        const rederived = expectedSidecar === null ? null : rederiveSettledSidecarText({
          entry: args.entry,
          sidecar: expectedSidecar,
          sidecarText: evidence.expected_sidecar_text,
          workingText: seen.workingText,
          workingSha256: workingSha,
          settlementKind: args.journal.settlement_kind,
          reviewedReconciliation: evidence.reviewed_reconciliation,
        });
        if (rederived === null || rederived !== evidence.settled_sidecar_text) {
          return 'evidence';
        }
      }
      return null;
    };

    const initial = drift(await observe());
    if (initial) return refuse(initial);

    try {
      await this.port.ensureRecoveryArtifactsDurable([
        { path: statePath, expectedText: expectedSidecarText },
        { path: args.journal.evidence_path, expectedText: evidenceText },
      ]);
    } catch {
      return {
        ok: false, kind: 'failed', cause: 'durability',
        failure: this.durabilityUnavailable(
          'Board ownership and settlement evidence could not be durably revalidated; the settlement journal remains prepared.'),
      };
    }

    // Durability awaits yield to cooperative writers: re-observe before starting
    // terminal publication, and evaluate `beforeCommit` immediately before the
    // atomic `rename(2)` commit point inside `replaceRecoveryJournal`.
    // Cooperative-writer commit boundary: any divergence observed before `rename(2)`
    // aborts terminal publication leaving `'prepared'`; any edit landing after
    // `rename(2)` commits is post-settlement user editing and is preserved.
    const late = drift(await observe());
    if (late) return refuse(late);

    let preCommitDrift: TerminalDriftCause | null = null;
    const outcome = await this.transitionJournalOutcome(
      journalPath,
      args.journalText,
      args.journal,
      args.targetPhase,
      async () => {
        preCommitDrift = drift(await observe());
        return preCommitDrift === null;
      },
    );
    if (outcome.kind === 'refused') return refuse(preCommitDrift ?? 'journal');
    if (outcome.kind === 'failed') {
      return {
        ok: false, kind: 'failed', cause: 'journal',
        failure: {
          ok: false,
          reason: 'Active settlement journal could not be written; state remains active for recovery.',
          reasonCode: 'active-settlement-journal',
        },
      };
    }
    if (outcome.kind === 'uncertain') {
      return await this.settleUncertainTerminalPublication(
        journalPath, statePath, outcome.nextText, args.journal, expectedSidecarText, evidenceText);
    }

    const post = await observe();
    if (post.journalText !== outcome.nextText) {
      return {
        ok: false, kind: 'uncertain', cause: 'journal',
        failure: this.durabilityUnavailable(
          'The settlement journal was advanced, but its persisted state could not be verified. Inspect recovery state before continuing.'),
      };
    }
    if (post.evidenceText !== evidenceText) {
      return {
        ok: false, kind: 'uncertain', cause: 'evidence',
        failure: {
          ok: false,
          reason: 'Settlement evidence changed after the journal was finalized; inspect the immutable evidence before continuing.',
          reasonCode: 'active-settlement-journal',
        },
      };
    }
    if (post.sidecarText !== expectedSidecarText) {
      return {
        ok: false, kind: 'uncertain', cause: 'ownership',
        failure: {
          ok: false,
          reason: 'Board ownership changed while the settlement journal was being finalized; the journal is terminal and the ownership record must be inspected.',
          reasonCode: 'active-settlement-journal',
        },
      };
    }
    return { ok: true };
  }

  /**
   * Post-publication uncertainty: the journal bytes may already be the terminal
   * text but their durability was not confirmed. Re-establish durability for the
   * exact journal/ownership/evidence bytes; never claim success on a third state.
   */
  private async settleUncertainTerminalPublication(
    journalPath: string,
    statePath: string,
    nextText: string,
    journal: BoardSettlementJournal,
    expectedSidecarText: string,
    evidenceText: string,
  ): Promise<
    { ok: true } | { ok: false; kind: 'uncertain'; cause: TerminalDriftCause; failure: BoardFailure }
  > {
    const persisted = await this.port.read(journalPath).catch(() => null);
    if (persisted !== nextText) {
      return {
        ok: false, kind: 'uncertain', cause: 'journal',
        failure: this.durabilityUnavailable(
          'The settlement journal may have advanced, but its persisted bytes could not be verified. Inspect recovery state before continuing.'),
      };
    }
    try {
      await this.port.ensureRecoveryArtifactsDurable([
        { path: journalPath, expectedText: nextText },
        { path: statePath, expectedText: expectedSidecarText },
        { path: journal.evidence_path, expectedText: evidenceText },
      ]);
    } catch {
      return {
        ok: false, kind: 'uncertain', cause: 'journal',
        failure: this.durabilityUnavailable(
          'The settlement journal was published, but its durability could not be confirmed. Inspect the board and recovery state before continuing.'),
      };
    }
    const sidecarAfter = await this.port.read(statePath).catch(() => null);
    if (sidecarAfter !== expectedSidecarText) {
      return {
        ok: false, kind: 'uncertain', cause: 'ownership',
        failure: {
          ok: false,
          reason: 'Board ownership changed while the settlement journal was finalized; inspect the board and ownership record.',
          reasonCode: 'active-settlement-journal',
        },
      };
    }
    return { ok: true };
  }

  /**
   * A completed journal is only reported clean after its exact terminal bytes,
   * the immutable evidence and the resting ownership record are re-read and made
   * durable, so an uncertain terminal publication cannot silently pass.
   */
  private async revalidateCompletedJournalNow(
    entry: BoardCatalogEntry,
    journal: BoardSettlementJournal,
    journalText: string,
  ): Promise<{ ok: true } | BoardFailure> {
    const sidecarText = await this.port.read(sidecarPath(entry)).catch(() => null);
    const evidenceText = await this.port.read(journal.evidence_path).catch(() => null);
    if (sidecarText === null || evidenceText === null) {
      return {
        ok: false,
        reason: 'Completed settlement artifacts are missing; inspect recovery state before continuing.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const evidence = parseSettlementEvidence(evidenceText, journal);
    const restingText = journal.phase === 'verified'
      ? evidence?.settled_sidecar_text
      : evidence?.expected_sidecar_text;
    const restingSha = journal.phase === 'verified'
      ? journal.settled_sidecar_sha256
      : journal.expected_sidecar_sha256;
    if (!evidence || restingText === undefined
        || !sidecarMatchesCompletedOrStagedBase(sidecarText, restingSha, restingText)) {
      return {
        ok: false,
        reason: 'Board ownership no longer matches the completed settlement journal.',
        reasonCode: 'active-settlement-journal',
      };
    }
    try {
      await this.port.ensureRecoveryArtifactsDurable([
        { path: settlementJournalPath(entry), expectedText: journalText },
        { path: sidecarPath(entry), expectedText: sidecarText },
        { path: journal.evidence_path, expectedText: evidenceText },
      ]);
    } catch {
      return this.durabilityUnavailable(
        'Completed settlement artifacts could not be durably revalidated; inspect recovery state before continuing.');
    }
    return { ok: true };
  }

  private async recoverBoardSettlementNow(
    entry: BoardCatalogEntry,
  ): Promise<{ ok: true; recovered: boolean } | BoardFailure> {
    const inspection = await this.inspectBoardRecoveryNow(entry);
    if (inspection.kind === 'none') return { ok: true, recovered: false };
    if (inspection.kind === 'completed-journal') {
      // A terminal journal may itself be the result of an uncertain publication:
      // re-establish durability of the exact bytes before reporting clean state.
      const durable = await this.revalidateCompletedJournalNow(
        entry, inspection.journal, inspection.journalText);
      if (!durable.ok) return durable;
      return { ok: true, recovered: false };
    }
    if (inspection.kind === 'refused') {
      return { ok: false, reason: inspection.reason, reasonCode: inspection.reasonCode };
    }
    const { journal, journalText, evidence, action } = inspection;
    const statePath = sidecarPath(entry);

    if (action === 'finalize-verified') {
      const finalized = await this.finalizeTerminalTransition({
        entry, journal, journalText, targetPhase: 'verified',
      });
      if (!finalized.ok) return finalized.failure;
      return { ok: true, recovered: true };
    }

    if (action === 'mark-reverted') {
      const reverted = await this.finalizeTerminalTransition({
        entry, journal, journalText, targetPhase: 'reverted',
      });
      if (!reverted.ok) return reverted.failure;
      return { ok: true, recovered: true };
    }

    if (action === 'rollback-sidecar') {
      // Conditional ownership restore first; a third ownership state is never
      // overwritten, and a post-publication durability error is uncertainty.
      const reverted = await this.finalizeTerminalTransition({
        entry, journal, journalText, targetPhase: 'reverted',
        restoreOwnership: {
          fromText: evidence.settled_sidecar_text,
          toText: evidence.expected_sidecar_text,
        },
      });
      if (!reverted.ok) return reverted.failure;
      return { ok: true, recovered: true };
    }

    // action === 'complete-prepared': promote ownership, then finalize the
    // journal through the same shared terminal boundary. A late working-board
    // divergence before publication restores the expected ownership record and
    // marks the settlement reverted when that restore is safe.
    const settled = await this.replaceOwnershipDurably(
      statePath, evidence.expected_sidecar_text, evidence.settled_sidecar_text);
    if (!settled.ok) return settled.failure;
    if (!settled.replaced) {
      return {
        ok: false,
        reason: 'Could not complete prepared settlement against board ownership; settlement journal remains active.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const finalized = await this.finalizeTerminalTransition({
      entry, journal, journalText, targetPhase: 'verified',
    });
    if (finalized.ok) return { ok: true, recovered: true };
    if (finalized.kind === 'refused' && (finalized.cause === 'working' || finalized.cause === 'ownership')) {
      const reverted = await this.finalizeTerminalTransition({
        entry, journal, journalText, targetPhase: 'reverted',
        restoreOwnership: {
          fromText: evidence.settled_sidecar_text,
          toText: evidence.expected_sidecar_text,
        },
      });
      if (reverted.ok) {
        return {
          ok: false,
          reason: 'Board changed during prepared settlement recovery. Inspect the board before opening.',
          reasonCode: 'active-settlement-journal',
        };
      }
      return reverted.failure;
    }
    return finalized.failure;
  }

  openBoard(entry: BoardCatalogEntry, templateText: string | null): Promise<BoardResult> {
    return this.enqueue(() => this.openBoardNow(entry, templateText));
  }

  /** Whether his working copy was drawn from an older template; false when he has none. */
  async isOld(entry: BoardCatalogEntry): Promise<boolean> {
    if (!validPaths(entry) || await this.port.read(entry.working_path) === null) return false;
    const text = await this.port.read(sidecarPath(entry));
    const sidecar = text === null ? null : parseSidecar(text);
    return sidecar !== null && sidecar.template_sha256 !== entry.sha256;
  }

  previewRefresh(entry: BoardCatalogEntry): Promise<BoardRefreshPreview | BoardFailure> {
    return this.enqueue(async () => {
      if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
      if (await this.port.managedCanvasOpen()) {
        return { ok: false, reason: 'Close all managed Atlas boards before refreshing, and leave the Atlas pane open.' };
      }
      const recovery = await this.inspectBoardRecoveryNow(entry);
      if (recovery.kind === 'refused') {
        return { ok: false, reason: recovery.reason, reasonCode: recovery.reasonCode };
      }
      if (recovery.kind === 'needs-recovery') {
        return {
          ok: false,
          reason: 'An interrupted board settlement needs recovery before refreshing. Reopen the board first.',
          reasonCode: 'active-settlement-journal',
        };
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
      const merge = mergeBoards(
        effective.managed_ids,
        working,
        template,
        effective.template_geometry,
        effective.geometry_uncertain_ids ?? [],
      );
      if (!merge.ok) return { ok: false, reason: merge.reason };
      const changes = formatPreviewChanges(
        effective.managed_ids, merge.managedIds, working, merge.canvas, merge.migrations,
        merge.layoutConflicts,
      );
      return {
        ok: true,
        workingText,
        templateText,
        ownershipText,
        changes,
        uncertainGeometryIds: merge.uncertainGeometryIds,
      };
    });
  }

  refreshBoard(
    entry: BoardCatalogEntry, templateText: string | null, previewText: string, ownershipText?: string,
  ): Promise<BoardResult> {
    return this.enqueue(() => this.refreshBoardNow(entry, templateText, previewText, ownershipText));
  }

  /** Compute a candidate-approved reconciliation proposal bound to this preview without mutating disk. */
  prepareReconciliationProposal(
    preview: BoardReconciliationPreview,
    decision: ReconciliationDecision = { approvedAdoptionIds: [] },
  ): { ok: true; proposal: ReconciliationProposal; plan: BoardReconciliationPlan } | BoardFailure {
    const sidecar = parseSidecar(preview.sidecarText);
    const pending = sidecar?.pending_refresh;
    if (!sidecar || !pending) {
      return { ok: false, reason: 'Preview ownership record is malformed or lacks a pending refresh.' };
    }
    const evidenceById = new Map((pending.object_evidence ?? []).map((row) => [row.id, row]));
    const finalized = finalizeReconciliationPlan({
      entry: preview.entry,
      sidecar,
      sidecarSha256: preview.sidecarSha256,
      workingSha256: preview.workingSha256,
      establishedIds: preview.establishedIds,
      adoptionCandidateIds: preview.adoptionCandidateIds,
      ambiguousIds: preview.ambiguousIds,
      authoredIds: preview.authoredIds,
      baseUncertainNodeIds: preview.geometryUncertainIds,
      approvedAdoptionIds: decision.approvedAdoptionIds,
      isNodeId: (id) => evidenceById.get(id)?.kind === 'node',
    });
    if (!finalized.ok) return finalized;
    const plan = finalized.plan;
    return {
      ok: true,
      plan,
      proposal: {
        approvedAdoptionIds: plan.approvedAdoptionIds,
        establishedIds: plan.establishedIds,
        adoptionCandidateIds: plan.adoptionCandidateIds,
        ambiguousIds: plan.ambiguousIds,
        authoredIds: plan.authoredIds,
        geometryUncertainIds: plan.geometryUncertainIds,
        targetManagedIds: plan.targetManagedIds,
        proposedSidecarSha256: plan.settledSidecarSha256,
        reviewedIdentitySha256: plan.reviewedIdentitySha256,
      },
    };
  }

  /**
   * Centralized 7-step pending-refresh settlement (`A01`, `Amendments 01-03`):
   * Validate -> Archive (exclusive evidence) -> Prepare (atomic CAS journal 'prepared')
   * -> Recheck -> CAS (sidecar) -> Verify -> Finalize ('verified' or conditional rollback -> 'reverted').
   */
  private async settlePendingRefresh(args: {
    entry: BoardCatalogEntry;
    settlementKind: SettlementKind;
    expectedWorkingSha256: string;
    expectedSidecarText: string;
    expectedSidecar: BoardSidecar;
    settledSidecarText: string;
    settledSidecar: BoardSidecar;
    reviewedReconciliation?: ReviewedReconciliationRecord;
  }): Promise<{ ok: true } | BoardFailure> {
    const statePath = sidecarPath(args.entry);
    const journalPath = settlementJournalPath(args.entry);

    // Step 1: Validate inputs & existing recovery state.
    if (parseSidecar(args.expectedSidecarText) === null || parseSidecar(args.settledSidecarText) === null) {
      return { ok: false, reason: 'Settlement sidecar payload is invalid.' };
    }
    const inspection = await this.inspectBoardRecoveryNow(args.entry);
    if (inspection.kind === 'refused') {
      return { ok: false, reason: inspection.reason, reasonCode: inspection.reasonCode };
    }
    if (inspection.kind === 'needs-recovery') {
      return {
        ok: false,
        reason: 'An unresolved settlement journal is active and must be recovered before starting a new settlement.',
        reasonCode: 'active-settlement-journal',
      };
    }
    const expectedPriorJournalText = inspection.kind === 'completed-journal'
      ? inspection.journalText
      : null;

    const [preWorking, preSidecar] = await Promise.all([
      this.port.read(args.entry.working_path),
      this.port.read(statePath),
    ]);
    if (preWorking === null || sha256Hex(preWorking) !== args.expectedWorkingSha256) {
      return { ok: false, reason: 'Board changed during reconciliation. Review it before opening.' };
    }
    if (preSidecar !== args.expectedSidecarText) {
      return { ok: false, reason: 'Board ownership changed before settlement could proceed.' };
    }
    const independentlySettled = rederiveSettledSidecarText({
      entry: args.entry,
      sidecar: args.expectedSidecar,
      sidecarText: args.expectedSidecarText,
      workingText: preWorking,
      workingSha256: args.expectedWorkingSha256,
      settlementKind: args.settlementKind,
      reviewedReconciliation: args.reviewedReconciliation,
    });
    if (independentlySettled === null || independentlySettled !== args.settledSidecarText) {
      return {
        ok: false,
        reason: 'Settlement ownership transition does not match the ownership independently derived from the board state; refusing.',
        reasonCode: 'active-settlement-journal',
      };
    }

    // Step 2: Archive immutable settlement evidence under full intent SHA-256.
    const intent = buildSettlementIntent(args);
    try {
      await this.port.createRecoveryEvidence(intent.evidencePath, intent.evidenceText);
    } catch (error: unknown) {
      const meta = error as { code?: unknown; published?: unknown };
      if (meta.code === 'EEXIST') {
        const existingEvidence = await this.port.read(intent.evidencePath);
        if (existingEvidence !== intent.evidenceText) {
          return {
            ok: false,
            reason: 'Settlement evidence path already exists with different bytes; refusing overwrite.',
            reasonCode: 'evidence-integrity-conflict',
          };
        }
        // Identical bytes are not proof of durability: re-establish the file
        // and ancestor-directory boundary before authorizing settlement.
        try {
          await this.port.ensureRecoveryArtifactsDurable([
            { path: intent.evidencePath, expectedText: intent.evidenceText },
          ]);
        } catch {
          return {
            ok: false,
            reason: 'Existing settlement evidence could not be durably revalidated; refusing settlement.',
            reasonCode: 'recovery-durability-unavailable',
          };
        }
      } else if (meta.published === true) {
        return {
          ok: false,
          reason: 'Settlement evidence durability verification failed; aborting safely.',
          reasonCode: 'recovery-durability-unavailable',
        };
      } else {
        throw error;
      }
    }

    // Step 3: Publish active 'prepared' settlement journal atomically via CAS.
    let preparedOk = false;
    try {
      preparedOk = await this.port.replaceRecoveryJournal(
        journalPath, expectedPriorJournalText, intent.preparedJournalText,
      );
    } catch (error: unknown) {
      if ((error as { published?: unknown }).published === true) {
        return {
          ok: false,
          reason: 'Settlement journal durability could not be confirmed; active journal left for recovery.',
          reasonCode: 'recovery-durability-unavailable',
        };
      }
      throw error;
    }
    if (!preparedOk) {
      return {
        ok: false,
        reason: 'Active settlement journal changed concurrently; settlement aborted safely.',
        reasonCode: 'active-settlement-journal',
      };
    }

    // Step 4: Recheck working board digest before mutating ownership sidecar.
    // Abort transitions reuse `finalizeTerminalTransition` so `'reverted'` can
    // never be published from stale observations or without artifact durability.
    const recheck = await this.port.read(args.entry.working_path);
    if (recheck === null || sha256Hex(recheck) !== args.expectedWorkingSha256) {
      const reverted = await this.finalizeTerminalTransition({
        entry: args.entry,
        journal: intent.preparedJournal,
        journalText: intent.preparedJournalText,
        targetPhase: 'reverted',
      });
      if (!reverted.ok && reverted.kind === 'uncertain') {
        return reverted.failure;
      }
      return { ok: false, reason: 'Board changed during reconciliation. Review it before opening.' };
    }

    // Step 5: Conditional durable transition on the ownership sidecar.
    const settled = await this.replaceOwnershipDurably(
      statePath, args.expectedSidecarText, args.settledSidecarText);
    if (!settled.ok) {
      return settled.failure;
    }
    if (!settled.replaced) {
      const reverted = await this.finalizeTerminalTransition({
        entry: args.entry,
        journal: intent.preparedJournal,
        journalText: intent.preparedJournalText,
        targetPhase: 'reverted',
        allowUnchangedWorkingForAbort: true,
      });
      if (!reverted.ok && reverted.kind === 'uncertain') {
        return reverted.failure;
      }
      return { ok: false, reason: 'Diverged board ownership could not be settled. Try again.' };
    }

    // Step 6: Post-write verification of working digest; roll sidecar back unconditionally if diverged.
    const post = await this.port.read(args.entry.working_path);
    if (post === null || sha256Hex(post) !== args.expectedWorkingSha256) {
      const reverted = await this.finalizeTerminalTransition({
        entry: args.entry,
        journal: intent.preparedJournal,
        journalText: intent.preparedJournalText,
        targetPhase: 'reverted',
        restoreOwnership: { fromText: args.settledSidecarText, toText: args.expectedSidecarText },
      });
      if (reverted.ok) {
        return { ok: false, reason: 'Board changed during reconciliation. Review it before opening.' };
      }
      return reverted.failure;
    }

    // Step 7: Finalize through the shared terminal boundary: exact settled bytes,
    // durability, re-observation after durability awaits, typed CAS and a
    // post-publication re-read of the persisted journal and ownership record.
    const finalized = await this.finalizeTerminalTransition({
      entry: args.entry,
      journal: intent.preparedJournal,
      journalText: intent.preparedJournalText,
      targetPhase: 'verified',
    });
    if (!finalized.ok) return finalized.failure;
    return { ok: true };
  }

  /** Preview a third-digest reconciliation strictly read-only without writing anything (A04 / J05). */
  previewReconciliation(
    entry: BoardCatalogEntry,
  ): Promise<BoardReconciliationPreview | BoardFailure> {
    return this.enqueue(() => this.previewReconciliationBody(entry));
  }

  private async previewReconciliationBody(
    entry: BoardCatalogEntry,
  ): Promise<BoardReconciliationPreview | BoardFailure> {
    if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
    const recovery = await this.inspectBoardRecoveryNow(entry);
    if (recovery.kind === 'refused') {
      return { ok: false, reason: recovery.reason, reasonCode: recovery.reasonCode };
    }
    if (recovery.kind === 'needs-recovery') {
      return {
        ok: false,
        reason: 'An interrupted board settlement needs recovery before reconciling. Reopen the board to recover it first.',
        reasonCode: 'active-settlement-journal',
      };
    }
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
    const sidecarSha256 = sha256Hex(sidecarText);
    const computed = buildReconciliationPlanFromValidated({
      entry,
      sidecar,
      sidecarSha256,
      workingBoard,
      workingSha256,
      approvedAdoptionIds: [],
    });
    if (!computed.ok) return computed;
    const plan = computed.plan;
    return {
      ok: true,
      entry,
      workingSha256,
      sidecarText,
      sidecarSha256,
      establishedIds: plan.establishedIds,
      adoptionCandidateIds: plan.adoptionCandidateIds,
      ambiguousIds: plan.ambiguousIds,
      authoredIds: plan.authoredIds,
      geometryUncertainIds: plan.geometryUncertainIds,
      geometryPolicyNote: 'conservative-baseline-uncertain',
      defaultPlan: plan,
    };
  }

  /** Apply an explicitly reviewed & approved third-digest reconciliation proposal (Amendment 05 / O01 / O02). */
  applyReconciliation(
    preview: BoardReconciliationPreview,
    decision: ReconciliationDecision = { approvedAdoptionIds: [] },
    expectedProposal?: ReconciliationProposal,
  ): Promise<BoardResult> {
    return this.enqueue(() => this.applyReconciliationBody(preview, decision, expectedProposal));
  }

  reconcileDivergedBoard(
    entry: BoardCatalogEntry,
    reviewedWorkingSha256: string,
    decision: ReconciliationDecision = { approvedAdoptionIds: [] },
    expectedProposal?: ReconciliationProposal,
  ): Promise<BoardResult> {
    return this.enqueue(async () => {
      if (decision.approvedAdoptionIds.length > 0 && expectedProposal === undefined) {
        return {
          ok: false,
          reason: 'Adopting reserved objects requires an explicitly reviewed proposal. Review the reconciliation again.',
        };
      }
      const preview = await this.previewReconciliationBody(entry);
      if (!preview.ok) return preview;
      if (preview.workingSha256 !== reviewedWorkingSha256) {
        return { ok: false, reason: 'Board changed since review. Review the current board again.' };
      }
      if (expectedProposal !== undefined) {
        return this.applyReconciliationBody(preview, decision, expectedProposal);
      }
      const proposal = this.prepareReconciliationProposal(preview, { approvedAdoptionIds: [] });
      if (!proposal.ok) return proposal;
      return this.applyReconciliationBody(preview, { approvedAdoptionIds: [] }, proposal.proposal);
    });
  }

  private async applyReconciliationBody(
    preview: BoardReconciliationPreview,
    decision: ReconciliationDecision,
    expectedProposal?: ReconciliationProposal,
  ): Promise<BoardResult> {
    const { entry } = preview;
    const statePath = sidecarPath(entry);
    // Approval of reserved-object adoption is only meaningful against an
    // explicitly reviewed proposal bound to this exact board state.
    if (decision.approvedAdoptionIds.length > 0 && expectedProposal === undefined) {
      return {
        ok: false,
        reason: 'Adopting reserved objects requires an explicitly reviewed proposal. Review the reconciliation again.',
      };
    }
    const [sidecarText, workingText] = await Promise.all([
      this.port.read(statePath), this.port.read(entry.working_path),
    ]);
    if (sidecarText === null || workingText === null
      || sidecarText !== preview.sidecarText
      || sha256Hex(sidecarText) !== preview.sidecarSha256
      || sha256Hex(workingText) !== preview.workingSha256) {
      return { ok: false, reason: 'Board or ownership changed since review. Review the reconciliation again.' };
    }
    const sidecar = parseSidecar(sidecarText);
    const workingBoard = parseBoard(workingText);
    if (!sidecar || !workingBoard) {
      return { ok: false, reason: 'Board or ownership record is malformed.' };
    }
    const recomputedDefault = buildReconciliationPlanFromValidated({
      entry,
      sidecar,
      sidecarSha256: preview.sidecarSha256,
      workingBoard,
      workingSha256: preview.workingSha256,
      approvedAdoptionIds: [],
    });
    if (!recomputedDefault.ok) return recomputedDefault;
    const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
      canonicalJson([...a]) === canonicalJson([...b]);
    const defaultPlan = recomputedDefault.plan;
    if (defaultPlan.reviewedIdentitySha256 !== preview.defaultPlan.reviewedIdentitySha256
      || defaultPlan.settledSidecarSha256 !== preview.defaultPlan.settledSidecarSha256
      || sha256Hex(JSON.stringify(preview.defaultPlan.settledSidecar) + '\n') !== preview.defaultPlan.settledSidecarSha256
      || !sameIds(preview.establishedIds, defaultPlan.establishedIds)
      || !sameIds(preview.adoptionCandidateIds, defaultPlan.adoptionCandidateIds)
      || !sameIds(preview.ambiguousIds, defaultPlan.ambiguousIds)
      || !sameIds(preview.authoredIds, defaultPlan.authoredIds)
      || !sameIds(preview.geometryUncertainIds, defaultPlan.geometryUncertainIds)
      || !sameIds(preview.defaultPlan.targetManagedIds, defaultPlan.targetManagedIds)
      || preview.defaultPlan.targetTemplateSha256 !== defaultPlan.targetTemplateSha256) {
      return { ok: false, reason: 'Preview ownership record does not match the current board state. Review again.' };
    }
    const recomputed = buildReconciliationPlanFromValidated({
      entry,
      sidecar,
      sidecarSha256: preview.sidecarSha256,
      workingBoard,
      workingSha256: preview.workingSha256,
      approvedAdoptionIds: decision.approvedAdoptionIds,
    });
    if (!recomputed.ok) return recomputed;
    const plan = recomputed.plan;
    if (expectedProposal !== undefined) {
      const expectedUnique = new Set(expectedProposal.approvedAdoptionIds);
      if (expectedUnique.size !== expectedProposal.approvedAdoptionIds.length
        || canonicalJson([...expectedUnique].sort()) !== canonicalJson(plan.approvedAdoptionIds)
        || expectedProposal.proposedSidecarSha256 !== plan.settledSidecarSha256
        || expectedProposal.reviewedIdentitySha256 !== plan.reviewedIdentitySha256
        || !sameIds(expectedProposal.establishedIds, plan.establishedIds)
        || !sameIds(expectedProposal.adoptionCandidateIds, plan.adoptionCandidateIds)
        || !sameIds(expectedProposal.ambiguousIds, plan.ambiguousIds)
        || !sameIds(expectedProposal.authoredIds, plan.authoredIds)
        || !sameIds(expectedProposal.geometryUncertainIds, plan.geometryUncertainIds)
        || !sameIds(expectedProposal.targetManagedIds, plan.targetManagedIds)) {
        return {
          ok: false,
          reason: 'Proposed reconciliation ownership changed after review; approval invalidated. Review again.',
        };
      }
    }
    const settled = await this.settlePendingRefresh({
      entry,
      settlementKind: 'reviewed-divergence',
      expectedWorkingSha256: preview.workingSha256,
      expectedSidecarText: sidecarText,
      expectedSidecar: sidecar,
      settledSidecarText: plan.settledSidecarText,
      settledSidecar: plan.settledSidecar,
      reviewedReconciliation: {
        established_ids: plan.establishedIds,
        adoption_candidate_ids: plan.adoptionCandidateIds,
        approved_adoption_ids: plan.approvedAdoptionIds,
        ambiguous_ids: plan.ambiguousIds,
        authored_ids: plan.authoredIds,
        geometry_uncertain_ids: plan.geometryUncertainIds,
        reviewed_identity_sha256: plan.reviewedIdentitySha256,
      },
    });
    if (!settled.ok) return settled;
    return { ok: true, action: 'refreshed' };
  }

  private async openBoardNow(entry: BoardCatalogEntry, templateText: string | null): Promise<BoardResult> {
    if (!validPaths(entry)) return { ok: false, reason: 'Board paths do not match the selected scope.' };
    const recovery = await this.recoverBoardSettlementNow(entry);
    if (!recovery.ok) return recovery;
    const existing = await this.port.read(entry.working_path);
    if (existing !== null) {
      // An existing board may carry an interrupted refresh: reconcile its
      // ownership through the recoverable settlement journal before exposing it.
      const statePath = sidecarPath(entry);
      const ownershipText = await this.port.read(statePath);
      if (ownershipText !== null) {
        const sidecar = parseSidecar(ownershipText);
        if (!sidecar) {
          return { ok: false, reason: 'Board ownership cannot be verified. Inspect the board and ownership record before opening.' };
        }
        const existingSha = sha256Hex(existing);
        const reconciled = resolveSidecarState(sidecar, existingSha);
        if (!reconciled.ok) return reconciled;
        if (reconciled.state !== 'clean') {
          const settled = await this.settlePendingRefresh({
            entry,
            settlementKind: reconciled.state === 'promoted-after' ? 'promote-after' : 'rollback-before',
            expectedWorkingSha256: existingSha,
            expectedSidecarText: ownershipText,
            expectedSidecar: sidecar,
            settledSidecarText: JSON.stringify(reconciled.settledSidecar) + '\n',
            settledSidecar: reconciled.settledSidecar,
          });
          if (!settled.ok) return settled;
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
    // A working Canvas is absent here. An existing ownership record is not
    // permission to overwrite it: refuse and preserve its forensic bytes.
    const created = await this.replaceOwnershipDurably(state, null, ownership);
    if (!created.ok) return created.failure;
    if (!created.replaced) {
      return {
        ok: false,
        reason: 'An ownership record already exists without a working Canvas. Inspect and preserve the existing record before recreating the board.',
        reasonCode: 'ownership-integrity-conflict',
      };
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
    const recovery = await this.recoverBoardSettlementNow(entry);
    if (!recovery.ok) return recovery;
    if (recovery.recovered) {
      sidecarText = await this.port.read(statePath);
    }
    const sidecar: BoardSidecar | null = sidecarText ? parseSidecar(sidecarText) : null;
    if (!sidecar || sidecarText === null) {
      return {
        ok: false,
        reason: 'Board ownership cannot be verified. Reopen it and review before refreshing.',
      };
    }

    // Step 0: Reconcile any interrupted pending_refresh through settlePendingRefresh before acting.
    const currentWorkingText = await this.port.read(entry.working_path);
    if (currentWorkingText === null) {
      return { ok: false, reason: 'Working board is missing. Reopen the board first.' };
    }
    const currentWorkingSha = sha256Hex(currentWorkingText);
    const reconciled = resolveSidecarState(sidecar, currentWorkingSha);
    if (!reconciled.ok) return reconciled;
    if (currentWorkingText !== previewText) {
      return { ok: false, reason: 'Board changed. Reopen it and review before refreshing.' };
    }
    const settledBaseline = reconciled.settledSidecar;
    if (reconciled.state !== 'clean') {
      const recoveredSidecarText = JSON.stringify(settledBaseline) + '\n';
      const step0 = await this.settlePendingRefresh({
        entry,
        settlementKind: reconciled.state === 'promoted-after' ? 'promote-after' : 'rollback-before',
        expectedWorkingSha256: currentWorkingSha,
        expectedSidecarText: sidecarText,
        expectedSidecar: sidecar,
        settledSidecarText: recoveredSidecarText,
        settledSidecar: settledBaseline,
      });
      if (!step0.ok) return step0;
      sidecarText = recoveredSidecarText;
    }

    const previewBoard = parseBoard(previewText);
    if (!previewBoard) {
      return { ok: false, reason: 'Board is malformed; nothing was written.' };
    }
    const preMerged = mergeBoards(
      settledBaseline.managed_ids,
      previewBoard,
      template,
      settledBaseline.template_geometry,
      settledBaseline.geometry_uncertain_ids ?? [],
    );
    if (!preMerged.ok) return { ok: false, reason: preMerged.reason };

    const afterText = serializeBoard(preMerged.canvas);
    const beforeSha = sha256Hex(previewText);
    const afterSha = sha256Hex(afterText);
    const rawAfterGeom = extractTemplateGeometry(template);
    const uncertainAfterSet = new Set(preMerged.uncertainGeometryIds);
    const afterGeom = Object.fromEntries(
      Object.entries(rawAfterGeom).filter(([id]) => !uncertainAfterSet.has(id)),
    );
    // Object-level evidence for ids the refresh newly introduces: a later
    // reconciliation may consider such an id only when explicitly approved and
    // byte-identical to what this refresh produced.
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
        ...(preMerged.uncertainGeometryIds.length > 0
          ? { after_geometry_uncertain_ids: preMerged.uncertainGeometryIds }
          : {}),
        object_evidence: objectEvidence,
      },
      settledBaseline.geometry_uncertain_ids,
    );
    const pendingSidecarText = JSON.stringify(pendingSidecar) + '\n';

    // Step 1: Persist pending refresh intent (before/after hashes + ownership) before touching working board.
    const expectedSidecarText = sidecarText;
    const staged = await this.replaceOwnershipDurably(
      statePath, expectedSidecarText, pendingSidecarText);
    if (!staged.ok) {
      return staged.failure;
    }
    if (!staged.replaced) {
      return { ok: false, reason: 'Board ownership changed before refresh could stage. Review it again.' };
    }

    // Step 2: Apply the reviewed working-board update.
    let failure: string | null = null;
    let abortedBeforeWrite = false;
    let wrote = false;
    const rollbackCleanSidecar = async (): Promise<void> => {
      const cleanText = JSON.stringify(settledBaseline) + '\n';
      await this.settlePendingRefresh({
        entry,
        settlementKind: 'rollback-before',
        expectedWorkingSha256: beforeSha,
        expectedSidecarText: pendingSidecarText,
        expectedSidecar: pendingSidecar,
        settledSidecarText: cleanText,
        settledSidecar: settledBaseline,
      }).catch(() => undefined);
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

    // Step 4: Finalize the sidecar through settlePendingRefresh and clear pending state.
    const finalSidecar = sidecarFor(
      entry.sha256,
      preMerged.managedIds,
      afterGeom,
      undefined,
      preMerged.uncertainGeometryIds,
    );
    const finalSidecarText = JSON.stringify(finalSidecar) + '\n';
    const settled = await this.settlePendingRefresh({
      entry,
      settlementKind: 'promote-after',
      expectedWorkingSha256: afterSha,
      expectedSidecarText: pendingSidecarText,
      expectedSidecar: pendingSidecar,
      settledSidecarText: finalSidecarText,
      settledSidecar: finalSidecar,
    });
    if (!settled.ok) {
      return settled.reasonCode
        ? settled
        : {
            ok: false,
            reason: 'Board merged and verified, but ownership finalization was interrupted. Reopen the board to finish recovery.',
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
      const parentRecovery = await this.inspectBoardRecoveryNow(parent);
      if (parentRecovery.kind === 'refused' || parentRecovery.kind === 'needs-recovery') {
        return {
          ok: false,
          reason: 'Complete or recover the interrupted board refresh before changing a portal target.',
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
