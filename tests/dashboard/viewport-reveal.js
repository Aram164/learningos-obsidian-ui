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
      const other = global.document.body.createEl('input');
      other.focus(); view.render();
      check('a redraw never takes focus from a control outside the pane', global.document.activeElement === other);
    } finally {
      plugin.onunload();
    }
  }
};
