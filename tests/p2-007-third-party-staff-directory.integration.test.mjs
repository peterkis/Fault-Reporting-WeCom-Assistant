import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateP2016 } from '../app/server/scripts/p2-016-migrate.mjs';
import { migrateWorkbenchAuth } from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import { migrateThirdPartyStaffDirectory, validateThirdPartyStaffDirectoryCatalog } from '../app/server/scripts/p2-007-migrate.mjs';
import { createThirdPartyStaffDirectoryStore } from '../app/server/src/p2-007-staff-directory-store.mjs';
import { withP2016IsolatedDatabase, applyThrough030 } from './helpers/p2-016-postgres-harness.mjs';

import { createThirdPartyStaffDirectoryAdapter } from '../app/server/src/p2-007-third-party-staff-directory-adapter.mjs';
import { createThirdPartyStaffDirectorySyncJob } from '../app/server/src/p2-007-staff-directory-sync.mjs';
import { syntheticDirectoryTree } from './helpers/p2-007-directory-fixture.mjs';

import { createThirdPartyStaffDirectory } from '../app/server/src/p2-007-third-party-staff-directory.mjs';
import { createBotRawUidResolver } from '../app/server/src/p2-007-staff-directory-contracts.mjs';
import { seedPersistedIntake } from './helpers/p2-015-postgres-harness.mjs';
import { createRuleFirstOrchestrator } from '../app/server/src/p2-015-rule-first-orchestrator.mjs';
import { createP2016GuidedJourneyStore } from '../app/server/src/p2-016-guided-journey.mjs';
import { createPilotTicketCore } from '../app/server/src/p1-005-pilot-ticket-core.mjs';
import { createDecisionStore } from '../app/server/src/p2-015-decision-store.mjs';
import { createManualReviewStore } from '../app/server/src/p2-015-manual-review.mjs';
import { createServiceIntakeDecisionPort } from '../app/server/src/p2-015-service-intake-decision-port.mjs';
import { createExistingTicketCommandPort, createP2004FixedCommunicationPort, createSafeActionExecutor } from '../app/server/src/p2-015-safe-action-executor.mjs';
import { createP2015QueryService } from '../app/server/src/p2-015-query.mjs';
import { createP2016TicketQuery } from '../app/server/src/p2-016-ticket-query.mjs';
import { hashReporterProfile } from '../app/server/src/p2-015-reporter-profile.mjs';

const databaseUrl = process.env.PILOT_DATABASE_URL;
import {createReporterDirectorySync,reporterDirectoryStatus,reporterScope,validateReporterTree} from '../app/server/src/manual-reporter-directory.mjs';
import {shanghaiLocalToEpochMs} from '../app/server/src/platform/time-contract.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {migrateReporterSearch} from '../app/server/scripts/manual-reporter-search-migrate.mjs';
import {migrateReporterSync} from '../app/server/scripts/manual-reporter-sync-migrate.mjs';
import {createReporterSyncAdmin} from '../app/server/src/manual-reporter-sync.mjs';
import {requireReporterSyncSchema} from '../app/server/src/manual-reporter-sync-schema.mjs';
import {candidateSexCodes} from '../app/server/src/reporter-directory-fields.mjs';

test('MRD-04 quarantines every conflicting employee and every edge before publication and indexing',async()=>{
  const settings={rootRef:'hospital',departmentIds:['d00000'],corpId:'test',agentId:'123',validationProfile:'ISOLATED_TEST'};
  const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile);
  await withP2016IsolatedDatabase({databaseUrl,purpose:'mrdconflict',run:async context=>{
    await prepare(context);
    const {pool}=context,params={databaseUrl:context.databaseUrl,expectedDatabase:new URL(context.databaseUrl).pathname.slice(1),mode:'apply'};
    await migrateReporterSync(params);await migrateReporterSearch(params);
    const original=process.env.THIRD_STAFF_INFO_SYNC_KEY;
    process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic';
    const sample=()=>syntheticDirectoryTree({departments:3,members:6,additionalMemberships:1});
    let tree=sample();
    const service=createReporterDirectorySync(pool,{...settings,searchScope:scope},async url=>Response.json({result:'TRUE',
      data:url.endsWith('/getToken')?{token:'synthetic'}:tree}));
    const count=async()=> (await pool.query(`SELECT member_count,membership_count FROM directory.current_snapshot WHERE source_scope=$1`,[scope])).rows[0];
    try{
      const first=await service.runOnce();
      await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='u00003'",[scope]);
      tree[0].users[1].tuishiben_id='E00000';
      const filtered=await service.runOnce();
      assert.notEqual(first,filtered);
      assert.deepEqual(await count(),{member_count:4,membership_count:4});
      for(const [table,column] of [['directory.membership_current','provider_user_id'],['reporter_search.reading','person'],['reporter_search.prefix','person']]){
        assert.equal((await pool.query(`SELECT 1 FROM ${table} WHERE source_scope=$1 AND ${column} IN ('u00000','u00003')`,[scope])).rowCount,0);
      }
      assert.equal((await pool.query("SELECT 1 FROM directory.member_current WHERE source_scope=$1 AND snapshot_version=$2 AND provider_user_id IN ('u00000','u00003')",[scope,filtered])).rowCount,0);
      tree[0].users.reverse();
      assert.equal(await service.runOnce(),filtered);
      tree[0].children[0].users[0].tuishiben_id='e00000';
      assert.ok(await service.runOnce());
      assert.deepEqual(await count(),{member_count:3,membership_count:3});
      for(const d of [tree[0],...tree[0].children])for(const u of d.users)u.tuishiben_id='all-same';
      await assert.rejects(service.runOnce(),/REPORTER_DIRECTORY_SYNC_FAILED/);
      assert.deepEqual(await count(),{member_count:3,membership_count:3});
      tree=sample();
      await service.runOnce();
      assert.deepEqual(await count(),{member_count:6,membership_count:7});
      assert.deepEqual((await pool.query("SELECT account_status FROM directory.member_current WHERE source_scope=$1 AND provider_user_id IN ('u00000','u00003') ORDER BY provider_user_id",[scope])).rows.map(r=>r.account_status),['UNKNOWN','INACTIVE']);
    }finally{
      await service.close();
      if(original===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;else process.env.THIRD_STAFF_INFO_SYNC_KEY=original;
    }
  }});
});

