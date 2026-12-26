'use strict';

/* Issues #31 and #32: the Study Desk Back arrow skipped the Atlas place that
 * opened a record (a filtered note, an alias search) and lost the Source
 * shelves tab and the selected shelf. Back must return to that exact place:
 * route plus the working state on screen (query, domain, tab, shelf, note). */

const { boot, VIEW, check, heading, waitFor } = require('./support');
const { browserDom } = require('./browser-dom');

const choose = (root, key) => root.find('los-domain-choice').find((row) => row.getAttribute('data-los-tab') === key);
const selectNote = (root, id) => root.find('sd-note-more').find((row) => row.getAttribute('data-los-tab') === id);
function collection(root, value) {
  root.find('los-filter-tabs').find((group) => group.getAttribute('aria-label') === 'Domain content')
    .children.find((row) => row.getAttribute('data-los-tab') === value).fire('click');
}

module.exports = async function run() {
  heading('#31 #32 Study Desk Back returns to the exact Atlas place that opened a record');
  const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false } });
  try {
    const leaf = () => app.workspace.getLeavesOfType(VIEW.atlas)[0]
      ?? app.workspace.getLeavesOfType(VIEW.library)[0];
    const atlas = () => app.workspace.getLeavesOfType(VIEW.atlas)[0]?.view;
    const root = () => browserDom(atlas().contentEl);

    // #31 (1): a note opened on the Notes page leads to a linked concept.
    await plugin.nav.openAtlas({ lens: 'domains' });
    await waitFor(() => Boolean(selectNote(root(), 'note-fixture-probability')));
    selectNote(root(), 'note-fixture-probability').fire('click');
    await waitFor(() => atlas().domains.selectedNote === 'note-fixture-probability');
    const pane = leaf();
    atlas().go({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => atlas()?.getState().concept === 'concept-bayes');
    check('opening a concept from a note leaves a Back step in the pane',
      plugin.router.paneHistoryAvailable(pane, 'back'));
    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(() => atlas()?.getState().lens === 'domains');
    check('Back returns to the Notes page with the same note open',
      atlas().getState().concept === null && atlas().domains.selectedNote === 'note-fixture-probability'
      && root().find('sd-note-details').length === 1
      && selectNote(root(), 'note-fixture-probability').getAttribute('aria-expanded') === 'true');
    await plugin.router.movePaneHistory(pane, 'forward');
    await waitFor(() => atlas()?.getState().concept === 'concept-bayes');
    check('Forward goes back to the concept', atlas().getState().lens === 'prerequisites');

    // #31 (2): an alias search opened from Library keeps its query on Back.
    await plugin.nav.openLibrary();
    await plugin.nav.openAtlasSearch('conditional');
    await waitFor(() => atlas()?.query === 'conditional');
    const searchPane = leaf();
    atlas().go({ concept: 'concept-bedingte-wahrscheinlichkeit' });
    await waitFor(() => atlas()?.getState().concept === 'concept-bedingte-wahrscheinlichkeit');
    await plugin.router.movePaneHistory(searchPane, 'back');
    await waitFor(() => atlas()?.getState().concept === null);
    check('Back from a concept found by alias returns to the Atlas search, not the earlier Library page',
      plugin.router.snapshot().current.name === 'atlas' && atlas().query === 'conditional'
      && root().find('sd-atlas-search-input')[0]?.value === 'conditional');

    // #30: Back from a source opened in All sources returns to All sources with its filter.
    heading('#30 Library Back returns to All sources and Curated packs, never the legacy list');
    await plugin.nav.openLibraryHome('sources', 'fixture', { ...asFilters(), form: 'book' });
    const library = () => app.workspace.getLeavesOfType(VIEW.library)[0];
    await waitFor(() => plugin.router.snapshot().current.name === 'library-home');
    await plugin.nav.openSourceDetail('source-fixture-book');
    await waitFor(() => plugin.router.snapshot().current.name === 'source-detail');
    await plugin.router.movePaneHistory(library(), 'back');
    await waitFor(() => plugin.router.snapshot().current.name !== 'source-detail');
    const afterSource = plugin.router.snapshot().current;
    check('Back from a source returns to All sources with its query and filter',
      afterSource.name === 'library-home' && afterSource.collection === 'sources'
      && afterSource.query === 'fixture' && afterSource.filters?.form === 'book');

    await plugin.nav.openLibraryHome('topic-packs');
    await waitFor(() => plugin.router.snapshot().current.collection === 'topic-packs');
    await plugin.nav.openTopicPackDetail('fixture-evaluation-pack');
    await waitFor(() => plugin.router.snapshot().current.name === 'topic-pack-detail');
    await plugin.nav.openSourceDetail('source-fixture-book');
    await waitFor(() => plugin.router.snapshot().current.name === 'source-detail');
    await plugin.router.movePaneHistory(library(), 'back');
    await waitFor(() => plugin.router.snapshot().current.name !== 'source-detail');
    check('Back from a source returns to the reading list that opened it',
      plugin.router.snapshot().current.name === 'topic-pack-detail');
    browserDom(library().view.contentEl).findText('sd-crumb', 'Reading lists').fire('click');
    await waitFor(() => plugin.router.snapshot().current.name !== 'topic-pack-detail');
    const afterPack = plugin.router.snapshot().current;
    check('the way up from a reading list leads to the reading lists, not Note records',
      afterPack.name === 'library-home' && afterPack.collection === 'topic-packs');
  } finally {
    plugin.onunload();
  }
  await baseViewsKeepTheirPlace();
  await stageMaterialsKeepTheStage();
  await captureNeverBlocksNavigation();
  await nestedCrossSurfaceBackForwardAndPaneIsolation();
};

