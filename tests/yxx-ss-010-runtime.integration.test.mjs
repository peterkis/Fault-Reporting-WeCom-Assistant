import {tmpdir} from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:net';
import {withSS009Database,closeSS009Resources} from './helpers/yxx-ss-009-resources.mjs';
import {runtimeFixture,scopedBrowser} from './helpers/yxx-ss-010-fixture.mjs';
import {migrateFkIndexes} from '../app/server/scripts/fk-indexes-migrate.mjs';
import {migrateRetentionTimeContract} from '../app/server/scripts/retention-and-time-contract-migrate.mjs';
import {WORKBENCH_READ_INDEXES_MIGRATION_ID,migrateWorkbenchReadIndexes} from '../app/server/scripts/workbench-read-indexes-migrate.mjs';
import {workbenchReleaseSchemaChecks,requireWorkbenchSchemas} from '../app/server/src/workbench-schema-readiness.mjs';
import {startLimitedRuntime} from '../app/server/src/yxx-limited-write-runner.mjs';
import {createLimitedGuard} from '../app/server/src/yxx-limited-write-guard.mjs';
import {createYxxSelfServiceStore} from '../app/server/src/yxx-self-service-store.mjs';
import {createYxxMemberCommandContext} from '../app/server/src/yxx-self-service-command.mjs';
import {secret,flags,config,browser,login,input,post,eventually,mapping,oauthOptions,origin} from './helpers/yxx-ss-009-http-fixture.mjs';
import {createYxxProfile} from '../app/server/src/p2-g2-yixiaoxiu-profile.mjs';
import {createWeComWebOAuth} from '../app/server/src/p2-g2-wecom-web-oauth.mjs';
import {createP2016CommandLedger} from '../app/server/src/p2-016-ticket-command-ledger.mjs';
import {createYxxSelfServiceOrchestrator} from '../app/server/src/yxx-self-service-orchestrator.mjs';

