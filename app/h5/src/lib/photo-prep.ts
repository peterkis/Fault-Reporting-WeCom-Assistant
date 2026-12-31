import {resizePhoto} from './photo-resize';

self.onmessage=async(event:MessageEvent<Blob>)=>{
 try{self.postMessage(await resizePhoto(event.data,true));}
 catch{self.postMessage(null);}
};
