import type { PostgresPool, PostgresTransaction } from './platform/postgres-pool.mjs';
import type { WorkbenchPrincipal } from './p2-006-workbench-authorization.mjs';
import type { Incident, CandidateReview, IncidentReport, ReporterSubscription, IncidentEvent } from '../../../contracts/p2_012_contracts.js';
import type { IncidentCommand, NormalizedIncidentCommand, IncidentCommandResult, IncidentCommandSuccess } from './p2-012-domain-contracts.mjs';
import type { P2012IncidentQuery } from './p2-012-incident-query.mjs';
import type { P2012NotificationPolicy } from './p2-012-notification-policy.mjs';
import type { P2012RealtimeProjector } from './p2-012-realtime-projector.mjs';
export type P2012Event = Omit<IncidentEvent, 'safe_payload'> & { safe_payload: unknown };
// Migration 032 p2012_command_result validates these scalar fields by receipt state.
export type P2012CommandReceipt = { id: string; command_hash: string } & (
  { state: 'STARTED'; result_ref_type: 'INCIDENT' | 'CANDIDATE' | null; result_ref_id: null; result_row_version: string | null; result_event_id: string | null; error_code: null }
  | { state: 'COMMITTED'; result_ref_type: 'INCIDENT' | 'CANDIDATE'; result_ref_id: string; result_row_version: string; result_event_id: string; error_code: null }
  | { state: 'FAILED'; result_ref_type: unknown; result_ref_id: null; result_row_version: unknown; result_event_id: unknown; error_code: string }
);
type ReceiptSuccess = Omit<IncidentCommandSuccess, 'ok' | 'replayed'>;
// Resource kind and Action are checked independently by the existing authority/state guards.
type ResourceRow = { id: string; row_version: string; status: string; primary_ticket_id?: string | null; confirmed_scope?: Incident['confirmed_scope']; expires_epoch_ms?: string; source_decision_id?: string; source_result_hash?: string; service_family: string; symptom_family: string; clinical_severity_candidate?: string };
interface Authority { row: ResourceRow; principal: WorkbenchPrincipal | null; kind: 'candidate' | 'incident' }
interface BusinessContext extends Authority { command: NormalizedIncidentCommand; receipt: P2012CommandReceipt; candidate?: CandidateReview; incident?: Incident }
type Options = { pool: PostgresPool; enabled?: boolean; query?: P2012IncidentQuery; notifications?: Pick<P2012NotificationPolicy, 'project'> | null; realtime?: Pick<P2012RealtimeProjector, 'append' | 'wakeup'> | null; allowDispatcherCampus?: boolean; maintenanceEnabled?: boolean; internalNotesEnabled?: boolean;publicProgressEnabled?:boolean;ownerTransferEnabled?:boolean;publicProgressNotifications?:ReturnType<typeof createPublicProgressNotifications> };
export type P2012IncidentCommandService = ReturnType<typeof createP2012IncidentCommandService>;
import { randomUUID } from 'node:crypto';
import { createP2012IncidentQuery,broad } from './p2-012-incident-query.mjs';
import { normalizeCommand,guard,hash,frozen,fail,transaction,ERROR_CODES,allowedIncidentScopes } from './p2-012-domain-contracts.mjs';
import {createPublicProgressNotifications} from './p2-012-public-progress-notifications.mjs';
import {readCandidateMaterial} from './p2-012-candidate-material.mjs';
import { commandStorage, isCommandStorageFailure } from './p2-016-ticket-command-ledger.mjs';

