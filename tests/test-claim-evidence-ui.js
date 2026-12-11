'use strict';

/*
 * R2 evidence-first claim UI: the model rules behind the Atlas claim panel and
 * the EvidencePassageModal (R2-F03). The MLE-STAR page-11 witness: Table 5 and
 * Table 6 share one page, token matching accepts a misattributed value, so
 * table evidence must open on the page layout and every review must bind the
 * exact revision and digests that were on screen.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { createSourceModuleLoader } = require('./source-module-loader');
const { El, stub } = require('./harness');

const root = path.dirname(__dirname);
const load = createSourceModuleLoader(root, {
  obsidian: { ...stub, Modal: class Modal { constructor(app) { this.app = app; } } },
});
const view = load('src/features/claims/evidence-view.ts');
const { readPassage } = load('src/features/claims/passage-modal.ts');
const { renderClaimReview } = load('src/features/claims/claim-panel.ts');
const { UI_GESTURE_CAPABILITIES } = load('src/contracts/gateway-v2.ts');

const MATERIAL = 'a'.repeat(64);
const digestA = 'b'.repeat(64);
const digestB = 'c'.repeat(64);

function status(overrides = {}) {
  return {
    source_identity: 'registered-member', material_freshness: 'current', freshness_basis: 'inventory',
    anchor_verification: 'table-tokens-matched', scientific_support: 'unchecked', assessor_kind: 'none',
    semantic_review: 'unreviewed', authorship: 'operator-drafted', stale_assessment_ids: [],
    latest_human_assessment: null, latest_agent_assessment: null, ...overrides,
  };
}

function tableAnchor(value) {
  return {
    anchor_id: 'anchor-0123456789abcdef01234567', anchor_sha256: 'd'.repeat(64),
    source_id: 'source-mle-star-paper', material_relpath: 'ml/mle-star-2506.15692.pdf', material_sha256: MATERIAL,
    evidence_type: 'table-observation', normalization_version: 'nfc-ws-v1',
    locator: { kind: 'pdf-table-cell', page: 11, table_label: 'Table 5' },
    evidence: { table_label: 'Table 5', row_key: 'Test', column_key: 'Accuracy', value_text: value, dataset: 'spaceship-titanic' },
    admission_verification: { status: 'table-tokens-matched', extractor: 'pypdf', checked_at: '2026-12-11T11:00:00Z' },
  };
}

const quoteAnchor = {
  anchor_id: 'anchor-fedcba9876543210fedcba98', anchor_sha256: 'e'.repeat(64),
  source_id: 'source-demo-book', material_relpath: 'source-demo-book/book.pdf', material_sha256: MATERIAL,
  evidence_type: 'text-quote', normalization_version: 'nfc-ws-v1',
  locator: { kind: 'pdf-pages', page_start: 3, page_end: 4 },
  evidence: { exact_quote: 'Fixture book for source-demo-book', quote_sha256: 'f'.repeat(64) },
  admission_verification: { status: 'text-matched', extractor: 'pypdf', checked_at: '2026-12-11T11:00:00Z' },
};

const note = {
  id: 'note-mle-star-p11', type: 'note',
  claims: [
    { claim_id: 'claim-table5-test', claim_sha256: '1'.repeat(64),
      statement: 'Without the leakage checker, test accuracy falls from 0.8033 to 0.7343 (Table 5).',
      evidence_digests: [digestB, digestA], evidence_anchors: [tableAnchor('0.7343')],
      conditions: { dataset: 'spaceship-titanic', metric: 'accuracy' },
      origin: { observation_id: 'obs-0123', observation_record_sha256: '2'.repeat(64), relation: 'preserves' },
      supersedes_claim: null, assessment_count: 0, status: status() },
    { claim_id: 'claim-table5-misread', claim_sha256: '3'.repeat(64),
      statement: 'Table 5 reports 0.0591 for spaceship-titanic.',
      evidence_digests: [digestA], evidence_anchors: [tableAnchor('0.0591')],
      origin: null, supersedes_claim: null, assessment_count: 0, status: status() },
    { claim_id: 'claim-stale-quote', claim_sha256: '4'.repeat(64), statement: 'The book names its source.',
      evidence_digests: [digestA], evidence_anchors: [quoteAnchor], origin: null, supersedes_claim: null,
      assessment_count: 1, status: status({ material_freshness: 'stale', anchor_verification: 'text-matched',
        stale_assessment_ids: ['assessment-x'] }) },
    // Malformed rows never reach the panel.
    { claim_id: 'claim-no-anchors', claim_sha256: '5'.repeat(64), statement: 'x', evidence_digests: [],
      evidence_anchors: [], status: status() },
    { claim_id: 'claim-bad-digest', claim_sha256: 'not-a-digest', statement: 'x',
      evidence_digests: [], evidence_anchors: [tableAnchor('1')], status: status() },
    'not a record',
  ],
};

/* Reading the projection. */
const claims = view.readClaims(note);
assert.deepEqual(claims.map((c) => c.claimId), ['claim-table5-test', 'claim-table5-misread', 'claim-stale-quote']);
const [table5, misread, staleQuote] = claims;
assert.equal(table5.anchors[0].locatorLabel, 'physical p. 11 · Table 5');
assert.deepEqual(table5.anchors[0].fields.map(([label]) => label), ['Table', 'Row', 'Column', 'Value', 'Dataset']);
assert.deepEqual(table5.evidenceDigests, [digestA, digestB], 'digests are sorted as Core sorts them');
assert.deepEqual(table5.conditions, [['Dataset', 'spaceship-titanic'], ['Metric', 'accuracy']]);
assert.equal(table5.origin, 'preserves obs-0123');
assert.equal(staleQuote.anchors[0].locatorLabel, 'physical pp. 3–4');
assert.equal(staleQuote.anchors[0].quote, 'Fixture book for source-demo-book');
assert.deepEqual(view.readClaims({ id: 'note-x' }), [], 'a note without claims renders nothing');

