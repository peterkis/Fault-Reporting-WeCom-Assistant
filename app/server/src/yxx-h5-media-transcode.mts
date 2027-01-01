import {spawn} from 'node:child_process';
import {preparePhoto} from './yxx-h5-visual-image.mjs';
import {compactVideoMemory,videoPosterMemory} from './yxx-h5-video-memory.mjs';
import type {CompactVideo} from './yxx-h5-visual-bridge.mjs';
import {mkdtemp,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import type {H5MediaTranscoder,H5MediaTranscodeResult,H5MediaThumbnailResult} from '../../../contracts/yxx_h5_media_contracts.js';
import {H5_MEDIA_LIMITS,H5MediaError,mediaFail,inspectMedia} from './yxx-h5-media-format.mjs';

export async function h5ImageCompressionAvailable(){
 try{const {default:sharp}=await import('sharp');return typeof sharp==='function'&&typeof sharp.versions.vips==='string'&&typeof sharp.versions.webp==='string';}catch{return false;}
}

/** One explicit executable pair, one child at a time, private bounded temporary files. */
export function createYxxH5MediaFFmpegTranscoder({ffmpegPath,ffprobePath,temporaryRoot,timeoutMs=25_000}:{ffmpegPath:string;ffprobePath:string;temporaryRoot:string;timeoutMs?:number}):H5MediaTranscoder & {compactVideo:CompactVideo} {
 if(!ffmpegPath||!ffprobePath||!temporaryRoot||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>25_000)mediaFail('YXX_MEDIA_TRANSCODER_CONFIG_INVALID',503);
 const ffmpeg=resolve(ffmpegPath),ffprobe=resolve(ffprobePath),root=resolve(temporaryRoot);let active=0,processes=0,temporary_files=0,stopped=false,current:AbortController|null=null;
 let settled:Promise<void>=Promise.resolve(),finish=()=>{};
 async function run(executable:string,args:string[],signal:AbortSignal):Promise<Buffer>{
  signal.throwIfAborted();return new Promise<Buffer>((resolveResult,reject)=>{const child=spawn(executable,args,{stdio:['ignore','pipe','pipe'],windowsHide:true});processes++;const chunks:Buffer[]=[];let bytes=0,failed=false;
   const abort=()=>{failed=true;child.kill();};signal.addEventListener('abort',abort,{once:true});
   child.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>64*1024){failed=true;child.kill();}else chunks.push(Buffer.from(chunk));});
   child.stderr.on('data',()=>{}); // Never expose filenames or untrusted media tags in errors/logs.
   child.once('error',()=>{failed=true;});child.once('close',code=>{processes--;signal.removeEventListener('abort',abort);if(failed||code!==0||signal.aborted)reject(new H5MediaError('YXX_MEDIA_CONVERSION_UNAVAILABLE',503));else resolveResult(Buffer.concat(chunks));});
  });
 }
 return Object.freeze({
  async compactVideo(bytes:Buffer,mime:string,signal:AbortSignal){
   if(stopped)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);
   if(active)mediaFail('YXX_MEDIA_BUSY',429);
   active=1;settled=new Promise<void>(r=>{finish=r;});
   const controller=new AbortController();current=controller;
   const combined=AbortSignal.any([signal,controller.signal]),timer=setTimeout(()=>controller.abort(),timeoutMs);timer.unref();
   try{
    for(const path of [ffmpeg,ffprobe]){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||!['','.exe'].includes(extname(path).toLowerCase()))mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}
    processes++;
    try{return await compactVideoMemory(ffmpeg,ffprobe,bytes,mime,combined);}finally{processes--;}
   }finally{clearTimeout(timer);current=null;active=0;finish();}
  },
  async normalize({bytes,kind,mime_type,signal,maxOutputBytes}:Parameters<H5MediaTranscoder['normalize']>[0]):Promise<H5MediaTranscodeResult>{
   if(stopped)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);if(active)mediaFail('YXX_MEDIA_BUSY',429);if(!bytes.length||bytes.length>H5_MEDIA_LIMITS[kind])mediaFail('YXX_MEDIA_OVERSIZED',413);if(kind!=='VOICE'||!mime_type.startsWith('audio/'))mediaFail('YXX_MEDIA_INPUT_INVALID');
   const maximum=Math.min(H5_MEDIA_LIMITS.VOICE,maxOutputBytes??H5_MEDIA_LIMITS.VOICE);if(!Number.isSafeInteger(maximum)||maximum<1)mediaFail('YXX_MEDIA_INPUT_INVALID');
   active=1;settled=new Promise<void>(r=>{finish=r;});const controller=new AbortController();current=controller;const combined=AbortSignal.any([signal,controller.signal]),timer=setTimeout(()=>controller.abort(),timeoutMs);timer.unref();let directory:string|null=null,result:Buffer|null=null;
   try{for(const path of [ffmpeg,ffprobe]){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||!['','.exe'].includes(extname(path).toLowerCase()))mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}
    const parent=await lstat(root);if(!parent.isDirectory()||parent.isSymbolicLink())mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);directory=await mkdtemp(join(root,'yxx-transcode-'));temporary_files=1;
    const input=join(directory,'input.media'),output=join(directory,'playable.wav');await writeFile(input,bytes,{mode:0o600,flag:'wx'});temporary_files=2;combined.throwIfAborted();
    const containerDuration=inspectMedia(bytes,kind,mime_type);const probe=await run(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-show_entries','format=duration:stream=codec_type,duration,color_transfer','-of','json',input],combined);let value:unknown;try{value=JSON.parse(probe.toString('utf8'));}catch{mediaFail('YXX_MEDIA_FORMAT_INVALID',422);}
    if(!value||typeof value!=='object')mediaFail('YXX_MEDIA_FORMAT_INVALID',422);const data=value as {format?:{duration?:unknown};streams?:{codec_type?:unknown;duration?:unknown;color_transfer?:unknown}[]};
    const probed=[Number(data.format?.duration),...(data.streams??[]).map(s=>Number(s.duration))].filter(n=>Number.isFinite(n)&&n>0),duration=containerDuration!==null?containerDuration/1000:Math.max(...probed),hasAudio=data.streams?.some(s=>s.codec_type==='audio'),hasVideo=data.streams?.some(s=>s.codec_type==='video');
    if(!Number.isFinite(duration)||duration<=0||!hasAudio||hasVideo)mediaFail('YXX_MEDIA_FORMAT_INVALID',422);if(duration*1000>H5_MEDIA_LIMITS.duration)mediaFail('YXX_MEDIA_DURATION_EXCEEDED',422);
    const args=['-nostdin','-v','error','-threads','1','-filter_threads','1','-protocol_whitelist','file,pipe','-i',input,'-map_metadata','-1','-t','60'];
    args.push('-map','0:a:0','-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-fs',String(maximum),'-threads','1',output);
    await run(ffmpeg,args,combined);temporary_files=3;const info=await lstat(output);if(!info.isFile()||info.isSymbolicLink()||info.size<1||info.size>maximum)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);
    const outputProbe=await run(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-show_entries','format=duration','-of','json',output],combined);let outputInfo:unknown;try{outputInfo=JSON.parse(outputProbe.toString('utf8'));}catch{mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}const outputDuration=outputInfo&&typeof outputInfo==='object'?Number((outputInfo as {format?:{duration?:unknown}}).format?.duration):NaN;
    if(!Number.isFinite(outputDuration)||outputDuration<=0||outputDuration>60||outputDuration+0.25<duration)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);
    result=await readFile(output);combined.throwIfAborted();const out=result;result=null;return {bytes:out,mime_type:'audio/wav',duration_ms:Math.ceil(outputDuration*1000)};
   }catch(error){if(error instanceof H5MediaError)throw error;mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}
   finally{result?.fill(0);clearTimeout(timer);controller.abort();if(directory)await rm(directory,{recursive:true,force:true});temporary_files=0;current=null;active=0;finish();}
  },
  async thumbnail({bytes,mime_type,signal,kind='IMAGE'}:Parameters<NonNullable<H5MediaTranscoder['thumbnail']>>[0]):Promise<H5MediaThumbnailResult>{
   if(stopped)mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);
   if(active)mediaFail('YXX_MEDIA_BUSY',429);
   active=1;settled=new Promise<void>(r=>{finish=r;});
   const controller=new AbortController();current=controller;
   const combined=AbortSignal.any([signal,controller.signal]),timer=setTimeout(()=>controller.abort(),timeoutMs);timer.unref();
   try{
    if(kind==='IMAGE'){
     const result=await preparePhoto(bytes,mime_type,combined,true);
     return {bytes:result.bytes,mime_type:'image/jpeg'};
    }
    for(const path of [ffmpeg,ffprobe]){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||!['','.exe'].includes(extname(path).toLowerCase()))mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}
    processes++;
    try{return await videoPosterMemory(ffmpeg,ffprobe,bytes,mime_type,combined);}finally{processes--;}
   }finally{clearTimeout(timer);current=null;active=0;finish();}
  },
  async close(){stopped=true;current?.abort();await settled;},
  ownedResourceState:()=>({active,processes,temporary_files}),
 });
}