test('MRD-04 publishes an isolated, complete reporter projection or keeps its previous version',async()=>{
  const settings={rootRef:'approved-root',departmentIds:['d00000'],corpId:'test',agentId:'123',validationProfile:'ISOLATED_TEST'};
  const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile);
  assert.notEqual(scope,reporterScope(settings,settings.corpId,'456',settings.validationProfile));
  assert.notEqual(scope,reporterScope(settings,settings.corpId,settings.agentId,'DEPLOYMENT'));
  const sample=()=>syntheticDirectoryTree({departments:3,members:6,additionalMemberships:1});
  const cycle=sample();cycle[0].children.push(cycle[0]);
  assert.throws(()=>validateReporterTree({data:cycle},settings));
  await withP2016IsolatedDatabase({databaseUrl,purpose:'reportertree',run:async context=>{
    await prepare(context);
    await migrateReporterSync({databaseUrl:context.databaseUrl,expectedDatabase:new URL(context.databaseUrl).pathname.slice(1),mode:'apply'});
    const {pool}=context;
    const previous=process.env.THIRD_STAFF_INFO_SYNC_KEY;
    process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-only';
    let tree=sample(),batch={},calls=0,held;
    const fetchImpl=async(url,init)=>{
      if(url.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic'}});
      assert.equal(new URL(url).pathname,'/8024/token/getOrganizationTree');
      assert.equal(new URLSearchParams(init.body).get('parent_id'),settings.rootRef);
      calls++;if(held)await held;
      return Response.json({result:'TRUE',data:tree,...batch});
    };
    const service=createReporterDirectorySync(pool,settings,fetchImpl);
    const second=createReporterDirectorySync(pool,settings,fetchImpl);
    const summary=async()=>(await pool.query(`SELECT snapshot_version,member_count,department_count,membership_count,published_at,fetched_at
      FROM directory.current_snapshot WHERE source_scope=$1`,[scope])).rows[0];
    const page=async()=>(await pool.query(`SELECT m.provider_user_id AS id,m.nickname,d.name FROM directory.current_snapshot s
      JOIN directory.member_current m USING(source_scope,snapshot_version)
      JOIN directory.membership_current x USING(source_scope,snapshot_version,provider_user_id)
      JOIN directory.department_current d USING(source_scope,snapshot_version,provider_department_id)
      WHERE source_scope=$1 AND m.account_status<>'INACTIVE' ORDER BY id,d.name`,[scope])).rows;
    try{
      assert.equal(await summary(),undefined);
      const first=await service.runOnce(true);assert.ok(first);
      assert.equal(await second.runOnce(true),null);assert.equal(calls,1);
      const saved=await summary();
      assert.deepEqual([saved.department_count,saved.member_count,saved.membership_count],[3,6,7]);
      const original=await page();assert.equal(original.length,7);
      assert.equal((await pool.query(`SELECT 1 FROM directory.member_current WHERE source_scope<>$1 OR phone IS NOT NULL
        OR sex IS NOT NULL OR avatar_url IS NOT NULL OR provider_wecom_id IS NOT NULL`,[scope])).rowCount,0);
      await pool.query("UPDATE directory.current_snapshot SET fetched_at=fetched_at-interval '1 day' WHERE source_scope=$1",[scope]);
      const beforeRefresh=await summary();
      tree[0].children.reverse();
      assert.equal(await service.runOnce(),first);
      const checked=await summary();
      assert.equal(checked.published_at,saved.published_at);assert.ok(checked.fetched_at>beforeRefresh.fetched_at);
      for(const corrupt of [
        t=>{t[0].id='unapproved';}, t=>{t.push({...t[0],id:'outside'});},
        t=>{t[0].users.push({...t[0].users[0]});},
        t=>{t[0].children[0].users.find(r=>r.user_id==='u00000').nickname='conflict';},
        t=>{t[0].children[0].id=t[0].id;}, t=>{delete t[0].children;}, t=>{t[0].user_count=10;},
        t=>{t.splice(0);},t=>{t[0].children=[];},t=>{batch={has_more:true};},
        t=>{batch={partial:'false'};},t=>{t[0].has_more=0;},t=>{batch={member_count:7};},
        t=>{t[0].children=Array.from({length:5000},(_,i)=>({id:String(i),name:'synthetic',users:[],children:[]}));},
      ]){
        tree=sample();batch={};corrupt(tree);
        await assert.rejects(service.runOnce(),/REPORTER_DIRECTORY_SYNC_FAILED/);
        assert.deepEqual(await summary(),checked);assert.deepEqual(await page(),original);
      }
      // A write error after old rows were removed must roll the whole replacement back.
      tree=sample();tree[0].name='new';
      await pool.query(`ALTER TABLE directory.department_current ADD CONSTRAINT reject_test CHECK (name<>'new')`);
      await assert.rejects(service.runOnce(),/REPORTER_DIRECTORY_SYNC_FAILED/);
      await pool.query('ALTER TABLE directory.department_current DROP CONSTRAINT reject_test');
      assert.deepEqual(await summary(),checked);assert.deepEqual(await page(),original);
      await pool.query(`UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='u00004'`,[scope]);
      assert.ok(!(await page()).some(r=>r.id==='u00004'));
      tree=sample();
      const withdrawn=await service.runOnce();
      assert.notEqual(withdrawn,first);
      assert.equal(await service.runOnce(),withdrawn);
      await pool.query(`UPDATE directory.member_current SET phone='old',sex='old',account_status='ACTIVE'
         WHERE source_scope=$1 AND provider_user_id='u00003'`,[scope]);
      await pool.query(`INSERT INTO directory.identity_binding(source_scope,reporter_identity_hash,source_namespace,provider_user_id,
        binding_status,resolution_method,bound_snapshot_version) VALUES($1,repeat('a',64),'TEST','u00003','ACTIVE','TEST',$2)`,[scope,first]);
      tree[0].users[1].tuishiben_id='new-id';tree[0].children[0].users[0].account_status='INACTIVE';
      tree[0].children[1].users.pop();
      let release;
      held=new Promise(resolve=>{release=resolve;});
      const start=calls,refresh=service.runOnce();
      try{
        while(calls===start)await new Promise(r=>setTimeout(r,5));
        assert.equal(await second.runOnce(),null);
        assert.equal((await summary()).snapshot_version,withdrawn);assert.equal((await page()).length,6);
      }finally{release();}
      assert.notEqual(await refresh,first);
      const current=await page();
      assert.ok(!current.some(r=>['u00004','u00001','u00005'].includes(r.id)));
      assert.equal((await pool.query(`SELECT 1 FROM directory.identity_binding WHERE source_scope=$1 AND binding_status='ACTIVE'`,[scope])).rowCount,0);
      assert.equal((await pool.query(`SELECT 1 FROM directory.member_current WHERE source_scope=$1 AND (phone IS NOT NULL OR sex IS NOT NULL)`,[scope])).rowCount,0);
      assert.equal((await pool.query('SELECT 1 FROM directory.sync_run WHERE status=$1',['RUNNING'])).rowCount,0);
      await assert.rejects(reporterDirectoryStatus(pool,scope,'00000000-0000-4000-8000-000000000111',{sql:'TRUE',values:[]}),/FORBIDDEN/);
      const candidateSexDictionary={male:'M',female:'F'},codes=candidateSexCodes(candidateSexDictionary);
      const enabled=createReporterDirectorySync(pool,{...settings,candidateSexDictionary},fetchImpl);
      try{
        tree=sample();
        tree[0].users[0].sex='M';
        tree[0].children[0].users.find(r=>r.user_id==='u00000').sex='F';
        tree[0].users[1].sex='F';
        tree[0].children[1].users[0].sex='unapproved';
        tree[0].children[0].users[1].sex='F'; // previously disabled
        const published=await enabled.runOnce();
        const values=async()=>(await pool.query(`SELECT provider_user_id,sex,phone FROM directory.member_current
          WHERE source_scope=$1 AND (sex IS NOT NULL OR phone IS NOT NULL)`,[scope])).rows;
        assert.deepEqual(await values(),[{provider_user_id:'u00003',sex:codes.FEMALE,phone:null}]);
        tree[0].users[1].sex='M';
        assert.notEqual(await enabled.runOnce(),published);
        assert.deepEqual(await values(),[{provider_user_id:'u00003',sex:codes.MALE,phone:null}]);
        await service.runOnce();assert.deepEqual(await values(),[]);
      }finally{await enabled.close();}
    }finally{
      await service.close();await second.close();
      if(previous===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;else process.env.THIRD_STAFF_INFO_SYNC_KEY=previous;
    }
  }});
});

test('MRD-05 Shanghai slots, bounded retries, missed rounds and interrupted Worker leases use one durable ledger',async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'mrdclock',run:async context=>{
    await prepare(context);
    await migrateReporterSync({databaseUrl:context.databaseUrl,expectedDatabase:new URL(context.databaseUrl).pathname.slice(1),mode:'apply'});
    const {pool}=context;
    const settings={rootRef:'approved-root',departmentIds:['d00000'],corpId:'test',agentId:'123',validationProfile:'ISOLATED_TEST'};
    const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile);
    const previous=process.env.THIRD_STAFF_INFO_SYNC_KEY;
    process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-only';
    const anchor=Number(shanghaiLocalToEpochMs('2032-01-02 00:00:00'));
    const at=async seconds=>{
      // Change only this fixture's authoritative database clock, never the host clock.
      const epoch=anchor+seconds*1000;
      assert.ok(Number.isSafeInteger(epoch));
      await pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint
        LANGUAGE sql VOLATILE AS 'SELECT ${epoch}::bigint'`);
    };
    const available=async()=> (await pool.query(`SELECT m.provider_user_id FROM directory.current_snapshot s
      JOIN directory.member_current m USING(source_scope,snapshot_version)
      WHERE source_scope=$1 AND account_status<>'INACTIVE' ORDER BY 1`,[scope])).rows;
    const current=async()=> (await pool.query('SELECT snapshot_version FROM directory.current_snapshot WHERE source_scope=$1',[scope])).rows[0].snapshot_version;
    let calls=0,failing=false,hold=null;
    const fetchImpl=async(url,init)=>{
      if(url.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic'}});
      assert.ok(url.endsWith('/getOrganizationTree'));calls++;
      const data=syntheticDirectoryTree({departments:3,members:6,additionalMemberships:1});
      data[0].name='合成版本'+calls;
      if(hold){const wait=hold;hold=null;await wait(init.signal);}
      return Response.json({result:failing?'FALSE':'TRUE',data});
    };
    const launch=()=>createReporterDirectorySync(pool,settings,fetchImpl);
    const worker=launch(),peer=launch();
    try{
      await at(-60);worker.tick();const first=await worker.runOnce(true);
      assert.ok(first);assert.equal(calls,1);
      await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE source_scope=$1 AND provider_user_id='u00001'",[scope]);
      const revoked=await available();assert.equal(revoked.length,5);
      failing=true;
      for(const minute of [0,5,15,30]){
        await at(minute*60-1);
        assert.equal(await peer.runOnce(true),null);
        const before=calls;
        await at(minute*60);
        await assert.rejects(worker.runOnce(true),/REPORTER_DIRECTORY_SYNC_FAILED/);
        const restart=launch();
        try{assert.equal(await restart.runOnce(true),null);}finally{await restart.close();}
        assert.equal(calls,before+1);
        assert.equal(await current(),first);assert.deepEqual(await available(),revoked);
      }
      const noon=43200;
      await at(noon-60);assert.equal(await peer.runOnce(true),null);
      await at(noon);assert.equal(await peer.runOnce(true),null);
      await at(86399);assert.equal(await worker.runOnce(true),null);
      await at(86400);await assert.rejects(peer.runOnce(true),/REPORTER_DIRECTORY_SYNC_FAILED/);
      await at(86400+300);failing=false;
      const success=await peer.runOnce(true);assert.notEqual(success,first);
      await at(86400+1800);assert.equal(await worker.runOnce(true),null);
      await at(-60);assert.equal(await worker.runOnce(true),null);
      assert.equal(calls,7);
      // Restarts can catch up only within the midnight maintenance hour.
      await at(2*86400+3600);assert.equal(await peer.runOnce(true),null);
      failing=true;
      for(const day of [3,4]){
        await at(day*86400+3599);
        await assert.rejects(peer.runOnce(true),/REPORTER_DIRECTORY_SYNC_FAILED/);
        assert.equal(await worker.runOnce(true),null);
        assert.equal(await current(),success);assert.deepEqual(await available(),revoked);
      }
      assert.equal(calls,9);
      failing=false;
      const start=5*86400;
      await at(start);
      const pending=Promise.withResolvers(),release=Promise.withResolvers();
      hold=async()=>{pending.resolve();await release.promise;};
      const slow=worker.runOnce(true);
      try{
        await pending.promise;
        assert.equal(worker.runOnce(),slow);
        await at(start+89);assert.equal(await peer.runOnce(true),null);
        assert.equal(calls,10);
        await at(start+90);assert.ok(await peer.runOnce(true));
        assert.equal(calls,11);
      }finally{release.resolve();}
      await assert.rejects(slow,/REPORTER_DIRECTORY_SYNC_FAILED/);
      const replacement=await current();
      assert.notEqual(replacement,success);assert.deepEqual(await available(),revoked);
      assert.equal((await pool.query("SELECT name FROM directory.department_current WHERE source_scope=$1 AND depth=0",[scope])).rows[0].name,'合成版本11');
      await at(start+noon);assert.equal(await peer.runOnce(true),null);
      await at(start+86400);
      const started=Promise.withResolvers();
      hold=signal=>new Promise((_,reject)=>{
        signal.addEventListener('abort',()=>reject(Error('STOPPED')),{once:true});started.resolve();
      });
      const aborted=peer.runOnce(true);
      await started.promise;await peer.close();assert.equal(await aborted,null);
      peer.tick();assert.equal(await peer.runOnce(),null);assert.equal(calls,12);
      assert.equal(await current(),replacement);
      assert.ok(await worker.runOnce(true));assert.equal(calls,13);
      const log=await pool.query("SELECT status,error_code FROM directory.sync_run WHERE source_scope=$1",[scope]);
      assert.equal(log.rowCount,13);assert.ok(!log.rows.some(r=>r.status==='RUNNING'));
      assert.equal(log.rows.filter(r=>r.error_code==='LEASE_EXPIRED').length,1);
      assert.equal(log.rows.filter(r=>r.error_code==='STOPPED').length,1);
    }finally{
      await worker.close();await peer.close();
      if(previous===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;else process.env.THIRD_STAFF_INFO_SYNC_KEY=previous;
    }
  }});
});

test('MRD-06 one audited run covers retries, concurrent administrators and clock slots, but never revoked authority',async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'mrdsync',run:async context=>{
    await prepare(context);
    const {pool,databaseUrl:isolated}=context;
    const migration={databaseUrl:isolated,expectedDatabase:new URL(isolated).pathname.slice(1)};
    await assert.rejects(migrateReporterSync({...migration,expectedDatabase:'not_the_fixture'}),/WRONG_DATABASE/);
    assert.equal((await migrateReporterSync(migration)).status,'PENDING');
    await assert.rejects(requireReporterSyncSchema(pool),/SCHEMA_DRIFT/);
    assert.deepEqual((await Promise.all([1,2].map(()=>migrateReporterSync({...migration,mode:'apply'})))).map(x=>x.status).sort(),
      ['APPLIED','NOOP_ALREADY_APPLIED']);
    assert.equal((await migrateReporterSync(migration)).status,'NOOP_ALREADY_APPLIED');
    await validateThirdPartyStaffDirectoryCatalog(pool);
    const anchor=Number(shanghaiLocalToEpochMs('2032-01-02 00:00:00'));
    const at=async minutes=>{
      const epoch=anchor+minutes*60000;
      assert.ok(Number.isSafeInteger(epoch));
      await pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint
        LANGUAGE sql VOLATILE AS 'SELECT ${epoch}::bigint'`);
    };
    const settings={rootRef:'approved-root',departmentIds:['d00000'],corpId:'test',agentId:'123',validationProfile:'ISOLATED_TEST'};
    const scope=reporterScope(settings,settings.corpId,settings.agentId,settings.validationProfile);
    const admin=createReporterSyncAdmin(pool,scope);
    const fixtureAdmin=async name=>{
      const id=randomUUID();
      await pool.query('INSERT INTO pilot_ticket.pilot_principal(id,wecom_user_id,display_name) VALUES($1,$2,$3)',[id,'external-'+id,name]);
      const grant=()=>pool.query("INSERT INTO pilot_ticket.pilot_principal_role VALUES($1,'ADMIN')",[id]);
      const revoke=()=>pool.query('DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1',[id]);
      await grant();
      const issue=async created=>{
      const session=randomUUID(),csrf=randomUUID(),expires=created+86400000;
      await pool.query(`INSERT INTO pilot_ticket.workbench_auth_session(session_id,session_token_hash,csrf_token_hash,principal_id,identity_hash,
        created_at,created_epoch_ms,last_seen_at,last_seen_epoch_ms,expires_at,expires_epoch_ms)
        VALUES($1,$2,$3,$4,$2,platform.local_from_epoch_ms($5),$5,platform.local_from_epoch_ms($5),$5,platform.local_from_epoch_ms($6),$6)`,
        [session,createHash('sha256').update(session).digest('hex'),createHash('sha256').update(csrf).digest('hex'),id,created,expires]);
      return {session_id:session,principal_id:id,csrf_token:csrf,expires_epoch_ms:String(expires)};
      };
      let auth=await issue(anchor+9*3600000);
      const renew=async()=>{auth=await issue(anchor+33*3600000);};
      // Exercise the real HTTP guard separately. Here the fixture controls only
      // the initial proof so that queue and publication checks must stand alone.
      const guard=()=>({sql:'TRUE',values:[]});
      const request=(command=randomUUID(),source=admin)=>source.request(auth,id,guard,86400000,{client_command_id:command});
      const read=(params={},proof=guard)=>admin.read(auth,id,proof,new URLSearchParams(params));
      return {id,get session(){return auth.session_id;},renew,grant,revoke,read,request};
    };
    const previous=process.env.THIRD_STAFF_INFO_SYNC_KEY;
    process.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-only';
    const tree=syntheticDirectoryTree({departments:3,members:6,additionalMemberships:1});
    let calls=0,hold=null,fail=false;
    const fetchImpl=async url=>{
      const token=url.endsWith('/getToken');
      if(!token)calls++;
      if(hold?.token===token){const gate=hold;hold=null;gate.started.resolve();await gate.release.promise;}
      if(token)return Response.json({result:'TRUE',data:{token:'synthetic'}});
      if(fail)throw Error('synthetic-secret-in-error');
      return Response.json({result:'TRUE',data:tree});
    };
    const worker=createReporterDirectorySync(pool,settings,fetchImpl),peer=createReporterDirectorySync(pool,settings,fetchImpl);
    const waitForProvider=async (instance,token,action,denied=false)=>{
      const gate={token,started:Promise.withResolvers(),release:Promise.withResolvers()};hold=gate;
      const result=instance.runOnce(true);
      try{
        await Promise.race([gate.started.promise,result.then(()=>assert.fail('missing provider call'))]);
        await action();
      }finally{gate.release.resolve();}
      if(denied)await assert.rejects(result,/REPORTER_DIRECTORY_SYNC_FAILED/);
      else assert.ok(await result);
    };
    try{
      await at(0);assert.ok(await worker.runOnce(true));assert.equal(calls,1);
      await at(9*60+15);
      const a=await fixtureAdmin('合成管理员甲'),b=await fixtureAdmin('account-13800000000');
      const initial=await a.read();
      assert.equal(initial.next_scheduled_at,'2032-01-03 00:00:00');
      const stamp=async minutes=>pool.query(`UPDATE directory.current_snapshot
        SET fetched_at=platform.local_from_epoch_ms(platform.physical_epoch_ms())-($2::bigint * interval '1 minute')
        WHERE source_scope=$1`,[scope,minutes]);
      await stamp(1440);assert.equal((await a.read()).sync_delayed,undefined);
      await stamp(1441);assert.equal((await a.read()).sync_delayed,true);
      await stamp(7*1440+1);assert.equal((await a.read()).sync_delayed,true);
      await stamp(9*60+15);assert.equal((await a.read()).sync_delayed,undefined);
      assert.equal(initial.history[0].added,6);assert.equal(initial.history[0].trigger,'SCHEDULED');
      const legacy=(await pool.query(`INSERT INTO directory.sync_run
        (source_scope,root_ref_hash,status,snapshot_version,member_count,department_count,membership_count,started_at,completed_at)
        SELECT source_scope,root_ref_hash,status,snapshot_version,member_count,department_count,membership_count,
          started_at-interval '1 day',completed_at-interval '1 day'
        FROM directory.sync_run WHERE run_id=$1 RETURNING run_id`,[initial.history[0].run_id])).rows[0];
      const prior=(await a.read(legacy)).tracked;
      assert.deepEqual([prior.trigger,prior.status,prior.added,prior.changed,prior.removed],['SCHEDULED','SUCCEEDED',null,null,null]);
      const command=randomUUID(),other=randomUUID(),receipt=await a.request(command);
      assert.equal(receipt.status,'QUEUED');
      const repeated=await Promise.all([a.request(command),a.request(randomUUID()),b.request(other),b.request(other)]);
      assert.ok(repeated.every(r=>r.run_id===receipt.run_id));
      assert.equal((await pool.query('SELECT 1 FROM reporter_sync.request')).rowCount,3);
      assert.equal((await a.read({client_command_id:other})).tracked,null);
      assert.equal((await b.read({client_command_id:other})).tracked.run_id,receipt.run_id);
      const outside=createReporterSyncAdmin(pool,reporterScope(settings,settings.corpId,'456',settings.validationProfile));
      await assert.rejects(a.request(command,outside),/VERSION_CONFLICT/);
      tree[0].users[1].nickname='变更姓名';
      tree[0].children[0].users.pop(); // same person loses a second membership
      tree[0].children[1].users.pop();
      tree[0].children[1].users.push({user_id:'u00099',tuishiben_id:'e00099',nickname:'新增人员'});
      await waitForProvider(worker,false,async()=>{
        assert.equal((await a.read({run_id:receipt.run_id})).tracked.status,'RUNNING');
        assert.equal((await b.request()).run_id,receipt.run_id);
        assert.equal(await peer.runOnce(true),null);
      });
      assert.equal(calls,2);
      const checked=await a.read({client_command_id:command});
      assert.deepEqual([checked.members,checked.departments,checked.tracked.added,checked.tracked.changed,checked.tracked.removed],[6,3,1,2,1]);
      assert.equal(checked.next_scheduled_at,'2032-01-03 00:00:00');
      assert.equal(checked.last_success_at,'2032-01-02 09:15:00');
      assert.equal(checked.tracked.trigger,'MANUAL');
      assert.deepEqual(await a.request(command),{run_id:receipt.run_id,status:'SUCCEEDED'});
      assert.equal(await worker.runOnce(true),null);
      await at(12*60);assert.equal(await worker.runOnce(true),null);
      await at(1440);
      const collision=randomUUID();
      await waitForProvider(worker,false,async()=>{
        // Reproduce the locks taken while changing a large snapshot and its
        // phonetic keys. A retry must attach before that transaction finishes.
        const writer=await pool.connect();
        try{
          await writer.query('BEGIN');
          await writer.query('SELECT pg_advisory_xact_lock(hashtext($1))',['THIRD_STAFF_DIRECTORY_SYNC:'+scope]);
          const publishing=await writer.query(`UPDATE reporter_sync.operation o SET added=0,changed=0,removed=0
            FROM directory.sync_run r WHERE r.source_scope=$1 AND r.status='RUNNING' AND o.run_id=r.run_id
            RETURNING o.run_id`,[scope]);
          assert.equal(publishing.rowCount,1);
          const [scheduled,retry,otherAdmin]=await Promise.all([b.request(collision),b.request(collision),a.request()]);
          assert.deepEqual(scheduled,{status:'RUNNING',run_id:publishing.rows[0].run_id});
          assert.deepEqual(retry,scheduled);assert.deepEqual(otherAdmin,scheduled);
          assert.equal((await a.read({run_id:scheduled.run_id})).tracked.trigger,'SCHEDULED');
          assert.equal((await pool.query('SELECT 1 FROM reporter_sync.request WHERE run_id=$1',[scheduled.run_id])).rowCount,2);
        }finally{await writer.query('ROLLBACK');writer.release();}
      });
      assert.equal((await b.request(collision)).status,'SUCCEEDED');assert.equal(calls,3);
      assert.equal(await worker.runOnce(true),null);
      await at(1440+23*60+55);await a.renew();await b.renew();
      const late=await b.request();assert.ok(await worker.runOnce(true));assert.equal(calls,4);
      const night=await b.read({run_id:late.run_id});
      assert.equal(night.next_scheduled_at,'2032-01-04 00:00:00');assert.equal(night.tracked.operator,'管理员');
      assert.deepEqual([night.tracked.added,night.tracked.changed,night.tracked.removed],[0,0,0]);
      await at(2880);assert.ok(await worker.runOnce(true));assert.equal(calls,5);
      assert.equal((await a.read()).history[0].trigger,'SCHEDULED');
      await at(2881);
      const revoked=await a.request();await a.revoke();await a.grant();
      assert.equal(await worker.runOnce(true),null);assert.equal(calls,5);
      const denied=(await b.read({run_id:revoked.run_id})).tracked;
      assert.equal(denied.error_code,'ACCESS_REVOKED');assert.equal(denied.started_at,null);
      assert.equal(denied.operator,'合成管理员甲');
      const tokenWait=await a.request();
      await waitForProvider(peer,true,a.revoke,true);
      assert.equal(calls,5);assert.equal((await b.read({run_id:tokenWait.run_id})).tracked.error_code,'ACCESS_REVOKED');
      await a.grant();
      const inFlight=await a.request();
      tree[0].users[1].nickname='不应写入';
      await waitForProvider(worker,false,async()=>{await a.revoke();assert.equal((await b.request()).run_id,inFlight.run_id);},true);
      assert.equal(calls,6);
      assert.equal((await b.read({run_id:inFlight.run_id})).tracked.error_code,'ACCESS_REVOKED');
      assert.equal((await pool.query("SELECT 1 FROM directory.member_current WHERE nickname='不应写入'")).rowCount,0);
      await assert.rejects(a.request(command),/FORBIDDEN/);await assert.rejects(a.read(),/FORBIDDEN/);
      await a.grant();
      const loggedOut=await a.request();
      await pool.query("UPDATE pilot_ticket.workbench_auth_session SET state='EXPIRED' WHERE session_id=$1",[a.session]);
      assert.equal(await worker.runOnce(true),null);assert.equal(calls,6);
      assert.equal((await b.read({run_id:loggedOut.run_id})).tracked.error_code,'ACCESS_REVOKED');
      fail=true;const failed=await b.request();
      await assert.rejects(worker.runOnce(true),/REPORTER_DIRECTORY_SYNC_FAILED/);
      const history=await b.read({run_id:failed.run_id});
      assert.equal(history.last_success_at,'2032-01-04 00:00:00');
      assert.equal(history.tracked.error_code,'REPORTER_SYNC_FAILED');assert.equal(history.tracked.added,null);
      assert.doesNotMatch(JSON.stringify(history),/13800000000|synthetic-secret|external-|变更姓名|不应写入|e00099|source_scope|session_id/u);
      fail=false;
      await at(2882);await b.request();assert.ok(await worker.runOnce(true));
      assert.equal((await b.read()).history.length,10);
      assert.equal((await b.read({run_id:receipt.run_id})).tracked.status,'SUCCEEDED');
      const expired=await b.request(),count=calls;
      const fresh=createReporterDirectorySync(pool,settings,fetchImpl);
      try{await waitForProvider(fresh,true,()=>at(2884),true);}finally{await fresh.close();}
      assert.equal(calls,count);assert.equal((await b.read({run_id:expired.run_id})).tracked.error_code,'LEASE_EXPIRED');
      // Force a stale snapshot inside the history statement, then separately
      // block an idempotent retry on the real publisher's scope lock.
      const blocked=await pool.connect();
      try{
        for(const kind of ['read','replay']){
          await blocked.query('BEGIN');
          if(kind==='read')await blocked.query('SELECT pg_advisory_xact_lock(98761,324)');
          else await blocked.query('SELECT pg_advisory_xact_lock(hashtext($1))',['THIRD_STAFF_DIRECTORY_SYNC:'+scope]);
          const request=kind==='read'
            ?b.read({},(_auth,_id,start)=>({sql:start===5?'EXISTS(SELECT 1 FROM pg_advisory_xact_lock(98761,324))':'TRUE',values:[]}))
            :b.request(other);
          const result=assert.rejects(request,/FORBIDDEN/);
          for(let i=0;;i++){
            if((await pool.query("SELECT 1 FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND locktype='advisory' AND NOT granted")).rowCount)break;
            assert.ok(i<200,'admin command must reach the lock');await new Promise(resolve=>setTimeout(resolve,10));
          }
          await b.revoke();await blocked.query('COMMIT');await result;
          await b.grant();
        }
      }finally{await blocked.query('ROLLBACK');blocked.release();}
      assert.equal((await pool.query("SELECT 1 FROM directory.sync_run WHERE status='RUNNING'")).rowCount,0);
      await pool.query('DROP INDEX reporter_sync.one_queued_per_scope');
      await assert.rejects(migrateReporterSync(migration),/SCHEMA_DRIFT/);
    }finally{
      await worker.close();await peer.close();
      if(previous===undefined)delete process.env.THIRD_STAFF_INFO_SYNC_KEY;else process.env.THIRD_STAFF_INFO_SYNC_KEY=previous;
    }
  }});
});

