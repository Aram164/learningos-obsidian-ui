'use strict';
const { boot, VIEW, tick, check, heading } = require('./support');

/*
 * Diagnostics › Operations: the detail panel belongs to the row that asked for
 * it (F3). Core answers in any order, so a late answer for a row the learner
 * has already left must not replace the current detail, must not blame the
 * current row with a stale failure, and must not end the loading state of a
 * request that is still pending.
 */

const A = 'request-alpha';
const B = 'request-beta';

function deferred() {
  const held = {};
  held.promise = new Promise((resolve, reject) => {
    held.resolve = resolve;
    held.reject = reject;
  });
  return held;
}

function row(requestId, capability) {
  return {
    trace_id: `trace-${requestId}`,
    request_id: requestId,
    capability,
    started_at: 1789873707.284,
    duration_ms: 287.4,
    attempts: 1,
    replayed: false,
    first_failure_stage: null,
    canonical_outcome: 'COMMITTED',
    recovery_requirement: 'none',
    needs_attention: false,
  };
}

function detail(requestId, capability) {
  return {
    request_id: requestId,
    capability,
    diagnosis: {
      first_failure_stage: null,
      execution_outcome: 'committed',
      canonical_outcome: 'COMMITTED',
      projection_outcome: 'published',
      recovery_requirement: 'none',
      authoritative_evidence: [`receipt:operations/transactions/${requestId}.yaml`],
      attempts: [{ span: '00f067aa0ba902b7', status: 'ok', replay_of: null }],
      reasons: ['a committed receipt and its ledger entry agree'],
    },
    timeline: [
      { stage: 'Core admitted request', state: 'passed', detail: null },
      { stage: 'Transaction committed', state: 'passed', detail: null },
    ],
    observed_snapshot: 'sha256:abc',
    ui_outcome: 'SETTLED',
    facts: {
      transaction_id: requestId,
      receipt_path: `operations/transactions/${requestId}.yaml`,
      snapshot_before: 'sha256:000',
      snapshot_after: 'sha256:abc',
    },
  };
}

/* Every detail request is held until the test settles it, in the order the
 * test chooses; `requested` records what the view asked Core for. */
async function openOperations() {
  const { app, plugin } = await boot();
  const held = new Map();
  const requested = [];
  plugin.gateway.operationsList = async () => ({
    operations: [row(A, 'fixture.alpha'), row(B, 'fixture.beta')],
  });
  plugin.gateway.operationsDetail = (requestId) => {
    requested.push(requestId);
    const request = deferred();
    if (!held.has(requestId)) held.set(requestId, []);
    held.get(requestId).push(request);
    return request.promise;
  };
  await plugin.nav.openDiagnostics();
  await tick();
  const view = app.workspace.getLeavesOfType(VIEW.diagnostics)[0].view;
  view.contentEl.find('los-subtabs')[0].findText('los-btn', 'Operations').fire('click');
  await tick(); await tick();
  const select = (capability) => view.contentEl.find('los-btn')
    .find((control) => control.allText().includes(capability)).fire('click');
  const text = () => view.contentEl.allText();
  const request = (id, attempt = 0) => held.get(id)?.[attempt];
  return { plugin, view, request, requested, select, text };
}

