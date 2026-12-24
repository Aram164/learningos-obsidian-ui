'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { createSourceModuleLoader } = require('./source-module-loader');

const root = path.dirname(__dirname);
const load = createSourceModuleLoader(root);
const graphModule = load('src/features/atlas/graph.ts');
const {
  bridges,
  buildAtlasGraph,
  canonicalSentence,
  diagnostics,
  evidenceFor,
  findStrictCycle,
  modulesFor,
  neighbourhood,
  provenanceOf,
  relationLayer,
  relationPhrase,
  strictAncestors,
  strictPath,
  studyOrderSentence,
  summarize,
} = graphModule;

/**
 * A store stub with the same read boundary as ManifestStore: `get` resolves a
 * record or null, and the three collections come back as plain arrays.
 */
function storeOf({ records = [], relations = [], moduleEdges = [], modules = [] }) {
  const byId = new Map(records.map((record) => [record.id, record]));
  return {
    get: (id) => byId.get(id) ?? null,
    of: (type) => records.filter((record) => record.type === type),
    modules: () => modules,
    moduleConceptEdges: () => moduleEdges,
    relations: () => relations,
  };
}

function concept(id, title) {
  return { id, type: 'concept', title };
}

function relation(from, type, to, context = null, source = null) {
  return { from, type, to, context, source };
}

function diagnosticOf(entries, id) {
  const entry = entries.filter((row) => row.id === id)[0];
  assert.ok(entry, `diagnostic ${id} is published`);
  return entry;
}

/* --------------------------------------------------------------------------
 * The corpus under test.
 *
 * Shaped after the live registry rather than for convenience: a strict chain,
 * a diamond, every provenance state, a semantic-only concept, a relation type
 * outside the vocabulary, an `equivalent-to` the live corpus has zero of, and
 * an endpoint the projection does not carry.
 * ----------------------------------------------------------------------- */

const records = [
  concept('concept-derivative', 'Derivative'),
  concept('concept-gradient-descent', 'Gradient descent'),
  concept('concept-adam', 'Adam optimizer'),
  concept('concept-conditional-probability', 'Conditional probability'),
  concept('concept-logistic-regression', 'Logistic regression'),
  concept('concept-softmax', 'Softmax'),
  concept('concept-attention', 'Attention'),
  concept('concept-unrelated', 'Measure theory'),
  concept('concept-abbreviated', 'zeta ordering probe'),
  { id: 'note-optimisation', type: 'note', title: 'Optimisation wiring' },
  { id: 'note-stats', type: 'note', title: 'Statistics lecture 4' },
];

const relations = [
  relation('concept-gradient-descent', 'requires', 'concept-derivative',
    'the update step is a derivative', 'note-optimisation'),
  relation('concept-adam', 'builds-on', 'concept-gradient-descent',
    'momentum is an EMA of gradients', 'note-optimisation'),
  relation('concept-logistic-regression', 'requires', 'concept-conditional-probability',
    null, 'note-stats'),
  relation('concept-logistic-regression', 'requires', 'concept-softmax', null, null),
  relation('concept-attention', 'requires', 'concept-softmax',
    'attention weights are softmax-normalised', 'note-missing'),
  relation('concept-attention', 'derives', 'concept-logistic-regression', null, 'note-stats'),
  relation('concept-softmax', 'equivalent-to', 'concept-abbreviated', null, 'note-stats'),
  relation('concept-adam', 'applies-in', 'concept-ghost', null, 'note-optimisation'),
  relation('concept-derivative', 'inspires', 'concept-attention', null, 'note-optimisation'),
];

const modules = [
  { id: 'module-aml', type: 'module', title: 'Advanced Machine Learning', is_actionable: true },
  { id: 'module-stats', type: 'module', title: 'Statistics', is_actionable: false },
  { id: 'module-quiet', type: 'module', title: 'Quiet module', is_actionable: false },
];

const moduleEdges = [
  {
    module_id: 'module-aml',
    concept_id: 'concept-softmax',
    evidence: [{ kind: 'knowledge-node', unit_id: 'unit-aml-11', node_id: 'node-softmax' }],
  },
  {
    module_id: 'module-stats',
    concept_id: 'concept-softmax',
    evidence: [{
      kind: 'stage-concept',
      unit_id: 'unit-stats-04',
      study_map_id: 'map-stats-04',
      stage_id: 'stage-stats-04-2',
    }],
  },
  {
    module_id: 'module-aml',
    concept_id: 'concept-attention',
    evidence: [{ kind: 'knowledge-node', unit_id: 'unit-aml-11', node_id: 'node-attention' }],
  },
  // Refused upstream and refused here: an unevidenced edge licenses no chip.
  { module_id: 'module-quiet', concept_id: 'concept-derivative', evidence: [] },
];

const graph = buildAtlasGraph(storeOf({ records, relations, moduleEdges, modules }));

/* -------------------------------------------------------------------------
 * Layers, direction, and the two sentences
 * ---------------------------------------------------------------------- */

assert.equal(relationLayer('requires'), 'strict');
assert.equal(relationLayer('builds-on'), 'semantic');
assert.equal(relationLayer('equivalent-to'), 'semantic');
assert.equal(relationLayer('applies-in'), 'semantic');
assert.equal(
  relationLayer('inspires'),
  'unrecognized',
  'a type outside both vocabularies is never promoted into one',
);

