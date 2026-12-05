import type { ProjectionRecord } from '../../contracts/manifest';
import { asString } from '../../projection/readers';

/**
 * Notes a placement's locator names by id (UI audit STG-02).
 *
 * An exam-preparation stage may point at practice that lives in notes rather
 * than in one file: "note-aml-l02-mock-exam through note-aml-l11-mock-exam;
 * unopened questions only". The learner had to decode the ids. This reads
 * only what the locator declares: a token that is a projected note's id, and
 * one narrow range form, `A through B`, where A and B are ids that differ in
 * a single number. The range is walked number by number and keeps only ids
 * the projection knows, so nothing is invented and an unknown id stays text.
 * The locator itself is still shown as written; its instructions (here
 * "unopened questions only") are the author's and stay beside the links.
 */
export interface NamedNote {
  readonly id: string;
  readonly title: string;
  readonly record: ProjectionRecord;
}

const ID = '[a-z][a-z0-9]*(?:-[a-z0-9]+)+';
const ID_TOKEN = new RegExp(`(?<![A-Za-z0-9-])${ID}(?![A-Za-z0-9-])`, 'g');
const RANGE = new RegExp(`(${ID})\\s+(?:through|to|–|—)\\s+(${ID})`, 'g');
const MAX_RANGE = 40;

function rangeIds(first: string, last: string): string[] {
  const a = first.split(/(\d+)/);
  const b = last.split(/(\d+)/);
  if (a.length !== b.length) return [];
  let at = -1;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] === b[index]) continue;
    if (at !== -1 || index % 2 === 0) return [];
    at = index;
  }
  if (at === -1) return [first];
  const from = Number(a[at]);
  const to = Number(b[at]);
  const width = a[at]!.length === b[at]!.length && a[at]!.startsWith('0') ? a[at]!.length : 0;
  if (!(to > from) || to - from > MAX_RANGE) return [];
  const ids: string[] = [];
  for (let number = from; number <= to; number += 1) {
    const parts = [...a];
    parts[at] = width ? String(number).padStart(width, '0') : String(number);
    ids.push(parts.join(''));
  }
  return ids;
}

export function namedNotes(
  locator: string | null | undefined,
  lookup: (id: string) => ProjectionRecord | null,
): NamedNote[] {
  const text = locator ?? '';
  const ids: string[] = [];
  const add = (id: string) => { if (!ids.includes(id)) ids.push(id); };
  const covered: Array<[number, number]> = [];
  for (const match of text.matchAll(RANGE)) {
    const walked = rangeIds(match[1]!, match[2]!);
    if (!walked.length) continue;
    walked.forEach(add);
    covered.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  }
  for (const match of text.matchAll(ID_TOKEN)) {
    const start = match.index ?? 0;
    if (covered.some(([from, to]) => start >= from && start < to)) continue;
    add(match[0]);
  }
  return ids.flatMap((id) => {
    const record = lookup(id);
    if (!record || record.type !== 'note') return [];
    return [{ id, title: asString(record.title) ?? id, record }];
  });
}
