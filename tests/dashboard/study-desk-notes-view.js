'use strict';

/* Phase D (D9), refined 2026-12-26: the Notes page. His own notes first, page notes
 * grouped by the document they record (never by a title prefix), a search that also
 * finds notes by their concepts, and details that open under their row. Then the
 * three pure helpers: what a note is called, which notes form a set, and the order
 * a map draws. */

const { boot, VIEW, check, heading, waitFor, tick } = require('./support');
const path = require('node:path');
const { browserDom } = require('./browser-dom');
const { createSourceModuleLoader } = require('../source-module-loader');

function patchNotesFixture(manifest) {
  const baseNote = manifest.records.find((r) => r.id === 'note-fixture-probability');
  const baseConcept = manifest.records.find((r) => r.id === 'concept-bayes');
  const addNote = (id, title, extra) => {
    const rec = {
      ...baseNote,
      id,
      title,
      path: `knowledge/notes/mathematics/${id}.md`,
      domain: 'mathematics',
      domain_bucket: 'mathematics',
      authorship: extra.authorship !== undefined ? extra.authorship : 'operator-drafted',
      role: extra.role ?? 'reference',
      state: extra.state ?? 'rough',
      summary: extra.summary ?? '',
      concepts: extra.concepts ?? [],
      sources: extra.sources ?? [],
      contexts: extra.contexts ?? [],
      material_analysis: extra.material_analysis ?? null,
    };
    manifest.records.push(rec);
    manifest.counts.notes += 1;
  };

  // Add Riemann integral concept with German alias for concept-matched search test.
  manifest.records.push({
    ...baseConcept,
    id: 'concept-riemann-integral',
    title: 'Riemann integral',
    aliases: ['Riemannsches Integral', 'Darboux integral'],
    topics: ['topic-probability'],
  });
  manifest.counts.concepts += 1;

  // Working notes (`user`), mixed synthesis/crosswalk linked to Riemann integral.
  addNote('note-phased-user-working', 'Hypothesis testing — handwritten working notes', {
    authorship: 'user',
    role: 'synthesis',
    summary: 'Eleven pages working through p-values, Chebyshev concentration, Z-test vs t-test, and Type-I/II errors.',
    concepts: ['concept-bayes'],
  });
  manifest.records.find((r) => r.id === 'note-phased-user-working').path =
    'knowledge/notes/mathematics/note-fixture-probability.md';
  addNote('note-phased-an-crosswalk', 'Analysis (AN) — Source Crosswalk', {
    authorship: 'mixed',
    role: 'crosswalk',
    summary: 'Keyed to the lecture skript as the exam-defining reference.',
    concepts: ['concept-riemann-integral'],
  });
  addNote('note-phased-an-spine', 'HU Analysis — Theorem and Proof Spine', {
    authorship: 'operator-drafted',
    role: 'synthesis',
    summary: 'Bottom-up theorem and proof dependency spine.',
    concepts: ['concept-riemann-integral'],
  });

  // Course A L06 fragments (3 fragments sharing source-fixture-book + 06_random_variables.pdf).
  const maA = (start, end) => ({
    resolution: 'resolved',
    source_id: 'source-fixture-book',
    material: 'math/course-a/06_random_variables.pdf',
    inspected_range: { start, end },
    recorded_source_digest: 'a'.repeat(64),
    frozen_input_sha256: 'b'.repeat(64),
    frozen_input_bytes: 200,
  });
  addNote('note-phased-l06-a1', 'L06 pp. 5–8 — Random variables and discrete variables', {
    material_analysis: maA(5, 8),
  });
  addNote('note-phased-l06-chebyshev', 'L06 pp. 44–50 — Chebyshev: motivation, inequality, examples', {
    material_analysis: maA(44, 50),
  });
  addNote('note-phased-l06-a3', 'L06 pp. 52–60 — Sample mean and law of large numbers', {
    material_analysis: maA(52, 60),
  });

  // Course B L06 fragments (2 fragments with DIFFERENT source_id & material — must NEVER merge with Course A!).
  const maB = (start, end) => ({
    resolution: 'resolved',
    source_id: 'source-fixture-islp',
    material: 'math/course-b/06_linear_models.pdf',
    inspected_range: { start, end },
    recorded_source_digest: 'c'.repeat(64),
    frozen_input_sha256: 'd'.repeat(64),
    frozen_input_bytes: 200,
  });
  addNote('note-phased-l06-b1', 'L06 pp. 1–10 — Linear models setup', {
    material_analysis: maB(1, 10),
  });
  addNote('note-phased-l06-b2', 'L06 pp. 11–20 — Ridge and lasso', {
    material_analysis: maB(11, 20),
  });

  // Title-prefix L06 note with NO material_analysis — must NEVER be grouped by title prefix!
  addNote('note-phased-l06-prefix-only', 'L06 — Personal summary without document analysis', {
    authorship: 'mixed',
    role: 'reference',
    material_analysis: null,
  });

  // Single fragment for its own document — must stay standalone (not a 1-item group).
  addNote('note-phased-single-frag', 'L05 pp. 28–30 — Counting becomes probability', {
    material_analysis: {
      resolution: 'resolved',
      source_id: 'source-fixture-book',
      material: 'math/course-a/05_combinatorics.pdf',
      inspected_range: { start: 28, end: 30 },
      recorded_source_digest: 'e'.repeat(64),
      frozen_input_sha256: 'f'.repeat(64),
      frozen_input_bytes: 150,
    },
  });
}

