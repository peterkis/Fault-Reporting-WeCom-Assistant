import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Release} from './updates.mjs';

export type UpdateDecision='BLOCKED'|'FAILED'|'CANCEL'|{file:string;release:Release};
export interface ProgressWindow {
  alive:()=>boolean;
  finish:(result:UpdateDecision)=>Promise<void>;
}

// No session, executable path, URL or command line comes from the business page.
function stageHelper(cache:string){
  if(!lstatSync(cache).isDirectory())throw Error('UPDATE_CACHE_CHANGED');
  const bytes=readFileSync(fileURLToPath(new URL('./updater.bin',import.meta.url)));
  const name='Updater-'+createHash('sha256').update(bytes).digest('hex')+'.exe';
  const file=path.join(cache,name);
  try{writeFileSync(file,bytes,{flag:'wx'});}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const info=lstatSync(file);
  if(!info.isFile()||info.size!==bytes.length||!bytes.equals(readFileSync(file)))throw Error('UPDATER_CHANGED');
  return file;
}

export const updateWindow={
  open(cache:string,hwnd:Buffer):Promise<ProgressWindow>{
    const exe=stageHelper(cache);
    return new Promise((resolve,reject)=>{
      const child=spawn(exe,[String(process.pid),String(hwnd.readBigUInt64LE())],
        {cwd:cache,detached:true,stdio:['pipe','pipe','ignore']});
      const closed=new Promise<void>(done=>child.once('close',()=>done()));
      let ready=false,finished=false,failed=false;
      const unavailable=()=>{
        failed=true;
        clearTimeout(timer);
        if(!ready){
          child.stdin.destroy();
          reject(Error('UPDATER_NOT_READY'));
        }
      };
      const timer=setTimeout(unavailable,12000);
      child.once('error',unavailable);
      child.once('exit',unavailable);
      child.stdin.on('error',unavailable);
      child.stdout.on('error',unavailable);
      let response='';
      child.stdout.setEncoding('ascii').on('data',(line:string)=>{
        if(failed||ready)return;
        response+=line;
        if(response.length>8){unavailable();return;}
        if(!response.endsWith('\n'))return;
        if(response.trim()!=='READY'){unavailable();return;}
        clearTimeout(timer);
        ready=true;
        const alive=()=>!failed&&!finished&&child.stdin.writable;
        resolve({alive,async finish(result){
          if(!alive())throw Error('UPDATER_GONE');
          finished=true;
          let command:string;
          if(typeof result==='string')command=result;
          else{
            const {version,bytes,sha256}=result.release;
            if(result.file!==path.join(cache,'Yixiaoxiu-Workbench-'+version+'-x64-Setup.exe')){
              child.stdin.destroy();throw Error('UPDATER_PATH');
            }
            command=['INSTALL',version,bytes,sha256].join(' ');
          }
          await new Promise<void>((sent,fail)=>{
            child.stdin.once('error',fail);
            child.stdin.end(command+'\n','ascii',sent);
          });
          if(typeof result==='string')await closed;
          else{
            // The native window now owns the installation. Don't hold Electron open.
            child.stdout.destroy();
            child.unref();
          }
        }});
      });
    });
  },
};
