import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {boardColumn} from '../app/server/src/web01-workbench-query.mjs';
import {sourceGroupNameCommand,sourceGroupSearch,sourceLabel} from '../app/server/src/workbench-source-groups.mjs';
import {createServiceCatalog,loadServiceCatalog} from '../app/server/src/p2-007-service-catalog.mjs';
import {projectWorkbenchCatalog,projectWorkbenchService,projectWorkbenchClosure,workbenchCanRestore} from '../app/server/src/workbench-card-projections.mjs';
import type {BoardPage,WorkbenchCard,WorkbenchDetail,WorkbenchServiceCatalog} from '../contracts/web01_workbench_contracts.js';
import type {ServiceEvidence,ClosureEvidence} from '../app/server/src/workbench-card-projections.mjs';

test('Card 27C-A Core and closure storage load in either entry order without eager circular state bindings',()=>{
  for(const module of ['service-closure-records','p1-006-ticket-state-actions']){
    const url=new URL('../app/server/src/'+module+'.mjs',import.meta.url).href;
    assert.equal(execFileSync(process.execPath,['--input-type=module','-e','await import('+JSON.stringify(url)+');process.stdout.write("imported");'],{encoding:'utf8',windowsHide:true,timeout:10000}),'imported');
  }
});
test('WEB01 grouping preserves terminal meaning and rejects unknown states',()=>{
  for(const state of ['NEW','QUEUED','ACCEPTED','REOPENED','PENDING','RECEIVED','WAITING_DESCRIPTION','WAITING_TRIAGE','FAILED'])assert.equal(boardColumn(state),'pending');
  for(const state of ['IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR'])assert.equal(boardColumn(state),'active');
  for(const state of ['COMPLETED','RESOLVED','DISMISSED'])assert.equal(boardColumn(state),'handled');
  assert.throws(()=>boardColumn('fabricated'),{code:'P2_016_INPUT_INVALID'});
});

