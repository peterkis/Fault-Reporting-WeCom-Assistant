import {formalSchema} from './platform/formal-database.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {WorkbenchDetail} from '../../../contracts/web01_workbench_contracts.js';

export const REPORTER_SEX_MIGRATION = 'workbench_reporter/081_ticket_reporter_sex';
export const REPORTER_SEX_SHA256 = 'bdb51fbf86ad9f65c277bb4252c3ec0b2905440e2169d5e83036f95c050954b0';
const legacyColumns = "ticket_id:uuid!,source_intake_id:uuid!,source_provider:text!,source_channel:text!,source_label:text!,source_bot_id:text,reporter_identity_hash:text!,state:text!='PENDING'::text,reporter_name:text,reporter_department:text,profile_source:text,captured_epoch_ms:bigint,attempts:integer!=0,next_attempt_epoch_ms:bigint,lease_token:uuid,lease_until_epoch_ms:bigint,created_epoch_ms:bigint!,updated_epoch_ms:bigint!";
const extendedColumns = legacyColumns+',reporter_sex:text,sex_source:text,sex_captured_epoch_ms:bigint';
// PG18 renders the validated CHECK, PK and FK definitions under the pinned catalog path.
// Include names and definitions, so even a same-name CHECK (true) fails readiness.
const legacyFingerprint = '3bc0ab62e3a595a1714bb0b8029a78b216f6b474d7e3c670bddc758c44c0ccc1';
const extendedFingerprint = '7d90f671cbe947dc2c712736c8863d9c7df628bcd72f27e01c13c6ef8c6a8948';

type Shape = {valid:boolean;columns:string;fingerprint:string;occupied:boolean;registered:boolean;origin:string|null};
export async function reporterProfileVersion(tx:PostgresTransaction):Promise<'067'|'081'|null>{
  if(formalSchema(tx))return '081';

  const shape = await readCatalogRow<Shape>(tx,String.raw`SELECT EXISTS(SELECT 1 FROM platform.schema_migration WHERE migration_id='067_ticket_reporter_profiles'
    AND checksum_sha256='81f97cb090fc589586cad947ccd2f0a0b7bab8aa5e13d54dec149cec1470d135'
    AND applied_at=platform.local_from_epoch_ms(applied_epoch_ms))
  AND NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=c.oid AND (NOT convalidated OR NOT conenforced OR condeferrable))
  AND c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
  AND EXISTS(SELECT 1 FROM pg_index i WHERE i.indexrelid=to_regclass('intake.ticket_reporter_profile_due')
    AND i.indrelid=c.oid AND i.indisvalid AND i.indisready AND i.indislive
    AND pg_get_indexdef(i.indexrelid)=$index$CREATE INDEX ticket_reporter_profile_due ON intake.ticket_reporter_profile USING btree (next_attempt_epoch_ms, ticket_id) WHERE (state = ANY (ARRAY['PENDING'::text, 'PARTIAL'::text]))$index$)
  AND EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND t.tgenabled='O'
    AND pg_get_triggerdef(t.oid)='CREATE TRIGGER ticket_reporter_profile_source_immutable BEFORE UPDATE ON intake.ticket_reporter_profile FOR EACH ROW EXECUTE FUNCTION intake.guard_ticket_reporter_profile_source()')
    AS valid,
  (SELECT encode(sha256(convert_to(string_agg(conname||':'||pg_get_constraintdef(oid),E'\n' ORDER BY conname COLLATE "C"),'UTF8')),'hex')
    FROM pg_constraint WHERE conrelid=c.oid AND contype<>'n' AND convalidated AND conenforced AND NOT condeferrable) AS fingerprint,
  (SELECT string_agg(attname||':'||format_type(atttypid,atttypmod)||CASE WHEN attnotnull THEN '!' ELSE '' END||
          COALESCE('='||pg_get_expr(adbin,adrelid),''),',' ORDER BY attnum)
    FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid=attrelid AND adnum=attnum
    WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped) AS columns,
  to_regnamespace('workbench_reporter') IS NOT NULL AS occupied,
  to_regclass('workbench_reporter.schema_migration') IS NOT NULL AS registered,
  (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=to_regclass('pilot_ticket.ticket')
     AND conname='ticket_reporter_origin' AND convalidated AND conenforced AND NOT condeferrable) AS origin
FROM pg_class c WHERE c.oid=to_regclass('intake.ticket_reporter_profile')`,[]);
  if(!shape?.valid)return null;
  if(!shape.occupied && !shape.registered && shape.origin===null &&
      shape.columns===legacyColumns && shape.fingerprint===legacyFingerprint)return '067';
  if(!shape.registered || shape.origin!=='UNIQUE (id, source_intake_id)' ||
      shape.columns!==extendedColumns || shape.fingerprint!==extendedFingerprint)return null;
  const marker = await tx.query(`SELECT 1 FROM workbench_reporter.schema_migration m
    JOIN platform.schema_migration base ON base.migration_id='067_ticket_reporter_profiles'
    WHERE m.migration_id=$1 AND m.checksum_sha256=$2 AND m.applied_epoch_ms>=base.applied_epoch_ms
      AND (SELECT count(*) FROM workbench_reporter.schema_migration)=1
      AND EXISTS(SELECT 1 FROM pg_class WHERE oid='workbench_reporter.schema_migration'::regclass
        AND relkind='r' AND relpersistence='p' AND NOT relrowsecurity)
      AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='workbench_reporter.schema_migration'::regclass
        AND contype='p' AND conkey='{1}' AND convalidated AND conenforced AND NOT condeferrable)
      AND (SELECT array_agg(attname::text||':'||format_type(atttypid,atttypmod) ORDER BY attnum)
        = ARRAY['migration_id:text','checksum_sha256:text','applied_epoch_ms:bigint'] AND bool_and(attnotnull)
        FROM pg_attribute WHERE attrelid='workbench_reporter.schema_migration'::regclass AND attnum>0 AND NOT attisdropped)`,
    [REPORTER_SEX_MIGRATION,REPORTER_SEX_SHA256]);
  return marker.rowCount===1?'081':null;
}

