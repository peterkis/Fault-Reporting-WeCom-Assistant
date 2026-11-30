import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withT35Fixture} from './helpers/t35-read-fixture.mjs';
import {t35ApiReadScript,withSettledApiReads} from './helpers/t35-board-reads.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';

test('T35 a remounted Review page denial clears its existing canonical intent before receipt lookup',{timeout:180_000},()=>withT35Fixture(async f=>{
  const retained=f.tickets[8];assert.ok(retained);
  const admitted=await f.post('/api/workbench/reports',{schema_version:1,client_command_id:randomUUID(),source:'ON_SITE',description:'合成现场代录：打印机情况不明',location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'合成报修人',contact:'现场人工联系',department:null}});
  assert.equal(admitted.status,202);const admission=await admitted.json() as {intake_id:string;review:{id:string}},review='/api/manual-reviews/'+admission.review.id,ref='manual:'+admission.intake_id;
  const directory=join(tmpdir(),'t35-read-page-denial-'+randomUUID());await mkdir(directory);let browser:Awaited<ReturnType<typeof launchSystemBrowser>>|undefined,failure:unknown;
  const roleTimes:Record<string,number>={};
  try{
    browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:1000,cookies:[{...f.browserCookie,url:f.origin+'/'}]});assert.ok(browser);
    await browser.command('Emulation.setFocusEmulationEnabled',{enabled:true});await browser.command('Page.enable');
    // Background the document when the admitted read is sent, keeping its lost ACK
    // unresolved until the explicit foreground step. Both visible copies may query
    // the same receipt; the scenario requires a held intent, not one GET per page.
    // Each read-position receipt requested during this hold waits before dispatch.
    await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const trace=globalThis.__t35Trace=[];
      const networkFetch=globalThis.fetch;
      globalThis.fetch=(input,init)=>{
        const request=input instanceof Request?input:null;
        const url=new URL(request?.url??String(input),location.href);
        if(url.origin!==location.origin||!url.pathname.startsWith('/api/'))return networkFetch(input,init);
        const row={event:'fetch',path:url.pathname,method:init?.method??request?.method??'GET',start_ms:Date.now()};
        trace.push(row);
        const pending=networkFetch(input,init);
        pending.then(response=>{row.end_ms=Date.now();row.status=response.status;},error=>{
          row.end_ms=Date.now();row.outcome=error?.name==='AbortError'?'aborted':'rejected';
        });
        return pending;
      };
      ${t35ApiReadScript}
      globalThis.__t35Visible=false;globalThis.__t35Posts=[];globalThis.__t35Commits=[];globalThis.__t35Receipts=[];globalThis.__t35LostRefs=new Set();globalThis.__t35HoldReceipt=false;globalThis.__t35Held=0;globalThis.__t35Release=[];Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>globalThis.__t35Visible?'visible':'hidden'});const original=globalThis.__t35ApiReads.fetch;globalThis.fetch=(path,options)=>{const value=String(path),write=options?.method==='POST'&&value.endsWith('/read-position'),receipt=value.includes('/read-position/commands/'),body=write?JSON.parse(options.body):null;if(write){globalThis.__t35Posts.push({path:value,body});globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));}const fetchActual=()=>original(path,options).then(async response=>{if(write&&response.status===200&&!globalThis.__t35LostRefs.has(body.source_ref)){globalThis.__t35LostRefs.add(body.source_ref);globalThis.__t35Commits.push(await response.clone().json());throw new TypeError('T35 authentic ACK delivery lost after COMMIT');}if(receipt)globalThis.__t35Receipts.push({path:value,status:response.status,body:await response.clone().json()});return response;});if(receipt&&globalThis.__t35HoldReceipt){globalThis.__t35Held++;return new Promise(resolve=>globalThis.__t35Release.push(()=>resolve(fetchActual())));}return fetchActual();};})()`});
    await browser.command('Page.navigate',{url:f.origin+'/workbench/app/items/ticket/'+retained.ticket.id+'?detail=page'});await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");
    // Read the module-local client through its mounted provider.
    await browser.evaluate(`(()=>{
      const trace=globalThis.__t35Trace;
      const node=document.querySelector('.activity-list .record-text[data-personal-read-ref]');
      const fiberKey=node&&Object.keys(node).find(key=>key.startsWith('__reactFiber$'));
      for(let fiber=fiberKey&&node[fiberKey];fiber;fiber=fiber.return){
        const client=fiber.memoizedProps?.client;
        if(typeof client?.getQueryCache!=='function')continue;
        const cache=client.getQueryCache();
        globalThis.__t35PendingCommandId=({kind,id,source_ref,revision})=>client.getQueryData([
          'personal-read-command',${JSON.stringify(f.principals[0]?.id)},kind,id,source_ref,revision
        ])?.client_command_id;
        globalThis.__t35StopCacheTrace=cache.subscribe(({type,query,action})=>{
          const key=query.queryKey;
          if(key[0]==='personal-read-command'&&['added','updated','removed'].includes(type)){
            const row={event:'command-'+type,at_ms:Date.now(),principal:key[1],kind:key[2],id:key[3],ref:key[4],revision:key[5],uuid:query.state.data?.client_command_id};
            if(type==='removed'){
              const caller={};
              Error.captureStackTrace(caller,cache.notify);
              row.frames=(caller.stack??'').match(/[\\w.-]+\\.js:\\d+:\\d+/g)??[];
            }
            trace.push(row);
          }else if(type==='updated'&&action?.type==='error'&&[401,403,404].includes(action.error?.status)){
            trace.push({event:'query-denied',at_ms:Date.now(),family:key[0],status:action.error.status,
              retained:key.includes(${JSON.stringify(retained.ticket.id)}),review:key.includes(${JSON.stringify(admission.review.id)})});
          }
        });
        trace.push({event:'cache-observer-attached',at_ms:Date.now()});
        return;
      }
      trace.push({event:'cache-observer-unavailable',at_ms:Date.now()});
    })()`);
    const show=async(selector:string,expectedPending?:{kind:string;id:string;source_ref:string;revision:string;client_command_id:string})=>{
      await browser?.evaluate(`(async()=>{
        globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));
        const target=document.querySelector(${JSON.stringify(selector)});if(!target)throw Error('T35_ORIGINAL_MATERIAL_REQUIRED');
        for(let parent=target.parentElement;parent;parent=parent.parentElement){
          if(parent.matches('.workbench-disclosure')&&!parent.hasAttribute('data-expanded'))parent.querySelector(':scope > .disclosure__heading > button')?.click();
        }
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        target.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(resolve));
        const expected=${JSON.stringify(expectedPending??null)};
        if(expected){
          const actual=globalThis.__t35PendingCommandId(expected);
          if(actual!==expected.client_command_id)throw Error('T35_REMOUNT_PENDING_UUID expected '+expected.client_command_id+' got '+(actual??'missing'));
        }
        globalThis.__t35Visible=true;document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));
      })()`);
    };
    const card=async(id:string,column:'pending'|'active')=>{
      await browser?.evaluate("globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));document.querySelector('.sidebar a[title=\"工作台\"]').click()");await browser?.waitFor("Boolean(document.querySelector('.tools button'))");
      await browser?.evaluate("[...document.querySelectorAll('.tools button')].find(button=>button.textContent.includes('刷新')).click()");
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"], .board-column.${column} [data-action="expand-column"]'))`);
      await browser?.evaluate("(()=>{for(const button of document.querySelectorAll('[data-action=\"expand-column\"]'))if(button.getAttribute('aria-expanded')==='false')button.click();})()");
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"]'))`);
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"] .card-open'))`);await browser?.evaluate(`document.querySelector('.ticket-card[data-item-id="${id}"] .card-open').click()`);
    };
    await show('.activity-list .record-text[data-personal-read-ref]');await browser.waitFor('globalThis.__t35Commits.length===1');
    const retainedCommand=(await browser.evaluate('globalThis.__t35Posts') as {body:{client_command_id:string;source_ref:string;revision:string}}[])[0]?.body;assert.ok(retainedCommand);
    await card(admission.review.id,'pending');await browser.waitFor(`Boolean(document.querySelector('p[data-personal-read-ref="${ref}"]'))`);await show(`p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35Commits.length===2');
    const revokedCommand=(await browser.evaluate('globalThis.__t35Posts') as {body:typeof retainedCommand}[]).find(row=>row.body.source_ref===ref)?.body;assert.ok(revokedCommand);
    assert.equal(await browser.evaluate(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(ref)}).length`),1,'two visible copies share one admitted read command');
    const detail=await (await f.get(review)).json() as {row_version:string;material_basis:{current_hash:string}},csrf=(await (await f.get('/api/lifecycle/bootstrap')).json() as {csrf_token:string}).csrf_token,uuid=randomUUID();
    const resolved=await fetch(f.origin+review+'/resolve',{method:'POST',headers:{cookie:f.firstCookie,origin:f.origin,'content-type':'application/json','idempotency-key':uuid,'if-match':'"'+detail.row_version+'"','x-csrf-token':csrf},body:JSON.stringify({client_command_id:uuid,expected_row_version:detail.row_version,expected_material_basis:detail.material_basis.current_hash,resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'FAULT_CONFIRMED'})});assert.equal(resolved.status,200,await resolved.clone().text());
    const current=await (await f.get(review)).json() as {canonical_item:{kind:string;id:string}};assert.equal(current.canonical_item.kind,'ticket');
    await browser.evaluate("globalThis.__t35HoldReceipt=true;globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'))");await show(`p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35Held>=1');
    // Leave the already rekeyed UNKNOWN pending while the prior receipt is held.
    await card(retained.ticket.id,'active');await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");
    const readPage='/api/workbench/items/review/'+admission.review.id+'/read-position';
    const closureHistory='/api/intakes/'+admission.intake_id+'/closure-history';
    const revokedReceiptSuffix='/read-position/commands/'+revokedCommand.client_command_id;
    await browser.evaluate(`(()=>{
      globalThis.__t35HoldReceipt=false;
      globalThis.__t35PageDenials=[];
      const viewsReleased=new Promise(resolve=>{globalThis.__t35ReleaseViews=resolve;});
      const original=fetch;
      globalThis.fetch=async(path,options)=>{
        const request=path instanceof Request?path:null;
        const value=request?.url??String(path),method=options?.method??request?.method??'GET';
        const view=method!=='POST'&&!value.includes('/read-position')&&(value.startsWith('/api/workbench/items/review/')||value.startsWith('/api/manual-reviews/'));
        const pathname=new URL(value,location.href).pathname;
        if(method==='GET'&&pathname.endsWith(${JSON.stringify(revokedReceiptSuffix)})){
          globalThis.__t35RemountReceiptAttempts?.push(pathname);
        }
        const response=await original(path,options);
        if(method==='GET'&&value===${JSON.stringify(readPage)}&&response.status===404){
          globalThis.__t35PageDenials.push({path:value,status:response.status,body:await response.clone().json()});
          globalThis.__t35ApiReads.markReviewDenial();
        }
        // The guard has seen the HTTP response. Hold only its delivery to the view.
        if(view||(method==='GET'&&value===${JSON.stringify(closureHistory)})){
          const held={event:'view-delivery',path:pathname,status:response.status,held_ms:Date.now()};
          globalThis.__t35Trace.push(held);
          await viewsReleased;
          held.delivered_ms=Date.now();held.aborted=(options?.signal??request?.signal)?.aborted===true;
        }
        return response;
      };
    })()`);
    await withSettledApiReads(browser,'downgrade',async()=>{
      roleTimes.downgrade_start_ms=Date.now();
      await createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['HANDLER'],resolverTeamIds:[]});
      roleTimes.downgrade_committed_ms=Date.now();
    });
    assert.equal((await f.get('/api/workbench/items/review/'+admission.review.id+'/read-position')).status,404);assert.equal((await f.get('/api/workbench/items/ticket/'+retained.ticket.id+'/read-position')).status,200);
    await browser.evaluate('globalThis.__t35RemountReceiptAttempts=[];window.history.go(-2)');
    const reviewForm=`.ds-detail-body-live [data-review-id="${admission.review.id}"]`;
    await browser.waitFor(`Boolean(document.querySelector(${JSON.stringify(reviewForm)}))`);
    if(await browser.evaluate(`document.querySelector(${JSON.stringify(reviewForm)}).closest('.ds-step-workflow').hidden`)){
      await clickWorkbenchControl(browser,`.ds-detail-body-live:has([data-review-id="${admission.review.id}"]) button[data-step-action="review"][aria-expanded="false"]`);
    }
    const historyTrigger=reviewForm+' > .workflow-history > .disclosure__heading > button[aria-expanded="false"]';
    if(await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(historyTrigger)}))`)){
      await clickWorkbenchControl(browser,historyTrigger);
    }
    const reviewMaterial=reviewForm+` [data-review-materials] p[data-personal-read-ref="${ref}"]`;
    await browser.waitFor(`document.querySelector(${JSON.stringify(reviewMaterial)})?.checkVisibility()===true`);
    await show(reviewMaterial,{...revokedCommand,...current.canonical_item});await browser.waitFor('globalThis.__t35PageDenials.length>0');await browser.waitFor("!document.querySelector('[data-review-materials]')");
    const remountReceiptAttempts=await browser.evaluate('globalThis.__t35RemountReceiptAttempts');
    assert.deepEqual(remountReceiptAttempts,[],'the revoked UUID must have no new receipt GET before material removal');
    console.log('T35_REKEY_PAGE_DENIAL '+JSON.stringify({current_review_page:404,receipt_not_started:true,other_assigned_item:200,revoked_command_id:revokedCommand.client_command_id}));
    await withSettledApiReads(browser,'regrant',async()=>{
      roleTimes.regrant_start_ms=Date.now();
      await createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']});
      roleTimes.regrant_committed_ms=Date.now();
    });
    await browser.evaluate('globalThis.__t35ReleaseViews()');
    await card(current.canonical_item.id,'pending');await browser.waitFor(`Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref="${ref}"]'))`);await browser.waitFor("Boolean(document.querySelector('.workbench-select[data-field-label=\"选择复核项\"] select'))");
    await browser.evaluate("(()=>{const select=document.querySelector('.workbench-select[data-field-label=\"选择复核项\"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'');select.dispatchEvent(new Event('change',{bubbles:true}));})()");await browser.waitFor("!document.querySelector('[data-review-materials]')");
    await show(`.activity-list .record-text[data-personal-read-ref="${ref}"]`);await browser.waitFor(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(ref)}).length===2`);
    const renewed=(await browser.evaluate('globalThis.__t35Posts') as {body:typeof revokedCommand}[]).filter(row=>row.body.source_ref===ref);assert.notEqual(renewed[1]?.body.client_command_id,revokedCommand.client_command_id);
    assert.equal(await browser.evaluate(`globalThis.__t35Receipts.some(response=>response.path.includes(${JSON.stringify('/ticket/'+current.canonical_item.id+'/')})&&response.body.client_command_id===${JSON.stringify(revokedCommand.client_command_id)})`),false,'revoked recovery metadata must not survive its moved key');
    await card(retained.ticket.id,'active');await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");await show('.activity-list .record-text[data-personal-read-ref]');
    await browser.waitFor(`globalThis.__t35Receipts.some(response=>response.status===200&&response.body.client_command_id===${JSON.stringify(retainedCommand.client_command_id)}&&response.body.state==='COMMITTED')`);
    assert.equal(await browser.evaluate(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(retainedCommand.source_ref)}).length`),1);
    assert.deepEqual(await browser.evaluate('globalThis.__t35RemountReceiptAttempts'),[],'the revoked UUID must have no new receipt GET through regrant and recovery');
    await writeFile(join(directory,'page-denial-other-recovery-1280.png'),Buffer.from(await browser.screenshot(),'base64'));console.log('T35_REKEY_PAGE_CLEANUP '+JSON.stringify({directory,moved_intent_cleared:true,other_original_uuid:true}));
  }catch(error){failure=error;try{if(browser){await writeFile(join(directory,'failure.png'),Buffer.from(await browser.screenshot(),'base64'));await writeFile(join(directory,'failure.json'),JSON.stringify(await browser.evaluate(`({trace:globalThis.__t35Trace,role_times:${JSON.stringify(roleTimes)},text:document.body.innerText,posts:globalThis.__t35Posts,commits:globalThis.__t35Commits,receipts:globalThis.__t35Receipts,held:globalThis.__t35Held,page_denials:globalThis.__t35PageDenials,board_denials:globalThis.__t35ApiReads?.authorizationDenials,revoked_receipt_attempts:globalThis.__t35RemountReceiptAttempts})`)));}}catch(diagnosticFailure){failure=new AggregateError([failure,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
  await closeBrowserTestResources([
    async()=>{await browser?.evaluate('globalThis.__t35StopCacheTrace?.()');},
    async()=>{await browser?.evaluate('globalThis.__t35ApiReads?.resume()');},
    async()=>{await browser?.evaluate('for(const release of globalThis.__t35Release)release();globalThis.__t35ReleaseViews?.()');},
    async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});},
  ],failure);
}));

