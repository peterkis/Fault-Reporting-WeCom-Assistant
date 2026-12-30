import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {migrateTicketReporterSex} from '../../app/server/scripts/ticket-reporter-sex-migrate.mjs';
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
};

// Use the very same delegated identities as the two OAuth users of the full
// service fixture. Only provider responses are synthetic. Worker publication,
// permissions, name queries, admission, member access and the Core are real.
export async function installManualDirectory({pool,databaseUrl,principals,memberConfig,identityMapping,appNotifications}:Setup){
  const entry=validateYxxEntryConfig(memberConfig);
  assert.ok(entry.enabled&&entry.validationProfile==='ISOLATED_TEST');
  const migration={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply' as const};
  await migrateTicketReporterSex(migration);
  await migrateReporterSearch(migration);
  await migrateManualReporterContact(migration);
  const {corpId,agentId,validationProfile}=entry;
  const dictionary={male:'m',female:'f'};
  const settings={corpId,agentId,validationProfile,rootRef:'t43-approved',departmentIds:['ward','clinic'],
    candidateSexDictionary:dictionary,pinyinEnabled:true};
  const scope=reporterScope(settings,corpId,agentId,validationProfile);
  const people=[
    {person:'pa',employee:'ea',openUserId:'t43-open-A',memberUserId:'synthetic-A',name:'张明',sex:'f',phone:'13800000011',active:true},
    {person:'pb',employee:'eb',openUserId:'t43-open-B',memberUserId:'synthetic-B',name:'李华',sex:'m',phone:'',active:true},
  ];
  const state={ward:'心内科',clinic:'门诊部',failed:false,treeCalls:0,detailCalls:0,memberCalls:0};
  const hooks:{beforeDetail?:(employee:string)=>Promise<void>}={};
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
      if(state.failed)return Response.json({result:'FALSE'});
      const users=people.map(p=>({user_id:p.person,tuishiben_id:p.employee,nickname:p.name,sex:p.sex}));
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
  const worker=createReporterDirectorySync(pool,settings,fetchImpl);
  let auth:ReturnType<typeof createWeComWorkbenchAuthentication>|undefined;
  const authentication=(publicOrigin:string)=>{
    auth=createWeComWorkbenchAuthentication({pool,publicOrigin,corpId,agentId,identityHashKey:'synthetic-t43-workbench-login-key',
      accessTokenProvider:async()=> 'synthetic',fetchImpl:async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:String(input));
        assert.equal(url.origin,'https://qyapi.weixin.qq.com');
        if(url.pathname==='/cgi-bin/auth/getuserinfo'){
          const code=url.searchParams.get('code');
          assert.ok(code&&/^t43-staff-[0-2]$/u.test(code));
          return Response.json({errcode:0,userid:'open-'+code});
        }
        assert.equal(url.pathname,'/cgi-bin/batch/userid_to_openuserid');
        const {userid_list:users}=JSON.parse(String(init?.body)) as {userid_list:string[]};
        return Response.json({errcode:0,open_userid_list:users.map(userid=>({userid,open_userid:'open-'+userid}))});
      }});
    return auth;
  };
  const dir=await mkdtemp(join(tmpdir(),'t43-approved-'));
  const file=join(dir,'grants.json'),bindingsFile=join(dir,'members.json');
  const replace=async(path:string,value:unknown)=>{
    await writeFile(path+'.tmp',JSON.stringify(value));await rename(path+'.tmp',path);
  };
  const validUntilEpochMs=String(Date.now()+3600000);
  let revision=0;
  const grant=(staff=principals,selectionFields=['PHONE','SEX'],candidateSex=true)=>replace(file,{
    schemaVersion:1,scope,validUntilEpochMs,revision:++revision,
    grants:staff.map(principalId=>({principalId,departmentIds:settings.departmentIds,selectionFields,candidateSex})),
  });
  let lastVersion='';
  const replaceBindings=async()=>{
    const snapshotVersion=lastVersion;assert.ok(snapshotVersion);
    await replace(bindingsFile,{schemaVersion:1,scope,snapshotVersion,validUntilEpochMs,
      mappingConfigHash:identityMapping.configHash,mappingProofRef:entry.proofRef,proofKind:entry.proofKind,
      bindings:people.map(({person,employee,openUserId,memberUserId,active})=>({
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
  const close=async()=>{try{await worker.close();await auth?.close();}finally{await rm(dir,{recursive:true,force:true});}};
  try{
    await mkdir(join(dir,'media'));
    await grant();
    await publish();
    const options:SuggestionSettings={scope,file,secret:'t43-synthetic-lookup-only',pinyinEnabled:true,candidateSexDictionary:dictionary,
      selection:{entry,reporterSecret:entryKey,fetchImpl,mapping:identityMapping,detailKey:()=> 'synthetic-t43-app',
        verifyMember:createApplicationMemberVerifier({accessTokenProvider:async()=> 'synthetic',fetchImpl}),
        settings:{bindingsFile,phoneEnabled:true,sexDictionary:dictionary,admissionEnabled:true},
        notifications:{...appNotifications,enabled:true}}};
    return {options,mediaRoot:join(dir,'media'),people,state,hooks,grant,publish,replaceBindings,authentication,initialize:async()=>{assert.ok(auth);await auth.initialize();},close};
  }catch(error){await close();throw error;}
}
