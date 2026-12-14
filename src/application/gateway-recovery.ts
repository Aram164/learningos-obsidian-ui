/**
 * One unresolved Gateway V2 write, remembered across a crash.
 *
 * The defect this exists for: the UI sent a capability envelope, the response
 * was interrupted — Obsidian quit, the child process died, the pipe closed
 * mid-JSON — and the learner pressed the button again. The second press built a
 * *new* request with a new idempotency key, so Core's replay protection could
 * not recognise it, and one gesture became two canonical writes. Nothing on
 * disk recorded that a write had been in flight, so a restart could not tell
 * either.
 *
 * The fix is not a retry counter. It is that the exact bytes sent are persisted
 * *before* the process is spawned, and every subsequent attempt resends that
 * same string. An interrupted response then becomes a question Core can answer
 * (`replayed: true`) instead of a guess the interface has to make.
 *
 * Three rules give the record its value, and all three are non-obvious:
 *
 *  - A malformed record never normalises to "nothing". A record that cannot be
 *    validated is evidence that *something* happened; converting it to null
 *    would erase the only trace of a possibly-committed write. It blocks.
 *  - A confirmed record is not cleared on the receipt. The receipt says Core
 *    committed; it does not say this vault can see it. The record survives
 *    until the projection has been reconciled.
 *  - Ambiguity is never cleared automatically. There is no discard action here
 *    on purpose: the only exits are a strict confirmation or a strict refusal.
 */
import {
  asGatewayRequestV2,
  asGatewaySuccessV2,
  gatewayApprovalSubject,
  gatewaySubjectSha256,
  type GatewayRequestV2,
  type GatewaySuccessV2,
} from '../contracts/gateway-v2';
import { abilityDraftMatchesPayload } from './ability-draft-ownership';
import { asAbilityDraft } from './ability-drafts';
import { sameComposerDraft, type LearningOSUiDrafts } from './draft-store';

export interface DraftOwnershipDiagnostic {
  readonly code: 'DRAFT_OWNERSHIP_MISMATCH' | 'LEGACY_AMBIGUOUS_MATCH';
  readonly capability: string;
  readonly ownerId: string | null;
  readonly reason: string;
}

export type GatewayRecoveryPhase =
  | 'prepared'
  | 'recovering'
  | 'confirmed'
  | 'blocked';

export interface GatewayRecoveryErrorV1 {
  code: string;
  message: string;
}

export interface GatewayDraftOwnerRef {
  readonly id: string;
  readonly updated_at: string;
}

export interface GatewayRecoveryRecordV1 {
  schema_version: 1;
  phase: GatewayRecoveryPhase;
  created_at: string;
  /** The exact serialized string handed to Core. Retries resend it verbatim. */
  envelope_json: string;
  confirmation: GatewaySuccessV2 | null;
  last_error: GatewayRecoveryErrorV1 | null;
}

export interface GatewayRecoveryRecordV2 {
  schema_version: 2;
  phase: GatewayRecoveryPhase;
  created_at: string;
  /** The exact serialized string handed to Core. Retries resend it verbatim. */
  envelope_json: string;
  confirmation: GatewaySuccessV2 | null;
  last_error: GatewayRecoveryErrorV1 | null;
  /** Exact local Ability draft identity and revision confirmed by this request. */
  draft_owner: GatewayDraftOwnerRef | null;
}

export type GatewayRecoveryRecord =
  | GatewayRecoveryRecordV1
  | GatewayRecoveryRecordV2;

/**
 * One AI request preparation in flight (CL-03), in the same single slot.
 *
 * `ai-action-prepare` is not a sealed capability, so there is no envelope to
 * resend. What survives a crash instead is the identity the interface minted
 * before Core was spawned: the request id, bound to the action, target,
 * provider and snapshot it was prepared from. Core answers a retry with that
 * id idempotently — the committed request, or a refusal when anything differs
 * — so an interrupted response never becomes a second, orphaned request.
 * V1 and V2 records are unchanged; only this write persists schema 3.
 */
export interface GatewayRecoveryRecordV3 {
  schema_version: 3;
  kind: 'ai-prepare';
  phase: 'prepared' | 'recovering' | 'blocked';
  request_id: string;
  action_id: string;
  target_kind: string;
  target_id: string;
  provider: string;
  expected_snapshot: string;
  created_at: string;
  last_error: GatewayRecoveryErrorV1 | null;
}

export type RestoreVerificationStatus =
  | 'committed'
  | 'current'
  | 'stale'
  | 'conflict'
  | 'unavailable'
  | 'malformed';

export type RestoreVerificationResult =
  | { readonly verdict: 'committed'; readonly confirmation?: GatewaySuccessV2 }
  | { readonly verdict: 'current' }
  | { readonly verdict: 'stale'; readonly reason?: string }
  | { readonly verdict: 'conflict'; readonly reason: string; readonly confirmation?: GatewaySuccessV2 }
  | { readonly verdict: 'unavailable'; readonly reason: string }
  | { readonly verdict: 'malformed'; readonly reason: string };

export type RestoreBlockedKind =
  | 'stale'
  | 'inconsistent-confirmation'
  | 'conflict'
  | 'unavailable'
  | 'malformed';

export interface RestoreBlockedRecord {
  readonly restore_blocked: RestoreBlockedKind;
  readonly evidence: unknown;
  readonly reason?: string;
}

const RESTORE_BLOCKED_KINDS = new Set<RestoreBlockedKind>([
  'stale',
  'inconsistent-confirmation',
  'conflict',
  'unavailable',
  'malformed',
]);

/** Compare persisted and replayed receipt identities across all binding fields. */
export function sameReceiptIdentity(a: GatewaySuccessV2, b: GatewaySuccessV2): boolean {
  return a.ok === true
    && b.ok === true
    && a.capability === b.capability
    && a.request_id === b.request_id
    && a.idempotency_key === b.idempotency_key
    && a.transaction_id === b.transaction_id
    && a.receipt_path === b.receipt_path
    && a.snapshot_after === b.snapshot_after;
}

/** Strict parse of a restore-blocked wrapper persisted in `gatewayRecovery`. */
export function parseRestoreBlockedRecord(value: unknown): RestoreBlockedRecord | null {
  const candidate = record(value);
  if (!candidate) return null;
  const keys = Object.keys(candidate);
  if (!keys.includes('restore_blocked') || !keys.includes('evidence')) return null;
  if (!keys.every((key) => key === 'restore_blocked' || key === 'evidence' || key === 'reason')) return null;
  const kind = candidate.restore_blocked;
  if (typeof kind !== 'string' || !RESTORE_BLOCKED_KINDS.has(kind as RestoreBlockedKind)) return null;
  if ('reason' in candidate && typeof candidate.reason !== 'string') return null;
  return {
    restore_blocked: kind as RestoreBlockedKind,
    evidence: candidate.evidence,
    ...(typeof candidate.reason === 'string' ? { reason: candidate.reason } : {}),
  };
}

/** Format a restore-blocked record consistently without dropping raw evidence. */
export function makeRestoreBlockedRecord(
  classification: RestoreBlockedKind,
  evidence: unknown,
  reason?: string,
): RestoreBlockedRecord {
  return reason
    ? { restore_blocked: classification, evidence, reason }
    : { restore_blocked: classification, evidence };
}

function defaultRestoreBlockedMessage(classification: RestoreBlockedKind): string {
  switch (classification) {
    case 'stale':
      return 'The restored request has stale Core guards and is retained as non-executable evidence.';
    case 'inconsistent-confirmation':
      return 'The persisted confirmation receipt has no matching Core receipt; downgraded execution is refused.';
    case 'conflict':
      return 'Core reported a conflicting receipt or identity for this request; execution is refused.';
    case 'unavailable':
      return 'Core history could not be checked when inspecting this record. Re-check Core evidence before continuing.';
    case 'malformed':
      return 'Core could not verify the restored request. It is retained as non-executable evidence.';
  }
}

/** Core's `REQUEST_ID_PATTERN` (store/ai_actions/support.py). */
export const AI_REQUEST_ID_PATTERN = /^ai-request-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A validated record, paired with the envelope parsed out of it. */
export interface GatewayRecoveryEntry {
  readonly record: GatewayRecoveryRecord;
  readonly envelope: GatewayRequestV2;
}

export type GatewayRecoveryState =
  | { readonly kind: 'clear' }
  | { readonly kind: 'record'; readonly entry: GatewayRecoveryEntry }
  | { readonly kind: 'ai-prepare'; readonly record: GatewayRecoveryRecordV3 }
  | {
      readonly kind: 'restore-blocked';
      readonly classification: Exclude<RestoreBlockedKind, 'malformed'>;
      readonly error: string;
      readonly evidence: unknown;
      readonly validatedEntry: GatewayRecoveryEntry | null;
      readonly validatedPrepare: GatewayRecoveryRecordV3 | null;
    }
  | { readonly kind: 'malformed'; readonly error: string }
  /**
   * The active slot may be clear, but the persisted `gatewayRecoveryArchive`
   * failed integrity verification.  A clear slot beside a corrupt archive
   * cannot be told apart from an interrupted or tampered archival clearance,
   * so startup fails closed instead of authorizing clear state.
   */
  | { readonly kind: 'archive-corrupt'; readonly error: string };

