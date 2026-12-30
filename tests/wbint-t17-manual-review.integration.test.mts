import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {assertP2016Schema} from './helpers/p2-016-schema-assert.mjs';
interface Fixture {origin:string;cookies:string[];pool:PostgresPool;principals:{id:string}[]}
interface Conservation {messages:number;conversations:number;communications:number;communication_outbox:number;deliveries:number;notifications:number;notification_deliveries:number;tickets:number}
function object(value:unknown):Record<string,unknown>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function string(value:unknown):string{assert.equal(typeof value,'string');assert.ok(value);return value as string;}
async function conservation(pool:PostgresPool){
  const result=(await pool.query<Conservation>(`SELECT
    (SELECT count(*)::integer FROM channel.message_inbox) AS messages,
    (SELECT count(*)::integer FROM conversation.session) AS conversations,
    (SELECT count(*)::integer FROM communication.message) AS communications,
    (SELECT count(*)::integer FROM communication.outbox) AS communication_outbox,
    (SELECT count(*)::integer FROM communication.delivery) AS deliveries,
    (SELECT count(*)::integer FROM notification.outbox) AS notifications,
    (SELECT count(*)::integer FROM notification.delivery) AS notification_deliveries,
    (SELECT count(*)::integer FROM pilot_ticket.ticket) AS tickets`)).rows[0];assert.ok(result);return result;
}

test('an unresolved genuine on-site report exposes its own retained MANUAL material and permits lawful Review acknowledgement without communication',async()=>{
  await withWeb01Fixture(async({origin,cookies,pool,principals}:Fixture)=>{
    const cookie=cookies[0],actor=principals[0];assert.ok(cookie);assert.ok(actor);
    const get=(path:string)=>fetch(origin+path,{headers:{cookie}});
    const bootstrapResponse=await get('/api/lifecycle/bootstrap');assert.equal(bootstrapResponse.status,200);
    const csrf=string(object(await bootstrapResponse.json()).csrf_token),before=await conservation(pool);
    const command={schema_version:1,client_command_id:randomUUID(),source:'ON_SITE',description:'合成现场代录：打印机情况不明',
      location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'合成现场报修人',contact:'现场人工联系',department:null}};
    const admitted=await fetch(origin+'/api/workbench/reports',{method:'POST',headers:{cookie,origin,'content-type':'application/json',
      'idempotency-key':command.client_command_id,'x-csrf-token':csrf},body:JSON.stringify(command)});
    assert.equal(admitted.status,202,await admitted.clone().text());const result=object(await admitted.json());
    assert.equal(result.result_code,'NEEDS_DESCRIPTION');assert.equal(result.ticket,null);
    const reviewResult=object(result.review),reviewId=string(reviewResult.id);assert.equal(reviewResult.status,'PENDING');
    const intakeId=string(result.intake_id),stored=(await pool.query<{source_channel:string;source_provider:string;manual_actor_principal_id:string;manual_report_snapshot:unknown;reporter_wecom_userid:string|null;source_bot_id:string|null;source_chat_type:string|null;primary_message_id:string|null}>(
      `SELECT source_channel,source_provider,manual_actor_principal_id::text,manual_report_snapshot,reporter_wecom_userid,source_bot_id,source_chat_type,primary_message_id::text
        FROM intake.service_intake WHERE id=$1::uuid`,[intakeId])).rows[0];assert.ok(stored);
    assert.equal(stored.source_channel,'MANUAL');assert.equal(stored.source_provider,'STAFF_MANUAL_REPORT');
    assert.equal(stored.manual_actor_principal_id,actor.id);assert.deepEqual(object(stored.manual_report_snapshot).reporter,command.reporter);
    assert.equal(stored.reporter_wecom_userid,null);assert.equal(stored.source_bot_id,null);assert.equal(stored.source_chat_type,null);assert.equal(stored.primary_message_id,null);
    const path='/api/manual-reviews/'+reviewId,detailResponse=await get(path);assert.equal(detailResponse.status,200,await detailResponse.clone().text());
    const detail=object(await detailResponse.json()),basis=object(detail.material_basis);
    assert.equal(basis.source_kind,'MANUAL');assert.equal(basis.original_revision,'1');assert.equal(basis.current_revision,'1');assert.equal(basis.stale,false);assert.equal(basis.reason,'CURRENT');
    assert.deepEqual(detail.materials,[{source_ref:'manual:'+intakeId,revision:'1',text:command.description,in_original_basis:true}]);
    assert.deepEqual(detail.manual_report,{source_kind:'MANUAL_REPORT',source:command.source,description:command.description,location:command.location,reporter:command.reporter,
      identity_source:'HAND_ENTERED',actor_principal_id:actor.id,manual_contact_required:true,external_notification:false});
    assert.equal(Object.hasOwn(detail,'web_report'),false);assert.deepEqual(detail.canonical_item,{kind:'review',id:reviewId});
    assert.ok(Array.isArray(detail.allowed_resolutions)&&detail.allowed_resolutions.includes('ACKNOWLEDGE'));
    await assertP2016Schema('p2_016_manual_review_detail',detail);
    const stranger=cookies[1];assert.ok(stranger);assert.equal((await fetch(origin+path,{headers:{cookie:stranger}})).status,404);
    const resolution={client_command_id:randomUUID(),expected_row_version:string(detail.row_version),expected_material_basis:string(basis.current_hash),
      resolution_code:'ACKNOWLEDGE',resolution_reason_code:'MANUAL_CONTACT_ACKNOWLEDGED'};
    const acknowledged=await fetch(origin+path+'/resolve',{method:'POST',headers:{cookie,origin,'content-type':'application/json','idempotency-key':resolution.client_command_id,
      'if-match':'"'+resolution.expected_row_version+'"','x-csrf-token':csrf},body:JSON.stringify(resolution)});
    assert.equal(acknowledged.status,200,await acknowledged.clone().text());const acknowledgedResult=object(await acknowledged.json());
    assert.equal(acknowledgedResult.ok,true);assert.equal(acknowledgedResult.status,'RESOLVED');assert.equal(acknowledgedResult.replayed,false);
    const currentResponse=await get(path);assert.equal(currentResponse.status,200);const current=object(await currentResponse.json());
    assert.deepEqual(current.safe_result,detail.safe_result);assert.deepEqual(current.allowed_resolutions,[]);
    const intake=(await pool.query<{request_type:string;status:string;pilot_ticket_id:string|null}>(`SELECT request_type,status,pilot_ticket_id::text FROM intake.service_intake WHERE id=$1::uuid`,[intakeId])).rows[0];
    assert.ok(intake);assert.equal(intake.request_type,'CHATTER');assert.equal(intake.status,'COMPLETED');assert.equal(intake.pilot_ticket_id,null);
    assert.deepEqual(await conservation(pool),before,'manual admission and acknowledgement never manufacture Channel/Conversation/Communication or force a Ticket');
  },{workbenchManualReportsEnabled:true,workbenchManualReviewEnabled:true});
});

