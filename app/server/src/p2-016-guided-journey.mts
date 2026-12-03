import {WorkerClaimChanged,type LockedWorkerParents} from './p2-015-rule-first-orchestrator.mjs';
import {lockIntakeCommandParents} from './workbench-command-parents.mjs';
import type { PostgresTransaction, PostgresPool } from './platform/postgres-pool.mjs';
import type { JourneyRow, ContactJourneyInput, ChannelLegInput } from './p2-015-contact-journey.mjs';
import type { JourneyProjectionRow } from './p2-015-projections.mjs';
import type { RouteContext } from './p2-015-decision-router.mjs';
export type GuidedAssociationOutcome = 'LINK' | 'EXPLICIT_REFERENCE' | 'EXPLICIT_REFERENCE_REJECTED' | 'ASK_USER_TO_SELECT' | 'DIRECT_ORGANIC';
export type OrchestrationJourney = JourneyProjectionRow & { association_outcome?: GuidedAssociationOutcome | null; association_reason?: string | null; replayed?: boolean };
import { createContactJourneyStore,resolveDirectJourneyAssociation } from './p2-015-contact-journey.mjs';
import { projectContactJourney } from './p2-015-projections.mjs';
import { routeRuleFailure } from './p2-015-decision-router.mjs';
import { freezePublic,safeHash } from './p2-015-domain-contracts.mjs';
import { failP2016 } from './p2-016-domain-contracts.mjs';
import { resolveExplicitContinuation } from './p2-015-explicit-continuation.mjs';

// Automatic and human-confirmed continuations must resolve the same immutable Ticket source.
export async function p2016TicketSourceIntake({transaction,intakeId}: { transaction: PostgresTransaction; intakeId: string }){
  const associated=await transaction.query<{ source_intake_id: string }>(`SELECT ticket.source_intake_id FROM intake.channel_leg l
    JOIN intake.contact_journey j ON j.id=l.journey_id
    JOIN pilot_ticket.ticket ticket ON ticket.id=j.linked_ticket_id
    JOIN intake.channel_leg source_leg ON source_leg.source_intake_id=ticket.source_intake_id AND source_leg.journey_id=j.id
    WHERE l.source_intake_id=$1::uuid AND l.leg_type='DIRECT_GUIDED' AND j.linked_ticket_id IS NOT NULL`,[intakeId]);
  return associated.rowCount===1?(associated.rows[0] as { source_intake_id: string }).source_intake_id:intakeId;
}

