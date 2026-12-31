import {FINAL_EPOCH_SQL,FINAL_LOCAL_SQL,withFinalStatementClock} from './workbench-card-projections.mjs';
import {once} from 'node:events';
import {finished} from 'node:stream/promises';
import type {Readable} from 'node:stream';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {P2016TicketQuery} from './p2-016-ticket-query.mjs';
import type {createWeb01WorkbenchQuery} from './web01-workbench-query.mjs';
import type {WorkbenchHttpOptions,WorkbenchHttpAuthContext} from './p2-006-workbench-http.mjs';
import type {createWeComWorkbenchAuthentication} from './p2-016-workbench-wecom-auth.mjs';
import type {WorkbenchWebReportView,WorkbenchWebUrge,WorkbenchWebMedia,WorkbenchMemberProgress,WorkbenchMemberProgressInput,WorkbenchMemberProgressResult,WorkbenchMemberProgressReceipt} from '../../../contracts/workbench_web_report_contracts.js';
import {failP2016,uuidP2016,versionP2016,exactP2016} from './p2-016-domain-contracts.mjs';
import {WorkbenchError} from './p2-006-workbench-query.mjs';
import {ticketPredicateP2016} from './p2-016-ticket-query.mjs';
import {buildSingleItemReadableSql} from './web01-workbench-query.mjs';
import {assertLocalDateTime} from './platform/time-contract.mjs';
import {decodeWebMedia} from '../../../shared/workbench-web-report-browser-contracts.mjs';
import {awaitYxxH5MediaRead} from './yxx-h5-media-budget.mjs';
import type {ApplicationMemberVerifier,VerifiedApplicationMember} from './wecom-application-member.mjs';
import {hasManualSupplements} from './manual-supplement-schema.mjs';
import {applicationRecipientProof} from './yxx-application-member-auth.mjs';

type Context=Parameters<NonNullable<WorkbenchHttpOptions['authenticatedHandler']>>[0];
type Item=Awaited<ReturnType<ReturnType<typeof createWeb01WorkbenchQuery>['authorizedIdentity']>>;
type SessionPredicate=ReturnType<typeof createWeComWorkbenchAuthentication>['currentSessionPredicate'];
export interface WorkbenchWebReportLifecyclePort {
 activeForAuthorizedTickets(ticketIds:readonly string[]):Promise<ReadonlyMap<string,WorkbenchWebUrge>>;
 publicForAuthorizedTicket(ticketId:string):Promise<{public_progress:WorkbenchMemberProgress|null;evaluation:{rating:number;comment:string|null;occurred_at:string;occurred_epoch_ms:string}|null;urge:WorkbenchWebUrge}>;
 publishPublicProgress(input:{ticketId:string;actorPrincipalId:string;input:WorkbenchMemberProgressInput;onAuthorize:(tx:PostgresTransaction)=>Promise<boolean>}):Promise<WorkbenchMemberProgressResult>;
 publicProgressReceipt(input:{ticketId:string;actorPrincipalId:string;clientCommandId:string;onAuthorize:(tx:PostgresTransaction)=>Promise<boolean>}):Promise<WorkbenchMemberProgressReceipt>;
}
export interface WorkbenchWebReportMediaPort {
 readonly compactMediaEnabled?:boolean;
 listForIntake(input:{intakeId:string;verifyCurrentRead:()=>Promise<void>}):Promise<readonly WorkbenchWebMedia[]>;
 readForIntake(input:{manualTicketId?:string;intakeId:string;ref:string;verifyCurrentRead:()=>Promise<void>;variant?:'ORIGINAL'|'PLAYABLE'|'THUMBNAIL';signal?:AbortSignal}):Promise<{asset:WorkbenchWebMedia;mime_type:string;byte_size:number;stream:Readable;signal?:AbortSignal;close():Promise<void>}>;
}
const EMPTY_URGE:WorkbenchWebUrge={active:false,count:0,last_urged_at:null};
const OPEN=new Set(['NEW','QUEUED','ACCEPTED','IN_PROGRESS','WAITING_REQUESTER','WAITING_VENDOR','REOPENED']);
export function normalizeWorkbenchMemberProgress(input:unknown):WorkbenchMemberProgressInput{
 const v=exactP2016(input,['client_command_id','expected_version','summary','estimated_at']);
 if(typeof v.summary!=='string'||!v.summary.trim()||[...v.summary.trim()].length>1000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v.summary))failP2016();
 let estimated:string|null=null;if(v.estimated_at!==null){try{estimated=assertLocalDateTime(v.estimated_at);}catch{failP2016();}}
 return {client_command_id:uuidP2016(v.client_command_id),expected_version:versionP2016(v.expected_version),summary:v.summary.trim(),estimated_at:estimated};
}
function externalError(error:unknown):never{
 if(error instanceof WorkbenchError)throw error;
 if(error&&typeof error==='object'){
  const status=Reflect.get(error,'status'),code=Reflect.get(error,'code');
  if(typeof status==='number'&&Number.isInteger(status)&&status>=400&&status<=599&&typeof code==='string'&&/^(?:YXX|P2_016)_[A-Z_]{1,80}$/u.test(code))throw new WorkbenchError(code,status);
 }
 throw error;
}

