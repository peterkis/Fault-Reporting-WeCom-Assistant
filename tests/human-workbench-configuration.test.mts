import {createHumanWorkbenchRuntime} from '../app/server/src/p2-016-runtime.mjs';
import {createP2G1Runtime} from '../app/server/src/p2-g1-runtime.mjs';
import {runApp} from '../app/server/scripts/workbench-role-services.mjs';
import {checkWorkbenchPlan} from '../app/server/src/workbench-check.mjs';
import {workbenchFeatures,humanMemberService} from '../app/server/src/workbench-profile.mjs';
import {registeredMediaSource} from '../app/server/src/human-workbench-configuration.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readWorkbenchH5RuntimeOptions,readHumanWorkbenchConfiguration,workbenchRoleEnvironment,createWorkbenchNotificationOptions,resolveWorkbenchMention,readWorkbenchRoleSettings,readWorkbenchWorkerSettings} from '../app/server/src/human-workbench-configuration.mjs';
import {readP2016LiveConfiguration} from '../app/server/src/p2-016-live-configuration.mjs';
import {workbenchTestSettings} from './helpers/human-workbench-test-settings.mjs';
import {createHmac} from 'node:crypto';
import {createWorkbenchBotMemberAdmission} from '../app/server/src/human-workbench-bot-member-admission.mjs';
function fixture(run:(f:ReturnType<typeof workbenchTestSettings>)=>void|Promise<void>){const directory=mkdtempSync(join(tmpdir(),'human-workbench-config-'));return Promise.resolve().then(()=>run(workbenchTestSettings(directory))).finally(()=>rmSync(directory,{recursive:true,force:true}));}

test('H5 is the only H5 business switch and the retired names cannot activate a role',()=>fixture(f=>{
 const keys=['YIXIAOXIU_H5_MANUAL_SUPPLEMENT_ENABLED','YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED','YIXIAOXIU_H5_PROGRESS_ENABLED'];
 const h5={...f.env,YIXIAOXIU_H5_ENABLED:'true',YIXIAOXIU_H5_PRIVATE_ROOT:join(tmpdir(),'synthetic-private-root'),
  YIXIAOXIU_H5_MEDIA_KEY_HEX:'ab'.repeat(32),YIXIAOXIU_H5_FFMPEG_PATH:join(tmpdir(),'ffmpeg.exe'),YIXIAOXIU_H5_FFPROBE_PATH:join(tmpdir(),'ffprobe.exe')};
 for(const key of keys){
  assert.deepEqual(readWorkbenchH5RuntimeOptions({[key]:'true'}),{enabled:false});
  const config=readHumanWorkbenchConfiguration({...h5,[key]:'false'},{isolatedBoundaries:true});assert.ok(config.enabled);
  for(const role of ['APP','WORKER','GATEWAY'] as const){
   const env=workbenchRoleEnvironment(config,role);
   assert.equal(env[key],undefined);
   assert.equal(readWorkbenchH5RuntimeOptions(env,{worker:role==='WORKER'}).enabled,role!=='GATEWAY');
  }
 }
}));

test('MRD-06 reporter synchronization requires an approved directory and never gives Gateway the source',()=>fixture(f=>{
 const directory={rootRef:'hospital',departmentIds:['a']};
 const read=()=>{const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);return c;};
 f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
 assert.equal(readWorkbenchWorkerSettings(workbenchRoleEnvironment(read(),'WORKER')).reporterDirectory,undefined);
 f.settings.workbenchReporterDirectory=directory;f.save();
 const c=read(),app=workbenchRoleEnvironment(c,'APP'),worker=workbenchRoleEnvironment(c,'WORKER');
 assert.equal(readWorkbenchRoleSettings('APP',app).reporterDirectory?.rootRef,directory.rootRef);
 assert.equal(readWorkbenchWorkerSettings(worker).reporterDirectory?.rootRef,directory.rootRef);
 assert.equal(app.THIRD_STAFF_INFO_SYNC_KEY,undefined);
 assert.doesNotMatch(JSON.stringify(workbenchRoleEnvironment(c,'GATEWAY')),/reporterDirectory|synthetic-directory-key/u);
 for(const name of ['manualSyncEnabled','quarantineEmployeeConflicts','directoryIdentityEnabled']){
  writeFileSync(f.file,JSON.stringify({...f.settings,workbenchReporterDirectory:{...directory,[name]:false}}));
  assert.throws(read,/workbenchReporterDirectory/u);
 }
}));

test('only an approved directory search creates a matching worker index scope without forwarding grants',()=>fixture(f=>{
 const root={rootRef:'hospital',departmentIds:['a']};
 f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
 const read=()=>{f.save();const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);return c;};
 f.settings.workbenchReporterDirectory=root;
 const plain=read();assert.equal(readWorkbenchWorkerSettings(workbenchRoleEnvironment(plain,'WORKER')).reporterDirectory?.searchScope,undefined);
 const searchGrantsFile=join(tmpdir(),'synthetic-grants.json');
 f.settings.workbenchReporterDirectory={...root,searchGrantsFile};
 const approved=read(),worker=workbenchRoleEnvironment(approved,'WORKER');
 assert.ok(readWorkbenchWorkerSettings(worker).reporterDirectory?.searchScope);
 assert.equal(readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(approved,'APP')).reporterDirectory?.searchGrantsFile,searchGrantsFile);
 assert.doesNotMatch(JSON.stringify(worker),/synthetic-grants|searchGrantsFile/u);
 assert.doesNotMatch(JSON.stringify(workbenchRoleEnvironment(approved,'GATEWAY')),/searchScope|synthetic-grants/u);
 const mismatch=JSON.parse(worker.WORKBENCH_ROLE_SETTINGS??'{}');mismatch.reporterDirectory.searchScope='unrelated';
 assert.throws(()=>readWorkbenchWorkerSettings({...worker,WORKBENCH_ROLE_SETTINGS:JSON.stringify(mismatch)}),/searchScope/u);
 Object.assign(f.settings.workbenchReporterDirectory,{pinyinEnabled:false});assert.throws(read,/workbenchReporterDirectory/u);
}));

