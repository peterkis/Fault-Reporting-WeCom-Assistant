import assert from 'node:assert/strict';
import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';

type Browser = NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;

export async function assertTicketReadDenied(browser: Pick<Browser, 'waitFor' | 'evaluate'>) {
  const page = '.ds-detail .ds-error-state[data-error-size=page][role=alert]';
  await browser.waitFor(`document.querySelector(${JSON.stringify(page)})?.checkVisibility()`);
  assert.deepEqual(await browser.evaluate(`(() => {
    const error = document.querySelector(${JSON.stringify(page)});
    const title = error.querySelector('#detail-title');
    const titles = document.querySelectorAll('#detail-title');
    const description = error.querySelector(':scope > p');
    return {
      titleCount: titles.length,
      sameTitle: titles[0] === title,
      title: title?.checkVisibility() ? title.innerText : null,
      description: description?.checkVisibility() ? description.innerText : null,
      detailBody: Boolean(document.querySelector('.detail-body')),
      reopen: Boolean(document.querySelector('.ticket-reopen')),
      waiting: Boolean(document.querySelector('[data-waiting-purpose]')),
    };
  })()`), {
    titleCount: 1,
    sameTitle: true,
    title: '详情没有打开',
    description: '找不到这条事项，或您目前无法查看。',
    detailBody: false,
    reopen: false,
    waiting: false,
  });
}
