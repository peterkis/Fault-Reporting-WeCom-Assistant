import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import type {PostgresPool,PostgresPoolClient} from '../../app/server/src/platform/postgres-pool.mjs';
import {observeWorkbenchRequest} from './card42a-sql-observer.mjs';

export async function observeBlockedQuery(gate:PostgresPoolClient,statement:RegExp,blocker?:number){
  const until=Date.now()+5000;
  for(;;){
    await gate.query('SELECT pg_stat_clear_snapshot()');
    const waiting=await gate.query<{pid:number;query:string}>(`SELECT pid,query FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock'
        AND COALESCE($1::integer,pg_backend_pid())=ANY(pg_blocking_pids(pid))`,[blocker??null]);
    const blocked=waiting.rows.find(row=>statement.test(row.query));
    if(blocked)return blocked.pid;
    assert.ok(Date.now()<until,'expected PostgreSQL lock wait at '+statement);
    await delay(10);
  }
}

export async function withParentTimeout<Result>(pool:PostgresPool,hold:(gate:PostgresPoolClient)=>Promise<unknown>,parentSql:RegExp,
  setting:'lock_timeout'|'statement_timeout',request:()=>Promise<Result>,checkWhileHeld:(result:Result)=>Promise<void>|void){
  const gate=await pool.connect();let pending:Promise<{value:Result;sql:string[]}>|undefined;
  try{
    await gate.query('BEGIN');await hold(gate);
    let armed=0;
    pending=observeWorkbenchRequest(pool,request,async(sql,owner)=>{
      if(!parentSql.test(sql))return;
      armed++;
      await owner.query(setting==='lock_timeout'?"SET LOCAL statement_timeout=0":"SET LOCAL lock_timeout=0");
      await owner.query(setting==='lock_timeout'?"SET LOCAL lock_timeout='800ms'":"SET LOCAL statement_timeout='800ms'");
    });
    void pending.catch(()=>{});
    await observeBlockedQuery(gate,parentSql);
    assert.equal(armed,1);
    await checkWhileHeld((await pending).value);
  }finally{try{await gate.query('ROLLBACK');}finally{gate.release();await pending?.catch(()=>{});}}
}
