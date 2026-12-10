/*
 * Gateway recovery, through the whole plugin and its real persisted settings.
 *
 * The module-level tests exercise the client with an in-memory record. These
 * exercise the thing that actually has to work: a record written to
 * `data.json`, an Obsidian restart, and a plugin that has to decide what the
 * previous session left behind — without ever sending a second write for one
 * gesture.
 *
 * Every fixture record here is *derived* from a real prepared write rather
 * than hand-written. A hand-written envelope would carry an approval hash
 * nobody computed, so the validation these tests are meant to prove would be
 * testing a string the production path never produces.
 */
'use strict';

const {
  fs,
  path,
  fileDigest,
  Notice,
  VIEW,
  FIXTURE,
  LearningOSUI,
  makeApp,
  check,
  heading,
  build,
  tick,
  waitFor,
  gatewayConfirmation,
  answerProjectionObservation,
  gatewayRefusal,
  FIXTURE_SNAPSHOT,
  HEALTH_REPORT_FIXTURE,
} = require('./support');

const clone = (value) => JSON.parse(JSON.stringify(value));

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}
function fullBackupManifest(statePath, source) {
  const digest = require('node:crypto').createHash('sha256').update(source).digest('hex');
  const entries = [{ root: 'core', path: statePath, sha256: `sha256:${digest}`, size: Buffer.byteLength(source) }];
  const aggregate = require('node:crypto').createHash('sha256').update(canonicalJson(entries)).digest('hex');
  return JSON.stringify({
    schema_version: 1, type: 'backup-manifest',
    generated_at: '2026-12-07T00:00:00.000Z',
    roots: ['core', 'materials', 'ui'],
    materials_aliases: {},
    plugin_state: { declared: true, present: true, path: statePath },
    provenance: { core: { revision: 'test', dirty: false }, ui: { revision: 'test', dirty: false }, data_contract_version: 70 },
    entries, aggregate_sha256: `sha256:${aggregate}`,
  });
}
const RESTORE_DIR = '.obsidian/learningos-ui-restore';

/**
 * A settings writer that records the document and also writes the vault file.
 *
 * The plugin verifies a recovery publication by reading back exactly the bytes
 * it published; a writer that only records them in a test variable would leave
 * the previous file in place and look like a failed publication.  Tests that
 * observe settings writes therefore have to be real writers too.
 */
function recordingSettingsWriter(app, onText) {
  const base = app.vault.adapter.getBasePath();
  return async (target, text) => {
    await onText(target, text);
    const full = path.join(base, target);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, 'utf8');
  };
}

/**
 * Put the process back the way a real restart does.
 *
 * The uncertainty latch is process-wide on purpose: a replacement plugin
 * instance must inherit it, and only a new Obsidian process re-reads the file
 * and decides what the bytes say.  A test that injects a post-publication
 * failure therefore has to drop the process-wide coordinator registry — the
 * documented recovery path, not a test-only bypass.
 */
async function simulateApplicationRestart() {
  const registry = globalThis.__learningosUiSettingsCoordinators;
  if (!registry) throw new Error('the settings coordinator registry is unavailable');
  // A dead process cannot keep executing background unload `rename(2)` operations:
  // drain any queued in-flight saves before dropping the process-wide registry.
  await Promise.all(
    [...registry.values()].map((coordinator) => Promise.resolve(coordinator?.tail).catch(() => undefined)),
  );
  registry.clear();
}

/** Run one real capture and keep the record exactly as it was before sending. */
async function preparedFixture() {
  const { plugin } = await build();
  let prepared = null;
  let envelopeJson = null;
  const original = plugin.runLos;
  plugin.runLos = (args, callback, stdin) => {
    if (stdin && !prepared) {
      prepared = clone(plugin.settings.gatewayRecovery);
      envelopeJson = stdin;
    }
    original(args, callback, stdin);
  };
  await plugin.mutate(
    () => plugin.gateway.captureText('a thought worth recovering', 'Recovered'),
  );
  plugin.onunload();
  return { prepared, envelopeJson };
}

