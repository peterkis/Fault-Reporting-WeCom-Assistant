import {createWorkbenchReminders} from '../app/server/src/workbench-reminders.mjs';
import {createP2016TicketQuery} from '../app/server/src/p2-016-ticket-query.mjs';
import {createP2016RealtimeProjector} from '../app/server/src/p2-016-realtime-projector.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {withP2015IsolatedDatabase} from './helpers/p2-015-postgres-harness.mjs';
import {withFormalDatabase,proposedDigest,type FormalFixture} from './helpers/formal-database.mjs';
import {databaseRelease,inspectOrApply,requireFormalDatabase} from '../app/server/src/platform/formal-database.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import sharp from 'sharp';
import {backupInventoryDigest} from '../app/server/scripts/backup-snapshot.mjs';
import {backupMediaInventory} from '../app/server/scripts/formal-db.mjs';
import {createYxxH5Media,type YxxH5Media} from '../app/server/src/yxx-h5-media.mjs';
import {createYxxH5MediaPrivateStore} from '../app/server/src/yxx-h5-media-store.mjs';
import {createYxxSelfServiceStore} from '../app/server/src/yxx-self-service-store.mjs';
import {createYxxSelfServiceOrchestrator} from '../app/server/src/yxx-self-service-orchestrator.mjs';
import type {YxxMemberScope} from '../app/server/src/yxx-self-service-authorization.mjs';

const sha=(input:string)=>createHash('sha256').update(input).digest('hex');
function object(value:unknown):Record<string,unknown>{
 assert.ok(value&&typeof value==='object'&&!Array.isArray(value));
 return value as Record<string,unknown>;
}

// Invoke the declared npm commands as Node argv, never evaluate a shell command
// or inherit a site's database, backup directory or encryption settings.
async function recoveryCli(action:'backup'|'restore-check',db:FormalFixture,dir:string,mediaRoot:string,
 mediaKey:Buffer,key:Buffer,refused?:RegExp){
 const runtime=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 const scripts=object(object(JSON.parse(await readFile(join(runtime,'package.json'),'utf8'))).scripts);
 const script=scripts['db:'+action];assert.equal(script,'node .build/runtime/app/server/scripts/formal-db.mjs '+action);
 assert.equal(typeof script,'string');
 const [,relative,verb]=script.split(' ');assert.ok(relative&&verb);
 const url=new URL(db.databaseUrl);
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
 assert.equal(url.pathname,'/'+db.databaseName);assert.match(db.databaseName,/^p2_015_b0001_[a-z0-9_]+$/u);
 const argv=[resolve(runtime,'../..',relative),verb,action==='backup'?'--out':'--from',dir];
 const result=spawnSync(process.execPath,argv,{cwd:runtime,encoding:'utf8',windowsHide:true,timeout:60000,
  env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,LANG:'C',
    PILOT_DATABASE_URL:db.databaseUrl,WORKBENCH_EXPECTED_DATABASE:db.databaseName,
    PILOT_BACKUP_ENCRYPTION_KEY:key.toString('base64'),PILOT_BACKUP_ENCRYPTION_KEY_ID:'isolated-snapshot',
    YIXIAOXIU_H5_PRIVATE_ROOT:mediaRoot,YIXIAOXIU_H5_MEDIA_KEY_HEX:mediaKey.toString('hex')}});
 assert.ifError(result.error);assert.equal(result.signal,null);
 const response=object(JSON.parse((result.stderr||result.stdout).trim()));
 if(refused){
  assert.equal(result.status,1);assert.equal(response.state,'REFUSED');assert.match(String(response.code),refused);
 }else{
  assert.equal(result.status,0,String(response.code));
  assert.equal(response.state,action==='backup'?'BACKED_UP':'RESTORE_VERIFIED');
  assert.equal(response.version,databaseRelease().at(-1)?.version);
  assert.equal(response.media,2);
 }
 return response;
}

