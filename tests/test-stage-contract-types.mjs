/*
 * Verification of scripts/stage-contract-types.mjs ref rewriting (K-2).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'los-stage-contract-'));
try {
  const bundlePath = path.join(tmp, 'bundle.json');
  const metaPath = path.join(tmp, 'meta.json');
  const outDir = path.join(tmp, 'staged');

  fs.writeFileSync(metaPath, JSON.stringify({ contract_version: 8 }), 'utf8');
  fs.writeFileSync(bundlePath, JSON.stringify({
    root_uri: 'urn:los:manifest:root',
    root: {
      $id: 'urn:los:manifest:root',
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $defs: {
        RootDef: { type: 'string' },
      },
      type: 'object',
      properties: {
        selfRef: { $ref: 'urn:los:manifest:root#/$defs/RootDef' },
        selfRootNoFrag: { $ref: 'urn:los:manifest:root' },
        childRef: { $ref: 'urn:los:manifest:child#/$defs/Item' },
      },
    },
    resources: [
      {
        path: 'child.json',
        declared_id: 'urn:los:manifest:child',
        aliases: ['alias://child'],
        schema: {
          $id: 'urn:los:manifest:child',
          $defs: {
            Item: { type: 'number' },
          },
          type: 'object',
          properties: {
            backToRoot: { $ref: 'urn:los:manifest:root#/$defs/RootDef' },
            backToRootWhole: { $ref: 'urn:los:manifest:root' },
            sameResource: { $ref: 'alias://child#/$defs/Item' },
          },
        },
      },
      {
        path: 'nested/leaf.json',
        declared_id: 'urn:los:manifest:leaf',
        aliases: [],
        schema: {
          $id: 'urn:los:manifest:leaf',
          type: 'object',
          properties: {
            backToRootFromNested: { $ref: 'urn:los:manifest:root#/$defs/RootDef' },
            toChildFromNested: { $ref: 'alias://child#/$defs/Item' },
          },
        },
      },
    ],
  }), 'utf8');

  const result = spawnSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'stage-contract-types.mjs'),
      '--bundle', bundlePath,
      '--meta', metaPath,
      '--out', outDir,
    ],
    { cwd: ROOT, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);

  const stagedRoot = JSON.parse(fs.readFileSync(path.join(outDir, 'root.json'), 'utf8'));
  const stagedChild = JSON.parse(fs.readFileSync(path.join(outDir, 'child.json'), 'utf8'));
  const stagedLeaf = JSON.parse(fs.readFileSync(path.join(outDir, 'nested', 'leaf.json'), 'utf8'));

  assert.equal(stagedRoot.properties.selfRef.$ref, '#/$defs/RootDef',
    'root internal $ref must use single # without ##');
  assert.equal(stagedRoot.properties.selfRootNoFrag.$ref, '#');
  assert.equal(stagedRoot.properties.childRef.$ref, './child.json#/$defs/Item');

  assert.equal(stagedChild.properties.backToRoot.$ref, './root.json#/$defs/RootDef',
    'resource-to-root $ref must target ./root.json without ##');
  assert.equal(stagedChild.properties.backToRootWhole.$ref, './root.json');
  assert.equal(stagedChild.properties.sameResource.$ref, '#/$defs/Item',
    'resource self-reference keeps local # fragment');

  assert.equal(stagedLeaf.properties.backToRootFromNested.$ref, '../root.json#/$defs/RootDef');
  assert.equal(stagedLeaf.properties.toChildFromNested.$ref, '../child.json#/$defs/Item');

  console.log('stage-contract-types tests passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
