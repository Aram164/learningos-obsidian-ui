/**
 * The notes of one lecture, together.
 *
 * A lecture usually has a reference note, an exercise bank and a mock exam, and
 * each of their titles words the subject differently. In a long list they become
 * one row under the lecture's own name. Notes are joined only by what is recorded:
 * the lecture names them as its own, or their titles carry the same course and the
 * same place ("Algo 2, Topic 1"). A bare "L06" joins nothing, because every course
 * has a lecture 6.
 */
import type { ProjectionRecord } from '../../contracts/manifest';
import { compareStrings } from '../../sorting';
import { moduleShort, unitLabel } from '../module/labels';
import { readArtifacts } from '../unit/model';
import { asRecords, asText } from '../../projection/readers';
import { noteWords } from './note-words';
import type { NoteSearchHit } from './notes-organization';

export type SetPart = 'reference' | 'exercises' | 'exam';

/** Where a lecture says a note belongs. */
export interface SetPlace {
  readonly key: string;
  readonly course: string;
  readonly number: string | null;
  readonly name: string;
  readonly order: number;
  readonly part: SetPart;
}

export interface NoteSet {
  readonly key: string;
  readonly number: string | null;
  readonly name: string;
  readonly parts: ReadonlyMap<SetPart, NoteSearchHit>;
}

export interface NoteCourse {
  readonly name: string;
  /** The parts any of its lectures has, in reading order, with the word for each. */
  readonly columns: ReadonlyArray<readonly [part: SetPart, words: string]>;
  readonly sets: readonly NoteSet[];
}

const PART_OF_ARTIFACT: Readonly<Record<string, SetPart>> = {
  ultimate_reference: 'reference', exercise_bank: 'exercises', mock_exam: 'exam',
};
const PART_OF_KIND: Readonly<Record<string, SetPart>> = {
  Reference: 'reference', 'Exercise bank': 'exercises', 'Mock exam': 'exam', 'Viva drill': 'exam',
};

/** Every note a lecture names as its own. One that two lectures name belongs to neither. */
export function lecturePlaces(store: {
  of(type: string): readonly ProjectionRecord[];
  get(id: string): ProjectionRecord | null | undefined;
}): ReadonlyMap<string, SetPlace> {
  const places = new Map<string, SetPlace | null>();
  for (const unit of store.of('unit')) {
    const id = asText(unit.id);
    const module = store.get(asText(unit.module_id) ?? '');
    if (!id || !module) continue;
    const component = asRecords(module.components).find((row) => row.id && row.id === unit.component_id);
    const label = unitLabel(unit, module);
    for (const [key, note] of readArtifacts(unit.artifacts).named) {
      const part = PART_OF_ARTIFACT[key];
      if (!part) continue;
      places.set(note, places.has(note) ? null : {
        key: id, part, course: asText(component?.short_title) ?? moduleShort(module),
        number: label.number, name: label.title, order: Number(label.number ?? unit.order ?? 0),
      });
    }
  }
  return new Map([...places].filter((entry): entry is [string, SetPlace] => entry[1] !== null));
}

/** The place a note's own title gives, when it names a course and a place in it. */
function titlePlace(note: ProjectionRecord): SetPlace | null {
  const { kind = '', place = '', name } = noteWords(note);
  const part = PART_OF_KIND[kind];
  const [course, where, ...more] = place.split(', ');
  if (!part || !course || !where || more.length) return null;
  const number = /(\d+)$/.exec(where)?.[1] ?? null;
  return { key: place, part, course, number, name, order: Number(number ?? 0) };
}

export function noteSets(
  hits: readonly NoteSearchHit[],
  taught: ReadonlyMap<string, SetPlace>,
): { readonly courses: readonly NoteCourse[]; readonly rest: readonly NoteSearchHit[] } {
  const found = new Map<string, { readonly first: SetPlace; name: string; readonly own: boolean; readonly parts: Map<SetPart, NoteSearchHit>; readonly examWords: Set<string> }>();
  const rest: NoteSearchHit[] = [];
  for (const hit of hits) {
    const named = taught.get(asText(hit.note.id) ?? '');
    const place = named ?? titlePlace(hit.note);
    const set = place && found.get(place.key);
    if (!place || set?.parts.has(place.part)) { rest.push(hit); continue; }
    const words = noteWords(hit.note);
    if (set) {
      set.parts.set(place.part, hit);
      // Every title of a set words the subject its own way; the shortest says it best.
      if (!set.own && words.name.length < set.name.length && words.name !== words.kind) set.name = words.name;
    } else {
      found.set(place.key, { first: place, name: place.name, own: Boolean(named), parts: new Map([[place.part, hit]]), examWords: new Set() });
    }
    if (place.part === 'exam') found.get(place.key)?.examWords.add(words.kind ?? 'Mock exam');
  }
  const courses = new Map<string, { sets: Array<NoteSet & { readonly order: number }>; examWords: Set<string> }>();
  for (const [key, set] of found) {
    // One note is a set only when its lecture says so; a title alone is not enough.
    if (!set.own && set.parts.size < 2) { rest.push(...set.parts.values()); continue; }
    const course = courses.get(set.first.course) ?? { sets: [], examWords: new Set<string>() };
    courses.set(set.first.course, course);
    course.sets.push({ key, number: set.first.number, name: set.name, parts: set.parts, order: set.first.order });
    for (const word of set.examWords) course.examWords.add(word);
  }
  return {
    rest: hits.filter((hit) => rest.includes(hit)),
    courses: [...courses].sort(([left], [right]) => compareStrings(left, right)).map(([name, { sets, examWords }]) => {
      const exam = examWords.size === 1 ? [...examWords][0] ?? 'Mock exam' : 'Exam';
      const words: ReadonlyArray<readonly [SetPart, string]> = [['reference', 'Reference'], ['exercises', 'Exercises'], ['exam', exam]];
      return {
        name,
        columns: words.filter(([part]) => sets.some((set) => set.parts.has(part))),
        sets: sets.sort((left, right) => left.order - right.order || compareStrings(left.name, right.name)),
      };
    }),
  };
}
