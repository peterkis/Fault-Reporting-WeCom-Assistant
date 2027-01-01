import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createConnection,createServer,type Socket} from 'node:net';
import {H5MediaError,H5_MEDIA_LIMITS as limits,mediaFail,inspectMedia} from './yxx-h5-media-format.mjs';
import type {H5MediaTranscodeResult} from '../../../contracts/yxx_h5_media_contracts.js';

export type CompactVideo=(input:Buffer,mime:string,signal:AbortSignal)=>Promise<H5MediaTranscodeResult>;
const types=['video/mp4','video/quicktime','video/webm'];
const codes=['YXX_MEDIA_CONVERSION_UNAVAILABLE','YXX_MEDIA_FORMAT_INVALID','YXX_MEDIA_DURATION_EXCEEDED','YXX_MEDIA_BUSY','YXX_MEDIA_HDR_CONVERSION_UNAVAILABLE','YXX_MEDIA_OVERSIZED'];
function failure(){return new H5MediaError('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}

// Exactly one exchange per connection. No HTTP listener, user-supplied path,
// message deserialization, retry or raw bytes in the job table.
function read(socket:Socket,size:number):Promise<Buffer>{
 return new Promise((resolve,reject)=>{
  const data=Buffer.alloc(size);
  let offset=0;
  function cleanup(){socket.off('readable',drain);socket.off('close',stop);socket.off('end',stop);}
  function stop(){cleanup();data.fill(0);reject(failure());}
  function drain(){
   while(offset<size&&socket.readableLength){
    const part:Buffer|null=socket.read(Math.min(size-offset,socket.readableLength));
    if(!part)break;
    offset+=part.copy(data,offset);part.fill(0);
   }
   if(offset===size){cleanup();resolve(data);}
   else if(socket.destroyed||socket.readableEnded)stop();
  }
  socket.on('readable',drain);socket.once('close',stop);socket.once('end',stop);drain();
 });
}

/** Only a paired APP/WORKER on the same host may exchange an in-memory input.
 * Each peer proves possession before either side processes any media. */
export function visualBridge(key:Uint8Array,root:string,processVideo?:CompactVideo){
 const secret=createHmac('sha256',key).update('h5-video-ipc-v1\0'+root).digest();
 const mac=(domain:string,challenge:Buffer)=>createHmac('sha256',secret).update(domain).update(challenge).digest();
 const id=mac('address',Buffer.alloc(0)).toString('hex').slice(0,36);
 const path=process.platform==='win32'?'\\\\.\\pipe\\yxx-video-'+id:'\0yxx-video-'+id;
 const sockets=new Set<Socket>();
 const jobs=new Set<Promise<void>>();
 let busy=false,closed=false,starting:Promise<void>|undefined;
 function watch(socket:Socket){
  sockets.add(socket);
  socket.setTimeout(35_000,()=>socket.destroy());
  socket.on('error',()=>socket.destroy());
  socket.once('close',()=>sockets.delete(socket));
 }
 async function serve(socket:Socket){
  const control=new AbortController();
  socket.once('close',()=>control.abort());
  let input:Buffer|undefined,output:Buffer|undefined,admitted=false;
  try{
   const client=await read(socket,32),nonce=randomBytes(32);
   socket.write(Buffer.concat([nonce,mac('worker',client)]));
   const header=await read(socket,37);
   if(!timingSafeEqual(header.subarray(0,32),mac('app',nonce)))throw failure();
   const size=header.readUInt32BE(33),mime=types[header.readUInt8(32)];
   if(!mime||!size||size>limits.VIDEO||!processVideo||closed)throw failure();
   if(busy)mediaFail('YXX_MEDIA_BUSY',429);
   busy=true;admitted=true;
   socket.write(Buffer.from([0]));
   input=await read(socket,size);
   const converted=await processVideo(input,mime,control.signal);
   output=converted.bytes;
   control.signal.throwIfAborted();
   const reply=Buffer.alloc(9);
   reply.writeUInt32BE(converted.duration_ms,1);reply.writeUInt32BE(output.length,5);
   socket.write(reply);
   await new Promise<void>(done=>{socket.once('close',done);socket.end(converted.bytes,done);});
  }catch(error){
   const code=error instanceof H5MediaError?codes.indexOf(error.code):-1;
   if(!socket.destroyed&&!socket.writableEnded)socket.end(Buffer.from([Math.max(0,code)+1]));
  }finally{
   input?.fill(0);output?.fill(0);if(admitted)busy=false;
  }
 }
 const server=processVideo?createServer(socket=>{
  if(sockets.size>=2||closed){socket.destroy();return;}
  watch(socket);
  const task=serve(socket);jobs.add(task);void task.finally(()=>jobs.delete(task));
 }):null;
 function start(){
  if(!server||closed)return Promise.reject(failure());
  return starting??=new Promise<void>((resolve,reject)=>{
   server.once('error',()=>{starting=undefined;reject(failure());});
   server.listen({path,exclusive:true},()=>{server.unref();resolve();});
  });
 }
 const processInput:CompactVideo=async(bytes,mime,signal)=>{
  signal.throwIfAborted();
  if(closed||server||!types.includes(mime))throw failure();
  const socket=createConnection({path});watch(socket);
  const abort=()=>socket.destroy();
  signal.addEventListener('abort',abort,{once:true});
  async function status(){
   const code=(await read(socket,1)).readUInt8(0);
   if(code)mediaFail(codes[code-1]??'YXX_MEDIA_CONVERSION_UNAVAILABLE',code===4?429:code===1?503:422);
  }
  try{
   const nonce=randomBytes(32);
   socket.write(nonce);
   const ack=await read(socket,64);
   if(!timingSafeEqual(ack.subarray(32),mac('worker',nonce)))throw failure();
   const header=Buffer.alloc(37);
   mac('app',ack.subarray(0,32)).copy(header);
   header[32]=types.indexOf(mime);header.writeUInt32BE(bytes.length,33);
   socket.write(header);await status();
   socket.write(bytes);await status();
   const meta=await read(socket,8),duration_ms=meta.readUInt32BE(0),size=meta.readUInt32BE(4);
   if(!size||size>limits.VIDEO||size+bytes.length+limits.chunk>limits.visualIngress||!duration_ms||duration_ms>limits.videoDuration)throw failure();
   const output=await read(socket,size);
   try{signal.throwIfAborted();inspectMedia(output,'VIDEO','video/mp4');return {bytes:output,duration_ms,mime_type:'video/mp4'};}
   catch(err){output.fill(0);throw err;}
  }catch(error){signal.throwIfAborted();if(error instanceof H5MediaError)throw error;throw failure();}
  finally{signal.removeEventListener('abort',abort);socket.destroy();}
 };
 return {processInput,start,isBusy:()=>busy,async close(){
  closed=true;
  for(const s of sockets)s.destroy();
  if(starting)await starting.catch(()=>undefined);
  if(server?.listening)await new Promise<void>(r=>server.close(()=>r()));
  await Promise.allSettled(jobs);secret.fill(0);
 }};
}
