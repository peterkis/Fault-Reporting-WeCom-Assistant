import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {waitForAnimationsSettled} from './helpers/browser-animations.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {withWeb01Fixture,seedWeb01NoConversationIntake} from './helpers/web01-workbench-fixture.mjs';
import {object} from './helpers/t41-search-risk-fixture.mjs';
import {assertLocalDateTime} from '../app/server/src/platform/time-contract.mjs';
import {createPilotTicketCore} from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import type {P2016EnabledRuntime} from '../app/server/src/p2-016-runtime.mjs';
import type {IncomingMessage,ServerResponse} from 'node:http';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {pool:PostgresPool;runtime:P2016EnabledRuntime;origin:string;backendOrigin:string;cookies:string[];certificateSpki:string;
 browserCookies:NonNullable<Parameters<typeof launchSystemBrowser>[0]['cookies']>}
async function settle(runtime:P2016EnabledRuntime){
 const initial=await runtime.coordinator.backlog(),bound=Math.ceil(initial.total/runtime.coordinator.batchSize)+3;
 for(let step=0;step<bound;step++){
  const inbound=await runtime.coordinator.runOnce(),material=await runtime.realtimeProjector.runOnce({limit:100});
  assert.ok(inbound.streams.every(stream=>stream.failures.length===0),'SETUP_INCOMPLETE_PUBLICATION '+JSON.stringify(inbound.streams.filter(stream=>stream.failures.length!==0)));
  if(!inbound.processed&&!material.processed&&(await runtime.coordinator.backlog()).total===0)return;
 }assert.fail('bounded synthetic search fixture projection did not settle');
}
for(const scenario of ['short-with-T38','unicode128'] as const)test('T41 real production pages: '+scenario,{timeout:240000},async()=>{
 assert.ok(isAbsolute(tmpdir()),'owned temporary root must be absolute');
 if(process.platform==='win32')assert.match(tmpdir(),/^D:[\\/]/iu,'the owned TLS/browser fixture must use D temp before creating resources');
 await withWeb01Fixture(async(f:Fixture)=>{
  const q=scenario==='unicode128'?'😀'.repeat(128):'T41_TWO_PAGE_SYNTHETIC',core=createPilotTicketCore({pool:f.pool});
  for(let index=0;index<51;index++){
   const intake=await seedWeb01NoConversationIntake({pool:f.pool,text:q,location:'T41 synthetic two-page location'});
   await core.createForIntake({intakeId:intake.intakeId,occurredAt:assertLocalDateTime(intake.receivedAt),traceId:'t41-two-pages-'+index});
  }await settle(f.runtime);
  const seen:{method:string;bytes:number;status:number}[]=[];
  const observe=(request:IncomingMessage,response:ServerResponse)=>{
   if(new URL(request.url??'/',f.origin).pathname==='/api/workbench/search')response.once('finish',()=>seen.push({method:request.method??'',bytes:Buffer.byteLength(request.url??'','utf8'),status:response.statusCode}));
  };f.runtime.server.on('request',observe);
  let browser:Browser|undefined,primary:unknown;
  try{
   browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',
    width:1920,height:1080,cookies:f.browserCookies,certificateSpki:f.certificateSpki});assert.ok(browser);
   await browser.waitFor('Boolean(document.querySelector("[data-realtime-status=live],[data-realtime-status=polling]"))');
   // Card 16 replaces the sidebar link with the command palette. The existing
   // advanced-search form remains reachable through its documented / shortcut.
   await browser.command('Page.bringToFront');await browser.evaluate('document.activeElement.blur()');
   await browser.command('Input.dispatchKeyEvent',{type:'keyDown',key:'/',code:'Slash',windowsVirtualKeyCode:191});
   await browser.command('Input.dispatchKeyEvent',{type:'keyUp',key:'/',code:'Slash',windowsVirtualKeyCode:191});
   await browser.waitFor('document.activeElement.matches(".workbench-search input[name=q]")');
   // The compact toolbar keeps submit visually hidden until keyboard focus;
   // Enter on the focused input submits the same form through its native action.
   await browser.command('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13});
   await browser.command('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await browser.waitFor('Boolean(document.querySelector("form[aria-label=\\"搜索全部获权事项\\"] input[name=q]"))&&document.querySelector(".range-bar")?.textContent.includes("已加载 50 项")');
   seen.length=0;
   await browser.evaluate('(()=>{const input=document.querySelector("form[aria-label=\\"搜索全部获权事项\\"] input[name=q]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,'+JSON.stringify(q)+');input.dispatchEvent(new Event("input",{bubbles:true}));})()');
   await browser.evaluate('document.querySelector("form[aria-label=\\"搜索全部获权事项\\"]").requestSubmit()');
   await browser.waitFor('new URL(location.href).searchParams.get("q")==='+JSON.stringify(q)+'&&document.querySelector(".board-column.pending .ds-column-footer")?.dataset.tip==="已加载 50 项"');
   await clickWorkbenchControl(browser,'button[data-action=expand-column][aria-controls=cards-pending]');
   await browser.waitFor('document.querySelectorAll("article[data-kind=ticket]").length===50');
   const pendingColumn='.board-column.pending',loadMore=pendingColumn+' button.load-more:not(:disabled)';
   await browser.waitFor(`Boolean(document.querySelector(${JSON.stringify(pendingColumn+' [aria-controls=cards-pending][aria-expanded=true]')})
     &&document.querySelector(${JSON.stringify(pendingColumn+' .ds-column-remainder[data-expanded=true]')}))`);
   await waitForAnimationsSettled(browser,pendingColumn);
   await browser.evaluate(`document.querySelector(${JSON.stringify(loadMore)}).scrollIntoView({block:'center',inline:'nearest'})`);
   await clickWorkbenchControl(browser,loadMore);
   await browser.waitFor('document.querySelectorAll("article[data-kind=ticket]").length===51');
   assert.equal(seen.filter(value=>value.status===200).length,2);assert.ok(seen.every(value=>value.bytes<=2048));
   if(scenario==='unicode128')assert.deepEqual(seen.map(value=>value.method),['GET','POST']);
   else{
    const start=await browser.evaluate('performance.now()');assert.ok(typeof start==='number');
    await browser.waitFor('performance.now()-'+start+'>55000',{timeoutMs:60000,intervalMs:100});
    assert.equal(seen.length,2,'unchanged T38 refresh cycles must not re-run either search page');
    assert.equal(await browser.evaluate('Boolean(document.querySelector("[data-search-state=error]"))'),false);
    assert.equal(await browser.evaluate('document.querySelectorAll("article[data-kind=ticket]").length'),51);
    const target=await browser.evaluate('document.querySelector("article[data-kind=ticket]").dataset.itemId');assert.ok(typeof target==='string');
    const contextResponse=await fetch(f.backendOrigin+'/api/tickets/'+target,{headers:{cookie:f.cookies[0]??''},signal:AbortSignal.timeout(15000)});
    assert.equal(contextResponse.status,200);const context=object(await contextResponse.json());
    assert.ok(Array.isArray(context.allowed_actions)&&context.allowed_actions.includes('take-and-start'),'the actual chosen no-conversation Ticket must permit the unchanged T04 command: '+JSON.stringify(context));
    await browser.evaluate('document.querySelector("article[data-kind=ticket] a").click()');
    await browser.waitFor('Boolean(document.querySelector("button[data-action=take-and-start]:not(:disabled)"))');
    await browser.evaluate('document.querySelector("button[data-action=take-and-start]").click()');
    await browser.waitFor('document.querySelector(".detail-dialog")?.textContent.includes("处理中")');
   }
   assert.ok(isAbsolute(tmpdir()),'owned temporary root must be absolute');
  if(process.platform==='win32')assert.match(tmpdir(),/^D:[\\/]/iu);const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);
   const bytes=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,'new-board-1920.png');await writeFile(file,bytes);
   console.log('WEB01_BROWSER '+JSON.stringify({screenshots:[{file,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha256:createHash('sha256').update(bytes).digest('hex')}]}));
  }catch(error){primary=error;}
  finally{f.runtime.server.off('request',observe);await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],primary);}
 },{realWorkbenchAuthentication:true,workbenchSearchEnabled:true,workbenchRealtimeEnabled:true,
  ticketSelfHandlingEnabled:true,ticketSelfHandlingWebSource:false,chronologicalTicketEvents:true});
});
