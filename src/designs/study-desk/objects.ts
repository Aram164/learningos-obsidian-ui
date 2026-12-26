/**
 * The drawn things of this design: a module as a cloth-bound book, and a small
 * object that says what a material is before its words are read. The drawing is
 * in the stylesheet; this file only names what to draw.
 */
import type { ProjectionRecord } from '../../contracts/manifest';
import type { MaterialTypeKey } from '../../features/unit/material-purpose';
import { asString } from '../../projection/readers';
import { coverOf, moduleName, moduleShort, sourceCover } from '../../features/module/labels';

type DrawnObject = 'slides' | 'notes' | 'page' | 'paper' | 'sheet' | 'web' | 'video' | 'course' | 'code' | 'book';

const OBJECT_OF: Readonly<Record<MaterialTypeKey, DrawnObject>> = {
  slides: 'slides', older: 'slides',
  scripts: 'notes', 'notes-docs': 'notes',
  recordings: 'video', videos: 'video',
  'exercise-sheets': 'sheet', solutions: 'sheet', 'past-exams': 'sheet', 'problem-sets': 'sheet', tasks: 'sheet',
  'web-pages': 'web', articles: 'page', papers: 'paper', textbooks: 'book', courses: 'course', code: 'code', other: 'page',
};

/** A textbook wears the cloth of its shelf; problems set from a book are that book. */
export function materialObject(parent: HTMLElement, type: MaterialTypeKey, source: ProjectionRecord | null | undefined): HTMLElement {
  const object = type === 'problem-sets' && asString(source?.source_type) === 'book' ? 'book' : OBJECT_OF[type];
  return parent.createSpan({
    cls: 'sd-object',
    attr: { 'data-object': object, 'aria-hidden': 'true', ...(object === 'book' ? { 'data-cover': sourceCover(source) } : {}) },
  });
}

/** What stands on a cover: the course's short name, or the first words of a title that has none. */
function coverWords(module: ProjectionRecord): string {
  const words = moduleName(module).split(/,| for | with /)[0] ?? '';
  return words && words.length <= 20 ? words : moduleShort(module);
}

/** A module as the book it is: its own cloth, its name in foil. */
export function moduleBook(parent: HTMLElement, module: ProjectionRecord, foot = ''): HTMLElement {
  const title = coverWords(module);
  const book = parent.createDiv({ cls: 'sd-book', attr: { 'data-cover': coverOf(module), 'aria-hidden': 'true' } });
  book.createSpan({ cls: `sd-book-title${title.length > 7 ? ' is-long' : ''}`, text: title });
  if (foot) book.createSpan({ cls: 'sd-book-foot', text: foot });
  return book;
}
