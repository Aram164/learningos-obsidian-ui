import type { ProjectionRecord } from '../../contracts/manifest';
import { asStrings, asText, isRecord } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';

/**
 * Pure writing-first organization for Atlas Notes & shelves (Phase D, D9).
 *
 * Grouping rules:
 * - Working notes (`authorship === 'user'`) lead in their own section without
 *   hiding mixed or operator-drafted notes.
 * - Lecture reference fragments collapse ONLY when explicit Core-projected
 *   `material_analysis.source_id`, `material_analysis.material`, and normalized
 *   `contexts` match across >= 2 `role === 'reference'` notes with numeric
 *   `inspected_range.start`. Never groups by filename or title prefix.
 * - Note search matches title (rank 1), explicit linked concept titles &
 *   aliases (rank 2, reporting `Matched via <Concept>`), and note metadata
 *   (rank 3). Never mixes unrelated notes from the same lecture.
 */

export const NOTE_ROLE_LABELS: Readonly<Record<string, string>> = {
  crosswalk: 'Crosswalk',
  reference: 'Reference',
  synthesis: 'Synthesis',
  derivation: 'Derivation',
  'exercise-bank': 'Exercise bank',
  'mock-exam': 'Mock exam',
  implementation: 'Implementation',
  question: 'Question',
};

export const NOTE_AUTHOR_LABELS: Readonly<Record<string, string>> = {
  user: 'My note',
  mixed: 'Mixed authorship',
  'operator-drafted': 'Operator draft',
  external: 'External authorship',
  unrecorded: 'Authorship unrecorded',
};

export function noteRoleOf(record: ProjectionRecord): string {
  return asText(record.role) ?? 'unrecorded';
}

export function noteAuthorOf(record: ProjectionRecord): string {
  return asText(record.authorship) ?? 'unrecorded';
}

export function noteRoleLabel(role: string): string {
  return NOTE_ROLE_LABELS[role] ?? role;
}

export function noteAuthorLabel(author: string): string {
  return NOTE_AUTHOR_LABELS[author] ?? author;
}

export function noteTitle(record: ProjectionRecord): string {
  return asText(record.title) ?? asText(record.id) ?? 'Untitled record';
}

export function noteProse(value: unknown): string {
  const text = asText(value)?.trim() ?? '';
  return text.startsWith('<!--') ? '' : text;
}

export interface NoteSearchHit {
  readonly note: ProjectionRecord;
  /**
   * Deterministic relevance tier (N1):
   * 0 = unfiltered browse
   * 1 = exact title match
   * 2 = partial title match
   * 3 = explicit linked concept title or alias match
   * 4 = metadata / summary / domain match
   */
  readonly rank: 0 | 1 | 2 | 3 | 4;
  /** Explicit linked concept titles that satisfied the query (used for `Matched via <Concept>`). */
  readonly matchedConcepts: readonly string[];
}

function wordsMatch(words: readonly string[], parts: readonly unknown[]): boolean {
  if (!words.length) return true;
  const hay = foldCase(parts.map((part) => (typeof part === 'string' ? part : '')).join(' '));
  return words.every((word) => hay.includes(word));
}

export function matchNoteWithReasons(
  note: ProjectionRecord,
  query: string,
  conceptById: ReadonlyMap<string, ProjectionRecord>,
  wholeDomainMatches: boolean,
): NoteSearchHit | null {
  const trimmed = query.trim();
  const words = foldCase(trimmed).split(/\s+/).filter(Boolean);
  if (!words.length) {
    return { note, rank: 0, matchedConcepts: [] };
  }

  const foldedTitle = foldCase(noteTitle(note));
  const exactTitleMatched = foldedTitle === foldCase(trimmed);
  const titleMatched = exactTitleMatched || wordsMatch(words, [noteTitle(note)]);
  const matchedConcepts: string[] = [];
  for (const cid of asStrings(note.concepts)) {
    const concept = conceptById.get(cid);
    if (!concept || concept.type !== 'concept') continue;
    const cTitle = noteTitle(concept);
    const aliases = asStrings(concept.aliases);
    if (wordsMatch(words, [cTitle, ...aliases])) {
      if (!matchedConcepts.includes(cTitle)) matchedConcepts.push(cTitle);
    }
  }

  if (exactTitleMatched) {
    return { note, rank: 1, matchedConcepts: [] };
  }
  if (titleMatched) {
    return { note, rank: 2, matchedConcepts: [] };
  }
  if (matchedConcepts.length > 0) {
    return { note, rank: 3, matchedConcepts };
  }

  const material = isRecord(note.material_analysis) ? asText(note.material_analysis.material) : null;
  const metadataMatched = wholeDomainMatches || wordsMatch(words, [
    note.domain,
    note.role,
    noteRoleLabel(noteRoleOf(note)),
    noteAuthorLabel(noteAuthorOf(note)),
    note.state,
    noteProse(note.summary),
    material,
  ]);

  if (metadataMatched) {
    return { note, rank: 4, matchedConcepts: [] };
  }
  return null;
}

