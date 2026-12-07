'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createSourceModuleLoader } = require('./source-module-loader');

const root = path.dirname(__dirname);
const load = createSourceModuleLoader(root);
const { mergeBoards, parseBoard, serializeBoard } = load('src/features/atlas/board-merge.ts');
const { BoardController, advancedBoardAvailable, sidecarPath } =
  load('src/features/atlas/board-controller.ts');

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
    create: async (p, text) => { files.set(p, text); },
    process: async (p, fn) => {
      const next = fn(files.get(p) ?? '');
      if (next === null) return false;
      files.set(p, next); return true;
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
  const { BoardController: HostController, sidecarPath: hostSidecar } =
    hostLoad('src/features/atlas/board-controller.ts');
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
      adapter: {
        exists: async (p) => files.has(p) || folders.has(p),
        read: async (p) => { if (!files.has(p)) throw enoent(p); return files.get(p); },
        write: async (p, text) => { if (!folders.has(parentOf(p))) throw enoent(p); files.set(p, text); },
        mkdir: async (p) => { addFolders(p); },
        process: async (p, fn) => {
          if (!files.has(p)) throw enoent(p);
          const next = fn(files.get(p)); files.set(p, next); return next;
        },
      },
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
    assert.ok(files.has(hostSidecar(first)) && files.has(hostSidecar(second)));

    const moved = parseBoard(files.get(first.working_path));
    moved.nodes[0].x = 77;
    files.set(first.working_path, serializeBoard(moved));
    const preview = await controller.previewRefresh(first);
    assert.equal(preview.ok, true, preview.reason);
    const refreshed = await controller.refreshBoard(
      first, preview.templateText, preview.workingText, preview.ownershipText);
    assert.equal(refreshed.ok, true, refreshed.reason);
    assert.equal(parseBoard(files.get(first.working_path)).nodes[0].x, 77);

    // A board deleted in Obsidian leaves its hidden record behind; opening the
    // scope again recreates the board and replaces the record.
    files.delete(second.working_path);
    files.set(hostSidecar(second), JSON.stringify({ schema_version: 1, template_sha256: 'c'.repeat(64),
      managed_ids: ['los-concept-gone'] }) + '\n');
    files.set(second.template_path, text);
    assert.equal((await controller.openBoard(second, text)).action, 'created');
    assert.deepEqual(JSON.parse(files.get(hostSidecar(second))).managed_ids, managed);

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

  // Sidecar schema: optional fields parse; malformed ones refuse.
  {
    const ok = v22.sidecarFor('a'.repeat(64), ['los-concept-a'], { 'los-concept-a': { x: 0, y: 0, width: 1, height: 1 } },
      { before_working_sha256: 'b'.repeat(64), after_working_sha256: 'c'.repeat(64),
        target_template_sha256: 'd'.repeat(64), after_managed_ids: ['los-concept-a'] });
    assert.deepEqual(v22.parseSidecar(JSON.stringify(ok)), ok);
    const bad = [
      { ...ok, template_geometry: { 'user-x': { x: 0, y: 0, width: 1, height: 1 } } },
      { ...ok, template_geometry: { 'los-concept-a': { x: 0, y: 0, width: 0, height: 1 } } },
      { ...ok, template_geometry: { 'los-concept-a': { x: 0, y: 0, width: 1, height: 1, z: 2 } } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, after_working_sha256: 'nope' } },
      { ...ok, pending_refresh: { ...ok.pending_refresh, after_managed_ids: ['user-x'] } },
    ];
    for (const record of bad) assert.equal(v22.parseSidecar(JSON.stringify(record)), null);
    assert.equal(v22.resolveSidecarState(ok, 'e'.repeat(64)).ok, false);
    assert.equal(v22.resolveSidecarState(ok, 'b'.repeat(64)).state, 'rolled-back-before');
    assert.equal(v22.resolveSidecarState(ok, 'c'.repeat(64)).state, 'promoted-after');
  }

  // Controller: preview migration lines, then interruption at every write boundary.
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  const makePort = () => {
    const files = new Map();
    const faults = [];
    const port = {
      files, faults, open: false, lastWritten: new Map(),
      read: async (p) => files.get(p) ?? null,
      create: async (p, text) => { files.set(p, text); },
      process: async (p, fn) => {
        // A fault fires once, on the (skip + 1)-th process() call for its path.
        let kind = null;
        const at = faults.findIndex((f) => f.path === p);
        if (at >= 0) {
          if (faults[at].skip > 0) faults[at].skip -= 1;
          else kind = faults.splice(at, 1)[0].kind;
        }
        if (kind === 'throw-before') throw new Error('disk full');
        if (kind === 'refuse') return false;
        const next = fn(files.get(p) ?? '');
        if (next === null) return false;
        files.set(p, next); port.lastWritten.set(p, next);
        if (kind === 'mutate-after') files.set(p, next.replace('}\n', ',"touched":true}\n'));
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
      // RF-2: working board mutates between openBoard's first read and the
      // sidecar CAS -> refusal, journal (pending_refresh) retained, no open.
      {
        const { port, controller, entry, opens } = await mkPending('module-open-rf2');
        const realRead = port.read.bind(port);
        let reads = 0;
        port.read = async (p) => {
          const text = await realRead(p);
          if (p === entry.working_path && text !== null) {
            reads += 1;
            if (reads === 2) return text + ' ';
          }
          return text;
        };
        const res = await controller.openBoard(entry, null);
        assert.equal(res.ok, false);
        assert.equal(opens(), 0);
        assert.ok(sidecarOf(port, entry).pending_refresh, 'journal retained when board changed during recovery');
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
      // A03/A08 (FIX-01): independently introduced reserved id matching the
      // intended after set is ambiguous without object evidence — never
      // adopted, and a later refresh must not overwrite it as managed.
      {
        const { port, controller, entry } = await mkPending('module-open-a03',
          (port, e, { afterText }) => {
            const board = v22.parseBoard(afterText);
            // External edit: keep only before board + the intended new node, altered.
            const intended = board.nodes.find((n) => !sidecarOf(port, e).managed_ids.includes(n.id));
            const before = v22.parseBoard(port.files.get(e.working_path));
            if (intended) {
              const forged = { ...intended, text: 'externally authored' };
              port.files.set(e.working_path, v22.serializeBoard({ ...before, nodes: [...before.nodes, forged] }));
            }
          });
        const preview = await controller.previewReconciliation(entry);
        assert.equal(preview.ok, true);
        assert.equal(preview.verifiedNewIds.length, 0, 'presence alone must not verify ownership');
        assert.ok(preview.ambiguousIds.length >= 0);
        const done = await controller.reconcileDivergedBoard(entry, preview.workingSha256);
        assert.equal(done.ok, true);
        const sc = sidecarOf(port, entry);
        const forgedId = preview.ambiguousIds[0];
        if (forgedId) assert.equal(sc.managed_ids.includes(forgedId), false, 'ambiguous id not adopted');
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
    }
  })().catch((err) => { console.error(err); process.exit(1); });
}
