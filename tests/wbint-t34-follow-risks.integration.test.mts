import {observeWorkbenchRequest} from './helpers/card42a-sql-observer.mjs';
import {createRuleFirstOrchestrator} from '../app/server/src/p2-015-rule-first-orchestrator.mjs';
import {createSafeActionExecutor,createExistingTicketCommandPort} from '../app/server/src/p2-015-safe-action-executor.mjs';
import {createP2016GuidedJourneyStore,p2016TicketSourceIntake} from '../app/server/src/p2-016-guided-journey.mjs';
import {createDecisionStore} from '../app/server/src/p2-015-decision-store.mjs';
import {createManualReviewStore} from '../app/server/src/p2-015-manual-review.mjs';
import {createServiceIntakeDecisionPort} from '../app/server/src/p2-015-service-intake-decision-port.mjs';
import {createPilotTicketCore} from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {seedPersistedIntake} from './helpers/p2-015-postgres-harness.mjs';
import {followSchemaReady,migrateWorkbenchFollow} from '../app/server/scripts/workbench-follow-migrate.mjs';
import {lockP2016Realtime} from '../app/server/src/p2-016-realtime-appender.mjs';
import type {PostgresPool,PostgresTransaction} from '../app/server/src/platform/postgres-pool.mjs';
import type {WorkbenchFollowCommand} from '../contracts/workbench_item_follow_contracts.js';
import type {P2016EnabledRuntime} from '../app/server/src/p2-016-runtime.mjs';
import {migrateTicketSelfHandling} from '../app/server/scripts/ticket-self-handling-migrate.mjs';
import {migrateTicketStaffCompletion} from '../app/server/scripts/ticket-staff-completion-migrate.mjs';
import {migrateTicketReopenRounds} from '../app/server/scripts/ticket-reopen-rounds-migrate.mjs';
import {migrateBotReporterFeedback} from '../app/server/scripts/bot-reporter-feedback-migrate.mjs';
interface Fixture {runtime:P2016EnabledRuntime;pool:PostgresPool;databaseUrl:string;origin:string;cookies:string[];principals:{id:string}[];tickets:{ticket:{id:string};intake:{intakeId:string}}[];processReviewIntake:(id:string)=>Promise<unknown>}
function object(v:unknown):Record<string,unknown>{assert.ok(v&&typeof v==='object'&&!Array.isArray(v));return v as Record<string,unknown>;}
function text(v:unknown):string{assert.equal(typeof v,'string');return v as string;}
function rows(v:unknown):Record<string,unknown>[]{assert.ok(Array.isArray(v));return v.map(object);}
function client(f:Fixture,actor=2){
 const get=(path:string)=>fetch(f.origin+path,{headers:{cookie:f.cookies[actor]}});
 const read=async(path:string)=>{const r=await get(path);assert.equal(r.status,200,await r.clone().text());return object(await r.json());};
 const postCommand=(path:string,body:{client_command_id:string},csrf:unknown,headers:Record<string,string>={})=>
  fetch(f.origin+path,{method:'POST',headers:{cookie:f.cookies[actor],origin:f.origin,'content-type':'application/json','x-csrf-token':text(csrf),'idempotency-key':body.client_command_id,...headers},body:JSON.stringify(body)});
 const post=(path:string,body:WorkbenchFollowCommand,csrf:unknown,headers:Record<string,string>={})=>
  postCommand(path+'/follow',body,csrf,{'if-match':'"'+body.expected_follow_version+'"',...headers});
 return {get,read,post,postCommand};
}
function command(detail:Record<string,unknown>,following:boolean):WorkbenchFollowCommand{
 const item=object(detail.item),attention=object(item.attention),kind=item.kind;assert.ok(kind==='ticket'||kind==='review'||kind==='intake');
 return {client_command_id:randomUUID(),canonical_item:{kind,id:text(item.id)},expected_follow_version:text(attention.follow_version),following};
}
async function facts(f:Fixture){return (await f.pool.query(`SELECT
 (SELECT count(*)::integer FROM pilot_ticket.ticket_event) AS events,
 (SELECT count(*)::integer FROM conversation.assignment) AS assignments,
 (SELECT count(*)::integer FROM communication.outbox) AS communication,
 (SELECT count(*)::integer FROM notification.outbox) AS notifications`)).rows[0];}

test('T34 default OFF keeps the existing host ready without 044 or follow SQL',async()=>{
 for(const partialSchemaOnly of [true,false])await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f),target=f.tickets[1];assert.ok(target);const path='/api/workbench/items/ticket/'+target.ticket.id;
  const bootstrap=await http.read('/api/lifecycle/bootstrap');assert.equal(bootstrap.workbench_follow_enabled,false);assert.equal(bootstrap.workbench_follow_draft_recovery_enabled,false);
  const detail=await http.read(path);assert.equal(Object.hasOwn(object(detail.item),'attention'),false);
  assert.equal((await http.get('/api/workbench/board?column=pending&scope=related')).status,400);
  assert.equal((await http.get(path+'/follow/commands/'+randomUUID())).status,404);
  const followTable=(await f.pool.query("SELECT to_regclass('pilot_ticket.workbench_item_follow') IS NOT NULL AS present")).rows[0];
  assert.equal(followTable?.present,!partialSchemaOnly);
  const initial=await f.runtime.coordinator.backlog(),bound=Math.ceil(initial.total/f.runtime.coordinator.batchSize)+3;
  let drained=false;for(let step=0;step<bound;step++){const result=await f.runtime.coordinator.runOnce();assert.ok(result.streams.every(stream=>stream.failures.length===0));const remaining=await f.runtime.coordinator.backlog();if(result.processed===0&&remaining.total===0){drained=true;break;}}
  assert.equal(drained,true,'the existing host requires the actual fixture projection to finish before readiness');
  const ready=await fetch(f.origin+'/health/ready'),checks=object(object(await ready.json()).checks);
  assert.equal(Object.hasOwn(checks,'workbench_follow_schema'),false);
  const failed=Object.keys(checks).filter(name=>checks[name]!==true).sort();
  if(partialSchemaOnly){
   assert.deepEqual(failed,['fk_indexes_schema','realtime_stream_tail_schema','retention_time_contract_schema']);
   assert.equal(ready.status,503);
  }else{
   assert.deepEqual(failed,[]);
   assert.equal(ready.status,200);
  }
 },{chronologicalTicketEvents:true,partialSchemaOnly});
});