test('SS011 single Reporter HTTP flow preserves staff scope replay quotas logout and stop',{timeout:90000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const setup=await runtimeFixture({...context,reporterAliases:['A']}),directory=mkdtempSync(path.join(tmpdir(),'ss011-single-'));
    setup.manifest.limits={max_new_intakes:1,max_supplements:2,max_new_tickets:1,per_member_intakes:1,per_member_supplements:2};
    let runtime;
    try{
      await context.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=false WHERE id=$1::uuid',[setup.manifest.principal_ids[1]]);
      await assert.rejects(startLimitedRuntime({...setup,stateDirectory:path.join(directory,'inactive-staff'),synthetic:true}),{code:'SS010_STAFF_SCOPE'});
      await context.pool.query('UPDATE pilot_ticket.pilot_principal SET is_active=true WHERE id=$1::uuid',[setup.manifest.principal_ids[1]]);
      runtime=await startLimitedRuntime({...setup,stateDirectory:path.join(directory,'active'),synthetic:true});
      context.observeResource('ss011_roles',()=>[...runtime.children.values()].filter(child=>child.exitCode===null&&child.signalCode===null).length);
      const server={address:()=>({port:runtime.port})},a=scopedBrowser(server,setup.manifest.public_origin),b=scopedBrowser(server,setup.manifest.public_origin);
      await login(a);await login(b,'b');
      assert.equal((await b.request('/api/yixiaoxiu/bootstrap')).status,403);
      const csrf=(await a.request('/api/yixiaoxiu/bootstrap')).json().csrf_token,body=input('处方提交不了');
      const first=await a.request('/api/yixiaoxiu/requests',post(body,csrf));assert.equal(first.status,202,first.text);
      const ref=first.json().receipt.request_ref;
      const replay=await a.request('/api/yixiaoxiu/requests',post(body,csrf));assert.equal(replay.status,200,replay.text);assert.equal(replay.json().receipt.request_ref,ref);
      assert.equal((await b.request('/api/yixiaoxiu/requests/'+ref)).status,403);
      assert.equal((await b.request('/api/yixiaoxiu/requests',post(input('合成非白名单尝试'),csrf))).status,403);
      await eventually(async()=>(await a.request('/api/yixiaoxiu/requests/'+ref)).json().ticket);
      const add={schema_version:1,client_command_id:randomUUID(),expected_input_revision:'1',text:'合成补充说明'};
      assert.equal((await a.request('/api/yixiaoxiu/requests/'+ref+'/supplements',post(add,csrf))).status,202);
      assert.equal((await a.request('/api/yixiaoxiu/requests/'+ref+'/supplements',post(add,csrf))).status,200);
      assert.equal((await a.request('/api/yixiaoxiu/requests/'+ref+'/supplements',post({...add,client_command_id:randomUUID(),expected_input_revision:'2'},csrf))).status,202);
      const over=await a.request('/api/yixiaoxiu/requests/'+ref+'/supplements',post({...add,client_command_id:randomUUID(),expected_input_revision:'3'},csrf));
      assert.equal(over.status,429,over.text);
      const overIntake=await a.request('/api/yixiaoxiu/requests',post(input('合成额外报修'),csrf));assert.equal(overIntake.status,429,overIntake.text);
      await eventually(async()=>(await a.request('/api/yixiaoxiu/requests/'+ref)).json().processed_revision==='3');
      const ticket=(await context.pool.query('SELECT pilot_ticket_id::text AS id FROM intake.service_intake')).rows[0].id;
      assert.equal(runtime.cookies.length,2);assert.deepEqual([...runtime.children.keys()],['APP','WORKER']);
      const staff=scopedBrowser(server,'http://127.0.0.1:'+runtime.port,runtime.cookies[0]);
      assert.equal((await scopedBrowser(server,'http://127.0.0.1:'+runtime.port,runtime.cookies[1]).request('/api/lifecycle/bootstrap')).status,200);
      const staffCsrf=(await staff.request('/api/lifecycle/bootstrap')).json().csrf_token;
      for(const action of ['queue','accept','start','resolve','confirm']){
        const detail=(await staff.request('/api/tickets/'+ticket)).json();if(action==='queue'&&detail.status==='QUEUED')continue;
        const result=await staff.request('/api/tickets/'+ticket+'/'+action,post({client_command_id:randomUUID(),expected_version:detail.version,reason_code:'SS011_SYNTHETIC_'+action.toUpperCase()},staffCsrf));
        assert.equal(result.status,200,action+': '+result.text);
      }
      assert.equal((await a.request('/api/yixiaoxiu/requests/'+ref)).json().ticket.status,'COMPLETED');
      assert.equal((await a.request('/wecom/yixiaoxiu/logout',{method:'POST',body:{},headers:{'content-type':'application/json'}})).status,200);
      assert.equal((await a.request('/api/yixiaoxiu/requests/'+ref)).status,401);
      assert.equal((await a.request('/api/yixiaoxiu/requests',post(body,csrf))).status,401);
      writeFileSync(path.join(directory,'active','stop.request'),'synthetic single Reporter stop');
      await eventually(()=>runtime.status().status==='STOPPED');assert.equal(runtime.status().cleanup_passed,true);
      assert.deepEqual(JSON.parse(readFileSync(runtime.stateFile)).counts,{intakes:1,supplements:2,tickets:1});
    }finally{await runtime?.stop();rmSync(directory,{recursive:true,force:true});}
  }});
});

