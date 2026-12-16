import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createPostgresPool, type PostgresTransaction} from '../src/platform/postgres-pool.mjs';
import {readCatalogRow} from '../src/platform/postgres-catalog.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {releaseMigrationReceipts} from '../src/yxx-current-migration-catalog.mjs';
import {migrationConnection, type MigrationDatabase} from './migration-database.mjs';
import {claimIndexesSchemaReady} from './skip-locked-claims-migrate.mjs';
import {RETURN_TO_DISPATCH_MIGRATION_ID, RETURN_FOLLOW_UP_COMPATIBILITY_MIGRATION_ID} from './ticket-return-to-dispatch-migrate.mjs';
import {FOLLOW_UP_MIGRATION_ID} from './workbench-follow-up-schedules-migrate.mjs';
import {
  WORKBENCH_READ_INDEXES_MIGRATION_ID as id, hasWorkbenchReadIndexObjects,
  lockWorkbenchReadIndexes, workbenchReadIndexes,
} from './workbench-read-index-receipt.mjs';

export {id as WORKBENCH_READ_INDEXES_MIGRATION_ID};
type Reader = Pick<PostgresTransaction, 'query'>;
type Mode = 'check' | 'apply' | 'rollback';
type Receipt = {migration_id:string; checksum_sha256:string; applied_epoch_ms:string; time_pair:boolean};
interface State {
  receipts: Receipt[] | null;
  objects: {qualified:string; oid:string; exact:boolean}[];
}

const checksum = 'efc617e88e585d43e40a792c6722cf6562f010785e15e7d62804f1422172b08c';
// SHA-256 of JSON.stringify([...releaseMigrationReceipts('CURRENT_V3_62')]).
// Pin the v3 set at runtime without reading every migration on each readiness probe.
const predecessorHash = 'd10bd70d8c00cab2497831be11f36423959102e792bc38532af1c27bfcc00fc2';
const targets = JSON.stringify(workbenchReadIndexes.map(({table:parent,qualified,definition})=>({parent,qualified,definition})));
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function migrationBody() {
  const bytes = readFileSync(new URL('../../../database/migrations/'+id+'.sql', import.meta.url));
  const body = /^BEGIN;\s*([\s\S]+?)\s*COMMIT;\s*$/u.exec(bytes.toString('utf8'))?.[1];
  if (!body || hash(bytes)!==checksum) throw Error('WORKBENCH_READ_INDEX_SOURCE_INVALID');
  const previous = releaseMigrationReceipts('CURRENT_V3_62');
  if (previous.size!==48 || hash(JSON.stringify([...previous]))!==predecessorHash)
    throw Error('WORKBENCH_READ_INDEX_PREREQUISITE_MISSING');
  return body;
}

async function state(tx: Reader, inspectPredecessors = false) {
  const row = await readCatalogRow<State>(tx, `
    SELECT CASE WHEN $3::boolean OR EXISTS (SELECT 1 FROM platform.schema_migration WHERE migration_id=$1)
      THEN (SELECT pg_catalog.json_agg(m ORDER BY m.migration_id COLLATE "C") FROM (
        SELECT migration_id,checksum_sha256,applied_epoch_ms::text AS applied_epoch_ms,
          applied_at=platform.local_from_epoch_ms(applied_epoch_ms) AS time_pair
        FROM platform.schema_migration LIMIT 50
      ) m) END AS receipts,
      COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object(
        'qualified', spec.qualified, 'oid', cls.oid::text,
        'exact', COALESCE(cls.relkind='i' AND cls.relpersistence='p' AND idx.indisvalid
          AND idx.indisready AND idx.indislive AND NOT idx.indisunique
          AND idx.indrelid=pg_catalog.to_regclass(spec.parent)
          AND pg_catalog.pg_get_indexdef(idx.indexrelid)=spec.definition,false)
      ) ORDER BY spec.qualified),'[]') AS objects
    FROM pg_catalog.jsonb_to_recordset($2::jsonb) AS spec(qualified text, parent text, definition text)
    JOIN pg_catalog.pg_class cls ON cls.oid=pg_catalog.to_regclass(spec.qualified)
    LEFT JOIN pg_catalog.pg_index idx ON idx.indexrelid=cls.oid`,[id,targets,inspectPredecessors]);
  if (!row) throw Error('WORKBENCH_READ_INDEX_STATE_MISSING');
  return row;
}

