import {applicationMemberId} from './wecom-application-member.mjs';
import {existsSync,readFileSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {validateYxxEntryConfig} from './p2-g2-yixiaoxiu-contract.mjs';
import type {YxxEntryConfig} from './p2-g2-yixiaoxiu-contract.mjs';
import {yxxIdentityConfigHash} from './p2-g2-yixiaoxiu-delegated-identity.mjs';
import {createWorkbenchGroupNotificationSender} from './workbench-group-notification-sender.mjs';
import {createP2016InboundScope} from './p2-016-inbound-scope.mjs';
import {applicationMemberBinding,applicationRecipientProof,boundApplicationRecipient} from './yxx-application-member-auth.mjs';
import {assertEpochMsString,formatEpochMsToShanghaiLocal} from './platform/time-contract.mjs';
import {DEFAULT_CLAIM_NOTIFICATION_UNDO_WINDOW_MS,DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS,MAX_NOTIFICATION_UNDO_WINDOW_MS} from './notification-undo-window.mjs';
import type {TicketAppNotificationOptions} from '../../../contracts/workbench_app_notification_contracts.js';
import type {YxxH5RuntimeOptions} from './yxx-h5-runtime.mjs';

import {validReporterSexDictionary,type ReporterSexDictionary} from './reporter-directory-fields.mjs';

export const HUMAN_WORKBENCH_PROFILE='human-v1';
export interface WorkbenchReporterProfileScope {corpId:string;agentId:string;validationProfile:'DEPLOYMENT'|'ISOLATED_TEST'}
export type WorkbenchRole='APP'|'WORKER'|'GATEWAY';
export type MemberEntry=Extract<YxxEntryConfig,{enabled:true}>;
export interface WorkbenchSettings {
 schemaVersion:1;publicOrigin:string;reporterOrigin:string;listenPort:number;transportEnabled:boolean;botInboundEnabled?:boolean;workbenchRemindersEnabled?:boolean;workbenchFollowEnabled?:boolean;workbenchManualReportDraftRecoveryEnabled?:boolean;workbenchSearchEnabled?:boolean;
 closureNotificationUndoWindowMs?:number;claimNotificationUndoWindowMs?:number;
 memberEntry:MemberEntry;bot:{id:string;wsUrl:string;personTargetHashes:string[];groupTargetHashes:string[]};
 appChannelAccountId:string;notificationBindingsFile:string;
 groupRoutes:{botId:string;groupId:string;url:string}[];
}
export interface WorkbenchConfiguration {enabled:true;settings:WorkbenchSettings;databaseUrl:string;identityHashKey:string;reporterHmacSecret:string;appSecret:string;botSecret:string;ioApprovalRef:string;inboundApprovalRef:string;h5Environment?:NodeJS.ProcessEnv;actorAvatarProviderKey?:string}
export interface RoleSettings {groupNotificationTargets?:{botId:string;groupId:string}[];role:WorkbenchRole;reporterOrigin:string;transportEnabled:boolean;botInboundEnabled?:boolean;workbenchRemindersEnabled?:boolean;closureNotificationUndoWindowMs?:number;claimNotificationUndoWindowMs?:number;botId:string;appChannelAccountId:string;notificationBindingsFile:string;memberEntry:MemberEntry;publicOrigin?:string;listenPort?:number;groupRoutes?:WorkbenchSettings['groupRoutes'];personTargetHashes?:string[];groupTargetHashes?:string[]}
export interface ReporterPhones {rootRef:string}
export interface ReporterSelectionSettings {
 bindingsFile:string;
 phoneEnabled:boolean;
 sexDictionary?:ReporterSexDictionary;
 admissionEnabled?:boolean;
}
export interface WorkbenchConfiguration {selectionKey?:string}
export interface ReporterSexSettings {rootRef:string;dictionary:ReporterSexDictionary;sinceEpochMs:string;botEnabled:boolean}
export interface WorkerRoleSettings {reporterSex?:ReporterSexSettings}
export interface WorkbenchSettings {workbenchReporterSex?:ReporterSexSettings}
export interface WorkerRoleSettings {reporterDirectory?:ReporterDirectorySettings&WorkbenchReporterProfileScope;staffRoot?:string;reporterPhones?:ReporterPhones;workbenchMediaEmployeeReadEnabled?:boolean;role:'WORKER';transportEnabled:boolean;botId:string;closureNotificationUndoWindowMs?:number;reporterProfiles?:WorkbenchReporterProfileScope;actorAvatars?:{rootRef:string;validationProfile:'DEPLOYMENT'|'ISOLATED_TEST'}}
export interface ReporterDirectorySettings {directoryIdentityEnabled?:boolean;rootRef:string; departmentIds:string[]; searchGrantsFile?:string;contactCacheKeyFile?:string;manualSyncEnabled?:boolean;quarantineEmployeeConflicts?:boolean;pinyinEnabled?:boolean;candidateSexDictionary?:ReporterSexDictionary;selection?:ReporterSelectionSettings}
export interface WorkbenchSettings {workbenchReporterDirectory?:ReporterDirectorySettings;workbenchStaffRoot?:string;workbenchReporterPhones?:ReporterPhones;workbenchReporterProfilesEnabled?:boolean;workbenchMediaEmployeeReadEnabled?:boolean;workbenchActorAvatarsEnabled?:boolean;workbenchActorAvatarRootRef?:string|null}
export interface RoleSettings {reporterDirectory?:ReporterDirectorySettings;staffRoot?:string;workbenchReporterProfilesEnabled?:boolean;workbenchFollowEnabled?:boolean;workbenchManualReportDraftRecoveryEnabled?:boolean;workbenchSearchEnabled?:boolean;workbenchMediaEmployeeReadEnabled?:boolean;workbenchActorAvatarsEnabled?:boolean}
export function configurationError(field:string):never{throw new Error('HUMAN_WORKBENCH_CONFIG_INVALID:'+field);}
function record(value:unknown,field:string):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))configurationError(field);return value as Record<string,unknown>;}
function exact(value:unknown,keys:readonly string[],field:string){const r=record(value,field);if(Object.keys(r).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(r,k)))configurationError(field);return r;}
function text(value:unknown,field:string,max=512):string{if(typeof value!=='string'||!value||value.length>max||/[\r\n\x00]/u.test(value))configurationError(field);return value;}
function directorySettings(value:unknown,worker=false):ReporterDirectorySettings{
 const field='workbenchReporterDirectory';
 const d=exact({directoryIdentityEnabled:false,searchGrantsFile:null,contactCacheKeyFile:null,selection:null,candidateSexDictionary:null,manualSyncEnabled:false,quarantineEmployeeConflicts:false,pinyinEnabled:false,...record(value,field)},['rootRef','departmentIds','directoryIdentityEnabled','searchGrantsFile','contactCacheKeyFile','selection','candidateSexDictionary','manualSyncEnabled','quarantineEmployeeConflicts','pinyinEnabled'],field);
 if(typeof d.manualSyncEnabled!=='boolean'||typeof d.quarantineEmployeeConflicts!=='boolean'||typeof d.pinyinEnabled!=='boolean')configurationError(field);
 const searchGrantsFile=d.searchGrantsFile===null?null:text(d.searchGrantsFile,field,2048);
 if(searchGrantsFile&&(worker||!isAbsolute(searchGrantsFile)))configurationError(field);
 let candidateSexDictionary:ReporterSexDictionary|undefined;
 if(d.candidateSexDictionary!==null){
  const raw=exact(d.candidateSexDictionary,['male','female'],field);
  candidateSexDictionary={male:text(raw.male,field,32),female:text(raw.female,field,32)};
  if(!validReporterSexDictionary(candidateSexDictionary)||(!worker&&!searchGrantsFile))configurationError(field);
 }
 let selection:ReporterSelectionSettings|undefined;
 if(d.selection!==null){
  if(worker||!searchGrantsFile)configurationError(field);
  const input=exact({sexDictionary:null,admissionEnabled:false,...record(d.selection,field)},['bindingsFile','phoneEnabled','sexDictionary','admissionEnabled'],field);
  const bindingsFile=text(input.bindingsFile,field,2048);
  if(!isAbsolute(bindingsFile)||bindingsFile===searchGrantsFile||typeof input.phoneEnabled!=='boolean')configurationError(field);
  if(typeof input.admissionEnabled!=='boolean')configurationError(field);
  selection={bindingsFile,phoneEnabled:input.phoneEnabled,...(input.admissionEnabled?{admissionEnabled:true}:{})};
  if(input.sexDictionary!==null){
   const raw=exact(input.sexDictionary,['male','female'],field);
   const dictionary={male:text(raw.male,field,32),female:text(raw.female,field,32)};
   if(!validReporterSexDictionary(dictionary))configurationError(field);
   selection.sexDictionary=dictionary;
  }
 }
 const contactCacheKeyFile=d.contactCacheKeyFile===null?null:text(d.contactCacheKeyFile,field,2048);
 if(contactCacheKeyFile&&(!isAbsolute(contactCacheKeyFile)||(!worker&&(!searchGrantsFile||!selection
    ||selection.phoneEnabled||selection.sexDictionary||[searchGrantsFile,selection.bindingsFile].includes(contactCacheKeyFile)))))configurationError(field);
 if(!Array.isArray(d.departmentIds)||!d.departmentIds.length||d.departmentIds.length>5000)configurationError(field);
 const ids=d.departmentIds.map(v=>text(v,field,256));
 const rootRef=text(d.rootRef,field,256);
 if(rootRef.trim()!==rootRef||ids.some(id=>id.trim()!==id)||new Set(ids).size!==ids.length)configurationError(field);
 if(typeof d.directoryIdentityEnabled!=='boolean'||d.directoryIdentityEnabled&&(!contactCacheKeyFile||!worker&&!selection?.admissionEnabled))configurationError(field);
 return {rootRef,departmentIds:ids.sort(),...(d.directoryIdentityEnabled?{directoryIdentityEnabled:true}:{}),...(contactCacheKeyFile?{contactCacheKeyFile}:{}),...(candidateSexDictionary?{candidateSexDictionary}:{}),...(d.manualSyncEnabled?{manualSyncEnabled:true}:{}),...(d.quarantineEmployeeConflicts?{quarantineEmployeeConflicts:true}:{}),...(d.pinyinEnabled?{pinyinEnabled:true}:{}),...(searchGrantsFile?{searchGrantsFile}:{}),...(selection?{selection}:{})};
}
function selectionKey(settings:ReporterSelectionSettings|undefined,env:NodeJS.ProcessEnv){
 if(!settings?.phoneEnabled&&!settings?.sexDictionary)return undefined;
 const key=text(env.THIRD_STAFF_SELECTION_KEY,'THIRD_STAFF_SELECTION_KEY',4096);
 if([env.THIRD_STAFF_INFO_SYNC_KEY,env.APP_SECRET,env.WECOM_BOT_SECRET,env.PILOT_LOG_IDENTITY_HASH_KEY,
    env.P2_016_REPORTER_HMAC_SECRET].includes(key))configurationError('THIRD_STAFF_SELECTION_KEY');
 return key;
}
function origin(value:unknown,field:string){const s=text(value,field);let url:URL;try{url=new URL(s);}catch{configurationError(field);}if(url.origin!==s||url.protocol!=='https:'||url.username||url.password)configurationError(field);return s;}
const h5EnvironmentKeys=['YIXIAOXIU_H5_ENABLED','YIXIAOXIU_H5_MANUAL_SUPPLEMENT_ENABLED','YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED','YIXIAOXIU_H5_PRIVATE_ROOT','YIXIAOXIU_H5_MEDIA_KEY_HEX','YIXIAOXIU_H5_FFMPEG_PATH','YIXIAOXIU_H5_FFPROBE_PATH','YIXIAOXIU_H5_PROGRESS_ENABLED','YIXIAOXIU_H5_PERFORMANCE_ENABLED','YIXIAOXIU_H5_MEDIA_COMPRESSION_ENABLED','YIXIAOXIU_H5_COMPACT_MEDIA_ENABLED','YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT'] as const;
/** No environment default enables H5, a Provider, or an external delivery. */
export function readWorkbenchH5RuntimeOptions(env:NodeJS.ProcessEnv=process.env,{worker=false}:{worker?:boolean}={}):YxxH5RuntimeOptions {
 const compact=env.YIXIAOXIU_H5_COMPACT_MEDIA_ENABLED;
 if(compact!==undefined&&(!['true','false'].includes(compact)||compact==='true'&&env.YIXIAOXIU_H5_ENABLED!=='true'))configurationError('YIXIAOXIU_H5_COMPACT_MEDIA_ENABLED');
 const supplement=env.YIXIAOXIU_H5_MANUAL_SUPPLEMENT_ENABLED;
 if(supplement!==undefined&&(!['true','false'].includes(supplement)||supplement==='true'&&env.YIXIAOXIU_H5_ENABLED!=='true'))configurationError('YIXIAOXIU_H5_MANUAL_SUPPLEMENT_ENABLED');
 const manualFeedback=env.YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED;
 if(manualFeedback!==undefined&&(!['true','false'].includes(manualFeedback)||manualFeedback==='true'&&env.YIXIAOXIU_H5_ENABLED!=='true'))configurationError('YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED');
 const enabled=env.YIXIAOXIU_H5_ENABLED,progress=env.YIXIAOXIU_H5_PROGRESS_ENABLED,performance=env.YIXIAOXIU_H5_PERFORMANCE_ENABLED,compression=env.YIXIAOXIU_H5_MEDIA_COMPRESSION_ENABLED;
 if(enabled!==undefined&&!['true','false'].includes(enabled))configurationError('YIXIAOXIU_H5_ENABLED');
 if(progress!==undefined&&!['true','false'].includes(progress))configurationError('YIXIAOXIU_H5_PROGRESS_ENABLED');
 if(compression!==undefined&&!['true','false'].includes(compression))configurationError('YIXIAOXIU_H5_MEDIA_COMPRESSION_ENABLED');
 if(performance!==undefined&&!['true','false'].includes(performance))configurationError('YIXIAOXIU_H5_PERFORMANCE_ENABLED');
 if(enabled!=='true'){if(compression==='true')configurationError('YIXIAOXIU_H5_MEDIA_COMPRESSION_ENABLED');if(progress==='true')configurationError('YIXIAOXIU_H5_PROGRESS_ENABLED');if(performance==='true')configurationError('YIXIAOXIU_H5_PERFORMANCE_ENABLED');if(env.YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT!==undefined)configurationError('YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT');return {enabled:false};}
 const path=(key:typeof h5EnvironmentKeys[number])=>{const value=text(env[key],key,2048);if(!isAbsolute(value))configurationError(key);return value;};
 const privateRoot=path('YIXIAOXIU_H5_PRIVATE_ROOT'),keyHex=text(env.YIXIAOXIU_H5_MEDIA_KEY_HEX,'YIXIAOXIU_H5_MEDIA_KEY_HEX',64);
 if(!/^[a-fA-F0-9]{64}$/u.test(keyHex))configurationError('YIXIAOXIU_H5_MEDIA_KEY_HEX');
 const result:YxxH5RuntimeOptions={enabled:true,privateRoot,key:Buffer.from(keyHex,'hex'),workbenchProgressEnabled:progress==='true',performanceEnabled:performance==='true',compressionEnabled:compression==='true'};
 if(env.YIXIAOXIU_H5_COMPACT_MEDIA_ENABLED==='true')result.compactMediaEnabled=true;
 if(supplement==='true')result.manualSupplementEnabled=true;
 if(manualFeedback==='true')result.manualFeedbackEnabled=true;
 if(env.YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT!==undefined)result.previousStaticRoot=path('YIXIAOXIU_H5_PREVIOUS_STATIC_ROOT');
 if(worker){result.ffmpegPath=path('YIXIAOXIU_H5_FFMPEG_PATH');result.ffprobePath=path('YIXIAOXIU_H5_FFPROBE_PATH');}
 return result;
}
function hashes(value:unknown,field:string):string[]{if(!Array.isArray(value)||value.length>64||value.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/u.test(v))||new Set(value).size!==value.length)configurationError(field);return value as string[];}
export function readWorkbenchJson(file:string,field='file'):unknown{try{if(!isAbsolute(file)||statSync(file).size>131072)configurationError(field);return JSON.parse(readFileSync(file,'utf8')) as unknown;}catch{configurationError(field);}}
function member(value:unknown,receiveOnly=false):MemberEntry{
 let c:YxxEntryConfig;try{c=validateYxxEntryConfig(value);}catch{configurationError('memberEntry');}
 // This recipe includes the existing H5 self-service/feedback extension, whose contract requires delegated mapping.
 if(!c.enabled||(!['VERIFIED_DELEGATED_MAPPING','VERIFIED_APP_OPENID'].includes(c.identityMode)&&!(receiveOnly&&c.identityMode==='UNVERIFIED')))configurationError('memberEntry.identityMode');
 if(!Number.isSafeInteger(Number(c.agentId))||Number(c.agentId)<1)configurationError('memberEntry.agentId');
 return c;
}
function undoWindowMs(value:unknown,field:string):number{if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>MAX_NOTIFICATION_UNDO_WINDOW_MS)configurationError(field);return value;}
function sexSettings(value:unknown,phones:ReporterPhones|null):ReporterSexSettings{
 const field='workbenchReporterSex';
 const cfg=exact({botEnabled:false,...record(value,field)},['rootRef','dictionary','sinceEpochMs','botEnabled'],field);
 const d=exact(cfg.dictionary,['male','female'],field);
 const dictionary={male:text(d.male,field,32),female:text(d.female,field,32)};
 const rootRef=text(cfg.rootRef,field,256),sinceEpochMs=text(cfg.sinceEpochMs,field,15);
 if(typeof cfg.botEnabled!=='boolean'||!validReporterSexDictionary(dictionary)||rootRef.trim()!==rootRef
    ||(phones&&phones.rootRef!==rootRef)||!/^[1-9][0-9]*$/u.test(sinceEpochMs)||BigInt(sinceEpochMs)>253402271999999n)configurationError(field);
 return {rootRef,dictionary,sinceEpochMs,botEnabled:cfg.botEnabled};
}
function phoneSettings(value:unknown):ReporterPhones{
 const p=exact(value,['rootRef'],'workbenchReporterPhones');
 return {rootRef:text(p.rootRef,'workbenchReporterPhones.rootRef',256)};
}
export function parseWorkbenchSettings(value:unknown):WorkbenchSettings{
 const raw=record(value,'settings');
 // Search is part of the explicitly selected human-v1 APP recipe only.
 const r=exact({workbenchReporterDirectory:null,workbenchStaffRoot:null,workbenchReporterPhones:null,workbenchReporterSex:null,workbenchManualReportDraftRecoveryEnabled:false,workbenchSearchEnabled:true,botInboundEnabled:false,workbenchRemindersEnabled:false,workbenchFollowEnabled:false,workbenchReporterProfilesEnabled:false,workbenchMediaEmployeeReadEnabled:false,workbenchActorAvatarsEnabled:false,workbenchActorAvatarRootRef:null,closureNotificationUndoWindowMs:DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS,claimNotificationUndoWindowMs:DEFAULT_CLAIM_NOTIFICATION_UNDO_WINDOW_MS,...raw},['workbenchReporterDirectory','workbenchStaffRoot','workbenchReporterPhones','workbenchReporterSex','schemaVersion','publicOrigin','reporterOrigin','listenPort','transportEnabled','botInboundEnabled','workbenchRemindersEnabled','workbenchFollowEnabled','workbenchManualReportDraftRecoveryEnabled','workbenchSearchEnabled','workbenchReporterProfilesEnabled','workbenchActorAvatarsEnabled','workbenchMediaEmployeeReadEnabled','workbenchActorAvatarRootRef','closureNotificationUndoWindowMs','claimNotificationUndoWindowMs','memberEntry','bot','appChannelAccountId','notificationBindingsFile','groupRoutes'],'settings');
 if(r.schemaVersion!==1)configurationError('schemaVersion');
 if(typeof r.transportEnabled!=='boolean')configurationError('transportEnabled');
 if(typeof r.botInboundEnabled!=='boolean')configurationError('botInboundEnabled');
 if(typeof r.workbenchMediaEmployeeReadEnabled!=='boolean')configurationError('workbenchMediaEmployeeReadEnabled');
 if(typeof r.workbenchActorAvatarsEnabled!=='boolean')configurationError('workbenchActorAvatarsEnabled');
 if(r.workbenchActorAvatarsEnabled)text(r.workbenchActorAvatarRootRef,'workbenchActorAvatarRootRef',256);else if(r.workbenchActorAvatarRootRef!==null)configurationError('workbenchActorAvatarRootRef');
 if(typeof r.workbenchRemindersEnabled!=='boolean')configurationError('workbenchRemindersEnabled');
 if(typeof r.workbenchManualReportDraftRecoveryEnabled!=='boolean')configurationError('workbenchManualReportDraftRecoveryEnabled');
 if(typeof r.workbenchSearchEnabled!=='boolean')configurationError('workbenchSearchEnabled');
 if(typeof r.workbenchFollowEnabled!=='boolean')configurationError('workbenchFollowEnabled');
 if(typeof r.workbenchReporterProfilesEnabled!=='boolean')configurationError('workbenchReporterProfilesEnabled');
 const closureWindow=undoWindowMs(r.closureNotificationUndoWindowMs,'closureNotificationUndoWindowMs');
 const claimWindow=undoWindowMs(r.claimNotificationUndoWindowMs,'claimNotificationUndoWindowMs');
 if(typeof r.listenPort!=='number'||!Number.isInteger(r.listenPort)||r.listenPort<1024||r.listenPort>65535)configurationError('listenPort');
 const m=member(r.memberEntry,r.botInboundEnabled&&!r.transportEnabled),b=exact(r.bot,['id','wsUrl','personTargetHashes','groupTargetHashes'],'bot');
 const id=text(b.id,'bot.id',128),wsUrl=text(b.wsUrl,'bot.wsUrl');if(id!==m.botId||!/^wss:\/\//u.test(wsUrl))configurationError('bot');
 const people=hashes(b.personTargetHashes,'bot.personTargetHashes'),groups=hashes(b.groupTargetHashes,'bot.groupTargetHashes');
 if(!r.botInboundEnabled)try{createP2016InboundScope({bot_id:id,person_hashes:people,group_hashes:groups});}catch{configurationError('bot.scope');}
 const file=text(r.notificationBindingsFile,'notificationBindingsFile',2048);if(!isAbsolute(file))configurationError('notificationBindingsFile');
 if(!Array.isArray(r.groupRoutes))configurationError('groupRoutes');
 const routes=r.groupRoutes.map(v=>{const route=exact(v,['botId','groupId','url'],'groupRoutes');return {botId:text(route.botId,'groupRoutes.botId',128),groupId:text(route.groupId,'groupRoutes.groupId'),url:text(route.url,'groupRoutes.url',2048)};});
 // Reuse the actual adapter's closed endpoint rules; no database or Provider call.
 try{createWorkbenchGroupNotificationSender({pool:{query:async()=>{throw Error('CONFIG_CHECK_DATABASE_FORBIDDEN');}},routes});}catch{configurationError('groupRoutes');}
 if(routes.some(route=>route.botId!==id))configurationError('groupRoutes');
 if(routes.some(route=>!groups.includes(createHash('sha256').update(route.groupId).digest('hex'))))configurationError('groupRoutes.scope');
 const reporterDirectory=r.workbenchReporterDirectory===null?null:directorySettings(r.workbenchReporterDirectory);
 if(reporterDirectory?.directoryIdentityEnabled&&m.identityMode!=='VERIFIED_APP_OPENID')configurationError('workbenchReporterDirectory.directoryIdentityEnabled');
 if(reporterDirectory?.selection&&m.identityMode==='UNVERIFIED')configurationError('workbenchReporterDirectory.selection');
 const staffRoot=r.workbenchStaffRoot===null?null:text(r.workbenchStaffRoot,'workbenchStaffRoot',256);
 if(staffRoot&&!r.workbenchReporterProfilesEnabled)configurationError('workbenchStaffRoot');
 const phones=r.workbenchReporterPhones===null?null:phoneSettings(r.workbenchReporterPhones);
 if(phones&&(!r.workbenchReporterProfilesEnabled||m.identityMode!=='VERIFIED_APP_OPENID'))configurationError('workbenchReporterPhones');
 const sex=r.workbenchReporterSex===null?null:sexSettings(r.workbenchReporterSex,phones);
 if(reporterDirectory?.contactCacheKeyFile&&(!sex||reporterDirectory.rootRef!==sex.rootRef||reporterDirectory.candidateSexDictionary?.male!==sex.dictionary.male||reporterDirectory.candidateSexDictionary.female!==sex.dictionary.female))configurationError('workbenchReporterDirectory');
 if(sex&&(!r.workbenchReporterProfilesEnabled||m.identityMode!=='VERIFIED_APP_OPENID'))configurationError('workbenchReporterSex');
 return {schemaVersion:1,...(sex?{workbenchReporterSex:sex}:{}),...(reporterDirectory?{workbenchReporterDirectory:reporterDirectory}:{}),...(staffRoot?{workbenchStaffRoot:staffRoot}:{}),...(phones?{workbenchReporterPhones:phones}:{}),publicOrigin:origin(r.publicOrigin,'publicOrigin'),reporterOrigin:origin(r.reporterOrigin,'reporterOrigin'),listenPort:r.listenPort,transportEnabled:r.transportEnabled,botInboundEnabled:r.botInboundEnabled,workbenchRemindersEnabled:r.workbenchRemindersEnabled,workbenchFollowEnabled:r.workbenchFollowEnabled,workbenchManualReportDraftRecoveryEnabled:r.workbenchManualReportDraftRecoveryEnabled,workbenchSearchEnabled:r.workbenchSearchEnabled,workbenchReporterProfilesEnabled:r.workbenchReporterProfilesEnabled,workbenchMediaEmployeeReadEnabled:r.workbenchMediaEmployeeReadEnabled,workbenchActorAvatarsEnabled:r.workbenchActorAvatarsEnabled,workbenchActorAvatarRootRef:r.workbenchActorAvatarsEnabled?String(r.workbenchActorAvatarRootRef):null,closureNotificationUndoWindowMs:closureWindow,claimNotificationUndoWindowMs:claimWindow,memberEntry:m,
  bot:{id,wsUrl,personTargetHashes:people,groupTargetHashes:groups},appChannelAccountId:text(r.appChannelAccountId,'appChannelAccountId',128),notificationBindingsFile:file,groupRoutes:routes};
}
export function readHumanWorkbenchConfiguration(env:NodeJS.ProcessEnv=process.env,{isolatedBoundaries=false}={}):WorkbenchConfiguration|{enabled:false}{
 if(env.WORKBENCH_RUNTIME_PROFILE===undefined)return {enabled:false};
 if(env.WORKBENCH_RUNTIME_PROFILE!==HUMAN_WORKBENCH_PROFILE)configurationError('WORKBENCH_RUNTIME_PROFILE');
 const settings=parseWorkbenchSettings(readWorkbenchJson(text(env.WORKBENCH_RUNTIME_CONFIG,'WORKBENCH_RUNTIME_CONFIG',2048),'WORKBENCH_RUNTIME_CONFIG'));
 const databaseUrl=text(env.PILOT_DATABASE_URL,'PILOT_DATABASE_URL',4096);let db:URL;try{db=new URL(databaseUrl);}catch{configurationError('PILOT_DATABASE_URL');}if(!['postgres:','postgresql:'].includes(db.protocol))configurationError('PILOT_DATABASE_URL');
 const identityHashKey=text(env.PILOT_LOG_IDENTITY_HASH_KEY,'PILOT_LOG_IDENTITY_HASH_KEY');if(identityHashKey.length<16)configurationError('PILOT_LOG_IDENTITY_HASH_KEY');
 const reporterHmacSecret=text(env.P2_016_REPORTER_HMAC_SECRET,'P2_016_REPORTER_HMAC_SECRET');if(Buffer.byteLength(reporterHmacSecret)<32||reporterHmacSecret===identityHashKey)configurationError('P2_016_REPORTER_HMAC_SECRET');
 const appSecret=text(env.APP_SECRET,'APP_SECRET'),botSecret=settings.transportEnabled||settings.botInboundEnabled?text(env.WECOM_BOT_SECRET,'WECOM_BOT_SECRET'):'';
 const ioApprovalRef=settings.transportEnabled?text(env.WORKBENCH_EXTERNAL_IO_APPROVAL_REF,'WORKBENCH_EXTERNAL_IO_APPROVAL_REF'):'';
 const inboundApprovalRef=settings.botInboundEnabled?text(env.WORKBENCH_INBOUND_IO_APPROVAL_REF,'WORKBENCH_INBOUND_IO_APPROVAL_REF'):'';
 if(settings.transportEnabled&&!isolatedBoundaries&&(env.WORKBENCH_EXTERNAL_IO_APPROVED!=='true'||settings.memberEntry.proofKind!=='LIVE'||settings.memberEntry.validationProfile!=='DEPLOYMENT'))configurationError('WORKBENCH_EXTERNAL_IO_APPROVED');
 if(settings.botInboundEnabled&&!isolatedBoundaries&&(env.WORKBENCH_INBOUND_IO_APPROVED!=='true'||settings.memberEntry.validationProfile!=='DEPLOYMENT'))configurationError('WORKBENCH_INBOUND_IO_APPROVED');
 if(!isolatedBoundaries&&settings.memberEntry.validationProfile!=='DEPLOYMENT')configurationError('memberEntry.validationProfile');
 if(settings.memberEntry.identityMode==='VERIFIED_DELEGATED_MAPPING')validateNotificationBindings(settings.notificationBindingsFile,settings.memberEntry);
 const h5=readWorkbenchH5RuntimeOptions(env,{worker:true});
 if(settings.workbenchReporterSex&&!settings.workbenchReporterSex.botEnabled&&!h5.enabled)configurationError('workbenchReporterSex');
 if(settings.workbenchReporterPhones&&!h5.enabled)configurationError('workbenchReporterPhones');
 if(settings.workbenchMediaEmployeeReadEnabled&&!h5.enabled)configurationError('workbenchMediaEmployeeReadEnabled');
 if(h5.enabled&&!['VERIFIED_DELEGATED_MAPPING','VERIFIED_APP_OPENID'].includes(settings.memberEntry.identityMode))configurationError('memberEntry.identityMode');
 const h5Environment:NodeJS.ProcessEnv={};if(h5.enabled)for(const key of h5EnvironmentKeys)if(env[key]!==undefined)h5Environment[key]=env[key];
 const actorAvatarProviderKey=settings.workbenchReporterDirectory||settings.workbenchActorAvatarsEnabled||settings.workbenchStaffRoot||settings.workbenchReporterSex||settings.workbenchReporterPhones?text(env.THIRD_STAFF_INFO_SYNC_KEY,'THIRD_STAFF_INFO_SYNC_KEY',4096):undefined;
 const selectedKey=selectionKey(settings.workbenchReporterDirectory?.selection,env);
 h5.key?.fill(0);
 return {enabled:true,settings,databaseUrl,identityHashKey,reporterHmacSecret,appSecret,botSecret,ioApprovalRef,inboundApprovalRef,...(h5.enabled?{h5Environment}:{}),...(actorAvatarProviderKey?{actorAvatarProviderKey}:{}),...(selectedKey?{selectionKey:selectedKey}:{})};
}
interface NotificationBindings {validUntilEpochMs:string;members:{native:boolean;memberUserId:string;bindingProofRef:string;accountStatus:string;bindingState:string;messageReachability:string}[];mentions:{botId:string;groupId:string;reporterUserId:string;mentionUserId:string;namespaceProofRef:string}[]}
function validateNotificationBindings(file:string,m:MemberEntry):NotificationBindings{
 const r=exact(readWorkbenchJson(file,'notificationBindingsFile'),['schemaVersion','mappingConfigHash','mappingProofRef','proofKind','validUntilEpochMs','members','mentions'],'notificationBindings');
 const native=m.identityMode==='VERIFIED_APP_OPENID'&&r.mappingConfigHash===yxxIdentityConfigHash(m);
 // Previously approved delegated files remain valid only for userid entries.
 const legacy=m.identityMode==='VERIFIED_APP_OPENID'&&m.reporterUserIds?{...m,identityMode:'VERIFIED_DELEGATED_MAPPING' as const}:m;
 if(r.schemaVersion!==1||!native&&r.mappingConfigHash!==yxxIdentityConfigHash(legacy)||r.mappingProofRef!==m.proofRef||r.proofKind!==m.proofKind)configurationError('notificationBindings.authority');
 if(typeof r.validUntilEpochMs!=='string'||!/^\d{13}$/u.test(r.validUntilEpochMs)||BigInt(r.validUntilEpochMs)<=BigInt(Date.now()))configurationError('notificationBindings.validUntilEpochMs');
 if(!Array.isArray(r.members)||r.members.length>32||!Array.isArray(r.mentions)||r.mentions.length>256)configurationError('notificationBindings.targets');
 const members=r.members.map(v=>{
  const open=native&&Object.hasOwn(record(v,'notificationBindings.members'),'openUserId');
  const key=open?'openUserId':'memberUserId';
  const a=exact(v,[key,'bindingProofRef','accountStatus','bindingState','messageReachability'],'notificationBindings.members');
  const id=text(a[key],key,open?64:256);if(!/^[A-Za-z0-9][A-Za-z0-9_.@-]{0,255}$/u.test(id)||id==='@all')configurationError('memberUserId');
  if(typeof a.accountStatus!=='string'||typeof a.bindingState!=='string'||typeof a.messageReachability!=='string'
    ||!['ACTIVE','DISABLED','UNKNOWN'].includes(a.accountStatus)||!['VERIFIED','REVOKED','UNKNOWN'].includes(a.bindingState)||!['REACHABLE','UNREACHABLE','UNKNOWN'].includes(a.messageReachability))configurationError('notificationBindings.qualification');
  return {native:open,memberUserId:id,bindingProofRef:text(a.bindingProofRef,'bindingProofRef',256),accountStatus:a.accountStatus,bindingState:a.bindingState,messageReachability:a.messageReachability};});
 const mentions=r.mentions.map(v=>{const a=exact(v,['botId','groupId','reporterUserId','mentionUserId','namespaceProofRef'],'notificationBindings.mentions');const id=text(a.mentionUserId,'mentionUserId',256);if(id==='@all')configurationError('mentionUserId');return {botId:text(a.botId,'botId'),groupId:text(a.groupId,'groupId'),reporterUserId:text(a.reporterUserId,'reporterUserId'),mentionUserId:id,namespaceProofRef:text(a.namespaceProofRef,'namespaceProofRef',256)};});
 if(new Set(members.map(v=>JSON.stringify([v.native,v.memberUserId.toLowerCase()]))).size!==members.length||new Set(mentions.map(v=>JSON.stringify([v.botId,v.groupId,v.reporterUserId]))).size!==mentions.length)configurationError('notificationBindings.duplicate');
 return {validUntilEpochMs:r.validUntilEpochMs,members,mentions};
}
/** Operator-supplied current verified authority, re-read at each qualification. No inferred directory/OAuth send rights. */
export function createWorkbenchNotificationOptions(settings:Pick<RoleSettings,'memberEntry'|'appChannelAccountId'|'notificationBindingsFile'>,reporterHmacSecret:string):TicketAppNotificationOptions{
 const m=settings.memberEntry;
 if(!['VERIFIED_DELEGATED_MAPPING','VERIFIED_APP_OPENID'].includes(m.identityMode))configurationError('notificationBindings.authority');
 return {enabled:true,...(m.identityMode==='VERIFIED_APP_OPENID'?{identityMode:'VERIFIED_APP_OPENID' as const}:{}),authority:{sourceCorpScope:m.corpId,sourceAppScope:m.agentId,channelAccountId:settings.appChannelAccountId,mappingConfigHash:yxxIdentityConfigHash(m),mappingProofRef:m.proofRef as string,proofKind:m.proofKind as 'LIVE'|'SYNTHETIC',validationProfile:m.validationProfile},
  targetResolver:{localOnly:true,async resolveCurrentTarget(input){
   input.signal.throwIfAborted();const epoch=assertEpochMsString(String(Date.now()));
   const base={schema_version:1,source_kind:input.source_kind,scope:input.scope,checked_at:formatEpochMsToShanghaiLocal(epoch),checked_at_epoch_ms:epoch};
   if(input.manualDirectory){
    const deny={...base,state:'NOT_ELIGIBLE' as const,reason:'UNREACHABLE' as const};
    const {scope,openId}=input.manualDirectory;
    if(input.source_kind!=='VERIFIED_MANUAL_REPORT'||input.recipient||m.identityMode!=='VERIFIED_APP_OPENID'
      ||input.scope.sourceCorpScope!==m.corpId||input.scope.sourceAppScope!==m.agentId||input.scope.proofRef!==m.proofRef
      ||!/^workbench-reporter:[a-f0-9]{64}$/u.test(scope)||!applicationMemberId(openId)
      ||applicationMemberBinding(reporterHmacSecret,m,openId,null)!==input.scope.scopeHash)return deny;
    // Explicit native-only organization policy. A v1 list never implicitly
    // authorizes the directory. Bad or expired policy cannot block intake.
    try{
      const policy=exact(readWorkbenchJson(settings.notificationBindingsFile+'.directory.json','notificationBindingsFile'),
        ['schemaVersion','mappingConfigHash','mappingProofRef','proofKind','validUntilEpochMs','manualDirectoryScope','deniedOwners'],'notificationBindings');
      if(policy.schemaVersion!==2||policy.mappingConfigHash!==yxxIdentityConfigHash(m)
        ||policy.mappingProofRef!==m.proofRef||policy.proofKind!==m.proofKind||policy.manualDirectoryScope!==scope
        ||typeof policy.validUntilEpochMs!=='string'||!/^\d{13}$/u.test(policy.validUntilEpochMs)||Number(policy.validUntilEpochMs)<=Date.now()
        ||!Array.isArray(policy.deniedOwners)||policy.deniedOwners.some(value=>typeof value!=='string'||!/^[a-f0-9]{64}$/u.test(value))
        ||policy.deniedOwners.includes(input.scope.scopeHash))return deny;
    }catch{return deny;}
    return {...base,state:'ELIGIBLE',target:{provider:'WECOM_APP',channel_account_id:settings.appChannelAccountId,target_type:'PERSON',target_id:openId},
      verification:{mapping_config_hash:yxxIdentityConfigHash(m),mapping_proof_ref:m.proofRef,binding_proof_ref:m.proofRef,
        proof_kind:m.proofKind,account_status:'ACTIVE',binding_state:'VERIFIED',message_reachability:'REACHABLE'}};
   }
   if(m.identityMode==='VERIFIED_APP_OPENID'&&input.recipient){
    let recipient;try{recipient=boundApplicationRecipient(input.recipient);}catch{return {...base,state:'NOT_ELIGIBLE',reason:'NO_MAPPING'};}
    if(input.source_kind!=='WEB_REQUEST'||input.scope.sourceCorpScope!==m.corpId||input.scope.sourceAppScope!==m.agentId||input.scope.proofRef!==m.proofRef
      ||applicationRecipientProof(reporterHmacSecret,input.scope,recipient.member_id)!==recipient.proof_ref)return {...base,state:'NOT_ELIGIBLE',reason:'SCOPE_MISMATCH'};
    return {...base,state:'ELIGIBLE',target:{provider:'WECOM_APP',channel_account_id:settings.appChannelAccountId,target_type:'PERSON',target_id:recipient.member_id},verification:{mapping_config_hash:yxxIdentityConfigHash(m),mapping_proof_ref:m.proofRef,binding_proof_ref:m.proofRef,proof_kind:m.proofKind,account_status:'ACTIVE',binding_state:'VERIFIED',message_reachability:'REACHABLE'}};
   }
   // A manual direct binding is separate from Web request signatures and
   // from equally spelled delegated userids. Missing approval stays unreachable.
   if(m.identityMode==='VERIFIED_APP_OPENID'&&!m.reporterUserIds
      &&(input.source_kind!=='VERIFIED_MANUAL_REPORT'||!existsSync(settings.notificationBindingsFile)))return {...base,state:'NOT_ELIGIBLE',reason:'NO_MAPPING'};
   const bindings=validateNotificationBindings(settings.notificationBindingsFile,m);
   const found=bindings.members.find(v=>v.bindingProofRef===input.scope.proofRef
     &&(v.native?input.source_kind==='VERIFIED_MANUAL_REPORT':!!m.reporterUserIds)
     &&applicationMemberBinding(reporterHmacSecret,m,v.memberUserId,v.native?null:v.memberUserId)===input.scope.scopeHash);
   if(!found)return {...base,state:'NOT_ELIGIBLE',reason:'NO_MAPPING'};
   if(found.accountStatus!=='ACTIVE'||found.bindingState!=='VERIFIED'||found.messageReachability!=='REACHABLE')return {...base,state:'NOT_ELIGIBLE',reason:found.bindingState==='REVOKED'||found.accountStatus==='DISABLED'?'REVOKED':found.messageReachability==='UNREACHABLE'?'UNREACHABLE':'UNKNOWN'};
   return {...base,state:'ELIGIBLE',target:{provider:'WECOM_APP',channel_account_id:settings.appChannelAccountId,target_type:'PERSON',target_id:found.memberUserId},verification:{mapping_config_hash:yxxIdentityConfigHash(m),mapping_proof_ref:m.proofRef,binding_proof_ref:found.bindingProofRef,proof_kind:m.proofKind,account_status:'ACTIVE',binding_state:'VERIFIED',message_reachability:'REACHABLE'}};
  }}};
}
export function resolveWorkbenchMention(settings:RoleSettings,input:{botId:string;groupId:string;reporterUserId:string}):string|null{
 const member=settings.memberEntry.identityMode==='VERIFIED_APP_OPENID'?{...settings.memberEntry,identityMode:'VERIFIED_DELEGATED_MAPPING' as const}:settings.memberEntry;
 const bindings=validateNotificationBindings(settings.notificationBindingsFile,member);
 return bindings.mentions.find(v=>v.botId===input.botId&&v.groupId===input.groupId&&v.reporterUserId===input.reporterUserId)?.mentionUserId??null;
}
export function workbenchRoleEnvironment(c:WorkbenchConfiguration,role:WorkbenchRole):NodeJS.ProcessEnv{
 const s=c.settings;
 if(role==='WORKER')return {WORKBENCH_RUNTIME_PROFILE:HUMAN_WORKBENCH_PROFILE,WORKBENCH_ROLE_SETTINGS:JSON.stringify({role,...(s.workbenchReporterDirectory?{reporterDirectory:{settings:{rootRef:s.workbenchReporterDirectory.rootRef,departmentIds:s.workbenchReporterDirectory.departmentIds,...(s.workbenchReporterDirectory.directoryIdentityEnabled?{directoryIdentityEnabled:true}:{}),...(s.workbenchReporterDirectory.candidateSexDictionary?{candidateSexDictionary:s.workbenchReporterDirectory.candidateSexDictionary}:{}),...(s.workbenchReporterDirectory.contactCacheKeyFile?{contactCacheKeyFile:s.workbenchReporterDirectory.contactCacheKeyFile}:{}),...(s.workbenchReporterDirectory.quarantineEmployeeConflicts?{quarantineEmployeeConflicts:true}:{}),...(s.workbenchReporterDirectory.pinyinEnabled?{pinyinEnabled:true}:{}),...(s.workbenchReporterDirectory.manualSyncEnabled?{manualSyncEnabled:true}:{})},corpId:s.memberEntry.corpId,agentId:s.memberEntry.agentId,validationProfile:s.memberEntry.validationProfile}}:{}),...(s.workbenchStaffRoot?{staffRoot:s.workbenchStaffRoot}:{}),transportEnabled:s.transportEnabled,botId:s.bot.id,closureNotificationUndoWindowMs:s.closureNotificationUndoWindowMs??DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS,...(s.workbenchMediaEmployeeReadEnabled?{workbenchMediaEmployeeReadEnabled:true}:{}),...(s.workbenchReporterPhones?{reporterPhones:s.workbenchReporterPhones}:{}),...(s.workbenchReporterSex?{reporterSex:s.workbenchReporterSex}:{}),...(s.workbenchActorAvatarsEnabled?{actorAvatars:{rootRef:s.workbenchActorAvatarRootRef,validationProfile:s.memberEntry.validationProfile}}:{}),...(s.workbenchReporterProfilesEnabled?{reporterProfiles:{corpId:s.memberEntry.corpId,agentId:s.memberEntry.agentId,validationProfile:s.memberEntry.validationProfile}}:{})}),PILOT_LOG_IDENTITY_HASH_KEY:c.identityHashKey,P2_016_REPORTER_HMAC_SECRET:c.reporterHmacSecret,...c.h5Environment,...(s.workbenchReporterDirectory||s.workbenchActorAvatarsEnabled||s.workbenchStaffRoot||s.workbenchReporterSex||s.workbenchReporterPhones?{THIRD_STAFF_INFO_SYNC_KEY:c.actorAvatarProviderKey}:{}),...(s.workbenchReporterProfilesEnabled?{APP_SECRET:c.appSecret}:{})};
 const settings:RoleSettings={role,reporterOrigin:s.reporterOrigin,transportEnabled:s.transportEnabled,botInboundEnabled:s.botInboundEnabled??false,botId:s.bot.id,memberEntry:s.memberEntry,appChannelAccountId:s.appChannelAccountId,notificationBindingsFile:s.notificationBindingsFile,
  ...(role==='APP'?{...(s.workbenchReporterDirectory?{reporterDirectory:s.workbenchReporterDirectory}:{}),...(s.workbenchStaffRoot?{staffRoot:s.workbenchStaffRoot}:{}),publicOrigin:s.publicOrigin,listenPort:s.listenPort,workbenchRemindersEnabled:s.workbenchRemindersEnabled??false,workbenchFollowEnabled:s.workbenchFollowEnabled??false,workbenchManualReportDraftRecoveryEnabled:s.workbenchManualReportDraftRecoveryEnabled===true,workbenchSearchEnabled:s.workbenchSearchEnabled===true,workbenchReporterProfilesEnabled:s.workbenchReporterProfilesEnabled??false,workbenchMediaEmployeeReadEnabled:s.workbenchMediaEmployeeReadEnabled??false,workbenchActorAvatarsEnabled:s.workbenchActorAvatarsEnabled??false,closureNotificationUndoWindowMs:s.closureNotificationUndoWindowMs??DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS,claimNotificationUndoWindowMs:s.claimNotificationUndoWindowMs??DEFAULT_CLAIM_NOTIFICATION_UNDO_WINDOW_MS,groupNotificationTargets:s.groupRoutes.map(({botId,groupId})=>({botId,groupId}))}:{}),...(role==='GATEWAY'?{groupRoutes:s.groupRoutes,personTargetHashes:s.bot.personTargetHashes,groupTargetHashes:s.bot.groupTargetHashes}:{})};
 return {WORKBENCH_RUNTIME_PROFILE:HUMAN_WORKBENCH_PROFILE,WORKBENCH_ROLE_SETTINGS:JSON.stringify(settings),PILOT_LOG_IDENTITY_HASH_KEY:c.identityHashKey,P2_016_REPORTER_HMAC_SECRET:c.reporterHmacSecret,
  ...(role==='APP'&&c.selectionKey?{THIRD_STAFF_SELECTION_KEY:c.selectionKey}:{}),
  ...(role==='APP'&&c.h5Environment?Object.fromEntries(Object.entries(c.h5Environment).filter(([key])=>!['YIXIAOXIU_H5_FFMPEG_PATH','YIXIAOXIU_H5_FFPROBE_PATH'].includes(key))):{}),
  ...(role==='APP'||role==='GATEWAY'&&(s.transportEnabled||s.botInboundEnabled)?{APP_SECRET:c.appSecret}:{}),...(role==='GATEWAY'&&s.transportEnabled?{WORKBENCH_EXTERNAL_IO_APPROVED:'true',WORKBENCH_EXTERNAL_IO_APPROVAL_REF:c.ioApprovalRef}:{}),
  ...(role==='GATEWAY'&&s.botInboundEnabled?{WORKBENCH_INBOUND_IO_APPROVED:'true',WORKBENCH_INBOUND_IO_APPROVAL_REF:c.inboundApprovalRef}:{})};
}
export function readWorkbenchRoleSettings(role:WorkbenchRole,env:NodeJS.ProcessEnv=process.env):RoleSettings{
 if(role==='WORKER')configurationError('role');
 if(env.WORKBENCH_RUNTIME_PROFILE!==HUMAN_WORKBENCH_PROFILE)configurationError('WORKBENCH_RUNTIME_PROFILE');
 let r:Record<string,unknown>;try{r=record(JSON.parse(env.WORKBENCH_ROLE_SETTINGS??''),'WORKBENCH_ROLE_SETTINGS');}catch{configurationError('WORKBENCH_ROLE_SETTINGS');}
 if(r.role!==role||typeof r.transportEnabled!=='boolean')configurationError('role');
 if(r.botInboundEnabled!==undefined&&typeof r.botInboundEnabled!=='boolean')configurationError('botInboundEnabled');
 if(r.workbenchRemindersEnabled!==undefined&&(role!=='APP'||typeof r.workbenchRemindersEnabled!=='boolean'))configurationError('workbenchRemindersEnabled');
 if(r.workbenchManualReportDraftRecoveryEnabled!==undefined&&(role!=='APP'||typeof r.workbenchManualReportDraftRecoveryEnabled!=='boolean'))configurationError('workbenchManualReportDraftRecoveryEnabled');
 if(r.workbenchSearchEnabled!==undefined&&(role!=='APP'||typeof r.workbenchSearchEnabled!=='boolean'))configurationError('workbenchSearchEnabled');
 if(r.workbenchFollowEnabled!==undefined&&(role!=='APP'||typeof r.workbenchFollowEnabled!=='boolean'))configurationError('workbenchFollowEnabled');
 if(r.workbenchReporterProfilesEnabled!==undefined&&(role!=='APP'||typeof r.workbenchReporterProfilesEnabled!=='boolean'))configurationError('workbenchReporterProfilesEnabled');
 if(r.workbenchMediaEmployeeReadEnabled!==undefined&&(role!=='APP'||typeof r.workbenchMediaEmployeeReadEnabled!=='boolean'))configurationError('workbenchMediaEmployeeReadEnabled');
 if(r.workbenchActorAvatarsEnabled!==undefined&&(role!=='APP'||typeof r.workbenchActorAvatarsEnabled!=='boolean'))configurationError('workbenchActorAvatarsEnabled');
 if(r.closureNotificationUndoWindowMs!==undefined&&(role!=='APP'||typeof r.closureNotificationUndoWindowMs!=='number'))configurationError('closureNotificationUndoWindowMs');
 if(r.claimNotificationUndoWindowMs!==undefined&&(role!=='APP'||typeof r.claimNotificationUndoWindowMs!=='number'))configurationError('claimNotificationUndoWindowMs');
 const m=member(r.memberEntry,r.botInboundEnabled===true&&!r.transportEnabled);origin(r.reporterOrigin,'reporterOrigin');text(r.botId,'botId');text(r.appChannelAccountId,'appChannelAccountId');
 if(m.botId!==r.botId)configurationError('botId');
 const file=text(r.notificationBindingsFile,'notificationBindingsFile');if(m.identityMode==='VERIFIED_DELEGATED_MAPPING')validateNotificationBindings(file,m);
 if(text(env.PILOT_LOG_IDENTITY_HASH_KEY,'PILOT_LOG_IDENTITY_HASH_KEY').length<16)configurationError('PILOT_LOG_IDENTITY_HASH_KEY');
 if(Buffer.byteLength(text(env.P2_016_REPORTER_HMAC_SECRET,'P2_016_REPORTER_HMAC_SECRET'))<32||env.P2_016_REPORTER_HMAC_SECRET===env.PILOT_LOG_IDENTITY_HASH_KEY)configurationError('P2_016_REPORTER_HMAC_SECRET');
 if(role==='APP'){origin(r.publicOrigin,'publicOrigin');if(!Number.isInteger(r.listenPort))configurationError('listenPort');text(env.APP_SECRET,'APP_SECRET');}
 if(role==='GATEWAY'&&r.transportEnabled&&env.WORKBENCH_EXTERNAL_IO_APPROVED!=='true')configurationError('WORKBENCH_EXTERNAL_IO_APPROVED');
 if(role==='GATEWAY'&&r.botInboundEnabled){if(env.WORKBENCH_INBOUND_IO_APPROVED!=='true')configurationError('WORKBENCH_INBOUND_IO_APPROVED');text(env.WORKBENCH_INBOUND_IO_APPROVAL_REF,'WORKBENCH_INBOUND_IO_APPROVAL_REF');text(env.APP_SECRET,'APP_SECRET');}
 const result:RoleSettings={role,reporterOrigin:origin(r.reporterOrigin,'reporterOrigin'),transportEnabled:r.transportEnabled,botInboundEnabled:r.botInboundEnabled===true,botId:text(r.botId,'botId'),appChannelAccountId:text(r.appChannelAccountId,'appChannelAccountId'),notificationBindingsFile:file,memberEntry:m};
 if(role==='APP'){
  if(r.reporterDirectory!==undefined)result.reporterDirectory=directorySettings(r.reporterDirectory);
  if(result.reporterDirectory?.directoryIdentityEnabled&&m.identityMode!=='VERIFIED_APP_OPENID')configurationError('workbenchReporterDirectory.directoryIdentityEnabled');
  if(result.reporterDirectory?.selection&&m.identityMode==='UNVERIFIED')configurationError('workbenchReporterDirectory.selection');
  selectionKey(result.reporterDirectory?.selection,env);
  if(r.staffRoot!==undefined)result.staffRoot=text(r.staffRoot,'staffRoot',256);
  result.workbenchRemindersEnabled=r.workbenchRemindersEnabled===true;
  result.workbenchManualReportDraftRecoveryEnabled=r.workbenchManualReportDraftRecoveryEnabled===true;
  result.workbenchSearchEnabled=r.workbenchSearchEnabled===true;
  result.workbenchFollowEnabled=r.workbenchFollowEnabled===true;
  if(r.workbenchActorAvatarsEnabled!==undefined&&typeof r.workbenchActorAvatarsEnabled!=='boolean')configurationError('workbenchActorAvatarsEnabled');
  result.workbenchMediaEmployeeReadEnabled=r.workbenchMediaEmployeeReadEnabled===true;
  result.workbenchActorAvatarsEnabled=r.workbenchActorAvatarsEnabled===true;
  result.workbenchReporterProfilesEnabled=r.workbenchReporterProfilesEnabled===true;
  result.closureNotificationUndoWindowMs=r.closureNotificationUndoWindowMs===undefined?DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS:undoWindowMs(r.closureNotificationUndoWindowMs,'closureNotificationUndoWindowMs');
  result.claimNotificationUndoWindowMs=r.claimNotificationUndoWindowMs===undefined?DEFAULT_CLAIM_NOTIFICATION_UNDO_WINDOW_MS:undoWindowMs(r.claimNotificationUndoWindowMs,'claimNotificationUndoWindowMs');
  if(!Array.isArray(r.groupNotificationTargets)||r.groupNotificationTargets.length>32)configurationError('groupNotificationTargets');
  result.groupNotificationTargets=r.groupNotificationTargets.map(v=>{const a=exact(v,['botId','groupId'],'groupNotificationTargets');return {botId:text(a.botId,'botId'),groupId:text(a.groupId,'groupId')};});
  result.publicOrigin=origin(r.publicOrigin,'publicOrigin');result.listenPort=Number(r.listenPort);}
 if(role==='GATEWAY'){
  if(!Array.isArray(r.groupRoutes))configurationError('groupRoutes');
  result.groupRoutes=r.groupRoutes.map(v=>{const a=exact(v,['botId','groupId','url'],'groupRoutes');return {botId:text(a.botId,'botId'),groupId:text(a.groupId,'groupId'),url:text(a.url,'url',2048)};});
  result.personTargetHashes=hashes(r.personTargetHashes,'personTargetHashes');result.groupTargetHashes=hashes(r.groupTargetHashes,'groupTargetHashes');
 }
 return result;
}
export function readWorkbenchWorkerSettings(env:NodeJS.ProcessEnv=process.env):WorkerRoleSettings{
 if(env.WORKBENCH_RUNTIME_PROFILE!==HUMAN_WORKBENCH_PROFILE)configurationError('WORKBENCH_RUNTIME_PROFILE');
 let raw:unknown;try{raw=JSON.parse(env.WORKBENCH_ROLE_SETTINGS??'');}catch{configurationError('WORKBENCH_ROLE_SETTINGS');}
 const r=exact({reporterDirectory:null,staffRoot:null,reporterPhones:null,reporterSex:null,reporterProfiles:null,actorAvatars:null,workbenchMediaEmployeeReadEnabled:false,closureNotificationUndoWindowMs:DEFAULT_CLOSURE_NOTIFICATION_UNDO_WINDOW_MS,...record(raw,'WORKBENCH_ROLE_SETTINGS')},['reporterDirectory','staffRoot','role','transportEnabled','botId','closureNotificationUndoWindowMs','reporterPhones','reporterSex','reporterProfiles','actorAvatars','workbenchMediaEmployeeReadEnabled'],'WORKBENCH_ROLE_SETTINGS');
 if(r.role!=='WORKER'||typeof r.transportEnabled!=='boolean'||typeof r.workbenchMediaEmployeeReadEnabled!=='boolean')configurationError('role');
 const closureWindow=undoWindowMs(r.closureNotificationUndoWindowMs,'closureNotificationUndoWindowMs');
 if(text(env.PILOT_LOG_IDENTITY_HASH_KEY,'PILOT_LOG_IDENTITY_HASH_KEY').length<16)configurationError('PILOT_LOG_IDENTITY_HASH_KEY');
 if(Buffer.byteLength(text(env.P2_016_REPORTER_HMAC_SECRET,'P2_016_REPORTER_HMAC_SECRET'))<32||env.P2_016_REPORTER_HMAC_SECRET===env.PILOT_LOG_IDENTITY_HASH_KEY)configurationError('P2_016_REPORTER_HMAC_SECRET');
 let reporterProfiles:WorkbenchReporterProfileScope|undefined;
 if(r.reporterProfiles!==null){
  const p=exact(r.reporterProfiles,['corpId','agentId','validationProfile'],'reporterProfiles');
  if(!['DEPLOYMENT','ISOLATED_TEST'].includes(String(p.validationProfile)))configurationError('reporterProfiles.validationProfile');
  if(!/^[1-9][0-9]*$/u.test(text(p.agentId,'reporterProfiles.agentId',20)))configurationError('reporterProfiles.agentId');
  text(env.APP_SECRET,'APP_SECRET');reporterProfiles={corpId:text(p.corpId,'reporterProfiles.corpId',128),agentId:String(p.agentId),validationProfile:p.validationProfile as WorkbenchReporterProfileScope['validationProfile']};
 }
 let actorAvatars:WorkerRoleSettings['actorAvatars'];if(r.actorAvatars!==null){const a=exact(r.actorAvatars,['rootRef','validationProfile'],'actorAvatars');if(a.validationProfile!=='DEPLOYMENT'&&a.validationProfile!=='ISOLATED_TEST')configurationError('actorAvatars.validationProfile');actorAvatars={rootRef:text(a.rootRef,'actorAvatars.rootRef',256),validationProfile:a.validationProfile};text(env.THIRD_STAFF_INFO_SYNC_KEY,'THIRD_STAFF_INFO_SYNC_KEY',4096);}
 const phones=r.reporterPhones===null?null:phoneSettings(r.reporterPhones);
 const sex=r.reporterSex===null?null:sexSettings(r.reporterSex,phones);
 if(sex){
  if(!reporterProfiles||(!sex.botEnabled&&env.YIXIAOXIU_H5_ENABLED!=='true'))configurationError('workbenchReporterSex');
  text(env.THIRD_STAFF_INFO_SYNC_KEY,'THIRD_STAFF_INFO_SYNC_KEY',4096);
 }
 if(phones){
  if(!reporterProfiles||env.YIXIAOXIU_H5_ENABLED!=='true')configurationError('workbenchReporterPhones');
  text(env.THIRD_STAFF_INFO_SYNC_KEY,'THIRD_STAFF_INFO_SYNC_KEY',4096);
 }
 let reporterDirectory:WorkerRoleSettings['reporterDirectory'];
 if(r.reporterDirectory!==null){
  const d=exact(r.reporterDirectory,['settings','corpId','agentId','validationProfile'],'reporterDirectory');
  if(d.validationProfile!=='DEPLOYMENT'&&d.validationProfile!=='ISOLATED_TEST')configurationError('reporterDirectory.validationProfile');
  reporterDirectory={...directorySettings(d.settings,true),corpId:text(d.corpId,'reporterDirectory.corpId',128),agentId:text(d.agentId,'reporterDirectory.agentId',20),validationProfile:d.validationProfile};
  text(env.THIRD_STAFF_INFO_SYNC_KEY,'THIRD_STAFF_INFO_SYNC_KEY',4096);
 }
 if(reporterDirectory?.contactCacheKeyFile&&(!sex||reporterDirectory.rootRef!==sex.rootRef||reporterDirectory.candidateSexDictionary?.male!==sex.dictionary.male||reporterDirectory.candidateSexDictionary.female!==sex.dictionary.female))configurationError('reporterDirectory');
 const staffRoot=r.staffRoot===null?null:text(r.staffRoot,'staffRoot',256);
 if(staffRoot){
  if(!reporterProfiles)configurationError('staffRoot');
  text(env.THIRD_STAFF_INFO_SYNC_KEY,'THIRD_STAFF_INFO_SYNC_KEY',4096);
 }
 return {...(reporterDirectory?{reporterDirectory}:{}),...(staffRoot?{staffRoot}:{}),...(phones?{reporterPhones:phones}:{}),...(sex?{reporterSex:sex}:{}),...(r.workbenchMediaEmployeeReadEnabled?{workbenchMediaEmployeeReadEnabled:true}:{}),role:'WORKER',transportEnabled:r.transportEnabled,botId:text(r.botId,'botId'),closureNotificationUndoWindowMs:closureWindow,...(reporterProfiles?{reporterProfiles}:{}),...(actorAvatars?{actorAvatars}:{})};
}