test('MRD-27 tree sex is a separate approved dictionary and never authorizes a single person lookup',()=>fixture(f=>{
 const directory={rootRef:'hospital',departmentIds:['a'],searchGrantsFile:join(tmpdir(),'staff-test.json')};
 f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
 const read=(candidateSexDictionary:unknown)=>{
  writeFileSync(f.file,JSON.stringify({...f.settings,workbenchReporterDirectory:{...directory,candidateSexDictionary}}));
  const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);return c;
 };
 for(const value of [false,{male:'m',female:'m'},{male:'m',female:'f',extra:'x'}])
  assert.throws(()=>read(value),/workbenchReporterDirectory/u);
 const codes={male:'m',female:'f'},enabled=read(codes);
 const app=workbenchRoleEnvironment(enabled,'APP'),worker=workbenchRoleEnvironment(enabled,'WORKER');
 assert.deepEqual(readWorkbenchRoleSettings('APP',app).reporterDirectory?.candidateSexDictionary,codes);
 assert.deepEqual(readWorkbenchWorkerSettings(worker).reporterDirectory?.candidateSexDictionary,codes);
 assert.equal(app.THIRD_STAFF_SELECTION_KEY,undefined);
 assert.doesNotMatch(JSON.stringify(workbenchRoleEnvironment(enabled,'GATEWAY')),/candidateSexDictionary/u);
}));

test('MRD-07 search file is optional and only the App receives its absolute path',()=>fixture(f=>{
 f.settings.workbenchReporterDirectory={rootRef:'hospital',departmentIds:['a'],searchGrantsFile:'relative.json'};
 f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';f.save();
 const read=()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});
 assert.throws(read,/workbenchReporterDirectory/u);
 const file=join(tmpdir(),'synthetic-private-lookup.json');f.settings.workbenchReporterDirectory.searchGrantsFile=file;f.save();
 const c=read();assert.ok(c.enabled);
 const app=workbenchRoleEnvironment(c,'APP'),worker=workbenchRoleEnvironment(c,'WORKER');
 assert.equal(readWorkbenchRoleSettings('APP',app).reporterDirectory?.searchGrantsFile,file);
 assert.equal(app.THIRD_STAFF_INFO_SYNC_KEY,undefined);
 for(const env of [worker,workbenchRoleEnvironment(c,'GATEWAY')])assert.doesNotMatch(JSON.stringify(env),/synthetic-private-lookup|searchGrantsFile/u);
 assert.equal(readWorkbenchWorkerSettings(worker).reporterDirectory?.searchGrantsFile,undefined);
}));

test('MRD-10 selection requires separate App-only authority and detail access, both default off',()=>fixture(f=>{
 const read=()=>{const config=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(config.enabled);return config;};
 const dir={rootRef:'approved',departmentIds:['a'],searchGrantsFile:join(tmpdir(),'search.json')};
 f.settings.workbenchReporterDirectory=dir;
 f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-sync';f.save();
 assert.equal(readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(read(),'APP')).reporterDirectory?.selection,undefined);
 const selection={bindingsFile:join(tmpdir(),'private-directory-links.json'),contactSource:'PROVIDER_DETAIL' as const,sexDictionary:{male:'M',female:'F'}};
 f.settings.workbenchReporterDirectory={...dir,selection};f.save();
 assert.throws(read,/THIRD_STAFF_SELECTION_KEY/u);
 f.env.THIRD_STAFF_SELECTION_KEY=f.env.THIRD_STAFF_INFO_SYNC_KEY;
 assert.throws(read,/THIRD_STAFF_SELECTION_KEY/u);
 f.env.THIRD_STAFF_SELECTION_KEY='synthetic-selection';
 const config=read(),app=workbenchRoleEnvironment(config,'APP');
 assert.deepEqual(readWorkbenchRoleSettings('APP',app).reporterDirectory?.selection,selection);
 assert.equal(readWorkbenchRoleSettings('APP',app).reporterDirectory?.selection?.admissionEnabled,undefined);
 f.settings.workbenchReporterDirectory={...dir,selection:{...selection,admissionEnabled:true}};f.save();
 const admission=read();
 assert.equal(readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(admission,'APP')).reporterDirectory?.selection?.admissionEnabled,true);
 for(const role of ['WORKER','GATEWAY'] as const)assert.doesNotMatch(JSON.stringify(workbenchRoleEnvironment(admission,role)),/admissionEnabled/u);
 writeFileSync(f.file,JSON.stringify({...f.settings,workbenchReporterDirectory:{...dir,selection:{...selection,admissionEnabled:'true'}}}));
 assert.throws(read,/workbenchReporterDirectory/u);
 assert.equal(app.THIRD_STAFF_SELECTION_KEY,'synthetic-selection');
 assert.equal(app.THIRD_STAFF_INFO_SYNC_KEY,undefined);
 assert.throws(()=>readWorkbenchRoleSettings('APP',{...app,THIRD_STAFF_SELECTION_KEY:undefined}),/THIRD_STAFF_SELECTION_KEY/u);
 for(const role of ['WORKER','GATEWAY'] as const){
  const env=workbenchRoleEnvironment(config,role);
  assert.doesNotMatch(JSON.stringify(env),/private-directory-links|synthetic-selection|sexDictionary|selectionFields/u);
  assert.equal(env.THIRD_STAFF_SELECTION_KEY,undefined);
 }
 for(const wrong of [{...selection,bindingsFile:'relative.json'},{...selection,sexDictionary:{male:'M',female:'M'}},
    {...selection,phoneEnabled:'true'},{...selection,openUserId:'not-trusted'}]){
   writeFileSync(f.file,JSON.stringify({...f.settings,workbenchReporterDirectory:{...dir,selection:wrong}}));
   assert.throws(read,/workbenchReporterDirectory/u);
 }
 f.settings.workbenchReporterDirectory={...dir,selection:{bindingsFile:selection.bindingsFile}};
 f.save();assert.equal(workbenchRoleEnvironment(read(),'APP').THIRD_STAFF_SELECTION_KEY,undefined);
}));

test('obsolete media settings are rejected and no role takes a media authority flag',()=>fixture(f=>{
 const config=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(config.enabled);
 const oldKey='workbenchMedia'+'EmployeeReadEnabled';
 for(const role of ['APP','WORKER','GATEWAY'] as const){
  const settings=JSON.parse(workbenchRoleEnvironment(config,role).WORKBENCH_ROLE_SETTINGS??'{}') as Record<string,unknown>;
  assert.equal(Object.hasOwn(settings,oldKey),false);
 }
 for(const value of [true,false]){
  writeFileSync(f.file,JSON.stringify({...f.settings,[oldKey]:value}));
  assert.throws(()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true}),/CONFIG_INVALID/u);
 }
}));