function hasPredecessors(row: State) {
  const previous = row.receipts?.filter(entry=>entry.migration_id!==id);
  if (previous?.length!==48 || !previous.every(entry=>entry.time_pair)
    || hash(JSON.stringify(previous.map(entry=>[entry.migration_id,entry.checksum_sha256])))!==predecessorHash) return false;

  // After 049 the return migrator installs 057 instead of 048. The clock can tie within a millisecond.
  const epoch = (migrationId:string) => previous.find(entry=>entry.migration_id===migrationId)?.applied_epoch_ms;
  const dispatch = epoch(RETURN_TO_DISPATCH_MIGRATION_ID);
  const followUp = epoch(FOLLOW_UP_MIGRATION_ID);
  const compatibility = epoch(RETURN_FOLLOW_UP_COMPATIBILITY_MIGRATION_ID);
  return dispatch!==undefined && followUp!==undefined && compatibility!==undefined
    && BigInt(dispatch)<=BigInt(followUp) && BigInt(followUp)<=BigInt(compatibility);
}

function ownsIndexes(row: State) {
  const markers = row.receipts?.filter(entry=>entry.migration_id===id);
  return markers?.length===1 && markers[0]?.checksum_sha256===checksum && markers[0].time_pair
    && row.objects.length===workbenchReadIndexes.length && row.objects.every(obj=>obj.exact===true);
}

async function ready(tx: Reader, row: State) {
  return ownsIndexes(row) && hasPredecessors(row) && await claimIndexesSchemaReady(tx);
}

export async function workbenchReadIndexesSchemaReady(tx: Reader):Promise<boolean> {
  return ready(tx,await state(tx));
}

export async function workbenchReadIndexesCompatible(tx: Reader):Promise<boolean> {
  const row = await state(tx);
  if (row.receipts===null) return row.objects.length===0;
  return ready(tx,row);
}

