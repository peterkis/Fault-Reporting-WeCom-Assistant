import {readHumanWorkbenchConfiguration,readWorkbenchJson,type WorkbenchConfiguration} from './human-workbench-configuration.mjs';
import {workbenchFeatures} from './workbench-profile.mjs';

// Read only known names. Never print an unknown key, raw input, path, actor,
// count, grant, origin or exception from a potentially private config file.
const retiredJson=[
 'workbenchMediaEmployeeReadEnabled','workbenchSearchEnabled','workbenchRemindersEnabled','workbenchFollowEnabled',
 'workbenchActorAvatarsEnabled','workbenchManualReportDraftRecoveryEnabled',
 'workbenchReporterDirectory.pinyinEnabled','workbenchReporterDirectory.manualSyncEnabled',
 'workbenchReporterDirectory.quarantineEmployeeConflicts','workbenchReporterDirectory.directoryIdentityEnabled',
 'workbenchReporterDirectory.selection.phoneEnabled',
] as const;
const retiredEnvironment=[
 'MEDIA_COMPRESSION','COMPACT_MEDIA','PERFORMANCE','PROGRESS','MANUAL_SUPPLEMENT','MANUAL_FEEDBACK',
].map(key=>'YIXIAOXIU_H5_'+key+'_ENABLED');

function hasKey(value:unknown,key:string){
 let current=value;
 for(const part of key.split('.')){
  if(!current||typeof current!=='object'||!Object.hasOwn(current,part))return false;
  current=(current as Record<string,unknown>)[part];
 }
 return true;
}

function planned(c:WorkbenchConfiguration){
 const s=c.settings,dir=s.workbenchReporterDirectory;
 const verified=s.memberEntry.identityMode==='VERIFIED_APP_OPENID'||s.memberEntry.identityMode==='VERIFIED_DELEGATED_MAPPING';
 const base=workbenchFeatures({},'human-v1');
 const plan=(requested:boolean,prerequisites:string[],reason:string)=>({
  planned:requested,prerequisites,runtime_available:null,
  reason:requested?'RUNTIME_NOT_PROBED':reason,
 });
 return {
  roles:['APP','WORKER','GATEWAY'],
  transport_enabled:s.transportEnabled,bot_inbound_enabled:s.botInboundEnabled===true,
  workbench_search_enabled:base.workbenchSearchEnabled,workbench_reminders_enabled:base.workbenchRemindersEnabled,
  workbench_follow_enabled:base.workbenchFollowEnabled,manual_report_draft_recovery_enabled:s.terminalStorage?.manualReportDrafts===true,
  capabilities:{
   workbench:plan(true,['RELEASE_SCHEMA','044','047','062','CURRENT_ITEM_ACCESS'],'PROFILE_OFF'),
   h5:plan(!!c.h5Environment,['MEMBER_PROOF','CURRENT_MEMBER','043','064','065','066','069','070','081','088','089','090','MEDIA_TOOLS','LOCAL_WORKER'],'H5_OFF'),
   registered_media:plan(!!c.registeredMedia,['TRUSTED_MANIFEST','SOURCE_MATCH','CURRENT_ITEM_READ'],'NO_REGISTERED_SOURCE'),
   member_service:plan(verified,['CURRENT_MEMBER','ORIGINAL_REPORTER','BUSINESS_WRITE_GRANT'],'NO_VERIFIED_MAPPING'),
   reporter_sync:plan(!!dir,['036','086','ADMIN_MAINTENANCE'],'NO_DIRECTORY_SOURCE'),
   reporter_search:plan(!!dir?.searchGrantsFile,['087','CURRENT_INDEX','ACTIVE_SCOPE'],'NO_SEARCH_SOURCE'),
   directory_identity:plan(dir?.identityMode==='VERIFIED_DIRECTORY',['VERIFIED_APP_OPENID','091','092','ADMISSION','BINDING_PROOF'],'BINDINGS_ONLY'),
   selection_phone:plan(!!dir?.selection?.contactSource,['AUTHORIZED_SOURCE','CURRENT_PHONE_GRANT'],'NO_PHONE_SOURCE'),
   reporter_profiles:plan(s.workbenchReporterProfilesEnabled===true,['067','PROFILE_READ_GRANT'],'NO_PROFILE_GRANT'),
   actor_avatars:plan(!!s.workbenchActorAvatarRootRef,['WORKER_CACHE','EVENT_ACTOR','CURRENT_ITEM_READ'],'NO_AVATAR_SOURCE'),
   manual_report_drafts:plan(s.terminalStorage?.manualReportDrafts===true,['ENCRYPTED_DEVICE_STORAGE','SAME_ACCOUNT'],'NO_STORAGE_GRANT'),
   bot_inbound:plan(s.botInboundEnabled===true,['INBOUND_APPROVAL','CURRENT_SCOPE'],'INBOUND_OFF'),
   transport:plan(s.transportEnabled,['SEPARATE_SEND_APPROVAL','CURRENT_RECIPIENT'],'SEND_OFF'),
  },
  pending_decision:['board_actions','activity','assignment_history','follow_up_schedules','return_to_dispatch',
   'unassign','ticket_takeover','takeover_completion','general_drafts','feedback_drafts','legacy_reporter_candidates'],
 };
}

export function checkWorkbenchPlan(env:NodeJS.ProcessEnv,isolatedBoundaries=false){
 const base={network_started:false,runtime_available:null,ignored_environment:retiredEnvironment.filter(k=>Object.hasOwn(env,k))};
 try{
  const c=readHumanWorkbenchConfiguration(env,{isolatedBoundaries});
  return c.enabled
   ?{...base,profile:'human-v1',enabled:true,configuration_valid:true,reason:'RUNTIME_NOT_PROBED',...planned(c)}
   :{...base,profile:null,enabled:false,configuration_valid:true,reason:'PROFILE_NOT_SELECTED'};
 }catch{
  let legacy:string[]=[];
  if(env.WORKBENCH_RUNTIME_PROFILE==='human-v1'&&env.WORKBENCH_RUNTIME_CONFIG){
   try{
    const json=readWorkbenchJson(env.WORKBENCH_RUNTIME_CONFIG);
    legacy=retiredJson.filter(key=>hasKey(json,key));
   }catch{/* Configuration may be absent or unreadable. */}
  }
  return {...base,profile:null,enabled:false,configuration_valid:false,retired_settings:legacy,
    reason:legacy.length?'REMOVE_RETIRED_SETTINGS':'INVALID_CONFIGURATION'};
 }
}