const strictEdge = graph.relationByIdentity.get(
  'concept-logistic-regression--requires--concept-conditional-probability',
);
assert.ok(strictEdge, 'edges keep their canonical from--type--to identity');
assert.equal(strictEdge.prerequisiteId, 'concept-conditional-probability');
assert.equal(strictEdge.dependentId, 'concept-logistic-regression');
assert.equal(
  strictEdge.studyFrom,
  'concept-conditional-probability',
  'a strict arrow points prerequisite to dependent',
);
assert.equal(strictEdge.studyTo, 'concept-logistic-regression');
assert.equal(
  canonicalSentence(graph, strictEdge),
  'Logistic regression requires Conditional probability',
);
assert.equal(
  studyOrderSentence(graph, strictEdge),
  'Learn Conditional probability before Logistic regression',
);

const semanticEdge = graph.relationByIdentity.get(
  'concept-attention--derives--concept-logistic-regression',
);
assert.equal(semanticEdge.prerequisiteId, null);
assert.equal(
  semanticEdge.studyFrom,
  'concept-attention',
  'the semantic layer keeps the authored direction because it claims no order',
);
assert.equal(
  canonicalSentence(graph, semanticEdge),
  'Attention yields Logistic regression',
  'derives reads from yields to',
);
assert.equal(
  studyOrderSentence(graph, semanticEdge),
  null,
  'a semantic relation states no study order and none is invented for it',
);

const legacyBuildsOn = graph.relationByIdentity.get(
  'concept-adam--builds-on--concept-gradient-descent',
);
assert.equal(legacyBuildsOn.layer, 'semantic', 'builds-on is a valid legacy kind, not a strict prerequisite');
assert.equal(legacyBuildsOn.prerequisiteId, null);
assert.equal(legacyBuildsOn.studyFrom, 'concept-adam');
assert.equal(studyOrderSentence(graph, legacyBuildsOn), null);
assert.equal(canonicalSentence(graph, legacyBuildsOn), 'Adam optimizer builds on Gradient descent');

// `equivalent-to` has zero instances in the live corpus; it must still read.
const equivalence = graph.relationByIdentity.get(
  'concept-softmax--equivalent-to--concept-abbreviated',
);
assert.equal(equivalence.layer, 'semantic');
assert.equal(relationPhrase('equivalent-to'), 'is equivalent to');
assert.equal(
  canonicalSentence(graph, equivalence),
  'Softmax is equivalent to zeta ordering probe',
);
assert.equal(studyOrderSentence(graph, equivalence), null);

const unrecognized = graph.relationByIdentity.get(
  'concept-derivative--inspires--concept-attention',
);
assert.equal(unrecognized.layer, 'unrecognized');
assert.equal(
  canonicalSentence(graph, unrecognized),
  'Derivative inspires Attention',
  'an unknown type still renders, under the word that was authored',
);
assert.deepEqual(
  (graph.prerequisiteEdges.get('concept-attention') ?? []).map((edge) => edge.type),
  ['requires'],
  'an unrecognized type orders nothing',
);

/* -------------------------------------------------------------------------
 * Concepts the projection does not carry
 * ---------------------------------------------------------------------- */

const ghost = graph.conceptById.get('concept-ghost');
assert.ok(ghost, 'a relation endpoint with no record is kept, not dropped');
assert.equal(ghost.record, null);
assert.equal(ghost.label, 'concept-ghost', 'it appears under its identifier');

/* -------------------------------------------------------------------------
 * Provenance: three states that never collapse into two
 * ---------------------------------------------------------------------- */

assert.deepEqual(
  provenanceOf(graph, graph.relationByIdentity.get(
    'concept-gradient-descent--requires--concept-derivative',
  )),
  {
    state: 'resolved',
    sourceId: 'note-optimisation',
    label: 'Optimisation wiring',
    record: { id: 'note-optimisation', type: 'note', title: 'Optimisation wiring' },
  },
);
assert.deepEqual(
  provenanceOf(graph, graph.relationByIdentity.get(
    'concept-logistic-regression--requires--concept-softmax',
  )),
  { state: 'undocumented' },
  'an absent source is permitted by schema and reported as its own state',
);
assert.deepEqual(
  provenanceOf(graph, graph.relationByIdentity.get(
    'concept-attention--requires--concept-softmax',
  )),
  { state: 'unresolved', sourceId: 'note-missing' },
  'a broken citation names the exact identifier and offers no substitute',
);
assert.ok(
  graph.edges.some((edge) => edge.source === 'note-missing'),
  'the edge with the broken citation is still on the graph',
);

/* -------------------------------------------------------------------------
 * Module evidence — a lens, never an axis
 * ---------------------------------------------------------------------- */

assert.deepEqual(
  modulesFor(graph, 'concept-softmax').map((module) => module.id),
  ['module-aml', 'module-stats'],
  'actionable modules first, then by label',
);
assert.deepEqual(
  evidenceFor(graph, 'module-stats', 'concept-softmax'),
  [{
    kind: 'stage-concept',
    unit_id: 'unit-stats-04',
    study_map_id: 'map-stats-04',
    stage_id: 'stage-stats-04-2',
  }],
);
assert.deepEqual(
  evidenceFor(graph, 'module-quiet', 'concept-derivative'),
  [],
  'an unevidenced module edge licenses no chip',
);
assert.deepEqual(
  bridges(graph).map((bridge) => bridge.concept.id),
  ['concept-softmax'],
  'a bridge is shared evidence, and it creates no relation between the modules',
);
assert.deepEqual(
  (graph.prerequisiteEdges.get('concept-attention') ?? []).map((edge) => edge.to),
  ['concept-softmax'],
  'sharing a module with Attention never becomes an edge',
);

/* -------------------------------------------------------------------------
 * The focused neighbourhood, and what it does not show
 * ---------------------------------------------------------------------- */