export function createP2012IncidentCommandService({pool,enabled=false,allowDispatcherCampus=false,internalNotesEnabled=false,publicProgressEnabled=false,ownerTransferEnabled=false,query=createP2012IncidentQuery({pool,enabled,allowDispatcherCampus,internalNotesEnabled,publicProgressEnabled,ownerTransferEnabled}),
  notifications=null,realtime=null,maintenanceEnabled=false,publicProgressNotifications=createPublicProgressNotifications()}: Options){
  async function authorize(tx: PostgresTransaction,authContext: unknown,c: NormalizedIncidentCommand,system: boolean): Promise<Authority>{
    const kind=c.candidate_review_id?'candidate':'incident';
    if(system){if(c.action!=='EXPIRE_CANDIDATE'||!maintenanceEnabled)fail('FORBIDDEN',403);
      const q=await tx.query<CandidateReview>('SELECT * FROM incident.candidate_review WHERE id=$1::uuid',[c.candidate_review_id]);if(q.rowCount!==1)fail('NOT_FOUND',404);
      return {row:(q.rows[0] as CandidateReview),principal:null,kind};}
    if(c.action==='EXPIRE_CANDIDATE')fail('FORBIDDEN',403);
    const ctx=c.action==='TRANSFER_OWNER'?await query.ownerTransferResource({authContext,id:c.incident_id,tx}):c.action==='PUBLISH_PUBLIC_PROGRESS'?await query.publicProgressResource({authContext,id:c.incident_id,tx}):c.action==='ADD_INTERNAL_NOTE'?await query.internalNoteResource({authContext,id:c.incident_id,tx}):await query.resource({authContext,id:((c.candidate_review_id??c.incident_id) as string),kind,tx});const p=ctx.principal;
    if(!broad(p)&&c.action!=='MARK_REPORTER_RECOVERED')fail('FORBIDDEN',403);
    if(['CORRECT_SCOPE','CLOSE_INCIDENT','PAUSE_SUBSCRIPTION','RESUME_SUBSCRIPTION'].includes(c.action)&&!p.roles.includes('ADMIN'))fail('FORBIDDEN',403);
    if(c.confirmed_scope!==undefined&&!allowedIncidentScopes(p.roles,allowDispatcherCampus).includes(c.confirmed_scope))fail('FORBIDDEN',403);
    if(c.incident_report_id){
      const r=await tx.query(`SELECT r.ticket_id,t.assignee_id FROM incident.incident_report r LEFT JOIN pilot_ticket.ticket t ON t.id=r.ticket_id
        WHERE r.id=$1::uuid AND r.incident_id=$2::uuid`,[c.incident_report_id,c.incident_id]);
      if(r.rowCount!==1||(!broad(p)&&(!p.roles.includes('HANDLER')||(r.rows[0] as Record<string, unknown>).assignee_id!==(p as WorkbenchPrincipal).principal_id)))fail('FORBIDDEN',403);
    }
    if(c.subscription_id&&(await tx.query('SELECT 1 FROM incident.reporter_subscription WHERE id=$1::uuid AND incident_id=$2::uuid',[c.subscription_id,c.incident_id])).rowCount!==1)fail('NOT_FOUND',404);
    for(const id of c.selected_report_refs??(c.source_decision_id?[c.source_decision_id]:[]))await query.source({tx,principal:p,id});
    return {...ctx,kind};
  }
  async function append(tx: PostgresTransaction,ctx: BusinessContext,type: string,{oldStatus=null,newStatus=null,oldScope=null,newScope=null,payload={}}: { oldStatus?: string | null; newStatus?: string | null; oldScope?: string | null; newScope?: string | null; payload?: unknown }={}): Promise<P2012Event>{
    const candidate=type.startsWith('candidate.'),target=candidate?ctx.candidate:ctx.incident;
    const ordinal=await tx.query(`UPDATE incident.${candidate?'candidate_review':'incident'} SET event_ordinal=event_ordinal+1 WHERE id=$1::uuid RETURNING event_ordinal`,[(target as CandidateReview | Incident).id]);
    const n=(ordinal.rows[0] as Record<string, unknown>).event_ordinal,id=randomUUID();
    const r=await tx.query<P2012Event>(`INSERT INTO incident.incident_event(id,event_key,incident_id,candidate_review_id,event_ordinal,event_type,actor_kind,
      actor_principal_id,old_status,new_status,old_scope,new_scope,source_command_id,safe_payload,payload_hash)
      VALUES($1::uuid,$2,$3::uuid,$4::uuid,$5,$6,$7,$8::uuid,$9,$10,$11,$12,$13::uuid,$14::jsonb,$15) RETURNING *`,
      [id,'incident_event_v1_'+hash({receipt:ctx.receipt.id,type,ordinal:String(n)}),candidate?null:(target as CandidateReview | Incident).id,candidate?(target as CandidateReview | Incident).id:null,n,type,
        ctx.principal?'HUMAN':'SYSTEM',ctx.principal?.principal_id??null,oldStatus,newStatus,oldScope,newScope,ctx.receipt.id,JSON.stringify(payload),hash(payload)]);
    // Private responsibility history has no SSE or external notification projection.
    const event=(r.rows[0] as P2012Event);if(realtime&&type!=='incident.owner.transferred')await realtime.append({transaction:tx,event,incident:ctx.incident,candidate:ctx.candidate});return event;
  }
  async function linkedSubscription(tx: PostgresTransaction,ctx: BusinessContext,report: IncidentReport){
    const old=((await tx.query<ReporterSubscription>('SELECT * FROM incident.reporter_subscription WHERE incident_id=$1::uuid AND reporter_identity_hash=$2 FOR UPDATE',[(ctx.incident as Incident).id,report.reporter_identity_hash])).rows[0] as ReporterSubscription);
    if(old&&old.status!=='ENDED'){
      if(old.status==='PENDING_DESTINATION'&&report.direct_channel_leg_id){
        await tx.query("UPDATE incident.reporter_subscription SET status='ACTIVE',direct_channel_leg_id=$2::uuid,row_version=row_version+1,updated_at=platform.local_now() WHERE id=$1::uuid",[old.id,report.direct_channel_leg_id]);
        await append(tx,ctx,'incident.subscription.activated',{payload:{subscription_id:old.id,status:'ACTIVE'}});
      }
      return;
    }
    const status=report.direct_channel_leg_id?'ACTIVE':'PENDING_DESTINATION';
    const result=old?await tx.query(`UPDATE incident.reporter_subscription SET representative_report_id=$2::uuid,direct_channel_leg_id=$3::uuid,
      status=$4,impact_state=$5,ended_at=NULL,row_version=row_version+1,updated_at=platform.local_now() WHERE id=$1::uuid RETURNING id`,[old.id,report.id,report.direct_channel_leg_id,status,report.impact_state]):
      await tx.query(`INSERT INTO incident.reporter_subscription(incident_id,reporter_identity_hash,representative_report_id,direct_channel_leg_id,status)
        VALUES($1::uuid,$2,$3::uuid,$4::uuid,$5) RETURNING id`,[(ctx.incident as Incident).id,report.reporter_identity_hash,report.id,report.direct_channel_leg_id,status]);
    await append(tx,ctx,old&&status==='ACTIVE'?'incident.subscription.activated':'incident.subscription.created',{payload:{subscription_id:(result.rows[0] as Record<string, unknown>).id,status}});
  }
  async function link(tx: PostgresTransaction,ctx: BusinessContext,decisionId: string){
    const c=ctx.command,s=await query.source({tx,principal:(ctx.principal as WorkbenchPrincipal),id:decisionId});
    const old=((await tx.query<IncidentReport>('SELECT * FROM incident.incident_report WHERE incident_id=$1::uuid AND source_decision_id=$2::uuid FOR UPDATE',[(ctx.incident as Incident).id,decisionId])).rows[0] as IncidentReport);
    if(old?.link_state==='LINKED')fail('REPORT_ALREADY_LINKED',409);
    if(s.ticket_id&&(await tx.query("SELECT 1 FROM incident.incident_report r JOIN incident.incident i ON i.id=r.incident_id WHERE r.ticket_id=$1::uuid AND r.incident_id<>$2::uuid AND r.link_state='LINKED' AND i.status<>'CLOSED'",[s.ticket_id,(ctx.incident as Incident).id])).rowCount)fail('TICKET_ALREADY_LINKED',409);
    const legs=(await tx.query<{ id: string; leg_type: string; source_intake_id: string; direct_eligible: boolean }>(`SELECT l.id,l.leg_type,l.source_intake_id,
      (j.retention_until_epoch_ms>platform.physical_epoch_ms() AND j.reporter_identity_hash=l.reporter_identity_hash AND i.source_chat_type='single') AS direct_eligible
      FROM intake.channel_leg l JOIN intake.contact_journey j ON j.id=l.journey_id JOIN intake.service_intake i ON i.id=l.source_intake_id
      WHERE l.journey_id=$1::uuid AND l.reporter_identity_hash=$2 ORDER BY l.leg_ordinal`,[s.journey_id,s.reporter_identity_hash])).rows;
    const origin=legs.find(l=>l.source_intake_id===s.origin_intake_id),direct=legs.find(l=>l.direct_eligible&&['DIRECT_GUIDED','DIRECT_ORGANIC'].includes(l.leg_type));
    const r=old?await tx.query<IncidentReport>(`UPDATE incident.incident_report SET link_state='LINKED',linked_by_principal_id=$2::uuid,
      link_reason_code=$3,direct_channel_leg_id=$4::uuid,linked_at=platform.local_now(),row_version=row_version+1,updated_at=platform.local_now()
      WHERE id=$1::uuid RETURNING *`,[old.id,(ctx.principal as WorkbenchPrincipal).principal_id,c.reason_code,direct?.id??null]):
      await tx.query<IncidentReport>(`INSERT INTO incident.incident_report(candidate_review_id,incident_id,source_decision_id,journey_id,service_intake_id,ticket_id,
        reporter_identity_hash,origin_channel_leg_id,direct_channel_leg_id,link_state,link_reason_code,linked_by_principal_id,linked_at)
        VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,$7,$8::uuid,$9::uuid,'LINKED',$10,$11::uuid,platform.local_now()) RETURNING *`,
        [ctx.candidate?.id??null,(ctx.incident as Incident).id,s.id,s.journey_id,s.service_intake_id,s.ticket_id,s.reporter_identity_hash,origin?.id??null,direct?.id??null,c.reason_code,(ctx.principal as WorkbenchPrincipal).principal_id]);
    const report=(r.rows[0] as IncidentReport);await append(tx,ctx,'incident.report.linked',{payload:{report_id:report.id,ticket_id:report.ticket_id,reason_code:c.reason_code}});
    await linkedSubscription(tx,ctx,report);
  }
  async function primary(tx: PostgresTransaction,ctx: BusinessContext,id: string | null){
    if(id&&(await tx.query("SELECT 1 FROM incident.incident_report WHERE incident_id=$1::uuid AND ticket_id=$2::uuid AND link_state='LINKED' LIMIT 1",[(ctx.incident as Incident).id,id])).rowCount!==1)fail('PRIMARY_NOT_LINKED',409);
    await tx.query('UPDATE incident.incident SET primary_ticket_id=$2::uuid WHERE id=$1::uuid',[(ctx.incident as Incident).id,id]);
    await append(tx,ctx,'incident.primary_ticket_changed',{payload:{ticket_id:id}});
  }
  async function run(tx: PostgresTransaction,ctx: BusinessContext): Promise<ReceiptSuccess>{
    const c=ctx.command,p=ctx.principal;
    const r=await tx.query<ResourceRow>(`SELECT * FROM incident.${ctx.kind==='candidate'?'candidate_review':'incident'} WHERE id=$1::uuid FOR UPDATE`,[ctx.row.id]);
    const row=(r.rows[0] as ResourceRow);if(String(row.row_version)!==c.expected_row_version)fail('VERSION_CONFLICT',409);
    if(ctx.kind==='candidate')ctx.candidate=row as CandidateReview;else ctx.incident=row as Incident;
    if(ctx.kind==='candidate'){
      const target=(({START_REVIEW:'UNDER_REVIEW',REJECT_CANDIDATE:'REJECTED',EXPIRE_CANDIDATE:'EXPIRED',CONFIRM_INCIDENT:'CONFIRMED'} as Partial<Record<NormalizedIncidentCommand['action'], string>>)[c.action] as string);
      const allowed=c.action==='CONFIRM_INCIDENT'?['UNDER_REVIEW']:c.action==='REJECT_CANDIDATE'?['CANDIDATE','UNDER_REVIEW']:['CANDIDATE'];
      if(!allowed.includes(row.status))fail('STATE_CONFLICT',409);
      const expired=((await tx.query('SELECT $1::bigint<=platform.physical_epoch_ms() AS expired',[row.expires_epoch_ms])).rows[0] as Record<string, unknown>).expired;
      if(c.action==='EXPIRE_CANDIDATE'?!expired:expired&&c.action!=='REJECT_CANDIDATE')fail('EXPIRY_CONFLICT',409);
      if(c.action==='CONFIRM_INCIDENT'){
        const d=((await tx.query<{ result_hash: string; safe_result: { incident_report_decision_ids?: string[] } }>('SELECT result_hash,safe_result FROM intake.deterministic_decision WHERE id=$1::uuid',[row.source_decision_id])).rows[0] as { result_hash: string; safe_result: { incident_report_decision_ids?: string[]; }; });
        if(d.result_hash!==row.source_result_hash)fail('SOURCE_CONFLICT',409);
        const allowedRefs=d.safe_result.incident_report_decision_ids??[(row.source_decision_id as string)];
        if(c.selected_report_refs.some(id=>!allowedRefs.includes(id)))fail('SOURCE_CONFLICT',409);
        const material=await readCandidateMaterial(tx,[...new Set([...allowedRefs,row.source_decision_id as string])],{lock:true});
        if(material.items.some(item=>item.status!=='CURRENT')||(c.expected_material_basis!==undefined&&c.expected_material_basis!==material.basis))fail('SOURCE_CONFLICT',409);
        const owner=await tx.query(`SELECT p.id FROM pilot_ticket.pilot_principal p WHERE p.id=$1::uuid AND p.is_active
          AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role IN ('HANDLER','DISPATCHER','ADMIN'))
          AND ($2::text IS NULL OR EXISTS(SELECT 1 FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.resolver_team team ON team.team_id=m.team_id AND team.is_active WHERE m.principal_id=p.id AND m.team_id=$2))
          FOR SHARE OF p`,[c.owner_principal_id,c.owner_team_id??null]);
        if(owner.rowCount!==1)fail('OWNER_INVALID',409);
        if(c.owner_team_id){
          const membership=await tx.query(`SELECT m.principal_id FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.resolver_team team ON team.team_id=m.team_id
            WHERE m.principal_id=$1::uuid AND m.team_id=$2 AND team.is_active FOR SHARE OF m,team`,[c.owner_principal_id,c.owner_team_id]);
          if(membership.rowCount!==1)fail('OWNER_INVALID',409);
        }
        const id=randomUUID();ctx.incident=((await tx.query<Incident>(`WITH clock AS (SELECT platform.physical_epoch_ms()+2592000000 AS expiry)
          INSERT INTO incident.incident(id,incident_no,status,confirmed_scope,service_family,symptom_family,severity,safe_title,safe_public_summary_code,
            owner_principal_id,owner_team_id,retention_until,retention_until_epoch_ms)
          SELECT $1::uuid,$2,$3,$4,$5,$6,$7,'公共信息系统故障','PUBLIC_IT_INCIDENT',$8::uuid,$9,platform.local_from_epoch_ms(expiry),expiry FROM clock RETURNING *`,
          [id,'INC-'+id.replaceAll('-','').toUpperCase(),'CONFIRMED_'+c.confirmed_scope,c.confirmed_scope,row.service_family,row.symptom_family,row.clinical_severity_candidate,c.owner_principal_id,c.owner_team_id??null])).rows[0] as Incident);
        for(const ref of c.selected_report_refs)await link(tx,ctx,ref);
        if(c.primary_ticket_id)await primary(tx,ctx,c.primary_ticket_id);
      }
      const updated=await tx.query(`UPDATE incident.candidate_review SET status=$2,row_version=row_version+1,
        opened_by_principal_id=CASE WHEN $2='UNDER_REVIEW' THEN $3::uuid ELSE opened_by_principal_id END,
        opened_at=CASE WHEN $2='UNDER_REVIEW' THEN platform.local_now() ELSE opened_at END,
        confirmed_incident_id=$4::uuid,updated_at=platform.local_now() WHERE id=$1::uuid RETURNING row_version`,[row.id,target,p?.principal_id??null,ctx.incident?.id??null]);
      ctx.candidate={...row,row_version:(updated.rows[0] as Record<string, unknown>).row_version} as CandidateReview;
      let event=await append(tx,ctx,(({START_REVIEW:'candidate.review_started',REJECT_CANDIDATE:'candidate.rejected',EXPIRE_CANDIDATE:'candidate.expired',CONFIRM_INCIDENT:'candidate.confirmed'} as Partial<Record<NormalizedIncidentCommand['action'], string>>)[c.action] as string),{oldStatus:row.status,newStatus:target,payload:{reason_code:c.reason_code}});
      if(c.action==='CONFIRM_INCIDENT'){
        event=await append(tx,ctx,'incident.confirmed',{newStatus:(ctx.incident as Incident).status,newScope:(ctx.incident as Incident).confirmed_scope,payload:{confirmed_scope:(ctx.incident as Incident).confirmed_scope}});
        await notifications?.project({transaction:tx,incident:(ctx.incident as Incident),event});
      }
      return {result_ref_type:ctx.incident?'INCIDENT':'CANDIDATE',result_ref_id:ctx.incident?.id??row.id,result_row_version:String(ctx.incident?.row_version??(updated.rows[0] as Record<string, unknown>).row_version),result_event_id:(event as P2012Event).id};
    }
    if(row.status==='CLOSED')fail('STATE_CONFLICT',409);
    ctx.incident=((await tx.query<Incident>('UPDATE incident.incident SET row_version=row_version+1,updated_at=platform.local_now() WHERE id=$1::uuid RETURNING *',[row.id])).rows[0] as Incident);
    let event: P2012Event | { id: string } | undefined;
    if(c.action==='TRANSFER_OWNER'){
      const target=await tx.query<{id:string}>('SELECT id::text FROM pilot_ticket.pilot_principal WHERE id=$1::uuid AND is_active FOR SHARE',[c.owner_principal_id]);
      const roles=await tx.query<{role:string}>('SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR SHARE',[c.owner_principal_id]);
      await tx.query('SELECT team_id FROM pilot_ticket.pilot_team_member WHERE principal_id=$1::uuid FOR SHARE',[c.owner_principal_id]);
      if(target.rowCount!==1||!roles.rows.some(r=>['ADMIN','DISPATCHER','HANDLER'].includes(r.role)))fail('OWNER_INVALID',409);
      if(c.owner_team_id!==null){const team=await tx.query(`SELECT m.team_id FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.resolver_team team ON team.team_id=m.team_id WHERE m.principal_id=$1::uuid AND m.team_id=$2 AND team.is_active FOR SHARE OF m,team`,[c.owner_principal_id,c.owner_team_id]);if(team.rowCount!==1)fail('OWNER_INVALID',409);}
      // Keep the existing linked Ticket READ relationship stable until commit.
      await tx.query(`SELECT t.id FROM incident.incident_report r JOIN pilot_ticket.ticket t ON t.id=r.ticket_id WHERE r.incident_id=$1::uuid AND r.link_state='LINKED' FOR SHARE OF r,t`,[row.id]);
      try{await query.resource({authContext:{principal_id:c.owner_principal_id},id:row.id,kind:'incident',tx});}catch(error){if(error instanceof Error&&'code' in error&&['P2_012_NOT_FOUND','P2_012_FORBIDDEN'].includes(String(error.code)))fail('OWNER_INVALID',409);throw error;}
      // Parent/target/team locks can wait. The caller authority rows were locked
      // after the receipt FK wait; recheck the current locked Incident purpose.
      ctx.principal=(await query.ownerTransferResource({authContext:{principal_id:p?.principal_id},id:row.id,tx})).principal;
      const previous={owner_principal_id:(row as Incident).owner_principal_id,owner_team_id:(row as Incident).owner_team_id};
      const next={owner_principal_id:c.owner_principal_id,owner_team_id:c.owner_team_id};
      ctx.incident=((await tx.query<Incident>('UPDATE incident.incident SET owner_principal_id=$2::uuid,owner_team_id=$3 WHERE id=$1::uuid RETURNING *',[row.id,c.owner_principal_id,c.owner_team_id])).rows[0] as Incident);
      event=await append(tx,ctx,'incident.owner.transferred',{payload:{reason_code:c.reason_code,owner_transfer:{previous,next}}});
    }else if(c.action==='PUBLISH_PUBLIC_PROGRESS'){
      const id=randomUUID(),ordinal=(await tx.query<{event_ordinal:string}>('UPDATE incident.incident SET event_ordinal=event_ordinal+1 WHERE id=$1::uuid RETURNING event_ordinal',[row.id])).rows[0]?.event_ordinal;
      if(!ordinal)fail('COMMAND_FAILED',503);
      await tx.query(`INSERT INTO incident.incident_event(id,event_key,incident_id,event_ordinal,event_type,actor_kind,actor_principal_id,source_command_id,safe_payload,payload_hash,public_progress_summary,public_progress_incident_version)
        VALUES($1::uuid,$2,$3::uuid,$4,'incident.public_progress_published','HUMAN',$5::uuid,$6::uuid,'{}'::jsonb,$7,$8,$9)`,[id,'incident_event_v1_'+hash({receipt:ctx.receipt.id,type:'incident.public_progress_published',ordinal}),row.id,ordinal,p?.principal_id,ctx.receipt.id,hash({}),c.summary,ctx.incident.row_version]);
      await publicProgressNotifications({transaction:tx,incident:ctx.incident,eventId:id,summary:c.summary});event={id};
    }else if(c.action==='ADD_INTERNAL_NOTE'){
      const id=randomUUID(),ordinal=(await tx.query<{event_ordinal:string}>('UPDATE incident.incident SET event_ordinal=event_ordinal+1 WHERE id=$1::uuid RETURNING event_ordinal',[row.id])).rows[0]?.event_ordinal;
      if(!ordinal)fail('COMMAND_FAILED',503);
      await tx.query(`INSERT INTO incident.incident_event(id,event_key,incident_id,event_ordinal,event_type,actor_kind,actor_principal_id,source_command_id,safe_payload,payload_hash,internal_note_text,internal_note_incident_version)
        VALUES($1::uuid,$2,$3::uuid,$4,'incident.internal_note_added','HUMAN',$5::uuid,$6::uuid,'{}'::jsonb,$7,$8,$9)`,
        [id,'incident_event_v1_'+hash({receipt:ctx.receipt.id,type:'incident.internal_note_added',ordinal}),row.id,ordinal,p?.principal_id,ctx.receipt.id,hash({}),c.text,ctx.incident.row_version]);
      // Private content has no SSE or notification projection.
      event={id};
    }else if(['START_INVESTIGATING','RESOLVE_INCIDENT','CLOSE_INCIDENT'].includes(c.action)){
      const next=(({START_INVESTIGATING:'INVESTIGATING',RESOLVE_INCIDENT:'RESOLVED',CLOSE_INCIDENT:'CLOSED'} as Partial<Record<NormalizedIncidentCommand['action'], string>>)[c.action] as string);
      if(c.action==='START_INVESTIGATING'?!row.status.startsWith('CONFIRMED_'):c.action==='RESOLVE_INCIDENT'?row.status!=='INVESTIGATING':row.status!=='RESOLVED')fail('STATE_CONFLICT',409);
      const column=({INVESTIGATING:'investigating_at',RESOLVED:'resolved_at',CLOSED:'closed_at'} as Record<string, string>)[(next as string)];
      ctx.incident=((await tx.query<Incident>(`UPDATE incident.incident SET status=$2,${column}=platform.local_now() WHERE id=$1::uuid RETURNING *`,[row.id,next])).rows[0] as Incident);
      event=await append(tx,ctx,(({INVESTIGATING:'incident.investigating',RESOLVED:'incident.resolved',CLOSED:'incident.closed'} as Record<string, string>)[(next as string)] as string),{oldStatus:row.status,newStatus:next,newScope:(row.confirmed_scope as "CAMPUS" | "HOSPITAL_WIDE" | "LOCAL" | "BUILDING"),payload:{confirmed_scope:row.confirmed_scope}});
      await notifications?.project({transaction:tx,incident:(ctx.incident as Incident),event});
    }else if(c.action==='CORRECT_SCOPE'){
      await tx.query("UPDATE incident.incident SET confirmed_scope=$2,status=CASE WHEN status LIKE 'CONFIRMED_%' THEN 'CONFIRMED_'||$2 ELSE status END WHERE id=$1::uuid",[row.id,c.confirmed_scope]);
      event=await append(tx,ctx,'incident.scope.corrected',{oldScope:(row.confirmed_scope as "CAMPUS" | "HOSPITAL_WIDE" | "LOCAL" | "BUILDING"),newScope:c.confirmed_scope,payload:{reason_code:c.reason_code}});
    }else if(c.action==='SET_PRIMARY_TICKET'){await primary(tx,ctx,c.primary_ticket_id??null);
    }else if(c.action==='LINK_REPORT'){
      if(row.status==='RESOLVED')fail('STATE_CONFLICT',409);await link(tx,ctx,(c.source_decision_id as string));
    }else if(['UNLINK_REPORT','MARK_REPORTER_RECOVERED'].includes(c.action)){
      const report=((await tx.query<IncidentReport>('SELECT * FROM incident.incident_report WHERE id=$1::uuid AND incident_id=$2::uuid FOR UPDATE',[c.incident_report_id,row.id])).rows[0] as IncidentReport);
      if(!report||report.link_state!=='LINKED'||String(report.row_version)!==c.expected_report_version)fail('VERSION_CONFLICT',409);
      if(c.action==='UNLINK_REPORT'){
        if(report.ticket_id&&row.primary_ticket_id===report.ticket_id)fail('PRIMARY_STILL_LINKED',409);
        await tx.query("UPDATE incident.incident_report SET link_state='UNLINKED',unlink_reason_code=$2,unlinked_by_principal_id=$3::uuid,unlinked_at=platform.local_now(),row_version=row_version+1,updated_at=platform.local_now() WHERE id=$1::uuid",[report.id,c.reason_code,(p as WorkbenchPrincipal).principal_id]);
        event=await append(tx,ctx,'incident.report.unlinked',{payload:{report_id:report.id,reason_code:c.reason_code}});
        if((await tx.query("SELECT 1 FROM incident.incident_report WHERE incident_id=$1::uuid AND reporter_identity_hash=$2 AND link_state='LINKED' LIMIT 1",[row.id,report.reporter_identity_hash])).rowCount===0){
          const sub=await tx.query("UPDATE incident.reporter_subscription SET status='ENDED',ended_at=platform.local_now(),row_version=row_version+1,updated_at=platform.local_now() WHERE incident_id=$1::uuid AND reporter_identity_hash=$2 RETURNING id",[row.id,report.reporter_identity_hash]);
          if(sub.rowCount)await append(tx,ctx,'incident.subscription.ended',{payload:{subscription_id:(sub.rows[0] as Record<string, unknown>).id}});
        }else{
          await tx.query("UPDATE incident.reporter_subscription s SET representative_report_id=(SELECT r.id FROM incident.incident_report r WHERE r.incident_id=s.incident_id AND r.reporter_identity_hash=s.reporter_identity_hash AND r.link_state='LINKED' ORDER BY r.linked_at,r.id LIMIT 1),row_version=row_version+1,updated_at=platform.local_now() WHERE s.incident_id=$1::uuid AND s.reporter_identity_hash=$2 AND s.representative_report_id=$3::uuid",[row.id,report.reporter_identity_hash,report.id]);
        }
      }else{
        await tx.query("UPDATE incident.incident_report SET impact_state='RECOVERED',recovery_reason_code=$2,recovered_by_principal_id=$3::uuid,recovered_at=platform.local_now(),row_version=row_version+1,updated_at=platform.local_now() WHERE id=$1::uuid",[report.id,c.reason_code,(p as WorkbenchPrincipal).principal_id]);
        await tx.query("UPDATE incident.reporter_subscription SET impact_state='RECOVERED',row_version=row_version+1,updated_at=platform.local_now() WHERE incident_id=$1::uuid AND reporter_identity_hash=$2",[row.id,report.reporter_identity_hash]);
        event=await append(tx,ctx,'incident.report.recovered',{payload:{report_id:report.id}});
      }
    }else if(['PAUSE_SUBSCRIPTION','RESUME_SUBSCRIPTION'].includes(c.action)){
      const sub=((await tx.query<ReporterSubscription>('SELECT * FROM incident.reporter_subscription WHERE id=$1::uuid AND incident_id=$2::uuid FOR UPDATE',[c.subscription_id,row.id])).rows[0] as ReporterSubscription);
      if(!sub||sub.status==='ENDED'||String(sub.row_version)!==c.expected_subscription_version)fail('VERSION_CONFLICT',409);
      const direct=c.direct_channel_leg_id??sub.direct_channel_leg_id;let status='PAUSED';
      if(c.action==='RESUME_SUBSCRIPTION'){
        if(!direct||(await tx.query(`SELECT 1 FROM intake.channel_leg l JOIN intake.service_intake i ON i.id=l.source_intake_id
          JOIN intake.contact_journey j ON j.id=l.journey_id AND j.reporter_identity_hash=l.reporter_identity_hash
          WHERE j.retention_until_epoch_ms>platform.physical_epoch_ms() AND l.id=$1::uuid AND l.reporter_identity_hash=$2 AND l.leg_type IN ('DIRECT_GUIDED','DIRECT_ORGANIC') AND i.source_chat_type='single'`,[direct,sub.reporter_identity_hash])).rowCount!==1)fail('DIRECT_DESTINATION_REQUIRED',409);
        status='ACTIVE';
      }
      await tx.query('UPDATE incident.reporter_subscription SET status=$2,direct_channel_leg_id=$3::uuid,row_version=row_version+1,updated_at=platform.local_now() WHERE id=$1::uuid',[sub.id,status,direct]);
      event=await append(tx,ctx,status==='ACTIVE'?'incident.subscription.activated':'incident.subscription.paused',{payload:{subscription_id:sub.id,status}});
    }else fail();
    event??=((await tx.query<{ id: string }>('SELECT id FROM incident.incident_event WHERE source_command_id=$1::uuid AND incident_id=$2::uuid ORDER BY event_ordinal DESC LIMIT 1',[ctx.receipt.id,row.id])).rows[0] as { id: string; });
    return {result_ref_type:'INCIDENT',result_ref_id:row.id,result_row_version:String((ctx.incident as Incident).row_version),result_event_id:(event as P2012Event | { id: string; }).id};
  }
  async function perform({authContext,command:input}: { authContext?: unknown; command: unknown },system=false): Promise<IncidentCommandResult>{
    guard(enabled);const c=normalizeCommand(input);if(c.action==='TRANSFER_OWNER')guard(ownerTransferEnabled);if(c.action==='ADD_INTERNAL_NOTE')guard(internalNotesEnabled);if(c.action==='PUBLISH_PUBLIC_PROGRESS')guard(publicProgressEnabled);
    const result=await commandStorage(()=>transaction<IncidentCommandResult>(pool,async tx=>{
      // Consistent global lock order with the existing single durable SSE stream.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('P2_003_REALTIME_STREAM:CONVERSATION_WORKBENCH',0))");
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('P2_012_COMMAND',0))");
      const ctx=await authorize(tx,authContext,c,system),scope='P2_012:'+(ctx.principal?.principal_id??'SYSTEM'),digest=hash(c);
      await tx.query(`INSERT INTO incident.command_receipt(command_scope,client_command_id,command_hash,command_type,candidate_review_id,incident_id,incident_report_id,actor_principal_id,expected_row_version)
        VALUES($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid,$9) ON CONFLICT(command_scope,client_command_id) DO NOTHING`,
        [scope,c.client_command_id,digest,c.action,c.candidate_review_id??null,c.incident_id??null,c.incident_report_id??null,ctx.principal?.principal_id??null,c.expected_row_version]);
      const receipt=((await tx.query<P2012CommandReceipt>('SELECT * FROM incident.command_receipt WHERE command_scope=$1 AND client_command_id=$2::uuid FOR UPDATE',[scope,c.client_command_id])).rows[0] as P2012CommandReceipt);
      if(['TRANSFER_OWNER','ADD_INTERNAL_NOTE','PUBLISH_PUBLIC_PROGRESS'].includes(c.action)){
        // The INSERT's Incident FK and receipt lock can wait after initial auth.
        // Stabilize caller active/roles before exposing an outcome or doing work.
        const actor=ctx.principal?.principal_id;if(!actor)fail('FORBIDDEN',403);
        await tx.query('SELECT id FROM pilot_ticket.pilot_principal WHERE id=$1::uuid FOR SHARE',[actor]);
        await tx.query('SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR SHARE',[actor]);
        ctx.principal=(await authorize(tx,authContext,c,system)).principal;
      }
      if(receipt.command_hash!==digest)fail('COMMAND_CONFLICT',409);
      const receiptResult=(r: Extract<P2012CommandReceipt, { state: 'COMMITTED' }>): Omit<IncidentCommandSuccess, 'replayed'>=>({ok:true,result_ref_type:r.result_ref_type,result_ref_id:r.result_ref_id,result_row_version:String(r.result_row_version),result_event_id:r.result_event_id});
      if(receipt.state==='COMMITTED')return frozen({...receiptResult(receipt),replayed:true});
      if(receipt.state==='FAILED')return frozen({ok:false,error:{code:receipt.error_code,retryable:false},replayed:true});
      await tx.query('SAVEPOINT p2012_business');
      try{
        const value=await run(tx,{...ctx,command:c,receipt});
        await tx.query(`UPDATE incident.command_receipt SET state='COMMITTED',result_ref_type=$2,result_ref_id=$3::uuid,result_row_version=$4,
          result_event_id=$5::uuid,updated_at=platform.local_now(),completed_at=platform.local_now() WHERE id=$1::uuid`,[receipt.id,value.result_ref_type,value.result_ref_id,value.result_row_version,value.result_event_id]);
        await tx.query('RELEASE SAVEPOINT p2012_business');return frozen({ok:true,...value,replayed:false});
      }catch(e){
        if(isCommandStorageFailure(e))throw e;
        await tx.query('ROLLBACK TO SAVEPOINT p2012_business');
        const stable=ERROR_CODES.includes(((e as { code?: string }).code as string))?(e as { code: string }).code:'P2_012_COMMAND_FAILED';
        await tx.query("UPDATE incident.command_receipt SET state='FAILED',error_code=$2,retryable=false,updated_at=platform.local_now(),completed_at=platform.local_now() WHERE id=$1::uuid",[receipt.id,stable]);
        return frozen({ok:false,error:{code:stable,retryable:false},replayed:false});
      }
    }));
    try{await realtime?.wakeup?.();}catch{/* durable facts have already committed */}return result;
  }
  return Object.freeze({perform:(input: { authContext: unknown; command: IncidentCommand })=>perform(input),expireCandidate:(command: Extract<IncidentCommand, { action: 'EXPIRE_CANDIDATE' }>)=>perform({command},true)});
}
