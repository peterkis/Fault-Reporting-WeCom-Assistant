import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {assertReadOnlyWorkbenchControl,clickWorkbenchControl,observeReadOnlyWorkbenchState} from './helpers/heroui-workbench-controls.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';

async function handlingBrowser(context,run,{width=1920,page=true,onCdpEvent}={}){
  const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);
  const screenshots=[];let browser,error;
  try{
    browser=await launchSystemBrowser({url:context.origin+'/workbench/app/items/ticket/'+context.tickets[0].ticket.id+(page?'?detail=page':''),width,height:1080,cookies:[context.browserCookies[0]],onCdpEvent});
    await browser.waitFor("document.querySelector('.ticket-handling-version')?.textContent==='工单版本 2'&&document.querySelector('[data-action=take-and-start]')?.disabled===false");
    const capture=async name=>{const bytes=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,name);await writeFile(file,bytes);screenshots.push({file,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha256:createHash('sha256').update(bytes).digest('hex')});};
    await run(browser,capture);
    console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',ticket_self_handling:true,screenshots}));
  }catch(failure){error=failure;try{if(browser){await writeFile(join(directory,'failure.png'),Buffer.from(await browser.screenshot(),'base64'));await writeFile(join(directory,'failure.json'),JSON.stringify(await browser.evaluate("({path:location.pathname,text:document.body.innerText,commands:globalThis.__t04Posts,fault:globalThis.__t04Fault,feedback:globalThis.__t04Feedback})")));}}catch(diagnosticFailure){error=new AggregateError([error,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
  await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
}
// ADR-0059 §2.5 sets the deadline for a pending optimistic command. This is an assertion bound.
const OPTIMISTIC_UNKNOWN_TIMEOUT_MS=8_000;

function recordHandlingRequests(ticketPath,pendingFault){
  const send=globalThis.fetch;
  const posts=globalThis.__t04Posts=[];
  globalThis.__t04PostStatuses=[];
  const reads=globalThis.__t04ConflictReads=[];
  const bodyReads=[];
  globalThis.__t04ReadPosts=async()=>{await Promise.all(bodyReads);return posts;};
  let claimConflict=false;
  globalThis.fetch=async(input,init)=>{
    const request=input instanceof Request?input:null;
    const url=new URL(request?.url??input,document.baseURI);
    const method=String(init?.method??request?.method??'GET').toUpperCase();
    const signal=init?.signal===undefined?request?.signal:init.signal;
    const isClaim=method==='POST'&&url.origin===location.origin&&url.pathname===ticketPath+'/take-and-start';
    // A GET already in flight when the 409 arrives cannot prove the conflict refresh.
    const afterConflict=claimConflict&&method==='GET'&&url.origin===location.origin&&url.pathname===ticketPath;
    const fault=isClaim?pendingFault:null;
    let post,bodyCopy;
    if(method==='POST'){
      post={path:url.href};
      posts.push(post);
    }
    if(isClaim){
      pendingFault=null;
      fault?.start(signal);
      // A Request body must be cloned before dispatch. A one-shot init stream belongs to fetch.
      try{
        if(init?.body==null)bodyCopy=request?.clone();
        else if(!(init.body instanceof ReadableStream))bodyCopy=new Response(init.body);
      }catch{/* An unavailable copy must not change the original request. */}
    }
    let response;
    try{
      const pending=send(input,init);
      if(bodyCopy){
        const read=Promise.resolve().then(()=>bodyCopy.json());
        bodyReads.push(read.then(body=>{post.body=body;},()=>{}));
      }
      response=await pending;
    }catch(error){
      fault?.finish({error:error.name});
      throw error;
    }
    if(method==='POST'){
      globalThis.__t04PostStatuses.push(response.status);
      if(isClaim&&response.status===409)claimConflict=true;
    }
    if(fault){
      // Observe the original body when the command client consumes it for receipt validation.
      const json=response.json.bind(response);
      response.json=async()=>{
        try{
          const body=await json();
          fault.finish({status:response.status,body});
          return body;
        }catch(error){
          fault.finish({status:response.status,error:error.name});
          throw error;
        }
      };
    }
    if(afterConflict){
      const httpStatus=response.status;
      void response.clone().json().then(
        ticket=>reads.push({httpStatus,id:ticket?.id,version:ticket?.version,status:ticket?.status,assignee_id:ticket?.assignee_id}),
        ()=>reads.push({httpStatus,invalidJson:true}),
      );
    }
    return response;
  };
}
const instrument=(ticketPath,faulted=false)=>`(${recordHandlingRequests})(${JSON.stringify(ticketPath)},${faulted?`(${observeFaultedClaim})()`:'null'})`;

function toastPartVisible(node){
  return Boolean(node?.isConnected&&!node.closest('[hidden],[inert],[aria-hidden=true i]')
    &&node.checkVisibility({visibilityProperty:true,opacityProperty:true}));
}

function readHandlingToast(content,visible){
  if(!visible(content))return null;
  const heading=content.querySelector('.workbench-toast-purpose'),reason=content.querySelector(':scope > span');
  const titleVisible=visible(heading),messageVisible=visible(reason);
  if(!titleVisible||!messageVisible)return null;
  return {source:content.dataset.toastSource,state:content.dataset.toastState,
    role:content.closest('.workbench-toast').getAttribute('role'),title:heading.innerText,message:reason.innerText,titleVisible,messageVisible};
}

function observeHandlingFeedback(selector,forbidLocal,visible,readToast){
  const local='.ticket-handling-state';
  const containsLocal=node=>node instanceof Element&&(node.matches(local)||Boolean(node.querySelector(local)));
  const trace=globalThis.__t04Feedback={snapshot:null,localSeen:false};
  let visibilityFrame;
  function capture(records){
    if(forbidLocal&&!trace.localSeen){
      trace.localSeen=Boolean(document.querySelector(local))||records.some(record=>
        [...record.addedNodes,...record.removedNodes].some(containsLocal)||
        (record.attributeName==='class'&&record.oldValue?.split(/\s+/).includes('ticket-handling-state')));
      if(trace.localSeen)globalThis.__t04ReportLocal?.('ticket-handling-state');
    }
    if(trace.snapshot)return;
    const candidates=document.querySelectorAll(selector);
    for(const content of candidates){
      const snapshot=readToast(content,visible);
      if(!snapshot)continue;
      if(snapshot.state==='unknown')globalThis.__t04RecordVisibleUnknown();
      trace.snapshot=snapshot;
      if(!forbidLocal)observer.disconnect();
      if(visibilityFrame!==undefined)cancelAnimationFrame(visibilityFrame);
      return;
    }
    // A CSS transition can make an already inserted UNKNOWN visible without another DOM mutation.
    if(!forbidLocal&&candidates.length&&visibilityFrame===undefined){
      visibilityFrame=requestAnimationFrame(()=>{visibilityFrame=undefined;capture([]);});
    }
  }
  const observer=new MutationObserver(capture);
  observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true,attributeOldValue:true,
    attributeFilter:['class','style','hidden','inert','aria-hidden','data-visible','data-toast-source','data-toast-state','data-toast-id','role']});
  globalThis.__t04FinishFeedback=()=>{
    capture(observer.takeRecords());
    observer.disconnect();
    if(visibilityFrame!==undefined)cancelAnimationFrame(visibilityFrame);
    return trace.localSeen;
  };
  capture([]);
}

async function clickAndExpectHandlingToast(browser,state,role,title,message,toastId){
  const toast=`.workbench-toast[data-visible=true][role=${role}]`+(toastId?`[data-toast-id=${JSON.stringify(toastId)}]`:'');
  const selector=toast+` .workbench-toast-content[data-toast-source=ticket-self-handling][data-toast-state=${state}]`+(state==='unknown'?'.ticket-handling-state':'');
  const observe=`(${observeHandlingFeedback})(${JSON.stringify(selector)},${Boolean(toastId)},${toastPartVisible},${readHandlingToast})`;
  await browser.evaluate(`${observe};
    document.querySelector('[data-action=take-and-start]').click()`);
  const copy=await browser.waitFor('globalThis.__t04Feedback.snapshot');
  assert.deepEqual(copy,{source:'ticket-self-handling',state,role,title,message,titleVisible:true,messageVisible:true});
  return {toast,selector,observe};
}

async function assertNoLocalHandlingState(browser){
  assert.equal(await browser.evaluate('globalThis.__t04FinishFeedback()'),false,'the claim must only show its global toast');
}

function observeFaultedClaim(){
  const trace=globalThis.__t04Fault={postedAt:null,lockedAt:null,unlocks:[],frames:[],end:null,unknown:null};
  let signal,frameId;
  let lastTake=document.querySelector('[data-action=take-and-start]');
  function takeButton(){
    lastTake=document.querySelector('[data-action=take-and-start]')??lastTake;
    return lastTake?.isConnected?lastTake:null;
  }
  // TicketSelfHandling applies the movement overlay to the item. Its action is disabled
  // by blocked or omitted when take-and-start is unavailable. A present, enabled action is a failure.
  function claimLock(take){
    if(!take)return 'removed';
    if(take.disabled)return 'disabled';
    if(take.matches('[aria-disabled=true i]'))return 'aria-disabled';
    return 'enabled';
  }
  const controls=take=>({claim:claimLock(take),
    acceptForLater:Boolean(document.querySelector('[data-action=accept-for-later]')),
    resubmit:Boolean(document.querySelector('[data-action=check-self-handling]'))});
  // Keep watching until the original request settles: after the first lock, any
  // mutation that leaves the claim enabled is an unlock, even between two frames.
  function recordLockState(){
    const state=claimLock(takeButton());
    if(trace.lockedAt===null){if(state!=='enabled')trace.lockedAt=performance.now();return;}
    if(state==='enabled')trace.unlocks.push({at:performance.now(),controls:controls(takeButton())});
  }
  const observer=new MutationObserver(recordLockState);
  observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','aria-disabled','data-action']});
  recordLockState();
  function probeFrame(){
    const take=takeButton();
    const frame={at:performance.now(),controls:controls(take),postsBefore:globalThis.__t04Posts.length};
    take?.click();
    frame.posts=globalThis.__t04Posts.length;
    trace.frames.push(frame);
    frameId=requestAnimationFrame(probeFrame);
  }
  globalThis.__t04RecordVisibleUnknown=()=>{
    trace.unknown={at:performance.now(),end:trace.end,aborted:signal?.aborted};
  };
  return {
    start(originalSignal){
      signal=originalSignal;
      trace.postedAt=performance.now();
      frameId=requestAnimationFrame(probeFrame);
    },
    finish(outcome){
      cancelAnimationFrame(frameId);
      observer.disconnect();
      trace.end={at:performance.now(),outcome,controls:controls(takeButton()),posts:globalThis.__t04Posts.length};
    },
  };
}

test('production Ticket-only controls use one POST, GET refresh, and reuse the accept-for-later cycle',async()=>{
  await withWeb01Fixture(async({origin,browserCookies,tickets,cookies})=>{
    const directory=join(tmpdir(),'web01-ui-'+randomUUID());await mkdir(directory);
    const screenshots=[];let browser,error;
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/items/ticket/'+tickets[0].ticket.id+'?detail=page',width:1920,height:1080,cookies:[browserCookies[0]]});
      const capture=async name=>{const bytes=Buffer.from(await browser.screenshot(),'base64'),file=join(directory,name);await writeFile(file,bytes);screenshots.push({file,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha256:createHash('sha256').update(bytes).digest('hex')});};
      await browser.waitFor("Boolean(document.querySelector('#detail-title'))");
      await browser.waitFor("Boolean(document.querySelector('[data-action=take-and-start]'))");
      assert.equal(await browser.evaluate("document.querySelector('[data-action=take-and-start]')?.textContent"),'领取并开始');
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=accept-for-later]'))"),false);
      await browser.evaluate(instrument('/api/tickets/'+tickets[0].ticket.id));
      await clickAndExpectHandlingToast(browser,'succeeded','status','已领取',tickets[0].ticket.ticket_no+' 已移到「处理中」','claim:'+tickets[0].ticket.id);
      await browser.waitFor("document.querySelector('.properties')?.innerText.includes('处理中')&&document.querySelector('.properties')?.innerText.includes('林舟')&&document.querySelector('.ticket-handling-version')?.textContent==='工单版本 4'&&document.querySelector('.ticket-handling-cycle')?.textContent==='处理轮次 1'");
      assert.equal(await browser.evaluate('globalThis.__t04Posts.length'),1);
      assert.ok(await browser.evaluate("document.querySelector('.ticket-handling-cycle')?.textContent.includes('处理轮次 1')"));
      await capture('new-detail-1920.png');
      await assertNoLocalHandlingState(browser);
      await browser.command('Page.navigate',{url:origin+'/workbench/app/items/ticket/'+tickets[1].ticket.id+'?detail=page'});
      // A pre-upgrade command is still accepted by the original API; the new UI only starts its existing cycle.
      const bootstrap=await (await fetch(origin+'/api/lifecycle/bootstrap',{headers:{cookie:cookies[0]}})).json();
      const legacy={client_command_id:randomUUID(),expected_version:2,reason_code:'T04_LEGACY_ACCEPT',resolver_team_id:'PILOT_IT'};
      const legacyReply=await fetch(origin+'/api/tickets/'+tickets[1].ticket.id+'/accept-for-later',{method:'POST',headers:{cookie:cookies[0],origin,'content-type':'application/json','idempotency-key':legacy.client_command_id,'if-match':'"2"','x-csrf-token':bootstrap.csrf_token},body:JSON.stringify(legacy)});assert.equal(legacyReply.status,200);
      const beforeReload=await browser.evaluate('performance.timeOrigin');await browser.command('Page.reload');
      await browser.waitFor(`performance.timeOrigin!==${beforeReload}&&document.querySelector('.properties')?.innerText.includes('已领取')&&document.querySelector('.ticket-handling-version')?.textContent==='工单版本 4'`);
      const accepted=await browser.evaluate(`fetch('/api/tickets/${tickets[1].ticket.id}').then(r=>r.json())`);
      assert.equal(accepted.status,'ACCEPTED');assert.equal(accepted.handling_cycle.cycle_no,1);
      await browser.waitFor("document.querySelector('[data-action=take-and-start]')?.disabled===false");
      await browser.evaluate(instrument('/api/tickets/'+tickets[1].ticket.id));
      await clickAndExpectHandlingToast(browser,'succeeded','status','已领取',tickets[1].ticket.ticket_no+' 已移到「处理中」','claim:'+tickets[1].ticket.id);
      await browser.waitFor("document.querySelector('.properties')?.innerText.includes('处理中')");
      assert.equal(await browser.evaluate('globalThis.__t04Posts.length'),1);
      const started=await browser.evaluate(`fetch('/api/tickets/${tickets[1].ticket.id}').then(r=>r.json())`);
      assert.deepEqual(started.handling_cycle,accepted.handling_cycle);assert.equal(started.version,5);
      await capture('new-detail-page-1920.png');
      await assertNoLocalHandlingState(browser);
      console.log('WEB01_BROWSER '+JSON.stringify({api:'REAL_LOOPBACK_HTTP_PG',ticket_self_handling:true,screenshots}));
    }catch(failure){error=failure;try{if(browser){await writeFile(join(directory,'failure.png'),Buffer.from(await browser.screenshot(),'base64'));await writeFile(join(directory,'failure.json'),JSON.stringify(await browser.evaluate(`(async()=>({text:document.body.innerText,commands:globalThis.__t04Posts,context:await fetch('/api/tickets/${tickets[0].ticket.id}').then(r=>r.json()),responsibility:await fetch('/api/tickets/${tickets[0].ticket.id}/responsibility').then(r=>r.json())}))()`)));}}catch(diagnosticFailure){error=new AggregateError([error,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
  },{ticketSelfHandlingEnabled:true});
});

for(const fault of ['disconnect','invalid-success'])test('formal self handling keeps the original intent and verifies one cycle after '+fault,async()=>{
  await withWeb01Fixture(async context=>{
    await handlingBrowser(context,async(browser,capture)=>{
      await browser.command('Network.enable');await browser.command('Network.emulateNetworkConditions',{offline:false,latency:250,downloadThroughput:-1,uploadThroughput:-1});
      const closeButton='[aria-label="关闭详情"]';
      await browser.command('Page.bringToFront');
      await browser.evaluate(observeReadOnlyWorkbenchState(closeButton,"Boolean(document.querySelector('.ticket-handling-state[data-toast-state=unknown]'))"));
      await browser.evaluate(instrument('/api/tickets/'+context.tickets[0].ticket.id,true));
      await clickAndExpectHandlingToast(browser,'unknown','status','接单','结果未确认：网络中断，暂不确定是否已提交。点击「重新提交」，会按原操作编号提交，已提交的不会重复办理。');
      const trace=await browser.evaluate('globalThis.__t04Fault');
      assert.ok(Number.isFinite(trace.postedAt)&&trace.frames.length>0&&trace.end&&trace.unknown,'the page recorded the first POST, in-flight frames, outcome and visible UNKNOWN');
      for(const sample of [...trace.frames,trace.end]){
        assert.ok(['disabled','aria-disabled','removed'].includes(sample.controls.claim),'claim was actionable while its POST was in flight: '+JSON.stringify(sample));
        assert.equal(sample.controls.acceptForLater,false);
        assert.equal(sample.controls.resubmit,false);
        assert.equal(sample.posts,1,'duplicate in-flight POST: '+JSON.stringify(sample));
      }
      for(const frame of trace.frames){
        assert.equal(frame.postsBefore,1);
        assert.ok(trace.postedAt<=frame.at&&frame.at<=trace.end.at,'each activation belongs to the original request');
      }
      assert.ok(Number.isFinite(trace.lockedAt)&&trace.lockedAt<=trace.frames[0].at,'the claim was locked by the first interactive frame');
      assert.deepEqual(trace.unlocks,[],'the claim became actionable between the first lock and the original outcome: '+JSON.stringify(trace.unlocks));
      assert.deepEqual(trace.end.outcome,fault==='disconnect'?{error:'TypeError'}:{status:200,body:{ok:true}});
      assert.deepEqual(trace.unknown.end,trace.end,'the original outcome was already known at the first visible UNKNOWN');
      assert.equal(trace.unknown.aborted,false,'the fallback must not have aborted the original request');
      assert.ok(trace.end.at<=trace.unknown.at&&trace.unknown.at-trace.postedAt<OPTIMISTIC_UNKNOWN_TIMEOUT_MS,
        'fault handoff must precede the eight-second deadline: '+JSON.stringify(trace));
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-toast-action=undo]'))"),false);
      await browser.command('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
      assert.equal(await browser.evaluate('globalThis.__t04Posts.length'),1);
      await assertReadOnlyWorkbenchControl(browser,closeButton,'.detail-page','button',async()=>{
        assert.equal(await browser.evaluate("document.querySelector('[data-action=check-self-handling]')?.innerText"),'重新提交');
        assert.equal(await browser.evaluate('globalThis.__t04Posts.length'),1);
      });
      const before=await browser.evaluate(`fetch('/api/tickets/${context.tickets[0].ticket.id}').then(r=>r.json())`);assert.equal(before.version,4);assert.equal(before.handling_cycle.cycle_no,1);
      await capture('new-detail-1920.png');context.restoreSelfHandlingResponses();
      await browser.evaluate("document.querySelector('[data-action=check-self-handling]').click()");
      await browser.waitFor("document.querySelector('.ticket-handling-state')?.textContent.includes('已核对：原操作已开始处理')&&document.querySelector('.ticket-handling-version')?.textContent==='工单版本 4'&&document.querySelector('.properties')?.innerText.includes('林舟')");
      const intents=await browser.evaluate('globalThis.__t04ReadPosts()');assert.equal(intents.length,2);assert.deepEqual(intents[1],intents[0]);assert.equal(intents[0].body?.expected_version,2);
      const after=await browser.evaluate(`fetch('/api/tickets/${context.tickets[0].ticket.id}').then(r=>r.json())`);assert.deepEqual(after.handling_cycle,before.handling_cycle);assert.equal(after.version,4);
      assert.equal((await context.pool.query('SELECT count(*)::int AS n FROM pilot_ticket.ticket_handling_cycle WHERE ticket_id=$1::uuid',[context.tickets[0].ticket.id])).rows[0].n,1);
      await capture('new-detail-page-1920.png');
    });
  },{ticketSelfHandlingEnabled:true,dropSelfHandlingResponses:fault==='disconnect',malformedSelfHandlingSuccess:fault==='invalid-success'});
});

test('another actor winning causes a refreshed conflict, and later identity loss clears all cached actions',async()=>{
  await withWeb01Fixture(async context=>{
    let browserPosts=0,localSeen=false;
    function onCdpEvent(method,params){
      if(method==='Network.requestWillBeSent'&&params.request.method==='POST')browserPosts++;
      if(method==='Runtime.bindingCalled'&&params.name==='__t04ReportLocal')localSeen=true;
    }
    await handlingBrowser(context,async(browser,capture)=>{
      const bootstrap=await (await fetch(context.origin+'/api/lifecycle/bootstrap',{headers:{cookie:context.cookies[2]}})).json();
      assert.equal(bootstrap.display_name,'陈悦');
      assert.equal(bootstrap.principal_id,context.principals[1].id);
      const body={client_command_id:randomUUID(),expected_version:2,reason_code:'T04_COMPETING_ACTOR',resolver_team_id:'PILOT_IT'};
      const ticketUrl=context.origin+'/api/tickets/'+context.tickets[0].ticket.id;
      const response=await fetch(ticketUrl+'/accept-for-later',{method:'POST',headers:{cookie:context.cookies[2],origin:context.origin,'content-type':'application/json','idempotency-key':body.client_command_id,'if-match':'"2"','x-csrf-token':bootstrap.csrf_token},body:JSON.stringify(body)});assert.equal(response.status,200);
      const winner=await response.json();assert.equal(winner.ticket_version,3);
      const target=context.tickets[0].ticket;
      const detailPath='/workbench/app/items/ticket/'+target.id;
      await browser.evaluate(instrument('/api/tickets/'+target.id));
      await browser.command('Runtime.addBinding',{name:'__t04ReportLocal'});
      const postsBeforeClaim=browserPosts;
      const conflict=await clickAndExpectHandlingToast(browser,'conflict','alert','没有领取成功','陈悦刚刚已经领取了这张工单','claim-error:'+target.id);
      await browser.waitFor("document.querySelector('.properties')?.innerText.includes('陈悦')&&!document.querySelector('[data-action=take-and-start]')");
      assert.equal(await browser.evaluate('globalThis.__t04Posts.length'),1);assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=take-and-start]'))"),false);
      assert.deepEqual(await browser.evaluate('globalThis.__t04PostStatuses'),[409]);
      const reads=await browser.waitFor('globalThis.__t04ConflictReads.length&&globalThis.__t04ConflictReads');
      for(const read of reads)assert.deepEqual(read,{httpStatus:200,id:target.id,version:3,status:'ACCEPTED',assignee_id:bootstrap.principal_id},'the losing browser refreshed this Ticket after its 409');
      const current=await fetch(ticketUrl,{headers:{cookie:context.cookies[0]}});assert.equal(current.status,200);
      const ticket=await current.json();
      assert.equal(ticket.assignee_id,bootstrap.principal_id);assert.equal(ticket.version,winner.ticket_version);assert.equal(ticket.status,'ACCEPTED');
      assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);await capture('new-detail-900.png');
      const viewSelector=conflict.toast+' button[data-toast-action=view]';
      const viewState=`(() => {
        const view=document.querySelector(${JSON.stringify(viewSelector)});
        return {label:view?.innerText,visible:(${toastPartVisible})(view),
          enabled:Boolean(view&&!view.closest('[inert],[aria-disabled=true i],:disabled,[disabled]'))};
      })()`;
      const availableView={label:'查看',visible:true,enabled:true};
      assert.deepEqual(await browser.evaluate(viewState),availableView);
      // Keep the loser's evidence in the test process before View navigates (it may unmount the detail controller).
      // Leaving the detail clears its route-scoped toasts (ADR-0029:27; ADR-0059:79 keeps only undo windows),
      // so View is activated where the conflict was shown. Known gap: in page mode the target equals the
      // current Ticket, so this cannot prove View targets the conflicted Ticket rather than the current route.
      const beforeLeave=await browser.evaluate('({path:location.pathname,timeOrigin:performance.timeOrigin,feedback:globalThis.__t04Feedback,posts:globalThis.__t04Posts.length})');
      assert.equal(beforeLeave.path,detailPath);
      assert.equal(beforeLeave.feedback.localSeen,false);
      assert.equal(beforeLeave.posts,1);
      assert.equal(browserPosts-postsBeforeClaim,beforeLeave.posts);
      // We already occupy this URL. A new router history entry (or a new document) proves that the click navigated.
      const beforeView=await browser.evaluate('history.state?.key??null');
      // Keep watching for forbidden local feedback even if View opens a new document.
      const {identifier}=await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:conflict.observe});
      await clickWorkbenchControl(browser,viewSelector);
      await browser.waitFor(`(() => {
        const visible=${toastPartVisible};
        const number=document.querySelector('.detail-navigation .detail-breadcrumb .breadcrumb-slash + span');
        const title=document.querySelector('.ds-detail-view .detail-heading #detail-title');
        return (performance.timeOrigin!==${JSON.stringify(beforeLeave.timeOrigin)}||typeof history.state?.key==='string'&&history.state.key!==${JSON.stringify(beforeView)})
          &&location.pathname===${JSON.stringify(detailPath)}
          &&visible(number)&&number.innerText===${JSON.stringify(target.ticket_no)}
          &&visible(title)&&title.innerText===${JSON.stringify(target.title)};
      })()`);
      assert.equal(browserPosts-postsBeforeClaim,1,'the losing browser sent one POST across the View navigation');
      await assertNoLocalHandlingState(browser);
      assert.equal(localSeen,false,'no document reported a local claim toast');
      await browser.command('Page.removeScriptToEvaluateOnNewDocument',{identifier});
      await browser.command('Runtime.removeBinding',{name:'__t04ReportLocal'});
      await browser.command('Page.navigate',{url:context.origin+'/workbench/app/items/ticket/'+context.tickets[1].ticket.id+'?detail=page'});
      await browser.waitFor("document.querySelector('.ticket-handling-version')?.textContent==='工单版本 2'&&document.querySelector('[data-action=take-and-start]')?.disabled===false");
      await context.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1::uuid',[context.principals[0].id]);
      await browser.evaluate("document.querySelector('[data-action=take-and-start]').click()");
      await browser.waitFor("(document.body.innerText.includes('会话已失效')||document.body.innerText.includes('当前账号无法查看工作台'))&&!document.querySelector('.sidebar')&&!document.querySelector('.ticket-self-handling')");
      assert.equal(await browser.evaluate("Boolean(document.querySelector('#detail-title'))"),false);
    },{width:900,onCdpEvent});
  },{ticketSelfHandlingEnabled:true});
});

