import {spawn} from 'node:child_process';
import {H5MediaError,H5_MEDIA_LIMITS as limits,inspectMedia,mediaFail} from './yxx-h5-media-format.mjs';

function invalid():never{return mediaFail('YXX_MEDIA_FORMAT_INVALID',422);}
function unavailable():never{return mediaFail('YXX_MEDIA_CONVERSION_UNAVAILABLE',503);}

// A non-seekable stdin cannot go back to mdat after reading a trailing moov.
// Move just this box to the front, fixing only the ISO BMFF sample offsets.
// Input is owned by this operation. Do not copy the (potentially 20 MiB) mdat.
function frontLoad(input:Buffer):readonly Buffer[]{
 type Box={at:number;end:number;type:string;data:number};
 function boxes(start:number,end:number){
  const result:Box[]=[];
  for(let at=start;at<end;){
   if(end-at<8||result.length>=4096)invalid();
   const n=input.readUInt32BE(at);
   if(n===1&&end-at<16)invalid();
   const size=n===1?Number(input.readBigUInt64BE(at+8)):n||end-at;
   const data=at+(n===1?16:8);
   if(at+size<data||at+size>end)invalid();
   result.push({at,data,end:at+size,type:input.toString('ascii',at+4,at+8)});
   at+=size;
  }
  return result;
 }
 const top=boxes(0,input.length);
 const movie=top.find(b=>b.type==='moov')??invalid(),media=top.find(b=>b.type==='mdat')??invalid();
 if(!movie||!media||top.filter(b=>b.type==='moov').length!==1)invalid();
 if(movie.at<media.at)return [input];
 if(top.some(b=>b.type==='moof')||input.readUInt32BE(movie.at)===0)invalid();
 const delta=movie.end-movie.at;
 if(delta>1024*1024)invalid();
 const header=Buffer.from(input.subarray(movie.at,movie.end));
 function patch(parent:Box,level:number){
  for(const box of boxes(parent.data,parent.end)){
   if(level<4){if(box.type===['trak','mdia','minf','stbl'][level])patch(box,level+1);continue;}
   if(box.type!=='stco'&&box.type!=='co64')continue;
   const step=box.type==='stco'?4:8;
   if(box.end-box.data<8)invalid();
   const count=input.readUInt32BE(box.data+4);
   if(box.data+8+count*step!==box.end)invalid();
   for(let p=box.data+8;p<box.end;p+=step){
    const old=step===4?input.readUInt32BE(p):Number(input.readBigUInt64BE(p));
    if(old<media.data||old>=input.length||old>=movie.at&&old<movie.end)invalid();
    if(old<movie.at){
     if(step===4)header.writeUInt32BE(old+delta,p-movie.at);else header.writeBigUInt64BE(BigInt(old+delta),p-movie.at);
    }
   }
  }
 }
 patch(movie,0);
 return [input.subarray(0,media.at),header,input.subarray(media.at,movie.at),input.subarray(movie.end)];
}

function pipe(program:string,args:string[],parts:readonly Buffer[],maximum:number,signal:AbortSignal,oneFrame=false):Promise<Buffer>{
 signal.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const child=spawn(program,args,{stdio:['pipe','pipe','ignore'],windowsHide:true});
  const target=Buffer.alloc(maximum);
  let length=0,failed=false;
  function abort(){failed=true;child.kill();}
  signal.addEventListener('abort',abort,{once:true});
  child.once('error',abort);
  // On Windows FFmpeg can close stdin with EOF as soon as its one frame
  // has been decoded. Require a successful exit and a valid bounded JPEG.
  child.stdin.on('error',(error:NodeJS.ErrnoException)=>{
   if(error.code!=='EPIPE'&&!(oneFrame&&error.code==='EOF'))abort();
  });
  child.stdout.on('error',abort);
  child.stdout.on('data',(chunk:Buffer)=>{
   if(length+chunk.length>maximum)abort();
   else length+=chunk.copy(target,length);
   chunk.fill(0);
  });
  child.once('close',code=>{
   signal.removeEventListener('abort',abort);
   if(failed||code!==0||!length||signal.aborted){
    target.fill(0);reject(new H5MediaError('YXX_MEDIA_CONVERSION_UNAVAILABLE',503));
   }else resolve(target.subarray(0,length));
  });
  for(const part of parts)if(part.length)child.stdin.write(part);
  child.stdin.end();
 });
}
type Track={index:number;codec_type:string;codec_name:string;duration?:string;avg_frame_rate?:string;
 width?:number;height?:number;pix_fmt?:string;color_transfer?:string;side_data_list?:{rotation?:number}[]};
