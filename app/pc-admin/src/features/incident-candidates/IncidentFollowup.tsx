import {BlockSkeleton} from '../../design/components/Skeleton/Skeleton';
import {ErrorState,StaleRetry} from '../../design/components/ErrorState/ErrorState';
import {useDelayedLoading} from '../../design/hooks/useDelayedLoading';
import {copiedReadDiagnostics} from '../../app/read-state-diagnostics';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {impactLabels,incidentReasonLabels,incidentScopeLabels,incidentStatusLabel,label,linkStateLabels,subscriptionStatusLabels} from './labels';
import {useSeenLabels} from '../../app/SeenLabels';
import {Button as HButton} from '../../design/components/Button/Button';
import {Form as HForm,ListBox} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {useEffect,useRef,useState} from 'react';
import {useInfiniteQuery,useQuery,useQueryClient} from '@tanstack/react-query';

import type {Principal} from '../../api/client';
import {api,ApiError,captureWorkbenchRead,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import {clearSessionAuthorization} from '../../app/authorization';
import {candidateApi,incidentApi,incidentActions,incidentScopes,candidateReasons,IncidentCommandRefusal,decodeIncidentOperation,incidentRoleAllowed} from './client';
import type {IncidentAction,IncidentOperation,IncidentResult,IncidentChildPage,IncidentReportItem,IncidentSubscriptionItem,IncidentNotificationItem,IncidentHistoryItem} from './client';
import {IncidentResultFacts} from './IncidentResult';
import {useIncidentDraft} from './use-incident-draft';
import type {IncidentDraftValue} from './use-incident-draft';
import {DraftError} from '../drafts/encrypted-drafts';
import {IncidentPublicProgress} from './IncidentPublicProgress';
import {IncidentInternalNotes} from './IncidentInternalNotes';
import {IncidentOwnerTransfer} from './IncidentOwnerTransfer';
import {IncidentDeliveryControls} from './IncidentDeliveryControls';
import {DiagnosticCopy} from '../../app/DiagnosticCopy';
import {retainNavigation} from '../../app/navigation-guard.mjs';
import {shortCodes} from '../../app/short-code';
import {useFullNumbers} from '../../app/FullNumbers';

const broad=(roles:readonly string[])=>roles.some(role=>role==='ADMIN'||role==='DISPATCHER');
const admin=(roles:readonly string[])=>roles.includes('ADMIN');
const labels:Record<IncidentAction,string>={START_INVESTIGATING:'开始调查',CORRECT_SCOPE:'纠正确认范围',SET_PRIMARY_TICKET:'设置或清除主工单',LINK_REPORT:'关联个人报修',UNLINK_REPORT:'解除报修关联',MARK_REPORTER_RECOVERED:'记录单人恢复',PAUSE_SUBSCRIPTION:'暂停通知订阅',RESUME_SUBSCRIPTION:'恢复通知订阅',RESOLVE_INCIDENT:'记录公共故障恢复',CLOSE_INCIDENT:'关闭公共故障'};
const notificationLabels:Record<IncidentNotificationItem['status'],string>={PENDING:'待发送',LEASED:'已领取待发送',SENDING:'发送中',SENT:'已发送',RECONCILIATION_REQUIRED:'发送结果待核对',DEAD_LETTER:'发送失败',CANCELLED:'已取消'};
const historyLabels:Record<IncidentHistoryItem['event_type'],string>={'incident.confirmed':'确认公共故障','incident.investigating':'开始调查','incident.resolved':'公共故障已恢复','incident.closed':'关闭公共故障','incident.scope.corrected':'纠正影响范围','incident.primary_ticket_changed':'更改主工单参考','incident.report.linked':'关联个人报修','incident.report.unlinked':'解除报修关联','incident.report.recovered':'记录单人恢复','incident.subscription.created':'建立通知订阅','incident.subscription.activated':'恢复通知订阅','incident.subscription.paused':'暂停通知订阅','incident.subscription.ended':'结束通知订阅','incident.owner.transferred':'交接公共故障负责人'};
const unavailable=(error:unknown)=>error instanceof ApiError&&[401,403,404].includes(error.status);
function actionAllowed(action:IncidentAction,result:IncidentResult){
  if(result.status==='CLOSED')return false;
  if(action==='MARK_REPORTER_RECOVERED')return broad(result.roles)||result.roles.includes('HANDLER');
  if(!broad(result.roles))return false;
  if(['CORRECT_SCOPE','PAUSE_SUBSCRIPTION','RESUME_SUBSCRIPTION','CLOSE_INCIDENT'].includes(action)&&!admin(result.roles))return false;
  if(action==='START_INVESTIGATING')return result.status.startsWith('CONFIRMED_');
  if(action==='RESOLVE_INCIDENT')return result.status==='INVESTIGATING';
  if(action==='CLOSE_INCIDENT')return result.status==='RESOLVED';
  return action!=='LINK_REPORT'||result.status!=='RESOLVED';
}

function usePart<T>(principal:Principal,incidentId:string,part:string,enabled:boolean,read:(id:string,cursor:string|null,signal:AbortSignal)=>Promise<IncidentChildPage<T>>){
  const client=useQueryClient(),key=['incident-children',principal.principal_id,incidentId,part];
  const query=useInfiniteQuery({queryKey:key,enabled,queryFn:({pageParam,signal})=>read(incidentId,pageParam,signal),initialPageParam:null as string|null,getPreviousPageParam:()=>undefined,getNextPageParam:page=>page.next_cursor??undefined,maxPages:3});
  const items=query.data?.pages.flatMap(page=>page.items)??[];
  return {...query,items,restart:()=>client.resetQueries({queryKey:key,exact:true})};
}
function PageControls({title,count,current,more,busy,next,restart}:{title:string;count:number;current:number;more:boolean;busy:boolean;next:()=>void;restart:()=>void}){
  return <div className="note-controls"><p>{title}：当前页 {current} 项；已加载窗口 {count} 项（最近最多三页，每页30）。</p><HButton type="button" isDisabled={busy||!more} onClick={next} tone="secondary">下一页{title}</HButton><HButton type="button" isDisabled={busy} onClick={restart} tone="secondary">回到{title}起点</HButton></div>;
}

export function IncidentFollowup({principal,incidentId,onBlockedChange}:{principal:Principal;incidentId:string;onBlockedChange:(blocked:boolean)=>void}){
  const client=useQueryClient(),queryKey=['incident-result',principal.principal_id,incidentId,'standalone'];
  const fullNumbers=useFullNumbers();
  const query=useQuery({queryKey,queryFn:({signal})=>candidateApi.incident(incidentId,signal)}),detail=query.data;
  const readable=Boolean(detail&&!unavailable(query.error)),wide=readable&&broad(principal.roles)&&broad(detail?.roles??[]);
  const reports=usePart(principal,incidentId,'reports',readable,incidentApi.reports),history=usePart(principal,incidentId,'events',readable,incidentApi.history),subscriptions=usePart(principal,incidentId,'subscriptions',wide,incidentApi.subscriptions),linkable=usePart(principal,incidentId,'linkable-reports',wide,incidentApi.linkable);
  const notifications=usePart(principal,incidentId,'notifications',wide,incidentApi.notifications);
  const request=useRef<AbortController|null>(null),requestOperation=useRef<string|null>(null),shownOperation=useRef<string|null>(null),knownCommit=useRef<string|null>(null),knownFailure=useRef<string|null>(null);
  const [action,setAction]=useState<IncidentAction|''>(''),[reason,setReason]=useState(''),[capturedVersion,setCapturedVersion]=useState<string|null>(null);
  const [scope,setScope]=useState(''),[primary,setPrimary]=useState(''),[source,setSource]=useState(''),[report,setReport]=useState<IncidentReportItem|null>(null),[subscription,setSubscription]=useState<IncidentSubscriptionItem|null>(null);
  const [direct,setDirect]=useState(''),selectedSubscription=subscription?.id??'';
  const destinations=usePart(principal,incidentId,'subscriptions/'+selectedSubscription+'/direct-destinations',Boolean(readable&&admin(principal.roles)&&action==='RESUME_SUBSCRIPTION'&&selectedSubscription),(id,cursor,signal)=>incidentApi.destinations(id,selectedSubscription,cursor,signal));
  // Codex review: one short-code map per render, shared by the picker and the subscription window.
  const subscriptionCodeMap=shortCodes([...subscriptions.items.map(row=>row.id),...(subscription?[subscription.id]:[])]),subscriptionCode=(id:string)=>subscriptionCodeMap.get(id)??id;
  const offPage=useSeenLabels([...reports.items.filter(item=>item.ticket_id).map(item=>[item.ticket_id??'',String(item.ticket_no??item.ticket_id)] as const),...linkable.items.map(item=>[item.source_decision_id,String(item.ticket_no)] as const),...destinations.items.map(item=>[item.id,String(item.source_intake_no)] as const)]);
  const keptOffPage=Boolean(primary&&primary!=='NONE'&&!reports.items.some(item=>item.ticket_id===primary&&item.link_state==='LINKED')||source&&!linkable.items.some(item=>item.source_decision_id===source)||direct&&!destinations.items.some(item=>item.id===direct));
  const [pending,setPending]=useState<IncidentOperation|null>(null),[state,setState]=useState<'idle'|'preparing'|'submitting'|'checking'|'unknown'|'failed'|'committed'|'denied'>('idle'),[message,setMessage,messageRevision]=useFeedbackState(''),[reviewRequired,setReviewRequired]=useState(false),[checkedUnknown,setCheckedUnknown]=useState(false);
  const [publicationBlocked,setPublicationBlocked]=useState(false),publicationSeen=useRef(principal.incident_public_progress_enabled===true);if(principal.incident_public_progress_enabled)publicationSeen.current=true;
  const [ownerBlocked,setOwnerBlocked]=useState(false),ownerSeen=useRef(principal.incident_owner_transfer_enabled===true);if(principal.incident_owner_transfer_enabled)ownerSeen.current=true;
  const [deliveryBlocked,setDeliveryBlocked]=useState(false);
  const [notesBlocked,setNotesBlocked]=useState(false),internalNotesSeen=useRef(principal.incident_internal_notes_enabled===true);if(principal.incident_internal_notes_enabled)internalNotesSeen.current=true;
  const busy=state==='preparing'||state==='submitting'||state==='checking',unknown=state==='unknown',hasInput=Boolean(action||reason||capturedVersion),blocked=busy||unknown||hasInput||notesBlocked||publicationBlocked||ownerBlocked||deliveryBlocked;
  const selectedTicket=report?.ticket_id??null;
  const assignee=useQuery({queryKey:['incident-report-assignee',principal.principal_id,incidentId,selectedTicket],enabled:Boolean(readable&&action==='MARK_REPORTER_RECOVERED'&&!wide&&selectedTicket),queryFn:({signal})=>incidentApi.ticketAssignee(selectedTicket??'',signal)});
  const assigneeDenied=Boolean(readable&&action==='MARK_REPORTER_RECOVERED'&&!wide&&selectedTicket&&(unavailable(assignee.error)||assignee.isSuccess&&assignee.data!==principal.principal_id));
  const readDenied=unavailable(query.error)||unavailable(reports.error),purposeDenied=assigneeDenied||Boolean(detail&&action&&(!incidentRoleAllowed(action,principal.roles)||!incidentRoleAllowed(action,detail.roles)));
  const readReady=Boolean(detail&&!query.isFetching&&!query.isError&&reports.isSuccess&&history.isSuccess&&(!wide||(subscriptions.isSuccess&&linkable.isSuccess&&notifications.isSuccess)));
  const allowed=Boolean(detail&&action&&actionAllowed(action,detail)&&!purposeDenied);
  const required=action==='CORRECT_SCOPE'?Boolean(scope):action==='SET_PRIMARY_TICKET'?Boolean(primary):action==='LINK_REPORT'?Boolean(source):action==='UNLINK_REPORT'||action==='MARK_REPORTER_RECOVERED'?Boolean(report&&report.link_state==='LINKED'&&(wide||assignee.data===principal.principal_id)):action==='PAUSE_SUBSCRIPTION'||action==='RESUME_SUBSCRIPTION'?Boolean(subscription&&subscription.status!=='ENDED'&&(action!=='RESUME_SUBSCRIPTION'||subscription.status!=='PENDING_DESTINATION'||direct)):true;
  const clearInput=()=>{setAction('');setReason('');setCapturedVersion(null);setScope('');setPrimary('');setSource('');setReport(null);setSubscription(null);setDirect('');setReviewRequired(false);};
  const emptyValue:IncidentDraftValue={action:'',reason:'',capturedVersion:null,scope:'',primary:'',source:'',report:null,subscription:null,direct:''};
  const draft=useIncidentDraft({principal,incidentId,value:{action,reason,capturedVersion,scope,primary,source,report,subscription,direct},pending,emptyValue,onRestore:copy=>{const v=copy.value;setAction(v.action);setReason(v.reason);setCapturedVersion(v.capturedVersion);setScope(v.scope);setPrimary(v.primary);setSource(v.source);setReport(v.report);setSubscription(v.subscription);setDirect(v.direct);setPending(copy.pending);if(copy.pending){setState('unknown');setMessage('结果未确认：已找回上次的内容，不会自动提交。点击「核对结果」。');}},onOperation:id=>{const changed=Boolean(shownOperation.current&&shownOperation.current!==id||requestOperation.current&&requestOperation.current!==id);if(request.current&&requestOperation.current!==id){request.current.abort();request.current=null;requestOperation.current=null;}if(pending?.body.client_command_id!==id)setPending(null);if(changed){knownCommit.current=null;knownFailure.current=null;setCheckedUnknown(false);}setState(knownCommit.current===id?'committed':knownFailure.current===id?'failed':'unknown');setMessage(knownCommit.current===id?'原操作已提交；本地清理仍须核对。':knownFailure.current===id?'原操作已失败；本地清理仍须核对。':'原操作仍未知；完整敏感正文不可用，只能只读核对。');},onOperationCleared:conflict=>{request.current?.abort();request.current=null;requestOperation.current=null;knownCommit.current=null;knownFailure.current=null;setPending(null);setCheckedUnknown(false);setState('idle');setReviewRequired(true);setMessage(conflict?'本页输入未保存，请先自行留存。':'上次操作已结束，请重新核对后处理。');},onSensitiveClear:()=>{clearInput();setPending(null);setCheckedUnknown(false);}});
  const initialLoading=useDelayedLoading(query.isPending&&!detail);
  const subscriptionsLoading=useDelayedLoading(wide&&subscriptions.isPending&&!subscriptions.data);
  const linkableLoading=useDelayedLoading(wide&&linkable.isPending&&!linkable.data);
  const relatedFailed=reports.isError||history.isError||wide&&(subscriptions.isError||linkable.isError||notifications.isError);
  const relatedLoading=useDelayedLoading(Boolean(detail)&&!readReady&&!readDenied&&!query.isError&&!relatedFailed);
  const originalId=pending?.body.client_command_id??draft.operationId;shownOperation.current=originalId;
  const showAdoptLatest=hasInput&&!originalId&&!busy&&state!=='committed';
  const canAdoptLatest=showAdoptLatest&&readReady&&allowed&&!draft.restoring&&!draft.recoveryBlocked;
  const canSubmit=readReady&&allowed&&Boolean(reason)&&required&&(action!=='START_INVESTIGATING'||reason==='OPERATOR_REVIEWED')&&capturedVersion===detail?.row_version&&!busy&&!unknown&&!pending&&!originalId&&!reviewRequired&&state!=='committed'&&draft.canSubmit&&!draft.restoring&&workbenchTransportWritable()&&navigator.onLine&&!notesBlocked&&!ownerBlocked&&!deliveryBlocked;
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  useEffect(()=>()=>{request.current?.abort();request.current=null;},[]);
  useEffect(()=>{if(!readDenied&&!purposeDenied)return;request.current?.abort();request.current=null;draft.revoke(new DraftError('DRAFT_ACTION_REVOKED'));clearInput();setPending(null);setState(knownCommit.current?'committed':'denied');setMessage(knownCommit.current?'原操作已提交；当前权限已变化，原输入已停止展示。':'当前操作权限不可用；原输入已停止展示。');},[readDenied,purposeDenied]);
  useEffect(()=>{
    if(!blocked)return;
    const warn=(event:BeforeUnloadEvent)=>event.preventDefault();
    const release = retainNavigation(window.location.href, window.history.state);
    window.addEventListener('beforeunload',warn);
    return()=>{window.removeEventListener('beforeunload',warn);release();};
  },[blocked]);
  const capture=()=>{if(detail)setCapturedVersion(current=>current??detail.row_version);};
  const refresh=()=>{const reads:Promise<unknown>[]=[query.refetch(),reports.refetch(),history.refetch()];if(wide)reads.push(subscriptions.refetch(),linkable.refetch(),notifications.refetch());if(selectedTicket&&!wide)reads.push(assignee.refetch());if(selectedSubscription&&action==='RESUME_SUBSCRIPTION'&&admin(principal.roles))reads.push(destinations.refetch());return Promise.allSettled(reads);};
  const adoptReplacement=(id:string)=>{
    const next=draft.currentOperation();
    if(!next||next===id)return false;
    knownCommit.current=null;knownFailure.current=null;setPending(null);setCheckedUnknown(false);setState('unknown');
    setMessage('上次操作结果已确认；另一页面已有新操作，请先核对其结果。');refresh();return true;
  };
  function operation():IncidentOperation{
    if(!action||!capturedVersion)throw new ApiError(400,'INVALID_INPUT');
    const base={client_command_id:crypto.randomUUID(),expected_row_version:capturedVersion,reason_code:reason};
    const extra=action==='CORRECT_SCOPE'?{confirmed_scope:scope}:action==='SET_PRIMARY_TICKET'?{primary_ticket_id:primary==='NONE'?null:primary}:action==='LINK_REPORT'?{source_decision_id:source}:action==='UNLINK_REPORT'||action==='MARK_REPORTER_RECOVERED'?{expected_report_version:report?.row_version}:action==='PAUSE_SUBSCRIPTION'||action==='RESUME_SUBSCRIPTION'?{expected_subscription_version:subscription?.row_version}:{};
    return decodeIncidentOperation({incidentId,action,body:{...base,...extra,...(action==='RESUME_SUBSCRIPTION'&&direct?{direct_channel_leg_id:direct}:{})},...(action==='UNLINK_REPORT'||action==='MARK_REPORTER_RECOVERED'?{reportId:report?.id}:{}),...(action==='PAUSE_SUBSCRIPTION'||action==='RESUME_SUBSCRIPTION'?{subscriptionId:subscription?.id}:{})});
  }
  const send=async(command:IncidentOperation,replay=false)=>{
    if(request.current)return;
    const controller=new AbortController(),requireCurrent=captureWorkbenchRead(controller.signal);request.current=controller;requestOperation.current=command.body.client_command_id;
    const current=()=>{requireCurrent();if(request.current!==controller)throw new DOMException('REPLACED_INCIDENT_REQUEST','AbortError');};
    setPending(command);setState('preparing');setMessage('正在加载…');let sent=false,sessionRead=true;
    try{
      if(!replay)await draft.prepare(command);current();
      const fresh=await api.bootstrap(controller.signal);current();sessionRead=false;
      if(fresh.principal_id!==principal.principal_id){await clearSessionAuthorization(client,principal.principal_id,401,'revoked');return;}
      client.setQueryData(['session'],fresh);
      if(!fresh.incident_candidate_workspace_enabled)throw new ApiError(403,'AUTHORIZATION_REJECTED');
      const incident=await candidateApi.incident(incidentId,controller.signal);current();client.setQueryData(queryKey,incident);
      if(!incidentRoleAllowed(command.action,incident.roles)||!incidentRoleAllowed(command.action,fresh.roles)||!replay&&(!actionAllowed(command.action,incident)||!actionAllowed(command.action,{...incident,roles:fresh.roles})))throw new ApiError(403,'AUTHORIZATION_REJECTED');
      if(!replay&&incident.row_version!==command.body.expected_row_version)throw new ApiError(409,'P2_012_VERSION_CONFLICT');
      if(command.action==='MARK_REPORTER_RECOVERED'&&!broad(fresh.roles)){
        if(!selectedTicket||await incidentApi.ticketAssignee(selectedTicket,controller.signal)!==fresh.principal_id)throw new ApiError(403,'AUTHORIZATION_REJECTED');current();
      }
      if(!workbenchTransportWritable()||!navigator.onLine)throw new ApiError(503,'WORKBENCH_OFFLINE');
      current();sent=true;setState('submitting');setMessage('正在提交'+labels[command.action]+'…');
      await incidentApi.perform(command,fresh.csrf_token,controller.signal);current();knownCommit.current=command.body.client_command_id;const cleaned=await draft.success(command.body.client_command_id);current();if(adoptReplacement(command.body.client_command_id))return;setPending(null);clearInput();setState('committed');setMessage(labels[command.action]+'已提交；正在重新读取当前事实。个人工单仍保持各自状态与责任，提交不代表通知已送达。'+(cleaned?'':'草稿未能清空：为避免重复提交，暂时只能查看。点击「核对结果」再次清除。'));
      void client.invalidateQueries({queryKey:['incident-result',principal.principal_id,incidentId]});void client.invalidateQueries({queryKey:['incident-children',principal.principal_id,incidentId]});
    }catch(error){
      if(request.current!==controller||controller.signal.aborted)return;
      try{requireCurrent();}catch{setState(sent?'unknown':'failed');setReviewRequired(true);if(!sent)setPending(null);setMessage(sent?'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。':'当前授权上下文已更新，尚未发送；请重新读取并核对。');return;}
      if(unavailable(error)){
        if(error instanceof ApiError&&error.status===401)await clearSessionAuthorization(client,principal.principal_id,401,'revoked');
        else if(error instanceof ApiError&&error.status===403&&sessionRead)await clearSessionAuthorization(client,principal.principal_id,403,'revoked');
        else{const next=await draft.restrictOperation(command.body.client_command_id).catch(()=>null);if(next&&next!==command.body.client_command_id||controller.signal.aborted||request.current!==controller)return;clearInput();setPending(null);setState('denied');setMessage('当前权限已变化；原输入已停止展示。');refresh();}
      }
      else if(!sent&&replay){setState('unknown');setMessage(unknownCommandMessage(error,'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。'));}
      else if(!sent||error instanceof IncidentCommandRefusal){if(sent)knownFailure.current=command.body.client_command_id;let cleaned=true;try{cleaned=await draft.knownFailure(command.body.client_command_id);}catch{cleaned=false;}try{current();}catch{return;}if(adoptReplacement(command.body.client_command_id))return;setPending(cleaned||!sent?null:command);setState('failed');setReviewRequired(true);setMessage((sent?'原操作已明确失败：':'尚未发送：')+errorMessage(error)+' 输入保留，请重新核对当前事实。'+(cleaned?'':'草稿未能清空：为避免重复提交，暂时只能查看。点击重试。'));refresh();}
      else{setState('unknown');setMessage(unknownCommandMessage(error,'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。'));}
    }finally{if(request.current===controller){request.current=null;requestOperation.current=null;}}
  };
  const submit=()=>{if(canSubmit&&!request.current)void send(operation());};
  const check=async()=>{if(!originalId||request.current)return;const controller=new AbortController(),read=captureWorkbenchRead(controller.signal),current=()=>{read();if(request.current!==controller)throw new DOMException('REPLACED_INCIDENT_REQUEST','AbortError');};request.current=controller;requestOperation.current=originalId;setState('checking');try{const receipt=await incidentApi.receipt(incidentId,originalId,controller.signal);current();if(request.current!==controller)return;if(receipt.state==='UNKNOWN'){const committed=knownCommit.current===originalId,failed=knownFailure.current===originalId;setCheckedUnknown(!committed&&!failed);setState(committed?'committed':failed?'failed':'unknown');setMessage(committed||failed?'原操作终态已确认；本次未读到回执，本地清理仍须核对。':'原操作仍未知；没有终态回执不代表未提交，没有发送新操作。');return;}let cleaned=true;if(receipt.state==='COMMITTED'){knownCommit.current=originalId;knownFailure.current=null;cleaned=await draft.success(originalId,false,controller.signal);}else{knownFailure.current=originalId;try{cleaned=await draft.knownFailure(originalId,!pending,{notifyLocal:false,notifyReplacement:false});}catch{cleaned=false;}}current();if(adoptReplacement(originalId))return;if(cleaned)setPending(null);setCheckedUnknown(false);if(receipt.state==='COMMITTED'){clearInput();setState('committed');setMessage('原操作已确认提交；个人工单保持独立，通知送达仍按各路结果。'+(cleaned?'':'草稿未能清空：为避免重复提交，暂时只能查看。点击重试。'));}else{setState('failed');setReviewRequired(true);setMessage('原操作已明确失败；输入保留，请核对当前事实。'+(cleaned?'':'草稿未能清空：为避免重复提交，暂时只能查看。点击重试。'));}refresh();}catch(error){if(controller.signal.aborted||request.current!==controller)return;try{current();}catch{return;}if(unavailable(error)){if(error instanceof ApiError&&error.status===401)await clearSessionAuthorization(client,principal.principal_id,401,'revoked');else{const next=await draft.restrictOperation(originalId).catch(()=>null);if(next&&next!==originalId||controller.signal.aborted||request.current!==controller)return;}clearInput();setPending(null);setState('denied');setMessage('当前原动作用途权限已变化，恢复内容停止展示。');}else{const committed=knownCommit.current===originalId,failed=knownFailure.current===originalId;setState(committed?'committed':failed?'failed':'unknown');setMessage(committed||failed?'已知终态保留；本次核对未能完成。':'只读核对未能完成，原操作仍未知，没有发送新操作。');}}finally{if(request.current===controller){request.current=null;requestOperation.current=null;}}};
  const canStartNext=state==='committed'&&!originalId&&draft.canSubmit&&!draft.restoring&&readReady&&!readDenied&&!purposeDenied;
  const startNext=()=>{if(!canStartNext||request.current)return;knownCommit.current=null;knownFailure.current=null;setPending(null);setCheckedUnknown(false);clearInput();setState('idle');setMessage('上一操作已确认提交；当前事实和历史保留。请明确选择新的操作与原因，不会自动发送。');};
  const showDetail=Boolean(detail&&!readDenied&&(broad(principal.roles)||!broad(detail.roles))),locked=busy||unknown||Boolean(originalId)||state==='committed'||draft.restoring||draft.recoveryBlocked||!readReady||notesBlocked||publicationBlocked||ownerBlocked||deliveryBlocked;
  const page=(title:string,part:{items:unknown[];data:{pages:Array<{items:unknown[]}>}|undefined;hasNextPage:boolean;isFetching:boolean;fetchNextPage:()=>unknown;restart:()=>unknown})=><PageControls title={title} count={part.items.length} current={part.data?.pages.at(-1)?.items.length??0} more={part.hasNextPage} busy={part.isFetching||busy} next={()=>{void part.fetchNextPage();}} restart={()=>{void part.restart();}}/>;
  return <article className="detail-page"><div className="detail-navigation"><Link to="/incidents/candidates" aria-disabled={blocked} onClick={event=>{if(blocked)event.preventDefault();}}>返回候选队列</Link><HButton type="button" data-action="refresh-incident" isDisabled={state==='preparing'||state==='submitting'} onClick={refresh} tone="secondary">刷新当前事实</HButton></div><div className="detail-body">
    {initialLoading.visible||relatedLoading.visible?<BlockSkeleton label="正在加载公共故障…" slow={initialLoading.slow||relatedLoading.slow}/>:null}{relatedFailed&&!readDenied&&!query.isError?<InlineAlert tone="danger">关联内容没有读出来，可使用现有读取入口再试。</InlineAlert>:null}
    {query.isError?(state==='preparing'||state==='submitting')?<p role="alert">{errorMessage(query.error)} 已知结果和原输入不会由读取失败改写。</p>:<ErrorState size="page" title="公共故障没有打开" description="点击重试，原输入仍会保留。" onRetry={refresh} diagnostics={copiedReadDiagnostics(query.error,query.errorUpdatedAt)}/>:null}
    {showDetail&&detail&&readReady?<IncidentResultFacts result={detail}/>:null}
    {showDetail&&detail?<section className="candidate-decision" aria-label="公共故障跟进"><h2>跟进公共故障</h2>{draft.enabled?<DraftStatus data-incident-draft>{draft.message}</DraftStatus>:null}<HForm onSubmit={event=>{event.preventDefault();submit();}}><div className="candidate-form-grid">
      <WorkbenchSelect label={<>公共故障操作</>} aria-label="公共故障操作" value={action} isDisabled={locked} onChange={event=>{setAction(incidentActions.find(value=>value===event)??'');capture();}}><ListBox.Item id="" textValue={"请选择操作"}>请选择操作<ListBox.ItemIndicator/></ListBox.Item>{incidentActions.map(value=><ListBox.Item key={value} id={value} isDisabled={!actionAllowed(value,{...detail,roles:principal.roles})||!actionAllowed(value,detail)} textValue={String(labels[value])}>{labels[value]}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
      <WorkbenchSelect label={<>决定原因</>} aria-label="决定原因" value={reason} isDisabled={locked} onChange={event=>{setReason(event);capture();}}><ListBox.Item id="" textValue={"请选择原因"}>请选择原因<ListBox.ItemIndicator/></ListBox.Item>{candidateReasons.map(value=><ListBox.Item key={value} id={value} textValue={incidentReasonLabels[value]}>{incidentReasonLabels[value]}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
      {action==='CORRECT_SCOPE'?<WorkbenchSelect label={<>确认范围</>} aria-label="确认范围" value={scope} isDisabled={locked} onChange={event=>{setScope(event);capture();}}><ListBox.Item id="" textValue={"请选择范围"}>请选择范围<ListBox.ItemIndicator/></ListBox.Item>{incidentScopes.map(value=><ListBox.Item key={value} id={value} textValue={incidentScopeLabels[value]}>{incidentScopeLabels[value]}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
      {action==='SET_PRIMARY_TICKET'?<WorkbenchSelect label={<>主工单</>} aria-label="主工单" value={primary} isDisabled={locked} onChange={event=>{setPrimary(event);capture();}}><ListBox.Item id="" textValue={"请选择主工单或无主工单"}>请选择主工单或无主工单<ListBox.ItemIndicator/></ListBox.Item><ListBox.Item id="NONE" textValue={"无主工单"}>无主工单<ListBox.ItemIndicator/></ListBox.Item>{primary&&primary!=='NONE'&&!reports.items.some(item=>item.ticket_id===primary&&item.link_state==='LINKED')?<ListBox.Item id={primary} textValue={offPage(primary)}>{offPage(primary,fullNumbers.shown)}<ListBox.ItemIndicator/></ListBox.Item>:null}{reports.items.filter(item=>item.link_state==='LINKED'&&item.ticket_id).map(item=><ListBox.Item key={item.id} id={item.ticket_id??''} textValue={String(item.ticket_no??item.ticket_id)}>{item.ticket_no??item.ticket_id}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
      {action==='LINK_REPORT'?<WorkbenchSelect label={<>报修来源</>} aria-label="报修来源" value={source} isDisabled={locked} onChange={event=>{setSource(event);capture();}}><ListBox.Item id="" textValue={"请选择真实来源"}>请选择真实来源<ListBox.ItemIndicator/></ListBox.Item>{source&&!linkable.items.some(item=>item.source_decision_id===source)?<ListBox.Item id={source} textValue={offPage(source)}>{offPage(source,fullNumbers.shown)}<ListBox.ItemIndicator/></ListBox.Item>:null}{linkable.items.map(item=><ListBox.Item key={item.id} id={item.source_decision_id} textValue={String(item.ticket_no)}>{item.ticket_no}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
      {action==='UNLINK_REPORT'||action==='MARK_REPORTER_RECOVERED'?<WorkbenchSelect label={<>关联报修{!wide&&report?<span>{assignee.data===principal.principal_id?'当前本人负责，可明确记录单人恢复。':'仅当前本人负责的个人工单可记录恢复。'}</span>:null}</>} aria-label="关联报修" value={report?.id??''} isDisabled={locked} onChange={event=>{setReport(reports.items.find(item=>item.id===event)??null);capture();}}><ListBox.Item id="" textValue={"请选择个人报修"}>请选择个人报修<ListBox.ItemIndicator/></ListBox.Item>{report&&!reports.items.some(item=>item.id===report.id)?<ListBox.Item id={report.id} textValue={String(report.ticket_no??report.id)+"（保留原选择）"}>{report.ticket_no??report.id}（保留原选择）<ListBox.ItemIndicator/></ListBox.Item>:null}{reports.items.filter(item=>item.link_state==='LINKED').map(item=><ListBox.Item key={item.id} id={item.id} textValue={String(item.ticket_no??item.id)}>{item.ticket_no??item.id}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
      {action==='PAUSE_SUBSCRIPTION'||action==='RESUME_SUBSCRIPTION'?<WorkbenchSelect label={<>通知订阅</>} aria-label="通知订阅" value={subscription?.id??''} isDisabled={locked} onChange={event=>{setSubscription(subscriptions.items.find(item=>item.id===event)??null);setDirect('');capture();}}><ListBox.Item id="" textValue={"请选择订阅"}>请选择订阅<ListBox.ItemIndicator/></ListBox.Item>{subscription&&!subscriptions.items.some(item=>item.id===subscription.id)?<ListBox.Item id={subscription.id} textValue={'订阅尾号 '+subscriptionCode(subscription.id)+"（保留原选择）"}>订阅尾号 {subscriptionCode(subscription.id)}（保留原选择）{fullNumbers.shown?' · 订阅编号 '+subscription.id:''}<ListBox.ItemIndicator/></ListBox.Item>:null}{subscriptions.items.filter(item=>item.status!=='ENDED').map(item=><ListBox.Item key={item.id} id={item.id} textValue={'订阅尾号 '+subscriptionCode(item.id)+" · "+label(subscriptionStatusLabels,item.status)+" · "+label(impactLabels,item.impact_state)}>订阅尾号 {subscriptionCode(item.id)} · {label(subscriptionStatusLabels,item.status)} · {label(impactLabels,item.impact_state)}{fullNumbers.shown?' · 订阅编号 '+item.id:''}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
      {/* Codex review: the picker has its own full-number toggle, so the retained choice can be checked where the window is not shown. */}
      {action==='PAUSE_SUBSCRIPTION'||action==='RESUME_SUBSCRIPTION'||keptOffPage?fullNumbers.toggle:null}
      {action==='RESUME_SUBSCRIPTION'&&subscription?<WorkbenchSelect label={<>本人通知渠道{destinations.isError?<span role="alert">{errorMessage(destinations.error)}</span>:null}{page('渠道',destinations)}</>} aria-label="本人通知渠道" value={direct} isDisabled={locked} onChange={event=>{setDirect(event);capture();}}><ListBox.Item id="" textValue={"保留原渠道（仍有效时）；待配置订阅须明确选择"}>保留原渠道（仍有效时）；待配置订阅须明确选择<ListBox.ItemIndicator/></ListBox.Item>{direct&&!destinations.items.some(item=>item.id===direct)?<ListBox.Item id={direct} textValue={offPage(direct)}>{offPage(direct,fullNumbers.shown)}<ListBox.ItemIndicator/></ListBox.Item>:null}{destinations.items.map(item=><ListBox.Item key={item.id} id={item.id} textValue={String(item.source_intake_no)}>{item.source_intake_no}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>:null}
    </div>{capturedVersion&&capturedVersion!==detail.row_version?<p>{originalId?'内容已更新，请先点击「核对结果」。':canAdoptLatest?'内容已更新，请点击「使用最新内容」后再提交。':'内容已更新。'}</p>:null}<div className="note-controls"><HButton type="submit" data-action="submit-incident" isDisabled={!canSubmit} tone="secondary">{busy?'正在处理…':'提交明确操作'}</HButton>{showAdoptLatest?<><HButton type="button" data-action="adopt-incident-version" isDisabled={!canAdoptLatest} onClick={()=>{setCapturedVersion(detail.row_version);setReviewRequired(false);setState('idle');setMessage('已更新为最新内容，确认后再提交。');}} tone="secondary">使用最新内容</HButton><HButton type="button" data-action="clear-incident-input" isDisabled={draft.restoring||draft.recoveryBlocked} onClick={()=>{clearInput();setState('idle');setMessage('当前未提交输入已清除。');}} tone="secondary">清除当前输入</HButton></>:null}</div></HForm></section>:null}
    {showDetail&&detail&&internalNotesSeen.current?<IncidentInternalNotes principal={principal} detail={detail} otherBlocked={busy||unknown||hasInput||publicationBlocked||ownerBlocked||deliveryBlocked} onBlockedChange={setNotesBlocked} onChanged={refresh}/>:null}
    {showDetail&&detail&&publicationSeen.current?<IncidentPublicProgress principal={principal} detail={detail} otherBlocked={busy||unknown||hasInput||notesBlocked||ownerBlocked||deliveryBlocked} onBlockedChange={setPublicationBlocked} onChanged={refresh}/>:null}
    {showDetail&&detail&&ownerSeen.current?<IncidentOwnerTransfer principal={principal} detail={detail} otherBlocked={busy||unknown||hasInput||notesBlocked||publicationBlocked||deliveryBlocked} onBlockedChange={setOwnerBlocked} onChanged={refresh}/>:null}
    {message?<ToastFeedback revision={messageRevision} source="incident-candidates" state={state} role={state==='failed'||state==='unknown'||state==='denied'?'alert':'status'} data-incident-outcome>{message}</ToastFeedback>:null}
    {state==='committed'&&!originalId&&draft.canSubmit&&detail?.status!=='CLOSED'?<HButton type="button" data-action="new-incident-intent" isDisabled={!canStartNext} onClick={startNext} tone="secondary">开始下一次明确操作</HButton>:null}
    {originalId&&unknown?<p data-incident-unknown>{draft.enabled?'草稿仅保存在这台电脑。':'此页不保存草稿，刷新后输入会丢失。'}读取不会核对或重发操作。</p>:null}
    {originalId&&unknown?<DiagnosticCopy data={{operation_id:originalId,expected_row_version:pending?.body.expected_row_version??null}}/>:null}
    {originalId?<HButton type="button" data-action="check-incident-operation" isDisabled={busy||draft.restoring} onClick={()=>{void check();}} tone="secondary">核对结果</HButton>:null}
    {pending&&checkedUnknown&&unknown&&knownCommit.current!==originalId&&knownFailure.current!==originalId?<HButton type="button" data-action="replay-incident-operation" isDisabled={busy||draft.restoring} onClick={()=>{void send(pending,true);}} tone="secondary">重新提交</HButton>:null}
    {draft.enabled&&hasInput?<HButton type="button" data-action="discard-incident-draft" isDisabled={busy||draft.restoring||draft.recoveryBlocked} onClick={()=>{void draft.discard();}} tone="secondary">丢弃敏感恢复内容</HButton>:null}
    {showDetail?<section aria-label="关联个人报修"><h2>关联个人报修</h2>{reports.isError?busy?<p role="alert">{errorMessage(reports.error)}</p>:reports.items.length?<StaleRetry onRetry={refresh}/>:<ErrorState title="关联报修没有读出来" onRetry={refresh}/>:null}<ul>{reports.items.map(item=><li key={item.id}>{item.ticket_no??'无个人工单'} · {label(linkStateLabels,item.link_state)} · {label(impactLabels,item.impact_state)}</li>)}</ul>{page('报修',reports)}</section>:null}
    {showDetail?<section aria-label="公共故障历史"><h2>公共故障历史</h2>{history.isError?busy?<p role="alert">{errorMessage(history.error)}</p>:history.items.length?<StaleRetry onRetry={refresh}/>:<ErrorState title="故障历史没有读出来" onRetry={refresh}/>:null}<ul>{history.items.map(item=><li key={item.id}>记录 {item.event_ordinal} · {historyLabels[item.event_type]} · {item.occurred_at}{item.new_status?' · '+incidentStatusLabel(item.new_status):''}{item.new_scope?' · '+label(incidentScopeLabels,item.new_scope):''}{item.event_type==='incident.owner.transferred'?<p>操作人 {item.actor_principal_id} · 原负责人 {item.owner_transfer.previous.owner_principal_id} / {item.owner_transfer.previous.owner_team_id??'无团队'} → 新负责人 {item.owner_transfer.next.owner_principal_id} / {item.owner_transfer.next.owner_team_id??'无团队'}</p>:null}</li>)}</ul>{page('历史',history)}</section>:null}
    {showDetail&&wide?<section aria-label="各路通知投递"><h2>各路通知投递</h2><p>各路分别显示当前发送结果；个人工单、各人订阅和群通知保持独立。</p>{notifications.isError?busy?<p role="alert">{errorMessage(notifications.error)}</p>:notifications.items.length?<StaleRetry onRetry={refresh}/>:<ErrorState title="通知记录没有读出来" onRetry={refresh}/>:null}<ul>{notifications.items.map(item=><li key={item.id} data-delivery-id={item.delivery_id}>{item.audience_type==='GROUP'?'群渠道':'个人渠道'} · {item.side_effect_state==='UNKNOWN'?'发送结果待核对':notificationLabels[item.status]} · 尝试 {item.attempt_count} 次 · {item.created_at}</li>)}</ul>{!notifications.items.length&&!notifications.isError?<p>当前窗口暂无投递记录。</p>:null}{page('通知',notifications)}{detail?<IncidentDeliveryControls key={principal.principal_id+'|'+incidentId+'|lifecycle'} principal={principal} detail={detail} purpose="INCIDENT_LIFECYCLE" routes={notifications.items.map(item=>({deliveryId:item.delivery_id,status:item.status,effect:item.side_effect_state,attemptCount:item.attempt_count,label:item.audience_type==='GROUP'?'群渠道':'个人渠道'}))} readReady={readReady&&notifications.isSuccess&&!notifications.isFetching} otherBlocked={busy||unknown||hasInput||notesBlocked||publicationBlocked||ownerBlocked} onBlockedChange={setDeliveryBlocked} onChanged={refresh}/>:null}</section>:null}
    {showDetail&&wide?<><section aria-label="通知订阅窗口"><h2>各人通知订阅</h2>{fullNumbers.toggle}{subscriptionsLoading.visible?<BlockSkeleton label="正在加载通知订阅…" slow={subscriptionsLoading.slow}/>:subscriptions.isError?<InlineAlert tone="danger">通知订阅没有读出来，可使用现有读取入口再试。</InlineAlert>:null}<ul>{subscriptions.items.map(item=><li key={item.id} data-tip={'订阅编号 '+item.id}>订阅尾号 {subscriptionCode(item.id)} · {label(subscriptionStatusLabels,item.status)} · {label(impactLabels,item.impact_state)}{fullNumbers.shown?<small className="full-number"> · 订阅编号 {item.id}</small>:null}</li>)}</ul>{page('订阅',subscriptions)}</section><section aria-label="可关联来源窗口"><h2>可关联报修来源</h2>{linkableLoading.visible?<BlockSkeleton label="正在加载可关联来源…" slow={linkableLoading.slow}/>:linkable.isError?<InlineAlert tone="danger">关联来源没有读出来，可使用现有读取入口再试。</InlineAlert>:null}<ul>{linkable.items.map(item=><li key={item.id}>{item.ticket_no}</li>)}</ul>{page('来源',linkable)}</section></>:null}
  </div></article>;
}