export interface NoteFragmentGroup {
  readonly key: string;
  readonly disclosureKey: string;
  readonly title: string;
  readonly sourceId: string;
  readonly sourceTitle: string | null;
  readonly material: string;
  readonly pageSpan: string | null;
  readonly fragments: readonly NoteSearchHit[];
  readonly totalInGroup: number;
  readonly autoExpand: boolean;
}

export type RankedNoteSearchItem =
  | { readonly kind: 'note'; readonly rank: number; readonly label: string; readonly hit: NoteSearchHit }
  | { readonly kind: 'group'; readonly rank: number; readonly label: string; readonly group: NoteFragmentGroup };

export interface OrganizedDomainNotes {
  readonly working: readonly NoteSearchHit[];
  readonly standalone: readonly NoteSearchHit[];
  readonly fragmentGroups: readonly NoteFragmentGroup[];
  /** Unified relevance-ordered stream used during targeted search (N1), keeping expanded groups in page order. */
  readonly rankedSearchItems: readonly RankedNoteSearchItem[];
  readonly totalNotes: number;
}

interface FragmentMeta {
  readonly key: string;
  readonly sourceId: string;
  readonly material: string;
  readonly contexts: readonly string[];
  readonly startPage: number;
  readonly endPage: number;
}

function readFragmentMeta(note: ProjectionRecord): FragmentMeta | null {
  if (noteRoleOf(note) !== 'reference') return null;
  if (!isRecord(note.material_analysis)) return null;
  const sourceId = asText(note.material_analysis.source_id)?.trim() ?? '';
  const material = asText(note.material_analysis.material)?.trim() ?? '';
  const range = note.material_analysis.inspected_range;
  if (!sourceId || !material || !isRecord(range)) return null;
  const start = typeof range.start === 'number' && Number.isFinite(range.start) ? range.start : null;
  if (start === null) return null;
  const end = typeof range.end === 'number' && Number.isFinite(range.end) ? range.end : start;
  const contexts = [...asStrings(note.contexts)].sort(compareStrings);
  const key = JSON.stringify([sourceId, material, contexts]);
  return { key, sourceId, material, contexts, startPage: start, endPage: end };
}

function humanDocumentTitle(material: string, fragments: readonly NoteSearchHit[]): string {
  const base = material.split('/').pop() ?? material;
  const stem = base
    .replace(/\.pdf$/i, '')
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\.pptx$/i, '')
    .trim();
  const numMatch = /^(\d+)[_\-\s]+(.+)$/.exec(stem);
  const cleanWords = (raw: string) => {
    const spaced = raw.replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
    return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : stem;
  };
  if (numMatch) {
    const num = numMatch[1] ?? '';
    const rest = cleanWords(numMatch[2] ?? '');
    const allShareLCode = fragments.every((hit) =>
      new RegExp(`\\bL0?${Number(num)}\\b`, 'i').test(noteTitle(hit.note)));
    if (allShareLCode) return `L${num.padStart(2, '0')} · ${rest}`;
    return `${num} · ${rest}`;
  }
  return cleanWords(stem) || base;
}

function authorPriority(note: ProjectionRecord): number {
  const a = noteAuthorOf(note);
  if (a === 'user') return 0;
  if (a === 'mixed') return 1;
  if (a === 'operator-drafted') return 2;
  if (a === 'external') return 3;
  return 4;
}

function compareHits(a: NoteSearchHit, b: NoteSearchHit, searching: boolean): number {
  if (searching && a.rank !== b.rank) return a.rank - b.rank;
  const pa = authorPriority(a.note);
  const pb = authorPriority(b.note);
  if (pa !== pb) return pa - pb;
  return compareStrings(noteTitle(a.note), noteTitle(b.note))
    || compareStrings(asText(a.note.id) ?? '', asText(b.note.id) ?? '');
}

