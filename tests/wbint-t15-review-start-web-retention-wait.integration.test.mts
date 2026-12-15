import {observeBlockedQuery} from './helpers/card42b-parent-prelock-timeout.mjs';
import {observeWorkbenchRequest} from './helpers/card42a-sql-observer.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {seedWeb01NoConversationIntake,withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {createYxxSelfServiceOrchestrator} from '../app/server/src/yxx-self-service-orchestrator.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {formatEpochMsToShanghaiLocal} from '../app/server/src/platform/time-contract.mjs';
import {createPostgresPool,type PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import type {P2016EnabledRuntime} from '../app/server/src/p2-016-runtime.mjs';

interface Fixture {databaseUrl:string;pool:PostgresPool;runtime:P2016EnabledRuntime;origin:string;cookies:string[];principals:{id:string}[];tickets:{ticket:{id:string};intake:{intakeId:string;requestRef?:string}}[]}
function object(value:unknown):Record<string,unknown>{assert.ok(value&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function text(value:unknown):string{assert.equal(typeof value,'string');return value as string;}
async function project(runtime:P2016EnabledRuntime){const initial=await runtime.coordinator.backlog(),bound=Math.ceil(initial.total/runtime.coordinator.batchSize)+3;for(let n=0;n<bound;n++){const inbound=await runtime.coordinator.runOnce(),material=await runtime.realtimeProjector.runOnce({limit:100});assert.ok(inbound.streams.every(stream=>stream.failures.length===0));if(!inbound.processed&&!material.processed&&(await runtime.coordinator.backlog()).total===0)return;}assert.fail('bounded material projection did not settle');}

async function webReview(fixture:Fixture){
    const known=fixture.tickets[0],actor=fixture.principals[0],cookie=fixture.cookies[0];assert.ok(known&&actor&&cookie&&known.intake.requestRef);
    const producer=createYxxSelfServiceOrchestrator({pool:fixture.pool,profile:'MEMBER_SELF_SERVICE',featureFlags:{YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true},ruleEngine:{catalog_version:'T15_WEB_RETENTION',rule_set_version:'T15_WEB_RETENTION',evaluate(){throw new Error('synthetic deterministic fallback creates the actual WEB pending Review');}}});
    const produced=object(await producer.processOne({requestRef:known.intake.requestRef}));assert.equal(produced.processed,true);assert.equal(produced.result_code,'MANUAL_REVIEW_REQUIRED');
    await project(fixture.runtime);
    const get=async(path:string)=>{const response=await fetch(fixture.origin+path,{headers:{cookie}});return {status:response.status,value:object(await response.json())};};
    const review=(await fixture.pool.query<{id:string}>('SELECT id::text FROM intake.manual_review_item WHERE service_intake_id=$1::uuid AND status=\'PENDING\' ORDER BY created_at DESC,id DESC LIMIT 1',[known.intake.intakeId])).rows[0];assert.ok(review);
    const reviewPath='/api/manual-reviews/'+review.id,ticketPath='/api/tickets/'+known.ticket.id;
    const material=await get(reviewPath);assert.equal(material.status,200);const basis=object(material.value.material_basis);assert.equal(basis.source_kind,'WEB');assert.equal(basis.stale,false);
    const ticket=await get(ticketPath);assert.equal(ticket.status,200);assert.equal(ticket.value.status,'QUEUED');
    const context=await get(reviewPath+'/resolve-and-start-context');assert.equal(context.status,200);assert.equal(context.value.allowed,true);
    const bootstrap=await get('/api/lifecycle/bootstrap');assert.equal(bootstrap.status,200);assert.equal(bootstrap.value.principal_id,actor.id);
    const command={client_command_id:randomUUID(),expected_row_version:material.value.row_version,expected_material_basis:basis.current_hash,resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'HUMAN_CONFIRMED',expected_ticket:context.value.expected_ticket,resolver_team_id:context.value.resolver_team_id,communication_choice:'RETAIN_CURRENT',sessions:[]};
    return {known,actor,cookie,review,reviewPath,ticketPath,get,bootstrap,command};
}
test('T15 rechecks physical WEB retention after the actual existing Ticket row wait without changing independent Ticket READ',async()=>{
  await withWeb01Fixture(async(fixture:Fixture)=>{
    const {known,actor,cookie,review,reviewPath,ticketPath,get,bootstrap,command}=await webReview(fixture);
    const outsider=fixture.cookies[1];assert.ok(outsider);
    const outsiderBootstrap=await fetch(fixture.origin+'/api/lifecycle/bootstrap',{headers:{cookie:outsider}});assert.equal(outsiderBootstrap.status,200);
    const outsiderCsrf=text(object(await outsiderBootstrap.json()).csrf_token),deniedId=randomUUID();
    const denied=await observeWorkbenchRequest(fixture.pool,()=>fetch(fixture.origin+reviewPath+'/resolve-and-start',{method:'POST',
      headers:{cookie:outsider,origin:fixture.origin,'content-type':'application/json','idempotency-key':deniedId,'if-match':'"'+command.expected_row_version+'"','x-csrf-token':outsiderCsrf},
      body:JSON.stringify({...command,client_command_id:deniedId})}));
    assert.equal(denied.value.status,404,await denied.value.clone().text());
    assert.ok(denied.sql.some(sql=>sql.includes('intake.manual_review_item')));
    assert.ok(!denied.sql.some(sql=>/pg_advisory_xact_lock|FOR NO KEY UPDATE|INSERT INTO pilot_ticket\.ticket_command_receipt/u.test(sql)));
    const ticketFacts=(value:Record<string,unknown>)=>({id:value.id,status:value.status,version:value.version,assignee_id:value.assignee_id,resolver_team_id:value.resolver_team_id});
    const snapshot=async()=>({ticket:ticketFacts((await get(ticketPath)).value),events:(await get(ticketPath+'/events')).value,responsibility:(await get(ticketPath+'/responsibility')).value,review:(await fixture.pool.query('SELECT status,row_version::text,resolution_command_id::text,resolution_command_hash FROM intake.manual_review_item WHERE id=$1::uuid',[review.id])).rows});
    const before=await snapshot(),physical=(await fixture.pool.query<{epoch:string}>('SELECT platform.physical_epoch_ms()::text AS epoch')).rows[0]?.epoch;assert.ok(physical);
    const deadline=String((BigInt(physical)/1000n+6n)*1000n);
    assert.equal((await fixture.pool.query('UPDATE intake.web_request_binding SET retention_until=$2::timestamp without time zone,retention_until_epoch_ms=$3::bigint WHERE intake_id=$1::uuid',[known.intake.intakeId,formatEpochMsToShanghaiLocal(deadline),deadline])).rowCount,1);
    const retained=(await fixture.pool.query<{intake:boolean;journey:boolean;submissions:boolean}>(`SELECT i.retention_until_epoch_ms>$2::bigint AS intake,j.retention_until_epoch_ms>$2::bigint AS journey,NOT EXISTS(SELECT 1 FROM intake.web_submission s WHERE s.intake_id=i.id AND s.retention_until<=platform.local_from_epoch_ms($2::bigint)) AS submissions FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id WHERE i.id=$1::uuid`,[known.intake.intakeId,String(BigInt(deadline)+60000n)])).rows[0];assert.deepEqual(retained,{intake:true,journey:true,submissions:true});
    const followPath='/api/workbench/items/review/'+review.id,followDetail=await get(followPath);assert.equal(followDetail.status,200);
    const item=object(followDetail.value.item),attention=object(item.attention);
    const follow={client_command_id:randomUUID(),canonical_item:{kind:item.kind,id:item.id},expected_follow_version:text(attention.follow_version),following:true};
    const gatePool=createPostgresPool({connectionString:fixture.databaseUrl,max:1});
    const gate=await gatePool.connect();let held=false,pending:Promise<Response>|undefined,pendingFollow:Promise<Response>|undefined;
    try{
      await gate.query('BEGIN');held=true;assert.equal((await gate.query('SELECT id FROM pilot_ticket.ticket WHERE id=$1::uuid FOR NO KEY UPDATE',[known.ticket.id])).rowCount,1);
      const blocker=(await gate.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;assert.ok(blocker);
      pending=fetch(fixture.origin+reviewPath+'/resolve-and-start',{method:'POST',headers:{cookie,origin:fixture.origin,'content-type':'application/json','idempotency-key':command.client_command_id,'if-match':'"'+command.expected_row_version+'"','x-csrf-token':text(bootstrap.value.csrf_token)},body:JSON.stringify(command)});void pending.catch(()=>undefined);
      let blocked=false;const until=performance.now()+5000;
      do{const waiting=await fixture.pool.query(`SELECT query FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND $1::integer=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT%FROM pilot_ticket.ticket WHERE id=ANY(%ORDER BY id FOR NO KEY UPDATE'`,[blocker]);if(waiting.rowCount===1){blocked=true;break;}await delay(10);}while(performance.now()<until);
      assert.equal(blocked,true,'the actual command must wait at T15 Ticket lock, not an earlier FK or synthetic timer');
      pendingFollow=fetch(fixture.origin+followPath+'/follow',{method:'POST',headers:{cookie,origin:fixture.origin,'content-type':'application/json','idempotency-key':follow.client_command_id,'if-match':'"'+follow.expected_follow_version+'"','x-csrf-token':text(bootstrap.value.csrf_token)},body:JSON.stringify(follow)});void pendingFollow.catch(()=>undefined);
      let followBlocked=false;const followLimit=performance.now()+5000;
      do{const waiting=await fixture.pool.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT pg_advisory_xact_lock(%CONVERSATION_WORKBENCH%' AND EXISTS(SELECT 1 FROM pg_stat_activity parent WHERE parent.pid=ANY(pg_blocking_pids(pg_stat_activity.pid)) AND $1=ANY(pg_blocking_pids(parent.pid)))`,[blocker]);if(waiting.rowCount===1){followBlocked=true;break;}await delay(10);}while(performance.now()<followLimit);
      assert.equal(followBlocked,true,'Follow must queue on the real stream while Review holds it');
      let expired=false;const expiryLimit=performance.now()+10000;
      do{const now=(await gate.query<{epoch:string}>('SELECT platform.physical_epoch_ms()::text AS epoch')).rows[0]?.epoch;assert.ok(now);if(BigInt(now)>BigInt(deadline)+1000n){expired=true;break;}await delay(20);}while(performance.now()<expiryLimit);
      assert.equal(expired,true);
      const deniedReview=await get(reviewPath),readableTicket=await get(ticketPath);assert.equal(deniedReview.status,404);assert.equal(readableTicket.status,200);assert.deepEqual(ticketFacts(readableTicket.value),before.ticket);
      await gate.query('COMMIT');held=false;
      const result=await pending,body=await result.clone().json(),deniedFollow=await pendingFollow;
      console.log('T15_PHYSICAL_WEB_RETENTION_WAIT '+JSON.stringify({source_kind:'WEB',only_binding_deadline:deadline,actual_ticket_row_wait:true,outside_review_status:deniedReview.status,outside_ticket_status:readableTicket.status,status:result.status,body,command_id:command.client_command_id}));
      assert.equal(result.status,404,'transaction start time must not preserve WEB material authorization after its physical retention has expired');
      assert.equal(deniedFollow.status,404,await deniedFollow.clone().text());
      assert.equal((await fixture.pool.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[follow.client_command_id])).rowCount,0);
      assert.deepEqual(await snapshot(),before);
      assert.equal((await fixture.pool.query<{n:number}>(`SELECT count(*)::int AS n FROM pilot_ticket.ticket_command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid AND command_type='MANUAL_REVIEW_START' AND state='COMMITTED'`,['P2_016:'+actor.id,command.client_command_id])).rows[0]?.n,0);
    }finally{if(held)await gate.query('ROLLBACK');await Promise.allSettled([pending,pendingFollow]);gate.release();await gatePool.end();}
  },{manualProjection:true,workbenchFollowEnabled:true,workbenchManualReviewEnabled:true,workbenchReviewResolveAndStartEnabled:true,ticketSelfHandlingEnabled:true,ticketSelfHandlingWebSource:true});
});

test('S4 resolve-and-start validates the original WEB retention after flushing realtime',async()=>{
  await withWeb01Fixture(async(fixture:Fixture)=>{
    const {known,cookie,review,reviewPath,bootstrap,command}=await webReview(fixture);
    const facts=async()=>(await fixture.pool.query(`SELECT r.status,r.row_version,t.status AS ticket_status,t.version,t.assignee_id,
      (SELECT count(*)::int FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$3) AS receipts,
      (SELECT count(*)::int FROM pilot_ticket.ticket_event WHERE ticket_id=t.id) AS events,
      (SELECT count(*)::int FROM pilot_ticket.ticket_handling_cycle WHERE ticket_id=t.id) AS cycles
      FROM intake.manual_review_item r,pilot_ticket.ticket t WHERE r.id=$1 AND t.id=$2`,[review.id,known.ticket.id,command.client_command_id])).rows;
    await fixture.pool.query(`WITH deadline AS MATERIALIZED (SELECT platform.physical_epoch_ms()+60000 AS epoch)
      UPDATE intake.web_submission SET retention_until_epoch_ms=epoch,retention_until=platform.local_from_epoch_ms(epoch)
      FROM deadline WHERE intake_id=$1`,[known.intake.intakeId]);
    const before=await facts(),gate=await fixture.pool.connect();let pending:Promise<Response>|undefined;
    try{
      await gate.query('BEGIN');await gate.query('LOCK TABLE conversation.realtime_event IN SHARE MODE');
      pending=fetch(fixture.origin+reviewPath+'/resolve-and-start',{method:'POST',headers:{cookie,origin:fixture.origin,'content-type':'application/json',
        'idempotency-key':command.client_command_id,'if-match':'"'+command.expected_row_version+'"','x-csrf-token':text(bootstrap.value.csrf_token)},body:JSON.stringify(command)});
      await observeBlockedQuery(gate,/INSERT INTO conversation\.realtime_event/u);
      // A fixture clock selects the first expired instant without changing any locked source rows.
      await gate.query('CREATE TABLE public.test_review_deadline(epoch bigint NOT NULL)');
      await gate.query('INSERT INTO public.test_review_deadline SELECT min(retention_until_epoch_ms) FROM intake.web_submission WHERE intake_id=$1',[known.intake.intakeId]);
      await gate.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS $clock$
        SELECT epoch FROM public.test_review_deadline
      $clock$`);
      await gate.query('COMMIT');
      const response=await pending;assert.equal(response.status,404);assert.deepEqual(await facts(),before);
    }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
  },{manualProjection:true,workbenchFollowEnabled:true,workbenchManualReviewEnabled:true,workbenchReviewResolveAndStartEnabled:true,ticketSelfHandlingEnabled:true,ticketSelfHandlingWebSource:true});
});

async function scopeClosure(f:Fixture,nested:boolean){
    const cookie=f.cookies[0];assert.ok(cookie);
    const {intakeId,requestRef}=await seedWeb01NoConversationIntake({pool:f.pool,text:'待确认的报修材料（合成）'});
    const producer=createYxxSelfServiceOrchestrator({pool:f.pool,profile:'MEMBER_SELF_SERVICE',
      featureFlags:{YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true},
      ruleEngine:{catalog_version:'S4_SYNTHETIC',rule_set_version:'S4_SYNTHETIC',evaluate(){throw Error('（合成）需要人工复核');}}});
    const routed=object(await producer.processOne({requestRef}));assert.equal(routed.result_code,'MANUAL_REVIEW_REQUIRED');
    const review=(await f.pool.query<{id:string;row_version:string;version:number}>(`SELECT r.id,r.row_version::text,i.version FROM intake.manual_review_item r
      JOIN intake.service_intake i ON i.id=r.service_intake_id WHERE i.id=$1 AND r.status='PENDING' AND i.pilot_ticket_id IS NULL`,[intakeId])).rows[0];assert.ok(review);
    await transactionP2016(f.pool,tx=>f.runtime.realtimeProjector.review({transaction:tx,reviewId:review.id}));
    const uuid=randomUUID(),scope={reason_code:'NOT_IT_SCOPE',secondary_reason_code:'OUT_OF_SCOPE_CONFIRMED'},body=nested
      ?{client_command_id:uuid,expected_version:review.version,expected_review_version:review.row_version,...scope}
      :{client_command_id:uuid,expected_row_version:review.row_version,resolution_code:'MARK_OUT_OF_SCOPE',resolution_reason_code:'OUT_OF_SCOPE_CONFIRMED',...scope};
    const path=nested?'/api/intakes/'+intakeId+'/close':'/api/manual-reviews/'+review.id+'/resolve';
    const boot=await fetch(f.origin+'/api/lifecycle/bootstrap',{headers:{cookie}});assert.equal(boot.status,200);const csrf=text(object(await boot.json()).csrf_token);
    const facts=async()=>(await f.pool.query(`SELECT i.status,i.version,r.status AS review_status,r.row_version,r.resolution_command_id,j.status AS journey_status,
      (SELECT count(*)::int FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$2) AS receipts,
      (SELECT count(*)::int FROM intake.deterministic_decision WHERE service_intake_id=i.id) AS decisions,
      (SELECT count(*)::int FROM pilot_ticket.closure_record WHERE intake_id=i.id) AS closures,
      (SELECT count(*)::int FROM intake.service_intake_event WHERE intake_id=i.id) AS events,
      (SELECT count(*)::int FROM conversation.realtime_event WHERE source_id=r.id::text) AS projections
      FROM intake.manual_review_item r JOIN intake.service_intake i ON i.id=r.service_intake_id
      JOIN intake.contact_journey j ON j.id=r.journey_id WHERE r.id=$1`,[review.id,uuid])).rows;
    const post=()=>fetch(f.origin+path,{method:'POST',headers:{cookie,origin:f.origin,'content-type':'application/json','idempotency-key':uuid,
      'if-match':'"'+(nested?review.version:review.row_version)+'"','x-csrf-token':csrf},body:JSON.stringify(body)});
    return {facts,post,intakeId,reviewId:review.id,version:review.row_version,csrf};
}

async function checkTailExpiry(subject:'binding'|'journey'){
  for(const nested of [false,true])await withWeb01Fixture(async(f:Fixture)=>{
    const {facts,post,intakeId,reviewId}=await scopeClosure(f,nested);
    const target=subject==='binding'?'intake.web_request_binding':'intake.contact_journey';
    const where=subject==='binding'?'intake_id=$1':'id=(SELECT journey_id FROM intake.manual_review_item WHERE id=$1)';
    const deadline=(await f.pool.query<{epoch:string}>(`WITH d AS MATERIALIZED (SELECT platform.physical_epoch_ms()+600000 AS epoch)
      UPDATE ${target} SET retention_until_epoch_ms=d.epoch,retention_until=platform.local_from_epoch_ms(d.epoch)
      FROM d WHERE ${where} RETURNING d.epoch::text`,[subject==='binding'?intakeId:reviewId])).rows[0];assert.ok(deadline);
    const before=await facts(),gate=await f.pool.connect();let pending:Promise<Response>|undefined;
    try{
      await gate.query('BEGIN');await gate.query('LOCK TABLE conversation.realtime_event IN SHARE MODE');
      pending=post();
      await observeBlockedQuery(gate,/INSERT INTO conversation\.realtime_event/u);
      await gate.query('CREATE TABLE public.review_expiry(epoch bigint NOT NULL)');
      await gate.query('INSERT INTO public.review_expiry VALUES($1)',[deadline.epoch]);
      await gate.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE
        AS $clock$ SELECT epoch FROM public.review_expiry $clock$`);
      await gate.query('COMMIT');
      const response=await pending;assert.equal(response.status,404);assert.deepEqual(await response.json(),{error:{code:'P2_016_NOT_FOUND',retryable:false}});
      assert.deepEqual(await facts(),before);
      const retained=await f.pool.query(`SELECT i.id FROM intake.service_intake i JOIN intake.web_submission s ON s.intake_id=i.id
        JOIN intake.web_request_binding b ON b.intake_id=i.id JOIN intake.manual_review_item r ON r.service_intake_id=i.id JOIN intake.contact_journey j ON j.id=r.journey_id
        WHERE i.id=$1 AND LEAST(i.retention_until_epoch_ms,s.retention_until_epoch_ms)>platform.physical_epoch_ms()
        AND (b.retention_until_epoch_ms<=platform.physical_epoch_ms())=$2 AND (j.retention_until_epoch_ms<=platform.physical_epoch_ms())<>$2`,[intakeId,subject==='binding']);
      assert.equal(retained.rowCount,1,'only the WEB '+subject+' reached its deadline');
    }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
  },{manualProjection:true,workbenchManualReviewEnabled:nested});
}

test('S4 WEB Review retention follows the receipt owner for legacy resolve and nested scope closure',()=>checkTailExpiry('binding'));
test('S4 dev9 Journey alone expires at the realtime tail of plain resolve and nested scope closure',()=>checkTailExpiry('journey'));

test('S4 dev9 plain WEB resolve does not retain a failed UUID when the binding expires at the parent wait',async()=>{
  await withWeb01Fixture(async(f:Fixture)=>{
    const {facts,post,intakeId}=await scopeClosure(f,false),before=await facts(),gate=await f.pool.connect();let pending:Promise<Response>|undefined;
    const original=(await f.pool.query<{epoch:string}>('SELECT retention_until_epoch_ms::text AS epoch FROM intake.web_request_binding WHERE intake_id=$1',[intakeId])).rows[0];assert.ok(original);
    try{
      await gate.query('BEGIN');await gate.query('SELECT id FROM intake.service_intake WHERE id=$1 FOR NO KEY UPDATE',[intakeId]);pending=post();
      await observeBlockedQuery(gate,/SELECT id FROM intake\.service_intake WHERE id=ANY.*FOR NO KEY UPDATE/u);
      await gate.query(`WITH deadline AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch) UPDATE intake.web_request_binding
        SET retention_until_epoch_ms=epoch,retention_until=platform.local_from_epoch_ms(epoch) FROM deadline WHERE intake_id=$1`,[intakeId]);
      await gate.query('COMMIT');const denied=await pending;assert.equal(denied.status,404);assert.deepEqual(await denied.json(),{error:{code:'P2_016_NOT_FOUND',retryable:false}});
      assert.deepEqual(await facts(),before);
      await f.pool.query('UPDATE intake.web_request_binding SET retention_until_epoch_ms=$2,retention_until=platform.local_from_epoch_ms($2) WHERE intake_id=$1',[intakeId,original.epoch]);
      const accepted=await post();assert.equal(accepted.status,200);assert.equal(object(await accepted.json()).replayed,false);
    }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
  },{manualProjection:true,workbenchManualReviewEnabled:false});
});

test('plain WEB resolve rechecks the binding on stored receipt replay with the workspace off',async()=>{
  await withWeb01Fixture(async(f:Fixture)=>{
    const {facts,post,intakeId,reviewId}=await scopeClosure(f,false);
    const fresh=await post();assert.equal(fresh.status,200);assert.equal(object(await fresh.json()).replayed,false);
    const replay=await post();assert.equal(replay.status,200);assert.equal(object(await replay.json()).replayed,true);
    const before=await facts(),gate=await f.pool.connect();let pending:Promise<Response>|undefined;
    try{
      await gate.query('BEGIN');
      const receipt=await gate.query("SELECT id FROM pilot_ticket.ticket_command_receipt WHERE review_id=$1 AND state='COMMITTED' FOR UPDATE",[reviewId]);
      assert.equal(receipt.rowCount,1);
      pending=post();
      await observeBlockedQuery(gate,/FROM pilot_ticket\.ticket_command_receipt WHERE command_scope=.*FOR UPDATE/u);
      const expired=await gate.query(`WITH d AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch)
        UPDATE intake.web_request_binding SET retention_until_epoch_ms=d.epoch,retention_until=platform.local_from_epoch_ms(d.epoch)
        FROM d WHERE intake_id=$1`,[intakeId]);
      assert.equal(expired.rowCount,1);await gate.query('COMMIT');
      const denied=await pending;assert.equal(denied.status,404);
      assert.deepEqual(await denied.json(),{error:{code:'P2_016_NOT_FOUND',retryable:false}});
      assert.deepEqual(await facts(),before);
      assert.equal((await f.pool.query("SELECT id FROM pilot_ticket.ticket_command_receipt WHERE review_id=$1 AND state='COMMITTED'",[reviewId])).rows[0]?.id,receipt.rows[0]?.id);
    }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
  },{manualProjection:true,workbenchManualReviewEnabled:false});
});

test('workspace-off cancellation can retire an expired WEB review without reviving its source',async()=>{
  await withWeb01Fixture(async(f:Fixture)=>{
    const {intakeId,reviewId,version,csrf}=await scopeClosure(f,false);
    const cookie=f.cookies[0];assert.ok(cookie);
    const expired=await f.pool.query(`WITH d AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch)
      UPDATE intake.web_request_binding SET retention_until_epoch_ms=d.epoch,retention_until=platform.local_from_epoch_ms(d.epoch)
      FROM d WHERE intake_id=$1`,[intakeId]);assert.equal(expired.rowCount,1);
    const uuid=randomUUID();
    const cancel=()=>fetch(f.origin+'/api/manual-reviews/'+reviewId+'/resolve',{method:'POST',
      headers:{cookie,origin:f.origin,'content-type':'application/json','idempotency-key':uuid,'if-match':'"'+version+'"','x-csrf-token':csrf},
      body:JSON.stringify({client_command_id:uuid,expected_row_version:version,resolution_code:'CANCEL_REVIEW',resolution_reason_code:'EXPLICIT_RETIREMENT'})});
    for(const replayed of [false,true]){
      const response=await cancel();assert.equal(response.status,200);assert.equal(object(await response.json()).replayed,replayed);
    }
    assert.equal((await f.pool.query(`SELECT 1 FROM intake.manual_review_item r JOIN intake.web_request_binding b ON b.intake_id=r.service_intake_id
      WHERE r.id=$1 AND r.status='CANCELLED' AND b.retention_until_epoch_ms<=platform.physical_epoch_ms()`,[reviewId])).rowCount,1);
  },{manualProjection:true,workbenchManualReviewEnabled:false});
});

test('plain WEB resolve rejects expired material even when closure authorization fails before store.resolve',async()=>{
  await withWeb01Fixture(async(f:Fixture)=>{
    const {facts,post,intakeId}=await scopeClosure(f,false);
    const actor=f.principals[0];assert.ok(actor);const actorId=actor.id;
    const original=(await f.pool.query<{epoch:string}>('SELECT retention_until_epoch_ms::text AS epoch FROM intake.web_request_binding WHERE intake_id=$1',[intakeId])).rows[0];assert.ok(original);
    await f.pool.query(`WITH d AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch)
      UPDATE intake.web_request_binding SET retention_until_epoch_ms=d.epoch,retention_until=platform.local_from_epoch_ms(d.epoch)
      FROM d WHERE intake_id=$1`,[intakeId]);
    const before=await facts();
    async function refuseClosure(){
      let injected=0;
      const {value}=await observeWorkbenchRequest(f.pool,post,async(sql,tx)=>{
        if(sql.startsWith('SELECT p.id FROM pilot_ticket.pilot_principal p')&&sql.endsWith('FOR SHARE OF p,r')){
          // Use the business savepoint: its rollback restores the actor before the ledger's final checks.
          const changed=await tx.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1 AND is_active',[actorId]);
          assert.equal(changed.rowCount,1);injected++;
        }
      });
      assert.equal(injected,1);
      assert.equal((await f.pool.query('SELECT is_active FROM pilot_ticket.pilot_principal WHERE id=$1',[actorId])).rows[0]?.is_active,true);
      return value;
    }
    const denied=await refuseClosure();assert.equal(denied.status,404);
    assert.deepEqual(await denied.json(),{error:{code:'P2_016_NOT_FOUND',retryable:false}});
    assert.deepEqual(await facts(),before);
    await f.pool.query('UPDATE intake.web_request_binding SET retention_until_epoch_ms=$2,retention_until=platform.local_from_epoch_ms($2) WHERE intake_id=$1',[intakeId,original.epoch]);
    const refused=await refuseClosure();assert.equal(refused.status,403);
    assert.deepEqual(await facts(),[{...before[0],receipts:1}]);
  },{manualProjection:true,workbenchManualReviewEnabled:false});
});
