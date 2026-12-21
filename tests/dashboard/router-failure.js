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

  heading('Router: partial host success (reveal fails after the move) does not roll back');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const leaf = app.workspace.getLeavesOfType(VIEW.module)[0];
    const reveal = app.workspace.revealLeaf.bind(app.workspace);
    app.workspace.revealLeaf = async () => { throw new Error('reveal failed in fixture'); };
    const error = await settle(plugin.nav.openUnit('unit-fixture-sad-l04'));
    app.workspace.revealLeaf = reveal;
    check('the reveal failure surfaces to the caller',
      error !== null && String(error.message).includes('reveal failed'));
    check('a move the host already made keeps the destination as the remembered route',
      plugin.router.snapshot().current.name === 'unit'
      && app.workspace.getLeavesOfType(VIEW.unit)[0] === leaf,
      plugin.router.snapshot().current.name);
    check('the destination is persisted before the post-move failure surfaces',
      plugin._data?.navigation?.current?.name === 'unit');
    check('the destination keeps its Back entry after a post-move reveal failure',
      plugin.router.paneHistoryAvailable(leaf, 'back') === true);
    await plugin.router.movePaneHistory(leaf, 'back');
    check('Back from the partially revealed destination still reaches Modules',
      plugin.router.snapshot().current.name === 'module-groups',
      plugin.router.snapshot().current.name);
    plugin.onunload();
  }

  heading('Router: a held tentative navigation cannot leak into an unrelated settings save');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    await plugin.persistSettings();
    const leaf = app.workspace.getLeavesOfType(VIEW.module)[0];
    const gate = deferred();
    const original = leaf.setViewState.bind(leaf);
    leaf.setViewState = async (...args) => { await gate.promise; return original(...args); };
    const held = plugin.nav.openUnit('unit-fixture-sad-l04');
    await tick(); await tick();
    await plugin.persistSettings();
    await tick(); await tick();
    check('the serialized navigation stays on the committed route while the next move is held',
      plugin._data?.navigation?.current?.name === 'module-groups',
      plugin._data?.navigation?.current?.name);
    leaf.setViewState = original;
    gate.reject(new Error('host refused the held move'));
    const error = await settle(held);
    check('the held move failure still surfaces', error !== null);
    check('persisted, remembered and actual routes agree after the held move fails',
      plugin.router.snapshot().current.name === 'module-groups'
      && plugin._data?.navigation?.current?.name === 'module-groups'
      && app.workspace.getLeavesOfType(VIEW.module)[0] === leaf);
    plugin.onunload();
  }

  heading('Router: a late setViewState error reconciles an already adopted state');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const leaf = app.workspace.getLeavesOfType(VIEW.module)[0];
    const setViewState = leaf.setViewState.bind(leaf);
    leaf.setViewState = async (...args) => {
      await setViewState(...args);
      throw new Error('host failed after adopting the destination');
    };
    const error = await settle(plugin.nav.openUnit('unit-fixture-sad-l04'));
    leaf.setViewState = setViewState;
    check('a host rejection after adoption preserves the visible and persisted destination',
      error?.message.includes('after adopting') && leaf.viewType === VIEW.unit
      && plugin.router.snapshot().current.name === 'unit'
      && plugin._data?.navigation?.current?.name === 'unit');
    plugin.onunload();
  }

  heading('Router: remember() cannot be clobbered by a competing failed navigation');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const leaf = app.workspace.getLeavesOfType(VIEW.module)[0];
    const gate = deferred();
    const original = leaf.setViewState.bind(leaf);
    leaf.setViewState = async (...args) => { await gate.promise; return original(...args); };
    const held = settle(plugin.nav.openUnit('unit-fixture-sad-l04'));
    await tick();
    const remembered = plugin.router.remember({ name: 'module-list', groupId: 'group-fixture', query: 'kept' });
    await tick();
    leaf.setViewState = original;
    gate.reject(new Error('host refused the held move'));
    await held;
    await remembered;
    const current = plugin.router.snapshot().current;
    check('a source refinement remembered during a failed navigation survives its rollback',
      current.name === 'module-list' && current.query === 'kept',
      `${current.name}/${current.query ?? ''}`);
    plugin.onunload();
  }

  heading('Router: a failing preparation callback rolls the tentative route back');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    plugin.router.openOverlay({ kind: 'global-search', query: 'kept', filter: 'all' });
    const error = await settle(plugin.nav.openUnit('unit-fixture-sad-l04', null, () => {
      throw new Error('prepare failed in fixture');
    }));
    check('the preparation failure surfaces to the caller',
      error !== null && String(error.message).includes('prepare failed'));
    check('a failed preparation leaves the remembered route and overlay on the source',
      plugin.router.snapshot().current.name === 'module-groups'
      && plugin.router.snapshot().overlay?.kind === 'global-search',
      plugin.router.snapshot().current.name);
    plugin.onunload();
  }

  heading('Router: a displaced module view cannot apply a queued tab refinement');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModuleDetail('module-fixture-m2');
    const origin = app.workspace.getLeavesOfType(VIEW.module)[0];
    const moduleView = origin.view;
    const gate = deferred();
    const setViewState = origin.setViewState.bind(origin);
    origin.setViewState = async (...args) => { await gate.promise; return setViewState(...args); };
    const move = plugin.nav.openUnit('unit-fixture-sad-l04');
    await tick();
    const refinement = moduleView.selectTab('sources');
    gate.resolve();
    await Promise.all([move, refinement]);
    check('a refinement from the replaced view leaves the unit visible and remembered',
      origin.viewType === VIEW.unit && plugin.router.snapshot().current.name === 'unit'
      && plugin._data?.navigation?.current?.name === 'unit');
    plugin.onunload();
  }

  heading('Router: a queued navigation does not execute after plugin unload');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const leaf = app.workspace.getLeavesOfType(VIEW.module)[0];
    const gate = deferred();
    const original = leaf.setViewState.bind(leaf);
    leaf.setViewState = async (...args) => { await gate.promise; return original(...args); };
    const first = settle(plugin.nav.openUnit('unit-fixture-sad-l04'));
    await tick();
    const queued = settle(plugin.router.navigate({ name: 'garden' }));
    await tick();
    plugin.onunload();
    leaf.setViewState = original;
    gate.resolve();
    await first;
    const queuedError = await queued;
    check('the queued navigation is discarded quietly after unload instead of moving a leaf',
      queuedError === null && leaf.viewType !== (VIEW.garden ?? 'learningos-garden')
      && app.workspace.getLeavesOfType(VIEW.garden ?? 'learningos-garden').length === 0);
  }

  heading('Router: a queued navigation whose explicit pane closed is discarded');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    await plugin.nav.openUnit('unit-fixture-sad-l04');
    const leaf = app.workspace.getLeavesOfType(VIEW.unit)[0];
    const gate = deferred();
    const original = leaf.setViewState.bind(leaf);
    leaf.setViewState = async (...args) => { await gate.promise; return original(...args); };
    const first = settle(plugin.nav.openModules());
    await tick();
    const queued = settle(plugin.router.navigate({ name: 'atlas', concept: null, lens: 'prerequisites', depth: 1 }, { preferredLeaf: leaf }));
    await tick();
    leaf.detach();
    leaf.setViewState = original;
    gate.resolve();
    await first;
    const queuedError = await queued;
    const atlasLeaf = app.workspace.getLeavesOfType(VIEW.atlas)[0];
    check('a gesture from the closed pane does not move a different pane',
      queuedError === null && atlasLeaf === undefined && leaf.viewType !== VIEW.atlas);
    plugin.onunload();
  }

  heading('Router: queued Atlas actions use their originating pane and its settled route');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const origin = app.workspace.getLeavesOfType(VIEW.module)[0];
    const other = app.workspace.getLeaf(true);
    await other.setViewState({ type: VIEW.home, state: {} });
    const gate = deferred();
    const original = origin.setViewState.bind(origin);
    origin.setViewState = async (...args) => { await gate.promise; return original(...args); };
    const first = plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    const second = plugin.nav.openAtlas({ concept: 'concept-logistic-regression' });
    app.workspace.setActiveLeaf(other);
    origin.setViewState = original;
    gate.resolve();
    await Promise.all([first, second]);
    check('changing focus while queued does not redirect the second action to another pane',
      other.viewType === VIEW.home && origin.view.getState().concept === 'concept-logistic-regression');
    await plugin.router.movePaneHistory(origin, 'back');
    // #31: a second concept is another place in the Study Desk pane, so Back
    // returns to the first concept, then to the view that opened the Atlas.
    check('Back from a re-centred Atlas returns to the concept it left (#31)',
      origin.viewType === VIEW.atlas && origin.view.getState().concept === 'concept-bayes');
    await plugin.router.movePaneHistory(origin, 'back');
    check('a second Back leaves the Atlas for the view that opened it',
      origin.viewType === VIEW.module);
    plugin.onunload();
  }

  heading('Router: focusing another pane during the settings write preserves the queued destination pane');
  {
    const { app, plugin } = await bootDesk();
    await plugin.nav.openModules();
    const origin = app.workspace.getLeavesOfType(VIEW.module)[0];
    const other = app.workspace.getLeaf(true);
    await other.setViewState({ type: VIEW.home, state: {} });
    const gate = deferred();
    const persist = plugin.persistSettings.bind(plugin);
    plugin.persistSettings = () => gate.promise.then(persist);
    const first = plugin.nav.openAtlas({ concept: 'concept-bayes' });
    await tick();
    const second = plugin.nav.openUnit('unit-fixture-sad-l04');
    app.workspace.setActiveLeaf(other);
    gate.resolve();
    await Promise.all([first, second]);
    check('the queued action targets the pane attended when it was requested',
      origin.viewType === VIEW.unit && other.viewType === VIEW.home);
    plugin.onunload();
  }

  heading('Router: preparation failure releases the still-empty pane it allocated');
  {
    const { app, plugin } = await bootDesk();
    const home = app.workspace.getLeavesOfType(VIEW.home)[0];
    home.setPinned(true);
    let allocated;
    const error = await settle(plugin.nav.openUnit('unit-fixture-sad-l04', null, (leaf) => {
      allocated = leaf;
      throw new Error('prepare failed on a new pane');
    }));
    check('failed preparation leaves no empty extra pane',
      error !== null && allocated !== home && allocated?.detached === true);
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