/* The domain chooser with its source shelves and the concept browser belong to
 * the base views. Study Desk has its shelves and reading lists in the Library. */
async function baseViewsKeepTheirPlace() {
  heading('#32 the base views return to the shelf that opened a source');
  const { app, plugin } = await boot({ settings: { uiDesign: '__base_views__', pinHome: false } });
  try {
    const atlas = () => app.workspace.getLeavesOfType(VIEW.atlas)[0]?.view;
    const root = () => browserDom(atlas().contentEl);
    await plugin.nav.openAtlas({ lens: 'domains' });
    choose(root(), 'mathematics').fire('click');
    await waitFor(() => atlas().domains.selected === 'mathematics');
    const pane = app.workspace.getLeavesOfType(VIEW.atlas)[0];

    // #32: a source opened from the second shelf of a domain returns to that shelf.
    await plugin.nav.openAtlas({ lens: 'domains' });
    await waitFor(() => atlas()?.getState().lens === 'domains');
    collection(root(), 'shelves');
    await waitFor(() => atlas().domains.collection === 'shelves');
    atlas().domains.selectedShelf = 'fixture-math-bookshelf';
    atlas().domains.disclosures.set('fixture-math-bookshelf:0', true);
    atlas().render();
    await plugin.nav.openLibrary('source-fixture-book');
    await waitFor(() => !app.workspace.getLeavesOfType(VIEW.atlas).length
      || plugin.router.snapshot().current.name !== 'atlas');
    const libraryPane = app.workspace.getLeavesOfType(VIEW.library)[0] ?? pane;
    await plugin.router.movePaneHistory(libraryPane, 'back');
    await waitFor(() => atlas()?.getState().lens === 'domains');
    check('Back from a shelf source restores Source shelves, the domain and the selected shelf',
      atlas().domains.collection === 'shelves' && atlas().domains.selected === 'mathematics'
      && atlas().domains.selectedShelf === 'fixture-math-bookshelf'
      && atlas().domains.disclosures.get('fixture-math-bookshelf:0') === true);

    heading('#37 choosing a domain in the Bridges concept browser keeps the search and the browser');
    await plugin.nav.openAtlas({ lens: 'bridges' });
    await waitFor(() => atlas()?.getState().lens === 'bridges');
    const input = () => root().find('los-atlas-search-input')[0];
    input().value = 'conditional'; input().fire('input');
    await waitFor(() => root().find('los-atlas-place-rail').length > 0);
    const domainChoice = root().find('los-atlas-place-rail')[0].find('los-btn')
      .find((node) => !['All domains', 'Recently visited'].includes(node.text));
    const chosen = domainChoice.text;
    domainChoice.fire('click');
    await waitFor(() => atlas().concepts.domain !== null);
    check(`choosing ${chosen} scopes the typed search instead of erasing it`,
      atlas().query === 'conditional' && input().value === 'conditional'
      && root().find('los-atlas-place-rail').length > 0
      && root().allText().includes('matching “conditional”'));
    root().findText('los-btn', 'Close browser')?.fire('click');
    check('Close browser still clears the search explicitly', atlas().query === '');
  } finally {
    plugin.onunload();
  }
}

