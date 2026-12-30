import type {DirectoryManualReportCommand,ManualReporterAdmissionEnvelope,SavedReporterChoice} from '../../../contracts/workbench_reporter_candidates_contracts.js';
import type {WorkbenchDetail} from '../../../contracts/web01_workbench_contracts.js';
import type {ManualReviewContact} from '../../../contracts/p2_016_contracts.js';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {DirectorySelectionService,DirectoryObservation} from './manual-reporter-selection.mjs';
import type {Guard} from './manual-reporter-suggestions.mjs';
import {parseReporterChoice} from './manual-reporter-selection.mjs';
import {manualReportText} from './workbench-manual-report-source.mjs';
import {exactP2016,failP2016,hashP2016,publicP2016,uuidP2016} from './p2-016-domain-contracts.mjs';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';

export function directoryManualReportCommand(input:unknown):DirectoryManualReportCommand{
  const value=exactP2016(input,['schema_version','client_command_id','source','description','location','reporter']);
  const location=exactP2016(value.location,['text','unknown']);
  const reporter=exactP2016(value.reporter,['verification','directory_version','person_ref','relationship_ref','department_ref',
    'selection_ref','contact_version','contact','department','contact_edited']);
  const {verification,contact_version,contact,department,contact_edited,...choice}=reporter;
  const original=parseReporterChoice(choice);
  if(value.schema_version!==2||(value.source!=='PHONE'&&value.source!=='ON_SITE')||typeof location.unknown!=='boolean'
    ||location.unknown&&location.text!==null||verification!=='DIRECTORY_SELECTION'||!('selection_ref' in original)
    ||typeof contact_version!=='string'||!/^[-\w]{43}$/u.test(contact_version)||typeof contact_edited!=='boolean')failP2016();
  return publicP2016({schema_version:2,client_command_id:uuidP2016(value.client_command_id),source:value.source,
    location:{unknown:location.unknown,text:location.unknown?null:manualReportText(location.text,200)},
    description:manualReportText(value.description,4000,true),
    reporter:{verification,...original,contact_version,contact:manualReportText(contact,100),
      department:department===null?null:manualReportText(department,100),contact_edited}});
}

// Admission v2 is built only from the server's current observation. Its
// application-only mode is not a legacy delegated identity conversion.
export interface DirectoryProof extends Omit<ManualReporterAdmissionEnvelope,'schema_version'|'proof'>{
  schema_version:2;
  proof:Omit<ManualReporterAdmissionEnvelope['proof'],'verification_method'> & {
    verification_method:DirectoryObservation['method'];
  };
}
export function directoryProof(actor:string,observation:DirectoryObservation):DirectoryProof{
  const {member,authority,details,method,snapshot,scope,validUntil,checked}=observation;
  const {sourceCorpScope,sourceAppScope,proofRef,scopeHash}=member;
  const time=formatEpochMsToShanghaiLocal(checked);
  if([...details.display_name].length>100||[...details.department_name].length>100||Date.now()>=validUntil)
    failP2016('VERSION_CONFLICT',409);
  const profile={display_name:details.display_name,departments:[details.department_name]};
  const basis={scope:member,mapping_config_hash:authority.mappingConfigHash,verification_method:method,
    profile_source:'THIRD_PARTY_STAFF_DIRECTORY' as const,directory_source_scope:scope,directory_snapshot_version:snapshot,
    profile_at_report:profile,binding_proof_ref:proofRef,account_status:'ACTIVE' as const,binding_state:'VERIFIED' as const,
    proof_kind:authority.proofKind,reachability:{status:details.message_reachability,target_scope_hash:scopeHash}};
  const selection={verification:'VERIFIED_SELECTION' as const,candidate_ref:details.selection_ref,
    candidate_version:hashP2016({candidate_ref:details.selection_ref,...basis})};
  return publicP2016({schema_version:2,purpose:'ADMISSION',selection,application:{sourceCorpScope,sourceAppScope},
    directory_source_scope:scope,actor_principal_id:actor,object_access:'ALLOWED',authorized_at:time,
    authorized_at_epoch_ms:checked,valid_until:formatEpochMsToShanghaiLocal(String(validUntil)),valid_until_epoch_ms:String(validUntil),
    proof:{source:'VERIFIED_DIRECTORY_SELECTION',...basis,verified_at:time,verified_at_epoch_ms:checked,actor_principal_id:actor,
      reachability:{...basis.reachability,checked_at:time,checked_at_epoch_ms:checked,
        proof_ref:details.message_reachability==='REACHABLE'?proofRef:null}}});
}