type Evidence = NonNullable<WorkbenchDetail['reporter_sex']>;

// Caller owns the authorized transaction and verifies the source identity. This does not
// infer a value from the current directory, replace evidence or create a new profile.
export async function fillTicketReporterSex(tx:PostgresTransaction, input:{
  ticketId:string; intakeId:string; identityHash:string; value:Evidence['value']; source:Evidence['source'];
  capturedEpochMs:string|null;
}, enabled=false){
  if(enabled!==true)return 'DISABLED';
  if(!['REPORT_SNAPSHOT','LATER_LOOKUP'].includes(input.source)||input.capturedEpochMs===null)throw Error('TICKET_REPORTER_SEX_EVIDENCE_INVALID');
  if(await reporterProfileVersion(tx)!=='081')throw Error('TICKET_REPORTER_SEX_SCHEMA_REQUIRED');
  const result=await tx.query(`UPDATE intake.ticket_reporter_profile p
    SET reporter_sex=$4,sex_source=$5,sex_captured_epoch_ms=$6,
        updated_epoch_ms=GREATEST(p.updated_epoch_ms,platform.physical_epoch_ms())
    FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id
    WHERE p.ticket_id=$1 AND p.source_intake_id=$2 AND p.reporter_identity_hash=$3 AND p.reporter_sex IS NULL
      AND i.id=p.source_intake_id AND i.source_provider=p.source_provider AND i.source_channel=p.source_channel
      AND i.source_bot_id IS NOT DISTINCT FROM p.source_bot_id
      AND j.linked_ticket_id=p.ticket_id AND j.reporter_identity_hash=p.reporter_identity_hash`,
    [input.ticketId,input.intakeId,input.identityHash,input.value,input.source,input.capturedEpochMs]);
  return result.rowCount===1?'FILLED':'UNCHANGED';
}

// The authorized item is rechecked by the detail projection after this read.
export async function readTicketReporterSex(tx:PostgresTransaction,ticketId:string,intakeId:string):Promise<Evidence|null>{
  const version=await reporterProfileVersion(tx);
  if(version==='067')return null;
  if(version!=='081')throw Error('TICKET_REPORTER_SEX_SCHEMA_REQUIRED');
  const result=await tx.query<Evidence>(`SELECT p.reporter_sex AS value,p.sex_source AS source,
      to_char(platform.local_from_epoch_ms(p.sex_captured_epoch_ms),'YYYY-MM-DD HH24:MI:SS') AS captured_at
    FROM intake.ticket_reporter_profile p JOIN pilot_ticket.ticket t ON t.id=p.ticket_id AND t.source_intake_id=p.source_intake_id
    WHERE p.ticket_id=$1 AND p.source_intake_id=$2 AND p.reporter_sex IS NOT NULL
      AND p.sex_source IN ('REPORT_SNAPSHOT','LATER_LOOKUP') AND p.sex_captured_epoch_ms IS NOT NULL`,[ticketId,intakeId]);
  return result.rows[0]??null;
}
