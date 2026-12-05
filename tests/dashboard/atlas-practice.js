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
          note_id: invalid ? 'note-other' : note, note_revision: 7, practice_index_revision: 3,
          diagnostics: invalid ? [] : ['A9: labeled item has no details answer'],
          skipped: invalid ? [] : [{ label: 'A9', reason: 'labeled item has no details answer', line: 41 }],
          items: [{
            item_id: item, label: 'A1', kind: 'flashcard', prompt: '**A1.** Synthetic `prompt`?',
            line: 12,
            status: 'unverified', checked: false, ineligibility: ['Fixture content changed'],
            content_sha256: digest, concept_ids: ['concept-bayes'], stored_row: stored,
          }],
        }), '');
      }
      if (stdin) {
        const envelope = JSON.parse(stdin);
        if (refuseNext) {
          refuseNext = false;
          return callback(null, JSON.stringify(gatewayRefusal(envelope, 'INVALID_REQUEST',
            'binding page 999 is outside the PDF (74 pages)')), '');
        }
        return callback(null, JSON.stringify(gatewayConfirmation(envelope)), '');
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
    const toggleBtn = root.findText('los-btn', 'Verify A1');
    const practiseBtn = root.findText('los-btn', 'Practise A1');
    check('practice and verification are separate actions whose names carry the item',
      practiseBtn?.getAttribute('aria-label') === 'Practise A1: Synthetic prompt?'
      && toggleBtn?.getAttribute('aria-label') === 'Verify A1: Synthetic prompt?');
    check('skipped entries say what happened and link to their line',
      root.allText().includes('1 entry could not be read as an exercise')
      && root.allText().includes('A9: no answer block was found under this label.')
      && Boolean(root.findText('los-btn', 'Open A9 in the note')));
    practiseBtn.fire('click');
    check('Practise reveals the question without the answer',
      root.find('los-atlas-practice-prompt')[0]?.text === '**A1.** Synthetic `prompt`?'
      && practiseBtn.getAttribute('aria-expanded') === 'true');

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
};
