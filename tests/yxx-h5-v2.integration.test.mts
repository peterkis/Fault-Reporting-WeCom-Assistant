import type {PostgresTransaction,PostgresQueryRow} from '../app/server/src/platform/postgres-pool.mjs';
import {createP2016ReporterTimeline} from '../app/server/src/p2-016-reporter-timeline.mjs';
import {assertP2016Schema} from './helpers/p2-016-schema-assert.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {IncomingMessage} from 'node:http';
import {Socket} from 'node:net';
import {withT24Fixture} from './helpers/t24-round-notification-fixture.mjs';
import {t11Http} from './helpers/t11-completion-fixture.mjs';
import {sourceFile} from './helpers/migration-roots.mjs';
import {createYxxSelfServiceStore} from '../app/server/src/yxx-self-service-store.mjs';
import {createYxxSelfServiceOrchestrator} from '../app/server/src/yxx-self-service-orchestrator.mjs';
import {createReportSets,boundedReportSet,createYxxSelfServiceQuery} from '../app/server/src/yxx-self-service-query.mjs';
import {createYxxSelfServiceAuthorization} from '../app/server/src/yxx-self-service-authorization.mjs';
import type {YxxMemberScope} from '../app/server/src/yxx-self-service-authorization.mjs';
import {createYxxH5Lifecycle} from '../app/server/src/yxx-h5-v2-lifecycle.mjs';
import {projectYxxH5Urge} from '../app/server/src/yxx-h5-realtime.mjs';
import {createWorkbenchReminders} from '../app/server/src/workbench-reminders.mjs';
import type {H5UrgeFact} from '../app/server/src/yxx-h5-v2-lifecycle.mjs';
import {createYxxH5Profile} from '../app/server/src/yxx-h5-v2-profile.mjs';
import {createYxxSelfServiceFeedback} from '../app/server/src/yxx-self-service-feedback.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {createThirdPartyStaffDirectoryStore} from '../app/server/src/p2-007-staff-directory-store.mjs';
import {migrateWorkbenchAuth} from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import {migrateThirdPartyStaffDirectory} from '../app/server/scripts/p2-007-migrate.mjs';
import {createYxxH5ProfileEnricher} from '../app/server/src/yxx-h5-v2-profile-enricher.mjs';
import type {H5ProfileMemberIdentity} from '../app/server/src/yxx-h5-v2-profile-enricher.mjs';
import {createThirdPartyReporterDirectory} from '../app/server/src/p2-007-third-party-reporter-directory.mjs';
import {createThirdPartyStaffDirectoryAdapter} from '../app/server/src/p2-007-third-party-staff-directory-adapter.mjs';
import {applicationRecipientProof} from '../app/server/src/yxx-application-member-auth.mjs';
import {migrateWorkbenchFollowUpSchedules} from '../app/server/scripts/workbench-follow-up-schedules-migrate.mjs';
import {migrateWorkbenchFollowUpDueSignals} from '../app/server/scripts/workbench-follow-up-due-migrate.mjs';
import {createWorkbenchWebReport} from '../app/server/src/workbench-web-report.mjs';
import {createWeb01WorkbenchQuery} from '../app/server/src/web01-workbench-query.mjs';
import {migrateTicketReporterProfiles} from '../app/server/scripts/ticket-reporter-profiles-migrate.mjs';
import {migrateTicketReporterSex} from '../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {createTicketReporterProfileWorker,readTicketReporterProfiles} from '../app/server/src/ticket-reporter-profiles.mjs';
import {createP2016TicketQuery} from '../app/server/src/p2-016-ticket-query.mjs';
import {createReporterPhoneDirectory} from '../app/server/src/workbench-reporter-phones.mjs';
import {createWorkbenchReporterDirectory} from '../app/server/src/workbench-reporter-directory.mjs';
import {insertClosureRecord,normalizeClosureInput} from '../app/server/src/service-closure-records.mjs';
import {appendTicketEvent} from '../app/server/src/p1-006-ticket-state-actions.mjs';

import {observeBlockedQuery} from './helpers/card42b-parent-prelock-timeout.mjs';
import {spyPool} from './helpers/card42a-sql-observer.mjs';
import {t25WebOrigin,t25Deliveries} from './helpers/t25-web-origin-fixture.mjs';

const secret='h5-v2-isolated-synthetic-secret-at-least-32-bytes';
const flags={YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true};
function scope():YxxMemberScope{return {scopeHash:createHash('sha256').update(randomUUID()).digest('hex') as YxxMemberScope['scopeHash'],sourceCorpScope:'h5-synthetic-corp',sourceAppScope:'h5-synthetic-app',proofRef:'tests/yxx-h5-v2'};}
const request=(description:string|null=null)=>({schema_version:2,client_command_id:randomUUID(),intent:'FAULT',description,location:{text:null,unknown:true},media_refs:[randomUUID()]});
const auth=(s:YxxMemberScope)=>({profile:'MEMBER_SELF_SERVICE',flags,write_flag:true,csrf_token:'h5-synthetic-csrf',canonical_reporter_binding:s.scopeHash,source_corp_scope:s.sourceCorpScope,source_app_scope:s.sourceAppScope,proof_ref:s.proofRef});

