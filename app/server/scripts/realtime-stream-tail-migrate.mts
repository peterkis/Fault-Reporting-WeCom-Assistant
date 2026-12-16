import {requireWorkbenchReadIndexesRemoved} from './workbench-read-index-receipt.mjs';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {createPostgresPool, type PostgresTransaction} from '../src/platform/postgres-pool.mjs';
import {migrationConnection, type MigrationDatabase} from './migration-database.mjs';

export const REALTIME_STREAM_TAIL_MIGRATION_ID = '078_realtime_stream_tail';
const migrationId = REALTIME_STREAM_TAIL_MIGRATION_ID;
const indexRelation = 'conversation_realtime_stream_tail_idx';
const indexName = 'conversation.' + indexRelation;
type Mode = 'check' | 'apply' | 'rollback';

async function migrationSource() {
  const sql = await readFile(new URL(`../../../database/migrations/${migrationId}.sql`, import.meta.url), 'utf8');
  const parts = /^BEGIN;\s*([\s\S]+?)\s+(DO \$contract\$[\s\S]+?\$contract\$;)\s*COMMIT;\s*$/u.exec(sql);
  const ddl = parts?.[1], contract = parts?.[2];
  const failurePredicate = contract && /^DO \$contract\$\s*BEGIN\s+IF ([\s\S]+?) THEN\s+RAISE EXCEPTION/u.exec(contract)?.[1];
  const indexLookup = `to_regclass('${indexName}')`;
  const parentLookup = "to_regclass('conversation.realtime_event')";
  if (!ddl || !failurePredicate?.includes(indexLookup) || !failurePredicate.includes(parentLookup)) throw Error('REALTIME_STREAM_TAIL_MIGRATION_INVALID');
  const checksum = createHash('sha256').update(sql).digest('hex');
  return {ddl, checksum, failurePredicate:failurePredicate.replace(indexLookup,'target.oid').replace(parentLookup,'parent.oid')};
}

async function snapshot(tx: PostgresTransaction, source: Awaited<ReturnType<typeof migrationSource>>, relation = indexRelation) {
  const {rows:[state]} = await tx.query<{receipt_count:number; checksum_sha256:string|null; object_id:number|null; shape_matches:boolean; ready:boolean}>(
    `SELECT checksum_sha256, receipt_count, target.oid AS object_id, shape_matches,
            receipt_count=1 AND checksum_sha256=$3 AND shape_matches AS ready
       FROM (SELECT count(*)::int AS receipt_count, min(checksum_sha256) AS checksum_sha256
               FROM platform.schema_migration WHERE migration_id=$1) AS receipt
       LEFT JOIN pg_catalog.pg_namespace ns ON ns.nspname='conversation'
       LEFT JOIN pg_catalog.pg_class target ON target.relnamespace=ns.oid AND target.relname=$2
       LEFT JOIN pg_catalog.pg_class parent ON parent.relnamespace=ns.oid AND parent.relname='realtime_event'
       CROSS JOIN LATERAL (SELECT NOT (${source.failurePredicate}) AS shape_matches) AS shape`,
    [migrationId,relation,source.checksum]);
  return state;
}

export async function realtimeStreamTailSchemaReady(database: PostgresTransaction): Promise<boolean> {
  const source = await migrationSource();
  const state = await snapshot(database, source);
  return state?.ready === true && state.checksum_sha256 === source.checksum;
}

function ownership(state: Awaited<ReturnType<typeof snapshot>>) {
  if (!state || (state.receipt_count !== 0 && !state.ready)) {
    throw Error('REALTIME_STREAM_TAIL_SCHEMA_DRIFT');
  }
  if (!state.receipt_count && state.object_id !== null) throw Error('REALTIME_STREAM_TAIL_TARGET_NAME_OCCUPIED');
  return {registered: state.ready, objectId: state.object_id};
}

async function requireApplyPrerequisites(tx: PostgresTransaction) {
  const {rows:[missing]} = await tx.query<{name:string}>(`WITH required(relation, columns) AS (VALUES
      ('platform.schema_migration', ARRAY['migration_id','checksum_sha256','applied_at','applied_epoch_ms']),
      ('conversation.realtime_event', ARRAY['stream_name','occurred_at','event_id'])
    ) SELECT CASE WHEN to_regclass(relation) IS NULL THEN relation ELSE relation || '.' || col END AS name
      FROM required CROSS JOIN LATERAL unnest(columns) AS col
      WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
        WHERE attrelid=to_regclass(relation) AND attname=col AND attnum>0 AND NOT attisdropped)
    UNION ALL SELECT signature FROM unnest(ARRAY['platform.physical_epoch_ms()','platform.local_from_epoch_ms(bigint)']) AS signature
      WHERE to_regprocedure(signature) IS NULL LIMIT 1`);
  if (missing) throw Error('REALTIME_STREAM_TAIL_PREREQUISITE_MISSING:'+missing.name);
  const prerequisite = '022_arch_005_asia_shanghai_time_contract';
  if (!(await tx.query('SELECT 1 FROM platform.schema_migration WHERE migration_id=$1 LIMIT 1',[prerequisite])).rowCount) {
    throw Error('REALTIME_STREAM_TAIL_PREREQUISITE_MISSING:'+prerequisite);
  }
}

