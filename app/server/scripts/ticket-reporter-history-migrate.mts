import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {historyMigration as id,historyChecksum as checksum,historySignature,requireHistorySchema} from '../src/ticket-reporter-history-schema.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {reporterProfileVersion} from '../src/ticket-reporter-sex.mjs';
import {migrationConnection} from './migration-database.mjs';

// This optional maintenance schema does not change the v4, 067 or 081 contracts.
// The audit stores internal references and write versions, never the original profile.
const sql=`CREATE SCHEMA reporter_history;
CREATE TABLE reporter_history.migration (
  migration_id text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  catalog_sha256 text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
CREATE TABLE reporter_history.batch (
  batch_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  approval_id uuid NOT NULL UNIQUE,
  baseline text NOT NULL,
  scope_digest text NOT NULL CHECK(length(scope_digest)=64),
  plan_digest text NOT NULL CHECK(length(plan_digest)=64),
  dictionary_revision bigint NOT NULL CHECK(dictionary_revision>0),
  total integer NOT NULL CHECK(total BETWEEN 1 AND 100),
  eligible integer NOT NULL CHECK(eligible BETWEEN 0 AND total),
  created_epoch_ms bigint NOT NULL,
  rollback_actor_id uuid,
  rollback_approval_id uuid UNIQUE,
  rollback_epoch_ms bigint,
  CHECK(num_nonnulls(rollback_actor_id,rollback_approval_id,rollback_epoch_ms) IN (0,3)),
  CHECK(rollback_approval_id IS DISTINCT FROM approval_id)
);
CREATE TABLE reporter_history.item (
  batch_id uuid NOT NULL REFERENCES reporter_history.batch(batch_id) ON DELETE RESTRICT,
  ticket_id uuid NOT NULL,
  source_intake_id uuid NOT NULL,
  evidence_digest text NOT NULL CHECK(length(evidence_digest)=64),
  outcome text NOT NULL DEFAULT 'PENDING' CHECK(outcome IN ('PENDING','APPLIED','CONFLICT','INELIGIBLE')),
  processed_epoch_ms bigint,
  write_transaction xid8,
  write_epoch_ms bigint,
  rollback_result text CHECK(rollback_result IN ('REVERTED','PRESERVED')),
  rollback_epoch_ms bigint,
  PRIMARY KEY(batch_id,ticket_id),
  CHECK((outcome='PENDING')=(processed_epoch_ms IS NULL)),
  CHECK((outcome='APPLIED')=(write_transaction IS NOT NULL)),
  CHECK((outcome='APPLIED')=(write_epoch_ms IS NOT NULL)),
  CHECK((rollback_result IS NULL)=(rollback_epoch_ms IS NULL)),
  CHECK(rollback_result IS NULL OR outcome='APPLIED')
);`;


export async function migrateReporterHistory({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('REPORTER_HISTORY_INPUT_INVALID');
  if(createHash('sha256').update(sql).digest('hex')!==checksum)throw Error('REPORTER_HISTORY_SOURCE_INVALID');
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)
        throw Error('REPORTER_HISTORY_WRONG_DATABASE');
      if(mode==='apply')await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
      if(await reporterProfileVersion(tx)!=='081')throw Error('REPORTER_HISTORY_BASELINE_REQUIRED');
      if((await tx.query("SELECT 1 WHERE to_regnamespace('reporter_history') IS NOT NULL")).rowCount){
        await requireHistorySchema(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      await tx.query(`INSERT INTO reporter_history.migration VALUES ($1,$2,$3,platform.physical_epoch_ms())`,
        [id,checksum,await historySignature(tx)]);
      await requireHistorySchema(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('REPORTER_HISTORY_INPUT_INVALID');
    console.log(JSON.stringify(await migrateReporterHistory({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^REPORTER_HISTORY_[A-Z_]+$/u.test(error.message)?error.message:'REPORTER_HISTORY_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
