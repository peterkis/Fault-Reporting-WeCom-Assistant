import type {ReporterDirectoryDetails} from '../../../../../contracts/workbench_reporter_candidates_contracts';
import {ApiError,decodeWorkbenchDateTime,readWorkbench} from '../../api/client';
import type {ReporterPick} from './reporter-suggestions';

function invalid():never{throw new ApiError(502,'INVALID_RESPONSE');}
function token(value:unknown){
  if(typeof value!=='string'||!/^[\w-]{43}$/u.test(value))invalid();
  return value;
}

export function decodeReporterSelection(raw:unknown,pick:ReporterPick):ReporterDirectoryDetails{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))invalid();
  const r=raw as Record<string,unknown>;
  const verified=r.state==='VERIFIED';
  const required=['schema_version','state','directory_version','person_ref','relationship_ref','department_ref',
    'display_name','department_name','selection_ref','verified_at','message_reachability','phone_status','phone','sex'];
  if(verified)required.push('contact_version');
  if(required.length!==Object.keys(r).length||required.some(key=>!Object.hasOwn(r,key))||
    r.schema_version!==1||r.display_name!==pick.name||r.department_name!==pick.department||
    Object.entries(pick.choice).some(([k,v])=>r[k]!==v))invalid();
  const base={...pick.choice,schema_version:1 as const,display_name:pick.name,department_name:pick.department};
  if(!verified){
    if(r.state!=='UNBOUND'||r.selection_ref!==null||r.verified_at!==null||r.message_reachability!=='UNKNOWN'||
       r.phone_status!=='MANUAL'||r.phone!==null||r.sex!==null)invalid();
    return {...base,state:'UNBOUND',selection_ref:null,verified_at:null,message_reachability:'UNKNOWN',phone_status:'MANUAL',phone:null,sex:null};
  }
  const {message_reachability,sex,phone_status,phone}=r;
  if((message_reachability!=='REACHABLE'&&message_reachability!=='UNREACHABLE'&&message_reachability!=='UNKNOWN')||
     (sex!==null&&sex!=='MALE'&&sex!=='FEMALE'))invalid();
  const selected={...base,state:'VERIFIED' as const,selection_ref:token(r.selection_ref),contact_version:token(r.contact_version),
    verified_at:decodeWorkbenchDateTime(r.verified_at)};
  if(phone_status==='AVAILABLE'){
    if(typeof phone!=='string'||!phone.trim()||[...phone].length>100||/[\p{Cc}\p{Cf}]/u.test(phone))invalid();
    return {...selected,message_reachability,sex,phone_status,phone};
  }
  if((phone_status!=='MANUAL'&&phone_status!=='NOT_AUTHORIZED')||phone!==null)invalid();
  return {...selected,message_reachability,sex,phone_status,phone};
}

export function readReporterSelection(pick:ReporterPick,csrf:string|null,signal:AbortSignal){
  return readWorkbench('/api/workbench/reporter-directory/selection',signal,raw=>decodeReporterSelection(raw,pick),{
    method:'POST',headers:{'content-type':'application/json',...(csrf?{'x-csrf-token':csrf}:{})},
    body:JSON.stringify(pick.choice),
  });
}
