import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {reporterContactsMigration as id,reporterContactsChecksum as checksum,
  reporterContactsSignature,requireReporterContacts} from '../src/manual-reporter-contacts.mjs';
import {migrationConnection} from './migration-database.mjs';

const sql=`CREATE SCHEMA reporter_private;
REVOKE ALL ON SCHEMA reporter_private FROM PUBLIC;
CREATE TABLE reporter_private.migration (
 migration_id text PRIMARY KEY, checksum_sha256 text NOT NULL, catalog_sha256 text NOT NULL, applied_epoch_ms bigint NOT NULL
);
CREATE TABLE reporter_private.contact (
 source_scope text NOT NULL REFERENCES directory.current_snapshot(source_scope) ON DELETE CASCADE
  CHECK (source_scope ~ '^workbench-reporter:[0-9a-f]{64}$'),
 snapshot_version text NOT NULL CHECK (snapshot_version ~ '^[0-9a-f]{64}$'),
 person text NOT NULL, phone_box text,
 PRIMARY KEY(source_scope,person),
 CHECK (phone_box IS NULL OR length(phone_box) BETWEEN 48 AND 160)
);
CREATE TABLE reporter_private.gender (
 source_scope text NOT NULL CHECK (source_scope ~ '^workbench-reporter:[0-9a-f]{64}$'),
 person text NOT NULL, employee text NOT NULL, dictionary text NOT NULL,
 state text NOT NULL CHECK (state IN ('PENDING','KNOWN','EMPTY','UNKNOWN_CODE','ERROR')),
 box text, observed_ms bigint, retry_ms bigint, attempts int NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 10),
 requested_ms bigint, lease_ms bigint,
 PRIMARY KEY(source_scope,person),
 CHECK ((state='KNOWN' AND box IS NOT NULL AND length(box) BETWEEN 40 AND 160 AND observed_ms IS NOT NULL AND retry_ms IS NULL)
   OR (state<>'KNOWN' AND box IS NULL)),
 CHECK ((state IN ('ERROR','EMPTY'))=(retry_ms IS NOT NULL))
);
CREATE INDEX reporter_gender_due ON reporter_private.gender(source_scope,requested_ms) WHERE requested_ms IS NOT NULL;
CREATE TABLE reporter_private.intake_hint (
 intake_id uuid PRIMARY KEY REFERENCES intake.service_intake(id) ON DELETE CASCADE,
 source_scope text NOT NULL, person text NOT NULL, employee text NOT NULL,
 expires_ms bigint NOT NULL,
 FOREIGN KEY(source_scope,person) REFERENCES reporter_private.gender(source_scope,person) ON DELETE CASCADE
);`;

export async function migrateReporterContacts({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('REPORTER_PRIVATE_INVALID');
  if(createHash('sha256').update(sql).digest('hex')!==checksum)throw Error('REPORTER_PRIVATE_SOURCE_INVALID');
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)
        throw Error('REPORTER_PRIVATE_WRONG_DATABASE');
      if(mode==='apply')await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
      if(!(await tx.query(`SELECT 1 FROM platform.schema_migration
        WHERE migration_id='036_p2_007_third_party_staff_directory'
          AND to_regclass('directory.current_snapshot') IS NOT NULL AND to_regclass('intake.service_intake') IS NOT NULL`)).rowCount)
        throw Error('REPORTER_PRIVATE_BASELINE_REQUIRED');
      if((await tx.query("SELECT 1 WHERE to_regnamespace('reporter_private') IS NOT NULL")).rowCount){
        await requireReporterContacts(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      await tx.query('INSERT INTO reporter_private.migration VALUES ($1,$2,$3,platform.physical_epoch_ms())',
        [id,checksum,await reporterContactsSignature(tx)]);
      await requireReporterContacts(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('REPORTER_PRIVATE_INVALID');
    console.log(JSON.stringify(await migrateReporterContacts({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^REPORTER_PRIVATE_[A-Z_]+$/u.test(error.message)?error.message:'REPORTER_PRIVATE_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
