import {useCallback,useEffect,useMemo,useSyncExternalStore} from 'react';
import type {Principal} from '../../api/client';
import type {WorkbenchActivityField,WorkbenchActivityMode,WorkbenchActivityPerson,WorkbenchActivityTarget,WorkbenchOnlineView} from '../../../../../contracts/workbench_activity_contracts';
import {isWorkbenchVisible} from '../../desktop/host';
import {readActivityBatch,readOnlineView} from './client';

/**
 * Card 30B presence store (ADR-0057). One Map keyed by `kind:id`; each card subscribes only to its own key,
 * so a presence change re-renders only the affected card. Reads are batched for the rendered cards and run
 * only while the workbench is visible, online, live and activity-enabled. Timers: the coalescing read timer
 * and one 5-second expiry check that runs only while the store holds someone.
 */
type People=readonly WorkbenchActivityPerson[];
const EMPTY:People=Object.freeze([]);
const people=new Map<string,People>();
const listeners=new Map<string,Set<()=>void>>();
const rendered=new Map<string,{target:WorkbenchActivityTarget;count:number}>();
const pendingClears=new Map<string,symbol>();
// A board move may span two React commits. Only a different column in the
// same login can adopt this presentation snapshot. It is never a read grant.
const crossings=new Map<string,{from:string;value:People;until:number;timer:ReturnType<typeof setTimeout>}>();
const crossingWindow=2000;
function dropCrossing(key:string){
  const old=crossings.get(key);if(!old)return;
  clearTimeout(old.timer);crossings.delete(key);emit(key);
}
function rememberColumn(key:string,from:string){
  const value=people.get(key);
  if(!value?.length||!enabled())return;
  const until=Math.min(Date.now()+crossingWindow,...value.map(p=>Number(p.expires_epoch_ms)));
  if(until<=Date.now())return;
  dropCrossing(key);
  if(crossings.size>=PRESENCE_MAX_TARGETS)dropCrossing(crossings.keys().next().value??'');
  crossings.set(key,{from,value,until,timer:setTimeout(()=>dropCrossing(key),until-Date.now())});
}
function denied(error:unknown){
  return !!error&&typeof error==='object'&&'status' in error&&(error.status===401||error.status===403||error.status===404);
}
let principal:Principal|null=null,live=false,environmentBound=false;
let readTimer:ReturnType<typeof setTimeout>|null=null,readAt=0,firstTriggerAt=0,expiryTimer:ReturnType<typeof setInterval>|null=null,request:AbortController|null=null;
let reads=0,onlineReads=0,presenceQueued=false,requestAt=0,onlineRequestAt=0;
/** A slow request may finish; one older than this is treated as hung and replaced, so it can never block later reads. */
export const PRESENCE_REQUEST_HUNG_MS=15000;
// Card 31: online colleagues share this store's gate and debounce; only the sidebar row subscribes.
let online:WorkbenchOnlineView|null=null,onlineAt=0,onlineWanted=0,onlineFailing=false,onlineQueued=false,onlineRequest:AbortController|null=null;
const onlineListeners=new Set<()=>void>();
export const ONLINE_STALE_MS=30000,ONLINE_REVALIDATE_MS=60000;
function putOnline(next:WorkbenchOnlineView|null){if(next===online)return;online=next;for(const listener of onlineListeners)listener();syncExpiry();}
export const PRESENCE_RENDER_DELAY_MS=500,PRESENCE_HINT_DELAY_MS=1000,PRESENCE_HINT_MAX_WAIT_MS=2000,PRESENCE_MIN_READ_GAP_MS=1500,PRESENCE_EXPIRY_CHECK_MS=5000,PRESENCE_REFRESH_MARGIN_MS=10000,PRESENCE_MAX_TARGETS=100;

