/*
 * His private "Understood" marks in the app (step 4.2).
 *
 * - A mark that arrives later updates its own button. It never redraws the
 *   screen: that took the focus away on every topic he opened.
 * - An answer asked for before a click never overwrites that click.
 *
 *   node tests/test-understood.js
 */
'use strict';

const assert = require('assert/strict');
const path = require('path');
const { createSourceModuleLoader } = require('./source-module-loader');

const load = createSourceModuleLoader(path.dirname(__dirname));
const { UnderstoodState, formatUnderstoodDate } = load('src/application/understood-state.ts');

const settle = () => new Promise((resolve) => { setImmediate(resolve); });

function host() {
  const asked = [];
  const seen = { redraws: 0, notices: [] };
  const state = new UnderstoodState({
    gateway: {
      inspectUnderstood: (target) => new Promise((resolve, reject) => {
        asked.push({ target, resolve, reject });
      }),
      setUnderstood: async (target, understood) => ({
        target, understood, understood_on: understood ? '2026-12-25' : null,
      }),
    },
    mutate: async (action) => action(),
    redraw: () => { seen.redraws += 1; },
    notify: (message) => { seen.notices.push(message); },
  });
  return { asked, seen, state };
}

async function run() {
  assert.equal(formatUnderstoodDate('2026-12-05'), '5 December 2026');

  {
    const { asked, seen, state } = host();
    let shown = 0;
    state.ensureLoaded('concept-a', () => { shown += 1; });
    state.ensureLoaded('concept-a', () => { shown += 1; });
    assert.equal(asked.length, 1, 'one question per target, however often it is drawn');
    asked[0].resolve('2026-12-24');
    await settle();
    assert.equal(state.mark('concept-a'), '2026-12-24');
    assert.equal(shown, 2, 'every button that waits is told');
    assert.equal(seen.redraws, 0, 'an arriving mark redraws nothing');
    state.ensureLoaded('concept-a', () => { shown += 1; });
    assert.equal(asked.length, 1);
    assert.equal(shown, 2, 'a known mark is drawn at once and needs no second call');
  }

  {
    const { asked, seen, state } = host();
    let shown = 0;
    state.ensureLoaded('concept-a', () => { shown += 1; });
    await state.toggle('concept-a', true);
    assert.equal(seen.redraws, 1, 'his own click redraws');
    asked[0].resolve(null);
    await settle();
    assert.equal(state.mark('concept-a'), '2026-12-25', 'the older answer does not undo his click');
    assert.equal(shown, 0);
  }

  {
    const { asked, state } = host();
    let shown = 0;
    state.ensureLoaded('concept-b', () => { shown += 1; });
    await state.toggle('concept-a', true);
    asked[0].resolve(null);
    await settle();
    assert.equal(asked.length, 2, 'another target is asked again after a click');
    asked[1].resolve('2026-12-25');
    await settle();
    assert.equal(state.mark('concept-b'), '2026-12-25');
    assert.equal(shown, 1);
  }

  {
    const { asked, state } = host();
    let shown = 0;
    state.ensureLoaded('concept-a', () => { shown += 1; });
    asked[0].reject(new Error('Core does not answer'));
    await settle();
    assert.equal(state.mark('concept-a'), null, 'a failed question reads as open');
    assert.equal(shown, 1);
  }

  console.log('understood marks: 4 groups ok');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
