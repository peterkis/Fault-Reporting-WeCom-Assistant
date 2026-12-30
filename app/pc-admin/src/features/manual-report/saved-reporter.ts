import {ApiError,readWorkbench} from '../../api/client';
import {DraftError} from '../drafts/encrypted-drafts';
import type {ManualReportInput} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import type {ReporterSelectionState} from './use-reporter-selection';
import {decodeReporterSelection,readLocalContact} from './reporter-selection-client';

type Verified=NonNullable<ReporterSelectionState['verified']>;
type Selection=ReporterSelectionState|undefined;
const empty=():ReporterSelectionState=>({manual:false,pick:null,verified:null,contactEdited:false,departmentEdited:false,status:'idle'});
function invalid():never{throw new DraftError('DRAFT_CORRUPT');}

// Pending commands retain the exact v1 envelope. Only an editable draft may
// contain an additional, historical selection; no API treats it as authority.
export function withSavedReporter(text:string,state:Selection,pending:boolean){
  if(pending||!state)return text;
  const proof=state.verified??state.carriedProof;
  if(!proof&&!state.manual&&!state.carriedFromSelection&&!state.pick&&!state.returnTeam)return text;
  return JSON.stringify({schema:2,fields:JSON.parse(text),reporter:{
    ...(state.localChoice?{local:{choice:state.localChoice.choice,department:state.localChoice.department}}:{}),
    verified:proof??null,manual:state.manual,carried:Boolean(state.carriedFromSelection),
    contactEdited:state.contactEdited,departmentEdited:state.departmentEdited,
    team:state.returnTeam??'',incomplete:!proof&&(Boolean(state.pick)||Boolean(state.carriedFromSelection)||state.status==='failed'),
  }});
}

function readProof(input:unknown,value:ManualReportInput):Verified{
  if(!input||typeof input!=='object')invalid();
  const raw=input as Record<string,unknown>;
  const ref=(name:string)=>{
    const v=raw[name];
    if(typeof v!=='string'||!/^[-_\w]{43}$/u.test(v))invalid();
    return v;
  };
  const choice={directory_version:ref('directory_version'),department_ref:ref('department_ref'),
    person_ref:ref('person_ref'),relationship_ref:ref('relationship_ref')};
  if(typeof raw.department_name!=='string'||!raw.department_name.trim()||raw.department_name.length>256||
    !value.name.trim()||raw.display_name!==value.name)invalid();
  const selected=decodeReporterSelection(input,{choice,name:value.name,department:raw.department_name});
  if(selected.state!=='VERIFIED')invalid();
  return selected;
}

