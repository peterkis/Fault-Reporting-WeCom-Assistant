import {initializeReporterSearch} from '../../app/server/src/manual-reporter-search.mjs';
import {migrateReporterSearch} from '../../app/server/scripts/manual-reporter-search-migrate.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import type {DirectoryManualReportCommand,ReporterDirectoryDetails} from '../../contracts/workbench_reporter_candidates_contracts.js';
import type {PostgresPool} from '../../app/server/src/platform/postgres-pool.mjs';
import {reporterScope} from '../../app/server/src/manual-reporter-directory.mjs';
import {createYxxDelegatedIdentityMapping} from '../../app/server/src/p2-g2-yixiaoxiu-delegated-identity.mjs';
import {createApplicationMemberVerifier} from '../../app/server/src/wecom-application-member.mjs';
import {createWorkbenchNotificationOptions} from '../../app/server/src/human-workbench-configuration.mjs';
import {createReporterSelection} from '../../app/server/src/manual-reporter-selection.mjs';
import type {SuggestionSettings} from '../../app/server/src/manual-reporter-suggestions.mjs';
import {migrateTicketReporterSex} from '../../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {migrateManualReporterContact} from '../../app/server/scripts/manual-reporter-contact-migrate.mjs';
import {workbenchTestSettings} from './human-workbench-test-settings.mjs';
import {withWeb01Fixture} from './web01-workbench-fixture.mjs';

type Json=Record<string,unknown>;
type Request=(path:string,body?:object)=>Promise<{status:number;body:Json}>;
type Choice=Extract<ReporterDirectoryDetails,{state:'VERIFIED'}>;
function requireChoice(value:Json):asserts value is Json&Choice{
  assert.equal(value.state,'VERIFIED');
  for(const key of ['directory_version','department_ref','person_ref','relationship_ref','selection_ref','contact_version']){
    assert.equal(typeof value[key],'string');assert.match(String(value[key]),/^[\w-]{43}$/u);
  }
}
type Fixture={pool:PostgresPool;databaseUrl:string;backendOrigin:string;origin:string;principals:{id:string}[];
  cookies:string[];sessionId:string;browserCookies:{name:string;value:string}[]};
