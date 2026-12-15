import {withRealtimeTail} from './workbench-realtime-tail.mjs';
import type { PostgresTransaction, PostgresPool } from './platform/postgres-pool.mjs';
import type { OrchestrationOptions } from './p2-015-rule-first-orchestrator.mjs';
import type { CommunicationPort } from './p2-015-safe-action-executor.mjs';
import type { DirectorySyncPort, WebWorkerPort } from './p2-015-worker.mjs';
import type { createP2016TicketNotificationProjector } from './p2-016-ticket-notification-projector.mjs';
import type { createP2016RealtimeProjector } from './p2-016-realtime-projector.mjs';
export type PersonDestinationAuthorizer = (input: { transaction: PostgresTransaction; bot_id: string; reporter_user_id: string }) => boolean | Promise<boolean>;
export interface OrchestrationWorkerOptions {reuseRecordedProfile?:boolean}
export interface OrchestrationWorkerOptions {mvpPolicy?:boolean; pool: PostgresPool; identityHmacKey: string; notifications: Pick<ReturnType<typeof createP2016TicketNotificationProjector>, 'project'>; realtime: Pick<ReturnType<typeof createP2016RealtimeProjector>, 'lock' | 'review' | 'ticket'>; directoryPort?: OrchestrationOptions['directoryPort']; directorySource?: string; ruleEngine?: OrchestrationOptions['ruleEngine']; now?: (() => string) | undefined; directorySyncJob?: DirectorySyncPort | null; personDestinationAuthorizer?: PersonDestinationAuthorizer | null; communicationAppend?: typeof appendCommunication | undefined; yxxSelfService?: { featureFlags?: unknown } | null }
import {appendMvpGroupReplies} from './mvp-group-replies.mjs';
import { createRuleFirstOrchestrator,WorkerClaimChanged } from './p2-015-rule-first-orchestrator.mjs';
import { createP2015Worker } from './p2-015-worker.mjs';
import { createDecisionStore } from './p2-015-decision-store.mjs';
import { createManualReviewStore } from './p2-015-manual-review.mjs';
import { createServiceIntakeDecisionPort } from './p2-015-service-intake-decision-port.mjs';
import { createSafeActionExecutor,createP2004FixedCommunicationPort } from './p2-015-safe-action-executor.mjs';
import { createPilotTicketCore } from './p1-005-pilot-ticket-core.mjs';
import { appendTicketEvent } from './p1-006-ticket-state-actions.mjs';
import { appendCommunication } from './p2-004-communication-core.mjs';
import { textHashP2016,failP2016 } from './p2-016-domain-contracts.mjs';
import { createP2016GuidedJourneyStore,p2016AssociationDecision,p2016TicketSourceIntake } from './p2-016-guided-journey.mjs';
import { reconcileP2016ConversationBindings } from './p2-016-conversation-binding.mjs';
import { createYxxSelfServiceOrchestrator } from './yxx-self-service-orchestrator.mjs';

