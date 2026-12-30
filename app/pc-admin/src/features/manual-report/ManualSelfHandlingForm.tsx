import {ReporterContactReview} from './ReporterContactReview';
import {DirectoryReportRefused} from '../../api/client';
import {ManualReportReceipt,type ContinueReport} from './ManualReportReceipt';
import {withSavedReporter} from './saved-reporter';
import {ReporterSelectionNotice} from './ReporterSelectionNotice';
import {useReporterSelection,type ReporterSelectionState} from './use-reporter-selection';
import {manualReportCapabilitiesKey} from './use-manual-report-draft';
import {ManualEditorNotice} from './ManualEditorNotice';
import {ManualReportOperations} from './ManualReportOperations';
import {checkManualOperation,readManualReceipt,useManualFailureRelease} from './manual-receipt-checks';
import {DetailLoading} from '../../app/DetailLoading';
import {FormLayout as HForm,FormActions} from '../../design/components/FormLayout/FormLayout';
import {ClipboardPlus} from 'lucide-react';
import {PageHeader} from '../../design/components/PageHeader/PageHeader';
import {Toolbar} from '../../design/components/Toolbar/Toolbar';
import {WorkbenchLink as Link} from '../../app/WorkbenchLink';
import {Button as HButton} from '../../design/components/Button/Button';
import {Checkbox as HCheckbox,ListBox} from '@heroui/react';
import {WorkbenchSelect} from "../../app/WorkbenchSelect";
import {ToastFeedback,DraftStatus,useFeedbackState} from '../../app/ToastFeedback';
import {useEffect,useRef,useState} from 'react';

