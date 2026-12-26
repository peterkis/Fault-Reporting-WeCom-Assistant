import {useRef,useState} from 'react';
import type {FocusEvent,FormEvent} from 'react';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';

type Field='name'|'contact'|'description'|'location';
const order:readonly Field[]=['name','contact','location','description'];
const labels:Record<Field,string>={name:'报修人姓名',contact:'联系方式',description:'故障描述',location:'故障位置'};
const messages:Record<Field,string>={name:'请填写报修人姓名。',contact:'请填写联系方式。',description:'请填写故障描述。',location:'请填写位置，或选择位置暂不清楚。'};

// A browser may consider a field visible even when the sticky submit bar covers it.
// Measure after validation messages have been inserted, and only move the active field.
function revealField(target:HTMLElement|null){
  if(!target?.closest('fieldset'))return;
  requestAnimationFrame(()=>{
    if(!target.isConnected||document.activeElement!==target)return;
    const field=target.closest('label')??target;
    const actions=target.closest('form')?.querySelector('.ds-form-actions');
    const {top,bottom}=field.getBoundingClientRect();
    if(top<0||bottom>(actions?.getBoundingClientRect().top??window.innerHeight)){
      field.scrollIntoView({block:'center',inline:'nearest'});
    }
  });
}

/** Presentation validation only; the existing command codec and server still validate and authorize submission. */
export function useManualReportValidation(value:ManualReportInput,contactRequired:boolean){
  const [attempted,setAttempted]=useState(false);
  const composing=useRef(false);
  const sectionProps={
    onFocusCapture:(event:FocusEvent<HTMLElement>)=>revealField(event.target),
    onCompositionStartCapture:()=>{composing.current=true;},
    onCompositionEndCapture:()=>{composing.current=false;},
  };
  const missing:Record<Field,boolean>={name:!value.name.trim(),contact:contactRequired&&!value.contact.trim(),description:!value.description.trim(),location:!value.unknown&&!value.location.trim()};
  const error=(field:Field)=>attempted&&missing[field];
  const inputProps=(field:Field)=>({
    'aria-invalid':error(field)?true:undefined,
    'aria-describedby':[error(field)?'manual-error-'+field:null,field==='description'?'manual-description-hint':null].filter(Boolean).join(' ')||undefined
  });
  const errorNode=(field:Field)=>error(field)?<small id={'manual-error-'+field} className="manual-field-error">{messages[field]}</small>:null;
  const onSubmit=(event:FormEvent<HTMLFormElement>,submit:()=>void)=>{
    event.preventDefault();if(composing.current)return;setAttempted(true);
    const first=order.find(field=>missing[field]);
    if(first){
      const input=event.currentTarget.querySelector<HTMLElement>('[aria-label="'+labels[first]+'"]');
      input?.focus({preventScroll:true});revealField(input);return;
    }
    setAttempted(false);submit();
  };
  return {inputProps,errorNode,onSubmit,sectionProps};
}

export function RequiredMark(){return <span className="manual-required" aria-hidden="true"> *</span>;}
