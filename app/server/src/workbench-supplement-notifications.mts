import {isDeepStrictEqual} from 'node:util';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {ValidatedSenderRequest} from './p2-004-communication-sender-port.mjs';
import {appendCommunication} from './p2-004-communication-core.mjs';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {failP2016,textHashP2016} from './p2-016-domain-contracts.mjs';
import {applicationMemberId} from './wecom-application-member.mjs';
import {readOriginalAppNotificationSource,qualifyOriginalAppTarget} from './workbench-app-notification-target.mjs';

// The immutable event/submission is the unit of work. Repeated requests for
// information in a single handling cycle must not share the round receipt.
export type SupplementNode='WAITING_REQUESTER'|'SUPPLEMENT_RECEIVED';
const route='WORKBENCH_SUPPLEMENT_APP';
const sender='TICKET_SUPPLEMENT';
interface Fact {
 ticket_id:string; ticket_no:string; cycle:string; principal:string; employee:string;
 intake_id:string; revision:string; expires:string;
}
function commandId(node:SupplementNode,id:string){
 const h=textHashP2016(JSON.stringify([sender,node,id]));
 return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}

async function basis(tx:PostgresTransaction,app:TicketAppNotificationOptions,node:SupplementNode,id:string,lock:boolean){
 const waiting=node==='WAITING_REQUESTER';
 const select=waiting
  ?`FROM pilot_ticket.ticket_event e JOIN pilot_ticket.ticket t ON t.id=e.ticket_id
    JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id`
  :`FROM intake.web_submission s JOIN pilot_ticket.ticket t ON t.source_intake_id=s.intake_id
    JOIN intake.web_request_binding b ON b.intake_id=s.intake_id AND b.canonical_reporter_binding=s.canonical_reporter_binding`;
 const event=waiting
  ?`e.event_id=$1::uuid AND e.event_type='ticket.waiting_requester' AND e.new_status='WAITING_REQUESTER'
     AND e.operator_type='PILOT_USER' AND e.operator_id=p.id::text AND t.status='WAITING_REQUESTER'
     AND NOT EXISTS (SELECT 1 FROM pilot_ticket.ticket_event newer WHERE newer.ticket_id=t.id
       AND newer.event_ordinal>e.event_ordinal AND newer.event_type IN ('ticket.waiting_requester','ticket.resumed','ticket.completed','ticket.reopened'))`
  :`s.id=$1::uuid AND s.kind='SUPPLEMENT' AND s.retention_until_epoch_ms>platform.physical_epoch_ms()
     AND t.status IN ('ACCEPTED','IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR')`;
 const fact=await tx.query<Fact>(`SELECT t.id::text AS ticket_id,t.ticket_no,t.current_handling_cycle_id::text AS cycle,
   t.source_intake_id::text AS intake_id,p.id::text AS principal,p.wecom_user_id AS employee,
   ${waiting?'b':'s'}.input_revision::text AS revision,${waiting?'b':'s'}.retention_until_epoch_ms::text AS expires
   ${select}
   JOIN pilot_ticket.pilot_principal p ON p.id=t.assignee_id AND p.is_active
   WHERE ${event} AND t.current_handling_cycle_id IS NOT NULL AND b.revoked_at IS NULL
    AND b.retention_until_epoch_ms>platform.physical_epoch_ms()
    AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role IN ('ADMIN','DISPATCHER','HANDLER') ${lock?'FOR SHARE OF r':''})
   ${lock?'FOR SHARE OF t,p,b,'+(waiting?'e':'s'):''}`,[id]);
 const row=fact.rows[0];
 if(fact.rowCount!==1||!row||!applicationMemberId(row.employee))return null;
 // The command already holds the ticket. Do not acquire earlier parent locks in reverse order.
 const source=await readOriginalAppNotificationSource(tx,row.intake_id,lock);
 if(!source||source.source_kind!=='WEB_REQUEST'||!source.request_ref||!/^[a-zA-Z0-9_-]{32}$/u.test(source.request_ref))return null;
 const a=app.authority;
 if(source.scope.sourceCorpScope!==a.sourceCorpScope||source.scope.sourceAppScope!==a.sourceAppScope||source.scope.proofRef!==a.mappingProofRef)return null;
 const reporter=waiting?await qualifyOriginalAppTarget(source,app):null;
 if(waiting&&!reporter)return null;
 const target=reporter?.target??{provider:'WECOM_APP',target_type:'PERSON',channel_account_id:a.channelAccountId,target_id:row.employee} as const;
 if(!applicationMemberId(target.target_id))return null;
 const binding=textHashP2016(JSON.stringify([row.ticket_id,row.cycle,row.principal,row.employee,row.revision,source.scope.scopeHash,
   source.request_ref,a.channelAccountId,a.mappingConfigHash,target.target_id]));
 const content={transport:'WECOM_APP',node,source_id:id,ticket_id:row.ticket_id,binding};
 const expires=BigInt(source.retention_epoch)<BigInt(row.expires)?source.retention_epoch:row.expires;
 return {content,expires,target,intakeId:row.intake_id,journeyId:source.journey_id,ticketId:row.ticket_id,employee:row.employee,reporterNative:Boolean(source.recipient),requestRef:source.request_ref,
   suffix:row.ticket_no.slice(-4),command:commandId(node,id)};
}

