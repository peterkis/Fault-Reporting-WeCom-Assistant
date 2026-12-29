import {reporterProfileVersion} from './ticket-reporter-sex.mjs';
import {reporterIdentityHash} from './p2-015-contact-journey.mjs';
import {readBeforeTransient} from './platform/transient-storage-failure.mjs';
import {createHmac,timingSafeEqual} from 'node:crypto';
import type {PostgresPool,PostgresTransaction} from './platform/postgres-pool.mjs';
import type {WorkbenchAuthorizationAdapter,WorkbenchPrincipal} from './p2-006-workbench-authorization.mjs';
import type {WorkbenchAuthContext} from './p2-006-workbench-query.mjs';
import type {createWeComWorkbenchAuthentication} from './p2-016-workbench-wecom-auth.mjs';
import type {ConversationWorkspaceDelivery} from '../../../contracts/workbench_conversation_workspace_contracts.js';
import type {ContactChatItem,ContactChatPage,ContactTopic,ConversationInboxState,ConversationInboxSource,ConversationInboxPage,ConversationInboxEntry,ConversationInboxSummary,ConversationChatEntry,ConversationRelatedPage,ConversationSourceBadge,ConversationChatItemPage,ConversationChatDeliveryPage} from '../../../contracts/workbench_conversation_inbox_contracts.js';
import {conversationSequence,WorkbenchError,WORKBENCH_ERROR_CODES} from './p2-006-workbench-query.mjs';
import {transactionP2016,uuidP2016} from './p2-016-domain-contracts.mjs';
import {assertLocalDateTime} from './platform/time-contract.mjs';
import {GROUP_REF_SQL} from './workbench-source-groups.mjs';
import {lockP2016Realtime} from './p2-016-realtime-appender.mjs';
import {SESSION_JOURNEY_JOIN_SQL,conversationReference,teamTopicsSql,teamJoins} from './conversation-topic-scope.mjs';
import {RULE_ACTION_MESSAGE_JOIN_SQL} from './conversation-rule-admission.mjs';

interface Options {pool:PostgresPool;reporterProfilesEnabled?:boolean;authorization:WorkbenchAuthorizationAdapter;enabled?:boolean;identityHmacKey?:string|undefined;currentSessionPredicate?:ReturnType<typeof createWeComWorkbenchAuthentication>['currentSessionPredicate']|undefined}
interface Identity {provider:string;channel_account_id:string;participant_key:string}
interface SessionRow extends Identity {sex_proof?:string|null;team_topic:string;team_taken:boolean;team_actor:string|null;can_write:boolean;session_id:string;status:string;control_mode:string;generation_version:number;row_version:number;last_activity_at:string;waiting_since:string|null;journey_id:string|null;participant_label:string;department_label:string|null;topic:string;canonical_item:ConversationChatEntry['canonical_item'];source:ConversationSourceBadge;chat_type:'group'|'single';reply_binding:boolean;assignment_status:string;assigned_principal_id:string|null;assigned_display_name:string|null;handoff:ConversationChatEntry['handoff']}
interface InboxRow extends Identity {sex_proof?:string|null;anchor_session_id:string;participant_label:string;department_label:string|null;latest_activity_at:string;waiting_since:string|null;matching_topic_count:number;unread_count:number;last_item:ConversationInboxEntry['last_item_preview'];sources:ConversationSourceBadge[];source_count:number;owner_count:number;mine_count:number;assigned_count:number;session_count:number;owner_name:string|null;has_delivery_exception:boolean}
interface Cursor {v:2;binding:string;criteria:string;scope:string;at:string;anchor:string}
type Params={participantSex:boolean;sourceGroups:boolean;topics:boolean;values:unknown[];add(value:unknown,cast?:string):string};
type BuildRead=(p:WorkbenchPrincipal,params:Params)=>ReadQuery;
interface ReadQuery {prefix:string;sql:string;anchor?:string;cursor?:string;scope?:true|'contact_sessions';cursorScope?:string}
function invalid(code:string=WORKBENCH_ERROR_CODES.requestInvalid,status=400):never{throw new WorkbenchError(code,status);}
function integer(v:string|null,fallback:number,max:number):number{if(v===null)return fallback;if(!/^[1-9][0-9]*$/u.test(v)||!Number.isSafeInteger(Number(v))||Number(v)>max)invalid();return Number(v);}
function keys(url:URL,allowed:readonly string[]){const names=[...url.searchParams.keys()];if(names.some(k=>!allowed.includes(k))||new Set(names).size!==names.length)invalid();}
function includeParticipantSex(url?:URL){return url?includeProjection(url,'include_participant_sex'):false;}
function includeWaitingSince(url:URL){return includeProjection(url,'include_waiting_since');}
function includeProjection(url:URL,field:string):boolean{const value=url.searchParams.get(field);if(value!==null&&value!=='true'&&value!=='false')invalid();return value==='true';}
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))invalid();return v as Record<string,unknown>;}
const states=new Set<ConversationInboxState>(['open','mine','unassigned','waiting_human','waiting_user','failed_delivery','ended']);
// Count only material the foreground reader can acknowledge. Delivery rows
// annotate a message, and an empty system placeholder has no readable text.
const chatTextSql=`COALESCE(item.text,CASE WHEN item.item_type='HANDOFF_EVENT' THEN CASE item.safe_content->>'event_type'
          WHEN 'HANDOFF_REQUESTED' THEN '已请求人工接待' WHEN 'HANDOFF_ACCEPTED' THEN '已接受人工接待'
          WHEN 'HANDOFF_RELEASED' THEN '已释放沟通责任' WHEN 'HANDOFF_CANCELLED' THEN '已取消人工接待请求'
          WHEN 'ASSIGNMENT_ASSIGNED' THEN '已领取沟通接待' WHEN 'ASSIGNMENT_TRANSFERRED' THEN '已转交沟通责任'
          WHEN 'ASSIGNMENT_RELEASED' THEN '已释放沟通责任' END END)`;
const chatSourceJoins=`LEFT JOIN conversation.item_source_binding binding ON binding.item_id=item.id AND binding.session_id=item.session_id
        LEFT JOIN communication.message m ON COALESCE(binding.source_type,item.source_type)='COMMUNICATION_MESSAGE'
          AND m.id::text=COALESCE(binding.source_id,item.source_id)
          AND m.session_id=item.session_id AND m.retention_until_epoch_ms>platform.physical_epoch_ms()`;
const chatSourceVisible=`item.item_type<>'DELIVERY_STATUS' AND COALESCE(binding.source_type,item.source_type)<>'DELIVERY' AND (COALESCE(binding.source_type,item.source_type)<>'COMMUNICATION_MESSAGE' OR m.id IS NOT NULL)`;
const unreadItemSql=`item.visibility IN ('EXTERNAL','INTERNAL') AND item.sequence_no>COALESCE(rc.last_read_sequence,0)
          AND ${chatSourceVisible} AND (${chatTextSql}) ~ '[^[:space:]]'`;
