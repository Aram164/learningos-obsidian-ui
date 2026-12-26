/**
 * Check the Atlas: what is missing, what does not fit together, what was retired.
 * Every number opens what it counts. That nothing is recorded does not mean that
 * nothing is there, so no line here judges a concept.
 */
import { plural } from '../../components';
import { canonicalSentence, diagnostics, summarize, type AtlasGraph } from '../../features/atlas/graph';
import type { AtlasScreenHost } from '../screens';
import { openAtlasStart } from './atlas-part';
import { conceptNames, runningName } from './concept-names';
import { pageIndex } from './page-index';
import { chevron, deskHead, deskPage, deskRow, growingList, moduleName, sideGroup, sideRow } from './parts';
import { conceptPeeks } from './peek-cards';

/** What cannot be right first, then what is missing, then what is only good to know. */
const CHECKS: ReadonlyArray<readonly [id: string, title: string, note: string]> = [
  ['strict-cycle', 'Going round in a circle', 'Each of them needs another one first, so they have no learning order.'],
  ['unresolved-concepts', 'Named, but not in the Atlas', 'A connection leads to them, but they are not recorded as concepts.'],
  ['relations-with-unresolved-source', 'Connections with a lost source', 'The source they name is no longer there.'],
  ['relations-outside-vocabulary', 'Connections of an unknown kind', 'They are kept, but they give no order and explain nothing.'],
  ['unrelated-concepts', 'Not connected yet', 'Nothing is recorded that joins them to another concept.'],
  ['concepts-without-module-evidence', 'In no module', 'No lecture, note or study plan names them.'],
  ['modules-without-concepts', 'Modules without concepts', 'Their lectures name no concept yet.'],
  ['relations-without-context', 'Connections without a reason', 'Nothing says why the two belong together.'],
  ['relations-without-source', 'Connections without a source', 'Nothing says where they come from.'],
  ['strict-roots', 'Nothing to learn first', 'No concept is recorded that comes before them.'],
  ['strict-leaves', 'Nothing builds on them yet', 'No concept is recorded that needs them.'],
  ['deprecated-concepts', 'No longer used', 'They are kept, but left out of the maps.'],
];
const NAMES_AT_ONCE = 18;
const CONNECTIONS_AT_ONCE = 6;

export function renderDeskAtlasChecks(view: AtlasScreenHost, graph: AtlasGraph): boolean {
  const { store, nav } = view.plugin;
  const preview = conceptPeeks(store, graph);
  const { concepts, relations } = summarize(graph);
  const entries = new Map(diagnostics(graph).filter(({ count }) => count).map((entry) => [entry.id, entry]));
  const known = CHECKS.filter(([id]) => entries.has(id));
  const other = [...entries.values()].filter(({ id }) => !CHECKS.some(([name]) => name === id)).map(({ id, title, meaning }) => [id, title, meaning] as const);

  const root = deskPage(view.contentEl, 'atlas-checks', store);
  deskHead(root, [{ label: 'Atlas', go: () => openAtlasStart(view) }, { label: 'Check the Atlas' }], view);
  const copy = root.createDiv({ cls: 'sd-title-copy' });
  copy.createEl('h1', { cls: 'sd-title', text: 'Check the Atlas', attr: { tabindex: '-1' } });
  copy.createDiv({ cls: 'sd-facts', text: `${plural(concepts, 'concept')} and ${plural(relations, 'connection')}` });
  const layout = root.createDiv({ cls: 'sd-plan-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main sd-atlas-browse' });
  const side = layout.createDiv({ cls: 'sd-side sd-mat-side' });

  const sheets = new Map<string, HTMLElement>();
  const checks = [...known, ...other];
  for (const [id, title, note] of checks) {
    const entry = entries.get(id);
    if (!entry) continue;
    const sheet = main.createDiv({ cls: 'sd-sheet sd-atlas-check', attr: { tabindex: '-1' } });
    sheets.set(id, sheet);
    sheet.createEl('h2', { cls: 'sd-heading', text: title });
    sheet.createEl('p', { cls: 'sd-note', text: note });
    if (entry.conceptIds.length) {
      conceptNames(sheet, {
        view, graph, preview, key: `check:${id}`, ids: entry.conceptIds, first: NAMES_AT_ONCE,
        open: (concept) => view.go({ concept, module: null, lens: 'prerequisites' }),
      });
    }
    const edges = entry.edgeIds.flatMap((edge) => graph.relationByIdentity.get(edge) ?? []);
    if (edges.length) {
      growingList(sheet, view.leaf, `check:${id}`, edges, CONNECTIONS_AT_ONCE, (edge) => {
        const row = deskRow(sheet, 'sd-atlas-check-row', null, () => view.go({ concept: edge.from, module: null, lens: 'prerequisites' }));
        row.createSpan({ cls: 'sd-row-copy', text: canonicalSentence(graph, edge) });
        chevron(row);
        return row;
      });
    }
    if (entry.moduleIds.length) {
      const names = sheet.createDiv({ cls: 'sd-concept-chips' });
      for (const module of entry.moduleIds) runningName(names, moduleName(store.get(module)), () => nav.openModule(module));
    }
  }
  pageIndex(root, side, 'Checks', checks.map(([id, title]) => ({
    label: title, count: String(entries.get(id)?.count ?? ''), part: () => sheets.get(id),
  })));
  sideRow(sideGroup(side, 'As one text'), 'Every area with its concepts', () => view.plugin.openVaultPath('generated/domain-atlas.md'));
  return true;
}
