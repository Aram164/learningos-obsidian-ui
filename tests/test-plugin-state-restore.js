'use strict';
/* P2a plugin-state restore: drafts kept, env reset, caches dropped, gateway governed. */
const assert = require('assert/strict');
const path = require('path');
const { createSourceModuleLoader } = require('./source-module-loader');
const ROOT = path.dirname(__dirname);
const load = createSourceModuleLoader(ROOT);
const { projectPluginStateForRestore } = load('src/application/plugin-state-restore.ts');
const env = (gatewayDisposition) => ({
  fileExists: (p) => p === '/usr/bin/python3',
  providerIds: new Set(['manual-bundle']),
  gatewayDisposition,
});
const saved = {
  uiDesign: 'focus', vaultLabel: 'Live', pythonPath: '/gone/python',
  preferredAiProvider: 'gone-provider', atlasRecentConcepts: ['concept-x'],
  navigation: { version: 1, current: { name: 'home' }, history: [] },
  uiDrafts: { stages: {}, unitNotes: {}, selectedStages: { u1: 's1' },
    inbox: { title: 't', text: 'hello' }, garden: { title: '', text: '' },
    doneWhen: {}, abilityDrafts: {} },
  gatewayRecovery: { schema_version: 2 }, mysteryKey: 1,
};
const { settings, report } = projectPluginStateForRestore(saved, env('stale'));
assert.equal(settings.uiDrafts.inbox.text, 'hello');
assert.equal(settings.pythonPath, '');
assert.equal(settings.preferredAiProvider, 'manual-bundle');
assert.deepEqual(settings.atlasRecentConcepts, []);
assert.ok(!('navigation' in settings));
assert.ok(!('mysteryKey' in settings));
assert.equal(report.gatewayAction, 'blocked-intent');
assert.ok(report.dropped.some((d) => d.includes('navigation')));
assert.ok(report.reset.some((r) => r.includes('pythonPath')));
assert.equal(projectPluginStateForRestore(saved, env('committed')).settings.gatewayRecovery, null);
assert.equal(projectPluginStateForRestore(saved, env('committed')).report.gatewayAction, 'history');
assert.equal(projectPluginStateForRestore(saved, env('current')).report.gatewayAction, 'replay-eligible');
assert.notEqual(projectPluginStateForRestore(saved, env('current')).settings.gatewayRecovery, null);
assert.equal(projectPluginStateForRestore(saved, env('malformed')).report.gatewayAction, 'blocked-evidence');
assert.equal(projectPluginStateForRestore(null, env('clear')).report.gatewayAction, 'clear');
console.log('plugin-state-restore tests passed');
