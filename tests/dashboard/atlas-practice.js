'use strict';

const { boot, VIEW, check, heading, waitFor, gatewayConfirmation, gatewayRefusal } = require('./support');
const { browserDom } = require('./browser-dom');

module.exports = async function run() {
  heading('Practice context and the exact verification gesture');
  const note = 'note-fixture-probability';
  const item = note + '#A1';
  const digest = 'a'.repeat(64);
  const storedBinding = {
    source_id: 'source-fixture-book',
    material_relpath: 'source-fixture-book/official answers.pdf',
    file_sha256: 'b'.repeat(64),
    page: 29,
  };
  const stored = {
    status: 'source-matched',
    source_bindings: [storedBinding],
    verifications: [{ method: 'official-source', source_binding: storedBinding }],
  };
  let invalid = true;
  let refuseNext = false;
  let verifiedOnServer = false;
  let delayNextWrite = null;
  const { app, plugin, calls } = await boot({
    patchManifest(manifest) {
      const practice = manifest.records.find((record) => record.id === note);
      practice.role = 'exercise-bank';
      practice.sources = ['source-fixture-book', 'source-fixture-islp'];
      const book = manifest.records.find((record) => record.id === 'source-fixture-book');
      book.material = 'material://source-fixture-book/official answers.pdf#page=2';
      book.material_path = 'materials/topic/book/official answers.pdf';
      const collection = manifest.records.find((record) => record.id === 'source-fixture-islp');
      collection.material = 'material://source-fixture-islp/exercises';
      collection.material_path = 'materials/topic/exercises';
    },
    runLosOverride(args, callback, stdin) {
      if (args[0] === 'practice-context') {
        return callback(null, JSON.stringify({
          schema_version: 1, contract: 'practice-context-v1', snapshot_id: args[3],
          note_id: invalid ? 'note-other' : note, note_revision: verifiedOnServer ? 8 : 7,
          practice_index_revision: verifiedOnServer ? 4 : 3,
          diagnostics: invalid ? [] : ['A9: labeled item has no details answer'],
          skipped: invalid ? [] : [{ label: 'A9', reason: 'labeled item has no details answer', line: 41 }],
          items: [{
            item_id: item, label: 'A1', kind: 'flashcard', prompt: '**A1.** Synthetic `prompt`?',
            line: 12,
            status: verifiedOnServer ? 'source-matched' : 'unverified',
            checked: verifiedOnServer,
            ineligibility: verifiedOnServer ? [] : ['Fixture content changed'],
            content_sha256: digest, concept_ids: ['concept-bayes'], stored_row: stored,
          }],
        }), '');
      }
      if (stdin) {
        const envelope = JSON.parse(stdin);
        const answer = () => {
          if (refuseNext) {
            const msg = typeof refuseNext === 'string'
              ? refuseNext
              : 'binding page 999 is outside the PDF (74 pages)';
            const code = typeof refuseNext === 'string' ? 'STALE_SNAPSHOT' : 'INVALID_REQUEST';
            refuseNext = false;
            return callback(null, JSON.stringify(gatewayRefusal(envelope, code, msg)), '');
          }
          verifiedOnServer = true;
          return callback(null, JSON.stringify(gatewayConfirmation(envelope)), '');
        };
        if (delayNextWrite) {
          const release = delayNextWrite;
          delayNextWrite = null;
          release(answer);
          return undefined;
        }
        return answer();
      }
      return callback(null, '{}', '');
    },
  });
  try {
    // A folder source lists its PDFs through the host's contained material read.
    plugin.isMaterialFolder = (path) => path === 'materials/topic/exercises';
    plugin.listMaterialFolder = (path) => {
      if (path === 'materials/topic/exercises') {
        return [
          { path: 'materials/topic/exercises/sheets', name: 'sheets', isDirectory: true, size: 1, childCount: 1 },
          { path: 'materials/topic/exercises/notes.txt', name: 'notes.txt', isDirectory: false, size: 3, childCount: 0 },
        ];
      }
      return path === 'materials/topic/exercises/sheets'
        ? [{ path: 'materials/topic/exercises/sheets/Sheet 2.pdf', name: 'Sheet 2.pdf', isDirectory: false, size: 9, childCount: 0 }]
        : [];
    };
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    const view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const root = browserDom(view.contentEl);
    const load = root.findText('los-btn', 'Load practice items');
    load.fire('click');
    await waitFor(() => root.allText().includes('mismatched practice context'));
    check('mismatched note identity refuses before exposing a form',
      root.allText().includes('mismatched practice context') && !root.findText('los-btn', 'Verify A1'));
    check('a load failure is an availability failure with a retry, not a content diagnostic',
      root.allText().includes('Practice items could not be loaded') && Boolean(root.findText('los-btn', 'Try again')));
    invalid = false;
    load.fire('click');
    await waitFor(() => root.findText('los-btn', 'Verify A1'));
    check('the list leads with counts: ready, verified and skipped',
      root.allText().includes('1 exercise ready · 0 verified · 1 skipped'));
    check('each row names its label and an answer-free title, with the ID secondary',
      root.find('los-atlas-practice-title')[0]?.text === 'A1 · Synthetic prompt?'
      && root.allText().includes('Flashcard · Unverified')
      && root.find('los-atlas-practice-id')[0]?.text.includes(item)
      && root.allText().includes('Fixture content changed'));
    const bank = plugin.store.get(note).title;
    check('load identifies the bank for keyboard and screen-reader navigation',
      load.getAttribute('aria-label') === `Load practice items · ${bank}`);
    root.findText('los-btn', 'All questions').fire('click');
    const toggleBtn = root.findText('los-btn', 'Verify A1');
    const practiseBtn = root.findText('los-btn', 'Practise A1');
    check('practice and verification are separate actions whose names carry the item',
      practiseBtn?.getAttribute('aria-label') === `Practise A1: Synthetic prompt? · ${bank}`
      && toggleBtn?.getAttribute('aria-label') === `Verify A1: Synthetic prompt? · ${bank}`);
    check('skipped entries say what happened and link to their line',
      root.allText().includes('1 entry could not be read as an exercise')
      && root.allText().includes('A9: no answer block was found under this label.')
      && Boolean(root.findText('los-btn', 'Open A9 in the note')));
    practiseBtn.fire('click');
    check('Practise reveals the question without the answer',
      root.find('los-atlas-practice-prompt')[0]?.text === 'A1. Synthetic prompt?'
      && practiseBtn.getAttribute('aria-expanded') === 'true');

    check('focused question names the bank and hides maintenance until requested',
      root.findText('los-btn', 'Check your answer in the note').getAttribute('aria-label').includes(bank)
      && root.find('los-atlas-practice-actions')[0].hidden);
    root.findText('los-btn', 'Verify stored answers').fire('click');
    toggleBtn.fire('click');
    const opener = root.findText('los-btn', "Open A1's answer in the note");
    check('answer review names the item it opens', Boolean(opener));
    const openedBefore = app.workspace.openOptions.length;
    opener.fire('click');
    await waitFor(() => app.workspace.openOptions.length > openedBefore);
    const openOptions = app.workspace.openOptions[app.workspace.openOptions.length - 1];
    check('the answer opens read-only at the item\'s Core-reported line',
      openOptions?.state?.mode === 'preview' && openOptions?.eState?.line === 11);
    const noteLeaf = app.workspace.getLeavesOfType(null)
      .find((leaf) => leaf.view?.file?.path && leaf.view.file.path.endsWith('.md'));
    const atlasLeaf = app.workspace.getLeavesOfType(VIEW.atlas)[0];
    // openNoteAt registers the return after openFile resolves.
    await new Promise((resolve) => setTimeout(resolve, 0));
    app.workspace.setActiveLeaf(app.workspace.getLeaf(true));
    noteLeaf?.detach();
    app.workspace.trigger('layout-change');
    check('closing the note returns to the exact Atlas leaf and the control that opened it',
      Boolean(noteLeaf) && app.workspace.active === atlasLeaf
      && global.document.activeElement === opener);

    const labels = root.find('los-atlas-practice-field').map((row) => row.children[0].text);
    check('the form asks for no digest and no reviewer identity',
      !labels.some((label) => /SHA-256|Reviewer/.test(label)));
    const fieldRow = (label) => root.find('los-atlas-practice-field')
      .find((row) => row.children[0].text === label);
    const field = (label) => fieldRow(label).children[1];
    const errorOf = (label) => fieldRow(label).find('los-atlas-practice-error')[0];

    root.findText('los-btn', 'Preview verification').fire('click');
    check('a missing method is marked on its own field',
      errorOf('Verification method')?.hidden === false
      && errorOf('Verification method').text === 'Choose a verification method.'
      && field('Verification method').getAttribute('aria-invalid') === 'true');
    field('Verification method').value = 'source-matched';
    field('Verification method').fire('change');
    check('fixing the field clears its error and the old message',
      errorOf('Verification method')?.hidden === true
      && !root.allText().includes('Fix the marked field'));
    const source = field('Primary evidence source');
    const pdfPath = field('PDF path relative to materials');
    source.value = 'source-fixture-islp';
    source.fire('change');
    const picker = field('PDF in this source');
    check('a folder source offers its PDFs and still requires a specific one',
      pdfPath.value === '' && fieldRow('PDF in this source').hidden === false
      && picker.children.some((option) => option.text === 'sheets/Sheet 2.pdf'));
    picker.value = 'sheets/Sheet 2.pdf';
    picker.fire('change');
    check('choosing a PDF fills its registered alias path',
      pdfPath.value === 'source-fixture-islp/exercises/sheets/Sheet 2.pdf');
    root.findText('los-btn', 'Preview verification').fire('click');
    check('with a source chosen, only the still-missing page and excerpt are marked',
      errorOf('Primary evidence source')?.hidden === true
      && errorOf('Physical PDF page')?.hidden === false
      && errorOf('Evidence excerpt')?.hidden === false
      && root.allText().includes('Fix the 2 marked fields.'));
    source.value = 'source-fixture-book';
    source.fire('change');
    check('a file source prefills the registered material path without its selector',
      pdfPath.value === 'source-fixture-book/official answers.pdf'
      && fieldRow('PDF in this source').hidden === true);
    field('Physical PDF page').value = '999';
    field('Evidence excerpt').value = 'Quoted answer';
    field('Evidence excerpt').fire('input');
    root.findText('los-btn', 'Preview verification').fire('click');
    const reviewHeading = root.find('los-atlas-practice-review-heading')[0];
    const technical = root.find('los-atlas-practice-technical')[0];
    check('the preview leads with a readable summary and keeps the payload under Technical details',
      Boolean(reviewHeading) && root.allText().includes('Source')
      && root.allText().includes('“Quoted answer”')
      && technical?.allText().includes('"method": "official-source"')
      && technical.allText().includes('"reviewer_id": "aram"')
      && technical.allText().includes(`"artifact_sha256": "${digest}"`)
      && !technical.allText().includes('Synthetic')
      && !calls.envelope('practice.verification.record'));
    check('focus lands on the summary, never on the recording button',
      global.document.activeElement === reviewHeading);
    check('official evidence is labelled unchecked until Core checks it',
      root.allText().includes('Evidence not checked yet')
      && Boolean(root.findText('los-btn', 'Check and record')));

    refuseNext = true;
    root.findText('los-btn', 'Check and record').fire('click');
    await waitFor(() => root.allText().includes('Not recorded:'));
    check('a refused check says why, records nothing and keeps the draft',
      root.allText().includes('outside the PDF')
      && root.allText().includes('Your draft is kept')
      && Boolean(root.findText('los-btn', 'Edit')));
    const formEl = root.find('los-atlas-practice-form')[0];
    formEl.fire('keydown', { key: 'Escape' });
    check('Escape from the preview returns to editing with the values kept',
      formEl.hidden === false && field('Physical PDF page').value === '999'
      && !root.find('los-atlas-practice-review-heading')[0]);
    field('Physical PDF page').value = '29';
    field('Physical PDF page').fire('input');
    root.findText('los-btn', 'Preview verification').fire('click');
    const sent = () => calls.envelopes.filter((e) => e.capability === 'practice.verification.record');
    const before = sent().length;
    const snapshot = plugin.store.snapshotId;
    root.findText('los-btn', 'Check and record').fire('click');
    await waitFor(() => sent().length > before);
    // Wait for finishConfirmedWrite() + ctx.done() redraws to settle on screen.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const envelope = sent().at(-1);
    check('confirmation sends one UI gesture with the reviewed snapshot, exact row and both revisions',
      sent().length === before + 1
      && envelope?.channel === 'ui' && envelope.approval.kind === 'direct-user-gesture'
      && envelope.expected_snapshot === snapshot
      && envelope.expected_revisions[note] === 7
      && envelope.expected_revisions['registry-practice-index'] === 3
      && JSON.stringify(envelope.payload.record.expected_old) === JSON.stringify(stored)
      && !Object.prototype.hasOwnProperty.call(envelope.payload.record.expected_old.source_bindings[0], 'quote')
      && !Object.prototype.hasOwnProperty.call(
        envelope.payload.record.expected_old.verifications[0].source_binding, 'quote',
      )
      && envelope.payload.record.artifact_sha256 === digest);
    check('the reviewed alias, page and excerpt reach Core without a user supplied digest',
      JSON.stringify(envelope.payload.record.source_binding) === JSON.stringify({
        source_id: 'source-fixture-book',
        material_relpath: 'source-fixture-book/official answers.pdf',
        page: 29,
        quote: 'Quoted answer',
      }));
    check('RED-GATE 1: after confirmation settles, the list stays loaded with updated status and notice visible',
      root.find('los-atlas-practice-item').length === 1
      && root.allText().includes('1 verified')
      && root.allText().includes('Source-matched')
      && root.allText().includes('Verification recorded.'));

    // RED-GATE 2 & 3: Escape during active submission + stale-snapshot refusal redraw.
    const verifyAfter = root.findText('los-btn', 'Verify A1');
    if (verifyAfter) {
      verifyAfter.fire('click');
      field('Verification method').value = 'confirmed';
      field('Verification method').fire('change');
      root.findText('los-btn', 'Preview verification').fire('click');
      let completeWrite = null;
      delayNextWrite = (fn) => { completeWrite = fn; };
      refuseNext = 'snapshot changed while preparing';
      root.findText('los-btn', 'Confirm and record').fire('click');
      await waitFor(() => typeof completeWrite === 'function');
      root.find('los-atlas-practice-form')[0]?.fire('keydown', { key: 'Escape' });
      check('RED-GATE 3: Escape during active submission cannot dismiss review before Core answers',
        Boolean(root.find('los-atlas-practice-review-heading')[0])
        && root.find('los-atlas-practice-form')[0]?.hidden === false);
      completeWrite();
      await waitFor(() => root.allText().includes('Not recorded:'), 80);
      check('RED-GATE 2: refused write after redraw keeps refusal visible and entered values intact',
        root.allText().includes('Not recorded:')
        && root.allText().includes('snapshot changed')
        && field('Verification method').value === 'confirmed');
    } else {
      check('RED-GATE 2/3: Verify A1 button remained mounted after prior confirmation', false);
    }
    const postRefusalDom = browserDom(view.contentEl);
    const conflictSubmit = postRefusalDom.findText('los-btn', 'Confirm and record');
    check('STALE_SNAPSHOT refusal disables Confirm and record and offers a views refresh, not a repeat read (#29)',
      Boolean(conflictSubmit?.disabled)
      && Boolean(postRefusalDom.findText('los-btn', 'Refresh views and reload items'))
      && !postRefusalDom.findText('los-btn', 'Reload practice items'));
    postRefusalDom.findText('los-btn', 'Edit')?.fire('click');
    browserDom(view.contentEl).findText('los-btn', 'Discard draft')?.fire('click');
    browserDom(view.contentEl).find('los-atlas-practice-form')[0]?.fire('keydown', { key: 'Escape' });

    // Domains lens: live search filtering must keep an open practice form and its focus alive.
    await plugin.nav.openAtlas({ lens: 'domains' });
    const domainRoot = () => browserDom(view.contentEl);
    const selectDomainNote = () => domainRoot().find('los-domain-select-note')
      .find((btn) => btn.getAttribute('data-los-tab') === note);
    await waitFor(() => Boolean(selectDomainNote()));
    selectDomainNote().fire('click');
    await waitFor(() => Boolean(domainRoot().find('los-domain-inspector')[0]
      ?.findText('los-btn', 'Load practice items')));
    domainRoot().find('los-domain-inspector')[0]
      .findText('los-btn', 'Load practice items').fire('click');
    await waitFor(() => Boolean(domainRoot().find('los-domain-inspector')[0]
      ?.findText('los-btn', 'Verify A1')));
    const toggle = domainRoot().find('los-domain-inspector')[0]
      .findText('los-btn', 'Verify A1');
    toggle.fire('click');
    const inspectorDom = domainRoot().find('los-domain-inspector')[0];
    const domainForm = inspectorDom.find('los-atlas-practice-form')[0];
    const excerptInput = inspectorDom.find('los-atlas-practice-field')
      .find((row) => row.children[0].text === 'Evidence excerpt').children[1];
    excerptInput.value = 'Draft excerpt';
    excerptInput.focus();
    const searchInput = domainRoot().find('los-domain-search')[0];
    searchInput.value = 'no-such-note-match';
    searchInput.fire('input');
    const afterSearchInspector = domainRoot().find('los-domain-inspector')[0];
    const afterSearchForm = afterSearchInspector.find('los-atlas-practice-form')[0];
    const afterSearchExcerpt = afterSearchInspector.find('los-atlas-practice-field')
      .find((row) => row.children[0].text === 'Evidence excerpt').children[1];
    check('Domains search input preserves open practice form, draft value and focus',
      afterSearchForm === domainForm && afterSearchForm.hidden === false
      && afterSearchExcerpt.value === 'Draft excerpt'
      && global.document.activeElement === afterSearchExcerpt);
    afterSearchForm.fire('keydown', { key: 'Escape' });
    check('Escape inside Domains practice form closes the form and returns focus to its toggle',
      afterSearchForm.hidden === true && global.document.activeElement === toggle);
    check('a closed form with typed values says its draft is kept',
      afterSearchInspector.find('los-atlas-practice-draft')[0]?.hidden === false);
    toggle.fire('click');
    check('reopening shows the kept draft with a discard action, not a ready preview',
      afterSearchForm.hidden === false
      && Boolean(afterSearchInspector.findText('los-btn', 'Discard draft'))
      && !afterSearchInspector.find('los-atlas-practice-review-heading')[0]);
  } finally {
    plugin.onunload();
  }
  await runAdditionalPracticeLifecycleAndNavSuite();
};

