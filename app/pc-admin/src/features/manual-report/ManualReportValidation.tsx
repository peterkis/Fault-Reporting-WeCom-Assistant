import {useState} from 'react';
import type {FormEvent} from 'react';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';

type Field='name'|'contact'|'description'|'location';
const order:readonly Field[]=['name','contact','description','location'];
const labels:Record<Field,string>={name:'报修人姓名',contact:'联系方式',description:'故障描述',location:'故障位置'};
const messages:Record<Field,string>={name:'请填写报修人姓名。',contact:'请填写联系方式。',description:'请填写故障描述。',location:'请填写位置，或选择位置暂不清楚。'};

/** Presentation validation only; the existing command codec and server still validate and authorize submission. */
export function useManualReportValidation(value:ManualReportInput,contactRequired:boolean){
  const [attempted,setAttempted]=useState(false);
  const missing:Record<Field,boolean>={name:!value.name.trim(),contact:contactRequired&&!value.contact.trim(),description:!value.description.trim(),location:!value.unknown&&!value.location.trim()};
  const error=(field:Field)=>attempted&&missing[field];
  const inputProps=(field:Field)=>({'aria-invalid':error(field)?true:undefined,'aria-describedby':error(field)?'manual-error-'+field:undefined});
  const errorNode=(field:Field)=>error(field)?<small id={'manual-error-'+field} className="manual-field-error">{messages[field]}</small>:null;
  const onSubmit=(event:FormEvent<HTMLFormElement>,submit:()=>void)=>{
    event.preventDefault();setAttempted(true);
    const first=order.find(field=>missing[field]);
    if(first){event.currentTarget.querySelector<HTMLElement>('[aria-label="'+labels[first]+'"]')?.focus();return;}
    setAttempted(false);submit();
  };
  return {inputProps,errorNode,onSubmit};
}

export function RequiredMark(){return <span className="manual-required" aria-hidden="true"> *</span>;}
