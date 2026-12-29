import {WorkbenchError} from './platform/workbench-error.mjs';
import {P2016_LIMITS} from './p2-016-domain-contracts.mjs';

// Suggestions are local reads. Bound the *whole* HTTP request, including Cookie
// authentication, so requests waiting for a page cannot already be waiting in pg.
const activeLimit=P2016_LIMITS.pool-1,waitingLimit=16-activeLimit,waitMs=2_000;
type Connection={
  readonly destroyed:boolean;
  once(event:'close',listener:()=>void):unknown;
  off(event:'close',listener:()=>void):unknown;
};

export class ReporterSearchBusy extends WorkbenchError {
  constructor(readonly retrySeconds=1){super('P2_016_SEARCH_RATE_LIMITED',429);}
}

// A continuous refill avoids a double burst at minute boundaries. Only bucket
// balances and internal actor keys are retained, never names, cookies or pages.
function bucket(capacity:number,refillMs:number){
  let credit=capacity,updated=0;
  return (now:number)=>{
    credit=Math.min(capacity,credit+Math.max(0,now-updated)/refillMs);
    updated=now;
    if(credit<1)throw new ReporterSearchBusy(Math.ceil((1-credit)*refillMs/1000));
    credit--;
  };
}

export function createReporterSearchQueue(now=()=>performance.now()){
  let running=0;
  const waiting=new Set<()=>void>(),takeGlobal=bucket(128,1000/32);
  function reserve(){
    running++;
    let held=true;
    return ()=>{
      if(!held)return;
      held=false;running--;
      for(const wake of waiting){
        wake();
        if(running>=activeLimit)break;
      }
    };
  }
  return async (connection:Connection)=>{
    if(connection.destroyed)return null;
    if(waiting.size>=waitingLimit)throw new ReporterSearchBusy();
    takeGlobal(now());
    if(running<activeLimit)return reserve();
    return new Promise<ReturnType<typeof reserve>|null>((resolve,reject)=>{
      const expires=now()+waitMs;
      function finish(reason:'cancel'|'elapsed'|'ready'){
        if(!waiting.delete(wake))return;
        clearTimeout(timer);connection.off('close',cancel);
        if(reason==='cancel'||connection.destroyed)resolve(null);
        else if(reason==='elapsed'||now()>=expires)reject(new ReporterSearchBusy());
        else resolve(reserve());
      }
      function wake(){finish('ready');}
      function cancel(){finish('cancel');}
      const timer=setTimeout(()=>finish('elapsed'),waitMs);
      waiting.add(wake);connection.once('close',cancel);
    });
  };
}

export function createReporterSearchQuota(now=()=>performance.now()){
  const actors=new Map<string,{last:number;take:ReturnType<typeof bucket>;broad:ReturnType<typeof bucket>}>();
  return (actor:string,terms:readonly string[],continuation:boolean)=>{
    const stamp=now();
    for(const [id,value] of actors)if(stamp-value.last>=60_000)actors.delete(id);
    let rate=actors.get(actor);
    if(!rate){
      if(actors.size>=256)throw new ReporterSearchBusy(60);
      rate={last:stamp,take:bucket(24,250),broad:bucket(8,3_000)};
      actors.set(actor,rate);
    }
    rate.last=stamp;
    rate.take(stamp);
    // Splitting by department, changing case/separators or using a cursor
    // cannot refresh the budget for collecting pages of employee names.
    if(continuation||terms.some(term=>/^\p{Script=Han}$/u.test(term.replace(/[^\p{Script=Han}a-z]/gu,''))))rate.broad(stamp);
  };
}