test('T34 explicit intent uses exact HTTP fences and concurrent CAS, with caller-only receipts and current READ before replay',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f),target=f.tickets[1],principal=f.principals[1];assert.ok(target&&principal);
  const path='/api/workbench/items/ticket/'+target.ticket.id,bootstrap=await http.read('/api/lifecycle/bootstrap'),before=await facts(f),initial=command(await http.read(path),true);
  assert.equal(bootstrap.workbench_follow_enabled,true);assert.equal(bootstrap.workbench_follow_draft_recovery_enabled,false,'Follow is available independently of optional browser recovery');
  for(const [headers,status] of [[{'idempotency-key':randomUUID()},400],[{'if-match':'"'+ '0'.repeat(64)+'"'},409],[{'x-csrf-token':'invalid'},403],[{origin:'https://attacker.invalid'},403]] as const)
   assert.equal((await http.post(path,initial,bootstrap.csrf_token,headers)).status,status);
  assert.equal((await f.pool.query('SELECT count(*)::integer AS n FROM pilot_ticket.workbench_item_follow')).rows[0]?.n,0);
  const competing={...initial,client_command_id:randomUUID()};
  const results=await runContenders(f.pool,lockIntake(target.intake.intakeId),
    {post:()=>http.post(path,initial,bootstrap.csrf_token),wait:intakeWait},{post:()=>http.post(path,competing,bootstrap.csrf_token),wait:streamWait},
    (first,second)=>{assert.equal(first.receipt_write_lock,false);assert.equal(second.receipt_write_lock,false);});
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);const winner=results[0]?.status===200?initial:competing;
  const conflict=results.find(r=>r.status===409);assert.ok(conflict);
  assert.equal(object(object(await conflict.json()).error).code,'P2_016_VERSION_CONFLICT');
  assert.deepEqual((await f.pool.query('SELECT principal_id::text,source_intake_id::text,following,row_version::text FROM pilot_ticket.workbench_item_follow')).rows,
   [{principal_id:principal.id,source_intake_id:target.intake.intakeId,following:true,row_version:'1'}]);
  const receipt=await http.read(path+'/follow/commands/'+winner.client_command_id);assert.equal(receipt.state,'COMMITTED');
  assert.equal((await http.post(path,winner,bootstrap.csrf_token)).status,200);
  assert.equal((await http.post(path,{...winner,following:false},bootstrap.csrf_token)).status,409);
  assert.equal((await client(f,0).read(path+'/follow/commands/'+winner.client_command_id)).state,'UNKNOWN');
  assert.deepEqual(await facts(f),before);
  await createPilotAccessService({pool:f.pool}).upsertPrincipal({wecomUserId:'web01-synthetic-1',displayName:'合成已转出人员',roles:['HANDLER'],resolverTeamIds:[]});
  for(const response of [await http.get(path),await http.get(path+'/follow/commands/'+winner.client_command_id),await http.post(path,winner,bootstrap.csrf_token)])assert.equal(response.status,404);
  assert.equal(rows((await http.read('/api/workbench/board?column=pending&scope=related')).items).some(item=>item.id===target.ticket.id),false);
  assert.deepEqual(await facts(f),before);
 },{workbenchFollowEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
});

async function waitForLock(pool:PostgresPool,blocker:number,statement:string) {
  const deadline=performance.now()+5000;
  while(performance.now()<deadline) {
    const {rows:[waiter]}=await pool.query<{pid:number;receipt_write_lock:boolean}>(`
      SELECT a.pid, EXISTS (
        SELECT 1 FROM pg_locks l WHERE l.pid=a.pid AND l.granted
          AND l.relation='pilot_ticket.ticket_command_receipt'::regclass AND l.mode='RowExclusiveLock'
      ) AS receipt_write_lock
      FROM pg_stat_activity a
      WHERE a.datname=current_database() AND a.state='active' AND a.wait_event_type='Lock'
        AND a.query LIKE $2 AND $1=ANY(pg_blocking_pids(a.pid))`,[blocker,statement]);
    if(waiter)return waiter;
  }
  assert.fail('No command blocked on '+statement+' behind backend '+blocker);
}

const intakeWait='SELECT id FROM intake.service_intake % FOR NO KEY UPDATE';
const streamWait='SELECT pg_advisory_xact_lock(%CONVERSATION_WORKBENCH%';
const lockIntake=(id:string)=>(tx:PostgresTransaction)=>tx.query('SELECT id FROM intake.service_intake WHERE id=$1::uuid FOR NO KEY UPDATE',[id]);

type Waiter=Awaited<ReturnType<typeof waitForLock>>;
type CompetingRequest={post:()=>Promise<Response>;wait:string};
async function runContenders(pool:PostgresPool,hold:(tx:PostgresTransaction)=>Promise<unknown>,
  first:CompetingRequest,second:CompetingRequest,observe:(a:Waiter,b:Waiter)=>void|Promise<void>){
  const holder=await pool.connect();
  let requestA:Promise<Response>|undefined,requestB:Promise<Response>|undefined;
  try{
    await holder.query('BEGIN');
    await hold(holder);
    const {rows:[backend]}=await holder.query<{pid:number}>('SELECT pg_backend_pid() AS pid');
    assert.ok(backend);
    requestA=first.post();void requestA.catch(()=>{});
    const waitingA=await waitForLock(pool,backend.pid,first.wait);
    requestB=second.post();void requestB.catch(()=>{});
    const waitingB=await waitForLock(pool,waitingA.pid,second.wait);
    await observe(waitingA,waitingB);
  }finally{
    try{await holder.query('ROLLBACK');}finally{holder.release();}
    await Promise.allSettled([requestA,requestB]);
  }
  const responses=[await requestA,await requestB] as const;
  return responses;
}

