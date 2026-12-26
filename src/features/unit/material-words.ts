/**
 * Material texts, set the way a person reads them.
 *
 * Core keeps the file inside a locator ("lecture-slides/VL 02.pdf, pp. 2-18") and
 * writes many curated reasons as one paragraph with four fixed headings in it.
 * Both are right as records and hard to read in a row. These functions take such a
 * string apart; they add no fact, and anything they do not recognise stays whole.
 */
const FILE_END = /\.(?:pdf|tex|md|html?|ipynb|py|txt|epub|djvu|zip)(?=$|[\s,;:)])/gi;

/** A piece in front of a file ending closes with that file's name: keep what stands before it. */
function withoutFileName(piece: string, first: boolean): string {
  const cuts = [piece.lastIndexOf(';'), piece.lastIndexOf(',')];
  if (!first) cuts.push(piece.lastIndexOf(':'), piece.search(/\s(?:and|&|\+)\s(?!.*\s(?:and|&|\+)\s)/));
  return piece.slice(0, Math.max(0, ...cuts));
}

/**
 * Where to look inside a source, short enough for one line: pages, chapters and tasks
 * without the file they are in and without asides. Null when only a file is named.
 */
export function placeWords(locator: string | null | undefined): string | null {
  const text = locator?.trim();
  if (!text) return null;
  const pieces = text.split(FILE_END);
  const last = pieces.length - 1;
  return pieces
    .map((piece, index) => (index === last ? piece : withoutFileName(piece, index === 0))
      .replace(/^[\s,;:)–—-]+|[\s,;:(]+$/g, '')
      .replace(/^(?:and|&|\+)\s+/i, ''))
    .filter((words) => /[\p{L}\p{N}]/u.test(words))
    .join(', ')
    .replace(/\s+\([^()]{4,}\)/g, '')
    .replace(/(?<![\d-])(\d{1,4})-(\d{1,4})(?![\d-])/g, '$1–$2')
    .replace(/\bphysical PDF\b/g, 'PDF')
    .replace(/\s+/g, ' ')
    .trim() || null;
}

export interface ReadableReason {
  /** What the material gives, in the curator's own words. */
  readonly lead: string;
  /** What followed under a heading: [label, text]. */
  readonly parts: readonly (readonly [label: string, text: string])[];
}

const HEADINGS = /(?:^|(?<=[.!?] ))(Contribution|Depth and prerequisites|Discriminator|Course boundary): /;
const LABELS: Readonly<Record<string, string>> = {
  'Depth and prerequisites': 'Level',
  Discriminator: 'Or take',
  'Course boundary': 'Course',
};
const INSTEAD = /^choose '.+' over '(.+?)' when you need this contribution; the neighboring route instead contributes: (.+)$/s;

/** A curated reason as its first sentence and a few labelled lines. */
export function readableReason(text: string): ReadableReason {
  const pieces = text.split(HEADINGS);
  if (pieces[0] !== '' || pieces[1] !== 'Contribution') return { lead: text, parts: [] };
  const parts: [string, string][] = [];
  for (let index = 3; index < pieces.length; index += 2) {
    const said = (pieces[index + 1] ?? '').trim();
    const other = INSTEAD.exec(said);
    parts.push([LABELS[pieces[index] ?? ''] ?? '', other ? `${other[1]}: ${other[2]}` : said]);
  }
  return { lead: (pieces[2] ?? '').trim(), parts };
}