async function inventoryDigest(pool:PostgresPool){
 const client=await pool.connect();
 try{return await backupInventoryDigest(client);}finally{client.release();}
}
const restoreTarget=(run:(fixture:FormalFixture)=>Promise<void>)=>withP2015IsolatedDatabase({
 databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'b0001',namePrefix:'p2_015_',max:4,run
});

async function upgradeRecovered({pool,databaseName:name}:FormalFixture){
 const base=databaseRelease();
 const first='CREATE TABLE platform.recovery_probe(id integer PRIMARY KEY)';
 const second='ALTER TABLE platform.recovery_probe ADD COLUMN accepted boolean NOT NULL DEFAULT false';
 const step=(offset:number,sql:string,structure:string)=>({
  version:'V'+String(base.length+offset).padStart(4,'0'),sql,sha256:sha(sql),structure
 });
 const v1=step(1,first,await proposedDigest(pool,first));
 const v2=step(2,second,await proposedDigest(pool,first+';'+second));
 const chain=[...base,v1,v2];
 const old=await inventoryDigest(pool);
 const fault=step(2,second+';SELECT 1/0',v2.structure);
 await assert.rejects(inspectOrApply(pool,name,'migrate',[...base,v1,fault]),{code:'22012'});
 assert.deepEqual(await inventoryDigest(pool),old);
 assert.equal((await pool.query("SELECT to_regclass('platform.recovery_probe') AS id")).rows[0]?.id,null);
 assert.deepEqual((await inspectOrApply(pool,name,'status',chain)).pending,[v1.version,v2.version]);
 const results=await Promise.all([inspectOrApply(pool,name,'migrate',chain),inspectOrApply(pool,name,'migrate',chain)]);
 assert.deepEqual(results.map(r=>r.applied.length).sort(),[0,2]);
 assert.deepEqual(results.flatMap(r=>r.applied),[v1.version,v2.version]);
 assert.deepEqual((await inspectOrApply(pool,name,'migrate',chain)).applied,[]);
 await assert.rejects(inspectOrApply(pool,name,'verify',base),/DB_VERSION_TOO_NEW/u);
 await assert.rejects(inspectOrApply(pool,name,'migrate',[...base,v1,step(2,second+' ',v2.structure)]),/DB_RECEIPT_DRIFT/u);
 await assert.rejects(inspectOrApply(pool,name,'migrate',[...base,v2]),/DB_INVALID_RELEASE/u);
 assert.equal((await inspectOrApply(pool,name,'verify',chain)).version,v2.version);
}

