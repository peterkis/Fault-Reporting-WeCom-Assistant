import {ApiError,decodeWorkbenchDateTime,readWorkbench} from '../../api/client';
import type {ManualReporterSuggestionPage,ReporterDirectoryChoice} from '../../../../../contracts/workbench_reporter_candidates_contracts';

export interface ReporterPick {
  choice:ReporterDirectoryChoice;
  name:string;
  department:string;
  sex?:'MALE'|'FEMALE';
}
export interface ReporterRow extends ReporterPick {ambiguous:boolean}
export interface ReporterSection {id:string;name:string;rows:ReporterRow[]}
export interface ReporterPage {
  state:ManualReporterSuggestionPage['state'];
  version:string|null;
  staleAt:string|null;
  groups:ReporterSection[];
  next:string|null;
}

export function searchTerm(raw:string){
  const value=raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
  const letters=value.replace(/[ ·'’-]/gu,'').replaceAll('ü','v');
  return !/[\p{Cc}\p{Cf}]/u.test(raw)&&Array.from(value).length<=64&&/^[\p{Script=Han}a-zü0-9 ·'’()/-]+$/u.test(value)
    &&/\p{Script=Han}|[a-z]{2}/u.test(letters)?value:'';
}

function invalid():never{throw new ApiError(502,'INVALID_RESPONSE');}
function object(raw:unknown,keys:string[],optional:string[]=[]){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||keys.some(k=>!Object.hasOwn(raw,k))||
     Object.keys(raw).some(k=>!keys.includes(k)&&!optional.includes(k)))invalid();
  return raw as Record<string,unknown>;
}
function ref(raw:unknown){
  if(typeof raw!=='string'||!/^[\w-]{43}$/u.test(raw))invalid();
  return raw;
}
function label(raw:unknown){
  if(typeof raw!=='string'||!raw.trim()||/\p{Cs}/u.test(raw)||/[\p{Cc}\p{Cf}<>]/u.test(raw))invalid();
  return raw;
}

// A search relationship is never a proof of identity. Reject over-disclosure
// (including phone numbers and private member keys) before rendering any row.
export function decodeSuggestions(raw:unknown):ReporterPage{
  const page=object(raw,['schema_version','state','directory_version','last_success_at','groups','next_cursor'],['stale']);
  const {state,next_cursor:next}=page;
  if(page.schema_version!==1||!['READY','EMPTY','NOT_READY'].includes(String(state))||
     !Array.isArray(page.groups)||page.groups.length>96||(next!==null&&(typeof next!=='string'||!next||next.length>256))||
     (Object.hasOwn(page,'stale')&&page.stale!==true)||new TextEncoder().encode(JSON.stringify(raw)).length>16384)invalid();
  const version=page.directory_version===null?null:ref(page.directory_version);
  const at=page.last_success_at===null?null:decodeWorkbenchDateTime(page.last_success_at);
  if(state==='NOT_READY'){
    if(version||at||page.groups.length||next||page.stale)invalid();
    return {state,version,staleAt:null,groups:[],next};
  }
  if(!version||!at||(state!=='READY'&&state!=='EMPTY')||(state==='READY')!==Boolean(page.groups.length)||!page.groups.length&&next)invalid();
  const people=new Set<string>(),departments=new Set<string>(),relationships=new Set<string>();
  const groups=page.groups.map((entry:unknown)=>{
    const group=object(entry,['department_ref','department_name','people']);
    const id=ref(group.department_ref),department=label(group.department_name);
    if(departments.has(id)||!Array.isArray(group.people)||!group.people.length)invalid();
    departments.add(id);
    const rows=group.people.map((value:unknown):ReporterRow=>{
      const row=object(value,['person_ref','relationship_ref','display_name','ambiguous'],['sex']);
      const person=ref(row.person_ref),relationship=ref(row.relationship_ref),name=label(row.display_name);
      if(relationships.has(relationship)||typeof row.ambiguous!=='boolean'||(Object.hasOwn(row,'sex')&&row.sex!=='MALE'&&row.sex!=='FEMALE'))invalid();
      relationships.add(relationship);people.add(person);
      return {choice:{person_ref:person,relationship_ref:relationship,directory_version:version,department_ref:id},
        name,department,ambiguous:row.ambiguous,...(row.sex==='MALE'||row.sex==='FEMALE'?{sex:row.sex}:{})};
    });
    return {id,name:department,rows};
  });
  if(people.size>10||relationships.size>96)invalid();
  return {state,version,groups,next,staleAt:page.stale?at:null};
}

export function readSuggestions(q:string,cursor:string|null,csrf:string|null,signal:AbortSignal){
  return readWorkbench('/api/workbench/reporter-directory/suggestions',signal,decodeSuggestions,{
    method:'POST',headers:{'content-type':'application/json',...(csrf?{'x-csrf-token':csrf}:{})},
    body:JSON.stringify({q,limit:10,...(cursor?{cursor}:{})}),
  });
}
