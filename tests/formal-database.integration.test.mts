import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createP2015SchemaTemplate,withP2015IsolatedDatabase} from './helpers/p2-015-postgres-harness.mjs';
import {withFormalDatabase,type FormalFixture} from './helpers/formal-database.mjs';
import {withT09Fixture,version,object,type T09Http} from './helpers/t09-fixture.mjs';
import {readPhysicalCatalog} from '../app/server/src/platform/database-catalog.mjs';
import {databaseRelease,inspectOrApply,requireFormalDatabase,formalSchema,currentFormalStructure} from '../app/server/src/platform/formal-database.mjs';
import {assertLoopbackDatabaseUrl} from '../app/server/src/platform/loopback-database.mjs';
import {createPostgresPool,type PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';

const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const fresh=(run:(fixture:FormalFixture)=>Promise<void>)=>withP2015IsolatedDatabase({
 databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'firstinstall',max:4,run,
});

test('sealed template requires zero backends even when a pool disconnect is delayed',async()=>{
 const databaseUrl=process.env.PILOT_DATABASE_URL;assert.ok(databaseUrl);
 const template=await createP2015SchemaTemplate(databaseUrl,async()=>{});
 let probe:PostgresPool|undefined;
 try{
  // Simulate a still-visible control connection without keeping the clone open.
  const name=await template.clone({databaseUrl,purpose:'drain',run:async({pool}:{pool:PostgresPool})=>{
   const row=(await pool.query<{name:string}>("SELECT current_setting('application_name') AS name")).rows[0];
   assert.ok(row?.name);return row.name;
  }});
  const held=createPostgresPool({...assertLoopbackDatabaseUrl(databaseUrl),max:1,application_name:name});
  probe=held;
  await held.query('SELECT 1');
  await assert.rejects(template.assertClonesReleased(),{code:'ERR_ASSERTION',actual:{databases:1,sealed:true,backends:1}});
  const closing=delay(120).then(()=>held.end());
  probe=undefined;
  try{await template.assertClonesReleased();}finally{await closing;}
 }finally{try{await probe?.end();}finally{await template.close();}}
});

test('B0001 refuses nonempty and mismatched targets. Racing init calls commit once with no invented predecessor receipts',()=>fresh(async({pool,databaseName:name})=>{
 await assert.rejects(inspectOrApply(pool,'wrong_database','init'),/DB_TARGET_MISMATCH/);
 await assert.rejects(inspectOrApply(pool,name,'migrate'),/DB_INITIALIZE_REQUIRED/);
 await pool.query('CREATE TABLE public.unexpected(id int)');
 await assert.rejects(inspectOrApply(pool,name,'init'),/DB_NOT_EMPTY/);
 await pool.query('DROP TABLE public.unexpected');
 const two=await Promise.all([inspectOrApply(pool,name,'init'),inspectOrApply(pool,name,'init')]);
 assert.deepEqual(two.flatMap(r=>r.applied),databaseRelease().map(r=>r.version));
 assert.deepEqual((await inspectOrApply(pool,name,'migrate')).applied,[]);
 assert.deepEqual((await inspectOrApply(pool,name,'init')).applied,[]);
 assert.equal((await pool.query('SELECT 1 FROM platform.release_version')).rowCount,databaseRelease().length);
 assert.equal((await pool.query('SELECT 1 FROM pilot_ticket.pilot_principal')).rowCount,0);
 for(const table of ['pilot_ticket.ticket','communication.delivery','intake.service_intake','intake.web_media_upload','conversation.session']){
  assert.equal((await pool.query('SELECT 1 FROM '+table+' LIMIT 1')).rowCount,0);
 }
 assert.deepEqual((await pool.query("SELECT team_id,is_active FROM pilot_ticket.resolver_team")).rows,[{team_id:'PILOT_IT',is_active:true}]);
 const blank=(await pool.query("SELECT to_regclass('platform.schema_migration') AS old,to_regnamespace('reporter_history') AS history")).rows[0];
 assert.deepEqual(blank,{old:null,history:null});
}));

test('each physical change independently fails verification, including a same-name weaker guard',async()=>{
 const cases=[
  "ALTER TABLE intake.web_media_upload DISABLE TRIGGER web_media_identity_guard",
  "ALTER TABLE pilot_ticket.ticket_command_receipt DROP CONSTRAINT bot_feedback_actor_purpose, ADD CONSTRAINT bot_feedback_actor_purpose CHECK (true)",
  'DROP INDEX intake.service_intake_open_board_idx',
  'GRANT SELECT ON workbench_reporter.manual_report_contact TO PUBLIC',
  "UPDATE platform.release_version SET script_sha256=repeat('a',64)",
  'DELETE FROM platform.release_version',
  'CREATE SCHEMA foreign_component'
 ];
 for(const sql of cases)await withFormalDatabase({purpose:'physical',run:async({pool,databaseName:name})=>{
  await pool.query(sql);
  await assert.rejects(inspectOrApply(pool,name,'verify'),/DB_(OBJECT_DRIFT|PARTIAL_INSTALL|RECEIPT_DRIFT)/);
  assert.equal(await currentFormalStructure(pool),false);
  assert.throws(()=>formalSchema(pool),/DB_CERTIFICATE_INVALID/);
 }});
});

async function proposedDigest(pool:PostgresPool,sql:string){
 const tx=await pool.connect();
 try{
  await tx.query('BEGIN');await tx.query('SET LOCAL search_path=pg_catalog; SET LOCAL quote_all_identifiers=off');
  await tx.query(sql);return (await readPhysicalCatalog(tx)).digest;
 }finally{try{await tx.query('ROLLBACK');}finally{tx.release();}}
}
test('synthetic next version rolls back faulty and interrupted DDL, then two maintainers upgrade once without losing data',async()=>{
 await withFormalDatabase({purpose:'upgrade',run:async({pool,databaseName:name})=>{
  const release=databaseRelease(),sql='CREATE TABLE platform.upgrade_probe(id integer PRIMARY KEY)';
  const step={version:'V'+String(release.length+1).padStart(4,'0'),sql,sha256:sha(sql),structure:await proposedDigest(pool,sql)};
  const next=[...release,step];
  assert.equal((await inspectOrApply(pool,name,'status',next)).state,'PENDING');
  await assert.rejects(inspectOrApply(pool,name,'verify',next),/DB_UPGRADE_REQUIRED/);
  await assert.rejects(inspectOrApply(pool,name,'init',next),/DB_USE_MIGRATE/);
  await assert.rejects(inspectOrApply(pool,name,'migrate',[...release,{...step,version:'V9999'}]),/DB_INVALID_RELEASE/);
  await assert.rejects(inspectOrApply(pool,name,'migrate',[...release,{...step,sql:sql+';SELECT 1'}]),/DB_INVALID_RELEASE/);
  for(const extra of [';SELECT 1/0',";SET LOCAL statement_timeout='30ms';SELECT pg_sleep(1)"]){
   await assert.rejects(inspectOrApply(pool,name,'migrate',[...release,{...step,sql:sql+extra,sha256:sha(sql+extra)}]),
    (error:unknown)=>error instanceof Error&&'code' in error&&error.code===(extra.includes('pg_sleep')?'57014':'22012'));
   assert.equal((await pool.query("SELECT to_regclass('platform.upgrade_probe') AS id")).rows[0]?.id,null);
   await inspectOrApply(pool,name,'verify');
  }
  const before=(await pool.query("SELECT * FROM pilot_ticket.resolver_team ORDER BY team_id")).rows;
  const results=await Promise.all([inspectOrApply(pool,name,'migrate',next),inspectOrApply(pool,name,'migrate',next)]);
  assert.deepEqual(results.flatMap(r=>r.applied),[step.version]);
  await assert.rejects(inspectOrApply(pool,name,'verify'),/DB_VERSION_TOO_NEW/);
  assert.equal((await inspectOrApply(pool,name,'verify',next)).version,step.version);
  assert.deepEqual((await pool.query("SELECT * FROM pilot_ticket.resolver_team ORDER BY team_id")).rows,before);
 }});
});

const read=async(http:T09Http,path:string)=>{
 const response=await http.get(path);assert.equal(response.status,200,JSON.stringify(response.value));return response.value;
};
const common={communication_choice:'RETAIN_CURRENT',sessions:[]};
const assignment=(actor:string)=>({...common,client_command_id:randomUUID(),expected_version:1,reason_code:'WORKBENCH_ASSIGN',target_principal_id:actor,resolver_team_id:'PILOT_IT'});
const take=(v:number)=>({...common,client_command_id:randomUUID(),expected_version:v,reason_code:'WORKBENCH_TAKEOVER',resolver_team_id:'PILOT_IT'});

test('B0001 ticket authorization is rechecked after a lock wait and two authorized colleagues cannot both take over',()=>withT09Fixture(async f=>{
 const admin=await f.http(0),a=await f.http(2),b=await f.http(3),id=await f.createTicket(),path='/api/tickets/'+id;
 assert.equal((await admin.post(path+'/assign',assignment(f.admin))).status,200);
 const before=await read(admin,path),v=version(before.version);
 const locker=await f.pool.connect();let request:ReturnType<typeof a.post>|undefined;
 try{
  await locker.query('BEGIN');await locker.query('SELECT 1 FROM pilot_ticket.ticket WHERE id=$1 FOR UPDATE',[id]);
  request=a.post(path+'/takeover',take(v));
  let blocked=false;
  for(let i=0;i<150;i++){
   const row=await locker.query('SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))');
   if(row.rowCount){blocked=true;break;}await delay(10);
  }
  assert.ok(blocked,'takeover reached the actual ticket lock');
  await locker.query("DELETE FROM pilot_ticket.pilot_team_member WHERE principal_id=$1 AND team_id='PILOT_IT'",[f.handler]);
  await locker.query('COMMIT');
 }finally{try{await locker.query('ROLLBACK');}finally{locker.release();}}
 assert.ok(request);
 const denied=await request;assert.ok([403,404,409].includes(denied.status),JSON.stringify(denied));
 assert.equal((await read(admin,path)).version,v);
 assert.equal((await a.get(path)).status,404);
 await f.pool.query("INSERT INTO pilot_ticket.pilot_team_member(team_id,principal_id) VALUES('PILOT_IT',$1)",[f.handler]);
 const cmds=[take(v),take(v)] as const;
 const results=await Promise.all([a.post(path+'/takeover',cmds[0]),b.post(path+'/takeover',cmds[1])]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409],JSON.stringify(results));
 const actor=results[0]?.status===200?a:b;
 const replay=await actor.post(path+'/takeover',cmds[results[0]?.status===200?0:1]);
 assert.equal(replay.value.replayed,true);
 const after=await read(admin,path);assert.equal(after.version,v+1);
 assert.equal(object(after.handling_cycle).id,object(before.handling_cycle).id);
 assert.equal((await f.pool.query('SELECT 1 FROM pilot_ticket.ticket_event WHERE ticket_id=$1 AND aggregate_version=$2',[id,v+1])).rowCount,1);
},{formal:true,completion:true}));

