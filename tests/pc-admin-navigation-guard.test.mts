import assert from 'node:assert/strict';
import {test} from 'node:test';
import {installNavigationGuard, retainNavigation} from '../app/pc-admin/src/app/navigation-guard.mjs';

test('the capture listener retains a blocked owner across POP until its own cleanup', t => {
  const pushState = t.mock.fn<(state: unknown, title: string, href: string) => void>();
  const target = Object.assign(new EventTarget(), {history: {pushState}});
  const subscribe = t.mock.method(target, 'addEventListener');
  installNavigationGuard(target);
  installNavigationGuard(target);
  assert.equal(subscribe.mock.callCount(), 1);
  const subscription = subscribe.mock.calls[0];
  assert.ok(subscription);
  assert.equal(subscription.arguments[0], 'popstate');
  assert.deepEqual(subscription.arguments[2], {capture: true});

  const router = t.mock.fn();
  target.addEventListener('popstate', router);
  const pop = () => target.dispatchEvent(new Event('popstate'));
  pop();
  assert.equal(router.mock.callCount(), 1);
  assert.equal(pushState.mock.callCount(), 0);

  function expectBlockedPop(state: unknown, url: string) {
    const count = pushState.mock.callCount();
    pop();
    assert.equal(pushState.mock.callCount(), count + 1);
    assert.deepEqual(pushState.mock.calls[count]?.arguments, [state, '', url]);
    assert.equal(router.mock.callCount(), 1);
  }

  const candidateUrl = 'https://workbench.test/incidents/candidates/1';
  const candidateState = {idx: 2, key: 'candidate'};
  const releaseCandidate = retainNavigation(candidateUrl, candidateState);
  expectBlockedPop(candidateState, candidateUrl);

  const incidentUrl = 'https://workbench.test/incidents/2';
  const incidentState = {idx: 3, key: 'incident'};
  const releaseFirstIncident = retainNavigation(incidentUrl, incidentState);
  expectBlockedPop(incidentState, incidentUrl);
  releaseFirstIncident();
  expectBlockedPop(candidateState, candidateUrl);

  const releaseIncident = retainNavigation(incidentUrl, incidentState);
  releaseCandidate();
  releaseFirstIncident();
  expectBlockedPop(incidentState, incidentUrl);

  releaseIncident();
  pop();
  assert.equal(router.mock.callCount(), 2);
  assert.equal(pushState.mock.callCount(), 4);
});
