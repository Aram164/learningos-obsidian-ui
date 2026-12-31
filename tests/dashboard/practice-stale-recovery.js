'use strict';

/* Issue #29: Atlas practice repeated a stale-snapshot read after "Try again"
 * with no way to recover. Core refuses a practice read whose expected snapshot
 * is not the current canonical fingerprint; retrying with the same store
 * snapshot repeats that refusal. The recovery rebuilds the views (generate +
 * store reload) and loads once against the new snapshot. The guard stays:
 * nothing is written, nothing loops, stale questions are never shown. */

const { boot, VIEW, check, heading, waitFor } = require('./support');
const { browserDom } = require('./browser-dom');

const NOTE = 'note-fixture-probability';
const snap = (c) => `sha256:${c.repeat(64)}`;

function staleRefusal(callback) {
  const error = new Error('Command failed with exit code 3');
  error.code = 3;
  return callback(error, '', JSON.stringify({
    error: {
      code: 'STALE_SNAPSHOT',
      message: 'snapshot changed; restart this read before continuing',
      retryable: false,
    },
  }));
}

function practiceContext(snapshotId) {
  return {
    schema_version: 1, contract: 'practice-context-v1', snapshot_id: snapshotId,
    note_id: NOTE, note_revision: 7, practice_index_revision: 3,
    diagnostics: [], skipped: [],
    items: [{
      item_id: `${NOTE}#A1`, label: 'A1', kind: 'flashcard',
      prompt: `**A1.** Question built from ${snapshotId.slice(7, 10)}?`, line: 12,
      status: 'unverified', checked: false, ineligibility: [],
      content_sha256: 'a'.repeat(64), concept_ids: ['concept-bayes'], stored_row: null,
    }],
  };
}

