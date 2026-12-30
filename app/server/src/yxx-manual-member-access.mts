import {candidate} from './manual-reporter-identity.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {TicketStatus} from './p1-005-pilot-ticket-core.mjs';
import type {EnabledWeComOAuth,SessionToken} from './p2-g2-wecom-web-oauth.mjs';
import type {YxxIdentityMapping} from './p2-g2-yixiaoxiu-delegated-identity.mjs';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
import type {H5ReportFilters} from '../../../contracts/yxx_h5_v2_contracts.js';
import {failYxx,publicRefYxx,validateYxxEntryConfig} from './p2-g2-yixiaoxiu-contract.mjs';
import {yxxIdentityConfigHash} from './p2-g2-yixiaoxiu-delegated-identity.mjs';
import {applicationMemberBinding} from './yxx-application-member-auth.mjs';
import {createReporterMembers} from './manual-reporter-members.mjs';
import {suggestionSigner,type SuggestionSettings} from './manual-reporter-suggestions.mjs';
import {retainedManualSource,type ManualSourceContact} from './workbench-app-notification-target.mjs';
import {textHashP2016} from './p2-016-domain-contracts.mjs';

interface Options {
  pool?:PostgresTransaction;
  config:unknown;
  myReportsEnabled?:boolean;
  oauth:EnabledWeComOAuth;
  identityMapping?:YxxIdentityMapping|null|undefined;
  reporterHmacSecret?:string|undefined;
  appNotifications?:TicketAppNotificationOptions|null;
  reporterSuggestions?:SuggestionSettings|undefined;
}
interface Page {
  limit:number;
  snapshotEpoch:string;
  cursor:{created_at:string;kind_rank:number;immutable_id:string}|null;
  filters:Required<H5ReportFilters>|null;
}
type ManualRow={
  proof:unknown;actor:string;reporter_hash:string;journey_id:string;retention_epoch:string;
  contact:(ManualSourceContact & {person_ref:string;directory_version:string})|null;
  ticket_id:string;source_intake_id:string;manual_source:'PHONE'|'ON_SITE';ref:string;
  card_ref:string|null;ticket_no:string;ticket_status:TicketStatus;ticket_version:number;created_at:string;ticket_updated_at:string;
};

// An existing card keeps its own reference. Before any notification exists,
// an opaque locator can be derived from the original journey and ticket.
// It grants nothing, creates no delivery or session, and stays resolvable
// after a card is issued. A revoked public reference denies BOTH locators.
const locator=`left(encode(sha256(convert_to('manual-member/1/' || j.reporter_identity_hash || '/' ||
  j.id::text || '/' || t.id::text,'UTF8')),'hex'),32)`;
