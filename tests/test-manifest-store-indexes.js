'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { createSourceModuleLoader } = require('./source-module-loader');

const root = path.dirname(__dirname);
// Symbolic contract version for this isolated unit: validation is stubbed and
// the store only checks the fixture's version against the mocked constant, so
// the value must match itself, never the live manifest contract.
const FIXTURE_CONTRACT_VERSION = 999;
const load = createSourceModuleLoader(root, {
  './constants': { CONTRACT_VERSION: FIXTURE_CONTRACT_VERSION },
  // Contract decoding has its own exhaustive suite. This unit isolates the
  // store's post-validation indexing and atomic publication behavior.
  './contracts/manifest': { assertManifest: () => undefined },
  './contracts/generated/manifest.validator.cjs': Object.assign(() => true, { default: () => true }),
  './projection/readers': {
    asStrings: (value) => Array.isArray(value)
      ? value.filter((item) => typeof item === 'string')
      : [],
  },
});
const { ManifestStore } = load('src/manifest-store.ts');

function fixtureManifest() {
  const activeModule = {
    id: 'module-active',
    type: 'module',
    title: 'Active module',
    status: 'enrolled',
    is_settled: false,
    is_retired: false,
  };
  const archivedModule = {
    id: 'module-archived',
    type: 'module',
    title: 'Archived module',
    status: 'archived',
    is_settled: true,
    is_retired: true,
  };
  const activeUnit = {
    id: 'unit-active',
    type: 'unit',
    title: 'Active unit',
    module_id: activeModule.id,
    note_sections: [{
      recorded_at: null,
      title: 'Session note',
      stage_ids: [],
      attachments: [],
      text: 'Exact note',
      summary: '',
    }],
  };
  const archivedUnit = {
    id: 'unit-archived',
    type: 'unit',
    title: 'Archived unit',
    module_id: archivedModule.id,
    note_sections: [{
      recorded_at: null,
      title: 'Preserved note',
      stage_ids: [],
      attachments: [],
      text: 'Preserved history',
      summary: '',
    }],
  };
  const source = {
    id: 'source-linear-algebra',
    type: 'source',
    title: 'Linear Algebra',
    aliases: ['Matrix handbook'],
    authors: ['Ada Example'],
    organization: 'Learning Press',
    domain: 'mathematics',
  };
  const archivedSource = {
    id: 'source-archived',
    type: 'source',
    title: 'Archived source',
    module_id: archivedModule.id,
  };
  const activeSourceMap = {
    id: 'source-map-active',
    type: 'module-source-map',
    module_id: activeModule.id,
  };
  const archivedSourceMap = {
    id: 'source-map-archived',
    type: 'module-source-map',
    module_id: archivedModule.id,
  };
  const synthesis = {
    id: 'material-synthesis-active',
    type: 'unit-material-synthesis',
    unit_id: activeUnit.id,
  };

  return {
    _generated: { contract_version: FIXTURE_CONTRACT_VERSION, snapshot_id: 'snapshot-test' },
    records: [
      activeModule,
      archivedModule,
      activeUnit,
      archivedUnit,
      source,
      archivedSource,
    ],
    programs: [],
    modules: [activeModule, archivedModule],
    projects: [],
    units: [activeUnit, archivedUnit],
    study_maps: [],
    stages: [],
    thematic_groups: [],
    topic_packs: [],
    unit_material_syntheses: [synthesis],
    module_source_maps: [activeSourceMap, archivedSourceMap],
    relations: [
      {
        from: 'concept-logistic-regression',
        type: 'requires',
        to: 'concept-conditional-probability',
        context: 'the link function is a conditional probability',
        source: 'note-stats-l04',
      },
      // Documented and undocumented rows are both valid; the accessor must
      // keep null as null rather than inventing a citation.
      {
        from: 'concept-gradient-descent',
        type: 'builds-on',
        to: 'concept-derivative',
        context: null,
        source: null,
      },
      // Unplaceable on a graph: dropped at the boundary, never half-rendered.
      { from: 'concept-orphan', type: 'requires', to: '', context: null, source: null },
    ],
    indexes: {
      unit_to_material_synthesis: {
        [activeUnit.id]: synthesis.id,
        'unit-mismatch': synthesis.id,
      },
      unit_to_study_map: {},
      source_to_modules: {},
      source_to_units: {},
    },
    backlinks: {},
    project_relationships: [],
    progress: {},
    artifact_revisions: {},
    project_aliases: {},
  };
}

