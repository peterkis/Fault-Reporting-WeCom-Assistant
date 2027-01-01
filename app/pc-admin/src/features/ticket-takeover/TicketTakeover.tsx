import {StepWorkflow} from '../../design/components/Drawer/NextStep';
import {SelectedSessions,useSeenSessions} from '../../app/SelectedSessions';
import {RadioGroup as HRadioGroup,Radio as HRadio} from "@heroui/react";
import {Button as HButton} from '../../design/components/Button/Button';
import {Checkbox as HCheckbox,Fieldset as HFieldset,Label as HLabel,ListBox} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {BoardConflictIntent} from '../board-actions/BoardConflictIntent';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,captureWorkbenchRead,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal,P2016TakeoverAction,P2016TakeoverCommand} from '../../api/client';
import type {P2016TakeoverSession} from '../../../../../contracts/p2_016_takeover_contracts';
import {clearSessionAuthorization,clearTicketAuthorization} from '../../app/authorization';
import {BLOCKING_OVERLAYS,clearPendingClaimIntent,consumePendingDetailIntent,emitShortcutHint,getDetailKeyboardBridge,hasBlockingOverlayOpen,hasSelfHandlingClaimAdmission,isEditableElement,registerDetailTakeover,usePendingDetailIntent} from '../efficiency/keyboard-store';
import type {DetailTakeoverController,DetailTargetIdentity} from '../efficiency/keyboard-store';
import {useTakeoverDraft} from './use-takeover-draft';
import type {TakeoverIntent,TakeoverInput} from './use-takeover-draft';
import {shortCodes} from '../../app/short-code';
import {useFullNumbers} from '../../app/FullNumbers';
import {markSelfWrite} from '../../design/motion/self-write';

