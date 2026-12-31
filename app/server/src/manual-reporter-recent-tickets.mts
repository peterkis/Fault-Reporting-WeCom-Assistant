import {formalSchema} from './platform/formal-database.mjs';
import type {RecentReporterTicket,RecentReporterTickets,SavedReporterChoice} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {DirectorySelectionService} from './manual-reporter-selection.mjs';
import {actorSql,type Guard} from './manual-reporter-suggestions.mjs';
import {currentItemReaderSql,liveReader,ticketReadSql} from './p2-016-ticket-query.mjs';
import {failP2016,publicP2016} from './p2-016-domain-contracts.mjs';
import {FINAL_EPOCH_SQL,FINAL_LOCAL_SQL,withFinalStatementClock} from './workbench-card-projections.mjs';
import {retainedManualSource,type ManualSourceContact} from './workbench-app-notification-target.mjs';

type Owner=Awaited<ReturnType<DirectorySelectionService['authorizeRecent']>>;
interface Row extends RecentReporterTicket {
  provider:string;
  proof:unknown;
  actor:string;
  reporter_hash:string;
  journey_id:string;
  retention_epoch:string;
  contact:(ManualSourceContact&{person_ref:string;directory_version:string})|null;
}

function sameManualReporter(row:Row,owner:Owner){
  const original=retainedManualSource(row);
  const {member,openId,legacy,authority}=owner;
  if(!original||original.scope.scopeHash!==member.scopeHash||original.scope.sourceCorpScope!==member.sourceCorpScope
    ||original.scope.sourceAppScope!==member.sourceAppScope||original.scope.proofRef!==member.proofRef)return false;
  if(!original.manual)return Boolean(legacy);
  const {contact}=row;
  return contact?.source_scope===owner.scope&&original.manual.application_member_id===openId
    &&original.manual.identity_mode===(legacy?'VERIFIED_DELEGATED_MAPPING':'VERIFIED_APP_OPENID')
    &&original.manual.mapping_config_hash===authority.mappingConfigHash&&original.manual.proof_kind===authority.proofKind
    &&owner.originalPerson(row.actor,contact.directory_version)===contact.person_ref;
}

