'use strict';

/* Issues #31 and #32: the Study Desk Back arrow skipped the Atlas place that
 * opened a record (a filtered note, an alias search) and lost the Source
 * shelves tab and the selected shelf. Back must return to that exact place:
 * route plus the working state on screen (query, domain, tab, shelf, note). */

const { boot, VIEW, check, heading, waitFor } = require('./support');
const { browserDom } = require('./browser-dom');

const choose = (root, key) => root.find('los-domain-choice').find((row) => row.getAttribute('data-los-tab') === key);
const selectNote = (root, id) => root.find('los-domain-select-note').find((row) => row.getAttribute('data-los-tab') === id);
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

    // #31 (1): a note selected in Notes & shelves opens a linked concept.
    await plugin.nav.openAtlas({ lens: 'domains' });
    choose(root(), 'mathematics').fire('click');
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
    check('Back returns to Notes & shelves with the same domain and the same note selected',
      atlas().getState().concept === null && atlas().domains.selected === 'mathematics'
      && atlas().domains.selectedNote === 'note-fixture-probability'
      && root().find('los-domain-inspector').length === 1);
    await plugin.router.movePaneHistory(pane, 'forward');
    await waitFor(() => atlas()?.getState().concept === 'concept-bayes');
    check('Forward goes back to the concept', atlas().getState().lens === 'prerequisites');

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
    browserDom(library().view.contentEl).findText('los-btn', '‹ Topic Packs').fire('click');
    await waitFor(() => plugin.router.snapshot().current.name !== 'topic-pack-detail');
    const afterPack = plugin.router.snapshot().current;
    check('‹ Topic Packs returns to Curated packs, not Note records',
      afterPack.name === 'library-home' && afterPack.collection === 'topic-packs');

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
};

function asFilters() {
  return { domain: '', topic: '', purpose: '', form: '', use: '' };
}
