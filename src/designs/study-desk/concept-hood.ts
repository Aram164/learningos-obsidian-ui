/**
 * Where a concept sits: what to learn first on its left, what builds on it on its
 * right, and with each the recorded reason. Only recorded connections are drawn.
 * A missing one is said, never guessed.
 *
 * Opening a name goes to that concept. The small "i" beside it opens the details
 * of the connection itself, directly under the drawing it belongs to.
 */
import { button } from '../../components';
import {
  canonicalSentence,
  conceptLabel,
  neighbourhood,
  strictPath,
  type AtlasEdge,
  type AtlasGraph,
  type AtlasPath,
} from '../../features/atlas/graph';
import { renderInspector } from '../../features/atlas/inspector';
import { newDraft } from '../../features/atlas/relation-editor';
import type { AtlasScreenHost } from '../screens';
import { conceptArrows } from './concept-arrows';
import { runningName } from './concept-names';
import { chevron, deskRow, textLink, toolButton } from './parts';
import { peek, type PeekCard } from './peek';

export interface ConceptPlace {
  readonly view: AtlasScreenHost;
  readonly graph: AtlasGraph;
  readonly id: string;
  readonly title: string;
  readonly preview: (id: string) => PeekCard | null;
}

const beforeOf = (edge: AtlasEdge): string => edge.prerequisiteId ?? edge.from;
const afterOf = (edge: AtlasEdge): string => edge.dependentId ?? edge.to;

/** What is wrong with a connection's source. A source that is merely missing is said in its details. */
function trouble(edge: AtlasEdge): string {
  if (edge.evidenceDisputed) return 'Disputed';
  return edge.evidenceState === 'stale' ? 'Its source has changed' : '';
}

function detailsTool(parent: HTMLElement, { view, graph }: ConceptPlace, edge: AtlasEdge): void {
  const tool = toolButton(parent, 'info', `Details of this connection · ${canonicalSentence(graph, edge)}`, () => {
    view.inspectorOrigin = `relation:${edge.id}`;
    view.focusInspector = true;
    view.inspectEdge(edge.id);
  });
  tool.addClass('sd-atlas-rel-inspect');
  tool.setAttrs({ 'data-relation-id': edge.id, 'data-row-key': `relation:${edge.id}` });
}

function relationCard(parent: HTMLElement, place: ConceptPlace, edge: AtlasEdge, targetId: string): void {
  const { view, graph, preview } = place;
  const warning = trouble(edge);
  const card = parent.createDiv({
    cls: `sd-atlas-rel-card${warning ? ' has-warning' : ''}${view.edgeId === edge.id ? ' is-selected' : ''}`,
  });
  const jump = card.createEl('button', { cls: 'sd-atlas-rel-jump is-clickable', attr: { type: 'button' } });
  jump.createEl('strong', { text: conceptLabel(graph, targetId) });
  // D15: the authored reason, word for word. The full sentence is read out with it.
  const sentence = canonicalSentence(graph, edge);
  jump.createSpan({ cls: 'sd-atlas-rel-why', text: edge.context || sentence });
  if (edge.context) jump.createSpan({ cls: 'los-sr-only', text: sentence });
  if (warning) jump.createSpan({ cls: 'sd-atlas-rel-warning', text: warning });
  jump.addEventListener('click', () => view.go({ concept: targetId }));
  peek(jump, () => preview(targetId), 'below');
  detailsTool(card, place, edge);
}

function side(
  map: HTMLElement,
  place: ConceptPlace,
  label: string,
  edges: readonly AtlasEdge[],
  farEnd: (edge: AtlasEdge) => string,
  absence: string,
): HTMLElement {
  const column = map.createDiv({ cls: 'sd-atlas-hood-col' });
  column.createEl('h3', { cls: 'sd-atlas-hood-label', text: label });
  const cards = column.createDiv({ cls: 'sd-atlas-hood-cards' });
  for (const edge of edges) relationCard(cards, place, edge, farEnd(edge));
  if (!edges.length) cards.createEl('p', { cls: 'sd-note', text: absence });
  return column;
}

type Direction = 'prerequisite' | 'dependent';
interface Ring {
  direction: Direction;
  ids: string[];
}

