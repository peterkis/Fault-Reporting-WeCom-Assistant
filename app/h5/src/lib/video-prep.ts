import {Input,BlobSource,MP4,QTFF,WEBM,Output,Mp4OutputFormat,BufferTarget,Conversion,canEncodeVideo} from 'mediabunny';

// This worker and the codec toolkit are fetched only for a large selected clip.
async function shrink(file:Blob){
 const input=new Input({source:new BlobSource(file),formats:[MP4,QTFF,WEBM]});
 try{
  const track=await input.getPrimaryVideoTrack(),audio=await input.getPrimaryAudioTrack();
  if(!track||!await track.canDecode()||await track.hasHighDynamicRange())return null;
  const width=await track.getDisplayWidth(),height=await track.getDisplayHeight();
  if(!width||!height||width*height>16_777_216)return null;
  const scale=Math.min(1,1920/Math.max(width,height),1080/Math.min(width,height));
  const outWidth=2*Math.floor(width*scale/2),outHeight=2*Math.floor(height*scale/2);
  const target={width:outWidth,height:outHeight,bitrate:4_500_000};
  if(!await canEncodeVideo('avc',target))return null;
  const stats=await track.computePacketStats(120);
  const output=new Output({format:new Mp4OutputFormat({fastStart:'in-memory'}),target:new BufferTarget()});
  const conversion=await Conversion.init({input,output,tracks:'primary',tags:{},showWarnings:false,
   video:{codec:'avc',...target,forceTranscode:true,fit:'contain',
    ...(stats.averagePacketRate>30?{frameRate:30}:{})},audio:{codec:'aac'}});
  if(!conversion.isValid||conversion.discardedTracks.length)return null;
  await conversion.execute();
  if(!output.target.buffer||output.target.buffer.byteLength>20*1024*1024)return null;
  const result=new Blob([output.target.buffer],{type:'video/mp4'});
  const check=new Input({source:new BlobSource(result),formats:[MP4]});
  try{
   if(!await check.getPrimaryVideoTrack()||audio&&!await check.getPrimaryAudioTrack())return null;
  }finally{check.dispose();}
  return result;
 }finally{input.dispose();}
}
self.onmessage=async(event:MessageEvent<Blob>)=>{
 try{self.postMessage(await shrink(event.data));}
 catch{self.postMessage(null);}
};
