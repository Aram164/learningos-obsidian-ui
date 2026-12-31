'use strict';

/*
 * Study Desk v2 · a lecture's materials (Figma OYWz… C2–C4; BRIEF §6, D13).
 * The model is pure and loaded from source; the screen is checked through the
 * built plugin against the synthetic fixture, never the live repository.
 */
const { ROOT, VIEW, boot, check, heading, waitFor, stub, frame } = require('./support');
const { createSourceModuleLoader } = require('../source-module-loader');
const { browserDom } = require('./browser-dom');

/* ── a C2-shaped synthetic lecture: six stages, triage as in AML L02 ────── */

function resource(label, sourceId, kind, scopeTriage, extra = {}) {
  return {
    record: { label, source_id: sourceId, kind, scope_triage: scopeTriage, angle: `${label}: why`, ...extra },
    id: null, kind, label, locator: extra.locator ?? `${label} locator`, sourceId, scopeTriage, canOpen: true,
  };
}

function option(routeId, sourceId, format, depth, scope, locator, extra = {}) {
  return {
    record: { id: routeId, format, depth, scope, locator, source_id: sourceId, title: routeId, angle: `${routeId} angle`, ...extra.record },
    title: routeId, format, angle: `${routeId} angle`, covers: [], depth, scope, locator,
    sourceId, routeId, canOpen: true, canChoose: true, selected: Boolean(extra.selected),
  };
}

function stage(id, resources) {
  return { id, title: id, record: { id }, status: 'pending', resources, concepts: [], doneWhen: [] };
}

/*
 * The fixture's SaD L04 has three placements, a flat list. This patch states a
 * C2-shaped lecture on the same unit: the course's deck, sheet and an older
 * deck, an intuition route used twice, and a route no stage uses.
 */
function richLecture(manifest) {
  const unitId = 'unit-fixture-sad-l04';
  const route = (id, sourceId, title, format, depth, scope, locator, extra = {}) => ({
    id, unit_id: unitId, source_id: sourceId, title, format, depth, scope, locator,
    angle: `${title}: what it is for.`, angle_detail: `${title}: the full rationale.`, covers: ['knowledge-fixture-l04-bayes'], ...extra,
  });
  const book = manifest.records.find((row) => row.id === 'source-fixture-book');
  manifest.records.push({ ...JSON.parse(JSON.stringify(book)), id: 'source-fixture-slides', source_type: 'lecture', title: 'SaD — fixture lecture slides (SoSe 2099)' });
  const map = manifest.module_source_maps.find((row) => row.module_id === 'module-fixture-m2');
  const local = (path) => ({ material_uri: `material://source-fixture-slides/${path}`, material_path: `materials/fixture/${path}`, material_exists: true });
  map.sources.push(
    { source_id: 'source-fixture-slides', role: 'course-material', priority: 0, why: 'The course as taught.', unit_routes: [
      route('route-fx-deck', 'source-fixture-slides', 'Fixture lecture deck', 'course-material', 'course-aligned', 'current', 'lecture-slides/VL 04.pdf', local('lecture-slides/VL 04.pdf')),
      route('route-fx-sheet', 'source-fixture-slides', 'Fixture exercise sheet 4', 'exercise', 'practice', 'current', 'exercises/blatt-04.pdf', local('exercises/blatt-04.pdf')),
      route('route-fx-old', 'source-fixture-slides', 'Older fixture deck', 'course-material', 'course-aligned', 'prior-year', 'old/VL 04.pdf', local('old/VL 04.pdf')),
    ] },
    { source_id: 'source-fixture-islp', role: 'intuition', priority: 2, why: 'A gentler account.', unit_routes: [
      route('route-fx-islp', 'source-fixture-islp', 'ISLP fixture intuition', 'book', 'intuition', 'complementary', 'islp.pdf §2.1', { url: 'https://www.statlearning.com/' }),
    ] },
    { source_id: 'source-fixture-video', role: 'optional-depth', priority: 3, why: 'Beyond the lecture.', unit_routes: [
      route('route-fx-unplaced', 'source-fixture-video', 'Fixture deep-dive video', 'video', 'advanced-reference', 'optional', 'Lecture 9', { url: 'https://example.org/lecture-9' }),
    ] },
  );
  const place = (routeId, sourceId, label, kind, triage, locator, isEntry = false) => ({
    route_id: routeId, source_id: sourceId, label, kind, scope_triage: triage, locator,
    angle: `${label}: why here.`, is_entry: isEntry,
  });
  const studyMap = manifest.study_maps.find((row) => row.unit_id === unitId);
  const stage = (id) => studyMap.stages.find((row) => row.id === id);
  stage('stage-fixture-foundations').resources.push(place('route-fx-deck', 'source-fixture-slides', 'Fixture lecture deck', 'read', 'required-now', 'lecture-slides/VL 04.pdf'));
  stage('stage-fixture-conditioning').resources.push(
    place('route-fx-deck', 'source-fixture-slides', 'Fixture lecture deck', 'read', 'required-now', 'lecture-slides/VL 04.pdf'),
    place('route-fx-sheet', 'source-fixture-slides', 'Fixture exercise sheet 4', 'practise', 'required-now', 'exercises/blatt-04.pdf'),
    place('route-fx-islp', 'source-fixture-islp', 'ISLP fixture intuition', 'read', 'helpful-now', 'islp.pdf §2.1'),
  );
  stage('stage-fixture-self-test').resources.push(
    place('route-fx-sheet', 'source-fixture-slides', 'Fixture exercise sheet 4', 'practise', 'required-now', 'exercises/blatt-04.pdf', true),
    place('route-fx-old', 'source-fixture-slides', 'Older fixture deck', 'reference', 'reference-only', 'old/VL 04.pdf'),
    place('route-fx-islp', 'source-fixture-islp', 'ISLP fixture intuition', 'read', 'helpful-now', 'islp.pdf §2.1'),
  );
}

