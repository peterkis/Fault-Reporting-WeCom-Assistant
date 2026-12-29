import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import {transactionP2016} from './p2-016-domain-contracts.mjs';
import {hashReporterProfile,snapshotReporterProfile} from './p2-015-reporter-profile.mjs';
import {applicationRecipientProof} from './yxx-application-member-auth.mjs';
import {lockWebRequest} from './yxx-web-request-locks.mjs';
import {fillTicketReporterSex} from './ticket-reporter-sex.mjs';
import {sourceLabel} from './workbench-source-groups.mjs';
import type {createReporterPhoneDirectory} from './workbench-reporter-phones.mjs';
import type {H5ProfileMemberIdentity,H5ProfileEnricherOptions} from './yxx-h5-v2-profile-enricher.mjs';

export interface H5ReporterFields {
  readFields: ReturnType<typeof createReporterPhoneDirectory>['readFields'];
  phoneEnabled: boolean;
  sinceEpochMs: string;
}
type Fields = NonNullable<Awaited<ReturnType<H5ReporterFields['readFields']>>>;
type Scope = NonNullable<H5ProfileEnricherOptions['phoneScope']>;
type Verify = NonNullable<H5ProfileEnricherOptions['verifyCurrentMember']>;
interface Claim {
  intake_id:string; ticket_id:string; journey_id:string; request_ref:string;
  canonical_reporter_binding:string; notify_recipient_id:string; notify_proof_ref:string;
  proof_ref:string|null; binding_version:number; attempt:number;
  needs_phone:boolean; needs_sex:boolean;
}

// 064 owns the finite H5 lookup budget. A successful phone snapshot does not
// finish sex enrichment, and a complete 067 name/department row cannot stop it.
const missingPhone=`($4::boolean AND j.profile_resolution_status IN ('NOT_REQUIRED','DEFERRED','NOT_FOUND')
    AND j.profile_snapshot IN ('{}'::jsonb,'{"source":"YIXIAOXIU_WEB"}'::jsonb,
       '{"source":"YIXIAOXIU_WEB","version":"v1","account_status":"ACTIVE"}'::jsonb))`;
const missingSex=`(s.received_epoch_ms >= $3::bigint AND p.reporter_sex IS NULL)`;
const eligible=`SELECT b.intake_id,t.id AS ticket_id,j.id AS journey_id,b.request_ref,b.canonical_reporter_binding,
  b.notify_recipient_id,b.notify_proof_ref,b.proof_ref,b.binding_version,b.h5_profile_attempts AS attempt,
  ${missingPhone} AS needs_phone,${missingSex} AS needs_sex
 FROM intake.web_request_binding b
 JOIN intake.service_intake i ON i.id=b.intake_id AND i.canonical_reporter_binding=b.canonical_reporter_binding
   AND i.source_provider='YIXIAOXIU_WEB' AND i.source_channel='PORTAL' AND i.source_app_scope=b.source_app_scope
 JOIN intake.web_submission s ON s.id=i.primary_web_submission_id AND s.intake_id=i.id
   AND s.kind='SUBMIT' AND s.canonical_reporter_binding=b.canonical_reporter_binding
 JOIN intake.web_command_receipt receipt ON receipt.id=s.command_receipt_id AND receipt.command_kind='SUBMIT'
   AND receipt.result_intake_id=i.id AND receipt.result_request_ref=b.request_ref
   AND receipt.scope_hash=b.canonical_reporter_binding AND receipt.accepted_epoch_ms=s.received_epoch_ms
 JOIN pilot_ticket.ticket t ON t.id=i.pilot_ticket_id AND t.source_intake_id=i.id
 JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.linked_ticket_id=t.id
   AND j.reporter_identity_hash=b.canonical_reporter_binding AND j.source_app_scope=b.source_app_scope
   AND j.entry_mode='APP_WEB_SELF_SERVICE'
 LEFT JOIN intake.ticket_reporter_profile p ON p.ticket_id=t.id
 WHERE b.source_corp_scope=$1 AND b.source_app_scope=$2 AND b.revoked_at IS NULL
   AND b.notify_identity_namespace='APP_OPEN_USERID' AND b.notify_recipient_id IS NOT NULL AND b.notify_proof_ref IS NOT NULL
   AND LEAST(b.retention_until_epoch_ms,i.retention_until_epoch_ms,j.retention_until_epoch_ms,s.retention_until_epoch_ms)>platform.physical_epoch_ms()
   AND (p.ticket_id IS NULL OR (p.source_intake_id=i.id AND p.reporter_identity_hash=j.reporter_identity_hash
     AND p.source_provider=i.source_provider AND p.source_channel=i.source_channel AND p.source_bot_id IS NULL))`;

async function claimNext(pool:PostgresPool,params:readonly (string|boolean)[]){
  return transactionP2016(pool,async tx=>{
    const row=(await tx.query<Claim>(`${eligible} AND (${missingPhone} OR ${missingSex})
      AND b.h5_profile_attempts<8 AND (b.h5_profile_next_attempt_epoch_ms IS NULL
       OR b.h5_profile_next_attempt_epoch_ms<=platform.physical_epoch_ms())
      ORDER BY b.created_at,b.intake_id LIMIT 1 FOR UPDATE OF b SKIP LOCKED`,[...params])).rows[0];
    if(!row)return null;
    await tx.query(`UPDATE intake.web_request_binding SET h5_profile_attempts=h5_profile_attempts+1,
      h5_profile_next_attempt_epoch_ms=platform.physical_epoch_ms()+300000*(1+h5_profile_attempts)
      WHERE intake_id=$1`,[row.intake_id]);
    return {...row,attempt:row.attempt+1};
  });
}