export type GatewayRecoveryValidation =
  | { readonly ok: true; readonly entry: GatewayRecoveryEntry }
  | { readonly ok: false; readonly error: string };

const PHASES: readonly GatewayRecoveryPhase[] = [
  'prepared', 'recovering', 'confirmed', 'blocked',
];

const RECORD_KEYS = [
  'schema_version', 'phase', 'created_at', 'envelope_json', 'confirmation',
  'last_error',
] as const;

const RECORD_KEYS_V2 = [
  ...RECORD_KEYS, 'draft_owner',
] as const;

/**
 * Only these writes carry a `draft_owner`, so only they persist schema 2.
 * Every other write keeps the V1 shape, and a V1 record is validated and
 * settled as V1: there is no migration, and an older plugin can still read
 * any record a non-Ability write leaves behind.
 */
const ABILITY_DRAFT_CAPABILITIES = new Set([
  'learner.ability-observation.append',
  'ability.candidate.append',
]);

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Strict, closed validation of one persisted recovery record.
 *
 * Asynchronous because the approval hash is recomputed here. That check is the
 * one that matters most: it proves the persisted envelope still describes the
 * gesture the learner approved. A record that fails it is never repaired or
 * re-signed — resending a re-signed envelope would be the interface approving
 * a write on the learner's behalf.
 */
export async function validateGatewayRecoveryRecord(
  value: unknown,
): Promise<GatewayRecoveryValidation> {
  const refuse = (error: string): GatewayRecoveryValidation => ({ ok: false, error });
  const candidate = record(value);
  if (!candidate) return refuse('the recovery record is not an object');
  const version = candidate.schema_version;
  if (version !== 1 && version !== 2) {
    return refuse(`unsupported recovery schema_version ${JSON.stringify(version)}`);
  }
  if (version === 1 && !exactKeys(candidate, RECORD_KEYS)) {
    return refuse(`the recovery record must carry exactly ${RECORD_KEYS.join(', ')}`);
  }
  if (version === 2 && !exactKeys(candidate, RECORD_KEYS_V2)) {
    return refuse(`recovery schema_version 2 must carry exactly ${RECORD_KEYS_V2.join(', ')}`);
  }
  if (!PHASES.includes(candidate.phase as GatewayRecoveryPhase)) {
    return refuse(`unknown recovery phase ${JSON.stringify(candidate.phase)}`);
  }
  const phase = candidate.phase as GatewayRecoveryPhase;
  if (!nonEmpty(candidate.created_at) || !Number.isFinite(Date.parse(candidate.created_at))) {
    return refuse('the recovery record has no readable creation timestamp');
  }
  if (typeof candidate.envelope_json !== 'string' || !candidate.envelope_json) {
    return refuse('the recovery record carries no persisted envelope');
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(candidate.envelope_json);
  } catch (_) {
    return refuse('the persisted envelope is not readable JSON');
  }
  const envelope = asGatewayRequestV2(parsed);
  if (!envelope) return refuse('the persisted envelope is not a complete Gateway V2 request');
  const recomputed = await gatewaySubjectSha256(gatewayApprovalSubject(
    envelope.capability,
    envelope.expected_snapshot,
    envelope.expected_revisions,
    envelope.payload,
  ));
  if (recomputed !== envelope.approval.subject_sha256) {
    return refuse('the persisted envelope no longer matches the approval it carries');
  }
  let confirmation: GatewaySuccessV2 | null = null;
  if (candidate.confirmation !== null) {
    try {
      confirmation = asGatewaySuccessV2(candidate.confirmation, {
        requestId: envelope.request_id,
        idempotencyKey: envelope.idempotency_key,
        capability: envelope.capability,
      });
    } catch (_) {
      return refuse('the recorded confirmation is not a complete receipt for this request');
    }
  }
  if (phase === 'confirmed' && confirmation === null) {
    return refuse('a confirmed recovery record must carry its receipt');
  }
  if ((phase === 'prepared' || phase === 'recovering') && confirmation !== null) {
    return refuse(`a ${phase} recovery record cannot already carry a receipt`);
  }
  let lastError: GatewayRecoveryErrorV1 | null = null;
  if (candidate.last_error !== null) {
    const failure = record(candidate.last_error);
    if (!failure
      || !exactKeys(failure, ['code', 'message'])
      || !nonEmpty(failure.code)
      || typeof failure.message !== 'string') {
      return refuse('the recorded error is not a {code, message} pair');
    }
    lastError = { code: failure.code, message: failure.message };
  }
  if (version === 1) {
    return {
      ok: true,
      entry: {
        record: {
          schema_version: 1,
          phase,
          created_at: candidate.created_at,
          envelope_json: candidate.envelope_json,
          confirmation,
          last_error: lastError,
        },
        envelope,
      },
    };
  }
  let draftOwner: GatewayDraftOwnerRef | null = null;
  if (candidate.draft_owner !== null) {
    const owner = record(candidate.draft_owner);
    if (!owner
      || !exactKeys(owner, ['id', 'updated_at'])
      || !nonEmpty(owner.id)
      || !nonEmpty(owner.updated_at)
      || !Number.isFinite(Date.parse(owner.updated_at))) {
      return refuse('the recorded draft_owner is not a {id, updated_at} pair');
    }
    if (!ABILITY_DRAFT_CAPABILITIES.has(envelope.capability)) {
      return refuse(`draft_owner cannot bind capability ${envelope.capability}`);
    }
    draftOwner = { id: owner.id, updated_at: owner.updated_at };
  }
  return {
    ok: true,
    entry: {
      record: {
        schema_version: 2,
        phase,
        created_at: candidate.created_at,
        envelope_json: candidate.envelope_json,
        confirmation,
        last_error: lastError,
        draft_owner: draftOwner,
      },
      envelope,
    },
  };
}

const RECORD_KEYS_V3 = [
  'schema_version', 'kind', 'phase', 'request_id', 'action_id', 'target_kind',
  'target_id', 'provider', 'expected_snapshot', 'created_at', 'last_error',
] as const;

const AI_PREPARE_PHASES = ['prepared', 'recovering', 'blocked'] as const;

/** Strict, closed validation of one persisted AI prepare record. */
export function validateAiPrepareRecord(
  value: unknown,
): { readonly ok: true; readonly record: GatewayRecoveryRecordV3 }
  | { readonly ok: false; readonly error: string } {
  const refuse = (error: string) => ({ ok: false as const, error });
  const candidate = record(value);
  if (!candidate) return refuse('the AI prepare record is not an object');
  if (candidate.schema_version !== 3 || candidate.kind !== 'ai-prepare') {
    return refuse('an AI prepare record must be schema_version 3, kind ai-prepare');
  }
  if (!exactKeys(candidate, RECORD_KEYS_V3)) {
    return refuse(`recovery schema_version 3 must carry exactly ${RECORD_KEYS_V3.join(', ')}`);
  }
  if (!AI_PREPARE_PHASES.includes(candidate.phase as typeof AI_PREPARE_PHASES[number])) {
    return refuse(`unknown AI prepare phase ${JSON.stringify(candidate.phase)}`);
  }
  if (typeof candidate.request_id !== 'string'
    || !AI_REQUEST_ID_PATTERN.test(candidate.request_id)) {
    return refuse('the AI prepare record carries no valid request_id');
  }
  for (const key of ['action_id', 'target_kind', 'target_id', 'provider'] as const) {
    if (!nonEmpty(candidate[key])) return refuse(`the AI prepare record has no ${key}`);
  }
  if (typeof candidate.expected_snapshot !== 'string'
    || !/^sha256:[0-9a-f]{64}$/.test(candidate.expected_snapshot)) {
    return refuse('the AI prepare record carries no expected_snapshot');
  }
  if (!nonEmpty(candidate.created_at) || !Number.isFinite(Date.parse(candidate.created_at))) {
    return refuse('the AI prepare record has no readable creation timestamp');
  }
  let lastError: GatewayRecoveryErrorV1 | null = null;
  if (candidate.last_error !== null) {
    const failure = record(candidate.last_error);
    if (!failure
      || !exactKeys(failure, ['code', 'message'])
      || !nonEmpty(failure.code)
      || typeof failure.message !== 'string') {
      return refuse('the recorded error is not a {code, message} pair');
    }
    lastError = { code: failure.code, message: failure.message };
  }
  return {
    ok: true,
    record: {
      schema_version: 3,
      kind: 'ai-prepare',
      phase: candidate.phase as GatewayRecoveryRecordV3['phase'],
      request_id: candidate.request_id,
      action_id: candidate.action_id as string,
      target_kind: candidate.target_kind as string,
      target_id: candidate.target_id as string,
      provider: candidate.provider as string,
      expected_snapshot: candidate.expected_snapshot,
      created_at: candidate.created_at,
      last_error: lastError,
    },
  };
}

