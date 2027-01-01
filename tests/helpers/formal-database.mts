import {readPhysicalCatalog} from '../../app/server/src/platform/database-catalog.mjs';
import assert from 'node:assert/strict';
import {inspectOrApply,requireFormalDatabase} from '../../app/server/src/platform/formal-database.mjs';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {withP2015IsolatedDatabase} from './p2-015-postgres-harness.mjs';

export interface FormalFixture {pool:PostgresPool;databaseUrl:string;databaseName:string}
export async function withFormalDatabase(options:{purpose:string;max?:number;run:(fixture:FormalFixture)=>Promise<void>}){
 await withP2015IsolatedDatabase({databaseUrl:process.env.PILOT_DATABASE_URL,...options,
  run:async (fixture:FormalFixture)=>{
   const {pool,databaseName}=fixture;
   assert.equal((await inspectOrApply(pool,databaseName,'status')).state,'EMPTY');
   const state=await inspectOrApply(pool,databaseName,'init');
   assert.equal(state.state,'CURRENT');assert.equal(state.applied[0],'B0001');
   await requireFormalDatabase(pool,databaseName);
   assert.equal((await pool.query("SELECT to_regclass('platform.schema_migration') AS previous")).rows[0]?.previous,null);
   await options.run(fixture);
  }});
}

export async function installFormalFixture(pool:PostgresPool,url:string){
 const target=new URL(url);assert.ok(['localhost','127.0.0.1','[::1]'].includes(target.hostname));
 const name=target.pathname.slice(1);assert.match(name,/^p2_015_[a-z0-9_]+$/u);
 await inspectOrApply(pool,name,'init');
 await requireFormalDatabase(pool,name);
}

// Rehearsal only: derive the proposed catalog signature and always roll back DDL.
export async function proposedDigest(pool:PostgresPool,sql:string){
 const tx=await pool.connect();
 try{
  await tx.query('BEGIN');await tx.query('SET LOCAL search_path=pg_catalog; SET LOCAL quote_all_identifiers=off');
  await tx.query(sql);return (await readPhysicalCatalog(tx)).digest;
 }finally{try{await tx.query('ROLLBACK');}finally{tx.release();}}
}
