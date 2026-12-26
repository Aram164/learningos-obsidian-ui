'use strict';
const { boot, VIEW, tick, check, heading, waitFor, Notice } = require('./support');
const { browserDom } = require('./browser-dom');

/**
 * P4 step 29 parity: one task list, three designs, one renderer.
 *
 * Every task runs against the shared list/inspector under the base view and
 * both interface designs. A design that redraws the Atlas fails here, which
 * is the point: spatial presentation belongs to the board, not to a second
 * in-app graph renderer.
 */

const SECTIONS = ['Definition', 'Prerequisites', 'Dependents', 'Related concepts',
  'Path', 'Sources', 'Practice', 'Questions', 'History'];

function patchEvidence(manifest) {
  manifest.relations.push({
    from: 'concept-logistic-regression', type: 'derives', to: 'concept-bayes',
    context: 'Synthetic parity relation.', source: 'source-fixture-book',
    origin: 'aram', status: 'active', pinned: false, status_reason: null,
    evidence_disputed: false,
    evidence: [{
      source_id: 'source-fixture-book', material_relpath: 'fixture/book.pdf',
      file_sha256: 'b'.repeat(64), page: 29, quote: 'Parity quote',
    }],
    evidence_state: 'verified',
  });
}

async function runDesign(design) {
  const { app, plugin, calls } = await boot({
    settings: design === '__base_views__' ? {} : { uiDesign: design },
    patchManifest: patchEvidence,
  });
  const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
  const root = () => browserDom(view().contentEl);
  const inspectorText = () => root().find('los-atlas-inspector')[0]?.allText() ?? '';

  await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
  await waitFor(() => root().find('los-atlas-inspector').length === 1);
  const titles = root().find('los-atlas-inspector')[0].find('los-atlas-section-title').map((node) => node.allText());
  check(`${design}: inspector sections render in the specified order`,
    JSON.stringify(titles) === JSON.stringify(SECTIONS), titles.join('|'));

  const findRelationTrigger = (relationId) => (
    root().find('los-atlas-outline-row').find((row) => row.getAttribute('data-relation-id') === relationId)
    ?? root().find('sd-atlas-rel-inspect').find((row) => row.getAttribute('data-relation-id') === relationId)
  );

  // Relation inspector + cross-module endpoint navigation.
  findRelationTrigger('concept-bayes--requires--concept-bedingte-wahrscheinlichkeit').fire('click');
  await tick();
  check(`${design}: a relation row opens the relation inspector`,
    inspectorText().includes('Selected connection')
    && inspectorText().includes('From') && inspectorText().includes('To'));
  root().find('los-btn')
    .find((btn) => btn.getAttribute('data-row-key') === 'concept:concept-bedingte-wahrscheinlichkeit')
    .fire('click');
  await waitFor(() => view().state.concept === 'concept-bedingte-wahrscheinlichkeit');
  check(`${design}: a named endpoint navigates to the cross-module target`,
    view().state.concept === 'concept-bedingte-wahrscheinlichkeit');

  // Escape closes the connection inspector and focus returns to the row.
  await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
  await waitFor(() => root().find('los-atlas-inspector').length === 1);
  findRelationTrigger('concept-bayes--requires--concept-bedingte-wahrscheinlichkeit').fire('click');
  await tick();
  root().find('los-atlas-inspector')[0].fire('keydown', { key: 'Escape' });
  await tick();
  check(`${design}: Escape closes the connection inspector`,
    inspectorText().includes('Selected concept'));

  // Escape cancels an unsubmitted relation editor without writing.
  root().findText('los-btn', 'Connect this concept').fire('click');
  await tick();
  check(`${design}: Connect opens the relation editor`,
    root().find('los-atlas-editor').length === 1);
  root().find('los-atlas-editor')[0].fire('keydown', { key: 'Escape' });
  await tick();
  check(`${design}: Escape closes an unsubmitted relation editor`,
    root().find('los-atlas-editor').length === 0 && calls.envelopes.length === 0);

  // Verified-evidence filter reaches the pinned binding at physical page 29.
  const evidenceSelect = root().find('los-atlas-filter-select')
    .find((select) => select.getAttribute('data-atlas-filter') === 'evidence');
  evidenceSelect.value = 'verified';
  evidenceSelect.fire('change');
  await tick();
  const verifiedRow = root().find('los-atlas-results')[0]?.find('los-btn')
    .find((row) => row.getAttribute('data-relation-id')
      === 'concept-logistic-regression--derives--concept-bayes');
  check(`${design}: the Evidence filter lists only verified connections`,
    Boolean(verifiedRow) && root().find('los-atlas-match-count')[0].allText().includes('match'));
  verifiedRow.fire('click');
  await tick();
  check(`${design}: the inspector shows the binding and its physical page`,
    inspectorText().includes('physical page 29')
    && inspectorText().includes('Parity quote')
    && Boolean(root().findText('los-btn', 'Open evidence')));

  // Filtering out the inspected connection clears selection and announces why.
  const evidenceSelectAfter = root().find('los-atlas-filter-select')
    .find((select) => select.getAttribute('data-atlas-filter') === 'evidence');
  evidenceSelectAfter.value = 'disputed';
  evidenceSelectAfter.fire('change');
  await tick();
  check(`${design}: eliminating a selected connection clears it and announces why`,
    view().edgeId === null
    && root().find('los-atlas-match-count')[0].allText().includes('The selected connection no longer matches the filters.'));
  const restoreEvidence = root().find('los-atlas-filter-select')
    .find((select) => select.getAttribute('data-atlas-filter') === 'evidence');
  restoreEvidence.value = 'verified';
  restoreEvidence.fire('change');
  await tick();

  // Search composes with filters over labels and aliases.
  const clear = root().findText('los-btn', 'Reset filters');
  clear.fire('click');
  await tick();
  check(`${design}: one filter reset clears the connection filters and leaves the search alone (ATL-02)`,
    root().find('los-atlas-filter-select').every((select) => select.value === 'all'));
  if (design === 'study-desk') {
    await plugin.nav.openAtlas({ concept: null, module: null, lens: 'prerequisites' });
    await waitFor(() => root().find('sd-atlas-search-input').length === 1);
  }
  const search = root().find('los-atlas-search-input')[0] ?? root().find('sd-atlas-search-input')[0];
  search.value = 'bedingte';
  search.fire('input');
  await tick();
  check(`${design}: alias search finds the concept as a keyboard row`,
    Boolean([...root().find('los-btn'), ...root().find('sd-atlas-list-row')]
      .find((row) => row.getAttribute('data-preview-concept') === 'concept-bedingte-wahrscheinlichkeit')));

  // Path lens is an ordered text list.
  await plugin.nav.openAtlas({ concept: 'concept-logistic-regression', lens: 'path' });
  await waitFor(() => root().find('los-atlas-path-step-button').length > 0);
  check(`${design}: the path lens lists ordered steps as buttons`,
    root().find('los-atlas-path-step-button').length >= 2);

  // Authoring surface: pinning sends exactly one guarded replace.
  await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
  await waitFor(() => root().find('los-atlas-inspector').length === 1);
  findRelationTrigger('concept-bayes--requires--concept-bedingte-wahrscheinlichkeit').fire('click');
  await tick();
  root().findText('los-btn', 'Pin').fire('click');
  await waitFor(() => Boolean(calls.envelope('concept.relations.change')));
  const pin = calls.envelope('concept.relations.change');
  check(`${design}: pinning sends one guarded exact-row replace`,
    pin?.payload?.change?.operations?.[0]?.new?.pinned === true);

  check(`${design}: questions stay attached to the concept`,
    inspectorText().includes('Selected connection')
    && inspectorText().includes('My questions'));

  // Reject is one click, reason optional: no form, one exact-row veto.
  await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
  await waitFor(() => root().find('los-atlas-inspector').length === 1);
  findRelationTrigger('concept-bayes--requires--concept-bedingte-wahrscheinlichkeit').fire('click');
  await tick();
  const rejectReason = root().find('los-atlas-reject-reason')[0];
  check(`${design}: Reject offers an optional reason and no blocking form`,
    Boolean(rejectReason) && rejectReason.getAttribute('placeholder') === 'Reason (optional)'
    && root().find('los-atlas-action-form').length === 0);
  const beforeReject = calls.envelopes.length;
  root().findText('los-btn', 'Reject').fire('click');
  await waitFor(() => calls.envelopes.length > beforeReject);
  const rejectEnv = calls.envelopes.slice(beforeReject)
    .find((entry) => entry.capability === 'concept.relations.change');
  const rejectRow = rejectEnv?.payload?.change?.operations?.[0];
  check(`${design}: Reject sends one guarded exact-row veto without a required reason`,
    rejectRow?.action === 'replace' && rejectRow?.new?.status === 'vetoed'
    && rejectRow?.new?.status_reason === undefined);
  plugin.onunload();
}

