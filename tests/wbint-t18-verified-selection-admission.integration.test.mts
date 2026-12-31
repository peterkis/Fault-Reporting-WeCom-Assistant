// NEXT_FIRST_NOT_RUN. Original external e3a05f9 source is separately preserved.
// Only the legal configured authority envelope/version/time were aligned; original
// public202/minimal13field/CoreQUEUED/originalUUID READ ACK assertions remain.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {withWeb01Fixture} from './helpers/web01-workbench-fixture.mjs';
import {withT43Fixture} from './helpers/t43-full-service-fixture.mjs';
import {get} from './helpers/t43-service-actions.mjs';
import {chooseReporter} from './helpers/t43-manual-directory.mjs';
import {entryKey,entryConfig} from './helpers/p2-g2-yixiaoxiu-fixture.mjs';
import {checkDirectoryAdmission,withDirectoryAdmissionFixture} from './helpers/manual-directory-admission.mjs';
import {hashP2016,P2016_ERROR_CODES,transactionP2016} from '../app/server/src/p2-016-domain-contracts.mjs';
import {WORKBENCH_ERROR_CODES,WorkbenchError} from '../app/server/src/p2-006-workbench-query.mjs';
import {formatEpochMsToShanghaiLocal} from '../app/server/src/platform/time-contract.mjs';
import {PostgresBoundaryError} from '../app/server/src/platform/postgres-pool.mjs';
import type {PostgresPool} from '../app/server/src/platform/postgres-pool.mjs';
interface Fixture {origin:string;databaseUrl:string;cookies:string[];principals:{id:string}[];pool:PostgresPool}
function object(value:unknown):Record<string,unknown>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value));return value as Record<string,unknown>;}
function string(value:unknown):string{assert.equal(typeof value,'string');if(typeof value!=='string')throw Error('EXPECTED_STRING');return value;}
test('MRD-11 verified directory admission keeps one owner, one intent and a private callback record',checkDirectoryAdmission);

test('MRD-23 draft access checks the original relationship locally without reading either provider or admitting a report',async()=>{
  await withDirectoryAdmissionFixture(async f=>{
    const picked=await f.pick(),calls=f.controls.calls;
    const {directory_version,person_ref,department_ref,relationship_ref,selection_ref}=picked;
    const choice={directory_version,person_ref,department_ref,relationship_ref,selection_ref};
    const check=(body:object)=>f.request('reporter-directory/draft-access',body);
    const initial=await check(choice);
    assert.equal(initial.status,200);
    assert.deepEqual(initial.body,{phone_allowed:true,sex_allowed:true});
    assert.equal((await check({...choice,phone:'110'})).status,400);
    assert.equal((await check({...choice,selection_ref:'x'.repeat(43)})).status,409);
    await f.publish('b','合成调岗点');
    assert.deepEqual((await check(choice)).body,initial.body);
    f.controls.rebound=true;await f.updateLinks();
    assert.equal((await check(choice)).status,409);
    await f.grant(false);
    assert.equal((await check(choice)).status,403);
    assert.equal(f.controls.calls,calls);
    assert.equal((await f.pool.query("SELECT 1 FROM intake.service_intake WHERE source_provider='STAFF_MANUAL_REPORT'")).rowCount,0);
  });
});
test('MRD-11/27 authorized phonetic group, corrected callback and original OAuth owner survive a real Worker refresh',
 {timeout:240000},()=>withT43Fixture(async f=>{
  const client=f.staff[0],directory=f.directory;
  assert.ok(client&&directory);
  const caps=await get(client,'/api/workbench/reports/capabilities');
  assert.equal(caps.reporter_directory_admission_enabled,true);
  const selection=await chooseReporter(client);
  assert.equal(selection.page.groups.length,2);
  assert.ok(selection.page.groups.every(group=>group.people[0]?.sex==='FEMALE'));
  assert.doesNotMatch(JSON.stringify(selection.page),/t43-open|138000|synthetic-A|employee|phone/u);
  assert.equal(selection.member.phone,'13800000011');
  assert.equal(selection.member.message_reachability,'REACHABLE');
  assert.equal(directory.state.treeCalls,1);assert.equal(directory.state.detailCalls,1);
  directory.state.clinic='门诊办公室';
  await directory.publish();
  const path='/api/workbench/reports',command={
    schema_version:2,client_command_id:randomUUID(),source:'PHONE',description:'合成门诊电话打印机打印不了。',
    location:{text:'值班室',unknown:false},
    reporter:{...selection.reporter,department:'本次借调科室',contact:'8002',contact_edited:true},
  };
  const response=await client.post(path,command);
  assert.equal(response.status,202,response.raw);
  const original=await f.intake(string(response.body.intake_id));assert.ok(original.ticketId);
  assert.equal(directory.state.treeCalls,2);
  assert.equal(directory.state.detailCalls,2,'fresh verification at admission');
  assert.equal((await client.post(path,command)).status,200);
  const receipt=await client.get(path+'/commands/'+command.client_command_id);
  assert.equal(receipt.status,200,receipt.raw);
  const colleague=f.staff[1];assert.ok(colleague);
  const hidden=await colleague.get(path+'/commands/'+command.client_command_id);
  assert.equal(hidden.status,200);assert.equal(hidden.body.state,'UNKNOWN');
  assert.doesNotMatch(hidden.raw,/intake_id|ticket_no|selection_ref/);
  const forged=await colleague.post(path,{...command,client_command_id:randomUUID()});
  assert.ok([403,409].includes(forged.status),forged.raw);
  assert.doesNotMatch(response.raw+receipt.raw,/138000|8002|selection_ref|person_ref|synthetic-A|t43-open-A|FEMALE/u);
  const expectedOwner=createHmac('sha256',entryKey).update(JSON.stringify(['member',entryConfig.corpId,entryConfig.agentId,'synthetic-A'])).digest('hex');
  const result=await f.pool.query(`SELECT i.manual_actor_principal_id::text AS actor,i.manual_report_snapshot->>'source' AS source,
      j.reporter_identity_hash AS owner,c.directory_department,c.report_department,c.contact,c.contact_source,
      p.reporter_sex,p.sex_source,(i.manual_report_snapshot::text LIKE '%8002%') AS contact_in_public
    FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id
    JOIN workbench_reporter.manual_report_contact c ON c.intake_id=i.id
    JOIN intake.ticket_reporter_profile p ON p.source_intake_id=i.id AND p.ticket_id=j.linked_ticket_id
    WHERE i.source_provider='STAFF_MANUAL_REPORT' AND i.source_channel='MANUAL'`);
  assert.deepEqual(result.rows,[{actor:f.principals[0],source:'PHONE',owner:expectedOwner,directory_department:'心内科',
    report_department:'本次借调科室',contact:'8002',contact_source:'MANUAL',reporter_sex:'FEMALE',sex_source:'REPORT_SNAPSHOT',contact_in_public:false}]);
  assert.equal(directory.people[0]?.phone,'13800000011');
  assert.equal(f.senderCalls.length,0);
  directory.state.failed=true;
  await assert.rejects(directory.publish(),/REPORTER_DIRECTORY_SYNC_FAILED/u);
  const older=await client.post('/api/workbench/reporter-directory/suggestions',{q:'张m'});
  assert.equal(older.status,200,older.raw);assert.equal(older.body.stale,true);assert.ok(older.body.last_success_at);
  directory.state.failed=false;
  await directory.publish();
  const latest=await client.post('/api/workbench/reporter-directory/suggestions',{q:'张m'});
  assert.equal(latest.status,200,latest.raw);assert.equal(latest.body.stale,undefined);
  assert.deepEqual(latest.body.groups,older.body.groups);
 },{reporterDirectory:true}));