function statement(contact:boolean,lock:boolean,dynamic:boolean){
  return `SELECT f.proof,i.manual_actor_principal_id::text AS actor,j.reporter_identity_hash AS reporter_hash,
       j.id::text AS journey_id,LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)::text AS retention_epoch,
       ${contact?`CASE WHEN c.intake_id IS NULL THEN NULL ELSE jsonb_build_object(
          'identity_mode',c.identity_mode,'application_member_id',c.application_member_id,'owner_hash',c.owner_hash,
          'actor_principal_id',c.actor_principal_id,'selection_ref',c.selection_ref,'source_scope',c.source_scope,
          'snapshot_version',c.snapshot_version,'captured_epoch_ms',c.captured_epoch_ms::text,
          'directory_department',c.directory_department,'person_ref',c.person_ref,'directory_version',c.directory_version) END`:'NULL::jsonb'} AS contact,
       t.id::text AS ticket_id,i.id::text AS source_intake_id,i.manual_report_snapshot->>'source' AS manual_source,
       r.public_ref AS card_ref,COALESCE(r.public_ref,${locator}) AS ref,t.ticket_no,t.status AS ticket_status,t.version AS ticket_version,
       to_char(t.created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at,
       to_char(t.updated_at,'YYYY-MM-DD HH24:MI:SS') AS ticket_updated_at
    FROM intake.contact_journey j
    JOIN intake.service_intake i ON i.id=j.origin_intake_id
    JOIN intake.channel_leg l ON l.journey_id=j.id AND l.source_intake_id=i.id
      AND l.leg_type='MANUAL_REPORT' AND l.leg_ordinal=1 AND l.reporter_identity_hash=j.reporter_identity_hash
    JOIN pilot_ticket.ticket t ON t.id=j.linked_ticket_id AND t.source_intake_id=i.id
    LEFT JOIN pilot_ticket.reporter_public_ref r ON r.ticket_id=t.id
    CROSS JOIN LATERAL (SELECT i.manual_reporter_verification AS proof) f
    ${contact?`LEFT JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id AND c.owner_hash=$1
        AND c.source_scope=$14 AND c.application_member_id=$15
        ${dynamic?`AND EXISTS(SELECT FROM reporter_private.manual_identity a JOIN reporter_private.identity_candidate d
          ON d.person=a.person AND d.generation=a.generation AND d.source_scope=c.source_scope AND d.owner_hash=c.owner_hash
          WHERE a.intake_id=c.intake_id AND d.person=$17 AND d.generation=$19)`:''}
        AND EXISTS (SELECT 1 FROM directory.member_current m JOIN directory.current_snapshot s USING(source_scope,snapshot_version)
          WHERE m.source_scope=c.source_scope AND m.snapshot_version=$16 AND m.provider_user_id=$17
            AND m.employee_id=$18 AND m.account_status IN ('ACTIVE','UNKNOWN')
            AND NOT EXISTS(SELECT 1 FROM directory.member_current other WHERE other.source_scope=m.source_scope
              AND lower(trim(other.employee_id))=lower(trim(m.employee_id)) AND other.provider_user_id<>m.provider_user_id))`:''}
    WHERE j.reporter_identity_hash=$1 AND j.entry_mode='STAFF_MANUAL_REPORT' AND j.origin_channel='MANUAL'
      AND i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
      AND i.manual_report_snapshot->>'identity_source'='VERIFIED_DIRECTORY_SELECTION'
      AND i.manual_report_snapshot->>'source' IN ('PHONE','ON_SITE')
      AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()
      AND (r.id IS NULL OR r.status='ACTIVE' AND r.journey_id=j.id AND r.reporter_binding_hash=$2)
      AND NOT EXISTS(SELECT 1 FROM pilot_ticket.reporter_access_event denied
        WHERE denied.ticket_id=t.id AND denied.event_type='REVOKED')
      AND ($3::text[] IS NULL OR r.public_ref=ANY($3::text[]) OR ${locator}=ANY($3::text[]))
      AND ($4::bigint IS NULL OR t.created_at<=platform.local_from_epoch_ms($4::bigint))
      AND ($5::timestamp IS NULL OR t.created_at<$5::timestamp OR
        (t.created_at=$5::timestamp AND (2>$6::integer OR (2=$6::integer AND t.id<$7::uuid))))
      AND ($8::text IS NULL OR strpos(lower(t.ticket_no),lower($8))>0)
      AND ($9::text IS NULL OR CASE WHEN $9='COMPLETED' THEN t.status IN ('COMPLETED','RESOLVED')
         WHEN $9='DISMISSED' THEN t.status='DISMISSED'
         WHEN $9='ACTIVE' THEN t.status IN ('IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR')
         ELSE t.status IN ('NEW','QUEUED','ACCEPTED','REOPENED') END)
      AND f.proof->'proof'->>'mapping_config_hash'=$12 AND f.proof->'proof'->>'proof_kind'=$13
      AND (($10::boolean AND f.proof->'schema_version'='1'::jsonb)
        ${contact?"OR (f.proof->'schema_version'='2'::jsonb AND c.intake_id IS NOT NULL)":''})
    ORDER BY t.created_at DESC,t.id DESC LIMIT $11 ${lock?'FOR SHARE OF i,j,l,t':''}`;
}

