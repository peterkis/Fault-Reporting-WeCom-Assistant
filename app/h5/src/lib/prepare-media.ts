import {resizePhoto} from './photo-resize';

function run(file:File,video:boolean,signal:AbortSignal):Promise<Blob|null>{
 return new Promise((resolve,reject)=>{
  signal.throwIfAborted();
  const worker=video?new Worker(new URL('./video-prep.ts',import.meta.url),{type:'module'}):
    new Worker(new URL('./photo-prep.ts',import.meta.url),{type:'module'});
  const done=(blob:Blob|null)=>{
   clearTimeout(timer);signal.removeEventListener('abort',cancel);worker.terminate();
   if(signal.aborted)reject(signal.reason);else resolve(blob);
  };
  const cancel=()=>done(null);
  const timer=setTimeout(cancel,video?30_000:10_000);
  signal.addEventListener('abort',cancel,{once:true});
  worker.onmessage=(event:MessageEvent<unknown>)=>done(event.data instanceof Blob?event.data:null);
  worker.onerror=()=>done(null);
  try{worker.postMessage(file);}catch{done(null);}
 });
}

export async function prepareFile(file:File,video:boolean,signal:AbortSignal):Promise<Blob>{
 if(video&&file.size<=10*1024*1024)return file;
 if(video&&(typeof VideoEncoder==='undefined'||typeof VideoDecoder==='undefined'))return file;
 if(!video&&file.size<128*1024)return file;
 if(typeof Worker!=='undefined'&&(video||typeof OffscreenCanvas!=='undefined')){
  const result=await run(file,video,signal).catch(()=>null);
  signal.throwIfAborted();
  if(result&&result.size>0&&(!video||result.size<file.size))return result;
 }
 if(!video&&typeof createImageBitmap==='function'){
  const result=await resizePhoto(file,false).catch(()=>null);
  signal.throwIfAborted();
  if(result)return result;
 }
 // Only server-admissible inputs may fall back. The caller checks the final
 // per-kind and total budgets before any reservation or upload.
 return file;
}
