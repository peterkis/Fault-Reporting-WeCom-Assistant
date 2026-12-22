import type { PostgresTransaction } from './platform/postgres-pool.mjs';
import type { LedgerFailure } from './p2-016-ticket-command-ledger.mjs';
import type { WorkbenchPrincipal, WorkbenchAuthorizationAdapter } from './p2-006-workbench-authorization.mjs';
import type { TicketStatus, TicketPriority, TicketRequestType } from './p1-005-pilot-ticket-core.mjs';
import type { StaffDirectoryStore, StoredDirectoryMember } from './p2-007-staff-directory-store.mjs';
export interface P2016TicketRow { id: string; ticket_no: string; request_type: TicketRequestType; status: TicketStatus; priority: TicketPriority; resolver_team_id: string; assignee_id: string | null; version: number; created_at: string; updated_at: string; intake_id: string }
export interface TicketQueryInput { authContext: unknown; ticketId: unknown; transaction?: PostgresTransaction; lock?: boolean }
interface QueryOptions { workbenchAssignmentHistoryEnabled?:boolean; ticketRoundNotificationsEnabled?:boolean;ticketReopenRoundsEnabled?:boolean;pool: PostgresTransaction; enabled?: boolean; authorization?: Pick<WorkbenchAuthorizationAdapter, 'resolvePrincipal'>; directoryStore?: Pick<StaffDirectoryStore, 'findByReporterHash'> | null; directorySourceScope?: string; ticketSelfHandlingEnabled?:boolean;ticketConversationSelfHandlingEnabled?:boolean;ticketStaffCompletionEnabled?:boolean;ticketAssignmentEnabled?:boolean;ticketTakeoverEnabled?:boolean;ticketTakeoverCompletionEnabled?:boolean;ticketWaitingActionsEnabled?:boolean;ticketReturnToDispatchEnabled?:boolean;ticketUnassignEnabled?:boolean }
// JSON projection values remain unknown until the existing visible-field guards narrow them.
interface ProfileObservation { source?: string; version?: unknown; contact?: { name?: unknown; userid?: unknown; mobile?: unknown; telephone?: unknown } | null; memberships?: { name?: unknown; department_ref?: unknown; role?: string }[]; sex?: unknown; fetched_at?: unknown }
export type P2016TicketQuery = ReturnType<typeof createP2016TicketQuery>;
interface QueryOptions {workbenchReporterProfilesEnabled?:boolean;currentSessionPredicate?:CurrentSessionPredicate|undefined}
import {readBeforeTransient} from './platform/transient-storage-failure.mjs';
import {assertCommandSession,type CurrentSessionPredicate} from './workbench-command-session.mjs';
import {readTicketReporterProfiles} from './ticket-reporter-profiles.mjs';

import {assignmentHistoryPage} from './workbench-assignment-history.mjs';
import { createPilotWorkbenchAuthorizationAdapter } from './p2-006-workbench-authorization.mjs';
import { EXTERNAL_TICKET_STATUS } from './p1-005-pilot-ticket-core.mjs';
import { getTicketActionTransitions } from './p1-006-ticket-state-actions.mjs';
import { failP2016,guardP2016,uuidP2016,codeP2016,limitP2016,localP2016,cursorP2016,cursorTimestampP2016,cursorOrdinalP2016,decodeCursorP2016,publicP2016 } from './p2-016-domain-contracts.mjs';

import {staffCompletionEligibility} from './workbench-ticket-completion.mjs';
import {assignmentActions,assignmentCycle} from './workbench-ticket-assignment.mjs';
import {takeoverAllowedActions} from './workbench-ticket-takeover.mjs';
import {unassignEligible,unassignSchemaReady} from './workbench-ticket-unassign.mjs';
import {returnToDispatchSchemaReady,returnToDispatchEligible} from './workbench-ticket-return-to-dispatch.mjs';
import {reopenedRoundFollowUp,unassignedReopenedRound} from './ticket-reopen-rounds.mjs';
import {selfHandlingEligibility,selfHandlingResponsibilityEligibility,selfHandlingSchemaReady} from './workbench-ticket-self-handling.mjs';

export interface RelatedConversationRow {session_id:string;session_row_version:string;status:string;conversation_principal_id:string|null;conversation_principal_name:string|null;assignment_status:string|null}
const relatedConversationSql=`(s.service_intake_id=$1::uuid OR EXISTS(SELECT 1 FROM intake.channel_leg own
  JOIN intake.channel_leg related ON related.journey_id=own.journey_id
  WHERE own.source_intake_id=$1::uuid AND related.conversation_session_id=s.id
    AND related.source_intake_id=s.service_intake_id AND related.conversation_thread_id=s.thread_id
    AND related.reporter_identity_hash=own.reporter_identity_hash))`;
const relatedFields=`s.id::text AS session_id,s.row_version::text AS session_row_version,s.status,
  a.assigned_principal_id::text AS conversation_principal_id,p.display_name AS conversation_principal_name,a.assignment_status`;

const BROAD: (p: WorkbenchPrincipal) => boolean=p=>p.roles.some(r=>['ADMIN','DISPATCHER'].includes(r));
const HISTORICAL_MEMBERSHIP_ROLES=Object.freeze({
  WECOM_DIRECTORY:Object.freeze(['PRIMARY','SECONDARY','ROTATION']),
  THIRD_PARTY_STAFF_DIRECTORY:Object.freeze(['MEMBER']),
});
const historicalMembershipRole=(source: string,role: string | undefined)=>(HISTORICAL_MEMBERSHIP_ROLES as Readonly<Record<string, readonly string[]>>)[source]?.includes(role as string)?role:'UNKNOWN';
export const ticketFieldsP2016=`t.id::text,t.ticket_no,t.request_type,t.status,t.priority,t.resolver_team_id,
 t.assignee_id::text,t.version,t.created_at,t.updated_at,t.source_intake_id::text AS intake_id`;