const depth1 = neighbourhood(graph, 'concept-gradient-descent');
assert.equal(depth1.focus.label, 'Gradient descent');
assert.equal(depth1.depth, 1);
assert.deepEqual(
  depth1.nodes.map((node) => [node.concept.id, node.direction, node.column]),
  [
    ['concept-derivative', 'prerequisite', -1],
    ['concept-gradient-descent', 'focus', 0],
  ],
  'prerequisites left, focus centred; a semantic builds-on neighbour is not a dependent',
);
assert.equal(depth1.focusColumn, 1);
assert.deepEqual(depth1.columns.map((column) => column.length), [1, 1]);
assert.deepEqual(
  depth1.strictEdges.map((edge) => edge.id),
  ['concept-gradient-descent--requires--concept-derivative'],
);
assert.deepEqual(depth1.beyond.prerequisites, []);
assert.deepEqual(depth1.beyond.dependents, []);
assert.deepEqual(
  depth1.beyond.semantic.map((row) => row.id),
  ['concept-adam'],
  'the semantic builds-on neighbour is named, not drawn as a strict relation',
);
assert.deepEqual(depth1.beyond.unrecognized, []);
assert.equal(depth1.beyond.total, 1);

const adamView = neighbourhood(graph, 'concept-adam');
assert.deepEqual(
  adamView.nodes.map((node) => node.concept.id),
  ['concept-adam'],
  'builds-on does not make gradient descent a strict prerequisite of Adam',
);
assert.deepEqual(adamView.beyond.prerequisites, []);
assert.deepEqual(
  adamView.beyond.semantic.map((row) => row.id),
  ['concept-ghost', 'concept-gradient-descent'],
  'semantic neighbours are named, including the builds-on legacy kind',
);

const derivativeView = neighbourhood(graph, 'concept-derivative');
assert.deepEqual(
  derivativeView.beyond.dependents.map((row) => row.id),
  [],
  'a builds-on dependent is semantic, not a strict dependent past the bound',
);
assert.deepEqual(
  derivativeView.beyond.unrecognized.map((row) => row.id),
  ['concept-attention'],
  'a neighbour only an unknown relation type reaches is named rather than drawn',
);
assert.deepEqual(
  derivativeView.nodes.filter((node) => node.direction === 'prerequisite'),
  [],
  'a strict root has no prerequisites, which the shell must state rather than dress up',
);
assert.equal(
  (graph.prerequisiteEdges.get('concept-derivative') ?? []).length,
  0,
);
assert.deepEqual(
  neighbourhood(graph, 'concept-adam', { depth: 2 }).beyond.prerequisites,
  [],
  'raising the depth bound consumes the remainder it was reported for',
);

const logistic = neighbourhood(graph, 'concept-logistic-regression');
assert.deepEqual(
  logistic.beyond.semantic.map((row) => row.id),
  ['concept-attention'],
  'a semantic neighbour the lens does not draw is named too',
);
assert.deepEqual(
  logistic.nodes.map((node) => node.concept.id),
  [
    'concept-conditional-probability',
    'concept-softmax',
    'concept-logistic-regression',
  ],
  'the strict lens places no semantic neighbour on the graph',
);

const overlay = neighbourhood(graph, 'concept-logistic-regression', {
  includeSemanticNeighbours: true,
});
assert.deepEqual(
  overlay.nodes
    .filter((node) => node.direction === 'related')
    .map((node) => node.concept.id),
  ['concept-attention'],
  'the semantic lens carries the view for a concept the strict layer would leave alone',
);
assert.deepEqual(overlay.beyond.semantic, []);
assert.deepEqual(
  overlay.semanticEdges.map((edge) => edge.id),
  ['concept-attention--derives--concept-logistic-regression'],
);

const semanticOnly = neighbourhood(graph, 'concept-abbreviated', {
  includeSemanticNeighbours: true,
});
assert.deepEqual(
  semanticOnly.nodes.map((node) => node.direction),
  ['focus', 'related'],
  'a concept with no strict relation is not an empty screen under the semantic lens',
);

const depth2 = neighbourhood(graph, 'concept-gradient-descent', { depth: 2 });
assert.deepEqual(
  depth2.nodes.map((node) => [node.concept.id, node.distance]),
  [
    ['concept-derivative', 1],
    ['concept-gradient-descent', 0],
  ],
  'depth 2 reaches no further through strict edges, and invents nothing to fill the columns',
);

/* -------------------------------------------------------------------------
 * Ancestors, layers, and the cycle that blocks them
 * ---------------------------------------------------------------------- */

assert.deepEqual(
  strictAncestors(graph, 'concept-adam').map((row) => row.id),
  [],
  'a builds-on edge adds no strict ancestor',
);
assert.deepEqual(strictAncestors(graph, 'concept-derivative'), []);

const adamPath = strictPath(graph, 'concept-adam');
assert.equal(adamPath.ok, true);
assert.deepEqual(
  adamPath.layers.map((layer) => layer.map((row) => row.id)),
  [['concept-adam']],
  'a concept sits one layer after its deepest strict prerequisite',
);
assert.equal(adamPath.total, 1);
assert.equal(adamPath.edges.length, 0);
assert.equal(findStrictCycle(graph), null, 'the fixture registry is acyclic');

