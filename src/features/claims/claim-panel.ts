/**
 * The claims of one note, evidence first (R2, AD-11).
 *
 * Each claim renders in a fixed order: the primary evidence (source, material,
 * freshness, physical locator, verbatim quote or table fields, and the control
 * that opens the pinned page), then the agent's interpretation (statement,
 * conditions, limitations, origin), then the separate epistemic dimensions and
 * Aram's review controls. The order is the point: he reads the source before
 * the paraphrase, not the paraphrase with a source attached.
 *
 * Writes go through the host's one named change, `recordClaimReview`, which
 * binds the note revision, claim digest and evidence digests that were on
 * screen. Core admits it only as a gesture from this app.
 */
import { formulaText } from '../../infrastructure/formula-text';
import { button, factList } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { asLabel, asString, projectedRecords } from '../../projection/readers';
import {
  REVIEW_VERDICTS, claimWarnings, epistemicRows, readClaims, reviewGate,
  type ClaimAnchorView, type ClaimView, type ReviewVerdict,
} from './evidence-view';

export interface ClaimPanelHost {
  readonly store: { get(id: string): ProjectionRecord | null };
  openNote(note: ProjectionRecord): void;
  inspectClaimPassage(claim: ClaimView, anchor: ClaimAnchorView): void;
  recordClaimReview(
    claim: ClaimView,
    verdict: ReviewVerdict,
    options: { readonly rationale: string; readonly acknowledgeStale: boolean },
  ): Promise<boolean>;
}

function renderAnchor(parent: HTMLElement, host: ClaimPanelHost, claim: ClaimView, anchor: ClaimAnchorView): void {
  const block = parent.createDiv({ cls: 'los-claim-evidence' });
  const source = host.store.get(anchor.sourceId);
  const sourceTitle = typeof source?.title === 'string' ? source.title : anchor.sourceId;
  const year = typeof source?.year === 'number' || typeof source?.year === 'string' ? ` (${source.year})` : '';
  block.createEl('strong', { text: `${sourceTitle}${year}` });
  block.createDiv({
    cls: `los-claim-freshness is-${claim.status.materialFreshness}`,
    text: `Material ${claim.status.materialFreshness}`,
  });
  block.createDiv({ cls: 'los-micro', text: `${anchor.materialRelpath} · ${anchor.locatorLabel}` });
  if (anchor.quote) block.createEl('blockquote', { cls: 'los-claim-quote', text: anchor.quote });
  if (anchor.fields.length) factList(block, anchor.fields);
  const actions = block.createDiv({ cls: 'los-actions' });
  button(actions, anchor.evidenceType === 'text-quote' ? 'Inspect passage' : 'Inspect page layout',
    () => host.inspectClaimPassage(claim, anchor), 'quiet').addClass('los-claim-inspect');
}

function renderReview(parent: HTMLElement, host: ClaimPanelHost, claim: ClaimView): void {
  const review = parent.createDiv({ cls: 'los-claim-review' });
  const stale = claim.status.materialFreshness !== 'current';
  let acknowledged = false;
  let ack: HTMLInputElement | null = null;
  if (stale) {
    const label = review.createEl('label', { cls: 'los-claim-ack' });
    ack = label.createEl('input', { attr: { type: 'checkbox' } });
    label.appendChild(document.createTextNode(' I know this material is not current and still want to record a judgment'));
  }
  const rationale = review.createEl('textarea', {
    cls: 'los-claim-rationale',
    attr: { rows: '2', maxlength: '800', placeholder: stale ? 'Reason (required for stale material)' : 'Reason (optional)' },
  });
  const notice = review.createDiv({ cls: 'los-micro', attr: { 'aria-live': 'polite' } });
  const controls: HTMLButtonElement[] = [];
  const refresh = () => {
    const gate = reviewGate(claim, acknowledged, rationale.value);
    for (const control of controls) control.disabled = !gate.allowed;
    notice.setText(gate.reason ?? '');
  };
  ack?.addEventListener('change', () => { acknowledged = Boolean(ack?.checked); refresh(); });
  rationale.addEventListener('input', refresh);
  const row = review.createDiv({ cls: 'los-actions los-claim-verdicts' });
  for (const [verdict, label] of REVIEW_VERDICTS) {
    const control = button(row, label, () => {
      for (const each of controls) each.disabled = true;
      void host.recordClaimReview(claim, verdict, { rationale: rationale.value, acknowledgeStale: acknowledged })
        .then((applied) => { if (!applied) refresh(); });
    }, 'quiet');
    control.addClass('los-claim-verdict');
    controls.push(control);
  }
  refresh();
}

/** Render the note's owned claims and its references to other notes' claims. */
export function renderClaimReview(parent: HTMLElement, host: ClaimPanelHost, note: ProjectionRecord): void {
  const claims = readClaims(note);
  const references = projectedRecords(note, 'claim_refs');
  if (!claims.length && !references.length) return;
  const section = parent.createDiv({ cls: 'los-claims' });
  if (claims.length) section.createEl('h4', { text: `Claims · ${claims.length}` });
  for (const claim of claims) {
    const card = section.createDiv({ cls: 'los-claim', attr: { 'data-claim-id': claim.claimId } });
    card.createDiv({ cls: 'los-claim-step', text: 'Primary evidence' });
    for (const anchor of claim.anchors) renderAnchor(card, host, claim, anchor);
    card.createDiv({ cls: 'los-claim-step', text: 'Proposed interpretation' });
    const interpretation = card.createDiv({ cls: 'los-claim-interpretation' });
    void formulaText(interpretation.createEl('p'), claim.statement);
    if (claim.conditions.length) factList(interpretation, claim.conditions);
    if (claim.limitations) interpretation.createEl('p', { cls: 'los-micro', text: `Limitations: ${claim.limitations}` });
    const provenance: (readonly [string, string])[] = [];
    if (claim.origin) provenance.push(['Origin', claim.origin]);
    if (claim.supersedes) provenance.push(['Supersedes', claim.supersedes]);
    if (provenance.length) factList(interpretation, provenance);
    card.createDiv({ cls: 'los-claim-step', text: 'Status and your review' });
    factList(card, epistemicRows(claim.status));
    for (const warning of claimWarnings(claim)) {
      card.createDiv({ cls: 'los-claim-warning', text: warning, attr: { role: 'note' } });
    }
    renderReview(card, host, claim);
  }
  if (references.length) section.createEl('h4', { text: 'Claim references' });
  for (const reference of references) {
    const noteId = asString(reference.note_id);
    const claimId = asString(reference.claim_id);
    const relation = asString(reference.relation);
    if (!noteId || !claimId || !relation) continue;
    const citedNote = host.store.get(noteId);
    const row = section.createDiv({ cls: 'los-claim' });
    row.createDiv({ cls: 'los-claim-step', text: relation });
    if (reference.status === 'current') {
      const cited = projectedRecords(citedNote, 'claims').find((claim) => claim.claim_id === claimId);
      row.createDiv({ text: asString(cited?.statement) ?? claimId });
    } else {
      const status = reference.status === 'changed' ? 'Cited claim has changed' : 'Cited claim is unavailable';
      row.createDiv({ cls: 'los-claim-warning', text: `${status} · ${claimId}` });
    }
    if (citedNote?.type === 'note') {
      const actions = row.createDiv({ cls: 'los-actions' });
      button(actions, `Open ${asLabel(citedNote)}`, () => host.openNote(citedNote), 'quiet');
    } else {
      row.createDiv({ cls: 'los-micro', text: noteId });
    }
  }
}
