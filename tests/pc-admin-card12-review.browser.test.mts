import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withT42BoardBrowser,object} from './helpers/t42-board-browser-fixture.mjs';
import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';

// The claim moves its card. A neighboring card can acquire its own idle
// controller under the stationary pointer while the original command is UNKNOWN.
const observeUnknownClaim=`(() => {
  const host = document.querySelector('.board-claim-controller:has([data-board-claim-state=unknown])');
  if (!host) return false;
  globalThis.__card12ClaimHost = host;
  globalThis.__card12Controller = host.querySelector('[data-board-claim-state=unknown]');
  globalThis.__card12IdlePeers = new Set(document.querySelectorAll('.board-claim-controller:has([data-board-claim-state=idle])'));
  return true;
})()`;
const deniedClaimRetired=`!globalThis.__card12ClaimHost.isConnected &&
  [...document.querySelectorAll('.board-claim-controller')].every(host =>
    globalThis.__card12IdlePeers.has(host) && host.querySelector('[data-board-claim-state=idle]'))`;

for(const change of ['board-flag','revision'] as const)test('Card 12 UNKNOWN survives '+change+' for the same authorized principal',{timeout:120000},()=>withT42BoardBrowser(async(f,browser,card,get)=>{
  const first=f.tickets[0],actor=f.principals[0];assert.ok(first&&actor);
  await browser.command('Page.bringToFront');
  await browser.waitFor("document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus==='live'");
  await browser.evaluate(`(()=>{const original=globalThis.fetch;globalThis.__card12BoardOff=false;globalThis.__card12Seen=null;globalThis.fetch=async(path,options)=>{
    const bootstrap=String(path)==='/api/lifecycle/bootstrap';
    if(bootstrap&&globalThis.__card12BootstrapGate){globalThis.__card12BootstrapWaiting=true;await globalThis.__card12BootstrapGate;}
    const response=await original(path,options);if(bootstrap&&response.status===200){const body=await response.clone().json();globalThis.__card12Seen={principal:body.principal_id,revision:body.authorization_revision,board:body.board_actions_enabled,self:body.ticket_self_handling_enabled};if(globalThis.__card12BoardOff){const headers=new Headers(response.headers);headers.delete('content-length');return new Response(JSON.stringify({...body,board_actions_enabled:false}),{status:response.status,statusText:response.statusText,headers});}}return response;};})()`);
  const beforeBootstrap=await get('/api/lifecycle/bootstrap');
  await browser.evaluate(`document.querySelector(${JSON.stringify(card+' .card-open')}).focus()`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(card+' [data-board-claim-action]')})?.disabled===false`);
  await clickWorkbenchControl(browser,card+' [data-board-claim-action]');
  await browser.waitFor(observeUnknownClaim);
  const writes=await browser.evaluate('globalThis.__t42Writes');assert.ok(Array.isArray(writes));assert.equal(writes.length,1);
  const committed=await get('/api/tickets/'+first.ticket.id);assert.equal(committed.status,'IN_PROGRESS');
  if(change==='board-flag'){
    await browser.evaluate('globalThis.__card12BoardOff=true');
    await browser.waitFor("globalThis.__card12Seen?.board===true&&!document.querySelector('[data-action=board-drag-handle]')");
  }else{
    await browser.evaluate('globalThis.__card12BootstrapGate=new Promise(resolve=>{globalThis.__card12ResumeBootstrap=resolve;});void 0');
    try{
      await browser.waitFor('globalThis.__card12BootstrapWaiting===true');
      await f.pool.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES ($1::uuid,'HANDLER') ON CONFLICT DO NOTHING",[actor.id]);
    }finally{await browser.evaluate('delete globalThis.__card12BootstrapGate;globalThis.__card12ResumeBootstrap()');}
    const fresh=await get('/api/lifecycle/bootstrap');assert.equal(fresh.principal_id,beforeBootstrap.principal_id);assert.notEqual(fresh.authorization_revision,beforeBootstrap.authorization_revision);
    await browser.waitFor(`globalThis.__card12Seen?.revision===${JSON.stringify(fresh.authorization_revision)}`);
  }
  assert.equal(await browser.evaluate("globalThis.__card12Controller.isConnected&&globalThis.__card12ClaimHost.querySelector('[data-board-claim-state=unknown]')===globalThis.__card12Controller"),true,'the original pending controller must remain mounted');
  assert.equal(await browser.evaluate("document.querySelector('.board-claim-controller [data-action=check-self-handling]')?.checkVisibility()"),true);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-board-claim-action]'))"),false,'new entrances are removed while the old operation is unresolved');
  assert.deepEqual(await browser.evaluate('globalThis.__t42Writes'),writes,'a capability/revision change cannot automatically replay');
  const location=await browser.evaluate('location.href');
  await browser.waitFor("document.querySelector('.board .card-open')?.checkVisibility()===true");
  await browser.evaluate("document.querySelector('.board .card-open').click()");
  assert.equal(await browser.evaluate('location.href'),location,'pending claim keeps the navigation fence even after the optional board capability closes');
  f.restoreSelfHandlingResponses();
  await clickWorkbenchControl(browser,'.board-claim-controller [data-action=check-self-handling]');
  // A successful replay can retire this node before the next CDP poll.
  await browser.waitFor("globalThis.__card12Controller.dataset.boardClaimState==='succeeded'");
  const after=await browser.evaluate('globalThis.__t42Writes');assert.ok(Array.isArray(after));assert.equal(after.length,2);assert.deepEqual(after[1],writes[0]);
  assert.equal((await get('/api/tickets/'+first.ticket.id)).version,committed.version,'explicit original replay does not create a new responsibility cycle');
},{dropSelfHandlingResponses:true,realtime:true}));

test('Card 12 absent or null active-state start never borrows old creation time',{timeout:120000},()=>withT42BoardBrowser(async(f,browser,_card,get)=>{
  const target=f.tickets[5],pending=f.tickets[0];assert.ok(target&&pending);
  const original=await get('/api/tickets/'+target.ticket.id);assert.equal(original.status,'IN_PROGRESS');
  await browser.command('Page.bringToFront');
  await browser.evaluate(`(()=>{const original=globalThis.fetch;globalThis.__card12MissingStage='missing';globalThis.fetch=async(path,options)=>{const response=await original(path,options);if(String(path).startsWith('/api/workbench/board?column=active')&&response.status===200){const body=await response.json();for(const item of body.items)if(item.id===${JSON.stringify(target.ticket.id)}){if(globalThis.__card12MissingStage==='missing')delete item.stage_entered_at;else item.stage_entered_at=null;}const headers=new Headers(response.headers);headers.delete('content-length');return new Response(JSON.stringify(body),{status:response.status,statusText:response.statusText,headers});}return response;};})()`);
  for(const variant of ['missing','null']){
    const title='合成状态起点缺失 '+variant;
    await f.pool.query('UPDATE pilot_ticket.ticket SET title=$2 WHERE id=$1::uuid',[target.ticket.id,title]);
    await browser.evaluate('globalThis.__card12MissingStage='+JSON.stringify(variant));
    await clickWorkbenchControl(browser,'.ds-page-header button[aria-label=刷新]');
    await browser.waitFor(`document.querySelector('[data-item-id="${target.ticket.id}"] h3')?.textContent===${JSON.stringify(title)}`);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-item-id="${target.ticket.id}"] .ds-ticket-heat'))`),false);
    assert.equal(await browser.evaluate(`document.querySelector('[data-item-id="${target.ticket.id}"]').hasAttribute('data-ring')`),false);
  }
  const pendingPage=await get('/api/workbench/board?column=pending');assert.ok(Array.isArray(pendingPage.items));
  assert.ok(pendingPage.items.map(object).some(item=>item.id===pending.ticket.id));
  assert.ok(Number(await browser.evaluate("document.querySelectorAll('.board-column.pending .ds-ticket-heat[data-heat-tone=danger]').length"))>0,'pending work still uses its real creation time');
  assert.equal(await browser.evaluate('globalThis.__t42Writes.length'),0);
}));