module.exports = async function run() {
  heading('Phase D (D9): Study Desk writing-first Notes & shelves, safe grouping, and concept search');
  const { app, plugin, calls } = await boot({
    settings: { uiDesign: 'study-desk', pinHome: false },
    patchManifest: patchNotesFixture,
  });

  try {
    await plugin.nav.openAtlas({ lens: 'domains' });
    const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0]?.view;
    const leaf = () => app.workspace.getLeavesOfType(VIEW.atlas)[0];
    const root = () => browserDom(view().contentEl);
    const groups = () => root().find('sd-notes-group');
    const noteRow = (id) => root().find('sd-note-row').find((r) => r.getAttribute('data-note-id') === id);
    const selectNote = (id) => root().find('sd-note-more').find((b) => b.getAttribute('data-los-tab') === id);
    const choice = (label) => root().find('sd-chip-select-input').find((s) => s.getAttribute('aria-label') === label);
    const beforeWrites = calls.envelopes.length;

    // 1. "My working notes" section leads by default without hiding mixed/operator notes.
    const sections = root().find('sd-notes-section');
    const place = (cls) => sections.findIndex((section) => section.classes.has(cls));
    check('the notes he wrote himself come first, then page notes, then the rest',
      place('sd-notes-working-section') === 0
      && place('sd-notes-fragments-section') === 1 && place('sd-notes-other-section') === 2
      && sections[0].allText().includes('Your own')
      && sections[0].find('sd-mrow-title').some((title) => title.allText() === 'Hypothesis testing')
      && sections[0].allText().includes('handwritten working notes'));

    check('mixed, operator-draft, and prefix-only notes stay visible under All (nothing hidden)',
      Boolean(noteRow('note-phased-an-crosswalk'))
      && Boolean(noteRow('note-phased-an-spine'))
      && Boolean(noteRow('note-phased-l06-prefix-only'))
      && Boolean(noteRow('note-phased-single-frag')));

    // 2. Safe lecture fragment grouping: Course A L06 (3) and Course B L06 (2) stay separate; collapsed initially.
    const initialGroups = groups();
    check('two separate L06 courses form two independent collapsed groups (never merged by L06 prefix)',
      initialGroups.length === 2
      && initialGroups.some((g) => g.getAttribute('data-fragment-count') === '3' && g.allText().includes('pages 5 to 60'))
      && initialGroups.some((g) => g.getAttribute('data-fragment-count') === '2' && g.allText().includes('pages 1 to 20'))
      && initialGroups.every((g) => !g.classes.has('is-open'))
      && !noteRow('note-phased-l06-chebyshev'));

    // Expand Course A L06 group -> reveals 3 fragments in page order, keeps header focus, persists across Back.
    const groupA = () => groups().find((g) => g.getAttribute('data-fragment-count') === '3');
    const headA = groupA().find('sd-notes-group-head')[0];
    headA.focus();
    headA.fire('click');
    await tick();
    const aChildIds = groupA().find('sd-note-row').map((r) => r.getAttribute('data-note-id'));
    check('expanding L06 group reveals fragments in numeric page order and retains focus on group header',
      groupA().classes.has('is-open')
      && aChildIds.join(',') === 'note-phased-l06-a1,note-phased-l06-chebyshev,note-phased-l06-a3'
      && global.document.activeElement?.getAttribute('data-los-focus-key') === headA.getAttribute('data-los-focus-key'),
      JSON.stringify(aChildIds));

    // Open a linked concept and press Back -> opened fragment group stays open!
    selectNote('note-phased-an-crosswalk').fire('click');
    await tick();
    root().find('sd-note-concept')[0].fire('click');
    await waitFor(() => view().getState().concept === 'concept-riemann-integral');
    await plugin.router.movePaneHistory(leaf(), 'back');
    await waitFor(() => view().getState().lens === 'domains');
    check('Back from concept restores the opened fragment group and selected note',
      groupA()?.classes.has('is-open') === true
      && view().domains.selectedNote === 'note-phased-an-crosswalk');

    // Collapse group A again, then search "Chebyshev" -> auto-expands and reveals matching child fragment!
    groupA().find('sd-notes-group-head')[0].fire('click');
    await tick();
    check('collapsing group hides its children again', !noteRow('note-phased-l06-chebyshev'));

    const search = root().find('sd-notes-find')[0];
    search.value = 'Chebyshev';
    search.fire('input');
    await tick();
    const chebOrderedIds = root().find('sd-note-row').map((r) => r.getAttribute('data-note-id'));
    check('N1: searching "Chebyshev" auto-reveals the title-matching L06 fragment BEFORE a user note matching only in summary metadata',
      Boolean(noteRow('note-phased-l06-chebyshev'))
      && groups().length === 1
      && groups()[0].classes.has('is-open')
      && !noteRow('note-phased-l06-b1')
      && chebOrderedIds[0] === 'note-phased-l06-chebyshev'
      && chebOrderedIds.includes('note-phased-user-working'),
      JSON.stringify(chebOrderedIds));

    // 3. Concept-matched note search: "Riemann" and German alias "Riemannsches".
    search.value = 'Riemann';
    search.fire('input');
    await tick();
    const riemannIds = root().find('sd-note-row').map((r) => r.getAttribute('data-note-id')).sort();
    check('searching "Riemann" matches both concept-linked notes and says they are linked to Riemann integral',
      riemannIds.join(',') === 'note-phased-an-crosswalk,note-phased-an-spine'
      && root().find('sd-notes-match-reason').length === 2
      && root().find('sd-notes-match-reason').every((el) => el.allText() === 'Linked to Riemann integral'),
      JSON.stringify(riemannIds));

    search.value = 'Riemannsches';
    search.fire('input');
    await tick();
    check('searching concept alias "Riemannsches" also finds both linked notes',
      root().find('sd-note-row').length === 2
      && root().find('sd-notes-match-reason').every((el) => el.allText() === 'Linked to Riemann integral'));

    // Clear search, then ask for his own notes only.
    search.value = '';
    search.fire('input');
    await tick();
    choice('Written by').value = 'user'; choice('Written by').fire('change');
    await tick();
    check('“By you” filters to user-authored working notes only',
      view().domains.authorship === 'user'
      && Boolean(noteRow('note-phased-user-working'))
      && !noteRow('note-phased-an-crosswalk')
      && !noteRow('note-phased-an-spine'));

    choice('Written by').value = ''; choice('Written by').fire('change');
    await tick();
    check('“By anyone” restores all notes including mixed and operator drafts',
      view().domains.authorship === null && Boolean(noteRow('note-phased-an-crosswalk')));

    // 4. The details open under their own row: what it says, who wrote it, then where it comes from (closed).
    selectNote('note-phased-user-working').fire('click');
    await tick();
    const panel = root().find('sd-note-details')[0];
    const origin = panel.find('sd-note-origin')[0];
    const words = panel.allText();
    check('a note opens under its row with its summary, its facts and a way in, while its origin starts closed',
      noteRow('note-phased-user-working').contains(panel)
      && words.includes('Eleven pages working through p-values')
      && words.includes('Written by You') && words.includes('Kind Synthesis') && words.includes('State Rough')
      && panel.find('sd-note-open')[0]?.allText() === 'Open the note'
      && Boolean(origin) && origin.open === false
      && origin.allText().includes('Hypothesis testing — handwritten working notes')
      && origin.allText().includes('note-phased-user-working')
      && origin.allText().includes('knowledge/notes/mathematics/note-fixture-probability.md'), words.slice(0, 260));

    selectNote('note-phased-an-crosswalk').fire('click');
    await tick();
    check('each row says whether its note is open, and closing one leaves the other',
      selectNote('note-phased-an-crosswalk').getAttribute('aria-expanded') === 'false'
      && selectNote('note-phased-user-working').getAttribute('aria-expanded') === 'true'
      && root().find('sd-note-details').length === 1, String(root().find('sd-note-details').length));

    panel.find('sd-note-open')[0].fire('click');
    await tick();
    check('“Open the note” opens the authored markdown note via vault adapter',
      app.workspace.opened.includes('knowledge/notes/mathematics/note-fixture-probability.md'));
    const { openRecord } = plugin.nav;
    const asked = [];
    plugin.nav.openRecord = (record) => { asked.push(record.id); };
    noteRow('note-phased-an-crosswalk').find('sd-notes-row-open')[0].fire('click');
    plugin.nav.openRecord = openRecord;
    check('the row itself opens its note', asked.join() === 'note-phased-an-crosswalk', asked.join());

    check('browsing, grouping, searching, and opening notes writes nothing to Core',
      calls.envelopes.length === beforeWrites);
  } finally {
    plugin.onunload();
  }
  helpersKeepToWhatIsRecorded();
};

