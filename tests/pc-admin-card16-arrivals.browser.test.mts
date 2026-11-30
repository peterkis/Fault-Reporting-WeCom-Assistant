import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withT42BoardBrowser,object} from './helpers/t42-board-browser-fixture.mjs';
import {seedWeb01NoConversationIntake} from './helpers/web01-workbench-fixture.mjs';
import {createPilotTicketCore} from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import {assertLocalDateTime} from '../app/server/src/platform/time-contract.mjs';
import {chooseWorkbenchSelect,clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {waitForAnimationsSettled} from './helpers/browser-animations.mjs';
import {captureMotionReadingPosition,scrollPastMotionItem,seedMotionTicket} from './helpers/motion-board-fixture.mjs';
import {boardColumnsReady} from './helpers/workbench-board-readiness.mjs';

for(const mode of ['arrival','collapsed','scrolling','reduced','filtered'] as const)test('Card 16 '+mode+' keeps official new-card reads, bounded motion and reading position',{timeout:240000},()=>withT42BoardBrowser(async(f,browser,_card,get)=>{
  const cpuRate=process.env.CARD16_CPU_RATE;
  if(mode==='arrival'&&cpuRate!==undefined){
    const rate=Number(cpuRate);
    assert.ok(Number.isFinite(rate)&&rate>=1,'CARD16_CPU_RATE must be a finite number at least 1');
    await browser.command('Emulation.setCPUThrottlingRate',{rate});
  }
  await browser.command('Page.bringToFront');await browser.waitFor("document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus==='live'");
  await browser.command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:mode==='reduced'?'reduce':'no-preference'}]});
  // Wait for the initial confirmed three-column batch before creating a new source fact.
  await browser.waitFor(boardColumnsReady+"&&[...document.querySelectorAll('.ds-stage-count')].every(n=>n.textContent!=='—')&&document.querySelectorAll('.ticket-card[data-item-id]').length>3");
  if(mode==='arrival'||mode==='collapsed'){
    const expanded=mode==='arrival';
    await browser.evaluate(`(()=>{const button=document.querySelector('.board-column.pending [data-action=expand-column]');if(button?.getAttribute('aria-expanded')!==${JSON.stringify(String(expanded))})button.click();})()`);
    await browser.waitFor("document.querySelector('.board-column.pending [data-action=expand-column]')?.getAttribute('aria-expanded')==="+JSON.stringify(String(expanded)));
  }
  await waitForAnimationsSettled(browser);
  const priorTicket=await browser.evaluate("document.querySelector('.board-column.pending [data-board-group=待接单] .ticket-card')?.dataset.itemId");
  await browser.evaluate(`(()=>{
    globalThis.__card16Motion=[];
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      if(this.matches('.ticket-card'))globalThis.__card16Motion.push({
        id:this.dataset.itemId,frames,pseudoElement:options?.pseudoElement,delay:options?.delay,
        duration:typeof options==='number'?options:options?.duration
      });
      return animate.call(this,frames,options);
    };
  })()`);
  if(mode==='filtered'){
    const active=await get('/api/workbench/board?column=active');assert.ok(Array.isArray(active.items));const owner=active.items.map(object).find(item=>item.assignee_name);assert.ok(owner);
    await chooseWorkbenchSelect(browser,'[data-field-label=处理人]','name:'+String(owner.assignee_name));
  }
  if(mode==='scrolling'){
    const fillers=[];
    for(let index=0;index<8;index++)fillers.push(await seedMotionTicket(f.pool,`卡十六阅读位置 ${index+1}`));
    await browser.evaluate("document.querySelector('.ds-page-header button[aria-label=刷新]').click()");
    await browser.evaluate("(()=>{const button=document.querySelector('.board-column.pending [data-action=expand-column]');if(button?.getAttribute('aria-expanded')==='false')button.click();})()");
    await browser.waitFor("document.querySelector('.board-column.pending [data-action=expand-column]')?.getAttribute('aria-expanded')==='true'");
    await browser.waitFor(`${JSON.stringify(fillers)}.every(id=>document.querySelector('.board-column.pending .ticket-card[data-item-id="'+id+'"]'))`);
    await waitForAnimationsSettled(browser);
    await scrollPastMotionItem(browser,'.board-column.pending [data-board-group=待接单] .ticket-card');
    await browser.waitFor('scrollY>0');
  }
  const reading=mode==='scrolling'?await captureMotionReadingPosition(browser,'.board-column.pending .ticket-card'):undefined;
  const layout=mode==='scrolling'?await browser.evaluate("[...document.querySelectorAll('.board-column.pending .ticket-card')].map(n=>({id:n.dataset.itemId,top:n.getBoundingClientRect().top+scrollY}))"):undefined;
  await browser.evaluate("(()=>{const original=globalThis.fetch;globalThis.__card16IncomingRead=false;globalThis.fetch=async(...args)=>{const response=await original(...args);if(String(args[0]).startsWith('/api/workbench/board?column=pending')&&JSON.stringify(await response.clone().json()).includes(globalThis.__card16IncomingId))globalThis.__card16IncomingRead=true;return response;};})()");
  const intake=await seedWeb01NoConversationIntake({pool:f.pool,text:'卡十六实时到达的新合成报修',location:'合成门诊'});
  const ticket=(await createPilotTicketCore({pool:f.pool}).createForIntake({intakeId:intake.intakeId,occurredAt:assertLocalDateTime(intake.receivedAt),traceId:'card16-arrival'})).ticket;assert.ok(ticket);
  await browser.evaluate('globalThis.__card16IncomingId='+JSON.stringify(ticket.id));
  const fresh=object((await get('/api/workbench/items/ticket/'+ticket.id)).item);assert.equal(fresh.column,'pending');
  await browser.evaluate("document.querySelector('.ds-page-header button[aria-label=刷新]').click()");
  const selector='[data-item-id="'+ticket.id+'"]';
  const targetMotion=`globalThis.__card16Motion.filter(event=>event.id===${JSON.stringify(ticket.id)})`;
  const targetHighlights=`${targetMotion}.filter(event=>event.pseudoElement==='::after')`;
  let highlightsBeforeReveal=0;
  if(mode==='filtered'){
    await browser.waitFor('globalThis.__card16IncomingRead===true');await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    assert.equal(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`),false);
    assert.equal(await browser.evaluate("Boolean(document.querySelector('.ds-column-arrivals'))"),false,'new-card counts follow the active loaded-item filter');
    assert.equal(await browser.evaluate('globalThis.__t42Writes.length'),0);return;
  }
  if(mode==='scrolling'){
    const chip='.board-column.pending [data-new-items-chip], .ds-column-arrivals';
    await browser.waitFor(`document.querySelector(${JSON.stringify(chip)})?.textContent.trim()==='↑ 1 条新工单'`);
    await waitForAnimationsSettled(browser);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`),true);
    assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().bottom<=0`),true,'the new card is in layout above the reading position');
    assert.ok(reading);await reading.assertUnchanged();
    const positions:unknown=await browser.evaluate(`[...document.querySelectorAll('.board-column.pending .ticket-card')].filter(n=>n.dataset.itemId!==${JSON.stringify(ticket.id)}).map(n=>({id:n.dataset.itemId,top:n.getBoundingClientRect().top+scrollY,shift:n.closest('[data-board-group=待接单]')!==null}))`);
    assert.ok(Array.isArray(positions)&&Array.isArray(layout));
    const current=positions.find(value=>object(value).shift);assert.ok(current);
    const prior=layout.find(value=>object(value).id===object(current).id);assert.ok(prior);
    const insertionShift=Number(object(current).top)-Number(object(prior).top);
    assert.ok(insertionShift>0,'the real insertion pushes the previous first card down');
    assert.deepEqual(positions.map(value=>{const {id,top,shift}=object(value);return {id,top:Number(top)-(shift?insertionShift:0)};}),layout);
    highlightsBeforeReveal=await browser.evaluate(`(()=>{
      const count=${targetHighlights}.length;
      document.querySelector(${JSON.stringify(chip)}).click();
      return count;
    })()`);
  }
  await browser.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  assert.equal(await browser.evaluate("[...document.querySelectorAll('.board-column.pending [data-board-group=待接单] .ticket-card')][0]?.dataset.itemId"),ticket.id);
  if(mode!=='reduced')await browser.waitFor(`${targetHighlights}.length>${highlightsBeforeReveal}`);
  const motions:unknown=await browser.evaluate(targetMotion);assert.ok(Array.isArray(motions));
  const highlightDuration=await browser.evaluate("(()=>{const value=getComputedStyle(document.documentElement).getPropertyValue('--dur-highlight').trim();return Number.parseFloat(value)*(value.endsWith('ms')?1:1000);})()");
  assert.equal(highlightDuration,1200,'the computed --dur-highlight token must remain exactly 1200ms');
  assert.equal(motions.some(value=>object(value).duration===highlightDuration),mode!=='reduced');
  const highlights=motions.map(object).filter(event=>event.pseudoElement==='::after');
  assert.equal(highlights.length>0,mode!=='reduced');
  for(const event of highlights){
    assert.deepEqual(event.frames,[{opacity:1},{opacity:0}]);
    assert.equal(event.delay,240);assert.equal(event.duration,1200);
  }
  if(mode==='arrival'||mode==='collapsed'){
    const captured=await browser.evaluate(`(()=>{
      const card=document.querySelector(${JSON.stringify(selector)});
      const overlay=card.getAnimations({subtree:true}).find(a=>a.effect?.target===card&&a.effect.pseudoElement==='::after'&&a.playState==='running');
      if(!overlay)return false;
      globalThis.__card16Overlay=overlay;
      globalThis.__card16OverlayEnd=overlay.finished.then(()=>'finished',error=>error.name);
      return true;
    })()`);
    assert.equal(captured,true,'the target card must have a running ::after fade before switching to reduced motion');
    await browser.command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    assert.equal(await browser.evaluate('globalThis.__card16OverlayEnd'),'AbortError','the running fade must be cancelled before it finishes naturally');
    assert.equal(await browser.evaluate('globalThis.__card16Overlay.playState'),'idle');
    await browser.waitFor(`(()=>{
      const card=document.querySelector(${JSON.stringify(selector)});
      return card.getAnimations().length===0&&!card.getAnimations({subtree:true}).some(a=>a.effect?.target===card&&a.effect.pseudoElement==='::after');
    })()`);
    const presented=await browser.evaluate("[...document.querySelectorAll('.board-column.pending .ticket-card')].map(n=>n.dataset.itemId)");assert.ok(Array.isArray(presented));
    const next=priorTicket;assert.ok(typeof next==='string','the preceding read exposes the original next Ticket even when folded');
    const waitForLoadedDrawer=async(id:string)=>{
      // The route commits before the detail read. Loaded actions can shift the toolbar after the URL changes.
      await browser.waitFor(`(()=>{
        const title=document.querySelector('.detail-dialog #detail-title');
        return location.pathname.split('/').at(-1)===${JSON.stringify(id)}
          &&document.querySelectorAll('.detail-dialog').length===1
          &&Boolean(title?.closest('.ds-detail-view'))&&title.checkVisibility();
      })()`);
      await waitForAnimationsSettled(browser,'.workbench-drawer-content');
    };
    await clickWorkbenchControl(browser,selector+' .card-open');await waitForLoadedDrawer(ticket.id);
    assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.board-column.pending .ticket-card')].map(n=>n.dataset.itemId)"),presented,'detail freeze inherits the displayed promotion, not the old sort');
    await clickWorkbenchControl(browser,'.detail-dialog button[aria-label=下一项]');await browser.waitFor('location.pathname.split("/").at(-1)==='+JSON.stringify(next));
    await waitForLoadedDrawer(next);
    await clickWorkbenchControl(browser,'.detail-dialog button[aria-label=上一项]');await browser.waitFor('location.pathname.split("/").at(-1)==='+JSON.stringify(ticket.id));
  }
  assert.equal(await browser.evaluate('globalThis.__t42Writes.length'),0);
},{realtime:true,reduceMotion:mode==='reduced'}));
