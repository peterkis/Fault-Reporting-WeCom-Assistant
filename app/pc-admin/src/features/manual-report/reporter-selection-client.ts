import {decodeReporterDetails} from '../../contracts/workbench-reporter-selection-browser-contracts.mjs';
import {ApiError,decodeWorkbenchDateTime,readWorkbench} from '../../api/client';
import type {ReporterPick} from './reporter-suggestions';

export function decodeReporterSelection(raw:unknown,pick:ReporterPick){
  try{return decodeReporterDetails(raw,pick,decodeWorkbenchDateTime);}
  catch{throw new ApiError(502,'INVALID_RESPONSE');}
}

export function readReporterSelection(pick:ReporterPick,csrf:string|null,signal:AbortSignal){
  return readWorkbench('/api/workbench/reporter-directory/selection',signal,raw=>decodeReporterSelection(raw,pick),{
    method:'POST',headers:{'content-type':'application/json',...(csrf?{'x-csrf-token':csrf}:{})},
    body:JSON.stringify(pick.choice),
  });
}

export function readLocalContact(pick:ReporterPick,csrf:string|null,signal:AbortSignal,mode:'fill'|'poll'|'draft'){
  return readWorkbench('/api/workbench/reporter-directory/contact',signal,raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new ApiError(502,'INVALID_RESPONSE');
    const r=raw as Record<string,unknown>;
    if(Object.keys(r).length!==7||r.relationship_ref!==pick.choice.relationship_ref||
      r.display_name!==pick.name||r.department_name!==pick.department||
      typeof r.pending!=='boolean'||typeof r.phone_allowed!=='boolean'||
      (r.sex!==null&&r.sex!=='MALE'&&r.sex!=='FEMALE')||
      (r.phone!==null&&(mode!=='fill'||!r.phone_allowed||typeof r.phone!=='string'||!/^(?:\+?86)?1[3-9]\d{9}$/u.test(r.phone)))){
      throw new ApiError(502,'INVALID_RESPONSE');
    }
    const sex:'MALE'|'FEMALE'|null=r.sex;
    return {phone:r.phone,sex,pending:r.pending,phoneAllowed:r.phone_allowed};
  },{method:'POST',headers:{'content-type':'application/json',...(csrf?{'x-csrf-token':csrf}:{})},
    body:JSON.stringify({choice:pick.choice,mode})});
}