module.exports = async function run() {
  const load = createSourceModuleLoader(ROOT);
  const mp = load('src/features/unit/material-purpose.ts');

  heading('Study Desk materials: what a material is for (BRIEF §6)');
  {
    const facts = (overrides) => ({ format: null, depth: null, scope: null, role: null, sourceType: null, kind: 'read', triages: ['helpful-now'], hasSource: true, target: 'file', ...overrides });
    const cases = [
      ['the course’s own deck is The lecture', { role: 'course-material', triages: ['required-now'] }, 'lecture'],
      ['a lecture source counts as the course even without a role', { sourceType: 'lecture' }, 'lecture'],
      ['course practice is Practice', { role: 'course-material', kind: 'practise' }, 'practice'],
      ['a prior-year course file is Reference', { role: 'course-material', scope: 'prior-year', triages: ['required-now'] }, 'reference'],
      ['a course file kept only for reference is Reference', { role: 'course-material', triages: ['reference-only', 'reference-only'] }, 'reference'],
      ['a course file required somewhere stays The lecture, whatever its first placement says', { role: 'course-material', triages: ['reference-only', 'required-now'] }, 'lecture'],
      ['depth beats role', { depth: 'intuition', role: 'optional-depth' }, 'intuition'],
      ['orientation reads as Intuition', { depth: 'orientation' }, 'intuition'],
      ['course-aligned outside the course reads as Theory', { depth: 'course-aligned', role: 'reference' }, 'theory'],
      ['an unassessed depth falls through to the role', { depth: 'unassessed', role: 'spine' }, 'theory'],
      ['an exercise format is Practice before any role', { format: 'exercise', role: 'reference' }, 'practice'],
      ['a notebook is Build it', { format: 'notebook' }, 'build'],
      ['optional depth is Going deeper', { role: 'optional-depth' }, 'deeper'],
      ['practising from a spine textbook is Practice, not Theory', { kind: 'practise', role: 'spine' }, 'practice'],
      ['practising from an implementation source is Build it', { kind: 'practise', role: 'implementation' }, 'build'],
      ['a route’s authored depth still outranks the activity', { kind: 'practise', depth: 'intuition' }, 'intuition'],
      ['a candidate source is Reference', { role: 'candidate' }, 'reference'],
      ['deferred everywhere is Going deeper', { triages: ['deferred', 'deferred'] }, 'deeper'],
      ['watching with nothing else known is Intuition', { kind: 'watch' }, 'intuition'],
      ['reference work with nothing else known is Reference', { kind: 'reference' }, 'reference'],
      ['an unlabelled read is Theory, never dropped', {}, 'theory'],
    ];
    for (const [name, overrides, expected] of cases) {
      const actual = mp.resolvePurpose(facts(overrides));
      check(name, actual === expected, `got ${actual}`);
    }
    check('purposes keep the study order', mp.MATERIAL_PURPOSES.map((p) => p.key).join() === 'lecture,intuition,theory,practice,build,deeper,reference');
  }

  heading('Study Desk materials: what a material is (structured fields only)');
  {
    const facts = (overrides) => ({ format: null, depth: null, scope: null, role: null, sourceType: null, kind: 'read', triages: [], hasSource: true, target: 'file', ...overrides });
    const cases = [
      ['a lecture deck is Slides', { sourceType: 'lecture' }, 'slides'],
      ['a course’s own documentation is its Script', { role: 'course-material', sourceType: 'documentation' }, 'scripts'],
      ['course practice is an Exercise sheet', { sourceType: 'lecture', kind: 'practise' }, 'exercise-sheets'],
      ['course solutions stay Solutions', { sourceType: 'lecture', format: 'solutions', kind: 'practise' }, 'solutions'],
      ['a prior-year course file is an Older version', { sourceType: 'lecture', scope: 'prior-year' }, 'older'],
      ['a watched course file is a Recording', { role: 'course-material', kind: 'watch' }, 'recordings'],
      ['the route’s format beats the source’s type', { format: 'code', sourceType: 'book' }, 'code'],
      ['practice from a course source is a Problem set', { sourceType: 'course', kind: 'practise' }, 'problem-sets'],
      ['a course’s readings are a Course', { format: 'course', kind: 'read' }, 'courses'],
      ['a watched source with no format is a Video', { sourceType: 'book', kind: 'watch' }, 'videos'],
      ['documentation is Notes & docs', { sourceType: 'documentation' }, 'notes-docs'],
      ['an unknown source stays reachable as Other', { sourceType: 'other' }, 'other'],
      ['work with no source and nothing to open is a Task', { kind: 'practise', hasSource: false, target: 'none' }, 'tasks'],
      ['practice behind a link is a Problem set, not a Task', { kind: 'practise', hasSource: false, target: 'web' }, 'problem-sets'],
      ['a sourceless link is a Web page', { kind: 'reference', hasSource: false, target: 'web' }, 'web-pages'],
      ['a sourceless vault note is Notes & docs', { hasSource: false, target: 'vault' }, 'notes-docs'],
    ];
    for (const [name, overrides, expected] of cases) {
      const actual = mp.resolveType(facts(overrides));
      check(name, actual === expected, `got ${actual}`);
    }
  }

  heading('#23 / M1 / M2 a shared deck shows each stage its own placements independently and detects angle_detail variation');
  {
    const at = (locator, angle, extra = {}) => ({
      ...resource('Deck', 'src-course', 'read', 'required-now', { locator, route_id: 'route-deck', angle, ...extra }),
      ...(extra.resourceIndex !== undefined ? { resourceIndex: extra.resourceIndex } : {}),
    });
    const stages = [
      stage('s1', [at('3–8', 'Read the definitions', { resourceIndex: 0 })]),
      stage('s2', [at('4–6', 'Work the two examples', { resourceIndex: 0 })]),
      stage('s3', []), stage('s4', []), stage('s5', []),
      stage('s6', [
        at('12–18', 'Prove the bound', { angle_detail: 'Focus on the Cauchy-Schwarz step.', resourceIndex: 0 }),
        at('23–24', 'Check the appendix', { angle_detail: 'Verify edge case n=1.', resourceIndex: 1 }),
      ]),
      stage('s7', []),
    ];
    const materials = mp.buildLectureMaterials({
      stages, options: [], routeOf: () => null, roleOf: () => 'course-material', sourceTypeOf: () => 'lecture',
    });
    const deck = materials[0];
    check('one deck, four placements across three stages', materials.length === 1 && deck.placements.length === 4);
    const s1 = mp.materialAtStage(deck, 's1');
    const s2 = mp.materialAtStage(deck, 's2');
    const s6 = mp.materialAtStage(deck, 's6');
    check('stage 1 shows its own pages and instruction', s1.locator === '3–8' && s1.why === 'Read the definitions' && s1.stagePlacements.length === 1);
    check('stage 2 shows 4–6 and its own task, not the first stage’s 3–8',
      s2.locator === '4–6' && s2.why === 'Work the two examples' && s2.resource.locator === '4–6');
    check('M1: stage 6 preserves BOTH noncontiguous ranges, BOTH rationales, BOTH angle_details, and BOTH resourceIndices independently',
      s6.locator === '12–18 · 23–24'
      && s6.why === 'Prove the bound · Check the appendix'
      && s6.stagePlacements.length === 2
      && s6.stagePlacements[0].locator === '12–18'
      && s6.stagePlacements[0].why === 'Prove the bound'
      && s6.stagePlacements[0].detail === 'Focus on the Cauchy-Schwarz step.'
      && s6.stagePlacements[0].resourceIndex === 0
      && s6.stagePlacements[1].locator === '23–24'
      && s6.stagePlacements[1].why === 'Check the appendix'
      && s6.stagePlacements[1].detail === 'Verify edge case n=1.'
      && s6.stagePlacements[1].resourceIndex === 1);
    check('every placement stays on the stage view for dots and rating guards', s6.placements.length === 4);
    check('a stage without a placement keeps the aggregate', mp.materialAtStage(deck, 's3') === deck);
    check('the unfiltered aggregate does not speak with the first stage’s pages or task',
      deck.locator === null && deck.why === null);
    const variants = mp.placementVariants(deck);
    check('the aggregate lists every distinct assignment by stage',
      variants.length === 4 && variants.map((v) => v.locator).join() === '3–8,4–6,12–18,23–24'
      && variants[3].stageIds.join() === 's6' && variants[3].detail === 'Verify edge case n=1.');

    // M2: same locator + same short angle, but DIFFERENT angle_detail must still detect variation!
    const detailOnly = mp.buildLectureMaterials({
      stages: [
        stage('d1', [at('10–15', 'Read carefully', { angle_detail: 'Verify Theorem 2.1 hypotheses.' })]),
        stage('d2', [at('10–15', 'Read carefully', { angle_detail: 'Reproduce the counterexample in Remark 2.4.' })]),
      ],
      options: [], routeOf: () => null, roleOf: () => 'course-material', sourceTypeOf: () => 'lecture',
    })[0];
    const detailVariants = mp.placementVariants(detailOnly);
    check('M2: identical locator + short angle with distinct angle_detail triggers variation and yields 2 placementVariants',
      detailOnly.why === null && detailOnly.detail === null
      && detailVariants.length === 2
      && detailVariants[0].detail === 'Verify Theorem 2.1 hypotheses.'
      && detailVariants[1].detail === 'Reproduce the counterexample in Remark 2.4.');
  }

  heading('Study Desk materials: one lecture, best first (D13)');
  {
    // Stage-by-stage triage as AML L02 has it: R required, H helps, F reference.
    const deck = resource('Current deck', 'src-course', 'read', 'required-now', { locator: 'deck.pdf' });
    const sheet = resource('Übung 02', 'src-course', 'practise', 'required-now', { locator: 'uebung02.pdf' });
    const bonus = resource('Bonusblatt 01', 'src-course', 'practise', 'required-now', { locator: 'bonus01.pdf' });
    const older = resource('Older deck', 'src-course', 'reference', 'reference-only', { locator: 'old.pdf' });
    const cornell = resource('Cornell HW1', 'src-cornell', 'practise', 'helpful-now');
    const caltech = resource('Caltech HW4', 'src-caltech', 'practise', 'helpful-now');
    const mit = resource('MIT 6.036 unit 2', 'src-mit', 'read', 'helpful-now', { locator: 'unit 2' });
    const kroese = resource('Kroese CV', 'src-kroese', 'reference', 'reference-only');
    const cs229 = resource('CS229 lecture 10', 'src-cs229-video', 'reference', 'reference-only');
    const stages = [
      stage('s1', [deck, sheet]),
      stage('s2', [deck, sheet, bonus, older, mit, cornell, kroese]),
      stage('s3', [deck, sheet, bonus, cornell]),
      stage('s4', [deck, cornell]),
      stage('s5', [deck, older, mit, caltech, cs229]),
      stage('s6', [deck, sheet, older, mit, cornell, caltech, kroese, cs229]),
    ];
    const mitRoute = option('route-mit', 'src-mit', 'course', 'practice', 'complementary', 'unit 2');
    const unplaced = option('route-unplaced', 'src-extra', 'book', 'derivation', 'complementary', 'ch. 9');
    const roles = { 'src-course': 'course-material', 'src-cornell': null, 'src-caltech': null, 'src-mit': 'practice', 'src-kroese': 'optional-depth', 'src-cs229-video': 'optional-depth', 'src-extra': 'spine' };
    const types = { 'src-course': 'lecture', 'src-cornell': 'other', 'src-caltech': 'course', 'src-mit': 'course', 'src-kroese': 'book', 'src-cs229-video': 'video', 'src-extra': 'book' };
    const routes = [mitRoute, unplaced];
    const build = (options = routes) => mp.buildLectureMaterials({
      stages, options,
      routeOf: (res) => options.find((o) => o.sourceId === res.sourceId && o.locator === res.locator) ?? null,
      roleOf: (id) => roles[id] ?? null,
      sourceTypeOf: (id) => types[id] ?? null,
    });
    const materials = build();
    const byTitle = (title) => materials.find((m) => m.title === title);
    check('each material appears once, however many stages place it', materials.length === 10
      && byTitle('Current deck').uses.every((use) => use === 'required'));
    check('a route no stage uses is still listed, and uses no stage', byTitle('ch. 9 locator') === undefined
      && materials.some((m) => m.key === 'route-unplaced' && m.uses.every((use) => use === null) && m.placements.length === 0));
    check('a placement joined to its route takes the route’s facts', byTitle('MIT 6.036 unit 2').route?.routeId === 'route-mit'
      && byTitle('MIT 6.036 unit 2').type === 'courses');
    check('plan order is first appearance, then unplaced routes', byTitle('Current deck').order === 0
      && materials.find((m) => m.key === 'route-unplaced').order === materials.length - 1);

    const groups = mp.groupByPurpose(materials);
    const group = (key) => groups.find((g) => g.purpose.key === key);
    check('groups follow the study order and skip empty purposes',
      groups.map((g) => g.purpose.key).join() === 'lecture,theory,practice,deeper,reference');
    check('practice ranks the most-required first and marks it Best fit',
      group('practice').materials[0].title === 'Übung 02' && group('practice').bestFit?.title === 'Übung 02');
    check('inside a type, more stages used ranks higher',
      group('practice').types.find((t) => t.type.key === 'problem-sets').materials.map((m) => m.title).join() === 'Cornell HW1,Caltech HW4');
    check('types sit in the fixed order whatever the ranking',
      group('practice').types.map((t) => t.type.key).join() === 'exercise-sheets,problem-sets,courses');
    check('a long mixed group gets type sub-headings', group('practice').showTypes === true);
    check('a short group reads as one list', group('deeper').showTypes === false && group('lecture').showTypes === false);
    check('a tie at the top gets no Best fit', group('deeper').materials.length === 2 && group('deeper').bestFit === null);
    check('a group of one has nothing to be best among', group('lecture').bestFit === null && group('reference').bestFit === null);

    const pickedRoutes = [mitRoute, option('route-unplaced', 'src-extra', 'book', 'derivation', 'complementary', 'ch. 9', { selected: true })];
    const picked = mp.groupByPurpose(build(pickedRoutes));
    const theory = picked.find((g) => g.purpose.key === 'theory');
    check('a pick has no Best fit beside it', theory.bestFit === null && theory.materials[0].picked === true);
    const practicePicked = mp.groupByPurpose(build([option('route-mit', 'src-mit', 'course', 'practice', 'complementary', 'unit 2', { selected: true })]))
      .find((g) => g.purpose.key === 'practice');
    check('a pick moves to the top of its type and suppresses Best fit',
      practicePicked.types.find((t) => t.type.key === 'courses').materials[0].picked === true && practicePicked.bestFit === null
      && practicePicked.materials[0].title === 'MIT 6.036 unit 2');

    const stageFive = materials.filter((m) => m.uses[4]);
    const filtered = mp.groupByPurpose(stageFive, 4);
    check('a stage filter keeps only what that stage uses', stageFive.length === 5 && !stageFive.some((m) => m.title === 'Übung 02'));
    check('under a stage filter the stage’s own triage ranks first',
      mp.rankMaterials(stageFive, 4).map((m) => m.title).slice(0, 1).join() === 'Current deck');
    check('under a stage filter, the filtered group still marks a strict leader',
      filtered.find((g) => g.purpose.key === 'practice').bestFit?.title === 'MIT 6.036 unit 2');

    check('large lectures keep their purpose groups open by default', mp.lectureLayout(6) === 'flat' && mp.lectureLayout(7) === 'grouped'
      && mp.lectureLayout(30) === 'grouped' && mp.lectureLayout(31) === 'grouped');
    const where = () => 'local';
    const text = (m) => `${m.title} ${m.locator ?? ''}`;
    const filter = (overrides) => ({ ...mp.NO_FILTER, ...overrides });
    check('search matches every word, case-folded', mp.matchesFilter(byTitle('Cornell HW1'), filter({ query: 'cornell  hw1' }), where, text)
      && !mp.matchesFilter(byTitle('Cornell HW1'), filter({ query: 'cornell caltech' }), where, text));
    check('the type and where filters narrow', mp.matchesFilter(byTitle('Cornell HW1'), filter({ type: 'problem-sets' }), where, text)
      && !mp.matchesFilter(byTitle('Cornell HW1'), filter({ type: 'textbooks' }), where, text)
      && !mp.matchesFilter(byTitle('Cornell HW1'), filter({ where: 'web' }), where, text));
    check('no filter is no narrowing', !mp.isFiltered(mp.NO_FILTER) && mp.isFiltered(filter({ stage: 0 })));
    check('stage runs read as words past nine stages', mp.stageRuns(['required', null, null, 'helps', 'helps', null, 'reference']) === 'Stages 1, 4–5, 7'
      && mp.stageRuns([null, 'helps']) === 'Stage 2' && mp.stageRuns([null]) === 'No stage yet');
  }

  heading('Study Desk materials: the lecture page (C2, C3)');
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest: richLecture });
    const opened = [];
    plugin.openResource = (record) => { opened.push(record); };
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const root = () => view.contentEl;
    root().findText('los-filter-tab', 'Materials').fire('click');
    const purposes = () => root().find('sd-purpose').map((node) => node.getAttribute('data-purpose'));
    check('every material appears in a purpose group, in study order',
      purposes().join() === 'lecture,intuition,theory,practice,deeper,reference', purposes().join());
    check('the count is the whole lecture, placed or not', root().findText('sd-mat-count', '9 of 9') !== null);
    check('the facts line says how the list is built',
      root().findText('sd-facts', '9 materials for 3 stages, the best ones first') !== null);
    const row = (title) => root().find('sd-mrow').find((node) => node.allText().includes(title));
    const tags = (title) => row(title).find('sd-tag').map((node) => node.allText());
    check('Best fit marks the strict leader of a group, and a tie at the top gets none',
      tags('Fixture exercise sheet 4').includes('Best fit') && !tags('Fixture Bayes explainer').includes('Best fit')
      && !tags('Fixture lecture deck').includes('Best fit') && root().find('sd-tag').filter((node) => node.allText() === 'Best fit').length === 1);
    check('what the plan asks you to practise is Practice, whatever its source is for',
      root().find('sd-purpose').find((node) => node.getAttribute('data-purpose') === 'practice').allText().includes('Fixture exercise B3'));
    const part = (title, cls) => row(title).find(cls)[0]?.allText();
    check('a course file says what it is; a material without a reason says where it comes from',
      part('Fixture lecture deck', 'sd-mrow-kind') === 'Slides' && part('Older fixture deck', 'sd-mrow-kind') === 'Older version'
      && part('Fixture unranked reading', 'sd-mrow-says') === 'Fixture Introduction to Statistical Learning with Python');
    check('a route no stage uses is still here, in its purpose',
      row('Fixture deep-dive video') !== undefined
      && root().find('sd-purpose').find((node) => node.getAttribute('data-purpose') === 'deeper').allText().includes('Fixture deep-dive video'));
    check('each row says in which stages it is used',
      part('Fixture exercise sheet 4', 'sd-mrow-stages') === 'Stages 2–3' && part('Fixture lecture deck', 'sd-mrow-stages') === 'Stages 1–2');
    check('the second line gives the reason, and no row shows a file path',
      part('Fixture lecture deck', 'sd-mrow-says') === 'Fixture lecture deck: why here.'
      && !root().find('sd-mrow').some((node) => /\.(pdf|md)\b/.test(node.allText())));
    check('the side column indexes every group with its count',
      root().find('sd-index-item').length === 6 && root().findText('sd-index-item', 'Practice').allText().includes('2'));
    const pinned = root().find('sd-mat-pinned')[0];
    check('the pinned search and choices share one header, which names the stage he is at',
      pinned.find('sd-mat-search-input').length === 1
      && pinned.find('sd-chip-select-input').find((node) => node.getAttribute('aria-label') === 'Stage').children.map((node) => node.text).join('|')
        === 'All stages|1. Event spaces|2. Conditional probability and Bayes (you are here)|3. Practice and self-test');
    check('the lecture’s full plan controls stay one tab away', root().findText('los-filter-tab', 'Stages') !== null);

    row('Fixture lecture deck').find('sd-mrow-open')[0].fire('click');
    check('the whole row opens the material by the existing path', opened.length === 1 && opened[0].id === 'route-fx-deck');

    row('Fixture exercise sheet 4').find('sd-mrow-expand')[0].fire('click');
    await waitFor(() => root().find('sd-mrow-details').length === 1);
    const details = root().find('sd-mrow-details')[0];
    check('the chevron opens the details in place: rationale, pages, source, stages',
      details.allText().includes('Fixture exercise sheet 4: the full rationale.') && details.allText().includes('exercises/blatt-04.pdf')
      && details.allText().includes('SaD — fixture lecture slides (SoSe 2099)') && details.allText().includes('Required in stages 2–3'));
    check('the opened row offers the existing actions and no Rate without a stage',
      ['Open', 'Inspect the pages', 'Show in Library', 'Choose for this lecture'].every((label) => details.findText('los-btn', label) !== null)
      && !details.allText().includes('Rate'));
    const before = calls.envelopes.length;
    details.findText('los-btn', 'Choose for this lecture').fire('click');
    await waitFor(() => calls.envelopes.length > before);
    const choice = calls.envelope('unit.source-selection.set');
    check('Choose for this lecture is the same guarded source selection',
      choice?.payload?.source_id === 'source-fixture-slides'
      && choice?.payload?.locator === 'exercises/blatt-04.pdf'
      && !('route_id' in (choice?.payload ?? {})));

    const stageChip = root().find('sd-chip-select-input').find((node) => node.getAttribute('aria-label') === 'Stage');
    stageChip.value = '2'; stageChip.fire('change');
    await waitFor(() => !root().find('sd-mat-note')[0].classes.has('is-empty'));
    check('a stage filter shows that stage’s materials and says so',
      root().findText('sd-mat-count', '3 of 9') !== null
      && root().find('sd-mat-note')[0].allText().includes('What stage 3 uses: 1 required, 1 that helps, 1 kept for reference.'), root().find('sd-mat-note')[0].allText());
    row('ISLP fixture intuition').find('sd-mrow-expand')[0].fire('click');
    await waitFor(() => root().find('sd-mrow-details').some((node) => node.allText().includes('ISLP fixture intuition: the full rationale.')));
    check('against one stage, the opened row can rate that placement',
      root().find('sd-mrow-details').some((node) => node.find('los-overflow').length > 0 || node.allText().includes('Rate')));
    root().find('sd-mat-note')[0].findText('los-btn', 'Show all 9').fire('click');
    await waitFor(() => root().findText('sd-mat-count', '9 of 9') !== null);
    check('the note’s link clears the stage filter', root().findText('sd-mat-count', '9 of 9') !== null);

    // #27: stage filter combined with text, type, and location filters.
    browserDom(view.contentEl);
    const chip = (label) => root().find('sd-chip-select-input').find((node) => node.getAttribute('aria-label') === label);
    const searchBox = () => root().find('sd-mat-search-input')[0];
    const banner = () => root().find('sd-mat-note')[0];

    // Stage 1 + query matching only outside Stage 1 ("older" is in Stage 3, 0 in Stage 1).
    chip('Stage').value = '0'; chip('Stage').fire('change');
    searchBox().value = 'older'; searchBox().fire('input');
    await waitFor(() => root().findText('sd-mat-count', '0 of 9') !== null);
    check('#27 banner states 0 match in stage and offers both Clear stage filter (1 match) and Show all 9',
      banner().allText().includes('0 of ') && banner().allText().includes('match “older”')
      && banner().findText('los-btn', 'Clear stage filter (1 match)') !== null
      && banner().findText('los-btn', 'Show all 9') !== null, banner().allText());

    // Clear stage filter keeps the text search, reveals the 1 match outside Stage 1, and keeps focus on Stage.
    const clearStageBtn = banner().findText('los-btn', 'Clear stage filter (1 match)');
    clearStageBtn.focus();
    clearStageBtn.fire('click');
    await waitFor(() => root().findText('sd-mat-count', '1 of 9') !== null);
    check('#27 Clear stage filter keeps query, shows the match outside the stage, and returns focus to Stage',
      searchBox().value === 'older' && chip('Stage').value === ''
      && global.document.activeElement === chip('Stage'));

    // Combine Stage 1 + query + type + where: Show all 9 clears EVERY restriction and shows all 9.
    chip('Stage').value = '0'; chip('Stage').fire('change');
    chip('Type').value = 'slides'; chip('Type').fire('change');
    chip('Where').value = 'local'; chip('Where').fire('change');
    searchBox().value = 'older'; searchBox().fire('input');
    await waitFor(() => root().findText('sd-mat-count', '0 of 9') !== null);
    const showAllBtn = banner().findText('los-btn', 'Show all 9');
    showAllBtn.focus();
    showAllBtn.fire('click');
    await waitFor(() => root().findText('sd-mat-count', '9 of 9') !== null);
    check('#27 Show all 9 clears stage, query, type, and where filters and returns focus to Stage',
      chip('Stage').value === '' && chip('Type').value === '' && chip('Where').value === 'anywhere'
      && searchBox().value === '' && banner().classes.has('is-empty')
      && global.document.activeElement === chip('Stage'));

    // Single type filter + stage filter: Show all 9 resets both.
    chip('Stage').value = '2'; chip('Stage').fire('change');
    chip('Type').value = 'slides'; chip('Type').fire('change');
    await waitFor(() => banner().allText().includes('match these filters'));
    banner().findText('los-btn', 'Show all 9').fire('click');
    await waitFor(() => root().findText('sd-mat-count', '9 of 9') !== null);
    check('#27 stage + type filter resets cleanly via Show all 9', chip('Type').value === '' && chip('Stage').value === '');

    // Single where filter + stage filter: Show all 9 resets both.
    chip('Stage').value = '2'; chip('Stage').fire('change');
    chip('Where').value = 'web'; chip('Where').fire('change');
    await waitFor(() => banner().allText().includes('match these filters'));
    banner().findText('los-btn', 'Show all 9').fire('click');
    await waitFor(() => root().findText('sd-mat-count', '9 of 9') !== null);
    check('#27 stage + where filter resets cleanly via Show all 9', chip('Where').value === 'anywhere' && chip('Stage').value === '');

    const input = root().find('sd-mat-search-input')[0];
    input.value = 'older'; input.fire('input');
    await waitFor(() => root().findText('sd-mat-count', '1 of 9') !== null);
    const practice = root().find('sd-purpose').find((node) => node.getAttribute('data-purpose') === 'practice');
    check('a search narrows each group and folds the ones without a match, counted',
      root().findText('sd-mat-count', '1 of 9') !== null && practice.allText().includes('No match for “older”. Open the group to see all of them.')
      && practice.find('sd-mrow').length === 0);
    practice.find('sd-purpose-head')[0].fire('click');
    await waitFor(() => root().find('sd-purpose').find((node) => node.getAttribute('data-purpose') === 'practice').find('sd-mrow').length === 2);
    check('opening a group without a match shows all of it',
      root().find('sd-purpose').find((node) => node.getAttribute('data-purpose') === 'practice').find('sd-mrow').length === 2);
    check('nothing on the page writes to Core but the chosen action', calls.envelopes.length === before + 1);
    plugin.onunload();
  }

  heading('UI audit STG-02: notes a locator names');
  {
    const { namedNotes } = load('src/features/unit/named-notes.ts');
    const known = new Set(['note-aml-l02-mock-exam', 'note-aml-l03-mock-exam', 'note-aml-l05-mock-exam', 'note-aml-l11-mock-exam', 'unit-x']);
    const lookup = (id) => (known.has(id) ? { id, type: id.startsWith('note-') ? 'note' : 'unit', title: `Title of ${id}` } : null);
    const ids = (locator) => namedNotes(locator, lookup).map((note) => note.id).join();
    check('a declared range is walked by its one number and keeps only notes that exist',
      ids('note-aml-l02-mock-exam through note-aml-l11-mock-exam; unopened questions only')
        === 'note-aml-l02-mock-exam,note-aml-l03-mock-exam,note-aml-l05-mock-exam,note-aml-l11-mock-exam');
    check('a single id is named, and a record that is not a note is not',
      ids('see note-aml-l03-mock-exam and unit-x') === 'note-aml-l03-mock-exam');
    check('file names and numbers in prose are never read as notes',
      ids('exercise-slides/Übung 02–11.pdf and Bonusblatt 01–04') === '');
    check('a "range" whose ends differ in more than one number is not walked',
      ids('note-aml-l02-mock-exam through note-aml-l03-other') === 'note-aml-l02-mock-exam');
  }

  heading('UI audit MAT-01: an external PDF keeps its page on screen');
  {
    // The E10 deck: the stage names physical page 39, printed slide 41.
    const pagedDeck = (manifest) => {
      richLecture(manifest);
      const studyMap = manifest.study_maps.find((row) => row.unit_id === 'unit-fixture-sad-l04');
      const stage = studyMap.stages.find((row) => row.id === 'stage-fixture-conditioning');
      for (const row of stage.resources) row.is_entry = false;
      const deck = stage.resources.find((row) => row.route_id === 'route-fx-deck');
      // Core resolves a placement's own file, as it does for 1,903 live placements.
      Object.assign(deck, {
        locator: 'lecture-slides/VL 04.pdf, PDF p. 39 (slide 41)', is_entry: true,
        material_uri: 'material://source-fixture-slides/lecture-slides/VL 04.pdf',
        material_path: 'materials/fixture/lecture-slides/VL 04.pdf', material_exists: true,
      });
    };
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest: pagedDeck });
    const copied = [];
    const opened = [];
    plugin.copyText = (text) => { copied.push(text); };
    plugin.openResource = (record) => { opened.push(record); };
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const root = () => view.contentEl;
    root().find('sd-stop-start')[0].find('los-btn--cta')[0].fire('click');
    await waitFor(() => root().find('sd-start-card').length === 1);
    const card = root().find('sd-start-card')[0];
    const hint = card.find('los-page-hint')[0];
    check('the card names where the file opens: his PDF app, not Obsidian',
      card.findText('los-btn', 'Open PDF') !== null && card.allText().includes('In your PDF app'), card.allText());
    check('the page stays beside it, not in a toast that disappears',
      hint?.allText().includes('In your PDF app, go to physical page 39.')
      && hint.getAttribute('role') === 'note', hint?.allText());
    hint.findText('los-btn', 'Copy page 39').fire('click');
    check('the page number can be copied for the viewer’s Go to page field',
      copied.join() === '39' && hint.findText('los-btn', 'Copy page 39').getAttribute('aria-label') === 'Copy page number 39');
    card.findText('los-btn', 'Open PDF').fire('click');
    check('Open still hands the record to the one opener', opened.length === 1);
    plugin.onunload();
  }

  heading('Study Desk material disclosure semantics');
  {
    const unitId = 'unit-fixture-sad-l04';
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk' },
      patchManifest(manifest) {
        richLecture(manifest);
        manifest.records.find((record) => record.id === 'source-fixture-video').url = null;
        const map = manifest.module_source_maps.find((entry) => entry.module_id === 'module-fixture-m2');
        const route = map.sources.flatMap((source) => source.unit_routes ?? [])
          .find((entry) => entry.id === 'route-fx-unplaced');
        delete route.url;
      },
    });
    await plugin.nav.openUnit(unitId);
    const first = app.workspace.getLeavesOfType(VIEW.unit)[0];
    const second = app.workspace.getLeaf(true);
    await second.setViewState({ type: VIEW.unit, state: first.view.getState() });
    const firstRoot = browserDom(first.view.contentEl);
    const secondRoot = browserDom(second.view.contentEl);
    for (const root of [firstRoot, secondRoot]) root.findText('los-filter-tab', 'Materials').fire('click');

    const row = (root, title) => root.find('sd-mrow').find(
      (node) => node.find('sd-mrow-title')[0]?.allText() === title,
    );
    const missing = (root) => row(root, 'Fixture deep-dive video');
    const primary = (node) => node.find('sd-mrow-open')[0];
    const chevron = (node) => node.find('sd-mrow-expand')[0];
    const region = (node) => node.find('sd-mrow-details')[0];
    const expanded = (control) => control.getAttribute('aria-expanded');
    const controls = (control) => control.getAttribute('aria-controls');
    const validTarget = (root, node) => {
      const id = region(node)?.getAttribute('id');
      return Boolean(id && root.querySelector(`#${id}`) === region(node)
        && controls(chevron(node)) === id);
    };

    check('the native chevron is exposed with an accessible name and a decorative child',
      chevron(missing(firstRoot)).getAttribute('aria-hidden') === null
      && chevron(missing(firstRoot)).getAttribute('aria-label')?.startsWith('Show details:')
      && chevron(missing(firstRoot)).children[0]?.getAttribute('aria-hidden') === 'true');
    check('both controls on an unopened material disclosure expose collapsed state',
      primary(missing(firstRoot)).getAttribute('aria-label').startsWith('Details for')
      && expanded(primary(missing(firstRoot))) === 'false'
      && expanded(chevron(missing(firstRoot))) === 'false'
      && controls(primary(missing(firstRoot))) === null
      && controls(chevron(missing(firstRoot))) === null && !region(missing(firstRoot)));

    primary(missing(firstRoot)).fire('click');
    await waitFor(() => Boolean(region(missing(firstRoot))));
    const target = region(missing(firstRoot)).getAttribute('id');
    check('the primary toggle and chevron both reference the expanded region',
      expanded(primary(missing(firstRoot))) === 'true'
      && expanded(chevron(missing(firstRoot))) === 'true'
      && validTarget(firstRoot, missing(firstRoot))
      && controls(primary(missing(firstRoot))) === target);

    chevron(missing(secondRoot)).fire('click');
    await waitFor(() => Boolean(region(missing(secondRoot))));
    check('the same material in two panes gets distinct, valid disclosure targets',
      validTarget(firstRoot, missing(firstRoot)) && validTarget(secondRoot, missing(secondRoot))
      && target !== region(missing(secondRoot)).getAttribute('id'));
    first.view.render();
    check('redrawing the same pane preserves its disclosure target',
      validTarget(firstRoot, missing(firstRoot)) && controls(chevron(missing(firstRoot))) === target);

    const chevronBefore = chevron(missing(firstRoot));
    chevronBefore.focus();
    chevronBefore.fire('click');
    check('toggling a disclosure in place keeps the focused control itself (no redraw)',
      chevron(missing(firstRoot)) === chevronBefore && global.document.activeElement === chevronBefore
      && expanded(chevronBefore) === 'false' && !region(missing(firstRoot)));
    check('collapsing removes references to the removed region and keeps the other pane expanded',
      expanded(primary(missing(firstRoot))) === 'false'
      && expanded(chevron(missing(firstRoot))) === 'false'
      && controls(primary(missing(firstRoot))) === null
      && controls(chevron(missing(firstRoot))) === null
      && expanded(chevron(missing(secondRoot))) === 'true');

    const ordinary = () => row(firstRoot, 'Fixture lecture deck');
    chevron(ordinary()).fire('click');
    await waitFor(() => Boolean(region(ordinary())));
    check('an ordinary material opener has no disclosure attributes when its details are open',
      primary(ordinary()).getAttribute('aria-label').startsWith('Open')
      && expanded(primary(ordinary())) === null && controls(primary(ordinary())) === null
      && expanded(chevron(ordinary())) === 'true' && validTarget(firstRoot, ordinary()));
    plugin.onunload();
  }

  heading('Material disclosures synchronize across render locations within one stage');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    const unitId = 'unit-fixture-sad-l04';
    await plugin.nav.openUnit(unitId);
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const { renderMaterialRow } = load('src/designs/study-desk/material-row.ts');
    const { readUnitRecord } = load('src/features/unit/model.ts');
    const { materialsState, openInStage } = load('src/designs/study-desk/materials-state.ts');
    const root = browserDom(view.contentEl);
    const unit = readUnitRecord(plugin.store.get(unitId), unitId);
    const stageA = stage('stage-fixture-foundations', []);
    const stageB = stage('stage-fixture-conditioning', []);
    const material = mp.buildLectureMaterials({
      stages: [{ ...stageA, resources: [resource('Fixture shared material', null, 'read', 'helpful-now', { url: null })] }],
      options: [], routeOf: () => null, roleOf: () => null, sourceTypeOf: () => null,
    })[0];
    const state = materialsState(view.leaf, unitId);
    const render = (selectedStage) => renderMaterialRow(root.createDiv(), material, {
      view, unit, stage: selectedStage, stages: [stageA, stageB], expected: {},
      open: openInStage(state, selectedStage.id), refresh: () => view.render(),
    }, { compact: true });
    const [first, copy, otherStage] = [render(stageA), render(stageA), render(stageB)];
    const control = (row) => row.find('sd-mrow-expand')[0];
    const details = (row) => row.find('sd-mrow-details')[0];
    control(first).fire('click');
    check('same stage copies under different parents both expand with distinct IDs',
      [first, copy].every((row) => details(row)?.getAttribute('id')
        && control(row).getAttribute('aria-controls') === details(row).getAttribute('id'))
      && details(first)?.getAttribute('id') !== details(copy)?.getAttribute('id'));
    check('the same material in another stage stays collapsed',
      control(otherStage).getAttribute('aria-expanded') === 'false' && !details(otherStage));
    control(copy).fire('click');
    check('either same-stage copy can collapse both in place',
      [first, copy].every((row) => control(row).getAttribute('aria-expanded') === 'false' && !details(row)));
    plugin.onunload();
  }

  heading('Study Desk · relevance is independent of being able to open a resource');
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      richLecture(manifest);
      const map = manifest.study_maps.find((row) => row.unit_id === 'unit-fixture-sad-l04');
      const make = (label, url) => ({
        label, kind: 'practise', scope_triage: 'helpful-now', is_entry: false, locator: label, ...(url ? { url } : {}),
      });
      const missing = make('Unregistered practice');
      map.stages[0].resources = [missing, make('Available practice', 'https://example.org/practice')];
      map.stages[1].resources.push({ ...missing });
      map.stages[0].done_when = ['Do the remaining 1.'];
    } });
    try {
      await plugin.nav.openStage('unit-fixture-sad-l04', 'stage-fixture-foundations');
      const root = app.workspace.getLeavesOfType(VIEW.unit)[0].view.contentEl;
      const help = root.find('sd-stuck')[0];
      const shown = help?.find('sd-mrow') ?? [];
      check('a registered alternative leads and the stronger topic match stays visible',
        shown[0]?.allText().includes('Available alternative') && shown[0]?.allText().includes('Web link')
        && shown[1]?.allText().includes('Best topic match') && shown[1]?.allText().includes('No registered copy or link'),
        help?.allText().slice(0, 360) ?? root.allText().slice(0, 360));
      check('the ambiguous criterion is flagged without promoting optional exercises',
        root.allText().includes('without naming the remaining items') && calls.envelopes.length === 0);
    } finally { plugin.onunload(); }
  }

  heading('Study Desk · Compare returns keyboard focus to the visible stage menu');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    try {
      await plugin.nav.openStage('unit-fixture-sad-l04', 'stage-fixture-conditioning');
      const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
      const root = browserDom(view.contentEl);
      for (const exit of ['Close', 'Escape']) {
        const menu = root.find('sd-toolbar')[0].find('los-overflow')[0];
        menu.setAttr('open', '');
        const action = menu.findText('los-btn', 'Compare its materials');
        action.focus();
        action.fire('click');
        await frame();
        const dialog = stub.Modal.last.contentEl;
        check('Compare opens at the heading', global.document.activeElement?.getAttribute('id') === 'los-material-drawer-heading');
        if (exit === 'Close') dialog.findText('los-btn', 'Close').fire('click');
        else {
          view.render();
          dialog.fire('keydown', { key: 'Escape' });
        }
        check(exit + ' restores the current visible trigger even across a redraw',
          global.document.activeElement === root.find('sd-toolbar')[0].find('los-overflow-trigger')[0]);
      }
    } finally { plugin.onunload(); }
  }

  heading('Study Desk materials: one stage’s list, in the session and on the plan (D1)');
  {
    // Stage 2 also gets help of a second purpose, so the session has purpose tabs.
    const twoPurposes = (manifest) => {
      richLecture(manifest);
      const studyMap = manifest.study_maps.find((row) => row.unit_id === 'unit-fixture-sad-l04');
      studyMap.stages.find((row) => row.id === 'stage-fixture-conditioning').resources.push({
        route_id: 'route-fx-unplaced', source_id: 'source-fixture-video', label: 'Fixture deep-dive video', kind: 'watch',
        scope_triage: 'helpful-now', is_entry: false, locator: 'Lecture 9', angle: 'Fixture deep-dive video: why here.',
      });
    };
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest: twoPurposes });
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const root = () => view.contentEl;
    const folds = root().find('sd-stop-materials');
    const parts = (node) => node.find('sd-stage-part').map((part) => part.allText()).join(', ');
    check('each stage on the plan counts its materials once, triage first',
      folds[1].find('sd-stop-summary')[0].allText().trim() === '7 materials'
      && parts(folds[1]) === 'Required, Helps'
      && folds[1].find('sd-kept-copy')[0].allText() === 'Kept for reference Fixture exercise B3', `${folds[1].find('sd-stop-summary')[0].allText()} / ${folds[1].find('sd-kept-copy')[0].allText()}`);
    check('a stage’s list uses the one Material row, two lines and no stage dots',
      folds.every((node) => node.find('sd-mrow').length > 0 && node.find('sd-dots').length === 0 && node.find('sd-material-row').length === 0));
    const before = calls.envelopes.length;

    root().find('sd-stop-start')[0].find('los-btn--cta')[0].fire('click');
    await waitFor(() => root().find('sd-book-spread').length === 1);
    root().find('sd-strip-tab')[1].fire('click');
    await waitFor(() => root().find('sd-page-left')[0]?.allText().includes('If you get stuck'));
    const left = () => root().find('sd-page-left')[0];
    // The rows a learner sees open: everything but the folded kept-for-reference line.
    const titles = () => {
      const kept = new Set(left().find('sd-kept').flatMap((fold) => fold.find('sd-mrow-title')));
      return left().find('sd-mrow-title').filter((node) => !kept.has(node)).map((node) => node.allText());
    };
    check('the session puts what the stage requires first, then what helps',
      left().allText().indexOf('Also required') > -1
      && left().allText().indexOf('Also required') < left().allText().indexOf('If you get stuck'), left().allText());
    const tabs = () => left().find('los-filter-tab').map((node) => `${node.allText()}${node.classes.has('is-active') ? '*' : ''}`);
    check('If you get stuck is split by what each material is for, in study order',
      tabs().join() === 'Intuition*,Going deeper', tabs().join());
    check('the first purpose shows its materials and hides the others',
      titles().includes('ISLP fixture intuition') && !titles().includes('Fixture deep-dive video'));
    left().findText('los-filter-tab', 'Going deeper').fire('click');
    await waitFor(() => tabs().join() === 'Intuition,Going deeper*');
    check('another tab shows its own materials, and the choice holds',
      titles().includes('Fixture deep-dive video') && !titles().includes('ISLP fixture intuition'));
    check('what the stage keeps for reference waits in one folded line',
      left().find('sd-kept-copy')[0].allText() === 'Kept for reference Fixture exercise B3');
    check('session rows are compact: no stage dots', left().find('sd-dots').length === 0);
    const deep = left().find('sd-mrow').find((node) => node.allText().includes('Fixture deep-dive video'));
    deep.find('sd-mrow-expand')[0].fire('click');
    await waitFor(() => left().find('sd-mrow-details').length === 1);
    const details = left().find('sd-mrow-details')[0];
    check('an opened row in the session can rate this stage’s placement, and keeps its why',
      (details.find('los-overflow').length > 0 || details.allText().includes('Rate'))
      && details.allText().includes('Fixture deep-dive video: why here.') && details.allText().includes('Fixture deep-dive video: the full rationale.'),
      details.allText().slice(0, 240));
    check('browsing a stage writes nothing to Core', calls.envelopes.length === before);
    plugin.onunload();
  }

  heading('M1 rendered multi-placement stage row: independent open, inspect, and rate actions');
  {
    const multiInOneStage = (manifest) => {
      richLecture(manifest);
      const studyMap = manifest.study_maps.find((row) => row.unit_id === 'unit-fixture-sad-l04');
      const targetStage = studyMap.stages.find((row) => row.id === 'stage-fixture-foundations');
      // Replace deck placement with TWO distinct placements in the SAME stage (12–18 and 23–24).
      targetStage.resources = targetStage.resources.filter((r) => r.route_id !== 'route-fx-deck');
      const local = {
        material_uri: 'material://source-fixture-slides/lecture-slides/VL 04.pdf',
        material_path: 'materials/fixture/lecture-slides/VL 04.pdf',
        material_exists: true,
      };
      targetStage.resources.push(
        {
          id: 'res-deck-bound',
          route_id: 'route-fx-deck',
          source_id: 'source-fixture-slides',
          label: 'Fixture lecture deck',
          kind: 'read',
          scope_triage: 'required-now',
          locator: 'lecture-slides/VL 04.pdf, pp. 12–18',
          angle: 'Prove the bound',
          angle_detail: 'Work every inequality in Theorem 3.',
          is_entry: false,
          ...local,
        },
        {
          id: 'res-deck-appendix',
          route_id: 'route-fx-deck',
          source_id: 'source-fixture-slides',
          label: 'Fixture lecture deck',
          kind: 'read',
          scope_triage: 'required-now',
          locator: 'lecture-slides/VL 04.pdf, pp. 23–24',
          angle: 'Check the appendix',
          angle_detail: 'Verify the edge-case proof in Appendix B.',
          is_entry: false,
          ...local,
        },
      );
    };
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest: multiInOneStage });
    const opened = [];
    const spanCalls = [];
    plugin.openResource = (record) => { opened.push(record); };
    plugin.gateway.materialSpan = async (unitId, routeId, opts) => {
      spanCalls.push({ unitId, routeId, ...opts });
      return {
        contract: 'material-span',
        unit_id: unitId,
        route_id: routeId,
        locator: opts?.resourceIndex === 2 ? 'pp. 23–24' : 'pp. 12–18',
        pages: [],
      };
    };
    try {
      await plugin.nav.openUnit('unit-fixture-sad-l04');
      const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
      const root = () => view.contentEl;
      root().findText('los-filter-tab', 'Materials').fire('click');
      const stageChip = root().find('sd-chip-select-input').find((n) => n.getAttribute('aria-label') === 'Stage');
      stageChip.value = '0';
      stageChip.fire('change');
      await waitFor(() => root().find('sd-mrow-assignments').length === 1);

      const deckRows = root().find('sd-mrow').filter((n) => n.getAttribute('data-material-key') === 'route-fx-deck');
      check('M1: keeps ONE canonical material row for the shared PDF in Stage 1', deckRows.length === 1);
      const deckRow = deckRows[0];
      const subRows = deckRow.find('sd-mrow-assignment');
      check('M1: exposes BOTH assignments with their distinct locators and rationales right on the row',
        subRows.length === 2
        && subRows[0].allText().includes('pp. 12–18') && subRows[0].allText().includes('Prove the bound')
        && subRows[1].allText().includes('pp. 23–24') && subRows[1].allText().includes('Check the appendix'),
        subRows.map((s) => s.allText()).join(' | '));

      // Independent Open buttons open their exact respective placement records!
      subRows[0].find('sd-mrow-assignment-open')[0].fire('click');
      subRows[1].find('sd-mrow-assignment-open')[0].fire('click');
      check('M1: each assignment Open button hands its own exact placement record to openResource',
        opened.length === 2
        && opened[0].locator === 'lecture-slides/VL 04.pdf, pp. 12–18'
        && opened[1].locator === 'lecture-slides/VL 04.pdf, pp. 23–24',
        JSON.stringify(opened.map((o) => o.locator)));

      // Expand details: TWO assignment cards with distinct angle_detail, distinct resourceIndex inspection, and distinct Rate menus!
      deckRow.find('sd-mrow-expand')[0].fire('click');
      await waitFor(() => deckRow.find('sd-mrow-assignment-card').length === 2);
      const cards = deckRow.find('sd-mrow-assignment-card');
      const idx0 = Number(cards[0].getAttribute('data-resource-index'));
      const idx1 = Number(cards[1].getAttribute('data-resource-index'));
      check('M1: expanded Details shows both assignment cards with distinct angle_detail and distinct resourceIndex',
        cards[0].allText().includes('Work every inequality in Theorem 3.')
        && cards[1].allText().includes('Verify the edge-case proof in Appendix B.')
        && Number.isInteger(idx0) && Number.isInteger(idx1) && idx0 !== idx1,
        `idx0=${idx0} idx1=${idx1}`);

      // Inspect buttons pass distinct resourceIndex to Core!
      cards[0].findText('los-btn', 'Inspect the pages').fire('click');
      await waitFor(() => spanCalls.length === 1);
      const cardsAfterFirst = root().find('sd-mrow').find((n) => n.getAttribute('data-material-key') === 'route-fx-deck')
        .find('sd-mrow-assignment-card');
      cardsAfterFirst[1].findText('los-btn', 'Inspect the pages').fire('click');
      await waitFor(() => spanCalls.length === 2);
      check('M1: Inspect the pages on Assignment 1 vs 2 requests distinct resourceIndex values',
        spanCalls.some((c) => c.stageId === 'stage-fixture-foundations' && c.resourceIndex === idx0)
        && spanCalls.some((c) => c.stageId === 'stage-fixture-foundations' && c.resourceIndex === idx1),
        JSON.stringify(spanCalls));

      // Each assignment card carries its own Rate overflow menu bound to THAT placement's resource id!
      const cardsAfterInspect = root().find('sd-mrow').find((n) => n.getAttribute('data-material-key') === 'route-fx-deck')
        .find('sd-mrow-assignment-card');
      const menu0 = cardsAfterInspect[0].find('los-overflow-trigger')[0] ?? cardsAfterInspect[0].find('los-overflow')[0];
      const menu1 = cardsAfterInspect[1].find('los-overflow-trigger')[0] ?? cardsAfterInspect[1].find('los-overflow')[0];
      check('M1: each assignment card exposes its own independent Rate menu',
        Boolean(menu0) && Boolean(menu1) && menu0 !== menu1);
      const beforeRate = calls.envelopes.length;
      cardsAfterInspect[1].findText('los-btn', 'Helpful').fire('click');
      await waitFor(() => calls.envelopes.length > beforeRate);
      const feedbackEnv = calls.envelopes.at(-1);
      check('M1: rating Assignment 2 submits feedback with Assignment 2 resource id (not Assignment 1)',
        feedbackEnv?.payload?.resource_id === 'res-deck-appendix',
        JSON.stringify(feedbackEnv?.payload));
    } finally {
      plugin.onunload();
    }
  }
};

module.exports.richLecture = richLecture;
