import {onCurrentDatabase} from '../src/platform/formal-database.mjs';
import {createP2016TicketQuery} from '../src/p2-016-ticket-query.mjs';
import {createWorkbenchFollowUpSchedules} from '../src/workbench-follow-up-schedules.mjs';
import {followUpDueSchemaReady} from './workbench-follow-up-due-migrate.mjs';
import {createWorkbenchAttachmentStore} from '../src/workbench-attachment-store.mjs';
import {requireManualSupplements} from '../src/manual-supplement-schema.mjs';
import {manualFeedbackSchema} from '../src/manual-reporter-feedback-schema.mjs';
import {requireIdentityDirectory} from '../src/manual-reporter-identity.mjs';
import {createWorkbenchActorAvatarWorker,actorAvatarSchemaReady} from '../src/workbench-actor-avatars.mjs';
import {mediaConversionDiagnosticsReady,mediaPreviewSchemaReady} from '../src/yxx-h5-media.mjs';
import {h5ImageCompressionAvailable} from '../src/yxx-h5-media-transcode.mjs';
import {pathToFileURL} from 'node:url';
import {runApp,runGateway,runWorker} from './p2-g1-process-role.mjs';
import {registeredMediaSource,readWorkbenchRoleSettings,readWorkbenchWorkerSettings,readWorkbenchH5RuntimeOptions,createWorkbenchNotificationOptions,resolveWorkbenchMention,configurationError} from '../src/human-workbench-configuration.mjs';
import type {WorkbenchRole,WorkerRoleSettings} from '../src/human-workbench-configuration.mjs';
import {humanMemberService} from '../src/workbench-profile.mjs';
import {createHumanWorkbenchRuntime} from '../src/p2-016-runtime.mjs';
import type {P2016ClosureFactory,ClosureNotificationInput} from '../src/p2-016-runtime.mjs';
import {createP2016ReporterAccess} from '../src/p2-016-reporter-access.mjs';
import {createP2016TicketNotificationProjector} from '../src/p2-016-ticket-notification-projector.mjs';
import {createP2016RealtimeProjector} from '../src/p2-016-realtime-projector.mjs';
import {createP2016OrchestrationWorker} from '../src/p2-016-orchestration-adapters.mjs';
import {createP2016WeComSender} from '../src/p2-016-wecom-sender.mjs';
import {createP2016InboundScope} from '../src/p2-016-inbound-scope.mjs';
import {createChannelMessageInbox} from '../src/p1-003-channel-message-inbox.mjs';
import {createP2016DirectIntakeProcessor} from '../src/p2-016-direct-intake.mjs';
import {createTicketClosureService} from '../src/p1-010-ticket-auto-completion.mjs';
import {createTicketActionService} from '../src/p1-006-ticket-state-actions.mjs';
import {createWeComWorkbenchAuthentication} from '../src/p2-016-workbench-wecom-auth.mjs';
import {createContactWorker,contactKey,requireReporterContacts,sharedReporterFields,type SharedReporterFields} from '../src/manual-reporter-contacts.mjs';
import {createWeComAppTokenProvider} from '../src/p2-g2-wecom-app-token.mjs';
import {createWeComOAuthCodeResolver} from '../src/p2-g2-wecom-oauth-provider.mjs';
import {createYxxDelegatedIdentityMapping} from '../src/p2-g2-yixiaoxiu-delegated-identity.mjs';
import {createP2G1WeComGateway} from '../src/p2-g1-wecom-gateway.mjs';
import type {PostgresPool} from '../src/platform/postgres-pool.mjs';
import {createApplicationMemberVerifier} from '../src/wecom-application-member.mjs';
import {textHashP2016} from '../src/p2-016-domain-contracts.mjs';
import {createMvpNotificationAdmission} from '../src/mvp-group-replies.mjs';
import {createWorkbenchBotMemberAdmission} from '../src/human-workbench-bot-member-admission.mjs';
import {createYxxH5Runtime,mediaVideoToolsReady} from '../src/yxx-h5-runtime.mjs';
import {createReporterSyncAdmin} from '../src/manual-reporter-sync.mjs';
import {requireReporterSyncSchema} from '../src/manual-reporter-sync-schema.mjs';
import {createReporterDirectorySync,reporterScope} from '../src/manual-reporter-directory.mjs';
import {initializeReporterSearch,requireReporterSearch} from '../src/manual-reporter-search.mjs';
import {createStaffSync,staffScope} from '../src/workbench-staff-directory.mjs';
import {createStaffAccess} from '../src/workbench-staff-access.mjs';
import {reporterProfileVersion} from '../src/ticket-reporter-sex.mjs';
import {createReporterPhoneDirectory} from '../src/workbench-reporter-phones.mjs';
import {createWorkbenchReporterDirectory} from '../src/workbench-reporter-directory.mjs';
import {createTicketReporterProfileWorker,ticketReporterProfilesSchemaReady} from '../src/ticket-reporter-profiles.mjs';
import {botReporterSexReady} from '../src/bot-reporter-sex.mjs';
import {requireServiceClosureSchema} from './service-closure-migrate.mjs';
import {requireCompletionDismissalSchema} from './completion-dismissal-migrate.mjs';
import {requireNotificationVocabularySchema} from './notification-vocabulary-migrate.mjs';
import {requireSystemClosureRestoreSchema} from './system-closure-restore-migrate.mjs';
import {requireTicketTerminalAtSchema} from './ticket-terminal-at-migrate.mjs';
import {claimIndexesSchemaReady} from './skip-locked-claims-migrate.mjs';
import {requireWorkbenchSchemas,workbenchReleaseSchemaChecks} from '../src/workbench-schema-readiness.mjs';

