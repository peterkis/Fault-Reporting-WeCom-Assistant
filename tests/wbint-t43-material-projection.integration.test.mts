import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {withT43Fixture,text,object,rows} from './helpers/t43-full-service-fixture.mjs';
import {get,startCommand} from './helpers/t43-service-actions.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import {createHmac} from 'node:crypto';
import {entryKey,entryConfig} from './helpers/p2-g2-yixiaoxiu-fixture.mjs';

test('MRD-11/27 authorized phonetic group, corrected callback and original OAuth owner survive a real Worker refresh',
 {timeout:240000},()=>withT43Fixture(async f=>{
  const client=f.staff[0],directory=f.directory;
  assert.ok(client&&directory);
  const caps=await get(client,'/api/workbench/reports/capabilities');
  assert.equal(caps.reporter_directory_admission_enabled,true);
  const selection=await chooseReporter(client);
  assert.equal(selection.page.groups.length,2);
  assert.ok(selection.page.groups.every(group=>group.people[0]?.sex==='FEMALE'));
  assert.doesNotMatch(JSON.stringify(selection.page),/t43-open|138000|synthetic-A|employee|phone/u);
  assert.equal(selection.member.phone,'13800000011');
  assert.equal(selection.member.message_reachability,'REACHABLE');
  assert.equal(directory.state.treeCalls,1);assert.equal(directory.state.detailCalls,1);
  directory.state.clinic='门诊办公室';
  await directory.publish();
  const path='/api/workbench/reports',command={
    schema_version:2,client_command_id:randomUUID(),source:'PHONE',description:'合成门诊电话打印机打印不了。',
    location:{text:'值班室',unknown:false},
    reporter:{...selection.reporter,department:'本次借调科室',contact:'8002',contact_edited:true},
  };
  const response=await client.post(path,command);
  assert.equal(response.status,202,response.raw);
  const original=await f.intake(text(response.body.intake_id));assert.ok(original.ticketId);
  assert.equal(directory.state.treeCalls,2);
  assert.equal(directory.state.detailCalls,2,'fresh verification at admission');
  assert.equal((await client.post(path,command)).status,200);
  const receipt=await client.get(path+'/commands/'+command.client_command_id);
  assert.equal(receipt.status,200,receipt.raw);
  assert.doesNotMatch(response.raw+receipt.raw,/138000|8002|selection_ref|person_ref|synthetic-A|t43-open-A|FEMALE/u);
  const expectedOwner=createHmac('sha256',entryKey).update(JSON.stringify(['member',entryConfig.corpId,entryConfig.agentId,'synthetic-A'])).digest('hex');
  const result=await f.pool.query(`SELECT i.manual_actor_principal_id::text AS actor,i.manual_report_snapshot->>'source' AS source,
      j.reporter_identity_hash AS owner,c.directory_department,c.report_department,c.contact,c.contact_source,
      p.reporter_sex,p.sex_source,(i.manual_report_snapshot::text LIKE '%8002%') AS contact_in_public
    FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id
    JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id
    JOIN intake.ticket_reporter_profile p ON p.source_intake_id=i.id AND p.ticket_id=j.linked_ticket_id
    WHERE i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'`);
  assert.deepEqual(result.rows,[{actor:f.principals[0],source:'PHONE',owner:expectedOwner,directory_department:'心内科',
    report_department:'本次借调科室',contact:'8002',contact_source:'MANUAL',reporter_sex:'FEMALE',sex_source:'REPORT_SNAPSHOT',contact_in_public:false}]);
  assert.equal(directory.people[0]?.phone,'13800000011');
  assert.equal(f.senderCalls.length,0);assert.equal(f.directoryCalls(),0);
  directory.state.failed=true;
  await assert.rejects(directory.publish(),/REPORTER_DIRECTORY_SYNC_FAILED/u);
  const older=await client.post('/api/workbench/reporter-directory/suggestions',{q:'张m'});
  assert.equal(older.status,200,older.raw);assert.equal(older.body.stale,true);assert.ok(older.body.last_success_at);
  directory.state.failed=false;
  await directory.publish();
  const latest=await client.post('/api/workbench/reporter-directory/suggestions',{q:'张m'});
  assert.equal(latest.status,200,latest.raw);assert.equal(latest.body.stale,undefined);
  assert.deepEqual(latest.body.groups,older.body.groups);
 },{reporterDirectory:true}));