for(const samePrincipal of [true,false]) {
  const scenario=samePrincipal?'the stale command records a version conflict':'both operators commit their personal Follow';
  test('T34 Follow locks the intake before the receipt and '+scenario,{timeout:30000},async()=>{
    await withWeb01Fixture(async(f:Fixture)=>{
      const target=f.tickets[1];assert.ok(target);
      const path='/api/workbench/items/ticket/'+target.ticket.id;
      const first=client(f,2),second=client(f,samePrincipal?2:0);
      const firstSession=await first.read('/api/lifecycle/bootstrap'),secondSession=await second.read('/api/lifecycle/bootstrap');
      const a=command(await first.read(path),true),b=command(await second.read(path),true);
      const firstId=text(firstSession.principal_id),secondId=text(secondSession.principal_id);
      assert.notEqual(a.client_command_id,b.client_command_id);
      assert.equal(firstId===secondId,samePrincipal);
      assert.equal(a.expected_follow_version===b.expected_follow_version,samePrincipal);

      const [responseA,responseB]=await runContenders(f.pool,lockIntake(target.intake.intakeId),
        {post:()=>first.post(path,a,firstSession.csrf_token),wait:intakeWait},
        {post:()=>second.post(path,b,secondSession.csrf_token),wait:streamWait},async(waitingA,waitingB)=>{
          // Even an uncommitted receipt INSERT would retain the table's RowExclusiveLock.
          assert.equal(waitingA.receipt_write_lock,false);
          assert.equal(waitingB.receipt_write_lock,false);
          assert.equal((await f.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',[b.client_command_id])).rowCount,0);
        });
      assert.equal(responseA.status,200,await responseA.clone().text());
      assert.equal(responseB.status,samePrincipal?409:200,await responseB.clone().text());
      if(samePrincipal)assert.deepEqual(await responseB.json(),{error:{code:'P2_016_VERSION_CONFLICT',retryable:false}});

      const follows=await f.pool.query(`SELECT principal_id,following,row_version::text FROM pilot_ticket.workbench_item_follow
        WHERE source_intake_id=$1::uuid ORDER BY principal_id`,[target.intake.intakeId]);
      const owners=samePrincipal?[firstId]:[firstId,secondId].sort();
      assert.deepEqual(follows.rows,owners.map(principal_id=>({principal_id,following:true,row_version:'1'})));
      const receipts=await f.pool.query(`SELECT client_command_id,actor_principal_id,state,error_code FROM pilot_ticket.ticket_command_receipt
        WHERE command_type='WORKBENCH_ITEM_FOLLOW' AND source_intake_id=$1::uuid
        ORDER BY (client_command_id=$2::uuid) DESC`,[target.intake.intakeId,a.client_command_id]);
      assert.deepEqual(receipts.rows,[
        {client_command_id:a.client_command_id,actor_principal_id:firstId,state:'COMMITTED',error_code:null},
        {client_command_id:b.client_command_id,actor_principal_id:secondId,state:samePrincipal?'FAILED':'COMMITTED',error_code:samePrincipal?'P2_016_VERSION_CONFLICT':null}
      ]);
    },{workbenchFollowEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
  });
}

async function projectReviewMaterial(f:Fixture){
  const initial=await f.runtime.coordinator.backlog(),limit=Math.ceil(initial.total/f.runtime.coordinator.batchSize)+3;
  for(let step=0;step<limit;step++){
    const incoming=await f.runtime.coordinator.runOnce(),material=await f.runtime.realtimeProjector.runOnce({limit:100});
    assert.ok(incoming.streams.every(stream=>stream.failures.length===0));
    if(!incoming.processed&&!material.processed&&(await f.runtime.coordinator.backlog()).total===0)return;
  }
  assert.fail('Review material projection did not settle');
}

for(const sameUuid of [true,false])for(const followFirst of [true,false]){
  test('T34 '+(sameUuid?'same UUID':'distinct UUIDs')+' Follow and Resolve-and-Start on one Review with '+(followFirst?'Follow':'Resolve-and-Start')+' first',{timeout:30000},async()=>{
    await withWeb01Fixture(async(f:Fixture)=>{
      const http=client(f,0),session=await http.read('/api/lifecycle/bootstrap');
      const source=await seedPersistedIntake({pool:f.pool,requestType:'INCIDENT',status:'RECEIVED',text:'（合成）网络交换机故障，整个合成病区网络已中断。人工已经核实为明确故障。'});
      await projectReviewMaterial(f);
      await f.processReviewIntake(source.intakeId);
      await projectReviewMaterial(f);
      const {rows:[review]}=await f.pool.query<{id:string}>("SELECT id FROM intake.manual_review_item WHERE service_intake_id=$1::uuid AND status='PENDING'",[source.intakeId]);
      assert.ok(review);
      const reviewPath='/api/manual-reviews/'+review.id,followPath='/api/workbench/items/review/'+review.id;
      const detail=await http.read(reviewPath),context=await http.read(reviewPath+'/resolve-and-start-context');
      assert.equal(context.expected_ticket,null);assert.equal(context.allowed,true);
      const follow=command(await http.read(followPath),true);assert.deepEqual(follow.canonical_item,{kind:'review',id:review.id});
      const start={client_command_id:sameUuid?follow.client_command_id:randomUUID(),expected_row_version:text(detail.row_version),expected_material_basis:text(object(detail.material_basis).current_hash),
        resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'HUMAN_CONFIRMED',expected_ticket:null,resolver_team_id:'PILOT_IT',communication_choice:'RETAIN_CURRENT',sessions:[]};
      const postFollow=()=>http.post(followPath,follow,session.csrf_token);
      const postStart=()=>http.postCommand(reviewPath+'/resolve-and-start',start,session.csrf_token,{'if-match':'"'+start.expected_row_version+'"'});
      const responses=await runContenders(f.pool,lockP2016Realtime,
        {post:followFirst?postFollow:postStart,wait:streamWait},{post:followFirst?postStart:postFollow,wait:streamWait},
        (first,second)=>{assert.equal(first.receipt_write_lock,false);assert.equal(second.receipt_write_lock,false);});
      if(sameUuid){
        assert.equal(responses[0].status,200,await responses[0].clone().text());
        assert.equal(responses[1].status,409,await responses[1].clone().text());
        assert.deepEqual(await responses[1].json(),{error:{code:'P2_016_COMMAND_CONFLICT',retryable:false}});
        assert.equal((await f.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[follow.client_command_id])).rowCount,1);
        return;
      }
      const started=responses[followFirst?1:0],followed=responses[followFirst?0:1];
      assert.equal(started.status,200,await started.clone().text());
      const resolved=object(await started.json());assert.equal(resolved.status,'RESOLVED');assert.equal(resolved.review_id,review.id);
      assert.equal(followed.status,followFirst?200:409,await followed.clone().text());
      if(!followFirst)assert.deepEqual(await followed.json(),{error:{code:'P2_016_VERSION_CONFLICT',retryable:false}});
      const attention=object(object((await http.read('/api/workbench/items/ticket/'+text(resolved.ticket_id))).item).attention);
      assert.equal(attention.following,followFirst);
      assert.equal((await http.read(followPath+'/follow/commands/'+follow.client_command_id)).state,followFirst?'COMMITTED':'FAILED');
    },{workbenchFollowEnabled:true,workbenchManualReviewEnabled:true,workbenchReviewResolveAndStartEnabled:true,ticketSelfHandlingEnabled:true,
      ticketConversationSelfHandlingEnabled:true,ticketSelfHandlingWebSource:false,manualProjection:true,chronologicalTicketEvents:true});
  });
}

for(const followFirst of [false,true]){
 test('T34 Follow and Manual Report share a UUID with '+(followFirst?'Follow':'Manual Report')+' first',{timeout:30000},async()=>{
  await withWeb01Fixture(async(f:Fixture)=>{
    const target=f.tickets[1];assert.ok(target);
    const http=client(f,0),session=await http.read('/api/lifecycle/bootstrap'),path='/api/workbench/items/ticket/'+target.ticket.id;
    const follow=command(await http.read(path),true);
    const report={schema_version:1,client_command_id:follow.client_command_id,source:'PHONE',description:'（合成）电话报修：打印机无法打印。',
      location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'合成报修人',contact:'内线1234',department:'合成科室'}};
    const postReport=()=>http.postCommand('/api/workbench/reports',report,session.csrf_token);
    const postFollow=()=>http.post(path,follow,session.csrf_token);
    const [accepted,conflict]=await runContenders(f.pool,lockP2016Realtime,
      {post:followFirst?postFollow:postReport,wait:streamWait},{post:followFirst?postReport:postFollow,wait:streamWait},
      (first,second)=>{assert.equal(first.receipt_write_lock,false);assert.equal(second.receipt_write_lock,false);});
    assert.equal(accepted.status,followFirst?200:202,await accepted.clone().text());
    assert.equal(conflict.status,409,await conflict.clone().text());
    assert.deepEqual(await conflict.json(),{error:{code:'P2_016_COMMAND_CONFLICT',retryable:false}});
    const receipt=await f.pool.query('SELECT command_type,state FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid',
      ['P2_016:'+text(session.principal_id),follow.client_command_id]);
    assert.deepEqual(receipt.rows,[{command_type:followFirst?'WORKBENCH_ITEM_FOLLOW':'WORKBENCH_MANUAL_REPORT',state:'COMMITTED'}]);
    assert.equal(object(object((await http.read(path)).item).attention).following,followFirst);
  },{workbenchFollowEnabled:true,workbenchManualReportsEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
 });
}

test('T34 Intake retention expires after Follow begins waiting and before its receipt',{timeout:30000},async()=>{
  await withWeb01Fixture(async(f:Fixture)=>{
    const http=client(f,0),session=await http.read('/api/lifecycle/bootstrap');
    const source=await seedPersistedIntake({pool:f.pool,text:'（合成）待判断受理材料。'}),path='/api/workbench/items/intake/'+source.intakeId;
    const follow=command(await http.read(path),true);
    const holder=await f.pool.connect();
    let pending:Promise<Response>|undefined;
    try{
      await holder.query('BEGIN');await lockIntake(source.intakeId)(holder);
      const {rows:[backend]}=await holder.query<{pid:number}>('SELECT pg_backend_pid() AS pid');assert.ok(backend);
      pending=http.post(path,follow,session.csrf_token);void pending.catch(()=>{});
      const waiting=await waitForLock(f.pool,backend.pid,intakeWait);assert.equal(waiting.receipt_write_lock,false);
      // Pick the cutoff after the wait is observed, so transaction-start time must still pass it.
      const deadline=await holder.query<{epoch:string}>(`WITH cutoff AS (SELECT (platform.physical_epoch_ms()/1000+1)*1000 AS epoch)
        UPDATE intake.service_intake SET retention_until_epoch_ms=cutoff.epoch,retention_until=platform.local_from_epoch_ms(cutoff.epoch)
        FROM cutoff WHERE id=$1::uuid RETURNING cutoff.epoch::text`,[source.intakeId]);
      const epoch=deadline.rows[0]?.epoch;assert.ok(epoch);
      const until=performance.now()+5000;
      let expired=false;
      while(!expired&&performance.now()<until){
        expired=(await holder.query<{expired:boolean}>('SELECT platform.physical_epoch_ms()>=$1::bigint AS expired',[epoch])).rows[0]?.expired===true;
      }
      assert.equal(expired,true);
      await holder.query('COMMIT');
    }finally{
      try{await holder.query('ROLLBACK');}finally{holder.release();}
      await pending?.catch(()=>{});
    }
    const response=await pending;assert.equal(response.status,404,await response.clone().text());
    assert.deepEqual(await response.json(),{error:{code:'P2_016_NOT_FOUND',retryable:false}});
    assert.equal((await http.get(path)).status,404);
    assert.equal((await f.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',[follow.client_command_id])).rowCount,0);
    assert.equal((await f.pool.query('SELECT principal_id FROM pilot_ticket.workbench_item_follow WHERE source_intake_id=$1::uuid',[source.intakeId])).rowCount,0);
  },{workbenchFollowEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
});

test('T34 guided Review resolution and Ticket Follow include the distinct Ticket source before either receipt', {timeout:30000},async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const target=f.tickets[0];assert.ok(target);
  const direct=await seedPersistedIntake({pool:f.pool,chatType:'single',requestType:'INCIDENT',status:'RECEIVED',text:'（合成）交换机故障，已核实整个病区的网络中断。'});
  await projectReviewMaterial(f);
  assert.notEqual(direct.intakeId,target.intake.intakeId);
  await f.pool.query(`INSERT INTO intake.channel_leg(journey_id,leg_ordinal,leg_type,source_intake_id,conversation_session_id,origin_channel_message_id,provider_context_hash,channel_identity_hash,reporter_identity_hash,opened_at)
    SELECT j.id,2,'DIRECT_GUIDED',$1::uuid,s.id,$2::bigint,repeat('a',64),repeat('b',64),j.reporter_identity_hash,platform.local_now()
    FROM intake.contact_journey j LEFT JOIN conversation.session s ON s.service_intake_id=$1::uuid WHERE j.origin_intake_id=$3::uuid`,[direct.intakeId,direct.messageId,target.intake.intakeId]);
  const decisions=createDecisionStore({sourceWindowScope:'CHANNEL_LEG'});
  const producer=createRuleFirstOrchestrator({pool:f.pool,identityHmacKey:'web01-only-synthetic-identity-key',journeyStore:createP2016GuidedJourneyStore(),decisionStore:decisions,
    safeActionExecutor:createSafeActionExecutor({intakeDecisionPort:createServiceIntakeDecisionPort(),ticketCommandPort:createExistingTicketCommandPort({ticketCore:createPilotTicketCore({pool:f.pool})}),manualReviewStore:createManualReviewStore(),decisionStore:decisions}),
    ruleEngine:{catalog_version:'GUIDED_FIXTURE',rule_set_version:'GUIDED_FIXTURE',evaluate(){throw new Error('（合成）manual review');}}});
  await producer.processPersistedIntake({service_intake_id:direct.intakeId,feature_flags:{RULE_FIRST_ORCHESTRATION_ENABLED:true,MANUAL_REVIEW_QUEUE_ENABLED:true}});
  await projectReviewMaterial(f);
  const {rows:[review]}=await f.pool.query<{id:string}>("SELECT id FROM intake.manual_review_item WHERE service_intake_id=$1 AND status='PENDING'",[direct.intakeId]);assert.ok(review);
  const db=await f.pool.connect();try{assert.equal(await p2016TicketSourceIntake({transaction:db,intakeId:direct.intakeId}),target.intake.intakeId);}finally{db.release();}
  const http=client(f,0),session=await http.read('/api/lifecycle/bootstrap'),reviewPath='/api/manual-reviews/'+review.id,path='/api/workbench/items/ticket/'+target.ticket.id;
  const material=await http.read(reviewPath),context=await http.read(reviewPath+'/resolve-and-start-context');assert.equal(object(context.expected_ticket).ticket_id,target.ticket.id);assert.equal(context.allowed,true);
  const follow=command(await http.read(path),true),start={client_command_id:randomUUID(),expected_row_version:text(material.row_version),expected_material_basis:text(object(material.material_basis).current_hash),expected_ticket:context.expected_ticket,
    resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'HUMAN_CONFIRMED',resolver_team_id:'PILOT_IT',communication_choice:'RETAIN_CURRENT',sessions:[]};
  const [started,followed]=await runContenders(f.pool,lockIntake(target.intake.intakeId),
    {post:()=>http.postCommand(reviewPath+'/resolve-and-start',start,session.csrf_token,{'if-match':'"'+start.expected_row_version+'"'}),wait:intakeWait},
    {post:()=>http.post(path,follow,session.csrf_token),wait:streamWait},(first,second)=>{assert.equal(first.receipt_write_lock,false);assert.equal(second.receipt_write_lock,false);});
  assert.equal(started.status,200,await started.clone().text());assert.equal(object(await started.json()).ticket_id,target.ticket.id);
  assert.equal(followed.status,200,await followed.clone().text());
  assert.deepEqual((await f.pool.query('SELECT t.status,r.status AS review FROM pilot_ticket.ticket t,intake.manual_review_item r WHERE t.id=$1 AND r.id=$2',[target.ticket.id,review.id])).rows,[{status:'IN_PROGRESS',review:'RESOLVED'}]);
  assert.equal((await f.pool.query('SELECT id FROM pilot_ticket.ticket WHERE source_intake_id=$1',[direct.intakeId])).rowCount,0);
 },{manualProjection:true,workbenchFollowEnabled:true,workbenchManualReviewEnabled:true,workbenchReviewResolveAndStartEnabled:true,ticketSelfHandlingEnabled:true,ticketSelfHandlingWebSource:false,chronologicalTicketEvents:true});
});

test('T34 SQLSTATE 40P01 rolls back the entire command and allows the same UUID to execute',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const target=f.tickets[1];assert.ok(target);
  const http=client(f),session=await http.read('/api/lifecycle/bootstrap'),path='/api/workbench/items/ticket/'+target.ticket.id;
  const intent=command(await http.read(path),true);
  let injections=0;
  const {value:failed}=await observeWorkbenchRequest(f.pool,()=>http.post(path,intent,session.csrf_token),async(sql,owner)=>{
    if(sql.trimStart().startsWith('INSERT INTO pilot_ticket.workbench_item_follow')){
      injections++;await owner.query("DO $$ BEGIN RAISE EXCEPTION '（合成）deadlock' USING ERRCODE='40P01'; END $$");
    }
  });
  assert.equal(injections,1);
  assert.equal(failed.status,503,await failed.clone().text());assert.deepEqual(await failed.json(),{error:{code:'WORKBENCH_STORAGE_FAILED',retryable:true}});
  assert.equal((await f.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[intent.client_command_id])).rowCount,0);
  assert.equal((await f.pool.query('SELECT principal_id FROM pilot_ticket.workbench_item_follow WHERE source_intake_id=$1',[target.intake.intakeId])).rowCount,0);
  const retry=await http.post(path,intent,session.csrf_token);assert.equal(retry.status,200,await retry.clone().text());
  const replay=await http.post(path,intent,session.csrf_token);assert.equal(replay.status,200);const executed=object(await retry.json());assert.equal(executed.replayed,false);assert.deepEqual(await replay.json(),{...executed,replayed:true});
  assert.deepEqual((await f.pool.query('SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[intent.client_command_id])).rows,[{state:'COMMITTED'}]);
 },{workbenchFollowEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
});

test('T34 exact readiness rejects weakened follow CHECK, changed migration checksum, and shared receipt resource CHECK true',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  assert.equal(await followSchemaReady(f.pool),true);assert.equal((await migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'status'})).status,'NOOP_ALREADY_APPLIED');
  const tx=await f.pool.connect();try{
   await tx.query('BEGIN');await tx.query('ALTER TABLE pilot_ticket.workbench_item_follow DROP CONSTRAINT workbench_item_follow_row_version_check');
   await tx.query('ALTER TABLE pilot_ticket.workbench_item_follow ADD CONSTRAINT workbench_item_follow_row_version_check CHECK(true)');
   assert.equal(await followSchemaReady(tx),false);await tx.query('ROLLBACK');
   await tx.query('BEGIN');await tx.query("UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id='044_workbench_item_follow'");
   assert.equal(await followSchemaReady(tx),false);await tx.query('ROLLBACK');
   await tx.query('BEGIN');await tx.query('ALTER TABLE pilot_ticket.ticket_command_receipt DROP CONSTRAINT p2016_command_resource');
   await tx.query('ALTER TABLE pilot_ticket.ticket_command_receipt ADD CONSTRAINT p2016_command_resource CHECK(true)');
   assert.equal(await followSchemaReady(tx),false,'the new source-anchored purpose still requires the exact existing receipt resource fence');await tx.query('ROLLBACK');
   for(const change of [
    'ALTER TABLE pilot_ticket.ticket_command_receipt DROP CONSTRAINT p2016_command_identity',
    'ALTER TABLE pilot_ticket.ticket_command_receipt ALTER COLUMN expected_session_version TYPE integer',
    'DROP INDEX pilot_ticket.p2016_command_actor_idx',
   ]){await tx.query('BEGIN');await tx.query(change);assert.equal(await followSchemaReady(tx),false,'receipt identity, column shape and indexes are part of readiness');await tx.query('ROLLBACK');}
  }finally{await tx.query('ROLLBACK').catch(()=>{});tx.release();}
  for(const migrate of [migrateTicketSelfHandling,migrateTicketStaffCompletion,migrateTicketReopenRounds,migrateBotReporterFeedback])await migrate({databaseUrl:f.databaseUrl,mode:'apply'});
  assert.equal(await followSchemaReady(f.pool),true,'the complete existing 050 actor-purpose guard is a legal optional predecessor');
  assert.equal((await migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'status'})).status,'NOOP_ALREADY_APPLIED');
  const botTx=await f.pool.connect();try{
   await botTx.query('BEGIN');await botTx.query('ALTER TABLE pilot_ticket.ticket_command_receipt DROP CONSTRAINT bot_feedback_actor_purpose');
   await botTx.query('ALTER TABLE pilot_ticket.ticket_command_receipt ADD CONSTRAINT bot_feedback_actor_purpose CHECK(true)');
   assert.equal(await followSchemaReady(botTx),false,'optional Reporter support cannot weaken its full actor-purpose fence');
  }finally{await botTx.query('ROLLBACK');botTx.release();}
  // Reapply only this capability in the owned isolated database. The original
  // predecessor tables and SQL remain in place throughout check/apply/NOOP.
  await f.pool.query("DELETE FROM platform.schema_migration WHERE migration_id='044_workbench_item_follow'");
  await f.pool.query('DROP TABLE pilot_ticket.workbench_item_follow');
  assert.equal((await migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'check'})).status,'CHECK_ROLLBACK_SUCCEEDED');
  assert.equal((await f.pool.query("SELECT to_regclass('pilot_ticket.workbench_item_follow') AS relation")).rows[0]?.relation,null);
  assert.equal((await migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'apply'})).status,'APPLIED');
  assert.equal((await migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'apply'})).status,'NOOP_ALREADY_APPLIED');
 },{workbenchFollowEnabled:true,manualProjection:true,partialSchemaOnly:true});
});