async function prepare({ pool, databaseUrl: isolated }) {
  await applyThrough030({ pool, databaseUrl: isolated });
  await migrateP2016({ databaseUrl: isolated });
  await migrateWorkbenchAuth({ databaseUrl: isolated });
  await migrateThirdPartyStaffDirectory({ databaseUrl: isolated });
}

function snapshot(version, departmentId = 'dept-a') {
  return {
    snapshot_version: version,
    departments: [{ provider_department_id: 'root', parent_provider_department_id: null, name: '医院', provider_gid: '1', provider_gid_type: 'number', depth: 0 },
      { provider_department_id: departmentId, parent_provider_department_id: 'root', name: departmentId, provider_gid: '2', provider_gid_type: 'number', depth: 1 }],
    members: [{ provider_user_id: 'provider-user-a', employee_id: 'EMP-A', nickname: '用户 A', phone: '13800000000', provider_wecom_id: 'provider-wecom-a' }],
    memberships: [{ provider_user_id: 'provider-user-a', provider_department_id: departmentId }],
    protocol_warnings: ['GID_DOCUMENTED_STRING_OBSERVED_NUMBER'],
    counts: { departments: 2, members: 1, memberships: 1, max_depth: 1 },
  };
}

test('036 directory migration is checkable, atomic, reentrant and catalog-complete', async () => {
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required; database tests must not be skipped');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2007migrate', run: async ({ pool, databaseUrl: isolated }) => {
    await applyThrough030({ pool, databaseUrl: isolated });
    await migrateP2016({ databaseUrl: isolated });
    await migrateWorkbenchAuth({ databaseUrl: isolated });
    assert.equal((await migrateThirdPartyStaffDirectory({ databaseUrl: isolated, mode: 'status' })).status, 'READY_FOR_036');
    assert.equal((await migrateThirdPartyStaffDirectory({ databaseUrl: isolated, mode: 'check' })).status, 'CHECK_ROLLBACK_SUCCEEDED');
    assert.equal((await pool.query("SELECT to_regclass('directory.member_current') AS relation")).rows[0].relation, null);
    assert.equal((await migrateThirdPartyStaffDirectory({ databaseUrl: isolated })).status, 'APPLIED');
    assert.deepEqual((await validateThirdPartyStaffDirectoryCatalog(pool)).relations, [
      'directory.current_snapshot', 'directory.department_current', 'directory.identity_binding',
      'directory.member_current', 'directory.membership_current', 'directory.sync_run',
    ]);
    assert.equal((await migrateThirdPartyStaffDirectory({ databaseUrl: isolated })).status, 'NOOP_ALREADY_APPLIED');
  }});
});

