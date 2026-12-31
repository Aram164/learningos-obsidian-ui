/**
 * Pure presentation labels and cover tones derived from published module and
 * unit projection fields. Shared across interface designs.
 */
import type { ProjectionRecord } from '../../contracts/manifest';
import type { ManifestStore } from '../../manifest-store';
import { asLabel, asRecords, asString, asStrings } from '../../projection/readers';
import { unifiedShortModuleLabel } from '../../labels/module-short';
import { foldCase, upperCase } from '../../sorting';

const EXAMINATION_LABELS: Readonly<Record<string, string>> = {
  klausur: 'Written exam',
  muendlich: 'Oral exam',
  portfolio: 'Portfolio',
  project: 'Project assessment',
};

function words(value: string): string {
  const normalized = value
    .replaceAll('_', ' ')
    .replaceAll('-', ' ')
    .trim();

  return normalized
    ? upperCase(normalized[0]!)
      + normalized.slice(1)
    : '';
}

export function semesterLabel(value: string): string {
  const summer = /^sose-(\d{4})$/i.exec(value);
  if (summer) {
    return `Summer semester ${summer[1]}`;
  }

  const winter = /^wise-(\d{4})(?:-(\d{2,4}))?$/i.exec(value);
  if (winter) {
    const end = winter[2]
      ? `/${winter[2].length === 4 ? winter[2].slice(2) : winter[2]}`
      : '';
    return `Winter semester ${winter[1]}${end}`;
  }

  return words(value);
}

export function examinationLabel(value: string): string {
  return EXAMINATION_LABELS[foldCase(value)]
    ?? words(value);
}

export function statusLabel(value: string): string {
  return words(value);
}

export type Cover = 'wine' | 'teal' | 'ochre' | 'moss' | 'slate' | 'plum' | 'stone' | 'rust';

const NAMED_COVERS: Readonly<Record<string, Cover>> = {
  'module-hu-aml': 'wine',
  'module-hu-m2-statistik-analysis': 'teal',
  'module-hu-betriebssysteme': 'ochre',
  'module-hu-icop': 'moss',
};
const ACADEMIC_COVERS: readonly Cover[] = ['wine', 'teal', 'ochre', 'moss'];

/** One deterministic cover tone per module. Presentation only. */
export function coverOf(module: ProjectionRecord | null | undefined): Cover {
  const id = asString(module?.id) ?? '';
  const named = NAMED_COVERS[id];
  if (named) return named;
  if (id.startsWith('module-project-') || id.startsWith('module-foundation-')) return 'plum';
  const area = asString(module?.area_id);
  if (area === 'program-job' || area === 'program-skills') return 'slate';
  const hash = [...id].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
  return ACADEMIC_COVERS[hash % ACADEMIC_COVERS.length] ?? 'wine';
}

/**
 * One cloth per shelf of the Library, so a colour says the field wherever a book
 * from that shelf is met. Presentation only.
 */
const SHELF_COVERS: Readonly<Record<string, Cover>> = {
  'thematic-group-mathematics': 'teal',
  'thematic-group-optimization': 'moss',
  'thematic-group-machine-learning': 'wine',
  'thematic-group-ml-systems': 'plum',
  'thematic-group-data-systems': 'ochre',
  'thematic-group-algorithms': 'rust',
  'thematic-group-software': 'slate',
  'thematic-group-method-admin': 'stone',
};

export function shelfCover(groupId: string | null | undefined): Cover {
  return SHELF_COVERS[groupId ?? ''] ?? 'stone';
}

/** The cloth of the shelf a source stands on. */
export function sourceCover(source: ProjectionRecord | null | undefined): Cover {
  return shelfCover(asStrings(source?.thematic_group_ids)[0]);
}

/** "AML" from "Angewandtes Maschinelles Lernen (AML)", else the code, else initials. */
export function moduleShort(module: ProjectionRecord | null | undefined): string {
  const title = asLabel(module);
  const code = asString(module?.code);
  return unifiedShortModuleLabel(title, code) ?? title.slice(0, 3);
}

/** "AML", or the whole title when the module has no short name of its own. */
export function moduleName(module: ProjectionRecord | null | undefined): string {
  const authored = /\(([^)]{2,10})\)\s*$/.test(asLabel(module)) || Boolean(asString(module?.code));
  return authored ? moduleShort(module) : moduleLongTitle(module);
}

/** The title without its trailing parenthetical short code. */
export function moduleLongTitle(module: ProjectionRecord | null | undefined): string {
  return asLabel(module).replace(/\s*\([^)]{2,10}\)\s*$/, '');
}

export interface UnitLabel {
  /** "2" for a numbered lecture/chapter/week, null for anything else. */
  readonly number: string | null;
  /** "Lecture 2" for a lecture, else the short title. */
  readonly place: string;
  readonly title: string;
}

const PLACE = /(?:^|\s)(Lecture|Vorlesung|VL|Chapter|Kapitel|Week|Session)\s+(\d+)\s*[—–:-]\s*(.+)$/i;
const NUMBERED = /^0*(\d+)\s*[—–-]\s+(.+)$/;