type Packet={stream_index:number;pts_time:string;duration_time?:string};
type Info={format?:{duration?:string};streams?:Track[];packets?:Packet[]};
async function probe(program:string,parts:readonly Buffer[],format:string,signal:AbortSignal,poster=false){
 const bytes=await pipe(program,['-v','error','-protocol_whitelist','pipe','-threads','1','-f',format,'-show_entries',
 'format=duration:stream=index,codec_type,codec_name,width,height,pix_fmt,color_transfer,duration,avg_frame_rate:stream_side_data=rotation:packet=stream_index,pts_time,duration_time',
 '-of','json=compact=1','pipe:0'],parts,1024*1024,signal);
 let data:Info;
 try{data=JSON.parse(bytes.toString('utf8')) as Info;}catch{return invalid();}finally{bytes.fill(0);}
 const streams=data.streams??[],packets=data.packets??[];
 const video=streams.find(s=>s.codec_type==='video'),audio=streams.find(s=>s.codec_type==='audio');
 if(!video||streams.filter(s=>s.codec_type==='video').length!==1||streams.filter(s=>s.codec_type==='audio').length>1)invalid();
 const w=video.width??0,h=video.height??0;
 if(!w||!h||w*h>16_777_216||w>8192||h>8192)invalid();
 if(['smpte2084','arib-std-b67'].includes(video.color_transfer??''))mediaFail('YXX_MEDIA_HDR_CONVERSION_UNAVAILABLE',422);
 const [n,d]=(video.avg_frame_rate??'').split('/').map(Number);
 const fps=(n??0)/(d??0);
 let duration=Number(data.format?.duration)||0,videoSpan=0,frameCount=0,fast=false;
 for(const stream of [video,audio]){
  if(!stream)continue;
  const samples=packets.filter(p=>p.stream_index===stream.index).sort((a,b)=>Number(a.pts_time)-Number(b.pts_time));
  if(!samples.length)invalid();
  let end=0,previous=-Infinity;
  for(const sample of samples){
   const pts=Number(sample.pts_time),length=Number(sample.duration_time??0);
   if(!Number.isFinite(pts)||!Number.isFinite(length)||length<0)invalid();
   if(stream===video&&pts-previous<1/limits.videoFps-0.000002)fast=true;
   previous=pts;end=Math.max(end,pts+length);
  }
  // Negative AAC priming packets are not presented at the start of a clip.
  const span=end-Math.max(0,Number(samples[0]?.pts_time));
  const trackDuration=Number(stream.duration)||0;
  // AAC packets often extend one codec frame beyond the MP4 edit list.
  // Respect that edit only for padding, never for a longer declared timeline.
  const padded=stream===audio&&stream.codec_name==='aac'&&trackDuration>0&&span-trackDuration<=0.025;
  duration=Math.max(duration,padded?trackDuration:span,trackDuration);
  if(stream===video){frameCount=samples.length;videoSpan=span;}
 }
 if(!Number.isFinite(duration)||duration<=0||!videoSpan||!Number.isFinite(fps)||fps<=0||fps>240)invalid();
 if(duration*1000>(poster?limits.duration:limits.videoDuration)+0.001)mediaFail('YXX_MEDIA_DURATION_EXCEEDED',422);
 return {video,audio,w,h,fps,duration,videoSpan,frameCount,fast:fast||fps>limits.videoFps+0.001};
}