test('Card 27A closure maps all six states and both proven sources without inventing reasons or restore paths',()=>{
  const at='2026-11-06 08:09:10';
  // ADR-0058: Ticket COMPLETED and Intake COMPLETED share one status; RESOLVED is completed too; every dismissal is DISMISSED.
  for(const status of ['RESOLVED','COMPLETED','DISMISSED'])for(const source of ['MANUAL','SYSTEM'] as const){
    const evidence:ClosureEvidence={record_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',source,reason_code:status==='DISMISSED'?'OTHER':'STAFF_COMPLETED',reason_note:'既有内部原因（合成）',ended_by_display_name:'操作人（合成）',ended_at:at};
    const closure=projectWorkbenchClosure(status,evidence,true);assert.ok(closure,status+' '+source);
    const completed=['RESOLVED','COMPLETED'].includes(status);
    assert.deepEqual(Object.keys(closure).sort(),['kind','source','reason_code','reason_label','reason_note','secondary_reason','ended_by_display_name','ended_at','duplicate_of','can_restore'].sort());
    assert.equal(closure.kind,completed?'COMPLETED':'DISMISSED');assert.equal(closure.source,source);assert.equal(closure.reason_code,completed?null:'OTHER','only the six persisted closure reasons describe dismissals');
    assert.equal(closure.reason_label,completed?'已完成':'其他');
    assert.equal(closure.reason_note,'既有内部原因（合成）');assert.equal(closure.ended_by_display_name,source==='MANUAL'?'操作人（合成）':null);assert.equal(closure.ended_at,at);
    assert.equal(closure.duplicate_of,null);assert.equal(closure.can_restore,true,'the projection passes through the caller-proven restore / reopen authority');
  }
  for(const status of ['NEW','QUEUED','ACCEPTED','REOPENED','PENDING','RECEIVED','WAITING_DESCRIPTION','WAITING_TRIAGE','FAILED','IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR'])assert.equal(projectWorkbenchClosure(status,null),null,status);
  assert.throws(()=>projectWorkbenchClosure('DISMISSED',null),{code:'P2_016_ACTION_FAILED'});
  const manual:ClosureEvidence={record_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',source:'MANUAL',reason_code:'NOT_IT_SCOPE',secondary_reason_code:'OUT_OF_SCOPE_CONFIRMED',reason_note:null,ended_by_display_name:'人工复核人（合成）',ended_at:at};
  assert.equal(projectWorkbenchClosure('DISMISSED',manual)?.reason_label,'非 IT 范围');assert.equal(projectWorkbenchClosure('DISMISSED',manual)?.reason_code,'NOT_IT_SCOPE');assert.deepEqual(projectWorkbenchClosure('DISMISSED',manual)?.secondary_reason,{code:'OUT_OF_SCOPE_CONFIRMED',label:'已核对为范围外诉求'});
  assert.equal(projectWorkbenchClosure('COMPLETED',{...manual,reason_code:'ACKNOWLEDGED'})?.reason_label,'确认收到');
  assert.equal(projectWorkbenchClosure('COMPLETED',{...manual,reason_code:'BUSINESS_CONSULTATION_CONFIRMED'})?.reason_label,'已核对为业务咨询');
  const blank=projectWorkbenchClosure('DISMISSED',{...manual,reason_note:' \n\t',ended_by_display_name:'  '});
  assert.equal(blank?.reason_note,null);assert.equal(blank?.ended_by_display_name,null);assert.equal(blank?.source,'MANUAL');
  assert.equal(projectWorkbenchClosure('DISMISSED',{...manual,reason_note:'  说明（合成）  '})?.reason_note,'  说明（合成）  ','nonblank original text is not trimmed');
  for(const [reason_code,reason_label] of Object.entries({HUMAN_CONFIRMED:'人工核对确认',INFORMATION_INSUFFICIENT:'描述不足，需要补充',SERVICE_REQUEST_CONFIRMED:'已核对为服务请求',INCIDENT_REVIEW_PENDING:'待公共故障审核',STALE_REVIEW_CANCELLED:'明确取消旧复核'})){
    const projected=projectWorkbenchClosure('DISMISSED',{...manual,secondary_reason_code:reason_code});assert.equal(projected?.reason_code,'NOT_IT_SCOPE');assert.equal(projected?.reason_label,'非 IT 范围');assert.deepEqual(projected?.secondary_reason,{code:reason_code,label:reason_label});
  }
  assert.throws(()=>projectWorkbenchClosure('DISMISSED',{...manual,ended_at:'2026-02-30 08:09:10'}),{code:'LOCAL_DATETIME_INVALID'});
});

test('Card 27A restore projection reuses the current Ticket action authority and never grants dismissed or Intake restoration',()=>{
  const principal={principal_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',display_name:'处理人（合成）',roles:['HANDLER'],team_ids:['PILOT_IT'],is_active:true};
  const evidence:ClosureEvidence={source:'MANUAL',reason_code:null,reason_note:null,ended_by_display_name:null,ended_at:null,resolver_team_id:'PILOT_IT',assignee_id:principal.principal_id};
  for(const status of ['RESOLVED','COMPLETED']){
    assert.equal(workbenchCanRestore('ticket',status,evidence,principal),true);
    assert.equal(workbenchCanRestore('ticket',status,{...evidence,assignee_id:null},principal),false);
    assert.equal(workbenchCanRestore('ticket',status,evidence,{...principal,team_ids:[]}),false);
    assert.equal(workbenchCanRestore('ticket',status,evidence,{...principal,is_active:false}),false);
    assert.equal(workbenchCanRestore('ticket',status,evidence,{...principal,roles:['ADMIN'],team_ids:[]}),true);
    assert.equal(workbenchCanRestore('ticket',status,null,principal),false);
  }
  for(const kind of ['ticket','intake'] as const){assert.equal(workbenchCanRestore(kind,'DISMISSED',{...evidence,record_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},principal),true,kind);assert.equal(workbenchCanRestore(kind,'DISMISSED',evidence,{...principal,roles:['ADMIN']}),false,'a missing record is never a restore basis');}
  assert.equal(workbenchCanRestore('intake','DISMISSED',{...evidence,record_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},{...principal,roles:[]}),false);
  assert.equal(workbenchCanRestore('ticket','CLOSED',evidence,{...principal,roles:['ADMIN']}),false,'a retired, non-current Ticket status is never a restore basis');
  assert.equal(workbenchCanRestore('ticket','DISMISSED',{...evidence,record_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'},{...principal,team_ids:[]}),false,'READ through an old assignee is independent of current team write authority');
  assert.equal(workbenchCanRestore('intake','COMPLETED',evidence,{...principal,roles:['ADMIN']}),false);
});

test('Card 11 service evidence preserves source priority without promoting a classification',()=>{
  const catalog=loadServiceCatalog(),code=catalog.listServices()[0]?.service_code;assert.ok(code);
  const principal='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const fact={field_path:'service.selected_service_code',normalized_value:code,status:'ACTIVE',assertion:'AFFIRMED',source_kind:'DETERMINISTIC_RULE',source_ref:'intake:synthetic'};
  const rule:ServiceEvidence={explicit_code:null,current:true,decision_status:'RECORDED',resolved_by:null,safe_result:{known_fields:{selected_service_code:code},fact_provenance:[fact],conflicts:[]}};
  assert.equal(projectWorkbenchService([rule],catalog)?.source,'RULE_DETERMINISTIC');
  const explicit={...rule,explicit_code:code};assert.equal(projectWorkbenchService([explicit],catalog)?.source,'REPORTER_EXPLICIT');
  const classified={...explicit,decision_status:'HUMAN_OVERRIDDEN',resolved_by:principal,safe_result:{...rule.safe_result as object,human_override:{principal_id:principal}}};
  assert.equal(projectWorkbenchService([classified],catalog)?.source,'REPORTER_EXPLICIT','confirming fault is not confirming service');
  // Synthetic existing-format human fact; production currently has no service-confirmation writer.
  const human={...classified,safe_result:{known_fields:{selected_service_code:code},conflicts:[],human_override:{principal_id:principal},fact_provenance:[{...fact,source_kind:'HUMAN_OPERATOR_CONFIRMED',source_ref:'principal:'+principal}]}};
  assert.equal(projectWorkbenchService([human],catalog)?.source,'MANUAL_CONFIRMED');
  const prior=catalog.listServices()[1]?.service_code;assert.ok(prior);
  const retired={...fact,normalized_value:prior,status:'SUPERSEDED',source_kind:'REPORTER_EXPLICIT'};
  const replaced={...human,explicit_code:prior,safe_result:{...human.safe_result,fact_provenance:[...human.safe_result.fact_provenance,retired]}};
  assert.equal(projectWorkbenchService([replaced],catalog)?.source,'MANUAL_CONFIRMED','retired initial selection cannot veto explicit service confirmation');
  const rejected={...rule,explicit_code:prior,safe_result:{known_fields:{selected_service_code:null},conflicts:[],fact_provenance:[{...retired,status:'REJECTED'}]}};
  assert.equal(projectWorkbenchService([rejected],catalog),null,'rejected explicit choice cannot resurrect');
  const initial:ServiceEvidence={explicit_code:prior,safe_result:null,current:true,decision_status:null,resolved_by:null,journey_id:'same-journey'};
  const later={...replaced,explicit_code:null,journey_id:'same-journey'};
  assert.equal(projectWorkbenchService([initial,later],catalog)?.source,'MANUAL_CONFIRMED','retirement follows the Journey across Intake rows');
  assert.equal(projectWorkbenchService([initial,{...rejected,explicit_code:null,journey_id:'same-journey'}],catalog),null);
  assert.equal(projectWorkbenchService([initial,{...later,journey_id:'another-journey'}],catalog),null,'another Journey cannot retire this explicit choice');


  assert.equal(projectWorkbenchService([{...human,resolved_by:randomPrincipal()}],catalog),null,'wrong actor cannot confirm a service');
  function randomPrincipal(){return 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';}
});

test('Card 11 refuses conflicting, stale, inherited, disabled and absent service facts',()=>{
  const catalog=loadServiceCatalog(),services=catalog.listServices(),code=services[0]?.service_code,other=services[1]?.service_code;assert.ok(code&&other);
  const fact={field_path:'service.selected_service_code',normalized_value:code,status:'ACTIVE',assertion:'AFFIRMED',source_kind:'DETERMINISTIC_RULE'};
  const result={known_fields:{selected_service_code:code},fact_provenance:[fact],conflicts:[]};
  const row:ServiceEvidence={explicit_code:null,current:true,decision_status:'RECORDED',resolved_by:null,safe_result:result};
  assert.equal(projectWorkbenchService([],catalog),null);assert.equal(projectWorkbenchService([row],null),null);
  assert.equal(projectWorkbenchService([{...row,current:false}],catalog),null);
  assert.equal(projectWorkbenchService([{...row,explicit_code:other}],catalog),null);
  assert.equal(projectWorkbenchService([{...row,safe_result:{...result,conflicts:[{field_path:'service.selected_service_code'}]}}],catalog),null);
  for(const change of [{status:'CONFLICTED'},{status:'SUPERSEDED'},{status:'REJECTED'},{assertion:'UNCERTAIN'},{source_kind:'CONTEXT_INHERITANCE'}]){
    assert.equal(projectWorkbenchService([{...row,safe_result:{...result,fact_provenance:[{...fact,...change}]}}],catalog),null);
  }
  assert.equal(projectWorkbenchService([{...row,safe_result:{...result,fact_provenance:[]}}],catalog),null);
  const raw=structuredClone(catalog.raw);const first=raw.domains[0]?.services[0];assert.ok(first);first.enabled=false;
  assert.equal(projectWorkbenchService([row],createServiceCatalog(raw)),null);
  assert.equal(projectWorkbenchService([{...row,explicit_code:'UNKNOWN.SERVICE',safe_result:null}],catalog),null);
  assert.equal(projectWorkbenchService([{...row,safe_result:{known_fields:{selected_service_code:null},fact_provenance:[],conflicts:[]}}],catalog),null);
});

test('Card 11 directory is a bounded whitelist with enabled services only',()=>{
  const catalog=loadServiceCatalog(),value=projectWorkbenchCatalog(catalog);
  assert.deepEqual(Object.keys(value).sort(),['catalog_version','categories','schema_version']);
  assert.equal(value.categories.length,11);
  for(const group of value.categories){assert.deepEqual(Object.keys(group).sort(),['category','category_name_zh','services']);for(const service of group.services)assert.deepEqual(Object.keys(service).sort(),['name_zh','service_code']);}
  assert.throws(()=>projectWorkbenchCatalog(null),{code:'P2_016_ACTION_FAILED'});
  const raw=structuredClone(catalog.raw);for(const group of raw.domains)for(const service of group.services)service.enabled=false;
  assert.deepEqual(projectWorkbenchCatalog(createServiceCatalog(raw)).categories,[]);
  assert.throws(()=>projectWorkbenchCatalog(createServiceCatalog({...catalog.raw,catalog_version:'x'.repeat(65)})),{code:'P2_016_ACTION_FAILED'});
});
test('source group directory search accepts bounded Unicode and literal punctuation but rejects injected control input',()=>{
  assert.equal(sourceGroupSearch(' 信息科_% '),'信息科_%');
  assert.equal(sourceGroupSearch(null),'');assert.equal(sourceGroupSearch('   '),'');
  assert.equal(sourceGroupSearch('😀'.repeat(128)),'😀'.repeat(128));
  for(const value of ['😀'.repeat(129),'x\n','\t name',42,{}])assert.throws(()=>sourceGroupSearch(value),{code:'P2_016_INPUT_INVALID'});
});
test('source group naming validates bounded text and decimal versions without losing precision',()=>{
  const command={client_command_id:'b5533980-45b3-49d5-9843-5c9ddcda132a',expected_row_version:'9007199254740993',display_name:' 信息科支持群 '};
  assert.equal(sourceGroupNameCommand(command).expected_row_version,'9007199254740993');
  assert.equal(sourceGroupNameCommand(command).display_name,'信息科支持群');
  for(const display_name of ['', ' '.repeat(2),'a'.repeat(129),'不可\n换行'])assert.throws(()=>sourceGroupNameCommand({...command,display_name}),{code:'P2_016_INPUT_INVALID'});
  for(const expected_row_version of ['-1','01',1,'9223372036854775807'])assert.throws(()=>sourceGroupNameCommand({...command,expected_row_version}),{code:'P2_016_INPUT_INVALID'});
  assert.throws(()=>sourceGroupNameCommand({...command,chatid:'client-injected'}),{code:'P2_016_INPUT_INVALID'});
  assert.equal(sourceLabel('WECOM_GROUP'),'群聊报修 · 企微群聊');
  assert.equal(sourceLabel('WECOM_GROUP','信息科支持群'),'群聊报修 · 信息科支持群');
  assert.equal(sourceLabel('WECOM_DIRECT'),'企业微信私聊');
});

const retainedTicket:WorkbenchCard={
  kind:'ticket',id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',intake_id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  number:'T-1',title:'合成工单',status:'IN_PROGRESS',column:'active',priority:null,source:'WECOM_DIRECT',
  source_label:'合成来源',source_group:null,location:null,reporter_name:null,assignee_name:null,review_reason:null,
  created_at:'2026-11-01 12:00:00',updated_at:'2026-11-01 12:00:00',completed_at:null,closure:null,
};

test('final card proof distinguishes a role write from principal, session and exact item READ loss',async t=>{
  const {readWorkbenchCardProjections}=await import('../app/server/src/workbench-card-projections.mjs');
  const ticket=retainedTicket;
  let role='ADMIN',nextRole='HANDLER',changeAtProof=true,active=true,session=true,readable=true;
  const access={authority:async()=>({values:[role==='ADMIN','cccccccc-cccc-4ccc-8ccc-cccccccccccc',[]],roles:[role],teams:[]})};
  const db:import('../app/server/src/platform/postgres-pool.mjs').PostgresTransaction={
    async query(){throw new Error('unexpected SQL');},
  };
  t.mock.method(db,'query',async(sql:string,values:unknown[])=>{
    if(sql.startsWith('SELECT to_regclass'))return {rows:[{web:false}]};
    const projected={kind:'ticket',id:ticket.id,status:ticket.status,safety_signature:'test',evidence:[],stage_entered_at:null};
    if(sql.endsWith('SELECT * FROM projected_sources'))return {rows:[projected]};
    assert.match(sql,/r\.role IN \('ADMIN','DISPATCHER','HANDLER'\)\) AS staff_admitted/);
    assert.ok(sql.includes('AS principal_valid')&&sql.includes('AS session_valid')&&sql.includes('AS scope_valid'));
    if(changeAtProof){role=nextRole;changeAtProof=false;}
    const boundRoles=values[sql.startsWith('SELECT EXISTS')?1:5];
    assert.ok(Array.isArray(boundRoles));
    return {rows:[{principal_valid:active,session_valid:session,staff_admitted:role==='ADMIN'||role==='HANDLER',scope_valid:boundRoles.includes(role),items:readable?[projected]:[]}]};
  });
  const read=(items:typeof ticket[])=>readWorkbenchCardProjections(db,'WITH cards AS (SELECT 1)',access,items,null,false);
  for(const items of [[],[ticket]]){
    role='ADMIN';changeAtProof=true;
    await assert.rejects(read(items),{status:403,code:'P2_016_SCOPE_SNAPSHOT_CHANGED'});
    assert.deepEqual((await read(items)).map(card=>card.id),items.map(card=>card.id),'same active HANDLER gets a fresh authorized page');
  }
  active=false;changeAtProof=true;role='ADMIN';
  await assert.rejects(read([ticket]),{status:403,code:'P2_016_FORBIDDEN'});
  active=true;session=false;changeAtProof=true;role='ADMIN';
  await assert.rejects(read([ticket]),{status:401,code:'WORKBENCH_UNAUTHENTICATED'});
  session=true;role='ADMIN';nextRole='REPORTER';changeAtProof=true;
  await assert.rejects(read([ticket]),{status:403,code:'P2_016_FORBIDDEN'},'fallback session stays valid but loses its last staff role');
  role='HANDLER';readable=false;
  await assert.rejects(read([ticket]),{status:404,code:'P2_016_NOT_FOUND'});
});

// The Node strict lane has no DOM lib. Describe the surface exercised by the
// in-memory browser bundle without importing the browser package's DOM declarations.
type CacheKey=readonly unknown[];
interface ScopeTestCache {
  setQueryDefaults(key:CacheKey,options:{gcTime:number}):void;
  setQueryData(key:CacheKey,value:unknown):void;
  getQueryData<T=unknown>(key:CacheKey):T|undefined;
  fetchQuery(options:{queryKey:CacheKey;queryFn:(context:{signal:AbortSignal})=>Promise<unknown>}):Promise<unknown>;
  isFetching():number;
  clear():void;
}
interface ReadObserver {
  subscribe(listener:()=>void):()=>void;
  refetch():Promise<unknown>;
  getCurrentResult():{isSuccess:boolean};
}
type ScopeProbePhase={phase:'checking'}|{phase:'verified';presented:()=>void}|{phase:'unavailable';retry:()=>void}|null;
type NoteCommand={client_command_id:string;expected_version:number;reason_code:'WORKBENCH_INTERNAL_NOTE';note:string;external_visible:false};
type ProgressCommand={client_command_id:string;expected_version:number;summary:string;estimated_at:null};
interface ScopeTestBundle {
  client:ScopeTestCache;
  useUiStore:{
    getState():{scopeRecovery:ScopeProbePhase;reset:()=>void};
    subscribe(listener:(state:{scopeRecovery:ScopeProbePhase})=>void):()=>void;
  };
  api:{
    addInternalNote(id:string,command:NoteCommand,csrf:string,signal:AbortSignal):Promise<unknown>;
    follow(item:{kind:'ticket';id:string},command:{client_command_id:string;canonical_item:{kind:'ticket';id:string};expected_follow_version:string;following:boolean},csrf:string,signal:AbortSignal):Promise<unknown>;
    bootstrap(signal:AbortSignal):Promise<{principal_id:string;roles:string[];csrf_token:string|null;session_ref?:string}>;
    board(column:'active',range:'recent',cursor:string|null,signal:AbortSignal):Promise<BoardPage>;
    detail(kind:'ticket',id:string,cursor:null,signal:AbortSignal):Promise<WorkbenchDetail>;
  };
  enterScopeReadRoute(client:ScopeTestCache):()=>void;
  subscribeWorkbenchInvalidation(client:ScopeTestCache):()=>void;
  attachScopeCommand<T>(client:ScopeTestCache,key:CacheKey,read:()=>T|null,restore:(value:T)=>void):()=>void;
  conversations:{control(id:string,action:string,command:{client_command_id:string;expected_row_version:number},csrf:string,signal:AbortSignal):Promise<unknown>};
  purgeDrafts(filter:{principal:string;reason:'revoked'|'logout-unknown';session_ref?:string}):Promise<void>;
  pendingSubmission<T>(intent:T|null,idOf:(intent:T)=>string,receiptId:string|null,retain:boolean):{id:string;command:T|null}|null;
  progress:{publish(id:string,input:ProgressCommand,csrf:string,signal:AbortSignal):Promise<unknown>;receipt(id:string,uuid:string,signal:AbortSignal):Promise<{state:string}>};
  purged:{principal:string;kind?:string;id?:string;purpose?:string}[];
  withScopeProof<T>(signal:AbortSignal,read:()=>Promise<T>,repeat?:boolean,resource?:string):Promise<T>;
  ApiError:new(status:number,code:string)=>Error;
  readServiceCatalog(signal:AbortSignal):Promise<WorkbenchServiceCatalog>;
  QueryObserver:new(client:ScopeTestCache,options:object)=>ReadObserver;
  InfiniteQueryObserver:new(client:ScopeTestCache,options:object)=>ReadObserver&{fetchNextPage():Promise<unknown>};
}

async function scopeTestRuntime(t:TestContext):Promise<ScopeTestBundle>{
  // Load the production QueryClient, error dispatch and transport in the same module graph.
  const {build}=await import('vite'),root=process.env.TS_MIGRATION_TEST_SOURCE_ROOT??process.cwd();
  const probe=root+'/scope-proof-test-entry.ts';
  const result=await build({root,configFile:false,logLevel:'error',plugins:[{
    name:'scope-proof-test-entry',enforce:'pre',resolveId:(id,importer)=>{
      if(id===probe||id===probe+'-drafts')return id;
      return id==='../features/drafts/encrypted-drafts'&&importer?.endsWith('/app/authorization.ts')?probe+'-drafts':null;
    },
    load:id=>id===probe+'-drafts'?`import {purgeDrafts as purge} from '/app/pc-admin/src/features/drafts/encrypted-drafts.ts';
      export {bindDraftLogin,subscribeDrafts} from '/app/pc-admin/src/features/drafts/encrypted-drafts.ts';
      export const purged=[];export function purgeDrafts(filter,...options){purged.push(filter);return purge(filter,...options);}`:id===probe?`import {createWorkbenchQueryClient} from '/app/pc-admin/src/app/authorization.ts';
      export const client=createWorkbenchQueryClient();
      export {enterScopeReadRoute,subscribeWorkbenchInvalidation} from '/app/pc-admin/src/app/authorization.ts';
      export {purgeDrafts} from '/app/pc-admin/src/features/drafts/encrypted-drafts.ts';
      export {webReportApi as progress} from '/app/pc-admin/src/features/web-report/client.ts';
      export {pendingSubmission,attachScopeCommand} from '/app/pc-admin/src/app/scope-command.ts';
      export {conversations} from '/app/pc-admin/src/features/conversations/client.ts';
      export {purged} from '${probe}-drafts';
      export {useUiStore} from '/app/pc-admin/src/app/ui-store.ts';
      export {api,ApiError,withScopeProof} from '/app/pc-admin/src/api/client.ts';
      export {readServiceCatalog} from '/app/pc-admin/src/features/board-filters/client.ts';
      export {QueryObserver,InfiniteQueryObserver} from '@tanstack/react-query';`:null,
  }],build:{write:false,minify:false,lib:{entry:probe,formats:['es']}}});
  const output=Array.isArray(result)?result[0]:result;
  assert.ok(output&&'output' in output);
  const entry=output.output.find(file=>file.type==='chunk'&&file.isEntry);
  assert.ok(entry?.type==='chunk'&&entry.imports.length===0);
  const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:new EventTarget(),configurable:true});
  t.after(()=>{if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else Reflect.deleteProperty(globalThis,'window');});
  const bundle:ScopeTestBundle=await import('data:text/javascript;base64,'+Buffer.from(entry.code).toString('base64')+'#'+randomUUID());
  bundle.useUiStore.getState().reset();bundle.purged.length=0;
  bundle.client.setQueryDefaults([],{gcTime:Infinity});
  t.after(()=>bundle.client.clear());
  return bundle;
}

test('scope recovery restarts live board and catalog observers once and retains the original item intent',async t=>{
  const {client,api,ApiError,withScopeProof,useUiStore,readServiceCatalog,QueryObserver,InfiniteQueryObserver}=await scopeTestRuntime(t);
  const actor='cccccccc-cccc-4ccc-8ccc-cccccccccccc',ticket='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const board=['board',actor,'active','recent'],catalog=['workbench-service-catalog',actor,null],detail=['detail',actor,'ticket',ticket];
  const pending=['personal-read-command',actor,'ticket',ticket,'message:synthetic','1'],command={client_command_id:'dddddddd-dddd-4ddd-8ddd-dddddddddddd'};
  const initial={principal_id:actor,roles:['ADMIN'],csrf_token:'synthetic-session-one'},fresh={...initial,roles:['HANDLER']};
  let releaseBootstrap:()=>void=()=>{throw new Error('bootstrap did not start');};
  let bootstraps=0,bootstrapUnavailable=false,replacement=false;
  t.mock.method(api,'bootstrap',async()=>{
    if(++bootstraps===1)await new Promise<void>(resolve=>{releaseBootstrap=()=>{resolve();};});
    if(bootstrapUnavailable)throw new Error('session recheck unavailable');
    return replacement?{...fresh,csrf_token:'different-synthetic-session'}:fresh;
  });
  const json=(value:unknown,status=200)=>Response.json(value,{status});
  const mismatch=()=>json({error:{code:'P2_016_SCOPE_SNAPSHOT_CHANGED',retryable:true}},403);
  const calls:string[]=[];
  let detailReads=0,detailDenied=false,boardFails=false,catalogFails=false;
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0])=>{
    const url=new URL(String(input),'https://example.invalid');calls.push(url.pathname+url.search);
    if(url.pathname.endsWith('/service-catalog'))return catalogFails?mismatch():json({schema_version:1,catalog_version:'new',categories:[]});
    if(url.pathname.startsWith('/api/workbench/items/')){
      if(detailDenied)return json({error:{code:'P2_016_NOT_FOUND'}},404);
      if(++detailReads===1)return mismatch();
      return json({item:retainedTicket,description:'visible',records:[],next_cursor:null,responsibility:{ticket_assignee_name:null,conversation_assignees:[]}});
    }
    if(bootstraps===0||boardFails)return mismatch();
    return json({items:[],next_cursor:null,column:'active',range:{mode:'recent',from:'2026-11-01 00:00:00',until:'2026-11-03 00:00:00',timezone:'Asia/Shanghai'}});
  });
  const wait=async(condition:()=>boolean)=>{for(let i=0;i<100&&!condition();i++)await new Promise<void>(resolve=>setImmediate(resolve));assert.ok(condition());};
  client.setQueryData(['session'],initial);client.setQueryData(pending,command);
  client.setQueryData(board,{pages:[{items:['old-role-only'],next_cursor:'old-cursor'}],pageParams:[null]});
  client.setQueryData(catalog,{catalog_version:'old'});
  const opts={queryKey:board,initialPageParam:null,refetchOnMount:false,queryFn:({signal,pageParam}:{signal:AbortSignal;pageParam:string|null})=>api.board('active','recent',pageParam,signal),
    getNextPageParam:(page:{next_cursor:string|null})=>page.next_cursor};
  // Mirror the Session boundary. Its verified render creates observers from the
  // newly published bootstrap; removing a presentation also removes its subscriptions.
  const session=new QueryObserver(client,{queryKey:['session'],enabled:false});
  const stopSession=session.subscribe(()=>{});
  const makePages=()=>new InfiniteQueryObserver(client,opts);
  const makeDirectory=()=>new QueryObserver(client,{queryKey:catalog,refetchOnMount:false,queryFn:({signal}:{signal:AbortSignal})=>readServiceCatalog(signal)});
  const readDetail=({signal}:{signal:AbortSignal})=>api.detail('ticket',ticket,null,signal);
  const makeItem=()=>new QueryObserver(client,{queryKey:detail,queryFn:readDetail,refetchOnMount:false});
  let pages=makePages(),directory=makeDirectory(),item=makeItem(),showItem=false;
  let stops=[pages.subscribe(()=>{}),directory.subscribe(()=>{})];
  const stopPresentation=()=>{for(const stop of stops.splice(0))stop();};
  const stopUi=useUiStore.subscribe(({scopeRecovery})=>{
    if(scopeRecovery?.phase==='checking')stopPresentation();
    if(scopeRecovery?.phase==='verified'){
      pages=makePages();directory=makeDirectory();
      stops.push(pages.subscribe(()=>{}),directory.subscribe(()=>{}));
      if(showItem){item=makeItem();stops.push(item.subscribe(()=>{}));}
      scopeRecovery.presented();
    }
  });
  t.after(()=>{stopUi();stopPresentation();stopSession();client.clear();});
  void pages.fetchNextPage();
  await wait(()=>bootstraps===1);
  assert.equal(client.getQueryData(board),undefined);assert.equal(client.getQueryData(catalog),undefined);
  assert.deepEqual(client.getQueryData(pending),command);
  releaseBootstrap();
  await wait(()=>useUiStore.getState().scopeRecovery===null&&pages.getCurrentResult().isSuccess&&directory.getCurrentResult().isSuccess);
  assert.deepEqual(client.getQueryData(['session']),fresh);assert.deepEqual(client.getQueryData(pending),command);
  assert.deepEqual(client.getQueryData<{pageParams:unknown[]}>(board)?.pageParams,[null]);
  assert.equal(calls.filter(value=>value.includes('cursor=old-cursor')).length,1);
  assert.equal(bootstraps,1);
  // A second straddle now affects an already cached detail. Only its fresh READ can restore it.
  await wait(()=>!client.isFetching());
  client.setQueryData(detail,{description:'old'});
  showItem=true;item=makeItem();stops.push(item.subscribe(()=>{}));
  void item.refetch();
  await wait(()=>detailReads===2&&item.getCurrentResult().isSuccess);
  assert.equal(client.getQueryData<WorkbenchDetail>(detail)?.description,'visible');
  assert.deepEqual(client.getQueryData(pending),command);
  assert.equal(bootstraps,2);
  showItem=false;
  // Same-principal genuine item denial still invokes the production exact cleanup.
  detailDenied=true;
  await assert.rejects(client.fetchQuery({queryKey:detail,queryFn:({signal}:{signal:AbortSignal})=>api.detail('ticket',ticket,null,signal)}),{status:404});
  await wait(()=>client.getQueryData(pending)===undefined);
  assert.deepEqual(client.getQueryData(['session']),fresh);
  // Two consecutive scope-only responses exhaust the single board restart and reach session cleanup.
  await wait(()=>!client.isFetching());
  boardFails=true;void pages.refetch();
  await wait(()=>client.getQueryData(['session'])===undefined);
  assert.equal(bootstraps,3);
  // A catalog straddle with an unverifiable bootstrap must fail closed, even for direct reads.
  client.setQueryData(['session'],initial);client.setQueryData(pending,command);
  catalogFails=true;bootstrapUnavailable=true;
  await assert.rejects(readServiceCatalog(new AbortController().signal),/session recheck unavailable/);
  assert.deepEqual(client.getQueryData(['session']),initial);
  assert.deepEqual(client.getQueryData(pending),command);
  assert.equal(bootstraps,4);
  const failed=useUiStore.getState().scopeRecovery;
  assert.equal(failed?.phase,'unavailable');
  await assert.rejects(readServiceCatalog(new AbortController().signal),/SCOPE_RECHECK_REQUIRED/);
  assert.equal(bootstraps,4,'only an explicit retry can leave the failure screen');
  assert.ok(failed?.phase==='unavailable');
  catalogFails=false;boardFails=false;bootstrapUnavailable=false;
  failed.retry();
  await wait(()=>bootstraps===5&&useUiStore.getState().scopeRecovery===null);
  assert.deepEqual(client.getQueryData(pending),command);
  assert.deepEqual(client.getQueryData(['session']),fresh);

  catalogFails=true;replacement=true;
  await assert.rejects(readServiceCatalog(new AbortController().signal),{status:403});
  assert.equal(client.getQueryData(['session']),undefined,'same actor in a replacement session must enter anew');
  assert.equal(client.getQueryData(pending),undefined);

  stopUi();stopPresentation();stopSession();
  useUiStore.getState().reset();
  // A role-derived search key changes as React mounts the verified presentation.
  // Leaving search during that handoff must retire the old operation's retry budget.
  client.setQueryData(['session'],initial);
  const host=new QueryObserver(client,{queryKey:['session'],enabled:false}),offHost=host.subscribe(()=>{});
  let enterSearch=true,failNext=true,offSearch:()=>void=()=>{};
  let finishCheck:()=>void=()=>{throw new Error('bootstrap has not started');};
  let checks=0;
  t.mock.method(api,'bootstrap',async()=>{
    checks++;
    await new Promise<void>(resolve=>{finishCheck=resolve;});
    return fresh;
  });
  const dispatched:string[]=[];
  const openSearch=()=>{
    const scope=client.getQueryData<typeof initial>(['session']);
    assert.ok(scope);
    const role=scope.roles.join(',');
    const observer=new QueryObserver(client,{queryKey:['board',actor,'search','criteria',null,'expiry',role],queryFn:({signal}:{signal:AbortSignal})=>
      withScopeProof(signal,async()=>{
        dispatched.push(role);
        if(failNext){failNext=false;throw new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED');}
        return role;
      })});
    offSearch=observer.subscribe(()=>{});
    return observer;
  };
  const stopSearchUi=useUiStore.subscribe(({scopeRecovery})=>{
    if(scopeRecovery?.phase==='checking')offSearch();
    if(scopeRecovery?.phase==='verified'){
      if(enterSearch)openSearch();
      scopeRecovery.presented();
    }
  });
  try{
    openSearch();await wait(()=>checks===1);finishCheck();
    await wait(()=>useUiStore.getState().scopeRecovery===null);
    assert.deepEqual(dispatched,['ADMIN','HANDLER']);
    offSearch();failNext=true;openSearch();await wait(()=>checks===2);
    enterSearch=false;finishCheck();
    await wait(()=>useUiStore.getState().scopeRecovery===null);
    assert.deepEqual(dispatched,['ADMIN','HANDLER','HANDLER']);
    enterSearch=true;failNext=true;openSearch();await wait(()=>checks===3);finishCheck();
    await wait(()=>useUiStore.getState().scopeRecovery===null);
    assert.deepEqual(dispatched,['ADMIN','HANDLER','HANDLER','HANDLER','HANDLER']);
    assert.deepEqual(client.getQueryData(['session']),fresh);
  }finally{stopSearchUi();offSearch();offHost();}

  // A read-only cookie may lack CSRF. Its persisted session reference still
  // distinguishes two logins, including a cookie change during response delivery.
  const originalLogin={...initial,csrf_token:null,session_ref:'a'.repeat(64)};
  const newLogin={...originalLogin,session_ref:'b'.repeat(64)};
  client.clear(); // Begin the independent cookie-login scenario.
  client.setQueryData(['session'],originalLogin);client.setQueryData(pending,command);
  let rechecked=newLogin;
  let midway=false;
  const previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),browserDocument={cookie:''};
  Object.defineProperty(globalThis,'document',{configurable:true,value:browserDocument});
  t.after(()=>{if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document');});
  t.mock.method(api,'bootstrap',async()=>{
    if(midway)browserDocument.cookie='__Host-wecom_workbench_csrf=synthetic-new-login';
    return rechecked;
  });
  let refuse=true;
  const protectedRead=()=>withScopeProof(new AbortController().signal,async()=>{
    if(refuse){refuse=false;throw new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED');}
    return 'readable';
  });
  rechecked=originalLogin;
  assert.equal(await protectedRead(),'readable');
  assert.deepEqual(client.getQueryData(pending),command);
  midway=true;refuse=true;
  await assert.rejects(protectedRead(),/WORKBENCH_SESSION_BINDING_CHANGED/);
  assert.deepEqual(client.getQueryData(pending),command,'an unverified response keeps the gate closed');
  const again=useUiStore.getState().scopeRecovery;assert.ok(again?.phase==='unavailable');
  rechecked=newLogin;midway=false;again.retry();
  await wait(()=>client.getQueryData(['session'])===undefined);
  assert.equal(client.getQueryData(pending),undefined,'a confirmed replacement purges the original UUID');

});

const scopeActor='cccccccc-cccc-4ccc-8ccc-cccccccccccc',scopeTicket=retainedTicket.id;
const cookieSession={principal_id:scopeActor,roles:['ADMIN'],csrf_token:'synthetic-A'};
const scopeCommand=['personal-read-command',scopeActor,'ticket',scopeTicket,'opaque-ref','1'];
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function untilScope(condition:()=>boolean){
  for(let i=0;i<100&&!condition();i++)await tick();
  assert.ok(condition());
}

test('draft refresh cannot publish a replacement login over the session owning pending state',async t=>{
  const {client,api,ApiError,withScopeProof,purged,useUiStore}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);
  client.setQueryData(scopeCommand,'old-command');
  assert.throws(()=>client.setQueryData(['session'],{...cookieSession,csrf_token:'synthetic-B'}),{status:403});
  assert.equal(client.getQueryData(['session']),undefined);
  assert.equal(client.getQueryData(scopeCommand),undefined);
  assert.ok(purged.some(row=>row.principal===scopeActor&&!row.kind));

  await tick();useUiStore.getState().reset();client.setQueryData(['session'],cookieSession);
  let release:undefined|(()=>void);
  t.mock.method(api,'bootstrap',async()=>{await new Promise<void>(resolve=>{release=resolve;});return cookieSession;});
  const pending=assert.rejects(withScopeProof(new AbortController().signal,()=>Promise.reject(new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED'))));
  await untilScope(()=>release!==undefined);
  const replacement=randomUUID();
  assert.throws(()=>client.setQueryData(['session'],{...cookieSession,principal_id:replacement}),{status:403});
  assert.ok(release);release();await pending;
  assert.deepEqual(purged.map(row=>row.principal),[scopeActor,scopeActor]);
});

test('cross-tab unknown logout aborts held recovery even when the old cookie still works',async t=>{
  const {client,api,ApiError,withScopeProof,subscribeWorkbenchInvalidation,useUiStore}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);client.setQueryData(scopeCommand,'old-command');
  const unsubscribe=subscribeWorkbenchInvalidation(client),peer=new BroadcastChannel('wecom-workbench-drafts-v1');
  t.after(()=>{unsubscribe();peer.close();});
  let signal:AbortSignal|undefined,release=()=>{};
  t.mock.method(api,'bootstrap',async(input:AbortSignal)=>{
    signal=input;await new Promise<void>(resolve=>{release=resolve;});return cookieSession;
  });
  const refused=()=>Promise.reject(new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED'));
  const pending=assert.rejects(withScopeProof(new AbortController().signal,refused));
  await untilScope(()=>Boolean(signal));
  assert.equal(useUiStore.getState().scopeRecovery?.phase,'checking');
  peer.postMessage({principal:scopeActor,reason:'logout-unknown'});
  await untilScope(()=>signal?.aborted===true);
  release();await pending;await tick();
  assert.equal(useUiStore.getState().scopeRecovery,null);
  assert.equal(client.getQueryData(['session']),undefined);
  assert.equal(client.getQueryData(scopeCommand),undefined);
});

test('delayed associated detail consumes its one restart after commit; route abandonment retires it',async t=>{
  const {client,api,enterScopeReadRoute,useUiStore,QueryObserver}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);
  const offSession=new QueryObserver(client,{queryKey:['session'],enabled:false}).subscribe(()=>{});
  let release=()=>{},checks=0;
  t.mock.method(api,'bootstrap',async()=>{checks++;await new Promise<void>(resolve=>{release=resolve;});return cookieSession;});
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0])=>{
    assert.equal(new URL(String(input),'https://example.invalid').pathname,'/api/workbench/items/ticket/'+scopeTicket);
    return Response.json({error:{code:'P2_016_SCOPE_SNAPSHOT_CHANGED',retryable:true}},{status:403});
  });
  const read=(signal:AbortSignal)=>api.detail('ticket',scopeTicket,null,signal);
  let leave=enterScopeReadRoute(client);
  t.after(()=>{leave();offSession();});
  for(const abandoned of [false,true]){
    const before=checks,request=new AbortController();
    const first=assert.rejects(read(request.signal));
    await untilScope(()=>checks===before+1);
    request.abort();release();await first;
    const restored=useUiStore.getState().scopeRecovery;assert.ok(restored?.phase==='verified');restored.presented();
    await tick(); // Chat mounts the associated Ticket only after its own GET.
    if(abandoned){leave();leave=enterScopeReadRoute(client);}
    const delayed=assert.rejects(read(new AbortController().signal),{code:'P2_016_SCOPE_SNAPSHOT_CHANGED'});
    if(abandoned){await untilScope(()=>checks===before+2);release();}
    await delayed;assert.equal(checks,before+(abandoned?2:1));
    const finished=useUiStore.getState().scopeRecovery;if(finished?.phase==='verified')finished.presented();
  }
});

test('a retained conversation can replay the unknown transfer with its original UUID and payload after Ticket recovery',async t=>{
  const {client,api,ApiError,attachScopeCommand,withScopeProof,conversations}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);
  const conversation=randomUUID(),controlKey=['scope-command',scopeActor,'conversation',conversation,'control'];
  const transfer={action:'transfer',command:{client_command_id:randomUUID(),expected_row_version:7,target_principal_id:randomUUID(),force:true,reason_code:'ON_CALL'}};
  const posts:{path:string;uuid:string|null;version:string|null;body:unknown}[]=[];
  t.mock.method(globalThis,'fetch',async(path:string,init:RequestInit)=>{
    const headers=new Headers(init.headers);
    posts.push({path,uuid:headers.get('idempotency-key'),version:headers.get('if-match'),body:init.body});
    if(posts.length===1)throw new Error('response lost after transfer');
    return Response.json({ok:true});
  });
  const submit=(attempt:typeof transfer)=>conversations.control(conversation,attempt.action,attempt.command,cookieSession.csrf_token,new AbortController().signal);
  await assert.rejects(submit(transfer));
  const old=attachScopeCommand(client,controlKey,()=>transfer,()=>assert.fail('new controller'));
  let release=()=>{};
  t.mock.method(api,'bootstrap',async()=>{await new Promise<void>(resolve=>{release=resolve;});return cookieSession;});
  let reads=0;
  const retained=withScopeProof(new AbortController().signal,async()=>{
    if(++reads===1)throw new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED');
    return retainedTicket;
  });
  await untilScope(()=>client.getQueryData(controlKey)!==undefined);
  old();await tick();release();
  assert.equal(await retained,retainedTicket);
  const restored:typeof transfer[]=[];
  const off=attachScopeCommand<typeof transfer>(client,controlKey,()=>null,value=>restored.push(value));
  t.after(off);
  assert.equal(posts.length,1);
  const [retry]=restored;assert.ok(retry);
  await submit(retry);
  const expected={path:'/api/workbench/conversations/'+conversation+'/transfer',uuid:transfer.command.client_command_id,version:'"7"',body:JSON.stringify(transfer.command)};
  assert.deepEqual(posts,[expected,expected]);
});

test('a genuine Ticket denial after scope recovery purges the associated Review draft',async t=>{
  const {client,api,ApiError,withScopeProof,purged}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);
  const review=randomUUID(),association=['manual-review',scopeActor,'ticket',scopeTicket,review];
  client.setQueryData(association,{text:'old review material'});
  t.mock.method(api,'bootstrap',async()=>cookieSession);
  let boardReads=0;
  await withScopeProof(new AbortController().signal,async()=>{
    if(++boardReads===1)throw new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED');
    return [];
  });
  assert.equal(boardReads,2);
  assert.equal(purged.length,0);
  assert.equal(client.getQueryData(association),undefined);
  await assert.rejects(client.fetchQuery({queryKey:['detail',scopeActor,'ticket',scopeTicket],queryFn:()=>Promise.reject(new ApiError(404,'P2_016_NOT_FOUND'))}),{status:404});
  await untilScope(()=>purged.some(row=>row.kind==='review'&&row.id===review&&row.purpose==='manual-review'));
  assert.deepEqual(purged.map(row=>row.id),[scopeTicket,review]);
});

