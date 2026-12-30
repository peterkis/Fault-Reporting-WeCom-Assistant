import {fillTicketReporterSex,reporterProfileVersion} from '../app/server/src/ticket-reporter-sex.mjs';
import {previewHistoricalReporterSex} from '../app/server/src/ticket-reporter-sex-preview.mjs';
import {runReporterHistoryStep,type HistoryStep} from '../app/server/src/ticket-reporter-history.mjs';
import {migrateReporterHistory} from '../app/server/scripts/ticket-reporter-history-migrate.mjs';
import {hashReporterProfile} from '../app/server/src/p2-015-reporter-profile.mjs';
import {buildThirdPartyReportSnapshot} from '../app/server/src/p2-007-third-party-reporter-directory.mjs';
import {createContactJourneyStore} from '../app/server/src/p2-015-contact-journey.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {formatEpochMsToShanghaiLocal} from '../app/server/src/platform/time-contract.mjs';
import {migrateTicketReporterSex} from '../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {PostgresPool,PostgresTransaction,PostgresQueryRow} from '../app/server/src/platform/postgres-pool.mjs';
import type {ReporterDirectoryPort} from '../contracts/p2_015_contracts.js';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {createReporterPhoneDirectory} from '../app/server/src/workbench-reporter-phones.mjs';
import {createWorkbenchReporterDirectory} from '../app/server/src/workbench-reporter-directory.mjs';
import {reporterIdentityHash} from '../app/server/src/p2-015-contact-journey.mjs';
import {createTicketReporterProfileWorker,readTicketReporterProfiles,ticketReporterProfilesSchemaReady} from '../app/server/src/ticket-reporter-profiles.mjs';
import {migrateTicketReporterProfiles} from '../app/server/scripts/ticket-reporter-profiles-migrate.mjs';
import {createP2016TicketQuery} from '../app/server/src/p2-016-ticket-query.mjs';
import {createWeb01WorkbenchQuery} from '../app/server/src/web01-workbench-query.mjs';

const key='web01-only-synthetic-identity-key',botId='bot-test',sender='user-test';
const input={source:'WECOM_DIRECTORY',source_provider:'WECOM_AIBOT',source_namespace:'WECOM_AIBOT',bot_id:botId,reporter_external_id:sender,
 reporter_identity_hash:reporterIdentityHash({provider:'WECOM_AIBOT',bot_id:botId,reporter_external_id:sender,hmac_key:key})};