function helpersKeepToWhatIsRecorded() {
  const load = createSourceModuleLoader(path.resolve(__dirname, '../..'));
  heading('What a note is called, and which notes form a set');
  const { noteWords } = load('src/features/atlas/note-words.ts');
  const { noteSets } = load('src/features/atlas/note-sets.ts');
  const words = (title) => { const { name, under } = noteWords({ id: 'note-x', title }); return `${name} | ${under}`; };
  check('the subject of a note comes first, its kind and place go under it',
    words('AML L09 — Exercise Bank (Backpropagation, Training)') === 'Backpropagation, Training | Exercise bank, AML, Lecture 9'
    && words('Algo 2 T01 — Reference: Sorting') === 'Sorting | Reference, Algo 2, Topic 1',
    words('AML L09 — Exercise Bank (Backpropagation, Training)'));
  check('a title without that pattern keeps its own words',
    words('Hypothesis testing — handwritten working notes') === 'Hypothesis testing | handwritten working notes'
    && words('Why sorting is hard').startsWith('Why sorting is hard |'));

  const hit = (id, title) => ({ note: { id, title } });
  const sets = (hits, taught = new Map()) => {
    const { courses, rest } = noteSets(hits, taught);
    return `${courses.map((course) => `${course.name}: ${course.sets.map((set) => `${set.name} (${[...set.parts.keys()].join(', ')})`).join('; ')}`).join(' / ')} | ${rest.map(({ note }) => note.id).join()}`;
  };
  check('notes with the same course and the same place form one set, under the shortest name',
    sets([hit('a', 'Algo 2 T01 — Reference: Sorting'), hit('b', 'Algo 2 T01 — Exercise Bank: Sorting and searching')])
      === 'Algo 2: Sorting (reference, exercises) | ',
    sets([hit('a', 'Algo 2 T01 — Reference: Sorting'), hit('b', 'Algo 2 T01 — Exercise Bank: Sorting and searching')]));
  check('a bare lecture number joins nothing, and one title alone is no set',
    sets([hit('a', 'L06 — Reference: Bias'), hit('b', 'L06 — Exercise Bank: Heaps'), hit('c', 'Algo 2 T02 — Reference: Graphs')]) === ' | a,b,c');
  check('a note its lecture names as its own is a set even alone',
    sets([hit('a', 'Anything')], new Map([['a', { key: 'unit-1', part: 'reference', course: 'AML', number: '1', name: 'Introduction', order: 1 }]]))
      === 'AML: Introduction (reference) | ');

  heading('The order a map draws');
  const { arrangeOrder } = load('src/designs/study-desk/order-layout.ts');
  const arrange = (...links) => arrangeOrder(links.map(([from, to]) => ({ from, to })), (id) => id);
  const columnOf = (group, id) => group.columns.findIndex((column) => JSON.stringify(column).includes(`"${id}"`));
  const [large, small, ...more] = arrange(['x', 'y'], ['b', 'c'], ['a', 'b'], ['a', 'c']);
  check('separate groups stay apart, the largest first, and every need stands before what needs it',
    more.length === 0 && columnOf(large, 'a') === 0 && columnOf(large, 'a') < columnOf(large, 'b') && columnOf(large, 'b') < columnOf(large, 'c')
    && columnOf(small, 'x') < columnOf(small, 'y'), JSON.stringify(large).slice(0, 300));
  const again = arrange(['a', 'c'], ['a', 'b'], ['b', 'c'], ['x', 'y']);
  check('the same links in another sequence give the same drawing', JSON.stringify(again) === JSON.stringify([large, small]));
}
