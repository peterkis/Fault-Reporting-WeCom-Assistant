import assert from 'node:assert/strict';
import type {launchSystemBrowser} from './p2-006-browser-harness.mjs';
import {waitForAnimationsSettled} from './browser-animations.mjs';

type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;

/** At 900×900 the drawer fills the viewport with 8px insets. The wide
 * layout keeps the same business flow inside its original 720px drawer. */
export async function assertReviewDrawerWidths(browser:Browser){
  const content='.ds-drawer-content';
  const compact=async()=>{
    await waitForAnimationsSettled(browser,content);
    assert.deepEqual(await browser.evaluate(`(()=>{
      const r=document.querySelector('.detail-dialog').getBoundingClientRect();
      return [innerWidth,r.left,innerWidth-r.right,r.top,innerHeight-r.bottom];
    })()`),[900,8,8,8,8]);
  };
  const resize=(width:number)=>browser.command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  await compact();
  await resize(1024);
  await waitForAnimationsSettled(browser,content);
  assert.equal(await browser.evaluate("Math.round(document.querySelector('.detail-dialog').getBoundingClientRect().width)"),720);
  await resize(900);
  await compact();
}