/** Web source adapter. Bot manifest authorization remains independent and unchanged. */
export function createWorkbenchWebReport({pool,query,ticketQuery,lifecycle=null,media=null,enabled=false,progressEnabled=false,currentSessionPredicate,localTestProfile=false,reporterProfile=null}:{
 pool:PostgresPool;query:Pick<ReturnType<typeof createWeb01WorkbenchQuery>,'authorizedItem'|'authorizedIdentity'>;ticketQuery:Pick<P2016TicketQuery,'principal'|'authorizedTicket'>;
 lifecycle?:WorkbenchWebReportLifecyclePort|null;media?:WorkbenchWebReportMediaPort|null;enabled?:boolean;progressEnabled?:boolean;currentSessionPredicate?:SessionPredicate|undefined;localTestProfile?:boolean;
 reporterProfile?:{read:ApplicationMemberVerifier;secret:string;corpId:string;agentId:string}|null;
}){
 if(typeof enabled!=='boolean'||typeof progressEnabled!=='boolean')failP2016('FLAG_INVALID',503);
 const active=new Set<AbortController>(),settling=new Set<Promise<void>>();let stopped=false,reading=false;
 // Display only: no identity, permission or historical snapshot is changed. Coalesce
 // concurrent cards for one reporter; provider already owns its bounded queue/deadline.
 const profileReads=new Map<string,Promise<VerifiedApplicationMember|null>>();
 async function reporterBinding(item:Item){
  if(!reporterProfile)return null;
  const row=(await pool.query<{recipient:string;binding:string;proof:string}>(`SELECT b.notify_recipient_id AS recipient,b.canonical_reporter_binding AS binding,b.notify_proof_ref AS proof
   FROM intake.service_intake i JOIN intake.web_request_binding b ON b.intake_id=i.id
   WHERE i.id=$1::uuid AND i.source_provider='YIXIAOXIU_WEB' AND i.retention_until_epoch_ms>platform.physical_epoch_ms()
    AND b.revoked_at IS NULL AND b.retention_until_epoch_ms>platform.physical_epoch_ms()
    AND b.canonical_reporter_binding=i.canonical_reporter_binding AND b.source_app_scope=i.source_app_scope
    AND b.source_corp_scope=$2 AND b.source_app_scope=$3 AND b.notify_identity_namespace='APP_OPEN_USERID' AND b.notify_recipient_id IS NOT NULL`,[item.intake_id,reporterProfile.corpId,reporterProfile.agentId])).rows[0];
  if(!row||row.proof!==applicationRecipientProof(reporterProfile.secret,{scopeHash:row.binding,sourceCorpScope:reporterProfile.corpId,sourceAppScope:reporterProfile.agentId},row.recipient))return null;
  return row;
 }
 async function readReporterProfile(auth:WorkbenchHttpAuthContext,kind:string,id:string){
  const item=await query.authorizedItem(auth,kind,id);
  const unavailable={name:null,department:null,source:'UNAVAILABLE'} as const;
  if(item.kind==='ticket'&&item.reporter_profile){
   await verifyRead(auth,item,true);
   return item.reporter_name||item.reporter_department?{name:item.reporter_name,department:item.reporter_department??null,source:item.reporter_profile.source==='LATER_LOOKUP'?'RETAINED_PROFILE':'REPORT_SNAPSHOT'}:unavailable;
  }
  if(item.reporter_name||item.reporter_department){await verifyRead(auth,item);return {name:item.reporter_name,department:item.reporter_department??null,source:item.reporter_profile?.source==='LATER_LOOKUP'?'RETAINED_PROFILE':'REPORT_SNAPSHOT'};}
  const binding=await reporterBinding(item);await verifyRead(auth,item);
  if(!binding||!reporterProfile)return unavailable;
  let pending=profileReads.get(binding.recipient);
  if(!pending){
   if(profileReads.size>=32)failP2016('ACTION_FAILED',503);
   const controller=new AbortController();active.add(controller);
   pending=reporterProfile.read(binding.recipient,controller.signal).catch(()=>null).finally(()=>{active.delete(controller);profileReads.delete(binding.recipient);});
   profileReads.set(binding.recipient,pending);
  }
  const member=await pending;
  const finalBinding=await reporterBinding(item);await verifyRead(auth,item);
  if(stopped)failP2016('DISABLED',503);
  if(!finalBinding||finalBinding.binding!==binding.binding||finalBinding.recipient!==binding.recipient||finalBinding.proof!==binding.proof)failP2016('NOT_FOUND',404);
  return member?.openUserId===binding.recipient?{name:member.displayName,department:member.departmentName??null,source:'CURRENT_PROFILE'}:unavailable;
 }
 async function verifySession(auth:WorkbenchHttpAuthContext,principalId:string,tx:PostgresTransaction=pool){
  let predicate={sql:'TRUE',values:[] as unknown[]};
  if(currentSessionPredicate)predicate=currentSessionPredicate(auth,principalId,2);
  else if(!localTestProfile||'session_id' in auth)failP2016('ACTION_FAILED',503);
  const current=await tx.query<{current:boolean}>(`SELECT ($1::bigint>platform.physical_epoch_ms() AND ${predicate.sql}) AS current`,[auth.expires_epoch_ms,...predicate.values]);
  if(current.rows[0]?.current!==true)throw new WorkbenchError('WORKBENCH_UNAUTHENTICATED',401);
 }
 async function verifyRead(auth:WorkbenchHttpAuthContext,item:Item,retainedTicket=false){
  const principal=await ticketQuery.principal(auth),scope=ticketPredicateP2016(principal);
  // Repeat the original canonical READ in the final statement, after any source/store wait.
  const values:unknown[]=[];
  const param=(value:unknown,cast:string)=>{values.push(value);return `$${values.length}::${cast}`;};
  const isAdminParam=param(scope.values[0],'boolean'),principalParam=param(scope.values[1],'uuid');
  const teamIdsParam=item.kind==='intake'?'ARRAY[]::text[]':param(scope.values[2],'text[]');
  const idParam=param(item.id,'uuid');
  const rolesParam=param([...principal.roles],'text[]'),teamsParam=param([...principal.team_ids],'text[]');
  const expiresParam=param(auth.expires_epoch_ms,'bigint');
  let session={sql:'TRUE',values:[] as unknown[]};if(currentSessionPredicate)session=currentSessionPredicate(auth,principal.principal_id,values.length+1);else if(!localTestProfile||'session_id' in auth)failP2016('ACTION_FAILED',503);
  values.push(...session.values);
  const readableSql=buildSingleItemReadableSql(item.kind,idParam,null,FINAL_EPOCH_SQL,FINAL_LOCAL_SQL,{isAdmin:isAdminParam,principalId:principalParam,teamIds:teamIdsParam});
  const current=await pool.query<{readable:boolean;current:boolean}>(withFinalStatementClock(`SELECT EXISTS(SELECT 1 FROM (${readableSql}) c
   ${retainedTicket?'':'JOIN intake.service_intake i ON i.id=c.intake_id JOIN intake.web_request_binding b ON b.intake_id=i.id'}
   ${retainedTicket?'':`WHERE b.revoked_at IS NULL AND b.retention_until_epoch_ms>${FINAL_EPOCH_SQL}
    AND i.retention_until_epoch_ms>${FINAL_EPOCH_SQL}`}) AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal p WHERE p.id=${principalParam} AND p.is_active
    AND ARRAY(SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=p.id ORDER BY role COLLATE "C")=${rolesParam}
    AND ARRAY(SELECT team_id FROM pilot_ticket.pilot_team_member WHERE principal_id=p.id ORDER BY team_id COLLATE "C")=${teamsParam}) AS readable,
    (${expiresParam}>${FINAL_EPOCH_SQL} AND ${session.sql}) AS current`),
   values);
  if(current.rows[0]?.current!==true)throw new WorkbenchError('WORKBENCH_UNAUTHENTICATED',401);if(current.rows[0]?.readable!==true)failP2016('NOT_FOUND',404);
 }
 async function source(item:Item){
  const result=await pool.query<{contact_requested:boolean}>(`SELECT COALESCE(s.safe_content->>'intent'='CONTACT_REQUEST',false) AS contact_requested
   FROM intake.service_intake i JOIN intake.web_request_binding b ON b.intake_id=i.id
   LEFT JOIN intake.web_submission s ON s.id=i.primary_web_submission_id AND s.retention_until_epoch_ms>platform.physical_epoch_ms()
   WHERE i.id=$1::uuid AND i.source_provider='YIXIAOXIU_WEB' AND i.retention_until_epoch_ms>platform.physical_epoch_ms()
    AND b.revoked_at IS NULL AND b.retention_until_epoch_ms>platform.physical_epoch_ms()`,[item.intake_id]);return result.rows[0]??null;
 }
 async function readView(auth:WorkbenchHttpAuthContext,kind:string,id:string):Promise<WorkbenchWebReportView>{
  const item=await query.authorizedIdentity(auth,kind,id),web=await source(item),principal=await ticketQuery.principal(auth);
  await verifySession(auth,principal.principal_id);
  const base:WorkbenchWebReportView={schema_version:1,applicable:false,item:{kind:item.kind,id:item.id},ticket_id:null,ticket_version:null,contact_requested:false,can_publish_progress:false,public_progress:null,urge:EMPTY_URGE,evaluation:null,media_available:false,media:[]};
  if(!web)return base;
  let result=base;
  if(item.kind==='ticket'){
   const {ticket,principal:current}=await ticketQuery.authorizedTicket({authContext:auth,ticketId:item.id});
   const details=lifecycle?await lifecycle.publicForAuthorizedTicket(ticket.id):{public_progress:null,evaluation:null,urge:EMPTY_URGE};
   result={...base,public_progress:details.public_progress,evaluation:details.evaluation?{rating:details.evaluation.rating,comment:details.evaluation.comment,evaluated_at:details.evaluation.occurred_at}:null,urge:{active:details.urge.active,count:details.urge.count,last_urged_at:details.urge.last_urged_at},ticket_id:ticket.id,ticket_version:ticket.version,can_publish_progress:progressEnabled&&lifecycle!==null&&ticket.assignee_id===current.principal_id&&OPEN.has(ticket.status)&&current.roles.some(r=>['ADMIN','DISPATCHER','HANDLER'].includes(r))};
  }
  const materials=media?await media.listForIntake({intakeId:item.intake_id,verifyCurrentRead:()=>verifyRead(auth,item)}):[];
  if(materials.length>8)failP2016('ACTION_FAILED',503);await verifyRead(auth,item);
  return {...result,applicable:true,contact_requested:web.contact_requested,media_available:media!==null,media:materials.map(decodeWebMedia)};
 }
 async function authorizeTicket(auth:WorkbenchHttpAuthContext,ticketId:string,tx:PostgresTransaction,write:boolean){
  const {principal}=await ticketQuery.authorizedTicket({authContext:auth,ticketId,transaction:tx}),scope=ticketPredicateP2016(principal,2);
  let session={sql:'TRUE',values:[] as unknown[]};if(currentSessionPredicate)session=currentSessionPredicate(auth,principal.principal_id,10);else if(!localTestProfile||'session_id' in auth)failP2016('ACTION_FAILED',503);
  // The receipt path uses READ even after a transfer or closure. New writes additionally
  // require the current handler, with the same final session/role snapshot after waits.
  const proof=(await tx.query<{current:boolean;permitted:boolean}>(`SELECT ($7::bigint>platform.physical_epoch_ms() AND ${session.sql}) AS current,
   EXISTS(SELECT 1 FROM pilot_ticket.ticket t JOIN intake.service_intake i ON i.id=t.source_intake_id
    WHERE t.id=$1::uuid AND ${scope.sql} AND i.retention_until_epoch_ms>platform.physical_epoch_ms()
     AND (NOT $8::boolean OR (t.assignee_id=$3::uuid AND t.status=ANY($9::text[]))))
   AND EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal p WHERE p.id=$3::uuid AND p.is_active
    AND ARRAY(SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=p.id ORDER BY role COLLATE "C")=$5::text[]
    AND ARRAY(SELECT team_id FROM pilot_ticket.pilot_team_member WHERE principal_id=p.id ORDER BY team_id COLLATE "C")=$6::text[]) AS permitted`,
   [ticketId,...scope.values,[...principal.roles],[...principal.team_ids],auth.expires_epoch_ms,write,[...OPEN],...session.values])).rows[0];
  if(proof?.current!==true)throw new WorkbenchError('WORKBENCH_UNAUTHENTICATED',401);
  return proof.permitted&&(!write||principal.roles.some(role=>['ADMIN','DISPATCHER','HANDLER'].includes(role)));
 }
 return Object.freeze({
  readView,
  readReporterProfile,
  async handler(context:Context){
   const {request,response,url,authContext,json,readJson,validateWriteRequest}=context;
   const manual=/^\/api\/workbench\/items\/(ticket)\/([a-f0-9-]{36})\/manual-supplements\/media\/([a-f0-9-]{36})$/iu.exec(url.pathname);
   const report=manual??/^\/api\/workbench\/items\/(ticket|review|intake)\/([a-f0-9-]{36})\/web-report(?:\/media\/([a-f0-9-]{36}))?$/iu.exec(url.pathname);
   const progress=/^\/api\/tickets\/([a-f0-9-]{36})\/member-progress(?:\/commands\/([a-f0-9-]{36}))?$/iu.exec(url.pathname);
   const profile=/^\/api\/workbench\/items\/(ticket|review|intake)\/([a-f0-9-]{36})\/reporter-profile$/iu.exec(url.pathname);
   if(!report&&!progress&&!profile)return false;if(!enabled||stopped)failP2016('DISABLED',503);
   try{
    if(profile){if(request.method!=='GET'||url.searchParams.size)failP2016();json(response,200,await readReporterProfile(authContext,profile[1]??'',uuidP2016(profile[2])));return true;}
    if(progress){
     if(url.searchParams.size)failP2016();const ticketId=uuidP2016(progress[1]);if(!lifecycle)failP2016('DISABLED',503);
     const principal=await ticketQuery.principal(authContext);
     if(request.method==='GET'&&progress[2]){const result=await lifecycle.publicProgressReceipt({ticketId,actorPrincipalId:principal.principal_id,clientCommandId:uuidP2016(progress[2]),onAuthorize:tx=>authorizeTicket(authContext,ticketId,tx,false)});if(!await authorizeTicket(authContext,ticketId,pool,false))failP2016('NOT_FOUND',404);json(response,200,result);return true;}
     if(request.method!=='POST'||progress[2])failP2016('NOT_FOUND',404);if(!progressEnabled)failP2016('DISABLED',503);
     const raw=await readJson(request),input=normalizeWorkbenchMemberProgress(raw);validateWriteRequest(request,authContext,raw,{sessionMutation:false});if(request.headers['if-match']!=='"'+input.expected_version+'"')failP2016('VERSION_CONFLICT',409);
     const result=await lifecycle.publishPublicProgress({ticketId,actorPrincipalId:principal.principal_id,input,onAuthorize:tx=>authorizeTicket(authContext,ticketId,tx,true)});if(!await authorizeTicket(authContext,ticketId,pool,false))failP2016('NOT_FOUND',404);json(response,200,result);return true;
    }
    if(request.method!=='GET')failP2016('NOT_FOUND',404);const kind=report?.[1]??'',id=uuidP2016(report?.[2]);
    if(!report?.[3]){if(url.searchParams.size)failP2016();json(response,200,await readView(authContext,kind,id));return true;}
    if([...url.searchParams.keys()].some(key=>key!=='variant')||url.searchParams.getAll('variant').length>1)failP2016();
    const variant=url.searchParams.get('variant')??'PLAYABLE';if(variant!=='ORIGINAL'&&variant!=='PLAYABLE'&&!(variant==='THUMBNAIL'&&media?.compactMediaEnabled))failP2016();
    if(request.headers.range)throw new WorkbenchError('YXX_MEDIA_RANGE_UNSUPPORTED',416);if(!media)failP2016('DISABLED',503);if(reading)throw new WorkbenchError('YXX_MEDIA_BUSY',429);
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),60_000),disconnected=()=>controller.abort();timer.unref();active.add(controller);reading=true;response.once('close',disconnected);
    let complete=()=>{};const settled=new Promise<void>(resolve=>{complete=resolve;});settling.add(settled);
    let lease:Awaited<ReturnType<WorkbenchWebReportMediaPort['readForIntake']>>|null=null;
    let outputSignal:AbortSignal|null=null;const stopOutput=()=>{response.destroy();};
    try{
     const item=await awaitYxxH5MediaRead(controller.signal,()=>query.authorizedIdentity(authContext,kind,id));if(manual){if(item.kind!=='ticket'||item.id!==id||!await hasManualSupplements(pool))failP2016('NOT_FOUND',404);}
     else if(!await awaitYxxH5MediaRead(controller.signal,()=>source(item)))failP2016('NOT_FOUND',404);
     const verify=async()=>{controller.signal.throwIfAborted();await awaitYxxH5MediaRead(controller.signal,()=>verifyRead(authContext,item,Boolean(manual)));controller.signal.throwIfAborted();};
     lease=await media.readForIntake({...(manual?{manualTicketId:id}:{}),intakeId:item.intake_id,ref:uuidP2016(report[3]),variant,verifyCurrentRead:verify,signal:controller.signal});
     outputSignal=lease.signal?AbortSignal.any([controller.signal,lease.signal]):controller.signal;
     outputSignal.addEventListener('abort',stopOutput,{once:true});outputSignal.throwIfAborted();
     await awaitYxxH5MediaRead(outputSignal,verify);
     const asset=decodeWebMedia(lease.asset),expectedMime=variant==='THUMBNAIL'?'image/jpeg':variant==='ORIGINAL'?asset.mime_type:asset.playback_mime_type;
     if(asset.media_ref!==uuidP2016(report[3])||lease.mime_type!==expectedMime||!Number.isSafeInteger(lease.byte_size)||lease.byte_size<1||lease.byte_size>(variant==='THUMBNAIL'?160*1024:20*1024*1024)||variant==='ORIGINAL'&&lease.byte_size!==asset.byte_size)failP2016('ACTION_FAILED',503);
     response.writeHead(200,{'content-type':lease.mime_type,'content-length':String(lease.byte_size),'content-disposition':variant==='ORIGINAL'?'attachment; filename="report-material"':'inline; filename="report-material"','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"sandbox; default-src 'none'"});
     let bytes=0;for await(const chunk of lease.stream){outputSignal.throwIfAborted();await awaitYxxH5MediaRead(outputSignal,verify);bytes+=Buffer.byteLength(chunk);if(bytes>lease.byte_size)throw new WorkbenchError('YXX_MEDIA_INTEGRITY_FAILED',502);if(!response.write(chunk))await once(response,'drain',{signal:outputSignal});}
     if(bytes!==lease.byte_size)throw new WorkbenchError('YXX_MEDIA_INTEGRITY_FAILED',502);response.end();await finished(response,{cleanup:true,signal:outputSignal});return true;
    }catch(error){if(response.headersSent){response.destroy();return true;}throw error;}
    finally{try{outputSignal?.removeEventListener('abort',stopOutput);await lease?.close();}finally{clearTimeout(timer);response.off('close',disconnected);active.delete(controller);reading=false;settling.delete(settled);complete();}}
   }catch(error){return externalError(error);}
  },
  async close(){stopped=true;for(const controller of active)controller.abort();await Promise.allSettled([...settling,...profileReads.values()]);profileReads.clear();},
 });
}
