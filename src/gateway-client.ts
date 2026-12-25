import {
  validateAiActionDeliveryPreviewV1,
  validatePracticeContextWire,
  validateProjectionSettlementWire,
  validateUnitMapImportPreviewV1,
} from './contracts/generated/responses.validator.cjs';
import type {
  AiActionDeliveryPreviewV1,
  PracticeContextWire,
  ProjectionSettlementWire,
  UnitMapImportPreviewV1,
} from './contracts/generated/responses.types';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import process from 'node:process';
import type { PlanProfile } from './contracts/plan-template';
import type {
  AbilityCandidatePayloadV1,
  AbilityObservationPayloadV1,
} from './contracts/ability-writes';
import type { JsonRecord, ProjectionRecord } from './contracts/manifest';
import {
  GatewayError, exitCodeOf, structuredError,
  type GatewayResultV1,
} from './contracts/gateway-v1';
import {
  GATEWAY_SCHEMA_VERSION,
  asGatewayFailureV2,
  asGatewayRequestV2,
  asGatewaySuccessV2,
  gatewayApprovalSubject,
  gatewaySubjectSha256,
  gestureUnavailableMessage,
  isDefinitiveNoCommitCode,
  isGestureCapability,
  isRequestScopedCapability,
  isSha256,
  requestArtifactId,
  type GatewayApprovalKindV2,
  type GatewayFailureV2,
  type GatewaySuccessV2,
} from './contracts/gateway-v2';
import {
  MemoryGatewayRecoveryStore,
  sameReceiptIdentity,
  type GatewayDraftOwnerRef,
  type GatewayRecoveryEntry,
  type GatewayRecoveryErrorV1,
  type GatewayRecoveryPort,
  type RestoreVerificationResult,
  type RestoreVerificationStatus,
} from './application/gateway-recovery';
import {
  childAttemptContext,
  diagnosticEvent,
  formatTraceparent,
  newOperationContext,
  type DiagnosticEvent,
  type TraceContext,
} from './infrastructure/trace-context';
import { UI_SESSION_ID } from './infrastructure/los-runtime';

type LosCallback = (
  error: Error | null,
  stdout: string,
  stderr: string,
) => void;

/** Everything the gateway needs from its host: one process runner, one snapshot id. */
interface GatewayHost {
  runLos(args: string[], callback: LosCallback, stdin?: string, traceParent?: string): void;
  /**
   * Optional diagnostic sink (track #2, Phase 2A): receives UI-side span
   * events shaped like Core's records. Absent in production, wired by tests
   * and harnesses. Throwing here must never break a write — the client
   * guards every call.
   */
  diagnostics?(event: DiagnosticEvent): void;
  store: {
    snapshotId: string | null;
    stale?: boolean;
  };
  /**
   * Where an in-flight write is remembered. Optional so a test can exercise
   * transmission alone; the plugin always supplies the persisted store, and
   * `LearningOSUI` is where that wiring is asserted.
   */
  recovery?: GatewayRecoveryPort;
  /** Recovery is never silent — the learner is told before a replay is sent. */
  notify?(message: string): void;
  /** True when startup or settlement left recovery blocked until Diagnostics acts. */
  readonly recoveryBlocked?: boolean;
  /** Non-null when startup settings/archive verification failed closed. */
  recoveryStartupFault?(): unknown;
  /** Non-null when a settings publication left unverified recovery bytes on disk. */
  recoveryWriteUncertainty?(): unknown;
  /** False once this plugin instance has yielded ownership during unload. */
  isLifecycleActive?(): boolean;
  /** Optional root directory for durable structural-edit intent staging (tests). */
  readonly structuralIntentRoot?: string;
}

const STRUCTURAL_INTENT_MARKER = '.learningos-structural-intent.json';
const STRUCTURAL_INTENT_OWNER = 'learningos-ui-structural-intent';

/** Explicit learner-supplied override decisions for a study-map replacement. */
export interface UnitMapImportOverrides {
  readonly intentionalReorder?: string;
  readonly intentionalStateReset?: string;
  readonly retireStages?: readonly string[];
  readonly retireReason?: string;
}

/** The exact file and repository state inspected by the import preflight. */
export interface UnitMapImportReview {
  unitId: string;
  file: string;
  replace: boolean;
  overrides?: UnitMapImportOverrides;
  fileSha256: string;
  expectedSnapshot: string;
  expectedRevisions: Readonly<Record<string, number>>;
  result: Record<string, unknown>;
}

export const GATEWAY_RECOVERY_NOTICE =
  'The Gateway response was interrupted. Replaying the same approved request; '
  + 'no new write will be created.';

export const GATEWAY_RECOVERY_BLOCKED =
  'LearningOS could not confirm whether the previous write landed, so it will '
  + 'not send another. Your draft was kept. Open Diagnostics → Gateway recovery '
  + 'to retry the same request.';

/**
 * What one attempt at a prepared envelope produced.
 *
 * Three outcomes, not two: "it worked", "Core refused before writing anything",
 * and "nobody knows". The third is the one the old code did not have, and
 * collapsing it into either of the others is how one gesture became two writes
 * (collapse into failure, learner retries) or lost a capture (collapse into
 * success, draft cleared).
 */
export type GatewayDispatchOutcome = (
  | { outcome: 'confirmed'; confirmation: GatewaySuccessV2 }
  | { outcome: 'refused'; failure: GatewayFailureV2 }
  | { outcome: 'ambiguous'; error: GatewayRecoveryErrorV1 }
) & { readonly recoveryOwner?: GatewayRecoveryEntry | null };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

let requestCounter = 0;

/** A per-write id, so a response can be matched to the request that caused it. */
function nextRequestId(capability: string): string {
  requestCounter += 1;
  return `req-${capability.replace(/\./g, '-')}-${Date.now()}-${requestCounter}`;
}

function nextIdempotencyKey(requestId: string): string {
  return `idem-${requestId}`;
}

/** A request identity fixed before its payload, for payloads that must name it. */
export interface GatewayIdentity {
  readonly requestId: string;
  readonly idempotencyKey: string;
}

/**
 * Mint the identity a write will be sent under, ahead of the envelope.
 *
 * Most writes never need this: `prepareCapability` mints its own. A confirmed
 * ability claim does, because its payload has to point at its own
 * confirmation, and in this app the confirmation is the request itself.
 */
export function newGatewayIdentity(capability: string): GatewayIdentity {
  const requestId = nextRequestId(capability);
  return { requestId, idempotencyKey: nextIdempotencyKey(requestId) };
}

function expandedLocalPath(filePath: string): string {
  if (filePath === '~') return homedir();
  if (filePath.startsWith(`~${sep}`)) return join(homedir(), filePath.slice(2));
  return filePath;
}

