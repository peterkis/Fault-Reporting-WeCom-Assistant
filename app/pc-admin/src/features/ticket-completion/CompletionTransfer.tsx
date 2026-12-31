import {CompletionFields} from './CompletionFields';
import {DetailActionDialog} from '../../app/DetailPresentation';
import {DetailLoading} from '../../app/DetailLoading';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {SelectedSessions,useSeenSessions} from '../../app/SelectedSessions';
import {StepWorkflow} from '../../design/components/Drawer/NextStep';
import {RadioGroup as HRadioGroup,Radio as HRadio} from "@heroui/react";
import {Button as HButton} from '../../design/components/Button/Button';
import {Checkbox as HCheckbox,Fieldset as HFieldset,Label as HLabel,ListBox} from "@heroui/react";
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {BoardConflictIntent} from '../board-actions/BoardConflictIntent';
import {useEffect,useRef,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,captureWorkbenchRead,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal,P2016TakeoverCompletionCommand} from '../../api/client';
import {clearSessionAuthorization,clearTicketAuthorization} from '../../app/authorization';
import {useTakeoverCompletionDraft,EMPTY_TAKEOVER_COMPLETION,TEAM_TRANSFER_INPUT} from '../ticket-takeover-completion/use-takeover-completion-draft';
import type {TakeoverCompletionInput} from '../ticket-takeover-completion/use-takeover-completion-draft';
import {shortCodes} from '../../app/short-code';
import {useFullNumbers} from '../../app/FullNumbers';
import {markSelfWrite} from '../../design/motion/self-write';

