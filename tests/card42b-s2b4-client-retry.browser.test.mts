import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { withT11Fixture, t11Http } from './helpers/t11-completion-fixture.mjs';
import type { T11Fixture } from './helpers/t11-completion-fixture.mjs';
import { ownerTransferBrowser } from './helpers/t29-owner-transfer-browser-fixture.mjs';
import { record, text } from './helpers/t29-owner-transfer-http-fixture.mjs';
import { launchSystemBrowser, closeBrowserTestResources } from './helpers/p2-006-browser-harness.mjs';
import { clickWorkbenchControl, openWorkbenchDialog, openWorkbenchStep } from './helpers/heroui-workbench-controls.mjs';
import { withWeb01Fixture } from './helpers/web01-workbench-fixture.mjs';
import { withT22Fixture } from './helpers/wbint-t22-fixture.mjs';
import { withScene, fillClose, confirmClose, openDetail, noteText } from './helpers/card37a-optimistic-fixture.mjs';

type Browser = NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
type FeedbackBrowser = Pick<Browser, 'evaluate' | 'waitFor'>;

async function retryBrowser(url: string, cookie: T11Fixture['browserCookies'][number], purpose: string, run: (browser: Browser) => Promise<void>) {
  assert.ok(typeof cookie.url === 'string');
  const directory = join(tmpdir(), `card42b-s2b4-${randomUUID()}`);
  await mkdir(directory);
  const screenshots: { file: string; width: number; height: number; sha256: string }[] = [];
  let browser: Browser | undefined;
  let error: unknown;
  try {
    browser = await launchSystemBrowser({
      url,
      width: 1920,
      height: 1080,
      cookies: [{ ...cookie, url: cookie.url }],
    });
    assert.ok(browser);
    await browser.command('Page.enable');
    await run(browser);
    const pixels = Buffer.from(await browser.screenshot(), 'base64');
    const file = join(directory, purpose + '.png');
    await writeFile(file, pixels);
    screenshots.push({ file, width: pixels.readUInt32BE(16), height: pixels.readUInt32BE(20), sha256: createHash('sha256').update(pixels).digest('hex') });
    console.log('CARD42B_S2B4_BROWSER ' + JSON.stringify({ purpose, screenshots }));
  } catch (failure) {
    error = failure;
    if (browser) {
      try {
        await writeFile(join(directory, 'failure.png'), Buffer.from(await browser.screenshot(), 'base64'));
        await writeFile(join(directory, 'failure.json'), JSON.stringify(await browser.evaluate('({text:document.body.innerText,posts:globalThis.__s2b4Posts})')));
      } catch (diagnosticFailure) {
        error = new AggregateError([error, diagnosticFailure], 'BROWSER_FAILURE_DIAGNOSTICS');
      }
    }
  }
  await closeBrowserTestResources([
    async () => {
      await browser?.close();
      if (browser) assert.deepEqual(browser.ownedResourceState(), { processes: 0, profiles: 0, commandTimers: 0, sockets: 0 });
    },
  ], error);
}

