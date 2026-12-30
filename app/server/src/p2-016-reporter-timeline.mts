import {readBeforeTransient} from './platform/transient-storage-failure.mjs';
import type { PostgresTransaction } from './platform/postgres-pool.mjs';
import type { TicketStatus } from './p1-005-pilot-ticket-core.mjs';
import type { ReporterAccess, ReporterScope } from './p2-016-reporter-access.mjs';
import type {BotReporterFeedbackContext} from '../../../contracts/bot_reporter_feedback_contracts.js';
export type ReporterReadScope = Pick<ReporterScope, 'ticket_id' | 'session_id' | 'public_ref'> & {original_source?:'VERIFIED_MANUAL_REPORT';manual_source?:'PHONE'|'ON_SITE'};
type ReadScope = ReporterReadScope;
interface ReadInput { sessionToken: unknown; publicRef?: unknown }
type Reader<T> = (transaction: PostgresTransaction, scope: ReadScope) => Promise<T>;
interface TimelineOptions { pool: PostgresTransaction; access?: Pick<ReporterAccess, 'authenticate'>; enabled?: boolean; incidentAdapter?: { milestones: (input: { ticketId: string; transaction: PostgresTransaction; memberRead: boolean }) => Promise<unknown> } | null; authorizeRead?: (<T>(input: ReadInput, reader: Reader<T>, purpose?: 'recheck') => Promise<T>) | null; feedbackContext?:((transaction:PostgresTransaction,input:ReadInput)=>Promise<BotReporterFeedbackContext>)|null }
export type ReporterTimeline = ReturnType<typeof createP2016ReporterTimeline>;

import {reporterClosureProjection,REPORTER_CLOSURE_FIELDS_SQL} from './service-closure-records.mjs';
import { EXTERNAL_TICKET_STATUS } from './p1-005-pilot-ticket-core.mjs';
import { failP2016,guardP2016,publicP2016,limitP2016,cursorP2016,cursorOrdinalP2016,cursorTimestampP2016,decodeCursorP2016,localP2016,textHashP2016 } from './p2-016-domain-contracts.mjs';
const MILESTONES=Object.freeze({'ticket.created':'工单已受理','ticket.queued':'等待受理','ticket.accepted':'已接单',
  'ticket.started':'正在处理','ticket.resumed':'已恢复处理','ticket.waiting_requester':'等待您补充信息',
  'ticket.waiting_vendor':'已联系厂商协助','ticket.resolved':'已处理，等待确认','ticket.completed':'工单已完成',
  'ticket.reopened':'已重新受理','ticket.dismissed':'报修已关闭','ticket.restored':'报修已重新受理'});