/* R2-F03: table and number evidence opens on the page layout, prose on the text. */
assert.equal(view.defaultPassageTab(table5.anchors[0]), 'layout');
assert.equal(view.defaultPassageTab({ evidenceType: 'numerical-observation' }), 'layout');
assert.equal(view.defaultPassageTab(staleQuote.anchors[0]), 'text');
assert.equal(view.passagePagesArg(table5.anchors[0]), 'pdf p. 11');
assert.equal(view.passagePagesArg(staleQuote.anchors[0]), 'pdf pp. 3-4');

/* Token presence is said as such, never as a checked table cell. */
const tableWarnings = view.claimWarnings(misread).join(' ');
assert.match(tableWarnings, /Token presence only/);
assert.match(tableWarnings, /which table, row and column/);
assert.doesNotMatch(tableWarnings, /verified/i);
const staleWarnings = view.claimWarnings(staleQuote).join(' ');
assert.match(staleWarnings, /stale in the materials inventory/);
assert.match(staleWarnings, /1 earlier judgment\(s\) no longer apply/);

/* The page view marks every occurrence; on a layout page the two tables stay apart. */
const layoutPage = [
  'Table 5 | spaceship-titanic              Table 6 | nomad2018-predicting',
  'Validation   0.8188 -> 0.8677            MLE-STAR   x   0.0591',
  'Test         0.8033 -> 0.7343            MLE-STAR   v   0.0559',
].join('\n');
const segments = view.highlightSegments(layoutPage, misread.anchors[0].marks);
assert.equal(segments.map((s) => s.text).join(''), layoutPage, 'segments rebuild the page exactly');
const marked = segments.filter((s) => s.mark).map((s) => s.text);
assert.deepEqual(marked, ['Table 5', '0.0591', 'Test'], 'label, value and row key are all marked');
const valueLine = layoutPage.split('\n')[1];
assert.ok(valueLine.indexOf('0.0591') > valueLine.indexOf('MLE-STAR'),
  'in the layout view 0.0591 visibly sits in the Table 6 column');
assert.deepEqual(view.highlightSegments('abcabc', ['abc', 'bca']).map((s) => s.mark), [true]);
assert.deepEqual(view.highlightSegments('', ['x']), [{ text: '', mark: false }]);

