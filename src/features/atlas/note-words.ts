/**
 * What a note is called in a list.
 *
 * Note titles carry their whole address: "AML L09 — Exercise Bank
 * (Backpropagation, Training)". In a list the subject comes first and the rest
 * goes under it: "Backpropagation, Training" over "Exercise bank, AML, Lecture 9".
 * Only the order of the words changes. A title that does not follow the pattern
 * stays as it is, and the full title stays on the note itself.
 */
import type { ProjectionRecord } from '../../contracts/manifest';
import { noteRoleLabel, noteRoleOf, noteTitle } from './notes-organization';

export interface NoteWords {
  readonly name: string;
  /** What it is and where it belongs. Empty when the record says neither. */
  readonly under: string;
  /** "Exercise bank", when the title says which part of a set it is. */
  readonly kind?: string;
  /** "Algo 2, Topic 1", when the title says where the set belongs. */
  readonly place?: string;
}

const KIND = /^(?:Ultimate )?(Reference|Exercise Bank|Mock Exam|Viva Drill)(?:: (.+)| \((.+)\))?$/;
const PLACE_WORD = /^(?:Lecture|Chapter|Kapitel|pp\.|×|Bonusblatt|[A-Z][A-Za-z]{0,3}|\S*\d\S*)$/;

/** "AML", "Algo 2 T02", "L06 pp. 15–23": a course code or a place in one, never a subject. */
function isPlace(head: string): boolean {
  return head.split(' ').every((word) => PLACE_WORD.test(word));
}

/** "AML L09" and "AML Lecture 06" are both read as they are called elsewhere: "AML, Lecture 9". */
function placeWords(head: string): string {
  return head
    .replace(/(?:^|\s)L0?(\d+)–L?0?(\d+)$/, ', Lectures $1 to $2')
    .replace(/(?:^|\s)(?:L|Lecture )0?(\d+)(?=\s|$)/, ', Lecture $1')
    .replace(/\sT0?(\d+)$/, ', Topic $1')
    .replace(/\s(pp\. )/, ', $1')
    .replace(/^, /, '');
}

function sentenceCase(words: string): string {
  return words.charAt(0) + words.slice(1).toLowerCase();
}

export function noteWords(note: ProjectionRecord): NoteWords {
  const title = noteTitle(note);
  const role = noteRoleOf(note);
  const kindOfNote = role === 'unrecorded' ? '' : noteRoleLabel(role);
  const [head = '', ...tail] = title.split(/ (?:—|-) /);
  const rest = tail.join(', ');
  if (!rest) return { name: title, under: kindOfNote };
  if (!isPlace(head)) return { name: head, under: rest };
  const kind = KIND.exec(rest);
  if (!kind) return { name: rest, under: [kindOfNote, placeWords(head)].filter(Boolean).join(', ') };
  const what = sentenceCase(kind[1] ?? '');
  const subject = kind[2] ?? kind[3];
  const place = placeWords(head);
  return subject
    ? { name: subject.charAt(0).toUpperCase() + subject.slice(1), under: `${what}, ${place}`, kind: what, place }
    : { name: what, under: place, kind: what, place };
}

/** Whose words it is, said to the reader. */
export function noteAuthorWords(note: ProjectionRecord): string {
  return authorWords(note.authorship);
}

export function authorWords(authorship: unknown): string {
  switch (authorship) {
    case 'user': return 'You';
    case 'mixed': return 'You and the agent';
    case 'operator-drafted': return 'The agent';
    case 'external': return 'Someone else';
    default: return '';
  }
}
