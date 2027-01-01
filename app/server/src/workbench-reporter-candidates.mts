import {propagateCommandDeadlock} from './platform/postgres-pool.mjs';
import {isNonProxyInstance,isTransientStorageFailure} from './platform/transient-storage-failure.mjs';
import {failP2016,publicP2016,P2016_ERROR_CODES} from './p2-016-domain-contracts.mjs';
import {WORKBENCH_ERROR_CODES,WorkbenchError} from './p2-006-workbench-query.mjs';
import type {ReporterDirectoryDetails} from '../../../contracts/workbench_reporter_candidates_contracts.js';

const WINDOW_MS=60_000;

/** Both revalidation and the selected record share a single external slot. */
export function createSelectionBudget(){
  const rates=new Map<string,{started:number;count:number}>();
  let inFlight:Promise<unknown>|null=null;
  async function bounded<Input,T>(principalId:string,start:(signal:AbortSignal)=>Promise<Input>,decode:(input:Input)=>T,{mapTransientStorage=false,timeout=8000}:{mapTransientStorage?:boolean;timeout?:number}={}):Promise<T>{
      const started=Date.now();
      for(const [key,value] of rates)if(started-value.started>=WINDOW_MS)rates.delete(key);
      const rate=rates.get(principalId);
      if(inFlight||(rate&&rate.count>=10)||(!rate&&rates.size>=128))failP2016('ACTION_FAILED',503);
      rates.set(principalId,rate?{...rate,count:rate.count+1}:{started,count:1});
      const controller=new AbortController();
      const task=Promise.resolve().then(()=>start(controller.signal));
      inFlight=task;
      // A timed-out adapter that ignores abort cannot open a second request. Its
      // one outstanding operation stays fenced until it actually settles.
      const settled=task.finally(()=>{if(inFlight===task)inFlight=null;});
      // Prevent unhandled rejection if the adapter fails after the HTTP deadline fires.
      void settled.catch(()=>{});
      let timer:ReturnType<typeof setTimeout>|undefined;
      const deadline=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{const error=new WorkbenchError('P2_016_ACTION_FAILED',503);controller.abort(error);reject(error);},timeout);});
      try{
        let raw:Input;
        try{raw=await Promise.race([settled,deadline]);}
        catch(error){
          if(isNonProxyInstance(error,WorkbenchError)){
            if((mapTransientStorage&&error.code===WORKBENCH_ERROR_CODES.storageFailed&&error.status===503)||(P2016_ERROR_CODES.includes(error.code)&&[400,403,409,503].includes(error.status)))throw error;
            throw failP2016('ACTION_FAILED',503);
          }
          propagateCommandDeadlock(error);
          if(mapTransientStorage&&isTransientStorageFailure(error))throw new WorkbenchError(WORKBENCH_ERROR_CODES.storageFailed,503);
          throw failP2016('ACTION_FAILED',503);
        }
        try{const result=decode(raw);if(Date.now()-started>=timeout)failP2016();return result;}
        catch(error){if(isNonProxyInstance(error,WorkbenchError)&&[403,409,503].includes(error.status))throw error;throw failP2016('ACTION_FAILED',503);}
      }finally{if(timer!==undefined)clearTimeout(timer);}
  }
  return Object.freeze({
    // Selection includes two current-member checks and one optional profile.
    // Share the real external slot, never the local suggestion query budget.
    readSelected(principalId:string,start:(signal:AbortSignal)=>Promise<ReporterDirectoryDetails>){
      return bounded(principalId,start,publicP2016,{mapTransientStorage:true,timeout:8000});
    },
    // Keep the server-only authority checks attached to the fresh observation.
    // It is never serialized or reused as the browser's proof.
    prepareSelected<T>(principalId:string,start:(signal:AbortSignal)=>Promise<T>){
      return bounded(principalId,start,observation=>observation,{mapTransientStorage:true,timeout:8000});
    },
  });
}