/* Issue #22: Capture opened from Review or Modules kept the origin's tab title
 * and navigation, and no sidebar button worked until the tab was closed.
 * Obsidian's leaf.getViewState() calls getDisplayText(), and the program view's
 * title read the leaf state back while its id was unset: a stack overflow on
 * every state read of that pane. The harness leaf now mirrors that call. */
async function captureNeverBlocksNavigation() {
  heading('#22 an empty Capture keeps title, route and navigation aligned, and every destination opens first time');
  const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: true } });
  try {
    const shown = (type) => app.workspace.getLeavesOfType(type).find((leaf) => !leaf.pinned);
    for (const [origin, open] of [['Review', () => plugin.nav.openReview()], ['Modules', () => plugin.nav.openModules()]]) {
      await open();
      await plugin.nav.openCapture();
      const capture = shown(VIEW.program);
      check(`from ${origin}: Capture names itself in the tab, the route and the navigator`,
        capture?.getViewState().title === 'LearningOS · Capture'
        && plugin.router.snapshot().current.name === 'capture' && plugin.activeNav === 'capture',
        JSON.stringify({ title: capture?.getViewState().title, nav: plugin.activeNav, route: plugin.router.snapshot().current }));
      check(`from ${origin}: Back is available from Capture`, Boolean(capture) && plugin.router.paneHistoryAvailable(capture, 'back'));
      const historyButton = (label) => capture?.view.contentEl.find('sd-history-button').find((node) => node.getAttribute('aria-label') === label);
      check(`from ${origin}: Capture is drawn as a Study Desk page with an enabled Back control`,
        capture?.view.contentEl.find('sd-toolbar').length === 1 && historyButton('Back')?.disabled === false
        && capture.view.contentEl.findText('sd-title', 'Capture') !== null);
      check(`from ${origin}: the empty form is the one shown`,
        capture?.view.contentEl.find('los-capture-editor')[0]?.value === '');
      await plugin.nav.openAtlas({});
      check(`from ${origin}: Atlas opens on the first click from the empty form`,
        Boolean(shown(VIEW.atlas)) && plugin.router.snapshot().current.name === 'atlas' && !shown(VIEW.program));
      await plugin.nav.openCapture();
      await plugin.nav.openModules();
      check(`from ${origin}: Modules opens on the first click from the empty form`,
        plugin.router.snapshot().current.name === 'module-groups' && plugin.activeNav === 'modules' && !shown(VIEW.program));
      await plugin.nav.openCapture();
      await plugin.nav.openHome();
      check(`from ${origin}: Home opens on the first click from the empty form`,
        plugin.router.snapshot().current.name === 'home' && plugin.activeNav === 'home');
    }

    // A draft survives safe navigation.
    await plugin.nav.openCapture();
    const editor = () => shown(VIEW.program).view.contentEl.find('los-capture-editor')[0];
    editor().value = 'A synthetic thought to keep.'; editor().fire('input');
    await plugin.nav.openAtlas({});
    await plugin.nav.openCapture();
    check('a typed draft survives leaving Capture and coming back', editor().value === 'A synthetic thought to keep.');
    // The toolbar's Back from Capture returns to where Capture was opened from.
    const pane = shown(VIEW.program);
    pane.view.contentEl.find('sd-history-button').find((node) => node.getAttribute('aria-label') === 'Back').fire('click');
    await waitFor(() => plugin.router.snapshot().current.name === 'atlas');
    check('Back from Capture returns to the page that opened it', plugin.router.snapshot().current.name === 'atlas' && plugin.activeNav !== 'capture');
  } finally {
    plugin.onunload();
  }
}

