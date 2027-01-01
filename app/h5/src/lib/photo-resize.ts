// Decode at most one photo at a time. Apply EXIF exactly once, before computing the box.
export async function resizePhoto(file:Blob,worker:boolean):Promise<Blob>{
 const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
 try{
  const {width,height}=bitmap;
  if(!width||!height||width*height>64_000_000)throw new Error('photoSize');
  const ratio=Math.min(1,2560/Math.max(width,height));
  const supported=['image/jpeg','image/png','image/webp'].includes(file.type);
  if(supported&&ratio===1&&file.size<=1024*1024)return file;
  const w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
  const text=file.type==='image/png'||file.type==='image/webp';
  const type=text?'image/png':'image/jpeg';
  const canvas=worker?new OffscreenCanvas(w,h):document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const context=canvas.getContext('2d');
  if(!context||!('drawImage'in context))throw new Error('photoUnavailable');
  context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';
  context.drawImage(bitmap,0,0,w,h);
  const encode=(quality:number)=>'convertToBlob'in canvas?
    canvas.convertToBlob({type,quality}):new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('photoUnavailable')),type,quality));
  let result=await encode(0.86);
  if(!text&&result.size>2*1024*1024)result=await encode(0.8);
  canvas.width=1;canvas.height=1;
  if(!result.size)throw new Error('photoUnavailable');
  // Lossless WebP/PNG may already be smaller than a re-encoded screenshot.
  return supported&&file.size<=result.size&&width*height<=16_777_216&&Math.max(width,height)<=8192?file:result;
 }finally{bitmap.close();}
}