// Ticket READ is independent of the reporter’s ability to follow a public link.
// Never consult contact text, a name, a sex, or an assigned employee to infer identity.
export async function readRecentReporterTickets(tx:PostgresTransaction,selection:DirectorySelectionService,actor:string,
  input:SavedReporterChoice,guard:Guard):Promise<RecentReporterTickets>{
  const owner=await selection.authorizeRecent(tx,actor,input,guard);
  const {scopeHash,sourceCorpScope,sourceAppScope,proofRef}=owner.member;
  const schema=formalSchema(tx)?{verified:true,contact:true}:(await tx.query<{verified:boolean;contact:boolean}>(`SELECT EXISTS(
    SELECT 1 FROM pg_attribute WHERE attrelid='intake.service_intake'::regclass
      AND attname='manual_reporter_verification' AND NOT attisdropped) AS verified,
      to_regclass('workbench_reporter.manual_report_contact') IS NOT NULL AS contact`)).rows[0];
  if(!schema)failP2016('ACTION_FAILED',503);
  const proof=schema.verified?'i.manual_reporter_verification':'NULL::jsonb';
  // Project only the retained identity fields, never the private contact or the raw intake.
  const contact=schema.contact?`CASE WHEN c.intake_id IS NOT NULL THEN jsonb_build_object(
    'identity_mode',c.identity_mode,'application_member_id',c.application_member_id,'owner_hash',c.owner_hash,
    'actor_principal_id',c.actor_principal_id,'selection_ref',c.selection_ref,'source_scope',c.source_scope,
    'snapshot_version',c.snapshot_version,'captured_epoch_ms',c.captured_epoch_ms::text,
    'directory_department',c.directory_department,'person_ref',c.person_ref,'directory_version',c.directory_version) END`:'NULL::jsonb';
  const session=guard(12);
  const sql=withFinalStatementClock(`SELECT visible.*
    FROM (${actorSql(session)}) employee CROSS JOIN (${currentItemReaderSql('$2::uuid')}) reader
    LEFT JOIN LATERAL (
      SELECT t.id::text,t.ticket_no AS number,t.title,t.status,to_char(t.created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at,
        i.source_provider AS provider,${proof} AS proof,i.manual_actor_principal_id::text AS actor,
        j.reporter_identity_hash AS reporter_hash,j.id::text AS journey_id,
        LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)::text AS retention_epoch,${contact} AS contact
      FROM pilot_ticket.ticket t JOIN intake.service_intake i ON i.id=t.source_intake_id
      LEFT JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.linked_ticket_id=t.id
        AND j.entry_mode='STAFF_MANUAL_REPORT' AND j.origin_channel='MANUAL' AND j.reporter_identity_hash=$1
      ${schema.contact?'LEFT JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id AND c.owner_hash=$1':''}
      WHERE t.created_at BETWEEN ${FINAL_LOCAL_SQL}-interval '24 hours' AND ${FINAL_LOCAL_SQL}
        AND t.status IN ('NEW','QUEUED','ACCEPTED','IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR','REOPENED')
        AND ${ticketReadSql('t',liveReader)} AND i.retention_until_epoch_ms>${FINAL_EPOCH_SQL}
        AND (
          (i.source_provider='WECOM_AIBOT' AND i.source_channel IN ('WECOM_DIRECT','WECOM_GROUP')
            AND i.source_bot_id=$3 AND i.reporter_wecom_userid=$4)
          OR (i.source_provider='YIXIAOXIU_WEB' AND i.source_channel='PORTAL'
            AND i.canonical_reporter_binding=$1 AND i.source_app_scope=$6 AND EXISTS(
              SELECT 1 FROM intake.web_request_binding b WHERE b.intake_id=i.id AND b.canonical_reporter_binding=$1
                AND b.source_corp_scope=$5 AND b.source_app_scope=$6 AND b.proof_ref=$7 AND b.revoked_at IS NULL
                AND b.retention_until_epoch_ms>${FINAL_EPOCH_SQL}))
          OR (i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
            AND i.manual_report_snapshot->>'identity_source'='VERIFIED_DIRECTORY_SELECTION'
            AND j.retention_until_epoch_ms>${FINAL_EPOCH_SQL}
            AND ${proof}->'proof'->>'mapping_config_hash'=$8 AND ${proof}->'proof'->>'proof_kind'=$9
            AND EXISTS(SELECT 1 FROM intake.channel_leg l WHERE l.source_intake_id=i.id AND l.journey_id=j.id
              AND l.leg_type='MANUAL_REPORT' AND l.leg_ordinal=1 AND l.reporter_identity_hash=$1)))
    ) visible ON true
    WHERE EXISTS(SELECT 1 FROM directory.current_snapshot s WHERE s.source_scope=$10 AND s.snapshot_version=$11)
    ORDER BY visible.created_at DESC,visible.id DESC`);
  const args=[scopeHash,actor,owner.botId,owner.legacy,sourceCorpScope,sourceAppScope,proofRef,
    owner.authority.mappingConfigHash,owner.authority.proofKind,owner.scope,owner.version,...session.values];
  // Acquire the read locks before the authoritative READ COMMITTED snapshot.
  // A role, assignment or status may have changed while waiting for the relations.
  await tx.query(sql+' LIMIT 0',args);
  await owner.check(tx);
  const {rows}=await tx.query<Row>(sql,args);
  owner.current();
  if(!rows.length)failP2016('FORBIDDEN',403);
  const items:RecentReporterTicket[]=[];
  for(const row of rows){
    // A valid reader without a single visible ticket gets just the LEFT JOIN sentinel.
    if(!row.id||row.provider==='STAFF_MANUAL_REPORT'&&!sameManualReporter(row,owner))continue;
    const {id,number,title,status,created_at}=row;
    items.push({id,number,title,status,created_at});
  }
  return publicP2016({schema_version:1,selection_ref:input.selection_ref,items});
}
