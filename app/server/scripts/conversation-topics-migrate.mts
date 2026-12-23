import {pathToFileURL} from 'node:url';
import {createPostgresPool,type PostgresTransaction} from '../src/platform/postgres-pool.mjs';
import {transactionP2016} from '../src/p2-016-domain-contracts.mjs';
import {migrationConnection} from './migration-database.mjs';

// Optional workbench metadata. No message content, contact identifiers or copied authorizations.
export async function conversationTopicsSchema(tx:PostgresTransaction,apply=false){
  const present=async()=>Boolean((await tx.query<{ok:boolean}>(
    "SELECT to_regclass('workbench_chat.topic_start') IS NOT NULL AS ok")).rows[0]?.ok);
  const installed=await present();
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
    (SELECT array_agg(attname::text||':'||format_type(atttypid,atttypmod) ORDER BY attnum)
      FROM pg_attribute WHERE attrelid='workbench_chat.topic_start'::regclass AND attnum>0 AND NOT attisdropped AND attnotnull)
       = ARRAY['item_id:uuid','session_id:uuid','actor_id:uuid','command_id:uuid','session_version:integer','created_at:timestamp without time zone']
    AND (SELECT count(*)=3 FROM pg_constraint WHERE conrelid='workbench_chat.topic_start'::regclass AND convalidated AND
      ((contype='p' AND conkey='{1}') OR (contype='u' AND conkey='{3,4}') OR
       (contype='f' AND confrelid='conversation.item'::regclass AND conkey='{1,2}' AND confdeltype='c')))
    AS ok`);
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
        if(!(await tx.query('SELECT 1 WHERE current_database()=$1',[expected])).rowCount)throw Error('DATABASE');
        return conversationTopicsSchema(tx,option==='--apply');
      });
      console.log(JSON.stringify({status}));
    }finally{await pool.end();}
  }catch{console.error('WORKBENCH_CHAT_MIGRATION_FAILED');process.exitCode=1;}
}