test('SS010 AC092 limited App Worker HTTP lifecycle rejects cross-member access and preserves restart budgets',{timeout:180000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const {pool}=context,fixture=await runtimeFixture(context),directory=path.join(tmpdir(),'ss010-runtime-'+randomUUID());
    fixture.manifest.public_origin='https://chengdu.mobimedical.cn';
    let runtime;
    try{
      runtime=await startLimitedRuntime({...fixture,stateDirectory:directory,synthetic:true});
      const server={address:()=>({port:runtime.port})};const a=scopedBrowser(server,fixture.manifest.public_origin),b=scopedBrowser(server,fixture.manifest.public_origin);await login(a);await login(b,'b');
      const boot=(await a.request('/api/yixiaoxiu/bootstrap')).json(),body=input('处方提交不了');
      const first=await a.request('/api/yixiaoxiu/requests',post(body,boot.csrf_token));assert.equal(first.status,202,first.text);
      const ref=first.json().receipt.request_ref;
      assert.equal((await a.request('/api/yixiaoxiu/requests',post(body,boot.csrf_token))).status,200);
      assert.equal((await b.request('/api/yixiaoxiu/requests/'+ref)).status,404);
      await eventually(async()=>(await a.request('/api/yixiaoxiu/requests/'+ref)).json().ticket);
      const ticket=(await pool.query('SELECT pilot_ticket_id::text AS id FROM intake.service_intake')).rows[0].id;
      const staff=scopedBrowser(server,'http://127.0.0.1:'+runtime.port,runtime.cookies[0]);const csrf=(await staff.request('/api/lifecycle/bootstrap')).json().csrf_token;
      assert.equal((await staff.request('/health/ready')).status,200);
      assert.equal((await a.request('/api/lifecycle/bootstrap')).status,403);
      for(const action of ['queue','accept','start','resolve','confirm']){
        const detail=(await staff.request('/api/tickets/'+ticket)).json();if(action==='queue'&&detail.status==='QUEUED')continue;
        const result=await staff.request('/api/tickets/'+ticket+'/'+action,post({client_command_id:randomUUID(),expected_version:detail.version,reason_code:'SS010_'+action.toUpperCase()},csrf));
        assert.equal(result.status,200,action+': '+result.text);
      }
      assert.equal((await a.request('/api/yixiaoxiu/requests/'+ref)).json().ticket.status,'COMPLETED');
      assert.equal((await staff.request('/api/tickets/'+randomUUID()+'/accept',post({client_command_id:randomUUID(),expected_version:'1',reason_code:'SS010'},csrf))).status,403);
      assert.equal((await staff.request('/api/conversations/'+randomUUID()+'/claim',post({client_command_id:randomUUID()},csrf))).status,403);
      assert.equal((await startLimitedRuntime({...fixture,stateDirectory:path.join(tmpdir(),'ss010-competing-'+randomUUID()),synthetic:true}).then(()=>null,e=>e.code)),'SS010_COMPETING_RUNTIME');
      assert.equal((await runtime.stop()).cleanup_passed,true);
      assert.equal(JSON.parse(readFileSync(runtime.stateFile)).counts.intakes,1);
      runtime=await startLimitedRuntime({...fixture,stateDirectory:directory,resume:true,synthetic:true});
      const renewed=scopedBrowser({address:()=>({port:runtime.port})},fixture.manifest.public_origin);await login(renewed);
      const csrf2=(await renewed.request('/api/yixiaoxiu/bootstrap')).json().csrf_token;
      const replay=await renewed.request('/api/yixiaoxiu/requests',post(body,csrf2));assert.equal(replay.status,200,replay.text);
      const attempts=await Promise.all(Array.from({length:7},()=>renewed.request('/api/yixiaoxiu/requests',post(input('谢谢'),csrf2))));
      assert.equal(attempts.filter(r=>r.status===202).length,3);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM intake.web_request_binding')).rows[0].n,4);
      assert.equal([...runtime.children.keys()].join(','),'APP,WORKER');
      writeFileSync(path.join(directory,'stop.request'),'test stop');
      await eventually(()=>runtime.status().status==='STOPPED');
      assert.equal(runtime.status().cleanup_passed,true);
      const readonly=createYxxProfile({profile:'MEMBER_SELF_SERVICE',pool,oauth:createWeComWebOAuth(oauthOptions),publicOrigin:origin,
        reporterMemberEntry:config,identityMapping:await mapping(),reporterHmacSecret:secret,
        yxxSelfService:{featureFlags:{...flags,YIXIAOXIU_SELF_SERVICE_ENABLED:false}}});
      try{
        await readonly.start();const reader=browser(readonly.server);await login(reader);
        const readBoot=(await reader.request('/api/yixiaoxiu/bootstrap')).json();assert.equal(readBoot.read_only,true);
        assert.equal((await reader.request('/api/yixiaoxiu/requests/'+ref)).status,200);
        assert.equal((await reader.request('/api/yixiaoxiu/requests',post(input('处方提交不了'),readBoot.csrf_token))).status,403);
        assert.equal((await pool.query('SELECT count(*)::int AS n FROM intake.web_request_binding')).rows[0].n,4);
      }finally{await readonly.stop();}
    }finally{await runtime?.stop();}
  }});
});