test('T34 a historical UUID waiting on its actual receipt lock rechecks the current caller READ before replay',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f),target=f.tickets[1],principal=f.principals[1];assert.ok(target&&principal);
  const path='/api/workbench/items/ticket/'+target.ticket.id,bootstrap=await http.read('/api/lifecycle/bootstrap'),original=command(await http.read(path),true);
  assert.equal((await http.post(path,original,bootstrap.csrf_token)).status,200);
  const tx=await f.pool.connect();let pending:Promise<Response>|undefined;
  try{
   await tx.query('BEGIN');await tx.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid FOR UPDATE',['P2_016:'+principal.id,original.client_command_id]);
   pending=http.post(path,original,bootstrap.csrf_token);
   let waiting=false;
   for(let i=0;i<100;i++){
    waiting=(await f.pool.query<{waiting:boolean}>("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND wait_event_type='Lock' AND query ILIKE '%ticket_command_receipt%') AS waiting")).rows[0]?.waiting===true;
    if(waiting)break;await new Promise(resolve=>setTimeout(resolve,50));
   }
   assert.equal(waiting,true,'the same principal command must reach the real receipt wait before authority is changed');
   await f.pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid',[principal.id]);
   await tx.query('COMMIT');assert.equal((await pending).status,404,'an old command cannot replay using the grant checked before the wait');
   assert.equal((await f.pool.query('SELECT count(*)::integer AS n FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid AND state=\'COMMITTED\'',['P2_016:'+principal.id,original.client_command_id])).rows[0]?.n,1);
  }finally{await tx.query('ROLLBACK').catch(()=>{});tx.release();await pending?.catch(()=>{});}
 },{workbenchFollowEnabled:true,manualProjection:true});
});

