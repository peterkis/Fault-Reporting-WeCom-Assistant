import {ReporterContactReview} from './ReporterContactReview';
import {DirectoryReportRefused} from '../../api/client';
import {ManualReportReceipt,type ContinueReport} from './ManualReportReceipt';
import {withSavedReporter} from './saved-reporter';
import {ReporterSelectionNotice} from './ReporterSelectionNotice';
import {useReporterSelection,type ReporterSelectionState} from './use-reporter-selection';
import {ManualEditorNotice} from './ManualEditorNotice';
import {ManualReportOperations} from './ManualReportOperations';
import {checkManualOperation,readManualReceipt,useManualFailureRelease} from './manual-receipt-checks';
import {DetailLoading} from '../../app/DetailLoading';
import {ErrorState} from '../../design/components/ErrorState/ErrorState';
import {EmptyState} from '../../design/components/EmptyState/EmptyState';
import {InlineAlert} from '../../design/components/InlineAlert/InlineAlert';
import {FormLayout as HForm,FormActions} from '../../design/components/FormLayout/FormLayout';
import {ClipboardPlus} from 'lucide-react';
import {PageHeader} from '../../design/components/PageHeader/PageHeader';
import {Toolbar} from '../../design/components/Toolbar/Toolbar';
import {Button} from '../../design/components/Button/Button';
import {Plus} from 'lucide-react';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {Button as HButton} from '../../design/components/Button/Button';
import {Checkbox as HCheckbox} from '@heroui/react';
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {useEffect,useRef,useState} from 'react';
import {useNavigate} from 'react-router';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,ConfirmedManualReportRejection,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal} from '../../api/client';
import type {ManualReportAdmissionCommand,ManualReportAdmissionResult} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {WorkbenchReporterCandidate,WorkbenchReporterCandidates} from '../../../../../contracts/workbench_reporter_candidates_contracts';
import {emptyManualReportInput,manualReportCommandFromInput,verifiedManualReportCommandFromInput,decodeManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {clearSessionAuthorization} from '../../app/authorization';
import {clearManualReportAuthority,manualReportCapabilitiesKey,useManualReportDraft} from './use-manual-report-draft';
import {moveManualDraft} from '../drafts/encrypted-drafts';
import {encodeManualSelfHandlingDraft,MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {useManualDraftSlot} from './ManualDraftSlots';
import {ManualSelfHandlingForm} from './ManualSelfHandlingForm';
import {useManualReportValidation} from './ManualReportValidation';
import {ManualReportFields} from './ManualReportFields';
import {markSelfWrite} from '../../design/motion/self-write';
import {Kbd,ShortcutTooltip} from '../../design/components/Kbd/Kbd';
import {ariaKeyshortcuts,shortcutKeys} from '../efficiency/shortcuts';
import './manual-report.css';
export function ManualReportEntry({principal,blocked}:{principal:Principal;blocked:boolean}){
  const navigate=useNavigate();
  const context=useQuery({queryKey:manualReportCapabilitiesKey(principal.principal_id),queryFn:({signal})=>api.manualReportCapabilities(signal),enabled:principal.manual_reports_enabled});
  if(!principal.manual_reports_enabled||context.isError||!context.data?.can_create)return null;
  const keys=shortcutKeys('new-report');
  return <ShortcutTooltip label="新报修" keys={keys} placement="bottom-end" enabled={!blocked}><Button tone="primary" className="manual-report-entry" data-action="new-report" aria-keyshortcuts={ariaKeyshortcuts('new-report')} isDisabled={blocked} onPress={()=>{if(!blocked)void navigate("/reports/new");}}><Plus aria-hidden="true"/>新报修<Kbd keys={keys} tone="dark" disabled={blocked} className="ds-button-shortcut"/></Button></ShortcutTooltip>;
}
type State='idle'|'submitting'|'checking'|'unknown'|'succeeded'|'denied';
export function ManualReportForm({principal,onBlockedChange}:{principal:Principal;onBlockedChange:(value:boolean)=>void}){
  const {slot,failed,change}=useManualDraftSlot(principal);
  const [attempt,setAttempt]=useState(0);
  const retryEditor=()=>{setSeed(null);setAttempt(n=>n+1);};
  const [seed,setSeed]=useState<{id:string;self:boolean;value:ManualReportInput;reporter?:ReporterSelectionState}|null>(null);
  useEffect(()=>{if(slot)setSeed(null);},[slot]);
  if(failed)return <ErrorState title="草稿暂时无法读取，原内容未覆盖" onRetry={()=>window.location.reload()}/>;
  if(!slot)return <DetailLoading inline label="正在读取本机草稿…"/>;
  const transfer=seed?.id===slot.id&&seed.self===slot.self?seed:null;
  const initial=transfer?.value??emptyManualReportInput();
  const next:ContinueReport=source=>{
    const id=crypto.randomUUID();
    setSeed({id,self:false,value:{...emptyManualReportInput(),source}});
    change({id,self:false});
  };
  const mode=(self:boolean,value:ManualReportInput,reporter:ReporterSelectionState|undefined)=>{
    setSeed(reporter?{id:slot.id,self,value,reporter}:null);change({id:slot.id,self});
  };
  return slot.self?<ManualSelfHandlingForm key={slot.id+':'+attempt} retryEditor={retryEditor} onNext={next} draftId={slot.id} principal={principal} initialValue={initial} initialReporter={transfer?.reporter} onOrdinary={(value,reporter)=>mode(false,value,reporter)} onBlockedChange={onBlockedChange}/>
    :<OrdinaryManualReportForm key={slot.id+':'+attempt} retryEditor={retryEditor} onNext={next} draftId={slot.id} principal={principal} initialValue={initial} initialReporter={transfer?.reporter} onSelf={(value,reporter)=>mode(true,value,reporter)} onBlockedChange={onBlockedChange}/>;
}
function OrdinaryManualReportForm({principal,retryEditor,draftId,initialValue,initialReporter,onNext,onSelf,onBlockedChange}:{onNext:ContinueReport;principal:Principal;retryEditor:()=>void;draftId:string;initialValue:ManualReportInput;initialReporter:ReporterSelectionState|undefined;onSelf:(value:ManualReportInput,reporter:ReporterSelectionState|undefined)=>void;onBlockedChange:(value:boolean)=>void}){
  const client=useQueryClient(),request=useRef<AbortController|null>(null),mounted=useRef(true),generation=useRef(0);
  const [value,setValue]=useState<ManualReportInput>(initialValue),[pending,setPending]=useState<ManualReportAdmissionCommand|null>(null),[state,setState]=useState<State>('idle'),[message,setMessage,messageRevision]=useFeedbackState(''),[result,setResult]=useState<ManualReportAdmissionResult|null>(null);
  const [selected,setSelected]=useState<WorkbenchReporterCandidate|null>(null),[manual,setManual]=useState(false),[selectionIntent,setSelectionIntent]=useState(Boolean(initialReporter?.pick)),[page,setPage]=useState<WorkbenchReporterCandidates|null>(null),[searchMessage,setSearchMessage]=useState(''),[searching,setSearching]=useState(false);
  const validation=useManualReportValidation(value,!selected);
  const candidateRequest=useRef<AbortController|null>(null);
  const context=useQuery<Awaited<ReturnType<typeof api.manualReportCapabilities>>>({refetchInterval:q=>q.state.data?.reporter_directory_contact_enabled?60_000:false,queryKey:manualReportCapabilitiesKey(principal.principal_id),queryFn:({signal})=>api.manualReportCapabilities(signal),enabled:principal.manual_reports_enabled});
  const suggestionsEnabled=context.data?.reporter_directory_suggestions_enabled===true;
  const reporter=useReporterSelection({principal,value,setValue,enabled:context.data?suggestionsEnabled:undefined,initial:initialReporter,
    local:context.data?.reporter_directory_contact_enabled===true,admission:context.data?.reporter_directory_admission_enabled===true,
    onIntent:setSelectionIntent,onUnauthorized:error=>deny(error)});
  const committed=validation.committed,[moving,setMoving]=useState(false);
  const draft=useManualReportDraft({principal,draftId,value:committed.value,reporter:reporter.state,pending,selectionIntent,onRestore:restored=>{setValue(restored.value);setSelectionIntent(restored.selectionIntent===true);setSelected(null);if(restored.reporter)reporter.restore(restored.reporter);else reporter.restoreTransfer(restored.value,Boolean(restored.pending));setPending(restored.pending);if(restored.pending){setState('unknown');setMessage('结果未知：原报修内容和操作标识已恢复，只能只读核对。');}},
    onOperation:()=>{setState('unknown');setMessage('结果未知：敏感内容不可恢复，只能只读核对原操作。');},
    onSensitiveClear:()=>{committed.reset();generation.current++;request.current?.abort();request.current=null;setValue(emptyManualReportInput());setSelected(null);reporter.reset();setSelectionIntent(false);setPage(null);candidateRequest.current?.abort();setPending(null);setState('idle');setMessage('');setResult(null);}});
  const {uncleared,release}=useManualFailureRelease(draft);
  const busy=state==='submitting'||state==='checking',unresolved=state==='unknown'||Boolean(pending)||Boolean(draft.operationId);
  const directoryReady=suggestionsEnabled&&context.data?.reporter_directory_admission_enabled===true;
  const selectionRequired=suggestionsEnabled?reporter.needsSelection||Boolean(reporter.state.verified&&!directoryReady):selectionIntent&&(!selected||!principal.reporter_candidates_enabled);
  const needsManual=!suggestionsEnabled&&(selectionIntent||Boolean(selected));
  const blocked=(busy||unresolved)&&(uncleared||!(draft.safeToLeave||(!pending&&draft.operationId&&draft.status==='saved')));
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;request.current?.abort();};},[]);
  useEffect(()=>{if(!blocked)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[blocked]);
  const deny=(error:ApiError)=>{generation.current++;request.current?.abort();request.current=null;setValue(emptyManualReportInput());setSelected(null);reporter.reset();setSelectionIntent(false);setPage(null);candidateRequest.current?.abort();setPending(null);setResult(null);setState('denied');setMessage('你已没有代录权限，输入已清空。');
    if(error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');else void clearManualReportAuthority(client,principal.principal_id,error);};
  async function retainCandidateRefusal(controller:AbortController,token:number,commandId?:string,confirmedFailure=false){
    const acquired=request.current===null;if(acquired)request.current=controller;
    try{
      const fresh=await context.refetch();
      if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
      if(fresh.error instanceof ApiError&&[401,403,404].includes(fresh.error.status)){deny(fresh.error);return;}
      if(commandId&&(!confirmedFailure||fresh.isError||!fresh.data?.can_create)){
        setState('unknown');setMessage('结果未知：报修可能已受理。原操作标识保持不变，请显式只读核对。');return;
      }
      if(commandId){
        try{if(!await release(commandId))throw new Error();}catch{if(mounted.current&&!controller.signal.aborted&&token===generation.current){setState('unknown');setMessage('选择的报修人不可用。请先点击「核对结果」。');}return;}
        if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
        setPending(null);
      }
      const notice=fresh.isError||!fresh.data?.can_create?'暂时无法确认代录权限，输入已保留。点击重试。':'成员选择未获准，当前代录权限仍有效；输入已保留，可明确改为手填。';
      setPage(null);setState('denied');setMessage(notice);setSearchMessage(notice);
    }finally{if(acquired&&request.current===controller)request.current=null;}
  }
  useEffect(()=>{if(context.error instanceof ApiError&&[401,403,404].includes(context.error.status))deny(context.error);},[context.error]);
  const refresh=()=>{void client.invalidateQueries({queryKey:['board',principal.principal_id]});};
  async function accepted(id:string,accepted:ManualReportAdmissionResult){
    markSelfWrite(principal.principal_id,{intakeId:accepted.intake_id});
    if(accepted.ticket)markSelfWrite(principal.principal_id,{kind:'ticket',id:accepted.ticket.id,intakeId:accepted.intake_id});
    if(accepted.review)markSelfWrite(principal.principal_id,{kind:'review',id:accepted.review.id,intakeId:accepted.intake_id});
    const cleaned=await draft.success(id);if(!mounted.current)return;setPending(null);setValue(emptyManualReportInput());setSelected(null);reporter.reset();setSelectionIntent(false);setPage(null);setResult(accepted);setState('succeeded');
    setMessage(cleaned?'':'草稿未能清空，请先核对上次操作。');refresh();
  }
  async function submit(){
    if(suggestionsEnabled&&selectionRequired){
      setSearchMessage('请选择报修人，或明确改为手填。');
      document.querySelector<HTMLInputElement>('[data-manual-reporter-name]')?.focus();
      return;
    }
    if(request.current||unresolved||selectionRequired||!draft.canSubmit||!context.data?.can_create||context.isError)return;
    if(!workbenchTransportWritable()){setState('denied');setMessage('网络未就绪：网络恢复前不会提交，你的输入已保留。');return;}
    let command:ManualReportAdmissionCommand;
    try{
      if(reporter.state.verified&&!directoryReady)return;
      const directory=reporter.directoryCommand();
      if(directory)command=directory;
      else{
        const id=crypto.randomUUID();
        command=selected&&principal.reporter_candidates_enabled
          ?verifiedManualReportCommandFromInput(value,id,{verification:'VERIFIED_SELECTION',candidate_ref:selected.candidate_ref,candidate_version:selected.candidate_version})
          :manualReportCommandFromInput(value,id);
      }
    }catch{setState('denied');setMessage('请完整填写报修人、联系方式和故障描述，并填写位置或选择位置暂不清楚。');return;}
    if(new TextEncoder().encode(JSON.stringify(command)).length>16384){setState('denied');setMessage('报修内容过长，请删减后再提交。');return;}
    const controller=new AbortController(),token=generation.current;let dispatched=false;request.current=controller;setPending(command);setState('submitting');setMessage('正在受理报修…');
    try{
      await draft.prepare(command);if(controller.signal.aborted||token!==generation.current)return;
      dispatched=true;const admitted=await api.submitManualReport(command,principal.csrf_token,controller.signal,reporter.hint());if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
      await accepted(command.client_command_id,admitted);
    }catch(error){
      if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
      if(command.schema_version===2&&error instanceof DirectoryReportRefused){
        const cleaned=await release(command.client_command_id);
        if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
        if(!cleaned){setState('unknown');setMessage('未能清理原操作，请先核对结果。');return;}
        setPending(null);setState('idle');setMessage('');
        reporter.reviewRefusal(error.change,command.reporter.selection_ref);
        return;
      }
      if(error instanceof ApiError&&command.reporter.verification==='VERIFIED_SELECTION'){
        if(error.status===401)deny(error);else await retainCandidateRefusal(controller,token,command.client_command_id,error instanceof ConfirmedManualReportRejection&&error.commandId===command.client_command_id);return;
      }
      if(error instanceof ApiError&&[401,403,404].includes(error.status)){deny(error);return;}
      if(error instanceof ApiError){const cleaned=await release(command.client_command_id);
        if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
        if(!cleaned){setState('unknown');setMessage('未能清理原操作，请先核对结果。');return;}
        setPending(null);setState('denied');setMessage('受理被拒绝，输入已保留：'+errorMessage(error));}
      else if(!dispatched){setPending(null);setState('denied');setMessage('草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。');}
      else{setState('unknown');setPending(command);setMessage(unknownCommandMessage(error,'结果未知：报修可能已受理。原内容和操作标识保持不变，请只读核对。'));}
    }finally{if(request.current===controller)request.current=null;}
  }
  async function check(){
    const id=pending?.client_command_id??draft.operationId;
    if(!id||draft.readOnly||request.current||state==='submitting')return;
    await checkManualOperation(principal.principal_id,id,()=>checkOne(id)).catch(()=>{
      if(mounted.current)setMessage('暂时无法核对，原操作仍保留。');
    });
  }
  async function checkOne(id:string){
    if(!mounted.current||request.current)return;
    const controller=new AbortController(),token=generation.current;request.current=controller;setState('checking');
    try{const receipt=await readManualReceipt(principal.principal_id,id,false,controller.signal);if(!mounted.current||controller.signal.aborted||token!==generation.current)return;
      if(receipt.state==='COMMITTED')await accepted(id,receipt.result);
      else if(receipt.state==='FAILED'){const cleaned=await release(id,!pending,{notifyLocal:false});if(!mounted.current)return;
        if(!cleaned){setState('unknown');setMessage('未能清理原操作，请先核对结果。');return;}
        setPending(null);setState('denied');setMessage('已核对原操作失败；请确认后再发起新的报修。');}
      else{setState('unknown');setMessage('结果仍未知：未找到终态不代表未受理；没有发送新的报修，请继续只读核对。');}
    }catch(error){if(!mounted.current||controller.signal.aborted||token!==generation.current)return;if(error instanceof ApiError&&[401,403,404].includes(error.status))deny(error);else{setState('unknown');setMessage('只读核对失败，原操作仍未知；没有发送新的报修。');}}
    finally{if(request.current===controller)request.current=null;}
  }
  async function switchToSelf(){
    if(draft.readOnly||moving||busy||unresolved||needsManual||(reporter.state.status==='reading'&&!reporter.localPick))return;
    setMoving(true);
    try{
      const target=await draft.flushForSwitch();
      if(!mounted.current)return;
      if(target?.record)await moveManualDraft(target,{...target.scope,purpose:MANUAL_SELF_HANDLING_PURPOSE},withSavedReporter(encodeManualSelfHandlingDraft({value,team:reporter.state.returnTeam??'',pending:null}),reporter.state,false));
      if(mounted.current)onSelf(target?.record?emptyManualReportInput():value,target?.record?undefined:reporter.state);
    }catch{setMoving(false);setMessage('草稿切换未完成，请保留当前输入。');}
  }
  const change=(next:ManualReportInput)=>{if(unresolved||busy)return;try{decodeManualReportInput(next);}catch{setState('denied');setMessage('这次修改包含控制字符或超过字段上限，原输入已保留。');return;}reporter.edit(next);setResult(null);setMessage('');setState('idle');};
  const controlsDisabled=draft.status==='loading'||draft.readOnly||moving||busy||unresolved||context.isError||!context.data?.can_create;
  const candidatesEnabled=!suggestionsEnabled&&principal.reporter_candidates_enabled===true&&!manual;
  const changeMode=()=>{
    candidateRequest.current?.abort();setSelectionIntent(false);setSelected(null);reporter.reset();
    setManual(!manual);setPage(null);setSearchMessage('');
    const initiator=document.activeElement;
    requestAnimationFrame(()=>{
      if(mounted.current&&(document.activeElement===initiator||document.activeElement===document.body)){
        document.querySelector<HTMLInputElement>('[data-manual-reporter-name]')?.focus();
      }
    });
  };
  async function searchCandidates(cursor:string|null){
    if(!candidatesEnabled||selected||controlsDisabled)return;
    const query=value.name.trim();if([...query].length<2)return;
    candidateRequest.current?.abort();const controller=new AbortController(),token=generation.current;candidateRequest.current=controller;setSearching(true);setPage(null);setSearchMessage('正在查找可选择成员…');
    try{const found=await api.reporterCandidates(query,cursor,controller.signal);if(!mounted.current||controller.signal.aborted||token!==generation.current)return;setPage(found);setSearchMessage(found.candidates.length?'请明确选择本次报修人。':'没有找到可选择成员，可以继续手填。');}
    catch(error){if(!mounted.current||controller.signal.aborted||token!==generation.current)return;if(error instanceof ApiError&&[401,403,404].includes(error.status)){if(error.status===401)deny(error);else await retainCandidateRefusal(controller,token);return;}setSearchMessage('成员目录暂不可用，原输入已保留，可以继续手填。');}
    finally{if(candidateRequest.current===controller){candidateRequest.current=null;setSearching(false);}}
  }
  useEffect(()=>{
    setPage(null);setSearchMessage('');setSearching(false);candidateRequest.current?.abort();
    if(!candidatesEnabled||selected||controlsDisabled||[...value.name.trim()].length<2)return;
    const timer=window.setTimeout(()=>{void searchCandidates(null);},250);
    return()=>{window.clearTimeout(timer);candidateRequest.current?.abort();};
  },[candidatesEnabled,selected,value.name,controlsDisabled,principal.principal_id]);
  return <section className="workspace ds-page manual-report-page" {...validation.sectionProps}><PageHeader title="新报修" icon={<ClipboardPlus/>} description="登记电话或现场报修，保存后继续复核或接单。" actions={<>{draft.enabled&&context.data?.can_create&&!context.isError?<ManualReportOperations
        principal={principal.principal_id} selfEnabled={principal.ticket_self_handling_enabled}
        id={draftId} self={false} draft={draft} check={check} hasBody={Boolean(pending)}
        blocked={moving||busy||!!result||blocked||(unresolved&&!draft.operationId)}/>:null}<Link to="/" data-action="return-workbench" aria-disabled={blocked} onClick={event=>{if(blocked)event.preventDefault();}}>返回工作台</Link></>}/>
    {draft.enabled?<ManualEditorNotice editor={draft.editor} retry={retryEditor}/>:null}
    <ToastFeedback revision={messageRevision} source="manual-report" state={state}>{message}</ToastFeedback>
    {result&&!unresolved?<ManualReportReceipt result={result} onNext={onNext}/>:null}
    {!principal.manual_reports_enabled?<EmptyState size="page" title="代录报修尚未开放" description="返回工作台继续处理。"/>:context.isPending?<DetailLoading inline label="正在加载代录可用操作…"/>:context.isError&&!context.data?<ErrorState title="代录操作没有读出来" onRetry={()=>{void context.refetch();}}/>:<HForm data-manual-report-form validationBehavior="aria" hidden={Boolean(result&&!unresolved)} onSubmit={event=>validation.onSubmit(event,()=>{void submit();})}>{context.isError&&context.data?<InlineAlert tone="danger">代录操作没有读出来，使用现有读取入口再试。填写内容仍会保留。</InlineAlert>:null}
      <Toolbar aria-label="报修方式" className="manual-report-mode">
        <p className="manual-report-operator">代录人：{principal.display_name}</p>
        {principal.ticket_self_handling_enabled?<HCheckbox data-action="choose-manual-self-handling" isSelected={false} isDisabled={controlsDisabled||needsManual||(reporter.state.status==='reading'&&!reporter.localPick)} onChange={()=>{void switchToSelf();}} className="manual-report-check"><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>由我处理{needsManual?'（先明确改为手填报修人）':''}</HCheckbox.Content></HCheckbox>:null}
      </Toolbar>
      {suggestionsEnabled?<ReporterSelectionNotice aged={context.data?.reporter_directory_phone_aged===true} reporter={reporter} admissionReady={directoryReady} disabled={controlsDisabled} restored={selectionIntent}/>:
      <div className="manual-report-audience">
        {selectionRequired&&!unresolved
          ?<p role="status">{principal.reporter_candidates_enabled?'已恢复先前选择成员的意图，请重新选择报修人，或明确改为手填。':'成员选择当前不可用，先前选择不能继续提交；请明确改为手填。'}</p>
          :searchMessage?<p role="status">{searchMessage}</p>
          :<p aria-live="polite">{selected?'已选择报修人，能否通知以通知结果为准。':'报修人身份未核实，需人工联系；本次不会自动通知。'}</p>}
        {(principal.reporter_candidates_enabled||selectionIntent)&&!unresolved?<HButton type="button" size="sm" tone="ghost"
          data-action={manual?'manual-reporter-directory':'manual-reporter-fallback'} isDisabled={controlsDisabled}
          onClick={changeMode}>{manual?'从通讯录选择':'改为手填'}</HButton>:null}
      </div>}
      {!draft.operationId||pending?<ManualReportFields value={value} change={change} validation={validation} disabled={controlsDisabled} draftStatus={draft.status}
        lookup={reporter.lookup}
        directory={{
          enabled:candidatesEnabled,page,selected,searching,
          onEdit:()=>{setSelected(null);setSearchMessage('');},
          onChoose:candidate=>{setSelectionIntent(true);setSelected(candidate);change({...value,name:candidate.display_name});setPage(null);setSearchMessage('');},
          onNext:()=>{void searchCandidates(page?.next_cursor??null);}
        }}/>:<p>原操作仍未知，敏感内容已清理；只能只读核对。</p>}
      {directoryReady&&reporter.review&&!unresolved?<ReporterContactReview review={reporter.review} value={value}
        disabled={controlsDisabled} onChange={reporter.setReview}/>:null}
      <FormActions className="manual-report-controls">
        {draft.enabled?<div className="manual-report-save-status"><DraftStatus data-manual-report-draft-status inlineText>{uncleared?'原操作未能清理，请先核对结果。':draft.message}</DraftStatus></div>:null}
        {unresolved?<HButton type="button" data-action="check-manual-report-receipt" isDisabled={draft.readOnly||busy} onClick={()=>{void check();}} tone="secondary">核对结果</HButton>:null}
        {context.isError||!context.data?.can_create||state==='denied'?<HButton type="button" isDisabled={busy} data-action="refresh-manual-report-authority" onClick={()=>{void context.refetch();}} tone="secondary">重新读取代录权限</HButton>:null}
        <HButton type="submit" aria-keyshortcuts="Control+Enter" data-action="submit-manual-report" isDisabled={controlsDisabled||selectionRequired||!draft.canSubmit} tone="primary">{reporter.review?'确认并受理':'保存并受理'}<Kbd keys={['Ctrl','Enter']} separator="+" tone="dark" className="ds-button-shortcut"/></HButton>
      </FormActions>
    </HForm>}
  </section>;
}
