import {H5_MEDIA_LIMITS as limits,inspectMedia,mediaFail,H5MediaError} from './yxx-h5-media-format.mjs';

/** The input is a bounded Buffer, never a user path. Strip all EXIF including GPS. */
export async function preparePhoto(bytes:Buffer,mime:string,signal:AbortSignal,preview=false){
 signal.throwIfAborted();
 inspectMedia(bytes,'IMAGE',mime);
 const {default:sharp}=await import('sharp');
 const image=sharp(bytes,{limitInputPixels:16_777_216,failOn:'error',sequentialRead:true});
 const abort=()=>image.destroy();
 signal.addEventListener('abort',abort,{once:true});
 let output:Buffer|undefined;
 try{
  signal.throwIfAborted();
  const meta=await image.metadata();
  if((meta.pages??1)!==1)mediaFail('YXX_MEDIA_ANIMATION_UNSUPPORTED',422);
  const edge=preview?960:2560;
  const scaled=image.autoOrient().resize(edge,edge,{fit:'inside',withoutEnlargement:true}).timeout({seconds:8});
  const text=mime==='image/png'||meta.hasAlpha===true;
  const mime_type=preview?'image/jpeg':'image/webp';
  if(preview){
   for(const quality of [76,62,48,32]){
    signal.throwIfAborted();
    output=await scaled.clone().flatten({background:'#fff'}).jpeg({quality}).toBuffer();
    if(output.length<=limits.thumbnail)break;
    output.fill(0);output=undefined;
   }
  }else{
   output=await scaled.webp({lossless:text,exact:true,quality:90,smartSubsample:true,effort:3}).toBuffer();
   if(output.length>limits.IMAGE&&text){
    output.fill(0);
    output=await scaled.clone().png({compressionLevel:6}).toBuffer();
    if(output.length>limits.IMAGE)mediaFail('YXX_MEDIA_OVERSIZED',413);
    signal.throwIfAborted();inspectMedia(output,'IMAGE','image/png');
    return {bytes:output,mime_type:'image/png'};
   }
  }
  signal.throwIfAborted();
  if(!output||output.length>limits.IMAGE)mediaFail('YXX_MEDIA_OVERSIZED',413);
  inspectMedia(output,'IMAGE',mime_type);
  return {bytes:output,mime_type};
 }catch(error){
  output?.fill(0);signal.throwIfAborted();
  if(error instanceof H5MediaError)throw error;
  mediaFail('YXX_MEDIA_IMAGE_CONVERSION_FAILED',422);
 }finally{signal.removeEventListener('abort',abort);image.destroy();}
}