module.exports = async function run() {
  heading('Diagnostics › Operations: detail answers are bound to the selection that requested them');
  {
    const { plugin, request, select, text } = await openOperations();
    check('both fixture rows render once the list settles',
      text().includes('fixture.alpha') && text().includes('fixture.beta'));
    select('fixture.alpha');
    select('fixture.beta');
    check('selecting a second row starts its own request while the first is still pending',
      request(A) && request(B));
    request(B).resolve(detail(B, 'fixture.beta'));
    await tick(); await tick();
    check('the newer selection shows its own detail once it settles',
      text().includes('Request request-beta') && !text().includes('Request request-alpha'));
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    check('a late answer for the row the learner left cannot replace the current detail',
      text().includes('Request request-beta') && !text().includes('Request request-alpha')
      && text().includes('Outcomes'));
    plugin.onunload();
  }
  {
    const { plugin, request, select, text } = await openOperations();
    select('fixture.alpha');
    select('fixture.beta');
    request(B).resolve(detail(B, 'fixture.beta'));
    await tick(); await tick();
    request(A).reject(new Error('stale failure for the row the learner left'));
    await tick(); await tick();
    check('a late failure for the row the learner left is not shown under the current one',
      text().includes('Request request-beta') && !text().includes('Operation unavailable')
      && !text().includes('stale failure for the row the learner left'));
    plugin.onunload();
  }
  {
    const { plugin, request, select, text } = await openOperations();
    select('fixture.alpha');
    select('fixture.beta');
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    check('an earlier request settling does not end the loading state of the one still pending',
      text().includes('Loading operation') && text().includes('request-beta'));
    request(B).resolve(detail(B, 'fixture.beta'));
    await tick(); await tick();
    check('the pending request shows its own detail when it settles',
      text().includes('Request request-beta') && !text().includes('Loading operation'));
    plugin.onunload();
  }
  {
    const { plugin, request, select, text, requested } = await openOperations();
    select('fixture.alpha');
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    select('fixture.alpha');
    await tick(); await tick();
    check('re-selecting the row whose detail is already shown does not ask Core again',
      text().includes('Request request-alpha') && requested.filter((id) => id === A).length === 1);
    plugin.onunload();
  }
  {
    const { plugin, request, select, text } = await openOperations();
    select('fixture.alpha');
    request(A).resolve(detail('request-unrelated', 'fixture.gamma'));
    await tick(); await tick();
    check('a detail that answers for a different request explains itself instead of a bare section',
      text().includes('Operation detail unavailable')
      && text().includes('request-unrelated') && !text().includes('fixture.gamma') && !text().includes('Outcomes'));
    plugin.onunload();
  }
  {
    const { plugin, view, request, requested, select, text } = await openOperations();
    select('fixture.alpha');
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    plugin.gateway.operationsList = async () => ({
      operations: [row(A, 'fixture.alpha'), row(B, 'fixture.beta')],
    });
    view.contentEl.find('los-btn').find((control) => control.allText().includes('Refresh operations')).fire('click');
    await tick(); await tick();
    check('refreshing the list also re-asks Core for the selected detail',
      requested.filter((id) => id === A).length === 2, requested.join(','));
    if (request(A, 1)) {
      request(A, 1).resolve(detail(A, 'fixture.alpha-refreshed'));
      await tick(); await tick();
    }
    check('the refreshed detail replaces the pre-refresh detail',
      text().includes('fixture.alpha-refreshed') && !text().includes('Request request-alpha\nfixture.alpha\n'));
    plugin.onunload();
  }
  {
    const { plugin, view, request, select, text } = await openOperations();
    select('fixture.alpha');
    view.contentEl.find('los-btn').find((control) => control.allText().includes('Refresh operations')).fire('click');
    await tick(); await tick();
    request(A).resolve(detail(A, 'fixture.stale-alpha'));
    await tick(); await tick();
    check('a detail request started before refresh cannot repopulate the refreshed detail',
      !text().includes('fixture.stale-alpha') && text().includes('Loading operation'),
      text().slice(0, 200));
    if (request(A, 1)) {
      request(A, 1).resolve(detail(A, 'fixture.alpha-refreshed'));
      await tick(); await tick();
      check('the post-refresh detail request shows its own answer',
        text().includes('fixture.alpha-refreshed'));
    }
    plugin.onunload();
  }
  {
    const { plugin, view, request, select, text } = await openOperations();
    select('fixture.alpha');
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    plugin.gateway.operationsList = async () => { throw new Error('refresh failed in fixture'); };
    view.contentEl.find('los-btn').find((control) => control.allText().includes('Refresh operations')).fire('click');
    await tick(); await tick();
    check('a failed refresh shows the list error instead of presenting the old detail as fresh',
      text().includes('Operations unavailable') && text().includes('refresh failed in fixture'));
    plugin.gateway.operationsList = async () => ({ operations: [row(A, 'fixture.alpha')] });
    view.contentEl.findText('los-btn', 'Try again').fire('click');
    await tick(); await tick();
    check('retrying a failed refresh requests fresh detail for the retained selection', Boolean(request(A, 1)));
    request(A, 1)?.resolve(detail(A, 'fixture.alpha-after-retry'));
    await tick(); await tick();
    check('the detail returned after retry is rendered', text().includes('fixture.alpha-after-retry'));
    plugin.gateway.operationsList = async () => { throw new Error('second refresh failed'); };
    view.contentEl.findText('los-btn', 'Refresh operations').fire('click');
    await tick(); await tick();
    plugin.gateway.operationsList = async () => ({ operations: [row(B, 'fixture.beta')] });
    view.contentEl.findText('los-btn', 'Try again').fire('click');
    await tick(); await tick();
    check('retry clears a selection that is absent from the refreshed list',
      view.selectedRequest === null && !request(A, 2) && !text().includes('Operation detail'));
    plugin.onunload();
  }
  {
    const { plugin, view, request, select, text } = await openOperations();
    select('fixture.alpha');
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    const list = deferred();
    plugin.gateway.operationsList = () => list.promise;
    view.contentEl.findText('los-btn', 'Refresh operations').fire('click');
    const before = text();
    await view.leaf.setViewState({ type: 'markdown', state: {} });
    list.resolve({ operations: [row(A, 'fixture.alpha')] });
    await tick(); await tick();
    check('a list finishing after close neither starts detail nor redraws',
      !request(A, 1) && text() === before);
    request(A, 1)?.resolve(detail(A, 'fixture.unexpected-alpha'));
    plugin.onunload();
  }
  {
    const { plugin, view, request, select, text } = await openOperations();
    select('fixture.alpha');
    const before = text();
    await view.leaf.setViewState({ type: 'markdown', state: {} });
    request(A).resolve(detail(A, 'fixture.alpha'));
    await tick(); await tick();
    check('a detail answering after the Diagnostics view closed does not render into it',
      view.contentEl.allText() === before,
      view.contentEl.allText().slice(0, 120));
    plugin.onunload();
    void view;
  }
  for (const staleOutcome of ['success while loading', 'success after loading', 'error while loading']) {
    const { plugin, request, select, text } = await openOperations();
    select('fixture.alpha');
    select('fixture.beta');
    select('fixture.alpha');
    const stale = request(A);
    const current = request(A, 1);
    const afterLoading = staleOutcome === 'success after loading';
    if (afterLoading) {
      current.resolve(detail(A, 'fixture.latest-alpha'));
      await tick(); await tick();
    }
    if (staleOutcome === 'error while loading') {
      stale.reject(new Error('stale failure for the first alpha request'));
    } else {
      stale.resolve(detail(A, 'fixture.stale-alpha'));
    }
    await tick(); await tick();
    if (afterLoading) {
      check('A → B → A keeps the latest A detail when the first A answers last',
        text().includes('fixture.latest-alpha') && !text().includes('fixture.stale-alpha'));
    } else {
      check(`A → B → A keeps loading the latest A after the first A settles (${staleOutcome})`,
        text().includes('Loading operation') && !text().includes('fixture.stale-alpha')
        && !text().includes('stale failure for the first alpha request'));
      current.resolve(detail(A, 'fixture.latest-alpha'));
      await tick(); await tick();
      check(`A → B → A shows the latest A detail (${staleOutcome})`,
        text().includes('fixture.latest-alpha') && !text().includes('Loading operation')
        && !text().includes('stale failure for the first alpha request'));
    }
    request(B).resolve(detail(B, 'fixture.beta'));
    await tick();
    plugin.onunload();
  }
};
