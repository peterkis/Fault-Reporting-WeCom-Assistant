import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withT35Fixture} from './helpers/t35-read-fixture.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';

test('T35 a remounted Review page denial clears its existing canonical intent before receipt lookup',{timeout:180_000},()=>withT35Fixture(async f=>{
  const retained=f.tickets[8];assert.ok(retained);
  const admitted=await f.post('/api/workbench/reports',{schema_version:1,client_command_id:randomUUID(),source:'ON_SITE',description:'合成现场代录：打印机情况不明',location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'合成报修人',contact:'现场人工联系',department:null}});
  assert.equal(admitted.status,202);const admission=await admitted.json() as {intake_id:string;review:{id:string}},review='/api/manual-reviews/'+admission.review.id,ref='manual:'+admission.intake_id;
  const directory=join(tmpdir(),'t35-read-page-denial-'+randomUUID());await mkdir(directory);let browser:Awaited<ReturnType<typeof launchSystemBrowser>>|undefined,failure:unknown;
  try{
    browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:1000,cookies:[{...f.browserCookie,url:f.origin+'/'}]});assert.ok(browser);
    await browser.command('Emulation.setFocusEmulationEnabled',{enabled:true});await browser.command('Page.enable');
    // Background the document when the admitted read is sent, keeping its lost ACK
    // unresolved until the explicit foreground step. Both visible copies may query
    // the same receipt; the scenario requires a held intent, not one GET per page.
    await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{globalThis.__t35Visible=false;globalThis.__t35Posts=[];globalThis.__t35Commits=[];globalThis.__t35Receipts=[];globalThis.__t35LostRefs=new Set();globalThis.__t35HoldReceipt=false;globalThis.__t35Held=0;globalThis.__t35Release=[];Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>globalThis.__t35Visible?'visible':'hidden'});const original=fetch;globalThis.fetch=(path,options)=>{const value=String(path),write=options?.method==='POST'&&value.endsWith('/read-position'),receipt=value.includes('/read-position/commands/'),body=write?JSON.parse(options.body):null;if(write){globalThis.__t35Posts.push({path:value,body});globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));}const fetchActual=()=>original(path,options).then(async response=>{if(write&&response.status===200&&!globalThis.__t35LostRefs.has(body.source_ref)){globalThis.__t35LostRefs.add(body.source_ref);globalThis.__t35Commits.push(await response.clone().json());throw new TypeError('T35 authentic ACK delivery lost after COMMIT');}if(receipt)globalThis.__t35Receipts.push({path:value,status:response.status,body:await response.clone().json()});return response;});if(receipt&&globalThis.__t35HoldReceipt){globalThis.__t35Held++;return new Promise(resolve=>globalThis.__t35Release.push(()=>resolve(fetchActual())));}return fetchActual();};})()`});
    await browser.command('Page.navigate',{url:f.origin+'/workbench/app/items/ticket/'+retained.ticket.id+'?detail=page'});await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");
    const show=async(selector:string)=>{await browser?.evaluate(`(async()=>{globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));const target=document.querySelector(${JSON.stringify(selector)});if(!target)throw Error('T35_ORIGINAL_MATERIAL_REQUIRED');for(let parent=target.parentElement;parent;parent=parent.parentElement){if(parent.matches('.workbench-disclosure')&&!parent.hasAttribute('data-expanded'))parent.querySelector(':scope > .disclosure__heading > button')?.click();}await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));target.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(resolve));globalThis.__t35Visible=true;document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));})()`);};
    const card=async(id:string)=>{
      await browser?.evaluate("globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));document.querySelector('.sidebar a[title=\"工作台\"]').click()");await browser?.waitFor("Boolean(document.querySelector('.tools button'))");
      await browser?.evaluate("[...document.querySelectorAll('.tools button')].find(button=>button.textContent.includes('刷新')).click()");await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"]'))`);
      await browser?.evaluate("(()=>{for(const button of document.querySelectorAll('[data-action=\"expand-column\"]'))if(button.getAttribute('aria-expanded')==='false')button.click();})()");
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"] .card-open'))`);await browser?.evaluate(`document.querySelector('.ticket-card[data-item-id="${id}"] .card-open').click()`);
    };
    await show('.activity-list .record-text[data-personal-read-ref]');await browser.waitFor('globalThis.__t35Commits.length===1');
    const retainedCommand=(await browser.evaluate('globalThis.__t35Posts') as {body:{client_command_id:string;source_ref:string;revision:string}}[])[0]?.body;assert.ok(retainedCommand);
    await card(admission.review.id);await browser.waitFor(`Boolean(document.querySelector('p[data-personal-read-ref="${ref}"]'))`);await show(`p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35Commits.length===2');
    const revokedCommand=(await browser.evaluate('globalThis.__t35Posts') as {body:typeof retainedCommand}[]).find(row=>row.body.source_ref===ref)?.body;assert.ok(revokedCommand);
    assert.equal(await browser.evaluate(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(ref)}).length`),1,'two visible copies share one admitted read command');
    const detail=await (await f.get(review)).json() as {row_version:string;material_basis:{current_hash:string}},csrf=(await (await f.get('/api/lifecycle/bootstrap')).json() as {csrf_token:string}).csrf_token,uuid=randomUUID();
    const resolved=await fetch(f.origin+review+'/resolve',{method:'POST',headers:{cookie:f.firstCookie,origin:f.origin,'content-type':'application/json','idempotency-key':uuid,'if-match':'"'+detail.row_version+'"','x-csrf-token':csrf},body:JSON.stringify({client_command_id:uuid,expected_row_version:detail.row_version,expected_material_basis:detail.material_basis.current_hash,resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'FAULT_CONFIRMED'})});assert.equal(resolved.status,200,await resolved.clone().text());
    const current=await (await f.get(review)).json() as {canonical_item:{kind:string;id:string}};assert.equal(current.canonical_item.kind,'ticket');
    await browser.evaluate("globalThis.__t35HoldReceipt=true;globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'))");await show(`p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35Held>=1');
    // Leave the already rekeyed UNKNOWN pending while the prior receipt is held.
    await card(retained.ticket.id);await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");
    await browser.evaluate(`(()=>{globalThis.__t35HoldReceipt=false;globalThis.__t35PageDenials=[];globalThis.__t35ReleaseViews=[];const original=fetch;globalThis.fetch=(path,options)=>{const value=String(path),write=options?.method==='POST',materialPage=!write&&value.endsWith('/read-position'),view=!write&&!value.includes('/read-position')&&(value.startsWith('/api/workbench/items/review/')||value.startsWith('/api/manual-reviews/'));return original(path,options).then(async response=>{if(materialPage&&response.status===404)globalThis.__t35PageDenials.push({path:value,status:response.status,body:await response.clone().json()});if(view)return new Promise(resolve=>globalThis.__t35ReleaseViews.push(()=>resolve(response)));return response;});};})()`);
    await createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['HANDLER'],resolverTeamIds:[]});
    assert.equal((await f.get('/api/workbench/items/review/'+admission.review.id+'/read-position')).status,404);assert.equal((await f.get('/api/workbench/items/ticket/'+retained.ticket.id+'/read-position')).status,200);
    await browser.evaluate('window.history.go(-2)');await browser.waitFor(`Boolean(document.querySelector('[data-review-materials] p[data-personal-read-ref="${ref}"]'))`);
    await show(`[data-review-materials] p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35PageDenials.length>0');await browser.waitFor("!document.querySelector('[data-review-materials]')");
    console.log('T35_REKEY_PAGE_DENIAL '+JSON.stringify({current_review_page:404,receipt_not_started:true,other_assigned_item:200,revoked_command_id:revokedCommand.client_command_id}));
    await createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']});
    await browser.evaluate('for(const release of globalThis.__t35ReleaseViews.splice(0))release()');
    await card(current.canonical_item.id);await browser.waitFor(`Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref="${ref}"]'))`);await browser.waitFor("Boolean(document.querySelector('.workbench-select[data-field-label=\"选择复核项\"] select'))");
    await browser.evaluate("(()=>{const select=document.querySelector('.workbench-select[data-field-label=\"选择复核项\"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'');select.dispatchEvent(new Event('change',{bubbles:true}));})()");await browser.waitFor("!document.querySelector('[data-review-materials]')");
    await show(`.activity-list .record-text[data-personal-read-ref="${ref}"]`);await browser.waitFor(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(ref)}).length===2`);
    const renewed=(await browser.evaluate('globalThis.__t35Posts') as {body:typeof revokedCommand}[]).filter(row=>row.body.source_ref===ref);assert.notEqual(renewed[1]?.body.client_command_id,revokedCommand.client_command_id);
    assert.equal(await browser.evaluate(`globalThis.__t35Receipts.some(response=>response.path.includes(${JSON.stringify('/ticket/'+current.canonical_item.id+'/')})&&response.body.client_command_id===${JSON.stringify(revokedCommand.client_command_id)})`),false,'revoked recovery metadata must not survive its moved key');
    await card(retained.ticket.id);await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");await show('.activity-list .record-text[data-personal-read-ref]');
    await browser.waitFor(`globalThis.__t35Receipts.some(response=>response.status===200&&response.body.client_command_id===${JSON.stringify(retainedCommand.client_command_id)}&&response.body.state==='COMMITTED')`);
    assert.equal(await browser.evaluate(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(retainedCommand.source_ref)}).length`),1);
    await writeFile(join(directory,'page-denial-other-recovery-1280.png'),Buffer.from(await browser.screenshot(),'base64'));console.log('T35_REKEY_PAGE_CLEANUP '+JSON.stringify({directory,moved_intent_cleared:true,other_original_uuid:true}));
  }catch(error){failure=error;try{if(browser){await writeFile(join(directory,'failure.png'),Buffer.from(await browser.screenshot(),'base64'));await writeFile(join(directory,'failure.json'),JSON.stringify(await browser.evaluate('({text:document.body.innerText,posts:globalThis.__t35Posts,commits:globalThis.__t35Commits,receipts:globalThis.__t35Receipts,held:globalThis.__t35Held,page_denials:globalThis.__t35PageDenials})')));}}catch(diagnosticFailure){failure=new AggregateError([failure,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
  await closeBrowserTestResources([async()=>{await browser?.evaluate('for(const release of [...globalThis.__t35Release,...(globalThis.__t35ReleaseViews??[])])release()');},async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],failure);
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
