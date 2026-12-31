import {useEffect,useState} from 'react';
import {useSearchParams} from 'react-router';
import type {Principal} from '../../api/client';
import {MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {departingManualDraft} from '../drafts/use-note-draft';
import {isManualDraftId,listManualDrafts,listManualOperations} from '../drafts/encrypted-drafts';
import type {DraftScope} from '../drafts/encrypted-drafts';

const selfPurpose=MANUAL_SELF_HANDLING_PURPOSE;
type Slot={id:string;self:boolean};
const route=(slot:Slot)=>({draft:slot.id,...(slot.self?{handling:'self'}:{})});
const slot=(s:DraftScope):Slot=>({id:s.id,self:s.purpose===selfPurpose});

async function resolveSlot(principal:Principal,id:string|null,self:boolean):Promise<Slot>{
  if(id&&isManualDraftId(id))return {id,self};
  if(!principal.manual_report_draft_recovery_enabled||id)return {id:crypto.randomUUID(),self};
  const owner=principal.principal_id;
  const accepts=(s:DraftScope)=>!self||s.purpose===selfPurpose;
  const leaving=departingManualDraft(owner);
  if(leaving&&accepts(leaving))return slot(leaving);
  const selected=(await listManualDrafts(owner)).find(accepts)??(await listManualOperations(owner)).find(accepts);
  return selected?slot(selected):{id:crypto.randomUUID(),self};
}

export function useManualDraftSlot(principal:Principal){
  const [params,setParams]=useSearchParams();
  const id=params.get('draft'),self=params.get('handling')==='self';
  const key=JSON.stringify([principal.principal_id,principal.manual_report_draft_recovery_enabled,id,self]);
  const [current,setCurrent]=useState<{key:string;slot:Slot}|null>(null);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    let active=true;
    void resolveSlot(principal,id,self).then(next=>{
      if(active){setCurrent({key,slot:next});setFailure('');}
    }).catch(()=>{if(active)setFailure(key);});
    return()=>{active=false;};
  },[key]);
  return {slot:current?.key===key?current.slot:null,failed:failure===key,
    change:(next:Slot)=>setParams(route(next),{replace:true})};
}
