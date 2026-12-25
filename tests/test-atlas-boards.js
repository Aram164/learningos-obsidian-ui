'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createSourceModuleLoader } = require('./source-module-loader');

const root = path.dirname(__dirname);
const load = createSourceModuleLoader(root);
const { mergeBoards, parseBoard, parseSidecar, serializeBoard, sidecarFor, validateCanvasObjectIdentities } =
  load('src/features/atlas/board-merge.ts');
const {
  BoardController, advancedBoardAvailable, sidecarPath,
  settlementJournalPath, settlementEvidencePath,
} = load('src/features/atlas/board-controller.ts');

const template = {
  nodes: [
    { id: 'los-concept-concept-a', type: 'text', text: '**A**', x: 0, y: 0, width: 320, height: 160 },
    { id: 'los-concept-concept-b', type: 'text', text: '**B**', x: 520, y: 0, width: 320, height: 160 },
  ],
  edges: [
    { id: 'los-rel-concept-b--builds-on--concept-a', fromNode: 'los-concept-concept-a',
      toNode: 'los-concept-concept-b', label: 'Strict' },
  ],
};
const managed = [...template.nodes, ...template.edges].map((n) => n.id);

// Dragged geometry survives; template semantics replace text.
{
  const working = structuredClone(template);
  working.nodes[0].x = 999; working.nodes[0].text = 'stale';
  const merged = mergeBoards(managed, working, template);
  assert.equal(merged.ok, true);
  assert.equal(merged.canvas.nodes[0].x, 999);
  assert.equal(merged.canvas.nodes[0].text, '**A**');
  // Redundant refresh is byte-stable.
  const again = mergeBoards(merged.managedIds, merged.canvas, template);
  assert.equal(serializeBoard(again.canvas), serializeBoard(merged.canvas));
}

// Authored objects survive; a retired managed node referenced by an authored
// edge survives as a layout object, then drops once the edge is gone.
{
  const working = structuredClone(template);
  working.nodes.push({ id: 'my-note', type: 'text', text: 'mine', x: 0, y: 400, width: 200, height: 100 });
  working.edges.push({ id: 'my-edge', fromNode: 'my-note', toNode: 'los-concept-concept-b' });
  const next = structuredClone(template);
  next.nodes = next.nodes.filter((n) => n.id !== 'los-concept-concept-b');
  next.edges = [];
  const merged = mergeBoards(managed, working, next);
  assert.equal(merged.ok, true);
  const retired = merged.canvas.nodes.find((n) => n.id === 'los-concept-concept-b');
  assert.equal(retired.losRetired, true);
  const dropped = mergeBoards(merged.managedIds, merged.canvas, next);
  assert.equal(dropped.canvas.nodes.some((n) => n.id === 'los-concept-concept-b'), true);
  const clean = structuredClone(merged.canvas);
  clean.edges = clean.edges.filter((e) => e.id !== 'my-edge');
  const final = mergeBoards(merged.managedIds, clean, next);
  assert.equal(final.canvas.nodes.some((n) => n.id === 'los-concept-concept-b'), false);
}

// Refusals: duplicates, unknown reserved ids, invalid geometry, dangling edges.
{
  const dup = structuredClone(template);
  dup.nodes.push({ ...dup.nodes[0] });
  assert.equal(mergeBoards(managed, dup, template).ok, false);
  const reserved = structuredClone(template);
  reserved.nodes.push({ id: 'los-concept-concept-nope', type: 'text', text: 'x', x: 0, y: 0, width: 10, height: 10 });
  assert.equal(mergeBoards(managed, reserved, template).ok, false);
  const badGeo = structuredClone(template);
  badGeo.nodes[0].width = 0;
  assert.equal(mergeBoards(managed, badGeo, template).ok, false);
  assert.equal(parseBoard('{nope'), null);
  // AT-02: a working reserved id that merely appears in the incoming template
  // is not adopted without historical ownership.
  const unowned = structuredClone(template);
  unowned.nodes.push({ id: 'los-concept-concept-c', type: 'text', text: 'x', x: 0, y: 900, width: 10, height: 10 });
  const withC = structuredClone(template);
  withC.nodes.push({ id: 'los-concept-concept-c', type: 'text', text: 'C', x: 0, y: 900, width: 10, height: 10 });
  assert.equal(mergeBoards(managed, unowned, withC).ok, false);
}

// AT-01: an ungrouped customized card is protected in layout conflicts even
// without historical template geometry; a generated card overlapping it is
// disclosed rather than silently stacked.
{
  const t = {
    nodes: [
      { id: 'los-concept-concept-a', type: 'text', text: 'A', x: 0, y: 0, width: 200, height: 100 },
      { id: 'los-concept-concept-b', type: 'text', text: 'B', x: 600, y: 0, width: 200, height: 100 },
    ],
    edges: [],
  };
  const m = t.nodes.map((n) => n.id);
  const working = structuredClone(t);
  working.nodes[0].x = 350; // user dragged A beside B, ungrouped
  working.nodes[0].y = 0;
  const next = structuredClone(t);
  next.nodes[1].x = 360; // template now places B over the dragged A
  const { extractTemplateGeometry } = load('src/features/atlas/board-merge.ts');
  const merged = mergeBoards(m, working, next, extractTemplateGeometry(t));
  assert.equal(merged.ok, true);
  assert.ok(merged.layoutConflicts.some((c) => c.protectedId === 'los-concept-concept-a'),
    'ungrouped customized card must be disclosed as protected');
}

// R08b: a migrated customized card stays protected in its post-migration
// identity; a generated card moved onto it is disclosed.
{
  const t1 = {
    nodes: [
      { id: 'los-external-concept-a', type: 'text', text: 'A', x: 0, y: 0, width: 200, height: 100 },
      { id: 'los-concept-concept-b', type: 'text', text: 'B', x: 600, y: 0, width: 200, height: 100 },
    ],
    edges: [],
  };
  const m1 = t1.nodes.map((n) => n.id);
  const working = structuredClone(t1);
  working.nodes[0].x = 350; // customized before migration
  const t2 = {
    nodes: [
      { id: 'los-concept-concept-a', type: 'text', text: 'A', x: 0, y: 0, width: 200, height: 100 },
      { id: 'los-concept-concept-b', type: 'text', text: 'B', x: 360, y: 0, width: 200, height: 100 },
    ],
    edges: [],
  };
  const { extractTemplateGeometry } = load('src/features/atlas/board-merge.ts');
  const merged = mergeBoards(m1, working, t2, extractTemplateGeometry(t1));
  assert.equal(merged.ok, true);
  assert.ok(merged.migrations.nodes.some((m) => m.fromId === 'los-external-concept-a'));
  assert.ok(merged.layoutConflicts.some((c) => c.protectedId === 'los-external-concept-a'),
    'migrated customized card must remain protected');
}

// Controller: refresh refuses while the board is open, and refuses a stale
// preview; a clean refresh writes merged bytes and advances the sidecar.
{
  const files = new Map();
  let open = false;
  const port = {
    read: async (p) => files.get(p) ?? null,
    create: async (p, text) => {
      if (p.includes('/.state/')) throw new Error(`Ownership sidecar write bypassed replaceOwnershipSidecar: ${p}`);
      files.set(p, text);
    },
    process: async (p, fn) => {
      const next = fn(files.get(p) ?? '');
      if (next === null) return false;
      files.set(p, next); return true;
    },
    replaceOwnershipSidecar: async (p, expectedText, nextText) => {
      const current = files.get(p) ?? null;
      if (expectedText === null ? current !== null : current !== expectedText) return false;
      files.set(p, nextText);
      return true;
    },
    ensureRecoveryArtifactsDurable: async (artifacts) => {
      for (const artifact of artifacts) {
        assert.equal(files.get(artifact.path), artifact.expectedText);
      }
    },
    createRecoveryEvidence: async (p, text) => {
      if (files.has(p)) {
        const err = new Error(`Atlas recovery evidence already exists: ${p}`);
        err.code = 'EEXIST';
        throw err;
      }
      files.set(p, text);
    },
    replaceRecoveryJournal: async (p, expectedText, nextText, options) => {
      const current = files.get(p) ?? null;
      if (expectedText === null) {
        if (current !== null) return false;
      } else if (current !== expectedText) {
        return false;
      }
      if (options?.beforeCommit && !(await options.beforeCommit())) {
        return false;
      }
      files.set(p, nextText);
      return true;
    },
    openLeaf: async () => {},
    managedCanvasOpen: async () => open,
    isManagedCanvasOpenSync: () => open,
  };
  const text = serializeBoard(template);
  const entry = { kind: 'module', id: 'module-demo', template_path: 'generated/atlas/templates/module/module-demo.canvas',
    working_path: 'boards/atlas/module/module-demo.canvas', sha256: createHash('sha256').update(text).digest('hex') };
  (async () => {
    const controller = new BoardController(port);
    const mismatch = await controller.openBoard(entry, text + ' ');
    assert.equal(mismatch.ok, false);
    assert.equal(files.size, 0);
    // CW1 on openBoard: caller template must still match the live template bytes.
    files.set(entry.template_path, text + ' ');
    const staleOpen = await controller.openBoard(entry, text);
    assert.equal(staleOpen.ok, false);
    assert.equal(files.has(entry.working_path), false);
    files.set(entry.template_path, text);
    const [created, repeated] = await Promise.all([
      controller.openBoard(entry, text), controller.openBoard(entry, text),
    ]);
    assert.equal(repeated.action, 'opened');
    assert.equal((await controller.openBoard(entry, null)).action, 'opened');
    assert.equal(created.action, 'created');
    assert.ok(files.has(sidecarPath(entry)));
    const working = parseBoard(files.get(entry.working_path));
    working.nodes[0].x = 42;
    files.set(entry.working_path, serializeBoard(working));
    // An arranged map says when his data moved on; before he has one there is nothing to say.
    const later = { ...entry, sha256: 'f'.repeat(64) };
    assert.equal(await controller.isOld(entry), false);
    assert.equal(await controller.isOld(later), true);
    assert.equal(await controller.isOld({ ...later, id: 'module-other',
      working_path: 'boards/atlas/module/module-other.canvas' }), false);
    open = true;
    const blocked = await controller.refreshBoard(entry, text, files.get(entry.working_path));
    assert.equal(blocked.ok, false);
    assert.match(blocked.reason, /Close all managed Atlas boards/);
    open = false;
    const stale = await controller.refreshBoard(entry, serializeBoard(template), 'stale-bytes');
    assert.equal(stale.ok, false);
    // CW1 on refreshBoard: raw-byte difference (whitespace-only, same AST) refuses.
    const preview = await controller.previewRefresh(entry);
    assert.equal(preview.ok, true);
    assert.deepEqual(preview.changes, []);
    files.set(entry.template_path, preview.templateText + ' ');
    const staleTemplateRefresh = await controller.refreshBoard(
      entry, preview.templateText, preview.workingText, preview.ownershipText);
    assert.equal(staleTemplateRefresh.ok, false);
    assert.match(staleTemplateRefresh.reason, /template changed since the preview/);
    files.set(entry.template_path, preview.templateText);
    // CW2 on refreshBoard: canvas opened right inside process() aborts without writing.
    const beforeMidOpen = files.get(entry.working_path);
    const realProcess = port.process;
    port.process = async (p, fn) => {
      if (p === entry.working_path) open = true;
      try {
        return await realProcess(p, fn);
      } finally {
        if (p === entry.working_path) port.process = realProcess;
      }
    };
    const midOpenRefresh = await controller.refreshBoard(
      entry, preview.templateText, preview.workingText, preview.ownershipText);
    assert.equal(midOpenRefresh.ok, false);
    assert.match(midOpenRefresh.reason, /Close all managed Atlas boards/);
    assert.equal(files.get(entry.working_path), beforeMidOpen);
    open = false;
    const refreshed = await controller.refreshBoard(
      entry, serializeBoard(template), files.get(entry.working_path));
    assert.equal(refreshed.ok, true);
    assert.equal(parseBoard(files.get(entry.working_path)).nodes[0].x, 42);
    const state = sidecarPath(entry);
    const originalOwnership = files.get(state);
    files.set(state, originalOwnership + ' ');
    assert.match((await controller.refreshBoard(entry, preview.templateText, preview.workingText,
      preview.ownershipText)).reason, /ownership changed since the preview/);
    files.set(state, originalOwnership);
    assert.equal(advancedBoardAvailable(true, false), false);
    assert.equal(advancedBoardAvailable(true, true), true);

    // Step 21: a portal target switched to the editable child survives
    // refresh with its flag; switching requires the child to exist.
    const child = { kind: 'lecture', id: 'unit-demo', parent_kind: 'module', parent_id: 'module-demo',
      template_path: 'generated/atlas/templates/lecture/unit-demo.canvas',
      working_path: 'boards/atlas/lecture/unit-demo.canvas', sha256: 'b'.repeat(64) };
    const parentTemplate = structuredClone(template);
    parentTemplate.nodes.push({ id: 'los-scope-lecture--unit-demo', type: 'file',
      file: child.template_path, x: 0, y: 400, width: 320, height: 160 });
    const withChild = mergeBoards([...managed, 'los-scope-lecture--unit-demo'],
      structuredClone(parentTemplate), parentTemplate);
    assert.equal(withChild.ok, true);
    const missing = await controller.useEditableChild(entry, child);
    assert.equal(missing.ok, false);
    files.set(child.working_path, serializeBoard(template));
    files.set(entry.working_path, serializeBoard(parentTemplate));
    // CW2 on useEditableChild: mid-flight canvas open inside process() aborts cleanly.
    const beforePortalMidOpen = files.get(entry.working_path);
    port.process = async (p, fn) => {
      if (p === entry.working_path) open = true;
      try {
        return await realProcess(p, fn);
      } finally {
        if (p === entry.working_path) port.process = realProcess;
      }
    };
    const midOpenPortal = await controller.useEditableChild(entry, child);
    assert.equal(midOpenPortal.ok, false);
    assert.match(midOpenPortal.reason, /Close all managed Atlas boards/);
    assert.equal(files.get(entry.working_path), beforePortalMidOpen);
    open = false;
    const switched = await controller.useEditableChild(entry, child);
    assert.equal(switched.ok, true);
    let board = parseBoard(files.get(entry.working_path));
    const link = board.nodes.find((n) => n.id === 'los-scope-lecture--unit-demo');
    assert.equal(link.file, child.working_path);
    link.portal = true;
    files.set(entry.working_path, serializeBoard(board));
    const kept = mergeBoards([...managed, 'los-scope-lecture--unit-demo'],
      parseBoard(files.get(entry.working_path)), parentTemplate);
    assert.equal(kept.ok, true);
    const keptLink = kept.canvas.nodes.find((n) => n.id === 'los-scope-lecture--unit-demo');
    assert.equal(keptLink.file, child.working_path);
    assert.equal(keptLink.portal, true);

  })().catch((err) => { console.error(err); process.exit(1); });
}