export function ticketPredicateP2016(principal: WorkbenchPrincipal,start=1) {
  return {sql:`($${start}::boolean OR t.assignee_id=$${start+1}::uuid OR t.resolver_team_id=ANY($${start+2}::text[]))`,
    values:[BROAD(principal),principal.principal_id,principal.roles.includes('HANDLER')?principal.team_ids:[]]};
}
interface CardReaderSql {broad:string;id:string;teams:string}
export const boundReader:CardReaderSql={broad:'$1::boolean',id:'$2::uuid',teams:'$3::text[]'};
export const liveReader:CardReaderSql={broad:'reader.broad',id:'reader.id',teams:'reader.teams'};
export function ticketReadSql(ticket:string,reader:CardReaderSql):string {
  return `(${reader.broad} OR ${ticket}.assignee_id=${reader.id} OR ${ticket}.resolver_team_id=ANY(${reader.teams}))`;
}
export function ticketReviewReasonSql(ticketId:string,sourceIntakeId:string,nowEpochParam:string,reader:CardReaderSql):string {
  // Probe the review and Journey links independently. ANY avoids duplicate reasons
  // when the same review is reachable through more than one of these paths.
  return `SELECT r.review_reason_code FROM intake.manual_review_item r
   JOIN intake.contact_journey j ON j.id=r.journey_id LEFT JOIN pilot_ticket.ticket jt ON jt.id=j.linked_ticket_id
   WHERE r.status='PENDING' AND r.id=ANY(ARRAY(
       SELECT direct.id FROM intake.manual_review_item direct WHERE direct.status='PENDING'
        AND (direct.linked_ticket_id=${ticketId} OR direct.service_intake_id=${sourceIntakeId})
       UNION ALL SELECT via.id FROM intake.contact_journey journey JOIN intake.manual_review_item via ON via.journey_id=journey.id
        WHERE journey.linked_ticket_id=${ticketId} AND via.status='PENDING'
     ))
     AND j.retention_until_epoch_ms>${nowEpochParam}
     AND ${ticketReadSql('jt',reader)}
   ORDER BY r.created_at,r.id LIMIT 1`;
}

export function currentItemReaderSql(principalId:string):string {
  return `SELECT p.id,array_agg(r.role::text ORDER BY r.role) AS roles,pg_catalog.bool_or(r.role IN ('ADMIN','DISPATCHER')) AS broad,
        CASE WHEN pg_catalog.bool_or(r.role='HANDLER') THEN ARRAY(SELECT m.team_id FROM pilot_ticket.pilot_team_member m WHERE m.principal_id=p.id)
          ELSE ARRAY[]::text[] END AS teams
      FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id
      WHERE p.id=${principalId} AND p.is_active AND r.role IN ('ADMIN','DISPATCHER','HANDLER') GROUP BY p.id`;
}

// Fixed card templates bind broad, principal ID and handler teams in slots 1–3.
// Replace these with one statement-local reader; the caller binds only the ID.
export function withCurrentCardReader(sql:string):string {
  const fields=['(SELECT broad FROM card_reader)','(SELECT id FROM card_reader)','(SELECT teams FROM card_reader)'];
  const body=sql.replace(/\$(\d+)/gu,(_token,digits:string)=>fields[Number(digits)-1]??'$'+(Number(digits)-2));
  const reader=`WITH card_reader AS MATERIALIZED (${currentItemReaderSql('$1::uuid')})`;
  return body.startsWith('WITH ')?reader+', '+body.slice(5):reader+' '+body;
}

export function canonicalReviewTicketSql(reviewId:string,ticketRead:string):string {
  return `SELECT t.id::text FROM pilot_ticket.ticket t
      JOIN intake.manual_review_item r ON r.id=${reviewId} JOIN intake.contact_journey j ON j.id=r.journey_id
      WHERE (t.source_intake_id=r.service_intake_id OR t.id=r.linked_ticket_id OR t.id=j.linked_ticket_id)
        AND ${ticketRead} ORDER BY CASE WHEN t.id=j.linked_ticket_id THEN 0 ELSE 1 END,t.id LIMIT 1`;
}

export function canonicalPendingReviewSql(intakeId:string,ticketRead:string,nowEpoch:string,nowLocal:string):string {
  return `SELECT r.id::text FROM intake.manual_review_item r
      JOIN intake.contact_journey j ON j.id=r.journey_id LEFT JOIN pilot_ticket.ticket t ON t.id=j.linked_ticket_id
      JOIN intake.service_intake i ON i.id=r.service_intake_id WHERE r.service_intake_id=${intakeId} AND r.status='PENDING'
        AND ${ticketRead} AND i.retention_until>${nowLocal} AND j.retention_until_epoch_ms>${nowEpoch}
        AND NOT EXISTS (SELECT 1 FROM pilot_ticket.ticket actual
          WHERE actual.source_intake_id=r.service_intake_id OR actual.id=r.linked_ticket_id OR actual.id=j.linked_ticket_id)
        AND NOT EXISTS (SELECT 1 FROM intake.manual_review_item earlier WHERE earlier.service_intake_id=r.service_intake_id AND earlier.status='PENDING'
          AND (earlier.created_at,earlier.id)<(r.created_at,r.id))
      ORDER BY r.created_at,r.id LIMIT 1`;
}

export function currentReviewRouteSql(reviewId:string,principalId:string,nowEpoch:string,nowLocal:string):string {
  const ticketRead=ticketReadSql('t',liveReader);
  return `SELECT CASE WHEN ticket.id IS NOT NULL THEN 'ticket' WHEN pending.id IS NOT NULL THEN 'review' ELSE 'intake' END AS kind,
      COALESCE(ticket.id,pending.id,requested.service_intake_id::text)::uuid AS id,reader.id AS reader_id,reader.broad,reader.roles,reader.teams
    FROM (${currentItemReaderSql(principalId)}) reader CROSS JOIN intake.manual_review_item requested
    JOIN intake.service_intake original ON original.id=requested.service_intake_id
    JOIN intake.contact_journey origin_journey ON origin_journey.id=requested.journey_id
    LEFT JOIN pilot_ticket.ticket t ON t.id=origin_journey.linked_ticket_id
    LEFT JOIN LATERAL (${canonicalReviewTicketSql('requested.id',ticketRead)}) ticket ON true
    LEFT JOIN LATERAL (${canonicalPendingReviewSql('requested.service_intake_id',ticketRead,nowEpoch,nowLocal)}) pending ON ticket.id IS NULL
    WHERE requested.id=${reviewId} AND ${ticketRead}
      AND original.retention_until>${nowLocal} AND origin_journey.retention_until_epoch_ms>${nowEpoch}`;
}

