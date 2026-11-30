'use strict';
const { boot, VIEW, tick, check, heading } = require('./support');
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
  root().findText('los-btn', 'Explore').fire('click'); await tick();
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
  root().findText('los-btn', 'Clear filters and search').fire('click'); await tick();
  check('explicit reset recovers the full Atlas inventory from an empty result',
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
};
