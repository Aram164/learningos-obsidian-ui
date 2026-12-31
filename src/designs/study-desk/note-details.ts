/**
 * What is known about one note, opened in place under its row: what it says, whose
 * words it is, what it is about. Ids, paths and recorded sources come last, folded.
 */
import { button, disclosure, projectedExcerpt } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { authorWords } from '../../features/atlas/note-words';
import { noteAuthorLabel, noteAuthorOf, noteProse, noteRoleLabel, noteRoleOf, noteTitle } from '../../features/atlas/notes-organization';
import { renderPracticeReview } from '../../features/atlas/practice';
import { renderClaimReview } from '../../features/claims/claim-panel';
import { formulaText } from '../../infrastructure/formula-text';
import { asStrings, asText, isRecord } from '../../projection/readers';
import type { AtlasScreenHost } from '../screens';
import { runningName } from './concept-names';
import { peek, type PeekCard } from './peek';

const EXCERPT = 520;

function facts(parent: HTMLElement, rows: ReadonlyArray<readonly [string, string | null | undefined]>): HTMLElement {
  const list = parent.createDiv({ cls: 'sd-mrow-facts' });
  for (const [label, value] of rows) {
    if (!value) continue;
    const row = list.createDiv({ cls: 'sd-mrow-fact' });
    row.createSpan({ cls: 'sd-mrow-fact-label', text: label });
    row.createSpan({ cls: 'sd-mrow-fact-value', text: value });
  }
  return list;
}

function names(parent: HTMLElement, label: string): HTMLElement {
  const row = parent.createDiv({ cls: 'sd-mrow-fact' });
  row.createSpan({ cls: 'sd-mrow-fact-label', text: label });
  return row.createDiv({ cls: 'sd-concept-chips' });
}

const capital = (words: string | null): string | null => (words ? words.charAt(0).toUpperCase() + words.slice(1) : null);

export function renderNoteDetails(
  panel: HTMLElement,
  host: AtlasScreenHost,
  sources: ReadonlyMap<string, ProjectionRecord>,
  note: ProjectionRecord,
  preview: (concept: string) => PeekCard | null,
): void {
  const { nav, store } = host.plugin;
  const id = asText(note.id) ?? '';
  const summary = noteProse(note.summary);
  const question = isRecord(note.atlas_question) ? asText(note.atlas_question.text) : asText(note.atlas_question);
  if (summary) {
    // Markdown cleanup can eat TeX operators (for example x*y or x^*).
    const first = summary.split(/\n\s*\n/, 1)[0] ?? '';
    const letters = Array.from(first);
    const excerpt = !first.includes('$') ? projectedExcerpt(summary, EXCERPT)
      : letters.length > EXCERPT ? `${letters.slice(0, EXCERPT - 1).join('')}…` : first;
    void formulaText(panel.createEl('p', { cls: 'sd-mrow-rationale' }), excerpt);
  } else if (!question) {
    panel.createEl('p', { cls: 'sd-note', text: 'This note has no summary yet.' });
  }
  if (question) panel.createEl('p', { cls: 'sd-note', text: `Question: ${question}` });

  const about = facts(panel, [
    ['Written by', authorWords(note.authorship)],
    ['Kind', noteRoleOf(note) === 'unrecorded' ? null : noteRoleLabel(noteRoleOf(note))],
    ['State', capital(asText(note.state))],
  ]);
  const concepts = asStrings(note.concepts);
  if (concepts.length) {
    const line = concepts.length > 5
      ? disclosure(panel, `All ${concepts.length} linked concepts`, 'sd-fold').createDiv({ cls: 'sd-concept-chips' })
      : names(about, 'About');
    for (const concept of concepts) {
      const record = store.get(concept);
      if (record?.type !== 'concept') {
        line.createSpan({ cls: 'sd-quiet', text: `${concept} (no longer there)` });
        continue;
      }
      const name = runningName(line, noteTitle(record), () => host.go({ concept, module: null, lens: 'prerequisites', depth: 1 }));
      name.addClass('sd-note-concept');
      peek(name, () => preview(concept), 'below');
    }
  }

  renderPracticeReview(panel, host.plugin, note);
  renderClaimReview(panel, {
    store,
    openNote: (cited) => { void nav.openRecord(cited); },
    inspectClaimPassage: (claim, anchor) => host.inspectClaimPassage(claim, anchor),
    recordClaimReview: (claim, verdict, options) => host.recordClaimReview(claim, verdict, options),
  }, note);

  const actions = panel.createDiv({ cls: 'sd-mrow-actions' });
  button(actions, 'Open the note', () => nav.openRecord(note), 'quiet').addClass('sd-note-open');

  const key = `note:${id}:provenance`;
  const record = disclosure(panel, 'Where it comes from', 'sd-note-origin', {
    open: host.domains.disclosures.get(key) === true,
    onToggle: (open: boolean) => { host.domains.disclosures.set(key, open); },
  });
  const analysis = isRecord(note.material_analysis) ? note.material_analysis : null;
  const range = analysis && isRecord(analysis.inspected_range) ? analysis.inspected_range : null;
  const origin = analysis && isRecord(analysis.reading_origin) ? analysis.reading_origin : null;
  const origins = facts(record, [
    ['Full title', noteTitle(note)],
    ['Record', id],
    ['File', asText(note.path)],
    ['Recorded as', noteAuthorLabel(noteAuthorOf(note))],
    ['Review of meaning', asText(note.semantic_review)],
    ['Reviewed', asText(note.reviewed)],
    ['Material', asText(analysis?.material)],
    ['Pages read', range ? `${asText(range.start) ?? range.start ?? '?'} to ${asText(range.end) ?? range.end ?? '?'}` : null],
    ['How it was read', asText(analysis?.resolution)],
    ['Reading record', origin ? [
      asText(origin.card),
      typeof origin.version === 'number' ? `version ${origin.version}` : null,
      asText(origin.record_sha256) ? `record ${asText(origin.record_sha256)?.slice(0, 12)}…` : null,
    ].filter(Boolean).join(', ') : null],
    ...(Array.isArray(note.evidence) ? note.evidence : []).map((item): readonly [string, string] => ['Evidence',
      isRecord(item) && asText(item.type) && asText(item.ref) ? `${asText(item.type)}: ${asText(item.ref)}` : asText(item) ?? JSON.stringify(item)]),
  ]);
  const read = asText(analysis?.source_id);
  const recorded = [...new Set([...asStrings(note.sources), ...(read ? [read] : [])])];
  if (recorded.length) {
    const line = names(origins, recorded.length === 1 ? 'Source' : 'Sources');
    for (const source of recorded) {
      const known = sources.get(source);
      if (!known) { line.createSpan({ cls: 'sd-quiet', text: `${source} (no longer there)` }); continue; }
      runningName(line, noteTitle(known), () => nav.openSourceDetail(source))
        .addClass(source === read && !asStrings(note.sources).includes(source) ? 'sd-note-read-source' : 'sd-note-source');
    }
  }
}
