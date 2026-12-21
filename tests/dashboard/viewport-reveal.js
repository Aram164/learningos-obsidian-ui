'use strict';

/* The focus-and-viewport group (#24 #26 #28 #35 #36): after an explicit
 * action, keyboard focus stays on the same logical control and what the
 * action produced is revealed in its own scroll region. The harness has no
 * layout, so the arithmetic is checked with stub geometry and the journeys
 * are checked in real Obsidian (VERIFICATION.md). */

const { ROOT, VIEW, boot, check, heading, waitFor } = require('./support');
const { createSourceModuleLoader } = require('../source-module-loader');
const { richLecture } = require('./study-desk-materials');
const { browserDom } = require('./browser-dom');

const box = (top, bottom, left = 0, right = 100) => ({ getBoundingClientRect: () => ({ top, bottom, left, right }) });

module.exports = async function run() {
  heading('reveal arithmetic: the smallest move, below the sticky band, top first');
  {
    const { revealDelta, revealInScroller, revealHorizontally } = createSourceModuleLoader(ROOT)('src/accessibility/reveal.ts');
    const view = { viewTop: 100, viewBottom: 500, margin: 8 };
    check('a span already in view does not move', revealDelta({ ...view, top: 150, bottom: 400 }) === 0);
    check('a span below the fold scrolls just enough to show its bottom',
      revealDelta({ ...view, top: 450, bottom: 560 }) === 68);
    check('a span taller than the view keeps its top just below the band',
      revealDelta({ ...view, top: 450, bottom: 1200 }) === 342);
    check('a span above the band scrolls up to sit just below it', revealDelta({ ...view, top: 40, bottom: 90 }) === -68);
    const root = { scrollTop: 300, scrollLeft: 0, ...box(0, 600) };
    revealInScroller(root, box(560, 600), box(600, 680), box(0, 60));
    check('revealInScroller moves the scroller by that delta, below a pinned toolbar', root.scrollTop === 388, String(root.scrollTop));
    const trail = { scrollTop: 0, scrollLeft: 0, ...box(0, 600, 0, 500) };
    revealHorizontally(trail, box(0, 600, 700, 900));
    check('revealHorizontally brings an offscreen column into the trail', trail.scrollLeft === 408, String(trail.scrollLeft));
    const { startDelta } = createSourceModuleLoader(ROOT)('src/accessibility/reveal.ts');
    check('a start already in view stays put', startDelta({ viewTop: 80, viewBottom: 600, top: 200 }) === 0);
    check('a start above the band or at the very bottom moves just below the band',
      startDelta({ viewTop: 80, viewBottom: 600, top: -900 }) === -988 && startDelta({ viewTop: 80, viewBottom: 600, top: 590 }) === 502);
    const flat = { scrollTop: 5, getBoundingClientRect: undefined };
    check('without layout nothing moves', revealInScroller(flat, box(0, 1)) === 0 && flat.scrollTop === 5);
  }

  heading('#24 folding and reopening a Materials group keeps focus on its heading');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest: richLecture });
    try {
      await plugin.nav.openUnit('unit-fixture-sad-l04');
      const view = app.workspace.getLeavesOfType(VIEW.unit)[0].view;
      browserDom(view.contentEl);
      const root = () => view.contentEl;
      root().findText('los-filter-tab', 'Materials').fire('click');
      await waitFor(() => root().find('sd-purpose-head').length > 0);
      const head = () => root().find('sd-purpose-head').find((node) => node.getAttribute('data-los-focus-key') === 'purpose-head:practice');
      head().focus();
      head().fire('click');
      check('folding redraws the list but focus stays on the same group heading',
        head().getAttribute('aria-expanded') === 'false' && global.document.activeElement === head());
      head().fire('click');
      check('reopening keeps focus on the heading and shows the group again',
        head().getAttribute('aria-expanded') === 'true' && global.document.activeElement === head()
        && root().find('sd-purpose').find((node) => node.getAttribute('data-purpose') === 'practice').find('sd-mrow').length > 0);
      // #26: filtering from deep in the list shows the start of the results.
      const proto = Object.getPrototypeOf(view.contentEl);
      proto.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0 });
      const pinned = root().find('sd-mat-pinned')[0];
      const sheet = root().find('sd-mat-sheet')[0];
      view.contentEl.getBoundingClientRect = () => ({ top: 0, bottom: 600, left: 0, right: 800 });
      pinned.getBoundingClientRect = () => ({ top: 0, bottom: 80, left: 0, right: 800 });
      let sheetTop = -900;
      sheet.getBoundingClientRect = () => ({ top: sheetTop, bottom: sheetTop + 2000, left: 0, right: 800 });
      view.contentEl.scrollTop = 1500;
      const stage = root().find('sd-chip-select-input').find((node) => node.getAttribute('aria-label') === 'Stage');
      stage.focus();
      stage.value = '1'; stage.fire('change');
      check('#26 a stage filter chosen deep in the list reveals the start of its results under the toolbar',
        view.contentEl.scrollTop === 1500 - 900 - 80 - 8 && global.document.activeElement === stage, String(view.contentEl.scrollTop));
      sheetTop = 200; view.contentEl.scrollTop = 40;
      stage.value = ''; stage.fire('change');
      check('#26 clearing the filter with the results already in view does not move the page', view.contentEl.scrollTop === 40);
      sheetTop = -300; view.contentEl.scrollTop = 900;
      const search = root().find('sd-mat-search-input')[0];
      search.value = 'zzz-no-match'; search.fire('input');
      check('#26 a search with no matches still lands on the (empty) results', view.contentEl.scrollTop === 900 - 300 - 80 - 8
        && root().findText('sd-mat-count', '0 of 9') !== null, String(view.contentEl.scrollTop));
      search.value = ''; search.fire('input');
      delete proto.getBoundingClientRect;

      const other = global.document.body.createEl('input');
      other.focus(); view.render();
      check('a redraw never takes focus from a control outside the pane', global.document.activeElement === other);
    } finally {
      plugin.onunload();
    }
  }

  heading('#28 ability Details keeps focus on its toggle, reveals a stacked inspector and returns focus on close');
  {
    const { app, plugin } = await boot();
    try {
      await plugin.nav.openAbilities();
      const view = () => app.workspace.getLeavesOfType(VIEW.abilities)[0]?.view;
      await waitFor(() => view()?.contentEl.find('los-ability-node').length === 6);
      browserDom(view().contentEl);
      const root = () => view().contentEl;
      const node = root().find('los-ability-node').find((row) => row.getAttribute('data-ability') === 'ability-fixture-conditional');
      node.fire('click');
      await waitFor(() => root().find('los-ability-selection-dock').length === 1);
      const camera = JSON.stringify(view().attention.camera);
      // A stacked layout: the inspector lands 900px below a 600px pane.
      const proto = Object.getPrototypeOf(root());
      proto.getBoundingClientRect = function () {
        return this.classes?.has?.('los-ability-inspector') ? { top: 900, bottom: 1500, left: 0, right: 400 }
          : this.tag === 'h2' ? { top: 940, bottom: 970, left: 0, right: 400 } : { top: 0, bottom: 600, left: 0, right: 800 };
      };
      root().scrollTop = 0;
      const details = () => root().find('los-btn').find((button) => button.getAttribute('data-los-focus-key') === 'ability-details');
      details().focus();
      details().fire('click');
      await waitFor(() => root().find('los-ability-inspector').length === 1);
      check('Details opens the inspector, keeps focus on Details and says it is open',
        global.document.activeElement === details() && details().getAttribute('aria-expanded') === 'true');
      check('the stacked inspector is revealed top first (as much as fits); camera and selection are unchanged',
        root().scrollTop === 900 - 8 && JSON.stringify(view().attention.camera) === camera
        && root().find('los-ability-selection-dock').length === 1, String(root().scrollTop));
      delete proto.getBoundingClientRect;
      const close = root().find('los-ability-inspector')[0].findText('los-btn', 'Close details');
      close.focus(); close.fire('click');
      check('Close details returns focus to Details',
        root().find('los-ability-inspector').length === 0 && global.document.activeElement === details()
        && details().getAttribute('aria-expanded') === 'false');
    } finally {
      plugin.onunload();
    }
  }

  heading('#35 opening a module map from low in Atlas lands at its heading, and Back keeps the old scroll');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false } });
    try {
      await plugin.nav.openAtlas({});
      const leaf = () => app.workspace.getLeavesOfType(VIEW.atlas)[0];
      const view = () => leaf().view;
      const root = () => browserDom(view().contentEl);
      // Switch to Courses axis (D7: Atlas lands on Topics by default).
      root().findText('los-filter-tab', 'Courses').fire('click');
      const cards = () => root().find('sd-atlas-mod-card');
      check('Atlas Courses home renders module cards', cards().length > 0);
      const modId = cards().at(-1).getAttribute('data-module-id');

      // Low card: scrolled deep in Atlas home before pressing Open map.
      view().contentEl.scrollTop = 1200;
      cards().at(-1).findText('los-btn', 'Open map').fire('click');
      await waitFor(() => view().getState().module === modId);
      check('opening a module map from low in Atlas resets scroll to the top so toolbar and heading are visible',
        view().contentEl.scrollTop === 0 && root().find('sd-atlas-mod-head').length === 1
        && root().find('sd-toolbar').length === 1, String(view().contentEl.scrollTop));

      // Same-map hover, redraw, and Map/List interactions keep scroll position.
      view().contentEl.scrollTop = 340;
      const firstNode = root().find('sd-atlas-node-card')[0];
      if (firstNode) {
        firstNode.fire('mouseenter');
        firstNode.fire('mouseleave');
      }
      view().render();
      check('same-map hover and redraw do not jump scroll', view().contentEl.scrollTop === 340, String(view().contentEl.scrollTop));

      // Opening a concept from scrolled map starts at top; toggling depth or inline path keeps scroll.
      const conceptId = firstNode?.getAttribute('data-concept-id') ?? 'concept-bayes';
      view().go({ concept: conceptId, module: modId, lens: 'prerequisites' });
      await waitFor(() => view().getState().concept === conceptId);
      check('opening a concept from a scrolled map starts at the top', view().contentEl.scrollTop === 0);
      view().contentEl.scrollTop = 260;
      view().go({ depth: 2 });
      await waitFor(() => view().getState().depth === 2);
      check('toggling two-step depth on the same concept keeps scroll', view().contentEl.scrollTop === 260, String(view().contentEl.scrollTop));
      view().go({ lens: 'path' });
      await waitFor(() => view().getState().lens === 'path');
      check('toggling inline learning path on the same concept keeps scroll', view().contentEl.scrollTop === 260, String(view().contentEl.scrollTop));

      // Back from inline path returns to the concept (depth does not push history);
      // Back again restores the module map scroll; Back again restores Atlas home's deep scroll.
      await plugin.router.movePaneHistory(leaf(), 'back');
      await waitFor(() => view().getState().lens === 'prerequisites');
      check('Back from inline learning path stays on the concept at its scroll', view().contentEl.scrollTop === 260, String(view().contentEl.scrollTop));
      await plugin.router.movePaneHistory(leaf(), 'back');
      await waitFor(() => view().getState().concept === null && view().getState().module === modId);
      check('Back from concept restores the module map scroll position', view().contentEl.scrollTop === 340, String(view().contentEl.scrollTop));
      await plugin.router.movePaneHistory(leaf(), 'back');
      await waitFor(() => view().getState().module === null);
      check('Back from the module map restores the low Atlas home scroll position',
        view().contentEl.scrollTop === 1200, String(view().contentEl.scrollTop));

      // Top card: scrollTop 0 stays at 0 on open.
      view().contentEl.scrollTop = 0;
      const topCard = cards()[0];
      const topModId = topCard.getAttribute('data-module-id');
      topCard.findText('los-btn', 'Open map').fire('click');
      await waitFor(() => view().getState().module === topModId);
      check('opening a module map from a top card also starts at the top', view().contentEl.scrollTop === 0);
    } finally {
      plugin.onunload();
    }
  }

  heading('#36 opening a folder or switching to Columns reveals the active column without moving vertical scroll');
  {
    const { app, plugin } = await boot({ settings: { uiDesign: 'study-desk', pinHome: false } });
    try {
      await plugin.nav.openLibraryFolder(['domain:thematic-group-mathematics'], null, 'columns');
      const view = () => app.workspace.getLeavesOfType(VIEW.library)[0].view;
      browserDom(view().contentEl);
      const root = () => view().contentEl;
      const trail = () => root().find('los-finder-columns')[0];
      const cols = () => root().find('los-finder-column');
      await waitFor(() => Boolean(trail()) && cols().length === 2);

      // Stub horizontal layout: each column is 236px wide, shifting with trail.scrollLeft.
      let trailWidth = 480;
      const proto = Object.getPrototypeOf(view().contentEl);
      proto.getBoundingClientRect = function () {
        if (this.classes?.has?.('los-finder-columns')) {
          return { top: 0, bottom: 460, left: 0, right: trailWidth };
        }
        if (this.classes?.has?.('los-finder-column')) {
          const parent = this.parentElement;
          const index = parent ? parent.children.indexOf(this) : 0;
          const scrollLeft = parent?.scrollLeft ?? 0;
          const left = index * 236 - scrollLeft;
          return { top: 0, bottom: 460, left, right: left + 236 };
        }
        return { top: 0, bottom: 600, left: 0, right: 800 };
      };

      // Descend into a child folder via keyboard Enter with vertical scroll set.
      view().contentEl.scrollTop = 140;
      const childRow = () => cols()[1].find('los-finder-column-row').find((node) => node.getAttribute('data-segment')?.startsWith('type:'));
      const childSeg = childRow().getAttribute('data-segment');
      const childKey = childRow().getAttribute('data-los-focus-key');
      childRow().focus();
      childRow().fire('keydown', { key: 'Enter', preventDefault() {} });
      await waitFor(() => cols().length === 3);
      check('descending into a 3rd column scrolls the column trail horizontally to reveal it',
        trail().scrollLeft === 236 * 3 - 480 + 8, String(trail().scrollLeft));
      check('vertical scroll, ancestor selections and keyboard focus stay intact',
        view().contentEl.scrollTop === 140
        && cols()[0].find('los-finder-column-row').some((node) => node.classes.has('is-open'))
        && cols()[1].find('los-finder-column-row').some((node) => node.getAttribute('data-segment') === childSeg && node.classes.has('is-open'))
        && global.document.activeElement?.getAttribute?.('data-los-focus-key') === childKey,
        `top=${view().contentEl.scrollTop} active=${global.document.activeElement?.getAttribute?.('data-los-focus-key')}`);

      // Manual scroll back to the left survives a plain redraw.
      trail().scrollLeft = 0;
      view().render();
      check('a plain redraw preserves manual horizontal scroll back', trail().scrollLeft === 0, String(trail().scrollLeft));

      // Switching from List to Columns on a deep path reveals the deepest column and keeps focus on Columns.
      const listBtn = root().find('los-finder-layouts')[0].findText('los-btn', 'List');
      listBtn.focus();
      listBtn.fire('click');
      await waitFor(() => view().folderLayout === 'list' && root().find('los-finder-list').length === 1);
      const colsBtn = root().find('los-finder-layouts')[0].findText('los-btn', 'Columns');
      colsBtn.focus();
      colsBtn.fire('click');
      await waitFor(() => view().folderLayout === 'columns' && cols().length === 3);
      check('switching from List to Columns on a deep path reveals the active column and keeps vertical scroll + button focus',
        trail().scrollLeft === 236 * 3 - 480 + 8 && view().contentEl.scrollTop === 140
        && global.document.activeElement?.text === 'Columns', String(trail().scrollLeft));

      // Wide pane: active column already fits, so navigating to a sibling does not move scrollLeft.
      trailWidth = 1000;
      trail().scrollLeft = 0;
      const sibling = cols()[1].find('los-finder-column-row').find((node) => node.getAttribute('data-segment') !== childSeg);
      if (sibling) {
        const siblingSeg = sibling.getAttribute('data-segment');
        sibling.fire('click', { detail: 1 });
        await waitFor(() => view().folderPath.at(-1) === siblingSeg);
        check('in a wide pane where the active column already fits, scrollLeft stays 0', trail().scrollLeft === 0);
      }
      delete proto.getBoundingClientRect;
    } finally {
      plugin.onunload();
    }
  }
};