test('current directory replacement keeps bindings usable and exposes only current membership', async () => {
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required; database tests must not be skipped');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2007store', run: async ({ pool, databaseUrl: isolated }) => {
    await prepare({ pool, databaseUrl: isolated });
    const store = createThirdPartyStaffDirectoryStore({ pool });
    await store.publishSnapshot({ source_scope: 'FORMAL', root_ref: 'root', snapshot: snapshot('a'.repeat(64)) });
    const member = await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'provider-user-a' });
    assert.equal(member.memberships[0].department_ref, 'dept-a');
    const saved = await store.saveResolvedProfile({ source_scope: 'FORMAL', reporter_identity_hash: 'b'.repeat(64),
      source_namespace: 'WECOM_AIBOT', resolution_method: 'BOT_RAW_USERID_EXPLICIT_PROFILE', member,
      profile: { provider_user_id: 'provider-user-a', employee_id: 'EMP-A', display_name: '用户 A', phone: '13800000000', sex: '1', avatar_url: 'https://avatar.example.test/a' } });
    assert.equal(saved.sex, '1');
    assert.equal(saved.avatar_url, 'https://avatar.example.test/a');
    assert.equal((await store.findByReporterHash({ source_scope: 'FORMAL', reporter_identity_hash: 'b'.repeat(64) })).provider_user_id, 'provider-user-a');
    await pool.query("UPDATE directory.member_current SET account_status='INACTIVE' WHERE provider_user_id='provider-user-a'");
    await store.publishSnapshot({ source_scope: 'FORMAL', root_ref: 'root', snapshot: snapshot('c'.repeat(64), 'dept-b') });
    const current = await store.findByReporterHash({ source_scope: 'FORMAL', reporter_identity_hash: 'b'.repeat(64) });
    assert.equal(current.snapshot_version, 'c'.repeat(64));
    assert.equal(current.account_status, 'INACTIVE');
    assert.equal(current.memberships[0].department_ref, 'dept-b');
    assert.equal(current.sex, '1');
    assert.equal(current.avatar_url, 'https://avatar.example.test/a');
  }});
});

