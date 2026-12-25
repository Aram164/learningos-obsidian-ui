'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSourceModuleLoader } = require('./source-module-loader');

const root = path.dirname(__dirname);
const load = createSourceModuleLoader(root);
const {
  MATERIAL_PROTOCOL_ACTION,
  buildManifestMap,
  decideMaterialLink,
  parseMaterialParams,
} = load('src/features/materials/material-link-core.ts');
const { openMaterialCitation } = load('src/features/materials/material-link.ts');

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_UNKNOWN = 'c'.repeat(64);

function makePorts({
  manifestMap = new Map([[DIGEST_A, ['ml/VL 02.pdf']]]),
  stat = new Map([['ml/VL 02.pdf', true]]),
  hashes = new Map([['ml/VL 02.pdf', DIGEST_A]]),
  pages = new Map([['ml/VL 02.pdf', 78]]),
} = {}) {
  const opened = [];
  const notices = [];
  return {
    opened,
    notices,
    ports: {
      loadManifestMap: async () => manifestMap,
      statFile: async (relpath) => Boolean(stat.get(relpath)),
      hashFile: async (relpath) => hashes.get(relpath) ?? null,
      pageCount: async (relpath) => (pages.has(relpath) ? pages.get(relpath) : null),
      openMaterialPath: async (target, destination) => {
        opened.push([target, destination]);
        return true;
      },
      notify: (message) => { notices.push(message); },
    },
  };
}