test('T34 Review conversion preserves the original UUID, canonical de-duplication and every current caller anchor cancel fence',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f,0),source=await seedPersistedIntake({pool:f.pool,text:'T34 独立合成待复核报修。'});await f.processReviewIntake(source.intakeId);
  const review=(await f.pool.query<{id:string}>('SELECT id::text FROM intake.manual_review_item WHERE service_intake_id=$1::uuid',[source.intakeId])).rows[0];assert.ok(review);
  const alias='/api/workbench/items/review/'+review.id,bootstrap=await http.read('/api/lifecycle/bootstrap'),original=command(await http.read(alias),true);
  assert.equal((await http.post(alias,original,bootstrap.csrf_token)).status,200);
  const context=await http.read('/api/manual-reviews/'+review.id),resolution={client_command_id:randomUUID(),expected_row_version:context.row_version,expected_material_basis:object(context.material_basis).current_hash,resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'EXPLICIT_HUMAN_CHOICE'};
  const resolved=await fetch(f.origin+'/api/manual-reviews/'+review.id+'/resolve',{method:'POST',headers:{cookie:f.cookies[0],origin:f.origin,'content-type':'application/json','x-csrf-token':text(bootstrap.csrf_token),'idempotency-key':resolution.client_command_id,'if-match':'"'+text(resolution.expected_row_version)+'"'},body:JSON.stringify(resolution)});assert.equal(resolved.status,200,await resolved.clone().text());
  const converted=await http.read(alias),ticket=object(converted.item);assert.equal(ticket.kind,'ticket');assert.equal(object(ticket.attention).following,true);
  assert.equal((await http.post(alias,original,bootstrap.csrf_token)).status,200,'the original alias intent replays after authorized canonical conversion');
  const currentPath='/api/workbench/items/ticket/'+text(ticket.id),secondSource=await seedPersistedIntake({pool:f.pool,text:'T34 第二个实际源锚点。'});await f.processReviewIntake(secondSource.intakeId);
  const second=(await f.pool.query<{id:string}>('SELECT id::text FROM intake.manual_review_item WHERE service_intake_id=$1::uuid',[secondSource.intakeId])).rows[0];assert.ok(second);
  const secondPath='/api/workbench/items/review/'+second.id,secondCommand=command(await http.read(secondPath),true);assert.equal((await http.post(secondPath,secondCommand,bootstrap.csrf_token)).status,200);
  // Test-owned actual source links, with no duplicate ownership or synthetic Follow projection.
  await f.pool.query('UPDATE intake.manual_review_item SET linked_ticket_id=$2::uuid WHERE id=$1::uuid',[second.id,ticket.id]);
  await f.pool.query('UPDATE intake.contact_journey SET linked_ticket_id=$2::uuid WHERE id=(SELECT journey_id FROM intake.manual_review_item WHERE id=$1::uuid)',[second.id,ticket.id]);
  const related=rows((await http.read('/api/workbench/board?column=pending&scope=related')).items);assert.equal(related.filter(item=>item.id===ticket.id).length,1);assert.equal(related.some(item=>item.id===second.id),false);
  const cancel=command(await http.read(currentPath),false);assert.equal((await http.post(currentPath,cancel,bootstrap.csrf_token)).status,200);
  assert.equal((await f.pool.query('SELECT count(*)::integer AS n FROM pilot_ticket.workbench_item_follow WHERE principal_id=$1::uuid AND following AND source_intake_id=ANY($2::uuid[])',[f.principals[0]?.id,[source.intakeId,secondSource.intakeId]])).rows[0]?.n,0);
  await f.pool.query('UPDATE intake.manual_review_item SET linked_ticket_id=NULL WHERE id=$1::uuid',[second.id]);await f.pool.query('UPDATE intake.contact_journey SET linked_ticket_id=NULL WHERE id=(SELECT journey_id FROM intake.manual_review_item WHERE id=$1::uuid)',[second.id]);
  assert.equal(object(object((await http.read(secondPath)).item).attention).following,false,'unlinking the old Review must not resurrect an already cancelled caller anchor');
  assert.equal((await http.post(alias,original,bootstrap.csrf_token)).status,200,'historical replay acknowledges the earlier result without re-following');
  assert.equal(object(object((await http.read(currentPath)).item).attention).following,false);
 },{workbenchFollowEnabled:true,workbenchManualReviewEnabled:true,workbenchDraftRecoveryEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
});