// Explicit recipe for this entry only. Unlisted Runtime options retain their defaults.
export async function requireHumanH5Writes(pool:PostgresPool){
 try{await requireManualSupplements(pool);}catch{throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:manual_supplement_089');}
 const status=await manualFeedbackSchema(pool).catch(()=>null);
 if(status!=='NOOP_ALREADY_APPLIED')throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:manual_feedback_090');
}

/** Tests may replace external HTTP/SDK leaves only; parsing, auth, business, DB and all three roles remain real. */
export interface WorkbenchExternalBoundaries {fetchImpl?:typeof fetch;clientFactory?:NonNullable<Parameters<typeof createP2G1WeComGateway>[0]>['clientFactory']}
export async function main(argv=process.argv.slice(2),boundaries:WorkbenchExternalBoundaries={}){
 if(typeof process.send!=='function'||argv.length!==1||!['--role=app','--role=worker','--role=gateway'].includes(argv[0]??''))configurationError('role');
 const role=(argv[0] as string).slice(7).toUpperCase() as WorkbenchRole;
 process.once('disconnect',()=>process.exit(1));
 if(role==='WORKER'){
  const worker=readWorkbenchWorkerSettings();
  if(worker.reporterDirectory?.validationProfile==='ISOLATED_TEST'||worker.reporterProfiles?.validationProfile==='ISOLATED_TEST'||worker.actorAvatars?.validationProfile==='ISOLATED_TEST'){
   const db=new URL(process.env.PILOT_DATABASE_URL??'');
   if(!['localhost','127.0.0.1'].includes(db.hostname)||!/^p2_015_[a-z0-9_]+$/u.test(db.pathname.slice(1))||!boundaries.fetchImpl)configurationError('isolatedBoundaries');
  }
  return runHumanWorkbenchWorker(worker,process.env.PILOT_LOG_IDENTITY_HASH_KEY as string,process.env.P2_016_REPORTER_HMAC_SECRET as string,boundaries.fetchImpl??fetch,Boolean(boundaries.fetchImpl));
 }
 const s=readWorkbenchRoleSettings(role);
 if(s.memberEntry.validationProfile==='ISOLATED_TEST'){
  const db=new URL(process.env.PILOT_DATABASE_URL??'');
  if(!['localhost','127.0.0.1'].includes(db.hostname)||!/^p2_015_[a-z0-9_]+$/u.test(db.pathname.slice(1))||!boundaries.fetchImpl||(role==='GATEWAY'&&!boundaries.clientFactory))configurationError('isolatedBoundaries');
 }
 const fetchImpl=boundaries.fetchImpl??fetch;
 const reporterHmacSecret=process.env.P2_016_REPORTER_HMAC_SECRET as string,identityHmacKey=process.env.PILOT_LOG_IDENTITY_HASH_KEY as string;
 const allowedHosts=[new URL(s.reporterOrigin).host],appNotifications=['VERIFIED_DELEGATED_MAPPING','VERIFIED_APP_OPENID'].includes(s.memberEntry.identityMode)?createWorkbenchNotificationOptions(s,reporterHmacSecret):null;
 const tokenProvider=createWeComAppTokenProvider({corpId:s.memberEntry.corpId,appSecret:process.env.APP_SECRET??'disabled',fetchImpl});
 const h5Options=role==='APP'?readWorkbenchH5RuntimeOptions():{enabled:false as const};
 const h5EntryReadEnabled=h5Options.enabled===true;
 const applicationMemberVerifier=createApplicationMemberVerifier({accessTokenProvider:tokenProvider,fetchImpl,h5EntryReadEnabled});
 const access=(pool:PostgresPool)=>createP2016ReporterAccess({pool,enabled:true,hmacSecret:reporterHmacSecret});
 if(role==='APP'){
  const flags={TICKET_LIFECYCLE_WORKBENCH_ENABLED:true,REPORTER_TIMELINE_ENABLED:true,WECOM_TEMPLATE_CARD_ENABLED:true} as const;
  const mapping=['VERIFIED_DELEGATED_MAPPING','VERIFIED_APP_OPENID'].includes(s.memberEntry.identityMode)?await createYxxDelegatedIdentityMapping({config:s.memberEntry,accessTokenProvider:tokenProvider,fetchImpl}):null;
  const reporterDirectoryScope=s.reporterDirectory?reporterScope(s.reporterDirectory,s.memberEntry.corpId,s.memberEntry.agentId,s.memberEntry.validationProfile):null;
  const selection=s.reporterDirectory?.selection&&mapping&&appNotifications?{
    ...(s.reporterDirectory.identityMode==='VERIFIED_DIRECTORY'&&s.reporterDirectory.contactCacheKeyFile?{identityFile:s.reporterDirectory.contactCacheKeyFile}:{}),
    settings:s.reporterDirectory.selection,entry:s.memberEntry,mapping,verifyMember:applicationMemberVerifier,
    notifications:appNotifications,reporterSecret:reporterHmacSecret,detailKey:()=>process.env.THIRD_STAFF_SELECTION_KEY,fetchImpl,
  }:null;
  return runApp({publicOrigin:s.publicOrigin,externalSendEnabled:s.transportEnabled,retainSearchPlans:true,
   authenticationFactory:async({pool,publicOrigin})=>{
    await onCurrentDatabase(pool,s.memberEntry.validationProfile==='ISOLATED_TEST'&&Boolean(boundaries.fetchImpl));
    if(h5Options.enabled)await requireHumanH5Writes(pool);
    if(s.reporterDirectory)await requireReporterSyncSchema(pool);
    if(s.reporterDirectory?.searchGrantsFile)await requireReporterSearch(pool);
    if(s.reporterDirectory?.identityMode==='VERIFIED_DIRECTORY')await requireIdentityDirectory(pool);
    if(s.reporterDirectory?.contactCacheKeyFile){contactKey(s.reporterDirectory.contactCacheKeyFile);await requireReporterContacts(pool);}
    const staff=s.staffRoot?createStaffAccess(pool,staffScope(s.staffRoot,s.memberEntry.corpId,s.memberEntry.agentId),applicationMemberVerifier,tokenProvider,fetchImpl):null;
    const auth=createWeComWorkbenchAuthentication({pool,publicOrigin,reporterDirectoryScope,
      ...(reporterDirectoryScope?{reporterSyncAdmin:createReporterSyncAdmin(pool,reporterDirectoryScope)}:{}),...(staff?{staff}:{}),corpId:s.memberEntry.corpId,agentId:s.memberEntry.agentId,identityHashKey:identityHmacKey,accessTokenProvider:tokenProvider,...(applicationMemberVerifier.profileRead?{profileReader:applicationMemberVerifier.profileRead}:{}),fetchImpl});
    try{await auth.initialize();return auth;}catch(error){await auth.close();throw error;}
   },
   runtimeFactory:options=>{
    const source=registeredMediaSource(process.env);
    const key=source?Buffer.from(source.keyHex,'hex'):null;
    const attachmentStore=source&&key?createWorkbenchAttachmentStore({root:source.root,key}):null;
    key?.fill(0);
    const runtime=createHumanWorkbenchRuntime({...options,attachmentStore,
     ...(reporterDirectoryScope&&s.reporterDirectory?.searchGrantsFile?{reporterSuggestions:{scope:reporterDirectoryScope,file:s.reporterDirectory.searchGrantsFile,...(s.reporterDirectory.contactCacheKeyFile?{contactCacheKeyFile:s.reporterDirectory.contactCacheKeyFile}:{}),secret:identityHmacKey,...(s.reporterDirectory.candidateSexDictionary?{candidateSexDictionary:s.reporterDirectory.candidateSexDictionary}:{}),...(selection?{selection}:{})}}:{}),
     workbenchManualReportDraftRecoveryEnabled:s.workbenchManualReportDraftRecoveryEnabled===true,...(s.actorAvatarSource?{actorAvatarSource:s.actorAvatarSource}:{}),workbenchReporterProfilesEnabled:s.workbenchReporterProfilesEnabled===true,...(s.closureNotificationUndoWindowMs!==undefined?{closureNotificationUndoWindowMs:s.closureNotificationUndoWindowMs}:{}),...(s.claimNotificationUndoWindowMs!==undefined?{claimNotificationUndoWindowMs:s.claimNotificationUndoWindowMs}:{}),identityHmacKey,workbenchAuthentication:options.authentication,
    flags,
    applicationMemberVerifier,h5EntryMemberVerifier:h5EntryReadEnabled?applicationMemberVerifier.h5EntryRead:null,yxxH5:{...h5Options,accessTokenProvider:tokenProvider,fetchImpl},groupNotificationTargets:s.groupNotificationTargets??[],reporterOrigin:s.reporterOrigin,reporterHmacSecret,reporterPolicy:'MEMBER_REQUIRED',reporterMemberEntry:s.memberEntry,identityMapping:mapping,appNotifications,allowedHosts,
    wecomWebOAuth:{enabled:true,corpId:s.memberEntry.corpId,agentId:s.memberEntry.agentId,resolveCode:createWeComOAuthCodeResolver({accessTokenProvider:tokenProvider,fetchImpl})}});
    return {...runtime,start:async()=>{
     const started=await runtime.start();
     try{
      const response=await fetch('http://127.0.0.1:'+started.address.port+'/health/ready',{signal:AbortSignal.timeout(5000)});
      const readiness=await response.json() as {checks:Record<string,unknown>};
      requireWorkbenchSchemas(readiness.checks,'HUMAN_WORKBENCH');
      return started;
     }catch(error){await runtime.stop();throw error;}
    }};
   },
  });
 }
 if(role==='GATEWAY'){
 const memberAdmission=s.botInboundEnabled?createWorkbenchBotMemberAdmission({botId:s.botId,accessTokenProvider:tokenProvider,fetchImpl}):null;
 return runGateway({
  beforeReady:async input=>{
   if(await onCurrentDatabase(input.pool,s.memberEntry.validationProfile==='ISOLATED_TEST'&&Boolean(boundaries.fetchImpl)))return;
   await requireServiceClosureSchema(input);await requireCompletionDismissalSchema(input);await requireNotificationVocabularySchema(input);await requireSystemClosureRestoreSchema(input);await requireTicketTerminalAtSchema(input);
   requireWorkbenchSchemas(await workbenchReleaseSchemaChecks(input.pool),'HUMAN_WORKBENCH');
  },
  intakeFactory:({pool})=>{
   const scope=memberAdmission?null:createP2016InboundScope({bot_id:s.botId,person_hashes:s.personTargetHashes,group_hashes:s.groupTargetHashes});
   const inbox=createChannelMessageInbox({pool}),processor=createP2016DirectIntakeProcessor({identityHmacKey});
   return {accept:async input=>{
    const message=(input as {message?:unknown}).message;
    const allowed=memberAdmission?await memberAdmission.accepts(message):scope?.accepts(message)===true;
    return allowed?inbox.accept(input,processor):{ok:false,error:{code:'HUMAN_WORKBENCH_INBOUND_SCOPE_REJECTED',retryable:false}};
   }};
  },
  ...(boundaries.clientFactory?{gatewayFactory:options=>createP2G1WeComGateway({...options,clientFactory:boundaries.clientFactory})}:{}),
  senderFactory:({pool,...options})=>createP2016WeComSender({...options,closureNotifications:{pool},mvpPolicy:true,groupReplies:{pool,authorize:async basis=>memberAdmission?memberAdmission.qualifyDelivery({provider:'WECOM_AIBOT',bot_id:basis.bot_id,sender_user_id:basis.reporter,chat_type:'group',chat_id:basis.group_id}):(s.groupTargetHashes??[]).includes(textHashP2016(basis.group_id))},cardEnabled:true,linkMode:'MEMBER_REQUIRED',reporterAccess:access(pool),origin:s.reporterOrigin,allowedHosts,
   ...(memberAdmission?{qualifyBotNotificationRecipient:async(source:{botId:string;reporterUserId:string})=>memberAdmission.qualifyDelivery({provider:'WECOM_AIBOT',bot_id:source.botId,sender_user_id:source.reporterUserId,chat_type:'single'})}:{}),
   groupRoundNotifications:{pool,mvpPolicy:true,routes:s.groupRoutes??[],resolveMentionUserId:async input=>{
    if(s.memberEntry.identityMode==='VERIFIED_APP_OPENID'&&memberAdmission)return await memberAdmission.qualifyDelivery({provider:'WECOM_AIBOT',bot_id:input.botId,sender_user_id:input.reporterUserId,chat_type:'group',chat_id:input.groupId})?input.reporterUserId:null;
    return resolveWorkbenchMention(s,input);
   },fetchImpl},
   ...(appNotifications?{appRoundNotifications:{pool,applicationMemberVerifier,notifications:appNotifications,agentId:Number(s.memberEntry.agentId),accessTokenProvider:tokenProvider,fetchImpl}}:{})}),
 });
 }
}
function runHumanWorkbenchWorker(s:WorkerRoleSettings,identityHmacKey:string,reporterHmacSecret:string,fetchImpl:typeof fetch,isolatedFixture:boolean){
 const h5Options=readWorkbenchH5RuntimeOptions(process.env,{worker:true});
 let shared:SharedReporterFields|undefined;
 const profileToken=s.reporterProfiles?createWeComAppTokenProvider({corpId:s.reporterProfiles.corpId,appSecret:process.env.APP_SECRET as string,fetchImpl}):null;
  const phones=(s.reporterPhones||s.reporterSex)&&s.reporterProfiles&&profileToken?createReporterPhoneDirectory({
   sharedFields:()=>shared,scope:s.reporterProfiles,...(s.reporterPhones?{phones:s.reporterPhones}:{}),...(s.reporterSex?{sex:s.reporterSex}:{}),
   keyProvider:()=>process.env.THIRD_STAFF_INFO_SYNC_KEY??'',accessTokenProvider:profileToken,fetchImpl,
  }):null;
 const directory=s.reporterProfiles&&profileToken?createWorkbenchReporterDirectory({botId:s.botId,identityHmacKey,
  accessTokenProvider:profileToken,fetchImpl,...(phones&&s.reporterPhones?{readBotPhone:phones.read}:{}),
  ...(phones&&s.reporterSex?.botEnabled?{readBotFields:phones.readFields,botReporterSexSinceEpochMs:s.reporterSex.sinceEpochMs}:{}),
  applicationScope:{corpId:s.reporterProfiles.corpId,agentId:s.reporterProfiles.agentId,scopeSecret:reporterHmacSecret}}):null;
 const access=(pool:PostgresPool)=>createP2016ReporterAccess({pool,enabled:true,hmacSecret:reporterHmacSecret});
 return runWorker({deliveryAttemptAdmissionFactory:()=>createMvpNotificationAdmission(),reportCycleHealth:true,beforeReady:async({pool})=>{
  const current=await onCurrentDatabase(pool,isolatedFixture);
  if(!current)await requireServiceClosureSchema({pool});
  if(s.reporterSex?.botEnabled&&!await botReporterSexReady(pool))throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:bot_reporter_sex');
  // ADR-0058: the closure vocabulary is checked after the role's own schema checks, on every path.
  await (async()=>{
  if(s.reporterDirectory)await requireReporterSyncSchema(pool);
  if(s.actorAvatars?.rootRef&&!await actorAvatarSchemaReady(pool))throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:actor_avatar_cache');
  if(s.reporterSex&&await reporterProfileVersion(pool)!=='081')throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:ticket_reporter_sex');
  if(directory&&!await ticketReporterProfilesSchemaReady(pool))throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:ticket_reporter_profiles_schema');
  if(!current&&!await followUpDueSchemaReady(pool))throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:follow_up_due_schema');
  if(!h5Options.enabled)return;
  if(!await mediaPreviewSchemaReady(pool)||!await mediaVideoToolsReady(h5Options))throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:media_previews');
  if(!await mediaConversionDiagnosticsReady(pool))throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:h5_media_conversion_diagnostics');
  if(!await h5ImageCompressionAvailable())configurationError('h5_image_codec');
  const migrations=['064_yixiaoxiu_h5_member_service','065_yixiaoxiu_h5_web_media','066_yixiaoxiu_h5_media_previews','070_workbench_media_video_thumbnails','069_h5_media_conversion_diagnostics'];
  if(!current&&(await pool.query('SELECT migration_id FROM platform.schema_migration WHERE migration_id=ANY($1::text[])',[migrations])).rowCount!==migrations.length)throw new Error('HUMAN_WORKBENCH_SCHEMA_REQUIRED:yxx_h5_schema');
  })();
  if(!current){
  await requireCompletionDismissalSchema({pool});
  await requireNotificationVocabularySchema({pool});await requireSystemClosureRestoreSchema({pool});await requireTicketTerminalAtSchema({pool});
  requireWorkbenchSchemas(await workbenchReleaseSchemaChecks(pool),'HUMAN_WORKBENCH');
  requireWorkbenchSchemas({skip_locked_claims_schema:await claimIndexesSchemaReady(pool)},'HUMAN_WORKBENCH');
  }
  const d=s.reporterDirectory;
  if(d?.identityMode==='VERIFIED_DIRECTORY')await requireIdentityDirectory(pool);
  if(d?.contactCacheKeyFile){contactKey(d.contactCacheKeyFile);await requireReporterContacts(pool);}
  if(d?.searchScope)await initializeReporterSearch(pool,d.searchScope);
 },extensionFactory:({pool})=>{
  const localDirectory=s.reporterDirectory;
  if(localDirectory?.contactCacheKeyFile&&s.reporterSex)shared=sharedReporterFields(pool,
    reporterScope(localDirectory,localDirectory.corpId,localDirectory.agentId,localDirectory.validationProfile),
    localDirectory.contactCacheKeyFile,s.reporterSex.dictionary);
  const contacts=localDirectory?.contactCacheKeyFile&&s.reporterSex?createContactWorker(pool,
    reporterScope(localDirectory,localDirectory.corpId,localDirectory.agentId,localDirectory.validationProfile),
    localDirectory.contactCacheKeyFile,s.reporterSex.dictionary,fetchImpl):null;
  const reporters=s.reporterDirectory?createReporterDirectorySync(pool,s.reporterDirectory,fetchImpl,reporterHmacSecret):null;
  const staff=s.staffRoot&&s.reporterProfiles?createStaffSync(pool,staffScope(s.staffRoot,s.reporterProfiles.corpId,s.reporterProfiles.agentId),s.staffRoot,fetchImpl):null;
  const avatars=s.actorAvatars?.rootRef?createWorkbenchActorAvatarWorker({pool,keyProvider:()=>process.env.THIRD_STAFF_INFO_SYNC_KEY??'',rootRef:s.actorAvatars?.rootRef,fetchImpl,enabled:true}):null;
  const notifications=createP2016TicketNotificationProjector({mvpPolicy:true,enabled:true,cardEnabled:true,reporterAccess:access(pool),explicitReferenceEnabled:true,roundNotificationBotId:s.botId,...(s.closureNotificationUndoWindowMs!==undefined?{closureNotificationUndoWindowMs:s.closureNotificationUndoWindowMs}:{})});
  const realtime=createP2016RealtimeProjector({pool,enabled:true});
  const followUp=createWorkbenchFollowUpSchedules({pool,enabled:true,query:createP2016TicketQuery({pool,enabled:true}),realtimeProjector:realtime.ticket});
  let nextFollowUp=0;
  async function publishDueReminders(){
    if(performance.now()<nextFollowUp)return;
    nextFollowUp=performance.now()+5000;
    // Only the schedule-version marker and the internal SSE signal are
    // appended. Do not use the sender or the messaging outbox here.
    const {scanned}=await followUp.runDueBatch({limit:20});
    if(scanned===20)nextFollowUp=0;
  }
  const h5=createYxxH5Runtime({pool,scopeSecret:reporterHmacSecret,options:h5Options,role:'WORKER',...(phones?{directoryPort:phones.directoryPort,phoneScope:phones.phoneScope,verifyCurrentMember:phones.verifyCurrentMember}:{}),
   ...(phones&&s.reporterSex?{reporterFields:{readFields:phones.readFields,phoneEnabled:Boolean(s.reporterPhones),sinceEpochMs:s.reporterSex.sinceEpochMs}}:{})});
  const profiles=directory&&s.reporterProfiles?createTicketReporterProfileWorker({pool,botId:s.botId,identityHmacKey,directoryPort:directory,enabled:true,
   ...(s.reporterSex?.botEnabled?{botReporterSexEnabled:true,botReporterSexSinceEpochMs:s.reporterSex.sinceEpochMs}:{}),
   applicationScope:{corpId:s.reporterProfiles.corpId,agentId:s.reporterProfiles.agentId,scopeSecret:reporterHmacSecret}}):null;
  const orchestration=createP2016OrchestrationWorker({pool,mvpPolicy:true,notifications,realtime,identityHmacKey,yxxSelfService:humanMemberService,...(directory?{directoryPort:directory,reuseRecordedProfile:true}:{})});
  const closure=(createTicketClosureService as typeof createTicketClosureService & P2016ClosureFactory)({pool,beforeTransaction:realtime.lock,resolveReporterActor:async()=>null,outbox:{enqueueTicketEvent:async(input:ClosureNotificationInput)=>{
   const n=await notifications.project(input);await realtime.ticket(input);return {...n,delivery_ids:n.delivery_id?[n.delivery_id]:[]};
  }}});
  const actions=createTicketActionService({pool,authorize:async({actor,action})=>actor.type==='SYSTEM'&&action==='auto-complete',afterAction:closure.afterTicketAction});
  return {runOnce:async()=>{await orchestration.processDueBatch({feature_flags:{RULE_FIRST_ORCHESTRATION_ENABLED:true,MANUAL_REVIEW_QUEUE_ENABLED:true},batch_size:20});await notifications.projectPendingClosures({pool});await profiles?.runOnce();await closure.runAutoCompleteReminders({limit:20});await closure.runAutoComplete({actionService:actions,limit:20});await realtime.runOnce();await h5.runOnce();await avatars?.runOnce().catch(()=>{});staff?.tick();reporters?.tick();contacts?.tick();await publishDueReminders();},close:async()=>{await contacts?.close();await reporters?.close();await staff?.close();phones?.close();await avatars?.close();await h5.close();}};
 }});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main().catch(error=>{
 const message=error instanceof Error&&(/^HUMAN_WORKBENCH_(?:CONFIG_INVALID|SCHEMA_REQUIRED):[A-Za-z0-9_.,]+$/u.test(error.message)||error.message==='SERVICE_CLOSURE_SCHEMA_REQUIRED')?error.message:'HUMAN_WORKBENCH_ROLE_FAILED';
 process.send?.({type:'role-failed',role:process.argv[2]?.slice(7).toUpperCase(),error_code:message});process.exit(1);
});
