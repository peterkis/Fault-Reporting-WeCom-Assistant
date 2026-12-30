import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {requireReporterContacts} from '../src/manual-reporter-contacts.mjs';
import {requireManualContact} from '../src/manual-reporter-contact-schema.mjs';
import {identityMigration as id,identityChecksum as checksum,identitySignature,requireIdentityDirectory} from '../src/manual-reporter-identity.mjs';
import {migrationConnection} from './migration-database.mjs';

const sql=`CREATE TABLE reporter_private.identity_migration (
 migration_id text PRIMARY KEY, checksum_sha256 text NOT NULL, catalog_sha256 text NOT NULL, applied_epoch_ms bigint NOT NULL
);
CREATE TABLE reporter_private.identity_candidate (
 source_scope text NOT NULL, person text NOT NULL, employee text NOT NULL,
 generation uuid NOT NULL DEFAULT gen_random_uuid(), owner_hash text NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
 open_box text NOT NULL CHECK(length(open_box) BETWEEN 40 AND 400),
 PRIMARY KEY(source_scope,person), UNIQUE(source_scope,owner_hash),
 FOREIGN KEY(source_scope) REFERENCES directory.current_snapshot(source_scope) ON DELETE CASCADE
);
CREATE TABLE reporter_private.manual_identity (
 intake_id uuid PRIMARY KEY REFERENCES workbench_reporter.manual_report_contact(intake_id) ON DELETE CASCADE,
 generation uuid NOT NULL, person text NOT NULL
);`;

export async function migrateReporterIdentity({databaseUrl,expectedDatabase,mode='check'}:{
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
      await requireReporterContacts(tx);
      await requireManualContact(tx);
      if((await tx.query("SELECT 1 WHERE to_regclass('reporter_private.identity_migration') IS NOT NULL")).rowCount){
        await requireIdentityDirectory(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      if((await tx.query("SELECT 1 WHERE to_regclass('reporter_private.identity_candidate') IS NOT NULL OR to_regclass('reporter_private.manual_identity') IS NOT NULL")).rowCount)
        throw Error('REPORTER_PRIVATE_SCHEMA_DRIFT');
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      await tx.query('INSERT INTO reporter_private.identity_migration VALUES ($1,$2,$3,platform.physical_epoch_ms())',
        [id,checksum,await identitySignature(tx)]);
      await requireIdentityDirectory(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('REPORTER_PRIVATE_INVALID');
    console.log(JSON.stringify(await migrateReporterIdentity({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^REPORTER_PRIVATE_[A-Z_]+$/u.test(error.message)?error.message:'REPORTER_PRIVATE_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