test('MRD-13 manual Review keeps the original verified person through transfer, retry, revocation and rollback',{timeout:120000},()=>withT43Fixture(async f=>{
  const [operator,unrelated,reviewer]=f.staff,roster=f.directory;
  assert.ok(operator&&unrelated&&reviewer&&roster);
  const {member,reporter}=await chooseReporter(operator);
  const privateData=/t43-open-|synthetic-[AB]|application_member_id|owner_hash|binding_proof|source_scope|person_ref|selection_ref|contact_version|relationship_ref|employee_id|scopeHash|candidate_ref|proof_ref|reporter_sex|resolution_reason_code/u;
  const callback='合成内线7331',department='本次接听科室';
  function safe(value:unknown,includeCallback=false){
    const json=JSON.stringify(value);
    assert.equal(privateData.test(json),false,'raw identifiers, authorization and internal reasons stay private');
    if(!includeCallback)assert.equal(json.includes(callback)||json.includes(department)||json.includes('manual_contact"'),false);
    assert.equal(member.phone!==null&&json.includes(member.phone),false,'the directory phone was replaced for this call');
  }
  const register=async()=>{
    const request={schema_version:2,source:'PHONE',description:'合成现场代录：打印机情况不明',
      location:{unknown:true,text:null},client_command_id:randomUUID(),
      reporter:{...reporter,contact:callback,department,contact_edited:true}};
    const admission=await operator.post('/api/workbench/reports',request);
    assert.equal(admission.status,202);
    safe(admission.body);
    assert.equal(admission.body.ticket,null);assert.equal(admission.body.external_notification,false);
    const review=object(admission.body.review);assert.equal(review.status,'PENDING');
    const intake=string(admission.body.intake_id),path='/api/manual-reviews/'+string(review.id);
    const detail=await reviewer.get(path);assert.equal(detail.status,200);
    assert.equal(detail.headers['cache-control'],'no-store');safe(detail.body,true);
    const snapshot=object(detail.body.manual_report);
    assert.equal(snapshot.actor_principal_id,f.principals[0]);
    assert.deepEqual(snapshot.reporter,{verification:'VERIFIED',name:member.display_name,departments:[member.department_name]});
    assert.deepEqual(detail.body.manual_contact,{actor_display_name:'T43合成人员0',report_department:department,
      contact:callback,contact_source:'MANUAL',contact_edited:true});
    const command={client_command_id:randomUUID(),expected_row_version:string(detail.body.row_version),
      expected_material_basis:string(object(detail.body.material_basis).current_hash),
      resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:'HUMAN_CONFIRMED'};
    return {intake,path,command,admissionId:request.client_command_id,detail:detail.body};
  };
  const before=await conservation(f.pool);
  const transfer=await register(),ack=await register(),service=await register(),start=await register(),blocked=await register();
  assert.deepEqual(await conservation(f.pool),before);
  const pending=await operator.get('/api/workbench/reports/commands/'+transfer.admissionId);
  assert.equal(pending.status,200);assert.equal(pending.body.state,'COMMITTED');safe(pending.body);
  assert.equal(object(pending.body.result).ticket,null);
  const stranger=await unrelated.get(transfer.path);
  assert.equal(stranger.status,404);safe(stranger.body);
  const external=await f.member.get(transfer.path);
  assert.ok([401,403,404].includes(external.status));safe(external.body);
  const queue=await reviewer.get('/api/manual-reviews');assert.equal(queue.status,200);safe(queue.body);
  const original=roster.people[0],other=roster.people[1];assert.ok(original&&other);
  original.name='合成新姓名';original.sex='m';original.phone='';
  other.name=member.display_name;roster.state.ward='合成新科室';
  await roster.publish();
  const counters={...roster.state};
  const changed=await reviewer.get(transfer.path);assert.equal(changed.status,200);
  assert.deepEqual(changed.body.manual_report,transfer.detail.manual_report);
  assert.deepEqual(changed.body.manual_contact,transfer.detail.manual_contact);
  const acknowledged=await reviewer.post(ack.path+'/resolve',{...ack.command,resolution_code:'ACKNOWLEDGE',resolution_reason_code:'ACKNOWLEDGED'});
  assert.equal(acknowledged.status,200);safe(acknowledged.body);
  assert.deepEqual(await conservation(f.pool),before);
  const resolve=()=>reviewer.post(transfer.path+'/resolve',transfer.command);
  const pair=await Promise.all([resolve(),resolve()]);
  assert.deepEqual(pair.map(r=>r.status),[200,200]);assert.deepEqual(pair.map(r=>r.body.replayed).sort(),[false,true]);
  for(const response of pair)safe(response.body);
  const conflict=await operator.post(transfer.path+'/resolve',{...transfer.command,client_command_id:randomUUID()});
  assert.equal(conflict.status,409);
  const receiptPath=transfer.path+'/commands/'+transfer.command.client_command_id;
  const committed=await reviewer.get(receiptPath);assert.equal(committed.status,200);
  assert.equal(committed.body.state,'COMMITTED');safe(committed.body);
  const inherited=async(intake:string,status='QUEUED')=>{
    const facts=await f.pool.query(`SELECT t.status,t.request_type,p.reporter_name,p.reporter_department,p.reporter_sex,
        p.profile_source,p.sex_source,p.sex_captured_epoch_ms=c.captured_epoch_ms AS original_time,
        p.reporter_identity_hash=c.owner_hash AND j.reporter_identity_hash=c.owner_hash AS original_owner,
        c.application_member_id=$2 AS original_binding,c.actor_principal_id=$3 AS original_actor,
        c.contact=$4 AND c.report_department=$5 AS original_contact
      FROM intake.ticket_reporter_profile p JOIN pilot_ticket.ticket t ON t.id=p.ticket_id AND t.source_intake_id=p.source_intake_id
      JOIN workbench_reporter.manual_report_contact c ON c.intake_id=p.source_intake_id
      JOIN intake.contact_journey j ON j.origin_intake_id=c.intake_id AND j.linked_ticket_id=t.id
      WHERE c.intake_id=$1`,[intake,original.openUserId,f.principals[0],callback,department]);
    assert.deepEqual(facts.rows,[{status,request_type:intake===service.intake?'SERVICE_REQUEST':'INCIDENT',
      reporter_name:member.display_name,reporter_department:member.department_name,reporter_sex:'FEMALE',
      profile_source:'REPORT_SNAPSHOT',sex_source:'REPORT_SNAPSHOT',original_time:true,original_owner:true,
      original_binding:true,original_actor:true,original_contact:true}]);
  };
  await inherited(transfer.intake);assert.deepEqual(await conservation(f.pool),{...before,tickets:before.tickets+1});

  // A failure after Core creation must undo the Journey, decision, event and command receipt too.
  await f.pool.query(`CREATE FUNCTION workbench_reporter.break_profile() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='SYNTHETIC_PROFILE_CONFLICT';END $$;
    CREATE TRIGGER break_profile BEFORE INSERT ON intake.ticket_reporter_profile FOR EACH ROW EXECUTE FUNCTION workbench_reporter.break_profile()`);
  const confirmService=()=>reviewer.post(service.path+'/resolve',{...service.command,resolution_code:'CLASSIFY_SERVICE_REQUEST',
    resolution_reason_code:'SERVICE_REQUEST_CONFIRMED'});
  try{
    const failed=await confirmService();
    assert.equal(failed.status,503);safe(failed.body);assert.equal(object(failed.body.error).retryable,true);
    const receipt=await reviewer.get(service.path+'/commands/'+service.command.client_command_id);
    assert.equal(receipt.body.state,'UNKNOWN');assert.equal((await reviewer.get(service.path)).body.status,'PENDING');
    assert.deepEqual(await conservation(f.pool),{...before,tickets:before.tickets+1});
  }finally{await f.pool.query('DROP TRIGGER break_profile ON intake.ticket_reporter_profile; DROP FUNCTION workbench_reporter.break_profile()');}
  assert.equal((await confirmService()).status,200);await inherited(service.intake);
  const startCommand={...start.command,expected_ticket:null,resolver_team_id:'PILOT_IT',communication_choice:'RETAIN_CURRENT',sessions:[]};
  const started=await reviewer.post(start.path+'/resolve-and-start',startCommand);
  assert.equal(started.status,200);safe(started.body);await inherited(start.intake,'IN_PROGRESS');
  const replay=await reviewer.post(start.path+'/resolve-and-start',startCommand);
  assert.equal(replay.status,200);assert.equal(replay.body.replayed,true);
  const saved=await conservation(f.pool);assert.equal(saved.tickets,before.tickets+3);
  // Hold an actual PostgreSQL lock after the provisional ticket has been created.
  await f.pool.query(`CREATE FUNCTION workbench_reporter.hold_profile() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(331,13);RETURN NEW;END $$;
    CREATE TRIGGER hold_profile BEFORE INSERT ON intake.ticket_reporter_profile FOR EACH ROW EXECUTE FUNCTION workbench_reporter.hold_profile()`);
  const blocker=await f.pool.connect();
  let waiting:ReturnType<typeof reviewer.post>|undefined;
  try{
    await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(331,13)');
    waiting=reviewer.post(blocked.path+'/resolve',blocked.command);
    const end=performance.now()+8000;
    const paused=async()=>Boolean((await f.pool.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory'
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=331 AND objid=13 AND NOT granted`)).rowCount);
    while(!await paused()&&performance.now()<end)await delay(10);
    assert.ok(await paused());
    await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[f.principals[2]]);
  }finally{await blocker.query('ROLLBACK');blocker.release();}
  assert.ok(waiting);
  const denied=await waiting;assert.ok([401,403].includes(denied.status));safe(denied.body);
  for(const result of [await reviewer.get(receiptPath),await reviewer.get(transfer.path),await resolve()]){
    assert.ok([401,403].includes(result.status));safe(result.body);
  }
  assert.equal((await operator.get(blocked.path)).body.status,'PENDING');
  assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[blocked.command.client_command_id])).rowCount,0);
  assert.deepEqual(await conservation(f.pool),saved);assert.equal(f.senderCalls.length,0);
  assert.deepEqual(roster.state,counters,'review must not call the live directory or resolve the renamed person again');
},{reporterDirectory:true}));
