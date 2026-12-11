/**
 * Evidence-first claim model (R2, AD-11, `F09`).
 *
 * Core projects each canonical claim into the manifest with its pinned
 * evidence anchors, evidence digests and separate epistemic dimensions. This
 * module turns that projection into what the claim panel and the passage modal
 * show, in the order the design fixes: the primary evidence first, the agent's
 * interpretation second, the epistemic status and Aram's review controls last.
 *
 * Nothing here decides support. Mechanical status says only whether tokens
 * occur on the pinned page; `table-tokens-matched` is token presence and never
 * a verified table cell, which is why table and number evidence opens on the
 * page-layout view (R2-F03: MLE-STAR prints Table 5 and Table 6 on one page).
 * A review binds exactly what was on screen: the note revision, the claim
 * digest and the evidence digests, so Core refuses it if any of them moved.
 *
 * Pure: no Obsidian or DOM imports, so the rules are testable in Node.
 */
import type { ProjectionRecord } from '../../contracts/manifest';

export type ClaimEvidenceType = 'text-quote' | 'numerical-observation' | 'table-observation';
export type PassageTab = 'layout' | 'text';
export type ReviewVerdict = 'supports' | 'partially-supports' | 'contradicts' | 'insufficient-evidence';

/** The verdicts Aram can record; "unchecked" is the absence of a review. */
export const REVIEW_VERDICTS: readonly (readonly [ReviewVerdict, string])[] = [
  ['supports', 'Supports'],
  ['partially-supports', 'Partially supports'],
  ['contradicts', 'Contradicts'],
  ['insufficient-evidence', 'Insufficient evidence'],
];

export interface ClaimAnchorView {
  readonly anchorId: string;
  readonly sourceId: string;
  readonly materialRelpath: string;
  readonly materialSha256: string;
  readonly evidenceType: ClaimEvidenceType;
  readonly pageStart: number;
  readonly pageEnd: number;
  /** "physical p. 11 · Table 5" — physical PDF pages, never printed labels. */
  readonly locatorLabel: string;
  /** The verbatim quote for prose evidence, else null. */
  readonly quote: string | null;
  /** Table or number fields as shown, in a fixed order. */
  readonly fields: readonly (readonly [string, string])[];
  /** The strings the passage view marks on the page. */
  readonly marks: readonly string[];
  /** Mechanical status recorded when the anchor was admitted. */
  readonly admissionStatus: string | null;
}

export interface ClaimStatusView {
  readonly sourceIdentity: string;
  readonly materialFreshness: string;
  readonly anchorVerification: string;
  readonly scientificSupport: string;
  readonly assessorKind: string;
  readonly semanticReview: string;
  readonly staleAssessments: number;
}