test('profile is opt-in and the compiled check reports disabled without touching dependencies',()=>{
 assert.deepEqual(readHumanWorkbenchConfiguration({}),{enabled:false});
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('../app/server/scripts/human-workbench.mjs',import.meta.url)),'--check'],{env:{},encoding:'utf8',windowsHide:true});
 assert.equal(r.status,0);assert.equal(JSON.parse(r.stdout).enabled,false);assert.equal(JSON.parse(r.stdout).network_started,false);
});
test('configuration rejects missing secrets, unverified member configuration, wrong types, scopes and unapproved transport before forking',async()=>fixture(f=>{
 for(const key of ['PILOT_LOG_IDENTITY_HASH_KEY','P2_016_REPORTER_HMAC_SECRET','APP_SECRET'])assert.throws(()=>readHumanWorkbenchConfiguration({...f.env,[key]:undefined}),new RegExp(key,'u'));
 assert.throws(()=>readHumanWorkbenchConfiguration({...f.env,P2_016_REPORTER_HMAC_SECRET:f.env.PILOT_LOG_IDENTITY_HASH_KEY}),/P2_016_REPORTER_HMAC_SECRET/u);
 const check=()=>readHumanWorkbenchConfiguration(f.env);
 const invalids:unknown[]=[{...f.settings,transportEnabled:'true'},{...f.settings,memberEntry:{enabled:false}},{...f.settings,bot:{...f.settings.bot,id:'wrong'}},{...f.settings,listenPort:'43166'}];
 invalids.push({...f.settings,memberEntry:{...f.settings.memberEntry,identityMode:'VERIFIED_SAME_NAMESPACE',reporterUserIds:undefined}});
 for(const s of invalids){writeFileSync(f.file,JSON.stringify(s));assert.throws(check,/HUMAN_WORKBENCH_CONFIG_INVALID/u);}f.save();
 f.settings.transportEnabled=true;f.save();assert.throws(check,/WORKBENCH_EXTERNAL_IO_APPROVED/u);
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('../app/server/scripts/human-workbench.mjs',import.meta.url)),'--start'],{env:{...f.env,PILOT_LOG_IDENTITY_HASH_KEY:undefined},encoding:'utf8',windowsHide:true});
 assert.equal(r.status,1);assert.match(r.stderr,/PILOT_LOG_IDENTITY_HASH_KEY/u);assert.equal(r.stderr.includes(f.env.APP_SECRET??''),false);
}));
test('role mapping preserves key purposes and excludes other roles credentials and optional capabilities',async()=>fixture(f=>{
 assert.throws(()=>readHumanWorkbenchConfiguration(f.env),/memberEntry.validationProfile/u);
 const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);
 const app=workbenchRoleEnvironment(c,'APP'),worker=workbenchRoleEnvironment(c,'WORKER'),gateway=workbenchRoleEnvironment(c,'GATEWAY');
 assert.equal(app.PILOT_LOG_IDENTITY_HASH_KEY,f.env.PILOT_LOG_IDENTITY_HASH_KEY);assert.equal(app.P2_016_REPORTER_HMAC_SECRET,f.env.P2_016_REPORTER_HMAC_SECRET);
 assert.equal(app.WECOM_BOT_SECRET,undefined);assert.equal(worker.APP_SECRET,undefined);assert.equal(worker.WECOM_BOT_SECRET,undefined);assert.equal(gateway.APP_SECRET,undefined);
 assert.equal(readWorkbenchRoleSettings('APP',app).publicOrigin,f.settings.publicOrigin);
 assert.equal(JSON.parse(worker.WORKBENCH_ROLE_SETTINGS??'').publicOrigin,undefined);assert.equal(JSON.parse(app.WORKBENCH_ROLE_SETTINGS??'').groupRoutes,undefined);
 assert.equal(JSON.parse(worker.WORKBENCH_ROLE_SETTINGS??'').memberEntry,undefined);assert.equal(JSON.parse(worker.WORKBENCH_ROLE_SETTINGS??'').notificationBindingsFile,undefined);assert.equal(readWorkbenchWorkerSettings(worker).botId,f.settings.bot.id);
 assert.throws(()=>readP2016LiveConfiguration({WORKBENCH_CONVERSATIONS_ENABLED:'true'},{requireApproval:false}),/P2_016_BASE_FLAGS_MUST_REMAIN_FALSE/u);
}));

test('actor avatars default off and the directory credential is confined to the explicitly enabled Worker',async()=>fixture(f=>{
 const read=()=>{const value=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(value.enabled);return value;};
 assert.equal(read().settings.workbenchActorAvatarRootRef,null);
 writeFileSync(f.file,JSON.stringify({...f.settings,workbenchActorAvatarsEnabled:true}));assert.throws(read,/CONFIG_INVALID/u);
 f.settings.workbenchActorAvatarRootRef='synthetic-approved-root';f.save();assert.throws(read,/THIRD_STAFF_INFO_SYNC_KEY/u);
 f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-secret';const value=read();
 const app=workbenchRoleEnvironment(value,'APP'),worker=workbenchRoleEnvironment(value,'WORKER'),gateway=workbenchRoleEnvironment(value,'GATEWAY');
 assert.equal(readWorkbenchRoleSettings('APP',app).actorAvatarSource,'WORKER_CACHE');
 assert.equal(readWorkbenchWorkerSettings(worker).actorAvatars?.rootRef,'synthetic-approved-root');
 assert.equal(worker.THIRD_STAFF_INFO_SYNC_KEY,f.env.THIRD_STAFF_INFO_SYNC_KEY);assert.equal(app.THIRD_STAFF_INFO_SYNC_KEY,undefined);assert.equal(gateway.THIRD_STAFF_INFO_SYNC_KEY,undefined);
 assert.equal(JSON.parse(app.WORKBENCH_ROLE_SETTINGS??'{}').workbenchActorAvatarRootRef,undefined);assert.equal(JSON.parse(gateway.WORKBENCH_ROLE_SETTINGS??'{}').actorAvatarSource,undefined);
 assert.throws(()=>readWorkbenchWorkerSettings({...worker,THIRD_STAFF_INFO_SYNC_KEY:undefined}),/THIRD_STAFF_INFO_SYNC_KEY/u);
}));
test('MVP group reception and response scopes do not require a Webhook for every group',async()=>fixture(f=>{
 f.settings.groupRoutes=[];f.save();
 const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);
 const app=readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(c,'APP'));assert.deepEqual(app.groupNotificationTargets,[]);
 assert.equal(c.settings.bot.groupTargetHashes.length>0,true);
}));
test('the formal app owns search, site reminders and follow without switches, delivery or desktop preference changes',()=>fixture(f=>{
 const base=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(base.enabled);
 const retired=['workbenchRemindersEnabled','workbenchFollowEnabled','workbenchSearchEnabled'];
 for(const role of ['APP','WORKER','GATEWAY'] as const){
  const settings=JSON.parse(workbenchRoleEnvironment(base,role).WORKBENCH_ROLE_SETTINGS??'{}') as Record<string,unknown>;
  for(const key of retired)assert.equal(Object.hasOwn(settings,key),false);
 }
 assert.equal(base.settings.transportEnabled,false);
 for(const key of retired)for(const v of [false,true,'false']){
  writeFileSync(f.file,JSON.stringify({...f.settings,[key]:v}));
  assert.throws(()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true}),/CONFIG_INVALID/u);
 }
}));