const keyOf=(target:WorkbenchActivityTarget)=>target.kind+':'+target.id;
const alive=(person:WorkbenchActivityPerson,now:bigint)=>BigInt(person.expires_epoch_ms)>now;
function same(a:People|undefined,b:People){
  if(!a)return b.length===0;if(a.length!==b.length)return false;
  return a.every((person,index)=>{const other=b[index];return other!==undefined&&person.display_name===other.display_name&&person.mode===other.mode&&person.field===other.field&&person.expires_epoch_ms===other.expires_epoch_ms;});
}
let presenceVersion=0;
const globalListeners=new Set<()=>void>();
function emitGlobal(){presenceVersion++;for(const listener of globalListeners)listener();}
function emit(key:string){for(const listener of listeners.get(key)??[])listener();}
function put(key:string,next:People){
  if(same(people.get(key),next))return;
  if(next.length)people.set(key,next);else people.delete(key);
  emit(key);emitGlobal();syncExpiry();
}
function enabled(){return Boolean(principal?.activity_enabled&&live&&typeof document!=='undefined'&&!document.hidden&&navigator.onLine&&isWorkbenchVisible());}
function clear(){
  for(const key of crossings.keys())dropCrossing(key);
  for(const key of pendingClears.keys())rendered.delete(key);
  pendingClears.clear();
  request?.abort();request=null;presenceQueued=false;onlineRequest?.abort();onlineRequest=null;onlineQueued=false;onlineFailing=false;putOnline(null);
  if(readTimer!==null){clearTimeout(readTimer);readTimer=null;}
  const hadPeople=people.size>0;
  for(const key of [...people.keys()]){people.delete(key);emit(key);}
  if(hadPeople)emitGlobal();
  syncExpiry();
}
// The 5-second check runs while someone is cached or while a failed online refresh is holding the last result.
function syncExpiry(){
  // Codex review: team visibility can change without any connection change, so a shown roster is revalidated on this same check.
  const needed=people.size>0||onlineFailing||Boolean(onlineWanted&&online&&online.total>0);
  if(needed&&expiryTimer===null)expiryTimer=setInterval(expire,PRESENCE_EXPIRY_CHECK_MS);
  else if(!needed&&expiryTimer!==null){clearInterval(expiryTimer);expiryTimer=null;}
}
/**
 * The 5-second check runs only while someone is cached. It hides expired people and, because a colleague's steady
 * heartbeats renew the server lease without a presence hint, re-reads before the nearest cached lease would lapse.
 */
function expire(){
  // Card 31 F3 (Codex review): a failing online refresh retries here and hides its last result 30 s after the last success.
  // The 5-second check hides at the last tick before 30 s, so the stale list never outlives the limit.
  // Codex review: hiding the stale list does not end recovery; retries continue until a read succeeds, the row unmounts or presence is cleared.
  if(!onlineFailing&&onlineWanted&&online&&online.total>0&&principal&&enabled()&&Date.now()-onlineAt>=ONLINE_REVALIDATE_MS)void readOnline(principal);
  if(onlineFailing){if(!onlineWanted){onlineFailing=false;syncExpiry();}else{if(online&&Date.now()-onlineAt>ONLINE_STALE_MS-PRESENCE_EXPIRY_CHECK_MS)putOnline(null);schedule(0);}}
  const now=BigInt(Date.now());for(const [key,value] of [...people])put(key,value.filter(person=>alive(person,now)));
  let nearest:bigint|null=null;for(const value of people.values())for(const person of value){const at=BigInt(person.expires_epoch_ms);if(nearest===null||at<nearest)nearest=at;}
  if(nearest!==null&&nearest-now<BigInt(PRESENCE_REFRESH_MARGIN_MS))schedule(PRESENCE_HINT_DELAY_MS);
}
/**
 * Trailing debounce with a maximum wait: a burst of triggers is merged, a quiet `delay` reads, and a continuing
 * burst still reads at least every PRESENCE_HINT_MAX_WAIT_MS so presence never goes stale behind constant hints.
 * Consecutive reads stay PRESENCE_MIN_READ_GAP_MS apart: the server already sends at most one hint per second.
 */
