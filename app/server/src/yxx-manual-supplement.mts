import type {IncomingMessage} from 'node:http';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {ManualMemberAccess,ManualMemberReader} from './yxx-manual-member-access.mjs';
import type {YxxH5Media} from './yxx-h5-media.mjs';
import type {YxxQuota,YxxSelfServiceCommand} from './yxx-self-service-command.mjs';
import type {createYxxSelfServiceAuthorization,YxxMemberScope} from './yxx-self-service-authorization.mjs';
import {readWeComCookie,sessionName} from './p2-g2-wecom-oauth-http.mjs';
import {exactYxx,failYxx} from './p2-g2-yixiaoxiu-contract.mjs';
import {hashP2016,transactionP2016,uuidP2016} from './p2-016-domain-contracts.mjs';
import {requireManualSupplements,hasManualSupplements} from './manual-supplement-schema.mjs';
import {H5_MEDIA_LIMITS,mediaFail,mediaUuid} from './yxx-h5-media-format.mjs';
import {YXX_WEB_LIMITS} from './yxx-self-service-store.mjs';

const open=new Set(['NEW','QUEUED','ACCEPTED','IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR','REOPENED']);
type Target=Awaited<ReturnType<ManualMemberReader['authorize']>>;
type Receipt={id:string;ticket_id:string;command_hash:string;input_revision:string;current:boolean};
type Options={pool:PostgresPool;access:ManualMemberAccess;command:YxxSelfServiceCommand;quota:YxxQuota;
  authorization:ReturnType<typeof createYxxSelfServiceAuthorization<IncomingMessage>>;media:YxxH5Media;enabled:boolean};
function reject(code:string,status=409):never{throw Object.assign(Error(code),{code,status});}
function parse(raw:unknown){
  const input=exactYxx(raw,['schema_version','client_command_id','expected_ticket_version','text','media_refs']);
  if(input.schema_version!==1||!Number.isSafeInteger(input.expected_ticket_version)||Number(input.expected_ticket_version)<1
    ||typeof input.text!=='string'||input.text.includes('\0')||!input.text.isWellFormed()||[...input.text.trim()].length>YXX_WEB_LIMITS.supplement
    ||!Array.isArray(input.media_refs)||input.media_refs.length>H5_MEDIA_LIMITS.count)failYxx('INPUT_INVALID');
  const refs=input.media_refs.map(value=>mediaUuid(value));
  if(new Set(refs).size!==refs.length||!input.text.trim()&&!refs.length)failYxx('INPUT_INVALID');
  return {client_command_id:uuidP2016(input.client_command_id),expected_ticket_version:Number(input.expected_ticket_version),
    text:input.text.trim(),media_refs:refs};
}
function writable(target:Target,version:number){
  if(!open.has(target.ticket_status)||version!==target.ticket_version)reject('YXX_VERSION_CONFLICT');
  return target;
}
async function lookup(tx:PostgresTransaction,owner:string,id:string){
  return (await tx.query<Receipt>(`SELECT s.id,s.ticket_id,s.command_hash,s.input_revision::text,
    s.retention_until_epoch_ms>platform.physical_epoch_ms() AND cardinality(s.media_refs)=(
      SELECT count(*) FROM intake.web_media_upload m WHERE m.manual_supplement_id=s.id AND m.media_ref=ANY(s.media_refs)
        AND m.scope_hash=s.owner_hash AND m.state='BOUND' AND m.purged_epoch_ms IS NULL
        AND m.expires_epoch_ms>platform.physical_epoch_ms()) AS current
    FROM workbench_reporter.manual_supplement s WHERE s.owner_hash=$1 AND s.client_command_id=$2::uuid`,[owner,id])).rows[0];
}
type Material={duration_ms?:number;is_compact?:boolean;media_ref:string;kind:'IMAGE'|'VOICE'|'VIDEO';byte_size:string;state:string;expires_epoch_ms:string};
async function lockUploads(tx:PostgresTransaction,scope:YxxMemberScope,target:Target,refs:string[],compact:boolean){
  if(!refs.length)return;
  const q=await tx.query<Material>(`SELECT media_ref,kind,byte_size,state,expires_epoch_ms,duration_ms,
    (playback_status='READY' AND playback_sha256=sha256) AS is_compact FROM intake.web_media_upload
    WHERE media_ref=ANY($1::uuid[]) AND scope_hash=$2 AND source_corp_scope=$3 AND source_app_scope=$4
      AND manual_ticket_id=$5::uuid AND manual_ticket_version=$6 AND purged_epoch_ms IS NULL
    ORDER BY media_ref FOR UPDATE`,[refs,scope.scopeHash,scope.sourceCorpScope,scope.sourceAppScope,target.ticket_id,target.ticket_version]);
  if(q.rowCount!==refs.length)mediaFail('YXX_MEDIA_NOT_FOUND',404);
  const counts={VOICE:0,IMAGE:0,VIDEO:0};let total=0;
  const bound=await tx.query<Material>(`SELECT kind,byte_size FROM intake.web_media_upload
    WHERE manual_ticket_id=$1::uuid AND state='BOUND'`,[target.ticket_id]);
  for(const row of bound.rows){counts[row.kind]++;total+=Number(row.byte_size);}
  for(const row of q.rows){
    if(compact&&row.kind==='VIDEO'&&(!row.is_compact||!row.duration_ms||row.duration_ms>H5_MEDIA_LIMITS.videoDuration))mediaFail('YXX_MEDIA_NOT_READY',409);
    if(row.state!=='READY'||!row.byte_size||BigInt(row.expires_epoch_ms)<=BigInt(Date.now()))mediaFail('YXX_MEDIA_NOT_READY',409);
    counts[row.kind]++;total+=Number(row.byte_size);
  }
  if(counts.IMAGE>6||counts.VOICE>1||counts.VIDEO>1||total>H5_MEDIA_LIMITS.total)mediaFail('YXX_MEDIA_QUOTA_EXCEEDED',422);
}

