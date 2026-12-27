'use strict';

const { path, fs, ROOT, VIEW, waitFor, check, heading, boot, makeApp, FIXTURE, LearningOSUI, tick } = require('./support');
const { createSourceModuleLoader } = require('../source-module-loader');

/** The body the plugin writes to in this harness, however a test reached it. */
const body = () => global.document.body;

/** The lecture page's one filled action opens the stage's book, whether the lecture was begun or not. */
function startStage(root) {
  root.find('sd-stop-start')[0]?.find('los-btn--cta')[0]?.fire('click');
}

module.exports = async function run() {
  heading('E10: stage links, exam preparation and review feedback');
  {
    const { browserDom } = require('./browser-dom');
    const { app, plugin } = await boot({ settings: { uiDesign: undefined }, patchManifest(manifest) {
      const exam = manifest.units.find((row) => row.id === 'unit-fixture-aml-l04');
      exam.kind = 'exam-block';
      exam.title = 'AML exam preparation';
    } });
    const originalAtlas = plugin.views[VIEW.atlas];
    plugin.views[VIEW.atlas] = (leaf) => {
      const view = originalAtlas(leaf);
      browserDom(view.contentEl);
      return view;
    };
    await plugin.nav.openModule('module-fixture-aml');
    const moduleRoot = app.workspace.getLeavesOfType(VIEW.module)[0].view.contentEl;
    const primary = moduleRoot.find('sd-exam-preparation')[0];
    check('exam preparation and its next action appear before the lecture sheet',
      primary?.allText().includes('AML exam preparation')
      && primary.allText().includes('Classification scope')
      && moduleRoot.find('sd-page')[0]?.allText().indexOf('Exam preparation')
        < moduleRoot.find('sd-page')[0]?.allText().indexOf('Linear regression'));

    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    const leaf = app.workspace.getLeavesOfType(VIEW.atlas)[0];
    // The evidence row names its stage first; "Stage tag" is its kind (UI audit ATL-07).
    const stageLink = () => leaf.view.contentEl.find('los-item').find((node) =>
      String(node.getAttribute('aria-label') ?? '').endsWith(': stage Bayes decision rule'));
    await waitFor(stageLink);
    const origin = stageLink();
    leaf.view.contentEl.scrollTop = 137;
    origin.focus();
    origin.fire('click', { detail: 0 });
    await waitFor(() => leaf.getViewState().type === VIEW.unit);
    check('a stage tag visibly opens the exact Study Desk session',
      leaf.view.contentEl.find('sd-book-spread').length === 1
      && leaf.view.contentEl.find('sd-title')[0]?.allText().includes('Bayes decision rule'));
    await plugin.router.movePaneHistory(leaf, 'back');
    check('Back restores the Atlas scroll and the exact initiating button',
      leaf.view.contentEl.scrollTop === 137 && stageLink() !== origin
      && global.document.activeElement === stageLink());
    plugin.onunload();
  }
  {
    const { makeApp, stub } = require('./support');
    const load = createSourceModuleLoader(ROOT, { obsidian: stub });
    const { UnitMapImportModal } = load('src/features/unit/map-import.ts');
    const raw = 'TRANSACTION-IDEMPOTENCY: detailed refusal fixture';
    const modal = new UnitMapImportModal(makeApp(FIXTURE), {
      unitId: 'unit-fixture-example', unitTitle: 'Example', replacing: false,
      check: async () => { throw new Error(raw); },
      submit: async () => { throw new Error('refused map must never submit'); },
    });
    modal.open();
    const root = modal.contentEl;
    const pathInput = root.find('los-map-import-field')[0].children.find((node) => node.tag === 'input');
    const checkButton = root.find('los-actions')[0].children.find((node) => node.allText() === 'Check map');
    const importButton = root.find('los-actions')[0].children.find((node) => node.allText() === 'Import map');
    const order = root.find('los-actions')[0].children.map((node) => node.allText()).join();
    check('REV-03: the dialog offers Choose, then Check map, then Import map, with the schema under help',
      root.findText('los-btn', 'Choose reviewed YAML…') !== null && order === 'Check map,Import map,Cancel'
      && root.find('los-map-import-help')[0]?.tag === 'details' && !root.find('los-map-import-help')[0].open, order);
    check('REV-04: Check and Import stay disabled until a file is named, and the field says what to do',
      checkButton.disabled === true && importButton.disabled === true
      && root.find('los-map-import-hint')[0].allText().startsWith('Choose a reviewed YAML file'));
    pathInput.value = '/fixture/map.yaml';
    pathInput.fire('input');
    check('REV-04: naming a file enables Check, never Import', checkButton.disabled === false && importButton.disabled === true);
    checkButton.fire('click');
    await tick();
    const status = root.find('los-draft-status')[0];
    const details = root.find('los-map-import-diagnostics')[0];
    check('map refusal leads with the outcome and preserves raw details on demand',
      status.allText() === 'Study map check failed. No changes were made.'
      && details?.tag === 'details' && !details.open && details.allText().includes(raw));
    modal.close();
  }

  heading('UI audit 2026-12-05: Home, exam preparation and the session');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest(manifest) { manifest.resume_pointer = {}; } });
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const headings = home.find('sd-heading').map((node) => node.allText());
    check('HOME-01: with nothing to resume, the plans’ own next action comes before the roster',
      headings.includes('Your plans') && headings.indexOf('Your plans') < headings.indexOf('Modules'),
      headings.join(' | '));
    const plan = home.find('sd-plan-row')[0];
    check('HOME-01: the plan’s words stay verbatim, and the row says where the full plan lives',
      plan?.find('sd-plan-action')[0]?.allText().startsWith('Work the Conditional probability and Bayes stage')
      && plan.allText().includes('Open full plan on the module page'), plan?.allText());
    check('HOME-02: module progress says what it counts',
      home.find('sd-module-row').some((node) => /, \d+ of \d+ stages completed/.test(node.allText())),
      home.find('sd-module-row').map((node) => node.allText()).join(' | '));
    await plugin.nav.openGarden();
    const garden = app.workspace.getLeavesOfType(VIEW.garden)[0].view.contentEl;
    const card = garden.find('los-garden-card')[0];
    const details = card?.find('los-garden-details')[0];
    const bodyText = card?.children.filter((node) => node !== details).map((node) => node.allText()).join(' ');
    check('GAR-01: Garden speaks in garden states, not in Core or file vocabulary',
      garden.allText().includes('A seed comes back for review when it is due.')
      && !garden.allText().includes('projected by Core') && card?.allText().includes('Growing'));
    await plugin.nav.openUnit('unit-fixture-analysis');
    const unitRoot = app.workspace.getLeavesOfType(VIEW.unit)[0].view.contentEl;
    check('REV-02: a unit with no study map offers no End session and says why',
      unitRoot.findText('los-btn', 'End session') === null
      && unitRoot.find('sd-facts')[0]?.allText() === 'Not studying here yet: this unit has no study map.'
      && unitRoot.find('sd-facts')[0].getAttribute('role') === 'status');
    const resources = unitRoot.findText('los-btn', 'Open module resources');
    check('REV-02: with no material mapped, the unit points to its module’s sources',
      resources !== null && unitRoot.allText().includes('No material is mapped to this unit yet'), unitRoot.allText().slice(0, 400));
    resources?.fire('click');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.module)[0]?.view.tab === 'resources');
    check('REV-02: the link opens the module on Resources', app.workspace.getLeavesOfType(VIEW.module)[0]?.view.tab === 'resources');
    check('GAR-01: the stored path is metadata behind Details and Open original',
      !bodyText.includes('knowledge/garden/') && details?.tag === 'details' && !details.open
      && details.allText().includes('Stored at knowledge/garden/fixture-soft-knn.md')
      && card.findText('los-btn', 'Open original')?.getAttribute('title') === 'knowledge/garden/fixture-soft-knn.md');
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      const exam = manifest.units.find((row) => row.id === 'unit-fixture-aml-l04');
      exam.kind = 'exam-block';
      exam.title = 'AML exam preparation';
      manifest.academic_deadlines.push(
        { kind: 'exam', module_id: 'module-fixture-aml', label: '1. Termin', start_date: '2020-02-01', end_date: '2020-02-01', registration_state: 'withdrawn' },
        { kind: 'exam', module_id: 'module-fixture-aml', label: '2. Termin', start_date: '2020-03-02', end_date: '2020-03-02', registration_state: 'unrecorded' },
      );
    } });
    await plugin.nav.openModule('module-fixture-aml');
    const root = app.workspace.getLeavesOfType(VIEW.module)[0].view.contentEl;
    const section = root.find('sd-exam-preparation')[0];
    const sittings = root.find('sd-exam-sitting').map((node) => node.allText());
    check('MOD-03: the announced sittings are listed from Core, each past one marked, the latest first',
      sittings.length === 2 && sittings[0].includes('2. Termin') && sittings[0].includes('2 March 2020, over')
      && sittings[1].includes('1. Termin') && sittings[1].includes('1 February 2020, withdrawn'), sittings.join(' | '));
    const item = section.find('sd-exam-item')[0];
    const row = item.find('sd-exam-row')[0];
    check('MOD-01: the title leads, the action is one word, and the next stage is supporting text',
      row.find('sd-unit-title')[0]?.allText() === 'AML exam preparation' && item.find('sd-exam-action')[0]?.allText().startsWith('Continue')
      && row.allText().includes('In progress') && row.find('sd-row-facts').at(-1)?.allText().startsWith('Stage 1 of 2: '), row.allText());
    check('MOD-02: the exam-preparation unit is listed once, in its own section',
      !root.find('sd-unit-sheet')[0]?.allText().includes('AML exam preparation')
      && root.find('sd-unit-title').filter((node) => node.allText().includes('AML exam preparation')).length === 1
      && row.allText().startsWith('Open the plan: AML exam preparation'));
    row.fire('click');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.unit)[0]?.view.contentEl.find('sd-route').length === 1);
    check('MOD-02: the card opens the plan, not the session',
      app.workspace.getLeavesOfType(VIEW.unit)[0].view.contentEl.find('sd-book-spread').length === 0);
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      const map = manifest.study_maps.find((row) => row.unit_id === 'unit-fixture-sad-l04');
      const conditioning = map.stages.find((row) => row.id === 'stage-fixture-conditioning');
      conditioning.resources.push({ kind: 'practise', label: 'Fixture questions from the notes', scope_triage: 'required-now',
        is_entry: false, locator: 'note-fixture-probability and note-fixture-python-wiring; closed book' });
      const flat = manifest.stages.find((row) => row.id === 'stage-fixture-self-test');
      for (let index = 1; index <= 4; index += 1) {
        const id = `stage-fixture-extra-${index}`;
        map.stages.push({ ...JSON.parse(JSON.stringify(map.stages[2])), id, title: `Fixture extra stage ${index}`, status: 'pending' });
        manifest.stages.push({ ...JSON.parse(JSON.stringify(flat)), id, title: `Fixture extra stage ${index}`, status: 'pending' });
      }
    } });
    const opened = [];
    plugin.nav.openRecord = (record) => { opened.push(record.id); };
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-conditioning');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const root = () => view.contentEl;
    startStage(root());
    await waitFor(() => root().find('sd-book-spread').length === 1);
    const strip = root().find('sd-strip')[0];
    const tabs = strip.find('sd-strip-tab');
    check('STG-01: a long plan keeps the stage and its neighbours titled and shrinks the rest',
      strip.classes.has('is-long') && tabs.length === 7
      && tabs.map((tab) => tab.classes.has('is-near')).join() === 'true,true,true,false,false,false,false');
    const proofPage = root().find('sd-page-right')[0];
    const tally = () => root().find('sd-proof-tally')[0]?.allText();
    check('STG-03: what finishes the stage sits beside Start here',
      root().find('sd-start-card').length === 1 && proofPage.allText().includes('Then close it and prove it')
      && proofPage.allText().includes('Explain the medical-test result cold.')
      && tally() === 'The stage is finished when it is true.', tally());
    const box = root().find('sd-proof')[0].children.find((node) => node.tag === 'input');
    box.checked = true; box.fire('change');
    check('STG-03: the count follows the ticks on the proof page', tally().startsWith('1 of 1.'), tally());
    const named = root().find('sd-mrow-named')[0];
    check('STG-02: practice named by note id lists the notes by title',
      named?.allText().includes('Named here') && named.find('los-btn').length === 2 && named.findText('los-btn', 'Fixture probability reference') !== null
      && named.findText('los-btn', 'Fixture Python wiring crosswalk')?.getAttribute('aria-label') === 'Open note: Fixture Python wiring crosswalk');
    named.findText('los-btn', 'Fixture probability reference').fire('click');
    check('STG-02: a named note opens through the record route', opened.join() === 'note-fixture-probability');
    plugin.onunload();
  }

  heading('interface designs: the single design');
  {
    /* Study Desk is the only design (Aram, 2026-11-29). There is no switch:
     * nothing in Settings, nothing under More, no command. What remains is the
     * marker on the body — the class the stylesheet selects and the startup
     * snapshot keeps — and the guarantee that every retired or unknown id
     * degrades to it rather than to an unstyled app. */
    const { app, plugin } = await boot({ settings: { uiDesign: undefined } });
    const home = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const nav = () => app.workspace.getLeavesOfType(VIEW.nav)[0].view.contentEl;
    const bodyClasses = () => [...body().classes].filter((name) => name.startsWith('los-')).sort();
    check('a vault that never chose defaults to Study Desk',
      plugin.settings.uiDesign === 'study-desk' && body().getAttribute('data-los-ui') === 'study-desk');
    check('Study Desk draws its own screens', home().find('sd-hero').length === 1 && nav().find('sd-nav-search').length === 1);
    /* Obsidian 1.15 paints a saved snapshot of the workspace while it starts,
     * and the snapshot keeps only the body's `class` and `style`, so the design
     * must be a class. The default scheme is the base palette and needs none. */
    check('the body carries the Study Desk class and no other design or scheme class',
      JSON.stringify(bodyClasses()) === JSON.stringify(['los-ui-study-desk']), bodyClasses().join(' '));
    check('the default scheme sets no palette marker',
      !body().hasAttribute('data-los-palette'));
    check('no design switch is drawn under More',
      nav().find('los-design-switch').length === 0 && nav().find('los-design-switch-option').length === 0);
    check('More keeps its secondary destinations without the switch or sidebar Rebuild (V3-E)',
      nav().find('sd-nav-more').length === 1 && nav().find('sd-nav-secondary').length === 1
      && nav().findText('sd-nav-item', 'Diagnostics') !== null
      && nav().findText('sd-nav-item', 'Future Master’s Planning') !== null
      && nav().findText('sd-nav-item', 'Rebuild projection') === null);
    await plugin.nav.openDiagnostics();
    const diagRoot = app.workspace.getLeavesOfType(VIEW.diagnostics)[0]?.view?.contentEl;
    check('Diagnostics exposes Refresh pages in plain words (V3-E’)',
      diagRoot?.findText('los-btn', 'Refresh pages') !== null);
    check('no design command is registered',
      !plugin.commands.some((command) => /interface-design/.test(command.id)));
    plugin.onunload();
    check('unloading leaves the body clean', !body().hasAttribute('data-los-ui')
      && !body().hasAttribute('data-los-palette')
      && ![...body().classes].some((name) => name.startsWith('los-ui-') || name.startsWith('los-palette-')));
  }
  for (const saved of ['focus', 'classic']) {
    /* `boot` hands the saved object to `loadData`, so this is exactly the path a
     * vault that chose a retired design takes on its next launch. */
    const { app, plugin } = await boot({ settings: { uiDesign: saved } });
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const nav = app.workspace.getLeavesOfType(VIEW.nav)[0].view.contentEl;
    check(`a saved '${saved}' degrades to Study Desk through the settings-load path`,
      plugin.settings.uiDesign === 'study-desk' && body().getAttribute('data-los-ui') === 'study-desk'
      && home.find('sd-hero').length === 1 && nav.find('sd-nav-search').length === 1
      && home.find('focus-root').length === 0 && !body().classes.has('los-ui-focus'));
    plugin.onunload();
  }
  {
    /* Markers an earlier build left on the body are its own classes; the
     * settings-load apply must remove them rather than leave a retired
     * design's hook behind. */
    body().addClass('los-ui-focus', 'los-palette-daylight'); body().setAttr('data-los-palette', 'daylight');
    const { plugin } = await boot({ settings: { uiDesign: 'focus' } });
    const classes = [...body().classes].filter((name) => name.startsWith('los-')).sort();
    check('classes a retired design or scheme left on the body are removed on load',
      JSON.stringify(classes) === JSON.stringify(['los-ui-study-desk'])
      && !body().hasAttribute('data-los-palette'), classes.join(' '));
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'no-such-design' } });
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check('an unknown design id degrades to Study Desk through the settings-load path',
      plugin.settings.uiDesign === 'study-desk' && body().getAttribute('data-los-ui') === 'study-desk'
      && home.find('sd-hero').length === 1);
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: '__base_views__' } });
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check('the base-views sentinel yields no los-ui-* class and no design screen',
      !body().hasAttribute('data-los-ui') && ![...body().classes].some((name) => name.startsWith('los-ui-'))
      && home.find('sd-hero').length === 0);
    plugin.onunload();
  }

  heading('interface designs: a restart reuses the restored tab');
  {
    /* Obsidian restores every tab before the plugin asks for its last route.
     * `restore` used to open that route in a new tab anyway, so each launch
     * added one identical tab (15 → 16 → 17 in a real vault over three
     * restarts). It must bring the restored tab forward instead, while
     * preserving existing identical-route tabs: a learner may intentionally
     * keep two tabs with independent transient view state. */
    const app = makeApp(FIXTURE);
    const home = app.workspace.getLeaf(true);
    home.viewType = VIEW.home; home.state = {}; home.pinned = true;
    const restored = app.workspace.getLeaf(true);
    restored.viewType = VIEW.module; restored.state = { screen: 'groups' };
    const leftover = app.workspace.getLeaf(true);
    leftover.viewType = VIEW.module; leftover.state = { screen: 'groups' };
    const other = app.workspace.getLeaf(true);
    other.viewType = VIEW.module; other.state = { screen: 'list', groupId: 'fixture-group', query: '' };
    const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test' });
    app._plugin = plugin;
    plugin._data = {
      uiDesign: 'study-desk', pinHome: true, openHomeOnStartup: true,
      navigation: { version: 1, current: { name: 'module-groups' }, history: [] },
    };
    await plugin.onload(); await app.workspace._ready(); await tick(); await tick();
    const modules = app.workspace.getLeavesOfType(VIEW.module);
    check('the restored tab shows the last route and no new tab opens for it',
      !restored.detached && modules.includes(restored)
      && modules.filter((leaf) => leaf.getViewState().state.screen === 'groups').length === 2,
      modules.map((leaf) => JSON.stringify(leaf.getViewState().state)).join(' | '));
    check('an existing identical-route tab is preserved on startup', !leftover.detached);
    check('a tab showing a different route is the learner’s and stays', !other.detached && modules.includes(other));
    check('the pinned Home tab stays', !home.detached && app.workspace.getLeavesOfType(VIEW.home).length === 1);
    /* Quit and relaunch: Obsidian writes the tabs to workspace.json and
     * restores them before the plugin loads again. */
    const saved = [VIEW.home, VIEW.module].flatMap((type) => app.workspace.getLeavesOfType(type))
      .map((leaf) => ({ type: leaf.viewType, state: leaf.getViewState().state, pinned: leaf.pinned }));
    plugin.onunload();
    const relaunched = makeApp(FIXTURE);
    for (const tab of saved) {
      const leaf = relaunched.workspace.getLeaf(true);
      leaf.viewType = tab.type; leaf.state = tab.state; leaf.pinned = tab.pinned;
    }
    const again = new LearningOSUI(relaunched, { id: 'learningos-ui', version: 'test' });
    relaunched._plugin = again;
    again._data = plugin._data;
    await again.onload(); await relaunched.workspace._ready(); await tick(); await tick();
    check('a second launch adds no tab either',
      relaunched.workspace.getLeavesOfType(VIEW.module).length === saved.filter((tab) => tab.type === VIEW.module).length
      && relaunched.workspace.getLeavesOfType(VIEW.home).length === 1,
      `${relaunched.workspace.getLeavesOfType(VIEW.module).length} module tab(s) for ${saved.length - 1} saved`);
    again.onunload();
  }

  heading('interface designs: Study Desk keeps every write path');
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    check('opening a unit shows its plan', view.contentEl.find('sd-route').length === 1);
    const filled = () => view.contentEl.find('los-btn--cta');
    check('the plan has one filled action', filled().length === 1);
    check('the plan keeps the import, sequence and adjust controls',
      view.contentEl.allText().includes('Sequence for this sitting')
      && view.contentEl.allText().includes('Adjust study plan'));
    check('every stage lists all its own materials, counted',
      view.contentEl.find('sd-stop-materials').length > 0);
    view.contentEl.findText('los-filter-tab', 'Materials').fire('click');
    check('the lecture’s materials open as one counted list, every placement once',
      view.contentEl.find('sd-mat-sheet').length === 1 && view.contentEl.find('sd-mrow').length === 4
      && view.contentEl.find('sd-material-grid').length === 0 && view.contentEl.findText('sd-mat-count', '4 of 4') !== null);
    view.contentEl.findText('los-filter-tab', 'Stages').fire('click');

    startStage(view.contentEl);
    await waitFor(() => view.contentEl.find('sd-book-spread').length === 1);
    const spread = view.contentEl;
    check('choosing to work opens the open-book session',
      spread.find('sd-page-left').length === 1 && spread.find('sd-page-right').length === 1
      && spread.find('sd-strip-tab').length > 1);
    check('the session has one filled action', filled().length === 1);
    check('stage history and every secondary action stay reachable',
      ['Pause unit', 'Skip stage', 'Report prerequisite gap', 'Prepare shelving'].every((label) => spread.allText().includes(label))
      && spread.find('sd-around')[0]?.allText().includes('Write a takeaway while you work'));

    const boxes = spread.find('sd-proof').map((row) => row.children.find((child) => child.tag === 'input'));
    const before = calls.envelopes.length;
    for (const box of boxes) { box.checked = true; box.fire('change'); }
    check('ticking a proof writes nothing to Core', calls.envelopes.length === before);
    const complete = spread.findText('los-btn', 'Complete stage');
    check('once every proof is true, Complete becomes the filled action',
      boxes.length > 0 && complete.classes.has('los-btn--cta') && filled().length === 1);
    complete.fire('click');
    await waitFor(() => Boolean(calls.envelope('stage.progress.update')) && !plugin.gateway.isBusy);
    check('completing sends the same stage progress write and no ability evidence',
      Boolean(calls.envelope('stage.progress.update'))
      && !calls.envelopes.some((envelope) => envelope.capability.startsWith('learner.')
        || envelope.capability.startsWith('ability.')));
    plugin.onunload();
  }

  heading('interface designs: Study Desk v4 Atlas (V4-A Topics/Courses Home, V3-B Map/List, V4-B Concept)');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openAtlas({ concept: null, lens: 'prerequisites' });
    const view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    check('V4-A: Study Desk Atlas lands on Topics with live search and a Courses switch',
      view.contentEl.find('sd-atlas-search-input').length === 1
      && view.contentEl.find('sd-atlas-topic-card').length > 0
      && view.contentEl.findText('los-filter-tab', 'Courses') !== null);
    view.contentEl.findText('los-filter-tab', 'Courses').fire('click');
    check('V4-A: Courses switch shows module revision cards',
      view.contentEl.allText().includes('Revise a module')
      && view.contentEl.find('sd-atlas-mod-card').length > 0);
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => view.contentEl.find('sd-atlas-def-card').length === 1);
    check('V3-C: concept page leads with Definition, Where it sits, Study it, and Ask the agent',
      view.contentEl.allText().includes('Definition')
      && view.contentEl.allText().includes('Where it sits')
      && view.contentEl.allText().includes('Learn first')
      && view.contentEl.allText().includes('Ask the agent')
      && view.contentEl.find('los-atlas-inspector').length === 1);
    await plugin.nav.openAtlas({ concept: null, lens: 'domains' });
    await waitFor(() => view.contentEl.allText().includes('Notes & shelves'));
    check('Notes & shelves keeps its complete classic screen',
      view.contentEl.allText().includes('Notes') && view.contentEl.find('sd-map-canvas').length === 0);
    plugin.onunload();
  }

  heading('interface designs: Study Desk v3 module map, list view, and prerequisite reasons (V3-B, D15)');
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' } });
    const before = calls.envelopes.length;
    await plugin.nav.openAtlas({ concept: null, module: 'module-fixture-m2', lens: 'prerequisites' });
    const view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const root = () => view.contentEl;
    check('V3-B: opening Atlas for a module draws its module concept map and Map/List toggle',
      view.state.module === 'module-fixture-m2' && view.state.concept === null
      && root().find('sd-part-map').length === 1
      && root().find('sd-atlas-node-card').find((card) => card.getAttribute('data-concept-id') === 'concept-bayes')?.allText().includes('Needs Conditional probability')
      && root().findText('los-filter-tab', 'List') !== null);
    root().findText('los-filter-tab', 'List').fire('click');
    await waitFor(() => root().find('sd-atlas-list-row').length > 0);
    check('V3-B’: switching to List groups module concepts with filter pills',
      root().find('sd-atlas-list-row').length > 0
      && root().allText().includes('No definition'));

    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => root().find('sd-atlas-hood').length === 1);
    check('each prerequisite says why it comes first, in its relation’s own words (D15)',
      root().find('sd-atlas-hood')[0].allText()
        .includes('Bayes rewrites a conditional, so the conditional comes first.'));
    await plugin.nav.openAtlas({ concept: 'concept-frequentist-inference', lens: 'prerequisites' });
    await waitFor(() => root().find('sd-atlas-hood').length === 1);
    check('a concept with no authored prerequisites shows that absence, never an invented reason (D10)',
      root().find('sd-atlas-hood')[0].allText().includes('No prerequisite recorded'));
    check('reading v3 Atlas maps, lists, and reasons writes nothing to Core', calls.envelopes.length === before);
    plugin.onunload();
  }

  for (const status of ['vetoed', 'retracted']) {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      const row = manifest.relations.find((r) => r.from === 'concept-bayes' && r.type === 'requires');
      row.status = status;
      row.status_reason = 'History only';
    } });
    const before = calls.envelopes.length;
    await plugin.nav.openAtlas({ module: 'module-fixture-m2', concept: null, lens: 'prerequisites' });
    const root = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl;
    check(status + ' links cannot create learning order or mark external-only concepts isolated',
      root().find('sd-atlas-node-card').length > 0
      && !root().find('sd-atlas-node-card').some((card) => card.getAttribute('data-concept-id') === 'concept-bayes' && card.allText().includes('Needs'))
      && root().allText().includes('Bayes theorem') && !root().allText().includes('Not connected yet'),
      root().find('sd-atlas-node-card').map((card) => card.allText()).join(' | '));
    root().findText('los-filter-tab', 'List').fire('click');
    check(status + ' module list agrees with active cross-module links',
      root().find('sd-atlas-list-row').length > 0 && !root().allText().includes('Not connected yet'));
    check(status + ' navigation leaves the history unchanged', calls.envelopes.length === before);
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openAtlas({ concept: 'concept-logistic-regression', lens: 'path' });
    const root = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl;
    const steps = root().find('sd-atlas-path-box')[0]?.find('sd-path-step') ?? [];
    check('a path names every incoming prerequisite with its own evidence, in learning order',
      steps.length === 3 && steps[0].allText().includes('Probability')
      && steps[1].allText().includes('Conditional probability')
      && steps[2].allText().includes('Logistic regression') && steps[2].allText().includes('Needs Conditional probability')
      && !root().find('sd-atlas-path-box')[0].allText().includes('Bayes theorem'), steps.map((node) => node.allText()).join(' | '));
    root().findText('los-btn', 'Hide learning path').fire('click');
    await tick();
    check('the path deep link can be closed', root().find('sd-atlas-path-box').length === 0);
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    const hood = root().find('sd-atlas-hood')[0].allText();
    check('authored subjects are explicit for prerequisites and dependents',
      hood.includes('Bayes theorem requires Conditional probability')
      && hood.includes('Nothing recorded builds on it yet.')
      && root().find('sd-atlas-sem-list')[0]?.allText().includes('Logistic regression builds on Bayes theorem'));
    plugin.onunload();
  }

  heading('interface designs: the model and the stylesheet');
  {
    // The Study Desk atlas model was deleted with its screen (P4 step 29);
    // domain browsing parity is covered by the shared-renderer suites.
    const stylesDir = path.join(ROOT, 'src', 'styles');
    const designSheets = fs.readdirSync(stylesDir).filter((name) => /^\d\d-design-(?!switch)/.test(name));
    check('there is a stylesheet per design', designSheets.length >= 1);
    for (const name of designSheets) {
      const css = fs.readFileSync(path.join(stylesDir, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      let depth = 0; let top = ''; const selectors = [];
      for (const char of css) {
        if (char === '{') { if (depth === 0) selectors.push(top.trim()); depth += 1; } else if (char === '}') { depth -= 1; top = ''; } else if (depth === 0) top += char;
      }
      check(`${name}: every rule sits inside its design's one block`,
        selectors.length === 1 && /^body\.los-ui-[a-z-]+$/.test(selectors[0]), selectors.join(' | '));
    }
  }

  heading('interface designs: Study Desk catalogue, view-owned mode, completed stage');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openModules();
    const modulesView = app.workspace.getLeavesOfType(VIEW.module)[0].view;
    check('the Study Desk module catalogue is not empty',
      modulesView.contentEl.find('sd-list-sheet').length > 0
      && modulesView.contentEl.allText().includes('Fixture Statistics'));
    const moduleRow = modulesView.contentEl.find('sd-module-row')
      .find(row => row.allText().includes('Fixture Statistics'));
    moduleRow.fire('click');
    await waitFor(() => modulesView.contentEl.find('sd-module-head').length === 1);
    check('the whole Study Desk module row opens its detail',
      modulesView.contentEl.find('sd-module-head').length === 1
      && modulesView.contentEl.allText().includes('Fixture Statistics'));
    await plugin.nav.openModules();
    const search = modulesView.contentEl.find('sd-search-input')[0];
    search.value = 'no such fixture module'; search.fire('input');
    check('a genuinely unmatched Study Desk module query keeps its empty state',
      modulesView.contentEl.find('sd-module-row').length === 0
      && modulesView.contentEl.allText().includes('No module or lecture matches “no such fixture module”.'));

    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    const completed = view.contentEl.find('sd-stop-head')
      .find((node) => node.getAttribute?.('aria-label') === 'Open stage: Event spaces')
      ?? view.contentEl.findText('sd-stop-head', 'Event spaces');
    completed.fire('click');
    await waitFor(() => view.contentEl.find('sd-book-spread').length === 1);
    const next = view.contentEl.findText('los-btn--cta', 'Next: stage 2');
    check('a completed stage offers Next and shows the criteria without inventing checked proofs',
      view.contentEl.findText('los-btn', 'Complete stage') === null
      && next && view.contentEl.find('sd-proof').length === 0
      && view.contentEl.find('sd-proof-criteria')[0]?.children.length > 0
      && view.contentEl.findText('sd-proof-tally', 'You finished this stage.'));
    check('the completed session keeps one filled action',
      view.contentEl.find('los-btn--cta').length === 1);
    check('stage tabs expose the full stage name and their state',
      view.contentEl.find('sd-strip-tab')[1].getAttribute('aria-label').includes('Conditional probability and Bayes')
      && view.contentEl.find('sd-strip-tab')[0].getAttribute('aria-label').endsWith(', done'));
    next?.fire('click');
    await waitFor(() => view.stageId === 'stage-fixture-conditioning');
    check('Next opens the following stage in the session', view.stageId === 'stage-fixture-conditioning'
      && view.contentEl.find('sd-book-spread').length === 1);
    plugin.onunload();
  }
  {
    const load = createSourceModuleLoader(ROOT);
    const mode = load('src/designs/study-desk/unit-mode.ts');
    const hostA = {};
    const hostB = {};
    mode.setUnitMode(hostA, 'unit-x', 'session');
    check('unit mode belongs to its view, not the module',
      mode.unitMode(hostA, 'unit-x') === 'session' && mode.unitMode(hostB, 'unit-x') === 'plan');
    mode.clearUnitMode(hostA, 'unit-x');
    check('clearing a view mode leaves the default plan',
      mode.unitMode(hostA, 'unit-x') === 'plan');
  }

  heading('Study Desk assessment: honest Home, legacy Learn and pane history');
  {
    const { app, plugin, calls } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest(manifest) { manifest.resume_pointer = {}; },
    });
    const pane = app.workspace.getLeavesOfType(VIEW.home)[0];
    const root = () => pane.view.contentEl;
    const control = (label) => root().find('sd-history-button').find((node) => node.getAttribute('aria-label') === label);
    check('Home without a resume pointer suggests nothing and lists modules neutrally',
      root().find('sd-home-suggestion').length === 0 && root().findText('los-btn--cta', 'Start stage') === null
      && root().findText('sd-heading', 'Modules') !== null && root().find('sd-module-row').length > 0
      && !root().findText('sd-hero-kicker', 'Continue where you stopped'));
    await plugin.nav.openLearn('program-skills');
    check('a legacy Learn route opens Modules with the corresponding area selected',
      root().findText('sd-title', 'Modules') && root().findText('los-filter-tab', 'Skills').getAttribute('aria-pressed') === 'true'
      && plugin.activeNav === 'modules');
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-conditioning');
    root().findText('los-filter-tab', 'Materials').fire('click');
    const other = app.workspace.getLeaf(true);
    await other.setViewState({ type: VIEW.unit, state: { unitId: 'unit-fixture-sad-l04', stageId: 'stage-fixture-foundations' } });
    app.workspace.setActiveLeaf(other);
    check('another pane opens the same lecture with its own stage, mode, and empty history',
      other.view.stageId === 'stage-fixture-foundations' && other.view.contentEl.find('sd-route').length === 1
      && other.view.contentEl.find('sd-history-button').every((node) => node.disabled));
    control('Back').fire('click');
    await waitFor(() => root().findText('sd-title', 'Modules'));
    check('Back follows the pane that owns the toolbar and enables Forward',
      root().findText('sd-title', 'Modules') && !control('Forward').disabled);
    control('Forward').fire('click');
    await waitFor(() => root().find('sd-mat-sheet').length > 0);
    check('Forward restores the lecture and its Materials view without changing the other pane',
      root().find('sd-mat-sheet').length === 1 && pane.view.stageId === 'stage-fixture-conditioning'
      && other.view.stageId === 'stage-fixture-foundations' && control('Forward').disabled);
    root().findText('sd-crumb', 'Modules').fire('click');
    await waitFor(() => root().find('sd-modules-body').length > 0);
    check('the lecture’s Modules crumb opens the catalogue and browsing makes no Core writes',
      root().find('sd-modules-body').length === 1 && calls.envelopes.length === 0);
    plugin.onunload();
  }

  {
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest(manifest) {
        manifest.resume_pointer = {};
        manifest.records.find((row) => row.id === 'workspace-fixture-m2').next_action
          = 'Revisit stage 1 Event spaces before continuing.';
      },
    });
    const root = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check('no stage is suggested or promoted from the study map or the workspace',
      root().find('sd-home-suggestion').length === 0 && root().findText('los-btn--cta', 'Start stage') === null);
    check('the workspace instruction is shown verbatim as its own plan',
      root().allText().includes('Revisit stage 1 Event spaces before continuing.'));
    check('workspace facts cannot reorder or relabel the neutral rows',
      root().find('sd-module-row').every((row) => !(row.find('sd-row-next')[0]?.allText() ?? '').includes(' · ')));
    plugin.onunload();
  }

  {
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest(manifest) {
        manifest.resume_pointer = {};
        for (const map of manifest.study_maps) {
          for (const stage of map.stages) {
            stage.status = 'complete';
            stage.is_open = false;
          }
        }
        for (const stage of manifest.stages) {
          stage.status = 'complete';
          stage.is_open = false;
        }
      },
    });
    const root = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check('with no stage available there is no fallback hero and the plan still speaks for itself',
      root().findText('los-btn--cta', 'Open module') === null
      && root().find('sd-home-suggestion').length === 0
      && root().allText().includes('Work the Conditional probability and Bayes stage'));
    plugin.onunload();
  }

  heading('study desk: the Home list is the neutral candidate pool');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false }, patchManifest(manifest) {
      manifest.resume_pointer = {};
      manifest.units.find((row) => row.id === 'unit-fixture-aml-l04').status = 'active';
    } });
    const root = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const ids = root().find('sd-module-row').map((row) => row.getAttribute('data-record-id'));
    check('the home list is the candidate pool ordered by module ID ascending, closed work excluded',
      JSON.stringify(ids) === JSON.stringify(['module-fixture-aml', 'module-fixture-m2', 'module-fixture-python']), JSON.stringify(ids));
    check('a second active unit promotes nothing: rows keep their aggregate factual state',
      root().find('sd-module-row').every((row) => {
        const words = row.find('los-sr-only')[0]?.allText() ?? '';
        return !row.find('sd-here').length && / of \d+ stages completed$|No study plan yet$/.test(words) && !words.includes('Stage ');
      }));
    check('every pool row is a plain module target, not a stage shortcut',
      root().find('sd-module-row').every((row) => row.tag === 'button' && (row.getAttribute('aria-labelledby') ?? '').length > 0));
    plugin.onunload();
  }

  heading('study desk: Home consumes Core\u2019s published candidate fact');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false }, patchManifest(manifest) {
      manifest.resume_pointer = {};
      // Administrative status is metadata, never a filter: the paused module
      // keeps both of its candidate maps.
      manifest.modules.find((row) => row.id === 'module-fixture-m2').status = 'paused';
      // The flags alone decide. Even a map whose authored status and stage
      // would read open is out when Core published false.
      for (const id of ['study-map-fixture-aml-l03', 'study-map-fixture-aml-l04', 'study-map-fixture-python-oop']) {
        manifest.study_maps.find((row) => row.id === id).is_study_candidate = false;
      }
      // unit-fixture-analysis has no study map: no candidate row, no rescue.
    } });
    const root = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const ids = root().find('sd-module-row').map((row) => row.getAttribute('data-record-id'));
    check('the flag filters the pool without re-reading map status, stage status, or module status',
      JSON.stringify(ids) === JSON.stringify(['module-fixture-m2']), JSON.stringify(ids));
    check('units that still owe a study map are a separate browsing category, not candidates',
      root().findText('sd-eyebrow', 'Needs a study map') !== null
      && root().allText().includes('Analysis exam prep')
      && !ids.includes('unit-fixture-analysis'));
    plugin.onunload();
  }

  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false }, patchManifest(manifest) {
      manifest.resume_pointer = {};
      for (const map of manifest.study_maps) map.is_study_candidate = false;
      // A published true wins even when every authored fact looks closed: the
      // consumer reads the fact, never a second rule.
      const map = manifest.study_maps.find((row) => row.id === 'study-map-fixture-python-oop');
      map.is_study_candidate = true;
      map.status = 'ready-to-shelve';
      const current = map.stages.find((stage) => stage.id === map.current_stage);
      current.status = 'complete';
      current.is_open = false;
      manifest.modules.find((row) => row.id === 'module-fixture-python').status = 'completed';
    } });
    const root = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const ids = root().find('sd-module-row').map((row) => row.getAttribute('data-record-id'));
    check('a published candidate stays a candidate under contradictory authored display facts',
      JSON.stringify(ids) === JSON.stringify(['module-fixture-python']), JSON.stringify(ids));
    plugin.onunload();
  }

  heading('study desk: one validated study marker and browse-context navigation');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    const { browserDom } = require('./browser-dom');
    await plugin.nav.openAtlas({ lens: 'prerequisites' });
    const atlas = () => browserDom(app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl);
    atlas().findText('los-filter-tab', 'Courses').fire('click');
    check('V4-A Atlas Courses home draws no fabricated study marker',
      atlas().find('sd-atlas-mod-card').length > 0
      && !atlas().allText().includes('You are here'));
    const m2Card = atlas().find('sd-atlas-mod-card').find((card) => card.getAttribute('data-module-id') === 'module-fixture-m2');
    m2Card.fire('click');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.atlas)[0].view.state.module === 'module-fixture-m2');
    const bayesNode = atlas().find('sd-atlas-node-card').find((node) => node.getAttribute('data-concept-id') === 'concept-bayes');
    bayesNode.fire('click');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.atlas)[0].view.state.concept === 'concept-bayes');
    const crumbs = atlas().find('sd-crumbs')[0]?.allText() ?? '';
    check('opened from a module map, the V3-C breadcrumb keeps the browsed module',
      crumbs.includes('M2F'), crumbs);
    await plugin.nav.openModule('module-fixture-m2');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.module)[0]?.view.contentEl.find('sd-unit-sheet').length === 1);
    const sheet = app.workspace.getLeavesOfType(VIEW.module)[0].view.contentEl;
    check('the validated pointer marks exactly its own unit row in the module sheet',
      sheet.find('sd-unit-row').filter((row) => row.classes.has('is-here')).length === 1);
    check('M-02: Module Detail sidebar surfaces linked concepts and Atlas link',
      sheet.find('sd-heading-link').some((link) => link.allText() === 'Concepts')
      && sheet.find('sd-side-row').some((row) => row.allText().includes('Bayes theorem')),
      sheet.find('sd-heading-link').map((link) => link.allText()).join('|'));
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.atlas)[0]?.view.contentEl.find('sd-atlas-def-card').length > 0);
    const crumbs = app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl.find('sd-crumbs')[0]?.allText() ?? '';
    check('a deep link without a module context opens the concept with no invented module crumb',
      app.workspace.getLeavesOfType(VIEW.atlas)[0].view.state.concept === 'concept-bayes'
      && !crumbs.includes('M2F'), crumbs);
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      manifest.resume_pointer = { ...manifest.resume_pointer, study_map_id: 'study-map-fixture-sad-l02' };
    } });
    await plugin.nav.openAtlas({ lens: 'prerequisites' });
    const atlas = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl;
    check('an incoherent pointer draws no study marker on the atlas',
      !atlas().allText().includes('You are here'));
    await plugin.nav.openModule('module-fixture-m2');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.module)[0]?.view.contentEl.find('sd-unit-sheet').length === 1);
    const sheet = app.workspace.getLeavesOfType(VIEW.module)[0].view.contentEl;
    check('an incoherent pointer marks no unit row as here',
      sheet.find('sd-unit-row').every((row) => !row.classes.has('is-here')));
    plugin.onunload();
  }

  heading('study desk: V3-D Home check-in, C5 Notes tab, E1 Library shelves, F2 Garden');
  {
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk' },
      patchManifest(manifest) {
        manifest.academic_deadlines.push(
          { kind: 'exam', module_id: 'module-fixture-aml', label: '1. Termin', start_date: '2020-02-01', end_date: '2020-02-01', registration_state: 'unrecorded' },
        );
      },
    });
    const home = () => app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check('V3-D: past exam sittings surface an honest check-in banner with Later dismissal',
      home().find('sd-checkin-card').length === 1
      && home().find('sd-checkin-title')[0].allText() === 'How did the AMLF exam on 1 February 2020 go?', home().find('sd-checkin-title')[0]?.allText());
    const sent = [];
    plugin.askAiScoped = async (request, context) => { sent.push({ request, context }); return request; };
    const banner = home().find('sd-checkin-card')[0];
    const proceed = banner.findText('los-btn', 'Continue with the agent');
    const choices = banner.find('sd-checkin-option').map((label) => label.children[0]);
    proceed.fire('click');
    check('the agent never receives a default exam result', proceed.disabled && !sent.length && !choices.some((r) => r.checked));
    choices[1].checked = true;
    choices[1].fire('change');
    proceed.fire('click');
    check('only the selected outcome and module reach the chat proposal request',
      sent.length === 1 && sent[0].context.reported_outcome === 'not-passed'
      && sent[0].context.module_id === 'module-fixture-aml' && sent[0].request.includes('Not passed'));
    const quick = home().find('sd-quick-capture-input')[0];
    quick.value = 'Unsaved thought';
    quick.fire('input');
    home().find('sd-checkin-card')[0].findText('los-btn', 'Later').fire('click');
    check('V3-D: clicking Later defers the check-in banner for this session',
      home().find('sd-checkin-card').length === 0);

    check('quick capture survives a Home redraw', home().find('sd-quick-capture-input')[0].value === 'Unsaved thought');
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const unitEl = () => app.workspace.getLeavesOfType(VIEW.unit)[0].view.contentEl;
    check('C5: lecture view offers Stages, Materials, and Notes tabs',
      unitEl().findText('los-filter-tab', 'Notes') !== null);
    unitEl().findText('los-filter-tab', 'Notes').fire('click');
    check('C5: Notes tab renders session note card and stage notes list',
      unitEl().find('sd-notes-card').length === 1 && unitEl().find('sd-note-stage-row').length > 0);

    await plugin.nav.openLibraryHome('sources');
    const libEl = () => app.workspace.getLeavesOfType(VIEW.library)[0].view.contentEl;
    check('E1: Study Desk Library opens on Shelves with Folders reachable',
      libEl().find('sd-shelf-card').length > 0 && libEl().findText('los-filter-tab', 'Folders') !== null);
    libEl().find('sd-shelf-card')[0].fire('click');
    await waitFor(() => libEl().find('sd-library-source-row').length > 0);
    check('E2: opening a shelf shows faceted source rows',
      libEl().find('sd-library-source-row').length > 0);
    libEl().find('sd-library-source-row')[0].find('is-clickable')[0].fire('click');
    await waitFor(() => libEl().allText().includes('Where you use it'));
    check('E3: source detail shows Where you use it and Where it is',
      libEl().allText().includes('Where you use it') && libEl().allText().includes('Where it is'));
    plugin.onunload();
  }

  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: true, reuseReadingTab: false } });
    const home = app.workspace.getLeavesOfType(VIEW.home)[0];
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-foundations');
    const readingPane = app.workspace.getLeavesOfType(VIEW.unit)[0];
    readingPane.view.contentEl.scrollTop = 240;
    await plugin.nav.openModules();
    await plugin.nav.openHome();
    await plugin.nav.openUnit('unit-fixture-analysis');
    const secondReadingPane = app.workspace.getLeavesOfType(VIEW.unit)[0];
    check('pinned Home opens a separate reading pane with empty history when reuseReadingTab is false',
      home.pinned && home.getViewState().type === VIEW.home
      && secondReadingPane !== readingPane
      && !plugin.router.paneHistoryAvailable(secondReadingPane, 'back'));
    await plugin.router.movePaneHistory(readingPane, 'back');
    check('Back on the earlier pane restores its lecture and scroll position',
      readingPane.view.unitId === 'unit-fixture-sad-l04'
      && readingPane.view.contentEl.scrollTop === 240
      && secondReadingPane.view.unitId === 'unit-fixture-analysis');
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: true } });
    const home = app.workspace.getLeavesOfType(VIEW.home)[0];
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-foundations');
    const readingPane = app.workspace.getLeavesOfType(VIEW.unit)[0];
    await plugin.nav.openHome();
    await plugin.nav.openUnit('unit-fixture-analysis');
    const reusedPane = app.workspace.getLeavesOfType(VIEW.unit)[0];
    check('X-01: navigating from pinned Home reuses the unpinned reading pane by default while keeping Home pinned',
      home.pinned && home.getViewState().type === VIEW.home
      && reusedPane === readingPane
      && app.workspace.getLeavesOfType(VIEW.unit).length === 1
      && plugin.router.paneHistoryAvailable(reusedPane, 'back'));
    plugin.onunload();
  }

  heading('interface designs: an incoherent resume pointer draws no resume action');
  for (const design of ['__base_views__', 'study-desk']) {
    const { app, plugin } = await boot({
      settings: { uiDesign: design },
      patchManifest(manifest) {
        manifest.resume_pointer = { ...manifest.resume_pointer, study_map_id: 'study-map-fixture-sad-l02' };
      },
    });
    await plugin.nav.openHome();
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check(`${design}: an unresolvable pointer offers no resume action`,
      !home.allText().includes('Continue where you stopped')
      && !home.allText().includes('Continue learning')
      && home.findText('los-btn', 'Continue session') === null
      && home.findText('los-btn', 'Resume session') === null
      && home.findText('los-btn--cta', 'Continue studying') === null);
    check(`${design}: the ordinary fallback still renders`,
      design === '__base_views__'
        ? home.allText().includes('Nothing to resume yet')
        : home.allText().length > 0);
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot();
    await plugin.nav.openHome();
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    const resume = home.findText('los-btn', 'Continue session');
    check('the valid Stats pointer keeps its resume action', resume !== null);
    resume?.fire('click');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.unit).length > 0);
    const unit = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    check('the valid pointer opens its exact recorded destination',
      unit.unitId === 'unit-fixture-sad-l04' && unit.stageId === 'stage-fixture-conditioning',
      `${unit.unitId}/${unit.stageId}`);
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      manifest.stages.find((row) => row.id === 'stage-fixture-conditioning').title
        = 'Foreign stage title';
    } });
    await plugin.nav.openHome();
    const home = app.workspace.getLeavesOfType(VIEW.home)[0].view.contentEl;
    check('Classic reads the resume stage from the validated map, not the flat index',
      home.allText().includes('Conditional probability and Bayes')
      && !home.allText().includes('Foreign stage title'), home.allText());
    plugin.onunload();
  }

  heading('interface designs: stage actions follow the lifecycle');
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-conditioning');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    startStage(view.contentEl);
    await waitFor(() => view.contentEl.find('sd-book-spread').length === 1);
    const before = calls.envelopes.length;
    const tab = view.contentEl.find('sd-strip-tab')
      .find((node) => node.getAttribute('aria-label')?.includes('Practice and self-test'));
    tab?.fire('click');
    await waitFor(() => view.stageId === 'stage-fixture-self-test');
    check('opening a pending stage from the rail writes nothing',
      calls.envelopes.length === before);
    check('a pending stage offers Activate, not Complete',
      view.contentEl.findText('los-btn', 'Mark as started') !== null
      && view.contentEl.findText('los-btn', 'Complete stage') === null);
    view.contentEl.findText('los-btn', 'Mark as started')?.fire('click');
    await waitFor(() => calls.envelope('stage.progress.update') && !plugin.gateway.isBusy);
    const sent = calls.envelopes.slice(before);
    check('activation sends one guarded stage.progress.update for the exact stage',
      sent.length === 1 && sent[0].payload.unit_id === 'unit-fixture-sad-l04'
      && sent[0].payload.stage_id === 'stage-fixture-self-test'
      && sent[0].payload.status === 'active', JSON.stringify(sent));
    plugin.onunload();
  }
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      const map = manifest.study_maps.find((row) => row.id === 'study-map-fixture-sad-l04');
      map.stages.find((row) => row.id === 'stage-fixture-conditioning').status = 'paused';
      manifest.stages.find((row) => row.id === 'stage-fixture-conditioning').status = 'paused';
    } });
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-conditioning');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    startStage(view.contentEl);
    await waitFor(() => view.contentEl.find('sd-book-spread').length === 1);
    check('a paused stage offers Resume, not Complete',
      view.contentEl.findText('los-btn', 'Resume stage') !== null
      && view.contentEl.findText('los-btn', 'Complete stage') === null);
    const before = calls.envelopes.length;
    view.contentEl.findText('los-btn', 'Resume stage')?.fire('click');
    await waitFor(() => calls.envelope('stage.progress.update') && !plugin.gateway.isBusy);
    const sent = calls.envelopes.slice(before);
    check('resuming a paused stage sends the same activation transition',
      sent.length === 1 && sent[0].payload.status === 'active'
      && sent[0].payload.stage_id === 'stage-fixture-conditioning', JSON.stringify(sent));
    plugin.onunload();
  }
  {
    const { app, plugin, calls } = await boot();
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-self-test');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    check('Classic offers Activate for a pending stage and no Complete',
      view.contentEl.findText('los-btn', 'Mark as started') !== null
      && view.contentEl.findText('los-btn', 'Complete stage') === null);
    const before = calls.envelopes.length;
    view.contentEl.findText('los-btn', 'Mark as started')?.fire('click');
    await waitFor(() => calls.envelope('stage.progress.update') && !plugin.gateway.isBusy);
    check('Classic activation sends one activation envelope',
      calls.envelopes.length === before + 1
      && calls.envelope('stage.progress.update').payload.status === 'active');
    plugin.onunload();
  }

  heading('interface designs: Next finds open work and the sidebar drops finished maps');
  {
    const skipMiddle = (manifest) => {
      const map = manifest.study_maps.find((row) => row.id === 'study-map-fixture-sad-l04');
      const cond = map.stages.find((row) => row.id === 'stage-fixture-conditioning');
      cond.status = 'skipped';
      cond.is_open = false;
      map.stages.find((row) => row.id === 'stage-fixture-self-test').status = 'active';
      map.current_stage = 'stage-fixture-self-test';
      const flatCond = manifest.stages.find((row) => row.id === 'stage-fixture-conditioning');
      flatCond.status = 'skipped';
      flatCond.is_open = false;
      manifest.stages.find((row) => row.id === 'stage-fixture-self-test').status = 'active';
      manifest.resume_pointer = { ...manifest.resume_pointer, stage_id: 'stage-fixture-self-test' };
    };
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest: skipMiddle });
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-foundations');
    const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
    view.contentEl.find('sd-stop-head')
      .find((node) => node.getAttribute?.('aria-label') === 'Open stage: Event spaces')?.fire('click');
    await waitFor(() => view.contentEl.find('sd-book-spread').length === 1);
    const next = view.contentEl.find('los-btn--cta')
      .find((node) => node.allText().startsWith('Next:'));
    check('Study Desk Next names the next open stage, skipping the skipped one',
      next?.allText().includes('Practice and self-test'), next?.allText());
    next?.fire('click');
    await waitFor(() => view.stageId === 'stage-fixture-self-test');
    check('Study Desk Next opens the self-test stage', view.stageId === 'stage-fixture-self-test');
    const rail = view.contentEl.find('sd-strip-tab')
      .find((node) => node.getAttribute('aria-label')?.includes('Conditional probability and Bayes'));
    rail?.fire('click');
    await waitFor(() => view.stageId === 'stage-fixture-conditioning');
    check('the stage rail can still open the skipped stage explicitly',
      view.stageId === 'stage-fixture-conditioning');
    plugin.onunload();
  }
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      const map = manifest.study_maps.find((row) => row.id === 'study-map-fixture-sad-l04');
      map.status = 'ready-to-shelve';
      map.is_study_candidate = false;
      for (const id of ['stage-fixture-conditioning', 'stage-fixture-self-test']) {
        const mapStage = map.stages.find((row) => row.id === id);
        mapStage.status = 'skipped';
        mapStage.is_open = false;
        const flatStage = manifest.stages.find((row) => row.id === id);
        flatStage.status = 'skipped';
        flatStage.is_open = false;
      }
      manifest.units.find((row) => row.id === 'unit-fixture-sad-l04').status = 'ready-to-shelve';
    } });
    const nav = app.workspace.getLeavesOfType(VIEW.nav)[0].view.contentEl;
    check('a ready-to-shelve map with no open stage leaves the In progress sidebar',
      !nav.allText().includes('In progress') && !nav.allText().includes('1/3'));
    await plugin.nav.openModule('module-fixture-m2');
    const modules = app.workspace.getLeavesOfType(VIEW.module)[0].view.contentEl;
    check('the finished lecture stays reachable in Modules',
      modules.allText().includes('Probability & Bayes'));
    plugin.onunload();
  }

  heading('interface designs: paused sessions stay quiet and explicitly reachable');
  for (const design of ['__base_views__', 'study-desk']) {
    const { app, plugin, calls } = await boot({
      settings: { uiDesign: design },
      patchManifest(manifest) {
        manifest.modules.find(row => row.id === 'module-fixture-m2').unit_order = [
          'unit-fixture-sad-l04', 'unit-fixture-analysis', 'unit-fixture-sad-l02',
        ];
        manifest.units.find(row => row.id === 'unit-fixture-sad-l04').status = 'paused';
        manifest.study_maps.find(row => row.unit_id === 'unit-fixture-sad-l04').status = 'paused';
      },
    });
    const before = calls.envelopes.length;
    await plugin.nav.openModuleDetail('module-fixture-m2', null, 'units');
    const root = app.workspace.getLeavesOfType(VIEW.module)[0].view.contentEl;
    const paused = root.find('los-paused-units')[0];
    const elements = node => [node, ...node.children.flatMap(elements)];
    const name = (node) => node.getAttribute('aria-label') ?? node.find('los-sr-only')[0]?.allText();
    const unitRows = elements(root).filter(node => node.tag === 'button' && name(node)?.startsWith('Open unit: '));
    const current = unitRows.filter(node => !paused?.contains(node));
    // Study Desk gives each part of the module its own list, so the paused fold closes its part.
    const lists = design === 'study-desk' ? root.find('sd-unit-sheet') : [root];
    const order = design === 'study-desk'
      ? 'Open unit: SaD Lecture 02 — Descriptive statistics|Open unit: Analysis exam prep'
      : 'Open unit: Analysis exam prep|Open unit: SaD Lecture 02 — Descriptive statistics';
    const inPausedList = unitRows.filter(row => lists.find(list => list.contains(paused)).contains(row));
    check(`${design}: current sessions retain authored order before the paused disclosure`,
      current.map(name).join('|') === order
      && unitRows.length === 3 && paused?.contains(inPausedList.at(-1)), unitRows.map(name).join('|'));
    check(`${design}: paused sessions use a closed native disclosure and remain labelled`,
      paused?.tag === 'details' && !paused.hasAttribute('open')
      && paused.children[0].allText() === (design === 'study-desk' ? 'Paused (1)' : 'Paused sessions · 1'), paused?.children[0].allText());
    if (paused) paused.open = true;
    unitRows.find(row => paused?.contains(row))?.fire('click');
    await waitFor(() => app.workspace.getLeavesOfType(VIEW.unit).length > 0);
    check(`${design}: opening paused work preserves its route and creates no learning write`,
      app.workspace.getLeavesOfType(VIEW.unit)[0]?.view.contentEl.allText().includes('Probability & Bayes')
      && calls.envelopes.length === before);
    plugin.onunload();
  }

  heading('interface designs: StructuralEditModal reference defaults');
  {
    const { app, plugin } = await boot();
    await plugin.nav.openUnit('unit-fixture-sad-l04', 'stage-fixture-conditioning');
    const root = app.workspace.getLeavesOfType(VIEW.unit)[0].view.contentEl;
    const { Modal } = require('../harness').stub;
    const { browserDom } = require('./browser-dom');
    plugin.gateway.checkStructuralEdit = async () => ({
      result: { canonical_files_written: 0, diff: { replacement: false, content_changes: [], map_changes: [] } },
    });
    plugin.gateway.importUnitMap = async () => {};
    root.findText('los-btn', 'Adjust study plan').fire('click');
    const modal = Modal.last;
    browserDom(modal.contentEl);
    const findLabel = (text) => modal.contentEl.children.find((e) => e.tag === 'label' && e.text.startsWith(text));
    const action = findLabel('Change').children[0];
    const kind = findLabel('Activity').children[0];
    const triage = findLabel('Priority').children[0];
    check('the Activity select offers Reference',
      kind.children.some((o) => (o.value ?? o._attrs?.value) === 'reference'));
    action.value = 'resource_append';
    action.fire('change');
    check('appending defaults to a reference placement',
      kind.value === 'reference' && triage.value === 'reference-only');
    plugin.onunload();
  }

  heading('interface designs: Study Desk classes clear when a leaf draws a classic view');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' } });
    await plugin.nav.openLibraryHome();
    const leaf = app.workspace.getLeavesOfType(VIEW.library)[0];
    const root = leaf.view.contentEl;
    check('Library Shelves draws inside the Study Desk page frame',
      root.classes.has('sd-page') && root.classes.has('sd-library'));
    await plugin.nav.openLibraryFolder([]);
    check('the redesigned Folders screen still owns its Study Desk frame',
      root.classes.has('sd-page') && root.find('sd-folders').length === 1);
    plugin.settings.uiDesign = '__base_views__';
    leaf.view.render();
    check('falling back to the base Finder clears sd-page and sd-library on the same leaf',
      !root.classes.has('sd-page') && !root.classes.has('sd-library') && root.classes.has('los-root'));
    plugin.onunload();
  }
};

