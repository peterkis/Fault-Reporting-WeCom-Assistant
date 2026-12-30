import {api,ApiError,captureWorkbenchRead} from '../../api/client';
import {decodeManualReportDraft} from '../../contracts/workbench-manual-report-browser-contracts.mjs';
import {decodeManualSelfHandlingDraft,MANUAL_SELF_HANDLING_PURPOSE} from '../../contracts/workbench-manual-self-handling-browser-contracts.mjs';
import {DraftError,listManualDrafts,manualDraftOccupied,openDraft,savedAt,type DraftScope} from '../drafts/encrypted-drafts';
import {manualSelfHandlingApi} from './self-handling-client';
import {decodeSavedDraft,authorizeDraftReporter} from './saved-reporter';

export interface DraftPreview {
  scope:DraftScope;
  revision:string;
  expiresAt:number;
  modified:number;
  name:string;
  department:string;
  summary:string;
  sex:'MALE'|'FEMALE'|null;
  occupied:boolean;
}

// Summaries are short-lived display material. Never copy the contact, remote
// identity, team ID, submitted command, encryption key or raw body into a menu.
function previewText(value:string,contact:string){
  const normalized=value.normalize('NFKC').replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/gu,' ').trim();
  const phone=contact.normalize('NFKC').trim();
  return (phone?normalized.replaceAll(phone,'…'):normalized)
    .replace(/(?:工号|电话|手机|分机|内线|短号|企微|微信|外部标识|账号|员工编号|用户编号|(?:open)?user[_ -]?id|uid|id)\s*[:：=#]?\s*[^\s，。；、,;]*/giu,'…')
    .replace(/(?:https?:\/\/|www\.)[^\s，。；、]+|[\w.+-]+@[\w.-]+|[A-Za-z0-9_+@.-]*[0-9_@][A-Za-z0-9_+@.-]*|[A-Za-z]{6,}|[零〇一二三四五六七八九幺]{3,}/gu,'…')
    .replace(/…(?:[ +().,、，;-]*…)+/gu,'…');
}

export async function checkDraftAccess(owner:string,signal:AbortSignal){
  const current=captureWorkbenchRead(signal);
  const fresh=await api.bootstrap(signal);
  current();
  if(fresh.principal_id!==owner)throw new DraftError('DRAFT_IDENTITY_CHANGED');
  if(!fresh.manual_reports_enabled)throw new ApiError(403,'MANUAL_REPORT_DISABLED');
  if(!fresh.manual_report_draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');
  const caps=await api.manualReportCapabilities(signal);
  current();
  if(!caps.can_create||!caps.draft_recovery_enabled)throw new DraftError('DRAFT_DISABLED');
  return fresh;
}

export async function readDraftPreviews(owner:string,id:string,self:boolean,signal:AbortSignal){
  const current=captureWorkbenchRead(signal);
  const fresh=await checkDraftAccess(owner,signal);
  const scopes=await listManualDrafts(owner);
  current();
  const rows:DraftPreview[]=[];
  for(const scope of scopes){
    const handled=scope.purpose===MANUAL_SELF_HANDLING_PURPOSE;
    if(handled&&!fresh.ticket_self_handling_enabled)continue;
    const {handle,text}=await openDraft(scope,{preserveOnCorrupt:true});
    if(!text||!handle.record||handle.operation)continue;
    const copy=handled?decodeSavedDraft(text,decodeManualSelfHandlingDraft):decodeSavedDraft(text,decodeManualReportDraft);
    if(copy.pending)continue;
    if('team' in copy){
      try{
        const context=await manualSelfHandlingApi.context(signal,copy.team||undefined);
        if(!context.draft_recovery_enabled||!context.can_take_and_start||copy.team&&!context.resolver_teams.some(team=>team.id===copy.team))continue;
      }catch(error){
        if(error instanceof ApiError&&[403,404].includes(error.status))continue;
        throw error;
      }
    }
    current();
    const authorized=await authorizeDraftReporter(copy.value,copy.reporter,fresh.csrf_token,signal);
    current();
    const {name,department,description,contact}=authorized.input;
    const restricted=!authorized.reporter&&'selectionIntent' in copy&&copy.selectionIntent&&!fresh.reporter_candidates_enabled;
    rows.push({
      scope,revision:handle.record.revision,expiresAt:handle.record.expiresAt,modified:savedAt(handle.record),
      name:restricted?'需重新选择':previewText(name,contact)||'未填姓名',
      sex:authorized.reporter?.verified?.sex??null,
      department:restricted?'':previewText(department,contact),
      summary:previewText(description,contact)||'尚未填写故障描述',
      occupied:(id!==scope.id||self!==handled)&&await manualDraftOccupied(scope),
    });
  }
  // Do not publish data after an account switch or a late storage invalidation.
  const final=await checkDraftAccess(owner,signal);
  current();
  if(final.ticket_self_handling_enabled!==fresh.ticket_self_handling_enabled||
    final.reporter_candidates_enabled!==fresh.reporter_candidates_enabled)throw new DraftError('DRAFT_CHANGED');
  const result:DraftPreview[]=[];
  for(const row of rows){
    const {handle}=await openDraft(row.scope,{restore:false});
    if(!handle.operation&&handle.record?.revision===row.revision)result.push(row);
  }
  current();
  return result.filter(row=>row.expiresAt>Date.now());
}