export async function projectSupplementNotification(tx:PostgresTransaction,app:TicketAppNotificationOptions|null,node:SupplementNode,id:string,append=appendCommunication){
 if(!app?.enabled)return {created:false,reason:'SUPPLEMENT_DISABLED'};
 const intent=await basis(tx,app,node,id,false);
 if(!intent)return {created:false,reason:'SUPPLEMENT_NO_TARGET'};
 const result=await append({transaction:tx,actor:null,command:{session_id:null,sender_kind:'SYSTEM',sender_system_code:sender,
   purpose:'SYSTEM_NOTIFICATION',client_command_id:intent.command,message_type:'template_card',visibility:'EXTERNAL',
   destination_policy:route,privacy_class:'INTERNAL',content:intent.content,
   retention_until:formatEpochMsToShanghaiLocal(intent.expires),retention_until_epoch_ms:intent.expires},resolvedDestinations:[intent.target]});
 if(!result||!('message_id' in result)||!result.outbox_id||result.delivery_ids.length!==1||!result.delivery_ids[0])failP2016('NOTIFICATION_FAILED',503);
 return {created:true,replayed:result.replayed,message_id:result.message_id,outbox_id:result.outbox_id,delivery_id:result.delivery_ids[0]};
}

export function supplementNode(value:unknown):SupplementNode|null{
 if(!value||typeof value!=='object'||!('node' in value))return null;
 return value.node==='WAITING_REQUESTER'||value.node==='SUPPLEMENT_RECEIVED'?value.node:null;
}
export async function currentSupplementDelivery(tx:PostgresTransaction,app:TicketAppNotificationOptions,request:ValidatedSenderRequest,node:SupplementNode,parents?:{intakeId:string;journeyId:string;ticketId:string}){
 const lock=Boolean(parents);
 if(parents){
  // ADR-0062. Acquire the same aggregate parents as the Web submitter,
  // then re-read the exact material, operator, binding and active lease.
  const {intakeId,journeyId,ticketId}=parents;
  if(!(await tx.query('SELECT 1 FROM intake.service_intake WHERE id=$1::uuid FOR SHARE',[intakeId])).rowCount)return null;
  if(!(await tx.query('SELECT 1 FROM intake.contact_journey WHERE id=$1::uuid AND origin_intake_id=$2::uuid FOR SHARE',[journeyId,intakeId])).rowCount)return null;
  if(!(await tx.query('SELECT 1 FROM pilot_ticket.ticket WHERE id=$1::uuid AND source_intake_id=$2::uuid FOR SHARE',[ticketId,intakeId])).rowCount)return null;
 }
 const content=request.message.content;
 if(!content||typeof content!=='object'||!('source_id' in content)||typeof content.source_id!=='string'
    ||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(content.source_id))return null;
 const intent=await basis(tx,app,node,content.source_id,lock);
 if(!intent||parents&&(intent.intakeId!==parents.intakeId||intent.ticketId!==parents.ticketId||intent.journeyId!==parents.journeyId)
    ||!isDeepStrictEqual(intent.content,content)||intent.target.target_id!==request.target_id)return null;
 const q=await tx.query(`SELECT 1 FROM communication.delivery d JOIN communication.outbox o ON o.id=d.outbox_id
   JOIN communication.message m ON m.id=o.message_id
   WHERE d.id=$1::uuid AND d.status='SENDING' AND d.idempotency_key=$2 AND d.target_id=$3
    AND d.provider='WECOM_APP' AND d.channel_account_id=$4 AND d.target_type='PERSON'
    AND o.route_policy=$5 AND m.sender_kind='SYSTEM' AND m.sender_system_code=$6
    AND m.message_type='template_card' AND m.purpose='SYSTEM_NOTIFICATION' AND m.visibility='EXTERNAL'
    AND m.client_command_id=$7::uuid AND m.content=$8::jsonb AND m.retention_until_epoch_ms>platform.physical_epoch_ms()
    ${lock?'FOR SHARE OF d,o,m':''}`,[request.delivery_id,request.idempotency_key,request.target_id,app.authority.channelAccountId,
     route,sender,intent.command,JSON.stringify(intent.content)]);
 return q.rowCount===1?intent:null;
}

// Supplement deliveries have no synthetic ticket event. Join their server-owned
// ticket reference to the same parent-scoped exception read and operator ports.
export const ticketDeliveryBindingsSql=`(
 SELECT ticket_id,delivery_id,destination_type FROM communication.ticket_notification_binding
 UNION ALL
 SELECT parent.id,delivery.id,delivery.target_type FROM communication.delivery delivery
 JOIN communication.outbox outgoing ON outgoing.id=delivery.outbox_id
 JOIN communication.message notice ON notice.id=outgoing.message_id
 JOIN pilot_ticket.ticket parent ON parent.id::text=notice.content->>'ticket_id'
 WHERE outgoing.route_policy='WORKBENCH_SUPPLEMENT_APP' AND delivery.provider='WECOM_APP'
  AND delivery.target_type='PERSON' AND notice.message_type='template_card'
  AND notice.sender_kind='SYSTEM' AND notice.sender_system_code='TICKET_SUPPLEMENT'
  AND notice.purpose='SYSTEM_NOTIFICATION' AND notice.visibility='EXTERNAL' AND notice.session_id IS NULL
  AND notice.content->>'node' IN ('WAITING_REQUESTER','SUPPLEMENT_RECEIVED')
  AND NOT EXISTS(SELECT 1 FROM communication.ticket_notification_binding registered WHERE registered.delivery_id=delivery.id)
)`;