module.exports = async function run() {
  heading('A refresh in one exercise bank also updates the other bank’s recovery action');
  {
    const other = 'note-fixture-python-wiring';
    let generated = 0;
    const reads = [];
    const { plugin, calls } = await boot({
      settings: { uiDesign: 'study-desk' },
      patchManifest(manifest) {
        manifest._generated.snapshot_id = generated ? snap('2') : snap('1');
        const bank = manifest.records.find((row) => row.id === NOTE);
        bank.role = 'exercise-bank';
        const second = manifest.records.find((row) => row.id === other);
        Object.assign(second, { role: bank.role, title: bank.title, concepts: bank.concepts });
      },
      runLosOverride(args, callback) {
        if (args[0] === 'generate') generated += 1;
        if (args[0] !== 'practice-context') return callback(null, '', '');
        reads.push([args[1], args[3]]);
        if (args[3] !== snap('2')) return staleRefusal(callback);
        const context = practiceContext(args[3]);
        context.note_id = args[1];
        context.items[0].item_id = `${args[1]}#A1`;
        return callback(null, JSON.stringify(context), '');
      },
    });
    try {
      const leaf = await plugin.nav.openAtlas({ concept: 'concept-bayes' });
      const root = () => browserDom(leaf.view.contentEl);
      const writes = calls.envelopes.length;
      await plugin.practiceState.loadNote(NOTE);
      await plugin.practiceState.loadNote(other);
      const failures = root().find('los-atlas-practice-failure');
      check('both banks report the old snapshot with distinct accessible recovery actions',
        failures.length === 2 && new Set(failures.map((entry) =>
          entry.findText('los-btn', 'Refresh views and try again')?.getAttribute('aria-label'))).size === 2);
      await plugin.practiceState.refreshAndReload(NOTE);
      const reload = root().findText('los-btn', 'Reload questions');
      check('the other bank offers a read against the refreshed views without a second rebuild',
        Boolean(reload) && !root().findText('los-btn', 'Refresh views and try again')
        && generated === 1 && reads.length === 3);
      reload?.fire('click');
      await waitFor(() => Boolean(plugin.practiceState.noteState(other).context));
      check('both banks are current after one rebuild, with no learner write',
        [NOTE, other].every((id) => plugin.practiceState.noteState(id).context?.snapshot_id === snap('2'))
        && generated === 1 && reads.length === 4 && calls.envelopes.length === writes
        && !root().find('los-atlas-practice-failure').length);
    } finally { plugin.onunload(); }
  }
  heading('#29 practice recovers from a stale-snapshot refusal without weakening the guard');
  let storeSnap = snap('1');   // what the projection on disk says
  let coreSnap = snap('2');    // what Core's canonical fingerprint is now
  let moveCoreOnGenerate = null;
  const reads = [];
  let generates = 0;
  const { app, plugin, calls } = await boot({
    patchManifest(manifest) {
      manifest._generated.snapshot_id = storeSnap;
      const practice = manifest.records.find((record) => record.id === NOTE);
      practice.role = 'exercise-bank';
    },
    runLosOverride(args, callback) {
      if (args[0] === 'generate') {
        generates += 1;
        storeSnap = coreSnap;                       // the rebuilt projection is current…
        if (moveCoreOnGenerate) coreSnap = moveCoreOnGenerate(); // …unless Core moves on again
        return callback(null, '', '');
      }
      if (args[0] === 'practice-context') {
        reads.push(args[3]);
        if (args[3] !== coreSnap) return staleRefusal(callback);
        return callback(null, JSON.stringify(practiceContext(args[3])), '');
      }
      return callback(null, '{}', '');
    },
  });
  try {
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    const view = app.workspace.getLeavesOfType(VIEW.atlas)[0].view;
    const root = () => browserDom(view.contentEl);
    await waitFor(() => Boolean(root().findText('los-btn', 'Load practice items')));
    check('fixture starts with the store snapshot behind Core', plugin.store.snapshotId === snap('1'));

    root().findText('los-btn', 'Load practice items').fire('click');
    await waitFor(() => Boolean(root().find('los-atlas-practice-failure')[0]));
    const failure = root().find('los-atlas-practice-failure')[0];
    check('a stale-snapshot refusal explains the cause in plain words',
      failure.allText().includes('changed since these views were built')
      && failure.allText().includes('snapshot changed; restart this read'));
    check('it offers exactly one recovery action, not a retry that repeats the refusal',
      Boolean(failure.findText('los-btn', 'Refresh views and try again'))
      && !failure.findText('los-btn', 'Try again')
      && root().findText('los-btn', 'Load practice items')?.hidden === true);
    check('no stale question is displayed', !root().allText().includes('Question built from'));

    const writesBefore = calls.envelopes.length;
    failure.findText('los-btn', 'Refresh views and try again').fire('click');
    await waitFor(() => root().allText().includes('Question built from 222'));
    check('refresh rebuilds the views once and reloads against the new snapshot',
      generates === 1 && plugin.store.snapshotId === snap('2') && reads.at(-1) === snap('2'));
    check('recovery sends no canonical write', calls.envelopes.length === writesBefore);
    check('the selected bank stays selected after the rebuild',
      plugin.practiceState.noteState(NOTE).context?.note_id === NOTE
      && !root().find('los-atlas-practice-failure')[0]);

    // Repeatedly changing snapshot: Core moves on while the views rebuild.
    coreSnap = snap('3');
    let next = 4;
    moveCoreOnGenerate = () => snap(String(next++));
    root().findText('los-btn', 'Load practice items').fire('click');
    await waitFor(() => Boolean(root().findText('los-btn', 'Refresh views and try again')));
    root().findText('los-btn', 'Refresh views and try again').fire('click');
    await waitFor(() => root().allText().includes('changed again while the views were rebuilt'));
    check('a snapshot that keeps changing stops after one rebuild with an explanation, never loops',
      generates === 2
      && Boolean(root().findText('los-btn', 'Refresh views and try again'))
      && !root().allText().includes('Question built from 333'));

    // Concurrency check 1: two simultaneous refreshAndReload calls deduplicate to ONE rebuild & ONE read.
    moveCoreOnGenerate = null;
    coreSnap = snap('6');
    const gensBeforeConcurrent = generates;
    const readsBeforeConcurrent = reads.length;
    await Promise.all([
      plugin.practiceState.refreshAndReload(NOTE),
      plugin.practiceState.refreshAndReload(NOTE),
    ]);
    check('concurrent refreshAndReload calls deduplicate to one generate and one reload',
      generates === gensBeforeConcurrent + 1
      && reads.length === readsBeforeConcurrent + 1
      && plugin.store.snapshotId === snap('6'));

    // A synchronous subscriber may run a full render during the rebuild-to-read handoff.
    coreSnap = snap('9');
    const readsBeforeRender = reads.length;
    const transitions = [];
    const unsubscribe = plugin.practiceState.subscribe(NOTE, view.contentEl, {}, () => {
      const state = plugin.practiceState.noteState(NOTE);
      transitions.push(state.refreshing ? 'rebuilding' : state.loading ? 'loading' : 'idle');
      plugin.practiceState.prepareRender(NOTE);
    });
    try {
      await plugin.practiceState.refreshAndReload(NOTE);
      check('synchronous render sees no idle gap and starts no second practice read',
        transitions.join(',') === 'rebuilding,loading,idle'
        && reads.length === readsBeforeRender + 1 && reads.at(-1) === snap('9')
        && plugin.practiceState.noteState(NOTE).context?.snapshot_id === snap('9'),
        JSON.stringify({ transitions, reads: reads.slice(readsBeforeRender) }));
    } finally {
      unsubscribe();
    }

    // Concurrency check 2: navigating away while refreshAndReload is in flight does not throw on unmounted DOM.
    coreSnap = snap('7');
    let navDuringRefreshThrew = false;
    const inflight = plugin.practiceState.refreshAndReload(NOTE).catch(() => { navDuringRefreshThrew = true; });
    await plugin.nav.openLibraryHome('sources');
    await inflight;
    await plugin.nav.openAtlas({ concept: 'concept-bayes', lens: 'prerequisites' });
    await waitFor(() => root().allText().includes('Question built from 777'));
    check('navigating away during refreshAndReload completes cleanly and returning shows refreshed items',
      !navDuringRefreshThrew && plugin.store.snapshotId === snap('7')
      && root().allText().includes('Question built from 777'));

    // Concurrency check 3: unresolved Gateway recovery stays blocked while refreshAndReload writes nothing.
    coreSnap = snap('8');
    const prevRecoveryBlocked = plugin.recoveryBlocked;
    plugin.recoveryBlocked = true;
    const writesBeforeBlocked = calls.envelopes.length;
    try {
      await plugin.practiceState.refreshAndReload(NOTE);
      check('under unresolved Gateway recovery, refreshAndReload issues zero writes and keeps recoveryBlocked intact',
        calls.envelopes.length === writesBeforeBlocked
        && plugin.practiceState.isRecoveryUncertain() === true
        && plugin.store.snapshotId === snap('8'));
    } finally {
      plugin.recoveryBlocked = prevRecoveryBlocked;
    }
  } finally {
    plugin.onunload();
  }
};
