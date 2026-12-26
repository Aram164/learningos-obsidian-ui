import type { ProjectionRecord } from '../../contracts/manifest';
import { asString } from '../../projection/readers';
import { compareStrings } from '../../sorting';

/**
 * A module's announced exam sittings, read from Core's academic deadlines
 * (UI audit MOD-03).
 *
 * A replayed or old plan shows the dates it was written with, inside its own
 * stage titles. Those are the learner's words and stay as written. What the
 * screen can add is the projected fact beside them: which sittings were
 * announced, and which of them are already past.
 */
export interface ExamSitting {
  readonly label: string;
  readonly date: string;
  readonly past: boolean;
  readonly withdrawn: boolean;
}

/** Today as the learner's own calendar date, `YYYY-MM-DD`. */
export function localToday(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function examSittings(
  rows: readonly ProjectionRecord[],
  moduleId: string,
  today: string,
): ExamSitting[] {
  return rows
    .filter((row) => row.kind === 'exam' && asString(row.module_id) === moduleId)
    .flatMap((row) => {
      const date = asString(row.end_date) ?? asString(row.start_date);
      if (!date) return [];
      return [{
        label: asString(row.label) ?? 'Exam',
        date,
        past: date < today,
        withdrawn: row.registration_state === 'withdrawn',
      }];
    })
    .sort((left, right) => compareStrings(left.date, right.date));
}

export function formatSittingDate(date: string): string {
  const parsed = new Date(`${date}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? date
    : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(parsed);
}

/** A date the way it is said: "30 September", with its year only when that is not this one. */
export function spokenDate(date: string, now: Date = new Date()): string {
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'long', ...(parsed.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(parsed);
}

/** One sitting in words: `2. Termin · 30 Sep 2026 · past`. */
export function sittingText(sitting: ExamSitting): string {
  return [sitting.label, formatSittingDate(sitting.date),
    sitting.past ? 'past' : null, sitting.withdrawn ? 'withdrawn' : null].filter(Boolean).join(' · ');
}

/** Core's stage status as a learner reads it: a label, never a decision. */
const STAGE_STATE_WORDS: Readonly<Record<string, string>> = {
  active: 'in progress',
  pending: 'not started',
  complete: 'completed',
};

export function stageStateWords(status: string): string {
  return STAGE_STATE_WORDS[status] ?? status.replace(/-/g, ' ');
}