export async function migrateWorkbenchReadIndexes({databaseUrl,mode='check',expectedDatabase}:{
  databaseUrl:MigrationDatabase;
  mode?:Mode;
  expectedDatabase?:string;
}) {
  if (!databaseUrl || !['check','apply','rollback'].includes(mode)) throw Error('WORKBENCH_READ_INDEX_ARGUMENT_INVALID');
  const body = migrationBody();
  const pool = createPostgresPool({...migrationConnection(databaseUrl),max:1,application_name:'workbench_read_index_migrator'});
  try {
    const status = await transactionP2016(pool,async tx=>{
      await tx.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout=0; SET LOCAL lock_timeout='3s'");
      if (expectedDatabase !== undefined) {
        const {rows:[actual]} = await tx.query<{name:string}>('SELECT current_database() AS name');
        if (actual?.name!==expectedDatabase) throw Error('WORKBENCH_READ_INDEX_DATABASE_MISMATCH');
      }
      await lockWorkbenchReadIndexes(tx);
      const registry = (await tx.query<{present:boolean}>("SELECT to_regclass('platform.schema_migration') IS NOT NULL AS present")).rows[0];
      if (!registry?.present) {
        if (await hasWorkbenchReadIndexObjects(tx)) throw Error('WORKBENCH_READ_INDEX_TARGET_NAME_OCCUPIED');
        if (mode==='apply') throw Error('WORKBENCH_READ_INDEX_PREREQUISITE_MISSING');
        return mode==='rollback'?'NOT_APPLIED':'PENDING';
      }
      const before = await state(tx,true);
      const installed = before.receipts?.some(entry=>entry.migration_id===id)===true;
      if (installed) {
        if (!ownsIndexes(before)) throw Error('WORKBENCH_READ_INDEX_SCHEMA_DRIFT');
        if (mode!=='rollback') {
          if (!await ready(tx,before)) throw Error('WORKBENCH_READ_INDEX_PREREQUISITE_MISSING');
          return 'NOOP_ALREADY_APPLIED';
        }
      } else {
        if (before.objects.length) throw Error('WORKBENCH_READ_INDEX_TARGET_NAME_OCCUPIED');
        if (mode==='rollback') return 'NOT_APPLIED';
        if (!hasPredecessors(before) || !await claimIndexesSchemaReady(tx)) throw Error('WORKBENCH_READ_INDEX_PREREQUISITE_MISSING');
        if (mode==='check') return 'PENDING';
      }

      // Stop writers in the approved maintenance window. Take the parent tables
      // in a fixed order, then fence the complete ledger before the last checks.
      const lock = installed?'ACCESS EXCLUSIVE':'SHARE';
      await tx.query(`LOCK TABLE intake.deterministic_decision, intake.manual_review_item,
        intake.service_intake, pilot_ticket.ticket_event IN ${lock} MODE`);
      await tx.query('LOCK TABLE platform.schema_migration IN SHARE ROW EXCLUSIVE MODE');
      const locked = await state(tx,true);
      if (JSON.stringify(before.objects)!==JSON.stringify(locked.objects)) throw Error('WORKBENCH_READ_INDEX_SCHEMA_DRIFT');
      if (installed) {
        // Even a byte-identical replacement during the lock wait has a new OID.
        if (!ownsIndexes(locked)) throw Error('WORKBENCH_READ_INDEX_SCHEMA_DRIFT');
        for (const target of workbenchReadIndexes) await tx.query('DROP INDEX '+target.qualified);
        const remaining = await tx.query('SELECT 1 FROM pg_catalog.pg_class WHERE oid=ANY($1::oid[])',[locked.objects.map(obj=>obj.oid)]);
        if (remaining.rows.length || await hasWorkbenchReadIndexObjects(tx)) throw Error('WORKBENCH_READ_INDEX_SCHEMA_DRIFT');
        const removed = await tx.query('DELETE FROM platform.schema_migration WHERE migration_id=$1 AND checksum_sha256=$2',[id,checksum]);
        if (removed.rowCount!==1) throw Error('WORKBENCH_READ_INDEX_SCHEMA_DRIFT');
        return 'ROLLED_BACK';
      }
      if (locked.receipts?.length!==48 || !hasPredecessors(locked) || !await claimIndexesSchemaReady(tx))
        throw Error('WORKBENCH_READ_INDEX_PREREQUISITE_MISSING');
      await tx.query(body);
      await tx.query(`WITH stamp AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch)
        INSERT INTO platform.schema_migration(migration_id,checksum_sha256,applied_at,applied_epoch_ms)
        SELECT $1,$2,platform.local_from_epoch_ms(epoch),epoch FROM stamp`,[id,checksum]);
      if (!await workbenchReadIndexesSchemaReady(tx)) throw Error('WORKBENCH_READ_INDEX_SCHEMA_DRIFT');
      return 'APPLIED';
    });
    return {status,migration_id:id};
  } finally {await pool.end();}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [option='--check',...extra]=process.argv.slice(2);
  const databaseUrl=process.env.PILOT_DATABASE_URL;
  const expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
  try {
    if (!databaseUrl || !expectedDatabase || extra.length || !['--apply','--rollback','--check'].includes(option))
      throw Error('WORKBENCH_READ_INDEX_ARGUMENT_INVALID');
    console.log(JSON.stringify(await migrateWorkbenchReadIndexes({
      databaseUrl,expectedDatabase,mode:option==='--apply'?'apply':option==='--rollback'?'rollback':'check',
    })));
  } catch(error) {
    const code=error instanceof Error && /^WORKBENCH_READ_INDEX_[A-Z_]+$/u.test(error.message)
      ?error.message:'WORKBENCH_READ_INDEX_MIGRATION_FAILED';
    console.error(JSON.stringify({ok:false,error_code:code}));
    process.exitCode=1;
  }
}