async function typeText(browser: Browser, selector: string, value: string) {
  if (selector.startsWith('#completion-')) await openWorkbenchDialog(browser, '#completion-process', '.detail-complete-button');
  await openWorkbenchStep(browser, selector);
  await browser.waitFor(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});return el instanceof HTMLTextAreaElement&&el.checkVisibility()&&!el.disabled;})()`);
  await browser.evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}

async function interruptPosts(browser: FeedbackBrowser, path: string, failures = 1) {
  await browser.evaluate(`(() => {
    const send = globalThis.fetch;
    const posts = globalThis.__s2b4Posts = [];
    const reads = globalThis.__s2b4ReceiptGets = [];
    globalThis.fetch = async (url, options) => {
      if (options?.method === 'POST' && String(url) === ${JSON.stringify(path)}) {
        const body = JSON.parse(options.body);
        posts.push({ body, key: new Headers(options.headers).get('idempotency-key') });
        if (posts.length <= ${failures}) return Response.json(
          { error: { code: 'WORKBENCH_STORAGE_FAILED', retryable: true } }, { status: 503 });
      }
      const response = await send(url, options);
      if ((options?.method ?? 'GET') === 'GET' && String(url).includes('commands/')) {
        reads.push({path: String(url), status: response.status});
      }
      return response;
    };
  })()`);
}

async function assertRetryFeedback(browser: FeedbackBrowser, selector: string, action: string) {
  await browser.waitFor(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes('稍后重试')`);
  const screen = await browser.evaluate(`({
    feedback: document.querySelector(${JSON.stringify(selector)}).textContent,
    retryToasts: [...document.querySelectorAll('.workbench-toast[data-visible="true"]')].filter(el => el.innerText.includes('稍后重试')).length,
    retryMessages: document.body.innerText.split('稍后重试').length - 1,
    networkMessage: document.body.innerText.includes('网络中断')
  })`) as { feedback: string; retryToasts: number; retryMessages: number; networkMessage: boolean };
  assert.ok(screen.feedback.includes(action));
  assert.equal(screen.retryToasts, 1);
  assert.equal(screen.retryMessages, 1);
  assert.equal(screen.networkMessage, false);
  assert.equal(await browser.evaluate('globalThis.__s2b4Posts.length'), 1);
}

async function assertOriginalReplay(browser: FeedbackBrowser) {
  const posts = await browser.evaluate('globalThis.__s2b4Posts') as Array<{ body: { client_command_id: string }; key: string }>;
  const [original, replay] = posts;
  assert.ok(posts.length === 2 && original && replay);
  assert.match(original.body.client_command_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(original.key, original.body.client_command_id);
  assert.deepEqual(replay, original, 'explicit replay must retain the entire command and its idempotency key');
}

test('TicketCompletion canonical 503 shows one 稍后重试 message, no 网络中断, preserves draft and UUID, and replays same client_command_id（合成）', { timeout: 240000 }, async () => {
  await withT11Fixture(async (context) => {
    const ticketId = context.tickets[0]?.ticket.id;
    assert.ok(ticketId);
    const http = await t11Http(context);
    await http.start(ticketId);

    const cookie = context.browserCookies[0];
    assert.ok(cookie);
    await retryBrowser(context.origin + '/workbench/app/items/ticket/' + ticketId, cookie, 'ticket-completion-503', async (browser) => {
      await browser.waitFor("Boolean(document.querySelector('#detail-title'))");
      await openWorkbenchDialog(browser, '#completion-process', '.detail-complete-button');
      await browser.waitFor("document.querySelector('[data-completion-draft-status]')?.textContent.includes('草稿仅在当前浏览器')");

      await interruptPosts(browser, '/api/tickets/' + ticketId + '/complete');
      await typeText(browser, '#completion-process', '内部排查过程（合成）');
      await typeText(browser, '#completion-summary', '故障已恢复（合成）');
      await browser.evaluate("document.querySelector('#completion-confirmed').click()");
      await browser.waitFor("document.querySelector('[data-action=complete-ticket]').disabled===false");

      await browser.evaluate("document.querySelector('[data-action=complete-ticket]').click()");
      await assertRetryFeedback(browser, '.ticket-completion-state', '重新提交');
      assert.equal(await browser.evaluate("document.querySelector('#completion-process').value"), '内部排查过程（合成）');
      assert.equal(await browser.evaluate("document.querySelector('#completion-summary').value"), '故障已恢复（合成）');
      assert.equal(await browser.evaluate("document.querySelector('#completion-confirmed').checked"), true);
      await browser.waitFor("document.querySelector('[data-action=check-completion]')?.innerText.includes('重新提交')");

      // Replay with 「重新提交」: must reuse the exact same client_command_id UUID and commit cleanly.
      await browser.evaluate("document.querySelector('[data-action=check-completion]').click()");
      await browser.waitFor("document.querySelector('.ticket-completion-state')?.textContent.includes('已完工')");

      await assertOriginalReplay(browser);

      const completedCount = (await context.pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pilot_ticket.ticket_event WHERE ticket_id=$1::uuid AND event_type='ticket.completed' AND reason_code='STAFF_COMPLETED'",
        [ticketId],
      )).rows[0]?.n;
      assert.equal(completedCount, 1);
    });
  });
});

