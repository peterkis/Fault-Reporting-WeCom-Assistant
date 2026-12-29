import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {directoryCommand,withDirectoryAdmissionFixture} from './helpers/manual-directory-admission.mjs';
import {observeBlockedQuery} from './helpers/card42b-parent-prelock-timeout.mjs';
import {directoryManualSelfHandlingCommand} from '../app/server/src/workbench-manual-reports.mjs';
import {createP2016RealtimeProjector} from '../app/server/src/p2-016-realtime-projector.mjs';
import type {DirectoryManualSelfHandlingCommand,ManualReportSelfHandlingCommand} from '../contracts/workbench_manual_report_self_handling_contracts.js';

interface Fixture {origin:string;cookies:string[];principals:{id:string}[]}
function object(value:unknown):Record<string,unknown>{
  assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));
  return value as Record<string,unknown>;
}
function text(value:unknown):string{assert.equal(typeof value,'string');assert.ok(value);return value as string;}
function objects(value:unknown):Record<string,unknown>[] {assert.ok(Array.isArray(value));return value.map(object);}

test('MRD-12 a verified admission and the selected team start atomically or leave only a confirmed refusal',async()=>{
  await withDirectoryAdmissionFixture(async f=>{
    const {actor,pool,request,controls}=f;
    const endpoint='reports/take-and-start',team='MRD12_NET';
    const selected=await f.pick();
    const command=():DirectoryManualSelfHandlingCommand=>({...directoryCommand(selected),resolver_team_id:team});
    const post=(input:object)=>request(endpoint,input);
    const ack=(id:string)=>request('reports/commands/'+id);
    const business=async()=>(await pool.query(`SELECT
      (SELECT count(*)::int FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT') AS intakes,
      (SELECT count(*)::int FROM intake.contact_journey WHERE entry_mode='STAFF_MANUAL_REPORT') AS journeys,
      (SELECT count(*)::int FROM intake.manual_review_item) AS reviews,
      (SELECT count(*)::int FROM workbench_reporter.manual_report_contact) AS contacts,
      (SELECT count(*)::int FROM intake.ticket_reporter_profile) AS profiles,
      (SELECT count(*)::int FROM pilot_ticket.ticket) AS tickets,
      (SELECT count(*)::int FROM pilot_ticket.ticket_event) AS events,
      (SELECT count(*)::int FROM pilot_ticket.ticket_handling_cycle) AS cycles,
      (SELECT count(*)::int FROM communication.outbox) AS messages,
      (SELECT count(*)::int FROM conversation.realtime_event) AS realtime`)).rows;
    const hasReceipt=async(id:string)=>(await pool.query('SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1',[id])).rowCount;
    // The shared fixture has a pre-existing review. Project its event before
    // the baseline so the background sweep cannot race the rollback assertion.
    await createP2016RealtimeProjector({pool,enabled:true}).runOnce();
    const initial=await business();
    const context=await request('reports/self-handling-context');
    assert.deepEqual(objects(context.body.resolver_teams).map(group=>group.id),['PILOT_IT']);
    assert.equal(Object.hasOwn(context.body,'resolver_team_id'),false);
    const ordinary=directoryCommand(selected);
    for(const invalid of [ordinary,{...ordinary,resolver_team_id:''},{...ordinary,resolver_team_id:null},
      {...command(),actor_id:actor},{...command(),resolver_team_id:'wrong'}]){
      assert.throws(()=>directoryManualSelfHandlingCommand(invalid),{status:400});
      assert.equal((await post(invalid)).status,400);
    }
    await pool.query("INSERT INTO pilot_ticket.resolver_team(team_id,display_name,is_active) VALUES($1,'合成网络组',true)",[team]);
    const join=()=>pool.query('INSERT INTO pilot_ticket.pilot_team_member(principal_id,team_id) VALUES($1,$2)',[actor,team]);
    const leave=()=>pool.query('DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id=$2',[actor,team]);
    const disable=(inactive:boolean)=>pool.query('UPDATE pilot_ticket.resolver_team SET is_active=$2 WHERE team_id=$1',[team,!inactive]);
    const adminOnly=command();
    assert.equal((await post(adminOnly)).status,403);
    assert.equal(controls.calls,1,'a non-member admin must not trigger a detail lookup');
    await join();
    for(const action of [()=>disable(true),leave]){
      const input=command();
      controls.onDetail=async()=>{await action();};
      assert.equal((await post(input)).status,403);
      assert.equal(controls.onDetail,null);
      assert.equal(await hasReceipt(input.client_command_id),0);
      assert.deepEqual(await business(),initial);
      if(action===leave)await join();else await disable(false);
    }
    const first=command();
    assert.deepEqual(directoryManualSelfHandlingCommand(first),first);
    const beforeCalls=controls.calls;
    const responses=await Promise.all([post(first),post(first)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,202],JSON.stringify(responses.map(r=>r.body.error)));
    const accepted=responses.find(r=>r.status===202)?.body;assert.ok(accepted);
    assert.deepEqual(responses.find(r=>r.status===200)?.body,{...accepted,replayed:true});
    assert.equal(accepted.reporter_verification,'VERIFIED');
    assert.equal(accepted.notification_eligibility,'ELIGIBLE');assert.equal(accepted.external_notification,false);
    assert.equal(accepted.review,null);
    const ticket=object(accepted.ticket);assert.equal(ticket.status,'IN_PROGRESS');
    const facts=(await pool.query(`SELECT t.id::text AS ticket_id,t.assignee_id::text AS assignee,t.resolver_team_id AS team,
        c.first_responsibility_principal_id::text AS first_actor,c.first_responsibility_team_id AS first_team,c.cycle_no,
        p.reporter_sex,p.reporter_identity_hash=j.reporter_identity_hash AS same_owner,
        m.owner_hash=j.reporter_identity_hash AND m.actor_principal_id=t.assignee_id AS distinct_roles,
        (SELECT array_agg(event_type ORDER BY aggregate_version) FROM pilot_ticket.ticket_event WHERE ticket_id=t.id) AS events,
        (SELECT count(*)::int FROM pilot_ticket.ticket_event e WHERE e.ticket_id=t.id
          AND e.event_type='ticket.accepted' AND e.event_id=c.first_responsibility_event_id) AS first_accept
      FROM pilot_ticket.ticket_command_receipt r JOIN intake.service_intake i ON i.manual_command_receipt_id=r.id
      JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id JOIN intake.contact_journey j ON j.origin_intake_id=i.id
      JOIN pilot_ticket.ticket_handling_cycle c ON c.ticket_id=t.id AND c.client_command_id=r.client_command_id
      JOIN workbench_reporter.manual_report_contact m ON m.intake_id=i.id
      JOIN intake.ticket_reporter_profile p ON p.ticket_id=t.id AND p.source_intake_id=i.id
      WHERE r.client_command_id=$1 AND r.state='COMMITTED' AND t.status='IN_PROGRESS'`,[first.client_command_id])).rows;
    assert.deepEqual(facts,[{ticket_id:ticket.id,assignee:actor,team,first_actor:actor,first_team:team,cycle_no:1,
      reporter_sex:'MALE',same_owner:true,distinct_roles:true,events:['ticket.created','ticket.accepted','ticket.started'],first_accept:1}]);
    assert.equal(controls.calls,beforeCalls+1);
    assert.equal((await post({...first,resolver_team_id:'PILOT_IT'})).status,409);
    const {resolver_team_id,...crossAction}=first;
    assert.equal((await request('reports',crossAction)).status,409);
    const receiptLock=await pool.connect();
    let blockedReplay:ReturnType<typeof post>|undefined,receiptLocked=false;
    try{
      await receiptLock.query('BEGIN');receiptLocked=true;
      const held=await receiptLock.query('SELECT id FROM pilot_ticket.ticket_command_receipt WHERE client_command_id=$1 FOR UPDATE',[first.client_command_id]);
      assert.equal(held.rowCount,1);
      blockedReplay=post(first);
      await observeBlockedQuery(receiptLock,/ticket_command_receipt[\s\S]*FOR SHARE/u);
      await leave();await receiptLock.query('COMMIT');receiptLocked=false;
      assert.equal((await blockedReplay).status,403);
    }finally{
      if(receiptLocked)await receiptLock.query('ROLLBACK');
      receiptLock.release();await blockedReplay?.catch(()=>{});
    }
    await join();
    assert.deepEqual((await ack(first.client_command_id)).body.result,{...accepted,replayed:true});
    assert.equal(controls.calls,beforeCalls+1);

    // Drop the real transport after the server committed but before consuming
    // the body. Recovery requires exactly the original UUID, with no POST.
    const lost=command();
    const csrf=f.browserCookies.find(c=>c.name==='__Host-wecom_workbench_csrf')?.value;assert.ok(csrf);
    const status=await new Promise<number>((resolve,reject)=>{
      const req=httpRequest(f.backendOrigin+'/api/workbench/'+endpoint,{method:'POST',headers:{origin:f.origin,
        cookie:text(f.cookies[0]),'x-csrf-token':csrf,'idempotency-key':lost.client_command_id,'content-type':'application/json'}},response=>{
        response.destroy();resolve(response.statusCode??0);
      });
      req.once('error',reject);req.end(JSON.stringify(lost));
    });
    assert.equal(status,202);
    const afterLoss=await business(),recovered=await ack(lost.client_command_id);
    assert.equal(recovered.body.state,'COMMITTED');
    assert.equal(object(object(recovered.body.result).ticket).status,'IN_PROGRESS');
    assert.deepEqual((await post(lost)).body,recovered.body.result);
    assert.deepEqual(await business(),afterLoss);

    // Exercise both review-only and minimal-ticket-plus-review routes with
    // the real rule policy. Neither is a successful self-handling operation.
    for(const [description,hasTicket] of [['系统不行',false],['急诊打印机无法打印，影响患者抢救',true]] as const){
      const before=await business(),unclear={...command(),description};
      const rejected=await post(unclear);
      const error={code:'P2_016_SELF_HANDLING_REVIEW_REQUIRED',retryable:false};
      assert.equal(rejected.status,409);assert.deepEqual(rejected.body,{ok:false,error,replayed:false});
      assert.deepEqual((await ack(unclear.client_command_id)).body,{client_command_id:unclear.client_command_id,state:'FAILED',error});
      const replay=await post(unclear);assert.equal(replay.status,409);assert.deepEqual(replay.body,{ok:false,error,replayed:true});
      assert.deepEqual(await business(),before);
      const {resolver_team_id:teamToDiscard,...explicit}=unclear;
      assert.equal((await request('reports',explicit)).status,409);
      const regular=await request('reports',{...explicit,client_command_id:randomUUID()});
      assert.equal(regular.status,202);assert.ok(regular.body.review);
      assert.equal(Boolean(regular.body.ticket),hasTicket);
      assert.equal(regular.body.reporter_verification,'VERIFIED');
    }

    // Advancing the isolated physical clock only after the last append
    // blocks proves the final current-session check rolls back all facts.
    await pool.query(`CREATE TABLE public.mrd12_clock(epoch bigint);
      CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS $clock$
        SELECT COALESCE((SELECT epoch FROM public.mrd12_clock),floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
      $clock$`);
    const expiring=command(),beforeExpiry=await business(),gate=await pool.connect();
    let pending:ReturnType<typeof post>|undefined,gateOpen=false;
    try{
      await gate.query('BEGIN');gateOpen=true;await gate.query('LOCK TABLE conversation.realtime_event IN SHARE MODE');
      pending=post(expiring);
      await observeBlockedQuery(gate,/INSERT INTO conversation\.realtime_event/u);
      const advanced=await gate.query('INSERT INTO public.mrd12_clock SELECT expires_epoch_ms FROM pilot_ticket.workbench_auth_session WHERE session_id=$1',[f.sessionId]);
      assert.equal(advanced.rowCount,1);await gate.query('COMMIT');gateOpen=false;
      const denied=await pending;assert.equal(denied.status,403);
      assert.deepEqual(await business(),beforeExpiry);
      assert.equal(await hasReceipt(expiring.client_command_id),0);
    }finally{if(gateOpen)await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
  },{ticketSelfHandlingEnabled:true,workbenchManualReviewEnabled:true});
});

test('staff records a telephone fault and atomically starts one native Ticket as themselves while the actual reporter remains unverified',async()=>{
  await withWeb01Fixture(async({origin,cookies,principals}:Fixture)=>{
    const cookie=text(cookies[0]);
    const get=async(path:string)=>{const response=await fetch(origin+path,{headers:{cookie}});assert.equal(response.status,200);return object(await response.json());};
    const bootstrap=await get('/api/lifecycle/bootstrap'),csrf=text(bootstrap.csrf_token),actor=text(bootstrap.principal_id);
    assert.equal(actor,principals[0]?.id);
    const command:ManualReportSelfHandlingCommand={schema_version:1,client_command_id:randomUUID(),source:'PHONE',
      description:'合成电话报修：打印机无法打印',location:{text:null,unknown:true},
      reporter:{verification:'UNVERIFIED',name:'合成实际报修人',contact:'内线1234',department:'合成科室'},resolver_team_id:'PILOT_IT'};
    const post=()=>fetch(origin+'/api/workbench/reports/take-and-start',{method:'POST',headers:{cookie,origin,
      'content-type':'application/json','idempotency-key':command.client_command_id,'x-csrf-token':csrf},body:JSON.stringify(command)});
    const response=await post();
    assert.equal(response.status,202,'one public command must commit admission, the native Ticket, actual self acceptance and start together');
    const result=object(await response.json()),ticket=object(result.ticket),ticketId=text(ticket.id),intakeId=text(result.intake_id);
    assert.equal(result.client_command_id,command.client_command_id);assert.equal(result.replayed,false);
    assert.equal(result.source,'PHONE');assert.equal(result.reporter_verification,'UNVERIFIED');
    assert.equal(result.manual_contact_required,true);assert.equal(result.external_notification,false);
    assert.equal(result.review,null);assert.equal(ticket.status,'IN_PROGRESS');
    const detail=await get('/api/tickets/'+ticketId);
    assert.equal(detail.status,'IN_PROGRESS');assert.equal(detail.assignee_id,actor);assert.equal(detail.resolver_team_id,'PILOT_IT');
    assert.equal(detail.intake_id,intakeId);assert.equal(detail.version,3);
    const cycle=object(detail.handling_cycle);assert.equal(cycle.cycle_no,1);text(cycle.first_responsibility_event_id);
    const events=objects((await get('/api/tickets/'+ticketId+'/events')).items);
    assert.deepEqual(events.map(event=>event.event_type),['ticket.created','ticket.accepted','ticket.started']);
    const responsibility=await get('/api/tickets/'+ticketId+'/responsibility');
    assert.equal(responsibility.ticket_assignee_id,actor);assert.deepEqual(responsibility.conversations,[]);
    const item=object((await get('/api/workbench/items/ticket/'+ticketId)).item);
    assert.equal(item.intake_id,intakeId);assert.equal(item.source,'MANUAL');assert.equal(item.source_label,'电话代录');
    assert.equal(item.reporter_name,'合成实际报修人（身份未核实）');assert.equal(item.assignee_name,'林舟');
    const replay=await post();assert.equal(replay.status,200);assert.deepEqual(await replay.json(),{...result,replayed:true});
    assert.deepEqual(await get('/api/tickets/'+ticketId+'/events'),{items:events,next_cursor:null});
    const cards=objects((await get('/api/workbench/board?column=active&limit=100')).items);
    assert.equal(cards.filter(card=>card.intake_id===intakeId).length,1);
  },{workbenchManualReportsEnabled:true,ticketSelfHandlingEnabled:true,manualProjection:true});
});
