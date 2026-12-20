import { button, filterTabs, icon, plural, projectedExcerpt } from '../../components';
import {
  conceptLabel,
  evidenceFor,
  type AtlasEdge,
  type AtlasGraph,
} from '../../features/atlas/graph';
import { newDraft, renderRelationEditor } from '../../features/atlas/relation-editor';
import { nonNull, normalizeUnitRecord, orderModuleUnits, readModuleRecord } from '../../features/module/model';
import { asLabel, asString, asText } from '../../projection/readers';
import { compareStrings, foldCase } from '../../sorting';
import type { AtlasScreenHost } from '../screens';
import { chevron, coverOf, deskHead, deskPage, deskRow, moduleName, sideGroup, textLink, unitLabel } from './parts';

export type AtlasModuleViewMode = 'map' | 'list';
type ListFilter = 'all' | 'no-def' | 'unconnected';

const moduleModeByLeaf = new WeakMap<object, Map<string, AtlasModuleViewMode>>();
const listStateByLeaf = new WeakMap<object, { query: string; filter: ListFilter }>();

export function setAtlasModuleMode(leaf: object, moduleId: string, mode: AtlasModuleViewMode): void {
  let map = moduleModeByLeaf.get(leaf);
  if (!map) {
    map = new Map();
    moduleModeByLeaf.set(leaf, map);
  }
  map.set(moduleId, mode);
}

function getAtlasModuleMode(leaf: object, moduleId: string): AtlasModuleViewMode {
  return moduleModeByLeaf.get(leaf)?.get(moduleId) ?? 'map';
}

function isDefinedConcept(graph: AtlasGraph, id: string): boolean {
  const rec = graph.conceptById.get(id)?.record;
  return Boolean(asText(rec?.description));
}

function shortUnitPlace(host: AtlasScreenHost, moduleId: string, unitId: string): string {
  const unit = host.plugin.store.get(unitId);
  const mod = host.plugin.store.get(moduleId);
  if (!unit) return unitId;
  const label = unitLabel(unit, mod);
  return label.number ? `L${label.number.padStart(2, '0')}` : label.place;
}

function lectureTagFor(host: AtlasScreenHost, graph: AtlasGraph, moduleId: string, conceptId: string): string {
  const evidence = evidenceFor(graph, moduleId, conceptId);
  const unitIds = [...new Set(
    evidence.map((row) => asString(row.unit_id)).filter((id): id is string => Boolean(id)),
  )];
  if (!unitIds.length) return '';
  const first = shortUnitPlace(host, moduleId, unitIds[0]!);
  return unitIds.length > 1 ? `${first} +${unitIds.length - 1}` : first;
}

/**
 * Longest-path topological column assignment (3 tiers max: Learn first -> Then -> Builds to).
 * Cycle-safe: any cycle is flagged explicitly rather than looping infinitely.
 */
function assignDagColumns(
  ids: readonly string[],
  edges: readonly AtlasEdge[],
): { readonly tiers: string[][]; readonly hasCycle: boolean } {
  const idSet = new Set(ids);
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  const depth = new Map<string, number>();

  for (const id of ids) {
    indeg.set(id, 0);
    out.set(id, []);
    depth.set(id, 0);
  }

  for (const edge of edges) {
    const pre = edge.prerequisiteId;
    const dep = edge.dependentId;
    if (!pre || !dep || pre === dep || !idSet.has(pre) || !idSet.has(dep)) continue;
    out.get(pre)!.push(dep);
    indeg.set(dep, (indeg.get(dep) ?? 0) + 1);
  }

  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const visited: string[] = [];
  while (queue.length) {
    const curr = queue.shift()!;
    visited.push(curr);
    const currDepth = depth.get(curr) ?? 0;
    for (const next of out.get(curr) ?? []) {
      depth.set(next, Math.max(depth.get(next) ?? 0, currDepth + 1));
      const rem = (indeg.get(next) ?? 1) - 1;
      indeg.set(next, rem);
      if (rem === 0) queue.push(next);
    }
  }

  const hasCycle = visited.length < ids.length;
  if (hasCycle) {
    for (const id of ids) {
      if (!visited.includes(id)) depth.set(id, 1);
    }
  }

  const maxDepth = Math.max(0, ...[...depth.values()]);
  const numCols = maxDepth === 0 ? 1 : maxDepth === 1 ? 2 : 3;
  const tiers: string[][] = Array.from({ length: numCols }, () => []);
  for (const id of ids) {
    const raw = depth.get(id) ?? 0;
    const bucket = numCols === 1 ? 0 : numCols === 2 ? (raw > 0 ? 1 : 0) : raw === 0 ? 0 : raw === maxDepth ? 2 : 1;
    tiers[bucket]!.push(id);
  }
  return { tiers, hasCycle };
}