/** Start a title with a capital, but leave a symbol alone: it is "k-Nearest Neighbors". */
function capital(text: string): string {
  return /^\p{Ll}\p{L}/u.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** The short name of the module's part a unit belongs to: "SaD" in the combined M2 module. */
function partShort(unit: ProjectionRecord | null | undefined, module: ProjectionRecord | null | undefined): string {
  const id = asString(unit?.component_id);
  return asString(asRecords(module?.components).find((row) => id && row.id === id)?.short_title) ?? '';
}

/**
 * Split "AML Lecture 02 — k-Nearest Neighbors" into place number and short title.
 * "BS 02 - Operating System Basics" says the same with fewer words, and
 * "Analysis Kapitel 3 — Folgen" says it in German.
 */
export function unitLabel(unit: ProjectionRecord | null | undefined, module?: ProjectionRecord | null): UnitLabel {
  const title = asLabel(unit);
  const placed = PLACE.exec(title);
  if (placed?.[1] && placed[2] && placed[3]) {
    const number = String(Number(placed[2]));
    return { number, place: `${placed[1]} ${number}`, title: capital(placed[3]) };
  }
  // "Analysis — calibration" names its own part, so nothing is cut before a dash.
  const short = [module ? moduleShort(module) : '', partShort(unit, module)]
    .find((name) => name && title.startsWith(`${name} `) && !/^[—–-]/.test(title.slice(name.length + 1))) ?? '';
  const bare = short ? title.slice(short.length + 1) : title;
  const numbered = short ? NUMBERED.exec(bare) : null;
  if (numbered?.[1] && numbered[2]) {
    return { number: numbered[1], place: `Lecture ${numbered[1]}`, title: capital(numbered[2]) };
  }
  const cased = capital(bare).replace(/\s+[—–]\s+/, ': ');
  return { number: null, place: cased.split(':')[0] ?? cased, title: cased };
}

/** The kinds of unit a module is made of. A single one, and the name of the list that holds them. */
export const CONTENTS: Readonly<Record<string, readonly [one: string, many: string]>> = {
  lecture: ['lecture', 'Lectures'], topic: ['topic', 'Topics'], milestone: ['milestone', 'Milestones'], bridge: ['bridge', 'Bridges'],
};

/** What some units are, counted: "15 lectures, 8 topics". An exam plan is not one of them. */
export function contentsWords(units: readonly ProjectionRecord[]): string {
  const counted = Object.entries(CONTENTS).map(([kind, [noun]]) => [noun, units.filter((unit) => unit.kind === kind).length] as const)
    .filter(([, count]) => count);
  // A bridge joins the parts of a module; it is worth a word only where there is nothing else.
  const said = counted.length > 1 ? counted.filter(([noun]) => noun !== 'bridge') : counted;
  return said.map(([noun, count]) => `${count} ${noun}${count === 1 ? '' : 's'}`).join(', ');
}

/** A stage's title without the plan's own running code: "AML.0 — cold calibration" is "Cold calibration". */
export function stageName(title: string): string {
  return capital(title.replace(/^[A-Za-z]\w*\.[A-Z]?\d*\s*[—–-]\s+/, ''));
}

/** "Summer 2026" or "Winter 2026/27", in the words of the semester's own record when there is one. */
export function moduleSemester(store: Pick<ManifestStore, 'rows'>, module: ProjectionRecord | null | undefined): string {
  const value = asString(module?.semester);
  if (!value) return '';
  const record = store.rows('semesters').find((row) => row.id === `semester-${value}`);
  return record ? semesterWords(asLabel(record)) : semesterLabel(value).replace(' semester ', ' ');
}

/** "WiSe 2026/27" as "Winter 2026/27". */
export function semesterWords(title: string): string {
  return title.replace(/^WiSe /, 'Winter ').replace(/^SoSe /, 'Summer ');
}

export function shortSemester(value: string): string {
  return semesterLabel(value).replace('Summer semester', 'SoSe').replace('Winter semester', 'WiSe');
}

function knowledgeNodes(unit: ProjectionRecord): readonly ProjectionRecord[] {
  const knowledgeMap = unit.knowledge_map;
  if (!knowledgeMap || typeof knowledgeMap !== 'object' || Array.isArray(knowledgeMap)) return [];
  const nodes = (knowledgeMap as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.filter((node): node is ProjectionRecord =>
    Boolean(node) && typeof node === 'object' && !Array.isArray(node));
}

/** How many of a module's lecture points have their topic list decided (empty counts). */
export function moduleTopicCoverage(
  store: Pick<ManifestStore, 'unitsFor'>,
  module: ProjectionRecord,
): string {
  const nodes = store.unitsFor(asString(module.id) ?? '').flatMap(knowledgeNodes);
  if (!nodes.length) return '';
  const lookedAt = nodes.filter((node) => Array.isArray(node.concept_ids)).length;
  return lookedAt < nodes.length
    ? `Topics: ${lookedAt} of ${nodes.length} lecture points`
    : '';
}

/** Semester or area, then how many units: the line under every module title. */
export function moduleFacts(
  store: Pick<ManifestStore, 'progress' | 'unitsFor'>,
  module: ProjectionRecord,
): string {
  const semester = asString(module.semester);
  const area = asString(module.area_id);
  const place = semester ? shortSemester(semester)
    : area === 'program-job' ? 'Job'
      : area === 'program-skills' ? 'Skills'
        : asString(module.kind) === 'project' ? 'Thesis & projects' : '';
  const units = store.progress(asString(module.id) ?? '').units_total;
  const topics = moduleTopicCoverage(store, module);
  return [
    place,
    units ? `${units} unit${units === 1 ? '' : 's'}` : '',
    topics,
  ].filter(Boolean).join(' · ');
}

/** How far along, in words, from Core's published counts and module status. */
export function moduleState(store: Pick<ManifestStore, 'progress'>, module: ProjectionRecord): string {
  const progress = store.progress(asString(module.id) ?? '');
  if (progress.stages_total && progress.stages_complete === progress.stages_total) return 'Done';
  return asString(module.status)?.replaceAll('-', ' ') ?? '';
}