test('IncidentOwnerTransfer canonical 503 shows one 稍后重试 message, no 网络中断, keeps draft and UUID, and replays same client_command_id（合成）', { timeout: 240000 }, async () => {
  await ownerTransferBrowser(async (context) => {
    const { browser, incidentId, choose, get, f } = context;
    const target = text(record(f.dispatcher).id);
    await browser.waitFor(`Boolean(document.querySelector('.workbench-select[data-field-label="交接负责人"] select option[value="${target}"]'))`);

    await interruptPosts(browser, '/api/incidents/' + incidentId + '/transfer-owner');
    await choose('交接负责人', target);
    await choose('交接责任组', 'PILOT_IT');
    await choose('交接原因', 'OPERATOR_REVIEWED');
    await browser.waitFor('!document.querySelector("[data-action=submit-owner-transfer]").disabled');
    await browser.evaluate('document.querySelector("[data-action=submit-owner-transfer]").click()');
    await assertRetryFeedback(browser, '[data-owner-transfer-outcome]', '核对结果');
    for (const [label, expected] of [['交接负责人', target], ['交接责任组', 'PILOT_IT'], ['交接原因', 'OPERATOR_REVIEWED']]) {
      assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify('.workbench-select[data-field-label="' + label + '"] select')}).value`), expected);
    }
    await browser.waitFor("document.querySelector('[data-action=check-owner-transfer-operation]')?.innerText.includes('核对结果')");

    // Click 「核对结果」 -> receipt is UNKNOWN -> 「重新提交」 appears -> click 「重新提交」 replays same client_command_id.
    const originalId = await browser.evaluate('globalThis.__s2b4Posts[0].body.client_command_id');
    assert.equal(typeof originalId, 'string');
    const receiptPath = '/api/incidents/' + incidentId + '/commands/' + originalId;
    const readOffset = await browser.evaluate('globalThis.__t29Reads.length');
    assert.equal(await browser.evaluate('globalThis.__s2b4ReceiptGets.length'), 0);
    await browser.evaluate('document.querySelector("[data-action=check-owner-transfer-operation]").click()');
    await browser.waitFor('Boolean(document.querySelector("[data-action=replay-owner-transfer-operation]"))');
    assert.deepEqual(await browser.evaluate('globalThis.__s2b4ReceiptGets'), [{path: receiptPath, status: 200}]);
    assert.equal(await browser.evaluate(`globalThis.__t29Reads.slice(${readOffset}).some(entry => entry.path === ${JSON.stringify(receiptPath)} && entry.status === 200)`), true);
    assert.equal(await browser.evaluate('globalThis.__s2b4Posts.length'), 1, 'receipt lookup must be read-only');
    await browser.evaluate('document.querySelector("[data-action=replay-owner-transfer-operation]").click()');
    await browser.waitFor('document.querySelector("[data-owner-transfer-outcome]")?.textContent.includes("交接已提交")');

    await assertOriginalReplay(browser);

    const after = (await get(`/api/incidents/${incidentId}`)).body;
    assert.equal(after.owner_principal_id, target);
    assert.equal(after.owner_team_id, 'PILOT_IT');
    assert.equal(after.row_version, '2');
  }, { recovery: true });
});

async function failNextRead(browser: FeedbackBrowser, path: string, failure: number | 'network' = 503) {
  await browser.evaluate(`(() => {
    const send = globalThis.fetch;
    const attempts = globalThis.__s2b4FailedReads = [];
    globalThis.fetch = (url, options) => {
      if (String(url) === ${JSON.stringify(path)} && (options?.method ?? 'GET') === 'GET') {
        globalThis.fetch = send;
        attempts.push(String(url));
        const status = ${JSON.stringify(failure)};
        if (status === 'network') return Promise.reject(new TypeError('Failed to fetch（合成）'));
        const body = status === 503 ? {error:{code:'WORKBENCH_STORAGE_FAILED',retryable:true}} : {};
        return Promise.resolve(Response.json(body, {status}));
      }
      return send(url, options);
    };
  })()`);
}

async function assertSingleRetry(browser: FeedbackBrowser, selector: string, action?: string) {
  await browser.waitFor(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(node =>
    node.checkVisibility() && node.innerText.includes('稍后重试') && node.innerText.includes(${JSON.stringify(action ?? '')}))`);
  assert.equal(await browser.evaluate("document.body.innerText.split('稍后重试').length - 1"), 1);
  assert.equal(await browser.evaluate("document.body.innerText.includes('网络中断')"), false);
}

test('a second combined claim 503 restricts the original UUID to receipt lookup and clears the selected session（合成）', async () => {
  await withWeb01Fixture(async (context: T11Fixture) => {
    const id = context.tickets[0]?.ticket.id, cookie = context.browserCookies[0];
    assert.ok(id && cookie);
    await context.runtime.coordinator.runOnce();
    await retryBrowser(context.origin + '/workbench/app/items/ticket/' + id, cookie, 'combined-claim-503', async browser => {
      await interruptPosts(browser, '/api/tickets/' + id + '/take-and-start-with-conversations', 2);
      await browser.waitFor("document.querySelector('[data-action=take-and-start-with-conversations]')?.disabled === false");
      await clickWorkbenchControl(browser, '[data-action=take-and-start-with-conversations]');
      const choice = '[data-session-choice] input[type=checkbox]';
      await clickWorkbenchControl(browser, choice);
      await browser.waitFor(`document.querySelector(${JSON.stringify(choice)})?.checked`);
      const selectedSession = await browser.evaluate("document.querySelector('[data-session-choice] input:checked').closest('[data-session-choice]').dataset.sessionChoice");
      assert.equal(typeof selectedSession, 'string');
      await clickWorkbenchControl(browser, '[data-action=confirm-conversation-handling]');
      await clickWorkbenchControl(browser, '[data-action=check-conversation-handling]');
      const check = '[data-action=check-expired-conversation-handling]';
      await browser.waitFor(`document.querySelector(${JSON.stringify(check)})?.disabled === false`);
      await browser.waitFor("document.querySelector('[data-conversation-draft-status]')?.getAttribute('aria-label') === '草稿已清除'");
      await assertSingleRetry(browser, '.conversation-handling-state', '「核对结果」');
      assert.equal(await browser.evaluate('document.querySelectorAll("[data-action=check-conversation-handling], [data-session-choice] input:checked").length'), 0);
      await assertOriginalReplay(browser);
      const nonce = await browser.evaluate('globalThis.__s2b4Posts[0].body.client_command_id');
      assert.equal(await browser.evaluate('globalThis.__s2b4Posts[0].body.sessions.length'), 1);
      assert.equal(await browser.evaluate('globalThis.__s2b4Posts[0].body.sessions[0].session_id'), selectedSession);
      await clickWorkbenchControl(browser, check);
      await browser.waitFor('globalThis.__s2b4ReceiptGets.length === 1');
      assert.deepEqual(await browser.evaluate('globalThis.__s2b4ReceiptGets'), [{path: '/api/tickets/' + id + '/conversation-handling-commands/' + nonce, status: 200}]);
      assert.equal(await browser.evaluate('globalThis.__s2b4Posts.length'), 2);
    });
  }, {ticketSelfHandlingEnabled: true, ticketSelfHandlingWebSource: false, ticketConversationSelfHandlingEnabled: true, workbenchDraftRecoveryEnabled: true});
});

test('a reply keeps its text, receipt controls and original UUID through failed reads before explicit replay（合成）', async () => {
  await withT22Fixture(async context => {
    const id = context.sessions[0]?.id;
    assert.ok(id);
    const path = '/api/workbench/conversations/' + id + '/messages';
    await retryBrowser(context.origin + '/workbench/app/conversations/' + id, context.browserCookie, 'reply-503', async browser => {
      const reply = '会话重试（合成）', input = 'textarea[data-purpose=messages]', submit = '[data-action=send-conversation-reply]';
      const check = '[data-action=check-messages]';
      const replay = "[...document.querySelectorAll('[aria-label=回复报修人] button')].find(b => b.textContent === '重新提交')";
      await interruptPosts(browser, path);
      await typeText(browser, input, reply);
      await clickWorkbenchControl(browser, submit);
      await assertRetryFeedback(browser, '[data-reply-outcome]', '核对结果');
      const nonce = await browser.evaluate('globalThis.__s2b4Posts[0].body.client_command_id');
      // An UNKNOWN receipt supplies a distinct starting message for the subsequent failed lookup.
      await clickWorkbenchControl(browser, check);
      await browser.waitFor("document.querySelector('[data-reply-outcome]')?.textContent.includes('未找到收据')");
      const receipt = path + '/commands/' + nonce;
      await failNextRead(browser, receipt);
      await clickWorkbenchControl(browser, check);
      await assertSingleRetry(browser, '[data-reply-outcome]', '核对结果');
      assert.deepEqual(await browser.evaluate('globalThis.__s2b4FailedReads'), [receipt]);

      for (const status of [502, 503, 'network'] as const) {
        await failNextRead(browser, '/api/lifecycle/bootstrap', status);
        await browser.waitFor(replay + '?.disabled === false');
        await browser.evaluate(replay + '.click()');
        await browser.waitFor('globalThis.__s2b4FailedReads.length === 1 && ' + replay + '?.disabled === false');
        if (status === 503) await assertSingleRetry(browser, '[data-reply-outcome]', '核对结果');
        if (status === 'network') {
          await browser.waitFor("document.querySelector('[data-reply-outcome]')?.textContent.includes('结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。')");
          assert.equal(await browser.evaluate("document.body.innerText.includes('稍后重试')"), false);
        }
        assert.equal(await browser.evaluate('globalThis.__s2b4Posts.length'), 1);
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(submit)}).disabled`), true);
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(check)}).disabled`), false);
        assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(input)}).value`), reply);
      }
      await browser.evaluate(replay + '.click()');
      await browser.waitFor("document.querySelector('[data-reply-outcome]')?.textContent.includes('已受理发送')");
      await assertOriginalReplay(browser);
    });
  }, {recovery: false});
});

test('closure bootstrap 503 reopens the populated dialog with one retry message before any POST（合成）', async () => {
  await withScene(async scene => {
    const {b, f, id} = scene, writes: string[] = [];
    f.runtime.server.on('request', request => {
      if (request.method === 'POST' && request.url?.startsWith('/api/tickets/' + id + '/')) writes.push(request.url);
    });
    await fillClose(scene);
    await failNextRead(b, '/api/lifecycle/bootstrap');
    await clickWorkbenchControl(b, confirmClose);
    await assertSingleRetry(b, '.ds-closure-dialog .ticket-waiting-state');
    assert.deepEqual(await b.evaluate('globalThis.__s2b4FailedReads'), ['/api/lifecycle/bootstrap']);
    assert.equal(await b.evaluate("document.querySelector('.ds-closure-dialog textarea').value"), noteText);
    assert.deepEqual(writes, []);
  });
});

test('board follow 503 directs the operator to open the item and check the original receipt（合成）', async () => {
  await withScene(async scene => {
    const {b, card, id} = scene;
    await interruptPosts(b, '/api/workbench/items/ticket/' + id + '/follow');
    await b.evaluate(`document.querySelector(${JSON.stringify(card + ' .card-open')}).focus()`);
    await clickWorkbenchControl(b, card + ' [data-action=board-action-menu]');
    await clickWorkbenchControl(b, '[data-action=board-toggle-follow]');
    await assertSingleRetry(b, '.workbench-toast[data-visible=true] [data-toast-source=item-follow]', '打开事项，再点击「核对结果」');
    assert.equal(await b.evaluate("Boolean(document.querySelector('#detail-title'))"), false);
    const nonce = await b.evaluate('globalThis.__s2b4Posts[0].body.client_command_id');
    await openDetail(scene);
    await clickWorkbenchControl(b, '[data-action=follow-ack]');
    await b.waitFor('globalThis.__s2b4ReceiptGets.length === 1');
    assert.deepEqual(await b.evaluate('globalThis.__s2b4ReceiptGets'), [{path: '/api/workbench/items/ticket/' + id + '/follow/commands/' + nonce, status: 200}]);
    assert.equal(await b.evaluate('globalThis.__s2b4Posts.length'), 1);
  }, {draftRecovery: true});
});