export async function saveManualContact(tx:PostgresTransaction,intakeId:string,actor:string,
  command:DirectoryManualReportCommand,observation:DirectoryObservation){
  const {details,member,openId,checked,scope,snapshot,method}=observation;
  const {contact,contact_edited,department}=command.reporter;
  const sex=await observation.captureSex(tx,intakeId);
  const edited=contact_edited||(details.phone!==null&&details.phone!==contact);
  const source=!edited&&details.phone===contact?'DIRECTORY':'MANUAL';
  await tx.query(`INSERT INTO workbench_reporter.manual_report_contact(
      intake_id,actor_principal_id,owner_hash,source_scope,snapshot_version,identity_mode,application_member_id,
      directory_version,person_ref,department_ref,relationship_ref,selection_ref,directory_department,report_department,
      contact,contact_source,contact_edited,reporter_sex,captured_epoch_ms)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [intakeId,actor,member.scopeHash,scope,snapshot,method,openId,details.directory_version,details.person_ref,
      details.department_ref,details.relationship_ref,details.selection_ref,details.department_name,department,
      contact,source,edited,sex,checked]);
  if(observation.identity){
    await observation.recheck(tx);
    await tx.query('INSERT INTO reporter_private.manual_identity(intake_id,generation,person) VALUES ($1,$2,$3)',
      [intakeId,observation.identity.generation,observation.identity.person]);
  }
}

// Review and conversion must agree about the original person and department.
// The current directory and the admission proof's short lifetime are not a
// source of historical details. Never serialize this private join as a row.
const originalManualContact=`i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
      AND i.manual_actor_principal_id=c.actor_principal_id AND i.manual_reporter_verification->'schema_version'='2'::jsonb
      AND i.manual_reporter_verification->'proof'->'scope'->>'scopeHash'=c.owner_hash
      AND i.manual_reporter_verification->'selection'->>'candidate_ref'=c.selection_ref
      AND i.manual_report_snapshot->'reporter'->'departments'->>0=c.directory_department
      AND i.manual_report_snapshot->'reporter'->>'name'=i.manual_reporter_verification->'proof'->'profile_at_report'->>'display_name'`;

// Pre-045 hand entry has no verification column. Older intakes also need
// neither the private contact table nor a currently enabled directory.
export async function hasDirectoryAdmission(tx:PostgresTransaction,intakeId:string){
  return (await tx.query(`SELECT 1 FROM intake.service_intake i WHERE i.id=$1
    AND to_jsonb(i)->'manual_reporter_verification'->'schema_version'='2'::jsonb`,[intakeId])).rowCount===1;
}

/** Caller checks current Review READ and rechecks the route before returning. */
export async function readManualReviewContact(tx:PostgresTransaction,intakeId:string,journeyId:string):Promise<ManualReviewContact>{
  const row=(await tx.query<ManualReviewContact>(`SELECT p.display_name AS actor_display_name,
      c.report_department,c.contact,c.contact_source,c.contact_edited
    FROM workbench_reporter.manual_report_contact c JOIN intake.service_intake i ON i.id=c.intake_id
    JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.reporter_identity_hash=c.owner_hash
    JOIN pilot_ticket.pilot_principal p ON p.id=c.actor_principal_id
    WHERE i.id=$1 AND j.id=$2 AND ${originalManualContact}
      AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()`,[intakeId,journeyId])).rows[0];
  if(!row)failP2016('NOT_FOUND',404);
  return row;
}

/** Review cards have no ticket profile until conversion. Only the original,
 * retained intake is eligible, and no callback fields leave this projection. */
export async function readManualReviewSex(tx:PostgresTransaction,reviewIds:readonly string[]){
  if(reviewIds.length>100)failP2016();
  type Evidence=NonNullable<WorkbenchDetail['reporter_sex']>;
  const byReview=new Map<string,Evidence>();
  if(!reviewIds.length)return byReview;
  // Legacy verified reports can exist before the optional 088 migration.
  if(!(await tx.query("SELECT 1 WHERE to_regclass('workbench_reporter.manual_report_contact') IS NOT NULL")).rowCount)return byReview;
  const rows=await tx.query<Evidence&{review_id:string}>(`SELECT r.id::text AS review_id,c.reporter_sex AS value,
      'REPORT_SNAPSHOT' AS source,to_char(platform.local_from_epoch_ms(c.captured_epoch_ms),'YYYY-MM-DD HH24:MI:SS') AS captured_at
    FROM intake.manual_review_item r JOIN intake.service_intake i ON i.id=r.service_intake_id
    JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id
    JOIN intake.contact_journey j ON j.id=r.journey_id AND j.origin_intake_id=i.id AND j.reporter_identity_hash=c.owner_hash
    WHERE r.id=ANY($1::uuid[]) AND r.status='PENDING' AND r.linked_ticket_id IS NULL AND j.linked_ticket_id IS NULL
      AND c.reporter_sex IN ('MALE','FEMALE') AND ${originalManualContact}
      AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()`,[reviewIds]);
  for(const {review_id,...sex} of rows.rows)byReview.set(review_id,sex);
  return byReview;
}

/** Only the exact ticket created from this original manual intake may inherit
 * the contact snapshot. A review that later creates the ticket uses this too. */
export async function saveManualTicketProfile(tx:PostgresTransaction,intakeId:string,ticketId:string){
  const result=await tx.query(`WITH clock AS (SELECT platform.physical_epoch_ms() AS stamp)
    INSERT INTO intake.ticket_reporter_profile(ticket_id,source_intake_id,source_provider,source_channel,source_label,
      reporter_identity_hash,state,reporter_name,reporter_department,profile_source,captured_epoch_ms,attempts,
      created_epoch_ms,updated_epoch_ms,reporter_sex,sex_source,sex_captured_epoch_ms)
    SELECT t.id,i.id,i.source_provider,i.source_channel,
      CASE WHEN i.manual_report_snapshot->>'source'='PHONE' THEN '电话代录' ELSE '现场代录' END,
      c.owner_hash,'RESOLVED',i.manual_report_snapshot->'reporter'->>'name',c.directory_department,'REPORT_SNAPSHOT',
      c.captured_epoch_ms,1,clock.stamp,clock.stamp,c.reporter_sex,
      CASE WHEN c.reporter_sex IS NOT NULL THEN 'REPORT_SNAPSHOT' END,
      CASE WHEN c.reporter_sex IS NOT NULL THEN c.captured_epoch_ms END
    FROM workbench_reporter.manual_report_contact c JOIN intake.service_intake i ON i.id=c.intake_id
    JOIN pilot_ticket.ticket t ON t.source_intake_id=i.id JOIN intake.contact_journey j
      ON j.origin_intake_id=i.id AND j.linked_ticket_id=t.id AND j.reporter_identity_hash=c.owner_hash
    CROSS JOIN clock WHERE i.id=$1 AND t.id=$2 AND ${originalManualContact}`,[intakeId,ticketId]);
  if(result.rowCount!==1)failP2016('ACTION_FAILED',503);
}

/** Read only the retained target's public acknowledgement. Neither a new
 * admission grant nor an overwrite with the latest phone is needed. */
export async function authorizeDirectoryReceipt(tx:PostgresTransaction,actor:string,commandId:string,
  service:DirectorySelectionService|null,guard:Guard){
  if(!service)failP2016('FORBIDDEN',403);
  const row=(await tx.query<SavedReporterChoice&{owner_hash:string}>(`SELECT c.directory_version,c.person_ref,
    c.department_ref,c.relationship_ref,c.selection_ref,c.owner_hash
    FROM pilot_ticket.ticket_command_receipt r JOIN intake.service_intake i ON i.manual_command_receipt_id=r.id
    JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id AND c.actor_principal_id=i.manual_actor_principal_id
    JOIN intake.contact_journey j ON j.origin_intake_id=i.id AND j.reporter_identity_hash=c.owner_hash
    WHERE r.command_scope=$1 AND r.actor_principal_id=$2 AND i.manual_actor_principal_id=$2 AND r.client_command_id=$3
      AND r.command_type='WORKBENCH_MANUAL_REPORT' AND r.state='COMMITTED' AND r.result_snapshot->>'intake_id'=i.id::text
      AND i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'
      AND i.manual_reporter_verification->'schema_version'='2'::jsonb
      AND i.manual_reporter_verification->'proof'->'scope'->>'scopeHash'=c.owner_hash
      AND i.manual_reporter_verification->'selection'->>'candidate_ref'=c.selection_ref
      AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms)>platform.physical_epoch_ms()`,
    ['P2_016:'+actor,actor,commandId])).rows[0];
  if(!row)failP2016('FORBIDDEN',403);
  const {owner_hash,...choice}=row;
  const access=await service.authorizeSaved(tx,actor,choice,guard);
  if(access.owner_hash!==owner_hash)failP2016('FORBIDDEN',403);
}
