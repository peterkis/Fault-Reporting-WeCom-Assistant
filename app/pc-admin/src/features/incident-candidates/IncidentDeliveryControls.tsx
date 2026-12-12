import {Button as HButton} from '../../design/components/Button/Button';
import {label,sendEffectLabels} from './labels';
import {useSeenLabels} from '../../app/SeenLabels';
import {Checkbox as HCheckbox,Form as HForm,ListBox} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {ApiError,captureWorkbenchRead,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal} from '../../api/client';
import {clearSessionAuthorization,clearSessionView} from '../../app/authorization';
import {DraftError,matchesDraft,purgeDrafts,subscribeDrafts} from '../drafts/encrypted-drafts';
import {incidentDeliveryApi,IncidentDeliveryCommandRefusal,IncidentDeliverySessionRejected} from './delivery-control-client';
import {useIncidentDeliveryDraft,EMPTY_INCIDENT_DELIVERY_DRAFT} from './use-incident-delivery-draft';
import type {IncidentDeliveryDraftValue} from './use-incident-delivery-draft';
import type {IncidentResult} from './client';
import {decodeIncidentDeliveryOperation,matchesIncidentDeliveryResult} from '../../contracts/workbench-incident-delivery-browser-contracts.mjs';
import type {IncidentDeliveryOperation,IncidentDeliveryPurpose,IncidentDeliveryResolution,IncidentDeliveryStatus,IncidentDeliverySideEffect,IncidentDeliveryControlResult} from '../../contracts/workbench-incident-delivery-browser-contracts.mjs';
import {DiagnosticCopy,operationHint} from '../../app/DiagnosticCopy';

