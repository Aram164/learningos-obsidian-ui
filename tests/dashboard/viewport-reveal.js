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
};