export async function migrateRealtimeStreamTail({databaseUrl, mode = 'check'}: {databaseUrl: MigrationDatabase; mode?: Mode}) {
  if (!['check', 'apply', 'rollback'].includes(mode)) throw Error('REALTIME_STREAM_TAIL_MODE_INVALID');
  const source = await migrationSource();
  const pool = createPostgresPool({...migrationConnection(databaseUrl), max: 1, application_name: 'realtime_stream_tail_migrator'});
  try {
    return await transactionP2016(pool, async tx => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout=0; SET LOCAL lock_timeout='3s'");
      if (mode === 'apply') await requireApplyPrerequisites(tx);
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [migrationId]);
      if (mode === 'apply') await requireApplyPrerequisites(tx);
      const registry = (await tx.query<{present:boolean; occupied:boolean}>(`SELECT
        count(*) FILTER (WHERE ns.nspname='platform') > 0 AS present,
        count(*) FILTER (WHERE ns.nspname='conversation') > 0 AS occupied
        FROM pg_catalog.pg_class rel JOIN pg_catalog.pg_namespace ns ON ns.oid=rel.relnamespace
        WHERE (ns.nspname,rel.relname) IN (('platform','schema_migration'),('conversation',$1))`, [indexRelation])).rows[0];
      const absent = {status: mode === 'check' ? 'PENDING' : 'NOT_APPLIED', migration_id: migrationId};
      if (!registry?.present) {
        if (mode === 'apply') throw Error('REALTIME_STREAM_TAIL_PREREQUISITE_MISSING:platform.schema_migration');
        if (registry?.occupied) throw Error('REALTIME_STREAM_TAIL_TARGET_NAME_OCCUPIED');
        return absent;
      }
      if (mode==='rollback') await requireWorkbenchReadIndexesRemoved(tx);
      const before = ownership(await snapshot(tx, source));
      if (before.registered && mode !== 'rollback') {
        return {status: 'NOOP_ALREADY_APPLIED', migration_id: migrationId};
      }
      if (!before.registered && mode !== 'apply') return absent;
      if (mode === 'rollback') await tx.query('LOCK TABLE conversation.realtime_event IN ACCESS EXCLUSIVE MODE');
      await tx.query('LOCK TABLE platform.schema_migration IN SHARE ROW EXCLUSIVE MODE');
      if (mode === 'apply') {
        await requireApplyPrerequisites(tx);
        await tx.query('LOCK TABLE conversation.realtime_event IN SHARE MODE');
      }
      const locked = ownership(await snapshot(tx, source));
      if (locked.registered !== before.registered || locked.objectId !== before.objectId) throw Error('REALTIME_STREAM_TAIL_SCHEMA_DRIFT');
      if (mode === 'rollback') {
        const privateName = 'rollback_078_' + randomUUID().replaceAll('-','');
        const qualified = 'conversation.' + privateName;
        await tx.query(`ALTER INDEX ${indexName} RENAME TO ${privateName}`);
        const renamed = await snapshot(tx, source, privateName);
        if (!renamed?.ready || renamed.object_id !== before.objectId) throw Error('REALTIME_STREAM_TAIL_SCHEMA_DRIFT');
        await tx.query(`DROP INDEX ${qualified}`);
        if ((await tx.query('DELETE FROM platform.schema_migration WHERE migration_id=$1 AND checksum_sha256=$2', [migrationId,source.checksum])).rowCount !== 1) throw Error('REALTIME_STREAM_TAIL_SCHEMA_DRIFT');
        return {status: 'ROLLED_BACK', migration_id: migrationId};
      }
      const {rows:[stamp]} = await tx.query<{applied_epoch_ms:string|null; applied_at:string|null}>(`WITH stamp AS MATERIALIZED (
        SELECT platform.physical_epoch_ms() AS applied_epoch_ms
      ) SELECT applied_epoch_ms,platform.local_from_epoch_ms(applied_epoch_ms) AS applied_at FROM stamp`);
      if (!stamp?.applied_at || !stamp.applied_epoch_ms) throw Error('REALTIME_STREAM_TAIL_RECEIPT_TIME_INVALID');
      await tx.query(source.ddl);
      if (!(await snapshot(tx, source))?.shape_matches) throw Object.assign(Error('REALTIME_STREAM_TAIL_SCHEMA_DRIFT'), {code:'23514'});
      await tx.query(`INSERT INTO platform.schema_migration(migration_id,checksum_sha256,applied_at,applied_epoch_ms)
        VALUES ($1,$2,$3,$4)`, [migrationId,source.checksum,stamp.applied_at,stamp.applied_epoch_ms]);
      return {status: 'APPLIED', migration_id: migrationId};
    });
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [arg = '--check', ...extra] = process.argv.slice(2);
  const databaseUrl = process.env.PILOT_DATABASE_URL;
  if (!databaseUrl || extra.length || !['--apply','--check','--rollback'].includes(arg)) throw Error('REALTIME_STREAM_TAIL_ARGUMENT_INVALID');
  console.log(JSON.stringify(await migrateRealtimeStreamTail({databaseUrl, mode: arg === '--apply' ? 'apply' : arg === '--rollback' ? 'rollback' : 'check'})));
}