interface Controls {
  phone:string|null;calls:number;rebound:boolean;reachable:boolean;
  onDetail:(()=>Promise<void>)|null;
}
interface DirectorySetup extends Fixture {
  actor:string;scope:string;request:Request;pick:(name?:string)=>Promise<Choice>;
  publish:(version:string,department?:string)=>Promise<void>;grant:(allow:boolean)=>Promise<void>;
  updateLinks:()=>Promise<void>;controls:Controls;options:SuggestionSettings;
}
export function fromReporterChoice(choice:Choice,edits:Partial<DirectoryManualReportCommand['reporter']>={}):DirectoryManualReportCommand['reporter']{
  const {directory_version,person_ref,department_ref,relationship_ref,selection_ref,contact_version}=choice;
  return {verification:'DIRECTORY_SELECTION',directory_version,person_ref,department_ref,relationship_ref,selection_ref,
    contact_version,contact:choice.phone??'2233',department:choice.department_name,contact_edited:false,...edits};
}
export function directoryCommand(choice:Choice):DirectoryManualReportCommand{
  return {schema_version:2,client_command_id:randomUUID(),source:'PHONE',description:'合成经核实代录：打印机无法打印',
    location:{text:null,unknown:true},reporter:fromReporterChoice(choice)};
}
async function replace(file:string,data:unknown){
  await writeFile(file+'.new',JSON.stringify(data));await rename(file+'.new',file);
}
export async function withDirectoryAdmissionFixture(run:(f:DirectorySetup)=>Promise<void>,
  extra:{ticketSelfHandlingEnabled?:boolean;workbenchManualReviewEnabled?:boolean;workbenchReviewResolveAndStartEnabled?:boolean}={}){
  const tmp=await mkdtemp(join(tmpdir(),'mrd11-'));
  try{
    const f=workbenchTestSettings(tmp),entry={...f.settings.memberEntry,identityMode:'VERIFIED_APP_OPENID' as const};
    const reporterSecret=f.env.P2_016_REPORTER_HMAC_SECRET;assert.ok(reporterSecret);
    const controls:Controls={phone:'13800001111',calls:0,rebound:false,reachable:true,onDetail:null};
    const fetchImpl:typeof fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      if(url.origin==='https://qyapi.weixin.qq.com'){
        if(url.pathname==='/cgi-bin/batch/userid_to_openuserid'){
          assert.deepEqual(JSON.parse(String(init?.body)),{userid_list:['synthetic-A']});
          return Response.json({errcode:0,open_userid_list:[{userid:'synthetic-A',open_userid:'app-original'}]});
        }
        assert.equal(url.pathname,'/cgi-bin/user/get');
        const userid=url.searchParams.get('userid');
        assert.ok(userid==='app-original'||userid==='app-direct');
        return Response.json({errcode:0,status:1,userid,name:userid==='app-original'?'张明':'李宁'});
      }
      assert.equal(url.origin,'https://rd-api.mobimedical.cn');
      if(url.pathname==='/8024/token/getToken')return Response.json({result:'TRUE',data:{token:'test-detail-token'}});
      assert.equal(url.pathname,'/8024/token/getUserInfo');controls.calls++;
      if(controls.onDetail){const action=controls.onDetail;controls.onDetail=null;await action();}
      const uid=new URLSearchParams(String(init?.body)).get('uid');
      assert.ok(uid==='badge-1'||uid==='badge-2');
      return Response.json({result:'TRUE',data:uid==='badge-1'
        ?{user_id:'p1',employee_id:uid,nickname:'张明',sex:'M',phoneno:controls.phone}
        :{user_id:'p2',employee_id:uid,nickname:'李宁',sex:'F',phoneno:null}});
    };
    const accessTokenProvider=async()=>'synthetic-app-token';
    const mapping=await createYxxDelegatedIdentityMapping({config:entry,accessTokenProvider,fetchImpl});
    const notifications=createWorkbenchNotificationOptions({...f.settings,memberEntry:entry},reporterSecret);
    const file=join(tmp,'authorized.json'),bindingsFile=join(tmp,'binding.json');
    const scope=reporterScope({rootRef:'approved',departmentIds:['a']},entry.corpId,entry.agentId,entry.validationProfile);
    const options:SuggestionSettings={scope,file,secret:'synthetic-reporter-search-secret',selection:{
      settings:{bindingsFile,contactSource:'PROVIDER_DETAIL' as const,sexDictionary:{male:'M',female:'F'},admissionEnabled:true},entry,mapping,
      verifyMember:createApplicationMemberVerifier({accessTokenProvider,fetchImpl}),reporterSecret,detailKey:()=> 'test-detail',fetchImpl,notifications}};
    await withWeb01Fixture(async(context:Fixture)=>{
      const {databaseUrl,pool,principals,backendOrigin,origin,cookies}=context;
      const actor=principals[0]?.id,cookie=cookies[0];assert.ok(actor&&cookie);
      const db={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1)};
      await migrateTicketReporterSex({...db,mode:'apply'});
      await migrateReporterSearch({...db,mode:'apply'});
      assert.equal((await migrateManualReporterContact(db)).status,'PENDING');
      await assert.rejects(migrateManualReporterContact({...db,mode:'apply',expectedDatabase:'wrong_target'}),/WRONG_DATABASE/u);
      const results=await Promise.all([1,2].map(()=>migrateManualReporterContact({...db,mode:'apply'})));
      assert.deepEqual(results.map(item=>item.status).sort(),['APPLIED','NOOP_ALREADY_APPLIED']);
      assert.equal((await migrateManualReporterContact(db)).status,'NOOP_ALREADY_APPLIED');
      const validUntilEpochMs=String(Date.now()+3_600_000);
      let snapshotVersion='a'.repeat(64),revision=0;
      const grant=(allow:boolean)=>replace(file,{schemaVersion:1,scope,revision:++revision,validUntilEpochMs,
        grants:allow?[{principalId:actor,departmentIds:['a'],selectionFields:['PHONE','SEX']}]:[]});
      const updateLinks=async()=>{
        const listed=f.bindings.members[0];assert.ok(listed);
        listed.messageReachability=controls.reachable?'REACHABLE':'UNREACHABLE';
        f.save();
        await replace(bindingsFile,{schemaVersion:1,scope,snapshotVersion,mappingConfigHash:mapping.configHash,
          mappingProofRef:entry.proofRef,proofKind:entry.proofKind,validUntilEpochMs,bindings:[
            {person:'p1',employee:'badge-1',openUserId:controls.rebound?'app-other':'app-original',
              memberUserId:controls.rebound?null:'synthetic-A',employment:'ACTIVE',bindingState:'VERIFIED'},
            {person:'p2',employee:'badge-2',openUserId:'app-direct',memberUserId:null,employment:'ACTIVE',bindingState:'VERIFIED'},
          ]});
      };
      const publish=async(version:string,department='合成科室')=>{
        snapshotVersion=version.repeat(64);
        await pool.query(`INSERT INTO directory.current_snapshot(source_scope,snapshot_version,root_ref_hash,department_count,member_count,membership_count,fetched_at)
          VALUES($1,$2,repeat('f',64),1,2,2,platform.local_now()) ON CONFLICT(source_scope) DO UPDATE SET snapshot_version=$2`,[scope,snapshotVersion]);
        await pool.query(`INSERT INTO directory.department_current(source_scope,snapshot_version,provider_department_id,name,depth)
          VALUES($1,$2,'a',$3,0) ON CONFLICT(source_scope,provider_department_id) DO UPDATE SET snapshot_version=$2,name=$3`,
          [scope,snapshotVersion,department]);
        await pool.query(`INSERT INTO directory.member_current(source_scope,snapshot_version,provider_user_id,employee_id,nickname,fetched_at)
          VALUES($1,$2,'p1','badge-1','张明',platform.local_now()),($1,$2,'p2','badge-2','李宁',platform.local_now())
          ON CONFLICT(source_scope,provider_user_id) DO UPDATE SET snapshot_version=$2`,[scope,snapshotVersion]);
        await pool.query(`INSERT INTO directory.membership_current(source_scope,snapshot_version,provider_user_id,provider_department_id)
          VALUES($1,$2,'p1','a'),($1,$2,'p2','a')
          ON CONFLICT(source_scope,provider_user_id,provider_department_id) DO UPDATE SET snapshot_version=$2`,[scope,snapshotVersion]);
        await initializeReporterSearch(pool,scope);
        await updateLinks();
      };
      await grant(true);await publish('a');
      const bootstrap=await fetch(backendOrigin+'/api/lifecycle/bootstrap',{headers:{cookie}});
      assert.equal(bootstrap.status,200);
      const csrf=(await bootstrap.json() as {csrf_token:string}).csrf_token;
      const request:Request=async(path,body)=>{
        const command=body&&'client_command_id' in body?String(body.client_command_id):null;
        const response=await fetch(backendOrigin+'/api/workbench/'+path,{headers:{cookie,origin,
          'content-type':'application/json','x-csrf-token':csrf,...(command?{'idempotency-key':command}:{})},
          ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
        assert.equal(response.headers.get('cache-control'),'no-store');
        return {status:response.status,body:await response.json() as Json};
      };
      const pick=async(name='张明')=>{
        const result=await request('reporter-directory/suggestions',{q:name});
        assert.equal(result.status,200);
        const [{department_ref,people}]=result.body.groups as [{department_ref:string;people:[{person_ref:string;relationship_ref:string}]}];
        const {person_ref,relationship_ref}=people[0];
        const selected=await request('reporter-directory/selection',{directory_version:result.body.directory_version,
          department_ref,person_ref,relationship_ref});
        assert.equal(selected.status,200,JSON.stringify(selected.body.error));requireChoice(selected.body);
        return selected.body;
      };
      await run({...context,actor,options,scope,request,pick,publish,grant,updateLinks,controls});
    },{...extra,workbenchManualReportsEnabled:true,workbenchManualReportDraftRecoveryEnabled:true,
      realWorkbenchAuthentication:true,reporterSuggestions:options});
  }finally{await rm(tmp,{recursive:true,force:true});}
}