/**
 * Study Desk v3 Atlas Module Map (Figma V3-B, 84:903) and List View (V3-B', 97:2018).
 */
export function renderDeskAtlasModule(
  view: AtlasScreenHost,
  graph: AtlasGraph,
  moduleId: string,
): boolean {
  const { plugin } = view;
  const { store, nav } = plugin;
  const modRecord = store.get(moduleId);
  const modLabel = modRecord ? moduleName(modRecord) : moduleId;
  const mode = getAtlasModuleMode(view.leaf, moduleId);

  const root = deskPage(view.contentEl, 'atlas-module', store);
  const toolbarActions = deskHead(root, [
    { label: 'Atlas', go: () => view.go({ concept: null, module: null, lens: 'prerequisites' }) },
    { label: modLabel },
  ], view);

  filterTabs<AtlasModuleViewMode>(
    toolbarActions,
    'Module Atlas layout',
    [['map', 'Map'], ['list', 'List']],
    mode,
    (next) => {
      setAtlasModuleMode(view.leaf, moduleId, next);
      view.render();
    },
  );

  const moduleBoard = view.boardCatalog().find((entry) => entry.kind === 'module' && entry.id === moduleId) ?? null;
  if (moduleBoard) {
    button(toolbarActions, 'Open board', () => void view.openAtlasBoard(moduleBoard), 'quiet');
    button(toolbarActions, 'Refresh board', () => void view.refreshAtlasBoard(moduleBoard), 'quiet');
  }
  button(toolbarActions, 'Add connection', () => { view.editor = newDraft(); view.render(); }, 'quiet');

  const modConceptIds = [...(graph.conceptsByModule.get(moduleId) ?? [])];
  const modSet = new Set(modConceptIds);

  const intraStrict: AtlasEdge[] = [];
  const intraSemantic: AtlasEdge[] = [];
  const fromOther: AtlasEdge[] = [];
  const leadsToOther: AtlasEdge[] = [];
  const strictParticipants = new Set<string>();
  const semanticParticipants = new Set<string>();

  for (const edge of graph.edges) {
    if (edge.layer === 'strict' && edge.prerequisiteId && edge.dependentId) {
      const preIn = modSet.has(edge.prerequisiteId);
      const depIn = modSet.has(edge.dependentId);
      if (preIn && depIn) {
        intraStrict.push(edge);
        strictParticipants.add(edge.prerequisiteId);
        strictParticipants.add(edge.dependentId);
      } else if (!preIn && depIn) {
        fromOther.push(edge);
      } else if (preIn && !depIn) {
        leadsToOther.push(edge);
      }
    } else if (edge.layer === 'semantic') {
      const fromIn = modSet.has(edge.from);
      const toIn = modSet.has(edge.to);
      if (fromIn && toIn) {
        intraSemantic.push(edge);
        semanticParticipants.add(edge.from);
        semanticParticipants.add(edge.to);
      } else if (fromIn) {
        semanticParticipants.add(edge.from);
      } else if (toIn) {
        semanticParticipants.add(edge.to);
      }
    }
  }

  const definedCount = modConceptIds.filter((id) => isDefinedConcept(graph, id)).length;
  const connectedCount = modConceptIds.filter((id) =>
    strictParticipants.has(id)
    || semanticParticipants.has(id)
    || fromOther.some((e) => e.dependentId === id)
    || leadsToOther.some((e) => e.prerequisiteId === id),
  ).length;

  const head = root.createDiv({
    cls: 'sd-title-row sd-atlas-mod-head',
    attr: modRecord ? { 'data-cover': coverOf(modRecord) } : {},
  });
  const headCopy = head.createDiv({ cls: 'sd-title-copy' });
  headCopy.createEl('h1', { cls: 'sd-title', text: modLabel });
  headCopy.createDiv({
    cls: 'sd-facts',
    text: [
      plural(modConceptIds.length, 'concept'),
      `${definedCount} defined`,
      `${connectedCount} connected`,
      plural(intraStrict.length, 'prerequisite link'),
    ].join(' · '),
  });
  const headTools = head.createDiv({ cls: 'sd-title-tools' });
  textLink(headTools, 'Open module', () => nav.openModule(moduleId));
  if (plugin.settings.showAiRecommendation) {
    button(headTools, 'Ask the agent', () => {
      void plugin.askAiScoped(
        `Review and improve the Atlas concept map for ${modLabel} (${moduleId}): ${modConceptIds.length} concepts (${definedCount} defined, ${connectedCount} connected, ${intraStrict.length} intra-module prerequisite edges).`,
        {
          kind: 'atlas-module-map',
          module_id: moduleId,
          module_title: modLabel,
          concept_count: String(modConceptIds.length),
          defined_count: String(definedCount),
          connected_count: String(connectedCount),
        },
      );
    }, 'quiet');
  }

  if (view.editor) {
    renderRelationEditor(root, view, graph, view.editor);
  }

  if (!modConceptIds.length) {
    const emptyBox = root.createDiv({ cls: 'sd-card' });
    emptyBox.createEl('h2', { cls: 'sd-heading', text: 'No concepts linked to this module yet' });
    emptyBox.createEl('p', {
      cls: 'sd-note',
      text: 'Concepts appear here once study stages, notes, or knowledge maps link them to this module.',
    });
    textLink(emptyBox, 'Return to Atlas', () => view.go({ concept: null, module: null, lens: 'prerequisites' }));
    return true;
  }

  if (mode === 'list') {
    renderModuleListView(root, view, graph, moduleId, modConceptIds, strictParticipants, semanticParticipants);
    return true;
  }

  // V3-B Interactive SVG DAG Map View
  const layout = root.createDiv({ cls: 'sd-plan-layout sd-atlas-map-layout' });
  const main = layout.createDiv({ cls: 'sd-plan-main sd-atlas-map-main' });
  const side = layout.createDiv({ cls: 'sd-side sd-atlas-map-side' });

  const strictIds = modConceptIds.filter((id) => strictParticipants.has(id));
  const semanticOnlyIds = modConceptIds.filter((id) => !strictParticipants.has(id) && semanticParticipants.has(id));
  const unconnectedIds = modConceptIds.filter((id) => !strictParticipants.has(id) && !semanticParticipants.has(id));

  if (strictIds.length) {
    const { tiers, hasCycle } = assignDagColumns(strictIds, intraStrict);
    const tierTitles = tiers.length === 1
      ? ['Module concepts']
      : tiers.length === 2
        ? ['Learn first', 'Builds to']
        : ['Learn first', 'Then', 'Builds to'];

    if (hasCycle) {
      main.createDiv({
        cls: 'sd-callout',
        text: 'Some prerequisite links in this module form a cycle; affected concepts are shown in the middle column.',
      });
    }

    const stage = main.createDiv({ cls: 'sd-atlas-dag-stage', attr: { role: 'region', 'aria-label': `${modLabel} prerequisite map` } });
    const svgNS = 'http://www.w3.org/2000/svg';
    const doc = stage.ownerDocument ?? globalThis.document;
    const svg = typeof doc?.createElementNS === 'function'
      ? doc.createElementNS(svgNS, 'svg')
      : null;
    if (svg) {
      svg.setAttribute('class', 'sd-atlas-dag-svg');
      svg.setAttribute('aria-hidden', 'true');
      stage.appendChild(svg);
    }

    const cols = stage.createDiv({ cls: `sd-atlas-dag-cols is-cols-${tiers.length}` });
    const nodeButtons = new Map<string, HTMLButtonElement>();
    const edgePaths: Array<{ readonly edge: AtlasEdge; readonly pathEl: SVGPathElement }> = [];

    const setHighlight = (focusId: string | null) => {
      if (!focusId) {
        for (const btn of nodeButtons.values()) {
          btn.toggleClass('is-highlighted', false);
          btn.toggleClass('is-dimmed', false);
        }
        for (const item of edgePaths) {
          item.pathEl.classList.remove('is-highlighted', 'is-dimmed');
        }
        return;
      }
      const neighbors = new Set<string>([focusId]);
      for (const edge of intraStrict) {
        if (edge.prerequisiteId === focusId && edge.dependentId) neighbors.add(edge.dependentId);
        if (edge.dependentId === focusId && edge.prerequisiteId) neighbors.add(edge.prerequisiteId);
      }
      for (const [id, btn] of nodeButtons.entries()) {
        btn.toggleClass('is-highlighted', neighbors.has(id));
        btn.toggleClass('is-dimmed', !neighbors.has(id));
      }
      for (const item of edgePaths) {
        const active = item.edge.prerequisiteId === focusId || item.edge.dependentId === focusId;
        item.pathEl.classList.toggle('is-highlighted', active);
        item.pathEl.classList.toggle('is-dimmed', !active);
      }
    };

    tiers.forEach((tierIds, tierIndex) => {
      const col = cols.createDiv({ cls: 'sd-atlas-dag-col' });
      col.createDiv({ cls: 'sd-eyebrow sd-atlas-dag-col-head', text: `${tierTitles[tierIndex] ?? 'Stage'} · ${tierIds.length}` });
      const stack = col.createDiv({ cls: 'sd-atlas-dag-col-nodes' });
      for (const id of tierIds) {
        const label = conceptLabel(graph, id);
        const defined = isDefinedConcept(graph, id);
        const lecTag = lectureTagFor(view, graph, moduleId, id);
        const inCount = intraStrict.filter((e) => e.dependentId === id).length;
        const outCount = intraStrict.filter((e) => e.prerequisiteId === id).length;
        const btn = stack.createEl('button', {
          cls: `sd-atlas-node-card is-clickable${defined ? ' is-defined' : ' is-undefined'}`,
          attr: {
            type: 'button',
            'data-concept-id': id,
            'aria-label': `Open concept: ${label}${lecTag ? `, ${lecTag}` : ''}, ${defined ? 'defined' : 'no definition yet'}`,
          },
        });
        const top = btn.createDiv({ cls: 'sd-atlas-node-top' });
        top.createSpan({ cls: `sd-atlas-def-dot${defined ? ' is-defined' : ''}`, attr: { 'aria-hidden': 'true' } });
        top.createSpan({ cls: 'sd-atlas-node-label', text: label });
        const meta = btn.createDiv({ cls: 'sd-atlas-node-meta' });
        if (lecTag) meta.createSpan({ cls: 'sd-atlas-node-lec', text: lecTag });
        meta.createSpan({
          cls: 'sd-atlas-node-deg',
          text: `${inCount} in · ${outCount} out`,
        });
        btn.addEventListener('mouseenter', () => setHighlight(id));
        btn.addEventListener('mouseleave', () => setHighlight(null));
        btn.addEventListener('focus', () => setHighlight(id));
        btn.addEventListener('blur', () => setHighlight(null));
        btn.addEventListener('click', () => view.go({ concept: id, module: moduleId, lens: 'prerequisites' }));
        nodeButtons.set(id, btn);
      }
    });

    if (svg && typeof stage.getBoundingClientRect === 'function') {
      const drawEdges = () => {
        while (svg.firstChild) svg.removeChild(svg.firstChild);
        edgePaths.length = 0;
        const stageRect = stage.getBoundingClientRect();
        if (!stageRect.width || !stageRect.height) return;
        svg.setAttribute('viewBox', `0 0 ${Math.round(stageRect.width)} ${Math.round(stageRect.height)}`);
        const defs = doc.createElementNS(svgNS, 'defs');
        const marker = doc.createElementNS(svgNS, 'marker');
        marker.setAttribute('id', `sd-dag-arrow-${moduleId}`);
        marker.setAttribute('viewBox', '0 0 8 8');
        marker.setAttribute('refX', '7');
        marker.setAttribute('refY', '4');
        marker.setAttribute('markerWidth', '6');
        marker.setAttribute('markerHeight', '6');
        marker.setAttribute('orient', 'auto');
        const poly = doc.createElementNS(svgNS, 'path');
        poly.setAttribute('d', 'M 0 1 L 7 4 L 0 7 z');
        poly.setAttribute('fill', 'currentColor');
        marker.appendChild(poly);
        defs.appendChild(marker);
        svg.appendChild(defs);

        for (const edge of intraStrict) {
          const fromEl = edge.prerequisiteId ? nodeButtons.get(edge.prerequisiteId) : null;
          const toEl = edge.dependentId ? nodeButtons.get(edge.dependentId) : null;
          if (!fromEl || !toEl) continue;
          const a = fromEl.getBoundingClientRect();
          const b = toEl.getBoundingClientRect();
          const sameCol = Math.abs(a.left - b.left) < 16;
          const x1 = sameCol ? (a.right - stageRect.left) : (a.right - stageRect.left);
          const y1 = a.top + a.height / 2 - stageRect.top;
          const x2 = sameCol ? (b.right - stageRect.left) : (b.left - stageRect.left);
          const y2 = b.top + b.height / 2 - stageRect.top;
          const dx = sameCol ? 28 : Math.max(24, (x2 - x1) * 0.45);
          const d = sameCol
            ? `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 + dx} ${y2}, ${x2} ${y2}`
            : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
          const pathEl = doc.createElementNS(svgNS, 'path');
          pathEl.setAttribute('d', d);
          pathEl.setAttribute('class', 'sd-atlas-dag-edge');
          pathEl.setAttribute('marker-end', `url(#sd-dag-arrow-${moduleId})`);
          svg.appendChild(pathEl);
          edgePaths.push({ edge, pathEl });
        }
      };

      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(drawEdges) : null;
      let observer: ResizeObserver | null = null;
      if (typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(() => drawEdges());
        observer.observe(stage);
      }
      view.addRenderCleanup(() => {
        if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        observer?.disconnect();
      });
    }
  } else {
    const emptyMap = main.createDiv({ cls: 'sd-card' });
    emptyMap.createEl('h2', { cls: 'sd-heading', text: 'No learning order mapped in this module yet' });
    emptyMap.createEl('p', {
      cls: 'sd-note',
      text: `${plural(modConceptIds.length, 'concept')} belong to ${modLabel}, but no intra-module prerequisite edges are authored yet. Switch to List view or ask the agent to propose prerequisite links.`,
    });
    const rowActions = emptyMap.createDiv({ cls: 'sd-checkin-actions' });
    button(rowActions, 'Open list view', () => {
      setAtlasModuleMode(view.leaf, moduleId, 'list');
      view.render();
    }, 'cta');
    button(rowActions, 'Add connection', () => { view.editor = newDraft(); view.render(); }, 'quiet');
  }

  // Bottom trays: Related (no order) + Not connected yet
  if (semanticOnlyIds.length) {
    const tray = main.createDiv({ cls: 'sd-atlas-tray' });
    tray.createDiv({ cls: 'sd-eyebrow', text: `Related, no learning order · ${semanticOnlyIds.length}` });
    const chips = tray.createDiv({ cls: 'sd-concept-chips' });
    for (const id of semanticOnlyIds) {
      button(chips, conceptLabel(graph, id), () => view.go({ concept: id, module: moduleId, lens: 'prerequisites' }), 'quiet')
        .addClass('sd-concept-chip');
    }
  }

  if (unconnectedIds.length) {
    const tray = main.createDiv({ cls: 'sd-atlas-tray' });
    tray.createDiv({ cls: 'sd-eyebrow', text: `Not connected yet · ${unconnectedIds.length}` });
    const chips = tray.createDiv({ cls: 'sd-concept-chips' });
    for (const id of unconnectedIds) {
      button(chips, conceptLabel(graph, id), () => view.go({ concept: id, module: moduleId, lens: 'prerequisites' }), 'quiet')
        .addClass('sd-concept-chip');
    }
  }

  // Right sidebar
  const uniqueOther = (edges: readonly AtlasEdge[], pick: (e: AtlasEdge) => string | null): string[] =>
    [...new Set(edges.map(pick).filter((id): id is string => Boolean(id)))];

  const incomingIds = uniqueOther(fromOther, (e) => e.prerequisiteId);
  const incomingGroup = sideGroup(side, `From other modules · ${incomingIds.length}`);
  if (incomingIds.length) {
    const chips = incomingGroup.createDiv({ cls: 'sd-concept-chips' });
    for (const id of incomingIds.slice(0, 8)) {
      button(chips, conceptLabel(graph, id), () => view.go({ concept: id, module: null, lens: 'prerequisites' }), 'quiet')
        .addClass('sd-concept-chip');
    }
  } else {
    incomingGroup.createEl('p', { cls: 'sd-note', text: 'No external prerequisites authored yet.' });
  }

  const outgoingIds = uniqueOther(leadsToOther, (e) => e.dependentId);
  const outgoingGroup = sideGroup(side, `Leads to other modules · ${outgoingIds.length}`);
  if (outgoingIds.length) {
    const chips = outgoingGroup.createDiv({ cls: 'sd-concept-chips' });
    for (const id of outgoingIds.slice(0, 8)) {
      button(chips, conceptLabel(graph, id), () => view.go({ concept: id, module: null, lens: 'prerequisites' }), 'quiet')
        .addClass('sd-concept-chip');
    }
  } else {
    outgoingGroup.createEl('p', { cls: 'sd-note', text: 'No downstream modules authored yet.' });
  }

  const unitBoards = view.boardCatalog().filter((entry) => entry.kind === 'unit' && entry.parent_id === moduleId);
  if (unitBoards.length) {
    const boardsGroup = sideGroup(side, `Lecture boards · ${unitBoards.length}`);
    for (const board of unitBoards.slice(0, 8)) {
      textLink(boardsGroup, board.title || board.id, () => void view.openAtlasBoard(board));
    }
  }

  const legend = sideGroup(side, 'How to read this board');
  legend.createDiv({ cls: 'sd-row-facts', text: '● Filled dot: concept has a written definition.' });
  legend.createDiv({ cls: 'sd-row-facts', text: '○ Hollow dot: definition not written yet.' });
  legend.createDiv({ cls: 'sd-row-facts', text: '→ Arrow: learn left before right (authored prerequisite).' });
  legend.createDiv({ cls: 'sd-row-facts', text: 'Hover or focus a card to highlight its direct links.' });

  return true;
}

