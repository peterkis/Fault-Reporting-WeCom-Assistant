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
