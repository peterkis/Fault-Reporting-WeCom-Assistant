import {formalSchema} from './platform/formal-database.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';
import {reporterProfileVersion} from './ticket-reporter-sex.mjs';

export const manualContactMigration='workbench_reporter/088_private_manual_contact';
export const manualContactChecksum='5bd8784dbd248fb2d79d6b29802c86287c65f0cad13857e02861fdc991a7b2dc';
export const verificationChecksum='345696109308a3534485cca71118858f9f7010c6eaa976d7183352fdfa745dc4';

export async function manualContactBaseline(tx:PostgresTransaction){
  if((await tx.query(`SELECT 1 FROM platform.schema_migration WHERE
       (migration_id='045_workbench_verified_manual_reports' AND checksum_sha256='94408403c330f3bc1e0666cc587c8800625424e9ce0400579d49eeb913362bf3')
    OR (migration_id='051_workbench_verified_manual_report_candidate_ref_check' AND checksum_sha256=$1)`,
    [verificationChecksum])).rowCount!==2||await reporterProfileVersion(tx)!=='081')throw Error('MANUAL_CONTACT_BASELINE_REQUIRED');
  const row=await readCatalogRow<{digest:string}>(tx,`SELECT encode(sha256(convert_to(string_agg(pg_get_constraintdef(c.oid),E'\\n' ORDER BY conname COLLATE "C"),'UTF8')),'hex') AS digest
    FROM pg_constraint c WHERE c.conrelid=to_regclass('intake.service_intake')
      AND c.conname IN ('service_intake_manual_source_check','service_intake_manual_verification_check')
      AND c.convalidated AND c.conenforced AND NOT c.condeferrable HAVING count(*)=2`,[]);
  if(!row?.digest)throw Error('MANUAL_CONTACT_SCHEMA_DRIFT');
  return row.digest;
}

export async function manualContactSignature(tx:PostgresTransaction,verification:string){
  const row=await readCatalogRow<{digest:string}>(tx,`SELECT encode(sha256(convert_to($1::text||
    jsonb_agg(jsonb_build_object('table',c.relname,'columns',(
      SELECT jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
        pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    ),'constraints',(
      SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname COLLATE "C")
      FROM pg_constraint k WHERE k.conrelid=c.oid AND k.convalidated AND k.conenforced AND NOT k.condeferrable
    ),'indexes',(
      SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid) COLLATE "C")
      FROM pg_index i WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready AND i.indislive
    )) ORDER BY c.relname COLLATE "C")::text,'UTF8')),'hex') AS digest
    FROM pg_class c WHERE c.relnamespace=to_regnamespace('workbench_reporter')
      AND c.relname IN ('manual_report_contact','contact_migration') AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relrowsecurity AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
    HAVING count(*)=2`,[verification]);
  if(!row?.digest)throw Error('MANUAL_CONTACT_SCHEMA_DRIFT');
  return row.digest;
}

export async function requireManualContact(tx:PostgresTransaction){
  if(formalSchema(tx))return;

  const digest=await manualContactSignature(tx,await manualContactBaseline(tx));
  const receipt=await tx.query(`SELECT 1 FROM workbench_reporter.contact_migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
      AND (SELECT count(*) FROM workbench_reporter.contact_migration)=1`,[manualContactMigration,manualContactChecksum,digest]);
  if(receipt.rowCount!==1)throw Error('MANUAL_CONTACT_SCHEMA_DRIFT');
}