const cyclic = buildAtlasGraph(storeOf({
  records: [concept('concept-a', 'A'), concept('concept-b', 'B'), concept('concept-c', 'C')],
  relations: [
    relation('concept-a', 'requires', 'concept-b'),
    relation('concept-b', 'requires', 'concept-c'),
    relation('concept-c', 'requires', 'concept-a'),
  ],
}));
const blocked = strictPath(cyclic, 'concept-a');
assert.equal(blocked.ok, false, 'a cycle blocks path derivation rather than ordering it');
assert.deepEqual(
  blocked.cycle,
  ['concept-a', 'concept-b', 'concept-c', 'concept-a'],
  'the blocked state names the concept ids, closing the loop it reports',
);
assert.deepEqual(
  strictAncestors(cyclic, 'concept-a').map((row) => row.id),
  ['concept-b', 'concept-c'],
  'the closure walk terminates on a cycle instead of hanging',
);
assert.deepEqual(
  diagnosticOf(diagnostics(cyclic), 'strict-cycle').conceptIds,
  ['concept-a', 'concept-b', 'concept-c', 'concept-a'],
);

const semanticCycle = buildAtlasGraph(storeOf({
  records: [concept('concept-a', 'A'), concept('concept-b', 'B')],
  relations: [
    relation('concept-a', 'contrasts-with', 'concept-b'),
    relation('concept-b', 'contrasts-with', 'concept-a'),
  ],
}));
assert.equal(
  findStrictCycle(semanticCycle),
  null,
  'semantic cycles are valid and never block anything',
);
assert.equal(strictPath(semanticCycle, 'concept-a').ok, true);

/* -------------------------------------------------------------------------
 * Diagnostics — every count carries its records
 * ---------------------------------------------------------------------- */

const entries = diagnostics(graph);
assert.equal(
  entries.filter((entry) => entry.id === 'strict-cycle').length,
  0,
  'no cycle entry is published when there is no cycle',
);

const roots = diagnosticOf(entries, 'strict-roots');
assert.deepEqual(roots.conceptIds, [
  'concept-conditional-probability',
  'concept-derivative',
  'concept-softmax',
]);
assert.equal(roots.count, 3);
assert.match(
  roots.meaning,
  /not a claim that the concept is foundational/,
  'absence is stated as absence',
);

assert.deepEqual(
  diagnosticOf(entries, 'strict-leaves').conceptIds,
  ['concept-attention', 'concept-gradient-descent', 'concept-logistic-regression'],
  'a semantic relation naming the concept does not make it a strict dependency',
);
assert.deepEqual(
  diagnosticOf(entries, 'unrelated-concepts').conceptIds,
  ['concept-unrelated'],
);
assert.deepEqual(
  diagnosticOf(entries, 'unresolved-concepts').conceptIds,
  ['concept-ghost'],
);
assert.deepEqual(
  diagnosticOf(entries, 'relations-without-source').edgeIds,
  ['concept-logistic-regression--requires--concept-softmax'],
);
assert.deepEqual(
  diagnosticOf(entries, 'relations-with-unresolved-source').edgeIds,
  ['concept-attention--requires--concept-softmax'],
);
assert.deepEqual(
  diagnosticOf(entries, 'relations-outside-vocabulary').edgeIds,
  ['concept-derivative--inspires--concept-attention'],
);
assert.equal(diagnosticOf(entries, 'relations-without-context').count, 6);
assert.deepEqual(
  diagnosticOf(entries, 'modules-without-concepts').moduleIds,
  ['module-quiet'],
);
assert.match(
  diagnosticOf(entries, 'modules-without-concepts').meaning,
  /not because nothing is taught/,
);
assert.ok(
  diagnosticOf(entries, 'concepts-without-module-evidence').conceptIds
    .includes('concept-derivative'),
);
for (const entry of entries) {
  const records_ = entry.kind === 'concepts'
    ? entry.conceptIds
    : entry.kind === 'relations' ? entry.edgeIds : entry.moduleIds;
  assert.equal(entry.count, records_.length, `${entry.id} counts exactly its records`);
}

/* -------------------------------------------------------------------------
 * Summary and determinism
 * ---------------------------------------------------------------------- */

assert.deepEqual(summarize(graph), {
  concepts: 10,
  relations: 9,
  strictRelations: 4,
  semanticRelations: 4,
  unrecognizedRelations: 1,
  conceptsInStrictLayer: 6,
  bridges: 1,
  modulesPublishing: 2,
  modules: 3,
});

const shuffled = buildAtlasGraph(storeOf({
  records: [...records].reverse(),
  relations: [...relations].reverse(),
  moduleEdges: [...moduleEdges].reverse(),
  modules: [...modules].reverse(),
}));
assert.deepEqual(
  shuffled.concepts.map((row) => row.id),
  graph.concepts.map((row) => row.id),
  'ordering comes from the data, not from the order rows arrived in',
);
assert.deepEqual(
  neighbourhood(shuffled, 'concept-gradient-descent').nodes.map((node) => node.concept.id),
  depth1.nodes.map((node) => node.concept.id),
);
assert.deepEqual(summarize(shuffled), summarize(graph));

const duplicated = buildAtlasGraph(storeOf({
  records,
  relations: [...relations, relations[0]],
}));
assert.equal(
  duplicated.edges.length,
  graph.edges.length,
  'one authored claim is one edge, however many times the row appears',
);

const empty = buildAtlasGraph(storeOf({}));
assert.deepEqual(empty.concepts, []);
assert.deepEqual(neighbourhood(empty, 'concept-absent').nodes.map((node) => node.concept.id), [
  'concept-absent',
]);
assert.equal(strictPath(empty, 'concept-absent').ok, true);
assert.deepEqual(bridges(empty), []);