test('failed publication rolls back; reused IDs and removed members cannot inherit profiles or active bindings', async () => {
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2007id', run: async ({ pool, databaseUrl: isolated }) => {
    await prepare({ pool, databaseUrl: isolated });
    const store = createThirdPartyStaffDirectoryStore({ pool });
    const key = { source_scope: 'FORMAL', reporter_identity_hash: 'b'.repeat(64) };
    const publish = value => store.publishSnapshot({ source_scope: 'FORMAL', root_ref: 'root', snapshot: value });
    await publish(snapshot('a'.repeat(64)));
    const member = await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'provider-user-a' });
    await store.saveResolvedProfile({ ...key, member, profile: { provider_user_id: 'provider-user-a', employee_id: 'EMP-A', sex: '1', avatar_url: 'https://avatar.example.test/a' } });
    const before = await store.findByReporterHash(key);
    const broken = snapshot('c'.repeat(64));
    broken.memberships[0].provider_department_id = 'missing';
    await assert.rejects(publish(broken), { code: '23503' });
    assert.deepEqual(await store.findByReporterHash(key), before);
    assert.equal((await pool.query('SELECT count(*)::integer AS count FROM directory.sync_run')).rows[0].count, 1);

    const replacement = snapshot('d'.repeat(64));
    replacement.members[0].employee_id = 'EMP-B';
    await publish(replacement);
    assert.equal(await store.findByReporterHash(key), null);
    const replaced = await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'provider-user-a' });
    assert.equal(replaced.sex, null); assert.equal(replaced.avatar_url, null);
    assert.equal((await pool.query('SELECT binding_status FROM directory.identity_binding')).rows[0].binding_status, 'STALE');
    await assert.rejects(store.saveResolvedProfile({ ...key, member, profile: { provider_user_id: 'provider-user-a', employee_id: 'EMP-A' } }), { code: 'THIRD_STAFF_DIRECTORY_IDENTITY_CONFLICT' });

    const empty = snapshot('e'.repeat(64)); empty.members = []; empty.memberships = [];
    empty.counts.members = 0; empty.counts.memberships = 0;
    await publish(empty);
    await publish(snapshot('f'.repeat(64)));
    assert.equal(await store.findByReporterHash(key), null);
    assert.equal((await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'provider-user-a' })).avatar_url, null);
  }});
});

