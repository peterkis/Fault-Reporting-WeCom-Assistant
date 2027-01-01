import {once} from 'node:events';
import {finished} from 'node:stream/promises';
import type {WorkbenchHttpOptions,WorkbenchHttpAuthContext} from './p2-006-workbench-http.mjs';
import type {H5MediaLease,H5MediaVariant} from '../../../contracts/yxx_h5_media_contracts.js';
import type {YxxH5Media} from './yxx-h5-media.mjs';
import {H5MediaError,H5_MEDIA_LIMITS,mediaUuid} from './yxx-h5-media-format.mjs';
import {parseYxxH5ByteRange} from './yxx-h5-http.mjs';
import {isNonProxyInstance,isTransientStorageFailure} from './platform/transient-storage-failure.mjs';
import {WorkbenchError} from './p2-006-workbench-query.mjs';

type Context=Parameters<NonNullable<WorkbenchHttpOptions['authenticatedHandler']>>[0];
const HEADERS={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"sandbox; default-src 'none'"};
export type ScopedMediaPort=Pick<YxxH5Media,'describeForIntake'|'readForIntake'>;
type Authorize=(auth:WorkbenchHttpAuthContext,kind:string,id:string,manual:boolean,signal:AbortSignal)=>
 Promise<{intakeId:string;verifyCurrentRead:()=>Promise<void>}>;

/** ADR-0075. The route supplies an item, never an authorized intake. Resolve
 * the latter afresh, even for HEAD and retries of previously granted ranges. */