/** Keep all authored paths through a fork, even when both branches reach one endpoint. */
function renderSecondRing(parent: HTMLElement, place: ConceptPlace, rings: readonly Ring[]): void {
  const wrap = parent.createDiv({ cls: 'sd-atlas-far' });
  for (const { direction, ids } of rings) {
    if (!ids.length) continue;
    const before = direction === 'prerequisite';
    const column = wrap.createDiv({ cls: 'sd-atlas-far-side' });
    column.createEl('h3', { cls: 'sd-atlas-hood-label', text: before ? 'Two steps before' : 'Two steps after' });
    const edges = before ? place.graph.prerequisiteEdges : place.graph.dependentEdges;
    const other = before ? beforeOf : afterOf;
    const paths = new Map<string, Set<string>>();
    for (const first of edges.get(place.id) ?? []) {
      const via = other(first);
      for (const second of edges.get(via) ?? []) {
        const target = other(second);
        if (!paths.has(target)) paths.set(target, new Set());
        paths.get(target)?.add(via);
      }
    }
    for (const id of ids) {
      const names = column.createDiv({ cls: 'sd-concept-chips' });
      const name = runningName(names, conceptLabel(place.graph, id), () => place.view.go({ concept: id }));
      peek(name, () => place.preview(id), 'below');
      const via = [...(paths.get(id) ?? [])].map((mid) => conceptLabel(place.graph, mid));
      if (via.length) names.createSpan({ cls: 'sd-note', text: ` via ${via.join(', ')}` });
    }
  }
}

/** Everything that has to come first, however far back, as the short route it is. */
function renderPath(parent: HTMLElement, { view, graph, id, preview }: ConceptPlace, path: AtlasPath): void {
  const box = parent.createDiv({ cls: 'sd-atlas-path-box' });
  box.createEl('h3', { cls: 'sd-atlas-hood-label', text: 'Learning path' });
  if (!path.ok) {
    const round = path.cycle.map((step) => conceptLabel(graph, step)).join(', ');
    box.createEl('p', { cls: 'sd-note', text: `These connections go round in a circle, so they give no order: ${round}.` });
    return;
  }
  if (path.total === 1) {
    box.createEl('p', { cls: 'sd-note', text: 'No prerequisite is recorded, so nothing has to come first.' });
    return;
  }
  const list = box.createEl('ol', { cls: 'sd-path' });
  path.layers.flat().forEach((concept, index) => {
    const here = concept.id === id;
    const step = list.createEl('li', { cls: `sd-path-step${here ? ' is-here' : ''}` });
    step.createSpan({ cls: 'sd-path-number', text: String(index + 1), attr: { 'aria-hidden': 'true' } });
    const words = here
      ? step.createDiv({ cls: 'sd-path-words' })
      : step.createEl('button', { cls: 'sd-path-words is-clickable', attr: { type: 'button' } });
    words.createEl('strong', { text: concept.label });
    const needs = (graph.prerequisiteEdges.get(concept.id) ?? []).map((edge) => {
      const warning = trouble(edge);
      return `${conceptLabel(graph, beforeOf(edge))}${warning ? ` (${warning.toLowerCase()})` : ''}`;
    });
    if (needs.length) {
      const named = needs.length > 1 ? `${needs.slice(0, -1).join(', ')} and ${needs.at(-1)}` : needs[0];
      words.createSpan({ cls: 'sd-row-facts', text: `Needs ${named}` });
    }
    if (here) return;
    words.addEventListener('click', () => view.go({ concept: concept.id }));
    peek(words, () => preview(concept.id));
  });
}

/** The connection the reader asked about. Returns the sheet, so it can be brought into view. */
function renderConnectionDetails(parent: HTMLElement, { view, graph, id }: ConceptPlace): HTMLElement | null {
  if (!view.edgeId || !graph.relationByIdentity.get(view.edgeId)) return null;
  const sheet = parent.createDiv({ cls: 'sd-sheet sd-atlas-connection' });
  renderInspector(sheet, view, graph, neighbourhood(graph, id, { depth: 1 }));
  return sheet;
}

