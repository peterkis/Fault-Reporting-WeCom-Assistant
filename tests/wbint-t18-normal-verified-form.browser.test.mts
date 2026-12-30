// NEXT_PUBLIC_PRODUCTION_UI_FIRST_NOT_BUILT_NOT_RUN.
// One tracer: actual compiled staff UI search -> explicit candidate choice -> real
// verified HTTP admission -> retained safe Review reader/UI -> Directory change.
// Frozen f83f original HTTP tests already passed; no production implementation is
// added here. Missing current combobox is a future actual UI RED, never static PASS.
// Later reader/decoder/snapshot assertions remain NOT_REACHED at the first failure.
import {test} from 'node:test';
import {sharedReporterFields} from '../app/server/src/manual-reporter-contacts.mjs';
import {createReporterPhoneDirectory} from '../app/server/src/workbench-reporter-phones.mjs';
import {createTicketReporterProfileWorker} from '../app/server/src/ticket-reporter-profiles.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {launchSystemBrowser,closeBrowserTestResources} from './helpers/p2-006-browser-harness.mjs';
import {chooseWorkbenchSelect,clickWorkbenchControl} from './helpers/heroui-workbench-controls.mjs';
import {hashP2016,transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {formatEpochMsToShanghaiLocal} from '../app/server/src/platform/time-contract.mjs';
import type {ManualReporterDirectoryOptions} from '../contracts/workbench_reporter_candidates_contracts.js';
type Browser=NonNullable<Awaited<ReturnType<typeof launchSystemBrowser>>>;
interface Fixture {origin:string;pool:PostgresPool;principals:{id:string}[];certificateSpki:string;browserCookies:{name:string;value:string;url:string}[]}
function isObject(value:unknown):value is Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function object(value:unknown):Record<string,unknown>{if(!isObject(value))assert.fail('object required');return value;}
function string(value:unknown):string{if(typeof value!=='string'||!value)assert.fail('nonempty string required');return value;}
const trace=`(()=>{
  if(globalThis.__t18NormalTraceInstalled)return;globalThis.__t18NormalTraceInstalled=true;globalThis.__t18NormalRequests=[];
  const original=globalThis.fetch;
  globalThis.fetch=async(input,options)=>{
    const url=new URL(input instanceof Request?input.url:String(input),location.href);
    const method=options?.method??(input instanceof Request?input.method:'GET');
    const row={path:url.pathname,query:url.search,method,status:null,body:null,result:null,idempotencyKey:null};
    if(method==='POST'&&url.pathname==='/api/workbench/reports'){
      row.body=options?.body?JSON.parse(options.body):null;
      row.idempotencyKey=new Headers(options?.headers).get('idempotency-key');
    }
    if(url.origin===location.origin&&url.pathname.startsWith('/api/'))globalThis.__t18NormalRequests.push(row);
    // Forward the actual request once; never synthesize/replace a response or mock the page.
    const response=await original(input,options);row.status=response.status;
    if(url.pathname==='/api/workbench/reports'||(method==='GET'&&url.pathname.startsWith('/api/manual-reviews/')&&url.pathname.slice('/api/manual-reviews/'.length).length===36)){
      try{row.result=await response.clone().json();}catch{}
    }
    return response;
  };
})()`;
async function image(browser:Browser,evidence:string,name:string){await writeFile(join(evidence,name),Buffer.from(await browser.screenshot(),'base64'));}

const application={sourceCorpScope:'wbint-t18-synthetic-corp',sourceAppScope:'wbint-t18-synthetic-app'};
const directoryScope='WBINT_T18_SYNTHETIC_DIRECTORY',mappingHash='c'.repeat(64),mappingProof='T18_SYNTHETIC_MAPPING_PROOF';
// Controlled isolated authority represents an explicit mapped canonical member;
// this HMAC follows the existing member-purpose convention and is not live proof.
const targetScope={scopeHash:createHmac('sha256','T18_ISOLATED_SCOPE_SECRET_NOT_A_LIVE_CREDENTIAL').update(JSON.stringify(['member',application.sourceCorpScope,application.sourceAppScope,'T18_SYNTHETIC_CANONICAL_MEMBER_A'])).digest('hex'),
  ...application,proofRef:mappingProof};
const stableObservation={scope:targetScope,mapping_config_hash:mappingHash,verification_method:'VERIFIED_DELEGATED_MAPPING',profile_source:'THIRD_PARTY_STAFF_DIRECTORY',
  directory_source_scope:directoryScope,directory_snapshot_version:'T18_SYNTHETIC_DIRECTORY_V1',profile_at_report:{display_name:'合成成员甲',departments:['合成门诊']},
  binding_proof_ref:'T18_SYNTHETIC_BINDING_PROOF',account_status:'ACTIVE',binding_state:'VERIFIED',proof_kind:'SYNTHETIC',
  reachability:{status:'REACHABLE',target_scope_hash:targetScope.scopeHash}};
const candidate={candidate_ref:'t18_synthetic_allowed_candidate_01',candidate_version:hashP2016({candidate_ref:'t18_synthetic_allowed_candidate_01',...stableObservation}),
  display_name:'合成成员甲',departments:['合成门诊'],profile_source:'THIRD_PARTY_STAFF_DIRECTORY',binding_verified:true,message_reachability:'REACHABLE'};
test('the actual production form explicitly selects an authorized reporter and admits one verified Review whose safe original profile remains visible after Directory changes',{timeout:240000},async()=>{
  // The grants/runner supply D-only TEMP/TMP/cache. Refuse evidence creation elsewhere.
  if(process.platform==='win32')assert.match(resolve(tmpdir()),/^D:[\\/]/iu,'browser profile and evidence must stay on D');
  const evidence=await mkdtemp(join(tmpdir(),'wbint-t18-normal-production-ui-'));
  let authorizedPrincipalId:string|null=null,verifyCalls=0,searchCalls=0;
  let profile={display_name:'合成成员甲',departments:['合成门诊']};
  let directoryVersion='T18_SYNTHETIC_DIRECTORY_V1';
  const directory:ManualReporterDirectoryOptions={
    application,
    directorySourceScope:directoryScope,
    verificationAuthority:{mappingConfigHash:mappingHash,mappingProofRef:mappingProof,proofKind:'SYNTHETIC',validationProfile:'ISOLATED_TEST'},
    port:{
      async searchAuthorizedCandidates(input){
        searchCalls++;assert.equal(input.query,'合成');
        assert.equal(input.principal_id,authorizedPrincipalId);
        assert.deepEqual(input.application,directory.application);
        assert.equal(input.directory_source_scope,directory.directorySourceScope);
        input.signal.throwIfAborted();
        return {schema_version:1,candidates:[candidate],next_cursor:null,manual_fallback_available:true};
      },
      async verifyAuthorizedCandidate(input){
        verifyCalls++;
        assert.ok(authorizedPrincipalId);assert.equal(input.principal_id,authorizedPrincipalId);
        assert.deepEqual(input.application,directory.application);
        assert.equal(input.directory_source_scope,directory.directorySourceScope);
        assert.deepEqual(input.selection,{verification:'VERIFIED_SELECTION',candidate_ref:candidate.candidate_ref,candidate_version:candidate.candidate_version});
        assert.equal(input.purpose,'ADMISSION');assert.equal(input.committed_target_scope,null);
        input.signal.throwIfAborted();
        // Only a controlled synthetic authority supplies the identity/proof. No browser name,
        // phone, directory ID or raw WeCom ID is used to manufacture a binding.
        const epoch=String(Date.now()),local=formatEpochMsToShanghaiLocal(epoch),until=String(BigInt(epoch)+300_000n);
        return {schema_version:1,purpose:'ADMISSION',selection:input.selection,application:directory.application,directory_source_scope:directory.directorySourceScope,
          actor_principal_id:authorizedPrincipalId,object_access:'ALLOWED',authorized_at:local,authorized_at_epoch_ms:epoch,
          valid_until:formatEpochMsToShanghaiLocal(until),valid_until_epoch_ms:until,
          proof:{source:'VERIFIED_DIRECTORY_SELECTION',...stableObservation,directory_snapshot_version:directoryVersion,profile_at_report:profile,
            reachability:{...stableObservation.reachability,checked_at:local,checked_at_epoch_ms:epoch,proof_ref:'T18_SYNTHETIC_REACHABILITY_PROOF'},
            verified_at:local,verified_at_epoch_ms:epoch,actor_principal_id:authorizedPrincipalId}};
      },
    },
  };
  await withWeb01Fixture(async({origin,pool,principals,certificateSpki,browserCookies}:Fixture)=>{
    // Fixture-only forward migration after the shared fixture's original 045.
    // Read the compiled resource and retain existing migration ledger conventions.
    const migrationId='051_workbench_verified_manual_report_candidate_ref_check';
    const migrationSql=await readFile(new URL('../database/migrations/'+migrationId+'.sql',import.meta.url),'utf8');
    const migrationBody=/^\s*BEGIN;\s*([\s\S]*?)\s*COMMIT;\s*$/u.exec(migrationSql)?.[1];
    if(!migrationBody)throw new Error('T18_051_MIGRATION_BODY_INVALID');
    const checksum=createHash('sha256').update(migrationSql).digest('hex');
    await transactionP2016(pool,async tx=>{
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('VERIFIED_MANUAL_REPORTS_MIGRATION'))");
      if((await tx.query("SELECT 1 FROM platform.schema_migration WHERE migration_id='045_workbench_verified_manual_reports'")).rowCount!==1)throw new Error('T18_051_PREREQUISITE_MISSING');
      const old=(await tx.query<{checksum_sha256:string}>('SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1',[migrationId])).rows[0];
      if(old){if(old.checksum_sha256!==checksum)throw new Error('T18_051_CHECKSUM_CONFLICT');return;}
      await tx.query(migrationBody);
      await tx.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) INSERT INTO platform.schema_migration(migration_id,checksum_sha256,applied_at,applied_epoch_ms) SELECT $1,$2,platform.local_from_epoch_ms(epoch),epoch FROM stamp`,[migrationId,checksum]);
    });
    const principal=principals[0];assert.ok(principal);authorizedPrincipalId=principal.id;
    let browser:Browser|undefined,error:unknown,stage='FIXTURE_READY';
    try{
      browser=await launchSystemBrowser({url:origin+'/workbench/app/',width:900,height:900,cookies:browserCookies,certificateSpki});assert.ok(browser);
      await browser.waitFor("Boolean(document.querySelector('.ticket-card'))&&document.querySelector('[data-realtime-status]')?.dataset.realtimeStatus==='live'");
      const inventory:unknown=JSON.parse(await readFile(new URL('../web/admin-workbench/asset-inventory.json',import.meta.url),'utf8'));
      assert.ok(Array.isArray(inventory)&&inventory.every(item=>typeof item==='string'));
      const scripts:unknown=await browser.evaluate("[...document.scripts].filter(item=>item.src).map(item=>new URL(item.src).pathname)");
      assert.ok(Array.isArray(scripts)&&scripts.some(item=>typeof item==='string'&&item.startsWith('/workbench/app/assets/')&&item.endsWith('.js')&&inventory.includes(item.slice('/workbench/app/'.length))),'actual production page must load this compiled asset inventory');
      stage='COMPILED_BUNDLE_LOADED';
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-action=new-report]'))"),true,'actual current-authorized entry');
      await browser.command('Page.enable');await browser.command('Page.addScriptToEvaluateOnNewDocument',{source:trace});await browser.evaluate(trace);
      await browser.evaluate("document.querySelector('[data-action=new-report]').click()");
      await browser.waitFor("Boolean(document.querySelector('[data-manual-report-form]'))");await image(browser,evidence,'01-actual-form.png');stage='ACTUAL_FORM_VISIBLE';
      const positions="['报修人姓名','联系方式','报修人科室','故障位置','故障描述'].map(label=>document.querySelector('[aria-label='+label+']').getBoundingClientRect().top)";
      const initialPositions=await browser.evaluate(positions);
      await clickWorkbenchControl(browser,'[data-action=manual-reporter-fallback]');
      await browser.waitFor("document.activeElement?.ariaLabel==='报修人姓名'&&!document.activeElement.hasAttribute('role')");
      assert.deepEqual(await browser.evaluate(positions),initialPositions);
      await clickWorkbenchControl(browser,'[data-action=manual-reporter-directory]');
      await browser.waitFor("document.activeElement?.getAttribute('role')==='combobox'");
      assert.deepEqual(await browser.evaluate(positions),initialPositions);
      // This is a staged accessible control contract, not a claim about frozen f83f markup.
      // Missing actual role/controls is only a real UI RED after this case is registered/run.
      assert.equal(await browser.evaluate("Boolean(document.querySelector('[aria-label=\"报修人姓名\"][role=combobox]'))"),true,'reporter search must expose a real explicit-selection combobox');
      await browser.evaluate("(()=>{const input=document.querySelector('[aria-label=\"报修人姓名\"][role=combobox]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'合成');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await browser.waitFor("globalThis.__t18NormalRequests.some(row=>row.method==='GET'&&row.path==='/api/workbench/reporter-candidates'&&row.status===200)&&[...document.querySelectorAll('[role=option]')].some(row=>row.textContent.includes('合成成员甲')&&row.textContent.includes('合成门诊'))");
      assert.ok(searchCalls>=1,'configured Directory public Port sees real authenticated current principal');stage='AUTHORIZED_CANDIDATE_VISIBLE';
      assert.equal(await browser.evaluate("globalThis.__t18NormalRequests.filter(row=>row.method==='POST'&&row.path==='/api/workbench/reports').length"),0,'search cannot silently admit or choose a reporter');
      const nameField='document.querySelector("[aria-label=报修人姓名]")';
      const keyboard=browser;
      const key=async(key:string,code:number)=>{
        for(const type of ['keyDown','keyUp'])await keyboard.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code});
      };
      await keyboard.evaluate(nameField+'.focus()');
      await key('Enter',13);
      assert.equal(await keyboard.evaluate('Boolean(document.querySelector("[data-selected-reporter],[aria-invalid=true]"))'),false);
      await key('ArrowDown',40);
      for(const type of ['keyDown','keyUp'])await keyboard.command('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});
      assert.equal(await keyboard.evaluate('Boolean(document.querySelector("[data-selected-reporter],[aria-invalid=true]"))'),false);
      await keyboard.evaluate(nameField+'.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true,data:"ni"}))');
      await key('Enter',13);
      await key('Escape',27);
      await keyboard.evaluate(nameField+'.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"你"}))');
      await keyboard.evaluate('new Promise(resolve=>setTimeout(resolve,60))');
      await keyboard.waitFor(`document.getElementById(${nameField}.getAttribute('aria-activedescendant'))?.innerText.includes('合成成员甲')`);
      assert.equal(await keyboard.evaluate('Boolean(document.querySelector("[data-selected-reporter]"))'),false);
      await key('Escape',27);
      await keyboard.waitFor(nameField+'.getAttribute("aria-expanded")==="false"');
      await key('ArrowDown',40);
      await key('Tab',9);
      await keyboard.waitFor('document.activeElement.ariaLabel==="联系方式"');
      assert.equal(await keyboard.evaluate('Boolean(document.querySelector("[data-selected-reporter]"))'),false);
      // Once the other required fields are valid, a repeated Enter could
      // otherwise submit the report as soon as selection removes the list.
      for(const [label,text] of [['故障描述','合成现场代录：打印机情况不明'],['故障位置','合成门诊']] as const){
        await keyboard.evaluate(`document.querySelector('[aria-label="${label}"]').focus()`);
        await keyboard.command('Input.insertText',{text});
      }
      await keyboard.evaluate(nameField+'.focus()');
      await key('ArrowDown',40);
      const enter={key:'Enter',code:'Enter',windowsVirtualKeyCode:13};
      await keyboard.command('Input.dispatchKeyEvent',{...enter,type:'keyDown',text:'\r'});
      await keyboard.waitFor('Boolean(document.querySelector("[data-selected-reporter]"))');
      assert.equal(await keyboard.evaluate('document.activeElement==='+nameField),true);
      await keyboard.evaluate('window.__uxSubmits=0;document.querySelector("[data-manual-report-form]").addEventListener("submit",()=>window.__uxSubmits++,{capture:true})');
      await keyboard.command('Input.dispatchKeyEvent',{...enter,type:'keyDown',autoRepeat:true,text:'\r'});
      await keyboard.command('Input.dispatchKeyEvent',{...enter,type:'keyUp'});
      assert.equal(await keyboard.evaluate('window.__uxSubmits'),0,'holding Enter selects only');
      assert.equal(await keyboard.evaluate("globalThis.__t18NormalRequests.filter(row=>row.method==='POST').length"),0);
      await keyboard.evaluate('document.querySelector("[aria-label=故障位置]").select()');
      await key('Backspace',8);
      await keyboard.waitFor('document.querySelector("[aria-label=故障位置]").value===""');
      // Edit the search again, then retain the original mouse selection and admission proof.
      await keyboard.evaluate(`(()=>{const input=${nameField};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'合成');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await keyboard.waitFor("Boolean(document.querySelector('#reporter-candidates [role=option]'))");
      await browser.evaluate("(()=>{const rows=[...document.querySelectorAll('[role=option]')].filter(row=>row.textContent.includes('合成成员甲')&&row.textContent.includes('合成门诊'));if(rows.length!==1)throw Error('EXPECTED_ONE_AUTHORIZED_OPTION');rows[0].click();})()");
      await chooseWorkbenchSelect(browser,'[data-field-label="报修来源"]','ON_SITE');
      await browser.evaluate("(()=>{const description=document.querySelector('[aria-label=\"故障描述\"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(description,'合成现场代录：打印机情况不明');description.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await clickWorkbenchControl(browser,'[data-slot=checkbox][aria-label="位置暂不清楚"],[data-slot=checkbox]:has([aria-label="位置暂不清楚"])');
      const sensitive=[targetScope.scopeHash,mappingHash,mappingProof,'T18_SYNTHETIC_BINDING_PROOF','T18_SYNTHETIC_REACHABILITY_PROOF','T18_SYNTHETIC_CANONICAL_MEMBER_A'];
      for(const value of sensitive)assert.equal(await browser.evaluate(`document.documentElement.outerHTML.includes(${JSON.stringify(value)})`),false,'private server authority never enters the page');
      await browser.waitFor("document.querySelector('[data-action=submit-manual-report]')?.disabled===false");await image(browser,evidence,'02-explicit-selected-report.png');stage='EXPLICIT_SELECTION_READY';
      await browser.evaluate("document.querySelector('[data-action=submit-manual-report]').click()");
      await browser.waitFor("globalThis.__t18NormalRequests.some(row=>row.method==='POST'&&row.path==='/api/workbench/reports'&&row.status!==null&&row.result!==null)");
      const posts=await browser.evaluate("globalThis.__t18NormalRequests.filter(row=>row.method==='POST'&&row.path==='/api/workbench/reports')");assert.ok(Array.isArray(posts));assert.equal(posts.length,1);
      const post=object(posts[0]),body=object(post.body),commandId=string(body.client_command_id),admission=object(post.result);
      stage='POST_RETURNED';assert.equal(post.status,202);assert.equal(post.idempotencyKey,commandId);assert.match(commandId,/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu);
      assert.deepEqual(Object.keys(body).sort(),['schema_version','client_command_id','source','description','location','reporter'].sort());
      assert.equal(body.schema_version,1);assert.equal(body.source,'ON_SITE');assert.equal(body.description,'合成现场代录：打印机情况不明');assert.deepEqual(body.location,{text:null,unknown:true});
      assert.deepEqual(body.reporter,{verification:'VERIFIED_SELECTION',candidate_ref:candidate.candidate_ref,candidate_version:candidate.candidate_version});
      assert.equal(admission.client_command_id,commandId);assert.equal(admission.ok,true);assert.equal(admission.reporter_verification,'VERIFIED');
      assert.equal(admission.notification_eligibility,'ELIGIBLE');assert.equal(admission.manual_contact_required,false);assert.equal(admission.external_notification,false);assert.equal(admission.replayed,false);
      assert.equal(admission.result_code,'NEEDS_DESCRIPTION');assert.equal(admission.ticket,null);
      assert.deepEqual(Object.keys(admission).sort(),['ok','client_command_id','intake_id','intake_no','source','reporter_verification','manual_contact_required','notification_eligibility','external_notification','result_code','ticket','review','replayed'].sort());
      const review=object(admission.review),reviewId=string(review.id);assert.equal(review.status,'PENDING');assert.equal(verifyCalls,1);
      await browser.waitFor("document.querySelector('[data-manual-report-result]')?.innerText.includes('已登记')");
      const presented=await browser.evaluate("[...document.querySelectorAll('[data-manual-report-result],[data-toast-source=manual-report]')].map(e=>e.textContent).join(' ')");
      assert.doesNotMatch(String(presented),/已受理|已接单|已开始|已送达|已通知/u,'pending review must not be described as accepted or delivered');
      assert.equal(await browser.evaluate("document.querySelector('[data-manual-report-result]').textContent.includes('请继续人工复核')"),true,'visible receipt must name the real admitted object');
      assert.equal(await browser.evaluate("document.querySelector('[data-action=open-admitted-report]')?.getAttribute('href')"),'/workbench/app/items/review/'+reviewId,'the direct next-step link names the actual admitted Review');
      assert.equal(await browser.evaluate("/已通知|已送达/.test(document.querySelector('[data-manual-report-result]').textContent)"),false,'qualification cannot promise message delivery');
      await browser.evaluate("document.querySelector('[data-action=return-workbench]').click()");
      // Card 10 keeps the oldest loaded items first; reveal the new Review in the folded group.
      await clickWorkbenchControl(browser,'.board-column.pending [data-action=expand-column]');
      await browser.waitFor(`Boolean(document.querySelector('[data-item-id="${reviewId}"] .card-open'))`);
      await browser.evaluate(`document.querySelector('[data-item-id="${reviewId}"] .card-open').click()`);
      await browser.waitFor(`globalThis.__t18NormalRequests.some(row=>row.method==='GET'&&row.path==='/api/manual-reviews/${reviewId}'&&row.status!==null&&row.result!==null)`);
      const attemptedReads:unknown=await browser.evaluate(`globalThis.__t18NormalRequests.filter(row=>row.method==='GET'&&row.path==='/api/manual-reviews/${reviewId}'&&row.status!==null&&row.result!==null)`);
      assert.ok(Array.isArray(attemptedReads)&&attemptedReads.length>0);stage='ACTUAL_REVIEW_READ_RETURNED';
      assert.equal(object(attemptedReads[attemptedReads.length-1]).status,200,'existing public Review reader must return this real admission retained material');
      await browser.waitFor("Boolean(document.querySelector('[data-review-manual-report]'))");
      const expected={source_kind:'MANUAL_REPORT',source:'ON_SITE',description:'合成现场代录：打印机情况不明',location:{text:null,unknown:true},
        reporter:{verification:'VERIFIED',name:'合成成员甲',departments:['合成门诊']},identity_source:'VERIFIED_DIRECTORY_SELECTION',actor_principal_id:principal.id,
        manual_contact_required:false,external_notification:false,notification_eligibility:'ELIGIBLE'};
      const reads=await browser.evaluate(`globalThis.__t18NormalRequests.filter(row=>row.method==='GET'&&row.path==='/api/manual-reviews/${reviewId}'&&row.status===200&&row.result!==null)`);assert.ok(Array.isArray(reads));assert.ok(reads.length>=1);
      const detail=object(object(reads[reads.length-1]).result);assert.deepEqual(detail.manual_report,expected);assert.deepEqual(detail.canonical_item,{kind:'review',id:reviewId});
      const text=string(await browser.evaluate("document.querySelector('[data-review-manual-report]').textContent"));
      assert.ok(text.includes('现场代录'));assert.ok(text.includes('合成成员甲'));assert.ok(text.includes('合成门诊'));assert.ok(text.includes('代录人：林舟'));
      assert.equal(text.includes('身份未核实'),false);assert.equal(text.includes('联系方式'),false,'verified public profile must not display contact fields');
      for(const value of sensitive)assert.equal(await browser.evaluate(`document.documentElement.outerHTML.includes(${JSON.stringify(value)})`),false);
      await image(browser,evidence,'03-real-retained-verified-review.png');stage='RETAINED_PROFILE_VISIBLE';
      // Refresh only the current object's actual reader. No new admission or Directory snapshot write.
      profile={display_name:'目录后来更名',departments:['目录后来调岗']};directoryVersion='T18_SYNTHETIC_DIRECTORY_V2';
      const previousDocument=await browser.evaluate('performance.timeOrigin');assert.equal(typeof previousDocument,'number');
      await browser.command('Page.reload');
      await browser.waitFor(`performance.timeOrigin!==${JSON.stringify(previousDocument)}&&globalThis.__t18NormalRequests?.some(row=>row.method==='GET'&&row.path==='/api/manual-reviews/${reviewId}'&&row.status===200&&row.result!==null)&&document.querySelector('[data-review-manual-report]')?.textContent.includes('合成成员甲')&&document.querySelector('[data-review-manual-report]')?.textContent.includes('合成门诊')`);
      const refreshedReads:unknown=await browser.evaluate(`globalThis.__t18NormalRequests.filter(row=>row.method==='GET'&&row.path==='/api/manual-reviews/${reviewId}'&&row.status===200&&row.result!==null)`);
      assert.ok(Array.isArray(refreshedReads)&&refreshedReads.length>0,'reload must read the same real Review through current HTTP');
      assert.deepEqual(object(object(refreshedReads[refreshedReads.length-1]).result).manual_report,expected);stage='DIRECTORY_CHANGED_CURRENT_READ';
      const retained=string(await browser.evaluate("document.querySelector('[data-review-manual-report]').textContent"));assert.equal(retained.includes('目录后来'),false);assert.equal(verifyCalls,1);
      await image(browser,evidence,'04-directory-changed-original-profile.png');
      assert.equal(await browser.evaluate("globalThis.__t18NormalRequests.some(row=>row.method==='POST'&&row.path==='/api/workbench/reports')"),false,'reload must not submit a new report');
      assert.equal(await browser.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"),true);
      console.log('T18_NORMAL_UI_EVIDENCE '+JSON.stringify({evidence,stage,source:'ON_SITE',reporter_verification:'VERIFIED',external_notification:false}));
    }catch(failure){
      error=failure;
      if(browser){try{await image(browser,evidence,'failure-actual-ui.png');
        const pixels=await readFile(join(evidence,'failure-actual-ui.png')),receiptDirectory=join(tmpdir(),'ss010-ui-'+randomUUID());await mkdir(receiptDirectory);const file=join(receiptDirectory,randomUUID()+'.png');await writeFile(file,pixels);
        console.log('SS010_BROWSER '+JSON.stringify({screenshots:[{file,width:pixels.readUInt32BE(16),height:pixels.readUInt32BE(20),sha256:createHash('sha256').update(pixels).digest('hex')}]}));
        console.log('T18_NORMAL_UI_DIAGNOSTIC '+JSON.stringify({evidence,stage,state:await browser.evaluate("({path:location.pathname,form:Boolean(document.querySelector('[data-manual-report-form]')),selector:Boolean(document.querySelector('[aria-label=\"报修人姓名\"][role=combobox]')),requests:(globalThis.__t18NormalRequests??[]).map(row=>({path:row.path,method:row.method,status:row.status}))})")}));}catch{console.log('T18_NORMAL_UI_DIAGNOSTIC_UNAVAILABLE '+JSON.stringify({evidence,stage}));}}
    }
    await closeBrowserTestResources([async()=>{await browser?.close();if(browser)assert.deepEqual(browser.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});}],error);
  },{workbenchManualReportsEnabled:true,workbenchReporterCandidatesEnabled:true,manualReporterDirectory:directory,workbenchDraftRecoveryEnabled:true,
    workbenchManualReviewEnabled:true,workbenchRealtimeEnabled:true,realWorkbenchAuthentication:true});
});

// Simulate only the read-only directory boundary; the workbench, actor, form,
// IME and focus behavior run in the real browser against the authorized App.
test('MRD-27 grouped reporter lookup previews IME input and commits only explicit choices',async()=>{
  await withWeb01Fixture(async({origin,browserCookies,certificateSpki}:Fixture)=>{
    const b=await launchSystemBrowser({url:origin+'/api/lifecycle/bootstrap',width:900,height:650,cookies:browserCookies,certificateSpki});assert.ok(b);
    const evidence=await mkdtemp(join(tmpdir(),'mrd27-'));
    let failure:unknown,step='start';
    const name='document.querySelector("[data-manual-reporter-name]")';
    const options='[...document.querySelectorAll(".reporter-suggestions [role=option]")]';
    const insert=async(text:string)=>{
      await b.evaluate(name+'.focus();'+name+'.select()');
      await b.command('Input.insertText',{text});
    };
    const key=async(key:string,code:number,repeat=false)=>{
      for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code,autoRepeat:repeat&&type==='keyDown'});
    };
    const ime=async(text:string)=>b.command('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
    const settle=async()=>b.evaluate('new Promise(resolve=>setTimeout(resolve,180))');
    try{
      await b.command('Page.enable');
      await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
        const original=window.fetch,ref=n=>String(n).padStart(43,'a');
        window.terms=[];window.admissions=0;
        window.fetch=async(path,init)=>{
          if(path==='/api/workbench/reports/capabilities'){
            const response=await original(path,init);
            if(!response.ok)return response;
            return Response.json({...await response.json(),reporter_directory_suggestions_enabled:true});
          }
          if(String(path).startsWith('/api/workbench/reports')&&init?.method==='POST')window.admissions++;
          if(path!=='/api/workbench/reporter-directory/suggestions')return original(path,init);
          const body=JSON.parse(init.body);
          if(init.method!=='POST'||!init.headers['x-csrf-token']||init.cache!=='no-store'||body.limit!==10)throw Error('invalid lookup');
          const {q,cursor}=body;window.terms.push(q);
          const person=(i,name,sex,ambiguous=false)=>({person_ref:ref(20+i),relationship_ref:ref(30+i),display_name:name,ambiguous,...(sex?{sex}:{})});
          const group=(i,department_name,...people)=>({department_ref:ref(i),department_name,people});
          const groups=cursor==='second'?[group(3,'内科',person(1,'张明'))]:
            q==='王'?[group(4,'儿科',person(1,'王平',null,true),person(2,'王平',null,true))]:
            q==='长'?Array.from({length:10},(_,i)=>group(i,'科室'+i,person(i,'长姓名'+i))):
            [group(1,'门诊',person(1,'张明','MALE')),group(2,'心内科',person(2,'赵敏','FEMALE'))];
          if(q==='迟')await new Promise(resolve=>window.releaseLate=resolve);
          const reply={schema_version:1,state:'READY',directory_version:ref(99),last_success_at:'2026-12-29 12:00:00',
            groups,next_cursor:!cursor&&q==='zm'?'second':null,...(q==='zm'?{stale:true}:{})};
          return Response.json(reply);
        };
      })()`});
      await b.command('Page.navigate',{url:origin+'/workbench/app/'});
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&document.activeElement==='+name);
      const top=()=>b.evaluate(name+'.getBoundingClientRect().top');
      const fieldTop=await top();
      assert.equal(await b.evaluate('document.querySelector("[aria-label=联系方式]").getBoundingClientRect().top'),fieldTop);
      step='preedit';
      await ime('z');await settle();assert.deepEqual(await b.evaluate('terms'),[]);
      await ime('zm');await b.waitFor(options+'.length===2');
      assert.equal(await b.evaluate("document.querySelector('.reporter-suggestions').innerText.includes('2026-12-29 12:00:00')"),true);
      await settle();await image(b,evidence,'preedit.png');
      await key('ArrowDown',40);await key('Enter',13);
      assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      await ime('z');await b.waitFor(options+'.length===0');
      await b.command('Input.insertText',{text:'张'});
      await b.waitFor('terms.includes("张")&&'+options+'.length===2');
      await settle();
      assert.deepEqual(await b.evaluate("terms.filter(t=>t==='张')"),['张']);
      assert.equal(await b.evaluate("document.querySelector('.reporter-suggestions').innerText.includes('2026-12-29')"),false);
      step='late';
      await insert('迟');await b.waitFor('!!window.releaseLate&&'+options+'.length===0');
      await insert('王');await b.waitFor(options+'.length===2&&'+options+'.every(el=>el.ariaDisabled==="true")');
      await b.evaluate('window.releaseLate()');await settle();
      assert.equal(await b.evaluate(options+'.every(el=>el.innerText.includes("王平"))'),true);
      await key('Enter',13);assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      await image(b,evidence,'ambiguous.png');
      step='next';
      await insert('zm');await b.waitFor(options+'.some(el=>el.innerText.includes("张明"))');
      await b.waitFor("document.querySelectorAll('.reporter-suggestions [role=group]').length===2");
      assert.equal(await b.evaluate("document.querySelectorAll('.reporter-suggestions .ds-gender-icon').length"),2);
      await settle();await image(b,evidence,'grouped.png');
      await key('PageDown',34);await b.waitFor(options+'.length===1&&document.querySelector(".reporter-suggestions").innerText.includes("内科")');
      step='restart page sequence';
      const count=await b.evaluate("terms.length");
      await insert('zm');await settle();
      assert.equal(await b.evaluate('terms.length'),count,'the same term must not restart a deep page');
      await b.evaluate(name+'.focus();'+name+'.select()');
      await key('Backspace',8);await b.waitFor(name+'.value===""&&'+options+'.length===0');
      assert.equal(await b.evaluate('terms.length'),count,'clearing does not search');
      await insert('zm');await b.waitFor(options+'.length===2');
      assert.equal(await b.evaluate("terms.length"),Number(count)+1,'re-entry starts the first page once');
      await key('PageDown',34);await b.waitFor(options+'.length===1');
      await key('Escape',27);await b.waitFor(options+'.length===0');
      step='keyboard';
      await insert('长');await b.waitFor(options+'.length===10');
      for(let n=0;n<10;n++)await key('ArrowDown',40);
      await b.waitFor(`(()=>{const option=document.getElementById(${name}.getAttribute('aria-activedescendant'));
        if(!option?.innerText.includes('长姓名9'))return false;
        const r=option.getBoundingClientRect();return option.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()`);
      await key('Tab',9);await b.waitFor('document.activeElement.ariaLabel==="联系方式"&&'+options+'.length===0');
      assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      step='select';
      await insert('心内／病区 z敏');await b.waitFor('terms.includes("心内/病区 z敏")&&'+options+'.length===2');
      await insert('心内 z敏');await b.waitFor('terms.includes("心内 z敏")&&'+options+'.length===2');
      await key('ArrowDown',40);await key('Enter',13,true);
      assert.equal(await b.evaluate('!!document.querySelector("[data-picked-reporter]")'),false);
      await key('Enter',13);await b.waitFor('document.querySelector("[data-picked-reporter]")?.innerText.includes("张明")');
      await b.evaluate('document.querySelector("[aria-label=联系方式]").focus()');
      assert.equal(await b.evaluate(name+'.value'),'张明');
      await clickWorkbenchControl(b,'[data-action=manual-reporter-fallback]');
      await b.waitFor(name+'?.getAttribute("role")!=="combobox"&&document.activeElement==='+name);
      assert.equal(await top(),fieldTop);
      step='pointer';
      await clickWorkbenchControl(b,'[data-action=manual-reporter-directory]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&document.activeElement==='+name);
      await insert('赵');await b.waitFor(options+'.length===2');
      await clickWorkbenchControl(b,'.reporter-suggestions [role=option][data-relationship$="32"]');
      await b.waitFor('document.querySelector("[data-picked-reporter]")?.innerText.includes("赵敏")');
      assert.equal(await b.evaluate('admissions'),0);
      console.log('MRD27 screenshots',evidence);
    }catch(error){
      failure=error;await image(b,evidence,'failed.png');
      console.log('MRD27',step,evidence,await b.evaluate('({terms:window.terms,active:document.activeElement.ariaLabel,options:'+options+'.length,expanded:'+name+'?.ariaExpanded})'));
    }
    await closeBrowserTestResources([()=>b.close()],failure);
  },{workbenchManualReportsEnabled:true,realWorkbenchAuthentication:true});
});

test('MRD-28 selected relationship fills editable contact fields and fences delayed details',async()=>{
  await withT43Fixture(async f=>{
    const spec=f.directory;assert.ok(spec);
    const person=spec.people[0];assert.ok(person);
    const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1080,height:760,cookies:f.browserCookies,certificateSpki:f.certificateSpki});
    assert.ok(b);
    const evidence=await mkdtemp(join(tmpdir(),'mrd28-'));
    const field=(label:string)=>'document.querySelector("[aria-label='+label+']")';
    const name='document.querySelector("[data-manual-reporter-name]")';
    const status=(state:string)=>'!!document.querySelector("[data-reporter-state='+state+']")';
    const focus=(label:string)=>'document.activeElement.ariaLabel==='+JSON.stringify(label);
    const fill=async(label:string,text:string)=>{
      const node=label==='报修人姓名'?name:field(label);
      await b.evaluate(node+'.focus();'+node+'.select()');
      await b.command('Input.insertText',{text});
    };
    const choose=async(q:string,department='心内科')=>{
      await fill('报修人姓名',q);
      const index='[...document.querySelectorAll(".reporter-suggestions [role=group]")].findIndex(g=>g.innerText.includes('+JSON.stringify(department)+'))';
      await b.waitFor(index+'>=0');
      const point=object(await b.evaluate(`(()=>{
        const group=document.querySelectorAll('.reporter-suggestions [role=group]')[${index}];
        const row=group.querySelector('[role=option]');const r=row.getBoundingClientRect();
        return {x:r.left+r.width/2,y:r.top+r.height/2}
      })()`));
      await b.command('Input.dispatchMouseEvent',{type:'mouseMoved',x:Number(point.x),y:Number(point.y)});
      for(const type of ['mousePressed','mouseReleased'])await b.command('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:Number(point.x),y:Number(point.y)});
    };
    const hold=async()=>{
      await b.evaluate("window.holdNext=true;window.releaseDetails=null;window.lateArrived=false");
      await choose('zm');
      await b.waitFor("!!window.releaseDetails&&"+status('reading'));
      assert.equal(await b.evaluate(field('报修人科室')+'.value'),'心内科');
    };
    const release=async()=>{
      await b.evaluate('window.releaseDetails()');
      await b.waitFor('window.lateArrived');
      await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    };
    const contact=field('联系方式')+'.value';
    let step='open',failure:unknown;
    try{
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await b.evaluate(`(()=>{
        window.sentReports=0;const original=fetch;
        window.fetch=async(path,init)=>{
          if(String(path).startsWith('/api/workbench/reports')&&init?.method==='POST')window.sentReports++;
          const response=await original(path,init);
          if(window.holdNext&&path==='/api/workbench/reporter-directory/selection'){
            window.holdNext=false;
            const held=new Response(await response.arrayBuffer(),{status:response.status,headers:response.headers});
            await new Promise(resolve=>{window.releaseDetails=resolve});
            window.lateArrived=true;return held;
          }
          return response;
        };
      })()`);
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&document.activeElement==='+name);
      step='first';
      await choose('zm','门诊部');
      await b.waitFor(status('verified')+'&&'+focus('故障位置'));
      assert.equal(await b.evaluate(field('报修人科室')+'.value'),'门诊部');
      assert.equal(await b.evaluate(contact+'==='+JSON.stringify(person.phone)),true);
      assert.equal(await b.evaluate('document.querySelector("[data-picked-reporter] svg").dataset.gender'),'FEMALE');
      await fill('故障位置','合成楼层');await fill('故障描述','打印机卡纸');
      step='rename';
      await fill('报修人姓名','l');
      assert.equal(await b.evaluate('!document.querySelector("[data-picked-reporter]")&&!'+contact+'&&!'+field('报修人科室')+'.value'),true);
      step='missing';
      await choose('lh');
      await b.waitFor(status('verified')+'&&'+focus('联系方式'));
      assert.equal(await b.evaluate(contact),'');
      assert.equal(await b.evaluate('document.querySelector("[data-picked-reporter] svg").dataset.gender'),'MALE');
      assert.equal(await b.evaluate(`(()=>{
        const icon=document.querySelector('.manual-picked-name svg'),label=icon.parentElement;
        return label.getBoundingClientRect().height<24&&icon.getBoundingClientRect().width>0;
      })()`),true);
      await image(b,evidence,'contact-needed.png');
      step='description-unreachable';
      const resolver=spec.options.selection?.notifications.targetResolver;assert.ok(resolver);
      const original=resolver.resolveCurrentTarget.bind(resolver);
      Reflect.set(resolver,'resolveCurrentTarget',async(input:Parameters<typeof original>[0])=>{
        const {schema_version,source_kind,scope,checked_at,checked_at_epoch_ms}=object(await original(input));
        return {schema_version,source_kind,scope,checked_at,checked_at_epoch_ms,state:'NOT_ELIGIBLE',reason:'UNREACHABLE'};
      });
      await choose('zm');
      await b.waitFor(status('verified')+'&&'+focus('故障描述'));
      assert.equal(await b.evaluate('document.querySelector("[data-picked-reporter]").innerText.includes("消息暂不可达")'),true);
      Reflect.set(resolver,'resolveCurrentTarget',original);
      step='late-typing';
      await hold();
      await fill('联系方式','8222');await fill('报修人科室','本单科室');
      await release();await b.waitFor(status('verified'));
      assert.equal(await b.evaluate(contact),'8222');
      assert.equal(await b.evaluate(field('报修人科室')+'.value'),'本单科室');
      assert.equal(await b.evaluate(focus('报修人科室')),true);
      step='late-other-member';
      await hold();await choose('lh');
      await b.waitFor(status('verified')+'&&'+name+'.value==="李华"');
      await release();assert.equal(await b.evaluate(contact),'');
      step='late-hand-entry';
      await hold();await clickWorkbenchControl(b,'[data-action=manual-reporter-fallback]');
      await b.waitFor(status('manual')+'&&'+focus('报修人姓名'));
      await release();assert.equal(await b.evaluate(contact),'');
      assert.deepEqual(await b.evaluate('['+field('故障位置')+'.value,'+field('故障描述')+'.value]'),['合成楼层','打印机卡纸']);
      step='unbound';
      person.active=false;await spec.publish();
      await clickWorkbenchControl(b,'[data-action=manual-reporter-directory]');
      await b.waitFor(focus('报修人姓名'));
      await choose('zm');await b.waitFor(status('unbound'));
      assert.equal(await b.evaluate('!!document.querySelector("[data-action=reselect-manual-reporter]")&&!document.querySelector("[data-picked-reporter] svg")'),true);
      await image(b,evidence,'unbound.png');
      person.active=true;await spec.publish();
      step='provider-failure';
      spec.hooks.beforeDetail=async()=>{throw Error('SYNTHETIC_UNAVAILABLE');};
      await clickWorkbenchControl(b,'[data-action=reselect-manual-reporter]');
      await b.waitFor(focus('报修人姓名'));
      await choose('zm');await b.waitFor(status('failed'));
      assert.equal(await b.evaluate(field('故障描述')+'.value'),'打印机卡纸');
      delete spec.hooks.beforeDetail;
      step='late-new-draft';
      await hold();await clickWorkbenchControl(b,'[data-action=new-manual-draft]');
      await b.waitFor(name+'?.value===""&&'+field('故障描述')+'.value===""');
      await release();
      assert.equal(await b.evaluate('!'+contact+'&&!document.querySelector("[data-picked-reporter]")'),true);
      assert.equal(await b.evaluate('window.sentReports'),0);
      console.log('MRD28 screenshots',evidence);
    }catch(error){
      failure=error;await image(b,evidence,'failure.png');
      console.log('MRD28 failure',step,evidence,await b.evaluate('({active:document.activeElement?.ariaLabel,state:document.querySelector("[data-reporter-state]")?.dataset.reporterState,options:document.querySelectorAll(".reporter-suggestions [role=option]").length})'));
    }
    await closeBrowserTestResources([()=>b.close()],failure);
  },{reporterDirectory:true});
});

test('MRD-30 both forms keep recent tickets optional, suppress stale results and preserve the pressed submit target',async()=>{
  await withT43Fixture(async f=>{
    const staff=f.staff[0];assert.ok(staff);
    const {reporter}=await chooseReporter(staff);
    const previous=await staff.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),
      source:'PHONE',reporter,description:'合成护士站一号打印机打印不了。',location:{text:'一号室',unknown:false}});
    assert.equal(previous.status,202,previous.raw);await f.project();
    const old=object(previous.body.ticket),oldId=string(old.id),number=string(old.number);
    const facts=async()=> (await f.pool.query(`SELECT t.id,t.status,t.version,t.assignee_id,
      (SELECT count(*) FROM pilot_ticket.ticket_event WHERE ticket_id=t.id) AS events
      FROM pilot_ticket.ticket t WHERE t.id=$1`,[oldId])).rows;
    const before=await facts();
    const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1200,height:900,cookies:f.browserCookies,certificateSpki:f.certificateSpki});
    assert.ok(b);
    const evidence=await mkdtemp(join(tmpdir(),'mrd30-'));
    const name='document.querySelector("[data-manual-reporter-name]")';
    const toggle='[data-recent-reporter-tickets] button',button='document.querySelector("'+toggle+'")';
    const submit='document.querySelector("[data-action=submit-manual-report]")';
    const key=async(key:string,code:number)=>{
      for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code});
    };
    const fill=async(label:string,text:string)=>{
      const field=label==='报修人姓名'?name:'document.querySelector("[aria-label='+label+']")';
      await b.evaluate(field+'.focus();'+field+'.select()');
      await b.command('Input.insertText',{text});
    };
    const choose=async(q:string)=>{
      await fill('报修人姓名',q);
      await b.waitFor('!!document.querySelector(".reporter-suggestions [role=option]")');
      await key('ArrowDown',40);await key('Enter',13);
      await b.waitFor('!!document.querySelector("[data-reporter-state=verified]")&&'+name+'.value==="'+(q==='zm'?'张明':'李华')+'"');
    };
    const hold=async()=>{
      await b.evaluate('window.holdRecent=true;window.releaseRecent=null;window.arrived=false');
      await choose('zm');await b.waitFor('!!window.releaseRecent');
    };
    const release=async()=>{
      await b.evaluate('window.releaseRecent()');await b.waitFor('window.arrived');
      await b.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    };
    let step='open',failure:unknown;
    try{
      await b.waitFor('!!document.querySelector("[data-action=new-report]")');
      await b.evaluate(`(()=>{
        const original=fetch;window.recentReads=[];window.admissions=[];window.unexpectedWrites=[];
        window.fetch=async(path,init)=>{
          const response=await original(path,init);
          if(path==='/api/workbench/reporter-directory/recent-tickets'){
            window.recentReads.push(response.status);
            if(window.failRecent){window.failRecent=false;return Response.json({error:{code:'P2_016_ACTION_FAILED'}},{status:503});}
            if(window.holdRecent){
              window.holdRecent=false;
              const held=new Response(await response.arrayBuffer(),{status:response.status,headers:response.headers});
              await new Promise(resolve=>{window.releaseRecent=resolve});
              window.arrived=true;return held;
            }
          }else if(init?.method==='POST'&&path==='/api/workbench/reports'){
            const result=await response.clone().json();window.admissions.push({status:response.status,id:result.ticket?.id});
          }else if(init?.method==='POST'&&/take-and-start|accept|merge|cancel|dismiss|urge|send/.test(path))window.unexpectedWrites.push(path);
          return response;
        };
      })()`);
      await clickWorkbenchControl(b,'[data-action=new-report]');
      await b.waitFor(name+'?.getAttribute("role")==="combobox"&&'+name+'.matches(":enabled")&&document.activeElement==='+name);
      step='late person switch';
      await hold();await choose('lh');await b.waitFor('window.recentReads.length===2');
      await release();
      assert.equal(await b.evaluate('!document.querySelector(".manual-recent")&&!document.body.innerText.includes('+JSON.stringify(number)+')'),true);
      step='manual fallback';
      await hold();await clickWorkbenchControl(b,'[data-action=manual-reporter-fallback]');await release();
      assert.equal(await b.evaluate('!!document.querySelector("[data-reporter-state=manual]")&&!document.querySelector(".manual-recent")'),true);
      assert.deepEqual(await b.evaluate('window.recentReads'),[200,200,200]);
      await clickWorkbenchControl(b,'[data-action=manual-reporter-directory]');
      await fill('故障位置','二号室');await fill('故障描述','合成护士站二号打印机打印不了。');
      step='failure and retry';
      await b.evaluate('window.failRecent=true');await choose('zm');
      await b.waitFor('!!document.querySelector("[data-recent-failure]")&&'+submit+'?.disabled===false');
      assert.match(string(await b.evaluate("document.querySelector('[data-recent-failure]').innerText")),/暂时无法查看.*继续登记/u);
      await image(b,evidence,'unavailable.png');
      await clickWorkbenchControl(b,'[data-recent-failure] button');
      await b.waitFor(button+'?.ariaExpanded==="false"');
      assert.equal(await b.evaluate(button+'.innerText.includes("1 张未结工单")'),true);
      assert.equal(await b.evaluate(button+'.getBoundingClientRect().top>document.querySelector("textarea[aria-label=故障描述]").getBoundingClientRect().bottom'),true);
      assert.equal(await b.evaluate('!!document.querySelector(".manual-recent a")'),false);
      await image(b,evidence,'collapsed.png');
      step='keyboard disclosure';
      await b.evaluate(button+'.focus()');await key('Enter',13);
      await b.waitFor('!!document.querySelector(".manual-recent a")');
      const summary=string(await b.evaluate("document.querySelector('.manual-recent').innerText"));
      assert.ok(summary.includes(number)&&summary.includes('一号打印机')&&summary.includes('北京时间')&&summary.includes('查看原单'));
      assert.equal(await b.evaluate("document.querySelector('.manual-recent a').getAttribute('href')"),'/workbench/app/items/ticket/'+oldId);
      assert.equal(await b.evaluate(button+'===document.activeElement'),true);
      await image(b,evidence,'expanded.png');
      const readCount=await b.evaluate('window.recentReads.length');
      await key('Enter',13);
      await b.waitFor(button+'?.ariaExpanded==="false"&&!document.querySelector(".manual-recent a")');
      assert.equal(await b.evaluate('window.recentReads.length'),readCount,'collapsing needs no new lookup');
      step='self handling';
      await clickWorkbenchControl(b,'[data-action=choose-manual-self-handling]');
      await b.waitFor('!!document.querySelector("[data-manual-team]")&&'+button+'?.ariaExpanded==="false"');
      await clickWorkbenchControl(b,toggle);await b.waitFor('!!document.querySelector(".manual-recent a")');
      await image(b,evidence,'self.png');
      assert.deepEqual(await b.evaluate('window.admissions'),[]);
      step='read original';
      await clickWorkbenchControl(b,'.manual-recent a');
      await b.waitFor('location.pathname.endsWith("/items/ticket/'+oldId+'")&&document.querySelector(".detail-body #detail-title")?.innerText.includes("一号打印机")');
      assert.deepEqual(await facts(),before);
      await b.evaluate("history.back()");
      await b.waitFor('!!document.querySelector("[data-manual-team]")&&'+name+'?.matches(":enabled")');
      await clickWorkbenchControl(b,'[data-action=choose-manual-self-handling]');
      await b.waitFor(submit+'!==null&&'+name+'?.matches(":enabled")');
      step='late press';
      await fill('故障位置','二号室');await fill('故障描述','合成护士站二号打印机打印不了。');await hold();
      await b.waitFor(submit+'?.disabled===false');
      await b.evaluate(submit+'.scrollIntoView({block:"nearest"})');
      const rect='(()=>{const r='+submit+'.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()';
      const target=object(await b.evaluate(rect));
      const point={x:Number(target.x),y:Number(target.y)};
      await b.command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      await b.command('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
      // Compare two pressed frames. The design-system press transform changes
      // the unpressed bounding box fractionally, independently of data arrival.
      await b.waitFor(submit+'.matches(":active")&&'+submit+'.getAnimations().every(a=>a.playState!=="running")');
      const pressed='JSON.stringify('+submit+'.getBoundingClientRect())';
      const beforeResponse=await b.evaluate(pressed);
      await release();
      assert.equal(await b.evaluate(pressed),beforeResponse,'the response must not move the pressed button');
      assert.equal(await b.evaluate('!!document.querySelector(".manual-recent")'),false);
      assert.equal(await b.evaluate(submit+'.contains(document.elementFromPoint('+point.x+','+point.y+'))'),true);
      assert.deepEqual(await b.evaluate('window.admissions'),[]);
      await b.command('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
      await b.waitFor('window.admissions.length===1&&!!document.querySelector("[data-manual-report-result]")');
      const admitted=object(await b.evaluate('window.admissions[0]'));
      assert.equal(admitted.status,202);assert.notEqual(string(admitted.id),oldId);
      assert.deepEqual(await b.evaluate('window.unexpectedWrites'),[]);
      assert.deepEqual(await facts(),before);
      const tickets=await f.pool.query<{title:string;assignee_id:string|null}>('SELECT title,assignee_id FROM pilot_ticket.ticket WHERE id=$1',[admitted.id]);
      assert.match(string(tickets.rows[0]?.title),/二号打印机/u);
      assert.equal(tickets.rows[0]?.assignee_id,null);
      assert.deepEqual(f.senderCalls,[]);
      console.log('MRD30 screenshots',evidence);
    }catch(error){
      failure=error;await image(b,evidence,'failure.png');
      console.log('MRD30 failure',step,evidence,await b.evaluate('({reads:window.recentReads,active:document.activeElement?.ariaLabel,state:document.querySelector("[data-reporter-state]")?.dataset.reporterState,team:!!document.querySelector("[data-manual-team]")})'));
    }
    await closeBrowserTestResources([()=>b.close()],failure);
    assert.deepEqual(b.ownedResourceState(),{processes:0,profiles:0,commandTimers:0,sockets:0});
  },{reporterDirectory:true});
});

test('local directory contact survives stale sync, fences revoked people and encrypts phone and on-demand sex',{timeout:120000},async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory,staff=f.staff[0];assert.ok(d&&staff);
    const p=d.people[0];assert.ok(p);
    const scope=d.options.scope;
    const path='/api/workbench/reporter-directory/';
    const current=async()=>staff.get('/api/workbench/reports/capabilities');
    const choice=async()=>{
      const page=(await staff.post(path+'suggestions',{q:'zm'})).body;
      assert.ok(!JSON.stringify(page).includes(p.phone));
      const g=object((page.groups as unknown[])[0]),person=object((g.people as unknown[])[0]);
      return {directory_version:page.directory_version,person_ref:person.person_ref,relationship_ref:person.relationship_ref,department_ref:g.department_ref};
    };
    const pick=await choice();
    const read=(mode='fill')=>staff.post(path+'contact',{choice:pick,mode});
    assert.equal(d.state.detailCalls,0);
    const cache=async()=>object((await f.pool.query('SELECT * FROM reporter_private.contact WHERE source_scope=$1 AND person=$2',[scope,p.person])).rows[0]);
    assert.ok((await cache()).phone_box);assert.ok(!JSON.stringify(await cache()).includes(p.phone));
    assert.equal((await f.pool.query('SELECT * FROM directory.member_current WHERE source_scope=$1 AND phone IS NOT NULL',[scope])).rowCount,0);
    // Fix only the test database's physical clock for exact threshold equality.
    const now=Math.floor(Date.now()/1000)*1000;
    await f.pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS 'SELECT ${now}::bigint'`);
    for(const ms of [0,86400000,86400001,604800000,604800001]){
      await f.pool.query('UPDATE directory.current_snapshot SET fetched_at=platform.local_from_epoch_ms($2) WHERE source_scope=$1',[scope,now-ms]);
      const caps=await current();
      assert.equal(caps.body.reporter_directory_contact_enabled,true);
      assert.equal(caps.body.reporter_directory_phone_aged,ms>604800000?true:undefined);
      const details=await read();
      assert.equal(details.status,200,details.raw);assert.equal(details.body.phone,p.phone);
      assert.equal(details.body.sex,null);assert.equal(details.body.pending,true);
    }
    assert.equal(d.state.memberCalls,0);
    assert.equal((await read('draft')).body.phone,null);
    await d.refreshSex();
    assert.equal(d.state.detailCalls,1);
    assert.equal((await read('poll')).body.sex,'FEMALE');assert.equal((await read('poll')).body.phone,null);
    const gender=async()=>object((await f.pool.query('SELECT * FROM reporter_private.gender WHERE source_scope=$1 AND person=$2',[scope,p.person])).rows[0]);
    assert.ok((await gender()).box);assert.equal((await gender()).retry_ms,null);
    assert.equal((await read()).body.phone,p.phone);
    await d.refreshSex();assert.equal(d.state.detailCalls,1);
    await f.pool.query("UPDATE reporter_private.gender SET observed_ms=observed_ms-30*86400000::bigint WHERE person=$1",[p.person]);
    const oldSex=(await gender()).box;
    const sexOfFirst=async()=>{
      const groups=(await staff.post(path+'suggestions',{q:'zm'})).body.groups as Array<{people:Array<{sex?:string}>}>;
      return groups[0]?.people[0]?.sex;
    };
    assert.equal(await sexOfFirst(),'FEMALE');
    assert.equal(d.state.detailCalls,1);
    const oldBox=(await cache()).phone_box;
    // Authentication tags reject ciphertext substituted from a different person.
    await f.pool.query("UPDATE reporter_private.contact SET phone_box=$1 WHERE person='pb'",[oldBox]);
    await assert.rejects(async()=>{
      const other=d.people[1];assert.ok(other);
      const {localContact}=await import('../app/server/src/manual-reporter-contacts.mjs');
      const key=d.options.contactCacheKeyFile;assert.ok(key);
      await localContact(f.pool,scope,{person:other.person,employee:other.employee,version:String((await cache()).snapshot_version)},
        key,{male:'m',female:'f'},['PHONE'],'fill');
    },/authenticate|Unsupported state/iu);
    p.phone='13800000029';await d.publish();
    assert.notEqual((await cache()).phone_box,oldBox);
    assert.equal((await current()).body.reporter_directory_phone_aged,undefined);
    assert.equal((await read()).body.phone,p.phone);
    d.state.ward='合成新科室';
    await d.publish();
    assert.equal((await gender()).box,oldSex);
    assert.equal((await read('poll')).status,409);
    assert.equal(await sexOfFirst(),'FEMALE');
    await d.grant(undefined,[],false);assert.equal(await sexOfFirst(),undefined);
    await d.grant();assert.equal(await sexOfFirst(),'FEMALE');
    assert.equal(d.state.detailCalls,1);
    const valid=await choice();
    await f.pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id=$2",[scope,p.person]);
    assert.equal((await staff.post(path+'contact',{choice:valid,mode:'fill'})).status,409);
    await d.publish();
    assert.equal((await f.pool.query('SELECT * FROM reporter_private.gender WHERE person=$1',[p.person])).rowCount,0);
    assert.equal((await f.pool.query('SELECT 1 FROM reporter_private.contact WHERE source_scope=$1 AND person=$2',[scope,p.person])).rowCount,0);
    await d.grant([]);
    assert.equal((await read()).status,403);
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:true});
});

test('local contact on both forms does not wait for WeCom, preserves edits and posts an unverified intake',{timeout:160000},async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory;assert.ok(d&&d.people[0]);
    await f.pool.query("UPDATE directory.current_snapshot SET fetched_at=fetched_at-interval '8 days' WHERE source_scope=$1",[d.options.scope]);
    for(const self of [true,false]){
      const b=await launchSystemBrowser({url:f.origin+'/workbench/app/',width:1200,height:900,cookies:f.browserCookies,certificateSpki:f.certificateSpki});
      assert.ok(b);
      const name='document.querySelector("[data-manual-reporter-name]")';
      const input=(label:string)=>'document.querySelector("[aria-label='+label+']")';
      const fill=async(node:string,text:string)=>{
        await b.evaluate(node+'.focus();'+node+'.select()');
        await b.command('Input.insertText',{text});
      };
      const key=async(key:string,v:number)=>{for(const type of ['keyDown','keyUp'])await b.command('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:v});};
      try{
        await b.waitFor('!!document.querySelector("[data-action=new-report]")');
        await b.evaluate(`(()=>{
          const send=window.fetch;window.posts=0;
          window.fetch=async(path,init)=>{
            if(path==='/api/workbench/reporter-directory/selection'){
              const r=await send(path,init);
              await new Promise(resolve=>{window.finishWeCom=resolve});
              return r;
            }
            if(path==='/api/workbench/reports'&&init?.method==='POST'){
              window.posts++;window.body=JSON.parse(init.body);
              const r=await send(path,init);window.result=r.status;return r;
            }
            return send(path,init);
          }
        })()`);
        await clickWorkbenchControl(b,'[data-action=new-report]');
        await b.waitFor(name+'?.getAttribute("role")==="combobox"');
        if(self){
          await clickWorkbenchControl(b,'[data-action=choose-manual-self-handling]');
          await b.waitFor('!!document.querySelector("[data-manual-team]")');
        }
        await b.waitFor('document.querySelector("[data-contact-aged]")?.innerText.includes("通讯录数据较旧，请核对联系电话")');
        await b.waitFor(name+'?.matches(":enabled")');
        await fill(name,'zm');
        await b.waitFor('!!document.querySelector(".reporter-suggestions [role=option]")');
        await key('ArrowDown',40);await key('Enter',13);
        await b.waitFor('!!window.finishWeCom&&'+input('联系方式')+'.value==="13800000011"');
        assert.equal(await b.evaluate(name+'.value'),'张明');
        assert.ok(await b.evaluate(input('报修人科室')+'.value'));
        await fill(input('联系方式'),'8012');
        await fill(input('故障位置'),'合成办公室');
        await fill(input('故障描述'),'合成打印机无法打印，请协助处理。');
        if(self){
          await b.evaluate('window.finishWeCom()');
          await b.waitFor('document.querySelector("[data-reporter-state=unbound]")!==null');
          assert.equal(await b.evaluate(input('联系方式')+'.value'),'8012');
          await fill(name,'lh');
          await b.waitFor(input('联系方式')+'.value===""');
        }else{
          await b.waitFor('document.querySelector("[data-action=submit-manual-report]")?.disabled===false');
          await clickWorkbenchControl(b,'[data-action=submit-manual-report]');
          await b.waitFor('window.result===202');
          await b.evaluate('window.finishWeCom()');
          assert.equal(await b.evaluate('window.posts'),1);
          assert.equal(await b.evaluate('window.body.reporter.verification'),'UNVERIFIED');
          assert.equal(await b.evaluate('window.body.reporter.contact'),'8012');
          assert.equal((await f.pool.query('SELECT * FROM reporter_private.intake_hint')).rowCount,1);
          const profiles=createTicketReporterProfileWorker({pool:f.pool,botId:'synthetic',identityHmacKey:'controlled-test-key-only',enabled:true,
            directoryPort:{async resolve(){return {status:'DEFERRED',snapshot:{}};}}});
          await profiles.runOnce();
          await d.refreshSex();
          const profile=await f.pool.query("SELECT reporter_sex FROM intake.ticket_reporter_profile WHERE source_provider='STAFF_MANUAL_REPORT'");
          assert.deepEqual(profile.rows,[{reporter_sex:'FEMALE'}]);
          assert.equal((await f.pool.query('SELECT * FROM reporter_private.intake_hint')).rowCount,0);
        }
      }finally{await b.close();}
    }
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:true,reporterProfiles:true});
});

