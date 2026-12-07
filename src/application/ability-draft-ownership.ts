import {
  appConfirmationRef,
  type AbilityCandidatePayloadV1,
  type AbilityObservationPayloadV1,
} from '../contracts/ability-writes';
import type {
  AbilityClaimDraft,
  AbilityConnectionDraft,
  AbilityDraft,
} from './ability-drafts';

/**
 * Exact normalized payload for `learner.ability-observation.append`.
 *
 * Shared between the Review confirmation producer and recovery/restore draft
 * retirement so cleanup always enforces the exact substantive fields sent.
 */
export function buildAbilityObservationPayload(
  draft: AbilityClaimDraft,
  idempotencyKey: string,
): AbilityObservationPayloadV1 {
  if (!draft.result) throw new Error('A claim without a result cannot be recorded.');
  return {
    workspace: draft.workspace,
    ability: draft.abilityId,
    claim: draft.claim.trim(),
    work_ref: draft.workRef.trim(),
    confirmation_ref: appConfirmationRef(idempotencyKey),
    activity: draft.activity.trim(),
    result: draft.result,
    assistance: draft.assistance.trim(),
    condition: [...draft.conditionsMet],
    condition_not_met: [...draft.conditionsNotMet],
    evidence_tag: [...draft.evidenceTags],
    ...(draft.supersedes ? { supersedes: draft.supersedes } : {}),
  };
}

/** Exact normalized payload for `ability.candidate.append`. */
export function buildAbilityCandidatePayload(
  draft: AbilityConnectionDraft,
  idempotencyKey: string,
): AbilityCandidatePayloadV1 {
  return {
    from_ability: draft.fromAbility,
    to_ability: draft.toAbility,
    kind: draft.connection,
    carries: draft.carries.trim(),
    changes: draft.changes.trim(),
    condition: draft.conditions.map((condition) => condition.trim()).filter(Boolean),
    // Noticed in the app unless Aram named another discovery: the request
    // that records it is then its own provenance.
    source_ref: draft.sourceRef.trim() || appConfirmationRef(idempotencyKey),
  };
}

export function sameStringList(left: readonly string[], right: unknown): boolean {
  return Array.isArray(right)
    && left.length === right.length
    && left.every((item, index) => right[index] === item);
}

/**
 * Verify that an Ability draft matches EVERY substantive field and request
 * provenance carried by the committed Gateway envelope payload.
 */
export function abilityDraftMatchesPayload(
  draft: AbilityDraft,
  capability: string,
  payload: Readonly<Record<string, unknown>>,
  idempotencyKey: string,
): boolean {
  if (capability === 'learner.ability-observation.append' && draft.kind === 'claim') {
    if (!draft.result) return false;
    const expected = buildAbilityObservationPayload(draft, idempotencyKey);
    if ('supersedes' in payload && payload.supersedes !== undefined && payload.supersedes !== null
      && typeof payload.supersedes !== 'string') {
      return false;
    }
    const payloadSupersedes = typeof payload.supersedes === 'string' && payload.supersedes
      ? payload.supersedes
      : undefined;
    return (
      payload.workspace === expected.workspace
      && payload.ability === expected.ability
      && payload.claim === expected.claim
      && payload.work_ref === expected.work_ref
      && payload.confirmation_ref === expected.confirmation_ref
      && payload.activity === expected.activity
      && payload.result === expected.result
      && payload.assistance === expected.assistance
      && sameStringList(expected.condition ?? [], payload.condition)
      && sameStringList(expected.condition_not_met ?? [], payload.condition_not_met)
      && sameStringList(expected.evidence_tag ?? [], payload.evidence_tag)
      && payloadSupersedes === expected.supersedes
    );
  }
  if (capability === 'ability.candidate.append' && draft.kind === 'connection') {
    const expected = buildAbilityCandidatePayload(draft, idempotencyKey);
    return (
      payload.from_ability === expected.from_ability
      && payload.to_ability === expected.to_ability
      && payload.kind === expected.kind
      && payload.carries === expected.carries
      && payload.changes === expected.changes
      && sameStringList(expected.condition ?? [], payload.condition)
      && payload.source_ref === expected.source_ref
    );
  }
  return false;
}