export function createP2016ReporterTimeline({pool,access,enabled=false,incidentAdapter=null,authorizeRead=null,feedbackContext=null}: TimelineOptions) {
  async function scope(sessionToken: unknown,publicRef: unknown) {guardP2016(enabled);return (access as NonNullable<typeof access>).authenticate(sessionToken,{publicRef});}
  // Both facades execute this one safe projection. authorizeRead is an internal composition port,
  // never an HTTP scope payload; member mode supplies its transaction after ownership validation.
  async function read<T>(input: ReadInput,run: Reader<T>): Promise<T>{
    guardP2016(enabled);
    if(authorizeRead)return readBeforeTransient(()=>authorizeRead(input,async()=>undefined,'recheck'),()=>authorizeRead(input,run));
    const authorize=()=>scope(input.sessionToken,input.publicRef);
    return readBeforeTransient(authorize,async()=>{
      const result=await run(pool,await authorize());
      await authorize();
      return result;
    });
  }
  return Object.freeze({
    async bootstrap({sessionToken}: { sessionToken: unknown }) {return readBeforeTransient(async()=>{
      const s=await scope(sessionToken,null);return publicP2016({public_ref:s.public_ref,identity_mode:'BOUND_ACCESS_SESSION',read_only:true});
    });},
    async detail({sessionToken,publicRef}: ReadInput) {
      return read({sessionToken,publicRef},async(tx,s)=>{
      const q=await tx.query<{ ticket_no: string; request_type: string; status: TicketStatus; version: number; created_at: string; updated_at: string }>('SELECT ticket_no,request_type,status,version,created_at,updated_at FROM pilot_ticket.ticket WHERE id=$1::uuid',[s.ticket_id]);
      if(q.rowCount!==1)failP2016('REPORTER_UNAUTHENTICATED',401);let t=(q.rows[0] as (typeof q.rows)[number]);
      let closureText:string|null=null;
      if(t.status==='DISMISSED'){
        const closure=await tx.query<(typeof q.rows)[number]&{closure_public:unknown}>(`SELECT t.ticket_no,t.request_type,t.status,t.version,t.created_at,t.updated_at,${REPORTER_CLOSURE_FIELDS_SQL}
          FROM pilot_ticket.ticket t LEFT JOIN pilot_ticket.closure_record public_closure
          ON public_closure.ticket_id=t.id AND public_closure.restored_at IS NULL WHERE t.id=$1::uuid`,[s.ticket_id]);
        const current=closure.rows[0];if(!current)failP2016('REPORTER_UNAUTHENTICATED',401);
        t=current;
        closureText=reporterClosureProjection(current.closure_public,current.status);
      }
      return publicP2016({public_ref:publicRef,status:t.status,closure_text:closureText,ticket_no:t.ticket_no,suffix:t.ticket_no.slice(-4),
        title:t.request_type==='SERVICE_REQUEST'?'信息服务申请':'信息系统故障报修',external_status:t.status==='DISMISSED'?'已关闭':t.status==='COMPLETED'||t.status==='RESOLVED'?'已完成':EXTERNAL_TICKET_STATUS[t.status],
        created_at:localP2016(t.created_at),updated_at:localP2016(t.updated_at),version:t.version,
        ...(s.manual_source?{manual_source:s.manual_source}:{}),
        guidance:s.original_source==='VERIFIED_MANUAL_REPORT'?'如未解决，请联系工作人员补充情况。':'如未解决，请在企业微信机器人单聊中回复。',
        ...(feedbackContext&&s.original_source!=='VERIFIED_MANUAL_REPORT'?{feedback_context:await feedbackContext(tx,{sessionToken,publicRef})}:{}),
        ...(incidentAdapter?{incident_milestones:await incidentAdapter.milestones({ticketId:s.ticket_id,transaction:tx,memberRead:s.session_id===null})}:{})});
      });
    },
    async timeline({sessionToken,publicRef,cursor=null,limit}: ReadInput & { cursor?: unknown; limit?: unknown }) {
      return read({sessionToken,publicRef},async(tx,s)=>{
      const n=limitP2016(limit,100);
      const c=cursor?decodeCursorP2016(cursor,['ref','at','ordinal']):null;
      if(c&&c.ref!==publicRef)failP2016('CURSOR_INVALID');
      const ordinal=c?cursorOrdinalP2016(c.ordinal,1):0;
      const q=await tx.query<{ event_id: string; event_type: keyof typeof MILESTONES; event_ordinal: number; created_at: string;staff_summary:string|null }>(`SELECT event_id::text,event_type,event_ordinal,created_at,
        CASE WHEN event_type='ticket.completed' AND old_status='IN_PROGRESS' AND new_status='COMPLETED'
          AND reason_code='STAFF_COMPLETED' AND operator_type='PILOT_USER' AND internal_note IS NOT NULL
          AND char_length(btrim(external_note)) BETWEEN 1 AND 500 THEN external_note ELSE NULL END AS staff_summary FROM pilot_ticket.ticket_event
        WHERE ticket_id=$1::uuid AND event_type=ANY($2::text[]) AND ($3::timestamp without time zone IS NULL
          OR (created_at,event_ordinal)>($3::timestamp without time zone,$4::integer))
        ORDER BY created_at,event_ordinal,event_id LIMIT $5`,[s.ticket_id,Object.keys(MILESTONES),c?cursorTimestampP2016(c.at):null,ordinal,n+1]);
      const rows=q.rows.slice(0,n),last=rows.at(-1);
      await tx.query(`INSERT INTO pilot_ticket.reporter_access_event(ticket_id,session_id,event_type,reason_code)
        VALUES($1::uuid,$2::uuid,'TIMELINE_READ',$3)`,[s.ticket_id,s.session_id,s.session_id===null?'MEMBER_AUTHORIZED_QUERY':'SAFE_MILESTONES_ONLY']);
      if(s.session_id!==null)await tx.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch)
        UPDATE pilot_ticket.reporter_access_session SET last_seen_epoch_ms=stamp.epoch,
        last_seen_at=platform.local_from_epoch_ms(stamp.epoch) FROM stamp WHERE session_id=$1::uuid`,[s.session_id]);
      return publicP2016({items:rows.map(r=>({ref:textHashP2016(r.event_id).slice(0,32),text:typeof r.staff_summary==='string'&&r.staff_summary.length<=500&&r.staff_summary.trim()?'工作人员已完成本轮处理：'+r.staff_summary:MILESTONES[r.event_type],
        occurred_at:localP2016(r.created_at),source_rank:0,source_ordinal:r.event_ordinal})),
        next_cursor:q.rows.length>n?cursorP2016({ref:publicRef,at:(last as NonNullable<typeof last>).created_at,ordinal:(last as NonNullable<typeof last>).event_ordinal}):null});
      });
    },
  });
}
