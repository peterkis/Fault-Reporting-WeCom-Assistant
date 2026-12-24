import {createHash,createPublicKey,randomUUID,verify} from 'node:crypto';
import {closeSync,createReadStream,createWriteStream,fstatSync,lstatSync,openSync,readSync} from 'node:fs';
import {lstat,mkdir,readdir,rename,rm} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';

const channel='yixiaoxiu-windows-x64-test-v1';
const versionPattern=/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/u;
const maxManifest=8192;
export const interval=4*60*60*1000;
export type UpdateStatus={phase:'idle'|'checking'|'current'|'downloading'|'ready'|'verifying'|'failed';label:string;version?:string};
export type Release=Readonly<{version:string;bytes:number;sha256:string}>;
export type VerifiedInstall=(()=>string)&{release:Release};
type Request=(url:string,signal:AbortSignal)=>Promise<Response>;
interface Options{origin:string;current:string;key:string;cache:string;request:Request;notify:(state:UpdateStatus)=>void}

function fields(raw:string,keys:string[]):Record<string,unknown>{
  const data:unknown=JSON.parse(raw);
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).length!==keys.length||!keys.every(k=>Object.hasOwn(data,k)))throw Error('INVALID');
  return data as Record<string,unknown>;
}
function decode(text:unknown){
  if(typeof text!=='string'||!text||Buffer.from(text,'base64').toString('base64')!==text)throw Error('BASE64');
  return Buffer.from(text,'base64');
}
export function updateKey(value:unknown){
  const key=createPublicKey({key:decode(value),format:'der',type:'spki'});
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error('UPDATE_KEY');
  return key;
}
export function releaseInfo(raw:string,key:string,origin:string):Release{
  const envelope=fields(raw,['payload','signature']);
  const bytes=decode(envelope.payload);
  if(!verify('sha256',bytes,{key:updateKey(key),dsaEncoding:'ieee-p1363'},decode(envelope.signature)))throw Error('SIGNATURE');
  const r=fields(bytes.toString(),['channel','origin','version','bytes','sha256']);
  if(r.channel!==channel||r.origin!==origin||typeof r.version!=='string'||!versionPattern.test(r.version)||
    typeof r.bytes!=='number'||!Number.isSafeInteger(r.bytes)||r.bytes<=0||r.bytes>256*1024*1024||
    typeof r.sha256!=='string'||!/^[0-9a-f]{64}$/u.test(r.sha256))throw Error('RELEASE');
  return {version:r.version,bytes:r.bytes,sha256:r.sha256};
}
export function newer(next:string,current:string){
  if(!versionPattern.test(next)||!versionPattern.test(current))return false;
  const parts=current.split('.').map(Number);
  for(const [index,n] of next.split('.').map(Number).entries()){
    if(n!==parts[index])return n>Number(parts[index]);
  }
  return false;
}
const filename=(version:string)=>'Yixiaoxiu-Workbench-'+version+'-x64-Setup.exe';
async function valid(file:string,r:Release){
  try{
    const stat=await lstat(file);
    if(!stat.isFile()||stat.size!==r.bytes)return false;
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(file))hash.update(chunk as Buffer);
    return hash.digest('hex')===r.sha256;
  }catch{return false;}
}

