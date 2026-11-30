// These bounded browser-local recovery copies never own Ticket facts or authority.
export interface DraftScope {principal:string;kind:'ticket'|'review'|'intake'|'conversation'|'incident-candidate'|'incident'|'web-feedback';id:string;purpose:string}
export interface DraftRecord {schema:1;scope:string;principal:string;kind:DraftScope['kind'];id:string;purpose:string;firstSavedAt:number;expiresAt:number;revision:string;iv:Uint8Array<ArrayBuffer>;ciphertext:ArrayBuffer;key:CryptoKey}
export interface OperationRecord extends DraftScope {scope:string;commandId:string;createdAt:number;prepared?:true}
export interface DraftHandle {session_ref?:string;scope:DraftScope;record:DraftRecord|null;operation:OperationRecord|null;epoch:string}
export class DraftError extends Error {}
export interface DraftInvalidation {session_ref?:string;principal:string;kind?:DraftScope['kind'];id?:string;purpose?:string;reason:'discard'|'expired'|'settled'|'released'|'revoked'|'logout'|'logout-unknown';epochChanged?:true}
const listeners=new Set<(value:DraftInvalidation)=>void>();let channel:BroadcastChannel|null=null;
function invalidation(value:unknown):DraftInvalidation|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;const v=value as Record<string,unknown>;
  const reason=v.reason,kind=v.kind;
  if(typeof v.principal!=='string'||!(kind==='web-feedback'?/^[a-f0-9]{64}$/u.test(v.principal):UUID.test(v.principal))||(reason!=='discard'&&reason!=='expired'&&reason!=='settled'&&reason!=='released'&&reason!=='revoked'&&reason!=='logout'&&reason!=='logout-unknown')||Object.keys(v).some(key=>!['principal','kind','id','purpose','reason','epochChanged','session_ref'].includes(key)))return null;
  if(kind!==undefined&&kind!=='ticket'&&kind!=='review'&&kind!=='intake'&&kind!=='conversation'&&kind!=='incident-candidate'&&kind!=='incident'&&kind!=='web-feedback'||v.id!==undefined&&(typeof v.id!=='string'||!(kind==='web-feedback'?/^[A-Za-z0-9_-]{32}$/u.test(v.id):UUID.test(v.id)))||v.purpose!==undefined&&(typeof v.purpose!=='string'||! /^[a-z][a-z-]{0,63}$/u.test(v.purpose))||v.epochChanged!==undefined&&v.epochChanged!==true)return null;
  if(v.session_ref!==undefined&&(typeof v.session_ref!=='string'||!SESSION_REF.test(v.session_ref)))return null;
  return {principal:v.principal,reason,...(typeof v.session_ref==='string'?{session_ref:v.session_ref}:{}),...(kind!==undefined?{kind}:{}),...(typeof v.id==='string'?{id:v.id}:{}),...(typeof v.purpose==='string'?{purpose:v.purpose}:{}),...(v.epochChanged===true?{epochChanged:true as const}:{})};
}
const SESSION_REF=/^[a-f0-9]{64}$/u;
type DraftLogin={ready?:Promise<void>;principal:string;ref:string;current:()=>boolean;verify:()=>Promise<boolean>};
const logins=new Map<string,DraftLogin>();
export function bindDraftLogin(principal:string,ref:string,current:()=>boolean,verify:()=>Promise<boolean>){
  if(!SESSION_REF.test(ref))throw new DraftError('DRAFT_SCOPE_INVALID');
  const known=logins.get(principal);
  if(known?.ref===ref&&known.current()){known.current=current;known.verify=verify;}else logins.set(principal,{principal,ref,current,verify});
}
const loginFor=(scope:{principal:string;kind?:DraftScope['kind']})=>scope.kind==='web-feedback'?undefined:logins.get(scope.principal);
// Pre-binding rows keep their ciphertext, expiry and opaque operation under a distinct
// journal key. They count towards the same limits and cannot be claimed by a new login.
const LEGACY='~';
const legacyKey=(key:string)=>LEGACY+key.slice(1);
const ownerKey=(principal:string)=>'login:'+principal;
function sessionEvent(value:DraftInvalidation):DraftInvalidation{
  const login=loginFor(value);
  return login&&!value.session_ref?{...value,session_ref:login.ref}:value;
}
export function acceptsDraftEvent(value:DraftInvalidation){
  const bound=loginFor(value);
  if(value.session_ref!==undefined)return value.session_ref===bound?.ref;
  return !bound;
}
function publishToOtherTabs(value:DraftInvalidation){if(!channel&&!globalThis.BroadcastChannel)return;const target=channel??new BroadcastChannel('wecom-workbench-drafts-v1');target.postMessage(sessionEvent(value));if(!channel)target.close();}
function publish(value:DraftInvalidation){const event=sessionEvent(value);if(acceptsDraftEvent(event))for(const listener of listeners)listener(event);publishToOtherTabs(event);}
// A released operation may leave an editable draft; it is distinct from a successful settlement.
function publishReleased(handle:DraftHandle,notifyOtherTabs:boolean,epochChanged=false){
  const event=sessionEvent({...handle.scope,...(handle.session_ref?{session_ref:handle.session_ref}:{}),reason:'released',...(epochChanged?{epochChanged:true as const}:{})});
  if(acceptsDraftEvent(event))for(const listener of listeners)listener(event);
  if(notifyOtherTabs)publishToOtherTabs(event);
}
export function matchesDraft(value:DraftInvalidation,scope:DraftScope){return value.principal===scope.principal&&(value.kind===undefined||value.kind===scope.kind)&&(value.id===undefined||value.id===scope.id)&&(value.purpose===undefined||value.purpose===scope.purpose);}
export function subscribeDrafts(listener:(value:DraftInvalidation)=>void):()=>void{
  if(!globalThis.BroadcastChannel)throw new DraftError('DRAFT_STORAGE_UNAVAILABLE');
  if(!channel){channel=new BroadcastChannel('wecom-workbench-drafts-v1');channel.onmessage=event=>{const value=invalidation(event.data);if(value&&acceptsDraftEvent(value))for(const receive of listeners)receive(value);};}
  listeners.add(listener);return()=>{listeners.delete(listener);if(!listeners.size){channel?.close();channel=null;}};
}
export const DRAFT_TTL_MS=86_400_000,DRAFT_MAX_BYTES=16_384,DRAFT_MAX_COUNT=20;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,encoder=new TextEncoder();
export function draftScopeKey(scope:DraftScope):string {
  if(!(scope.kind==='web-feedback'?/^[a-f0-9]{64}$/u.test(scope.principal)&&/^[A-Za-z0-9_-]{32}$/u.test(scope.id):UUID.test(scope.principal)&&UUID.test(scope.id))||!['ticket','review','intake','conversation','incident-candidate','incident','web-feedback'].includes(scope.kind)||! /^[a-z][a-z-]{0,63}$/u.test(scope.purpose))throw new DraftError('DRAFT_SCOPE_INVALID');
  return JSON.stringify([scope.principal,scope.kind,scope.id,scope.purpose]);
}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new DraftError('DRAFT_CORRUPT');return value as Record<string,unknown>;}
function scopeOf(v:Record<string,unknown>):DraftScope{
  if(typeof v.principal!=='string'||typeof v.id!=='string'||typeof v.purpose!=='string'||(v.kind!=='ticket'&&v.kind!=='review'&&v.kind!=='intake'&&v.kind!=='conversation'&&v.kind!=='incident-candidate'&&v.kind!=='incident'&&v.kind!=='web-feedback'))throw new DraftError('DRAFT_CORRUPT');
  const scope:DraftScope={principal:v.principal,kind:v.kind,id:v.id,purpose:v.purpose};const key=draftScopeKey(scope);if(v.scope!==key&&v.scope!==legacyKey(key))throw new DraftError('DRAFT_CORRUPT');return scope;
}
function scopeFromKey(key:unknown):DraftScope|null{
  if(typeof key!=='string')return null;
  try{
    const parts:unknown=JSON.parse(key.startsWith(LEGACY)?'['+key.slice(1):key);
    if(!Array.isArray(parts)||parts.length!==4)return null;
    return scopeOf({scope:key,principal:parts[0],kind:parts[1],id:parts[2],purpose:parts[3]});
  }catch{return null;}
}
function decode(value:unknown):DraftRecord {
  const v=object(value),scope=scopeOf(v);
  if(Object.keys(v).length!==12||v.schema!==1||typeof v.scope!=='string'||typeof v.firstSavedAt!=='number'||!Number.isSafeInteger(v.firstSavedAt)||v.firstSavedAt<0
    ||typeof v.expiresAt!=='number'||!Number.isSafeInteger(v.expiresAt)||v.expiresAt-v.firstSavedAt!==DRAFT_TTL_MS||typeof v.revision!=='string'||!UUID.test(v.revision)
    ||!(v.iv instanceof Uint8Array)||v.iv.byteLength!==12||!(v.iv.buffer instanceof ArrayBuffer)||!(v.ciphertext instanceof ArrayBuffer)||v.ciphertext.byteLength>DRAFT_MAX_BYTES+16||v.ciphertext.byteLength<16
    ||!(v.key instanceof CryptoKey)||v.key.extractable||v.key.type!=='secret'||v.key.algorithm.name!=='AES-GCM'||!('length' in v.key.algorithm)||v.key.algorithm.length!==256
    ||v.key.usages.length!==2||!v.key.usages.includes('encrypt')||!v.key.usages.includes('decrypt'))throw new DraftError('DRAFT_CORRUPT');
  return {schema:1,scope:v.scope,...scope,firstSavedAt:v.firstSavedAt,expiresAt:v.expiresAt,revision:v.revision,iv:new Uint8Array(v.iv),ciphertext:v.ciphertext,key:v.key};
}
function decodeOperation(value:unknown):OperationRecord{
  const v=object(value),scope=scopeOf(v);
  if(Object.keys(v).length!==7||typeof v.scope!=='string'||typeof v.commandId!=='string'||!UUID.test(v.commandId)||typeof v.createdAt!=='number'||!Number.isSafeInteger(v.createdAt)||v.createdAt<0||encoder.encode(JSON.stringify(v)).byteLength>512)throw new DraftError('DRAFT_CORRUPT');
  return {scope:v.scope,...scope,commandId:v.commandId,createdAt:v.createdAt};
}
interface PreparedPayload {baseRevision:string;revision:string;iv:Uint8Array<ArrayBuffer>;ciphertext:ArrayBuffer}
function preparedRecord(value:unknown,current:DraftRecord):DraftRecord|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==4||v.baseRevision!==current.revision||typeof v.revision!=='string'||!UUID.test(v.revision)
    ||!(v.iv instanceof Uint8Array)||v.iv.byteLength!==12||!(v.iv.buffer instanceof ArrayBuffer)
    ||!(v.ciphertext instanceof ArrayBuffer)||v.ciphertext.byteLength<16||v.ciphertext.byteLength>DRAFT_MAX_BYTES+16)return null;
  return {...current,revision:v.revision,iv:new Uint8Array(v.iv),ciphertext:v.ciphertext};
}
async function database():Promise<IDBDatabase>{
  if(!globalThis.isSecureContext||!globalThis.crypto?.subtle||!globalThis.indexedDB)throw new DraftError('DRAFT_STORAGE_UNAVAILABLE');
  return new Promise((resolve,reject)=>{
    // An already-open v2 application must not reopen the journal and purge by principal.
    let rejected=false;const request=indexedDB.open('wecom-workbench-drafts-v1',3);
    request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains('drafts'))db.createObjectStore('drafts',{keyPath:'scope'});if(!db.objectStoreNames.contains('operations'))db.createObjectStore('operations',{keyPath:'scope'});if(!db.objectStoreNames.contains('control'))db.createObjectStore('control').put(crypto.randomUUID(),'epoch');};
    request.onerror=()=>reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));
    request.onblocked=()=>{rejected=true;reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));};
    request.onsuccess=()=>{if(rejected)request.result.close();else resolve(request.result);};
  });
}
const EXPIRED_MARKER='expired:',PREPARED_MARKER='prepared:';
const MAX_EXPIRY_NOTICES=20;
// These notices contain no draft text. Retain at most one additional draft lifetime.
const expiryNoticeDeadline=(expiredAt:number)=>expiredAt+DRAFT_TTL_MS;
function preparedKey(scope:string,commandId:string){return PREPARED_MARKER+JSON.stringify([scope,commandId]);}
interface State {drafts:DraftRecord[];operations:OperationRecord[];epoch:string;expired:Set<string>;draftStore:IDBObjectStore;operationStore:IDBObjectStore;control:IDBObjectStore}
async function state<T>(target:DraftScope|DraftHandle,run:(value:State)=>T):Promise<T>{
  const scope='epoch' in target?target.scope:target;
  const session='epoch' in target?target.session_ref:loginFor(scope)?.ref;
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['drafts','operations','control'],'readwrite'),draftStore=tx.objectStore('drafts'),operationStore=tx.objectStore('operations'),control=tx.objectStore('control');
    const rows=draftStore.getAll(undefined,21),keys=draftStore.getAllKeys(undefined,21),operations=operationStore.getAll(undefined,21),operationKeys=operationStore.getAllKeys(undefined,21),epoch=control.get('epoch');
    const owner=scope.kind==='web-feedback'?null:control.get(ownerKey(scope.principal));
    const preparedKeys=control.getAllKeys(IDBKeyRange.bound(PREPARED_MARKER,PREPARED_MARKER+'\uffff'));
    const expiryCursor=control.openCursor(IDBKeyRange.bound(EXPIRED_MARKER,EXPIRED_MARKER+'\uffff'));
    const expiryNotices:{key:string;expires:number}[]=[];
    const rememberExpiry=(key:string,expires:number,write:boolean)=>{
      if(!Number.isSafeInteger(expires)||Date.now()>=expiryNoticeDeadline(expires)){control.delete(key);return;}
      const existing=expiryNotices.findIndex(item=>item.key===key);
      if(existing>=0)expiryNotices.splice(existing,1);
      expiryNotices.push({key,expires});
      if(write)control.put(expires,key);
      if(expiryNotices.length>MAX_EXPIRY_NOTICES){
        expiryNotices.sort((a,b)=>b.expires-a.expires||a.key.localeCompare(b.key));
        const removed=expiryNotices.pop();
        if(removed)control.delete(removed.key);
      }
    };
    let finished=false,result:T,failed:unknown;
    tx.oncomplete=()=>{db.close();if(failed!==undefined)reject(failed);else if(finished)resolve(result);else reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));};
    tx.onabort=()=>{db.close();reject(failed??new DraftError('DRAFT_STORAGE_UNAVAILABLE'));};tx.onerror=()=>{};
    let remaining=owner?8:7;
    const read=()=>{if(--remaining)return;try{
      if(owner&&owner.result!==session)throw new DraftError('DRAFT_IDENTITY_CHANGED');
      const rowValues:readonly unknown[]=rows.result,operationValues:readonly unknown[]=operations.result,rawEpoch:unknown=epoch.result;
      if(typeof rawEpoch!=='string'||!UUID.test(rawEpoch)||rowValues.length>20||operationValues.length>20)throw new DraftError('DRAFT_STORAGE_UNAVAILABLE');
      const value:State={drafts:[],operations:[],epoch:rawEpoch,expired:new Set(),draftStore,operationStore,control};let cleaned=false;
      for(const item of expiryNotices)value.expired.add(item.key.slice(EXPIRED_MARKER.length));
      for(const [index,row] of rowValues.entries()){try{const record=decode(row);if(Date.now()>=record.expiresAt){draftStore.delete(record.scope);rememberExpiry(EXPIRED_MARKER+record.scope,record.expiresAt,true);value.expired.add(record.scope);cleaned=true;}else value.drafts.push(record);}catch{const key=keys.result[index];if(key!==undefined){draftStore.delete(key);cleaned=true;}}}
      const markers=new Set((preparedKeys.result as readonly IDBValidKey[]).filter((key):key is string=>typeof key==='string'));
      const activeMarkers=new Set<string>();
      for(const row of operationValues){try{
        const operation=decodeOperation(row),marker=preparedKey(operation.scope,operation.commandId);
        if(markers.has(marker)){
          activeMarkers.add(marker);
          // The key lives only with the draft. Do not retain a prepared ciphertext after its draft expires.
          if(!value.drafts.some(draft=>draft.scope===operation.scope))control.put(true,marker);
          value.operations.push({...operation,prepared:true});
        }
        else value.operations.push(operation);
      }catch{failed=new DraftError('DRAFT_OPERATION_CORRUPT');}}
      for(const marker of markers)if(!activeMarkers.has(marker))control.delete(marker);
      if(cleaned){value.epoch=crypto.randomUUID();control.put(value.epoch,'epoch');}
      // Commit expired sensitive cleanup, retain untrusted opaque rows, then refuse new work.
      if(failed!==undefined)return;
      result=run(value);finished=true;
    }catch(error){failed=error;tx.abort();}};
    for(const request of [rows,keys,operations,operationKeys,epoch,preparedKeys])request.onsuccess=read;
    if(owner)owner.onsuccess=read;
    expiryCursor.onsuccess=()=>{
      const cursor=expiryCursor.result;
      if(!cursor){read();return;}
      if(typeof cursor.key==='string')rememberExpiry(cursor.key,Number(cursor.value),false);
      cursor.continue();
    };
  });
}
function aad(record:Pick<DraftRecord,'schema'|'scope'|'firstSavedAt'|'expiresAt'|'revision'>){return encoder.encode(JSON.stringify([record.schema,record.scope,record.firstSavedAt,record.expiresAt,record.revision]));}
// A read-authorized caller can discover an old operation without enabling new
// recovery writes or creating a database when recovery is switched off.
export async function hasExistingDraft(scope:DraftScope):Promise<boolean>{
  const key=draftScopeKey(scope);
  if(!globalThis.isSecureContext||!globalThis.indexedDB)return false;
  if(!(await indexedDB.databases()).some(value=>value.name==='wecom-workbench-drafts-v1'))return false;
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('wecom-workbench-drafts-v1');
    request.onupgradeneeded=()=>{request.transaction?.abort();};
    request.onerror=()=>reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));
    request.onblocked=()=>reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));
    request.onsuccess=()=>{
      const db=request.result;if(!db.objectStoreNames.contains('drafts')||!db.objectStoreNames.contains('operations')){db.close();reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));return;}
      const login=loginFor(scope),transaction=db.transaction(['drafts','operations','control'],'readonly'),owner=scope.kind==='web-feedback'?null:transaction.objectStore('control').get(ownerKey(scope.principal)),draft=transaction.objectStore('drafts').getKey(key),operation=transaction.objectStore('operations').getKey(key);
      transaction.oncomplete=()=>{db.close();resolve((!owner||owner.result===login?.ref)&&(draft.result!==undefined||operation.result!==undefined));};
      transaction.onabort=()=>{db.close();reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));};transaction.onerror=()=>{};
    };
  });
}
// Keep the existing bounded stores, scope keys and AES additional data. The control row
// identifies the login that owns a principal's rows. A delayed tab cannot take ownership
// from a newer login without a fresh cookie proof followed by a compare-and-swap.
async function prepareLogin(login:DraftLogin){
  if(!login.current())throw new DraftError('DRAFT_IDENTITY_CHANGED');
  const db=await database();
  const owner:unknown=await new Promise((resolve,reject)=>{
    const tx=db.transaction('control'),read=tx.objectStore('control').get(ownerKey(login.principal));
    tx.oncomplete=()=>{db.close();resolve(read.result);};
    tx.onabort=()=>{db.close();reject(new DraftError('DRAFT_STORAGE_UNAVAILABLE'));};
  });
  if(!login.current())throw new DraftError('DRAFT_IDENTITY_CHANGED');
  if(owner===login.ref)return;
  if((owner!==undefined&&!await login.verify())||logins.get(login.principal)!==login||!login.current())throw new DraftError('DRAFT_IDENTITY_CHANGED');
  await changeDraftOwner({principal:login.principal,reason:'revoked'},false,owner,login.ref);
}
export async function openDraft(scope:DraftScope,{restore=true}:{restore?:boolean}={}):Promise<{handle:DraftHandle;text:string|null;expired:boolean}>{
  const login=loginFor(scope);
  if(login){
    login.ready??=prepareLogin(login).catch(error=>{delete login.ready;throw error;});
    await login.ready;
    if(loginFor(scope)!==login||!login.current())throw new DraftError('DRAFT_IDENTITY_CHANGED');
  }
  const key=draftScopeKey(scope),snapshot=await state(scope,value=>{const expired=value.expired.has(key);if(expired)value.control.delete(EXPIRED_MARKER+key);return {record:value.drafts.find(row=>row.scope===key)??null,operation:value.operations.find(row=>row.scope===key)??null,epoch:value.epoch,expired};});
  const handle:DraftHandle={scope,...(login?{session_ref:login.ref}:{}),record:snapshot.record,operation:snapshot.operation,epoch:snapshot.epoch};
  if(!snapshot.record||!restore)return {handle,text:null,expired:snapshot.expired};
  const record=snapshot.record;let plaintext:ArrayBuffer;
  try{plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv,additionalData:aad(record),tagLength:128},record.key,record.ciphertext);}
  catch{await removeSensitiveDraft(handle);return {handle,text:null,expired:false};}
  const valid=await state(handle,value=>value.epoch===handle.epoch&&value.drafts.some(row=>row.scope===key&&row.revision===record.revision));
  if(!valid)throw new DraftError('DRAFT_CHANGED');
  return {handle,text:new TextDecoder('utf-8',{fatal:true}).decode(plaintext),expired:false};
}
export async function saveDraft(handle:DraftHandle,text:string,{commandId,settledCommandId,prepared=false,preparedText,releasePrepared=false,claimPrepared=false}:{commandId?:string;settledCommandId?:string;prepared?:boolean;preparedText?:string;releasePrepared?:boolean;claimPrepared?:boolean}={}):Promise<DraftRecord>{
  const bytes=encoder.encode(text);if(bytes.byteLength>DRAFT_MAX_BYTES)throw new DraftError('DRAFT_TOO_LARGE');
  const previous=handle.record?.revision,firstSavedAt=handle.record?.firstSavedAt??Date.now(),expiresAt=firstSavedAt+DRAFT_TTL_MS,epoch=handle.epoch;
  if(Date.now()>=expiresAt)throw new DraftError('DRAFT_EXPIRED');
  if(commandId!==undefined&&!UUID.test(commandId))throw new DraftError('DRAFT_SCOPE_INVALID');
  const key=handle.record?.key??await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const metadata={schema:1 as const,scope:draftScopeKey(handle.scope),...handle.scope,firstSavedAt,expiresAt,revision:crypto.randomUUID()},iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(metadata),tagLength:128},key,bytes),record:DraftRecord={...metadata,iv,ciphertext,key};
  let payload:PreparedPayload|undefined;
  if(preparedText!==undefined){
    if(!prepared||!commandId)throw new DraftError('DRAFT_SCOPE_INVALID');
    const preparedBytes=encoder.encode(preparedText);if(preparedBytes.byteLength>DRAFT_MAX_BYTES)throw new DraftError('DRAFT_TOO_LARGE');
    const next={...metadata,revision:crypto.randomUUID()},nextIv=crypto.getRandomValues(new Uint8Array(12));
    payload={baseRevision:record.revision,revision:next.revision,iv:nextIv,ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv:nextIv,additionalData:aad(next),tagLength:128},key,preparedBytes)};
  }
  const committed=await state(handle,value=>{
    const current=value.drafts.find(row=>row.scope===record.scope),operation=value.operations.find(row=>row.scope===record.scope);
    if(current?.revision!==previous||Date.now()>=expiresAt)return {error:'DRAFT_CHANGED'};
    if(releasePrepared){
      // This only rewrites the exact surviving row. A revoked or newer draft is never recreated.
      if(!current||commandId||!settledCommandId||operation?.commandId!==settledCommandId||!operation.prepared)return {error:'DRAFT_CHANGED'};
    }else if(value.epoch!==epoch)return {error:'DRAFT_CHANGED'};
    if(operation&&operation.commandId!==commandId&&operation.commandId!==settledCommandId)return {error:'DRAFT_OPERATION_UNRESOLVED'};
    if(claimPrepared&&(!commandId||operation?.commandId!==commandId||!operation.prepared))return {error:'DRAFT_CHANGED'};
    if(!current&&value.drafts.length>=DRAFT_MAX_COUNT)return {error:'DRAFT_FULL'};
    if(commandId&&!operation&&value.operations.length>=DRAFT_MAX_COUNT)return {error:'DRAFT_OPERATION_FULL'};
    if(settledCommandId&&operation?.commandId===settledCommandId){value.operationStore.delete(record.scope);value.control.delete(preparedKey(record.scope,settledCommandId));}
    value.control.delete(EXPIRED_MARKER+record.scope);
    let nextOperation:OperationRecord|null=commandId?(operation?.commandId===commandId?operation:{scope:record.scope,...handle.scope,commandId,createdAt:Date.now(),...(prepared?{prepared:true as const}:{})}):null;
    if(nextOperation){
      if(prepared&&!operation)value.control.put(payload??true,preparedKey(record.scope,nextOperation.commandId));
      if(claimPrepared){
        value.control.delete(preparedKey(record.scope,nextOperation.commandId));
        const {prepared:_prepared,...claimed}=nextOperation;nextOperation=claimed;
      }
      // Keep preparation state and encrypted command payload in control, separate from the opaque operation row.
      const {prepared:_prepared,...compatible}=nextOperation;value.operationStore.put(compatible);
    }
    value.draftStore.put(record);
    return {operation:nextOperation,started:Boolean(!operation&&commandId),settled:Boolean(settledCommandId&&operation?.commandId===settledCommandId)};
  });
  if('error' in committed)throw new DraftError(committed.error);
  handle.record=record;handle.operation=committed.operation;
  // Notify peer pages when an operation starts or releases its editable draft.
  if(committed.started)publishToOtherTabs({...handle.scope,...(handle.session_ref?{session_ref:handle.session_ref}:{}),reason:'released'});
  if(committed.settled)publishToOtherTabs({...handle.scope,...(handle.session_ref?{session_ref:handle.session_ref}:{}),reason:'released'});
  return record;
}
// The caller must freshly authorize its own scope. This only refreshes a still-existing
// unchanged row's in-memory fence; cleared/expired rows and newer tab writes stay fenced.
export async function rebaseDraft(handle:DraftHandle):Promise<void>{
  const key=draftScopeKey(handle.scope),record=handle.record,operation=handle.operation;
  if(!record||record.scope!==key||record.expiresAt<=Date.now())throw new DraftError('DRAFT_CHANGED');
  const epoch=await state(handle,value=>{
    const current=value.drafts.find(row=>row.scope===key),pending=value.operations.find(row=>row.scope===key)??null;
    if(!current||current.scope!==record.scope||current.revision!==record.revision||current.firstSavedAt!==record.firstSavedAt||current.expiresAt!==record.expiresAt||current.expiresAt<=Date.now()
      ||(operation===null?pending!==null:!pending||pending.scope!==operation.scope||pending.commandId!==operation.commandId||pending.createdAt!==operation.createdAt||pending.prepared!==operation.prepared))throw new DraftError('DRAFT_CHANGED');
    return value.epoch;
  });
  if(handle.record!==record||handle.operation!==operation)throw new DraftError('DRAFT_CHANGED');
  handle.epoch=epoch;
}
// Only a caller that observed a blank form before an unrelated settlement and
// freshly authorized that scope may use this. No private copy is recreated here.
export async function refreshEmptyDraft(handle:DraftHandle):Promise<void>{
  const key=draftScopeKey(handle.scope),previousEpoch=handle.epoch;
  if(handle.record!==null||handle.operation!==null)throw new DraftError('DRAFT_CHANGED');
  const epoch=await state(handle,value=>{
    if(value.drafts.some(row=>row.scope===key)||value.operations.some(row=>row.scope===key))throw new DraftError('DRAFT_CHANGED');
    return value.epoch;
  });
  if(handle.record!==null||handle.operation!==null||handle.epoch!==previousEpoch)throw new DraftError('DRAFT_CHANGED');
  handle.epoch=epoch;
}
export async function removeSensitiveDraft(handle:DraftHandle,reason:DraftInvalidation['reason']='expired',options:{requireMatchingRevision?:boolean;requireMatchingOperation?:boolean}={}):Promise<void>{
  const key=draftScopeKey(handle.scope),revision=handle.record?.revision;
  const next=await state(handle,value=>{const current=value.drafts.find(row=>row.scope===key);
    // A revision-scoped caller must not broadcast old authority loss over a newer tab's row.
    // Existing expiry/discard callers retain their original default policy.
    if(options.requireMatchingRevision&&(!current||current.revision!==revision))throw new DraftError('DRAFT_CHANGED');
    const operation=value.operations.find(row=>row.scope===key)??null;
    if(options.requireMatchingOperation&&(operation?.commandId??null)!==(handle.operation?.commandId??null))throw new DraftError('DRAFT_CHANGED');
    if(current&&current.revision===revision){value.draftStore.delete(key);if(operation?.prepared)value.control.put(true,preparedKey(key,operation.commandId));value.epoch=crypto.randomUUID();value.control.put(value.epoch,'epoch');}return {epoch:value.epoch,operation};});
  handle.record=null;handle.epoch=next.epoch;handle.operation=next.operation;
  publish({...handle.scope,...(handle.session_ref?{session_ref:handle.session_ref}:{}),reason});
}
// A delayed purpose-specific failure must not broadcast loss of access to the whole item.
export async function removeOwnedSensitiveDraft(handle:DraftHandle|null|undefined):Promise<void>{
  if(handle?.record)await removeSensitiveDraft({...handle},'discard',{requireMatchingRevision:true,requireMatchingOperation:true});
}
export async function settleDraft(handle:DraftHandle,commandId:string,revision?:string,options:{notifyLocal?:boolean}={}):Promise<void>{
  const key=draftScopeKey(handle.scope);
  const next=await state(handle,value=>{
    const current=value.drafts.find(row=>row.scope===key),operation=value.operations.find(row=>row.scope===key);
    const removed=operation?.commandId===commandId&&(!current||current.revision===revision);
    if(removed){value.operationStore.delete(key);value.control.delete(preparedKey(key,commandId));if(current)value.draftStore.delete(key);value.epoch=crypto.randomUUID();value.control.put(value.epoch,'epoch');}
    return {epoch:value.epoch,record:removed?null:current??null,operation:removed?null:operation??null,removed};
  });
  handle.record=next.record;handle.operation=next.operation;handle.epoch=next.epoch;
  if(next.removed){const event={...handle.scope,...(handle.session_ref?{session_ref:handle.session_ref}:{}),reason:'settled' as const};if(options.notifyLocal===false)publishToOtherTabs(event);else publish(event);}
}
// Before a restored reply can be sent, it gives up the original page's right to cancel its preparation.
export async function claimDraftReplay(scope:DraftScope,commandId:string,handle?:DraftHandle):Promise<boolean>{
  const key=draftScopeKey(scope);
  const result=await state(handle??scope,value=>{
    const operation=value.operations.find(row=>row.scope===key)??null,current=value.drafts.find(row=>row.scope===key)??null;
    const next:{ok:boolean;record:DraftRecord|null;operation:OperationRecord|null;epoch:string}={ok:operation?.commandId===commandId,record:current,operation,epoch:value.epoch};
    if(!next.ok||!operation?.prepared)return next;
    const marker=preparedKey(key,commandId),request=value.control.get(marker);
    request.onsuccess=()=>{
      const staged=current?preparedRecord(request.result,current):null;
      if(request.result!==true&&!staged){next.ok=false;return;}
      if(staged){value.draftStore.put(staged);next.record=staged;}
      const {prepared:_prepared,...claimed}=operation;next.operation=claimed;
      value.control.delete(marker);
    };
    return next;
  });
  if(result.ok&&handle&&draftScopeKey(handle.scope)===key){handle.record=result.record;handle.operation=result.operation;handle.epoch=result.epoch;}
  return result.ok;
}

