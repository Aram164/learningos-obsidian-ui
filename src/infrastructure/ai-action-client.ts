import type { GatewaySuccessV2 } from '../contracts/gateway-v2';
import { GatewayError } from '../contracts/gateway-v1';
import type {
  ProjectionRecord,
} from '../contracts/manifest';
import type { GatewayClient } from '../gateway-client';
import type { ManifestStore } from '../manifest-store';
import type {
  GatewayRecoveryErrorV1,
  GatewayRecoveryRecordV3,
  RestoreVerificationResult,
  RestoreVerificationStatus,
  SettingsGatewayRecoveryStore,
} from '../application/gateway-recovery';

type AIActionPlugin = {
  readonly gateway: Pick<GatewayClient, 'call' | 'guard' | 'applyApprovedDelivery' | 'enqueue'>;
  readonly store: Pick<ManifestStore, 'aiProviders'>;
  readonly recovery: Pick<
    SettingsGatewayRecoveryStore,
    'aiPrepare' | 'beginAiPrepare' | 'markAiPrepare' | 'clearAiPrepare'
  >;
  mutate<T>(action: () => T | PromiseLike<T>): Promise<T>;
};

/** What a retried prepare settled to. */
export type AiPrepareSettlement =
  | { readonly kind: 'prepared'; readonly result: ProjectionRecord }
  | { readonly kind: 'not-prepared'; readonly error: unknown }
  | { readonly kind: 'blocked'; readonly error: unknown }
  | { readonly kind: 'unknown'; readonly error: unknown };

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `ai-request-YYYYMMDD-HHMMSS-<hex>`, the shape Core mints itself. */
export function mintAiRequestId(now: Date = new Date()): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `ai-request-${date}-${time}-${hex}`;
}

function recoveryError(error: unknown): GatewayRecoveryErrorV1 {
  const code = error instanceof GatewayError && error.gatewayCode
    ? error.gatewayCode
    : error instanceof GatewayError && error.exitCode !== null
      ? `EXIT_${error.exitCode}`
      : 'UNCONFIRMED';
  return { code, message: error instanceof Error ? error.message : String(error) };
}

/** Core answered: the process ran and exited with a documented code. */
function coreAnswered(error: unknown): error is GatewayError {
  return error instanceof GatewayError
    && error.exitCode !== null
    && [1, 2, 3].includes(error.exitCode);
}

/**
 * Provider-independent client for the core AI-action gateway. The UI never
 * sends an open-ended prompt or grants a provider direct vault access: it asks
 * the core to persist an exact request bundle and later applies only a delivery
 * that the core has already validated against the locked contract.
 */
export class AIActionClient {
  private readonly plugin: AIActionPlugin;

  constructor(
    plugin: AIActionPlugin,
  ) {
    this.plugin = plugin;
  }

  providers(): ProjectionRecord[] {
    return this.plugin.store.aiProviders();
  }

  /**
   * Prepare one Garden shelving request under an identity minted here.
   *
   * The id is recorded in the recovery slot before Core is spawned (CL-03).
   * After a lost response, Core verifies the stored request. Only an
   * authoritative miss allows the app to retry under the recorded id.
   */
  prepareGardenShelving(
    targetId: string,
    provider = 'manual-bundle',
  ): Promise<ProjectionRecord> {
    return this.plugin.mutate(async () => {
      const guard = this.plugin.gateway.guard();
      const intent: GatewayRecoveryRecordV3 = {
        schema_version: 3,
        kind: 'ai-prepare',
        phase: 'prepared',
        request_id: mintAiRequestId(),
        action_id: 'garden.shelve',
        target_kind: 'garden-note',
        target_id: targetId,
        provider,
        expected_snapshot: guard[1] ?? '',
        created_at: new Date().toISOString(),
        last_error: null,
      };
      await this.plugin.recovery.beginAiPrepare(intent);
      let result: ProjectionRecord;
      try {
        result = await this.prepareRequest(intent);
      } catch (error: unknown) {
        const settled = await this.settlePrepare(intent, error, true);
        if (settled.kind === 'prepared') return settled.result;
        throw settled.error;
      }
      await this.plugin.recovery.clearAiPrepare(intent);
      return result;
    });
  }

  /**
   * Settle an interrupted prepare (startup or Diagnostics), outside `mutate`:
   * the global write gate is closed exactly because this record is unresolved.
   */
  settleInterruptedPrepare(allowManualRetry: boolean): Promise<AiPrepareSettlement> {
    return this.plugin.gateway.enqueue(async () => {
      const stored = this.plugin.recovery.aiPrepare();
      if (!stored) throw new Error('There is no interrupted AI request to settle.');
      return this.settlePrepare(stored, null, allowManualRetry || stored.phase === 'prepared');
    });
  }

  private prepareArgs(intent: GatewayRecoveryRecordV3): string[] {
    return [
      'ai-action-prepare',
      '--action-id',
      intent.action_id,
      '--target-kind',
      intent.target_kind,
      '--target-id',
      intent.target_id,
      '--provider',
      intent.provider,
      '--request-id',
      intent.request_id,
      '--expected-snapshot',
      intent.expected_snapshot,
    ];
  }

  private async prepareRequest(intent: GatewayRecoveryRecordV3): Promise<ProjectionRecord> {
    const result = await this.plugin.gateway.call(this.prepareArgs(intent));
    const request = result.request as ProjectionRecord | undefined;
    if (result.ok !== true || request?.id !== intent.request_id) {
      throw new Error('Core did not confirm the recorded AI request.');
    }
    return result;
  }