/* Issue #25: Materials opened from a stage showed the whole lecture under the
 * last lecture-wide search, the stage strip marked the plan's stage as if it
 * were the one shown, and Back skipped the stage. */
async function stageMaterialsKeepTheStage() {
  heading('#25 Materials opened from a stage keep that stage, and Back returns to it');
  const { richLecture } = require('./study-desk-materials');
  const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false }, patchManifest: richLecture });
  try {
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const pane = app.workspace.getLeavesOfType(VIEW.unit)[0];
    const view = () => app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const root = () => view().contentEl;
    const before = calls.envelopes.length;
    const inSession = () => root().find('sd-book-spread').length === 1;
    const inMaterials = () => root().find('sd-mat-toolbar').length === 1;
    // The Stage choice: what is shown is chosen, where he is in the plan is named in words.
    const stageChoice = () => root().find('sd-chip-select-input').find((node) => node.getAttribute('aria-label') === 'Stage');
    const viewing = () => (stageChoice()?.value ? String(Number(stageChoice().value) + 1) : '');
    const current = () => String(stageChoice().children.findIndex((option) => option.text.endsWith('(you are here)')));
    const clickable = (label) => root().find('is-clickable').find((node) => node.allText().trim() === label);

    // A lecture-wide search, left behind in the lecture's Materials tab.
    root().findText('los-filter-tab', 'Materials').fire('click');
    await waitFor(inMaterials);
    const input = () => root().find('sd-mat-search-input')[0];
    input().value = 'older'; input().fire('input');
    await waitFor(() => root().findText('sd-mat-count', '1 of 9') !== null);
    check('the lecture-wide Materials tab offers no stage to return to', root().find('sd-mat-return').length === 0);
    root().findText('los-filter-tab', 'Stages').fire('click');
    // Work on stage 3, then open its materials.
    const stage3 = durableStageTitle(plugin, 2);
    const head3 = () => root().find('sd-stop-head').find((node) => node.getAttribute('aria-label') === `Open stage: ${stage3}`);
    await waitFor(() => Boolean(head3()));
    head3().fire('click');
    await waitFor(() => inSession() && view().stageId === 'stage-fixture-self-test');
    clickable('Materials for this stage').fire('click');
    await waitFor(inMaterials);
    check('Materials from a stage show that stage, not the last lecture-wide search',
      input().value === '' && viewing() === '3' && root().findText('sd-mat-count', '9 of 9') === null,
      `query=${input().value} viewing=${viewing()}`);
    check('the stage shown and the plan\u2019s current stage are marked differently',
      viewing() === '3' && Number(current()) > 0 && current() !== '3', `viewing=${viewing()} current=${current()}`);
    const back = root().find('sd-mat-return')[0];
    check('Materials opened from a stage name the way back to it',
      back !== undefined && back.allText().trim() === `Back to stage 3, ${stage3}`, back?.allText());

    // Browser-style Back and Forward walk the same steps.
    check('opening the stage\u2019s materials leaves a Back step', plugin.router.paneHistoryAvailable(pane, 'back'));
    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(() => inSession());
    check('Back returns to the stage session that opened Materials',
      inSession() && view().stageId === 'stage-fixture-self-test');
    await plugin.router.movePaneHistory(pane, 'forward');
    await waitFor(inMaterials);
    check('Forward returns to that stage\u2019s materials, still scoped and still offering the way back',
      viewing() === '3' && root().find('sd-mat-return').length === 1);

    // The explicit way back.
    root().find('sd-mat-return')[0].fire('click');
    await waitFor(() => inSession());
    check('the return action opens the stage session', inSession() && view().stageId === 'stage-fixture-self-test');
    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(inMaterials);
    check('Back from the return action goes to the stage\u2019s materials again', viewing() === '3');

    // The lecture's own Materials tab is lecture-wide again: no stage to return to.
    root().findText('los-filter-tab', 'Stages').fire('click');
    await waitFor(() => !inMaterials());
    root().findText('los-filter-tab', 'Materials').fire('click');
    await waitFor(inMaterials);
    check('the lecture\u2019s own Materials tab drops the stage return', root().find('sd-mat-return').length === 0);
    check('browsing stages and materials writes nothing to Core', calls.envelopes.length === before);
  } finally {
    plugin.onunload();
  }
}

