'use strict';
const { boot, VIEW, tick, check, heading, waitFor } = require('./support');
const { browserDom } = require('./browser-dom');

module.exports = async function run() {
  heading('Atlas Library-style browsing: aliases, ungrouped reach and return paths');
  const { app, plugin, calls } = await boot({ patchManifest(manifest) {
    const concept = manifest.records.find((row) => row.type === 'concept');
    manifest.records.push({ ...concept, id: 'concept-unassigned', title: 'No linked note yet', aliases: [] });
    manifest.counts.concepts++;
    const note = manifest.records.find((row) => row.id === 'note-fixture-probability');
    manifest.records.push({ ...note, id: 'note-browse-alias', title: 'Recorded nested note',
      path: 'knowledge/notes/data-systems/dataframe-semantics/note-browse-alias.md', concepts: ['concept-bayes'],
      domain_bucket: 'data-systems' });
    manifest.counts.notes++;
    manifest.records.push({ ...concept, id: 'concept-probability-foundations', title: 'Probability foundations', aliases: [] });
    manifest.counts.concepts++;
    manifest.relations.push({
      from: 'concept-wahrscheinlichkeit', to: 'concept-probability-foundations', type: 'requires',
      context: null, source: null, origin: 'pilot', status: 'active', pinned: false,
      status_reason: null, evidence_disputed: false, evidence: [], evidence_state: 'missing',
    });
  } });
  await plugin.nav.openAtlas();
  const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
  const root = () => view().contentEl;
  const domain = (id) => root().find('los-atlas-place').find((row) => row.getAttribute('data-domain') === id);
  const seedIds = () => root().find('los-atlas-concept-seed').map((row) => row.getAttribute('data-concept-id'));
  check('domain overview exposes complete browsing and an explicit ungrouped destination',
    root().allText().includes('Explore by domain') && domain('ungrouped') && root().find('los-atlas-browse-all').length === 1);
  check('the complete domain inventory retains Programming alongside Not yet grouped',
    Boolean(domain('programming')) && Boolean(root().find('los-atlas-domain-row').find((row) => row.getAttribute('data-browse-domain') === 'programming'))
    && root().allText().includes('A concept can appear in more than one domain'));
  check('browsing membership is the union of published buckets: the concept is reachable from both domains',
    root().find('los-atlas-domain-row').find((row) => row.getAttribute('data-browse-domain') === 'data-systems')?.allText().includes('1 concept')
    && root().find('los-atlas-domain-row').find((row) => row.getAttribute('data-browse-domain') === 'mathematics')?.allText().includes('2 concepts'));
  domain('data-systems').fire('click');
  check('only published nested folders become subdomains', root().find('los-atlas-subdomain').length === 1
    && root().allText().includes('Dataframe Semantics') && !root().allText().includes('Probability & statistics'));
  root().find('los-atlas-subdomain')[0].fire('click');
  check('a nested browse path keeps the exact explicitly linked concept identity', seedIds().join('|') === 'concept-bayes');
  root().find('los-atlas-concept-select')[0].fire('click');
  check('title selection previews without navigating to or mutating the graph', view().state.concept === null
    && root().find('los-atlas-concept-preview')[0].allText().includes('Bayes theorem')
    && root().find('los-atlas-inspector').length === 0);
  root().findText('los-btn', 'Open concept map').fire('click'); await tick();
  check('opening the concept retains browse breadcrumbs and all authored prerequisites as text', view().state.concept === 'concept-bayes'
    && root().find('los-atlas-breadcrumb')[0].allText().includes('Dataframe Semantics')
    && root().find('los-atlas-outline-row').some((row) => row.getAttribute('data-relation-id') === 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit')
    && root().find('los-atlas-inspector')[0].allText().includes('Conditional probability'));
  const originalRoute = JSON.stringify(view().getState());
  browserDom(root());
  const relationRow = root().find('los-atlas-outline-row')
    .find((row) => row.getAttribute('data-relation-id') === 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit');
  relationRow.fire('click');
  check('selecting a connection inspects it without moving the exploration centre or changing history',
    JSON.stringify(view().getState()) === originalRoute
    && root().find('los-atlas-inspector')[0].allText().includes('Selected connection')
    && root().find('los-atlas-inspector')[0].allText().includes('Bayes theorem requires Conditional probability'));
  check('inspection moves keyboard focus to the inspector heading',
    global.document.activeElement?.getAttribute('data-atlas-inspector-heading') === 'true');
  root().findText('los-btn', 'Close connection').fire('click');
  check('closing the connection restores the concept inspection and returns focus to the row',
    JSON.stringify(view().getState()) === originalRoute
    && root().find('los-atlas-inspector')[0].allText().includes('Selected concept')
    && global.document.activeElement?.getAttribute('data-row-key') === 'relation:concept-bayes--requires--concept-bedingte-wahrscheinlichkeit');
  root().findText('los-filter-tab', 'Related ideas').fire('click'); await tick();
  check('a related-ideas view explains the prerequisite context when associations are absent',
    root().find('los-atlas-mode-meaning')[0].allText().includes('Related ideas') || root().find('los-atlas-mode-meaning')[0].allText().includes('No additional related-idea'));
  root().findText('los-filter-tab', 'Learning path').fire('click'); await tick();
  check('learning path explains complete prerequisite order and offers no misleading depth control',
    !root().find('los-atlas-depth').length
    && !root().find('los-btn').some((control) => control.allText().startsWith('Show further'))
    && !root().find('los-atlas-focused-scope').length
    && root().find('los-atlas-mode-meaning')[0].allText().includes('complete authored prerequisite order'));
  root().findText('los-btn', 'Back to concepts').fire('click'); await tick();
  check('Back to concepts restores the same domain, subdomain and concept list', view().state.concept === null
    && view().concepts.domain === 'data-systems' && view().concepts.subdomain === 'dataframe-semantics'
    && seedIds().join('|') === 'concept-bayes');
  domain('mathematics').fire('click');
  check('the same concept is reachable through another explicit note folder', seedIds().includes('concept-bayes'));
  domain('ungrouped').fire('click');
  check('concepts without note links stay reachable, without a guessed classification', seedIds().includes('concept-unassigned') && !seedIds().includes('concept-bayes'));
  root().find('los-atlas-breadcrumb')[0].findText('los-btn', 'All domains').fire('click'); await tick();
  root().find('los-atlas-browse-all')[0].fire('click'); await tick();
  check('explicit full browsing clears folder scope and exposes every projected identity', view().concepts.domain === null
    && new Set(seedIds()).size === plugin.store.of('concept').length);
  browserDom(root());
  root().find('los-atlas-records')[0].scrollTop = 160;
  root().find('los-atlas-concept-select')[0].focus();
  root().find('los-atlas-concept-select')[0].fire('click');
  check('preview selection preserves the list scroll and keyboard attention in its own pane',
    root().find('los-atlas-records')[0].scrollTop === 160
    && global.document.activeElement === root().find('los-atlas-concept-select')[0]);
  const before = seedIds().sort().join('|');
  const search = root().find('los-atlas-search-input')[0]; search.value = 'No linked'; search.fire('input');
  check('full search includes unassigned concepts by their actual title', seedIds().join('|') === 'concept-unassigned');
  search.value = ''; search.fire('input');
  check('clearing search restores exact browse parity', seedIds().sort().join('|') === before);
  const emptyQuery = root().find('los-atlas-search-input')[0]; emptyQuery.value = 'absolutely no recorded concept'; emptyQuery.fire('input');
  check('empty results name the active query while keeping the full inventory visible',
    seedIds().length === 0 && root().allText().includes('concepts remain in the full Atlas'));
  check('the empty result has no second reset: the search field is the one way to clear the search (ATL-02)',
    !root().findText('los-btn', 'Clear filters and search') && !root().findText('los-btn', 'Reset browsing'));
  const emptied = root().find('los-atlas-search-input')[0]; emptied.value = ''; emptied.fire('input'); await tick();
  check('clearing the search field recovers the full Atlas inventory from an empty result',
    root().find('los-atlas-search-input')[0].value === '' && new Set(seedIds()).size === plugin.store.of('concept').length);
  const furtherAction = () => root().find('los-atlas-focused-scope')[0]?.find('los-btn')
    .find((control) => control.allText().startsWith('Show further'));
  view().go({ concept: 'concept-bayes', lens: 'prerequisites', depth: 1 });
  await tick();
  const depthAction = furtherAction();
  check('depth 1 offers a concept expansion when depth 2 reveals another prerequisite',
    view().state.depth === 1 && depthAction?.allText() === 'Show further concepts at depth 2');
  if (depthAction) depthAction.fire('click');
  else view().go({ depth: 2 });
  await tick();
  check('depth 2 includes the further prerequisite and has no further action',
    view().state.depth === 2 && !furtherAction()
    && root().find('los-atlas-outline-row').some((row) =>
      row.getAttribute('data-relation-id') === 'concept-bedingte-wahrscheinlichkeit--requires--concept-wahrscheinlichkeit'));

  const beyondDisclosure = () => root().find('los-atlas-disclosure')
    .find((node) => node.allText().includes('Beyond depth 2'));
  const beyondButton = () => beyondDisclosure()?.find('los-btn')
    .find((control) => control.allText() === 'Probability foundations');
  check('depth 2 names the concept beyond it in a Beyond depth 2 disclosure',
    Boolean(beyondDisclosure()) && Boolean(beyondButton())
    && beyondButton().classes.has('los-btn--tertiary')
    && root().allText().includes('1 concept beyond depth 2, named below'));
  check('no depth-3 control is offered at depth 2',
    !root().find('los-btn').some((control) => /depth 3/i.test(control.allText()))
    && !/depth 3/i.test(root().find('los-atlas-focused-scope')[0]?.allText() ?? ''));
  const beyond = beyondDisclosure();
  if (beyond) { beyond.open = true; beyond.fire('toggle'); }
  check('opening the Beyond depth 2 disclosure flips remainderOpen',
    view().remainderOpen === true);
  if (beyondButton()) beyondButton().fire('click');
  await tick();
  check('a named beyond-depth concept navigates to that concept',
    view().state.concept === 'concept-probability-foundations');
  view().go({ concept: 'concept-bayes', lens: 'prerequisites', depth: 2 });
  await tick();

  view().go({ concept: 'concept-unassigned', depth: 1 });
  await tick();
  check('depth 1 offers no further action when there is no depth remainder',
    view().state.depth === 1 && !furtherAction());

  view().showConceptOverview(null);
  await tick();
  const picker = () => root().find('los-atlas-domain-filter')[0];
  const rail = () => root().find('los-atlas-place-rail')[0];
  const recent = () => rail().findText('los-btn', 'Recently visited');
  check('the compact picker offers Recently visited and every rail choice exposes its state',
    picker().children.some((option) => option.getAttribute('value') === '__recent__'
      && option.allText() === 'Recently visited')
    && rail().find('los-btn').every((control) => control.hasAttribute('aria-pressed'))
    && recent().getAttribute('aria-pressed') === 'false');

  picker().value = '__recent__';
  picker().fire('change');
  await tick();
  check('selecting Recently visited renders its heading and synchronizes both controls',
    view().concepts.recentsOnly && picker().value === '__recent__'
    && recent().getAttribute('aria-pressed') === 'true'
    && root().find('los-atlas-browser-content')[0].children.some(
      (node) => node.tag === 'h2' && node.allText() === 'Recently visited'));
  picker().value = 'mathematics';
  picker().fire('change');
  await tick();
  check('the compact picker still switches from recents to a domain',
    !view().concepts.recentsOnly && view().concepts.domain === 'mathematics'
    && picker().value === 'mathematics');
  recent().fire('click');
  await tick();
  check('the rail enters the same recents state as the compact picker',
    view().concepts.recentsOnly && picker().value === '__recent__'
    && recent().getAttribute('aria-pressed') === 'true');
  check('all preview, browse, map and return actions are read only', calls.envelopes.length === 0);
  plugin.onunload();

  heading('Atlas audit: search reaches its result, the map leads, and Back is exact');
  {
    const audit = await boot();
    await audit.plugin.nav.openAtlas();
    const leaf = audit.app.workspace.getLeavesOfType(VIEW.atlas)[0];
    const page = () => browserDom(leaf.view.contentEl);
    const field = page().find('los-atlas-search-input')[0];
    field.value = 'Bayes'; field.fire('input');
    const refine = page().find('los-atlas-refine')[0];
    check('filters are one labelled group after the results, not nine controls before them (ATL-01, ATL-03)',
      refine?.tag === 'details' && refine.allText().includes('Reset filters')
      && page().children.indexOf(page().find('los-atlas-search-results')[0]) < page().children.indexOf(refine)
      && !page().find('los-atlas-controls')[0].find('los-atlas-filter-select').length
      && !page().find('los-atlas-controls')[0].find('los-atlas-module-filter').length);
    field.fire('keydown', { key: 'Enter' });
    const first = page().find('los-atlas-search-results')[0].find('los-atlas-concept-select')[0];
    check('Enter in the search moves to the first result in one key (ATL-03)',
      Boolean(first) && global.document.activeElement === first);
    const map = page().find('los-atlas-search-results')[0].find('los-atlas-concept-seed')
      .find((row) => row.getAttribute('data-concept-id') === 'concept-bayes');
    check('the map action is named for what it opens (ATL-02)',
      map?.allText() === 'Open map' && map.getAttribute('aria-label') === 'Open concept map: Bayes theorem');
    map.focus(); map.fire('click');
    await waitFor(() => leaf.view.state.concept === 'concept-bayes');
    check('opening a map focuses its heading and names the results Back returns to (ATL-04)',
      global.document.activeElement === page().find('los-atlas-focus-title')[0]
      && Boolean(page().findText('los-btn', 'Back to results for “Bayes”')));
    check('the native tab names the concept, so two Atlas tabs differ (PRA-06)',
      leaf.view.getDisplayText() === 'Bayes theorem · Atlas');
    check('the concept heading carries jump links to definition, sources and practice (ATL-05)',
      ['definition', 'sources', 'practice'].every((key) => page().find('los-atlas-quick-links')[0]
        ?.find('los-btn').some((control) => control.getAttribute('data-atlas-jump') === key)));
    check('a concept with no definition names its linked reference note as the next read, inventing none (ATL-06)',
      Boolean(page().findText('los-btn', 'Read Fixture probability reference'))
      && page().allText().includes('No definition is recorded yet'));
    const units = page().find('los-atlas-evidence-unit');
    const unitTitles = units.map((unit) => unit.find('los-atlas-evidence-unit-title')[0]?.allText());
    check('sources name each unit once, the most specific first, with its stages beneath (ATL-07)',
      units.length >= 1 && new Set(unitTitles).size === unitTitles.length
      && units.every((unit, index) => index === 0
        || unit.find('los-item').length + (unit.find('los-atlas-disclosure').length ? 2 : 0)
          >= units[index - 1].find('los-item').length));
    page().findText('los-btn', 'Back to results for “Bayes”').fire('click');
    await waitFor(() => leaf.view.state.concept === null);
    const reopened = page().find('los-atlas-search-results')[0]?.find('los-atlas-concept-seed')
      .find((row) => row.getAttribute('data-concept-id') === 'concept-bayes');
    check('Back restores the search and lands on the exact control that opened the map (ATL-04)',
      page().find('los-atlas-search-input')[0].value === 'Bayes' && Boolean(reopened)
      && global.document.activeElement === reopened && leaf.view.getDisplayText() === 'LearningOS · Atlas');
    const filterSelect = page().find('los-atlas-filter-select')
      .find((sel) => sel.getAttribute('data-atlas-filter') === 'evidence');
    if (filterSelect) {
      filterSelect.value = 'missing';
      filterSelect.fire('change');
      await tick();
    }
    const filterList = page().find('los-atlas-filter-results')[0];
    check('Atlas search with active connection filters does not repeat concept rows below Concept results',
      page().find('los-atlas-search-results')[0].find('los-atlas-concept-select').length === 1
      && !filterList?.find('los-btn').some((btn) => (btn.getAttribute('data-row-key') ?? '').startsWith('concept:'))
      && Boolean(filterList?.find('los-btn').some((btn) => Boolean(btn.getAttribute('data-relation-id')))));
    check('the audited Atlas paths write nothing', audit.calls.envelopes.length === 0);
    audit.plugin.onunload();
  }

  /* LG-02: the registry's descriptive projection reaches the inspector —
   * a bounded description, its domain hints, pinned evidence quotes, and the
   * replacement a deprecated row names — with no second knowledge graph. The
   * patch is in memory; the checked-in fixture keeps its description-free
   * Bayes concept so the ATL-06 fallback above still has a subject. */
  {
    const lg = await boot({ patchManifest(manifest) {
      const bayes = manifest.records.find((row) => row.id === 'concept-bayes');
      bayes.description = 'Measures how a prior belief moves once evidence arrives.';
      bayes.domain_hints = ['probability', 'statistics'];
      bayes.description_evidence = [{
        source_id: 'source-fixture-book', material_relpath: 'materials/Books/fixture.pdf',
        file_sha256: 'a'.repeat(64), page: 2,
        quote: 'The posterior is proportional to the likelihood times the prior.',
      }];
      const retired = manifest.records.find((row) => row.id === 'concept-frequentist-inference');
      retired.deprecated = true;
      retired.replaced_by = 'concept-bayes';
    } });
    await lg.plugin.nav.openAtlas({ concept: 'concept-bayes' });
    const inspector = () => lg.app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl
      .find('los-atlas-inspector')[0];
    await waitFor(() => Boolean(inspector()));
    check('LG-02: the registry description is the definition and its domain hints are named',
      inspector().allText().includes('Measures how a prior belief moves once evidence arrives.')
      && inspector().allText().includes('Domain hints: probability · statistics'));
    check('LG-02: description evidence is the pinned quote, with a way to open its source',
      inspector().allText().includes('The posterior is proportional to the likelihood times the prior.')
      && inspector().findText('los-btn', 'Open source'));
    lg.app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl
      .find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id')
        === 'concept-bayes--contrasts-with--concept-frequentist-inference')
      .fire('click');
    await waitFor(() => inspector().allText().includes('Selected connection'));
    check('LG-02: a deprecated endpoint is named as retired, with the registry replacement',
      inspector().allText().includes('concept-frequentist-inference is deprecated')
      && inspector().allText().includes('Bayes theorem'));
    check('LG-02: reading the projection writes nothing', lg.calls.envelopes.length === 0);
    lg.plugin.onunload();
  }
};