/** What the Gateway client needs from whatever remembers the write. */
export interface GatewayRecoveryPort {
  /** True while any record — valid or malformed — remains unresolved. */
  readonly unresolved: boolean;
  readonly state: GatewayRecoveryState;
  begin(record: GatewayRecoveryRecord): Promise<void>;
  /** The stored entry, or null when there is nothing replayable. */
  replayable(): GatewayRecoveryEntry | null;
  markRecovering(error: GatewayRecoveryErrorV1 | null, expected?: GatewayRecoveryEntry): Promise<void>;
  markConfirmed(confirmation: GatewaySuccessV2, expected?: GatewayRecoveryEntry): Promise<void>;
  markBlocked(error: GatewayRecoveryErrorV1, expected?: GatewayRecoveryEntry): Promise<void>;
  /** Only for a strict, definitive no-commit refusal. Drafts are untouched. */
  discardRefused(expected?: GatewayRecoveryEntry): Promise<void>;
}

/** The default port: real phases, no persistence, and no fresh-write gate. */
export class MemoryGatewayRecoveryStore implements GatewayRecoveryPort {
  protected current: GatewayRecoveryEntry | null = null;
  private readonly gate: boolean;

  constructor(gate = false) {
    this.gate = gate;
  }

  get unresolved(): boolean {
    return this.gate && this.current !== null;
  }

  get state(): GatewayRecoveryState {
    return this.current ? { kind: 'record', entry: this.current } : { kind: 'clear' };
  }

  replayable(): GatewayRecoveryEntry | null {
    return this.current;
  }

  protected async write(entry: GatewayRecoveryEntry | null): Promise<void> {
    this.current = entry;
  }

  protected required(expected?: GatewayRecoveryEntry): GatewayRecoveryEntry {
    if (!this.current) throw new Error('There is no prepared Gateway request to advance.');
    if (expected !== undefined && this.current !== expected) {
      throw new Error('The Gateway recovery request or phase changed; the older result was ignored.');
    }
    return this.current;
  }

  async begin(next: GatewayRecoveryRecord): Promise<void> {
    const previous = this.replayable();
    const validated = await validateGatewayRecoveryRecord(next);
    if (!validated.ok) throw new Error(`Refusing to persist an invalid recovery record: ${validated.error}`);
    if (this.replayable() !== previous) {
      throw new Error('The Gateway recovery request changed while preparing this write.');
    }
    await this.write(validated.entry);
  }

  async markRecovering(error: GatewayRecoveryErrorV1 | null, expected?: GatewayRecoveryEntry): Promise<void> {
    const { record: stored, envelope } = this.required(expected);
    await this.write({
      record: { ...stored, phase: 'recovering', last_error: error },
      envelope,
    });
  }

  async markConfirmed(confirmation: GatewaySuccessV2, expected?: GatewayRecoveryEntry): Promise<void> {
    const { record: stored, envelope } = this.required(expected);
    asGatewaySuccessV2(confirmation, {
      requestId: envelope.request_id,
      idempotencyKey: envelope.idempotency_key,
      capability: envelope.capability,
    });
    await this.write({
      record: { ...stored, phase: 'confirmed', confirmation, last_error: null },
      envelope,
    });
  }

  async markBlocked(error: GatewayRecoveryErrorV1, expected?: GatewayRecoveryEntry): Promise<void> {
    const { record: stored, envelope } = this.required(expected);
    await this.write({
      record: { ...stored, phase: 'blocked', last_error: error },
      envelope,
    });
  }

  async discardRefused(expected?: GatewayRecoveryEntry): Promise<void> {
    if (expected !== undefined) this.required(expected);
    await this.write(null);
  }
}

/** The settings host: exactly the one plugin-private slot this store owns. */
export interface GatewayRecoverySettingsHost {
  /** Deliberately `unknown`: a malformed value must survive unrewritten. */
  gatewayRecovery: unknown;
  gatewayRecoveryArchive?: unknown[];
  uiDrafts: LearningOSUiDrafts;
}

export interface ArchivedRecoveryEntryV1 {
  readonly schema_version: 1;
  readonly archive_id: string;
  readonly archived_at: string;
  readonly classification: 'stale';
  readonly status: 'abandoned-not-replayed';
  readonly capability: string;
  readonly request_id: string | null;
  readonly idempotency_key: string | null;
  readonly created_at: string | null;
  readonly reason: string;
  readonly evidence_sha256: string;
  readonly evidence: unknown;
}

export async function evidenceSha256(evidence: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(evidence));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}

export type SettingsSaveMode = 'best-effort' | 'required-recovery';

/**
 * A required-recovery save must prove the *semantics* of the bytes it just
 * published, not merely that a write completed.  The settings host supplies
 * this check; it runs inside the same serialized save turn, after physical
 * publication, and never enqueues a save of its own.
 */
export type RecoveryPersistenceVerifier = () => Promise<boolean>;

/**
 * Why the durability of recovery authority could not be established.
 *
 * `durability-unconfirmed` means the file was published (rename committed) but
 * the directory entry was not confirmed durable.  `semantic-verification-failed`
 * means the persisted bytes do not carry the authority the transition claimed.
 * Both are post-publication states: the previous file is gone, so ordinary
 * failure-atomic rollback would fabricate a state that is on neither side.
 */
export type RecoveryWriteUncertaintyKind =
  | 'durability-unconfirmed'
  | 'semantic-verification-failed';

/** The process-wide latch that blocks every `data.json` writer after uncertainty. */
export interface RecoveryWriteUncertainty {
  readonly kind: RecoveryWriteUncertaintyKind;
  readonly message: string;
  readonly at: string;
  readonly mode: SettingsSaveMode;
}

export type RecoverySemanticFailureOutcome =
  | 'unreadable-or-unverified'
  | 'different-persisted-document';

/**
 * A post-publication failure: the intended bytes may already be the file.
 *
 * The `published` marker is the same one `UncertainDurabilityError` uses.
 * `outcome` distinguishes a proven different valid JSON document on disk
 * (`different-persisted-document`, where restoring prior in-memory slot/drafts
 * avoids losing draft ownership while the uncertainty latch blocks execution)
 * from unreadability or callback/parse exceptions (`unreadable-or-unverified`,
 * where the intended bytes were likely published by `rename(2)` and rolling
 * back could report optimistic clear state or resurrect a settled draft).
 */
export class RecoveryPersistenceUncertainError extends Error {
  readonly published = true;
  readonly outcome: RecoverySemanticFailureOutcome;

  constructor(
    message: string,
    outcome: RecoverySemanticFailureOutcome = 'unreadable-or-unverified',
  ) {
    super(message);
    this.name = 'RecoveryPersistenceUncertainError';
    this.outcome = outcome;
  }
}

/** True for any failure raised after the rename committed. */
export function isPublishedUncertainty(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { published?: unknown }).published === true;
}

/**
 * Whether a failed recovery save may restore the previous in-memory state.
 *
 * Pre-publication failures leave the previous file untouched; a host that
 * successfully read and strict-parsed `data.json` and proved it holds a
 * *different* document (`different-persisted-document`) also never published
 * this transition's intent. Unreadable/unparseable post-publication outcomes
 * and durability-only failures keep the intended state, because those bytes
 * are likely the file; the coordinator latch blocks execution either way.
 */
function mayRollBack(error: unknown): boolean {
  if (!isPublishedUncertainty(error)) return true;
  return error instanceof RecoveryPersistenceUncertainError
    && error.outcome === 'different-persisted-document';
}

/**
 * Restore the entries the failed cleanup removed, and only those.
 *
 * An entry the cleanup kept, or one the learner typed since, is never
 * resurrected from the pre-save snapshot: the current map wins whenever it
 * already has the key.
 */
function restoreMissing<T>(
  pre: Readonly<Record<string, T>> | undefined,
  post: Readonly<Record<string, T>> | undefined,
  current: Record<string, T> | undefined,
): void {
  if (!pre || !post || !current) return;
  for (const key of Object.keys(pre)) {
    if (key in post || key in current) continue;
    const value = pre[key];
    if (value !== undefined) current[key] = value;
  }
}

/**
 * A startup fact that refuses every write while it stands (G01a).
 *
 * `malformed-settings` means `data.json` itself is not strict JSON;
 * `archive-corrupt` means the archive failed full identity verification;
 * `durability-unconfirmed` means the bytes could not be re-synced on restart.
 * None of them is a recovery transition: nothing was published this session,
 * and the file on disk is the only evidence.
 */
export type StartupIntegrityKind =
  | 'malformed-settings'
  | 'archive-corrupt'
  | 'durability-unconfirmed';

export interface StartupIntegrityFault {
  readonly kind: StartupIntegrityKind;
  readonly message: string;
  readonly at: string;
}

