import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withT42BoardBrowser,object} from './helpers/t42-board-browser-fixture.mjs';
import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {waitForAnimationsSettled} from './helpers/browser-animations.mjs';

type Browser=Parameters<Parameters<typeof withT42BoardBrowser>[0]>[1];
async function key(browser:Browser,key:string,code:string,virtual:number,modifiers=0){
  await browser.command('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:virtual,modifiers});
  await browser.command('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:virtual,modifiers});
}
async function input(browser:Browser,value:string){
  await browser.evaluate(`(()=>{const input=document.querySelector('.efficiency-panel input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}

test('Workbench text tips match the view switch and dismiss on activation, blur and removal',()=>withT42BoardBrowser(async(_f,browser)=>{
  const move=async(selector:string)=>{
    const point=object(await browser.evaluate(`(()=>{const box=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:box.left+box.width/2,y:box.top+box.height/2}})()`));
    await browser.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});
  };
  const tip='.ds-text-tip[role=tooltip]',shortcut='.ds-shortcut-tooltip-anchor:has(.view-tabs) .ds-shortcut-tooltip';
  const surface=async(selector:string)=>{
    const q=`document.querySelector(${JSON.stringify(selector)})`;
    await browser.waitFor(`!!${q}&&getComputedStyle(${q}).visibility==="visible"&&getComputedStyle(${q}).opacity==="1"`);
    return browser.evaluate(`(()=>{const s=getComputedStyle(${q});return [s.backgroundColor,s.color,s.fontSize,s.borderRadius,s.padding]})()`);
  };
  const hidden=()=>browser.waitFor("!document.querySelector('.ds-text-tip')");
  await move('.view-tabs button');
  const reference=await surface(shortcut);
  assert.equal(await browser.evaluate("document.querySelector('.ds-text-tip')===null"),true);
  const refresh='button[aria-label="刷新"][data-tip="刷新"]';
  await move(refresh);
  // Overlay autofocus can move twice while a pointer tooltip is warming up.
  await browser.evaluate("(()=>{const n=document.createElement('h2');n.tabIndex=-1;document.body.append(n);n.focus({preventScroll:true});n.blur();n.remove()})()");
  assert.deepEqual(await surface(tip),reference);
  assert.equal(await browser.evaluate("document.querySelector('.ds-text-tip').textContent"),'刷新');
  assert.equal(await browser.evaluate("document.querySelectorAll('.app [title]:not([title=\"\"])').length"),0);
  await key(browser,'Escape','Escape',27);
  await hidden();
  await move('[data-summary-filter=all]');
  assert.deepEqual(await surface(tip),reference);
  await clickWorkbenchControl(browser,'[data-summary-filter=all]');
  await hidden();
  await browser.evaluate(`document.querySelector('${refresh}').focus()`);
  await key(browser,'Tab','Tab',9);
  await key(browser,'Tab','Tab',9,8);
  await browser.waitFor(`document.activeElement.matches('${refresh}')`);
  assert.deepEqual(await surface(tip),reference);
  await browser.evaluate('document.activeElement.blur()');
  await hidden();
  await browser.evaluate(`(()=>{const node=document.createElement('span');node.dataset.tip='<b>合成文本</b>'.repeat(28);node.id='tip-edge';node.textContent='边缘';Object.assign(node.style,{position:'fixed',top:'0',right:'0',zIndex:'999'});document.body.append(node)})()`);
  await move('#tip-edge');
  assert.deepEqual(await surface(tip),reference);
  assert.equal(await browser.evaluate(`(()=>{const tip=document.querySelector('.ds-text-tip'),r=tip.getBoundingClientRect();return !tip.children.length&&tip.textContent.startsWith('<b>')&&r.right<=innerWidth&&r.top>0&&r.bottom<=innerHeight})()`),true);
  await browser.evaluate("document.querySelector('#tip-edge').remove()");
  await hidden();
  await clickWorkbenchControl(browser,'.view-tabs button:last-of-type');
  await browser.waitFor("!!document.querySelector('.ds-work-row:not([hidden]) .ds-list-number')");
  for(const field of ['.ds-list-number','time.activity-time']){
    const selector='.ds-work-row:not([hidden]) '+field;
    await move(selector);
    await browser.waitFor(`document.querySelector('.ds-text-tip')?.textContent===document.querySelector('${selector}').dataset.tip`);
    assert.deepEqual(await surface(tip),reference);
  }
},{width:1440}));

test('Card 16 board keys follow visible cards and pause in inputs, IME and detail overlays',{timeout:240000},()=>withT42BoardBrowser(async(_f,browser,card)=>{
  const cpuRate=process.env.CARD16_CPU_RATE;
  if(cpuRate!==undefined){
    const rate=Number(cpuRate);
    assert.ok(Number.isFinite(rate)&&rate>=1,'CARD16_CPU_RATE must be a finite number at least 1');
    await browser.command('Emulation.setCPUThrottlingRate',{rate});
  }
  await browser.command('Page.bringToFront');
  const activeLinks='.board-column.active a.card-open[href]';
  await browser.waitFor(`(()=>{
    const columns=[...document.querySelectorAll('.board .board-column')];
    return columns.length===3
      &&columns.every(column=>/^[0-9]+$/.test(column.querySelector('.ds-stage-count')?.textContent?.trim()??''))
      &&[...document.querySelectorAll(${JSON.stringify(activeLinks)})].some(link=>link.checkVisibility());
  })()`);
  await waitForAnimationsSettled(browser,'.board');
  await browser.evaluate("[...document.querySelectorAll('.board-column.pending .card-open')].find(n=>n.checkVisibility()).focus()");
  const positions=await browser.evaluate("[...document.querySelectorAll('.board-column.pending .card-open')].filter(n=>n.checkVisibility()).map(n=>n.closest('.ticket-card').dataset.itemId)");assert.ok(Array.isArray(positions));
  const before=String(await browser.evaluate("document.activeElement.closest('.ticket-card').dataset.itemId")),index=positions.indexOf(before);
  await key(browser,'j','KeyJ',74);
  assert.equal(await browser.evaluate("document.activeElement.closest('.ticket-card').dataset.itemId"),positions[Math.min(index+1,positions.length-1)]);
  await key(browser,'k','KeyK',75);assert.equal(await browser.evaluate("document.activeElement.closest('.ticket-card').dataset.itemId"),before);
  const firstActive=await browser.evaluate(`([...document.querySelectorAll(${JSON.stringify(activeLinks)})].find(link=>link.checkVisibility()))?.href`);
  assert.ok(typeof firstActive==='string');
  // Keep the loaded links in place while exercising each invalid target ahead of them.
  const probe='[data-card16-shortcut-probe]';
  await browser.evaluate(`(()=>{
    const element=document.createElement('div');
    element.setAttribute('data-card16-shortcut-probe','');
    element.innerHTML='<div aria-hidden="true"><div class="card-open">Loading</div></div>'
      +'<div inert><a class="card-open" href="#retained">Retained</a></div>'
      +'<div class="ds-collapse"><div class="ds-collapse-inner"><a class="card-open" href="#clipped">Clipped</a></div></div>';
    document.querySelector('.board-column.active .column-cards').prepend(element);
  })()`);
  try{
    assert.equal(await browser.evaluate(`[...document.querySelectorAll(${JSON.stringify(probe+' .card-open')})].filter(link=>link.checkVisibility()).length`),3,
      'the old visibility filter would admit all three probes');
    await key(browser,'l','KeyL',76);assert.equal(await browser.evaluate("document.activeElement.closest('.board-column').classList.contains('active')"),true);
    assert.equal(await browser.evaluate('document.activeElement.href'),firstActive,'l skips non-links, inert links and fully clipped links');
  }finally{
    await browser.evaluate(`document.querySelector(${JSON.stringify(probe)})?.remove()`);
  }
  await key(browser,'h','KeyH',72);assert.equal(await browser.evaluate("document.activeElement.closest('.board-column').classList.contains('pending')"),true);
  const focus=await browser.evaluate('document.activeElement.href');
  await key(browser,'J','KeyJ',74,8);assert.equal(await browser.evaluate('document.activeElement.href'),focus);
  await browser.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'j',bubbles:true,isComposing:true}))");assert.equal(await browser.evaluate('document.activeElement.href'),focus);
  await key(browser,'/','Slash',191);assert.equal(await browser.evaluate("document.activeElement.matches('.workbench-search input[name=q]')"),true);
  await key(browser,'n','KeyN',78);await key(browser,'?','Slash',191,8);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('.efficiency-help,.efficiency-panel'))"),false);
  assert.equal(await browser.evaluate('location.pathname'),'/workbench/app/');
  await browser.evaluate('document.activeElement.blur()');await key(browser,'?','Slash',191,8);
  await browser.waitFor("Boolean(document.querySelector('.efficiency-help'))");await key(browser,'Escape','Escape',27);
  await browser.waitFor("!document.querySelector('.efficiency-help')");
  await browser.evaluate(`document.querySelector(${JSON.stringify(card+' .card-open')}).focus()`);await key(browser,'Enter','Enter',13);
  await browser.waitFor("Boolean(document.querySelector('.detail-dialog #detail-title'))");
  await key(browser,'j','KeyJ',74);await key(browser,'n','KeyN',78);await key(browser,'k','KeyK',75,2);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('.efficiency-panel'))"),false);
  assert.equal(await browser.evaluate('globalThis.__t42Writes.length'),0);
},{search:true,manualReports:true}));

test('Card 16 commands reuse current search, discard stale results and navigate without a business write',{timeout:240000},()=>withT42BoardBrowser(async(f,browser,_card,get)=>{
  const first=f.tickets[0];assert.ok(first);const original=await get('/api/tickets/'+first.ticket.id),dto=object((await get('/api/workbench/items/ticket/'+first.ticket.id)).item);
  await browser.command('Page.bringToFront');await browser.evaluate('document.activeElement.blur()');
  await clickWorkbenchControl(browser,'button[aria-label=收起侧栏]');
  await browser.waitFor("Boolean(document.querySelector('.sidebar-collapsed'))");
  assert.equal(await browser.evaluate("document.querySelector('.efficiency-entry').checkVisibility()"),false,'collapsed sidebar keeps its original hidden search entry');
  await key(browser,'k','KeyK',75,2);await browser.waitFor("Boolean(document.querySelector('.efficiency-panel input'))");
  await input(browser,String(dto.number));await browser.waitFor(`Boolean([...document.querySelectorAll('.efficiency-result')].find(n=>n.textContent.includes(${JSON.stringify(String(dto.number))})))`);
  await input(browser,'Card16-no-current-result');await browser.waitFor("document.querySelector('.efficiency-status')?.textContent.includes('没有找到')");
  assert.equal(await browser.evaluate("document.querySelectorAll('.efficiency-result').length"),0);
  await input(browser,'错误\u0001文本');await browser.waitFor("document.querySelector('.efficiency-status')?.textContent.includes('不支持的字符')");
  assert.equal(await browser.evaluate("Boolean(document.querySelector('.efficiency-panel'))"),true,'invalid pasted input never crashes the authenticated view');
  await input(browser,String(dto.number));await browser.waitFor("document.querySelectorAll('.efficiency-result').length===1");
  await key(browser,'Enter','Enter',13);await browser.waitFor("Boolean(document.querySelector('.detail-dialog #detail-title'))");
  assert.equal(await browser.evaluate('globalThis.__t42Writes.length'),0);
  const after=await get('/api/tickets/'+first.ticket.id);for(const field of ['status','version','assignee_id','resolver_team_id'])assert.equal(after[field],original[field]);
},{search:true,manualReports:true}));

test('Card 16 command entries and N use the original manual-report capability and route',{timeout:240000},()=>withT42BoardBrowser(async(_f,browser)=>{
  await browser.command('Page.bringToFront');await browser.waitFor("Boolean(document.querySelector('[data-action=new-report]'))");await browser.evaluate('document.activeElement.blur()');
  await key(browser,'n','KeyN',78);await browser.waitFor("location.pathname.endsWith('/reports/new')&&document.querySelector('[data-manual-report-form]')?.checkVisibility()===true");
  await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await browser.evaluate('document.activeElement.blur()');
  await key(browser,'k','KeyK',75,2);await browser.waitFor("Boolean(document.querySelector('.efficiency-panel'))");
  await browser.waitFor("document.querySelector('.efficiency-panel .efficiency-result:nth-child(2) strong')?.textContent==='切到列表'");
  await clickWorkbenchControl(browser,'.efficiency-panel .efficiency-result:nth-child(2)');
  await browser.waitFor("new URL(location.href).searchParams.get('view')==='list'&&Boolean(document.querySelector('.work-table'))");
  await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await browser.evaluate('document.activeElement.blur()');
  await key(browser,'k','KeyK',75,2);await browser.waitFor("Boolean(document.querySelector('.efficiency-panel'))");
  await browser.waitFor("document.querySelector('.efficiency-panel .efficiency-result:first-child strong')?.textContent==='新报修'");
  assert.equal(await browser.evaluate("[...document.querySelectorAll('.efficiency-result')].filter(n=>n.textContent.includes('新报修')).length"),1);
  assert.equal(await browser.evaluate("[...document.querySelectorAll('.efficiency-result')].some(n=>n.textContent.includes('通知异常'))"),false,'disabled feature does not acquire a command entry');
  await clickWorkbenchControl(browser,'.efficiency-panel .efficiency-result:first-child');
  await browser.waitFor("location.pathname.endsWith('/reports/new')&&document.querySelector('[data-manual-report-form]')?.checkVisibility()===true");
  assert.equal(await browser.evaluate('globalThis.__t42Writes.length'),0);
},{search:true,manualReports:true}));
