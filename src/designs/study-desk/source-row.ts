/** One learning source in a list, and how it can be opened. The same row stands on a shelf, in a search and in a reading list. */
import { icon } from '../../components';
import type { LibraryAccessFilter, SourceAccess, SourceDestinationAction } from '../../features/library/access';
import { LIBRARY_ACCESS_FILTERS } from '../../features/library/access';
import type { LibraryRecordView } from '../../features/library/model';
import { materialTypeDef, resolveType, targetOf, type MaterialTypeKey } from '../../features/unit/material-purpose';
import { foldCase } from '../../sorting';
import type { LibraryScreenHost } from '../screens';
import { materialObject } from './objects';
import { pullDown, type Choice } from './parts';
import { peek } from './peek';

/** What a source is, in the same words and drawings as on a lecture's materials page. */
export function sourceKind(source: LibraryRecordView): MaterialTypeKey {
  return resolveType({
    format: null, depth: null, scope: null, role: null, kind: null, triages: [], hasSource: true,
    sourceType: foldCase(source.sourceType) || null, target: targetOf(source.record),
  });
}

export function byline(source: LibraryRecordView): string {
  return [source.authors.join(', ') || source.organization, source.year].filter(Boolean).join(', ');
}

const ACCESS_WORDS: Readonly<Record<LibraryAccessFilter, string>> = {
  all: 'Any kind', youtube: 'On YouTube', 'local-pdf': 'PDF on this Mac', website: 'Website', 'local-folder': 'Folder on this Mac',
  online: 'Online', 'local-unavailable': 'File missing', 'record-only': 'Nothing to open',
};

/** What stands in the way of opening it. Null when it simply opens. */
export function accessTrouble(access: SourceAccess): string | null {
  if (access.isRecordOnly) return 'Nothing to open: neither a file nor a link is recorded.';
  if (access.localMissing) return access.hasOnline ? 'The file is missing, the link is there.' : 'The file is missing, and no link is recorded.';
  if (access.localUnknown) return access.hasOnline ? 'Not checked whether the file is there.' : 'Not checked whether the file is there, and no link is recorded.';
  return null;
}

export function openDestination(view: LibraryScreenHost, action: SourceDestinationAction): void {
  if (action.kind === 'local') view.plugin.openMaterialPath(action.target);
  else view.plugin.openResource({ url: action.target });
}

function destinationGlyph(action: SourceDestinationAction): string {
  if (/browse|folder/i.test(action.label)) return 'folder-open';
  if (action.kind === 'local' || /pdf/i.test(action.label)) return 'file-text';
  return /watch|channel|youtube/i.test(action.label) ? 'circle-play' : 'globe';
}

export function sourceRow(
  parent: HTMLElement,
  view: LibraryScreenHost,
  source: LibraryRecordView,
  access: SourceAccess,
  options: {
    readonly fromGroupId?: string | null; readonly units?: number; readonly number?: number; readonly why?: string;
    /** Its kind already stands above the list. */
    readonly typed?: boolean;
  } = {},
): HTMLElement {
  const type = sourceKind(source);
  const wrap = parent.createDiv({ cls: 'sd-mrow sd-library-source-row', attr: { 'data-record-id': source.id, 'data-access': access.badges.join('|') } });
  const line = wrap.createDiv({ cls: 'sd-mrow-main' });
  const open = line.createEl('button', { cls: 'sd-mrow-open sd-library-source-main is-clickable', attr: { type: 'button', 'data-record-id': source.id } });
  if (options.number) open.createSpan({ cls: 'sd-unit-number', text: String(options.number) });
  materialObject(open.createSpan({ cls: 'sd-mrow-tile' }), type, source.record);
  const words = open.createSpan({ cls: 'sd-mrow-body' });
  words.createSpan({ cls: 'sd-mrow-title-line' }).createSpan({ cls: 'sd-mrow-title', text: source.title });
  const by = byline(source);
  if (options.why) words.createSpan({ cls: 'sd-mrow-says sd-library-why', text: options.why });
  else if (by) words.createSpan({ cls: 'sd-mrow-says', text: by });
  const trouble = accessTrouble(access);
  if (trouble && !access.hasOnline) words.createSpan({ cls: 'sd-mrow-says sd-library-trouble', text: access.isRecordOnly ? 'Nothing to open' : 'File missing' });
  open.addEventListener('click', () => {
    view.selectedElementId = source.id;
    void view.plugin.nav.openSourceDetail(source.id, options.fromGroupId ?? view.groupId, view.query, view.facet, { ...view.filters });
  });
  peek(open, () => ({
    title: source.title, text: source.summary || source.purpose || null,
    facts: [['By', by], ['Kind', materialTypeDef(type).singular]].filter((fact): fact is [string, string] => Boolean(fact[1])),
  }));

  const right = line.createDiv({ cls: 'sd-mrow-right' });
  if (options.units || !options.typed) {
    const use = right.createDiv({ cls: 'sd-mrow-use' });
    if (options.units) use.createSpan({ cls: 'sd-mrow-stages', text: options.units === 1 ? 'In 1 lecture' : `In ${options.units} lectures` });
    if (!options.typed) use.createSpan({ cls: 'sd-mrow-kind', text: materialTypeDef(type).singular });
  }
  for (const action of access.actions) {
    const tool = right.createEl('button', {
      cls: 'sd-mrow-expand sd-tip sd-library-dest-action is-clickable',
      attr: { type: 'button', 'aria-label': action.ariaLabel, 'data-access-action': action.kind },
    });
    icon(tool.createSpan(), destinationGlyph(action));
    tool.createSpan({ cls: 'los-sr-only', text: action.label });
    tool.addEventListener('click', () => openDestination(view, action));
  }
  return wrap;
}

/** "Any kind": how a source opens. A way that leads to nothing here is not offered. */
export function accessChoice(
  parent: HTMLElement,
  counts: ReadonlyMap<LibraryAccessFilter, number>,
  active: LibraryAccessFilter,
  choose: (next: LibraryAccessFilter) => void,
): void {
  const choices = LIBRARY_ACCESS_FILTERS
    .filter(([id]) => id === 'all' || id === active || (counts.get(id) ?? 0) > 0)
    .map(([id]): Choice => (id === 'all' ? [id, ACCESS_WORDS.all] : [id, `${ACCESS_WORDS[id]} (${counts.get(id) ?? 0})`, ACCESS_WORDS[id]]));
  pullDown(parent, 'How it opens', choices, active, (value) => choose((LIBRARY_ACCESS_FILTERS.find(([id]) => id === value)?.[0]) ?? 'all'))
    .addClass('sd-library-access');
}
