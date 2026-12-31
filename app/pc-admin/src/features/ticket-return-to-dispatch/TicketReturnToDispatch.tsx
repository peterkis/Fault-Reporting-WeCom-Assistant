import {StepEntry,useStepRead} from '../../design/components/Drawer/NextStep';
import type {StepReadState} from '../../design/components/Drawer/NextStep';
import {DetailDialog} from '../../app/DetailDialog';
import {RadioGroup as HRadioGroup,Radio as HRadio} from "@heroui/react";
import {Button as HButton} from '../../design/components/Button/Button';
import {Checkbox as HCheckbox,Fieldset as HFieldset,Label as HLabel,ListBox,TextArea as HTextArea} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {DialogAlert,DialogDraftAlert,useDialogToast} from '../../app/DialogFeedback';
import {DiagnosticCopy} from '../../app/DiagnosticCopy';
// T09 consumer SOURCE after original55c true FORM_PRESENT RED. Runtime remains NOT_RUN.
// Local production-bundle validation does not enable the default-off feature or authorize deployment.
import {useEffect,useId,useRef,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,captureWorkbenchRead,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal} from '../../api/client';
import type {P2016ReturnToDispatchCommand} from '../../../../../contracts/workbench_return_to_dispatch_contracts';
import {DraftError} from '../drafts/encrypted-drafts';
import {clearSessionAuthorization,clearTicketAuthorization} from '../../app/authorization';
import {EMPTY_RETURN,createReturnCommand,hasReturnInput,isReturnChoiceRevocation,readReturnChoices,returnInputSnapshot,useReturnDraft} from './use-return-draft';
import type {ReturnCopy,ReturnFence,ReturnInput} from './use-return-draft';
import {shortCodes} from '../../app/short-code';
import {useFullNumbers} from '../../app/FullNumbers';
import {markSelfWrite} from '../../design/motion/self-write';
import {forgetRecoveredCommand,useCommandRecovery} from '../optimistic/command-recovery';

type State='idle'|'preparing'|'submitting'|'checking'|'unknown'|'conflict'|'failed'|'denied'|'committed';
interface Job extends ReturnFence {controller:AbortController;generation:number;mode:'command'|'ack'|'review'|'privacy'}
interface CommandVariables {command:P2016ReturnToDispatchCommand;snapshot:string;csrfToken:string|null;job:Job}
interface AckVariables {commandId:string;snapshot:string|null;job:Job}
const sameId=(left:string,right:string|null)=>right!==null&&left.toLowerCase()===right.toLowerCase();
const boundedVersion=(value:string)=>/^[1-9][0-9]{0,18}$/u.test(value)&&BigInt(value)<=2147483647n;

