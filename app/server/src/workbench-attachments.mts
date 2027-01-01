import {preparePhoto} from './yxx-h5-visual-image.mjs';
import {parseYxxH5ByteRange} from './yxx-h5-http.mjs';
import {FINAL_EPOCH_SQL,FINAL_LOCAL_SQL,withFinalStatementClock} from './workbench-card-projections.mjs';
import type {PostgresTransaction} from './platform/postgres-pool.mjs';
import type {createWeb01WorkbenchQuery} from './web01-workbench-query.mjs';
import type {WorkbenchHttpOptions} from './p2-006-workbench-http.mjs';
import type {StoredAttachment,AttachmentStore,AttachmentPage,AttachmentMetadata,AttachmentReason} from '../../../contracts/workbench_attachment_contracts.js';
import {AttachmentError,attachmentReason,ATTACHMENT_DEADLINE_MS} from './workbench-attachment-store.mjs';
import {failP2016} from './p2-016-domain-contracts.mjs';
import {once} from 'node:events';
import type {createWeComWorkbenchAuthentication} from './p2-016-workbench-wecom-auth.mjs';
import {createPilotWorkbenchAuthorizationAdapter} from './p2-006-workbench-authorization.mjs';
import {ticketPredicateP2016} from './p2-016-ticket-query.mjs';
import {buildSingleItemReadableSql} from './web01-workbench-query.mjs';
type Context=Parameters<NonNullable<WorkbenchHttpOptions['authenticatedHandler']>>[0];
type Item=Awaited<ReturnType<ReturnType<typeof createWeb01WorkbenchQuery>['authorizedIdentity']>>;
const EMPTY:AttachmentPage={available:false,reason:'STORAGE_UNAVAILABLE',items:[],truncated:false};
const LIMIT=20;
function sameRegistration(first:StoredAttachment,current:Readonly<StoredAttachment>):void {if(JSON.stringify(first)!==JSON.stringify(current))throw new AttachmentError('ATTACHMENT_INTEGRITY_FAILED');}
function visible(asset:StoredAttachment,reason:AttachmentReason|null):AttachmentMetadata {return {ref:asset.ref,display_name:asset.mime_type==='image/png'?'报修附件.png':asset.mime_type==='image/jpeg'?'报修附件.jpg':'报修附件',mime_type:asset.mime_type,byte_size:asset.byte_size,available:reason===null,reason};}
interface AttachmentSource {ref:string;fresh:boolean;trusted:boolean}
function sourceSql(epochSql:string,localSql:string){
  return `SELECT a.ref,
      i.retention_until>${localSql} AND m.retention_until>${localSql}
      AND NOT EXISTS(SELECT 1 FROM intake.contact_journey original WHERE original.retention_until_epoch_ms<=${epochSql}
        AND (original.origin_intake_id=i.id OR $5='ticket' AND original.linked_ticket_id=$6::uuid AND EXISTS(
          SELECT 1 FROM intake.channel_leg own_leg WHERE own_leg.journey_id=original.id AND own_leg.source_intake_id=i.id)))
      AND (i.id=$4::uuid OR EXISTS(SELECT 1 FROM intake.contact_journey j JOIN intake.channel_leg l ON l.journey_id=j.id
        WHERE j.linked_ticket_id=$6::uuid AND l.source_intake_id=i.id AND j.retention_until_epoch_ms>${epochSql})) AS fresh,
      i.privacy_class IN ('INTERNAL','SENSITIVE_INTERNAL') AND m.privacy_class IN ('INTERNAL','SENSITIVE_INTERNAL') AS trusted
      FROM unnest($1::uuid[],$2::bigint[],$3::text[],$7::text[]) a(intake_id,message_id,media_ref,ref)
      JOIN intake.service_intake_message rel ON rel.intake_id=a.intake_id AND rel.channel_message_id=a.message_id
        AND rel.relation_type IN ('PRIMARY','SUPPLEMENT','CLARIFICATION')
      JOIN intake.service_intake i ON i.id=rel.intake_id JOIN channel.message_inbox m ON m.id=rel.channel_message_id
      WHERE (i.id=$4::uuid OR $5='ticket' AND EXISTS(SELECT 1 FROM intake.contact_journey j JOIN intake.channel_leg l ON l.journey_id=j.id
        WHERE j.linked_ticket_id=$6::uuid AND l.source_intake_id=i.id))
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.normalized_message->'content')='array' THEN m.normalized_message->'content' ELSE '[]'::jsonb END) body
        WHERE body->>'kind'='media' AND body->'media'->>'download_ref'=a.media_ref)`;
}
function sourceValues(item:Item,assets:readonly StoredAttachment[]){
  return [assets.map(a=>a.source_intake_id),assets.map(a=>a.source_message_id),assets.map(a=>a.media_ref),
    item.intake_id,item.kind,item.id,assets.map(a=>a.ref)];
}
export function createWorkbenchAttachments({pool,query,enabled=false,store=null,currentSessionPredicate,localTestProfile=false,inlineOnly=false}:{pool:PostgresTransaction;query:ReturnType<typeof createWeb01WorkbenchQuery>;enabled?:boolean;store?:AttachmentStore|null;currentSessionPredicate?:ReturnType<typeof createWeComWorkbenchAuthentication>['currentSessionPredicate']|undefined;localTestProfile?:boolean;inlineOnly?:boolean;}) {
  const active=new Set<AbortController>();let stopped=false,operation:AbortController|null=null,settled:Promise<void>=Promise.resolve();
  const authorization=createPilotWorkbenchAuthorizationAdapter({pool});
  async function currentSources(authContext:Context['authContext'],kind:string,id:string,assets:readonly StoredAttachment[]){
    const item=await query.authorizedIdentity(authContext,kind,id),principal=await authorization.resolvePrincipal(authContext);
    if(!principal)failP2016('NOT_FOUND',404);
    const scope=ticketPredicateP2016(principal);
    const values:unknown[]=sourceValues(item,assets);
    const param=(value:unknown,cast:string)=>{values.push(value);return `$${values.length}::${cast}`;};
    const isAdminParam=param(scope.values[0],'boolean'),principalParam=param(scope.values[1],'uuid');
    const teamIdsParam=item.kind==='intake'?'ARRAY[]::text[]':param(scope.values[2],'text[]');
    const idParam='$6::uuid';

    const rolesParam=param([...principal.roles],'text[]'),teamsParam=param([...principal.team_ids],'text[]');
    const expiresParam=param(authContext.expires_epoch_ms,'bigint');
    let predicate:{sql:string;values:unknown[]}={sql:'TRUE',values:[]};
    if(!currentSessionPredicate){
      if(!localTestProfile||'session_id' in authContext)throw new AttachmentError('ATTACHMENT_AUTH_UNAVAILABLE',503);
    }else predicate=currentSessionPredicate(authContext,authContext.principal_id,values.length+1);
    values.push(...predicate.values);
    // Reuse the exact card READ predicate; its current role/team basis and the
    // official Session are consumed in the same last statement after all waits.
    const readableSql=buildSingleItemReadableSql(item.kind,idParam,'$4::uuid',FINAL_EPOCH_SQL,FINAL_LOCAL_SQL,{isAdmin:isAdminParam,principalId:principalParam,teamIds:teamIdsParam});
    const current=await pool.query<{readable:boolean;current:boolean;sources:AttachmentSource[]}>(withFinalStatementClock(`SELECT
      EXISTS(${readableSql}) AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal actor
        WHERE actor.id=${principalParam} AND actor.is_active
        AND ARRAY(SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=actor.id ORDER BY role COLLATE "C")=${rolesParam}
        AND ARRAY(SELECT team_id FROM pilot_ticket.pilot_team_member WHERE principal_id=actor.id ORDER BY team_id COLLATE "C")=${teamsParam}) AS readable,
      (${expiresParam}>${FINAL_EPOCH_SQL} AND ${predicate.sql}) AS current,
      COALESCE((SELECT jsonb_agg(to_jsonb(source)) FROM (${sourceSql(FINAL_EPOCH_SQL,FINAL_LOCAL_SQL)}) source),'[]'::jsonb) AS sources`),
    values);
    if(current.rows[0]?.current!==true)throw new AttachmentError('ATTACHMENT_AUTH_REVOKED',401);
    if(current.rows[0]?.readable!==true)failP2016('NOT_FOUND',404);
    return new Map(current.rows[0].sources.map(source=>[source.ref,source]));
  }
  async function authorize(authContext:Context['authContext'],kind:string,id:string,ref:string) {
    const item=await query.authorizedIdentity(authContext,kind,id);
    if(!enabled||!store||stopped)throw new AttachmentError('ATTACHMENT_STORAGE_UNAVAILABLE',503);
    const asset=(await store.entries()).find(a=>a.ref===ref);if(!asset)throw new AttachmentError('ATTACHMENT_NOT_FOUND',404);
    const first=await readSources(item,[asset]);
    verifyAsset(asset,first.get(ref));
    verifyAsset(asset,(await currentSources(authContext,kind,id,[asset])).get(ref));
    return asset;
  }
  async function readSources(item:Item,assets:readonly StoredAttachment[]){
    if(!assets.length)return new Map<string,AttachmentSource>();
    const query=sourceSql('platform.physical_epoch_ms()','platform.local_now()');
    const result=await pool.query<AttachmentSource>(query,sourceValues(item,assets));
    return new Map(result.rows.map(source=>[source.ref,source]));
  }
  function verifyAsset(asset:StoredAttachment,source:AttachmentSource|undefined){
    if(!source)throw new AttachmentError('ATTACHMENT_NOT_FOUND',404);
    if(!source.fresh)throw new AttachmentError('ATTACHMENT_EXPIRED',410);
    if(!source.trusted)throw new AttachmentError('ATTACHMENT_UNTRUSTED');
    const reason=attachmentReason(asset);if(reason)throw new AttachmentError('ATTACHMENT_'+reason,reason==='EXPIRED'?410:422);
  }
  async function list(authContext:Context['authContext'],kind:string,id:string,signal:AbortSignal):Promise<AttachmentPage> {
    const item=await query.authorizedIdentity(authContext,kind,id);if(!enabled||!store||stopped)return EMPTY;
    let assets:readonly StoredAttachment[];try{assets=await store.entries();}catch{return EMPTY;}
    function selectPage(entries:readonly StoredAttachment[],sources:ReadonlyMap<string,AttachmentSource>){
      const page:{asset:StoredAttachment;reason:AttachmentReason|null}[]=[];
      for(const asset of entries){
        const source=sources.get(asset.ref);if(!source)continue;
        page.push({asset,reason:!source.fresh?'EXPIRED':!source.trusted?'UNTRUSTED':attachmentReason(asset)});
        if(page.length>LIMIT)break;
      }
      return page;
    }
    // Metadata must never open or decode files. Use a fresh filtered prefix
    // and sentinel after the manifest wait, under the same item/session proof.
    const page=selectPage(assets,await currentSources(authContext,kind,id,assets));
    signal.throwIfAborted();
    return {available:true,reason:null,items:page.slice(0,LIMIT).map(({asset,reason})=>visible(asset,reason)),
      truncated:page.length>LIMIT};
  }
  return Object.freeze({
    async forDetail(auth:Context['authContext'],kind:string,id:string){
      if(!enabled)return inlineOnly?undefined:EMPTY;
      if(!store||stopped||operation)return EMPTY;
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(new AttachmentError('ATTACHMENT_TIMEOUT',504)),ATTACHMENT_DEADLINE_MS);
      timer.unref();active.add(controller);operation=controller;
      let release=()=>{};
      settled=new Promise<void>(done=>{release=done;});
      try{return await list(auth,kind,id,controller.signal);}
      finally{clearTimeout(timer);active.delete(controller);operation=null;release();}
    },
    async handler(context:Context) {
      const {request,response,url,authContext,json}=context;
      const metadata=/^\/api\/workbench\/items\/(ticket|review|intake)\/([a-f0-9-]{36})\/attachments$/iu.exec(url.pathname);
      const content=/^\/api\/attachments\/([a-f0-9-]{36})$/u.exec(url.pathname);
      if(metadata&&inlineOnly)failP2016('NOT_FOUND',404);
      if(!metadata&&!content)return false;
      if(request.method!=='GET'&&!(content&&request.method==='HEAD'))failP2016('NOT_FOUND',404);
      if(request.headers['sec-fetch-site']==='cross-site'||request.headers.origin&&request.headers.origin!==url.origin)failP2016('FORBIDDEN',403);
      if(request.headers['transfer-encoding']||request.headers['content-length']&&request.headers['content-length']!=='0')failP2016();
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(new AttachmentError('ATTACHMENT_TIMEOUT',504)),ATTACHMENT_DEADLINE_MS);timer.unref();active.add(controller);
      const disconnected=()=>controller.abort();response.once('close',disconnected);let complete=()=>{};
      try{
        if(stopped)throw new AttachmentError('ATTACHMENT_STORAGE_UNAVAILABLE',503);
        if(operation)throw new AttachmentError('ATTACHMENT_BUSY',429);
        operation=controller;settled=new Promise<void>(resolve=>{complete=resolve;});
        if(metadata){if(url.searchParams.size)failP2016();json(response,200,await list(authContext,metadata[1]??'',metadata[2]??'',controller.signal));return true;}
        if([...url.searchParams.keys()].some(k=>!['kind','id','variant'].includes(k))||['kind','id'].some(k=>url.searchParams.getAll(k).length!==1)||url.searchParams.getAll('variant').length>1)failP2016();
        const kind=url.searchParams.get('kind')??'',id=url.searchParams.get('id')??'',ref=content?.[1]??'';
        const variant=url.searchParams.get('variant')??'ORIGINAL';
        if(variant!=='ORIGINAL'&&variant!=='THUMBNAIL')failP2016();
        const asset=await authorize(authContext,kind,id,ref);if(!store)throw new AttachmentError('ATTACHMENT_STORAGE_UNAVAILABLE',503);
        const thumb=variant==='THUMBNAIL',head=request.method==='HEAD';
        const lease=head&&!thumb?null:await store.open(ref,controller.signal);
        let preview:Buffer|undefined;
        try{
          if(lease)sameRegistration(asset,lease.asset);
          if(thumb&&lease){
            const input=Buffer.alloc(asset.byte_size);
            try{
              let offset=0;
              for await(const part of lease.stream){
                controller.signal.throwIfAborted();
                if(!Buffer.isBuffer(part)||offset+part.length>input.length)throw new AttachmentError('ATTACHMENT_INTEGRITY_FAILED');
                offset+=part.copy(input,offset);
              }
              if(offset!==input.length)throw new AttachmentError('ATTACHMENT_INTEGRITY_FAILED');
              preview=(await preparePhoto(input,asset.mime_type,controller.signal,true)).bytes;
            }finally{input.fill(0);}
          }
          sameRegistration(asset,await authorize(authContext,kind,id,ref));controller.signal.throwIfAborted();
          const total=preview?.length??asset.byte_size;
          const range=request.headers['if-range']===undefined?parseYxxH5ByteRange(request.headers.range??null,total):null;
          if(range==='UNSATISFIABLE'){response.setHeader('content-range','bytes */'+total);throw new AttachmentError('ATTACHMENT_RANGE_NOT_SUPPORTED',416);}
          const start=head?0:range?.start??0,end=head?total-1:range?.end??total-1;
          const disposition=thumb?'inline; filename="preview.jpg"':'attachment; filename="report-attachment.'+(asset.mime_type==='image/png'?'png':'jpg')+'"';
          response.writeHead(!head&&range?206:200,{'content-type':thumb?'image/jpeg':asset.mime_type,'content-length':end-start+1,'accept-ranges':'bytes',
            ...(!head&&range?{'content-range':'bytes '+start+'-'+end+'/'+total}:{}),'content-disposition':disposition,'cache-control':'no-store',
            'x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"sandbox; default-src 'none'"});
          if(!head&&preview)response.write(Buffer.from(preview.subarray(start,end+1)));
          else if(!head&&lease){
            let offset=0;
            for await(const chunk of lease.stream){
              controller.signal.throwIfAborted();
              if(BigInt(authContext.expires_epoch_ms)<=BigInt(Date.now()))throw new AttachmentError('ATTACHMENT_AUTH_EXPIRED',401);
              const from=Math.max(0,start-offset),to=Math.min(chunk.length,end+1-offset);
              offset+=chunk.length;if(to<=from)continue;
              sameRegistration(asset,await authorize(authContext,kind,id,ref));
              if(!response.write(chunk.subarray(from,to)))await once(response,'drain',{signal:controller.signal});
            }
          }
          response.end();
        }finally{preview?.fill(0);await lease?.close();}
        return true;
      }catch(error){if(response.headersSent){response.destroy();return true;}if(error instanceof AttachmentError){json(response,error.status,{error:{code:error.code,retryable:error.status>=500||error.status===429}});return true;}throw error;}
      finally{clearTimeout(timer);response.off('close',disconnected);active.delete(controller);if(operation===controller){operation=null;complete();}}
    },
    async close(){stopped=true;for(const controller of active)controller.abort();await store?.close();await settled;},
  });
}