/* ---- F09 (2026-09-05 audit): a remainder is directional ------------------
 *
 * "Beyond depth" promises two things at once: the concept is further along the
 * stated direction from the focus, and raising the depth brings it in. A
 * remainder collected from every edge with one endpoint inside the view keeps
 * neither promise for a concept that merely shares a prerequisite.
 */
{
  const shape = (edges) => buildAtlasGraph(storeOf({
    records: ['a', 'b', 'c', 'd'].map((key) => ({
      id: `concept-${key}`, type: 'concept', title: key.toUpperCase(),
    })),
    relations: edges,
  }));

  // Converging: A requires B, C requires B. C is a sibling, not a dependent.
  const converging = shape([
    { from: 'concept-a', type: 'requires', to: 'concept-b' },
    { from: 'concept-c', type: 'requires', to: 'concept-b' },
  ]);
  assert.deepEqual(
    neighbourhood(converging, 'concept-a', { depth: 1 }).beyond.dependents.map((r) => r.id),
    [],
    'a concept sharing a prerequisite is not advertised as a dependent',
  );
  assert.deepEqual(
    neighbourhood(converging, 'concept-a', { depth: 5 }).nodes.map((n) => n.concept.id).sort(),
    ['concept-a', 'concept-b'],
    'and raising the depth to its maximum never reaches it, which is why it must not be promised',
  );

  // Chain: A requires B requires C requires D. Each bound names the next hop,
  // and raising the bound consumes exactly that remainder.
  const chain = shape([
    { from: 'concept-a', type: 'requires', to: 'concept-b' },
    { from: 'concept-b', type: 'requires', to: 'concept-c' },
    { from: 'concept-c', type: 'requires', to: 'concept-d' },
  ]);
  for (const [depth, expected] of [[1, ['concept-c']], [2, ['concept-d']], [3, []]]) {
    assert.deepEqual(
      neighbourhood(chain, 'concept-a', { depth }).beyond.prerequisites.map((r) => r.id),
      expected,
      `depth ${depth} names exactly the prerequisites one hop past the bound`,
    );
  }
  assert.deepEqual(
    neighbourhood(chain, 'concept-d', { depth: 1 }).beyond.dependents.map((r) => r.id),
    ['concept-b'],
    'the dependent direction is walked the same way',
  );

  // Diverging: A requires B; C and D both require A. Both are real dependents.
  const diverging = shape([
    { from: 'concept-a', type: 'requires', to: 'concept-b' },
    { from: 'concept-c', type: 'requires', to: 'concept-a' },
    { from: 'concept-d', type: 'requires', to: 'concept-a' },
  ]);
  const divergingView = neighbourhood(diverging, 'concept-b', { depth: 1 });
  assert.deepEqual(
    divergingView.beyond.dependents.map((r) => r.id),
    ['concept-c', 'concept-d'],
    'real dependents past the bound are still named',
  );
  assert.deepEqual(
    neighbourhood(diverging, 'concept-b', { depth: 2 }).beyond.dependents,
    [],
    'and the promise holds: depth 2 brings them into the view',
  );

  // Diamond: A requires B and C; both require D.
  const diamond = shape([
    { from: 'concept-a', type: 'requires', to: 'concept-b' },
    { from: 'concept-a', type: 'requires', to: 'concept-c' },
    { from: 'concept-b', type: 'requires', to: 'concept-d' },
    { from: 'concept-c', type: 'requires', to: 'concept-d' },
  ]);
  assert.deepEqual(
    neighbourhood(diamond, 'concept-a', { depth: 1 }).beyond.prerequisites.map((r) => r.id),
    ['concept-d'],
    'a shared far prerequisite is named once',
  );
  assert.deepEqual(
    neighbourhood(diamond, 'concept-a', { depth: 2 }).beyond.prerequisites,
    [],
  );
  assert.deepEqual(
    neighbourhood(diamond, 'concept-a', { depth: 1 }).beyond.dependents,
    [],
    'and neither sibling is called a dependent of the other',
  );
}

/* Text scope is never shortened by any presentation bound (P4 step 29:
 * the picture slice is gone; the authored neighbourhood is the whole list). */
const highDegreeRecords = [concept('concept-centre', 'Central concept'),
  ...Array.from({ length: 70 }, (_, i) => concept(`concept-many-${i}`, `Neighbour ${String(i).padStart(2, '0')}`))];
const highDegreeGraph = buildAtlasGraph(storeOf({ records: highDegreeRecords,
  relations: highDegreeRecords.slice(1).map((row) => relation('concept-centre', 'requires', row.id)) }));
const highDegreeView = neighbourhood(highDegreeGraph, 'concept-centre');
assert.equal(highDegreeView.strictEdges.length, 70, 'the text scope carries every authored relation');
assert.equal(highDegreeView.nodes.length, 71);
const { linkedConceptNotes, buildConceptContext } = load('src/features/atlas/context.ts');
const linkStore = {
  related: () => [{ rec: { id: 'note-b', type: 'note', title: 'B note' } },
    { rec: { id: 'source-a', type: 'source', title: 'Related source' } },
    { rec: { id: 'note-a', type: 'note', title: 'A note' } }],
  sources: () => [],
};
assert.deepEqual(linkedConceptNotes(linkStore, 'concept-centre').map((note) => note.id), ['note-a', 'note-b']);
assert.deepEqual(linkedConceptNotes(linkStore, 'concept-centre'), buildConceptContext(linkStore, 'concept-centre').notes);
assert.deepEqual(linkedConceptNotes({ related: () => [] }, 'concept-empty'), []);