type Input=TakeoverCompletionInput;
type Entry={controller:AbortController;generation:number;requireRead:()=>void};
type State='idle'|'submitting'|'unknown'|'succeeded'|'conflict'|'denied';
export function CompletionTransfer({ticketId,principal,onBlockedChange,boardMode=false,onOpenChange}:{ticketId:string;principal:Principal;boardMode?:boolean;onOpenChange?:((open:boolean)=>void)|undefined;onBlockedChange:(blocked:boolean)=>void}){
 const teamReception=principal.ticket_communication_policy==='TEAM_TOPIC';
 const EMPTY=teamReception?TEAM_TRANSFER_INPUT:EMPTY_TAKEOVER_COMPLETION;
 const [acknowledged,setAcknowledged]=useState<string|null>(null);
 const client=useQueryClient(),generation=useRef(0),request=useRef<Entry|null>(null),knownResult=useRef<{id:string;state:'succeeded'|'conflict'}|null>(null);
  const fullNumbers=useFullNumbers();
  const sessionsSeen=useSeenSessions();
 const [value,setValue]=useState<Input>(EMPTY),[pending,setPending]=useState<P2016TakeoverCompletionCommand|null>(null),[state,setState]=useState<State>('idle'),[message,setMessage,messageRevision]=useFeedbackState(''),[cursor,setCursor]=useState<string|null>(null);
 const context=useQuery({queryKey:['ticket-command-context',principal.principal_id,ticketId],queryFn:({signal})=>api.ticketCommandContext(ticketId,signal)});
 const targets=useQuery({queryKey:['ticket-takeover-completion-targets',principal.principal_id,ticketId,value.team],queryFn:({signal})=>api.takeoverCompletionTargets(ticketId,value.team||null,signal),gcTime:0});
 const related=useQuery({enabled:!teamReception,queryKey:['ticket-related-conversations',principal.principal_id,ticketId,cursor],queryFn:({signal})=>api.relatedConversations(ticketId,cursor,signal),gcTime:0});
 const selectedScope=useQuery({queryKey:['ticket-takeover-completion-selection',principal.principal_id,ticketId,value.sessions],enabled:value.sessions.length>0&&pending===null&&state!=='submitting'&&state!=='unknown',gcTime:0,queryFn:async({signal})=>{
  const remaining=new Map(value.sessions.map(row=>[row.session_id.toLowerCase(),row.expected_row_version])),valid=new Set<string>(),cursors=new Set<string>();let next:string|null=null;
  while(remaining.size){const page=await api.relatedConversations(ticketId,next,signal);for(const row of page.items){const id=row.session_id.toLowerCase(),expected=remaining.get(id);if(expected===undefined)continue;remaining.delete(id);if(row.take_allowed&&row.session_row_version===String(expected))valid.add(id);}if(!remaining.size||page.next_cursor===null)break;if(cursors.has(page.next_cursor))throw new ApiError(502,'INVALID_RESPONSE');cursors.add(page.next_cursor);next=page.next_cursor;}
  return [...valid];
 }});
 const [settlementBlocked,setSettlementBlocked]=useState(false),[opaqueId,setOpaqueId]=useState<string|null>(null);
 const clear=()=>{setAcknowledged(null);generation.current++;request.current?.controller.abort();request.current=null;setValue(EMPTY);setPending(null);setOpaqueId(null);};
 const draft=useTakeoverCompletionDraft({ticketId,principal,value,pending,onRestore:copy=>{knownResult.current=null;setValue(copy.value);setPending(copy.pending);setOpaqueId(null);if(copy.pending){setState('unknown');setMessage('结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。');}},onOperation:id=>{setOpaqueId(id);setPending(null);if(keepSettlement(id))return;knownResult.current=null;setState('unknown');setMessage('结果未知：敏感恢复内容不可用，只能只读核对原操作。');},onOperationCleared:()=>{generation.current++;request.current?.controller.abort();request.current=null;knownResult.current=null;setPending(null);setOpaqueId(null);setSettlementBlocked(false);setState('idle');setMessage('');},onSensitiveClear:()=>{clear();setSettlementBlocked(false);if(!knownResult.current){setState('idle');setMessage('');}}});
 const refreshBlocked=state==='submitting'||settlementBlocked||Boolean(boardMode&&state==='conflict'&&pending),operationBusy=refreshBlocked||state==='unknown',busy=operationBusy||draft.restoring,hasInput=Boolean(value.team||value.sessions.length||value.process||value.summary||!teamReception&&value.choice==='RETAIN_CURRENT'),blocked=busy||hasInput&&!draft.safeToLeave;
 useEffect(()=>{if(busy||pending||draft.operationId||selectedScope.isFetching||selectedScope.isError||!selectedScope.data)return;const valid=selectedScope.data;setValue(value=>{const sessions=value.sessions.filter(row=>valid.includes(row.session_id.toLowerCase()));return sessions.length===value.sessions.length?value:{...value,sessions,confirmed:false};});},[busy,pending,draft.operationId,selectedScope.data,selectedScope.isFetching,selectedScope.isError]);
 useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
 useEffect(()=>()=>{generation.current++;request.current?.controller.abort();},[]);
 useEffect(()=>{if(!blocked)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[blocked]);
 const refresh=()=>{void Promise.all([['ticket-command-context',principal.principal_id,ticketId],['ticket-takeover-completion-targets',principal.principal_id,ticketId],['ticket-takeover-completion-selection',principal.principal_id,ticketId],['ticket-related-conversations',principal.principal_id,ticketId],['detail',principal.principal_id,'ticket',ticketId],['board',principal.principal_id]].map(queryKey=>client.invalidateQueries({queryKey})));};
 const current=(entry:Entry)=>{
  if(entry.generation!==generation.current||request.current!==entry||entry.controller.signal.aborted)return false;
  try{entry.requireRead();return true;}catch{return false;}
 };
 useEffect(()=>{const error=[context.error,targets.error,related.error,selectedScope.error].find(error=>error instanceof ApiError&&(error.status===401||error.status===404||error===context.error&&error.status===403));if(!(error instanceof ApiError))return;clear();setState('denied');if(error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else void clearTicketAuthorization(client,principal.principal_id,ticketId,error);},[context.error,targets.error,related.error,selectedScope.error,client,principal.principal_id,ticketId]);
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
 const mutation=useMutation({mutationKey:['ticket-takeover-completion',principal.principal_id,ticketId],mutationFn:({command,entry}:{command:P2016TakeoverCompletionCommand;entry:Entry})=>api.takeoverCompletionTicket(ticketId,command,principal.csrf_token,entry.controller.signal),
  onSuccess:async(_result,{command,entry})=>{if(!current(entry))return;markSelfWrite(principal.principal_id,{kind:'ticket',id:ticketId});knownResult.current={id:command.client_command_id,state:'succeeded'};setValue(EMPTY);setPending(null);setState('succeeded');setMessage('已接管并完工，正在读取当前工单事实。');refresh();const cleaned=await draft.settle(command.client_command_id);if(current(entry)&&!replacedByAnotherOperation(command.client_command_id)&&!cleaned)keepSettlement(command.client_command_id);},
  onError:async(error,{command,entry})=>{if(!current(entry))return;if(error instanceof ApiError){setPending(boardMode&&error.status===409?command:null);setValue(value=>({...value,confirmed:false}));setState(error.status===409?'conflict':'denied');setMessage(error.status===409?'操作冲突，请读取当前工单、轮次和会话后重新确认。':errorMessage(error));if([401,403,404].includes(error.status)){setValue(EMPTY);if(error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else if(error.status===404)void clearTicketAuthorization(client,principal.principal_id,ticketId,error);}if(!(boardMode&&error.status===409))await draft.knownFailure(command.client_command_id).catch(()=>{});if(current(entry))refresh();}else{setPending(command);setState('unknown');setMessage(unknownCommandMessage(error,principal.ticket_takeover_completion_draft_recovery_enabled?'结果未确认：网络中断，暂不确定是否已提交。点击「核对结果」，不要重复提交。':'结果未确认：网络中断，暂不确定是否已提交。核对功能当前已关闭，请保留此页面，不要重复办理。',principal.ticket_takeover_completion_draft_recovery_enabled?'check':'hold'));}},
  onSettled:(_result,_error,{entry})=>{if(request.current===entry)request.current=null;}});
 const acknowledgement=useMutation({mutationKey:['ticket-takeover-completion-ack',principal.principal_id,ticketId],mutationFn:({id,entry}:{id:string;entry:Entry})=>api.takeoverCompletionAcknowledgement(ticketId,id,entry.controller.signal),
  onSuccess:async(result,{id,entry})=>{if(!current(entry)||replacedByAnotherOperation(id))return;if(result.state==='UNKNOWN'){if(keepSettlement(id,true))return;setState('unknown');setMessage('结果仍未知；未找到终态不表示原操作未提交，请继续只读核对。');return;}if(result.state==='COMMITTED')markSelfWrite(principal.principal_id,{kind:'ticket',id:ticketId});knownResult.current={id,state:result.state==='COMMITTED'?'succeeded':'conflict'};if(!draft.hasRetainedInput())setValue(EMPTY);setPending(null);setOpaqueId(null);setState(result.state==='COMMITTED'?'succeeded':'conflict');setMessage(result.state==='COMMITTED'?'已接管并完工：已核对原操作，正在读取当前事实。':'原操作已明确失败，请读取当前事实后确认新的操作。');refresh();const cleaned=await draft.settle(id,result.state==='FAILED');if(!current(entry)||replacedByAnotherOperation(id))return;if(cleaned)setSettlementBlocked(false);else keepSettlement(id);},
  onError:(error,{id,entry})=>{if(!current(entry)||replacedByAnotherOperation(id))return;if(!keepSettlement(id,true)){setState('unknown');setMessage('只读核对失败，原操作仍未知；未发送新的操作。');}if(error instanceof ApiError&&error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else if(error instanceof ApiError&&error.status===404)void clearTicketAuthorization(client,principal.principal_id,ticketId,error);},onSettled:(_result,_error,{entry})=>{if(request.current===entry)request.current=null;}});
 const send=async(command:P2016TakeoverCompletionCommand)=>{if(request.current||!workbenchTransportWritable())return;const controller=new AbortController(),entry={controller,generation:generation.current,requireRead:captureWorkbenchRead(controller.signal)};request.current=entry;knownResult.current=null;setSettlementBlocked(false);setPending(command);setState('submitting');setMessage('正在提交接管与完工…');try{await draft.prepare(command);}catch{if(current(entry)){request.current=null;setState('denied');setMessage('恢复存储尚未准备，本次未发送新的操作。');}return;}if(current(entry))mutation.mutate({command,entry});};
 const check=()=>{const id=pending?.client_command_id??opaqueId??draft.operationId;if(!id||request.current)return;if(!principal.ticket_takeover_completion_draft_recovery_enabled){setMessage('恢复核对功能已关闭；原操作仍未知，原输入和标识保持不变。');return;}const controller=new AbortController(),entry={controller,generation:generation.current,requireRead:captureWorkbenchRead(controller.signal)};request.current=entry;setState('submitting');setMessage('正在只读核对原操作…');acknowledgement.mutate({id,entry});};
 const permitted=targets.data?.allowed_actions.includes('takeover-and-complete')===true,cycle=context.data?.handling_cycle;
 const selectedCurrent=value.sessions.every(selected=>selectedScope.data?.includes(selected.session_id.toLowerCase())===true);
 const transferKey=JSON.stringify([ticketId,context.data?.version,cycle?.id,value.team]);
 const accepted=!teamReception||acknowledged===transferKey;
 const canSubmit=accepted&&!busy&&draft.canSubmit&&!request.current&&workbenchTransportWritable()&&permitted&&!context.isPending&&!context.isError&&!targets.isPending&&!targets.isError&&cycle?.first_responsibility_event_id!=null&&cycle.staff_completion_event_id===null&&Boolean(value.team&&value.process.trim()&&value.summary.trim()&&value.confirmed)&&value.process.length<=2000&&value.summary.length<=500&&(teamReception||value.choice==='RETAIN_CURRENT'||value.sessions.length>0&&!related.isPending&&!related.isError&&!selectedScope.isFetching&&!selectedScope.isError&&selectedCurrent);
 const submit=()=>{if(!canSubmit||!context.data||!cycle)return;const base={client_command_id:crypto.randomUUID(),expected_version:context.data.version,reason_code:'STAFF_COMPLETED' as const,resolver_team_id:value.team,handling_cycle_id:cycle.id,internal_process:value.process.trim(),external_summary:value.summary.trim(),external_summary_confirmed:true as const};let command:P2016TakeoverCompletionCommand;
  if(teamReception||value.choice==='RETAIN_CURRENT')command={...base,communication_choice:'RETAIN_CURRENT',sessions:[]};else{const [first,...rest]=value.sessions;if(!first)return;command={...base,communication_choice:'TAKE_SELECTED',sessions:[first,...rest]};}Object.freeze(command.sessions);setAcknowledged(null);send(Object.freeze(command));};
 const toggle=(session_id:string,row_version:string,allowed:boolean)=>{if(busy)return;setValue(value=>({...value,confirmed:false,sessions:value.sessions.some(row=>row.session_id===session_id)?value.sessions.filter(row=>row.session_id!==session_id):allowed&&value.sessions.length<8?[...value.sessions,Object.freeze({session_id,expected_row_version:Number(row_version)})]:value.sessions}));};
 if(teamReception&&!hasInput&&!pending&&!opaqueId&&!draft.operationId&&(!permitted||context.data?.allowed_actions.includes('complete')))return null;
 if(!permitted&&!hasInput&&!pending&&state==='idle'&&!context.isPending&&!context.isError&&!targets.isPending&&!targets.isError)return null;
  // Codex review: one short-code map per render, shared by the candidate rows and the selected list.
  const sessionCodes=shortCodes([...(related.data?.items??[]).map(item=>item.session_id),...value.sessions.map(item=>item.session_id),...sessionsSeen.seen.current.keys()]);
 sessionsSeen.remember(related.data?.items);
 const form=<section className="ticket-notes ticket-takeover-completion" aria-label="接管并工作人员完工"><h3>记录结果并完工</h3><p>由{principal.display_name}接管处理责任，并登记本轮完工结果</p>{context.data?<p hidden className="ticket-takeover-completion-version">工单版本 {context.data.version} · 处理轮次 {cycle?.cycle_no??'未建立'}</p>:null}
  {context.isError||targets.isError||related.isError||selectedScope.isError?<InlineAlert tone="danger" action={!refreshBlocked?<HButton type="button" data-action="refresh-takeover-completion" onClick={refresh} tone="ghost">重试</HButton>:null}>加载失败，请检查网络后重试</InlineAlert>:null}
  {permitted||hasInput||pending?<><WorkbenchSelect label={<>接管处理组</>} value={value.team} isDisabled={busy||(targets.isPending||targets.isError)||!permitted} onChange={event=>{setAcknowledged(null);setValue(value=>({...value,team:event,confirmed:false}));}}><ListBox.Item id="" textValue={"请选择本人的处理组"}>请选择本人的处理组<ListBox.ItemIndicator/></ListBox.Item>{targets.data?.resolver_teams.map(team=><ListBox.Item key={team.team_id} id={team.team_id} textValue={String(team.display_name)}>{team.display_name}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>
  {teamReception?<><InlineAlert tone="warning">提交后，工单处理人将改为您，并同时登记完工。团队接待保持不变。</InlineAlert>
    <HCheckbox id="confirm-completion-transfer" isSelected={accepted} isDisabled={busy||!permitted||!value.team}
     onChange={checked=>setAcknowledged(checked?transferKey:null)}>
     <HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>我确认接管本工单的处理责任</HCheckbox.Content>
    </HCheckbox></>:<HRadioGroup className="workbench-radio-group" name={'takeover-completion-communication-'+ticketId} value={value.choice??''} onChange={next=>{if(next==="RETAIN_CURRENT"){setValue(value=>({...value,choice:'RETAIN_CURRENT',sessions:[],confirmed:false}));}if(next==="TAKE_SELECTED"){setValue(value=>({...value,choice:'TAKE_SELECTED',confirmed:false}));}}} isDisabled={busy||!permitted}><HLabel>本次接管并完工的沟通责任</HLabel><HRadio value={"RETAIN_CURRENT"}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>保留当前沟通责任</HRadio.Content></HRadio><HRadio value={"TAKE_SELECTED"}><HRadio.Content><HRadio.Control><HRadio.Indicator/></HRadio.Control>同时接管下方明确选择的沟通会话</HRadio.Content></HRadio></HRadioGroup>}
  {!teamReception&&value.choice==='TAKE_SELECTED'?<><p>已选择 {value.sessions.length} 个会话（最多 8 个）。</p>{selectedScope.isFetching?<DetailLoading inline label="正在确认已选会话…"/>:null}{fullNumbers.toggle}<ul className="conversation-choices">{related.data?.items.map(row=><li key={row.session_id} data-tip={'会话编号 '+row.session_id}><HCheckbox data-session-choice={row.session_id} isSelected={value.sessions.some(item=>item.session_id===row.session_id)} isDisabled={busy||!permitted||!value.sessions.some(item=>item.session_id===row.session_id)&&(!row.take_allowed||value.sessions.length>=8)} onChange={()=>toggle(row.session_id,row.session_row_version,row.take_allowed)}><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>会话尾号 {(sessionCodes.get(row.session_id)??row.session_id)} · {row.conversation_principal_name??'尚未分配沟通人'}{fullNumbers.shown?<small className="full-number"> · 会话编号 {row.session_id}</small>:<span className="sr-only">，会话编号 {row.session_id}</span>}{!row.take_allowed?<small>当前不可接管</small>:null}</HCheckbox.Content></HCheckbox></li>)}</ul><SelectedSessions selected={value.sessions.map(row=>row.session_id)} page={related.data?.items??[]} seen={sessionsSeen.seen.current} codes={sessionCodes} fullShown={fullNumbers.shown} disabled={busy||!permitted} onCancel={id=>toggle(id,'',false)}/>{cursor?<HButton type="button" isDisabled={busy||(related.isPending||related.isError)} onClick={()=>setCursor(null)} tone="secondary">回到首批会话</HButton>:null}{related.data?.next_cursor?<HButton type="button" isDisabled={busy||(related.isPending||related.isError)} onClick={()=>setCursor(related.data.next_cursor)} tone="secondary">下一批关联会话</HButton>:null}</>:null}
  <CompletionFields transfer value={value} disabled={busy||!permitted} update={patch=>setValue(previous=>({...previous,...patch}))}/>
  {draft.enabled?<DraftStatus data-takeover-completion-draft-status role="status">{draft.message}</DraftStatus>:<p>输入仅保留在当前页面；离开前请完成提交或清空输入。</p>}<HButton type="button" data-action="takeover-and-complete" isDisabled={!canSubmit} onClick={submit} tone="secondary">接管并提交完工结果</HButton></>:draft.enabled?<DraftStatus data-takeover-completion-draft-status role="status">{draft.message}</DraftStatus>:null}
  {(state==='unknown'||settlementBlocked)&&(pending||opaqueId||draft.operationId)?<HButton type="button" data-action="check-takeover-completion" isDisabled={!principal.ticket_takeover_completion_draft_recovery_enabled||draft.restoring} onClick={check} tone="secondary">核对结果</HButton>:null}
  {draft.needsReload?<HButton type="button" data-action="reload-takeover-completion" onClick={()=>window.location.reload()} tone="secondary">重新读取接管与完工表单</HButton>:null}{!refreshBlocked&&!context.isError&&!targets.isError&&!related.isError&&!selectedScope.isError?<HButton type="button" data-action="refresh-takeover-completion" onClick={refresh} tone="ghost">重试</HButton>:null}{hasInput&&!busy?<HButton type="button" data-action="discard-takeover-completion" onClick={()=>{knownResult.current=null;if(draft.enabled)void draft.discard();else{clear();setState('idle');setMessage('');}}} tone="secondary">清空草稿内容</HButton>:null}{message?<ToastFeedback revision={messageRevision} source="ticket-takeover-completion" state={state} role={state==='unknown'||state==='conflict'||state==='denied'?'alert':'status'}>{message}</ToastFeedback>:null}
    {boardMode&&state==='conflict'&&pending?<BoardConflictIntent original={pending} onAdopt={current=>{return draft.knownFailure(pending.client_command_id).then(cleaned=>{if(!current())return;if(!cleaned){setMessage('草稿未能清空：为避免重复提交，暂时只能查看。点击重试。');return;}setPending(null);setState('idle');setMessage('已保留填写内容，请按当前事实明确新的操作。');refresh();}).catch(()=>{if(current())setMessage('草稿未能清空：为避免重复提交，暂时只能查看。点击重试。');});}}/>:null}
 </section>;
 const attention=Boolean(pending||opaqueId||draft.operationId||draft.needsReload);
 if(teamReception)return <DetailActionDialog ticketId={ticketId} principalId={principal.principal_id}
   commandReady={context.isSuccess&&targets.isSuccess} readError={context.isError||targets.isError}
   available={permitted} blocked={blocked} attention={attention} onOpenChange={onOpenChange}>{form}</DetailActionDialog>;
 return <StepWorkflow readState={context.isError||targets.isError?'unknown':context.isLoading||targets.isLoading?'pending':'ready'} action="takeover-complete" label="接管并完工" available={permitted} attention={Boolean(boardMode||hasInput||attention||related.isError||message)}>{form}</StepWorkflow>;
}
