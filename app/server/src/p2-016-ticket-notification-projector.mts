import type { PostgresTransaction,PostgresPool } from './platform/postgres-pool.mjs';
import type { TicketStatus } from './p1-005-pilot-ticket-core.mjs';
import type { CommunicationSuccess, CommunicationJson } from './p2-004-communication-core.mjs';
import type { ReporterAccess } from './p2-016-reporter-access.mjs';
interface NotificationEvent { event_id: string; event_type: string; new_status: TicketStatus; created_at: string; aggregate_version: number; ticket_id?: string; ticket_no?: string; intake_id?: string }
interface NotificationFact extends NotificationEvent { ticket_id: string; ticket_no: string; intake_id: string;trace_id:string;reason_code:string|null; handling_cycle_id:string|null }
interface NotificationProjectionResult {created:boolean;replayed?:boolean;reason?:string;message_id?:string|null;outbox_id?:string|null;delivery_id?:string;group_receipt_created?:boolean}
type AppendObservation = (CommunicationSuccess & { error?: never }) | { error: { code: string }; message_id?: never; outbox_id?: never; delivery_ids?: never };
import {projectSupplementNotification} from './workbench-supplement-notifications.mjs';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
interface NotificationOptions {supplementNotifications?:TicketAppNotificationOptions|null;mvpPolicy?:boolean; roundNotificationBotId?:string|null;enabled?: boolean; cardEnabled?: boolean; reporterAccess?: Pick<ReporterAccess, 'ensurePublicRefInTransaction' | 'issueInTransaction'>; explicitReferenceEnabled?: boolean; personDestinationAuthorizer?: ((input: { transaction: PostgresTransaction; bot_id: string; reporter_user_id: string }) => boolean | Promise<boolean>) | null; additionalEventTypes?: readonly string[]; now?: () => string; communicationAppend?: typeof appendCommunication | undefined; closureNotificationUndoWindowMs?: number }

import { randomUUID } from 'node:crypto';
import { appendCommunication } from './p2-004-communication-core.mjs';
import { ticketNotificationP2016 } from './p2-016-ticket-notification-policy.mjs';
import { failP2016,guardP2016,textHashP2016,stampP2016,transactionP2016 } from './p2-016-domain-contracts.mjs';
import { formatEpochMsToShanghaiLocal } from './platform/time-contract.mjs';
import {readOriginalBotSource} from './workbench-ticket-round-notifications.mjs';
import {projectServiceClosureNotification} from './service-closure-notifications.mjs';
import {DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS,normalizeNotificationUndoWindowMs} from './notification-undo-window.mjs';

