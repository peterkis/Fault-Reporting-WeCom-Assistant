import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
import type {WeComAccessTokenProvider} from './p2-g2-wecom-oauth-provider.mjs';
import type {CommunicationSenderResult} from './p2-004-communication-sender-port.mjs';
import {supplementNode,currentSupplementDelivery} from './workbench-supplement-notifications.mjs';
import {convertWorkbenchBotUserId} from './human-workbench-bot-member-admission.mjs';
import {isDeepStrictEqual} from 'node:util';
import {FIRST_HANDLING_EVENT_SQL} from './mvp-notification-policy.mjs';
import {createCommunicationSenderPort,communicationPreSendCheck} from './p2-004-communication-sender-port.mjs';
import {manualIntentBinding,normalizeAppNotificationOptions,resolveOriginalAppTarget,readOriginalAppNotificationSource,qualifyOriginalAppTarget} from './workbench-app-notification-target.mjs';
import {buildP2016TemplateCard,reporterCardLinkP2016} from './p2-016-template-card-builder.mjs';
import {exactP2016,localP2016,textHashP2016,versionP2016,transactionP2016} from './p2-016-domain-contracts.mjs';

export interface WorkbenchAppNotificationSenderOptions {
 pool:PostgresPool;notifications:TicketAppNotificationOptions;agentId:number;accessTokenProvider:WeComAccessTokenProvider;
 applicationMemberVerifier?:import('./wecom-application-member.mjs').ApplicationMemberVerifier|null;enabled?:boolean;fetchImpl?:typeof fetch;origin:string;allowedHosts:readonly string[];allowLocalHttp?:boolean;
}
interface Basis {ticket_id:string;cycle_id:string;current_cycle_id:string;journey_id:string|null;source_intake_id:string;node:'FIRST_RESPONSIBILITY'|'FIRST_HANDLING'|'STAFF_COMPLETED';ticket_no:string;status:'QUEUED'|'ACCEPTED'|'IN_PROGRESS'|'COMPLETED';created_at:string;version:number;public_ref:string;content:unknown;recipient_binding_hash:string;external_summary:string|null}
const reject=(code:string,retryable=false):CommunicationSenderResult=>({outcome:'REJECTED_NOT_APPLIED',provider_message_id:null,error_code:code,retryable});
const qualificationUnavailable=():CommunicationSenderResult=>({outcome:'REJECTED_NOT_APPLIED',provider_message_id:null,error_code:'APP_NOTIFICATION_QUALIFICATION_UNAVAILABLE',retryable:true});
const unknown=():CommunicationSenderResult=>({outcome:'UNKNOWN',provider_message_id:null,error_code:'APP_NOTIFICATION_RECONCILIATION_REQUIRED',retryable:false});
// Neither the generic Sender Port nor a PERSON label rules out bulk syntax.
function singleMember(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,255}$/u.test(value)&&value!=='@all';}
async function sdkDeadline<T>(operation:Promise<T>,signal:AbortSignal):Promise<T>{
 let abort:(()=>void)|undefined;
 try{return await Promise.race([operation,new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});})]);}
 finally{if(abort)signal.removeEventListener('abort',abort);}
}
async function sdkReply(response:Response,signal:AbortSignal):Promise<unknown>{
 if(!response.ok||!response.body){if(response.body)await sdkDeadline(response.body.cancel(),signal).catch(()=>{});throw Error('APP_SDK_RESPONSE_INVALID');}
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
 try{for(;;){signal.throwIfAborted();const part=await sdkDeadline(reader.read(),signal);if(part.done)break;bytes+=part.value.byteLength;if(bytes>8192)throw Error('APP_SDK_RESPONSE_TOO_LARGE');chunks.push(part.value);}}
 finally{await sdkDeadline(reader.cancel(),signal).catch(()=>{});reader.releaseLock();}
 signal.throwIfAborted();return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
/** Existing App HTTP SDK leaf; no Bot SDK, browser call, credential persistence or second Outbox. */
export function createWorkbenchAppNotificationSender({pool,notifications,agentId,accessTokenProvider,applicationMemberVerifier=null,enabled=false,fetchImpl=fetch,origin,allowedHosts,allowLocalHttp=false}:WorkbenchAppNotificationSenderOptions){
 const app=normalizeAppNotificationOptions(notifications);
 if(typeof enabled!=='boolean'||!app||!Number.isSafeInteger(agentId)||agentId<1||String(agentId)!==app.authority.sourceAppScope||typeof accessTokenProvider!=='function'||typeof fetchImpl!=='function')throw TypeError('APP_NOTIFICATION_CONFIGURATION_INVALID');
 async function send(token:string,body:unknown,signal:AbortSignal):Promise<CommunicationSenderResult>{
  try{
   const endpoint=new URL('https://qyapi.weixin.qq.com/cgi-bin/message/send');endpoint.searchParams.set('access_token',token);
   const receipt=exactP2016(await sdkReply(await sdkDeadline(fetchImpl(endpoint,{method:'POST',redirect:'error',signal,headers:{'content-type':'application/json'},body:JSON.stringify(body)}),signal),signal),['errcode','errmsg','msgid','invaliduser','invalidparty','invalidtag','unlicenseduser','response_code'],['errcode']);
   if(receipt.errcode!==0||['invaliduser','invalidparty','invalidtag','unlicenseduser'].some(key=>receipt[key]!==undefined&&receipt[key]!==''))return unknown();
   if(typeof receipt.msgid!=='string'||!receipt.msgid.trim()||receipt.msgid.length>512||/[\u0000-\u001f\u007f]/u.test(receipt.msgid))return unknown();
   return {outcome:'ACKNOWLEDGED',provider_message_id:'app_ack_'+textHashP2016(receipt.msgid).slice(0,32),error_code:null,retryable:false};
  }catch{return unknown();}
 }
 return createCommunicationSenderPort(async request=>{
  if(!enabled||!app.enabled)return reject('APP_NOTIFICATION_DISABLED');
  if(request.provider!=='WECOM_APP'||request.channel_account_id!==app.authority.channelAccountId||request.target_type!=='PERSON'||!singleMember(request.target_id)||request.message.message_type!=='template_card')return reject('APP_NOTIFICATION_TARGET_INVALID');
  if(request.signal.aborted)return reject('APP_NOTIFICATION_ABORTED_BEFORE_SEND');
  const preparationSignal=AbortSignal.any([request.signal,AbortSignal.timeout(4000)]);
  const check=<T,>(operation:()=>Promise<T>)=>communicationPreSendCheck(operation,preparationSignal);
  const node=supplementNode(request.message.content);
  if(node){
   if(!applicationMemberVerifier)return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
   const first=await check(()=>currentSupplementDelivery(pool,app,request,node)).catch(()=>undefined);
   if(first===undefined)return reject('APP_NOTIFICATION_BINDING_UNAVAILABLE',true);
   if(!first)return reject('APP_NOTIFICATION_NOT_AUTHORIZED');
   const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
   let token:string,recipient:string;
   try{
    const credential=await check(()=>accessTokenProvider({signal:preparationSignal}));
    if(typeof credential!=='string'||!credential||credential.length>4096||/[\r\n]/u.test(credential))return qualificationUnavailable();
    token=credential;
    const member=async(id:string,native=false)=>{
     const open=native?id:await check(()=>convertWorkbenchBotUserId({sender:id,token,accessTokenProvider,fetchImpl,signal:preparationSignal}));
     if(!singleMember(open))return null;
     const verified=await check(()=>applicationMemberVerifier(open,preparationSignal));
     return verified?.openUserId===open?open:null;
    };
    const staff=await member(first.employee);
    if(!staff)return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
    const to=node==='SUPPLEMENT_RECEIVED'?staff:await member(request.target_id,first.reporterNative);
    if(!to)return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
    recipient=to;
   }catch{return qualificationUnavailable();}
   // No network calls under locks. Both the producing actor and the destination
   // must still match after every potentially slow member conversion.
   const final=await check(()=>transactionP2016(pool,async tx=>{
    await tx.query("SET LOCAL statement_timeout='2000ms'");await tx.query("SET LOCAL lock_timeout='1500ms'");
    return currentSupplementDelivery(tx,app,request,node,first);
   })).catch(()=>undefined);
   if(final===undefined||preparationSignal.aborted)return reject('APP_NOTIFICATION_BINDING_UNAVAILABLE',true);
   // A later supplement can extend retention. Compare identities, not a rolling deadline.
   if(!final||!isDeepStrictEqual(first.content,final.content)||first.reporterNative!==final.reporterNative
      ||first.suffix!==final.suffix||BigInt(final.expires)<=BigInt(Date.now()))return reject('APP_NOTIFICATION_NOT_AUTHORIZED');
   const waiting=node==='WAITING_REQUESTER';
   let url:string;
   try{
    const trusted=reporterCardLinkP2016({origin,allowedHosts,allowLocalHttp,linkMode:'MEMBER_REQUIRED',publicRef:final.requestRef});
    url=new URL(waiting?'/wecom/yixiaoxiu/reports/'+final.requestRef:'/workbench/app/',trusted).href;
   }catch{return reject('APP_NOTIFICATION_CARD_INVALID');}
   return send(token,{touser:recipient,msgtype:'template_card',agentid:agentId,template_card:{
    card_type:'text_notice',main_title:{title:waiting?'你的工单需要补充信息':'报修人补充了新信息'},
    emphasis_content:{title:final.suffix,desc:'工单尾号'},
    sub_title_text:waiting?'请打开原工单，按与工程师沟通的内容补充信息。':'请在工作台查看并跟进这张工单的新材料。',
    jump_list:[{type:1,title:waiting?'去补充信息':'打开工作台',url}],card_action:{type:1,url},
    task_id:'delivery_'+request.delivery_id.replaceAll('-','')
   }},signal);
  }
  const readBasis=(transaction:PostgresTransaction=pool,lock=false)=>transaction.query<Basis>(`SELECT t.id::text AS ticket_id,c.id::text AS cycle_id,
    t.current_handling_cycle_id::text AS current_cycle_id,ref.journey_id::text,c.source_intake_id::text,r.node,t.ticket_no,e.new_status AS status,e.created_at,e.aggregate_version AS version,
    ref.public_ref,m.content,b.recipient_binding_hash,CASE WHEN r.node='STAFF_COMPLETED' THEN e.external_note ELSE NULL END AS external_summary
    FROM communication.delivery d JOIN communication.outbox o ON o.id=d.outbox_id JOIN communication.message m ON m.id=o.message_id
    JOIN communication.ticket_notification_binding b ON b.delivery_id=d.id AND b.message_id=m.id AND b.outbox_id=o.id
    JOIN communication.ticket_round_notification_binding r ON r.notification_binding_id=b.id AND r.ticket_id=b.ticket_id AND r.destination_type=b.destination_type
    JOIN pilot_ticket.ticket_handling_cycle c ON c.id=r.cycle_id AND c.ticket_id=r.ticket_id
    JOIN pilot_ticket.ticket t ON t.id=c.ticket_id AND t.source_intake_id=c.source_intake_id
    JOIN pilot_ticket.reporter_public_ref ref ON ref.ticket_id=t.id AND ref.reporter_binding_hash=b.recipient_binding_hash AND ref.status='ACTIVE'
    JOIN pilot_ticket.ticket_handling_cycle_event ce ON ce.cycle_id=c.id AND ce.ticket_id=c.ticket_id AND ce.ticket_event_id=b.ticket_event_id
    JOIN pilot_ticket.ticket_event e ON e.event_id=b.ticket_event_id AND e.ticket_id=b.ticket_id AND e.operator_type='PILOT_USER'
    WHERE d.id=$1::uuid AND d.status='SENDING' AND d.provider='WECOM_APP' AND d.channel_account_id=$2 AND d.target_type='PERSON' AND d.target_id=$3 AND d.idempotency_key=$4
      AND b.destination_type='PERSON' AND r.recipient_binding_hash=b.recipient_binding_hash
      AND m.sender_kind='SYSTEM' AND m.sender_system_code='TICKET_LIFECYCLE' AND m.purpose='SYSTEM_NOTIFICATION' AND m.visibility='EXTERNAL'
      AND m.message_type='template_card' AND o.route_policy='P2_016_ORIGINAL_APP_ROUND' AND m.retention_until_epoch_ms>platform.physical_epoch_ms()
      AND ((r.node='FIRST_RESPONSIBILITY' AND e.event_id=c.first_responsibility_event_id AND b.notification_type='TICKET_ACCEPTED'
        AND ((e.event_type='ticket.accepted' AND e.new_status='ACCEPTED') OR (e.event_type='ticket.assignment_transferred' AND e.old_status='QUEUED' AND e.new_status='QUEUED'
          AND e.assignment_metadata->>'old_assignee_id' IS NULL AND lower(e.assignment_metadata->>'new_assignee_id')=c.first_responsibility_principal_id::text AND e.assignment_metadata->>'new_team_id'=c.first_responsibility_team_id)))
        OR (r.node='FIRST_HANDLING' AND e.event_id=${FIRST_HANDLING_EVENT_SQL} AND b.notification_type='TICKET_ACCEPTED')
        OR (r.node='STAFF_COMPLETED' AND e.event_id=c.staff_completion_event_id AND b.notification_type='TICKET_COMPLETED' AND e.event_type='ticket.completed'
          AND e.old_status='IN_PROGRESS' AND e.new_status='COMPLETED' AND e.reason_code='STAFF_COMPLETED' AND e.internal_note IS NOT NULL
          AND char_length(btrim(e.external_note)) BETWEEN 1 AND 500 AND EXISTS(SELECT 1 FROM pilot_ticket.staff_completion_notification_commitment p
            WHERE p.cycle_id=c.id AND p.ticket_id=c.ticket_id AND p.source_intake_id=c.source_intake_id AND p.ticket_event_id=e.event_id)))`+(lock?' FOR SHARE OF d,m,ref':''),
    [request.delivery_id,request.channel_account_id,request.target_id,request.idempotency_key]);
  let row:Basis,original:NonNullable<Awaited<ReturnType<typeof resolveOriginalAppTarget>>>;
  try{
   const basis=await check(()=>readBasis()),value=basis.rows[0];if(basis.rowCount!==1||!value)return reject('APP_NOTIFICATION_BINDING_INVALID');row=value;
   const target=await check(()=>resolveOriginalAppTarget(pool,row.source_intake_id,app));if(!target||target.target.target_id!==request.target_id)return reject('APP_NOTIFICATION_NOT_AUTHORIZED');original=target;
   const binding=textHashP2016(JSON.stringify(['WECOM_APP',request.channel_account_id,target.source.scope.sourceCorpScope,target.source.scope.sourceAppScope,target.source.scope.scopeHash,request.target_id]));
   if(binding!==row.recipient_binding_hash)return reject('APP_NOTIFICATION_BINDING_INVALID');
   if(target.source.manual&&(row.node==='FIRST_RESPONSIBILITY'||row.cycle_id!==row.current_cycle_id
      ||row.journey_id!==target.source.journey_id))return reject('APP_NOTIFICATION_BINDING_INVALID');
   const expected={...manualIntentBinding(target.source),...(target.source.recipient?{recipient_namespace:target.source.recipient.namespace}:{}),transport:'WECOM_APP',public_ref:row.public_ref,request_ref:target.source.request_ref,source_kind:target.source.source_kind,node:row.node,suffix:row.ticket_no.slice(-4),status:row.status,
    occurred_at:localP2016(row.created_at),version:versionP2016(row.version),notification_type:row.node!=='STAFF_COMPLETED'?'TICKET_ACCEPTED':'TICKET_COMPLETED'};
   if(!isDeepStrictEqual(row.content,expected)||!isDeepStrictEqual(request.message.content,expected))return reject('APP_NOTIFICATION_BINDING_INVALID');
  }catch{return reject('APP_NOTIFICATION_BINDING_UNAVAILABLE',true);}
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);let token:string,recipient:string;
  // Direct App identities never pass through userid conversion. A delegated
  // conversion must still resolve to the App member retained at admission.
  const manual=original.source.manual;
  const currentMember=!!(original.source.recipient||manual);
  const native=!!original.source.recipient||manual?.identity_mode==='VERIFIED_APP_OPENID';
  const qualificationSignal=currentMember?AbortSignal.any([signal,preparationSignal,AbortSignal.timeout(2000)]):signal;
  try{
   const credential=await sdkDeadline(accessTokenProvider({signal:qualificationSignal}),qualificationSignal);
   qualificationSignal.throwIfAborted();
   if(typeof credential!=='string'||!credential||credential.length>4096||/[\r\n]/u.test(credential))return currentMember?qualificationUnavailable():reject('APP_NOTIFICATION_CREDENTIAL_UNAVAILABLE');
   token=credential;
   recipient=request.target_id;
   if(!native){
    const endpoint=new URL('https://qyapi.weixin.qq.com/cgi-bin/batch/userid_to_openuserid');endpoint.searchParams.set('access_token',token);
    const converted=exactP2016(await sdkReply(await sdkDeadline(fetchImpl(endpoint,{method:'POST',redirect:'error',signal:qualificationSignal,headers:{'content-type':'application/json'},body:JSON.stringify({userid_list:[request.target_id]})}),qualificationSignal),qualificationSignal),['errcode','errmsg','open_userid_list','invalid_userid_list'],['errcode','open_userid_list']);
    if(converted.errcode!==0||!Array.isArray(converted.open_userid_list)||converted.open_userid_list.length!==1||converted.invalid_userid_list!==undefined&&(!Array.isArray(converted.invalid_userid_list)||converted.invalid_userid_list.length))return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
    const pair=exactP2016(converted.open_userid_list[0],['userid','open_userid']);
    if(pair.userid!==request.target_id||!singleMember(pair.open_userid))return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
    recipient=pair.open_userid;
   }
   if(manual&&manual.application_member_id!==recipient)return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
   if(currentMember){
    const verified=applicationMemberVerifier?await sdkDeadline(applicationMemberVerifier(recipient,qualificationSignal),qualificationSignal):null;
    if(!verified||verified.openUserId!==recipient)return reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');
   }
  }catch{return currentMember?qualificationUnavailable():reject('APP_NOTIFICATION_RECIPIENT_UNQUALIFIED');}
  let body:unknown;
  try{
   // Qualification/token/namespace conversion may wait. Never retarget the stored intent.
   if(!manual&&!isDeepStrictEqual(await check(()=>resolveOriginalAppTarget(pool,row.source_intake_id,app)),original))
     return reject('APP_NOTIFICATION_NOT_AUTHORIZED');
   // Hold the retained source and active Delivery facts across local qualification.
   // Source-before-public-ref matches consumption; token/SDK calls stay outside this transaction.
   const denied=await check(()=>transactionP2016(pool,async transaction=>{
    await transaction.query("SET LOCAL statement_timeout='2000ms'");await transaction.query("SET LOCAL lock_timeout='2000ms'");
    if(manual&&(await transaction.query(`SELECT 1 FROM pilot_ticket.ticket WHERE id=$1::uuid
      AND source_intake_id=$2::uuid AND current_handling_cycle_id=$3::uuid FOR SHARE`,
      [row.ticket_id,row.source_intake_id,row.cycle_id])).rowCount!==1)return 'APP_NOTIFICATION_BINDING_INVALID';
    const currentSource=await readOriginalAppNotificationSource(transaction,row.source_intake_id);if(!currentSource||!isDeepStrictEqual(currentSource,original.source))return 'APP_NOTIFICATION_NOT_AUTHORIZED';
    const current=await readBasis(transaction,true);if(current.rowCount!==1||!isDeepStrictEqual(current.rows[0],row))return 'APP_NOTIFICATION_BINDING_INVALID';
    return isDeepStrictEqual(await qualifyOriginalAppTarget(currentSource,app),original)?null:'APP_NOTIFICATION_NOT_AUTHORIZED';
   }));
   if(denied)return reject(denied);
   if(manual){
    // COMMIT itself can wait. Read fresh facts, then qualify locally once
    // more without holding a connection while contacting the provider.
    const source=await check(()=>readOriginalAppNotificationSource(pool,row.source_intake_id,false));
    if(!source||!isDeepStrictEqual(source,original.source))return reject('APP_NOTIFICATION_NOT_AUTHORIZED');
    const final=await check(()=>readBasis());
    if(final.rowCount!==1||!isDeepStrictEqual(final.rows[0],row))return reject('APP_NOTIFICATION_BINDING_INVALID');
    if(!isDeepStrictEqual(await check(()=>qualifyOriginalAppTarget(source,app)),original))return reject('APP_NOTIFICATION_NOT_AUTHORIZED');
   }
  }catch{return reject('APP_NOTIFICATION_BINDING_UNAVAILABLE',true);}
  try{
   const model={public_ref:row.public_ref,suffix:row.ticket_no.slice(-4),status:row.status,occurred_at:localP2016(row.created_at),version:versionP2016(row.version),notification_type:row.node!=='STAFF_COMPLETED'?'TICKET_ACCEPTED':'TICKET_COMPLETED',source:'DIRECT'};
   const card=buildP2016TemplateCard({model,origin,allowedHosts,allowLocalHttp,linkMode:'MEMBER_REQUIRED'});
   const url=original.source.source_kind==='WEB_REQUEST'?new URL('/wecom/yixiaoxiu/reports/'+original.source.request_ref,origin).href:new URL('/wecom/yixiaoxiu/tickets/'+row.public_ref,origin).href;
   if(original.source.source_kind==='WEB_REQUEST'&&!/^[A-Za-z0-9_-]{32}$/u.test(original.source.request_ref??''))return reject('APP_NOTIFICATION_CARD_INVALID');
   body={touser:recipient,msgtype:'template_card',agentid:agentId,template_card:{...card.template_card,
    sub_title_text:manual||row.external_summary===null?'处理进度请通过下方本人入口查看。':'本轮处理结果：'+row.external_summary,
    jump_list:[{type:1,title:'查看处理进度',url}],card_action:{type:1,url},task_id:'delivery_'+request.delivery_id.replaceAll('-','')}};
   if(preparationSignal.aborted)return reject('APP_NOTIFICATION_BINDING_UNAVAILABLE',true);
   if(BigInt(original.source.retention_epoch)<=BigInt(Date.now()))return reject('APP_NOTIFICATION_NOT_AUTHORIZED');
  }catch{return reject('APP_NOTIFICATION_CARD_INVALID');}
  return send(token,body,signal);
 });
}