/** Refused because startup could not prove the persisted state is valid. */
export class StartupIntegrityError extends Error {
  constructor(readonly startupFault: StartupIntegrityFault) {
    super(`Plugin settings failed startup integrity verification (${startupFault.kind}): `
      + `${startupFault.message} No writes are permitted until the file is repaired and Obsidian restarts.`);
    this.name = 'StartupIntegrityError';
  }
}

export class RecoveryWriteAuthorityError extends Error {
  constructor(readonly uncertainty: RecoveryWriteUncertainty) {
    super(`Recovery persistence is uncertain (${uncertainty.kind}): ${uncertainty.message} `
      + 'Canonical writes are blocked until an application restart re-verifies the persisted state.');
    this.name = 'RecoveryWriteAuthorityError';
  }
}

export type RawArchiveValidationResult =
  | { readonly ok: true; readonly entries: ArchivedRecoveryEntryV1[] }
  | { readonly ok: false; readonly reason: string };

const ARCHIVED_ENTRY_KEYS = new Set([
  'schema_version',
  'archive_id',
  'archived_at',
  'classification',
  'status',
  'capability',
  'request_id',
  'idempotency_key',
  'created_at',
  'reason',
  'evidence_sha256',
  'evidence',
]);

function parseArchivedRecoveryEntry(item: unknown): ArchivedRecoveryEntryV1 | null {
  const obj = record(item);
  if (!obj
    || !Object.keys(obj).every((k) => ARCHIVED_ENTRY_KEYS.has(k))
    || obj.schema_version !== 1
    || !nonEmpty(obj.archive_id)
    || !nonEmpty(obj.archived_at)
    || !Number.isFinite(Date.parse(obj.archived_at))
    || obj.classification !== 'stale'
    || obj.status !== 'abandoned-not-replayed'
    || !nonEmpty(obj.capability)
    || !(obj.request_id === null || nonEmpty(obj.request_id))
    || !(obj.idempotency_key === null || nonEmpty(obj.idempotency_key))
    || !(obj.created_at === null || (nonEmpty(obj.created_at) && Number.isFinite(Date.parse(obj.created_at))))
    || !nonEmpty(obj.reason)
    || typeof obj.evidence_sha256 !== 'string'
    || !/^sha256:[0-9a-f]{64}$/.test(obj.evidence_sha256)
    || !('evidence' in obj)) {
    return null;
  }
  return {
    schema_version: 1,
    archive_id: obj.archive_id,
    archived_at: obj.archived_at,
    classification: 'stale',
    status: 'abandoned-not-replayed',
    capability: obj.capability,
    request_id: obj.request_id,
    idempotency_key: obj.idempotency_key,
    created_at: obj.created_at,
    reason: obj.reason,
    evidence_sha256: obj.evidence_sha256,
    evidence: obj.evidence,
  };
}

/** The archive row identity derived from its evidence digest. */
export function archiveIdForEvidenceDigest(digest: string): string {
  return `archive-${digest.slice('sha256:'.length, 'sha256:'.length + 16)}`;
}

/**
 * Strict pre-normalization validation of `gatewayRecoveryArchive` (G01).
 *
 * Structural only: digests and request identity need the async pass below.
 */
export function validateRawGatewayRecoveryArchive(value: unknown): RawArchiveValidationResult {
  if (value === undefined) return { ok: true, entries: [] };
  if (!Array.isArray(value)) {
    return { ok: false, reason: 'gatewayRecoveryArchive must be an array.' };
  }
  const entries: ArchivedRecoveryEntryV1[] = [];
  const seenArchiveIds = new Set<string>();
  for (const item of value) {
    const parsed = parseArchivedRecoveryEntry(item);
    if (!parsed) {
      return { ok: false, reason: 'gatewayRecoveryArchive contains a malformed archive entry.' };
    }
    if (seenArchiveIds.has(parsed.archive_id)) {
      return { ok: false, reason: `gatewayRecoveryArchive contains duplicate archive_id: ${parsed.archive_id}.` };
    }
    seenArchiveIds.add(parsed.archive_id);
    entries.push(parsed);
  }
  return { ok: true, entries };
}

/**
 * Complete persisted-archive verification shared by startup and restore
 * (G01a, B03a).
 *
 * Structural validation cannot tell an intact archive from one whose evidence
 * was rewritten while the digest field kept looking valid.  Every row must
 * re-derive its own identity: the digest of its evidence, the archive id
 * derived from that digest, and the request identity carried by the evidence.
 * Duplicate evidence digests, archive ids and request identities all refuse:
 * they mean two different histories claim the same slot.
 */
export async function validatePersistedGatewayRecoveryArchive(
  value: unknown,
): Promise<RawArchiveValidationResult> {
  const structural = validateRawGatewayRecoveryArchive(value);
  if (!structural.ok) return structural;
  const seenDigests = new Set<string>();
  const seenRequestIdentities = new Set<string>();
  for (const row of structural.entries) {
    const digest = await evidenceSha256(row.evidence);
    if (digest !== row.evidence_sha256) {
      return { ok: false, reason: `archive row ${row.archive_id} disagrees with the digest of its evidence.` };
    }
    if (row.archive_id !== archiveIdForEvidenceDigest(digest)) {
      return { ok: false, reason: `archive row ${row.archive_id} disagrees with the identity derived from its evidence.` };
    }
    if (seenDigests.has(digest)) {
      return { ok: false, reason: `gatewayRecoveryArchive contains duplicate evidence digest: ${digest}.` };
    }
    seenDigests.add(digest);

    const entry = await validateGatewayRecoveryRecord(row.evidence);
    if (entry.ok) {
      // Archived stale evidence is history, never an executable or confirmed
      // record; a confirmation would mean the write landed after all.
      if (entry.entry.record.confirmation !== null) {
        return { ok: false, reason: `archive row ${row.archive_id} carries a confirmation and is not archival evidence.` };
      }
      if (entry.entry.envelope.capability !== row.capability
        || entry.entry.envelope.request_id !== row.request_id
        || entry.entry.envelope.idempotency_key !== row.idempotency_key
        || entry.entry.record.created_at !== row.created_at) {
        return { ok: false, reason: `archive row ${row.archive_id} disagrees with the request identity in its evidence.` };
      }
      const requestIdentity = `${entry.entry.envelope.request_id}\u0000${entry.entry.envelope.idempotency_key}`;
      if (seenRequestIdentities.has(requestIdentity)) {
        return { ok: false, reason: `gatewayRecoveryArchive contains duplicate request identity: ${entry.entry.envelope.request_id}.` };
      }
      seenRequestIdentities.add(requestIdentity);
      continue;
    }

    const prepare = validateAiPrepareRecord(row.evidence);
    if (!prepare.ok) {
      return { ok: false, reason: `archive row ${row.archive_id} evidence is neither a Gateway record nor an AI prepare intent.` };
    }
    if (row.capability !== `ai-action-prepare (${prepare.record.action_id})`
      || row.request_id !== prepare.record.request_id
      || row.idempotency_key !== null
      || row.created_at !== prepare.record.created_at) {
      return { ok: false, reason: `archive row ${row.archive_id} disagrees with the request identity in its evidence.` };
    }
    const requestIdentity = `${prepare.record.request_id}\u0000`;
    if (seenRequestIdentities.has(requestIdentity)) {
      return { ok: false, reason: `gatewayRecoveryArchive contains duplicate request identity: ${prepare.record.request_id}.` };
    }
    seenRequestIdentities.add(requestIdentity);
  }
  return { ok: true, entries: structural.entries };
}