// The real vault adapter against a host that behaves like Obsidian 1.15.1
// (measured 2026-11-23 in an isolated instance): the vault index skips every
// dot-segment path, `vault.create` there writes the file but returns null,
// `getAbstractFileByPath` never finds it, and a repeated `createFolder`
// throws. Only the DataAdapter reaches hidden files. Before the adapter
// routed `.state/` through it, refresh always refused and the second board of
// a kind threw on its first open.
{
  const hostLoad = createSourceModuleLoader(root, { obsidian: { Notice: class Notice {} } });
  const { AtlasBoardVault, hiddenVaultPath } = hostLoad('src/infrastructure/atlas-board-vault.ts');
  const { BoardController: HostController, sidecarPath: hostSidecar, settlementJournalPath: hostJournal } =
    hostLoad('src/features/atlas/board-controller.ts');
  const hostBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'los-atlas-host-'));
  const cleanupHost = () => { fs.rmSync(hostBaseDir, { recursive: true, force: true }); };
  process.once('exit', cleanupHost);
  const diskTarget = (rel) => {
    const resolved = path.resolve(hostBaseDir, rel);
    assert.ok(resolved === hostBaseDir || resolved.startsWith(hostBaseDir + path.sep));
    return resolved;
  };
  const files = new Map();
  const folders = new Set(['']);
  const hidden = (p) => p.split('/').some((segment) => segment.startsWith('.'));
  const parentOf = (p) => p.split('/').slice(0, -1).join('/');
  const addFolders = (folder) => {
    const parts = folder.split('/');
    for (let i = 1; i <= parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
  };
  const tfile = (p) => ({ path: p, extension: p.split('.').pop() });
  const enoent = (p) => new Error(`ENOENT: no such file or directory, open '${p}'`);
  const adapter = {
    getBasePath: () => hostBaseDir,
    exists: async (p) => (hidden(p) ? fs.existsSync(diskTarget(p)) : (files.has(p) || folders.has(p))),
    read: async (p) => {
      if (hidden(p)) return fs.readFileSync(diskTarget(p), 'utf8');
      if (!files.has(p)) throw enoent(p);
      return files.get(p);
    },
    write: async (p, text) => {
      if (hidden(p)) {
        const dst = diskTarget(p);
        assert.ok(fs.existsSync(path.dirname(dst)), `missing hidden dir for ${p}`);
        fs.writeFileSync(dst, text, 'utf8');
        return;
      }
      if (!folders.has(parentOf(p))) throw enoent(p);
      files.set(p, text);
    },
    mkdir: async (p) => {
      if (hidden(p)) fs.mkdirSync(diskTarget(p), { recursive: true });
      else addFolders(p);
    },
    process: async (p, fn) => {
      if (hidden(p)) {
        const dst = diskTarget(p);
        if (!fs.existsSync(dst)) throw enoent(p);
        const next = fn(fs.readFileSync(dst, 'utf8'));
        fs.writeFileSync(dst, next, 'utf8');
        return next;
      }
      if (!files.has(p)) throw enoent(p);
      const next = fn(files.get(p)); files.set(p, next); return next;
    },
  };
  const app = {
    vault: {
      getAbstractFileByPath: (p) => (hidden(p) ? null
        : files.has(p) ? tfile(p) : folders.has(p) ? { path: p, children: [] } : null),
      read: async (file) => files.get(file.path),
      create: async (p, text) => {
        if (files.has(p)) throw new Error('File already exists.');
        if (!folders.has(parentOf(p))) throw enoent(p);
        files.set(p, text);
        return hidden(p) ? null : tfile(p);
      },
      createFolder: async (p) => {
        if (folders.has(p)) throw new Error('Folder already exists.');
        addFolders(p);
      },
      process: async (file, fn) => { const next = fn(files.get(file.path)); files.set(file.path, next); return next; },
      adapter,
    },
    workspace: {
      iterateAllLeaves: () => {},
      revealLeaf: async () => {},
      getLeaf: () => ({ openFile: async () => {} }),
    },
  };
  const text = serializeBoard(template);
  const sha256 = createHash('sha256').update(text).digest('hex');
  const scope = (id) => ({ kind: 'module', id, sha256,
    template_path: `generated/atlas/templates/module/${id}.canvas`,
    working_path: `boards/atlas/module/${id}.canvas` });
  const first = scope('module-one');
  const second = scope('module-two');
  (async () => {
    assert.equal(hiddenVaultPath(hostSidecar(first)), true);
    assert.equal(hiddenVaultPath(first.working_path), false);
    const controller = new HostController(new AtlasBoardVault(app));
    files.set(first.template_path, text);
    files.set(second.template_path, text);
    assert.equal((await controller.openBoard(first, text)).action, 'created');
    assert.equal((await controller.openBoard(second, text)).action, 'created');
    assert.ok(fs.existsSync(diskTarget(hostSidecar(first))) && fs.existsSync(diskTarget(hostSidecar(second))));

    const moved = parseBoard(files.get(first.working_path));
    moved.nodes[0].x = 77;
    files.set(first.working_path, serializeBoard(moved));
    const preview = await controller.previewRefresh(first);
    assert.equal(preview.ok, true, preview.reason);
    const refreshed = await controller.refreshBoard(
      first, preview.templateText, preview.workingText, preview.ownershipText);
    assert.equal(refreshed.ok, true, refreshed.reason);
    assert.equal(parseBoard(files.get(first.working_path)).nodes[0].x, 77);
    const hostJournalDisk = diskTarget(hostJournal(first));
    assert.ok(fs.existsSync(hostJournalDisk), 'host settlement journal persisted on POSIX disk');
    const hostJournalData = JSON.parse(fs.readFileSync(hostJournalDisk, 'utf8'));
    assert.equal(hostJournalData.phase, 'verified');
    assert.ok(fs.existsSync(diskTarget(hostJournalData.evidence_path)), 'host recovery evidence persisted on disk');

    // Amendment 01: missing desktop getBasePath refuses recovery persistence explicitly;
    // planted symlink on hidden recovery journal fails closed on read.
    {
      const nonDesktopVault = new AtlasBoardVault({
        ...app,
        vault: {
          ...app.vault,
          adapter: { ...adapter, getBasePath: undefined },
        },
      });
      await assert.rejects(
        () => nonDesktopVault.createRecoveryEvidence(
          'boards/atlas/.state/module/no-base.evidence-' + 'a'.repeat(64) + '.json', '{}\n'),
        /desktop vault filesystem path/,
      );
      await assert.rejects(
        () => nonDesktopVault.replaceRecoveryJournal(
          'boards/atlas/.state/module/no-base.settlement.json', null, '{}\n'),
        /desktop vault filesystem path/,
      );

      const symPath = 'boards/atlas/.state/module/sym-test.settlement.json';
      const symTarget = diskTarget(symPath);
      fs.symlinkSync(hostJournalDisk, symTarget);
      await assert.rejects(() => new AtlasBoardVault(app).read(symPath), /symlinked/);
      fs.unlinkSync(symTarget);
    }

    // P2-07: a board deleted in Obsidian leaves its hidden ownership record
    // behind. Reopening must preserve that record and refuse rather than
    // silently regenerating ownership from the template.
    files.delete(second.working_path);
    const preservedRecord = JSON.stringify({ schema_version: 1, template_sha256: 'c'.repeat(64),
      managed_ids: ['los-concept-gone'] }) + '\n';
    fs.writeFileSync(diskTarget(hostSidecar(second)), preservedRecord, 'utf8');
    files.set(second.template_path, text);
    const refusedRecreate = await controller.openBoard(second, text);
    assert.equal(refusedRecreate.ok, false);
    assert.equal(refusedRecreate.reasonCode, 'ownership-integrity-conflict');
    assert.equal(fs.readFileSync(diskTarget(hostSidecar(second)), 'utf8'), preservedRecord,
      'existing ownership sidecar bytes must survive a refused recreation');
    assert.equal(files.has(second.working_path), false, 'working Canvas must not be recreated');

    // Stage 4 lifecycle preservation: external <-> internal, domain moves, deprecation, overflow & global/domain scopes.
    {
      const extTemplate = {
        nodes: [
          { id: 'los-concept-concept-a', type: 'text', text: '**A**', x: 0, y: 0, width: 320, height: 160 },
          { id: 'los-external-concept-c', type: 'text', text: '**C (ext)**', x: 40, y: 240, width: 320, height: 160 },
          { id: 'los-external-overflow--domain--mathematics', type: 'text', text: '**+3 more**', x: 40, y: 440, width: 320, height: 160 },
        ],
        edges: [
          { id: 'los-rel-concept-a--requires--concept-c', fromNode: 'los-external-concept-c', toNode: 'los-concept-concept-a' },
        ],
      };
      const extManaged = [...extTemplate.nodes, ...extTemplate.edges].map((o) => o.id);
      const working = structuredClone(extTemplate);
      working.nodes[1].x = 777; working.nodes[1].y = 888;
      working.nodes.push({ id: 'user-note-1', type: 'text', text: 'annotation', x: 900, y: 100, width: 240, height: 120 });
      working.edges.push({ id: 'user-edge-1', fromNode: 'user-note-1', toNode: 'los-external-concept-c' });

      // 1) External -> internal promotion migrates geometry + re-points authored edge without losRetired ghost.
      const promotedTemplate = {
        nodes: [
          { id: 'los-concept-concept-a', type: 'text', text: '**A**', x: 0, y: 0, width: 320, height: 160 },
          { id: 'los-concept-concept-c', type: 'text', text: '**C (in)**', x: 520, y: 0, width: 320, height: 160 },
        ],
        edges: [
          { id: 'los-rel-concept-a--requires--concept-c', fromNode: 'los-concept-concept-c', toNode: 'los-concept-concept-a' },
        ],
      };
      const promoted = mergeBoards(extManaged, working, promotedTemplate);
      assert.equal(promoted.ok, true, promoted.reason);
      const promoNode = promoted.canvas.nodes.find((n) => n.id === 'los-concept-concept-c');
      assert.equal(promoNode.x, 777);
      assert.equal(promoNode.y, 888);
      assert.equal(promoNode.losRetired, undefined);
      assert.equal(promoted.canvas.nodes.some((n) => n.id === 'los-external-concept-c'), false);
      assert.equal(promoted.canvas.nodes.find((n) => n.id === 'user-note-1').text, 'annotation');
      const repointed = promoted.canvas.edges.find((e) => e.id === 'user-edge-1');
      assert.equal(repointed.toNode, 'los-concept-concept-c');
      const promoStable = mergeBoards(promoted.managedIds, promoted.canvas, promotedTemplate);
      assert.equal(serializeBoard(promoStable.canvas), serializeBoard(promoted.canvas));

      // 2) Internal -> external demotion reverses cleanly without ghosting, after dragging card again.
      const draggedBack = structuredClone(promoted.canvas);
      draggedBack.nodes.find((n) => n.id === 'los-concept-concept-c').x = 555;
      draggedBack.nodes.find((n) => n.id === 'los-concept-concept-c').y = 666;
      const demoted = mergeBoards(promoted.managedIds, draggedBack, extTemplate);
      assert.equal(demoted.ok, true, demoted.reason);
      const extAgain = demoted.canvas.nodes.find((n) => n.id === 'los-external-concept-c');
      assert.equal(extAgain.x, 555);
      assert.equal(extAgain.y, 666);
      assert.equal(demoted.canvas.nodes.some((n) => n.id === 'los-concept-concept-c'), false);
      assert.equal(demoted.canvas.edges.find((e) => e.id === 'user-edge-1').toNode, 'los-external-concept-c');

      // 3) True deprecation/removal with authored edge retains losRetired, then drops when edge deleted.
      const onlyA = {
        nodes: [{ id: 'los-concept-concept-a', type: 'text', text: '**A**', x: 0, y: 0, width: 320, height: 160 }],
        edges: [],
      };
      const deprecatedMerged = mergeBoards(demoted.managedIds, demoted.canvas, onlyA);
      assert.equal(deprecatedMerged.ok, true, deprecatedMerged.reason);
      const ghost = deprecatedMerged.canvas.nodes.find((n) => n.id === 'los-external-concept-c');
      assert.equal(ghost.losRetired, true);
      const cleaned = structuredClone(deprecatedMerged.canvas);
      cleaned.edges = cleaned.edges.filter((e) => e.id !== 'user-edge-1');
      const finalDrop = mergeBoards(deprecatedMerged.managedIds, cleaned, onlyA);
      assert.equal(finalDrop.ok, true, finalDrop.reason);
      assert.equal(finalDrop.canvas.nodes.some((n) => n.id === 'los-external-concept-c'), false);

      // 4) Global board domain group move keeps dragged concept coordinates and authored note.
      const global1 = {
        nodes: [
          { id: 'los-group-domain-math', type: 'group', label: 'Mathematics', x: 520, y: 0, width: 400, height: 240 },
          { id: 'los-concept-concept-a', type: 'text', text: '**A**', x: 560, y: 40, width: 320, height: 160 },
        ],
        edges: [],
      };
      const globalWork = structuredClone(global1);
      globalWork.nodes[1].x = 1234; globalWork.nodes[1].y = 432;
      globalWork.nodes.push({ id: 'global-note', type: 'text', text: 'pinned note', x: 100, y: 900, width: 200, height: 100 });
      const global2 = {
        nodes: [
          { id: 'los-group-domain-algo', type: 'group', label: 'Algorithms', x: 520, y: 0, width: 400, height: 240 },
          { id: 'los-concept-concept-a', type: 'text', text: '**A (moved domain)**', x: 560, y: 40, width: 320, height: 160 },
        ],
        edges: [],
      };
      const movedDomain = mergeBoards(['los-group-domain-math', 'los-concept-concept-a'], globalWork, global2);
      assert.equal(movedDomain.ok, true, movedDomain.reason);
      const movedCard = movedDomain.canvas.nodes.find((n) => n.id === 'los-concept-concept-a');
      assert.equal(movedCard.x, 1234);
      assert.equal(movedCard.y, 432);
      assert.equal(movedCard.text, '**A (moved domain)**');
      assert.equal(movedDomain.canvas.nodes.some((n) => n.id === 'global-note'), true);
      assert.equal(movedDomain.canvas.nodes.some((n) => n.id === 'los-group-domain-algo'), true);

      // 5) Controller opens global and domain boards cleanly.
      const globalText = serializeBoard(global2);
      const globalEntry = {
        kind: 'global', id: 'atlas', sha256: createHash('sha256').update(globalText).digest('hex'),
        template_path: 'generated/atlas/templates/global/atlas.canvas',
        working_path: 'boards/atlas/global/atlas.canvas',
      };
      files.set(globalEntry.template_path, globalText);
      assert.equal((await controller.openBoard(globalEntry, globalText)).action, 'created');
      const domText = serializeBoard(extTemplate);
      const domEntry = {
        kind: 'domain', id: 'mathematics', sha256: createHash('sha256').update(domText).digest('hex'),
        template_path: 'generated/atlas/templates/domain/mathematics.canvas',
        working_path: 'boards/atlas/domain/mathematics.canvas',
      };
      files.set(domEntry.template_path, domText);
      assert.equal((await controller.openBoard(domEntry, domText)).action, 'created');
    }

    // P2-02: an actual sidecar rename followed by directory-sync failure is
    // uncertainty, not success; the published pending bytes remain intact and
    // the working Canvas is not mutated.
    {
      const faultEntry = scope('module-p2-sync-fault');
      files.set(faultEntry.template_path, text);
      let failStateSync = false;
      const faultVault = new AtlasBoardVault(app, {
        syncDirectory: async (dir) => {
          if (failStateSync && dir === stateDir) {
            throw new Error('injected directory sync failure after rename');
          }
        },
      });
      const faultController = new HostController(faultVault);
      assert.equal((await faultController.openBoard(faultEntry, text)).action, 'created');
      const stateDir = fs.realpathSync(diskTarget('boards/atlas/.state/module'));
      const moved = parseBoard(files.get(faultEntry.working_path));
      moved.nodes[0].x = 31;
      files.set(faultEntry.working_path, serializeBoard(moved));
      const faultPreview = await faultController.previewRefresh(faultEntry);
      assert.equal(faultPreview.ok, true, faultPreview.reason);
      const workingBefore = files.get(faultEntry.working_path);
      failStateSync = true;
      const failedRefresh = await faultController.refreshBoard(
        faultEntry, faultPreview.templateText, faultPreview.workingText, faultPreview.ownershipText);
      failStateSync = false;
      assert.equal(failedRefresh.ok, false);
      assert.equal(failedRefresh.reasonCode, 'recovery-durability-unavailable');
      const published = JSON.parse(fs.readFileSync(diskTarget(hostSidecar(faultEntry)), 'utf8'));
      assert.ok(published.pending_refresh, 'post-rename sidecar bytes were actually published');
      assert.equal(files.get(faultEntry.working_path), workingBefore,
        'working Canvas must not be mutated when pending publication is uncertain');
      // A fresh controller re-reads the published bytes and rolls the pending
      // record back through the journal before opening (P2-03).
      const restarted = new HostController(new AtlasBoardVault(app));
      assert.equal((await restarted.openBoard(faultEntry, null)).action, 'opened');
      assert.equal(JSON.parse(fs.readFileSync(diskTarget(hostSidecar(faultEntry)), 'utf8')).pending_refresh,
        undefined);
    }

    // P2-09: read-only recovery inspection never creates the hidden state tree.
    {
      const inspectBase = fs.mkdtempSync(path.join(os.tmpdir(), 'los-atlas-inspect-'));
      try {
        const inspectApp = {
          vault: { adapter: { getBasePath: () => inspectBase } },
          workspace: { iterateAllLeaves: () => {} },
        };
        const inspectEntry = scope('module-p2-inspect');
        const inspection = await new HostController(new AtlasBoardVault(inspectApp))
          .inspectBoardRecovery(inspectEntry);
        assert.equal(inspection.kind, 'none');
        assert.equal(fs.existsSync(path.join(inspectBase, 'boards')), false,
          'read-only inspection must not create boards/atlas/.state');
      } finally {
        fs.rmSync(inspectBase, { recursive: true, force: true });
      }
    }

    // F7.2 real-FS witnesses through AtlasBoardVault:
    // (a) Real terminal journal rename(2) followed by directory fsync failure
    //     leaves actual published terminal bytes on POSIX disk and requires
    //     fresh-controller durability revalidation before reporting clean.
    // (b) Cooperative Canvas edit DURING async journal publication BEFORE
    //     rename(2) aborts terminal transition (leaves 'prepared'), whereas an
    //     edit AFTER rename(2) commits is preserved as post-settlement editing.
    {
      const prepareRealInterruptedAfterSidecar = async (id) => {
        const e = scope(id);
        files.set(e.template_path, text);
        const setupVault = new AtlasBoardVault(app);
        const setupCtrl = new HostController(setupVault);
        assert.equal((await setupCtrl.openBoard(e, text)).action, 'created');
        const moved = parseBoard(files.get(e.working_path));
        moved.nodes[0].x = 144;
        files.set(e.working_path, serializeBoard(moved));
        const prev = await setupCtrl.previewRefresh(e);
        assert.equal(prev.ok, true);
        // Interrupt at terminal journal CAS (Step 7) while sidecar is already settled:
        let journalCall = 0;
        const origReplaceJournal = setupVault.replaceRecoveryJournal.bind(setupVault);
        setupVault.replaceRecoveryJournal = async (p, expectedText, nextText, opts) => {
          journalCall += 1;
          if (journalCall === 2) {
            throw new Error('simulated crash before terminal journal rename');
          }
          return origReplaceJournal(p, expectedText, nextText, opts);
        };
        const crashed = await setupCtrl.refreshBoard(
          e, prev.templateText, prev.workingText, prev.ownershipText,
        );
        assert.equal(crashed.ok, false);
        assert.equal(crashed.reasonCode, 'active-settlement-journal');
        const jDisk = diskTarget(hostJournal(e));
        assert.equal(JSON.parse(fs.readFileSync(jDisk, 'utf8')).phase, 'prepared');
        assert.equal(JSON.parse(fs.readFileSync(diskTarget(hostSidecar(e)), 'utf8')).pending_refresh, undefined);
        return { entry: e, jDisk };
      };

      // F7.2-FS-1: Real terminal rename(2) + directory fsync failure + fresh controller durability revalidation
      {
        const { entry: fsEntry, jDisk } = await prepareRealInterruptedAfterSidecar('module-f72-real-fsync');
        const stateLeafDir = fs.realpathSync(diskTarget('boards/atlas/.state/module'));
        let failPostTerminalRenameSync = false;
        const failingVault = new AtlasBoardVault(app, {
          syncDirectory: async (dir) => {
            if (dir === stateLeafDir && fs.existsSync(jDisk)) {
              const onDisk = JSON.parse(fs.readFileSync(jDisk, 'utf8'));
              if (onDisk.phase === 'verified') {
                failPostTerminalRenameSync = true;
                throw new Error('real-fs directory fsync EIO after terminal journal rename');
              }
            }
          },
        });
        const firstRecovery = await new HostController(failingVault).openBoard(fsEntry, null);
        assert.equal(failPostTerminalRenameSync, true, 'fault fired strictly after real rename(2) published verified journal');
        assert.equal(firstRecovery.ok, false);
        assert.equal(firstRecovery.reasonCode, 'recovery-durability-unavailable');
        const persistedTerminalText = fs.readFileSync(jDisk, 'utf8');
        const persistedTerminal = JSON.parse(persistedTerminalText);
        assert.equal(persistedTerminal.phase, 'verified', 'actual terminal journal bytes are present on POSIX disk');

        // Fresh controller while directory fsync still fails refuses to report clean:
        const stillBrokenVault = new AtlasBoardVault(app, {
          syncDirectory: async (dir) => {
            if (dir === stateLeafDir) throw new Error('persistent directory fsync EIO');
          },
        });
        const secondRecovery = await new HostController(stillBrokenVault).openBoard(fsEntry, null);
        assert.equal(secondRecovery.ok, false);
        assert.equal(secondRecovery.reasonCode, 'recovery-durability-unavailable');

        // Fresh controller with healthy filesystem re-establishes file & ancestor durability:
        const syncedDirs = [];
        const healthyVault = new AtlasBoardVault(app, {
          syncDirectory: async (dir) => { syncedDirs.push(dir); },
        });
        const healthyCtrl = new HostController(healthyVault);
        const thirdRecovery = await healthyCtrl.openBoard(fsEntry, null);
        assert.equal(thirdRecovery.ok, true);
        assert.equal(thirdRecovery.action, 'opened');
        assert.ok(syncedDirs.includes(stateLeafDir), 'fresh controller re-fsynced terminal journal directory');
        assert.equal(fs.readFileSync(jDisk, 'utf8'), persistedTerminalText);
      }

      // F7.2-FS-2: Edit AFTER `late` pre-check DURING async journal publication BEFORE rename(2)
      // vs edit AFTER rename(2) commit point.
      {
        const { entry: preEntry, jDisk: preJDisk } = await prepareRealInterruptedAfterSidecar('module-f72-pre-rename');
        const atlasAncestorDir = fs.realpathSync(diskTarget('boards/atlas'));
        let inTerminalJournalPublish = false;
        let injectedPreRenameEdit = false;
        const preVault = new AtlasBoardVault(app, {
          syncDirectory: async (dir) => {
            if (inTerminalJournalPublish && !injectedPreRenameEdit && dir === atlasAncestorDir) {
              injectedPreRenameEdit = true;
              // At this exact point, finalizeTerminalTransition's `late` pre-check has
              // already passed, ensureSafeVaultPath is running inside replaceRecoveryJournal,
              // and rename(temp, target) has NOT occurred yet!
              assert.equal(JSON.parse(fs.readFileSync(preJDisk, 'utf8')).phase, 'prepared');
              const edited = parseBoard(files.get(preEntry.working_path));
              edited.nodes.push({ id: 'pre-rename-edit', type: 'text', text: 'late', x: 900, y: 900, width: 200, height: 100 });
              files.set(preEntry.working_path, serializeBoard(edited));
            }
          },
        });
        const origPreReplace = preVault.replaceRecoveryJournal.bind(preVault);
        preVault.replaceRecoveryJournal = async (p, expectedText, nextText, opts) => {
          inTerminalJournalPublish = true;
          try {
            return await origPreReplace(p, expectedText, nextText, opts);
          } finally {
            inTerminalJournalPublish = false;
          }
        };
        const preCtrl = new HostController(preVault);
        const preRes = await preCtrl.openBoard(preEntry, null);
        assert.equal(injectedPreRenameEdit, true);
        assert.equal(preRes.ok, false, 'edit before rename(2) must prevent false verified publication');
        assert.equal(preRes.reasonCode, 'active-settlement-journal');
        assert.equal(JSON.parse(fs.readFileSync(preJDisk, 'utf8')).phase, 'prepared',
          'terminal rename(2) aborted cleanly leaving journal prepared');
        // Next recovery rolls ownership back to pending_refresh and marks reverted:
        const rollbackRes = await new HostController(new AtlasBoardVault(app)).openBoard(preEntry, null);
        assert.equal(rollbackRes.ok, false);
        assert.equal(rollbackRes.reasonCode, 'diverged-pending-refresh');
        assert.equal(rollbackRes.reconcilable, true);
        assert.equal(JSON.parse(fs.readFileSync(preJDisk, 'utf8')).phase, 'reverted');
        assert.ok(JSON.parse(fs.readFileSync(diskTarget(hostSidecar(preEntry)), 'utf8')).pending_refresh);

        // Contrast: edit strictly AFTER rename(2) commits 'verified' on disk is preserved.
        const { entry: postEntry, jDisk: postJDisk } = await prepareRealInterruptedAfterSidecar('module-f72-post-rename');
        const stateLeafDir = fs.realpathSync(diskTarget('boards/atlas/.state/module'));
        let injectedPostRenameEdit = false;
        let postEditText = null;
        const postVault = new AtlasBoardVault(app, {
          syncDirectory: async (dir) => {
            if (!injectedPostRenameEdit && dir === stateLeafDir && fs.existsSync(postJDisk)) {
              const onDisk = JSON.parse(fs.readFileSync(postJDisk, 'utf8'));
              if (onDisk.phase === 'verified') {
                injectedPostRenameEdit = true;
                const edited = parseBoard(files.get(postEntry.working_path));
                edited.nodes.push({ id: 'post-rename-edit', type: 'text', text: 'post', x: 950, y: 950, width: 200, height: 100 });
                postEditText = serializeBoard(edited);
                files.set(postEntry.working_path, postEditText);
              }
            }
          },
        });
        const postRes = await new HostController(postVault).openBoard(postEntry, null);
        assert.equal(injectedPostRenameEdit, true);
        assert.equal(postRes.ok, true);
        assert.equal(postRes.action, 'opened');
        assert.equal(JSON.parse(fs.readFileSync(postJDisk, 'utf8')).phase, 'verified');
        assert.equal(files.get(postEntry.working_path), postEditText, 'post-commit edit preserved');
      }
    }

    // One line, which the Core procedure transcript (refresh-an-atlas-board.md) matches.
    console.log('Atlas boards OK: merge preservation, refusals, controller lane, portal gate, '
      + 'hidden ownership records through the vault adapter.');
  })().catch((err) => { console.error(err); process.exit(1); });
}