function schedule(delay:number){
  if(!enabled()){
    if(crossings.size||people.size||request||onlineRequest||readTimer!==null||online!==null||onlineFailing)clear();
    return;
  }
  if(!rendered.size&&!onlineWanted)return;
  const at=Date.now();if(readTimer===null)firstTriggerAt=at;else clearTimeout(readTimer);
  const due=Math.max(Math.min(at+delay,firstTriggerAt+Math.max(delay,PRESENCE_HINT_MAX_WAIT_MS)),readAt?readAt+PRESENCE_MIN_READ_GAP_MS:0);
  readTimer=setTimeout(()=>{readTimer=null;readAt=Date.now();void read();},Math.max(0,due-at));
}
async function read(){
  const owner=principal;if(!owner||!enabled())return;
  const targets=[...rendered.values()].slice(0,PRESENCE_MAX_TARGETS).map(entry=>entry.target);
  // Card 31 F3: the online read leaves together with the batch read, not on its own debounce.
  await Promise.all([targets.length?readPresence(owner,targets):null,onlineWanted?readOnline(owner):null]);
}
async function readPresence(owner:Principal,targets:WorkbenchActivityTarget[]){
  // Codex review: never cancel an in-flight batch (retries or hints would starve a slow but healthy one); queue one follow-up.
  if(request){if(Date.now()-requestAt<PRESENCE_REQUEST_HUNG_MS){presenceQueued=true;return;}request.abort();request=null;}
  const controller=new AbortController();request=controller;requestAt=readAt=Date.now();reads++;
  try{
    const result=await readActivityBatch(owner,targets,controller.signal);
    if(controller.signal.aborted||identity(principal)!==identity(owner)||!enabled())return;
    const now=BigInt(Date.now()),seen=new Set<string>();
    for(const item of result.items){const key=keyOf(item);seen.add(key);if((rendered.get(key)?.count??0)>0)put(key,item.people.filter(person=>alive(person,now)));}
    for(const target of targets){const key=keyOf(target);if(!seen.has(key))put(key,EMPTY);dropCrossing(key);}
  }catch(error){
    if(controller.signal.aborted||identity(principal)!==identity(owner))return;
    if(denied(error)){clear();return;}
    for(const target of targets)dropCrossing(keyOf(target));
  }
  finally{
    if(request===controller){request=null;
      if(presenceQueued&&principal&&enabled()){presenceQueued=false;const next=[...rendered.values()].filter(entry=>entry.count>0).slice(0,PRESENCE_MAX_TARGETS).map(entry=>entry.target);if(next.length)void readPresence(principal,next);}}
  }
}
async function readOnline(owner:Principal){
  // Codex review: never cancel an in-flight online read (a slow but healthy endpoint must be able to answer); queue one follow-up instead.
  if(onlineRequest){if(Date.now()-onlineRequestAt<PRESENCE_REQUEST_HUNG_MS){onlineQueued=true;return;}onlineRequest.abort();onlineRequest=null;}
  const controller=new AbortController();onlineRequest=controller;onlineRequestAt=Date.now();onlineReads++;
  try{
    const result=await readOnlineView(controller.signal);
    if(controller.signal.aborted||identity(principal)!==identity(owner)||!enabled())return;
    onlineAt=Date.now();onlineFailing=false;putOnline(result);syncExpiry();
  }catch(error){
    if(controller.signal.aborted)return;
    if(denied(error)){putOnline(null);onlineFailing=false;syncExpiry();return;}
    onlineFailing=true;if(Date.now()-onlineAt>ONLINE_STALE_MS)putOnline(null);/* A failed read keeps the last result for up to 30 s, then hides it; retries continue. */
    syncExpiry();
  }
  finally{
    if(onlineRequest===controller){onlineRequest=null;if(onlineQueued&&enabled()&&onlineWanted&&principal){onlineQueued=false;void readOnline(principal);}}
  }
}
function environment(){if(enabled())schedule(0);else clear();}
function bindEnvironment(){
  if(environmentBound||typeof window==='undefined')return;environmentBound=true;
  document.addEventListener('visibilitychange',environment);window.addEventListener('online',environment);window.addEventListener('offline',environment);
}
const identity=(value:Principal|null)=>value?value.principal_id+'\u0000'+String(value.login_ref)+'\u0000'+value.authorization_revision+'\u0000'+String(value.activity_enabled):'';

/** Driven by the existing realtime status report: identity change, offline or a lost stream clears presence. */
export function presenceTransport(next:Principal|null,isLive:boolean){
  const changed=identity(next)!==identity(principal),wasEnabled=enabled();
  principal=next;live=isLive;bindEnvironment();
  if(changed||!enabled()){clear();}
  if(enabled()&&(changed||!wasEnabled))schedule(0);
}
/** A `workbench.activity.changed` hint: read again within one second, absorbing a burst of hints. */
export function presenceHint(){schedule(PRESENCE_HINT_DELAY_MS);}