// The member proof and OAuth check are prepared before entering a transaction.
// Only the original retained manual target can receive these Web materials.
export function createManualSupplement({pool,access,command,quota,authorization,enabled,media}:Options){
  async function prepare(request:IncomingMessage,scope:YxxMemberScope,alreadyChecked:boolean){
    const reader=await access.prepare(readWeComCookie(request,sessionName),alreadyChecked);
    if(!reader||reader.owner!==scope.scopeHash)failYxx('NOT_FOUND');
    return reader;
  }
  async function readerForWrite(request:IncomingMessage,input:unknown){
    if(!enabled)failYxx('NOT_FOUND');
    const context=await command.authorize({request,input,kind:'SUPPLEMENT'});
    if(!context.flags.YIXIAOXIU_MY_REPORTS_ENABLED)failYxx('MEMBER_REQUIRED');
    const reader=await prepare(request,context.scope,Boolean(context.notification_recipient));
    const verify=async(tx:PostgresTransaction)=>{
      await command.revalidateWrite({request,context,transaction:tx});
      reader.check();
    };
    return {reader,context,verify};
  }
  async function read(request:IncomingMessage,ref:string,id?:string){
    const context=await authorization.authorize({request,operation:'MY_REPORTS',source:'MANUAL'});
    if(!context.scope)failYxx('MEMBER_REQUIRED');
    const reader=await prepare(request,context.scope,context.identity_mode==='VERIFIED_APP_OPENID');
    const target=await reader.authorize(pool,ref);
    const installed=await hasManualSupplements(pool);
    if(installed&&enabled)await requireManualSupplements(pool);
    const row=installed&&id?await lookup(pool,reader.owner,uuidP2016(id)):null;
    const current=await reader.authorize(pool,ref);
    await authorization.revalidate(request,context);reader.check();
    if(current.ticket_id!==target.ticket_id)failYxx('NOT_FOUND');
    if(id)return {client_command_id:id,state:row?.current&&row.ticket_id===current.ticket_id?'COMMITTED':'UNKNOWN'};
    return {can_supplement:enabled&&installed&&context.flags.YIXIAOXIU_SELF_SERVICE_ENABLED&&context.write_flag&&open.has(current.ticket_status),
      ticket_version:current.ticket_version};
  }
  async function reserve(request:IncomingMessage,ref:string,input:unknown,version:number){
    const {reader,context,verify}=await readerForWrite(request,input);
    await requireManualSupplements(pool);
    const target=writable(await reader.authorize(pool,ref),version);
    return media.reserve({scope:context.scope,input,verifyCurrentWrite:()=>verify(pool),
      manual:{ticketId:target.ticket_id,version,async verify(tx){
        const current=writable(await reader.authorize(tx,ref,true),version);
        if(current.ticket_id!==target.ticket_id)failYxx('NOT_FOUND');
        await verify(tx);
      }}});
  }
  async function append(request:IncomingMessage,ref:string,raw:unknown){
    const body=parse(raw),id=body.client_command_id,refs=body.media_refs;
    const {reader,context,verify}=await readerForWrite(request,body);
    const scope=context.scope;
    return transactionP2016(pool,async tx=>{
      await requireManualSupplements(tx);
      const original=writable(await reader.authorize(tx,ref),body.expected_ticket_version);
      const ticket=original.ticket_id,hash=hashP2016({ticket,...body});
      const current=async(lock=false)=>{
        const target=writable(await reader.authorize(tx,ref,lock),body.expected_ticket_version);
        if(target.ticket_id!==ticket||target.source_intake_id!==original.source_intake_id
          ||target.journey_id!==original.journey_id)failYxx('NOT_FOUND');
        await verify(tx);
        return target;
      };
      // Serialize reuse of the same UUID across tickets, and revision allocation
      // for two windows appending different materials to the same ticket.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['manual-command:'+reader.owner+':'+id]);
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['manual-supplement:'+ticket]);
      const old=await lookup(tx,reader.owner,id);
      if(old){
        await current(true);
        if(!old.current||old.ticket_id!==ticket||old.command_hash!==hash)reject('YXX_COMMAND_CONFLICT');
        const latest=await lookup(tx,reader.owner,id);
        if(!latest?.current||latest.id!==old.id)failYxx('NOT_FOUND');
        await current();
        return {ok:true,client_command_id:id,replayed:true,accepted_revision:old.input_revision};
      }
      if(await quota({profile:context.profile,scope,kind:'SUPPLEMENT',transaction:tx,client_command_id:id})!==true)
        reject('YXX_QUOTA_EXCEEDED',429);
      // Only rows reserved for this exact ticket/version may be locked. A wait
      // cannot carry an earlier media, directory or ticket grant into binding.
      await lockUploads(tx,scope,original,refs,media.compactMediaEnabled);
      const target=await current(true);
      const next=(await tx.query<{revision:number}>(`SELECT COALESCE(max(input_revision),1)::int+1 AS revision
        FROM workbench_reporter.manual_supplement WHERE intake_id=$1::uuid`,[target.source_intake_id])).rows[0]?.revision;
      if(!next||next>YXX_WEB_LIMITS.window)reject('YXX_LIMIT_EXCEEDED',413);
      const result=await tx.query<{id:string}>(`WITH stamp AS MATERIALIZED (SELECT platform.physical_epoch_ms() AS epoch)
        INSERT INTO workbench_reporter.manual_supplement(ticket_id,intake_id,journey_id,ticket_version,owner_hash,
          source_corp_scope,source_app_scope,client_command_id,command_hash,input_revision,content,media_refs,received_epoch_ms,retention_until_epoch_ms)
        SELECT $1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::uuid,$9,$10,$11,$12::uuid[],epoch,LEAST($13::bigint,epoch+2592000000)
        FROM stamp WHERE epoch<$13::bigint RETURNING id`,[ticket,target.source_intake_id,target.journey_id,target.ticket_version,
          reader.owner,scope.sourceCorpScope,scope.sourceAppScope,id,hash,next,body.text,refs,target.retention_epoch]);
      const material=result.rows[0];if(!material)failYxx('NOT_FOUND');
      if(refs.length){
        const bound=await tx.query(`UPDATE intake.web_media_upload m SET state='BOUND',manual_supplement_id=s.id,
            expires_epoch_ms=s.retention_until_epoch_ms
          FROM workbench_reporter.manual_supplement s WHERE s.id=$1::uuid AND m.media_ref=ANY(s.media_refs)
            AND m.manual_ticket_id=s.ticket_id AND m.manual_ticket_version=s.ticket_version AND m.state='READY'
            AND m.expires_epoch_ms>platform.physical_epoch_ms() AND m.purged_epoch_ms IS NULL`,[material.id]);
        if(bound.rowCount!==refs.length)mediaFail('YXX_MEDIA_NOT_READY',409);
      }
      await current();
      return {ok:true,client_command_id:id,replayed:false,accepted_revision:String(next)};
    });
  }
  return {read,reserve,append};
}
export type ManualSupplement=ReturnType<typeof createManualSupplement>;
