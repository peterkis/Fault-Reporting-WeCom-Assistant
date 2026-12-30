import type {ReporterSelectionState} from './use-reporter-selection';
import {authorizeDraftReporter,decodeSavedDraft,withSavedReporter} from './saved-reporter';
import {useEffect,useRef,useMemo} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {api,ApiError} from '../../api/client';
import type {Principal} from '../../api/client';
import type {ManualReportAdmissionCommand} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {emptyManualReportInput,hasManualReportInput,encodeManualReportDraft,decodeManualReportDraft} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {useAuthorizedDraft} from '../drafts/use-note-draft';
import {DraftError,purgeDrafts} from '../drafts/encrypted-drafts';
import {clearSessionAuthorization} from '../../app/authorization';
import type {QueryClient} from '@tanstack/react-query';
export const manualReportCapabilitiesKey=(principal:string)=>['manual-report-capabilities',principal] as const;
// A mode switch replaces the encrypted row itself; never save back the previous mode.
export const leftManualReport=(id:string)=>new URLSearchParams(window.location.search).get('draft')!==id||!/\/reports\/new\/?$/iu.test(window.location.pathname);
export async function clearManualReportAuthority(client:QueryClient,principal:string,error:ApiError){
  const key=manualReportCapabilitiesKey(principal);await client.cancelQueries({queryKey:key},{revert:false});
  for(const query of client.getQueryCache().findAll({queryKey:key}))query.setState({data:undefined,dataUpdatedAt:0,error,status:'error',fetchStatus:'idle'});
  for(const mutation of client.getMutationCache().findAll({predicate:mutation=>mutation.options.mutationKey?.[0]==='manual-report-command'&&mutation.options.mutationKey?.[1]===principal}))client.getMutationCache().remove(mutation);
  // Purge every manual slot without clearing unrelated employee drafts or opaque IDs.
  await Promise.all(['manual-report','manual-report-self-handling'].map(purpose=>
    purgeDrafts({principal,kind:'intake',purpose,reason:'revoked'},{preserveOperations:true}).catch(()=>{})));
}
export function useManualReportAuthority(principal:Principal|undefined){
  const client=useQueryClient(),context=useQuery({queryKey:manualReportCapabilitiesKey(principal?.principal_id??''),queryFn:({signal})=>api.manualReportCapabilities(signal),enabled:principal?.manual_reports_enabled??false});
  useEffect(()=>{
    if(!principal||!(context.error instanceof ApiError))return;
    if(context.error.status===401)void clearSessionAuthorization(client,principal.principal_id,401,'revoked');
    else if([403,404].includes(context.error.status))void clearManualReportAuthority(client,principal.principal_id,context.error);
  },[client,principal?.principal_id,context.error]);
}
export function useManualReportDraft({principal,draftId,value,reporter,pending,selectionIntent,onRestore,onOperation,onSensitiveClear}:{principal:Principal;draftId:string;reporter:ReporterSelectionState;value:ManualReportInput;pending:ManualReportAdmissionCommand|null;selectionIntent:boolean;onRestore:(restored:{value:ManualReportInput;pending:ManualReportAdmissionCommand|null;selectionIntent?:true;reporter?:ReporterSelectionState})=>void;onOperation:(id:string)=>void;onSensitiveClear:()=>void}){
  const client=useQueryClient(),stage=useRef<'session'|'create'>('session');
  const input=useMemo(()=>({input:value,selectionIntent,reporter}),[value,selectionIntent,reporter]);
  return useAuthorizedDraft<{input:ManualReportInput;selectionIntent:boolean;reporter?:ReporterSelectionState|undefined},ManualReportAdmissionCommand>({scope:{principal:principal.principal_id,kind:'intake',id:draftId,purpose:'manual-report'},enabled:principal.manual_report_draft_recovery_enabled,removeWhenBlank:true,saveOnUnmount:()=>leftManualReport(draftId),
    value:input,pending,emptyValue:{input:emptyManualReportInput(),selectionIntent:false},hasInput:v=>v.selectionIntent||Boolean(v.reporter?.returnTeam)||hasManualReportInput(v.input),serialise:v=>withSavedReporter(encodeManualReportDraft(v.value.input,v.pending,v.value.selectionIntent),v.value.reporter,Boolean(v.pending)),
    beforeRestore:async(copy,signal)=>({value:{...copy.value,...await authorizeDraftReporter(copy.value.input,copy.value.reporter,principal.csrf_token,signal)},pending:null}),
    decode:text=>{try{const restored=decodeSavedDraft(text,decodeManualReportDraft);return {value:{input:restored.value,selectionIntent:restored.selectionIntent===true,reporter:restored.reporter},pending:restored.pending};}catch{throw new DraftError('DRAFT_CORRUPT');}},commandId:command=>command.client_command_id,
    authorize:async signal=>{
      stage.current='session';const fresh=await api.bootstrap(signal);
      if(fresh.principal_id!==principal.principal_id)throw new DraftError('DRAFT_IDENTITY_CHANGED');
      client.setQueryData(['session'],fresh);
      if(!fresh.manual_report_draft_recovery_enabled&&fresh.manual_reports_enabled)throw new DraftError('DRAFT_DISABLED');
      if(!fresh.manual_reports_enabled){await clearManualReportAuthority(client,principal.principal_id,new ApiError(403,'MANUAL_REPORT_DISABLED'));return false;}
      stage.current='create';const capabilities=await api.manualReportCapabilities(signal);client.setQueryData(manualReportCapabilitiesKey(principal.principal_id),capabilities);
      if(!capabilities.draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');
      return capabilities.can_create;
    },onAuthorityFailure:error=>{
      if(error instanceof ApiError&&(error.status===401||error.status===403&&stage.current==='session'))void clearSessionAuthorization(client,principal.principal_id,error.status as 401|403,'revoked');
      else if(error instanceof ApiError&&[403,404].includes(error.status))void clearManualReportAuthority(client,principal.principal_id,error);
      else if(error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED')void clearSessionAuthorization(client,principal.principal_id,undefined,'revoked','当前账号已变化，请重新读取授权；原输入已停止恢复。');
    },onRestore:restored=>onRestore({value:restored.value.input,pending:restored.pending,...(restored.value.reporter?{reporter:restored.value.reporter}:{}),...(restored.value.selectionIntent?{selectionIntent:true as const}:{})}),onOperation,onSensitiveClear});
}