type Intent=TakeoverIntent;
type Request={controller:AbortController;token:number;requireRead:()=>void};
export function TicketTakeover({ticketId,principal,onBlockedChange,boardMode=false}:{ticketId:string;principal:Principal;boardMode?:boolean;onBlockedChange:(blocked:boolean)=>void}){
 const client=useQueryClient(),generation=useRef(0),request=useRef<Request|null>(null),knownResult=useRef<{id:string;state:'succeeded'|'conflict'}|null>(null);
  const fullNumbers=useFullNumbers();
  const sessionsSeen=useSeenSessions();
 const teamReception=principal.ticket_communication_policy==='TEAM_TOPIC';
 const [team,setTeam]=useState(''),[choice,setChoice]=useState<P2016TakeoverCommand['communication_choice']|null>(teamReception?'RETAIN_CURRENT':'TAKE_SELECTED'),[selected,setSelected]=useState<readonly P2016TakeoverSession[]>([]),[cursor,setCursor]=useState<string|null>(null),[pending,setPending]=useState<Intent|null>(null),[state,setState]=useState<'idle'|'submitting'|'unknown'|'succeeded'|'conflict'|'denied'>('idle'),[message,setMessage,messageRevision]=useFeedbackState('');
 const context=useQuery({queryKey:['ticket-command-context',principal.principal_id,ticketId],queryFn:({signal})=>api.ticketCommandContext(ticketId,signal)});
 const targets=useQuery({queryKey:['ticket-takeover-targets',principal.principal_id,ticketId,team],queryFn:({signal})=>api.takeoverTargets(ticketId,team||null,signal),gcTime:0});
 const related=useQuery({queryKey:['ticket-related-conversations',principal.principal_id,ticketId,cursor],queryFn:({signal})=>api.relatedConversations(ticketId,cursor,signal),enabled:principal.ticket_communication_policy!=='TEAM_TOPIC',gcTime:0});
 const [settlementBlocked,setSettlementBlocked]=useState(false);
 const [open,setOpen]=useState(false);
 const [focusSeq,setFocusSeq]=useState(0);
 const sectionRef=useRef<HTMLElement|null>(null);
 const focusTargetRef=useRef<DetailTargetIdentity|null>(null);
 const focusFrameRef=useRef(0);
 const clearInput=()=>{setTeam('');setChoice(teamReception?'RETAIN_CURRENT':'TAKE_SELECTED');setSelected([]);setPending(null);};
 const restoreInput=(value:TakeoverInput)=>{setTeam(value.team);setChoice(value.choice);setSelected(value.sessions);};
 const draft=useTakeoverDraft({ticketId,principal,value:{team,choice,sessions:selected},pending,onRestore:copy=>{knownResult.current=null;restoreInput(copy.value);setPending(copy.pending);if(copy.pending){setState('unknown');setMessage((principal.ticket_takeover_draft_recovery_enabled?'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。':'结果未确认：网络中断，暂不确定是否已提交。点击「重新提交」，会按原操作编号提交，已提交的不会重复办理。'));}},onOperation:id=>{setPending(null);if(keepSettlement(id))return;knownResult.current=null;setState('unknown');setMessage('结果未知：敏感恢复内容不可用，只能只读核对原操作。');},onOperationCleared:()=>{generation.current++;request.current?.controller.abort();request.current=null;knownResult.current=null;setPending(null);setSettlementBlocked(false);setState('idle');setMessage('');},onSensitiveClear:()=>{generation.current++;request.current?.controller.abort();request.current=null;clearInput();setSettlementBlocked(false);if(!knownResult.current){setState('idle');setMessage('');}}});
 const busy=state==='submitting'||state==='unknown'||settlementBlocked||Boolean(boardMode&&state==='conflict'&&pending),blocked=busy||draft.restorationBlocked||draft.enabled&&!draft.canSubmit,navigationBlocked=busy||draft.enabled&&Boolean(team||!teamReception&&choice==='RETAIN_CURRENT'||selected.length)&&!draft.safeToLeave;
 useEffect(()=>{onBlockedChange(navigationBlocked);return()=>onBlockedChange(false);},[navigationBlocked,onBlockedChange]);
 useEffect(()=>()=>{generation.current++;request.current?.controller.abort();request.current=null;},[]);
 useEffect(()=>{if(!navigationBlocked)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[navigationBlocked]);
 const refresh=()=>{void Promise.all([['ticket-command-context',principal.principal_id,ticketId],['ticket-takeover-targets',principal.principal_id,ticketId],['ticket-related-conversations',principal.principal_id,ticketId],['detail',principal.principal_id,'ticket',ticketId],['board',principal.principal_id]].map(queryKey=>client.invalidateQueries({queryKey})));};
 const current=(entry:Request)=>{
  if(entry.token!==generation.current||request.current!==entry||entry.controller.signal.aborted)return false;
  try{entry.requireRead();return true;}catch{return false;}
 };
 const keepSettlement=(id:string,lookupFailed=false)=>{
  const known=knownResult.current;
  if(known?.id!==id)return false;
  setState(known.state);
  setSettlementBlocked(true);
  setMessage((known.state==='succeeded'?'已提交':'上次操作没有成功')+
   (lookupFailed?'；本次核对未完成。':'；')+'草稿未能清空：为避免重复提交，暂时只能查看。点击「核对结果」再次清除。');
  return true;
 };
 const replacedByAnotherOperation=(id:string)=>{
  const currentId=draft.currentOperation();
  if(!currentId||currentId===id)return false;
  knownResult.current=null;setSettlementBlocked(false);setPending(null);
  setState('unknown');setMessage('另一个页面已开始新的操作，点击「核对结果」查看。');
  return true;
 };
 const mutation=useMutation({mutationKey:['ticket-takeover',principal.principal_id,ticketId],mutationFn:({intent,entry}:{intent:Intent;entry:Request})=>api.takeoverTicket(ticketId,intent.action,intent.command,principal.csrf_token,entry.controller.signal),
  onSuccess:async(_result,{intent,entry})=>{if(!current(entry))return;markSelfWrite(principal.principal_id,{kind:'ticket',id:ticketId});knownResult.current={id:intent.command.client_command_id,state:'succeeded'};clearInput();setState('succeeded');setMessage(intent.action==='takeover-and-start'?'已接管并开始处理，正在读取当前工单事实。':'已接管处理责任，正在读取当前工单事实。');refresh();const cleaned=await draft.settle(intent.command.client_command_id);if(current(entry)&&!replacedByAnotherOperation(intent.command.client_command_id)&&!cleaned)keepSettlement(intent.command.client_command_id);},
  onError:async(error,{intent,entry})=>{if(!current(entry))return;if(error instanceof ApiError){setPending(boardMode&&error.status===409?intent:null);setState(error.status===409?'conflict':'denied');setMessage(error.status===409?'操作冲突，请读取当前工单、处理组和会话后重新明确确认。':errorMessage(error));if(error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else if(error.status===404)void clearTicketAuthorization(client,principal.principal_id,ticketId,error);if(!(boardMode&&error.status===409))await draft.knownFailure(intent.command.client_command_id).catch(()=>{});if(current(entry))refresh();}else{setPending(intent);setState('unknown');setMessage(unknownCommandMessage(error,principal.ticket_takeover_draft_recovery_enabled?'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。':'结果未确认：网络中断，暂不确定是否已提交。点击「重新提交」，会按原操作编号提交，已提交的不会重复办理。',principal.ticket_takeover_draft_recovery_enabled?'check':'resubmit'));}},
  onSettled:(_result,_error,{entry})=>{if(request.current===entry&&entry.token===generation.current)request.current=null;}});
 const acknowledgement=useMutation({mutationKey:['ticket-takeover-ack',principal.principal_id,ticketId],mutationFn:({id,entry}:{id:string;entry:Request})=>api.takeoverAcknowledgement(ticketId,id,entry.controller.signal),onSuccess:async(result,{id,entry})=>{if(!current(entry)||replacedByAnotherOperation(id))return;if(result.state==='UNKNOWN'){if(keepSettlement(id,true))return;setState('unknown');setMessage('结果仍未知；未找到终态不表示原操作未提交，请继续只读核对。');return;}if(result.state==='COMMITTED')markSelfWrite(principal.principal_id,{kind:'ticket',id:ticketId});knownResult.current={id,state:result.state==='COMMITTED'?'succeeded':'conflict'};if(!draft.hasRetainedInput())clearInput();else setPending(null);setState(result.state==='COMMITTED'?'succeeded':'conflict');setMessage(result.state==='COMMITTED'?'已核对原操作：已提交，正在读取当前工单事实。':'原操作已明确失败，请读取当前事实后确认新的操作。');refresh();const cleaned=await draft.settle(id,result.state==='FAILED');if(!current(entry)||replacedByAnotherOperation(id))return;if(cleaned)setSettlementBlocked(false);else keepSettlement(id);},onError:(error,{id,entry})=>{if(!current(entry)||replacedByAnotherOperation(id))return;if(!keepSettlement(id,true)){setState('unknown');setMessage('只读核对失败，原操作仍未知；未发送新的操作。');}if(error instanceof ApiError&&error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else if(error instanceof ApiError&&error.status===404)void clearTicketAuthorization(client,principal.principal_id,ticketId,error);},onSettled:(_result,_error,{entry})=>{if(request.current===entry&&entry.token===generation.current)request.current=null;}});
 const send=async(intent:Intent)=>{if(request.current||!workbenchTransportWritable())return;const controller=new AbortController(),entry={controller,token:generation.current,requireRead:captureWorkbenchRead(controller.signal)};request.current=entry;knownResult.current=null;setSettlementBlocked(false);setPending(intent);setState('submitting');setMessage('正在提交接管…');try{await draft.prepare(intent);}catch{if(current(entry)){request.current=null;setState('denied');setMessage('恢复存储尚未准备，本次未发送新的操作。');}return;}if(current(entry))mutation.mutate({intent,entry});};
 const check=()=>{const id=pending?.command.client_command_id??draft.operationId;if(!id||request.current)return;if(!principal.ticket_takeover_draft_recovery_enabled&&pending){void send(pending);return;}const controller=new AbortController(),entry={controller,token:generation.current,requireRead:captureWorkbenchRead(controller.signal)};request.current=entry;setState('submitting');setMessage('正在只读核对原操作…');acknowledgement.mutate({id,entry});};
 const permitted=(action:P2016TakeoverAction)=>context.data?.allowed_actions.includes(action)===true&&targets.data?.allowed_actions.includes(action)===true;
 const available=permitted('takeover')||permitted('takeover-and-start');
 const takeoverStatus:DetailTakeoverController['status']=available?'available':context.isError||targets.isError?'error':context.isPending||targets.isPending?'pending':'unavailable';
 const openWorkflow=useCallback((target:DetailTargetIdentity)=>{focusTargetRef.current=target;setOpen(true);setFocusSeq(seq=>seq+1);return true;},[]);
 const canOwnTakeoverClaim=useCallback((expected:DetailTargetIdentity|null):boolean=>{
  if(!expected||expected.canonicalKind!=='ticket'||expected.canonicalId!==ticketId){
   return false;
  }
  const detail=getDetailKeyboardBridge();
  if(
   !detail?.open||
   detail.blocked||
   detail.kind!==expected.requestedKind||
   detail.id!==expected.requestedId||
   detail.item?.kind!==expected.canonicalKind||
   detail.item?.id!==expected.canonicalId
  ){
   return false;
  }
  if(hasBlockingOverlayOpen())return false;
  const root=sectionRef.current;
  if(root?.closest('[inert],[aria-hidden="true"]'))return false;
  const active=document.activeElement;
  if(isEditableElement(active))return false;
  if(active instanceof Element&&active.closest(BLOCKING_OVERLAYS))return false;
  return true;
 },[ticketId]);
 useEffect(()=>{
  registerDetailTakeover(ticketId,{status:takeoverStatus,open:openWorkflow});
  return()=>registerDetailTakeover(ticketId,null);
 },[ticketId,takeoverStatus,openWorkflow]);
 const pendingDetailIntent=usePendingDetailIntent();
 const pendingClaim=pendingDetailIntent&&pendingDetailIntent.principalId===principal.principal_id&&pendingDetailIntent.kind==='ticket'&&pendingDetailIntent.id===ticketId&&pendingDetailIntent.action==='claim'?pendingDetailIntent:null;
 const pendingClaimSeq=pendingClaim?.seq??null;
 useEffect(()=>{
  if(pendingClaimSeq===null)return;
  const cancel=()=>clearPendingClaimIntent(pendingClaimSeq);
  const onFocusIn=(event:FocusEvent)=>{
   if(event.target instanceof Element&&sectionRef.current?.contains(event.target))return;
   cancel();
  };
  document.addEventListener('focusin',onFocusIn,true);
  document.addEventListener('pointerdown',cancel,true);
  document.addEventListener('click',cancel,true);
  return()=>{
   document.removeEventListener('focusin',onFocusIn,true);
   document.removeEventListener('pointerdown',cancel,true);
   document.removeEventListener('click',cancel,true);
  };
 },[pendingClaimSeq]);
 useEffect(()=>{
  if(!pendingClaim||takeoverStatus==='pending')return;
  const expected:DetailTargetIdentity={
   requestedKind:pendingClaim.requestedKind??pendingClaim.kind,
   requestedId:pendingClaim.requestedId??pendingClaim.id,
   canonicalKind:'ticket',
   canonicalId:ticketId,
  };
  consumePendingDetailIntent(principal.principal_id,'ticket',ticketId,'claim');
  const selfAllowed=context.isSuccess&&!context.isError&&hasSelfHandlingClaimAdmission(principal,context.data.allowed_actions);
  if(selfAllowed)return;
  if(!canOwnTakeoverClaim(expected))return;
  if(takeoverStatus==='available'){openWorkflow(expected);}
  else if(takeoverStatus==='error'){emitShortcutHint('暂时无法确认工单操作，请稍后再试');}
  else{emitShortcutHint('这张工单现在不能领取');}
 },[pendingClaim,principal,ticketId,takeoverStatus,context.isSuccess,context.isError,context.data,canOwnTakeoverClaim,openWorkflow]);
 useEffect(()=>{
  if(focusSeq===0)return;
  const expected=focusTargetRef.current;
  if(!canOwnTakeoverClaim(expected))return;
  const focusFirstField=()=>{
   const root=sectionRef.current;
   if(!root)return false;
   root.scrollIntoView({block:'nearest',behavior:'auto'});
   const trigger=root.querySelector<HTMLElement>('.workbench-select [data-slot="select-trigger"]');
   if(trigger&&!(trigger instanceof HTMLButtonElement&&trigger.disabled)&&trigger.getAttribute('aria-disabled')!=='true'){
    trigger.focus({preventScroll:true});
    return document.activeElement===trigger;
   }
   const fallback=root.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"]), input:not(:disabled), [tabindex]:not([tabindex="-1"])');
   if(fallback){
    fallback.focus({preventScroll:true});
    return document.activeElement===fallback;
   }
   root.tabIndex=-1;
   root.focus({preventScroll:true});
   return document.activeElement===root;
  };
  cancelAnimationFrame(focusFrameRef.current);
  focusFrameRef.current=0;
  if(!focusFirstField()){
   focusFrameRef.current=requestAnimationFrame(()=>{
    focusFrameRef.current=0;
    if(!canOwnTakeoverClaim(expected))return;
    const root=sectionRef.current;
    if(root&&(!document.activeElement||!root.contains(document.activeElement))){
     focusFirstField();
    }
   });
  }
  return()=>cancelAnimationFrame(focusFrameRef.current);
 },[focusSeq,canOwnTakeoverClaim]);
 const selectedCurrent=selected.every(item=>!related.data?.items.some(row=>row.session_id===item.session_id&&(row.session_row_version!==String(item.expected_row_version)||!row.take_allowed)));
 const canSend=(action:P2016TakeoverAction)=>!blocked&&draft.canSubmit&&!request.current&&Boolean(team&&choice)&&!context.isPending&&!context.isError&&!targets.isPending&&!targets.isError&&permitted(action)&&workbenchTransportWritable()&&(choice==='RETAIN_CURRENT'||selected.length>0&&!related.isPending&&!related.isError&&selectedCurrent);
 const submit=(action:P2016TakeoverAction)=>{if(!canSend(action)||!context.data||!choice)return;const base={client_command_id:crypto.randomUUID(),expected_version:context.data.version,reason_code:'WORKBENCH_TAKEOVER',resolver_team_id:team};let command:P2016TakeoverCommand;if(choice==='RETAIN_CURRENT')command={...base,communication_choice:choice,sessions:[]};else{const [first,...rest]=selected;if(!first)return;command={...base,communication_choice:choice,sessions:[first,...rest]};}send(Object.freeze({action,command:Object.freeze(command)}));};
 const toggle=(id:string,revision:string,allowed:boolean)=>{if(blocked)return;setSelected(previous=>previous.some(row=>row.session_id===id)?previous.filter(row=>row.session_id!==id):allowed&&previous.length<8?[...previous,{session_id:id,expected_row_version:Number(revision)}]:previous);};
  // Codex review: one short-code map per render, shared by the candidate rows and the selected list.
  const sessionCodes=shortCodes([...(related.data?.items??[]).map(item=>item.session_id),...selected.map(item=>item.session_id),...sessionsSeen.seen.current.keys()]);
 sessionsSeen.remember(related.data?.items);
 return <StepWorkflow readState={context.isError||targets.isError?'unknown':context.isLoading||targets.isLoading?'pending':'ready'} action="takeover" label="接管处理" available={available} open={open} onOpenChange={setOpen} attention={Boolean(boardMode||pending||draft.operationId||draft.restorationBlocked||draft.needsReload||related.isError||team||!teamReception&&choice==='RETAIN_CURRENT'||selected.length||message)}><section ref={sectionRef} className="ticket-notes ticket-takeover" aria-label="本人接管工单"><h3>接管处理责任</h3><p>处理责任由{principal.display_name}承接，沟通责任按下方明确选择处理。</p>
    {context.isError||targets.isError?<><p role="alert">{errorMessage(context.error??targets.error)}</p><HButton type="button" data-action="refresh-takeover" isDisabled={busy} onClick={refresh} tone="secondary">重试读取接管选项</HButton></>:null}
  <WorkbenchSelect label={<>接管处理组</>} value={team} isDisabled={blocked||(targets.isPending||targets.isError)} onChange={event=>setTeam(event)}><ListBox.Item id="" textValue={"请选择本人的处理组"}>请选择本人的处理组<ListBox.ItemIndicator/></ListBox.Item>{targets.data?.resolver_teams.map(group=><ListBox.Item key={group.team_id} id={group.team_id} textValue={String(group.display_name)}>{group.display_name}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
  {principal.ticket_communication_policy==='TEAM_TOPIC'?<p>变更工单责任不改变团队接待。</p>:<HRadioGroup className="workbench-radio-group" name={'takeover-communication-'+ticketId} value={choice??''} onChange={next=>{if(next==="RETAIN_CURRENT"){setChoice('RETAIN_CURRENT');setSelected([]);}if(next==="TAKE_SELECTED"){setChoice('TAKE_SELECTED');}}} isDisabled={blocked}><HLabel>本次接管的沟通责任</HLabel><HRadio value={"RETAIN_CURRENT"}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>保留当前沟通责任</HRadio.Content></HRadio><HRadio value={"TAKE_SELECTED"}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>同时接管下方明确选择的沟通会话</HRadio.Content></HRadio></HRadioGroup>}
  {choice==='TAKE_SELECTED'?<>{related.isError?<p role="alert">{errorMessage(related.error)}</p>:null}<p>已选择 {selected.length} 个会话（最多 8 个）。</p>{fullNumbers.toggle}<ul className="conversation-choices">{related.data?.items.map(row=><li key={row.session_id} data-tip={'会话编号 '+row.session_id}><HCheckbox data-session-choice={row.session_id} isSelected={selected.some(item=>item.session_id===row.session_id)} isDisabled={blocked||!selected.some(item=>item.session_id===row.session_id)&&(!row.take_allowed||selected.length>=8)} onChange={()=>toggle(row.session_id,row.session_row_version,row.take_allowed)}><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>会话尾号 {(sessionCodes.get(row.session_id)??row.session_id)} · {row.conversation_principal_name??'尚未分配沟通人'}{fullNumbers.shown?<small className="full-number"> · 会话编号 {row.session_id}</small>:<span className="sr-only">，会话编号 {row.session_id}</span>}{!row.take_allowed?<small>当前不可接管</small>:null}</HCheckbox.Content></HCheckbox></li>)}</ul><SelectedSessions selected={selected.map(row=>row.session_id)} page={related.data?.items??[]} seen={sessionsSeen.seen.current} codes={sessionCodes} fullShown={fullNumbers.shown} disabled={blocked} onCancel={id=>toggle(id,'',false)}/>{cursor?<HButton type="button" isDisabled={blocked||(related.isPending||related.isError)} onClick={()=>setCursor(null)} tone="secondary">回到首批会话</HButton>:null}{related.data?.next_cursor?<HButton type="button" isDisabled={blocked||(related.isPending||related.isError)} onClick={()=>setCursor(related.data.next_cursor)} tone="secondary">下一批关联会话</HButton>:null}</>:null}
  <HButton type="button" data-action="takeover" isDisabled={!canSend('takeover')} onClick={()=>submit('takeover')} tone="secondary">确认接管</HButton><HButton type="button" data-action="takeover-and-start" isDisabled={!canSend('takeover-and-start')} onClick={()=>submit('takeover-and-start')} tone="secondary">接管并开始处理</HButton>
  {draft.enabled?<DraftStatus data-takeover-draft-status role="status">{draft.message}</DraftStatus>:null}
  {draft.needsReload?<HButton type="button" data-action="refresh-takeover-form" onClick={()=>window.location.reload()} tone="secondary">重新读取接管表单</HButton>:null}
  {(state==='unknown'||settlementBlocked)&&(pending||draft.operationId)?<HButton type="button" data-action="check-takeover-command" onClick={check} tone="secondary">{!principal.ticket_takeover_draft_recovery_enabled&&pending?'重新提交':'核对结果'}</HButton>:null}
  {draft.enabled&&Boolean(team||!teamReception&&choice==='RETAIN_CURRENT'||selected.length)&&!blocked?<HButton type="button" data-action="discard-takeover-draft" onClick={()=>{knownResult.current=null;void draft.discard();}} tone="secondary">丢弃选择内容</HButton>:null}{message?<ToastFeedback revision={messageRevision} source="ticket-takeover" state={state} role={['unknown','denied','conflict'].includes(state)?'alert':'status'}>{message}</ToastFeedback>:null}
    {boardMode&&state==='conflict'&&pending?<BoardConflictIntent original={pending} onAdopt={current=>{return draft.knownFailure(pending.command.client_command_id).then(cleaned=>{if(!current())return;if(!cleaned){setMessage('草稿未能清空：为避免重复提交，暂时只能查看。点击重试。');return;}setPending(null);setState('idle');setMessage('已保留填写内容，请按当前事实明确新的操作。');refresh();}).catch(()=>{if(current())setMessage('草稿未能清空：为避免重复提交，暂时只能查看。点击重试。');});}}/>:null}
 </section></StepWorkflow>;
}
