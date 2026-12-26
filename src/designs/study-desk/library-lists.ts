/**
 * Reading lists: which sources to read for one thing, in the order somebody gave
 * them, each with its reason. Core keeps them as catalogues and topic packs; to the
 * reader they are the same thing, so they share one list and one page.
 */
import { plural, projectedExcerpt } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import type { ManifestStore } from '../../manifest-store';
import { buildDomainReadModel } from '../../features/atlas/domain-model';
import { classifySourceAccess } from '../../features/library/access';
import { readLibraryRecord, type LibraryRecordView } from '../../features/library/model';
import { moduleShort, shelfCover } from '../../features/module/labels';
import { asRecords, asString, asStrings } from '../../projection/readers';
import { foldCase } from '../../sorting';
import type { LibraryScreenHost } from '../screens';
import { chevron, deskHead, deskPage, deskRow, sideGroup, sideRow } from './parts';
import { peek } from './peek';
import { sourceRow } from './source-row';

const PICTURES = /[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/gu;

/** His own words, without the little pictures and without record names. */
export function plainWords(value: string): string {
  return value.replace(PICTURES, '').replace(/\s*\(`?[\w-]+\.(?:md|ya?ml)`?\)/g, '').trim();
}

function openList(view: LibraryScreenHost, list: LibraryRecordView): unknown {
  view.selectedElementId = list.id;
  return list.type === 'topic-pack' ? view.plugin.nav.openTopicPackDetail(list.id) : view.plugin.nav.openCatalogueDetail(list.id);
}

export function readingListRow(parent: HTMLElement, view: LibraryScreenHost, list: LibraryRecordView): HTMLElement {
  const row = deskRow(parent, 'sd-list-row', null, () => openList(view, list));
  row.setAttr('data-record-id', list.id);
  const cover = shelfCover(asStrings(list.record.thematic_group_ids)[0] ?? '');
  row.createSpan({ cls: 'sd-mrow-tile' }).createSpan({ cls: 'sd-object sd-list-books', attr: { 'data-object': 'book', 'data-cover': cover, 'aria-hidden': 'true' } });
  const words = row.createSpan({ cls: 'sd-mrow-body' });
  words.createSpan({ cls: 'sd-mrow-title', text: list.title });
  const about = plainWords(list.purpose || list.summary);
  if (about) words.createSpan({ cls: 'sd-mrow-says', text: projectedExcerpt(about, 220) });
  row.createSpan({ cls: 'sd-row-next', text: plural(list.entries.length, 'source') });
  chevron(row);
  if (about) peek(row, () => ({ title: list.title, text: projectedExcerpt(about, 320) }));
  return row;
}

export function renderReadingLists(main: HTMLElement, view: LibraryScreenHost): void {
  const areas = buildDomainReadModel(view.plugin.store).domains
    .map((area) => ({ title: area.title, lists: area.shelves.flatMap((shelf) => readLibraryRecord(shelf) ?? []) }))
    .filter(({ lists }) => lists.length);
  if (!areas.length) main.createEl('p', { cls: 'sd-note sd-inset', text: 'No reading lists yet.' });
  for (const { title, lists } of areas) {
    const section = main.createDiv({ cls: 'sd-notes-section' });
    section.createEl('h2', { cls: 'sd-type-head', text: title });
    for (const list of lists) readingListRow(section, view, list);
  }
}

/** "sad" is written "SaD" everywhere else, "algo2" is "Algo 2". */
function groupWords(store: ManifestStore, key: string): string {
  const bare = (words: string) => foldCase(words).replace(/[\s-]+/g, '');
  for (const module of store.of('module')) {
    const names = [moduleShort(module), ...asRecords(module.components).map((part) => asString(part.short_title) ?? '')];
    const name = names.find((candidate) => candidate && bare(candidate) === bare(key));
    if (name) return name;
  }
  const words = key.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function renderDeskReadingList(view: LibraryScreenHost, id: string): boolean {
  const { store, nav } = view.plugin;
  const list = readLibraryRecord(store.get(id));
  if (!list) return false;
  const root = deskPage(view.contentEl, 'reading-list', store);
  deskHead(root, [
    { label: 'Library', go: () => nav.openLibraryHome('sources') },
    { label: 'Reading lists', go: () => nav.openLibraryHome('topic-packs') },
    { label: list.title },
  ], view);
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title sd-title-small', text: list.title });
  copy.createDiv({ cls: 'sd-facts', text: `${plural(list.entries.length, 'source')}, in the order to read them` });
  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main sd-reading-list' });
  const side = layout.createDiv({ cls: 'sd-side' });
  const about = [...new Set([plainWords(list.purpose), plainWords(list.summary)].filter(Boolean))];
  if (about.length) {
    const says = main.createDiv({ cls: 'sd-inset sd-reading-list-about' });
    for (const words of about) says.createEl('p', { cls: 'sd-reading', text: words });
  }
  const isDirectory = { isDirectory: (path: string) => view.plugin.isMaterialFolder(path) };
  let body: HTMLElement | null = null;
  let current: string | null = null;
  asRecords(list.record.entries).forEach((entry, index) => {
    const group = asString(entry.group) ?? '';
    if (!body || group !== current) {
      body = main.createDiv({ cls: 'sd-notes-section' });
      if (group) body.createEl('h2', { cls: 'sd-type-head', text: groupWords(store, group) });
      current = group;
    }
    const sourceId = asString(entry.source) ?? '';
    const source = readLibraryRecord(store.get(sourceId));
    const why = plainWords(asString(entry.why) ?? '');
    if (source) sourceRow(body, view, source, classifySourceAccess(source, isDirectory), { number: index + 1, why, fromGroupId: null });
    else body.createEl('p', { cls: 'sd-note sd-inset', text: `${index + 1}. ${sourceId || 'A source'} is no longer in the Library.` });
  });
  if (!list.entries.length) main.createEl('p', { cls: 'sd-note sd-inset', text: 'Nothing stands on this list yet.' });

  const shelves = asStrings(list.record.thematic_group_ids).map((group) => store.get(group)).filter((shelf): shelf is ProjectionRecord => Boolean(shelf));
  if (shelves.length) {
    const group = sideGroup(side, shelves.length === 1 ? 'Its shelf' : 'Its shelves');
    for (const shelf of shelves) sideRow(group, asString(shelf.title) ?? '', () => nav.openLibraryGroup('sources', asString(shelf.id) ?? ''));
  }
  if (list.path) sideRow(sideGroup(side, 'The list itself'), 'Open its file', () => view.plugin.openAuthoredPath(list.path ?? ''));
  return true;
}
