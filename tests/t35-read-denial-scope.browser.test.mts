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
import {waitForAnimationsSettled} from './helpers/browser-animations.mjs';

test('T35 a genuine Review denial clears its moved read intent while another authorized Item keeps its original recovery',{timeout:180_000},()=>withT35Fixture(async f=>{
  const retained=f.tickets[8];assert.ok(retained);
  const admitted=await f.post('/api/workbench/reports',{schema_version:1,client_command_id:randomUUID(),source:'ON_SITE',description:'合成现场代录：打印机情况不明',location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'合成报修人',contact:'现场人工联系',department:null}});
  assert.equal(admitted.status,202);const admission=await admitted.json() as {intake_id:string;review:{id:string}},review='/api/manual-reviews/'+admission.review.id,ref='manual:'+admission.intake_id;
  const directory=join(tmpdir(),'t35-read-denial-'+randomUUID());await mkdir(directory);let browser:Awaited<ReturnType<typeof launchSystemBrowser>>|undefined,failure:unknown;
  try{
    browser=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1280,height:160,cookies:[{...f.browserCookie,url:f.origin+'/'}]});assert.ok(browser);
    await browser.command('Emulation.setFocusEmulationEnabled',{enabled:true});await browser.command('Page.enable');
    // Only the revoked Review UUID's receipt and the retained Ticket UUID's receipt
    // can be held here. Releasing either callback dispatches it through the API guard.
    await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      ${t35ApiReadScript}
      globalThis.__t35Visible=false;globalThis.__t35Posts=[];globalThis.__t35Commits=[];globalThis.__t35Receipts=[];globalThis.__t35LostRefs=new Set();globalThis.__t35HoldReceipt=false;globalThis.__t35Held=0;globalThis.__t35Release=[];globalThis.__t35HoldPath=null;globalThis.__t35RetainedPath=null;globalThis.__t35HoldRetained=false;globalThis.__t35OtherHeld=0;globalThis.__t35OtherRelease=[];globalThis.__t35ReceiptAttempts=[];Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>globalThis.__t35Visible?'visible':'hidden'});const original=globalThis.__t35ApiReads.fetch;globalThis.fetch=(path,options)=>{const value=String(path),write=options?.method==='POST'&&value.endsWith('/read-position'),receipt=value.includes('/read-position/commands/'),body=write?JSON.parse(options.body):null;if(write)globalThis.__t35Posts.push({path:value,body});const fetchActual=()=>original(path,options).then(async response=>{if(write&&response.status===200&&!globalThis.__t35LostRefs.has(body.source_ref)){globalThis.__t35LostRefs.add(body.source_ref);globalThis.__t35Commits.push(await response.clone().json());throw new TypeError('T35 authentic ACK delivery lost after COMMIT');}if(receipt)globalThis.__t35Receipts.push({path:value,status:response.status,body:await response.clone().json()});
        if((options?.method??'GET')==='GET'&&value===globalThis.__t35HoldPath&&response.status===404)globalThis.__t35ApiReads.markReviewDenial();
        return response;});if(receipt)globalThis.__t35ReceiptAttempts.push(value);if(receipt&&globalThis.__t35HoldRetained&&value===globalThis.__t35RetainedPath){globalThis.__t35OtherHeld++;return new Promise(resolve=>globalThis.__t35OtherRelease.push(()=>resolve(fetchActual())));}if(receipt&&globalThis.__t35HoldReceipt&&value===globalThis.__t35HoldPath){globalThis.__t35Held++;return new Promise(resolve=>globalThis.__t35Release.push(()=>resolve(fetchActual())));}return fetchActual();};})()`});
    await browser.command('Page.navigate',{url:f.origin+'/workbench/app/items/ticket/'+retained.ticket.id+'?detail=page'});await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");
    const show=async(selector:string)=>{
      assert.ok(browser);
      const find=`(document.querySelector('.detail-dialog .ds-detail-body-live')??document.querySelector('.detail-page'))?.querySelector(${JSON.stringify(selector)})`;
      await browser.evaluate(`(async()=>{globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));await document.fonts.ready;})()`);
      await browser.waitFor(`Boolean(${find})`);
      await browser.evaluate(`(()=>{const target=${find};for(let parent=target.parentElement;parent;parent=parent.parentElement){if(parent.matches('.workbench-disclosure')&&!parent.hasAttribute('data-expanded'))parent.querySelector(':scope > .disclosure__heading > button')?.click();}})()`);
      await waitForAnimationsSettled(browser);
      const oneVisible=`(()=>{const target=${find};if(!target)return false;
        target.scrollIntoView({block:'center',behavior:'instant'});
        const visible=node=>{const r=node.getBoundingClientRect();return node.checkVisibility({checkVisibilityCSS:true})&&r.width>0&&r.height>0&&r.top>=0&&r.left>=0&&r.bottom<=innerHeight&&r.right<=innerWidth;};
        const copies=[...document.querySelectorAll('[data-personal-read-ref]')].filter(node=>node.dataset.personalReadRef===target.dataset.personalReadRef);
        return visible(target)&&copies.every(node=>node===target||!visible(node));})()`;
      await browser.waitFor(oneVisible);
      await browser.evaluate(`(()=>{if(!(${oneVisible}))throw Error('T35_ONE_ORIGINAL_MATERIAL_COPY_MUST_BE_VISIBLE');
        globalThis.__t35Visible=true;document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));})()`);
    };
    const card=async(id:string,column:'pending'|'active')=>{
      await browser?.evaluate("globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'));document.querySelector('.sidebar a[data-tip=\"工作台\"]').click()");await browser?.waitFor("Boolean(document.querySelector('.tools button'))");
      await browser?.evaluate("[...document.querySelectorAll('.tools button')].find(button=>button.textContent.includes('刷新')).click()");
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"], .board-column.${column} [data-action="expand-column"]'))`);
      await browser?.evaluate("(()=>{for(const button of document.querySelectorAll('[data-action=\"expand-column\"]'))if(button.getAttribute('aria-expanded')==='false')button.click();})()");
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"]'))`);
      await browser?.waitFor(`Boolean(document.querySelector('.ticket-card[data-item-id="${id}"] .card-open'))`);await browser?.evaluate(`document.querySelector('.ticket-card[data-item-id="${id}"] .card-open').click()`);
    };
    await show('.activity-list .record-text[data-personal-read-ref]');await browser.waitFor('globalThis.__t35Commits.length===1');
    const retainedCommand=(await browser.evaluate('globalThis.__t35Posts') as {body:{client_command_id:string;source_ref:string;revision:string}}[])[0]?.body;assert.ok(retainedCommand);
    await card(admission.review.id,'pending');
    await browser.waitFor(`Boolean(document.querySelector('p[data-personal-read-ref="${ref}"]'))`);
    const reviewDrawer=`.ds-detail-body-live:has([data-review-id="${admission.review.id}"])`;
    await clickWorkbenchControl(browser,reviewDrawer+' button[data-step-action="review"][aria-expanded="false"]');
    await show(`p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35Commits.length===2');
    const revokedCommand=(await browser.evaluate('globalThis.__t35Posts') as {body:typeof retainedCommand}[]).find(row=>row.body.source_ref===ref)?.body;assert.ok(revokedCommand);
    const detail=await (await f.get(review)).json() as {row_version:string;material_basis:{current_hash:string}},csrf=(await (await f.get('/api/lifecycle/bootstrap')).json() as {csrf_token:string}).csrf_token,uuid=randomUUID();
    const resolved=await fetch(f.origin+review+'/resolve',{method:'POST',headers:{cookie:f.firstCookie,origin:f.origin,'content-type':'application/json','idempotency-key':uuid,'if-match':'"'+detail.row_version+'"','x-csrf-token':csrf},body:JSON.stringify({client_command_id:uuid,expected_row_version:detail.row_version,expected_material_basis:detail.material_basis.current_hash,resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'FAULT_CONFIRMED'})});assert.equal(resolved.status,200,await resolved.clone().text());
    const current=await (await f.get(review)).json() as {canonical_item:{kind:string;id:string}};assert.equal(current.canonical_item.kind,'ticket');
    await browser.evaluate(`globalThis.__t35HoldPath=${JSON.stringify('/api/workbench/items/review/'+admission.review.id+'/read-position/commands/'+revokedCommand.client_command_id)};globalThis.__t35RetainedPath=${JSON.stringify('/api/workbench/items/ticket/'+retained.ticket.id+'/read-position/commands/'+retainedCommand.client_command_id)};globalThis.__t35HoldRetained=true;globalThis.__t35HoldReceipt=true;globalThis.__t35Visible=false;document.dispatchEvent(new Event('visibilitychange'))`);await show(`p[data-personal-read-ref="${ref}"]`);await browser.waitFor('globalThis.__t35Held===1');
    await withSettledApiReads(browser,'downgrade',()=>
      createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['HANDLER'],resolverTeamIds:[]}));
    assert.equal((await f.get('/api/workbench/items/review/'+admission.review.id+'/read-position')).status,404);assert.equal((await f.get('/api/workbench/items/ticket/'+retained.ticket.id+'/read-position')).status,200);
    await browser.evaluate("globalThis.__t35HoldReceipt=false;for(const release of globalThis.__t35Release.splice(0))release()");await browser.waitFor('globalThis.__t35Receipts.some(response=>response.status===404)');await browser.waitFor("!document.querySelector('[data-review-materials]')");
    console.log('T35_REKEY_CURRENT_DENIAL '+JSON.stringify({current_review_receipt:404,other_assigned_item:200,revoked_command_id:revokedCommand.client_command_id}));
    await withSettledApiReads(browser,'regrant',()=>
      createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-0',displayName:'林舟',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']}));
    await card(current.canonical_item.id,'pending');await browser.waitFor(`Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref="${ref}"]'))`);await browser.waitFor("Boolean(document.querySelector('.workbench-select[data-field-label=\"选择复核项\"] select'))");
    await browser.evaluate("(()=>{const select=document.querySelector('.workbench-select[data-field-label=\"选择复核项\"] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'');select.dispatchEvent(new Event('change',{bubbles:true}));})()");await browser.waitFor("!document.querySelector('[data-review-materials]')");
    await show(`.activity-list .record-text[data-personal-read-ref="${ref}"]`);await browser.waitFor(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(ref)}).length===2`);
    const renewed=(await browser.evaluate('globalThis.__t35Posts') as {body:typeof revokedCommand}[]).filter(row=>row.body.source_ref===ref);assert.notEqual(renewed[1]?.body.client_command_id,revokedCommand.client_command_id);
    assert.equal(await browser.evaluate(`globalThis.__t35Receipts.some(response=>response.path.includes(${JSON.stringify('/ticket/'+current.canonical_item.id+'/')})&&response.body.client_command_id===${JSON.stringify(revokedCommand.client_command_id)})`),false,'revoked recovery metadata must not survive its moved key');
    await card(retained.ticket.id,'active');await browser.waitFor("Boolean(document.querySelector('.activity-list .record-text[data-personal-read-ref]'))");await show('.activity-list .record-text[data-personal-read-ref]');
    await browser.waitFor('globalThis.__t35OtherHeld===1');await browser.evaluate("globalThis.__t35HoldRetained=false;for(const release of globalThis.__t35OtherRelease.splice(0))release()");
    await browser.waitFor(`globalThis.__t35Receipts.some(response=>response.status===200&&response.body.client_command_id===${JSON.stringify(retainedCommand.client_command_id)}&&response.body.state==='COMMITTED')`);
    assert.equal(await browser.evaluate(`globalThis.__t35Posts.filter(row=>row.body.source_ref===${JSON.stringify(retainedCommand.source_ref)}).length`),1);
    await writeFile(join(directory,'exact-denial-other-recovery-1280.png'),Buffer.from(await browser.screenshot(),'base64'));console.log('T35_REKEY_EXACT_CLEANUP '+JSON.stringify({directory,moved_intent_cleared:true,other_original_uuid:true}));
  }catch(error){failure=error;try{if(browser){await writeFile(join(directory,'failure.png'),Buffer.from(await browser.screenshot(),'base64'));await writeFile(join(directory,'failure.json'),JSON.stringify(await browser.evaluate('({text:document.body.innerText,posts:globalThis.__t35Posts,commits:globalThis.__t35Commits,receipts:globalThis.__t35Receipts,held:globalThis.__t35Held,retained_held:globalThis.__t35OtherHeld,attempts:globalThis.__t35ReceiptAttempts,board_denials:globalThis.__t35ApiReads?.authorizationDenials})')));}}catch(diagnosticFailure){failure=new AggregateError([failure,diagnosticFailure],'BROWSER_FAILURE_DIAGNOSTICS');}}
  await closeBrowserTestResources([
    async()=>{await browser?.evaluate('globalThis.__t35ApiReads?.resume()');},
    async()=>{await browser?.evaluate('for(const release of [...(globalThis.__t35Release??[]),...(globalThis.__t35OtherRelease??[])])release()');},
    async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});},
  ],failure);
}));