// Only a unique, unexpired, same-provider/bot/reporter guided candidate can attach automatically.
// Existing legs are immutable bindings; ambiguous candidates go to human review, never newest-journey guessing.
export function createP2016GuidedJourneyStore({now=()=>String(Date.now())}: { now?: (() => string) | undefined }={}){
  const original=createContactJourneyStore();
  const publicJourney=(row: JourneyRow,association: GuidedAssociationOutcome | null=null,reason: string | null=null)=>freezePublic({...projectContactJourney(row),association_outcome:association,association_reason:reason});
  type Selection={row?:JourneyRow;outcome?:GuidedAssociationOutcome|null;reason?:string};
  const existing=(row:JourneyRow,outcome:GuidedAssociationOutcome|null,reason:string):Selection=>({row,outcome,reason});
  const lockReporter=(tx:PostgresTransaction,hash:string)=>tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['P2016_GUIDED:'+hash]);
  async function selectJourney(tx:PostgresTransaction,input:Pick<ContactJourneyInput,'origin_intake_id'|'reporter_identity_hash'|'session_id'>,lock:boolean):Promise<Selection>{
      const bound=await tx.query<JourneyRow>(`SELECT j.* FROM intake.channel_leg l JOIN intake.contact_journey j ON j.id=l.journey_id
        WHERE l.source_intake_id=$1::uuid AND j.reporter_identity_hash=$2 ${lock?'FOR NO KEY UPDATE OF j':''}`,[input.origin_intake_id,input.reporter_identity_hash]);
      if(bound.rowCount)return existing(bound.rows[0] as JourneyRow,null,'EXISTING_DIRECT_CHANNEL_BINDING');
      const explicit=await resolveExplicitContinuation({transaction:tx,intakeId:input.origin_intake_id,
        reporterHash:input.reporter_identity_hash,nowEpochMs:now(),lock});
      if(explicit){
        if(explicit.journey)return existing(explicit.journey,'EXPLICIT_REFERENCE','EXPLICIT_TICKET_REFERENCE');
        return {outcome:'EXPLICIT_REFERENCE_REJECTED'};
      }
      const boundary=await tx.query<{ reason: string }>(`SELECT payload->>'session_boundary_reason' AS reason FROM intake.service_intake_event
        WHERE intake_id=$1::uuid AND event_type='intake.received' ORDER BY event_ordinal LIMIT 1`,[input.origin_intake_id]);
      if(boundary.rows[0]?.reason==='EXPLICIT_USER_NEW_TOPIC'){
        return {reason:'EXPLICIT_USER_NEW_TOPIC'};
      }
      if(input.session_id){
        const direct=await tx.query<JourneyRow>(`SELECT j.* FROM intake.contact_journey j
          JOIN intake.channel_leg l ON l.journey_id=j.id JOIN conversation.session s ON s.id=l.conversation_session_id
          WHERE s.id=$1::uuid AND s.status<>'ENDED' AND l.leg_type='DIRECT_GUIDED' AND l.status='OPEN'
            AND j.reporter_identity_hash=$2 AND j.status IN ('OPEN','WAITING_DESCRIPTION')
          ORDER BY j.id LIMIT 2 ${lock?'FOR NO KEY UPDATE OF j':''}`,[input.session_id,input.reporter_identity_hash]);
        if(direct.rowCount===1)return existing((direct.rows[0] as JourneyRow),'LINK','EXISTING_DIRECT_CHANNEL_BINDING');
        if((direct.rowCount as number)>1){return {outcome:'ASK_USER_TO_SELECT'};}
      }
      const candidates=await original.listEligibleGuided({transaction:tx,reporter_identity_hash:input.reporter_identity_hash,now_epoch_ms:now(),limit:10});
      const association=resolveDirectJourneyAssociation({guided_candidates:candidates});
      if(association.outcome==='LINK'){
        const issued=await tx.query(`SELECT 1 FROM intake.continuation_ref WHERE journey_id=$1::uuid
          AND purpose='GROUP_TO_DIRECT_GUIDANCE' AND state='ISSUED' AND expires_epoch_ms>$2::bigint`,[association.journey_id,now()]);
        if(!issued.rowCount){
          // A consumed ref cannot be rebound to an unrelated direct leg. Same open Session was handled above.
          return {outcome:'ASK_USER_TO_SELECT'};
        }
        const q=await tx.query<JourneyRow>(`SELECT j.* FROM intake.contact_journey j WHERE j.id=$1::uuid AND j.reporter_identity_hash=$2
          AND j.status IN ('OPEN','WAITING_DESCRIPTION') ${lock?'FOR NO KEY UPDATE':''}`,[association.journey_id,input.reporter_identity_hash]);
        if(q.rowCount!==1)failP2016('GUIDED_ASSOCIATION_CONFLICT',409);return existing((q.rows[0] as JourneyRow),'LINK','UNIQUE_GUIDED_JOURNEY');
      }
      return {outcome:association.outcome};
  }
  async function lockParents(tx:PostgresTransaction,intakeId:string,reporterHash:string,skip:boolean){
    await lockReporter(tx,reporterHash);
    const intake=(await tx.query<{direct:boolean;session_id:string|null}>(`SELECT i.source_chat_type='single' AS direct,s.id AS session_id
      FROM intake.service_intake i LEFT JOIN conversation.session s ON s.service_intake_id=i.id AND s.status<>'ENDED' WHERE i.id=$1`,[intakeId])).rows[0];
    if(!intake)return false;
    const selection=intake.direct?await selectJourney(tx,{origin_intake_id:intakeId,reporter_identity_hash:reporterHash,session_id:intake.session_id},false):{};
    const tickets=await tx.query<{id:string;source:string}>(`SELECT id,source_intake_id AS source FROM pilot_ticket.ticket
      WHERE id=$2::uuid OR source_intake_id=$1::uuid`,[intakeId,selection.row?.linked_ticket_id??null]);
    const ids=[...new Set([intakeId,...(selection.row?[selection.row.origin_intake_id]:[]),...tickets.rows.map(row=>row.source)])];
    const claimed=await tx.query(`SELECT id FROM intake.service_intake WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE ${skip?'SKIP LOCKED':''}`,[ids]);
    if(claimed.rowCount!==ids.length)return false;
    const locked=await lockIntakeCommandParents(tx,ids,tickets.rows.map(row=>row.id),selection.row?[selection.row.id]:[]).catch((error:unknown)=>{
      if(error&&typeof error==='object'&&'code' in error&&error.code==='P2_016_VERSION_CONFLICT')return null;throw error;
    });
    if(!locked)return false;
    return {...locked,selectedJourney:selection.row?.id??null};
  }
  return Object.freeze({lockParents,
    async ensureJourney({transaction:tx,input,lockedParents}: { lockedParents?:LockedWorkerParents;transaction: PostgresTransaction; input: ContactJourneyInput }): Promise<OrchestrationJourney>{
      if(lockedParents&&(!lockedParents.intakes.includes(input.origin_intake_id)||input.linked_ticket_id&&!lockedParents.tickets.includes(input.linked_ticket_id)))throw new WorkerClaimChanged();
      if(input.entry_mode!=='DIRECT_ORGANIC')return original.ensureJourney({transaction:tx,input});
      await lockReporter(tx,input.reporter_identity_hash);
      const selected=await selectJourney(tx,input,!lockedParents);
      if(lockedParents){
        const row=selected.row;
        if((row?.id??null)!==lockedParents.selectedJourney||!lockedParents.intakes.includes(input.origin_intake_id)||
          row&&(!lockedParents.journeys.includes(row.id)||!lockedParents.intakes.includes(row.origin_intake_id)||
          row.linked_ticket_id&&!lockedParents.tickets.includes(row.linked_ticket_id)))throw new WorkerClaimChanged();
        const tickets=await tx.query<{id:string;source:string}>(`SELECT id,source_intake_id AS source FROM pilot_ticket.ticket
          WHERE id=$2::uuid OR source_intake_id=$1::uuid`,[input.origin_intake_id,row?.linked_ticket_id??null]);
        if(tickets.rows.length!==lockedParents.tickets.length||tickets.rows.some(ticket=>!lockedParents.tickets.includes(ticket.id)||!lockedParents.intakes.includes(ticket.source)))throw new WorkerClaimChanged();
        if(selected.outcome==='EXPLICIT_REFERENCE'&&row){
          const current=await resolveExplicitContinuation({transaction:tx,intakeId:input.origin_intake_id,reporterHash:input.reporter_identity_hash,nowEpochMs:now(),expectedJourneyId:row.id});
          if(current?.journey?.id!==row.id)throw new WorkerClaimChanged();
        }
      }
      if(selected.row)return publicJourney(selected.row,selected.outcome,selected.reason);
      const created=await original.ensureJourney({transaction:tx,input});
      return freezePublic({...created,...(selected.outcome?{association_outcome:selected.outcome}:{}),...(selected.reason?{association_reason:selected.reason}:{})});
    },
    async ensureLeg({transaction:tx,input}: { transaction: PostgresTransaction; input: ChannelLegInput }){
      const q=await tx.query<{ origin_intake_id: string; reporter_identity_hash: string }>('SELECT origin_intake_id::text,reporter_identity_hash FROM intake.contact_journey WHERE id=$1::uuid FOR NO KEY UPDATE',[input.journey_id]);
      if(q.rowCount!==1||(q.rows[0] as JourneyRow).reporter_identity_hash!==input.reporter_identity_hash)failP2016('GUIDED_ASSOCIATION_CONFLICT',409);
      const guided=input.leg_type==='DIRECT_ORGANIC'&&(q.rows[0] as JourneyRow).origin_intake_id!==input.source_intake_id;
      const explicit=guided?await resolveExplicitContinuation({transaction:tx,intakeId:input.source_intake_id,
        reporterHash:input.reporter_identity_hash,nowEpochMs:now(),expectedJourneyId:input.journey_id}):null;
      const leg=await original.ensureLeg({transaction:tx,input:{...input,...(guided?{leg_type:'DIRECT_GUIDED'}:{})}});
      if(guided&&!leg.replayed&&explicit?.journey?.id!==input.journey_id){
        const issued=await tx.query<{id:string}>(`SELECT id FROM intake.continuation_ref WHERE journey_id=$1::uuid
          AND purpose='GROUP_TO_DIRECT_GUIDANCE' AND reporter_binding_hash=$2 AND state='ISSUED' ORDER BY id FOR NO KEY UPDATE`,[input.journey_id,input.reporter_identity_hash]);
        const binding=await tx.query(`UPDATE intake.continuation_ref SET state='BOUND',target_leg_id=$2::uuid,row_version=row_version+1,
          updated_at=GREATEST(created_at,platform.local_now()) WHERE journey_id=$1::uuid AND purpose='GROUP_TO_DIRECT_GUIDANCE'
          AND reporter_binding_hash=$3 AND id=ANY($4::uuid[]) AND state='ISSUED' AND expires_epoch_ms>platform.physical_epoch_ms() RETURNING id`,[input.journey_id,leg.id,input.reporter_identity_hash,issued.rows.map(row=>row.id)]);
        if(binding.rowCount!==1){
          const existing=await tx.query(`SELECT 1 FROM intake.continuation_ref r JOIN intake.channel_leg l ON l.id=r.target_leg_id
            WHERE r.journey_id=$1::uuid AND r.state='BOUND' AND r.reporter_binding_hash=$2
              AND l.conversation_session_id=$3::uuid AND l.status='OPEN'`,[input.journey_id,input.reporter_identity_hash,input.conversation_session_id??null]);
          if(existing.rowCount!==1)failP2016('GUIDED_ASSOCIATION_CONFLICT',409);
        }
      }
      return leg;
    },
  });
}
export async function p2016AssociationDecision({transaction,journey,routeContext}: { transaction: PostgresTransaction; journey: OrchestrationJourney; routeContext: RouteContext }){
  if(journey.association_outcome==='EXPLICIT_REFERENCE_REJECTED'){
    const result={...routeRuleFailure(routeContext),reason_code:'EXPLICIT_REFERENCE_REJECTED',unknown_fields:['journey_selection']};
    return freezePublic({...result,result_hash:safeHash(result)});
  }
  const pending=await transaction.query<{ review_reason_code: string }>(`SELECT review_reason_code FROM intake.manual_review_item WHERE service_intake_id=$1::uuid
    AND review_reason_code IN ('MULTIPLE_GUIDED_JOURNEYS','EXPLICIT_REFERENCE_REJECTED') AND status='PENDING' ORDER BY id LIMIT 1`,[routeContext.service_intake_id]);
  if(journey.association_outcome!=='ASK_USER_TO_SELECT'&&!pending.rowCount)return null;
  const fallback=routeRuleFailure(routeContext),result={...fallback,reason_code:pending.rows[0]?.review_reason_code??'MULTIPLE_GUIDED_JOURNEYS',unknown_fields:['journey_selection']};
  return freezePublic({...result,result_hash:safeHash(result)});
}