test('manual report draft recovery defaults off and is admitted only by the App role',async()=>fixture(f=>{
 const read=()=>{const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);return c;};
 const defaults=read();assert.equal(defaults.settings.terminalStorage?.manualReportDrafts,false);
 assert.equal(readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(defaults,'APP')).workbenchManualReportDraftRecoveryEnabled,false);
 writeFileSync(f.file,JSON.stringify({...f.settings,terminalStorage:{manualReportDrafts:true}}));const enabled=read();
 assert.equal(readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(enabled,'APP')).workbenchManualReportDraftRecoveryEnabled,true);
 for(const role of ['WORKER','GATEWAY'] as const)assert.equal(JSON.parse(workbenchRoleEnvironment(enabled,role).WORKBENCH_ROLE_SETTINGS??'{}').workbenchManualReportDraftRecoveryEnabled,undefined);
 const app=workbenchRoleEnvironment(enabled,'APP');app.WORKBENCH_ROLE_SETTINGS=JSON.stringify({...JSON.parse(app.WORKBENCH_ROLE_SETTINGS??'{}'),workbenchManualReportDraftRecoveryEnabled:'true'});
 assert.throws(()=>readWorkbenchRoleSettings('APP',app),/workbenchManualReportDraftRecoveryEnabled/u);
 const gateway=workbenchRoleEnvironment(enabled,'GATEWAY');gateway.WORKBENCH_ROLE_SETTINGS=JSON.stringify({...JSON.parse(gateway.WORKBENCH_ROLE_SETTINGS??'{}'),workbenchManualReportDraftRecoveryEnabled:true});
 assert.throws(()=>readWorkbenchRoleSettings('GATEWAY',gateway),/workbenchManualReportDraftRecoveryEnabled/u);
 for(const value of ['true',1,null]){writeFileSync(f.file,JSON.stringify({...f.settings,terminalStorage:{manualReportDrafts:value}}));assert.throws(read,/terminalStorage/u);}
}));

test('staff maintenance is opt-in and only Worker receives directory credentials',()=>fixture(f=>{
 const read=()=>{const c=readHumanWorkbenchConfiguration({...f.env,THIRD_STAFF_INFO_SYNC_KEY:'staff-only-key'},{isolatedBoundaries:true});assert.ok(c.enabled);return c;};
 assert.equal(read().settings.workbenchStaffRoot,undefined);
 f.settings.workbenchStaffRoot='hospital';f.save();
 assert.throws(read,/workbenchStaffRoot/u);
 f.settings.workbenchReporterProfilesEnabled=true;f.save();
 const config=read(),app=workbenchRoleEnvironment(config,'APP'),worker=workbenchRoleEnvironment(config,'WORKER'),gateway=workbenchRoleEnvironment(config,'GATEWAY');
 assert.equal(readWorkbenchRoleSettings('APP',app).staffRoot,'hospital');
 assert.equal(readWorkbenchWorkerSettings(worker).staffRoot,'hospital');
 assert.equal(worker.THIRD_STAFF_INFO_SYNC_KEY,'staff-only-key');
 assert.equal(app.THIRD_STAFF_INFO_SYNC_KEY,undefined);
 assert.doesNotMatch(JSON.stringify(gateway),/staff-only-key|staffRoot/u);
}));

test('reporter profiles are default off and only their enabled Worker receives the narrow read capability',async()=>fixture(f=>{
 const read=()=>{const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);return c;};
 assert.equal(read().settings.workbenchReporterProfilesEnabled,false);
 f.settings.workbenchReporterProfilesEnabled=true;f.save();const c=read();
 const app=workbenchRoleEnvironment(c,'APP'),worker=workbenchRoleEnvironment(c,'WORKER'),gateway=workbenchRoleEnvironment(c,'GATEWAY');
 assert.equal(readWorkbenchRoleSettings('APP',app).workbenchReporterProfilesEnabled,true);
 const settings=readWorkbenchWorkerSettings(worker);assert.ok(settings.reporterProfiles);assert.equal(settings.reporterProfiles.corpId,f.settings.memberEntry.corpId);
 assert.equal(worker.APP_SECRET,f.env.APP_SECRET);assert.equal(worker.WECOM_BOT_SECRET,undefined);assert.equal(JSON.parse(worker.WORKBENCH_ROLE_SETTINGS??'{}').notificationBindingsFile,undefined);
 assert.equal(JSON.parse(gateway.WORKBENCH_ROLE_SETTINGS??'{}').workbenchReporterProfilesEnabled,undefined);
 assert.throws(()=>readWorkbenchWorkerSettings({...worker,APP_SECRET:undefined}),/APP_SECRET/u);
 writeFileSync(f.file,JSON.stringify({...f.settings,workbenchReporterProfilesEnabled:'true'}));assert.throws(read,/workbenchReporterProfilesEnabled/u);
}));
test('notification authority rereads revocation and expiry without borrowing identity HMAC for reporter scope',async()=>fixture(async f=>{
 const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);
 const app=createWorkbenchNotificationOptions(f.settings,c.reporterHmacSecret);
 const scope={sourceCorpScope:f.settings.memberEntry.corpId,sourceAppScope:f.settings.memberEntry.agentId,proofRef:f.settings.memberEntry.proofRef as string,scopeHash:createHmac('sha256',c.reporterHmacSecret).update(JSON.stringify(['member',f.settings.memberEntry.corpId,f.settings.memberEntry.agentId,'synthetic-A'])).digest('hex')};
 const input={source_kind:'WEB_REQUEST' as const,scope:scope as Parameters<typeof app.targetResolver.resolveCurrentTarget>[0]['scope'],signal:AbortSignal.timeout(1000)};
 const result=await app.targetResolver.resolveCurrentTarget(input);assert.equal((result as {state:string}).state,'ELIGIBLE');
 f.bindings.members=[];f.save();assert.equal((await app.targetResolver.resolveCurrentTarget(input) as {state:string}).state,'NOT_ELIGIBLE');
 assert.equal(resolveWorkbenchMention({...f.settings,role:'GATEWAY',botId:'bot-test'},{botId:'bot-test',groupId:'runtime-group',reporterUserId:'synthetic-A'}),'qualified-mention-A');
 f.bindings.validUntilEpochMs=String(Date.now()-1);f.save();await assert.rejects(app.targetResolver.resolveCurrentTarget(input),/validUntilEpochMs/u);
}));

