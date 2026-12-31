import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {DetailLoading} from '../../app/DetailLoading';
import {Button as HButton} from '../../design/components/Button/Button';
import {Form as HForm,Label as HLabel,TextArea as HTextArea} from "@heroui/react";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {LockKeyhole,Send,Save} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {api,ApiError,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal} from '../../api/client';
import {clearItemAuthorization,clearSessionAuthorization} from '../../app/authorization';
import {useAuthorizedDraft} from '../drafts/use-note-draft';
import {DraftError,purgeDrafts} from '../drafts/encrypted-drafts';
import {conversationInbox} from './inbox-client';
import {conversations,UUID} from './client';
import type {ConversationWorkspaceEntry,ConversationPurpose,ConversationTextCommand,ConversationMessageResult} from './client';
import {decodeSupplementTarget,sameSupplementTarget} from '../supplement-follow-up/client';
import type {SupplementFollowUpTarget} from '../supplement-follow-up/client';
type BoundTarget=SupplementFollowUpTarget&{ticket_id:string};
interface SavedCommand {session_id:string;purpose:ConversationPurpose;command:ConversationTextCommand&{follow_up_target?:BoundTarget}}
interface AuthorityAttempt {stage:'session'|'conversation';signal:AbortSignal;token:number;failure?:unknown}
function decode(text:string,session:string,purpose:ConversationPurpose,target?:BoundTarget,principal?:string){
  const v:unknown=JSON.parse(text);if(!v||typeof v!=='object'||Array.isArray(v))throw new DraftError('DRAFT_CORRUPT');const o=v as Record<string,unknown>;
  if(target){
    const context=o.context;if(Object.keys(o).length!==4||o.schema!==2||!context||typeof context!=='object'||Array.isArray(context))throw new DraftError('DRAFT_CORRUPT');const binding=context as Record<string,unknown>;
    if(Object.keys(binding).length!==6||binding.principal_id!==principal||binding.session_id!==session||binding.purpose!==purpose||binding.ticket_id!==target.ticket_id||binding.source_ref!==target.source_ref||binding.revision!==target.revision)throw new DraftError('DRAFT_CORRUPT');
  }else if(Object.keys(o).length!==3||o.schema!==1)throw new DraftError('DRAFT_CORRUPT');
  if(typeof o.value!=='string'||o.value.length>2000)throw new DraftError('DRAFT_CORRUPT');
  let pending:SavedCommand|null=null;
  if(o.pending!==null){const p=o.pending;if(!p||typeof p!=='object'||Array.isArray(p))throw new DraftError('DRAFT_CORRUPT');const s=p as Record<string,unknown>,c=s.command;
    if(Object.keys(s).length!==3||s.session_id!==session||s.purpose!==purpose||!c||typeof c!=='object'||Array.isArray(c))throw new DraftError('DRAFT_CORRUPT');const body=c as Record<string,unknown>;
    if(Object.keys(body).length!==(target?4:3)||typeof body.client_command_id!=='string'||!UUID.test(body.client_command_id)||typeof body.expected_row_version!=='number'||!Number.isSafeInteger(body.expected_row_version)||body.expected_row_version<1||typeof body.text!=='string'||!body.text.trim()||body.text.length>2000)throw new DraftError('DRAFT_CORRUPT');
    let binding:BoundTarget|undefined;if(target){const value=body.follow_up_target;if(!value||typeof value!=='object'||Array.isArray(value))throw new DraftError('DRAFT_CORRUPT');const row=value as Record<string,unknown>;if(Object.keys(row).length!==3||row.ticket_id!==target.ticket_id)throw new DraftError('DRAFT_CORRUPT');const material=decodeSupplementTarget({source_ref:row.source_ref,revision:row.revision});if(!sameSupplementTarget(material,target))throw new DraftError('DRAFT_CORRUPT');binding={ticket_id:target.ticket_id,...material};}
    pending={session_id:session,purpose,command:Object.freeze({client_command_id:body.client_command_id,expected_row_version:body.expected_row_version,text:body.text,...(binding?{follow_up_target:binding}:{})})};
  }return {value:o.value,pending};
}
interface ComposerProps {teamTopic?:string|undefined;readOnlyTopic?:boolean;followUpTarget?:BoundTarget;entry:ConversationWorkspaceEntry;principal:Principal;purpose:ConversationPurpose;onBlockedChange:(value:boolean)=>void;onCommitted:(result:ConversationMessageResult)=>void;compact?:boolean;receptionVisible?:boolean}
export function ConversationComposer(props:ComposerProps){
  const target=props.followUpTarget,identity=target?JSON.stringify([props.entry.session.session_id,target.ticket_id,target.source_ref,target.revision,...(props.teamTopic?[props.teamTopic]:[])]):null;
  const [binding,setBinding]=useState<{identity:string;purpose:string}|null>(null),[failure,setFailure]=useState<string|null>(null);
  useEffect(()=>{
    if(identity===null)return;let cancelled=false;setFailure(null);
    void (async()=>{const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
      let number=0n;for(const byte of new Uint8Array(digest))number=number*256n+BigInt(byte);
      let letters='';while(number>0n){letters=String.fromCharCode(97+Number(number%26n))+letters;number/=26n;}
      // 55 base26 letters represent the complete 256-bit digest inside the existing closed purpose grammar.
      if(!cancelled)setBinding({identity,purpose:'sr-'+letters.padStart(55,'a')});
    })().catch(()=>{if(!cancelled)setFailure('草稿暂未恢复：补充回复的草稿暂时读不到，无法确认上次是否已发送，请先不要再次发送。重新打开会话后再试。');});
    return()=>{cancelled=true;};
  },[identity]);
  const preparing=target!==undefined&&binding?.identity!==identity;
  useEffect(()=>{if(!preparing)return;props.onBlockedChange(true);return()=>props.onBlockedChange(false);},[preparing,props.onBlockedChange]);
  if(!target){
    const purpose=props.purpose==='messages'?'conversation-reply':'conversation-note';
    // Draft purposes allow letters only. Encode the boundary without truncating its identity.
    const suffix=props.teamTopic&&props.teamTopic!=='FIRST'?'-'+[...props.teamTopic.slice(6)].map(c=>String.fromCharCode(97+parseInt(c,16))).join(''):'';
    return <Composer key={purpose+suffix+(props.receptionVisible?'-waiting':'')} {...props} draftPurpose={purpose+suffix}/>;
  }
  if(preparing||failure||!binding)return <section className="conversation-composer" aria-label="回复报修人" data-conversation-draft={props.purpose}>{failure?<InlineAlert tone="danger">{failure}</InlineAlert>:<DetailLoading inline label="正在准备回复…"/>}</section>;
  return <Composer key={props.principal.principal_id+':'+binding.purpose} {...props} draftPurpose={binding.purpose}/>;
}
function Composer({entry,principal,purpose,onBlockedChange,onCommitted,followUpTarget,draftPurpose,teamTopic,readOnlyTopic=false,compact=false,receptionVisible=false}:ComposerProps&{draftPurpose:string}){
  const session=entry.session.session_id,action=purpose==='messages'?'REPLY':'INTERNAL_NOTE',client=useQueryClient();
  const [boundOperationId,setBoundOperationId]=useState<string|null>(null);
  const [value,setValue]=useState(''),[pending,setPending]=useState<SavedCommand|null>(null),[outcome,setOutcome,outcomeRevision]=useFeedbackState(''),[busy,setBusy]=useState(false);
  const composing=useRef(false),request=useRef<AbortController|null>(null),epoch=useRef(0),latest=useRef(value),alive=useRef(true);latest.current=value;
  const draftAuthority=useRef<AuthorityAttempt|null>(null);
  // Codex review: the reply-permission notice outlives the draft hook's own clean-up of the purged reply, so the page still says why it was cleared.
  const revokedNotice=useRef<string|null>(null);
  const sensitiveClear=()=>{epoch.current++;request.current?.abort();request.current=null;latest.current='';setValue('');setPending(null);setBusy(false);setOutcome(revokedNotice.current??'');};
  const isCurrent=(attempt:AuthorityAttempt)=>!attempt.signal.aborted&&epoch.current===attempt.token&&client.getQueryData<Principal>(['session'])?.principal_id===principal.principal_id;
  const authorityFailure=(error:unknown,attempt:AuthorityAttempt)=>{
    if(!isCurrent(attempt)||!(error instanceof ApiError))return false;
    if(error.status===401||(error.status===403&&attempt.stage==='session')){void clearSessionAuthorization(client,principal.principal_id,error.status,'revoked');return true;}
    if([403,404].includes(error.status)){
      if(followUpTarget){
        // A lost REPLY or exact target read clears only this original reply purpose.
        void purgeDrafts({principal:principal.principal_id,kind:'ticket',id:followUpTarget.ticket_id,purpose:draftPurpose,reason:'revoked'},{preserveOperations:true}).then(()=>{if(!alive.current||client.getQueryData<Principal>(['session'])?.principal_id!==principal.principal_id)return;revokedNotice.current='当前会话回复或原补充材料权限已失效，敏感回复已清理；已有原操作只能只读核对。';sensitiveClear();}).catch(()=>{if(!alive.current)return;revokedNotice.current='当前回复权限已失效；恢复清理尚未确认，不能发送新操作。';sensitiveClear();});
      }else void clearItemAuthorization(client,principal.principal_id,'conversation',session,error);return true;
    }
    return false;
  };
  async function freshBootstrap(attempt:AuthorityAttempt){
    attempt.stage='session';if(!isCurrent(attempt))throw new DraftError('DRAFT_IDENTITY_CHANGED');
    const fresh=await api.bootstrap(attempt.signal);if(!isCurrent(attempt))throw new DraftError('DRAFT_IDENTITY_CHANGED');
    if(fresh.principal_id!==principal.principal_id){void clearSessionAuthorization(client,principal.principal_id,undefined,'revoked');throw new DraftError('DRAFT_IDENTITY_CHANGED');}
    client.setQueryData(['session'],fresh);return fresh;
  }
  const readDetail=async(signal:AbortSignal)=>{
    if(!teamTopic)return conversations.detail(session,signal);
    const latestEntry=await conversationInbox.detail(session,signal);
    if(latestEntry.session.session_id!==session||latestEntry.team_topic!==teamTopic){
      void client.invalidateQueries({queryKey:['conversation-chat',principal.principal_id,session]});
      throw new ApiError(409,'WORKBENCH_VERSION_CONFLICT');
    }
    return latestEntry;
  };
  const draft=useAuthorizedDraft<string,SavedCommand>({scope:followUpTarget?{principal:principal.principal_id,kind:'ticket',id:followUpTarget.ticket_id,purpose:draftPurpose}:{principal:principal.principal_id,kind:'conversation',id:session,purpose:draftPurpose},enabled:principal.conversation_draft_recovery_enabled&&(principal.ticket_communication_policy!=='TEAM_TOPIC'||Boolean(teamTopic&&!readOnlyTopic&&entry.capabilities.includes(action)))&&(!followUpTarget||principal.supplement_follow_up_draft_recovery_enabled===true),value,pending,emptyValue:'',hasInput:v=>Boolean(v),serialise:v=>JSON.stringify(followUpTarget?{schema:2,context:{principal_id:principal.principal_id,session_id:session,purpose,ticket_id:followUpTarget.ticket_id,source_ref:followUpTarget.source_ref,revision:followUpTarget.revision},...v}:{schema:1,...v}),decode:t=>decode(t,session,purpose,followUpTarget,principal.principal_id),commandId:v=>v.command.client_command_id,
    authorize:async signal=>{const attempt:AuthorityAttempt={stage:'session',signal,token:epoch.current};draftAuthority.current=attempt;
      try{const fresh=await freshBootstrap(attempt);if(!fresh.conversation_workspace_enabled||!fresh.conversation_draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');attempt.stage='conversation';const current=await readDetail(signal);if(!isCurrent(attempt))throw new DraftError('DRAFT_IDENTITY_CHANGED');if(followUpTarget){if(!fresh.supplement_follow_up_enabled||!fresh.supplement_follow_up_draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');await api.supplementFollowUpMaterial(followUpTarget.ticket_id,followUpTarget,signal);if(!isCurrent(attempt))throw new DraftError('DRAFT_IDENTITY_CHANGED');}return current.capabilities.includes(action);}
      catch(error){attempt.failure=error;throw error;}
    },onAuthorityFailure:error=>{const attempt=draftAuthority.current;if(attempt&&attempt.failure===error)authorityFailure(error,attempt);},
    onRestore:v=>{revokedNotice.current=null;setValue(v.value);setPending(v.pending);setOutcome(v.pending?'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。':'');},onOperation:(_id,preserveInput)=>{if(preserveInput){epoch.current++;request.current?.abort();request.current=null;setPending(null);setBusy(false);}setOutcome(preserveInput?'另一个页面的操作尚待核对；本页输入未保存。':'结果未知：敏感内容不可用，只能只读核对原操作。');},onOperationCleared:conflict=>{epoch.current++;request.current?.abort();request.current=null;setPending(null);setBoundOperationId(null);setBusy(false);setOutcome(conflict?'本页输入未保存，请先自行留存。':'上次操作已结束，可继续处理。');},onSensitiveClear:sensitiveClear});
  const unknown=Boolean(pending||draft.operationId||boundOperationId),recovering=draft.enabled&&draft.status==='loading',allowed=!readOnlyTopic&&entry.capabilities.includes(action),blocked=(busy||unknown||recovering||(Boolean(value)&&draft.enabled))&&!draft.safeToLeave;
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;epoch.current++;request.current?.abort();};},[]);
  useEffect(()=>{if(!blocked)return;const warn=(e:BeforeUnloadEvent)=>e.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[blocked]);
  async function confirmed(nonce:string,result:ConversationMessageResult,original:string|undefined,token:number,controller:AbortController){
    if(epoch.current!==token||request.current!==controller||controller.signal.aborted)return;
    const preserve=original===undefined?Boolean(latest.current):latest.current!==original;
    const cleaned=await draft.success(nonce,preserve);if(epoch.current!==token||request.current!==controller||controller.signal.aborted)return;
    if(!preserve){latest.current='';setValue('');}setPending(null);if(followUpTarget&&cleaned)setBoundOperationId(null);onCommitted(result);
    setOutcome((purpose==='messages'?'已受理发送；请查看本条回复的投递状态。':'已保存内部备注，仅供有权限的工作人员查看。')+(preserve?' 较新的输入已保留。':'')+(cleaned?'':' 草稿未能清空：为避免重复提交，暂时只能查看。点击重试。'));
  }
  async function send(saved?:SavedCommand){
    if(readOnlyTopic)return;
    if(!saved&&!workbenchTransportWritable()){setOutcome('网络未就绪：网络恢复前不会提交，你的输入已保留。');return;}
    if(request.current)return;revokedNotice.current=null;const controller=new AbortController(),token=epoch.current;request.current=controller;setBusy(true);
    const attempt:AuthorityAttempt={stage:'session',signal:controller.signal,token},current=()=>request.current===controller&&isCurrent(attempt);
    let original=saved?.command.text;
    let command=saved,dispatched=false,preparation:ReturnType<typeof draft.prepareSend>=null;
    let commandRefusal:ApiError|undefined;
    let readingPreflight=true;
    try{
      const fresh=await freshBootstrap(attempt);if(!fresh.conversation_workspace_enabled)throw new DraftError('DRAFT_DISABLED');
      attempt.stage='conversation';const detail=await readDetail(controller.signal);if(!current())return;if(!detail.capabilities.includes(action))throw new ApiError(403,'AUTHORIZATION_REJECTED');
      if(followUpTarget){if(!fresh.supplement_follow_up_enabled)throw new ApiError(404,'AUTHORIZATION_REJECTED');await api.supplementFollowUpMaterial(followUpTarget.ticket_id,followUpTarget,controller.signal);if(!current())return;}
      readingPreflight=false;
      if(!command){
        original=latest.current;
        command={session_id:session,purpose,command:Object.freeze({client_command_id:crypto.randomUUID(),expected_row_version:detail.session.row_version,text:original.trim(),...(followUpTarget?{follow_up_target:Object.freeze({...followUpTarget})}:{})})};
      }
      if(saved){
        if(!await draft.claimReplay(saved.command.client_command_id)){
          if(current())setOutcome('原操作已在另一页面处理，请重新打开详情后查看。');
          return;
        }
      }else{
        preparation=draft.prepareSend(command);
        await preparation?.save();
        if(!current())return;
      }
      if(!current())return;
      if(followUpTarget)setBoundOperationId(command.command.client_command_id);
      setPending(command);setOutcome('正在提交原操作…');dispatched=true;
      const sending=conversations.send(session,purpose,{...command.command,...(teamTopic?{team_topic:teamTopic}:{})},fresh.csrf_token,controller.signal).catch((error:unknown)=>{
        if(error instanceof ApiError&&error.status>=400&&error.status<500)commandRefusal=error;
        throw error;
      }),claiming=preparation?.claim().catch(()=>{});
      const result=await sending.finally(async()=>{await claiming;});await confirmed(command.command.client_command_id,result,original,token,controller);
    }catch(error){if(!current())return;
      if(authorityFailure(error,attempt))return;
      if(commandRefusal&&error===commandRefusal&&command){
        try{
          const cleaned=await draft.knownFailure(command.command.client_command_id);if(!current())return;
          if(!cleaned){setPending(command);setOutcome('上次操作未成功，但本地恢复标记尚未清理；请先核对。');return;}
          setPending(null);if(followUpTarget)setBoundOperationId(null);
        }catch{if(!current())return;setPending(command);}
        setOutcome(commandRefusal.status===409?'资料已更新，内容已保留；请刷新并核对后重新操作。':errorMessage(commandRefusal));
      }else if(command&&(dispatched||saved)){
        setPending(command);
        const fallback=dispatched||(readingPreflight&&error instanceof TypeError)
          ?'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。'
          :'重新提交前未能核实当前状态，请点击「核对结果」。';
        setOutcome(unknownCommandMessage(error,fallback));
      }
      else if(error instanceof ApiError){setPending(null);if(followUpTarget)setBoundOperationId(null);setOutcome('本次没有提交，你的输入还在。'+errorMessage(error));}
      else if(command){setPending(null);if(followUpTarget)setBoundOperationId(null);setOutcome('草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。');}
      else setOutcome(error instanceof DraftError?'草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。':'网络中断：本次没有提交，你的输入还在。网络恢复后重试。');
    }finally{
      if(preparation&&!dispatched)await preparation.release().catch(()=>{});
      if(request.current===controller){request.current=null;setBusy(false);}
    }
  }
  async function check(){
    const nonce=draft.operationId??pending?.command.client_command_id??boundOperationId;if(!nonce||request.current)return;const controller=new AbortController(),token=epoch.current;request.current=controller;setBusy(true);
    const attempt:AuthorityAttempt={stage:'conversation',signal:controller.signal,token};
    try{const result=await conversations.receipt(session,purpose,nonce,controller.signal);if(request.current!==controller||!isCurrent(attempt))return;if(result.state==='UNKNOWN'){setOutcome('结果仍未知；未找到收据不代表未提交，请继续只读核对。');return;}await confirmed(nonce,result.result,pending?.command.text,token,controller);}
    catch(error){if(request.current===controller&&isCurrent(attempt)){if(authorityFailure(error,attempt))return;setOutcome(unknownCommandMessage(error,'只读核对失败，原操作仍未知。'));}}
    finally{if(request.current===controller){request.current=null;setBusy(false);}}
  }
  const label=purpose==='messages'?'回复报修人':'内部备注',awaitingReception=compact&&(teamTopic?receptionVisible:entry.assignment.status!=='ASSIGNED');
  const disabledReason=readOnlyTopic?'历史主题只读，回到全部消息继续沟通':awaitingReception?'人工接管后团队可共同回复':!allowed?(purpose==='messages'?'你当前没有回复权限':'你当前没有内部备注权限'):null;
  const reporter=entry.participant_label.replace(/（资料未提供）$/u,'').trim();
  return <section className={'conversation-composer '+(purpose==='internal-notes'?'internal-composer':'')} aria-label={label} data-composer-disabled={!allowed||awaitingReception||busy||unknown||recovering?'true':undefined} data-composer-no-permission={!allowed&&!awaitingReception?'true':undefined} data-composer-shortcut={allowed&&!awaitingReception&&!busy&&!recovering?'true':undefined}>
    <HForm onSubmit={e=>{e.preventDefault();if(allowed&&!awaitingReception&&!busy&&!unknown&&draft.canSubmit&&value.trim())void send();}}><HLabel htmlFor={'conversation-'+purpose}>{label}</HLabel>{!disabledReason?<p className={compact?'sr-only':undefined} id={'audience-'+purpose}>{purpose==='messages'?'回复会发给报修人；在群里报修的，会通过医小修私聊回复。':'仅供有权限的工作人员协作，不向报修人发送。'}</p>:null}<HTextArea id={'conversation-'+purpose} data-purpose={purpose} aria-describedby={'audience-'+purpose} placeholder={purpose==='messages'?'回复将通过医小修私聊发送给'+(reporter&&reporter!=='报修人'?reporter:'报修人')+'…':compact?'记录排查过程或交接事项，不会发送给报修人…':'仅内部协作可见，不会发送给报修人…'} maxLength={2000} value={value} disabled={!allowed||awaitingReception||busy||unknown||recovering} onChange={e=>{latest.current=e.target.value;setValue(e.target.value);}} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}} onKeyDown={e=>{if(e.key!=='Enter'||!e.ctrlKey||e.shiftKey||composing.current||e.nativeEvent.isComposing||e.keyCode===229)return;e.preventDefault();e.currentTarget.form?.requestSubmit();}}/><div className="ds-composer-bottom"><div className="ds-composer-status">{disabledReason?<p className={'ds-composer-disabled-reason'+(receptionVisible?' sr-only':'')} id={'audience-'+purpose}><LockKeyhole aria-hidden="true"/>{disabledReason}</p>:null}<small className="ds-composer-count">{value.length} / 2000</small>{draft.enabled?<DraftStatus inlineText={compact} role="status" data-conversation-draft={purpose}>{draft.message}</DraftStatus>:null}{value&&draft.enabled&&!busy?<><span aria-hidden="true">·</span><HButton className="ds-composer-discard" type="button" data-action={'discard-'+purpose} onClick={()=>void draft.discard()} tone="ghost">清理敏感草稿</HButton></>:null}</div><div className="note-controls"><HButton type="submit" data-action={purpose==='messages'?'send-conversation-reply':'save-conversation-note'} isDisabled={!allowed||awaitingReception||busy||unknown||!draft.canSubmit||!value.trim()} tone={(purpose==='messages'||compact)&&allowed&&!awaitingReception?'primary':'secondary'}>{purpose==='messages'?<Send className="inbox-submit-icon" aria-hidden="true"/>:<Save className="inbox-submit-icon" aria-hidden="true"/>}{busy?'正在核对…':compact?(purpose==='messages'?'发送':'保存备注'):label}</HButton>{compact?<span className="ds-composer-shortcut">Ctrl + Enter</span>:null}
        {unknown?<HButton type="button" data-action={'check-'+purpose} isDisabled={busy} onClick={()=>void check()} tone="secondary">核对结果</HButton>:null}
        {pending&&allowed&&!followUpTarget?<HButton type="button" isDisabled={busy} onClick={()=>void send(pending)} tone="secondary">重新提交</HButton>:null}

      </div></div><ToastFeedback revision={outcomeRevision} source="conversations" state={busy?'checking':unknown?'unknown':undefined} role="status" {...(purpose==='messages'?{'data-reply-outcome':''}:{'data-note-outcome':''})}>{outcome}</ToastFeedback></HForm>
  </section>;
}