test('SS010 AC092 preflight rejects occupied port drift and resumed foreign scope without processing pending',{timeout:90000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const fixture=await runtimeFixture(context),directory=path.join(tmpdir(),'ss010-preflight-'+randomUUID());
    const incident=(await context.pool.query(`WITH deadline AS MATERIALIZED (SELECT platform.physical_epoch_ms()+86400000 AS epoch)
      INSERT INTO incident.incident(incident_no,status,confirmed_scope,service_family,symptom_family,severity,safe_title,safe_public_summary_code,owner_principal_id,retention_until,retention_until_epoch_ms)
      SELECT 'INC-'||upper(replace($1,'-','')),'CONFIRMED_LOCAL','LOCAL','TEST','TEST','LOW','公共信息系统故障','PUBLIC_IT_INCIDENT',$2::uuid,
        platform.local_from_epoch_ms(epoch),epoch FROM deadline RETURNING id::text`,[randomUUID(),fixture.manifest.principal_ids[0]])).rows[0];
    await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:directory,synthetic:true}),{code:'SS010_FORBIDDEN_ARTIFACT'});
    await context.pool.query('DELETE FROM incident.incident WHERE id=$1::uuid',[incident.id]);
    const initial=await startLimitedRuntime({...fixture,stateDirectory:directory,synthetic:true});await initial.stop();
    const guard=createLimitedGuard({manifest:fixture.manifest,member:config,secret});
    const auth={profile:'MEMBER_SELF_SERVICE',flags,write_flag:true,csrf_token:'csrf',canonical_reporter_binding:guard.bindings[0],source_corp_scope:config.corpId,source_app_scope:config.agentId,proof_ref:config.proofRef};
    const command=createYxxMemberCommandContext({store:createYxxSelfServiceStore({pool:context.pool,scopeSecret:secret}),profile:auth.profile,flags,
      authenticate:async()=>auth,recheck:Object.assign(async()=>auth,{localOnly:true}),quota:Object.assign(async()=>true,{localOnly:true})});
    const body=input('处方提交不了');await command.accept({input:body,request:post(body,'csrf')});
    const occupied=createServer();await new Promise(resolve=>occupied.listen(fixture.manifest.listen_port,'127.0.0.1',resolve));
    try{await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:directory,resume:true,synthetic:true}),{code:'SS010_PORT_UNAVAILABLE'});}
    finally{await new Promise(resolve=>occupied.close(resolve));}
    assert.equal((await context.pool.query('SELECT processed_revision::text AS revision FROM intake.web_request_binding')).rows[0].revision,'0');
    assert.equal((await context.pool.query('SELECT count(*)::int AS n FROM pilot_ticket.ticket')).rows[0].n,0);
    await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:path.join(tmpdir(),'ss010-reset-'+randomUUID()),synthetic:true}),{code:'SS010_DATABASE_SCOPE'});
    const changed=structuredClone(fixture.manifest);changed.limits.max_supplements++;
    await assert.rejects(startLimitedRuntime({...fixture,manifest:changed,stateDirectory:directory,resume:true,synthetic:true}),{code:'SS010_RESUME_BINDING_MISMATCH'});
    const stateFile=path.join(directory,'state.json'),original=readFileSync(stateFile,'utf8'),state=JSON.parse(original);
    try{
      delete state.counts;writeFileSync(stateFile,JSON.stringify(state));
      await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:directory,resume:true,synthetic:true}),{code:'SS010_RESUME_STATE_INVALID'});
      writeFileSync(stateFile,JSON.stringify({...JSON.parse(original),status:null}));
      await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:directory,resume:true,synthetic:true}),{code:'SS010_RESUME_STATE_INVALID'});
    }finally{writeFileSync(stateFile,original);}
    await context.pool.query("UPDATE intake.web_request_binding SET source_corp_scope='foreign'");
    await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:directory,resume:true,synthetic:true}),{code:'SS010_DATABASE_SCOPE'});
    await context.pool.query('UPDATE intake.web_request_binding SET source_corp_scope=$1',[config.corpId]);
    await context.pool.query("DELETE FROM platform.schema_migration WHERE migration_id='034_yxx_self_service_direct_chat_check'");
    await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:directory,resume:true,synthetic:true}),{code:'SS010_MIGRATION_NOT_READY'});
  }});
});