// Deprecated concepts are excluded from live graph concepts and surfaced in diagnostics.
const deprecatedGraph = buildAtlasGraph({
  ...storeOf({
    records: [
      { id: 'concept-active', type: 'concept', title: 'Active', deprecated: false },
      { id: 'concept-old', type: 'concept', title: 'Old', deprecated: true },
    ],
  }),
  deprecatedConceptIds: () => ['concept-old', 'concept-filtered'],
});
assert.deepEqual(deprecatedGraph.concepts.map((c) => c.id), ['concept-active']);
assert.deepEqual(deprecatedGraph.deprecatedConceptIds, ['concept-filtered', 'concept-old']);

/* LG-02: a deprecated row stays out of `record` (so every filter and count is
 * unchanged) but is kept as `deprecatedRecord`, which is where the interface
 * finds the registry's replacement pointer. */
{
  const retiredGraph = buildAtlasGraph(storeOf({
    records: [
      { id: 'concept-active', type: 'concept', title: 'Active', deprecated: false },
      { id: 'concept-old', type: 'concept', title: 'Old', deprecated: true,
        replaced_by: 'concept-active', domain_hints: ['history'] },
    ],
    relations: [relation('concept-active', 'contrasts-with', 'concept-old')],
  }));
  const old = retiredGraph.conceptById.get('concept-old');
  assert.equal(old.record, null);
  assert.equal(old.deprecatedRecord.replaced_by, 'concept-active');
  assert.deepEqual(old.deprecatedRecord.domain_hints, ['history']);
  assert.equal(retiredGraph.conceptById.get('concept-active').deprecatedRecord, null);
}
const depDiag = diagnosticOf(diagnostics(deprecatedGraph), 'deprecated-concepts');
assert.deepEqual(depDiag.conceptIds, ['concept-filtered', 'concept-old']);
assert.equal(depDiag.count, 2);

/* P4: lifecycle, evidence and the AND-composed list filters. Only active
 * rows traverse; retracted/vetoed rows remain as history on both endpoints. */
{
  const { filterConcepts, filterRelations, EMPTY_FILTERS } = graphModule;
  const lifecycle = buildAtlasGraph(storeOf({
    records: [
      { id: 'concept-a', type: 'concept', title: 'Alpha', aliases: ['first'] },
      concept('concept-b', 'Beta'),
      concept('concept-c', 'Gamma'),
    ],
    relations: [
      { from: 'concept-a', type: 'requires', to: 'concept-b', context: null, source: null,
        status: 'vetoed', status_reason: 'wrong direction', evidence: [], evidence_state: 'missing' },
      { from: 'concept-a', type: 'derives', to: 'concept-c', context: null, source: null,
        status: 'retracted', status_reason: 'superseded', evidence: [], evidence_state: 'missing' },
      { from: 'concept-b', type: 'requires', to: 'concept-c', context: null, source: null,
        pinned: true, evidence: [{
          source_id: 'source-x', material_relpath: 'book.pdf', page: 29,
          file_sha256: 'a'.repeat(64), quote: 'quoted text',
        }], evidence_state: 'verified' },
    ],
  }));
  assert.equal(lifecycle.prerequisiteEdges.get('concept-a'), undefined,
    'a vetoed strict edge never orders');
  assert.deepEqual((lifecycle.historyEdges.get('concept-a') ?? []).map((e) => e.status),
    ['vetoed', 'retracted']);
  assert.deepEqual((lifecycle.historyEdges.get('concept-c') ?? []).map((e) => e.id),
    ['concept-a--derives--concept-c'], 'history is reachable from both endpoints');
  const pinned = lifecycle.relationByIdentity.get('concept-b--requires--concept-c');
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.evidenceState, 'verified');
  assert.equal(pinned.evidence[0].page, 29);

  const none = { ...EMPTY_FILTERS };
  assert.equal(filterRelations(lifecycle, '', none).length, 1, 'filters see active rows only');
  assert.equal(filterRelations(lifecycle, '', { ...none, evidence: 'verified' }).length, 1);
  assert.equal(filterRelations(lifecycle, '', { ...none, evidence: 'missing' }).length, 0);
  assert.equal(filterRelations(lifecycle, '', { ...none, layer: 'semantic' }).length, 0);
  assert.equal(filterRelations(lifecycle, 'gamma', { ...none, type: 'requires' }).length, 1,
    'query and type AND-compose');
  assert.deepEqual(filterConcepts(lifecycle, 'first', none).map((c) => c.id), ['concept-a'],
    'search covers aliases');
  assert.deepEqual(filterConcepts(lifecycle, '', { ...none, type: 'requires' }).map((c) => c.id),
    ['concept-b', 'concept-c'], 'a concept must touch a matching relation when filters are set');
}

{
  // I-1 + F1-04 witnesses: strictPath traverses active strict edges only, and shortModuleLabel uses trailing brackets.
  const strictLifecycle = buildAtlasGraph(storeOf({
    records: [
      concept('concept-start', 'Start'),
      concept('concept-mid', 'Mid'),
      concept('concept-target', 'Target'),
    ],
    relations: [
      { from: 'concept-mid', type: 'requires', to: 'concept-start', context: null, source: null, status: 'active' },
      { from: 'concept-target', type: 'requires', to: 'concept-mid', context: null, source: null, status: 'active' },
      { from: 'concept-target', type: 'requires', to: 'concept-start', context: null, source: null, status: 'retracted' },
      { from: 'concept-mid', type: 'builds-on', to: 'concept-start', context: null, source: null, status: 'vetoed' },
    ],
    modules: [
      { id: 'module-aml-parens', type: 'module', title: 'Angewandtes Maschinelles Lernen (AML)', is_actionable: true },
    ],
  }));
  const pathResult = strictPath(strictLifecycle, 'concept-target');
  assert.equal(pathResult.ok, true);
  assert.equal(
    pathResult.edges.every((edge) => edge.status === 'active'),
    true,
    'strictPath excludes retracted and vetoed strict edges',
  );
  assert.equal(pathResult.edges.length, 2, 'strictPath keeps only the two active strict edges');
  assert.equal(
    strictLifecycle.modules.find((mod) => mod.id === 'module-aml-parens')?.shortLabel,
    'AML',
    'shortModuleLabel delegates to unifiedShortModuleLabel for trailing bracket codes',
  );
  const { unifiedShortModuleLabel } = load('src/labels/module-short.ts');
  for (const [title, expected] of [
    ['Angewandtes Maschinelles Lernen (AML(a)', 'AML'],
    ['Angewandtes Maschinelles Lernen (AML((ab)', 'AML'],
    ['ML & mathematics bridges (M&MB)', 'M&MB'],
    ['Statistik (Kombimodul)', 'Kombimodul'],
  ]) {
    assert.equal(unifiedShortModuleLabel(title, null), expected,
      `a short label never shows a stray bracket (ATL-07): ${title}`);
  }
}

