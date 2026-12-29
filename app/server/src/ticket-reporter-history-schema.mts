import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import {readCatalogRow} from './platform/postgres-catalog.mjs';

export const historyMigration='reporter_history/085_historical_reporter_sex';
export const historyChecksum='643bcf3249d468c8081cdbe63fed0d667d27ec116f8aa557e9c1e5fd7ca354cb';

export async function historySignature(tx:PostgresTransaction) {
  const row=await readCatalogRow<{digest:string}>(tx,`SELECT encode(sha256(convert_to(
    jsonb_agg(jsonb_build_object('table',c.relname,'columns',(
      SELECT jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
        pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
      FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    ),'constraints',(
      SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname COLLATE "C")
      FROM pg_constraint k WHERE k.conrelid=c.oid AND k.convalidated AND k.conenforced AND NOT k.condeferrable
    )) ORDER BY c.relname COLLATE "C")::text,'UTF8')),'hex') AS digest
    FROM pg_class c WHERE c.relnamespace=to_regnamespace('reporter_history')
      AND c.relname IN ('batch','item','migration') AND c.relkind='r' AND c.relpersistence='p'
      AND NOT c.relrowsecurity AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
    HAVING count(*)=3`,[]);
  if(!row?.digest)throw Error('REPORTER_HISTORY_SCHEMA_DRIFT');
  return row.digest;
}

export async function requireHistorySchema(tx:PostgresTransaction) {
  const digest=await historySignature(tx);
  const receipt=await tx.query(`SELECT 1 FROM reporter_history.migration
    WHERE migration_id=$1 AND checksum_sha256=$2 AND catalog_sha256=$3
    AND (SELECT count(*) FROM reporter_history.migration)=1`,[historyMigration,historyChecksum,digest]);
  if(receipt.rowCount!==1)throw Error('REPORTER_HISTORY_SCHEMA_DRIFT');
}
