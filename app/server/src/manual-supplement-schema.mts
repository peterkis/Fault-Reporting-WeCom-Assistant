import {formalSchema} from './platform/formal-database.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';

export const manualSupplementMigration='workbench_reporter/089_manual_supplement';
export const manualSupplementChecksum='f61ec4ea35687843105bb19a6a963ce906bf43a4fe255008b6e7ae593fc4fc01';
export const manualSupplementPresent="to_regclass('workbench_reporter.manual_supplement') IS NOT NULL";

export async function hasManualSupplements(tx:PostgresTransaction){
  if(formalSchema(tx))return true;

  return (await tx.query<{present:boolean}>(`SELECT ${manualSupplementPresent} AS present`)).rows[0]?.present===true;
}

export async function requireManualSupplements(tx:PostgresTransaction){
  if(formalSchema(tx))return;

  const q=await tx.query(`SELECT 1 FROM workbench_reporter.supplement_migration m
    WHERE migration_id=$1 AND checksum_sha256=$2 AND (SELECT count(*) FROM workbench_reporter.supplement_migration)=1
      AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='intake.web_media_upload'::regclass
        AND tgname='web_media_identity_guard' AND tgenabled='O'
        AND tgfoid='intake.guard_web_media_identity()'::regprocedure
        AND encode(sha256(convert_to(pg_get_functiondef(tgfoid),'UTF8')),'hex')=m.guard_sha256)
      AND (SELECT count(*) FROM pg_constraint WHERE conrelid='intake.web_media_upload'::regclass
        AND conname IN ('web_media_binding_state','manual_media_target','manual_media_submission_fk',
                        'manual_media_ticket_fk','web_media_submission_intake_fk')
        AND convalidated AND conenforced)=5
      AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='workbench_reporter.manual_supplement'::regclass
        AND conname='manual_supplement_command' AND contype='u' AND convalidated AND conenforced)`,
    [manualSupplementMigration,manualSupplementChecksum]);
  if(q.rowCount!==1)throw Error('MANUAL_SUPPLEMENT_SCHEMA_DRIFT');
}
