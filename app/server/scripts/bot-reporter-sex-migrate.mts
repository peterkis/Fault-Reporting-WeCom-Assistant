import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {reporterProfileVersion} from '../src/ticket-reporter-sex.mjs';
import {botReporterSexReady,botReporterSql,botReporterMigration,botReporterChecksum} from '../src/bot-reporter-sex.mjs';
import {migrationConnection} from './migration-database.mjs';

export async function migrateBotReporterSex({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}) {
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('BOT_REPORTER_INPUT_INVALID');
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try {
    const status=await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)throw Error('BOT_REPORTER_DATABASE_MISMATCH');
      if(mode==='apply')await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[botReporterMigration]);
      if(await reporterProfileVersion(tx)!=='081')throw Error('BOT_REPORTER_081_REQUIRED');
      if((await tx.query("SELECT 1 WHERE to_regnamespace('bot_reporter') IS NOT NULL")).rowCount){
        if(!await botReporterSexReady(tx))throw Error('BOT_REPORTER_SCHEMA_DRIFT');
        return 'NOOP_ALREADY_APPLIED';
      }
      if(mode==='check')return 'PENDING';
      await tx.query(botReporterSql);
      await tx.query('INSERT INTO bot_reporter.migration(id,checksum,applied_epoch_ms) VALUES($1,$2,platform.physical_epoch_ms())',
        [botReporterMigration,botReporterChecksum]);
      if(!await botReporterSexReady(tx))throw Error('BOT_REPORTER_SCHEMA_DRIFT');
      return 'APPLIED';
    });
    return {migration_id:botReporterMigration,status};
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [option='--check',...extra]=process.argv.slice(2);
  const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
  try{
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(option))throw Error('BOT_REPORTER_INPUT_INVALID');
    console.log(JSON.stringify(await migrateBotReporterSex({databaseUrl,expectedDatabase,mode:option==='--apply'?'apply':'check'})));
  }catch(error){
    console.error(error instanceof Error&&/^BOT_REPORTER_[A-Z0-9_]+$/u.test(error.message)?error.message:'BOT_REPORTER_MIGRATION_FAILED');
    process.exitCode=1;
  }
}
