'use strict';

/*
 * S2b: exact-page / region PDF peek over pdf.js, bytes reuse, teardown, and
 * rect-safe citation parameters. No new package; pdf.js is stubbed here.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSourceModuleLoader } = require('./source-module-loader');
const { El } = require('./harness');

const root = path.dirname(__dirname);
const notices = [];
const originalCreateEl = El.prototype.createEl;
El.prototype.createEl = function createElWithCanvas(tag, options) {
  const el = originalCreateEl.call(this, tag, options);
  if (tag === 'canvas') el.getContext = () => ({});
  return el;
};

class TestModal {
  constructor(app, request) {
    this.app = app;
    this.request = request;
    this.contentEl = new El('div');
    this.opened = false;
    this.closed = false;
  }
  open() { this.opened = true; this.onOpen(); }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }
}
class TestNotice {
  constructor(message) { notices.push(message); }
}

let loaded = null;
function loadWith(obsidian) {
  loaded = createSourceModuleLoader(root, { obsidian });
  return loaded;
}
const baseObsidian = { Modal: TestModal, Notice: TestNotice };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

function makePdfjs({ pendingLoad = false, pendingRender = false, failRender = false, expectedPage = 1 } = {}) {
  const counts = {
    documents: 0, docDestroyed: 0, loadingTasks: 0, loadingDestroyed: 0,
    renders: 0, cancelled: 0, pages: 0, inputKinds: [], renderResolve: null,
  };
  const pdfjs = {
    getDocument({ data }) {
      assert.ok(data instanceof Uint8Array);
      counts.inputKinds.push(data.byteLength);
      counts.documents += 1;
      counts.loadingTasks += 1;
      const load = deferred();
      let page = null;
      const doc = {
        numPages: 5,
        async getPage(number) {
          counts.pages += 1;
          assert.equal(number, expectedPage);
          return page;
        },
        async destroy() { counts.docDestroyed += 1; await loadingTask.destroy(); },
      };
      page = {
        getViewport({ scale }) { return { width: 600 * scale, height: 800 * scale }; },
        render() {
          counts.renders += 1;
          const task = {
            promise: null,
            cancel() { counts.cancelled += 1; },
          };
          if (failRender) task.promise = Promise.reject(new Error('render failed'));
          else if (pendingRender) {
            const gate = deferred();
            counts.renderResolve = () => gate.resolve();
            task.promise = gate.promise;
          } else task.promise = Promise.resolve();
          return task;
        },
      };
      const loadingTask = {
        promise: load.promise,
        async destroy() { counts.loadingDestroyed += 1; },
      };
      if (!pendingLoad) load.resolve(doc);
      else counts.resolveLoad = () => load.resolve(doc);
      counts.resolveLoadDoc = () => doc;
      return loadingTask;
    },
  };
  const obsidian = {
    ...baseObsidian,
    loadPdfJs: async () => pdfjs,
  };
  return { obsidian, counts };
}

async function testRenderAndClose() {
  const { obsidian, counts } = makePdfjs({ expectedPage: 3 });
  const { MaterialPagePeekModal } = loadWith(obsidian)('src/features/materials/material-page-peek.ts');
  const request = {
    relpath: 'ml/VL 02.pdf', page: 3, totalPages: 5, rect: [0.1, 0.2, 0.6, 0.7],
    bytes: new Uint8Array([1, 2, 3, 4]),
    openInSystem: async () => true,
  };
  const modal = new MaterialPagePeekModal({}, request);
  modal.open();
  await flush(); await flush();
  assert.equal(counts.documents, 1);
  assert.equal(counts.pages, 1);
  assert.equal(counts.renders, 1);
  const canvas = modal.contentEl.find('los-material-peek-canvas')[0];
  assert.ok(canvas, 'canvas rendered');
  assert.equal(canvas.width, 900);
  assert.equal(canvas.height, 1200);
  const region = modal.contentEl.find('los-material-peek-region')[0];
  assert.ok(region, 'highlight region rendered');
  const near = (actual, expected) => assert.ok(Math.abs(parseFloat(actual) - expected) < 1e-6,
    `${actual} != ${expected}%`);
  near(region.style.left, 10);
  near(region.style.top, 20);
  near(region.style.width, 50);
  near(region.style.height, 50);
  modal.close();
  assert.equal(counts.docDestroyed, 1);
  assert.equal(counts.loadingDestroyed, 1);
  assert.equal(modal.bytes, null);
  assert.equal(modal.renderTask, null);
}

async function testCloseDuringRender() {
  const { obsidian, counts } = makePdfjs({ pendingRender: true });
  const { MaterialPagePeekModal } = loadWith(obsidian)('src/features/materials/material-page-peek.ts');
  const modal = new MaterialPagePeekModal({}, {
    relpath: 'ml/deck.pdf', page: 1, totalPages: 5,
    bytes: new Uint8Array([9]), openInSystem: async () => true,
  });
  modal.open();
  await flush(); await flush();
  assert.equal(counts.renders, 1);
  modal.close();
  assert.equal(counts.cancelled, 1);
  assert.equal(counts.docDestroyed, 1);
  assert.equal(counts.loadingDestroyed, 1);
  counts.renderResolve();
  await flush(); await flush();
  assert.equal(modal.failure, null, 'cancelled render does not redraw an error');
  assert.equal(modal.closed, true);
}

async function testCloseDuringLoad() {
  const { obsidian, counts } = makePdfjs({ pendingLoad: true });
  const { MaterialPagePeekModal } = loadWith(obsidian)('src/features/materials/material-page-peek.ts');
  const modal = new MaterialPagePeekModal({}, {
    relpath: 'ml/deck.pdf', page: 2, totalPages: 5,
    bytes: new Uint8Array([7]), openInSystem: async () => true,
  });
  modal.open();
  await flush();
  assert.equal(counts.documents, 1);
  modal.close();
  assert.equal(counts.loadingDestroyed, 1);
  counts.resolveLoad();
  await flush(); await flush();
  assert.equal(counts.loadingDestroyed, 1, 'late resolution must not destroy the same task twice');
  assert.equal(counts.renders, 0);
}

async function testRepeatedLifecycle() {
  const { obsidian, counts } = makePdfjs({ pendingLoad: true });
  const { MaterialPagePeekModal } = loadWith(obsidian)('src/features/materials/material-page-peek.ts');
  for (let i = 0; i < 50; i += 1) {
    const modal = new MaterialPagePeekModal({}, {
      relpath: 'ml/deck.pdf', page: 1, totalPages: 5,
      bytes: new Uint8Array([i]), openInSystem: async () => true,
    });
    modal.open();
    await flush();
    modal.close();
    counts.resolveLoad();
    await flush();
  }
  assert.equal(counts.documents, 50);
  assert.equal(counts.loadingTasks, 50);
  assert.equal(counts.loadingDestroyed, 50);
  assert.equal(counts.docDestroyed, 0, 'pending tasks were already closed before resolution');
  assert.equal(counts.renders, 0);
}

async function testOpenInSystemAndFailure() {
  const { obsidian, counts } = makePdfjs({ failRender: true });
  const { MaterialPagePeekModal } = loadWith(obsidian)('src/features/materials/material-page-peek.ts');
  let opened = 0;
  const modal = new MaterialPagePeekModal({}, {
    relpath: 'ml/deck.pdf', page: 1, totalPages: 5,
    bytes: new Uint8Array([1]), openInSystem: async () => { opened += 1; return true; },
  });
  modal.open();
  await flush(); await flush();
  assert.match(modal.contentEl.allText(), /render failed/);
  const openButton = modal.contentEl.find('los-material-peek-open')[0];
  assert.ok(openButton, 'open in system app remains available after render failure');
  openButton.fire('click');
  await flush(); await flush();
  assert.equal(opened, 1);
  assert.equal(modal.closed, true);
  assert.equal(counts.docDestroyed, 1);
  assert.equal(counts.loadingDestroyed, 1);

  notices.length = 0;
  const changed = new MaterialPagePeekModal({}, {
    relpath: 'ml/deck.pdf', page: 1, totalPages: 5,
    bytes: new Uint8Array([1]), openInSystem: async () => false,
  });
  changed.open();
  await flush(); await flush();
  changed.contentEl.find('los-material-peek-open')[0].fire('click');
  await flush(); await flush();
  assert.match(notices[0] || '', /changed since it was cited/);
  assert.equal(changed.closed, false);
  changed.close();
}

async function testRectAndCoreIntegration() {
  const { parseMaterialParams, parsePageRect, decideMaterialLink, MATERIAL_PROTOCOL_ACTION } =
    loadWith(baseObsidian)('src/features/materials/material-link-core.ts');
  const digest = 'a'.repeat(64);
  assert.deepEqual(parsePageRect('0.1,0.2,0.6,0.7'), [0.1, 0.2, 0.6, 0.7]);
  assert.equal(parsePageRect('0.6,0.2,0.1,0.7'), null);
  assert.equal(parsePageRect('0.1,0.2,1.1,0.7'), null);
  assert.equal(parsePageRect('nan,0,1,1'), null);
  assert.deepEqual(parseMaterialParams({
    action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '3', rect: '0.1,0.2,0.6,0.7',
  }).rect, [0.1, 0.2, 0.6, 0.7]);
  assert.ok('error' in parseMaterialParams({
    action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '3', rect: '0,0,0,1',
  }));

  const seen = {};
  const ports = {
    statFile: async () => true,
    hashFile: async () => digest,
    pageCount: async () => ({ numPages: 5, bytes: new Uint8Array(1), sha256: digest }),
    openMaterialPath: async () => { throw new Error('system open should not run'); },
    peekVerifiedMaterial: async (...args) => { seen.args = args; return true; },
  };
  const decision = await decideMaterialLink({
    action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '3', rect: '0.1,0.2,0.6,0.7',
  }, new Map([[digest, ['ml/deck.pdf']]]), ports);
  assert.equal(decision.ok, true);
  assert.deepEqual(decision.rect, [0.1, 0.2, 0.6, 0.7]);
  assert.equal(seen.args[1], 'ml/deck.pdf');
  assert.deepEqual(seen.args[2], { page: 3, label: 'physical page 3' });
  assert.equal(seen.args[3], digest);
  assert.deepEqual(seen.args[6], [0.1, 0.2, 0.6, 0.7]);
  const old = 'b'.repeat(64);
  const moved = await decideMaterialLink({
    action: MATERIAL_PROTOCOL_ACTION, sha256: old, page: '3', rect: '0.1,0.2,0.6,0.7',
  }, new Map([[old, [{ current: false, sha256: digest, relpath: 'ml/deck.pdf', pages: { 3: 4 } }]]]), ports);
  assert.equal(moved.ok, true);
  assert.equal(seen.args[2].page, 4);
  assert.equal(seen.args[6], undefined, 'a page mapping does not verify the old rectangle');
  ports.pageCount = async () => ({ numPages: 5, bytes: new Uint8Array(1), sha256: old });
  const changed = await decideMaterialLink({
    action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '3',
  }, new Map([[digest, ['ml/deck.pdf']]]), ports);
  assert.equal(changed.ok, false, 'changed bytes between hashing and page counting must refuse');
}

async function testPortsReuseBytes() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'los-material-peek-'));
  try {
    const repoDir = path.join(fixture, 'repository');
    const materialsDir = path.join(fixture, 'materials');
    fs.mkdirSync(path.join(repoDir, 'records'), { recursive: true });
    fs.mkdirSync(path.join(materialsDir, 'demo'), { recursive: true });
    const pdfBytes = Buffer.from('%PDF-1.4\n%demo bytes\n');
    const pdfPath = path.join(materialsDir, 'demo', 'deck.pdf');
    fs.writeFileSync(pdfPath, pdfBytes);
    const digest = crypto.createHash('sha256').update(pdfBytes).digest('hex');
    let getDocumentCalls = 0;
    let docDestroyed = 0;
    let loadingDestroyed = 0;
    const obsidian = {
      ...baseObsidian,
      parseYaml: () => ({ files: { 'demo/deck.pdf': { sha256: `sha256:${digest}` } } }),
      loadPdfJs: async () => ({
        getDocument({ data }) {
          assert.ok(data instanceof Uint8Array);
          getDocumentCalls += 1;
          return {
            promise: Promise.resolve({
              numPages: 5,
              async destroy() { docDestroyed += 1; },
            }),
            async destroy() { loadingDestroyed += 1; },
          };
        },
      }),
    };
    const hostLoad = createSourceModuleLoader(root, {
      obsidian,
      electron: { shell: { openPath: async () => '' } },
    });
    const { ResourceOpener } = hostLoad('src/infrastructure/resource-opener.ts');
    const { createMaterialLinkPorts } = hostLoad('src/infrastructure/material-link-ports.ts');
    const { openMaterialCitation } = hostLoad('src/features/materials/material-link.ts');
    const app = {
      vault: {
        adapter: {
          getBasePath: () => repoDir,
          stat: async () => ({ mtime: 100, size: 100 }),
          read: async () => `files:\n  demo/deck.pdf: sha256:${digest}\n`,
        },
      },
    };
    const resources = new ResourceOpener(app);
    const openedSystem = [];
    let peekRequest = null;
    const ports = createMaterialLinkPorts({
      app,
      resources,
      openMaterialPath: (p, d) => { openedSystem.push([p, d]); return true; },
      notify: () => {},
      openPagePeek: (request) => { peekRequest = request; return true; },
    });
    const ok = await openMaterialCitation(ports, {
      action: 'learningos-material', sha256: digest, page: '3',
      rect: '0.1,0.2,0.6,0.7',
    });
    assert.equal(ok, true);
    assert.equal(getDocumentCalls, 1, 'pdf.js loads only the page-count pass before peek');
    assert.equal(docDestroyed, 1);
    assert.equal(loadingDestroyed, 0, 'document owns the loading task');
    assert.ok(peekRequest, 'peek modal requested');
    assert.equal(peekRequest.relpath, 'demo/deck.pdf');
    assert.equal(peekRequest.page, 3);
    assert.equal(peekRequest.totalPages, 5);
    assert.deepEqual(peekRequest.rect, [0.1, 0.2, 0.6, 0.7]);
    assert.deepEqual(Array.from(peekRequest.bytes), Array.from(pdfBytes));
    assert.equal(openedSystem.length, 0, 'peek replaces system open');
    const [one, two] = await Promise.all([ports.pageCount('demo/deck.pdf'), ports.pageCount('demo/deck.pdf')]);
    assert.notEqual(one.bytes.buffer, two.bytes.buffer, 'overlapping requests own different reads');
    assert.equal(await peekRequest.openInSystem(), true);
    assert.deepEqual(openedSystem, [
      ['materials/demo/deck.pdf', { page: 3, label: 'physical page 3' }],
    ]);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

async function main() {
  await testRenderAndClose();
  await testCloseDuringRender();
  await testCloseDuringLoad();
  await testRepeatedLifecycle();
  await testOpenInSystemAndFailure();
  await testRectAndCoreIntegration();
  await testPortsReuseBytes();
  console.log('material-page-peek OK: canvas+rect render, 50/50 early closures, single teardown, verified bytes scoped per click');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