test('Bot intake can be enabled with its own approval while all outbound roles remain disabled',async()=>fixture(f=>{
 const original=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(original.enabled);assert.equal(original.settings.botInboundEnabled,false);assert.equal(original.botSecret,'');
 f.settings.botInboundEnabled=true;f.save();assert.throws(()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true}),/WORKBENCH_INBOUND_IO_APPROVAL_REF/u);
 f.env.WORKBENCH_INBOUND_IO_APPROVAL_REF='tests/isolated-inbound';
 const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);assert.equal(c.settings.transportEnabled,false);assert.equal(c.botSecret,f.env.WECOM_BOT_SECRET);
 const gateway=workbenchRoleEnvironment(c,'GATEWAY'),worker=workbenchRoleEnvironment(c,'WORKER'),app=workbenchRoleEnvironment(c,'APP');
 assert.equal(gateway.APP_SECRET,f.env.APP_SECRET);assert.equal(gateway.WORKBENCH_INBOUND_IO_APPROVED,'true');assert.equal(gateway.WORKBENCH_EXTERNAL_IO_APPROVED,undefined);
 assert.equal(readWorkbenchRoleSettings('GATEWAY',gateway).botInboundEnabled,true);assert.equal(readWorkbenchWorkerSettings(worker).transportEnabled,false);
 assert.equal(worker.APP_SECRET,undefined);assert.equal(worker.WECOM_BOT_SECRET,undefined);assert.equal(app.WECOM_BOT_SECRET,undefined);
 assert.throws(()=>readWorkbenchRoleSettings('GATEWAY',{...gateway,WORKBENCH_INBOUND_IO_APPROVED:undefined}),/WORKBENCH_INBOUND_IO_APPROVED/u);
 f.settings.memberEntry={...f.settings.memberEntry,identityMode:'UNVERIFIED',memberIdsConfirmed:false,proofRef:null,proofKind:null};delete f.settings.memberEntry.reporterUserIds;
 f.save();rmSync(f.settings.notificationBindingsFile);
 const withoutH5=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(withoutH5.enabled);assert.equal(withoutH5.settings.memberEntry.reporterUserIds,undefined);
 assert.equal(readWorkbenchRoleSettings('GATEWAY',workbenchRoleEnvironment(withoutH5,'GATEWAY')).botInboundEnabled,true);
 assert.throws(()=>createWorkbenchNotificationOptions(withoutH5.settings,withoutH5.reporterHmacSecret),/notificationBindings.authority/u);
 writeFileSync(f.file,JSON.stringify({...f.settings,botInboundEnabled:'true'}));assert.throws(()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true}),/botInboundEnabled/u);
}));

test('Bot sender is checked against current application visibility without a configured member or group roster',async()=>{
 const message={provider:'WECOM_AIBOT',bot_id:'bot-test',sender_user_id:'new-visible-member',chat_type:'single',chat_id:null};
 let active=true,conversionMode='valid',accountStatus=1,returnedIdentity='open-new-visible-member',tokenInvalidated=0,conversionErrcode=0;
 const calls:string[]=[];let concurrent=0,maxConcurrent=0;
 const token=Object.assign(async()=> 'synthetic-token',{invalidate:()=>{tokenInvalidated++;}});
 const fetchImpl:typeof fetch=async(input,init)=>{
  concurrent++;maxConcurrent=Math.max(maxConcurrent,concurrent);await new Promise<void>(resolve=>setImmediate(resolve));concurrent--;
  const url=new URL(input instanceof Request?input.url:String(input));assert.equal(url.origin,'https://qyapi.weixin.qq.com');assert.equal(init?.redirect,'error');assert.ok(init?.signal);
  calls.push(url.pathname);let response:unknown;
  if(url.pathname==='/cgi-bin/batch/userid_to_openuserid'){
   assert.deepEqual(JSON.parse(String(init?.body)),{userid_list:['new-visible-member']});
   response={errcode:conversionErrcode,open_userid_list:conversionMode==='partial'?[]:[{userid:conversionMode==='foreign'?'someone-else':'new-visible-member',open_userid:'open-new-visible-member'}],...(conversionMode==='invalid'?{invalid_userid_list:['new-visible-member']}:{})};
  }else{
   assert.equal(url.pathname,'/cgi-bin/user/get');assert.equal(url.searchParams.get('userid'),'open-new-visible-member');
   response=active?{errcode:0,userid:returnedIdentity,status:accountStatus,enable:1}:{errcode:60011};
  }
  return new Response(JSON.stringify(response),{status:200});
 };
 const admission=createWorkbenchBotMemberAdmission({botId:'bot-test',accessTokenProvider:token,fetchImpl});
 assert.equal(await admission.accepts(message),true);
 assert.equal(await admission.accepts({...message,chat_type:'group',chat_id:'new-group-without-webhook-route'}),true);
 assert.deepEqual(calls,['/cgi-bin/batch/userid_to_openuserid','/cgi-bin/user/get','/cgi-bin/batch/userid_to_openuserid','/cgi-bin/user/get']);
 assert.deepEqual(await Promise.all(Array.from({length:4},()=>admission.accepts(message))),[true,true,true,true]);assert.equal(maxConcurrent,1);
 active=false;assert.equal(await admission.accepts(message),false,'visibility removal is checked on the next message');active=true;
 accountStatus=2;assert.equal(await admission.accepts(message),false);accountStatus=1;
 returnedIdentity='open-someone-else';assert.equal(await admission.accepts(message),false);returnedIdentity='open-new-visible-member';
 for(const mode of ['partial','foreign','invalid']){conversionMode=mode;const before=calls.length;assert.equal(await admission.accepts(message),false);assert.equal(calls.length,before+1);}
 conversionMode='valid';conversionErrcode=42001;assert.equal(await admission.accepts(message),false);assert.equal(tokenInvalidated,1);
 const before=calls.length;
 for(const input of [{...message,bot_id:'wrong-bot'},{...message,provider:'unknown'},{...message,sender_user_id:''},{...message,chat_type:'group',chat_id:null}])assert.equal(await admission.accepts(input),false);
 assert.equal(calls.length,before,'invalid sources never open a Provider');
});