export function TicketReturnToDispatch({ticketId,principal,onBlockedChange}:{ticketId:string;principal:Principal;onBlockedChange:(blocked:boolean)=>void}){
  const client=useQueryClient(),generation=useRef(0),request=useRef<Job|null>(null);
  const fullNumbers=useFullNumbers();
  const [value,setValue]=useState<ReturnInput>(EMPTY_RETURN),latest=useRef(value);latest.current=value;
  const [pending,setPending]=useState<P2016ReturnToDispatchCommand|null>(null),pendingRef=useRef(pending);pendingRef.current=pending;
  const pendingSnapshot=useRef<string|null>(null),[opaque,setOpaque]=useState<string|null>(null),opaqueRef=useRef(opaque);opaqueRef.current=opaque;
  const knownTerminal=useRef<{commandId:string;state:'COMMITTED'|'FAILED'}|null>(null);
  const forgetMutationViews=useRef<(variables?:unknown)=>void>(()=>{});
  const storedId=useRef<string|null>(null),seenSessions=useRef(new Map<string,string>()),[cursor,setCursor]=useState<string|null>(null),[state,setState]=useState<State>('idle'),[message,setMessage,messageRevision]=useFeedbackState('');
  const [reviewRequired,setReviewRequired]=useState(false),[cleanupBlocked,setCleanupBlocked]=useState(false),[dialogOpen,setDialogOpen]=useState(false),holderId=useId();
  const context=useQuery({queryKey:['ticket-command-context',principal.principal_id,ticketId],queryFn:({signal})=>api.ticketCommandContext(ticketId,signal)});
  const allowed=principal.ticket_return_to_dispatch_enabled&&Boolean(context.data?.allowed_actions.includes('return-to-dispatch'));
  const busy=['preparing','submitting','checking'].includes(state),unknown=state==='unknown';
  const clearSensitive=()=>{
    const id=pendingRef.current?.client_command_id??opaqueRef.current??storedId.current,shown=hasReturnInput(latest.current)||pendingRef.current!==null;
    generation.current++;request.current?.controller.abort();request.current=null;
    forgetMutationViews.current(); // Mutation variables also contain the protected original body/snapshot.
    latest.current=EMPTY_RETURN;pendingRef.current=null;pendingSnapshot.current=null;opaqueRef.current=id;
    setValue(EMPTY_RETURN);setPending(null);setOpaque(id);setCursor(null);setReviewRequired(false);
    const known=id&&knownTerminal.current?.commandId===id?knownTerminal.current:null;
    if(known){setCleanupBlocked(true);setReviewRequired(true);}
    setState(known?(known.state==='COMMITTED'?'committed':'failed'):id?'unknown':'idle');
    // Nothing was typed or pending and no original operation exists: there was nothing on screen to stop showing.
    if(known||id||shown)setMessage(known?'上次操作已有结果，内容已隐藏。点击「核对结果」查看最新情况。':id?'结果未确认：内容已隐藏。点击「核对结果」，不要重复提交。':'当前退回内容已停止展示。');
  };
  const draft=useReturnDraft({ticketId,principal,value,pending,actionAllowed:allowed,
    onRestore:copy=>{latest.current=copy.value;pendingRef.current=copy.pending;pendingSnapshot.current=copy.pending?returnInputSnapshot(copy.value):null;setValue(copy.value);setPending(copy.pending);if(copy.pending){setState('unknown');setMessage('结果未确认：已找回上次的填写内容。先点击「核对结果」，不会自动提交。');}},
    onOperation:id=>{
      const previous=pendingRef.current?.client_command_id??opaqueRef.current;
      if(previous&&previous!==id){generation.current++;request.current?.controller.abort();request.current=null;}
      pendingRef.current=null;pendingSnapshot.current=null;opaqueRef.current=id;setPending(null);setOpaque(id);
      const known=knownTerminal.current?.commandId===id?knownTerminal.current:null;
      if(known){setCleanupBlocked(true);setReviewRequired(true);setState(known.state==='COMMITTED'?'committed':'failed');setMessage('草稿未能清空：上次操作已有结果。为避免重复提交，暂时只能查看。点击重试。');}
      else{setState('unknown');setMessage('上次操作的结果还没确认；可以只读核对，无需当前退回或所选会话的写权限。');}
    },onOperationCleared:conflict=>{generation.current++;request.current?.controller.abort();request.current=null;knownTerminal.current=null;storedId.current=null;opaqueRef.current=null;pendingRef.current=null;pendingSnapshot.current=null;setOpaque(null);setPending(null);setCleanupBlocked(false);setReviewRequired(true);setState('idle');setMessage(conflict?'本页输入未保存，请先自行留存。':'上次操作已结束，请重新核对后处理。');},onSensitiveClear:clearSensitive});
  storedId.current=draft.operationId;
  const recoveryScope={principal:principal.principal_id,kind:'ticket',itemId:ticketId};
  const undo=useCommandRecovery(recoveryScope,'return');
  const originalId=pending?.client_command_id??opaque??draft.operationId??(undo?.unknown?undo.intent.id:null);
  const blocked=busy||unknown||Boolean(undo)||cleanupBlocked||draft.restorationBlocked||draft.restoring;
  const navigationBlocked=busy||cleanupBlocked||((unknown||hasReturnInput(value))&&!draft.safeToLeave);
  const selectionVisible=value.choice==='TRANSFER_SELECTED'&&allowed&&!unknown;
  const targets=useQuery({queryKey:['ticket-return-to-dispatch-targets',principal.principal_id,ticketId,value.target,returnInputSnapshot(value)],
    queryFn:({signal})=>api.returnCommunicationTargets(ticketId,value.target,value.sessions,signal),enabled:selectionVisible&&value.sessions.length>0&&!busy&&!draft.restoring,gcTime:0});
  const related=useQuery({queryKey:['ticket-related-conversations',principal.principal_id,ticketId,cursor],
    queryFn:({signal})=>api.relatedConversations(ticketId,cursor,signal),enabled:selectionVisible&&!busy&&!draft.restoring,gcTime:0});
  useEffect(()=>{onBlockedChange(navigationBlocked);return()=>onBlockedChange(false);},[navigationBlocked,onBlockedChange]);
  useEffect(()=>()=>{generation.current++;request.current?.controller.abort();},[]);
  const authorizationSnapshot=JSON.stringify([principal.principal_id,principal.csrf_token,principal.authorization_revision]);
  const previousAuthorization=useRef(authorizationSnapshot);
  useEffect(()=>{
    if(previousAuthorization.current===authorizationSnapshot)return;previousAuthorization.current=authorizationSnapshot;
    if(request.current)clearSensitive(); // The global epoch guard rejects the old response; this also releases its busy UI job.
  },[authorizationSnapshot]);
  useEffect(()=>{if(!navigationBlocked)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[navigationBlocked]);
  const roleSnapshot=JSON.stringify(principal.roles);
  useEffect(()=>{
    if(principal.roles.some(role=>role==='ADMIN'||role==='DISPATCHER'||role==='HANDLER'))return;
    // This is only a denial fence. Fresh server allowed_actions still grants the original command.
    if(request.current?.mode!=='ack'&&hasReturnInput(latest.current))denySensitive({value:latest.current,pending:pendingRef.current},pendingRef.current?.client_command_id??opaqueRef.current);
    void client.cancelQueries({queryKey:['ticket-return-to-dispatch-targets',principal.principal_id,ticketId]},{revert:false});
    client.removeQueries({queryKey:['ticket-return-to-dispatch-targets',principal.principal_id,ticketId]});
    // A pending/opaque ACK is not aborted merely because dispatch authority disappears.
  },[client,principal.principal_id,ticketId,roleSnapshot]);
  const current=(job:Job)=>{try{job.requireCurrent();return true;}catch{return false;}};
  const end=(job:Job)=>{if(request.current===job)request.current=null;};
  const begin=(mode:Job['mode']):Job|null=>{
    if(request.current||mode==='command'&&(!client.getQueryData<Principal>(['session'])?.ticket_return_to_dispatch_enabled
      ||pendingRef.current!==null||opaqueRef.current!==null||storedId.current!==null))return null;
    const controller=new AbortController(),token=++generation.current,read=captureWorkbenchRead(controller.signal);
    const job:Job={controller,signal:controller.signal,generation:token,mode,requireCurrent:()=>{
      controller.signal.throwIfAborted();read();
      const session=client.getQueryData<Principal>(['session']),ticketState=client.getQueryState(['ticket-command-context',principal.principal_id,ticketId]);
      if(request.current!==job||generation.current!==token||session&&session.principal_id!==principal.principal_id
        ||mode==='command'&&session&&!session.ticket_return_to_dispatch_enabled||mode==='command'&&session&&!session.roles.some(role=>role==='ADMIN'||role==='DISPATCHER'||role==='HANDLER')||ticketState?.error instanceof ApiError&&[401,403,404].includes(ticketState.error.status))throw new DOMException('RETURN_REQUEST_CHANGED','AbortError');
      // Deliberately no allowed_action/Control-write check: the original ACK is a Ticket READ.
    }};request.current=job;return job;
  };
  const refresh=()=>{for(const key of [
    ['ticket-command-context',principal.principal_id,ticketId],['detail',principal.principal_id,'ticket',ticketId],['board',principal.principal_id],
    ['ticket-related-conversations',principal.principal_id,ticketId],['ticket-return-to-dispatch-targets',principal.principal_id,ticketId],
    ['item-conversations',principal.principal_id,'ticket',ticketId],
  ])void client.invalidateQueries({queryKey:key});};
  const freshRead=async(job:Job)=>{
    job.requireCurrent();const fresh=await api.bootstrap(job.signal);job.requireCurrent();
    if(fresh.principal_id!==principal.principal_id)throw new DraftError('DRAFT_IDENTITY_CHANGED');
    client.setQueryData(['session'],fresh);if((job.mode==='command'||job.mode==='review')&&!fresh.ticket_return_to_dispatch_enabled)throw new DraftError('DRAFT_DISABLED');
    const ticket=await api.ticketCommandContext(ticketId,job.signal);job.requireCurrent();
    client.setQueryData(['ticket-command-context',principal.principal_id,ticketId],ticket);return {fresh,ticket};
  };
  const applyKnown=(commandId:string,outcome:'COMMITTED'|'FAILED',snapshot:string|null,cleaned:boolean,job:Job)=>{
    job.requireCurrent();knownTerminal.current={commandId,state:outcome};pendingRef.current=null;pendingSnapshot.current=null;setPending(null);
    // An opaque ACK has no authenticated original form snapshot, so it never wipes a newer local input.
    if(outcome==='COMMITTED'&&snapshot!==null)setValue(input=>returnInputSnapshot(input)===snapshot?EMPTY_RETURN:input);
    opaqueRef.current=cleaned?null:commandId;setOpaque(cleaned?null:commandId);setCleanupBlocked(!cleaned);
    setReviewRequired(outcome==='FAILED'||snapshot===null&&hasReturnInput(latest.current)||snapshot!==null&&returnInputSnapshot(latest.current)!==snapshot);
    setState(outcome==='COMMITTED'?'committed':'failed');
    setMessage((outcome==='COMMITTED'?'原操作已核对为提交，正在读取当前工单事实。':'原操作已明确失败，当前输入保留；请重新读取并确认。')
      +(cleaned?'':' 原恢复标记清理尚未确认；禁止新提交，可继续只读核对。'));refresh();
  };
  // A command 403/404 may concern a selected Session/target. Confirm Ticket READ before any whole-Ticket purge.
  const denySensitive=(copy:ReturnCopy,commandId:string|null)=>{
    clearSensitive();if(commandId){opaqueRef.current=commandId;setOpaque(commandId);setState('unknown');}
    const job=begin('privacy');if(!job)return;setState('checking');
    void(async()=>{
      await freshRead(job);job.requireCurrent();
      const cleaned=await draft.dropSensitive(copy,job);job.requireCurrent();setCleanupBlocked(!cleaned);setState(commandId?'unknown':'idle');
      if(!cleaned)setMessage('草稿未能清空：本机草稿已被更新，内容已隐藏。为避免重复提交，请重新打开详情。');
    })().catch(error=>{
      if(!current(job))return;
      if(error instanceof ApiError&&error.status===401||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED')void clearSessionAuthorization(client,principal.principal_id,401,'revoked');
      else if(error instanceof ApiError&&[403,404].includes(error.status))void clearTicketAuthorization(client,principal.principal_id,ticketId,error);
      else setMessage('草稿未能清空：内容已隐藏。为避免重复提交，暂时只能查看。点击「核对结果」。');
    }).finally(()=>end(job));
  };
  const selectionError=targets.error??related.error,handledSelectionError=useRef<unknown>(null);
  useEffect(()=>{
    if(selectionError===handledSelectionError.current)return;handledSelectionError.current=selectionError;
    if(selectionError instanceof ApiError&&[403,404].includes(selectionError.status))denySensitive({value:latest.current,pending:pendingRef.current},pendingRef.current?.client_command_id??opaqueRef.current);
    // 503/offline remains a temporary read failure; keep the current input and encrypted revision.
  },[selectionError]);
  const command=useMutation({mutationKey:['ticket-return-to-dispatch',principal.principal_id,ticketId],gcTime:0,
    mutationFn:async(variables:CommandVariables)=>{variables.job.requireCurrent();const result=await api.returnTicket(ticketId,variables.command,variables.csrfToken,variables.job.signal);variables.job.requireCurrent();return result;},
    onSuccess:async(_result,variables)=>{
      if(!current(variables.job))return;markSelfWrite(principal.principal_id,{kind:'ticket',id:ticketId});knownTerminal.current={commandId:variables.command.client_command_id,state:'COMMITTED'};
      try{variables.job.requireCurrent();const cleaned=await draft.settleKnown(variables.command.client_command_id,variables.job);variables.job.requireCurrent();applyKnown(variables.command.client_command_id,'COMMITTED',variables.snapshot,cleaned,variables.job);}
      catch{if(current(variables.job)){setCleanupBlocked(true);setOpaque(variables.command.client_command_id);setState('committed');setMessage('原操作返回已提交，但恢复清理尚未确认；禁止新提交，请继续只读核对。');refresh();}}
    },
    onError:async(error,variables)=>{
      if(!current(variables.job))return;
      if(error instanceof ApiError&&[401,403,404].includes(error.status)){
        if(error.status===401){clearSensitive();void clearSessionAuthorization(client,principal.principal_id,401,'revoked');}
        else denySensitive({value:latest.current,pending:variables.command},variables.command.client_command_id);
        return;
      }
      if(error instanceof ApiError){
        knownTerminal.current={commandId:variables.command.client_command_id,state:'FAILED'};
        try{variables.job.requireCurrent();const cleaned=await draft.settleKnown(variables.command.client_command_id,variables.job,true);variables.job.requireCurrent();applyKnown(variables.command.client_command_id,'FAILED',variables.snapshot,cleaned,variables.job);setState(error.status===409?'conflict':'failed');setMessage((error.status===409?'内容已被他人更新：你的修改还在，查看最新内容后再提交。':errorMessage(error))+(cleaned?'':' 恢复清理尚未确认，禁止新提交，请只读核对。'));}
        catch{if(current(variables.job)){setCleanupBlocked(true);setOpaque(variables.command.client_command_id);setState('failed');setMessage('草稿未能清空：上次操作没有成功。为避免重复提交，暂时只能查看。点击「核对结果」。');}}
      }else{variables.job.requireCurrent();pendingRef.current=variables.command;setPending(variables.command);setState('unknown');setMessage(unknownCommandMessage(error,'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。'));}
    },onSettled:(_result,_error,variables)=>{end(variables.job);forgetMutationViews.current(variables);},
  });
  const acknowledgement=useMutation({mutationKey:['ticket-return-to-dispatch-ack',principal.principal_id,ticketId],gcTime:0,
    mutationFn:async(variables:AckVariables)=>{variables.job.requireCurrent();const result=await api.returnAcknowledgement(ticketId,variables.commandId,variables.job.signal);variables.job.requireCurrent();return result;},
    onSuccess:async(result,variables)=>{
      if(!current(variables.job))return;
      if(result.state==='UNKNOWN'){variables.job.requireCurrent();setState('unknown');setMessage('结果仍未确认：暂时查不到结果，不代表没有提交。稍后再点击「核对结果」。');return;}
      if(result.state==='COMMITTED')markSelfWrite(principal.principal_id,{kind:'ticket',id:ticketId});
      if(forgetRecoveredCommand(recoveryScope,'return',variables.commandId)){
        applyKnown(variables.commandId,result.state,null,true,variables.job);return;
      }
      knownTerminal.current={commandId:variables.commandId,state:result.state};
      try{variables.job.requireCurrent();const cleaned=await draft.settleKnown(variables.commandId,variables.job,result.state==='FAILED');variables.job.requireCurrent();applyKnown(variables.commandId,result.state,variables.snapshot,cleaned,variables.job);}
      catch{if(current(variables.job)){setCleanupBlocked(true);setOpaque(variables.commandId);setState(result.state==='COMMITTED'?'committed':'failed');setMessage('草稿未能清空：上次操作已有结果。为避免重复提交，暂时只能查看。点击重试。');refresh();}}
    },onError:(error,variables)=>{
      if(!current(variables.job))return;
      if(error instanceof ApiError&&error.status===401){clearSensitive();void clearSessionAuthorization(client,principal.principal_id,401,'revoked');return;}
      if(error instanceof ApiError&&[403,404].includes(error.status)){denySensitive({value:latest.current,pending:pendingRef.current},variables.commandId);return;}
      variables.job.requireCurrent();const terminal=knownTerminal.current?.commandId===variables.commandId?knownTerminal.current:null;setState(terminal?terminal.state==='COMMITTED'?'committed':'failed':'unknown');setMessage(terminal?'原操作终态已确认，当前只读核对暂未完成；不会发送新的操作。':'只读核对暂未完成，原操作仍未知；未发送新的操作。');
    },onSettled:(_result,_error,variables)=>{end(variables.job);forgetMutationViews.current(variables);},
  });
  forgetMutationViews.current=(variables?:unknown)=>{
    if(variables===undefined||command.variables===variables)command.reset();
    if(variables===undefined||acknowledgement.variables===variables)acknowledgement.reset();
    for(const mutation of client.getMutationCache().findAll({predicate:item=>{
      const key=item.options.mutationKey;
      return Boolean(key&&['ticket-return-to-dispatch','ticket-return-to-dispatch-ack'].includes(String(key[0]))&&key[1]===principal.principal_id&&key[2]===ticketId&&(variables===undefined||item.state.variables===variables));
    }}))client.getMutationCache().remove(mutation);
  };
  const update=(change:Partial<ReturnInput>)=>{
    if(blocked||!allowed)return;
    setValue(input=>Object.freeze({...input,...change,version:input.version??context.data?.version??null}));
  };
  const submit=async()=>{
    if(blocked||!draft.canSubmit||!allowed||!context.data||context.isPending||context.isError||reviewRequired||!workbenchTransportWritable()
      ||!value.reason.trim()||value.reason.length>500||!value.unfinished.trim()||value.unfinished.length>1400||value.version===null||value.version!==context.data.version
      ||value.choice==='TRANSFER_SELECTED'&&(!value.target||!value.sessions.length||targets.isPending||targets.isError||related.isPending||related.isError
        ||!targets.data?.items.some(row=>sameId(row.principal_id,value.target))))return;
    const input=latest.current,snapshot=returnInputSnapshot(input);let intent:P2016ReturnToDispatchCommand;
    try{intent=createReturnCommand(input,crypto.randomUUID());}catch{setMessage('当前输入不符合退回合同，尚未发送。');return;}
    const job=begin('command');if(!job)return;
    pendingRef.current=intent;pendingSnapshot.current=snapshot;setPending(intent);setState('preparing');setMessage('正在核对当前退回权限与明确选择…');
    let prepared=false;
    try{
      const {fresh,ticket}=await freshRead(job);job.requireCurrent();
      if(!ticket.allowed_actions.includes('return-to-dispatch'))throw new ApiError(409,'P2_016_RETURN_TO_DISPATCH_STATE_CONFLICT');
      if(ticket.version!==intent.expected_version)throw new ApiError(409,'P2_016_VERSION_CONFLICT');
      await readReturnChoices(ticketId,input,job);job.requireCurrent();
      if(!workbenchTransportWritable())throw new DraftError('WORKBENCH_TRANSPORT_NOT_WRITABLE');
      await draft.prepare(intent,job);job.requireCurrent();prepared=true;
      setState('submitting');setMessage('正在提交明确退回…');command.mutate({command:intent,snapshot,csrfToken:fresh.csrf_token,job});
    }catch(error){
      if(!current(job))return;
      if(error instanceof ApiError&&[401,403,404].includes(error.status)||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED'||isReturnChoiceRevocation(error)){
        end(job);if(error instanceof ApiError&&error.status===401||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED'){clearSensitive();void clearSessionAuthorization(client,principal.principal_id,401,'revoked');}
        else denySensitive({value:input,pending:prepared?intent:null},null);return;
      }
      // This catch precedes command.mutate: no POST was attempted; storage prepare failure still blocks through the shared draft status.
      if(prepared){try{job.requireCurrent();await draft.settleKnown(intent.client_command_id,job);job.requireCurrent();}catch{if(!current(job))return;setCleanupBlocked(true);}}
      pendingRef.current=null;pendingSnapshot.current=null;setPending(null);setState(error instanceof ApiError&&error.status===409?'conflict':'denied');setReviewRequired(true);
      setMessage('尚未发送：'+errorMessage(error)+' 你的输入还在。');refresh();end(job);
    }
  };
  const check=async()=>{
    const id=pendingRef.current?.client_command_id??opaqueRef.current??draft.operationId??(undo?.unknown?undo.intent.id:null);if(!id||request.current)return;
    const job=begin('ack');if(!job)return;setState('checking');setMessage('正在只读核对原操作…');
    try{await freshRead(job);job.requireCurrent();acknowledgement.mutate({commandId:id,snapshot:pendingRef.current?pendingSnapshot.current:null,job});}
    catch(error){if(current(job)){if(error instanceof ApiError&&error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else if(error instanceof ApiError&&[403,404].includes(error.status))void clearTicketAuthorization(client,principal.principal_id,ticketId,error);else{const terminal=knownTerminal.current?.commandId===id?knownTerminal.current:null;setState(terminal?terminal.state==='COMMITTED'?'committed':'failed':'unknown');setMessage(terminal?'上次操作已有结果，最新内容还没加载完。点击「核对结果」。':'暂时无法加载最新内容，没有重复提交。点击重试。');}}end(job);}
  };
  const review=async()=>{
    if(originalId||request.current||cleanupBlocked)return;const job=begin('review');if(!job)return;
    const snapshot=returnInputSnapshot(latest.current);setState('checking');
    try{const {ticket}=await freshRead(job);job.requireCurrent();if(!ticket.allowed_actions.includes('return-to-dispatch'))throw new ApiError(409,'P2_016_RETURN_TO_DISPATCH_STATE_CONFLICT');
      setValue(input=>returnInputSnapshot(input)===snapshot?Object.freeze({...input,version:ticket.version}):input);setReviewRequired(false);setState('idle');setMessage('已更新为最新内容，请确认原因和沟通选择后再提交。');}
    catch(error){if(current(job)){setState('conflict');setMessage('当前退回事实暂未确认；原输入保留。');if(error instanceof ApiError&&[401,403,404].includes(error.status))denySensitive({value:latest.current,pending:null},null);}}
    finally{end(job);}
  };
  const discard=()=>{if(busy||request.current)return;denySensitive({value:latest.current,pending:pendingRef.current},originalId);};
  const toggle=(id:string,rowVersion:string,permitted:boolean)=>{
    if(blocked||!allowed)return;const already=value.sessions.some(row=>sameId(row.session_id,id));
    if(!already&&(!permitted||!boundedVersion(rowVersion)||value.sessions.length>=8))return;
    update({sessions:Object.freeze(already?value.sessions.filter(row=>!sameId(row.session_id,id)):[...value.sessions,Object.freeze({session_id:id,expected_row_version:Number(rowVersion)})])});
  };
  const selectedReady=value.choice==='RETAIN_CURRENT'||Boolean(value.target&&value.sessions.length&&targets.data?.items.some(row=>sameId(row.principal_id,value.target))&&!targets.isPending&&!targets.isError&&!related.isPending&&!related.isError);
  const canSubmit=!blocked&&draft.canSubmit&&allowed&&!context.isPending&&!context.isError&&!reviewRequired&&value.reason.length<=500&&Boolean(value.reason.trim())&&value.unfinished.length<=1400&&Boolean(value.unfinished.trim())&&value.version===context.data?.version&&selectedReady&&workbenchTransportWritable();
  const nextCursor=related.data?.next_cursor??null;
  const displayTarget=targets.data?.items.find(row=>sameId(row.principal_id,value.target))?.principal_id??value.target??'';
  const showForm=allowed&&!undo&&principal.roles.some(role=>role==='ADMIN'||role==='DISPATCHER'||role==='HANDLER')&&!unknown&&request.current?.mode!=='ack'; // A readable Ticket's opaque ACK stays available when its write action disappears.
  // Card 34B: the read state is reported before any early return, so the hook order never changes.
  const readState:StepReadState=context.isError||targets.isError?'unknown':context.isLoading||targets.isLoading?'pending':'ready';
  useStepRead(readState);
  // Card 34A: while its dialog is open the outcome is shown inside it; a toast only for what is not already shown there.
  const messageToast=useDialogToast(dialogOpen,messageRevision);
  if(!principal.ticket_return_to_dispatch_enabled&&!originalId&&!hasReturnInput(value)&&!busy&&!draft.restoring)return null;
  // Card 34B: nothing is shown when there is nothing to do; otherwise the next step offers 「退回待安排」 and the form opens in a dialog
  // laid out like 01d. While the dialog is closed the form stays mounted in a hidden step holder, so its protected input and
  // recovery are never unmounted by presentation.
  if(!showForm&&!originalId&&!hasReturnInput(value)&&!busy&&!message&&!dialogOpen)return null;
  const close=()=>{if(!busy)setDialogOpen(false);};
  // Codex review: one short-code map per render, shared by the candidate rows and the selected list.
  const sessionCodes=shortCodes([...(related.data?.items??[]).map(item=>item.session_id),...value.sessions.map(item=>item.session_id),...seenSessions.current.keys()]);
  const section=<section className="ticket-notes ticket-return-to-dispatch" aria-label="停止当前已开始的处理责任">
    {context.isError?<p role="alert">{errorMessage(context.error)}</p>:null}
    {showForm?<>
      <HLabel>停止原因<HTextArea value={value.reason} maxLength={500} disabled={blocked||(context.isPending||context.isError)} onChange={event=>update({reason:event.target.value})}/></HLabel>
      <HLabel>未完成工作<HTextArea value={value.unfinished} maxLength={1400} disabled={blocked||(context.isPending||context.isError)} onChange={event=>update({unfinished:event.target.value})}/></HLabel>
      <p>两段说明只进入内部记录。退回保留原处理组和本轮，默认保留沟通责任，不会新增对外通知。</p>
      {principal.ticket_communication_policy==='TEAM_TOPIC'?<p>变更工单责任不改变团队接待。</p>:<HRadioGroup className="workbench-radio-group" name={'return-communication-'+ticketId} value={value.choice??''} onChange={next=>{if(next==="RETAIN_CURRENT"){update({choice:'RETAIN_CURRENT',target:null,sessions:Object.freeze([])});}if(next==="TRANSFER_SELECTED"){update({choice:'TRANSFER_SELECTED'});}}} isDisabled={blocked||(context.isPending||context.isError)}><HLabel>沟通责任</HLabel><HRadio value={"RETAIN_CURRENT"}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>保留当前沟通责任</HRadio.Content></HRadio><HRadio value={"TRANSFER_SELECTED"}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>明确选择会话和新的沟通同事</HRadio.Content></HRadio></HRadioGroup>}
      {value.choice==='TRANSFER_SELECTED'?<>
        {targets.isError||related.isError?<p role="alert">{errorMessage(targets.error??related.error)} 当前选择保留，读取成功后重新核对。</p>:null}
        <WorkbenchSelect label={<>沟通同事</>} value={displayTarget} isDisabled={blocked||targets.isPending||targets.isError} onChange={event=>update({target:event||null})}><ListBox.Item id="" textValue={"请选择沟通同事"}>请选择沟通同事<ListBox.ItemIndicator/></ListBox.Item>{value.target&&!targets.data?.items.some(row=>sameId(row.principal_id,value.target))?<ListBox.Item id={value.target} textValue={"原选择需重新确认"}>原选择需重新确认<ListBox.ItemIndicator/></ListBox.Item>:null}{targets.data?.items.map(row=><ListBox.Item key={row.principal_id} id={row.principal_id} textValue={String(row.display_name)}>{row.display_name}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
        <p>本次已选 {value.sessions.length} 个会话，最多 8 个。请选择这些会话共同允许的沟通同事；原选择确认前不能提交。</p>
        {fullNumbers.toggle}<ul className="conversation-choices">{related.data?.items.map(row=>{
          seenSessions.current.set(row.session_id,row.conversation_principal_name??'尚未分配沟通人');
          const chosen=value.sessions.find(item=>sameId(item.session_id,row.session_id)),permitted=row.take_allowed&&boundedVersion(row.session_row_version);
          return <li key={row.session_id} data-tip={'会话编号 '+row.session_id}><HCheckbox data-session-choice={row.session_id} data-session-row-version={row.session_row_version} isSelected={Boolean(chosen)} isDisabled={blocked||!chosen&&(!permitted||value.sessions.length>=8)} onChange={()=>toggle(row.session_id,row.session_row_version,permitted)}><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>会话尾号 {(sessionCodes.get(row.session_id)??row.session_id)} · {row.conversation_principal_name??'尚未分配沟通人'}{fullNumbers.shown?<small className="full-number"> · 会话编号 {row.session_id}</small>:<span className="sr-only">，会话编号 {row.session_id}</span>}<small>{!permitted?'当前不可交接':''}{chosen&&String(chosen.expected_row_version)!==row.session_row_version?' · 已变化，请取消后重新选择':''}</small></HCheckbox.Content></HCheckbox></li>;
        })}</ul>
        {value.sessions.length?<ul>{value.sessions.map(row=>{const label=(()=>{const item=related.data?.items.find(candidate=>sameId(candidate.session_id,row.session_id));// Codex review: a selection on another page keeps a stable, visible name (the session's last four characters, and its
          // colleague when that page was seen), so two of them can be told apart without hovering.
          const seen=seenSessions.current.get(row.session_id);
          const code=(sessionCodes.get(row.session_id)??row.session_id);
          return item?'已选：会话尾号 '+code+' · '+(item.conversation_principal_name??'尚未分配沟通人'):'已选：会话尾号 '+code+'（不在当前列表）'+(seen?' · '+seen:'');})();return <li key={row.session_id} data-tip={'会话编号 '+row.session_id}>{label}{fullNumbers.shown?<small className="full-number"> · 会话编号 {row.session_id}</small>:null}<HButton type="button" aria-label={'取消选择：'+label} isDisabled={blocked} onClick={()=>update({sessions:Object.freeze(value.sessions.filter(item=>!sameId(item.session_id,row.session_id)))})} tone="secondary">取消选择</HButton></li>;})}</ul>:null}
        {cursor?<HButton type="button" isDisabled={blocked||(related.isPending||related.isError)} onClick={()=>setCursor(null)} tone="secondary">回到首批会话</HButton>:null}
        {nextCursor?<HButton type="button" isDisabled={blocked||(related.isPending||related.isError)} onClick={()=>setCursor(nextCursor)} tone="secondary">下一批关联会话</HButton>:null}
      </>:null}
    </>:null}
    {originalId&&!busy?<HButton type="button" data-action="check-return-to-dispatch-command" onClick={()=>{void check();}} tone="secondary">核对结果</HButton>:null}
    {originalId?<DiagnosticCopy data={{operation_id:originalId,expected_version:pending?.expected_version??null}}/>:null}
    {!originalId&&hasReturnInput(value)&&(reviewRequired||value.version!==context.data?.version)?<HButton type="button" data-action="review-return-version" isDisabled={busy||cleanupBlocked} onClick={()=>{void review();}} tone="secondary">使用最新内容</HButton>:null}

    <footer className="ds-dialog-footer"><div className="ds-closure-draft">{draft.enabled?<DraftStatus inlineText notify={!dialogOpen} data-return-to-dispatch-draft-status role="status">{state==='failed'||state==='conflict'?'当前输入待重新读取和确认。':state==='committed'?'原操作已确认，当前事实须重新读取。':draft.message}</DraftStatus>:null}{hasReturnInput(value)&&!busy?<>{draft.enabled?<span aria-hidden="true" className="ds-closure-draft-separator">·</span>:null}<HButton type="button" data-action="discard-return-draft" className="ds-closure-discard" onClick={discard} tone="ghost">清空</HButton></>:null}</div>
     <div className="ds-closure-actions"><HButton type="button" isDisabled={busy} onClick={close} tone="secondary">取消</HButton>{showForm?<HButton type="button" data-action="return-to-dispatch" isDisabled={!canSubmit} onClick={()=>{void submit();}} tone="primary">确认停止处理并退回待安排</HButton>:null}</div></footer>
  </section>;
  return <>
    {showForm||originalId||hasReturnInput(value)?<StepEntry action="return" label={originalId?'核对退回':'退回待安排'}>{(tone,text)=><HButton type="button" data-step-action="return" data-step-open={dialogOpen?'true':'false'} aria-expanded={dialogOpen} aria-controls={holderId} onClick={()=>setDialogOpen(true)} tone={tone}>{text}</HButton>}</StepEntry>:null}
    {message&&!dialogOpen?<ToastFeedback enabled={messageToast} revision={messageRevision} source="ticket-return-to-dispatch" state={state} role={['unknown','conflict','failed','denied'].includes(state)?'alert':'status'}>{message}</ToastFeedback>:null}
    {dialogOpen?null:<div id={holderId} className="ds-step-workflow" data-step-read-state={readState} hidden>{section}</div>}
    <DetailDialog modal open={dialogOpen} onClose={close} closeBlocked={busy} title="停止处理并退回待安排" closeLabel="关闭退回窗口" className="detail-action-dialog detail-return-dialog">{dialogOpen?<>{message?<DialogAlert source="ticket-return-to-dispatch" state={state} role={['unknown','conflict','failed','denied'].includes(state)?'alert':'status'}>{message}</DialogAlert>:null}{draft.enabled?<DialogDraftAlert>{draft.message}</DialogDraftAlert>:null}{section}</>:null}</DetailDialog>
  </>;
}