test('T43 real member supplement fences a captured human command while directory and AI absence cannot prevent normal manual intake',{timeout:240000},()=>withT43Fixture(async f=>{
 const admin=f.staff[0];assert.ok(admin);const report=await f.webReport('急诊患者等着做检查，但检查申请完全提交不了');assert.ok(report.requestRef&&report.reviewId);
 const captured=await startCommand(f,report);assert.match(captured.path,/\/manual-reviews\//u);assert.ok(report.ticketId,'this original safe-review classification already admits its minimum Ticket');const ticketPath='/api/tickets/'+report.ticketId;const originalTickets=await get(admin,'/api/tickets');assert.deepEqual(rows(originalTickets.items).map(row=>row.id),[report.ticketId]);
 const detail=await get(f.member,'/api/yixiaoxiu/requests/'+report.requestRef);await f.member.get('/api/yixiaoxiu/bootstrap');
 const supplement=await f.member.post('/api/yixiaoxiu/requests/'+report.requestRef+'/supplements',{schema_version:1,client_command_id:randomUUID(),expected_input_revision:text(detail.input_revision),text:'T43真实新增材料：不同楼层也出现相同无法打印，需要重新确认。'});assert.equal(supplement.status,202,supplement.raw);
 await f.pump();const before=await get(admin,'/api/manual-reviews/'+report.reviewId),tickets=await get(admin,'/api/tickets'),basis=object(before.material_basis);assert.ok(basis.stale===true||basis.current_hash!==captured.body.expected_material_basis,'a real newer submitted revision must invalidate the captured Review material basis');
 const currentFacts=async()=>({ticket:await get(admin,ticketPath),events:await get(admin,ticketPath+'/events?limit=200'),responsibility:await get(admin,ticketPath+'/responsibility')});const prior=await currentFacts();assert.equal(prior.ticket.id,report.ticketId);assert.equal(prior.ticket.status,'QUEUED');assert.equal(prior.ticket.assignee_id,null);assert.deepEqual(rows(tickets.items).map(row=>row.id),[report.ticketId]);const response=await admin.post(captured.path,captured.body);assert.equal(response.status,409,response.raw);assert.deepEqual(await get(admin,'/api/manual-reviews/'+report.reviewId),before);assert.deepEqual(await get(admin,'/api/tickets'),tickets);assert.deepEqual(await currentFacts(),prior,'the stale command cannot resolve the Review, start or assign the existing Ticket, or append an event');assert.equal(before.status,'PENDING');
 const directory=await admin.get('/api/workbench/reporter-candidates?q='+encodeURIComponent('合成')+'&limit=2');assert.equal(directory.status,503,directory.raw);assert.equal(f.directoryCalls(),1);
 const manual=await f.manualReport('目录离线时合成电话打印机仍然打印不了。');assert.ok(manual.ticketId??manual.reviewId);assert.equal(f.directoryCalls(),1);assert.equal((await get(admin,'/api/lifecycle/bootstrap')).ai_enabled,false);assert.equal(f.senderCalls.length,0);
 console.log('T43_MATERIAL_DIRECTORY_AI '+JSON.stringify({new_material_http:supplement.status,stale_command_http:response.status,review:report.reviewId,captured_basis:captured.body.expected_material_basis,current_basis:basis.current_hash,current_material_stale:basis.stale,existing_minimum_ticket:report.ticketId,tickets_before_and_after:rows(tickets.items).length,stale_command_changed_ticket_events_or_responsibility:false,directory_http:directory.status,directory_calls:f.directoryCalls(),manual_intake:manual.intakeId,ai_enabled:false,model_provider_calls:0}));
}));

test('T43 an actual unprojected normal Inbox receipt remains durable and only the original coordinator publishes its precise source item after the baseline',{timeout:240000},()=>withT43Fixture(async f=>{
 const admin=f.staff[0];assert.ok(admin);const baseline=await get(admin,'/api/workbench/reminders'),report=await f.deferredInbound();
 const count=async()=>f.pool.query<{event_id:string}>(`SELECT e.event_id::text FROM intake.service_intake i
  JOIN conversation.session s ON s.service_intake_id=i.id
  JOIN conversation.item ci ON ci.session_id=s.id AND ci.source_type='CHANNEL_MESSAGE' AND ci.source_id=i.primary_message_id::text AND ci.item_type='USER_MESSAGE'
  JOIN conversation.realtime_event e ON e.source_id=ci.id::text AND e.aggregate_id=ci.id::text
  WHERE i.id=$1::uuid AND e.publisher_name='CONVERSATION_TIMELINE_PROJECTOR' AND e.source_type='CONVERSATION_ITEM'
   AND e.event_type='conversation.item.created' AND e.aggregate_type='CONVERSATION_ITEM' AND e.authorization_scope_type='SESSION' AND e.authorization_scope_id=s.id`,[report.intakeId]);
 assert.equal((await count()).rowCount,0);const backlog=await f.runtime.coordinator.backlog();if(backlog.disabled)throw Error('T43_COORDINATOR_DISABLED');assert.ok(backlog.channel_messages>0);
 await f.pump();const published=await count();assert.equal(published.rowCount,1);const event=published.rows[0];assert.ok(event);assert.ok(BigInt(event.event_id)>BigInt(text(baseline.as_of_event_id)));
 const current=await f.intake(report.intakeId),kind=current.ticketId?'ticket':'review',id=current.ticketId??current.reviewId;assert.ok(id);const item=await get(admin,'/api/workbench/items/'+kind+'/'+id);assert.equal(object(item.item).id,id);assert.equal((await f.runtime.coordinator.backlog()).total,0);
 const notifications=await f.pool.query<{count:number}>('SELECT count(*)::int AS count FROM conversation.realtime_event WHERE event_id=$1::bigint',[event.event_id]);assert.equal(notifications.rows[0]?.count,1);assert.equal(rows(baseline.items).length,0);
 console.log('T43_ACTUAL_PROJECTION '+JSON.stringify({intake:report.intakeId,committed_before_projection:true,before_events:0,baseline:text(baseline.as_of_event_id),source_event_id:event.event_id,canonical:{kind,id},backlog_after:0,source_event:'conversation.item.created'}));
}));
