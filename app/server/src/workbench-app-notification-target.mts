import {formalSchema} from './platform/formal-database.mjs';
import {propagateCommandDeadlock} from './platform/postgres-pool.mjs';
import {propagateCommandTransientStorage} from './platform/transient-storage-failure.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {YxxMemberScope} from './yxx-self-service-authorization.mjs';
import type {TicketAppNotificationOptions,TicketAppNotificationAuthority} from '../../../contracts/workbench_app_notification_contracts.js';
import {isDeepStrictEqual} from 'node:util';
import {boundApplicationRecipient} from './yxx-application-member-auth.mjs';
import type {BoundApplicationRecipient} from './yxx-application-member-auth.mjs';
import {applicationMemberId} from './wecom-application-member.mjs';
import {exactP2016,failP2016,hashP2016} from './p2-016-domain-contracts.mjs';
import {assertEpochMsString,assertLocalDateTime,formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {reporterSelection,retainedReporterTarget} from './workbench-reporter-verification.mjs';

interface WebSourceRow {notify_recipient_id:string|null;notify_identity_namespace:string|null;notify_proof_ref:string|null;notify_verified_epoch_ms:string|null;scope_hash:string;source_corp_scope:string;source_app_scope:string;proof_ref:string|null;request_ref:string;journey_id:string;retention_epoch:string}
interface ManualSourceRow {proof:unknown;actor:string;reporter_hash:string;journey_id:string;retention_epoch:string}
interface ManualBinding {
 readonly identity_mode:'VERIFIED_APP_OPENID'|'VERIFIED_DELEGATED_MAPPING';
 readonly application_member_id:string;
 readonly mapping_config_hash:string;
 readonly proof_kind:'SYNTHETIC'|'LIVE';
}
export interface OriginalAppNotificationSource {manualDirectory?:{scope:string;openId:string};manual?:ManualBinding;recipient?:BoundApplicationRecipient;source_kind:'WEB_REQUEST'|'VERIFIED_MANUAL_REPORT';scope:YxxMemberScope;binding_proof_ref:string;request_ref:string|null;journey_id:string;retention_epoch:string}
export interface EligibleOriginalAppTarget {source:OriginalAppNotificationSource;target:{provider:'WECOM_APP';channel_account_id:string;target_type:'PERSON';target_id:string}}
const text=(value:unknown,maximum:number)=>{if(typeof value!=='string'||!value||value.length>maximum)failP2016('FLAG_INVALID',503);return value;};
const HASH=/^[a-f0-9]{64}$/u;

export function normalizeAppNotificationOptions(input:TicketAppNotificationOptions|null):TicketAppNotificationOptions|null {
 if(input===null)return null;
 if(input.identityMode!==undefined&&input.identityMode!=='VERIFIED_APP_OPENID')failP2016('FLAG_INVALID',503);
 if(typeof input.enabled!=='boolean'||input.targetResolver?.localOnly!==true||typeof input.targetResolver.resolveCurrentTarget!=='function')failP2016('FLAG_INVALID',503);
 const a=exactP2016(input.authority,['sourceCorpScope','sourceAppScope','channelAccountId','mappingConfigHash','mappingProofRef','proofKind','validationProfile']);
 if(!HASH.test(text(a.mappingConfigHash,64))||!['LIVE','SYNTHETIC'].includes(text(a.proofKind,16))||!['DEPLOYMENT','ISOLATED_TEST'].includes(text(a.validationProfile,16))
   ||a.proofKind==='SYNTHETIC'&&a.validationProfile!=='ISOLATED_TEST')failP2016('FLAG_INVALID',503);
 const authority:TicketAppNotificationAuthority={sourceCorpScope:text(a.sourceCorpScope,128),sourceAppScope:text(a.sourceAppScope,128),channelAccountId:text(a.channelAccountId,128),
   mappingConfigHash:text(a.mappingConfigHash,64),mappingProofRef:text(a.mappingProofRef,256),proofKind:a.proofKind as TicketAppNotificationAuthority['proofKind'],validationProfile:a.validationProfile as TicketAppNotificationAuthority['validationProfile']};
 return Object.freeze({enabled:input.enabled,authority:Object.freeze(authority),targetResolver:input.targetResolver,...(input.identityMode?{identityMode:input.identityMode}:{})});
}

/** The retained original Web facts, not a recent page or a later channel. */
export async function readOriginalAppNotificationSource(tx:PostgresTransaction,intakeId:string,lock=true):Promise<OriginalAppNotificationSource|null>{
 const recipient=formalSchema(tx)
   ? 'b.notify_recipient_id,b.notify_identity_namespace,b.notify_proof_ref,b.notify_verified_epoch_ms::text AS notify_verified_epoch_ms'
   : `to_jsonb(b)->>'notify_recipient_id' AS notify_recipient_id,to_jsonb(b)->>'notify_identity_namespace' AS notify_identity_namespace,
      to_jsonb(b)->>'notify_proof_ref' AS notify_proof_ref,to_jsonb(b)->>'notify_verified_epoch_ms' AS notify_verified_epoch_ms`;
 const q=await tx.query<WebSourceRow>(`SELECT ${recipient},b.canonical_reporter_binding AS scope_hash,b.source_corp_scope,b.source_app_scope,b.proof_ref,b.request_ref,j.id::text AS journey_id,
   LEAST(i.retention_until_epoch_ms,b.retention_until_epoch_ms,s.retention_until_epoch_ms,j.retention_until_epoch_ms)::text AS retention_epoch
   FROM intake.service_intake i JOIN intake.web_request_binding b ON b.intake_id=i.id AND b.canonical_reporter_binding=i.canonical_reporter_binding AND b.source_app_scope=i.source_app_scope
   JOIN intake.web_submission s ON s.id=i.primary_web_submission_id AND s.intake_id=i.id AND s.canonical_reporter_binding=b.canonical_reporter_binding AND s.kind='SUBMIT'
   JOIN intake.channel_leg l ON l.source_intake_id=i.id AND l.web_submission_id=s.id AND l.leg_type='WEB_FORM' AND l.reporter_identity_hash=b.canonical_reporter_binding
   JOIN intake.contact_journey j ON j.id=l.journey_id AND j.origin_intake_id=i.id AND j.entry_mode='APP_WEB_SELF_SERVICE' AND j.origin_channel='PORTAL'
     AND j.source_app_scope=b.source_app_scope AND j.reporter_identity_hash=b.canonical_reporter_binding
   WHERE i.id=$1::uuid AND i.source_channel='PORTAL' AND i.source_provider='YIXIAOXIU_WEB' AND b.revoked_at IS NULL
     AND LEAST(i.retention_until_epoch_ms,b.retention_until_epoch_ms,s.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()
   ${lock?'FOR SHARE OF i,b,s,l,j':''}`,[intakeId]);
 const row=q.rows[0];
 if(q.rowCount===1&&row&&HASH.test(row.scope_hash)&&row.proof_ref){
  const scope:YxxMemberScope=Object.freeze({scopeHash:row.scope_hash as YxxMemberScope['scopeHash'],sourceCorpScope:row.source_corp_scope,sourceAppScope:row.source_app_scope,proofRef:row.proof_ref});
  let recipient:BoundApplicationRecipient|undefined;
  if([row.notify_recipient_id,row.notify_identity_namespace,row.notify_proof_ref,row.notify_verified_epoch_ms].some(v=>v!==null)){
   try{recipient=boundApplicationRecipient({member_id:row.notify_recipient_id,namespace:row.notify_identity_namespace,proof_ref:row.notify_proof_ref,verified_epoch_ms:row.notify_verified_epoch_ms});}catch{return null;}
  }
  return {source_kind:'WEB_REQUEST',scope,binding_proof_ref:row.proof_ref,request_ref:row.request_ref,journey_id:row.journey_id,retention_epoch:row.retention_epoch,...(recipient?{recipient}:{})};
 }
 // A denied Web/Bot source is not a MANUAL source or a requirement to install its optional schema.
 const origin=await tx.query<{is_manual:boolean}>("SELECT source_channel='MANUAL' AND source_provider='STAFF_MANUAL_REPORT' AS is_manual FROM intake.service_intake WHERE id=$1::uuid",[intakeId]);
 if(origin.rowCount!==1||origin.rows[0]?.is_manual!==true)return null;
 // T17 HAND_ENTERED facts stay manual-contact-only, including hosts without optional045.
 const snapshot=await tx.query<{verified:boolean}>("SELECT manual_report_snapshot->>'identity_source'='VERIFIED_DIRECTORY_SELECTION' AS verified FROM intake.service_intake WHERE id=$1::uuid",[intakeId]);
 if(snapshot.rowCount!==1||snapshot.rows[0]?.verified!==true)return null;
 const manual=await tx.query<ManualSourceRow>(`SELECT i.manual_reporter_verification AS proof,i.manual_actor_principal_id::text AS actor,
   j.reporter_identity_hash AS reporter_hash,j.id::text AS journey_id,LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)::text AS retention_epoch
   FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.entry_mode='STAFF_MANUAL_REPORT' AND j.origin_channel='MANUAL'
   JOIN intake.channel_leg l ON l.journey_id=j.id AND l.source_intake_id=i.id AND l.leg_type='MANUAL_REPORT' AND l.leg_ordinal=1 AND l.reporter_identity_hash=j.reporter_identity_hash
   WHERE i.id=$1::uuid AND i.source_channel='MANUAL' AND i.source_provider='STAFF_MANUAL_REPORT'
     AND i.manual_report_snapshot->>'identity_source'='VERIFIED_DIRECTORY_SELECTION' AND i.manual_reporter_verification IS NOT NULL
     AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms() ${lock?'FOR SHARE OF i,j,l':''}`,[intakeId]);
 const retained=manual.rows[0];if(manual.rowCount!==1||!retained)return null;
 // Only a V2 directory report can establish the original manual contact.
 if(!retained.proof||typeof retained.proof!=='object'||!('schema_version' in retained.proof)
    ||retained.proof.schema_version!==2)return null;
 const contact=await tx.query<ManualSourceContact>(`SELECT c.identity_mode,c.application_member_id,c.owner_hash,
    c.actor_principal_id::text,c.selection_ref,c.source_scope,c.snapshot_version,c.captured_epoch_ms::text,c.directory_department
   FROM workbench_reporter.manual_report_contact c
   JOIN intake.service_intake i ON i.id=c.intake_id
   JOIN intake.contact_journey j ON j.origin_intake_id=i.id
   JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id AND t.id=j.linked_ticket_id
   WHERE i.id=$1::uuid AND j.id=$2::uuid AND i.manual_reporter_verification=$3::jsonb
     AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()
     ${lock?'FOR SHARE OF c':''}`,[intakeId,retained.journey_id,retained.proof]);
 const original=contact.rowCount===1?retainedManualSource({...retained,contact:contact.rows[0]??null}):null;
 if(!original?.manual||original.manual.identity_mode!=='VERIFIED_APP_OPENID')return original;
 if(!formalSchema(tx)&&!(await tx.query("SELECT 1 WHERE to_regclass('reporter_private.manual_identity') IS NOT NULL")).rowCount)return original;
 const scope=contact.rows[0]?.source_scope;
 if(!scope)return null;
 const link=(await tx.query<{valid:boolean}>(`SELECT EXISTS(
   SELECT FROM reporter_private.identity_candidate d JOIN directory.current_snapshot s USING(source_scope)
   JOIN directory.member_current m ON m.source_scope=d.source_scope AND m.provider_user_id=d.person
      AND m.employee_id=d.employee AND m.snapshot_version=s.snapshot_version AND m.account_status<>'INACTIVE'
   WHERE d.source_scope=$2 AND d.owner_hash=$3 AND d.person=a.person AND d.generation=a.generation
      AND s.fetched_at>platform.local_now()-interval '7 days'
   ) AS valid FROM reporter_private.manual_identity a WHERE a.intake_id=$1`,
   [intakeId,scope,original.scope.scopeHash])).rows[0];
 if(!link)return original;
 if(!link.valid)return null;
 return {...original,manualDirectory:{scope,openId:original.manual.application_member_id}};
}

export interface ManualSourceContact {
 identity_mode:string;application_member_id:string;owner_hash:string;actor_principal_id:string;
 selection_ref:string;source_scope:string;snapshot_version:string;captured_epoch_ms:string;directory_department:string;
}

/** Both the member list and the single-source reader use the same retained
 * facts. Callers join the original intake, first leg, journey and ticket. */
export function retainedManualSource(retained:ManualSourceRow&{contact:ManualSourceContact|null}):OriginalAppNotificationSource|null{
 try{
  const envelope=exactP2016(retained.proof,['schema_version','purpose','selection','application','directory_source_scope','actor_principal_id','object_access','authorized_at','authorized_at_epoch_ms','valid_until','valid_until_epoch_ms','proof']);
  const selection=reporterSelection(envelope.selection);
  const scope=retainedReporterTarget(retained.proof,retained.actor,selection);
  const proof=exactP2016(envelope.proof,['source','scope','mapping_config_hash','verification_method','profile_source','directory_source_scope','directory_snapshot_version','profile_at_report','binding_proof_ref','account_status','binding_state','proof_kind','reachability','verified_at','verified_at_epoch_ms','actor_principal_id']);
  if(scope.scopeHash!==retained.reporter_hash||typeof proof.binding_proof_ref!=='string'||!proof.binding_proof_ref||proof.binding_proof_ref.length>256)return null;
  const source:OriginalAppNotificationSource={source_kind:'VERIFIED_MANUAL_REPORT',scope,binding_proof_ref:proof.binding_proof_ref,request_ref:null,
    journey_id:retained.journey_id,retention_epoch:retained.retention_epoch};
  // Verify the retained identity independent of current reachability or the expired admission grant.
  const {source:origin,actor_principal_id,verified_at,verified_at_epoch_ms,reachability,...basis}=proof;
  const reach=exactP2016(reachability,['status','target_scope_hash','checked_at','checked_at_epoch_ms','proof_ref']);
  if(proof.binding_proof_ref!==scope.proofRef||proof.profile_source!=='THIRD_PARTY_STAFF_DIRECTORY'
     ||reach.target_scope_hash!==scope.scopeHash||selection.candidate_version!==hashP2016({candidate_ref:selection.candidate_ref,
       ...basis,reachability:{status:reach.status,target_scope_hash:reach.target_scope_hash}}))return null;
  const contact=retained.contact;
  const profile=exactP2016(proof.profile_at_report,['display_name','departments']);
  if(!contact||contact.owner_hash!==scope.scopeHash||contact.actor_principal_id!==retained.actor
     ||contact.selection_ref!==selection.candidate_ref||contact.source_scope!==envelope.directory_source_scope
     ||contact.source_scope!==proof.directory_source_scope||contact.snapshot_version!==proof.directory_snapshot_version
     ||contact.captured_epoch_ms!==envelope.authorized_at_epoch_ms||contact.identity_mode!==proof.verification_method
     ||!isDeepStrictEqual(profile.departments,[contact.directory_department])||!applicationMemberId(contact.application_member_id)
     ||(contact.identity_mode!=='VERIFIED_APP_OPENID'&&contact.identity_mode!=='VERIFIED_DELEGATED_MAPPING')
     ||typeof proof.mapping_config_hash!=='string'||!HASH.test(proof.mapping_config_hash)
     ||(proof.proof_kind!=='SYNTHETIC'&&proof.proof_kind!=='LIVE'))return null;
  return {...source,manual:Object.freeze({identity_mode:contact.identity_mode,application_member_id:contact.application_member_id,
    mapping_config_hash:proof.mapping_config_hash,proof_kind:proof.proof_kind})};
 }catch{return null;}
}

/** Seal the original application identity in the existing private intent.
 * This catches a changed conversion even if the delegated userid is unchanged. */
export function manualIntentBinding(source:OriginalAppNotificationSource){
 return source.manual?{manual_binding:hashP2016([source.journey_id,source.scope,source.manual])}:{};
}

/** Current local qualification is bounded; no external call belongs in this transaction. */
export async function resolveOriginalAppTarget(tx:PostgresTransaction,intakeId:string,options:TicketAppNotificationOptions|null):Promise<EligibleOriginalAppTarget|null>{
 if(!options?.enabled)return null;
 const source=await readOriginalAppNotificationSource(tx,intakeId);if(!source)return null;
 const current=await readOriginalAppNotificationSource(tx,intakeId);if(!isDeepStrictEqual(current,source))return null;
 return qualifyOriginalAppTarget(source,options);
}

/** Qualify the retained source after DB waits; no further DB await can stale this local result. */
export async function qualifyOriginalAppTarget(source:OriginalAppNotificationSource,options:TicketAppNotificationOptions|null):Promise<EligibleOriginalAppTarget|null>{
 const manual=source.manual;
 if(manual&&(manual.mapping_config_hash!==options?.authority.mappingConfigHash
    ||manual.proof_kind!==options.authority.proofKind
    ||manual.identity_mode==='VERIFIED_APP_OPENID'&&options.identityMode!=='VERIFIED_APP_OPENID'))return null;
 const result=await inspectAppTarget(source,source.retention_epoch,options);
 if(!result||!('target' in result))return null;
 if(manual?.identity_mode==='VERIFIED_APP_OPENID'&&result.target.target_id!==manual.application_member_id)return null;
 return {source,target:result.target};
}

/** Check the same target authority before an intake exists, without inventing
 * a Web request, a journey or a recipient grant for a manual selection. */
export async function inspectAppTarget(source:Pick<OriginalAppNotificationSource,'source_kind'|'scope'|'binding_proof_ref'|'recipient'|'manualDirectory'>,expires:string,options:TicketAppNotificationOptions|null){
 if(!options?.enabled)return null;
 if(source.recipient&&options.identityMode!=='VERIFIED_APP_OPENID')return null;
 const a=options.authority;
 if(source.scope.sourceCorpScope!==a.sourceCorpScope||source.scope.sourceAppScope!==a.sourceAppScope||source.scope.proofRef!==a.mappingProofRef)return null;
 const signal=AbortSignal.timeout(1000),started=BigInt(Date.now());
 let raw:unknown;
 try{raw=await Promise.race([options.targetResolver.resolveCurrentTarget({source_kind:source.source_kind,scope:source.scope,signal,...(source.manualDirectory?{manualDirectory:source.manualDirectory}:{}),...(source.recipient?{recipient:source.recipient}:{})}),new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))]);}
 catch(error){propagateCommandTransientStorage(error);propagateCommandDeadlock(error);return null;}
 try{
  const value=exactP2016(raw,['schema_version','state','source_kind','scope','checked_at','checked_at_epoch_ms','target','verification','reason'],['schema_version','state','source_kind','scope','checked_at','checked_at_epoch_ms']);
  if(Buffer.byteLength(JSON.stringify(value))>8192||value.schema_version!==1||value.source_kind!==source.source_kind||!isDeepStrictEqual(value.scope,source.scope))return null;
  const epoch=assertEpochMsString(value.checked_at_epoch_ms),local=assertLocalDateTime(value.checked_at);
  if(formatEpochMsToShanghaiLocal(epoch)!==local||BigInt(epoch)<started||BigInt(epoch)>BigInt(Date.now())||BigInt(expires)<=BigInt(Date.now())||signal.aborted)return null;
  if(value.state==='NOT_ELIGIBLE'){
   if(Object.hasOwn(value,'target')||Object.hasOwn(value,'verification')||!['NO_MAPPING','SCOPE_MISMATCH','STALE','REVOKED','UNREACHABLE','UNKNOWN'].includes(String(value.reason)))return null;
   return {reason:String(value.reason)};
  }
  if(value.state!=='ELIGIBLE'||Object.hasOwn(value,'reason'))return null;
  const target=exactP2016(value.target,['provider','channel_account_id','target_type','target_id']);
  const verification=exactP2016(value.verification,['mapping_config_hash','mapping_proof_ref','binding_proof_ref','proof_kind','account_status','binding_state','message_reachability']);
  if(target.provider!=='WECOM_APP'||target.channel_account_id!==a.channelAccountId||target.target_type!=='PERSON'||typeof target.target_id!=='string'||!target.target_id||target.target_id.length>256
    ||verification.mapping_config_hash!==a.mappingConfigHash||verification.mapping_proof_ref!==a.mappingProofRef||verification.binding_proof_ref!==source.binding_proof_ref||verification.proof_kind!==a.proofKind
    ||verification.account_status!=='ACTIVE'||verification.binding_state!=='VERIFIED'||verification.message_reachability!=='REACHABLE')return null;
  if(source.recipient&&target.target_id!==source.recipient.member_id)return null;
  return {target:{provider:'WECOM_APP' as const,channel_account_id:a.channelAccountId,target_type:'PERSON' as const,target_id:target.target_id}};
 }catch{return null;}
}
