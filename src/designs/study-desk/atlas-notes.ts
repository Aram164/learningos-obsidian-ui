/**
 * Notes: everything written down, by area, on one page.
 *
 * Your own notes lead each area. A lecture's notes stand on one row under the
 * lecture's own name, page notes of one document are folded together, and the rest
 * follows. A search looks through every area at once, so it never ends in "it
 * matches somewhere else". Reading lists are about sources: they live in the Library.
 */
import { empty, icon, plural } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { buildDomainReadModel, type DomainGroupRow } from '../../features/atlas/domain-model';
import { lecturePlaces, noteSets, type NoteCourse, type NoteSet } from '../../features/atlas/note-sets';
import { authorWords, noteWords } from '../../features/atlas/note-words';
import {
  matchNoteWithReasons, noteAuthorOf, noteRoleLabel, noteRoleOf, noteTitle, organizeDomainNotes,
  type NoteFragmentGroup, type NoteSearchHit,
} from '../../features/atlas/notes-organization';
import { asText } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { openAtlasStart } from './atlas-part';
import { atlasSwitch } from './atlas-switch';
import { renderNoteDetails } from './note-details';
import { pageIndex } from './page-index';
import { deskHead, deskPage, deskRow, growingList, moreRow, pullDown, searchField, sideGroup, sideRow, type Choice } from './parts';
import { peek } from './peek';
import { conceptPeeks, listed, notePeek } from './peek-cards';

const ROWS_AT_ONCE = 8;
const RESULTS_AT_ONCE = 30;

/** The drawn object of a note: what you will hold when you open it. */
function objectOf(note: ProjectionRecord): string {
  switch (noteRoleOf(note)) {
    case 'exercise-bank': return 'sheet';
    case 'mock-exam': return 'paper';
    case 'crosswalk': return 'page';
    default: return 'notes';
  }
}