import {useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError,errorMessage,unknownCommandMessage,workbenchTransportWritable} from '../../api/client';
import type {Principal} from '../../api/client';
import {clearSessionAuthorization} from '../../app/authorization';
import {encodeManualReportDraft,emptyManualReportInput,decodeManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {decodeManualSelfHandlingCommand,manualSelfHandlingCommand,decodeManualSelfHandlingResult} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import type {ManualReportSelfHandlingCommand,ManualReportSelfHandlingResult} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {moveManualDraft} from '../drafts/encrypted-drafts';
import {ConfirmedManualSelfHandlingFailure,manualSelfHandlingApi} from './self-handling-client';
import {manualSelfHandlingContextKey,useManualSelfHandlingDraft} from './use-manual-self-handling-draft';
import {markSelfWrite} from '../../design/motion/self-write';
import {Kbd} from '../../design/components/Kbd/Kbd';
import {useManualReportValidation} from './ManualReportValidation';
import {ManualReportFields} from './ManualReportFields';
type State='idle'|'review'|'review-legacy'|'submitting'|'checking'|'unknown'|'succeeded'|'denied';
export function ManualSelfHandlingForm({principal,retryEditor,draftId,initialValue,initialReporter,onNext,onOrdinary,onBlockedChange}:{onNext:ContinueReport;principal:Principal;retryEditor:()=>void;draftId:string;initialValue:ManualReportInput;initialReporter:ReporterSelectionState|undefined;onOrdinary:(value:ManualReportInput,reporter:ReporterSelectionState|undefined)=>void;onBlockedChange:(blocked:boolean)=>void}){
  const client=useQueryClient(),[value,setValue]=useState(initialValue),[team,setTeam]=useState(''),[contextTeam,setContextTeam]=useState(''),[pending,setPending]=useState<ManualReportSelfHandlingCommand|null>(null),[state,setState]=useState<State>('idle'),[message,setMessage,messageRevision]=useFeedbackState(''),[result,setResult]=useState<ManualReportSelfHandlingResult|null>(null);
  const [teamChanged,setTeamChanged]=useState(false);
  const validation=useManualReportValidation(value,true,team);
  const request=useRef<AbortController|null>(null),epoch=useRef(0),mounted=useRef(true),allowed=principal.manual_reports_enabled&&principal.ticket_self_handling_enabled;
  const context=useQuery({queryKey:[...manualSelfHandlingContextKey(principal.principal_id),contextTeam],queryFn:({signal})=>manualSelfHandlingApi.context(signal,contextTeam||undefined),enabled:allowed});
  const capabilities=useQuery<Awaited<ReturnType<typeof api.manualReportCapabilities>>>({refetchInterval:q=>q.state.data?.reporter_directory_contact_enabled?60_000:false,queryKey:manualReportCapabilitiesKey(principal.principal_id),queryFn:({signal})=>api.manualReportCapabilities(signal),enabled:allowed});
  const suggestionsEnabled=capabilities.data?.reporter_directory_suggestions_enabled===true;
  const reporter=useReporterSelection({principal,value,setValue,enabled:capabilities.data?suggestionsEnabled:undefined,initial:initialReporter,
    local:capabilities.data?.reporter_directory_contact_enabled===true,admission:capabilities.data?.reporter_directory_admission_enabled===true,
    onUnauthorized:error=>{void refuse(error);}});
  const directoryReady=suggestionsEnabled&&capabilities.data?.reporter_directory_admission_enabled===true;
  const selectionRequired=reporter.needsSelection||Boolean(reporter.state.verified&&!directoryReady);
  const committed=validation.committed,[moving,setMoving]=useState(false);
  const draft=useManualSelfHandlingDraft({principal,draftId,value:committed.value,reporter:reporter.state,team,pending,onRestore:copy=>{if(copy.reporter)reporter.restore(copy.reporter);else reporter.restoreTransfer(copy.value,Boolean(copy.pending));setTeamChanged(copy.teamChanged===true);setValue(copy.value);setTeam(copy.team);setContextTeam(copy.team);setPending(copy.pending);if(copy.pending){setState('unknown');setMessage('结果未知：原输入、处理组和操作标识已恢复，请只读核对。');}},onOperation:()=>{setState('unknown');setMessage('原操作仍未知，敏感内容不可恢复；只能只读核对。');},onSensitiveClear:settled=>{setTeamChanged(false);committed.reset();if(!settled){epoch.current++;request.current?.abort();request.current=null;}reporter.reset();setValue(emptyManualReportInput());setTeam('');setContextTeam('');setPending(null);setResult(null);setState('idle');setMessage('');}});
  const {uncleared,release}=useManualFailureRelease(draft);
  const reviewRequired=state==='review'||state==='review-legacy';
  const busy=state==='submitting'||state==='checking',unresolved=Boolean(pending||draft.operationId)||state==='unknown',blocked=(busy||unresolved)&&(uncleared||!(draft.safeToLeave||(!pending&&draft.operationId&&draft.status==='saved')));
  useEffect(()=>{onBlockedChange(blocked);return()=>onBlockedChange(false);},[blocked,onBlockedChange]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epoch.current++;request.current?.abort();};},[]);
  useEffect(()=>{if(!blocked)return;const warn=(e:BeforeUnloadEvent)=>e.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[blocked]);
  async function refuse(error:ApiError){
    if(error.status===401){await clearSessionAuthorization(client,principal.principal_id,401,'revoked');return;}
    await draft.revoke();
  }
  useEffect(()=>{if(context.error instanceof ApiError&&[401,403,404].includes(context.error.status))void refuse(context.error);},[context.error]);
  async function accepted(id:string,result:ManualReportSelfHandlingResult,token:number){
    markSelfWrite(principal.principal_id,{kind:'ticket',id:result.ticket.id,intakeId:result.intake_id});
    const cleaned=await draft.success(id);if(!mounted.current||token!==epoch.current)return;setPending(null);reporter.reset();setValue(emptyManualReportInput());setTeam('');setResult(result);setState('succeeded');setMessage(cleaned?'':'草稿未能清空，请先核对上次操作。');void client.invalidateQueries({queryKey:['board',principal.principal_id]});
  }
  async function submit(){
    if(reviewRequired||selectionRequired||!capabilities.data?.can_create||capabilities.isError||request.current||unresolved||!draft.canSubmit||!context.data?.can_take_and_start||context.isError||!context.data.resolver_teams.some(t=>t.id===team))return;
    if(!workbenchTransportWritable()){setMessage('网络未就绪：网络恢复前不会提交，你的输入已保留。');return;}
    let command:ManualReportSelfHandlingCommand;
    try{
      const directory=reporter.directoryCommand();
      command=directory?decodeManualSelfHandlingCommand({...directory,resolver_team_id:team})
        :manualSelfHandlingCommand(value,crypto.randomUUID(),team);
    }catch{setMessage('请填写报修人、联系方式、故障描述及位置，并明确选择本人处理组。');return;}
    if(new TextEncoder().encode(JSON.stringify(command)).length>16384){setMessage('报修内容过长，请减少文字后再提交。');return;}
    const controller=new AbortController(),token=epoch.current;let dispatched=false;request.current=controller;setPending(command);setState('submitting');setMessage('正在受理并开始处理…');
    try{
      await draft.prepare(command);if(controller.signal.aborted||token!==epoch.current)return;dispatched=true;
      const result=await manualSelfHandlingApi.submit(command,principal.csrf_token,controller.signal,reporter.hint());if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;await accepted(command.client_command_id,result,token);
    }catch(error){
      if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;
      if(command.schema_version===2&&error instanceof DirectoryReportRefused){
        const cleaned=await release(command.client_command_id);
        if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;
        if(!cleaned){setState('unknown');setMessage('未能清理原操作，请先核对结果。');return;}
        setPending(null);setState('idle');setMessage('');
        reporter.reviewRefusal(error.change,command.reporter.selection_ref);
        return;
      }
      if(error instanceof ConfirmedManualSelfHandlingFailure){
        const released=await release(command.client_command_id).catch(()=>false);
        if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;
        if(!released){setState('unknown');setMessage('失败结果尚未确认。请先核对上次操作。');return;}
        setPending(null);
        if(error.code==='P2_016_SELF_HANDLING_STATE_CONFLICT'||error.code==='P2_016_SELF_HANDLING_REVIEW_REQUIRED'){
          setState(command.schema_version===2?'review':'review-legacy');
          setMessage('此报修需要先复核。本次未受理，填写内容已保留。');
        }else{
          setState('denied');setMessage('本次未受理，填写内容已保留。'+errorMessage(error));
        }
      }
      else if(error instanceof ApiError&&[401,403,404].includes(error.status))await refuse(error);
      else if(!dispatched){setPending(null);setState('denied');setMessage('草稿未能保存：本次没有提交，你的输入还在。检查浏览器存储后重试。');}
      else{setState('unknown');setMessage(unknownCommandMessage(error,'结果未知：报修可能已受理并开始。填写内容已保留。请先核对上次操作，避免重复提交。'));}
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
    const controller=new AbortController(),token=epoch.current;request.current=controller;setState('checking');
    try{const receipt=await readManualReceipt(principal.principal_id,id,true,controller.signal);if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;
      if(receipt.state==='COMMITTED')await accepted(id,decodeManualSelfHandlingResult(receipt.result,id),token);
      else if(receipt.state==='FAILED'){const cleaned=await release(id,!pending,{notifyLocal:false});if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;
        if(!cleaned){setState('unknown');setMessage('未能清理原操作，请先核对结果。');return;}
        setPending(null);
        if(receipt.error.code==='P2_016_SELF_HANDLING_REVIEW_REQUIRED'&&pending){
          setState('review');setMessage('此报修需要先复核。本次未受理，填写内容已保留。');
        }else{setState('denied');setMessage('已核对原操作失败，原输入保留；可明确新的操作。');}}
      else{setState('unknown');setMessage('结果仍未知，未找到终态不证明未提交；没有发送新的操作。');}
    }catch(error){if(!mounted.current||controller.signal.aborted||token!==epoch.current)return;if(error instanceof ApiError&&[401,403,404].includes(error.status))await refuse(error);else{setState('unknown');setMessage('只读核对失败，原操作保持未定；没有发送新操作。');}}
    finally{if(request.current===controller)request.current=null;}
  }
  const disabled=draft.readOnly||moving||busy||unresolved||!allowed||capabilities.isError||!capabilities.data?.can_create||context.isError||!context.data?.can_take_and_start||draft.restoring;
  const change=(next:ManualReportInput)=>{if(disabled)return;try{decodeManualReportInput(next);}catch{setMessage('这次修改包含控制字符或超过字段上限，原输入保留。');return;}reporter.edit(next);setMessage('');setResult(null);setState('idle');};
  async function ordinary(){
    if(draft.readOnly||moving||busy||unresolved||(reporter.state.status==='reading'&&!reporter.localPick))return;
    setMoving(true);
    try{
      const target=await draft.flushForSwitch();
      if(!mounted.current)return;
      if(target?.record)await moveManualDraft(target,{...target.scope,purpose:'manual-report'},withSavedReporter(encodeManualReportDraft(value,null,Boolean(reporter.state.pick)),{...reporter.state,returnTeam:team},false));
      if(mounted.current)onOrdinary(target?.record?emptyManualReportInput():value,target?.record?undefined:reporter.state);
    }catch{setMoving(false);setMessage('草稿切换未完成，请保留当前输入。');}
  }
  return <section className="workspace ds-page manual-report-page" {...validation.sectionProps}><PageHeader title="新报修" icon={<ClipboardPlus/>} description="电话或现场代录，受理后由本人立即处理。" actions={<>{draft.enabled&&context.data?.can_take_and_start&&!context.isError?<ManualReportOperations
        principal={principal.principal_id} selfEnabled={principal.ticket_self_handling_enabled}
        id={draftId} self={true} draft={draft} check={check} hasBody={Boolean(pending)}
        blocked={moving||busy||!!result||blocked||draft.restoring||(unresolved&&!draft.operationId)}/>:null}<Link to="/" data-action="return-workbench" aria-disabled={blocked} onClick={e=>{if(blocked)e.preventDefault();}}>返回工作台</Link></>}/>
    <HForm hidden={Boolean(result&&!unresolved)} data-manual-report-form validationBehavior="aria" onSubmit={event=>validation.onSubmit(event,()=>{void submit();})}>
      {draft.enabled?<ManualEditorNotice editor={draft.editor} retry={retryEditor}/>:null}
      <Toolbar aria-label="报修方式" className="manual-report-mode">
        <p className="manual-report-operator">代录人：{principal.display_name}</p>
        <HCheckbox data-action="choose-manual-self-handling" isSelected isDisabled={draft.readOnly||busy||unresolved||(reporter.state.status==='reading'&&!reporter.localPick)} onChange={()=>{void ordinary();}} className="manual-report-check"><HCheckbox.Content><HCheckbox.Control><HCheckbox.Indicator/></HCheckbox.Control>由我处理</HCheckbox.Content></HCheckbox>
      </Toolbar>
      {capabilities.isError?<div role="alert">暂时无法核对代录权限，输入已保留。
        <HButton type="button" tone="secondary" isDisabled={busy} onPress={()=>{void capabilities.refetch();}}>重新读取代录权限</HButton>
      </div>:null}
      {suggestionsEnabled?<ReporterSelectionNotice aged={capabilities.data?.reporter_directory_phone_aged===true} reporter={reporter} admissionReady={directoryReady} disabled={disabled}/>:
        <p className="manual-report-audience">报修人身份未核实，需人工联系；本次不会自动通知。</p>}
      {teamChanged?<div role="status" data-original-team-unavailable>原处理组已不可用，请重新选择本人处理组。</div>:null}
      {context.isPending&&allowed?<DetailLoading inline label="正在加载本人处理组…"/>:null}{!allowed?<p role="alert">本人立即处理当前尚未开放。</p>:context.isError?<><p role="alert">{errorMessage(context.error)}；{draft.safeToLeave?'草稿已保存在这台电脑，可重新打开页面后再试。':'当前输入可能还没保存，请先保留此页面，点击「重新读取」再试。'}</p><HButton type="button" data-action="refresh-self-handling-context" isDisabled={busy} onClick={()=>{void context.refetch();}} tone="secondary">重新读取</HButton></>:null}{!draft.operationId||pending?<ManualReportFields lookup={reporter.lookup} value={value} change={change} validation={validation} disabled={disabled} draftStatus={draft.status}
        team={<WorkbenchSelect data-manual-team="true" label="本人处理组" aria-label="本人处理组" {...(validation.error('team')?{isInvalid:true,'aria-describedby':'manual-error-team'}:{})} isRequired value={team} onChange={e=>{setTeamChanged(false);reporter.setReview(null);setTeam(e);}} isDisabled={(disabled)}><ListBox.Item id="" textValue={"请选择本人当前处理组"}>请选择本人当前处理组<ListBox.ItemIndicator/></ListBox.Item>{context.data?.resolver_teams.map(t=><ListBox.Item key={t.id} id={t.id} textValue={String(t.name)}>{t.name}<ListBox.ItemIndicator/></ListBox.Item>)}</WorkbenchSelect>}/>:<p>原操作仍未知，敏感内容已清理；只能只读核对。</p>}
      {directoryReady&&reporter.review&&!unresolved?<ReporterContactReview review={reporter.review} value={value}
        disabled={disabled} onChange={reporter.setReview}/>:null}
      <FormActions className="manual-report-controls">
        {draft.enabled?<div className="manual-report-save-status"><DraftStatus data-manual-report-draft-status inlineText>{uncleared?'原操作未能清理，请先核对结果。':draft.message}</DraftStatus></div>:null}
        {unresolved?<HButton type="button" data-action="check-manual-report-receipt" isDisabled={draft.readOnly||busy} onClick={()=>{void check();}} tone="secondary">核对结果</HButton>:null}
        {!draft.readOnly&&!draft.restoring&&!draft.canSubmit&&!unresolved&&!busy?<HButton type="button" onClick={()=>window.location.reload()} tone="secondary">重新读取页面</HButton>:null}
        {reviewRequired?<div className="manual-review-transfer">
          <span role="status">{message}</span>
          <HButton type="button" data-action="manual-report-review-fallback" isDisabled={disabled} onPress={()=>{void ordinary();}} tone="primary">保留内容，改为普通办理</HButton>
        </div>:<HButton type="submit" aria-keyshortcuts="Control+Enter" data-action="submit-manual-self-handling" isDisabled={disabled||selectionRequired||!draft.canSubmit} tone="primary">{reporter.review?'确认并由我开始处理':'受理并由我开始处理'}<Kbd keys={['Ctrl','Enter']} separator="+" tone="dark" className="ds-button-shortcut"/></HButton>}
      </FormActions>
    </HForm>
    <ToastFeedback enabled={state!=='review'} revision={messageRevision} source="manual-report" state={state==='review-legacy'?'denied':state}>{message}</ToastFeedback>
    {result&&!unresolved?<ManualReportReceipt result={result} self onNext={onNext}/>:null}
  </section>;
}
