import {historicalMaster} from './helpers/employee-media-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import sharp from 'sharp';
import {withDetailRestructureFixture} from './helpers/detail-restructure-fixture.mjs';
import type {DetailRestructureFixture} from './helpers/detail-restructure-fixture.mjs';
import {t11Http} from './helpers/t11-completion-fixture.mjs';
import {createYxxH5Media} from '../app/server/src/yxx-h5-media.mjs';
import type {YxxH5Media} from '../app/server/src/yxx-h5-media.mjs';
import {createYxxH5MediaPrivateStore} from '../app/server/src/yxx-h5-media-store.mjs';
import {transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {H5_MEDIA_LIMITS} from '../app/server/src/yxx-h5-media-format.mjs';
import type {YxxMemberScope} from '../app/server/src/yxx-self-service-authorization.mjs';
import type {H5MediaLease,H5MediaTranscoder} from '../contracts/yxx_h5_media_contracts.js';
import type {WorkbenchWebReportView} from '../contracts/workbench_web_report_contracts.js';

const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const allow=async()=>{};
const databaseSkip=!process.env.PILOT_DATABASE_URL?'NOT_RUN: own loopback PG18 control URL required':false;
const idleBudget={disk_operations:0,read_leases:0,plaintext_reserved_bytes:0,waiting:0};

async function owner(f:DetailRestructureFixture){
  const first=f.tickets[0];assert.ok(first);
  const row=(await f.pool.query<{scope_hash:string;corp:string;app:string;request_ref:string;submission_id:string;retention:string}>(`SELECT b.canonical_reporter_binding AS scope_hash,b.source_corp_scope AS corp,b.source_app_scope AS app,b.request_ref,
    i.primary_web_submission_id::text AS submission_id,b.retention_until_epoch_ms::text AS retention
    FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id WHERE b.intake_id=$1::uuid`,[first.intake.intakeId])).rows[0];assert.ok(row);
  const scope:YxxMemberScope={scopeHash:row.scope_hash as YxxMemberScope['scopeHash'],sourceCorpScope:row.corp,sourceAppScope:row.app,proofRef:'SYNTHETIC_MEDIA_COMPRESSION_PROOF'};
  return {scope,requestRef:row.request_ref,ticketId:first.ticket.id,intakeId:first.intake.intakeId,submissionId:row.submission_id,retentionUntilEpochMs:row.retention};
}
async function consume(lease:H5MediaLease){const chunks:Buffer[]=[];try{for await(const chunk of lease.stream)chunks.push(Buffer.from(chunk));return Buffer.concat(chunks);}finally{await lease.close();}}
async function bind(f:DetailRestructureFixture,media:YxxH5Media,target:Awaited<ReturnType<typeof owner>>,ref:string){await transactionP2016(f.pool,transaction=>media.claimInTransaction({transaction,scope:target.scope,refs:[ref],intakeId:target.intakeId,submissionId:target.submissionId,requestRef:target.requestRef,retentionUntilEpochMs:target.retentionUntilEpochMs}));}
async function row(f:DetailRestructureFixture,ref:string){const result=(await f.pool.query<{state:string;byte_size:string;sha256:string;playback_status:string;playback_sha256:string|null;conversion_error_code:string|null;conversion_error_stage:string|null;transcode_lease:string|null}>(`SELECT state,byte_size::text,sha256,playback_status,playback_sha256,conversion_error_code,conversion_error_stage,transcode_lease::text FROM intake.web_media_upload WHERE media_ref=$1::uuid`,[ref])).rows[0];assert.ok(result);return result;}
async function previousImage(f:DetailRestructureFixture,media:YxxH5Media,store:ReturnType<typeof createYxxH5MediaPrivateStore>,scope:YxxMemberScope,bytes:Buffer){
 const reservation=await media.reserve({scope,input:{schema_version:1,client_command_id:randomUUID(),kind:'IMAGE',mime_type:'image/png',byte_size:bytes.length,duration_ms:null},verifyCurrentWrite:allow});
 await historicalMaster(f,store,reservation.media_ref,{kind:'IMAGE',mime:'image/png',bytes});
 return reservation.media_ref;
}

test('historical attachments retain independent originals, optimized copies and failure diagnostics without rewriting either file',{skip:databaseSkip,timeout:90000},()=>withDetailRestructureFixture(async f=>{
 const target=await owner(f),http=await t11Http(f),scope=target.scope;
 const store=createYxxH5MediaPrivateStore({root:f.privateRoot,key:f.key});
 const service=createYxxH5Media({pool:f.pool,store,enabled:true});
 const old=await sharp({create:{width:180,height:110,channels:3,background:'#0040ee'}}).png().toBuffer();
 const optimized=await sharp(old).webp({lossless:true}).toBuffer();
 try{
  for(const failed of [false,true]){
   const ref=await previousImage(f,service,store,scope,old);
   await bind(f,service,target,ref);
   if(failed){
    await f.pool.query(`UPDATE intake.web_media_upload SET playback_status='UNAVAILABLE',playback_sha256=NULL,playback_mime_type=NULL,playback_byte_size=NULL,
     conversion_error_code='YXX_MEDIA_CONVERSION_UNAVAILABLE',conversion_error_stage='PLAYABLE',conversion_attempted_epoch_ms=platform.physical_epoch_ms() WHERE media_ref=$1::uuid`,[ref]);
   }else{
    await store.write({media_ref:ref,variant:'PLAYABLE',kind:'IMAGE',mime_type:'image/webp',sha256:hash(optimized),byte_size:optimized.length},optimized,new AbortController().signal);
    await f.pool.query("UPDATE intake.web_media_upload SET playback_mime_type='image/webp',playback_byte_size=$2,playback_sha256=$3 WHERE media_ref=$1::uuid",[ref,optimized.length,hash(optimized)]);
   }
   const names=(await readdir(f.privateRoot)).filter(file=>file.startsWith(ref));
   const before=await Promise.all(names.map(name=>readFile(join(f.privateRoot,name))));
   const url='/api/workbench/items/ticket/'+target.ticketId+'/web-report';
   const meta=await http.get(url);assert.equal(meta.status,200);
   const view=await meta.json() as WorkbenchWebReportView;
   const staff=view.media.find(item=>item.media_ref===ref);assert.ok(staff);
   assert.equal(staff.conversion_error?.stage,failed?'PLAYABLE':undefined);
   const download=await http.get(url+'/media/'+ref+'?variant=ORIGINAL');assert.equal(download.status,200);
   assert.deepEqual(Buffer.from(await download.arrayBuffer()),old);
   if(!failed){
    const preview=await http.get(url+'/media/'+ref+'?variant=PLAYABLE');
    assert.equal(preview.status,200);assert.deepEqual(Buffer.from(await preview.arrayBuffer()),optimized);
   }
   assert.deepEqual(await Promise.all(names.map(name=>readFile(join(f.privateRoot,name)))),before);
   assert.equal((await row(f,ref)).state,'BOUND');
  }
 }finally{await service.close();}
}));

test('no original or READY receipt survives failed video, timeout, cancellation, rejection or shutdown',{skip:databaseSkip,timeout:90000},()=>withDetailRestructureFixture(async f=>{
 const {scope}=await owner(f);
 for(const mode of ['missing','failure','timeout','cancel','late','invalid','shutdown'] as const){
  let writes=0,seen:Buffer|undefined,entered=()=>{};
  const started=new Promise<void>(r=>{entered=r;});
  const store=createYxxH5MediaPrivateStore({root:f.privateRoot,key:f.key});
  const service=createYxxH5Media({pool:f.pool,store:{...store,async write(){writes++;throw Error('UNEXPECTED_WRITE');}},enabled:true,
   compactVideo:mode==='missing'?null:async(bytes,_mime,signal)=>{
    seen=bytes;entered();
    if(mode==='failure')throw Error('SYNTHETIC_FAILURE');
    if(mode==='invalid')return {bytes:Buffer.alloc(4),mime_type:'video/mp4',duration_ms:50};
    if(mode==='late')return {bytes:Buffer.from(bytes),mime_type:'video/mp4',duration_ms:15001};
    return new Promise<never>((_,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});
   }});
  const bytes=Buffer.alloc(80,1);bytes.writeUInt32BE(24);bytes.write('ftyp',4);
  const {media_ref:ref}=await service.reserve({scope,input:{schema_version:1,client_command_id:randomUUID(),kind:'VIDEO',mime_type:'video/mp4',byte_size:bytes.length,duration_ms:100},verifyCurrentWrite:allow});
  const control=new AbortController();
  try{
   const rejected=assert.rejects(service.upload({scope,ref,body:Readable.from([bytes]),verifyCurrentWrite:allow,signal:control.signal}));
   if(mode==='shutdown'||mode==='timeout'||mode==='cancel'){
    await started;
    if(mode==='shutdown')await service.close();
    else control.abort(new DOMException(mode,mode==='timeout'?'TimeoutError':'AbortError'));
   }
   await rejected;
   assert.equal(writes,0);assert.equal(seen?.some(v=>v!==0)??false,false);
   assert.equal((await row(f,ref)).state,'RESERVED');
   assert.deepEqual((await readdir(f.privateRoot)).filter(name=>name.startsWith(ref)),[]);
   assert.deepEqual(service.resourceBudgetState(),idleBudget);
  }finally{control.abort();await service.close();}
 }
}));

test('compact H5 commits one protected master plus its thumbnail, older media stays byte-identical and failed inputs never enter storage',{skip:databaseSkip,timeout:120000},()=>withDetailRestructureFixture(async f=>{
 const target=await owner(f),scope=target.scope;
 const oldStore=createYxxH5MediaPrivateStore({root:f.privateRoot,key:f.key});
 const legacy=createYxxH5Media({pool:f.pool,enabled:true,store:oldStore});
 const png=await sharp({create:{width:80,height:120,channels:3,background:'#456789'}}).png().toBuffer();
 const prior=await previousImage(f,legacy,oldStore,scope,png);await bind(f,legacy,target,prior);await legacy.close();
 const oldFile=join(f.privateRoot,prior+'.original.asset'),snapshot=await readFile(oldFile);
 const saved:{ref:string;variant:string;hash:string}[]=[],store=createYxxH5MediaPrivateStore({root:f.privateRoot,key:f.key});
 const wrapped={...store,async write(...args:Parameters<typeof store.write>){
  saved.push({ref:args[0].media_ref,variant:args[0].variant,hash:hash(args[1])});return store.write(...args);
 }};
 const input=await sharp({create:{width:3600,height:2100,channels:3,background:'#789abc'}}).withMetadata({orientation:6}).jpeg().toBuffer();
 let rejected:Buffer|undefined;
 const service=createYxxH5Media({pool:f.pool,store:wrapped,enabled:true,
  compactVideo:async bytes=>{rejected=bytes;throw Error('SYNTHETIC_CONVERSION_FAILURE');},
  transcoder:{normalize:async()=>{throw Error('UNEXPECTED_NORMALIZE');},thumbnail:async()=>{throw Error('IMAGE_MUST_USE_SHARP');},
   close:async()=>{},ownedResourceState:()=>({active:0,processes:0,temporary_files:0})}});
 try{
  const reserve=(kind:'IMAGE'|'VIDEO',size:number,ms:number|null)=>service.reserve({scope,input:{schema_version:1,client_command_id:randomUUID(),kind,
   mime_type:kind==='IMAGE'?'image/jpeg':'video/mp4',byte_size:size,duration_ms:ms},verifyCurrentWrite:allow});
  const invalid=Buffer.from([255,216,255,217]);
  const invalidRef=(await reserve('IMAGE',invalid.length,null)).media_ref;
  await assert.rejects(service.upload({scope,ref:invalidRef,body:Readable.from([invalid]),verifyCurrentWrite:allow}),{code:'YXX_MEDIA_FORMAT_INVALID'});
  assert.equal((await row(f,invalidRef)).state,'RESERVED');
  assert.equal(saved.length,0);
  assert.equal((await readdir(f.privateRoot)).some(file=>file.startsWith(invalidRef)),false);
  const ref=(await reserve('IMAGE',input.length,null)).media_ref;
  const receipt=await service.upload({scope,ref,body:Readable.from([input]),verifyCurrentWrite:allow});
  assert.equal(receipt.playback_status,'READY');assert.equal(receipt.mime_type,'image/webp');
  const bytes=await consume(await service.read({scope,ref,verifyCurrentRead:allow}));
  const info=await sharp(bytes).metadata();
  assert.equal(info.height,2560);assert.ok(info.width<info.height);assert.equal(info.exif,undefined);
  assert.notEqual(hash(input),hash(bytes));assert.deepEqual(saved,[{ref,variant:'ORIGINAL',hash:hash(bytes)}]);
  assert.deepEqual(await consume(await service.read({scope,ref,variant:'ORIGINAL',verifyCurrentRead:allow})),bytes);
  const replay=await service.upload({scope,ref,body:{async *[Symbol.asyncIterator](){throw Error('DO_NOT_RECONSUME');}},verifyCurrentWrite:allow});
  assert.deepEqual(replay,receipt);assert.equal(saved.length,1);
  await bind(f,service,target,ref);
  assert.deepEqual(await consume(await service.read({scope,ref:prior,variant:'ORIGINAL',verifyCurrentRead:allow})),png);
  assert.deepEqual(await readFile(oldFile),snapshot);
  for(let n=0;n<3;n++)if(!(await service.processNextTranscode()).processed)break;
  assert.deepEqual(saved.filter(s=>s.ref===ref).map(s=>s.variant),['ORIGINAL','THUMBNAIL']);
  const thumb=await service.readForIntake({intakeId:target.intakeId,ref,variant:'THUMBNAIL',verifyCurrentRead:allow});
  {const small=await consume(thumb);assert.ok(small.length<=160*1024);assert.equal((await sharp(small).metadata()).height,960);}
  const http=await t11Http(f);
  const smallResponse=await http.get('/api/workbench/items/ticket/'+target.ticketId+'/web-report/media/'+ref+'?variant=THUMBNAIL');
  assert.equal(smallResponse.status,200);
  assert.equal(smallResponse.headers.get('content-type'),'image/jpeg');
  assert.equal(smallResponse.headers.get('cache-control'),'no-store');
  const smallBytes=Buffer.from(await smallResponse.arrayBuffer());
  assert.ok(smallBytes.length<=H5_MEDIA_LIMITS.thumbnail);
  assert.equal((await sharp(smallBytes).metadata()).height,960);
  // A slow upstream POST/PUT may not monopolize the disk. A second
  // waiting upload cannot prevent the first from committing its result.
  const staged=(await reserve('IMAGE',input.length,null)).media_ref;
  const waiting=(await reserve('IMAGE',input.length,null)).media_ref;
  let started=()=>{},unblock=()=>{};
  const entered=new Promise<void>(resolve=>{started=resolve;}),release=new Promise<void>(resolve=>{unblock=resolve;});
  const pending=service.upload({scope,ref:staged,verifyCurrentWrite:allow,
    body:{async *[Symbol.asyncIterator](){started();await release;yield input;}}});
  await entered;
  try{
   const during=await service.readForIntake({intakeId:target.intakeId,verifyCurrentRead:allow,ref,variant:'THUMBNAIL',signal:AbortSignal.timeout(3000)});
   assert.ok((await consume(during)).length>0);
   assert.equal(service.resourceBudgetState().disk_operations,0);
  }finally{unblock();}
  const next=service.upload({scope,ref:waiting,body:Readable.from([input]),verifyCurrentWrite:allow,signal:AbortSignal.timeout(8000)});
  const ready=await Promise.all([pending,next]);
  assert.ok(ready.every(r=>r.playback_status==='READY'));
  await service.cancel({scope,ref:staged,verifyCurrentWrite:allow});
  await service.cancel({scope,ref:waiting,verifyCurrentWrite:allow});
  assert.ok(!(await readdir(f.privateRoot)).some(name=>name.startsWith(staged)||name.startsWith(waiting)));
  await assert.rejects(reserve('VIDEO',60,15_001),{code:'YXX_MEDIA_DURATION_EXCEEDED'});
  const fake=Buffer.alloc(60,2);fake.writeUInt32BE(24,0);fake.write('ftyp',4);
  const bad=(await reserve('VIDEO',fake.length,15_000)).media_ref;
  await assert.rejects(service.upload({scope,ref:bad,verifyCurrentWrite:allow,body:Readable.from([fake])}),/SYNTHETIC_CONVERSION_FAILURE/u);
  assert.ok(rejected);assert.equal(rejected.some(v=>v!==0),false);
  assert.equal((await row(f,bad)).state,'RESERVED');
  assert.equal(saved.some(r=>r.ref===bad),false);
  assert.equal((await readdir(f.privateRoot)).some(file=>file.startsWith(bad)),false);
  assert.deepEqual(service.resourceBudgetState(),idleBudget);
 }finally{await service.close();}
}));