async function runTests() {
  // C-1 opens valid hash and page
  {
    const { opened, notices, ports } = makePorts();
    const ok = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '14',
    });
    assert.equal(ok, true);
    assert.deepEqual(opened, [['materials/ml/VL 02.pdf', { page: 14, label: 'physical page 14' }]]);
    assert.deepEqual(notices, []);
  }

  // C-2 unknown hash
  {
    const { opened, notices, ports } = makePorts();
    const ok = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_UNKNOWN, page: '1',
    });
    assert.equal(ok, false);
    assert.equal(opened.length, 0);
    assert.match(notices[0], /not in your materials record/);
  }

  // C-3 changed bytes
  {
    const { opened, notices, ports } = makePorts({
      hashes: new Map([['ml/VL 02.pdf', DIGEST_B]]),
    });
    const ok = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '14',
    });
    assert.equal(ok, false);
    assert.equal(opened.length, 0);
    assert.match(notices[0], /changed since it was cited/);
  }

  // C-4 missing file
  {
    const { opened, notices, ports } = makePorts({
      stat: new Map(),
    });
    const ok = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '14',
    });
    assert.equal(ok, false);
    assert.equal(opened.length, 0);
    assert.match(notices[0], /missing.*ml\/VL 02\.pdf/);
  }

  // C-5 page out of range (page=79 on 78-page PDF, and page=0 rejected by parser)
  {
    const { opened, notices, ports } = makePorts();
    const okOver = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '79',
    });
    assert.equal(okOver, false);
    assert.equal(opened.length, 0);
    assert.match(notices[0], /78 pages/);

    const okZero = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '0',
    });
    assert.equal(okZero, false);
    assert.equal(opened.length, 0);
    assert.match(notices[1], /not a valid material citation/);
  }

  // C-6 duplicate bytes at two paths (picks first code-point path)
  {
    const manifestMap = buildManifestMap({
      files: {
        'b/x.pdf': { size: 10, sha256: `sha256:${DIGEST_A}` },
        'a/x.pdf': { size: 10, sha256: `sha256:${DIGEST_A}` },
      },
    });
    const { opened, notices, ports } = makePorts({
      manifestMap,
      stat: new Map([['a/x.pdf', true], ['b/x.pdf', true]]),
      hashes: new Map([['a/x.pdf', DIGEST_A], ['b/x.pdf', DIGEST_A]]),
      pages: new Map([['a/x.pdf', 10], ['b/x.pdf', 10]]),
    });
    const ok = await openMaterialCitation(ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '3',
    });
    assert.equal(ok, true);
    assert.deepEqual(opened, [['materials/a/x.pdf', { page: 3, label: 'physical page 3' }]]);
    assert.deepEqual(notices, []);
  }

  // C-7 extra or path parameter
  {
    for (const extra of [
      { action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '1', path: '/etc/passwd' },
      { action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '1', x: '1' },
      { action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: ['1', '2'] },
      { action: 'other', sha256: DIGEST_A, page: '1' },
    ]) {
      assert.ok('error' in parseMaterialParams(extra), JSON.stringify(extra));
      const { opened, notices, ports } = makePorts();
      const decision = await decideMaterialLink(extra, new Map([[DIGEST_A, ['ml/VL 02.pdf']]]), ports);
      assert.equal(decision.ok, false);
      assert.equal(opened.length, 0);
      assert.equal(notices.length, 0);
    }
  }

  // Host ports: vault YAML mtime caching, streaming SHA-256, and containment
  {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'los-material-link-'));
    try {
      const repoDir = path.join(fixture, 'repository');
      const materialsDir = path.join(fixture, 'materials');
      fs.mkdirSync(path.join(repoDir, 'records'), { recursive: true });
      fs.mkdirSync(path.join(materialsDir, 'demo'), { recursive: true });
      const pdfBytes = Buffer.from('%PDF-1.4\n%fake-pdf-bytes\n');
      const rel = 'demo/deck.pdf';
      const pdfPath = path.join(materialsDir, rel);
      fs.writeFileSync(pdfPath, pdfBytes);
      const digest = crypto.createHash('sha256').update(pdfBytes).digest('hex');

      const outsidePath = path.join(fixture, 'outside.pdf');
      fs.writeFileSync(outsidePath, pdfBytes);
      fs.symlinkSync(outsidePath, path.join(materialsDir, 'demo', 'escape.pdf'));

      let adapterReads = 0;
      let mtime = 100;
      const hostOpened = [];
      const hostNotices = [];
      const hostLoad = createSourceModuleLoader(root, {
        obsidian: {
          Notice: class Notice { constructor(message) { hostNotices.push(message); } },
          parseYaml: (raw) => {
            const files = {};
            for (const line of raw.split('\n')) {
              const m = line.match(/^  (.+): sha256:([0-9a-f]{64})$/);
              if (m) files[m[1]] = { sha256: `sha256:${m[2]}` };
            }
            return { files };
          },
          loadPdfJs: async () => ({
            getDocument: ({ data }) => {
              assert.ok(data instanceof Uint8Array);
              return { promise: Promise.resolve({ numPages: 5 }) };
            },
          }),
        },
        electron: { shell: { openPath: async (filename) => { hostOpened.push(filename); return ''; } } },
      });
      const { ResourceOpener } = hostLoad('src/infrastructure/resource-opener.ts');
      const { createMaterialLinkPorts } = hostLoad('src/infrastructure/material-link-ports.ts');

      const app = {
        vault: {
          adapter: {
            getBasePath: () => repoDir,
            stat: async () => ({ mtime, size: 120 }),
            read: async () => {
              adapterReads += 1;
              return `files:\n  demo/escape.pdf: sha256:${digest}\n  ${rel}: sha256:${digest}\n`;
            },
          },
        },
      };
      const resources = new ResourceOpener(app);
      const ports = createMaterialLinkPorts({
        app,
        resources,
        openMaterialPath: (p, d) => resources.openMaterialPath(p, d),
        notify: (m) => hostNotices.push(m),
      });

      assert.equal(await openMaterialCitation(ports, {
        action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '3',
      }), true);
      assert.equal(adapterReads, 1);
      // Symlink escape demo/escape.pdf sorts before demo/deck.pdf so if it weren't blocked
      // by resolveContainedMaterialFile it would have matched; verify demo/deck.pdf won.
      assert.equal(hostOpened.at(-1), fs.realpathSync(pdfPath));
      assert.match(hostNotices.at(-1), /go to physical page 3/);

      // Second click with unchanged mtime uses cached manifest map
      assert.equal(await openMaterialCitation(ports, {
        action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '6',
      }), false);
      assert.equal(adapterReads, 1);
      assert.match(hostNotices.at(-1), /5 pages/);

      // Mtime change re-reads manifest and byte tamper blocks open
      mtime = 200;
      fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n%tampered\n'));
      assert.equal(await openMaterialCitation(ports, {
        action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '1',
      }), false);
      assert.equal(adapterReads, 2);
      assert.match(hostNotices.at(-1), /changed since it was cited/);
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  }

  // PA-05: file replaced between hash check and open (unit port & real disk race)
  {
    let step = 0;
    const opened = [];
    const notices = [];
    const racePorts = {
      loadManifestMap: async () => new Map([[DIGEST_A, ['ml/VL 02.pdf']]]),
      statFile: async () => true,
      fileIdentity: async () => `id-${step}`,
      hashFile: async () => DIGEST_A,
      pageCount: async () => {
        step += 1; // simulate file replacement during async PDF parse
        return 78;
      },
      openMaterialPath: async (target, dest) => { opened.push([target, dest]); return true; },
      notify: (msg) => { notices.push(msg); },
    };
    assert.equal(await openMaterialCitation(racePorts, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '2',
    }), false);
    assert.equal(opened.length, 0);
    assert.match(notices[0], /changed since it was cited/);
  }

  {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'los-material-race-'));
    try {
      const repoDir = path.join(fixture, 'repository');
      const materialsDir = path.join(fixture, 'materials');
      fs.mkdirSync(path.join(repoDir, 'records'), { recursive: true });
      fs.mkdirSync(path.join(materialsDir, 'demo'), { recursive: true });
      const goodBytes = Buffer.from('%PDF-1.4\n%original-bytes\n');
      const rel = 'demo/race.pdf';
      const pdfPath = path.join(materialsDir, rel);
      const swapPath = path.join(materialsDir, 'demo', 'swap.tmp');
      fs.writeFileSync(pdfPath, goodBytes);
      const digest = crypto.createHash('sha256').update(goodBytes).digest('hex');

      const hostOpened = [];
      const hostNotices = [];
      const hostLoad = createSourceModuleLoader(root, {
        obsidian: {
          Notice: class Notice { constructor(message) { hostNotices.push(message); } },
          parseYaml: () => ({ files: { [rel]: { sha256: `sha256:${digest}` } } }),
          loadPdfJs: async () => ({
            getDocument: ({ data }) => {
              assert.ok(data instanceof Uint8Array);
              // Swap file on disk mid-verification before openVerifiedMaterialPath runs.
              fs.writeFileSync(swapPath, Buffer.from('%PDF-1.4\n%swapped!\n'));
              fs.renameSync(swapPath, pdfPath);
              return { promise: Promise.resolve({ numPages: 12 }) };
            },
          }),
        },
        electron: { shell: { openPath: async (filename) => { hostOpened.push(filename); return ''; } } },
      });
      const { ResourceOpener } = hostLoad('src/infrastructure/resource-opener.ts');
      const { createMaterialLinkPorts } = hostLoad('src/infrastructure/material-link-ports.ts');
      const app = {
        vault: {
          adapter: {
            getBasePath: () => repoDir,
            stat: async () => ({ mtime: 100, size: 100 }),
            read: async () => `files:\n  ${rel}: sha256:${digest}\n`,
          },
        },
      };
      const resources = new ResourceOpener(app);
      const ports = createMaterialLinkPorts({
        app,
        resources,
        openMaterialPath: (p, d) => resources.openMaterialPath(p, d),
        notify: (m) => hostNotices.push(m),
      });

      assert.equal(await openMaterialCitation(ports, {
        action: MATERIAL_PROTOCOL_ACTION, sha256: digest, page: '3',
      }), false);
      assert.equal(hostOpened.length, 0);
      assert.match(hostNotices.at(-1), /changed since it was cited/);
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  }

  // Earlier fingerprints: old sha opens the current file at the recorded page
  // and says the sentence that fits; null/missing entries open at old page or
  // the last page when shorter; app reads no PDF text for this.
  {
    const manifestMap = buildManifestMap({
      files: {
        'ml/deck.pdf': {
          size: 10,
          sha256: DIGEST_B,
          earlier: [{
            sha256: DIGEST_A,
            date: '2026-12-24',
            pages: { '14': 15, '2': null, '9': 25 },
          }],
        },
        'ml/moved/deck-copy.pdf': { size: 10, sha256: DIGEST_B },
      },
    });
    const moved = makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 20]]),
    });
    assert.equal(await openMaterialCitation(moved.ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '14',
    }), true);
    assert.deepEqual(moved.opened, [['materials/ml/deck.pdf', { page: 15, label: 'physical page 15' }]]);
    assert.equal(moved.notices.length, 1);
    assert.match(moved.notices[0], /replaced on 24 Dec 2026; the same words now stand on pdf p\. 15\./);

    const lost = makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 20]]),
    });
    assert.equal(await openMaterialCitation(lost.ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '2',
    }), true);
    assert.deepEqual(lost.opened, [['materials/ml/deck.pdf', { page: 2, label: 'physical page 2' }]]);
    assert.match(lost.notices[0], /the words this rested on were not found in it/);

    const plain = makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 10]]),
    });
    assert.equal(await openMaterialCitation(plain.ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '5',
    }), true);
    assert.deepEqual(plain.opened, [['materials/ml/deck.pdf', { page: 5, label: 'physical page 5' }]]);
    assert.match(plain.notices[0], /the page may have moved/);

    const movedCheck = makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 20]]),
    });
    const movedDecision = await decideMaterialLink({
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '14',
    }, manifestMap, movedCheck.ports);
    assert.equal(movedDecision.ok, true);
    assert.equal(movedDecision.relocation.status, 'found');
    assert.equal(movedDecision.relocation.verified, true);
    const shorter = makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 10]]),
    });
    const shorterDecision = await decideMaterialLink({
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '9',
    }, manifestMap, makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 10]]),
    }).ports);
    assert.equal(shorterDecision.ok, true);
    assert.equal(shorterDecision.relocation.status, 'out-of-bounds');
    assert.equal(shorterDecision.relocation.verified, false);
    assert.equal(await openMaterialCitation(shorter.ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '9',
    }), true);
    assert.deepEqual(shorter.opened, [['materials/ml/deck.pdf', { page: 10, label: 'physical page 10' }]]);
    assert.match(shorter.notices[0], /beyond the current file \(10 pages\).*only a possible location/);
    assert.doesNotMatch(shorter.notices[0], /same words now stand/);

    const missingEntry = makePorts({
      manifestMap,
      stat: new Map([['ml/deck.pdf', true]]),
      hashes: new Map([['ml/deck.pdf', DIGEST_B]]),
      pages: new Map([['ml/deck.pdf', 10]]),
    });
    assert.equal(await openMaterialCitation(missingEntry.ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_A, page: '12',
    }), true);
    assert.deepEqual(missingEntry.opened, [['materials/ml/deck.pdf', { page: 10, label: 'physical page 10' }]]);
    assert.match(missingEntry.notices[0], /the page may have moved/);

    // A moved file still opens by its unchanged fingerprint, without a notice.
    const relocated = makePorts({
      manifestMap: buildManifestMap({
        files: { 'ml/moved/deck-copy.pdf': { size: 10, sha256: DIGEST_B } },
      }),
      stat: new Map([['ml/moved/deck-copy.pdf', true]]),
      hashes: new Map([['ml/moved/deck-copy.pdf', DIGEST_B]]),
      pages: new Map([['ml/moved/deck-copy.pdf', 10]]),
    });
    assert.equal(await openMaterialCitation(relocated.ports, {
      action: MATERIAL_PROTOCOL_ACTION, sha256: DIGEST_B, page: '3',
    }), true);
    assert.deepEqual(relocated.opened, [['materials/ml/moved/deck-copy.pdf', { page: 3, label: 'physical page 3' }]]);
    assert.deepEqual(relocated.notices, []);
  }
}

runTests()
  .then(() => {
    console.log('material-link tests passed');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