test('verified local admissions preserve authorized cached sex, defer pending results and never infer a denied field',{timeout:120000},async()=>{
  await withT43Fixture(async f=>{
    const staff=f.staff[0],directory=f.directory;
    assert.ok(staff&&directory);
    const path='/api/workbench/reports';
    const stored=async(id:unknown)=>(await f.pool.query(`SELECT c.reporter_sex contact,p.reporter_sex profile
      FROM workbench_reporter.manual_report_contact c JOIN intake.ticket_reporter_profile p ON c.intake_id=p.source_intake_id
      WHERE c.intake_id=$1`,[id])).rows[0];
    const submit=async(q:string,lookup:boolean)=>{
      const {reporter,member}=await chooseReporter(staff,q);
      const {directory_version,person_ref,department_ref,relationship_ref}=reporter;
      if(lookup){
        const request=await staff.post('/api/workbench/reporter-directory/contact',{mode:'fill',
          choice:{directory_version,person_ref,department_ref,relationship_ref}});
        assert.equal(request.status,200);
        assert.equal(request.body.pending,true);
      }
      assert.equal(member.phone,null);
      const cmd={schema_version:2,client_command_id:randomUUID(),source:'PHONE',reporter,
        description:'合成护士站一号打印机打印不了。',location:{text:'一号室',unknown:false}};
      const reply=await staff.post(path,cmd);
      assert.equal(reply.status,202,reply.raw);
      assert.equal(reply.body.reporter_verification,'VERIFIED');
      return reply.body.intake_id;
    };
    const initial=await chooseReporter(staff);
    const {directory_version,person_ref,department_ref,relationship_ref}=initial.reporter;
    const fill=await staff.post('/api/workbench/reporter-directory/contact',{mode:'fill',
      choice:{directory_version,person_ref,department_ref,relationship_ref}});
    assert.equal(fill.status,200);
    await directory.refreshSex();
    const cached=await submit('zm',false);
    assert.deepEqual(await stored(cached),{contact:'FEMALE',profile:'FEMALE'});
    assert.equal(directory.state.detailCalls,1);

    const pending=await submit('lh',true);
    assert.deepEqual(await stored(pending),{contact:null,profile:null});
    await directory.refreshSex();
    assert.deepEqual(await stored(pending),{contact:null,profile:'MALE'});
    assert.equal(directory.state.detailCalls,2);

    await directory.grant(true,['PHONE']);
    const denied=await submit('zm',false);
    await directory.refreshSex();
    assert.deepEqual(await stored(denied),{contact:null,profile:null});
    assert.deepEqual(await stored(cached),{contact:'FEMALE',profile:'FEMALE'});
    assert.equal(directory.state.detailCalls,2);
    assert.equal(f.senderCalls.length,0);
  },{reporterDirectory:true,localContacts:'verified',reporterProfiles:true});
});