test('formal backup and recovery preserve media, command identity and authorization through two synthetic upgrades',
 {timeout:240000},async t=>{
 for(const command of ['pg_dump','pg_restore']){
  const version=spawnSync(command,['--version'],{encoding:'utf8',timeout:15000,windowsHide:true});
  assert.ifError(version.error);assert.equal(version.status,0);assert.match(version.stdout,/PostgreSQL\) 18\./u);
 }
 const root=await mkdtemp(join(tmpdir(),'yxx-formal-recovery-'));
 const key=randomBytes(32),mediaKey=randomBytes(32),scopeSecret=randomBytes(32).toString('hex');
 const scope:YxxMemberScope={scopeHash:sha('member-one') as YxxMemberScope['scopeHash'],
  sourceCorpScope:'isolated-corp',sourceAppScope:'isolated-app',proofRef:'fixture'};
 const other={...scope,scopeHash:sha('member-two') as YxxMemberScope['scopeHash']};
 const allow=async()=>{};
 const sourceRoot=join(root,'input'),snapshot=join(root,'snapshot'),destination=join(root,'output');
 const api=(pool:PostgresPool,dir:string)=>createYxxH5Media({pool,enabled:true,
   // The image worker uses the real Sharp path. Voice conversion is outside this fixture.
   transcoder:{normalize:async()=>{throw Error('UNEXPECTED_AUDIO');},close:async()=>{},
    ownedResourceState:()=>({active:0,processes:0,temporary_files:0})},store:createYxxH5MediaPrivateStore({root:dir,key:Buffer.from(mediaKey)})});
 const store=(pool:PostgresPool,media:YxxH5Media)=>createYxxSelfServiceStore({pool,h5Enabled:true,scopeSecret,onBindMedia:args=>media.claimInTransaction(args)});
 const upload=async(media:YxxH5Media)=>{
  const image=await sharp({create:{width:1600,height:1200,channels:3,background:'#426698'}}).png().toBuffer();
  const {media_ref:ref}=await media.reserve({scope,input:{schema_version:1,client_command_id:randomUUID(),
    kind:'IMAGE',mime_type:'image/png',byte_size:image.length,duration_ms:null},verifyCurrentWrite:allow});
  await media.upload({scope,ref,body:Readable.from([image]),verifyCurrentWrite:allow});
  return ref;
 };
 const inspect=async(media:YxxH5Media,ref:string,requestRef:string)=>{
  const digests=[];
  for(const variant of ['ORIGINAL','THUMBNAIL'] as const){
   const args={ref,requestRef,variant,verifyCurrentRead:allow};
   await assert.rejects(media.read({...args,scope:other}),{code:'YXX_MEDIA_NOT_FOUND'});
   const lease=await media.read({...args,scope});
   try{
    const hash=createHash('sha256');let length=0;
    for await(const chunk of lease.stream){hash.update(chunk);length+=chunk.length;}
    assert.ok(length>0);assert.equal(length,lease.byte_size);
    digests.push(hash.digest('hex'));
   }finally{await lease.close();}
  }
  assert.notEqual(digests[0],digests[1]);
  return digests;
 };
 const facts=async(pool:PostgresPool)=>(await pool.query(
  "SELECT t.id,t.ticket_no,t.status,b.request_ref,b.intake_id,r.client_command_id FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id JOIN intake.web_command_receipt r ON r.result_intake_id=b.intake_id ORDER BY t.id")).rows;
 const sequences=async(pool:PostgresPool)=>(await pool.query(
  "SELECT last_value::text,is_called FROM pilot_ticket.ticket_number_seq UNION ALL SELECT last_value::text,is_called FROM intake.service_intake_number_seq")).rows;
 let complete=false;
 try{
  await mkdir(sourceRoot,{mode:0o700});
  await withFormalDatabase({purpose:'b0001',run:async source=>{
   const {pool}=source,media=api(pool,sourceRoot);
   try{
    const ref=await upload(media);
    assert.deepEqual(await media.processNextTranscode(),{processed:true});
    const retired=await upload(media);
    await pool.query('UPDATE intake.web_media_upload SET purged_epoch_ms=platform.physical_epoch_ms() WHERE media_ref=$1',[retired]);
    const input={schema_version:2,client_command_id:randomUUID(),intent:'FAULT',description:'合成恢复验收',
      location:{text:null,unknown:true},media_refs:[ref]};
    const first=await store(pool,media).accept({scope,input});
    assert.equal(first.replayed,false);
    const requestRef=first.receipt.request_ref;
    await createYxxSelfServiceOrchestrator({pool,profile:'MEMBER_SELF_SERVICE',
      featureFlags:{YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true},
      ruleEngine:{evaluate(){throw Error('UNEXPECTED_RULE');}}}).processOne({requestRef});
    const expected=await facts(pool);assert.equal(expected.length,1);
    const ticketId=expected[0]?.id;assert.ok(typeof ticketId==='string');
    const directory=createPilotAccessService({pool});
    const admin=await directory.upsertPrincipal({wecomUserId:'recovery-admin',displayName:'合成管理员',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']});
    const outsider=await directory.upsertPrincipal({wecomUserId:'recovery-outsider',displayName:'合成组外人员',roles:['HANDLER']});
    const verifyReaders=async(db:PostgresPool)=>{
     const access=createPilotAccessService({pool:db});
     assert.equal((await access.getTicketView({ticketId,actorId:admin.id})).ok,true);
     assert.deepEqual(await access.getTicketView({ticketId,actorId:outsider.id}),{ok:false,error:{code:'FORBIDDEN',retryable:false}});
    };
    await verifyReaders(pool);
    const position=await sequences(pool);assert.equal(position.length,2);
    const assets=await inspect(media,ref,requestRef);
    const files=[ref+'.original.asset',ref+'.thumbnail.asset'];
    assert.deepEqual((await backupMediaInventory(pool)).rows.map(v=>v.media_ref),[ref,ref]);
    assert.ok((await readdir(sourceRoot)).some(f=>f.startsWith(retired)));
    const active=join(sourceRoot,ref+'.thumbnail.asset'),missing=join(root,'missing');
    await rename(active,active+'.held');
    try{
     await recoveryCli('backup',source,missing,sourceRoot,mediaKey,key,/^DB_(FAILED|MEDIA_INVALID)$/u);
     assert.ok(!(await readdir(missing)).includes('backup.json'));
    }finally{await rename(active+'.held',active);}
    const before=await inventoryDigest(pool);
    const backed=await recoveryCli('backup',source,snapshot,sourceRoot,mediaKey,key);
    assert.deepEqual((await readdir(join(snapshot,'media'))).sort(),files);
    assert.equal(backed.objects,before.objects);
    await restoreTarget(async target=>{
     assert.notEqual(source.databaseName,target.databaseName);
     await recoveryCli('restore-check',target,snapshot,destination,mediaKey,randomBytes(32),/^DB_BACKUP_AUTH$/u);
     const archive=join(snapshot,'database.enc'),intact=await readFile(archive);
     const broken=Buffer.from(intact);broken[broken.length-1]=(broken.at(-1)??0)^1;
     await writeFile(archive,broken);
     try{await recoveryCli('restore-check',target,snapshot,destination,mediaKey,key,/^DB_BACKUP_DRIFT$/u);}
     finally{await writeFile(archive,intact);}
     assert.equal((await inspectOrApply(target.pool,target.databaseName,'status')).state,'EMPTY');
     const result=await recoveryCli('restore-check',target,snapshot,destination,mediaKey,key);
     assert.deepEqual(result.inventory,before);
     assert.deepEqual(await inventoryDigest(target.pool),before);
     assert.deepEqual((await readdir(destination)).sort(),files);
     for(const file of files)assert.deepEqual(await readFile(join(destination,file)),await readFile(join(sourceRoot,file)));
     await requireFormalDatabase(target.pool,target.databaseName);
     const restored=api(target.pool,destination),commands=store(target.pool,restored);
     const verify=async()=>{
      assert.deepEqual(await facts(target.pool),expected);
      assert.deepEqual(await sequences(target.pool),position);
      await verifyReaders(target.pool);
      assert.deepEqual(await inspect(restored,ref,requestRef),assets);
      const clientCommandId=input.client_command_id;
      await assert.rejects(commands.command({scope:other,clientCommandId}),{code:'YXX_NOT_FOUND'});
      const replay=await commands.accept({scope,input});assert.equal(replay.replayed,true);
      assert.equal(replay.receipt.request_ref,requestRef);
      assert.equal((await commands.command({scope,clientCommandId})).client_command_id,clientCommandId);
      assert.deepEqual(await facts(target.pool),expected);assert.deepEqual(await sequences(target.pool),position);
     };
     try{
      await verify();await upgradeRecovered(target);await verify();
      // Fresh commands must allocate beyond both restored sequences and publish
      // exactly one new report. H5 creation alone has no private delivery grant.
      const query=createP2016TicketQuery({pool:target.pool,enabled:true});
      const reminders=createWorkbenchReminders({pool:target.pool,query,enabled:true,webReportsEnabled:true});
      const actor=(principal_id:string)=>({principal_id,expires_epoch_ms:String(Date.now()+120000)});
      const authorized=actor(admin.id),unrelated=actor(outsider.id);
      const baseline=async(authContext:ReturnType<typeof actor>)=>{
       const page=await reminders.page({authContext,parameters:new URLSearchParams()});
       const parameters=new URLSearchParams({after_event_id:page.as_of_event_id,baseline_token:page.baseline_token});
       return ()=>reminders.page({authContext,parameters});
      };
      const updates=await baseline(authorized),otherUpdates=await baseline(unrelated);
      const deliveries=async()=>Number((await target.pool.query('SELECT count(*)::int AS n FROM communication.delivery')).rows[0]?.n);
      const prior=await deliveries();
      const nextInput={...input,client_command_id:randomUUID(),description:'恢复后另一台设备独立故障',media_refs:[]};
      const submitted=await commands.accept({scope,input:nextInput});assert.equal(submitted.replayed,false);
      const nextRef=submitted.receipt.request_ref;assert.notEqual(nextRef,requestRef);
      const intakeNo=submitted.receipt.intake_no;
      assert.ok(intakeNo&&first.receipt.intake_no);assert.notEqual(intakeNo,first.receipt.intake_no);
      const service=createYxxSelfServiceOrchestrator({pool:target.pool,profile:'MEMBER_SELF_SERVICE',
        featureFlags:{YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true},
        realtimeProjector:createP2016RealtimeProjector({pool:target.pool,enabled:true}),
        ruleEngine:{evaluate(){throw Error('UNEXPECTED_RULE');}}});
      await service.processOne({requestRef:nextRef});
      const current=await facts(target.pool);assert.equal(current.length,2);
      assert.deepEqual(current.filter(item=>item.id===ticketId),expected);
      const created=current.find(item=>item.request_ref===nextRef);
      assert.ok(created&&typeof created.id==='string'&&typeof created.ticket_no==='string');
      assert.notEqual(created.ticket_no,expected[0]?.ticket_no);
      assert.notEqual(created.intake_id,expected[0]?.intake_id);
      const advanced=await sequences(target.pool);
      for(const [index,row] of advanced.entries()){
       assert.equal(row.is_called,true);
       assert.ok(BigInt(String(row.last_value))>BigInt(String(position[index]?.last_value)));
      }
      for(const command of [input,nextInput])assert.equal((await commands.accept({scope,input:command})).replayed,true);
      assert.deepEqual(await sequences(target.pool),advanced);
      assert.deepEqual(await facts(target.pool),current);
      assert.deepEqual(await inspect(restored,ref,requestRef),assets);
      const event=await target.pool.query("SELECT event_id FROM pilot_ticket.ticket_event WHERE ticket_id=$1 AND event_type='ticket.created'",[created.id]);
      assert.equal(event.rowCount,1);
      assert.equal((await target.pool.query("SELECT 1 FROM conversation.realtime_event WHERE source_type='TICKET_EVENT' AND source_id=$1 AND event_type='ticket.status.changed'",[event.rows[0]?.event_id])).rowCount,1);
      const authorizedPage=await updates();
      assert.equal(authorizedPage.items.filter(x=>x.reason==='AUTHORIZED_TEAM_NEW_REPORT'&&x.canonical_item.id===created.id).length,1);
      assert.ok((await otherUpdates()).items.every(x=>x.canonical_item.id!==created.id));
      assert.equal(await deliveries(),prior);
      t.diagnostic('Post-restore fresh UUID advanced two sequences, one new ticket, one authorized reminder, no extra delivery');
      t.diagnostic('Restored inventory objects '+before.objects+', two original media assets, two test-only increments and both receipts');
     }finally{await restored.close();}
    });
    await restoreTarget(async target=>{
     // The SQL transfer may have completed before media authentication fails.
     // A refused rehearsal never promotes that disposable target or reuses it.
     await recoveryCli('restore-check',target,snapshot,join(root,'wrong-key'),randomBytes(32),key,/^DB_(MEDIA_INVALID|FAILED)$/u);
    });
   }finally{await media.close();}
  }});
  complete=true;
 }finally{
  key.fill(0);mediaKey.fill(0);
  if(complete)await rm(root,{recursive:true,force:true});
  else t.diagnostic('Isolated recovery failure retained in '+root.split(/[\\/]/u).at(-1));
 }
});