{
  // Shared DomainReadModel & shelfCardinality synthetic 9-boundary verification (Phase 2).
  const { buildDomainReadModel, shelfCardinality } = load('src/features/atlas/domain-model.ts');
  const rowsByGroup = {
    domains: [
      { id: 'mathematics', label: 'Mathematics', order: 1 },
      { id: 'systems', label: 'Systems', order: 2 },
      { id: 'empty-catalog-domain', label: 'Empty Catalog Domain', order: 3 },
    ],
  };
  const notes = [
    { id: 'note-b', type: 'note', title: 'Shared Title', domain_bucket: 'mathematics' },
    { id: 'note-a', type: 'note', title: 'Shared Title', domain_bucket: 'mathematics' },
    { id: 'note-future', type: 'note', title: 'Future Note', domain_bucket: 'future-biophysics' },
    { id: 'note-missing-domain', type: 'note', title: 'Fallback Note' },
  ];
  const catalogues = [
    {
      id: 'cat-b',
      type: 'collection',
      title: 'Shared Shelf',
      domain: 'mathematics',
      entries: [
        { source: 'source-1', why: 'first' },
        { source: 'source-2', why: 'second' },
        { source: 'source-1', why: 'repeated placement' },
        { source: 'source-missing', why: 'dangling ref' },
        { source: '', why: 'blank ref' },
      ],
    },
    { id: 'cat-a', type: 'collection', title: 'Shared Shelf', domain: 'mathematics', entries: [] },
  ];
  const topicPacks = [{ id: 'tp-missing-domain', type: 'topic-pack', title: 'Pack Fallback' }];
  const sources = [
    { id: 'source-1', type: 'source', title: 'First Copy' },
    { id: 'source-1', type: 'source', title: 'Second Copy Wins' },
    { id: 'source-2', type: 'source', title: 'Distinct Source' },
    { type: 'source', title: 'No Id' },
  ];
  const store = {
    rows: (group) => rowsByGroup[group] ?? [],
    of: (type) => (type === 'note' ? notes : []),
    catalogues: () => catalogues,
    topicPacks: () => topicPacks,
    sources: () => sources,
  };
  const before = JSON.stringify({ rowsByGroup, notes, catalogues, topicPacks, sources });
  const model = buildDomainReadModel(store);
  assert.equal(
    JSON.stringify({ rowsByGroup, notes, catalogues, topicPacks, sources }),
    before,
    'buildDomainReadModel must not mutate store records',
  );
  assert.deepEqual(
    model.domains.map((d) => d.id),
    ['mathematics', 'systems', 'empty-catalog-domain', 'cross-domain', 'future-biophysics'],
  );
  const math = model.domains.find((d) => d.id === 'mathematics');
  assert.deepEqual(math.notes.map((n) => n.id), ['note-a', 'note-b']);
  assert.deepEqual(math.shelves.map((s) => s.id), ['cat-a', 'cat-b']);
  const cross = model.domains.find((d) => d.id === 'cross-domain');
  assert.deepEqual(cross.notes.map((n) => n.id), ['note-missing-domain']);
  assert.deepEqual(cross.shelves.map((s) => s.id), ['tp-missing-domain']);
  assert.equal(model.sources.get('source-1').title, 'Second Copy Wins');
  assert.equal(model.sources.size, 2);
  assert.deepEqual(shelfCardinality(catalogues[0]), { placements: 5, distinctSources: 3 });
  assert.deepEqual(shelfCardinality(catalogues[1]), { placements: 0, distinctSources: 0 });
}