const snapshot=(name='补全合成报修人')=>({source:'WECOM_DIRECTORY',version:'test/1',contact:{name},memberships:[{name:'合成信息科',role:'MEMBER'}],fetched_at:'2036-01-01 08:00:00'});
interface Fixture {pool:PostgresPool;databaseUrl:string;databaseName:string;origin:string;cookies:string[];principals:{id:string}[];tickets:{ticket:{id:string};intake:{intakeId:string}}[]}
const worker=(pool:PostgresPool,directoryPort:ReporterDirectoryPort)=>createTicketReporterProfileWorker({pool,botId,identityHmacKey:key,directoryPort,enabled:true});
async function clock(pool:PostgresPool,epoch:number){
 assert.ok(Number.isSafeInteger(epoch));
 // Only this isolated synthetic database's clock is moved; source rows and immutable snapshots stay intact.
 await pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS 'SELECT ${epoch}::bigint'`);
 await pool.query(`CREATE OR REPLACE FUNCTION platform.local_now() RETURNS timestamp without time zone LANGUAGE sql STABLE AS 'SELECT platform.local_from_epoch_ms(${epoch}::bigint)'`);
}
async function installed(run:(fixture:Fixture)=>Promise<void>){await withWeb01Fixture(async(f:Fixture)=>{
 await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'});await run(f);
});}

test('Bot directory converts the exact source identity and only retains name and department',async()=>{
 const paths:string[]=[];let foreign=false;
 const fetchImpl:typeof fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));assert.equal(url.origin,'https://qyapi.weixin.qq.com');assert.equal(init?.redirect,'error');assert.ok(init?.signal);paths.push(url.pathname);
  if(url.pathname.endsWith('/userid_to_openuserid')){assert.deepEqual(JSON.parse(String(init?.body)),{userid_list:[sender]});return Response.json({errcode:0,open_userid_list:[{userid:foreign?'other':sender,open_userid:'open-synthetic'}]});}
  if(url.pathname.endsWith('/user/get')){assert.equal(url.searchParams.get('userid'),'open-synthetic');return Response.json({errcode:0,userid:'open-synthetic',status:1,enable:1,name:'合成报修人',department:[7],main_department:7,mobile:'must-not-store'});}
  assert.equal(url.pathname,'/cgi-bin/department/get');return Response.json({errcode:0,department:{id:7,name:'合成科室'}});
 };
 const directory=createWorkbenchReporterDirectory({botId,identityHmacKey:key,accessTokenProvider:async()=> 'test-token',fetchImpl});
 const result=await directory.resolve(input);assert.equal(result.status,'RESOLVED');assert.deepEqual(result.snapshot.contact,{name:'合成报修人'});
 assert.deepEqual(result.snapshot.memberships,[{name:'合成科室',role:'MEMBER'}]);assert.equal(JSON.stringify(result).includes('must-not-store'),false);assert.equal(JSON.stringify(result).includes('open-synthetic'),false);
 assert.deepEqual(paths,['/cgi-bin/batch/userid_to_openuserid','/cgi-bin/user/get','/cgi-bin/department/get']);
 for(const altered of [{...input,bot_id:'other-bot'},{...input,source_namespace:'APP_OPEN_USERID'},{...input,reporter_identity_hash:'0'.repeat(64)}])assert.equal((await directory.resolve(altered)).status,'NOT_FOUND');
 assert.equal(paths.length,3);foreign=true;assert.equal((await directory.resolve(input)).status,'NOT_FOUND');assert.equal(paths.length,4);
});

test('a late personnel Provider cannot release the actual directory slot at its caller deadline',{timeout:7000},async()=>{
 let calls=0,settle:((r:Response)=>void)|undefined;
 const directory=createWorkbenchReporterDirectory({botId,identityHmacKey:key,accessTokenProvider:async()=> 'test-token',fetchImpl:async()=>{calls++;return new Promise<Response>(resolve=>{settle=resolve;});}});
 const first=await directory.resolve(input);assert.equal(first.status,'DEFERRED');assert.equal((await directory.resolve(input)).status,'DEFERRED');assert.equal(calls,1);
 assert.ok(settle);settle(Response.json({errcode:0,open_userid_list:[]}));await new Promise<void>(resolve=>setImmediate(resolve));
});

test('historical preview reads only approved retained original evidence and exhaustively partitions the batch',async t=>{
 await installed(async f=>{
  const epoch=Date.now(), stamp=(delta:number)=>formatEpochMsToShanghaiLocal(String(epoch+delta));
  const ids=f.tickets.slice(1,10).map(row=>row.ticket.id);
  assert.equal(ids.length,9);
  const historical=buildThirdPartyReportSnapshot({snapshot_version:'approved-at-intake',nickname:'合成历史姓名',
   phone:'18800009999',sex:'fixture-code',account_status:'ACTIVE'},null,stamp(0));
  const store=createContactJourneyStore();
  await transactionP2016(f.pool,async tx=>{
   for(const [index,row] of f.tickets.slice(1,10).entries()){
    const ttl=index===4?1000:86400000;
    await store.ensureJourney({transaction:tx,input:{entry_mode:'GROUP_MENTION_INLINE',
     origin_intake_id:row.intake.intakeId,linked_ticket_id:row.ticket.id,
     reporter_identity_hash:index===2?'a'.repeat(64):input.reporter_identity_hash,
     profile_resolution_status:index===3?'DEFERRED':'RESOLVED',profile_snapshot:index===3?{}:historical,
     evaluation_due_at:stamp(3600000),evaluation_due_epoch_ms:String(epoch+3600000),
     reported_at:stamp(0),privacy_class:'INTERNAL',retention_until:stamp(ttl),retention_until_epoch_ms:String(epoch+ttl)}});
   }
  });
  const options={databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply' as const};
  const batch={batchId:randomUUID(),expectedDatabase:f.databaseName,ticketIds:ids,dictionaryRevision:1,
   bot:{botId,identityHmacKey:key},authorizedTickets:async()=>new Set(ids.filter((_,i)=>i!==5)),
   dictionaries:new Map([['approved-at-intake',{male:'fixture-code',female:'other-code'}]])};
  await assert.rejects(previewHistoricalReporterSex(f.pool,batch),/BASELINE_REQUIRED/);
  await migrateTicketReporterSex(options);
  await worker(f.pool,{resolve:async()=>({status:'DEFERRED',snapshot:{}})}).runOnce();
  await f.pool.query("UPDATE intake.ticket_reporter_profile SET reporter_sex='MALE',sex_source='HISTORICAL_EVIDENCE' WHERE ticket_id=$1",[ids[0]]);
  await f.pool.query("UPDATE intake.contact_journey SET profile_snapshot_hash=repeat('b',64) WHERE linked_ticket_id=$1",[ids[6]]);
  await f.pool.query('UPDATE intake.contact_journey SET linked_ticket_id=NULL WHERE linked_ticket_id=$1',[ids[7]]);
  await clock(f.pool,epoch+3000);
  const read=async()=> (await f.pool.query(`SELECT p::text,j::text FROM intake.ticket_reporter_profile p
    JOIN intake.contact_journey j ON j.origin_intake_id=p.source_intake_id ORDER BY p.ticket_id`)).rows;
  const before=await read();
  const report=await previewHistoricalReporterSex(f.pool,batch);
  assert.deepEqual(report.counts,{eligible:2,existing:1,noEvidence:1,expired:1,ineligible:1,conflict:3});
  assert.equal(Object.values(report.counts).reduce((n,c)=>n+c,0),report.total);
  assert.equal(report.total,ids.length);
  assert.equal(report.liveAuthorized,false);
  assert.equal(report.dictionaryRevision,1);
  assert.match(report.baseline,/081/);
  const json=JSON.stringify(report);
  for(const secret of [...ids,input.reporter_identity_hash,'合成历史姓名','18800009999','fixture-code','MALE',key,sender,botId]){
   assert.ok(!json.includes(secret));
  }
  assert.deepEqual(await previewHistoricalReporterSex(f.pool,{...batch,ticketIds:[...ids].reverse()}),report);
  assert.equal((await previewHistoricalReporterSex(f.pool,{...batch,dictionaries:new Map()})).counts.eligible,0);
  assert.equal((await previewHistoricalReporterSex(f.pool,{...batch,bot:{...batch.bot,botId:'other-bot'}})).counts.eligible,0);
  const denied=await previewHistoricalReporterSex(f.pool,{...batch,authorizedTickets:async()=>new Set<string>()});
  assert.equal(denied.counts.ineligible,ids.length);
  await assert.rejects(previewHistoricalReporterSex(f.pool,{...batch,expectedDatabase:'wrong'}),/BASELINE_REQUIRED/);
  await assert.rejects(previewHistoricalReporterSex(f.pool,{...batch,ticketIds:[...ids,...ids]}),/INVALID_REPORTER_PREVIEW_BATCH/);
  let reads=0;
  await assert.rejects(previewHistoricalReporterSex(f.pool,{...batch,
   authorizedTickets:async()=>new Set(++reads===1?ids:[])}),/AUTHORITY_CHANGED/);
  assert.deepEqual(await read(),before);
  t.diagnostic(JSON.stringify(report));
 });
});

test('MRD-36 historical repair binds the approved snapshot, resumes in pages and reverts only its own unchanged writes',async t=>{
 await installed(async f=>{
  const options={databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName},apply={...options,mode:'apply' as const};
  await assert.rejects(migrateReporterHistory(options),/BASELINE_REQUIRED/);
  await migrateTicketReporterSex(apply);
  await assert.rejects(migrateReporterHistory({...apply,expectedDatabase:'wrong'}),/WRONG_DATABASE/);
  assert.equal((await migrateReporterHistory(options)).status,'PENDING');
  assert.equal((await migrateReporterHistory(apply)).status,'APPLIED');
  assert.equal((await migrateReporterHistory(apply)).status,'NOOP_ALREADY_APPLIED');
  const epoch=Math.floor(Date.now()/1000)*1000,stamp=(offset:number)=>formatEpochMsToShanghaiLocal(String(epoch+offset));
  const tickets=f.tickets.slice(1,11).sort((a,b)=>a.ticket.id.localeCompare(b.ticket.id));
  const ids=tickets.map(row=>row.ticket.id);
  assert.equal(ids.length,10);
  const snapshot=buildThirdPartyReportSnapshot({snapshot_version:'approved',account_status:'ACTIVE',sex:'source-code'},null,stamp(0));
  const {version:_version,fetched_at:_time,...undated}=snapshot;
  const unknownTime={...undated,version:'third-party-member-'+hashReporterProfile(undated)};
  const store=createContactJourneyStore();
  await transactionP2016(f.pool,async tx=>{
   for(const [index,row] of tickets.entries())await store.ensureJourney({transaction:tx,input:{
    entry_mode:'GROUP_MENTION_INLINE',origin_intake_id:row.intake.intakeId,linked_ticket_id:row.ticket.id,
    reporter_identity_hash:input.reporter_identity_hash,profile_resolution_status:'RESOLVED',
    profile_snapshot:index===1?unknownTime:snapshot,evaluation_due_at:stamp(60000),evaluation_due_epoch_ms:String(epoch+60000),
    reported_at:stamp(0),privacy_class:'INTERNAL',retention_until:stamp(86400000),retention_until_epoch_ms:String(epoch+86400000),
   }});
  });
  await worker(f.pool,{resolve:async()=>({status:'DEFERRED',snapshot:{}})}).runOnce();
  await clock(f.pool,epoch+5000);
  async function otherWriter(tx:PostgresTransaction,index:number){
   const ticket=tickets[index];assert.ok(ticket);
   assert.equal(await fillTicketReporterSex(tx,{ticketId:ticket.ticket.id,intakeId:ticket.intake.intakeId,
    identityHash:input.reporter_identity_hash,value:'FEMALE',source:'LATER_LOOKUP',capturedEpochMs:String(epoch+5000)},true),'FILLED');
  }
  await otherWriter(f.pool,9);
  const granted=new Set(ids);
  const batch={batchId:randomUUID(),expectedDatabase:f.databaseName,ticketIds:ids,dictionaryRevision:1,
   bot:{botId,identityHmacKey:key},authorizedTickets:async()=>new Set(granted),
   dictionaries:new Map([['approved',{male:'source-code',female:'different'}]])};
  const preview=await previewHistoricalReporterSex(f.pool,batch);
  assert.equal(preview.counts.eligible,9);assert.equal(preview.counts.existing,1);
  const approval:HistoryStep={batch,action:'REGISTER',actorId:randomUUID(),approvalId:randomUUID(),
   planDigest:preview.planDigest,limit:1,authorize:async()=>true};
  const step=(changes:Partial<HistoryStep>={})=>runReporterHistoryStep(f.pool,{...approval,...changes});
  const facts=async()=> (await f.pool.query(`SELECT
    (SELECT count(*) FROM pilot_ticket.ticket_event) events,(SELECT count(*) FROM communication.outbox) messages,
    (SELECT count(*) FROM communication.delivery) deliveries,(SELECT count(*) FROM notification.outbox) notifications,
    (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM intake.contact_journey j) journeys,
    (SELECT jsonb_agg(to_jsonb(p)-ARRAY['reporter_sex','sex_source','sex_captured_epoch_ms','updated_epoch_ms'] ORDER BY ticket_id)
      FROM intake.ticket_reporter_profile p) other_profile_fields`)).rows;
  const values=async()=> (await f.pool.query<{reporter_sex:string|null;sex_source:string|null;captured:string|null}>(
   'SELECT reporter_sex,sex_source,sex_captured_epoch_ms::text AS captured FROM intake.ticket_reporter_profile WHERE ticket_id=ANY($1::uuid[]) ORDER BY ticket_id',[ids])).rows;
  const before=await facts(),beforeValues=await values();
  await assert.rejects(step({authorize:async()=>false}),/HISTORY_DENIED/);
  await assert.rejects(step({action:'APPLY'}),/NOT_REGISTERED/);
  await assert.rejects(step({planDigest:'0'.repeat(64)}),/PREVIEW_STALE/);
  const registered=await step();assert.equal(registered.planned,9);
  assert.deepEqual(await step(),registered);assert.deepEqual(await values(),beforeValues);
  await assert.rejects(step({action:'APPLY',batch:{...batch,ticketIds:ids.slice(0,9)}}),/SCOPE_CHANGED/);
  // Lose maintenance authorization at the final check, after a profile and item changed.
  await assert.rejects(step({action:'APPLY',authorize:async tx=>!(await tx.query(
   "SELECT 1 FROM reporter_history.item WHERE outcome='APPLIED'")).rowCount}),/HISTORY_DENIED/);
  assert.deepEqual(await values(),beforeValues);assert.deepEqual(await step(),registered);
  const one=await step({action:'APPLY'});assert.equal(one.applied,1);assert.equal(one.remaining,8);
  // Resume on a different connection after interruption. A competing source
  // already holds the profile row and commits before the resumed page can fill it.
  const db=await f.pool.connect();
  let announce:(pid:number)=>void=()=>{throw Error('missing preview connection');};
  const ready=new Promise<number>(resolve=>{announce=resolve;});
  try{
   await db.query('BEGIN');await otherWriter(db,2);
   const concurrent=step({action:'APPLY',limit:2,authorize:async tx=>{
    const pid=(await tx.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    assert.ok(pid);announce(pid);return true;
   }});
   const pid=await Promise.race([ready,concurrent.then(()=>{throw Error('competing update unexpectedly skipped the lock');})]);
   const stop=performance.now()+2000;
   while(!(await db.query('SELECT 1 WHERE pg_backend_pid()=ANY(pg_blocking_pids($1))',[pid])).rowCount){
    assert.ok(performance.now()<stop,'history must wait on the concurrent profile writer');
    await new Promise(resolve=>setTimeout(resolve,10));
   }
   await db.query('COMMIT');await concurrent;
  }finally{db.release(true);}
  const withdrawn=ids[3];assert.ok(withdrawn);granted.delete(withdrawn);
  await Promise.all([step({action:'APPLY',limit:2}),step({action:'APPLY',limit:2})]);
  const applied=await step({action:'APPLY',limit:10});
  assert.deepEqual(applied,{batchId:batch.batchId,planned:9,applied:7,conflicts:1,ineligible:1,pending:0,reverted:0,preserved:0,remaining:0});
  assert.deepEqual(await step({action:'APPLY'}),applied);
  const written=await values();
  assert.deepEqual(written[0],{reporter_sex:'MALE',sex_source:'HISTORICAL_EVIDENCE',captured:String(epoch)});
  assert.equal(written[1]?.captured,null);assert.equal(written[2]?.sex_source,'LATER_LOOKUP');
  assert.equal(written[3]?.reporter_sex,null);assert.deepEqual(written[9],beforeValues[9]);
  assert.deepEqual(await facts(),before);
  // A real correction and an ABA change in the same clock tick must both survive.
  await f.pool.query("UPDATE intake.ticket_reporter_profile SET reporter_sex='FEMALE' WHERE ticket_id IN ($1,$2)",[ids[5],ids[6]]);
  await f.pool.query("UPDATE intake.ticket_reporter_profile SET reporter_sex='MALE' WHERE ticket_id=$1",[ids[6]]);
  const corrected=await values();
  await assert.rejects(step({action:'ROLLBACK'}),/HISTORY_DENIED/);
  const rollback={action:'ROLLBACK' as const,approvalId:randomUUID()};
  assert.equal((await step(rollback)).remaining,6);
  await assert.rejects(step({action:'APPLY'}),/HISTORY_DENIED/);
  const reverted=await step({...rollback,limit:10});
  assert.equal(reverted.reverted,5);assert.equal(reverted.preserved,2);assert.equal(reverted.remaining,0);
  assert.deepEqual(await step(rollback),reverted);
  assert.deepEqual(await values(),corrected.map((row,i)=>[2,5,6,9].includes(i)?row:beforeValues[i]));
  assert.deepEqual(await facts(),before);
  assert.equal((await f.pool.query('SELECT 1 FROM reporter_history.item WHERE batch_id=$1',[batch.batchId])).rowCount,9);
  assert.equal((await f.pool.query('SELECT 1 FROM reporter_history.batch WHERE rollback_approval_id=$1',[rollback.approvalId])).rowCount,1);
  await f.pool.query('ALTER TABLE reporter_history.item DROP CONSTRAINT item_pkey');
  await assert.rejects(step(rollback),/SCHEMA_DRIFT/);
  t.diagnostic(JSON.stringify({applied,reverted}));
 });
});

test('067 checks the exact database and rejects unreceipted or damaged schema',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  assert.equal(await ticketReporterProfilesSchemaReady(f.pool),false);
  await assert.rejects(migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:'wrong',mode:'apply'}),/MIGRATION_INVALID/u);
  assert.equal((await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName})).status,'PENDING');
  assert.equal((await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'})).status,'APPLIED');
  assert.equal((await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'})).status,'NOOP_ALREADY_APPLIED');
  await f.pool.query('DROP TRIGGER ticket_reporter_profile_source_immutable ON intake.ticket_reporter_profile');
  assert.equal(await ticketReporterProfilesSchemaReady(f.pool),false);
  await assert.rejects(migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'}),/MIGRATION_INVALID/u);
 },{partialSchemaOnly:true});
 await withWeb01Fixture(async(f:Fixture)=>{
  assert.equal(await ticketReporterProfilesSchemaReady(f.pool),true);
  assert.equal((await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName})).status,'NOOP_ALREADY_APPLIED');
 });
});

test('081 upgrades only a valid 067, checks the exact extension and retains authorized evidence across write rollback',async()=>{
 await installed(async f=>{
  const ticket=f.tickets[0],other=f.tickets[1],principal=f.principals[0];assert.ok(ticket&&other&&principal);
  const query=createP2016TicketQuery({pool:f.pool,enabled:true,workbenchReporterProfilesEnabled:true});
  const cards=createWeb01WorkbenchQuery({pool:f.pool,query,reporterProfilesEnabled:true});
  const id=ticket.ticket.id,authContext={principal_id:principal.id};
  const detail={authContext,kind:'ticket',id,cursor:null,limit:10};
  const options={databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName};
  const apply={...options,mode:'apply' as const};
  await worker(f.pool,{resolve:async()=>({status:'DEFERRED',snapshot:{}})}).runOnce();
  const old=await cards.detail(detail);
  assert.equal(Object.hasOwn(old,'reporter_sex'),false);
  assert.equal((await cards.detail({...detail,includeReporterSex:true})).reporter_sex,null);
  const ledger=async()=> (await f.pool.query('SELECT m::text FROM platform.schema_migration m ORDER BY migration_id')).rows;
  const before=await ledger();
  assert.equal(await reporterProfileVersion(f.pool),'067');
  await assert.rejects(migrateTicketReporterSex({...apply,expectedDatabase:'wrong'}),/DATABASE_MISMATCH/u);
  assert.equal((await migrateTicketReporterSex(options)).status,'PENDING');
  assert.equal(await reporterProfileVersion(f.pool),'067');
  const first=await Promise.all([migrateTicketReporterSex(apply),migrateTicketReporterSex(apply)]);
  assert.deepEqual(first.map(m=>m.status).sort(),['APPLIED','NOOP_ALREADY_APPLIED']);
  assert.equal((await migrateTicketReporterSex(options)).status,'NOOP_ALREADY_APPLIED');
  assert.equal((await migrateTicketReporterProfiles(options)).status,'NOOP_ALREADY_APPLIED');
  assert.equal(await reporterProfileVersion(f.pool),'081');
  assert.deepEqual(await ledger(),before);
  assert.equal((await cards.detail({...detail,includeReporterSex:true})).reporter_sex,null);
  const profile=(await f.pool.query<{reporter_identity_hash:string}>(
    'SELECT reporter_identity_hash FROM intake.ticket_reporter_profile WHERE ticket_id=$1',[id])).rows[0];assert.ok(profile);
  const input={ticketId:id,intakeId:ticket.intake.intakeId,identityHash:profile.reporter_identity_hash,
    value:'FEMALE' as const,source:'REPORT_SNAPSHOT' as const,capturedEpochMs:String(Date.UTC(2026,1,1))};
  assert.equal(await fillTicketReporterSex(f.pool,input),'DISABLED');
  assert.equal(await fillTicketReporterSex(f.pool,{...input,intakeId:other.intake.intakeId},true),'UNCHANGED');
  assert.equal(await fillTicketReporterSex(f.pool,{...input,identityHash:'inexact'},true),'UNCHANGED');
  await assert.rejects(fillTicketReporterSex(f.pool,{...input,capturedEpochMs:null},true),{code:'23514'});
  await assert.rejects(f.pool.query("UPDATE intake.ticket_reporter_profile SET reporter_sex='MALE' WHERE ticket_id=$1",[id]),{code:'23514'});
  assert.equal(await fillTicketReporterSex(f.pool,input,true),'FILLED');
  assert.equal(await fillTicketReporterSex(f.pool,{...input,value:'MALE'},true),'UNCHANGED');
  assert.equal(await fillTicketReporterSex(f.pool,{...input,value:'MALE'},false),'DISABLED');
  const sex={value:'FEMALE',source:'REPORT_SNAPSHOT',captured_at:'2026-02-01 08:00:00'};
  assert.deepEqual((await cards.detail({...detail,includeReporterSex:true})).reporter_sex,sex);
  assert.deepEqual((await cards.detail(detail)).item.reporter_profile,old.item.reporter_profile);
  assert.equal(Object.hasOwn(await cards.detail(detail),'reporter_sex'),false);
  const disabled=createWeb01WorkbenchQuery({pool:f.pool,query,reporterProfilesEnabled:false});
  assert.equal(Object.hasOwn(await disabled.detail({...detail,includeReporterSex:true}),'reporter_sex'),false);

  const db=await f.pool.connect();
  try{
   await db.query('BEGIN');
   await db.query('DELETE FROM intake.ticket_reporter_profile WHERE ticket_id=$1',[other.ticket.id]);
   await assert.rejects(db.query(`INSERT INTO intake.ticket_reporter_profile
    (ticket_id,source_intake_id,source_provider,source_channel,source_label,source_bot_id,reporter_identity_hash,state,created_epoch_ms,updated_epoch_ms)
    SELECT $2,source_intake_id,source_provider,source_channel,source_label,source_bot_id,reporter_identity_hash,'UNAVAILABLE',created_epoch_ms,updated_epoch_ms
    FROM intake.ticket_reporter_profile WHERE ticket_id=$1`,[id,other.ticket.id]),{code:'23503',constraint:'ticket_reporter_profile_origin'});
   await db.query('ROLLBACK');
   for(const change of [
    'ALTER TABLE intake.ticket_reporter_profile DROP COLUMN sex_source',
    'ALTER TABLE intake.ticket_reporter_profile ADD extra text',
    'ALTER TABLE intake.ticket_reporter_profile DROP CONSTRAINT ticket_reporter_profile_origin',
    'ALTER TABLE intake.ticket_reporter_profile DROP CONSTRAINT ticket_reporter_profile_sex, ADD CONSTRAINT ticket_reporter_profile_sex CHECK (true)',
    'ALTER TABLE intake.ticket_reporter_profile DROP CONSTRAINT ticket_reporter_profile_material',
    'DELETE FROM workbench_reporter.schema_migration',
    "UPDATE workbench_reporter.schema_migration SET checksum_sha256=repeat('0',64)",
    "DELETE FROM platform.schema_migration WHERE migration_id='067_ticket_reporter_profiles'",
   ]){
    await db.query('BEGIN');await db.query(change);
    assert.equal(await ticketReporterProfilesSchemaReady(db),false,change);
    await db.query('ROLLBACK');
   }
  }finally{db.release(true);}
  assert.equal(await ticketReporterProfilesSchemaReady(f.pool),true);
  // Revocation while waiting for the new material must still win at the original final READ.
  let revoked=false;
  const delayed:PostgresTransaction={async query<R extends PostgresQueryRow=Record<string,unknown>>(sql:string,values?:unknown[]){
   const result=await f.pool.query<R>(sql,values);
   if(sql.includes('SELECT p.reporter_sex AS value')){
    await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[principal.id]);revoked=true;
   }
   return result;
  }};
  await assert.rejects(createWeb01WorkbenchQuery({pool:delayed,query,reporterProfilesEnabled:true})
    .detail({...detail,includeReporterSex:true}),/FORBIDDEN/u);
  assert.equal(revoked,true);
  await assert.rejects(cards.detail({...detail,includeReporterSex:true}),/FORBIDDEN/u);
 });
});

test('deferred Bot details recover after restart and remain authorized years after source expiry and Ticket closure',async()=>{
 await installed(async f=>{
  const ticket=f.tickets[0],principal=f.principals[0];assert.ok(ticket&&principal);const id=ticket.ticket.id;
  const original=(await f.pool.query('SELECT profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1',[ticket.intake.intakeId])).rows[0];
  const epoch=Date.UTC(2036,0,1);await clock(f.pool,epoch);let calls=0;
  const port:ReporterDirectoryPort={resolve:async()=>++calls===1?{status:'DEFERRED',snapshot:{}}:{status:'RESOLVED',snapshot:snapshot()}};
  await worker(f.pool,port).runOnce();assert.equal(calls,1);
  await worker(f.pool,port).runOnce();assert.equal(calls,1,'restart preserves the next attempt time');
  await clock(f.pool,epoch+600000);await worker(f.pool,port).runOnce();assert.equal(calls,2);
  let retained=(await readTicketReporterProfiles(f.pool,[id])).get(id);assert.ok(retained);assert.equal(retained.name,'补全合成报修人');assert.equal(retained.department,'合成信息科');assert.equal(retained.source,'LATER_LOOKUP');
  assert.deepEqual((await f.pool.query('SELECT profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1',[ticket.intake.intakeId])).rows[0],original);
  const query=createP2016TicketQuery({pool:f.pool,enabled:true,workbenchReporterProfilesEnabled:true}),cards=createWeb01WorkbenchQuery({pool:f.pool,query,reporterProfilesEnabled:true});
  const authContext={principal_id:principal.id};
  let detail=await cards.detail({authContext,kind:'ticket',id,cursor:null,limit:10});assert.equal(detail.item.reporter_name,retained.name);assert.equal(detail.item.source,'WECOM_GROUP');
  await f.pool.query("UPDATE pilot_ticket.ticket SET status='COMPLETED',terminal_at=platform.local_now(),terminal_epoch_ms=NULL WHERE id=$1",[id]);
  await clock(f.pool,Date.UTC(2046,0,1));await worker(f.pool,port).runOnce();assert.equal(calls,2,'completed material is not reacquired or cleared');
  retained=(await readTicketReporterProfiles(f.pool,[id])).get(id);assert.equal(retained?.name,'补全合成报修人');
  detail=await cards.detail({authContext,kind:'ticket',id,cursor:null,limit:10});assert.equal(detail.item.reporter_department,'合成信息科');
  const contact=await query.reporterContact({authContext,ticketId:id});assert.ok('retained_profile' in contact);
  assert.deepEqual(contact.retained_profile,{name:'补全合成报修人',department:'合成信息科',captured_at:'2036-01-01 08:00:00',source:'LATER_LOOKUP'});
  await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[principal.id]);
  await assert.rejects(cards.detail({authContext,kind:'ticket',id,cursor:null,limit:10}),/FORBIDDEN/u);
  await assert.rejects(query.reporterContact({authContext,ticketId:id}),/FORBIDDEN/u);
 });
});

test('manual Ticket name, department and source persist without retaining contact numbers or requesting a Provider',async()=>{
 await withWeb01Fixture(async(f:Fixture)=>{
  await migrateTicketReporterProfiles({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'});
  const cookie=f.cookies[0];assert.ok(cookie);
  const response=await fetch(f.origin+'/api/lifecycle/bootstrap',{headers:{cookie}}),bootstrap:unknown=await response.json();
  assert.ok(bootstrap&&typeof bootstrap==='object'&&'csrf_token' in bootstrap&&typeof bootstrap.csrf_token==='string');
  const command={schema_version:1,client_command_id:randomUUID(),source:'PHONE',description:'合成电话故障',location:{text:null,unknown:true},reporter:{verification:'UNVERIFIED',name:'永久合成报修人',contact:'合成内线不可复制',department:'永久合成科室'}};
  const admitted=await fetch(f.origin+'/api/workbench/reports',{method:'POST',headers:{cookie,origin:f.origin,'content-type':'application/json','idempotency-key':command.client_command_id,'x-csrf-token':bootstrap.csrf_token},body:JSON.stringify(command)});
  assert.equal(admitted.status,202);await admitted.arrayBuffer();
  const receipt=async()=> (await f.pool.query('SELECT r::text FROM pilot_ticket.ticket_command_receipt r WHERE client_command_id=$1',[command.client_command_id])).rows;
  const published=await receipt();assert.equal(published.length,1);
  const original=await fetch(f.origin+'/api/workbench/reports/commands/'+command.client_command_id,{headers:{cookie}});
  assert.equal(original.status,200);const originalBytes=await original.text();
  assert.equal((await migrateTicketReporterSex({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'})).status,'APPLIED');
  const replay=await fetch(f.origin+'/api/workbench/reports/commands/'+command.client_command_id,{headers:{cookie}});
  assert.equal(replay.status,200);assert.equal(await replay.text(),originalBytes);
  assert.deepEqual(await receipt(),published);
  const ticket=(await f.pool.query<{id:string}>("SELECT t.id::text FROM pilot_ticket.ticket t JOIN intake.service_intake i ON i.id=t.source_intake_id WHERE i.source_provider='STAFF_MANUAL_REPORT'")).rows[0];assert.ok(ticket);
  let calls=0;const run=worker(f.pool,{resolve:async()=>{calls++;return {status:'DEFERRED',snapshot:{}};}});
  await run.runOnce();assert.equal(calls,0);
  await f.pool.query("UPDATE pilot_ticket.ticket SET status='COMPLETED',terminal_at=platform.local_now(),terminal_epoch_ms=NULL WHERE id=$1",[ticket.id]);await clock(f.pool,Date.UTC(2046,0,1));
  const retained=(await readTicketReporterProfiles(f.pool,[ticket.id])).get(ticket.id);assert.ok(retained);
  assert.equal(retained.name,'永久合成报修人（身份未核实）');assert.equal(retained.department,'永久合成科室');assert.equal(retained.source_channel,'MANUAL');assert.equal(retained.source_label,'电话代录');
  assert.equal(JSON.stringify((await f.pool.query('SELECT * FROM intake.ticket_reporter_profile WHERE ticket_id=$1',[ticket.id])).rows).includes('合成内线不可复制'),false);
 },{workbenchManualReportsEnabled:true,workbenchDraftRecoveryEnabled:true});
});

test('retained profile reads recheck current READ after the database wait, including an empty profile',async()=>{
 await installed(async f=>{
  const ticket=f.tickets[0],principal=f.principals[0];assert.ok(ticket&&principal);
  const id=ticket.ticket.id,authContext={principal_id:principal.id};let revoke=false,source=false;
  const delayed:PostgresTransaction={async query<R extends PostgresQueryRow=Record<string,unknown>>(sql:string,values?:unknown[]){
   const result=await f.pool.query<R>(sql,values);
   if(revoke&&sql.includes(source?'FROM intake.channel_leg l':'FROM intake.ticket_reporter_profile p')){revoke=false;await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[principal.id]);}
   return result;
  }};
  const query=createP2016TicketQuery({pool:delayed,enabled:true,workbenchReporterProfilesEnabled:true});
  source=true;revoke=true;await assert.rejects(createP2016TicketQuery({pool:delayed,enabled:true}).reporterContact({authContext,ticketId:id}),/FORBIDDEN/u);
  await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=true WHERE id=$1',[principal.id]);source=false;
  revoke=true;await assert.rejects(query.reporterContact({authContext,ticketId:id}),/FORBIDDEN/u);
  await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=true WHERE id=$1',[principal.id]);
  await clock(f.pool,Date.UTC(2036,0,1));await worker(f.pool,{resolve:async()=>({status:'RESOLVED',snapshot:snapshot()})}).runOnce();
  revoke=true;await assert.rejects(createWeb01WorkbenchQuery({pool:delayed,query,reporterProfilesEnabled:true}).detail({authContext,kind:'ticket',id,cursor:null,limit:10}),/FORBIDDEN/u);
 });
});

test('persistent attempt limits and claim tokens fence restarts and stale profile completions',async()=>{
 await installed(async f=>{
  const ticket=f.tickets[0];assert.ok(ticket);const id=ticket.ticket.id,epoch=Date.UTC(2036,0,1);await clock(f.pool,epoch);
  let enteredResolve:(()=>void)|undefined,settle:((v:Awaited<ReturnType<ReporterDirectoryPort['resolve']>>)=>void)|undefined;
  const entered=new Promise<void>(resolve=>{enteredResolve=resolve;});
  const old=worker(f.pool,{resolve:async()=>{enteredResolve?.();return new Promise(resolve=>{settle=resolve;});}}).runOnce();
  await entered;await clock(f.pool,epoch+600000);
  try{
   await worker(f.pool,{resolve:async()=>({status:'RESOLVED',snapshot:snapshot('新领取结果')})}).runOnce();
  }finally{settle?.({status:'RESOLVED',snapshot:snapshot('迟到结果')});await old;}
  assert.equal((await readTicketReporterProfiles(f.pool,[id])).get(id)?.name,'新领取结果');
  await f.pool.query("UPDATE intake.ticket_reporter_profile SET state='PARTIAL',reporter_department=NULL,attempts=7,next_attempt_epoch_ms=0 WHERE ticket_id=$1",[id]);
  let calls=0;const unavailable:ReporterDirectoryPort={resolve:async()=>{calls++;return {status:'DEFERRED',snapshot:{}};}};
  await worker(f.pool,unavailable).runOnce();await clock(f.pool,Date.UTC(2046,0,1));await worker(f.pool,unavailable).runOnce();
  assert.equal(calls,1);const row=(await f.pool.query<{attempts:number;state:string}>('SELECT attempts,state FROM intake.ticket_reporter_profile WHERE ticket_id=$1',[id])).rows[0];
  assert.deepEqual(row,{attempts:8,state:'UNAVAILABLE'});assert.equal((await readTicketReporterProfiles(f.pool,[id])).get(id)?.name,'新领取结果');
 });
});

function reporterFieldsFixture({
 mobile='13800000000',treeMobile='13800000000',sex='s2',phones=true,sexAllowed=true,
 conflict=false,afterDetail='current',dictionary={male:'s1',female:'s2'},
}:{
 mobile?:unknown;treeMobile?:unknown;sex?:unknown;phones?:boolean;sexAllowed?:boolean;
 conflict?:boolean;afterDetail?:'current'|'revoked'|'inactive'|'replaced'|'changed-name'|'changed-subject';
 dictionary?:{male:string;female:string};
}={}){
 const identity={memberId:'application-member',namespace:'APP_OPEN_USERID' as const,corpId:'corp',appId:'42'};
 const scope={corpId:identity.corpId,agentId:identity.appId},name='合成报修人',rootRef='isolated-root';
 const calls={members:0,trees:0,details:0};
 let authorized=true;
 const fetchImpl:typeof fetch=async(value,init)=>{
  const path=new URL(String(value)).pathname;
  if(path.endsWith('/user/get')){
   const final=++calls.members===2;
   if(final&&afterDetail==='revoked')authorized=false;
   if(final&&afterDetail==='changed-subject')identity.memberId='other';
   return Response.json({errcode:0,userid:final&&afterDetail==='replaced'?'other':'application-member',
    status:final&&afterDetail==='inactive'?2:1,name:final&&afterDetail==='changed-name'?'另一个人':name});
  }
  if(path.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic'}});
  if(path.endsWith('/getOrganizationTree')){
   calls.trees++;
   const users=Array.from({length:45},(_,i)=>({user_id:'person-'+i,tuishiben_id:'employee-'+i,
    wecom_id:i===17?identity.memberId:'other-'+i,nickname:name,phone:treeMobile}));
   return Response.json({result:'TRUE',data:[{id:'org',name:'科室',users}]});
  }
  assert.ok(path.endsWith('/getUserInfo'));
  assert.equal(new URLSearchParams(String(init?.body)).get('uid'),'employee-17');
  calls.details++;
  return Response.json({result:'TRUE',data:{user_id:conflict?'person-18':'person-17',employee_id:'employee-17',
   nickname:name,phoneno:mobile,sex}});
 };
 const port=createReporterPhoneDirectory({scope,...(phones?{phones:{rootRef}}:{}),...(sexAllowed?{sex:{rootRef,dictionary}}:{}),
  keyProvider:()=> 'synthetic',accessTokenProvider:async()=> 'synthetic',fetchImpl,authorize:()=>authorized});
 return {port,calls,identity};
}

test('reporter fields are independently optional, with a single detail lookup and final member check',async()=>{
 const phone='13800000000';
 for(const [options,mobile,sex] of [
  [{},phone,'FEMALE'],[{mobile:null,sex:'s1'},null,'MALE'],[{sex:null},phone,null],[{mobile:null,sex:null},null,null],
  [{mobile:'invalid'},null,'FEMALE'],[{mobile:'9'.repeat(65)},null,'FEMALE'],[{treeMobile:1234},null,'FEMALE'],
  [{sex:'unrecognized'},phone,null],[{sex:2},phone,null],[{sex:'s2 '},phone,null],[{sex:'z'.repeat(33)},phone,null],
  [{sexAllowed:false},phone,null],[{dictionary:{male:'s2',female:'s2'}},phone,null],
  [{phones:false,treeMobile:'13900000000'},null,'FEMALE'],
 ] as const){
  const {port,calls,identity}=reporterFieldsFixture(options);
  try{
   const fields=await port.readFields(identity);
   assert.ok(fields);assert.equal(fields.mobile,mobile);assert.equal(fields.sex,sex);
   assert.deepEqual(calls,{members:2,trees:1,details:1});
  }finally{port.close();}
 }
});

test('reporter fields reject mismatched source, conflicting profiles and changed authorization after waiting',async()=>{
 for(const afterDetail of ['inactive','revoked','replaced','changed-name','changed-subject'] as const){
  const {port,calls,identity}=reporterFieldsFixture({mobile:null,afterDetail});
  try{
   assert.equal(await port.readFields(identity),null,afterDetail);
   assert.deepEqual(calls,{members:2,trees:1,details:1});
  }finally{port.close();}
 }
 for(const options of [{conflict:true},{mobile:'13900000000'}]){
  const {port,calls,identity}=reporterFieldsFixture(options);
  try{
   assert.equal(await port.readFields({...identity,corpId:'other'}),null);
   assert.equal(await port.readFields({...identity,appId:'other'}),null);
   for(const bad of [{source_app_scope:'other'},{source_corp_scope:'other'},{source_provider:'WECOM_AIBOT'}]){
    const result=await port.directoryPort.resolve({source:'THIRD_PARTY_STAFF_DIRECTORY',source_provider:'YIXIAOXIU_WEB',
     source_namespace:'APP_OPEN_USERID',reporter_external_id:identity.memberId,...bad});
    assert.equal(result.status,'DEFERRED');
   }
   assert.equal(calls.members,0);
   assert.equal(await port.readFields(identity),null);
   assert.equal(calls.details,1);
  }finally{port.close();}
 }
});

test('legacy phone-only permissions and payloads stay separate from an independent sex grant',async()=>{
 for(const sexAllowed of [false,true]){
  const {port,calls,identity}=reporterFieldsFixture({phones:false,sexAllowed});
  try{
   assert.equal(await port.read(identity.memberId),null);
   assert.equal((await port.directoryPort.resolve({source:'THIRD_PARTY_STAFF_DIRECTORY',source_provider:'YIXIAOXIU_WEB',
    source_namespace:'APP_OPEN_USERID',reporter_external_id:identity.memberId})).status,'DEFERRED');
   if(!sexAllowed)assert.equal(await port.readFields(identity),null);
   assert.deepEqual(calls,{members:0,trees:0,details:0});
  }finally{port.close();}
 }
 const {port,identity}=reporterFieldsFixture();
 try{
  const legacy=await port.read(identity.memberId);
  assert.ok(legacy);assert.deepEqual(Object.keys(legacy).sort(),['checkedAt','displayName','mobile']);
 }finally{port.close();}
});

test('hospital phone lookup handles large directories, both ID paths and conflicting identities without a roster',async()=>{
 const open='open-synthetic',name='合成同名',mobile='13800000000';
 for(const mode of ['direct','converted','duplicate-id','duplicate-employee','wrong-name','wrong-employee','ambiguous','missing','inactive','bot']){
  const users=Array.from({length:4273},(_,i)=>({user_id:'person-'+i,tuishiben_id:'employee-'+i,wecom_id:'other-'+i,
   nickname:i>=4200?name:'其他'+i,phone:i===4272?mobile:'13900000000'}));
  const target=users[4272],other=users[4200];assert.ok(target&&other);
  if(!['converted','ambiguous','missing'].includes(mode))target.wecom_id=open;
  if(mode==='duplicate-id')other.wecom_id=open;
  if(mode==='duplicate-employee')other.tuishiben_id=target.tuishiben_id.toUpperCase();
  if(mode==='wrong-name')target.nickname='不同姓名';
  let verifies=0,details=0;
  const batches:string[][]=[];
  const fetchImpl:typeof fetch=async(value,init)=>{
   const path=new URL(String(value)).pathname;
   if(path.endsWith('/user/get'))return Response.json({errcode:0,userid:open,status:mode==='inactive'&&verifies++>0?2:1,name,department:[7]});
   if(path.endsWith('/department/get'))return Response.json({errcode:0,department:{id:7,name:'科室'}});
   if(path.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic'}});
   if(path.endsWith('/getOrganizationTree'))return Response.json({result:'TRUE',data:[{id:'org',name:'科室',users}]});
   if(path.endsWith('/userid_to_openuserid')){
    const ids:string[]=JSON.parse(String(init?.body)).userid_list;batches.push(ids);
    return Response.json({errcode:0,open_userid_list:ids.filter(id=>id!==other.tuishiben_id).map(id=>({userid:id,open_userid:
     id===sender||mode!=='missing'&&id===target.tuishiben_id||mode==='ambiguous'&&id==='employee-4201'?open:'unrelated-'+id})),
     invalid_userid_list:ids.filter(id=>id===other.tuishiben_id)});
   }
   assert.ok(path.endsWith('/getUserInfo'));details++;
   assert.equal(new URLSearchParams(String(init?.body)).get('uid'),target.tuishiben_id);
   return Response.json({result:'TRUE',data:{user_id:target.user_id,employee_id:mode==='wrong-employee'?'wrong':target.tuishiben_id,nickname:name,phoneno:mobile}});
  };
  const accessTokenProvider=async()=>'synthetic-token';
  const phones=createReporterPhoneDirectory({scope:{corpId:'corp',agentId:'42'},phones:{rootRef:'org'},keyProvider:()=> 'synthetic',accessTokenProvider,fetchImpl});
  try{
   if(mode==='bot'){
    const port=createWorkbenchReporterDirectory({botId,identityHmacKey:key,accessTokenProvider,fetchImpl,readBotPhone:phones.read});
    const result=await port.resolve(input);
    assert.equal(result.status,'RESOLVED');assert.deepEqual(result.snapshot.contact,{name,mobile});assert.deepEqual(batches,[[sender]]);
    continue;
   }
   const result=await phones.read(open);
   if(mode==='direct'||mode==='converted')assert.equal(result?.mobile,mobile,mode);
   else assert.equal(result,null,mode);
   if(['converted','missing'].includes(mode)){
    assert.equal(batches.length,3);assert.equal(new Set(batches.flat()).size,73);
    assert.ok(batches.every(b=>b.length<=32));
   }else if(mode!=='ambiguous')assert.equal(batches.length,0,mode);
   assert.equal(details,Number(['direct','converted','wrong-employee','inactive'].includes(mode)),mode);
  }finally{phones.close();}
 }
});

test('MRD-33 one authorized profile query decorates a page and a post-read revocation fences every badge',async()=>{
 await installed(async f=>{
  const principal=f.principals[0],first=f.tickets[0],second=f.tickets[1];assert.ok(principal&&first&&second);
  const authContext={principal_id:principal.id},request={authContext,column:'pending',range:'all',cursor:null,limit:100,includeReporterSex:true};
  // The fixture links a Journey only for its first ticket. The profile worker
  // requires an exact source Journey for each additional ticket as well.
  const now=Date.now(),stamp=(offset:number)=>formatEpochMsToShanghaiLocal(String(now+offset));
  await transactionP2016(f.pool,tx=>createContactJourneyStore().ensureJourney({transaction:tx,input:{
    entry_mode:'GROUP_MENTION_INLINE',origin_intake_id:second.intake.intakeId,linked_ticket_id:second.ticket.id,
    reporter_identity_hash:input.reporter_identity_hash,profile_resolution_status:'DEFERRED',profile_snapshot:{},
    evaluation_due_at:stamp(3600000),evaluation_due_epoch_ms:String(now+3600000),reported_at:stamp(0),privacy_class:'INTERNAL',
    retention_until:stamp(86400000),retention_until_epoch_ms:String(now+86400000)}}));
  const query=createP2016TicketQuery({pool:f.pool,enabled:true,workbenchReporterProfilesEnabled:true});
  const cards=createWeb01WorkbenchQuery({pool:f.pool,query,reporterProfilesEnabled:true});
  await worker(f.pool,{resolve:async()=>({status:'DEFERRED',snapshot:{}})}).runOnce();
  const legacy=await cards.list(request);
  assert.ok(legacy.items.every(item=>!Object.hasOwn(item,'reporter_sex')));
  await migrateTicketReporterSex({databaseUrl:f.databaseUrl,expectedDatabase:f.databaseName,mode:'apply'});
  const ids=[first.ticket.id,second.ticket.id];
  const written=await f.pool.query(`UPDATE intake.ticket_reporter_profile
    SET reporter_sex=CASE WHEN ticket_id=$1 THEN 'MALE' ELSE 'FEMALE' END,
        sex_source='HISTORICAL_EVIDENCE',sex_captured_epoch_ms=NULL WHERE ticket_id=ANY($2::uuid[])`,[ids[0],ids]);
  assert.equal(written.rowCount,2);
  const noRequest=await cards.list({...request,includeReporterSex:false});
  assert.ok(noRequest.items.every(item=>!Object.hasOwn(item,'reporter_sex')));
  const disabled=await createWeb01WorkbenchQuery({pool:f.pool,query,reporterProfilesEnabled:false}).list(request);
  assert.ok(disabled.items.every(item=>!Object.hasOwn(item,'reporter_sex')));
  let batches=0,revoked=false;
  const observed:PostgresTransaction={async query<R extends PostgresQueryRow=Record<string,unknown>>(sql:string,values?:unknown[]){
   const result=await f.pool.query<R>(sql,values);
   if(typeof sql==='string'&&sql.includes('FROM intake.ticket_reporter_profile p')){
    assert.ok(sql.includes('p.ticket_id=ANY($1::uuid[])'));
    assert.ok(Array.isArray(values?.[0])&&values[0].length>=2);
    batches++;
    if(batches===2){
      await f.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1',[principal.id]);
      revoked=true;
    }
   }
   return result;
  }};
  const page=createWeb01WorkbenchQuery({pool:observed,query,reporterProfilesEnabled:true});
  const result=await page.list(request);assert.equal(batches,1);
  assert.deepEqual(ids.map(id=>result.items.find(item=>item.id===id)?.reporter_sex),[
    {value:'MALE',source:'HISTORICAL_EVIDENCE'},{value:'FEMALE',source:'HISTORICAL_EVIDENCE'}]);
  await assert.rejects(page.list(request),/FORBIDDEN/u);
  assert.equal(revoked,true);assert.equal(batches,2);
 });
});