test('Bot member queue is bounded and retains its serial fence until a late Provider settles',{timeout:8000},async()=>{
 let settle:((value:Response)=>void)|undefined,calls=0,signal:AbortSignal|null|undefined,blocked=true;
 const fetchImpl:typeof fetch=async(input,init)=>{calls++;signal=init?.signal;if(blocked)return new Promise<Response>(resolve=>{settle=resolve;});const url=new URL(input instanceof Request?input.url:String(input));return new Response(JSON.stringify(url.pathname.endsWith('/user/get')?{errcode:0,userid:'open-new-visible-member',status:1}:{errcode:0,open_userid_list:[{userid:'new-visible-member',open_userid:'open-new-visible-member'}]}));};
 const admission=createWorkbenchBotMemberAdmission({botId:'bot-test',accessTokenProvider:async()=> 'synthetic-token',fetchImpl});
 const message={provider:'WECOM_AIBOT',bot_id:'bot-test',sender_user_id:'new-visible-member',chat_type:'single'};
 const waiting=Array.from({length:32},()=>admission.accepts(message));assert.equal(await admission.accepts(message),false,'overflow opens no Provider');
 assert.deepEqual(await Promise.all(waiting),Array.from({length:32},()=>false));assert.equal(calls,1);
 assert.equal(await admission.accepts(message),false,'deadline does not release a non-cooperative Provider');assert.equal(calls,1);
 assert.equal(signal?.aborted,true);assert.ok(settle);blocked=false;settle(new Response(JSON.stringify({errcode:0,open_userid_list:[{userid:'new-visible-member',open_userid:'open-new-visible-member'}]})));
 await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(calls,1);
 assert.equal(await admission.accepts(message),true,'new lookups recover after the original operation settles');assert.equal(calls,3);
});

test('reporter sex is an independent opt-in for the Worker with a confirmed field dictionary',()=>fixture(f=>{
 const env={...f.env,THIRD_STAFF_INFO_SYNC_KEY:'synthetic-directory-key',YIXIAOXIU_H5_ENABLED:'true',YIXIAOXIU_H5_PRIVATE_ROOT:join(tmpdir(),'synthetic-private-root'),YIXIAOXIU_H5_MEDIA_KEY_HEX:'ab'.repeat(32),YIXIAOXIU_H5_FFMPEG_PATH:join(tmpdir(),'ffmpeg.exe'),YIXIAOXIU_H5_FFPROBE_PATH:join(tmpdir(),'ffprobe.exe')};
 const read=()=>{const value=readHumanWorkbenchConfiguration(env,{isolatedBoundaries:true});assert.ok(value.enabled);return value;};
 const workbenchReporterSex={rootRef:'authorized-hospital',dictionary:{male:'syntheticM',female:'syntheticF'},sinceEpochMs:'1700000000000'};
 const settings={...f.settings,memberEntry:{...f.settings.memberEntry,identityMode:'VERIFIED_APP_OPENID'},workbenchReporterProfilesEnabled:true};
 writeFileSync(f.file,JSON.stringify(settings));
 assert.equal(readWorkbenchWorkerSettings(workbenchRoleEnvironment(read(),'WORKER')).reporterSex,undefined);
 writeFileSync(f.file,JSON.stringify({...settings,workbenchReporterSex}));
 const config=read(),worker=readWorkbenchWorkerSettings(workbenchRoleEnvironment(config,'WORKER'));
 assert.deepEqual(worker.reporterSex,{...workbenchReporterSex,botEnabled:false});
 assert.equal(worker.reporterPhones,undefined);
 const directory={rootRef:workbenchReporterSex.rootRef,departmentIds:['ward'],
   contactCacheKeyFile:join(tmpdir(),'contact.key'),searchGrantsFile:join(tmpdir(),'search.json'),
   candidateSexDictionary:workbenchReporterSex.dictionary,
   selection:{bindingsFile:join(tmpdir(),'links.json'),contactSource:'LOCAL_CACHE',admissionEnabled:true}};
 const configure=(extra:object)=>writeFileSync(f.file,JSON.stringify({...settings,workbenchReporterSex,
   workbenchReporterDirectory:{...directory,...extra}}));
 configure({});
 assert.equal(readWorkbenchWorkerSettings(workbenchRoleEnvironment(read(),'WORKER')).reporterDirectory?.identityMode,'VERIFIED_BINDINGS');
 configure({identityMode:'VERIFIED_DIRECTORY'});
 const native=read();
 const workerEnv=workbenchRoleEnvironment(native,'WORKER');
 const role=JSON.parse(workerEnv.WORKBENCH_ROLE_SETTINGS??'{}');
 delete role.reporterDirectory.contactSource;
 assert.throws(()=>readWorkbenchWorkerSettings({...workerEnv,WORKBENCH_ROLE_SETTINGS:JSON.stringify(role)}),/contactSource/u);
 assert.ok(readWorkbenchRoleSettings('APP',workbenchRoleEnvironment(native,'APP')).reporterDirectory?.identityMode==='VERIFIED_DIRECTORY');
 assert.ok(readWorkbenchWorkerSettings(workbenchRoleEnvironment(native,'WORKER')).reporterDirectory?.identityMode==='VERIFIED_DIRECTORY');
 assert.doesNotMatch(JSON.stringify(workbenchRoleEnvironment(native,'GATEWAY')),/VERIFIED_DIRECTORY|contact.key/u);
 for(const patch of [{identityMode:1},{selection:{...directory.selection,contactSource:null}},
    {selection:{...directory.selection,contactSource:'PROVIDER_DETAIL'}},{contactCacheKeyFile:null},{identityMode:'VERIFIED_DIRECTORY',contactCacheKeyFile:null},
    {identityMode:'VERIFIED_DIRECTORY',selection:{...directory.selection,admissionEnabled:false}}]){
   configure(patch);assert.throws(read,/workbenchReporterDirectory/u);
 }
 for(const role of ['APP','GATEWAY'] as const)assert.doesNotMatch(JSON.stringify(workbenchRoleEnvironment(config,role)),/syntheticM|authorized-hospital|synthetic-directory-key/u);
 for(const patch of [{rootRef:''},{botEnabled:1},{sinceEpochMs:'0'},{dictionary:{male:'a',female:'a'}},{dictionary:{male:'a'}}]){
  writeFileSync(f.file,JSON.stringify({...settings,workbenchReporterSex:{...workbenchReporterSex,...patch}}));
  assert.throws(read,/workbenchReporterSex/u);
 }
 writeFileSync(f.file,JSON.stringify({...settings,workbenchReporterSex,workbenchReporterPhones:{rootRef:'different'}}));
 assert.throws(read,/workbenchReporterSex/u);
}));