{
  // Track 3-I: isLiveAtlasConcept, Topics unassigned, relation-editor picker, summarize() grain, history & diagnostics.
  const fs = require('node:fs');
  const { El } = require('./harness');
  const { browserDom } = require('./dashboard/browser-dom');
  const { isLiveAtlasConcept } = graphModule;
  const { buildAtlasTopics } = load('src/features/atlas/topics.ts');
  const { renderRelationEditor, newDraft } = load('src/features/atlas/relation-editor.ts');
  const { ManifestStore } = load('src/manifest-store.ts');

  const coreFixturePath = path.join(root, 'fixture-vault', 'generated', 'manifest.json');
  const baseManifest = JSON.parse(fs.readFileSync(coreFixturePath, 'utf8'));
  const retired = baseManifest.records.find((r) => r.id === 'concept-frequentist-inference');
  retired.deprecated = true;
  retired.replaced_by = 'concept-bayes';
  retired.domain_hints = ['mathematics'];
  const retiredRel = baseManifest.relations.find((r) => r.to === 'concept-frequentist-inference' || r.from === 'concept-frequentist-inference');
  retiredRel.status = 'retracted';
  retiredRel.status_reason = 'Superseded in synthetic fixture';
  baseManifest.records.push({
    id: 'concept-live-unassigned',
    type: 'concept',
    title: 'Live Unassigned',
    path: 'knowledge/concepts.yaml',
    aliases: [],
    deprecated: false,
  });

  const diagManifest = structuredClone(baseManifest);
  diagManifest.relations.push({
    from: 'concept-bayes',
    type: 'applies-in',
    to: 'concept-ghost',
    context: null,
    source: null,
    origin: 'pilot',
    status: 'active',
    pinned: false,
    status_reason: null,
    evidence_disputed: false,
    evidence: [],
    evidence_state: 'missing',
  });

  const makeSyncStore = (manifestObj) => {
    const records = manifestObj.records;
    const byId = new Map(records.map((r) => [r.id, r]));
    const deprecatedIds = records.filter((r) => r.type === 'concept' && r.deprecated === true).map((r) => r.id).sort();
    const visibleConcepts = records.filter((r) => r.type === 'concept' && r.deprecated !== true);
    return {
      get: (id) => {
        const rec = byId.get(id) ?? null;
        return rec && !(rec.type === 'concept' && rec.deprecated === true) ? rec : null;
      },
      of: (type) => (type === 'concept' ? visibleConcepts : records.filter((r) => r.type === type)),
      modules: () => manifestObj.modules,
      moduleConceptEdges: () => manifestObj.module_concept_edges,
      relations: () => manifestObj.relations,
      thematicGroups: () => manifestObj.thematic_groups,
      topics: () => manifestObj.topics,
      deprecatedConceptIds: () => deprecatedIds,
      deprecatedConceptRecord: (id) => {
        const rec = byId.get(id) ?? null;
        return rec && rec.type === 'concept' && rec.deprecated === true ? rec : null;
      },
      search: (q) => {
        const needle = q.trim().toLowerCase();
        return visibleConcepts.filter((r) =>
          [r.id, r.title, ...(r.aliases || [])].join(' ').toLowerCase().includes(needle));
      },
    };
  };

  const expectedLiveCount = baseManifest.records.filter((r) => r.type === 'concept' && r.deprecated !== true).length;
  for (const [label, manifestObj, expectedSummaryConcepts, expectedUnresolved] of [
    ['valid-retired', baseManifest, expectedLiveCount + 1, ['concept-frequentist-inference']],
    ['malformed-missing-endpoint', diagManifest, expectedLiveCount + 2, ['concept-frequentist-inference', 'concept-ghost']],
  ]) {
    const store = makeSyncStore(manifestObj);
    const g = buildAtlasGraph(store);
    const live = g.concepts.filter(isLiveAtlasConcept);
    assert.equal(live.length, expectedLiveCount, label);
    assert.equal(live.some((c) => c.id === 'concept-frequentist-inference'), false, label);
    assert.equal(summarize(g).concepts, expectedSummaryConcepts, `${label}: summarize(graph).concepts keeps all graph concept identities`);
    assert.equal(isLiveAtlasConcept(g.conceptById.get('concept-frequentist-inference')), false, `${label}: deprecated endpoint is not live`);
    if (g.conceptById.has('concept-ghost')) {
      assert.equal(isLiveAtlasConcept(g.conceptById.get('concept-ghost')), false, `${label}: missing endpoint is not live`);
    }

    const topicsModel = buildAtlasTopics(store, g);
    assert.deepEqual(topicsModel.unassigned.map((c) => c.id), ['concept-live-unassigned'], `${label}: unassigned excludes deprecated/missing endpoints`);

    const pickerRoot = new El('div');
    browserDom(pickerRoot);
    const host = {
      plugin: { store },
      render: () => {},
      go: () => {},
    };
    const draft = { ...newDraft('concept-bayes'), picking: 'to', search: '' };
    renderRelationEditor(pickerRoot, host, g, draft);
    const pickerTargets = pickerRoot.find('los-atlas-editor-result').map((btn) => btn.textContent);
    assert.equal(pickerTargets.includes('concept-frequentist-inference'), false, `${label}: picker excludes deprecated id`);
    assert.equal(pickerTargets.includes('Frequentist inference'), false, `${label}: picker excludes deprecated title`);
    assert.equal(pickerTargets.includes('concept-ghost'), false, `${label}: picker excludes missing endpoint`);
    assert.equal(pickerTargets.includes('Live Unassigned'), true, `${label}: picker includes live concept`);

    assert.equal(g.historyEdges.get('concept-frequentist-inference')?.length ?? 0, 1, `${label}: historyEdges kept`);
    assert.equal(g.conceptById.get('concept-frequentist-inference')?.deprecatedRecord?.replaced_by, 'concept-bayes', `${label}: replaced_by kept`);
    assert.deepEqual(g.conceptById.get('concept-frequentist-inference')?.deprecatedRecord?.domain_hints, ['mathematics'], `${label}: domain_hints kept`);
    assert.deepEqual(diagnosticOf(diagnostics(g), 'deprecated-concepts').conceptIds, ['concept-frequentist-inference'], label);
    assert.deepEqual(diagnosticOf(diagnostics(g), 'unresolved-concepts').conceptIds, expectedUnresolved, label);
  }
  // Keep ManifestStore import exercised as valid schema check reference too.
  assert.equal(typeof ManifestStore, 'function');
}

console.log('Atlas graph OK: layers, direction, provenance, remainders, cycles, and determinism.');
