'use strict';

/* Result completeness in Study Desk Atlas (#33 and #34):
 * - #33: Atlas search reveals matches past 12 via Show more / Show all with
 *   accurate visible counts, stable order, alias matches, and keyboard focus.
 * - #34: Concept page same-lecture peers expose every peer past 12 on demand,
 *   keeping explicit relations excluded and the non-ordering disclaimer intact. */

const { boot, VIEW, check, heading, waitFor } = require('./support');
const { browserDom } = require('./browser-dom');

function addSyntheticConcepts(manifest, count) {
  manifest.records = manifest.records ?? [];
  manifest.module_concept_edges = manifest.module_concept_edges ?? [];
  manifest.indexes = manifest.indexes ?? {};
  manifest.indexes.concept_to_modules = manifest.indexes.concept_to_modules ?? {};
  for (let i = 1; i <= count; i += 1) {
    const pad = String(i).padStart(2, '0');
    const id = `concept-synth-${pad}`;
    // First 12 match "exact12", first 13 match "edge13", all match "bulk54" (last 4 by alias only).
    const aliasOnly = i > count - 4;
    const tags = [
      i <= 12 ? 'exact12' : '',
      i <= 13 ? 'edge13' : '',
      aliasOnly ? '' : 'bulk54',
    ].filter(Boolean).join(' ');
    manifest.records.push({
      id,
      type: 'concept',
      title: `Synthetic Idea ${pad}${tags ? ` (${tags})` : ''}`,
      path: 'knowledge/concepts.yaml',
      aliases: aliasOnly ? [`alias-bulk54-${pad}`] : [],
      deprecated: false,
    });
    manifest.indexes.concept_to_modules[id] = ['module-fixture-m2'];
    manifest.module_concept_edges.push({
      module_id: 'module-fixture-m2',
      concept_id: id,
      evidence: [{
        kind: 'stage-concept',
        study_map_id: 'study-map-fixture-sad-l04',
        unit_id: 'unit-fixture-sad-l04',
        stage_id: 'stage-fixture-foundations',
      }],
    });
  }
}