for(const straddle of ['board','detail'] as const)test('scope change during '+straddle+' proof retains the assigned Ticket and its original read receipt',{timeout:180_000},t=>withT35Fixture(async f=>{
  const retained=f.tickets[8],hidden=f.tickets[5];
  assert.ok(retained&&hidden);
  const id=retained.ticket.id,card='.ticket-card[data-item-id="'+id+'"]',material='.activity-list .record-text[data-personal-read-ref]';
  const browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:1000,cookies:[{...f.browserCookie,url:f.origin+'/'}]});
  assert.ok(browser);
  let failure:unknown;
  try{
    await browser.command('Emulation.setFocusEmulationEnabled',{enabled:true});
    await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const original=fetch;let visible=false;
      globalThis.posts=[];globalThis.receipts=[];globalThis.columns=[];globalThis.denials=[];globalThis.boots=[];
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visible?'visible':'hidden'});
      globalThis.showMaterial=async selector=>{
        const target=document.querySelector(selector);
        for(let parent=target;parent;parent=parent.parentElement){
          if(parent.matches('.workbench-disclosure:not([data-expanded])'))parent.querySelector(':scope > .disclosure__heading > button')?.click();
        }
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        target.scrollIntoView({block:'center'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        visible=true;document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));
      };
      globalThis.fetch=async(path,options)=>{
        const url=new URL(path,location.href),post=options?.method==='POST'&&url.pathname.endsWith('/read-position');
        if(post){posts.push(JSON.parse(options.body));visible=false;document.dispatchEvent(new Event('visibilitychange'));}
        const afterBootstrap=globalThis.freshBootstrap===true;
        const response=await original(path,options);
        if(post&&response.ok){globalThis.lost=true;throw new TypeError('synthetic delivery loss after commit');}
        if(url.pathname.includes('/read-position/commands/'))receipts.push({path:url.pathname,status:response.status,body:await response.clone().json()});
        if(response.status===403)denials.push({path:url.pathname,body:await response.clone().json()});
        if(url.pathname==='/api/lifecycle/bootstrap'&&denials.some(row=>row.body.error.code==='P2_016_SCOPE_SNAPSHOT_CHANGED')){
          boots.push((await response.clone().json()).roles);await new Promise(resolve=>{globalThis.releaseBootstrap=resolve;});
          globalThis.freshBootstrap=true;
        }
        if(url.pathname==='/api/workbench/board'&&response.ok)columns.push({column:url.searchParams.get('column'),afterBootstrap});
        return response;
      };
    })()`});
    await browser.command('Page.navigate',{url:f.origin+'/workbench/app/items/ticket/'+id+'?detail=page'});
    await browser.waitFor(`Boolean(document.querySelector('${material}'))`);
    const materialText:unknown=await browser.evaluate(`document.querySelector('${material}')?.textContent?.trim()`);
    assert.ok(typeof materialText==='string'&&materialText.length>0,'the retained detail must have text to hide');
    await browser.evaluate(`showMaterial('${material}')`);
    await browser.waitFor('globalThis.lost===true');
    const original:unknown=await browser.evaluate('posts[0]');
    assert.ok(original&&typeof original==='object'&&'client_command_id' in original&&typeof original.client_command_id==='string'
      &&'source_ref' in original&&typeof original.source_ref==='string');
    await browser.evaluate(`document.querySelector('.sidebar a[title="工作台"]').click()`);
    await browser.waitFor('new Set(columns.map(row=>row.column)).size===3');
    const expandActive=async()=>{
      const toggle='button[data-action="expand-column"][aria-controls="cards-active"]';
      await browser.waitFor(`Boolean(document.querySelector('${toggle}'))`);
      await browser.evaluate(`document.querySelector('${toggle}[aria-expanded="false"]')?.click()`);
    };
    await expandActive();
    await browser.waitFor(`Boolean(document.querySelector('${card} .card-open')&&document.querySelector('.ticket-card[data-item-id="${hidden.ticket.id}"] .card-open'))`);
    const titles:unknown=await browser.evaluate(`['${card} h3','.ticket-card[data-item-id="${hidden.ticket.id}"] h3'].map(selector=>document.querySelector(selector)?.textContent?.trim())`);
    assert.ok(Array.isArray(titles)&&titles.length===2&&titles.every(title=>typeof title==='string'&&title.length>0),'both pre-downgrade cards must have titles');
    const openCard=async()=>{
      await browser.evaluate(`for(const button of document.querySelectorAll('[data-action="expand-column"][aria-expanded="false"]'))button.click()`);
      await browser.waitFor(`Boolean(document.querySelector('${card} .card-open'))`);
      await browser.evaluate(`document.querySelector('${card} .card-open').click()`);
    };
    const execute=f.pool.query.bind(f.pool);
    let committed=false;
    // Bind the role write to the already-parameterized last SQL statement. It executes on the
    // fixture's separate connection before that statement can read its MVCC snapshot.
    const interception=t.mock.method(f.pool,'query',async(sql:string,values?:unknown[])=>{
      if(!committed&&sql.includes(' AS scope_valid')&&(straddle==='board'?sql.includes(' AS page_matches'):
        values?.[3]===JSON.stringify([{kind:'ticket',id,intake_id:retained.intake.intakeId}]))){
        committed=true;
        await createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['HANDLER'],resolverTeamIds:[]});
      }
      return execute(sql,values);
    });
    try{
      if(straddle==='board')await browser.evaluate("[...document.querySelectorAll('.tools button')].find(button=>button.textContent.includes('刷新')).click()");
      else await openCard();
      await browser.waitFor('typeof globalThis.releaseBootstrap==="function"');
      assert.equal(committed,true);
      const path=straddle==='board'?'/api/workbench/board':'/api/workbench/items/ticket/'+id;
      assert.equal(await browser.evaluate(`denials.some(d=>d.path===${JSON.stringify(path)}&&d.body.error.code==='P2_016_SCOPE_SNAPSHOT_CHANGED'&&d.body.error.retryable===true)`),true);
      // WorkbenchLoading uses the TicketCard shell for empty skeletons. Once the
      // shield is mounted, reject any business card, material marker or old text, even in hidden DOM.
      await browser.waitFor("Boolean(document.querySelector('[data-startup] [data-loading-status]'))");
      assert.deepEqual(await browser.evaluate(`({
        otherCards:document.querySelectorAll('.ticket-card:not([data-startup] .ds-ticket-skeleton[aria-hidden="true"])').length,
        itemIds:document.querySelectorAll('[data-item-id]').length,
        materialRefs:document.querySelectorAll('[data-personal-read-ref]').length,
        oldText:${JSON.stringify([...titles,materialText])}.some(text=>document.body.textContent.includes(text))
      })`),{otherCards:0,itemIds:0,materialRefs:0,oldText:false});
      assert.deepEqual(await browser.evaluate('boots'),[['HANDLER']]);
      await browser.evaluate('releaseBootstrap()');
      await browser.waitFor('new Set(columns.filter(row=>row.afterBootstrap).map(row=>row.column)).size===3');
      await browser.waitFor("Boolean(document.querySelector('#cards-active .ticket-card'))");
      await browser.evaluate(`document.querySelector('[data-action="expand-column"][aria-controls="cards-active"][aria-expanded="false"]')?.click()`);
      await browser.waitFor(`Boolean(document.querySelector('${card}'))`);
      assert.equal(await browser.evaluate(`Boolean(document.querySelector('.ticket-card[data-item-id="${hidden.ticket.id}"]'))||document.body.innerText.includes('无法查看工作台')`),false);
      if(straddle==='board')await openCard();
      const selector=material+'[data-personal-read-ref="'+original.source_ref+'"]';
      await browser.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      await browser.evaluate(`showMaterial(${JSON.stringify(selector)})`);
      await browser.waitFor(`receipts.some(row=>row.status===200&&row.path.endsWith('/'+${JSON.stringify(original.client_command_id)})&&row.body.state==='COMMITTED'&&row.body.client_command_id===${JSON.stringify(original.client_command_id)})`);
      assert.equal(await browser.evaluate(`posts.filter(row=>row.source_ref===${JSON.stringify(original.source_ref)}).length`),1);
    }finally{interception.mock.restore();}
  }catch(error){failure=error;}
  await closeBrowserTestResources([async()=>{await browser.close();assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
}));
