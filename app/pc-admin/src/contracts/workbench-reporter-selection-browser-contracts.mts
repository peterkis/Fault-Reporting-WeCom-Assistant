import type {DirectoryContactChange,DirectoryManualReportCommand,ReporterDirectoryChoice,ReporterDirectoryDetails} from '../../../../contracts/workbench_reporter_candidates_contracts.js';
import {ManualReportContractError} from './workbench-manual-report-browser-contracts.mjs';
import type {ManualReportInput} from './workbench-manual-report-browser-contracts.mjs';

type Pick={choice:ReporterDirectoryChoice;name:string;department:string};
type CheckedTime=(value:unknown)=>string;
type Member=DirectoryContactChange['current'];
function invalid():never{throw new ManualReportContractError('INVALID_REPORTER_DETAILS');}
function token(value:unknown){
  if(typeof value!=='string'||!/^[\w-]{43}$/u.test(value))invalid();
  return value;
}

export function decodeReporterDetails(raw:unknown,pick:Pick,checkedTime:CheckedTime):ReporterDirectoryDetails{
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
    verified_at:checkedTime(r.verified_at)};
  if(phone_status==='AVAILABLE'){
    if(typeof phone!=='string'||!phone.trim()||[...phone].length>100||/[\p{Cc}\p{Cf}]/u.test(phone))invalid();
    return {...selected,message_reachability,sex,phone_status,phone};
  }
  if((phone_status!=='MANUAL'&&phone_status!=='NOT_AUTHORIZED')||phone!==null)invalid();
  return {...selected,message_reachability,sex,phone_status,phone};
}

function label(value:unknown){
  if(typeof value!=='string'||value!==value.trim()||!value||[...value].length>100||/[\p{Cc}\p{Cf}<>]/u.test(value))invalid();
  return value;
}

// Only the server can relate opaque references across snapshots. A change
// response has to be a negative acknowledgement of this exact operation.
export function decodeContactChange(raw:unknown,command:DirectoryManualReportCommand,checkedTime:CheckedTime):DirectoryContactChange{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==4||
    !('accepted' in raw)||raw.accepted!==false||!('client_command_id' in raw)||raw.client_command_id!==command.client_command_id||
    !('error' in raw)||!raw.error||typeof raw.error!=='object'||Object.keys(raw.error).length!==2||
    !('code' in raw.error)||raw.error.code!=='P2_016_REPORTER_CONTACT_CHANGED'||!('retryable' in raw.error)||raw.error.retryable!==false||
    !('current' in raw)||!raw.current||typeof raw.current!=='object')invalid();
  const row=raw.current as Record<string,unknown>;
  const choice={directory_version:token(row.directory_version),person_ref:token(row.person_ref),
    relationship_ref:token(row.relationship_ref),department_ref:token(row.department_ref)};
  const current=decodeReporterDetails(row,{choice,name:label(row.display_name),department:label(row.department_name)},checkedTime);
  const previous=command.reporter;
  if(current.state!=='VERIFIED'||current.contact_version===previous.contact_version||
    (choice.directory_version===previous.directory_version&&
     (choice.person_ref!==previous.person_ref||choice.relationship_ref!==previous.relationship_ref||
      choice.department_ref!==previous.department_ref||current.selection_ref!==previous.selection_ref)))invalid();
  return {accepted:false,client_command_id:command.client_command_id,error:{code:'P2_016_REPORTER_CONTACT_CHANGED',retryable:false},current};
}

export type ContactChoice='entered'|'latest';
export interface ContactReview {
  id:string;
  current:Member;
  phone:ContactChoice|null;
  department:ContactChoice|null;
}

export function contactReview(change:DirectoryContactChange,previous:Member,edited:{contactEdited:boolean;departmentEdited:boolean}):ContactReview|null{
  const {current}=change;
  // A different name or a newly hidden number must never be offered as an
  // ordinary change of callback. Require a new explicit selection instead.
  if(previous.display_name!==current.display_name||
    previous.phone_status!=='NOT_AUTHORIZED'&&current.phone_status==='NOT_AUTHORIZED')return null;
  const phone=previous.phone===current.phone?null:edited.contactEdited||!current.phone?'entered':'latest';
  const department=previous.department_name===current.department_name?null:edited.departmentEdited?'entered':'latest';
  if(!phone&&!department)return null;
  return {id:change.client_command_id,current,phone,department};
}

export function applyContactReview(review:ContactReview,input:ManualReportInput,edited:{contactEdited:boolean;departmentEdited:boolean}){
  const {current}=review;
  const contact=review.phone==='latest'&&current.phone!==null?current.phone:input.contact;
  const department=review.department==='latest'?current.department_name:input.department;
  return {input:{...input,contact,department},verified:current,
    contactEdited:review.phone!=='latest'&&(edited.contactEdited||contact!==current.phone),
    departmentEdited:review.department!=='latest'&&(edited.departmentEdited||department!==current.department_name)};
}