test('bootstrap principal lookup distinguishes storage failure from confirmed non-admission',async()=>{
  const {createP2016TicketQuery}=await import('../app/server/src/p2-016-ticket-query.mjs');
  const query=createP2016TicketQuery({enabled:true,pool:{query:async()=>{throw new Error('synthetic lookup timeout');}}});
  await assert.rejects(query.principal({principal_id:scopeActor}),{status:503,code:'WORKBENCH_STORAGE_FAILED'});
  await assert.rejects(query.principal({principal_id:'invalid'}),{status:403,code:'P2_016_FORBIDDEN'});
  const absent=createP2016TicketQuery({enabled:true,pool:{query:async()=>({command:'SELECT',oid:0,fields:[],rowCount:0,rows:[]})}});
  await assert.rejects(absent.principal({principal_id:scopeActor}),{status:403,code:'P2_016_FORBIDDEN'});
});

test('catalog retry exhausts locally, clears old catalog data and preserves the verified login and Ticket UUID',async t=>{
  const {client,api,enterScopeReadRoute,readServiceCatalog}=await scopeTestRuntime(t);
  const key=['workbench-service-catalog',scopeActor,null],controller=new AbortController();
  const leave=enterScopeReadRoute(client);t.after(leave);
  client.setQueryData(['session'],cookieSession);client.setQueryData(scopeCommand,'original');
  client.setQueryData(key,{catalog_version:'old'});
  let reads=0,checks=0,release:undefined|(()=>void);
  t.mock.method(globalThis,'fetch',async()=>{reads++;return Response.json({error:{code:'P2_016_SCOPE_SNAPSHOT_CHANGED',retryable:true}},{status:403});});
  t.mock.method(api,'bootstrap',async()=>{checks++;await new Promise<void>(resolve=>{release=resolve;});return cookieSession;});
  const first=assert.rejects(readServiceCatalog(controller.signal));
  await untilScope(()=>release!==undefined);
  assert.equal(client.getQueryData(key),undefined);
  controller.abort();assert.ok(release);release();await first;
  await assert.rejects(client.fetchQuery({queryKey:key,queryFn:({signal})=>readServiceCatalog(signal)}),{status:403});
  assert.deepEqual({reads,checks},{reads:2,checks:1});
  assert.equal(client.getQueryData(key),undefined);
  assert.deepEqual(client.getQueryData(['session']),cookieSession);
  assert.equal(client.getQueryData(scopeCommand),'original');
});