export const REVIEW_JOURNEY_SCOPE_LIMIT=10_000;
export function readableReviewJourneysSql(ticketPredicate:string):string {
  return `SELECT j.id::text FROM intake.contact_journey j LEFT JOIN pilot_ticket.ticket t ON t.id=j.linked_ticket_id
    WHERE ${ticketPredicate} ORDER BY j.id LIMIT ${REVIEW_JOURNEY_SCOPE_LIMIT+1}`;
}
export async function staffTeamMember(principal:WorkbenchPrincipal,team:string,tx:PostgresTransaction){
  return principal.is_active&&principal.roles.some(role=>['ADMIN','DISPATCHER','HANDLER'].includes(role))&&principal.team_ids.includes(team)
    &&(await tx.query('SELECT 1 FROM pilot_ticket.resolver_team WHERE team_id=$1 AND is_active',[team])).rowCount===1;
}
export function canAssignOriginalTicket(principal:WorkbenchPrincipal,ticket:P2016TicketRow){
  return principal.is_active&&(BROAD(principal)||principal.roles.includes('HANDLER')&&
    (ticket.assignee_id===principal.principal_id||principal.team_ids.includes(ticket.resolver_team_id)));
}

export function ticketActionAllowedP2016(principal: WorkbenchPrincipal | null | undefined,ticket: { resolver_team_id: string; assignee_id: string | null;status?:string },action: string) {
  if(action==='transfer-assignment'&&['RESOLVED','COMPLETED','DISMISSED'].includes(ticket.status??''))return false;
  return ticketActionAuthorizedP2016(principal,ticket,action);
}