test('automatic native directory identity keeps contact independent and binds admission, H5 and notification to the same generation',{timeout:180000},async()=>{
  const {resolveOriginalAppTarget}=await import('../app/server/src/workbench-app-notification-target.mjs');
  await withT43Fixture(async f=>{
    const d=f.directory,staff=f.staff[0];assert.ok(d&&staff);
    const [a,b]=d.people;assert.ok(a&&b);
    const options=d.options.selection;assert.ok(options);
    const first=await chooseReporter(staff);
    assert.equal(first.member.message_reachability,'UNREACHABLE');
    assert.equal(first.member.state,'VERIFIED');
    assert.equal(first.member.phone,null);
    const {directory_version,person_ref,department_ref,relationship_ref}=first.reporter;
    const choice={directory_version,person_ref,department_ref,relationship_ref};
    const route='/api/workbench/reporter-directory/';
    const calls=d.state.memberCalls;
    const contact=await staff.post(route+'contact',{mode:'fill',choice});
    assert.equal(contact.body.phone,a.phone);assert.equal(d.state.memberCalls,calls);
    const stored=await f.pool.query('SELECT open_box FROM reporter_private.identity_candidate');
    assert.equal(stored.rowCount,2);
    assert.ok(!JSON.stringify(stored.rows).includes(a.openUserId));
    const visible=await f.pool.query('SELECT provider_wecom_id FROM directory.member_current WHERE source_scope=$1 AND provider_wecom_id IS NOT NULL',[d.options.scope]);
    assert.equal(visible.rowCount,0);
    await d.authorize();
    const approved=await chooseReporter(staff);
    assert.equal(approved.member.message_reachability,'REACHABLE');
    const send=await staff.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),source:'PHONE',
      description:'合成工作站无法登录，请协助处理',location:{text:'合成位置',unknown:false},reporter:approved.reporter});
    assert.equal(send.status,202,send.raw);
    assert.equal(send.body.reporter_verification,'VERIFIED');
    const intake=String(send.body.intake_id);
    const target=()=>resolveOriginalAppTarget(f.pool,intake,options.notifications);
    const active=await target();assert.equal(active?.target.target_id,a.openUserId);
    assert.ok(active);
    const owner=active.source.scope.scopeHash;
    const mine=async()=>JSON.stringify((await get(f.member,'/api/yixiaoxiu/my-reports?source=MANUAL')).items);
    assert.match(await mine(),/MANUAL_TICKET/u);
    const other=f.members[1];assert.ok(other);
    assert.doesNotMatch(JSON.stringify((await get(other,'/api/yixiaoxiu/my-reports?source=MANUAL')).items),/MANUAL_TICKET/u);
    await d.authorize([owner]);assert.equal(await target(),null);
    assert.match(await mine(),/MANUAL_TICKET/u);
    await d.authorize([],String(Date.now()-1000));assert.equal(await target(),null);
    await d.authorize([],undefined,'another-scope');assert.equal(await target(),null);
    await d.authorize();
    a.active=false;
    assert.equal((await staff.post(route+'selection',choice)).body.state,'UNBOUND');
    assert.equal((await staff.post(route+'contact',{mode:'fill',choice})).body.phone,a.phone);
    const deniedCalls=d.state.memberCalls;
    assert.equal((await staff.post(route+'selection',choice)).body.state,'UNBOUND');
    assert.equal(d.state.memberCalls,deniedCalls);
    a.active=true;
    d.state.ward='新心内科';await d.publish();
    assert.equal((await target())?.target.target_id,a.openUserId);
    assert.match(await mine(),/MANUAL_TICKET/u);
    const old=b.openUserId;b.openUserId=a.openUserId;
    await d.publish();
    assert.equal((await f.pool.query('SELECT * FROM reporter_private.identity_candidate')).rowCount,0);
    assert.equal(await target(),null);
    assert.doesNotMatch(await mine(),/MANUAL_TICKET/u);
    b.openUserId=old;await d.publish();
    assert.equal(await target(),null);
    assert.doesNotMatch(await mine(),/MANUAL_TICKET/u);
  },{reporterDirectory:true,localContacts:'automatic',appOnly:true,manualMemberH5:true});
});