function register(target:WorkbenchActivityTarget,column?:string){
  const key=keyOf(target),entry=rendered.get(key);
  pendingClears.delete(key);
  const move=crossings.get(key);
  if(move){
    if(!column||column===move.from||move.until<=Date.now())dropCrossing(key);
    else if(request){
      // The earlier batch predates this rendering. Do not queue a moved
      // card behind a hung response. schedule() still enforces the gap.
      request.abort();request=null;presenceQueued=false;
    }
  }
  if(entry)entry.count++;else rendered.set(key,{target,count:1});
  if(!entry||entry.count===1)schedule(PRESENCE_RENDER_DELAY_MS);
  return()=>{
    const current=rendered.get(key);
    if(!current||--current.count>0)return;
    // React runs passive cleanups and setups in one flush. Keep this entry's batch position until the stack returns.
    const token=Symbol();
    pendingClears.set(key,token);
    queueMicrotask(()=>{
      if(pendingClears.get(key)!==token)return;
      pendingClears.delete(key);
      rendered.delete(key);
      if(column)rememberColumn(key,column);
      put(key,EMPTY);
    });
  };
}
function subscribe(key:string,listener:()=>void){
  let set=listeners.get(key);if(!set){set=new Set();listeners.set(key,set);}set.add(listener);
  return()=>{set.delete(listener);if(!set.size)listeners.delete(key);};
}
const getEmptyPeople=()=>EMPTY;
/** A rendered card registers its target and subscribes to its own key only; a hidden or closed card passes `active=false`. */
export function usePresence(target:WorkbenchActivityTarget,active:boolean,column?:string):People{
  const key=keyOf(target);
  useEffect(()=>active?register({kind:target.kind,id:target.id},column):undefined,[active,target.kind,target.id,column]);
  const subscribeKey=useCallback((callback:()=>void)=>subscribe(key,callback),[key]);
  const getSnapshot=useCallback(()=>{
    if(!active||!enabled())return EMPTY;
    const move=crossings.get(key);
    const visible=people.get(key)??(column&&move&&move.from!==column&&move.until>Date.now()?move.value:EMPTY);
    const now=BigInt(Date.now());
    return visible.every(peer=>alive(peer,now))?visible:EMPTY;
  },[active,key,column]);
  return useSyncExternalStore(subscribeKey,getSnapshot,getEmptyPeople);
}
/** Test and evidence hooks; no production caller depends on them. */
/** Card 31: only the sidebar row subscribes; board and list cards never re-render for online changes. */
export interface PersonPresenceMatch {
  kind:WorkbenchActivityTarget['kind'];
  id:string;
  mode:WorkbenchActivityMode;
  field:WorkbenchActivityField|null;
}

export function findPersonPresence(map:ReadonlyMap<string,People>,displayName:string):PersonPresenceMatch|null{
  const target=displayName.trim();
  if(!target)return null;
  let fallback:PersonPresenceMatch|null=null;
  for(const [key,list] of map){
    const sep=key.indexOf(':');
    if(sep<=0)continue;
    const rawKind=key.slice(0,sep),id=key.slice(sep+1);
    if(rawKind!=='ticket'&&rawKind!=='review'&&rawKind!=='intake')continue;
    for(const person of list){
      if(person.display_name.trim()!==target)continue;
      const match:PersonPresenceMatch={kind:rawKind,id,mode:person.mode,field:person.field};
      if(person.mode==='EDITING')return match;
      if(!fallback)fallback=match;
    }
  }
  return fallback;
}

export function usePersonPresence(displayName:string):PersonPresenceMatch|null{
  const revision=useSyncExternalStore(callback=>{globalListeners.add(callback);return()=>{globalListeners.delete(callback);};},()=>presenceVersion,()=>0);
  return useMemo(()=>findPersonPresence(people,displayName),[revision,displayName]);
}
export function useOnlineColleagues():WorkbenchOnlineView|null{
  useEffect(()=>{onlineWanted++;if(!online)schedule(0);syncExpiry();return()=>{onlineWanted--;syncExpiry();};},[]);
  return useSyncExternalStore(callback=>{onlineListeners.add(callback);return()=>{onlineListeners.delete(callback);};},()=>online,()=>null);
}
export const presenceDiagnostics={onlineReads:()=>onlineReads,lastReadAt:()=>readAt,reads:()=>reads,expiryRunning:()=>expiryTimer!==null,size:()=>people.size,rendered:()=>rendered.size};
