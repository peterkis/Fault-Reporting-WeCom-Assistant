import {clearSessionAuthorization,clearTicketAuthorization} from '../../app/authorization';
import {DetailLoading} from '../../app/DetailLoading';
import {createPortal} from 'react-dom';
import {Button as HButton} from '../../design/components/Button/Button';
import {Form as HForm,Label as HLabel,TextArea as HTextArea} from "@heroui/react";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Lock,RefreshCw} from 'lucide-react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,errorMessage,workbenchTransportWritable} from '../../api/client';
import type {P2016InternalNoteCommand,Principal} from '../../api/client';
import {useNoteDraft} from '../drafts/use-note-draft';
import {consumePendingDetailIntent,emitShortcutHint,registerDetailNoteFocus,usePendingDetailIntent} from '../efficiency/keyboard-store';

type NoteState='idle'|'submitting'|'checking'|'succeeded'|'denied'|'conflict'|'unknown';
export function TicketNotes({ticketId,principal,onBlockedChange,actionsTarget}:{ticketId:string;principal:Principal;onBlockedChange:(blocked:boolean)=>void;actionsTarget:HTMLElement|null}){
  const client=useQueryClient(),request=useRef<AbortController|null>(null),requestCommand=useRef<string|null>(null);
  const [note,setNote]=useState(''),[state,setState]=useState<NoteState>('idle'),[message,setMessage,messageRevision]=useFeedbackState('');
  const [pending,setPending]=useState<P2016InternalNoteCommand|null>(null);
  const [prepareFailed,setPrepareFailed]=useState(false);
  const draft=useNoteDraft({scope:{principal:principal.principal_id,kind:'ticket',id:ticketId,purpose:'internal-note'},principal,note,pending,onRestore:value=>{setNote(value.note);setPending(value.pending);if(value.pending){setState('unknown');setMessage('结果未确认：网络中断，暂不确定是否已提交。点击「重新提交」，会按原操作编号提交，已提交的不会重复办理。');}},onSensitiveClear:()=>{request.current?.abort();request.current=null;requestCommand.current=null;setNote('');setPending(null);setState('idle');setMessage('');},onOperation:id=>{if(request.current&&requestCommand.current!==id){request.current.abort();request.current=null;requestCommand.current=null;setPending(null);}setState('unknown');setMessage('结果未知：敏感恢复内容已清理，只能核对上次操作。');},onOperationCleared:conflict=>{request.current?.abort();request.current=null;requestCommand.current=null;setPending(null);setPrepareFailed(false);setState('idle');setMessage(conflict?'本页输入未保存，请先自行留存。':'上次操作已结束，可继续处理。');}});
  const current=(signal:AbortSignal)=>request.current?.signal===signal&&!signal.aborted;
  const context=useQuery({queryKey:['ticket-command-context',principal.principal_id,ticketId],queryFn:({signal})=>api.ticketCommandContext(ticketId,signal)});
  const blocked=['submitting','checking','unknown'].includes(state);
  const navigationBlocked=(blocked||(draft.enabled&&Boolean(note)))&&!draft.safeToLeave;
  useEffect(()=>{onBlockedChange(navigationBlocked);return()=>onBlockedChange(false);},[navigationBlocked,onBlockedChange]);
  useEffect(()=>()=>{request.current?.abort();},[]);
  useEffect(()=>{
    if(!navigationBlocked)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[navigationBlocked]);
  const refresh=()=>{
    void client.invalidateQueries({queryKey:['ticket-command-context',principal.principal_id,ticketId]});
    void client.invalidateQueries({queryKey:['detail',principal.principal_id,'ticket',ticketId]});
    void client.invalidateQueries({queryKey:['board',principal.principal_id]});
  };
  const mutation=useMutation({mutationKey:['ticket-internal-note',principal.principal_id,ticketId],
    mutationFn:({command,signal}:{command:P2016InternalNoteCommand;signal:AbortSignal})=>api.addInternalNote(ticketId,command,principal.csrf_token,signal),
    onSuccess:async(result,variables)=>{if(!current(variables.signal))return;const cleaned=await draft.success(variables.command.client_command_id);if(!current(variables.signal))return;setPending(null);setNote('');setState('succeeded');setMessage((result.replayed?'已保存：已核对原操作结果。':'已保存内部备注。')+(cleaned?'':' 草稿未能清空：为避免重复提交，暂时只能查看。点击重试。'));refresh();},
    onError:(error,variables)=>{
      if(!current(variables.signal))return;
      if(error instanceof ApiError){setPending(null);void draft.knownFailure(variables.command.client_command_id).catch(()=>{});setState(error.status===409?'conflict':'denied');setMessage(error.status===409?'内容已被他人更新：你的修改还在，查看最新内容后再保存。':('保存被拒绝：'+errorMessage(error)));if(error.status===409)refresh();}
      else {setPending(variables.command);setState('unknown');setMessage('结果未确认：网络中断，暂不确定是否已提交。点击「重新提交」，会按原操作编号提交，已提交的不会重复办理。');}
    },onSettled:(_result,_error,variables)=>{if(current(variables.signal)){request.current=null;requestCommand.current=null;}},
  });
  const send=async(command:P2016InternalNoteCommand,checking:boolean)=>{
    if(!checking&&!workbenchTransportWritable()){setState('denied');setMessage('网络未就绪：网络恢复前不会提交，你的输入已保留。');return;}
    if(request.current)return;
    const controller=new AbortController();request.current=controller;requestCommand.current=command.client_command_id;setPending(command);setState(checking?'checking':'submitting');setMessage(checking?'正在核对原操作结果…':'正在保存内部备注…');setPrepareFailed(false);
    if(checking&&!draft.enabled&&draft.operationId===command.client_command_id){
      let checkingSession=true;
      try{
        const session=await api.bootstrap(controller.signal);
        if(!current(controller.signal))return;
        if(session.principal_id!==principal.principal_id)throw new ApiError(401,'AUTHORIZATION_REJECTED');
        client.setQueryData(['session'],session);checkingSession=false;
        if(!session.internal_notes_enabled)throw new Error('WRITE_UNAVAILABLE');
        const fresh=await api.ticketCommandContext(ticketId,controller.signal);
        if(!current(controller.signal))return;
        client.setQueryData(['ticket-command-context',principal.principal_id,ticketId],fresh);
        if(!fresh.allowed_actions.includes('add-note'))throw new Error('WRITE_UNAVAILABLE');
      }catch(error){
        if(!current(controller.signal))return;
        request.current=null;requestCommand.current=null;setState('unknown');setMessage('当前未能确认添加备注权限，原操作仍保留。');
        if(error instanceof ApiError&&(error.status===401||checkingSession&&error.status===403))void clearSessionAuthorization(client,principal.principal_id,error.status===401?401:403,'revoked');
        else if(error instanceof ApiError&&[403,404].includes(error.status))void clearTicketAuthorization(client,principal.principal_id,ticketId,error);
        return;
      }
    }
    try{await draft.prepare(command);}catch{if(!current(controller.signal))return;request.current=null;requestCommand.current=null;if(checking){setPending(command);setState('unknown');setPrepareFailed(true);setMessage('结果未确认：本机草稿暂时无法保存，这次没有重新提交。可点击「核对结果」查看原操作结果，或检查浏览器存储后再点击「重新提交」。');}else{setPending(null);setState('denied');setMessage('草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。');}return;}
    if(!current(controller.signal))return;
    mutation.mutate({command,signal:controller.signal});
  };
  const receipt=useMutation({mutationKey:['ticket-internal-note',principal.principal_id,ticketId],mutationFn:({commandId,signal}:{commandId:string;signal:AbortSignal})=>api.internalNoteReceipt(ticketId,commandId,signal),
    onSuccess:async(result,variables)=>{if(!current(variables.signal))return;if(result.state==='UNKNOWN'){setState('unknown');setMessage('结果仍未知：未找到终态收据不代表未提交，请继续只读核对。');refresh();return;}// Codex review: the box is locked while the outcome is unknown, so text equal to the original note is that note, not later input.
    // A confirmed failure saved nothing, so the box keeps whatever it holds, the original note included.
    const committed=result.state==='COMMITTED',later=Boolean(note.trim())&&note.trim()!==pending?.note,preserveInput=committed?later:Boolean(note.trim()),
      // A failed operation keeps its saved text, including when this page only observes another page's command.
      // If the sensitive draft expired, only the matching opaque operation is cleared.
      cleaned=committed?await draft.success(result.client_command_id,preserveInput):await draft.knownFailure(result.client_command_id,!preserveInput).catch(()=>false);if(!current(variables.signal))return;if(!preserveInput)setNote('');setPending(null);setState(committed?'succeeded':'conflict');setMessage((committed?'已保存：已核对原操作结果。':'已核对原操作失败；请读取工单信息后明确新的操作。')+(committed&&later?' 你后来输入的内容还在，确认后再提交。':!committed&&preserveInput?' 你的输入还在，确认后再提交。':'')+(cleaned?'':' 草稿未能清空：为避免重复提交，暂时只能查看。点击重试。'));refresh();},
    onError:(_error,variables)=>{if(!current(variables.signal))return;setState('unknown');setMessage('只读核对失败，原操作仍未知；尚未发送新的操作。');},onSettled:(_result,_error,variables)=>{if(current(variables.signal)){request.current=null;requestCommand.current=null;}}});
  // Codex review: the read-only lookup also serves an unconfirmed note whose replay cannot be prepared; it keeps the unconfirmed state
  // until a final receipt arrives.
  const checkReceipt=()=>{const commandId=draft.operationId??pending?.client_command_id;if(request.current||!commandId)return;const controller=new AbortController();request.current=controller;requestCommand.current=commandId;setState('checking');setMessage('正在核对上次操作…');receipt.mutate({commandId,signal:controller.signal});};
  const pendingDetailIntent=usePendingDetailIntent();
  const focusFrameRef=useRef(0);
  useEffect(()=>()=>{cancelAnimationFrame(focusFrameRef.current);},[]);
  const allowed=Boolean(context.data?.allowed_actions.includes('add-note'));
  const focusInternalNote=useCallback(()=>{
    if(!allowed||blocked)return false;
    const input=document.getElementById('internal-note');
    if(!(input instanceof HTMLElement))return false;
    input.scrollIntoView({block:'nearest',behavior:'instant'});
    input.focus({preventScroll:true});
    return true;
  },[allowed,blocked]);
  useEffect(()=>{
    registerDetailNoteFocus(ticketId,allowed&&!blocked?focusInternalNote:null);
    return()=>registerDetailNoteFocus(ticketId,null);
  },[ticketId,allowed,blocked,focusInternalNote]);
  useEffect(()=>{
    if(!pendingDetailIntent||pendingDetailIntent.principalId!==principal.principal_id||pendingDetailIntent.kind!=='ticket'||pendingDetailIntent.id!==ticketId||pendingDetailIntent.action!=='note')return;
    if(context.isSuccess&&!context.isError){
      if(allowed&&!blocked){
        if(focusInternalNote()){
          consumePendingDetailIntent(principal.principal_id,'ticket',ticketId,'note');
          cancelAnimationFrame(focusFrameRef.current);
          focusFrameRef.current=requestAnimationFrame(()=>{
            const input=document.getElementById('internal-note');
            if(input&&document.activeElement!==input)focusInternalNote();
          });
          return;
        }
        return;
      }
      consumePendingDetailIntent(principal.principal_id,'ticket',ticketId,'note');
      emitShortcutHint('这张工单现在不能写内部备注');
    }else if(context.isError&&!context.data){
      consumePendingDetailIntent(principal.principal_id,'ticket',ticketId,'note');
      emitShortcutHint('暂时无法确认工单操作，请稍后再试');
    }
  },[pendingDetailIntent,principal.principal_id,ticketId,context.isSuccess,context.isError,context.data,allowed,blocked,focusInternalNote]);
  if(context.isPending)return <DetailLoading inline label="正在加载可用操作…"/>;
  if(context.isError&&!context.data)return <section data-activity-field="internal-note" className="ticket-notes"><p role="alert">{errorMessage(context.error)}</p>{actionsTarget?createPortal(<HButton type="button" onClick={()=>{void context.refetch();}} tone="ghost"><RefreshCw aria-hidden="true"/>刷新可用操作</HButton>,actionsTarget):null}</section>;
  if(!context.data)return <DetailLoading inline label="正在加载可用操作…"/>;
  const routineDraft=!note&&!pending&&!draft.operationId&&(draft.message===''||draft.message==='草稿仅在当前浏览器恢复，最长24小时。');
  return <section data-activity-field="internal-note" className="ticket-notes detail-note-composer" aria-label="工单操作">
    <div className="note-composer-body">
    {context.isError?<p role="status">动作读取失败；最近确认资料和输入已保留，请重新读取后提交新的操作。</p>:null}
    <p hidden className="ticket-command-version">工单版本 {context.data.version}</p>
    {allowed||pending||draft.operationId?<HForm onSubmit={event=>{event.preventDefault();if(!allowed||blocked||!draft.canSubmit||!note.trim()||note.length>2000)return;void send(Object.freeze({client_command_id:crypto.randomUUID(),expected_version:context.data.version,reason_code:'WORKBENCH_INTERNAL_NOTE',note:note.trim(),external_visible:false}),false);}}><div className="ds-note-composer-row"><div className="ds-note-input" data-presence-banner-anchor><HLabel htmlFor="internal-note" title={'仅信息科可见，不向报修人发送。'+(draft.enabled&&routineDraft?draft.message:'')}><Lock size={13}/>内部备注 · 仅信息科可见</HLabel><p id="internal-note-audience" className="sr-only">仅信息科可见，不向报修人发送。</p><div className="note-entry"><HTextArea onKeyDown={event=>{if(event.key==='Enter'&&event.ctrlKey&&!event.nativeEvent.isComposing){event.preventDefault();event.currentTarget.form?.requestSubmit();}}} id="internal-note" aria-label="内部备注" aria-describedby="internal-note-audience" placeholder="记录处理进展或需要同事知道的信息…" rows={2} maxLength={2000} value={note} disabled={blocked||!allowed} onChange={event=>setNote(event.target.value)}/><div className="ds-note-bottom"><span className="ds-closure-draft ds-note-draft">{draft.enabled?<DraftStatus inlineText data-draft-status role="status">{draft.message}</DraftStatus>:null}{draft.enabled&&Boolean(note)?<>{routineDraft?null:<span aria-hidden="true" className="ds-closure-draft-separator">·</span>}<HButton type="button" data-action="discard-note-draft" className="ds-closure-discard" isDisabled={state==='submitting'||state==='checking'} onClick={()=>{void draft.discard();}} tone="ghost">清空</HButton></>:null}</span><span className="ds-note-counter" data-note-count>{note.length} / 2000</span><HButton type="submit" data-action="save-internal-note" isDisabled={blocked||!allowed||!draft.canSubmit||!note.trim()||note.length>2000} tone="secondary" aria-keyshortcuts="Control+Enter">保存 <kbd>Ctrl ↵</kbd></HButton></div></div></div></div><div className="note-controls">
      {state==='unknown'&&pending?<HButton type="button" data-action="check-internal-note" isDisabled={!draft.enabled&&draft.operationId===pending.client_command_id&&(!allowed||context.isError||context.isFetching)} onClick={()=>send(pending,true)} tone="secondary">重新提交</HButton>:null}
      {!pending&&draft.operationId||pending&&prepareFailed&&(state==='unknown'||state==='checking')?<HButton type="button" data-action="check-expired-note" isDisabled={state==='submitting'||state==='checking'} onClick={checkReceipt} tone="secondary">核对结果</HButton>:null}
      {!blocked&&actionsTarget?createPortal(<HButton type="button" onClick={()=>{void context.refetch();}} tone="ghost"><RefreshCw aria-hidden="true"/>刷新可用操作</HButton>,actionsTarget):null}</div></HForm>:<p>当前没有内部备注写入权限。</p>}
    {state!=='idle'?<ToastFeedback revision={messageRevision} source="ticket-notes" state={state} className="ticket-note-state" role={['denied','conflict','unknown'].includes(state)?'alert':'status'}>{message}</ToastFeedback>:null}
  </div></section>;
}