function durableStageTitle(plugin, index) {
  return plugin.store.mapForUnit('unit-fixture-sad-l04').stages[index].title;
}

function asFilters() {
  return { domain: '', topic: '', purpose: '', form: '', use: '' };
}

/* R1: Nested multi-step Back/Forward across Atlas Topics, Concept, Notes,
 * Library All sources + access filter, and Source Detail, plus two-pane
 * isolation and missing-origin resilience. */
async function nestedCrossSurfaceBackForwardAndPaneIsolation() {
  heading('R1 nested multi-step Back/Forward, stale origin tolerance, and two-pane isolation');
  const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false } });
  try {
    const beforeWrites = calls.envelopes.length;
    const atlasView = () => app.workspace.getLeavesOfType(VIEW.atlas)[0]?.view;
    const libView = () => app.workspace.getLeavesOfType(VIEW.library)[0]?.view;
    const activeLeaf = () => app.workspace.getLeavesOfType(VIEW.library)[0]
      ?? app.workspace.getLeavesOfType(VIEW.atlas)[0];

    // Step 1: Atlas Topics -> focus topic-probability
    await plugin.nav.openAtlas({});
    await waitFor(() => atlasView()?.getState().concept === null);
    atlasView().concepts.homeAxis = 'topics';
    atlasView().concepts.selectedTopic = 'topic-probability';
    atlasView().render();

    // Step 2: Open Concept Bayes
    atlasView().go({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => atlasView()?.getState().concept === 'concept-bayes');

    // Step 3: Open Notes & shelves with query + selected note
    await plugin.nav.openAtlas({ lens: 'domains' });
    await waitFor(() => atlasView()?.getState().lens === 'domains');
    atlasView().domains.selected = 'mathematics';
    atlasView().domains.query = 'probability';
    atlasView().domains.selectedNote = 'note-fixture-probability';
    atlasView().render();

    // Step 4: Open Library All sources with Local PDFs access filter + query
    await plugin.nav.openLibraryHome('sources', 'fixture');
    await waitFor(() => libView()?.screen === 'home');
    libView().homeMode = 'all';
    libView().accessFilter = 'local-pdf';
    libView().render();

    // Step 5: Open Source Detail
    await plugin.nav.openSourceDetail('source-fixture-book');
    await waitFor(() => libView()?.screen === 'source-detail');

    const pane = activeLeaf();
    // Walk Back 4 steps and verify EVERY route + working state!
    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(() => libView()?.screen === 'home');
    check('R1 Back 1: restores Library All sources with query="fixture" and accessFilter="local-pdf"',
      libView().homeMode === 'all' && libView().accessFilter === 'local-pdf' && libView().query === 'fixture',
      JSON.stringify({ mode: libView().homeMode, access: libView().accessFilter, q: libView().query }));

    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(() => atlasView()?.getState().lens === 'domains');
    check('R1 Back 2: restores Notes & shelves with mathematics, query="probability", and selected note',
      atlasView().domains.selected === 'mathematics'
      && atlasView().domains.query === 'probability'
      && atlasView().domains.selectedNote === 'note-fixture-probability');

    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(() => atlasView()?.getState().concept === 'concept-bayes');
    check('R1 Back 3: restores Concept Bayes', atlasView().getState().concept === 'concept-bayes');

    await plugin.router.movePaneHistory(pane, 'back');
    await waitFor(() => atlasView()?.getState().concept === null && atlasView()?.getState().lens !== 'domains');
    check('R1 Back 4: restores Atlas Topics with selectedTopic="topic-probability"',
      atlasView().concepts.homeAxis === 'topics' && atlasView().concepts.selectedTopic === 'topic-probability');

    // Walk Forward 3 steps -> Concept -> Notes -> Library All sources (accessFilter preserved!)
    await plugin.router.movePaneHistory(pane, 'forward');
    await waitFor(() => atlasView()?.getState().concept === 'concept-bayes');
    await plugin.router.movePaneHistory(pane, 'forward');
    await waitFor(() => atlasView()?.getState().lens === 'domains');
    await plugin.router.movePaneHistory(pane, 'forward');
    await waitFor(() => libView()?.screen === 'home');
    check('R1 Forward ×3: returns cleanly to Library All sources with accessFilter="local-pdf"',
      libView().homeMode === 'all' && libView().accessFilter === 'local-pdf' && libView().query === 'fixture');

    // Stale/removed origin resilience: open a source from a shelf, then remove that shelf from store and press Back.
    await plugin.nav.openLibraryGroup('sources', 'thematic-group-mathematics');
    await waitFor(() => libView()?.screen === 'group');
    await plugin.nav.openSourceDetail('source-fixture-book', 'thematic-group-mathematics');
    await waitFor(() => libView()?.screen === 'source-detail');
    const origGet = plugin.store.get.bind(plugin.store);
    plugin.store.get = (id) => (id === 'thematic-group-mathematics' ? null : origGet(id));
    let threwOnStaleBack = false;
    try {
      await plugin.router.movePaneHistory(pane, 'back');
      await waitFor(() => libView()?.screen !== 'source-detail');
    } catch {
      threwOnStaleBack = true;
    } finally {
      plugin.store.get = origGet;
    }
    check('R1 stale origin: Back onto a removed shelf degrades cleanly without throwing or stranding',
      !threwOnStaleBack && Boolean(libView()?.contentEl.allText().length > 0));

    // Two-pane isolation: two independent Library panes maintain independent accessFilter & homeMode.
    await plugin.nav.openLibraryHome('sources');
    await waitFor(() => libView()?.screen === 'home');
    const paneA = app.workspace.getLeavesOfType(VIEW.library)[0];
    paneA.view.homeMode = 'all';
    paneA.view.accessFilter = 'local-pdf';
    paneA.view.render();

    const paneB = app.workspace.getLeaf(true);
    await paneB.setViewState({ type: VIEW.library, state: { screen: 'home', collection: 'sources' } });
    paneB.view.homeMode = 'shelves';
    paneB.view.accessFilter = 'all';
    paneB.view.render();

    paneA.view.accessFilter = 'youtube';
    paneA.view.render();
    check('R1 pane isolation: changing accessFilter in Pane A never mutates Pane B state',
      paneA.view.accessFilter === 'youtube' && paneA.view.homeMode === 'all'
      && paneB.view.accessFilter === 'all' && paneB.view.homeMode === 'shelves');

    check('R1 cross-surface Back/Forward and pane isolation write nothing to Core',
      calls.envelopes.length === beforeWrites);
  } finally {
    plugin.onunload();
  }
}
