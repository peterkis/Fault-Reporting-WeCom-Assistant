import {useRef,useState,type CompositionEvent,type KeyboardEvent} from 'react';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';

function primary(form:HTMLFormElement){
  return form.querySelector<HTMLButtonElement>('button[type=submit]');
}

function choosing(form:HTMLFormElement){
  return form.querySelector('[aria-expanded=true]:is([role=combobox],[data-slot=select-trigger])')!==null;
}

/** Keep one native submit path, including the exact same disabled and validation checks for a click. */
export function useManualReportSubmitKeys(value:ManualReportInput){
  // One composition lifecycle for the keyboard and the encrypted draft. Live
  // preedit text can be searched but must never be saved or submitted.
  const [before,setBefore]=useState<ManualReportInput|null>(null);
  const composing=useRef(false),lastCompositionEnd=useRef(0);
  const allowsSubmit=(form:HTMLFormElement)=>{
    const button=primary(form);
    return !composing.current&&!form.hidden&&!choosing(form)&&button&&!button.disabled&&button.ariaDisabled!=='true';
  };
  const onKeyDownCapture=(event:KeyboardEvent<HTMLElement>)=>{
    const target=event.target;
    if(!(target instanceof HTMLElement)||!event.currentTarget.contains(target))return;
    const form=target.closest('form');
    if(!form||!form.hasAttribute('data-manual-report-form'))return;
    // Some IMEs finish composition just before dispatching the confirming key.
    // Leave their native action alone and keep the candidate list out of it.
    if(event.nativeEvent.isComposing||event.keyCode===229||composing.current||
      (lastCompositionEnd.current>0&&Math.abs(event.timeStamp-lastCompositionEnd.current)<50)){
      if(['Enter','Escape','ArrowDown','ArrowUp','Tab'].includes(event.key)){
        event.stopPropagation();
        if(event.key==='Enter'&&!event.nativeEvent.isComposing&&event.keyCode!==229)event.preventDefault();
      }
      return;
    }
    if(event.key!=='Enter'||event.defaultPrevented)return;
    if(event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.shiftKey){
      event.preventDefault();
      event.stopPropagation();
      const button=primary(form);
      if(!event.repeat&&button&&allowsSubmit(form))form.requestSubmit(button);
      return;
    }
    // Single-line inputs would implicitly click the first submit button.
    // Keep Enter for the highlighted option, buttons, selects and multiline text.
    if(target instanceof HTMLInputElement||event.repeat&&target.closest('button[type=submit]'))event.preventDefault();
  };
  const committed={value:before??value,reset:()=>{composing.current=false;setBefore(null);}};
  return {allowsSubmit,committed,handlers:{
    onKeyDownCapture,
    onCompositionStartCapture:()=>{if(!composing.current)setBefore(value);composing.current=true;},
    onCompositionEndCapture:(event:CompositionEvent<HTMLElement>)=>{
      composing.current=false;
      setBefore(null);
      lastCompositionEnd.current=event.timeStamp;
    },
  }};
}