test('T34 a real communication transfer removes only responsibility, while explicit caller follow remains until cancelled',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f),admin=client(f,0),target=f.tickets[0],next=f.principals[0];assert.ok(target&&next);
  const backlog=await f.runtime.coordinator.backlog(),bound=Math.ceil(backlog.total/f.runtime.coordinator.batchSize)+3;
  let drained=false;for(let i=0;i<bound;i++){const result=await f.runtime.coordinator.runOnce();assert.ok(result.streams.every(stream=>stream.failures.length===0));if(result.processed===0&&(await f.runtime.coordinator.backlog()).total===0){drained=true;break;}}assert.equal(drained,true);
  const path='/api/workbench/items/ticket/'+target.ticket.id,bootstrap=await http.read('/api/lifecycle/bootstrap');
  assert.equal(rows((await http.read('/api/workbench/board?column=pending&scope=related')).items).length,0,'ordinary reads and visibility never add personal attention');
  const context=rows((await http.read('/api/tickets/'+target.ticket.id+'/related-conversations')).items)[0];assert.ok(context);
  const sessionId=text(context.session_id),control=async(action:string,rowVersion:unknown,extra:Record<string,unknown>={})=>{
   const body={client_command_id:randomUUID(),expected_row_version:Number(rowVersion),reason_code:'T34_EXPLICIT_COMMUNICATION',...extra};
   assert.ok(Number.isSafeInteger(body.expected_row_version)&&body.expected_row_version>=1);
   const response=await fetch(f.origin+'/api/conversations/'+sessionId+'/'+action,{method:'POST',headers:{cookie:f.cookies[2],origin:f.origin,'content-type':'application/json','x-csrf-token':text(bootstrap.csrf_token),'idempotency-key':body.client_command_id,'if-match':'"'+body.expected_row_version+'"'},body:JSON.stringify(body)});
   assert.equal(response.status,200,await response.clone().text());return object(await response.json());
  };
  await control('takeover',context.session_row_version);
  const communicating=await http.read(path);assert.deepEqual(object(object(communicating.item).attention).related_reasons,['COMMUNICATION']);
  const explicit=command(communicating,true);assert.equal((await http.post(path,explicit,bootstrap.csrf_token)).status,200);
  const current=rows((await http.read('/api/tickets/'+target.ticket.id+'/related-conversations')).items)[0];assert.ok(current);
  await control('transfer',current.session_row_version,{target_principal_id:next.id});
  const transferred=await http.read(path);assert.deepEqual(object(object(transferred.item).attention).related_reasons,['FOLLOW']);
  assert.equal(rows((await http.read('/api/workbench/board?column=pending&scope=related')).items).filter(item=>item.id===target.ticket.id).length,1);
  const cancel=command(transferred,false);assert.equal((await http.post(path,cancel,bootstrap.csrf_token)).status,200);
  assert.equal(rows((await http.read('/api/workbench/board?column=pending&scope=related')).items).some(item=>item.id===target.ticket.id),false);
  assert.equal(object(object((await http.read(path)).item).attention).following,false);
  assert.equal((await admin.read('/api/tickets/'+target.ticket.id)).assignee_id,null,'communication and personal attention never give Ticket handling ownership');
 },{ticketSelfHandlingWebSource:false,ticketConversationSelfHandlingEnabled:true,chronologicalTicketEvents:true,manualProjection:true,workbenchFollowEnabled:true});
});

