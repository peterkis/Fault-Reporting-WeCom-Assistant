import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {manualContactMigration as id,manualContactChecksum,manualContactBaseline,manualContactSignature,
  requireManualContact,verificationChecksum} from '../src/manual-reporter-contact-schema.mjs';
import {migrationConnection} from './migration-database.mjs';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
// Build the forward CHECK from the pinned, unmodified 051 source. Every v1
// predicate stays in force. Only the closed v2 observation admits App identity.
const version="manual_reporter_verification->'schema_version'='1'::jsonb";
const method="manual_reporter_verification->'proof'->>'verification_method'='VERIFIED_DELEGATED_MAPPING'";
const extension=`CREATE TABLE workbench_reporter.contact_migration (
  migration_id text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  catalog_sha256 text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
CREATE TABLE workbench_reporter.manual_report_contact (
  intake_id uuid PRIMARY KEY REFERENCES intake.service_intake(id) ON DELETE RESTRICT,
  actor_principal_id uuid NOT NULL REFERENCES pilot_ticket.pilot_principal(id) ON DELETE RESTRICT,
  owner_hash text NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
  source_scope text NOT NULL CHECK(source_scope ~ '^workbench-reporter:[a-f0-9]{64}$'),
  snapshot_version text NOT NULL CHECK(snapshot_version ~ '^[a-f0-9]{64}$'),
  identity_mode text NOT NULL CHECK(identity_mode IN ('VERIFIED_DELEGATED_MAPPING','VERIFIED_APP_OPENID')),
  application_member_id text NOT NULL CHECK(octet_length(application_member_id) BETWEEN 1 AND 64
    AND application_member_id !~ '[[:cntrl:][:space:]|<>]' AND application_member_id<>'@all'),
  directory_version text NOT NULL CHECK(directory_version ~ '^[A-Za-z0-9_-]{43}$'),
  person_ref text NOT NULL CHECK(person_ref ~ '^[A-Za-z0-9_-]{43}$'),
  department_ref text NOT NULL CHECK(department_ref ~ '^[A-Za-z0-9_-]{43}$'),
  relationship_ref text NOT NULL CHECK(relationship_ref ~ '^[A-Za-z0-9_-]{43}$'),
  selection_ref text NOT NULL CHECK(selection_ref ~ '^[A-Za-z0-9_-]{43}$'),
  directory_department text NOT NULL CHECK(length(directory_department) BETWEEN 1 AND 100 AND directory_department !~ '[[:cntrl:]]'),
  report_department text CHECK(length(report_department) BETWEEN 1 AND 100 AND report_department !~ '[[:cntrl:]]'),
  contact text NOT NULL CHECK(length(contact) BETWEEN 1 AND 100 AND contact !~ '[[:cntrl:]]'),
  contact_source text NOT NULL CHECK(contact_source IN ('DIRECTORY','MANUAL')),
  contact_edited boolean NOT NULL CHECK(NOT contact_edited OR contact_source='MANUAL'),
  reporter_sex text CHECK(reporter_sex IN ('MALE','FEMALE')),
  captured_epoch_ms bigint NOT NULL CHECK(captured_epoch_ms BETWEEN 0 AND 253402271999999)
);`;
async function source(){
  const original=await readFile(new URL('../../../database/migrations/051_workbench_verified_manual_report_candidate_ref_check.sql',import.meta.url),'utf8');
  const body=/^\s*BEGIN;\s*([\s\S]*?)\s*COMMIT;\s*$/u.exec(original)?.[1];
  if(!body||digest(original)!==verificationChecksum||!body.includes(version)||!body.includes(method))throw Error('MANUAL_CONTACT_SOURCE_INVALID');
  const sql=body.replace(version,"manual_reporter_verification->'schema_version' IN ('1'::jsonb,'2'::jsonb)")
    .replace(method,`(${method} OR (manual_reporter_verification->'schema_version'='2'::jsonb
      AND manual_reporter_verification->'proof'->>'verification_method'='VERIFIED_APP_OPENID'))`)+ '\n'+extension;
  if(digest(sql)!==manualContactChecksum)throw Error('MANUAL_CONTACT_SOURCE_INVALID');
  return sql;
}
export async function migrateManualReporterContact({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('MANUAL_CONTACT_INPUT_INVALID');
  const sql=await source();
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)throw Error('MANUAL_CONTACT_WRONG_DATABASE');
      if(mode==='apply'){
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
        await tx.query('LOCK TABLE intake.service_intake IN ACCESS EXCLUSIVE MODE');
      }
      const before=await manualContactBaseline(tx);
      if((await tx.query(`SELECT 1 WHERE to_regclass('workbench_reporter.manual_report_contact') IS NOT NULL
        OR to_regclass('workbench_reporter.contact_migration') IS NOT NULL`)).rowCount){
        await requireManualContact(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      if(before!=='f78f958dea43633bccbb5f0e5dc62276fd559693a4a595f6c129485d405b0622')throw Error('MANUAL_CONTACT_SCHEMA_DRIFT');
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      const signature=await manualContactSignature(tx,await manualContactBaseline(tx));
      await tx.query('INSERT INTO workbench_reporter.contact_migration VALUES ($1,$2,$3,platform.physical_epoch_ms())',
        [id,manualContactChecksum,signature]);
      await requireManualContact(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('MANUAL_CONTACT_INPUT_INVALID');
    console.log(JSON.stringify(await migrateManualReporterContact({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^MANUAL_CONTACT_[A-Z_]+$/u.test(error.message)?error.message:'MANUAL_CONTACT_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
