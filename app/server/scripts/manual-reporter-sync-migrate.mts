import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {reporterSyncMigration as id,reporterSyncChecksum as checksum,reporterSyncSignature,requireReporterSyncSchema} from '../src/manual-reporter-sync-schema.mjs';
import {migrationConnection} from './migration-database.mjs';
import {validateThirdPartyStaffDirectoryCatalog} from './p2-007-migrate.mjs';

// 036 is still the only ledger for actual attempts. Keep the queue, authorization
// references and change counts outside its frozen inventory of six tables.
const sql=`CREATE SCHEMA reporter_sync;
CREATE TABLE reporter_sync.migration (
  migration_id text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  catalog_sha256 text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
CREATE TABLE reporter_sync.operation (
  run_id uuid PRIMARY KEY DEFAULT uuidv7(),
  source_scope text NOT NULL CHECK(source_scope ~ '^workbench-reporter:[a-f0-9]{64}$'),
  requested_at timestamp NOT NULL,
  trigger_kind text NOT NULL CHECK(trigger_kind IN ('MANUAL','SCHEDULED')),
  operator_name text CHECK(length(operator_name) BETWEEN 1 AND 32),
  authority_id uuid,
  withdrawn_at timestamp,
  added integer CHECK(added>=0),
  changed integer CHECK(changed>=0),
  removed integer CHECK(removed>=0),
  CHECK((trigger_kind='MANUAL')=(operator_name IS NOT NULL)),
  CHECK(trigger_kind='MANUAL' OR (authority_id IS NULL AND withdrawn_at IS NULL)),
  CHECK(authority_id IS NULL OR withdrawn_at IS NULL),
  CHECK(num_nonnulls(added,changed,removed) IN (0,3))
);
CREATE UNIQUE INDEX one_queued_per_scope ON reporter_sync.operation(source_scope)
  WHERE trigger_kind='MANUAL' AND authority_id IS NULL AND withdrawn_at IS NULL;
CREATE INDEX recent_runs ON reporter_sync.operation(source_scope,requested_at DESC,run_id DESC);
CREATE TABLE reporter_sync.request (
  run_id uuid NOT NULL REFERENCES reporter_sync.operation(run_id),
  request_id uuid NOT NULL DEFAULT uuidv7(),
  principal_id uuid NOT NULL,
  command_id uuid NOT NULL,
  session_id uuid NOT NULL,
  expires_epoch_ms bigint NOT NULL,
  idle_ttl_ms integer NOT NULL CHECK(idle_ttl_ms BETWEEN 60000 AND 86400000),
  role_revision xid NOT NULL,
  requested_at timestamp NOT NULL,
  PRIMARY KEY(principal_id,command_id),
  UNIQUE(run_id,request_id)
);
ALTER TABLE reporter_sync.operation ADD CONSTRAINT same_run_authority
  FOREIGN KEY (run_id,authority_id) REFERENCES reporter_sync.request(run_id,request_id);`;

export async function migrateReporterSync({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('REPORTER_SYNC_INPUT_INVALID');
  if(createHash('sha256').update(sql).digest('hex')!==checksum)throw Error('REPORTER_SYNC_SOURCE_INVALID');
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)
        throw Error('REPORTER_SYNC_WRONG_DATABASE');
      if(mode==='apply')await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
      if((await tx.query(`SELECT 1 FROM platform.schema_migration
        WHERE migration_id IN ('035_p2_016_workbench_wecom_auth','036_p2_007_third_party_staff_directory')`)).rowCount!==2)
        throw Error('REPORTER_SYNC_BASELINE_REQUIRED');
      await validateThirdPartyStaffDirectoryCatalog(tx);
      if((await tx.query("SELECT 1 WHERE to_regnamespace('reporter_sync') IS NOT NULL")).rowCount){
        await requireReporterSyncSchema(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      await tx.query('INSERT INTO reporter_sync.migration VALUES ($1,$2,$3,platform.physical_epoch_ms())',
        [id,checksum,await reporterSyncSignature(tx)]);
      await requireReporterSyncSchema(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('REPORTER_SYNC_INPUT_INVALID');
    console.log(JSON.stringify(await migrateReporterSync({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^REPORTER_SYNC_[A-Z_]+$/u.test(error.message)?error.message:'REPORTER_SYNC_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
