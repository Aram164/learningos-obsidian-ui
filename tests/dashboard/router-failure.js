'use strict';
const { boot, VIEW, check, heading, tick } = require('./support');

/*
 * Router transaction boundaries (Phase C1): each failure hypothesis is
 * reproduced and judged independently. A navigation may only commit pane
 * history and the remembered route once the host move has succeeded; a
 * history move may not consume its entry when the move fails; overlapping
 * navigations may not push duplicate history. Persistence failing after a
 * successful host move must surface without rolling the visible route back.
 */

function deferred() {
  const held = {};
  held.promise = new Promise((resolve, reject) => {
    held.resolve = resolve;
    held.reject = reject;
  });
  return held;
}

const settle = async (promise) => {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
};

const bootDesk = () => boot({ settings: { uiDesign: 'study-desk', pinHome: false } });

module.exports = async function run() {
  heading('Router: host failure does not commit route or history');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const leaf = app.workspace.getLeavesOfType(VIEW.module)[0];
    const original = leaf.setViewState.bind(leaf);
    leaf.setViewState = async () => { throw new Error('host refused the fixture move'); };
    const error = await settle(plugin.nav.openUnit('unit-fixture-sad-l04'));
    leaf.setViewState = original;
    check('the host failure surfaces to the caller',
      error !== null && String(error.message).includes('host refused'));
    check('a failed host move leaves the remembered route on the source',
      plugin.router.snapshot().current.name === 'module-groups',
      plugin.router.snapshot().current.name);
    await plugin.router.movePaneHistory(leaf, 'back');
    check('a failed host move added no history entry (Back goes straight Home)',
      plugin.router.snapshot().current.name === 'home',
      plugin.router.snapshot().current.name);
    plugin.onunload();
  }

  heading('Router: a failed Back move does not consume its entry');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const leaf = app.workspace.getLeavesOfType(VIEW.unit)[0];
    check('setup: Back is available after two navigations',
      plugin.router.paneHistoryAvailable(leaf, 'back') === true);
    const original = leaf.setViewState.bind(leaf);
    leaf.setViewState = async () => { throw new Error('host refused the fixture move'); };
    const error = await settle(plugin.router.movePaneHistory(leaf, 'back'));
    leaf.setViewState = original;
    check('the failed Back failure surfaces to the caller',
      error !== null && String(error.message).includes('host refused'));
    check('a failed Back move keeps its entry and invents no Forward entry',
      plugin.router.paneHistoryAvailable(leaf, 'back') === true
      && plugin.router.paneHistoryAvailable(leaf, 'forward') === false);
    await plugin.router.movePaneHistory(leaf, 'back');
    check('the kept entry still navigates to Modules afterwards',
      plugin.router.snapshot().current.name === 'module-groups',
      plugin.router.snapshot().current.name);
    plugin.onunload();
  }

  heading('Router: persistence failing after the host move keeps the visible route');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const leaf = app.workspace.getLeavesOfType(VIEW.unit)[0];
    const persist = plugin.persistSettings.bind(plugin);
    let armed = true;
    plugin.persistSettings = (...args) => {
      if (armed) {
        armed = false;
        return Promise.reject(new Error('persist failed in fixture'));
      }
      return persist(...args);
    };
    const error = await settle(plugin.router.movePaneHistory(leaf, 'back'));
    check('the persistence failure surfaces to the caller',
      error !== null && String(error.message).includes('persist failed'));
    check('the view and the remembered route stay on the destination after a post-move persistence failure',
      leaf.viewType === VIEW.module
      && plugin.router.snapshot().current.name === 'module-groups',
      `${leaf.viewType} / ${plugin.router.snapshot().current.name}`);
    plugin.onunload();
  }

  heading('Router: overlapping navigations do not duplicate history');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const gate = deferred();
    const persist = plugin.persistSettings.bind(plugin);
    let first = true;
    plugin.persistSettings = (...args) => {
      if (first) {
        first = false;
        return gate.promise.then(() => persist(...args));
      }
      return persist(...args);
    };
    const target = { name: 'atlas', concept: 'concept-bayes', lens: 'prerequisites', depth: 1 };
    const one = plugin.router.navigate(target);
    const two = plugin.router.navigate(target);
    await tick();
    gate.resolve();
    await Promise.all([one, two]);
    const leaf = app.workspace.getLeavesOfType(VIEW.atlas)[0];
    check('two overlapping navigations to one route end on that route',
      leaf !== undefined && plugin.router.snapshot().current.name === 'atlas');
    await plugin.router.movePaneHistory(leaf, 'back');
    const afterFirstBack = plugin.router.snapshot().current.name;
    await plugin.router.movePaneHistory(leaf, 'back');
    check('Back twice after overlapping navigations reaches Home (no duplicated Modules entry)',
      afterFirstBack === 'module-groups'
      && plugin.router.snapshot().current.name === 'home',
      `${afterFirstBack} -> ${plugin.router.snapshot().current.name}`);
    plugin.onunload();
  }

  heading('Router: successful navigation renders enabled history controls');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const leaf = app.workspace.getLeavesOfType(VIEW.unit)[0];
    const buttons = leaf.view.contentEl.find('sd-history-button');
    check('the destination renders Back enabled and Forward disabled after a forward move',
      buttons.length === 2 && buttons[0].disabled === false && buttons[1].disabled === true,
      buttons.map((button) => String(button.disabled)).join(','));
    plugin.onunload();
  }
};
