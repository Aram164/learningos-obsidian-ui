'use strict';

/* Study Desk course rows: how far a course's lecture points have topic lists. */

const { ROOT, check, heading } = require('./support');
const { createSourceModuleLoader } = require('../source-module-loader');

module.exports = async function run() {
  heading('module facts: how many lecture points have topics');
  const load = createSourceModuleLoader(ROOT);
  const { moduleFacts } = load('src/features/module/labels.ts');
  const module = { id: 'module-x', title: 'X', kind: 'academic' };
  const point = (conceptIds) => ({
    id: 'knowledge-p',
    title: 'Point',
    summary: 'A point.',
    ...(conceptIds === undefined ? {} : { concept_ids: conceptIds }),
  });
  const unit = (...nodes) => ({
    id: 'unit-u',
    module_id: 'module-x',
    knowledge_map: { summary: 'Map.', nodes },
  });
  const facts = (units) => moduleFacts({
    progress: () => ({
      stages_complete: 0,
      stages_total: 0,
      units_total: 0,
      units_complete: 0,
      units_needing_map: 0,
    }),
    unitsFor: (moduleId) => (moduleId === 'module-x' ? units : []),
  }, module);

  const none = facts([unit(point(), point(), point(), point(), point())]);
  check('0 of 5 points shows the incomplete count',
    none === 'Topics: 0 of 5 lecture points', none);

  const partial = facts([unit(point([]), point(['concept-a']), point(), point(), point())]);
  check('a present empty list counts as looked at',
    partial === 'Topics: 2 of 5 lecture points', partial);

  const complete = facts([unit(
    point(['concept-a']),
    point([]),
    point(['concept-b']),
    point(['concept-c']),
    point(['concept-d']),
  )]);
  check('5 of 5 points shows nothing', complete === '', complete);

  check('a course without lecture points shows nothing',
    facts([]) === '' && facts([{ id: 'unit-bare', module_id: 'module-x' }]) === '',
    facts([]) + '|' + facts([{ id: 'unit-bare', module_id: 'module-x' }]));
};