function renderModuleListView(
  root: HTMLElement,
  view: AtlasScreenHost,
  graph: AtlasGraph,
  moduleId: string,
  modConceptIds: readonly string[],
  strictParticipants: ReadonlySet<string>,
  semanticParticipants: ReadonlySet<string>,
): void {
  const { store } = view.plugin;
  let state = listStateByLeaf.get(view.leaf);
  if (!state) {
    state = { query: '', filter: 'all' };
    listStateByLeaf.set(view.leaf, state);
  }
  const current = state;

  const bar = root.createDiv({ cls: 'sd-title-tools sd-atlas-list-bar' });
  const field = bar.createEl('label', { cls: 'sd-search' });
  icon(field.createSpan({ cls: 'sd-search-glyph' }), 'search');
  const input = field.createEl('input', {
    cls: 'sd-search-input',
    attr: { type: 'search', placeholder: 'Filter concepts in this module', 'aria-label': 'Filter concepts in this module' },
  });
  input.value = current.query;
  const tabWrap = bar.createDiv();
  const body = root.createDiv({ cls: 'sd-plan-main' });

  const modRecord = store.get(moduleId);
  const modView = readModuleRecord(modRecord, moduleId);
  const units = modView
    ? orderModuleUnits(modView, store.unitsFor(moduleId, null).map((row) => normalizeUnitRecord(row)).filter(nonNull))
    : [];

  const drawTabs = () => {
    tabWrap.empty();
    filterTabs<ListFilter>(
      tabWrap,
      'Concept filter',
      [
        ['all', `All · ${modConceptIds.length}`],
        ['no-def', `No definition · ${modConceptIds.filter((id) => !isDefinedConcept(graph, id)).length}`],
        ['unconnected', `Not connected · ${modConceptIds.filter((id) => !strictParticipants.has(id) && !semanticParticipants.has(id)).length}`],
      ],
      current.filter,
      (next) => {
        current.filter = next;
        drawTabs();
        drawRows();
      },
    );
  };

  const drawRows = () => {
    body.empty();
    const needle = foldCase(current.query.trim());
    const shown = modConceptIds.filter((id) => {
      if (current.filter === 'no-def' && isDefinedConcept(graph, id)) return false;
      if (current.filter === 'unconnected' && (strictParticipants.has(id) || semanticParticipants.has(id))) return false;
      if (!needle) return true;
      const concept = graph.conceptById.get(id);
      const hay = foldCase([id, conceptLabel(graph, id), ...(concept?.aliases ?? [])].join(' '));
      return hay.includes(needle);
    });

    if (!shown.length) {
      body.createEl('p', { cls: 'sd-quiet', text: 'No concepts match this filter.' });
      return;
    }

    // Group by natural lecture order; place unlinked module concepts in a final group.
    const byUnit = new Map<string, string[]>();
    const other: string[] = [];
    for (const id of shown) {
      const unitIds = [...new Set(
        evidenceFor(graph, moduleId, id)
          .map((row) => asString(row.unit_id))
          .filter((uid): uid is string => Boolean(uid)),
      )];
      if (!unitIds.length) {
        other.push(id);
      } else {
        const primary = units.find((u) => unitIds.includes(u.id))?.id ?? unitIds[0]!;
        const list = byUnit.get(primary) ?? [];
        list.push(id);
        byUnit.set(primary, list);
      }
    }

    const renderGroup = (title: string, ids: readonly string[]) => {
      if (!ids.length) return;
      const sheet = body.createDiv({ cls: 'sd-sheet' });
      sheet.createEl('h2', { cls: 'sd-group-head', text: `${title} · ${ids.length}` });
      for (const id of ids.slice().sort((a, b) => compareStrings(conceptLabel(graph, a), conceptLabel(graph, b)))) {
        const label = conceptLabel(graph, id);
        const defined = isDefinedConcept(graph, id);
        const desc = asText(graph.conceptById.get(id)?.record?.description);
        const preCount = (graph.prerequisiteEdges.get(id) ?? []).length;
        const depCount = (graph.dependentEdges.get(id) ?? []).length;
        const row = deskRow(sheet, 'sd-atlas-list-row', `Open concept: ${label}`, () =>
          view.go({ concept: id, module: moduleId, lens: 'prerequisites' }));
        row.createSpan({ cls: `sd-atlas-def-dot${defined ? ' is-defined' : ''}`, attr: { 'aria-hidden': 'true' } });
        const copy = row.createSpan({ cls: 'sd-row-copy' });
        copy.createSpan({ cls: 'sd-unit-title', text: label });
        copy.createSpan({
          cls: 'sd-row-facts',
          text: desc ? projectedExcerpt(desc, 120) : 'No definition yet',
        });
        row.createSpan({ cls: 'sd-row-next', text: `${preCount} prereq · ${depCount} next` });
        chevron(row);
      }
    };

    for (const unit of units) {
      const ids = byUnit.get(unit.id);
      if (ids?.length) {
        const place = unitLabel(unit.record, modRecord);
        renderGroup(place.number ? `${place.place} · ${place.title}` : place.title, ids);
        byUnit.delete(unit.id);
      }
    }
    for (const [uid, ids] of byUnit.entries()) {
      const rec = store.get(uid);
      renderGroup(rec ? asLabel(rec) : uid, ids);
    }
    renderGroup('Module concepts', other);
  };

  input.addEventListener('input', () => {
    current.query = input.value;
    drawRows();
  });
  drawTabs();
  drawRows();
}