async function runAdditionalPracticeLifecycleAndNavSuite() {
  const {
    boot, check, waitFor, tick, VIEW, Notice,
  } = require('./support');

  function makePracticeContext(noteId, snapshotId, overrides = {}) {
    return {
      contract: 'practice-context-v1',
      schema_version: 1,
      snapshot_id: snapshotId,
      note_id: noteId,
      note_revision: 3,
      practice_index_revision: 4,
      diagnostics: overrides.diagnostics ?? [],
      skipped: overrides.skipped ?? [
        { label: 'S1', reason: 'labeled item has no details answer', line: 12 },
        { label: null, reason: 'malformed question or key', line: 20 },
      ],
      items: overrides.items ?? [
        {
          item_id: `${noteId}#B1`,
          label: 'B1',
          kind: 'flashcard',
          prompt: '**B1.** First question?',
          content_sha256: `sha256:${'1'.repeat(64)}`,
          status: 'unverified',
          checked: false,
          concept_ids: ['concept-fixture-root'],
          ineligibility: [],
          stored_row: null,
          line: 5,
        },
        {
          item_id: `${noteId}#B2`,
          label: 'B2',
          kind: 'worked',
          prompt: '**B2.** Second question?',
          content_sha256: `sha256:${'2'.repeat(64)}`,
          status: 'unverified',
          checked: false,
          concept_ids: ['concept-fixture-root'],
          ineligibility: [],
          stored_row: null,
          line: 15,
        },
      ],
    };
  }

  function findFirstPracticeNote(plugin) {
    const existing = plugin.store.records.find((r) => r.role === 'exercise-bank' || r.role === 'mock-exam');
    if (existing) return { note: existing, conceptId: existing.concept_ids?.[0] ?? 'concept-bayes' };
    const fallback = plugin.store.get('note-fixture-probability');
    if (fallback) {
      fallback.role = 'exercise-bank';
      const folderSource = plugin.store.sources()
        .find((s) => s.material_path && plugin.isMaterialFolder(s.material_path));
      if (folderSource) {
        fallback.sources = [...new Set([...(Array.isArray(fallback.sources) ? fallback.sources : []), folderSource.id])];
      }
      return { note: fallback, conceptId: 'concept-bayes' };
    }
    return { note: null, conceptId: 'concept-bayes' };
  }

  function findFolderSourceForNote(plugin, note) {
    const sources = Array.isArray(note?.sources) ? note.sources : [];
    for (const id of sources) {
      const rec = plugin.store.get(id);
      if (rec?.type === 'source' && rec.material_path && plugin.isMaterialFolder(rec.material_path)) {
        return rec;
      }
    }
    return null;
  }

  // Two identical bank titles and item labels must not confuse question identity.
  {
    const { app, plugin, calls } = await boot({ settings: { uiDesign: 'study-desk' }, patchManifest(manifest) {
      const first = manifest.records.find((row) => row.id === 'note-fixture-probability');
      first.role = 'exercise-bank';
      const second = manifest.records.find((row) => row.id === 'note-fixture-python-wiring');
      Object.assign(second, { title: first.title, role: first.role, concepts: first.concepts });
    } });
    try {
      plugin.gateway.practiceContext = async (id, snapshot) => makePracticeContext(id, snapshot);
      const leaf = await plugin.nav.openAtlas({ concept: 'concept-bayes' });
      const root = browserDom(leaf.view.contentEl);
      const load = root.find('los-btn').filter((n) => n.text === 'Load practice items');
      const writes = calls.envelopes.length;
      check('two banks with the same title still have distinct load names',
        load.length === 2 && new Set(load.map((b) => b.getAttribute('aria-label'))).size === 2,
        load.map((b) => b.getAttribute('aria-label')).join(' / '));
      for (const action of load) action.fire('click');
      await waitFor(() => root.find('los-practice-controls').length === 2);
      const banks = root.find('sd-atlas-practice-note');
      for (const bank of banks) bank.findText('los-btn', 'Start practice').fire('click');
      const answerNames = banks.map((bank) => bank.findText('los-btn', 'Check your answer in the note').getAttribute('aria-label'));
      check('the same label in two banks has two answer names', new Set(answerNames).size === 2);
      banks[1].findText('los-btn', 'Next question').fire('click');
      const expected = banks[1].getAttribute('data-bank') + '#B2';
      await plugin.nav.openAtlas({ concept: 'concept-wahrscheinlichkeit' }, leaf);
      const back = root.find('sd-return-question')[0];
      check('a detour offers the precise question and bank', back?.allText().includes('Return to question B2'));
      back?.fire('click');
      await waitFor(() => leaf.view.state.concept === 'concept-bayes');
      await tick();
      check('return to practice focuses the same item, with no learner write',
        global.document.activeElement?.getAttribute('data-question-id') === expected
        && calls.envelopes.length === writes && app.workspace.getLeavesOfType(VIEW.atlas).length === 1);
    } finally { plugin.onunload(); }
  }

  // Suite A: Toggle Draft kept badge, empty alias PDF picker, skipped label,
  // snapshot reconciliation (unchanged, hash change, stored_row change, removed item, unavailable refresh),
  // delayed response race, uncertain outcome, and two synchronized Practice surfaces.
  {
    const { app, plugin, calls } = await boot();
    try {
      const { note, conceptId } = findFirstPracticeNote(plugin);
      const noteId = note.id;
      const folderSource = findFolderSourceForNote(plugin, note);
      if (folderSource) {
        // Test empty material alias PDF picker does not produce a leading slash.
        folderSource.material = '';
      }
      let currentSnapshot = plugin.store.snapshotId;
      let contextBySnapshot = new Map([
        [currentSnapshot, makePracticeContext(noteId, currentSnapshot)],
      ]);
      let nextLoadMode = 'immediate';
      let delayedResolve = null;
      let failNextLoad = false;
      plugin.gateway.practiceContext = async (id, snap) => {
        if (failNextLoad) {
          failNextLoad = false;
          throw new Error('Temporary Core outage');
        }
        if (nextLoadMode === 'delayed') {
          nextLoadMode = 'immediate';
          return await new Promise((resolve) => { delayedResolve = resolve; });
        }
        const ctx = contextBySnapshot.get(snap);
        if (!ctx) throw new Error(`Missing mock context for ${snap}`);
        return { ...ctx, note_id: id, snapshot_id: snap };
      };

      const leaf1 = await plugin.nav.openAtlas({ concept: conceptId, lens: 'prerequisites' });
      const leaf2 = app.workspace.getLeaf(true);
      await leaf2.setViewState({
        type: VIEW.atlas,
        active: true,
        state: { concept: conceptId, module: null, lens: 'prerequisites', depth: 1 },
      });
      const root1 = () => browserDom(leaf1.view.contentEl);
      const root2 = () => browserDom(leaf2.view.contentEl);

      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => Boolean(root1().findText('los-btn', 'Verify B1')));
      check('two open Practice surfaces synchronize when one loads items',
        Boolean(root2().findText('los-btn', 'Verify B1')));

      const beforePractice = calls.envelopes.length;
      root1().findText('los-btn', 'Start practice').fire('click');
      const attempts = () => root1().find('los-atlas-practice-attempt').filter((row) => !row.hidden);
      check('the first of two prompts opens alone without a previous item',
        attempts().length === 1 && attempts()[0].allText().includes('First question?')
        && attempts()[0].findText('los-btn', 'Previous question').disabled);
      attempts()[0].findText('los-btn', 'Next question').fire('click');
      check('Next stays in this bank and stops at the last question',
        attempts().length === 1 && attempts()[0].allText().includes('Second question?')
        && attempts()[0].findText('los-btn', 'Next question').disabled);
      attempts()[0].findText('los-btn', 'Previous question').fire('click');
      check('Previous recovers the first prompt and practice sends no write',
        attempts()[0].allText().includes('First question?') && calls.envelopes.length === beforePractice);
      root1().findText('los-btn', 'Verify stored answers').fire('click');
      const pickedFolderSource = folderSource ?? {
        id: 'source-empty-alias-folder',
        type: 'source',
        title: 'Folder without material alias',
        material: '',
        material_path: 'materials/empty-alias-folder',
      };
      if (!folderSource) {
        const origGet = plugin.store.get.bind(plugin.store);
        const origIsFolder = plugin.isMaterialFolder.bind(plugin);
        const origListFolder = plugin.listMaterialFolder.bind(plugin);
        plugin.store.get = (id) => (id === pickedFolderSource.id ? pickedFolderSource : origGet(id));
        plugin.isMaterialFolder = (p) => p === pickedFolderSource.material_path || origIsFolder(p);
        plugin.listMaterialFolder = (p) => (p === pickedFolderSource.material_path
          ? [{ name: 'lecture-01.pdf', path: `${pickedFolderSource.material_path}/lecture-01.pdf`, isDirectory: false }]
          : origListFolder(p));
        note.sources = [...new Set([...(Array.isArray(note.sources) ? note.sources : []), pickedFolderSource.id])];
      }
      // Empty material alias PDF picker check.
      root1().findText('los-btn', 'Verify B1').fire('click');
      const form1 = () => root1().find('los-atlas-practice-form')[0];
      const field = (domRoot, label) => domRoot.find('los-atlas-practice-field')
        .find((row) => row.children[0].text === label).children[1];
      field(form1(), 'Verification method').value = 'source-matched';
      field(form1(), 'Verification method').fire('change');
      field(form1(), 'Primary evidence source').value = pickedFolderSource.id;
      field(form1(), 'Primary evidence source').fire('change');
      const pickerSel = field(form1(), 'PDF in this source');
      const firstPdf = pickerSel.children.find((opt) => opt.getAttribute?.('value'));
      if (firstPdf) {
        pickerSel.value = firstPdf.getAttribute('value');
        pickerSel.fire('change');
      }
      const relVal = field(form1(), 'PDF path relative to materials').value;
      check('folder PDF picker omits leading slash when source has no material alias',
        Boolean(firstPdf) && Boolean(relVal) && !relVal.startsWith('/'));
      // Switch B1 back cleanly and type confirmed draft on B2, then collapse via toggle button (P3 fix).
      root1().findText('los-btn', 'Discard draft')?.fire('click');
      root1().findText('los-btn', 'Verify B1').fire('click');

      root1().findText('los-btn', 'Verify B2').fire('click');
      const formB2 = () => root1().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B2`);
      const formB2El = formB2().find('los-atlas-practice-form')[0];
      field(formB2El, 'Verification method').value = 'confirmed';
      field(formB2El, 'Verification method').fire('change');

      // Sibling surface 2 also reflects open B2 draft and collapse badge sync.
      const s2FormB2 = root2().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B2`);
      check('two open Practice surfaces synchronize open form and draft values',
        s2FormB2?.find('los-atlas-practice-form')[0]?.hidden === false
        && field(s2FormB2, 'Verification method').value === 'confirmed');

      // Collapse B2 by clicking Verify B2 toggle (not Escape) -> Draft kept badge becomes visible!
      root1().findText('los-btn', 'Verify B2').fire('click');
      check('collapsing form via Verify toggle shows Draft kept badge',
        formB2().find('los-atlas-practice-draft')[0]?.hidden === false);

      // Reopen B2 and enter Preview mode.
      root1().findText('los-btn', 'Verify B2').fire('click');
      formB2().findText('los-btn', 'Preview verification').fire('click');
      check('preview opens on B2 cleanly',
        Boolean(formB2().find('los-atlas-practice-review-heading')[0]));

      // Unchanged item hash & stored_row across snapshot advance drops previewing -> editing and retains fields.
      const snap2 = `sha256:${'a'.repeat(64)}`;
      contextBySnapshot.set(snap2, makePracticeContext(noteId, snap2));
      plugin.store.snapshotId = snap2;
      currentSnapshot = snap2;
      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => !root1().allText().includes('Loading practice items'));
      check('unchanged snapshot advance drops active preview back to editing while retaining draft',
        !formB2().find('los-atlas-practice-review-heading')[0]
        && field(formB2(), 'Verification method').value === 'confirmed');

      // Changed item hash shows explicit warning while retaining draft values.
      const snap3 = `sha256:${'b'.repeat(64)}`;
      const changedB2 = makePracticeContext(noteId, snap3);
      changedB2.items[1].content_sha256 = `sha256:${'9'.repeat(64)}`;
      contextBySnapshot.set(snap3, changedB2);
      plugin.store.snapshotId = snap3;
      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => !root1().allText().includes('Loading practice items'));
      check('changed item content_sha256 retains draft with explicit stale-content warning',
        formB2().allText().includes("item's text changed since you started drafting")
        && field(formB2(), 'Verification method').value === 'confirmed');

      // Changed stored_row shows explicit stored-record notice.
      const snap4 = `sha256:${'c'.repeat(64)}`;
      const rowChangedB2 = makePracticeContext(noteId, snap4);
      rowChangedB2.items[1].content_sha256 = `sha256:${'9'.repeat(64)}`;
      rowChangedB2.items[1].stored_row = { status: 'disputed' };
      contextBySnapshot.set(snap4, rowChangedB2);
      plugin.store.snapshotId = snap4;
      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => !root1().allText().includes('Loading practice items'));
      check('changed stored_row retains draft and notifies user to review',
        formB2().allText().includes('stored verification record changed')
        && field(formB2(), 'Verification method').value === 'confirmed');

      // Unavailable refreshed context preserves draft values and disables Preview verification.
      failNextLoad = true;
      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => Boolean(root1().findText('los-btn', 'Try again')));
      const previewUnavailable = formB2().findText('los-btn', 'Preview verification');
      check('unavailable refreshed context preserves draft fields and disables Preview verification',
        Boolean(root1().find('los-atlas-practice-failure')[0])
        && Boolean(previewUnavailable?.disabled)
        && field(formB2(), 'Verification method').value === 'confirmed');

      // Recover via Try again -> Preview re-enabled.
      root1().findText('los-btn', 'Try again').fire('click');
      await waitFor(() => !root1().find('los-atlas-practice-failure')[0]);
      check('recovering from failed refresh re-enables Preview verification with kept draft',
        formB2().findText('los-btn', 'Preview verification')?.disabled === false
        && field(formB2(), 'Verification method').value === 'confirmed');

      // Removed item does not transfer its draft to another item (B1) and disables verification.
      const snap5 = `sha256:${'d'.repeat(64)}`;
      const removedCtx = makePracticeContext(noteId, snap5);
      removedCtx.items = [removedCtx.items[0]];
      contextBySnapshot.set(snap5, removedCtx);
      plugin.store.snapshotId = snap5;
      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => !root1().allText().includes('Loading practice items'));
      const b1Row = root1().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B1`);
      const removedRow = root1().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B2`);
      check('removed item keeps detached warning and never transfers draft to another item',
        root1().allText().includes('Removed from note')
        && !removedRow?.findText('los-btn', 'Preview verification')
        && b1Row?.find('los-atlas-practice-draft')[0]?.hidden === true);
      removedRow?.findText('los-btn', 'Discard draft')?.fire('click');

      // Delayed practiceContext response from older generation cannot overwrite newer load.
      const snap6 = `sha256:${'e'.repeat(64)}`;
      const snap7 = `sha256:${'f'.repeat(64)}`;
      contextBySnapshot.set(snap6, makePracticeContext(noteId, snap6));
      const newCtx = makePracticeContext(noteId, snap7);
      newCtx.items[0].prompt = '**B1.** Fresh snapshot question?';
      contextBySnapshot.set(snap7, newCtx);

      nextLoadMode = 'delayed';
      plugin.store.snapshotId = snap6;
      root1().findText('los-btn', 'Load practice items').fire('click');
      plugin.store.snapshotId = snap7;
      root1().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => root1().allText().includes('Loading practice items') === false && Boolean(root1().findText('los-btn', 'Practise B1')));
      const b1Practise = root1().findText('los-btn', 'Practise B1');
      b1Practise.fire('click');
      delayedResolve(makePracticeContext(noteId, snap6));
      await tick(20);
      check('delayed older practiceContext response cannot overwrite newer loaded context',
        root1().allText().includes('Fresh snapshot question?')
        && !root1().allText().includes('First question?'));
      b1Practise.fire('click');

      // Concurrent submit lock + uncertain outcome stops re-submit and opens Diagnostics.
      const origRunLos = plugin.runLos.bind(plugin);
      let finishPendingCli = null;
      let cliCalls = 0;
      plugin.runLos = (args, callback, stdin, traceParent) => {
        if (typeof stdin === 'string' && stdin.includes('practice.verification.record')) {
          cliCalls += 1;
          if (cliCalls === 1) {
            finishPendingCli = () => callback(new Error('killed mid-commit'), '', 'partial output');
            return;
          }
          callback(new Error('killed during replay'), '', 'partial output');
          return;
        }
        origRunLos(args, callback, stdin, traceParent);
      };
      const s1B1 = () => root1().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B1`);
      const s2B1 = () => root2().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B1`);
      s1B1().findText('los-btn', 'Verify B1').fire('click');
      field(s1B1(), 'Verification method').value = 'confirmed';
      field(s1B1(), 'Verification method').fire('change');
      s1B1().findText('los-btn', 'Preview verification').fire('click');
      const confirm1 = s1B1().findText('los-btn', 'Confirm and record');
      confirm1.fire('click');
      await waitFor(() => finishPendingCli !== null);
      const confirm2 = s2B1().findText('los-btn', 'Confirm and record');
      // Surface 2 immediately locks too and rejects duplicate click.
      check('submitting in Surface 1 locks Surface 2 against duplicate submission',
        confirm1.disabled === true && confirm2?.disabled === true && cliCalls === 1);
      confirm2?.fire('click');
      await tick(10);
      check('clicking disabled Surface 2 confirm does not dispatch duplicate write',
        cliCalls === 1);

      finishPendingCli();
      await waitFor(() => root1().allText().includes('Outcome unconfirmed'));
      plugin.runLos = origRunLos;
      const uncertainConfirm = s1B1().findText('los-btn', 'Confirm and record');
      const uncertainEdit = s1B1().findText('los-btn', 'Edit');
      const diagBtn = s1B1().findText('los-btn', 'Open Diagnostics');
      // Pressing Escape while uncertain cannot revert back to editing.
      s1B1().find('los-atlas-practice-form')[0]?.fire('keydown', { key: 'Escape' });
      s1B1().findText('los-btn', 'Verify B1').fire('click');
      check('uncertain outcome disables submit & Edit and links to Diagnostics',
        uncertainConfirm?.disabled === true
        && uncertainEdit?.disabled === true
        && Boolean(diagBtn)
        && s1B1().allText().includes('Outcome unconfirmed — do not re-submit.'));

      // Skipped return wording names entry label or 'skipped entry' (P3 fix).
      Notice.log.length = 0;
      const openS1 = root1().findText('los-btn', 'Open S1 in the note');
      const openUnlabeled = root1().findText('los-btn', 'Open the note');
      openS1?.fire('click');
      await tick(10);
      openUnlabeled?.fire('click');
      await tick(10);
      check('skipped item return notice names entry label or skipped entry instead of generic practice',
        Notice.log.some((m) => m.includes('return to S1.'))
        && Notice.log.some((m) => m.includes('return to skipped entry.')));

      diagBtn?.fire('click');
      await tick(10);
      check('Open Diagnostics button from uncertain outcome opens Diagnostics view',
        app.workspace.getLeavesOfType(VIEW.diagnostics).length > 0);
    } finally {
      plugin.onunload();
    }
  }

  // Suite B: Per-leaf return navigation (survives redraw, concurrent opens, reused note leaf,
  // missing control fallback, closed originating leaf, and onunload cleanup).
  {
    const { app, plugin } = await boot();
    let unloaded = false;
    try {
      const { note, conceptId } = findFirstPracticeNote(plugin);
      const noteId = note.id;
      plugin.gateway.practiceContext = async (id, snap) => ({
        contract: 'practice-context-v1',
        schema_version: 1,
        snapshot_id: snap,
        note_id: id,
        note_revision: 1,
        practice_index_revision: 1,
        diagnostics: [],
        skipped: [],
        items: [{
          item_id: `${id}#N1`,
          label: 'N1',
          kind: 'flashcard',
          prompt: '**N1.** Nav question?',
          content_sha256: `sha256:${'3'.repeat(64)}`,
          status: 'unverified',
          checked: false,
          concept_ids: [conceptId],
          ineligibility: [],
          stored_row: null,
          line: 8,
        }],
      });

      const atlasA = await plugin.nav.openAtlas({ concept: conceptId, lens: 'prerequisites' });
      const domA = () => browserDom(atlasA.view.contentEl);
      domA().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => Boolean(domA().findText('los-btn', 'Practise N1')));
      domA().findText('los-btn', 'Practise N1').fire('click');
      const checkBtnA = domA().findText('los-btn', 'Check your answer in the note');
      const focusId = checkBtnA.getAttribute('data-los-focus-id');
      checkBtnA.fire('click');
      await tick(20);
      const leafForPath = (targetPath) => {
        let match = null;
        app.workspace.iterateAllLeaves((l) => {
          if (!match && l.view?.file?.path === targetPath) match = l;
        });
        return match;
      };
      const noteLeaf1 = leafForPath(note.path);
      // Redraw Atlas A while the note tab is open!
      atlasA.view.render();
      const remountedBtnA = domA().findText('los-btn', 'Check your answer in the note');
      check('redraw while note tab is open replaces button instance but keeps focus ID',
        Boolean(focusId) && remountedBtnA && remountedBtnA !== checkBtnA
        && remountedBtnA.getAttribute('data-los-focus-id') === focusId);

      // Open a second independent note from a second Atlas leaf concurrently.
      const atlasB = app.workspace.getLeaf(true);
      await atlasB.setViewState({
        type: VIEW.atlas,
        active: true,
        state: { concept: conceptId, module: null, lens: 'prerequisites', depth: 1 },
      });
      const domB = () => browserDom(atlasB.view.contentEl);
      await waitFor(() => Boolean(domB().findText('los-btn', 'Check your answer in the note')));
      const secondaryPath = plugin.store.records.find(
        (r) => typeof r.path === 'string' && r.path.endsWith('.md') && r.path !== note.path
          && app.vault.getAbstractFileByPath(r.path),
      )?.path;
      // Open note via plugin.openNoteAt from atlasB's button to test concurrent leaf returns & reuse.
      if (secondaryPath) {
        const btnB = domB().findText('los-btn', 'Practise N1');
        btnB.setAttribute('data-los-focus-id', 'concurrent-b-btn');
        await plugin.openNoteAt(secondaryPath, { line: 3, mode: 'preview' }, btnB, 'N1');
      }
      const noteLeaf2 = secondaryPath ? leafForPath(secondaryPath) : null;

      const closeLeaf = (leaf) => {
        leaf.detach();
        app.workspace.trigger('layout-change');
      };
      // Close noteLeaf1 -> returns to atlasA and focuses remountedBtnA (despite Atlas A having redrawn)!
      app.workspace.revealed = null;
      app.workspace.active = null;
      closeLeaf(noteLeaf1);
      await tick(10);
      check('closing note after Atlas redraw still reveals atlasA and focuses remounted control',
        app.workspace.revealed === atlasA
        && app.workspace.active === atlasA
        && global.document.activeElement === remountedBtnA);

      // Closing noteLeaf2 independently returns to atlasB (concurrent callback wasn't overwritten).
      if (noteLeaf2) {
        app.workspace.revealed = null;
        app.workspace.active = null;
        closeLeaf(noteLeaf2);
        await tick(10);
        check('concurrent second note return still returns to atlasB cleanly',
          app.workspace.revealed === atlasB && app.workspace.active === atlasB);
      }

      // Reused note leaf: atlasA opens note.md, then atlasB opens the SAME note.md -> closing returns to atlasB!
      const openBtnA = domA().findText('los-btn', 'Check your answer in the note');
      openBtnA.fire('click');
      await tick(20);
      const openBtnB = domB().findText('los-btn', 'Check your answer in the note');
      openBtnB.fire('click');
      await tick(20);
      const sharedNoteLeaf = leafForPath(note.path);
      app.workspace.revealed = null;
      app.workspace.active = null;
      closeLeaf(sharedNoteLeaf);
      await tick(10);
      check('reusing an open note leaf transfers its close-return target to the newest caller (atlasB)',
        app.workspace.revealed === atlasB && app.workspace.active === atlasB);

      // Missing focus control fallback (originating leaf navigated elsewhere) & closed originating leaf.
      domB().findText('los-btn', 'Check your answer in the note').fire('click');
      await tick(20);
      await atlasB.setViewState({
        type: VIEW.atlas,
        active: true,
        state: { concept: null, module: null, lens: 'domains', depth: 1 },
      });
      const fallbackNoteLeaf = leafForPath(note.path);
      let threwOnFallback = false;
      app.workspace.revealed = null;
      app.workspace.active = null;
      try {
        closeLeaf(fallbackNoteLeaf);
        await tick(10);
      } catch {
        threwOnFallback = true;
      }
      check('missing target control still reveals originating leaf without throwing',
        !threwOnFallback && app.workspace.revealed === atlasB && app.workspace.active === atlasB);

      // Closed originating leaf & onunload cleanup do not throw or reveal stale leaf.
      domA().findText('los-btn', 'Check your answer in the note').fire('click');
      await tick(20);
      closeLeaf(atlasA);
      const orphanNoteLeaf = leafForPath(note.path);
      app.workspace.revealed = null;
      app.workspace.active = null;
      closeLeaf(orphanNoteLeaf);
      await tick(10);
      check('closing note after originating leaf closed does not reveal dead leaf',
        app.workspace.revealed !== atlasA && app.workspace.active !== atlasA);

      // Unload cleanup removes pending return callbacks.
      const postBtn = browserDom(atlasB.view.contentEl).find('los-btn')[0];
      if (postBtn) {
        await plugin.openNoteAt(note.path, { line: 2, mode: 'preview' }, postBtn, 'B');
      }
      const beforeUnloadLeaf = leafForPath(note.path);
      plugin.onunload();
      unloaded = true;
      app.workspace.revealed = null;
      app.workspace.active = null;
      if (beforeUnloadLeaf) closeLeaf(beforeUnloadLeaf);
      await tick(10);
      check('onunload clears pending ResourceOpener return callbacks',
        app.workspace.revealed === null
        && app.workspace.active === null
        && !plugin.practiceState.noteState(noteId).context);
    } finally {
      if (!unloaded) plugin.onunload();
    }
  }

  // Suite C: Slice F Practice lifecycle regressions — submission admission (sibling & queued),
  // post-recovery confirmation-identity matching, same-snapshot refusal unlock, and changed stored_row safety.
  {
    const field = (domRoot, label) => domRoot.find('los-atlas-practice-field')
      .find((row) => row.children[0].text === label).children[1];
    const bootPractice = () => boot({
      patchManifest(manifest) {
        const practice = manifest.records.find((r) => r.id === 'note-fixture-probability');
        if (practice) practice.role = 'exercise-bank';
      },
    });

    // C1: Sibling submission in the same note is rejected at admission without disabled buttons or false active-write text;
    // an unrelated external gateway.isBusy write is queued cleanly and displays honest queued state.
    const { plugin } = await bootPractice();
    try {
      const { note, conceptId } = findFirstPracticeNote(plugin);
      const noteId = note.id;
      const snap = plugin.store.snapshotId;
      const ctxMap = new Map([[snap, makePracticeContext(noteId, snap)]]);
      let releaseFirstWrite = null;
      let dispatchCount = 0;
      const dispatchedIdentities = [];
      const origRunLos = plugin.runLos.bind(plugin);

      plugin.gateway.practiceContext = async (id, targetSnap) => ({
        ...ctxMap.get(targetSnap),
        note_id: id,
        snapshot_id: targetSnap,
      });
      plugin.runLos = (args, callback, stdin, traceParent) => {
        if (typeof stdin === 'string' && stdin.includes('practice.verification.record')) {
          dispatchCount += 1;
          const env = JSON.parse(stdin);
          dispatchedIdentities.push({ requestId: env.request_id, idempotencyKey: env.idempotency_key });
          if (dispatchCount === 1) {
            releaseFirstWrite = () => {
              const recordedCtx = makePracticeContext(noteId, snap);
              recordedCtx.items[0].status = 'confirmed';
              recordedCtx.items[0].checked = true;
              ctxMap.set(snap, recordedCtx);
              callback(null, JSON.stringify({
                ...gatewayConfirmation(env),
                snapshot_after: snap,
              }), '');
            };
            return;
          }
          const recordedSecond = makePracticeContext(noteId, snap);
          recordedSecond.items[0].status = 'confirmed';
          recordedSecond.items[0].checked = true;
          recordedSecond.items[1].status = 'confirmed';
          recordedSecond.items[1].checked = true;
          ctxMap.set(snap, recordedSecond);
          callback(null, JSON.stringify({
            ...gatewayConfirmation(env),
            snapshot_after: snap,
          }), '');
          return;
        }
        origRunLos(args, callback, stdin, traceParent);
      };

      const leaf = await plugin.nav.openAtlas({ concept: conceptId, lens: 'prerequisites' });
      const root = () => browserDom(leaf.view.contentEl);
      const itemRow = (label) => root().find('los-atlas-practice-item')
        .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#${label}`);

      root().findText('los-btn', 'Load practice items').fire('click');
      await waitFor(() => Boolean(root().findText('los-btn', 'Verify B1')));

      // Preview both B1 and B2.
      itemRow('B1').findText('los-btn', 'Verify B1').fire('click');
      field(itemRow('B1'), 'Verification method').value = 'confirmed';
      field(itemRow('B1'), 'Verification method').fire('change');
      itemRow('B1').findText('los-btn', 'Preview verification').fire('click');

      itemRow('B2').findText('los-btn', 'Verify B2').fire('click');
      field(itemRow('B2'), 'Verification method').value = 'confirmed';
      field(itemRow('B2'), 'Verification method').fire('change');
      itemRow('B2').findText('los-btn', 'Preview verification').fire('click');

      // Start B1 and pause it in-flight.
      itemRow('B1').findText('los-btn', 'Confirm and record').fire('click');
      await waitFor(() => releaseFirstWrite !== null);

      // Click Confirm and record on sibling B2 while B1 is active.
      const b2Confirm = itemRow('B2').findText('los-btn', 'Confirm and record');
      const b2Edit = itemRow('B2').findText('los-btn', 'Edit');
      b2Confirm.fire('click');
      await tick(10);

      check('rejected sibling submission never disables buttons or displays active write text',
        dispatchCount === 1
        && b2Confirm.disabled === false
        && b2Edit.disabled === false
        && !itemRow('B2').allText().includes('Recording verification…')
        && !itemRow('B2').allText().includes('Checking the evidence and recording…')
        && itemRow('B2').allText().includes('Wait for the active verification in this note to finish'));

      // Verify B2 Edit still works while B1 is in-flight.
      b2Edit.fire('click');
      check('rejected sibling B2 remains editable before active B1 finishes',
        !itemRow('B2').find('los-atlas-practice-review-heading')[0]
        && field(itemRow('B2'), 'Verification method').disabled === false);

      releaseFirstWrite();
      await waitFor(() => Boolean(itemRow('B2')) && !root().allText().includes('Refreshing items')
        && root().allText().includes('Verification recorded.'));

      // Unrelated gateway write queued in plugin.gateway shows queued state (never dropped) and succeeds after.
      itemRow('B2').findText('los-btn', 'Preview verification').fire('click');
      let releaseExternalWrite = null;
      const externalPromise = plugin.gateway.enqueue(
        () => new Promise((resolve) => { releaseExternalWrite = resolve; }),
      );
      await waitFor(() => releaseExternalWrite !== null && plugin.gateway.isBusy === true);

      const queuedB2Confirm = itemRow('B2').findText('los-btn', 'Confirm and record');
      queuedB2Confirm.fire('click');
      await tick(10);
      check('unrelated gateway.isBusy queues B2 with queued feedback rather than silently dropping',
        plugin.practiceState.noteState(noteId).forms.get(`${noteId}#B2`)?.phase === 'submitting'
        && queuedB2Confirm.disabled === true
        && itemRow('B2').allText().includes('Queued behind the running LearningOS write')
        && dispatchCount === 1);

      releaseExternalWrite();
      await externalPromise;
      await waitFor(() => dispatchCount === 2 && plugin.practiceState.noteState(noteId).submittingItemId === null);
      check('queued B2 write runs cleanly once unrelated gateway write finishes',
        dispatchedIdentities.length === 2 && root().allText().includes('Verification recorded.'));
    } finally {
      plugin.onunload();
    }

    // C2: Same-snapshot recovery settlement (both AI prepare not-prepared & same-snapshot confirmation of
    // another write & manual Load practice items fallback) unlocks uncertain B1 back to editable draft.
    {
      const { plugin } = await bootPractice();
      try {
        const { note, conceptId } = findFirstPracticeNote(plugin);
        const noteId = note.id;
        const sameSnap = plugin.store.snapshotId;
        const origRunLos = plugin.runLos.bind(plugin);
        let contextCalls = 0;

        plugin.gateway.practiceContext = async (id, targetSnap) => {
          contextCalls += 1;
          return makePracticeContext(id, targetSnap);
        };
        plugin.store.load = async () => {
          plugin.store.snapshotId = sameSnap;
          plugin.store.stale = false;
          return true;
        };
        let aiPhase = 'fail';
        plugin.runLos = (args, callback, stdin, traceParent) => {
          if (args[0] === 'ai-action-prepare') {
            if (aiPhase === 'fail') {
              callback(new Error('network drop before ack'), '', '');
              return;
            }
            callback(Object.assign(new Error('refused'), { code: 1 }), JSON.stringify({
              ok: false,
              error: { code: 'INVALID_REQUEST', message: 'The excerpt was not prepared.' },
            }), '');
            return;
          }
          if (args[0] === 'ai-action-status') {
            if (aiPhase === 'fail') {
              callback(new Error('status unreadable'), '', '');
              return;
            }
            callback(Object.assign(new Error('not found'), { code: 1 }), JSON.stringify({
              ok: false,
              error: { code: 'NOT_FOUND', message: 'missing', details: { reason: 'NOT_FOUND' } },
            }), '');
            return;
          }
          origRunLos(args, callback, stdin, traceParent);
        };

        const leaf = await plugin.nav.openAtlas({ concept: conceptId, lens: 'prerequisites' });
        const root = () => browserDom(leaf.view.contentEl);
        const b1Row = () => root().find('los-atlas-practice-item')
          .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B1`);

        root().findText('los-btn', 'Load practice items').fire('click');
        await waitFor(() => Boolean(root().findText('los-btn', 'Verify B1')));
        b1Row().findText('los-btn', 'Verify B1').fire('click');
        field(b1Row(), 'Verification method').value = 'confirmed';
        field(b1Row(), 'Verification method').fire('change');
        b1Row().findText('los-btn', 'Preview verification').fire('click');

        // Sub-case 2a: interrupted ai-prepare leaves recovery unresolved; B1 submit enters uncertain;
        // retryRecoveredWrite() settles not-prepared at the EXACT SAME snapshot.
        aiPhase = 'fail';
        await plugin.aiActions.prepareGardenShelving('garden-fixture-01').catch(() => {});

        b1Row().findText('los-btn', 'Confirm and record').fire('click');
        await waitFor(() => b1Row().allText().includes('Outcome unconfirmed'));
        check('interrupted recovery locks B1 into uncertain before Diagnostics settlement',
          plugin.recovery.unresolved === true
          && b1Row().findText('los-btn', 'Confirm and record')?.disabled === true);

        aiPhase = 'refuse-prepare';
        const callsBeforeSettlement = contextCalls;
        await plugin.retryRecoveredWrite();
        await tick(20);

        check('same-snapshot not-prepared settlement unlocks uncertain B1 back to editable draft',
          plugin.recovery.unresolved === false
          && plugin.recoveryBlocked === false
          && plugin.store.snapshotId === sameSnap
          && !b1Row().allText().includes('Outcome unconfirmed')
          && !b1Row().find('los-atlas-practice-review-heading')[0]
          && b1Row().allText().includes('Gateway recovery settled without recording')
          && field(b1Row(), 'Verification method').value === 'confirmed'
          && b1Row().findText('los-btn', 'Preview verification')?.disabled === false
          && contextCalls === callsBeforeSettlement);

        // Sub-case 2b: uncertain cleared directly at same snapshot -> prepareRender unlocks cleanly.
        b1Row().findText('los-btn', 'Preview verification').fire('click');
        aiPhase = 'fail';
        await plugin.aiActions.prepareGardenShelving('garden-fixture-01').catch(() => {});
        b1Row().findText('los-btn', 'Confirm and record').fire('click');
        await waitFor(() => b1Row().allText().includes('Outcome unconfirmed'));

        await plugin.recovery.clearAiPrepare(plugin.recovery.aiPrepare());
        leaf.view.render();
        await waitFor(() => !b1Row().allText().includes('Outcome unconfirmed'));
        check('same-snapshot prepareRender unlocks settled uncertain B1 cleanly',
          !b1Row().find('los-atlas-practice-review-heading')[0]
          && field(b1Row(), 'Verification method').value === 'confirmed'
          && b1Row().findText('los-btn', 'Preview verification')?.disabled === false);

        // Repeat with manual Load practice items (fromRecordedRefresh = false) unlocking uncertain B1 at same snapshot.
        b1Row().findText('los-btn', 'Preview verification').fire('click');
        aiPhase = 'fail';
        await plugin.aiActions.prepareGardenShelving('garden-fixture-01').catch(() => {});
        b1Row().findText('los-btn', 'Confirm and record').fire('click');
        await waitFor(() => b1Row().allText().includes('Outcome unconfirmed'));

        await plugin.recovery.clearAiPrepare(plugin.recovery.aiPrepare());
        root().findText('los-btn', 'Load practice items').fire('click');
        await waitFor(() => !plugin.practiceState.noteState(noteId).loading
          && !b1Row().allText().includes('Outcome unconfirmed'));
        check('same-snapshot Load practice items also unlocks settled uncertain B1 cleanly',
          !b1Row().find('los-atlas-practice-review-heading')[0]
          && field(b1Row(), 'Verification method').value === 'confirmed'
          && b1Row().findText('los-btn', 'Preview verification')?.disabled === false);
      } finally {
        plugin.onunload();
      }
    }

    // C3: Post-recovery confirmation with changed stored_row under a DIFFERENT confirmation identity
    // (both mismatched settlement and real retryRecoveredWrite of an unrelated capability) must NOT report success.
    {
      const { plugin } = await bootPractice();
      try {
        const { note, conceptId } = findFirstPracticeNote(plugin);
        const noteId = note.id;
        const snap1 = plugin.store.snapshotId;
        const snap2 = `sha256:${'d'.repeat(64)}`;
        const snap3 = `sha256:${'e'.repeat(64)}`;
        const origRunLos = plugin.runLos.bind(plugin);
        let activeSnap = snap1;
        let practiceAttempts = 0;
        let captureAttempts = 0;

        plugin.gateway.practiceContext = async (id, targetSnap) => {
          const ctx = makePracticeContext(id, targetSnap);
          if (targetSnap === snap2) {
            ctx.items[0].stored_row = { status: 'disputed', note: 'concurrent edit' };
          } else if (targetSnap === snap3) {
            ctx.items[0].stored_row = { status: 'disputed', note: 'external edit before snap3' };
          }
          return ctx;
        };
        plugin.store.load = async () => {
          plugin.store.snapshotId = activeSnap;
          plugin.store.stale = false;
          return true;
        };
        plugin.runLos = (args, callback, stdin, traceParent) => {
          if (args[0] === 'ui-capability') {
            const env = JSON.parse(stdin);
            if (args.includes('--replay-only')) {
              const refusal = gatewayRefusal(env, 'UNCONFIRMED', 'no committed receipt exists');
              refusal.error.details = { receipt_absent: true, guards_current: true };
              return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(refusal), '');
            }
            if (env.capability === 'practice.verification.record') {
              practiceAttempts += 1;
              if (practiceAttempts <= 2) {
                callback(new Error('killed before response'), '', '');
                return;
              }
            }
            if (env.capability === 'capture.create') {
              captureAttempts += 1;
              if (captureAttempts <= 2) {
                callback(new Error('capture killed before response'), '', '');
                return;
              }
              activeSnap = snap3;
            }
            callback(null, JSON.stringify({
              ...gatewayConfirmation(env),
              snapshot_after: activeSnap,
            }), '');
            return;
          }
          origRunLos(args, callback, stdin, traceParent);
        };

        const leaf = await plugin.nav.openAtlas({ concept: conceptId, lens: 'prerequisites' });
        const root = () => browserDom(leaf.view.contentEl);
        const b1Row = () => root().find('los-atlas-practice-item')
          .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B1`);

        root().findText('los-btn', 'Load practice items').fire('click');
        await waitFor(() => Boolean(root().findText('los-btn', 'Verify B1')));
        b1Row().findText('los-btn', 'Verify B1').fire('click');
        field(b1Row(), 'Verification method').value = 'confirmed';
        field(b1Row(), 'Verification method').fire('change');
        b1Row().findText('los-btn', 'Preview verification').fire('click');
        b1Row().findText('los-btn', 'Confirm and record').fire('click');
        await waitFor(() => b1Row().allText().includes('Outcome unconfirmed'));

        // Sub-case 3a: B1 has pendingIdentity, while recovery settles with a different request identity and changed stored_row.
        const savedRecovery = plugin.recovery.replayable();
        activeSnap = snap2;
        plugin.store.snapshotId = snap2;
        await plugin.recovery.discardRefused(savedRecovery);
        plugin.recoveryBlocked = false;
        plugin.practiceState.noteGatewaySettlement({
          kind: 'confirmed',
          requestId: 'req-unrelated-write-999',
          idempotencyKey: 'idem-req-unrelated-write-999',
          capability: 'unit.note.append',
        });
        await waitFor(() => !root().allText().includes('Loading practice items')
          && b1Row().allText().includes('stored verification record changed'));
        check('mismatched confirmation identity with changed stored_row unlocks for review instead of reporting recorded',
          !root().allText().includes('Verification recorded.')
          && field(b1Row(), 'Verification method').value === 'confirmed'
          && b1Row().findText('los-btn', 'Preview verification')?.disabled === false
          && b1Row().allText().includes('stored verification record changed'));

        // Sub-case 3b: B1 previewing when recovery is held by another capability (capture.create) -> uncertain ->
        // real retryRecoveredWrite() confirms that unrelated write while B1 stored_row also differs -> requires review.
        b1Row().findText('los-btn', 'Preview verification').fire('click');
        try {
          await plugin.mutate(() => plugin.gateway.captureText('unrelated note'));
        } catch {
          // Interrupted capture.create left a real SHA-256-signed blocked recovery record.
        }
        b1Row().findText('los-btn', 'Confirm and record').fire('click');
        await waitFor(() => b1Row().allText().includes('Outcome unconfirmed'));
        await plugin.retryRecoveredWrite();
        await waitFor(() => !plugin.practiceState.noteState(noteId).loading
          && !root().allText().includes('Loading practice items')
          && !b1Row().allText().includes('Outcome unconfirmed'));
        check('real retryRecoveredWrite of unrelated capability leaves B1 editable for review without claiming recorded',
          !root().allText().includes('Verification recorded.')
          && field(b1Row(), 'Verification method').value === 'confirmed'
          && b1Row().findText('los-btn', 'Preview verification')?.disabled === false
          && b1Row().allText().includes('stored verification record changed'));
      } finally {
        plugin.onunload();
      }
    }

    // C4: Full Diagnostics retryRecoveredWrite() with MATCHING gateway confirmation identity records cleanly.
    {
      const { plugin } = await bootPractice();
      try {
        const { note, conceptId } = findFirstPracticeNote(plugin);
        const noteId = note.id;
        const snap1 = plugin.store.snapshotId;
        const snap2 = `sha256:${'e'.repeat(64)}`;
        const origRunLos = plugin.runLos.bind(plugin);
        let activeSnap = snap1;
        let attempts = 0;

        plugin.gateway.practiceContext = async (id, targetSnap) => {
          const ctx = makePracticeContext(id, targetSnap);
          if (targetSnap === snap2) {
            ctx.items[0].status = 'confirmed';
            ctx.items[0].checked = true;
            ctx.items[0].stored_row = { status: 'confirmed' };
          }
          return ctx;
        };
        plugin.store.load = async () => {
          plugin.store.snapshotId = activeSnap;
          plugin.store.stale = false;
          return true;
        };
        plugin.runLos = (args, callback, stdin, traceParent) => {
          if (args[0] === 'ui-capability') {
            const env = JSON.parse(stdin);
            if (args.includes('--replay-only')) {
              const refusal = gatewayRefusal(env, 'UNCONFIRMED', 'no committed receipt exists');
              refusal.error.details = { receipt_absent: true, guards_current: true };
              return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(refusal), '');
            }
            attempts += 1;
            if (attempts <= 2) {
              callback(new Error('killed before response'), '', '');
              return;
            }
            activeSnap = snap2;
            callback(null, JSON.stringify({
              ...gatewayConfirmation(env),
              snapshot_after: snap2,
            }), '');
            return;
          }
          origRunLos(args, callback, stdin, traceParent);
        };

        const leaf = await plugin.nav.openAtlas({ concept: conceptId, lens: 'prerequisites' });
        const root = () => browserDom(leaf.view.contentEl);
        const b1Row = () => root().find('los-atlas-practice-item')
          .find((el) => el.getAttribute?.('data-practice-item') === `${noteId}#B1`);

        root().findText('los-btn', 'Load practice items').fire('click');
        await waitFor(() => Boolean(root().findText('los-btn', 'Verify B1')));
        b1Row().findText('los-btn', 'Verify B1').fire('click');
        field(b1Row(), 'Verification method').value = 'confirmed';
        field(b1Row(), 'Verification method').fire('change');
        b1Row().findText('los-btn', 'Preview verification').fire('click');
        b1Row().findText('los-btn', 'Confirm and record').fire('click');
        await waitFor(() => b1Row().allText().includes('Outcome unconfirmed'));

        await plugin.retryRecoveredWrite();
        await waitFor(() => !plugin.practiceState.noteState(noteId).loading
          && !root().allText().includes('Refreshing items')
          && root().allText().includes('Verification recorded.'));
        const settledForm = plugin.practiceState.noteState(noteId).forms.get(`${noteId}#B1`);
        check('matching confirmation identity in retryRecoveredWrite settles B1 as recorded',
          plugin.recovery.unresolved === false
          && plugin.recoveryBlocked === false
          && !root().allText().includes('Outcome unconfirmed')
          && root().allText().includes('Verification recorded.')
          && settledForm?.phase === 'editing'
          && settledForm?.open === false);
      } finally {
        plugin.onunload();
      }
    }
  }
}