export function createP2016TicketNotificationProjector({supplementNotifications=null,enabled=false,cardEnabled=false,reporterAccess,mvpPolicy=false,explicitReferenceEnabled=false,
  personDestinationAuthorizer=null,additionalEventTypes=[],now=()=>String(Date.now()),communicationAppend=appendCommunication,roundNotificationBotId=null,closureNotificationUndoWindowMs}: NotificationOptions) {
  if(personDestinationAuthorizer!==null&&typeof personDestinationAuthorizer!=='function')failP2016('INPUT_INVALID');
  const closureWindowMs=normalizeNotificationUndoWindowMs(closureNotificationUndoWindowMs,DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS);
  ticketNotificationP2016({event_type:'ticket.accepted',new_status:'ACCEPTED'},{additionalEventTypes});
  const configuredEvents=Object.freeze([...additionalEventTypes]);
  return Object.freeze({
    async projectPendingClosures({pool}:{pool:PostgresPool}){
      guardP2016(enabled);
      const pending=(await pool.query<{id:string;ticket_id:string|null;restoring:boolean}>(`SELECT id::text,ticket_id::text,false AS restoring FROM pilot_ticket.closure_record WHERE notification_processed_at IS NULL
        UNION ALL SELECT c.id::text,c.ticket_id::text,true FROM pilot_ticket.closure_record c WHERE c.restored_at IS NOT NULL AND c.restoration_notification_processed_at IS NULL
         AND (c.notification_message_id IS NULL OR NOT EXISTS(SELECT 1 FROM communication.outbox o JOIN communication.delivery d ON d.outbox_id=o.id WHERE o.message_id=c.notification_message_id AND (d.status='SENDING' OR d.side_effect_state='UNKNOWN')))
        ORDER BY id,restoring LIMIT 20`)).rows;
      for(const record of pending)await transactionP2016(pool,async transaction=>{
        // Restoration eligibility depends on mutable Ticket status. Keep Ticket before closure_record.
        if(record.ticket_id)await transaction.query(record.restoring
          ?'SELECT id FROM pilot_ticket.ticket WHERE id=$1::uuid FOR SHARE'
          :'SELECT id FROM pilot_ticket.ticket WHERE id=$1::uuid FOR KEY SHARE',[record.ticket_id]);
        return projectServiceClosureNotification({transaction,recordId:record.id,restoring:record.restoring,communicationAppend,personDestinationAuthorizer,closureNotificationUndoWindowMs:closureWindowMs,now});
      });
      return {scanned:pending.length};
    },
    async projectClosure({transaction,recordId,restoring=false}:{transaction:PostgresTransaction;recordId:string;restoring?:boolean}){
      guardP2016(enabled);return projectServiceClosureNotification({transaction,recordId,restoring,communicationAppend,personDestinationAuthorizer,closureNotificationUndoWindowMs:closureWindowMs,now});
    },
    async project({transaction:tx,ticket,event}: { transaction: PostgresTransaction; ticket: { id: string; ticket_no?: string; intake_id?: string }; event: NotificationEvent | Pick<NotificationEvent, 'event_id'> }):Promise<NotificationProjectionResult> {
      guardP2016(enabled);
      const fact=await tx.query<NotificationFact>(`SELECT e.event_id::text,e.ticket_id::text,e.event_type,e.new_status,e.created_at,e.aggregate_version,e.trace_id,e.reason_code,
        t.ticket_no,t.source_intake_id::text AS intake_id,to_jsonb(t)->>'current_handling_cycle_id' AS handling_cycle_id FROM pilot_ticket.ticket_event e
        JOIN pilot_ticket.ticket t ON t.id=e.ticket_id WHERE e.event_id=$1::uuid AND e.ticket_id=$2::uuid FOR UPDATE OF e`,[event.event_id,ticket.id]);
      if(fact.rowCount!==1)failP2016('NOTIFICATION_EVENT_INVALID');
      const nodeEvent=fact.rows[0];if(!nodeEvent)failP2016('NOTIFICATION_EVENT_INVALID');
      if(nodeEvent.event_type==='ticket.dismissed'||nodeEvent.event_type==='ticket.restored'){
        const restoring=nodeEvent.event_type==='ticket.restored',record=(await tx.query<{id:string}>(`SELECT id::text FROM pilot_ticket.closure_record WHERE ticket_id=$1::uuid AND ${restoring?'restoration_event_id':'closure_ticket_event_id'}=$2::uuid`,[ticket.id,event.event_id])).rows[0];
        if(!record)failP2016('NOTIFICATION_EVENT_INVALID');return projectServiceClosureNotification({transaction:tx,recordId:record.id,restoring,communicationAppend,personDestinationAuthorizer,closureNotificationUndoWindowMs:closureWindowMs,now});
      }
      event=fact.rows[0] as NotificationFact;ticket={id:(event as NotificationFact).ticket_id as string,ticket_no:(event as NotificationFact).ticket_no as string,intake_id:(event as NotificationFact).intake_id as string};
      if(roundNotificationBotId!==null&&(nodeEvent.event_type==='ticket.accepted'||nodeEvent.event_type==='ticket.completed')
        &&await readOriginalBotSource(tx,ticket.intake_id as string,roundNotificationBotId)){
        const round=mvpPolicy||nodeEvent.trace_id.startsWith('t04:')||(await tx.query(`SELECT 1 FROM pilot_ticket.ticket t
          JOIN pilot_ticket.ticket_handling_cycle c ON c.id=t.current_handling_cycle_id AND c.ticket_id=t.id
          WHERE t.id=$1::uuid AND c.first_responsibility_event_id IS NOT NULL`,[ticket.id])).rowCount===1;
        if(nodeEvent.event_type==='ticket.accepted'&&round||nodeEvent.event_type==='ticket.completed'&&nodeEvent.reason_code==='STAFF_COMPLETED')
          return {created:false,reason:'ROUND_NOTIFICATION_OWNS_NODE'};
      }
      const sourceFact=await tx.query(`SELECT source_channel,source_provider FROM intake.service_intake WHERE id=$1::uuid`,[ticket.intake_id]);
      if(sourceFact.rowCount!==1)failP2016('NOTIFICATION_BINDING_INVALID');
      if((sourceFact.rows[0] as (typeof sourceFact.rows)[number]).source_channel==='PORTAL'&&(sourceFact.rows[0] as (typeof sourceFact.rows)[number]).source_provider==='YIXIAOXIU_WEB'){
        if(nodeEvent.event_type==='ticket.waiting_requester'&&supplementNotifications?.enabled&&cardEnabled)
          return projectSupplementNotification(tx,supplementNotifications,'WAITING_REQUESTER',nodeEvent.event_id,communicationAppend);
        return {created:false,reason:'WEB_APP_ONLY'};
      }
      if((sourceFact.rows[0] as (typeof sourceFact.rows)[number]).source_channel==='MANUAL'&&(sourceFact.rows[0] as (typeof sourceFact.rows)[number]).source_provider==='STAFF_MANUAL_REPORT')
        return {created:false,reason:'MANUAL_APP_ONLY'};
      const policy=ticketNotificationP2016({event_type:(event as NotificationFact).event_type,new_status:(event as NotificationFact).new_status},{additionalEventTypes:[...configuredEvents,'ticket.created']});
      if(!policy)return {created:false,reason:'NO_EXTERNAL_NOTIFICATION'};
      const independent=await tx.query('SELECT 1 FROM notification.outbox WHERE ticket_event_id=$1::uuid LIMIT 1',[(event as NotificationFact).event_id]);
      if(independent.rowCount)return {created:false,reason:'P1_NOTIFICATION_OWNS_EVENT'};
      const origin=await tx.query<{ source_bot_id: string; reporter_wecom_userid: string; source_chat_type: string; source_chat_id: string }>(`SELECT i.source_bot_id,i.reporter_wecom_userid,
        CASE WHEN origin.source_chat_type='group' THEN origin.source_chat_type ELSE i.source_chat_type END AS source_chat_type,
        CASE WHEN origin.source_chat_type='group' THEN origin.source_chat_id ELSE i.source_chat_id END AS source_chat_id
        FROM intake.service_intake i LEFT JOIN intake.channel_leg leg ON leg.source_intake_id=i.id
        LEFT JOIN intake.contact_journey j ON j.id=leg.journey_id
        LEFT JOIN intake.service_intake origin ON origin.id=j.origin_intake_id
          AND origin.source_bot_id=i.source_bot_id AND origin.reporter_wecom_userid=i.reporter_wecom_userid
        WHERE i.id=$1::uuid`,[ticket.intake_id]);
      if(origin.rowCount!==1)failP2016('NOTIFICATION_BINDING_INVALID');
      const source=(origin.rows[0] as (typeof origin.rows)[number]),binding=textHashP2016(JSON.stringify(['WECOM_AIBOT',source.source_bot_id,source.reporter_wecom_userid]));
      if((event as NotificationFact).event_type==='ticket.created'&&source.source_chat_type!=='group'&&!configuredEvents.includes('ticket.created'))
        return {created:false,reason:'NO_EXTERNAL_NOTIFICATION'};
      const existing=await tx.query<{ message_id: string; outbox_id: string; delivery_id: string }>(`SELECT message_id::text,outbox_id::text,delivery_id::text FROM communication.ticket_notification_binding
        WHERE ticket_event_id=$1::uuid AND notification_type=$2 AND recipient_binding_hash=$3 AND destination_type='PERSON' AND template_version=$4`,
      [(event as NotificationFact).event_id,(policy as NonNullable<typeof policy>).notification_type,binding,(policy as NonNullable<typeof policy>).template_version]);
      if(existing.rowCount)return {created:false,replayed:true,...existing.rows[0]};
      // A later event keeps the current round's physical promise; an exact-event replay above retains its acknowledgement.
      // The JSON field lookup remains compatible with the baseline that has no handling-cycle column.
      const cycle=(event as NotificationFact).handling_cycle_id;
      if(policy.notification_type==='TICKET_ACCEPTED'&&cycle&&(await tx.query(`SELECT 1 FROM pilot_ticket.ticket_handling_cycle c
        JOIN pilot_ticket.ticket_handling_cycle_event ce ON ce.cycle_id=c.id AND ce.ticket_id=c.ticket_id
        JOIN communication.ticket_notification_binding b ON b.ticket_event_id=ce.ticket_event_id AND b.ticket_id=c.ticket_id
        WHERE c.id=$1::uuid AND c.ticket_id=$2::uuid AND b.notification_type='TICKET_ACCEPTED' LIMIT 1`,[cycle,ticket.id])).rowCount)
        return {created:false,reason:'HANDLING_ROUND_ALREADY_NOTIFIED'};
      const suffix=(ticket.ticket_no as string).slice(-4),stamp=stampP2016(now),expiry=String(BigInt(stamp.epoch)+2592000000n);
      const groupReceipt=(policy as NonNullable<typeof policy>).notification_type==='TICKET_CREATED'&&source.source_chat_type==='group';
      const groupClosure=(policy as NonNullable<typeof policy>).notification_type==='TICKET_COMPLETED'&&source.source_chat_type==='group';
      const groupBinding=textHashP2016(JSON.stringify(['WECOM_AIBOT',source.source_bot_id,source.source_chat_id]));
      // A prior group-only receipt completes this event; establishing a direct leg does not replay old cards.
      if((groupReceipt||groupClosure)&&(await tx.query(`SELECT 1 FROM communication.ticket_notification_binding
        WHERE ticket_event_id=$1::uuid AND notification_type=$2 AND recipient_binding_hash=$3
          AND destination_type='GROUP' AND template_version=$4`,
      [(event as NotificationFact).event_id,(policy as NonNullable<typeof policy>).notification_type,groupBinding,(policy as NonNullable<typeof policy>).template_version])).rowCount){
        return {created:false,replayed:true,reason:'DIRECT_DESTINATION_NOT_ESTABLISHED'};
      }
      const personAllowed=personDestinationAuthorizer===null||await personDestinationAuthorizer({transaction:tx,
        bot_id:source.source_bot_id,reporter_user_id:source.reporter_wecom_userid})===true;
      async function appendGroupReceipt(){
        if(mvpPolicy)return false;
        if(!groupReceipt&&!groupClosure)return false;
        const continuation=groupReceipt&&explicitReferenceEnabled?await (reporterAccess as NonNullable<typeof reporterAccess>).ensurePublicRefInTransaction({transaction:tx,ticketId:ticket.id,reporterBindingHash:binding}):null;
        const group=await communicationAppend({transaction:tx,actor:null,command:{
          session_id:null,sender_kind:'SYSTEM',sender_system_code:'TICKET_LIFECYCLE',purpose:'SYSTEM_NOTIFICATION',
          message_type:'text',visibility:'EXTERNAL',client_command_id:randomUUID(),
          content:groupClosure?{text:'工单尾号 '+suffix+' 已处理完成并关闭。',transport:'WECOM_GROUP_WEBHOOK'}:
            {text:'工单已受理，尾号为 '+suffix+'。可在群里继续补充，也可选择机器人单聊。'+
            (continuation?'\n补充此故障时，请复制到机器人单聊：\n续接工单 '+continuation.public_ref+'：补充内容':'')},
          destination_policy:groupClosure?'P2_016_GROUP_CLOSURE_WEBHOOK':'P2_016_GROUP_RECEIPT',privacy_class:'INTERNAL',
          retention_until:formatEpochMsToShanghaiLocal(expiry),retention_until_epoch_ms:expiry,
        },resolvedDestinations:[{provider:'WECOM_AIBOT',channel_account_id:source.source_bot_id,target_type:'GROUP',target_id:source.source_chat_id}]}) as AppendObservation;
        if(group.error)failP2016('NOTIFICATION_FAILED',503);
        await tx.query(`INSERT INTO communication.ticket_notification_binding(ticket_event_id,ticket_id,notification_type,recipient_binding_hash,
          destination_type,template_version,message_id,outbox_id,delivery_id) VALUES($1::uuid,$2::uuid,$3,$4,'GROUP',$5,$6::uuid,$7::uuid,$8::uuid)`,
        [(event as NotificationFact).event_id,ticket.id,(policy as NonNullable<typeof policy>).notification_type,groupBinding,(policy as NonNullable<typeof policy>).template_version,group.message_id,group.outbox_id,(group.delivery_ids as readonly string[])[0]]);
        return true;
      }
      if(!personAllowed)return {created:false,reason:'DIRECT_DESTINATION_NOT_ESTABLISHED',group_receipt_created:await appendGroupReceipt()};
      if((event as NotificationFact).event_type==='ticket.created'&&!configuredEvents.includes('ticket.created'))
        return {created:false,group_receipt_created:await appendGroupReceipt(),reason:'NO_PRIVATE_PROGRESS_NOTIFICATION'};
      const commandId=randomUUID();
      // Persist a capability-free view model. The Sender reconstructs the grant only at the network boundary.
      let content: Record<string, CommunicationJson>={text:'工单尾号 '+suffix+'：'+policy.external_status+'。如需补充，请在机器人单聊中回复。'};
      let publicRef=null;
      if(cardEnabled){
        const ref=await (reporterAccess as NonNullable<typeof reporterAccess>).ensurePublicRefInTransaction({transaction:tx,ticketId:ticket.id,reporterBindingHash:binding});
        publicRef=ref.public_ref;
        content={public_ref:publicRef,suffix,status:(event as NotificationFact).new_status,occurred_at:(event as NotificationFact).created_at,version:(event as NotificationFact).aggregate_version,
          notification_type:(policy as NonNullable<typeof policy>).notification_type,source:source.source_chat_type==='group'?'GROUP':'DIRECT'};
      }
      const message=await communicationAppend({transaction:tx,actor:null,command:{
        session_id:null,sender_kind:'SYSTEM',sender_system_code:'TICKET_LIFECYCLE',purpose:'SYSTEM_NOTIFICATION',
        message_type:cardEnabled?'template_card':'text',visibility:'EXTERNAL',client_command_id:commandId,content,
        destination_policy:'P2_016_REPORTER',privacy_class:'INTERNAL',retention_until:formatEpochMsToShanghaiLocal(expiry),retention_until_epoch_ms:expiry,
      },resolvedDestinations:[{provider:'WECOM_AIBOT',channel_account_id:source.source_bot_id,target_type:'PERSON',target_id:source.reporter_wecom_userid}]}) as AppendObservation;
      if(message.error)failP2016('NOTIFICATION_FAILED',503);
      await tx.query(`INSERT INTO communication.ticket_notification_binding(ticket_event_id,ticket_id,notification_type,recipient_binding_hash,
        destination_type,template_version,message_id,outbox_id,delivery_id) VALUES($1::uuid,$2::uuid,$3,$4,'PERSON',$5,$6::uuid,$7::uuid,$8::uuid)`,
      [(event as NotificationFact).event_id,ticket.id,(policy as NonNullable<typeof policy>).notification_type,binding,(policy as NonNullable<typeof policy>).template_version,message.message_id,message.outbox_id,(message.delivery_ids as readonly string[])[0] as string]);
      if(cardEnabled&&!mvpPolicy)await (reporterAccess as NonNullable<typeof reporterAccess>).issueInTransaction({transaction:tx,ticketId:ticket.id,deliveryId:(message.delivery_ids as readonly string[])[0] as string,messageId:message.message_id,reporterBindingHash:binding});
      if(groupReceipt)await appendGroupReceipt();
      return {created:true,message_id:message.message_id,outbox_id:message.outbox_id,delivery_id:(message.delivery_ids as readonly string[])[0] as string};
    },
  });
}
