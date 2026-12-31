import {initializeReporterSearch} from '../../app/server/src/manual-reporter-search.mjs';
import assert from 'node:assert/strict';
import {writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import type {PoolConfig} from 'pg';
import {createPostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {createReporterSelection} from '../../app/server/src/manual-reporter-selection.mjs';
import {createReporterSuggestions,parseSuggestionRequest,type SuggestionSettings} from '../../app/server/src/manual-reporter-suggestions.mjs';
import {createWorkbenchNotificationOptions} from '../../app/server/src/human-workbench-configuration.mjs';
import {createYxxDelegatedIdentityMapping} from '../../app/server/src/p2-g2-yixiaoxiu-delegated-identity.mjs';
import {validateYxxEntryConfig} from '../../app/server/src/p2-g2-yixiaoxiu-contract.mjs';
import {createApplicationMemberVerifier} from '../../app/server/src/wecom-application-member.mjs';
import {reporterScope} from '../../app/server/src/manual-reporter-directory.mjs';
import {candidateSexCodes} from '../../app/server/src/reporter-directory-fields.mjs';
import {entryConfig,entryKey} from './p2-g2-yixiaoxiu-fixture.mjs';

export async function checkManualReporterSelection(tmp:string,connection:PoolConfig,actor:string,other:string){
  const pool=createPostgresPool({...connection,max:1,connectionTimeoutMillis:2000});
  try{
    const entry=validateYxxEntryConfig({...entryConfig,identityMode:'VERIFIED_APP_OPENID'});
    assert.ok(entry.enabled);
    const scope=reporterScope({rootRef:'approved',departmentIds:['a','b']},entry.corpId,entry.agentId,entry.validationProfile);
    const version='1'.repeat(64),file=join(tmp,'selection-grants.json'),bindingsFile=join(tmp,'verified-pairs.json');
    const approved={person:'p1',employee:'employee1'},duplicate={person:'p2',employee:'employee2'};
    const validUntilEpochMs=String(Date.now()+180000);
    async function replace(path:string,value:unknown){
      await writeFile(path+'.new',JSON.stringify(value));await rename(path+'.new',path);
    }
    let revision=0;
    const grant=(selectionFields=['PHONE','SEX'])=>replace(file,{schemaVersion:2,scope,validUntilEpochMs,
      revision:++revision,departmentIds:['a','b'],selectionFields});
    await grant();
    await pool.query(`INSERT INTO directory.current_snapshot(source_scope,root_ref_hash,snapshot_version,
      department_count,member_count,membership_count,fetched_at) VALUES($1,repeat('a',64),$2,2,2,3,platform.local_now())`,[scope,version]);
    await pool.query(`INSERT INTO directory.department_current(source_scope,provider_department_id,name,depth,snapshot_version)
      VALUES($1,'a','甲科',0,$2),($1,'b','乙科',0,$2)`,[scope,version]);
    await pool.query(`INSERT INTO directory.member_current(source_scope,provider_user_id,employee_id,nickname,snapshot_version,fetched_at)
      VALUES($1,'p1','employee1','张明',$2,platform.local_now()),($1,'p2','employee2','张明',$2,platform.local_now())`,[scope,version]);
    await pool.query(`INSERT INTO directory.membership_current(source_scope,provider_user_id,provider_department_id,snapshot_version)
      VALUES($1,'p1','a',$2),($1,'p1','b',$2),($1,'p2','a',$2)`,[scope,version]);

    const reads:string[]=[];
    let onDetail:(()=>Promise<void>)|undefined,onFinalTarget:(()=>Promise<void>)|undefined;
    let memberStatus=1,phoneno:unknown='13800002222',sex:unknown='f',person='p1',employee='employee1';
    let checkedConnection=true;
    const fetchImpl:typeof fetch=async(input,init)=>{
      const path=new URL(input instanceof Request?input.url:String(input)).pathname;
      reads.push(path);
      checkedConnection&&=pool.idleCount===pool.totalCount&&pool.waitingCount===0;
      if(path==='/cgi-bin/user/get')return Response.json({errcode:0,status:memberStatus,userid:'approved-open',name:'张明'});
      if(path==='/8024/token/getToken')return Response.json({result:'TRUE',data:{token:'synthetic'}});
      if(path==='/8024/token/getUserInfo'){
        const params=new URLSearchParams(String(init?.body));assert.equal(params.get('uid'),'employee1');
        if(onDetail){const action=onDetail;onDetail=undefined;await action();}
        return Response.json({result:'TRUE',data:{user_id:person,employee_id:employee,nickname:'张明',phoneno,sex}});
      }
      throw Error('UNEXPECTED_TEST_LOOKUP');
    };
    const accessTokenProvider=async()=> 'synthetic';
    const mapping=await createYxxDelegatedIdentityMapping({config:entry,accessTokenProvider,fetchImpl});
    const link={...approved,openUserId:'approved-open',memberUserId:null,employment:'ACTIVE',bindingState:'VERIFIED'};
    const links={schemaVersion:1,scope,snapshotVersion:version,mappingConfigHash:mapping.configHash,mappingProofRef:entry.proofRef,
      proofKind:entry.proofKind,validUntilEpochMs,bindings:[link]};
    await replace(bindingsFile,links);
    const notifications=createWorkbenchNotificationOptions({memberEntry:entry,appChannelAccountId:'synthetic',notificationBindingsFile:'unused'},entryKey);
    let targets=0;
    const candidateSexDictionary={male:'M',female:'F'};
    const options:SuggestionSettings={scope,file,secret:'synthetic-search-secret',candidateSexDictionary,selection:{
      settings:{bindingsFile,contactSource:'PROVIDER_DETAIL' as const,sexDictionary:{male:'m',female:'f'}},
      entry,mapping,fetchImpl,reporterSecret:entryKey,detailKey:()=> 'detail-only',
      verifyMember:createApplicationMemberVerifier({accessTokenProvider,fetchImpl}),
      notifications:{...notifications,targetResolver:{localOnly:true,async resolveCurrentTarget(input){
        assert.equal(input.source_kind,'VERIFIED_MANUAL_REPORT');assert.equal(input.recipient,undefined);
        const result=await notifications.targetResolver.resolveCurrentTarget(input);
        if(++targets===2&&onFinalTarget){const action=onFinalTarget;onFinalTarget=undefined;await action();}
        return result;
      }}},
    }};
    await initializeReporterSearch(pool,scope);
    await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='p2'",[scope]);
    const lookup=createReporterSuggestions(options),select=createReporterSelection(options);assert.ok(select);
    let active=true;
    const guard=()=>({sql:active?'TRUE':'FALSE',values:[]});
    async function hint(name='甲科'){
      const page=await lookup(pool,actor,parseSuggestionRequest({q:'张明'}),guard);
      const group=page.groups.find(row=>row.department_name===name);
      assert.ok(group&&group.people[0]&&page.directory_version);
      const first=group.people[0];
      return {directory_version:page.directory_version,department_ref:group.department_ref,
        person_ref:first.person_ref,relationship_ref:first.relationship_ref};
    }
    const read=async(choice:Awaited<ReturnType<typeof hint>>,who=actor)=>{
      targets=0;return select(pool,who,choice,guard,new AbortController().signal);
    };
    const choice=await hint(),alternate=await hint('乙科');
    assert.equal(choice.person_ref,alternate.person_ref);assert.notEqual(choice.relationship_ref,alternate.relationship_ref);
    await assert.rejects(read({...choice,relationship_ref:alternate.relationship_ref}),{status:409});
    await assert.rejects(read({...choice,person_ref:'X'.repeat(43)}),{status:409});
    await assert.rejects(read(choice,other),{status:409});
    await replace(bindingsFile,{...links,scope:'another-application'});
    await assert.rejects(read(choice),{status:503});
    await replace(bindingsFile,{...links,bindings:[link,{...link,...duplicate}]});
    await assert.rejects(read(choice),{status:503});
    await replace(bindingsFile,{...links,bindings:[{...link,employment:'UNKNOWN'}]});
    assert.equal((await read(choice)).state,'UNBOUND');
    await replace(bindingsFile,links);assert.deepEqual(reads,[]);
    // An inactive colleague in the same department does not create ambiguity.
    // A second local search can finish with the only DB connection while the
    // single-person detail request is still outstanding.
    onDetail=async()=>{assert.deepEqual(await hint(),choice);};
    const complete=await read(choice);
    assert.equal(complete.state,'VERIFIED');assert.equal(complete.department_name,'甲科');
    assert.equal(complete.message_reachability,'UNKNOWN','application ownership alone is not a manual notification grant');
    assert.equal(complete.sex,'FEMALE');assert.equal(complete.phone,'13800002222');
    assert.deepEqual(reads,['/cgi-bin/user/get','/8024/token/getToken','/8024/token/getUserInfo','/cgi-bin/user/get']);
    assert.equal((await read(alternate)).department_name,'乙科');
    for(const invalid of [null,'not-a-phone',123]){
      phoneno=invalid;const result=await read(choice);
      assert.equal(result.sex,'FEMALE');assert.equal(result.state,'VERIFIED');assert.equal(result.phone_status,'MANUAL');assert.equal(result.phone,null);
    }
    phoneno='13800002222';sex='unlisted';assert.equal((await read(choice)).sex,null);
    sex='f';person='p2';await assert.rejects(read(choice),{status:409});person='p1';
    employee='employee2';await assert.rejects(read(choice),{status:409});employee='employee1';
    await grant(['SEX']);
    await assert.rejects(read(choice),{status:409});
    const restricted=await read(await hint());
    assert.equal(restricted.state,'VERIFIED');assert.equal(restricted.phone,null);
    assert.equal(restricted.phone_status,'NOT_AUTHORIZED');assert.equal(restricted.sex,'FEMALE');
    assert.doesNotMatch(JSON.stringify(restricted),/13800002222|approved-open|employee1/u);
    await grant(['PHONE']);const phoneOnly=await read(await hint());
    assert.equal(phoneOnly.sex,null);assert.equal(phoneOnly.phone,'13800002222');
    await grant([]);reads.length=0;
    const masked=await read(await hint());assert.equal(masked.state,'VERIFIED');assert.equal(masked.phone,null);
    assert.equal(masked.sex,null);assert.deepEqual(reads,['/cgi-bin/user/get']);
    await pool.query("UPDATE directory.member_current SET account_status='ACTIVE' WHERE source_scope=$1 AND provider_user_id='p2'",[scope]);
    await grant(['PHONE']);reads.length=0;
    await assert.rejects(read(await hint()),{status:409},'an ambiguous same-name selection cannot be forced by the client');
    assert.deepEqual(reads,[]);
    const codes=candidateSexCodes(candidateSexDictionary);assert.ok(codes);
    const names=async()=> (await lookup(pool,actor,parseSuggestionRequest({q:'张明',department:'甲科'}),guard)).groups[0]?.people;
    await pool.query(`UPDATE directory.member_current SET sex=CASE WHEN provider_user_id='p1' THEN $2 ELSE $3 END
      WHERE source_scope=$1`,[scope,codes.FEMALE,codes.MALE]);
    assert.ok((await names())?.every(p=>p.ambiguous&&!('sex' in p)),'the site field limit applies before selection too');
    await assert.rejects(read(await hint()),{status:409});
    await grant();
    assert.deepEqual((await names())?.map(p=>[p.sex,p.ambiguous]),[['FEMALE',false],['MALE',false]]);
    assert.equal((await read(await hint())).state,'VERIFIED');
    reads.length=0;
    for(const withheld of [null,codes.FEMALE,'MALE']){
      await pool.query("UPDATE directory.member_current SET sex=$2 WHERE source_scope=$1 AND provider_user_id='p2'",[scope,withheld]);
      const twins=await names();assert.equal(twins?.length,2);
      assert.ok(twins?.every(p=>p.ambiguous));
      if(withheld!==codes.FEMALE)assert.equal(twins?.[1]?.sex,undefined);
      await assert.rejects(read(await hint()),{status:409});
    }
    await pool.query("UPDATE directory.member_current SET sex=null WHERE source_scope=$1",[scope]);
    assert.deepEqual(reads,[],'an ambiguous pair cannot trigger a detail call');
    await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='p2'",[scope]);
    await grant();const current=await hint();
    await pool.query("UPDATE directory.member_current SET employee_id='EMPLOYEE1' WHERE source_scope=$1 AND provider_user_id='p2'",[scope]);
    await assert.rejects(read(current),{status:409});assert.deepEqual(reads,[]);
    await pool.query("UPDATE directory.member_current SET employee_id='employee2' WHERE source_scope=$1 AND provider_user_id='p2'",[scope]);
    onDetail=async()=>{memberStatus=2;};
    await assert.rejects(read(current),{status:403});memberStatus=1;
    onDetail=async()=>{active=false;};
    await assert.rejects(read(current),{status:403});active=true;
    onDetail=async()=>{await pool.query("DELETE FROM directory.membership_current WHERE source_scope=$1 AND provider_user_id='p1' AND provider_department_id='a'",[scope]);};
    await assert.rejects(read(current),{status:409});
    await pool.query("INSERT INTO directory.membership_current(source_scope,provider_user_id,provider_department_id,snapshot_version) VALUES($1,'p1','a',$2)",[scope,version]);
    onDetail=()=>replace(bindingsFile,{...links,bindings:[]});
    await assert.rejects(read(current),{status:403});await replace(bindingsFile,links);
    onDetail=()=>grant(['SEX']);await assert.rejects(read(current),{status:403});
    await grant();const latest=await hint();
    onFinalTarget=async()=>{await pool.query("UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1",[actor]);};
    await assert.rejects(read(latest),{status:403});
    await pool.query("UPDATE pilot_ticket.pilot_principal SET is_active=true WHERE id=$1",[actor]);
    assert.equal((await read(latest)).state,'VERIFIED');
    assert.ok(checkedConnection,'provider calls must release the only client');
    assert.equal(pool.totalCount,pool.idleCount);
  }finally{await pool.end();}
}