// Only the trusted main process owns the feed, destination and installer arguments.
export function createUpdates(o:Options){
  const base=o.origin+'/desktop-updates/';
  let busy=false,ready:Release|undefined,stopped=false;
  const stop=new AbortController();
  const tell=(state:UpdateStatus)=>{if(!stopped)o.notify(state);};
  async function* read(name:string,max:number,timeout:number){
    const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(timeout)]);
    const response=await o.request(base+name,signal);
    if(response.status!==200||response.redirected||!response.body||Number(response.headers.get('content-length'))>max){
      await response.body?.cancel();throw Error('HTTP');
    }
    const reader=response.body.getReader();
    let size=0;
    try{
      for(;;){
        const {value,done}=await reader.read();
        if(done)return;
        if((size+=value.length)>max)throw Error('LIMIT');
        yield value;
      }
    }finally{await reader.cancel().catch(()=>{});}
  }
  async function latest(){
    const chunks:Uint8Array[]=[];
    for await(const chunk of read('latest.json',maxManifest,15000))chunks.push(chunk);
    return releaseInfo(Buffer.concat(chunks).toString(),o.key,o.origin);
  }
  async function check(){
    if(busy||stopped)return;
    busy=true;
    let stage='检查更新失败';
    try{
      if(!ready)tell({phase:'checking',label:'正在检查更新…'});
      const release=await latest();
      const {version,bytes}=release;
      ready=undefined;
      await mkdir(o.cache,{recursive:true});
      if(!(await lstat(o.cache)).isDirectory())throw Error('CACHE');
      const name=filename(version),file=path.join(o.cache,name);
      for(const entry of await readdir(o.cache)){
        if(/^Yixiaoxiu-Workbench-\d+\.\d+\.\d+-x64-Setup\.exe(?:\.[a-f0-9-]{36}\.part)?$/u.test(entry)
          &&(entry!==name||!newer(version,o.current)))await rm(path.join(o.cache,entry),{force:true}).catch(()=>{});
      }
      if(!newer(version,o.current)){tell({phase:'current',label:'已是最新版本'});return;}
      if(!await valid(file,release)){
        const temp=file+'.'+randomUUID()+'.part';
        stage='下载失败';
        try{
          let count=0,last=-1;
          async function* download(){
            for await(const chunk of read(name,bytes,15*60*1000)){
              count+=chunk.length;
              const percent=Math.floor(count*100/bytes);
              if(percent!==last)tell({phase:'downloading',label:'正在下载更新 '+percent+'%',version});
              last=percent;
              yield chunk;
            }
          }
          tell({phase:'downloading',label:'正在下载更新 0%',version});
          await pipeline(download(),createWriteStream(temp,{flags:'wx'}),{signal:stop.signal});
          stage='安装包校验失败';
          if(!await valid(temp,release))throw Error('DIGEST');
          await rename(temp,file);
        }finally{await rm(temp,{force:true}).catch(()=>{});}
      }
      ready=release;
      tell({phase:'ready',label:'重启以更新至 '+version,version});
    }catch{
      ready=undefined;
      tell({phase:'failed',label:stage+'，点击重试'});
    }finally{busy=false;}
  }
  async function prepare():Promise<VerifiedInstall|undefined>{
    if(!ready||busy||stopped)return;
    const r=ready;
    busy=true;
    try{
      tell({phase:'verifying',label:'正在核对更新…'});
      const fresh=await latest();
      const file=path.join(o.cache,filename(r.version));
      if(fresh.version!==r.version||fresh.sha256!==r.sha256||fresh.bytes!==r.bytes||
        !(await lstat(o.cache)).isDirectory()||!await valid(file,r)||stopped)throw Error('STALE');
      // beforeunload can keep the window alive. Recheck the file immediately at handoff.
      return Object.assign(()=>{
        if(stopped||!lstatSync(o.cache).isDirectory()||!lstatSync(file).isFile())throw Error('CACHE_CHANGED');
        const handle=openSync(file,'r');
        try{
          if(fstatSync(handle).size!==r.bytes)throw Error('SIZE_CHANGED');
          const hash=createHash('sha256'),buffer=Buffer.alloc(256*1024);
          let remaining=r.bytes;
          while(remaining>0){
            const count=readSync(handle,buffer,0,Math.min(buffer.length,remaining),null);
            if(!count)throw Error('SHORT_READ');
            hash.update(buffer.subarray(0,count));remaining-=count;
          }
          if(hash.digest('hex')!==r.sha256)throw Error('PACKAGE_CHANGED');
          return file;
        }finally{closeSync(handle);}
      },{release:r});
    }catch{
      ready=undefined;busy=false;
      tell({phase:'failed',label:'更新未通过复核，点击重试'});
    }
  }
  function cancelInstall(){
    busy=false;
    if(ready)tell({phase:'ready',label:'重启以更新至 '+ready.version,version:ready.version});
  }
  return {check,prepare,cancelInstall,close(){stopped=true;stop.abort();}};
}