test('shared contact cache binds source and employee, preserves corrections and classifies negative observations',{timeout:100000},async()=>{
  await withT43Fixture(async f=>{
    const d=f.directory;assert.ok(d?.options.selection&&d.options.contactCacheKeyFile);
    const {scope,contactCacheKeyFile:file,selection}=d.options;
    const dict={male:'m',female:'f'};
    const shared=sharedReporterFields(f.pool,scope,file,dict);
    const p=d.people[0];assert.ok(p);
    const row={provider_user_id:p.person,employee_id:p.employee,nickname:p.name};
    const entry=selection.entry;
    const make=()=>createReporterPhoneDirectory({scope:entry,phones:{rootRef:'t43-approved'},sex:{rootRef:'t43-approved',dictionary:dict},
      keyProvider:()=> 'synthetic',accessTokenProvider:async()=> 'synthetic',fetchImpl:d.fetchImpl,sharedFields:()=>shared});
    const subject={memberId:p.openUserId,corpId:entry.corpId,appId:entry.agentId,namespace:'APP_OPEN_USERID' as const};
    const h5=make(),bot=make();
    try{
      assert.equal((await h5.readFields(subject))?.sex,'FEMALE');
      assert.equal(d.state.detailCalls,1);
      assert.equal((await bot.readFields(subject))?.sex,'FEMALE');
      assert.equal(d.state.detailCalls,1);
      await f.pool.query("UPDATE reporter_private.gender SET observed_ms=observed_ms-90*86400000::bigint WHERE person=$1",[p.person]);
      assert.equal((await bot.readFields(subject))?.sex,'FEMALE');
      assert.equal(d.state.detailCalls,1);
      const original=p.phone;
      p.phone='13800000088';
      const differentPhone=make();
      try{
        const result=await differentPhone.readFields(subject);
        assert.equal(result?.sex,'FEMALE');assert.equal(result?.mobile,null);
        assert.equal(d.state.detailCalls,1);
      }finally{differentPhone.close();p.phone=original;}
      const calls=d.state.memberCalls;
      p.active=false;
      assert.equal(await bot.readFields(subject),null);
      assert.ok(d.state.memberCalls>calls);
      p.active=true;
      assert.equal(await shared.read({...row,employee_id:'another'}),null);
      assert.equal(await sharedReporterFields(f.pool,scope,file,{male:'f',female:'m'}).read(row),null);
      await shared.record(row,{kind:'failure'});
      assert.equal((await shared.read(row))?.sex,'FEMALE');
      await shared.record(row,{kind:'detail',raw:'m'});
      assert.equal((await shared.read(row))?.sex,'MALE');
      const inspect=async()=>object((await f.pool.query(
        "SELECT state,retry_ms-observed_ms AS delay,box FROM reporter_private.gender WHERE person=$1",[p.person])).rows[0]);
      await shared.record(row,{kind:'conflict'});
      assert.equal(await shared.read(row),null);
      await shared.record(row,{kind:'detail',raw:null});
      const absent=await inspect();assert.equal(absent.state,'EMPTY');
      assert.ok(Math.abs(Number(absent.delay)-604800000)<1000);
      assert.equal((await bot.readFields(subject))?.sex,null);
      assert.equal(d.state.detailCalls,1);
      await f.pool.query('UPDATE reporter_private.gender SET retry_ms=0 WHERE person=$1',[p.person]);
      assert.equal(await shared.read(row),null);
      await shared.record(row,{kind:'detail',raw:'not-approved'});
      assert.deepEqual(await inspect(),{state:'UNKNOWN_CODE',delay:null,box:null});
      await shared.record(row,{kind:'conflict'});
      await shared.record(row,{kind:'failure'});
      assert.ok(Math.abs(Number((await inspect()).delay)-300000)<1000);
      await shared.record(row,{kind:'failure'});
      assert.ok(Math.abs(Number((await inspect()).delay)-600000)<1000);
      await shared.record(row,{kind:'detail',raw:'f'});
      p.employee='updated-employee';await d.publish();
      assert.equal(await shared.read(row),null);
      assert.equal((await f.pool.query('SELECT 1 FROM reporter_private.gender WHERE person=$1',[p.person])).rowCount,0);
    }finally{h5.close();bot.close();}
  },{reporterDirectory:true,localContacts:true});
});