/** Bind a user-selected path to the exact bytes Core is approved to consume. */
async function fileSha256(filePath: string): Promise<string> {
  const bytes = await readFile(expandedLocalPath(filePath));
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function gatewayErrorDetails(value: unknown): {
  message: string;
  code?: string;
  reason?: string;
  retryable?: boolean;
} {
  const response = typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : {};
  const error = typeof response.error === 'object' && response.error !== null
    ? response.error as Record<string, unknown>
    : null;
  if (error) {
    const reason = (error.details as { reason?: unknown } | undefined)?.reason;
    return {
      message: typeof error.message === 'string' && error.message.trim()
        ? error.message.trim()
        : 'LearningOS refused the change; your draft was kept.',
      ...(typeof error.code === 'string' ? { code: error.code } : {}),
      ...(typeof reason === 'string' ? { reason } : {}),
      ...(typeof error.retryable === 'boolean' ? { retryable: error.retryable } : {}),
    };
  }
  return {
    message: typeof response.error === 'string' && response.error.trim()
      ? response.error.trim()
      : 'LearningOS refused the change; your draft was kept.',
  };
}

export class GatewayClient {
  private readonly plugin: GatewayHost;
  private chain: Promise<void>;
  readonly recovery: GatewayRecoveryPort;
  pending: number;
  /**
   * The operation awaiting its settlement event: a confirmation stashes its
   * trace here, and the event is emitted only after the caller reconciles
   * the projection and retires the record (noteSettlementObserved). One slot
   * is enough — the UI serializes writes, so two confirmations can never be
   * unreconciled at once. Restart-path settles carry no trace and stash
   * nothing; their settlement linkage is Phase 3 work.
   */
  private pendingObservation: { trace: TraceContext; requestId: string } | null = null;
  constructor(plugin: GatewayHost) {
    this.plugin = plugin;
    // The write lock lives here, not in a view, because the thing being
    // protected is the single CLI process and the snapshot it was handed.
    this.chain = Promise.resolve();
    this.pending = 0;
    this.recovery = plugin.recovery ?? new MemoryGatewayRecoveryStore();
  }

  private announce(message: string): void {
    if (!this.lifecycleActive()) return;
    this.plugin.notify?.(message);
  }

  private lifecycleActive(): boolean {
    return this.plugin.isLifecycleActive?.() ?? true;
  }

  assertLifecycleActive(): void {
    if (this.lifecycleActive()) return;
    throw new GatewayError(
      'This LearningOS plugin instance has been unloaded; its pending operation was left for the active instance to recover.',
      null,
      { code: 'PLUGIN_UNLOADED', retryable: false },
    );
  }

  /**
   * The global write gate while any earlier transaction is unresolved.
   *
   * `capability()` is not the only mutating route: session closure and the
   * provider-independent AI action commands still use positional CLI calls.
   * Their hosts call this same guard before starting those processes, so
   * recovery cannot be bypassed by choosing a different write surface.
   */
  assertMutationAllowed(): void {
    this.assertLifecycleActive();
    this.assertFreshSnapshot();
    if (
      !this.recovery.unresolved
      && !this.plugin.recoveryBlocked
      && !this.plugin.recoveryStartupFault?.()
      && !this.plugin.recoveryWriteUncertainty?.()
    ) return;
    throw new GatewayError(
      'LearningOS has an unresolved Gateway write and will not start another until it is settled. Open Diagnostics → Gateway recovery.',
      null,
      { code: 'RECOVERY_REQUIRED', retryable: false },
    );
  }

  private assertFreshSnapshot(): void {
    if (this.plugin.store.stale) {
      throw new Error('LearningOS is showing a stale snapshot after a failed refresh; reload it before writing — nothing was written.');
    }
  }

  private assertRecoveryOwner(owner: GatewayRecoveryEntry | null | undefined): void {
    if (owner !== undefined && this.recovery.replayable() !== owner) {
      throw new GatewayError(
        'The Gateway recovery request or phase changed; the older response was ignored.',
        null, { code: 'RECOVERY_REQUIRED', retryable: false },
      );
    }
  }

  /**
   * Serialize every mutation, wherever it was clicked. Failures do not poison
   * the chain: the next task runs regardless of how the previous one settled,
   * but never alongside it.
   */
  enqueue<T>(task: () => T | PromiseLike<T>): Promise<T> {
    this.pending += 1;
    const guarded = () => {
      this.assertLifecycleActive();
      return task();
    };
    const run = this.chain.then(guarded, guarded);
    this.chain = run.then(() => undefined, () => undefined)
      .then(() => { this.pending -= 1; });
    return run;
  }

  get isBusy() { return this.pending > 0; }

  /**
   * Every mutating command answers in JSON. Unreadable or empty output means
   * the write was NOT confirmed, so this must reject: call sites clear
   * UI-owned drafts on resolve, and resolving on garbage would destroy the
   * learner's text behind a success notice. `expectJson: false` is only for
   * the text-reporting commands (`validate`, `generate`).
   */
  call(
    args: string[],
    { expectJson = true, stdin, traceParent }: {
      expectJson?: boolean; stdin?: string; traceParent?: string;
    } = {},
  ): Promise<GatewayResultV1> {
    this.assertLifecycleActive();
    return new Promise((resolve, reject) => {
      this.plugin.runLos(
        args,
        (error: Error | null, stdout: string, stderr: string) => {
        if (!this.lifecycleActive()) {
          reject(new GatewayError(
            'This LearningOS plugin instance was unloaded while Core was finishing; its durable recovery record was left untouched.',
            null,
            { code: 'PLUGIN_UNLOADED', retryable: false },
          ));
          return;
        }
        if (error) {
          // A capability refusal puts its JSON reason on stdout; a CLI --json
          // refusal puts its JSON error object on stderr (6.B.1). Reading
          // stdout || stderr preserves the structured code/retryable/message
          // fields before falling back to plain stderr or Node's error message.
          let refusal: ReturnType<typeof gatewayErrorDetails> | null = null;
          const rawError = String(stdout || '').trim() || String(stderr || '').trim();
          try { refusal = gatewayErrorDetails(JSON.parse(rawError)); }
          catch (_) { /* A non-JSON process failure is reported from stderr below. */ }
          const reason = structuredError(stdout) || structuredError(stderr) || stderr.trim()
            || error.message || String(error);
          reject(new GatewayError(reason, exitCodeOf(error), refusal || {}));
          return;
        }
        const raw = String(stdout ?? '').trim();
        if (!expectJson) { resolve({ ok: true, stdout: raw }); return; }
        if (!raw) {
          reject(new Error('LearningOS wrote nothing back, so the change is unconfirmed. Your draft was kept.'));
          return;
        }
        let parsed = null;
        try { parsed = JSON.parse(raw); }
        catch (_) {
          reject(new Error(`LearningOS answered with unreadable output, so the change is unconfirmed and your draft was kept: ${raw.slice(0, 160)}`));
          return;
        }
        if (!parsed || typeof parsed !== 'object' || parsed.ok === false) {
          const refusal = gatewayErrorDetails(parsed);
          reject(new GatewayError(
            refusal.message,
            exitCodeOf(error),
            refusal,
          ));
          return;
        }
        resolve(parsed);
        },
        stdin,
        traceParent,
      );
    });
  }

  /**
   * The one write shape.
   *
   * Every canonical mutation is a declared capability sent as an envelope, so
   * there is a single call shape, a single response shape and a single error
   * path — instead of one positional signature per command, each with its own
   * flag order to get wrong. The named methods below are porcelain over this.
   */
  capability(
    name: string,
    payload: Record<string, unknown>,
    options: {
      expectedSnapshot?: string;
      expectedRevisions?: Readonly<Record<string, number>>;
      identity?: GatewayIdentity;
      draftOwner?: GatewayDraftOwnerRef | null;
    } = {},
  ): Promise<GatewaySuccessV2> {
    // Every envelope this client sends claims `direct-user-gesture`, because
    // that is honestly what it is. Core admits that claim only where a click
    // is sufficient authority, so a capability outside that set is refused
    // here — with the route back to a permitted write, and before a request
    // identity, a recovery record or a draft-losing round trip exists.
    if (!isGestureCapability(name)) {
      throw new GatewayError(
        gestureUnavailableMessage(name),
        null,
        { code: 'UNCONFIRMED', retryable: false },
      );
    }
    if (options.draftOwner
        && name !== 'learner.ability-observation.append'
        && name !== 'ability.candidate.append') {
      throw new GatewayError(
        `Draft owner metadata cannot bind capability ${name}.`,
        null,
        { code: 'INVALID_REQUEST', retryable: false },
      );
    }
    this.assertFreshSnapshot();
    const expectedSnapshot = options.expectedSnapshot || this.snapshotId();
    if (!isSha256(expectedSnapshot)) {
      throw new GatewayError(
        'LearningOS has no valid sha256 snapshot to guard this change against; nothing was written.',
        null,
        { code: 'INVALID_REQUEST', retryable: false },
      );
    }
    const expectedRevisions = options.expectedRevisions || {};
    if (Object.entries(expectedRevisions).some(
      ([id, revision]) => !id || !Number.isInteger(revision) || revision < 0,
    )) {
      throw new GatewayError(
        'LearningOS has invalid artifact revision guards; nothing was written.',
        null,
        { code: 'INVALID_REQUEST', retryable: false },
      );
    }
    // The guard for these two is derived below from an idempotency key that
    // does not exist yet, so a caller-supplied map cannot be honoured and must
    // not be silently replaced or merged either: quietly discarding a guard the
    // caller asked for is how a stale-revision refusal turns into an
    // unguarded write. Refuse here, before anything is sent.
    if (isRequestScopedCapability(name)
        && Object.keys(expectedRevisions).length > 0) {
      throw new GatewayError(
        `LearningOS guards ${name} against its own request, so it cannot also be guarded against caller-supplied artifact revisions; nothing was written.`,
        null,
        { code: 'INVALID_REQUEST', retryable: false },
      );
    }
    // A second write while the first outcome is unknown is exactly the
    // duplicate this whole path exists to prevent, and it must be refused
    // before the envelope is built rather than after it is sent.
    this.assertMutationAllowed();
    return this.sendCapability(
      name,
      payload,
      expectedSnapshot,
      expectedRevisions,
      options.identity,
      options.draftOwner,
    );
  }

  /**
   * Phase one: build the request, persist it, send nothing.
   *
   * Identity, guards, approval and serialization all happen exactly once here,
   * and the record is durably saved before this returns — so the process that
   * comes next can be interrupted at any point and still be recognisable.
   */
  /** Emit one UI-side event; a throwing sink must never break a write. */
  private diagnose(event: DiagnosticEvent): void {
    try { this.plugin.diagnostics?.(event); } catch (_) { /* sink is best-effort */ }
  }

  async prepareCapability(
    name: string,
    payload: Record<string, unknown>,
    expectedSnapshot: string,
    expectedRevisions: Readonly<Record<string, number>>,
    trace?: TraceContext,
    identity?: GatewayIdentity,
    draftOwner?: GatewayDraftOwnerRef | null,
    approvalKind: GatewayApprovalKindV2 = 'direct-user-gesture',
  ): Promise<string> {
    this.assertLifecycleActive();
    this.assertFreshSnapshot();
    if (approvalKind === 'approved-delivery' && name !== 'ai-action.delivery.apply') {
      throw new GatewayError(
        `approved-delivery approval only applies to ai-action.delivery.apply, not ${name}.`,
        null,
        { code: 'INVALID_REQUEST', retryable: false },
      );
    }
    if (name === 'ai-action.delivery.apply' && approvalKind !== 'approved-delivery') {
      throw new GatewayError(
        'ai-action.delivery.apply requires approved-delivery approval.',
        null,
        { code: 'UNCONFIRMED', retryable: false },
      );
    }
    const requestId = identity?.requestId ?? nextRequestId(name);
    const idempotencyKey = identity?.idempotencyKey ?? nextIdempotencyKey(requestId);
    // Order matters, and it is the whole defect this method once had. A
    // request-scoped guard can only be built once the idempotency key exists,
    // and Core hashes the approval subject over `expected_revisions` — so the
    // map has to be final *before* the subject is hashed, and the identical map
    // has to travel in the envelope. Deriving it afterwards produced a
    // correctly-signed approval for a guard Core never received, and every
    // capture and Garden seed was refused.
    const effectiveRevisions: Readonly<Record<string, number>> =
      isRequestScopedCapability(name)
        ? { [requestArtifactId(name, idempotencyKey)]: 0 }
        : expectedRevisions;
    const subject = gatewayApprovalSubject(
      name,
      expectedSnapshot,
      effectiveRevisions,
      payload,
    );
    const envelope = {
      schema_version: GATEWAY_SCHEMA_VERSION,
      request_id: requestId,
      idempotency_key: idempotencyKey,
      capability: name,
      channel: 'ui',
      expected_snapshot: expectedSnapshot,
      expected_revisions: effectiveRevisions,
      approval: {
        kind: approvalKind,
        subject_sha256: await gatewaySubjectSha256(subject),
      },
      payload,
    };
    const envelopeJson = JSON.stringify(envelope);
    this.assertLifecycleActive();
    this.assertFreshSnapshot();
    const baseRecord = {
      phase: 'prepared' as const,
      created_at: new Date().toISOString(),
      envelope_json: envelopeJson,
      confirmation: null,
      last_error: null,
    };
    await this.recovery.begin(
      draftOwner
        ? { schema_version: 2, ...baseRecord, draft_owner: draftOwner }
        : { schema_version: 1, ...baseRecord },
    );
    if (trace !== undefined) {
      this.diagnose(diagnosticEvent(trace, 'gateway.envelope.prepared', {
        request_id: requestId,
        idempotency_key: envelope.idempotency_key,
        capability: name,
      }));
    }
    return envelopeJson;
  }

  /** The raw process result, before anything has been believed about it. */
  private runRaw(
    args: string[],
    stdin?: string,
    traceParent?: string,
  ): Promise<{ error: Error | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      this.plugin.runLos(args, (error, stdout, stderr) => {
        resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }, stdin, traceParent);
    });
  }

  /**
   * Phase two: send the stored string, byte for byte.
   *
   * It generates nothing. Reconstructing the envelope here — even "identically"
   * — would defeat the point: a rebuilt envelope carries a fresh identity, and
   * Core would treat the retry as a new write.
   */
  async dispatchPreparedEnvelope(
    envelopeJson: string,
    { replayOnly = false, trace }: { replayOnly?: boolean; trace?: TraceContext } = {},
  ): Promise<GatewayDispatchOutcome> {
    this.assertLifecycleActive();
    const owner = this.recovery.replayable();
    if (owner && owner.record.envelope_json !== envelopeJson) {
      throw new GatewayError('The prepared envelope does not own the current recovery request.',
        null, { code: 'RECOVERY_REQUIRED', retryable: false });
    }
    // One physical dispatch, one attempt span. The operation stays stable
    // across a send and its in-session replay (same trace id, fresh span
    // id); a caller without an operation — e.g. recovery after a restart —
    // mints a fresh one rather than borrowing a stale identity.
    const attemptCtx = trace === undefined ? newOperationContext() : childAttemptContext(trace);
    const attempt = formatTraceparent(attemptCtx);
    const received = (result: GatewayDispatchOutcome): GatewayDispatchOutcome => {
      const code = result.outcome === 'refused'
        ? result.failure.error.code
        : result.outcome === 'ambiguous'
          ? result.error.code
          : null;
      this.diagnose(diagnosticEvent(attemptCtx, 'ui.response.received', {
        outcome: result.outcome,
        code,
        replayed: result.outcome === 'confirmed' ? result.confirmation.replayed : false,
      }, attemptCtx.spanId));
      return { ...result, recoveryOwner: owner };
    };
    let envelope: { capability?: unknown; request_id?: unknown; idempotency_key?: unknown };
    try {
      envelope = JSON.parse(envelopeJson);
    } catch (_) {
      return received({
        outcome: 'ambiguous',
        error: { code: 'INVALID_REQUEST', message: 'the prepared envelope is unreadable' },
      });
    }
    const expected = {
      requestId: String(envelope.request_id ?? ''),
      idempotencyKey: String(envelope.idempotency_key ?? ''),
      capability: String(envelope.capability ?? ''),
    };
    const args = ['ui-capability', expected.capability, '--payload-file', '-'];
    if (replayOnly) args.push('--replay-only');
    this.diagnose(diagnosticEvent(attemptCtx, 'gateway.envelope.dispatched', {
      capability: expected.capability,
      request_id: expected.requestId,
      replay_only: replayOnly,
    }, attemptCtx.spanId));
    const { error, stdout, stderr } = await this.runRaw(args, envelopeJson, attempt);
    this.assertLifecycleActive();
    const raw = stdout.trim();
    let parsed: unknown = null;
    let readable = false;
    if (raw) {
      try { parsed = JSON.parse(raw); readable = true; }
      catch (_) { readable = false; }
    }
    if (!readable) {
      return received({
        outcome: 'ambiguous',
        error: {
          code: 'UNREADABLE_RESPONSE',
          message: raw
            ? `LearningOS answered with unreadable output: ${raw.slice(0, 160)}`
            : (stderr.trim() || error?.message || 'LearningOS wrote nothing back.'),
        },
      });
    }
    const failure = asGatewayFailureV2(parsed, expected);
    if (failure) {
      // Only a definitive code retires the record. Everything else — an
      // internal failure, an idempotency conflict, a code this build does not
      // know — leaves the write's fate open, which is the safe reading.
      return received(isDefinitiveNoCommitCode(failure.error.code)
        ? { outcome: 'refused', failure }
        : {
          outcome: 'ambiguous',
          error: { code: failure.error.code, message: failure.error.message },
        });
    }
    let confirmation: GatewaySuccessV2 | null = null;
    try { confirmation = asGatewaySuccessV2(parsed, expected); }
    catch (_) { confirmation = null; }
    if (confirmation && !error) return received({ outcome: 'confirmed', confirmation });
    if (confirmation && error) {
      // Success-shaped JSON from a process that failed contradicts itself; the
      // receipt cannot be trusted and the write cannot be assumed absent.
      return received({
        outcome: 'ambiguous',
        error: {
          code: 'PROCESS_CONTRADICTION',
          message: 'LearningOS printed a receipt but the process reported failure.',
        },
      });
    }
    // Readable, but not a Gateway V2 answer to *this* request. Whatever it is,
    // it does not establish that nothing was written — so the core's own words
    // are carried forward for the learner while the outcome stays open.
    const identity = record(parsed);
    const claimsAnother = identity !== null
      && (typeof identity.request_id === 'string'
        || typeof identity.idempotency_key === 'string')
      && (identity.request_id !== expected.requestId
        || identity.idempotency_key !== expected.idempotencyKey
        || identity.capability !== expected.capability);
    return received({
      outcome: 'ambiguous',
      error: {
        code: claimsAnother ? 'IDENTITY_MISMATCH' : 'UNRECOGNISED_RESPONSE',
        message: structuredError(raw)
          || 'LearningOS answered with a response that does not match this request.',
      },
    });
  }

  /**
   * Phase three: resend what was persisted.
   *
   * Used both for the one in-session replay and for a replay after restart, so
   * there is only one code path that can send a retry, and it can only send the
   * stored string.
   */
  async recoverPreparedEnvelope(
    trace?: TraceContext,
    interruptingError?: GatewayRecoveryErrorV1,
  ): Promise<GatewayDispatchOutcome> {
    this.assertLifecycleActive();
    const entry = this.recovery.replayable();
    if (!entry) {
      return {
        outcome: 'ambiguous',
        recoveryOwner: null,
        error: { code: 'RECOVERY_REQUIRED', message: 'There is no replayable Gateway request.' },
      };
    }
    if (entry.record.confirmation !== null) {
      return {
        outcome: 'ambiguous',
        recoveryOwner: entry,
        error: {
          code: 'CONFIRMATION_PRESENT',
          message: 'A record carrying a persisted confirmation cannot be re-executed; verify its receipt instead.',
        },
      };
    }
    await this.recovery.markRecovering(interruptingError ?? entry.record.last_error, entry);
    const result = await this.dispatchPreparedEnvelope(
      entry.record.envelope_json, trace === undefined ? {} : { trace });
    if (result.outcome !== 'refused') return result;
    /*
     * The refusal proves only that *this replay* wrote nothing. It cannot prove
     * the earlier, interrupted attempt left nothing behind: a killed process or
     * an incomplete rollback can change canonical bytes without reaching the
     * idempotency ledger, after which the exact retry legitimately answers
     * STALE_SNAPSHOT or REVISION_CONFLICT. Clearing here would erase the only
     * evidence and invite a fresh-key duplicate.
     */
    return {
      outcome: 'ambiguous',
      recoveryOwner: result.recoveryOwner ?? null,
      error: {
        code: result.failure.error.code,
        message: `The recovery attempt was refused (${result.failure.error.code}): ${result.failure.error.message}`,
      },
    };
  }

  /**
   * Ask Core to prove a persisted confirmation without running its handler.
   *
   * `data.json` is not an authority boundary: a syntactically valid success
   * body can be corrupted or fabricated there.  Core's idempotency ledger and
   * Receipt V2 are the authority, so startup and Diagnostics retire a stored
   * confirmation only after this read-only lookup returns the exact replay.
   */
  async verifyConfirmedEnvelope(trace?: TraceContext): Promise<GatewayDispatchOutcome> {
    this.assertLifecycleActive();
    const entry = this.recovery.replayable();
    if (!entry || entry.record.confirmation === null) {
      return {
        outcome: 'ambiguous',
        recoveryOwner: entry,
        error: {
          code: 'RECOVERY_REQUIRED',
          message: 'There is no persisted confirmation for Core to verify.',
        },
      };
    }
    const result = await this.dispatchPreparedEnvelope(
      entry.record.envelope_json,
      trace === undefined ? { replayOnly: true } : { replayOnly: true, trace },
    );
    if (result.outcome === 'confirmed' && result.confirmation.replayed) {
      if (!sameReceiptIdentity(result.confirmation, entry.record.confirmation)) {
        return {
          outcome: 'ambiguous',
          recoveryOwner: result.recoveryOwner ?? null,
          error: {
            code: 'CONFIRMATION_CONFLICT',
            message: 'Core returned a different receipt than the persisted confirmation.',
          },
        };
      }
      return result;
    }
    if (result.outcome === 'confirmed') {
      return {
        outcome: 'ambiguous',
        recoveryOwner: result.recoveryOwner ?? null,
        error: {
          code: 'UNVERIFIED_CONFIRMATION',
          message: 'Core returned a non-replay response to a receipt-only lookup.',
        },
      };
    }
    if (result.outcome === 'refused') {
      return {
        outcome: 'ambiguous',
        recoveryOwner: result.recoveryOwner ?? null,
        error: {
          code: result.failure.error.code,
          message: `Core could not verify the persisted receipt (${result.failure.error.code}): ${result.failure.error.message}`,
        },
      };
    }
    return result;
  }

  /** Classify an imported or stored intent without dispatching its capability handler. */
  async verifyRestoredEnvelope(
    entry: { record: { envelope_json: string; confirmation?: GatewaySuccessV2 | null } },
  ): Promise<RestoreVerificationResult> {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(entry.record.envelope_json);
    } catch (_) {
      return { verdict: 'malformed', reason: 'The persisted envelope is not readable JSON.' };
    }
    const envelope = asGatewayRequestV2(parsed);
    if (!envelope) {
      return { verdict: 'malformed', reason: 'The persisted envelope is not a complete Gateway V2 request.' };
    }
    const recomputed = await gatewaySubjectSha256(gatewayApprovalSubject(
      envelope.capability,
      envelope.expected_snapshot,
      envelope.expected_revisions,
      envelope.payload,
    ));
    if (recomputed !== envelope.approval.subject_sha256) {
      return { verdict: 'malformed', reason: 'The persisted envelope no longer matches the approval it carries.' };
    }

    const result = await this.dispatchPreparedEnvelope(entry.record.envelope_json, { replayOnly: true });
    if (result.outcome === 'confirmed') {
      if (!result.confirmation.replayed) {
        return {
          verdict: 'malformed',
          reason: 'Core returned a non-replay response to a receipt-only lookup.',
        };
      }
      if (entry.record.confirmation && !sameReceiptIdentity(result.confirmation, entry.record.confirmation)) {
        return {
          verdict: 'conflict',
          confirmation: result.confirmation,
          reason: 'Core receipt differs from the persisted confirmation.',
        };
      }
      return { verdict: 'committed', confirmation: result.confirmation };
    }
    if (result.outcome === 'refused') {
      const { code, message, details } = result.failure.error;
      if (code === 'UNCONFIRMED') {
        if (details?.receipt_absent === true && typeof details.guards_current === 'boolean') {
          return details.guards_current
            ? { verdict: 'current' }
            : { verdict: 'stale', reason: message || 'Core guards no longer match the stored request.' };
        }
        return {
          verdict: 'malformed',
          reason: message || 'Core returned incomplete receipt-absence details.',
        };
      }
      return { verdict: 'malformed', reason: `${code}: ${message}` };
    }
    if (result.error.code === 'IDEMPOTENCY_CONFLICT') {
      return { verdict: 'conflict', reason: `${result.error.code}: ${result.error.message}` };
    }
    return { verdict: 'unavailable', reason: `${result.error.code}: ${result.error.message}` };
  }

  /** Classify an imported intent without dispatching its capability handler. */
  async inspectRestoredEnvelope(
    entry: { record: { envelope_json: string; confirmation?: GatewaySuccessV2 | null } },
  ): Promise<RestoreVerificationStatus> {
    return (await this.verifyRestoredEnvelope(entry)).verdict;
  }

  /**
   * The shared write path for every V2 porcelain method.
   *
   * One ambiguous result buys exactly one visible replay. A second ambiguity
   * blocks: looping in the background is how an interrupted write becomes many,
   * and a blocked record deliberately does not retry itself on the next launch.
   */
  private async sendCapability(
    name: string,
    payload: Record<string, unknown>,
    expectedSnapshot: string,
    expectedRevisions: Readonly<Record<string, number>>,
    identity?: GatewayIdentity,
    draftOwner?: GatewayDraftOwnerRef | null,
    approvalKind: GatewayApprovalKindV2 = 'direct-user-gesture',
  ): Promise<GatewaySuccessV2> {
    // One operation for the send and its in-session replay: the same trace
    // id reaches Core on every event and both attempts, each attempt with
    // its own span id.
    const operation = newOperationContext();
    const envelopeJson = await this.prepareCapability(
      name, payload, expectedSnapshot, expectedRevisions, operation, identity, draftOwner, approvalKind,
    );
    let result = await this.dispatchPreparedEnvelope(envelopeJson, { trace: operation });
    if (result.outcome === 'ambiguous') {
      this.announce(GATEWAY_RECOVERY_NOTICE);
      this.assertRecoveryOwner(result.recoveryOwner);
      result = await this.recoverPreparedEnvelope(operation, result.error);
    }
    return this.settle(result, operation);
  }

  /**
   * Emit the settlement event for a confirmed write the caller has reconciled.
   *
   * settle() deliberately emits nothing for a confirmation: a receipt says
   * Core published, not that this vault observed. The retire act — main.ts
   * reloading the store and clearing the record, mirrored by harnesses —
   * calls here, so `observed` reports the reconciliation that actually
   * happened. A stale or missing stash (restart path, or a confirmation for
   * a different request) emits nothing rather than joining the wrong stream.
   */
  noteSettlementObserved(confirmation: GatewaySuccessV2): void {
    const pending = this.pendingObservation;
    this.pendingObservation = null;
    if (pending === null || confirmation.request_id !== pending.requestId) return;
    const observed = this.plugin.store.snapshotId;
    this.diagnose(diagnosticEvent(pending.trace, 'recovery.settled', {
      outcome: 'confirmed',
      code: null,
      snapshot_after: confirmation.snapshot_after,
      observed_snapshot: observed,
      observed: observed === confirmation.snapshot_after,
    }));
  }

  /** Turn one settled outcome into the record state and the caller's answer. */
  async settle(result: GatewayDispatchOutcome, trace?: TraceContext): Promise<GatewaySuccessV2> {
    this.assertLifecycleActive();
    this.assertRecoveryOwner(result.recoveryOwner);
    const owner = result.recoveryOwner ?? this.recovery.replayable() ?? undefined;
    if (owner && result.outcome === 'refused'
        && (result.failure.request_id !== owner.envelope.request_id
          || result.failure.idempotency_key !== owner.envelope.idempotency_key
          || result.failure.capability !== owner.envelope.capability)) {
      throw new GatewayError('The refusal does not belong to the current Gateway request.',
        null, { code: 'RECOVERY_REQUIRED', retryable: false });
    }
    // Without an operation there is no stream to join: restart-path callers
    // settle here with none, and their settlement linkage is Phase 3 work.
    const terminal = (name: string, outcome: string, code: string | null): void => {
      if (trace === undefined) return;
      this.diagnose(diagnosticEvent(trace, name, {
        outcome,
        code,
        snapshot_after: null,
        observed_snapshot: this.plugin.store.snapshotId,
        observed: false,
      }));
    };
    if (result.outcome === 'confirmed') {
      // Not cleared here, and no event either: a receipt is not yet an
      // observation. The record is retired only after the projection has
      // been reconciled with it, and the settled event is emitted there.
      await this.recovery.markConfirmed(result.confirmation, owner);
      this.pendingObservation = trace === undefined
        ? null
        : { trace, requestId: result.confirmation.request_id };
      return result.confirmation;
    }
    if (result.outcome === 'refused') {
      await this.recovery.discardRefused(owner);
      // A definitive refusal is actually settled: nothing was written and
      // nothing stays pending, so no observation is owed.
      terminal('recovery.settled', 'refused', result.failure.error.code);
      throw new GatewayError(
        result.failure.error.message,
        null,
        {
          code: result.failure.error.code,
          retryable: result.failure.error.retryable,
        },
      );
    }
    await this.recovery.markBlocked(result.error, owner);
    // Blocked is the opposite of settled: the record stays and waits for the
    // learner, so it joins the stream under its own name.
    terminal('recovery.blocked', 'blocked', result.error.code);
    throw new GatewayError(
      // The last thing Core said travels with the refusal. The learner cannot
      // act on "unknown", but they can act on the sentence underneath it.
      `${GATEWAY_RECOVERY_BLOCKED}\nLast response: ${result.error.message}`,
      null,
      { code: 'RECOVERY_BLOCKED', retryable: false },
    );
  }

  /**
   * The snapshot guard is what makes a write refusable, so a missing snapshot
   * id must stop the write rather than travel to the CLI as the string
   * "null" — which would be compared against a real snapshot and refused with
   * a misleading message, or worse, matched by accident.
   */
  snapshotId(): string {
    this.assertFreshSnapshot();
    const snapshotId = this.plugin.store.snapshotId;
    if (!snapshotId) {
      throw new Error('LearningOS has no loaded snapshot to guard this change against; nothing was written.');
    }
    return snapshotId;
  }

  /** Positional-flag form, kept for the commands that are not capabilities. */
  guard(): string[] {
    return ['--expected-snapshot', this.snapshotId()];
  }

  // ---- porcelain: each is one declared capability, nothing more ----------
  saveNote(unitId: string, stageId: string, text: string,
    expectedRevisions: Readonly<Record<string, number>> = {}) {
    return this.capability('stage.note.write',
      { unit_id: unitId, stage_id: stageId, text, replace: true },
      { expectedRevisions });
  }
  async saveUnitNote(
    unitId: string,
    {
      title = '',
      text,
      stageIds = [],
      filePaths = [],
    }: {
      title?: string;
      text: string;
      stageIds?: readonly string[];
      filePaths?: readonly string[];
    },
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    const payload: Record<string, unknown> = { unit_id: unitId, text };
    if (String(title).trim()) payload.title = String(title).trim();
    if (stageIds.length) payload.stage_id = [...stageIds];
    if (filePaths.length) {
      payload.attachment = [...filePaths];
      payload.attachment_sha256 = await Promise.all(filePaths.map(fileSha256));
    }
    return this.capability('unit.note.append', payload, { expectedRevisions });
  }
  progress(unitId: string, stageId: string, status: string,
    expectedRevisions: Readonly<Record<string, number>> = {}) {
    return this.capability('stage.progress.update',
      { unit_id: unitId, stage_id: stageId, status }, { expectedRevisions });
  }
  sourceSelection(
    unitId: string,
    sourceId: string,
    locator: string,
    purpose: string,
    selected: boolean,
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    return this.capability(
      'unit.source-selection.set',
      {
        unit_id: unitId,
        source_id: sourceId,
        locator,
        action: selected ? 'select' : 'remove',
        ...(selected ? { purpose } : {}),
      },
      { expectedRevisions },
    );
  }
  feedback(
    unitId: string,
    stageId: string,
    sourceId: string,
    feedback: string,
    // ADR-009: when the rated resource has its own identity, narrow the
    // judgment to it. source_id stays required so provenance survives —
    // course → paper → verdict, never a paper severed from its bundle.
    // Omitted (undefined) means source-level feedback, the pre-v3 shape.
    resourceId?: string | null,
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    return this.capability('source.feedback.record', {
      unit_id: unitId,
      stage_id: stageId,
      source_id: sourceId,
      feedback,
      ...(resourceId ? { resource_id: resourceId } : {}),
    }, { expectedRevisions });
  }
  detour(
    unitId: string,
    stageId: string,
    title: string,
    classification = 'required-now',
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    return this.capability('detour.create',
      { unit_id: unitId, stage_id: stageId, title, classification },
      { expectedRevisions });
  }
  resolveDetour(
    unitId: string,
    detourId: string,
    resolution = '',
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    const payload: Record<string, unknown> = { unit_id: unitId, detour_id: detourId };
    if (resolution) payload.resolution = resolution;
    return this.capability('detour.resolve', payload, { expectedRevisions });
  }
  async attach(
    unitId: string,
    stageId: string,
    filePath: string,
    label = '',
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    const payload: Record<string, unknown> = {
      unit_id: unitId,
      stage_id: stageId,
      file: filePath,
      file_sha256: await fileSha256(filePath),
    };
    if (label) payload.label = label;
    return this.capability('stage.attachment.add', payload, { expectedRevisions });
  }
  captureText(text: string, title = '') {
    const payload: Record<string, unknown> = { text };
    if (title) payload.title = title;
    return this.capability('capture.create', payload);
  }
  async captureFile(filePath: string) {
    return this.capability('capture.create', {
      file: filePath,
      file_sha256: await fileSha256(filePath),
    });
  }
  createGardenSeed(
    text: string,
    title = '',
  ) {
    const payload: Record<string, unknown> = { text };
    if (title.trim()) payload.title = title.trim();
    return this.capability(
      'garden.seed.create',
      payload,
    );
  }
  /**
   * Save one of the learner's own Atlas questions (ADR-017).
   *
   * Artifact-scoped, not request-scoped: the note id is the artifact, so the
   * write is guarded against that note's current revision and a stale view
   * refuses rather than overwrites. Core preserves the original target and the
   * learner's wording; this only ever carries the fields the caller names, so
   * resolving a question cannot silently rewrite its text.
   */
  saveAtlasQuestion(
    question: Readonly<Record<string, unknown>>,
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    return this.capability(
      'atlas.question.save',
      { question: { ...question } },
      { expectedRevisions },
    );
  }
  /**
   * Apply explicitly authored changes to the concept relation registry
   * (ADR-017 decision 1).
   *
   * Core takes only `add`, `replace` and `remove` and matches every `old` row
   * exactly and uniquely, so an edit made from a stale screen is refused rather
   * than resolved by guessing. The whole batch commits or none of it does.
   */
  changeConceptRelations(
    operations: readonly Readonly<Record<string, unknown>>[],
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    return this.capability(
      'concept.relations.change',
      { change: { operations: operations.map((operation) => ({ ...operation })) } },
      { expectedRevisions },
    );
  }
  recordPracticeVerification(
    record: Readonly<Record<string, unknown>>,
    context: PracticeContextWire,
    identity?: GatewayIdentity,
  ) {
    return this.capability('practice.verification.record', { record }, {
      expectedSnapshot: context.snapshot_id,
      expectedRevisions: {
        'registry-practice-index': context.practice_index_revision,
        [context.note_id]: context.note_revision,
      },
      ...(identity ? { identity } : {}),
    });
  }

  /**
   * Read Aram's private mark for one topic or lecture point from Core's
   * `inspect` answer. `generated/manifest.json` is public data and carries no
   * private marks, so this is the read that tells the button its state.
   */
  async inspectUnderstood(target: string): Promise<string | null> {
    const raw = await this.call(['inspect', '--json', target]) as unknown as Record<string, unknown>;
    const value = raw.understood_on;
    return typeof value === 'string' && value ? value : null;
  }

  /**
   * Set or remove one private "Understood" mark through the app's UI ingress.
   *
   * Core answers success without a transaction receipt because nothing in Core
   * changes; the private study journal is the record. This path therefore does
   * not write a Gateway recovery record: the handler is idempotent (setting the
   * same target and state twice is the same mark), and an interrupted reply is
   * settled by the next render's read.
   */
  async setUnderstood(
    target: string,
    understood: boolean,
  ): Promise<{ target: string; understood: boolean; understood_on: string | null }> {
    this.assertLifecycleActive();
    const requestId = nextRequestId('understood.set');
    const idempotencyKey = nextIdempotencyKey(requestId);
    const expectedSnapshot = this.snapshotId();
    const payload = { target, understood };
    const subject = gatewayApprovalSubject('understood.set', expectedSnapshot, {}, payload);
    const envelope = {
      schema_version: GATEWAY_SCHEMA_VERSION,
      request_id: requestId,
      idempotency_key: idempotencyKey,
      capability: 'understood.set',
      channel: 'ui',
      expected_snapshot: expectedSnapshot,
      expected_revisions: {},
      approval: {
        kind: 'direct-user-gesture',
        subject_sha256: await gatewaySubjectSha256(subject),
      },
      payload,
    };
    this.assertFreshSnapshot();
    this.assertMutationAllowed();
    const outcome = await new Promise<{ error: Error | null; stdout: string; stderr: string }>((resolve) => {
      this.plugin.runLos(
        ['ui-capability', 'understood.set', '--payload-file', '-'],
        (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }),
        JSON.stringify(envelope),
      );
    });
    let parsed: unknown = null;
    try { parsed = JSON.parse(outcome.stdout.trim()); } catch (_) { parsed = null; }
    const body = record(parsed);
    if (body && body.ok === true
        && body.request_id === requestId
        && body.idempotency_key === idempotencyKey
        && body.capability === 'understood.set') {
      const result = record(body.result) ?? {};
      return {
        target: typeof result.target === 'string' ? result.target : target,
        understood: result.understood === true,
        understood_on: typeof result.understood_on === 'string' && result.understood_on
          ? result.understood_on : null,
      };
    }
    const details = gatewayErrorDetails(parsed);
    const fallback = outcome.stderr.trim() || outcome.error?.message
      || 'LearningOS did not confirm the mark.';
    throw new GatewayError(details.message || fallback, null, { code: details.code ?? 'UNCONFIRMED', retryable: false });
  }

  prepareShelving(unitId: string,
    expectedRevisions: Readonly<Record<string, number>> = {}) {
    return this.capability('review.prepare', { unit_id: unitId }, { expectedRevisions });
  }
  applyShelving(unitId: string, selected: readonly string[],
    expectedRevisions: Readonly<Record<string, number>> = {}) {
    return this.capability('review.apply',
      { unit_id: unitId, selected: [...selected] },
      { expectedRevisions });
  }
  endSession(commitMessage: string | null = null, push = false) {
    // A review still publishes the projection, so it is a mutation even
    // without a commit message — but it never closes: Core keeps this UI's
    // ownership ledger until an explicit commit (or --close), so the modal's
    // review-then-commit sequence stages exactly the reviewed list.
    // The explicit session id scopes every call to this UI's ledger: without
    // it a review here would report an agent's unclaimed rows, and a commit
    // here would stage them.
    this.assertMutationAllowed();
    const args = ['session-end', '--session-id', UI_SESSION_ID];
    if (commitMessage) args.push('--commit-message', commitMessage);
    if (push) args.push('--push');
    args.push('--json');
    return this.call(args);
  }

  /**
   * Read-only preview measuring exact delivery/artifact digests, snapshot,
   * and expected revisions before applying an approved AI delivery.
   */
  async previewDelivery(deliveryId: string): Promise<AiActionDeliveryPreviewV1> {
    const trimmed = deliveryId.trim();
    if (!trimmed) {
      throw new GatewayError(
        'An approved AI delivery requires a non-empty delivery id.',
        null,
        { code: 'INVALID_REQUEST', retryable: false },
      );
    }
    const raw: unknown = await this.call(['ai-action-apply-preview', trimmed, '--json']);
    if (!validateAiActionDeliveryPreviewV1(raw) || raw.delivery_id !== trimmed) {
      throw new GatewayError(
        'LearningOS could not provide a complete, bound AI delivery preview. Nothing was applied.',
        null,
        { code: 'UNCONFIRMED', retryable: false },
      );
    }
    return raw;
  }

  /**
   * Apply an approved AI delivery over Gateway V2 using a previewed
   * `(expected_snapshot, expected_revisions, delivery_sha256, artifact_sha256)` subject.
   */
  async applyApprovedDelivery(
    deliveryId: string,
    preview?: AiActionDeliveryPreviewV1,
  ): Promise<GatewaySuccessV2> {
    this.assertLifecycleActive();
    this.assertFreshSnapshot();
    this.assertMutationAllowed();
    const reviewed = preview ?? await this.previewDelivery(deliveryId);
    if (!validateAiActionDeliveryPreviewV1(reviewed) || reviewed.delivery_id !== deliveryId.trim()) {
      throw new GatewayError(
        'LearningOS has no complete AI delivery preview to approve. Nothing was applied.',
        null,
        { code: 'UNCONFIRMED', retryable: false },
      );
    }
    const payload: Record<string, unknown> = {
      delivery_id: reviewed.delivery_id,
      delivery_sha256: reviewed.delivery_sha256,
      artifact_sha256: { ...reviewed.artifact_sha256 },
    };
    return this.sendCapability(
      'ai-action.delivery.apply',
      payload,
      reviewed.expected_snapshot,
      reviewed.expected_revisions,
      undefined,
      undefined,
      'approved-delivery',
    );
  }

  /**
   * Apply a study map that has already been through the SOP's coverage audit.
   * The interface carries the reviewed file's path and exact content digest.
   * Core reads it once, verifies those approved bytes, checks them against the
   * creation template and study-map schema, and refuses it as a whole. Gate 1
   * stays where the SOP put it — this applies a reviewed result; it does not
   * skip the review.
   */
  async importUnitMap(review: UnitMapImportReview) {
    if (!isSha256(review.fileSha256) || !isSha256(review.expectedSnapshot)) {
      await this.discardStructuralReview(review).catch(() => {});
      throw new Error('Check this map again before importing; its review has no valid binding.');
    }
    let current: string;
    try {
      current = await fileSha256(review.file);
    } catch {
      await this.discardStructuralReview(review).catch(() => {});
      throw new Error('The map file changed after review. Check it again before importing.');
    }
    if (current !== review.fileSha256) {
      await this.discardStructuralReview(review).catch(() => {});
      throw new Error('The map file changed after review. Check it again before importing.');
    }
    const intentionalReorder = review.overrides?.intentionalReorder?.trim();
    const intentionalStateReset = review.overrides?.intentionalStateReset?.trim();
    const retireStages = (review.overrides?.retireStages ?? [])
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    const retireReason = review.overrides?.retireReason?.trim();
    try {
      const result = await this.capability('unit.map.import', {
        unit_id: review.unitId,
        file: review.file,
        file_sha256: review.fileSha256,
        ...(review.replace ? { replace: true } : {}),
        ...(intentionalReorder ? { intentional_reorder: intentionalReorder } : {}),
        ...(intentionalStateReset ? { intentional_state_reset: intentionalStateReset } : {}),
        ...(retireStages.length > 0 ? { retire_stage: retireStages } : {}),
        ...(retireReason ? { retire_reason: retireReason } : {}),
      }, { expectedRevisions: review.expectedRevisions, expectedSnapshot: review.expectedSnapshot });
      // The temp intent file must survive an interrupted response (recovery
      // replays the same envelope), so it is removed only once no unresolved
      // recovery record remains. User-selected files never match the structural
      // prefix and are never removed here.
      if (!this.recovery.unresolved && !this.plugin.recoveryBlocked) {
        await this.discardStructuralReview(review).catch(() => {});
      }
      return result;
    } catch (error) {
      if (!this.recovery.unresolved && !this.plugin.recoveryBlocked) {
        await this.discardStructuralReview(review).catch(() => {});
      }
      throw error;
    }
  }

  private structuralIntentsRoot(): string {
    const configured = this.plugin.structuralIntentRoot?.trim()
      || process.env.LOS_UI_STRUCTURAL_INTENTS_DIR?.trim();
    if (configured) return configured;
    const xdgState = process.env.XDG_STATE_HOME?.trim();
    return join(xdgState || join(homedir(), '.local', 'state'), 'learningos', 'ui-structural-intents');
  }

  /**
   * Best-effort removal of a UI-owned structural-intent directory.
   * Refuses symlinks, directories outside the structural-intents root, and
   * directories without a matching ownership marker so user files or shared
   * temp dirs are never deleted.
   */
  async discardStructuralReview(review: Pick<UnitMapImportReview, 'file'>): Promise<void> {
    if (basename(review.file) !== 'intent.json') return;
    const dir = dirname(review.file);
    const dirStat = await lstat(dir).catch(() => null);
    if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
    const fileStat = await lstat(review.file).catch(() => null);
    if (fileStat?.isSymbolicLink()) return;
    const markerPath = join(dir, STRUCTURAL_INTENT_MARKER);
    const markerStat = await lstat(markerPath).catch(() => null);
    if (!markerStat || !markerStat.isFile() || markerStat.isSymbolicLink()) return;
    let marker: Record<string, unknown>;
    try {
      marker = JSON.parse(new TextDecoder().decode(await readFile(markerPath))) as Record<string, unknown>;
    } catch {
      return;
    }
    if (
      marker.owner !== STRUCTURAL_INTENT_OWNER
      || marker.schema_version !== 1
      || marker.file !== 'intent.json'
      || typeof marker.file_sha256 !== 'string'
    ) {
      return;
    }
    if (fileStat) {
      if (!fileStat.isFile()) return;
      const actualSha = await fileSha256(review.file).catch(() => null);
      if (actualSha !== marker.file_sha256) return;
    }
    const realRoot = await realpath(this.structuralIntentsRoot()).catch(() => null);
    const realDir = await realpath(dir).catch(() => null);
    if (!realRoot || !realDir || dirname(realDir) !== realRoot) return;
    await rm(realDir, { recursive: true, force: true });
  }

  /**
   * Read-only study-map replacement discovery (`unit-map-import-preview`).
   * Surfaces required string override reasons, stage retirements, and shadow
   * errors before `unit-map-import --check` refuses replacement.
   */
  async previewUnitMapImport(
    unitId: string,
    file: string,
    replace = false,
    overrides: UnitMapImportOverrides = {},
  ): Promise<UnitMapImportPreviewV1> {
    const digest = await fileSha256(file);
    const args = ['unit-map-import-preview', unitId, '--file', file, '--file-sha256', digest];
    if (replace) args.push('--replace');
    if (overrides.intentionalReorder?.trim()) {
      args.push('--intentional-reorder', overrides.intentionalReorder.trim());
    }
    if (overrides.intentionalStateReset?.trim()) {
      args.push('--intentional-state-reset', overrides.intentionalStateReset.trim());
    }
    for (const stageId of overrides.retireStages ?? []) {
      if (stageId.trim()) args.push('--retire-stage', stageId.trim());
    }
    if (overrides.retireReason?.trim()) {
      args.push('--retire-reason', overrides.retireReason.trim());
    }
    args.push('--json');
    const raw: unknown = await this.call(args);
    if (!validateUnitMapImportPreviewV1(raw)
      || raw.unit_id !== unitId
      || raw.file_sha256 !== digest) {
      throw new Error('LearningOS could not provide a complete, bound no-write map preview. Nothing was imported.');
    }
    return raw;
  }

  /**
   * The no-write preflight that has to run before an import is approved.
   *
   * Core's `--check` prints the concrete replacement diff and writes nothing.
   * Naming a file is not approval to import it — the learner approves *this
   * diff*, which is what makes the Import control an explicit review rather
   * than a file picker with consequences (review
   * `workbench/audits/repair-review-2026-09-13`, D1). No snapshot guard:
   * nothing is written, so there is nothing to guard against.
   */
  async checkUnitMapImport(
    unitId: string,
    file: string,
    replace = false,
    overrides: UnitMapImportOverrides = {},
  ): Promise<UnitMapImportReview> {
    const digest = await fileSha256(file);
    const args = ['unit-map-import', unitId, '--file', file,
      '--file-sha256', digest, '--check'];
    if (replace) args.push('--replace');
    if (overrides.intentionalReorder?.trim()) {
      args.push('--intentional-reorder', overrides.intentionalReorder.trim());
    }
    if (overrides.intentionalStateReset?.trim()) {
      args.push('--intentional-state-reset', overrides.intentionalStateReset.trim());
    }
    for (const stageId of overrides.retireStages ?? []) {
      if (stageId.trim()) args.push('--retire-stage', stageId.trim());
    }
    if (overrides.retireReason?.trim()) {
      args.push('--retire-reason', overrides.retireReason.trim());
    }
    args.push('--json');
    const result = record(await this.call(args));
    const revisions = record(result?.expected_revisions);
    const studyMapId = typeof result?.study_map_id === 'string' && result.study_map_id.length > 0
      ? result.study_map_id
      : null;
    if (!result || result.ok !== true || result.mode !== 'check'
      || result.canonical_files_written !== 0 || !record(result.diff)
      || result.unit_id !== unitId || result.file_sha256 !== digest
      || !isSha256(result.snapshot_id) || !revisions
      || !studyMapId
      || !Object.values(revisions).every(v => typeof v === 'number' && Number.isInteger(v) && v >= 0)
      || !(unitId in revisions) || !(studyMapId in revisions)) {
      throw new Error('LearningOS could not provide a complete, bound no-write review. Nothing was imported.');
    }
    return {
      unitId,
      file,
      replace,
      overrides: { ...overrides },
      fileSha256: digest,
      expectedSnapshot: result.snapshot_id,
      expectedRevisions: revisions as Record<string, number>,
      result,
    };
  }

  /** Read-only temporary Unit-stage order, pinned to the displayed snapshot. */
  studySequence(unitId: string, stageIds: readonly string[], expectedSnapshot: string) {
    return this.call(['study-sequence', unitId, '--stage-ids-json', JSON.stringify(stageIds), '--expected-snapshot', expectedSnapshot, '--json']);
  }

  /** Temporary intent only; canonical state is written exclusively by Core.
   * Keep the file for the recovery envelope if a response is interrupted.
   * It contains no copied learner notes or unchanged plan records. */
  async checkStructuralEdit(unitId: string, edit: Record<string, unknown>): Promise<UnitMapImportReview> {
    const root = this.structuralIntentsRoot();
    await mkdir(root, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(join(root, 'intent-'));
    const file = join(directory, 'intent.json');
    const markerPath = join(directory, STRUCTURAL_INTENT_MARKER);
    try {
      const payloadText = JSON.stringify({ unit_id: unitId, structural_edit: edit });
      const digest = `sha256:${createHash('sha256').update(new TextEncoder().encode(payloadText)).digest('hex')}`;
      await writeFile(file, payloadText, { mode: 0o600 });
      await writeFile(
        markerPath,
        JSON.stringify({
          owner: STRUCTURAL_INTENT_OWNER,
          schema_version: 1,
          unit_id: unitId,
          file: 'intent.json',
          file_sha256: digest,
        }),
        { mode: 0o600 },
      );
      return await this.checkUnitMapImport(unitId, file, true);
    } catch (error) {
      await this.discardStructuralReview({ file }).catch(() => {});
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  /**
   * The declared read-only `plan.template` query. Core generates and validates
   * the starting record; the interface never authors defaults of its own, so
   * "the standard" and "what the Create dialog offers" cannot drift apart.
   * No snapshot guard: this reads no repository file and writes nothing.
   */
  planTemplate(
    profile: PlanProfile,
    title: string,
    ids: { unitId?: string; moduleId?: string } = {},
  ) {
    const args = ['plan-template', profile, '--title', title, '--json'];
    if (ids.unitId) args.push('--unit-id', ids.unitId);
    if (ids.moduleId) args.push('--module-id', ids.moduleId);
    return this.call(args);
  }

  /**
   * Core's ability horizon, or one ability expanded.
   *
   * Read-only and snapshot-bound: a focused read passes the horizon's own
   * snapshot, so an expansion can never mix with a horizon from different
   * records — Core refuses it (exit 3) and the caller reloads instead. The UI
   * never derives a state; stage progress is not evidence and is never sent.
   */
  abilityContext(
    options: { abilityId?: string; limit?: number; expectedSnapshot?: string | null } = {},
  ) {
    const args = ['ability-context'];
    if (options.abilityId) args.push(options.abilityId);
    if (options.limit) args.push('--limit', String(options.limit));
    if (options.expectedSnapshot) args.push('--expected-snapshot', options.expectedSnapshot);
    args.push('--json');
    return this.call(args);
  }

  /**
   * Exact stored relation rows and questions for one concept (ADR-024).
   *
   * Relation writes bind the exact previous row, and the projection cannot
   * supply it: Core projects absent optional fields as defaults, so a row
   * rebuilt from the manifest would not match what is stored. This bounded
   * read is the only source of `old` rows for decorated relations.
   */
  atlasContext(
    conceptId: string,
    options: { expectedSnapshot?: string | null } = {},
  ) {
    const args = ['atlas-context', conceptId];
    if (options.expectedSnapshot) args.push('--expected-snapshot', options.expectedSnapshot);
    args.push('--json');
    return this.call(args);
  }

  async practiceContext(noteId: string, expectedSnapshot: string): Promise<PracticeContextWire> {
    const value: unknown = await this.call([
      'practice-context', noteId, '--expected-snapshot', expectedSnapshot, '--json',
    ]);
    if (!validatePracticeContextWire(value) || value.note_id !== noteId
        || value.snapshot_id !== expectedSnapshot
        || value.items.some((item) => item.item_id !== `${noteId}#${item.label}`)) {
      throw new Error('LearningOS returned a mismatched practice context. Reload and try again.');
    }
    return value;
  }

  /**
   * One exact route's identity, locator and availability. `extract` asks Core
   * for a bounded local excerpt; remote material is never fetched.
   */
  materialSpan(
    unitId: string,
    routeId: string,
    options: { extract?: boolean; expectedSnapshot?: string | null; stageId?: string; resourceIndex?: number } = {},
  ) {
    const args = ['material-span', unitId, routeId];
    if (options.stageId !== undefined) args.push('--stage', options.stageId);
    if (options.resourceIndex !== undefined) args.push('--resource-index', String(options.resourceIndex));
    if (options.extract) args.push('--extract');
    if (options.expectedSnapshot) args.push('--expected-snapshot', options.expectedSnapshot);
    args.push('--json');
    return this.call(args);
  }

  /**
   * One pinned PDF page range of a claim's evidence (R2-F03): the flattened
   * excerpt and the layout-preserving page view from the same opened bytes.
   * Core refuses with exit 3 if the file no longer hashes to `fileSha256`.
   */
  materialPassage(material: string, pages: string, fileSha256: string, options: { layout: boolean }) {
    const args = ['material-span', '--material', material, '--pages', pages, '--extract',
      '--file-sha256', fileSha256];
    if (options.layout) args.push('--layout');
    args.push('--json');
    return this.call(args);
  }

  /**
   * Aram's judgment on one claim, bound to the note revision, claim digest
   * and evidence digests that were on screen (R2). Core refuses it if any of
   * them moved, and admits it only as a gesture from this app.
   */
  recordClaimReview(
    payload: Readonly<Record<string, unknown>>,
    expectedRevisions: Readonly<Record<string, number>> = {},
  ) {
    return this.capability('claim.review.record', { ...payload }, { expectedRevisions });
  }

  /**
   * Record a claim Aram confirmed in Review. The payload's confirmation
   * pointer names `identity`, which is why the identity is minted first.
   */
  recordAbilityObservation(
    payload: AbilityObservationPayloadV1,
    identity: GatewayIdentity,
    expectedRevisions: Readonly<Record<string, number>> = {},
    draftOwner: GatewayDraftOwnerRef | null = null,
  ) {
    return this.capability(
      'learner.ability-observation.append',
      { ...payload },
      { expectedRevisions, identity, draftOwner },
    );
  }

  /** Record a tentative connection. It carries nothing until reviewed. */
  recordAbilityCandidate(
    payload: AbilityCandidatePayloadV1,
    identity: GatewayIdentity,
    expectedRevisions: Readonly<Record<string, number>> = {},
    draftOwner: GatewayDraftOwnerRef | null = null,
  ) {
    return this.capability(
      'ability.candidate.append',
      { ...payload },
      { expectedRevisions, identity, draftOwner },
    );
  }

  /** Versioned read-only status surfaces. Their feature layers decode the
   *  exact producer schemas before rendering any field. */
  healthReport() {
    return this.call(['health-report', '--json']);
  }

  async projectionObservation(confirmation: { receipt_path: string; snapshot_after: string }): Promise<ProjectionSettlementWire> {
    const result: unknown = await this.call(['projection-observe', '--confirmation', JSON.stringify({
      receipt_path: confirmation.receipt_path, snapshot_after: confirmation.snapshot_after,
    }), '--json']);
    if (!validateProjectionSettlementWire(result)) {
      throw new GatewayError('Core returned an invalid projection observation; recovery remains pending.', null,
        { code: 'PROJECTION_FAILED', retryable: true });
    }
    return result;
  }

  /** Recent causal operations, newest first (Diagnostics → Operations). */
  operationsList(limit = 30) {
    return this.call(['operations', '--limit', String(limit), '--json']);
  }

  /** Full diagnosis plus timeline for one request id. */
  operationsDetail(requestId: string) {
    return this.call(['operations', '--request-id', requestId, '--json']);
  }

  legacyArchiveStatus() {
    return this.call(['legacy-archive-status', '--json']);
  }

  mastersPlanningDashboard() {
    return this.call([
      'masters-planning-dashboard',
      '--confirm-masters-planning',
      '--json',
    ]);
  }

}

/**
 * A wider surface than GatewayHost: building an AI context bundle is a read
 * across the projection plus the one supplementary fact about the editor.
 */
interface AiContextHost {
  store: {
    get(id: string): ProjectionRecord | null;
    mapForUnit(unitId: string): ProjectionRecord | null;
    stage(stageId: string): ProjectionRecord | null;
    snapshotId: string | null;
  };
  app: {
    workspace: {
      getActiveFile?(): { readonly path: string } | null;
    };
  };
}

export function explicitAiContext(
  plugin: AiContextHost,
  context: Record<string, string | undefined> = {},
): JsonRecord {
  const unit = context.unitId ? plugin.store.get(context.unitId) : null;
  const module = context.moduleId ? plugin.store.get(context.moduleId) :
    (unit?.module_id ? plugin.store.get(unit.module_id) : null);
  const stage = context.stageId ? plugin.store.stage(context.stageId) : null;
  const stageResources: ProjectionRecord[] = Array.isArray(stage?.resources)
    ? stage.resources
    : [];
  const unitSelections: ProjectionRecord[] = Array.isArray(unit?.source_selections)
    ? unit.source_selections.filter(
      (row): row is ProjectionRecord =>
        typeof row === 'object'
        && row !== null
        && !Array.isArray(row),
    )
    : [];
  const resources = stageResources.length
    ? stageResources
    : unitSelections;
  return {
    area_program_id: context.programId || module?.area_id || null,
    module_id: module?.id || context.moduleId || null,
    component_id: context.componentId || unit?.component_id || null,
    unit_id: unit?.id || context.unitId || null,
    stage_id: stage?.id || context.stageId || null,
    selected_source_ids: [...new Set(resources.map((row) => row.source_id)
      .filter((value): value is string => typeof value === 'string' && value.length > 0))],
    selected_materials: resources
      .map((row) => row.material_uri
        || row.vault_path
        || row.url
        || row.material_path
        || row.locator)
      .filter((value): value is string => typeof value === 'string' && value.length > 0),
    manifest_snapshot: plugin.store.snapshotId,
    active_file_supplement: plugin.app.workspace.getActiveFile?.()?.path || null,
  };
}
