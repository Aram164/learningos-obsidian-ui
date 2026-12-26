/** One source: what it is, how to open it, where you use it and what you think of it. */
import { button, disclosure, projectedExcerpt } from '../../components';
import type { ProjectionRecord } from '../../contracts/manifest';
import { classifySourceAccess } from '../../features/library/access';
import { readLibraryRecord, readRelatedRecords, type LibraryRecordView } from '../../features/library/model';
import { unitLabel } from '../../features/module/labels';
import { materialTypeDef } from '../../features/unit/material-purpose';
import { asLabel, asString, asStrings } from '../../projection/readers';
import type { LibraryScreenHost } from '../screens';
import { plainWords } from './library-lists';
import { deskHead, deskHeading, deskPage, deskRow, moduleName, sideGroup, sideRow, textLink } from './parts';
import { peek } from './peek';
import { lecturePeek } from './peek-cards';
import { accessTrouble, byline, openDestination, sourceKind } from './source-row';

const sentence = (words: readonly string[]): string => words.map((word) => word.replaceAll('-', ' ')).join(', ');

function renderUse(main: HTMLElement, view: LibraryScreenHost, units: readonly LibraryRecordView[]): void {
  const { store, nav } = view.plugin;
  const section = main.createDiv({ cls: 'sd-source-use' });
  section.createEl('h2', { cls: 'sd-heading sd-purpose-title', text: 'Where you use it' });
  if (!units.length) {
    section.createEl('p', { cls: 'sd-note sd-inset', text: 'In no lecture yet.' });
    return;
  }
  const modules = new Map<string, LibraryRecordView[]>();
  for (const unit of units) {
    const id = asString(unit.record.module_id) ?? '';
    modules.set(id, [...(modules.get(id) ?? []), unit]);
  }
  for (const [id, taught] of modules) {
    const module = store.get(id);
    const body = section.createDiv({ cls: 'sd-notes-section' });
    if (module) deskHeading(body, moduleName(module), () => nav.openModule(id), 'h3', 'sd-type-head sd-source-use-head');
    for (const unit of taught) {
      const { number, title } = unitLabel(unit.record, module);
      const row = deskRow(body, 'sd-notes-set-head sd-source-use-row', null, () => nav.openUnit(unit.id));
      row.createSpan({ cls: 'sd-unit-number', text: number ?? '' });
      row.createSpan({ cls: 'sd-notes-set-name', text: title });
      peek(row, () => lecturePeek(store, unit.record));
    }
  }
}

function renderVerdict(main: HTMLElement, record: LibraryRecordView): void {
  if (!record.evaluations.length) return;
  const section = main.createDiv({ cls: 'sd-source-verdict' });
  section.createEl('h2', { cls: 'sd-heading sd-purpose-title', text: 'Your verdict' });
  for (const { roles, level, strengths, weaknesses, usefulSections } of record.evaluations) {
    const list = section.createDiv({ cls: 'sd-mrow-facts sd-inset' });
    const fact = (label: string, lines: readonly string[]) => {
      if (!lines.length) return;
      const row = list.createDiv({ cls: 'sd-mrow-fact' });
      row.createSpan({ cls: 'sd-mrow-fact-label', text: label });
      const words = row.createDiv({ cls: 'sd-mrow-fact-value sd-source-says-lines' });
      for (const line of lines) words.createDiv({ text: plainWords(line) });
    };
    fact('Good for', strengths);
    fact('Less good', weaknesses);
    fact('Read', usefulSections.map(({ section: part, note }) => (note ? `${part}: ${note}` : part)));
    fact('Use it as', roles.length ? [sentence(roles)] : []);
    fact('Level', level ? [sentence([level])] : []);
  }
}

export function renderDeskSource(view: LibraryScreenHost, resourceId: string): boolean {
  const { plugin } = view;
  const { store, nav } = plugin;
  const record = readLibraryRecord(store.get(resourceId));
  if (!record) return false;
  const access = classifySourceAccess(record, { isDirectory: (path: string) => plugin.isMaterialFolder(path) });
  const groupId = view.groupId;
  const group = groupId ? store.get(groupId) : null;
  const root = deskPage(view.contentEl, 'source-detail', store);
  deskHead(root, [
    { label: 'Library', go: () => nav.openLibraryHome('sources') },
    ...(group && groupId ? [{ label: asLabel(group), go: () => nav.openLibraryGroup('sources', groupId) }] : []),
    { label: record.title },
  ], view);

  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title sd-title-small', text: record.title });
  copy.createDiv({ cls: 'sd-facts', text: [byline(record), materialTypeDef(sourceKind(record)).singular].filter(Boolean).join(', ') });
  const trouble = accessTrouble(access);
  const authored = record.path;
  if (access.actions.length || authored) {
    const actions = root.createDiv({ cls: 'sd-mrow-actions sd-inset sd-source-actions' });
    access.actions.forEach((action, index) => {
      button(actions, action.label, () => openDestination(view, action), index === 0 ? 'cta' : 'quiet').setAttr('data-access-action', action.kind);
    });
    if (authored) button(actions, 'Open its record', () => plugin.openAuthoredPath(authored), 'quiet');
  }

  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main sd-source-main' });
  const side = layout.createDiv({ cls: 'sd-side' });
  const summary = plainWords(record.summary);
  if (summary) main.createEl('p', { cls: 'sd-reading sd-inset', text: projectedExcerpt(summary, 600) });
  const related = readRelatedRecords(store.related(record.id));
  renderUse(main, view, related.filter(({ type }) => type === 'unit'));
  renderVerdict(main, record);
  view.renderAttachments(main, record);
  if (related.some(({ type }) => type !== 'unit')) view.renderRelated(disclosure(main, 'Everything connected to it', 'sd-source-related'), record);

  const where = sideGroup(side, 'Where it is');
  if (trouble) where.createEl('p', { cls: 'sd-note', text: trouble });
  if (record.materialPath) where.createDiv({ cls: 'sd-row-facts sd-source-path', text: record.materialPath });
  const url = record.url;
  if (url) textLink(where, url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), () => plugin.openResource({ url })).addClass('sd-source-url');

  const shelves = asStrings(record.record.thematic_group_ids).map((id) => store.get(id)).filter((shelf): shelf is ProjectionRecord => Boolean(shelf));
  if (shelves.length) {
    const list = sideGroup(side, shelves.length === 1 ? 'Its shelf' : 'Its shelves');
    for (const shelf of shelves) sideRow(list, asLabel(shelf), () => nav.openLibraryGroup('sources', asString(shelf.id) ?? ''));
  }
  const lists = view.shelfIndex().get(record.id) ?? [];
  if (lists.length) {
    const reading = sideGroup(side, 'On reading lists', () => nav.openLibraryHome('topic-packs'));
    for (const { shelf, why } of lists) {
      const row = sideRow(reading, shelf.title, () => (shelf.type === 'topic-pack' ? nav.openTopicPackDetail(shelf.id) : nav.openCatalogueDetail(shelf.id)));
      if (why) peek(row, () => ({ title: shelf.title, text: plainWords(why) }));
    }
  }
  view.renderTechnical(disclosure(side, 'Technical details', 'sd-side-disclosure'), record);
  return true;
}