export function ticketActionAuthorizedP2016(principal:WorkbenchPrincipal|null|undefined,ticket:Pick<P2016TicketRow,'resolver_team_id'|'assignee_id'>,action:string){
  if(!principal?.is_active)return false;
  if(action==='auto-complete'||action==='complete')return false;
  if(action==='dismiss'||action==='restore')return principal.roles.some(role=>['ADMIN','DISPATCHER'].includes(role))||principal.roles.includes('HANDLER')&&principal.team_ids.includes(ticket.resolver_team_id);
  if(BROAD(principal))return true;
  if(!principal.roles.includes('HANDLER')||!principal.team_ids.includes(ticket.resolver_team_id))return false;
  if(action==='accept')return true;
  if(!['start','request-information','resume','wait-vendor','resolve','reopen','add-note','transfer-assignment'].includes(action))return false;
  return ticket.assignee_id===principal.principal_id;
}
export function ticketViewP2016<T extends P2016TicketRow, E extends object>(row: T,principal: WorkbenchPrincipal,extra: E | Record<string, never> = {}) {
  return publicP2016({...row,...extra,created_at:localP2016(row.created_at),updated_at:localP2016(row.updated_at),
    external_status:EXTERNAL_TICKET_STATUS[row.status],
    allowed_actions:[...getTicketActionTransitions().filter(a=>a.from.includes(row.status)&&ticketActionAllowedP2016(principal,row,a.action)).map(a=>a.action),
      ...(ticketActionAllowedP2016(principal,row,'transfer-assignment')?['transfer-assignment']:[])]});
}
async function webReportForTicket(queryable: PostgresTransaction,ticket: P2016TicketRow) {
  let q;
  try { q=await queryable.query<{ source_provider: string; initial_content: Record<string, unknown> | null; supplement_items: { input_revision: unknown; text: unknown }[] }>(`SELECT i.source_provider,initial.safe_content AS initial_content,
      COALESCE(supplements.items,'[]'::jsonb) AS supplement_items
    FROM intake.service_intake i
    JOIN intake.web_request_binding b ON b.intake_id=i.id
      AND b.revoked_at IS NULL AND b.retention_until>platform.local_now()
    LEFT JOIN LATERAL (SELECT s.safe_content FROM intake.web_submission s
      WHERE s.intake_id=i.id AND s.kind='SUBMIT' AND s.retention_until>platform.local_now() ORDER BY s.input_revision LIMIT 1) initial ON TRUE
    LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('input_revision',s.input_revision::text,
      'text',s.safe_content->>'text') ORDER BY s.input_revision) AS items
      FROM intake.web_submission s WHERE s.intake_id=i.id AND s.kind='SUPPLEMENT' AND s.retention_until>platform.local_now()) supplements ON TRUE
    WHERE i.id=$1::uuid AND i.retention_until>platform.local_now()`,[ticket.intake_id]); }
  catch(error) { if((error as { code?: unknown } | null)?.code==='42P01')return null; throw error; }
  const row=(q.rows[0] as (typeof q.rows)[number]);if(q.rowCount!==1||row.source_provider!=='YIXIAOXIU_WEB')return null;
  const initial=row.initial_content&&typeof row.initial_content==='object'?row.initial_content:{};
  const supplements=Array.isArray(row.supplement_items)?row.supplement_items:[];
  return publicP2016({source_kind:'WEB_REQUEST',description:typeof initial.description==='string'?initial.description:null,
    location:initial.location??null,service_code:initial.service_code??null,impact_scope:initial.impact_scope??null,
    reported_department_text:initial.reported_department_text??null,extension:initial.extension??null,
    supplements:supplements.map(item=>({input_revision:String(item.input_revision),text:typeof item.text==='string'?item.text:null}))});
}
export function createP2016TicketQuery({pool,currentSessionPredicate,enabled=false,workbenchAssignmentHistoryEnabled=false,authorization=createPilotWorkbenchAuthorizationAdapter({pool}),directoryStore=null,directorySourceScope='FORMAL',workbenchReporterProfilesEnabled=false,ticketSelfHandlingEnabled=false,ticketConversationSelfHandlingEnabled=false,ticketStaffCompletionEnabled=false,ticketAssignmentEnabled=false,ticketTakeoverEnabled=false,ticketTakeoverCompletionEnabled=false,ticketWaitingActionsEnabled=false,ticketReturnToDispatchEnabled=false,ticketUnassignEnabled=false,ticketRoundNotificationsEnabled=false,ticketReopenRoundsEnabled=false}: QueryOptions) {
  if(typeof workbenchAssignmentHistoryEnabled!=='boolean')failP2016('FLAG_INVALID',503);
  if(typeof ticketWaitingActionsEnabled!=='boolean')failP2016('FLAG_INVALID',503);
  const conversationAuthorization=createPilotWorkbenchAuthorizationAdapter({pool});
  async function principal(authContext: unknown,queryable: PostgresTransaction=pool) {
    guardP2016(enabled);const p=await authorization.resolvePrincipal(authContext,{queryable});
    if(!p)failP2016('FORBIDDEN',403);return p;
  }
  async function authorizedTicket({authContext,ticketId,transaction=pool,lock=false}: TicketQueryInput) {
    const p=await principal(authContext,transaction);const predicate=ticketPredicateP2016(p,2);
    const q=await transaction.query<P2016TicketRow>(`SELECT ${ticketFieldsP2016} FROM pilot_ticket.ticket t WHERE t.id=$1::uuid AND ${predicate.sql}${lock?' FOR NO KEY UPDATE OF t':''}`,[uuidP2016(ticketId),...predicate.values]);
    if(q.rowCount!==1)failP2016('NOT_FOUND',404);return {principal:p,ticket:(q.rows[0] as (typeof q.rows)[number])};
  }
  function readTicket<T>(input:TicketQueryInput, read:(context:Awaited<ReturnType<typeof authorizedTicket>>)=>Promise<T>){
    const check=()=>authorizedTicket({authContext:input.authContext,ticketId:input.ticketId});
    return readBeforeTransient(check,async()=>read(await authorizedTicket(input)));
  }
  return Object.freeze({
    principal,authorizedTicket,
    // The write itself can transfer the Ticket. Check the current actor against the locked, pre-action Ticket.
    confirmTicketWrite:(authContext:unknown,allowed:(actor:WorkbenchPrincipal,ticket:P2016TicketRow,tx:PostgresTransaction)=>boolean|Promise<boolean>)=>
      async(tx:PostgresTransaction,original:{ticket:P2016TicketRow},outcome:LedgerFailure|{ok:true;replayed:boolean})=>{
        if(outcome.replayed)return;
        // The action's own denial is the terminal result the original actor may acknowledge.
        if(!outcome.ok&&outcome.error.code==='P2_016_FORBIDDEN')return;
        if(!await allowed(await principal(authContext,tx),original.ticket,tx))failP2016('FORBIDDEN',403);
      },
    commandSession:(authContext:unknown)=>(tx:PostgresTransaction,actor:string)=>assertCommandSession(authContext,actor,tx,currentSessionPredicate),
    /** Caller Tx only: independent of the legacy conversation write gates. */
    async isCurrentCommunicator({authContext,ticketId,transaction,lock=false}:TicketQueryInput&{transaction:PostgresTransaction}):Promise<boolean>{
      const {ticket,principal:p}=await authorizedTicket({authContext,ticketId,transaction,lock});
      // Reuse the exact canonical relation; VIEW/can_takeover is never maintenance authority.
      const sessions=await transaction.query<{session_id:string}>(`SELECT s.id::text AS session_id FROM conversation.session s
        JOIN conversation.assignment a ON a.session_id=s.id
        WHERE ${relatedConversationSql} AND s.status<>'ENDED'
          AND a.assignment_status='ASSIGNED' AND a.assigned_principal_id=$2::uuid
        ORDER BY s.id LIMIT 1${lock?' FOR UPDATE OF s':''}`,[ticket.intake_id,p.principal_id]);
      const session=sessions.rows[0];if(!session)return false;
      if(lock){
        // The caller holds stream/Ticket/authority; preserve Session -> assignment order.
        await transaction.query(`SELECT session_id FROM conversation.assignment
          WHERE session_id=$1::uuid FOR UPDATE`,[session.session_id]);
      }
      const access=await conversationAuthorization.getSessionAccess({principal:p,sessionId:session.session_id,queryable:transaction});
      return access?.assigned_to_me===true;
    },
    async assignmentTargets({authContext,ticketId,resolverTeamId=null,targetPrincipalId=null}: {authContext:unknown;ticketId:unknown;resolverTeamId?:unknown;targetPrincipalId?:unknown}) {
      guardP2016(ticketAssignmentEnabled);
      const groupSql=`SELECT rt.team_id,rt.display_name FROM pilot_ticket.resolver_team rt
        WHERE rt.is_active AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_team_member m JOIN pilot_ticket.pilot_principal p ON p.id=m.principal_id
          WHERE m.team_id=rt.team_id AND p.is_active AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role IN ('ADMIN','DISPATCHER','HANDLER')))`;
      const candidatesSql=`SELECT p.id::text AS principal_id,p.display_name
        FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_team_member m ON m.principal_id=p.id
        WHERE m.team_id=$1 AND p.is_active AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role IN ('ADMIN','DISPATCHER','HANDLER'))`;
      async function selection(checkSchema:boolean){
        const {ticket,principal:p}=await authorizedTicket({authContext,ticketId});
        if(checkSchema&&!await selfHandlingSchemaReady(pool))failP2016('ASSIGNMENT_UNAVAILABLE',503);
        if(assignmentActions(p,ticket).length===0)failP2016('FORBIDDEN',403);
        const selected=resolverTeamId===null?null:codeP2016(resolverTeamId);
        const selectedPerson=targetPrincipalId===null?null:uuidP2016(targetPrincipalId);
        if(selectedPerson&&selected===null)failP2016();
        const selectedGroup=selected===null?null:(await pool.query<{team_id:string;display_name:string}>(groupSql+' AND rt.team_id=$1',[selected])).rows[0]??failP2016('FORBIDDEN',403);
        if(selectedPerson&&!(await pool.query(candidatesSql+' AND p.id=$2::uuid',[selected,selectedPerson])).rows[0])failP2016('FORBIDDEN',403);
        return {selected,selectedPerson,selectedGroup};
      }
      return readBeforeTransient(()=>selection(false),async()=>{
        const {selected,selectedPerson,selectedGroup}=await selection(true);
        const groups=await pool.query<{team_id:string;display_name:string}>(groupSql+' ORDER BY rt.team_id LIMIT 100');
        const resolverTeams=selectedGroup&&!groups.rows.some(group=>group.team_id===selectedGroup.team_id)
          ?[...groups.rows.slice(0,99),selectedGroup].sort((a,b)=>a.team_id<b.team_id?-1:a.team_id===b.team_id?0:1):groups.rows;
        const candidates=selected===null?[]:(await pool.query<{principal_id:string;display_name:string}>(selectedPerson
          ?'SELECT principal_id,display_name FROM ('+candidatesSql+' ORDER BY (p.id=$2::uuid) DESC,p.display_name,p.id LIMIT 100) bounded ORDER BY display_name,principal_id'
          :candidatesSql+' ORDER BY p.display_name,p.id LIMIT 100',selectedPerson?[selected,selectedPerson]:[selected])).rows;
        return publicP2016({resolver_teams:resolverTeams,resolver_team_id:selected,items:candidates});
      });
    },
    async list({authContext,state='queued',cursor=null,limit}: { authContext: unknown; state?: string; cursor?: unknown; limit?: unknown }) {
      return readBeforeTransient(() => principal(authContext), async () => {
        const p=await principal(authContext),n=limitP2016(limit),predicate=ticketPredicateP2016(p);
        const aliases: Record<string, TicketStatus>={queued:'QUEUED',accepted:'ACCEPTED',in_progress:'IN_PROGRESS',waiting_requester:'WAITING_REQUESTER',waiting_vendor:'WAITING_VENDOR',resolved:'RESOLVED',completed:'COMPLETED',reopened:'REOPENED',dismissed:'DISMISSED'};
        if(!Object.hasOwn(aliases,state)&&!['unassigned','mine','failed_delivery'].includes(state))failP2016();
        const page=cursor?decodeCursorP2016(cursor,['v','state','at','id']):null;
        if(page&&(page.v!==1||page.state!==state))failP2016('CURSOR_INVALID');
        const at=page?cursorTimestampP2016(page.at):null,id=page?uuidP2016(page.id):null;
        const filter=state==='unassigned'?"t.assignee_id IS NULL AND t.status IN ('NEW','QUEUED','REOPENED')":state==='mine'?'t.assignee_id=$2::uuid':state==='failed_delivery'?
          "EXISTS(SELECT 1 FROM communication.ticket_notification_binding b JOIN communication.delivery d ON d.id=b.delivery_id WHERE b.ticket_id=t.id AND d.status IN ('DEAD_LETTER','RECONCILIATION_REQUIRED'))":'TRUE';
        const q=await pool.query<P2016TicketRow>(`SELECT ${ticketFieldsP2016} FROM pilot_ticket.ticket t WHERE ${predicate.sql}
          AND ${filter} AND ($4::text[] IS NULL OR t.status=ANY($4::text[]))
          AND ($5::timestamp without time zone IS NULL OR (t.updated_at,t.id)<($5::timestamp without time zone,$6::uuid))
          ORDER BY t.updated_at DESC,t.id DESC LIMIT $7`,[...predicate.values,state==='queued'?['NEW','QUEUED']:aliases[state]?[aliases[state]]:null,at,id,n+1]);
        const items=q.rows.slice(0,n).map(r=>ticketViewP2016(r,p)),last=items.at(-1);
        return publicP2016({items,next_cursor:q.rows.length>n?cursorP2016({v:1,state,at:(last as NonNullable<typeof last>).updated_at,id:(last as NonNullable<typeof last>).id}):null});
      });
    },
    async detail(input: TicketQueryInput) {
      return readTicket(input,async({ticket,principal:p})=>{
        const report=await webReportForTicket(pool,ticket);
        const view=ticketViewP2016(ticket,p,report?{web_report:report}:{});
        let result=view;
        if(ticketSelfHandlingEnabled||ticketConversationSelfHandlingEnabled){
          const eligibility=await (ticketSelfHandlingEnabled?selfHandlingEligibility:selfHandlingResponsibilityEligibility)(pool,p,ticket);
          const combined=ticketConversationSelfHandlingEnabled?await selfHandlingResponsibilityEligibility(pool,p,ticket):null;
          result=publicP2016({...result,handling_cycle:eligibility.cycle,allowed_actions:[...result.allowed_actions,...(ticketSelfHandlingEnabled?eligibility.actions:[]),...(combined?.actions.map(a=>a+'-with-conversations')??[])]});
        }
        if(ticketAssignmentEnabled){if(!await selfHandlingSchemaReady(pool))failP2016('ASSIGNMENT_UNAVAILABLE',503);result=publicP2016({...result,handling_cycle:await assignmentCycle(pool,ticket.id),allowed_actions:[...new Set([...result.allowed_actions,...assignmentActions(p,ticket)])]});}
        if(ticketReturnToDispatchEnabled){if(!await returnToDispatchSchemaReady(pool))failP2016('RETURN_TO_DISPATCH_UNAVAILABLE',503);result=publicP2016({...result,handling_cycle:await assignmentCycle(pool,ticket.id),allowed_actions:[...result.allowed_actions,...(await returnToDispatchEligible(pool,p,ticket)?['return-to-dispatch']:[])]});}
        if(ticketTakeoverEnabled){if(!await selfHandlingSchemaReady(pool))failP2016('ASSIGNMENT_UNAVAILABLE',503);result=publicP2016({...result,handling_cycle:await assignmentCycle(pool,ticket.id),allowed_actions:[...new Set([...result.allowed_actions,...await takeoverAllowedActions(pool,p,ticket)])]});}
        if(ticketUnassignEnabled){if(!await unassignSchemaReady(pool))failP2016('UNASSIGN_UNAVAILABLE',503);if(await unassignEligible(pool,p,ticket))result=publicP2016({...result,allowed_actions:[...result.allowed_actions,'unassign']});}
        if(ticketStaffCompletionEnabled||ticketTakeoverCompletionEnabled){const eligibility=await staffCompletionEligibility(pool,p,ticket),cycle=eligibility.cycle;result=publicP2016({...result,handling_cycle:cycle?{id:cycle.id,cycle_no:cycle.cycle_no,first_responsibility_event_id:cycle.first_responsibility_event_id,staff_completion_event_id:cycle.staff_completion_event_id}:null,allowed_actions:[...result.allowed_actions,...(ticketStaffCompletionEnabled&&eligibility.allowed?['complete']:[])]});}
        if(ticket.status==='REOPENED'&&ticket.assignee_id===null&&await unassignedReopenedRound(pool,ticket.id)){
          result=publicP2016({...result,allowed_actions:result.allowed_actions.filter(action=>action!=='start')});
          if(ticketReopenRoundsEnabled){const followUp=await reopenedRoundFollowUp(pool,ticket.id,p.principal_id);if(followUp)result=publicP2016({...result,reopen_follow_up:followUp});}
        }
        return result;
      });
    },
    async reporterContact(input: TicketQueryInput) {
      return readTicket(input,async({ticket})=>{
        const q=await pool.query<{ profile_resolution_status: string; profile_snapshot: ProfileObservation | null; reporter_identity_hash: string | null }>(`SELECT j.profile_resolution_status,j.profile_snapshot,j.reporter_identity_hash FROM intake.channel_leg l
          JOIN intake.contact_journey j ON j.id=l.journey_id
          JOIN intake.service_intake i ON i.id=j.origin_intake_id
          WHERE l.source_intake_id=$1::uuid AND l.reporter_identity_hash=j.reporter_identity_hash
            AND j.retention_until_epoch_ms>platform.physical_epoch_ms()
            AND i.retention_until_epoch_ms>platform.physical_epoch_ms() LIMIT 1`,[ticket.intake_id]);
        const row=q.rows[0],snapshot=row?.profile_snapshot as ProfileObservation;
        const string: (value: unknown) => string | null=value=>typeof value==='string'&&value.length>0&&value.length<=256?value:null;
        const url: (value: unknown) => string | null=value=>typeof value==='string'&&value.length>0&&value.length<=2048&&value.startsWith('https://')?value:null;
        const resolved=row?.profile_resolution_status==='RESOLVED'&&['WECOM_DIRECTORY','THIRD_PARTY_STAFF_DIRECTORY'].includes(snapshot?.source as string)&&string(snapshot.version);
        const historical=!resolved?{status:'DEFERRED',contact:null,departments:[],fetched_at:null}:{status:'RESOLVED',contact:snapshot.contact?{
          name:string(snapshot.contact.name),userid:string(snapshot.contact.userid),
          mobile:string(snapshot.contact.mobile),telephone:string(snapshot.contact.telephone)}:null,
          departments:(Array.isArray(snapshot.memberships)?snapshot.memberships:[]).slice(0,20).map(m=>({
            name:string(m?.name),department_ref:snapshot.source==='THIRD_PARTY_STAFF_DIRECTORY'?null:string(m?.department_ref),role:historicalMembershipRole((snapshot.source as string),m?.role)})),
          ...(snapshot.source==='THIRD_PARTY_STAFF_DIRECTORY'?{sex:string(snapshot.sex)}:{}),fetched_at:string(snapshot.fetched_at)};
        let retained={};
        if(workbenchReporterProfilesEnabled){
          const profile=(await readTicketReporterProfiles(pool,[ticket.id])).get(ticket.id);
          // ADR-0048: only the verified mobile survives the source message window.
          // Never read the expired historical JSON into the application.
          const mobile=!row&&profile&&profile.source_channel!=='MANUAL'?(await pool.query<{mobile:string}>(`
            SELECT j.profile_snapshot#>>'{contact,mobile}' AS mobile
            FROM intake.ticket_reporter_profile p JOIN pilot_ticket.ticket t ON t.id=p.ticket_id AND t.source_intake_id=p.source_intake_id
            JOIN intake.service_intake i ON i.id=t.source_intake_id AND i.source_provider=p.source_provider AND i.source_channel=p.source_channel
            JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.linked_ticket_id=t.id AND j.reporter_identity_hash=p.reporter_identity_hash
            WHERE t.id=$1 AND i.id=$2 AND j.profile_resolution_status='RESOLVED'
              AND ((p.source_provider='YIXIAOXIU_WEB' AND j.entry_mode='APP_WEB_SELF_SERVICE'
                AND i.canonical_reporter_binding=p.reporter_identity_hash AND i.source_app_scope=j.source_app_scope
                AND j.profile_snapshot->>'source'='THIRD_PARTY_STAFF_DIRECTORY' AND j.profile_snapshot->>'version'='h5-verified-mobile/1')
               OR (p.source_provider='WECOM_AIBOT' AND p.source_bot_id=i.source_bot_id
                AND j.profile_snapshot->>'source'='WECOM_DIRECTORY' AND j.profile_snapshot->>'version'='bot-verified-mobile/1'))
              AND jsonb_typeof(j.profile_snapshot#>'{contact,mobile}')='string'
              AND (j.profile_snapshot#>>'{contact,mobile}') ~ '^([+]?86)?1[3-9][0-9]{9}$'`,[ticket.id,ticket.intake_id])).rows[0]?.mobile:null;
          if(profile&&(profile.name!==null||profile.department!==null||mobile)){
            retained={retained_profile:{name:profile.name,department:profile.department,captured_at:profile.captured_at,source:profile.source,...(mobile?{mobile}:{})}};
          }
        }
        if(!directoryStore||!row?.reporter_identity_hash||(resolved&&snapshot.source!=='THIRD_PARTY_STAFF_DIRECTORY')){await authorizedTicket(input);return publicP2016({...historical,...retained});}
        let current: StoredDirectoryMember | null=null;
        try { current=await directoryStore.findByReporterHash({source_scope:directorySourceScope,reporter_identity_hash:row.reporter_identity_hash}); }
        catch { current=null; }
        await authorizedTicket(input);
        return publicP2016({...historical,...retained,current_profile:current?{
          status:'RESOLVED',contact:{name:string(current.nickname),mobile:string(current.phone)},sex:string(current.sex),
          avatar_url:url(current.avatar_url),departments:(Array.isArray(current.memberships)?current.memberships:[]).slice(0,20).map(m=>({
            name:string(m?.name),department_ref:null,role:'MEMBER'})),fetched_at:string(current.fetched_at),
        }:{status:'STALE',contact:null,sex:null,avatar_url:null,departments:[],fetched_at:null}});
      });
    },
    async assignmentHistory({cursor=null,limit,...input}:TicketQueryInput&{cursor?:unknown;limit?:unknown}){
      guardP2016(workbenchAssignmentHistoryEnabled);
      return readTicket(input,async({ticket,principal:p})=>{
        if(!await selfHandlingSchemaReady(pool))failP2016('SELF_HANDLING_UNAVAILABLE',503);
        return assignmentHistoryPage({queryable:pool,ticketId:ticket.id,principal:p,cursor,limit,sessionPredicate:conversationAuthorization.sessionAccessPredicate(p,{ticketAlias:'st',start:3})});
      });
    },
    async events({cursor=null,limit,...input}: TicketQueryInput & { cursor?: unknown; limit?: unknown }) {
      return readTicket(input,async({ticket})=>{
        const n=limitP2016(limit,200);
        const page=cursor?decodeCursorP2016(cursor,['ticket','ordinal']):null;
        if(page&&page.ticket!==ticket.id)failP2016('CURSOR_INVALID');
        const ordinal=page?cursorOrdinalP2016(page.ordinal,0):0;
        if(ticketWaitingActionsEnabled&&!await selfHandlingSchemaReady(pool))failP2016('SELF_HANDLING_UNAVAILABLE',503);
        const q=await pool.query(`SELECT event_id::text,event_type,old_status,new_status,aggregate_version,event_ordinal,created_at,
          CASE WHEN internal_note IS NOT NULL THEN true ELSE false END AS has_internal_note,
          CASE WHEN external_note IS NOT NULL THEN true ELSE false END AS has_external_note
          ${ticketWaitingActionsEnabled?',(SELECT ce.cycle_id::text FROM pilot_ticket.ticket_handling_cycle_event ce WHERE ce.ticket_id=e.ticket_id AND ce.ticket_event_id=e.event_id) AS handling_cycle_id':''}
          FROM pilot_ticket.ticket_event e WHERE ticket_id=$1::uuid AND event_ordinal>$2 ORDER BY event_ordinal LIMIT $3`,[ticket.id,ordinal,n+1]);
        return publicP2016({items:q.rows.slice(0,n),next_cursor:q.rows.length>n?cursorP2016({ticket:ticket.id,ordinal:(q.rows[n-1] as (typeof q.rows)[number]).event_ordinal}):null});
      });
    },
    async responsibility(input: TicketQueryInput & { currentConversationsOnly?: boolean }) {
      if(input.currentConversationsOnly!==undefined&&typeof input.currentConversationsOnly!=='boolean')failP2016();
      return readTicket(input,async({ticket})=>{
        const q=await pool.query(`SELECT s.id::text AS session_id,s.row_version::text AS session_row_version,
          COALESCE(s.service_intake_id=$1::uuid AND s.status<>'ENDED',false) AS combined_accept_allowed,
          a.assigned_principal_id::text AS conversation_principal_id,p.display_name AS conversation_principal_name,a.assignment_status,a.assignment_version::text
          FROM conversation.session s LEFT JOIN conversation.assignment a ON a.session_id=s.id
          LEFT JOIN pilot_ticket.pilot_principal p ON p.id=a.assigned_principal_id
          WHERE (s.service_intake_id=$1::uuid OR s.id IN (
            SELECT related.conversation_session_id FROM intake.channel_leg own
            JOIN intake.channel_leg related ON related.journey_id=own.journey_id WHERE own.source_intake_id=$1::uuid))
          AND (NOT $2::boolean OR (s.status<>'ENDED' AND a.assignment_status='ASSIGNED'))
          ORDER BY s.created_at,s.id LIMIT 100`,[ticket.intake_id,input.currentConversationsOnly===true]);
        const owner=await pool.query('SELECT p.display_name,rt.display_name AS team_name FROM pilot_ticket.resolver_team rt LEFT JOIN pilot_ticket.pilot_principal p ON p.id=$1::uuid WHERE rt.team_id=$2',[ticket.assignee_id,ticket.resolver_team_id]);
        return publicP2016({ticket_id:ticket.id,ticket_assignee_id:ticket.assignee_id,ticket_assignee_name:owner.rows[0]?.display_name??null,
          resolver_team_id:ticket.resolver_team_id,resolver_team_name:owner.rows[0]?.team_name??null,conversations:q.rows});
      });
    },
    async authorizedRelatedConversation({authContext,ticketId,sessionId,transaction=pool,lock=false}:TicketQueryInput&{sessionId:string}){
      guardP2016(ticketConversationSelfHandlingEnabled||ticketAssignmentEnabled||ticketTakeoverEnabled||ticketTakeoverCompletionEnabled||ticketUnassignEnabled||ticketReturnToDispatchEnabled);
      const {ticket,principal:p}=await authorizedTicket({authContext,ticketId,transaction});
      const q=await transaction.query<RelatedConversationRow>(`SELECT ${relatedFields} FROM conversation.session s
        LEFT JOIN conversation.assignment a ON a.session_id=s.id LEFT JOIN pilot_ticket.pilot_principal p ON p.id=a.assigned_principal_id
        WHERE ${relatedConversationSql} AND s.id=$2::uuid${lock?' FOR UPDATE OF s':''}`,[ticket.intake_id,uuidP2016(sessionId)]);
      const session=q.rows[0];
      if(!session||!await conversationAuthorization.authorizeSession({principal:p,sessionId:session.session_id,queryable:transaction,action:'VIEW'}))failP2016('NOT_FOUND',404);
      return {principal:p,ticket,session};
    },
    async conversationTakeAllowed({principal:p,session,transaction=pool}:{principal:WorkbenchPrincipal;session:RelatedConversationRow;transaction?:PostgresTransaction}){
      if(session.status==='ENDED'||!/^\d+$/u.test(session.session_row_version)||BigInt(session.session_row_version)<1n||BigInt(session.session_row_version)>2147483647n)return false;
      return conversationAuthorization.authorizeSession({principal:p,sessionId:session.session_id,queryable:transaction,
        action:session.assignment_status==='ASSIGNED'&&session.conversation_principal_id!==p.principal_id?'TRANSFER':'TAKEOVER'});
    },
    async relatedConversations({cursor=null,limit,...input}:TicketQueryInput&{cursor?:unknown;limit?:unknown}){
      return readBeforeTransient(() => authorizedTicket({authContext:input.authContext, ticketId:input.ticketId}), async () => {
        guardP2016(ticketConversationSelfHandlingEnabled||ticketAssignmentEnabled||ticketTakeoverEnabled||ticketTakeoverCompletionEnabled||ticketUnassignEnabled||ticketReturnToDispatchEnabled);
        if(!await selfHandlingSchemaReady(pool))failP2016('SELF_HANDLING_UNAVAILABLE',503);
        const {ticket,principal:p}=await authorizedTicket(input),n=limitP2016(limit??20,20);
        const page=cursor?decodeCursorP2016(cursor,['v','ticket','id']):null;
        if(page&&(page.v!==1||page.ticket!==ticket.id))failP2016('CURSOR_INVALID');
        const after=page?uuidP2016(page.id):null,predicate=conversationAuthorization.sessionAccessPredicate(p,{ticketAlias:'st',start:3});
        const q=await pool.query<RelatedConversationRow>(`SELECT ${relatedFields} FROM conversation.session s
          LEFT JOIN conversation.assignment a ON a.session_id=s.id LEFT JOIN pilot_ticket.pilot_principal p ON p.id=a.assigned_principal_id
          LEFT JOIN pilot_ticket.ticket st ON st.source_intake_id=s.service_intake_id
          WHERE ${relatedConversationSql} AND s.status<>'ENDED' AND ($2::uuid IS NULL OR s.id>$2::uuid) AND ${predicate.sql}
          ORDER BY s.id LIMIT $7`,[ticket.intake_id,after,...predicate.values,n+1]);
        const reads=q.rows.slice(0,n).map(async session=>({session_id:session.session_id,session_row_version:session.session_row_version,
          conversation_principal_id:session.conversation_principal_id,conversation_principal_name:session.conversation_principal_name,assignment_status:session.assignment_status,
          take_allowed:await conversationAuthorization.authorizeSession({principal:p,sessionId:session.session_id,action:session.assignment_status==='ASSIGNED'&&session.conversation_principal_id!==p.principal_id?'TRANSFER':'TAKEOVER'})
            &&BigInt(session.session_row_version)>=1n&&BigInt(session.session_row_version)<=2147483647n}));
        const items=await Promise.all(reads).catch(async(error:unknown)=>{await Promise.allSettled(reads);throw error;});
        const last=items.at(-1);
        return publicP2016({items,next_cursor:q.rows.length>n&&last?cursorP2016({v:1,ticket:ticket.id,id:last.session_id}):null});
      });
    },
    async eligiblePrincipals(input: TicketQueryInput) {
      return readTicket(input,async({ticket})=>{
        const q=await pool.query(`SELECT p.id::text AS principal_id,p.display_name FROM pilot_ticket.pilot_principal p
          JOIN pilot_ticket.pilot_team_member m ON m.principal_id=p.id WHERE m.team_id=$1 AND p.is_active
          AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal_role r WHERE r.principal_id=p.id AND r.role IN ('ADMIN','DISPATCHER','HANDLER'))
          ORDER BY p.display_name,p.id LIMIT 100`,[ticket.resolver_team_id]);return publicP2016({items:q.rows});
      });
    },
    async deliveries(input: TicketQueryInput) {
      return readTicket(input,async({ticket})=>{
        const q=await pool.query(`SELECT ${ticketRoundNotificationsEnabled?'r.node,c.cycle_no,':''}d.provider,b.notification_type,b.destination_type,d.id::text AS delivery_id,d.status,
          d.side_effect_state,d.attempt_count,d.sent_at,b.created_at FROM communication.ticket_notification_binding b
          JOIN communication.delivery d ON d.id=b.delivery_id ${ticketRoundNotificationsEnabled?'LEFT JOIN communication.ticket_round_notification_binding r ON r.notification_binding_id=b.id LEFT JOIN pilot_ticket.ticket_handling_cycle c ON c.id=r.cycle_id AND c.ticket_id=r.ticket_id':''} WHERE b.ticket_id=$1::uuid
          ORDER BY b.created_at DESC,b.id DESC LIMIT 100`,[ticket.id]);
        await authorizedTicket(input);
        return publicP2016({items:q.rows.map(({provider,...item})=>provider==='WECOM_APP'?{...item,route_kind:'YIXIAOXIU_APP'}:item)});
      });
    },
  });
}
