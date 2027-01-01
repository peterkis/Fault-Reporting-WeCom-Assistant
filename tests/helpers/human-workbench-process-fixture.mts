import {after,before} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request as httpRequest} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {assertNoP2016Residual} from './p2-016-postgres-harness.mjs';
import {applyFullReleaseSchema} from './full-schema-migrations.mjs';
import type {IncomingHttpHeaders} from 'node:http';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {createP2015SchemaTemplate} from './p2-015-postgres-harness.mjs';

export function object(v:unknown):Record<string,unknown>{assert.ok(v&&typeof v==='object'&&!Array.isArray(v));return v as Record<string,unknown>;}
export interface Response {status:number;body:Record<string,unknown>;headers:IncomingHttpHeaders;raw:string}
export function client(base:string,origin:string){
 const cookies=new Map<string,string>();let csrf='';
 const request=async(path:string,body?:Record<string,unknown>,loseResponse=false):Promise<Response>=>{
  const version=body?.expected_version??body?.expected_row_version??body?.expected_ticket_version??body?.expected_input_revision;
  const result=await new Promise<Response>((resolve,reject)=>{
   const req=httpRequest(base+path,{method:body?'POST':'GET',headers:{host:new URL(origin).host,...(path==='/api/yixiaoxiu/requests'&&body?.schema_version===2?{accept:'application/vnd.yixiaoxiu.v2+json'}:{}),connection:'close',cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),...(body?{origin,'content-type':'application/json','x-csrf-token':csrf,'idempotency-key':String(body.client_command_id),...(version!==undefined?{'if-match':'"'+String(version)+'"'}:{})}:{})}},res=>{
    res.on('error',reject);
    // Drop the actual HTTP transport only after the server's committed response headers.
    // The caller has no result body and must check the original UUID before another write.
    if(loseResponse&&res.statusCode===200){res.destroy(Error('HUMAN_WORKBENCH_TEST_RESPONSE_LOST'));return;}
    const chunks:Buffer[]=[];res.on('data',(v:Buffer)=>chunks.push(v));res.on('end',()=>{const raw=Buffer.concat(chunks).toString();resolve({status:res.statusCode??0,headers:res.headers,raw,body:res.headers['content-type']?.includes('application/json')&&raw?object(JSON.parse(raw)): {}});});
   });req.on('error',reject);req.setTimeout(10000,()=>req.destroy(Error('WORKBENCH_TEST_HTTP_TIMEOUT')));req.end(body?JSON.stringify(body):undefined);
  });
  for(const c of result.headers['set-cookie']??[]){const p=c.split(';')[0]??'',i=p.indexOf('=');cookies.set(p.slice(0,i),p.slice(i+1));}
  if(typeof result.body.csrf_token==='string')csrf=result.body.csrf_token;
  return result;
 };
 return {cookies,get:(p:string)=>request(p),post:(p:string,b:Record<string,unknown>)=>request(p,b),postLosingResponse:(p:string,b:Record<string,unknown>)=>request(p,b,true)};
}
export async function until(check:()=>Promise<boolean>){for(let i=0;i<160;i++){if(await check())return;await delay(50);}throw Error('WORKBENCH_TEST_CONVERGENCE_TIMEOUT');}
// Only the common empty release schema is shared. Each role cluster gets a
// private clone, including scenarios that deliberately break its catalog.
const fixtureUrl=process.env.PILOT_DATABASE_URL;
let template:Awaited<ReturnType<typeof createP2015SchemaTemplate>>;
before(async()=>{template=await createP2015SchemaTemplate(fixtureUrl,applyFullReleaseSchema);});
after(async()=>{
 try{await template?.close();}
 finally{await assertNoP2016Residual({databaseUrl:fixtureUrl});}
});
export async function withWorkbenchDatabase(options:{
 purpose:string;max?:number;run:(fixture:{pool:PostgresPool;databaseUrl:string})=>Promise<void>;
}){
 await template.clone({databaseUrl:fixtureUrl,...options});
 await template.assertClonesReleased();
}
export async function unusedPort(){const probe=createServer();await new Promise<void>(r=>probe.listen(0,'127.0.0.1',r));const address=probe.address();assert.ok(address&&typeof address==='object');await new Promise<void>(r=>probe.close(()=>r()));return address.port;}
