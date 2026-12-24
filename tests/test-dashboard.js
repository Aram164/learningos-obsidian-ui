/* LearningOS curriculum-v2 app tests. Fixture-only: never reads the live repository. */
'use strict';

const { performance } = require('perf_hooks');
const fs = require('fs');
const path = require('path');
const { result } = require('./dashboard/support');

const SUITE_NAMES = [
  'contract-home-search',
  'navigation-review-atlas',
  'abilities-review',
  'render-focus',
  'domain-atlas',
  'atlas-browser',
  'atlas-parity',
  'atlas-practice',
  'practice-stale-recovery',
  'study-desk-back',
  'viewport-reveal',
  'active-leaf-navigation',
  'library-capture',
  'study-surfaces',
  'shelving-resilience',
  'gateway-recovery',
  'runtime-integrity',
  'diagnostics-operations',
  'router-failure',
  'session-end-flow',
  'interface-designs',
  'study-desk-materials',
  'study-desk-atlas-completeness',
  'study-desk-library-access',
  'study-desk-notes-view',
  'study-desk-module-topics',
];

// A suite runs only when it is listed above: selectSuites() maps every name to
// `./dashboard/<name>`, so a forgotten registration is silently never run. Read the
// directory against the list so that cannot happen quietly (D-infra §D2.1).
const NON_SUITE_MODULES = new Set(['browser-dom.js', 'support.js']);
for (const file of fs.readdirSync(path.join(__dirname, 'dashboard'))) {
  if (!file.endsWith('.js') || NON_SUITE_MODULES.has(file) || SUITE_NAMES.includes(file.replace(/\.js$/, ''))) continue;
  throw new Error(`tests/dashboard/${file} is not registered in SUITE_NAMES (tests/test-dashboard.js); it would never run.`);
}

function selectSuites() {
  const arg = process.argv.slice(2).find((item) => item.startsWith('--suite='));
  const filter = arg ? arg.slice('--suite='.length).trim() : (process.env.LOS_UI_SUITE || '').trim();
  if (!filter) {
    return SUITE_NAMES.map((name) => [name, require(`./dashboard/${name}`)]);
  }
  const matched = SUITE_NAMES.filter((name) => name.includes(filter));
  if (!matched.length) {
    throw new Error(`No dashboard suite matches "${filter}". Available: ${SUITE_NAMES.join(', ')}`);
  }
  return matched.map((name) => [name, require(`./dashboard/${name}`)]);
}

async function main() {
  console.log(
    'LearningOS module-first app tests (synthetic fixture only)',
  );

  const suites = selectSuites();
  for (const [name, run] of suites) {
    const start = performance.now();
    await run();
    const elapsedMs = Math.round(performance.now() - start);
    if (process.env.LOS_UI_TIMING === '1' || suites.length < SUITE_NAMES.length) {
      console.log(`  [timing] ${name}: ${elapsedMs}ms`);
    }
  }

  return result();
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
