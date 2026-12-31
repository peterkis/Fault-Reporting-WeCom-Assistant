import {formalSchema} from '../../app/server/src/platform/formal-database.mjs';
import {migrateReporterSync} from '../../app/server/scripts/manual-reporter-sync-migrate.mjs';
import {migrateReporterIdentity} from '../../app/server/scripts/manual-reporter-identity-migrate.mjs';
import {createWorkbenchNotificationOptions} from '../../app/server/src/human-workbench-configuration.mjs';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {migrateTicketReporterSex} from '../../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {migrateReporterContacts} from '../../app/server/scripts/manual-reporter-contacts-migrate.mjs';
import {createContactWorker} from '../../app/server/src/manual-reporter-contacts.mjs';
import {migrateReporterSearch} from '../../app/server/scripts/manual-reporter-search-migrate.mjs';
import {migrateManualReporterContact} from '../../app/server/scripts/manual-reporter-contact-migrate.mjs';
import {reporterScope,createReporterDirectorySync} from '../../app/server/src/manual-reporter-directory.mjs';
import {validateYxxEntryConfig} from '../../app/server/src/p2-g2-yixiaoxiu-contract.mjs';
import {createApplicationMemberVerifier} from '../../app/server/src/wecom-application-member.mjs';
import type {ReporterSelectionRuntime} from '../../app/server/src/manual-reporter-members.mjs';
import type {SuggestionSettings} from '../../app/server/src/manual-reporter-suggestions.mjs';
import {createWeComWorkbenchAuthentication} from '../../app/server/src/p2-016-workbench-wecom-auth.mjs';
import {entryKey} from './p2-g2-yixiaoxiu-fixture.mjs';
import type {HttpClient} from './t43-full-service-fixture.mjs';
import type {ManualReporterSuggestionPage,ReporterDirectoryDetails} from '../../contracts/workbench_reporter_candidates_contracts.js';

export type ManualDirectoryFixture=Awaited<ReturnType<typeof installManualDirectory>>;
function reference(value:unknown){
  assert.ok(typeof value==='string'&&/^[\w-]{43}$/u.test(value));
  return value;
}
function assertPage(page:unknown):asserts page is ManualReporterSuggestionPage{
  assert.ok(page&&typeof page==='object'&&'groups' in page&&Array.isArray(page.groups));
  for(const group of page.groups){
    assert.ok(typeof group.department_name==='string'&&Array.isArray(group.people));
    reference(group.department_ref);
    for(const candidate of group.people){
      reference(candidate.person_ref);reference(candidate.relationship_ref);
      assert.equal(typeof candidate.display_name,'string');
      assert.equal(typeof candidate.ambiguous,'boolean');
      assert.ok(candidate.sex===undefined||candidate.sex==='MALE'||candidate.sex==='FEMALE');
    }
  }
}
function assertMember(member:unknown):asserts member is Extract<ReporterDirectoryDetails,{state:'VERIFIED'}>{
  assert.ok(member&&typeof member==='object'&&'state' in member&&member.state==='VERIFIED');
  assert.ok('phone' in member&&(member.phone===null||typeof member.phone==='string'));
  assert.ok('selection_ref' in member&&'contact_version' in member);
  reference(member.contact_version);reference(member.selection_ref);
}
export async function chooseReporter(client:HttpClient,q='zm',department='心内科'){
  const base='/api/workbench/reporter-directory/';
  const hints=await client.post(base+'suggestions',{q});
  assert.equal(hints.status,200,hints.raw);
  const page=hints.body;assertPage(page);
  const group=page.groups.find(item=>item.department_name===department);
  assert.ok(group&&page.directory_version);
  assert.equal(group.people.length,1);
  const candidate=group.people[0];assert.ok(candidate&&!candidate.ambiguous);
  const choice={directory_version:reference(page.directory_version),department_ref:group.department_ref,
    person_ref:candidate.person_ref,relationship_ref:candidate.relationship_ref};
  const result=await client.post(base+'selection',choice);
  assert.equal(result.status,200,result.raw);
  const member=result.body;assertMember(member);
  for(const [key,value] of Object.entries(choice))assert.equal(member[key],value);
  assert.equal(member.display_name,candidate.display_name);
  assert.equal(member.department_name,department);
  return {page,member,reporter:{verification:'DIRECTORY_SELECTION' as const,...choice,
    selection_ref:member.selection_ref,contact_version:member.contact_version,
    contact:member.phone??'8001',department,contact_edited:!member.phone}};
}
type Setup={
  pool:PostgresPool;databaseUrl:string;principals:string[];memberConfig:unknown;
  identityMapping:ReporterSelectionRuntime['mapping'];appNotifications:ReporterSelectionRuntime['notifications'];
  localContacts?:boolean|'verified'|'automatic';directorySize?:3000|4000|4273|undefined;
};