/** Validate and return strictly typed non-executable archived entries. */
export function normalizeGatewayRecoveryArchive(value: unknown): ArchivedRecoveryEntryV1[] {
  if (!Array.isArray(value)) return [];
  const entries: ArchivedRecoveryEntryV1[] = [];
  for (const item of value) {
    const parsed = parseArchivedRecoveryEntry(item);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

/** True only when the active state is a confirmed-stale unconfirmed intent eligible for review+archival. */
export function canArchiveStaleRecovery(
  state: GatewayRecoveryState,
): state is Extract<GatewayRecoveryState, { kind: 'restore-blocked' }> {
  if (state.kind !== 'restore-blocked' || state.classification !== 'stale') return false;
  if (state.validatedPrepare !== null) return true;
  return state.validatedEntry !== null && state.validatedEntry.record.confirmation === null;
}

/**
 * The production port. Every transition persists before it is believed, and
 * `begin` is awaited before Core is spawned — the ordering the whole design
 * rests on.
 */
export class SettingsGatewayRecoveryStore extends MemoryGatewayRecoveryStore {
  private status: GatewayRecoveryState = { kind: 'clear' };
  private saveVersion = 0;

  readonly lastDraftDiagnostic?: DraftOwnershipDiagnostic | null;
  private latestDraftDiagnostic: DraftOwnershipDiagnostic | null = null;

  constructor(
    private readonly settings: GatewayRecoverySettingsHost,
    private readonly persist: (
      mode?: SettingsSaveMode,
      verify?: RecoveryPersistenceVerifier,
    ) => Promise<void>,
    private readonly onDraftDiagnostic?: (diagnostic: DraftOwnershipDiagnostic) => void,
    /**
     * The coordinator's uncertainty latch.  Read on every mutating entry so a
     * store instance that outlived a failed publication cannot write over the
     * bytes it could not verify, even if the host forgot to reload.
     */
    private readonly writeUncertainty: () => RecoveryWriteUncertainty | null = () => null,
  ) {
    super(true);
  }

  /**
   * A verifier the host must consult *inside* its save turn.
   *
   * The coordinator runs `verify` after publication and before it releases the
   * queue, so the bytes this store authorizes are the bytes it wrote.  A host
   * that publishes and returns without consulting the verifier would let the
   * store claim an archive row nobody checked, so such a turn is refused
   * (and rolled back) exactly like a failed verification.
   */
  private turnVerification(verify: RecoveryPersistenceVerifier): {
    run: RecoveryPersistenceVerifier;
    assertAuthorized: (phase: 'archived' | 'cleared') => void;
  } {
    let consulted = false;
    let accepted: boolean | null = null;
    return {
      run: async () => {
        consulted = true;
        accepted = await verify();
        return accepted;
      },
      assertAuthorized: (phase) => {
        if (!consulted) {
          throw new Error('The save path did not consult recovery verification; active write block preserved.');
        }
        if (accepted !== true) {
          throw new Error(phase === 'archived'
            ? 'Archive evidence could not be verified on disk; active write block preserved.'
            : 'Cleared recovery slot could not be verified on disk; active write block preserved.');
        }
      },
    };
  }

  /** Refuse every mutating transition while a publication is unverified. */
  private assertWriteAuthority(): void {
    const uncertainty = this.writeUncertainty();
    if (uncertainty) throw new RecoveryWriteAuthorityError(uncertainty);
  }

  get recentDraftDiagnostic(): DraftOwnershipDiagnostic | null {
    return this.latestDraftDiagnostic;
  }

  get unresolved(): boolean {
    return this.status.kind !== 'clear' || this.writeUncertainty() !== null;
  }

  get state(): GatewayRecoveryState {
    return this.status;
  }

  archivedEntries(): readonly ArchivedRecoveryEntryV1[] {
    return normalizeGatewayRecoveryArchive(this.settings.gatewayRecoveryArchive);
  }

  replayable(): GatewayRecoveryEntry | null {
    return this.status.kind === 'record' ? this.status.entry : null;
  }

  /**
   * Read the persisted slot once at startup.
   *
   * An absent setting normalises to clear — existing installations predate the
   * field and have nothing in flight. A *present but malformed* one does not:
   * the raw value stays exactly as written and the store goes blocked, so the
   * evidence survives for Diagnostics and no write process is launched.
   *
   * The archive is validated *first*, before a clear slot is ever authorized
   * (G01a). A `null` active slot beside a corrupt archive is indistinguishable
   * from an interrupted Phase-2 clearance, so clear state is a claim this
   * method may only make once every archived row proves its own identity.
   */
  async load(archiveValidation?: RawArchiveValidationResult): Promise<GatewayRecoveryState> {
    const version = this.saveVersion;
    const archive = archiveValidation
      ?? await validatePersistedGatewayRecoveryArchive(this.settings.gatewayRecoveryArchive);
    if (version !== this.saveVersion) return this.status;
    if (!archive.ok) {
      this.current = null;
      this.saveVersion += 1;
      this.status = {
        kind: 'archive-corrupt',
        error: `gatewayRecoveryArchive failed integrity verification: ${archive.reason}`,
      };
      return this.status;
    }
    const raw = this.settings.gatewayRecovery;
    if (raw === null || raw === undefined) {
      this.current = null;
      this.saveVersion += 1;
      this.status = { kind: 'clear' };
      return this.status;
    }
    const blocked = parseRestoreBlockedRecord(raw);
    if (blocked) {
      if (blocked.restore_blocked === 'malformed') {
        this.current = null;
        this.saveVersion += 1;
        this.status = {
          kind: 'malformed',
          error: blocked.reason || defaultRestoreBlockedMessage('malformed'),
        };
        return this.status;
      }
      const { validatedEntry, validatedPrepare } = await this.validateRestoreEvidence(
        blocked.restore_blocked,
        blocked.evidence,
      );
      if (version !== this.saveVersion || this.settings.gatewayRecovery !== raw) return this.status;
      this.current = null;
      this.saveVersion += 1;
      this.status = {
        kind: 'restore-blocked',
        classification: blocked.restore_blocked,
        error: blocked.reason || defaultRestoreBlockedMessage(blocked.restore_blocked),
        evidence: blocked.evidence,
        validatedEntry,
        validatedPrepare,
      };
      return this.status;
    }
    if (record(raw)?.schema_version === 3) {
      const prepare = validateAiPrepareRecord(raw);
      this.saveVersion += 1;
      this.current = null;
      this.status = prepare.ok
        ? { kind: 'ai-prepare', record: prepare.record }
        : { kind: 'malformed', error: prepare.error };
      return this.status;
    }
    const validated = await validateGatewayRecoveryRecord(raw);
    if (version !== this.saveVersion || this.settings.gatewayRecovery !== raw) return this.status;
    this.saveVersion += 1;
    this.current = validated.ok ? validated.entry : null;
    this.status = validated.ok
      ? { kind: 'record', entry: validated.entry }
      : { kind: 'malformed', error: validated.error };
    return this.status;
  }

  /**
   * Every transition is failure-atomic: memory only keeps a change that the
   * disk actually accepted.
   *
   * The defect this guards against: memory used to be mutated before the save
   * was awaited, so a rejected `data.json` write left the record cleared in
   * memory while disk still held a `prepared` one. The fresh-write gate then
   * reported nothing unresolved and allowed the next write, and the next
   * startup replayed the stale envelope — a gesture already treated as
   * refused could turn into an unexpected canonical write. Snapshotting and
   * restoring on rejection keeps `unresolved` true and new writes blocked.
   */
  protected async write(entry: GatewayRecoveryEntry | null): Promise<void> {
    if (this.status.kind === 'ai-prepare') {
      throw new Error('An AI request preparation is unresolved; nothing was written.');
    }
    await this.writeSlot(
      entry ? entry.record : null,
      entry ? { kind: 'record', entry } : { kind: 'clear' },
      entry,
    );
  }

  /** The persisted AI prepare intent, or null. */
  aiPrepare(): GatewayRecoveryRecordV3 | null {
    return this.status.kind === 'ai-prepare' ? this.status.record : null;
  }

  /** Persist a prepare intent before Core is spawned; awaited, like `begin`. */
  async beginAiPrepare(next: GatewayRecoveryRecordV3): Promise<void> {
    if (this.status.kind !== 'clear') {
      throw new Error('A Gateway write is unresolved; the AI request was not started.');
    }
    const validated = validateAiPrepareRecord(next);
    if (!validated.ok) {
      throw new Error(`Refusing to persist an invalid AI prepare record: ${validated.error}`);
    }
    await this.writeSlot(validated.record, { kind: 'ai-prepare', record: validated.record }, null);
  }

  /** Advance the stored intent; refuses when a different request is stored. */
  async markAiPrepare(
    expected: GatewayRecoveryRecordV3,
    phase: 'recovering' | 'blocked',
    error: GatewayRecoveryErrorV1 | null,
  ): Promise<GatewayRecoveryRecordV3> {
    const stored = this.requiredAiPrepare(expected);
    const next: GatewayRecoveryRecordV3 = { ...stored, phase, last_error: error };
    await this.writeSlot(next, { kind: 'ai-prepare', record: next }, null);
    return next;
  }

  /** Retire the intent once Core has confirmed or definitively refused it. */
  async clearAiPrepare(expected: GatewayRecoveryRecordV3): Promise<void> {
    this.requiredAiPrepare(expected);
    await this.writeSlot(null, { kind: 'clear' }, null);
  }

  private requiredAiPrepare(expected: GatewayRecoveryRecordV3): GatewayRecoveryRecordV3 {
    const stored = this.aiPrepare();
    if (!stored || stored.request_id !== expected.request_id) {
      throw new Error('The stored AI request changed; the older result was ignored.');
    }
    return stored;
  }

  private async validateRestoreEvidence(
    classification: RestoreBlockedKind,
    evidence: unknown,
  ): Promise<{ validatedEntry: GatewayRecoveryEntry | null; validatedPrepare: GatewayRecoveryRecordV3 | null }> {
    let validatedEntry: GatewayRecoveryEntry | null = null;
    let validatedPrepare: GatewayRecoveryRecordV3 | null = null;
    if (classification === 'malformed') return { validatedEntry, validatedPrepare };
    const evidenceRecord = record(evidence);
    if (evidenceRecord && evidenceRecord.schema_version === 3) {
      const prepare = validateAiPrepareRecord(evidenceRecord);
      if (prepare.ok) validatedPrepare = prepare.record;
    } else if (evidence !== null && evidence !== undefined) {
      const validated = await validateGatewayRecoveryRecord(evidence);
      if (validated.ok) validatedEntry = validated.entry;
    }
    return { validatedEntry, validatedPrepare };
  }

  /** Transition `record` or `restore-blocked` evidence into a typed non-executable blocked state. */
  async markRestoreBlocked(
    classification: RestoreBlockedKind,
    evidence: unknown,
    reason?: string,
    expected?: GatewayRecoveryEntry | GatewayRecoveryRecordV3 | unknown,
  ): Promise<void> {
    if (expected !== undefined) {
      if (this.status.kind === 'record') {
        if (this.status.entry !== expected && this.status.entry.record !== expected) {
          throw new Error('The Gateway recovery request changed; the stale reclassification was ignored.');
        }
      } else if (this.status.kind === 'restore-blocked') {
        if (this.status.evidence !== expected && this.status.validatedEntry !== expected && this.status.validatedPrepare !== expected) {
          throw new Error('The restored recovery evidence changed; the update was ignored.');
        }
      }
    }
    const raw = makeRestoreBlockedRecord(classification, evidence, reason);
    const { validatedEntry, validatedPrepare } = await this.validateRestoreEvidence(classification, evidence);
    const nextStatus: GatewayRecoveryState = classification === 'malformed'
      ? { kind: 'malformed', error: reason || defaultRestoreBlockedMessage('malformed') }
      : {
          kind: 'restore-blocked',
          classification,
          error: reason || defaultRestoreBlockedMessage(classification),
          evidence,
          validatedEntry,
          validatedPrepare,
        };
    await this.persistSlotUnchecked(raw, nextStatus, null);
  }

  /** Promote re-verified restore-blocked evidence with a Core-proven receipt to confirmed settlement. */
  async promoteRestoredToConfirmed(
    expectedClassification: 'inconsistent-confirmation' | 'unavailable' | 'stale',
    entry: GatewayRecoveryEntry,
    confirmation: GatewaySuccessV2,
  ): Promise<GatewayRecoveryEntry> {
    if (this.status.kind !== 'restore-blocked'
      || this.status.classification !== expectedClassification
      || this.status.validatedEntry !== entry) {
      throw new Error('The restored recovery evidence changed before Core receipt promotion.');
    }
    asGatewaySuccessV2(confirmation, {
      requestId: entry.envelope.request_id,
      idempotencyKey: entry.envelope.idempotency_key,
      capability: entry.envelope.capability,
    });
    if (entry.record.confirmation && !sameReceiptIdentity(confirmation, entry.record.confirmation)) {
      throw new Error('Core receipt differs from the persisted confirmation.');
    }
    const nextEntry: GatewayRecoveryEntry = {
      record: { ...entry.record, phase: 'confirmed', confirmation, last_error: null },
      envelope: entry.envelope,
    };
    await this.persistSlotUnchecked(nextEntry.record, { kind: 'record', entry: nextEntry }, nextEntry);
    return nextEntry;
  }

  /** Promote clean unconfirmed `unavailable` or `stale` restore evidence to replay-eligible `blocked` after Core proves `current`. */
  async promoteRestoredToBlocked(
    entry: GatewayRecoveryEntry,
    expectedClassification: 'unavailable' | 'stale' = 'unavailable',
  ): Promise<GatewayRecoveryEntry> {
    if (this.status.kind !== 'restore-blocked'
      || this.status.classification !== expectedClassification
      || this.status.validatedEntry !== entry) {
      throw new Error('The restored recovery evidence changed before re-classification.');
    }
    if (entry.record.confirmation !== null) {
      throw new Error('A record carrying a persisted confirmation cannot become replay-eligible.');
    }
    const nextEntry: GatewayRecoveryEntry = {
      record: { ...entry.record, phase: 'blocked', confirmation: null, last_error: null },
      envelope: entry.envelope,
    };
    await this.persistSlotUnchecked(nextEntry.record, { kind: 'record', entry: nextEntry }, nextEntry);
    return nextEntry;
  }

  /** Promote re-verified `unavailable` or `stale` AI prepare evidence to `ai-prepare`. */
  async promoteRestoredPrepare(
    prepare: GatewayRecoveryRecordV3,
    phase: 'recovering' | 'blocked',
    expectedClassification: 'unavailable' | 'stale' = 'unavailable',
  ): Promise<GatewayRecoveryRecordV3> {
    if (this.status.kind !== 'restore-blocked'
      || this.status.classification !== expectedClassification
      || this.status.validatedPrepare !== prepare) {
      throw new Error('The restored AI prepare evidence changed before promotion.');
    }
    const next: GatewayRecoveryRecordV3 = { ...prepare, phase, last_error: null };
    await this.persistSlotUnchecked(next, { kind: 'ai-prepare', record: next }, null);
    return next;
  }

  /**
   * Two-phase durable archival for definitively stale unconfirmed intents (G01, G02):
   * 1) Validate raw archive BEFORE normalization & derive expected identity strictly from active request.
   * 2) Persist archive entry while active slot remains blocked and verify archival + active slot on disk.
   * 3) Persist cleared active slot, verify disk clearance + archive, and ONLY then mark status clear.
   */
  async archiveStaleIntent(
    expectedEvidence: unknown,
    reason: string,
    verifyArchived: (
      entry: ArchivedRecoveryEntryV1,
      phase: 'archived' | 'cleared',
    ) => Promise<boolean>,
  ): Promise<ArchivedRecoveryEntryV1> {
    this.assertWriteAuthority();
    const active = this.status;
    if (active.kind !== 'restore-blocked'
      || active.classification !== 'stale'
      || active.evidence !== expectedEvidence
      || (!active.validatedPrepare && (!active.validatedEntry || active.validatedEntry.record.confirmation !== null))) {
      throw new Error('Only a verified stale unconfirmed intent can be archived.');
    }
    const rawSlot = parseRestoreBlockedRecord(this.settings.gatewayRecovery);
    if (!rawSlot || rawSlot.restore_blocked !== 'stale' || rawSlot.evidence !== expectedEvidence) {
      throw new Error('Active persisted restore-blocked evidence does not match archival request.');
    }

    const startVersion = this.saveVersion;
    const digest = await evidenceSha256(active.evidence);
    if (this.saveVersion !== startVersion || this.status !== active) {
      throw new Error('The Gateway recovery state changed while computing archive identity.');
    }
    const capability = active.validatedEntry
      ? active.validatedEntry.envelope.capability
      : `ai-action-prepare (${active.validatedPrepare!.action_id})`;
    const requestId = active.validatedEntry
      ? active.validatedEntry.envelope.request_id
      : active.validatedPrepare!.request_id;
    const idempotencyKey = active.validatedEntry
      ? active.validatedEntry.envelope.idempotency_key
      : null;
    const createdAt = active.validatedEntry
      ? active.validatedEntry.record.created_at
      : active.validatedPrepare!.created_at;
    const archiveId = archiveIdForEvidenceDigest(digest);

    const previousArchive = structuredClone(this.settings.gatewayRecoveryArchive);
    const restorePreviousArchive = (): void => {
      if (previousArchive === undefined) delete this.settings.gatewayRecoveryArchive;
      else this.settings.gatewayRecoveryArchive = previousArchive;
    };
    const rawArchiveValidation = await validatePersistedGatewayRecoveryArchive(this.settings.gatewayRecoveryArchive);
    if (!rawArchiveValidation.ok) {
      throw new Error(`Archive integrity conflict (${rawArchiveValidation.reason}); active write block preserved.`);
    }
    const rawEntries = rawArchiveValidation.entries;
    const conflictingById = rawEntries.filter((item) => item.archive_id === archiveId);
    const conflictingByDigest = rawEntries.filter((item) => item.evidence_sha256 === digest);
    if (conflictingById.some((item) => item.evidence_sha256 !== digest)
      || conflictingByDigest.some((item) => item.archive_id !== archiveId)
      || conflictingByDigest.length > 1
      || conflictingById.length > 1) {
      throw new Error('Archive integrity conflict for target entry; active write block preserved.');
    }

    const existing = conflictingById[0];
    if (existing) {
      const existingRecomputed = await evidenceSha256(existing.evidence);
      if (this.saveVersion !== startVersion || this.status !== active) {
        throw new Error('The Gateway recovery state changed while verifying existing archive row.');
      }
      if (existing.schema_version !== 1
        || existing.archive_id !== archiveId
        || existing.classification !== 'stale'
        || existing.status !== 'abandoned-not-replayed'
        || existing.capability !== capability
        || existing.request_id !== requestId
        || existing.idempotency_key !== idempotencyKey
        || existing.created_at !== createdAt
        || existing.evidence_sha256 !== digest
        || existingRecomputed !== digest) {
        throw new Error('Existing archive entry metadata or evidence disagrees with active stale request; active write block preserved.');
      }
    }

    const archiveEntry: ArchivedRecoveryEntryV1 = existing ?? {
      schema_version: 1,
      archive_id: archiveId,
      archived_at: new Date().toISOString(),
      classification: 'stale',
      status: 'abandoned-not-replayed',
      capability,
      request_id: requestId,
      idempotency_key: idempotencyKey,
      created_at: createdAt,
      reason,
      evidence_sha256: digest,
      evidence: structuredClone(active.evidence),
    };

    const versionPhase1 = ++this.saveVersion;
    if (!existing) {
      this.settings.gatewayRecoveryArchive = [...rawEntries, archiveEntry];
      try {
        // The archive authority check runs *inside* the serialized save, after
        // publication and before the coordinator may call the bytes verified.
        const turn = this.turnVerification(() => verifyArchived(archiveEntry, 'archived'));
        await this.persist('required-recovery', turn.run);
        turn.assertAuthorized('archived');
      } catch (error: unknown) {
        // A pre-publication failure, or a publication the host proved is not
        // this document, may restore the previous array: nothing durable
        // claims the row.  A durability-only failure keeps it, because those
        // bytes are probably the file; the coordinator latch blocks every
        // writer either way.
        if (this.saveVersion === versionPhase1 && mayRollBack(error)) {
          restorePreviousArchive();
        }
        throw error;
      }
      if (this.saveVersion !== versionPhase1 || this.status !== active) {
        throw new Error('The Gateway recovery state changed while persisting archive evidence.');
      }
    } else {
      // Resuming an interrupted archival writes nothing in this phase, so its
      // authority has to be re-proven by reading the row already on disk.
      const alreadyArchived = await verifyArchived(archiveEntry, 'archived');
      if (this.saveVersion !== versionPhase1 || this.status !== active) {
        throw new Error('The Gateway recovery state changed during archive verification.');
      }
      if (!alreadyArchived) {
        throw new Error('Archive evidence could not be verified on disk; active write block preserved.');
      }
    }

    const previousSlot = this.settings.gatewayRecovery;
    const previousCurrent = this.current;
    const previousStatus = this.status;
    const versionPhase2 = ++this.saveVersion;
    this.settings.gatewayRecovery = null;
    this.current = null;
    // Keep `this.status` blocked until disk persistence AND cleared-slot verification both succeed (G02).
    try {
      // `verifyArchived(..., 'cleared')` is the cleared-slot authority check;
      // it runs inside the same serialized save that published the clearance.
      const turn = this.turnVerification(() => verifyArchived(archiveEntry, 'cleared'));
      await this.persist('required-recovery', turn.run);
      turn.assertAuthorized('cleared');
    } catch (error: unknown) {
      if (this.saveVersion === versionPhase2 && mayRollBack(error)) {
        this.settings.gatewayRecovery = previousSlot;
        this.current = previousCurrent;
        this.status = previousStatus;
      }
      throw error;
    }
    if (this.saveVersion !== versionPhase2 || this.status !== previousStatus) {
      throw new Error('The Gateway recovery state changed while clearing the stale slot.');
    }
    this.status = { kind: 'clear' };
    return archiveEntry;
  }

  private async writeSlot(
    slot: GatewayRecoveryRecord | GatewayRecoveryRecordV3 | null,
    status: GatewayRecoveryState,
    entry: GatewayRecoveryEntry | null,
  ): Promise<void> {
    if (this.status.kind === 'malformed' || this.status.kind === 'restore-blocked'
      || this.status.kind === 'archive-corrupt') {
      throw new Error('An unresolved blocked Gateway recovery record cannot be overwritten; nothing was written.');
    }
    await this.persistSlotUnchecked(slot, status, entry);
  }

  private async persistSlotUnchecked(
    slot: GatewayRecoveryRecord | GatewayRecoveryRecordV3 | RestoreBlockedRecord | null,
    status: GatewayRecoveryState,
    entry: GatewayRecoveryEntry | null,
  ): Promise<void> {
    if (this.status.kind === 'archive-corrupt') {
      throw new Error('The Gateway recovery archive is corrupt; recovery state was not overwritten.');
    }
    const previousSlot = this.settings.gatewayRecovery;
    const previousCurrent = this.current;
    const previousStatus = this.status;
    this.assertWriteAuthority();
    const version = ++this.saveVersion;
    this.settings.gatewayRecovery = slot;
    this.current = entry;
    // Do not expose `{ kind: 'clear' }` until persistence is confirmed durable on disk.
    if (status.kind !== 'clear') {
      this.status = status;
    }
    try {
      await this.persist('required-recovery');
    } catch (error: unknown) {
      // A durability-only failure keeps the intended slot in memory: those
      // bytes are probably the file.  A failure the host proved is a different
      // document restores the previous slot, and the coordinator latch blocks
      // every writer until a restart re-reads the file.
      if (this.saveVersion === version && mayRollBack(error)) {
        this.settings.gatewayRecovery = previousSlot;
        this.current = previousCurrent;
        this.status = previousStatus;
      }
      throw error;
    }
    if (this.saveVersion !== version) {
      throw new Error('The Gateway recovery state changed during the save; the older transition was ignored.');
    }
    this.status = status;
  }

  /**
   * The only path that clears a confirmed write, and it clears the matching
   * draft in the same in-memory update before a single awaited save.
   *
   * Two saves would leave a window in which a crash had erased the recovery
   * evidence but not the draft that belongs to it — the learner would be
   * offered their text back for a write that already landed. For the same
   * reason a rejected save must restore *both* halves: the confirmed record
   * and every draft this settlement cleared, so the learner's text is not
   * silently destroyed by a settlement that never reached disk.
   */
  async settleConfirmed(expected?: GatewayRecoveryEntry): Promise<void> {
    const entry = this.replayable();
    if (!entry && expected === undefined) return;
    this.required(expected);
    if (!entry || entry.record.phase !== 'confirmed') {
      throw new Error('Only a confirmed Gateway request can be settled.');
    }
    this.assertWriteAuthority();
    const previousSlot = this.settings.gatewayRecovery;
    const previousCurrent = this.current;
    const previousStatus = this.status;
    const previousDrafts = structuredClone(this.settings.uiDrafts);
    const version = ++this.saveVersion;

    const draftOwner = entry.record.schema_version === 2 ? entry.record.draft_owner : null;
    clearDraftsOwnedBy(
      this.settings.uiDrafts,
      entry.envelope,
      draftOwner,
      entry.record.created_at,
      (diagnostic) => {
        this.latestDraftDiagnostic = diagnostic;
        this.onDraftDiagnostic?.(diagnostic);
      },
    );
    const postCleanupDrafts = structuredClone(this.settings.uiDrafts);

    this.settings.gatewayRecovery = null;
    this.current = null;
    try {
      await this.persist('required-recovery');
    } catch (error: unknown) {
      // A durability-only published settlement keeps both halves as intended:
      // those bytes are probably the file, and restoring the draft would
      // resurrect text for a write that landed.
      if (!mayRollBack(error)) throw error;
      if (this.saveVersion !== version) throw error;
      this.settings.gatewayRecovery = previousSlot;
      this.current = previousCurrent;
      this.status = previousStatus;

      if (!sameComposerDraft(previousDrafts.inbox, postCleanupDrafts.inbox)
          && sameComposerDraft(this.settings.uiDrafts.inbox, postCleanupDrafts.inbox)) {
        this.settings.uiDrafts.inbox = previousDrafts.inbox;
      }

      if (!sameComposerDraft(previousDrafts.garden, postCleanupDrafts.garden)
          && sameComposerDraft(this.settings.uiDrafts.garden, postCleanupDrafts.garden)) {
        this.settings.uiDrafts.garden = previousDrafts.garden;
      }

      restoreMissing(previousDrafts.unitNotes, postCleanupDrafts.unitNotes,
        this.settings.uiDrafts.unitNotes);
      restoreMissing(previousDrafts.stages, postCleanupDrafts.stages,
        this.settings.uiDrafts.stages);
      restoreMissing(previousDrafts.doneWhen, postCleanupDrafts.doneWhen,
        this.settings.uiDrafts.doneWhen);
      restoreMissing(previousDrafts.abilityDrafts, postCleanupDrafts.abilityDrafts,
        this.settings.uiDrafts.abilityDrafts);

      throw error;
    }
    if (this.saveVersion !== version) {
      throw new Error('The Gateway recovery state changed during settlement; the older result was ignored.');
    }
    this.status = { kind: 'clear' };
  }
}

/**
 * Narrow, unambiguous V1 ability draft retirement when no V2 `draft_owner`
 * exists: matches only when EVERY normalized serialized field and the exact
 * app confirmation/source provenance match one single un-edited draft in
 * `abilityDrafts`. Partial payloads, multi-sibling ambiguity, and newer edits
 * stay untouched.
 */
function findUnambiguousLegacyAbilityDraftId(
  drafts: LearningOSUiDrafts,
  envelope: GatewayRequestV2,
  recordCreatedAt: string | null,
  onDiagnostic?: (diagnostic: DraftOwnershipDiagnostic) => void,
): string | null {
  const payload = envelope.payload;
  const createdMs = recordCreatedAt ? Date.parse(recordCreatedAt) : NaN;
  const matches: string[] = [];

  for (const [id, raw] of Object.entries(drafts.abilityDrafts ?? {})) {
    const draft = asAbilityDraft(raw);
    if (!draft) continue;
    if (Number.isFinite(createdMs)) {
      const updatedMs = Date.parse(draft.updatedAt);
      if (!Number.isFinite(updatedMs) || updatedMs > createdMs) continue;
    }
    if (abilityDraftMatchesPayload(draft, envelope.capability, payload, envelope.idempotency_key)) {
      matches.push(id);
    }
  }

  if (matches.length > 1) {
    onDiagnostic?.({
      code: 'LEGACY_AMBIGUOUS_MATCH',
      capability: envelope.capability,
      ownerId: null,
      reason: 'multiple-matching-legacy-drafts',
    });
    return null;
  }
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Clear only the draft this envelope actually carried.
 *
 * Clearing by capability alone destroys work: a learner who kept typing while
 * the write was in flight would lose the newer text to a success notice about
 * the older one. Every branch compares the draft against the exact payload
 * that travelled, and leaves anything else alone. All of it is idempotent,
 * because live views repeat their own cleanup after `mutate` resolves.
 */
export function clearDraftsOwnedBy(
  drafts: LearningOSUiDrafts,
  envelope: GatewayRequestV2,
  draftOwner: GatewayDraftOwnerRef | null = null,
  recordCreatedAt: string | null = null,
  onDiagnostic?: (diagnostic: DraftOwnershipDiagnostic) => void,
): void {
  const payload = envelope.payload;
  const text = typeof payload.text === 'string' ? payload.text : null;
  const title = typeof payload.title === 'string' ? payload.title : '';

  if (envelope.capability === 'learner.ability-observation.append'
    || envelope.capability === 'ability.candidate.append') {
    if (!draftOwner) {
      const legacyId = findUnambiguousLegacyAbilityDraftId(drafts, envelope, recordCreatedAt, onDiagnostic);
      if (legacyId && drafts.abilityDrafts) delete drafts.abilityDrafts[legacyId];
      return;
    }
    const expectedKind = envelope.capability === 'learner.ability-observation.append'
      ? 'claim'
      : 'connection';
    const current = asAbilityDraft(drafts.abilityDrafts?.[draftOwner.id]);
    if (!current) return;
    if (current.kind !== expectedKind) {
      onDiagnostic?.({
        code: 'DRAFT_OWNERSHIP_MISMATCH',
        capability: envelope.capability,
        ownerId: draftOwner.id,
        reason: 'kind-mismatch',
      });
      return;
    }
    if (current.updatedAt !== draftOwner.updated_at) {
      onDiagnostic?.({
        code: 'DRAFT_OWNERSHIP_MISMATCH',
        capability: envelope.capability,
        ownerId: draftOwner.id,
        reason: 'revision-mismatch',
      });
      return;
    }
    if (!abilityDraftMatchesPayload(current, envelope.capability, payload, envelope.idempotency_key)) {
      onDiagnostic?.({
        code: 'DRAFT_OWNERSHIP_MISMATCH',
        capability: envelope.capability,
        ownerId: draftOwner.id,
        reason: 'payload-mismatch',
      });
      return;
    }
    if (drafts.abilityDrafts) delete drafts.abilityDrafts[draftOwner.id];
    return;
  }

  if (envelope.capability === 'capture.create') {
    // A file capture has no persisted picker state to clear.
    if (text === null) return;
    if (sameComposerDraft(drafts.inbox, { title, text })) {
      drafts.inbox = { title: '', text: '' };
    }
    return;
  }

  if (envelope.capability === 'garden.seed.create') {
    if (text === null) return;
    if (sameComposerDraft(drafts.garden, { title, text })) {
      drafts.garden = { title: '', text: '' };
    }
    return;
  }

  if (envelope.capability === 'unit.note.append') {
    const unitId = typeof payload.unit_id === 'string' ? payload.unit_id : '';
    if (!unitId) return;
    const draft = drafts.unitNotes?.[unitId];
    const trimmedTitle = title.trim();
    const matches = draft && draft.text === text && String(draft.title || '').trim() === trimmedTitle;

    if (matches && drafts.unitNotes) {
      delete drafts.unitNotes[unitId];
    }

    if (!matches || !draft || !draft.recoveredStages) {
      return;
    }

    const stageIds = Array.isArray(payload.stage_id) ? payload.stage_id : [];
    for (const stageId of stageIds) {
      if (typeof stageId === 'string') {
        const provenanceText = draft.recoveredStages[stageId];
        if (provenanceText !== undefined) {
          const currentStage = drafts.stages?.[`${unitId}::${stageId}`];
          if (currentStage && currentStage.text === provenanceText && drafts.stages) {
            delete drafts.stages[`${unitId}::${stageId}`];
          }
        }
      }
    }
    return;
  }

  if (envelope.capability === 'stage.progress.update'
    && payload.status === 'complete') {
    const unitId = typeof payload.unit_id === 'string' ? payload.unit_id : '';
    const stageId = typeof payload.stage_id === 'string' ? payload.stage_id : '';
    if (unitId && stageId && drafts.doneWhen) delete drafts.doneWhen[`${unitId}::${stageId}`];
  }
}

/** The metadata Diagnostics may show. Payload text and paths stay out of it. */
export function gatewayRecoverySummary(
  state: GatewayRecoveryState,
): ReadonlyArray<readonly [string, string]> | null {
  if (state.kind === 'clear') return null;
  if (state.kind === 'malformed') {
    return [
      ['Capability', 'unreadable'],
      ['Phase', 'blocked'],
      ['Validation error', state.error],
    ];
  }
  if (state.kind === 'archive-corrupt') {
    return [
      ['Capability', 'archived history'],
      ['Phase', 'blocked (archive integrity)'],
      ['Validation error', state.error],
    ];
  }
  if (state.kind === 'restore-blocked') {
    const rows: Array<readonly [string, string]> = [
      ['Classification', state.classification],
    ];
    if (state.validatedEntry) {
      const { record: stored, envelope } = state.validatedEntry;
      rows.push(
        ['Capability', envelope.capability],
        ['Phase', 'blocked (non-executable)'],
        ['Created', stored.created_at],
        ['Request ID', envelope.request_id],
        ['Idempotency key', envelope.idempotency_key],
        ['Persisted confirmation', stored.confirmation ? 'present (unverified against Core)' : 'none'],
      );
    } else if (state.validatedPrepare) {
      const stored = state.validatedPrepare;
      rows.push(
        ['Capability', `ai-action-prepare (${stored.action_id})`],
        ['Phase', 'blocked (non-executable)'],
        ['Created', stored.created_at],
        ['Request ID', stored.request_id],
        ['Target', `${stored.target_kind} ${stored.target_id}`],
      );
    } else {
      rows.push(
        ['Capability', 'unreadable'],
        ['Phase', 'blocked (non-executable)'],
      );
    }
    rows.push(['Reason', state.error]);
    return rows;
  }
  if (state.kind === 'ai-prepare') {
    const stored = state.record;
    return [
      ['Capability', `ai-action-prepare (${stored.action_id})`],
      ['Phase', stored.phase],
      ['Created', stored.created_at],
      ['Request ID', stored.request_id],
      ['Target', `${stored.target_kind} ${stored.target_id}`],
      ['Last error', stored.last_error
        ? `${stored.last_error.code}: ${stored.last_error.message}`
        : 'none'],
    ];
  }
  const { record: stored, envelope } = state.entry;
  return [
    ['Capability', envelope.capability],
    ['Phase', stored.phase],
    ['Created', stored.created_at],
    ['Request ID', envelope.request_id],
    ['Idempotency key', envelope.idempotency_key],
    ['Last error', stored.last_error
      ? `${stored.last_error.code}: ${stored.last_error.message}`
      : 'none'],
  ];
}

/** Core settlement facts (D07 UI mode): historical completion of the prior
 * write is distinct from the presence of a valid current projection. Core
 * decides the facts; this only presents them. A historically completed
 * write may still be superseded by newer canonical state. */
export interface ProjectionSettlement {
  readonly writeCompleted: boolean;
  readonly currentSnapshotId: string | null;
  readonly settled: boolean;
  readonly reason: string;
}

export function projectionSettlement(facts: {
  write_completed: boolean; current_snapshot_id: string | null; settled: boolean; reason: string;
}): ProjectionSettlement {
  return {
    writeCompleted: facts.write_completed,
    currentSnapshotId: facts.current_snapshot_id,
    settled: facts.settled,
    reason: facts.reason,
  };
}