test('SS010 AC092 concurrent global and supplement limits count committed commands and never charge replays',{timeout:90000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const fixture=await runtimeFixture(context);fixture.manifest.limits={max_new_intakes:3,max_supplements:2,max_new_tickets:3,per_member_intakes:2,per_member_supplements:2};
    const guard=createLimitedGuard({manifest:fixture.manifest,member:config,secret}),pool=guard.protectPool(context.pool);
    const make=index=>{
      const auth={profile:'MEMBER_SELF_SERVICE',flags,write_flag:true,csrf_token:'csrf',canonical_reporter_binding:guard.bindings[index],source_corp_scope:config.corpId,source_app_scope:config.agentId,proof_ref:config.proofRef};
      return createYxxMemberCommandContext({store:createYxxSelfServiceStore({pool,scopeSecret:secret}),profile:auth.profile,flags,authenticate:async()=>auth,
        recheck:Object.assign(async()=>auth,{localOnly:true}),quota:guard.quota});
    };
    const a=make(0),b=make(1),submit=(command,body)=>command.accept({input:body,request:post(body,'csrf')});
    const body=input('系统不行'),first=await submit(a,body);
    const attempts=await Promise.allSettled(Array.from({length:7},(_,i)=>submit(i%2?a:b,input('系统不行'))));
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,2);
    assert.equal((await submit(a,body)).replayed,true);
    await assert.rejects(submit(a,{...body,description:'changed'}),{code:'YXX_COMMAND_CONFLICT'});
    const supplement={schema_version:1,client_command_id:randomUUID(),expected_input_revision:'1',text:'合成补充'};
    const add=body=>a.accept({kind:'SUPPLEMENT',requestRef:first.receipt.request_ref,input:body,request:post(body,'csrf')});
    assert.equal((await add(supplement)).replayed,false);assert.equal((await add(supplement)).replayed,true);
    await add({...supplement,client_command_id:randomUUID(),expected_input_revision:'2'});
    await assert.rejects(add({...supplement,client_command_id:randomUUID(),expected_input_revision:'3'}),{code:'YXX_MEMBER_QUOTA_EXCEEDED'});
    assert.deepEqual(await guard.inspect(context.pool),{intakes:3,supplements:2,tickets:0});
  }});
});

