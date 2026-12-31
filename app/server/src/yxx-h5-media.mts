import {createHash,randomUUID} from 'node:crypto';
import {formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {Readable} from 'node:stream';
import type {CompactVideo} from './yxx-h5-visual-bridge.mjs';
import {preparePhoto} from './yxx-h5-visual-image.mjs';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {YxxMemberScope} from './yxx-self-service-authorization.mjs';
import {transactionP2016} from './p2-016-domain-contracts.mjs';
import type {H5MediaKind,H5MediaMetadata,H5MediaPreviewMetadata,H5MediaObject,H5MediaPrivateStore,H5MediaWeCom,H5MediaTranscoder,H5MediaReservationInput,H5MediaReservation,H5MediaLease,H5MediaVariant,H5MediaByteRange,H5MediaDescription,H5MediaStaffMetadata,H5MediaEmployeeRead} from '../../../contracts/yxx_h5_media_contracts.js';
import {H5_MEDIA_LIMITS,H5MediaError,mediaFail,mediaUuid,supportedMedia,inspectMedia} from './yxx-h5-media-format.mjs';
import {createYxxH5MediaBudget,awaitYxxH5MediaRead as boundedRead} from './yxx-h5-media-budget.mjs';
export {H5MediaError,H5_MEDIA_LIMITS} from './yxx-h5-media-format.mjs';
export async function mediaConversionDiagnosticsReady(pool:PostgresTransaction){
 const result=await pool.query<{ready:boolean}>(`SELECT EXISTS(SELECT 1 FROM platform.schema_migration WHERE migration_id='069_h5_media_conversion_diagnostics')
  AND NOT EXISTS(SELECT 1 FROM (VALUES('conversion_error_code','text'),('conversion_error_stage','text'),('conversion_attempted_epoch_ms','int8')) expected(name,type_name)
  LEFT JOIN pg_attribute a ON a.attrelid=to_regclass('intake.web_media_upload') AND a.attname=expected.name AND a.attnum>0 AND NOT a.attisdropped
  LEFT JOIN pg_type t ON t.oid=a.atttypid WHERE a.attname IS NULL OR t.typname<>expected.type_name) AS ready`);
 return result.rows[0]?.ready===true;
}
export async function mediaEmployeeReadSchemaReady(pool:PostgresTransaction){
 const result=await pool.query<{ready:boolean}>(`SELECT EXISTS(SELECT 1 FROM platform.schema_migration WHERE migration_id='070_workbench_media_video_thumbnails')
  AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('intake.web_media_upload') AND conname='web_media_thumbnail_state' AND convalidated AND position('VIDEO' in pg_get_constraintdef(oid))>0)
  AND EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='intake' AND indexname='web_media_pending_thumbnail' AND position('VIDEO' in indexdef)>0) AS ready`);
 return result.rows[0]?.ready===true;
}
type Current=()=>Promise<void>;
interface MediaRow extends Record<string,unknown> {manual_ticket_id?:string|null;manual_ticket_version?:number|null;manual_supplement_id?:string|null;conversion_error_code?:string|null;conversion_error_stage?:'PLAYABLE'|'THUMBNAIL'|null;conversion_attempted_epoch_ms?:string|null;media_ref:string;scope_hash:string;source_corp_scope:string;source_app_scope:string;kind:H5MediaKind;mime_type:string;expected_byte_size:string|null;byte_size:string|null;sha256:string|null;duration_ms:number|null;state:H5MediaReservation['status'];write_lease:string|null;write_started_epoch_ms:string|null;playback_status:H5MediaMetadata['playback_status'];playback_mime_type:string|null;playback_byte_size:string|null;playback_sha256:string|null;thumbnail_status?:H5MediaMetadata['playback_status'];thumbnail_mime_type?:string|null;thumbnail_byte_size?:string|null;thumbnail_sha256?:string|null;expires_epoch_ms:string;intake_id:string|null;submission_id:string|null;request_ref:string|null;command_hash:string;created_epoch_ms:string}
interface Own {scope:YxxMemberScope;ref:string}
interface Write extends Own {verifyCurrentWrite:Current;signal?:AbortSignal}
interface Read extends Own {requestRef?:string;verifyCurrentRead:Current;variant?:H5MediaVariant;signal?:AbortSignal;range?:H5MediaByteRange}
interface StaffRead {manualTicketId?:string;intakeId:string;ref:string;verifyCurrentRead:Current;variant?:H5MediaVariant;signal?:AbortSignal;range?:H5MediaByteRange}
export interface H5MediaClaim {transaction:PostgresTransaction;scope:YxxMemberScope;refs:readonly string[];intakeId:string;submissionId:string;requestRef:string;retentionUntilEpochMs:string}
export interface YxxH5MediaOptions {compactMediaEnabled?:boolean;compactVideo?:CompactVideo|null;pool:PostgresPool;store:H5MediaPrivateStore;wecom?:H5MediaWeCom|null;transcoder?:H5MediaTranscoder|null;enabled?:boolean;performanceEnabled?:boolean;compressionEnabled?:boolean;employeeReadEnabled?:boolean;now?:()=>number}
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
function safeScope(scope:YxxMemberScope){if(!scope||!/^[a-f0-9]{64}$/u.test(scope.scopeHash)||!scope.sourceCorpScope||scope.sourceCorpScope.length>128||!scope.sourceAppScope||scope.sourceAppScope.length>128)mediaFail('YXX_MEDIA_FORBIDDEN',403);return [scope.scopeHash,scope.sourceCorpScope,scope.sourceAppScope];}
function requestRef(value:string){if(!/^[A-Za-z0-9_-]{32}$/u.test(value))mediaFail('YXX_MEDIA_INPUT_INVALID');return value;}
function metadata(row:MediaRow):H5MediaMetadata {if(!row.byte_size||!row.sha256)mediaFail('YXX_MEDIA_NOT_READY',409);return Object.freeze({media_ref:row.media_ref,kind:row.kind,mime_type:row.mime_type,byte_size:Number(row.byte_size),duration_ms:row.duration_ms,playback_status:row.playback_status,playback_mime_type:row.playback_mime_type});}
function previewMetadata(row:MediaRow):H5MediaPreviewMetadata {return Object.freeze({...metadata(row),thumbnail_status:row.kind==='IMAGE'?row.thumbnail_status??'UNAVAILABLE':'UNAVAILABLE',thumbnail_mime_type:row.kind==='IMAGE'?row.thumbnail_mime_type??null:null,thumbnail_byte_size:row.kind==='IMAGE'&&row.thumbnail_byte_size?Number(row.thumbnail_byte_size):null});}
function object(row:MediaRow,variant:H5MediaVariant,employee=false):H5MediaObject {const thumbnail=variant==='THUMBNAIL',playable=variant==='PLAYABLE'&&(row.kind==='VOICE'||row.playback_status==='READY'&&row.playback_sha256!==row.sha256||row.kind==='VIDEO'&&row.playback_status!=='READY');if(thumbnail&&(row.kind!=='IMAGE'&&!(employee&&row.kind==='VIDEO')||row.thumbnail_status!=='READY'))mediaFail('YXX_MEDIA_THUMBNAIL_UNAVAILABLE',503);if(playable&&row.playback_status!=='READY')mediaFail('YXX_MEDIA_PLAYBACK_UNAVAILABLE',503);const byte_size=thumbnail?row.thumbnail_byte_size:playable?row.playback_byte_size:row.byte_size,sha256=thumbnail?row.thumbnail_sha256:playable?row.playback_sha256:row.sha256,mime_type=thumbnail?row.thumbnail_mime_type:playable?row.playback_mime_type:row.mime_type;if(!byte_size||!sha256||!mime_type)mediaFail('YXX_MEDIA_NOT_READY',409);return {media_ref:row.media_ref,variant:thumbnail?'THUMBNAIL':playable?'PLAYABLE':'ORIGINAL',kind:row.kind,mime_type,byte_size:Number(byte_size),sha256};}
function parse(value:unknown):H5MediaReservationInput {
 if(!value||typeof value!=='object'||Array.isArray(value))mediaFail('YXX_MEDIA_INPUT_INVALID');const v=value as Record<string,unknown>;const keys=['schema_version','client_command_id','kind','mime_type','byte_size','duration_ms'];
 if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||v.schema_version!==1||!['VOICE','IMAGE','VIDEO'].includes(String(v.kind))||typeof v.mime_type!=='string')mediaFail('YXX_MEDIA_INPUT_INVALID');const kind=v.kind as H5MediaKind,mime=v.mime_type;
 if(!supportedMedia(kind,mime)||v.byte_size!==null&&(!Number.isSafeInteger(v.byte_size)||Number(v.byte_size)<1||Number(v.byte_size)>H5_MEDIA_LIMITS[kind])||v.duration_ms!==null&&(!Number.isSafeInteger(v.duration_ms)||Number(v.duration_ms)<1||Number(v.duration_ms)>H5_MEDIA_LIMITS.duration)||kind==='IMAGE'&&v.duration_ms!==null)mediaFail('YXX_MEDIA_INPUT_INVALID');
 return {schema_version:1,client_command_id:mediaUuid(v.client_command_id),kind,mime_type:mime,byte_size:v.byte_size as number|null,duration_ms:v.duration_ms as number|null};
}
/** @internal A single pending read; abort never waits for the next body chunk. */
export async function collectYxxH5MediaBody(body:AsyncIterable<Uint8Array>,max:number,signal:AbortSignal,expectedSize?:number):Promise<Buffer>{
 if(!Number.isSafeInteger(max)||max<1||max>H5_MEDIA_LIMITS.VIDEO)mediaFail('YXX_MEDIA_INPUT_INVALID');
 if(expectedSize!==undefined&&(!Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>max))mediaFail('YXX_MEDIA_INPUT_INVALID');
 let buffer:Buffer|null=Buffer.alloc(expectedSize??max),length=0,complete=false;const iterator=body[Symbol.asyncIterator]();let abort=()=>{};
 const cancelled=new Promise<never>((_,reject)=>{abort=()=>{if(body instanceof Readable)body.destroy();reject(new H5MediaError('YXX_MEDIA_UPLOAD_CANCELLED',408));};signal.addEventListener('abort',abort,{once:true});});
 // The original rejection remains observable by the race, including a source
 // that aborts and throws synchronously while starting its next read.
 void cancelled.catch(()=>{});
 try{if(signal.aborted)mediaFail('YXX_MEDIA_UPLOAD_CANCELLED',408);for(;;){const pending=Promise.resolve().then(()=>{if(signal.aborted)mediaFail('YXX_MEDIA_UPLOAD_CANCELLED',408);return iterator.next();});const result=await Promise.race([pending,cancelled]);if(signal.aborted)mediaFail('YXX_MEDIA_UPLOAD_CANCELLED',408);if(result.done){complete=true;break;}const value=result.value;if(!(value instanceof Uint8Array))mediaFail('YXX_MEDIA_INPUT_INVALID');if(length+value.byteLength>max)mediaFail('YXX_MEDIA_OVERSIZED',413);if(length+value.byteLength>buffer.length)mediaFail('YXX_MEDIA_SIZE_MISMATCH',422);buffer.set(value,length);length+=value.byteLength;}if(expectedSize!==undefined&&length!==expectedSize)mediaFail('YXX_MEDIA_SIZE_MISMATCH',422);const result=buffer.subarray(0,length);buffer=null;return result;}
 finally{signal.removeEventListener('abort',abort);buffer?.fill(0);if(!complete){if(body instanceof Readable)body.destroy();try{const closing=iterator.return?.();if(closing)void Promise.resolve(closing).catch(()=>{});}catch{/* A broken iterator cannot prevent releasing collected plaintext. */}}}
}
const currentBinding=`(m.intake_id IS NULL OR (b.intake_id=m.intake_id AND b.request_ref=m.request_ref AND b.canonical_reporter_binding=m.scope_hash AND b.source_corp_scope=m.source_corp_scope AND b.source_app_scope=m.source_app_scope AND b.revoked_at IS NULL AND b.retention_until_epoch_ms>platform.physical_epoch_ms() AND i.retention_until>platform.local_now()))`;
const selectCurrent=`SELECT m.* FROM intake.web_media_upload m LEFT JOIN intake.web_request_binding b ON b.intake_id=m.intake_id LEFT JOIN intake.service_intake i ON i.id=m.intake_id WHERE m.expires_epoch_ms>platform.physical_epoch_ms() AND ${currentBinding}`;