for(const status of [403,404])test('Card 12 credible Ticket READ '+status+' clears the pending card controller without replay',{timeout:120000},()=>withT42BoardBrowser(async(f,browser,card,get)=>{
  const first=f.tickets[0];assert.ok(first);const path='/api/tickets/'+first.ticket.id;
  await browser.command('Page.bringToFront');
  await browser.waitFor("document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus==='live'");
  await browser.evaluate(`document.querySelector(${JSON.stringify(card+' .card-open')}).focus()`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(card+' [data-board-claim-action]')})?.disabled===false`);
  await clickWorkbenchControl(browser,card+' [data-board-claim-action]');
  // The next eligible card can slide under the pointer and create a new idle
  // controller after the snapshot. Leave the moving row before recording peers.
  await browser.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await browser.waitFor(observeUnknownClaim);
  const before=await browser.evaluate('globalThis.__t42Writes');assert.ok(Array.isArray(before));assert.equal(before.length,1);
  const committed=await get(path);assert.equal(committed.status,'IN_PROGRESS');
  // Controlled credible HTTP denial after a real read; command responses and server facts stay unchanged.
  await browser.evaluate(`(()=>{globalThis.__card12DeniedReads=0;const original=globalThis.fetch;globalThis.fetch=async(url,options)=>{const response=await original(url,options);if(String(url)===${JSON.stringify(path)}&&(!options?.method||options.method==='GET')){await response.text();globalThis.__card12DeniedReads++;return new Response('{"error":{"code":"P2_016_NOT_FOUND"}}',{status:${status},headers:{'content-type':'application/json','cache-control':'no-store'}});}return response;};})()`);
  await browser.waitFor('globalThis.__card12DeniedReads>0&&'+deniedClaimRetired);
  assert.equal(await browser.evaluate('globalThis.__card12Controller.isConnected'),false);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=check-self-handling]'))"),false);
  assert.deepEqual(await browser.evaluate('globalThis.__t42Writes'),before,'a credible READ denial must not replay the old command');
  assert.equal((await get(path)).version,committed.version);
},{dropSelfHandlingResponses:true,realtime:true}));

for(const status of [403,404])test('Card 12 related profile READ '+status+' clears UNKNOWN with realtime disabled',{timeout:120000},()=>withT42BoardBrowser(async(f,browser,card,get)=>{
  const first=f.tickets[0];assert.ok(first);const ticketPath='/api/tickets/'+first.ticket.id,profilePath='/api/workbench/items/ticket/'+first.ticket.id+'/reporter-profile';
  const bootstrap=await get('/api/lifecycle/bootstrap');assert.equal(bootstrap.realtime_sse_enabled,false);
  // Enable the profile read in this synthetic browser only, then hold its HTTP rejection until UNKNOWN.
  await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=globalThis.fetch;globalThis.__t42Writes=[];globalThis.__card12ProfileReads=0;globalThis.__card12LiveDenials=0;const profileRelease=new Promise(resolve=>{globalThis.__card12ReleaseProfile=resolve;});globalThis.fetch=async(path,options)=>{if(options?.method==='POST')globalThis.__t42Writes.push({path:String(path),body:JSON.parse(options.body)});const response=await original(path,options);if(String(path)==='/api/lifecycle/bootstrap'&&response.status===200){const body=await response.json(),headers=new Headers(response.headers);headers.delete('content-length');return new Response(JSON.stringify({...body,web_reports_enabled:true}),{status:200,headers});}if(String(path).startsWith('/api/workbench/board?')&&response.status===200){const body=await response.json(),headers=new Headers(response.headers);for(const item of body.items)if(item.id===${JSON.stringify(first.ticket.id)}){item.source='PORTAL';item.reporter_name=null;item.reporter_department=null;}headers.delete('content-length');return new Response(JSON.stringify(body),{status:200,headers});}if(String(path)===${JSON.stringify(profilePath)}&&(!options?.method||options.method==='GET')){await response.text();globalThis.__card12ProfileReads++;await profileRelease;if(!options?.signal?.aborted)globalThis.__card12LiveDenials++;return new Response('{"error":{"code":"P2_016_NOT_FOUND"}}',{status:${status},headers:{'content-type':'application/json','cache-control':'no-store'}});}return response;};})()`});
  await browser.command('Page.navigate',{url:f.origin+'/workbench/app/'});
  await browser.command('Page.bringToFront');
  try{await browser.waitFor(`globalThis.__card12ProfileReads>=1&&Boolean(document.querySelector(${JSON.stringify(card+' .card-open')}))`);}catch(error){console.log('CARD12_PROFILE_PRECONDITION '+JSON.stringify(await browser.evaluate('({reads:globalThis.__card12ProfileReads,release:typeof globalThis.__card12ReleaseProfile,writes:globalThis.__t42Writes})')));throw error;}
  await browser.evaluate(`document.querySelector(${JSON.stringify(card+' .card-open')}).focus()`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(card+' [data-board-claim-action]')})?.disabled===false`);
  await clickWorkbenchControl(browser,card+' [data-board-claim-action]');
  await browser.waitFor(observeUnknownClaim);
  const before=await browser.evaluate('globalThis.__t42Writes');assert.ok(Array.isArray(before));assert.equal(before.length,1);
  const committed=await get(ticketPath);assert.equal(committed.status,'IN_PROGRESS');
  // The board refresh can put a different claimable card under the stationary pointer.
  await browser.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await browser.evaluate('globalThis.__card12ReleaseProfile()');
  await browser.waitFor('globalThis.__card12LiveDenials>0');
  try{await browser.waitFor(deniedClaimRetired);}catch(error){
    console.log('CARD12_PROFILE_DENIAL_STATE '+JSON.stringify(await browser.evaluate(`({reads:__card12ProfileReads,liveDenials:__card12LiveDenials,originalMounted:__card12ClaimHost.isConnected,controllers:[...document.querySelectorAll('.board-claim-controller')].map(host=>({knownIdlePeer:__card12IdlePeers.has(host),state:host.querySelector('[data-board-claim-state]')?.dataset.boardClaimState}))})`)));
    throw error;
  }
  assert.equal(await browser.evaluate('globalThis.__card12Controller.isConnected'),false);
  assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=check-self-handling]'))"),false);
  assert.deepEqual(await browser.evaluate('globalThis.__t42Writes'),before,'related READ rejection must not replay the old command');
  assert.equal((await get(ticketPath)).version,committed.version);
  await browser.waitFor("document.querySelector('.board .card-open')?.checkVisibility()===true");
  await clickWorkbenchControl(browser,'.board .card-open');await browser.waitFor("Boolean(document.querySelector('.detail-dialog #detail-title'))");
  assert.deepEqual(await browser.evaluate('globalThis.__t42Writes'),before,'the navigation fence clears without a second POST');
},{dropSelfHandlingResponses:true,realtime:false}));