export async function checkDirectoryAdmission(){
  await withDirectoryAdmissionFixture(async({pool,actor,request,pick,controls,publish,updateLinks,grant,options,scope})=>{
    assert.equal((await request('reports/capabilities')).body.reporter_directory_admission_enabled,true);
    const first=await pick();assert.match(first.contact_version,/^[\w-]{43}$/u);
    const command=directoryCommand(first);
    const original={directory_version:first.directory_version,department_ref:first.department_ref,person_ref:first.person_ref,
      relationship_ref:first.relationship_ref,selection_ref:first.selection_ref};
    const service=createReporterSelection(options);assert.ok(service);
    await publish('b');
    const access=await service.authorizeSaved(pool,actor,original,()=>({sql:'TRUE',values:[]}));
    assert.ok(access.phone_allowed&&access.sex_allowed);assert.equal(controls.calls,1);
    for(const injection of [{openUserId:'borrowed'},{sex:'FEMALE'},{name:'冒名'},{binding:'forged'}])
      assert.equal((await request('reports',{...command,reporter:{...command.reporter,...injection}})).status,400);
    const responses=await Promise.all([request('reports',command),request('reports',command)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,202],JSON.stringify(responses.map(r=>r.body.error)));
    const accepted=responses.find(r=>r.status===202)?.body;assert.ok(accepted);
    assert.equal(accepted.reporter_verification,'VERIFIED');assert.equal(accepted.notification_eligibility,'ELIGIBLE');
    assert.equal(accepted.source,'PHONE');assert.ok(accepted.ticket);
    assert.equal(controls.calls,2);
    const read=async(id:string)=>request('reports/commands/'+id);
    assert.deepEqual((await read(command.client_command_id)).body.result,{...accepted,replayed:true});
    const facts=async(id:unknown)=>(await pool.query(`SELECT i.manual_report_snapshot AS public,
      i.manual_actor_principal_id AS actor,i.manual_reporter_verification->'proof'->>'verification_method' AS method,
      c.contact,c.contact_source,c.contact_edited,c.report_department,c.directory_department,c.snapshot_version,
      c.owner_hash,c.application_member_id,c.reporter_sex,p.reporter_sex AS ticket_sex,j.reporter_identity_hash AS journey_owner
      FROM intake.service_intake i JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id
      JOIN intake.contact_journey j ON j.origin_intake_id=i.id
      JOIN intake.ticket_reporter_profile p ON p.source_intake_id=i.id WHERE i.id=$1`,[id])).rows[0];
    const phone=await facts(accepted.intake_id);assert.ok(phone);
    assert.equal(phone.actor,actor);assert.equal(phone.contact,first.phone);assert.equal(phone.contact_source,'DIRECTORY');
    assert.equal(phone.owner_hash,access.owner_hash);assert.equal(phone.journey_owner,access.owner_hash);
    assert.equal(phone.snapshot_version,'b'.repeat(64));assert.equal(phone.method,'VERIFIED_DELEGATED_MAPPING');
    assert.equal(phone.ticket_sex,'MALE');assert.equal(phone.reporter_sex,'MALE');
    assert.doesNotMatch(JSON.stringify([phone.public,accepted]),/13800001111|app-original|selection_ref|scopeHash|proof|MALE|employee|badge/u);
    for(const changed of [{source:'ON_SITE'},{reporter:{...command.reporter,contact:'7700'}},{reporter:{...command.reporter,person_ref:'X'.repeat(43)}}]){
      const reused=await request('reports',{...command,...changed});
      assert.equal(reused.status,409);assert.equal((reused.body.error as Json).code,'P2_016_COMMAND_CONFLICT');
    }
    controls.phone='13900002222';controls.reachable=false;await publish('c','门诊新科室');
    const replay=await request('reports',command);
    assert.equal(replay.status,200);assert.equal(controls.calls,2);
    assert.deepEqual(replay.body,{...accepted,replayed:true});
    const onsite={...directoryCommand(first),source:'ON_SITE',reporter:fromReporterChoice(first,{contact:'2301',department:'门诊一楼',contact_edited:true})};
    const diff=await request('reports',onsite);
    assert.equal(diff.status,409);assert.equal(diff.body.accepted,false);assert.equal((diff.body.error as Json).code,'P2_016_REPORTER_CONTACT_CHANGED');
    assert.equal((await read(onsite.client_command_id)).body.state,'UNKNOWN');
    const latest=diff.body.current as Choice;
    assert.equal(latest.phone,controls.phone);assert.equal(latest.department_name,'门诊新科室');
    const confirmed=await request('reports',{...onsite,reporter:fromReporterChoice(latest,{contact:'2301',department:'门诊一楼',contact_edited:true})});
    assert.equal(confirmed.status,202);assert.equal(confirmed.body.source,'ON_SITE');
    assert.equal(confirmed.body.manual_contact_required,true);assert.equal(confirmed.body.notification_eligibility,'NOT_REACHABLE');
    const onsiteFacts=await facts(confirmed.body.intake_id);assert.ok(onsiteFacts);
    assert.equal(onsiteFacts.contact,'2301');assert.equal(onsiteFacts.contact_edited,true);
    assert.equal(onsiteFacts.report_department,'门诊一楼');assert.equal(onsiteFacts.directory_department,'门诊新科室');
    assert.equal(onsiteFacts.owner_hash,phone.owner_hash);assert.equal(onsiteFacts.application_member_id,'app-original');
    assert.equal((await facts(accepted.intake_id))?.contact,'13800001111');
    controls.rebound=true;await updateLinks();
    assert.equal((await request('reports',directoryCommand(latest))).status,409);
    assert.equal((await read(command.client_command_id)).status,409);
    controls.rebound=false;await updateLinks();
    const unlisted=await pick('李宁'),fresh=directoryCommand(unlisted);
    assert.equal(unlisted.phone,null);assert.equal(unlisted.sex,'FEMALE');
    await pool.query(`CREATE FUNCTION workbench_reporter.fail_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='SYNTHETIC_STORAGE_CONFLICT'; END $$;
      CREATE TRIGGER temporary_failure BEFORE INSERT ON intake.service_intake FOR EACH ROW EXECUTE FUNCTION workbench_reporter.fail_test()`);
    const failed=await request('reports',fresh);
    assert.equal(failed.status,503);assert.equal((failed.body.error as Json).retryable,true);
    assert.equal((await read(fresh.client_command_id)).body.state,'UNKNOWN');
    await pool.query('DROP TRIGGER temporary_failure ON intake.service_intake;DROP FUNCTION workbench_reporter.fail_test()');
    const retry=await request('reports',fresh);
    assert.equal(retry.status,202);const direct=await facts(retry.body.intake_id);assert.ok(direct);
    assert.equal(direct.method,'VERIFIED_APP_OPENID');assert.equal(direct.contact,'2233');
    assert.equal(direct.contact_source,'MANUAL');assert.equal(direct.ticket_sex,'FEMALE');
    assert.notEqual(direct.owner_hash,phone.owner_hash);
    // Pause after all remote checks and receipt acquisition. Revoking the
    // selected employee now must abort even the provisional receipt.
    await pool.query(`CREATE FUNCTION workbench_reporter.pause_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock(329,110);RETURN NEW;END $$;
      CREATE TRIGGER pause_test BEFORE INSERT ON intake.service_intake FOR EACH ROW EXECUTE FUNCTION workbench_reporter.pause_test()`);
    const blocker=await pool.connect(),waiting=directoryCommand(latest);
    let inProgress:ReturnType<Request>|undefined;
    try{
      await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(329,110)');
      inProgress=request('reports',waiting);
      const end=performance.now()+10000;
      const paused=async()=>Boolean((await pool.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory'
        AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=329 AND objid=110 AND NOT granted`)).rowCount);
      while(!await paused()&&performance.now()<end)await delay(10);
      assert.ok(await paused());
      await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='p1'",[scope]);
    }finally{await blocker.query('ROLLBACK');blocker.release();}
    assert.ok(inProgress);
    assert.equal((await inProgress).status,409);
    assert.equal((await read(waiting.client_command_id)).body.state,'UNKNOWN');
    await pool.query('DROP TRIGGER pause_test ON intake.service_intake;DROP FUNCTION workbench_reporter.pause_test()');
    await pool.query("UPDATE directory.member_current SET account_status='UNKNOWN' WHERE source_scope=$1 AND provider_user_id='p1'",[scope]);
    controls.onDetail=()=>grant(false);
    const denied=await request('reports',directoryCommand(latest));assert.equal(denied.status,403);
    assert.equal((await read(command.client_command_id)).status,403);
    assert.equal((await pool.query('SELECT 1 FROM workbench_reporter.manual_report_contact')).rowCount,3);
    assert.equal((await pool.query("SELECT 1 FROM pilot_ticket.ticket_command_receipt WHERE command_type='WORKBENCH_MANUAL_REPORT' AND state='FAILED'")).rowCount,0);
    const hand={...directoryCommand(latest),schema_version:1,reporter:{verification:'UNVERIFIED',name:'手填报修人',contact:'2008',department:null}};
    const manual=await request('reports',hand);assert.equal(manual.status,202);
    assert.equal(manual.body.reporter_verification,'UNVERIFIED');assert.equal(manual.body.external_notification,false);
    assert.equal((await read(hand.client_command_id)).body.state,'COMMITTED');
  });
}
