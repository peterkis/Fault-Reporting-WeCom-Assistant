import {useLayoutEffect,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import type {ReporterDirectoryDetails} from '../../../../../contracts/workbench_reporter_candidates_contracts';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {ApiError,type Principal} from '../../api/client';
import type {ReporterPick} from './reporter-suggestions';
import {readReporterSelection} from './reporter-selection-client';
import type {ReporterLookup} from './ReporterComboBox';

export interface ReporterSelectionState {
  manual:boolean;
  pick:ReporterPick|null;
  verified:Extract<ReporterDirectoryDetails,{state:'VERIFIED'}>|null;
  contactEdited:boolean;
  departmentEdited:boolean;
  // A fallback keeps usable fields while editing the same person only.
  carriedFromSelection?:boolean;
  // Hand entry can retain values originating from the same selected person.
  // Retain their access reference separately, never as a submitted identity.
  carriedProof?:NonNullable<ReporterSelectionState['verified']>;
  returnTeam?:string;
  recovered?:boolean;
  status:'idle'|'reading'|'verified'|'failed'|'unbound';
}
const empty=():ReporterSelectionState=>({manual:false,pick:null,verified:null,contactEdited:false,departmentEdited:false,status:'idle'});
interface Options {
  principal:Principal;
  value:ManualReportInput;
  setValue:Dispatch<SetStateAction<ManualReportInput>>;
  initial:ReporterSelectionState|undefined;
  enabled:boolean|undefined;
  onIntent?:(value:boolean)=>void;
  onUnauthorized:(error:ApiError)=>void;
}

function nameField(){
  return document.querySelector<HTMLInputElement>('form[data-manual-report-form]:not([hidden]) [data-manual-reporter-name]');
}
function focusName(){
  const initiator=document.activeElement;
  requestAnimationFrame(()=>{
    if(document.activeElement===initiator||document.activeElement===document.body){
      const input=nameField();input?.focus();input?.select();
    }
  });
}

// Only the current explicit selection may patch a still-mounted form. Neither
// the displayed name nor the typed callback number proves the member identity.
export function useReporterSelection({principal,value,setValue,initial,enabled,onIntent,onUnauthorized}:Options){
  const [state,setState]=useState<ReporterSelectionState>(initial??empty);
  const pending=useRef<AbortController|null>(null);
  const latest=useRef(state);
  const focus=useRef(false);
  const context=useRef(value);
  useLayoutEffect(()=>{context.current=value;},[value]);

  function cancel(){
    pending.current?.abort();
    pending.current=null;
    focus.current=false;
  }
  function update(next:ReporterSelectionState){
    if(latest.current.returnTeam&&next.returnTeam===undefined)next={...next,returnTeam:latest.current.returnTeam};
    latest.current=next;
    setState(next);
  }
  function restore(next:ReporterSelectionState){
    cancel();
    update(next.status==='reading'?{...next,status:'failed',verified:null}:next);
  }
  // Transfer only between the two mounted modes of the very same slot.
  // A different draft, an unknown command or edited input gets no inherited identity.
  const transfer=useRef(initial?{initial,value}:null);
  function reset(){transfer.current=null;latest.current=empty();restore(latest.current);}
  function restoreTransfer(input:ManualReportInput,pendingCommand:boolean){
    const copy=transfer.current;
    transfer.current=null;
    if(!copy||pendingCommand||enabled===false||!(Object.keys(copy.value) as (keyof ManualReportInput)[]).every(key=>copy.value[key]===input[key]))reset();
    else restore(copy.initial);
  }
  useLayoutEffect(()=>cancel,[principal.principal_id,principal.csrf_token,enabled]);
  useLayoutEffect(()=>{
    if(enabled===false&&latest.current.pick)restore({...empty(),status:'failed'});
  },[enabled]);

  function edit(next:ManualReportInput){
    const current=latest.current;
    focus.current=false;
    if(next.name!==value.name&&(current.pick||current.carriedFromSelection)){
      restore({...empty(),manual:current.manual});
      onIntent?.(false);
      setValue({...next,contact:'',department:''});
      return;
    }
    if(next.contact!==value.contact||next.department!==value.department){
      update({...current,contactEdited:current.contactEdited||next.contact!==value.contact,
        departmentEdited:current.departmentEdited||next.department!==value.department});
    }
    setValue(next);
  }
  function changeMode(){
    const previous=latest.current;
    const proof=previous.verified??previous.carriedProof;
    restore({...empty(),manual:!previous.manual,contactEdited:proof?previous.contactEdited:Boolean(value.contact),departmentEdited:proof?previous.departmentEdited:Boolean(value.department),
      ...(proof?{carriedProof:proof}:{}),...(previous.returnTeam?{returnTeam:previous.returnTeam}:{}),
      carriedFromSelection:!!previous.pick||!!previous.carriedFromSelection});
    onIntent?.(false);
    focusName();
  }

  async function choose(pick:ReporterPick){
    cancel();
    const controller=new AbortController();
    const {signal}=controller;
    pending.current=controller;
    const input=nameField();
    const keepContact=!latest.current.pick&&!latest.current.carriedFromSelection&&Boolean(value.contact.trim());
    const selected={...value,name:pick.name,department:pick.department,contact:keepContact?value.contact:''};
    setValue(selected);
    update({...empty(),pick,status:'reading',contactEdited:keepContact});
    onIntent?.(true);
    focus.current=true;
    // Moving away and back while the request is pending still cancels automatic focus.
    const leave=()=>{focus.current=false;};
    document.addEventListener('focusin',event=>{if(event.target!==input)leave();},{capture:true,signal});
    document.addEventListener('pointerdown',leave,{capture:true,signal});
    document.addEventListener('keydown',leave,{capture:true,signal});
    window.addEventListener('blur',leave,{signal});
    try{
      const details=await readReporterSelection(pick,principal.csrf_token,signal);
      if(signal.aborted||pending.current!==controller)return;
      if(details.state==='UNBOUND'){
        update({...latest.current,status:'unbound',verified:null});
        return;
      }
      const {contactEdited}=latest.current;
      const phone=details.phone;
      if(phone&&!contactEdited)setValue(old=>old.name===pick.name?{...old,contact:phone}:old);
      update({...latest.current,status:'verified',verified:details});
      if(!focus.current||!input?.isConnected||document.activeElement!==input)return;
      const {location,unknown}=context.current;
      const destination=!phone&&!keepContact?'联系方式':location.trim()||unknown?'故障描述':'故障位置';
      input.form?.querySelector<HTMLElement>('[aria-label="'+destination+'"]')?.focus();
    }catch(error){
      if(signal.aborted||pending.current!==controller)return;
      if(error instanceof ApiError&&error.status===401){onUnauthorized(error);return;}
      update({...latest.current,status:'failed',verified:null});
    }finally{
      controller.abort();
      if(pending.current===controller)pending.current=null;
    }
  }
  const lookup:(ReporterLookup&{verified:ReporterSelectionState['verified']})|undefined=enabled&&!state.manual?{
    verified:state.status==='verified'?state.verified:null,
    csrf:principal.csrf_token,onChoose:pick=>{void choose(pick);},onManual:changeMode,onUnauthorized,
  }:undefined;
  const needsSelection=!state.manual&&(enabled===true||state.status!=='idle')&&!state.verified;
  return {state,lookup,edit,restore,restoreTransfer,reset,changeMode,reselect:focusName,needsSelection};
}
