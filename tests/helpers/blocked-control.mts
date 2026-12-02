import assert from 'node:assert/strict';
import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';

type Browser = NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
type Gesture = 'click' | 'Enter';

export function blockedControl(selector: string): string {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    return Boolean(el && (el.disabled || el.matches('[aria-disabled="true"]')));
  })()`;
}

// Count fetch attempts even if the browser aborts them before the server sees them.
export async function observeCommandAttempts(browser: Browser) {
  await browser.evaluate(`(() => {
    const counts = globalThis.__blockedControlRequests = {posts: 0, receiptGets: 0};
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (method === 'POST') counts.posts++;
      if (method === 'GET' && path.includes('commands/')) counts.receiptGets++;
      return original(input, init);
    };
  })()`);
  return () => browser.evaluate('globalThis.__blockedControlRequests');
}

export async function clickAndPressEnter(browser: Browser, selector: string, afterGesture: (gesture: Gesture) => Promise<void>) {
  const target = `document.querySelector(${JSON.stringify(selector)})`;
  const point: unknown = await browser.waitFor(`(async () => {
    const el = ${target};
    el.scrollIntoView({block: 'center', inline: 'center', behavior: 'instant'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = el.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    const wrapper = el.closest('.ds-read-only-control[data-readonly-disabled]');
    const nativeDisabled = el.disabled;
    const hitsNativeParent = nativeDisabled && hit?.contains(el) && getComputedStyle(el).pointerEvents === 'none';
    if (!rect.width || !rect.height || !hit || (!el.contains(hit) && hit !== wrapper && !hitsNativeParent)) {
      throw Error('Cannot click the centre of blocked control ' + ${JSON.stringify(selector)});
    }

    const listeners = new AbortController();
    const probe = globalThis.__blockedControlInput = {el, listeners, click: null, Enter: null};
    const record = event => {
      if (!event.isTrusted) return;
      const path = event.composedPath();
      if (event.type === 'click' && (path.includes(el) || (!nativeDisabled && wrapper && path.includes(wrapper)))) probe.click ??= event;
      if (event.type === 'keydown' && event.key === 'Enter' && path.includes(el)) probe.Enter ??= event;
    };
    const options = {capture: true, signal: listeners.signal};
    document.addEventListener('click', record, options);
    document.addEventListener('keydown', record, options);
    return {x, y, nativeDisabled};
  })()`);
  // The wrapper can prevent the default only after document capture has recorded the event.
  const assertEvent = async (gesture: Gesture, nativeDisabled: boolean) => {
    const prevented = await browser.evaluate(`globalThis.__blockedControlInput.${gesture}?.defaultPrevented ?? null`);
    if (nativeDisabled) {
      assert.equal(prevented, null, selector + ' must receive no trusted ' + gesture + ' event while natively disabled');
    } else {
      assert.notEqual(prevented, null, selector + ' must receive a trusted ' + gesture + ' event');
      assert.equal(prevented, true, selector + ' must prevent the default action of the trusted ' + gesture + ' event');
    }
  };
  const checkGesture = async (gesture: Gesture) => {
    await browser.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300))))');
    assert.equal(await browser.evaluate(blockedControl(selector)), true, selector + ' must stay blocked after ' + gesture);
    await afterGesture(gesture);
  };
  try {
    assert.ok(point && typeof point === 'object' && 'x' in point && typeof point.x === 'number'
      && 'y' in point && typeof point.y === 'number', selector + ' must have a clickable centre');
    assert.ok('nativeDisabled' in point && typeof point.nativeDisabled === 'boolean', selector + ' must expose its native disabled state');
    const {nativeDisabled} = point;
    const mouse = {x: point.x, y: point.y, button: 'left', clickCount: 1};
    await browser.command('Input.dispatchMouseEvent', {type: 'mousePressed', ...mouse});
    await browser.command('Input.dispatchMouseEvent', {type: 'mouseReleased', ...mouse});
    await assertEvent('click', nativeDisabled);
    await checkGesture('click');

    assert.equal(await browser.evaluate(`(() => {
      const el = globalThis.__blockedControlInput.el;
      el.focus();
      return el === ${target} && (document.activeElement === el) === ${!nativeDisabled};
    })()`), true, selector + (nativeDisabled ? ' must reject keyboard focus while natively disabled' : ' must receive keyboard focus before Enter'));
    const enter = {key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13};
    await browser.command('Input.dispatchKeyEvent', {type: 'keyDown', ...enter, text: '\r'});
    try {
      await assertEvent('Enter', nativeDisabled);
    } finally {
      await browser.command('Input.dispatchKeyEvent', {type: 'keyUp', ...enter});
    }
    await checkGesture('Enter');
  } finally {
    await browser.evaluate('globalThis.__blockedControlInput?.listeners.abort(); delete globalThis.__blockedControlInput');
  }
}