export function createYxxH5Media({pool,store,wecom=null,transcoder=null,enabled=false,performanceEnabled=false,compressionEnabled=false,employeeReadEnabled=false,compactMediaEnabled=false,compactVideo=null,now=Date.now}:YxxH5MediaOptions){
 if(!pool||!store||typeof enabled!=='boolean'||typeof performanceEnabled!=='boolean'||typeof compressionEnabled!=='boolean'||typeof employeeReadEnabled!=='boolean')mediaFail('YXX_MEDIA_CONFIG_INVALID',503);let stopped=false,active=0,plaintextBytes=0,closing:Promise<void>|null=null;const controllers=new Set<AbortController>(),settled=new Set<Promise<void>>(),budget=createYxxH5MediaBudget();
 function writable(){if(!enabled||stopped)mediaFail('YXX_MEDIA_WRITE_DISABLED',403);}
 function task(signal:AbortSignal|undefined){if(stopped)mediaFail('YXX_MEDIA_STORAGE_UNAVAILABLE',503);const controller=new AbortController();controllers.add(controller);active++;const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal,timer=setTimeout(()=>controller.abort(),H5_MEDIA_LIMITS.deadline);timer.unref();let completed=false,resolve=()=>{};const completion=new Promise<void>(r=>{resolve=r;});settled.add(completion);return {signal:combined,finish(){if(completed)return;completed=true;clearTimeout(timer);controllers.delete(controller);active--;settled.delete(completion);resolve();}};}
 async function operation<T>(signal:AbortSignal|undefined,run:(combined:AbortSignal,releaseDisk:()=>void)=>Promise<T>,reservedBytes=H5_MEDIA_LIMITS.VIDEO):Promise<T>{const current=task(signal);let reservation:Awaited<ReturnType<typeof budget.acquire>>|undefined;try{reservation=await budget.acquire({disk:true,read:false,bytes:reservedBytes},current.signal);current.signal.throwIfAborted();return await run(current.signal,reservation.releaseDisk);}finally{reservation?.release();current.finish();}}
 async function own({scope,ref}:Own,tx:PostgresTransaction=pool):Promise<MediaRow>{const q=await tx.query<MediaRow>(selectCurrent+' AND m.scope_hash=$1 AND m.source_corp_scope=$2 AND m.source_app_scope=$3 AND m.media_ref=$4::uuid',[...safeScope(scope),mediaUuid(ref)]);if(!q.rows[0])mediaFail('YXX_MEDIA_NOT_FOUND',404);return q.rows[0];}
 async function staff(intakeId:string,ref:string,manualTicketId?:string):Promise<MediaRow>{
  if(manualTicketId){
   const q=await pool.query<MediaRow>(`SELECT m.* FROM intake.web_media_upload m
    JOIN workbench_reporter.manual_supplement s ON s.id=m.manual_supplement_id AND s.ticket_id=m.manual_ticket_id
    JOIN intake.service_intake i ON i.id=s.intake_id AND i.source_provider='STAFF_MANUAL_REPORT'
    JOIN intake.contact_journey j ON j.id=s.journey_id AND j.origin_intake_id=i.id AND j.linked_ticket_id=s.ticket_id
    WHERE i.id=$1::uuid AND m.media_ref=$2::uuid AND s.ticket_id=$3::uuid AND m.state='BOUND' AND m.purged_epoch_ms IS NULL
      AND j.reporter_identity_hash=s.owner_hash AND m.scope_hash=s.owner_hash
      AND LEAST(i.retention_until_epoch_ms,j.retention_until_epoch_ms,s.retention_until_epoch_ms,m.expires_epoch_ms)>platform.physical_epoch_ms()`,
     [mediaUuid(intakeId),mediaUuid(ref),mediaUuid(manualTicketId)]);
   if(!q.rows[0])mediaFail('YXX_MEDIA_NOT_FOUND',404);return q.rows[0];
  }
  const q=await pool.query<MediaRow>(selectCurrent+" AND m.state='BOUND' AND m.intake_id=$1::uuid AND m.media_ref=$2::uuid",[mediaUuid(intakeId),mediaUuid(ref)]);if(!q.rows[0])mediaFail('YXX_MEDIA_NOT_FOUND',404);return q.rows[0];}
 async function acquire(input:Write):Promise<{row:MediaRow;lease:string}>{writable();await input.verifyCurrentWrite();const values=safeScope(input.scope),ref=mediaUuid(input.ref),lease=randomUUID();return transactionP2016(pool,async tx=>{
  const found=await tx.query<MediaRow>("SELECT * FROM intake.web_media_upload WHERE scope_hash=$1 AND source_corp_scope=$2 AND source_app_scope=$3 AND media_ref=$4::uuid AND expires_epoch_ms>platform.physical_epoch_ms() FOR UPDATE",[...values,ref]);const row=found.rows[0];if(!row)mediaFail('YXX_MEDIA_NOT_FOUND',404);if(['READY','BOUND'].includes(row.state)){await input.verifyCurrentWrite();return {row,lease:''};}
  if(row.state==='WRITING'&&row.write_started_epoch_ms&&BigInt(row.write_started_epoch_ms)+BigInt(H5_MEDIA_LIMITS.deadline+5000)<BigInt(now())){await store.remove(row.media_ref,'ORIGINAL');await store.remove(row.media_ref,'PLAYABLE');await store.remove(row.media_ref,'THUMBNAIL');}else if(row.state!=='RESERVED')mediaFail('YXX_MEDIA_CONFLICT',409);
  await tx.query("UPDATE intake.web_media_upload SET state='WRITING',write_lease=$2::uuid,write_started_epoch_ms=platform.physical_epoch_ms() WHERE media_ref=$1::uuid",[ref,lease]);await input.verifyCurrentWrite();return {row,lease};
 });}
 async function persist(input:Write,row:MediaRow,lease:string,bytes:Buffer,mime:string,signal:AbortSignal):Promise<H5MediaMetadata>{
  let saved=false,prepared:Buffer|undefined,writeSlot:Awaited<ReturnType<typeof budget.acquire>>|undefined;
  const compact=compactMediaEnabled&&row.kind!=='VOICE';
  try{
   signal.throwIfAborted();
   let duration=inspectMedia(bytes,row.kind,mime);
   if(row.expected_byte_size!==null&&Number(row.expected_byte_size)!==bytes.length)mediaFail('YXX_MEDIA_SIZE_MISMATCH',422);
   await input.verifyCurrentWrite();
   if(compact){
    if(row.kind==='VIDEO'){
     if(!compactVideo)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);
     const result=await compactVideo(bytes,mime,signal);
     prepared=result.bytes;duration=result.duration_ms;mime=result.mime_type;
    }else{
     const result=await preparePhoto(bytes,mime,signal);
     prepared=result.bytes;mime=result.mime_type;
    }
    plaintextBytes+=prepared.length;
    if(bytes.length+prepared.length>H5_MEDIA_LIMITS.visualIngress||plaintextBytes>H5_MEDIA_LIMITS.plaintext||!prepared.length)mediaFail('YXX_MEDIA_OVERSIZED',413);
    if(row.kind==='VIDEO'&&(mime!=='video/mp4'||duration===null||!Number.isSafeInteger(duration)||duration<=0||duration>H5_MEDIA_LIMITS.videoDuration))mediaFail('YXX_MEDIA_DURATION_EXCEEDED',422);
    inspectMedia(prepared,row.kind,mime);
    bytes.fill(0);bytes=prepared;
    writeSlot=await budget.acquire({disk:true,read:false,bytes:0},signal,true);
    signal.throwIfAborted();await input.verifyCurrentWrite();signal.throwIfAborted();
   }
   const asset:H5MediaObject={media_ref:row.media_ref,variant:'ORIGINAL',kind:row.kind,mime_type:mime,byte_size:bytes.length,sha256:hash(bytes)};await store.write(asset,bytes,signal);saved=true;signal.throwIfAborted();
   const playback=compact||row.kind==='IMAGE'&&!compressionEnabled?'READY':'PENDING';return await transactionP2016(pool,async tx=>{
    const q=await tx.query<MediaRow>(`UPDATE intake.web_media_upload SET state='READY',write_lease=NULL,write_started_epoch_ms=NULL,mime_type=$3,byte_size=$4,sha256=$5,duration_ms=$6,playback_status=$7,playback_mime_type=$8,playback_byte_size=$9,playback_sha256=$10
      WHERE media_ref=$1::uuid AND write_lease=$2::uuid AND state='WRITING' AND expires_epoch_ms>platform.physical_epoch_ms() RETURNING *`,[row.media_ref,lease,mime,bytes.length,asset.sha256,duration,playback,playback==='READY'?mime:null,playback==='READY'?bytes.length:null,playback==='READY'?asset.sha256:null]);if(!q.rows[0])mediaFail('YXX_MEDIA_CONFLICT',409);await input.verifyCurrentWrite();signal.throwIfAborted();return metadata(q.rows[0]);
   });
  }catch(error){
   if(saved){
    // A lost COMMIT acknowledgement must never delete a committed attachment.
    const stillWriting=await pool.query("SELECT 1 FROM intake.web_media_upload WHERE media_ref=$1::uuid AND write_lease=$2::uuid AND state='WRITING'",[row.media_ref,lease]);
    if(stillWriting.rowCount===1)await store.remove(row.media_ref,'ORIGINAL');
   }
   throw error;
  }finally{writeSlot?.release();if(prepared){plaintextBytes-=prepared.length;prepared.fill(0);}}
 }
 // Keep room for two small previews while the network and codecs are busy.
 // Stale lease recovery and the final write retain exclusive disk ownership.
 async function receive(input:Write,load:(row:MediaRow,signal:AbortSignal)=>Promise<{bytes:Buffer;mime:string}>){
  return operation(input.signal,async(signal,releaseDisk)=>{
   const {row,lease}=await acquire(input);
   if(!lease)return metadata(row);
   if(compactMediaEnabled&&row.kind!=='VOICE')releaseDisk();
   let data:Buffer|undefined;
   try{
    const result=await load(row,signal);
    data=result.bytes;plaintextBytes+=data.length;
    return await persist(input,row,lease,data,result.mime,signal);
   }catch(error){await reset(row.media_ref,lease);throw error;}
   finally{if(data){plaintextBytes-=data.length;data.fill(0);}}
  },compactMediaEnabled?H5_MEDIA_LIMITS.visualIngress:H5_MEDIA_LIMITS.VIDEO);
 }
 async function reset(ref:string,lease:string){if(lease)await pool.query("UPDATE intake.web_media_upload SET state='RESERVED',write_lease=NULL,write_started_epoch_ms=NULL WHERE media_ref=$1::uuid AND write_lease=$2::uuid AND state='WRITING'",[ref,lease]);}
 async function leaseRead(row:MediaRow,verify:Current,variant:H5MediaVariant,currentTask:ReturnType<typeof task>,refresh:()=>Promise<MediaRow>,range:H5MediaByteRange|undefined,recheck=true,staffPreview=false):Promise<H5MediaLease>{
  const combined=currentTask.signal;let bytes:Buffer|null=null,released=false,reservation:Awaited<ReturnType<typeof budget.acquire>>|undefined;
  const close=async()=>{if(released)return;released=true;combined.removeEventListener('abort',abort);if(bytes){plaintextBytes-=bytes.length;bytes.fill(0);bytes=null;}reservation?.release();currentTask.finish();};
  let stream:Readable|null=null;const abort=()=>{stream?.destroy();void close();};
  try{if(variant==='THUMBNAIL'&&!performanceEnabled&&recheck&&!staffPreview)mediaFail('YXX_MEDIA_THUMBNAIL_UNAVAILABLE',503);const asset=object(row,variant,!recheck||staffPreview);if(range&&(!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||range.start<0||range.end<range.start||range.end>=asset.byte_size))mediaFail('YXX_MEDIA_RANGE_NOT_SATISFIABLE',416);
   reservation=await budget.acquire({disk:true,read:true,bytes:asset.byte_size+2*H5_MEDIA_LIMITS.chunk},combined);combined.throwIfAborted();if(recheck){await boundedRead(combined,verify);const before=await boundedRead(combined,refresh);if(JSON.stringify(object(before,variant,staffPreview))!==JSON.stringify(asset))mediaFail('YXX_MEDIA_INTEGRITY_FAILED',422);}
   combined.throwIfAborted();bytes=await store.read(asset,combined);plaintextBytes+=bytes.length;reservation.releaseDisk();
   // Disk work has completed. From here cancellation can safely zero plaintext immediately.
   combined.addEventListener('abort',abort,{once:true});combined.throwIfAborted();
   if(recheck){await boundedRead(combined,verify);const latest=await boundedRead(combined,refresh);if(JSON.stringify(object(latest,variant,staffPreview))!==JSON.stringify(asset))mediaFail('YXX_MEDIA_INTEGRITY_FAILED',422);await boundedRead(combined,verify);}combined.throwIfAborted();
   if(!bytes)mediaFail('YXX_MEDIA_UPLOAD_CANCELLED',408);const content=bytes,start=range?.start??0,end=range?.end??content.length-1;
   // Member/legacy reads keep fresh authorization on every pull. The employee
   // path deliberately uses only its initial authenticated metadata snapshot.
   stream=Readable.from((async function*(){let complete=false;try{for(let at=start;at<=end;at+=H5_MEDIA_LIMITS.chunk){combined.throwIfAborted();if(recheck){await boundedRead(combined,verify);const current=await boundedRead(combined,refresh);if(JSON.stringify(object(current,variant,staffPreview))!==JSON.stringify(asset))mediaFail('YXX_MEDIA_INTEGRITY_FAILED',422);await boundedRead(combined,verify);}combined.throwIfAborted();yield Buffer.from(content.subarray(at,Math.min(end+1,at+H5_MEDIA_LIMITS.chunk)));}complete=true;}finally{if(!complete)await close();}})(),{objectMode:false,highWaterMark:0});
   return {asset:metadata(row),mime_type:asset.mime_type,byte_size:end-start+1,total_byte_size:asset.byte_size,range:range?{...range}:null,signal:combined,stream,close:async()=>{stream?.destroy();await close();}};
  }catch(error){await close();throw error;}
 }
 async function listForRequestInTransaction({transaction,scope,requestRef:ref}:{transaction:PostgresTransaction;scope:YxxMemberScope;requestRef:string}):Promise<readonly H5MediaMetadata[]>{const q=await transaction.query<MediaRow>(selectCurrent+" AND m.state='BOUND' AND m.scope_hash=$1 AND m.source_corp_scope=$2 AND m.source_app_scope=$3 AND m.request_ref=$4 ORDER BY m.created_epoch_ms,m.media_ref LIMIT 8",[...safeScope(scope),requestRef(ref)]);return Object.freeze(q.rows.map(metadata));}
 async function listForRequestPreviewInTransaction({transaction,scope,requestRef:ref}:{transaction:PostgresTransaction;scope:YxxMemberScope;requestRef:string}):Promise<readonly H5MediaPreviewMetadata[]>{const q=await transaction.query<MediaRow>(selectCurrent+" AND m.state='BOUND' AND m.scope_hash=$1 AND m.source_corp_scope=$2 AND m.source_app_scope=$3 AND m.request_ref=$4 ORDER BY m.created_epoch_ms,m.media_ref LIMIT 8",[...safeScope(scope),requestRef(ref)]);return Object.freeze(q.rows.map(previewMetadata));}
 async function listForRequest({scope,requestRef:ref,verifyCurrentRead}:{scope:YxxMemberScope;requestRef:string;verifyCurrentRead:Current}):Promise<readonly H5MediaMetadata[]>{await verifyCurrentRead();const result=await listForRequestInTransaction({transaction:pool,scope,requestRef:ref});await verifyCurrentRead();return result;}
 async function ownReadable(input:Read){const row=await own(input);if(!['READY','BOUND'].includes(row.state)||input.requestRef!==undefined&&row.request_ref!==requestRef(input.requestRef))mediaFail('YXX_MEDIA_NOT_FOUND',404);return row;}
 async function describe(row:MediaRow,variant:H5MediaVariant,verify:Current,signal:AbortSignal,refresh:()=>Promise<MediaRow>):Promise<H5MediaDescription>{if(stopped)mediaFail('YXX_MEDIA_STORAGE_UNAVAILABLE',503);signal.throwIfAborted();if(variant==='THUMBNAIL'&&!performanceEnabled)mediaFail('YXX_MEDIA_THUMBNAIL_UNAVAILABLE',503);const asset=object(row,variant);await boundedRead(signal,verify);const latest=await boundedRead(signal,refresh);if(JSON.stringify(object(latest,variant))!==JSON.stringify(asset))mediaFail('YXX_MEDIA_INTEGRITY_FAILED',422);await boundedRead(signal,verify);signal.throwIfAborted();return {asset:metadata(latest),mime_type:asset.mime_type,byte_size:asset.byte_size,sha256:asset.sha256,variant:asset.variant};}
 return Object.freeze({
  compactMediaEnabled,
  async reserve({scope,input,verifyCurrentWrite,manual}:{scope:YxxMemberScope;input:unknown;verifyCurrentWrite:Current;manual?:{ticketId:string;version:number;verify:(tx:PostgresTransaction)=>Promise<void>}}):Promise<H5MediaReservation>{writable();await verifyCurrentWrite();const v=parse(input),values=safeScope(scope),commandHash=hash(JSON.stringify(manual?[v,manual.ticketId,manual.version]:v));return transactionP2016(pool,async tx=>{
   await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[values.join(':')]);const existing=await tx.query<MediaRow>('SELECT * FROM intake.web_media_upload WHERE scope_hash=$1 AND client_command_id=$2::uuid',[scope.scopeHash,v.client_command_id]);let row=existing.rows[0],replayed=Boolean(row);
   if(row){if(row.command_hash!==commandHash||row.source_corp_scope!==scope.sourceCorpScope||row.source_app_scope!==scope.sourceAppScope)mediaFail('YXX_MEDIA_CONFLICT',409);if(BigInt(row.expires_epoch_ms)<=BigInt(now()))mediaFail('YXX_MEDIA_EXPIRED',410);}
   else{if(compactMediaEnabled&&v.kind==='VIDEO'&&v.duration_ms!==null&&v.duration_ms>H5_MEDIA_LIMITS.videoDuration)mediaFail('YXX_MEDIA_DURATION_EXCEEDED',422);
     const count=await tx.query<{n:number}>("SELECT count(*)::int AS n FROM intake.web_media_upload WHERE scope_hash=$1 AND state IN ('RESERVED','WRITING','READY') AND expires_epoch_ms>platform.physical_epoch_ms()",[scope.scopeHash]);if(Number(count.rows[0]?.n)>=H5_MEDIA_LIMITS.unbound)mediaFail('YXX_MEDIA_QUOTA_EXCEEDED',429);
     // One physical sample keeps the original 24-hour CHECK valid across a millisecond boundary.
     const q=await tx.query<MediaRow>(`WITH reservation_epoch AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch_ms)
       INSERT INTO intake.web_media_upload(media_ref,scope_hash,source_corp_scope,source_app_scope,client_command_id,command_hash,kind,mime_type,expected_byte_size,duration_ms,state,created_epoch_ms,expires_epoch_ms${manual?',manual_ticket_id,manual_ticket_version':''})
       SELECT $1::uuid,$2,$3,$4,$5::uuid,$6,$7,$8,$9,$10,'RESERVED',epoch_ms,epoch_ms+$11::bigint${manual?',$12::uuid,$13::integer':''} FROM reservation_epoch RETURNING *`,[randomUUID(),...values,v.client_command_id,commandHash,v.kind,v.mime_type,v.byte_size,v.duration_ms,H5_MEDIA_LIMITS.ttl,...(manual?[manual.ticketId,manual.version]:[])]);row=q.rows[0];}
   if(manual)await manual.verify(tx);
   if(!row)mediaFail('YXX_MEDIA_STORAGE_UNAVAILABLE',503);await verifyCurrentWrite();return {media_ref:row.media_ref,kind:row.kind,status:row.state,expires_epoch_ms:row.expires_epoch_ms,replayed};
  });},
  async prepareEmployeeRead({ref,variant='PLAYABLE',signal}:{ref:string;variant?:H5MediaVariant;signal?:AbortSignal}):Promise<H5MediaEmployeeRead>{
   if(!employeeReadEnabled||stopped)mediaFail('YXX_MEDIA_EMPLOYEE_READ_DISABLED',404);
   const current=task(signal);let pending:Promise<H5MediaLease>|null=null,closed=false;
   try{
    current.signal.throwIfAborted();
    // The authenticated PC host has checked the employee for this request. No
    // Ticket/Intake membership or source-retention joins belong to this policy.
    const result=await pool.query<MediaRow>("SELECT m.* FROM intake.web_media_upload m WHERE m.media_ref=$1::uuid AND m.state='BOUND' AND m.purged_epoch_ms IS NULL AND m.expires_epoch_ms>platform.physical_epoch_ms()",[mediaUuid(ref)]);
    current.signal.throwIfAborted();const row=result.rows[0];if(!row)mediaFail('YXX_MEDIA_NOT_FOUND',404);
    const asset=object(row,variant,true),description=Object.freeze({asset:metadata(row),mime_type:asset.mime_type,byte_size:asset.byte_size,sha256:asset.sha256,variant:asset.variant});
    return Object.freeze({description,
     open(range?:H5MediaByteRange){if(closed||pending)mediaFail('YXX_MEDIA_READ_REUSED',409);pending=leaseRead(row,async()=>{},variant,current,async()=>row,range,false);return pending;},
     async close(){if(closed)return;closed=true;try{await pending?.then(lease=>lease.close(),()=>{});}finally{current.finish();}},
    });
   }catch(error){current.finish();throw error;}
  },
  async reservation({scope,ref,verifyCurrentRead}:Own&{verifyCurrentRead:Current}){await verifyCurrentRead();const row=await own({scope,ref});await verifyCurrentRead();return {media_ref:row.media_ref,kind:row.kind,status:row.state,expires_epoch_ms:row.expires_epoch_ms,replayed:true};},
  async upload(input:Write&{body:AsyncIterable<Uint8Array>}):Promise<H5MediaMetadata>{
   return receive(input,async(row,signal)=>{
    if(row.expected_byte_size===null)mediaFail('YXX_MEDIA_KNOWN_SIZE_REQUIRED');
    return {bytes:await collectYxxH5MediaBody(input.body,H5_MEDIA_LIMITS[row.kind],signal,Number(row.expected_byte_size)),mime:row.mime_type};
   });
  },
  async importWeCom(input:Write&{serverId:string}):Promise<H5MediaMetadata>{
   return receive(input,async(row,signal)=>{
    if(!wecom)mediaFail('YXX_MEDIA_PROVIDER_UNAVAILABLE',503);
    const result=await wecom.download({kind:row.kind,serverId:input.serverId,signal});
    try{await input.verifyCurrentWrite();return {bytes:result.bytes,mime:result.mime_type};}
    catch(error){result.bytes.fill(0);throw error;}
   });
  },
  async cancel(input:Write){writable();return operation(input.signal,async()=>{await input.verifyCurrentWrite();const row=await transactionP2016(pool,async tx=>{
   // Binding and cancellation serialize on the same row; stale READY cannot delete a newly bound original.
   // Lock only the upload row first: a binding committed while this waits must
   // not be hidden by an outer join evaluated against the earlier statement snapshot.
   const locked=await tx.query<MediaRow>("SELECT * FROM intake.web_media_upload WHERE scope_hash=$1 AND source_corp_scope=$2 AND source_app_scope=$3 AND media_ref=$4::uuid AND expires_epoch_ms>platform.physical_epoch_ms() FOR UPDATE",[...safeScope(input.scope),mediaUuid(input.ref)]);
   const target=locked.rows[0];if(!target)mediaFail('YXX_MEDIA_NOT_FOUND',404);if(target.state==='BOUND'||target.state==='WRITING')mediaFail('YXX_MEDIA_CONFLICT',409);
   const current=await own(input,tx);
   const updated=await tx.query("UPDATE intake.web_media_upload SET state='CANCELLED' WHERE media_ref=$1::uuid AND state IN ('RESERVED','READY','CANCELLED') RETURNING media_ref",[current.media_ref]);
   if(updated.rowCount!==1)mediaFail('YXX_MEDIA_CONFLICT',409);await input.verifyCurrentWrite();return current;
  });await store.remove(row.media_ref,'ORIGINAL');await store.remove(row.media_ref,'PLAYABLE');await store.remove(row.media_ref,'THUMBNAIL');},0);},
  list:listForRequest,listForRequest,listForRequestInTransaction,listForRequestPreviewInTransaction,
  async listForIntake({intakeId,verifyCurrentRead}:{intakeId:string;verifyCurrentRead:Current}):Promise<readonly H5MediaStaffMetadata[]>{await verifyCurrentRead();const q=await pool.query<MediaRow>(selectCurrent+" AND m.state='BOUND' AND m.intake_id=$1::uuid ORDER BY m.created_epoch_ms,m.media_ref LIMIT 8",[mediaUuid(intakeId)]);await verifyCurrentRead();return Object.freeze(q.rows.map(row=>({...metadata(row),...(employeeReadEnabled||compactMediaEnabled?{thumbnail:{status:row.kind==='VOICE'?'UNAVAILABLE' as const:row.thumbnail_status??'UNAVAILABLE',mime_type:row.kind==='VOICE'?null:row.thumbnail_mime_type??null,byte_size:row.kind==='VOICE'||!row.thumbnail_byte_size?null:Number(row.thumbnail_byte_size)}}:{}),...(compressionEnabled?{conversion_error:row.conversion_error_code&&row.conversion_error_stage&&row.conversion_attempted_epoch_ms?{code:row.conversion_error_code,stage:row.conversion_error_stage,at:formatEpochMsToShanghaiLocal(row.conversion_attempted_epoch_ms)}:null}:{})})));},
  async describe(input:Read):Promise<H5MediaDescription>{const current=task(input.signal);try{await boundedRead(current.signal,input.verifyCurrentRead);const refresh=()=>ownReadable(input);return await describe(await boundedRead(current.signal,refresh),input.variant??'PLAYABLE',input.verifyCurrentRead,current.signal,refresh);}finally{current.finish();}},
  async describeForIntake({intakeId,ref,verifyCurrentRead,variant='PLAYABLE',signal}:StaffRead):Promise<H5MediaDescription>{const current=task(signal);try{await boundedRead(current.signal,verifyCurrentRead);const refresh=()=>staff(intakeId,ref);return await describe(await boundedRead(current.signal,refresh),variant,verifyCurrentRead,current.signal,refresh);}finally{current.finish();}},
  async read(input:Read):Promise<H5MediaLease>{const current=task(input.signal);try{await boundedRead(current.signal,input.verifyCurrentRead);const refresh=()=>ownReadable(input);return await leaseRead(await boundedRead(current.signal,refresh),input.verifyCurrentRead,input.variant??'PLAYABLE',current,refresh,input.range);}catch(error){current.finish();throw error;}},
  async readForIntake({intakeId,manualTicketId,ref,verifyCurrentRead,variant='PLAYABLE',signal,range}:StaffRead):Promise<H5MediaLease>{const current=task(signal);try{await boundedRead(current.signal,verifyCurrentRead);const refresh=()=>staff(intakeId,ref,manualTicketId);return await leaseRead(await boundedRead(current.signal,refresh),verifyCurrentRead,variant,current,refresh,range,true,compactMediaEnabled);}catch(error){current.finish();throw error;}},
  async claimInTransaction({transaction,scope,refs,intakeId,submissionId,requestRef:ref,retentionUntilEpochMs}:H5MediaClaim):Promise<void>{writable();if(!Array.isArray(refs)||refs.length>8||new Set(refs).size!==refs.length)mediaFail('YXX_MEDIA_INPUT_INVALID');if(!refs.length)return;const values=safeScope(scope),ids=refs.map(mediaUuid);mediaUuid(intakeId);mediaUuid(submissionId);requestRef(ref);if(!/^[1-9][0-9]{0,15}$/u.test(retentionUntilEpochMs)||BigInt(retentionUntilEpochMs)<=BigInt(now()))mediaFail('YXX_MEDIA_INPUT_INVALID');
   await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['web-media:'+intakeId]);const q=await transaction.query<MediaRow>('SELECT * FROM intake.web_media_upload WHERE media_ref=ANY($1::uuid[]) ORDER BY media_ref FOR UPDATE',[ids]);if(q.rows.length!==ids.length)mediaFail('YXX_MEDIA_NOT_FOUND',404);let total=0;const counts={VOICE:0,IMAGE:0,VIDEO:0};
   const bound=await transaction.query<MediaRow>("SELECT * FROM intake.web_media_upload WHERE state='BOUND' AND intake_id=$1::uuid ORDER BY media_ref FOR UPDATE",[intakeId]);for(const row of bound.rows){counts[row.kind]++;total+=Number(row.byte_size);}
   for(const row of q.rows){if(row.manual_ticket_id||row.scope_hash!==values[0]||row.source_corp_scope!==values[1]||row.source_app_scope!==values[2])mediaFail('YXX_MEDIA_NOT_FOUND',404);if(compactMediaEnabled&&row.kind==='VIDEO'&&(row.playback_status!=='READY'||row.playback_sha256!==row.sha256||!row.duration_ms||row.duration_ms>H5_MEDIA_LIMITS.videoDuration))mediaFail('YXX_MEDIA_NOT_READY',409);if(row.state!=='READY'||BigInt(row.expires_epoch_ms)<=BigInt(now())||!row.byte_size)mediaFail('YXX_MEDIA_NOT_READY',409);counts[row.kind]++;total+=Number(row.byte_size);}
   if(counts.VOICE>1||counts.IMAGE>6||counts.VIDEO>1||total>H5_MEDIA_LIMITS.total)mediaFail('YXX_MEDIA_QUOTA_EXCEEDED',422);
   const updated=await transaction.query(`UPDATE intake.web_media_upload m SET state='BOUND',intake_id=$2::uuid,submission_id=$3::uuid,request_ref=$4,
     expires_epoch_ms=LEAST($5::bigint,b.retention_until_epoch_ms,s.retention_until_epoch_ms,i.retention_until_epoch_ms)
     FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id JOIN intake.web_submission s ON s.intake_id=b.intake_id AND s.id=$3::uuid
     WHERE m.media_ref=ANY($1::uuid[]) AND b.intake_id=$2::uuid AND b.request_ref=$4 AND b.revoked_at IS NULL AND b.canonical_reporter_binding=m.scope_hash AND b.source_corp_scope=m.source_corp_scope AND b.source_app_scope=m.source_app_scope`,[ids,intakeId,submissionId,ref,retentionUntilEpochMs]);if(updated.rowCount!==ids.length)mediaFail('YXX_MEDIA_NOT_FOUND',404);
  },
  async processNextTranscode():Promise<{processed:boolean}>{if(stopped)return {processed:false};return operation(undefined,async signal=>{
   const token=randomUUID(),pending="("+["(m.kind IN ('VOICE','VIDEO') AND m.playback_status='PENDING')",...(compressionEnabled?["(m.kind='IMAGE' AND m.playback_status='PENDING')"]:[]),...(employeeReadEnabled||compactMediaEnabled?["(m.kind IN ('IMAGE','VIDEO') AND m.thumbnail_status='PENDING')"]:performanceEnabled?["(m.kind='IMAGE' AND m.thumbnail_status='PENDING')"]:[])].join(' OR ')+")";
   const q=await transactionP2016(pool,async tx=>tx.query<MediaRow>(`WITH selected AS(${selectCurrent} AND m.state IN ('READY','BOUND') AND ${pending}
      AND (m.transcode_lease IS NULL OR m.transcode_started_epoch_ms<platform.physical_epoch_ms()-60000) ORDER BY m.created_epoch_ms,m.media_ref FOR UPDATE OF m SKIP LOCKED LIMIT 1)
      UPDATE intake.web_media_upload m SET transcode_lease=$1::uuid,transcode_started_epoch_ms=platform.physical_epoch_ms() FROM selected s WHERE m.media_ref=s.media_ref RETURNING m.*`,[token]));const row=q.rows[0];if(!row)return {processed:false};
   const thumbnail=(employeeReadEnabled||compactMediaEnabled)?row.kind!=='VOICE'&&row.thumbnail_status==='PENDING':row.kind==='IMAGE'&&(!compressionEnabled||row.playback_status!=='PENDING'),variant=thumbnail?'THUMBNAIL':'PLAYABLE',prefix=thumbnail?'thumbnail':'playback';
   const unavailable=async(error:unknown=null)=>{const code=error instanceof H5MediaError&&/^YXX_MEDIA_[A-Z_]{1,80}$/u.test(error.code)?error.code:'YXX_MEDIA_CONVERSION_UNAVAILABLE';await pool.query(`UPDATE intake.web_media_upload SET ${prefix}_status='UNAVAILABLE',${prefix}_mime_type=NULL,${prefix}_byte_size=NULL,${prefix}_sha256=NULL,${compressionEnabled?"conversion_error_code=$3,conversion_error_stage=$4,conversion_attempted_epoch_ms=platform.physical_epoch_ms(),":""}transcode_lease=NULL,transcode_started_epoch_ms=NULL WHERE media_ref=$1::uuid AND transcode_lease=$2::uuid`,[row.media_ref,token,...(compressionEnabled?[code,variant]:[])]);};
   if(!transcoder||thumbnail&&!transcoder.thumbnail){await unavailable();return {processed:true};}
   let original:Buffer|null=null,converted:Buffer|null=null,countedConverted=0;
   try{
    original=await store.read(object(row,'ORIGINAL'),signal);plaintextBytes+=original.length;
    let mime:string,duration:number|null=row.duration_ms;
    if(thumbnail){const convert=transcoder.thumbnail;if(!convert)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);const result=compactMediaEnabled&&row.kind==='IMAGE'?await preparePhoto(original,row.mime_type,signal,true):await convert({bytes:original,mime_type:row.mime_type,signal,...(row.kind==='VIDEO'?{kind:'VIDEO' as const}:{})});converted=result.bytes;mime=result.mime_type;if(mime!=='image/jpeg'||!converted.length||converted.length>H5_MEDIA_LIMITS.thumbnail)mediaFail('YXX_MEDIA_FORMAT_INVALID',422);}
    else if(row.kind==='IMAGE'){const convert=transcoder.compressImage;if(!convert)mediaFail('YXX_MEDIA_IMAGE_CONVERSION_UNAVAILABLE',503);const result=await convert({bytes:original,mime_type:row.mime_type,signal,maxOutputBytes:H5_MEDIA_LIMITS.IMAGE});converted=result.bytes;mime=result.mime_type;if(mime!=='image/webp'||!converted.length||converted.length>H5_MEDIA_LIMITS.IMAGE)mediaFail('YXX_MEDIA_FORMAT_INVALID',422);}
    else{const kind=row.kind==='VOICE'?'VOICE':'VIDEO',maxOutputBytes=Math.min(H5_MEDIA_LIMITS[kind],H5_MEDIA_LIMITS.plaintext-original.length-H5_MEDIA_LIMITS.chunk,performanceEnabled&&!compressionEnabled&&kind==='VIDEO'?H5_MEDIA_LIMITS.playableVideo:H5_MEDIA_LIMITS[kind]);
     const result=await transcoder.normalize({bytes:original,kind,mime_type:row.mime_type,signal,performanceEnabled,preserveQuality:compressionEnabled,maxOutputBytes});converted=result.bytes;mime=result.mime_type;duration=result.duration_ms;
     if(!Number.isSafeInteger(duration)||duration<1||duration>H5_MEDIA_LIMITS.duration)mediaFail('YXX_MEDIA_DURATION_EXCEEDED',422);if(mime!==(kind==='VOICE'?'audio/wav':'video/mp4')||converted.length>maxOutputBytes)mediaFail('YXX_MEDIA_FORMAT_INVALID',422);
    }
    plaintextBytes+=converted.length;countedConverted=converted.length;inspectMedia(converted,thumbnail?'IMAGE':row.kind,mime);
    // Already compact images need no larger duplicate. Their original is already browser-readable.
    const useOriginal=!thumbnail&&row.kind==='IMAGE'&&converted.length>=original.length;
    const asset:H5MediaObject=useOriginal?{...object(row,'ORIGINAL'),variant}:{media_ref:row.media_ref,variant,kind:row.kind,mime_type:mime,byte_size:converted.length,sha256:hash(converted)};
    const stillCurrent=await pool.query<MediaRow>(selectCurrent+" AND m.media_ref=$1::uuid AND m.state IN ('READY','BOUND') AND m.transcode_lease=$2::uuid",[row.media_ref,token]);if(!stillCurrent.rows[0])mediaFail('YXX_MEDIA_NOT_FOUND',404);
    await store.remove(row.media_ref,variant);if(!useOriginal)await store.write(asset,converted,signal);signal.throwIfAborted();
    const updated=await pool.query(`UPDATE intake.web_media_upload SET ${prefix}_status='READY',${prefix}_mime_type=$3,${prefix}_byte_size=$4,${prefix}_sha256=$5,duration_ms=$6,${compressionEnabled?`conversion_error_code=CASE WHEN conversion_error_stage='${variant}' THEN NULL ELSE conversion_error_code END,conversion_attempted_epoch_ms=CASE WHEN conversion_error_stage='${variant}' THEN NULL ELSE conversion_attempted_epoch_ms END,conversion_error_stage=CASE WHEN conversion_error_stage='${variant}' THEN NULL ELSE conversion_error_stage END,`:''}transcode_lease=NULL,transcode_started_epoch_ms=NULL WHERE media_ref=$1::uuid AND transcode_lease=$2::uuid AND state IN ('READY','BOUND') AND expires_epoch_ms>platform.physical_epoch_ms()`,[row.media_ref,token,asset.mime_type,asset.byte_size,asset.sha256,duration]);if(updated.rowCount!==1)await store.remove(row.media_ref,variant);
   }catch(error){await store.remove(row.media_ref,variant).catch(()=>{});await unavailable(error);}
   finally{if(original){plaintextBytes-=original.length;original.fill(0);}if(converted){plaintextBytes-=countedConverted;converted.fill(0);}}return {processed:true};
  },performanceEnabled&&!compressionEnabled&&!compactMediaEnabled?H5_MEDIA_LIMITS.VIDEO+H5_MEDIA_LIMITS.playableVideo:H5_MEDIA_LIMITS.plaintext);},
  async cleanupExpired():Promise<number>{return operation(undefined,async()=>{const q=await pool.query<MediaRow>('SELECT * FROM intake.web_media_upload WHERE expires_epoch_ms<=platform.physical_epoch_ms() AND purged_epoch_ms IS NULL ORDER BY expires_epoch_ms LIMIT 16');for(const row of q.rows){await store.remove(row.media_ref,'ORIGINAL');await store.remove(row.media_ref,'PLAYABLE');await store.remove(row.media_ref,'THUMBNAIL');await pool.query('UPDATE intake.web_media_upload SET purged_epoch_ms=platform.physical_epoch_ms() WHERE media_ref=$1::uuid AND expires_epoch_ms<=platform.physical_epoch_ms()',[row.media_ref]);}return q.rows.length;},0);},
  async close(){if(closing)return closing;stopped=true;budget.close();for(const c of controllers)c.abort();closing=(async()=>{await Promise.all([...settled]);await wecom?.close();await transcoder?.close();await store.close();})();return closing;},
  ownedResourceState:()=>({active,plaintext_bytes:plaintextBytes}),
  resourceBudgetState:budget.snapshot,
 });
}
export type YxxH5Media=ReturnType<typeof createYxxH5Media>;
