import {DetailLoading} from '../../app/DetailLoading';
import {ErrorState} from '../../design/components/ErrorState/ErrorState';
import {RadioGroup as HRadioGroup,Radio as HRadio} from "@heroui/react";
import {Button as HButton} from '../../design/components/Button/Button';
import {Checkbox as HCheckbox,Label as HLabel,ListBox} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,DRAFT_WARNING,useFeedbackState} from '../../app/ToastFeedback';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,errorMessage,captureWorkbenchRead,unknownCommandMessage} from '../../api/client';
import type {Principal} from '../../api/client';
import {clearSessionAuthorization} from '../../app/authorization';
import {reviewStartApi} from './start-client';
import type {ReviewResolveAndStartCommand,ReviewResolveAndStartResult} from './start-client';
import type {ReviewInput} from './use-review-draft';
import {useReviewStartDraft} from './use-review-start-draft';
import {markSelfWrite} from '../../design/motion/self-write';

type Capture={ticket:ReviewResolveAndStartCommand['expected_ticket'];team:string};
export function ReviewStartControls({principal,reviewId,value,available,request,onBlockedChange,onBusyChange,onAttentionChange,onStarted,onRefresh,onRestoreReview,readCurrentReview}:{principal:Principal;reviewId:string;value:ReviewInput;available:boolean;request:{current:AbortController|null};onBlockedChange:(value:boolean)=>void;onBusyChange:(value:boolean)=>void;onAttentionChange:(value:boolean)=>void;onStarted:()=>void;onRefresh:()=>void;onRestoreReview:(value:ReviewInput)=>void;readCurrentReview:(signal:AbortSignal)=>Promise<ReviewInput>}){
  const client=useQueryClient(),generation=useRef(0),mounted=useRef(true),adopted=useRef<ReviewInput['capture']>(null),settling=useRef(false),knownCommit=useRef<string|null>(null);
  const [capture,setCapture]=useState<Capture|null>(null),[choice,setChoice]=useState<'TAKE_SELECTED'|'RETAIN_CURRENT'>('TAKE_SELECTED'),[selected,setSelected]=useState<ReviewResolveAndStartCommand['sessions']>([]);
  const [pending,setPending]=useState<ReviewResolveAndStartCommand|null>(null),[opaque,setOpaque]=useState<string|null>(null),[touched,setTouched]=useState(false),[cleanupBlocked,setCleanupBlocked]=useState(false),[result,setResult]=useState<ReviewResolveAndStartResult|null>(null),[state,setState]=useState<'idle'|'submitting'|'checking'|'unknown'|'failed'|'denied'|'succeeded'>('idle'),[message,setMessage,messageRevision]=useFeedbackState('');
  const clearSensitive=()=>{if(!settling.current){generation.current++;request.current?.abort();request.current=null;}setCapture(null);setSelected([]);setPending(null);setOpaque(null);setTouched(false);setResult(null);setState('idle');setMessage('');};
  const draft=useReviewStartDraft({principal,reviewId,value:{review:value,capture,choice,sessions:selected,touched,original:pending},pending:['submitting','checking','unknown'].includes(state)?pending:null,
    onRestore:copy=>{onRestoreReview(copy.value.review);adopted.current=copy.value.review.capture;setCapture(copy.value.capture);setChoice(copy.value.choice);setSelected(copy.value.sessions);setTouched(copy.value.touched);setPending(copy.value.original??copy.pending);setState(copy.pending?'unknown':copy.value.original?'failed':'idle');setMessage(copy.pending?'结果未知：已恢复您上次的选择。不会自动发送。':copy.value.original?'已恢复原失败意图；请只读核对或明确采用工单信息开始新操作。':'已恢复此用途的选择。');},
    onSensitiveClear:clearSensitive,onOperation:id=>{setOpaque(id);setState('unknown');setMessage('结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。');}});
  const key=['review-start-context',principal.principal_id,reviewId] as const;
  const context=useQuery({queryKey:key,enabled:principal.manual_review_resolve_and_start_enabled===true,queryFn:async({signal})=>{const current=await reviewStartApi.context(reviewId,signal),sessions=current.expected_ticket?await api.relatedConversations(current.expected_ticket.ticket_id,null,signal):{items:[],next_cursor:null};return {...current,sessions};}});
  const busy=state==='submitting'||state==='checking'||draft.restoring,originalId=pending?.client_command_id??opaque??draft.operationId;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;request.current?.abort();};},[]);
  useEffect(()=>{onBusyChange(busy||Boolean(originalId)||cleanupBlocked);return()=>onBusyChange(false);},[busy,originalId,cleanupBlocked,onBusyChange]);
  // A silent draft probe still guards navigation and submission. Reveal a
  // historical review only for actual input, an operation, or a visible warning.
  const draftWarning=DRAFT_WARNING.test(draft.message);
  const needsAttention=Boolean(originalId)||touched||cleanupBlocked||draftWarning||state!=='idle';
  useLayoutEffect(()=>{onAttentionChange(needsAttention);return()=>onAttentionChange(false);},[onAttentionChange,needsAttention]);
  const navigationBlocked=busy||cleanupBlocked||(Boolean(originalId)||touched)&&!draft.safeToLeave;
  useEffect(()=>{onBlockedChange(navigationBlocked);return()=>onBlockedChange(false);},[navigationBlocked,onBlockedChange]);
  useEffect(()=>{
    if(!context.data||!value.capture||originalId||draft.restoring||adopted.current===value.capture)return;
    adopted.current=value.capture;const current=context.data;
    setCapture({ticket:current.expected_ticket,team:current.resolver_team_id??(current.resolver_teams.length===1?current.resolver_teams[0]?.team_id??'':'')});
    setState('idle');
    setSelected(previous=>previous.flatMap(s=>{const actual=current.sessions.items.find(row=>row.session_id===s.session_id&&row.take_allowed);return actual?[{session_id:s.session_id,expected_row_version:Number(actual.session_row_version)}]:[];}));
  },[context.data,value.capture,originalId,draft.restoring]);
  const deny=(error:ApiError)=>{
    generation.current++;request.current?.abort();request.current=null;clearSensitive();setState('denied');setMessage('当前确认并开始用途不可用，已清除此用途的操作内容。');
    void draft.revoke(error).catch(()=>setCleanupBlocked(true));
    if(error.status!==401){void client.cancelQueries({queryKey:key,exact:true},{revert:false});const query=client.getQueryCache().find({queryKey:key,exact:true});query?.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});}
  };
  useEffect(()=>{if(context.error instanceof ApiError&&[401,403,404].includes(context.error.status))deny(context.error);},[context.error]);
  async function finish(commandId:string,current:()=>void,token:number){
    knownCommit.current=commandId;settling.current=true;let cleaned=false;
    try{cleaned=await draft.success(commandId);current();}finally{settling.current=false;}
    if(!mounted.current||generation.current!==token)return;
    onRefresh();setCleanupBlocked(!cleaned);
    if(!cleaned){setOpaque(commandId);setState('unknown');setMessage('已提交；草稿未能清空：为避免重复提交，暂时只能查看。点击「核对结果」再次清除。');return;}
    setPending(null);setOpaque(null);setTouched(false);setState('succeeded');setMessage('已确认故障并开始处理；原工单与实际沟通责任已在一次操作中记录。');onStarted();
  }
  async function send(command:ReviewResolveAndStartCommand){
    if(request.current)return;const controller=new AbortController(),token=generation.current,current=captureWorkbenchRead(controller.signal);request.current=controller;setPending(command);setState('submitting');setMessage('正在确认复核、处理责任与明确选择的沟通责任…');
    let bootstrap=false,submitted=false;
    try{
      await draft.prepare(command);current();if(!mounted.current||generation.current!==token)return;
      bootstrap=true;const fresh=await api.bootstrap(controller.signal);current();bootstrap=false;
      if(fresh.principal_id!==principal.principal_id)throw new ApiError(401,'IDENTITY_CHANGED');
      if(!fresh.manual_review_resolve_and_start_enabled)throw new ApiError(403,'PURPOSE_DISABLED');
      submitted=true;const committed=await reviewStartApi.perform(reviewId,command,fresh.csrf_token,controller.signal);current();
      if(!mounted.current||generation.current!==token)return;
      markSelfWrite(principal.principal_id,{kind:'review',id:reviewId});
      markSelfWrite(principal.principal_id,{kind:'ticket',id:committed.ticket_id});
      setResult(committed);await finish(command.client_command_id,current,token);
    }catch(error){
      if(!mounted.current||generation.current!==token)return;
      if(controller.signal.aborted)return;
      try{current();}catch{return;}
      if(error instanceof ApiError){if([401,403,404].includes(error.status)){if(bootstrap&&error.status===403)void clearSessionAuthorization(client,principal.principal_id,403,'revoked');else deny(error);return;}
        try{await draft.knownFailure(command.client_command_id);current();}catch{setCleanupBlocked(true);}
        if(!mounted.current||generation.current!==token)return;setState('failed');setMessage('此次操作未完成：'+errorMessage(error)+'。您的选择已保留。请核对原操作，再核对后重新操作。');
      }else{setState(submitted?'unknown':'failed');setMessage(submitted?unknownCommandMessage(error,'结果未知：您的选择已保留。不会自动提交，请明确核对原操作。'):'草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。');}
      void context.refetch();onRefresh();
    }finally{if(request.current===controller)request.current=null;}
  }
  async function check(){
    if(request.current||!originalId)return;const controller=new AbortController(),token=generation.current,current=captureWorkbenchRead(controller.signal);request.current=controller;setState('checking');
    try{const receipt=await reviewStartApi.receipt(reviewId,originalId,controller.signal);current();if(!mounted.current||generation.current!==token)return;
      if(receipt.state==='UNKNOWN'){setState('unknown');setMessage('结果仍未知；无终态回执不代表没有提交。不会自动发送。');return;}
      if(receipt.state==='COMMITTED'){if(pending?.expected_ticket&&receipt.ticket_id!==pending.expected_ticket.ticket_id)throw new ApiError(502,'INVALID_RESPONSE');markSelfWrite(principal.principal_id,{kind:'review',id:reviewId});markSelfWrite(principal.principal_id,{kind:'ticket',id:receipt.ticket_id});await finish(originalId,current,token);return;}
      // Codex review: a confirmed failure stays confirmed when only the local write fails; the cleanup is reported apart.
      if(pending){try{await draft.knownFailure(originalId);}catch{current();if(!mounted.current||generation.current!==token)return;setCleanupBlocked(true);setState('failed');setMessage('已确认原操作没有成功；本机草稿暂时无法更新，原填写内容保留。检查浏览器存储后点击「核对结果」再次更新。');onRefresh();return;}}else{settling.current=true;try{if(!await draft.knownFailure(originalId,true,{notifyLocal:false})){setCleanupBlocked(true);setState('unknown');setMessage('上次操作没有成功；草稿未能清空：为避免重复提交，暂时只能查看。点击「核对结果」再次清除。');return;}}finally{settling.current=false;}}
      current();if(!mounted.current||generation.current!==token)return;setOpaque(null);setCleanupBlocked(false);setState('failed');setMessage('已只读确认原操作失败；原完整意图保留，新的意图须明确采用工单信息。');onRefresh();
    }catch(error){if(!mounted.current||generation.current!==token||controller.signal.aborted)return;try{current();}catch{return;}
      if(error instanceof ApiError&&[401,403,404].includes(error.status))deny(error);else{setState('unknown');setMessage('只读核对未完成，原操作身份保留，没有发送新操作。');}
    }finally{if(request.current===controller)request.current=null;}
  }
  async function adoptNewIntent(){
    if(request.current||state!=='failed'||knownCommit.current)return;const controller=new AbortController(),token=generation.current,current=captureWorkbenchRead(controller.signal);request.current=controller;setState('checking');
    try{const fresh=await reviewStartApi.context(reviewId,controller.signal),material=await readCurrentReview(controller.signal);current();
      if(!fresh.allowed)throw new ApiError(409,'CURRENT_ACTION_UNAVAILABLE');
      const sessions=fresh.expected_ticket?await api.relatedConversations(fresh.expected_ticket.ticket_id,null,controller.signal):{items:[],next_cursor:null};current();
      if(originalId){settling.current=true;try{if(!await draft.success(originalId)){setCleanupBlocked(true);setState('failed');return;}}finally{settling.current=false;}}
      if(!mounted.current||generation.current!==token)return;
      onRestoreReview(material);adopted.current=material.capture;setCapture({ticket:fresh.expected_ticket,team:fresh.resolver_team_id??(fresh.resolver_teams.length===1?fresh.resolver_teams[0]?.team_id??'':'')});
      setSelected(previous=>previous.flatMap(row=>{const current=sessions.items.find(session=>session.session_id===row.session_id&&session.take_allowed);return current?[{session_id:row.session_id,expected_row_version:Number(current.session_row_version)}]:[];}));
      setPending(null);setOpaque(null);setTouched(true);setCleanupBlocked(false);setState('idle');setMessage('已更新为最新内容，确认后再提交。');void context.refetch();
    }catch(error){if(!mounted.current||generation.current!==token||controller.signal.aborted)return;try{current();}catch{return;}if(error instanceof ApiError&&[401,403,404].includes(error.status))deny(error);else{setState('failed');setMessage('工单信息尚未采用，原意图仍保留。');}}
    finally{if(request.current===controller)request.current=null;}
  }
  const changed=Boolean(context.data&&capture&&(capture.ticket?.ticket_id!==context.data.expected_ticket?.ticket_id||capture.ticket?.expected_version!==context.data.expected_ticket?.expected_version
    ||selected.some(s=>!context.data?.sessions.items.some(current=>current.session_id===s.session_id&&current.session_row_version===String(s.expected_row_version)&&current.take_allowed))));
  const teamReception=principal.ticket_communication_policy==='TEAM_TOPIC';
  const noSessions=teamReception||context.isSuccess&&!context.isError&&context.data.sessions.items.length===0&&!context.data.sessions.next_cursor&&selected.length===0;
  const communicationChoice=noSessions?'RETAIN_CURRENT':choice;
  const canSubmit=available&&!changed&&context.data?.allowed&&value.choice==='CONFIRM_TICKET_ELIGIBLE'&&value.reason&&value.capture&&capture?.team&&!busy&&!originalId&&!cleanupBlocked&&draft.canSubmit&&state==='idle'
    &&(communicationChoice==='RETAIN_CURRENT'||selected.length>0);
  if(!principal.manual_review_resolve_and_start_enabled)return null;
  if(value.choice!=='CONFIRM_TICKET_ELIGIBLE'&&!originalId&&!touched&&state==='idle'){
    return draftWarning?<DraftStatus data-review-start-draft-status role="status">{draft.message}</DraftStatus>:null;
  }
  if(context.isPending)return <DetailLoading inline label="正在加载接单选项…"/>;
  if(context.isError)return <div data-review-start-controls><ErrorState title="接单选项没有读出来" onRetry={()=>{void context.refetch();}}/></div>;
  return <section data-review-start-controls aria-label="确认明确故障并开始处理">
    <h4>由我接单并开始处理</h4><p>确认后一次完成复核、建单和本人接单。若只登记待接单工单，可选择下方“记录复核结论”。</p>
    {draft.enabled?<DraftStatus data-review-start-draft-status role="status">{draft.message}</DraftStatus>:null}
    <WorkbenchSelect label={<>本次处理组 </>} aria-label="确认并开始的处理组" value={capture?.team??''} isDisabled={busy||Boolean(originalId)||Boolean(capture?.ticket)||state==='succeeded'} onChange={event=>{setTouched(true);setCapture(previous=>previous?{...previous,team:event}:previous);}}><ListBox.Item id="" textValue={"请选择处理组"}>请选择处理组<ListBox.ItemIndicator/></ListBox.Item>{context.data.resolver_teams.map(team=><ListBox.Item key={team.team_id} id={team.team_id} textValue={String(team.display_name)}>{team.display_name}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
    {teamReception?<p>工单由您处理，团队接待保持不变。</p>:noSessions?<p>当前没有需要接管的在线会话，按原联系方式联系报修人。</p>:<><HRadioGroup className="workbench-radio-group" name={'review-start-communication-'+reviewId} value={choice??''} onChange={next=>{if(next==='TAKE_SELECTED'){setTouched(true);setChoice('TAKE_SELECTED');}if(next==='RETAIN_CURRENT'){setTouched(true);setChoice('RETAIN_CURRENT');setSelected([]);}}} isDisabled={busy||Boolean(originalId)||state==='succeeded'} aria-label="沟通责任"><HRadio value={'TAKE_SELECTED'}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>同时承接下方明确选择的真实沟通会话</HRadio.Content></HRadio><HRadio value={'RETAIN_CURRENT'}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>保留当前沟通责任</HRadio.Content></HRadio></HRadioGroup><p>已选择 {selected.length} 个会话（最多8个）。</p></>}
    {changed?<p role="alert">工单已被更新：查看最新内容后再操作。</p>:null}
    {!teamReception&&context.data.sessions.items.map(session=><HCheckbox data-session-choice={session.session_id} isSelected={selected.some(s=>s.session_id===session.session_id)} isDisabled={!session.take_allowed||choice!=='TAKE_SELECTED'||busy||Boolean(originalId)||state==='succeeded'||selected.length>=8&&!selected.some(s=>s.session_id===session.session_id)} onChange={event=>{setTouched(true);setSelected(previous=>event?[...previous,{session_id:session.session_id,expected_row_version:Number(session.session_row_version)}]:previous.filter(s=>s.session_id!==session.session_id));}} key={session.session_id}><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>{session.conversation_principal_name??'尚未分配沟通人'}</HCheckbox.Content></HCheckbox>)}
    {!teamReception&&context.data.sessions.next_cursor?<p>只展示当前有权会话的第一页；此页未选择的会话不会被更改。</p>:null}
    <HButton type="button" data-action="resolve-and-start-review" isDisabled={!canSubmit} onClick={()=>{if(!canSubmit||!value.capture||!capture)return;if(noSessions)setChoice('RETAIN_CURRENT');void send(Object.freeze({client_command_id:crypto.randomUUID(),expected_row_version:value.capture.row_version,
      expected_material_basis:value.capture.material_basis,resolution_code:'CONFIRM_TICKET_ELIGIBLE',resolution_reason_code:value.reason,expected_ticket:capture.ticket?Object.freeze({...capture.ticket}):null,resolver_team_id:capture.team,communication_choice:communicationChoice,sessions:Object.freeze((teamReception?[]:selected).map(session=>Object.freeze({...session})))}));}} tone="secondary">确认故障并由我处理</HButton>
    <HButton type="button" data-action="refresh-review-start" isDisabled={busy} onClick={()=>{void context.refetch();}} tone="secondary">重新读取处理与沟通选择</HButton>
    {(state==='unknown'||state==='failed')&&pending&&!knownCommit.current?<HButton type="button" data-action="replay-review-start" isDisabled={busy} onClick={()=>{void send(pending);}} tone="secondary">重试上次操作</HButton>:null}
    {originalId?<HButton type="button" data-action="check-review-start-receipt" isDisabled={busy} onClick={()=>{void check();}} tone="secondary">核对结果</HButton>:null}
    {state==='failed'&&!knownCommit.current?<HButton type="button" data-action="new-review-start-intent" isDisabled={busy||cleanupBlocked||!context.data.allowed} onClick={()=>{void adoptNewIntent();}} tone="secondary">核对后重新操作</HButton>:null}
    {message?<ToastFeedback revision={messageRevision} source="manual-review" state={state} data-review-start-result role={state==='unknown'||state==='failed'||state==='denied'?'alert':'status'}>{message}</ToastFeedback>:null}
    {result?<p>本次处理事件已记录；当前状态以重新读取的事项为准。</p>:null}
  </section>;
}
