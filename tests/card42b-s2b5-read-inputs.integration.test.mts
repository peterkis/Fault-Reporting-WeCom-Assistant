import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {test} from 'node:test';
import {observeWorkbenchRequest} from './helpers/card42a-sql-observer.mjs';
import {addInboxSession,INBOX_IDENTITY_KEY} from './helpers/conversation-inbox-fixture.mjs';
import {fixtureP2012} from './helpers/p2-012-postgres-harness.mjs';
import {createP2012Runtime} from '../app/server/src/p2-012-workbench-assembly.mjs';
import {listenConversationWorkbenchServer} from '../app/server/src/p2-006-workbench-http.mjs';
import {createYxxSelfServiceStore,type YxxStoreScope} from '../app/server/src/yxx-self-service-store.mjs';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createWeComWorkbenchAuthentication} from '../app/server/src/p2-016-workbench-wecom-auth.mjs';
import {migrateWorkbenchAuth} from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import {assertLocalDateTime} from '../app/server/src/platform/time-contract.mjs';
import type {PostgresPool,PostgresPoolClient} from '../app/server/src/platform/postgres-pool.mjs';
import {observeBlockedQuery} from './helpers/card42b-parent-prelock-timeout.mjs';
import {record,text,t30Http} from './helpers/t30-internal-note-fixture.mjs';
import {appendCommunication} from '../app/server/src/p2-004-communication-core.mjs';
import {createCommunicationSenderPort} from '../app/server/src/p2-004-communication-sender-port.mjs';
import {createCommunicationDeliveryWorker} from '../app/server/src/p2-004-communication-delivery-worker.mjs';
import {createP2016Runtime} from '../app/server/src/p2-016-runtime.mjs';
import {createWeComWebOAuth} from '../app/server/src/p2-g2-wecom-web-oauth.mjs';
import {createYxxReadonlyServer} from '../app/server/src/p2-g2-yixiaoxiu-server.mjs';
import {createYxxDelegatedIdentityMapping} from '../app/server/src/p2-g2-yixiaoxiu-delegated-identity.mjs';
import {createP2016TicketNotificationProjector} from '../app/server/src/p2-016-ticket-notification-projector.mjs';
import {createPilotTicketCore} from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import {appendTicketEvent} from '../app/server/src/p1-006-ticket-state-actions.mjs';
import {seedPersistedIntake} from './helpers/p2-015-postgres-harness.mjs';
import {entryConfig,entryOrigin,entryKey,listenYxx,stopYxx,httpBrowser,loginYxx} from './helpers/p2-g2-yixiaoxiu-fixture.mjs';
import {cursorP2016,transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {t11Http,type T11Fixture} from './helpers/t11-completion-fixture.mjs';

test('PG18 workbench board and authorized detail routes reject invalid READ inputs with stable HTTP 400',async t=>{
  assert.ok(process.env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL is required');
  await withWeb01Fixture(async(f:T11Fixture)=>{
    // Compare both spellings against the same real, populated conversation projection.
    const projected=await f.runtime.coordinator.runOnce();
    assert.ok('failures' in projected);
    assert.equal(projected.failures,0);
    assert.equal((await f.runtime.coordinator.backlog()).total,0);
    const http=await t11Http(f),id=f.tickets[0]?.ticket.id;
    assert.ok(id);
    const invalid=async(path:string,code='P2_016_CURSOR_INVALID')=>{
      const r=await http.get(path);
      assert.equal(r.status,400,path);
      assert.deepEqual(await r.json(),{error:{code,retryable:false}});
    };
    const board='/api/workbench/board?column=pending&limit=1';
    const page=await http.get(board);
    assert.equal(page.status,200);
    const {next_cursor}=await page.json() as {next_cursor:string};
    assert.ok(next_cursor);
    const position=JSON.parse(Buffer.from(next_cursor,'base64url').toString()) as Record<string,unknown>;
    assert.equal((await http.get(board+'&cursor='+next_cursor)).status,200);
    for(const fields of [{at:'bad'},{at:'2025-02-29 00:00:00'},{at:{}},{order_group:2147483648}]){
      await invalid(board+'&cursor='+cursorP2016({...position,...fields}));
    }
    const empty=await http.get(board+'&cursor=');
    assert.equal(empty.status,200);
    assert.deepEqual(await empty.json(),await (await http.get(board)).json());
    const events='/api/tickets/'+id+'/events?cursor=';
    for(const ordinal of [2147483648,-1,1.5,'2',null])await invalid(events+cursorP2016({ticket:id,ordinal}));
    assert.equal((await http.get(events+cursorP2016({ticket:id,ordinal:2147483647}))).status,200);
    const detail='/api/workbench/items/ticket/'+id+'?cursor=';
    for(const record_id of ['x'.repeat(101),'bad\0id',{}]){
      await invalid(detail+cursorP2016({kind:'ticket',id,at:'2024-01-01 00:00:00',record_id}));
    }
    await invalid('/api/tickets?cursor='+cursorP2016({v:1,state:'queued',at:'bad',id}));
    for(const record_id of ['', '\uD800']){
      const key=cursorP2016({kind:'ticket',id,at:'2024-01-01 00:00:00',record_id});
      assert.equal((await http.get(detail+key)).status,200);
    }
    for(const [legacy,canonical] of [
      ['/api/tickets/'+id+'/events?limit=1&limit=2','/api/tickets/'+id+'/events?limit=1'],
      ['/api/conversations?limit=01&limit=2&cursor=','/api/conversations?limit=1'],
    ]){
      assert.ok(legacy&&canonical);
      // Both spellings must agree on waiting_duration_seconds as well as the
      // stored fields. Compare the two live HTTP projections at one wall time.
      if(canonical.startsWith('/api/conversations?'))t.mock.timers.enable({apis:['Date'],now:Date.now()});
      const response=await http.get(legacy),reference=await http.get(canonical);
      assert.equal(response.status,200);assert.equal(reference.status,200);
      const expected=await reference.json();
      if(canonical.startsWith('/api/conversations?')){
        const items=record(expected).items;assert.ok(Array.isArray(items));assert.equal(items.length,1);
      }
      assert.deepEqual(await response.json(),expected);
      if(canonical.startsWith('/api/conversations?'))t.mock.timers.reset();
    }
  },{namePrefix:'ticket_card42b_s2b5_',manualProjection:true,chronologicalTicketEvents:true});
});

// Arm the table lock only at the required SELECT, after the route's initial READ.
// The independent revocation autocommits before cancellation. A fresh recheck can then see it.
async function cancelRequiredRead<T>(pool:PostgresPool,target:RegExp,lockSql:string,request:()=>Promise<T>,changeAccess:()=>Promise<unknown>){
  const gate=await pool.connect(),original=pool.query;
  let recordError: (error:unknown)=>void;
  const cancelled=new Promise<unknown>(resolve=>{recordError=resolve;});
  let armed=true,pending:Promise<T>|undefined;
  try{
    await gate.query('BEGIN');
    pool.query=new Proxy(original,{apply(fn,owner,args){
      if(!armed||typeof args[0]!=='string'||!target.test(args[0]))return Reflect.apply(fn,owner,args);
      armed=false;
      return (async()=>{
        await gate.query(lockSql);
        try{return await Reflect.apply(fn,owner,args);}
        catch(error){recordError(error);throw error;}
      })();
    }});
    pending=request();
    const pid=await Promise.race([observeBlockedQuery(gate,/./u),pending.then(()=>{throw Error('expected a blocked READ');})]);
    assert.equal(armed,false);
    await changeAccess();
    assert.equal((await gate.query('SELECT pg_cancel_backend($1) AS cancelled',[pid])).rows[0]?.cancelled,true);
    const error=await Promise.race([cancelled,pending.then(()=>{throw Error('missing PostgreSQL cancellation');})]);
    assert.ok(error instanceof Error&&'code' in error&&error.code==='57014');
    await gate.query('ROLLBACK');
    return await pending;
  }finally{
    pool.query=original;
    try{await gate.query('ROLLBACK');}finally{gate.release();await pending?.catch(()=>{});}
  }
}

test('item detail sees committed revocation before exposing a cancelled projection',async()=>{
  assert.ok(process.env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL is required');
  await withWeb01Fixture(async(f:T11Fixture)=>{
    const http=await t11Http(f),principal=f.principals[0],ticket=f.tickets[0];
    assert.ok(principal&&ticket);
    const get=()=>http.get('/api/workbench/items/ticket/'+ticket.ticket.id);
    assert.equal((await get()).status,200);
    const authorized=await cancelRequiredRead(f.pool,/ SELECT \* FROM projected_sources$/u,
      'LOCK TABLE pilot_ticket.ticket IN ACCESS EXCLUSIVE MODE',get,async()=>{});
    assert.equal(authorized.status,503);
    assert.deepEqual(await authorized.json(),{error:{code:'WORKBENCH_STORAGE_FAILED',retryable:true}});
    const response=await cancelRequiredRead(f.pool,/ SELECT \* FROM projected_sources$/u,
      'LOCK TABLE pilot_ticket.ticket IN ACCESS EXCLUSIVE MODE',get,
      ()=>f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[principal.id]));
    assert.equal(response.status,403);
    assert.deepEqual(await response.json(),{error:{code:'P2_016_FORBIDDEN',retryable:false}});
    assert.equal((await get()).status,401);
    await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=true WHERE id=$1',[principal.id]);
    const hidden=await cancelRequiredRead(f.pool,/ SELECT \* FROM projected_sources$/u,
      'LOCK TABLE pilot_ticket.ticket IN ACCESS EXCLUSIVE MODE',get,async()=>{
        const tx=await f.pool.connect();
        try{
          await tx.query('BEGIN');
          await tx.query("UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1 AND role='ADMIN'",[principal.id]);
          await tx.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[principal.id]);
          await tx.query('COMMIT');
        }finally{try{await tx.query('ROLLBACK');}finally{tx.release();}}
      });
    assert.equal(hidden.status,404);
    assert.deepEqual(await hidden.json(),{error:{code:'P2_016_NOT_FOUND',retryable:false}});
  },{manualProjection:true,namePrefix:'ticket_card42b_s2b5_'});
});

test('incident internal notes see committed role revocation before exposing a cancelled note SELECT',async()=>{
  assert.ok(process.env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL is required');
  await t30Http({purpose:'notes',recovery:true,namePrefix:'ticket_card42b_s2b5_'},async({f,pool,get,confirm})=>{
    const path='/api/incidents/'+await confirm()+'/internal-notes';
    assert.equal((await get(path)).status,200);
    const response=await cancelRequiredRead(pool,/e\.internal_note_text AS text/u,
      'LOCK TABLE incident.incident_event IN ACCESS EXCLUSIVE MODE',()=>get(path),
      ()=>pool.query("DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1 AND role='ADMIN'",[f.admin.id]));
    assert.equal(response.status,403);
    assert.deepEqual(response.body,{error:{code:'P2_012_FORBIDDEN',retryable:false}});
    assert.equal((await get(path)).status,401);
    await pool.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES ($1,'ADMIN')",[f.admin.id]);
    const receipt=path.replace(/internal-notes$/,'commands/'+randomUUID());
    assert.equal((await get(receipt)).status,200);
    const denied=await cancelRequiredRead(pool,/SELECT id::text,command_type,incident_report_id::text FROM incident.command_receipt/u,
      'LOCK TABLE incident.command_receipt IN ACCESS EXCLUSIVE MODE',()=>get(receipt),
      ()=>pool.query("DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1 AND role='ADMIN'",[f.admin.id]));
    assert.equal(denied.status,403);
    assert.deepEqual(denied.body,{error:{code:'P2_012_FORBIDDEN',retryable:false}});
  });
});

type FixtureChange = (tx:PostgresPoolClient) => Promise<unknown>;
interface RecheckCase {
  name:string;
  path:string;
  target?:RegExp;
  domain?:'WORKBENCH'|'P2_012'|'P2_016';
  loseObject?:FixtureChange;
  restoreObject?:FixtureChange;
  denial?:string;
}
const storageFailure={code:'WORKBENCH_STORAGE_FAILED',retryable:true};
const failedRead=()=>Object.assign(new Error('读取中断（合成）'),{code:'57014'});
const authInitialization=new AsyncLocalStorage<boolean>();

function assertReadOnly(statements:readonly string[]) {
  for(const statement of statements){
    const sql=statement.replace(/\/\*[\s\S]*?\*\//gu,' ').trim().replace(/'(?:''|[^'])*'/gu,"''");
    if(/^(?:BEGIN|ROLLBACK|COMMIT|SET TRANSACTION .*READ ONLY|SET TRANSACTION ISOLATION LEVEL REPEATABLE READ|SET LOCAL (?:jit|lock_timeout|statement_timeout)=.*)$/iu.test(sql))continue;
    assert.match(sql,/^(?:SELECT|WITH)\b/iu);
    assert.doesNotMatch(sql,/\b(?:INSERT|DELETE|UPDATE|MERGE|TRUNCATE|CALL|INTO|FOR (?:KEY )?SHARE|pg_advisory_\w+|nextval|setval)\b/iu);
  }
}

async function interruptRead<T>(pool:PostgresPool,request:()=>Promise<T>,target:RegExp,
    change:()=>Promise<unknown>,double=false){
  let hit=false,interrupted=false,second=false;
  const after:string[]=[];
  const result=await observeWorkbenchRequest(pool,request,async(sql,owner)=>{
    // The auth expiry timer inherits its initializer's context. It shares the pool
    // with the HTTP server, and can run while the interrupted request is rechecked.
    if(authInitialization.getStore())return;
    if(interrupted){
      after.push(sql);
      if(double&&!second&&/^\s*(?:SELECT|WITH)\b/iu.test(sql)){second=true;throw failedRead();}
      return;
    }
    if(hit||!target.test(sql))return;
    hit=true;
    await change();
    // The driver returns a genuine 57014. A checked-out reader also enters failed-Tx state.
    try{await owner.query("DO $$ BEGIN RAISE EXCEPTION '读取中断（合成）' USING ERRCODE='57014'; END $$");}
    catch(error){
      assert.ok(error instanceof Error&&'code' in error&&error.code==='57014');
      interrupted=true;
      throw error;
    }
    assert.fail('expected PostgreSQL cancellation');
  });
  assert.ok(interrupted,'required SQL reached: '+target);
  assert.equal(second,double,'second outage must reach the recheck');
  assertReadOnly(after);
  return {response:result.value,after};
}

async function checkParallelReadDrain(pool:PostgresPool,gate:PostgresPoolClient,request:()=>Promise<Response>){
  const original=pool.query,permission=/^\s*SELECT s\.id::text AS session_id, s\.thread_id::text,/u;
  let lock:Promise<unknown>|undefined,pending:Promise<Response>|undefined,sibling:number|undefined;
  let finished=0,proofs=0,atProof:{finished:number;released:boolean}|undefined;
  const released=new Set<number>();
  const onRelease=(_error:Error,client:PostgresPoolClient)=>{
    if(sibling!==undefined&&'processID' in client&&typeof client.processID==='number')released.add(client.processID);
  };
  let cancelled!:(err:unknown)=>void;
  const failure=new Promise<unknown>(resolve=>{cancelled=resolve;});
  await gate.query('BEGIN');
  pool.on('release',onRelease);
  try{
    pool.query=new Proxy(original,{apply(fn,owner,args){
      const sql=String(args[0]);
      if(permission.test(sql)){
        lock??=gate.query('LOCK TABLE conversation.assignment IN ACCESS EXCLUSIVE MODE');
        return lock.then(async()=>{
          try{const result=await Reflect.apply(fn,owner,args);finished++;return result;}
          catch(error){cancelled(error);throw error;}
        });
      }
      if(sibling!==undefined&&sql.includes('FROM pilot_ticket.workbench_auth_session session_guard')){
        if(++proofs===1)atProof={finished,released:released.has(sibling)};
      }
      return Reflect.apply(fn,owner,args);
    }});
    pending=request();
    const blocked=async()=>{
      const deadline=Date.now()+8000;
      for(;;){
        await gate.query('SELECT pg_stat_clear_snapshot()');
        const result=await gate.query<{pid:number;query:string}>(`SELECT pid,query FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) ORDER BY pid`);
        const pids=result.rows.filter(row=>permission.test(row.query)).map(row=>row.pid);
        if(pids.length===2)return pids;
        assert.ok(Date.now()<deadline,'expected two independently blocked permission reads');
      }
    };
    const [victim,other]=await Promise.race([blocked(),pending.then(()=>assert.fail('expected blocked permission reads'))]);
    assert.ok(victim&&other);sibling=other;
    assert.equal((await gate.query('SELECT pg_cancel_backend($1) AS ok',[victim])).rows[0]?.ok,true);
    const error=await failure;assert.ok(error instanceof Error&&'code' in error&&error.code==='57014');
    await new Promise<void>(resolve=>setImmediate(resolve));
    await gate.query('ROLLBACK');
    const response=await pending;
    assert.deepEqual([response.status,await response.json()],[503,{error:storageFailure}]);
    assert.equal(proofs,1);assert.deepEqual(atProof,{finished:1,released:true});
  }finally{
    try{await gate.query('ROLLBACK');await pending;}finally{pool.query=original;pool.off('release',onRelease);}
  }
}

test('PG18 failure rechecks cover the complete staff READ under the original Cookie',async t=>{
  assert.ok(process.env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL is required');
  await withWeb01Fixture(async(f:T11Fixture&{processReviewIntake:(intake:string)=>Promise<unknown>})=>{
    const {pool}=f,actor=f.principals[0]?.id,ticket=f.tickets[0];
    assert.ok(actor&&ticket);
    const tickets='/api/tickets/'+ticket.ticket.id,item='/api/workbench/items/ticket/'+ticket.ticket.id;
    const command=randomUUID();
    const review=(await pool.query<{id:string;journey_id:string}>('SELECT id,journey_id FROM intake.manual_review_item ORDER BY id LIMIT 1')).rows[0];
    assert.ok(review);
    const conversation=await addInboxSession(pool,{reporter:'s2b5-member',group:null,text:'会话读取（合成）'});
    const now=(await pool.query<{at:string}>('SELECT platform.local_now() AS at')).rows[0];assert.ok(now);
    await pool.query("UPDATE intake.service_intake SET request_type='INCIDENT',status='RECEIVED' WHERE id=$1",[conversation.intakeId]);
    const related=await createPilotTicketCore({pool}).createForIntake({intakeId:conversation.intakeId,occurredAt:assertLocalDateTime(now.at),traceId:'s2b5-related'});
    assert.ok(related.ticket);await f.processReviewIntake(conversation.intakeId);
    const linkedReview=(await pool.query<{id:string}>("UPDATE intake.manual_review_item SET linked_ticket_id=$1 WHERE service_intake_id=$2 RETURNING id",[related.ticket.id,conversation.intakeId])).rows[0];assert.ok(linkedReview);
    await pool.query('UPDATE intake.contact_journey SET linked_ticket_id=$1 WHERE origin_intake_id=$2',[related.ticket.id,conversation.intakeId]);
    const legacy='/api/conversations/'+conversation.id,workspace='/api/workbench/conversations/'+conversation.id;
    const binding=(await pool.query<YxxStoreScope&{request_ref:string}>(`SELECT canonical_reporter_binding AS "scopeHash",source_corp_scope AS "sourceCorpScope",
      source_app_scope AS "sourceAppScope",proof_ref AS "proofRef",request_ref FROM intake.web_request_binding WHERE intake_id=$1`,[ticket.intake.intakeId])).rows[0];assert.ok(binding);
    const {receipt}=await createYxxSelfServiceStore({pool}).accept({scope:binding,kind:'SUPPLEMENT',requestRef:binding.request_ref,
      input:{schema_version:1,client_command_id:randomUUID(),expected_input_revision:'1',text:'精确补充材料（合成）'}});
    const web=(await pool.query<{id:string}>('SELECT id FROM intake.web_submission WHERE intake_id=$1 AND input_revision=$2',[ticket.intake.intakeId,receipt.accepted_revision])).rows[0];assert.ok(web);
    const target={source_ref:'web:'+web.id,revision:receipt.accepted_revision};
    const publicOrigin='https://staff.example.test';
    const authSchema={databaseUrl:f.databaseUrl,mode:'apply'};
    await migrateWorkbenchAuth(authSchema);
    let profileVisible=true;
    const auth=createWeComWorkbenchAuthentication({pool,publicOrigin,corpId:'synthetic-corp',agentId:'1000001',
      identityHashKey:'synthetic-42b-session-key',profileReader:async openUserId=>profileVisible?{
        openUserId,displayName:'本人资料（合成）',departmentName:null,checkedEpochMs:String(Date.now()),
      }:null,accessTokenProvider:async()=>'synthetic-token',
      fetchImpl:async(_url,init)=>{
        const users=record(JSON.parse(String(init?.body))).userid_list;
        assert.ok(Array.isArray(users));
        return Response.json({errcode:0,open_userid_list:users.map(userid=>({userid,open_userid:'open-'+userid}))});
      }});
    await authInitialization.run(true,()=>auth.initialize());
    const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
    async function session(){
      const token=randomBytes(32).toString('base64url'),csrf=randomBytes(32).toString('base64url'),issued=Date.now(),expiry=issued+3600000;
      const result=await pool.query<{id:string}>(`INSERT INTO pilot_ticket.workbench_auth_session(session_token_hash,csrf_token_hash,principal_id,identity_hash,
        created_at,created_epoch_ms,last_seen_at,last_seen_epoch_ms,expires_epoch_ms,expires_at)
        VALUES($1,$2,$3,$4,platform.local_from_epoch_ms($5),$5,platform.local_from_epoch_ms($5),$5,$6,platform.local_from_epoch_ms($6)) RETURNING session_id AS id`,
        [hash(token),hash(csrf),actor,hash('staff（合成）'),issued,expiry]);
      const row=result.rows[0];assert.ok(row);
      return {id:row.id,cookie:'__Host-wecom_workbench_session='+token+'; __Host-wecom_workbench_csrf='+csrf};
    }
    const original=await session();
    await session(); // Another active Cookie for this same principal cannot authorize the request.
    const runtime=createP2012Runtime({pool,identityHmacKey:INBOX_IDENTITY_KEY,publicOrigin,listenPort:0,workbenchAuthentication:auth,
      flags:{TICKET_LIFECYCLE_WORKBENCH_ENABLED:true},externalSendEnabled:false,incidentTestLabel:true,incidentBackgroundMaintenance:false,
      incidentFlags:{INCIDENT_CORRELATION_ENABLED:true,INCIDENT_PUBLIC_NOTICE_ENABLED:true,INCIDENT_PRIVATE_NOTICE_ENABLED:true},
      incidentCandidateWorkspaceEnabled:true,incidentInternalNotesEnabled:true,incidentPublicProgressEnabled:true,incidentOwnerTransferEnabled:true,
      ticketAssignmentEnabled:true,ticketConversationSelfHandlingEnabled:true,ticketTakeoverEnabled:true,
      workbenchConversationsEnabled:true,workbenchConversationInboxEnabled:true,workbenchPersonalReadEnabled:true,workbenchSupplementFollowUpEnabled:true,
      workbenchManualReviewEnabled:true,workbenchReviewResolveAndStartEnabled:true,workbenchSearchEnabled:true,notificationExceptionsEnabled:true,sourceGroupDirectoryEnabled:true,
      workbenchAssignmentHistoryEnabled:true,workbenchInternalNotesEnabled:true,workbenchDraftRecoveryEnabled:true});
    try{
      const address=await listenConversationWorkbenchServer(runtime.server,{port:0}),base='http://127.0.0.1:'+address.port,cookie=original.cookie;
      const get=(path:string)=>fetch(base+path,{headers:{cookie}});
      const csrf=text(record(await (await get('/api/lifecycle/bootstrap')).json()).csrf_token);
      const post=async(path:string,body:Record<string,unknown>)=>{
        const response=await fetch(base+path,{method:'POST',headers:{cookie,origin:publicOrigin,'content-type':'application/json','x-csrf-token':csrf,
          'idempotency-key':String(body.client_command_id),'if-match':'"'+String(body.expected_candidate_version??body.expected_row_version)+'"'},body:JSON.stringify(body)});
        const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return record(result);
      };
      const incidents=await fixtureP2012(pool,{reporters:3}),candidate='/api/incident-candidates/'+(await incidents.newCandidate()).id;
      await post(candidate+'/start-review',{client_command_id:randomUUID(),expected_row_version:'1',reason_code:'OPERATOR_REVIEWED'});
      const current=record(await (await get(candidate)).json());
      const confirmed=await post(candidate+'/confirm',{client_command_id:randomUUID(),expected_candidate_version:current.row_version,
        expected_material_basis:current.material_basis,reason_code:'CONFIRMED_SHARED_FAULT',confirmed_scope:'LOCAL',owner_principal_id:incidents.handler.id,
        owner_team_id:null,selected_report_refs:incidents.reports.map(r=>r.decisionId),primary_ticket_id:null});
      const incident='/api/incidents/'+confirmed.result_ref_id;
      const subscription=(await pool.query<{id:string}>('SELECT id FROM incident.reporter_subscription WHERE incident_id=$1 ORDER BY id LIMIT 1',[confirmed.result_ref_id])).rows[0];assert.ok(subscription);
      const publication=await post(incident+'/publish-update',{client_command_id:randomUUID(),expected_row_version:confirmed.result_row_version,
        reason_code:'WORKBENCH_PUBLIC_PROGRESS',summary:'进展（合成）',preview_confirmed:true});
      const dispositionId=randomUUID();
      await post(tickets+'/supplement-follow-up',{client_command_id:dispositionId,action:'RECORD_DISPOSITION',...target,
        disposition_note:'材料已读（合成）',mark_followed_up:true});
      const deliveryId=await transactionP2016(pool,async transaction=>{
        const event=(await transaction.query<{id:string;expiry:string}>("SELECT event_id AS id,platform.local_now()+interval '30 days' AS expiry FROM pilot_ticket.ticket_event WHERE ticket_id=$1 ORDER BY event_ordinal LIMIT 1",[ticket.ticket.id])).rows[0];assert.ok(event);
        const message=await appendCommunication({transaction,actor:null,command:{client_command_id:randomUUID(),session_id:null,sender_kind:'SYSTEM',
          sender_system_code:'TICKET_LIFECYCLE',purpose:'SYSTEM_NOTIFICATION',message_type:'text',visibility:'EXTERNAL',text:'通知（合成）',
          privacy_class:'INTERNAL',retention_until:event.expiry},resolvedDestinations:[{provider:'WECOM_APP',channel_account_id:'s2b5-synthetic',target_type:'PERSON',target_id:'synthetic-member'}]});
        assert.ok(message&&'message_id' in message&&message.outbox_id&&message.delivery_ids[0]);
        await transaction.query(`INSERT INTO communication.ticket_notification_binding(ticket_event_id,ticket_id,notification_type,recipient_binding_hash,destination_type,template_version,message_id,outbox_id,delivery_id)
          VALUES($1,$2,'TICKET_CREATED',$3,'PERSON','SYNTHETIC',$4,$5,$6)`,[event.id,ticket.ticket.id,hash('delivery（合成）'),message.message_id,message.outbox_id,message.delivery_ids[0]]);
        return message.delivery_ids[0];
      });
      const worker=createCommunicationDeliveryWorker({pool,enabled:true,sender:createCommunicationSenderPort(()=>({outcome:'REJECTED_NOT_APPLIED',provider_message_id:null,error_code:'SYNTHETIC',retryable:false}))});
      assert.ok(await worker.deliver({deliveryId}));
      const control=await pool.connect();
      try{
        const none=async()=>{};
        const hide:FixtureChange=async tx=>{
          await tx.query("UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1 AND role='ADMIN'",[actor]);
          await tx.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1',[actor]);
        };
        const show:FixtureChange=async tx=>{
          await tx.query("UPDATE pilot_ticket.pilot_principal_role SET role='ADMIN' WHERE principal_id=$1 AND role='HANDLER'",[actor]);
          await tx.query("INSERT INTO pilot_ticket.pilot_team_member(principal_id,team_id) VALUES ($1,'PILOT_IT') ON CONFLICT DO NOTHING",[actor]);
        };
        const revokeBinding:FixtureChange=tx=>tx.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE intake_id=$1',[ticket.intake.intakeId]);
        const restoreBinding:FixtureChange=tx=>tx.query('UPDATE intake.web_request_binding SET revoked_at=NULL WHERE intake_id=$1',[ticket.intake.intakeId]);
        const staffObject={loseObject:hide,restoreObject:show};
        const cases:RecheckCase[]=[
          {name:'board',path:'/api/workbench/board?column=pending&limit=1',target:/ SELECT \* FROM projected_sources$/u,...staffObject},
          {name:'item detail',path:item,...staffObject},
          {name:'search',path:'/api/workbench/search?column=pending&limit=1',target:/ SELECT \* FROM projected_sources$/u,...staffObject},
          {name:'ticket events',path:tickets+'/events',target:/FROM pilot_ticket\.ticket_event e WHERE ticket_id=/u,...staffObject},
          {name:'responsibility owner',path:tickets+'/responsibility',target:/SELECT p\.display_name,rt\.display_name AS team_name/u,...staffObject},
          {name:'assignment groups',path:tickets+'/assignment-targets',target:/ORDER BY rt\.team_id LIMIT 100/u,...staffObject},
          {name:'follow-up schedule receipt',path:tickets+'/follow-up-schedule/commands/'+command,target:/result_snapshot->>'schedule_version' AS schedule/u,...staffObject},
          {name:'takeover targets schema',path:tickets+'/takeover-targets',target:/^SELECT 1 FROM platform\.schema_migration WHERE migration_id=\$1$/u,...staffObject},
          {name:'assignment schema',path:tickets+'/assignment-history',target:/^SELECT 1 FROM platform\.schema_migration WHERE migration_id=\$1$/u,...staffObject},
          {name:'legacy conversations',path:'/api/conversations',target:/ORDER BY s\.last_activity_at DESC, s\.id DESC LIMIT/u,domain:'WORKBENCH'},
          {name:'legacy items',path:legacy+'/items',domain:'WORKBENCH',...staffObject},
          {name:'workspace session',path:workspace,domain:'WORKBENCH',...staffObject},
          {name:'inbox chat',path:workspace+'/items?view=chat',domain:'WORKBENCH',...staffObject},
          {name:'source group ADMIN',path:'/api/workbench/source-groups',target:/SELECT o\.ref,n\.display_name/u,...staffObject,denial:'P2_016_FORBIDDEN'},
          {name:'review detail',path:'/api/manual-reviews/'+review.id,target:/SELECT i\.source_provider,initial\.safe_content AS initial_content/u,...staffObject},
          {name:'journey decisions',path:'/api/contact-journeys/'+review.journey_id+'/decisions',target:/SELECT \* FROM intake\.deterministic_decision WHERE journey_id=/u,...staffObject},
          {name:'ticket receipt',path:tickets+'/internal-notes/commands/'+command,target:/SELECT state,result_ticket_version AS version/u,...staffObject},
          {name:'review start context',path:'/api/manual-reviews/'+review.id+'/resolve-and-start-context',...staffObject},
          {name:'review start related Session',path:'/api/manual-reviews/'+linkedReview.id+'/resolve-and-start/related-sessions/'+conversation.id,...staffObject},
          {name:'subscription destinations',path:incident+'/subscriptions/'+subscription.id+'/direct-destinations',domain:'P2_012',...staffObject},
          {name:'review start receipt',path:'/api/manual-reviews/'+review.id+'/resolve-and-start/commands/'+command,...staffObject},
          {name:'manual receipt',path:'/api/manual-reviews/'+review.id+'/commands/'+command,...staffObject},
          {name:'personal material',path:item+'/read-position',...staffObject},
          {name:'personal receipt',path:item+'/read-position/commands/'+command,...staffObject},
          {name:'closure history',path:tickets+'/closure-history',...staffObject},
          {name:'supplement page',path:tickets+'/supplement-follow-up',...staffObject},
          {name:'supplement binding',path:tickets+'/supplement-follow-up/material?'+new URLSearchParams(target),target:/WHERE m\.source_ref=\$3 AND m\.revision=\$4::bigint LIMIT 2/u,loseObject:revokeBinding,restoreObject:restoreBinding},
          {name:'notification exceptions',path:'/api/notification-exceptions'},
          {name:'candidate',path:candidate,domain:'P2_012',...staffObject},
          {name:'incident note schema',path:incident+'/internal-notes',domain:'P2_012',target:/SELECT attname,format_type[\s\S]*internal_note_incident_version/u,...staffObject},
          {name:'incident receipt',path:incident+'/commands/'+command,domain:'P2_012',...staffObject},
          {name:'ticket list',path:'/api/tickets'},
          ...['','/reporter-contact','/deliveries','/eligible-principals','/related-conversations'].map(part=>({name:'ticket '+(part||'detail'),path:tickets+part,...staffObject})),
          {name:'selected assignment group',path:tickets+'/assignment-targets?resolver_team_id=PILOT_IT',target:/ORDER BY rt\.team_id LIMIT 100/u,
            denial:'P2_016_FORBIDDEN',loseObject:tx=>tx.query("UPDATE pilot_ticket.resolver_team SET is_active=false WHERE team_id='PILOT_IT'"),
            restoreObject:tx=>tx.query("UPDATE pilot_ticket.resolver_team SET is_active=true WHERE team_id='PILOT_IT'")},
          {name:'lifecycle bootstrap',path:'/api/lifecycle/bootstrap'},
          {name:'own profile',path:'/api/workbench/profile',target:/^UPDATE pilot_ticket\.pilot_principal SET display_name/u,
            loseObject:async()=>{profileVisible=false;},restoreObject:async()=>{profileVisible=true;},denial:'WORKBENCH_UNAUTHENTICATED'},
          {name:'service catalog',path:'/api/workbench/service-catalog'},
          {name:'staff bootstrap',path:'/api/workbench/bootstrap',domain:'WORKBENCH'},
          {name:'workspace list',path:'/api/workbench/conversations',domain:'WORKBENCH'},
          {name:'inbox',path:'/api/workbench/conversation-inbox',domain:'WORKBENCH'},
          {name:'inbox summary',path:'/api/workbench/conversations/summary',domain:'WORKBENCH'},
          ...['','/eligible-principals','/deliveries'].map(part=>({name:'legacy '+(part||'detail'),path:legacy+part,domain:'WORKBENCH' as const,...staffObject})),
          ...['/eligible-principals','/items','/deliveries','?view=chat','/deliveries?view=chat','/related-sessions','/messages/commands/'+command,'/internal-notes/commands/'+command].map(part=>({
            name:'workspace '+part.split('/commands/')[0],path:workspace+part,domain:'WORKBENCH' as const,...staffObject})),
          {name:'item conversations',path:item+'/conversations',...staffObject},
          {name:'review list',path:'/api/manual-reviews'},
          ...['','/legs'].map(part=>({name:'journey '+(part||'detail'),path:'/api/contact-journeys/'+review.journey_id+part,...staffObject})),
          ...['/restore/commands/','/reopen/commands/','/request-information/commands/','/conversation-handling-commands/'].map(part=>({
            name:'receipt '+part,path:tickets+part+command,...staffObject})),
          ...['/closure-context','/closure-history','/restore/commands/'+command,'/close/commands/'+command].map(part=>({
            name:'intake '+part.split('/commands/')[0],path:'/api/intakes/'+ticket.intake.intakeId+part,...staffObject})),
          {name:'supplement receipt binding',path:tickets+'/supplement-follow-up/commands/'+dispositionId,target:/SELECT l\.state,l\.result_snapshot,d\.source_ref/u,loseObject:revokeBinding,restoreObject:restoreBinding},
          {name:'supplement expired binding',path:tickets+'/supplement-follow-up/material?'+new URLSearchParams(target),target:/WHERE m\.source_ref=\$3 AND m\.revision=\$4::bigint/u,
            loseObject:tx=>tx.query('UPDATE intake.web_request_binding SET retention_until_epoch_ms=1,retention_until=platform.local_from_epoch_ms(1) WHERE intake_id=$1',[ticket.intake.intakeId]),
            restoreObject:tx=>tx.query('UPDATE intake.web_request_binding b SET retention_until_epoch_ms=i.retention_until_epoch_ms,retention_until=i.retention_until FROM intake.service_intake i WHERE i.id=$1 AND b.intake_id=i.id',[ticket.intake.intakeId])},
          {name:'exception detail',path:'/api/notification-exceptions/ticket/'+ticket.ticket.id+'/'+deliveryId,...staffObject},
          ...['/api/incident-candidates','/api/incidents'].map(path=>({name:'list '+path,path,domain:'P2_012' as const})),
          {name:'candidate receipt',path:candidate+'/commands/'+command,domain:'P2_012',...staffObject},
          ...['','/reports','/events','/subscriptions','/notifications','/linkable-reports','/direct-destinations','/owner-transfer-targets','/public-progress',
            '/public-progress/'+publication.result_event_id+'/deliveries'].map(part=>({name:'incident '+(part||'detail'),path:incident+part,domain:'P2_012' as const,...staffObject})),
        ];
        const revokeSession=()=>control.query("UPDATE pilot_ticket.workbench_auth_session SET state='REVOKED',revoked_epoch_ms=created_epoch_ms,revoked_at=created_at WHERE session_id=$1",[original.id]);
        const restoreSession=()=>control.query("UPDATE pilot_ticket.workbench_auth_session SET state='ACTIVE',revoked_epoch_ms=NULL,revoked_at=NULL WHERE session_id=$1",[original.id]);
        const active=(value:boolean)=>control.query('UPDATE pilot_ticket.pilot_principal SET is_active=$2 WHERE id=$1',[actor,value]);
        const principalSql=/FROM pilot_ticket\.pilot_principal AS p/u;
        await t.test('read-only people profile POST checks the original Cookie on a target failure',async profile=>{
          const displayName=(await control.query<{display_name:string}>('SELECT display_name FROM pilot_ticket.pilot_principal WHERE id=$1',[actor])).rows[0]?.display_name;
          assert.ok(displayName);
          const request=()=>fetch(base+'/api/workbench/people/profile',{method:'POST',headers:{cookie,origin:publicOrigin,'x-csrf-token':csrf,'content-type':'application/json'},body:JSON.stringify({display_name:displayName})});
          assert.equal((await request()).status,200);
          for(const revoked of [false,true])await profile.test(revoked?'revoked':'active',async()=>{try{
            const {response,after}=await interruptRead(pool,request,/WITH requester_state AS/u,revoked?revokeSession:none);
            assert.deepEqual([response.status,await response.json()],revoked?[401,{error:{code:'WORKBENCH_UNAUTHENTICATED',retryable:false}}]:[503,{error:storageFailure}]);
            assert.equal(after.length,1);assert.match(after[0]??'',/FROM pilot_ticket\.workbench_auth_session session_guard/u);
          }finally{await restoreSession();}});
        });
        await t.test('incident child validation preserves main parent-first HTTP errors',async()=>{
          const absent='/api/incidents/'+randomUUID(),odd='0'.repeat(36);
          for(const [path,status,code] of [
            [absent+'/public-progress/'+odd+'/deliveries',404,'P2_012_NOT_FOUND'],
            [absent+'/public-progress/'+randomUUID()+'/deliveries',404,'P2_012_NOT_FOUND'],
            [incident+'/public-progress/'+odd+'/deliveries',400,'P2_012_INPUT_INVALID'],
            [absent+'/commands/'+odd,404,'P2_012_NOT_FOUND'],
            [absent+'/subscriptions/'+odd+'/direct-destinations',404,'P2_012_NOT_FOUND'],
            ['/api/incident-candidates/'+randomUUID()+'/commands/'+odd,404,'P2_012_NOT_FOUND'],
          ] as const){const response=await get(path);assert.deepEqual([response.status,await response.json()],[status,{error:{code,retryable:false}}],path);}
        });
        for(const route of cases)await t.test(route.name,async row=>{
          const request=()=>get(route.path),admitted=await request();assert.equal(admitted.status,200,JSON.stringify(await admitted.json()));
          const domain=route.domain??'P2_016',objectCode=route.denial??domain+'_NOT_FOUND';
          const {loseObject,restoreObject}=route;
          const checks=[
            {name:'authorized',code:'WORKBENCH_STORAGE_FAILED',status:503,change:none,restore:none,double:false},
            {name:'original Cookie revoked',code:'WORKBENCH_UNAUTHENTICATED',status:401,change:revokeSession,restore:restoreSession,double:false},
            {name:'principal revoked',code:domain+'_FORBIDDEN',status:403,change:()=>active(false),restore:()=>active(true),double:false},
            {name:'recheck outage',code:'WORKBENCH_STORAGE_FAILED',status:503,change:none,restore:none,double:true},
            ...(loseObject&&restoreObject?[{name:'resource or required role lost',code:objectCode,status:objectCode.endsWith('FORBIDDEN')?403:objectCode.endsWith('UNAUTHENTICATED')?401:404,change:()=>loseObject(control),restore:()=>restoreObject(control),double:false}]:[]),
          ];
          for(const check of checks)await row.test(check.name,async()=>{
           try{
            const {response,after}=await interruptRead(pool,request,route.target??principalSql,check.change,check.double);
            const body=await response.json();assert.equal(response.status,check.status,route.name+' '+check.code+' '+JSON.stringify(body));
            assert.deepEqual(record(body).error,{code:check.code,retryable:check.status===503});
            const reads=after.filter(sql=>/^\s*(SELECT|WITH)\b/iu.test(sql));
            assert.match(reads[0]??'',/FROM pilot_ticket\.workbench_auth_session session_guard/u,'original Cookie is the first READ');
            if(check.double||check.change===revokeSession)assert.equal(reads.length,1);
            if(route.name==='supplement binding'&&check.status===404)assert.equal((await get(tickets)).status,200);
           }finally{await check.restore();}
          });
        });
        await t.test('takeover targets recheck the explicit team even when the Ticket remains visible',async()=>{
          const request=()=>get(tickets+'/takeover-targets?resolver_team_id=PILOT_IT');
          assert.equal((await request()).status,200);
          try{
            const {response}=await interruptRead(pool,request,/ORDER BY rt\.team_id LIMIT 100/u,
              ()=>control.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id='PILOT_IT'",[actor]));
            assert.deepEqual([response.status,await response.json()],[403,{error:{code:'P2_016_TARGET_INVALID',retryable:false}}]);
            assert.equal((await get(tickets)).status,200);
          }finally{await show(control);}
        });
        await t.test('confirmed missing assignment schema keeps its feature code',async()=>{
          const key='039_ticket_self_handling_cycles',temporary='999_s2b5_fixture_absent';
          await control.query('UPDATE platform.schema_migration SET migration_id=$2 WHERE migration_id=$1',[key,temporary]);
          try{
            const response=await get(tickets+'/assignment-history');
            assert.deepEqual([response.status,await response.json()],[503,{error:{code:'P2_016_SELF_HANDLING_UNAVAILABLE',retryable:true}}]);
            const takeover=await get(tickets+'/takeover-targets');
            assert.deepEqual([takeover.status,await takeover.json()],[503,{error:{code:'P2_016_ASSIGNMENT_UNAVAILABLE',retryable:true}}]);
          }finally{await control.query('UPDATE platform.schema_migration SET migration_id=$2 WHERE migration_id=$1',[temporary,key]);}
        });
        for(const [path,target] of [[tickets+'/responsibility',/SELECT p\.display_name,rt\.display_name AS team_name/u],
          [tickets+'/assignment-targets',/ORDER BY rt\.team_id LIMIT 100/u]] as const){
          const denied=await cancelRequiredRead(pool,target,'LOCK TABLE pilot_ticket.resolver_team IN ACCESS EXCLUSIVE MODE',()=>get(path),()=>active(false));
          try{assert.deepEqual([denied.status,await denied.json()],[403,{error:{code:'P2_016_FORBIDDEN',retryable:false}}]);}finally{await active(true);}
        }
        await t.test('follow-up schedule receipt loses only Ticket visibility when the handler leaves its team',async()=>{
          const request=()=>get(tickets+'/follow-up-schedule/commands/'+command);
          try{
            await control.query("UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1 AND role='ADMIN'",[actor]);
            const before=await request();
            assert.equal(before.status,200);
            assert.equal(record(await before.json()).state,'UNKNOWN');
            const {response,after}=await interruptRead(pool,request,/result_snapshot->>'schedule_version' AS schedule/u,
              ()=>control.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id='PILOT_IT'",[actor]));
            assert.deepEqual([response.status,await response.json()],[404,{error:{code:'P2_016_NOT_FOUND',retryable:false}}]);
            assert.ok(after.some(sql=>/FROM pilot_ticket\.ticket t WHERE t\.id=/u.test(sql)));
            assert.equal((await request()).status,404);
            assert.equal((await get('/api/lifecycle/bootstrap')).status,200);
          }finally{await show(control);}
        });
        await t.test('incident exceptions retain the authority of the selected rows across a failed final READ',async()=>{
          const fact=(await control.query<{id:string}>(`SELECT d.id::text FROM communication.incident_notification_binding b
            JOIN communication.outbox o ON o.message_id=b.communication_message_id JOIN communication.delivery d ON d.outbox_id=o.id
            WHERE b.incident_id=$1 AND b.template_code<>'INCIDENT_PUBLIC_PROGRESS_DIRECT' ORDER BY d.id LIMIT 1`,[confirmed.result_ref_id])).rows[0];
          assert.ok(fact);assert.ok(await worker.deliver({deliveryId:fact.id}));
          const request=()=>get('/api/notification-exceptions?domain=INCIDENT');
          const selected=record(await (await request()).json()).items;
          assert.ok(Array.isArray(selected)&&selected.some(item=>record(item).delivery_id===fact.id));
          const final=/N3_SOURCE_DISPLAY_FINAL/u;
          const activeRead=await interruptRead(pool,request,final,none);
          assert.deepEqual([activeRead.response.status,await activeRead.response.json()],[503,{error:storageFailure}]);
          try{
            const {response}=await interruptRead(pool,request,final,()=>control.query(
              "UPDATE pilot_ticket.pilot_principal_role SET role='HANDLER' WHERE principal_id=$1 AND role='ADMIN'",[actor]));
            assert.deepEqual([response.status,await response.json()],[403,{error:{code:'P2_016_FORBIDDEN',retryable:false}}]);
            assert.deepEqual(record(await (await request()).json()).items,[]);
            assert.equal((await get('/api/notification-exceptions/incident/'+confirmed.result_ref_id+'/'+fact.id)).status,404);
          }finally{await show(control);}
        });
        await t.test('inbox rechecks the signed contact anchor when a second-page READ fails',async()=>{
          for(const reporter of ['s2b5-page-a','s2b5-page-b']){
            await addInboxSession(pool,{reporter,group:null,text:'S2B5PAGE 会话分页（合成）'});
          }
          const first='/api/workbench/conversation-inbox?limit=1&q=S2B5PAGE';
          const page=await get(first);assert.equal(page.status,200);
          const {items,next_cursor}=record(await page.json());assert.ok(Array.isArray(items)&&items.length===1);
          const anchor=text(record(items[0]).anchor_session_id);
          const path=first+'&cursor='+encodeURIComponent(text(next_cursor)),request=()=>get(path);
          const grouped=/FROM matched GROUP BY provider,channel_account_id,participant_key/u;
          assert.equal((await request()).status,200);
          const valid=await interruptRead(pool,request,grouped,none);
          assert.deepEqual([valid.response.status,await valid.response.json()],[503,{error:storageFailure}]);
          assert.doesNotMatch(valid.after.join('\n'),/JOIN conversation\.item\b/u,'recovery must not fetch the page messages');
          const changed=await interruptRead(pool,request,grouped,()=>control.query(
            "UPDATE conversation.session SET last_activity_at=last_activity_at+interval '1 second' WHERE id=$1::uuid",[anchor]));
          const ordinary=await request();
          for(const response of [ordinary,changed.response]){
            assert.deepEqual([response.status,await response.json()],[400,{error:{code:'WORKBENCH_CURSOR_INVALID',retryable:false}}]);
          }
          assert.match(changed.after.find(sql=>/^\s*(SELECT|WITH)\b/iu.test(sql))??'',/FROM pilot_ticket\.workbench_auth_session session_guard/u);
        });
        await t.test('related conversation permissions release the sibling before the first recovery query',async()=>{
          const second=await addInboxSession(pool,{reporter:'s2b5-second',group:null,text:'第二个关联会话（合成）'});
          await control.query('UPDATE conversation.session SET service_intake_id=$1 WHERE id=$2',[conversation.intakeId,second.id]);
          assert.ok(related.ticket);const path='/api/tickets/'+related.ticket.id+'/related-conversations?limit=2';
          const request=()=>get(path),healthy=await request();assert.equal(healthy.status,200);
          const items=record(await healthy.json()).items;assert.ok(Array.isArray(items));assert.equal(items.length,2);
          await checkParallelReadDrain(pool,control,request);
        });
      }finally{control.release();}
    }finally{await runtime.stop();}
  },{namePrefix:'ticket_card42b_s2b5_',manualProjection:true,ticketAssignmentEnabled:true,precisionV212:true});
});

test('reporter detail and timeline recheck the original member or bound grant without writes',async t=>{
  assert.ok(process.env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL is required');
  await withWeb01Fixture(async(f:T11Fixture)=>{
    const {pool}=f,legacy=createP2016Runtime({pool,publicOrigin:f.origin,listenPort:0,principalIds:f.principals.map(p=>p.id),
      flags:{TICKET_LIFECYCLE_WORKBENCH_ENABLED:true,REPORTER_TIMELINE_ENABLED:true},reporterOrigin:entryOrigin,reporterHmacSecret:entryKey,externalSendEnabled:false});
    assert.ok(!('disabled' in legacy));
    const reporter='member-s2b5',config={...entryConfig,identityMode:'VERIFIED_DELEGATED_MAPPING',reporterUserIds:[reporter]};
    const mapping=await createYxxDelegatedIdentityMapping({config,accessTokenProvider:async()=>'synthetic-token',
      fetchImpl:async()=>Response.json({errcode:0,open_userid_list:[{userid:reporter,open_userid:'open-synthetic'}]})});
    let clock=Date.now(),qualified=true;
    const oauth=createWeComWebOAuth({enabled:true,publicOrigin:entryOrigin,corpId:config.corpId,agentId:config.agentId,now:()=>clock,
      resolveCode:async()=>({userid:'open-synthetic'})});
    const member=createYxxReadonlyServer({pool,oauth,publicOrigin:entryOrigin,reporterHmacSecret:entryKey,reporterMemberEntry:config,
      identityMapping:{configHash:mapping.configHash,resolve:id=>qualified?mapping.resolve(id):null}});
    try{
      const address=await listenConversationWorkbenchServer(legacy.server,{port:0}),memberOrigin=await listenYxx(member);
      const input=await seedPersistedIntake({pool,text:'报修人读取（合成）',requestType:'INCIDENT',status:'RECEIVED',chatType:'single'});
      await pool.query('UPDATE intake.service_intake SET reporter_wecom_userid=$2 WHERE id=$1',[input.intakeId,reporter]);
      const {ticket}=await createPilotTicketCore({pool}).createForIntake({intakeId:input.intakeId,occurredAt:input.receivedAt,traceId:'reporter-s2b5'});assert.ok(ticket);
      const projection=createP2016TicketNotificationProjector({enabled:true,cardEnabled:true,reporterAccess:legacy.reporterAccess,additionalEventTypes:['ticket.created']});
      const notification=await transactionP2016(pool,async transaction=>{
        const event=await appendTicketEvent({transaction,ticket,eventType:'ticket.created',actor:{type:'SYSTEM',id:null},traceId:'reporter-s2b5'});
        return projection.project({transaction,ticket,event});
      });
      assert.ok(notification&&'delivery_id' in notification);
      const grant=await legacy.reporterAccess.deliveryGrant({deliveryId:notification.delivery_id});assert.ok(grant);
      const session=await legacy.reporterAccess.exchange(grant.token),ref=session.public_ref;
      const control=await pool.connect();
      try{
        const audit=async()=>Number((await control.query("SELECT count(*) AS n FROM pilot_ticket.reporter_access_event WHERE event_type='ACCESS_DENIED'")).rows[0]?.n);
        for(const mode of ['legacy','member'] as const)for(const endpoint of ['detail','timeline'] as const)await t.test(mode+' '+endpoint,async()=>{
          const browser=httpBrowser(memberOrigin),path='/api/reporter/tickets/'+ref+(endpoint==='detail'?'':'/timeline');
          const request=()=>mode==='legacy'?fetch('http://127.0.0.1:'+address.port+path,{headers:{cookie:'p2016_reporter='+session.sessionToken}}):browser.request(path);
          if(mode==='member')await loginYxx(browser,{code:randomUUID()});
          assert.equal((await request()).status,200);
          const target=endpoint==='detail'?/^SELECT ticket_no,request_type/u:/^SELECT event_id::text,event_type,event_ordinal/u;
          const cases=mode==='member'?['object','authorized','recheck outage','member','session']:['authorized','recheck outage','object','session'];
          for(const scenario of cases){
            let hit=false,rolledBack=false,changed=false,second=false;
            const after:string[]=[],before=await audit();
            const denyRef=()=>control.query("UPDATE pilot_ticket.reporter_public_ref SET status='REVOKED',revoked_at=platform.local_now() WHERE public_ref=$1",[ref]);
            try{
              const {value}=await observeWorkbenchRequest(pool,request,async(sql)=>{
                if(!hit&&target.test(sql)){
                  hit=true;
                  if(scenario==='session'&&mode==='member')clock+=86400000;
                  if(scenario==='member')qualified=false;
                  if(scenario==='session'&&mode==='legacy')await control.query("UPDATE pilot_ticket.reporter_access_session SET state='REVOKED',revoked_epoch_ms=issued_epoch_ms,revoked_at=issued_at WHERE ticket_id=$1",[ticket.id]);
                  if(scenario==='object'&&mode==='legacy')await denyRef();
                  throw failedRead();
                }
                if(!hit)return;
                after.push(sql);
                if(sql==='ROLLBACK'){rolledBack=true;return;}
                if(rolledBack&&mode==='member'&&scenario==='object'&&!changed){
                  changed=true;await denyRef(); // The normal ownership transaction has released its row locks.
                }
                if(scenario==='recheck outage'&&!second&&/^SELECT /u.test(sql)){second=true;throw failedRead();}
              });
              assert.ok(hit);assert.equal(second,scenario==='recheck outage');
              if(mode==='member'&&scenario==='object')assert.ok(rolledBack&&changed);
              const expected=scenario==='authorized'||scenario==='recheck outage'?[503,storageFailure]:
                mode==='legacy'?[401,{code:'P2_016_REPORTER_UNAUTHENTICATED',retryable:false}]:
                scenario==='session'?[401,{code:'YXX_ENTRY_AUTH_REQUIRED',retryable:false}]:
                scenario==='member'?[403,{code:'YXX_ENTRY_MEMBER_REQUIRED',retryable:false}]:[404,{code:'YXX_ENTRY_NOT_FOUND',retryable:false}];
              assert.deepEqual([value.status,record(await value.json()).error],expected);
              assert.equal(await audit(),before,'the failure recheck inserted a denial audit');assertReadOnly(after);
            }finally{
              qualified=true;
              await control.query("UPDATE pilot_ticket.reporter_public_ref SET status='ACTIVE',revoked_at=NULL WHERE public_ref=$1",[ref]);
              await control.query("UPDATE pilot_ticket.reporter_access_session SET state='ACTIVE',revoked_epoch_ms=NULL,revoked_at=NULL WHERE ticket_id=$1",[ticket.id]);
            }
          }
        });
      }finally{control.release();}
    }finally{await stopYxx(member);await legacy.stop();}
  },{manualProjection:true,namePrefix:'ticket_card42b_s2b5_'});
});