// ---------------------------------------------------------------------------
// v22 post-review remediation (REMEDIATION-AMENDMENT §3): group geometry
// against the previous template, z-order, preview migration lines, and the
// hash-bound interrupted-refresh protocol at every write boundary.
// ---------------------------------------------------------------------------
{
  const v22 = load('src/features/atlas/board-merge.ts');
  const { BoardController: Controller, sidecarPath: statePathOf } =
    load('src/features/atlas/board-controller.ts');
  const card = (id, x, y, extra = {}) =>
    ({ id, type: 'text', text: `**${id}**`, x, y, width: 320, height: 160, ...extra });
  const group = (id, x, y, width, height) => ({ id, type: 'group', label: id, x, y, width, height });
  const ids = (canvas) => canvas.nodes.map((n) => n.id);
  const node = (canvas, id) => canvas.nodes.find((n) => n.id === id);
  const box = (n) => [n.x, n.y, n.width, n.height];
  const managedOf = (t) => [...t.nodes, ...t.edges].map((o) => o.id);
  const inside = (g, c) => c.x >= g.x && c.y >= g.y
    && c.x + c.width <= g.x + g.width && c.y + c.height <= g.y + g.height;

  // Legacy sidecar (no template_geometry): never guess user displacement.
  {
    const t1 = { nodes: [group('los-group-domain-m', 0, 0, 400, 240), card('los-concept-a', 40, 40)], edges: [] };
    const t2 = { nodes: [group('los-group-domain-m', 0, 0, 920, 240), card('los-concept-a', 40, 40),
      card('los-concept-b', 560, 40)], edges: [] };
    const working = structuredClone(t1);
    Object.assign(node(working, 'los-group-domain-m'), { x: 1000, y: 1000 });
    Object.assign(node(working, 'los-concept-a'), { x: 1040, y: 1040 });
    const merged = v22.mergeBoards(managedOf(t1), working, t2);
    assert.equal(merged.ok, true, merged.reason);
    assert.deepEqual(box(node(merged.canvas, 'los-group-domain-m')), [1000, 1000, 920, 240]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-a')), [1040, 1040, 320, 160]);
    // Stage 5: a card new in t2 has no historical geometry to protect, so it
    // is placed relative to the retained (moved) group anchor, not at raw
    // template coordinates.
    assert.deepEqual(box(node(merged.canvas, 'los-concept-b')), [1560, 1040, 320, 160]);
    const enlarged = structuredClone(working);
    Object.assign(node(enlarged, 'los-group-domain-m'), { width: 1500, height: 900 });
    const kept = v22.mergeBoards(managedOf(t1), enlarged, t2);
    assert.deepEqual(box(node(kept.canvas, 'los-group-domain-m')), [1000, 1000, 1500, 900]);
  }

  // template_geometry: an untouched group reflows and shrinks to the next
  // template; untouched members take their next slots; new groups land as built.
  {
    const t1 = { nodes: [group('los-group-domain-m', 0, 0, 920, 240), card('los-concept-a', 40, 40),
      card('los-concept-b', 560, 40)], edges: [] };
    const t2 = { nodes: [group('los-group-domain-h', 0, 0, 400, 240), card('los-concept-c', 40, 40),
      group('los-group-domain-m', 0, 500, 400, 240), card('los-concept-a', 40, 540)], edges: [] };
    const merged = v22.mergeBoards(managedOf(t1), structuredClone(t1), t2, v22.extractTemplateGeometry(t1));
    assert.equal(merged.ok, true, merged.reason);
    assert.deepEqual(box(node(merged.canvas, 'los-group-domain-m')), [0, 500, 400, 240]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-a')), [40, 540, 320, 160]);
    assert.equal(node(merged.canvas, 'los-concept-b'), undefined);
    assert.deepEqual(box(node(merged.canvas, 'los-group-domain-h')), [0, 0, 400, 240]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-c')), [40, 40, 320, 160]);
  }

  // A user-translated group keeps its anchor; members it carried and new
  // members follow it; it grows to the next size, or keeps a larger user size.
  {
    const t1 = { nodes: [group('los-group-domain-m', 0, 0, 400, 240), card('los-concept-a', 40, 40)], edges: [] };
    const t2 = { nodes: [group('los-group-domain-m', 0, 0, 920, 240), card('los-concept-a', 40, 40),
      card('los-concept-b', 560, 40)], edges: [] };
    const working = structuredClone(t1);
    Object.assign(node(working, 'los-group-domain-m'), { x: 2000, y: 1000 });
    Object.assign(node(working, 'los-concept-a'), { x: 2040, y: 1040 });
    const geometry = v22.extractTemplateGeometry(t1);
    const merged = v22.mergeBoards(managedOf(t1), working, t2, geometry);
    assert.equal(merged.ok, true, merged.reason);
    const g = node(merged.canvas, 'los-group-domain-m');
    assert.deepEqual(box(g), [2000, 1000, 920, 240]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-a')), [2040, 1040, 320, 160]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-b')), [2560, 1040, 320, 160]);
    assert.ok(inside(g, node(merged.canvas, 'los-concept-b')));
    const resized = structuredClone(working);
    Object.assign(node(resized, 'los-group-domain-m'), { width: 1200, height: 300 });
    const big = v22.mergeBoards(managedOf(t1), resized, t2, geometry);
    assert.deepEqual(box(node(big.canvas, 'los-group-domain-m')), [2000, 1000, 1200, 300]);
    // Refresh again against the same template: byte-stable.
    const again = v22.mergeBoards(merged.managedIds, merged.canvas, t2, v22.extractTemplateGeometry(t2));
    assert.equal(v22.serializeBoard(again.canvas), v22.serializeBoard(merged.canvas));
  }

  // Global domain move: an untouched card relocates into its new domain group;
  // a card the user dragged keeps its coordinates and grows no group.
  {
    const t1 = { nodes: [
      group('los-group-domain-mathematics', 520, 0, 400, 440),
      card('los-concept-a', 560, 40), card('los-concept-d', 560, 240),
      group('los-group-domain-algorithms', 1020, 0, 400, 240), card('los-concept-e', 1060, 40),
    ], edges: [] };
    const t2 = { nodes: [
      group('los-group-domain-mathematics', 520, 0, 400, 240), card('los-concept-f', 560, 40),
      group('los-group-domain-algorithms', 1020, 0, 400, 640),
      card('los-concept-a', 1060, 40), card('los-concept-d', 1060, 240), card('los-concept-e', 1060, 440),
    ], edges: [] };
    const working = structuredClone(t1);
    Object.assign(node(working, 'los-concept-d'), { x: 3000, y: 3000 });
    const merged = v22.mergeBoards(managedOf(t1), working, t2, v22.extractTemplateGeometry(t1));
    assert.equal(merged.ok, true, merged.reason);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-a')), [1060, 40, 320, 160]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-d')), [3000, 3000, 320, 160]);
    assert.deepEqual(box(node(merged.canvas, 'los-concept-e')), [1060, 440, 320, 160]);
    assert.deepEqual(box(node(merged.canvas, 'los-group-domain-algorithms')), [1020, 0, 400, 640]);
    assert.deepEqual(box(node(merged.canvas, 'los-group-domain-mathematics')), [520, 0, 400, 240]);
  }

  // A customized member that overlaps its group's right/bottom edge grows the
  // group; one dragged wholly outside, or over the left edge, grows nothing.
  {
    const t = { nodes: [group('los-group-domain-m', 0, 0, 400, 240), card('los-concept-a', 40, 40)], edges: [] };
    const geometry = v22.extractTemplateGeometry(t);
    const edgeWorking = structuredClone(t);
    Object.assign(node(edgeWorking, 'los-concept-a'), { x: 300, y: 150 });
    const grown = v22.mergeBoards(managedOf(t), edgeWorking, t, geometry);
    assert.equal(grown.ok, true, grown.reason);
    assert.deepEqual(box(node(grown.canvas, 'los-group-domain-m')), [0, 0, 660, 350]);
    assert.deepEqual(box(node(grown.canvas, 'los-concept-a')), [300, 150, 320, 160]);
    const stable = v22.mergeBoards(grown.managedIds, grown.canvas, t, geometry);
    assert.equal(v22.serializeBoard(stable.canvas), v22.serializeBoard(grown.canvas));
    for (const [x, y] of [[5000, 5000], [-100, 40]]) {
      const w = structuredClone(t);
      Object.assign(node(w, 'los-concept-a'), { x, y });
      const out = v22.mergeBoards(managedOf(t), w, t, geometry);
      assert.deepEqual(box(node(out.canvas, 'los-group-domain-m')), [0, 0, 400, 240]);
      assert.deepEqual(box(node(out.canvas, 'los-concept-a')), [x, y, 320, 160]);
    }
  }

  // Z-order: a leading authored backdrop stays first, managed groups (new
  // ones included) sit beneath every managed card, and authored objects keep
  // their places relative to the cards around them.
  {
    const t1 = { nodes: [group('los-group-domain-m', 0, 0, 400, 240),
      card('los-concept-a', 40, 40), card('los-concept-b', 40, 600)], edges: [] };
    const t2 = { nodes: [group('los-group-domain-h', 1000, 0, 400, 240), card('los-concept-c', 1040, 40),
      ...structuredClone(t1.nodes)], edges: [] };
    const working = structuredClone(t1);
    working.nodes = [
      group('user-backdrop', -500, -500, 3000, 3000),
      node(working, 'los-group-domain-m'),
      node(working, 'los-concept-a'),
      group('user-mid', 0, 400, 400, 400),
      card('user-card', 600, 600),
      node(working, 'los-concept-b'),
    ];
    const merged = v22.mergeBoards(managedOf(t1), working, t2, v22.extractTemplateGeometry(t1));
    assert.equal(merged.ok, true, merged.reason);
    assert.deepEqual(ids(merged.canvas), [
      'user-backdrop', 'los-group-domain-m', 'los-group-domain-h', 'los-concept-a',
      'user-mid', 'user-card', 'los-concept-b', 'los-concept-c',
    ]);
    // A managed group the user raised above its card goes back beneath it.
    const raised = structuredClone(t1);
    raised.nodes = [node(raised, 'los-concept-a'), node(raised, 'los-group-domain-m'), node(raised, 'los-concept-b')];
    const lowered = v22.mergeBoards(managedOf(t1), raised, t1, v22.extractTemplateGeometry(t1));
    assert.deepEqual(ids(lowered.canvas), ['los-group-domain-m', 'los-concept-a', 'los-concept-b']);
  }

  // Sidecar schema: optional fields parse; malformed ones & invalid collections refuse.
  {
    const ok = v22.sidecarFor('a'.repeat(64), ['los-concept-a'], { 'los-concept-a': { x: 0, y: 0, width: 1, height: 1 } },
      { before_working_sha256: 'b'.repeat(64), after_working_sha256: 'c'.repeat(64),
        target_template_sha256: 'd'.repeat(64), after_managed_ids: ['los-concept-a'],
        object_evidence: [{ id: 'los-concept-a', kind: 'node', beforeSha256: null, afterSha256: 'e'.repeat(64) }] });
    assert.deepEqual(v22.parseSidecar(JSON.stringify(ok)), ok);
    const uncertainOk = v22.sidecarFor('a'.repeat(64), ['los-concept-a', 'los-concept-b'],
      { 'los-concept-a': { x: 0, y: 0, width: 1, height: 1 }, 'los-concept-b': { x: 10, y: 10, width: 1, height: 1 } },
      undefined, ['los-concept-b']);
    assert.deepEqual(uncertainOk.geometry_uncertain_ids, ['los-concept-b']);
    assert.equal(uncertainOk.template_geometry['los-concept-b'], undefined, 'sidecarFor strips uncertain ids from baseline geometry');
    assert.deepEqual(v22.parseSidecar(JSON.stringify(uncertainOk)), uncertainOk);
    const ev = { id: 'los-concept-a', kind: 'node', beforeSha256: null, afterSha256: 'e'.repeat(64) };
    const bad = [
      { ...ok, template_geometry: { 'user-x': { x: 0, y: 0, width: 1, height: 1 } } },
      { ...ok, template_geometry: { 'los-concept-a': { x: 0, y: 0, width: 0, height: 1 } } },
      { ...ok, template_geometry: { 'los-concept-a': { x: 0, y: 0, width: 1, height: 1, z: 2 } } },
      { ...ok, geometry_uncertain_ids: ['los-concept-missing'] },
      { ...ok, geometry_uncertain_ids: ['los-concept-a'] }, // overlaps template_geometry
      { ...ok, pending_refresh: { ...ok.pending_refresh, after_working_sha256: 'nope' } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, after_managed_ids: ['user-x'] } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, object_evidence: [ev, ev] } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, object_evidence: [{ ...ev, id: 'los-concept-not-in-after' }] } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, object_evidence: [{ ...ev, afterSha256: null }] } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, after_geometry_uncertain_ids: ['los-concept-missing'] } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, after_geometry_uncertain_ids: ['los-concept-a'], after_template_geometry: { 'los-concept-a': { x: 0, y: 0, width: 1, height: 1 } } } },
    ];
    for (const record of bad) assert.equal(v22.parseSidecar(JSON.stringify(record)), null);
    assert.equal(v22.resolveSidecarState(ok, 'e'.repeat(64)).ok, false);
    assert.equal(v22.resolveSidecarState(ok, 'e'.repeat(64)).reconcilable, true);
    assert.equal(v22.resolveSidecarState(ok, 'b'.repeat(64)).state, 'rolled-back-before');
    assert.equal(v22.resolveSidecarState(ok, 'c'.repeat(64)).state, 'promoted-after');
  }

  // Controller: preview migration lines, then interruption at every write boundary.
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const makePort = () => {
    const files = new Map();
    const faults = [];
    const takeFault = (pathTarget, op) => {
      const at = faults.findIndex((f) => f.path === pathTarget && (!f.op || f.op === op));
      if (at < 0) return null;
      if (faults[at].skip > 0) {
        faults[at].skip -= 1;
        return null;
      }
      return faults.splice(at, 1)[0];
    };
    const port = {
      files, faults, open: false, lastWritten: new Map(),
      read: async (p) => files.get(p) ?? null,
      create: async (p, text) => {
        if (p.includes('/.state/')) throw new Error(`Ownership sidecar write bypassed replaceOwnershipSidecar: ${p}`);
        files.set(p, text);
      },
      process: async (p, fn) => {
        // A fault fires once, on the (skip + 1)-th process() call for its path.
        if (p.includes('/.state/') && p.endsWith('.json')) {
          throw new Error(`Ownership sidecar write bypassed replaceOwnershipSidecar: ${p}`);
        }
        const fault = takeFault(p, 'process');
        const kind = fault?.kind ?? null;
        if (kind === 'throw-before') throw new Error('disk full');
        if (kind === 'refuse') return false;
        const next = fn(files.get(p) ?? '');
        if (next === null) return false;
        files.set(p, next); port.lastWritten.set(p, next);
        if (kind === 'mutate-after') files.set(p, next.replace('}\n', ',"touched":true}\n'));
        if (fault?.afterWrite) fault.afterWrite(files, p, next);
        return true;
      },
      replaceOwnershipSidecar: async (p, expectedText, nextText) => {
        if (!p.includes('/.state/') || !p.endsWith('.json')
            || p.endsWith('.settlement.json') || /\.evidence-[a-f0-9]{64}\.json$/.test(p)) {
          throw new Error(`Unexpected ownership sidecar path: ${p}`);
        }
        const fault = takeFault(p, 'sidecar');
        const kind = fault?.kind ?? null;
        if (kind === 'throw-before') throw new Error('disk full');
        if (kind === 'refuse') return false;
        const current = files.get(p) ?? null;
        if (expectedText === null ? current !== null : current !== expectedText) return false;
        files.set(p, nextText); port.lastWritten.set(p, nextText);
        if (kind === 'uncertain-durability') {
          const err = new Error('dirSync failed after publication');
          err.published = true;
          throw err;
        }
        if (fault?.afterWrite) fault.afterWrite(files, p, nextText);
        return true;
      },
      ensureRecoveryArtifactsDurable: async (artifacts) => {
        for (const artifact of artifacts) {
          const at = faults.findIndex((f) => f.op === 'durability'
            && (f.path === '*' || f.path === artifact.path));
          if (at >= 0) {
            const fault = faults.splice(at, 1)[0];
            if (fault.kind === 'mutate-after') {
              // A cooperative writer lands right after the durability await; the
              // controller must re-observe rather than trust its earlier read.
              fault.afterWrite?.(files, artifact.path);
              continue;
            }
            const err = new Error('durability revalidation failed');
            err.published = fault.kind !== 'throw-before';
            throw err;
          }
          if (files.get(artifact.path) !== artifact.expectedText) {
            throw new Error(`Recovery artifact changed: ${artifact.path}`);
          }
        }
      },
      createRecoveryEvidence: async (p, text) => {
        const fault = takeFault(p, 'evidence') ?? takeFault('*', 'evidence');
        if (fault?.kind === 'throw') throw new Error('evidence I/O failed');
        if (fault?.kind === 'uncertain-durability') {
          files.set(p, text);
          const err = new Error('dirSync failed');
          err.published = true;
          throw err;
        }
        if (files.has(p) || fault?.kind === 'eexist-conflict') {
          if (fault?.kind === 'eexist-conflict' && !files.has(p)) {
            files.set(p, '{"corrupt":"evidence"}\n');
          }
          const err = new Error(`Atlas recovery evidence already exists: ${p}`);
          err.code = 'EEXIST';
          throw err;
        }
        files.set(p, text);
      },
      replaceRecoveryJournal: async (p, expectedText, nextText, options) => {
        const fault = takeFault(p, 'journal');
        if (fault?.kind === 'throw') throw new Error('journal I/O failed');
        if (fault?.kind === 'refuse') return false;
        fault?.beforeCommit?.(files, p, nextText);
        const current = files.get(p) ?? null;
        if (expectedText === null ? current !== null : current !== expectedText) return false;
        if (options?.beforeCommit && !(await options.beforeCommit())) return false;
        if (fault?.kind === 'uncertain-durability') {
          files.set(p, nextText);
          const err = new Error('dirSync failed');
          err.published = true;
          throw err;
        }
        files.set(p, nextText);
        fault?.afterWrite?.(files, p, nextText);
        return true;
      },
      openLeaf: async () => {},
      managedCanvasOpen: async () => port.open,
      isManagedCanvasOpenSync: () => port.open,
    };
    return port;
  };
  const entryFor = (template, id = 'module-v22') => {
    const text = serializeBoard(template);
    return { text, entry: { kind: 'module', id, sha256: sha(text),
      template_path: `generated/atlas/templates/module/${id}.canvas`,
      working_path: `boards/atlas/module/${id}.canvas` } };
  };
  const refreshVia = async (controller, entry) => {
    const preview = await controller.previewRefresh(entry);
    if (!preview.ok) return preview;
    return controller.refreshBoard(entry, preview.templateText, preview.workingText, preview.ownershipText);
  };
  const sidecarOf = (port, entry) => JSON.parse(port.files.get(statePathOf(entry)));
  const snapshot = (port) => JSON.stringify([...port.files.entries()].sort());

  (async () => {
    // Preview names the identity migration and the authored edges it repoints,
    // and lists no raw Add/Remove for the migrated pair.
    {
      const port = makePort();
      const controller = new Controller(port);
      const tExt = { nodes: [card('los-concept-concept-a', 0, 0), card('los-external-concept-c', 40, 240),
        card('los-external-overflow--module--module-v22', 40, 440)],
      edges: [{ id: 'los-rel-concept-a--requires--concept-c', fromNode: 'los-external-concept-c',
        toNode: 'los-concept-concept-a' }] };
      const tIn = { nodes: [card('los-concept-concept-a', 0, 0), card('los-concept-concept-c', 520, 0)],
        edges: [{ id: 'los-rel-concept-a--requires--concept-c', fromNode: 'los-concept-concept-c',
          toNode: 'los-concept-concept-a' }] };
      const one = entryFor(tExt);
      port.files.set(one.entry.template_path, one.text);
      assert.equal((await controller.openBoard(one.entry, one.text)).action, 'created');
      const board = parseBoard(port.files.get(one.entry.working_path));
      Object.assign(node(board, 'los-external-concept-c'), { x: 777, y: 888 });
      board.nodes.push(card('user-note', 900, 0));
      board.edges.push({ id: 'user-edge-1', fromNode: 'user-note', toNode: 'los-external-concept-c' },
        { id: 'user-edge-2', fromNode: 'los-external-concept-c', toNode: 'user-note' });
      port.files.set(one.entry.working_path, serializeBoard(board));
      const quiet = await controller.previewRefresh(one.entry);
      assert.equal(quiet.ok, true, quiet.reason);
      assert.equal(quiet.changes.some((line) => line.startsWith('Migrate')), false);
      const two = entryFor(tIn);
      port.files.set(two.entry.template_path, two.text);
      const preview = await controller.previewRefresh(two.entry);
      assert.equal(preview.ok, true, preview.reason);
      assert.ok(preview.changes.includes('Migrate los-external-concept-c → los-concept-concept-c '
        + '(preserve geometry; repoint 2 authored edge(s): user-edge-1, user-edge-2)'), preview.changes.join('\n'));
      assert.equal(preview.changes.some((l) => /^(Add|Remove) los-(external|concept)-concept-c$/.test(l)), false);
      assert.ok(preview.changes.includes('Remove los-external-overflow--module--module-v22'));
      const done = await controller.refreshBoard(two.entry, preview.templateText, preview.workingText, preview.ownershipText);
      assert.equal(done.ok, true, done.reason);
      const after = parseBoard(port.files.get(two.entry.working_path));
      // The dragged card keeps the user's position across the identity change.
      assert.deepEqual(box(node(after, 'los-concept-concept-c')), [777, 888, 320, 160]);
      assert.equal(after.edges.find((e) => e.id === 'user-edge-1').toNode, 'los-concept-concept-c');
    }

    const t1 = { nodes: [group('los-group-domain-m', 0, 0, 400, 440),
      card('los-concept-a', 40, 40), card('los-concept-b', 40, 240)], edges: [] };
    const t2 = { nodes: [group('los-group-domain-m', 0, 0, 920, 440), card('los-concept-a', 40, 40),
      card('los-concept-b', 40, 240), card('los-concept-c', 560, 40)], edges: [] };
    const childOf = (parent) => ({ kind: 'lecture', id: 'unit-v22', parent_kind: 'module', parent_id: parent.id,
      template_path: 'generated/atlas/templates/lecture/unit-v22.canvas',
      working_path: 'boards/atlas/lecture/unit-v22.canvas', sha256: 'f'.repeat(64) });
    const child = childOf({ id: '' });

    // Each scenario: open under T1, customize, advance the template to T1' (a
    // second module scope keeps the scenarios apart), then interrupt.
    const setup = async (id) => {
      const port = makePort();
      const controller = new Controller(port);
      const a = entryFor(t1, id);
      port.files.set(a.entry.template_path, a.text);
      assert.equal((await controller.openBoard(a.entry, a.text)).action, 'created');
      assert.ok(sidecarOf(port, a.entry).template_geometry['los-group-domain-m']);
      const w = parseBoard(port.files.get(a.entry.working_path));
      Object.assign(node(w, 'los-concept-b'), { x: 2000, y: 2000 });
      w.nodes.push(card('user-note', 3000, 0));
      port.files.set(a.entry.working_path, serializeBoard(w));
      const b = entryFor(t2, id);
      port.files.set(b.entry.template_path, b.text);
      port.files.set(child.working_path, serializeBoard(t1));
      return { port, controller, entry: b.entry };
    };
    const assertSettled = (port, entry) => {
      const sc = sidecarOf(port, entry);
      assert.equal(sc.pending_refresh, undefined);
      assert.equal(sc.template_sha256, entry.sha256);
      assert.ok(sc.managed_ids.includes('los-concept-c'));
      const w = parseBoard(port.files.get(entry.working_path));
      assert.deepEqual(box(node(w, 'los-concept-b')), [2000, 2000, 320, 160]);
      assert.deepEqual(box(node(w, 'los-concept-c')), [560, 40, 320, 160]);
      assert.ok(node(w, 'user-note'));
    };

    // Boundary 1: staging the pending record fails -> nothing written, retry works.
    for (const kind of ['refuse', 'throw-before']) {
      const { port, controller, entry } = await setup(`module-b1-${kind}`);
      const before = snapshot(port);
      port.faults.push({ path: statePathOf(entry), kind, skip: 0 });
      if (kind === 'throw-before') await assert.rejects(refreshVia(controller, entry), /disk full/);
      else assert.match((await refreshVia(controller, entry)).reason, /could stage/);
      assert.equal(snapshot(port), before);
      assert.equal((await refreshVia(controller, entry)).ok, true);
      assertSettled(port, entry);
    }

    // Boundary 2: the working-board write fails or is refused -> the pending
    // record still matches the untouched board; portal changes refuse until a
    // refresh rolls it back, twice over if need be.
    for (const kind of ['throw-before', 'refuse']) {
      const { port, controller, entry } = await setup(`module-b2-${kind}`);
      const workingBefore = port.files.get(entry.working_path);
      port.faults.push({ path: entry.working_path, kind, skip: 0 });
      if (kind === 'throw-before') await assert.rejects(refreshVia(controller, entry), /disk full/);
      else assert.equal((await refreshVia(controller, entry)).ok, false);
      assert.equal(port.files.get(entry.working_path), workingBefore);
      const pending = sidecarOf(port, entry).pending_refresh;
      assert.equal(pending.before_working_sha256, sha(workingBefore));
      assert.match((await controller.useEditableChild(entry, childOf(entry))).reason, /interrupted board refresh/);
      const preview = await controller.previewRefresh(entry);
      assert.equal(preview.ok, true, preview.reason);
      assert.ok(preview.changes.includes('Add los-concept-c'));
      assert.equal(snapshot(port).includes('pending_refresh'), true); // preview is read-only
      assert.equal((await refreshVia(controller, entry)).ok, true);
      assertSettled(port, entry);
      const repeat = await refreshVia(controller, entry);
      assert.equal(repeat.ok, true, repeat.reason);
      assertSettled(port, entry);
    }

    // The canvas opening mid-write rolls the pending record straight back.
    {
      const { port, controller, entry } = await setup('module-b2-open');
      const preview = await controller.previewRefresh(entry);
      const realProcess = port.process;
      port.process = async (p, fn) => {
        if (p === entry.working_path) { port.open = true; port.process = realProcess; }
        return realProcess(p, fn);
      };
      const refused = await controller.refreshBoard(entry, preview.templateText, preview.workingText, preview.ownershipText);
      assert.match(refused.reason, /Close all managed Atlas boards/);
      port.open = false;
      assert.equal(sidecarOf(port, entry).pending_refresh, undefined);
      assert.equal(port.files.get(entry.working_path), preview.workingText);
    }

    // Boundary 3: the bytes read back differ from the reviewed merge -> refuse,
    // keep the pending record, and fail closed (zero writes) while the board
    // matches neither digest; restoring the reviewed bytes promotes it.
    {
      const { port, controller, entry } = await setup('module-b3');
      port.faults.push({ path: entry.working_path, kind: 'mutate-after', skip: 0 });
      assert.match((await refreshVia(controller, entry)).reason, /post-write digest verification failed/);
      assert.ok(sidecarOf(port, entry).pending_refresh);
      const frozen = snapshot(port);
      assert.match((await controller.previewRefresh(entry)).reason, /matches neither/);
      const preview = { templateText: port.files.get(entry.template_path),
        workingText: port.files.get(entry.working_path), ownershipText: port.files.get(statePathOf(entry)) };
      assert.match((await controller.refreshBoard(entry, preview.templateText, preview.workingText,
        preview.ownershipText)).reason, /matches neither/);
      assert.match((await controller.useEditableChild(entry, childOf(entry))).reason, /interrupted board refresh/);
      assert.equal(snapshot(port), frozen);
      port.files.set(entry.working_path, port.lastWritten.get(entry.working_path));
      assert.equal((await refreshVia(controller, entry)).ok, true);
      assertSettled(port, entry);
    }

    // Boundary 4: finalizing the record fails after a verified write -> the
    // next refresh promotes the after-state, under the same template or after
    // the template has advanced again (T1 -> T2).
    for (const advance of [false, true]) {
      const { port, controller, entry } = await setup(`module-b4-${advance}`);
      port.faults.push({ path: statePathOf(entry), kind: 'refuse', skip: 1 });
      assert.match((await refreshVia(controller, entry)).reason, /finalization was interrupted/);
      const pending = sidecarOf(port, entry).pending_refresh;
      assert.equal(sha(port.files.get(entry.working_path)), pending.after_working_sha256);
      let target = entry;
      if (advance) {
        const t3 = structuredClone(t2);
        t3.nodes.push(card('los-concept-d', 560, 240));
        t3.nodes[0].height = 640;
        target = entryFor(t3, entry.id).entry;
        port.files.set(target.template_path, serializeBoard(t3));
      }
      const preview = await controller.previewRefresh(target);
      assert.equal(preview.ok, true, preview.reason);
      assert.equal(preview.changes.includes('Add los-concept-c'), false);
      assert.equal(preview.changes.includes('Add los-concept-d'), advance);
      assert.equal((await controller.refreshBoard(target, preview.templateText, preview.workingText,
        preview.ownershipText)).ok, true);
      assertSettled(port, target);
      assert.equal(Boolean(node(parseBoard(port.files.get(target.working_path)), 'los-concept-d')), advance);
      // A second interruption-free refresh is a no-op.
      const again = await controller.previewRefresh(target);
      assert.deepEqual(again.changes, []);
    }

    // An external canvas edit after an interruption fails closed with zero writes.
    {
      const { port, controller, entry } = await setup('module-neither');
      port.faults.push({ path: statePathOf(entry), kind: 'refuse', skip: 1 });
      await refreshVia(controller, entry);
      const w = parseBoard(port.files.get(entry.working_path));
      node(w, 'user-note').text = 'edited in Obsidian';
      port.files.set(entry.working_path, serializeBoard(w));
      const frozen = snapshot(port);
      assert.match((await refreshVia(controller, entry)).reason, /matches neither/);
      assert.equal(snapshot(port), frozen);
    }

    // Stage 3: an untouched migrated card reports reflow, not preservation.
    {
      const port = makePort();
      const controller = new Controller(port);
      const tExt = { nodes: [card('los-concept-concept-a', 0, 0), card('los-external-concept-c', 40, 240)], edges: [] };
      const tIn = { nodes: [card('los-concept-concept-a', 0, 0), card('los-concept-concept-c', 520, 0)], edges: [] };
      const one = entryFor(tExt);
      port.files.set(one.entry.template_path, one.text);
      assert.equal((await controller.openBoard(one.entry, one.text)).action, 'created');
      const two = entryFor(tIn);
      port.files.set(two.entry.template_path, two.text);
      const preview = await controller.previewRefresh(two.entry);
      assert.equal(preview.ok, true, preview.reason);
      assert.ok(preview.changes.includes(
        'Migrate los-external-concept-c → los-concept-concept-c (reflow to the new template position)'),
      preview.changes.join('\n'));
    }

    // Stage 3: a pure stacking-order change is disclosed; an unchanged board is quiet.
    {
      const { port, controller, entry } = await setup('module-zorder');
      const clean = await controller.previewRefresh(entry);
      assert.equal(clean.ok, true, clean.reason);
      assert.equal(clean.changes.some((l) => l.startsWith('Adjust stacking order')), false);
      const w = parseBoard(port.files.get(entry.working_path));
      const groupNode = node(w, 'los-group-domain-m');
      w.nodes = [...w.nodes.filter((n) => n.id !== 'los-group-domain-m'), groupNode];
      port.files.set(entry.working_path, serializeBoard(w));
      // Refresh now sees a working board changed after the clean preview, so
      // re-preview against the raised-group board via a fresh controller read.
      const raised = await controller.previewRefresh(entry);
      assert.equal(raised.ok, true, raised.reason);
      assert.ok(raised.changes.some((l) => l.startsWith('Adjust stacking order')), raised.changes.join('\n'));
    }

    // Stage 4: a new template card landing on an authored annotation is
    // disclosed and the annotation is never moved.
    {
      const { port, controller, entry } = await setup('module-collision');
      const w = parseBoard(port.files.get(entry.working_path));
      w.nodes.push(card('user-annotation', 560, 40));
      port.files.set(entry.working_path, serializeBoard(w));
      const preview = await controller.previewRefresh(entry);
      assert.equal(preview.ok, true, preview.reason);
      assert.ok(preview.changes.some((l) => l.startsWith('Layout conflict detected')
        && l.includes('los-concept-c overlaps user-annotation')), preview.changes.join('\n'));
      const done = await controller.refreshBoard(entry, preview.templateText, preview.workingText, preview.ownershipText);
      assert.equal(done.ok, true, done.reason);
      const after = parseBoard(port.files.get(entry.working_path));
      assert.deepEqual(box(node(after, 'user-annotation')), [560, 40, 320, 160]);
    }

    // Stage 2 (R02-R06, R09): opening reconciles or refuses a pending board.
    {
      const mkPending = async (id, mutate) => {
        const port = makePort();
        let opens = 0;
        port.openLeaf = async () => { opens += 1; };
        const controller = new Controller(port);
        const one = entryFor(t1, id);
        port.files.set(one.entry.template_path, one.text);
        assert.equal((await controller.openBoard(one.entry, one.text)).action, 'created');
        opens = 0;
        const sc = sidecarOf(port, one.entry);
        const workingText = port.files.get(one.entry.working_path);
        const afterText = serializeBoard(t2);
        sc.pending_refresh = {
          before_working_sha256: sha(workingText),
          after_working_sha256: sha(afterText),
          target_template_sha256: entryFor(t2, id).entry.sha256,
          after_managed_ids: managedOf(t2),
          after_template_geometry: v22.extractTemplateGeometry(t2),
        };
        port.files.set(statePathOf(one.entry), JSON.stringify(sc) + '\n');
        mutate?.(port, one.entry, { workingText, afterText });
        return { port, controller, entry: one.entry, opens: () => opens };
      };
      // R02: before-state matches -> old ownership restored, then opens.
      {
        const { port, controller, entry, opens } = await mkPending('module-open-r02');
        const res = await controller.openBoard(entry, null);
        assert.equal(res.action, 'opened');
        assert.equal(opens(), 1);
        assert.equal(sidecarOf(port, entry).pending_refresh, undefined);
      }
      // R03: after-state matches -> new ownership finalized, then opens.
      {
        const { port, controller, entry, opens } = await mkPending('module-open-r03',
          (port, e, { afterText }) => port.files.set(e.working_path, afterText));
        const res = await controller.openBoard(entry, null);
        assert.equal(res.action, 'opened');
        assert.equal(opens(), 1);
        const sc = sidecarOf(port, entry);
        assert.equal(sc.pending_refresh, undefined);
        assert.equal(sc.template_sha256, entryFor(t2, entry.id).entry.sha256);
      }
      // R04: neither digest matches -> refusal, zero writes, no open.
      {
        const { port, controller, entry, opens } = await mkPending('module-open-r04',
          (port, e) => port.files.set(e.working_path, port.files.get(e.working_path) + ' '));
        const frozen = snapshot(port);
        const res = await controller.openBoard(entry, null);
        assert.equal(res.ok, false);
        assert.match(res.reason, /matches neither/);
        assert.equal(opens(), 0);
        assert.equal(snapshot(port), frozen);
      }
      // R09-RF1: third digest dead-ends opening, but reviewed reconciliation
      // archives evidence, leaves working bytes intact, and settles ownership.
      {
        const { port, controller, entry } = await mkPending('module-open-r09rf1',
          (port, e) => port.files.set(e.working_path, port.files.get(e.working_path) + ' '));
        const refused = await controller.openBoard(entry, null);
        assert.equal(refused.ok, false);
        assert.ok(sidecarOf(port, entry).pending_refresh, 'journal retained across divergence');
        const currentSha = sha(port.files.get(entry.working_path));
        const wrong = await controller.reconcileDivergedBoard(entry, 'f'.repeat(64));
        assert.equal(wrong.ok, false);
        assert.ok(sidecarOf(port, entry).pending_refresh, 'unreviewed digest must not settle');
        const before = port.files.get(entry.working_path);
        const done = await controller.reconcileDivergedBoard(entry, currentSha);
        assert.equal(done.ok, true);
        assert.equal(port.files.get(entry.working_path), before, 'working board untouched');
        assert.equal(sidecarOf(port, entry).pending_refresh, undefined);
        assert.ok([...port.files.keys()].some((k) => k.includes('.evidence-')), 'evidence archived');
      }
      // R09b2: post-write crash — board holds after_managed_ids plus a user
      // edit (third digest); reconciliation keeps after ownership so the
      // next merge does not refuse the board as unowned.
      {
        const { port, controller, entry } = await mkPending('module-open-r09b2',
          (port, e, { afterText }) => port.files.set(e.working_path, afterText + ' '));
        const done = await controller.reconcileDivergedBoard(entry, sha(port.files.get(entry.working_path)));
        assert.equal(done.ok, true);
        const sc = sidecarOf(port, entry);
        const afterIds = managedOf(t2);
        // Historical sidecar carries no object-level evidence (A07): after
        // ids are NOT adopted on presence alone, and the next merge refuses
        // the board rather than overwriting unowned reserved objects.
        assert.equal(afterIds.every((id) => sc.managed_ids.includes(id)), false,
          'historical sidecar must not adopt after ids without evidence');
        const board = v22.parseBoard(port.files.get(entry.working_path));
        const t2board = entryFor(t2, entry.id);
        const template2 = v22.parseBoard(t2board.text);
        assert.equal(v22.mergeBoards(sc.managed_ids, board, template2).ok, false,
          'unowned reserved ids refuse the next merge instead of being overwritten');
      }
      // RF-2 (real persistence-boundary fault injection across ALL FOUR paths):
      // working board mutates INSIDE port.process(sidecarPath) -> post-CAS
      // verification triggers sidecar rollback AND reverted journal, no open.
      {
        // Path 1: openBoard (both rolled-back-before and promoted-after)
        for (const mode of ['before', 'after']) {
          const { port, controller, entry, opens } = await mkPending(`module-rf2-open-${mode}`,
            mode === 'after' ? (p, e, { afterText }) => p.files.set(e.working_path, afterText) : undefined);
          port.faults.push({
            path: statePathOf(entry),
            op: 'sidecar',
            afterWrite: (filesMap, _p) => {
              filesMap.set(entry.working_path, filesMap.get(entry.working_path) + ' ');
            },
          });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(opens(), 0);
          assert.ok(sidecarOf(port, entry).pending_refresh, `pending_refresh rolled back & retained (${mode})`);
          const journal = JSON.parse(port.files.get(settlementJournalPath(entry)));
          assert.equal(journal.phase, 'reverted');
        }

        // Path 2 & 3: refreshBoard Step 0 + refreshBoard Step 4 finalization + Step 2 rollback
        {
          // Refresh Step 0 RF-2:
          const { port, controller, entry } = await mkPending('module-rf2-refresh-step0');
          const t1Preview = await controller.previewRefresh({ ...entryFor(t1, entry.id).entry, sha256: entry.sha256 });
          // Prepare valid pending_refresh where working == afterText matches promoted-after, then mutate during Step 0 settle:
          const previewBefore = await controller.previewRefresh({
            ...entry, template_path: entry.template_path, sha256: entry.sha256,
          });
          assert.equal(previewBefore.ok, true);
          port.faults.push({
            path: statePathOf(entry),
            op: 'sidecar',
            afterWrite: (filesMap) => {
              filesMap.set(entry.working_path, filesMap.get(entry.working_path) + ' ');
            },
          });
          const step0Res = await controller.refreshBoard(
            entry, previewBefore.templateText, previewBefore.workingText, previewBefore.ownershipText);
          assert.equal(step0Res.ok, false);
          assert.ok(sidecarOf(port, entry).pending_refresh, 'Step 0 RF-2 retained pending_refresh');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'reverted');
        }
        {
          // Refresh Step 4 RF-2 (post-working write mutates before Step 4 settlement finishes):
          const { port, controller, entry } = await setup('module-rf2-refresh-step4');
          // skip=1 skips Step 1 staging CAS and fires on Step 4 settlement CAS
          port.faults.push({
            path: statePathOf(entry),
            op: 'sidecar',
            skip: 1,
            afterWrite: (filesMap) => {
              filesMap.set(entry.working_path, filesMap.get(entry.working_path) + ' ');
            },
          });
          const res = await refreshVia(controller, entry);
          assert.equal(res.ok, false);
          assert.ok(sidecarOf(port, entry).pending_refresh, 'Step 4 RF-2 rolled back sidecar pending_refresh');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'reverted');
        }
        {
          // Refresh Step 2 rollbackCleanSidecar also traverses settlement journal & evidence:
          const { port, controller, entry } = await setup('module-rf2-rollback');
          const preview = await controller.previewRefresh(entry);
          const realProcess = port.process;
          port.process = async (p, fn) => {
            if (p === entry.working_path) { port.open = true; port.process = realProcess; }
            return realProcess(p, fn);
          };
          const refused = await controller.refreshBoard(entry, preview.templateText, preview.workingText, preview.ownershipText);
          assert.equal(refused.ok, false);
          port.open = false;
          const journal = JSON.parse(port.files.get(settlementJournalPath(entry)));
          assert.equal(journal.settlement_kind, 'rollback-before');
          assert.equal(journal.phase, 'verified');
          assert.ok(port.files.has(journal.evidence_path));
        }

        // Path 4: applyReconciliation RF-2
        {
          const { port, controller, entry } = await mkPending('module-rf2-reconcile',
            (p, e) => p.files.set(e.working_path, p.files.get(e.working_path) + ' '));
          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true);
          port.faults.push({
            path: statePathOf(entry),
            op: 'sidecar',
            afterWrite: (filesMap) => {
              filesMap.set(entry.working_path, filesMap.get(entry.working_path) + ' ');
            },
          });
          const prepRf2 = controller.prepareReconciliationProposal(preview, { approvedAdoptionIds: [] });
          assert.equal(prepRf2.ok, true);
          const res = await controller.applyReconciliation(preview, { approvedAdoptionIds: [] }, prepRf2.proposal);
          assert.equal(res.ok, false);
          assert.ok(sidecarOf(port, entry).pending_refresh, 'applyReconciliation RF-2 rolled back pending_refresh');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'reverted');
        }
      }

      // Journal & crash-recovery matrix J01–J06 + N09 rollback failure:
      {
        // J01: Existing evidence path contains different bytes -> integrity refusal, no overwrite
        {
          const { port, controller, entry } = await mkPending('module-j01');
          port.faults.push({ path: '*', op: 'evidence', kind: 'eexist-conflict' });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(res.reasonCode, 'evidence-integrity-conflict');
          assert.equal(port.files.get(settlementJournalPath(entry)), undefined, 'J01 refused before writing journal');
        }

        // J02: Crash after publishing 'prepared' journal (before sidecar CAS commits) -> restart recovers
        {
          const { port, controller, entry, opens } = await mkPending('module-j02',
            (p, e, { afterText }) => p.files.set(e.working_path, afterText));
          // Sidecar CAS throws simulating process crash right after journal 'prepared' write:
          port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'throw-before' });
          await assert.rejects(() => controller.openBoard(entry, null), /disk full/);
          assert.equal(opens(), 0);
          assert.ok(sidecarOf(port, entry).pending_refresh, 'sidecar still pending before recovery');
          // Fresh Controller instance ("restart"):
          const restarted = new Controller(port);
          const insp = await restarted.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'needs-recovery');
          assert.equal(insp.action, 'complete-prepared');
          assert.equal((await restarted.openBoard(entry, null)).action, 'opened');
          assert.equal(sidecarOf(port, entry).pending_refresh, undefined);
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
        }

        // J03: Crash during journal finalization (sidecar CAS committed, journal still 'prepared') -> restart recovers
        {
          const { port, controller, entry } = await setup('module-j03');
          // skip=1 skips Step 3 'prepared' publication and fails on Step 7 'verified' finalization
          port.faults.push({ path: settlementJournalPath(entry), op: 'journal', kind: 'refuse', skip: 1 });
          const mid = await refreshVia(controller, entry);
          assert.equal(mid.ok, false);
          assert.equal(mid.reasonCode, 'active-settlement-journal');
          assert.equal(sidecarOf(port, entry).pending_refresh, undefined, 'sidecar already committed');
          const restarted = new Controller(port);
          const insp = await restarted.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'needs-recovery');
          assert.equal(insp.action, 'finalize-verified');
          // Preview refuses read-only without mutating until recovery executes (J05):
          const preRefuse = await restarted.previewRefresh(entry);
          assert.equal(preRefuse.ok, false);
          assert.equal(preRefuse.reasonCode, 'active-settlement-journal');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
          // Opening executes recovery and transitions journal -> 'verified':
          assert.equal((await restarted.openBoard(entry, null)).action, 'opened');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
        }

        // N09: Rollback failure after post-CAS working change leaves discoverable active 'prepared' journal
        {
          const { port, controller, entry, opens } = await mkPending('module-n09');
          port.faults.push({
            path: statePathOf(entry),
            op: 'sidecar',
            afterWrite: (filesMap) => {
              filesMap.set(entry.working_path, filesMap.get(entry.working_path) + ' ');
            },
          });
          // Rollback CAS attempt ALSO fails -> leaves journal 'prepared':
          port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'refuse' });
          const firstFail = await controller.openBoard(entry, null);
          assert.equal(firstFail.ok, false);
          assert.equal(firstFail.reasonCode, 'active-settlement-journal');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');

          // Across restart while rollback continues failing: still discovered, refuses open & previewRefresh:
          const restarted = new Controller(port);
          const insp = await restarted.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'needs-recovery');
          assert.equal(insp.action, 'rollback-sidecar');
          port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'refuse' });
          const secondFail = await restarted.openBoard(entry, null);
          assert.equal(secondFail.ok, false);
          assert.equal(opens(), 0);
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
          const blockedPreview = await restarted.previewRefresh(entry);
          assert.equal(blockedPreview.ok, false);
          assert.equal(blockedPreview.reasonCode, 'active-settlement-journal');

          // Once transient fault clears, recovery rolls sidecar back -> 'reverted' & surfaces reconcilable divergence:
          const diverged = await restarted.openBoard(entry, null);
          assert.equal(diverged.ok, false);
          assert.equal(diverged.reconcilable, true);
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'reverted');
        }

        // J04: Sequential settlements retain earlier immutable .evidence-<sha>.json history
        {
          const { port, controller, entry } = await setup('module-j04');
          assert.equal((await refreshVia(controller, entry)).ok, true);
          const firstEvidenceKeys = [...port.files.keys()].filter((k) => k.includes('.evidence-'));
          assert.equal(firstEvidenceKeys.length, 1);
          const firstEvidenceBytes = port.files.get(firstEvidenceKeys[0]);
          const t3 = structuredClone(t2);
          t3.nodes.push(card('los-concept-d', 560, 240));
          t3.nodes[0].height = 640;
          const nextEntry = entryFor(t3, entry.id).entry;
          port.files.set(nextEntry.template_path, serializeBoard(t3));
          assert.equal((await refreshVia(controller, nextEntry)).ok, true);
          const allEvidenceKeys = [...port.files.keys()].filter((k) => k.includes('.evidence-'));
          assert.equal(allEvidenceKeys.length, 2, 'historical evidence preserved on disk alongside new settlement');
          assert.equal(port.files.get(firstEvidenceKeys[0]), firstEvidenceBytes);
        }

        // P2-05/P2-06: identical immutable evidence still requires durable
        // revalidation; repeated sync failure blocks settlement, and a clean
        // retry settles only after the boundary is re-established.
        {
          const { port, controller, entry } = await setup('module-p2-evidence');
          const preview = await controller.previewRefresh(entry);
          assert.equal(preview.ok, true, preview.reason);

          port.faults.push({ path: '*', op: 'evidence', kind: 'uncertain-durability' });
          const first = await controller.refreshBoard(
            entry, preview.templateText, preview.workingText, preview.ownershipText);
          assert.equal(first.ok, false);
          assert.equal(first.reasonCode, 'recovery-durability-unavailable');
          const evidenceKeys = [...port.files.keys()].filter((k) => k.includes('.evidence-'));
          assert.equal(evidenceKeys.length, 1, 'evidence bytes were actually published');
          const evidenceBytes = port.files.get(evidenceKeys[0]);
          assert.equal(port.files.has(settlementJournalPath(entry)), false,
            'no settlement journal may exist before evidence durability is established');
          assert.ok(sidecarOf(port, entry).pending_refresh,
            'the published pending ownership record remains for recovery');

          port.faults.push({ path: evidenceKeys[0], op: 'durability', kind: 'throw-before' });
          const second = await refreshVia(controller, entry);
          assert.equal(second.ok, false);
          assert.equal(second.reasonCode, 'recovery-durability-unavailable');
          assert.equal(port.files.get(evidenceKeys[0]), evidenceBytes,
            'identical evidence bytes are preserved across failed revalidation');
          assert.equal(port.files.has(settlementJournalPath(entry)), false);
          assert.ok(sidecarOf(port, entry).pending_refresh);

          assert.equal((await refreshVia(controller, entry)).ok, true);
          assertSettled(port, entry);
        }

        // J05: Previews and cancellations perform zero filesystem mutations
        {
          const { port, controller, entry } = await mkPending('module-j05',
            (p, e) => p.files.set(e.working_path, p.files.get(e.working_path) + ' '));
          const before = snapshot(port);
          const insp = await controller.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'none');
          const rPrev = await controller.previewReconciliation(entry);
          assert.equal(rPrev.ok, true);
          const mPrev = await controller.previewRefresh(entry);
          assert.equal(mPrev.ok, false);
          assert.equal(mPrev.reconcilable, true);
          assert.equal(snapshot(port), before, 'read-only inspection and previews never mutate files');
        }

        // J06: Persisted journal with invalid path, settlement_id mismatch, or missing evidence fails closed
        {
          const { port, controller, entry } = await setup('module-j06');
          assert.equal((await refreshVia(controller, entry)).ok, true);
          const jPath = settlementJournalPath(entry);
          const validJournal = JSON.parse(port.files.get(jPath));
          // Case 1: path traversal in evidence_path
          port.files.set(jPath, JSON.stringify({ ...validJournal, evidence_path: '../escape.json' }) + '\n');
          assert.equal((await controller.inspectBoardRecovery(entry)).kind, 'refused');
          assert.equal((await controller.openBoard(entry, null)).ok, false);
          // Case 2: tampered evidence content & mismatched settlement_id / missing evidence
          port.files.set(jPath, JSON.stringify(validJournal) + '\n');
          const origEvText = port.files.get(validJournal.evidence_path);
          const origEvObj = JSON.parse(origEvText);
          port.files.set(validJournal.evidence_path, JSON.stringify({
            ...origEvObj,
            expected_sidecar_text: origEvObj.expected_sidecar_text + ' ',
          }) + '\n');
          assert.equal((await controller.inspectBoardRecovery(entry)).kind, 'refused');
          assert.equal((await controller.openBoard(entry, null)).ok, false);
          port.files.set(validJournal.evidence_path, origEvText);
          port.files.set(jPath, JSON.stringify({ ...validJournal, settlement_id: 'f'.repeat(64) }) + '\n');
          assert.equal((await controller.inspectBoardRecovery(entry)).kind, 'refused');
          port.files.delete(validJournal.evidence_path);
          port.files.set(jPath, JSON.stringify(validJournal) + '\n');
          assert.equal((await controller.inspectBoardRecovery(entry)).kind, 'refused');
        }
      }

      // R09c: pre-write crash (board still at before ids + edit) must not
      // stamp the target template over before coordinates.
      {
        const { port, controller, entry } = await mkPending('module-open-r09c',
          (port, e) => port.files.set(e.working_path, port.files.get(e.working_path) + ' '));
        const beforeSha = sidecarOf(port, entry).template_sha256;
        const done = await controller.reconcileDivergedBoard(entry, sha(port.files.get(entry.working_path)));
        assert.equal(done.ok, true);
        const sc = sidecarOf(port, entry);
        assert.equal(sc.template_sha256, beforeSha, 'ambiguous generation keeps before template');
        assert.equal(sc.template_geometry, undefined, 'ambiguous generation clears template geometry');
      }
      // R09d: corrupt (non-JSON) working board fails closed, journal retained.
      {
        const { port, controller, entry } = await mkPending('module-open-r09d',
          (port, e) => port.files.set(e.working_path, 'not json'));
        const res = await controller.reconcileDivergedBoard(entry, sha('not json'));
        assert.equal(res.ok, false);
        assert.ok(sidecarOf(port, entry).pending_refresh);
      }

      // A03 (Mixed-generation 4-object two-refresh witness):
      // Legacy board (no template_geometry) refreshes across T2 -> T3:
      // 1) old-gen moved card stays preserved;
      // 2) old-gen card sitting at T2's default coords stays in geometry_uncertain_ids so T3 never snaps it;
      // 3) newly added T2 card left untouched reflows on T3;
      // 4) newly added T2 card moved by user before T3 stays preserved.
      {
        const port = makePort();
        const controller = new Controller(port);
        const g1 = {
          nodes: [
            group('los-group-domain-m', 0, 0, 920, 440),
            card('los-concept-moved', 40, 40),
            card('los-concept-coincident', 40, 240),
          ],
          edges: [],
        };
        const g2 = {
          nodes: [
            group('los-group-domain-m', 0, 0, 920, 440),
            card('los-concept-moved', 40, 40),
            card('los-concept-coincident', 40, 240), // matches legacy working coords!
            card('los-concept-untouched', 560, 40),
            card('los-concept-custom', 560, 240),
          ],
          edges: [],
        };
        const g3 = {
          nodes: [
            group('los-group-domain-m', 0, 0, 920, 740),
            card('los-concept-moved', 40, 40),
            card('los-concept-coincident', 200, 500), // moved in T3!
            card('los-concept-untouched', 560, 500), // moved in T3!
            card('los-concept-custom', 560, 240),
          ],
          edges: [],
        };
        const e1 = entryFor(g1, 'module-mixed-gen');
        port.files.set(e1.entry.template_path, e1.text);
        assert.equal((await controller.openBoard(e1.entry, e1.text)).action, 'created');
        // Downgrade to legacy sidecar (no template_geometry) & move one old-gen card:
        const legacyWorking = parseBoard(port.files.get(e1.entry.working_path));
        Object.assign(node(legacyWorking, 'los-concept-moved'), { x: 900, y: 900 });
        port.files.set(e1.entry.working_path, serializeBoard(legacyWorking));
        port.files.set(statePathOf(e1.entry), JSON.stringify({
          schema_version: 1,
          template_sha256: e1.entry.sha256,
          managed_ids: managedOf(g1),
        }) + '\n');

        // Refresh 1 against g2:
        const e2 = entryFor(g2, 'module-mixed-gen');
        port.files.set(e2.entry.template_path, e2.text);
        assert.equal((await refreshVia(controller, e2.entry)).ok, true);
        const sc1 = sidecarOf(port, e2.entry);
        assert.ok(sc1.geometry_uncertain_ids.includes('los-concept-moved'));
        assert.ok(sc1.geometry_uncertain_ids.includes('los-concept-coincident'));
        assert.equal(sc1.template_geometry['los-concept-coincident'], undefined, 'coincident old-gen stripped from template_geometry');
        assert.ok(sc1.template_geometry['los-concept-untouched'], 'new card receives measured baseline');
        assert.ok(sc1.template_geometry['los-concept-custom'], 'new card receives measured baseline');

        // Before Refresh 2, user customizes los-concept-custom while leaving los-concept-untouched untouched:
        const afterR1 = parseBoard(port.files.get(e2.entry.working_path));
        Object.assign(node(afterR1, 'los-concept-custom'), { x: 800, y: 300 });
        port.files.set(e2.entry.working_path, serializeBoard(afterR1));

        // Refresh 2 against g3:
        const e3 = entryFor(g3, 'module-mixed-gen');
        port.files.set(e3.entry.template_path, e3.text);
        assert.equal((await refreshVia(controller, e3.entry)).ok, true);
        const finalBoard = parseBoard(port.files.get(e3.entry.working_path));
        assert.deepEqual(box(node(finalBoard, 'los-concept-moved')), [900, 900, 320, 160]);
        assert.deepEqual(box(node(finalBoard, 'los-concept-coincident')), [40, 240, 320, 160],
          'old-gen card at T2 default coords must stay protected in T3');
        assert.deepEqual(box(node(finalBoard, 'los-concept-untouched')), [560, 500, 320, 160],
          'untouched T2 card reflows cleanly to T3');
        assert.deepEqual(box(node(finalBoard, 'los-concept-custom')), [800, 300, 320, 160],
          'user-customized T2 card stays at user coordinates');
      }

      // A04 + O01 + O02 + Canvas uniqueness: production object_evidence flow,
      // explicit opt-in adoption, forged/ambiguous refusal, and proposal tampering invalidation.
      {
        // Case A: Forged reserved node with modified text -> ambiguousIds non-empty, refused adoption
        {
          const { port, controller, entry } = await mkPending('module-open-a03',
            (port, e, { afterText }) => {
              const board = v22.parseBoard(afterText);
              const intended = board.nodes.find((n) => !sidecarOf(port, e).managed_ids.includes(n.id));
              const before = v22.parseBoard(port.files.get(e.working_path));
              if (intended) {
                const forged = { ...intended, text: 'externally authored' };
                port.files.set(e.working_path, v22.serializeBoard({ ...before, nodes: [...before.nodes, forged] }));
              }
            });
          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true);
          assert.equal(preview.adoptionCandidateIds.length, 0, 'presence alone must not verify ownership');
          assert.deepEqual(preview.ambiguousIds, ['los-concept-c'], 'non-vacuous ambiguous detection');
          const badAdopt = await controller.reconcileDivergedBoard(
            entry, preview.workingSha256, { approvedAdoptionIds: ['los-concept-c'] });
          assert.equal(badAdopt.ok, false, 'approving ambiguous id must refuse');
          const done = await controller.reconcileDivergedBoard(entry, preview.workingSha256);
          assert.equal(done.ok, true);
          assert.equal(sidecarOf(port, entry).managed_ids.includes('los-concept-c'), false);
        }

        // Case B: Production refreshBoard creates real object_evidence; interrupted at Step 3, user adds
        // a harmless note so workingSha is third digest while los-concept-c matches object_evidence.
        // O01: Unchecked (approvedAdoptionIds: []) -> stays unadopted even though object_evidence matches!
        {
          const { port, controller, entry } = await setup('module-o01');
          port.faults.push({ path: entry.working_path, op: 'process', kind: 'mutate-after' });
          assert.equal((await refreshVia(controller, entry)).ok, false);
          // Clean Canvas mutation to produce valid diverged JSON keeping los-concept-c identical to production write:
          const writtenBoard = v22.parseBoard(port.lastWritten.get(entry.working_path));
          writtenBoard.nodes.push(card('user-divergence-note', 99, 99));
          port.files.set(entry.working_path, serializeBoard(writtenBoard));

          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true, preview.reason);
          assert.deepEqual(preview.adoptionCandidateIds, ['los-concept-c']);
          assert.deepEqual(preview.ambiguousIds, []);
          assert.equal(preview.defaultPlan.settledSidecar.managed_ids.includes('los-concept-c'), false,
            'O01 default plan must not auto-adopt candidates');
          const noAdoptPrep = controller.prepareReconciliationProposal(preview, { approvedAdoptionIds: [] });
          assert.equal(noAdoptPrep.ok, true);
          const doneNoAdopt = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: [] }, noAdoptPrep.proposal);
          assert.equal(doneNoAdopt.ok, true, doneNoAdopt.reason);
          assert.equal(sidecarOf(port, entry).managed_ids.includes('los-concept-c'), false,
            'O01 matching staged object without explicit approval stays unadopted');
        }

        // Case C: Explicit candidate approval + O02 proposal/external modification invalidation + N04
        {
          const { port, controller, entry } = await setup('module-o02');
          port.faults.push({ path: entry.working_path, op: 'process', kind: 'mutate-after' });
          assert.equal((await refreshVia(controller, entry)).ok, false);
          const writtenBoard = v22.parseBoard(port.lastWritten.get(entry.working_path));
          writtenBoard.nodes.push(card('user-note-o02', 55, 55));
          port.files.set(entry.working_path, serializeBoard(writtenBoard));

          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true);
          const approvedPrep = controller.prepareReconciliationProposal(
            preview, { approvedAdoptionIds: ['los-concept-c'] });
          assert.equal(approvedPrep.ok, true);

          // O02a: Mutated proposedSidecarSha256 invalidates approval
          const tamperedProposal = { ...approvedPrep.proposal, proposedSidecarSha256: 'f'.repeat(64) };
          const rejectedTamper = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: ['los-concept-c'] }, tamperedProposal);
          assert.equal(rejectedTamper.ok, false, 'O02 mutated proposed ownership must be rejected');

          // O02b: Mutated preview.defaultPlan invalidates approval
          const mutatedPreview = {
            ...preview,
            defaultPlan: { ...preview.defaultPlan, settledSidecarSha256: 'e'.repeat(64) },
          };
          const rejectedPreviewTamper = await controller.applyReconciliation(
            mutatedPreview, { approvedAdoptionIds: ['los-concept-c'] }, approvedPrep.proposal);
          assert.equal(rejectedPreviewTamper.ok, false, 'O02 mutated preview ownership must be rejected');

          // N04: External Canvas edit after opening modal invalidates stale approval
          const preEditWorking = port.files.get(entry.working_path);
          const editedBoard = v22.parseBoard(preEditWorking);
          editedBoard.nodes.push(card('user-late-edit', 10, 10));
          port.files.set(entry.working_path, serializeBoard(editedBoard));
          const staleApply = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: ['los-concept-c'] }, approvedPrep.proposal);
          assert.equal(staleApply.ok, false, 'N04 external canvas edit after modal preview must refuse');
          port.files.set(entry.working_path, preEditWorking);

          // Valid apply succeeds & keeps surviving pre-existing nodes in geometry_uncertain_ids:
          const applied = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: ['los-concept-c'] }, approvedPrep.proposal);
          assert.equal(applied.ok, true, applied.reason);
          const finalSc = sidecarOf(port, entry);
          assert.equal(finalSc.managed_ids.includes('los-concept-c'), true);
          assert.ok(finalSc.geometry_uncertain_ids.includes('los-concept-b'),
            'surviving pre-existing card kept in geometry_uncertain_ids instead of global after_template_geometry promotion');
          assert.equal(finalSc.template_geometry['los-concept-b'], undefined);
          assert.ok(finalSc.template_geometry['los-concept-c'], 'explicitly adopted new card retains template geometry');
        }

        // Case D: Duplicate working Canvas node IDs & kind mismatch (node vs edge) fail closed in previewReconciliation
        {
          const { port, controller, entry } = await setup('module-dup-canvas');
          port.faults.push({ path: entry.working_path, op: 'process', kind: 'mutate-after' });
          assert.equal((await refreshVia(controller, entry)).ok, false);
          const writtenBoard = v22.parseBoard(port.lastWritten.get(entry.working_path));
          const dupBoard = structuredClone(writtenBoard);
          dupBoard.nodes.push(structuredClone(dupBoard.nodes[0]));
          port.files.set(entry.working_path, serializeBoard(dupBoard));
          const dupPreview = await controller.previewReconciliation(entry);
          assert.equal(dupPreview.ok, false, 'duplicate Canvas ids must refuse before lookup map overwrite');

          // Kind mismatch: replace los-concept-c node with an edge sharing the same id -> classified ambiguous, not candidate
          const edgeSpoof = structuredClone(writtenBoard);
          edgeSpoof.nodes = edgeSpoof.nodes.filter((n) => n.id !== 'los-concept-c');
          edgeSpoof.edges.push({ id: 'los-concept-c', fromNode: 'los-concept-a', toNode: 'los-concept-b' });
          port.files.set(entry.working_path, serializeBoard(edgeSpoof));
          const kindPreview = await controller.previewReconciliation(entry);
          assert.equal(kindPreview.ok, true);
          assert.deepEqual(kindPreview.adoptionCandidateIds, []);
          assert.deepEqual(kindPreview.ambiguousIds, ['los-concept-c']);
        }
      }
      // R05: sidecar changes during recovery (CAS refusal) -> no open.
      {
        const { port, controller, entry, opens } = await mkPending('module-open-r05');
        port.faults.push({ path: statePathOf(entry), kind: 'refuse' });
        const res = await controller.openBoard(entry, null);
        assert.equal(res.ok, false);
        assert.equal(opens(), 0);
      }
      // R09a: malformed ownership -> explicit refusal, no open.
      {
        const { port, controller, entry, opens } = await mkPending('module-open-r09');
        port.files.set(statePathOf(entry), 'not json\n');
        const res = await controller.openBoard(entry, null);
        assert.equal(res.ok, false);
        assert.match(res.reason, /ownership cannot be verified/);
        assert.equal(opens(), 0);
      }
      // R09b: missing ownership -> opens as unmanaged; nothing fabricated.
      {
        const port = makePort();
        const controller = new Controller(port);
        const one = entryFor(t1, 'module-open-r09b');
        port.files.set(one.entry.working_path, one.text);
        const res = await controller.openBoard(one.entry, one.text);
        assert.equal(res.action, 'opened');
        assert.equal(port.files.has(statePathOf(one.entry)), false);
      }
      // R01: clean sidecar opens normally (covered by every setup above, and
      // explicitly here with a settled sidecar and no pending record).
      {
        const { port, controller, entry, opens } = await mkPending('module-open-r01',
          (port, e) => {
            const sc = sidecarOf(port, e);
            delete sc.pending_refresh;
            port.files.set(statePathOf(e), JSON.stringify(sc) + '\n');
          });
        const res = await controller.openBoard(entry, null);
        assert.equal(res.action, 'opened');
        assert.equal(opens(), 1);
      }

      // RF2-P1..P11: terminal observation and transition across interruption
      // boundaries. Every witness drives the production BoardController through
      // the shared terminal helper; faults fire at real persistence boundaries.
      {
        const mkRecoveryState = async (id, boundary) => {
          const { port, controller, entry } = await mkPending(id,
            (p, e, { afterText }) => p.files.set(e.working_path, afterText));
          if (boundary === 'before-sidecar') {
            port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'throw-before' });
            await assert.rejects(() => controller.openBoard(entry, null), /disk full/);
          } else {
            // Skip the prepared-journal publication; refuse the terminal finalization.
            port.faults.push({ path: settlementJournalPath(entry), op: 'journal', kind: 'refuse', skip: 1 });
            const crashed = await controller.openBoard(entry, null);
            assert.equal(crashed.ok, false);
            assert.equal(crashed.reasonCode, 'active-settlement-journal');
          }
          const restarted = new Controller(port);
          const insp = await restarted.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'needs-recovery');
          assert.equal(insp.action,
            boundary === 'before-sidecar' ? 'complete-prepared' : 'finalize-verified');
          return { port, controller: restarted, entry };
        };
        const addLateNote = (port, entry) => {
          const board = parseBoard(port.files.get(entry.working_path));
          board.nodes.push(card('user-late-note', 1234, 0));
          port.files.set(entry.working_path, serializeBoard(board));
          return port.files.get(entry.working_path);
        };
        const thirdSidecar = (port, entry, nibble) => JSON.stringify({
          ...sidecarOf(port, entry), template_sha256: nibble.repeat(64),
        }) + '\n';

        // RF2-P1: a Canvas edit landing while durability is established is
        // detected by re-observation; the terminal CAS never runs.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p1', 'after-sidecar');
          const before = port.files.get(entry.working_path);
          port.faults.push({
            path: statePathOf(entry), op: 'durability', kind: 'mutate-after',
            afterWrite: () => addLateNote(port, entry),
          });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(res.reasonCode, 'active-settlement-journal');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
          assert.notEqual(port.files.get(entry.working_path), before, 'late edit preserved');
          // Later recovery discovers the diverged Canvas, restores the pending
          // ownership record and marks the settlement reverted; the divergence is
          // disclosed as reconcilable instead of opening a stale board.
          const later = await controller.openBoard(entry, null);
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'reverted');
          assert.ok(sidecarOf(port, entry).pending_refresh, 'pending ownership restored for reconciliation');
          assert.equal(later.ok, false);
          assert.equal(later.reasonCode, 'diverged-pending-refresh');
          assert.equal(later.reconcilable, true);
        }

        // RF2-P2: a Canvas edit landing during terminal publication is ordinary
        // post-settlement editing: the journal finalizes and the edit survives.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p2', 'after-sidecar');
          let edited = null;
          port.faults.push({
            path: settlementJournalPath(entry), op: 'journal',
            afterWrite: () => { edited = addLateNote(port, entry); },
          });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.action, 'opened');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
          assert.equal(port.files.get(entry.working_path), edited, 'late edit preserved');
          assert.equal(sidecarOf(port, entry).pending_refresh, undefined);
        }

        // RF2-P3: ownership changing while durability is established is refused
        // and the unexpected third state is never overwritten.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p3', 'after-sidecar');
          const third = thirdSidecar(port, entry, 'd');
          port.faults.push({
            path: statePathOf(entry), op: 'durability', kind: 'mutate-after',
            afterWrite: () => port.files.set(statePathOf(entry), third),
          });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(res.reasonCode, 'active-settlement-journal');
          assert.equal(port.files.get(statePathOf(entry)), third, 'third ownership state preserved');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
        }

        // RF2-P4: ownership changing right after the journal CAS publishes is
        // reported as uncertainty (journal terminal), never as success.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p4', 'after-sidecar');
          const third = thirdSidecar(port, entry, 'e');
          port.faults.push({
            path: settlementJournalPath(entry), op: 'journal',
            afterWrite: () => port.files.set(statePathOf(entry), third),
          });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(res.reasonCode, 'active-settlement-journal');
          assert.match(res.reason, /ownership changed/i);
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
          assert.equal(port.files.get(statePathOf(entry)), third, 'third ownership state preserved');
        }

        // RF2-P5: a rollback publication that reports uncertain durability is
        // recoverable: the journal stays prepared and a restart completes it.
        {
          const { port, entry } = await mkPending('module-rf2-p5',
            (p, e, { afterText }) => p.files.set(e.working_path, afterText));
          port.faults.push({
            path: statePathOf(entry), op: 'sidecar',
            afterWrite: (files) => files.set(entry.working_path, files.get(entry.working_path) + ' '),
          });
          port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'refuse' });
          const controller = new Controller(port);
          const first = await controller.openBoard(entry, null);
          assert.equal(first.ok, false);
          assert.equal(first.reasonCode, 'active-settlement-journal');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
          assert.equal(sidecarOf(port, entry).pending_refresh, undefined,
            'settled ownership waits for rollback');
          assert.ok(sidecarOf(port, entry).managed_ids.includes('los-concept-c'), 'after-state ownership is published');

          port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'uncertain-durability' });
          const restarted = new Controller(port);
          const second = await restarted.openBoard(entry, null);
          assert.equal(second.ok, false);
          assert.equal(second.reasonCode, 'recovery-durability-unavailable');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
          // The restore publication is present; the next recovery marks reverted
          // and discloses the diverged Canvas as reconcilable.
          const third = await restarted.openBoard(entry, null);
          assert.equal(third.ok, false);
          assert.equal(third.reasonCode, 'diverged-pending-refresh');
          assert.equal(third.reconcilable, true);
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'reverted');
        }

        // RF2-P6: restart across an uncertain terminal publication point.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p6', 'after-sidecar');
          port.faults.push({ path: settlementJournalPath(entry), op: 'journal', kind: 'uncertain-durability' });
          port.faults.push({ path: settlementJournalPath(entry), op: 'durability', kind: 'throw-before' });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(res.reasonCode, 'recovery-durability-unavailable');
          // A completed journal whose artifacts cannot be re-durable-ized is not
          // reported clean: opening refuses until durability is re-established.
          port.faults.push({ path: '*', op: 'durability', kind: 'throw-before' });
          const blocked = await new Controller(port).openBoard(entry, null);
          assert.equal(blocked.ok, false);
          assert.equal(blocked.reasonCode, 'recovery-durability-unavailable');
          const restarted = new Controller(port);
          const insp = await restarted.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'completed-journal');
          assert.equal(insp.phase, 'verified');
          assert.equal((await restarted.openBoard(entry, null)).action, 'opened');
        }

        // RF2-P7: ordinary editing after completed settlement never has to
        // retain the historical working digest.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p7', 'after-sidecar');
          assert.equal((await controller.openBoard(entry, null)).action, 'opened');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
          addLateNote(port, entry);
          const insp = await controller.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'completed-journal');
          assert.equal((await controller.openBoard(entry, null)).action, 'opened');
          assert.equal((await controller.previewRefresh(entry)).ok, true);
        }

        // RF2-P8: inspection and previews stay strictly read-only with an active journal.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p8', 'before-sidecar');
          const frozen = snapshot(port);
          assert.equal((await controller.inspectBoardRecovery(entry)).action, 'complete-prepared');
          const preview = await controller.previewRefresh(entry);
          assert.equal(preview.ok, false);
          assert.equal(preview.reasonCode, 'active-settlement-journal');
          assert.equal((await controller.previewReconciliation(entry)).ok, false);
          assert.equal(snapshot(port), frozen);
        }

        // RF2-P9: a real terminal publication followed by a sync failure is made
        // durable in place, without publishing the journal twice.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p9', 'after-sidecar');
          let journalWrites = 0;
          const realJournal = port.replaceRecoveryJournal;
          port.replaceRecoveryJournal = async (p, e, n, opts) => {
            journalWrites += 1;
            return realJournal(p, e, n, opts);
          };
          port.faults.push({ path: settlementJournalPath(entry), op: 'journal', kind: 'uncertain-durability' });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.action, 'opened');
          assert.equal(journalWrites, 1, 'no second journal publication after uncertain durability');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
        }

        // RF2-P10: evidence changing between inspection and durability refuses the
        // terminal transition and preserves the altered bytes untouched.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p10', 'after-sidecar');
          const journal = JSON.parse(port.files.get(settlementJournalPath(entry)));
          const tampered = '{"schema_version":1,"kind":"atlas-settlement-evidence","tampered":true}\n';
          port.faults.push({
            path: journal.evidence_path, op: 'durability', kind: 'mutate-after',
            afterWrite: () => port.files.set(journal.evidence_path, tampered),
          });
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.equal(res.reasonCode, 'active-settlement-journal');
          assert.equal(port.files.get(journal.evidence_path), tampered, 'immutable evidence not overwritten');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared');
        }

        // RF2-P11: historical terminal journal + newer pending refresh stays a
        // legitimate combination and the new refresh settles normally.
        {
          const { port, entry, controller } = await mkRecoveryState('module-rf2-p11', 'after-sidecar');
          assert.equal((await controller.openBoard(entry, null)).action, 'opened');
          const settledWorking = port.files.get(entry.working_path);
          const sc = sidecarOf(port, entry);
          const edited = parseBoard(settledWorking);
          edited.nodes.push(card('user-post-note', 1500, 0));
          const editedText = serializeBoard(edited);
          port.files.set(statePathOf(entry), JSON.stringify({
            ...sc,
            pending_refresh: {
              before_working_sha256: sha(settledWorking),
              after_working_sha256: sha(editedText),
              target_template_sha256: entry.sha256,
              after_managed_ids: sc.managed_ids,
              after_template_geometry: sc.template_geometry,
            },
          }) + '\n');
          port.files.set(entry.working_path, editedText);
          const insp = await controller.inspectBoardRecovery(entry);
          assert.equal(insp.kind, 'completed-journal');
          assert.equal((await controller.openBoard(entry, null)).action, 'opened');
          assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'verified');
          assert.equal(sidecarOf(port, entry).pending_refresh, undefined);
          assert.ok(node(parseBoard(port.files.get(entry.working_path)), 'user-post-note'));
        }
      }

      // O03-O10: ownership authorization, owner decision A3, strict parsing and
      // conservative geometry (plan §9 P4a/P4b/P4c).
      {
        // A pending refresh interrupted after the working write, then a user edit
        // that makes the working digest a third value (reconciliation territory).
        const divergedBoard = async (id) => {
          const { port, controller, entry } = await setup(id);
          port.faults.push({ path: entry.working_path, op: 'process', kind: 'mutate-after' });
          assert.equal((await refreshVia(controller, entry)).ok, false);
          const written = parseBoard(port.lastWritten.get(entry.working_path));
          written.nodes.push(card('user-divergence-note', 99, 99));
          port.files.set(entry.working_path, serializeBoard(written));
          return { port, controller, entry };
        };

        // O03: a proposal reviewed for one board is refused on another board.
        {
          const a = await divergedBoard('module-o03-a');
          const b = await divergedBoard('module-o03-b');
          const previewA = await a.controller.previewReconciliation(a.entry);
          assert.equal(previewA.ok, true, previewA.reason);
          const prepA = a.controller.prepareReconciliationProposal(previewA, { approvedAdoptionIds: [] });
          assert.equal(prepA.ok, true, prepA.reason);
          const previewB = await b.controller.previewReconciliation(b.entry);
          assert.equal(previewB.ok, true, previewB.reason);
          const res = await b.controller.applyReconciliation(
            previewB, { approvedAdoptionIds: [] }, prepA.proposal);
          assert.equal(res.ok, false, 'cross-board proposal reuse must be refused');
          assert.match(res.reason, /Proposed reconciliation ownership changed/);
          assert.ok(sidecarOf(b.port, b.entry).pending_refresh, 'nothing settled on the other board');
        }

        // O04: approving reserved-object adoption without an explicitly reviewed
        // proposal is refused before anything is written.
        {
          const { port, controller, entry } = await divergedBoard('module-o04');
          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true, preview.reason);
          assert.ok(preview.adoptionCandidateIds.includes('los-concept-c'));
          const frozen = snapshot(port);
          const res = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: ['los-concept-c'] }, undefined);
          assert.equal(res.ok, false);
          assert.match(res.reason, /explicitly reviewed proposal/);
          assert.equal(snapshot(port), frozen, 'refusal performs zero writes');
        }

        // O05 + O06 + O07: absent old ids leave managed ownership; unapproved
        // reserved objects stay untouched and unowned; opening succeeds and the
        // next managed refresh refuses with actionable manual-resolution copy.
        {
          const { port, controller, entry } = await mkPending('module-o05',
            (p, e, { afterText }) => p.files.set(e.working_path, afterText));
          const after = parseBoard(port.files.get(entry.working_path));
          after.nodes = after.nodes.filter((n) => n.id !== 'los-concept-b');
          after.nodes.push(card('user-removed-b-note', 77, 77));
          port.files.set(entry.working_path, serializeBoard(after));

          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true, preview.reason);
          assert.deepEqual(preview.establishedIds, ['los-group-domain-m', 'los-concept-a']);
          assert.deepEqual([...preview.defaultPlan.targetManagedIds].sort(),
            ['los-concept-a', 'los-group-domain-m'], 'O05 absent old ids are not retained');
          const prep = controller.prepareReconciliationProposal(preview, { approvedAdoptionIds: [] });
          assert.equal(prep.ok, true, prep.reason);
          const applied = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: [] }, prep.proposal);
          assert.equal(applied.ok, true, applied.reason);
          const settledSc = sidecarOf(port, entry);
          assert.equal(settledSc.managed_ids.includes('los-concept-b'), false, 'O05 absent id excluded');
          assert.equal(settledSc.managed_ids.includes('los-concept-c'), false, 'O06 unapproved reserved object not adopted');
          assert.ok(node(parseBoard(port.files.get(entry.working_path)), 'los-concept-c'),
            'O06 unapproved reserved object untouched on Canvas');

          assert.equal((await controller.openBoard(entry, null)).action, 'opened', 'O07 opening still succeeds');
          const refused = await controller.previewRefresh(entry);
          assert.equal(refused.ok, false, 'O07 managed refresh truthfully refuses');
          assert.match(refused.reason, /unowned reserved object: los-concept-c/);
          assert.match(refused.reason, /ordinary non-reserved Canvas card/);
          assert.ok(sidecarOf(port, entry).pending_refresh === undefined, 'O07 refusal writes nothing');
        }

        // O08: strict JSON at authoritative boundaries — duplicate keys and
        // non-finite numbers are refused even though JSON.parse would accept them.
        {
          const { port, controller, entry } = await setup('module-o08');
          const scText = port.files.get(statePathOf(entry));
          const dupSidecar = scText.replace('"schema_version":1', '"schema_version":1,"schema_version":1');
          assert.equal(parseSidecar(dupSidecar), null, 'duplicate sidecar key refused');
          port.files.set(statePathOf(entry), dupSidecar);
          const res = await controller.openBoard(entry, null);
          assert.equal(res.ok, false);
          assert.match(res.reason, /ownership cannot be verified/);

          assert.equal(parseBoard('{"nodes":[],"edges":[],"scale":1e999}'), null,
            'non-finite board number refused');
          assert.equal(parseBoard('{"nodes":[],"nodes":[],"edges":[]}'), null,
            'duplicate board key refused');

          // A prepared journal with a duplicate key is refused by inspection.
          const crash = await mkPending('module-o08-journal',
            (p, e, { afterText }) => p.files.set(e.working_path, afterText));
          crash.port.faults.push({ path: statePathOf(crash.entry), op: 'sidecar', kind: 'throw-before' });
          await assert.rejects(() => crash.controller.openBoard(crash.entry, null), /disk full/);
          const journalText = crash.port.files.get(settlementJournalPath(crash.entry));
          crash.port.files.set(settlementJournalPath(crash.entry),
            journalText.replace('"phase":"prepared"', '"phase":"prepared","phase":"prepared"'));
          const insp = await crash.controller.inspectBoardRecovery(crash.entry);
          assert.equal(insp.kind, 'refused');
        }

        // O09: self-consistent hashes do not authorize ownership — evidence whose
        // kind contradicts the reserved identity namespace is refused.
        {
          const { port, controller, entry } = await divergedBoard('module-o09');
          const sc = sidecarOf(port, entry);
          assert.ok(sc.pending_refresh.object_evidence.some((row) => row.id === 'los-concept-c'));
          sc.pending_refresh.object_evidence = sc.pending_refresh.object_evidence.map((row) =>
            (row.id === 'los-concept-c' ? { ...row, kind: 'edge' } : row));
          port.files.set(statePathOf(entry), JSON.stringify(sc) + '\n');
          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, false, 'kind/prefix contradiction is not authorized evidence');
          assert.ok(sidecarOf(port, entry).pending_refresh, 'evidence left untouched');
        }

        // O10: geometry uncertainty created by a reconciliation persists across
        // consecutive refreshes; the customized card never receives invented
        // previous-template geometry.
        {
          const { port, controller, entry } = await divergedBoard('module-o10');
          const preview = await controller.previewReconciliation(entry);
          assert.equal(preview.ok, true, preview.reason);
          const prep = controller.prepareReconciliationProposal(preview, { approvedAdoptionIds: [] });
          assert.equal(prep.ok, true, prep.reason);
          const applied = await controller.applyReconciliation(
            preview, { approvedAdoptionIds: [] }, prep.proposal);
          assert.equal(applied.ok, true, applied.reason);
          const reconciled = sidecarOf(port, entry);
          assert.ok(reconciled.geometry_uncertain_ids.includes('los-concept-a'),
            'reconciliation records surviving pre-existing geometry as uncertain');

          // The unapproved reserved object stays untouched on Canvas; remove it
          // with an ordinary edit so a managed refresh is permitted again.
          const moved = parseBoard(port.files.get(entry.working_path));
          moved.nodes = moved.nodes.filter((n) => n.id !== 'los-concept-c');
          Object.assign(node(moved, 'los-concept-a'), { x: 2222, y: 1111 });
          port.files.set(entry.working_path, serializeBoard(moved));

          for (const round of [1, 2]) {
            const refreshed = await refreshVia(controller, entry);
            assert.equal(refreshed.ok, true, `refresh ${round}: ${refreshed.reason}`);
            const sc = sidecarOf(port, entry);
            assert.ok(sc.geometry_uncertain_ids.includes('los-concept-a'),
              `O10 uncertainty persists (refresh ${round})`);
            assert.equal(sc.template_geometry['los-concept-a'], undefined,
              `O10 no invented template geometry (refresh ${round})`);
            assert.deepEqual(
              box(node(parseBoard(port.files.get(entry.working_path)), 'los-concept-a')),
              [2222, 1111, 320, 160], `O10 working geometry preserved (refresh ${round})`);
          }
        }

        // F7.1: Persisted settlement evidence authority rederivation — internally
        // self-consistent hashes and intent digests cannot authorize an ownership
        // transition contradicted by pending refresh or working Canvas state.
        {
          const canonicalJson = (v) => {
            if (v === null || typeof v !== 'object') return JSON.stringify(v);
            if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
            const ks = Object.keys(v).sort();
            return `{${ks.map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
          };
          const writeSelfConsistentPrepared = (port, entry, settlementKind, expectedWorkingSha, expectedSidecarText, settledSidecarText, reviewedReconciliation) => {
            const expectedSidecarSha = sha(expectedSidecarText);
            const settledSidecarSha = sha(settledSidecarText);
            const scPath = statePathOf(entry);
            const intentPayload = {
              board_kind: entry.kind,
              board_id: entry.id,
              working_path: entry.working_path,
              sidecar_path: scPath,
              settlement_kind: settlementKind,
              expected_working_sha256: expectedWorkingSha,
              expected_sidecar_sha256: expectedSidecarSha,
              settled_sidecar_sha256: settledSidecarSha,
              expected_sidecar_text: expectedSidecarText,
              settled_sidecar_text: settledSidecarText,
              ...(reviewedReconciliation !== undefined ? { reviewed_reconciliation: reviewedReconciliation } : {}),
            };
            const settlementId = sha(canonicalJson(intentPayload));
            const evPath = `boards/atlas/.state/${entry.kind}/${entry.id}.evidence-${settlementId}.json`;
            const evidenceRecord = {
              schema_version: 1,
              kind: 'atlas-settlement-evidence',
              ...intentPayload,
              settlement_id: settlementId,
            };
            const journalRecord = {
              schema_version: 1,
              kind: 'atlas-settlement-journal',
              board_kind: entry.kind,
              board_id: entry.id,
              working_path: entry.working_path,
              sidecar_path: scPath,
              evidence_path: evPath,
              settlement_id: settlementId,
              settlement_kind: settlementKind,
              phase: 'prepared',
              expected_working_sha256: expectedWorkingSha,
              expected_sidecar_sha256: expectedSidecarSha,
              settled_sidecar_sha256: settledSidecarSha,
            };
            port.files.set(evPath, JSON.stringify(evidenceRecord) + '\n');
            port.files.set(settlementJournalPath(entry), JSON.stringify(journalRecord) + '\n');
            return { settlementId, evPath, journalRecord };
          };

          // F7.1a: Automatic promote-after with internally valid hashes but an
          // unauthorized extra managed id (`los-concept-forged`) is refused before
          // ownership publication.
          {
            const { port, entry } = await mkPending('module-f71-auto',
              (p, e, { afterText }) => p.files.set(e.working_path, afterText));
            port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'throw-before' });
            await assert.rejects(() => new Controller(port).openBoard(entry, null), /disk full/);
            const controller = new Controller(port);
            const origSidecarText = port.files.get(statePathOf(entry));
            const origJournal = JSON.parse(port.files.get(settlementJournalPath(entry)));
            const origEv = JSON.parse(port.files.get(origJournal.evidence_path));
            const forgedSettled = JSON.parse(origEv.settled_sidecar_text);
            forgedSettled.managed_ids = [...forgedSettled.managed_ids, 'los-concept-forged'];
            const forgedSettledText = JSON.stringify(forgedSettled) + '\n';
            assert.notEqual(parseSidecar(forgedSettledText), null, 'forged settled sidecar remains structurally valid');
            writeSelfConsistentPrepared(
              port, entry, 'promote-after', origJournal.expected_working_sha256,
              origSidecarText, forgedSettledText, undefined,
            );
            let sidecarReplaced = false;
            const realReplace = port.replaceOwnershipSidecar;
            port.replaceOwnershipSidecar = async (...a) => {
              sidecarReplaced = true;
              return realReplace(...a);
            };
            const insp = await controller.inspectBoardRecovery(entry);
            assert.equal(insp.kind, 'refused');
            assert.equal(insp.reasonCode, 'active-settlement-journal');
            const opened = await controller.openBoard(entry, null);
            assert.equal(opened.ok, false);
            assert.equal(opened.reasonCode, 'active-settlement-journal');
            assert.equal(sidecarReplaced, false, 'refusal occurs before any ownership publication');
            assert.equal(port.files.get(statePathOf(entry)), origSidecarText);
          }

          // F7.1b: Reviewed-divergence with internally self-consistent hashes &
          // reviewed_identity_sha256 claiming adoption of an altered/ambiguous
          // reserved object on Canvas is refused by production recovery.
          {
            const { port, controller, entry } = await divergedBoard('module-f71-reviewed');
            // Tamper `los-concept-c` on the working Canvas so it no longer matches
            // `pending_refresh.object_evidence` (making it ambiguous, never adoptable).
            const workingBoard = parseBoard(port.files.get(entry.working_path));
            node(workingBoard, 'los-concept-c').text = '**Tampered unverified content**';
            const tamperedWorkingText = serializeBoard(workingBoard);
            port.files.set(entry.working_path, tamperedWorkingText);
            const tamperedWorkingSha = sha(tamperedWorkingText);
            const pendingText = port.files.get(statePathOf(entry));
            const pendingSc = parseSidecar(pendingText);

            // Real preview confirms `los-concept-c` is ambiguous, not an adoption candidate.
            const realPreview = await controller.previewReconciliation(entry);
            assert.equal(realPreview.ok, true);
            assert.deepEqual(realPreview.adoptionCandidateIds, []);
            assert.ok(realPreview.ambiguousIds.includes('los-concept-c'));

            // Now forge a completely self-consistent prepared journal + evidence
            // claiming `los-concept-c` was an approved adoption candidate, with
            // matching reviewed_identity_sha256, settled_sidecar_sha256, and settlement_id.
            const forgedTargetManaged = [...realPreview.establishedIds, 'los-concept-c'];
            const forgedUncertain = [...new Set([
              ...realPreview.establishedIds.filter((id) => !id.startsWith('los-rel-')),
            ])].sort();
            const forgedGeom = { 'los-concept-c': pendingSc.pending_refresh.after_template_geometry['los-concept-c'] };
            const forgedSettledObj = {
              schema_version: 1,
              template_sha256: pendingSc.pending_refresh.target_template_sha256,
              managed_ids: forgedTargetManaged,
              template_geometry: forgedGeom,
              geometry_uncertain_ids: forgedUncertain,
            };
            const forgedSettledText = JSON.stringify(forgedSettledObj) + '\n';
            const forgedSettledSha = sha(forgedSettledText);
            const forgedReviewedIdentity = sha(canonicalJson({
              boardKind: entry.kind,
              boardId: entry.id,
              workingPath: entry.working_path,
              sidecarPath: statePathOf(entry),
              workingSha256: tamperedWorkingSha,
              sidecarSha256: sha(pendingText),
              establishedIds: realPreview.establishedIds,
              adoptionCandidateIds: ['los-concept-c'],
              approvedAdoptionIds: ['los-concept-c'],
              ambiguousIds: realPreview.ambiguousIds.filter((id) => id !== 'los-concept-c'),
              authoredIds: realPreview.authoredIds,
              geometryUncertainIds: forgedUncertain,
              targetManagedIds: forgedTargetManaged,
              targetTemplateSha256: pendingSc.pending_refresh.target_template_sha256,
              proposedSidecarSha256: forgedSettledSha,
            }));
            const forgedReviewed = {
              established_ids: realPreview.establishedIds,
              adoption_candidate_ids: ['los-concept-c'],
              approved_adoption_ids: ['los-concept-c'],
              ambiguous_ids: realPreview.ambiguousIds.filter((id) => id !== 'los-concept-c'),
              authored_ids: realPreview.authoredIds,
              geometry_uncertain_ids: forgedUncertain,
              reviewed_identity_sha256: forgedReviewedIdentity,
            };
            writeSelfConsistentPrepared(
              port, entry, 'reviewed-divergence', tamperedWorkingSha,
              pendingText, forgedSettledText, forgedReviewed,
            );

            let sidecarWrites = 0;
            const realReplace = port.replaceOwnershipSidecar;
            port.replaceOwnershipSidecar = async (...a) => {
              sidecarWrites += 1;
              return realReplace(...a);
            };
            const insp = await controller.inspectBoardRecovery(entry);
            assert.equal(insp.kind, 'refused', 'forged reviewed adoption against mismatched Canvas bytes must refuse');
            assert.equal(insp.reasonCode, 'active-settlement-journal');
            const opened = await controller.openBoard(entry, null);
            assert.equal(opened.ok, false);
            assert.equal(opened.reasonCode, 'active-settlement-journal');
            assert.equal(sidecarWrites, 0, 'no ownership write attempted');
            assert.equal(port.files.get(statePathOf(entry)), pendingText);
          }

          // F7.1c: Completed historical reviewed-divergence journal stays valid
          // after ordinary post-settlement user Canvas edits without requiring
          // current Canvas to match historical expected_working_sha256.
          {
            const { port, controller, entry } = await divergedBoard('module-f71-historical');
            const preview = await controller.previewReconciliation(entry);
            assert.equal(preview.ok, true);
            const prep = controller.prepareReconciliationProposal(
              preview, { approvedAdoptionIds: ['los-concept-c'] });
            assert.equal(prep.ok, true);
            const applied = await controller.applyReconciliation(
              preview, { approvedAdoptionIds: ['los-concept-c'] }, prep.proposal);
            assert.equal(applied.ok, true);
            const histJournal = JSON.parse(port.files.get(settlementJournalPath(entry)));
            assert.equal(histJournal.phase, 'verified');
            const histEvBytes = port.files.get(histJournal.evidence_path);

            const postBoard = parseBoard(port.files.get(entry.working_path));
            postBoard.nodes.push(card('user-late-note', 1234, 0));
            port.files.set(entry.working_path, serializeBoard(postBoard));
            assert.notEqual(sha(port.files.get(entry.working_path)), histJournal.expected_working_sha256);
            const insp = await controller.inspectBoardRecovery(entry);
            assert.equal(insp.kind, 'completed-journal');
            assert.equal(insp.phase, 'verified');
            assert.equal((await controller.openBoard(entry, null)).action, 'opened');
            assert.equal(port.files.get(histJournal.evidence_path), histEvBytes, 'immutable historical evidence preserved');
          }

          // F7.2-AbortBoundary: Step 4 and Step 5 aborts route through
          // `finalizeTerminalTransition`, so a concurrent ownership mutation during
          // abort durability/beforeCommit cannot mark `'reverted'` from stale
          // observations (journal stays `'prepared'`, third ownership state intact).
          {
            const { port, controller, entry } = await mkPending('module-f72-step5',
              (p, e, { afterText }) => p.files.set(e.working_path, afterText));
            const thirdSc = JSON.stringify({
              ...sidecarOf(port, entry),
              template_sha256: 'e'.repeat(64),
            }) + '\n';
            port.faults.push({ path: statePathOf(entry), op: 'sidecar', kind: 'refuse' });
            port.faults.push({
              path: settlementJournalPath(entry),
              op: 'journal',
              skip: 1, // skip Step 3 'prepared', fire on Step 5 abort 'reverted' beforeCommit
              beforeCommit: (f) => f.set(statePathOf(entry), thirdSc),
            });
            const res = await controller.openBoard(entry, null);
            assert.equal(res.ok, false);
            assert.equal(JSON.parse(port.files.get(settlementJournalPath(entry))).phase, 'prepared',
              'stale Step 5 abort observation must not publish reverted after ownership drift');
            assert.equal(port.files.get(statePathOf(entry)), thirdSc);
          }

          // F7.3a: reconcileDivergedBoard cannot synthesize adoption authority without
          // an explicitly reviewed proposal, and rejects sidecar drift after proposal
          // review even when workingSha256 is unchanged; no-adoption compatibility works.
          {
            const { port, controller, entry } = await divergedBoard('module-f73-reconcile');
            const preview = await controller.previewReconciliation(entry);
            assert.equal(preview.ok, true);
            assert.ok(preview.adoptionCandidateIds.includes('los-concept-c'));
            const frozen = snapshot(port);
            const unreviewedAdopt = await controller.reconcileDivergedBoard(
              entry, preview.workingSha256, { approvedAdoptionIds: ['los-concept-c'] },
            );
            assert.equal(unreviewedAdopt.ok, false);
            assert.match(unreviewedAdopt.reason, /explicitly reviewed proposal/);
            assert.equal(snapshot(port), frozen, 'unreviewed adoption refuses with zero writes');

            // With an external reviewed proposal, mutating the sidecar (keeping workingSha256
            // identical) invalidates the proposal instead of synthesizing a new one:
            const prep = controller.prepareReconciliationProposal(
              preview, { approvedAdoptionIds: ['los-concept-c'] },
            );
            assert.equal(prep.ok, true);
            const mutatedSc = sidecarOf(port, entry);
            mutatedSc.template_sha256 = 'c'.repeat(64);
            port.files.set(statePathOf(entry), JSON.stringify(mutatedSc) + '\n');
            const driftedAdopt = await controller.reconcileDivergedBoard(
              entry, preview.workingSha256, { approvedAdoptionIds: ['los-concept-c'] }, prep.proposal,
            );
            assert.equal(driftedAdopt.ok, false);
            assert.match(driftedAdopt.reason, /Proposed reconciliation ownership changed/);

            // Restore original sidecar: reviewed proposal now authorizes adoption cleanly.
            port.files.set(statePathOf(entry), preview.sidecarText);
            const validAdopt = await controller.reconcileDivergedBoard(
              entry, preview.workingSha256, { approvedAdoptionIds: ['los-concept-c'] }, prep.proposal,
            );
            assert.equal(validAdopt.ok, true);
            assert.ok(sidecarOf(port, entry).managed_ids.includes('los-concept-c'));
          }

          // F7.3b: Geometry maps and geometry uncertainty lists enforce node-only
          // reserved identities (los-rel-* edge IDs refused even when in managed_ids).
          {
            const edgeId = 'los-rel-concept-b--builds-on--concept-a';
            const nodeId = 'los-concept-a';
            const baseSc = {
              schema_version: 1,
              template_sha256: 'a'.repeat(64),
              managed_ids: [nodeId, edgeId],
              template_geometry: { [nodeId]: { x: 0, y: 0, width: 320, height: 160 } },
            };
            assert.notEqual(parseSidecar(JSON.stringify(baseSc)), null, 'baseline node geometry valid');
            assert.equal(parseSidecar(JSON.stringify({
              ...baseSc,
              template_geometry: {
                [nodeId]: { x: 0, y: 0, width: 320, height: 160 },
                [edgeId]: { x: 0, y: 0, width: 100, height: 100 },
              },
            })), null, 'edge id in template_geometry must be refused');
            assert.equal(parseSidecar(JSON.stringify({
              ...baseSc,
              geometry_uncertain_ids: [edgeId],
            })), null, 'edge id in geometry_uncertain_ids must be refused');
            const pendingBase = {
              before_working_sha256: '1'.repeat(64),
              after_working_sha256: '2'.repeat(64),
              target_template_sha256: '3'.repeat(64),
              after_managed_ids: [nodeId, edgeId],
            };
            assert.equal(parseSidecar(JSON.stringify({
              ...baseSc,
              pending_refresh: {
                ...pendingBase,
                after_template_geometry: { [edgeId]: { x: 0, y: 0, width: 100, height: 100 } },
              },
            })), null, 'edge id in after_template_geometry must be refused');
            assert.equal(parseSidecar(JSON.stringify({
              ...baseSc,
              pending_refresh: {
                ...pendingBase,
                after_geometry_uncertain_ids: [edgeId],
              },
            })), null, 'edge id in after_geometry_uncertain_ids must be refused');
          }
        }
      }
    }
  })().catch((err) => { console.error(err); process.exit(1); });
}

// Track 3-II (8): Manually customized Canvas geometry and user-authored notes survive
// a topics[0] Global reflow and overlapping Domain addition.
{
  const { extractTemplateGeometry } = load('src/features/atlas/board-merge.ts');
  const beforeGlobal = {
    nodes: [
      { id: 'los-group-domain-mathematics', type: 'group', label: 'Mathematics', x: 0, y: 0, width: 400, height: 240 },
      { id: 'los-concept-concept-a', type: 'text', text: 'A', x: 40, y: 40, width: 320, height: 160 },
      { id: 'los-group-domain-machine-learning', type: 'group', label: 'Machine learning', x: 500, y: 0, width: 400, height: 240 },
      { id: 'los-concept-concept-b', type: 'text', text: 'B', x: 540, y: 40, width: 320, height: 160 },
    ],
    edges: [],
  };
  // User manually rearranged concept-a far away from all groups and added a user study note.
  const workingGlobal = structuredClone(beforeGlobal);
  workingGlobal.nodes[1].x = 2000;
  workingGlobal.nodes[1].y = 900;
  workingGlobal.nodes.push({ id: 'user-study-note-1', type: 'text', text: 'My layout note', x: 2400, y: 900, width: 260, height: 120 });

  // topics[0] promotes concept-b into mathematics and shifts concept-a template coordinates.
  const afterGlobal = {
    nodes: [
      { id: 'los-group-domain-mathematics', type: 'group', label: 'Mathematics', x: 0, y: 0, width: 400, height: 440 },
      { id: 'los-concept-concept-a', type: 'text', text: 'A', x: 40, y: 40, width: 320, height: 160 },
      { id: 'los-concept-concept-b', type: 'text', text: 'B', x: 40, y: 240, width: 320, height: 160 },
      { id: 'los-group-domain-machine-learning', type: 'group', label: 'Machine learning', x: 500, y: 0, width: 400, height: 240 },
    ],
    edges: [],
  };
  const merged = mergeBoards(
    beforeGlobal.nodes.map((n) => n.id),
    workingGlobal,
    afterGlobal,
    extractTemplateGeometry(beforeGlobal),
  );
  assert.equal(merged.ok, true);
  assert.equal(merged.layoutConflicts.length, 0);
  const mergedNodes = new Map(merged.canvas.nodes.map((n) => [n.id, n]));
  assert.deepEqual(
    { x: mergedNodes.get('los-concept-concept-a').x, y: mergedNodes.get('los-concept-concept-a').y },
    { x: 2000, y: 900 },
    'manually moved Global card must keep its working geometry across Track 3-II reflow',
  );
  assert.deepEqual(
    { x: mergedNodes.get('los-concept-concept-b').x, y: mergedNodes.get('los-concept-concept-b').y },
    { x: 40, y: 240 },
    'untouched Global card must follow its promoted topics[0] group placement',
  );
  assert.equal(mergedNodes.get('user-study-note-1').x, 2400, 'user-authored card survives verbatim');
  assert.equal(merged.canvas.nodes.filter((n) => n.id === 'los-concept-concept-a').length, 1);
  assert.equal(merged.canvas.nodes.filter((n) => n.id === 'los-concept-concept-b').length, 1);
}

// Track 3-II (9): Partially edited working board discloses layoutConflicts without moving
// protected user cards, whereas an unedited working board merges with zero conflicts.
{
  const { extractTemplateGeometry } = load('src/features/atlas/board-merge.ts');
  const beforeGlobal = {
    nodes: [
      { id: 'los-group-domain-cross-domain', type: 'group', label: 'Across domains', x: 0, y: 0, width: 400, height: 240 },
      { id: 'los-concept-concept-rescue', type: 'text', text: 'Rescue', x: 40, y: 40, width: 320, height: 160 },
      { id: 'los-group-domain-mathematics', type: 'group', label: 'Mathematics', x: 500, y: 0, width: 400, height: 240 },
      { id: 'los-concept-concept-math', type: 'text', text: 'Math', x: 540, y: 40, width: 320, height: 160 },
    ],
    edges: [],
  };
  const afterGlobal = {
    nodes: [
      { id: 'los-group-domain-mathematics', type: 'group', label: 'Mathematics', x: 0, y: 0, width: 400, height: 440 },
      { id: 'los-concept-concept-math', type: 'text', text: 'Math', x: 40, y: 40, width: 320, height: 160 },
      { id: 'los-concept-concept-rescue', type: 'text', text: 'Rescue', x: 40, y: 240, width: 320, height: 160 },
    ],
    edges: [],
  };
  const prevManaged = beforeGlobal.nodes.map((n) => n.id);
  const prevGeo = extractTemplateGeometry(beforeGlobal);

  // Clean unedited working board -> 0 conflicts.
  const cleanMerge = mergeBoards(prevManaged, structuredClone(beforeGlobal), afterGlobal, prevGeo);
  assert.equal(cleanMerge.ok, true);
  assert.equal(cleanMerge.layoutConflicts.length, 0, 'unedited working board merges cleanly with zero conflicts');

  // Partially edited working board with a user card sitting where the reflowed card lands -> conflict disclosed, card unmoved.
  const partialWorking = structuredClone(beforeGlobal);
  partialWorking.nodes.push({ id: 'user-panel-1', type: 'text', text: 'User zone', x: 20, y: 220, width: 360, height: 200 });
  const partialMerge = mergeBoards(prevManaged, partialWorking, afterGlobal, prevGeo);
  assert.equal(partialMerge.ok, true);
  assert.ok(
    partialMerge.layoutConflicts.some((c) => c.protectedId === 'user-panel-1' && c.generatedId === 'los-concept-concept-rescue'),
    'partially edited working board must disclose overlap between protected user card and reflowed card',
  );
  const protectedUserCard = partialMerge.canvas.nodes.find((n) => n.id === 'user-panel-1');
  assert.deepEqual(
    { x: protectedUserCard.x, y: protectedUserCard.y, width: protectedUserCard.width, height: protectedUserCard.height },
    { x: 20, y: 220, width: 360, height: 200 },
    'protected user card geometry must remain unmoved when disclosing conflict',
  );
}