export interface ClaimView {
  readonly noteId: string;
  readonly claimId: string;
  readonly claimSha256: string;
  readonly statement: string;
  readonly conditions: readonly (readonly [string, string])[];
  readonly limitations: string | null;
  readonly evidenceDigests: readonly string[];
  readonly anchors: readonly ClaimAnchorView[];
  /** "preserves obs-…" when the claim came from a research observation. */
  readonly origin: string | null;
  readonly supersedes: string | null;
  readonly assessmentCount: number;
  readonly status: ClaimStatusView;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;
const positive = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
const HEX64 = /^[0-9a-f]{64}$/;

const CONDITION_LABELS: readonly (readonly [string, string])[] = [
  ['population', 'Population'], ['dataset', 'Dataset'], ['task', 'Task'],
  ['metric', 'Metric'], ['comparator', 'Comparator'], ['setting', 'Setting'],
  ['time_scope', 'Time scope'],
];

function anchorView(raw: unknown): ClaimAnchorView | null {
  if (!isRecord(raw)) return null;
  const type = raw.evidence_type;
  if (type !== 'text-quote' && type !== 'numerical-observation' && type !== 'table-observation') return null;
  const anchorId = text(raw.anchor_id);
  const sourceId = text(raw.source_id);
  const relpath = text(raw.material_relpath);
  const sha = text(raw.material_sha256);
  const locator = isRecord(raw.locator) ? raw.locator : {};
  const evidence = isRecord(raw.evidence) ? raw.evidence : {};
  const pageStart = positive(locator.page_start) ?? positive(locator.page);
  const pageEnd = positive(locator.page_end) ?? pageStart;
  if (!anchorId || !sourceId || !relpath || !sha || !HEX64.test(sha) || !pageStart || !pageEnd) return null;
  const pages = pageEnd === pageStart ? `physical p. ${pageStart}` : `physical pp. ${pageStart}–${pageEnd}`;
  const fields: (readonly [string, string])[] = [];
  const marks: string[] = [];
  let quote: string | null = null;
  let locatorLabel = pages;
  if (type === 'text-quote') {
    quote = text(evidence.exact_quote);
    if (quote) marks.push(quote);
  } else {
    const order: readonly (readonly [string, string])[] = type === 'table-observation'
      ? [['table_label', 'Table'], ['caption', 'Caption'], ['row_key', 'Row'], ['column_key', 'Column'],
        ['value_text', 'Value'], ['unit', 'Unit'], ['dataset', 'Dataset'], ['condition', 'Condition']]
      : [['metric', 'Metric'], ['value_text', 'Value'], ['unit', 'Unit'], ['condition', 'Condition']];
    for (const [key, label] of order) {
      const value = text(evidence[key]);
      if (value) fields.push([label, value]);
    }
    const table = text(locator.table_label) ?? text(evidence.table_label);
    if (table) locatorLabel = `${pages} · ${table}`;
    for (const key of ['table_label', 'row_key', 'value_text', 'metric']) {
      const value = text(evidence[key]);
      if (value && !marks.includes(value)) marks.push(value);
    }
  }
  const admission = isRecord(raw.admission_verification) ? text(raw.admission_verification.status) : null;
  return {
    anchorId, sourceId, materialRelpath: relpath, materialSha256: sha, evidenceType: type,
    pageStart, pageEnd, locatorLabel, quote, fields, marks, admissionStatus: admission,
  };
}

function statusView(raw: unknown): ClaimStatusView {
  const status = isRecord(raw) ? raw : {};
  const value = (key: string, fallback: string) => text(status[key]) ?? fallback;
  return {
    sourceIdentity: value('source_identity', 'unregistered'),
    materialFreshness: value('material_freshness', 'unavailable'),
    anchorVerification: value('anchor_verification', 'unverified'),
    scientificSupport: value('scientific_support', 'unchecked'),
    assessorKind: value('assessor_kind', 'none'),
    semanticReview: value('semantic_review', 'unreviewed'),
    staleAssessments: Array.isArray(status.stale_assessment_ids) ? status.stale_assessment_ids.length : 0,
  };
}

/** The note's projected claims, skipping any row that is not well formed. */
export function readClaims(note: ProjectionRecord): ClaimView[] {
  const noteId = text(note.id);
  if (!noteId || !Array.isArray(note.claims)) return [];
  const views: ClaimView[] = [];
  for (const raw of note.claims) {
    if (!isRecord(raw)) continue;
    const claimId = text(raw.claim_id);
    const sha = text(raw.claim_sha256);
    const statement = text(raw.statement);
    const digests = Array.isArray(raw.evidence_digests)
      ? raw.evidence_digests.filter((d): d is string => typeof d === 'string' && HEX64.test(d)) : [];
    const anchors = Array.isArray(raw.evidence_anchors)
      ? raw.evidence_anchors.map(anchorView).filter((a): a is ClaimAnchorView => a !== null) : [];
    if (!claimId || !sha || !HEX64.test(sha) || !statement || !anchors.length) continue;
    const conditions = isRecord(raw.conditions)
      ? CONDITION_LABELS.flatMap(([key, label]) => {
        const value = text((raw.conditions as Record<string, unknown>)[key]);
        return value ? [[label, value] as const] : [];
      }) : [];
    const origin = isRecord(raw.origin) && text(raw.origin.observation_id)
      ? `${text(raw.origin.relation) ?? 'from'} ${text(raw.origin.observation_id)}` : null;
    const supersedes = isRecord(raw.supersedes_claim) && text(raw.supersedes_claim.claim_id)
      ? `${text(raw.supersedes_claim.note_id) ?? '?'} · ${text(raw.supersedes_claim.claim_id)}` : null;
    views.push({
      noteId, claimId, claimSha256: sha, statement, conditions,
      limitations: text(raw.limitations), evidenceDigests: [...digests].sort(),
      anchors, origin, supersedes,
      assessmentCount: typeof raw.assessment_count === 'number' ? raw.assessment_count : 0,
      status: statusView(raw.status),
    });
  }
  return views;
}

/**
 * Which tab the passage modal opens on. Table and number evidence open on the
 * page layout: flattened text cannot show which table a number sits in.
 */
export function defaultPassageTab(anchor: Pick<ClaimAnchorView, 'evidenceType'>): PassageTab {
  return anchor.evidenceType === 'text-quote' ? 'text' : 'layout';
}

/** The `--pages` argument in Core's locator house style. */
export function passagePagesArg(anchor: Pick<ClaimAnchorView, 'pageStart' | 'pageEnd'>): string {
  return anchor.pageStart === anchor.pageEnd
    ? `pdf p. ${anchor.pageStart}` : `pdf pp. ${anchor.pageStart}-${anchor.pageEnd}`;
}

export interface TextSegment { readonly text: string; readonly mark: boolean }

/**
 * Split `body` into marked and unmarked runs: every occurrence of every mark,
 * overlapping occurrences merged. Exact substring matching only; the page view
 * shows where tokens are, it does not judge that they belong together.
 */
export function highlightSegments(body: string, marks: readonly string[]): TextSegment[] {
  const ranges: [number, number][] = [];
  for (const mark of marks) {
    if (!mark) continue;
    for (let at = body.indexOf(mark); at !== -1; at = body.indexOf(mark, at + 1)) {
      ranges.push([at, at + mark.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: body.slice(cursor, start), mark: false });
    segments.push({ text: body.slice(start, end), mark: true });
    cursor = end;
  }
  if (cursor < body.length || !segments.length) segments.push({ text: body.slice(cursor), mark: false });
  return segments;
}

/** Plain-language cautions shown above the review controls. */
export function claimWarnings(claim: ClaimView): string[] {
  const warnings: string[] = [];
  const { status } = claim;
  if (status.materialFreshness !== 'current') {
    warnings.push(`The cited material is ${status.materialFreshness} in the materials inventory. `
      + 'Recording a judgment needs your explicit acknowledgement and a reason.');
  }
  if (status.sourceIdentity !== 'registered-member') {
    warnings.push('The cited material is no longer a registered member of its source.');
  }
  if (status.anchorVerification === 'table-tokens-matched') {
    warnings.push('Token presence only: the label and value occur on the page, but which table, '
      + 'row and column they belong to has not been checked. Inspect the page layout first.');
  } else if (status.anchorVerification === 'page-token-matched') {
    warnings.push('Token presence only: the value occurs on the page; its meaning has not been checked.');
  }
  if (status.staleAssessments) {
    warnings.push(`${status.staleAssessments} earlier judgment(s) no longer apply: the claim or its evidence changed.`);
  }
  return warnings;
}

export interface ReviewGate {
  readonly allowed: boolean;
  readonly needsAcknowledgement: boolean;
  readonly reason: string | null;
}

/** Whether the review controls may send, given the acknowledgement state. */
export function reviewGate(
  claim: ClaimView,
  acknowledgeStale: boolean,
  rationale: string,
): ReviewGate {
  if (claim.status.sourceIdentity !== 'registered-member' || claim.status.anchorVerification === 'mismatch') {
    return { allowed: false, needsAcknowledgement: false,
      reason: 'The pinned evidence no longer verifies; the claim must be revised before it can be judged.' };
  }
  const stale = claim.status.materialFreshness !== 'current';
  if (stale && !(acknowledgeStale && rationale.trim())) {
    return { allowed: false, needsAcknowledgement: true,
      reason: 'Acknowledge the stale material and give a reason to record a judgment.' };
  }
  return { allowed: true, needsAcknowledgement: stale, reason: null };
}

export interface ClaimReviewPayload {
  readonly note_id: string;
  readonly expected_note_revision: number;
  readonly claim_id: string;
  readonly expected_claim_sha256: string;
  readonly expected_evidence_digests: readonly string[];
  readonly support_verdict: ReviewVerdict;
  readonly rationale?: string;
  readonly acknowledge_stale_material?: true;
}

/** Exactly what was shown, bound into the `claim.review.record` payload. */
export function claimReviewPayload(
  claim: ClaimView,
  noteRevision: number,
  verdict: ReviewVerdict,
  options: { readonly rationale?: string; readonly acknowledgeStale?: boolean } = {},
): ClaimReviewPayload {
  const rationale = options.rationale?.trim();
  return {
    note_id: claim.noteId,
    expected_note_revision: noteRevision,
    claim_id: claim.claimId,
    expected_claim_sha256: `sha256:${claim.claimSha256}`,
    expected_evidence_digests: [...claim.evidenceDigests],
    support_verdict: verdict,
    ...(rationale ? { rationale: rationale.slice(0, 800) } : {}),
    ...(options.acknowledgeStale && claim.status.materialFreshness !== 'current'
      ? { acknowledge_stale_material: true as const } : {}),
  };
}

/** The separate epistemic dimensions, never folded into one "verified". */
export function epistemicRows(status: ClaimStatusView): (readonly [string, string])[] {
  return [
    ['Source identity', status.sourceIdentity],
    ['Material freshness', status.materialFreshness],
    ['Mechanical check', status.anchorVerification],
    ['Scientific support', status.scientificSupport],
    ['Assessed by', status.assessorKind],
    ['Note review', status.semanticReview],
  ];
}