export function renderDeskAtlasNotes(host: AtlasScreenHost): boolean {
  const { store, nav } = host.plugin;
  const state = host.domains;
  const model = buildDomainReadModel(store);
  const areas = model.domains.filter((area) => area.notes.length);
  const concepts = new Map(store.of('concept').map((concept) => [asText(concept.id) ?? '', concept]));
  const taught = lecturePlaces(store);
  const preview = conceptPeeks(store);
  if (!areas.some((area) => area.id === state.selected)) state.selected = areas[0]?.id ?? null;
  if (!model.notes.some((note) => note.id === state.selectedNote)) state.selectedNote = null;
  if (state.role && !model.notes.some((note) => noteRoleOf(note) === state.role)) state.role = null;
  if (state.authorship && !model.notes.some((note) => noteAuthorOf(note) === state.authorship)) state.authorship = null;

  const root = deskPage(host.contentEl, 'atlas-notes', store);
  deskHead(root, [{ label: 'Atlas', go: () => openAtlasStart(host) }, { label: 'Notes' }], host, (slot) => atlasSwitch(slot, root, nav, 'domains', (target) => host.go(target)));
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Notes' });
  const own = model.notes.filter((note) => noteAuthorOf(note) === 'user').length;
  if (model.notes.length) {
    copy.createDiv({ cls: 'sd-facts', text: `${plural(model.notes.length, 'note')} in ${plural(areas.length, 'area')}${own ? `, ${own} of them your own` : ''}` });
  }

  const tools = root.createDiv({ cls: 'sd-page-tools' });
  searchField(tools, 'Search your notes', state.query, (value) => { state.query = value; draw(); }, { cls: 'sd-notes-find' });
  const present = (read: (note: ProjectionRecord) => string, words: (value: string) => string): Choice[] => [...new Set(model.notes.map(read))]
    .map((value): Choice => [value, words(value) || 'Not recorded'])
    .sort(([, left], [, right]) => compareStrings(left, right));
  pullDown(tools, 'Written by', [['', 'By anyone'], ...present(noteAuthorOf, (value) => (value === 'user' ? 'By you' : authorWords(value)))], state.authorship ?? '', (value) => {
    state.authorship = value || null;
    draw();
  }).addClass('sd-notes-by');
  pullDown(tools, 'Kind of note', [['', 'Any kind'], ...present(noteRoleOf, noteRoleLabel)], state.role ?? '', (value) => {
    state.role = value || null;
    draw();
  }).addClass('sd-notes-kind');
  const layout = root.createDiv({ cls: 'sd-plan-layout' });

  const hitsIn = (area: DomainGroupRow, query: string): NoteSearchHit[] => {
    const words = foldCase(query).split(/\s+/).filter(Boolean);
    const whole = words.length > 0 && words.every((word) => foldCase(`${area.id} ${area.title}`).includes(word));
    return area.notes.flatMap((note) => {
      if (state.role && noteRoleOf(note) !== state.role) return [];
      if (state.authorship && noteAuthorOf(note) !== state.authorship) return [];
      return matchNoteWithReasons(note, query, concepts, whole) ?? [];
    });
  };

  const noteRow = (parent: HTMLElement, { note, matchedConcepts }: NoteSearchHit): HTMLElement => {
    const id = asText(note.id) ?? '';
    const { name, under } = noteWords(note);
    const row = parent.createDiv({ cls: 'sd-mrow sd-note-row', attr: { 'data-note-id': id } });
    const line = row.createDiv({ cls: 'sd-mrow-main' });
    const open = line.createEl('button', { cls: 'sd-mrow-open sd-notes-row-open is-clickable', attr: { type: 'button' } });
    open.createSpan({ cls: 'sd-mrow-tile' }).createSpan({ cls: 'sd-object', attr: { 'data-object': objectOf(note), 'aria-hidden': 'true' } });
    const words = open.createSpan({ cls: 'sd-mrow-body' });
    words.createSpan({ cls: 'sd-mrow-title-line' }).createSpan({ cls: 'sd-mrow-title', text: name });
    if (matchedConcepts.length) words.createSpan({ cls: 'sd-mrow-says sd-notes-match-reason', text: `Linked to ${listed(matchedConcepts, 3)}` });
    else if (under) words.createSpan({ cls: 'sd-mrow-says', text: under });
    open.addEventListener('click', () => { void nav.openRecord(note); });
    peek(open, () => notePeek(note));

    const tool = line.createDiv({ cls: 'sd-mrow-right' }).createEl('button', {
      cls: 'sd-mrow-expand sd-note-more is-clickable',
      attr: { type: 'button', 'data-los-tab': id, 'data-row-key': `note:${id}` },
    });
    icon(tool.createSpan(), 'chevron-down');
    let details: HTMLElement | null = null;
    const show = (on: boolean) => {
      row.toggleClass('is-open', on);
      tool.setAttrs({ 'aria-expanded': String(on), 'aria-label': `${on ? 'Hide' : 'Show'} details: ${noteTitle(note)}` });
      if (on) {
        details ??= row.createDiv({ cls: 'sd-mrow-details' });
        details.empty();
        details.hidden = false;
        const panel = details.createDiv({ cls: 'sd-note-details', attr: { role: 'group', 'aria-label': `About ${noteTitle(note)}` } });
        renderNoteDetails(panel, host, model.sources, note, preview);
      } else if (details) {
        details.empty();
        details.hidden = true;
      }
    };
    row.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || state.selectedNote !== id) return;
      state.selectedNote = null;
      show(false);
      tool.focus({ preventScroll: true });
    });
    tool.addEventListener('click', () => {
      const on = tool.getAttribute('aria-expanded') !== 'true';
      if (on) state.selectedNote = id;
      else if (state.selectedNote === id) state.selectedNote = null;
      show(on);
    });
    show(state.selectedNote === id);
    return row;
  };

  /** A row that unfolds its notes in place. What was unfolded stays so in this pane. */
  const foldingRow = (wrap: HTMLElement, line: HTMLElement, cls: string, key: string, hits: readonly NoteSearchHit[], forced: boolean): HTMLElement => {
    const head = deskRow(line, cls, null, () => {
      const on = head.getAttribute('aria-expanded') !== 'true';
      state.disclosures.set(key, on);
      unfold(on);
    });
    head.setAttr('data-los-focus-key', `notes-group:${key}`);
    let body: HTMLElement | null = null;
    const unfold = (on: boolean) => {
      head.setAttr('aria-expanded', String(on));
      wrap.toggleClass('is-open', on);
      if (on) {
        body ??= wrap.createDiv({ cls: 'sd-notes-group-body' });
        body.empty();
        body.hidden = false;
        for (const hit of hits) noteRow(body, hit);
      } else if (body) {
        body.empty();
        body.hidden = true;
      }
    };
    // Drawn after its head has its words, so that it stands under them.
    queue.push(() => unfold(forced || state.disclosures.get(key) === true || hits.some(({ note }) => note.id === state.selectedNote)));
    return head;
  };
  const queue: Array<() => void> = [];
  const settle = () => { for (const next of queue.splice(0)) next(); };

  const setRow = (parent: HTMLElement, course: NoteCourse, set: NoteSet): void => {
    const wrap = parent.createDiv({ cls: 'sd-notes-set', attr: { 'data-note-set': set.key } });
    const line = wrap.createDiv({ cls: 'sd-notes-set-line' });
    const head = foldingRow(wrap, line, 'sd-notes-set-head', `set:${set.key}`, course.columns.flatMap(([part]) => set.parts.get(part) ?? []), false);
    head.createSpan({ cls: 'sd-unit-number', text: set.number ?? '' });
    head.createSpan({ cls: 'sd-notes-set-name', text: set.name });
    for (const [part, words] of course.columns) {
      const hit = set.parts.get(part);
      const cell = line.createDiv({ cls: 'sd-notes-cell' });
      if (!hit) continue;
      const open = deskRow(cell, 'sd-notes-part', `${words}: ${noteTitle(hit.note)}`, () => nav.openRecord(hit.note));
      open.setAttr('data-note-id', asText(hit.note.id) ?? '');
      open.createSpan({ cls: 'sd-object', attr: { 'data-object': part === 'exercises' ? 'sheet' : part === 'exam' ? 'paper' : 'notes', 'aria-hidden': 'true' } });
      peek(open, () => notePeek(hit.note));
    }
    settle();
  };

  const groupRow = (parent: HTMLElement, group: NoteFragmentGroup): HTMLElement => {
    const wrap = parent.createDiv({ cls: 'sd-notes-group', attr: { 'data-fragment-group': group.disclosureKey, 'data-fragment-count': String(group.fragments.length) } });
    const head = foldingRow(wrap, wrap, 'sd-notes-group-head', group.disclosureKey, group.fragments, group.autoExpand);
    head.createSpan({ cls: 'sd-mrow-tile' }).createSpan({ cls: 'sd-object sd-notes-pile', attr: { 'data-object': 'notes', 'aria-hidden': 'true' } });
    const words = head.createSpan({ cls: 'sd-mrow-body' });
    words.createSpan({ cls: 'sd-mrow-title', text: group.title.replace(/^L0?(\d+) · /, 'Lecture $1: ') });
    const shown = group.fragments.length;
    words.createSpan({
      cls: 'sd-mrow-says',
      text: [
        shown < group.totalInGroup ? `${shown} of ${plural(group.totalInGroup, 'note')}` : plural(shown, 'note'),
        group.pageSpan?.replace(/^pp\. (\d+)–(\d+)$/, 'pages $1 to $2'),
        group.sourceTitle,
      ].filter(Boolean).join(', '),
    });
    icon(head.createSpan({ cls: 'sd-turn' }), 'chevron-right');
    settle();
    return wrap;
  };

  const drawArea = (parent: HTMLElement, area: DomainGroupRow, hits: readonly NoteSearchHit[]): HTMLElement => {
    const section = parent.createEl('section', { cls: 'sd-notes-area', attr: { 'data-area': area.id, 'aria-label': area.title } });
    section.createEl('h2', { cls: 'sd-heading sd-purpose-title', text: area.title, attr: { tabindex: '-1' } });
    const { working, standalone, fragmentGroups } = organizeDomainNotes(area.id, area.notes, hits, model.sources, false);
    const { courses, rest } = noteSets(standalone, taught);
    const kinds = [working, courses, fragmentGroups, rest].filter((part) => part.length).length;
    const part = (cls: string, words: string): HTMLElement => {
      const body = section.createDiv({ cls: `sd-notes-section ${cls}` });
      if (kinds > 1) body.createEl('h3', { cls: 'sd-type-head', text: words });
      return body;
    };
    if (working.length) {
      const body = part('sd-notes-working-section', 'Your own');
      growingList(body, host.leaf, `notes:${area.id}:own:${state.role ?? ''}`, working, ROWS_AT_ONCE, (hit) => noteRow(body, hit));
    }
    for (const course of courses) {
      const body = section.createDiv({ cls: 'sd-notes-section sd-notes-course' });
      body.style.setProperty('--sd-parts', String(course.columns.length));
      const head = body.createDiv({ cls: 'sd-notes-course-head' });
      head.createEl('h3', { cls: 'sd-type-head', text: course.name });
      for (const [, words] of course.columns) head.createSpan({ cls: 'sd-notes-column', text: words, attr: { 'aria-hidden': 'true' } });
      for (const set of course.sets) setRow(body, course, set);
    }
    if (fragmentGroups.length) {
      const body = part('sd-notes-fragments-section', 'Page by page');
      for (const group of fragmentGroups) groupRow(body, group);
    }
    if (rest.length) {
      const body = part('sd-notes-other-section', courses.length || fragmentGroups.length ? 'More notes' : 'Written with the agent');
      growingList(body, host.leaf, `notes:${area.id}:${state.role ?? ''}:${state.authorship ?? ''}`, rest, ROWS_AT_ONCE, (hit) => noteRow(body, hit));
    }
    return section;
  };

  const drawResults = (main: HTMLElement, query: string): void => {
    const found = areas.flatMap((area) => organizeDomainNotes(area.id, area.notes, hitsIn(area, query), model.sources, true).rankedSearchItems)
      .sort((left, right) => left.rank - right.rank || compareStrings(left.label, right.label));
    const total = found.reduce((sum, item) => sum + (item.kind === 'group' ? item.group.fragments.length : 1), 0);
    main.createDiv({ cls: 'sd-facts sd-inset', text: total ? `${plural(total, 'note')} for “${query}”` : `No note matches “${query}”.`, attr: { role: 'status' } });
    const list = main.createDiv({ cls: 'sd-notes-section sd-notes-search-section' });
    growingList(list, host.leaf, `notes-search:${query}`, found, RESULTS_AT_ONCE, (item) => (item.kind === 'group' ? groupRow(list, item.group) : noteRow(list, item.hit)));
    const further = moreRow(main, `Look for “${query}” in the Library`, () => nav.openLibraryHome('sources', query));
    further.addClass('sd-notes-library');
    main.createEl('p', { cls: 'sd-note', text: 'Library searches source titles and metadata. Use Omnisearch to search inside files.' });
  };

  const draw = (): void => {
    layout.empty();
    const query = state.query.trim();
    const main = layout.createDiv({ cls: 'sd-plan-main sd-notes-main', attr: { role: 'group', 'aria-label': 'Notes' } });
    const side = layout.createDiv({ cls: 'sd-side sd-mat-side' });
    if (query) drawResults(main, query);
    else {
      const shown = areas.map((area) => [area, hitsIn(area, '')] as const).filter(([, hits]) => hits.length);
      const parts = shown.map(([area, hits]) => [area, hits.length, drawArea(main, area, hits)] as const);
      if (!parts.length) {
        empty(main, model.notes.length ? 'No note fits both choices' : 'No notes yet', model.notes.length ? 'Choose “By anyone” or “Any kind” to see the others.' : 'What you keep while studying appears here.');
      }
      pageIndex(root, side, 'Areas', parts.map(([area, amount, part]) => ({
        label: area.title, count: String(amount), part: () => part, before: () => { state.selected = area.id; },
      })));
    }
    sideRow(sideGroup(side, 'In the Library'), 'Reading lists', () => nav.openLibraryHome('topic-packs'), { under: 'Which sources to read, in order' });
  };
  draw();
  return true;
}
