import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createPostgresPool} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {reporterSearchMigration as id,reporterSearchChecksum as checksum,
  reporterSearchSignature,requireReporterSearch} from '../src/manual-reporter-search.mjs';
import {migrationConnection} from './migration-database.mjs';

// 036 has a frozen relation inventory. Keys are a disposable, scope-local
// projection of the CURRENT roster, never a second identity or history table.
const sql=`CREATE SCHEMA reporter_search;
CREATE TABLE reporter_search.migration (
  migration_id text PRIMARY KEY,
  checksum_sha256 text NOT NULL,
  catalog_sha256 text NOT NULL,
  applied_epoch_ms bigint NOT NULL
);
CREATE TABLE reporter_search.publication (
  source_scope text PRIMARY KEY REFERENCES directory.current_snapshot(source_scope) ON DELETE CASCADE
    CHECK (source_scope ~ '^workbench-reporter:[0-9a-f]{64}$'),
  snapshot_version text NOT NULL CHECK (snapshot_version ~ '^[0-9a-f]{64}$'),
  dictionary text NOT NULL,
  member_count integer NOT NULL CHECK (member_count BETWEEN 1 AND 20000)
);
CREATE TABLE reporter_search.reading (
  source_scope text NOT NULL REFERENCES reporter_search.publication ON DELETE CASCADE,
  person text NOT NULL,
  alias boolean NOT NULL,
  normalized text COLLATE "C" NOT NULL,
  spelling text COLLATE "C" NOT NULL,
  initials text COLLATE "C" NOT NULL,
  syllables text[] NOT NULL CHECK (cardinality(syllables)=char_length(normalized)),
  PRIMARY KEY (source_scope,person,alias)
);
CREATE TABLE reporter_search.prefix (
  source_scope text NOT NULL REFERENCES reporter_search.publication ON DELETE CASCADE,
  term text COLLATE "C" NOT NULL CHECK (char_length(term) BETWEEN 1 AND 2),
  person text NOT NULL,
  PRIMARY KEY (source_scope,term,person)
);`;

export async function migrateReporterSearch({databaseUrl,expectedDatabase,mode='check'}:{
  databaseUrl:string;expectedDatabase:string;mode?:'check'|'apply'
}){
  if(!databaseUrl||!expectedDatabase||!['check','apply'].includes(mode))throw Error('REPORTER_SEARCH_INVALID');
  if(createHash('sha256').update(sql).digest('hex')!==checksum)throw Error('REPORTER_SEARCH_SOURCE_INVALID');
  const pool=createPostgresPool({...migrationConnection(databaseUrl),max:1,connectionTimeoutMillis:5000});
  try{
    return await transactionP2016(pool,async tx=>{
      if(mode==='check')await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'");
      if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expectedDatabase])).rowCount)
        throw Error('REPORTER_SEARCH_WRONG_DATABASE');
      if(mode==='apply')await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
      if(!(await tx.query(`SELECT 1 FROM platform.schema_migration
        WHERE migration_id='036_p2_007_third_party_staff_directory'
          AND to_regclass('directory.current_snapshot') IS NOT NULL`)).rowCount)
        throw Error('REPORTER_SEARCH_BASELINE_REQUIRED');
      if((await tx.query("SELECT 1 WHERE to_regnamespace('reporter_search') IS NOT NULL")).rowCount){
        await requireReporterSearch(tx);
        return {migration_id:id,status:'NOOP_ALREADY_APPLIED'};
      }
      if(mode==='check')return {migration_id:id,status:'PENDING'};
      await tx.query(sql);
      await tx.query('INSERT INTO reporter_search.migration VALUES ($1,$2,$3,platform.physical_epoch_ms())',
        [id,checksum,await reporterSearchSignature(tx)]);
      await requireReporterSearch(tx);
      return {migration_id:id,status:'APPLIED'};
    });
  }finally{await pool.end();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [arg='--check',...extra]=process.argv.slice(2);
    const databaseUrl=process.env.PILOT_DATABASE_URL,expectedDatabase=process.env.WORKBENCH_EXPECTED_DATABASE;
    if(!databaseUrl||!expectedDatabase||extra.length||!['--check','--apply'].includes(arg))throw Error('REPORTER_SEARCH_INVALID');
    console.log(JSON.stringify(await migrateReporterSearch({databaseUrl,expectedDatabase,mode:arg==='--apply'?'apply':'check'})));
  }catch(error){
    const code=error instanceof Error&&/^REPORTER_SEARCH_[A-Z_]+$/u.test(error.message)?error.message:'REPORTER_SEARCH_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:id,error_code:code}));process.exitCode=1;
  }
}