function mockBrowserStorage(t:TestContext,value:object|undefined){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB'),secure=Object.getOwnPropertyDescriptor(globalThis,'isSecureContext');
  Object.defineProperty(globalThis,'indexedDB',{value,configurable:true});Object.defineProperty(globalThis,'isSecureContext',{value:true,configurable:true});
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else Reflect.deleteProperty(globalThis,'indexedDB');
    if(secure)Object.defineProperty(globalThis,'isSecureContext',secure);else Reflect.deleteProperty(globalThis,'isSecureContext');
  });
}

test('the old login cannot delete the replacement login’s stored rows or deliver revocation into its workbench',async t=>{
  const old=await scopeTestRuntime(t),fresh=await scopeTestRuntime(t);
  const loginA={...cookieSession,session_ref:'a'.repeat(64)},loginB={...cookieSession,session_ref:'b'.repeat(64)};
  old.client.setQueryData(['session'],loginA);fresh.client.setQueryData(['session'],loginB);
  fresh.client.setQueryData(scopeCommand,'B-uuid');
  const off=fresh.subscribeWorkbenchInvalidation(fresh.client),peer=new BroadcastChannel('wecom-workbench-drafts-v1');
  t.after(()=>{off();peer.close();});
  const received=new Promise<unknown>(resolve=>{peer.onmessage=event=>resolve(event.data);});
  // The transaction must read the recorded login before touching either bounded store or the epoch.
  let commits=0;
  const touched:string[]=[];
  mockBrowserStorage(t,{databases:async()=>[{name:'wecom-workbench-drafts-v1'}],open(_name:string,version:number){
    assert.equal(version,3);
    const request={onsuccess:()=>{},result:{close(){},transaction(){
      const tx={oncomplete:()=>{},objectStore(name:string){
        touched.push(name);assert.equal(name,'control');
        return {get(key:string){
          assert.equal(key,'login:'+scopeActor);
          const read={onsuccess:()=>{},result:loginB.session_ref};
          queueMicrotask(()=>{read.onsuccess();commits++;tx.oncomplete();});return read;
        }};
      }};return tx;
    }}};
    queueMicrotask(()=>request.onsuccess());return request;
  }});
  assert.throws(()=>old.client.setQueryData(['session'],loginB),{status:403});
  assert.deepEqual(await received,{principal:scopeActor,reason:'revoked',session_ref:loginA.session_ref});
  await untilScope(()=>commits===1);await tick();
  assert.deepEqual(touched,['control']);
  assert.deepEqual(fresh.client.getQueryData(['session']),loginB);
  assert.equal(fresh.client.getQueryData(scopeCommand),'B-uuid');
});