test('T34 readiness and migration NOOP reject the actual active index when invalid or not ready',async t=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  for(const attribute of ['indisvalid','indisready'] as const){
   const changed=await f.pool.query<{indisvalid:boolean;indisready:boolean}>(`UPDATE pg_index SET ${attribute}=false WHERE indexrelid=to_regclass('pilot_ticket.workbench_item_follow_active_idx') AND indrelid=to_regclass('pilot_ticket.workbench_item_follow') RETURNING indisvalid,indisready`);
   assert.equal(changed.rowCount,1);assert.equal(changed.rows[0]?.[attribute],false);
   t.diagnostic('T34_ACTUAL_OWNED_INDEX_STATE '+JSON.stringify({attribute,...changed.rows[0]}));
   try{
    assert.equal(await followSchemaReady(f.pool),false,'the active index definition alone cannot prove a valid, ready index');
    await assert.rejects(migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'status'}),{code:'P2_016_ACTION_FAILED'});
   }finally{await f.pool.query(`UPDATE pg_index SET ${attribute}=true WHERE indexrelid=to_regclass('pilot_ticket.workbench_item_follow_active_idx') AND indrelid=to_regclass('pilot_ticket.workbench_item_follow')`);}
  }
  assert.equal(await followSchemaReady(f.pool),true);
 },{workbenchFollowEnabled:true,manualProjection:true});
});

test('T34 a non-durable Follow relation is refused by readiness and migration status',async t=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  await f.pool.query('ALTER TABLE pilot_ticket.workbench_item_follow SET UNLOGGED');
  try{
   const relation=(await f.pool.query("SELECT relkind,relpersistence,relispartition FROM pg_class WHERE oid=to_regclass('pilot_ticket.workbench_item_follow')")).rows[0];
   assert.equal(relation?.relpersistence,'u');t.diagnostic('T34_ACTUAL_OWNED_RELATION '+JSON.stringify(relation));
   assert.equal(await followSchemaReady(f.pool),false,'a marker and matching columns cannot certify a non-durable personal fact');
   await assert.rejects(migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'status'}),{code:'P2_016_ACTION_FAILED'});
  }finally{await f.pool.query('ALTER TABLE pilot_ticket.workbench_item_follow SET LOGGED');}
 },{workbenchFollowEnabled:true,manualProjection:true});
});

test('T34 an actual write-suppressing trigger cannot produce a successful Follow acknowledgement',async t=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f),target=f.tickets[1];assert.ok(target);const path='/api/workbench/items/ticket/'+target.ticket.id;
  const bootstrap=await http.read('/api/lifecycle/bootstrap'),original=command(await http.read(path),true);
  await f.pool.query('CREATE FUNCTION pilot_ticket.t34_suppress_follow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$');
  await f.pool.query('CREATE TRIGGER t34_suppress_follow BEFORE INSERT OR UPDATE ON pilot_ticket.workbench_item_follow FOR EACH ROW EXECUTE FUNCTION pilot_ticket.t34_suppress_follow()');
  try{
   const response=await http.post(path,original,bootstrap.csrf_token),body:unknown=await response.json();
   const persisted=(await f.pool.query('SELECT source_intake_id::text,following FROM pilot_ticket.workbench_item_follow')).rows;
   const receipt=(await f.pool.query('SELECT state FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1::uuid',[original.client_command_id])).rows;
   t.diagnostic('T34_ACTUAL_SUPPRESSED_WRITE_ACK '+JSON.stringify({status:response.status,body,persisted,receipt}));
   assert.equal(response.status,503,'catalog drift must fail closed before an unfulfilled intent is acknowledged');
   assert.equal(await followSchemaReady(f.pool),false);
   assert.equal((await f.pool.query('SELECT count(*)::integer AS n FROM pilot_ticket.workbench_item_follow')).rows[0]?.n,0);
   assert.equal((await f.pool.query("SELECT count(*)::integer AS n FROM pilot_ticket.ticket_command_receipt WHERE command_type='WORKBENCH_ITEM_FOLLOW' AND state='COMMITTED'")).rows[0]?.n,0);
  }finally{await f.pool.query('DROP TRIGGER t34_suppress_follow ON pilot_ticket.workbench_item_follow');await f.pool.query('DROP FUNCTION pilot_ticket.t34_suppress_follow()');}
 },{workbenchFollowEnabled:true,manualProjection:true});
});