test('phone lookup requires H5 and an explicit Worker-only directory scope',()=>fixture(f=>{
 const env={...f.env,THIRD_STAFF_INFO_SYNC_KEY:'synthetic-directory-key',YIXIAOXIU_H5_ENABLED:'true',YIXIAOXIU_H5_PRIVATE_ROOT:join(tmpdir(),'synthetic-private-root'),YIXIAOXIU_H5_MEDIA_KEY_HEX:'ab'.repeat(32),YIXIAOXIU_H5_FFMPEG_PATH:join(tmpdir(),'ffmpeg.exe'),YIXIAOXIU_H5_FFPROBE_PATH:join(tmpdir(),'ffprobe.exe')};
 const read=()=>{const value=readHumanWorkbenchConfiguration(env,{isolatedBoundaries:true});assert.ok(value.enabled);return value;};
 assert.equal(readWorkbenchWorkerSettings(workbenchRoleEnvironment(read(),'WORKER')).reporterPhones,undefined);
 const phones={rootRef:'approved-root'};
 const settings={...f.settings,memberEntry:{...f.settings.memberEntry,identityMode:'VERIFIED_APP_OPENID'},workbenchReporterProfilesEnabled:true,workbenchReporterPhones:phones};
 writeFileSync(f.file,JSON.stringify(settings));
 const config=read();
 assert.deepEqual(readWorkbenchWorkerSettings(workbenchRoleEnvironment(config,'WORKER')).reporterPhones,phones);
 for(const role of ['APP','GATEWAY'] as const){
  const roleEnv=workbenchRoleEnvironment(config,role);
  assert.equal(roleEnv.THIRD_STAFF_INFO_SYNC_KEY,undefined);assert.doesNotMatch(JSON.stringify(roleEnv),/original-only|approved-root/u);
 }
 assert.throws(()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true}),/workbenchReporterPhones/u);
 writeFileSync(f.file,JSON.stringify({...settings,workbenchReporterPhones:{...phones,userIds:['legacy-id']}}));
 assert.throws(read,/workbenchReporterPhones/u);
}));

test('only H5 enables visual processing, obsolete settings are ignored and never forwarded',()=>fixture(f=>{
 const env={...f.env,YIXIAOXIU_H5_ENABLED:'true',YIXIAOXIU_H5_PRIVATE_ROOT:join(tmpdir(),'synthetic-visual'),
  YIXIAOXIU_H5_MEDIA_KEY_HEX:'ab'.repeat(32),YIXIAOXIU_H5_FFMPEG_PATH:join(tmpdir(),'ffmpeg.exe'),YIXIAOXIU_H5_FFPROBE_PATH:join(tmpdir(),'ffprobe.exe')};
 for(const value of ['true','false','stale']){
  const obsolete=Object.fromEntries(['MEDIA_COMPRESSION','COMPACT_MEDIA'].map(flag=>['YIXIAOXIU_H5_'+flag+'_ENABLED',value]));
  const config=readHumanWorkbenchConfiguration({...env,...obsolete},{isolatedBoundaries:true});assert.ok(config.enabled);
  assert.deepEqual(readWorkbenchH5RuntimeOptions({...env,...obsolete}),readWorkbenchH5RuntimeOptions(env));
  assert.equal(readWorkbenchH5RuntimeOptions({...obsolete,YIXIAOXIU_H5_ENABLED:'false'}).enabled,false);
  for(const role of ['APP','WORKER','GATEWAY'] as const){
   const child=workbenchRoleEnvironment(config,role);
   for(const key of Object.keys(obsolete))assert.equal(child[key],undefined);
   if(role!=='GATEWAY')assert.equal(child.YIXIAOXIU_H5_ENABLED,'true');
   assert.equal(child.YIXIAOXIU_H5_FFPROBE_PATH,role==='WORKER'?env.YIXIAOXIU_H5_FFPROBE_PATH:undefined);
  }
 }
}));