test('SS010 AC093 commit-time revocation rolls back facts and new runs cannot reset persisted scope',{timeout:90000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const fixture=await runtimeFixture(context);let revoked=false;
    const guard=createLimitedGuard({manifest:fixture.manifest,member:config,secret,isStopped:()=>revoked}),pool=guard.protectPool(context.pool);
    const auth={profile:'MEMBER_SELF_SERVICE',flags,write_flag:true,csrf_token:'csrf',canonical_reporter_binding:guard.bindings[0],source_corp_scope:config.corpId,source_app_scope:config.agentId,proof_ref:config.proofRef};
    const recheck=Object.assign(async()=>{revoked=true;return auth;},{localOnly:true});
    const command=createYxxMemberCommandContext({store:createYxxSelfServiceStore({pool,scopeSecret:secret}),profile:auth.profile,flags,authenticate:async()=>auth,recheck,quota:guard.quota});
    const body=input('处方提交不了');await assert.rejects(command.accept({input:body,request:post(body,'csrf')}),{code:'SS010_WINDOW_CLOSED'});
    assert.equal((await context.pool.query('SELECT count(*)::int AS n FROM intake.web_command_receipt')).rows[0].n,0);
    revoked=false;
    const tx=await pool.connect();try{await tx.query('BEGIN');await tx.query('SELECT 1');revoked=true;await assert.rejects(tx.query('COMMIT'),{code:'SS010_WINDOW_CLOSED'});await tx.query('ROLLBACK');}finally{tx.release();}
    revoked=false;
    const seeded=await createYxxSelfServiceStore({pool:context.pool,scopeSecret:secret}).accept({scope:{scopeHash:guard.bindings[0],sourceCorpScope:config.corpId,sourceAppScope:config.agentId,proofRef:config.proofRef},input:body});
    await createYxxSelfServiceOrchestrator({pool:context.pool,profile:'MEMBER_SELF_SERVICE',featureFlags:flags}).processOne({requestRef:seeded.receipt.request_ref});
    const ticketId=(await context.pool.query('SELECT pilot_ticket_id::text AS id FROM intake.service_intake')).rows[0].id;assert.ok(ticketId);
    const ledger=createP2016CommandLedger({pool});
    await assert.rejects(ledger.execute({command:{client_command_id:randomUUID(),action:'queue',ticket_id:ticketId},authorize:async()=>({principal:{principal_id:fixture.manifest.principal_ids[0]}}),
      run:async()=>{revoked=true;throw Error('ordinary business error');}}),{code:'SS010_WINDOW_CLOSED'});
    assert.equal((await context.pool.query('SELECT count(*)::int AS n FROM pilot_ticket.ticket_command_receipt')).rows[0].n,0);
    const missing=path.join(tmpdir(),'ss010-missing-'+randomUUID());await assert.rejects(startLimitedRuntime({...fixture,stateDirectory:missing,resume:true,synthetic:true}),{code:'SS010_RESUME_STATE_REQUIRED'});
    const wrong=structuredClone(fixture.manifest);wrong.database.oid='1';await assert.rejects(startLimitedRuntime({...fixture,manifest:wrong,stateDirectory:missing,synthetic:true}),{code:'SS010_DATABASE_IDENTITY_MISMATCH'});
  }});
});
test('SS010 AC094 lost controller IPC stops roles without starting a Gateway or deleting facts',{timeout:90000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const fixture=await runtimeFixture(context);let runtime;
    try{
      runtime=await startLimitedRuntime({...fixture,stateDirectory:path.join(tmpdir(),'ss010-loss-'+randomUUID()),synthetic:true});
      runtime.children.get('APP').disconnect();
      await eventually(()=>runtime.status().status==='STOPPED');
      assert.equal(runtime.status().reason,'ROLE_EXITED');assert.equal(runtime.children.has('GATEWAY'),false);
      assert.ok([...runtime.children.values()].every(child=>child.exitCode!==null||child.signalCode!==null));
      assert.deepEqual(runtime.status().counts,{intakes:0,supplements:0,tickets:0});
    }finally{await runtime?.stop();}
  }});
});