module.exports = async function run() {
  heading('Everyday study · lecture placements, scope, paths and identity');
  {
    const { plugin } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest(manifest) {
        addSyntheticConcepts(manifest, 3);
        // The same peer is co-taught in two courses. A separate prerequisite reaches
        // Probability by a second recorded branch, without becoming an unordered peer.
        manifest.indexes.concept_to_modules['concept-synth-01'].push('module-fixture-aml');
        manifest.module_concept_edges.push({
          module_id: 'module-fixture-aml', concept_id: 'concept-synth-01',
          evidence: [{ kind: 'stage-concept', unit_id: 'unit-fixture-aml-l04', study_map_id: 'study-map-fixture-aml-l04', stage_id: 'stage-fixture-aml-bayes' }],
        });
        const edge = manifest.relations.find((row) => row.type === 'requires');
        manifest.relations.push(
          { ...edge, from: 'concept-bayes', to: 'concept-synth-03' },
          { ...edge, from: 'concept-synth-03', to: 'concept-wahrscheinlichkeit' },
        );
      },
    });
    try {
      const leaf = await plugin.nav.openAtlas({ concept: 'concept-bayes', depth: 2 });
      const root = browserDom(leaf.view.contentEl);
      const far = root.find('sd-atlas-far')[0];
      check('two independent intermediate concepts are both named for the same endpoint',
        far?.find('sd-concept-chips').some((row) =>
          row.allText().includes('Conditional probability') && row.allText().includes('Synthetic Idea 03')), far?.allText() || root.allText().slice(0, 360));
      const peers = root.find('sd-atlas-tray').find((node) => node.allText().includes('Also in the same lecture'));
      const labels = peers?.find('sd-placement').map((el) => el.text) ?? [];
      check('a peer in two courses appears in both named lectures, with a unique peer count',
        labels.some((label) => label.includes('Classification'))
        && labels.some((label) => label.includes('Probability & Bayes'))
        && peers.find('sd-concept-chip').filter((el) => el.getAttribute('data-peer-concept') === 'concept-synth-01').length === 2
        && !peers.allText().includes('Synthetic Idea 03'), labels.join(' / '));
    } finally { plugin.onunload(); }
  }
  {
    const { app, plugin, calls } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest(manifest) {
        const edge = manifest.module_concept_edges.find((row) =>
          row.concept_id === 'concept-bayes' && row.module_id === 'module-fixture-m2');
        const early = { ...edge.evidence[0], unit_id: 'unit-fixture-sad-l02' };
        edge.evidence.push(early, { ...early, stage_id: 'stage-l02-start' });
        const exam = manifest.units.find((row) => row.id === 'unit-fixture-analysis');
        exam.kind = 'exam-block';
        edge.evidence.push({ ...early, unit_id: exam.id });
        const idea = manifest.garden_entries[0];
        manifest.garden_entries.push({ ...idea, id: 'garden-fixture-similar', title: idea.title + ' again' });
      },
    });
    try {
      const leaf = await plugin.nav.openAtlas({ module: 'module-fixture-m2' });
      const root = browserDom(leaf.view.contentEl);
      const input = () => root.find('sd-search-input')[0];
      const search = (value) => { input().value = value; input().fire('input'); };
      const index = () => root.find('sd-index-item');
      const rows = () => root.find('sd-atlas-list-row');
      const before = calls.envelopes.length;
      const total = root.find('sd-atlas-node-card').length;
      search('Satz von Bayes');
      check('Map locates an alias without removing the surrounding concepts',
        total > 1 && root.find('sd-atlas-node-card').length === total
        && root.find('sd-atlas-node-card').filter((n) => n.classes.has('is-found')).length === 1);
      root.findText('los-filter-tab', 'List').fire('click');
      check('List keeps the alias, both ordinary placements, one identity and no exam duplicates',
        input().value === 'Satz von Bayes' && rows().length === 2 && index().length === 2
        && index().every((n) => n.find('sd-index-count')[0].text === '1')
        && root.find('sd-placement').map((n) => n.text).join() === 'Introduced here,Used again'
        && root.find('sd-facts')[0].allText().includes('2 concepts'), root.allText().slice(0, 420));
      search('bedingte Wahrscheinlichkeit');
      check('one matching lecture leaves no dead destinations', index().length === 0 && rows().length === 1);
      search('definitely absent');
      check('zero matches remove both headings and index', !index().length && !rows().length && !root.find('sd-placement').length);
      root.findText('los-btn', 'Clear search').fire('click');
      check('Clear restores all rows, headings, counts and search focus',
        index().length === 2 && rows().length === 3 && global.document.activeElement === input());
      await plugin.nav.openAtlas({ concept: 'concept-bayes', depth: 2 });
      check('distance two names the prerequisite branch and excludes semantic links',
        root.find('sd-atlas-far')[0]?.allText().includes('Two steps before')
        && root.find('sd-atlas-far')[0]?.allText().includes('via Conditional probability')
        && !root.find('sd-atlas-far')[0]?.allText().includes('Frequentist inference'));
      const info = root.find('sd-atlas-rel-inspect').map((n) => n.getAttribute('aria-label'));
      check('connection labels distinguish the actual endpoints', info.length > 1 && new Set(info).size === info.length);
      await plugin.nav.openAtlas({ concept: 'concept-wahrscheinlichkeit', depth: 2 });
      check('the reverse traversal names the intermediate dependent', root.find('sd-atlas-far')[0]?.allText().includes('Two steps after')
        && root.find('sd-atlas-far')[0]?.allText().includes('via Conditional probability'));
      await plugin.nav.openAtlas({ concept: null });
      check('the complete topic directory starts behind a single named disclosure',
        !root.find('sd-topic-directory')[0]?.open && root.allText().includes('Browse all topics'));
      const garden = await plugin.nav.openGarden();
      browserDom(garden.view.contentEl);
      garden.view.setFilter('review-due');
      await plugin.nav.openGarden('garden-fixture-similar');
      check('a Garden deep link reveals the exact seed through an incompatible filter',
        global.document.activeElement?.getAttribute('data-garden-seed') === 'garden-fixture-similar');
      check('browsing these destinations never writes evidence', calls.envelopes.length === before);
    } finally { plugin.onunload(); }
  }

  heading('#33 Atlas search exposes every match past 12 (0, 12, 13, 50+, alias-only) with focus');
  {
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest: (manifest) => addSyntheticConcepts(manifest, 54),
    });
    try {
      await plugin.nav.openAtlas({});
      const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
      browserDom(view().contentEl);
      const root = () => view().contentEl;
      const input = () => root().find('sd-atlas-search-input')[0];
      const results = () => root().find('sd-atlas-search-results')[0];
      const rows = () => results().find('sd-atlas-list-row');
      const setQuery = (text) => {
        input().value = text;
        input().fire('input');
      };

      // 0 matches
      setQuery('zzz-no-such-concept');
      check('0 matches announces 0 and renders no Show more button',
        results().allText().includes('No concept, other name or topic matches “zzz-no-such-concept”.')
        && rows().length === 0 && results().find('sd-atlas-search-more').length === 0);

      // Exact boundary: 12 matches
      setQuery('exact12');
      check('12 matches shows all 12 without a Show more footer',
        results().allText().includes('12 concepts matching “exact12”')
        && rows().length === 12 && results().find('sd-atlas-search-more').length === 0);

      // Boundary: 13 matches
      setQuery('edge13');
      check('13 matches shows 12 of 13 and offers Show 1 more',
        results().allText().includes('Showing 12 of 13 concepts matching “edge13”')
        && rows().length === 12
        && results().findText('los-btn', 'Show 1 more') !== null
        && results().findText('los-btn', 'Show all 13') === null);
      const first12Edge13 = rows().map((node) => node.getAttribute('data-preview-concept'));
      const show1 = results().findText('los-btn', 'Show 1 more');
      show1.focus();
      show1.fire('click');
      check('Show 1 more reveals the 13th row in stable order, updates the count, and moves focus to row 13',
        rows().length === 13
        && rows().slice(0, 12).map((node) => node.getAttribute('data-preview-concept')).join() === first12Edge13.join()
        && results().allText().includes('13 concepts matching “edge13”')
        && results().find('sd-atlas-search-more').length === 0
        && input().value === 'edge13'
        && global.document.activeElement === rows()[12]);

      // Large set: 54 matches including 4 alias-only matches at the end
      setQuery('bulk54');
      check('54 matches shows 12 of 54 and offers Show 12 more and Show all 54',
        results().allText().includes('Showing 12 of 54 concepts matching “bulk54”')
        && rows().length === 12
        && results().findText('los-btn', 'Show 12 more') !== null
        && results().findText('los-btn', 'Show all 54') !== null);
      const first12Bulk = rows().map((node) => node.getAttribute('data-preview-concept'));
      const show12 = results().findText('los-btn', 'Show 12 more');
      show12.focus();
      show12.fire('click');
      check('Show 12 more expands to 24 of 54, preserves order and query, and focuses row 13',
        rows().length === 24
        && rows().slice(0, 12).map((node) => node.getAttribute('data-preview-concept')).join() === first12Bulk.join()
        && results().allText().includes('Showing 24 of 54 concepts matching “bulk54”')
        && input().value === 'bulk54'
        && global.document.activeElement === rows()[12]);

      const showAll = results().findText('los-btn', 'Show all 54');
      showAll.focus();
      showAll.fire('click');
      check('Show all 54 reveals every result including alias-only matches beyond 12 and focuses row 25',
        rows().length === 54
        && results().allText().includes('54 concepts matching “bulk54”')
        && results().find('sd-atlas-search-more').length === 0
        && rows().some((node) => node.allText().includes('Also called alias-bulk54-54.'))
        && global.document.activeElement === rows()[24]);

      // Opening a concept beyond row 12 works directly.
      const lastId = rows()[53].getAttribute('data-preview-concept');
      rows()[53].fire('click');
      await waitFor(() => view().getState().concept === lastId);
      check('activating a revealed alias-only result beyond 12 opens that concept',
        view().getState().concept === 'concept-synth-54', String(view().getState().concept));
    } finally {
      plugin.onunload();
    }
  }

  heading('#34 Concept page exposes all same-lecture peers past 12 (12/13 boundary and 16 peers)');
  {
    const runPeersCheck = async (extraPeerCount, label) => {
      const { app, plugin } = await boot({
        settings: { uiDesign: 'study-desk', pinHome: false },
        patchManifest(manifest) {
          // Place a dedicated focal concept + N same-lecture peers + 1 explicit prerequisite in a fresh unit.
          manifest.records.push({
            id: 'concept-focal', type: 'concept', title: 'Focal Idea',
            path: 'knowledge/concepts.yaml', aliases: [], deprecated: false,
          });
          manifest.records.push({
            id: 'concept-explicit-pre', type: 'concept', title: 'Explicit Prereq',
            path: 'knowledge/concepts.yaml', aliases: [], deprecated: false,
          });
          manifest.indexes.concept_to_modules['concept-focal'] = ['module-fixture-m2'];
          manifest.indexes.concept_to_modules['concept-explicit-pre'] = ['module-fixture-m2'];
          manifest.module_concept_edges.push(
            {
              module_id: 'module-fixture-m2', concept_id: 'concept-focal',
              evidence: [{ kind: 'stage-concept', study_map_id: 'study-map-fixture-sad-l04', unit_id: 'unit-synth-peers', stage_id: 'stage-synth-1' }],
            },
            {
              module_id: 'module-fixture-m2', concept_id: 'concept-explicit-pre',
              evidence: [{ kind: 'stage-concept', study_map_id: 'study-map-fixture-sad-l04', unit_id: 'unit-synth-peers', stage_id: 'stage-synth-1' }],
            },
          );
          manifest.relations = manifest.relations ?? [];
          manifest.relations.push({
            from: 'concept-focal', to: 'concept-explicit-pre', type: 'requires',
            source: 'source-fixture-book', origin: 'pilot',
            status: 'active', pinned: false, status_reason: null,
            evidence_disputed: false, evidence_state: 'missing',
            context: 'Explicit prerequisite should never appear as an unordered peer.',
            evidence: [],
          });
          for (let i = 1; i <= extraPeerCount; i += 1) {
            const pad = String(i).padStart(2, '0');
            const id = `concept-peer-${pad}`;
            manifest.records.push({
              id, type: 'concept', title: `Lecture Peer ${pad}`,
              path: 'knowledge/concepts.yaml', aliases: [], deprecated: false,
            });
            manifest.indexes.concept_to_modules[id] = ['module-fixture-m2'];
            manifest.module_concept_edges.push({
              module_id: 'module-fixture-m2', concept_id: id,
              evidence: [{ kind: 'stage-concept', study_map_id: 'study-map-fixture-sad-l04', unit_id: 'unit-synth-peers', stage_id: 'stage-synth-1' }],
            });
          }
        },
      });
      try {
        await plugin.nav.openAtlas({ concept: 'concept-focal' });
        const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
        browserDom(view().contentEl);
        const root = () => view().contentEl;
        const tray = () => root().find('sd-atlas-tray').find((node) => node.allText().includes('Also in the same lecture'));
        const peerChips = () => tray().find('sd-concept-chip').filter((node) => node.getAttribute('data-peer-concept'));
        const toggle = () => tray().find('sd-concept-chip-more')[0];

        check(`${label}: counts ${extraPeerCount} peers, excludes explicit prerequisite, and states non-ordering`,
          tray().allText().includes(`Also in the same lecture (${extraPeerCount})`)
          && tray().allText().includes('They share a lecture with it. That says nothing about the order.')
          && !tray().allText().includes('Explicit Prereq'));

        if (extraPeerCount <= 12) {
          check(`${label}: renders all ${extraPeerCount} peers with no expansion button`,
            peerChips().length === extraPeerCount && !toggle());
        } else {
          const remaining = extraPeerCount - 12;
          check(`${label}: starts with 12 names and offers the other ${remaining}`,
            peerChips().length === 12 && toggle()?.text === `Show ${remaining} more here`
            && toggle().getAttribute('aria-expanded') === 'false', toggle()?.text);
          toggle().focus();
          toggle().fire('click');
          check(`${label}: expanding shows all ${extraPeerCount} peers, moves focus to chip 13, and offers Show fewer`,
            peerChips().length === extraPeerCount
            && global.document.activeElement === peerChips()[12]
            && toggle()?.text === 'Show fewer'
            && toggle().getAttribute('aria-expanded') === 'true');
          toggle().focus();
          toggle().fire('click');
          check(`${label}: Show fewer collapses back to 12 and returns focus to the control`,
            peerChips().length === 12
            && toggle()?.text === `Show ${remaining} more here`
            && global.document.activeElement === toggle());
        }
      } finally {
        plugin.onunload();
      }
    };

    await runPeersCheck(12, '12 peers');
    await runPeersCheck(13, '13 peers');
    await runPeersCheck(16, '16 peers');
  }

  heading('Phase B4: Topic-first Atlas, multi-topic concepts, Unassigned group, Courses memory, and D10');
  {
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
    });
    try {
      await plugin.nav.openAtlas({});
      const leaf = () => app.workspace.getLeavesOfType(VIEW.atlas)[0];
      const view = () => leaf().view;
      const root = () => browserDom(view().contentEl);

      // Lands on Topics with thematic groups -> topic cards + explicit Unassigned group.
      const topicCards = () => root().find('sd-atlas-topic-card');
      const probCard = () => topicCards().find((node) => node.getAttribute('data-topic-id') === 'topic-probability');
      const mlCard = () => topicCards().find((node) => node.getAttribute('data-topic-id') === 'topic-statistical-learning');
      const unassigned = () => root().find('sd-atlas-topic-unassigned')[0];
      check('Atlas lands on Topics showing thematic groups, topic cards, and explicit Unassigned concepts',
        topicCards().length === 2
        && Boolean(probCard()) && Boolean(mlCard())
        && root().find('sd-atlas-mod-card').length === 0
        && Boolean(unassigned()) && unassigned().allText().includes('Frequentist inference'));

      // Multi-topic concept appears under both topics with the same canonical concept id.
      const probCond = probCard().find('sd-concept-chip').find((node) =>
        node.getAttribute('data-topic-concept') === 'concept-bedingte-wahrscheinlichkeit');
      const mlCond = mlCard().find('sd-concept-chip').find((node) =>
        node.getAttribute('data-topic-concept') === 'concept-bedingte-wahrscheinlichkeit');
      check('multi-topic concept appears under both topics with the same canonical id',
        Boolean(probCond) && Boolean(mlCond));

      // Topic-aware search finds concepts by topic title as well as concept label/alias.
      const input = root().find('sd-atlas-search-input')[0];
      input.value = 'Classical ML';
      input.fire('input');
      const results = root().find('sd-atlas-search-results')[0];
      check('Atlas search matches topic titles and surfaces multi-topic concepts',
        results.allText().includes('Conditional probability')
        && results.allText().includes('Logistic regression'));
      input.value = '';
      input.fire('input');

      // Opening the multi-topic concept shows primary topic kicker + clickable "Also in" secondary topic.
      mlCond.fire('click');
      await waitFor(() => view().getState().concept === 'concept-bedingte-wahrscheinlichkeit');
      check('concept page names its first topic and every other topic beside it',
        root().find('sd-atlas-primary-topic')[0]?.allText() === 'Probability'
        && root().find('sd-atlas-topic-tag').map((node) => node.allText()).join('|') === 'Statistical & Classical ML');

      // Clicking a secondary topic tag jumps to that focused topic on Atlas Home; Back returns to the concept.
      const secTag = root().find('sd-atlas-topic-tag')[0];
      secTag.fire('click');
      await waitFor(() => view().getState().concept === null);
      check('clicking another topic opens Atlas Topics focused on that topic',
        view().concepts.homeAxis === 'topics'
        && view().concepts.selectedTopic === 'topic-statistical-learning'
        && root().findText('sd-title', 'Statistical & Classical ML') !== null);
      await plugin.router.movePaneHistory(leaf(), 'back');
      await waitFor(() => view().getState().concept === 'concept-bedingte-wahrscheinlichkeit');
      check('Back returns to the concept page after jumping to a topic',
        view().getState().concept === 'concept-bedingte-wahrscheinlichkeit');

      // D10: unassigned concept with zero recorded prerequisites shows honest "No prerequisite recorded."
      await plugin.nav.openAtlas({ concept: 'concept-frequentist-inference' });
      await waitFor(() => view().getState().concept === 'concept-frequentist-inference');
      check('D10: unassigned concept with no recorded prerequisites says so for its order, its topic and its definition',
        root().find('sd-atlas-hood')[0].allText().includes('No prerequisite recorded.')
        && root().allText().includes('No topic recorded yet.')
        && root().allText().includes('No definition is written for this concept yet.'));

      // A1: searching "Probability" ranks exact concept title "Probability" FIRST,
      // ahead of partial title ("Conditional probability") and topic-only matches ("Bayes theorem").
      await plugin.nav.openAtlas({ concept: null, module: null });
      await waitFor(() => view().getState().concept === null);
      if (view().concepts.selectedTopic) root().findText('sd-crumb', 'Atlas').fire('click');
      await waitFor(() => view().concepts.selectedTopic === null);
      const searchInput = () => root().find('sd-atlas-search-input')[0];
      searchInput().value = 'Probability';
      searchInput().fire('input');
      await waitFor(() => root().find('sd-atlas-search-results')[0]?.find('sd-atlas-list-row').length >= 3);
      const rankedIds = root().find('sd-atlas-search-results')[0].find('sd-atlas-list-row')
        .map((row) => row.getAttribute('data-preview-concept'));
      check('A1: searching "Probability" ranks exact concept title first, before partial title and topic-only matches',
        rankedIds[0] === 'concept-wahrscheinlichkeit'
        && rankedIds.indexOf('concept-bedingte-wahrscheinlichkeit') < rankedIds.indexOf('concept-bayes'),
        JSON.stringify(rankedIds));
      searchInput().value = '';
      searchInput().fire('input');
      await waitFor(() => root().find('sd-atlas-topic-card').length > 0);

      // Switching to Courses is remembered per pane across concept navigation and Back.
      root().findText('los-filter-tab', 'Courses').fire('click');
      check('Courses switch renders module cards and updates pane axis',
        view().concepts.homeAxis === 'courses' && root().find('sd-atlas-mod-card').length > 0);
      await plugin.nav.openAtlas({ concept: 'concept-bayes' });
      await waitFor(() => view().getState().concept === 'concept-bayes');
      // Navigate back via breadcrumb to Atlas Home — Courses choice stays remembered in this pane!
      root().findText('sd-crumb', 'Atlas').fire('click');
      await waitFor(() => view().getState().concept === null);
      check('last Topics/Courses choice is remembered per pane when returning to Atlas Home',
        view().concepts.homeAxis === 'courses' && root().find('sd-atlas-mod-card').length > 0);
    } finally {
      plugin.onunload();
    }
  }

  heading('Track 3-I: Study Desk Atlas excludes deprecated & missing endpoints from live counts, gap payload, unassigned, and relation picker');
  {
    const runTrack3ICheck = async (includeMissingEndpoint, label) => {
      const sentAi = [];
      const { app, plugin } = await boot({
        settings: {
          uiDesign: 'study-desk',
          pinHome: false,
          showAiRecommendation: true,
          atlasRecentConcepts: ['concept-frequentist-inference', 'concept-bayes'],
        },
        patchManifest(manifest) {
          // Deprecate concept-frequentist-inference (which is unassigned in fixture-vault) and retract its relation.
          const retired = manifest.records.find((r) => r.id === 'concept-frequentist-inference');
          retired.deprecated = true;
          retired.replaced_by = 'concept-bayes';
          retired.domain_hints = ['statistics'];
          const rel = manifest.relations.find((r) => r.to === 'concept-frequentist-inference' || r.from === 'concept-frequentist-inference');
          rel.status = 'retracted';
          rel.status_reason = 'Superseded in Track 3-I regression';
          // Add one live unassigned concept with no definition to verify live gaps still count it.
          manifest.records.push({
            id: 'concept-live-unassigned',
            type: 'concept',
            title: 'Live Unassigned Concept',
            path: 'knowledge/concepts.yaml',
            aliases: [],
            deprecated: false,
          });
          if (includeMissingEndpoint) {
            manifest.relations.push({
              from: 'concept-bayes',
              type: 'applies-in',
              to: 'concept-missing-endpoint',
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
          }
        },
      });
      plugin.askAiScoped = async (request, context) => { sentAi.push({ request, context }); return request; };
      try {
        const liveCount = plugin.store.of('concept').length;
        const expectedNoDef = plugin.store.of('concept').filter((r) => !String(r.description || '').trim()).length;
        await plugin.nav.openAtlas({});
        const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
        const root = () => browserDom(view().contentEl);

        const factsText = root().find('sd-facts')[0]?.allText() ?? '';
        const unassigned = root().find('sd-atlas-topic-unassigned')[0];
        const unassignedChips = unassigned ? unassigned.find('sd-concept-chip').map((n) => n.getAttribute('data-topic-concept')) : [];
        const recentText = root().find('sd-atlas-recents')[0]?.allText() ?? '';

        check(`${label}: headline counts live concepts only (${liveCount}) and unassigned lists only live unassigned concepts`,
          factsText.includes(`${liveCount} concepts`)
          && factsText.includes('1 without a topic')
          && unassignedChips.length === 1
          && unassignedChips[0] === 'concept-live-unassigned'
          && !recentText.includes('concept-frequentist-inference')
          && !recentText.includes('Frequentist inference'),
          factsText);

        const gapText = root().find('sd-atlas-home-side')[0]?.allText() ?? '';
        check(`${label}: authoring-gap counts exclude deprecated/missing endpoints`,
          gapText.includes(`${expectedNoDef} concepts without a definition`)
          && gapText.includes('1 concept not connected yet')
          && gapText.includes('1 concept without a topic'),
          gapText);

        root().find('sd-side-row').find((row) => row.allText().includes('Ask the agent to fill this in')).fire('click');
        check(`${label}: atlas-gaps AI payload reports live-only no_definition_count and isolated_count`,
          sentAi.length === 1
          && sentAi[0].context.kind === 'atlas-gaps'
          && sentAi[0].context.no_definition_count === String(expectedNoDef)
          && sentAi[0].context.isolated_count === '1',
          JSON.stringify(sentAi[0]));

        // Courses axis headline count also reflects live concepts only.
        root().findText('los-filter-tab', 'Courses').fire('click');
        const coursesFacts = root().find('sd-facts')[0]?.allText() ?? '';
        check(`${label}: Courses headline counts live concepts only (${liveCount})`,
          coursesFacts.includes(`${liveCount} concepts`), coursesFacts);

        // Open Add connection -> Subject picker opens immediately with empty query and excludes deprecated & missing endpoints.
        root().findText('los-btn', 'Add a connection').fire('click');
        const emptyPickerTexts = root().find('los-atlas-editor-result').map((btn) => btn.allText());
        check(`${label}: empty-query relation-editor picker excludes deprecated and missing endpoints`,
          root().find('los-atlas-editor-picker').length === 1
          && !emptyPickerTexts.includes('concept-frequentist-inference')
          && !emptyPickerTexts.includes('Frequentist inference')
          && !emptyPickerTexts.includes('concept-missing-endpoint')
          && emptyPickerTexts.includes('Live Unassigned Concept'),
          JSON.stringify(emptyPickerTexts));

        // History, replacement, and diagnostics stay intact on classic Diagnostics lens.
        await plugin.nav.openAtlas({ lens: 'diagnostics' });
        const diagText = root().allText();
        check(`${label}: Diagnostics preserves deprecated and missing endpoints`,
          diagText.includes('concept-frequentist-inference')
          && (!includeMissingEndpoint || diagText.includes('concept-missing-endpoint')));
      } finally {
        plugin.onunload();
      }
    };

    await runTrack3ICheck(false, 'valid-retired');
    await runTrack3ICheck(true, 'malformed-missing');
  }

  heading('An arranged map says when it is older than his data');
  for (const old of [true, false]) {
    const { app, plugin } = await boot({
      settings: { uiDesign: 'study-desk', pinHome: false },
      patchManifest: (manifest) => {
        addSyntheticConcepts(manifest, 2);
        manifest.atlas_boards = [{
          kind: 'module', id: 'module-fixture-m2', title: 'M2', concept_count: 2, relation_count: 0,
          parent_kind: null, parent_id: null,
          template_path: 'generated/atlas/templates/module/module-fixture-m2.canvas',
          working_path: 'boards/atlas/module/module-fixture-m2.canvas', sha256: 'f'.repeat(64),
        }];
      },
    });
    try {
      await plugin.nav.openAtlas({});
      const view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
      browserDom(view.contentEl);
      view.atlasBoardIsOld = async () => old;
      for (const [where, state] of [['the overview', { module: null }], ['the course map', { module: 'module-fixture-m2' }]]) {
        view.go({ concept: null, lens: 'prerequisites', ...state });
        const said = () => view.contentEl.find('los-board-age').map((place) => place.allText()).join(' ');
        await waitFor(() => false, 20); // the screen before has to be gone first
        // On the overview the canvases wait in a fold; their age is looked up once it opens.
        const fold = view.contentEl.find('sd-fold').find((node) => node.allText().includes('Boards to arrange'));
        if (where === 'the overview') { fold.open = true; fold.fire('toggle'); await waitFor(() => false, 20); }
        check(`${where} ${old ? 'says it and offers the refresh' : 'says nothing when the map is current'}`,
          old ? said().includes('Your data has changed since this map was drawn.')
            && said().includes('Refresh board') : said().trim() === '');
      }
    } finally {
      await plugin.onunload?.();
    }
  }
};