test('human-v1 fixed services stay separate from custom modes, dormant commands, identity and terminal storage',()=>{
 const formal=workbenchFeatures({workbenchSearchEnabled:false,workbenchInternalNotesEnabled:false,
   workbenchBoardActionsEnabled:true,ticketTakeoverEnabled:true,workbenchDraftRecoveryEnabled:true},'human-v1');
 assert.ok(formal.workbenchSearchEnabled&&formal.workbenchFollowEnabled&&formal.workbenchRemindersEnabled);
 assert.ok(formal.workbenchRealtimeEnabled&&formal.workbenchInternalNotesEnabled&&formal.workbenchPersonalReadEnabled);
 assert.ok(formal.workbenchReviewResolveAndStartEnabled&&formal.workbenchManualReportsEnabled&&formal.ticketStaffCompletionEnabled);
 assert.ok(formal.ticketRoundNotificationsEnabled&&formal.workbenchSupplementFollowUpEnabled);
 assert.ok(!formal.workbenchDraftRecoveryEnabled&&!formal.workbenchManualReportDraftRecoveryEnabled);
 assert.ok(!formal.botReporterFeedbackEnabled&&!formal.workbenchAttachmentsEnabled);
 assert.ok(formal.ticketTakeoverEnabled&&formal.ticketUnassignEnabled&&formal.ticketTakeoverCompletionEnabled&&formal.ticketReturnToDispatchEnabled);
 assert.ok(formal.workbenchActivityEnabled&&formal.workbenchAssignmentHistoryEnabled&&formal.workbenchFollowUpSchedulesEnabled&&!formal.workbenchBoardActionsEnabled);
 assert.ok(!humanMemberService.reporterFeedbackDraftRecoveryEnabled);
 assert.equal(Object.values(workbenchFeatures({},'custom')).some(Boolean),false);
 const custom=workbenchFeatures({workbenchFollowEnabled:true,workbenchDraftRecoveryEnabled:true},'custom');
 assert.ok(custom.workbenchFollowEnabled&&custom.workbenchManualReportDraftRecoveryEnabled&&!custom.workbenchSearchEnabled);
 assert.throws(()=>workbenchFeatures({workbenchFollowEnabled:JSON.parse('1')},'custom'));
});

test('registered legacy media requires an explicit complete source, available only in APP',()=>fixture(f=>{
 const read=()=>{const c=readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true});assert.ok(c.enabled);return c;};
 assert.equal(read().registeredMedia,undefined);
 f.env.WORKBENCH_REGISTERED_MEDIA_KEY_HEX='e1'.repeat(32);
 assert.throws(read,/REGISTERED_MEDIA_ROOT/u);
 f.env.WORKBENCH_REGISTERED_MEDIA_ROOT=join(tmpdir(),'private-registered');
 const config=read();
 assert.deepEqual(registeredMediaSource(workbenchRoleEnvironment(config,'APP')),config.registeredMedia);
 assert.equal(workbenchFeatures({attachmentStore:{} as NonNullable<Parameters<typeof workbenchFeatures>[0]['attachmentStore']>},'human-v1').workbenchAttachmentsEnabled,true);
 for(const role of ['WORKER','GATEWAY'] as const)assert.equal(registeredMediaSource(workbenchRoleEnvironment(config,role)),undefined);
 delete f.env.WORKBENCH_REGISTERED_MEDIA_KEY_HEX;
 assert.throws(read,/REGISTERED_MEDIA_KEY_HEX/u);
}));

test('offline preflight separates intent from readiness and only names known retired inputs',()=>fixture(f=>{
 const plan=checkWorkbenchPlan({...f.env,YIXIAOXIU_H5_PROGRESS_ENABLED:'private-ignored-value'},true);
 assert.ok('capabilities' in plan&&plan.capabilities);
 assert.equal(plan.runtime_available,null);
 assert.equal(plan.capabilities.workbench.planned,true);
 assert.equal(plan.capabilities.transport.reason,'SEND_OFF');
 assert.equal(plan.capabilities.h5.reason,'H5_OFF');
 assert.equal(plan.capabilities.registered_media.reason,'NO_REGISTERED_SOURCE');
 assert.ok(plan.capabilities.h5.prerequisites.includes('B0001'));
 assert.ok(plan.capabilities.workbench.prerequisites.includes('CURRENT_RELEASE'));
 assert.ok(!plan.capabilities.h5.prerequisites.includes('090'));
 assert.equal(plan.capabilities.responsibility.planned,true);
 assert.equal(plan.capabilities.shared_follow_up.planned,true);
 assert.equal(plan.capabilities.presence.planned,true);
 assert.equal(plan.unavailable.board_actions,'NOT_RELEASED');
 assert.ok(plan.retired.includes('legacy_reporter_candidates'));
 assert.deepEqual(plan.pending_decision,[]);
 assert.deepEqual(plan.ignored_environment,['YIXIAOXIU_H5_PROGRESS_ENABLED']);
 assert.doesNotMatch(JSON.stringify(plan),/synthetic|postgresql|private-ignored-value|application\.json|@127/u);
 writeFileSync(f.file,JSON.stringify({...f.settings,workbenchSearchEnabled:false,'untrusted-private-key':'private-value',
  workbenchReporterDirectory:{manualSyncEnabled:true,selection:{phoneEnabled:true}}}));
 const cmd=fileURLToPath(new URL('../app/server/scripts/human-workbench.mjs',import.meta.url));
 const child=spawnSync(process.execPath,[cmd,'--check'],{env:f.env,encoding:'utf8',windowsHide:true});
 assert.equal(child.status,1);
 const invalid=JSON.parse(child.stdout);
 assert.equal(invalid.network_started,false);assert.equal(invalid.configuration_valid,false);
 assert.equal(invalid.reason,'REMOVE_RETIRED_SETTINGS');
 assert.deepEqual(invalid.retired_settings,['workbenchSearchEnabled','workbenchReporterDirectory.manualSyncEnabled',
   'workbenchReporterDirectory.selection.phoneEnabled']);
 assert.doesNotMatch(child.stdout+child.stderr,/private|synthetic|postgresql|@127/u);
 assert.throws(()=>readHumanWorkbenchConfiguration(f.env,{isolatedBoundaries:true}),/CONFIG_INVALID/u);
}));

test('production roles refuse absent authentication even with a loopback principal and no database work',async()=>{
 let reads=0;
 const pool={query(){reads++;throw Error('unexpected database access');}};
 const input={pool,operationalIntake:{accept:async()=>{}},principalId:'00000000-0000-4000-8000-000000000001',publicOrigin:'http://127.0.0.1',allowedTargetHashes:[]};
 assert.throws(()=>Reflect.apply(createP2G1Runtime,undefined,[input]),/P2_G1_RUNTIME_CONFIGURATION_INVALID/u);
 assert.throws(()=>Reflect.apply(createHumanWorkbenchRuntime,undefined,[{...input,authentication:{authenticate:()=>null}}]),/HUMAN_WORKBENCH_AUTHENTICATION_REQUIRED/u);
 await assert.rejects(runApp(),/P2_G1_AUTHENTICATION_REQUIRED/u);
 assert.equal(reads,0);
});