module.exports = async function run() {
  heading('gateway recovery across a restart');

  const { prepared, envelopeJson } = await preparedFixture();

  for (const disposition of ['committed', 'current', 'stale', 'malformed']) {
    const pluginDir = '.obsidian/plugins/learningos-ui';
    const saved = {
      uiDrafts: { inbox: { title: 'Recovered', text: 'a thought worth recovering' },
        garden: { title: 'Other draft', text: 'Still here after restore' } },
      gatewayRecovery: disposition === 'malformed' ? { ...prepared, envelope_json: '{}' } : prepared,
      atlasRecentConcepts: ['concept-old'], navigation: { version: 1, history: ['old'] },
      pythonPath: '/unavailable/python', preferredAiProvider: 'unavailable',
      pinHome: false,
    };
    const source = JSON.stringify(saved);
    const digest = require('node:crypto').createHash('sha256').update(source).digest('hex');
    const statePath = `${pluginDir}/data.json`;
    const files = new Map([
      [`${RESTORE_DIR}`, 'directory'],
      [`${RESTORE_DIR}/data.json`, source],
      [`${RESTORE_DIR}/manifest.json`, fullBackupManifest(statePath, source)],
    ]);
    const calls = [];
    const start = async () => {
      const app = makeApp(FIXTURE);
      const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: pluginDir });
      plugin.createExclusivePluginState = async (target, text) => { if (files.has(target)) throw new Error('Plugin state appeared during restore.'); files.set(target, text); };
      app._plugin = plugin;
      const adapter = app.vault.adapter;
      const { exists, read } = adapter;
      // These harnesses own the plugin state file: a settings file another
      // test's harness left on the shared fixture disk must not decide whether
      // this restore is allowed to run.
      adapter.exists = async (target) => files.has(target)
        || (target !== statePath && exists.call(adapter, target));
      adapter.read = async (target) => files.get(target) ?? read.call(adapter, target);
      adapter.write = async (target, value) => files.set(target, value);
      plugin.loadData = async () => files.has(statePath) ? JSON.parse(files.get(statePath)) : null;
      plugin.runLos = (args, callback, stdin) => {
        calls.push(args);
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: plugin.store.snapshotId }), '');
        if (!args.includes('--replay-only') || stdin !== envelopeJson) throw new Error('restore dispatched a write');
        const request = JSON.parse(stdin);
        if (disposition === 'committed') {
          return callback(null, JSON.stringify({ ...gatewayConfirmation(request), replayed: true }), '');
        }
        const result = gatewayRefusal(request, 'UNCONFIRMED', 'no committed receipt exists');
        result.error.details = { receipt_absent: true, guards_current: disposition === 'current' };
        return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(result), '');
      };
      await plugin.onload();
      return plugin;
    };
    let restored = await start();
    check(`restore ${disposition} saves projected preferences and draft families`,
      restored.getGardenDraft().text === 'Still here after restore' && restored.settings.pinHome === false
      && restored.settings.pythonPath === '' && restored.settings.preferredAiProvider === 'manual-bundle'
      && restored.settings.atlasRecentConcepts.length === 0
      && restored.getInboxDraft().text === (disposition === 'committed' ? '' : saved.uiDrafts.inbox.text));
    check(`restore ${disposition} performs only evidence reads`, calls.length === (disposition === 'malformed' ? 1 : 2));
    restored.onunload();
    calls.length = 0;
    restored = await start();
    if (disposition === 'stale' || disposition === 'malformed') {
      await restored.retryRecoveredWrite();
      const direct = await restored.gateway.recoverPreparedEnvelope();
      check(`restored ${disposition} evidence cannot replay after restart`,
        direct.outcome === 'ambiguous' && calls.length === 0 && restored.recovery.unresolved
        && JSON.stringify(restored.settings.gatewayRecovery.evidence) === JSON.stringify(saved.gatewayRecovery));
    } else {
      check(`restored ${disposition} never retries on ordinary restart`, calls.length === 0
        && (disposition === 'committed' ? !restored.recovery.unresolved
          : restored.recovery.replayable()?.record.phase === 'blocked'));
    }
    restored.onunload();
  }

  {
    const newer = `sha256:${'a'.repeat(64)}`;
    let published = null;
    const { plugin, calls } = await build({
      patchManifest: (manifest) => {
        if (published) manifest._generated.snapshot_id = published;
      },
      spy: (args) => { if (args[0] === 'projection-observe') published = newer; },
      projectionObservation: { current_snapshot_id: newer },
    });
    await plugin.mutate(() => plugin.gateway.captureText('Concurrent publication'));
    check('a newer Core observation is loaded before settling a confirmed write',
      plugin.store.snapshotId === newer && plugin.settings.gatewayRecovery === null
      && calls.filter((args) => args[0] === 'projection-observe').length === 1);
    plugin.onunload();
  }

  {
    const snapshots = ['a', 'b'].map((value) => `sha256:${value.repeat(64)}`);
    let published = null;
    const { plugin } = await build({ patchManifest: (manifest) => {
      if (published) manifest._generated.snapshot_id = published;
    } });
    const original = plugin.runLos;
    let observations = 0;
    plugin.runLos = (args, callback, stdin) => {
      if (args[0] !== 'projection-observe') return original(args, callback, stdin);
      const current = snapshots[Math.min(observations++, 1)];
      published = snapshots[1]; // another publication lands before the reload
      callback(null, JSON.stringify({ write_completed: true, settled: true,
        current_snapshot_id: current, reason: 'ready' }), '');
    };
    await plugin.mutate(() => plugin.gateway.captureText('Publication during reload'));
    check('settlement retries observation once when publication advances during reload',
      observations === 2 && plugin.store.snapshotId === snapshots[1]
      && plugin.settings.gatewayRecovery === null);
    plugin.onunload();
  }

  {
    const { plugin, calls } = await build({ projectionObservation: {
      write_completed: false, settled: false, reason: 'receipt-missing-or-unbound',
    } });
    plugin.settings.uiDrafts.inbox = { title: 'Keep', text: 'Core settlement refused' };
    await plugin.mutate(() => plugin.gateway.captureText('Core settlement refused', 'Keep')).catch(() => undefined);
    check('confirmed UI writes consult the shared Core observation query',
      calls.some((args) => args[0] === 'projection-observe' && args.includes('--confirmation')));
    check('Core settlement refusal preserves recovery and the learner draft',
      plugin.settings.gatewayRecovery?.phase === 'blocked'
      && plugin.settings.uiDrafts.inbox.text === 'Core settlement refused');
    plugin.onunload();
  }

  {
    const observed = `sha256:${'a'.repeat(64)}`;
    const loaded = `sha256:${'b'.repeat(64)}`;
    const { plugin, calls } = await build({
      patchManifest: (manifest) => { manifest._generated.snapshot_id = loaded; },
      projectionObservation: { current_snapshot_id: observed },
    });
    await plugin.mutate(() => plugin.gateway.captureText('Unstable publication')).catch(() => undefined);
    check('repeated disagreement with the loaded publication stays blocked after one retry',
      calls.filter((args) => args[0] === 'projection-observe').length === 2
      && plugin.settings.gatewayRecovery?.phase === 'blocked');
    plugin.onunload();
  }

  {
    const { app, plugin, calls } = await build();
    plugin.settings.uiDrafts.inbox = { title: 'Keep', text: 'Save failed before dispatch' };
    // Obsidian 1.14.4's writeJson catches adapter.write errors and resolves
    // saveData anyway. Reproduce the real host boundary, not a rejecting
    // saveData double which hid the native failure.
    plugin.saveData = async () => undefined;
    const originalWrite = app.vault.adapter.write;
    app.vault.adapter.write = async () => { throw new Error('EISDIR: blocked settings destination'); };
    let refused = null;
    try { await plugin.gateway.captureText('Save failed before dispatch', 'Keep'); }
    catch (error) { refused = error; }
    check('a host-swallowed settings error cannot authorize Core dispatch',
      refused !== null && calls.envelopes.length === 0);
    check('settings-save refusal preserves the draft and leaves no prepared record',
      plugin.settings.uiDrafts.inbox.text === 'Save failed before dispatch'
      && plugin.settings.gatewayRecovery === null);
    app.vault.adapter.write = originalWrite;
    plugin.onunload();
  }

  {
    const { plugin } = await build();
    const savesBeforeSend = [];
    const saved = [];
    plugin.app.vault.adapter.write = recordingSettingsWriter(plugin.app, (_path, text) => {
      saved.push(JSON.parse(text));
    });
    const original = plugin.runLos;
    plugin.runLos = (args, callback, stdin) => {
      if (stdin) savesBeforeSend.push(saved.length);
      original(args, callback, stdin);
    };
    await plugin.mutate(() => plugin.gateway.captureText('durable before it is sent'));
    check('the record reaches disk before the process is started',
      savesBeforeSend.length > 0
      && savesBeforeSend[0] > 0
      && saved[savesBeforeSend[0] - 1].gatewayRecovery
      && saved[savesBeforeSend[0] - 1].gatewayRecovery.phase === 'prepared');
    check('a settled write leaves nothing behind on disk',
      saved[saved.length - 1].gatewayRecovery === null);
    plugin.onunload();
  }

  {
    /* The restart. The previous session persisted a prepared request and then
     * died; this one must send that exact string and nothing else. */
    const sent = [];
    Notice.log.length = 0;
    const { plugin } = await build({
      settings: { gatewayRecovery: clone(prepared) },
      spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
    });
    await waitFor(() => !plugin.gateway.isBusy
      && plugin.settings.gatewayRecovery === null);
    check('a prepared record is replayed after a restart, byte for byte',
      sent.length === 1 && sent[0] === envelopeJson,
      `sent ${sent.length} envelope(s)`);
    check('the restarted replay settles and retires the record',
      plugin.settings.gatewayRecovery === null);
    check('the learner is told a replay happened rather than it being silent',
      Notice.log.some((line) => /Replaying the same approved request/.test(line)));
    plugin.onunload();
  }

  {
    /* Core already committed and answered; only this vault's view is behind.
     * The persisted JSON is not trusted by itself: Core receives the exact
     * envelope in replay-only mode, which can inspect the receipt but cannot
     * run the capability handler. */
    const envelope = JSON.parse(envelopeJson);
    const confirmed = {
      ...clone(prepared),
      phase: 'confirmed',
      confirmation: gatewayConfirmation(envelope),
    };
    const sent = [];
    const { plugin } = await build({
      settings: { gatewayRecovery: confirmed },
      spy: (args, stdin) => { if (stdin) sent.push({ args, stdin }); },
    });
    await waitFor(() => !plugin.gateway.isBusy
      && plugin.settings.gatewayRecovery === null);
    check('a confirmed record is reconciled only after a read-only Core proof',
      plugin.settings.gatewayRecovery === null
      && sent.length === 1
      && sent[0].stdin === envelopeJson
      && sent[0].args.includes('--replay-only'));
    plugin.onunload();
  }

  {
    /* A complete success-shaped object in data.json is still not a receipt.
     * If Core has no ledger entry, the stored draft and evidence must survive. */
    const envelope = JSON.parse(envelopeJson);
    const confirmed = {
      ...clone(prepared),
      phase: 'confirmed',
      confirmation: gatewayConfirmation(envelope),
    };
    confirmed.confirmation.receipt_path = 'operations/transactions/nonexistent.yaml';
    const seed = await build();
    const uiDrafts = clone(seed.plugin.settings.uiDrafts);
    seed.plugin.onunload();
    uiDrafts.inbox = { title: 'Recovered', text: 'a thought worth recovering' };
    const sent = [];
    const { plugin } = await build({
      settings: { gatewayRecovery: confirmed, uiDrafts },
      spy: (args, stdin) => { if (stdin) sent.push({ args, stdin }); },
      runLosOverride: (args, callback, stdin) => {
        const request = JSON.parse(stdin);
        const refusal = gatewayRefusal(
          request,
          'UNCONFIRMED',
          'no committed receipt exists for this exact request',
        );
        callback(Object.assign(new Error('los exited 2'), { code: 2 }), JSON.stringify(refusal), '');
      },
    });
    check('persisted confirmation alone never clears recovery evidence',
      sent.length === 1
      && sent[0].args.includes('--replay-only')
      && plugin.settings.gatewayRecovery.phase === 'blocked');
    check('an unverified persisted confirmation never clears its draft',
      plugin.settings.uiDrafts.inbox.text === 'a thought worth recovering');
    plugin.onunload();
  }

  {
    /* `recovering` is persisted before an automatic replay begins. A crash in
     * that replay must not buy another automatic attempt on every launch. */
    const recovering = {
      ...clone(prepared),
      phase: 'recovering',
      last_error: { code: 'UNREADABLE_RESPONSE', message: 'the first answer was lost' },
    };
    const sent = [];
    const { plugin } = await build({
      settings: { gatewayRecovery: recovering },
      spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
    });
    check('a replay interrupted in the prior session waits for an explicit retry',
      sent.length === 0
      && plugin.recoveryBlocked === true
      && plugin.settings.gatewayRecovery.phase === 'recovering');
    plugin.onunload();
  }

  {
    /* A confirmed receipt whose projection cannot be loaded must leave the app
     * alive: Diagnostics is the only safe place from which to finish it. */
    const envelope = JSON.parse(envelopeJson);
    const confirmed = {
      ...clone(prepared),
      phase: 'confirmed',
      confirmation: gatewayConfirmation(envelope),
    };
    const sent = [];
    let started = null;
    try {
      started = await build({
        settings: { gatewayRecovery: confirmed },
        patchManifest: (manifest) => { delete manifest._generated; },
        spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
      });
    } catch (_) { /* asserted below */ }
    check('a failed confirmed-write reconciliation does not reject plugin startup',
      started !== null);
    check('the confirmed record remains blocked after receipt verification',
      started !== null
      && started.plugin.recoveryBlocked === true
      && started.plugin.settings.gatewayRecovery.phase === 'blocked'
      && sent.length === 1);
    started?.plugin.onunload();
  }

  {
    /* One automatic attempt has already failed. Trying again on every launch
     * would turn one ambiguity into an unbounded loop against canonical data. */
    const blocked = {
      ...clone(prepared),
      phase: 'blocked',
      last_error: { code: 'INTERNAL_FAILURE', message: 'the pipe closed mid-write' },
    };
    const sent = [];
    const { plugin, calls } = await build({
      settings: { gatewayRecovery: blocked },
      spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
    });
    check('a blocked record does not replay itself on the next launch',
      sent.length === 0 && plugin.settings.gatewayRecovery.phase === 'blocked');
    check('the blocked record keeps its evidence for Diagnostics',
      plugin.settings.gatewayRecovery.envelope_json === blocked.envelope_json
      && plugin.settings.gatewayRecovery.last_error.code === 'INTERNAL_FAILURE');
    check('nothing new may be written while it is unresolved',
      plugin.gateway.recovery.unresolved === true);
    let aiError = null;
    await plugin.aiActions.prepareGardenShelving('garden-fixture-seed')
      .catch((error) => { aiError = error; });
    let sessionError = null;
    try { plugin.gateway.endSession('must not run'); }
    catch (error) { sessionError = error; }
    check('non-capability mutation paths are blocked before Core starts',
      aiError?.gatewayCode === 'RECOVERY_REQUIRED'
      && sessionError?.gatewayCode === 'RECOVERY_REQUIRED'
      && calls.length === 0);
    plugin.onunload();
  }

  {
    /* An unreadable record is evidence that *something* happened. Normalising
     * it to null would erase the only trace of a possibly-committed write. */
    const malformed = { schema_version: 1, phase: 'finished' };
    const sent = [];
    const { plugin, calls } = await build({
      settings: { gatewayRecovery: malformed },
      spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
    });
    check('a malformed record starts no process',
      sent.length === 0);
    check('the raw malformed value is kept exactly as it was written',
      JSON.stringify(plugin.settings.gatewayRecovery) === JSON.stringify(malformed));
    check('the application knows it is blocked',
      plugin.recoveryBlocked === true
      && plugin.gatewayRecoveryState().kind === 'malformed');

    // #38: recoveryBlocked === true visibly blocks live UI writes with a clear Notice.
    Notice.log.length = 0;
    let mutateError = null;
    await plugin.mutate(() => plugin.gateway.captureText('blocked capture'))
      .catch((error) => { mutateError = error; });
    check('recoveryBlocked blocks live mutate writes with a clear Notice and no Core spawn',
      mutateError?.gatewayCode === 'RECOVERY_REQUIRED'
      && calls.length === 0
      && Notice.log.some((message) => message.includes('Gateway recovery')));
    plugin.onunload();
  }

  heading('gateway recovery in Diagnostics');

  {
    const { app, plugin } = await build();
    await app.workspace._ready();
    await plugin.nav.openDiagnostics();
    const view = app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
    check('a clean gateway says so in one sentence',
      view.contentEl.allText().includes('No unresolved Gateway write.'));
    plugin.onunload();
  }

  {
    const blocked = {
      ...clone(prepared),
      phase: 'blocked',
      last_error: { code: 'INTERNAL_FAILURE', message: 'the pipe closed mid-write' },
    };
    const { app, plugin } = await build({ settings: { gatewayRecovery: blocked } });
    await app.workspace._ready();
    await plugin.nav.openDiagnostics();
    const view = app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
    const text = view.contentEl.allText();
    check('Diagnostics names the capability, phase and identity of the stuck write',
      text.includes('Gateway recovery')
      && text.includes('capture.create')
      && text.includes('blocked')
      && text.includes(JSON.parse(blocked.envelope_json).idempotency_key));
    check('Diagnostics never shows the payload the learner wrote',
      !text.includes('a thought worth recovering'));
    check('Diagnostics offers a retry and a summary, and no way to discard',
      Boolean(view.contentEl.findText('los-btn', 'Retry exact request'))
      && Boolean(view.contentEl.findText('los-btn', 'Copy recovery summary'))
      && !text.includes('Discard') && !text.includes('Start over'));

    view.contentEl.findText('los-btn', 'Retry exact request').fire('click');
    await waitFor(() => plugin.settings.gatewayRecovery === null && !plugin.gateway.isBusy);
    check('the explicit retry settles the same request rather than creating one',
      plugin.settings.gatewayRecovery === null);
    plugin.onunload();
  }

  heading('one serialized writer for data.json');

  {
    /*
     * Drafts, navigation and the recovery record share one settings file, and
     * each used to call `saveData` on its own. Two in flight together is a lost
     * update: whichever `await` resolved last wrote the object it had captured.
     * For a debounced draft that is an annoyance; for the record that says a
     * write may be in flight, it is the difference between recovering and
     * duplicating.
     */
    const { plugin } = await build();
    const started = [];
    const written = [];
    const releases = [];
    plugin.app.vault.adapter.write = (_path, text) => {
      const data = JSON.parse(text);
      started.push(data.uiDrafts.inbox.text);
      return new Promise((resolve) => {
        releases.push(() => {
          // Whatever the settings hold *now* is what a real save would write.
          written.push(plugin.settings.uiDrafts.inbox.text);
          resolve();
        });
      });
    };

    // Set directly rather than through the debounced draft path: this is a
    // test of the writer, not of when the writer is triggered.
    plugin.settings.uiDrafts.inbox = { title: '', text: 'first' };
    const slow = plugin.persistSettings();
    plugin.settings.uiDrafts.inbox = { title: '', text: 'second' };
    const fast = plugin.persistSettings();
    await tick();
    check('a second save waits for the first rather than racing it',
      releases.length === 1, `${releases.length} saves started`);

    releases[0]();
    await slow;
    await tick();
    check('the queued save starts only after its predecessor settles',
      releases.length === 2);
    releases[1]();
    await fast;
    check('each save serialized the newest state, never a captured snapshot',
      written.join('|') === 'second|second',
      `wrote ${written.join('|')}`);

    // A failed save must reject its own caller and leave the queue usable.
    plugin.app.vault.adapter.write = async () => { throw new Error('disk full'); };
    let rejected = null;
    await plugin.persistSettings().catch((error) => { rejected = error; });
    plugin.app.vault.adapter.write = async () => undefined;
    let recovered = true;
    await plugin.persistSettings().catch(() => { recovered = false; });
    check('a failed save rejects its caller without poisoning later ones',
      rejected !== null && recovered === true);
    plugin.onunload();
  }

  {
    /* Disable/re-enable can overlap one old child callback with a new plugin
     * instance.  The old instance may let Core finish, but it must neither
     * start queued work nor save stale settings after yielding ownership. */
    let disk = {};
    const appA = makeApp(FIXTURE);
    const oldPlugin = new LearningOSUI(appA, { id: 'learningos-ui', version: 'test' });
    appA._plugin = oldPlugin;
    oldPlugin.loadData = async () => clone(disk);
    oldPlugin.app.vault.adapter.write = recordingSettingsWriter(appA, (_path, text) => {
      disk = JSON.parse(text);
    });
    await oldPlugin.onload();

    let oldCallback = null;
    let oldEnvelope = null;
    let oldStarts = 0;
    oldPlugin.runLos = (_args, callback, stdin) => {
      oldStarts += 1;
      oldEnvelope = JSON.parse(stdin);
      oldCallback = callback;
    };
    oldPlugin.setInboxDraft('', 'the old in-flight thought');
    const inFlight = oldPlugin.mutate(
      () => oldPlugin.gateway.captureText('the old in-flight thought'),
    );
    await waitFor(() => oldCallback !== null);
    const queued = oldPlugin.mutate(
      () => oldPlugin.gateway.captureText('must never start after unload'),
    );
    oldPlugin.onunload();

    const appB = makeApp(FIXTURE);
    const newPlugin = new LearningOSUI(appB, { id: 'learningos-ui', version: 'test' });
    appB._plugin = newPlugin;
    newPlugin.loadData = async () => clone(disk);
    newPlugin.app.vault.adapter.write = recordingSettingsWriter(appB, (_path, text) => {
      disk = JSON.parse(text);
    });
    newPlugin.runLos = (_args, callback) => {
      callback(Object.assign(new Error('response unavailable'), { code: null }), '', '');
    };
    await newPlugin.onload();
    newPlugin.setInboxDraft('', 'the newer instance owns this draft');
    await newPlugin.persistSettings();
    const savesOwnedByNewInstance = JSON.stringify(disk);

    oldCallback?.(
      null,
      JSON.stringify(gatewayConfirmation(oldEnvelope)),
      '',
    );
    await Promise.allSettled([inFlight, queued]);
    await tick();

    check('an unloaded instance starts no queued Core work', oldStarts === 1);
    check('a late old callback cannot overwrite the active instance settings',
      JSON.stringify(disk) === savesOwnedByNewInstance
      && disk.uiDrafts.inbox.text === 'the newer instance owns this draft'
      && disk.gatewayRecovery.phase === 'blocked');
    newPlugin.onunload();
  }

  heading('drafts and the record are settled together');

  {
    const { app, plugin } = await build();
    await app.workspace._ready();
    await plugin.nav.openProgram('inbox');
    const view = app.workspace.getLeavesOfType(VIEW.program)[0].view;
    const editor = view.contentEl.find('los-capture-editor')[0];
    editor.value = 'a captured thought';
    editor.fire('input');
    const saves = [];
    plugin.app.vault.adapter.write = recordingSettingsWriter(plugin.app, (_path, text) => {
      saves.push(JSON.parse(text));
    });
    view.contentEl.findText('los-btn', 'Capture text').fire('click');
    await waitFor(() => plugin.settings.gatewayRecovery === null && !plugin.gateway.isBusy);
    const settling = saves.filter(
      (state) => state.gatewayRecovery === null && state.uiDrafts.inbox.text === '',
    );
    check('the matching draft and the record are cleared in one saved state',
      settling.length > 0
      && !saves.some((state) => state.gatewayRecovery === null
        && state.uiDrafts.inbox.text === 'a captured thought'),
      'a save that forgot the write but kept its draft would offer the text back for a write that landed');
    plugin.onunload();
  }

  {
    const { app, plugin } = await build();
    await app.workspace._ready();
    await plugin.nav.openProgram('inbox');
    const view = app.workspace.getLeavesOfType(VIEW.program)[0].view;
    const editor = view.contentEl.find('los-capture-editor')[0];
    editor.value = 'a captured thought';
    editor.fire('input');
    const original = plugin.runLos;
    plugin.runLos = (args, callback, stdin) => {
      // The learner keeps typing while the write is in flight.
      if (stdin) plugin.setInboxDraft('', 'a captured thought and a second one');
      original(args, callback, stdin);
    };
    view.contentEl.findText('los-btn', 'Capture text').fire('click');
    await waitFor(() => plugin.settings.gatewayRecovery === null && !plugin.gateway.isBusy);
    check('text written while the write ran is newer, and is not cleared',
      plugin.getInboxDraft().text === 'a captured thought and a second one');
    plugin.onunload();
  }

  {
    const { app, plugin } = await build();
    await app.workspace._ready();
    await plugin.nav.openGarden();
    const garden = app.workspace.getLeavesOfType(VIEW.garden)[0].view.contentEl;
    const editor = garden.find('los-garden-seed-editor')[0];
    editor.value = 'a seed that must outlive a restart';
    editor.fire('input');
    const carried = clone(plugin.settings.uiDrafts);
    plugin.onunload();

    const restarted = await build({ settings: { uiDrafts: carried } });
    await restarted.app.workspace._ready();
    await restarted.plugin.nav.openGarden();
    const reopened = restarted.app.workspace
      .getLeavesOfType(VIEW.garden)[0].view.contentEl;
    check('a Garden seed draft survives an Obsidian restart',
      reopened.find('los-garden-seed-editor')[0].value
        === 'a seed that must outlive a restart');
    restarted.plugin.onunload();
  }

  heading('typed error details ride along without changing recovery');

  /* S14 D3: every failure response below carries the enriched details Core
   * now sends (reason, suggestions, remedy). The UI treats details as opaque:
   * classification, settlement and every shown message must equal the run
   * without them. Core answers a refusal on stdout with a non-zero exit, so
   * each override fails the process exactly as the UNCONFIRMED case above. */
  const ENRICHED_DETAILS = {
    reason: 'NOT_FOUND',
    suggestions: ['note-demo'],
    remedy: 'Check the id against the manifest and retry.',
  };
  const failWith = (response) => (args, callback, stdin) => {
    if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
    const body = clone(response(JSON.parse(stdin)));
    body.error.details = {
      ...body.error.details,
      ...clone(ENRICHED_DETAILS),
    };
    callback(Object.assign(new Error('los exited 2'), { code: 2 }),
      JSON.stringify(body), '');
  };
  const bareWith = (response) => (args, callback, stdin) => {
    if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
    callback(Object.assign(new Error('los exited 2'), { code: 2 }),
      JSON.stringify(response(JSON.parse(stdin))), '');
  };

  async function mutateWith(override) {
    const sent = [];
    Notice.log.length = 0;
    const { plugin } = await build({
      spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
      runLosOverride: override,
    });
    let thrown = null;
    await plugin.mutate(
      () => plugin.gateway.captureText('a thought with details', 'Recovered'),
    ).catch((error) => { thrown = error; });
    const outcome = {
      thrown,
      record: clone(plugin.settings.gatewayRecovery),
      sent,
      notices: Notice.log.slice(),
      unresolved: plugin.gateway.recovery.unresolved,
    };
    plugin.onunload();
    return outcome;
  }

  {
    /* INVALID_REQUEST is definitive: nothing was committed, so the record is
     * discarded and the refusal settles. */
    const message = 'no note note-missing to attach this capture to';
    const response = (envelope) => gatewayRefusal(
      envelope, 'INVALID_REQUEST', message);
    const enriched = await mutateWith(failWith(response));
    check('an enriched INVALID_REQUEST settles as refused',
      enriched.thrown !== null
      && enriched.thrown.message === message
      && enriched.thrown.gatewayCode === 'INVALID_REQUEST'
      && enriched.record === null
      && enriched.sent.length === 1);
    const bare = await mutateWith(bareWith(response));
    check('the refused message equals the message without the details',
      bare.thrown !== null
      && bare.thrown.message === enriched.thrown.message
      && JSON.stringify(bare.notices) === JSON.stringify(enriched.notices));
  }

  {
    /* INTERNAL_FAILURE is never definitive: the commit may have landed while
     * the rollback did not complete, so the write stays pending. */
    const message = 'the capture commit failed and its rollback did not complete';
    const response = (envelope) => {
      const body = gatewayRefusal(envelope, 'INTERNAL_FAILURE', message);
      body.error.details = { rollback_complete: false };
      return body;
    };
    const seenDetails = [];
    const capture = failWith(response);
    const recording = (args, callback, stdin) => capture(args, (error, stdout, stderr) => {
      if (stdin) seenDetails.push(JSON.parse(stdout).error.details);
      callback(error, stdout, stderr);
    }, stdin);
    const enriched = await mutateWith(recording);
    check('an enriched INTERNAL_FAILURE stays pending through one replay',
      enriched.sent.length === 2
      && enriched.sent[0] === enriched.sent[1]
      && enriched.record !== null
      && enriched.record.phase === 'blocked'
      && enriched.record.last_error.code === 'INTERNAL_FAILURE'
      && enriched.record.last_error.message === message
      && enriched.unresolved === true);
    check('the failure carries the real rollback flag merged with enrichment',
      seenDetails.length === 2
      && seenDetails.every((details) => details.rollback_complete === false
        && details.reason === 'NOT_FOUND'
        && Array.isArray(details.suggestions)
        && typeof details.remedy === 'string'));
    const bare = await mutateWith(bareWith(response));
    check('the pending message equals the message without the details',
      bare.record.last_error.message === enriched.record.last_error.message
      && bare.thrown.message === enriched.thrown.message
      && JSON.stringify(bare.notices) === JSON.stringify(enriched.notices));
  }

  {
    /* A failure that names a transaction is neither a strict refusal (which
     * carries no receipt) nor a receipt: the outcome is unknown. */
    const TX = 'tx-postcommit';
    const message = 'the capture receipt was written but the answer was lost';
    const postCommit = (envelope) => ({
      ...gatewayRefusal(envelope, 'INTERNAL_FAILURE', message),
      transaction_id: TX,
      receipt_path: `operations/transactions/${TX}/receipt.json`,
      snapshot_after: FIXTURE_SNAPSHOT,
    });
    const direct = await build({ runLosOverride: failWith(postCommit) });
    const first = await direct.plugin.gateway
      .dispatchPreparedEnvelope(envelopeJson);
    check('the post-commit failure classifies ambiguous with UNRECOGNISED_RESPONSE',
      first.outcome === 'ambiguous' && first.error.code === 'UNRECOGNISED_RESPONSE'
      && first.error.message === message);
    direct.plugin.onunload();

    const sent = [];
    Notice.log.length = 0;
    const journey = await build({
      spy: (_args, stdin) => { if (stdin) sent.push(stdin); },
      runLosOverride: failWith(postCommit),
    });
    let thrown = null;
    await journey.plugin.mutate(
      () => journey.plugin.gateway.captureText('a thought with details', 'Recovered'),
    ).catch((error) => { thrown = error; });
    const stuck = journey.plugin.settings.gatewayRecovery;
    check('the ambiguous record is retained and blocked',
      sent.length === 2
      && stuck !== null
      && stuck.phase === 'blocked'
      && stuck.last_error.code === 'UNRECOGNISED_RESPONSE'
      && stuck.last_error.message === message
      && journey.plugin.gateway.recovery.unresolved === true);

    /* The exact replay answers for the same transaction: Core reconciled the
     * write the first attempt left behind, and the projection observation
     * retires the record through the existing Diagnostics retry. */
    const replay = gatewayConfirmation(JSON.parse(stuck.envelope_json));
    replay.replayed = true;
    replay.transaction_id = TX;
    const stuckEnvelope = JSON.parse(stuck.envelope_json);
    check('the replay answers the same transaction the failure named',
      replay.transaction_id === TX
      && replay.request_id === stuckEnvelope.request_id
      && replay.idempotency_key === stuckEnvelope.idempotency_key
      && replay.capability === stuckEnvelope.capability);
    journey.plugin.runLos = (args, callback, stdin) => {
      if (answerProjectionObservation(journey.plugin, args, callback)) return;
      if (stdin) sent.push(stdin);
      if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
      return callback(null, JSON.stringify(replay), '');
    };
    await journey.app.workspace._ready();
    await journey.plugin.nav.openDiagnostics();
    const retryView = journey.app.workspace
      .getLeavesOfType(VIEW.diagnostics)[0].view;
    retryView.contentEl.findText('los-btn', 'Retry exact request').fire('click');
    await waitFor(() => journey.plugin.settings.gatewayRecovery === null
      && !journey.plugin.gateway.isBusy);
    check('the exact replay settles the stuck write',
      journey.plugin.settings.gatewayRecovery === null
      && sent.length === 3
      && sent[2] === stuck.envelope_json);
    journey.plugin.onunload();

    const bare = await mutateWith(bareWith(postCommit));
    check('the post-commit message equals the message without the details',
      bare.record.last_error.message === message
      && bare.thrown.message === thrown.message);
  }

  {
    /* An answer to another request answers nothing: it is rejected and the
     * record waits for the learner. */
    const message = 'a captured thought for a different session';
    const response = (envelope) => ({
      ...gatewayRefusal(envelope, 'INVALID_REQUEST', message),
      request_id: 'req-other-session',
      idempotency_key: 'idem-other-session',
    });
    const enriched = await mutateWith(failWith(response));
    check('an identity-mismatched response is rejected with IDENTITY_MISMATCH',
      enriched.sent.length === 2
      && enriched.record !== null
      && enriched.record.phase === 'blocked'
      && enriched.record.last_error.code === 'IDENTITY_MISMATCH'
      && enriched.record.last_error.message === message
      && enriched.unresolved === true
      && enriched.record.envelope_json === enriched.sent[0]);
    const bare = await mutateWith(bareWith(response));
    check('the mismatch message equals the message without the details',
      bare.record.last_error.message === enriched.record.last_error.message
      && bare.thrown.message === enriched.thrown.message
      && JSON.stringify(bare.notices) === JSON.stringify(enriched.notices));
  }

  heading('structural intent cleanup across confirmed settlement, restart recovery, and Diagnostics retry (F1-03)');
  {
    const os = require('os');
    const intentsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'los-f103-intents-'));
    const prevIntentsEnv = process.env.LOS_UI_STRUCTURAL_INTENTS_DIR;
    process.env.LOS_UI_STRUCTURAL_INTENTS_DIR = intentsRoot;
    const makeCheckResponse = (args) => {
      const filePath = args.find((a) => a.endsWith('.json'));
      return JSON.stringify({
        ok: true,
        mode: 'check',
        canonical_files_written: 0,
        unit_id: 'unit-demo',
        study_map_id: 'study-map-demo',
        file_sha256: fileDigest(filePath),
        snapshot_id: FIXTURE_SNAPSHOT,
        expected_revisions: { 'unit-demo': 1, 'study-map-demo': 2 },
        diff: { stages_after: [], content_changes: [] },
      });
    };
    try {
      // 1) Normal confirmed unit.map.import cleans up after finishConfirmedWrite settles recovery.
      let normalPlugin = null;
      const normal = await build({
        runLosOverride: (args, callback, stdin) => {
          if (normalPlugin && answerProjectionObservation(normalPlugin, args, callback)) return;
          if (args[0] === 'unit-map-import') return callback(null, makeCheckResponse(args), '');
          if (stdin) return callback(null, JSON.stringify(gatewayConfirmation(JSON.parse(stdin))), '');
          return callback(null, JSON.stringify({ ok: true }), '');
        },
      });
      normalPlugin = normal.plugin;
      try {
        const rev1 = await normal.plugin.gateway.checkStructuralEdit('unit-demo', { op: 'normal' });
        check('F1-03 normal check writes intent under LOS_UI_STRUCTURAL_INTENTS_DIR',
          rev1.file.startsWith(intentsRoot + path.sep) && fs.existsSync(rev1.file));
        await normal.plugin.mutate(() => normal.plugin.gateway.importUnitMap(rev1));
        check('F1-03 normal finishConfirmedWrite removes structural intent dir',
          fs.existsSync(path.dirname(rev1.file)) === false && normal.plugin.settings.gatewayRecovery === null);
      } finally {
        normal.plugin.onunload();
      }

      // 2) Interrupted write -> restart recovery -> finishConfirmedWrite removes intent dir only after settlement.
      const crashed = await build({
        runLosOverride: (args, callback, stdin) => {
          if (args[0] === 'unit-map-import') return callback(null, makeCheckResponse(args), '');
          if (stdin) return callback(Object.assign(new Error('interrupted'), { code: null }), '', '');
          return callback(null, JSON.stringify({ ok: true }), '');
        },
      });
      const rev2 = await crashed.plugin.gateway.checkStructuralEdit('unit-demo', { op: 'restart' });
      await crashed.plugin.mutate(() => crashed.plugin.gateway.importUnitMap(rev2)).catch(() => {});
      const persistedRestart = clone(crashed.plugin.settings);
      persistedRestart.gatewayRecovery.phase = 'prepared';
      crashed.plugin.onunload();
      check('F1-03 interrupted intent survives unload before settlement',
        fs.existsSync(rev2.file) === true);

      let restartedPlugin = null;
      const restarted = await build({
        settings: persistedRestart,
        runLosOverride: (args, callback, stdin) => {
          if (restartedPlugin && answerProjectionObservation(restartedPlugin, args, callback)) return;
          if (stdin) {
            const conf = gatewayConfirmation(JSON.parse(stdin));
            conf.replayed = true;
            return callback(null, JSON.stringify(conf), '');
          }
          return callback(null, JSON.stringify({ ok: true }), '');
        },
      });
      restartedPlugin = restarted.plugin;
      try {
        await waitFor(() => !restarted.plugin.gateway.isBusy && restarted.plugin.settings.gatewayRecovery === null);
        check('F1-03 restart finishConfirmedWrite removes structural intent dir once settled',
          fs.existsSync(path.dirname(rev2.file)) === false && restarted.plugin.settings.gatewayRecovery === null);
      } finally {
        restarted.plugin.onunload();
      }

      // 3) Blocked write -> Diagnostics Retry exact request -> settled removes intent dir.
      let phaseDiag = 'fail';
      let diagPlugin = null;
      const diag = await build({
        runLosOverride: (args, callback, stdin) => {
          if (diagPlugin && answerProjectionObservation(diagPlugin, args, callback)) return;
          if (args[0] === 'unit-map-import') return callback(null, makeCheckResponse(args), '');
          if (stdin) {
            if (phaseDiag === 'fail') {
              return callback(Object.assign(new Error('interrupted'), { code: null }), '', '');
            }
            const conf = gatewayConfirmation(JSON.parse(stdin));
            conf.replayed = true;
            return callback(null, JSON.stringify(conf), '');
          }
          return callback(null, JSON.stringify({ ok: true }), '');
        },
      });
      diagPlugin = diag.plugin;
      try {
        const rev3 = await diag.plugin.gateway.checkStructuralEdit('unit-demo', { op: 'diag-retry' });
        await diag.plugin.mutate(() => diag.plugin.gateway.importUnitMap(rev3)).catch(() => {});
        check('F1-03 blocked recovery retains structural intent before Diagnostics retry',
          diag.plugin.settings.gatewayRecovery?.phase === 'blocked' && fs.existsSync(rev3.file) === true);
        phaseDiag = 'ok';
        await diag.app.workspace._ready();
        await diag.plugin.nav.openDiagnostics();
        const diagView = diag.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
        diagView.contentEl.findText('los-btn', 'Retry exact request').fire('click');
        await waitFor(() => diag.plugin.settings.gatewayRecovery === null && !diag.plugin.gateway.isBusy);
        check('F1-03 Diagnostics Retry settlement removes structural intent dir',
          fs.existsSync(path.dirname(rev3.file)) === false);
      } finally {
        diag.plugin.onunload();
      }
    } finally {
      if (prevIntentsEnv === undefined) delete process.env.LOS_UI_STRUCTURAL_INTENTS_DIR;
      else process.env.LOS_UI_STRUCTURAL_INTENTS_DIR = prevIntentsEnv;
      fs.rmSync(intentsRoot, { recursive: true, force: true });
    }
  }

  heading('R01 decision matrix, confirmation preservation, and fresh guard recheck');

  {
    const mountRestoredPlugin = async (savedData, runLosImpl) => {
      const pluginDir = '.obsidian/plugins/learningos-ui';
      const source = JSON.stringify(savedData);
      const digest = require('node:crypto').createHash('sha256').update(source).digest('hex');
      const statePath = `${pluginDir}/data.json`;
      const files = new Map([
        [`${RESTORE_DIR}`, 'directory'],
        [`${RESTORE_DIR}/data.json`, source],
        [`${RESTORE_DIR}/manifest.json`, fullBackupManifest(statePath, source)],
      ]);
      const start = async (overrideRunLos = runLosImpl) => {
        const app = makeApp(FIXTURE);
        const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: pluginDir });
        plugin.createExclusivePluginState = async (target, text) => { if (files.has(target)) throw new Error('Plugin state appeared during restore.'); files.set(target, text); };
        app._plugin = plugin;
        const adapter = app.vault.adapter;
        const { exists, read } = adapter;
        // These harnesses own the plugin state file: a settings file another
        // test's harness left on the shared fixture disk must not decide whether
        // this restore is allowed to run.
        adapter.exists = async (target) => files.has(target)
          || (target !== statePath && exists.call(adapter, target));
        adapter.read = async (target) => files.get(target) ?? read.call(adapter, target);
        adapter.write = async (target, value) => files.set(target, value);
        plugin.loadData = async () => (files.has(statePath) ? JSON.parse(files.get(statePath)) : null);
        plugin.runLos = overrideRunLos;
        await plugin.onload();
        return plugin;
      };
      return { start, files, statePath };
    };

    const makeConfirmed = (phase = 'confirmed', txId = 'tx-fixture') => ({
      ...clone(prepared),
      phase,
      confirmation: { ...gatewayConfirmation(JSON.parse(envelopeJson)), transaction_id: txId },
    });

    // Rows 4 & 4b: Confirmed (phase='confirmed' or 'blocked' with confirmation) + Core missing receipt (current OR stale)
    for (const [label, guardsCurrent] of [['current', true], ['stale', false]]) {
      for (const phase of ['confirmed', 'blocked']) {
        const rawRecord = makeConfirmed(phase);
        const dispatchCalls = [];
        let receiptAvailable = false;
        const { start } = await mountRestoredPlugin({
          uiDrafts: { inbox: { title: 'Recovered', text: 'a thought worth recovering' } },
          gatewayRecovery: rawRecord,
        }, (args, callback, stdin) => {
          if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
          if (args[0] === 'projection-observe') {
            return callback(null, JSON.stringify({
              write_completed: true, settled: true, current_snapshot_id: FIXTURE_SNAPSHOT, reason: 'ready',
            }), '');
          }
          if (stdin) dispatchCalls.push({ args: args.slice(), stdin });
          const request = JSON.parse(stdin);
          if (receiptAvailable) {
            return callback(null, JSON.stringify({ ...gatewayConfirmation(request), replayed: true }), '');
          }
          const result = gatewayRefusal(request, 'UNCONFIRMED', 'no committed receipt exists');
          result.error.details = { receipt_absent: true, guards_current: guardsCurrent };
          return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(result), '');
        });

        const plugin = await start();
        const stored = plugin.settings.gatewayRecovery;
        check(`R01 ${phase} + missing receipt (${label}) stays inconsistent-confirmation without downgrade`,
          stored?.restore_blocked === 'inconsistent-confirmation'
          && stored?.evidence?.confirmation?.transaction_id === 'tx-fixture'
          && stored?.evidence?.phase === phase
          && plugin.gatewayRecoveryState().kind === 'restore-blocked'
          && plugin.recovery.replayable() === null
          && dispatchCalls.every((c) => c.args.includes('--replay-only')));

        await plugin.retryRecoveredWrite();
        const directBlocked = await plugin.gateway.recoverPreparedEnvelope();
        check(`R01 ${phase} + missing receipt (${label}) blocks mutation on retryRecoveredWrite and direct recover`,
          directBlocked.outcome === 'ambiguous'
          && dispatchCalls.every((c) => c.args.includes('--replay-only')));

        await plugin.app.workspace._ready();
        await plugin.nav.openDiagnostics();
        const diagEl = plugin.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view.contentEl;
        check(`R01 ${phase} (${label}) Diagnostics shows Check Core receipt and hides Retry exact request`,
          Boolean(diagEl.findText('los-btn', 'Check Core receipt'))
          && diagEl.findText('los-btn', 'Retry exact request') === null);

        if (label === 'current' && phase === 'confirmed') {
          receiptAvailable = true;
          diagEl.findText('los-btn', 'Check Core receipt').fire('click');
          await waitFor(() => plugin.settings.gatewayRecovery === null && !plugin.gateway.isBusy);
          check('R01 inconsistent-confirmation settles cleanly via receipt-only re-check when matching receipt appears',
            plugin.settings.gatewayRecovery === null
            && plugin.getInboxDraft().text === ''
            && dispatchCalls.every((c) => c.args.includes('--replay-only')));
        }
        plugin.onunload();
      }
    }

    // Row 5: Receipt conflict (different transaction_id or IDEMPOTENCY_CONFLICT)
    {
      const rawRecord = makeConfirmed('confirmed', 'tx-original');
      const { start } = await mountRestoredPlugin({ gatewayRecovery: rawRecord }, (args, callback, stdin) => {
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
        const request = JSON.parse(stdin);
        return callback(null, JSON.stringify({
          ...gatewayConfirmation(request), replayed: true, transaction_id: 'tx-different',
        }), '');
      });
      const plugin = await start();
      check('R01 confirmed receipt conflict classifies as conflict without clearing',
        plugin.settings.gatewayRecovery?.restore_blocked === 'conflict'
        && plugin.gatewayRecoveryState().kind === 'restore-blocked'
        && plugin.recovery.unresolved === true);
      plugin.onunload();
    }

    // Row 5b: IDEMPOTENCY_CONFLICT on --replay-only
    {
      const calls = [];
      const { start } = await mountRestoredPlugin({ gatewayRecovery: clone(prepared) }, (args, callback, stdin) => {
        calls.push(args.slice());
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
        const request = JSON.parse(stdin);
        const refusal = gatewayRefusal(request, 'IDEMPOTENCY_CONFLICT', 'key already used for different payload');
        return callback(Object.assign(new Error('conflict'), { code: 2 }), JSON.stringify(refusal), '');
      });
      const plugin = await start();
      check('R01 IDEMPOTENCY_CONFLICT classifies as conflict, never miss or malformed',
        plugin.settings.gatewayRecovery?.restore_blocked === 'conflict'
        && plugin.gatewayRecoveryState().kind === 'restore-blocked'
        && plugin.recovery.replayable() === null);
      await plugin.retryRecoveredWrite();
      check('R01 conflict refuses subsequent retry without mutable Core dispatch',
        calls.filter((a) => a[0] === 'ui-capability').length === 1);
      plugin.onunload();
    }

    // Row 6: Core unavailable at restore -> unavailable, then recheck promotes unconfirmed -> blocked -> explicit retry
    {
      let mode = 'unavailable';
      const capCalls = [];
      const { start } = await mountRestoredPlugin({
        uiDrafts: { inbox: { title: 'Recovered', text: 'a thought worth recovering' } },
        gatewayRecovery: clone(prepared),
      }, (args, callback, stdin) => {
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
        if (args[0] === 'projection-observe') {
          return callback(null, JSON.stringify({
            write_completed: true, settled: true, current_snapshot_id: FIXTURE_SNAPSHOT, reason: 'ready',
          }), '');
        }
        if (args[0] === 'health-report') {
          return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
        }
        if (stdin) capCalls.push({ args: args.slice(), stdin });
        if (mode === 'unavailable') {
          return callback(Object.assign(new Error('Core offline'), { code: 1 }), '', 'offline');
        }
        const request = JSON.parse(stdin);
        if (mode === 'current') {
          const miss = gatewayRefusal(request, 'UNCONFIRMED', 'no committed receipt exists');
          miss.error.details = { receipt_absent: true, guards_current: true };
          return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(miss), '');
        }
        return callback(null, JSON.stringify({ ...gatewayConfirmation(request), replayed: false }), '');
      });
      const plugin = await start();
      check('R01 Core transport failure at restore preserves unavailable instead of malformed',
        plugin.settings.gatewayRecovery?.restore_blocked === 'unavailable'
        && plugin.gatewayRecoveryState().kind === 'restore-blocked'
        && plugin.recovery.replayable() === null);
      await plugin.app.workspace._ready();
      await plugin.nav.openDiagnostics();
      let diagView = plugin.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
      check('R01 unavailable Diagnostics offers Re-check Core evidence and no Retry exact request',
        Boolean(diagView.contentEl.findText('los-btn', 'Re-check Core evidence'))
        && diagView.contentEl.findText('los-btn', 'Retry exact request') === null);

      mode = 'current';
      diagView.contentEl.findText('los-btn', 'Re-check Core evidence').fire('click');
      await waitFor(() => plugin.gatewayRecoveryState().kind === 'record' && !plugin.gateway.isBusy);
      check('R01 recheck when Core becomes available and current promotes cleanly without auto-executing handler',
        plugin.gatewayRecoveryState().kind === 'record'
        && plugin.settings.gatewayRecovery?.phase === 'blocked'
        && capCalls.every((c) => c.args.includes('--replay-only')));

      // Inject Core staleness AFTER restore/recheck BEFORE explicit Diagnostics click!
      const stalePrecheckCalls = [];
      plugin.runLos = (args, callback, stdin) => {
        if (stdin) stalePrecheckCalls.push(args.slice());
        const request = JSON.parse(stdin);
        const miss = gatewayRefusal(request, 'UNCONFIRMED', 'snapshot changed');
        miss.error.details = { receipt_absent: true, guards_current: false };
        return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(miss), '');
      };
      await plugin.retryRecoveredWrite();
      check('R01 explicit retry rechecks Core guards first and refuses mutable execution when stale',
        stalePrecheckCalls.length === 1
        && stalePrecheckCalls[0].includes('--replay-only')
        && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
        && plugin.gatewayRecoveryState().kind === 'restore-blocked');
      plugin.onunload();
    }

    // Defense-in-depth: direct recoverPreparedEnvelope on confirmation !== null, and verifyConfirmedEnvelope conflict
    {
      const rawRecord = makeConfirmed('blocked', 'tx-stored');
      const { plugin } = await build({
        settings: { gatewayRecovery: rawRecord },
        runLosOverride: (args, callback, stdin) => {
          if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
          const request = JSON.parse(stdin);
          return callback(null, JSON.stringify({
            ...gatewayConfirmation(request), replayed: true, transaction_id: 'tx-mismatch',
          }), '');
        },
      });
      const direct = await plugin.gateway.recoverPreparedEnvelope();
      check('R01 direct recoverPreparedEnvelope refuses confirmed records with CONFIRMATION_PRESENT',
        direct.outcome === 'ambiguous' && direct.error.code === 'CONFIRMATION_PRESENT');
      const verified = await plugin.gateway.verifyConfirmedEnvelope();
      check('R01 verifyConfirmedEnvelope rejects mismatched Core transaction_id as CONFIRMATION_CONFLICT',
        verified.outcome === 'ambiguous' && verified.error.code === 'CONFIRMATION_CONFLICT');
      plugin.onunload();
    }

    // AI prepare V3 restore verification matrix (unavailable, conflict, current, stale, committed)
    {
      const aiPrepareRecord = {
        schema_version: 3, kind: 'ai-prepare', phase: 'prepared',
        request_id: 'ai-request-20261207-000001-aa11bb22', action_id: 'garden.shelve',
        target_kind: 'garden-note', target_id: 'garden-note-fixture-soft-knn',
        provider: 'manual-bundle', expected_snapshot: FIXTURE_SNAPSHOT,
        created_at: '2026-12-07T00:00:00.000Z', last_error: null,
      };
      const aiCases = [
        ['unavailable', (args, cb) => cb(new Error('offline'), '', 'offline')],
        ['conflict', (args, cb) => {
          if (args[0] === 'ai-action-status') {
            return cb(null, JSON.stringify({
              ok: true,
              request: {
                id: aiPrepareRecord.request_id, action_id: 'garden.shelve',
                target: { kind: 'garden-note', id: 'other-note' },
                provider: 'manual-bundle', verified_prepare_snapshot: FIXTURE_SNAPSHOT,
                bundle_path: `operations/ai-actions/requests/${aiPrepareRecord.request_id}`,
              },
            }), '');
          }
          return cb(null, JSON.stringify({ ok: true }), '');
        }],
        ['current', (args, cb) => {
          if (args[0] === 'ai-action-status') {
            return cb(Object.assign(new Error('miss'), { code: 1 }), '', JSON.stringify({
              error: { code: 'INVALID_REQUEST', details: { reason: 'NOT_FOUND' } },
            }));
          }
          if (args[0] === 'bootstrap') return cb(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
          return cb(null, JSON.stringify({ ok: true }), '');
        }],
        ['stale', (args, cb) => {
          if (args[0] === 'ai-action-status') {
            return cb(Object.assign(new Error('miss'), { code: 1 }), '', JSON.stringify({
              error: { code: 'INVALID_REQUEST', details: { reason: 'NOT_FOUND' } },
            }));
          }
          if (args[0] === 'bootstrap') return cb(null, JSON.stringify({ snapshot_id: `sha256:${'f'.repeat(64)}` }), '');
          return cb(null, JSON.stringify({ ok: true }), '');
        }],
      ];
      for (const [expectedStatus, responder] of aiCases) {
        const app = makeApp(FIXTURE);
        const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test' });
        app._plugin = plugin;
        plugin.runLos = responder;
        await plugin.onload();
        const actual = await plugin.aiActions.inspectRestoredPrepare(aiPrepareRecord);
        check(`R01 AI V3 verifyRestoredPrepare distinguishes ${expectedStatus}`, actual === expectedStatus);
        plugin.onunload();
      }
    }
  }

  heading('R02 recoverable non-executable stale archival, two-phase durability, and escalation');

  {
    const { Modal } = require('obsidian');
    const mountStaleHarness = async (gatewayRecovery, { extraFiles = {}, extraDrafts = {}, runLosOverride = null } = {}) => {
      const pluginDir = '.obsidian/plugins/learningos-ui';
      const saved = {
        uiDrafts: { inbox: { title: 'Recovered', text: 'a thought worth preserving' }, ...extraDrafts },
        gatewayRecovery,
      };
      const source = JSON.stringify(saved);
      const digest = require('node:crypto').createHash('sha256').update(source).digest('hex');
      const statePath = `${pluginDir}/data.json`;
      const files = new Map([
        [`${RESTORE_DIR}`, 'directory'],
        [`${RESTORE_DIR}/data.json`, source],
        [`${RESTORE_DIR}/manifest.json`, fullBackupManifest(statePath, source)],
        ...Object.entries(extraFiles),
      ]);
      const start = async (overrideFn = runLosOverride) => {
        const app = makeApp(FIXTURE);
        const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: pluginDir });
        plugin.createExclusivePluginState = async (target, text) => { if (files.has(target)) throw new Error('Plugin state appeared during restore.'); files.set(target, text); };
        app._plugin = plugin;
        const adapter = app.vault.adapter;
        const { exists, read } = adapter;
        // These harnesses own the plugin state file: a settings file another
        // test's harness left on the shared fixture disk must not decide whether
        // this restore is allowed to run.
        adapter.exists = async (target) => files.has(target)
          || (target !== statePath && exists.call(adapter, target));
        adapter.read = async (target) => files.get(target) ?? read.call(adapter, target);
        adapter.write = async (target, value) => files.set(target, value);
        plugin.loadData = async () => (files.has(statePath) ? JSON.parse(files.get(statePath)) : null);
        plugin.runLos = overrideFn ?? ((args, callback, stdin) => {
          if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
          if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
          if (answerProjectionObservation(plugin, args, callback)) return;
          if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
          const req = JSON.parse(stdin);
          const miss = gatewayRefusal(req, 'UNCONFIRMED', 'guards stale');
          miss.error.details = { receipt_absent: true, guards_current: false };
          return callback(Object.assign(new Error('stale'), { code: 2 }), JSON.stringify(miss), '');
        });
        await plugin.onload();
        return plugin;
      };
      return { start, files, statePath };
    };

    // 1. Happy path: Diagnostics -> Review & archive modal -> local detail toggle -> Cancel safe -> Confirm archives cleanly -> fresh write succeeds -> survives restart non-executable.
    {
      const capCalls = [];
      const h = await mountStaleHarness(clone(prepared));
      let plugin = null;
      plugin = await h.start((args, callback, stdin) => {
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
        if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
        if (answerProjectionObservation(plugin, args, callback)) return;
        if (stdin) capCalls.push({ args: args.slice(), env: JSON.parse(stdin) });
        if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
        const req = JSON.parse(stdin);
        if (args.includes('--replay-only')) {
          const miss = gatewayRefusal(req, 'UNCONFIRMED', 'guards stale');
          miss.error.details = { receipt_absent: true, guards_current: false };
          return callback(Object.assign(new Error('stale'), { code: 2 }), JSON.stringify(miss), '');
        }
        return callback(null, JSON.stringify(gatewayConfirmation(req)), '');
      });
      await plugin.app.workspace._ready();
      // Read-only navigation works cleanly while blocked.
      await plugin.nav.openDiagnostics();
      const diag = plugin.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
      check('R02 Diagnostics exposes Review & archive stale intent and keeps payload hidden',
        Boolean(diag.contentEl.findText('los-btn', 'Review & archive stale intent'))
        && !diag.contentEl.allText().includes('a thought worth recovering'));

      diag.contentEl.findText('los-btn', 'Review & archive stale intent').fire('click');
      const modal = Modal.last;
      check('R02 review modal hides stored request JSON until explicitly requested locally',
        modal && modal.contentEl.allText().includes('Confirm & archive stale intent')
        && !modal.contentEl.allText().includes('a thought worth recovering'));

      modal.contentEl.findText('los-btn', 'Show stored request details').fire('click');
      check('R02 clicking Show stored request details displays raw intent locally inside modal',
        modal.contentEl.allText().includes('a thought worth recovering'));
      modal.contentEl.findText('los-btn', 'Cancel').fire('click');
      check('R02 cancelling review leaves stale block active and archive empty',
        plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
        && plugin.archivedRecovery().length === 0 && plugin.recoveryBlocked === true);

      // Now open & confirm archival (also simulate double-click on Confirm!).
      diag.contentEl.findText('los-btn', 'Review & archive stale intent').fire('click');
      const confirmModal = Modal.last;
      const confirmBtn = confirmModal.contentEl.findText('los-btn', 'Confirm & archive stale intent');
      confirmBtn.fire('click');
      confirmBtn.fire('click'); // second click while in-flight ignored cleanly
      await waitFor(() => !plugin.recovery.unresolved && !plugin.gateway.isBusy);

      check('R02 archiving moves stale record to archive, preserves user draft, and unblocks active slot',
        plugin.settings.gatewayRecovery === null
        && plugin.recovery.replayable() === null
        && plugin.recovery.unresolved === false
        && plugin.recoveryBlocked === false
        && plugin.archivedRecovery().length === 1
        && plugin.archivedRecovery()[0].status === 'abandoned-not-replayed'
        && plugin.getInboxDraft().text === 'a thought worth preserving'
        && capCalls.every((c) => c.args.includes('--replay-only')));
      check('R02 Diagnostics displays archived non-executable history after clearing active slot',
        diag.contentEl.allText().includes('Archived non-executable intents (1)')
        && diag.contentEl.allText().includes('abandoned-not-replayed'));

      // Unrelated fresh valid capture now succeeds ONCE!
      const beforeNewWrites = capCalls.length;
      const conf = await plugin.mutate(() => plugin.gateway.captureText('fresh capture after archival', 'Fresh'));
      check('R02 unrelated fresh capture succeeds once after archiving stale intent',
        conf.ok === true && capCalls.length === beforeNewWrites + 1 && plugin.settings.gatewayRecovery === null);
      plugin.onunload();

      // Restart: archived entry persists, active recovery stays clear, replayable() === null.
      plugin = await h.start();
      check('R02 restart preserves archived entry non-executable and keeps active recovery clear',
        plugin.archivedRecovery().length === 1
        && plugin.gatewayRecoveryState().kind === 'clear'
        && plugin.recovery.replayable() === null
        && plugin.recoveryBlocked === false);
      plugin.onunload();
    }

    // 2. Phase 1 archive write failure -> preserves stale active block and rolls back in-memory archive!
    {
      const h = await mountStaleHarness(clone(prepared));
      const plugin = await h.start();
      const origWrite = plugin.app.vault.adapter.write;
      plugin.app.vault.adapter.write = async () => { throw new Error('EIO phase 1'); };
      let failed = null;
      await plugin.archiveStaleRecovery().catch((e) => { failed = e; });
      check('R02 Phase 1 archive persistence failure rolls back memory archive and keeps active block',
        failed !== null
        && plugin.archivedRecovery().length === 0
        && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
        && plugin.recoveryBlocked === true);
      plugin.app.vault.adapter.write = origWrite;
      plugin.onunload();
    }

    // 3. Phase 2 clear failure + reload between Phase 1 & Phase 2 -> idempotent completion without duplicate archive row!
    {
      const h = await mountStaleHarness(clone(prepared));
      let plugin = await h.start();
      let writes = 0;
      const origWrite = plugin.app.vault.adapter.write.bind(plugin.app.vault.adapter);
      plugin.app.vault.adapter.write = async (target, value) => {
        writes += 1;
        if (writes === 2) throw new Error('EIO phase 2');
        return origWrite(target, value);
      };
      let phase2Err = null;
      await plugin.archiveStaleRecovery().catch((e) => { phase2Err = e; });
      const diskAfterCrash = JSON.parse(h.files.get(h.statePath));
      check('R02 Phase 2 failure keeps archived entry on disk while rolling back active stale slot',
        phase2Err !== null
        && diskAfterCrash.gatewayRecovery?.restore_blocked === 'stale'
        && Array.isArray(diskAfterCrash.gatewayRecoveryArchive)
        && diskAfterCrash.gatewayRecoveryArchive.length === 1
        && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
        && plugin.recoveryBlocked === true);
      plugin.onunload();

      // Reload after crash between Phase 1 & Phase 2, then confirm archive completes cleanly without duplicating entry!
      plugin = await h.start();
      check('R02 reload between Phase 1 and Phase 2 remains safely blocked until archival finishes',
        plugin.gatewayRecoveryState().kind === 'restore-blocked'
        && plugin.recoveryBlocked === true
        && plugin.archivedRecovery().length === 1);
      await plugin.archiveStaleRecovery();
      check('R02 completing interrupted archival deduplicates archive entry and clears active slot',
        plugin.settings.gatewayRecovery === null
        && plugin.recoveryBlocked === false
        && plugin.archivedRecovery().length === 1);
      plugin.onunload();
    }

    // 4. Host-swallowed adapter write: the file never receives the archive row.
    //    Verification reads the published bytes, refuses the transition, and the
    //    process latches uncertainty instead of letting a later save publish a
    //    clearance nobody proved.
    {
      const h = await mountStaleHarness(clone(prepared));
      const plugin = await h.start();
      const diskBefore = h.files.get(h.statePath);
      plugin.app.vault.adapter.write = async () => undefined;
      let verifyErr = null;
      await plugin.archiveStaleRecovery().catch((e) => { verifyErr = e; });
      const uncertainty = plugin.recoveryWriteUncertainty();
      check('R02 disk verification failure prevents clearing active slot',
        verifyErr !== null && verifyErr.published === true
        && uncertainty?.kind === 'semantic-verification-failed'
        && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
        && plugin.recoveryBlocked === true);
      check('R02 a swallowed archive write leaves the persisted file exactly as it was',
        h.files.get(h.statePath) === diskBefore
        && JSON.parse(h.files.get(h.statePath)).gatewayRecoveryArchive.length === 0);
      plugin.onunload();
      check('R02 unload during uncertainty cannot overwrite the preserved file',
        h.files.get(h.statePath) === diskBefore);

      // Only a new process re-reads the file: archival then resumes and completes.
      await simulateApplicationRestart();
      const resumed = await h.start();
      check('R02 a restarted process holds no uncertainty and can finish the archival',
        resumed.recoveryWriteUncertainty() === null && resumed.recoveryBlocked === true);
      await resumed.archiveStaleRecovery();
      check('R02 restarted archival publishes the row and never clears without it',
        resumed.settings.gatewayRecovery === null
        && resumed.archivedRecovery().length === 1
        && JSON.parse(h.files.get(h.statePath)).gatewayRecoveryArchive.length === 1
        && resumed.recoveryBlocked === false);
      resumed.onunload();
    }

    // 5. Core reclassification right before archive confirmation (committed -> settles history; current -> promotes blocked)!
    {
      let liveMode = 'stale';
      const h = await mountStaleHarness(clone(prepared));
      let plugin = null;
      plugin = await h.start((args, callback, stdin) => {
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
        if (answerProjectionObservation(plugin, args, callback)) return;
        const req = JSON.parse(stdin);
        if (liveMode === 'committed') {
          return callback(null, JSON.stringify({ ...gatewayConfirmation(req), replayed: true }), '');
        }
        const miss = gatewayRefusal(req, 'UNCONFIRMED', 'status check');
        miss.error.details = { receipt_absent: true, guards_current: liveMode === 'current' };
        return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(miss), '');
      });
      liveMode = 'committed';
      await plugin.archiveStaleRecovery();
      check('R02 Core answering committed during archive review settles as history instead of archiving as abandoned',
        plugin.settings.gatewayRecovery === null && plugin.archivedRecovery().length === 0 && plugin.recoveryBlocked === false);
      plugin.onunload();

      // Now test Core answering 'current' during archive confirm -> refuses archival & promotes to replay-eligible.
      liveMode = 'stale';
      const h2 = await mountStaleHarness(clone(prepared));
      plugin = await h2.start((args, callback, stdin) => {
        if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
        const req = JSON.parse(stdin);
        const miss = gatewayRefusal(req, 'UNCONFIRMED', 'status check');
        miss.error.details = { receipt_absent: true, guards_current: liveMode === 'current' };
        return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(miss), '');
      });
      liveMode = 'current';
      let movedErr = null;
      await plugin.archiveStaleRecovery().catch((e) => { movedErr = e; });
      check('R02 Core answering current during archive review aborts archival and promotes to replay-eligible',
        movedErr !== null
        && plugin.gatewayRecoveryState().kind === 'record'
        && plugin.settings.gatewayRecovery?.phase === 'blocked'
        && plugin.archivedRecovery().length === 0);
      plugin.onunload();
    }

    // 6. Non-archivable states (malformed, inconsistent-confirmation, conflict, unavailable, live blocked) refuse archival!
    {
      const nonArchivable = [
        ['malformed', { ...clone(prepared), envelope_json: '{}' }],
        ['inconsistent-confirmation', { ...clone(prepared), phase: 'confirmed', confirmation: gatewayConfirmation(JSON.parse(envelopeJson)) }],
        ['conflict', { restore_blocked: 'conflict', evidence: clone(prepared), reason: 'conflict' }],
        ['unavailable', { restore_blocked: 'unavailable', evidence: clone(prepared), reason: 'offline' }],
      ];
      for (const [label, record] of nonArchivable) {
        const h = await mountStaleHarness(record, {
          runLosOverride: (args, callback, stdin) => {
            if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
            if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
            if (label === 'unavailable') return callback(new Error('offline'), '', '');
            if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
            const req = JSON.parse(stdin);
            const miss = gatewayRefusal(req, 'UNCONFIRMED', 'miss');
            miss.error.details = { receipt_absent: true, guards_current: false };
            return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(miss), '');
          },
        });
        const plugin = await h.start();
        await plugin.app.workspace._ready();
        await plugin.nav.openDiagnostics();
        const diag = plugin.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
        await plugin.archiveStaleRecovery();
        check(`R02 ${label} refuses archival and stays blocked`,
          diag.contentEl.findText('los-btn', 'Review & archive stale intent') === null
          && plugin.recoveryBlocked === true
          && plugin.archivedRecovery().length === 0);
        plugin.onunload();
      }
    }

    // 7. V3 AI-prepare stale intent is archivable as abandoned non-executable without provider execution.
    {
      const aiStale = {
        schema_version: 3, kind: 'ai-prepare', phase: 'prepared',
        request_id: 'ai-request-20261207-000001-bb22cc33', action_id: 'garden.shelve',
        target_kind: 'garden-note', target_id: 'garden-note-fixture-soft-knn',
        provider: 'manual-bundle', expected_snapshot: `sha256:${'e'.repeat(64)}`,
        created_at: '2026-12-07T00:00:00.000Z', last_error: null,
      };
      const aiCalls = [];
      const h = await mountStaleHarness(aiStale, {
        runLosOverride: (args, callback) => {
          aiCalls.push(args.slice());
          if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
          if (args[0] === 'ai-action-status') {
            return callback(Object.assign(new Error('miss'), { code: 1 }), '', JSON.stringify({
              error: { code: 'INVALID_REQUEST', details: { reason: 'NOT_FOUND' } },
            }));
          }
          return callback(null, JSON.stringify({ ok: true }), '');
        },
      });
      const plugin = await h.start();
      check('R02 V3 stale AI prepare enters restore-blocked stale without running prepare',
        plugin.gatewayRecoveryState().kind === 'restore-blocked'
        && plugin.gatewayRecoveryState().classification === 'stale'
        && !aiCalls.some((a) => a[0] === 'ai-action-prepare'));
      await plugin.archiveStaleRecovery();
      check('R02 V3 stale AI prepare archives cleanly without running ai-action-prepare',
        plugin.settings.gatewayRecovery === null
        && plugin.recoveryBlocked === false
        && plugin.archivedRecovery().length === 1
        && !aiCalls.some((a) => a[0] === 'ai-action-prepare'));
      plugin.onunload();
    }

    heading('G01–G03 operational assurance, strict disk verification, coordinator preservation, and POSIX atomicity');

    // G01 strict RFC 8259 + raw disk tamper matrix preserves active block on every failure.
    {
      const strictRejectCases = [
        ['duplicate key in data.json', (raw) => raw.replace('{', '{"uiDrafts": {}, ')],
        ['non-finite NaN constant', (raw) => raw.replace('"abandoned-not-replayed"', '"abandoned-not-replayed", "nanField": NaN')],
        ['credential-bearing field injected into data.json', (raw) => raw.replace('{', '{"api_key": "secret", ')],
        ['malformed sibling archive entry on disk', (raw) => {
          const obj = JSON.parse(raw);
          obj.gatewayRecoveryArchive.push({ bogus: true });
          return JSON.stringify(obj, null, 2);
        }],
        ['duplicate archive_id on disk', (raw) => {
          const obj = JSON.parse(raw);
          obj.gatewayRecoveryArchive.push(clone(obj.gatewayRecoveryArchive[0]));
          return JSON.stringify(obj, null, 2);
        }],
        ['premature null gatewayRecovery on disk during Phase 1 verification', (raw) => {
          const obj = JSON.parse(raw);
          obj.gatewayRecovery = null;
          return JSON.stringify(obj, null, 2);
        }],
      ];

      for (const [label, corrupt] of strictRejectCases) {
        const h = await mountStaleHarness(clone(prepared));
        const plugin = await h.start();
        const origWrite = plugin.app.vault.adapter.write.bind(plugin.app.vault.adapter);
        let phase1Writes = 0;
        plugin.app.vault.adapter.write = async (target, value) => {
          phase1Writes += 1;
          await origWrite(target, phase1Writes === 1 ? corrupt(value) : value);
        };
        let err = null;
        await plugin.archiveStaleRecovery().catch((e) => { err = e; });
        check(`G01 verifyArchivedOnDisk rejects ${label} and preserves active write block`,
          err !== null && err.published === true && plugin.recoveryBlocked === true
          && plugin.settings.gatewayRecovery !== null
          && plugin.recoveryWriteUncertainty()?.kind === 'semantic-verification-failed');
        plugin.onunload();
        // Every rejection here is a post-publication failure; the next case is
        // a new process as far as the file is concerned.
        await simulateApplicationRestart();
      }
    }

    // G01 ordinary best-effort save racing during recovery & archival preserves coordinator's verified recovery state.
    {
      const h = await mountStaleHarness(clone(prepared));
      const plugin = await h.start();
      plugin.setInboxDraft('Race', 'draft edit while recovery active');
      await plugin.persistSettings('best-effort');
      const diskDuringBlocked = JSON.parse(h.files.get(h.statePath));
      check('G01 ordinary settings save preserves active blocked recovery slot cleanly',
        diskDuringBlocked.uiDrafts.inbox.text === 'draft edit while recovery active'
        && diskDuringBlocked.gatewayRecovery?.restore_blocked === 'stale');

      // Simulate Phase 2 verification pause while an ordinary best-effort save runs in queue:
      let phase2VerifyObservedBlock = false;
      const origWrite = plugin.app.vault.adapter.write.bind(plugin.app.vault.adapter);
      let racingDraftPromise = null;
      let writes = 0;
      plugin.app.vault.adapter.write = async (target, value) => {
        writes += 1;
        await origWrite(target, value);
        if (writes === 1) {
          plugin.settings.pinHome = false;
          racingDraftPromise = plugin.persistSettings('best-effort');
        }
      };
      await plugin.archiveStaleRecovery();
      await racingDraftPromise;
      const diskAfter = JSON.parse(h.files.get(h.statePath));
      check('G01 ordinary save queued across two-phase archival preserves verified archive and cleared slot',
        diskAfter.pinHome === false
        && diskAfter.gatewayRecovery === null
        && Array.isArray(diskAfter.gatewayRecoveryArchive)
        && diskAfter.gatewayRecoveryArchive.length === 1);
      void phase2VerifyObservedBlock;
      plugin.onunload();
    }

    // G02 stale unload / delayed best-effort snapshot after verified clearance NEVER resurrects cleared request.
    {
      const h = await mountStaleHarness(clone(prepared));
      const plugin = await h.start();
      const staleUnloadSnapshot = clone(plugin.settings);
      staleUnloadSnapshot.pinHome = false;

      // Finish archival cleanly first:
      await plugin.archiveStaleRecovery();
      check('G02 archival cleared state before delayed unload snapshot executes',
        plugin.settings.gatewayRecovery === null && plugin.archivedRecovery().length === 1);

      // Force a delayed enqueue using the pre-clearance stale snapshot (`requireOwner: false`, like an unload snapshot):
      await plugin.enqueueSettingsSaveWithOutcome(staleUnloadSnapshot, {
        mode: 'best-effort',
        requireOwner: false,
      });
      const disk = JSON.parse(h.files.get(h.statePath));
      check('G02 stale unload snapshot preserves verified null recovery slot and archived row (no resurrection)',
        disk.pinHome === false
        && disk.gatewayRecovery === null
        && Array.isArray(disk.gatewayRecoveryArchive)
        && disk.gatewayRecoveryArchive.length === 1);
      plugin.onunload();
    }

    // G02 / Amendment 06: SettingsSaveMode distinguishes 'best-effort' skipped-inactive vs 'required-recovery' explicit rejection.
    {
      const h = await mountStaleHarness(clone(prepared));
      const plugin = await h.start();
      check('G02 persistSettingsWithOutcome returns persisted while active',
        (await plugin.persistSettingsWithOutcome('best-effort')) === 'persisted');
      plugin.onunload();
      check('G02 best-effort save after unload reports skipped-inactive explicitly',
        (await plugin.persistSettingsWithOutcome('best-effort')) === 'skipped-inactive');
      let requiredRejected = null;
      await plugin.persistSettingsWithOutcome('required-recovery').catch((e) => { requiredRejected = e; });
      check('G02 required-recovery rejects explicitly when plugin lifecycle is inactive',
        requiredRejected !== null);
    }

    // G02 / G03 Real POSIX desktop atomic persistence (writeSettingsAtomically disabled) + non-desktop refusal.
    {
      const os = require('node:os');
      const realVaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'los-real-settings-vault-'));
      try {
        const pluginDir = '.obsidian/plugins/learningos-ui';
        fs.mkdirSync(path.join(realVaultRoot, pluginDir), { recursive: true });
        fs.mkdirSync(path.join(realVaultRoot, 'generated'), { recursive: true });
        fs.copyFileSync(path.join(FIXTURE, 'generated', 'manifest.json'), path.join(realVaultRoot, 'generated', 'manifest.json'));
        const dataPath = path.join(realVaultRoot, pluginDir, 'data.json');
        const staleBlocked = { restore_blocked: 'stale', evidence: clone(prepared), reason: 'Core guards are stale.' };
        const initial = { uiDrafts: { inbox: { title: 'Real', text: 'initial' } }, gatewayRecovery: clone(staleBlocked), gatewayRecoveryArchive: [] };
        fs.writeFileSync(dataPath, JSON.stringify(initial, null, 2), 'utf8');

        const bootReal = async () => {
          const app = makeApp(FIXTURE);
          app.vault.adapter.getBasePath = () => realVaultRoot;
          app.vault.adapter.exists = async (rel) => fs.existsSync(path.join(realVaultRoot, rel));
          app.vault.adapter.read = async (rel) => fs.readFileSync(path.join(realVaultRoot, rel), 'utf8');
          const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: pluginDir });
          plugin.writeSettingsAtomically = null; // Exercise real POSIX replaceFileAtomically + ensureSafeVaultPath!
          plugin.loadData = async () => JSON.parse(fs.readFileSync(dataPath, 'utf8'));
          plugin.runLos = (args, callback, stdin) => {
            if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
            if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
            if (answerProjectionObservation(plugin, args, callback)) return;
            const req = JSON.parse(stdin);
            const miss = gatewayRefusal(req, 'UNCONFIRMED', 'guards stale');
            miss.error.details = { receipt_absent: true, guards_current: false };
            return callback(Object.assign(new Error('stale'), { code: 2 }), JSON.stringify(miss), '');
          };
          app._plugin = plugin;
          await plugin.onload();
          return plugin;
        };

        let realPlugin = await bootReal();
        realPlugin.settings.pinHome = false;
        await realPlugin.persistSettings('best-effort');
        await realPlugin.archiveStaleRecovery();
        const dirEntries = fs.readdirSync(path.join(realVaultRoot, pluginDir));
        check('G02 real POSIX atomic replacement leaves zero temp orphans on desktop filesystem',
          dirEntries.length === 1 && dirEntries[0] === 'data.json');
        const persisted = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
        check('G02 real POSIX disk state reflects cleared active slot + archived entry + ordinary preference',
          persisted.gatewayRecovery === null && persisted.pinHome === false && persisted.gatewayRecoveryArchive.length === 1);
        realPlugin.onunload();

        // Reload cleanly from POSIX disk:
        realPlugin = await bootReal();
        check('G02 restarted instance on POSIX disk sees archive and unblocked state',
          realPlugin.recoveryBlocked === false && realPlugin.archivedRecovery().length === 1);
        realPlugin.onunload();

        // Missing desktop getBasePath refuses required-recovery explicitly (never silently falls back to adapter.write):
        const appNoBase = makeApp(FIXTURE);
        appNoBase.vault.adapter.getBasePath = () => '';
        let weakWrites = 0;
        appNoBase.vault.adapter.write = async () => { weakWrites += 1; };
        const nonDesktop = new LearningOSUI(appNoBase, { id: 'learningos-ui', version: 'test', dir: pluginDir });
        nonDesktop.writeSettingsAtomically = null;
        nonDesktop.loadData = async () => ({ gatewayRecovery: clone(staleBlocked), gatewayRecoveryArchive: [] });
        nonDesktop.runLos = (args, callback, stdin) => {
          if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: FIXTURE_SNAPSHOT }), '');
          const req = JSON.parse(stdin);
          const miss = gatewayRefusal(req, 'UNCONFIRMED', 'guards stale');
          miss.error.details = { receipt_absent: true, guards_current: false };
          return callback(Object.assign(new Error('stale'), { code: 2 }), JSON.stringify(miss), '');
        };
        appNoBase._plugin = nonDesktop;
        await nonDesktop.onload();
        let noDesktopErr = null;
        await nonDesktop.archiveStaleRecovery().catch((e) => { noDesktopErr = e; });
        check('Amendment 06 missing desktop path refuses required-recovery and avoids non-atomic adapter.write',
          noDesktopErr !== null && weakWrites === 0 && nonDesktop.recoveryBlocked === true);
        nonDesktop.onunload();

        // G03 uncertain durability failure on writeSettingsAtomically keeps canonical writes blocked:
        const hG03 = await mountStaleHarness(clone(prepared));
        const pluginG03 = await hG03.start();
        pluginG03.writeSettingsAtomically = async () => {
          const err = new Error('File was published, but directory durability synchronization failed.');
          err.published = true;
          throw err;
        };
        let g03Err = null;
        await pluginG03.archiveStaleRecovery().catch((e) => { g03Err = e; });
        check('G03 uncertain dirSync failure keeps recoveryBlocked active',
          g03Err !== null && pluginG03.recoveryBlocked === true && pluginG03.settings.gatewayRecovery !== null
          && pluginG03.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed');
        pluginG03.onunload();
        await simulateApplicationRestart();
      } finally {
        fs.rmSync(realVaultRoot, { recursive: true, force: true });
      }
    }
  }

  heading('G02 serialized semantic persistence on a real filesystem (P5)');

  {
    const fsPromises = require('node:fs/promises');
    const os = require('node:os');

    /**
     * Inject a real filesystem fault at the primitive boundary the plugin
     * calls.  Temporary files are really written, fsynced and renamed; only the
     * selected operation fails.  `dispose()` puts the module functions back, so
     * no test-only hook exists in production code.
     *
     * `tamperOnDataRead` models an external writer (Obsidian Sync, another
     * plugin) replacing the file between publication and authority
     * verification; `onDataRead` runs once at the same boundary so a test can
     * enqueue work while the save turn is still open.
     */
    const installFaults = ({
      dirSyncAfterDataRenames = Infinity,
      failRenameAt = Infinity,
      tamperOnDataRead = Infinity,
      failDataReadAt = Infinity,
      onDataReadAt = Infinity,
      tamper = null,
      onDataRead = null,
    } = {}) => {
      const originalOpen = fsPromises.open;
      const originalRename = fsPromises.rename;
      let armed = false;
      let dataRenames = 0;
      let dataReads = 0;
      const published = [];
      const isData = (value) => typeof value === 'string' && value.endsWith('/data.json');
      fsPromises.rename = async (from, to) => {
        if (isData(to)) {
          dataRenames += 1;
          if (dataRenames === failRenameAt) {
            throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
          }
          // Observe the document at the moment it becomes the file.
          published.push(JSON.parse(fs.readFileSync(from, 'utf8')));
        }
        return originalRename(from, to);
      };
      fsPromises.open = async (...args) => {
        if (armed && isData(args[0])) {
          dataReads += 1;
          if (dataReads === failDataReadAt) {
            throw Object.assign(new Error('EIO: i/o error, open'), { code: 'EIO' });
          }
          const target = String(args[0]);
          if (dataReads === tamperOnDataRead && tamper) {
            fs.writeFileSync(target, tamper(fs.readFileSync(target, 'utf8')), 'utf8');
          }
          if (dataReads === onDataReadAt && onDataRead) onDataRead();
        }
        const handle = await originalOpen(...args);
        const stat = await handle.stat();
        if (armed && stat.isDirectory() && dataRenames >= dirSyncAfterDataRenames) {
          return new Proxy(handle, {
            get(object, property) {
              if (property === 'sync') {
                return async () => {
                  throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
                };
              }
              const value = Reflect.get(object, property);
              return typeof value === 'function' ? value.bind(object) : value;
            },
          });
        }
        return handle;
      };
      return {
        arm() { armed = true; },
        published,
        dispose() {
          fsPromises.open = originalOpen;
          fsPromises.rename = originalRename;
          armed = false;
        },
      };
    };

    const staleRunLos = (plugin) => (args, callback, stdin) => {
      if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: plugin.store.snapshotId }), '');
      if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
      if (answerProjectionObservation(plugin, args, callback)) return;
      if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
      const request = JSON.parse(stdin);
      const miss = gatewayRefusal(request, 'UNCONFIRMED', 'guards stale');
      miss.error.details = { receipt_absent: true, guards_current: false };
      return callback(Object.assign(new Error('stale'), { code: 2 }), JSON.stringify(miss), '');
    };

    const blockedSettings = (evidence) => ({
      uiDrafts: {
        inbox: { title: 'Real', text: 'a thought worth preserving' },
        garden: { title: '', text: '' },
      },
      gatewayRecovery: { restore_blocked: 'stale', evidence: clone(evidence), reason: 'Core guards are stale.' },
      gatewayRecoveryArchive: [],
    });

    /** A genuine desktop vault: real file, real POSIX replacement, real fsync. */
    const realVault = (initial) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'los-p5-vault-'));
      const pluginDir = '.obsidian/plugins/learningos-ui';
      fs.mkdirSync(path.join(root, pluginDir), { recursive: true });
      fs.mkdirSync(path.join(root, 'generated'), { recursive: true });
      fs.copyFileSync(path.join(FIXTURE, 'generated', 'manifest.json'), path.join(root, 'generated', 'manifest.json'));
      const dataPath = path.join(root, pluginDir, 'data.json');
      fs.writeFileSync(dataPath, JSON.stringify(initial, null, 2), 'utf8');
      return {
        root,
        dataPath,
        read: () => fs.readFileSync(dataPath, 'utf8'),
        document: () => JSON.parse(fs.readFileSync(dataPath, 'utf8')),
        digest: () => require('node:crypto').createHash('sha256')
          .update(fs.readFileSync(dataPath)).digest('hex'),
        writeDocument: (doc) => fs.writeFileSync(dataPath, JSON.stringify(doc, null, 2), 'utf8'),
        boot: async ({ runLosFactory = staleRunLos } = {}) => {
          const app = makeApp(FIXTURE);
          app.vault.adapter.getBasePath = () => root;
          app.vault.adapter.exists = async (rel) => fs.existsSync(path.join(root, rel));
          app.vault.adapter.read = async (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
          const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: pluginDir });
          plugin.writeSettingsAtomically = null; // real replaceFileAtomically
          plugin.loadData = async () => JSON.parse(fs.readFileSync(dataPath, 'utf8'));
          app._plugin = plugin;
          plugin.runLos = runLosFactory(plugin);
          await plugin.onload();
          return plugin;
        },
        dispose: () => fs.rmSync(root, { recursive: true, force: true }),
      };
    };

    /** Wait for the serialized settings queue to drain through one more save. */
    const drain = async (plugin) => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await plugin.persistSettingsWithOutcome('best-effort');
        await tick();
      }
    };

    // G02-P1 / P6 / P7: the rename really lands, the directory fsync fails.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({ dirSyncAfterDataRenames: 1 });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        const published = vault.document();
        check('G02-P1 phase-1 rename followed by directory sync failure latches durability uncertainty',
          error !== null && error.published === true
          && plugin.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed'
          && plugin.recoveryBlocked === true,
          error ? error.message : 'no error');
        check('G02-P1 the archive row and blocked slot are on disk although durability was unconfirmed',
          published.gatewayRecoveryArchive.length === 1
          && published.gatewayRecovery?.restore_blocked === 'stale'
          && JSON.stringify(published.gatewayRecovery.evidence) === JSON.stringify(prepared));
        check('G02-P1 the store keeps the intended slot in memory instead of pretending nothing was written',
          plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
          && plugin.gatewayRecoveryState().kind === 'restore-blocked');

        const preserved = vault.digest();
        const refusedSave = await plugin.persistSettingsWithOutcome('best-effort');
        check('G02-P4 a queued preference save cannot overwrite the unverified publication',
          refusedSave === 'refused-uncertain' && vault.digest() === preserved);

        plugin.onunload();
        const replacement = await vault.boot();
        check('G02-P6 unload during uncertainty leaves the published bytes untouched',
          vault.digest() === preserved);
        check('G02-P7 a replacement instance inherits uncertainty instead of resetting it',
          replacement.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed'
          && replacement.recoveryBlocked === true);
        let spawned = 0;
        const bootRunLos = replacement.runLos;
        replacement.runLos = (args, callback, stdin) => { spawned += 1; return bootRunLos(args, callback, stdin); };
        let writeError = null;
        await replacement.mutate(() => replacement.gateway.captureText('must not start while uncertain'))
          .catch((e) => { writeError = e; });
        check('G02-P7 a replacement instance refuses canonical writes while uncertain',
          writeError !== null && spawned === 0);
        await replacement.app.workspace._ready();
        await replacement.nav.openDiagnostics();
        const diagnostics = replacement.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
        const diagnosticsText = diagnostics.contentEl.allText();
        check('G02-P7 Diagnostics reports the unverified publication truthfully',
          diagnosticsText.includes('could not verify the recovery authority')
          && diagnosticsText.includes('durability-unconfirmed')
          && diagnostics.contentEl.getAttribute('data-los-recovery-write-uncertain') === 'durability-unconfirmed');
        replacement.onunload();

        // An EIO on one fsync is transient; the restarted process sees a
        // healthy filesystem holding the bytes the crash left behind.
        faults.dispose();
        await simulateApplicationRestart();
        const restarted = await vault.boot();
        check('G02-P6 a new process clears the latch by re-reading the file, not by starting a plugin',
          restarted.recoveryWriteUncertainty() === null
          && restarted.recoveryBlocked === true
          && restarted.archivedRecovery().length === 1);
        await restarted.archiveStaleRecovery();
        check('G02-P1 resumed archival deduplicates the published row and clears the slot',
          restarted.settings.gatewayRecovery === null
          && restarted.archivedRecovery().length === 1
          && vault.document().gatewayRecovery === null
          && vault.document().gatewayRecoveryArchive.length === 1);
        restarted.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P2: phase 1 is durable; the phase-2 rename lands and its fsync fails.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({ dirSyncAfterDataRenames: 2 });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        const published = vault.document();
        check('G02-P2 phase-2 rename followed by directory sync failure latches durability uncertainty',
          error !== null && error.published === true
          && plugin.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed');
        check('G02-P2 the cleared slot and archive row are published but not authorized in memory',
          published.gatewayRecovery === null
          && published.gatewayRecoveryArchive.length === 1
          && plugin.gatewayRecoveryState().kind === 'restore-blocked'
          && plugin.recoveryBlocked === true);
        plugin.onunload();
        faults.dispose();
        await simulateApplicationRestart();
        const restarted = await vault.boot();
        check('G02-P2 a new process reads the published clearance without duplicating the archive',
          restarted.recoveryWriteUncertainty() === null
          && restarted.gatewayRecoveryState().kind === 'clear'
          && restarted.archivedRecovery().length === 1
          && restarted.recoveryBlocked === false);
        restarted.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P3a: publication succeeds, then the archive authority is gone.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({
        tamperOnDataRead: 2,
        tamper: (text) => {
          const doc = JSON.parse(text);
          doc.gatewayRecoveryArchive = [];
          return JSON.stringify(doc, null, 2);
        },
      });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        const uncertainty = plugin.recoveryWriteUncertainty();
        check('G02-P3 publication whose archive authority is missing latches semantic uncertainty',
          error !== null && error.published === true
          && uncertainty?.kind === 'semantic-verification-failed'
          && /do not authorize/.test(uncertainty.message)
          && plugin.recoveryBlocked === true);
        check('G02-P3 an unauthorized archive never leaves the active slot cleared',
          plugin.gatewayRecoveryState().kind === 'restore-blocked'
          && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
          && plugin.archivedRecovery().length === 0);
        plugin.onunload();
        faults.dispose();
        await simulateApplicationRestart();
        const restarted = await vault.boot();
        check('G02-P3 the restarted process sees the same blocked evidence and holds no archive claim',
          restarted.gatewayRecoveryState().kind === 'restore-blocked'
          && restarted.archivedRecovery().length === 0
          && restarted.recoveryWriteUncertainty() === null);
        await restarted.archiveStaleRecovery();
        check('G02-P3 the restarted process can archive once the bytes authorize it',
          restarted.settings.gatewayRecovery === null
          && vault.document().gatewayRecoveryArchive.length === 1);
        restarted.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P3b: publication succeeds, authority is intact, but the document differs.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({
        tamperOnDataRead: 2,
        tamper: (text) => {
          const doc = JSON.parse(text);
          doc.uiDrafts.inbox.text = 'a different document entirely';
          return JSON.stringify(doc, null, 2);
        },
      });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        const uncertainty = plugin.recoveryWriteUncertainty();
        check('G02-P3 bytes that are not the intended document latch semantic uncertainty',
          error !== null && error.published === true
          && uncertainty?.kind === 'semantic-verification-failed'
          && /do not match the intended settings document/.test(uncertainty.message));
        check('G02-P3 the failed transition is not authorized in memory',
          plugin.gatewayRecoveryState().kind === 'restore-blocked'
          && plugin.settings.gatewayRecovery?.restore_blocked === 'stale');
        plugin.onunload();
        faults.dispose();
        await simulateApplicationRestart();
        const restarted = await vault.boot();
        check('G02-P3 the restarted process resumes from the bytes on disk, not from memory',
          restarted.gatewayRecoveryState().kind === 'restore-blocked'
          && restarted.archivedRecovery().length === 1);
        await restarted.archiveStaleRecovery();
        check('G02-P3 the interrupted archival completes exactly once',
          vault.document().gatewayRecovery === null
          && vault.document().gatewayRecoveryArchive.length === 1);
        restarted.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P3c (F7.4): Phase 1 succeeds and is durable; Phase 2 physically
    // publishes clearance via real rename(2), then Phase-2 semantic verification
    // fails against a tampered persisted document (`different-persisted-document`)
    // that dropped the archive row while leaving `gatewayRecovery: null`.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({
        tamperOnDataRead: 5, // reads 1..3 = Phase 1; read 4 = Phase-2 replace verifyRead; read 5 = Phase-2 semantic check
        tamper: (text) => {
          const doc = JSON.parse(text);
          doc.gatewayRecovery = null;
          doc.gatewayRecoveryArchive = [];
          return JSON.stringify(doc, null, 2);
        },
      });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        const forensicDigest = vault.digest();
        const uncertainty = plugin.recoveryWriteUncertainty();
        check('G02-P3c Phase 1 published archive and Phase 2 physically published clearance before failing verification',
          faults.published.length === 2
          && faults.published[0]?.gatewayRecovery?.restore_blocked === 'stale'
          && faults.published[0]?.gatewayRecoveryArchive?.length === 1
          && faults.published[1]?.gatewayRecovery === null
          && faults.published[1]?.gatewayRecoveryArchive?.length === 1);
        check('G02-P3c Phase-2 semantic mismatch does not advance verifiedRecovery to clearance and latches uncertainty',
          error !== null
          && error.published === true
          && error.outcome === 'different-persisted-document'
          && uncertainty?.kind === 'semantic-verification-failed'
          && plugin.settingsCoordinator?.verifiedRecovery?.gatewayRecovery?.restore_blocked === 'stale'
          && plugin.settingsCoordinator?.verifiedRecovery?.gatewayRecoveryArchive?.length === 1
          && plugin.gatewayRecoveryState().kind === 'restore-blocked'
          && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
          && plugin.recovery.unresolved === true
          && plugin.recoveryBlocked === true);

        let writeBlocked = null;
        await plugin.mutate(() => plugin.gateway.captureText('blocked during Phase-2 uncertainty'))
          .catch((e) => { writeBlocked = e; });
        plugin.setInboxDraft('', 'autosave during Phase-2 semantic uncertainty');
        await new Promise((resolve) => setTimeout(resolve, 320));
        plugin.onunload();
        faults.dispose();
        check('G02-P3c autosave, canonical writes, and unload cannot overwrite forensic bytes after Phase-2 semantic failure',
          writeBlocked?.gatewayCode === 'RECOVERY_REQUIRED'
          && vault.digest() === forensicDigest);

        // Same-process replacement plugin instance inherits uncertainty even though
        // the tampered disk bytes have `gatewayRecovery: null, gatewayRecoveryArchive: []`.
        const replacement = await vault.boot();
        await replacement.app.workspace._ready();
        await replacement.nav.openDiagnostics();
        const diagView = replacement.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
        let replacementWriteErr = null;
        await replacement.mutate(() => replacement.gateway.captureText('blocked in replacement'))
          .catch((e) => { replacementWriteErr = e; });
        const replacementSave = await replacement.persistSettingsWithOutcome('best-effort');
        replacement.onunload();
        check('G02-P3c replacement instance inherits Phase-2 uncertainty, blocks writes, and Diagnostics omits clear copy',
          replacement.recoveryStartupFault() === null
          && replacement.recoveryWriteUncertainty()?.kind === 'semantic-verification-failed'
          && replacement.recovery.unresolved === true
          && replacement.recoveryBlocked === true
          && replacementWriteErr?.gatewayCode === 'RECOVERY_REQUIRED'
          && replacementSave === 'refused-uncertain'
          && diagView.contentEl.getAttribute('data-los-recovery-write-uncertain') === 'semantic-verification-failed'
          && !diagView.contentEl.allText().includes('No unresolved Gateway write.')
          && vault.digest() === forensicDigest);

        // Full process restart strictly validates actual persisted bytes on disk:
        // corrupting the archive beside a null slot fails closed on startup.
        vault.writeDocument({ ...vault.document(), gatewayRecoveryArchive: [{ bogus: true }] });
        const corruptDigest = vault.digest();
        await simulateApplicationRestart();
        const restarted = await vault.boot();
        let restartedWriteErr = null;
        await restarted.mutate(() => restarted.gateway.captureText('blocked on corrupt restart'))
          .catch((e) => { restartedWriteErr = e; });
        restarted.onunload();
        check('G02-P3c restart strictly validates persisted forensic state and fails closed on corrupt archive',
          restarted.recoveryWriteUncertainty() === null
          && restarted.recoveryStartupFault()?.kind === 'archive-corrupt'
          && restarted.gatewayRecoveryState().kind === 'archive-corrupt'
          && restarted.recoveryBlocked === true
          && restartedWriteErr?.gatewayCode === 'RECOVERY_REQUIRED'
          && vault.digest() === corruptDigest);
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P3d (F7.4): Phase 1 succeeds and is durable; Phase 2 physically
    // publishes valid clearance, then post-publication readback throws EIO
    // (`unreadable-or-unverified`): must not report optimistic clear state or
    // advance verifiedRecovery, and a clean restart validates actual persisted bytes.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({ failDataReadAt: 5 });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        const publishedDigest = vault.digest();
        check('G02-P3d Phase-2 unreadable verification keeps status blocked without advancing verifiedRecovery',
          faults.published.length === 2
          && faults.published[1]?.gatewayRecovery === null
          && error !== null
          && error.published === true
          && error.outcome === 'unreadable-or-unverified'
          && plugin.recoveryWriteUncertainty()?.kind === 'semantic-verification-failed'
          && plugin.settingsCoordinator?.verifiedRecovery?.gatewayRecovery?.restore_blocked === 'stale'
          && plugin.settings.gatewayRecovery === null
          && plugin.gatewayRecoveryState().kind === 'restore-blocked'
          && plugin.recovery.unresolved === true
          && plugin.recoveryBlocked === true);
        plugin.onunload();
        faults.dispose();
        check('G02-P3d unload under unreadable Phase-2 uncertainty leaves published bytes untouched',
          vault.digest() === publishedDigest);

        await simulateApplicationRestart();
        const restarted = await vault.boot();
        check('G02-P3d clean restart strictly re-verifies persisted Phase-2 clearance and archive integrity',
          restarted.recoveryStartupFault() === null
          && restarted.recoveryWriteUncertainty() === null
          && restarted.gatewayRecoveryState().kind === 'clear'
          && restarted.archivedRecovery().length === 1
          && restarted.recoveryBlocked === false);
        restarted.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P4 / P8: a stale queued snapshot between the phases, and after the clear.
    {
      const vault = realVault(blockedSettings(prepared));
      try {
        const plugin = await vault.boot();
        const staleSnapshot = clone(plugin.settings);
        staleSnapshot.uiDrafts.inbox = { title: '', text: 'typed while archiving' };
        let queued = null;
        const faults = installFaults({
          onDataReadAt: 1,
          onDataRead: () => {
            queued = plugin.enqueueSettingsSaveWithOutcome(staleSnapshot, {
              mode: 'best-effort',
              requireOwner: false,
            });
          },
        });
        try {
          faults.arm();
          await plugin.archiveStaleRecovery();
          const outcome = await queued;
          const finalDocument = vault.document();
          const queuedDocument = faults.published[1];
          check('G02-P4 a queued preference save cannot overwrite verified archive evidence',
            outcome === 'persisted'
            && queuedDocument?.gatewayRecovery?.restore_blocked === 'stale'
            && queuedDocument.gatewayRecoveryArchive.length === 1
            && finalDocument.gatewayRecovery === null
            && finalDocument.gatewayRecoveryArchive.length === 1);
        } finally {
          faults.dispose();
        }

        const clearedSnapshot = clone(staleSnapshot);
        clearedSnapshot.uiDrafts.inbox = { title: '', text: 'typed after the clear' };
        const afterClear = await plugin.enqueueSettingsSaveWithOutcome(clearedSnapshot, {
          mode: 'best-effort',
          requireOwner: false,
        });
        check('G02-P8 an older queued snapshot cannot resurrect a cleared request',
          afterClear === 'persisted'
          && vault.document().gatewayRecovery === null
          && vault.document().gatewayRecoveryArchive.length === 1
          && vault.document().uiDrafts.inbox.text === 'typed after the clear');
        plugin.onunload();
      } finally {
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P5: a real debounced draft autosave cannot unblock canonical writes.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({ dirSyncAfterDataRenames: 1 });
      try {
        const plugin = await vault.boot();
        faults.arm();
        await plugin.archiveStaleRecovery().catch(() => undefined);
        const preserved = vault.digest();
        plugin.setInboxDraft('', 'autosaved while uncertain');
        await new Promise((resolve) => setTimeout(resolve, 320));
        check('G02-P5 a draft autosave cannot write while the publication is unverified',
          vault.digest() === preserved
          && plugin.recoveryWriteUncertainty() !== null);
        check('G02-P5 a draft autosave cannot unblock canonical writes',
          plugin.recoveryBlocked === true
          && plugin.gatewayRecoveryState().kind === 'restore-blocked');
        plugin.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P9: the failure happens before rename(2), so the previous file stands.
    {
      const vault = realVault(blockedSettings(prepared));
      const faults = installFaults({ failRenameAt: 1 });
      try {
        const plugin = await vault.boot();
        const before = vault.digest();
        faults.arm();
        let error = null;
        await plugin.archiveStaleRecovery().catch((e) => { error = e; });
        check('G02-P9 a pre-publication failure rolls back without latching uncertainty',
          error !== null && error.published !== true
          && plugin.recoveryWriteUncertainty() === null
          && plugin.settings.gatewayRecovery?.restore_blocked === 'stale'
          && plugin.archivedRecovery().length === 0);
        check('G02-P9 a pre-publication failure leaves the previous file byte-identical',
          vault.digest() === before);
        faults.dispose();
        await plugin.archiveStaleRecovery();
        check('G02-P9 the transition succeeds when the filesystem does',
          plugin.settings.gatewayRecovery === null
          && vault.document().gatewayRecovery === null
          && vault.document().gatewayRecoveryArchive.length === 1);
        plugin.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P10: settlement publishes the cleared record and its owned draft together.
    {
      const confirmed = {
        ...clone(prepared),
        phase: 'confirmed',
        confirmation: gatewayConfirmation(JSON.parse(envelopeJson)),
      };
      const vault = realVault({
        uiDrafts: {
          inbox: { title: 'Recovered', text: 'a thought worth recovering' },
          garden: { title: '', text: 'an unrelated draft that must survive' },
        },
        gatewayRecovery: confirmed,
        gatewayRecoveryArchive: [],
      });
      try {
        const plugin = await vault.boot({
          runLosFactory: (instance) => (args, callback, stdin) => {
            if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: instance.store.snapshotId }), '');
            if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
            if (answerProjectionObservation(instance, args, callback)) return;
            if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
            const request = JSON.parse(stdin);
            return callback(null, JSON.stringify({ ...gatewayConfirmation(request), replayed: true }), '');
          },
        });
        await waitFor(() => plugin.gatewayRecoveryState().kind === 'clear' && !plugin.gateway.isBusy);
        const published = vault.document();
        check('G02-P10 confirmed settlement clears the record and its owned draft in one published file',
          published.gatewayRecovery === null
          && published.uiDrafts.inbox.text === ''
          && published.uiDrafts.garden.text === 'an unrelated draft that must survive'
          && plugin.recoveryWriteUncertainty() === null);
        check('G02-P10 settlement leaves no temporary or backup file behind',
          fs.readdirSync(path.dirname(vault.dataPath)).join('|') === 'data.json');
        plugin.onunload();
      } finally {
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P11: an AI prepare intent is durable before anything runs, and its
    // failure to become durable blocks execution rather than authorizing it.
    {
      const aiPrepareRecord = {
        schema_version: 3, kind: 'ai-prepare', phase: 'prepared',
        request_id: 'ai-request-20261210-000001-aa11bb22', action_id: 'garden.shelve',
        target_kind: 'garden-note', target_id: 'garden-note-fixture-soft-knn',
        provider: 'manual-bundle', expected_snapshot: FIXTURE_SNAPSHOT,
        created_at: '2026-12-10T00:00:00.000Z', last_error: null,
      };
      const vault = realVault({ uiDrafts: { inbox: { title: '', text: '' } }, gatewayRecovery: null, gatewayRecoveryArchive: [] });
      const faults = installFaults({ dirSyncAfterDataRenames: 1 });
      try {
        const plugin = await vault.boot();
        faults.arm();
        let error = null;
        await plugin.recovery.beginAiPrepare(clone(aiPrepareRecord)).catch((e) => { error = e; });
        const published = vault.document();
        check('G02-P11 an AI prepare intent is written before execution and latches when not durable',
          error !== null && error.published === true
          && plugin.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed');
        check('G02-P11 the prepare intent is the published evidence that blocks execution',
          published.gatewayRecovery?.kind === 'ai-prepare'
          && published.gatewayRecovery.request_id === aiPrepareRecord.request_id
          && plugin.gatewayRecoveryState().kind === 'ai-prepare'
          && plugin.recoveryBlocked === true);
        plugin.onunload();
        faults.dispose();
        await simulateApplicationRestart();
        const restarted = await vault.boot();
        check('G02-P11 a new process treats the unverified intent as an unresolved prepare',
          restarted.recoveryWriteUncertainty() === null
          && restarted.gatewayRecoveryState().kind === 'ai-prepare'
          && restarted.recoveryBlocked === true);
        restarted.onunload();

        // The same intent, cleared through a verified save, leaves nothing behind.
        const clean = await vault.boot();
        await clean.recovery.clearAiPrepare(clone(aiPrepareRecord));
        check('G02-P11 a verified clear removes the prepare intent from disk',
          vault.document().gatewayRecovery === null
          && clean.gatewayRecoveryState().kind === 'clear'
          && clean.recoveryWriteUncertainty() === null);
        clean.onunload();
      } finally {
        faults.dispose();
        await simulateApplicationRestart();
        vault.dispose();
      }
    }

    // G02-P12: no desktop filesystem means refusal, not a weaker write and not a latch.
    {
      const app = makeApp(FIXTURE);
      app.vault.adapter.getBasePath = () => '';
      let weakWrites = 0;
      app.vault.adapter.write = async () => { weakWrites += 1; };
      const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: '.obsidian/plugins/learningos-ui' });
      plugin.writeSettingsAtomically = null;
      plugin.loadData = async () => blockedSettings(prepared);
      plugin.runLos = staleRunLos(plugin);
      app._plugin = plugin;
      await plugin.onload();
      let error = null;
      await plugin.archiveStaleRecovery().catch((e) => { error = e; });
      check('G02-P12 an unavailable durable destination refuses safely without latching uncertainty',
        error !== null && error.published !== true
        && weakWrites === 0
        && plugin.recoveryWriteUncertainty() === null
        && plugin.gatewayRecoveryState().kind === 'restore-blocked'
        && plugin.recoveryBlocked === true);
      plugin.onunload();
      await simulateApplicationRestart();
    }
  }

    // ---------------------------------------------------------------------
    // G01 — strict startup and archive integrity (P6)
    //
    // Startup reads the bytes, not `loadData`: a file that is not strict JSON,
    // or an archive row that cannot re-derive its own identity, must block
    // every writer instead of starting from a silently normalized clear state.
    // ---------------------------------------------------------------------
    heading('G01 strict startup and archive integrity (P6)');

    const archiveEnvelope = JSON.parse(envelopeJson);
    const archiveDigest = 'sha256:' + require('node:crypto').createHash('sha256')
      .update(JSON.stringify(prepared)).digest('hex');
    const archiveRow = {
      schema_version: 1,
      archive_id: `archive-${archiveDigest.slice('sha256:'.length, 'sha256:'.length + 16)}`,
      archived_at: '2026-12-10T00:00:00.000Z',
      classification: 'stale',
      status: 'abandoned-not-replayed',
      capability: archiveEnvelope.capability,
      request_id: archiveEnvelope.request_id,
      idempotency_key: archiveEnvelope.idempotency_key,
      created_at: prepared.created_at,
      reason: 'Reviewed stale.',
      evidence_sha256: archiveDigest,
      evidence: clone(prepared),
    };
    const startupDocument = (archive) => JSON.stringify({
      uiDesign: '__base_views__',
      uiDrafts: { inbox: { title: '', text: '' }, garden: { title: '', text: '' } },
      gatewayRecovery: null,
      gatewayRecoveryArchive: archive,
    }, null, 2);
    const liveEnvelopes = [];
    const confirmRunLos = (plugin) => (args, callback, stdin) => {
      if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: plugin.store.snapshotId }), '');
      if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
      if (answerProjectionObservation(plugin, args, callback)) return;
      if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
      const envelope = JSON.parse(stdin);
      liveEnvelopes.push(envelope);
      return callback(null, JSON.stringify(gatewayConfirmation(envelope)), '');
    };
    const startupBoot = async (rawText) => {
      const app = makeApp(FIXTURE);
      const root = app.vault.adapter.getBasePath();
      const dir = '.obsidian/plugins/learningos-ui';
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      const dataPath = path.join(root, dir, 'data.json');
      // A previous app in this process may still have a save queued; let it
      // land before writing this startup's bytes, or it overwrites them.
      const prior = globalThis.__learningosUiSettingsCoordinators?.get(root);
      if (prior) await prior.tail.catch(() => undefined);
      // Each startup witness is a new process: a fault latched by the previous
      // boot must not survive into this one.
      await simulateApplicationRestart();
      if (rawText !== null) fs.writeFileSync(dataPath, rawText, 'utf8');
      const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir });
      plugin.writeSettingsAtomically = null;
      plugin.runLos = confirmRunLos(plugin);
      app._plugin = plugin;
      await plugin.onload();
      return {
        app,
        plugin,
        dataPath,
        read: () => fs.readFileSync(dataPath, 'utf8'),
        digest: () => require('node:crypto').createHash('sha256').update(fs.readFileSync(dataPath)).digest('hex'),
      };
    };

    // G01-S1 / G01-S11: a fully verified archive beside a null slot starts
    // legitimately, stays non-executable history, and never reaches a consumer.
    {
      const vault = await startupBoot(startupDocument([archiveRow]));
      check('G01-S1 a valid archive and null active slot start legitimately', 
        vault.plugin.gatewayRecoveryState().kind === 'clear'
        && vault.plugin.archivedRecovery().length === 1
        && vault.plugin.archivedRecovery()[0].archive_id === archiveRow.archive_id
        && vault.plugin.recoveryStartupFault() === null
        && vault.plugin.recoveryBlocked === false);
      check('G01-S11 archived evidence cannot enter executable recovery consumers',
        vault.plugin.recovery.replayable() === null
        && vault.plugin.recovery.state.kind === 'clear');
      liveEnvelopes.length = 0;
      await vault.plugin.mutate(() => vault.plugin.gateway.captureText('a new thought after archival'));
      check('G01-S11 a later write is new, never a replay of archived evidence',
        liveEnvelopes.length === 1
        && liveEnvelopes[0].request_id !== archiveRow.request_id);
      vault.plugin.onunload();
    }

    // G01-S2 / G01-S8 / G01-S10: a malformed archive blocks, reports, and
    // leaves the file byte-identical through autosave and unload.
    {
      const vault = await startupBoot(startupDocument([{ bogus: true }]));
      check('G01-S2 a malformed archive beside a null slot blocks startup',
        vault.plugin.gatewayRecoveryState().kind === 'archive-corrupt'
        && vault.plugin.recoveryStartupFault()?.kind === 'archive-corrupt'
        && vault.plugin.recoveryBlocked === true
        && vault.plugin.recoveryStartupFault().message.includes('malformed archive entry'));
      let refused = null;
      await vault.plugin.mutate(() => vault.plugin.gateway.captureText('must not start'))
        .catch((error) => { refused = error; });
      check('G01-S2 canonical writes refuse while the archive is corrupt',
        refused?.gatewayCode === 'RECOVERY_REQUIRED');
      await vault.app.workspace._ready();
      await vault.plugin.nav.openDiagnostics();
      const diagnostics = vault.app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
      check('G01-S10 Diagnostics reports the startup fault truthfully',
        diagnostics.contentEl.getAttribute('data-los-recovery-startup-fault') === 'archive-corrupt'
        && diagnostics.contentEl.allText().includes('could not verify the plugin settings'));
      const before = vault.digest();
      const outcome = await vault.plugin.persistSettingsWithOutcome('best-effort');
      check('G01-S8 an autosave under a startup fault is refused', outcome === 'refused-integrity');
      vault.plugin.onunload();
      check('G01-S8 unload cannot overwrite corrupt bytes', vault.digest() === before);
    }

    // G01-S3 / G01-S4: the file itself must be strict JSON. Duplicate keys and
    // non-finite numbers are invisible to a lenient parse and corrupt under it.
    for (const { label, raw } of [
      {
        label: 'G01-S3 duplicate raw JSON keys block startup',
        raw: '{"uiDesign":"__base_views__","gatewayRecovery":null,"gatewayRecoveryArchive":[],'
          + '"uiDrafts":{"inbox":{"title":"","text":""},"inbox":{"title":"","text":"dup"}}}',
      },
      {
        label: 'G01-S4 non-finite raw JSON numbers block startup',
        raw: '{"uiDesign":"__base_views__","gatewayRecovery":null,"gatewayRecoveryArchive":[],"someNumber":NaN}',
      },
    ]) {
      const vault = await startupBoot(raw);
      const before = vault.digest();
      check(label,
        vault.plugin.recoveryStartupFault()?.kind === 'malformed-settings'
        && vault.plugin.recoveryBlocked === true);
      await vault.plugin.persistSettingsWithOutcome('best-effort');
      vault.plugin.onunload();
      check(`${label.split(' ')[0]} the corrupt bytes survive autosave and unload unchanged`,
        vault.digest() === before);
    }

    // G01-S5 / G01-S6 / G01-S7: every archive row re-derives its digest,
    // archive identity and request identity; duplicates refuse.
    for (const { label, archive, reason } of [
      {
        label: 'G01-S5 a corrupt archive digest blocks startup',
        archive: [{ ...archiveRow, evidence_sha256: `sha256:${'0'.repeat(64)}` }],
        reason: /digest of its evidence/,
      },
      {
        label: 'G01-S6 an archive request identity mismatch blocks startup',
        archive: [{ ...archiveRow, request_id: 'req-spoofed' }],
        reason: /request identity/,
      },
      {
        label: 'G01-S7 a duplicate archive identity blocks startup',
        archive: [archiveRow, { ...archiveRow }],
        reason: /duplicate archive_id/,
      },
    ]) {
      const vault = await startupBoot(startupDocument(archive));
      check(label,
        vault.plugin.recoveryStartupFault()?.kind === 'archive-corrupt'
        && reason.test(vault.plugin.recoveryStartupFault().message)
        && vault.plugin.recoveryBlocked === true);
      vault.plugin.onunload();
    }

    // G01-S9: a valid file is re-read and re-synced on restart; the fault does
    // not exist because nothing failed.
    {
      const vault = await startupBoot(startupDocument([archiveRow]));
      vault.plugin.onunload();
      await simulateApplicationRestart();
      const restarted = await startupBoot(vault.read());
      check('G01-S9 valid durable revalidation permits restart',
        restarted.plugin.recoveryStartupFault() === null
        && restarted.plugin.gatewayRecoveryState().kind === 'clear'
        && restarted.plugin.archivedRecovery().length === 1
        && restarted.plugin.recoveryBlocked === false);
      restarted.plugin.onunload();
    }

    // Non-desktop fallback: recovery/archive state is never written with the
    // weaker adapter path, even when only the archive carries authority.
    {
      const app = makeApp(FIXTURE);
      app.vault.adapter.getBasePath = () => '';
      const plugin = new LearningOSUI(app, {
        id: 'learningos-ui', version: 'test', dir: '.obsidian/plugins/learningos-ui',
      });
      plugin.writeSettingsAtomically = null;
      plugin._data = { uiDesign: '__base_views__', gatewayRecoveryArchive: [] };
      app._plugin = plugin;
      await plugin.onload();
      plugin.settingsCoordinator.verifiedRecovery = {
        version: 1, gatewayRecovery: null, gatewayRecoveryArchive: [{ schema_version: 1 }],
      };
      let error = null;
      await plugin.persistSettings('best-effort').catch((e) => { error = e; });
      check('a non-desktop port refuses to write archive authority non-atomically',
        error !== null && /non-atomically/.test(error.message));
      plugin.onunload();
    }

    // G01-S9 (negative): readability is not durability. A restart that cannot
    // re-sync the file and its directory must block instead of trusting bytes.
    {
      const vault = await startupBoot(startupDocument([archiveRow]));
      vault.plugin.onunload();
      await simulateApplicationRestart();
      const fsPromises = require('node:fs/promises');
      const originalOpen = fsPromises.open;
      fsPromises.open = async (...args) => {
        const handle = await originalOpen(...args);
        const target = String(args[0]);
        const stat = await handle.stat();
        if (stat.isDirectory() && target.endsWith('/.obsidian/plugins/learningos-ui')) {
          return new Proxy(handle, {
            get(object, property) {
              if (property === 'sync') {
                return async () => {
                  throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
                };
              }
              const value = Reflect.get(object, property);
              return typeof value === 'function' ? value.bind(object) : value;
            },
          });
        }
        return handle;
      };
      try {
        const undurable = await startupBoot(vault.read());
        check('G01-S9 a restart that cannot re-sync the settings bytes blocks',
          undurable.plugin.recoveryStartupFault()?.kind === 'durability-unconfirmed'
          && undurable.plugin.recoveryBlocked === true);
        undurable.plugin.onunload();
      } finally {
        fsPromises.open = originalOpen;
      }
    }

    // G01-S12: legacy/migration documents without recovery fields stay valid.
    {
      const vault = await startupBoot('{"uiDesign":"__base_views__","pinHome":false}');
      check('G01-S12 a legacy document without recovery fields starts clear',
        vault.plugin.recoveryStartupFault() === null
        && vault.plugin.gatewayRecoveryState().kind === 'clear'
        && vault.plugin.archivedRecovery().length === 0
        && vault.plugin.recoveryBlocked === false);
      vault.plugin.onunload();
      const absent = await startupBoot(null);
      check('G01-S12 an absent file remains a valid first install',
        absent.plugin.recoveryStartupFault() === null
        && absent.plugin.gatewayRecoveryState().kind === 'clear');
      absent.plugin.onunload();
    }

    // ---------------------------------------------------------------------
    // F7.5 — restore publication uncertainty and startup ancestor durability
    // ---------------------------------------------------------------------
    heading('F7.5 restore publication uncertainty and startup ancestor durability');

    // F7.5-R1: Exclusive restore publication (`link(2)`) succeeds, then post-link
    // directory synchronization fails: published restored bytes survive autosave,
    // unload, and replacement startup without clearing recovery authority or
    // losing staged evidence, and a full restart re-verifies them cleanly.
    {
      const os = require('node:os');
      const fsPromises = require('node:fs/promises');
      const restoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'los-f75-restore-'));
      const pluginDir = '.obsidian/plugins/learningos-ui';
      const dataRel = `${pluginDir}/data.json`;
      const dataPath = path.join(restoreRoot, dataRel);
      const restoreStagingPath = path.join(restoreRoot, RESTORE_DIR);
      fs.mkdirSync(path.join(restoreRoot, 'generated'), { recursive: true });
      fs.copyFileSync(
        path.join(FIXTURE, 'generated', 'manifest.json'),
        path.join(restoreRoot, 'generated', 'manifest.json'),
      );
      fs.mkdirSync(path.join(restoreRoot, 'system', 'contracts'), { recursive: true });
      fs.writeFileSync(
        path.join(restoreRoot, 'system', 'contracts', 'data-contract.yaml'),
        'contract_version: 70\n',
        'utf8',
      );

      // Build a second distinct prepared request for active recovery so it does
      // not collide with `archiveRow.request_id`.
      const secondEnv = {
        ...clone(archiveEnvelope),
        request_id: `${archiveEnvelope.request_id}-restored-2`,
        idempotency_key: `${archiveEnvelope.idempotency_key}-restored-2`,
      };
      const secondPrepared = {
        ...clone(prepared),
        created_at: '2026-12-10T01:15:00.000Z',
        envelope_json: JSON.stringify(secondEnv),
      };
      const stagedDoc = {
        uiDesign: '__base_views__',
        uiDrafts: {
          inbox: { title: 'Restored', text: 'staged draft worth preserving' },
          garden: { title: '', text: '' },
        },
        gatewayRecovery: secondPrepared,
        gatewayRecoveryArchive: [archiveRow],
      };
      const stagedSource = JSON.stringify(stagedDoc, null, 2);
      const stagedManifest = fullBackupManifest(dataRel, stagedSource);
      fs.mkdirSync(restoreStagingPath, { recursive: true });
      fs.writeFileSync(path.join(restoreStagingPath, 'data.json'), stagedSource, 'utf8');
      fs.writeFileSync(path.join(restoreStagingPath, 'manifest.json'), stagedManifest, 'utf8');

      let liveExecutions = 0;
      let replayOnlyQueries = 0;
      const bootRealRestore = async () => {
        const app = makeApp(FIXTURE);
        app.vault.adapter.getBasePath = () => restoreRoot;
        app.vault.adapter.exists = async (rel) => fs.existsSync(path.join(restoreRoot, rel));
        app.vault.adapter.read = async (rel) => fs.readFileSync(path.join(restoreRoot, rel), 'utf8');
        const plugin = new LearningOSUI(app, { id: 'learningos-ui', version: 'test', dir: pluginDir });
        plugin.writeSettingsAtomically = null;
        plugin.createExclusivePluginState = null;
        plugin.loadData = async () => (
          fs.existsSync(dataPath) ? JSON.parse(fs.readFileSync(dataPath, 'utf8')) : null
        );
        app._plugin = plugin;
        plugin.runLos = (args, callback, stdin) => {
          if (args[0] === 'bootstrap') {
            return callback(null, JSON.stringify({ snapshot_id: plugin.store.snapshotId }), '');
          }
          if (args[0] === 'health-report') {
            return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
          }
          if (answerProjectionObservation(plugin, args, callback)) return;
          if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
          const req = JSON.parse(stdin);
          if (args.includes('--replay-only')) {
            replayOnlyQueries += 1;
            const miss = gatewayRefusal(req, 'UNCONFIRMED', 'guards stale');
            miss.error.details = { receipt_absent: true, guards_current: false };
            return callback(Object.assign(new Error('stale'), { code: 2 }), JSON.stringify(miss), '');
          }
          liveExecutions += 1;
          return callback(null, JSON.stringify(gatewayConfirmation(req)), '');
        };
        return plugin;
      };

      const originalOpen = fsPromises.open;
      let postLinkSyncFailed = false;
      await simulateApplicationRestart();
      fsPromises.open = async (...args) => {
        const handle = await originalOpen(...args);
        const target = String(args[0]);
        const stat = await handle.stat();
        // Fail directory sync strictly AFTER `link(temp, dataPath)` has published `data.json`!
        if (
          !postLinkSyncFailed
          && stat.isDirectory()
          && target.endsWith('/.obsidian/plugins/learningos-ui')
          && fs.existsSync(dataPath)
        ) {
          postLinkSyncFailed = true;
          return new Proxy(handle, {
            get(object, property) {
              if (property === 'sync') {
                return async () => {
                  throw Object.assign(new Error('EIO: post-link restore dir fsync failed'), { code: 'EIO' });
                };
              }
              const value = Reflect.get(object, property);
              return typeof value === 'function' ? value.bind(object) : value;
            },
          });
        }
        return handle;
      };

      try {
        check('F7.5-R1 precondition: no active settings file exists before restore',
          fs.existsSync(dataPath) === false);
        const first = await bootRealRestore();
        let startupErr = null;
        await first.onload().catch((e) => { startupErr = e; });
        fsPromises.open = originalOpen;

        const restoredBytes = fs.readFileSync(dataPath, 'utf8');
        const restoredParsed = JSON.parse(restoredBytes);
        const restoredDigest = require('node:crypto').createHash('sha256').update(restoredBytes).digest('hex');

        check('F7.5-R1 post-link fsync failure fails startup, publishes restored bytes, and latches uncertainty',
          postLinkSyncFailed === true
          && startupErr !== null
          && startupErr.published === true
          && restoredParsed.gatewayRecovery?.restore_blocked === 'stale'
          && restoredParsed.gatewayRecoveryArchive?.length === 1
          && restoredParsed.uiDrafts?.inbox?.text === 'staged draft worth preserving'
          && first.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed'
          && first.recovery.unresolved === true
          && first.recoveryBlocked === true
          && liveExecutions === 0
          && replayOnlyQueries === 1);

        // Autosave and unload on the failed startup instance must not overwrite published bytes with defaults.
        first.setInboxDraft('', 'autosave after failed restore sync');
        await new Promise((resolve) => setTimeout(resolve, 320));
        first.onunload();
        const afterUnloadDigest = require('node:crypto').createHash('sha256')
          .update(fs.readFileSync(dataPath)).digest('hex');
        check('F7.5-R1 failed-restore autosave and unload preserve published restored bytes and staged evidence',
          afterUnloadDigest === restoredDigest
          && fs.readFileSync(path.join(restoreStagingPath, 'data.json'), 'utf8') === stagedSource
          && fs.readFileSync(path.join(restoreStagingPath, 'manifest.json'), 'utf8') === stagedManifest);

        // Same-process replacement plugin instance inherits uncertainty and blocks all execution.
        const replacement = await bootRealRestore();
        await replacement.onload();
        let mutateErr = null;
        await replacement.mutate(() => replacement.gateway.captureText('blocked mutate'))
          .catch((e) => { mutateErr = e; });
        let directErr = null;
        await Promise.resolve()
          .then(() => replacement.gateway.captureText('blocked direct capability'))
          .catch((e) => { directErr = e; });
        const roCheck = await replacement.gateway.verifyRestoredEnvelope({ record: clone(secondPrepared) });
        const replacementSave = await replacement.persistSettingsWithOutcome('best-effort');
        replacement.onunload();
        const afterReplacementDigest = require('node:crypto').createHash('sha256')
          .update(fs.readFileSync(dataPath)).digest('hex');
        check('F7.5-R1 replacement instance inherits restore uncertainty, permits read-only replay check, and blocks writes',
          replacement.recoveryWriteUncertainty()?.kind === 'durability-unconfirmed'
          && replacement.recoveryBlocked === true
          && mutateErr?.gatewayCode === 'RECOVERY_REQUIRED'
          && directErr?.gatewayCode === 'RECOVERY_REQUIRED'
          && roCheck.verdict === 'stale'
          && liveExecutions === 0
          && replacementSave === 'refused-uncertain'
          && afterReplacementDigest === restoredDigest);

        // Full process restart re-syncs ancestor chain + file and adopts restored recovery truthfully.
        await simulateApplicationRestart();
        const restarted = await bootRealRestore();
        await restarted.onload();
        check('F7.5-R1 clean process restart validates restored state and keeps stale block until archived',
          restarted.recoveryStartupFault() === null
          && restarted.recoveryWriteUncertainty() === null
          && restarted.gatewayRecoveryState().kind === 'restore-blocked'
          && restarted.archivedRecovery().length === 1
          && restarted.recoveryBlocked === true
          && liveExecutions === 0);
        await restarted.archiveStaleRecovery();
        const finalParsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
        check('F7.5-R1 restored stale request archives cleanly after restart revalidation',
          finalParsed.gatewayRecovery === null
          && finalParsed.gatewayRecoveryArchive.length === 2
          && restarted.recoveryBlocked === false);
        restarted.onunload();
      } finally {
        fsPromises.open = originalOpen;
        await simulateApplicationRestart();
        fs.rmSync(restoreRoot, { recursive: true, force: true });
      }
    }

    // F7.5-S1: Startup durability verification synchronizes the full existing
    // top-down ancestor directory chain (`realBase -> .obsidian -> plugins -> learningos-ui`),
    // and an intermediate ancestor sync failure blocks automatic resume, manual retry,
    // and direct Gateway writes while preserving permitted read-only `--replay-only` queries.
    {
      const os = require('node:os');
      const fsPromises = require('node:fs/promises');
      const ancRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'los-f75-ancestor-'));
      const realAncRoot = fs.realpathSync(ancRoot);
      const pluginDir = '.obsidian/plugins/learningos-ui';
      const dataPath = path.join(realAncRoot, pluginDir, 'data.json');
      fs.mkdirSync(path.dirname(dataPath), { recursive: true });
      fs.mkdirSync(path.join(realAncRoot, 'generated'), { recursive: true });
      fs.copyFileSync(
        path.join(FIXTURE, 'generated', 'manifest.json'),
        path.join(realAncRoot, 'generated', 'manifest.json'),
      );
      const preparedStartupDoc = JSON.stringify({
        uiDesign: '__base_views__',
        uiDrafts: { inbox: { title: 'Pending', text: 'a thought worth recovering' }, garden: { title: '', text: '' } },
        gatewayRecovery: clone(prepared),
        gatewayRecoveryArchive: [],
      }, null, 2);

      const originalOpen = fsPromises.open;
      try {
        // 1. Healthy startup synchronizes all 4 directory levels top-down (`realBase`, `.obsidian`, `plugins`, `learningos-ui`).
        await simulateApplicationRestart();
        fs.writeFileSync(dataPath, JSON.stringify({ uiDesign: '__base_views__' }, null, 2), 'utf8');
        const syncedDirs = [];
        fsPromises.open = async (...args) => {
          const handle = await originalOpen(...args);
          const target = String(args[0]);
          const stat = await handle.stat();
          if (stat.isDirectory() && target.startsWith(realAncRoot)) {
            return new Proxy(handle, {
              get(object, property) {
                if (property === 'sync') {
                  return async () => {
                    syncedDirs.push(target);
                    return object.sync();
                  };
                }
                const value = Reflect.get(object, property);
                return typeof value === 'function' ? value.bind(object) : value;
              },
            });
          }
          return handle;
        };
        const app1 = makeApp(FIXTURE);
        app1.vault.adapter.getBasePath = () => realAncRoot;
        const p1 = new LearningOSUI(app1, { id: 'learningos-ui', version: 'test', dir: pluginDir });
        p1.writeSettingsAtomically = null;
        p1.runLos = confirmRunLos(p1);
        app1._plugin = p1;
        await p1.onload();
        fsPromises.open = originalOpen;
        const expectedAncestors = [
          realAncRoot,
          path.join(realAncRoot, '.obsidian'),
          path.join(realAncRoot, '.obsidian', 'plugins'),
          path.join(realAncRoot, '.obsidian', 'plugins', 'learningos-ui'),
        ];
        check('F7.5-S1 startup durability synchronizes the complete top-down ancestor chain',
          p1.recoveryStartupFault() === null
          && expectedAncestors.every((dir, idx) => syncedDirs[idx] === dir));
        p1.onunload();

        // 2. Intermediate ancestor (`.obsidian/plugins`) sync failure with a `prepared` record on disk:
        //    blocks automatic resume, manual retry, and direct Gateway dispatch, while allowing `--replay-only`.
        await simulateApplicationRestart();
        fs.writeFileSync(dataPath, preparedStartupDoc, 'utf8');
        const beforeDigest = require('node:crypto').createHash('sha256')
          .update(fs.readFileSync(dataPath)).digest('hex');
        const intermediateAncestor = path.join(realAncRoot, '.obsidian', 'plugins');
        let liveDispatches = 0;
        let replayOnlyDispatches = 0;
        fsPromises.open = async (...args) => {
          const handle = await originalOpen(...args);
          const target = String(args[0]);
          const stat = await handle.stat();
          if (stat.isDirectory() && target === intermediateAncestor) {
            return new Proxy(handle, {
              get(object, property) {
                if (property === 'sync') {
                  return async () => {
                    throw Object.assign(new Error('EIO: intermediate ancestor fsync failed'), { code: 'EIO' });
                  };
                }
                const value = Reflect.get(object, property);
                return typeof value === 'function' ? value.bind(object) : value;
              },
            });
          }
          return handle;
        };
        const app2 = makeApp(FIXTURE);
        app2.vault.adapter.getBasePath = () => realAncRoot;
        const p2 = new LearningOSUI(app2, { id: 'learningos-ui', version: 'test', dir: pluginDir });
        p2.writeSettingsAtomically = null;
        p2.runLos = (args, callback, stdin) => {
          if (args[0] === 'bootstrap') return callback(null, JSON.stringify({ snapshot_id: p2.store.snapshotId }), '');
          if (args[0] === 'health-report') return callback(null, JSON.stringify(HEALTH_REPORT_FIXTURE), '');
          if (!stdin) return callback(null, JSON.stringify({ ok: true }), '');
          const req = JSON.parse(stdin);
          if (args.includes('--replay-only')) {
            replayOnlyDispatches += 1;
            const miss = gatewayRefusal(req, 'UNCONFIRMED', 'guards current');
            miss.error.details = { receipt_absent: true, guards_current: true };
            return callback(Object.assign(new Error('miss'), { code: 2 }), JSON.stringify(miss), '');
          }
          liveDispatches += 1;
          return callback(null, JSON.stringify(gatewayConfirmation(req)), '');
        };
        app2._plugin = p2;
        await p2.onload();
        fsPromises.open = originalOpen;

        await p2.retryRecoveredWrite();
        let directWriteErr = null;
        await Promise.resolve()
          .then(() => p2.gateway.captureText('direct write must refuse under startup fault'))
          .catch((e) => { directWriteErr = e; });
        const roResult = await p2.gateway.verifyRestoredEnvelope({ record: clone(prepared) });
        p2.onunload();
        const afterDigest = require('node:crypto').createHash('sha256')
          .update(fs.readFileSync(dataPath)).digest('hex');

        check('F7.5-S1 intermediate ancestor sync failure blocks automatic resume, manual retry, and direct Gateway writes while preserving read-only replay checks',
          p2.recoveryStartupFault()?.kind === 'durability-unconfirmed'
          && p2.recoveryBlocked === true
          && liveDispatches === 0
          && directWriteErr?.gatewayCode === 'RECOVERY_REQUIRED'
          && roResult.verdict === 'current'
          && replayOnlyDispatches === 1
          && afterDigest === beforeDigest);
      } finally {
        fsPromises.open = originalOpen;
        await simulateApplicationRestart();
        fs.rmSync(ancRoot, { recursive: true, force: true });
      }
    }

};