async function runSafetyAndFocusRegressions() {
  // 1. Focus restore on Escape / Cancel across connect editor, relation action form, and inspector.
  const storedRow = {
    from: 'concept-bayes', type: 'requires', to: 'concept-bedingte-wahrscheinlichkeit', pinned: true,
  };
  let atlasContextMode = 'ok';
  const { app, plugin, calls } = await boot({
    patchManifest: patchEvidence,
    runLosOverride(args, callback, stdin) {
      if (args[0] === 'atlas-context') {
        if (atlasContextMode === 'fail') return callback(new Error('CLI down'), '', 'atlas-context failed');
        if (atlasContextMode === 'missing-relations') return callback(null, JSON.stringify({ ok: true }), '');
        if (atlasContextMode === 'non-array-relations') return callback(null, JSON.stringify({ ok: true, relations: {} }), '');
        return callback(null, JSON.stringify({ ok: true, relations: [storedRow] }), '');
      }
      if (stdin) {
        const env = JSON.parse(stdin);
        return callback(null, JSON.stringify({
          schema_version: 2, request_id: env.request_id, idempotency_key: env.idempotency_key,
          capability: env.capability, ok: true, replayed: false, transaction_id: 'tx-fixture',
          receipt_path: 'operations/transactions/tx-fixture/receipt.json',
          snapshot_after: plugin.store.snapshotId, result: { ok: true, operation_count: 1 }, error: null,
        }), '');
      }
      return callback(null, JSON.stringify({ ok: true }), '');
    },
  });
  try {
    const view = () => app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const root = () => browserDom(view().contentEl);
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => root().find('los-atlas-inspector').length === 1);

    // Connect editor Escape and Cancel both return focus to Connect button.
    root().findText('los-btn', 'Connect this concept').fire('click');
    await tick();
    root().find('los-atlas-editor')[0].fire('keydown', { key: 'Escape' });
    await tick();
    check('Connect editor Escape returns focus to Connect button',
      global.document.activeElement?.getAttribute('data-row-key') === 'connect-action');

    root().findText('los-btn', 'Connect this concept').fire('click');
    await tick();
    root().findText('los-btn', 'Cancel').fire('click');
    await tick();
    check('Connect editor Cancel returns focus to Connect button',
      global.document.activeElement?.getAttribute('data-row-key') === 'connect-action');

    // Action form Escape returns to Retract trigger, and closing inspector still returns to row.
    const rowId = 'concept-bayes--requires--concept-bedingte-wahrscheinlichkeit';
    root().find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id') === rowId).fire('click');
    await tick();
    root().findText('los-btn', 'Retract').fire('click');
    await tick();
    root().find('los-atlas-action-form')[0].fire('keydown', { key: 'Escape' });
    await tick();
    check('Relation action Escape returns focus to action button',
      global.document.activeElement?.getAttribute('data-row-key') === 'relation-action:retract');
    root().findText('los-btn', 'Close connection').fire('click');
    await tick();
    check('Closing relation inspector restores focus to original relation row even after sub-form',
      global.document.activeElement?.getAttribute('data-row-key') === `relation:${rowId}`);

    // Concept switch clears stale relationAction so it does not resurrect when returning.
    root().find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id') === rowId).fire('click');
    await tick();
    root().findText('los-btn', 'Retract').fire('click');
    await tick();
    await plugin.nav.openAtlas({ concept: 'concept-logistic-regression', lens: 'prerequisites' });
    await waitFor(() => view().state.concept === 'concept-logistic-regression');
    check('Concept navigation clears relationAction immediately', view().relationAction === null);
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => view().state.concept === 'concept-bayes');
    check('Returning to prior concept does not resurrect stale action form',
      root().find('los-atlas-action-form').length === 0);

    // togglePin negates stored old.pinned (true -> false) even when projected edge.pinned is false.
    root().find('los-atlas-outline-row')
      .find((row) => row.getAttribute('data-relation-id') === rowId).fire('click');
    await tick();
    root().findText('los-btn', 'Pin').fire('click');
    await waitFor(() => calls.envelopes.some((e) => e.capability === 'concept.relations.change'));
    const pinEnv = calls.envelope('concept.relations.change');
    check('togglePin negates exact stored old.pinned instead of stale projected edge.pinned',
      pinEnv?.payload?.change?.operations?.[0]?.new?.pinned === false);

    // exactRow CLI failure surfaces Notice and aborts write without opening editor or sending envelope.
    const beforeEnvelopes = calls.envelopes.length;
    const beforeNotices = Notice.log.length;
    atlasContextMode = 'fail';
    root().findText('los-btn', 'Pin').fire('click');
    await waitFor(() => Notice.log.length > beforeNotices);
    check('exactRow CLI failure shows Notice and aborts togglePin write',
      Notice.log.length > beforeNotices && calls.envelopes.length === beforeEnvelopes);
    const noticesBeforeEdit = Notice.log.length;
    root().findText('los-btn', 'Edit').fire('click');
    await waitFor(() => Notice.log.length > noticesBeforeEdit);
    check('exactRow CLI failure shows Notice and aborts opening Edit draft',
      view().editor === null && calls.envelopes.length === beforeEnvelopes);

    // Malformed atlas-context (omitting relations or non-array relations) aborts cleanly with Notice.
    const noticesBeforeMissing = Notice.log.length;
    atlasContextMode = 'missing-relations';
    root().findText('los-btn', 'Pin').fire('click');
    await waitFor(() => Notice.log.length > noticesBeforeMissing);
    check('exactRow missing relations shows Notice and aborts togglePin write',
      Notice.log.slice(noticesBeforeMissing).some((msg) => msg.includes('Malformed atlas context response'))
      && calls.envelopes.length === beforeEnvelopes);

    const noticesBeforeNonArray = Notice.log.length;
    atlasContextMode = 'non-array-relations';
    root().findText('los-btn', 'Edit').fire('click');
    await waitFor(() => Notice.log.length > noticesBeforeNonArray);
    check('exactRow non-array relations shows Notice and aborts opening Edit draft',
      Notice.log.slice(noticesBeforeNonArray).some((msg) => msg.includes('Malformed atlas context response'))
      && view().editor === null && calls.envelopes.length === beforeEnvelopes);

    // A relation lookup that returns after the learner moved to another
    // concept must not open the old concept's editor in the new context.
    atlasContextMode = 'ok';
    let releaseLookup = null;
    const atlasContext = plugin.gateway.atlasContext.bind(plugin.gateway);
    plugin.gateway.atlasContext = (concept, options) => new Promise((resolve) => {
      releaseLookup = () => resolve({ relations: [storedRow] });
      void concept; void options; void atlasContext;
    });
    view().editRelation({
      id: rowId, from: 'concept-bayes', type: 'requires',
      to: 'concept-bedingte-wahrscheinlichkeit', status: 'active', pinned: false,
      evidence: [], evidenceDisputed: false, statusReason: null, origin: 'core', context: '', source: '',
    });
    await plugin.nav.openAtlas({ concept: 'concept-logistic-regression', lens: 'prerequisites' });
    await waitFor(() => view().state.concept === 'concept-logistic-regression');
    releaseLookup();
    await tick(); await tick();
    check('a relation lookup answering after a concept switch does not open the stale editor',
      view().editor === null && root().find('los-atlas-editor').length === 0,
      view().editor ? `editor for ${view().editor.from}` : 'no editor');
    plugin.gateway.atlasContext = atlasContext;

    // C1: two edit lookups in one concept — the newest intent owns the editor.
    {
      const resolvers = [];
      plugin.gateway.atlasContext = () => new Promise((resolve) => { resolvers.push(resolve); });
      const edgeA = {
        id: rowId, from: 'concept-bayes', type: 'requires',
        to: 'concept-bedingte-wahrscheinlichkeit', status: 'active', pinned: false,
        evidence: [], evidenceDisputed: false, statusReason: null, origin: 'core', context: '', source: '',
      };
      const edgeB = {
        id: 'concept-logistic-regression--derives--concept-bayes', from: 'concept-logistic-regression',
        type: 'derives', to: 'concept-bayes', status: 'active', pinned: false,
        evidence: [], evidenceDisputed: false, statusReason: null, origin: 'core', context: '', source: '',
      };
      view().editRelation(edgeA);
      view().editRelation(edgeB);
      await tick();
      resolvers[1]({ relations: [{ from: edgeB.from, type: edgeB.type, to: edgeB.to }] });
      await tick(); await tick();
      check('the newer edit lookup opens its editor first',
        view().editor?.from === 'concept-logistic-regression', view().editor?.from);
      resolvers[0]({ relations: [storedRow] });
      await tick(); await tick();
      check('the older edit lookup cannot replace the newer editor',
        view().editor?.from === 'concept-logistic-regression', view().editor?.from);
      view().editor = null;
      plugin.gateway.atlasContext = atlasContext;
    }

    // C2: a mutation completing after its editor was replaced touches nothing new.
    {
      const change = plugin.gateway.changeConceptRelations.bind(plugin.gateway);
      let releaseWrite = null;
      let refuseWrite = null;
      plugin.gateway.changeConceptRelations = () => new Promise((resolve, reject) => {
        releaseWrite = resolve; refuseWrite = reject;
      });
      const draft = { mode: 'edit', from: 'concept-bayes', type: 'requires', to: 'concept-bedingte-wahrscheinlichkeit', context: '', source: '', picking: null, search: '', error: null, original: storedRow };
      view().editor = draft;
      const applied = view().changeRelations([{ action: 'replace', old: storedRow, new: { ...storedRow, pinned: true } }]);
      await tick();
      const newerDraft = { ...draft, from: 'concept-logistic-regression', error: null };
      view().editor = newerDraft;
      view().edgeId = 'kept-edge';
      view().tab = 'summary';
      releaseWrite({});
      await applied; await tick();
      check('an obsolete write success cannot clear the newer editor or reselect',
        view().editor === newerDraft && view().edgeId === 'kept-edge' && view().tab === 'summary',
        `${view().editor?.from}/${view().edgeId}/${view().tab}`);
      view().editor = draft;
      const refused = view().changeRelations([{ action: 'replace', old: storedRow, new: { ...storedRow, pinned: false } }]);
      await tick();
      view().editor = newerDraft;
      refuseWrite(new Error('refused in fixture'));
      await refused; await tick();
      check('an obsolete write refusal cannot attach its error to the newer editor',
        view().editor === newerDraft && !newerDraft.error,
        newerDraft.error ?? 'no error');
      view().editor = null;
      view().startRelationAction({
        id: rowId,
      }, 'retract');
      view().relationAction.reason = 'Fixture retraction';
      releaseWrite = null;
      const actionApplied = view().submitRelationAction();
      await waitFor(() => releaseWrite !== null);
      view().startRelationAction({ id: rowId }, 'veto');
      const newerAction = view().relationAction;
      releaseWrite({});
      await actionApplied;
      check('an obsolete action success leaves a newer action for the same edge intact',
        view().relationAction === newerAction);

      refuseWrite = null;
      view().startRelationAction({ id: rowId }, 'veto');
      view().relationAction.reason = 'Fixture veto';
      const actionRefused = view().submitRelationAction();
      await waitFor(() => refuseWrite !== null);
      view().startRelationAction({ id: rowId }, 'retract');
      const replacement = view().relationAction;
      refuseWrite(new Error('obsolete action refusal'));
      await actionRefused;
      check('an obsolete action refusal leaves the replacement action error-free',
        view().relationAction === replacement && !replacement.error);
      view().relationAction = null;
      plugin.gateway.changeConceptRelations = change;
    }

    // C3: a failed concept-history move retires the pending traversal.
    {
      await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
      await waitFor(() => view().state.concept === 'concept-bayes');
      await plugin.nav.openAtlas({ concept: 'concept-logistic-regression', lens: 'prerequisites' });
      await waitFor(() => view().state.concept === 'concept-logistic-regression');
      const leaf = app.workspace.getLeavesOfType(VIEW.atlas)[0];
      const original = leaf.setViewState.bind(leaf);
      leaf.setViewState = async () => { throw new Error('host refused traversal in fixture'); };
      view().conceptBack();
      await tick(); await tick(); await tick();
      leaf.setViewState = original;
      check('a failed concept Back leaves Back usable and its entry intact',
        view().canConceptBack === true && view().state.concept === 'concept-logistic-regression',
        `canBack=${view().canConceptBack} concept=${view().state.concept}`);
      view().conceptBack();
      await waitFor(() => view().state.concept === 'concept-bayes');
      check('retrying concept Back after the failure reaches the prior concept',
        view().state.concept === 'concept-bayes');
      const reveal = app.workspace.revealLeaf;
      app.workspace.revealLeaf = async () => { throw new Error('host moved before reveal failed'); };
      view().conceptForward();
      await tick(); await tick();
      app.workspace.revealLeaf = reveal;
      check('a reveal failure after concept adoption keeps the new concept and its Back entry',
        view().state.concept === 'concept-logistic-regression' && view().canConceptBack && !view().canConceptForward);
    }

    // C2: the host can close the leaf before a dispatched write settles.
    {
      const atlas = view();
      atlas.tab = 'summary';
      atlas.edgeId = 'closed-view-selection';
      let finishWrite;
      const change = plugin.gateway.changeConceptRelations;
      plugin.gateway.changeConceptRelations = () => new Promise((resolve) => { finishWrite = resolve; });
      const writing = atlas.changeRelations([{ action: 'replace', old: storedRow, new: { ...storedRow, pinned: false } }]);
      await waitFor(() => Boolean(finishWrite));
      await atlas.leaf.setViewState({ type: 'markdown', state: {} });
      const closedState = { tab: atlas.tab, edge: atlas.edgeId, content: atlas.contentEl.allText() };
      finishWrite({});
      await writing;
      check('a dispatched write settles after close without changing its obsolete presentation',
        atlas.tab === closedState.tab && atlas.edgeId === closedState.edge && atlas.contentEl.allText() === closedState.content);
      plugin.gateway.changeConceptRelations = change;
    }
  } finally {
    plugin.onunload();
  }
}

async function runBridgesModuleLabelRegression() {
  const { app, plugin } = await boot();
  try {
    const mod = plugin.store.modules().find((item) => item.id === 'module-fixture-m2');
    const modTitle = mod?.title;
    check('fixture has titled module-fixture-m2 for bridges filter check', Boolean(modTitle));
    await plugin.nav.openAtlas({ concept: null, module: 'module-fixture-m2', lens: 'bridges' });
    const root = () => browserDom(app.workspace.getLeavesOfType(VIEW.atlas)[0].view.contentEl);
    await waitFor(() => root().find('los-atlas-lens-lead').length === 1);
    const lead = root().find('los-atlas-lens-lead')[0].allText();
    check('bridges lens summary names the selected module by label (I-2)',
      Boolean(modTitle)
      && lead.includes(modTitle)
      && !lead.includes('the selected module')
      && !lead.includes('module-fixture-m2'), lead);
  } finally {
    plugin.onunload();
  }
}

module.exports = async function run() {
  heading('Atlas parity: one task list under every design');
  for (const design of ['__base_views__', 'study-desk']) {
    await runDesign(design);
  }
  await runSafetyAndFocusRegressions();
  await runBridgesModuleLabelRegression();
};