function guidanceId(id: string){const h=textHashP2016('P2016_GUIDANCE:'+id);return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);}
export function createP2016OrchestrationWorker({pool,identityHmacKey,notifications,realtime,mvpPolicy=false,directoryPort,directorySource='WECOM_DIRECTORY',reuseRecordedProfile=false,ruleEngine,now,directorySyncJob=null,personDestinationAuthorizer=null,communicationAppend=appendCommunication,yxxSelfService=null}: OrchestrationWorkerOptions){
  if(personDestinationAuthorizer!==null&&typeof personDestinationAuthorizer!=='function')failP2016();
  const core=createPilotTicketCore({pool}),decisions=createDecisionStore({sourceWindowScope:'CHANNEL_LEG'}),reviews=createManualReviewStore();
  const communicationPort: CommunicationPort={appendFixed:async({transaction,action,context}: Parameters<CommunicationPort['appendFixed']>[0])=>{
    const session=context.session_id?(await transaction.query<{ row_version: number }>('SELECT row_version::integer FROM conversation.session WHERE id=$1::uuid',[context.session_id])).rows[0]:null;
    const append: typeof appendCommunication=async input=>communicationAppend({...input,command:{...input.command,...(session?{expected_row_version:session.row_version}:{})}});
    if(context.destination?.target_type!=='GROUP'||action.action_type!=='REQUEST_ONE_DESCRIPTION')return createP2004FixedCommunicationPort({append}).appendFixed({transaction,action,context});
    const row=(await transaction.query<{ source_bot_id: string; reporter_wecom_userid: string }>(`SELECT i.source_bot_id,i.reporter_wecom_userid FROM intake.service_intake i
      JOIN intake.deterministic_decision d ON d.service_intake_id=i.id
      JOIN intake.safe_action_suggestion a ON a.decision_id=d.id WHERE a.id=$1::uuid`,[action.id])).rows[0];
    if(!row)failP2016('NOTIFICATION_BINDING_INVALID');
    const personAllowed=personDestinationAuthorizer===null||await personDestinationAuthorizer({transaction,bot_id:row.source_bot_id,reporter_user_id:row.reporter_wecom_userid})===true;
    const group=await createP2004FixedCommunicationPort({append}).appendFixed({transaction,action,context:{...context,fixed_text:'已收到您的消息。可直接在群里补充故障情况，也可选择机器人单聊。请勿在群内提供患者、账号或联系方式等敏感信息。'}});
    if(personAllowed)await createP2004FixedCommunicationPort({append}).appendFixed({transaction,action:{...action,id:guidanceId(action.id)},context:{...context,
      destination:{provider:'WECOM_AIBOT',channel_account_id:row.source_bot_id,target_type:'PERSON',target_id:row.reporter_wecom_userid}}});
    return group;
  }};
  const journeyStore=createP2016GuidedJourneyStore({now});
  const executor=createSafeActionExecutor({intakeDecisionPort:createServiceIntakeDecisionPort(),decisionStore:decisions,communicationPort,
    manualReviewStore:{enqueue:async input=>{const review=await reviews.enqueue(input);await realtime.review({transaction:input.transaction,reviewId:review.id});return review;}},
    ticketCommandPort:{createMinimalTicket:async({transaction,intake_id,occurred_at,trace_id,lockedParents})=>{
      const intakeId=await p2016TicketSourceIntake({transaction,intakeId:intake_id});
      if(lockedParents){
        if(!lockedParents.intakes.includes(intakeId))throw new WorkerClaimChanged();
        const existing=(await transaction.query<{id:string}>('SELECT id FROM pilot_ticket.ticket WHERE source_intake_id=$1::uuid',[intakeId])).rows[0];
        if(existing&&!lockedParents.tickets.includes(existing.id))throw new WorkerClaimChanged();
      }
      const result=await core.createForIntakeInTransaction({transaction,intakeId,occurredAt:occurred_at,traceId:trace_id});
      if(result.created){
        // A later action in the same claim can reuse the ticket this transaction just inserted.
        lockedParents?.tickets.push(result.ticket.id);
        const event=await appendTicketEvent({transaction,ticket:result.ticket,eventType:'ticket.created',actor:{type:'SYSTEM',id:null},traceId:trace_id});
        await notifications.project({transaction,ticket:result.ticket,event});await realtime.ticket({transaction,ticket:result.ticket,event});}
      return result;
    }},
  });
  const orchestrator=createRuleFirstOrchestrator({pool,identityHmacKey,safeActionExecutor:executor,decisionStore:decisions,directorySource,reuseRecordedProfile,
    mvpGroupReplies:mvpPolicy,afterDecision:mvpPolicy?input=>appendMvpGroupReplies({...input,thanksOnly:input.rulesPaused===true,append:communicationAppend}):null,
    journeyStore,decisionOverride:p2016AssociationDecision,
    ...(directoryPort?{directoryPort}:{}),...(ruleEngine?{ruleEngine}:{})});
  // Scheduling cursor only: restart may rescan, but never invents or owns facts.
  let bindingCursor: string | null=null;
  type WebWorkerFactory = (options: { pool: PostgresPool; profile: 'FULL_SERVICE_LOOP'; ruleEngine: OrchestrationOptions['ruleEngine']; realtimeProjector: OrchestrationWorkerOptions['realtime']; featureFlags: unknown }) => WebWorkerPort;
  const webOrchestrator: WebWorkerPort | null=yxxSelfService===null?null:(createYxxSelfServiceOrchestrator as typeof createYxxSelfServiceOrchestrator & WebWorkerFactory)({pool,profile:'FULL_SERVICE_LOOP',ruleEngine,
    realtimeProjector:realtime,
    featureFlags:yxxSelfService.featureFlags??{YIXIAOXIU_SELF_SERVICE_ENABLED:false,YIXIAOXIU_MY_REPORTS_ENABLED:false}});
  return createP2015Worker({pool,orchestrator:{...orchestrator,async processInTransaction(input){
    const result=await withRealtimeTail(input.transaction,()=>orchestrator.processInTransaction(input));
    if(result.leg.leg_type==='DIRECT_GUIDED'){
      // The claim already locked the new intake, Journey origin and any distinct Ticket source.
      // Check their deadlines together after the last realtime append, without extending the lock set.
      const parents=input.lockedParents;
      if(!parents||parents.selectedJourney!==result.journey.id)throw new WorkerClaimChanged();
      const current=await input.transaction.query(`SELECT j.id FROM intake.contact_journey j
        JOIN intake.service_intake i ON i.id=ANY($2::uuid[])
        WHERE j.id=$1::uuid GROUP BY j.id
        HAVING count(*)=cardinality($2::uuid[])
          AND LEAST(j.retention_until_epoch_ms,min(i.retention_until_epoch_ms))>platform.physical_epoch_ms()`,
        [result.journey.id,parents.intakes]);
      if(current.rowCount!==1)throw new WorkerClaimChanged();
    }
    return result;
  }},webOrchestrator,directorySyncJob,beforeClaim:async(tx,intakeId,reporterHash)=>{
    await realtime.lock(tx);return journeyStore.lockParents(tx,intakeId,reporterHash,true);
  },afterBatch:async()=>{
    const scan=await reconcileP2016ConversationBindings({pool,identityHmacKey,beforeTransaction:realtime.lock,afterLegId:bindingCursor});
    bindingCursor=scan.scan_exhausted?null:scan.last_examined_id;
  }});
}
