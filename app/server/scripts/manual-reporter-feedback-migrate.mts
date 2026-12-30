import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {readCatalogRow} from '../src/platform/postgres-catalog.mjs';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {feedbackMigration as id,manualFeedbackChecksum,manualFeedbackCatalog,manualFeedbackSchema,
  originalFeedbackChecksum} from '../src/manual-reporter-feedback-schema.mjs';
import {migrationConnection} from './migration-database.mjs';

const digest=(sql:string)=>createHash('sha256').update(sql).digest('hex');
async function constraints(){
  const source=await readFile(new URL('../../../database/migrations/050_bot_reporter_feedback.sql',import.meta.url),'utf8');
  if(digest(source)!==originalFeedbackChecksum)throw Error('MANUAL_FEEDBACK_SOURCE_INVALID');
  // Keep every 050 actor, event, result and version predicate. Add a separate
  // scope instead of attributing a manual intake to a Bot or to its operator.
  const old=source.slice(source.indexOf('ALTER TABLE pilot_ticket.ticket_command_receipt ADD CONSTRAINT'),source.indexOf('COMMIT;')).trim();
  const next=old.replace("command_type<>'BOT_REPORTER_FEEDBACK'","command_type NOT IN ('BOT_REPORTER_FEEDBACK','MANUAL_REPORTER_FEEDBACK')")
    .replace("AND command_scope NOT LIKE 'BOT_REPORTER_FEEDBACK:%'","AND command_scope NOT LIKE 'BOT_REPORTER_FEEDBACK:%' AND command_scope NOT LIKE 'MANUAL_REPORTER_FEEDBACK:%'")
    .replace("command_type='BOT_REPORTER_FEEDBACK' AND actor_principal_id IS NULL","command_type IN ('BOT_REPORTER_FEEDBACK','MANUAL_REPORTER_FEEDBACK') AND actor_principal_id IS NULL")
    .replace("command_scope ~ '^BOT_REPORTER_FEEDBACK:[a-f0-9]{64}$'",()=>"command_scope ~ ('^'||command_type||':[a-f0-9]{64}$')")
    .replace("'BOT_REPORTER','STAFF'","'BOT_REPORTER','MANUAL_REPORTER','STAFF'");
  const prefix='ALTER TABLE pilot_ticket.ticket_command_receipt DROP CONSTRAINT bot_feedback_actor_purpose;\n';
  if(digest(prefix+next)!==manualFeedbackChecksum)throw Error('MANUAL_FEEDBACK_SOURCE_INVALID');
  return {apply:prefix+next,rollback:prefix+old};
}

export async function migrateManualReporterFeedback({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'|'rollback'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply','rollback'].includes(mode))throw Error('MANUAL_FEEDBACK_INPUT_INVALID');
  const sql=await constraints();
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)throw Error('MANUAL_FEEDBACK_WRONG_DATABASE');
      if(mode!=='check'){
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
        await tx.query('LOCK TABLE pilot_ticket.ticket_command_receipt,pilot_ticket.ticket_cycle_reopen IN ACCESS EXCLUSIVE MODE');
      }
      const status=await manualFeedbackSchema(tx);
      if(mode==='check'||mode==='apply'&&status!=='PENDING')return {migration_id:id,status};
      if(mode==='rollback'){
        if(status==='PENDING')return {migration_id:id,status:'NOOP_NOT_INSTALLED'};
        if((await tx.query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM pilot_ticket.ticket_command_receipt
            WHERE command_type='MANUAL_REPORTER_FEEDBACK') OR EXISTS(SELECT 1 FROM pilot_ticket.ticket_cycle_reopen
            WHERE origin='MANUAL_REPORTER')`)).rowCount)throw Error('MANUAL_FEEDBACK_IN_USE');
        await tx.query(sql.rollback);
        await tx.query('DROP TABLE pilot_ticket.manual_feedback_migration');
        if(await manualFeedbackSchema(tx)!=='PENDING')throw Error('MANUAL_FEEDBACK_SCHEMA_DRIFT');
        return {migration_id:id,status:'ROLLED_BACK'};
      }
      const baseline=await readCatalogRow<{original:string}>(tx,`SELECT pg_get_constraintdef(oid,true) AS original
        FROM pg_constraint WHERE conname='bot_feedback_actor_purpose' AND conrelid='pilot_ticket.ticket_command_receipt'::regclass`,[]);
      if(!baseline)throw Error('MANUAL_FEEDBACK_BASELINE_REQUIRED');
      await tx.query(sql.apply);
      await tx.query(`CREATE TABLE pilot_ticket.manual_feedback_migration(
        migration_id text PRIMARY KEY,checksum_sha256 text NOT NULL,catalog_sha256 text NOT NULL,applied_epoch_ms bigint NOT NULL,
        original_actor_check text NOT NULL)`);
      await tx.query('INSERT INTO pilot_ticket.manual_feedback_migration VALUES($1,$2,$3,platform.physical_epoch_ms(),$4)',
        [id,manualFeedbackChecksum,manualFeedbackCatalog,baseline.original]);
      if(await manualFeedbackSchema(tx)!=='NOOP_ALREADY_APPLIED')throw Error('MANUAL_FEEDBACK_SCHEMA_DRIFT');
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2),databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply','--rollback'].includes(arg))throw Error('MANUAL_FEEDBACK_INPUT_INVALID');
    console.log(JSON.stringify(await migrateManualReporterFeedback({databaseUrl,expectedDatabase,mode:arg==='--rollback'?'rollback':arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^MANUAL_FEEDBACK_[A-Z_]+$/u.test(error.message)?error.message:'MANUAL_FEEDBACK_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
