import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import type {Server,IncomingMessage,ServerResponse} from 'node:http';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {blockedControl,clickAndPressEnter,observeCommandAttempts} from './helpers/blocked-control.mjs';
import {http,object,rows,text} from './helpers/t07-public-fixture.mjs';
import type {T07Fixture} from './helpers/t07-public-fixture.mjs';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
type Fixture=T07Fixture&{browserCookies:{name:string;value:string;url:string}[];runtime:T07Fixture['runtime']&{server:Server;observability:{metrics:()=>Promise<{sse_clients:number}>}}};
const stored="new Promise((resolve,reject)=>{const open=indexedDB.open('wecom-workbench-drafts-v1');open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction(['drafts','operations']),drafts=tx.objectStore('drafts').getAll(),operations=tx.objectStore('operations').getAll();tx.oncomplete=()=>{db.close();resolve({drafts:drafts.result.filter(row=>row.purpose==='ticket-conversation-handling').map(row=>({purpose:row.purpose})),operations:operations.result.filter(row=>row.purpose==='ticket-conversation-handling').map(row=>({commandId:row.commandId,purpose:row.purpose}))});};};})";
for(const mode of ['t04-memory','t05-sensitive','t05-expired'] as const)test('mixed T07 '+mode+' retains the original legacy recovery controller after genuine realtime removes its new actions',async()=>{
 const composite=mode!=='t04-memory';await withWeb01Fixture(async(f:Fixture)=>{
  const first=f.tickets[0],cookie=f.browserCookies[2];assert.ok(first&&cookie);await f.runtime.coordinator.runOnce();const actor=await http(f,2),path='/api/tickets/'+first.ticket.id,action=composite?'take-and-start-with-conversations':'take-and-start',selector=composite?'.ticket-conversation-handling':'.ticket-self-handling',check=composite?'check-conversation-handling':'check-self-handling';const requests:{method:string;path:string;status:number|null;body:unknown}[]=[];let malformed=true;
  const observe=(request:IncomingMessage,response:ServerResponse)=>{if(!request.headers.cookie?.includes(cookie.name+'='+cookie.value))return;const url=new URL(request.url??'/',f.origin).pathname;if(!url.startsWith('/api/'))return;const fact={method:request.method??'',path:url,status:null as number|null,body:null as unknown};requests.push(fact);response.once('finish',()=>{fact.status=response.statusCode;});if(fact.method==='POST'){request.pause();const chunks:Buffer[]=[];request.on('data',(chunk:unknown)=>{if(Buffer.isBuffer(chunk))chunks.push(chunk);});request.once('end',()=>{try{fact.body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fact.body=null;}});if(url===path+'/'+action){const end=response.end.bind(response);response.end=((...args:Parameters<ServerResponse['end']>)=>{if(malformed&&response.statusCode===200){malformed=false;return end('{"ok":true}');}return end(...args);}) as ServerResponse['end'];}}};
  f.runtime.server.on('request',observe);const directory=join(tmpdir(),'t07-legacy-'+randomUUID());await mkdir(directory);let browser:Browser|undefined,primary:unknown;
  try{
   browser=await launchSystemBrowser({url:f.origin+'/workbench/app/items/ticket/'+first.ticket.id,width:1280,height:900,cookies:[cookie]});assert.ok(browser);await browser.waitFor(`Boolean(document.querySelector('${selector}'))&&document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus==='live'`);if(composite){await browser.waitFor("document.querySelector('[data-action=take-and-start-with-conversations]')?.disabled===false");await browser.evaluate("(()=>{const options=document.querySelector('button[aria-label=接单选项]');(options??document.querySelector('[data-action=take-and-start-with-conversations]')).click();})()");await browser.waitFor("Boolean(document.querySelector('.detail-accept-dialog'))");const canonical=rows((await actor.get(path+'/related-conversations')).value.items)[0];assert.ok(canonical);assert.equal(canonical.take_allowed,true);await browser.waitFor(`document.querySelector('.detail-accept-dialog [data-session-choice="${text(canonical.session_id)}"] input[type=checkbox]')?.disabled===false`);await browser.evaluate(`document.querySelector('.detail-accept-dialog [data-session-choice="${text(canonical.session_id)}"] input[type=checkbox]').click()`);}await browser.waitFor(`document.querySelector('[data-action=${composite?'confirm-conversation-handling':action}]')?.disabled===false`);await browser.evaluate(`document.querySelector('[data-action=${composite?'confirm-conversation-handling':action}]').click()`);await browser.waitFor("document.querySelector('.properties')?.innerText.includes('处理中')");const posts=requests.filter(row=>row.method==='POST');assert.equal(posts.length,1);assert.equal(posts[0]?.path,path+'/'+action);assert.equal(posts[0]?.status,200);const original=object(posts[0]?.body),current=await actor.get(path);assert.equal(current.value.status,'IN_PROGRESS');assert.equal((current.value.allowed_actions as unknown[]).includes(action),false);
   if(composite){const copy=object(await browser.evaluate(stored));assert.deepEqual(copy.operations,[{commandId:original.client_command_id,purpose:'ticket-conversation-handling'}]);if(mode==='t05-expired'){await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:'(()=>{const now=Date.now;Date.now=()=>now()+86400001;})()'});}const origin=await browser.evaluate('performance.timeOrigin');await browser.command('Page.enable');await browser.command('Page.reload');await browser.waitFor(`performance.timeOrigin!==${origin}&&document.readyState==='complete'`);const recovery=mode==='t05-expired'?'check-expired-conversation-handling':check;await browser.waitFor(`Boolean(document.querySelector('[data-action=${recovery}]'))&&document.querySelector('[data-toast-source=${composite?'ticket-conversation-handling':'ticket-self-handling'}]')?.innerText.match(/结果未知|结果未确认/u)`);assert.equal(requests.filter(row=>row.method==='POST').length,1);if(mode==='t05-expired')assert.deepEqual(object(await browser.evaluate(stored)).drafts,[]);await browser.evaluate(`document.querySelector('[data-action=${recovery}]').click()`);await browser.waitFor(`document.querySelector('[data-toast-source=${composite?'ticket-conversation-handling':'ticket-self-handling'}]')?.innerText.includes('${mode==='t05-expired'?'已核对原操作结果：已提交':'已开始处理'}')`);assert.deepEqual(object(await browser.evaluate(stored)),{drafts:[],operations:[]});if(mode==='t05-expired'){assert.equal(requests.filter(row=>row.method==='POST').length,1);assert.equal(requests.filter(row=>row.path===path+'/conversation-handling-commands/'+original.client_command_id&&row.method==='GET').length,1);}else{const replay=requests.filter(row=>row.method==='POST');assert.equal(replay.length,2);assert.deepEqual(replay[1]?.body,original);}}
   else{
    const unknownToast = "document.querySelector('[data-toast-source=ticket-self-handling]')?.innerText.match(/结果未知|结果未确认/u)";
    const checkPresent = `Boolean(document.querySelector('[data-action=${check}]'))`;
    await browser.waitFor(`${checkPresent} && ${unknownToast}`);
    const closeDetail = '[aria-label="关闭详情"]';
    assert.equal(await browser.evaluate(blockedControl(closeDetail)),true,'lost ACK retains the original in-memory navigation fence');
    assert.deepEqual(await browser.evaluate('indexedDB.databases().then(rows=>rows.map(row=>row.name))'),[]);
    const page = browser;
    const browserCounts = await observeCommandAttempts(page);
    const beforeAttempts = await browserCounts();
    const before = object(await browser.evaluate(`(() => {
      globalThis.__t07Mounted = document.querySelector('.ticket-self-handling');
      return {href: location.href, title: document.querySelector('#detail-title').textContent};
    })()`));
    const commandCounts = () => ({
      posts: requests.filter(row => row.method === 'POST').length,
      commands: requests.filter(row => row.path === path+'/'+action || row.path.includes('commands/')).length,
    });
    const beforeCounts = commandCounts();
    await clickAndPressEnter(page, closeDetail, async gesture => {
      const label = 'blocked close (' + gesture + ')';
      assert.equal(await page.evaluate('location.href'),before.href,label + ' must preserve the Ticket URL');
      assert.equal(await page.evaluate("document.querySelector('#detail-title')?.textContent"),before.title,label + ' must preserve the detail title');
      assert.equal(await page.evaluate("globalThis.__t07Mounted?.isConnected && globalThis.__t07Mounted === document.querySelector('.ticket-self-handling')"),true,label + ' must keep the original self-handling controller mounted');
      assert.equal(await page.evaluate(checkPresent),true,label + ' must retain the original self-handling recovery control');
      assert.ok(await page.evaluate(unknownToast),label + ' must retain the unknown-result toast');
      assert.deepEqual(await browserCounts(),beforeAttempts,label + ' must not start a POST or command receipt GET');
      assert.deepEqual(commandCounts(),beforeCounts,label + ' must issue no additional server POST or command request');
    });
    assert.deepEqual(await browser.evaluate('indexedDB.databases().then(rows=>rows.map(row=>row.name))'),[]);
    assert.deepEqual(await browserCounts(),beforeAttempts,'blocked close must leave request attempts unchanged up to the explicit recovery');
    assert.equal(commandCounts().posts,1,'only the original POST may precede the explicit recovery');

    // The recovery control deliberately replays the original command as the second POST.
    await browser.evaluate(`document.querySelector('[data-action=${check}]').click()`);
    await browser.waitFor(`document.querySelector('[data-toast-source=${composite?'ticket-conversation-handling':'ticket-self-handling'}]')?.innerText.includes('已核对：原操作已开始处理')`);
    const replay=requests.filter(row=>row.method==='POST');assert.equal(replay.length,2);assert.deepEqual(replay[1]?.body,original);
   }
   assert.equal((await actor.get(path)).value.version,current.value.version);assert.equal(requests.some(row=>row.path===path+'/takeover'||row.path===path+'/takeover-and-start'),false);const image=Buffer.from(text(await browser.screenshot()),'base64'),file=join(directory,'legacy-terminal.png');await writeFile(file,image);const receipt=join(directory,'receipt.json');await writeFile(receipt,JSON.stringify({mode,requests,original_uuid:true,real_realtime_refresh:true,current_legacy_action:false,screenshot:{file:file.replaceAll('\\','/'),sha256:createHash('sha256').update(image).digest('hex')}}));console.log('T07_LEGACY_RECOVERY '+JSON.stringify({mode,receipt:receipt.replaceAll('\\','/'),original_uuid:true}));
  }catch(error){primary=error;console.error('T07_LEGACY_PRIMARY '+JSON.stringify({mode,message:error instanceof Error?error.message:String(error),directory:directory.replaceAll('\\','/')}));}
  await closeBrowserTestResources([async()=>{if(primary&&browser){await writeFile(join(directory,'failure.png'),Buffer.from(text(await browser.screenshot()),'base64'));await writeFile(join(directory,'failure.json'),JSON.stringify({requests,page:await browser.evaluate('({text:document.body.innerText,url:location.pathname})')}));}},async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});},async()=>{f.runtime.server.removeListener('request',observe);assert.equal((await f.runtime.observability.metrics()).sse_clients,0);}],primary);
 },{ticketTakeoverEnabled:true,ticketSelfHandlingEnabled:true,ticketConversationSelfHandlingEnabled:composite,ticketSelfHandlingWebSource:!composite,workbenchDraftRecoveryEnabled:composite,workbenchRealtimeEnabled:true,chronologicalTicketEvents:true});
});