test('detail enrichment and publication share the source lock and preserve committed enrichment', async () => {
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2007race', run: async ({ pool, databaseUrl: isolated }) => {
    await prepare({ pool, databaseUrl: isolated });
    const store = createThirdPartyStaffDirectoryStore({ pool });
    await store.publishSnapshot({ source_scope: 'FORMAL', root_ref: 'root', snapshot: snapshot('a'.repeat(64)) });
    const member = await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'provider-user-a' });
    const locks = [];
    const observed = createThirdPartyStaffDirectoryStore({ pool: {
      query: (...args) => pool.query(...args),
      connect: async () => {
        const client = await pool.connect();
        return { release: value => client.release(value), query: (sql, values) => {
          if (sql.includes('pg_advisory_xact_lock') && values?.[0]?.startsWith('THIRD_STAFF_DIRECTORY_SYNC:')) locks.push(values[0]);
          return client.query(sql, values);
        } };
      },
    } });
    const key = { source_scope: 'FORMAL', reporter_identity_hash: 'b'.repeat(64) };
    await Promise.all([
      observed.saveResolvedProfile({ ...key, member, profile: { provider_user_id: 'provider-user-a', employee_id: 'EMP-A', sex: '1', avatar_url: 'https://avatar.example.test/a' } }),
      observed.publishSnapshot({ source_scope: 'FORMAL', root_ref: 'root', snapshot: snapshot('c'.repeat(64), 'dept-b') }),
    ]);
    assert.deepEqual(locks, ['THIRD_STAFF_DIRECTORY_SYNC:FORMAL', 'THIRD_STAFF_DIRECTORY_SYNC:FORMAL']);
    const current = await store.findByReporterHash(key);
    assert.equal(current.sex, '1'); assert.equal(current.avatar_url, 'https://avatar.example.test/a');
    assert.equal(current.memberships[0].department_ref, 'dept-b');
    assert.equal(current.snapshot_version, 'c'.repeat(64));
  }});
});


