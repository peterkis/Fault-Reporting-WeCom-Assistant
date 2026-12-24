import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {T11Fixture} from './helpers/t11-completion-fixture.mjs';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';

const draftCounts=`new Promise((resolve,reject)=>{const request=indexedDB.open('wecom-workbench-drafts-v1');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,tx=db.transaction(['drafts','operations']),a=tx.objectStore('drafts').count(),b=tx.objectStore('operations').count();tx.oncomplete=()=>{db.close();resolve({drafts:a.result,operations:b.result});};};})`;

const bridge=`(()=>{window.__loginRequests=0;window.__desktopContext=null;window.workbenchDesktop={version:1,getState:async()=>({version:1,visible:true,focused:true,locked:false,suspended:false,remindersEnabled:false,revision:0}),onState:()=>()=>{},updateContext:async value=>{window.__desktopContext=value;},setReminders:async()=>false,showReminder:async()=>false,clearReminders:async()=>{},onReminderClick:()=>()=>{},requestLogin:async()=>{window.__loginRequests++;const counts=(await indexedDB.databases()).some(row=>row.name==='wecom-workbench-drafts-v1')?await (${draftCounts}):{drafts:0,operations:0};const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);sessionStorage.setItem('synthetic-login-proof',JSON.stringify({calls:window.__loginRequests,counts,blocked:event.defaultPrevented,context:window.__desktopContext,oldTextVisible:document.body.innerText.includes('PRIVATE_AUTH_DRAFT')}));location.replace('/workbench/desktop');}};})()`;