export type ManualMemberAccess=NonNullable<ReturnType<typeof createManualMemberAccess>>;
export type ManualMemberReader=NonNullable<Awaited<ReturnType<ManualMemberAccess['prepare']>>>;

/** The same original-member check protects a new list, an old card and the
 * action-specific authorization gates. No staff permission or delivery grant
 * is reused. The only possible provider call must precede any transaction. */
export function createManualMemberAccess({pool,config,identityMapping,reporterHmacSecret,
  oauth,reporterSuggestions:settings,appNotifications,myReportsEnabled=false}:Options){
  const profile=validateYxxEntryConfig(config);
  const channel=appNotifications?.authority.channelAccountId??settings?.selection?.notifications.authority.channelAccountId;
  if(!profile.enabled||!profile.proofRef||!profile.proofKind||!reporterHmacSecret||!identityMapping
    ||!['VERIFIED_APP_OPENID','VERIFIED_DELEGATED_MAPPING'].includes(profile.identityMode)
    ||identityMapping.configHash!==yxxIdentityConfigHash(profile)||!channel)return null;
  const entry=profile;
  const mapping=identityMapping,secret=reporterHmacSecret;
  const selection=settings?.selection;
  const directory=selection&&settings?createReporterMembers(settings.scope,selection):null;
  function login(token:unknown){
    try{
      const identity=oauth.authenticate(token as SessionToken|null);
      if(identity.corpId!==entry.corpId)failYxx('MEMBER_REQUIRED');
      return identity;
    }catch{failYxx('AUTH_REQUIRED');}
  }
  async function prepare(token:unknown,memberChecked=false){
    const {userid:openId}=login(token);
    const legacy=mapping.resolve(openId);
    if(!legacy&&entry.identityMode!=='VERIFIED_APP_OPENID')return null;
    const owner=applicationMemberBinding(secret,entry,openId,legacy);
    const cardBinding=textHashP2016(JSON.stringify(['WECOM_APP',channel,entry.corpId,entry.agentId,owner,legacy??openId]));
    let current:ReturnType<NonNullable<typeof directory>['retained']>=null;
    try{
      const live=selection?.identityFile&&settings&&pool?
        await candidate(pool,settings.scope,{owner},selection.identityFile,entry,secret):null;
      current=directory?.retained(openId,live??undefined)??null;
    }catch{ /* No current v2 proof. Keep independently authorized Web and Bot results. */ }
    if(current&&current.legacy!==legacy)current=null;
    const started=Date.now();
    if(current&&selection&&(!memberChecked||current.generation)){
      const verified=await selection.verifyMember(openId).catch(()=>failYxx('UNAVAILABLE'));
      if(!verified||verified.openUserId!==openId||current.generation&&verified.displayName!==current.name||!/^\d{13}$/u.test(verified.checkedEpochMs)
        ||Number(verified.checkedEpochMs)<started||Number(verified.checkedEpochMs)>Date.now())current=null;
    }
    function check(){
      if(login(token).userid!==openId||mapping.resolve(openId)!==legacy)failYxx('AUTH_REQUIRED');
      if(current){
        let valid=false;
        try{valid=current.current();}catch{ /* A missing or malformed replacement is not a grant. */ }
        if(!valid||Date.now()>=started+5000)failYxx('MEMBER_REQUIRED');
      }
    }
    check();
    if(!legacy&&!current)return null;
    function eligible(row:ManualRow){
      const source=retainedManualSource(row);
      if(!source||source.scope.scopeHash!==owner||source.scope.sourceCorpScope!==entry.corpId
        ||source.scope.sourceAppScope!==entry.agentId||source.scope.proofRef!==entry.proofRef
        ||BigInt(row.retention_epoch)<=BigInt(Date.now()))return false;
      if(!source.manual)return Boolean(legacy);
      const contact=row.contact,original=source.manual;
      if(!current||!contact||!settings||original.application_member_id!==openId
        ||original.identity_mode!==(legacy?'VERIFIED_DELEGATED_MAPPING':'VERIFIED_APP_OPENID')
        ||original.mapping_config_hash!==mapping.configHash||original.proof_kind!==entry.proofKind)return false;
      return suggestionSigner(settings,row.actor)('person',contact.directory_version,current.person,current.employee)===contact.person_ref;
    }
    async function rows(tx:PostgresTransaction,refs:string[]|null,page:Page|null,lock:boolean){
      // Older installations without 045 or 088 continue to serve the other
      // sources. Never infer a v2 target from a v1 projection.
      const schema=(await tx.query<{v1:boolean;v2:boolean}>(`SELECT EXISTS(
        SELECT 1 FROM pg_attribute WHERE attrelid='intake.service_intake'::regclass
          AND attname='manual_reporter_verification' AND NOT attisdropped) AS v1,
          to_regclass('workbench_reporter.manual_report_contact') IS NOT NULL AS v2`)).rows[0];
      if(!schema?.v1)return [];
      const contact=Boolean(current&&settings&&schema.v2);
      const accepted:ManualRow[]=[],limit=(page?.limit??refs?.length??1)+1;
      let cursor=page?.cursor??null;
      // A superseded employee binding must not hide an older, valid page.
      // Continue from the last scanned key, with each result still bounded.
      do{
        const values=[owner,cardBinding,refs,page?.snapshotEpoch??null,cursor?.created_at??null,
          cursor?.kind_rank??null,cursor?.immutable_id??null,page?.filters?.search??null,
          page?.filters?.status??null,Boolean(legacy),limit,mapping.configHash,entry.proofKind];
        if(contact&&current&&settings)values.push(settings.scope,openId,current.version,current.person,current.employee);
        if(contact&&current?.generation)values.push(current.generation);
        const result=await tx.query<ManualRow>(statement(contact,lock,Boolean(current?.generation)),values);
        check();
        accepted.push(...result.rows.filter(eligible));
        const last=result.rows.at(-1);
        if(!page||!last||result.rows.length<limit)break;
        cursor={created_at:last.created_at,kind_rank:2,immutable_id:last.ticket_id};
      }while(accepted.length<limit);
      return accepted.slice(0,limit);
    }
    async function authorize(tx:PostgresTransaction,publicRef:unknown,lock=false){
      const ref=publicRefYxx(publicRef),all=await rows(tx,[ref],null,lock);
      const row=all[0];if(!row||all.length!==1||!myReportsEnabled&&row.card_ref!==ref)failYxx('NOT_FOUND');
      return Object.freeze({ticket_id:row.ticket_id,source_intake_id:row.source_intake_id,journey_id:row.journey_id,
        ticket_status:row.ticket_status,ticket_version:row.ticket_version,retention_epoch:row.retention_epoch,
        public_ref:ref,session_id:null,original_source:'VERIFIED_MANUAL_REPORT' as const,manual_source:row.manual_source});
    }
    async function list(tx:PostgresTransaction,page:Page){
      const result=await rows(tx,null,page,false);
      return result.map(row=>({kind:'MANUAL_TICKET' as const,kind_rank:2,immutable_id:row.ticket_id,
        ref:row.ref,manual_source:row.manual_source,created_at:row.created_at,ticket_no:row.ticket_no,
        ticket_status:row.ticket_status,ticket_updated_at:row.ticket_updated_at,status:row.ticket_status,
        input_revision:'1',processed_revision:'1',pilot_ticket_id:row.ticket_id,has_pending_review:false,
        safe_summary:null,safe_location:null}));
    }
    async function revalidatePage(tx:PostgresTransaction,items:readonly {kind:string;ref:string}[]){
      const refs=items.filter(item=>item.kind==='MANUAL_TICKET').map(item=>item.ref);
      if(!refs.length)return;
      const matched=await rows(tx,refs,null,false);
      if(matched.length!==refs.length||matched.some(row=>!refs.includes(row.ref)))failYxx('MEMBER_REQUIRED');
    }
    return Object.freeze({owner,authorize,list,check,revalidatePage});
  }
  return Object.freeze({prepare,login});
}
