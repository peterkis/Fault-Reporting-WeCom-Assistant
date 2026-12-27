import {waitForAnimationsSettled} from './helpers/browser-animations.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withWeb01Fixture,seedCard28Board} from './helpers/web01-workbench-fixture.mjs';
import {key} from './helpers/card37b-keyboard-browser.mjs';
import {chooseWorkbenchSelect,clickWorkbenchControl,typeWorkbenchDates} from './helpers/heroui-workbench-controls.mjs';
import {object} from './helpers/t42-board-browser-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import type {T11Fixture} from './helpers/t11-completion-fixture.mjs';
import {loadServiceCatalog} from '../app/server/src/p2-007-service-catalog.mjs';

// Card 29: list display fixes, search projection parity, external original numbers, the dismissed drawer and the ⋯ menu.
test('Card 29 list, search, board and drawer closure presentation use real HTTP/PG reads without writes',{timeout:240000},()=>withWeb01Fixture(async(f:T11Fixture)=>{
 const ids=await seedCard28Board(f),directory=process.env.CARD29_EVIDENCE_DIR??await mkdtemp(join(tmpdir(),'card29-'));await mkdir(directory,{recursive:true});
 const metrics:Record<string,unknown>={},screenshots:unknown[]=[],writes:string[]=[];
 const observe=(request:import('node:http').IncomingMessage)=>{if(request.method==='POST'&&!request.url?.startsWith('/api/workbench/search')&&!request.url?.startsWith('/api/workbench/activity'))writes.push(request.url??'');};f.runtime.server.on('request',observe);
 let browser:NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>|undefined,failure:unknown;
 try{
  const cookie=f.browserCookies[0];assert.ok(cookie);browser=await launchSystemBrowser({url:f.origin+'/workbench/app/?view=list&range=all',width:1440,height:1000,cookies:[{...cookie,url:f.origin+'/'}]});assert.ok(browser);const b=browser;
  await b.command('Page.bringToFront');
  const go=async(path:string,ready:string)=>{await b.command('Page.navigate',{url:f.origin+path});await b.waitFor(ready);await b.evaluate('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');};
  const capture=async(name:string)=>{await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');const bytes=Buffer.from(await b.screenshot(),'base64');const viewport=object(await b.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,zoom:visualViewport.scale})'));assert.equal(viewport.dpr,1);assert.equal(viewport.zoom,1);await writeFile(join(directory,name+'.png'),bytes);screenshots.push({file:name+'.png',width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha256:createHash('sha256').update(bytes).digest('hex'),viewport});};
  const row=(id:string)=>'.ds-work-row[data-item-id="'+id+'"]';
  const assertNativeTable=async(phase:string)=>{
   await waitForAnimationsSettled(b);
   const context=object(await b.evaluate("(()=>{const table=document.querySelector('.work-table.ds-work-table'),headers=[...table.querySelectorAll(':scope>thead th[scope=col]')],rows=[...table.querySelectorAll('tr.ds-work-row')];return {rows:rows.length,headers:headers.length,nested:table.querySelectorAll('table').length,direct:rows.every(row=>row.parentElement.matches('tbody.list-group')&&row.parentElement.parentElement===table),columnContext:rows.every(row=>row.cells.length===7&&[...row.cells].every((cell,index)=>cell.closest('table')===table&&headers[index]?.closest('table')===table&&headers[index]?.scope==='col'))};})()"));
   metrics[phase+'TableSemantics']=context;
   assert.ok(typeof context.rows==='number'&&context.rows>0,'real list data rows must be present');
   assert.equal(context.headers,7);assert.equal(context.nested,0,'the list must have no table table');
   assert.equal(context.direct,true,'data rows must be direct children of the outer table row groups');
   assert.equal(context.columnContext,true,'every data cell must share the outer scope=col headers');
  };
  const listReady=`document.querySelectorAll('.ds-list-stage').length===3&&document.querySelectorAll('.ds-work-row[data-item-id]').length>=8&&Boolean(document.querySelector(${JSON.stringify(row(ids.longOwner)+' .ds-list-owner-name')}))`;
  await b.waitFor(listReady);
  await assertNativeTable('initial');
  // L1: a missing reporter or location never renders as 「— · 位置」; both missing renders a single dash.
  assert.equal(await b.evaluate("[...document.querySelectorAll('.ds-list-reporter')].some(n=>/—\\s·|·\\s—/u.test(n.textContent))"),false);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(row(ids.pending[2]??'')+' .ds-list-reporter')})?.textContent`),'—');
  // L2: one-line owner with the full name in title.
  metrics.longOwner=object(await b.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(row(ids.longOwner)+' .ds-list-owner-name')}),s=getComputedStyle(n);return {whiteSpace:s.whiteSpace,overflow:s.textOverflow,height:n.clientHeight,title:n.parentElement.dataset.tip,row:n.closest('tr').getBoundingClientRect().height};})()`));
  assert.deepEqual(metrics.longOwner,{whiteSpace:'nowrap',overflow:'ellipsis',height:20,title:ids.longOwnerName,row:44});
  // L3: stage rows stay white; only subgroup rows are gray, also while hovered.
  const canvas=await b.evaluate("getComputedStyle(document.querySelector('.ds-work-table thead th')).backgroundColor");
  await b.evaluate("document.querySelectorAll('.ds-list-stage').forEach(n=>n.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})))");
  assert.equal(await b.evaluate(`[...document.querySelectorAll('.ds-list-stage')].every(n=>getComputedStyle(n).backgroundColor===${JSON.stringify(canvas)}||getComputedStyle(n).backgroundColor==='rgba(0, 0, 0, 0)')`),true);
  // L4: 「收起」 shares the 「显示剩余」 style and carries a 14px ChevronUp.
  const more=await b.evaluate("[...document.querySelectorAll('.ds-list-more [data-action=expand-column][aria-expanded=false]')].map(n=>'#'+n.closest('tr').id+' button')") as string[];
  if(more[0]){await clickWorkbenchControl(b,more[0]);await b.waitFor(`document.querySelector(${JSON.stringify(more[0])})?.getAttribute('aria-expanded')==='true'`);
   await waitForAnimationsSettled(b);
   metrics.collapse=object(await b.evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(more[0])}),i=n.querySelector('svg');return {text:n.textContent,icon:i?.getBoundingClientRect().width??0,size:getComputedStyle(n).fontSize};})()`));
   assert.deepEqual(metrics.collapse,{text:'收起',icon:14,size:'12px'});}
  await clickWorkbenchControl(b,'.ds-list-subgroup[data-board-group="已关闭"] button');await b.waitFor("document.querySelector('.ds-list-subgroup[data-board-group=已关闭] button').getAttribute('aria-expanded')==='true'");
  await waitForAnimationsSettled(b);
  for(const selector of await b.evaluate("[...document.querySelectorAll('.ds-list-more [data-action=expand-column][aria-expanded=false]')].map(n=>'#'+n.closest('tr').id+' button')") as string[]){
   await clickWorkbenchControl(b,selector);await waitForAnimationsSettled(b);
   assert.equal(await b.evaluate("[...document.querySelectorAll('.ds-list-collapse-row .ds-collapse-inner')].every(n=>n.scrollTop===0&&n.scrollLeft===0)&&document.querySelectorAll('.ds-list-collapse-row,.ds-work-table-segment,.work-table table').length===0"),true,'native rows have no nested table or grid clipping layer');
  }
  await assertNativeTable('expanded');
  // L5/B1: the original is the external IT- number, inside the single reason tag.
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(row(ids.duplicateWith)+' [data-closure-reason]')}).textContent`),'重复 · '+ids.duplicateOfRef);assert.match(ids.duplicateOfRef,/^IT-/u);
  await capture('list-1440-closed');
  // L6: search results show the same category tile and timing as the ordinary list.
  const pendingId=ids.pending[1]??'',plain=object(await b.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(row(pendingId))});return {category:r.querySelector('.ds-ticket-category').dataset.category,time:r.querySelector('td:nth-child(4)').textContent};})()`));
  // A realtime hint that arrives before the connection is live invalidates an in-flight search; wait for live, then re-read once if needed.
  await go('/workbench/app/?view=list&range=all&search=1&q='+encodeURIComponent('护理工作站连接超时'),"document.querySelector('[data-realtime-status=live]')!==null");
  const resultReady=`Boolean(document.querySelector(${JSON.stringify(row(pendingId))}))`;
  const refreshSearch='[data-search-refresh-required] button';
  await b.waitFor(`${resultReady}||Boolean(document.querySelector('[data-search-state=refresh-required],[data-search-state=error]'))`);
  if(!await b.evaluate(resultReady)){
   assert.equal(await b.evaluate(`document.querySelector('${refreshSearch}')?.textContent`),'刷新结果','only a realtime invalidation may restart the search');
   await clickWorkbenchControl(b,refreshSearch);
   await b.waitFor(resultReady);
  }
  const searched=object(await b.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(row(pendingId))});return {category:r.querySelector('.ds-ticket-category').dataset.category,time:r.querySelector('td:nth-child(4)').textContent};})()`));
  assert.notEqual(plain.category,'unclassified');assert.notEqual(plain.time,'—');assert.deepEqual(searched,plain);metrics.search={plain,searched};
  await capture('list-1440-search');
  // Board: the dismissed duplicate card shows one 「重复 · IT-…」 tag.
  await go('/workbench/app/?range=all','document.querySelectorAll(".ds-ticket-card").length>=6');
  await b.evaluate("(()=>{const group=[...document.querySelectorAll('[data-board-group]')].find(n=>n.getAttribute('data-board-group')==='已关闭'),button=group?.querySelector('button[aria-expanded]');if(button?.getAttribute('aria-expanded')==='false')button.click();})()");
  const card='.ds-ticket-card[data-item-id="'+ids.duplicateWith+'"]';await b.waitFor(`Boolean(document.querySelector(${JSON.stringify(card+' [data-closure-reason]')}))`);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card+' [data-closure-reason]')}).textContent`),'重复 · '+ids.duplicateOfRef);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(card+' [data-closure-reason] .ds-closure-original')})?.textContent`),ids.duplicateOfRef);
  await b.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({block:'center'})`);await capture('board-1440-duplicate-tag');
  // D1/D2: the dismissed drawer is a gray 「已关闭」 with a neutral next step, its reason and one restore entry.
  await go('/workbench/app/items/ticket/'+ids.duplicateWith,"Boolean(document.querySelector('.ds-next-step[data-dismissed=true]'))");
  metrics.drawer=object(await b.evaluate("(()=>({badge:document.querySelector('[data-closure-state=dismissed]')?.textContent,completedStage:Boolean(document.querySelector('.ds-detail-state .ds-stage-pill:not(.ds-dismissed-pill)')),substatusHidden:document.querySelector('.ds-detail-state .ds-drawer-status')?.hidden??true,kicker:document.querySelector('.ds-next-step-kicker')?.textContent,summary:document.querySelector('[data-closure-summary]')?.textContent,historyRestore:document.querySelectorAll('[data-closure-history] [data-action=restore-dismissed]').length,placeholders:/未关联|未记录|未通知/u.test(document.querySelector('[data-closure-history]')?.textContent??'')}))()"));
  assert.deepEqual(metrics.drawer,{badge:'已关闭',completedStage:false,substatusHidden:true,kicker:'已关闭 · 不计入完成数',summary:'重复报修 · '+ids.duplicateOfRef,historyRestore:0,placeholders:false});
  await capture('drawer-1440-dismissed');
  // K6: the ⋯ menu is a 220px menu with a separated danger 「关闭事项…」.
  await go('/workbench/app/items/ticket/'+ids.longOwner,"document.querySelector('[data-action=cancel]')!==null");
  await clickWorkbenchControl(b,'[data-action=open-detail-actions]');await b.waitFor("document.querySelector('.ds-drawer-more[open]')!==null");
  await waitForAnimationsSettled(b,'.ds-drawer-more');
  // Chromium can omit the native ::details-content transition from getAnimations().
  await b.waitFor("getComputedStyle(document.querySelector('.ds-drawer-more[open]'),'::details-content').transform==='none'");
  metrics.menu=object(await b.evaluate("(()=>{const p=document.querySelector('.ds-drawer-more[open]>.ds-drawer-more-panel'),c=p.querySelector('.cancel-ticket-trigger'),s=getComputedStyle(p);return {width:p.getBoundingClientRect().width,radius:s.borderRadius,padding:s.paddingTop,item:c.getBoundingClientRect().height,label:(()=>{const label=c.cloneNode(true);label.querySelector('.ds-kbd-group')?.remove();return label.textContent})(),key:[...c.querySelectorAll('kbd')].map(node=>node.textContent),icon:c.querySelector('svg')?.getBoundingClientRect().width??0,danger:getComputedStyle(c).color===getComputedStyle(document.documentElement).getPropertyValue('--tone-danger-fg').trim()||getComputedStyle(c).color!==getComputedStyle(p).color};})()"));
  assert.deepEqual(metrics.menu,{width:220,radius:'10px',padding:'4px',item:32,label:'关闭事项…',key:['X'],icon:14,danger:true});
  await capture('drawer-1440-menu');
  assert.deepEqual(writes,[],'Card 29 presentation reads submit no business writes');
 }catch(error){failure=error;}
 finally{await closeBrowserTestResources([async()=>{if(failure&&browser)await writeFile(join(directory,'failure.png'),Buffer.from(await browser.screenshot(),'base64'));},()=>writeFile(join(directory,'receipt.json'),JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG_WITH_EXPLICIT_CARD28_SYNTHETIC_READ_FIELDS',platform:process.platform,metrics,screenshots},null,2)),()=>{ids.restore();f.runtime.server.off('request',observe);},async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);}
},{precisionV212:true,serviceCatalog:loadServiceCatalog(),ticketSelfHandlingEnabled:true,workbenchBoardActionsEnabled:true,workbenchSearchEnabled:true,workbenchRealtimeEnabled:true}));

// The viewport can get less usable room when the navigation rail switches from
// hidden to compact. Exercise the actual hit targets, not just document width.
test('Card 29 list filters, keyboard movement and search stay usable in compact windows',{timeout:180000},()=>withWeb01Fixture(async(f:T11Fixture)=>{
 const ids=await seedCard28Board(f);
 let browser:NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>|undefined,failure:unknown;
 try{
  const cookie=f.browserCookies[0];assert.ok(cookie);
  browser=await launchSystemBrowser({url:f.origin+'/workbench/app/?view=list',width:1440,height:900,cookies:[{...cookie,url:f.origin+'/'}]});assert.ok(browser);
  const b=browser;
  await b.command('Page.bringToFront');
  await b.waitFor("document.querySelectorAll('tr.ds-work-row[data-item-id]').length>=8&&Boolean(document.querySelector('[data-field-label=类别]'))");
  await b.evaluate('document.fonts.ready.then(()=>true)');
  const size=async(width:number)=>{
   await b.command('Emulation.setDeviceMetricsOverride',{width,height:650,deviceScaleFactor:1,mobile:false});
   await waitForAnimationsSettled(b,'.ds-board-toolbar');
  };
  const assertTargets=async(width:number)=>{
   await size(width);
   const geometry=await b.evaluate(`(()=>{
    const row=document.querySelector('.ds-board-toolbar-bottom');
    const controls=[...row.querySelectorAll('.search-main input,.ds-filter-chip [data-slot=select-trigger],.ds-filter-chip>button,[data-action=clear-board-filters],.ds-board-dates button:not([data-compact]),.ds-date-custom>summary')].filter(n=>n.checkVisibility());
    const boxes=controls.map(n=>n.getBoundingClientRect());
    return {
     complete:controls.every((n,i)=>n.contains(document.elementFromPoint(boxes[i].left+boxes[i].width/2,boxes[i].top+boxes[i].height/2))),
     separate:boxes.slice(1).every((r,i)=>r.left>=boxes[i].right-1&&Math.abs(r.top+r.height/2-boxes[0].top-boxes[0].height/2)<=1),
     inside:row.scrollWidth<=row.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth,
     fields:controls.filter(n=>n.matches('[data-slot=select-trigger]')).length,
     readable:[...row.querySelectorAll('.ds-filter-chip[data-filter-active] [data-slot=select-value]')].every(n=>n.clientWidth>=24)
    };
   })()`);
   assert.deepEqual(geometry,{complete:true,separate:true,inside:true,fields:3,readable:true},'toolbar at '+width);
  };
  await assertTargets(901);
  await size(1024);
  // Start at the first rendered row, move beyond the fold, then reverse.
  await key(b,'1');
  const visible=Number(await b.evaluate("[...document.querySelectorAll('tr.ds-work-row a.card-open')].filter(n=>n.checkVisibility()).length"));
  assert.ok(visible>=8);
  for(const direction of ['j','k']){
   for(let i=1;i<visible;i++){
    await key(b,direction);
    assert.equal(await b.evaluate(`(()=>{
     const row=document.activeElement?.closest('tr.ds-work-row'),wrap=document.querySelector('.ds-work-table-wrap');
     if(!row)return false;
     const box=row.getBoundingClientRect(),head=wrap.querySelector('thead').getBoundingClientRect();
     return box.top>=head.bottom-1&&box.bottom<=wrap.getBoundingClientRect().top+wrap.clientHeight+1;
    })()`),true,'keyboard row is visible after '+direction+' '+i);
   }
  }
  await size(1440);
  await chooseWorkbenchSelect(b,'[data-field-label=类别]','CLINICAL_CORE');
  await chooseWorkbenchSelect(b,'[data-field-label=处理人]','unassigned');
  await b.waitFor("document.querySelector('[data-action=clear-board-filters]')?.checkVisibility()===true");
  for(const width of [900,901,1024,1101,1281,1440])await assertTargets(width);
  assert.equal(await b.evaluate("document.querySelector('[data-board-group=待判断] button')?.getAttribute('aria-expanded')"),'false');
  assert.equal(await b.evaluate("document.querySelector('#list-handled .ds-list-stage-toggle')?.getAttribute('aria-expanded')"),'false');
  await size(900);
  await clickWorkbenchControl(b,'[data-action=clear-board-filters]');
  const trigger='.workbench-search .workbench-disclosure-trigger';
  const expanded="document.querySelector('.workbench-search .workbench-disclosure-trigger').getAttribute('aria-expanded')";
  await clickWorkbenchControl(b,trigger);
  await chooseWorkbenchSelect(b,'.workbench-select:has(select[name=column])','pending');
  assert.equal(await b.evaluate(expanded),'true','a portalled selection belongs to the advanced search');
  await key(b,'Escape');
  await b.waitFor(expanded+`==='false'&&document.activeElement.matches('${trigger}')`);
  await waitForAnimationsSettled(b);
  assert.equal(await b.evaluate(`document.activeElement.matches('${trigger}')`),true,'restoring nested focus must not steal focus after search closes');
  await clickWorkbenchControl(b,trigger);
  await waitForAnimationsSettled(b,'.workbench-search');
  assert.equal(await b.evaluate(`(()=>{
   const input=document.querySelector('.search-main input'),panel=document.querySelector('.workbench-search [data-slot=disclosure-content]'),submit=document.querySelector('.search-main button[type=submit]');
   return panel.getBoundingClientRect().bottom<=innerHeight&&input.getBoundingClientRect().right-parseFloat(getComputedStyle(input).paddingRight)<=submit.getBoundingClientRect().left;
  })()`),true,'the form and typed text must fit in the minimum window');
  await clickWorkbenchControl(b,'.ds-board-page-header h1');
  await b.waitFor(expanded+"==='false'");
  await clickWorkbenchControl(b,trigger);
  await clickWorkbenchControl(b,'.workbench-search button[type=submit]');
  await b.waitFor(expanded+"==='false'&&new URLSearchParams(location.search).get('column')==='pending'");
  await clickWorkbenchControl(b,'[data-action=leave-workbench-search]');
  await b.waitFor("!new URLSearchParams(location.search).has('search')&&document.activeElement.matches('.search-main input[name=q]')");
  await size(1440);
  await clickWorkbenchControl(b,'.view-tabs button:first-of-type');
  await b.waitFor("document.querySelector('.board-column.pending [data-action=expand-column]')?.getAttribute('aria-expanded')==='false'");
  await clickWorkbenchControl(b,'.board-column.pending [data-action=expand-column]');
  await waitForAnimationsSettled(b);
  await clickWorkbenchControl(b,'.ds-date-presets button[data-date-preset=week]');
  await b.waitFor("new URLSearchParams(location.search).get('range')==='custom'&&document.querySelector('.board-column.handled .ds-stage-count')?.textContent!=='…'");
  assert.equal(await b.evaluate("document.querySelector('.board-column.pending [data-action=expand-column]')?.getAttribute('aria-expanded')"),'true','changing handled dates must keep the pending cards expanded');
  await chooseWorkbenchSelect(b,'[data-field-label=类别]','CLINICAL_CORE');
  await chooseWorkbenchSelect(b,'[data-field-label=处理人]','unassigned');
  await clickWorkbenchControl(b,'.ds-date-presets button[data-date-preset=recent]');
  await b.waitFor("new URLSearchParams(location.search).get('range')!=='custom'&&document.querySelector('.board-column.handled .ds-stage-count')?.textContent!=='…'");
  assert.deepEqual(await b.evaluate("[...document.querySelectorAll('.ds-board-filter-row select')].map(n=>n.value)"),['CLINICAL_CORE','unassigned']);
  await clickWorkbenchControl(b,'[data-action=clear-board-filters]');
  // Open the editor in the same turn as a preset change. Waiting for the
  // router here would miss the previous range replacing both date fields.
  await b.evaluate(`(async()=>{
    document.querySelector('.ds-date-presets button[data-date-preset=today]').click();
    await Promise.resolve();
    document.querySelector('[data-action=open-handled-date-filter]').click();
  })()`);
  const dateInputs=".ds-date-custom[open] [data-slot=date-input-group-input]";
  await b.waitFor(`(()=>{
    const inputs=[...document.querySelectorAll('${dateInputs}')];
    return inputs.length===2&&inputs.every(n=>n.checkVisibility())&&inputs[0].querySelector('[data-type=year]')?.isContentEditable;
  })()`);
  await b.evaluate(`document.querySelector('${dateInputs} [data-type=year]').focus()`);
  await b.waitFor("new URLSearchParams(location.search).has('handled_from')&&document.querySelector('[data-action=open-handled-date-filter]').getAttribute('aria-disabled')!=='true'");
  await waitForAnimationsSettled(b);
  assert.equal(await b.evaluate(`(()=>{
    const inputs=[...document.querySelectorAll('${dateInputs}')];
    const params=new URLSearchParams(location.search),today=params.get('handled_to').replaceAll('-','');
    if(params.get('handled_from')!==params.get('handled_to')||!document.querySelector('.ds-date-presets button[data-date-preset=today][aria-pressed=true]'))return false;
    return inputs.length===2&&inputs.every(n=>n.textContent.replace(/[^0-9]/g,'')===today)
      &&document.activeElement===inputs[0].querySelector('[data-type=year]');
  })()`),true,'a pending preset must seed both dates and retain the focused field');
  await key(b,'Escape');
  await b.waitFor("!document.querySelector('.ds-date-custom[open]')&&document.activeElement.matches('[data-action=open-handled-date-filter]')");
  await clickWorkbenchControl(b,'.ds-date-presets button[data-date-preset=recent]');
  await b.waitFor("!new URLSearchParams(location.search).has('handled_from')");
  // All tickets handled by this fixture's first staff member are outside this range.
  await chooseWorkbenchSelect(b,'[data-field-label=处理人]','name:林舟（合成）');
  await clickWorkbenchControl(b,'[data-action=open-handled-date-filter]');
  await typeWorkbenchDates(b,'2024-02-29','2024-02-29');
  await clickWorkbenchControl(b,'[aria-label=应用已处理日期]');
  await b.waitFor("new URLSearchParams(location.search).get('handled_from')==='2024-02-29'&&document.querySelector('[data-field-label=处理人] [data-slot=select-value]')?.textContent==='暂无匹配'");
  assert.equal(await b.evaluate("document.querySelector('[data-field-label=处理人]').textContent.includes('林舟')"),false);
  await clickWorkbenchControl(b,'[aria-label=清除处理人筛选]');
  await b.waitFor("document.querySelector('[data-field-label=处理人] select')?.value==='all'&&Boolean(document.querySelector('.board-column.pending .ticket-card'))");
 }catch(error){failure=error;}
 finally{await closeBrowserTestResources([async()=>{ids.restore();},async()=>{await browser?.close();}],failure);}
},{precisionV212:true,serviceCatalog:loadServiceCatalog(),ticketSelfHandlingEnabled:true,workbenchBoardActionsEnabled:true,workbenchSearchEnabled:true,workbenchRealtimeEnabled:true}));