export interface IncidentDeliveryRoute {deliveryId:string;status:IncidentDeliveryStatus;effect:IncidentDeliverySideEffect;attemptCount:number;label:string}
type State='idle'|'preparing'|'submitting'|'reading'|'checking'|'unknown'|'failed'|'committed'|'denied';
class ControlDisabled extends Error {}
const resolutions:readonly IncidentDeliveryResolution[]=['CONFIRMED_SENT','CONFIRMED_NOT_SENT_REQUEUE','CANCEL'];
const resolutionLabels:Record<IncidentDeliveryResolution,string>={CONFIRMED_SENT:'核对确认已发送，记录结果',CONFIRMED_NOT_SENT_REQUEUE:'核对确认未发送，重新排队',CANCEL:'取消后续处理，保留结果未知事实'};
const reasonLabels={OPERATOR_CONFIRMED_NOT_ATTEMPTED:'已核实此路确定未发送',OPERATOR_VERIFIED_DELIVERY:'已完成此路发送结果核对',OPERATOR_CANCEL_UNKNOWN_DELIVERY:'结束此路后续处理，结果仍未知'};
const statusLabels:Record<IncidentDeliveryStatus,string>={PENDING:'待发送',LEASED:'已领取待发送',SENDING:'发送中',SENT:'已发送',RECONCILIATION_REQUIRED:'结果未知待核对',DEAD_LETTER:'发送失败',CANCELLED:'已取消'};
const unavailable=(error:unknown)=>error instanceof ApiError&&[401,403,404].includes(error.status);
function identity(principal:Principal){return JSON.stringify([principal.principal_id,principal.csrf_token,principal.authorization_revision,principal.expires_epoch_ms,[...principal.roles].sort(),principal.incident_delivery_control_enabled,principal.incident_delivery_control_draft_recovery_enabled]);}
export function IncidentDeliveryControls({principal,detail,purpose,routes,readReady,otherBlocked,onBlockedChange,onChanged}:{principal:Principal;detail:IncidentResult;purpose:IncidentDeliveryPurpose;routes:readonly IncidentDeliveryRoute[];readReady:boolean;otherBlocked:boolean;onBlockedChange:(blocked:boolean)=>void;onChanged:()=>void}){
 const client=useQueryClient(),incidentId=detail.id,queryPrefix=['incident-delivery-control',principal.principal_id,incidentId,purpose];
 const [value,setValue]=useState<IncidentDeliveryDraftValue>(EMPTY_INCIDENT_DELIVERY_DRAFT),[pending,setPending]=useState<IncidentDeliveryOperation|null>(null),[opaque,setOpaque]=useState<string|null>(null),[cleanupPending,setCleanupPending]=useState(false);
 const [state,setState]=useState<State>('idle'),[message,setMessage,messageRevision]=useFeedbackState(''),[confirmed,setConfirmed]=useState(false),[checked,setChecked]=useState(false),[needsRead,setNeedsRead]=useState(false),[revoked,setRevoked]=useState(false),[result,setResult]=useState<IncidentDeliveryControlResult|null>(null);
 const request=useRef<AbortController|null>(null),generation=useRef(0),settling=useRef(false),clearRequested=useRef(false),known=useRef(false),knownFailed=useRef(false),outcomeFor=useRef<string|null>(null),requestFor=useRef<string|null>(null),shownOperation=useRef<string|null>(null),currentIdentity=useRef(identity(principal)),latestAction=useRef(value.action);currentIdentity.current=identity(principal);latestAction.current=pending?.action??value.action;
 const selected=routes.find(route=>route.deliveryId===value.deliveryId);
 // Codex review: a kept channel off the loaded list is named from when it was seen; resending the original needs it in the list.
 const offPage=useSeenLabels(routes.map(route=>[route.deliveryId,String(route.label)+' · 尾号 '+route.deliveryId.slice(-8)] as const));
 const authority=principal.authorization_revision??[...principal.roles].sort().join('|');
 const capability=useQuery({queryKey:[...queryPrefix,'capability',authority,principal.incident_delivery_control_enabled,value.deliveryId],enabled:Boolean(readReady&&value.deliveryId&&!revoked),queryFn:({signal})=>incidentDeliveryApi.control({incidentId,deliveryId:value.deliveryId??'',purpose},signal),retry:false,gcTime:0});
 const clearSensitive=()=>{setValue(EMPTY_INCIDENT_DELIVERY_DRAFT);setPending(null);setConfirmed(false);setChecked(false);};
 function revoke(error:unknown,purge=true){
  generation.current++;request.current?.abort();request.current=null;clearSensitive();setOpaque(null);setResult(null);setRevoked(true);setNeedsRead(true);setState('denied');setMessage('你已不能操作此公共故障的通知，输入已隐藏。');
  void client.cancelQueries({queryKey:queryPrefix},{revert:false});client.removeQueries({queryKey:queryPrefix});
  if(error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED')void clearSessionAuthorization(client,principal.principal_id,undefined,'revoked');
  else if(error instanceof IncidentDeliverySessionRejected)void clearSessionAuthorization(client,principal.principal_id,403,'revoked');
  else if(error instanceof ApiError&&error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');
  else if(purge)void purgeDrafts({principal:principal.principal_id,kind:'incident',id:incidentId,purpose:purpose==='INCIDENT_LIFECYCLE'?'incident-delivery-lifecycle':'incident-delivery-public-progress',reason:'revoked'}).catch(()=>setMessage('当前内容已停止展示；本地恢复清理尚未确认，禁止新提交。'));
  onChanged();
 }
 function authorityFailure(error:unknown){
  if(unavailable(error)||error instanceof DraftError&&['DRAFT_IDENTITY_CHANGED','DRAFT_ACTION_REVOKED'].includes(error.message)){revoke(error);return;}
  setNeedsRead(true);
  if(originalId)setState(known.current?'committed':'unknown');
  setMessage(originalId?'草稿暂未恢复：本机草稿暂时读不到，当前输入可能还没保存，离开或刷新页面可能丢失。请先自行留存需要的内容，再重新打开详情或刷新页面。':'恢复或授权读取尚未完成，输入保留；请重新读取后确认。');
 }
 function requirePrincipal(fresh:Principal,startIdentity:string){
  if(fresh.principal_id!==principal.principal_id)throw new DraftError('DRAFT_IDENTITY_CHANGED');
  if(currentIdentity.current!==startIdentity)throw new DOMException('INCIDENT_DELIVERY_REPLACED','AbortError');
  client.setQueryData(['session'],fresh);
  if(identity(fresh)!==startIdentity)throw new DOMException('AUTHORIZATION_EPOCH_CHANGED','AbortError');
 }
 async function authorizeDraft(signal:AbortSignal,copy?:{value:IncidentDeliveryDraftValue;pending:IncidentDeliveryOperation|null}){
  const deliveryId=copy?.pending?.deliveryId??copy?.value.deliveryId??null,action=copy?.pending?.action??copy?.value.action??'';
  const startIdentity=currentIdentity.current,current=captureWorkbenchRead(signal),read=await incidentDeliveryApi.context(incidentId,purpose,deliveryId,signal);current();requirePrincipal(read.principal,startIdentity);
  if(!read.principal.incident_delivery_control_enabled||!read.principal.incident_delivery_control_draft_recovery_enabled)return false;
  // Opening a blank handle is preliminary. onRestore separately checks its
  // decoded selected route before displaying private input. Rebase receives
  // the exact captured copy that this queued write would save.
  if(!deliveryId)return true;
  const cap=read.capability;return Boolean(cap&&!cap.disabled&&cap.receipt_read&&(action==='RETRY'?cap.retry_authorized:action==='RECONCILE'?cap.reconcile_authorized:true));
 }
 const draft=useIncidentDeliveryDraft({principal,incidentId,purpose,readReady,writeReady:!revoked&&readReady&&capability.data?.receipt_read===true,value,pending,authorize:authorizeDraft,onAuthorityFailure:authorityFailure,
  onRestore:async(copy,signal)=>{
   const startIdentity=currentIdentity.current,token=generation.current,current=captureWorkbenchRead(signal);
   const read=await incidentDeliveryApi.context(incidentId,purpose,copy.value.deliveryId,signal);current();requirePrincipal(read.principal,startIdentity);
   if(token!==generation.current||signal.aborted)throw new DOMException('INCIDENT_DELIVERY_REPLACED','AbortError');
   if(!read.principal.incident_delivery_control_enabled||!read.principal.incident_delivery_control_draft_recovery_enabled||!read.capability?.receipt_read)throw new DraftError('DRAFT_ACTION_REVOKED');
   // Restoration never checks or settles an original receipt automatically.
   // Current action authority permits the original body; current state availability
   // controls only a new intent and does not revoke an existing UUID.
   const actionAllowed=copy.value.action==='RETRY'?read.capability.retry_authorized:copy.value.action==='RECONCILE'?read.capability.reconcile_authorized:true;
   if(!actionAllowed){
    if(copy.pending){clearSensitive();setOpaque(copy.pending.body.client_command_id);setState('unknown');setNeedsRead(true);setMessage('上次的内容已不完整，不能重新提交。点击「核对结果」。');return;}
    throw new DraftError('DRAFT_ACTION_REVOKED');
   }
   setValue(copy.value);setPending(copy.pending);setConfirmed(false);setChecked(false);setNeedsRead(true);
   if(copy.pending){setOpaque(copy.pending.body.client_command_id);setState('unknown');setMessage('已找回上次的通知内容。先点击「核对结果」，不会自动发送。');}
  },
  onOperation:(id,preserveInput)=>{if(settling.current)return;if(outcomeFor.current!==null&&outcomeFor.current!==id){known.current=false;knownFailed.current=false;outcomeFor.current=null;setCleanupPending(false);setResult(null);}
   // Codex review: a request still running for the previous operation is cancelled, so its result cannot be written for this one.
   if(request.current&&requestFor.current!==null&&requestFor.current!==id){generation.current++;request.current.abort();request.current=null;}// Codex review: any real switch of operation drops the earlier channel and input, with or without an earlier pending command, so
   // the next lookup reads only the new operation's facts.
   if(!preserveInput&&(pending&&pending.body.client_command_id!==id||shownOperation.current!==null&&shownOperation.current!==id))clearSensitive();setOpaque(id);setState(known.current?'committed':'unknown');setNeedsRead(true);setChecked(false);setMessage(known.current?'原操作已确认提交；本地清理仍须只读核对。':'原通知操作仍待核对；完整正文不可用，只能只读核对原操作。');},
  onOperationCleared:conflict=>{generation.current++;request.current?.abort();request.current=null;requestFor.current=null;known.current=false;knownFailed.current=false;outcomeFor.current=null;setOpaque(null);setPending(null);setCleanupPending(false);setState('idle');setNeedsRead(true);setMessage(conflict?'本页输入未保存，请先自行留存。':'上次操作已结束，可继续处理。');},
  onSensitiveClear:()=>{if(!settling.current){clearSensitive();if(clearRequested.current){clearRequested.current=false;setState('idle');setMessage('已清空输入和草稿。');}}}
 });
 const originalId=draft.operationId??opaque??pending?.body.client_command_id,busy=['preparing','submitting','reading','checking'].includes(state),hasInput=Boolean(value.deliveryId||value.action||value.reason||value.version),blocked=busy||Boolean(originalId)||hasInput||draft.restoring;shownOperation.current=originalId??null;
 useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
 useEffect(()=>()=>{generation.current++;request.current?.abort();request.current=null;
  const active=client.getQueryData<Principal>(['session']),action=latestAction.current;
  // A trusted current bootstrap may remove this role while the parent hides
  // the section. This is a negative fence, never a permission grant.
  if(active?.principal_id===principal.principal_id&&(!active.roles.some(role=>role==='ADMIN'||role==='DISPATCHER')||action==='RECONCILE'&&!active.roles.includes('ADMIN')))void purgeDrafts({principal:principal.principal_id,kind:'incident',id:incidentId,purpose:purpose==='INCIDENT_LIFECYCLE'?'incident-delivery-lifecycle':'incident-delivery-public-progress',reason:'revoked'}).catch(()=>{});
 },[]);
 useEffect(()=>{
  generation.current++;request.current?.abort();request.current=null;setConfirmed(false);setChecked(false);setNeedsRead(true);
  if((pending?.action??value.action)==='RECONCILE'&&!principal.roles.includes('ADMIN')||(pending?.action??value.action)==='RETRY'&&!principal.roles.some(role=>role==='ADMIN'||role==='DISPATCHER')){revoke(new ApiError(403,'AUTHORIZATION_REJECTED'));return;}
  if(originalId){if(!principal.incident_delivery_control_enabled){setPending(null);setOpaque(originalId);}setState(known.current?'committed':'unknown');setMessage('你的权限有变化。先点击「核对结果」，再继续操作。');}
  const token=generation.current,startIdentity=currentIdentity.current;
  void client.cancelQueries({queryKey:queryPrefix},{revert:false}).then(()=>{
   if(value.deliveryId&&readReady&&!revoked&&token===generation.current&&currentIdentity.current===startIdentity)void capability.refetch();
  });
 },[identity(principal)]);
 useEffect(()=>{if(unavailable(capability.error))revoke(capability.error);},[capability.error]);
 useEffect(()=>{
  // This is the first explicit selection's capture. A later GET, SSE, restore,
  // or replay never replaces an already captured attempt.
  if(!value.deliveryId||value.attemptCount!==null||originalId||busy||revoked||capability.isFetching||capability.isError||!capability.data)return;
  const count=capability.data.attempt_count;setValue(input=>input.deliveryId===capability.data?.delivery_id&&input.attemptCount===null?{...input,attemptCount:count}:input);
 },[capability.data,capability.isFetching,capability.isError,value.deliveryId,value.attemptCount,originalId,busy,revoked]);
 useEffect(()=>{
  if(busy||revoked||capability.isFetching||!capability.data||!value.deliveryId)return;
  if(!capability.data.receipt_read){revoke(new ApiError(403,'AUTHORIZATION_REJECTED'));return;}
  if(!pending)return;
  const permitted=pending.action==='RETRY'?capability.data.retry_authorized:capability.data.reconcile_authorized;
  if(!permitted){setOpaque(pending.body.client_command_id);clearSensitive();setState(known.current?'committed':'unknown');setChecked(false);setNeedsRead(true);setMessage('上次的内容已不完整，不能重新提交。点击「核对结果」。');void draft.discard();}
 },[capability.data,capability.isFetching,busy,revoked,value.deliveryId]);

 useEffect(()=>{
  if(!pending)return;
  const timer=setTimeout(()=>{generation.current++;request.current?.abort();request.current=null;setOpaque(pending.body.client_command_id);clearSensitive();setState(known.current?'committed':'unknown');setMessage('上次的输入已过期，只能查看结果。点击「核对结果」。');},draft.ttl);
  return()=>clearTimeout(timer);
 },[pending?.body.client_command_id]);
 useEffect(()=>{
  if(!blocked)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[blocked]);
 useEffect(()=>{
  if(!principal.incident_delivery_control_enabled&&!originalId&&!draft.existing)return;
  try{return subscribeDrafts(event=>{
   if(event.principal!==principal.principal_id||client.getQueryData<Principal>(['session'])?.principal_id!==principal.principal_id)return;
   if(event.reason==='logout'||event.reason==='logout-unknown'){generation.current++;request.current?.abort();clearSensitive();setOpaque(null);setResult(null);clearSessionView(client,undefined,'登录已过期，请重新登录。');}
   else if(event.reason==='revoked'&&matchesDraft(event,draft.scope))revoke(new DraftError('DRAFT_ACTION_REVOKED'),false);
  });}catch(error){if(!(error instanceof DraftError&&error.message==='DRAFT_STORAGE_UNAVAILABLE'))throw error;}
 },[principal.principal_id,incidentId,purpose,principal.incident_delivery_control_enabled,originalId,draft.existing]);
 function startRequest(next:State){
  const controller=new AbortController(),token=++generation.current,startIdentity=currentIdentity.current,read=captureWorkbenchRead(controller.signal);request.current=controller;requestFor.current=null;setState(next);
  const current=()=>{read();const active=client.getQueryData<Principal>(['session']);if(request.current!==controller||generation.current!==token||currentIdentity.current!==startIdentity||!active||identity(active)!==startIdentity)throw new DOMException('INCIDENT_DELIVERY_REPLACED','AbortError');};
  return {controller,current,startIdentity};
 }
 async function readCurrent(deliveryId:string|null,controller:AbortController,current:()=>void,startIdentity:string){
  const fresh=await incidentDeliveryApi.context(incidentId,purpose,deliveryId,controller.signal);current();requirePrincipal(fresh.principal,startIdentity);current();
  client.setQueryData(['incident-result',principal.principal_id,incidentId,'standalone'],fresh.incident);
  if(fresh.capability&&deliveryId===value.deliveryId)client.setQueryData([...queryPrefix,'capability',authority,principal.incident_delivery_control_enabled,deliveryId],fresh.capability);
  return fresh;
 }
 function adoptReplacement(commandId:string){
  const replaced=draft.currentOperation();
  if(!replaced||replaced===commandId)return false;
  known.current=false;knownFailed.current=false;outcomeFor.current=null;setResult(null);
   if(!draft.hasRetainedInput())clearSensitive();else setPending(null);setCleanupPending(false);setOpaque(replaced);setState('unknown');setNeedsRead(true);
  setMessage('另一个页面已开始新的通知操作，这里的结果不再适用。点击「核对结果」查看新操作。');
  return true;
 }
 async function terminal(commandId:string,receiptResult:IncidentDeliveryControlResult|null,deliveryId:string|null,controller:AbortController,current:()=>void,startIdentity:string){
  // Codex review: a confirmed failure is kept apart from the screen state, like a confirmed commit, so the hint never loses it.
  // Codex review: the confirmed outcome and its cleanup belong to this operation number only.
  if(outcomeFor.current!==commandId){known.current=false;knownFailed.current=false;outcomeFor.current=commandId;}
  if(receiptResult){known.current=true;knownFailed.current=false;setResult(receiptResult);}else if(!known.current)knownFailed.current=true;
  // A successful POST followed by a failed GET keeps the original intent. Only
  // a current read and an exact terminal receipt allow the local barrier to clear.
  try{
   await readCurrent(receiptResult?.delivery_id??deliveryId,controller,current,startIdentity);current();
   settling.current=true;let cleaned=false;
    const preserveInput=draft.hasRetainedInput()||receiptResult===null&&deliveryId!==null&&value.deliveryId===deliveryId;
   try{
    cleaned=receiptResult
      ?await draft.success(commandId,preserveInput)
      :await draft.knownFailure(commandId,!pending,{signal:controller.signal,requireCurrent:current,notifyLocal:false,notifyReplacement:false});
   }finally{settling.current=false;}
   current();
   if(adoptReplacement(commandId))return;
   setPending(null);setChecked(false);setConfirmed(false);setOpaque(cleaned?null:commandId);setCleanupPending(!cleaned);
   if(!cleaned){setState(receiptResult?'committed':'failed');setMessage((receiptResult?'已提交；':'上次操作没有成功；')+'草稿未能清空：为避免重复提交，暂时只能查看。点击「核对结果」再次清除。');return;}
    if(receiptResult){setResult(receiptResult);if(!preserveInput)clearSensitive();setState('committed');setNeedsRead(false);setMessage('本路操作已确认提交；当前权限和公共故障已重新读取，各路结果分别刷新。确认发送不代表报修人已读。'+(preserveInput?' 本页独立输入已保留，请先自行留存。':''));}
   else{
    if(!preserveInput)clearSensitive();
    setState('failed');setNeedsRead(preserveInput);
    setMessage(preserveInput?'上次操作没有成功，输入还在。点击「使用最新内容」后重试。':'上次操作没有成功。请选择通知渠道后再操作。');
   }
   onChanged();
  }catch(error){
   if(controller.signal.aborted||request.current!==controller)return;
   try{current();}catch{return;}
   if(unavailable(error)||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED'){revoke(error);return;}
   setOpaque(commandId);setState(receiptResult?'committed':'failed');setChecked(false);setNeedsRead(true);setMessage(receiptResult?'已提交。最新内容还没加载完，点击「核对结果」。':'上次操作没有成功。最新内容还没加载完，点击「核对结果」。');
  }
 }
 async function send(operation:IncidentDeliveryOperation,replay=false){
  if(request.current)return;
  const {controller,current,startIdentity}=startRequest('preparing');let dispatched=false;requestFor.current=operation.body.client_command_id;
  if(!replay)knownFailed.current=false;
  setPending(operation);setOpaque(operation.body.client_command_id);setResult(null);
  try{
   const fresh=await readCurrent(operation.deliveryId,controller,current,startIdentity);current();
   if(!fresh.principal.incident_delivery_control_enabled||fresh.capability?.disabled)throw new ControlDisabled();
   if(!fresh.capability||(operation.action==='RETRY'?!fresh.capability.retry_authorized:!fresh.capability.reconcile_authorized))throw new ApiError(403,'AUTHORIZATION_REJECTED');
   if(!replay&&(operation.action==='RETRY'?!fresh.capability.retry:!fresh.capability.reconcile))throw new ApiError(409,'P2_012_VERSION_CONFLICT');
   if(!replay&&(fresh.incident.row_version!==operation.body.expected_row_version||fresh.capability.attempt_count!==operation.body.expected_delivery_attempt_count))throw new ApiError(409,'P2_012_VERSION_CONFLICT');
   if(!workbenchTransportWritable()||!navigator.onLine||!fresh.principal.csrf_token)throw new ApiError(503,'WORKBENCH_OFFLINE');
   if(!replay)await draft.prepare(operation);current();dispatched=true;setState('submitting');setMessage(replay?'正在明确重放同一原通知操作…':'正在提交本路明确通知操作…');
   const acknowledged=await incidentDeliveryApi.perform(operation,fresh.principal.csrf_token,controller.signal);current();
   await terminal(operation.body.client_command_id,acknowledged,operation.deliveryId,controller,current,startIdentity);
  }catch(error){
   if(controller.signal.aborted||request.current!==controller)return;
   try{current();}catch{return;}
   if(unavailable(error)||error instanceof DraftError&&['DRAFT_IDENTITY_CHANGED','DRAFT_ACTION_REVOKED'].includes(error.message)){revoke(error);return;}
   if(error instanceof ControlDisabled){if(replay||dispatched){setOpaque(operation.body.client_command_id);clearSensitive();setState('unknown');setMessage('通知控制当前关闭；原操作保留，仅可只读核对，不会新提交。');}else{setPending(null);setOpaque(null);setState('failed');setNeedsRead(true);setMessage('通知控制当前关闭，本次尚未发送。');}return;}
   if(error instanceof IncidentDeliveryCommandRefusal){await terminal(operation.body.client_command_id,null,operation.deliveryId,controller,current,startIdentity);return;}
   if(!dispatched&&!replay){settling.current=true;let cleaned=false;try{cleaned=await draft.success(operation.body.client_command_id,true);}finally{settling.current=false;}try{current();}catch{return;}if(adoptReplacement(operation.body.client_command_id))return;setPending(null);setOpaque(cleaned?null:operation.body.client_command_id);setCleanupPending(!cleaned);setState(cleaned?'failed':'unknown');setNeedsRead(true);setMessage(cleaned?'本次尚未发送：'+errorMessage(error)+'。输入保留，请重新核对。':'草稿未能清空：本次没有提交。点击「核对结果」后重试。');}
   else{setState(known.current?'committed':'unknown');setChecked(false);setMessage(known.current?'已提交。最新内容还没加载完，点击「核对结果」。':unknownCommandMessage(error,'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。'));}
  }finally{if(request.current===controller)request.current=null;}
 }
 async function checkOriginal(){
  if(!originalId||request.current||draft.probing||draft.restoring)return;
  const id=originalId;if(outcomeFor.current!==null&&outcomeFor.current!==id){known.current=false;knownFailed.current=false;outcomeFor.current=null;setCleanupPending(false);setResult(null);}
  const original=pending?.body.client_command_id===id?pending:null;
  const deliveryId=original?.deliveryId??(outcomeFor.current===id&&opaque===id?value.deliveryId:null);
  const {controller,current,startIdentity}=startRequest('checking');requestFor.current=id;setMessage('正在只读核对原通知操作…');
  try{
   await readCurrent(deliveryId,controller,current,startIdentity);current();
   const receipt=await incidentDeliveryApi.receipt(incidentId,id,controller.signal);current();
   if(receipt.state==='UNKNOWN'){setChecked(!known.current&&!knownFailed.current);setState(known.current?'committed':knownFailed.current?'failed':'unknown');setMessage(known.current?'已提交。最新结果暂时读不到，没有重复提交。':knownFailed.current?'上次操作没有成功。最新结果暂时读不到，没有重复提交。':'原操作尚无可确认终态；未知不代表未应用，没有发送新操作。');return;}
   if(known.current&&receipt.state==='FAILED')throw new Error('ORIGINAL_INCIDENT_DELIVERY_RECEIPT_CONFLICT');
   if(receipt.state==='COMMITTED'&&original&&!matchesIncidentDeliveryResult(original,receipt.result))throw new Error('ORIGINAL_INCIDENT_DELIVERY_RESULT_UNCONFIRMED');
   await terminal(id,receipt.state==='COMMITTED'?receipt.result:null,deliveryId,controller,current,startIdentity);
  }catch(error){if(controller.signal.aborted||request.current!==controller)return;try{current();}catch{return;}if(unavailable(error)||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED')revoke(error);else{setState(known.current?'committed':knownFailed.current?'failed':'unknown');setMessage((known.current?'已提交；':knownFailed.current?'上次操作没有成功；':'')+'这次核对没有完成，没有重复提交。点击「核对结果」重试。');}}
  finally{if(request.current===controller)request.current=null;}
 }
 async function refreshCurrent(){
  if(request.current)return;const {controller,current,startIdentity}=startRequest('reading');
  try{await readCurrent(value.deliveryId,controller,current,startIdentity);current();setNeedsRead(false);setState(originalId?(known.current?'committed':'unknown'):'idle');setMessage(originalId?'当前事实已重新读取；原操作仍须只读核对。':'已获取最新内容，输入还在。点击「使用最新内容」后再提交。');onChanged();}
  catch(error){if(controller.signal.aborted||request.current!==controller)return;try{current();}catch{return;}if(unavailable(error)||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED')revoke(error);else{setState(originalId?(known.current?'committed':'unknown'):'failed');setNeedsRead(true);setMessage(errorMessage(error));}}
  finally{if(request.current===controller)request.current=null;}
 }
 function operation():IncidentDeliveryOperation{
  if(!value.deliveryId||!value.version||!value.action||value.attemptCount===null)throw new ApiError(400,'INVALID_INPUT');
  const body={client_command_id:crypto.randomUUID(),expected_row_version:value.version,expected_status:value.status,expected_side_effect_state:value.effect,expected_delivery_attempt_count:value.attemptCount,reason_code:value.reason,...(value.action==='RECONCILE'?{resolution:value.resolution}:{})};
  return decodeIncidentDeliveryOperation({incidentId,deliveryId:value.deliveryId,purpose,action:value.action,body},{incidentId,purpose});
 }
 const actionAllowed=value.action==='RETRY'?capability.data?.retry===true:value.action==='RECONCILE'?capability.data?.reconcile===true:false;
 const statusAllowed=value.action==='RETRY'?(value.status==='PENDING'||value.status==='DEAD_LETTER')&&value.effect==='NOT_ATTEMPTED':value.action==='RECONCILE'?value.status==='RECONCILIATION_REQUIRED'&&value.effect==='UNKNOWN':false;
 const snapshotMatches=Boolean(selected&&selected.status===value.status&&selected.effect===value.effect&&selected.attemptCount===value.attemptCount&&capability.data?.attempt_count===value.attemptCount&&detail.row_version===value.version);
 const locked=otherBlocked||busy||Boolean(originalId)||draft.probing||draft.restoring||revoked||!readReady||!principal.incident_delivery_control_enabled||state==='committed';
 const canSubmit=!locked&&!needsRead&&!capability.isFetching&&!capability.isError&&snapshotMatches&&actionAllowed&&statusAllowed&&Boolean(value.reason)&&confirmed&&(value.action!=='RECONCILE'||Boolean(value.resolution))&&draft.canSubmit&&workbenchTransportWritable()&&navigator.onLine&&Boolean(principal.csrf_token);
 const originalAuthorized=pending?.action==='RETRY'?capability.data?.retry_authorized===true:pending?.action==='RECONCILE'?capability.data?.reconcile_authorized===true:false;
 const canReplay=Boolean(pending&&checked&&confirmed&&selected&&principal.incident_delivery_control_enabled&&!capability.data?.disabled&&originalAuthorized&&!otherBlocked&&!busy&&!revoked&&readReady&&!draft.probing&&!draft.restoring&&!capability.isFetching&&!capability.isError&&draft.status!=='failed'&&workbenchTransportWritable()&&navigator.onLine);
 if(!principal.incident_delivery_control_enabled&&!originalId&&!draft.existing&&!pending)return null;
 return <section className="candidate-decision" aria-label={purpose==='INCIDENT_LIFECYCLE'?'生命周期通知控制':'公开进展通知控制'} data-incident-delivery-controls data-control-purpose={purpose}>
  <h3>{purpose==='INCIDENT_LIFECYCLE'?'生命周期通知控制':'公开进展通知控制'}</h3><p>只操作选定通知路。结果未知须先核对；确认已发不再发送，核实未发才重新排队。发送结果不代表报修人已读。</p>
  {principal.incident_delivery_control_enabled&&!revoked?<HForm onSubmit={event=>{event.preventDefault();if(canSubmit)void send(operation());}}><div className="candidate-form-grid">
   <WorkbenchSelect label={<>选择通知路</>} aria-label="选择通知路" value={value.deliveryId??''} isDisabled={locked} onChange={event=>{const route=routes.find(item=>item.deliveryId===event);setValue(route?{...EMPTY_INCIDENT_DELIVERY_DRAFT,deliveryId:route.deliveryId,version:detail.row_version,status:route.status,effect:route.effect,attemptCount:null}:EMPTY_INCIDENT_DELIVERY_DRAFT);setConfirmed(false);setNeedsRead(false);setResult(null);setState('idle');}}><ListBox.Item id="" textValue={"请选择本次控制的通知路"}>请选择本次控制的通知路<ListBox.ItemIndicator/></ListBox.Item>{value.deliveryId&&!selected?<ListBox.Item id={value.deliveryId} textValue={offPage(value.deliveryId)}>{offPage(value.deliveryId)}<ListBox.ItemIndicator/></ListBox.Item>:null}{routes.map(route=><ListBox.Item key={route.deliveryId} id={route.deliveryId} textValue={String(route.label)+"·"+String(route.deliveryId.slice(-8))+"·"+String(statusLabels[route.status])}>{route.label}· {route.deliveryId.slice(-8)}· {statusLabels[route.status]}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
   <WorkbenchSelect label={<>投递控制操作</>} aria-label="投递控制操作" value={value.action} isDisabled={locked||!value.deliveryId||capability.isFetching||capability.isError} onChange={event=>{const action=event;setValue(input=>({...input,action:action==='RETRY'||action==='RECONCILE'?action:'',reason:'',resolution:''}));setConfirmed(false);}}><ListBox.Item id="" textValue={"请选择明确操作"}>请选择明确操作<ListBox.ItemIndicator/></ListBox.Item><ListBox.Item id="RETRY" isDisabled={!capability.data?.retry} textValue={"重试确定未发送的通知"}>重试确定未发送的通知<ListBox.ItemIndicator/></ListBox.Item><ListBox.Item id="RECONCILE" isDisabled={!capability.data?.reconcile} textValue={"核对未知发送结果"}>核对未知发送结果<ListBox.ItemIndicator/></ListBox.Item></WorkbenchSelect>
   <WorkbenchSelect label={<>投递操作原因</>} aria-label="投递操作原因" value={value.reason} isDisabled={locked||!value.action} onChange={event=>{setValue(input=>({...input,reason:event}));setConfirmed(false);}}><ListBox.Item id="" textValue={"请选择已实际完成的核对原因"}>请选择已实际完成的核对原因<ListBox.ItemIndicator/></ListBox.Item>{Object.entries(reasonLabels).map(([code,label])=><ListBox.Item key={code} id={code} textValue={String(label)}>{label}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
   {value.action==='RECONCILE'?<WorkbenchSelect label={<>未知发送核对结论</>} aria-label="未知发送核对结论" value={value.resolution} isDisabled={locked} onChange={event=>{const resolution=resolutions.find(item=>item===event)??'';setValue(input=>({...input,resolution}));setConfirmed(false);}}><ListBox.Item id="" textValue={"请选择已核实的结论"}>请选择已核实的结论<ListBox.ItemIndicator/></ListBox.Item>{resolutions.map(resolution=><ListBox.Item key={resolution} id={resolution} textValue={String(resolutionLabels[resolution])}>{resolutionLabels[resolution]}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
  </div>{value.version?<p hidden data-delivery-capture>捕获公共故障版本 {value.version}；捕获尝试 {value.attemptCount}，</p>:null}{value.version&&!snapshotMatches?<p>{originalId?'内容已更新，请先点击「核对结果」。':value.deliveryId&&!selected?'所选通知渠道已不在当前列表中。请刷新列表回到第一页，再重新选择。':'内容已更新，请点击「使用最新内容」后再提交。'}</p>:null}<HCheckbox aria-label="确认本路投递操作" isSelected={confirmed} isDisabled={otherBlocked||busy||revoked||!value.action||Boolean(originalId)&&!pending} onChange={event=>setConfirmed(event)}><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>已核对选定通知路、原因和结论，明确执行此操作</HCheckbox.Content></HCheckbox><div className="note-controls"><HButton type="submit" data-action="submit-incident-delivery-control" isDisabled={!canSubmit} tone="secondary">明确提交本路通知操作</HButton>{hasInput&&!originalId&&!busy&&state!=='committed'?<><HButton type="button" data-action="adopt-incident-delivery-snapshot" isDisabled={!selected||!readReady||revoked||draft.probing||draft.restoring||capability.isFetching||capability.isError||!capability.data} onClick={()=>{if(!selected)return;setValue(input=>({...input,version:detail.row_version,status:selected.status,effect:selected.effect,attemptCount:capability.data?.attempt_count??null}));setConfirmed(false);setNeedsRead(false);setState('idle');}} tone="secondary">使用最新内容</HButton><HButton type="button" data-action="clear-incident-delivery-input" isDisabled={draft.probing||draft.restoring||draft.enabled&&(draft.status==='loading'||draft.status==='failed')} onClick={()=>{if(draft.enabled){clearRequested.current=true;void draft.discard();}else{clearSensitive();setMessage('已清空未提交的输入。');setState('idle');}}} tone="secondary">清除当前输入</HButton></>:null}</div></HForm>:null}
  {capability.isError&&!revoked?<p role="alert">{errorMessage(capability.error)}；无法读取能力不代表有操作权。</p>:null}
  {draft.enabled?<DraftStatus data-incident-delivery-draft-status={draft.status} role="status">{draft.message}</DraftStatus>:null}
  {message?<ToastFeedback revision={messageRevision} source="incident-candidates" state={state} data-incident-delivery-outcome data-incident-delivery-state={state} role={state==='unknown'||state==='failed'||state==='denied'?'alert':'status'}>{message}</ToastFeedback>:null}
  {result&&!revoked&&(!originalId||outcomeFor.current===originalId)?<p data-incident-delivery-receipt>原操作安全回执：{statusLabels[result.status]} / {label(sendEffectLabels,result.side_effect_state)} · 尝试 {result.attempt_count} 次。各路当前结果按重新读取的列表显示。</p>:null}
  {originalId&&!revoked?<div className="note-controls"><p>{operationHint(outcomeFor.current===originalId&&known.current?'committed':outcomeFor.current===originalId&&knownFailed.current?'failed':'unknown',outcomeFor.current===originalId&&cleanupPending)}</p><DiagnosticCopy data={{operation_id:originalId,expected_row_version:pending?.body.expected_row_version??null}}/><HButton type="button" data-action="check-incident-delivery-operation" isDisabled={busy||draft.probing||draft.restoring} onClick={()=>{void checkOriginal();}} tone="secondary">核对结果</HButton>{pending&&checked&&!selected?<p data-incident-delivery-replay-target>原通知渠道不在当前列表中，无法确认要重新提交到哪个渠道。请刷新通知列表，找到该渠道后再重新提交。</p>:null}{pending&&checked?<HButton type="button" data-action="replay-incident-delivery-operation" isDisabled={!canReplay} onClick={()=>{if(pending&&canReplay)void send(pending,true);}} tone="secondary">重新提交</HButton>:null}</div>:null}
  {needsRead&&!revoked?<HButton type="button" data-action="refresh-incident-delivery-current" isDisabled={busy} onClick={()=>{void refreshCurrent();}} tone="secondary">只读刷新当前事实</HButton>:null}
  {state==='committed'&&!originalId&&!revoked&&principal.incident_delivery_control_enabled?<HButton type="button" data-action="new-incident-delivery-intent" isDisabled={busy||otherBlocked||!readReady} onClick={()=>{known.current=false;knownFailed.current=false;setResult(null);clearSensitive();setState('idle');setNeedsRead(false);setMessage('请明确选择下一条通知路，不会自动操作其他路。');}} tone="secondary">开始下一条明确通知操作</HButton>:null}
 </section>;
}