  /** Null is reserved for Core's typed, serialized request miss. */
  private async observedPrepare(intent: GatewayRecoveryRecordV3): Promise<ProjectionRecord | null> {
    try {
      const result = await this.plugin.gateway.call(['ai-action-status', intent.request_id, '--json']);
      const request = result.request as ProjectionRecord | undefined;
      if (result.ok !== true || request?.id !== intent.request_id) {
        throw new Error('Core did not report the recorded AI request.');
      }
      return request;
    } catch (error: unknown) {
      if (coreAnswered(error) && error.gatewayReason === 'NOT_FOUND') return null;
      throw error;
    }
  }

  private matchesPrepare(request: ProjectionRecord, intent: GatewayRecoveryRecordV3): request is ProjectionRecord & { bundle_path: string } {
    const target = request.target as ProjectionRecord | undefined;
    return request.action_id === intent.action_id
      && target?.kind === intent.target_kind && target.id === intent.target_id
      && request.provider === intent.provider
      && request.verified_prepare_snapshot === intent.expected_snapshot
      && typeof request.bundle_path === 'string'
      && request.bundle_path.length > 0;
  }

  async verifyRestoredPrepare(intent: GatewayRecoveryRecordV3): Promise<RestoreVerificationResult> {
    let request: ProjectionRecord | null = null;
    try {
      request = await this.observedPrepare(intent);
    } catch (error: unknown) {
      return {
        verdict: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    if (request) {
      return this.matchesPrepare(request, intent)
        ? { verdict: 'committed' }
        : {
            verdict: 'conflict',
            reason: 'Core holds a conflicting or incomplete AI prepare request for this request_id.',
          };
    }
    try {
      const current = await this.plugin.gateway.call(['bootstrap', '--brief', '--json']);
      if (typeof current.snapshot_id !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(current.snapshot_id)) {
        return {
          verdict: 'unavailable',
          reason: 'Core bootstrap did not report a valid current snapshot_id.',
        };
      }
      return current.snapshot_id === intent.expected_snapshot
        ? { verdict: 'current' }
        : {
            verdict: 'stale',
            reason: 'Core snapshot changed since the AI prepare request was recorded.',
          };
    } catch (error: unknown) {
      return {
        verdict: 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async inspectRestoredPrepare(intent: GatewayRecoveryRecordV3): Promise<RestoreVerificationStatus> {
    return (await this.verifyRestoredPrepare(intent)).verdict;
  }

  /**
   * Status proves a committed prepare or authorizes one retry of an absent id.
   * Persist the attempt before a retry, so restarts can still inspect status
   * while further retries wait for an explicit Diagnostics action.
   */
  private async settlePrepare(
    intent: GatewayRecoveryRecordV3,
    first: unknown,
    mayRetry: boolean,
  ): Promise<AiPrepareSettlement> {
    const stored = await this.plugin.recovery.markAiPrepare(
      intent, 'recovering', first === null ? intent.last_error : recoveryError(first),
    );
    let failure = first;
    let request: ProjectionRecord | null;
    try {
      request = await this.observedPrepare(stored);
      if (request === null && mayRetry && !coreAnswered(first)) {
        try {
          const result = await this.prepareRequest(stored);
          await this.plugin.recovery.clearAiPrepare(stored);
          return { kind: 'prepared', result };
        } catch (error: unknown) {
          failure = error;
        }
        request = await this.observedPrepare(stored);
      }
    } catch (error: unknown) {
      await this.plugin.recovery.markAiPrepare(stored, 'recovering', recoveryError(error));
      return { kind: 'unknown', error };
    }

    if (request === null) {
      if (coreAnswered(failure)) {
        await this.plugin.recovery.clearAiPrepare(stored);
        return { kind: 'not-prepared', error: failure };
      }
      const error = failure ?? new Error('Core has no confirmed AI request. Retry from Diagnostics.');
      await this.plugin.recovery.markAiPrepare(stored, 'recovering', recoveryError(error));
      return { kind: 'unknown', error };
    }

    if (!this.matchesPrepare(request, stored)) {
      const error = new Error('The recorded AI request has conflicting inputs or an incomplete bundle.');
      await this.plugin.recovery.markAiPrepare(stored, 'blocked', recoveryError(error));
      return { kind: 'blocked', error };
    }
    // The request can commit before Core publishes the view that shows it.
    // Keep the write gate closed until the existing projection is rebuilt.
    try {
      await this.plugin.gateway.call(['generate'], { expectJson: false });
    } catch (error: unknown) {
      await this.plugin.recovery.markAiPrepare(stored, 'recovering', recoveryError(error));
      return { kind: 'unknown', error };
    }
    await this.plugin.recovery.clearAiPrepare(stored);
    return { kind: 'prepared', result: { ok: true, request, bundle_path: request.bundle_path } };
  }

  status(
    requestId: string,
  ): Promise<ProjectionRecord> {
    return this.plugin.gateway.call([
      'ai-action-status',
      requestId,
    ]);
  }

  applyApprovedDelivery(
    deliveryId: string,
  ): Promise<GatewaySuccessV2> {
    return this.plugin.mutate(
      () => this.plugin.gateway.applyApprovedDelivery(deliveryId),
    );
  }
}