export function decodeSavedDraft<T extends {pending:unknown;value:ManualReportInput}>(text:string,decode:(value:string)=>T):T&{reporter?:ReporterSelectionState}{
  const envelope:unknown=JSON.parse(text);
  if(!envelope||typeof envelope!=='object'||!('schema' in envelope)||envelope.schema!==2)return decode(text);
  if(Object.keys(envelope).length!==3||!('fields' in envelope)||!('reporter' in envelope)||
    !envelope.reporter||typeof envelope.reporter!=='object'||Array.isArray(envelope.reporter))invalid();
  const copy=decode(JSON.stringify(envelope.fields));
  if(copy.pending)invalid();
  const r=envelope.reporter as Record<string,unknown>;
  const {manual,carried,contactEdited,departmentEdited,team}=r;
  if(Object.keys(r).length!==(r.local?8:7)||typeof r.incomplete!=='boolean'||typeof manual!=='boolean'||typeof carried!=='boolean'||
    typeof contactEdited!=='boolean'||typeof departmentEdited!=='boolean'||typeof team!=='string'||
    team!==''&&!/^[A-Z][A-Z0-9_]{0,63}$/u.test(team))invalid();
  const reporter:ReporterSelectionState={...empty(),manual,contactEdited,departmentEdited,...(team?{returnTeam:team}:{})};
  if(r.local){
    if(typeof r.local!=='object'||Array.isArray(r.local)||Object.keys(r.local).length!==2||!('choice' in r.local)||!('department' in r.local)
      ||typeof r.local.department!=='string'||!r.local.department.trim()||!copy.value.name.trim())invalid();
    const refs=r.local.choice;
    if(!refs||typeof refs!=='object'||Object.keys(refs).length!==4)invalid();
    function ref(k:string){
      const v=(refs as Record<string,unknown>)[k];
      if(typeof v!=='string'||!/^[-_\w]{43}$/u.test(v))invalid();
      return v;
    }
    const localChoice={name:copy.value.name,department:r.local.department,choice:{directory_version:ref('directory_version'),
      department_ref:ref('department_ref'),person_ref:ref('person_ref'),relationship_ref:ref('relationship_ref')}};
    if(!departmentEdited&&copy.value.department!==localChoice.department)invalid();
    if(!contactEdited&&copy.value.contact&&!/^(?:\+?86)?1[3-9]\d{9}$/u.test(copy.value.contact))invalid();
    if(r.verified===null)return {...copy,reporter:{...reporter,localChoice,pick:manual?null:localChoice,carriedFromSelection:carried,status:'unbound',recovered:true}};
    reporter.localChoice=localChoice;
  }
  if(r.verified===null){
    if(r.incomplete)reporter.status='failed';
    if(carried)reporter.carriedFromSelection=true;
    return {...copy,reporter};
  }
  const verified=readProof(r.verified,copy.value);
  // Directory contact and WeCom verification have independent provenance.
  // The proof never vouches for a number read from the encrypted local cache.
  if(reporter.localChoice){
    const local=reporter.localChoice;
    if(local.department!==verified.department_name||Object.entries(local.choice).some(([k,v])=>
      verified[k as keyof typeof local.choice]!==v))invalid();
  }else if(!contactEdited&&copy.value.contact!==(verified.phone??''))invalid();
  if(!departmentEdited&&copy.value.department!==verified.department_name)invalid();
  if(carried)return {...copy,reporter:{...reporter,carriedFromSelection:true,carriedProof:verified}};
  if(manual)invalid();
  const {directory_version,department_ref,person_ref,relationship_ref}=verified;
  const pick={choice:{directory_version,department_ref,person_ref,relationship_ref},name:verified.display_name,department:verified.department_name};
  return {...copy,reporter:{...reporter,pick,verified,status:'verified',recovered:true}};
}

export async function authorizeDraftReporter(input:ManualReportInput,state:Selection,csrf:string|null,signal:AbortSignal){
  if(!state)return {input,reporter:state};
  const proof=state.verified??state.carriedProof;
  if(!state.localChoice&&!proof&&state.status==='idle'&&!state.carriedFromSelection)return {input,reporter:state};
  try{
    if(state.localChoice&&!proof){
      const access=await readLocalContact(state.localChoice,csrf,signal,'draft');
      return {input:access.phoneAllowed||state.contactEdited?input:{...input,contact:''},reporter:state};
    }
    if(proof){
      const {directory_version,department_ref,person_ref,relationship_ref,selection_ref}=proof;
      const access=await readWorkbench('/api/workbench/reporter-directory/draft-access',signal,raw=>{
        if(!raw||typeof raw!=='object'||Object.keys(raw).length!==2||!('phone_allowed' in raw)||!('sex_allowed' in raw)
          ||typeof raw.phone_allowed!=='boolean'||typeof raw.sex_allowed!=='boolean')throw new DraftError('DRAFT_ACCESS_UNAVAILABLE');
        return {phone:raw.phone_allowed,sex:raw.sex_allowed};
      },{method:'POST',headers:{'content-type':'application/json',...(csrf?{'x-csrf-token':csrf}:{})},
        body:JSON.stringify({directory_version,department_ref,person_ref,relationship_ref,selection_ref})});
      const sex=access.sex?proof.sex:null;
      const allowed:Verified=access.phone?{...proof,sex}:{...proof,sex,phone_status:'NOT_AUTHORIZED',phone:null};
      const phoneAllowed=state.localChoice
        ?(await readLocalContact(state.localChoice,csrf,signal,'draft')).phoneAllowed
        :access.phone;
      return {input:phoneAllowed||state.contactEdited?input:{...input,contact:''},
        reporter:state.verified?{...state,verified:allowed}:{...state,carriedProof:allowed}};
    }
  }catch(error){
    if(!(error instanceof ApiError)||![403,404,409].includes(error.status))throw error;
  }
  // A rejected identity cannot supply names, directory fields or a sender.
  // Keep independently entered callback/department and the unrelated fault.
  return {input:{...input,name:'',contact:state.contactEdited?input.contact:'',department:state.departmentEdited?input.department:''},
    reporter:{...empty(),status:'failed' as const,contactEdited:state.contactEdited,departmentEdited:state.departmentEdited,
      ...(state.returnTeam?{returnTeam:state.returnTeam}:{})}};
}
