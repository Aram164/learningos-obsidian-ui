/*
 * The UI's approval-subject digest and Core's intent_sha256 must agree byte
 * for byte. A disagreement is not a style issue: Core refuses the envelope as
 * UNCONFIRMED, and a persisted recovery slot recomputes differently at restart.
 *
 * Core owns the serializer (json.dumps with sorted keys, compact separators and
 * ensure_ascii=False), so this test spawns the sibling Core checkout and asks
 * it to hash the same envelope instead of re-implementing Python in a fixture.
 * The corpus is the shapes where a naive JS serializer drifts: numeric-string
 * keys (JS would order "10" before "2" either way, but "2" < "10" in Python's
 * sorted order only after integer-looking keys are treated as strings), keys
 * beyond the BMP, control characters, U+2028/2029, empty containers, nested
 * open objects and the safe-integer bounds.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const { createSourceModuleLoader } = require('./source-module-loader.js');
const load = createSourceModuleLoader(root);
const {
  canonicalJson,
  gatewayApprovalSubject,
  gatewaySubjectSha256,
} = load('src/contracts/gateway-v2.ts');
const coreRoot = path.resolve(root, '../repository');
const coreTools = path.join(coreRoot, 'tools');

if (!fs.existsSync(path.join(coreTools, 'learning_os'))) {
  if (process.env.CI) {
    throw new Error(`Core checkout absent at ${coreRoot}; the subject differential needs it in CI`);
  }
  console.log(`gateway-subject differential: Core checkout absent at ${coreRoot}; skipped`);
  process.exit(0);
}

const PYTHON = String.raw`
import json, sys
sys.path.insert(0, sys.argv[1])
from learning_os.store.contracts.gateway import intent_sha256, intent_subject
envelope = json.load(sys.stdin)
subject = json.dumps(
    intent_subject(envelope), sort_keys=True, separators=(',', ':'), ensure_ascii=False,
)
print(json.dumps({'subject': subject, 'sha256': intent_sha256(envelope)}))
`;

function corePython() {
  const candidates = [
    process.env.LEARNINGOS_CORE_PYTHON,
    path.join(coreRoot, '.venv/bin/python'),
    'python3',
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', 'import learning_os'], {
      cwd: coreRoot,
      env: { ...process.env, PYTHONPATH: coreTools },
      encoding: 'utf8',
    });
    if (probe.status === 0) return candidate;
  }
  throw new Error(`no Core interpreter with its runtime dependencies (tried ${candidates.join(', ')})`);
}

const CORE_PYTHON = corePython();

function coreSubject(envelope) {
  const proc = spawnSync(CORE_PYTHON, ['-c', PYTHON, coreTools], {
    input: JSON.stringify(envelope),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(proc.status, 0, proc.stderr);
  return JSON.parse(proc.stdout);
}

function envelope(payload, extra = {}) {
  return {
    schema_version: 2,
    capability: 'garden.seed.create',
    channel: 'ui',
    expected_snapshot: 'sha256:' + 'a'.repeat(64),
    expected_revisions: {},
    payload,
    ...extra,
  };
}

const corpus = [
  ['empty payload', envelope({})],
  ['numeric-string keys sort as strings', envelope({ '2': 'b', '10': 'a', '1': 'c' })],
  ['supplementary-plane keys and values', envelope({ '\u{1F600}': 'grin', '\uFFFD': 'replacement' })],
  ['control characters in keys and values', envelope({ 'a\nb': 'tab\there', 'q"uote': 'back\\slash' })],
  ['line and paragraph separators', envelope({ text: 'a\u2028b\u2029c' })],
  ['empty nested containers', envelope({ list: [], map: {}, nested: { empty: [] } })],
  ['safe integer bounds', envelope({
    min: Number.MIN_SAFE_INTEGER,
    max: Number.MAX_SAFE_INTEGER,
    zero: 0,
    negative: -1,
  })],
  ['nested open objects with array members', envelope({
    notes: [{ title: 'One', body: 'first', tags: ['a', 'b'] }],
    fields: { status: 'draft', revisions: { 'note-a': 3, 'note-b': 11 } },
  })],
  ['session id is covered only when present', envelope({ ok: true }, { session_id: 'session-1234' })],
  ['unicode property names and bool/null members', envelope({
    '\u00e9': true, '\u4e2d': null, 'mixed': [false, null, 7],
  })],
];

for (const [name, body] of corpus) {
  const sessionId = body.session_id;
  const subject = gatewayApprovalSubject(
    body.capability, body.expected_snapshot, body.expected_revisions, body.payload, sessionId,
  );
  const core = coreSubject(body);
  assert.equal(canonicalJson(subject), core.subject, `${name}: serialized bytes differ`);
  assert.equal(await gatewaySubjectSha256(subject), core.sha256, `${name}: digest differs`);
}

// Removing the optional session changes the subject exactly as Core's does.
{
  const withSession = envelope({ ok: true }, { session_id: 'session-1234' });
  const without = envelope({ ok: true });
  assert.notEqual(canonicalJson(gatewayApprovalSubject(
    withSession.capability, withSession.expected_snapshot, withSession.expected_revisions,
    withSession.payload, withSession.session_id)),
  canonicalJson(gatewayApprovalSubject(
    without.capability, without.expected_snapshot, without.expected_revisions, without.payload)));
}

const refusals = [
  ['float', 1.5],
  ['unsafe integer', 2 ** 53],
  ['negative zero', -0],
  ['NaN', Number.NaN],
  ['infinity', Number.POSITIVE_INFINITY],
  ['lone high surrogate', '\ud800'],
  ['lone low surrogate', '\udc00'],
  ['lone surrogate in a key', { '\ud800': 1 }],
  ['non-plain object', new Date(0)],
  ['Map', new Map()],
  ['typed array', new Uint8Array(1)],
  ['undefined', undefined],
];

for (const [name, value] of refusals) {
  assert.throws(() => canonicalJson(value), TypeError, `${name} must be refused`);
}

// R06: sparse arrays and array-element undefined normalize to null (matching JSON.stringify),
// while top-level undefined remains refused above.
{
  const sparse = [];
  sparse[1] = 1;
  sparse.length = 3;
  assert.equal(canonicalJson(sparse), '[null,1,null]', 'sparse array holes become null');
  assert.equal(canonicalJson(new Array(2)), '[null,null]', 'new Array(n) holes become null');
  assert.equal(canonicalJson([undefined, 1, undefined]), '[null,1,null]', 'element undefined becomes null');
  assert.equal(canonicalJson({ a: sparse }), '{"a":[null,1,null]}', 'nested sparse array normalizes holes');
  assert.equal(canonicalJson([0, 'a', null]), '[0,"a",null]', 'dense array control unchanged');
}

console.log(`gateway-subject differential: ${corpus.length} subjects and ${refusals.length} refusals match Core`);