async function currentClaim(tx:PostgresTransaction,row:Claim,params:readonly (string|boolean)[]){
  const owner=[row.request_ref,row.canonical_reporter_binding,params[0],params[1]];
  if(await lockWebRequest(tx,owner,'SHARE','ticket')!==row.intake_id)return null;
  await tx.query('SELECT ticket_id FROM intake.ticket_reporter_profile WHERE ticket_id=$1 FOR UPDATE',[row.ticket_id]);
  return (await tx.query<Claim>(`${eligible} AND b.intake_id=$5 AND t.id=$6 AND j.id=$7 AND b.proof_ref IS NOT DISTINCT FROM $8
    AND b.notify_recipient_id=$9 AND b.notify_proof_ref=$10 AND b.binding_version=$11 AND b.h5_profile_attempts=$12`,
    [...params,row.intake_id,row.ticket_id,row.journey_id,row.proof_ref,row.notify_recipient_id,
      row.notify_proof_ref,row.binding_version,row.attempt])).rows[0];
}

async function fillSex(tx:PostgresTransaction,row:Claim,value:'MALE'|'FEMALE',capturedEpochMs:string){
  // If the name worker has not projected this ticket yet, seed only the
  // immutable source. Keep its own name/department lookup pending.
  await tx.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch)
    INSERT INTO intake.ticket_reporter_profile(ticket_id,source_intake_id,source_provider,source_channel,
       source_label,reporter_identity_hash,next_attempt_epoch_ms,created_epoch_ms,updated_epoch_ms)
    SELECT $1,$2,'YIXIAOXIU_WEB','PORTAL',$3,$4,epoch,epoch,epoch FROM stamp
    ON CONFLICT(ticket_id) DO NOTHING`,[row.ticket_id,row.intake_id,sourceLabel('PORTAL'),row.canonical_reporter_binding]);
  return await fillTicketReporterSex(tx,{ticketId:row.ticket_id,intakeId:row.intake_id,identityHash:row.canonical_reporter_binding,
    source:'LATER_LOOKUP',value,capturedEpochMs},true)==='FILLED';
}

async function applyFields(pool:PostgresPool,row:Claim,params:readonly (string|boolean)[],fields:Fields,stillAllowed:()=>boolean|Promise<boolean>){
  return transactionP2016(pool,async tx=>{
    const current=await currentClaim(tx,row,params);
    if(!current||await stillAllowed()!==true)return false;
    let changed=false;
    if(current.needs_sex&&row.needs_sex&&fields.sex){
      changed=await fillSex(tx,row,fields.sex,fields.checkedEpochMs);
    }
    if(current.needs_phone&&row.needs_phone&&fields.mobile){
      // Preserve the existing phone-only contract even when both fields arrived.
      const profile=snapshotReporterProfile({source:'THIRD_PARTY_STAFF_DIRECTORY',version:'h5-verified-mobile/1',
        contact:{name:null,mobile:fields.mobile},memberships:[],fetched_at:fields.checkedAt});
      const saved=await tx.query(`UPDATE intake.contact_journey SET profile_resolution_status='RESOLVED',
        profile_snapshot=$2::jsonb,profile_snapshot_hash=$3,row_version=row_version+1,updated_at=GREATEST(updated_at,platform.local_now())
        WHERE id=$1`,[row.journey_id,JSON.stringify(profile),hashReporterProfile(profile)]);
      changed=changed||saved.rowCount===1;
    }
    // A conflicting projection INSERT or a schema check can wait. Recheck
    // both the local grant and the original receipt after those waits.
    if(changed&&(await stillAllowed()!==true||!await currentClaim(tx,row,params)))throw new Error('H5_REPORTER_FIELDS_STALE');
    return changed;
  });
}

export async function enrichH5ReporterFields(pool:PostgresPool,secret:string,scope:Scope,config:H5ReporterFields,verify:Verify,limit:number){
  const params=[scope.corpId,scope.agentId,config.sinceEpochMs,config.phoneEnabled];
  let claimed=0,resolved=0;
  for(let n=0;n<limit;n++){
    const row=await claimNext(pool,params);
    if(!row)break;
    claimed++;
    const identity:H5ProfileMemberIdentity=Object.freeze({memberId:row.notify_recipient_id,namespace:'APP_OPEN_USERID',corpId:scope.corpId,appId:scope.agentId});
    const proof=applicationRecipientProof(secret,{scopeHash:row.canonical_reporter_binding,
      sourceCorpScope:scope.corpId,sourceAppScope:scope.agentId},identity.memberId);
    if(proof!==row.notify_proof_ref)continue;
    try{
      if(await verify(identity)!==true)continue;
      const fields=await config.readFields(identity);
      if(!fields||await verify(identity)!==true)continue;
      if(await applyFields(pool,row,params,fields,()=>verify(identity)))resolved++;
    }catch{/* Failed transactions are rolled back. The claim already has a bounded retry time. */}
  }
  return {claimed,resolved,deferred:claimed-resolved};
}