for(const mode of ['initial-401','draft-401','cleanup-failure','permission-403','service-503','ordinary-browser'] as const)test('desktop automatic QR login respects '+mode,{timeout:90_000},async()=>{
 await withWeb01Fixture(async(f:T11Fixture)=>{
  const target=f.tickets[5],cookie=f.browserCookies[0];assert.ok(target&&cookie?.url);
  const original=f.runtime.server.listeners('request');let qrRequests=0,posts=0,bootstrap503Responses=0;
  f.runtime.server.removeAllListeners('request');
  f.runtime.server.on('request',(request:IncomingMessage,response:ServerResponse)=>{
   if(request.method==='POST')posts++;
   if(request.url==='/workbench/desktop'){qrRequests++;response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});response.end('<!doctype html><h1>合成企业微信二维码登录</h1>');return;}
   if(request.url==='/api/lifecycle/bootstrap'&&['initial-401','permission-403','service-503'].includes(mode)){
    const status=mode==='initial-401'?401:mode==='permission-403'?403:503;
    if(status===503)bootstrap503Responses++;
    response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});response.end(JSON.stringify({error:{code:status===401?'P2_016_AUTH_REQUIRED':status===403?'P2_016_FORBIDDEN':'P2_016_ACTION_FAILED',retryable:false}}));return;
   }
   for(const listener of original)Reflect.apply(listener,f.runtime.server,[request,response]);
  });
  let browser:NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>|undefined,failure:unknown;
  try{
   browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:900,cookies:[{...cookie,url:cookie.url}]});assert.ok(browser);
   await browser.command('Page.enable');if(mode!=='ordinary-browser')await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:bridge});
   const targetPath='/workbench/app/items/ticket/'+target.ticket.id;
   if(mode==='service-503')await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
     if(location.pathname!==${JSON.stringify(targetPath)})return;
     const send=window.fetch;
     window.fetch=async(input,init)=>{
       const url=new URL(input instanceof Request?input.url:input,location.href);
       const method=init?.method??(input instanceof Request?input.method:'GET');
       if(method!=='GET'||url.href!==location.origin+'/api/lifecycle/bootstrap')return send(input,init);
       const read=window.__desktopBootstrap={status:null};
       const response=await send(input,init);
       read.status=response.status;
       return response;
     };
   })()`});
   const previous=await browser.evaluate('performance.timeOrigin');await browser.command('Page.navigate',{url:f.origin+targetPath});
   await browser.waitFor(`performance.timeOrigin!==${previous}&&document.readyState==='complete'`);
   if(mode==='permission-403'||mode==='service-503'){
    if(mode==='permission-403'){
     await browser.waitFor("document.body.innerText.includes('无法查看工作台')");
    }else{
     const page='.entry-state .ds-error-state[data-error-size=page][role=alert]';
     const copy=await browser.waitFor(`(() => {
       const error=document.querySelector(${JSON.stringify(page)});
       const visible=node=>node?.isConnected&&!node.closest('[hidden],[inert],[aria-hidden=true i]')
         &&node.checkVisibility({visibilityProperty:true,opacityProperty:true});
       const title=error?.querySelector('h1'),description=error?.querySelector(':scope > p');
       if(!visible(error)||!visible(title)||!visible(description))return false;
       const retry=error.querySelector('.ds-error-actions button[data-tone=primary]');
       const diagnostics=error.querySelector('.ds-error-actions button[data-tone=secondary]');
       const login=document.querySelector('.entry-state a[href="/workbench/desktop"]');
       return {
         title:title.innerText,description:description.innerText,
         retry:retry?.checkVisibility()&&!retry.matches(':disabled,[aria-disabled=true]')?retry.innerText:null,
         diagnostics:diagnostics?.checkVisibility()?diagnostics.innerText:null,
         manualLogin:login?.checkVisibility()?login.innerText:null,
         rawStatus:document.body.innerText.includes('503'),
       };
     })()`);
     assert.ok(bootstrap503Responses>0,'the bootstrap served the fixture 503');
     assert.deepEqual(await browser.evaluate('({path:location.pathname,status:window.__desktopBootstrap?.status})'),{path:targetPath,status:503});
     assert.deepEqual(copy,{title:'工作台没有打开',description:'请检查网络后重试。',retry:'重试',diagnostics:'复制诊断信息',manualLogin:'重新扫码登录',rawStatus:false});
    }
    assert.equal(qrRequests,0);assert.equal(await browser.evaluate('window.__loginRequests'),0);assert.equal(posts,0);return;
   }
   if(mode!=='initial-401'){
    await browser.waitFor("Boolean(document.querySelector('#detail-title'))&&Boolean(document.querySelector('.board'))");
    if(mode==='draft-401'||mode==='cleanup-failure'){
     await browser.waitFor("document.querySelector('#internal-note')?.disabled===false");
     await browser.evaluate("(()=>{const input=document.querySelector('#internal-note');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'PRIVATE_AUTH_DRAFT：仅合成未提交输入');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
     await browser.waitFor("document.body.innerText.includes('草稿已保存')");assert.equal((await browser.evaluate(draftCounts) as {drafts:number}).drafts,1);
     if(mode==='cleanup-failure')await browser.evaluate("(()=>{const original=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(stores,mode,...rest){if(this.name==='wecom-workbench-drafts-v1'&&mode==='readwrite')throw new DOMException('SYNTHETIC_STORAGE_UNAVAILABLE','InvalidStateError');return original.call(this,stores,mode,...rest);};})()");
    }
    await browser.waitFor("[...document.querySelectorAll('.ticket-notes button')].some(button=>button.textContent==='刷新可用操作'&&!button.disabled)");
    await browser.command('Network.clearBrowserCookies');assert.equal((await fetch(f.origin+'/api/lifecycle/bootstrap')).status,401);
    // Another in-flight read can already have closed the view after cookie loss.
    await browser.evaluate("[...document.querySelectorAll('.ticket-notes button')].find(button=>button.textContent==='刷新可用操作')?.click()");
    // This loopback auth port does not mount a WeCom login. Never send it to a missing page.
    if(mode==='ordinary-browser'){await browser.waitFor("document.body.innerText.includes('会话已失效')");assert.equal(qrRequests,0);return;}
    if(mode==='cleanup-failure'){await browser.waitFor("document.body.innerText.includes('还没清除完')");assert.equal(qrRequests,0);assert.equal(await browser.evaluate('window.__loginRequests'),0);assert.equal(posts,0);return;}
   }
   await browser.waitFor("location.pathname==='/workbench/desktop'&&document.body.innerText.includes('合成企业微信二维码登录')");
   const proof=await browser.evaluate("JSON.parse(sessionStorage.getItem('synthetic-login-proof'))") as {calls:number;counts:{drafts:number;operations:number};blocked:boolean;oldTextVisible:boolean;context:{epoch:null;blocked:boolean;live:boolean;remindersAvailable:boolean}};
   assert.equal(qrRequests,1);assert.equal(proof.calls,1);assert.deepEqual(proof.counts,{drafts:0,operations:0});assert.equal(proof.blocked,false);assert.equal(proof.oldTextVisible,false);assert.deepEqual(proof.context,{epoch:null,blocked:false,live:false,remindersAvailable:false});assert.equal(posts,0,'authentication recovery must never replay a business POST');
  }catch(error){failure=error;if(browser)console.log('DESKTOP_AUTH_FAILURE',JSON.stringify({mode,state:await browser.evaluate('({text:document.body.innerText.slice(-700),calls:window.__loginRequests,path:location.pathname})')}));}
  finally{await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);}
 },{workbenchInternalNotesEnabled:true,workbenchDraftRecoveryEnabled:true});
});

for(const mode of ['deadline','initial-401'] as const)test('WeCom browser returns directly to the badge on '+mode,{timeout:90_000},async()=>{
 await withWeb01Fixture(async(f:T11Fixture&{certificateSpki:string;sessionId:string;backendOrigin:string})=>{
  const original=f.runtime.server.listeners('request');
  let qr=0,posts=0,reads=0;
  f.runtime.server.removeAllListeners('request');
  f.runtime.server.on('request',(request:IncomingMessage,response:ServerResponse)=>{
    if(request.method==='POST')posts++;
    if(request.url==='/workbench/desktop/embedded')qr++;
    if(request.url==='/api/lifecycle/bootstrap')reads++;
    for(const listener of original)Reflect.apply(listener,f.runtime.server,[request,response]);
  });
  const path='/workbench/app/';
  const browser=await launchSystemBrowser({url:f.origin+path,width:1280,height:900,certificateSpki:f.certificateSpki,
    cookies:f.browserCookies.map(c=>{assert.ok(c.url);return {...c,url:c.url};})});
  assert.ok(browser);
  let failure:unknown;
  try{
    await browser.command('Network.enable');
    await browser.command('Network.setBlockedURLs',{urls:['https://login.work.weixin.qq.com/*']});
    await browser.waitFor("!!document.querySelector('.board')");
    assert.equal(await browser.evaluate("document.querySelector('meta[name=workbench-login]')?.content"),'embedded');
    // Count authentication redirects only. A lanyard fallback on a GPU-less host
    // legitimately renews the QR intent (covered by workbench-desktop-session.browser).
    await browser.evaluate("sessionStorage.setItem('workbench-login-view-v2','flat')");
    const loginReady='location.pathname==="/workbench/desktop/embedded"&&!!document.querySelector(\'#desktop-login[data-view="flat"][data-login-panel="created"] #wecom-panel iframe\')';
    reads=0;
    if(mode==='initial-401'){
      // Lose the cookie after the shell and modules load, just before the first bootstrap.
      f.runtime.server.prependListener('request',(request:IncomingMessage,response:ServerResponse)=>{
        if(request.url!=='/api/lifecycle/bootstrap')return;
        delete request.headers.cookie;
        response.setHeader('set-cookie','__Host-wecom_workbench_session=; Path=/; Secure; HttpOnly; Max-Age=0');
      });
    }else{
      // No SSE, polling, input or navigation after this reload.
      await f.pool.query('UPDATE pilot_ticket.workbench_auth_session SET expires_epoch_ms=$2::bigint,expires_at=platform.local_from_epoch_ms($2::bigint) WHERE session_id=$1::uuid',[f.sessionId,String(Date.now()+5000)]);
    }
    const previous=await browser.evaluate('performance.timeOrigin');
    await browser.command('Page.navigate',{url:f.origin+path});
    if(mode==='deadline')await browser.waitFor(`performance.timeOrigin!==${previous}&&!!document.querySelector('.board')`);
    await browser.waitFor(loginReady);
    assert.ok(reads>=(mode==='deadline'?2:1));
    assert.equal(qr,1);assert.equal(posts,0);
    assert.equal(await browser.evaluate('!!document.querySelector(".workspace,.entry-state")'),false);
    for(const route of [path,'/api/lifecycle/bootstrap','/workbench/app/assets/unknown.js']){
      const result=await fetch(f.backendOrigin+route,{redirect:'manual'});
      assert.equal(result.status,401);await result.arrayBuffer();
    }
    const firstLogin=await browser.evaluate('performance.timeOrigin');
    await browser.command('Page.navigate',{url:f.origin+path+'conversations?return_to=other'});
    await browser.waitFor(`performance.timeOrigin!==${firstLogin}&&!location.search&&${loginReady}`);
    assert.equal(qr,2);assert.equal(posts,0);
  }catch(error){failure=error;}
  finally{await closeBrowserTestResources([async()=>browser.close()],failure);}
 },{realWorkbenchAuthentication:true,workbenchRealtimeEnabled:false});
});