export function renderConceptHood(parent: HTMLElement, place: ConceptPlace): HTMLElement | null {
  const { view, graph, id, title } = place;
  const before = graph.prerequisiteEdges.get(id) ?? [];
  const after = graph.dependentEdges.get(id) ?? [];
  const pathOpen = view.state.lens === 'path';
  const path = strictPath(graph, id);

  const section = parent.createDiv({ cls: 'sd-atlas-sits' });
  section.createEl('h2', { cls: 'los-sr-only', text: 'Where it sits' });
  if (!before.length && !after.length) {
    const words = section.createEl('p', { cls: 'sd-note sd-atlas-hood is-empty', text: 'No prerequisite recorded. Nothing recorded builds on it yet. ' });
    textLink(words, 'Add a connection', () => { view.editor = newDraft(id); view.render(); });
    if (pathOpen) renderPath(section, place, path);
    return renderConnectionDetails(section, place);
  }

  const sheet = section.createDiv({ cls: 'sd-sheet sd-atlas-hood', attr: { role: 'group', 'aria-label': 'Where it sits' } });
  const map = sheet.createDiv({ cls: 'sd-atlas-hood-map' });
  const first = side(map, place, 'Learn first', before, beforeOf, 'No prerequisite recorded.');
  const centre = map.createDiv({ cls: 'sd-atlas-hood-col is-center' })
    .createEl('strong', { cls: 'sd-atlas-center-card', text: title });
  const next = side(map, place, 'Builds on it', after, afterOf, 'Nothing recorded builds on it yet.');
  conceptArrows(view, map, first, centre, next);

  const twoSteps = view.state.depth === 2;
  const { nodes } = neighbourhood(graph, id, { depth: 2 });
  const rings = (['prerequisite', 'dependent'] as const).map((direction) => ({
    direction,
    ids: nodes.filter((node) => node.distance === 2 && node.direction === direction).map((node) => node.concept.id),
  }));
  // The drawing already is the path when no prerequisite has one of its own.
  const deeper = !path.ok || path.layers.length > 2;
  if (rings.some(({ ids }) => ids.length) || twoSteps || deeper || pathOpen) {
    const tools = sheet.createDiv({ cls: 'sd-atlas-hood-tools' });
    const toggle = (words: string, open: boolean, key: string, go: () => unknown) => {
      const control = button(tools, words, go, 'quiet');
      control.addClass('sd-atlas-hood-toggle');
      control.setAttrs({ 'aria-expanded': String(open), 'data-los-tab': key });
    };
    if (twoSteps || rings.some(({ ids }) => ids.length)) {
      toggle(twoSteps ? 'Show one step' : 'Show two steps', twoSteps, 'depth', () => view.go({ depth: twoSteps ? 1 : 2 }));
    }
    if (pathOpen || deeper) {
      toggle(pathOpen ? 'Hide learning path' : 'Show learning path', pathOpen, 'path',
        () => view.go({ lens: pathOpen ? 'prerequisites' : 'path' }));
    }
  }
  if (twoSteps) renderSecondRing(sheet, place, rings);
  if (pathOpen) renderPath(sheet, place, path);
  return renderConnectionDetails(section, place);
}

/** Connections that explain without ordering, one row for each neighbour. */
export function renderRelatedIdeas(parent: HTMLElement, place: ConceptPlace): void {
  const { view, graph, id, preview } = place;
  const byNeighbour = new Map<string, AtlasEdge[]>();
  for (const edge of graph.semanticEdges.get(id) ?? []) {
    const other = edge.from === id ? edge.to : edge.from;
    byNeighbour.set(other, [...(byNeighbour.get(other) ?? []), edge]);
  }
  if (!byNeighbour.size) return;
  const section = parent.createDiv({ cls: 'sd-related-ideas' });
  section.createEl('h2', { cls: 'sd-heading', text: 'Related ideas' });
  const list = section.createDiv({ cls: 'sd-atlas-sem-list' });
  for (const [other, edges] of byNeighbour) {
    const said = edges.map((edge) => canonicalSentence(graph, edge)).join('. ');
    const why = edges.find((edge) => edge.context)?.context ?? '';
    const item = list.createDiv({ cls: `sd-atlas-sem-item${edges.some((edge) => edge.id === view.edgeId) ? ' is-selected' : ''}` });
    const row = deskRow(item, 'sd-atlas-sem-row', null, () => view.go({ concept: other }));
    const copy = row.createDiv({ cls: 'sd-row-copy' });
    copy.createEl('strong', { cls: 'sd-row-strong', text: conceptLabel(graph, other) });
    copy.createDiv({ cls: 'sd-row-facts', text: why || said });
    if (why) copy.createSpan({ cls: 'los-sr-only', text: said });
    const warning = edges.map(trouble).find(Boolean);
    if (warning) copy.createSpan({ cls: 'sd-atlas-rel-warning', text: warning });
    chevron(row);
    peek(row, () => preview(other));
    const tools = item.createDiv({ cls: 'sd-atlas-sem-tools' });
    for (const edge of edges) detailsTool(tools, place, edge);
  }
}