/* Review gating and the bound payload. */
assert.deepEqual(view.reviewGate(table5, false, ''), { allowed: true, needsAcknowledgement: false, reason: null });
assert.equal(view.reviewGate(staleQuote, false, 'reason').allowed, false);
assert.equal(view.reviewGate(staleQuote, true, '   ').allowed, false, 'a stale review needs a reason');
assert.equal(view.reviewGate(staleQuote, true, 'Checked the old print').allowed, true);
const broken = { ...table5, status: { ...table5.status, anchorVerification: 'mismatch' } };
assert.equal(view.reviewGate(broken, true, 'x').allowed, false, 'evidence that no longer verifies cannot be judged');

assert.deepEqual(view.claimReviewPayload(table5, 7, 'supports', { rationale: '  Row Test, column Accuracy.  ' }), {
  note_id: 'note-mle-star-p11', expected_note_revision: 7, claim_id: 'claim-table5-test',
  expected_claim_sha256: `sha256:${'1'.repeat(64)}`, expected_evidence_digests: [digestA, digestB],
  support_verdict: 'supports', rationale: 'Row Test, column Accuracy.',
});
assert.deepEqual(view.claimReviewPayload(misread, 7, 'contradicts', { acknowledgeStale: true }), {
  note_id: 'note-mle-star-p11', expected_note_revision: 7, claim_id: 'claim-table5-misread',
  expected_claim_sha256: `sha256:${'3'.repeat(64)}`, expected_evidence_digests: [digestA], support_verdict: 'contradicts',
}, 'acknowledgement is sent only for stale material');
assert.equal(view.claimReviewPayload(staleQuote, 2, 'insufficient-evidence',
  { acknowledgeStale: true, rationale: 'gone' }).acknowledge_stale_material, true);
assert.deepEqual(view.REVIEW_VERDICTS.map(([verdict]) => verdict),
  ['supports', 'partially-supports', 'contradicts', 'insufficient-evidence'], 'unchecked is never recordable');
assert.deepEqual(view.epistemicRows(table5.status).map(([label]) => label), [
  'Source identity', 'Material freshness', 'Mechanical check', 'Scientific support', 'Assessed by', 'Note review',
], 'the dimensions stay separate; nothing folds them into one "verified"');

/* The passage decoder: pinned bytes only, layout or an honest absence. */
const anchor = table5.anchors[0];
const span = (extra) => ({ spans: [{ file_sha256: `sha256:${MATERIAL}`, excerpt: 'flat text', ...extra }] });
const withLayout = readPassage(span({ layout_extraction: 'pdftotext-layout', layout_text: layoutPage }), anchor);
assert.equal(withLayout.layout, layoutPage);
assert.equal(withLayout.layoutNote, null);
const without = readPassage(span({ layout_extraction: 'unavailable' }), anchor);
assert.equal(without.layout, null, 'flattened text is never shown as the layout');
assert.match(without.layoutNote, /physical p\. 11 · Table 5/);
assert.throws(() => readPassage({ spans: [{ file_sha256: `sha256:${'0'.repeat(64)}`, excerpt: 'x' }] }, anchor),
  /material changed/);
assert.throws(() => readPassage({ spans: [] }, anchor), /no passage/);

/* A synthesis that only cites claims still surfaces disagreements and moved pins. */
const citedNote = { ...note, title: 'MLE-STAR analysis' };
const references = new El('div');
let opened;
renderClaimReview(references, {
  store: { get: (id) => id === citedNote.id ? citedNote : null },
  openNote: (record) => { opened = record; },
}, {
  id: 'note-synthesis', claims: [], claim_refs: [
    { note_id: citedNote.id, claim_id: table5.claimId, relation: 'contradicts', status: 'current' },
    { note_id: citedNote.id, claim_id: misread.claimId, relation: 'cites', status: 'changed' },
    { note_id: 'note-removed', claim_id: 'claim-removed', relation: 'refines', status: 'missing' },
  ],
});
assert.match(references.allText(), /Claim references.*contradicts.*0\.7343/s);
assert.match(references.allText(), /Cited claim has changed.*claim-table5-misread/s);
assert.match(references.allText(), /Cited claim is unavailable.*claim-removed/s);
assert.doesNotMatch(references.allText(), /Table 5 reports 0.0591/);
references.find('los-btn')[0].fire('click');
assert.equal(opened, citedNote);

/* The gesture is the app's alone. */
assert.ok(UI_GESTURE_CAPABILITIES.includes('claim.review.record'));

console.log('claim evidence UI: ok');