test('SS010 current PG18 catalog starts the limited roles and rejects index, constraint and receipt drift',{timeout:180000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const setup=await runtimeFixture({...context,fullSchema:true});
    const directory=mkdtempSync(path.join(tmpdir(),'ss010-current-'));
    const start=()=>startLimitedRuntime({...setup,stateDirectory:path.join(directory,randomUUID()),synthetic:true});
    const {pool}=context;
    try{
      const runtime=await start();
      try{
        const staff=scopedBrowser({address:()=>({port:runtime.port})},'http://127.0.0.1:'+runtime.port,runtime.cookies[0]);
        const health=await staff.request('/health/ready');
        assert.equal(health.status,200,health.text);
        assert.equal(health.json().checks.ss010_catalog,true);
      }finally{assert.equal((await runtime.stop()).cleanup_passed,true);}
      for(const migrate of [migrateFkIndexes,migrateRetentionTimeContract]){
        assert.equal((await migrate({databaseUrl:context.databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
        const single=await start();
        try{assert.equal(single.status().status,'RUNNING');}
        finally{assert.equal((await single.stop()).cleanup_passed,true);}
        assert.equal((await migrate({databaseUrl:context.databaseUrl,mode:'apply'})).status,'APPLIED');
      }
      const index='intake.service_intake_retention_epoch_idx';
      const [{ddl}]=(await pool.query('SELECT pg_get_indexdef($1::regclass) AS ddl',[index])).rows;
      const constraint='web_command_receipt_schema_check';
      const [{original}]=(await pool.query("SELECT pg_get_constraintdef(oid) AS original FROM pg_constraint WHERE conrelid='intake.web_command_receipt'::regclass AND conname=$1",[constraint])).rows;
      for(const [change,restore] of [
        ['CREATE INDEX ss010_extra_idx ON intake.service_intake (id)','DROP INDEX intake.ss010_extra_idx'],
        ['DROP INDEX '+index,ddl],
        ['ALTER TABLE intake.web_command_receipt DROP CONSTRAINT '+constraint+', ADD CONSTRAINT '+constraint+' CHECK (true)',
          'ALTER TABLE intake.web_command_receipt DROP CONSTRAINT '+constraint+', ADD CONSTRAINT '+constraint+' '+original],
      ]){
        await pool.query(change);
        try{await assert.rejects(start,{code:'YXX_SELF_SERVICE_CATALOG_DRIFT'});}
        finally{await pool.query(restore);}
      }
      await pool.query("UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id='064_yixiaoxiu_h5_member_service'");
      await assert.rejects(start,{code:'SS010_MIGRATION_NOT_READY'});
    }finally{rmSync(directory,{recursive:true,force:true});}
  }});
});

test('SS010 accepts the v4 release and v3 rollback, rejects partial or unregistered 080 indexes',{timeout:180000},async t=>{
  await withSS009Database({testContext:t,databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'ss010',run:async context=>{
    const setup=await runtimeFixture({...context,fullSchema:'v4'});
    const directory=mkdtempSync(path.join(tmpdir(),'ss010-v4-'));
    const start=()=>startLimitedRuntime({...setup,stateDirectory:path.join(directory,randomUUID()),synthetic:true});
    const {pool,databaseUrl}=context;
    async function checkRoles(){
      const checks=await workbenchReleaseSchemaChecks(pool);
      assert.equal(checks.workbench_read_indexes_schema,true);
      requireWorkbenchSchemas(checks,'HUMAN_WORKBENCH');
      const runtime=await start();
      try{
        const staff=scopedBrowser({address:()=>({port:runtime.port})},'http://127.0.0.1:'+runtime.port,runtime.cookies[0]);
        const health=await staff.request('/health/ready');
        assert.equal(health.status,200,health.text);
        assert.equal(health.json().checks.ss010_catalog,true);
      }finally{assert.equal((await runtime.stop()).cleanup_passed,true);}
    }
    async function rejectsDrift(code){
      const checks=await workbenchReleaseSchemaChecks(pool);
      assert.equal(checks.workbench_read_indexes_schema,false);
      for(const profile of ['HUMAN_WORKBENCH','P2_016']){
        assert.throws(()=>requireWorkbenchSchemas(checks,profile),{message:profile+'_SCHEMA_REQUIRED:workbench_read_indexes_schema'});
      }
      await assert.rejects(start,{code});
    }
    try{
      await checkRoles();
      const ticketIndex='pilot_ticket.ticket_event_last_transition_idx';
      const intakeIndex='intake.manual_review_resolved_board_idx';
      const definition=async name=>(await pool.query('SELECT pg_get_indexdef($1::regclass) AS ddl',[name])).rows[0].ddl;
      const ticketDdl=await definition(ticketIndex);
      for(const [name,code] of [[intakeIndex,'YXX_SELF_SERVICE_CATALOG_DRIFT'],[ticketIndex,'SS010_MIGRATION_NOT_READY']]){
        const ddl=await definition(name);
        await pool.query('DROP INDEX '+name);
        try{await rejectsDrift(code);}finally{await pool.query(ddl);}
      }
      const marker=[WORKBENCH_READ_INDEXES_MIGRATION_ID];
      const original=(await pool.query('SELECT checksum_sha256 FROM platform.schema_migration WHERE migration_id=$1',marker)).rows[0];
      await pool.query("UPDATE platform.schema_migration SET checksum_sha256=repeat('0',64) WHERE migration_id=$1",marker);
      try{await rejectsDrift('SS010_MIGRATION_NOT_READY');}
      finally{await pool.query('UPDATE platform.schema_migration SET checksum_sha256=$2 WHERE migration_id=$1',[...marker,original.checksum_sha256]);}

      assert.equal((await migrateWorkbenchReadIndexes({databaseUrl,mode:'rollback'})).status,'ROLLED_BACK');
      await checkRoles();
      // A lone Ticket Event index would pass a check limited to the nine Intake relations.
      await pool.query(ticketDdl);
      await rejectsDrift('SS010_MIGRATION_NOT_READY');
    }finally{rmSync(directory,{recursive:true,force:true});}
  }});
});