test('production logout-unknown reaches a held bootstrap before draft storage exists or when storage fails',async t=>{
  const sending=await scopeTestRuntime(t),peer=await scopeTestRuntime(t);
  const login={...cookieSession,session_ref:'d'.repeat(64)};
  const off=peer.subscribeWorkbenchInvalidation(peer.client);t.after(off);
  for(const fails of [false,true]){
    mockBrowserStorage(t,fails?undefined:{databases:async()=>[]});
    peer.useUiStore.getState().reset();
    peer.client.setQueryData(['session'],login);peer.client.setQueryData(scopeCommand,'old');
    sending.client.setQueryData(['session'],login);
    let held:AbortSignal|undefined,release=()=>{};
    const bootstrap=t.mock.method(peer.api,'bootstrap',async(signal:AbortSignal)=>{
      held=signal;await new Promise<void>(resolve=>{release=resolve;});return login;
    });
    const pending=assert.rejects(peer.withScopeProof(new AbortController().signal,()=>Promise.reject(new peer.ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED'))));
    await untilScope(()=>Boolean(held));
    const purge=sending.purgeDrafts({principal:scopeActor,reason:'logout-unknown'});
    if(fails)await assert.rejects(purge,/DRAFT_STORAGE_UNAVAILABLE/);else await purge;
    await untilScope(()=>held?.aborted===true);release();await pending;
    assert.equal(peer.client.getQueryData(['session']),undefined);assert.equal(peer.client.getQueryData(scopeCommand),undefined);
    bootstrap.mock.restore();
  }
});

test('Item Follow interrupted before dispatch makes no POST and hands off no receipt ID',async t=>{
  const {api,client,pendingSubmission,withScopeProof,ApiError,attachScopeCommand}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);t.mock.method(api,'bootstrap',async()=>cookieSession);
  const item={kind:'ticket' as const,id:scopeTicket},command={client_command_id:randomUUID(),canonical_item:item,following:true,expected_follow_version:'0'};
  let posts=0;
  t.mock.method(globalThis,'fetch',async()=>{posts++;throw new Error('synthetic lost response');});
  const capture=()=>pendingSubmission(command,value=>value.client_command_id,null,false);
  const key=['scope-command',scopeActor,'ticket',scopeTicket,'follow'];
  const off=attachScopeCommand(client,key,capture,()=>assert.fail());
  const stopped=new AbortController();
  let reads=0;
  await withScopeProof(new AbortController().signal,async()=>{
    if(++reads===1)throw new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED');
    return retainedTicket;
  });
  off();stopped.abort();
  assert.equal(client.getQueryData(key),undefined);
  assert.equal(capture(),null);
  await assert.rejects(api.follow(item,command,cookieSession.csrf_token,stopped.signal));
  assert.equal(posts,0);assert.equal(capture(),null);
  await assert.rejects(api.follow(item,command,cookieSession.csrf_token,new AbortController().signal));
  assert.equal(posts,1);assert.deepEqual(capture(),{id:command.client_command_id,command:null});
});

test('memory-only note and public progress retain their exact explicit replay across a scope recovery',async t=>{
  const {client,api,progress,attachScopeCommand,pendingSubmission,withScopeProof,ApiError}=await scopeTestRuntime(t);
  client.setQueryData(['session'],cookieSession);
  const note:NoteCommand={client_command_id:randomUUID(),expected_version:7,note:'synthetic private note',reason_code:'WORKBENCH_INTERNAL_NOTE',external_visible:false};
  const update:ProgressCommand={client_command_id:randomUUID(),expected_version:9,estimated_at:null,summary:'synthetic progress'};
  const requests:{path:string;id:string|null;body:unknown}[]=[];
  t.mock.method(globalThis,'fetch',async(path:string,init:RequestInit)=>{
    if(init.method!=='POST'){
      assert.ok(path.endsWith('/member-progress/commands/'+update.client_command_id));
      return Response.json({state:'UNKNOWN',client_command_id:update.client_command_id,ticket_id:scopeTicket});
    }
    requests.push({path,id:new Headers(init.headers).get('idempotency-key'),body:init.body});throw new Error('response lost');
  });
  t.mock.method(api,'bootstrap',async()=>cookieSession);
  const signal=new AbortController().signal;
  async function check<C extends {client_command_id:string}>(purpose:string,command:C,submit:(value:C)=>Promise<unknown>){
    const key=['scope-command',scopeActor,'ticket',scopeTicket,purpose];
    const capture=()=>pendingSubmission(command,value=>value.client_command_id,null,true);
    assert.equal(capture(),null);await assert.rejects(submit(command));
    const before=requests.length;
    const old=attachScopeCommand(client,key,capture,()=>assert.fail());
    let mismatch=true;
    await withScopeProof(signal,async()=>{if(mismatch){mismatch=false;throw new ApiError(403,'P2_016_SCOPE_SNAPSHOT_CHANGED');}return retainedTicket;});
    old();
    const restored:C[]=[];
    const off=attachScopeCommand<NonNullable<ReturnType<typeof capture>>>(client,key,()=>null,saved=>{assert.ok(saved.command);restored.push(saved.command);});
    off();assert.equal(requests.length,before);
    if(purpose==='member-progress')assert.equal((await progress.receipt(scopeTicket,command.client_command_id,signal)).state,'UNKNOWN');
    const [retry]=restored;assert.ok(retry);await assert.rejects(submit(retry));
    assert.equal(requests.length,before+1);assert.equal(requests[before]?.id,command.client_command_id);
    assert.deepEqual(requests[before],requests[before-1]);assert.equal(requests[before]?.body,JSON.stringify(command));
  }
  await check('internal-note',note,value=>api.addInternalNote(scopeTicket,value,cookieSession.csrf_token,signal));
  await check('member-progress',update,value=>progress.publish(scopeTicket,value,cookieSession.csrf_token,signal));
});