// Same distribution as the first isolated MRD-08 service measurement. Preserve
// all 409 homonyms and every seventh member's second department in each run.
function syntheticTree(size:number,departmentIds:string[],version:string){
  type User={user_id:string;tuishiben_id:string;nickname:string;sex:string};
  const tree=departmentIds.map((id,i)=>({id,name:version+i,users:[] as User[],children:[]}));
  for(let i=1;i<=size;i++){
    const user={user_id:'person-'+i,tuishiben_id:'employee-'+i,
      nickname:i<=409?'张同名':'陈测试'+i,sex:i%2?'m':'f'};
    const main=tree[i%330];assert.ok(main);main.users.push(user);
    if(i%7===0){const extra=tree[(i+1)%330];assert.ok(extra);extra.users.push(user);}
  }
  return tree;
}

// Use the very same delegated identities as the two OAuth users of the full
// service fixture. Only provider responses are synthetic. Worker publication,
// permissions, name queries, admission, member access and the Core are real.
export async function installManualDirectory({pool,databaseUrl,principals,memberConfig,identityMapping,appNotifications,directorySize,localContacts}:Setup){
  const entry=validateYxxEntryConfig(memberConfig);
  assert.ok(entry.enabled&&entry.validationProfile==='ISOLATED_TEST');
  const automatic=localContacts==='automatic';
  if(!formalSchema(pool)){
    const migration={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply' as const};
    await migrateTicketReporterSex(migration);
    await migrateReporterSync(migration);
    await migrateReporterSearch(migration);
    await migrateManualReporterContact(migration);
    if(localContacts){
      assert.equal((await migrateReporterContacts({...migration,mode:'check'})).status,'PENDING');
      assert.equal((await migrateReporterContacts(migration)).status,'APPLIED');
      assert.equal((await migrateReporterContacts(migration)).status,'NOOP_ALREADY_APPLIED');
    }
    if(automatic){
      assert.equal((await migrateReporterIdentity({...migration,mode:'check'})).status,'PENDING');
      await assert.rejects(migrateReporterIdentity({...migration,expectedDatabase:'wrong_database'}));
      assert.equal((await migrateReporterIdentity(migration)).status,'APPLIED');
      assert.equal((await migrateReporterIdentity(migration)).status,'NOOP_ALREADY_APPLIED');
    }
  }
  const {corpId,agentId,validationProfile}=entry;
  const dictionary={male:'m',female:'f'};
  const dir=await mkdtemp(join(tmpdir(),'t43-approved-'));
  const secretFile=join(dir,'synthetic.key');
  if(localContacts)await writeFile(secretFile,Buffer.alloc(32,37));
  const settings={identityMode:automatic?'VERIFIED_DIRECTORY' as const:'VERIFIED_BINDINGS' as const,...(localContacts?{contactCacheKeyFile:secretFile}:{}),corpId,agentId,validationProfile,rootRef:'t43-approved',
    departmentIds:directorySize?Array.from({length:330},(_,i)=>'s'+i):['ward','clinic'],
    candidateSexDictionary:dictionary};
  const scope=reporterScope(settings,corpId,agentId,validationProfile);
  const people=[
    {person:'pa',employee:'ea',openUserId:'t43-open-A',memberUserId:'synthetic-A',name:'张明',sex:'f',phone:'13800000011',active:true},
    {person:'pb',employee:'eb',openUserId:'t43-open-B',memberUserId:'synthetic-B',name:'李华',sex:'m',phone:'',active:true},
  ];
  const state={ward:'心内科',clinic:'门诊部',failed:false,treeCalls:0,detailCalls:0,memberCalls:0};
  if(directorySize){
    for(const [index,person] of people.entries()){
      const i=410+index;
      Object.assign(person,{person:'person-'+i,employee:'employee-'+i,name:'陈测试'+i});
    }
    state.ward='合成科室';
  }
  const hooks:{beforeDetail?:(employee:string)=>Promise<void>;beforeTree?:()=>Promise<void>}={};
  const fetchImpl:typeof fetch=async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    if(url.pathname==='/cgi-bin/user/get'){
      state.memberCalls++;
      const p=people.find(row=>row.openUserId===url.searchParams.get('userid'));assert.ok(p);
      return Response.json({errcode:0,status:p.active?1:2,userid:p.openUserId,name:p.name});
    }
    if(url.pathname==='/8024/token/getToken')return Response.json({result:'TRUE',data:{token:'synthetic'}});
    if(url.pathname==='/8024/token/getOrganizationTree'){
      state.treeCalls++;
      await hooks.beforeTree?.();
      if(state.failed)return Response.json({result:'FALSE'});
      if(directorySize)return Response.json({result:'TRUE',data:syntheticTree(directorySize,settings.departmentIds,state.ward)});
      const users=people.map(p=>({user_id:p.person,tuishiben_id:p.employee,nickname:p.name,sex:p.sex,...(localContacts?{phone:p.phone,wecom_id:p.openUserId}:{})}));
      return Response.json({result:'TRUE',data:[
        {id:'ward',name:state.ward,users,children:[]},
        {id:'clinic',name:state.clinic,users:users.slice(0,1),children:[]},
      ]});
    }
    assert.equal(url.pathname,'/8024/token/getUserInfo');
    const p=people.find(row=>row.employee===new URLSearchParams(String(init?.body)).get('uid'));assert.ok(p);
    state.detailCalls++;
    await hooks.beforeDetail?.(p.employee);
    return Response.json({result:'TRUE',data:{user_id:p.person,employee_id:p.employee,nickname:p.name,phoneno:p.phone,sex:p.sex}});
  };
  const worker=createReporterDirectorySync(pool,{...settings,searchScope:scope},fetchImpl,entryKey);
  const contactWorker=localContacts?createContactWorker(pool,scope,secretFile,dictionary,fetchImpl):null;
  let auth:ReturnType<typeof createWeComWorkbenchAuthentication>|undefined;
  const authentication=(publicOrigin:string)=>{
    auth=createWeComWorkbenchAuthentication({pool,publicOrigin,corpId,agentId,identityHashKey:'synthetic-t43-workbench-login-key',
      accessTokenProvider:async()=> 'synthetic',fetchImpl:async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:String(input));
        assert.equal(url.origin,'https://qyapi.weixin.qq.com');
        if(url.pathname==='/cgi-bin/auth/getuserinfo'){
          const code=url.searchParams.get('code');
          assert.ok(code&&(directorySize?/^t43-staff-[0-8]$/u:/^t43-staff-[0-2]$/u).test(code));
          return Response.json({errcode:0,userid:'open-'+code});
        }
        assert.equal(url.pathname,'/cgi-bin/batch/userid_to_openuserid');
        const {userid_list:users}=JSON.parse(String(init?.body)) as {userid_list:string[]};
        return Response.json({errcode:0,open_userid_list:users.map(userid=>({userid,open_userid:'open-'+userid}))});
      }});
    return auth;
  };
  const file=join(dir,'grants.json'),bindingsFile=join(dir,'members.json');
  const replace=async(path:string,value:unknown)=>{
    await writeFile(path+'.tmp',JSON.stringify(value));await rename(path+'.tmp',path);
  };
  const validUntilEpochMs=String(Date.now()+3600000);
  let revision=0;
  const grant=(available=true,selectionFields=['PHONE','SEX'])=>replace(file,{
    schemaVersion:2,scope,validUntilEpochMs:available?validUntilEpochMs:String(Date.now()-1000),revision:++revision,
    departmentIds:settings.departmentIds,selectionFields,
  });
  let lastVersion='';
  const replaceBindings=async()=>{
    const snapshotVersion=lastVersion;assert.ok(snapshotVersion);
    await replace(bindingsFile,{schemaVersion:1,scope,snapshotVersion,validUntilEpochMs,
      mappingConfigHash:identityMapping.configHash,mappingProofRef:entry.proofRef,proofKind:entry.proofKind,
      bindings:automatic?[]:people.map(({person,employee,openUserId,memberUserId,active})=>({
        person,employee,openUserId,memberUserId:entry.identityMode==='VERIFIED_APP_OPENID'?null:memberUserId,employment:active?'ACTIVE':'INACTIVE',bindingState:'VERIFIED'}))});
  };
  const publish=async()=>{
    const prior=process.env.THIRD_STAFF_INFO_SYNC_KEY;
    try{
      process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-t43-worker';
      const snapshotVersion=await worker.runOnce();assert.ok(snapshotVersion);
      lastVersion=snapshotVersion;
      await replaceBindings();
      return snapshotVersion;
    }finally{
      if(prior===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;
      else process.env.THIRD_STAFF_INFO_SYNC_KEY=prior;
    }
  };
  const close=async()=>{try{await contactWorker?.close();await worker.close();await auth?.close();}finally{await rm(dir,{recursive:true,force:true});}};
  try{
    await mkdir(join(dir,'media'));
    await grant();
    await publish();
    const notifyFile=join(dir,'targets.json');
    const authorize=async(deniedOwners:string[]=[],valid=validUntilEpochMs,approvedScope=scope)=>replace(notifyFile+'.directory.json',{
      schemaVersion:2,manualDirectoryScope:approvedScope,validUntilEpochMs:valid,deniedOwners,
      mappingConfigHash:identityMapping.configHash,mappingProofRef:entry.proofRef,proofKind:entry.proofKind,
    });
    const notifications=automatic?createWorkbenchNotificationOptions({memberEntry:entry,
      appChannelAccountId:appNotifications.authority.channelAccountId,notificationBindingsFile:notifyFile},entryKey):{...appNotifications,enabled:true};
    const options:SuggestionSettings={...(localContacts?{contactCacheKeyFile:secretFile}:{}),scope,file,secret:'t43-synthetic-lookup-only',candidateSexDictionary:dictionary,
      selection:{...(automatic?{identityFile:secretFile}:{}),entry,reporterSecret:entryKey,fetchImpl,mapping:identityMapping,detailKey:()=> 'synthetic-t43-app',
        verifyMember:createApplicationMemberVerifier({accessTokenProvider:async()=> 'synthetic',fetchImpl}),
        settings:localContacts?{bindingsFile,contactSource:'LOCAL_CACHE',admissionEnabled:automatic||localContacts==='verified'}:{bindingsFile,contactSource:'PROVIDER_DETAIL',sexDictionary:dictionary,admissionEnabled:true},
        notifications}};
    const refreshSex=async()=>{
      const prior=process.env.THIRD_STAFF_INFO_SYNC_KEY;
      try{process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-t43-worker';await contactWorker?.runOnce();}
      finally{if(prior===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;else process.env.THIRD_STAFF_INFO_SYNC_KEY=prior;}
    };
    return {options,authorize,refreshSex,fetchImpl,mediaRoot:join(dir,'media'),people,state,hooks,grant,publish,replaceBindings,authentication,initialize:async()=>{assert.ok(auth);await auth.initialize();},close};
  }catch(error){await close();throw error;}
}
