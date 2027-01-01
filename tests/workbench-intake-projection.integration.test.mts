import {createManualReviewStore} from '../app/server/src/p2-015-manual-review.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {withCurrentIntake,text,object,rows} from './helpers/t43-full-service-fixture.mjs';
import {get,startCommand} from './helpers/t43-service-actions.mjs';

test('B0001 real member supplement fences a captured human command while directory and AI absence cannot prevent normal manual intake',{timeout:240000},()=>withCurrentIntake(async f=>{
 const admin=f.staff[0];assert.ok(admin);const submitted=await f.webReport('急诊患者等着做检查，但检查申请完全提交不了');
 assert.ok(submitted.requestRef&&submitted.ticketId);
 // V2 explicitly declares a fault and creates a Ticket. Material fencing
 // needs a pending Review on that real decision, not an inferred V1 intent.
 const decision=(await f.pool.query<{decision_id:string;journey_id:string;basis_input_revision:string}>(
  "SELECT id::text AS decision_id,journey_id::text,basis_input_revision::text FROM intake.deterministic_decision WHERE service_intake_id=$1 AND source_kind='WEB'",
  [submitted.intakeId])).rows;
 assert.equal(decision.length,1);const source=decision[0];assert.ok(source);
 const review=await transactionP2016(f.pool,transaction=>createManualReviewStore({webSource:true}).enqueue({transaction,input:{
  ...source,service_intake_id:submitted.intakeId,linked_ticket_id:submitted.ticketId,review_reason_code:'MATERIAL_REVIEW_REQUIRED',
 }}));
 const report=await f.intake(submitted.intakeId);
 assert.equal(report.reviewId,review.id);assert.ok(report.requestRef&&report.reviewId);
 const captured=await startCommand(f,report);assert.match(captured.path,/\/manual-reviews\//u);assert.ok(report.ticketId,'the review must retain the submitted V2 ticket');const ticketPath='/api/tickets/'+report.ticketId;const originalTickets=await get(admin,'/api/tickets');assert.deepEqual(rows(originalTickets.items).map(row=>row.id),[report.ticketId]);
 const detail=await get(f.member,'/api/yixiaoxiu/requests/'+report.requestRef);await f.member.get('/api/yixiaoxiu/bootstrap');
 const supplement=await f.member.post('/api/yixiaoxiu/requests/'+report.requestRef+'/supplements',{schema_version:1,client_command_id:randomUUID(),expected_input_revision:text(detail.input_revision),text:'T43真实新增材料：不同楼层也出现相同无法打印，需要重新确认。'});assert.equal(supplement.status,202,supplement.raw);
 await f.pump();const before=await get(admin,'/api/manual-reviews/'+report.reviewId),tickets=await get(admin,'/api/tickets'),basis=object(before.material_basis);assert.ok(basis.stale===true||basis.current_hash!==captured.body.expected_material_basis,'a real newer submitted revision must invalidate the captured Review material basis');
 const currentFacts=async()=>({ticket:await get(admin,ticketPath),events:await get(admin,ticketPath+'/events?limit=200'),responsibility:await get(admin,ticketPath+'/responsibility')});const prior=await currentFacts();assert.equal(prior.ticket.id,report.ticketId);assert.equal(prior.ticket.status,'QUEUED');assert.equal(prior.ticket.assignee_id,null);assert.deepEqual(rows(tickets.items).map(row=>row.id),[report.ticketId]);const response=await admin.post(captured.path,captured.body);assert.equal(response.status,409,response.raw);assert.deepEqual(await get(admin,'/api/manual-reviews/'+report.reviewId),before);assert.deepEqual(await get(admin,'/api/tickets'),tickets);assert.deepEqual(await currentFacts(),prior,'the stale command cannot resolve the Review, start or assign the existing Ticket, or append an event');assert.equal(before.status,'PENDING');
 const directory=await admin.get('/api/workbench/reporter-directory/status');assert.equal(directory.status,503,directory.raw);assert.equal(object(directory.body.error).code,'P2_016_DISABLED');
 assert.equal((await admin.get('/api/workbench/reporter-candidates?q=synthetic&limit=2')).status,404);
 const manual=await f.manualReport('目录离线时合成电话打印机仍然打印不了。');assert.ok(manual.ticketId??manual.reviewId);assert.equal((await get(admin,'/api/lifecycle/bootstrap')).ai_enabled,false);assert.equal(f.senderCalls.length,0);
 console.log('CURRENT_MATERIAL_DIRECTORY_AI '+JSON.stringify({new_material_http:supplement.status,stale_command_http:response.status,review:report.reviewId,captured_basis:captured.body.expected_material_basis,current_basis:basis.current_hash,current_material_stale:basis.stale,existing_minimum_ticket:report.ticketId,tickets_before_and_after:rows(tickets.items).length,stale_command_changed_ticket_events_or_responsibility:false,directory_http:directory.status,manual_intake:manual.intakeId,ai_enabled:false,model_provider_calls:0}));
}));

test('B0001 an actual unprojected normal Inbox receipt remains durable and only the original coordinator publishes its precise source item after the baseline',{timeout:240000},()=>withCurrentIntake(async f=>{
 const admin=f.staff[0];assert.ok(admin);const baseline=await get(admin,'/api/workbench/reminders'),report=await f.deferredInbound();
 const count=async()=>f.pool.query<{event_id:string}>(`SELECT e.event_id::text FROM intake.service_intake i
  JOIN conversation.session s ON s.service_intake_id=i.id
  JOIN conversation.item ci ON ci.session_id=s.id AND ci.source_type='CHANNEL_MESSAGE' AND ci.source_id=i.primary_message_id::text AND ci.item_type='USER_MESSAGE'
  JOIN conversation.realtime_event e ON e.source_id=ci.id::text AND e.aggregate_id=ci.id::text
  WHERE i.id=$1::uuid AND e.publisher_name='CONVERSATION_TIMELINE_PROJECTOR' AND e.source_type='CONVERSATION_ITEM'
   AND e.event_type='conversation.item.created' AND e.aggregate_type='CONVERSATION_ITEM' AND e.authorization_scope_type='SESSION' AND e.authorization_scope_id=s.id`,[report.intakeId]);
 assert.equal((await count()).rowCount,0);const backlog=await f.runtime.coordinator.backlog();if(backlog.disabled)throw Error('CURRENT_COORDINATOR_DISABLED');assert.ok(backlog.channel_messages>0);
 await f.pump();const published=await count();assert.equal(published.rowCount,1);const event=published.rows[0];assert.ok(event);assert.ok(BigInt(event.event_id)>BigInt(text(baseline.as_of_event_id)));
 const current=await f.intake(report.intakeId),kind=current.ticketId?'ticket':'review',id=current.ticketId??current.reviewId;assert.ok(id);const item=await get(admin,'/api/workbench/items/'+kind+'/'+id);assert.equal(object(item.item).id,id);assert.equal((await f.runtime.coordinator.backlog()).total,0);
 const notifications=await f.pool.query<{count:number}>('SELECT count(*)::int AS count FROM conversation.realtime_event WHERE event_id=$1::bigint',[event.event_id]);assert.equal(notifications.rows[0]?.count,1);assert.equal(rows(baseline.items).length,0);
 console.log('CURRENT_ACTUAL_PROJECTION '+JSON.stringify({intake:report.intakeId,committed_before_projection:true,before_events:0,baseline:text(baseline.as_of_event_id),source_event_id:event.event_id,canonical:{kind,id},backlog_after:0,source_event:'conversation.item.created'}));
}));
