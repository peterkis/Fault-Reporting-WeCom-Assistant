import {bindingScope,lockWebRequest} from './yxx-web-request-locks.mjs';
import type { PostgresPool, PostgresTransaction } from './platform/postgres-pool.mjs';
import type { YxxMemberScope } from './yxx-self-service-authorization.mjs';
import type { TicketStatus } from './p1-005-pilot-ticket-core.mjs';
import type {H5RequestInput} from '../../../contracts/yxx_h5_v2_contracts.js';
import {parseH5RequestInput,h5Fail} from './yxx-h5-v2-contracts.mjs';
export type YxxInitialRequestInput=YxxRequestInput|H5RequestInput;
export interface YxxBindMediaInput {transaction:PostgresTransaction;scope:YxxMemberScope;refs:readonly string[];intakeId:string;submissionId:string;requestRef:string;retentionUntilEpochMs:string}
export interface YxxRequestInput { readonly schema_version: 1; readonly client_command_id: string; readonly description: string; readonly location: {readonly text:string|null;readonly unknown:boolean}; readonly service_code:string|null; readonly impact_scope:'UNKNOWN'|'SELF'|'SINGLE_WORKSTATION'|'MULTIPLE_USERS'|'DEPARTMENT'; readonly reported_department_text:string|null; readonly extension:string|null }
export interface YxxSupplementInput {readonly schema_version:1;readonly client_command_id:string;readonly expected_input_revision:string;readonly text:string}
export type ParsedYxxCommand = {kind:'SUBMIT';input:YxxRequestInput} | {kind:'SUPPLEMENT';input:YxxSupplementInput;requestRef:string};
export type YxxStoreScope<Member extends string=string> = YxxMemberScope<Member> & {canonical_reporter_binding?: string};
export interface YxxCommandReceipt {client_command_id:string;status:'ACCEPTED';request_ref:string;intake_no:string|null;accepted_revision:string;accepted_at:string;accepted_epoch_ms:string}
export type YxxAcceptResult = {replayed:true;receipt:YxxCommandReceipt} | {replayed:false;receipt:YxxCommandReceipt};
export interface YxxCommandHookInput {scope:YxxStoreScope;value:YxxInitialRequestInput|YxxSupplementInput;kind:'SUBMIT'|'SUPPLEMENT';transaction:PostgresTransaction;replayed?:boolean;receipt?:YxxCommandReceipt}
import type {BoundApplicationRecipient} from './yxx-application-member-auth.mjs';
import {boundApplicationRecipient,applicationRecipientProof} from './yxx-application-member-auth.mjs';
export interface YxxStoreCommand {notificationRecipient?:BoundApplicationRecipient;scope:YxxStoreScope;input:unknown;kind?:'SUBMIT'|'SUPPLEMENT';requestRef?:string|null|undefined;transaction?:PostgresTransaction;onNewCommand?:((input:YxxCommandHookInput)=>Promise<boolean>)|null;onBeforeCommit?:((input:YxxCommandHookInput)=>Promise<boolean>)|null}
export interface YxxStoreRead<Member extends string=string> {scope:YxxStoreScope<Member>;requestRef?:string|undefined;limit?:number|undefined;cursor?:string|null;after?:string|null;before?:string|null}
import {projectSupplementNotification} from './workbench-supplement-notifications.mjs';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
export interface YxxStoreOptions {supplementNotifications?:TicketAppNotificationOptions|null;pool:PostgresPool;scopeSecret?:string;now?:()=>string;retentionMs?:number;h5Enabled?:boolean;onBindMedia?:((input:YxxBindMediaInput)=>Promise<void>)|null}
export type YxxSelfServiceStore = ReturnType<typeof createYxxSelfServiceStore>;
type RawObject = Record<string,unknown>;
interface TicketSummaryRow {ticket_no:string|null;ticket_status:TicketStatus|null;ticket_updated_at:string|null;updated_at?:string;status?:string}
interface RequestStatusRow {pilot_ticket_id:string|null;input_revision:string;processed_revision:string;status:string;review_id?:string|null}
interface DetailRow extends Omit<TicketSummaryRow,'status'>, RequestStatusRow {request_ref:string;intake_no:string;created_at:string;updated_at:string;safe_description:string;safe_location:string|null;revoked_at:string|null;has_pending_review:boolean;supplement_items:{input_revision:unknown;text:unknown}[];needs_action?:unknown;safe_clarification?:unknown;ticket?:unknown}
interface ListRow extends Omit<TicketSummaryRow,'status'>,RequestStatusRow {id:string;request_ref:string;intake_no:string;created_at:string}
interface TimelineRow extends TicketSummaryRow {event_source?:string;event_type:string;payload:Record<string,unknown>|null;occurred_at:string;source_rank:number;source_ordinal:number;source_id:string;timeline_ordinal:string|number;intake_high_water:number;ticket_high_water:number;event_ordinal?:number}
type IntakeTimelineRow=Pick<TimelineRow,'event_type'|'payload'|'occurred_at'|'ticket_no'|'ticket_status'|'ticket_updated_at'> & {event_ordinal:number};
interface ReceiptRow {id:string;command_hash:string;result_intake_id:string;result_request_ref:string;accepted_revision:string;accepted_at:string;accepted_epoch_ms:string;intake_no:string|null}
interface BindingRow {canonical_reporter_binding:string;source_corp_scope:string;source_app_scope:string;revoked_at:string|null;binding_retention_epoch_ms:string|null;intake_retention_epoch_ms:string|null}
interface LockedRequestRow {original_epoch:string;intake_id:string;input_revision:string;intake_no:string;pilot_ticket_id:string|null;status:string;ticket_status:TicketStatus|null;retention_until:string}
interface TimelineCursor extends RawObject {scope_hash:string;request_ref:string;timeline_ordinal:number;intake_high_water:number;ticket_high_water:number;intake_gap_ranges:[number,number][];ticket_gap_ranges:[number,number][];direction:string;occurred_at:string;source_rank:number;source_ordinal:number;event_source:string;source_id:string}
import {randomBytes,randomUUID,createHmac,timingSafeEqual} from 'node:crypto';
import {hashP2016,snapshotP2016,stampP2016,textHashP2016,transactionP2016,uuidP2016} from './p2-016-domain-contracts.mjs';
import {formatEpochMsToShanghaiLocal,shanghaiLocalToEpochMs} from './platform/time-contract.mjs';

export const YXX_WEB_LIMITS=Object.freeze({description:4000,location:200,department:100,extension:20,supplement:2000,body:16*1024,list:50,timeline:100,window:50});
const IMPACTS=new Set(['UNKNOWN','SELF','SINGLE_WORKSTATION','MULTIPLE_USERS','DEPARTMENT']);
const HASH=/^[a-f0-9]{64}$/u;
const REF=/^[A-Za-z0-9_-]{32}$/u;
const TICKET_TIMELINE_EVENTS=Object.freeze(['ticket.created','ticket.queued','ticket.accepted','ticket.started','ticket.waiting_requester','ticket.waiting_vendor','ticket.resumed','ticket.information_added','ticket.resolved','ticket.completed','ticket.reopened','ticket.dismissed']);
const cleanText=(value:unknown,max:number)=>{if(typeof value!=='string')throw new TypeError('YXX_INPUT_INVALID');const text=value.trim();if(!text||Array.from(text).length>max||Buffer.byteLength(text,'utf8')>max*4)throw new TypeError('YXX_INPUT_INVALID');return text;};
const optionalText=(value:unknown,max:number)=>value===null?null:typeof value==='string'&&value.trim()===''?null:cleanText(value,max);
const ensureHash=(value:unknown)=>{if(typeof value!=='string'||!HASH.test(value))throw new TypeError('YXX_SCOPE_INVALID');return value;};
const requestRef=(value:unknown)=>{if(typeof value!=='string'||!REF.test(value))throw new TypeError('YXX_REQUEST_REF_INVALID');return value;};
const opaqueRef=()=>randomBytes(24).toString('base64url');