(async () => {
  let manifest = fixtureManifest();
  const app = {
    vault: {
      adapter: {
        exists: async () => true,
        read: async () => JSON.stringify(manifest),
      },
    },
  };
  const store = new ManifestStore(app);

  assert.equal(await store.load(), true);
  assert.deepEqual(store.modules().map((row) => row.id), ['module-active']);
  assert.deepEqual(store.of('source').map((row) => row.id), ['source-linear-algebra']);
  assert.equal(store.get('unit-archived'), null);
  assert.equal(store.sourceMap('module-active')?.id, 'source-map-active');
  assert.equal(store.sourceMap('module-archived'), null);
  assert.equal(store.unitNoteSections('unit-active')[0]?.text, 'Exact note');
  assert.equal(
    store.unitNoteSections('unit-archived')[0]?.text,
    'Preserved history',
    'note lookup preserves the complete validated collection boundary',
  );
  assert.equal(
    store.materialSynthesisForUnit('unit-active')?.id,
    'material-synthesis-active',
  );
  assert.equal(store.materialSynthesisForUnit('unit-mismatch'), null);
  assert.deepEqual(
    store.search('ada example', ['source']).map((row) => row.id),
    ['source-linear-algebra'],
  );
  assert.deepEqual(
    store.search('lnralg').map((row) => row.id),
    ['source-linear-algebra'],
    'compact subsequence fallback remains available',
  );

  assert.deepEqual(
    store.relations(),
    [
      {
        from: 'concept-logistic-regression',
        type: 'requires',
        to: 'concept-conditional-probability',
        context: 'the link function is a conditional probability',
        source: 'note-stats-l04',
        origin: 'pilot', status: 'active', pinned: false, status_reason: null,
        evidence_disputed: false, evidence: [], evidence_state: 'missing',
      },
      {
        from: 'concept-gradient-descent',
        type: 'builds-on',
        to: 'concept-derivative',
        context: null,
        source: null,
        origin: 'pilot', status: 'active', pinned: false, status_reason: null,
        evidence_disputed: false, evidence: [], evidence_state: 'missing',
      },
    ],
    'relations() preserves context and source, and drops only unplaceable rows',
  );

  const firstModules = store.modules();
  firstModules.length = 0;
  assert.deepEqual(
    store.modules().map((row) => row.id),
    ['module-active'],
    'callers receive a fresh result array, not the cached index array',
  );

  // A failed refresh retains the last valid snapshot and all matching
  // indexes, explicitly stale — reads continue, nothing partial renders.
  manifest = { ...fixtureManifest(), indexes: {} };
  assert.equal(await store.load(), false);
  assert.equal(store.stale, true);
  assert.equal(store.snapshotId, 'snapshot-test');
  assert.deepEqual(store.modules().map((row) => row.id), ['module-active']);
  assert.deepEqual(store.search('linear').map((row) => row.id), ['source-linear-algebra']);
  assert.equal(store.sourceMap('module-active')?.id, 'source-map-active');
  assert.equal(store.materialSynthesisForUnit('unit-active')?.id, 'material-synthesis-active');
  assert.equal(store.unitNoteSections('unit-active')[0]?.text, 'Exact note');
  assert.equal(store.relations().length, 2);

  // A successful refresh clears the stale state with the new snapshot.
  manifest = fixtureManifest();
  assert.equal(await store.load(), true);
  assert.equal(store.stale, false);

  // Without any prior valid snapshot, failure stays unavailable.
  const emptyStore = new ManifestStore(app);
  manifest = { ...fixtureManifest(), indexes: {} };
  assert.equal(await emptyStore.load(), false);
  assert.equal(emptyStore.data, null);
  assert.equal(emptyStore.stale, false);
  assert.deepEqual(emptyStore.modules(), []);

  let releaseOld;
  let reads = 0;
  const concurrent = new ManifestStore({ vault: { adapter: {
    exists: async () => true,
    read: async () => {
      if (reads++ === 0) return new Promise(resolve => { releaseOld = resolve; });
      const next = fixtureManifest(); next._generated.snapshot_id = 'new-snapshot';
      return JSON.stringify(next);
    },
  } } });
  const older = concurrent.load();
  while (!releaseOld) await new Promise(resolve => setImmediate(resolve));
  assert.equal(await concurrent.load(), true);
  const currentData = concurrent.data;
  releaseOld(JSON.stringify(fixtureManifest()));
  assert.equal(await older, false);
  assert.equal(concurrent.snapshotId, 'new-snapshot');
  assert.equal(concurrent.data, currentData, 'late load must not partially replace data or indexes');

  let active = true;
  const leased = new ManifestStore({ vault: { adapter: {
    exists: async () => true,
    read: async () => { active = false; return JSON.stringify(fixtureManifest()); },
  } } }, () => active);
  assert.equal(await leased.load(), false);
  assert.equal(leased.data, null);
  assert.equal(leased.snapshotId, null);
  assert.deepEqual(leased.modules(), []);

  const crossSemesterModules = [
    { id: 'module-m2', title: 'Statistics & Analysis', kind: 'academic', status: 'enrolled', semester: 'sose-2099' },
    { id: 'module-os', title: 'Operating Systems', kind: 'academic', status: 'enrolled', semester: 'wise-2099' },
    { id: 'module-icop', title: 'Combinatorial Optimization', kind: 'academic', status: 'enrolled', semester: 'wise-2099' },
    { id: 'module-undated', title: 'Undated course', kind: 'academic', status: 'enrolled', semester: null },
    { id: 'module-awaiting', title: 'Awaiting grade course', kind: 'academic', status: 'awaiting-grade', semester: 'wise-2099' },
    { id: 'module-completed', title: 'Completed course', kind: 'academic', status: 'completed', semester: 'wise-2099' },
    { id: 'module-dropped', title: 'Dropped course', kind: 'academic', status: 'dropped', semester: 'wise-2099' },
    { id: 'module-archived', title: 'Archived course', kind: 'academic', status: 'archived', semester: 'wise-2099' },
    { id: 'module-thesis', title: 'Z thesis', kind: 'project', status: 'active' },
    { id: 'module-old-thesis', title: 'Old thesis', kind: 'project', status: 'completed' },
    { id: 'module-compat-thesis', title: 'Compatibility thesis', kind: 'project', status: 'active', compatibility_only: true },
    { id: 'module-boundary', title: 'Boundary', kind: 'boundary', status: 'active' },
    { id: 'module-skill', title: 'Python', kind: 'skill', status: 'active', semester: null },
  ].map((row) => ({
    ...row,
    type: 'module',
    is_retired: row.status === 'dropped' || row.status === 'archived',
    is_settled: ['awaiting-grade', 'completed', 'dropped', 'archived'].includes(row.status),
  }));
  const acrossSemesters = {
    ...fixtureManifest(),
    modules: crossSemesterModules,
    records: crossSemesterModules,
    semesters: [],
  };
  const courseStore = new ManifestStore({ vault: { adapter: {
    exists: async () => true,
    read: async () => JSON.stringify(acrossSemesters),
  } } });
  for (const current of ['sose-2099', 'wise-2099', null]) {
    acrossSemesters.semesters = current
      ? [{ id: `semester-${current}`, status: 'current', order: 209901 }]
      : [];
    assert.equal(await courseStore.load(), true);
    assert.deepEqual(
      courseStore.openAcademicModules().map(row => row.id),
      ['module-icop', 'module-os', 'module-m2', 'module-undated', 'module-thesis'],
      `open courses stay visible with current semester ${current}`,
    );
  }

  // Deprecated concepts are excluded from get/of/search while their IDs stay
  // observable to Atlas diagnostics.
  const conceptRows = [
    { id: 'concept-live', type: 'concept', title: 'Live Concept', deprecated: false },
    { id: 'concept-retired', type: 'concept', title: 'Retired Concept', deprecated: true },
  ];
  const conceptManifest = {
    ...fixtureManifest(),
    records: conceptRows,
  };
  const conceptStore = new ManifestStore({ vault: { adapter: {
    exists: async () => true,
    read: async () => JSON.stringify(conceptManifest),
  } } });
  assert.equal(await conceptStore.load(), true);
  assert.equal(conceptStore.get('concept-live')?.id, 'concept-live');
  assert.equal(conceptStore.get('concept-retired'), null);
  assert.deepEqual(conceptStore.of('concept').map((row) => row.id), ['concept-live']);
  assert.deepEqual(conceptStore.search('Concept', ['concept']).map((row) => row.id), ['concept-live']);
  assert.deepEqual(conceptStore.deprecatedConceptIds(), ['concept-retired']);

  // Withdrawn notes and relations disappear from get/of/search/rows; active
  // rows stay visible. Everything still opens by its id at Core.
  const withdrawnManifest = {
    ...fixtureManifest(),
    records: [
      { id: 'note-live', type: 'note', title: 'Live note', state: 'rough' },
      { id: 'note-withdrawn', type: 'note', title: 'Withdrawn note', state: 'deprecated' },
    ],
    relations: [
      { from: 'concept-live-a', type: 'builds-on', to: 'concept-live-b', status: 'active' },
      { from: 'concept-old-a', type: 'derives', to: 'concept-old-b', status: 'retracted', status_reason: 'taken back' },
      { from: 'concept-rej-a', type: 'derives', to: 'concept-rej-b', status: 'vetoed', status_reason: 'rejected by Aram' },
    ],
  };
  const withdrawnStore = new ManifestStore({ vault: { adapter: {
    exists: async () => true,
    read: async () => JSON.stringify(withdrawnManifest),
  } } });
  assert.equal(await withdrawnStore.load(), true);
  assert.equal(withdrawnStore.get('note-live')?.id, 'note-live');
  assert.equal(withdrawnStore.get('note-withdrawn'), null);
  assert.deepEqual(withdrawnStore.of('note').map((row) => row.id), ['note-live']);
  assert.deepEqual(withdrawnStore.search('Withdrawn', ['note']), []);
  assert.deepEqual(withdrawnStore.search('Withdrawn'), []);
  assert.deepEqual(withdrawnStore.rows('relations').map((row) => row.from), ['concept-live-a']);
  assert.deepEqual(withdrawnStore.relations().map((row) => row.from), ['concept-live-a']);

  console.log('ManifestStore indexes OK: cached reads preserve filtering, search, and atomic failure semantics.');
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