// Only the original preparation calls this, before it dispatches. A replay can claim the same number in another tab.
export async function releaseUnsentOperation(handle:DraftHandle,commandId:string,text:string):Promise<void>{
  const {scope}=handle,key=draftScopeKey(scope);
  if(!text){
    const next=await state(handle,value=>{
      const current=value.drafts.find(row=>row.scope===key),operation=value.operations.find(row=>row.scope===key);
      const removed=Boolean(operation?.commandId===commandId&&operation.prepared&&(!current||current.revision===handle.record?.revision));
      const epochChanged=Boolean(removed&&current);
      if(removed){
        value.operationStore.delete(key);
        value.control.delete(preparedKey(key,commandId));
        if(current){value.draftStore.delete(key);value.epoch=crypto.randomUUID();value.control.put(value.epoch,'epoch');}
      }
      return {removed,epochChanged,record:removed?null:current??null,operation:removed?null:operation??null,epoch:value.epoch};
    });
    handle.record=next.record;handle.operation=next.operation;handle.epoch=next.epoch;
    if(next.removed)publishReleased(handle,true,next.epochChanged);
    return;
  }
  if(handle.record&&handle.operation?.commandId===commandId&&handle.operation.prepared){
    try{
      await saveDraft(handle,text,{settledCommandId:commandId,releasePrepared:true});
      publishReleased(handle,false);
      return;
    }catch(error){
      if(!(error instanceof DraftError)||!['DRAFT_CHANGED','DRAFT_EXPIRED'].includes(error.message))throw error;
    }
  }
  // The draft may have been cleared during preparation. Do not recreate it or change other scopes' save generation.
  const removed=await state(handle,value=>{
    const operation=value.operations.find(row=>row.scope===key);
    if(value.drafts.some(row=>row.scope===key)||operation?.commandId!==commandId||!operation.prepared)return false;
    value.operationStore.delete(key);
    value.control.delete(preparedKey(key,commandId));
    return true;
  });
  if(removed)publishReleased(handle,true);
}
export async function purgeDrafts(filter:DraftInvalidation,{preserveOperations=false}:{preserveOperations?:boolean}={}):Promise<void>{
  if(!invalidation(filter))throw new DraftError('DRAFT_SCOPE_INVALID');
  filter=sessionEvent(filter);
  const sessionWide=!filter.kind&&!filter.id&&!filter.purpose;
  if(sessionWide)publishToOtherTabs(filter);
  if(!globalThis.indexedDB?.databases)throw new DraftError('DRAFT_STORAGE_UNAVAILABLE');
  if(!(await indexedDB.databases()).some(db=>db.name==='wecom-workbench-drafts-v1'))return;
  const changed=await changeDraftOwner(filter,preserveOperations,filter.session_ref);
  if(changed&&!sessionWide)publish(filter);
}
async function changeDraftOwner(filter:DraftInvalidation,preserveOperations:boolean,expected:unknown,replacement?:string){
  const db=await database();
  return new Promise<boolean>((resolve,reject)=>{
    const tx=db.transaction(['drafts','operations','control'],'readwrite'),control=tx.objectStore('control');
    let failure:unknown,changed=false;
    tx.oncomplete=()=>{db.close();resolve(changed);};tx.onabort=()=>{db.close();reject(failure??new DraftError('DRAFT_STORAGE_UNAVAILABLE'));};tx.onerror=()=>{};
    const owner=control.get(ownerKey(filter.principal));
    owner.onsuccess=()=>{
      if(owner.result!==expected){
        if(replacement&&owner.result!==replacement){failure=new DraftError('DRAFT_CHANGED');tx.abort();}
        return;
      }
      changed=true;
      if(replacement)control.put(replacement,ownerKey(filter.principal));
      const quarantine=Boolean(replacement)&&expected===undefined;
      const discardLegacy=filter.reason==='logout'||filter.reason==='logout-unknown';
      const clearOwner=!replacement&&!filter.kind&&!filter.id&&!filter.purpose;
      if(clearOwner)control.delete(ownerKey(filter.principal));
      for(const name of preserveOperations?['drafts']:['drafts','operations']){
        const store=tx.objectStore(name),rows=store.getAll(undefined,21),keys=store.getAllKeys(undefined,21);let remaining=2;
        const loaded=()=>{if(--remaining)return;try{if(rows.result.length>20)throw new DraftError('DRAFT_STORAGE_UNAVAILABLE');for(const [index,row] of (rows.result as unknown[]).entries()){
          const key=keys.result[index],scope=scopeFromKey(key);
          if(typeof key!=='string'||!scope||!matchesDraft(filter,scope))continue;
          if(key.startsWith(LEGACY)&&!discardLegacy)continue;
          if(quarantine)store.put({...object(row),scope:legacyKey(key)});
          store.delete(key);
        }}catch(error){failure=error;tx.abort();}};rows.onsuccess=loaded;keys.onsuccess=loaded;
      }
      const controlKeys=control.getAllKeys();
      // Expiry markers name their scope; a purge removes the ones it covers, so no scope key outlives its drafts.
      controlKeys.onsuccess=()=>{for(const key of controlKeys.result){
        if(typeof key!=='string'||!key.startsWith(EXPIRED_MARKER)&&!key.startsWith(PREPARED_MARKER))continue;
        try{
          const expired=key.startsWith(EXPIRED_MARKER);
          const parts:unknown=expired?[key.slice(EXPIRED_MARKER.length)]:JSON.parse(key.slice(PREPARED_MARKER.length));
          if(!Array.isArray(parts)||typeof parts[0]!=='string')continue;
          const scope=parts[0],legacy=scope.startsWith(LEGACY);
          if(legacy&&!discardLegacy)continue;
          const target=scopeFromKey(scope);
          if(!target||!matchesDraft(filter,target))continue;
          if(!expired&&typeof parts[1]!=='string')continue;
          if(quarantine){
            const moved=expired?EXPIRED_MARKER+legacyKey(scope):preparedKey(legacyKey(scope),parts[1]);
            const prior=control.get(key);
            prior.onsuccess=()=>{control.put(prior.result,moved);};
          }
          control.delete(key);
        }catch{control.delete(key);}
      }};
      control.put(crypto.randomUUID(),'epoch');
    };
  });
}
