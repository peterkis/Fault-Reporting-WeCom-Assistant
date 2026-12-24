import {pathToFileURL} from 'node:url';
import {createPostgresPool,type PostgresTransaction} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {migrationConnection} from './migration-database.mjs';

// ADR-0069: version independently of the frozen v4 migration registry.
export const TOPIC_MIGRATION_ID='workbench_chat/001_topic_start';

// Optional workbench metadata. No message content, contact identifiers or copied authorizations.
export async function conversationTopicsSchema(tx:PostgresTransaction,apply=false){
  const state=(await tx.query<{ready:boolean;occupied:boolean;installed:boolean}>(`SELECT
    to_regclass('conversation.item') IS NOT NULL AND to_regprocedure('platform.local_now()') IS NOT NULL AS ready,
    to_regnamespace('workbench_chat') IS NOT NULL AS occupied,
    to_regclass('workbench_chat.topic_start') IS NOT NULL AS installed`)).rows[0];
  if(!state?.ready)throw Error('TOPIC_PREREQUISITE_MISSING');
  const {installed}=state;
  if(state.occupied&&!installed)throw Error('TOPIC_SCHEMA_DRIFT');
  if(!installed&&!apply)return 'PENDING';
  if(!installed){
    await tx.query(`CREATE SCHEMA workbench_chat;
      CREATE TABLE workbench_chat.topic_start (
        item_id uuid PRIMARY KEY,
        session_id uuid NOT NULL,
        actor_id uuid NOT NULL,
        command_id uuid NOT NULL,
        session_version integer NOT NULL CHECK(session_version>0),
        created_at timestamp without time zone NOT NULL DEFAULT platform.local_now(),
        UNIQUE(actor_id,command_id),
        FOREIGN KEY(item_id,session_id) REFERENCES conversation.item(id,session_id) ON DELETE CASCADE
      )`);
  }
  const result=await tx.query<{ok:boolean}>(`SELECT
    c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
    AND (SELECT bool_and(attnotnull) AND array_agg(attname::text||':'||format_type(atttypid,atttypmod) ORDER BY attnum)
       = ARRAY['item_id:uuid','session_id:uuid','actor_id:uuid','command_id:uuid','session_version:integer','created_at:timestamp without time zone']
      FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped)
    AND (SELECT count(*)=1 AND bool_and(adnum=6 AND pg_get_expr(adbin,adrelid)='platform.local_now()')
      FROM pg_attrdef WHERE adrelid=c.oid)
    AND (SELECT count(*)=4 AND count(DISTINCT contype)=4 AND bool_and(convalidated AND NOT condeferrable AND (
      (contype='p' AND conkey='{1}') OR (contype='u' AND conkey='{3,4}') OR
      (contype='c' AND pg_get_expr(conbin,conrelid)='(session_version > 0)') OR
      (contype='f' AND confrelid='conversation.item'::regclass AND conkey='{1,2}' AND confdeltype='c'
        AND confkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=confrelid AND attname='id'),
                          (SELECT attnum FROM pg_attribute WHERE attrelid=confrelid AND attname='session_id')])))
      FROM pg_constraint WHERE conrelid=c.oid AND contype IN ('p','u','c','f','x'))
    AS ok FROM pg_class c WHERE c.oid='workbench_chat.topic_start'::regclass`);
  if(!result.rows[0]?.ok)throw Error('TOPIC_SCHEMA_DRIFT');
  return installed?'NOOP_ALREADY_APPLIED':'APPLIED';
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [option='--check',...extra]=process.argv.slice(2);
  const url=process.env.PILOT_DATABASE_URL,expected=process.env.WORKBENCH_EXPECTED_DATABASE;
  try{
    if(!url||!expected||extra.length||!['--check','--apply'].includes(option))throw Error('ARGUMENT');
    const pool=createPostgresPool({...migrationConnection(url),max:1});
    try{
      const status=await transactionP2016(pool,async tx=>{
        if(option==='--check')await tx.query('SET TRANSACTION READ ONLY');
        await tx.query("SET LOCAL lock_timeout='3s'");
        await tx.query("SET LOCAL statement_timeout='10s'");
        if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expected])).rowCount)throw Error('TOPIC_DATABASE_MISMATCH');
        if(option==='--apply')await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[TOPIC_MIGRATION_ID]);
        return conversationTopicsSchema(tx,option==='--apply');
      });
      console.log(JSON.stringify({migration_id:TOPIC_MIGRATION_ID,status}));
    }finally{await pool.end();}
  }catch(error){
    const code=error instanceof Error&&/^TOPIC_[A-Z_]+$/u.test(error.message)?error.message:'WORKBENCH_CHAT_MIGRATION_FAILED';
    console.error(JSON.stringify({migration_id:TOPIC_MIGRATION_ID,error_code:code}));process.exitCode=1;
  }
}