export async function compactVideoMemory(ffmpeg:string,ffprobe:string,input:Buffer,mime:string,signal:AbortSignal){
 inspectMedia(input,'VIDEO',mime);
 const webm=mime==='video/webm',format=webm?'matroska':'mov',parts=webm?[input]:frontLoad(input);
 try{
 const source=await probe(ffprobe,parts,format,signal);
 const {w,h,video,audio,fast,duration}=source;
 const maximum=Math.min(limits.VIDEO,limits.visualIngress-input.length-limits.chunk);
 const rotation=video.side_data_list?.find(s=>s.rotation)?.rotation??0;
 const quarterTurn=Math.abs(rotation)%180===90;
 const within=Math.max(w,h)<=1920&&Math.min(w,h)<=1080;
 const copy=within&&!rotation&&!fast&&video.codec_name==='h264'&&video.pix_fmt==='yuv420p'&&
  input.length<=Math.min(maximum-128*1024,Math.max(512*1024,duration*750_000));
 const filters:string[]=[];
 if(!within)filters.push('scale=w='+ (w>=h&&!quarterTurn||w<h&&quarterTurn?'1920:h=1080':'1080:h=1920')+':force_original_aspect_ratio=decrease:force_divisible_by=2');
 else filters.push('pad=ceil(iw/2)*2:ceil(ih/2)*2');
 if(fast)filters.push('fps=30');
 const args=['-nostdin','-loglevel','error','-xerror','-threads','1','-filter_threads','1','-protocol_whitelist','pipe',
  '-f',format,'-i','pipe:0','-map','0:v:0','-map','0:a:0?','-map_metadata','-1','-map_chapters','-1'];
 if(copy)args.push('-c:v','copy');
 else args.push('-vf',filters.join(','),'-c:v','libx264','-threads','1','-preset','veryfast','-pix_fmt','yuv420p',
  '-bf','0','-crf','21','-maxrate','4500k','-bufsize','6000k','-g','60','-fps_mode','passthrough');
 if(audio?.codec_name==='aac')args.push('-c:a','copy');
 else if(audio)args.push('-c:a','aac','-b:a','96k','-ac','2');
 if(audio)args.push('-bsf:a','noise=drop=lt(pts\\,0)+gt((pts+duration)*tb\\,15)');
 args.push('-avoid_negative_ts','disabled','-use_editlist','1','-movflags','+frag_keyframe+delay_moov+default_base_moof','-f','mp4','pipe:1');
 const output=await pipe(ffmpeg,args,parts,maximum,signal);
 try{
  inspectMedia(output,'VIDEO','video/mp4');
  const result=await probe(ffprobe,[output],'mov',signal);
  if(result.fast||result.video.codec_name!=='h264'||Math.max(result.w,result.h)>1920||Math.min(result.w,result.h)>1080||
    Boolean(result.audio)!==Boolean(audio)||result.audio&&result.audio.codec_name!=='aac'||
    result.videoSpan+0.05<source.videoSpan||result.duration+0.05<duration||!fast&&result.frameCount!==source.frameCount)unavailable();
  return {bytes:output,mime_type:'video/mp4',duration_ms:Math.round(result.duration*1000)};
 }catch(error){output.fill(0);throw error;}
 }finally{if(parts.length>1)parts[1]?.fill(0);}
}

// Use the same bounded stdin/stdout path for posters. The frame source is
// the saved master. No temporary cleartext file (including for legacy media).
export async function videoPosterMemory(ffmpeg:string,ffprobe:string,input:Buffer,mime:string,signal:AbortSignal){
 inspectMedia(input,'VIDEO',mime);
 const webm=mime==='video/webm',format=webm?'matroska':'mov',parts=webm?[input]:frontLoad(input);
 try{
  const track=await probe(ffprobe,parts,format,signal,true);
  for(const quality of [8,16,24,31]){
   const result=await pipe(ffmpeg,['-nostdin','-v','error','-threads','1','-filter_threads','1','-protocol_whitelist','pipe','-f',format,'-i','pipe:0',
     '-ss',String(Math.min(1,track.videoSpan/2)),'-map','0:v:0','-map_metadata','-1','-map_chapters','-1',
     '-vf',"scale=w='min(960,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease",'-frames:v','1','-an','-c:v','mjpeg',
     '-pix_fmt','yuvj444p','-q:v',String(quality),'-threads','1','-f','image2pipe','pipe:1'],parts,3*1024*1024,signal,true);
   if(result.length<=limits.thumbnail){
    try{inspectMedia(result,'IMAGE','image/jpeg');return {bytes:result,mime_type:'image/jpeg' as const};}
    catch(error){result.fill(0);throw error;}
   }
   result.fill(0);
  }
  return unavailable();
 }finally{if(parts.length>1)parts[1]?.fill(0);}
}
