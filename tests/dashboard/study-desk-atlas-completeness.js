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
        results().allText().includes('0 concepts matching “zzz-no-such-concept”')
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
        && rows().some((node) => node.allText().includes('matched alias-bulk54-54'))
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
};