export function organizeDomainNotes(
  domainId: string,
  allDomainNotes: readonly ProjectionRecord[],
  hits: readonly NoteSearchHit[],
  sourcesById: ReadonlyMap<string, ProjectionRecord>,
  searching: boolean,
): OrganizedDomainNotes {
  // Identify true multi-fragment groups across the domain's complete note set
  // (never collapsing a 1-item document, while keeping a real multi-fragment
  // group intact and auto-expanded when search narrows it to 1 matching child).
  const fullGroupCounts = new Map<string, number>();
  for (const note of allDomainNotes) {
    if (noteAuthorOf(note) === 'user') continue;
    const meta = readFragmentMeta(note);
    if (!meta) continue;
    fullGroupCounts.set(meta.key, (fullGroupCounts.get(meta.key) ?? 0) + 1);
  }

  const working: NoteSearchHit[] = [];
  const rest: NoteSearchHit[] = [];
  const buckets = new Map<string, Array<{ hit: NoteSearchHit; meta: FragmentMeta }>>();

  for (const hit of hits) {
    if (noteAuthorOf(hit.note) === 'user') {
      working.push(hit);
      continue;
    }
    const meta = readFragmentMeta(hit.note);
    if (meta && (fullGroupCounts.get(meta.key) ?? 0) >= 2) {
      const list = buckets.get(meta.key) ?? [];
      list.push({ hit, meta });
      buckets.set(meta.key, list);
    } else {
      rest.push(hit);
    }
  }

  const fragmentGroups: NoteFragmentGroup[] = [];
  for (const [key, items] of buckets.entries()) {
    const totalInGroup = fullGroupCounts.get(key) ?? items.length;
    if (totalInGroup < 2) {
      for (const item of items) rest.push(item.hit);
      continue;
    }
    items.sort((a, b) =>
      a.meta.startPage - b.meta.startPage
      || a.meta.endPage - b.meta.endPage
      || compareStrings(noteTitle(a.hit.note), noteTitle(b.hit.note)));
    const first = items[0]!.meta;
    const minStart = Math.min(...items.map((item) => item.meta.startPage));
    const maxEnd = Math.max(...items.map((item) => item.meta.endPage));
    const source = sourcesById.get(first.sourceId);
    const ctxSuffix = first.contexts.length ? `:${first.contexts.join(',')}` : '';
    const fragments = items.map((item) => item.hit);
    fragmentGroups.push({
      key,
      disclosureKey: `frag:${domainId}:${first.sourceId}:${first.material}${ctxSuffix}`,
      title: humanDocumentTitle(first.material, fragments),
      sourceId: first.sourceId,
      sourceTitle: source ? noteTitle(source) : null,
      material: first.material,
      pageSpan: `pp. ${minStart}–${maxEnd}`,
      fragments,
      totalInGroup,
      autoExpand: searching,
    });
  }

  working.sort((a, b) => compareHits(a, b, searching));
  rest.sort((a, b) => compareHits(a, b, searching));
  fragmentGroups.sort((a, b) => compareStrings(a.title, b.title) || compareStrings(a.material, b.material));

  // N1: active targeted search orders strictly by match relevance across
  // working notes, standalone notes, and matching document groups so an exact
  // title hit is never buried beneath a lower-relevance metadata hit.
  const rankedSearchItems: RankedNoteSearchItem[] = [];
  if (searching) {
    for (const hit of working) {
      rankedSearchItems.push({ kind: 'note', rank: hit.rank, label: noteTitle(hit.note), hit });
    }
    for (const hit of rest) {
      rankedSearchItems.push({ kind: 'note', rank: hit.rank, label: noteTitle(hit.note), hit });
    }
    for (const group of fragmentGroups) {
      const bestRank = Math.min(...group.fragments.map((f) => f.rank));
      rankedSearchItems.push({ kind: 'group', rank: bestRank, label: group.title, group });
    }
    rankedSearchItems.sort((a, b) =>
      a.rank - b.rank
      || compareStrings(a.label, b.label));
  }

  return {
    working,
    standalone: rest,
    fragmentGroups,
    rankedSearchItems,
    totalNotes: hits.length,
  };
}