export function createWorkbenchMediaHttp({media,authorize}:{media:ScopedMediaPort|null;authorize:Authorize}){
 let stopped=false;
 const active=new Map<AbortController,Promise<void>>();
 return Object.freeze({
  async handler({request,response,url,authContext,json}:Context){
   const match=/^\/api\/workbench\/items\/(ticket|review|intake)\/([a-f0-9-]{36})\/(web-report|manual-supplements)\/media\/([a-f0-9-]{36})$/u.exec(url.pathname);
   if(!match)return false;
   if(stopped){json(response,503,{error:{code:'YXX_MEDIA_STORAGE_UNAVAILABLE',retryable:true}});return true;}
   if(active.size>=H5_MEDIA_LIMITS.readLeases+H5_MEDIA_LIMITS.waiting){json(response,429,{error:{code:'YXX_MEDIA_BUSY',retryable:true}});return true;}
   const controller=new AbortController(),{signal}=controller;
   let done=()=>{};
   active.set(controller,new Promise<void>(resolve=>{done=resolve;}));
   const timer=setTimeout(()=>controller.abort(),H5_MEDIA_LIMITS.deadline);timer.unref();
   const disconnected=()=>controller.abort(),stopOutput=()=>{if(response.headersSent)response.destroy();};
   response.once('close',disconnected);signal.addEventListener('abort',stopOutput,{once:true});
   let lease:H5MediaLease|undefined;
   try{
    if(!['GET','HEAD'].includes(request.method??'')||request.headers['transfer-encoding']||request.headers['content-length']&&request.headers['content-length']!=='0')throw new H5MediaError('YXX_MEDIA_INPUT_INVALID',400);
    if(request.headers['sec-fetch-site']==='cross-site'||request.headers.origin&&request.headers.origin!==url.origin)throw new H5MediaError('YXX_MEDIA_FORBIDDEN',403);
    const variant=url.searchParams.get('variant')??'PLAYABLE';
    if([...url.searchParams.keys()].some(key=>key!=='variant')||url.searchParams.getAll('variant').length>1||
      variant!=='ORIGINAL'&&variant!=='PLAYABLE'&&variant!=='THUMBNAIL')throw new H5MediaError('YXX_MEDIA_INPUT_INVALID',400);
    const id=mediaUuid(match[2]),ref=mediaUuid(match[4]),manual=match[3]==='manual-supplements';
    if(manual&&match[1]!=='ticket')throw new H5MediaError('YXX_MEDIA_NOT_FOUND',404);
    const access=await authorize(authContext,match[1]??'',id,manual,signal);
    signal.throwIfAborted();
    if(!media)throw new H5MediaError('YXX_MEDIA_STORAGE_UNAVAILABLE',503);
    const args={...access,...(manual?{manualTicketId:id}:{}),ref,variant:variant as H5MediaVariant,signal};
    const headers={...HEADERS,'accept-ranges':'bytes','content-disposition':variant==='ORIGINAL'?'attachment; filename="report-material"':'inline; filename="report-material"'};
    const head=request.method==='HEAD';
    const hasRange=typeof request.headers.range==='string'&&request.headers['if-range']===undefined;
    const description=head||hasRange?await media.describeForIntake(args):null;
    const range=description&&hasRange?parseYxxH5ByteRange(request.headers.range??null,description.byte_size):null;
    if(range==='UNSATISFIABLE'&&description){
     await access.verifyCurrentRead();signal.throwIfAborted();
     response.setHeader('content-range','bytes */'+description.byte_size);
     throw new H5MediaError('YXX_MEDIA_RANGE_NOT_SATISFIABLE',416);
    }
    if(head&&description){
     await access.verifyCurrentRead();signal.throwIfAborted();
     response.writeHead(200,{...headers,'content-type':description.mime_type,'content-length':String(description.byte_size)});
     response.end();return true;
    }
    const slice=range&&typeof range!=='string'?range:undefined;
    lease=await media.readForIntake({...args,...(slice?{range:slice}:{})});
    if(lease.asset.media_ref!==ref||lease.byte_size<1||lease.total_byte_size>(variant==='THUMBNAIL'?H5_MEDIA_LIMITS.thumbnail:H5_MEDIA_LIMITS.VIDEO)||
     variant==='THUMBNAIL'&&lease.mime_type!=='image/jpeg'||description&&(description.byte_size!==lease.total_byte_size||description.mime_type!==lease.mime_type))throw new H5MediaError('YXX_MEDIA_INTEGRITY_FAILED',422);
    const stream=lease.stream,output=AbortSignal.any([signal,lease.signal]);
    let sent=0;
    // The first pull repeats the binding, membership, retention and session
    // checks after the disk wait. Do not expose even the length before that.
    for await(const chunk of stream){
     output.throwIfAborted();
     if(!sent)response.writeHead(slice?206:200,{...headers,'content-type':lease.mime_type,'content-length':String(lease.byte_size),
      ...(slice?{'content-range':'bytes '+slice.start+'-'+slice.end+'/'+lease.total_byte_size}:{})});
     sent+=Buffer.byteLength(chunk);
     if(sent>lease.byte_size)throw new H5MediaError('YXX_MEDIA_INTEGRITY_FAILED',422);
     if(!response.write(chunk))await once(response,'drain',{signal:output});
    }
    if(sent!==lease.byte_size)throw new H5MediaError('YXX_MEDIA_INTEGRITY_FAILED',422);
    response.end();await finished(response,{cleanup:true,signal});return true;
   }catch(error){
    if(response.headersSent){response.destroy();return true;}
    if(signal.aborted){json(response,504,{error:{code:'YXX_MEDIA_TIMEOUT',retryable:true}});return true;}
    if(isNonProxyInstance(error,H5MediaError)||isNonProxyInstance(error,WorkbenchError))throw error;
    if(isNonProxyInstance(error,Error)&&'status' in error&&typeof error.status==='number'&&'code' in error&&typeof error.code==='string'&&/^P2_016_[A-Z_]{1,80}$/u.test(error.code))throw new WorkbenchError(error.code,error.status);
    if(isTransientStorageFailure(error))throw error;
    throw new WorkbenchError('YXX_MEDIA_STORAGE_UNAVAILABLE',503);
   }finally{
    try{await lease?.close();}
    finally{clearTimeout(timer);response.off('close',disconnected);signal.removeEventListener('abort',stopOutput);active.delete(controller);done();}
   }
  },
  async close(){stopped=true;for(const controller of active.keys())controller.abort();await Promise.allSettled([...active.values()]);},
 });
}