test('formal-size synthetic HTTP tree hashes, publishes and remains readable after a rejected refresh', { timeout: 30_000 }, async () => {
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required; database tests must not be skipped');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2007size', run: async ({ pool, databaseUrl: isolated }) => {
    await prepare({ pool, databaseUrl: isolated });
    const store = createThirdPartyStaffDirectoryStore({ pool });
    const data = syntheticDirectoryTree();
    let rejectRefresh = false;
    const calls = [];
    const provider = createThirdPartyStaffDirectoryAdapter({
      keyProvider: () => 'synthetic-capacity-key',
      fetchImpl: async url => {
        calls.push(new URL(url).pathname);
        if (url.endsWith('/getToken')) return new Response(JSON.stringify({ result: 'TRUE', data: { token: 'synthetic-token' } }));
        assert.ok(url.endsWith('/getOrganizationTree'), 'unexpected provider endpoint');
        const body = { result: 'TRUE', data: rejectRefresh ? [...data, { id: 'd00000', name: 'duplicate' }] : data };
        // Exercise readJson, normalization, canonical hash and the real PG store,
        // not a pre-built snapshot with an arbitrary version string.
        return new Response(JSON.stringify(body));
      },
    });
    const job = createThirdPartyStaffDirectorySyncJob({ enabled: true, provider, store, rootRef: 'd00000' });
    try {
      const result = await job.runOnce({ force: true });
      assert.equal(result.status, 'SUCCEEDED');
      assert.deepEqual(result.counts, { departments: 333, members: 4_290, memberships: 4_290, max_depth: 4 });
      assert.match(result.snapshot_version, /^[a-f0-9]{64}$/u);
      const current = (await pool.query(`SELECT snapshot_version,department_count,member_count,membership_count
        FROM directory.current_snapshot WHERE source_scope='FORMAL'`)).rows[0];
      assert.deepEqual(current, { snapshot_version: result.snapshot_version, department_count: 333,
        member_count: 4_290, membership_count: 4_290 });
      for (const [relation, count] of [['department_current', 333], ['member_current', 4_290], ['membership_current', 4_290]]) {
        assert.equal(Number((await pool.query(`SELECT count(*) AS count FROM directory.${relation}`)).rows[0].count), count);
      }
      const last = await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'u04289' });
      assert.equal(last.employee_id, 'e04289');
      assert.equal(last.snapshot_version, result.snapshot_version);
      assert.equal(last.memberships.length, 1);

      rejectRefresh = true;
      const rejected = await job.runOnce({ force: true });
      assert.deepEqual(rejected, { status: 'FAILED', error_code: 'THIRD_STAFF_DIRECTORY_DUPLICATE_DEPARTMENT' });
      assert.deepEqual(await store.findMemberByProviderUserId({ source_scope: 'FORMAL', provider_user_id: 'u04289' }), last);
      assert.deepEqual((await pool.query(`SELECT snapshot_version,department_count,member_count,membership_count
        FROM directory.current_snapshot WHERE source_scope='FORMAL'`)).rows[0], current);
      assert.deepEqual((await pool.query('SELECT status FROM directory.sync_run ORDER BY status')).rows.map(row => row.status), ['FAILED', 'SUCCEEDED']);
      assert.deepEqual(calls, ['/8024/token/getToken', '/8024/token/getOrganizationTree', '/8024/token/getOrganizationTree']);
    } finally { provider.close(); await job.stop(); }
  }});
});