export function parseYxxRequestInput(value:unknown):YxxRequestInput{
  const input=snapshotP2016(value) as RawObject | null;
  if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).some(key=>!['schema_version','client_command_id','description','location','service_code','impact_scope','reported_department_text','extension'].includes(key))
    ||input.schema_version!==1)throw new TypeError('YXX_INPUT_INVALID');
  uuidP2016(input.client_command_id);
  const description=cleanText(input.description,YXX_WEB_LIMITS.description);
  if(!input.location||Array.isArray(input.location)||typeof input.location!=='object'||Object.keys(input.location).some(key=>!['text','unknown'].includes(key))||typeof (input.location as RawObject).unknown!=='boolean')throw new TypeError('YXX_INPUT_INVALID');
  const locationText=(input.location as RawObject).unknown
    ? ((input.location as RawObject).text===null||(typeof (input.location as RawObject).text==='string'&&((input.location as RawObject).text as string).trim()==='')?null:optionalText((input.location as RawObject).text,YXX_WEB_LIMITS.location))
    : cleanText((input.location as RawObject).text,YXX_WEB_LIMITS.location);
  let serviceCode=input.service_code===null?null:cleanText(input.service_code,64).toUpperCase();if(serviceCode!==null&&!/^[A-Z][A-Z0-9_]*(?:\.[A-Z][A-Z0-9_]*)*$/u.test(serviceCode))throw new TypeError('YXX_INPUT_INVALID');
  if(typeof input.impact_scope!=='string'||!IMPACTS.has(input.impact_scope))throw new TypeError('YXX_INPUT_INVALID');
  const department=optionalText(input.reported_department_text,YXX_WEB_LIMITS.department);
  const extension=input.extension===null?null:cleanText(input.extension,YXX_WEB_LIMITS.extension);if(extension!==null&&!/^[0-9][0-9 -]{0,19}$/u.test(extension))throw new TypeError('YXX_INPUT_INVALID');
  return Object.freeze({schema_version:1,client_command_id:(input.client_command_id as string).toLowerCase(),description,location:Object.freeze({text:locationText,unknown:(input.location as RawObject).unknown as boolean}),service_code:serviceCode,impact_scope:input.impact_scope as YxxRequestInput['impact_scope'],reported_department_text:department,extension});
}

export function parseYxxInitialRequestInput(value:unknown):YxxInitialRequestInput{
  return value!==null&&typeof value==='object'&&'schema_version' in value&&value.schema_version===2?parseH5RequestInput(value):parseYxxRequestInput(value);
}

function initialDescription(input:YxxInitialRequestInput):string{
  return input.description??(input.schema_version===2&&input.intent==='CONTACT_REQUEST'?'请主动联系我处理故障':'已提交现场材料，请协助处理故障');
}

export function parseYxxSupplementInput(value:unknown):YxxSupplementInput{
  const input=snapshotP2016(value) as RawObject | null;
  if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).some(key=>!['schema_version','client_command_id','expected_input_revision','text'].includes(key))||input.schema_version!==1)throw new TypeError('YXX_INPUT_INVALID');
  uuidP2016(input.client_command_id);if(typeof input.expected_input_revision!=='string'||!/^[1-9][0-9]*$/u.test(input.expected_input_revision))throw new TypeError('YXX_INPUT_INVALID');
  return Object.freeze({schema_version:1,client_command_id:(input.client_command_id as string).toLowerCase(),expected_input_revision:input.expected_input_revision,text:cleanText(input.text,YXX_WEB_LIMITS.supplement)});
}

function safeTicket(row:TicketSummaryRow){return row?.ticket_no?Object.freeze({ticket_no:row.ticket_no,status:row.ticket_status??row.status,updated_at:row.ticket_updated_at?String(row.ticket_updated_at):row.updated_at?String(row.updated_at):undefined}):null;}
function localEpoch(value:unknown){try{return String(shanghaiLocalToEpochMs(String(value)));}catch{return '0';}}
function displayStatus(row:RequestStatusRow){
  if(row.pilot_ticket_id)return 'TICKET_CREATED';
  if(row.input_revision!==row.processed_revision)return 'RECEIVED_PROCESSING';
  if(row.status==='WAITING_DESCRIPTION')return 'WAITING_FOR_DETAILS';
  if(row.status==='WAITING_REVIEW'||row.status==='WAITING_TRIAGE'||row.review_id)return 'UNDER_REVIEW';
  if(row.status==='DISMISSED'||row.status==='COMPLETED')return 'NOT_SERVICE';
  return 'RECEIVED_PROCESSING';
}
function timelineItem(row:Pick<TimelineRow,'event_type'|'payload'|'occurred_at'|'ticket_no'|'ticket_status'|'ticket_updated_at'|'event_source'>){
  if(row.event_source==='TICKET'){
    const eventType=row.event_type==='ticket.created'?'TICKET_CREATED':'TICKET_UPDATED';
    const ticket=row.ticket_no?{ticket_no:row.ticket_no,status:row.ticket_status,updated_at:String(row.ticket_updated_at)}:null;
    const completion=row.payload?.staff_completion_summary;
    // These updates can share the same new_status as a start or even leave it unchanged.
    // Only constant public descriptions are projected here, never the waiting reason or note.
    const summary=typeof completion==='string'&&completion.trim()&&completion.length<=500?'工作人员已完成本轮处理：'+completion
      :eventType==='TICKET_CREATED'?'工单已创建'
      :row.event_type==='ticket.resumed'?'已恢复处理'
      :row.event_type==='ticket.information_added'?'工单资料已更新'
      :'工单状态已更新';
    return {event_type:eventType,occurred_at:String(row.occurred_at),occurred_epoch_ms:localEpoch(row.occurred_at),summary,ticket};
  }
  const terminalStatus=row.payload?.new_status;
  const eventType=terminalStatus==='DISMISSED'?'NOT_SERVICE':terminalStatus==='COMPLETED'?'NOT_SERVICE'
    :terminalStatus==='WAITING_DESCRIPTION'?'WAITING_FOR_DETAILS':terminalStatus==='WAITING_TRIAGE'?'UNDER_REVIEW'
      :row.event_type==='intake.web_received'?'REQUEST_ACCEPTED'
    :row.event_type==='intake.web_supplement_added'?'SUPPLEMENT_ACCEPTED'
      :row.event_type==='intake.description_requested'?'WAITING_FOR_DETAILS'
        :row.event_type==='intake.manual_review_required'?'UNDER_REVIEW'
          :row.event_type==='intake.ticket_created'?'TICKET_CREATED':'PROCESSING';
  const ticket=eventType==='TICKET_CREATED'&&row.ticket_no?{ticket_no:row.ticket_no,status:row.ticket_status,updated_at:String(row.ticket_updated_at)}:null;
  const summary=eventType==='REQUEST_ACCEPTED'?'报修已收到':eventType==='SUPPLEMENT_ACCEPTED'?'补充说明已收到':eventType==='WAITING_FOR_DETAILS'?'需要补充故障现象':eventType==='UNDER_REVIEW'?'正在人工审核':eventType==='TICKET_CREATED'?'工单已创建':eventType==='NOT_SERVICE'?'不属于报修范围':'报修正在处理中';
  return {event_type:eventType,occurred_at:String(row.occurred_at),occurred_epoch_ms:localEpoch(row.occurred_at),summary,ticket};
}
function publicDetail(row:DetailRow){
  const created=String(row.created_at),updated=String(row.updated_at);
  const supplements=Array.isArray(row.supplement_items)?row.supplement_items.map(item=>({input_revision:String(item.input_revision),text:typeof item.text==='string'?item.text:null})):[];
  return Object.freeze({request_ref:row.request_ref,intake_no:row.intake_no,source_kind:'WEB_REQUEST',input_revision:String(row.input_revision),processed_revision:String(row.processed_revision),display_status:displayStatus(row),needs_action:row.needs_action??null,safe_description:row.safe_description,supplements,safe_location:row.safe_location??null,created_at:created,created_epoch_ms:localEpoch(created),updated_at:updated,updated_epoch_ms:localEpoch(updated),ticket:safeTicket(row),safe_clarification:row.safe_clarification??null,can_supplement:BigInt(row.input_revision)<BigInt(YXX_WEB_LIMITS.window)&&!['COMPLETED','DISMISSED'].includes(row.ticket_status??'')&&row.revoked_at===null});
}
function cursorToken(payload:unknown,secret:string){const data=Buffer.from(JSON.stringify(payload),'utf8').toString('base64url');return data+'.'+createHmac('sha256',secret).update(data).digest('base64url');}
function decodeCursor(value:unknown,secret:string,scopeHash:string){if(typeof value!=='string'||value.length>2048)throw new TypeError('YXX_CURSOR_INVALID');const parts=value.split('.');if(parts.length!==2||!parts[0]||!parts[1])throw new TypeError('YXX_CURSOR_INVALID');const [data,signature]=parts as [string,string];const expected=createHmac('sha256',secret).update(data).digest('base64url');const a=Buffer.from(signature),b=Buffer.from(expected);if(a.length!==b.length||!timingSafeEqual(a,b))throw new TypeError('YXX_CURSOR_INVALID');let parsed: {scope_hash?:unknown;created_at?:unknown;id?:unknown};try{parsed=JSON.parse(Buffer.from(data,'base64url').toString('utf8'));}catch{throw new TypeError('YXX_CURSOR_INVALID');}if(parsed.scope_hash!==scopeHash||typeof parsed.created_at!=='string'||typeof parsed.id!=='string')throw new TypeError('YXX_CURSOR_INVALID');return parsed;}
function timelineKey(row:Pick<TimelineRow,'occurred_at'|'source_rank'|'source_id'|'source_ordinal'|'event_source'|'timeline_ordinal'>){return {occurred_at:String(row.occurred_at),source_rank:Number(row.source_rank),source_id:String(row.source_id),source_ordinal:Number(row.source_ordinal),event_source:row.event_source,timeline_ordinal:Number(row.timeline_ordinal)};}
function compareTimeline(left:ReturnType<typeof timelineKey>,right:ReturnType<typeof timelineKey>){return left.occurred_at<right.occurred_at?-1:left.occurred_at>right.occurred_at?1:left.source_rank!==right.source_rank?left.source_rank-right.source_rank:left.source_id<right.source_id?-1:left.source_id>right.source_id?1:0;}
function validOrdinalRanges(value:unknown):value is [number,number][]{return Array.isArray(value)&&value.length<=128&&value.every(range=>Array.isArray(range)&&range.length===2&&Number.isSafeInteger(range[0])&&Number.isSafeInteger(range[1])&&range[0]>=1&&range[1]>=range[0]);}
function ordinalState(base:number,ranges:[number,number][]|undefined,rows:number[]){
  const merged:[number,number][]=[...(ranges??[]).map(range=>[Number(range[0]),Number(range[1])] as [number,number])];
  for(const ordinal of rows)if(Number.isSafeInteger(Number(ordinal))&&Number(ordinal)>base)merged.push([Number(ordinal),Number(ordinal)]);
  merged.sort((left,right)=>left[0]-right[0]||left[1]-right[1]);
  const compact:[number,number][]=[];for(const range of merged){const last=compact.at(-1);if(last&&range[0]<=last[1]+1)last[1]=Math.max(last[1],range[1]);else compact.push(range);}
  let high=base;while(compact[0]&&compact[0][0]<=high+1){high=Math.max(high,(compact.shift() as [number,number])[1]);}
  return {high,ranges:compact};
}
function expandOrdinalRanges(ranges:[number,number][]|undefined){const values=[];for(const [start,end] of ranges??[])for(let ordinal=start;ordinal<=end;ordinal+=1)values.push(ordinal);return values;}

