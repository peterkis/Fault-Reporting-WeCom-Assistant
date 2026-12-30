import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {REPORTER_SEX_MIGRATION as id,REPORTER_SEX_SHA256,reporterProfileVersion} from '../src/ticket-reporter-sex.mjs';
import {migrationConnection} from './migration-database.mjs';

// Separate extension receipt: ADR-0066 freezes the v4 registry and its SQL bytes.
const sql=`CREATE SCHEMA workbench_reporter;
CREATE TABLE workbench_reporter.schema_migration (
  migration_id text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
ALTER TABLE pilot_ticket.ticket
  ADD CONSTRAINT ticket_reporter_origin UNIQUE(id,source_intake_id);
ALTER TABLE intake.ticket_reporter_profile
  ADD COLUMN reporter_sex text,
  ADD COLUMN sex_source text,
  ADD COLUMN sex_captured_epoch_ms bigint,
  ADD CONSTRAINT ticket_reporter_profile_origin FOREIGN KEY(ticket_id,source_intake_id)
    REFERENCES pilot_ticket.ticket(id,source_intake_id) ON DELETE RESTRICT,
  ADD CONSTRAINT ticket_reporter_profile_sex CHECK (
    (reporter_sex IS NULL AND sex_source IS NULL AND sex_captured_epoch_ms IS NULL)
    OR (reporter_sex IS NOT NULL AND reporter_sex IN ('MALE','FEMALE')
        AND sex_source IS NOT NULL AND sex_source IN ('REPORT_SNAPSHOT','LATER_LOOKUP','HISTORICAL_EVIDENCE')
        AND ((sex_source='HISTORICAL_EVIDENCE' AND sex_captured_epoch_ms IS NULL)
             OR (sex_captured_epoch_ms IS NOT NULL AND sex_captured_epoch_ms BETWEEN 0 AND 253402271999999)))
  );`;

export async function migrateTicketReporterSex({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('REPORTER_SEX_INPUT_INVALID');
  if(createHash('sha256').update(sql).digest('hex')!==REPORTER_SEX_SHA256)throw Error('REPORTER_SEX_SOURCE_INVALID');
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    const status=await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)
        throw Error('REPORTER_SEX_DATABASE_MISMATCH');
      if(mode==='apply'){
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
        await tx.query('LOCK TABLE pilot_ticket.ticket, intake.ticket_reporter_profile IN ACCESS EXCLUSIVE MODE');
        await tx.query('LOCK TABLE platform.schema_migration IN SHARE MODE');
      }
      const version=await reporterProfileVersion(tx);
      if(!version)throw Error('REPORTER_SEX_SCHEMA_DRIFT');
      if(version==='081')return 'NOOP_ALREADY_APPLIED';
      if((await tx.query(`SELECT 1 FROM intake.ticket_reporter_profile p
        WHERE NOT EXISTS (SELECT 1 FROM pilot_ticket.ticket t WHERE t.id=p.ticket_id AND t.source_intake_id=p.source_intake_id)
        LIMIT 1`)).rowCount)throw Error('REPORTER_SEX_ORIGIN_MISMATCH');
      if(mode==='check')return 'PENDING';
      await tx.query(sql);
      await tx.query(`INSERT INTO workbench_reporter.schema_migration(migration_id,checksum_sha256,applied_epoch_ms)
        VALUES($1,$2,platform.physical_epoch_ms())`,[id,REPORTER_SEX_SHA256]);
      if(await reporterProfileVersion(tx)!=='081')throw Error('REPORTER_SEX_SCHEMA_DRIFT');
      return 'APPLIED';
    });
    return {migration_id:id,status};
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [option='--check',...extra]=process.argv.slice(2);
  const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
  try{
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(option))throw Error('REPORTER_SEX_INPUT_INVALID');
    console.log(JSON.stringify(await migrateTicketReporterSex({databaseUrl,expectedDatabase,mode:option==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^REPORTER_SEX_[A-Z_]+$/u.test(error.message)?error.message:'REPORTER_SEX_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