test('one member in 5000 departments resolves, persists, replays and reads through the real intake chain', { timeout: 60_000 }, async () => {
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required; do not skip this regression');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2007profile', run: async ({ pool, databaseUrl: isolated }) => {
    await prepare({ pool, databaseUrl: isolated });
    const data = syntheticDirectoryTree({ departments: 5_000, members: 1, additionalMemberships: 4_999 });
    let details = 0;
    const directory = createThirdPartyStaffDirectory({ pool, enabled: true, rootRef: 'd00000',
      keyProvider: () => 'synthetic-profile-key', uidResolver: createBotRawUidResolver(),
      fetchImpl: async (url, request) => {
        if (url.endsWith('/getToken')) return Response.json({ result: 'TRUE', data: { token: 'synthetic-token' } });
        if (url.endsWith('/getOrganizationTree')) return Response.json({ result: 'TRUE', data });
        assert.ok(url.endsWith('/getUserInfo'));
        assert.equal(new URLSearchParams(request.body).get('uid'), 'user-test');
        details++;
        return Response.json({ result: 'TRUE', data: { user_id: 'u00000', employee_id: 'e00000',
          nickname: 'Synthetic user 0', phoneno: 'test-phone-0', sex: '1', avatar: 'https://avatar.example.test/current' } });
      },
    });
    try {
      const sync = await directory.syncJob.runOnce({ force: true });
      assert.equal(sync.status, 'SUCCEEDED');
      assert.equal(sync.counts.memberships, 5_000);
      const seeded = await seedPersistedIntake({ pool, text: '处方提交不了', chatType: 'single', tag: 'profile-limit' });
      // Keep authorization/retention checks real, without relying on the fixed seed's expiry date.
      await pool.query(`UPDATE intake.service_intake SET retention_until=platform.local_from_epoch_ms(platform.physical_epoch_ms()+86400000),
        retention_until_epoch_ms=platform.physical_epoch_ms()+86400000 WHERE id=$1::uuid`, [seeded.intakeId]);
      const decisions = createDecisionStore();
      const allowed = [];
      const authorizer = { authorizedJourneyIds: async () => allowed };
      const reviews = createManualReviewStore({ authorizer });
      const executor = createSafeActionExecutor({ decisionStore: decisions, manualReviewStore: reviews,
        intakeDecisionPort: createServiceIntakeDecisionPort(),
        ticketCommandPort: createExistingTicketCommandPort({ ticketCore: createPilotTicketCore({ pool }) }),
        communicationPort: createP2004FixedCommunicationPort() });
      const orchestrator = createRuleFirstOrchestrator({ pool, identityHmacKey: 'synthetic-profile-identity-key-with-32-characters',
        directoryPort: directory.reporterDirectory, directorySource: directory.source,
        journeyStore: createP2016GuidedJourneyStore(), decisionStore: decisions, safeActionExecutor: executor });
      const command = { service_intake_id: seeded.intakeId,
        feature_flags: { RULE_FIRST_ORCHESTRATION_ENABLED: true, MANUAL_REVIEW_QUEUE_ENABLED: true } };
      const first = await orchestrator.processPersistedIntake(command);
      assert.equal(first.ok, true);
      assert.equal(first.journey.profile_resolution_status, 'RESOLVED');
      assert.equal(details, 1);
      const readStored = async () => (await pool.query('SELECT id::text,profile_snapshot,profile_snapshot_hash FROM intake.contact_journey WHERE origin_intake_id=$1::uuid', [seeded.intakeId])).rows[0];
      const original = await readStored();
      assert.equal(original.profile_snapshot.memberships.length, 5_000);
      assert.equal(original.profile_snapshot.memberships.at(-1).department_ref, 'd04999');
      assert.equal(original.profile_snapshot_hash, hashReporterProfile(original.profile_snapshot));
      assert.equal(Object.hasOwn(original.profile_snapshot, 'avatar_url'), false);
      allowed.push(original.id);
      const service = createP2015QueryService({ pool, authorizer, manualReviewStore: reviews, orchestrator });
      const restricted = await service.getContactJourney({ principal: {}, journey_id: original.id, restricted: true });
      assert.equal(restricted.profile_snapshot.memberships.length, 5_000);
      assert.equal(Object.hasOwn(await service.getContactJourney({ principal: {}, journey_id: original.id }), 'profile_snapshot'), false);
      allowed.pop();
      await assert.rejects(service.getContactJourney({ principal: {}, journey_id: original.id, restricted: true }), { code: 'P2_015_AUTHORIZATION_DENIED' });
      allowed.push(original.id);
      data[0].name = 'Changed current department';
      assert.equal((await directory.syncJob.runOnce({ force: true })).status, 'SUCCEEDED');
      const second = await orchestrator.processPersistedIntake(command);
      assert.equal(second.journey.id, original.id);
      assert.equal(details, 1, 'replay resolves via the existing binding');
      assert.deepEqual(await readStored(), original, 'current directory refresh must not rewrite history');
      const tickets = await pool.query('SELECT id::text FROM pilot_ticket.ticket WHERE source_intake_id=$1::uuid', [seeded.intakeId]);
      assert.equal(tickets.rowCount, 1, 'replay does not create a second ticket');
      const query = createP2016TicketQuery({ pool, enabled: true, directoryStore: directory.store,
        authorization: { resolvePrincipal: async () => ({ principal_id: '00000000-0000-4000-8000-000000000001', roles: ['ADMIN'], team_ids: [], is_active: true }) } });
      const contact = await query.reporterContact({ authContext: {}, ticketId: tickets.rows[0].id });
      assert.equal(contact.status, 'RESOLVED');
      assert.equal(contact.departments[0].name, 'Synthetic department 0');
      assert.equal(contact.current_profile.departments[0].name, 'Changed current department');
      assert.equal(contact.departments.length, 20, 'UI display bound is distinct from stored history');
      assert.equal(contact.current_profile.avatar_url, 'https://avatar.example.test/current');
    } finally { directory.close(); await directory.syncJob.stop(); }
  } });
});