export function createYxxSelfServiceStore({pool,supplementNotifications=null,scopeSecret='yxx-self-service-cursor-secret',now=()=>String(Date.now()),retentionMs=30*24*60*60*1000,h5Enabled=false,onBindMedia=null}:YxxStoreOptions={} as YxxStoreOptions){
  if(!pool?.connect||typeof scopeSecret!=='string'||Buffer.byteLength(scopeSecret)<16)throw new TypeError('YXX_STORE_CONFIG_INVALID');
  const commandScope=(scope:YxxStoreScope)=>ensureHash(scope.scopeHash??scope.canonical_reporter_binding);
  const stamp=()=>stampP2016(now);
  function notFound():never{throw Object.assign(new Error('YXX_NOT_FOUND'),{code:'YXX_NOT_FOUND',status:404});}
  async function lockRequest(tx:PostgresTransaction,owner:unknown[],mode:'SHARE'|'NO KEY UPDATE'){
    return await lockWebRequest(tx,owner,mode,mode==='SHARE'?'source':'nonterminal-ticket')??notFound();
  }
  async function acceptInTransaction({notificationRecipient,scope,input,kind='SUBMIT',requestRef:nullRef=null,transaction:tx,onNewCommand=null,onBeforeCommit=null}:YxxStoreCommand & {transaction:PostgresTransaction}):Promise<YxxAcceptResult>{
    if(!scope||kind!=='SUBMIT'&&kind!=='SUPPLEMENT')throw new TypeError('YXX_INPUT_INVALID');if(typeof scope.sourceCorpScope!=='string'||scope.sourceCorpScope.length<1||scope.sourceCorpScope.length>128||typeof scope.sourceAppScope!=='string'||scope.sourceAppScope.length<1||scope.sourceAppScope.length>128)throw new TypeError('YXX_SCOPE_INVALID');const value=kind==='SUBMIT'?parseYxxInitialRequestInput(input):parseYxxSupplementInput(input);if(value.schema_version===2&&!h5Enabled)h5Fail('YXX_MEMBER_WRITE_DISABLED',403);if(kind==='SUPPLEMENT')requestRef(nullRef);const scopeHash=commandScope(scope);const commandHash=hashP2016({kind,request_ref:kind==='SUPPLEMENT'?nullRef:null,schema_version:value.schema_version,...value as Omit<typeof value,'schema_version'>});
      const beforeCommit=async(payload:YxxCommandHookInput)=>{if(onBeforeCommit===null)return;if(typeof onBeforeCommit!=='function'||await onBeforeCommit(payload)!==true){const error=new Error('YXX_AUTH_RECHECK_FAILED') as Error & {code:string;status?:number};error.code='YXX_AUTH_RECHECK_FAILED';throw error;}};
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',[scopeHash+':'+value.client_command_id]);
      const target=(await tx.query<{id:string;result_intake_id:string;result_request_ref:string}>(`SELECT id,result_intake_id,result_request_ref FROM intake.web_command_receipt
        WHERE scope_hash=$1 AND client_command_id=$2::uuid`,[scopeHash,value.client_command_id])).rows[0];
      if(target){
        const lockedId=await lockRequest(tx,[target.result_request_ref,scopeHash,scope.sourceCorpScope,scope.sourceAppScope],'SHARE');
        if(lockedId!==target.result_intake_id)notFound();
        const row=(await tx.query<ReceiptRow>(`SELECT r.id::text,r.command_hash,r.result_intake_id::text,r.result_request_ref,r.accepted_revision,to_char(r.accepted_at,'YYYY-MM-DD HH24:MI:SS') AS accepted_at,r.accepted_epoch_ms::text,i.intake_no
          FROM intake.web_command_receipt r JOIN intake.service_intake i ON i.id=r.result_intake_id
          WHERE r.id=$1::uuid AND r.scope_hash=$2 AND r.client_command_id=$3::uuid AND r.result_intake_id=$4::uuid AND r.result_request_ref=$5 FOR UPDATE OF r`,
          [target.id,scopeHash,value.client_command_id,lockedId,target.result_request_ref])).rows[0];if(!row)notFound();
        const active=await tx.query<BindingRow>(`SELECT b.canonical_reporter_binding,b.source_corp_scope,b.source_app_scope,b.revoked_at,b.retention_until_epoch_ms::text AS binding_retention_epoch_ms,i.retention_until_epoch_ms::text AS intake_retention_epoch_ms
          FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id
         WHERE b.intake_id=$1::uuid AND LEAST(b.retention_until_epoch_ms,i.retention_until_epoch_ms)>platform.physical_epoch_ms()`,[row.result_intake_id]);const binding=(active.rows[0] as BindingRow),current=stamp();if(active.rowCount!==1||binding.canonical_reporter_binding!==scopeHash||binding.source_corp_scope!==(scope.sourceCorpScope)||binding.source_app_scope!==(scope.sourceAppScope)||binding.revoked_at!==null||binding.binding_retention_epoch_ms===null||binding.intake_retention_epoch_ms===null||BigInt(binding.binding_retention_epoch_ms)<=BigInt(current.epoch)||BigInt(binding.intake_retention_epoch_ms)<=BigInt(current.epoch)){const error=new Error('YXX_NOT_FOUND') as Error & {code:string;status?:number};error.code='YXX_NOT_FOUND';error.status=404;throw error;}if(row.command_hash!==commandHash){const error=new Error('YXX_COMMAND_CONFLICT') as Error & {code:string;status?:number};error.code='YXX_COMMAND_CONFLICT';error.status=409;throw error;}const receipt:YxxCommandReceipt={client_command_id:value.client_command_id,status:'ACCEPTED',request_ref:row.result_request_ref,intake_no:row.intake_no??null,accepted_revision:String(row.accepted_revision),accepted_at:String(row.accepted_at),accepted_epoch_ms:String(row.accepted_epoch_ms)};await beforeCommit({scope,value,kind,transaction:tx,replayed:true,receipt});return {replayed:true,receipt};}
      if(onNewCommand!==null){if(typeof onNewCommand!=='function')throw new TypeError('YXX_INPUT_INVALID');if(await onNewCommand({scope,value,kind,transaction:tx})!==true){const error=new Error('YXX_MEMBER_QUOTA_EXCEEDED') as Error & {code:string;status?:number};error.code='YXX_MEMBER_QUOTA_EXCEEDED';error.status=429;throw error;}}
      const current=stamp(),retentionEpoch=String(BigInt(current.epoch)+BigInt(retentionMs)),retentionLocal=formatEpochMsToShanghaiLocal(retentionEpoch),receiptId=randomUUID();let intakeId:string,requestRefValue:string|null=nullRef,revision=1;
      if(kind==='SUBMIT'){
        intakeId=randomUUID();requestRefValue=opaqueRef();
        await tx.query(`INSERT INTO intake.service_intake(id,intake_no,source_channel,source_provider,source_bot_id,source_chat_type,source_chat_id,reporter_wecom_userid,
          explicit_aggregation_boundary,privacy_class,retention_until,request_type,summary,reported_department_id,reported_location_text,status,primary_message_id,message_count,last_message_at,version,created_at,updated_at,primary_web_submission_id,source_app_scope,canonical_reporter_binding)
          VALUES($1::uuid,'INT-'||to_char($2::timestamp without time zone,'YYYYMMDD')||'-'||lpad(nextval('intake.service_intake_number_seq')::text,4,'0'),'PORTAL','YIXIAOXIU_WEB',NULL,NULL,NULL,NULL,FALSE,'PERSONAL',$3::timestamp without time zone,'SERVICE_REQUEST',LEFT($8,500),NULL,$4,'RECEIVED',NULL,1,$2::timestamp without time zone,1,$2::timestamp without time zone,$2::timestamp without time zone,$5::uuid,$6,$7)`,[intakeId,current.local,retentionLocal,(value as YxxInitialRequestInput).location.text,randomUUID(),scope.sourceAppScope,scopeHash,initialDescription(value as YxxInitialRequestInput)]);
        const primary=((await tx.query<{primary_web_submission_id:string}>('SELECT primary_web_submission_id::text FROM intake.service_intake WHERE id=$1::uuid FOR UPDATE',[intakeId])).rows[0] as { primary_web_submission_id: string; }).primary_web_submission_id;
        await tx.query(`INSERT INTO intake.contact_journey(id,creation_key,origin_intake_id,entry_mode,origin_channel,current_channel,source_app_scope,reporter_identity_hash,profile_resolution_status,profile_snapshot,profile_snapshot_hash,status,evaluation_due_at,evaluation_due_epoch_ms,reported_at,last_activity_at,privacy_class,retention_until,retention_until_epoch_ms)
          VALUES($1::uuid,$2,$3::uuid,'APP_WEB_SELF_SERVICE','PORTAL','PORTAL',$4,$5,'NOT_REQUIRED',$6::jsonb,$7,'OPEN',$8::timestamp without time zone,$9::bigint,$10::timestamp without time zone,$10,'PERSONAL',$11::timestamp without time zone,$12::bigint)`,[randomUUID(),'web:'+intakeId,intakeId,scope.sourceAppScope,scopeHash,JSON.stringify({source:'YIXIAOXIU_WEB'}),hashP2016({source:'YIXIAOXIU_WEB'}),current.local,current.epoch,current.local,retentionLocal,retentionEpoch]);
        if(notificationRecipient){const recipient=boundApplicationRecipient(notificationRecipient);
          if(applicationRecipientProof(scopeSecret,scope,recipient.member_id)!==recipient.proof_ref||Math.abs(Date.now()-Number(recipient.verified_epoch_ms))>5000)throw Error('YXX_NOTIFICATION_RECIPIENT_INVALID');
          await tx.query(`INSERT INTO intake.web_request_binding(intake_id,request_ref,source_corp_scope,source_app_scope,canonical_reporter_binding,proof_ref,input_revision,processed_revision,next_attempt_epoch_ms,retention_until,retention_until_epoch_ms,notify_recipient_id,notify_identity_namespace,notify_proof_ref,notify_verified_epoch_ms)
            VALUES($1::uuid,$2,$3,$4,$5,$6,1,0,$7::bigint,$8::timestamp without time zone,$9::bigint,$10,$11,$12,$13::bigint)`,
            [intakeId,requestRefValue,scope.sourceCorpScope,scope.sourceAppScope,scopeHash,scope.proofRef??null,current.epoch,retentionLocal,retentionEpoch,recipient.member_id,recipient.namespace,recipient.proof_ref,recipient.verified_epoch_ms]);
        }else await tx.query(`INSERT INTO intake.web_request_binding(intake_id,request_ref,source_corp_scope,source_app_scope,canonical_reporter_binding,proof_ref,input_revision,processed_revision,next_attempt_epoch_ms,retention_until,retention_until_epoch_ms)
          VALUES($1::uuid,$2,$3,$4,$5,$6,1,0,$7::bigint,$8::timestamp without time zone,$9::bigint)`,[intakeId,requestRefValue,scope.sourceCorpScope,scope.sourceAppScope,scopeHash,scope.proofRef??null,current.epoch,retentionLocal,retentionEpoch]);
        await tx.query(`INSERT INTO intake.web_command_receipt(id,scope_hash,client_command_id,command_kind,command_hash,schema_version,accepted_revision,status,accepted_at,accepted_epoch_ms,created_at)
          VALUES($1::uuid,$2,$3::uuid,$4,$5,$8,1,'ACCEPTED',$6::timestamp without time zone,$7::bigint,$6::timestamp without time zone)`,[receiptId,scopeHash,value.client_command_id,kind,commandHash,current.local,current.epoch,value.schema_version]);
        await tx.query(`INSERT INTO intake.web_submission(id,intake_id,command_receipt_id,kind,input_revision,sequence_no,safe_content,canonical_content_hash,canonical_reporter_binding,received_at,received_epoch_ms,retention_until,retention_until_epoch_ms)
          VALUES($1::uuid,$2::uuid,$3::uuid,'SUBMIT',1,1,$4::jsonb,$5,$6,$7::timestamp without time zone,$8::bigint,$9::timestamp without time zone,$10::bigint)`,[primary,intakeId,receiptId,JSON.stringify(value),hashP2016(value),scopeHash,current.local,current.epoch,retentionLocal,retentionEpoch]);
        if(value.schema_version===2&&value.media_refs.length){if(!onBindMedia)h5Fail('YXX_UNAVAILABLE',503);await onBindMedia({transaction:tx,scope,refs:value.media_refs,intakeId,submissionId:primary,requestRef:requestRefValue,retentionUntilEpochMs:retentionEpoch});}
        const journey=((await tx.query<{id:string}>('SELECT id::text FROM intake.contact_journey WHERE origin_intake_id=$1::uuid',[intakeId])).rows[0] as { id: string; }).id;
        await tx.query(`INSERT INTO intake.channel_leg(journey_id,leg_ordinal,leg_type,source_intake_id,web_submission_id,provider_context_hash,channel_identity_hash,reporter_identity_hash,opened_at)
          VALUES($1::uuid,1,'WEB_FORM',$2::uuid,$3::uuid,$4,$5,$6,$7::timestamp without time zone)`,[journey,intakeId,primary,textHashP2016('YIXIAOXIU_WEB'),textHashP2016(scope.sourceAppScope),scopeHash,current.local]);
        await tx.query(`INSERT INTO intake.service_intake_event(event_type,intake_id,aggregate_version,event_ordinal,occurred_at,trace_id,payload)
          VALUES('intake.web_received',$1::uuid,1,1,$2::timestamp without time zone,$3::text,$4::jsonb)`,[intakeId,current.local,receiptId,JSON.stringify({source_kind:'WEB_REQUEST',input_revision:'1'})]);
        await tx.query('UPDATE intake.service_intake SET primary_web_submission_id=$2::uuid WHERE id=$1::uuid',[intakeId,primary]);
        await tx.query('UPDATE intake.web_command_receipt SET result_intake_id=$2::uuid,result_request_ref=$3 WHERE id=$1::uuid',[receiptId,intakeId,requestRefValue]);
        const intake=((await tx.query<{intake_no:string}>('SELECT intake_no FROM intake.service_intake WHERE id=$1::uuid',[intakeId])).rows[0] as { intake_no: string; });
        const receipt:YxxCommandReceipt={client_command_id:value.client_command_id,status:'ACCEPTED',request_ref:requestRefValue as string,intake_no:intake.intake_no,accepted_revision:'1',accepted_at:current.local,accepted_epoch_ms:current.epoch};
        await beforeCommit({scope,value,kind,transaction:tx,replayed:false,receipt});
        return {replayed:false,receipt};
      }
      requestRefValue=requestRef(nullRef);
      const owner=[requestRefValue,scopeHash,scope.sourceCorpScope,scope.sourceAppScope];
      const lockedId=await lockRequest(tx,owner,'NO KEY UPDATE');
      const locked=await tx.query<LockedRequestRow>(`SELECT b.intake_id::text,b.input_revision,b.retention_until,LEAST(b.retention_until_epoch_ms,i.retention_until_epoch_ms,
          (SELECT min(s.retention_until_epoch_ms) FROM intake.web_submission s WHERE s.intake_id=i.id),
          (SELECT min(j.retention_until_epoch_ms) FROM intake.contact_journey j WHERE j.origin_intake_id=i.id))::text AS original_epoch,i.intake_no,i.pilot_ticket_id::text,i.status,t.status AS ticket_status
        FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id LEFT JOIN pilot_ticket.ticket t ON t.id=i.pilot_ticket_id WHERE ${bindingScope}
        AND i.id=$5::uuid AND b.retention_until_epoch_ms>platform.physical_epoch_ms() AND i.retention_until_epoch_ms>platform.physical_epoch_ms() AND (t.status IS NULL OR t.status NOT IN ('COMPLETED','DISMISSED'))`,[...owner,lockedId]);
      if(locked.rowCount!==1){const error=new Error('YXX_NOT_FOUND') as Error & {code:string;status?:number};error.code='YXX_NOT_FOUND';error.status=404;throw error;}
      const row=(locked.rows[0] as LockedRequestRow);if(BigInt((value as YxxSupplementInput).expected_input_revision)!==BigInt(row.input_revision)){const error=new Error('YXX_VERSION_CONFLICT') as Error & {code:string;status?:number};error.code='YXX_VERSION_CONFLICT';error.status=409;throw error;}if(BigInt(row.input_revision)>=BigInt(YXX_WEB_LIMITS.window)){const error=new Error('YXX_LIMIT_EXCEEDED') as Error & {code:string;status?:number};error.code='YXX_LIMIT_EXCEEDED';error.status=413;throw error;}
      revision=Number(row.input_revision)+1;intakeId=row.intake_id;
      await tx.query(`INSERT INTO intake.web_command_receipt(id,scope_hash,client_command_id,command_kind,command_hash,schema_version,accepted_revision,status,accepted_at,accepted_epoch_ms,created_at,result_intake_id,result_request_ref)
        VALUES($1::uuid,$2,$3::uuid,'SUPPLEMENT',$4,1,$5,'ACCEPTED',$6::timestamp without time zone,$7::bigint,$6::timestamp without time zone,$8::uuid,$9)`,[receiptId,scopeHash,value.client_command_id,commandHash,revision,current.local,current.epoch,intakeId,requestRefValue]);
      const prior=await tx.query<{epoch:string}>('SELECT retention_until_epoch_ms::text AS epoch FROM intake.web_submission WHERE intake_id=$1 ORDER BY id FOR NO KEY UPDATE',[intakeId]);
      const deadline=(await tx.query<{epoch:string}>(`SELECT LEAST($1::bigint,min(epoch))::text AS epoch FROM unnest($2::bigint[]) AS epochs(epoch)`,[row.original_epoch,prior.rows.map(row=>row.epoch)])).rows[0];
      if(!deadline||prior.rowCount!==Number(row.input_revision))notFound();
      const stillRetained=async()=>{if(!(await tx.query('SELECT 1 WHERE $1::bigint>platform.physical_epoch_ms()',[deadline.epoch])).rowCount)notFound();};
      await stillRetained();
      const submissionId=randomUUID();await tx.query(`INSERT INTO intake.web_submission(id,intake_id,command_receipt_id,kind,input_revision,sequence_no,safe_content,canonical_content_hash,canonical_reporter_binding,received_at,received_epoch_ms,retention_until,retention_until_epoch_ms)
        VALUES($1::uuid,$2::uuid,$3::uuid,'SUPPLEMENT',$4,$4,$5::jsonb,$6,$7,$8::timestamp without time zone,$9::bigint,$10::timestamp without time zone,$11::bigint)`,[submissionId,intakeId,receiptId,revision,JSON.stringify(value),hashP2016(value),scopeHash,current.local,current.epoch,retentionLocal,retentionEpoch]);
      await tx.query(`UPDATE intake.web_submission SET retention_until=$2::timestamp without time zone,
        retention_until_epoch_ms=$3::bigint WHERE intake_id=$1::uuid`,[intakeId,retentionLocal,retentionEpoch]);
      await tx.query(`UPDATE intake.web_request_binding SET input_revision=$2,updated_at=$3::timestamp without time zone,
        next_attempt_epoch_ms=$4::bigint,retention_until=$5::timestamp without time zone,retention_until_epoch_ms=$6::bigint
        WHERE intake_id=$1::uuid`,[intakeId,revision,current.local,current.epoch,retentionLocal,retentionEpoch]);
      const intakeUpdate=await tx.query<{version:number}>(`UPDATE intake.service_intake SET summary=LEFT(COALESCE(summary,'') || E'\\n' || $3,500),
        retention_until=$4::timestamp without time zone,retention_until_epoch_ms=$5::bigint,
        updated_at=$2::timestamp without time zone,version=version+1 WHERE id=$1::uuid RETURNING version`,[intakeId,current.local,(value as YxxSupplementInput).text,retentionLocal,retentionEpoch]);
      await tx.query(`UPDATE intake.contact_journey SET retention_until=$2::timestamp without time zone,
        retention_until_epoch_ms=$3::bigint,updated_at=GREATEST(created_at,$4::timestamp without time zone)
        WHERE origin_intake_id=$1::uuid`,[intakeId,retentionLocal,retentionEpoch,current.local]);
      const aggregateVersion=(intakeUpdate.rows[0] as { version: number; })?.version;
      const eventCount=((await tx.query<{n:number}>('SELECT COALESCE(max(event_ordinal),0)+1 AS n FROM intake.service_intake_event WHERE intake_id=$1::uuid',[intakeId])).rows[0] as { n: number; }).n;
      await tx.query(`INSERT INTO intake.service_intake_event(event_type,intake_id,aggregate_version,event_ordinal,occurred_at,trace_id,payload)
        VALUES('intake.web_supplement_added',$1::uuid,$2,$3,$4::timestamp without time zone,$5,$6::jsonb)`,[intakeId,aggregateVersion,eventCount, current.local,receiptId,JSON.stringify({source_kind:'WEB_REQUEST',input_revision:String(revision)})]);
      const receipt:YxxCommandReceipt={client_command_id:value.client_command_id,status:'ACCEPTED',request_ref:requestRefValue as string,intake_no:row.intake_no,accepted_revision:String(revision),accepted_at:current.local,accepted_epoch_ms:current.epoch};
      if(supplementNotifications?.enabled)await projectSupplementNotification(tx,supplementNotifications,'SUPPLEMENT_RECEIVED',submissionId);
      await beforeCommit({scope,value,kind,transaction:tx,replayed:false,receipt});await stillRetained();
      return {replayed:false,receipt};
  }
  async function accept(args:YxxStoreCommand){
    if(args?.transaction)return acceptInTransaction(args as YxxStoreCommand & {transaction:PostgresTransaction});
    return transactionP2016(pool,transaction=>acceptInTransaction({...args,transaction}));
  }
  async function getRequest({scope,requestRef:ref}:YxxStoreRead){const scopeHash=commandScope(scope);requestRef(ref);return transactionP2016(pool,async tx=>{
    const owner=[ref,scopeHash,scope.sourceCorpScope,scope.sourceAppScope],lockedId=await lockRequest(tx,owner,'SHARE');
    const q=await tx.query<DetailRow>(`SELECT b.request_ref,b.input_revision,b.processed_revision,b.revoked_at,i.intake_no,i.status,i.pilot_ticket_id::text,to_char(i.created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at,to_char(i.updated_at,'YYYY-MM-DD HH24:MI:SS') AS updated_at,web.safe_description,web.safe_location,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('input_revision',s.input_revision::text,'text',s.safe_content->>'text') ORDER BY s.input_revision) FROM intake.web_submission s WHERE s.intake_id=i.id AND s.kind='SUPPLEMENT' AND s.retention_until_epoch_ms>platform.physical_epoch_ms()),'[]'::jsonb) AS supplement_items,
      t.ticket_no,t.status AS ticket_status,to_char(t.updated_at,'YYYY-MM-DD HH24:MI:SS') AS ticket_updated_at,EXISTS (SELECT 1 FROM intake.manual_review_item r WHERE r.service_intake_id=i.id AND r.status='PENDING') AS has_pending_review FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id LEFT JOIN LATERAL (SELECT s.safe_content->>'description' AS safe_description,CASE WHEN (s.safe_content->'location'->>'unknown')::boolean THEN NULL ELSE s.safe_content->'location'->>'text' END AS safe_location FROM intake.web_submission s WHERE s.intake_id=i.id AND s.kind='SUBMIT' AND s.retention_until_epoch_ms>platform.physical_epoch_ms() ORDER BY s.input_revision LIMIT 1) web ON TRUE LEFT JOIN pilot_ticket.ticket t ON t.id=i.pilot_ticket_id WHERE ${bindingScope} AND i.id=$5::uuid AND b.retention_until_epoch_ms>platform.physical_epoch_ms() AND i.retention_until_epoch_ms>platform.physical_epoch_ms()`,[...owner,lockedId]);if(q.rowCount!==1){const e=new Error('YXX_NOT_FOUND') as Error & {code:string;status?:number};e.code='YXX_NOT_FOUND';e.status=404;throw e;}const row=(q.rows[0] as DetailRow);return publicDetail({...row,review_id:row.has_pending_review?'pending':null,safe_description:row.safe_description??'',safe_location:row.safe_location,ticket:row.ticket_no?{ticket_no:row.ticket_no,status:row.ticket_status,updated_at:row.ticket_updated_at}:null});});}
  async function listMyReports({scope,limit=20,cursor=null}:YxxStoreRead={} as YxxStoreRead){const scopeHash=commandScope(scope);if(!Number.isInteger(limit)||limit<1||limit>YXX_WEB_LIMITS.list)throw new TypeError('YXX_LIMIT_INVALID');const after=cursor===null||cursor===undefined?null:decodeCursor(cursor,scopeSecret,scopeHash);return transactionP2016(pool,async tx=>{const args:unknown[]=[scopeHash,scope.sourceCorpScope,scope.sourceAppScope,limit+1];let where='b.canonical_reporter_binding=$1 AND b.source_corp_scope=$2 AND b.source_app_scope=$3 AND b.revoked_at IS NULL AND b.retention_until>platform.local_now() AND i.retention_until>platform.local_now()';if(after){where+=' AND (b.created_at,b.intake_id)<($5::timestamp without time zone,$6::uuid)';args.push(after.created_at,after.id);}const q=await tx.query<ListRow>(`SELECT b.request_ref,b.intake_id::text AS id,i.intake_no,to_char(b.created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at,i.pilot_ticket_id::text,to_char(t.updated_at,'YYYY-MM-DD HH24:MI:SS') AS ticket_updated_at,t.ticket_no,t.status AS ticket_status,i.status,b.input_revision,b.processed_revision FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id LEFT JOIN pilot_ticket.ticket t ON t.id=i.pilot_ticket_id WHERE ${where} ORDER BY b.created_at DESC,b.intake_id DESC LIMIT $4`,args);const rows=q.rows.slice(0,limit);const items=rows.map(row=>({kind:'WEB_REQUEST',ref:row.request_ref,display_status:displayStatus(row),created_at:String(row.created_at),created_epoch_ms:localEpoch(row.created_at),ticket:row.ticket_no?{ticket_no:row.ticket_no,status:row.ticket_status,updated_at:String(row.ticket_updated_at)}:null}));const next=rows.length===limit&&q.rows.length>limit?cursorToken({scope_hash:scopeHash,created_at:String((rows.at(-1) as ListRow).created_at),id:(rows.at(-1) as ListRow).id},scopeSecret):null;return {items,next_cursor:next};});}
  async function timelineCombined(input:YxxStoreRead) {
    return transactionP2016(pool,transaction=>timelineInTransaction({...input,transaction}));
  }
  /** authorizedIntakeId is supplied only by a current-binding read in this same transaction. */
  async function timelineInTransaction({transaction:tx,authorizedIntakeId=null,scope,requestRef:ref,after=null,before=null,cursor=null,limit=50}:YxxStoreRead&{transaction:PostgresTransaction;authorizedIntakeId?:string|null}) {
    const scopeHash=commandScope(scope);requestRef(ref);
    if(after!==null&&before!==null||cursor!==null&&(after!==null||before!==null))throw new TypeError('YXX_CURSOR_INVALID');
    if(!Number.isInteger(limit)||limit<1||limit>YXX_WEB_LIMITS.timeline)throw new TypeError('YXX_LIMIT_INVALID');
      const owner=authorizedIntakeId===null?await tx.query<{intake_id:string}>('SELECT b.intake_id::text FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id WHERE b.request_ref=$1 AND b.canonical_reporter_binding=$2 AND b.source_corp_scope=$3 AND b.source_app_scope=$4 AND b.revoked_at IS NULL AND b.retention_until>platform.local_now() AND i.retention_until>platform.local_now()',[ref,scopeHash,scope.sourceCorpScope,scope.sourceAppScope]):{rowCount:1,rows:[{intake_id:uuidP2016(authorizedIntakeId)}]};
      if(owner.rowCount!==1){const e=new Error('YXX_NOT_FOUND') as Error & {code:string;status?:number};e.code='YXX_NOT_FOUND';e.status=404;throw e;}
      let key:TimelineCursor|null=null,numericBoundary:number|null=null,order='ASC';
       if(cursor){const [data,signature]=cursor.split('.');if(!data||!signature)throw new TypeError('YXX_CURSOR_INVALID');const expected=createHmac('sha256',scopeSecret).update(data).digest('base64url'),a=Buffer.from(signature),b=Buffer.from(expected);if(a.length!==b.length||!timingSafeEqual(a,b))throw new TypeError('YXX_CURSOR_INVALID');try{const parsed:RawObject=JSON.parse(Buffer.from(data,'base64url').toString('utf8'));if(parsed.scope_hash!==scopeHash||parsed.request_ref!==ref||!Number.isSafeInteger(parsed.timeline_ordinal)||(parsed.timeline_ordinal as number)<1||!Number.isInteger(parsed.intake_high_water)||!Number.isInteger(parsed.ticket_high_water)||(parsed.intake_high_water as number)<0||(parsed.ticket_high_water as number)<0||!['ASC','DESC'].includes(parsed.direction as string)||typeof parsed.occurred_at!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/u.test(parsed.occurred_at)||!Number.isInteger(parsed.source_rank)||!Number.isInteger(parsed.source_ordinal)||!['INTAKE','TICKET'].includes(parsed.event_source as string)||typeof parsed.source_id!=='string'||!/^[0-9a-f-]{36}$/iu.test(parsed.source_id)||parsed.intake_gap_ranges!==undefined&&!validOrdinalRanges(parsed.intake_gap_ranges)||parsed.ticket_gap_ranges!==undefined&&!validOrdinalRanges(parsed.ticket_gap_ranges))throw new Error('cursor') as Error & {code:string;status?:number};parsed.intake_gap_ranges=validOrdinalRanges(parsed.intake_gap_ranges)?parsed.intake_gap_ranges:[];parsed.ticket_gap_ranges=validOrdinalRanges(parsed.ticket_gap_ranges)?parsed.ticket_gap_ranges:[];key=parsed as TimelineCursor;order=parsed.direction as string;}catch{throw new TypeError('YXX_CURSOR_INVALID');}}
      else if(after!==null){if(!/^[0-9]+$/u.test(after)||!Number.isSafeInteger(Number(after)))throw new TypeError('YXX_CURSOR_INVALID');numericBoundary=Number(after);}
      else if(before!==null){if(!/^[0-9]+$/u.test(before)||!Number.isSafeInteger(Number(before)))throw new TypeError('YXX_CURSOR_INVALID');numericBoundary=Number(before);order='DESC';}
      const args:unknown[]=[(owner.rows[0] as { intake_id: string; }).intake_id,limit+1,TICKET_TIMELINE_EVENTS];let boundarySql='';
        if(key){const intakeSeen=expandOrdinalRanges(key.intake_gap_ranges),ticketSeen=expandOrdinalRanges(key.ticket_gap_ranges);args.push(key.occurred_at,key.source_rank,key.source_id,key.intake_high_water,key.ticket_high_water,intakeSeen,ticketSeen);boundarySql=order==='ASC'?`WHERE NOT (event_source='INTAKE' AND source_ordinal=ANY($9::integer[])) AND NOT (event_source='TICKET' AND source_ordinal=ANY($10::integer[])) AND ((occurred_at>$4::timestamp without time zone OR (occurred_at=$4::timestamp without time zone AND source_rank>$5::integer) OR (occurred_at=$4::timestamp without time zone AND source_rank=$5::integer AND source_id>$6::text)) OR (event_source='INTAKE' AND source_ordinal>$7) OR (event_source='TICKET' AND source_ordinal>$8))`:`WHERE NOT (event_source='INTAKE' AND source_ordinal=ANY($9::integer[])) AND NOT (event_source='TICKET' AND source_ordinal=ANY($10::integer[])) AND ((event_source='INTAKE' AND source_ordinal<=$7) OR (event_source='TICKET' AND source_ordinal<=$8)) AND (occurred_at<$4::timestamp without time zone OR (occurred_at=$4::timestamp without time zone AND source_rank<$5::integer) OR (occurred_at=$4::timestamp without time zone AND source_rank=$5::integer AND source_id<$6::text))`;}
      else if(numericBoundary!==null){args.push(numericBoundary);boundarySql=order==='ASC'?'WHERE timeline_ordinal>$4':'WHERE timeline_ordinal<$4';}
      const historicalSql=`WITH current_ticket AS (
          SELECT id,ticket_no,status,updated_at FROM pilot_ticket.ticket WHERE source_intake_id=$1::uuid
         ), all_events AS (
           SELECT 'INTAKE'::text AS event_source,e.event_type,e.occurred_at::timestamp without time zone AS occurred_at,
             e.event_ordinal::integer AS source_ordinal,e.event_id::text AS source_id,0::integer AS source_rank
            FROM intake.service_intake_event e LEFT JOIN current_ticket t ON TRUE
           WHERE e.intake_id=$1::uuid AND (e.event_type<>'intake.ticket_created' OR NOT EXISTS (SELECT 1 FROM pilot_ticket.ticket_event te WHERE te.ticket_id=t.id AND te.event_type='ticket.created'))
          UNION ALL
           SELECT 'TICKET'::text AS event_source,te.event_type,te.created_at::timestamp without time zone,
             te.event_ordinal::integer,te.event_id::text,1::integer
            FROM current_ticket t JOIN pilot_ticket.ticket_event te ON te.ticket_id=t.id
           WHERE te.event_type=ANY($3::text[])
         ), annotated AS (
          SELECT all_events.*,
                 COALESCE(MAX(source_ordinal) FILTER (WHERE event_source='INTAKE') OVER (),0)::integer AS intake_high_water,
                  COALESCE(MAX(source_ordinal) FILTER (WHERE event_source='TICKET') OVER (),0)::integer AS ticket_high_water,
                  row_number() OVER (ORDER BY occurred_at,source_rank,source_id)::bigint AS timeline_ordinal
            FROM all_events
        ), page AS MATERIALIZED (
          SELECT * FROM annotated ${boundarySql} ORDER BY occurred_at ${order},source_rank ${order},source_id ${order} LIMIT $2
        )
        SELECT page.event_source,page.event_type,
          CASE WHEN page.event_source='INTAKE' THEN ie.payload ELSE jsonb_build_object('new_status',te.new_status,'staff_completion_summary',
            CASE WHEN te.event_type='ticket.completed' AND te.old_status='IN_PROGRESS' AND te.new_status='COMPLETED'
              AND te.reason_code='STAFF_COMPLETED' AND te.operator_type='PILOT_USER' AND te.internal_note IS NOT NULL
              AND char_length(btrim(te.external_note)) BETWEEN 1 AND 500 THEN te.external_note ELSE NULL END) END AS payload,
          to_char(page.occurred_at,'YYYY-MM-DD HH24:MI:SS') AS occurred_at,source_rank,source_ordinal,source_id,
          intake_high_water,ticket_high_water,timeline_ordinal,t.ticket_no,
          CASE WHEN page.event_source='INTAKE' THEN t.status ELSE te.new_status END AS ticket_status,
          CASE WHEN page.event_source='INTAKE' THEN to_char(t.updated_at,'YYYY-MM-DD HH24:MI:SS') ELSE to_char(te.created_at,'YYYY-MM-DD HH24:MI:SS') END AS ticket_updated_at
        FROM page LEFT JOIN current_ticket t ON TRUE
        LEFT JOIN intake.service_intake_event ie ON page.event_source='INTAKE' AND ie.event_id=page.source_id::uuid
        LEFT JOIN pilot_ticket.ticket_event te ON page.event_source='TICKET' AND te.event_id=page.source_id::uuid
        ORDER BY page.occurred_at ${order},source_rank ${order},source_id ${order}`;
      // Initial pages need only the first N keys from each independently indexed source.
      // Historical pages preserve the global ordinal/high-water windows over keys,
      // materializing only the selected page before reading payloads and safe notes.
      const initialSql=`WITH current_ticket AS (
        SELECT id,ticket_no,status,updated_at FROM pilot_ticket.ticket WHERE source_intake_id=$1::uuid
      ), intake_candidates AS (
        SELECT 'INTAKE'::text AS event_source,e.event_type,e.payload,e.occurred_at::timestamp without time zone AS occurred_at,
          e.event_ordinal::integer AS source_ordinal,e.event_id::text AS source_id,t.ticket_no,t.status AS ticket_status,
          to_char(t.updated_at,'YYYY-MM-DD HH24:MI:SS') AS ticket_updated_at,0::integer AS source_rank
        FROM intake.service_intake_event e LEFT JOIN current_ticket t ON TRUE
        WHERE e.intake_id=$1::uuid AND (e.event_type<>'intake.ticket_created' OR NOT EXISTS(
          SELECT 1 FROM pilot_ticket.ticket_event te WHERE te.ticket_id=t.id AND te.event_type='ticket.created'))
        ORDER BY e.occurred_at,e.event_id LIMIT $2
      ), ticket_candidates AS (
        SELECT 'TICKET'::text AS event_source,te.event_type,jsonb_build_object('new_status',te.new_status,'staff_completion_summary',
          CASE WHEN te.event_type='ticket.completed' AND te.old_status='IN_PROGRESS' AND te.new_status='COMPLETED'
            AND te.reason_code='STAFF_COMPLETED' AND te.operator_type='PILOT_USER' AND te.internal_note IS NOT NULL
            AND char_length(btrim(te.external_note)) BETWEEN 1 AND 500 THEN te.external_note ELSE NULL END) AS payload,
          te.created_at::timestamp without time zone AS occurred_at,te.event_ordinal::integer AS source_ordinal,te.event_id::text AS source_id,
          t.ticket_no,te.new_status AS ticket_status,to_char(te.created_at,'YYYY-MM-DD HH24:MI:SS') AS ticket_updated_at,1::integer AS source_rank
        FROM current_ticket t JOIN pilot_ticket.ticket_event te ON te.ticket_id=t.id WHERE te.event_type=ANY($3::text[])
        ORDER BY te.created_at,te.event_id LIMIT $2
      ), candidates AS (SELECT * FROM intake_candidates UNION ALL SELECT * FROM ticket_candidates),
      high_water AS (SELECT
        COALESCE((SELECT max(e.event_ordinal) FROM intake.service_intake_event e LEFT JOIN current_ticket t ON TRUE WHERE e.intake_id=$1::uuid
          AND (e.event_type<>'intake.ticket_created' OR NOT EXISTS(SELECT 1 FROM pilot_ticket.ticket_event te WHERE te.ticket_id=t.id AND te.event_type='ticket.created'))),0)::integer AS intake_high_water,
        COALESCE((SELECT max(te.event_ordinal) FROM current_ticket t JOIN pilot_ticket.ticket_event te ON te.ticket_id=t.id WHERE te.event_type=ANY($3::text[])),0)::integer AS ticket_high_water)
      SELECT event_source,event_type,payload,to_char(occurred_at,'YYYY-MM-DD HH24:MI:SS') AS occurred_at,source_rank,source_ordinal,source_id,
        intake_high_water,ticket_high_water,row_number() OVER(ORDER BY occurred_at,source_rank,source_id)::bigint AS timeline_ordinal,
        ticket_no,ticket_status,ticket_updated_at FROM candidates CROSS JOIN high_water
      ORDER BY candidates.occurred_at,source_rank,source_id LIMIT $2`;
      const q=await tx.query<TimelineRow>(key===null&&numericBoundary===null?initialSql:historicalSql,args);
      const rows=q.rows.slice(0,limit);if(order==='DESC')rows.reverse();const items=rows.map(timelineItem);
        const next=rows.length===limit&&q.rows.length>limit?(()=>{
          const last=(rows.at(-1) as TimelineRow),previous=key?timelineKey(key):null;
          let boundary=order==='ASC'&&previous?previous:timelineKey(order==='ASC'?last:(rows[0] as TimelineRow));
          if(order==='ASC')for(const row of rows.map(timelineKey))if(compareTimeline(row,boundary)>0)boundary=row;
          const snapshotIntakeHighWater=Number((rows[0] as TimelineRow)?.intake_high_water??key?.intake_high_water??0);
          const snapshotTicketHighWater=Number((rows[0] as TimelineRow)?.ticket_high_water??key?.ticket_high_water??0);
          const intakeBase=order==='DESC'?snapshotIntakeHighWater:Number(key?.intake_high_water??snapshotIntakeHighWater);
          const ticketBase=order==='DESC'?snapshotTicketHighWater:Number(key?.ticket_high_water??snapshotTicketHighWater);
          const intakeState=ordinalState(intakeBase,key?.intake_gap_ranges,rows.filter(row=>row.event_source==='INTAKE').map(row=>Number(row.source_ordinal)));
          const ticketState=ordinalState(ticketBase,key?.ticket_gap_ranges,rows.filter(row=>row.event_source==='TICKET').map(row=>Number(row.source_ordinal)));
          const data=Buffer.from(JSON.stringify({scope_hash:scopeHash,request_ref:ref,timeline_ordinal:boundary.timeline_ordinal,intake_high_water:intakeState.high,ticket_high_water:ticketState.high,intake_gap_ranges:intakeState.ranges,ticket_gap_ranges:ticketState.ranges,direction:order,
            occurred_at:boundary.occurred_at,source_rank:boundary.source_rank,source_ordinal:boundary.source_ordinal,event_source:boundary.event_source,source_id:boundary.source_id}),'utf8').toString('base64url');
          return data+'.'+createHmac('sha256',scopeSecret).update(data).digest('base64url');
        })():null;
      return {items,next_cursor:next};
  }
  async function timeline({scope,requestRef:ref,after=null,before=null,cursor=null,limit=50}:YxxStoreRead={} as YxxStoreRead){const scopeHash=commandScope(scope);requestRef(ref);if(after!==null&&before!==null||cursor!==null&&(after!==null||before!==null))throw new TypeError('YXX_CURSOR_INVALID');if(!Number.isInteger(limit)||limit<1||limit>YXX_WEB_LIMITS.timeline)throw new TypeError('YXX_LIMIT_INVALID');return transactionP2016(pool,async tx=>{const owner=await tx.query<{intake_id:string}>('SELECT b.intake_id::text FROM intake.web_request_binding b JOIN intake.service_intake i ON i.id=b.intake_id WHERE b.request_ref=$1 AND b.canonical_reporter_binding=$2 AND b.source_corp_scope=$3 AND b.source_app_scope=$4 AND b.revoked_at IS NULL AND b.retention_until>platform.local_now() AND i.retention_until>platform.local_now()',[ref,scopeHash,scope.sourceCorpScope,scope.sourceAppScope]);if(owner.rowCount!==1){const e=new Error('YXX_NOT_FOUND') as Error & {code:string;status?:number};e.code='YXX_NOT_FOUND';e.status=404;throw e;}let boundary:number|null=null,order='ASC';if(cursor){const [data,signature]=cursor.split('.');if(!data||!signature)throw new TypeError('YXX_CURSOR_INVALID');const expected=createHmac('sha256',scopeSecret).update(data).digest('base64url'),a=Buffer.from(signature),b=Buffer.from(expected);if(a.length!==b.length||!timingSafeEqual(a,b))throw new TypeError('YXX_CURSOR_INVALID');try{const parsed:RawObject=JSON.parse(Buffer.from(data,'base64url').toString('utf8'));if(parsed.scope_hash!==scopeHash||parsed.request_ref!==ref||!Number.isInteger(parsed.event_ordinal)||!['ASC','DESC'].includes(parsed.direction as string))throw new Error('cursor') as Error & {code:string;status?:number};boundary=parsed.event_ordinal as number;order=parsed.direction as string;}catch{throw new TypeError('YXX_CURSOR_INVALID');}}else if(after!==null){if(!/^[0-9]+$/u.test(after))throw new TypeError('YXX_CURSOR_INVALID');boundary=Number(after);}else if(before!==null){if(!/^[0-9]+$/u.test(before))throw new TypeError('YXX_CURSOR_INVALID');boundary=Number(before);order='DESC';}const args:unknown[]=[(owner.rows[0] as { intake_id: string; }).intake_id,limit+1];let where='e.intake_id=$1::uuid';if(boundary!==null){where+=order==='ASC'?' AND e.event_ordinal>$3':' AND e.event_ordinal<$3';args.push(boundary);}const q=await tx.query<IntakeTimelineRow>(`SELECT e.event_type,e.payload,to_char(e.occurred_at,'YYYY-MM-DD HH24:MI:SS') AS occurred_at,e.event_ordinal,t.ticket_no,t.status AS ticket_status,to_char(t.updated_at,'YYYY-MM-DD HH24:MI:SS') AS ticket_updated_at FROM intake.service_intake_event e LEFT JOIN pilot_ticket.ticket t ON t.source_intake_id=e.intake_id WHERE ${where} ORDER BY e.event_ordinal ${order} LIMIT $2`,args);const rows=q.rows.slice(0,limit);if(order==='DESC')rows.reverse();const items=rows.map(timelineItem);const next=rows.length===limit&&q.rows.length>limit?(()=>{const ordinal=order==='ASC'?(rows.at(-1) as IntakeTimelineRow).event_ordinal:(rows[0] as IntakeTimelineRow).event_ordinal;const data=Buffer.from(JSON.stringify({scope_hash:scopeHash,request_ref:ref,event_ordinal:Number(ordinal),direction:order}),'utf8').toString('base64url');return data+'.'+createHmac('sha256',scopeSecret).update(data).digest('base64url');})():null;return {items,next_cursor:next};});}
  async function command({scope,clientCommandId}:{scope:YxxStoreScope;clientCommandId:unknown}){const scopeHash=commandScope(scope);uuidP2016(clientCommandId);return transactionP2016(pool,async tx=>{const q=await tx.query<YxxCommandReceipt>(`SELECT r.client_command_id::text,r.status,r.result_request_ref AS request_ref,i.intake_no,r.accepted_revision,to_char(r.accepted_at,'YYYY-MM-DD HH24:MI:SS') AS accepted_at,r.accepted_epoch_ms::text FROM intake.web_command_receipt r LEFT JOIN intake.service_intake i ON i.id=r.result_intake_id JOIN intake.web_request_binding b ON b.intake_id=r.result_intake_id WHERE r.scope_hash=$1 AND r.client_command_id=$2::uuid AND r.command_kind IN ('SUBMIT','SUPPLEMENT') AND b.source_corp_scope=$3 AND b.source_app_scope=$4 AND b.revoked_at IS NULL AND b.retention_until>platform.local_now() AND i.retention_until>platform.local_now()`,[scopeHash,clientCommandId,scope.sourceCorpScope,scope.sourceAppScope]);if(q.rowCount!==1){const e=new Error('YXX_NOT_FOUND') as Error & {code:string;status?:number};e.code='YXX_NOT_FOUND';e.status=404;throw e;}return (q.rows[0] as YxxCommandReceipt);});}
  return Object.freeze({accept,acceptInTransaction,getRequest,listMyReports,timeline:timelineCombined,timelineInTransaction,command,parseYxxRequestInput,parseYxxSupplementInput});
}