test('H5 signed reporter material survives source expiry and closed Ticket aging without changing the original snapshot',{timeout:240000},async()=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:new URL(f.databaseUrl).pathname.slice(1),mode:'apply'});
  const s=scope(),memberId='persistent-h5-member',store=createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true});
  const accepted=await store.accept({scope:s,input:{...request('永久保存合成H5报修'),media_refs:[]},notificationRecipient:{namespace:'APP_OPEN_USERID',member_id:memberId,proof_ref:applicationRecipientProof(secret,s,memberId),verified_epoch_ms:String(Date.now())}});
  await createYxxSelfServiceOrchestrator({pool:f.pool,profile:'MEMBER_SELF_SERVICE',featureFlags:flags,ruleEngine:{evaluate(){throw Error('NO_RULES_FOR_EXPLICIT_H5');}}}).processOne({requestRef:accepted.receipt.request_ref});
  const ticket=(await f.pool.query<{id:string;intake_id:string}>('SELECT t.id::text,t.source_intake_id::text AS intake_id FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE b.request_ref=$1',[accepted.receipt.request_ref])).rows[0];assert.ok(ticket);
  const original=(await f.pool.query('SELECT profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1',[ticket.intake_id])).rows[0];
  const future=Date.UTC(2046,0,1);
  await f.pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS 'SELECT ${future}::bigint'`);
  await f.pool.query(`CREATE OR REPLACE FUNCTION platform.local_now() RETURNS timestamp without time zone LANGUAGE sql STABLE AS 'SELECT platform.local_from_epoch_ms(${future}::bigint)'`);
  const applicationScope={corpId:s.sourceCorpScope,agentId:s.sourceAppScope,scopeSecret:secret};let calls=0;
  const directory=createWorkbenchReporterDirectory({botId:'different-bot',identityHmacKey:'isolated-h5-profile-identity-key',applicationScope,accessTokenProvider:async()=> 'synthetic-token',fetchImpl:async(input)=>{
   const url=new URL(input instanceof Request?input.url:String(input));assert.equal(url.origin,'https://qyapi.weixin.qq.com');calls++;
   if(url.pathname==='/cgi-bin/user/get'){assert.equal(url.searchParams.get('userid'),memberId);return Response.json({errcode:0,userid:memberId,status:1,enable:1,name:'永久H5合成报修人',department:[7]});}
   assert.equal(url.pathname,'/cgi-bin/department/get');return Response.json({errcode:0,department:{id:7,name:'永久H5合成科室'}});
  }});
  assert.equal((await directory.resolve({source_provider:'YIXIAOXIU_WEB',source_namespace:'APP_OPEN_USERID',reporter_external_id:memberId,reporter_identity_hash:s.scopeHash,source_corp_scope:s.sourceCorpScope,source_app_scope:s.sourceAppScope,recipient_proof:'wrong-proof'})).status,'NOT_FOUND');assert.equal(calls,0);
  const profiles=createTicketReporterProfileWorker({pool:f.pool,enabled:true,botId:'different-bot',identityHmacKey:'isolated-h5-profile-identity-key',directoryPort:directory,applicationScope});
  await profiles.runOnce();assert.equal(calls,2);
  const retained=(await readTicketReporterProfiles(f.pool,[ticket.id])).get(ticket.id);assert.equal(retained?.name,'永久H5合成报修人');assert.equal(retained?.department,'永久H5合成科室');assert.equal(retained?.source,'LATER_LOOKUP');
  assert.deepEqual((await f.pool.query('SELECT profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1',[ticket.intake_id])).rows[0],original);
  await f.pool.query("UPDATE pilot_ticket.ticket SET status='COMPLETED',terminal_at=platform.local_now(),terminal_epoch_ms=NULL WHERE id=$1",[ticket.id]);
  await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE intake_id=$1',[ticket.intake_id]);
  await profiles.runOnce();assert.equal(calls,2);
  const query=createWeb01WorkbenchQuery({pool:f.pool,query:f.runtime.query,reporterProfilesEnabled:true}),authContext={principal_id:f.principals[0]?.id??'',auth_method:'COOKIE' as const,expires_epoch_ms:String(future+600000)};
  const detail=await query.detail({authContext,kind:'ticket',id:ticket.id,cursor:null,limit:10});
  assert.equal(detail.item.reporter_name,'永久H5合成报修人');assert.equal(detail.item.reporter_department,'永久H5合成科室');assert.equal(detail.item.source,'PORTAL');assert.equal(detail.description,null,'expired source body is not restored with the necessary contact fields');
  const reports=createWorkbenchWebReport({pool:f.pool,query,ticketQuery:f.runtime.query,enabled:true,localTestProfile:true});
  try{assert.deepEqual(await reports.readReporterProfile(authContext,'ticket',ticket.id),{name:'永久H5合成报修人',department:'永久H5合成科室',source:'RETAINED_PROFILE'});}finally{await reports.close();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('H5 workbench reporter display uses signed source identity and rechecks READ after profile lookup',{timeout:240000},async()=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  const s=scope(),memberId='synthetic-reporter',store=createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true});
  const accepted=await store.accept({scope:s,input:{...request('合成资料展示'),media_refs:[]},notificationRecipient:{namespace:'APP_OPEN_USERID',member_id:memberId,proof_ref:applicationRecipientProof(secret,s,memberId),verified_epoch_ms:String(Date.now())}});
  const binding=(await f.pool.query<{id:string}>('SELECT intake_id::text AS id FROM intake.web_request_binding WHERE request_ref=$1',[accepted.receipt.request_ref])).rows[0];assert.ok(binding);
  const query=createWeb01WorkbenchQuery({pool:f.pool,query:f.runtime.query});
  const staff={principal_id:f.principals[0]?.id??'',auth_method:'COOKIE' as const,expires_epoch_ms:String(Date.now()+600000)};
  let calls=0,revoke=false;
  const reporterProfile={secret,corpId:s.sourceCorpScope,agentId:s.sourceAppScope,read:async(id:string)=>{
   calls++;assert.equal(id,memberId);if(revoke)await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE intake_id=$1::uuid',[binding.id]);
   return {openUserId:id,displayName:'合成李护士',departmentName:'合成内科',checkedEpochMs:String(Date.now())};
  }};
  const reports=createWorkbenchWebReport({pool:f.pool,query,ticketQuery:f.runtime.query,enabled:true,localTestProfile:true,reporterProfile});
  try{
   const before=(await f.pool.query('SELECT profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1::uuid',[binding.id])).rows;
   assert.deepEqual(await reports.readReporterProfile(staff,'intake',binding.id),{name:'合成李护士',department:'合成内科',source:'CURRENT_PROFILE'});
   assert.equal(calls,1);assert.deepEqual((await f.pool.query('SELECT profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1::uuid',[binding.id])).rows,before);
   reporterProfile.secret='different-synthetic-configuration-secret';
   assert.deepEqual(await reports.readReporterProfile(staff,'intake',binding.id),{name:null,department:null,source:'UNAVAILABLE'});assert.equal(calls,1);
   reporterProfile.secret=secret;
   revoke=true;await assert.rejects(reports.readReporterProfile(staff,'intake',binding.id),{status:404});
  }finally{await reports.close();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('H5 V2 real PostgreSQL intake, original UUID, lifecycle rounds, public progress and department privacy',{timeout:240000},async()=>{
  assert.ok(process.env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL is required; H5 integration is not a synthetic mock result');
  await withT24Fixture(async f=>{
    await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
    await migrateWorkbenchFollowUpSchedules({databaseUrl:f.databaseUrl,mode:'apply'});await migrateWorkbenchFollowUpDueSignals({databaseUrl:f.databaseUrl,mode:'apply'});
    await migrateWorkbenchAuth({...{databaseUrl:f.databaseUrl},mode:'apply'});await migrateThirdPartyStaffDirectory({...{databaseUrl:f.databaseUrl},mode:'apply'});
    const a=scope(),b=scope(),c=scope();let claimCount=0,claimFail=false;const urgeFacts:H5UrgeFact[]=[];
    const store=createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true,onBindMedia:async input=>{
      claimCount++;assert.equal(input.scope.scopeHash,a.scopeHash);assert.equal(input.refs.length,1);assert.match(input.submissionId,/^[a-f0-9-]{36}$/u);
      const binding=await input.transaction.query('SELECT 1 FROM intake.web_request_binding WHERE request_ref=$1 AND intake_id=$2::uuid',[input.requestRef,input.intakeId]);assert.equal(binding.rowCount,1);
      if(claimFail)throw Object.assign(new Error('YXX_MEDIA_CLAIM_FAILED'),{code:'YXX_MEDIA_CLAIM_FAILED'});
    }});
    const baseSessions=(await f.pool.query<{n:number}>('SELECT count(*)::integer AS n FROM conversation.session')).rows[0]?.n;
    const media=request(),accepted=await store.accept({scope:a,input:media});const ref=accepted.receipt.request_ref;
    const replay=await store.accept({scope:a,input:media});assert.equal(replay.replayed,true);assert.equal(replay.receipt.request_ref,ref);assert.equal(claimCount,1);
    await assert.rejects(store.accept({scope:a,input:{...media,intent:'CONTACT_REQUEST'}}),{code:'YXX_COMMAND_CONFLICT'});
    const raw=(await f.pool.query<{schema_version:number;safe_content:{description:null;media_refs:string[]}}>(`SELECT r.schema_version,s.safe_content FROM intake.web_command_receipt r JOIN intake.web_submission s ON s.command_receipt_id=r.id WHERE r.client_command_id=$1::uuid`,[media.client_command_id])).rows[0];
    assert.equal(raw?.schema_version,2);assert.equal(raw?.safe_content.description,null);assert.deepEqual(raw?.safe_content.media_refs,media.media_refs);
    claimFail=true;const failed=request();await assert.rejects(store.accept({scope:a,input:failed}),{code:'YXX_MEDIA_CLAIM_FAILED'});
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_command_receipt WHERE client_command_id=$1::uuid',[failed.client_command_id])).rowCount,0);claimFail=false;
    const contact=await store.accept({scope:b,input:{...request(),intent:'CONTACT_REQUEST',media_refs:[]}});
    const third=await store.accept({scope:c,input:{...request('合成跨科室隐私原文'),media_refs:[]}});
    const orchestrator=createYxxSelfServiceOrchestrator({pool:f.pool,profile:'MEMBER_SELF_SERVICE',featureFlags:flags,ruleEngine:{evaluate(){throw Error('H5_DECLARED_INTENT_MUST_NOT_CALL_RULES');}}});
    for(const receipt of [accepted.receipt,contact.receipt,third.receipt]){
      const result=await orchestrator.processOne({requestRef:receipt.request_ref});assert.equal(result.processed,true,JSON.stringify(result));const repeated=await orchestrator.processOne({requestRef:receipt.request_ref});assert.ok('replayed' in repeated);assert.equal(repeated.replayed,true);
    }
    const ticket=(await f.pool.query<{id:string;version:number;status:string}>(`SELECT t.id::text,t.version,t.status FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE b.request_ref=$1`,[ref])).rows[0];assert.ok(ticket);
    assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE b.request_ref=$1',[ref])).rowCount,1);
    assert.equal((await f.pool.query<{n:number}>('SELECT count(*)::integer AS n FROM conversation.session')).rows[0]?.n,baseSessions);
    const lifecycle=createYxxH5Lifecycle({pool:f.pool,scopeSecret:secret,enabled:true,onUrge:async fact=>{await projectYxxH5Urge(fact);urgeFacts.push(fact);}});
    const reminders=createWorkbenchReminders({pool:f.pool,query:f.runtime.query,enabled:true,webReportsEnabled:true});
    const reminderAuth={principal_id:f.principals[0]?.id,expires_epoch_ms:String(Date.now()+600000)};
    const baseline=await reminders.page({authContext:reminderAuth,parameters:new URLSearchParams()});
    const currentReminders=()=>reminders.page({authContext:reminderAuth,parameters:new URLSearchParams({after_event_id:baseline.as_of_event_id,baseline_token:baseline.baseline_token})});
    const hasCurrentUrge=async()=>(await currentReminders()).items.some(item=>item.reason==='RELATED_REPORT_URGE'&&item.canonical_item.kind==='ticket'&&item.canonical_item.id===ticket.id);
    const urge={schema_version:1,client_command_id:randomUUID(),expected_ticket_version:ticket.version};
    const urged=await lifecycle.urge({scope:a,requestRef:ref,input:urge});assert.equal(urged.purpose,'URGE');assert.equal(urgeFacts.length,1);
    assert.equal((await lifecycle.urge({scope:a,requestRef:ref,input:urge})).replayed,true);assert.equal(urgeFacts.length,1);
    const urgeEvent=(await f.pool.query<{source_type:string;source_id:string;event_type:string;aggregate_id:string;aggregate_version:string}>(`SELECT source_type,source_id,event_type,aggregate_id::text,aggregate_version::text FROM conversation.realtime_event WHERE publisher_name='YXX_H5_URGE' AND source_type='WEB_REPORT_URGE' AND source_id=$1 AND event_variant='URGED'`,[urgeFacts[0]?.urgeId])).rows[0];
    assert.deepEqual(urgeEvent,{source_type:'WEB_REPORT_URGE',source_id:urgeFacts[0]?.urgeId,event_type:'ticket.updated',aggregate_id:ticket.id,aggregate_version:String(ticket.version)});
    assert.equal((await f.pool.query("SELECT 1 FROM pilot_ticket.ticket_event WHERE event_type='ticket.report_urged' AND ticket_id=$1::uuid",[ticket.id])).rowCount,0);
    assert.deepEqual((await f.pool.query('SELECT version,status FROM pilot_ticket.ticket WHERE id=$1::uuid',[ticket.id])).rows[0],{version:ticket.version,status:ticket.status});
    await assert.rejects(lifecycle.urge({scope:a,requestRef:ref,input:{...urge,client_command_id:randomUUID()}}),{code:'YXX_URGE_RATE_LIMITED'});
    await assert.rejects(lifecycle.urge({scope:b,requestRef:ref,input:urge}),{code:'YXX_NOT_FOUND'});
    const receipt=await transactionP2016(f.pool,tx=>lifecycle.receipt(tx,a,ref,urge.client_command_id,'URGE'));assert.equal(receipt.state,'COMMITTED');
    assert.equal((await transactionP2016(f.pool,tx=>lifecycle.receipt(tx,a,ref,urge.client_command_id,'EVALUATION'))).state,'UNKNOWN');
    assert.equal((await lifecycle.activeForAuthorizedTickets([ticket.id])).get(ticket.id)?.active,true);
    const http=await t11Http(f),started=await http.start(ticket.id),actor=f.principals[0]?.id;assert.ok(actor);
    const afterFirstStart=(await lifecycle.activeForAuthorizedTickets([ticket.id])).get(ticket.id);assert.equal(afterFirstStart?.active,true);assert.equal(afterFirstStart?.count,1);
    assert.equal(await hasCurrentUrge(),true);
    await assert.rejects(lifecycle.urge({scope:a,requestRef:ref,input:{...urge,client_command_id:randomUUID(),expected_ticket_version:started.version}}),{code:'YXX_URGE_RATE_LIMITED'});
    const onAuthorize=async(tx:import('../app/server/src/platform/postgres-pool.mjs').PostgresTransaction)=>{const current=await f.runtime.query.authorizedTicket({authContext:{principal_id:actor},ticketId:ticket.id,transaction:tx});return current.ticket.assignee_id===actor;};
    const p={client_command_id:randomUUID(),expected_version:started.version,summary:'合成公开进度：正在修复打印服务。',estimated_at:null};
    const published=await lifecycle.publishPublicProgress({ticketId:ticket.id,actorPrincipalId:actor,input:p,onAuthorize});
    assert.equal(published.ticket_version,started.version+1);assert.equal((await lifecycle.publishPublicProgress({ticketId:ticket.id,actorPrincipalId:actor,input:p,onAuthorize})).replayed,true);
    await assert.rejects(lifecycle.publishPublicProgress({ticketId:ticket.id,actorPrincipalId:actor,input:{...p,summary:'different'},onAuthorize}),{code:'YXX_COMMAND_CONFLICT'});
    await assert.rejects(lifecycle.publishPublicProgress({ticketId:ticket.id,actorPrincipalId:f.outsider.id,input:{...p,client_command_id:randomUUID()},onAuthorize:async()=>true}),{code:'YXX_FORBIDDEN'});
    const current=await http.detail(ticket.id);assert.equal((await http.post(ticket.id,'complete',http.command(current))).status,200);
    assert.equal(await hasCurrentUrge(),false);
    const member={scope:a,write_flag:true,flags},detail=await transactionP2016(f.pool,tx=>lifecycle.context(tx,member,ref));
    assert.equal(detail.urge.active,false);assert.equal(detail.evaluation.can_evaluate,true);assert.equal(detail.public_progress?.summary,p.summary);assert.ok(detail.evaluation.completed_round_ref);assert.ok(detail.evaluation.ticket_version);
    const evaluation={schema_version:1,client_command_id:randomUUID(),expected_ticket_version:detail.evaluation.ticket_version,completed_round_ref:detail.evaluation.completed_round_ref,rating:5,comment:'合成评价'};
    assert.equal((await lifecycle.evaluate({scope:a,requestRef:ref,input:evaluation})).purpose,'EVALUATION');assert.equal((await lifecycle.evaluate({scope:a,requestRef:ref,input:evaluation})).replayed,true);
    await assert.rejects(lifecycle.evaluate({scope:a,requestRef:ref,input:{...evaluation,client_command_id:randomUUID()}}),{code:'YXX_EVALUATION_ALREADY_SUBMITTED'});
    const afterEvaluation=await http.detail(ticket.id);assert.equal(afterEvaluation.status,'COMPLETED');assert.equal(afterEvaluation.version,detail.evaluation.ticket_version);
    const progressReceipt=await lifecycle.publicProgressReceipt({ticketId:ticket.id,actorPrincipalId:actor,clientCommandId:p.client_command_id,onAuthorize:async tx=>{await f.runtime.query.authorizedTicket({authContext:{principal_id:actor},ticketId:ticket.id,transaction:tx});return true;}});assert.equal(progressReceipt.state,'COMMITTED');
    const feedback=createYxxSelfServiceFeedback({pool:f.pool,scopeSecret:secret});
    await feedback.accept({scope:a,requestRef:ref,input:{schema_version:1,client_command_id:randomUUID(),expected_ticket_version:evaluation.expected_ticket_version,completed_round_ref:evaluation.completed_round_ref,feedback:'STILL_UNRESOLVED'}});
    assert.equal((await http.detail(ticket.id)).status,'REOPENED');const reopenedContext=await transactionP2016(f.pool,tx=>lifecycle.context(tx,member,ref));assert.equal(reopenedContext.evaluation.can_evaluate,false);assert.equal(reopenedContext.urge.active,false);assert.equal(reopenedContext.urge.count,0);
    assert.equal(await hasCurrentUrge(),false);
    const directory=createThirdPartyStaffDirectoryStore({pool:f.pool}),version='d'.repeat(64);
    const members=[['provider-a','EMP-A','合成同事甲'],['provider-b','EMP-B','合成同事乙'],['provider-c','EMP-C','合成同事丙']].map(([id,employee,name])=>({provider_user_id:id as string,employee_id:employee as string,nickname:name as string,phone:null,provider_wecom_id:null}));
    await directory.publishSnapshot({source_scope:'FORMAL',root_ref:'synthetic-root',snapshot:{snapshot_version:version,departments:[{provider_department_id:'dept-a',parent_provider_department_id:null,name:'合成科室甲',provider_gid:null,provider_gid_type:null,depth:0},{provider_department_id:'dept-b',parent_provider_department_id:null,name:'合成科室乙',provider_gid:null,provider_gid_type:null,depth:0}],members,memberships:members.map((m,index)=>({provider_user_id:m.provider_user_id,provider_department_id:index===2?'dept-b':'dept-a'})),protocol_warnings:[],counts:{departments:2,members:3,memberships:3,max_depth:0}}});
    for(const [index,s] of [a,b,c].entries()){
      const m=members[index];assert.ok(m);const existing=await directory.findMemberByProviderUserId({source_scope:'FORMAL',provider_user_id:m.provider_user_id});assert.ok(existing);
      await directory.saveResolvedProfile({source_scope:'FORMAL',reporter_identity_hash:s.scopeHash,source_namespace:'WECOM_APP_OPENID',resolution_method:'SYNTHETIC_VERIFIED_UID',member:existing,profile:{provider_user_id:m.provider_user_id,employee_id:m.employee_id,display_name:m.nickname,phone:null,sex:null,avatar_url:null}});
    }
    await f.pool.query("UPDATE directory.member_current SET account_status='ACTIVE'");
    const profile=createYxxH5Profile({pool:f.pool,scopeSecret:secret,enabled:true});
    assert.equal((await profile.resolve(a)).profile.department,'合成科室甲');assert.equal((await profile.resolve(scope())).can_view_department,false);
    const shared=await profile.department(a,{limit:1});assert.equal(shared.total,2);assert.ok(shared.next_cursor);assert.equal(shared.items.length,1);
    const second=await profile.department(a,{limit:1,cursor:shared.next_cursor});assert.equal(second.items.length,1);assert.notEqual(second.items[0]?.ticket_no,shared.items[0]?.ticket_no);
    const sharedText=JSON.stringify(shared);assert.equal(sharedText.includes('request_ref'),false);assert.equal(sharedText.includes('media_ref'),false);assert.equal(sharedText.includes('合成跨科室隐私原文'),false);assert.equal(sharedText.includes('合成同事'),false);
    await assert.rejects(profile.department(c,{cursor:shared.next_cursor}),{code:'YXX_CURSOR_INVALID'});
    const req=new IncomingMessage(new Socket());let readable=true;
    const authorization=createYxxSelfServiceAuthorization({profile:'MEMBER_SELF_SERVICE',flags,authenticate:async()=>auth(a),recheck:Object.assign(async()=>readable?auth(a):null,{localOnly:true as const})});
    const query=createYxxSelfServiceQuery({pool:f.pool,authorization,store,scopeSecret:secret,h5Lifecycle:lifecycle,h5Profile:profile});
    const own=await query.list({request:req,v2:true,search:'not present anywhere'});assert.equal(own.items.length,0);
    const v1=await query.getWebRequest({request:req,requestRef:ref});assert.equal(Object.hasOwn(v1,'h5'),false);
    const v2=await query.getWebRequest({request:req,requestRef:ref,v2:true});assert.equal(Object.hasOwn(v2,'h5'),true);
    // Card 27C-A / U5: exercise the ordinary reader, profile counts and both
    // batched entry paths against the same real, authorized PostgreSQL facts.
    const departmentBefore=await profile.departmentSummary(a),closureCases:{ref:string;id:string;status:string}[]=[];
    // ADR-0058: both dismissal paths end in DISMISSED — a staff dismissal over HTTP and a system duplicate dismissal with a closure record.
    for(const [status,path] of [['COMPLETED',null],['RESOLVED',null],['DISMISSED','HTTP'],['DISMISSED','SYSTEM_DUPLICATE'],['QUEUED',null],['IN_PROGRESS',null]] as const){
      const receipt=(await store.accept({scope:a,input:{...request('关闭统计 '+status+(path?' '+path:'')+'（合成）'),media_refs:[]}})).receipt;
      assert.equal((await orchestrator.processOne({requestRef:receipt.request_ref})).processed,true);
      const t=(await f.pool.query<{id:string}>('SELECT pilot_ticket_id::text AS id FROM intake.service_intake i JOIN intake.web_request_binding b ON b.intake_id=i.id WHERE b.request_ref=$1',[receipt.request_ref])).rows[0];assert.ok(t);
      if(['COMPLETED','RESOLVED','IN_PROGRESS'].includes(status))await http.start(t.id);
      const current=await http.detail(t.id);
      if(status==='COMPLETED')assert.equal((await http.post(t.id,'complete',http.command(current))).status,200);
      if(status==='RESOLVED')assert.equal((await http.post(t.id,'resolve',{client_command_id:randomUUID(),expected_version:current.version,reason_code:'SYNTHETIC_RESOLVED',note:'处理结果（合成）',external_visible:true})).status,200);
      if(path==='HTTP')assert.equal((await http.post(t.id,'dismiss',{client_command_id:randomUUID(),expected_version:current.version,reason_code:'OTHER',note:'H5_INTERNAL_CLOSURE_CANARY（合成）'})).status,200);
      if(path==='SYSTEM_DUPLICATE'){
        const changed=(await f.pool.query<{version:number}>("UPDATE pilot_ticket.ticket SET status='DISMISSED',version=version+1,terminal_at=platform.local_now(),terminal_epoch_ms=NULL WHERE id=$1::uuid RETURNING version",[t.id])).rows[0];assert.ok(changed);
        const event=await appendTicketEvent({transaction:f.pool,ticket:{...current,status:'DISMISSED',version:changed.version},eventType:'ticket.dismissed',oldStatus:current.status,actor:{type:'SYSTEM',id:null},traceId:'card27c-h5-duplicate-input'});
        await insertClosureRecord({transaction:f.pool,subjectType:'TICKET',subjectId:t.id,beforeStatus:current.status,beforeAssignee:current.assignee_id,beforeTeam:current.resolver_team_id,beforeVersion:current.version,beforeSnapshot:{},actor:null,source:'SYSTEM',input:normalizeClosureInput({reason_code:'DUPLICATE'}),ticketEventId:event.event_id});
      }
      closureCases.push({ref:receipt.request_ref,id:t.id,status});
    }
    for(const item of closureCases){
      let authorizationChecks=0;
      const reporterScope={ticket_id:item.id,session_id:null,public_ref:item.ref,public_ref_id:item.ref};
      const grantReader=createP2016ReporterTimeline({pool:f.pool,enabled:true,access:{authenticate:async()=>{
        authorizationChecks++;return reporterScope;
      }}});
      const view=await grantReader.detail({sessionToken:'绑定会话（合成）',publicRef:item.ref});
      await assertP2016Schema('p2_016_reporter_ticket_view',view);
      assert.equal(view.status,item.status);assert.equal(authorizationChecks,2);
      assert.equal(view.closure_text!==null,item.status==='DISMISSED');
      assert.equal(JSON.stringify(view).includes('H5_INTERNAL_CLOSURE_CANARY'),false);
      if(item.status==='DISMISSED'){
        let revocationChecks=0;
        const revokedReader=createP2016ReporterTimeline({pool:f.pool,enabled:true,access:{authenticate:async()=>{
          if(++revocationChecks===2)throw Object.assign(new Error('绑定会话已撤销（合成）'),{code:'P2_016_REPORTER_UNAUTHENTICATED'});
          return reporterScope;
        }}});
        await assert.rejects(revokedReader.detail({sessionToken:'撤销会话（合成）',publicRef:item.ref}),{code:'P2_016_REPORTER_UNAUTHENTICATED'});
        assert.equal(revocationChecks,2);

        for(const reclose of [false,true]){
          let interleaved=false;
          const racingPool:PostgresTransaction={async query<R extends PostgresQueryRow>(sql:string,values?:unknown[]){
            const result=await f.pool.query<R>(sql,values);
            if(!interleaved&&sql.startsWith('SELECT ticket_no,request_type,status,version,created_at,updated_at FROM')){
              interleaved=true;
              const current=await http.detail(item.id);
              assert.equal((await http.post(item.id,'restore',{client_command_id:randomUUID(),reason_code:'RESTORE_CLOSED',expected_version:current.version})).status,200);
              if(reclose){
                const restored=await http.detail(item.id);
                assert.equal((await http.post(item.id,'dismiss',{client_command_id:randomUUID(),expected_version:restored.version,reason_code:'REPORTER_WITHDREW',note:'H5_INTERNAL_CLOSURE_CANARY（合成）'})).status,200);
              }
            }
            return result;
          }};
          const racingReader=createP2016ReporterTimeline({pool:racingPool,enabled:true,access:{authenticate:async()=>reporterScope}});
          const fresh=await racingReader.detail({sessionToken:'并发会话（合成）',publicRef:item.ref});
          const actual=await http.detail(item.id);
          assert.equal(interleaved,true);assert.equal(fresh.status,actual.status);assert.equal(fresh.version,actual.version);
          assert.equal(fresh.closure_text,reclose?'已按您的要求撤销本次报修。':null);
          assert.equal(JSON.stringify(fresh).includes('H5_INTERNAL_CLOSURE_CANARY'),false);
          if(reclose)assert.equal((await http.post(item.id,'restore',{client_command_id:randomUUID(),reason_code:'RESTORE_CLOSED',expected_version:actual.version})).status,200);
          const open=await http.detail(item.id);
          assert.equal((await http.post(item.id,'dismiss',{client_command_id:randomUUID(),expected_version:open.version,reason_code:'OTHER',note:'H5_INTERNAL_CLOSURE_CANARY（合成）'})).status,200);
        }
      }
    }
    const completed=await query.list({request:req,v2:true,status:'COMPLETED'}),closedOut=await query.list({request:req,v2:true,status:'DISMISSED'});
    assert.deepEqual(completed.items.map(x=>x.ticket?.status).sort(),['COMPLETED','RESOLVED']);assert.deepEqual(closedOut.items.map(x=>x.ticket?.status).sort(),['DISMISSED','DISMISSED']);
    const departmentCompleted=await profile.department(a,{status:'COMPLETED'}),departmentClosed=await profile.department(a,{status:'DISMISSED'}),departmentAll=await profile.department(a),summary=await profile.departmentSummary(a);
    assert.equal(departmentCompleted.total,2);assert.equal(departmentCompleted.active_count,0);assert.equal(departmentClosed.total,2);assert.equal(departmentClosed.active_count,0);assert.equal(departmentAll.total,departmentBefore.total+6);assert.equal(departmentAll.active_count,departmentBefore.active_count+2);assert.deepEqual(summary,{total:departmentAll.total,active_count:departmentAll.active_count,membership_revision:departmentBefore.membership_revision});
    const bootstrap={authenticated:true as const,identity_mode:'MEMBER_SELF_SERVICE' as const,read_only:false,can_submit:true,can_supplement:true,csrf_token:'h5-synthetic-csrf',recovery_scope:'h5-closure-synthetic-scope'};
    const home=await query.h5Entry({request:req,input:{view:'home'},bootstrap}),departmentEntry=await query.h5Entry({request:req,input:{view:'department'},bootstrap}),completedEntry=await query.h5Entry({request:req,input:{view:'department',status:'COMPLETED'},bootstrap}),closedEntry=await query.h5Entry({request:req,input:{view:'reports',status:'DISMISSED'},bootstrap});
    assert.ok(home.view==='home'&&departmentEntry.view==='department'&&completedEntry.view==='department'&&closedEntry.view==='reports');assert.equal(home.data.department_summary?.total,departmentAll.total);assert.equal(home.data.department_summary?.active_count,departmentAll.active_count);assert.equal(departmentEntry.data.department.total,departmentAll.total);assert.equal(departmentEntry.data.department.active_count,departmentAll.active_count);assert.equal(completedEntry.data.department.total,2);assert.equal(completedEntry.data.department.active_count,0);assert.equal(closedEntry.data.reports.items.length,2);
    const canceled=closureCases.find(x=>x.status==='DISMISSED');assert.ok(canceled);const closedDetail=await query.getWebRequest({request:req,requestRef:canceled.ref,v2:true}),detailEntry=await query.h5Entry({request:req,input:{view:'request',request_ref:canceled.ref},bootstrap});assert.equal(closedDetail.closure_text,'您的报修已关闭。如仍需处理，请重新报修。');assert.ok(detailEntry.view==='request');assert.equal(detailEntry.data.detail.closure_text,closedDetail.closure_text);assert.equal(JSON.stringify([closedDetail,detailEntry]).includes('H5_INTERNAL_CLOSURE_CANARY'),false);
    await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE request_ref=ANY($1::text[])',[closureCases.map(x=>x.ref)]);
    assert.deepEqual(await profile.departmentSummary(a),departmentBefore);
    readable=false;await assert.rejects(query.getWebRequest({request:req,requestRef:ref,v2:true}),{code:'YXX_MEMBER_AUTH_REQUIRED'});readable=true;req.destroy();
    const contactTicket=(await f.pool.query<{id:string;version:number}>(`SELECT t.id::text,t.version FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE b.request_ref=$1`,[contact.receipt.request_ref])).rows[0];assert.ok(contactTicket);
    const rejectedUrge={schema_version:1,client_command_id:randomUUID(),expected_ticket_version:contactTicket.version};
    await assert.rejects(lifecycle.urge({scope:b,requestRef:contact.receipt.request_ref,input:rejectedUrge,onBeforeCommit:async()=>false}),{code:'YXX_AUTH_RECHECK_FAILED'});
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_report_urge WHERE client_command_id=$1::uuid',[rejectedUrge.client_command_id])).rowCount,0);
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_command_receipt WHERE client_command_id=$1::uuid',[rejectedUrge.client_command_id])).rowCount,0);
    assert.equal((await lifecycle.urge({scope:b,requestRef:contact.receipt.request_ref,input:rejectedUrge})).replayed,false);
    const reopened=await http.detail(ticket.id);await lifecycle.urge({scope:a,requestRef:ref,input:{...urge,client_command_id:randomUUID(),expected_ticket_version:reopened.version}});
    assert.equal((await lifecycle.activeForAuthorizedTickets([ticket.id])).get(ticket.id)?.active,true);
    await http.start(ticket.id);assert.equal(await hasCurrentUrge(),true);
    await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE request_ref=$1',[ref]);
    assert.equal((await lifecycle.activeForAuthorizedTickets([ticket.id])).get(ticket.id)?.active,false);
    assert.equal(await hasCurrentUrge(),false);
    assert.equal((await profile.department(a)).total,1);
    await assert.rejects(transactionP2016(f.pool,tx=>lifecycle.receipt(tx,a,ref,urge.client_command_id,'URGE')),{code:'YXX_NOT_FOUND'});
    await f.pool.query(`WITH stamp AS(SELECT platform.physical_epoch_ms()-1 AS epoch) UPDATE intake.web_request_binding SET retention_until=platform.local_from_epoch_ms(epoch),retention_until_epoch_ms=epoch FROM stamp WHERE request_ref=$1`,[contact.receipt.request_ref]);
    assert.equal((await profile.department(a)).total,0);
    const d=scope(),e=scope();let providerCalls=0,qualification=true,revokeDuringProvider=false;
    const createBound=async(s:YxxMemberScope,memberId:string)=>store.accept({scope:s,input:{...request(),intent:'CONTACT_REQUEST',description:'合成后台资料补齐',media_refs:[]},notificationRecipient:{namespace:'APP_OPEN_USERID',member_id:memberId,proof_ref:applicationRecipientProof(secret,s,memberId),verified_epoch_ms:String(Date.now())}});
    const boundD=await createBound(d,'open-profile-d');
    const adapter=createThirdPartyStaffDirectoryAdapter({keyProvider:()=> 'synthetic-directory-key',uidResolver:{async resolveQueryUid(input){
      assert.equal(input.source_namespace,'APP_OPEN_USERID');
      return input.source_identity_ref==='open-profile-d'||input.source_identity_ref==='open-profile-e'?{status:'RESOLVED',uid:'synthetic-provider-query-b',method:'SYNTHETIC_EXPLICIT_APP_MAPPING'}:{status:'DEFERRED',reason_code:'UNMAPPED'};
    }},fetchImpl:async(target,options)=>{
      providerCalls++;assert.equal((await f.pool.query<{n:number}>("SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'")).rows[0]?.n,0,'Provider must run outside the claim/write transaction');
      if(String(target).endsWith('/getToken'))return new Response(JSON.stringify({result:'TRUE',data:{token:'synthetic-directory-token'}}));
      assert.equal(new URLSearchParams(String(options?.body)).get('uid'),'synthetic-provider-query-b');
      if(revokeDuringProvider)qualification=false;
      return new Response(JSON.stringify({result:'TRUE',data:{user_id:'provider-b',employee_id:'EMP-B',nickname:'合成同事乙',phoneno:null,sex:null,avatar:null}}));
    }});
    const directoryPort=createThirdPartyReporterDirectory({enabled:true,store:directory,provider:adapter});
    const noQualification=createYxxH5ProfileEnricher({pool:f.pool,scopeSecret:secret,directoryPort,enabled:true});
    assert.deepEqual(await noQualification.runOnce(),{claimed:0,resolved:0,deferred:0});assert.equal(providerCalls,0);
    const enricher=createYxxH5ProfileEnricher({pool:f.pool,scopeSecret:secret,directoryPort,enabled:true,verifyCurrentMember:Object.assign(async(identity:H5ProfileMemberIdentity)=>{assert.equal(identity.namespace,'APP_OPEN_USERID');assert.equal(identity.corpId,d.sourceCorpScope);assert.equal(identity.appId,d.sourceAppScope);return qualification;},{localOnly:true as const})});
    try{
      assert.deepEqual(await enricher.runOnce(),{claimed:1,resolved:1,deferred:0});assert.equal((await profile.resolve(d)).profile.name,'合成同事乙');
      const saved=(await f.pool.query<{profile_resolution_status:string;profile_snapshot:{contact:{name:string}}}>(`SELECT j.profile_resolution_status,j.profile_snapshot FROM intake.contact_journey j JOIN intake.web_request_binding b ON b.intake_id=j.origin_intake_id WHERE b.request_ref=$1`,[boundD.receipt.request_ref])).rows[0];assert.equal(saved?.profile_resolution_status,'RESOLVED');assert.equal(saved?.profile_snapshot.contact.name,'合成同事乙');
      const sourceIntake=(await f.pool.query<{id:string}>('SELECT intake_id::text AS id FROM intake.web_request_binding WHERE request_ref=$1',[boundD.receipt.request_ref])).rows[0];assert.ok(sourceIntake);
      const card=await createWeb01WorkbenchQuery({pool:f.pool,query:f.runtime.query}).authorizedItem(reminderAuth,'intake',sourceIntake.id);
      assert.equal(card.reporter_name,'合成同事乙');assert.ok(card.reporter_department,'resolved report departments must reach the canonical card');assert.equal(card.source_label,'H5报修');
      const callsAfterFirst=providerCalls;assert.deepEqual(await enricher.runOnce(),{claimed:0,resolved:0,deferred:0});assert.equal(providerCalls,callsAfterFirst);
      const boundE=await createBound(e,'open-profile-e');revokeDuringProvider=true;
      assert.deepEqual(await enricher.runOnce(),{claimed:1,resolved:0,deferred:1});
      assert.equal((await f.pool.query<{profile_resolution_status:string}>(`SELECT j.profile_resolution_status FROM intake.contact_journey j JOIN intake.web_request_binding b ON b.intake_id=j.origin_intake_id WHERE b.request_ref=$1`,[boundE.receipt.request_ref])).rows[0]?.profile_resolution_status,'NOT_REQUIRED');
    }finally{adapter.close();}
    for(const description of ['MATCH-A 合成打印故障','OTHER 合成网络故障','MATCH-B 合成打印故障'])await store.accept({scope:a,input:{...request(description),media_refs:[]}});
    const queryReq=new IncomingMessage(new Socket());
    try{
      const first=await query.list({request:queryReq,v2:true,limit:1,search:'MATCH',status:'OPEN'});assert.equal(first.items.length,1);assert.ok(first.next_cursor);assert.match(first.items[0]?.safe_summary??'',/MATCH/u);
      const next=await query.list({request:queryReq,v2:true,limit:1,search:'MATCH',status:'OPEN',cursor:first.next_cursor});assert.equal(next.items.length,1);assert.notEqual(first.items[0]?.ref,next.items[0]?.ref);assert.equal(next.next_cursor,null);
      await assert.rejects(query.list({request:queryReq,v2:true,limit:1,search:'OTHER',status:'OPEN',cursor:first.next_cursor}),{code:'YXX_CURSOR_INVALID'});
    }finally{queryReq.destroy();}
  },{ticketReopenRoundsEnabled:true,mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('H5 stored urge replays while the round notification worker holds the linked Ticket',async()=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  const {scope,requestRef,started,round,http,ticketId}=await t25WebOrigin(f);
  const command={scope,requestRef,input:{schema_version:1,client_command_id:randomUUID(),expected_ticket_version:started.version}};
  const original=await createYxxH5Lifecycle({pool:f.pool,scopeSecret:secret,enabled:true}).urge(command);
  assert.equal(original.replayed,false);
  let worker:ReturnType<typeof round.runOnce>|undefined;
  // Start the worker after the actual replay owns its Intake and Journey, just before it locks the Ticket.
  const replayPool=spyPool(f.pool,async(sql,owner)=>{
    if(!sql.startsWith('SELECT id FROM pilot_ticket.ticket WHERE id='))return;
    assert.ok('release' in owner);
    worker=round.runOnce();void worker.catch(()=>{});
    await observeBlockedQuery(owner,/^SELECT to_jsonb\(b\)->>'notify_recipient_id'/u);
  });
  try{
    const replay=await createYxxH5Lifecycle({pool:replayPool.pool,scopeSecret:secret,enabled:true}).urge(command);
    assert.deepEqual(replay,{...original,replayed:true});
    assert.ok(worker);assert.equal((await worker).created,1);
    assert.equal((await t25Deliveries(http,ticketId)).length,1);
    assert.equal((await f.pool.query('SELECT id FROM intake.web_report_urge WHERE ticket_id=$1',[ticketId])).rowCount,1);
  }finally{await worker?.catch(()=>{});}
 },{manualRoundConsumption:true,ticketReopenRoundsEnabled:true});
});

test('S4 dev9 first unresolved feedback commits its reopen while the worker owns the completed round',async()=>{
 await withT24Fixture(async fixture=>{
  const {scope,requestRef,http,ticketId,started,round}=await t25WebOrigin(fixture);
  assert.equal((await http.post(ticketId,'complete',http.command(started))).status,200);
  const feedback=createYxxSelfServiceFeedback({pool:fixture.pool,scopeSecret:secret});
  const context=await feedback.context(fixture.pool,{scope,flags,write_flag:true},requestRef);assert.ok(context.can_feedback);
  const uuid=randomUUID(),input={schema_version:1,client_command_id:uuid,feedback:'STILL_UNRESOLVED',completed_round_ref:context.completed_round_ref,expected_ticket_version:context.ticket_version};
  let worker:ReturnType<typeof round.runOnce>|undefined;
  const observed=spyPool(fixture.pool,async(sql,owner)=>{
   if(!sql.startsWith('INSERT INTO pilot_ticket.ticket_cycle_reopen'))return;
   assert.ok('release' in owner);worker=round.runOnce();void worker.catch(()=>{});
   await observeBlockedQuery(owner,/^SELECT to_jsonb\(b\)->>'notify_recipient_id'/u);
  });
  try{
   const result=await createYxxSelfServiceFeedback({pool:observed.pool,scopeSecret:secret}).accept({scope,requestRef,input});
   assert.equal(result.replayed,false);assert.equal(result.ticket.status,'REOPENED');assert.ok(worker);assert.ok((await worker).created>0);
   assert.deepEqual(await feedback.receipt(fixture.pool,scope,requestRef,uuid),{client_command_id:uuid,request_ref:requestRef,state:'COMMITTED',result:{...result,replayed:true}});
   assert.equal((await fixture.pool.query('SELECT 1 FROM pilot_ticket.ticket_cycle_reopen WHERE ticket_id=$1 AND client_command_id=$2',[ticketId,uuid])).rowCount,1);
  }finally{await worker?.catch(()=>{});}
 },{manualRoundConsumption:true,ticketReopenRoundsEnabled:true});
});

test('S4 stored unresolved feedback and the round notification worker share the Ticket parent',async()=>{
 await withT24Fixture(async f=>{
  const {scope,requestRef,http,ticketId,started,round}=await t25WebOrigin(f);
  assert.equal((await http.post(ticketId,'complete',http.command(started))).status,200);
  const feedback=createYxxSelfServiceFeedback({pool:f.pool,scopeSecret:secret});
  const context=await feedback.context(f.pool,{scope,flags,write_flag:true},requestRef);
  assert.ok(context.can_feedback);
  const command={scope,requestRef,input:{schema_version:1,client_command_id:randomUUID(),feedback:'STILL_UNRESOLVED',
    completed_round_ref:context.completed_round_ref,expected_ticket_version:context.ticket_version}};
  const original=await feedback.accept(command);assert.equal(original.replayed,false);
  let worker:ReturnType<typeof round.runOnce>|undefined;
  const replayPool=spyPool(f.pool,async(sql,owner)=>{
    if(!sql.startsWith('SELECT id FROM pilot_ticket.ticket WHERE id='))return;
    assert.match(sql,/FOR NO KEY UPDATE$/u);assert.ok('release' in owner);
    worker=round.runOnce();void worker.catch(()=>{});
    await observeBlockedQuery(owner,/^SELECT to_jsonb\(b\)->>'notify_recipient_id'/u);
  });
  try{
    const replay=await createYxxSelfServiceFeedback({pool:replayPool.pool,scopeSecret:secret}).accept(command);
    assert.deepEqual(replay,{...original,replayed:true});assert.ok(worker);assert.ok((await worker).created>0);
    assert.equal((await f.pool.query("SELECT id FROM intake.web_command_receipt WHERE client_command_id=$1 AND command_kind='FEEDBACK'",[command.input.client_command_id])).rowCount,1);
  }finally{await worker?.catch(()=>{});}
 },{manualRoundConsumption:true,ticketReopenRoundsEnabled:true});
});

test('signed H5 reporter fields fill only the linked ticket and tolerate either profile worker order',{timeout:180000},async()=>{
 await withT24Fixture(async f=>{
  const {pool}=f;
  await pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  const migration={databaseUrl:f.databaseUrl,expectedDatabase:new URL(f.databaseUrl).pathname.slice(1),mode:'apply' as const};
  await migrateTicketReporterProfiles(migration);await migrateTicketReporterSex(migration);
  const s=scope(),memberId='h5-open',name='合成甲',mobile='13800000000',botId='test-bot',identityHmacKey='isolated-h5-identity-key';
  const store=createYxxSelfServiceStore({pool,scopeSecret:secret,h5Enabled:true});
  const applicationScope={corpId:s.sourceCorpScope,agentId:s.sourceAppScope,scopeSecret:secret};
  const accessTokenProvider=async()=> 'synthetic-token';
  const selected={rootRef:'org'},dictionary={male:'s1',female:'s2'};
  for(const scenario of ['before','after','revoke','changed','stale-claim','wrong-receipt','prior','wrong-corp','wrong-app','wrong-proof']){
   const accepted=await store.accept({scope:s,input:{...request('合成独立资料'+scenario),media_refs:[]},
    notificationRecipient:{namespace:'APP_OPEN_USERID',member_id:memberId,proof_ref:applicationRecipientProof(secret,s,memberId),verified_epoch_ms:String(Date.now())}});
   await createYxxSelfServiceOrchestrator({pool,profile:'MEMBER_SELF_SERVICE',featureFlags:flags,
    ruleEngine:{evaluate(){throw Error('NO_RULES_FOR_EXPLICIT_H5');}}}).processOne({requestRef:accepted.receipt.request_ref});
   const ticket=(await pool.query<{id:string;intake:string}>(`SELECT t.id::text,t.source_intake_id::text AS intake FROM pilot_ticket.ticket t
    JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE b.request_ref=$1`,[accepted.receipt.request_ref])).rows[0];
   assert.ok(ticket,'admission completes without an external field lookup');
   let detailCalls=0,mode=scenario==='before'?'sex-only':scenario==='after'?'down':scenario;
   const fetchImpl:typeof fetch=async input=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith('/user/get'))return Response.json({errcode:0,userid:mode==='changed'&&detailCalls?'other':memberId,status:1,name,department:[7]});
    if(url.pathname.endsWith('/department/get'))return Response.json({errcode:0,department:{id:7,name:'合成部门'}});
    if(url.pathname.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic'}});
    if(url.pathname.endsWith('/getOrganizationTree'))return Response.json({result:'TRUE',data:[{id:'org',name:'合成部门',
      users:[{user_id:'uid',tuishiben_id:'employee',wecom_id:memberId,nickname:name,phone:mobile}]}]});
    assert.ok(url.pathname.endsWith('/getUserInfo'));detailCalls++;
    if(mode==='down')return Response.json({}, {status:503});
    if(mode==='revoke')await pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE intake_id=$1',[ticket.intake]);
    if(mode==='stale-claim')await pool.query('UPDATE intake.web_request_binding SET h5_profile_attempts=h5_profile_attempts+1 WHERE intake_id=$1',[ticket.intake]);
    if(mode==='wrong-receipt')await pool.query("UPDATE intake.web_command_receipt SET result_request_ref=repeat('z',32) WHERE result_intake_id=$1",[ticket.intake]);
    return Response.json({result:'TRUE',data:{user_id:'uid',employee_id:'employee',nickname:name,
     phoneno:mode==='sex-only'?null:mobile,sex:mode==='unknown'?'unmapped':'s2'}});
   };
   const profiles=createTicketReporterProfileWorker({pool,enabled:true,botId,identityHmacKey,applicationScope,
    directoryPort:createWorkbenchReporterDirectory({applicationScope,botId,identityHmacKey,accessTokenProvider,fetchImpl})});
   const wantPhone=scenario==='after';
   const fields=createReporterPhoneDirectory({scope:applicationScope,...(wantPhone?{phones:selected}:{}),
    sex:{...selected,dictionary},keyProvider:()=> 'synthetic',accessTokenProvider,fetchImpl});
   const enrich=createYxxH5ProfileEnricher({pool,scopeSecret:scenario==='wrong-proof'?secret+'x':secret,enabled:true,...fields,
    phoneScope:{corpId:scenario==='wrong-corp'?'other':applicationScope.corpId,agentId:scenario==='wrong-app'?'other':applicationScope.agentId},
    reporterFields:{readFields:fields.readFields,sinceEpochMs:scenario==='prior'?'2398377600000':'1700000000000',phoneEnabled:wantPhone}});
   const read=async()=>(await pool.query<{sex:string|null;source:string|null;captured:string|null;name:string|null;department:string|null;profile_snapshot:unknown}>(
    `SELECT p.reporter_sex AS sex,p.sex_source AS source,p.sex_captured_epoch_ms::text AS captured,
       p.reporter_name AS name,p.reporter_department AS department,j.profile_snapshot
     FROM intake.contact_journey j LEFT JOIN intake.ticket_reporter_profile p ON p.ticket_id=j.linked_ticket_id
     WHERE j.origin_intake_id=$1`,[ticket.intake])).rows[0];
   const retry=()=>pool.query('UPDATE intake.web_request_binding SET h5_profile_next_attempt_epoch_ms=NULL WHERE intake_id=$1',[ticket.intake]);
   try{
    if(scenario==='before'){
     const started=Date.now();
     assert.equal((await enrich.runOnce()).resolved,1);
     const first=await read();assert.equal(first?.sex,'FEMALE');assert.equal(first.name,null);
     assert.equal(first.source,'LATER_LOOKUP');assert.ok(Number(first.captured)>=started);
     await profiles.runOnce();
     const later=await read();assert.equal(later?.name,name);assert.equal(later.department,'合成部门');
     assert.equal(later.sex,first.sex);assert.equal(later.captured,first.captured);
     assert.doesNotMatch(JSON.stringify(later.profile_snapshot),/FEMALE|s2|13800000000/u);
     await retry();assert.equal((await enrich.runOnce()).claimed,0);assert.equal(detailCalls,1);
    }else if(scenario==='after'){
     await profiles.runOnce();
     await pool.query('UPDATE intake.ticket_reporter_profile SET next_attempt_epoch_ms=0 WHERE ticket_id=$1',[ticket.id]);
     await profiles.runOnce();assert.equal((await read())?.name,name);
     assert.equal((await enrich.runOnce()).deferred,1);assert.equal((await enrich.runOnce()).claimed,0);
     await retry();mode='unknown';assert.equal((await enrich.runOnce()).resolved,1);
     const phone=await read();assert.equal(phone?.sex,null);assert.match(JSON.stringify(phone.profile_snapshot),/13800000000/u);
     await retry();mode='resolved';const started=Date.now();
     assert.equal((await enrich.runOnce()).resolved,1);assert.equal(detailCalls,3);
     const complete=await read();assert.equal(complete?.sex,'FEMALE');assert.equal(complete.source,'LATER_LOOKUP');
     assert.ok(Number(complete.captured)>=started);assert.equal(complete.name,name);assert.equal(complete.department,'合成部门');
     assert.deepEqual(complete.profile_snapshot,phone.profile_snapshot);
     await retry();assert.equal((await enrich.runOnce()).claimed,0);
    }else{
     const original=await read();assert.equal((await enrich.runOnce()).resolved,0,scenario);
     assert.equal(detailCalls,['changed','revoke','stale-claim','wrong-receipt'].includes(scenario)?1:0,scenario);
     assert.deepEqual(await read(),original,scenario);
    }
   }finally{
    fields.close();
    await pool.query('UPDATE intake.web_request_binding SET h5_profile_attempts=8 WHERE intake_id=$1',[ticket.intake]);
   }
  }
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('signed H5 phone lookup uses verified raw ID, preserves only mobile after expiry and rechecks READ',{timeout:120000},async()=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:new URL(f.databaseUrl).pathname.slice(1),mode:'apply'});
  const s=scope(),memberId='open-id',store=createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true});
  const accepted=await store.accept({scope:s,input:{...request('合成报修'),media_refs:[]},notificationRecipient:{namespace:'APP_OPEN_USERID',member_id:memberId,proof_ref:applicationRecipientProof(secret,s,memberId),verified_epoch_ms:String(Date.now())}});
  await createYxxSelfServiceOrchestrator({pool:f.pool,profile:'MEMBER_SELF_SERVICE',featureFlags:flags,ruleEngine:{evaluate(){throw Error('NO_RULES_FOR_EXPLICIT_H5');}}}).processOne({requestRef:accepted.receipt.request_ref});
  const ticket=(await f.pool.query<{id:string;intake_id:string}>('SELECT t.id::text,t.source_intake_id::text AS intake_id FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE b.request_ref=$1',[accepted.receipt.request_ref])).rows[0];assert.ok(ticket);
  const applicationScope={corpId:s.sourceCorpScope,agentId:s.sourceAppScope,scopeSecret:secret};
  const mobile='13800000000',name='合成甲',rawId='original-only';
  let mode='unmapped',detailCalls=0;
  const fetchImpl:typeof fetch=async(input,init)=>{
   const url=new URL(String(input));
   if(url.pathname.endsWith('/userid_to_openuserid'))return Response.json({errcode:0,open_userid_list:[{userid:rawId,open_userid:mode==='unmapped'?'other':memberId}]});
   if(url.pathname.endsWith('/user/get'))return Response.json({errcode:0,userid:memberId,status:1,enable:1,name,department:[7]});
   if(url.pathname.endsWith('/department/get'))return Response.json({errcode:0,department:{id:7,name:'合成部门'}});
   if(url.pathname.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic-token'}});
   if(url.pathname.endsWith('/getOrganizationTree'))return Response.json({result:'TRUE',data:[{id:'org',name:'合成部门',users:[{user_id:'uid',tuishiben_id:rawId,nickname:name,phone:mobile}]}]});
   assert.ok(url.pathname.endsWith('/getUserInfo'));assert.equal(new URLSearchParams(String(init?.body)).get('uid'),rawId);
   detailCalls++;
   if(mode==='revoke')await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE intake_id=$1',[ticket.intake_id]);
   return Response.json({result:'TRUE',data:{user_id:'uid',employee_id:rawId,nickname:name,phoneno:mode==='conflict'?'13900000000':mobile}});
  };
  const accessTokenProvider=async()=> 'synthetic-token',botId='test-bot',identityHmacKey='synthetic-h5-identity-key';
  const directoryPort=createWorkbenchReporterDirectory({applicationScope,botId,identityHmacKey,accessTokenProvider,fetchImpl});
  await createTicketReporterProfileWorker({pool:f.pool,enabled:true,botId,identityHmacKey,directoryPort,applicationScope}).runOnce();
  const phones=createReporterPhoneDirectory({scope:applicationScope,phones:{rootRef:'org'},keyProvider:()=> 'synthetic-key',accessTokenProvider,fetchImpl});
  const enrich=createYxxH5ProfileEnricher({pool:f.pool,enabled:true,scopeSecret:secret,...phones});
  const query=createP2016TicketQuery({pool:f.pool,enabled:true,workbenchReporterProfilesEnabled:true}),authContext={principal_id:f.principals[0]?.id};
  const read=()=>query.reporterContact({authContext,ticketId:ticket.id});
  try{
   for(mode of ['unmapped','conflict','revoke','valid']){
    await f.pool.query('UPDATE intake.web_request_binding SET h5_profile_next_attempt_epoch_ms=NULL,revoked_at=NULL WHERE intake_id=$1',[ticket.intake_id]);
    const result=await enrich.runOnce();
    assert.equal(result.claimed,1);assert.equal(result.resolved,Number(mode==='valid'),mode);
    if(mode==='unmapped')assert.equal(detailCalls,0);
    if(mode!=='valid')assert.equal((await read()).contact,null);
   }
   assert.equal(detailCalls,3);assert.equal((await enrich.runOnce()).claimed,0);
   const before=await read();assert.equal(before.contact?.mobile,mobile);assert.doesNotMatch(JSON.stringify(before),/original-only|open-id|synthetic-token/u);
   await f.pool.query("UPDATE pilot_ticket.ticket SET status='COMPLETED',terminal_at=platform.local_now(),terminal_epoch_ms=NULL WHERE id=$1",[ticket.id]);
   await f.pool.query("CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS 'SELECT 2398377600000::bigint'");
   const after=await read();assert.equal(after.contact,null);
   assert.equal(JSON.parse(JSON.stringify(after)).retained_profile.mobile,mobile);
   await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[authContext.principal_id]);
   await assert.rejects(read(),/FORBIDDEN/u);
  }finally{phones.close();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('H5 OPEN pagination uses database time across a second boundary and stable keys for concurrent submissions',{timeout:180000},async t=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  const a=scope(),store=createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true});
  const authorization=createYxxSelfServiceAuthorization({profile:'MEMBER_SELF_SERVICE',flags,authenticate:async()=>auth(a),recheck:Object.assign(async()=>auth(a),{localOnly:true as const})});
  const query=createYxxSelfServiceQuery({pool:f.pool,authorization,store,scopeSecret:secret});
  const submit=async (description:string)=>(await store.accept({scope:a,input:{...request(description),media_refs:[]}})).receipt.request_ref;
  const firstRef=await submit('MATCH-A 合成打印故障');
  const before=Number((await f.pool.query<{ms:string}>('SELECT platform.physical_epoch_ms()::text AS ms')).rows[0]?.ms);
  await f.pool.query('SELECT pg_sleep(1.01)');
  await submit('OTHER 合成网络故障');
  const secondRef=await submit('MATCH-B 合成打印故障');
  const req=new IncomingMessage(new Socket());
  const page=(cursor:string|null=null)=>query.list({request:req,v2:true,limit:1,search:'MATCH',status:'OPEN',cursor});
  try{
   // Simulate the app clock still being in the preceding database second.
   const slow=t.mock.method(Date,'now',()=>before);
   const first=await page().finally(()=>slow.mock.restore());
   assert.equal(first.items.length,1);
   assert.ok(first.next_cursor,'both committed matches must be visible even if the application clock trails PostgreSQL');
   assert.equal(first.items[0]?.ref,secondRef);
   const refs=await Promise.all(Array.from({length:5},(_,i)=>submit('MATCH-'+i+' 合成并发报修')));
   const expected=new Set([firstRef,secondRef,...refs]);
   const seen=new Set<string>();
   let result=await page();
   await f.pool.query('SELECT pg_sleep(1.01)');
   const late=await submit('MATCH-LATE 新增报修');
   for(;;){
    const item=result.items[0];assert.ok(item);assert.equal(result.items.length,1);
    assert.ok(expected.has(item.ref)&&!seen.has(item.ref));seen.add(item.ref);
    if(!result.next_cursor)break;
    assert.ok(seen.size<expected.size);
    result=await page(result.next_cursor);
   }
   assert.deepEqual(seen,expected);
   assert.equal((await page()).items[0]?.ref,late);
  }finally{req.destroy();}
 });
});

test('H5 pagination excludes same-second and earlier transactions committed after page one',{timeout:180000},async t=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  const a=scope(),b=scope(),req=new IncomingMessage(new Socket());
  let member=a;
  const authorization=createYxxSelfServiceAuthorization({profile:'MEMBER_SELF_SERVICE',flags,authenticate:async()=>auth(member),recheck:Object.assign(async()=>auth(member),{localOnly:true as const})});
  const now=Number((await f.pool.query<{ms:string}>('SELECT platform.physical_epoch_ms()::text AS ms')).rows[0]?.ms);
  // The binding uses a database default independent of the injected command
  // clock. Align both clocks on insert in this disposable fixture only.
  await f.pool.query(`CREATE FUNCTION intake.fixture_binding_clock() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN NEW.created_at:=platform.local_from_epoch_ms(NEW.next_attempt_epoch_ms); RETURN NEW; END $$;
   CREATE TRIGGER fixture_clock BEFORE INSERT ON intake.web_request_binding
   FOR EACH ROW EXECUTE FUNCTION intake.fixture_binding_clock()`);
  const writer=(offset:number)=>createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true,now:()=>String(now-offset)});
  const store=writer(0),query=createYxxSelfServiceQuery({pool:f.pool,authorization,store,scopeSecret:secret});
  const payload=(label:string)=>({scope:a,input:{...request(label+' 合成故障'),media_refs:[]}});
  const oldest=await writer(4000).accept(payload('MATCH-OLD'));
  const tail=await writer(3000).accept(payload('MATCH-TAIL'));
  const earlier=payload('MATCH-EARLIER');
  const page=(cursor:string|null,filtered:boolean)=>query.list({request:req,v2:true,limit:1,cursor,...filtered?{search:'MATCH',status:'OPEN' as const}:{}});
  const tx=await f.pool.connect(),second=await f.pool.connect();
  try{
   await tx.query('BEGIN');
   await tx.query("SET LOCAL statement_timeout='5s'");
   const pending=await writer(2000).accept({...earlier,transaction:tx});
   await second.query('BEGIN');
   await second.query("SET LOCAL statement_timeout='5s'");
   // Choose which of two real writes commits first by UUID, so the unseen row
   // always sorts AFTER the page boundary even with random v4 identifiers.
   const third=await f.pool.connect();
   try{
    await third.query('BEGIN');
    await third.query("SET LOCAL statement_timeout='5s'");
    const pair=await Promise.all([second,third].map(async (transaction,i)=>{
     const result=await store.accept({...payload('MATCH-'+i),transaction});
     const ref=result.receipt.request_ref;
     const id=(await transaction.query<{id:string}>('SELECT intake_id::text AS id FROM intake.web_request_binding WHERE request_ref=$1',[ref])).rows[0]?.id;
     assert.ok(id);return {transaction,id,ref};
    }));
    pair.sort((l,r)=>l.id>r.id?-1:1);
    const [anchor,late]=pair;assert.ok(anchor&&late);
    await anchor.transaction.query('COMMIT');
    const first=await page(null,true),plain=await page(null,false);
    assert.equal(first.items[0]?.ref,anchor.ref);assert.ok(first.next_cursor&&plain.next_cursor);
    await late.transaction.query('COMMIT');
    await tx.query('COMMIT');
    const replay=await store.accept(earlier);
    assert.equal(replay.replayed,true);assert.deepEqual(replay.receipt,pending.receipt);
    const added=await writer(1000).accept(payload('MATCH-NEW'));
    const all=await query.list({request:req,v2:true,limit:20});
    assert.deepEqual(all.items.map(i=>i.ref),[anchor.ref,late.ref,added.receipt.request_ref,pending.receipt.request_ref,tail.receipt.request_ref,oldest.receipt.request_ref]);
    assert.equal(all.items[0]?.created_at,all.items[1]?.created_at);
    for(const [cursor,filtered] of [[first.next_cursor,true],[plain.next_cursor,false]] as const){
     const next=await page(cursor,filtered);
     assert.equal(next.items[0]?.ref,tail.receipt.request_ref,'late commit entered the original page sequence');
     assert.ok(next.next_cursor);assert.deepEqual(await page(cursor,filtered),next);
     const end=await page(next.next_cursor,filtered);assert.equal(end.items[0]?.ref,oldest.receipt.request_ref);assert.equal(end.next_cursor,null);
     member=b;await assert.rejects(page(cursor,filtered),{code:'YXX_CURSOR_INVALID'});member=a;
     await assert.rejects(page(cursor,!filtered),{code:'YXX_CURSOR_INVALID'});
    }
    await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE request_ref=$1',[tail.receipt.request_ref]);
    const restarted=createYxxSelfServiceQuery({pool:f.pool,authorization,store,scopeSecret:secret});
    await assert.rejects(restarted.list({request:req,v2:true,limit:1,cursor:plain.next_cursor}),{code:'YXX_CURSOR_INVALID'});
    const after=await page(first.next_cursor,true);
    assert.equal(after.items[0]?.ref,oldest.receipt.request_ref);assert.equal(after.next_cursor,null);
    const elapsed=performance.now()+601_000;
    const clock=t.mock.method(performance,'now',()=>elapsed);
    try{await assert.rejects(page(plain.next_cursor,false),{code:'YXX_CURSOR_INVALID'});}
    finally{clock.mock.restore();}
    assert.equal((await page(null,false)).items[0]?.ref,anchor.ref);
   }finally{await third.query('ROLLBACK');third.release();}
  }finally{await tx.query('ROLLBACK');tx.release();await second.query('ROLLBACK');second.release();req.destroy();}
 });
});

test('report-set limits have fixed expiry, FIFO cardinality and a separate byte bound',t=>{
 let now=100;
 const clock=t.mock.method(performance,'now',()=>now);
 const data=boundedReportSet({ms:'100',web:'{}',bot:'{}',manual:'{}'});
 const keys=(n:number)=>'{'+Array(n).fill('11400000-0000-4000-8000-000000000002').join(',')+'}';
 try{
  const small=createReportSets(),first=small.remember(data),second=small.remember(data);
  for(let i=2;i<4096;i++)small.remember(data);
  assert.equal(small.get(first),data);small.remember(data);
  assert.throws(()=>small.get(first),/YXX_CURSOR_INVALID/u);
  assert.equal(small.get(second),data);
  now+=599999;assert.equal(small.get(second),data);
  const fresh=small.remember(data);now++;
  assert.throws(()=>small.get(second),/YXX_CURSOR_INVALID/u);
  assert.equal(small.get(fresh),data);assert.throws(()=>createReportSets().get(fresh),/YXX_CURSOR_INVALID/u);
  const largest=keys(32768),tooLarge=keys(32769);
  for(const kind of ['web','bot','manual']){
   assert.throws(()=>boundedReportSet({...data,[kind]:tooLarge}),/YXX_UNAVAILABLE/u);
  }
  const full=boundedReportSet({ms:'100',web:largest,bot:largest,manual:largest});
  const bytes=createReportSets(),one=bytes.remember(full),two=bytes.remember(full);
  assert.equal(bytes.get(one),full);bytes.remember(full);
  assert.throws(()=>bytes.get(one),/YXX_CURSOR_INVALID/u);assert.equal(bytes.get(two),full);
  now+=600000;assert.throws(()=>bytes.get(two),/YXX_CURSOR_INVALID/u);
  assert.equal(bytes.get(bytes.remember(data)),data);
 }finally{clock.mock.restore();}
});

test('concurrent H5 members keep independent report pages across invalidation, filter changes and revocation',{timeout:150000},async()=>{
 await withT24Fixture(async f=>{
  await f.pool.query(await readFile(sourceFile('database/migrations/064_yixiaoxiu_h5_member_service.sql'),'utf8'));
  const store=createYxxSelfServiceStore({pool:f.pool,scopeSecret:secret,h5Enabled:true});
  const members=Array.from({length:4},()=>({scope:scope(),request:new IncomingMessage(new Socket())}));
  const identify=async(request:IncomingMessage)=>{const item=members.find(m=>m.request===request);assert.ok(item);return auth(item.scope);};
  const authorization=createYxxSelfServiceAuthorization({profile:'MEMBER_SELF_SERVICE',flags,authenticate:identify,recheck:Object.assign(identify,{localOnly:true as const})});
  const app=()=>createYxxSelfServiceQuery({pool:f.pool,authorization,store,scopeSecret:secret});
  const query=app(),other=app();
  try{
   await Promise.all(members.map(async(m,i)=>{
    const expected=new Set<string>();
    for(let k=0;k<3;k++)expected.add((await store.accept({scope:m.scope,input:{...request('SAME 合成并发报修 '+i+'-'+k),media_refs:[]}})).receipt.request_ref);
    const list=(cursor:string|null=null)=>query.list({request:m.request,v2:true,limit:1,search:'SAME',status:'OPEN',cursor});
    const start=await list(),cursor=start.next_cursor;
    assert.ok(cursor&&start.items[0]&&expected.delete(start.items[0].ref));
    const foreign=members[(i+1)%members.length];assert.ok(foreign);
    const input={request:m.request,v2:true,limit:1,search:'SAME',status:'OPEN' as const,cursor};
    await Promise.all([other.list(input),query.list({...input,request:foreign.request}),query.list({...input,status:'ACTIVE'}),query.list({...input,source:'WEB'})].map(v=>assert.rejects(v,{code:'YXX_CURSOR_INVALID'})));
    const [second,repeated]=await Promise.all([list(cursor),list(cursor)]);assert.deepEqual(second,repeated);
    const ref=second.items[0]?.ref;assert.ok(ref&&expected.delete(ref));
    await f.pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE request_ref=$1',[ref]);
    const last=await list(cursor);assert.deepEqual(last.items.map(x=>x.ref),[...expected]);assert.equal(last.next_cursor,null);
    const restart=await other.list({...input,limit:20,cursor:null});
    assert.deepEqual(restart.items.map(x=>x.ref),[start.items[0].ref,...expected]);
   }));
  }finally{for(const m of members)m.request.destroy();}
 });
});
