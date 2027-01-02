import {channel} from 'node:diagnostics_channel';
import {WorkbenchError} from './platform/workbench-error.mjs';

export class WorkbenchSearchLimit extends WorkbenchError {
 constructor(kind:'busy'|'quota',readonly retrySeconds:number){
  super(kind==='quota'?'P2_016_SEARCH_RATE_LIMITED':'P2_016_SEARCH_BUSY',429);
 }
}

// One scheduler per App, shared across sessions. A principal can own one
// outstanding request; queued requests hold no pg client or result rows.
const events=channel('workbench.search.queue');
export function createSearchAdmission(){
 const capacity=1,backlog=8,waitMs=1500;
 function changed(){if(events.hasSubscribers)events.publish({waiting:queue.size,active});}
 const actors=new Set<string>(),queue=new Set<()=>void>();
 const windows=new Map<string,{start:number;count:number}>();
 let active=0;
 function quota(id:string,consume:boolean){
  const now=performance.now();
  for(const [actor,w] of windows)if(now-w.start>=60_000)windows.delete(actor);
  let w=windows.get(id);
  if(w?.count===20)throw new WorkbenchSearchLimit('quota',Math.max(1,Math.ceil((60_000-now+w.start)/1000)));
  if(!w){
   if(windows.size>=256)throw new WorkbenchSearchLimit('busy',1);
   if(!consume)return;
   w={start:now,count:0};windows.set(id,w);
  }
  if(consume)w.count++;
 }
 function take(id:string){
  quota(id,true);actors.add(id);active++;
  let held=true;
  return ()=>{
   if(!held)return;
   held=false;actors.delete(id);active--;
   for(const wake of queue){wake();if(active>=capacity)break;}
  };
 }
 return async function acquire(id:string,signal?:AbortSignal){
  signal?.throwIfAborted();quota(id,false);
  if(actors.has(id))throw new WorkbenchSearchLimit('busy',1);
  if(active<capacity)return take(id);
  if(queue.size>=backlog)throw new WorkbenchSearchLimit('busy',1);
  const deadline=performance.now()+waitMs;
  actors.add(id);
  return new Promise<()=>void>((resolve,reject)=>{
   const cancel=()=>finish(false);
   const wake=()=>finish(true);
   const timer=setTimeout(cancel,waitMs);
   function finish(admit:boolean){
    if(!queue.delete(wake))return;
    clearTimeout(timer);signal?.removeEventListener('abort',cancel);actors.delete(id);
    try{
     signal?.throwIfAborted();
     if(!admit||performance.now()>=deadline)throw new WorkbenchSearchLimit('busy',1);
     resolve(take(id));
    }catch(error){reject(error);}finally{changed();}
   }
   queue.add(wake);
   signal?.addEventListener('abort',cancel,{once:true});changed();
  });
 };
}