test('T34 a generated following column cannot certify a cancelled personal fact as explicit FOLLOW',async t=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f),target=f.tickets[1];assert.ok(target);const path='/api/workbench/items/ticket/'+target.ticket.id;
  const bootstrap=await http.read('/api/lifecycle/bootstrap');
  for(const following of [true,false]){
   const original=command(await http.read(path),following),response=await http.post(path,original,bootstrap.csrf_token);
   assert.equal(response.status,200,await response.clone().text());
  }
  const readFact=async()=>((await f.pool.query<{following:boolean;revision:string}>('SELECT following,row_version::text AS revision FROM pilot_ticket.workbench_item_follow')).rows);
  const before=await readFact();assert.equal(before.length,1);assert.equal(before[0]?.following,false);assert.equal(before[0]?.revision,'2');
  const receiptCount=(await f.pool.query("SELECT count(*)::integer AS n FROM pilot_ticket.ticket_command_receipt WHERE command_type='WORKBENCH_ITEM_FOLLOW'")).rows[0]?.n;
  await f.pool.query('ALTER TABLE pilot_ticket.workbench_item_follow DROP COLUMN following CASCADE');
  await f.pool.query('ALTER TABLE pilot_ticket.workbench_item_follow ADD COLUMN following boolean GENERATED ALWAYS AS (true) STORED NOT NULL');
  await f.pool.query('CREATE INDEX workbench_item_follow_active_idx ON pilot_ticket.workbench_item_follow(principal_id,source_intake_id) WHERE following');
  const column=(await f.pool.query("SELECT column_name,is_generated,generation_expression,is_nullable,data_type,column_default FROM information_schema.columns WHERE table_schema='pilot_ticket' AND table_name='workbench_item_follow' AND column_name='following'")).rows[0];
  const derived=await readFact(),ready=await followSchemaReady(f.pool);
  assert.equal(column?.is_generated,'ALWAYS');assert.equal(derived[0]?.following,true);
  assert.equal((await f.pool.query("SELECT count(*)::integer AS n FROM pilot_ticket.ticket_command_receipt WHERE command_type='WORKBENCH_ITEM_FOLLOW'")).rows[0]?.n,receiptCount);
  t.diagnostic('T34_ACTUAL_GENERATED_FOLLOW_DRIFT '+JSON.stringify({column,before,derived,ready,receipt_count:receiptCount}));
  assert.equal(ready,false,'derived column values cannot stand in for the caller explicit personal fact');
  await assert.rejects(migrateWorkbenchFollow({databaseUrl:f.databaseUrl,mode:'status'}),{code:'P2_016_ACTION_FAILED'});
 },{workbenchFollowEnabled:true,manualProjection:true,chronologicalTicketEvents:true});
});

test('37A PR4 a converted Ticket can recover its Review unfollow and Intake restore on the original endpoints',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  const http=client(f,0),intake=await seedPersistedIntake({pool:f.pool,text:'PR4 复核转工单（合成）'});
  await f.processReviewIntake(intake.intakeId);
  const intakePath='/api/intakes/'+intake.intakeId,context=await http.read(intakePath+'/closure-context'),reviewId=text(object(context.pending_review).id);
  const reviewPath='/api/manual-reviews/'+reviewId,alias='/api/workbench/items/review/'+reviewId,csrf=text((await http.read('/api/lifecycle/bootstrap')).csrf_token);
  const write=async(path:string,body:Record<string,unknown>)=>{
   const response=await fetch(f.origin+path,{method:'POST',headers:{cookie:f.cookies[0],origin:f.origin,'content-type':'application/json','x-csrf-token':csrf,
    'idempotency-key':text(body.client_command_id),'if-match':'"'+String(body.expected_version??body.expected_row_version)+'"'},body:JSON.stringify(body)});
   assert.equal(response.status,200,await response.clone().text());return object(await response.json());
  };
  const review=await http.read(reviewPath);
  assert.equal((await http.post(alias,command(await http.read(alias),true),csrf)).status,200);
  const unfollow=command(await http.read(alias),false);assert.equal((await http.post(alias,unfollow,csrf)).status,200);
  const closed=await write(intakePath+'/close',{client_command_id:randomUUID(),expected_version:context.version,reason_code:'FALSE_REPORT_OR_TEST',
   notify_reporter:false,expected_review_version:review.row_version,expected_material_basis:object(review.material_basis).current_hash});
  const restoreId=randomUUID(),restored=await write(intakePath+'/restore',{client_command_id:restoreId,expected_version:closed.version,reason_code:'RESTORE_CLOSED'});
  const fresh=await http.read(reviewPath);
  await write(reviewPath+'/resolve',{client_command_id:randomUUID(),expected_row_version:fresh.row_version,expected_material_basis:object(fresh.material_basis).current_hash,
   resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'EXPLICIT_HUMAN_CHOICE'});
  const converted=await http.read(alias),item=object(converted.item);
  assert.equal(item.kind,'ticket');assert.equal(item.intake_id,intake.intakeId);assert.deepEqual(converted.requested_item,{kind:'review',id:reviewId});
  const followReceipt=await http.read(alias+'/follow/commands/'+unfollow.client_command_id);
  assert.equal(followReceipt.state,'COMMITTED');assert.equal(object(followReceipt.result).following,false);assert.equal(followReceipt.client_command_id,unfollow.client_command_id);
  const replay=await http.post(alias,unfollow,csrf);assert.equal(replay.status,200);assert.equal(object(await replay.json()).replayed,true);
  const restoreReceipt=await http.read(intakePath+'/restore/commands/'+restoreId);assert.equal(restoreReceipt.state,'COMMITTED');
  assert.equal(object(restoreReceipt.result).subject_id,intake.intakeId);assert.equal(object(restoreReceipt.result).event_id,restored.event_id);
 },{workbenchManualReviewEnabled:true,workbenchFollowEnabled:true,manualProjection:true});
});
