import {DetailLoading} from '../../app/DetailLoading';
import {BeijingTime} from '../../design/components/Timeline/BeijingTime';
import {StepWorkflow} from '../../design/components/Drawer/NextStep';
import {Button as HButton} from '../../design/components/Button/Button';
import {Form as HForm,Input as HInput,Label as HLabel} from "@heroui/react";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,captureWorkbenchRead,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal} from '../../api/client';
import {clearSessionAuthorization,clearTicketAuthorization} from '../../app/authorization';
import {DraftError,subscribeDrafts} from '../drafts/encrypted-drafts';
import {useFollowUpDraft} from './use-follow-up-draft';
import {followUpApi,followUpInput,matchesFollowUpResult} from './client';
import type {SharedFollowUpCommand,SharedFollowUpResult,SharedFollowUpView} from './client';
import './follow-up.css';

type State='idle'|'submitting'|'checking'|'succeeded'|'denied'|'conflict'|'unknown'|'invalid';
export function SharedFollowUp({ticketId,principal,onBlockedChange}:{ticketId:string;principal:Principal;onBlockedChange:(blocked:boolean)=>void}){
 const client=useQueryClient(),request=useRef<AbortController|null>(null),generation=useRef(0),settling=useRef(false);
 const [input,setInput]=useState(''),[pending,setPending]=useState<SharedFollowUpCommand|null>(null),[opaque,setOpaque]=useState<string|null>(null),[state,setState]=useState<State>('idle'),[message,setMessage,messageRevision]=useFeedbackState('');
 const [confirmedResult,setConfirmedResult]=useState<SharedFollowUpResult|null>(null),[confirmedCommandId,setConfirmedCommandId]=useState<string|null>(null);
 const key=['ticket-follow-up-schedule',principal.principal_id,ticketId] as const;
 const query=useQuery({queryKey:key,queryFn:({signal})=>followUpApi.view(ticketId,signal),enabled:principal.follow_up_schedules_enabled,retry:false});
 const clear=()=>{generation.current++;request.current?.abort();request.current=null;setInput('');setPending(null);setOpaque(null);setConfirmedResult(null);setConfirmedCommandId(null);setState('idle');setMessage('');};
 const draft=useFollowUpDraft({ticketId,principal,input,pending,
  onRestore:copy=>{if(settling.current)return;setInput(copy.value);setPending(copy.pending);if(copy.pending){setOpaque(copy.pending.client_command_id);setState('unknown');setMessage('已恢复原操作；结果仍未知，请只读核对，不会再次发送。');}},
  onOperation:id=>{if(!settling.current){setOpaque(id);setState('unknown');setMessage('原操作仍未知，请只读核对；敏感内容不可用不代表操作失败。');}},
  onSensitiveClear:()=>{if(!settling.current){generation.current++;request.current?.abort();request.current=null;setInput('');setPending(null);setOpaque(null);setState('idle');setMessage('');}},
 });
 const commandId=draft.operationId??opaque??pending?.client_command_id,working=state==='submitting'||state==='checking';
 const blocked=working||state==='unknown'||Boolean(commandId)||draft.probing||draft.status==='loading';
 const navigationBlocked=working||Boolean(commandId)||Boolean(input)&&!draft.safeToLeave;
 useEffect(()=>{onBlockedChange(navigationBlocked);return()=>onBlockedChange(false);},[navigationBlocked,onBlockedChange]);
 useEffect(()=>()=>{generation.current++;request.current?.abort();},[]);
 useEffect(()=>{
  generation.current++;request.current?.abort();request.current=null;
  if(commandId){setState('unknown');setMessage('当前会话已更新；请只读核对原操作，不会再次发送。');}
  else if(confirmedResult){setState('succeeded');setMessage('原操作已确认，请重新读取当前安排。');}
 },[principal.principal_id,principal.csrf_token,principal.authorization_revision]);
 useEffect(()=>{if(!navigationBlocked)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[navigationBlocked]);
 useEffect(()=>{
  if(!draft.enabled&&!principal.follow_up_schedules_enabled&&!commandId)return;
  try{return subscribeDrafts(event=>{if(event.principal===principal.principal_id&&['logout','logout-unknown','revoked'].includes(event.reason)&&(event.kind===undefined||event.kind==='ticket'&&(event.id===undefined||event.id===ticketId))&&(event.purpose===undefined||event.purpose==='shared-follow-up-schedule'))clear();});}
  catch(error){if(!(error instanceof DraftError&&error.message==='DRAFT_STORAGE_UNAVAILABLE'))throw error;}
 },[draft.enabled,principal.principal_id,principal.follow_up_schedules_enabled,ticketId,commandId]);
 const deny=async(error:ApiError)=>{clear();if(error.status===401)await clearSessionAuthorization(client,principal.principal_id,401,'revoked');else await clearTicketAuthorization(client,principal.principal_id,ticketId,error);};
 // A whole-item fence can leave an error in this disabled query. Only a new
 // enabled read may raise another denial; replaying the cached fence on mount
 // would purge each freshly authorized detail and prevent recovery forever.
 useEffect(()=>{if(principal.follow_up_schedules_enabled&&query.isFetchedAfterMount&&query.error instanceof ApiError&&[401,403,404].includes(query.error.status))void deny(query.error);},[principal.follow_up_schedules_enabled,query.isFetchedAfterMount,query.error,principal.principal_id,ticketId]);
 const refresh=()=>{void client.invalidateQueries({queryKey:key});void client.invalidateQueries({queryKey:['ticket-command-context',principal.principal_id,ticketId]});void client.invalidateQueries({queryKey:['detail',principal.principal_id,'ticket',ticketId]});void client.invalidateQueries({queryKey:['board',principal.principal_id]});};
 const authorityRejected=query.error instanceof ApiError&&[401,403,404].includes(query.error.status);
 const view=authorityRejected?undefined:query.data;
 const factsConfirmed=Boolean(view&&(!confirmedResult||view.ticket_version>=confirmedResult.ticket_version&&BigInt(view.schedule_version)>=BigInt(confirmedResult.schedule_version)));
 const readReady=query.isSuccess&&!query.isFetching&&!query.isError&&factsConfirmed;
 async function readLatest(signal:AbortSignal,result:SharedFollowUpResult,current:()=>boolean):Promise<SharedFollowUpView>{
  const fresh=await followUpApi.view(ticketId,signal);
  if(!current())throw new DOMException('AUTHORIZATION_EPOCH_CHANGED','AbortError');
  if(fresh.ticket_version<result.ticket_version||BigInt(fresh.schedule_version)<BigInt(result.schedule_version))throw Error('FOLLOW_UP_CURRENT_FACTS_UNCONFIRMED');
  client.setQueryData(key,fresh);return fresh;
 }
 async function settle(id:string){settling.current=true;try{return await draft.success(id);}finally{settling.current=false;}}
 async function refuse(id:string,preserveShared=false){settling.current=true;try{return await draft.knownFailure(id,preserveShared,{notifyLocal:false});}catch{return false;}finally{settling.current=false;}}
 async function send(command:SharedFollowUpCommand){
  if(request.current||commandId||!workbenchTransportWritable()||!draft.canSubmit)return;
  const controller=new AbortController(),token=++generation.current,currentRead=captureWorkbenchRead(controller.signal);request.current=controller;setPending(command);setState('submitting');setMessage('正在保存共享时间…');let dispatched=false,accepted=false;
  const current=()=>{if(generation.current!==token||controller.signal.aborted)return false;try{currentRead();return true;}catch{return false;}};
  try{
   await draft.prepare(command);if(!current())return;dispatched=true;
   const result=await followUpApi.perform(ticketId,command,principal.csrf_token,controller.signal);accepted=true;if(!current())return;setConfirmedResult(result);setConfirmedCommandId(command.client_command_id);
   const cleaned=await settle(command.client_command_id);if(!current())return;setPending(null);setInput('');setOpaque(cleaned?null:command.client_command_id);
   if(!cleaned){setState('unknown');setMessage('本次操作已确认提交，仍有恢复记录待核对；请只读核对当前操作。');refresh();return;}
   await readLatest(controller.signal,result,current);if(!current())return;
   setState('succeeded');setMessage(command.action==='SET'?'已保存共享时间。':'已取消共享时间，历史记录保留。');refresh();
  }catch(error){
   if(!current())return;
   if(error instanceof ApiError&&[401,404].includes(error.status)||accepted&&error instanceof ApiError&&error.status===403)await deny(error);
   else if(!dispatched){setPending(null);setOpaque(null);setState('denied');setMessage('草稿未能保存，本次没有提交。可以先清空草稿再试。');}
   else if(accepted){setPending(null);setInput('');setState('succeeded');setMessage('原操作已确认提交，最新安排暂未读回；请重新读取当前资料。');refresh();}
   else if(error instanceof ApiError){
    // A maintenance refusal can coexist with Ticket READ; confirm READ before any broad privacy purge.
    if(error.status===403){
     try{const context=await api.ticketCommandContext(ticketId,controller.signal);if(!current())return;client.setQueryData(['ticket-command-context',principal.principal_id,ticketId],context);}
     catch(readError){if(!current())return;if(readError instanceof ApiError&&[401,403,404].includes(readError.status))await deny(readError);else{setOpaque(command.client_command_id);setState('unknown');setMessage('本次维护已被拒绝，当前读取权限尚未确认；请保留原操作只读核对。');}return;}
     if(error.code!=='P2_016_FORBIDDEN'){setOpaque(command.client_command_id);setState('unknown');setMessage('请求校验被拒绝；原操作仍保留，请只读核对，不会再次发送。');return;}
    }
    const cleaned=error.status===403?await settle(command.client_command_id):await refuse(command.client_command_id);if(!current())return;setPending(null);if(error.status===403)setInput('');setOpaque(cleaned?null:command.client_command_id);
    if(!cleaned){setState('unknown');setMessage('本次操作已被拒绝，但仍有恢复记录待核对；请先只读核对当前操作。');return;}
    setState(error.status===409?'conflict':'denied');setMessage(error.status===409?'安排或工单已变化，请重新读取后确认新的操作。':'操作被拒绝：'+errorMessage(error));refresh();
   }
   else{setOpaque(command.client_command_id);setState('unknown');setMessage(dispatched?unknownCommandMessage(error,'结果未知：保留原操作，请只读核对；不会再次发送。'):'草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。');}
  }finally{if(generation.current===token)request.current=null;}
 }
 function submit(action:'SET'|'CANCEL'){
  if(!view||!readReady||blocked||!principal.follow_up_schedules_enabled||!view.allowed_actions.includes(action)||!principal.csrf_token||!workbenchTransportWritable())return;
  if(action==='SET'){
   try{const due=followUpInput(input);void send(Object.freeze({client_command_id:crypto.randomUUID(),expected_version:view.ticket_version,expected_schedule_version:view.schedule_version,reason_code:'WORKBENCH_FOLLOW_UP_SCHEDULE',action:'SET',due_at:due}));}
   catch{setState('invalid');setMessage('请填写正确的时间，例如 2026-11-12 14:30:00。');}
  }else void send(Object.freeze({client_command_id:crypto.randomUUID(),expected_version:view.ticket_version,expected_schedule_version:view.schedule_version,reason_code:'WORKBENCH_FOLLOW_UP_SCHEDULE',action:'CANCEL',due_at:null}));
 }
 async function checkOriginal(){
  if(request.current||!commandId||draft.probing||draft.status==='loading'||!principal.follow_up_schedule_receipt_enabled)return;
  const id=commandId,command=pending,controller=new AbortController(),token=++generation.current,currentRead=captureWorkbenchRead(controller.signal);request.current=controller;setState('checking');setMessage('正在只读核对原操作…');
  const current=()=>{if(generation.current!==token||controller.signal.aborted)return false;try{currentRead();return true;}catch{return false;}};
  try{
   const receipt=await followUpApi.acknowledgement(ticketId,id,controller.signal);if(!current())return;
   client.setQueryData(['ticket-follow-up-ack',principal.principal_id,ticketId,id],receipt);
   if(receipt.state==='UNKNOWN'){setState('unknown');setMessage(confirmedResult&&confirmedCommandId===id?'原操作已确认提交；当前核对或恢复清理尚未完成，请保留同一原操作。':'原操作尚无可确认终态；请保留原操作，不会再次发送。');return;}
   if(confirmedResult&&confirmedCommandId===id&&(receipt.state!=='COMMITTED'||receipt.result.ticket_event_id!==confirmedResult.ticket_event_id||receipt.result.ticket_version!==confirmedResult.ticket_version||receipt.result.schedule_version!==confirmedResult.schedule_version))throw Error('FOLLOW_UP_ORIGINAL_RESULT_UNCONFIRMED');
   if(receipt.state==='COMMITTED'&&command?.client_command_id===id&&!matchesFollowUpResult(command,receipt.result))throw Error('FOLLOW_UP_ORIGINAL_RESULT_UNCONFIRMED');
   if(receipt.state==='COMMITTED'){setConfirmedResult(receipt.result);setConfirmedCommandId(id);}
   // The old ACK requires only READ. Keeping an editable failed-command draft
   // still requires current maintenance authority; temporary reads preserve it.
   let preserveFailedInput=false;
   if(receipt.state==='FAILED'&&principal.follow_up_schedules_enabled&&principal.follow_up_schedule_draft_recovery_enabled===true){
    try{
     const latest=await followUpApi.view(ticketId,controller.signal);if(!current())return;client.setQueryData(key,latest);
     preserveFailedInput=latest.allowed_actions.some(action=>action==='SET'||action==='CANCEL');
    }catch(error){
     if(!current())return;
     if(!(error instanceof ApiError&&error.status===503&&error.code==='P2_016_DISABLED'))throw error;
    }
   }
   const cleaned=receipt.state==='FAILED'&&preserveFailedInput?await refuse(id,!command):await settle(id);if(!current())return;setPending(null);if(receipt.state!=='FAILED'||!preserveFailedInput)setInput('');setOpaque(cleaned?null:id);
   if(!cleaned){setState('unknown');setMessage('已读到本次操作终态，仍有恢复记录待核对；请只读核对当前操作。');return;}
   if(receipt.state==='FAILED'){setState('denied');setMessage('已核对原操作被拒绝，请读取当前安排后确认新的操作。');refresh();return;}
   setConfirmedResult(receipt.result);let settledMessage='已核对原操作提交成功。';
   // ACK is independent of write/view flags; a later arrangement need not equal the old result.
   if(principal.follow_up_schedules_enabled){try{await readLatest(controller.signal,receipt.result,current);}catch(error){if(!current())return;if(error instanceof ApiError&&[401,403,404].includes(error.status)){await deny(error);return;}settledMessage='已核对原操作提交成功，当前安排暂未读回。';}}
   if(current()){setState('succeeded');setMessage(settledMessage);refresh();}
  }catch(error){if(!current())return;if(error instanceof ApiError&&[401,403,404].includes(error.status))await deny(error);else{setState('unknown');setMessage('只读核对尚未完成；原操作仍保留，不会再次发送。');}}
  finally{if(generation.current===token)request.current=null;}
 }
 if(!principal.follow_up_schedules_enabled&&!commandId&&!input&&state==='idle'&&!draft.enabled)return null;
 const canSet=principal.follow_up_schedules_enabled&&view?.allowed_actions.includes('SET')===true;
 const canCancel=principal.follow_up_schedules_enabled&&view?.allowed_actions.includes('CANCEL')===true;
 return <StepWorkflow action="follow-up" label={canSet?'设置跟进':'查看跟进'} available={canSet||canCancel} attention={Boolean(input||commandId||message||!canSet&&!canCancel&&(view||query.isError))}><section role="region" aria-label="共享下次跟进时间" className="ticket-notes shared-follow-up">
  <h3>共享下次跟进时间</h3><p>北京时间。能查看本工单的同事都能看到这次跟进时间。</p>
  {!principal.follow_up_schedules_enabled?<p>共享时间维护已关闭；仍可核对原操作。</p>:query.isPending?<DetailLoading inline label="正在加载共享跟进时间…"/>:query.isError?<p role="alert">{errorMessage(query.error)}</p>:null}
  {principal.follow_up_schedules_enabled&&view?<>
   {query.isError||!factsConfirmed?<p role="status">以下为最近已确认资料，最新安排仍需重新读取。</p>:null}
   <p>{view.active?<><BeijingTime value={view.active.due_at}/>{view.active.is_due?' · 已到期，请跟进':' · 已安排'}</>:'尚无活动的共享时间'}</p>
   {canSet?<HForm onSubmit={event=>{event.preventDefault();submit('SET');}}><HLabel htmlFor={'follow-up-due-'+ticketId}>下次行动时间（北京时间）</HLabel><HInput id={'follow-up-due-'+ticketId} name="due_at" type="text" maxLength={19} placeholder="YYYY-MM-DD HH:mm:ss" value={input} disabled={blocked} onChange={event=>setInput(event.target.value)}/><HButton type="submit" isDisabled={blocked||!draft.canSubmit||!readReady||!input.trim()||!principal.csrf_token||!workbenchTransportWritable()} tone="secondary">设置共享时间</HButton></HForm>:<p>当前仅可查看安排与历史。</p>}
   {canCancel?<HButton type="button" isDisabled={blocked||!draft.canSubmit||!readReady||!principal.csrf_token||!workbenchTransportWritable()} onClick={()=>submit('CANCEL')} tone="secondary">取消共享时间</HButton>:null}
   {view.history.length?<ol className="shared-follow-up-history">{view.history.map(entry=><li key={entry.ticket_event_id}>{entry.action==='SET'?'已设置':entry.action==='CANCEL'?'已取消':entry.end_reason==='COMPLETED'?'完成后结束':'关闭后结束'}{entry.due_at?<> · <BeijingTime value={entry.due_at}/></>:null}<span>记录时间 <BeijingTime value={entry.occurred_at}/></span></li>)}</ol>:null}
   {view.history_has_more?<p>显示最近20条记录，仍有更早历史。</p>:null}
  </>:null}
  {commandId?<HButton type="button" isDisabled={working||draft.probing||draft.status==='loading'||!principal.follow_up_schedule_receipt_enabled} onClick={()=>void checkOriginal()} tone="secondary">核对结果</HButton>:null}
  {draft.enabled&&(draft.status!=='ready'||!commandId)?<DraftStatus role="status">{draft.message}</DraftStatus>:null}
  {input&&!blocked?<HButton type="button" onClick={()=>{if(draft.enabled)void draft.discard();else setInput('');}} tone="secondary">清空未提交输入</HButton>:null}
  {principal.follow_up_schedules_enabled&&!blocked?<HButton type="button" onClick={()=>{void query.refetch();}} tone="secondary">重新读取共享时间</HButton>:null}
  {state!=='idle'?<ToastFeedback revision={messageRevision} source="follow-up" state={state} role={['unknown','denied','conflict','invalid'].includes(state)?'alert':'status'}>{message}</ToastFeedback>:null}
 </section></StepWorkflow>;
}
