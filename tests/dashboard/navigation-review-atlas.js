'use strict';

const { browserDom } = require('./browser-dom');

const {
  path,
  fs,
  makeApp,
  Notice,
  stub,
  ROOT,
  FIXTURE,
  LearningOSUI,
  FIXTURE_GROUP_COUNT,
  FIXTURE_SNAPSHOT,
  VIEW,
  tick,
  frame,
  waitFor,
  check,
  heading,
  build,
  boot,
  gatewayRefusal,
} = require('./support');

module.exports = async function run() {
  heading('navigation and boundaries');
  {
    const { app, plugin, calls } = await boot();
    const nav = app.workspace.getLeavesOfType(VIEW.nav)[0].view.contentEl;
    const text = nav.allText();
    /* Seven permanent destinations; Atlas opens the compact Concepts entry. */
    check('seven permanent destinations, no more',
      nav.find('los-nav-primary')[0].find('los-app-nav-item').length === 7
      && ['Home', 'Modules', 'Learn', 'Library', 'Atlas', 'Garden', 'Review']
        .every((label) => text.includes(label)));
    check('Review carries its live count: the same queue Review lists',
      nav.findText('los-app-nav-item', 'Review').find('los-nav-count')[0]?.allText()
        === String(plugin.store.reviewItems().length)
      && nav.findText('los-app-nav-item', 'Review').getAttribute('aria-label')
        === `Review, ${plugin.store.reviewItems().length} waiting`);
    check('the application navigator opens at the compact design width',
      fs.readFileSync(path.join(ROOT, 'src', 'app', 'registration.ts'), 'utf8')
        .includes('leftSplit?.setSize?.(280)'));
    check('Review is available as a first-class Obsidian command',
      Boolean(plugin.commands.find((row) => row.id === 'open-review')));
    check('maintenance and boundaries are not study destinations',
      nav.find('los-nav-more').length === 1
      && nav.find('los-nav-secondary')[0].allText().includes('Rebuild projection')
      && nav.find('los-nav-secondary')[0].allText().includes('Future Master’s Planning')
      && !nav.find('los-nav-secondary')[0].allText().includes('Job'));
    check('legacy global path and entity taxonomy are absent', !text.includes('Learning path') && !text.includes('Collections'));
    nav.findText('los-app-nav-item', 'Learn').fire('click'); await tick();
    check('Learn opens one destination carrying every area',
      app.workspace.getLeavesOfType(VIEW.program)[0].view.contentEl.allText().includes('Fixture Advanced ML'));
    check('the active destination is visually and semantically marked',
      nav.findText('los-app-nav-item', 'Learn')?.classes.has('is-active')
      && nav.findText('los-app-nav-item', 'Learn')?.getAttribute('aria-current') === 'page');
    await plugin.nav.openReview();
    const reviewRoot = app.workspace.getLeavesOfType(VIEW.review)[0].view.contentEl;
    const review = reviewRoot.allText();
    /* Figma B2 (11:334): a short selection list and one open item. The
     * five entries in the frame are illustrative; the list is Core's. */
    check('Review lists Core-owned decision records rather than reconstructing queues',
      reviewRoot.find('los-review-item').length === plugin.store.reviewItems().length
      && reviewRoot.findText('los-review-item', 'Plan Analysis exam prep') !== null
      && reviewRoot.find('los-review-detail').length === 1
      && review.includes('This unit needs a study map')
      && reviewRoot.find('los-review-count').length === 1
      && reviewRoot.find('los-filter-tabs').length === 0);
    reviewRoot.find('los-chip')[0].fire('click');
    await tick(); await tick();
    check('Review evidence opens the named unit without recording progress',
      plugin.router.snapshot().current.name === 'unit'
      && plugin.router.snapshot().current.unitId === 'unit-fixture-analysis'
      && calls.envelopes.length === 0);
    await plugin.nav.back();
    check('returning from evidence restores the decision surface',
      plugin.router.snapshot().current.name === 'review'
      && reviewRoot.find('los-review-detail').length === 1);
    await plugin.nav.openDiagnostics();
    await tick(); await tick();
    const diagnosticsRoot = app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view.contentEl;
    const diagnostics = diagnosticsRoot.allText();
    check('Diagnostics reports contract, freshness and interpreter',
      diagnostics.includes('Manifest contract') && diagnostics.includes('Python interpreter')
      && diagnostics.includes('Snapshot'));
    check('Diagnostics health is Core-owned and actionable',
      diagnostics.includes('Health checks')
      && diagnostics.includes('Manifest contract is current')
      && diagnostics.includes('Owner')
      && diagnostics.includes('Remedy')
      && calls.some((args) => args.join(' ') === 'health-report --json'));
    check('Diagnostics exposes the installed UI build identity',
      diagnostics.includes('UI source revision') && diagnostics.includes('UI source fingerprint')
      && diagnostics.includes('UI bundle fingerprint') && diagnostics.includes('Build Node')
      && diagnostics.includes('Copy build identity'));
    check('the ownership statement is stated once, in Diagnostics/About',
      diagnostics.includes('buttons are conveniences, never duties'));
    diagnosticsRoot.findText('los-btn', 'Legacy Archive').fire('click');
    await tick(); await tick();
    const archive = diagnosticsRoot.allText();
    check('Legacy Archive stays a bounded diagnostics surface',
      archive.includes('Archive lock verified')
      && archive.includes('sealed, not inspected')
      && archive.includes('Historical only')
      && calls.some((args) => args.join(' ') === 'legacy-archive-status --json'));
    await plugin.nav.openBoundary('program-masters-planning');
    const mastersRoot = app.workspace.getLeavesOfType(VIEW.boundary)[0].view.contentEl;
    check('Future Master’s Planning is visibly prospective before access',
      mastersRoot.allText().includes('Prospective—not current LearningOS')
      && mastersRoot.allText().includes('normal manifest, search, workload'));
    check('restoring the surface does not silently confirm prospective access',
      !calls.some((args) => args[0] === 'masters-planning-dashboard'));
    mastersRoot.findText('los-btn', 'Open prospective planning').fire('click');
    await tick(); await tick();
    const masters = mastersRoot.allText();
    check('a deliberate gesture opens only the sanitized prospective catalog',
      masters.includes('Fixture prospective module')
      && masters.includes('Fixture prospective source')
      && masters.includes('selected')
      && masters.includes('deep reviewed')
      && masters.includes('concept-bayes')
      && masters.includes('Fixture candidate section — Probability notation.')
      && masters.includes('Fixture companion section — Odds notation.')
      && calls.some((args) => args.join(' ') === 'masters-planning-dashboard --confirm-masters-planning --json'));
    await plugin.nav.openGarden();
    check('Garden marks Garden, not Review, as the active destination',
      nav.findText('los-app-nav-item', 'Garden')?.classes.has('is-active')
      && !nav.findText('los-app-nav-item', 'Review')?.classes.has('is-active'));
    check('Atlas has one navigation entry and no duplicate under More',
      nav.find('los-app-nav-item').filter((row) => row.allText() === 'Atlas').length === 1
      && !text.includes('Concept atlas'));
    nav.findText('los-app-nav-item', 'Atlas').fire('click'); await tick();
    /* The atlas is a decision surface, not a document: opening it must give a
     * navigable view. The Markdown file stays reachable from inside it, because
     * it is still the session-bootstrap artifact (core CLAUDE.md §2.8). */
    const atlas = app.workspace.getLeavesOfType(VIEW.atlas)[0]?.view;
    check('Concept atlas navigation opens the atlas view, not a Markdown wall',
      Boolean(atlas) && !app.workspace.opened.includes('generated/domain-atlas.md'));
    /* ADR-016 moved the generated map behind the Diagnostics corpus lens: it is
     * a secondary view (decision 10), not the thing the screen opens on. It is
     * still one control away from the entry state, and still reachable. */
    atlas.contentEl.findText('los-btn', 'Diagnostics').fire('click');
    await tick();
    app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl
      .findText('los-btn', 'Open generated domain map').fire('click');
    await tick();
    check('the generated atlas file stays reachable from the view',
      app.workspace.opened.includes('generated/domain-atlas.md'));
    await plugin.nav.openAtlas({ concept: 'concept-bayes', module: 'module-fixture-m2', lens: 'semantic', depth: 2 });
    const atlasRoute = atlas.getState();
    atlas.contentEl.findText('los-btn', 'Source folders').fire('click');
    await tick();
    check('Atlas tools opens the root source-folder browser',
      plugin.router.snapshot().current.name === 'library-folder'
      && plugin.router.snapshot().current.path.length === 0
      && app.workspace.getLeavesOfType(VIEW.library)[0].view.contentEl.find('los-finder').length === 1);
    await plugin.nav.back();
    check('Back from source folders restores the exact Atlas concept/module/lens/depth',
      JSON.stringify(atlas.getState()) === JSON.stringify(atlasRoute)
      && plugin.router.snapshot().current.name === 'atlas'
      && calls.envelopes.length === 0);
    plugin.onunload();
  }

  heading('Core-owned Review decisions and deterministic Garden capture');
  {
    const opened = [];

    const { app, plugin, calls } = await boot({
      patchManifest: (manifest) => {
        manifest.review_items = [
          {
            id: 'review-inbox-fixture',
            category: 'inbox',
            title: 'Route captured question',
            context: 'work/inbox/question.md',
            reason: 'This capture still needs a human placement decision.',
            target: {
              kind: 'inbox-item',
              path: 'work/inbox/question.md',
              revision: 'sha256:fixture-inbox',
            },
          },
          {
            id: 'review-shelving-fixture',
            category: 'shelving',
            title: 'Shelve Thesis landscape',
            context: 'Two proposed durable changes.',
            reason: 'A shelving proposal is ready for explicit approval.',
            target: {
              kind: 'study-map',
              id: 'study-map-fixture-thesis',
              unit_id: 'unit-fixture-thesis-landscape',
              module_id: 'module-fixture-thesis',
              revision: 7,
              proposal_ids: [
                'proposal-note',
                'proposal-garden',
              ],
            },
          },
          {
            id: 'review-planning-fixture',
            category: 'planning',
            title: 'Plan Analysis exam prep',
            context: '',
            reason: 'This unit needs a study map before structured study can continue.',
            target: {
              kind: 'unit',
              id: 'unit-fixture-analysis',
              module_id: 'module-fixture-m2',
              revision: 2,
            },
          },
        ];
      },
    });

    plugin.openVaultPath = (path) => {
      opened.push(`path:${path}`);
    };

    plugin.nav.openShelving = (unitId) => {
      opened.push(`shelving:${unitId}`);
    };

    plugin.nav.openUnit = (unitId) => {
      opened.push(`unit:${unitId}`);
    };

    await plugin.nav.openReview();

    const reviewView = app.workspace.getLeavesOfType(VIEW.review)[0].view;
    const review = () => reviewView.contentEl;
    const rows = () => review().find('los-review-item');
    const detail = () => review().find('los-review-detail')[0];

    check(
      'Review renders one stable row per Core review_items record',
      rows().length === 3
        && [
          'review-inbox-fixture',
          'review-shelving-fixture',
          'review-planning-fixture',
        ].every((id) => rows().some((row) => row.getAttribute('data-review-id') === id)),
    );

    check(
      'one item is open at a time: its action first, then why, its target and its effect (UI audit REV-01)',
      review().find('los-review-detail').length === 1
        && detail().getAttribute('data-review-id') === 'review-inbox-fixture'
        && rows()[0].getAttribute('aria-pressed') === 'true'
        && rows().filter((row) => row.getAttribute('aria-pressed') === 'true').length === 1
        && ['Why it is here', 'Target', 'Effect'].every((title) =>
          detail().find('los-review-part').some((part) => part.allText().startsWith(title)))
        && !detail().find('los-review-part').some((part) => part.allText().startsWith('Evidence'))
        && detail().find('los-review-actions').length === 1
        && detail().allText().indexOf('Route') < detail().allText().indexOf('Why it is here'),
    );

    const shown = {};
    for (const [id, action] of [
      ['review-inbox-fixture', 'Route'],
      ['review-shelving-fixture', 'Review proposal'],
      ['review-planning-fixture', 'Plan this unit'],
    ]) {
      rows().find((row) => row.getAttribute('data-review-id') === id).fire('click');
      shown[id] = detail().allText();
      detail().findText('los-btn', action).fire('click');
    }

    check(
      'Core-authored reasons are rendered rather than UI heuristics',
      shown['review-inbox-fixture'].includes('This capture still needs a human placement decision.')
        && shown['review-shelving-fixture'].includes('A shelving proposal is ready for explicit approval.')
        && shown['review-planning-fixture'].includes(
          'This unit needs a study map before structured study can continue.')
        && !shown['review-inbox-fixture'].includes('A shelving proposal is ready')
        && review().find('los-review-count')[0].allText().includes('3 items are waiting for you')
        && shown['review-planning-fixture'].startsWith('Planning needed'),
    );

    check(
      'Review actions follow each Core-projected target exactly',
      opened.includes('path:work/inbox/question.md')
        && opened.includes('shelving:unit-fixture-thesis-landscape')
        && opened.includes('unit:unit-fixture-analysis'),
    );

    check(
      'the open item is the leaf state, so a restored Review reopens it',
      reviewView.getState().item === 'review-planning-fixture'
        && detail().getAttribute('data-review-id') === 'review-planning-fixture',
    );

    check(
      'Garden is not synthesized into the Review queue',
      review().allText().includes('A Garden seed appears here only when it is due for review.')
        && rows().length === 3,
    );

    plugin.onunload();
  }

  {
    const {
      app,
      plugin,
      calls,
    } = await boot();

    await plugin.nav.openGarden();

    let garden =
      app.workspace.getLeavesOfType(
        'learningos-garden',
      )[0].view.contentEl;

    check(
      'Garden exposes a first-class no-AI seed composer',
      garden.find('los-garden-seed-composer').length === 1
        && garden.find('los-garden-seed-title').length === 1
        && garden.find('los-garden-seed-editor').length === 1
        && Boolean(
          garden.findText(
            'los-btn',
            'Add seed',
          ),
        )
        && garden.allText().includes('No filing required')
        && garden.find('los-filter-tabs').length === 1,
    );

    check(
      'Garden uses ordinary pressed buttons and blocks an empty seed',
      garden.find('los-filter-tabs')[0].getAttribute('role') === 'group'
        && garden.find('los-filter-tabs')[0].find('los-filter-tab')
          .every((control) => control.getAttribute('aria-pressed') !== null)
        && garden.findText('los-btn', 'Add seed').disabled === true,
    );

    const title =
      garden.find(
        'los-garden-seed-title',
      )[0];

    const editor =
      garden.find(
        'los-garden-seed-editor',
      )[0];

    title.value =
      'Decorator registration thought';
    title.fire('input');

    editor.value =
      'Decorators execute when the module is imported. #python';
    editor.fire('input');

    check(
      'Garden enables Add seed as soon as the required text is present',
      garden.findText('los-btn', 'Add seed').disabled === false,
    );

    garden.findText(
      'los-btn',
      'Add seed',
    ).fire('click');

    // The seed is persisted as a recovery record before it is sent, so the
    // envelope appears after an awaited save rather than on the next tick.
    await waitFor(
      () => calls.envelopes.some(
        (envelope) => envelope.capability === 'garden.seed.create',
      ) && !plugin.gateway.isBusy,
    );

    const seed =
      calls.envelopes.find(
        (envelope) =>
          envelope.capability
            === 'garden.seed.create',
      );

    check(
      'Add seed delegates exact human text to garden.seed.create',
      seed?.payload.title
        === 'Decorator registration thought'
        && seed?.payload.text
          === 'Decorators execute when the module is imported. #python'
        && seed?.expected_snapshot
          === FIXTURE_SNAPSHOT,
    );

    check(
      'ordinary Garden capture invokes no AI action',
      !calls.some(
        (args) =>
          args[0] === 'ai-action-prepare',
      ),
    );

    garden =
      app.workspace.getLeavesOfType(
        'learningos-garden',
      )[0].view.contentEl;

    check(
      'a confirmed Garden seed clears the composer',
      garden.find(
        'los-garden-seed-title',
      )[0].value === ''
        && garden.find(
          'los-garden-seed-editor',
        )[0].value === '',
    );

    plugin.onunload();
  }

  {
    const {
      app,
      plugin,
    } = await boot();

    await plugin.nav.openGarden();

    let garden =
      app.workspace.getLeavesOfType(
        'learningos-garden',
      )[0].view.contentEl;

    const thought =
      'This seed must survive an unconfirmed gateway response.';

    const editor =
      garden.find(
        'los-garden-seed-editor',
      )[0];

    editor.value = thought;
    editor.fire('input');

    plugin.runLos = (
      _args,
      callback,
    ) => callback(
      null,
      '',
      '',
    );

    garden.findText(
      'los-btn',
      'Add seed',
    ).fire('click');

    await tick();
    await tick();

    garden =
      app.workspace.getLeavesOfType(
        'learningos-garden',
      )[0].view.contentEl;

    check(
      'an unconfirmed Garden write preserves the unsaved seed text',
      garden.find(
        'los-garden-seed-editor',
      )[0].value === thought,
    );

    plugin.onunload();
  }

  /* ADR-016 retired the Module x Concept crossing as the Atlas default; ADR-015
   * decision 5 went with it. What replaced it is a focused prerequisite graph,
   * so what is checked here is the focused graph's own behaviour rather than a
   * renamed version of the crossing's. The crossing itself survives as the
   * Cross-module bridges lens and is covered there. */
  heading('focused prerequisite atlas');
  {
    const { app, plugin } = await boot();
    await plugin.nav.openAtlas();
    let view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    let text = view.contentEl.allText();

    check('the Atlas opens on search and recent focuses, not on the corpus',
      text.includes('Find a concept')
      && text.includes('Recently visited')
      && !text.includes('Module \u00d7 Concept atlas'));
    check('the entry state makes the complete corpus browsable without graph controls',
      text.includes('Browse all 5 concepts') && !view.contentEl.find('los-atlas-depth').length
      && !view.contentEl.find('los-atlas-node').length);

    /* A4. A manifest refresh is not a reason to interrupt a half-typed query:
     * the field is rebuilt by the redraw, so focus and caret have to be carried
     * across it deliberately. The caret sits mid-word, not at the end, because
     * restoring to the end would still lose the learner's place. */
    browserDom(view.contentEl);
    const search = view.contentEl.find('los-atlas-search-input')[0];
    search.focus();
    search.typeText('cond');
    search.setSelectionRange(2, 2);
    check('typing filters concepts without redrawing the field under the caret',
      view.contentEl.find('los-atlas-search-results')[0].allText()
        .includes('Conditional probability')
      && global.document.activeElement === search);

    await plugin.reloadStore();
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const refreshed = view.contentEl.find('los-atlas-search-input')[0];
    check('an unrelated manifest refresh preserves the query, the focus and the caret',
      refreshed !== search
      && refreshed.value === 'cond'
      && global.document.activeElement === refreshed
      && refreshed.selectionStart === 2 && refreshed.selectionEnd === 2);

    /* A2. The same authored row read from the other end. "requires" is not
     * symmetric, so a headline built from the far endpoint alone would say
     * that Conditional probability requires Bayes theorem. */
    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    const fromDependent = app.workspace.getLeavesOfType(VIEW.atlas)[0].view
      .contentEl.find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id')
        === 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit');

    await plugin.nav.openAtlas({ concept: 'concept-bedingte-wahrscheinlichkeit' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const fromPrerequisite = view.contentEl.find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id')
        === 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit');

    check('one relation reads the same from either endpoint',
      Boolean(fromDependent) && Boolean(fromPrerequisite)
      && fromDependent.allText().includes('Bayes theorem requires Conditional probability')
      && fromPrerequisite.allText().includes('Bayes theorem requires Conditional probability')
      && !fromPrerequisite.allText().includes('Conditional probability requires Bayes theorem'));

    /* A3. The outline is a complete alternative to the picture, not a summary
     * of the focus's own adjacency: an edge between two drawn neighbours is
     * still an edge the picture shows. */
    const inspectorTextA3 = view.contentEl.find('los-atlas-inspector')[0].allText();
    const stated = view.contentEl.find('los-atlas-outline-row')
      .map((row) => row.getAttribute('data-relation-id'));
    check('the outline carries strict edges among drawn nodes; legacy builds-on stays semantic',
      stated.includes('concept-logistic-regression--requires--concept-bedingte-wahrscheinlichkeit')
      && stated.includes('concept-bayes--requires--concept-bedingte-wahrscheinlichkeit')
      && !stated.includes('concept-logistic-regression--builds-on--concept-bayes')
      && inspectorTextA3.includes('Conditional probability'));
    check('every stated relation has both endpoints named, and none is stated twice',
      stated.length === new Set(stated).size
      && stated.every((id) => id && id.split('--').length === 3));

    /* The package's acceptance condition: one relation, every surface, one
     * sentence. A board that says something the list does not is a board the
     * keyboard reader is denied. */
    fromPrerequisite.fire('click');
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const sentence = 'Bayes theorem requires Conditional probability';
    const inspector = view.contentEl.find('los-atlas-inspector')[0];
    check('outline and inspector describe the selected relation identically',
      Boolean(inspector)
      && fromPrerequisite.allText().includes(sentence)
      && inspector.allText().includes(sentence));
    check('inspecting a connection does not re-centre the view on the other concept',
      plugin.router.snapshot().current?.concept === 'concept-bedingte-wahrscheinlichkeit');

    /* Provenance keeps its three states apart: recorded, absent, unresolvable.
     * The semantic lens is where all three are on screen at once, because the
     * unresolved citation is the one carried by the semantic edge. */
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'semantic' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    text = view.contentEl.allText();
    check('the three provenance states stay distinct and none is invented',
      text.includes('source Fixture probability book')
      && text.includes('No source recorded')
      && text.includes('source-fixture-missing does not resolve'));
    check('the semantic layer is stated without joining the prerequisite order',
      view.contentEl.find('los-atlas-outline-row')
        .some((row) => row.getAttribute('data-relation-id')
          === 'concept-bayes--contrasts-with--concept-frequentist-inference')
      && text.includes('do not set learning order'));

    /* Retained from the crossing-table coverage this block replaced: the
     * evidence trail still reaches the exact unit and stage, and Back still
     * returns to the concept rather than to the entry state. */
    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    check('Atlas selection is persisted in the product route',
      plugin.router.snapshot().current?.name === 'atlas'
      && plugin.router.snapshot().current?.concept === 'concept-bayes');

    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    check('module evidence is reachable and names what exists, not what was understood',
      view.contentEl.allText().includes('what exists, not what was understood')
      && Boolean(view.contentEl.findText('los-item', 'Bayes decision rule')));

    view.contentEl.findText('los-item', 'Bayes decision rule').fire('click');
    await tick(); await tick();
    check('evidence drills into the exact published unit and stage',
      plugin.router.snapshot().current?.name === 'unit'
      && plugin.router.snapshot().current?.unitId === 'unit-fixture-aml-l04'
      && plugin.router.snapshot().current?.stageId === 'stage-fixture-aml-bayes');

    await plugin.nav.back();
    await tick();
    check('Back restores the selected Atlas concept rather than losing the drill-down',
      plugin.router.snapshot().current?.name === 'atlas'
      && plugin.router.snapshot().current?.concept === 'concept-bayes');

    plugin.onunload();
  }

  /* ADR-017. A question is the learner's, it lives on the note that carries it,
   * and it is not a claim about the graph. These checks are mostly about what
   * recording one must NOT do. */
  heading('atlas questions');
  {
    const { app, plugin, calls } = await boot();
    await plugin.nav.openAtlas();
    let view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;

    const rows = view.contentEl.find('los-atlas-question-row');
    const text = view.contentEl.allText();
    check('open questions appear by their explicit target, resolved ones do not',
      rows.length === 3
      && text.includes('My open questions')
      && text.includes('Why does Bayes need the conditional first?')
      && text.includes('On Bayes theorem and Conditional probability')
      && text.includes('Is this really a prerequisite or just how it was taught?')
      && text.includes('On the connection Bayes theorem requires Conditional probability')
      && !text.includes('Settled: probability before conditioning'));

    const orphan = rows.find((row) => row.classes.has('is-orphaned'));
    check('a question whose target is gone keeps that target and stops being a link',
      Boolean(orphan)
      && orphan.allText().includes('Bayes theorem derives Frequentist inference')
      && orphan.allText().includes('no longer authored')
      && orphan.tag !== 'button'
      && !rows.filter((row) => row.classes.has('is-clickable'))
        .some((row) => row.allText().includes('derivation link')));

    /* The load-bearing one: a recorded question is not an edge. */
    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const stated = view.contentEl.find('los-atlas-outline-row')
      .map((row) => row.getAttribute('data-relation-id'));
    check('four questions add no relation to the graph and no arrow to the picture',
      // One strict prerequisite row plus two authored semantic relations this
      // lens does not draw (legacy builds-on and contrasts-with) — every row
      // an authored relation, none a question.
      stated.length === 3
      && !stated.includes('concept-bayes--derives--concept-frequentist-inference')
      && plugin.store.relations().length === 5);

    /* F10 (2026-09-05 audit): the header said one semantic link was hidden by
     * the lens while the outline beneath it said none was authored. Three
     * different quantities — authored, drawn, absent — and the outline must
     * not collapse them. */
    const outlineText = view.contentEl.find('los-atlas-outline')[0].allText();
    check('a filtered semantic relation is reported as hidden, never as absent',
      outlineText.includes('Semantic · 2 authored, 0 drawn by this lens')
      && outlineText.includes('hidden by the selected lens')
      && !outlineText.includes('No authored semantic relations')
      && view.contentEl.find('los-atlas-outline-row--hidden-by-lens').length === 2);
    const hiddenSemantic = view.contentEl.find('los-atlas-outline-row--hidden-by-lens');
    check('a hidden relation is still inspectable rather than merely mentioned',
      hiddenSemantic.some((row) => row.getAttribute('data-relation-id')
        === 'concept-bayes--contrasts-with--concept-frequentist-inference')
      && hiddenSemantic.some((row) => row.getAttribute('data-relation-id')
        === 'concept-logistic-regression--builds-on--concept-bayes')
      && hiddenSemantic.every((row) => row.classes.has('is-clickable')));

    check('a concept carries the questions recorded against it, and only those',
      view.contentEl.find('los-atlas-questions')[0].allText()
        .includes('Why does Bayes need the conditional first?')
      && !view.contentEl.find('los-atlas-questions')[0].allText()
        .includes('just how it was taught'));

    view.contentEl.find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id')
        === 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit')
      .fire('click');
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const band = view.contentEl.find('los-atlas-questions')[0];
    check('a selected connection carries the question recorded against the connection',
      Boolean(band)
      && band.allText().includes('Is this really a prerequisite or just how it was taught?')
      && band.allText().includes('1 open of 1'));

    /* Absence is absence of a recorded question, never evidence of mastery. */
    await plugin.nav.openAtlas({ concept: 'concept-logistic-regression' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const absence = view.contentEl.find('los-atlas-questions')[0].allText();
    check('no recorded question is stated as absence, not as understanding',
      absence.includes('No question recorded against Logistic regression')
      && !/understood|understand|mastered|complete/i.test(absence));

    /* The write. ADR-017 lifted ADR-016 decision 9's read-only boundary, so the
     * Atlas can reach the gateway — through one named port, not a general
     * mutate. What it may carry is the point: an id and a state, never the
     * target and never the learner's words. */
    const settle = async () => {
      for (let i = 0; i < 8; i += 1) { await tick(); await frame(); }
    };
    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    // Returning to Bayes retains its selected connection attention. Resolve
    // the concept question explicitly, rather than whichever band came first.
    view.contentEl.findText('los-btn', 'Close connection')?.fire('click');
    // The Questions section is always rendered now; no tab opens it.
    view.contentEl.find('los-atlas-question-action')
      .find((action) => action.getAttribute('aria-label')
        === 'Mark “Why does Bayes need the conditional first?” answered').fire('click');
    await settle();
    const saved = calls.envelope('atlas.question.save');
    check('resolving a question sends one guarded capability envelope',
      Boolean(saved)
      && saved.expected_snapshot === FIXTURE_SNAPSHOT
      && JSON.stringify(saved.expected_revisions)
        === JSON.stringify({ 'note-fixture-question-concepts': 0 }));
    check('the write carries an id and a state, never the target or the wording',
      Boolean(saved)
      && JSON.stringify(saved.payload) === JSON.stringify({
        question: { id: 'note-fixture-question-concepts', state: 'resolved' },
      }));

    await plugin.nav.openAtlas({ concept: 'concept-wahrscheinlichkeit' });
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const reopen = view.contentEl.find('los-atlas-question-action')[0];
    check('a resolved question offers to be asked again, not marked incomplete',
      Boolean(reopen) && reopen.allText() === 'Ask it again');
    reopen.fire('click');
    await settle();
    const reopened = calls.envelopes
      .filter((envelope) => envelope.capability === 'atlas.question.save').pop();
    check('reopening sends the same capability with the opposite state',
      Boolean(reopened)
      && JSON.stringify(reopened.payload) === JSON.stringify({
        question: { id: 'note-fixture-question-resolved', state: 'open' },
      }));

    await plugin.nav.openAtlas();
    await tick();
    view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    view.contentEl.find('los-atlas-question-row')
      .find((row) => row.allText().includes('Why does Bayes need the conditional first?'))
      .fire('click');
    await tick();
    check('opening a question focuses the concept it was recorded against',
      plugin.router.snapshot().current?.name === 'atlas'
      && plugin.router.snapshot().current?.concept === 'concept-bayes');

    plugin.onunload();
  }

  /* ADR-017 decision 1 and 3. Aram authors the graph; this is the editor that
   * makes that true rather than aspirational. What the checks defend is that
   * the sentence on screen is the assertion written, that an edit binds the
   * exact previous row, and that none of it needs an AI. */
  heading('authoring connections');
  {
    const { app, plugin, calls } = await boot();
    const settle = async () => {
      for (let i = 0; i < 8; i += 1) { await tick(); await frame(); }
    };
    const atlas = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;

    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    atlas().contentEl.find('los-atlas-connect-action')[0].fire('click');
    await tick();
    let view = atlas();
    check('connecting starts from the focused concept with the other end to choose',
      view.contentEl.find('los-atlas-editor').length === 1
      && view.contentEl.find('los-atlas-editor-sentence')[0].allText()
        === 'Bayes theorem requires the concept you choose.'
      && view.contentEl.find('los-atlas-editor-result').length > 0);
    check('the far end never offers the concept already chosen',
      !view.contentEl.find('los-atlas-editor-result')
        .some((row) => row.allText() === 'Bayes theorem'));
    check('an incomplete claim cannot be saved, and says what is missing',
      view.contentEl.find('los-atlas-editor')[0].allText()
        .includes('Choose the concept at the other end')
      && view.contentEl.find('los-atlas-editor-save')[0].getAttribute('disabled') === 'true');

    view.contentEl.find('los-atlas-editor-result')
      .find((row) => row.allText() === 'Probability').fire('click');
    await tick();
    view = atlas();
    check('the preview is the assertion, and names the study order it implies',
      view.contentEl.find('los-atlas-editor-sentence')[0].allText()
        === 'Bayes theorem requires Probability.'
      && view.contentEl.find('los-atlas-editor-preview')[0].allText()
        .includes('Learn Probability before Bayes theorem'));

    /* The reviewed UI path carries the exact authored claim and registry guard. */
    const authored = [];
    const realChange = plugin.gateway.changeConceptRelations.bind(plugin.gateway);
    plugin.gateway.changeConceptRelations = (operations, guards) => {
      authored.push({ operations, guards });
      return realChange(operations, guards);
    };

    view.contentEl.find('los-atlas-editor-save')[0].fire('click');
    await settle();
    check('saving asks for exactly one authored add, guarded on the registry',
      authored.length === 1
      && JSON.stringify(authored[0].guards)
        === JSON.stringify({ 'registry-concept-relations': 0 })
      && JSON.stringify(authored[0].operations) === JSON.stringify([{
        action: 'add',
        new: { from: 'concept-bayes', type: 'requires', to: 'concept-wahrscheinlichkeit' },
      }]));
    check('a reviewed UI claim is submitted and confirmation closes the editor',
      calls.envelope('concept.relations.change')?.channel === 'ui'
      && calls.envelope('concept.relations.change')?.approval.kind === 'direct-user-gesture'
      && atlas().contentEl.find('los-atlas-editor').length === 0);
    check('authoring a connection needs no AI provider',
      !calls.some((args) => args[0] === 'ai-action-prepare' || args[0] === 'ask'));

    /* An edit binds the previous row byte for byte, including the parts the
     * projection would have turned into nulls. */
    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    atlas().contentEl.find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id')
        === 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit')
      .fire('click');
    await tick();
    atlas().contentEl.find('los-atlas-edit-connection')[0].fire('click');
    await tick();
    view = atlas();
    check('changing a connection opens it as authored, wording and source intact',
      view.contentEl.find('los-atlas-editor-context')[0].value
        === 'Bayes rewrites a conditional, so the conditional comes first.'
      && view.contentEl.find('los-atlas-editor-source')[0].value === 'source-fixture-book'
      && view.contentEl.find('los-atlas-editor-preview')[0].allText()
        .includes('Was: Bayes theorem requires Conditional probability'));

    view.contentEl.find('los-atlas-editor-swap')[0].fire('click');
    await tick();
    view = atlas();
    check('swapping the ends changes the claim visibly rather than being tidied away',
      view.contentEl.find('los-atlas-editor-sentence')[0].allText()
        === 'Conditional probability requires Bayes theorem.');

    const originalRunLos = plugin.runLos;
    plugin.runLos = (args, callback, stdin) => {
      const envelope = stdin ? JSON.parse(stdin) : null;
      if (envelope?.capability === 'concept.relations.change') {
        callback(Object.assign(new Error('refused'), { code: 3 }), JSON.stringify(gatewayRefusal(
          envelope, 'REVISION_CONFLICT', 'The connection changed; reload before applying this draft.')));
        return;
      }
      return originalRunLos(args, callback, stdin);
    };
    view.contentEl.find('los-atlas-editor-save')[0].fire('click');
    await settle();
    check('a refused edit keeps the swapped claim intact',
      view.contentEl.find('los-atlas-editor-sentence')[0].allText()
        === 'Conditional probability requires Bayes theorem.');
    plugin.runLos = originalRunLos;
    const replaced = { payload: { change: { operations: authored.at(-1).operations } } };
    check('an edit binds the exact previous row, not a reconstruction of it',
      JSON.stringify(replaced.payload.change.operations[0]) === JSON.stringify({
        action: 'replace',
        old: {
          from: 'concept-bayes',
          type: 'requires',
          to: 'concept-bedingte-wahrscheinlichkeit',
          context: 'Bayes rewrites a conditional, so the conditional comes first.',
          source: 'source-fixture-book',
        },
        new: {
          from: 'concept-bedingte-wahrscheinlichkeit',
          type: 'requires',
          to: 'concept-bayes',
          context: 'Bayes rewrites a conditional, so the conditional comes first.',
          source: 'source-fixture-book',
        },
      }));

    /* Removal names the exact assertion, and says what it does not touch. */
    await plugin.nav.openAtlas({ concept: 'concept-logistic-regression' });
    await tick();
    atlas().contentEl.find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id')
        === 'concept-logistic-regression--builds-on--concept-bayes')
      .fire('click');
    await tick();
    view = atlas();
    check('removal names the assertion and what stays untouched',
      view.contentEl.allText()
        .includes('Removing or retiring takes away the claim that Logistic regression builds on Bayes theorem')
      && view.contentEl.allText().includes('any question recorded about them stay exactly as they are'));

    view.contentEl.find('los-atlas-remove-connection')[0].fire('click');
    await settle();
    const removed = { payload: { change: { operations: authored.at(-1).operations } } };
    check('removing asks for the exact stored row and nothing else',
      JSON.stringify(removed.payload.change.operations[0]) === JSON.stringify({
        action: 'remove',
        old: {
          from: 'concept-logistic-regression',
          type: 'builds-on',
          to: 'concept-bayes',
          source: 'source-fixture-islp',
        },
      }));

    /* Cancel is not a write. */
    const before = calls.envelopes.length;
    await plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    atlas().contentEl.find('los-atlas-connect-action')[0].fire('click');
    await tick();
    atlas().contentEl.find('los-atlas-editor-cancel')[0].fire('click');
    await settle();
    check('cancelling writes nothing and closes the editor',
      calls.envelopes.length === before
      && atlas().contentEl.find('los-atlas-editor').length === 0);

    plugin.onunload();
  }

  heading('concept-first browsing, explicit note parity and bounded crowded graph');
  {
    const { app, plugin, calls } = await boot({ patchManifest: (manifest) => {
      const template = manifest.records.find((record) => record.type === 'concept');
      const note = manifest.records.find((record) => record.type === 'note' && record.role === 'reference');
      for (let i = 0; i < 74; i += 1) {
        const id = `concept-fixture-extra-${i}`;
        manifest.records.push({ ...template, id, title: `Extra concept ${String(i).padStart(2, '0')}` });
        manifest.relations.push({ from: 'concept-bayes', to: id, type: 'requires', context: null, source: null,
          origin: 'pilot', status: 'active', pinned: false, status_reason: null,
          evidence_disputed: false, evidence: [], evidence_state: 'missing' });
      }
      manifest.records.push({ ...template, id: 'concept-fixture-zero', title: 'Zero linked notes' });
      for (let i = 0; i < 22; i += 1) {
        const id = `note-fixture-extra-${i}`;
        manifest.records.push({ ...note, id, title: `Linked note ${String(i).padStart(2, '0')} with a long readable title`,
          concepts: ['concept-bayes'], authorship: i % 2 ? 'mixed' : 'user',
          path: `knowledge/notes/mathematics/${id}.md` });
        manifest.backlinks.concept_to_notes['concept-bayes'].push(id);
      }
      // Identical prose with no explicit link remains outside the note count.
      manifest.records.push({ ...note, id: 'note-fixture-text-only', concepts: [],
        title: 'Bayes theorem text alone', path: 'knowledge/notes/mathematics/text-only.md' });
    } });
    const atlas = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    await plugin.nav.openAtlas({ concept: null, lens: 'prerequisites' });
    let root = browserDom(atlas().contentEl);
    check('fresh Concepts has compact entry and no graph/depth/lens controls before selection',
      root.allText().includes('Explore by domain') && root.find('los-atlas-node').length === 0
      && root.find('los-atlas-depth').length === 0 && root.find('los-filter-tabs').length === 1);
    root.find('los-atlas-browse-all')[0].fire('click');
    while (root.find('los-atlas-show-more').length) root.find('los-atlas-show-more')[0].fire('click');
    const rows = root.find('los-atlas-concept-seed');
    const ids = rows.map((row) => row.getAttribute('data-concept-id'));
    const allConcepts = plugin.store.of('concept').map((record) => record.id).sort();
    check('complete Show more reaches every published concept exactly once',
      JSON.stringify([...ids].sort()) === JSON.stringify(allConcepts) && new Set(ids).size === ids.length);
    check('each browser note count equals the selected concept projected backlink set',
      rows.every((row) => Number(row.getAttribute('data-linked-note-count'))
        === plugin.store.related(row.getAttribute('data-concept-id')).filter(({ rec }) => rec.type === 'note').length));
    check('zero-note concepts remain visible and text-only similarity never creates links',
      rows.find((row) => row.getAttribute('data-concept-id') === 'concept-fixture-zero')
        ?.getAttribute('data-linked-note-count') === '0'
      && rows.find((row) => row.getAttribute('data-concept-id') === 'concept-bayes')
        ?.getAttribute('data-linked-note-count') === '23');
    const input = root.find('los-atlas-search-input')[0];
    input.focus();
    for (const char of 'Bayes') input.typeText(char);
    check('browse search keeps the same labelled native input during continuous typing',
      root.find('los-atlas-search-input')[0] === input && global.document.activeElement === input
      && input.parentElement.tag === 'label' && input.selectionStart === 5);
    root.find('los-atlas-concept-seed').find((row) => row.getAttribute('data-concept-id') === 'concept-bayes').fire('click');
    await tick(); root = browserDom(atlas().contentEl);
    check('crowded concepts state every relation as text, with no picture cap',
      root.find('los-atlas-canvas').length === 0
      && root.find('los-atlas-outline-row').length >= 74
      && root.find('los-atlas-inspector')[0].allText().includes('Extra concept 73'));
    const noteRows = root.find('los-item')
      .filter((row) => (row.getAttribute('data-note-id') ?? '').startsWith('note-fixture'));
    check('all linked notes remain reachable in Sources without a disclosure',
      noteRows.length === 23
      && !root.find('los-item').some((row) => row.getAttribute('data-note-id') === 'note-fixture-text-only'));
    const before = plugin.router.snapshot();
    atlas().render();
    check('redrawing notes is retained attention and adds no route history',
      JSON.stringify(plugin.router.snapshot()) === JSON.stringify(before));
    await plugin.nav.openUnit('unit-fixture-aml-l04', 'stage-fixture-aml-bayes');
    await plugin.nav.back(); await tick(); root = browserDom(atlas().contentEl);
    check('Back from an evidence unit restores the selected concept and linked-note context',
      plugin.router.snapshot().current?.concept === 'concept-bayes' && root.find('los-item').filter((row) => (row.getAttribute('data-note-id') ?? '').startsWith('note-fixture')).length === 23);
    const saved = atlas().getState();
    await plugin.nav.openAtlas({ concept: 'concept-fixture-zero', lens: 'semantic', depth: 2 });
    root = browserDom(atlas().contentEl);
    check('restoring a zero-note semantic deep link preserves concept, lens and depth honestly',
      atlas().getState().concept === 'concept-fixture-zero' && atlas().getState().lens === 'semantic'
      && atlas().getState().depth === 2 && root.find('los-atlas-inspector').length === 1
      && !root.allText().includes('Linked notes ·'));
    await plugin.nav.openAtlas(saved); root = browserDom(atlas().contentEl);
    check('restoring the saved route returns the exact concept and note context',
      JSON.stringify(atlas().getState()) === JSON.stringify(saved)
      && root.find('los-item').filter((row) => (row.getAttribute('data-note-id') ?? '').startsWith('note-fixture')).length === 23);
    check('browsing, graph selection, disclosures and history cause no Core writes', calls.envelopes.length === 0);
    plugin.onunload();
  }


  heading('reachable per-leaf concept Back and Forward preserve record attention');
  {
    const { app, plugin, calls } = await boot();
    await plugin.nav.openAtlas({ concept: 'concept-bayes', module: 'module-fixture-m2', lens: 'semantic', depth: 2 });
    const leaf = app.workspace.getLeavesOfType(VIEW.atlas)[0];
    const atlas = () => leaf.view;
    const root = browserDom(atlas().contentEl);
    const control = (direction) => root.find('los-atlas-concept-history')[0].findText('los-btn', direction);
    const field = () => root.find('los-atlas-search-input')[0];
    const disclosure = (key) => root.find('los-atlas-disclosure')
      .find((row) => row.getAttribute('data-atlas-disclosure') === key);
    const select = async (id) => {
      // Inspect the connection, then take its named endpoint: the same two
      // keyboard steps a learner uses, with no picture in between.
      const row = root.find('los-atlas-outline-row')
        .find((candidate) => (candidate.getAttribute('data-relation-id') ?? '').includes(id));
      row.fire('click');
      root.find('los-btn')
        .find((btn) => btn.getAttribute('data-row-key') === `concept:${id}`).fire('click');
      await waitFor(() => atlas().state.concept === id);
    };
    check('a fresh semantic deep link has no invented previous selection and native history controls',
      control('Back').disabled && control('Forward').disabled
      && control('Back').tag === 'button' && control('Back').getAttribute('type') === 'button'
      && control('Back').getAttribute('aria-label') === 'Back to previous concept'
      && control('Forward').getAttribute('aria-label') === 'Forward to next concept');
    const applicationHistory = plugin.router.snapshot().history.length;
    field().value = 'conditional'; field().fire('input');
    const bayesRoute = atlas().getState();
    await select('concept-bedingte-wahrscheinlichkeit');
    atlas().go({ module: null, lens: 'prerequisites', depth: 1 });
    await waitFor(() => atlas().state.lens === 'prerequisites' && atlas().state.depth === 1 && atlas().state.module === null);
    field().value = 'logistic'; field().fire('input');
    const conditionalRoute = atlas().getState();
    root.find('los-atlas-concept-seed').find((row) => row.getAttribute('data-concept-id') === 'concept-logistic-regression').fire('click');
    await waitFor(() => atlas().state.concept === 'concept-logistic-regression');
    field().value = 'regression'; field().fire('input');
    const logisticRoute = atlas().getState();
    control('Back').focus(); control('Back').fire('click', { detail: 0 });
    await waitFor(() => atlas().state.concept === 'concept-bedingte-wahrscheinlichkeit');
    check('keyboard activation of Back restores exact concept/module/lens/depth and query',
      JSON.stringify(atlas().getState()) === JSON.stringify(conditionalRoute)
      && field().value === 'logistic' && root.find('los-atlas-inspector').length === 1
      && global.document.activeElement === control('Back') && !control('Back').disabled && !control('Forward').disabled);
    let prevented = false;
    root.find('los-atlas-concept-history')[0].fire('keydown', {
      key: 'ArrowRight', target: control('Back'), preventDefault() { prevented = true; },
    });
    check('history keyboard movement reaches Forward without navigating',
      prevented && global.document.activeElement === control('Forward')
      && JSON.stringify(atlas().getState()) === JSON.stringify(conditionalRoute));
    control('Forward').fire('click', { detail: 0 });
    await waitFor(() => atlas().state.concept === 'concept-logistic-regression');
    check('Forward restores the next concept and its independent query',
      JSON.stringify(atlas().getState()) === JSON.stringify(logisticRoute)
      && field().value === 'regression' && control('Forward').disabled
      && global.document.activeElement === control('Back'));
    control('Back').fire('click'); await waitFor(() => atlas().state.concept === 'concept-bedingte-wahrscheinlichkeit');
    atlas().go({ depth: 2 }); await waitFor(() => atlas().state.depth === 2);
    field().value = 'Bayes'; field().fire('input');
    disclosure('atlas-about').open = true; disclosure('atlas-about').fire('toggle');
    atlas().render();
    check('search, disclosures and same-concept route controls do not consume the forward trail', !control('Forward').disabled);
    await select('concept-bayes');
    check('a new concept selection after Back clears Forward without adding application history',
      control('Forward').disabled && plugin.router.snapshot().history.length === applicationHistory);
    control('Back').fire('click'); await waitFor(() => atlas().state.concept === 'concept-bedingte-wahrscheinlichkeit');
    control('Back').fire('click'); await waitFor(() => atlas().state.concept === 'concept-bayes');
    check('the original concept returns with its saved route and attention, then exhausts Back',
      JSON.stringify(atlas().getState()) === JSON.stringify(bayesRoute)
      && field().value === 'conditional' && root.find('los-atlas-inspector').length === 1
      && control('Back').disabled && !control('Forward').disabled);

    const second = app.workspace.getLeaf(true);
    await second.setViewState({ type: VIEW.atlas, state: { concept: 'concept-logistic-regression', lens: 'prerequisites' } });
    const secondRoot = browserDom(second.view.contentEl);
    check('a second leaf starts its own trail even while the first leaf has Forward available',
      secondRoot.findText('los-btn', 'Back').disabled && secondRoot.findText('los-btn', 'Forward').disabled);
    await second.setViewState({ type: VIEW.atlas, state: { concept: 'concept-bayes', lens: 'semantic', depth: 2 } });
    const firstState = JSON.stringify(atlas().getState());
    secondRoot.findText('los-btn', 'Back').fire('click');
    await waitFor(() => second.view.state.concept === 'concept-logistic-regression');
    check('Back acts in its owning concurrent leaf and leaves the first route/attention intact',
      second.view.state.concept === 'concept-logistic-regression' && second.view.state.lens === 'prerequisites'
      && JSON.stringify(atlas().getState()) === firstState && field().value === 'conditional'
      && !control('Forward').disabled);
    check('concept trails remain absent from persisted routes and all traversal remains read-only',
      Object.keys(atlas().getState()).sort().join(',') === 'concept,depth,lens,module'
      && plugin.router.snapshot().history.length === applicationHistory && calls.envelopes.length === 0);
    plugin.onunload();
  }

  heading('Atlas section and linked-concept navigation stay in the originating leaf');
  {
    const { app, plugin, calls } = await boot();
    await plugin.nav.openAtlas({ concept: 'concept-bayes', module: 'module-fixture-m2', lens: 'semantic', depth: 2 });
    const first = app.workspace.getLeavesOfType(VIEW.atlas)[0];
    first.view.query = 'retained Bayes query';
    first.view.concepts.disclosures.set('atlas-about', true);
    const firstRoute = JSON.stringify(first.view.getState());
    const second = app.workspace.getLeaf(true);
    await second.setViewState({ type: VIEW.atlas, state: { concept: 'concept-logistic-regression', lens: 'path', depth: 2 } });
    const root = browserDom(second.view.contentEl);
    app.workspace.setActiveLeaf(second);
    const firstUnchanged = () => JSON.stringify(first.view.getState()) === firstRoute
      && first.view.query === 'retained Bayes query' && first.view.concepts.disclosures.get('atlas-about') === true;
    root.findText('los-filter-tab', 'Notes & shelves').fire('click');
    await waitFor(() => second.view.state.lens === 'domains');
    check('switching to Notes & shelves changes and activates its own leaf only',
      second.view.state.lens === 'domains' && app.workspace.active === second && firstUnchanged());
    const row = root.find('los-domain-note-row').find((note) => note.getAttribute('data-note-id') === 'note-fixture-probability');
    row.find('los-domain-select-note')[0].fire('click');
    root.find('los-domain-open-concept')[0].fire('click');
    await waitFor(() => second.view.state.concept === 'concept-bayes');
    check('a selected note opens its linked concept in that leaf without replacing the other concept',
      second.view.state.concept === 'concept-bayes' && second.view.state.lens === 'prerequisites'
      && app.workspace.active === second && firstUnchanged());
    root.findText('los-filter-tab', 'Notes & shelves').fire('click');
    await waitFor(() => second.view.state.lens === 'domains');
    root.findText('los-filter-tab', 'Concepts').fire('click');
    await waitFor(() => second.view.state.lens === 'prerequisites');
    check('returning through the Concepts section preserves the independent other leaf and learner state',
      second.view.state.concept === null && app.workspace.active === second
      && firstUnchanged() && calls.envelopes.length === 0);
    plugin.onunload();
  }

  heading('explicit concept exploration and module-filtered recent concepts');
  {
    const { app, plugin, calls } = await boot({
      settings: { atlasRecentConcepts: ['concept-bayes', 'concept-logistic-regression'] },
      patchManifest: (manifest) => {
        manifest.records.find((record) => record.id === 'note-fixture-probability').authorship = 'operator-drafted';
      },
    });
    const atlas = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    await plugin.nav.openAtlas({ concept: null, module: 'module-fixture-m2', lens: 'prerequisites' });
    let root = browserDom(atlas().contentEl);
    const recents = root.find('los-atlas-concept-seed').map((row) => row.getAttribute('data-concept-id'));
    check('the compact module filter also applies to recent concepts without changing recency order',
      JSON.stringify(recents) === JSON.stringify(['concept-bayes']));
    const field = root.find('los-atlas-search-input')[0];
    field.value = 'Conditional'; field.fire('input');
    await plugin.nav.openAtlas({ concept: 'concept-bayes', module: 'module-fixture-m2', lens: 'prerequisites' });
    root = browserDom(atlas().contentEl);
    check('projected operator-drafted authorship is presented as Operator draft',
      root.find('los-item').find((row) => row.getAttribute('data-note-id') === 'note-fixture-probability')
        .allText().includes('Operator draft') && !root.find('los-item')[0].allText().includes('operator-drafted'));
    const historyLength = plugin.router.snapshot().history.length;
    root.findText('los-btn', 'Browse all concepts').fire('click');
    await waitFor(() => atlas().state.concept === null && atlas().concepts.browseAll);
    root = browserDom(atlas().contentEl);
    const browsed = root.find('los-atlas-concept-seed').map((row) => row.getAttribute('data-concept-id'));
    check('Browse all concepts explicitly opens full browsing despite remembered filtered entry attention',
      atlas().state.concept === null && atlas().state.lens === 'prerequisites' && atlas().concepts.browseAll
      && root.find('los-atlas-search-input')[0].value === '' && root.allText().includes('Browse concepts')
      && root.find('los-atlas-browse-all').length === 0 && root.find('los-atlas-node').length === 0);
    check('Browse all concepts retains the selected module and the complete projected module membership',
      atlas().state.module === 'module-fixture-m2'
      && JSON.stringify([...browsed].sort()) === JSON.stringify(['concept-bayes', 'concept-bedingte-wahrscheinlichkeit'].sort()));
    check('explicit exploration retains Atlas replacement history and performs no Core writes',
      plugin.router.snapshot().history.length === historyLength && calls.envelopes.length === 0);
    root.find('los-atlas-search-input')[0].value = 'conditional';
    root.find('los-atlas-search-input')[0].fire('input');
    const entry = atlas().getState();
    root.find('los-atlas-concept-history')[0].findText('los-btn', 'Back').fire('click');
    await waitFor(() => atlas().state.concept === 'concept-bayes');
    root.find('los-atlas-concept-history')[0].findText('los-btn', 'Forward').fire('click');
    await waitFor(() => atlas().state.concept === null);
    check('entry Back and Forward restore the exact full browser route and its query attention',
      JSON.stringify(atlas().getState()) === JSON.stringify(entry)
      && atlas().concepts.browseAll && root.find('los-atlas-search-input')[0].value === 'conditional'
      && plugin.router.snapshot().history.length === historyLength && calls.envelopes.length === 0);
    plugin.onunload();
  }

};
