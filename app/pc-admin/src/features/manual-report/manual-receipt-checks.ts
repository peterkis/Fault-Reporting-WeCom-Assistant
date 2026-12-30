import {useEffect,useState} from 'react';
import {api,ApiError,captureWorkbenchRead,type Principal} from '../../api/client';
import {MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {listManualOperations,type OperationRecord} from '../drafts/encrypted-drafts';

type Check = () => Promise<void>;
const mountedChecks = new Map<string,Check>();
const ongoing = new Map<string,Promise<void>>();
const keyFor = (principal:string,id:string) => 'manual-receipt:'+principal+':'+id;

// The lock carries no input or receipt. The winner handles its own authorized
// result; other windows observe the ordinary encrypted-store invalidation.
export function checkManualOperation(principal:string,id:string,run:Check):Promise<void>{
  const key=keyFor(principal,id);
  const current=ongoing.get(key);
  if(current)return current;
  if(!navigator.locks)return Promise.reject(new Error('MANUAL_RECEIPT_LOCK_UNAVAILABLE'));
  const task=navigator.locks.request(key,{ifAvailable:true},async lock=>{
    if(!lock)return;
    const started=performance.now();
    try{await run();}
    finally{
      // A burst of online events in peer windows can arrive after a fast GET.
      const remaining=1200-(performance.now()-started);
      if(remaining>0)await new Promise(resolve=>window.setTimeout(resolve,remaining));
    }
  }).finally(()=>ongoing.delete(key));
  ongoing.set(key,task);
  return task;
}

// A server rejection does not release a stored command until the local
// transaction has succeeded. The retained operation can still be checked.
export function useManualFailureRelease(draft:{
  operationId:string|null;
  knownFailure:(id:string,preserve?:boolean,options?:{notifyLocal?:boolean})=>Promise<boolean>;
}){
  const [failed,setFailed]=useState<string|null>(null);
  return {
    uncleared:failed!==null&&draft.operationId===failed,
    release:async(id:string,preserve=false,options?:{notifyLocal?:boolean})=>{
      const cleaned=await draft.knownFailure(id,preserve,options).catch(()=>false);
      setFailed(cleaned?null:id);
      return cleaned;
    },
  };
}

export function registerManualCheck(principal:string,id:string,check:Check){
  const key=keyFor(principal,id);
  mountedChecks.set(key,check);
  return ()=>{if(mountedChecks.get(key)===check)mountedChecks.delete(key);};
}

export async function readManualReceipt(principal:string,id:string,self:boolean,signal:AbortSignal){
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(8000)]);
  const current=captureWorkbenchRead(bounded);
  const authorize=async()=>{
    const fresh=await api.bootstrap(bounded);
    current();
    if(fresh.principal_id!==principal)throw new ApiError(401,'AUTHORIZATION_REJECTED');
    if(!fresh.manual_reports_enabled||!fresh.manual_report_draft_recovery_enabled||
      (self&&!fresh.ticket_self_handling_enabled))throw new ApiError(403,'AUTHORIZATION_REJECTED');
  };
  await authorize();
  const receipt=await api.manualReportReceipt(id,bounded);
  current();
  await authorize();
  return receipt;
}

// Do not settle an off-screen operation: the user must still be able to see
// its receipt. Only a non-sensitive hint survives until that operation is opened.
const available=new Set<string>();
const listeners=new Set<()=>void>();
export function subscribeReceiptHints(listener:()=>void){
  listeners.add(listener);
  return ()=>{listeners.delete(listener);};
}
export function hasReceiptHint(operation:OperationRecord){
  return available.has(keyFor(operation.principal,operation.commandId));
}

export function useManualReceiptRecovery(principal:Principal|undefined){
  const id=principal?.principal_id;
  const enabled=principal?.manual_reports_enabled&&principal.manual_report_draft_recovery_enabled;
  const allowSelf=principal?.ticket_self_handling_enabled;
  useEffect(()=>{
    if(!id||!enabled)return;
    const controller=new AbortController();
    let next=0,running=false;
    const resume=async()=>{
      if(running||performance.now()<next||controller.signal.aborted)return;
      running=true;
      next=performance.now()+30_000;
      try{
        const operations=await listManualOperations(id);
        if(controller.signal.aborted)return;
        const current=operations.find(row=>mountedChecks.has(keyFor(id,row.commandId)));
        if(current)await mountedChecks.get(keyFor(id,current.commandId))?.();
        // Allow a foreground form in another window first access to its lock.
        if(operations.length>(current?1:0))await new Promise(resolve=>window.setTimeout(resolve,400));
        for(const operation of operations){
          if(controller.signal.aborted||performance.now()>=next)break;
          const self=operation.purpose===MANUAL_SELF_HANDLING_PURPOSE;
          if(operation===current||(self&&!allowSelf))continue;
          const key=keyFor(id,operation.commandId);
          const active=mountedChecks.get(key);
          if(active){await active();continue;}
          await checkManualOperation(id,operation.commandId,async()=>{
            const result=await readManualReceipt(id,operation.commandId,self,controller.signal);
            if(result.state==='UNKNOWN'||controller.signal.aborted)return;
            if(available.size>=20)available.clear();
            available.add(key);
            for(const notify of listeners)notify();
          });
        }
      }catch{
        // A timeout, unavailable store or changed session never proves failure.
      }finally{running=false;}
    };
    const online=()=>{void resume();};
    window.addEventListener('online',online);
    return ()=>{controller.abort();window.removeEventListener('online',online);available.clear();};
  },[id,enabled,allowSelf]);
}