test('B0001 withdrawal vs start and late completion failure keep the ticket, responsibility and audit atomic',()=>withT09Fixture(async f=>{
 const admin=await f.http(0),owner=await f.http(2),peer=await f.http(3);
 const prepare=async()=>{
  const path='/api/tickets/'+await f.createTicket();
  assert.equal((await admin.post(path+'/assign',assignment(f.handler))).status,200);
  const v=version((await read(admin,path)).version);
  assert.equal((await owner.post(path+'/accept',{client_command_id:randomUUID(),expected_version:v,reason_code:'SYNTHETIC_ACCEPT'})).status,200);
  return path;
 };
 const path=await prepare(),v=version((await read(admin,path)).version);
 const start=(p:string,n:number)=>owner.post(p+'/start',{client_command_id:randomUUID(),expected_version:n,reason_code:'SYNTHETIC_START'});
 const responses=await Promise.all([start(path,v),admin.post(path+'/unassign',{...common,client_command_id:randomUUID(),expected_version:v,
  communication_target_principal_id:null,reason:'重新安排',reason_code:'WORKBENCH_UNASSIGN'})]);
 assert.equal(responses.filter(r=>r.status===200).length,1,JSON.stringify(responses));
 assert.ok(responses.every(r=>[200,403,409].includes(r.status)));
 assert.equal((await read(admin,path)).version,v+1);
 const next=await prepare();
 assert.equal((await start(next,version((await read(admin,next)).version))).status,200);
 const before=await read(admin,next),ticket=next.split('/').at(-1);
 const facts=async()=> (await f.pool.query(`SELECT version,status,assignee_id,
  (SELECT count(*) FROM pilot_ticket.ticket_event WHERE ticket_id=t.id) events,
  (SELECT count(*) FROM communication.ticket_notification_binding WHERE ticket_id=t.id) notices,
  (SELECT count(*) FROM pilot_ticket.staff_completion_notification_commitment WHERE ticket_id=t.id) commitments
  FROM pilot_ticket.ticket t WHERE id=$1`,[ticket])).rows;
 const previous=await facts();
 await f.pool.query(`CREATE FUNCTION platform.fail_final_write() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'SYNTHETIC_COMMITMENT_FAILURE'; END $$;
 CREATE TRIGGER simulated_failure BEFORE INSERT ON pilot_ticket.staff_completion_notification_commitment
 FOR EACH ROW EXECUTE FUNCTION platform.fail_final_write()`);
 const body={...common,client_command_id:randomUUID(),expected_version:version(before.version),resolver_team_id:'PILOT_IT',
  reason_code:'STAFF_COMPLETED',handling_cycle_id:object(before.handling_cycle).id,internal_process:'合成内部记录',external_summary:'合成处理完成',external_summary_confirmed:true};
 const failed=await peer.post(next+'/takeover-and-complete',body);
 assert.equal(failed.status,503,JSON.stringify(failed));assert.deepEqual(await facts(),previous);
 await f.pool.query('DROP TRIGGER simulated_failure ON pilot_ticket.staff_completion_notification_commitment;DROP FUNCTION platform.fail_final_write()');
 const retry=await peer.post(next+'/takeover-and-complete',body);
 assert.equal(retry.status,503);assert.equal(retry.value.replayed,true);assert.deepEqual(await facts(),previous);
 const accepted=await peer.post(next+'/takeover-and-complete',{...body,client_command_id:randomUUID()});
 assert.equal(accepted.status,200,JSON.stringify(accepted));
 const after=(await facts())[0];assert.equal(after?.status,'COMPLETED');assert.equal(after?.assignee_id,f.otherHandler);
},{formal:true,completion:true}));

test('B0001 matches the verified reference including final 089 and 090 objects without old receipts',()=>fresh(async reference=>{
 const {installReference,compareFresh}=await import('./helpers/formal-reference.mjs');
 await installReference(reference);
 await withFormalDatabase({purpose:'comparison',run:async candidate=>{
  const comparison=await compareFresh(reference.pool,candidate.pool);
  assert.equal(comparison.unexplained,0);
  console.log('B0001_COMPARISON',JSON.stringify(comparison));
 }});
}));