export function conversationInboxCriteria(url:URL){
  keys(url,['state','source','q','source_group_ref','cursor','limit','include_waiting_since','include_participant_sex']);
  // A presentation opt-in does not change filtering, ordering or existing cursor identities.
  includeWaitingSince(url);includeParticipantSex(url);
  const state=url.searchParams.get('state')??'open',source=url.searchParams.get('source')??'all',q=(url.searchParams.get('q')??'').trim(),group=url.searchParams.get('source_group_ref');
  if(!states.has(state as ConversationInboxState)||!['all','group','direct'].includes(source)||[...q].length>128||/[\u0000-\u001f\u007f]/u.test(q)||group!==null&&!/^[a-f0-9]{64}$/u.test(group))invalid();
  return {state:state as ConversationInboxState,source:source as ConversationInboxSource,q,group,limit:integer(url.searchParams.get('limit'),30,100)};
}
export function createConversationInbox({pool,authorization,enabled=false,reporterProfilesEnabled=false,identityHmacKey,currentSessionPredicate}:Options){
  const key=identityHmacKey??'';
  if(typeof enabled!=='boolean'||enabled&&key.length<16)throw new TypeError('CONVERSATION_INBOX_CONFIGURATION_INVALID');
  function guard(){if(!enabled)invalid(WORKBENCH_ERROR_CODES.disabled,503);}
  const digest=(value:unknown,purpose:string)=>createHmac('sha256',key).update(purpose+'\0'+JSON.stringify(value)).digest('hex');
  function binding(auth:WorkbenchAuthContext,p:WorkbenchPrincipal){const a=object(auth);return digest([p.principal_id,a.session_id??null,a.auth_method??null,a.expires_epoch_ms??null,a.csrf_token??null,p.roles,p.team_ids],'CURSOR_ACTOR_V1');}
  function encode(c:Cursor){const data=Buffer.from(JSON.stringify(c)).toString('base64url');return data+'.'+createHmac('sha256',key).update('CONVERSATION_CURSOR_V1\0'+data).digest('base64url');}
  function decode(value:string|null):Cursor|null{
    if(value===null)return null;if(value.length>2048||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(value))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
    const [data,mac]=value.split('.');if(!data||!mac)invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
    const actual=Buffer.from(mac,'base64url'),expected=createHmac('sha256',key).update('CONVERSATION_CURSOR_V1\0'+data).digest();
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
    try{const c=object(JSON.parse(Buffer.from(data,'base64url').toString('utf8')) as unknown);
      if(Object.keys(c).sort().join(',')!=='anchor,at,binding,criteria,scope,v'||c.v!==2||typeof c.binding!=='string'||typeof c.criteria!=='string'||typeof c.scope!=='string'||!/^[a-f0-9]{64}$/u.test(c.scope))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      return {v:2,binding:c.binding,criteria:c.criteria,scope:c.scope,at:assertLocalDateTime(c.at),anchor:uuidP2016(c.anchor)};
    }catch{invalid(WORKBENCH_ERROR_CODES.cursorInvalid);}
  }
  async function read<T>(auth:WorkbenchAuthContext,body:BuildRead,recheck?:string|BuildRead,includeSex=false):Promise<{rows:T[];principal:WorkbenchPrincipal;scope:string}>{
    guard();
    const currentRead=()=>select(typeof recheck==='function'?recheck:(p,params)=>({
      prefix:relation(p,params),
      anchor:recheck===undefined?'TRUE':'EXISTS(SELECT 1 FROM eligible WHERE session_id='+params.add(uuidP2016(recheck),'::text')+')',
      sql:'SELECT 1 WHERE FALSE',
    }));
    return readBeforeTransient(currentRead,()=>select(body));
    function select(build:BuildRead){return transactionP2016(pool,async tx=>{
      await tx.query('SET TRANSACTION READ ONLY');await tx.query("SET LOCAL statement_timeout='2000ms'");
      return snapshot<T>(tx,auth,build,includeSex&&build===body);
    });}
  }
  async function snapshot<T>(tx:PostgresTransaction,auth:WorkbenchAuthContext,build:BuildRead,includeSex=false){
      const p=await authorization.resolvePrincipal(auth,{queryable:tx});if(!p)invalid(WORKBENCH_ERROR_CODES.forbidden,403);
      const tables=(await tx.query<{present:boolean;topics:boolean;sex:boolean}>("SELECT to_regclass('workbench.source_group_name') IS NOT NULL AS present,to_regclass('workbench_chat.topic_start') IS NOT NULL AS topics,to_regclass('workbench_reporter.schema_migration') IS NOT NULL AS sex")).rows[0];
      const participantSex=reporterProfilesEnabled===true&&includeSex&&tables?.sex===true&&await reporterProfileVersion(tx)==='081';
      const params:Params={participantSex,sourceGroups:tables?.present===true,topics:tables?.topics===true,values:[p.principal_id,p.roles.some(r=>['ADMIN','DISPATCHER'].includes(r)),p.roles,p.team_ids],add(value,cast=''){this.values.push(value);return '$'+this.values.length+cast;}};
      const expiry=object(auth).expires_epoch_ms;
      if(typeof expiry!=='string'||!/^[0-9]{1,16}$/u.test(expiry))invalid(WORKBENCH_ERROR_CODES.unauthenticated,401);
      let sessionSql=params.add(expiry,'::bigint')+'>platform.physical_epoch_ms()';
      // Keep the expiry bind in the query when adding the real Session fence.
      // Replacing it leaves an untyped parameter hole under PostgreSQL Parse.
      if(currentSessionPredicate){const s=currentSessionPredicate(auth,p.principal_id,params.values.length+1);params.values.push(...s.values);sessionSql='('+sessionSql+') AND ('+s.sql+')';}
      const spec=build(p,params);
      const scopeRelation=spec.scope===true?'eligible':spec.scope;
      const scopeSql=scopeRelation?`(SELECT encode(sha256(convert_to(COALESCE(string_agg(session_id,',' ORDER BY session_id),''),'UTF8')),'hex') FROM ${scopeRelation})`:"''::text";
      const cursorSql=spec.cursorScope===undefined?(spec.cursor??'TRUE'):`(${spec.cursor??'TRUE'}) AND ${scopeSql}=${params.add(spec.cursorScope)}`;
      // Current auth/role/team facts and the returned material share this final READ snapshot.
      const proof=(await tx.query<{authenticated:boolean;scope_valid:boolean;anchor_valid:boolean;cursor_valid:boolean;readable_scope:string;items:T[]}>(`${spec.prefix} SELECT (${sessionSql}) AS authenticated,
        EXISTS(SELECT 1 FROM pilot_ticket.pilot_principal cp WHERE cp.id=$1::uuid AND cp.is_active
          AND ARRAY(SELECT DISTINCT role::text FROM pilot_ticket.pilot_principal_role WHERE principal_id=cp.id ORDER BY role::text)=$3::text[]
          AND ARRAY(SELECT DISTINCT team_id::text FROM pilot_ticket.pilot_team_member WHERE principal_id=cp.id ORDER BY team_id::text)=$4::text[]) AS scope_valid,
        (${spec.anchor??'TRUE'}) AS anchor_valid,(${cursorSql}) AS cursor_valid,${scopeSql} AS readable_scope,
        COALESCE((SELECT jsonb_agg(to_jsonb(result)) FROM (${spec.sql}) result),'[]'::jsonb) AS items`,params.values)).rows[0];
      if(!proof?.authenticated)invalid(WORKBENCH_ERROR_CODES.unauthenticated,401);if(!proof.scope_valid)invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      if(!proof.anchor_valid)invalid(WORKBENCH_ERROR_CODES.notFound,404);if(!proof.cursor_valid)invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      return {rows:proof.items,principal:p,scope:proof.readable_scope};
  }
  function relation(p:WorkbenchPrincipal,params:Params,filterDeliveryException=false){
    const access=authorization.sessionAccessPredicate(p,{start:params.values.length+1,ticketAlias:'tk'});params.values.push(...access.values);
    const groupRef=GROUP_REF_SQL.replaceAll('i.','oi.');
    const taken="(reception.actor_principal_id IS NOT NULL OR (boundary.topic_key IS NULL AND a.assignment_status IS NOT DISTINCT FROM 'ASSIGNED'))";
    // A session may be visible without the right to read its linked ticket.
    // Keep evidence in the same final read as the authorized identity and name.
    const ticketReadable="($2::boolean OR ct.assignee_id=$1::uuid OR ('HANDLER'=ANY($3::text[]) AND ct.resolver_team_id=ANY($4::text[])))";
    const proof=params.participantSex?`CASE WHEN ${ticketReadable}
        AND j.profile_resolution_status='RESOLVED'
        AND NULLIF(btrim(j.profile_snapshot->'contact'->>'name'),'') IS NOT NULL
        AND (rp.reporter_name IS NULL OR rp.reporter_name=j.profile_snapshot->'contact'->>'name')
        AND rp.sex_source IS NOT NULL AND rp.reporter_sex IN ('MALE','FEMALE')
        AND th.chat_type=i.source_chat_type
        AND th.external_thread_key=CASE WHEN i.source_chat_type='single' THEN i.reporter_wecom_userid ELSE i.source_chat_id END
        THEN rp.reporter_identity_hash||':'||rp.reporter_sex END`:'NULL::text';
    return `WITH ${teamTopicsSql(params.topics)}, ${params.participantSex?'proven_sessions':'eligible'} AS (SELECT ${proof} AS evidence, COALESCE(boundary.topic_key,'FIRST') AS team_topic,
      ('ADMIN'=ANY($3::text[]) OR a.assigned_principal_id=$1::uuid OR reception.actor_principal_id=$1::uuid OR
        ('HANDLER'=ANY($3::text[]) AND tk.resolver_team_id=ANY($4::text[]))) IS TRUE AS can_write,
      reception.actor_principal_id::text AS team_actor,${taken} AS team_taken, s.id::text AS session_id,th.provider,th.channel_account_id,s.participant_key,
      s.status,s.control_mode,s.generation_version::integer,s.row_version::integer,to_char(s.last_activity_at,'YYYY-MM-DD HH24:MI:SS') AS last_activity_at,
      j.id::text AS journey_id,COALESCE(NULLIF(left(CASE WHEN j.profile_resolution_status='RESOLVED' THEN j.profile_snapshot->'contact'->>'name' END,128),''),'报修人（资料未提供）') AS participant_label,
      CASE WHEN j.profile_resolution_status='RESOLVED' THEN NULLIF(left(j.profile_snapshot->'memberships'->0->>'name',128),'') END AS department_label,
      CASE WHEN ct.id IS NOT NULL AND ${ticketReadable}
        THEN jsonb_build_object('kind','ticket','id',ct.id,'number',ct.ticket_no,'title',ct.title)
        WHEN ct.id IS NULL AND $2::boolean AND rev.id IS NOT NULL THEN jsonb_build_object('kind','review','id',rev.id,'number','待复核','title',i.summary)
        WHEN ct.id IS NULL AND $2::boolean THEN jsonb_build_object('kind','intake','id',i.id,'number','服务受理','title',i.summary) END AS canonical_item,
      CASE WHEN ct.id IS NOT NULL AND ${ticketReadable}
        THEN ct.title ELSE COALESCE(NULLIF(left(i.summary,512),''),'服务主题资料不可用') END AS topic,
      CASE WHEN oi.source_chat_type='group' AND oi.source_chat_id IS NOT NULL THEN jsonb_build_object('kind','group','label',COALESCE(gn.display_name,'企微群聊'),'ref',${groupRef})
        WHEN oi.source_chat_type='single' THEN jsonb_build_object('kind','direct','label','Bot 私聊来源','ref',NULL)
        ELSE jsonb_build_object('kind','unknown','label','来源资料不可用','ref',NULL) END AS source,
      th.chat_type,COALESCE(i.source_provider='WECOM_AIBOT' AND th.provider=i.source_provider AND th.channel_account_id=i.source_bot_id
        AND th.chat_type=i.source_chat_type AND s.participant_key=i.reporter_wecom_userid
        AND th.external_thread_key=CASE WHEN i.source_chat_type='single' THEN i.reporter_wecom_userid ELSE i.source_chat_id END,false) AS reply_binding,
      COALESCE(a.assignment_status,'UNASSIGNED') AS assignment_status,a.assigned_principal_id::text,ap.display_name AS assigned_display_name,
      CASE WHEN s.status<>'ENDED' AND NOT ${taken}
        THEN to_char(GREATEST(boundary.created_at,COALESCE(a.released_at,s.started_at)),'YYYY-MM-DD HH24:MI:SS') END AS waiting_since,
      CASE WHEN h.id IS NOT NULL THEN jsonb_build_object('handoff_id',h.id,'status',h.status,'row_version',h.row_version::integer) END AS handoff,
      ${filterDeliveryException?`EXISTS(SELECT 1 FROM communication.message cm JOIN communication.outbox co ON co.message_id=cm.id JOIN communication.delivery d ON d.outbox_id=co.id
        WHERE cm.session_id=s.id AND cm.retention_until_epoch_ms>platform.physical_epoch_ms() AND d.status IN ('DEAD_LETTER','RECONCILIATION_REQUIRED'))`:'FALSE'} AS has_delivery_exception
      FROM conversation.session s JOIN conversation.thread th ON th.id=s.thread_id
      JOIN intake.service_intake i ON i.id=s.service_intake_id AND i.retention_until_epoch_ms>platform.physical_epoch_ms()
        AND i.source_provider=th.provider AND i.source_bot_id=th.channel_account_id AND i.reporter_wecom_userid=s.participant_key
      ${teamJoins()}
      LEFT JOIN conversation.assignment a ON a.session_id=s.id LEFT JOIN pilot_ticket.pilot_principal ap ON ap.id=a.assigned_principal_id
      LEFT JOIN pilot_ticket.ticket tk ON tk.source_intake_id=i.id ${SESSION_JOURNEY_JOIN_SQL}
      LEFT JOIN pilot_ticket.ticket ct ON ct.id=COALESCE(tk.id,j.linked_ticket_id)
      LEFT JOIN intake.service_intake oi ON oi.id=CASE WHEN jb.count=0 THEN i.id ELSE j.origin_intake_id END AND oi.retention_until_epoch_ms>platform.physical_epoch_ms()
      ${params.participantSex?`LEFT JOIN intake.ticket_reporter_profile rp ON rp.ticket_id=ct.id AND ct.id=j.linked_ticket_id
        AND ct.source_intake_id=oi.id AND rp.source_intake_id=oi.id AND rp.source_provider='WECOM_AIBOT'
        AND rp.source_channel=oi.source_channel AND j.origin_channel=oi.source_channel AND rp.source_bot_id=th.channel_account_id
        AND rp.reporter_identity_hash=j.reporter_identity_hash`:''}
      ${params.sourceGroups?`LEFT JOIN workbench.source_group_name gn ON oi.source_chat_type='group' AND gn.ref=${groupRef}`:'LEFT JOIN LATERAL(SELECT NULL::text AS display_name) gn ON TRUE'}
      LEFT JOIN LATERAL(SELECT r.id FROM intake.manual_review_item r WHERE r.service_intake_id=i.id AND r.status='PENDING' ORDER BY r.created_at,r.id LIMIT 1) rev ON TRUE
      LEFT JOIN LATERAL(SELECT h.id,h.status,h.row_version FROM conversation.handoff h WHERE h.session_id=s.id ORDER BY h.requested_at DESC,h.id DESC LIMIT 1) h ON TRUE
      WHERE ${access.sql})${params.participantSex?`,
      eligible AS (SELECT ps.*,
        CASE WHEN min(evidence) OVER contact=max(evidence) OVER contact THEN evidence END AS sex_proof
        FROM proven_sessions ps WINDOW contact AS (PARTITION BY provider,channel_account_id,participant_key))`:''}`;
  }
  function participantSex(row:InboxRow|SessionRow){
    if(!row.sex_proof||row.provider!=='WECOM_AIBOT')return {};
    // Never send the hash or internal provider/account/participant tuple to the PC.
    const identity=reporterIdentityHash({provider:row.provider,bot_id:row.channel_account_id,reporter_external_id:row.participant_key,hmac_key:key});
    for(const value of ['MALE','FEMALE'] as const)if(row.sex_proof===identity+':'+value)return {participant_sex:value};
    return {};
  }
  function entry(r:SessionRow,p:WorkbenchPrincipal,includeWaiting=false):ConversationChatEntry{
    const capabilities=r.status==='ENDED'?[]:authorization.actionsFor(p,{assignedToMe:r.assignment_status==='ASSIGNED'&&r.assigned_principal_id===p.principal_id,canTakeover:r.assignment_status!=='ASSIGNED'}).filter(a=>{
      if(['READ_CURSOR','RECONCILE','DELIVERY_RETRY'].includes(a))return false;if(a==='REPLY')return r.reply_binding;
      if(a==='TAKEOVER')return r.assignment_status!=='ASSIGNED';if(['TRANSFER','FORCE_TRANSFER','RELEASE'].includes(a))return r.assignment_status==='ASSIGNED';
      if(a==='REQUEST_HANDOFF')return !['REQUESTED','ACCEPTED'].includes(r.handoff?.status??'');if(a==='CANCEL_HANDOFF')return r.handoff?.status==='REQUESTED';return true;
    });
    if(r.status!=='ENDED'&&r.assigned_principal_id===p.principal_id&&!capabilities.includes('TRANSFER'))capabilities.push('TRANSFER');
    return {session:{session_id:r.session_id,status:r.status,control_mode:r.control_mode,generation_version:r.generation_version,row_version:r.row_version,last_activity_at:assertLocalDateTime(r.last_activity_at)},
      ...participantSex(r),participant_label:r.participant_label,department_label:r.department_label,topic:r.topic,channel_label:r.chat_type==='group'?'群来源 · 回复通过私聊':'Bot 私聊',
      ...(includeWaiting?{waiting_since:r.waiting_since===null?null:assertLocalDateTime(r.waiting_since)}:{}),
      canonical_item:r.canonical_item,assignment:{status:r.assignment_status,assigned_to_me:r.assigned_principal_id===p.principal_id,assigned_display_name:r.assigned_display_name},handoff:r.handoff,capabilities,
      contact_ref:conversationReference(key,'contact',r),topic_ref:conversationReference(key,'topic',r,r.journey_id?'journey:'+r.journey_id:'session:'+r.session_id),
      original_source:r.source,current_contact_channel:r.chat_type==='group'?'group':'direct',reply_channel_label:r.reply_binding?'发送到本人 Bot 私聊':'当前绑定不支持回复'};
  }
  async function detail(auth:WorkbenchAuthContext,id:string,url?:URL):Promise<ConversationChatEntry>{
    guard();if(url)keys(url,['view','include_waiting_since','team','include_participant_sex']);
    const shared=url?.searchParams.get('team');
    if(shared!==null&&shared!==undefined&&shared!=='true')invalid(WORKBENCH_ERROR_CODES.requestInvalid);
    const includeWaiting=url?includeWaitingSince(url):false;
    const result=await read<SessionRow>(auth,(p,v)=>({prefix:relation(p,v),sql:'SELECT * FROM eligible WHERE session_id='+v.add(uuidP2016(id),'::text')}),id,includeParticipantSex(url));
    const row=result.rows[0];if(!row)invalid(WORKBENCH_ERROR_CODES.notFound,404);const value=entry(row,result.principal,includeWaiting);
    if(!shared)return value;
    const capabilities:string[]=[];
    if(row.status!=='ENDED'){
      if(row.team_taken&&row.can_write){
        if(row.reply_binding)capabilities.push('REPLY');
        capabilities.push('INTERNAL_NOTE');
      }else if(!row.team_taken)capabilities.push('TAKEOVER');
    }
    return {...value,capabilities,team_topic:row.team_topic,team_taken:row.team_taken};
  }
  async function summary(auth:WorkbenchAuthContext,url:URL):Promise<ConversationInboxSummary>{
    guard();keys(url,[]);
    const result=await read<{unassigned_contact_count:number;my_unread_count:number;as_of:string}>(auth,(p,v)=>({
      prefix:relation(p,v)+", active AS MATERIALIZED(SELECT * FROM eligible WHERE status<>'ENDED')",
      sql:`SELECT count(DISTINCT (provider,channel_account_id,participant_key)) FILTER(WHERE NOT team_taken)::integer AS unassigned_contact_count,
        (SELECT count(*)::integer FROM active e JOIN conversation.item item ON item.session_id=e.session_id::uuid
          ${chatSourceJoins}
          LEFT JOIN conversation.read_cursor rc ON rc.session_id=item.session_id AND rc.principal_id=$1::uuid
          WHERE item.retention_until>platform.local_now() AND ${unreadItemSql}) AS my_unread_count,
        to_char(platform.local_now(),'YYYY-MM-DD HH24:MI:SS') AS as_of FROM active`
    }));
    const row=result.rows[0];if(!row)throw new Error('CONVERSATION_INBOX_SUMMARY_MISSING');
    return {...row,as_of:assertLocalDateTime(row.as_of)};
  }
  async function inbox(auth:WorkbenchAuthContext,url:URL):Promise<ConversationInboxPage>{
    guard();const c=conversationInboxCriteria(url),includeWaiting=includeWaitingSince(url),cursor=decode(url.searchParams.get('cursor')),criteria=digest(c,'INBOX_FILTER_V1');
    function page(p:WorkbenchPrincipal,v:Params,proofOnly=false):ReadQuery{
      if(cursor&&(cursor.binding!==binding(auth,p)||cursor.criteria!==criteria))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      const base=relation(p,v,c.state==='failed_delivery'),predicates=[c.state==='ended'?"status='ENDED'":"status<>'ENDED'"];
      if(c.state==='mine')predicates.push("team_taken AND COALESCE(team_actor,assigned_principal_id)=$1::text");
      if(c.state==='unassigned')predicates.push('NOT team_taken');
      if(c.state==='waiting_human')predicates.push('NOT team_taken');
      if(c.state==='waiting_user')predicates.push("status='WAITING_USER'");if(c.state==='failed_delivery')predicates.push('has_delivery_exception');
      if(c.source!=='all')predicates.push("source->>'kind'="+v.add(c.source));if(c.group)predicates.push("source->>'ref'="+v.add(c.group));
      if(c.q){const search=v.add('%'+c.q.replace(/[\\%_]/gu,'\\$&')+'%');predicates.push(`(participant_label ILIKE ${search} OR topic ILIKE ${search} OR (canonical_item->>'kind'='ticket' AND canonical_item->>'number' ILIKE ${search}))`);}
      const filtered=base+`, matched AS(SELECT * FROM eligible WHERE ${predicates.join(' AND ')}), grouped AS(
        SELECT provider,channel_account_id,participant_key,max(last_activity_at) AS latest_activity_at,
          count(DISTINCT COALESCE('j:'||journey_id,'s:'||session_id))::integer AS matching_topic_count,
          count(DISTINCT COALESCE(team_actor,assigned_principal_id)) FILTER(WHERE status<>'ENDED' AND team_taken)::integer AS owner_count,
          count(*) FILTER(WHERE status<>'ENDED' AND team_taken)::integer AS assigned_count,
          count(*) FILTER(WHERE status<>'ENDED' AND team_taken AND COALESCE(team_actor,assigned_principal_id)=$1::text)::integer AS mine_count,count(*)::integer AS session_count,
          max(assigned_display_name) AS owner_name,
          (array_agg(session_id ORDER BY (status<>'ENDED' AND reply_binding) DESC,last_activity_at DESC,session_id DESC))[1] AS anchor_session_id,
          (array_agg(participant_label ORDER BY last_activity_at DESC,session_id DESC))[1] AS participant_label,
          ${v.participantSex?'(array_agg(sex_proof ORDER BY last_activity_at DESC,session_id DESC))[1] AS sex_proof,':''}
          (array_agg(department_label ORDER BY last_activity_at DESC,session_id DESC))[1] AS department_label
        FROM matched GROUP BY provider,channel_account_id,participant_key)`;
      let boundary='',valid='TRUE';if(cursor){const anchor=v.add(cursor.anchor),at=v.add(cursor.at);valid=`EXISTS(SELECT 1 FROM grouped WHERE anchor_session_id=${anchor} AND latest_activity_at=${at})`;
        boundary=` WHERE (g.latest_activity_at,g.provider,g.channel_account_id,g.participant_key)<(${at},(SELECT provider FROM grouped WHERE anchor_session_id=${anchor}),(SELECT channel_account_id FROM grouped WHERE anchor_session_id=${anchor}),(SELECT participant_key FROM grouped WHERE anchor_session_id=${anchor}))`;}
      // A cancelled page still needs the same filtered contact anchor and readable scope.
      // Stop before binding LIMIT or reading any page messages, receipts or deliveries.
      const proof:ReadQuery={prefix:filtered,sql:'SELECT 1 WHERE FALSE',cursor:valid,scope:true,...(cursor?{cursorScope:cursor.scope}:{})};
      if(proofOnly)return proof;
      const order=' ORDER BY g.latest_activity_at DESC,g.provider DESC,g.channel_account_id DESC,g.participant_key DESC';
      const prefix=filtered+`, page AS MATERIALIZED(SELECT g.* FROM grouped g ${boundary}${order} LIMIT ${v.add(c.limit+1)}),
        page_sessions AS MATERIALIZED(SELECT m.* FROM matched m JOIN page p USING(provider,channel_account_id,participant_key)),
        contact_waiting AS(SELECT provider,channel_account_id,participant_key,min(waiting_since) AS waiting_since
          FROM eligible GROUP BY provider,channel_account_id,participant_key),
        origins AS(SELECT DISTINCT provider,channel_account_id,participant_key,source FROM page_sessions),
        material AS(SELECT ps.provider,ps.channel_account_id,ps.participant_key,
          count(*) FILTER(WHERE ${unreadItemSql})::integer AS unread_count,
          (array_agg(jsonb_build_object('item_id',item.id,'text',left(item.text,256),'sender_kind',item.sender_kind,'visibility',item.visibility)
            ORDER BY item.occurred_at DESC,item.sequence_no DESC,item.id DESC) FILTER(WHERE NULLIF(btrim(item.text),'') IS NOT NULL))[1] AS last_item
          FROM page_sessions ps JOIN conversation.item item ON item.session_id=ps.session_id::uuid
          ${chatSourceJoins}
          LEFT JOIN conversation.read_cursor rc ON rc.session_id=item.session_id AND rc.principal_id=$1::uuid
          WHERE item.retention_until>platform.local_now() AND (item.visibility IN ('EXTERNAL','INTERNAL') OR ('ADMIN'=ANY($3::text[]) AND item.visibility='RESTRICTED'))
          GROUP BY ps.provider,ps.channel_account_id,ps.participant_key),
        exceptions AS(SELECT DISTINCT ps.provider,ps.channel_account_id,ps.participant_key FROM page_sessions ps
          JOIN communication.message cm ON cm.session_id=ps.session_id::uuid JOIN communication.outbox co ON co.message_id=cm.id JOIN communication.delivery d ON d.outbox_id=co.id
          WHERE cm.retention_until_epoch_ms>platform.physical_epoch_ms() AND d.status IN ('DEAD_LETTER','RECONCILIATION_REQUIRED'))`;
      const sql=`SELECT g.*,cw.waiting_since,COALESCE(m.unread_count,0) AS unread_count,m.last_item,ex.provider IS NOT NULL AS has_delivery_exception,
        (SELECT count(*)::integer FROM origins o WHERE (o.provider,o.channel_account_id,o.participant_key)=(g.provider,g.channel_account_id,g.participant_key)) AS source_count,
        ARRAY(SELECT source FROM origins o WHERE (o.provider,o.channel_account_id,o.participant_key)=(g.provider,g.channel_account_id,g.participant_key) ORDER BY source::text LIMIT 8) AS sources
        FROM page g JOIN contact_waiting cw USING(provider,channel_account_id,participant_key)
        LEFT JOIN material m USING(provider,channel_account_id,participant_key) LEFT JOIN exceptions ex USING(provider,channel_account_id,participant_key)${order}`;
      return {...proof,prefix,sql};
    }
    const result=await read<InboxRow>(auth,page,cursor?(p,v)=>page(p,v,true):undefined,includeParticipantSex(url));
    const rows=result.rows.slice(0,c.limit),last=rows.at(-1);
    const items=rows.map((r):ConversationInboxEntry=>({...participantSex(r),contact_ref:conversationReference(key,'contact',r),participant_label:r.participant_label,department_label:r.department_label,anchor_session_id:r.anchor_session_id,
      matching_topic_count:r.matching_topic_count,latest_activity_at:assertLocalDateTime(r.latest_activity_at),last_item_preview:r.last_item,unread_count:r.unread_count,source_badges:r.sources,additional_source_count:Math.max(0,r.source_count-r.sources.length),
      ...(includeWaiting?{waiting_since:r.waiting_since===null?null:assertLocalDateTime(r.waiting_since)}:{}),
      assignment_summary:r.owner_count===0?{kind:'UNASSIGNED',label:c.state==='ended'?'历史主题':'待接待'}:r.mine_count===r.session_count?{kind:'MINE',label:'我接待的'}:r.owner_count===1&&r.assigned_count===r.session_count?{kind:'SINGLE',label:'团队接待中'}:{kind:'MIXED',label:'团队接待中'},has_delivery_exception:r.has_delivery_exception}));
    return {items,next_cursor:result.rows.length>c.limit&&last?encode({v:2,binding:binding(auth,result.principal),criteria,scope:result.scope,at:last.latest_activity_at,anchor:last.anchor_session_id}):null};
  }
  async function related(auth:WorkbenchAuthContext,id:string,url:URL):Promise<ConversationRelatedPage>{
    guard();keys(url,['cursor','limit','include_waiting_since']);const includeWaiting=includeWaitingSince(url),limit=integer(url.searchParams.get('limit'),50,100),cursor=decode(url.searchParams.get('cursor')),criteria=digest(['related',id,limit],'RELATED_FILTER_V1');
    const result=await read<SessionRow>(auth,(p,v)=>{
      if(cursor&&(cursor.binding!==binding(auth,p)||cursor.criteria!==criteria))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      const anchorId=v.add(id);
      const anchor=`EXISTS(SELECT 1 FROM eligible WHERE session_id=${anchorId})`;
      // History pages cover one contact, so other contacts' new sessions must not invalidate their cursors.
      const prefix=contactPrefix(p,v,anchorId);
      let valid='TRUE',boundary='';
      if(cursor){
        const at=v.add(cursor.at),session=v.add(cursor.anchor);
        valid=`EXISTS(SELECT 1 FROM contact_sessions WHERE session_id=${session} AND last_activity_at=${at})`;
        boundary=`WHERE (last_activity_at,session_id)<(${at},${session})`;
      }
      return {prefix,anchor,cursor:valid,scope:'contact_sessions',...(cursor?{cursorScope:cursor.scope}:{}),sql:`SELECT * FROM contact_sessions
        ${boundary} ORDER BY last_activity_at DESC,session_id DESC LIMIT ${v.add(limit+1)}`};
    },id);
    const rows=result.rows.slice(0,limit),last=rows.at(-1);
    return {items:rows.map(r=>entry(r,result.principal,includeWaiting)),next_cursor:result.rows.length>limit&&last?encode({v:2,binding:binding(auth,result.principal),criteria,scope:result.scope,at:last.last_activity_at,anchor:last.session_id}):null};
  }
  function chatProjection(source:'eligible'|'contact_sessions',filter:string,extra=''){
    return `SELECT ${extra}item.id::text AS item_id,item.sequence_no::text,item.item_type,item.sender_kind,item.visibility,
        ${chatTextSql} AS text,
        to_char(item.occurred_at,'YYYY-MM-DD HH24:MI:SS') AS occurred_at,
        CASE WHEN m.purpose='INTERNAL_NOTE' OR item.item_type='INTERNAL_NOTE' THEN COALESCE(mp.display_name,'工作人员（历史姓名未登记）')
          WHEN item.sender_kind='USER' THEN e.participant_label
          WHEN m.sender_kind='AGENT' THEN COALESCE(mp.display_name,'工作人员（历史姓名未登记）')
          WHEN confirmed.actor_id IS NOT NULL THEN COALESCE(hp.display_name,'工作人员（历史姓名未登记）')
          WHEN m.sender_system_code='RULE_FIRST_ORCHESTRATOR' THEN '医小修 · 自动'
          ELSE '医小修 · 系统' END AS sender_label,
        CASE WHEN m.purpose='INTERNAL_NOTE' OR item.item_type='INTERNAL_NOTE' THEN 'INTERNAL_NOTE' WHEN item.sender_kind='USER' THEN 'USER'
          WHEN m.sender_kind='AGENT' THEN 'HUMAN'
          WHEN confirmed.actor_id IS NOT NULL THEN 'HUMAN'
          WHEN m.sender_system_code='RULE_FIRST_ORCHESTRATOR' THEN 'AUTOMATED_RULE' ELSE 'SYSTEM' END AS sender_category,
        m.id::text AS communication_message_id,CASE WHEN item.sender_kind='USER' THEN CASE WHEN e.chat_type='group' THEN '群内原始消息' ELSE 'Bot 私聊' END
          WHEN m.purpose='INTERNAL_NOTE' THEN '内部记录' WHEN m.sender_kind='AGENT' AND m.visibility='EXTERNAL' THEN 'Bot 私聊回复'
          WHEN m.sender_system_code='RULE_FIRST_ORCHESTRATOR' THEN CASE WHEN EXISTS(SELECT 1 FROM communication.outbox co JOIN communication.delivery cd ON cd.outbox_id=co.id WHERE co.message_id=m.id AND cd.target_type='GROUP') THEN '群内规则回复' ELSE 'Bot 私聊规则回复' END
          ELSE '服务记录' END AS source_label,
        CASE WHEN m.message_type IN ('image','file','mixed') OR item.item_type IN ('ATTACHMENT','MEDIA_MESSAGE')
          OR item.safe_content->>'has_media'='true' OR item.safe_content->>'msg_type' IN ('image','mixed','voice','file','video')
          OR item.safe_content ? 'attachment_ids' OR item.safe_content ? 'media_id' THEN 'UNAVAILABLE' ELSE 'NOT_MEDIA' END AS media_availability
        FROM ${source} e JOIN conversation.item item ON item.session_id=e.session_id::uuid
        ${chatSourceJoins}
        LEFT JOIN pilot_ticket.pilot_principal mp ON mp.id=m.sender_principal_id
        LEFT JOIN LATERAL(SELECT min(review.resolved_by_principal_id::text)::uuid AS actor_id
          FROM intake.safe_action_suggestion a JOIN intake.deterministic_decision decision ON decision.id=a.decision_id
          JOIN intake.manual_review_item review ON review.resolution_decision_id=decision.id AND review.status='RESOLVED'
          WHERE m.sender_system_code='RULE_FIRST_ORCHESTRATOR' AND decision.status='HUMAN_OVERRIDDEN'
            AND ${RULE_ACTION_MESSAGE_JOIN_SQL}
          HAVING count(DISTINCT review.resolved_by_principal_id)=1) confirmed ON TRUE
        LEFT JOIN pilot_ticket.pilot_principal hp ON hp.id=confirmed.actor_id
        WHERE ${filter} AND item.retention_until>platform.local_now()
          AND ${chatSourceVisible}
          AND (item.visibility IN ('EXTERNAL','INTERNAL') OR 'ADMIN'=ANY($3::text[]))

`;
  }
  function contactPrefix(p:WorkbenchPrincipal,v:Params,session:string){
    return relation(p,v)+`, contact_sessions AS (SELECT r.* FROM eligible r JOIN eligible a
      ON (r.provider,r.channel_account_id,r.participant_key)=(a.provider,a.channel_account_id,a.participant_key)
      WHERE a.session_id=${session})`;
  }
  async function chatItems(auth:WorkbenchAuthContext,id:string,url:URL):Promise<ConversationChatItemPage>{
    guard();keys(url,['view','before_sequence','after_sequence','limit']);
    const before=url.searchParams.get('before_sequence'),after=url.searchParams.get('after_sequence'),limit=integer(url.searchParams.get('limit'),50,200);
    if(before!==null&&after!==null)invalid();
    for(const sequence of [before,after])if(sequence!==null)conversationSequence(sequence);
    const result=await read<ConversationChatItemPage['items'][number]>(auth,(p,v)=>{
      const base=relation(p,v),boundary=before!==null?' AND item.sequence_no<'+v.add(before,'::bigint'):after!==null?' AND item.sequence_no>'+v.add(after,'::bigint'):'';
      const session=v.add(uuidP2016(id));
      return {prefix:base,anchor:`EXISTS(SELECT 1 FROM eligible WHERE session_id=${session})`,sql:`${chatProjection('eligible','e.session_id='+session)}
          ${boundary} ORDER BY item.sequence_no ${after!==null?'ASC':'DESC'} LIMIT ${v.add(limit+1)}`};
    },id);
    const items=result.rows.slice(0,limit);if(after===null)items.reverse();
    return {session_id:id,items,before_sequence:items[0]?.sequence_no??null,after_sequence:items.at(-1)?.sequence_no??null,has_more:result.rows.length>limit};
  }

  // One read snapshot, including the anchor and every visible message. No identity
  // supplied by the browser ever participates in the contact join.
  const splitAllowed=`('ADMIN'=ANY($3::text[]) OR (e.status<>'ENDED' AND
    COALESCE(e.team_actor,CASE WHEN e.assignment_status='ASSIGNED' THEN e.assigned_principal_id END) IS NOT DISTINCT FROM $1::text))`;
  async function contactItems(auth:WorkbenchAuthContext,id:string,url:URL):Promise<ContactChatPage>{
    guard();keys(url,['cursor','limit','topic']);
    const cursor=decode(url.searchParams.get('cursor')),limit=integer(url.searchParams.get('limit'),50,100);
    const topic=url.searchParams.get('topic'),criteria=digest(['contact-items',id,topic,limit],'CONTACT_ITEMS_V1');
    if(topic!==null&&topic!=='first')uuidP2016(topic);
    type Page={items:ContactChatItem[];topics:ContactTopic[];topics_enabled:boolean};
    const result=await read<Page>(auth,(p,v)=>{
      if(cursor&&(cursor.binding!==binding(auth,p)||cursor.criteria!==criteria))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      const session=v.add(id),source=contactPrefix(p,v,session);
      const anchor=`EXISTS(SELECT 1 FROM eligible WHERE session_id=${session})`;
      const split=v.topics?"EXISTS(SELECT 1 FROM workbench_chat.topic_start mark WHERE mark.item_id=item.id AND mark.session_id=item.session_id)":"false";
      const canSplit=v.topics?splitAllowed:'false';
      const projected=chatProjection('contact_sessions','TRUE',`e.session_id,e.row_version AS session_version,
        CASE WHEN e.canonical_item->>'kind'='ticket' THEN e.canonical_item->>'number' END AS ticket_number,
        CASE WHEN e.chat_type='group' AND e.source->>'kind'='group' THEN e.source->>'label' END AS group_label,
        ${canSplit} AS can_split,${split} AS starts_topic,`);
      const order='occurred_at,session_id,sequence_no::bigint';
      const prefix=source+`, visible AS MATERIALIZED (${projected}),
        marks AS (SELECT * FROM visible WHERE starts_topic)`;
      const start=topic&&topic!=='first'?v.add(topic):null;
      const from=start?`(${order}) >= (SELECT ${order} FROM marks WHERE item_id=${start})`:'TRUE';
      const range=topic===null?'TRUE':`(${from}) AND NOT EXISTS (SELECT 1 FROM marks m WHERE
          (m.occurred_at,m.session_id,m.sequence_no::bigint)<=(v.occurred_at,v.session_id,v.sequence_no::bigint)
          ${start?`AND (m.occurred_at,m.session_id,m.sequence_no::bigint)>(SELECT ${order} FROM marks WHERE item_id=${start})`:''})`;
      const before=cursor?v.add(cursor.anchor):null;
      const page=prefix+`, segment AS (SELECT * FROM visible v WHERE ${range})`;
      const boundary=before?`WHERE (${order})<(SELECT ${order} FROM segment WHERE item_id=${before})`:'';
      return {prefix:page,anchor,scope:'contact_sessions',...(cursor?{cursorScope:cursor.scope}:{}),
        cursor:[start?`EXISTS(SELECT 1 FROM marks WHERE item_id=${start})`:'TRUE',
          before?`EXISTS(SELECT 1 FROM segment WHERE item_id=${before})`:'TRUE'].join(' AND '),
        sql:`SELECT ${v.topics?'TRUE':'FALSE'} AS topics_enabled,
          COALESCE((SELECT jsonb_agg(to_jsonb(page)) FROM (SELECT * FROM segment ${boundary}
            ORDER BY occurred_at DESC,session_id DESC,sequence_no::bigint DESC LIMIT ${v.add(limit+1)}) page),'[]') AS items,
          COALESCE((SELECT jsonb_agg(to_jsonb(m)) FROM (SELECT item_id,occurred_at,
            CASE WHEN visibility='EXTERNAL' AND sender_category='USER' THEN left(text,24) END AS preview FROM marks
            ORDER BY occurred_at DESC,session_id DESC,sequence_no::bigint DESC LIMIT 100) m),'[]') AS topics`};
    },id);
    const data=result.rows[0];if(!data)invalid();
    const items=data.items.slice(0,limit).reverse(),first=items[0];
    return {...data,items,next_cursor:data.items.length>limit&&first?encode({v:2,binding:binding(auth,result.principal),criteria,scope:result.scope,at:assertLocalDateTime(first.occurred_at),anchor:first.item_id}):null};
  }

  async function splitTopic(auth:WorkbenchAuthContext,id:string,itemId:string,commandId:string,version:number){
    guard();
    return transactionP2016(pool,async tx=>{
      await tx.query("SET LOCAL lock_timeout='2s'");
      await tx.query("SET LOCAL statement_timeout='4s'");
      const actor=await authorization.resolvePrincipal(auth,{queryable:tx});
      if(!actor)invalid(WORKBENCH_ERROR_CODES.forbidden,403);
      const principal=actor.principal_id;
      const check=async()=>{
        const result=await snapshot<{row_version:number;allowed:boolean}>(tx,auth,(p,v)=>{
          if(!v.topics)invalid(WORKBENCH_ERROR_CODES.disabled,503);
          const session=v.add(id),item=v.add(itemId);
          // A split can end the actor's team reception. The original actor may
          // still verify this receipt while the session and message are visible.
          // The locked receipt lookup below also checks the original version.
          return {prefix:relation(p,v),sql:`SELECT e.row_version,
            (${splitAllowed} OR (e.status<>'ENDED' AND EXISTS(
              SELECT 1 FROM workbench_chat.topic_start prior WHERE prior.actor_id=$1::uuid AND prior.command_id=${v.add(commandId)}::uuid
              AND prior.item_id=${item}::uuid AND prior.session_id=e.session_id::uuid))) AS allowed
            FROM eligible e JOIN (${chatProjection('eligible',`e.session_id=${session} AND item.id=${item}::uuid`)}) visible ON TRUE
            WHERE e.session_id=${session}`};
        });
        const row=result.rows[0];
        if(!row||!row.allowed||result.principal.principal_id!==principal)invalid(WORKBENCH_ERROR_CODES.notFound,404);
        return row.row_version;
      };
      await check();
      await lockP2016Realtime(tx);
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('CHAT_TOPIC:'||$1::text||':'||$2::text,0))",[principal,commandId]);
      await tx.query('SELECT id FROM conversation.session WHERE id=$1::uuid FOR UPDATE',[id]);
      await tx.query('SELECT session_id FROM conversation.assignment WHERE session_id=$1::uuid FOR SHARE',[id]);
      await tx.query('SELECT id FROM conversation.item WHERE id=$1::uuid AND session_id=$2::uuid FOR SHARE',[itemId,id]);
      await tx.query('SELECT id FROM pilot_ticket.pilot_principal WHERE id=$1::uuid FOR SHARE',[principal]);
      await tx.query('SELECT role FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1::uuid FOR SHARE',[principal]);
      const old=await tx.query<{same:boolean}>(`SELECT item_id=$3::uuid AND session_id=$4::uuid AND session_version=$5 AS same
        FROM workbench_chat.topic_start WHERE actor_id=$1::uuid AND command_id=$2::uuid`,[principal,commandId,itemId,id,version]);
      const current=await check();
      if(old.rows.length){
        if(!old.rows[0]?.same)invalid(WORKBENCH_ERROR_CODES.idempotencyMismatch,409);
        return {ok:true,replayed:true};
      }
      if(current!==version)invalid(WORKBENCH_ERROR_CODES.versionConflict,409);
      const inserted=await tx.query(`INSERT INTO workbench_chat.topic_start(item_id,session_id,actor_id,command_id,session_version)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[itemId,id,principal,commandId,version]);
      if(inserted.rowCount!==1)invalid(WORKBENCH_ERROR_CODES.versionConflict,409);
      await check();
      return {ok:true,replayed:false};
    });
  }
  async function chatDeliveries(auth:WorkbenchAuthContext,id:string,url:URL):Promise<ConversationChatDeliveryPage>{
    guard();keys(url,['view','message_ids','cursor','limit']);const limit=integer(url.searchParams.get('limit'),100,100),raw=url.searchParams.get('message_ids');
    const ids=raw===null?[]:raw.split(',').map(uuidP2016);if(ids.length>50||raw!==null&&ids.length===0||new Set(ids).size!==ids.length)invalid();ids.sort();
    const cursor=decode(url.searchParams.get('cursor')),criteria=digest(['deliveries',id,ids,limit],'DELIVERY_FILTER_V1');
    const result=await read<ConversationWorkspaceDelivery>(auth,(p,v)=>{
      if(cursor&&(cursor.binding!==binding(auth,p)||cursor.criteria!==criteria))invalid(WORKBENCH_ERROR_CODES.cursorInvalid);
      const prefix=relation(p,v),session=v.add(uuidP2016(id));
      const messages=ids.length?' AND m.id=ANY('+v.add(ids,'::uuid[]')+')':'';
      const eligible=`FROM eligible e JOIN communication.message m ON m.session_id=e.session_id::uuid
        JOIN communication.outbox o ON o.message_id=m.id JOIN communication.delivery d ON d.outbox_id=o.id
        WHERE e.session_id=${session} AND m.visibility='EXTERNAL' AND m.retention_until_epoch_ms>platform.physical_epoch_ms()${messages}`;
      return {prefix,anchor:`EXISTS(SELECT 1 FROM eligible WHERE session_id=${session})`,scope:true,...(cursor?{cursorScope:cursor.scope}:{}),
        cursor:cursor?`EXISTS(SELECT 1 ${eligible} AND d.id=${v.add(cursor.anchor,'::uuid')})`:'TRUE',
        sql:`SELECT m.id::text AS message_id,m.purpose,d.id::text AS delivery_id,d.status,d.side_effect_state,d.provider AS channel,d.attempt_count,d.last_error_code,
        CASE WHEN d.sent_at IS NOT NULL THEN to_char(d.sent_at,'YYYY-MM-DD HH24:MI:SS') END AS sent_at,to_char(m.created_at,'YYYY-MM-DD HH24:MI:SS') AS created_at
        ${eligible} ${cursor?'AND d.id<'+v.add(cursor.anchor,'::uuid'):''}
        ORDER BY d.id DESC LIMIT ${v.add(limit+1)}`};
    },id);
    const rows=result.rows.slice(0,limit),last=rows.at(-1);
    return {items:rows,next_cursor:result.rows.length>limit&&last?encode({v:2,binding:binding(auth,result.principal),criteria,scope:result.scope,at:last.created_at,anchor:last.delivery_id}):null};
  }
  return {enabled,detail,inbox,summary,related,chatItems,chatDeliveries,contactItems,splitTopic};
}