test('malformed object denial is authoritative and the original 720px shell stays bounded',async()=>{
  await withWeb01Fixture(async context=>{
    await handlingBrowser(context,async(browser,capture)=>{
      assert.equal(await browser.evaluate("Math.round(document.querySelector('.detail-dialog').getBoundingClientRect().width)"),720);
      await capture('new-detail-1920.png');
      await createPilotAccessService({pool:context.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['HANDLER'],resolverTeamIds:[]});
      await browser.evaluate("document.querySelector('[data-action=take-and-start]').click()");
      await browser.waitFor("document.body.innerText.includes('找不到这条事项，或您目前无法查看')&&!document.querySelector('.ticket-self-handling')");
      assert.equal(await browser.evaluate("document.body.innerText.includes('结果未确认')"),false);
      assert.equal(await browser.evaluate("document.body.innerText.includes('仅供内部的合成处理记录')"),false);
    },{page:false});
  },{ticketSelfHandlingEnabled:true,malformedSelfHandlingDenial:true});
});

// Final-review failure-path regression: real owned CDP disconnection, no fake Browser.
test('ALL43 disconnected diagnostics retain the primary failure and close the owned browser',async()=>{
  await withWeb01Fixture(async context=>{
    let owned,caught;
    try{
      try{await handlingBrowser(context,async browser=>{
        owned=browser;
        const info=await browser.command('Target.getTargetInfo');
        try{await browser.command('Target.closeTarget',{targetId:info.targetInfo.targetId});}catch{/* the owned target really disconnects */}
        throw Error('ALL43_ORIGINAL_BUSINESS_FAILURE');
      });}catch(error){caught=error;}
      const messages=error=>error instanceof AggregateError?error.errors.flatMap(messages):[error instanceof Error?error.message:String(error)];
      const observed={messages:messages(caught),owned:owned?.ownedResourceState()};
      console.log('ALL43_BROWSER_DIAGNOSTIC_CLEANUP '+JSON.stringify(observed));
      assert.deepEqual(observed.owned,{processes:0,profiles:0,commandTimers:0,sockets:0});
      assert.ok(observed.messages.includes('ALL43_ORIGINAL_BUSINESS_FAILURE'));
      assert.ok(observed.messages.some(message=>message!=='ALL43_ORIGINAL_BUSINESS_FAILURE'));
    }finally{await owned?.close();}
  },{ticketSelfHandlingEnabled:true});
});
