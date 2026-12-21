'use strict';

/* Phase D (D9): Study Desk writing-first Notes & shelves — My working notes first,
 * Mine shortcut, safe explicit-ID lecture fragment grouping (never filename prefix),
 * auto-reveal on search, concept-matched search (`Matched via <Concept>`), and
 * writing-first preview with collapsed Details. */

const { boot, VIEW, check, heading, waitFor, tick } = require('./support');
const { browserDom } = require('./browser-dom');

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
    const noteRow = (id) => root().find('los-domain-note-row').find((r) => r.getAttribute('data-note-id') === id);
    const selectNote = (id) => root().find('los-domain-select-note').find((b) => b.getAttribute('data-los-tab') === id);
    const beforeWrites = calls.envelopes.length;

    // 1. "My working notes" section leads by default without hiding mixed/operator notes.
    const sections = root().find('sd-notes-section');
    check('My working notes section renders first with user notes',
      sections.length === 3
      && sections[0].classes.has('sd-notes-working-section')
      && sections[0].allText().includes('My working notes')
      && sections[0].allText().includes('Hypothesis testing — handwritten working notes'));

    check('mixed, operator-draft, and prefix-only notes stay visible under All (nothing hidden)',
      Boolean(noteRow('note-phased-an-crosswalk'))
      && Boolean(noteRow('note-phased-an-spine'))
      && Boolean(noteRow('note-phased-l06-prefix-only'))
      && Boolean(noteRow('note-phased-single-frag')));

    // 2. Safe lecture fragment grouping: Course A L06 (3) and Course B L06 (2) stay separate; collapsed initially.
    const initialGroups = groups();
    check('two separate L06 courses form two independent collapsed groups (never merged by L06 prefix)',
      initialGroups.length === 2
      && initialGroups.some((g) => g.getAttribute('data-fragment-count') === '3' && g.allText().includes('pp. 5–60'))
      && initialGroups.some((g) => g.getAttribute('data-fragment-count') === '2' && g.allText().includes('pp. 1–20'))
      && initialGroups.every((g) => !g.classes.has('is-open'))
      && !noteRow('note-phased-l06-chebyshev'));

    // Expand Course A L06 group -> reveals 3 fragments in page order, keeps header focus, persists across Back.
    const groupA = () => groups().find((g) => g.getAttribute('data-fragment-count') === '3');
    const headA = groupA().find('sd-notes-group-head')[0];
    headA.focus();
    headA.fire('click');
    await tick();
    const aChildIds = groupA().find('los-domain-note-row').map((r) => r.getAttribute('data-note-id'));
    check('expanding L06 group reveals fragments in numeric page order and retains focus on group header',
      groupA().classes.has('is-open')
      && aChildIds.join(',') === 'note-phased-l06-a1,note-phased-l06-chebyshev,note-phased-l06-a3'
      && global.document.activeElement?.getAttribute('data-los-focus-key') === headA.getAttribute('data-los-focus-key'),
      JSON.stringify(aChildIds));

    // Open a linked concept and press Back -> opened fragment group stays open!
    selectNote('note-phased-an-crosswalk').fire('click');
    await tick();
    root().find('los-domain-open-concept')[0].fire('click');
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

    const search = root().find('los-domain-search')[0];
    search.value = 'Chebyshev';
    search.fire('input');
    await tick();
    const chebOrderedIds = root().find('los-domain-note-row').map((r) => r.getAttribute('data-note-id'));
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
    const riemannIds = root().find('los-domain-note-row').map((r) => r.getAttribute('data-note-id')).sort();
    check('searching "Riemann" matches both concept-linked notes and shows Matched via Riemann integral',
      riemannIds.join(',') === 'note-phased-an-crosswalk,note-phased-an-spine'
      && root().find('sd-notes-match-reason').length === 2
      && root().find('sd-notes-match-reason').every((el) => el.allText() === 'Matched via Riemann integral'),
      JSON.stringify(riemannIds));

    search.value = 'Riemannsches';
    search.fire('input');
    await tick();
    check('searching concept alias "Riemannsches" also finds both linked notes via Riemann integral',
      root().find('los-domain-note-row').length === 2
      && root().find('sd-notes-match-reason').every((el) => el.allText() === 'Matched via Riemann integral'));

    // Clear search and test Mine quick shortcut.
    search.value = '';
    search.fire('input');
    await tick();
    root().find('sd-notes-mine-pill')[0].fire('click');
    await tick();
    check('Mine quick shortcut filters to user-authored working notes only',
      view().domains.authorship === 'user'
      && Boolean(noteRow('note-phased-user-working'))
      && !noteRow('note-phased-an-crosswalk')
      && !noteRow('note-phased-an-spine'));

    root().find('sd-notes-mine-pill')[0].fire('click');
    await tick();
    check('toggling Mine off restores all notes including mixed and operator drafts',
      view().domains.authorship === null && Boolean(noteRow('note-phased-an-crosswalk')));

    // 4. Writing-first preview: title, 1-line status, Open in Obsidian, excerpt BEFORE collapsed Details.
    selectNote('note-phased-user-working').fire('click');
    await tick();
    const preview = root().find('los-domain-inspector')[0];
    const details = preview.find('los-domain-note-provenance')[0];
    const previewText = preview.allText();
    check('writing-first preview leads with title, status, Open in Obsidian, and excerpt while Details starts closed',
      previewText.includes('Hypothesis testing — handwritten working notes')
      && previewText.includes('My note · Synthesis · rough')
      && previewText.includes('Eleven pages working through p-values')
      && preview.find('los-domain-open-note')[0]?.allText() === 'Open in Obsidian'
      && Boolean(details) && details.open === false
      && details.allText().includes('note-phased-user-working')
      && details.allText().includes('knowledge/notes/mathematics/note-fixture-probability.md'));

    check('selected row shows Previewing affordance without duplicate Open note; unselected row has Open note',
      noteRow('note-phased-user-working').allText().includes('Previewing')
      && noteRow('note-phased-user-working').find('los-domain-row-open').length === 0
      && noteRow('note-phased-an-crosswalk').find('los-domain-row-open')[0]?.allText() === 'Open note');

    preview.find('los-domain-open-note')[0].fire('click');
    await tick();
    check('Open in Obsidian opens the authored markdown note via vault adapter',
      app.workspace.opened.includes('knowledge/notes/mathematics/note-fixture-probability.md'));

    check('browsing, grouping, searching, and previewing Notes & shelves writes nothing to Core',
      calls.envelopes.length === beforeWrites);
  } finally {
    plugin.onunload();
  }
};
