/**
 * What the peeks say. Every line is a published record: a concept's definition
 * and its place among the others, a lecture's stages and materials. A thing with
 * less recorded says less.
 */
import type { ProjectionRecord } from '../../contracts/manifest';
import type { ManifestStore } from '../../manifest-store';
import { buildAtlasGraph, conceptLabel, evidenceFor, modulesFor, type AtlasGraph } from '../../features/atlas/graph';
import { unitWork } from '../../features/home/study-work';
import { moduleName, moduleState, moduleTopicCoverage, stageName, unitLabel } from '../../features/module/labels';
import { noteAuthorWords } from '../../features/atlas/note-words';
import { noteProse, noteTitle } from '../../features/atlas/notes-organization';
import { asLabel, asString, asText } from '../../projection/readers';
import type { PeekCard } from './peek';

/** "A", "A and B", "A, B and 2 more". */
export function listed(names: readonly string[], shown = 2): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= shown) return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;
}

function told(rows: ReadonlyArray<readonly [string, string]>): ReadonlyArray<readonly [string, string]> {
  return rows.filter(([, value]) => value);
}

/** The lectures that teach a concept, as "AML, Lecture 9", in course order. */
function taughtIn(store: ManifestStore, graph: AtlasGraph, id: string): string[] {
  return modulesFor(graph, id).flatMap((module) => {
    const record = store.get(module.id);
    const units = new Set(evidenceFor(graph, module.id, id)
      .flatMap((row) => ('unit_id' in row && typeof row.unit_id === 'string' ? [row.unit_id] : [])));
    return [...units].map((unit) => `${moduleName(record)}, ${unitLabel(store.get(unit), record).place}`);
  });
}

/** Concept cards for one page. The graph is built when the first card opens. */
export function conceptPeeks(store: ManifestStore, existing: AtlasGraph | null = null): (id: string, taught?: string | null) => PeekCard | null {
  let graph = existing;
  return (id, taught = null) => {
    graph ??= buildAtlasGraph(store);
    const atlas = graph;
    const concept = atlas.conceptById.get(id);
    if (!concept) return null;
    const needs = (atlas.prerequisiteEdges.get(id) ?? []).map((edge) => conceptLabel(atlas, edge.prerequisiteId ?? edge.from));
    const leads = (atlas.dependentEdges.get(id) ?? []).map((edge) => conceptLabel(atlas, edge.dependentId ?? edge.to));
    return {
      title: concept.label,
      text: asText(concept.record?.description),
      facts: told([
        ['Taught in', taught ?? listed(taughtIn(store, atlas, id))],
        ['Learn first', listed(needs)],
        ['Leads to', listed(leads)],
      ]),
    };
  };
}

/** A lecture before it is opened: what its stages are called and how far they are. */
export function lecturePeek(store: ManifestStore, unit: ProjectionRecord): PeekCard | null {
  const work = unitWork(store, asString(unit.id) ?? '');
  if (!work) return null;
  const { map: { stages }, done, next } = work;
  const materials = new Set(stages.flatMap((stage) => stage.resources.map((resource) => asString(resource.record.route_id) ?? resource.label)));
  return {
    title: unitLabel(unit, store.get(asString(unit.module_id) ?? '')).title,
    text: listed(stages.map((stage) => stageName(stage.title)), 4),
    facts: told([
      ['Stages', done ? `${done} of ${stages.length} done` : String(stages.length)],
      ['Next', done && next ? stageName(next.title) : ''],
      ['Materials', materials.size ? String(materials.size) : ''],
    ]),
  };
}

/** A note before it is opened: its whole title, what it says it is about, and whose words it is. */
export function notePeek(note: ProjectionRecord): PeekCard {
  return { title: noteTitle(note), text: noteProse(note.summary) || null, facts: told([['Written by', noteAuthorWords(note)]]) };
}

/** A module before it is opened: its whole name, its state, and how far its stages are. */
export function modulePeek(store: ManifestStore, module: ProjectionRecord): PeekCard {
  const { stages_total: total, stages_complete: done } = store.progress(asString(module.id) ?? '');
  const state = moduleState(store, module);
  return {
    title: asLabel(module),
    facts: told([
      ['Status', state.charAt(0).toUpperCase() + state.slice(1)],
      ['Stages', !total ? 'None planned yet' : done ? `${done} of ${total} done` : String(total)],
      ['Topics', moduleTopicCoverage(store, module).replace(/^Topics: /, '')],
    ]),
  };
}
