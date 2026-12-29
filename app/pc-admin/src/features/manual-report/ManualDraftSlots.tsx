import {useEffect,useRef,useState} from 'react';
import {ListBox} from '@heroui/react';
import {WorkbenchSelect} from '../../app/WorkbenchSelect';
import {useQueryClient} from '@tanstack/react-query';
import {useSearchParams} from 'react-router';
import {api,ApiError} from '../../api/client';
import type {Principal} from '../../api/client';
import {Button} from '../../design/components/Button/Button';
import {clearSessionAuthorization} from '../../app/authorization';
import {decodeManualReportDraft,MANUAL_REPORT_DRAFT_ID} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {decodeManualSelfHandlingDraft,MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {manualSelfHandlingApi} from './self-handling-client';
import {clearManualReportAuthority} from './use-manual-report-draft';
import {departingManualDraft} from '../drafts/use-note-draft';
import {DraftError,isManualDraftId,listManualDrafts,listManualOperations,moveManualDraft,openDraft,purgeDrafts} from '../drafts/encrypted-drafts';
import type {DraftHandle,DraftScope} from '../drafts/encrypted-drafts';

const ordinary='manual-report',selfPurpose=MANUAL_SELF_HANDLING_PURPOSE;
type Slot={id:string;self:boolean};
const route=(slot:Slot)=>({draft:slot.id,...(slot.self?{handling:'self'}:{})});
const slot=(s:DraftScope):Slot=>({id:s.id,self:s.purpose===selfPurpose});

// A preedit may be searchable, but is not an edit until the IME commits it.
export function useCommittedManualInput(value:ManualReportInput){
  const [before,setBefore]=useState<ManualReportInput|null>(null);
  return {value:before??value,events:{
    onCompositionStartCapture:()=>setBefore(value),
    onCompositionEndCapture:()=>setBefore(null),
  },reset:()=>setBefore(null)};
}

// Legacy ordinary and self-handled drafts can have the same reserved ID. Read
// only the chosen purpose, and leave any immutable pending command in place.
async function resolveSlot(principal:Principal,id:string|null,self:boolean,signal:AbortSignal):Promise<Slot>{
  const owner=principal.principal_id;
  if(!principal.manual_report_draft_recovery_enabled)return {id:MANUAL_REPORT_DRAFT_ID,self};
  if(id&&id!==MANUAL_REPORT_DRAFT_ID&&isManualDraftId(id))return {id,self};
  const accepts=(s:DraftScope)=>id?s.id===id&&s.purpose===(self?selfPurpose:ordinary):!self||s.purpose===selfPurpose;
  const leaving=departingManualDraft(owner);
  if(leaving&&accepts(leaving))return slot(leaving);
  const selected=(await listManualDrafts(owner)).find(accepts);
  if(!selected){
    const operation=(await listManualOperations(owner)).find(accepts);
    return operation?slot(operation):{id:crypto.randomUUID(),self};
  }
  if(selected.id!==MANUAL_REPORT_DRAFT_ID)return slot(selected);
  const fresh=await api.bootstrap(signal);
  if(fresh.principal_id!==owner)throw new DraftError('DRAFT_IDENTITY_CHANGED');
  if(!fresh.manual_reports_enabled)throw new ApiError(403,'MANUAL_REPORT_DISABLED');
  if(!fresh.manual_report_draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');
  const caps=await api.manualReportCapabilities(signal);
  if(!caps.can_create||!caps.draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');
  const original=await openDraft(selected,{preserveOnCorrupt:true});
  if(original.handle.operation)return slot(selected);
  if(!original.text)throw new DraftError('DRAFT_CHANGED');
  if(selected.purpose===selfPurpose){
    const copy=decodeManualSelfHandlingDraft(original.text);
    if(copy.pending)throw new DraftError('DRAFT_CHANGED');
    try{
      if(!fresh.ticket_self_handling_enabled)throw new ApiError(403,'SELF_DISABLED');
      const context=await manualSelfHandlingApi.context(signal,copy.team||undefined);
      if(!context.draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');
      if(!context.can_take_and_start||copy.team&&!context.resolver_teams.some(t=>t.id===copy.team))throw new ApiError(403,'TEAM_DISABLED');
    }catch(error){
      if(error instanceof ApiError&&[403,404].includes(error.status)){
        await purgeDrafts({...selected,reason:'revoked'},{preserveOperations:true});
        return {id:crypto.randomUUID(),self:false};
      }
      throw error;
    }
  }else if(decodeManualReportDraft(original.text).pending)throw new DraftError('DRAFT_CHANGED');
  const target={...selected,id:crypto.randomUUID()};
  await moveManualDraft(original.handle,target,original.text,signal);
  return slot(target);
}

export function useManualDraftSlot(principal:Principal){
  const client=useQueryClient(),[params,setParams]=useSearchParams();
  const id=params.get('draft'),self=params.get('handling')==='self';
  const key=JSON.stringify([principal.principal_id,principal.manual_report_draft_recovery_enabled,id,self]);
  const [current,setCurrent]=useState<{key:string;slot:Slot}|null>(null);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    const controller=new AbortController(),signal=controller.signal;
    void resolveSlot(principal,id,self,signal).then(next=>{
      if(signal.aborted)return;
      if(id===MANUAL_REPORT_DRAFT_ID&&next.id!==id){
        setParams(route(next),{replace:true});
        return;
      }
      setCurrent({key,slot:next});setFailure('');
    }).catch((error:unknown)=>{
      if(signal.aborted)return;
      if(error instanceof ApiError&&error.status===401||error instanceof DraftError&&error.message==='DRAFT_IDENTITY_CHANGED'){
        void clearSessionAuthorization(client,principal.principal_id,401,'revoked');return;
      }
      if(error instanceof ApiError&&[403,404].includes(error.status))void clearManualReportAuthority(client,principal.principal_id,error);
      setFailure(key);
    });
    return()=>controller.abort();
  },[client,key]);
  return {slot:current?.key===key?current.slot:null,failed:failure===key,
    change:(next:Slot)=>setParams(route(next),{replace:true})};
}

type Editor={enabled:boolean;status:string;flushForSwitch:()=>Promise<DraftHandle|null>};
export function ManualDraftSwitch({owner,draftId,draft,blocked}:{owner:string;draftId:string;draft:Editor;blocked:boolean}){
  const [,setParams]=useSearchParams(),active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const [rows,setRows]=useState<DraftScope[]>([]),[error,setError]=useState('');
  useEffect(()=>{
    if(!draft.enabled)return;
    let reading=true;
    void listManualDrafts(owner).then(next=>{if(reading){setRows(next);setError('');}}).catch(()=>{if(reading)setError('草稿暂时无法读取');});
    return()=>{reading=false;};
  },[owner,draftId,draft.enabled,draft.status]);
  if(!draft.enabled||blocked)return null;
  const open=async(next?:DraftScope)=>{
    try{
      await draft.flushForSwitch();
      if(!next&&(await listManualDrafts(owner)).length>=5){setError('已满五份，请先处理已有草稿');return;}
      if(!active.current)return;
      setParams(route(next?slot(next):{id:crypto.randomUUID(),self:false}),{replace:true});
    }catch{setError('当前输入未保存，请先保留本页');}
  };
  const other=rows.filter(row=>row.id!==draftId);
  return <>
    {error?<span role="status">{error}</span>:null}
    {other.length>0?<WorkbenchSelect label={<span className="sr-only">切换草稿</span>} aria-label="切换草稿" placeholder="切换草稿" value="" onChange={key=>{
      const row=other.find(item=>item.purpose+item.id===key);if(row)void open(row);
    }}>
      {other.map((row,i)=><ListBox.Item key={row.purpose+row.id} id={row.purpose+row.id} textValue={'草稿 '+(i+1)}>
        草稿 {i+1} · {row.purpose===selfPurpose?'由我处理':'普通代录'}
      </ListBox.Item>)}
    </WorkbenchSelect>:null}
    <Button type="button" data-action="new-manual-draft" tone="ghost" isDisabled={draft.status==='loading'} onPress={()=>{void open();}}>另开一条</Button>
  </>;
}
