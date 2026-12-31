import {formalSchema} from './platform/formal-database.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';

export const reporterSyncMigration='reporter_sync/086_manual_reporter_sync';
export const reporterSyncChecksum='d459f426b1fcd19b929990429c166bdd8aadd18af731afc3e4d88a447d13a989';

export async function reporterSyncSignature(tx:PostgresTransaction) {
  const row=await readCatalogRow<{digest:string}>(tx,`SELECT encode(sha256(convert_to(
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
      FROM pg_index i WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready
    )) ORDER BY c.relname COLLATE "C")::text,'UTF8')),'hex') AS digest
    FROM pg_class c WHERE c.relnamespace=to_regnamespace('reporter_sync')
      AND c.relname IN ('operation','request','migration') AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relrowsecurity AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
    HAVING count(*)=3`,[]);
  if(!row?.digest)throw Error('REPORTER_SYNC_SCHEMA_DRIFT');
  return row.digest;
}

export async function requireReporterSyncSchema(tx:PostgresTransaction) {
  if(formalSchema(tx))return;

  const digest=await reporterSyncSignature(tx);
  const receipt=await tx.query(`SELECT 1 FROM reporter_sync.migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
    AND (SELECT count(*) FROM reporter_sync.migration)=1`,[reporterSyncMigration,reporterSyncChecksum,digest]);
  if(receipt.rowCount!==1)throw Error('REPORTER_SYNC_SCHEMA_DRIFT');
}
