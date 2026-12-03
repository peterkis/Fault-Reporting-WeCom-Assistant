import {setTimeout as delay} from 'node:timers/promises';
import {createYxxH5Lifecycle} from '../app/server/src/yxx-h5-v2-lifecycle.mjs';
import {withT11Fixture} from './helpers/t11-completion-fixture.mjs';
import {t25WebOrigin} from './helpers/t25-web-origin-fixture.mjs';
import {observeBlockedQuery,withParentTimeout} from './helpers/card42b-parent-prelock-timeout.mjs';
import {origin,secret,flags,config,oauthOptions,mapping,browser,login,input,post} from './helpers/yxx-ss-009-http-fixture.mjs';
import {once} from 'node:events';
import {createYxxSelfServiceExtension} from '../app/server/src/yxx-self-service-runtime.mjs';
import {createWeComOAuthServer} from '../app/server/src/p2-g2-wecom-oauth-server.mjs';
import {createWeComWebOAuth} from '../app/server/src/p2-g2-wecom-web-oauth.mjs';
import {applyFullSchemaThrough078} from './helpers/full-schema-migrations.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createYxxSelfServiceStore } from '../app/server/src/yxx-self-service-store.mjs';
import { createYxxMemberCommandContext } from '../app/server/src/yxx-self-service-command.mjs';
import { createYxxSelfServiceSupplement } from '../app/server/src/yxx-self-service-supplement.mjs';
import { createYxxSelfServiceOrchestrator } from '../app/server/src/yxx-self-service-orchestrator.mjs';
import { createP2016ManualReviewFacade } from '../app/server/src/p2-016-manual-review-facade.mjs';
import { createPilotAccessService } from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import { createTicketActionService } from '../app/server/src/p1-006-ticket-state-actions.mjs';
import { migrateCurrentBaselineWithYxx } from '../app/server/scripts/migrate-current-baseline.mjs';
import { migrateServiceClosure } from '../app/server/scripts/service-closure-migrate.mjs';
import { migrateCompletionDismissal } from '../app/server/scripts/completion-dismissal-migrate.mjs';
import { migrateNotificationVocabulary } from '../app/server/scripts/notification-vocabulary-migrate.mjs';
import {migrateSystemClosureRestore} from '../app/server/scripts/system-closure-restore-migrate.mjs';
import { applyFullSchemaThrough077 } from './helpers/full-schema-migrations.mjs';
import { withP2016IsolatedDatabase, assertNoP2016Residual } from './helpers/p2-016-postgres-harness.mjs';

const databaseUrl = process.env.PILOT_DATABASE_URL;
const FLAGS = Object.freeze({ YIXIAOXIU_SELF_SERVICE_ENABLED: true, YIXIAOXIU_MY_REPORTS_ENABLED: true });
const SECRET = 'synthetic-yxx-ss006-secret-at-least-32';

function scope(label) {
  return Object.freeze({
    scopeHash: createHash('sha256').update(`yxx-ss006-${label}`).digest('hex'),
    sourceCorpScope: 'synthetic-corp', sourceAppScope: 'synthetic-app', proofRef: 'tests/yxx-ss-006',
  });
}

function auth(scopeValue) {
  return {
    profile: 'MEMBER_SELF_SERVICE', flags: FLAGS, write_flag: true, csrf_token: 'synthetic-ss006-csrf',
    session_generation: 'generation-1', canonical_reporter_binding: scopeValue.scopeHash,
    source_corp_scope: scopeValue.sourceCorpScope, source_app_scope: scopeValue.sourceAppScope,
    proof_ref: scopeValue.proofRef,
  };
}

function commandFor(store, scopeValue, quotaCheck=async()=>true) {
  const context = auth(scopeValue);
  const recheck = Object.assign(async () => context, { localOnly: true });
  const quota = Object.assign(quotaCheck, { localOnly: true });
  const command = createYxxMemberCommandContext({ store, profile: 'MEMBER_SELF_SERVICE', flags: FLAGS,
    authenticate: async () => context, recheck, quota });
  return { command, supplement: createYxxSelfServiceSupplement({ command }), request: (id) => ({
    headers: { 'x-csrf-token': context.csrf_token, 'idempotency-key': id },
  }) };
}

function submit(description, clientCommandId = randomUUID(), location = { text: '本部住院楼8层护士站', unknown: false }) {
  return { schema_version: 1, client_command_id: clientCommandId, description, location,
    service_code: null, impact_scope: 'SINGLE_WORKSTATION', reported_department_text: null, extension: null };
}

function supplement(text, expectedInputRevision, clientCommandId = randomUUID()) {
  return { schema_version: 1, client_command_id: clientCommandId,
    expected_input_revision: String(expectedInputRevision), text };
}

async function pendingReview(pool, requestRef) {
  return (await pool.query(`SELECT r.id::text,r.row_version::text FROM intake.manual_review_item r
    JOIN intake.web_request_binding b ON b.intake_id=r.service_intake_id
    WHERE b.request_ref=$1 AND r.status='PENDING' ORDER BY r.created_at DESC LIMIT 1`, [requestRef])).rows[0];
}

test('SS-006 accepts ordered supplements, replays idempotently, and fences concurrent stale versions', { skip: !databaseUrl, timeout: 180_000 }, async () => {
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'yxx006acc', run: async ({ pool, databaseUrl: isolated }) => {
    await migrateCurrentBaselineWithYxx({ databaseUrl: isolated });
    const memberA = scope('a');
    const memberB = scope('b');
    const store = createYxxSelfServiceStore({ pool, scopeSecret: SECRET });
    const a = commandFor(store, memberA);
    const b = commandFor(store, memberB);
    const initial = submit('原始报修内容');
    const accepted = await a.command.accept({ request: a.request(initial.client_command_id), input: initial });
    const quotaBody=submit('配额查询（合成）'),fault=commandFor(store,memberA,async({transaction})=>{
      await transaction.query("DO $quota$ BEGIN RAISE EXCEPTION '（合成）quota' USING ERRCODE='40P01'; END $quota$");return true;
    });
    await assert.rejects(fault.command.accept({request:fault.request(quotaBody.client_command_id),input:quotaBody}),{code:'40P01'});
    assert.equal((await pool.query('SELECT 1 FROM intake.web_command_receipt WHERE client_command_id=$1',[quotaBody.client_command_id])).rowCount,0);
    assert.equal((await a.command.accept({request:a.request(quotaBody.client_command_id),input:quotaBody})).replayed,false);
    const first = supplement('第一条补充', 1);
    const firstAccepted = await a.supplement.accept({ request: a.request(first.client_command_id), input: first,
      requestRef: accepted.receipt.request_ref });
    const replay = await a.supplement.accept({ request: a.request(first.client_command_id), input: first,
      requestRef: accepted.receipt.request_ref });
    assert.equal(firstAccepted.receipt.accepted_revision, '2');
    assert.equal(replay.replayed, true);
    const second = supplement('第二条补充', 2);
    assert.equal((await a.supplement.accept({ request: a.request(second.client_command_id), input: second,
      requestRef: accepted.receipt.request_ref })).receipt.accepted_revision, '3');
    const facts = (await pool.query(`SELECT b.input_revision,b.processed_revision,
      (SELECT count(*)::integer FROM intake.web_submission s WHERE s.intake_id=b.intake_id) AS submissions,
      (SELECT count(*)::integer FROM intake.web_command_receipt r WHERE r.result_intake_id=b.intake_id) AS receipts,
      (SELECT count(*)::integer FROM intake.service_intake_event e WHERE e.intake_id=b.intake_id AND e.event_type='intake.web_supplement_added') AS supplement_events
      FROM intake.web_request_binding b WHERE b.request_ref=$1`, [accepted.receipt.request_ref])).rows[0];
    assert.deepEqual(facts, { input_revision: '3', processed_revision: '0', submissions: 3, receipts: 3, supplement_events: 2 });
    const original = (await pool.query(`SELECT safe_content->>'description' AS description FROM intake.web_submission
      WHERE intake_id=(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1) AND kind='SUBMIT'`, [accepted.receipt.request_ref])).rows[0];
    assert.equal(original.description, '原始报修内容');
    const beforeCross = await pool.query(`SELECT input_revision,processed_revision FROM intake.web_request_binding WHERE request_ref=$1`, [accepted.receipt.request_ref]);
    const cross = supplement('越权补充', 3);
    await assert.rejects(b.supplement.accept({ request: b.request(cross.client_command_id), input: cross,
      requestRef: accepted.receipt.request_ref }), { code: 'YXX_NOT_FOUND' });
    assert.deepEqual((await pool.query(`SELECT input_revision,processed_revision FROM intake.web_request_binding WHERE request_ref=$1`, [accepted.receipt.request_ref])).rows,
      beforeCross.rows);

    const writer=await pool.connect();
    let reading;
    try{
      await writer.query('BEGIN');
      const extra=supplement('读写竞争（合成）',3);
      await writer.query('SELECT pg_advisory_xact_lock(hashtext($1))',[memberA.scopeHash+':'+extra.client_command_id]);
      await writer.query('SELECT i.id FROM intake.service_intake i JOIN intake.web_request_binding b ON b.intake_id=i.id WHERE b.request_ref=$1 FOR NO KEY UPDATE OF i',[accepted.receipt.request_ref]);
      reading=store.getRequest({scope:memberA,requestRef:accepted.receipt.request_ref});void reading.catch(()=>{});
      const writerPid=(await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,until=Date.now()+5000;
      for(;;){
        const waiter=await pool.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))",[writerPid]);
        if(waiter.rowCount===1)break;
        assert.ok(Date.now()<until,'member detail must wait for the writer');await new Promise(resolve=>setTimeout(resolve,10));
      }
      const added=await store.accept({transaction:writer,scope:memberA,requestRef:accepted.receipt.request_ref,kind:'SUPPLEMENT',input:extra});
      assert.equal(added.receipt.accepted_revision,'4');await writer.query('COMMIT');
      const detail=await reading;assert.equal(detail.input_revision,'4');assert.equal(detail.supplements.at(-1)?.text,extra.text);
    }finally{await writer.query('ROLLBACK');writer.release();await reading?.catch(()=>{});}

    const concurrentRoot = submit('并发根报修');
    const concurrentAccepted = await a.command.accept({ request: a.request(concurrentRoot.client_command_id), input: concurrentRoot });
    const one = supplement('并发补充一', 1);
    const two = supplement('并发补充二', 1);
    const results = await Promise.allSettled([
      a.supplement.accept({ request: a.request(one.client_command_id), input: one, requestRef: concurrentAccepted.receipt.request_ref }),
      a.supplement.accept({ request: a.request(two.client_command_id), input: two, requestRef: concurrentAccepted.receipt.request_ref }),
    ]);
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(results.filter((item) => item.status === 'rejected' && item.reason?.code === 'YXX_VERSION_CONFLICT').length, 1);
    assert.deepEqual((await pool.query(`SELECT input_revision,processed_revision,
      (SELECT count(*)::integer FROM intake.web_submission s WHERE s.intake_id=b.intake_id) AS submissions
      FROM intake.web_request_binding b WHERE b.request_ref=$1`, [concurrentAccepted.receipt.request_ref])).rows[0],
      { input_revision: '2', processed_revision: '0', submissions: 2 });
  } });
  await assertNoP2016Residual({ databaseUrl });
});

test('member supplement parent timeouts keep YXX_UNAVAILABLE and the original acceptance/replay statuses',{skip:!databaseUrl,timeout:120000},async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'yxx006wait',run:async({pool,databaseUrl:isolated})=>{
    await applyFullSchemaThrough078(isolated);
    let faultId=null;
    const quota=Object.assign(async({transaction,client_command_id})=>{
      if(client_command_id===faultId){faultId=null;await transaction.query("DO $quota$ BEGIN RAISE EXCEPTION '（合成）quota' USING ERRCODE='40P01'; END $quota$");}
      return true;
    },{localOnly:true});
    const oauth=createWeComWebOAuth(oauthOptions),runtime=createYxxSelfServiceExtension({profile:'MEMBER_SELF_SERVICE',pool,publicOrigin:origin,oauth,
      reporterMemberEntry:config,identityMapping:await mapping(),reporterHmacSecret:secret,featureFlags:flags,quota});
    const server=createWeComOAuthServer({oauth,publicOrigin:origin,profile:'MEMBER_SELF_SERVICE',memberHandler:runtime.handler});
    try{
      server.listen(0,'127.0.0.1');await once(server,'listening');const member=browser(server);await login(member);
      const csrf=(await member.request('/api/yixiaoxiu/bootstrap')).json().csrf_token;
      const submitBody=input('检查父行等待（合成）'),submitRequest=()=>member.request('/api/yixiaoxiu/requests',post(submitBody,csrf));
      faultId=submitBody.client_command_id;const quotaFailure=await submitRequest();assert.equal(quotaFailure.status,503);assert.deepEqual(quotaFailure.json(),{error:{code:'YXX_UNAVAILABLE',retryable:true}});
      assert.equal((await pool.query('SELECT id FROM intake.web_command_receipt WHERE client_command_id=$1',[submitBody.client_command_id])).rowCount,0);
      const initial=await submitRequest();assert.equal(initial.status,202,initial.text);
      const ref=initial.json().receipt.request_ref,path='/api/yixiaoxiu/requests/'+ref+'/supplements';
      const hold=gate=>gate.query('SELECT i.id FROM intake.service_intake i JOIN intake.web_request_binding b ON b.intake_id=i.id WHERE b.request_ref=$1 FOR NO KEY UPDATE OF i',[ref]);
      await withParentTimeout(pool,hold,/^SELECT i\.id FROM intake\.web_request_binding b JOIN intake\.service_intake i[\s\S]*FOR SHARE OF i$/u,'lock_timeout',submitRequest,async failed=>{
        assert.equal(failed.status,503);assert.deepEqual(failed.json(),{error:{code:'YXX_UNAVAILABLE',retryable:true}});
        assert.equal((await pool.query('SELECT id FROM intake.web_command_receipt WHERE client_command_id=$1',[submitBody.client_command_id])).rowCount,1);
      });
      const stored=await submitRequest();assert.equal(stored.status,200);assert.deepEqual(stored.json(),{...initial.json(),replayed:true});
      let revision=1;
      for(const setting of ['lock_timeout','statement_timeout']){
        const body=supplement('补充说明（合成）',revision),send=()=>member.request(path,post(body,csrf));
        await withParentTimeout(pool,hold,
          /^SELECT i\.id FROM intake\.web_request_binding b JOIN intake\.service_intake i[\s\S]*FOR NO KEY UPDATE OF i$/u,setting,send,async failed=>{
            assert.equal(failed.status,503);assert.deepEqual(failed.json(),{error:{code:'YXX_UNAVAILABLE',retryable:true}});
            assert.equal((await pool.query('SELECT id FROM intake.web_command_receipt WHERE client_command_id=$1',[body.client_command_id])).rowCount,0);
            assert.equal((await pool.query('SELECT input_revision::int AS revision FROM intake.web_request_binding WHERE request_ref=$1',[ref])).rows[0].revision,revision);
          });
        const retry=await send();assert.equal(retry.status,202,retry.text);assert.equal(retry.json().replayed,false);
        const replay=await send();assert.equal(replay.status,200);assert.deepEqual(replay.json(),{...retry.json(),replayed:true});
        assert.equal(retry.json().receipt.accepted_revision,String(++revision));
      }
    }finally{await runtime.close();oauth.close();if(server.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  }});
});

test('SS-006 receipt replay retains the final 500 ms of a renewed WEB request',{skip:!databaseUrl},async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'s4subsecond',run:async({pool,databaseUrl:isolated})=>{
    await applyFullSchemaThrough078(isolated);
    const retentionMs=60_000;let epoch=Date.UTC(2046,0,1,0,0,0,750);
    const setClock=()=>pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE AS 'SELECT ${epoch}::bigint'`);
    await setClock();
    await pool.query("CREATE OR REPLACE FUNCTION platform.local_now() RETURNS timestamp without time zone LANGUAGE sql STABLE AS 'SELECT platform.local_from_epoch_ms(platform.physical_epoch_ms())'");
    const store=createYxxSelfServiceStore({pool,retentionMs,now:()=>String(epoch)}),member=scope('subsecond');
    const initial=await store.accept({scope:member,input:submit('留存边界报修（合成）')});
    const command={scope:member,requestRef:initial.receipt.request_ref,kind:'SUPPLEMENT',input:supplement('续期补充（合成）',1)};
    const accepted=await store.accept(command);assert.equal(accepted.replayed,false);
    epoch+=retentionMs-500;await setClock();
    assert.deepEqual(await store.accept(command),{...accepted,replayed:true});
    await assert.rejects(store.accept({...command,input:supplement('新补充（合成）',2)}),{code:'YXX_NOT_FOUND',status:404});
  }});
});

test('SS-006 already-expired WEB supplement returns 404 without waiting for its locked Intake',{skip:!databaseUrl},async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'s4expired',run:async({pool,databaseUrl:isolated})=>{
    await applyFullSchemaThrough078(isolated);
    const oauth=createWeComWebOAuth(oauthOptions),runtime=createYxxSelfServiceExtension({profile:'MEMBER_SELF_SERVICE',pool,publicOrigin:origin,oauth,
      reporterMemberEntry:config,identityMapping:await mapping(),reporterHmacSecret:secret,featureFlags:flags});
    const server=createWeComOAuthServer({oauth,publicOrigin:origin,profile:'MEMBER_SELF_SERVICE',memberHandler:runtime.handler});
    try{
      server.listen(0,'127.0.0.1');await once(server,'listening');const member=browser(server);await login(member);
      const csrf=(await member.request('/api/yixiaoxiu/bootstrap')).json().csrf_token;
      for(const expire of [
        'UPDATE intake.web_request_binding SET retention_until_epoch_ms=0,retention_until=platform.local_from_epoch_ms(0) WHERE request_ref=$1 RETURNING intake_id',
        'UPDATE intake.service_intake SET retention_until_epoch_ms=0,retention_until=platform.local_from_epoch_ms(0) WHERE id=(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1) RETURNING id AS intake_id',
      ]){
        const initial=await member.request('/api/yixiaoxiu/requests',post(input('过期报修（合成）'),csrf));assert.equal(initial.status,202,initial.text);
        const ref=initial.json().receipt.request_ref,body=supplement('过期补充（合成）',1),gate=await pool.connect();let pending;
        try{
          const expired=await gate.query(expire,[ref]);
          assert.equal(expired.rowCount,1);await gate.query('BEGIN');
          assert.equal((await gate.query('SELECT id FROM intake.service_intake WHERE id=$1 FOR NO KEY UPDATE',[expired.rows[0].intake_id])).rowCount,1);
          const deadline=Date.now()+5000;let settled=false;
          pending=member.request('/api/yixiaoxiu/requests/'+ref+'/supplements',post(body,csrf)).finally(()=>{settled=true;});
          void pending.catch(()=>{});
          while(!settled){
            await gate.query('SELECT pg_stat_clear_snapshot()');
            const waiting=await gate.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pg_backend_pid()=ANY(pg_blocking_pids(pid))");
            assert.equal(waiting.rowCount,0,'an already-expired request must not wait for the Intake');
            assert.ok(Date.now()<deadline,'request must settle while the Intake is locked');
          }
          const denied=await pending;assert.equal(denied.status,404);assert.equal(denied.json().error.code,'YXX_NOT_FOUND');
          assert.equal((await gate.query('SELECT 1 FROM intake.web_command_receipt WHERE client_command_id=$1',[body.client_command_id])).rowCount,0);
        }finally{await gate.query('ROLLBACK');gate.release();await pending;}
      }
    }finally{await runtime.close();oauth.close();if(server.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  }});
});

async function observeChildWait(gate,fragment){
  const until=Date.now()+5000;
  for(;;){
    await gate.query('SELECT pg_stat_clear_snapshot()');
    const waiting=await gate.query("SELECT query FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pg_backend_pid()=ANY(pg_blocking_pids(pid))");
    if(waiting.rows.some(row=>row.query.includes(fragment)))return;
    assert.ok(Date.now()<until,'expected blocked statement: '+fragment);await delay(10);
  }
}

test('SS-006 supplement and H5 urge agree on intake before binding',{skip:!databaseUrl},async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'s4urge',run:async({pool,databaseUrl:isolated})=>{
    await applyFullSchemaThrough078(isolated);
    const store=createYxxSelfServiceStore({pool,h5Enabled:true}),member=scope('urge'),request=await store.accept({scope:member,input:{
      schema_version:2,client_command_id:randomUUID(),intent:'FAULT',description:'门诊打印机无法打印处方（合成）',location:{text:null,unknown:true},media_refs:[]}});
    const requestRef=request.receipt.request_ref,worker=createYxxSelfServiceOrchestrator({pool,profile:'MEMBER_SELF_SERVICE',featureFlags:FLAGS});
    const processed=await worker.processOne({requestRef});assert.ok(processed.ticket_id,JSON.stringify(processed));
    const ticket=(await pool.query('SELECT version FROM pilot_ticket.ticket WHERE id=$1',[processed.ticket_id])).rows[0];
    const lifecycle=createYxxH5Lifecycle({pool,scopeSecret:SECRET,enabled:true}),gate=await pool.connect(),extra=supplement('已经重启（合成）',1);
    let urge;
    try{
      await gate.query('BEGIN');await gate.query('SELECT pg_advisory_xact_lock(hashtext($1))',[member.scopeHash+':'+extra.client_command_id]);
      await gate.query('SELECT i.id FROM intake.service_intake i JOIN intake.web_request_binding b ON i.id=b.intake_id WHERE b.request_ref=$1 FOR NO KEY UPDATE OF i',[requestRef]);
      urge=lifecycle.urge({scope:member,requestRef,input:{schema_version:1,client_command_id:randomUUID(),expected_ticket_version:ticket.version}});void urge.catch(()=>{});
      await observeChildWait(gate,'FOR NO KEY UPDATE OF i');
      const saved=await store.acceptInTransaction({transaction:gate,kind:'SUPPLEMENT',scope:member,requestRef,input:extra});assert.equal(saved.receipt.accepted_revision,'2');
      await gate.query('COMMIT');assert.equal((await urge).purpose,'URGE');
      assert.deepEqual((await pool.query('SELECT command_kind FROM intake.web_command_receipt WHERE result_request_ref=$1 ORDER BY command_kind',[requestRef])).rows.map(row=>row.command_kind),['SUBMIT','SUPPLEMENT','URGE']);
    }finally{await gate.query('ROLLBACK');gate.release();await urge?.catch(()=>{});}
  }});
});

test('SS-006 original retention fences supplement renewal and worker effects after child waits',{skip:!databaseUrl},async()=>{
  await withP2016IsolatedDatabase({databaseUrl,purpose:'s4late',run:async({pool,databaseUrl:isolated})=>{
    await applyFullSchemaThrough078(isolated);
    const store=createYxxSelfServiceStore({pool}),member=scope('late'),worker=createYxxSelfServiceOrchestrator({pool,profile:'MEMBER_SELF_SERVICE',featureFlags:FLAGS});
    for(const kind of ['supplement','worker']){
      const request=await store.accept({scope:member,input:submit('打印机无法打印处方（合成）')}),requestRef=request.receipt.request_ref;
      const intake=(await pool.query('SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1',[requestRef])).rows[0].intake_id;
      const deadline=String((Math.floor(Date.now()/1000)+4)*1000),gate=await pool.connect();let pending;
      try{
        const table=kind==='worker'?'web_submission':'web_request_binding';
        await gate.query('UPDATE intake.'+table+' SET retention_until_epoch_ms=$2,retention_until=platform.local_from_epoch_ms($2) WHERE intake_id=$1',[intake,deadline]);
        await gate.query('BEGIN');
        await gate.query(kind==='worker'?'SELECT id FROM intake.channel_leg WHERE source_intake_id=$1 FOR UPDATE':'SELECT id FROM intake.web_submission WHERE intake_id=$1 FOR UPDATE',[intake]);
        pending=kind==='worker'?worker.processOne({requestRef}):store.accept({scope:member,requestRef,kind:'SUPPLEMENT',input:supplement('迟到的补充（合成）',1)});
        void pending.catch(()=>{});await observeChildWait(gate,kind==='worker'?'FROM intake.channel_leg WHERE source_intake_id':'FROM intake.web_submission WHERE intake_id');
        assert.ok(Date.now()<Number(deadline));while(Date.now()<Number(deadline))await delay(20);
        await gate.query('COMMIT');
        if(kind==='worker'){const result=await pending;assert.equal(result.processed,false);assert.equal(result.error_code,'YXX_WEB_INPUT_SNAPSHOT_MISSING');}
        else await assert.rejects(pending,{code:'YXX_NOT_FOUND'});
        assert.deepEqual((await gate.query(`SELECT b.input_revision::int AS input,b.processed_revision::int AS processed,
          (SELECT count(*)::int FROM intake.web_command_receipt WHERE result_intake_id=b.intake_id) AS receipts,
          (SELECT count(*)::int FROM intake.deterministic_decision WHERE service_intake_id=b.intake_id) AS decisions,
          (SELECT count(*)::int FROM pilot_ticket.ticket WHERE source_intake_id=b.intake_id) AS tickets
          FROM intake.web_request_binding b WHERE b.intake_id=$1`,[intake])).rows,[{input:1,processed:0,receipts:1,decisions:0,tickets:0}]);
        assert.equal((await gate.query('SELECT retention_until_epoch_ms::text AS epoch FROM intake.'+table+' WHERE intake_id=$1',[intake])).rows[0].epoch,deadline);
      }finally{await gate.query('ROLLBACK');gate.release();await pending?.catch(()=>{});}
    }
  }});
});

test('SS-006 preserves review history across both resolution orders and keeps one Ticket', { skip: !databaseUrl, timeout: 240_000 }, async () => {
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'yxx006rce', run: async ({ pool, databaseUrl: isolated }) => {
    await migrateCurrentBaselineWithYxx({ databaseUrl: isolated });
    const memberScope = scope('review');
    const store = createYxxSelfServiceStore({ pool, scopeSecret: SECRET });
    const member = commandFor(store, memberScope);
    const failingOrchestrator = createYxxSelfServiceOrchestrator({ pool, profile: 'MEMBER_SELF_SERVICE', featureFlags: FLAGS,
      ruleEngine: { catalog_version: 'SS006', rule_set_version: 'SS006', evaluate() { throw new Error('synthetic rule outage'); } } });
    const principal = await createPilotAccessService({ pool }).upsertPrincipal({
      wecomUserId: 'yxx-ss006-reviewer', displayName: 'YXX SS006 审核', roles: ['ADMIN'], resolverTeamIds: ['PILOT_IT'],
    });
    const facade = createP2016ManualReviewFacade({ pool, enabled: true });

    const reviewFirstBody = submit('审核先于补充', randomUUID(), { text: null, unknown: true });
    const reviewFirst = await member.command.accept({ request: member.request(reviewFirstBody.client_command_id), input: reviewFirstBody });
    assert.equal((await failingOrchestrator.processOne({ requestRef: reviewFirst.receipt.request_ref })).processed, true);
    const reviewFirstRow = await pendingReview(pool, reviewFirst.receipt.request_ref);
    const confirmed = await facade.resolveManualReview({ authContext: { principal_id: principal.id }, reviewId: reviewFirstRow.id,
      body: { client_command_id: randomUUID(), expected_row_version: reviewFirstRow.row_version,
        resolution_code: 'CONFIRM_TICKET_ELIGIBLE', resolution_reason_code: 'SS006_REVIEW_FIRST' } });
    assert.equal(confirmed.ok, true);
    const reviewFirstSupplement = supplement('审核后的新增事实', 1);
    await member.supplement.accept({ request: member.request(reviewFirstSupplement.client_command_id), input: reviewFirstSupplement,
      requestRef: reviewFirst.receipt.request_ref });
    assert.equal((await failingOrchestrator.processOne({ requestRef: reviewFirst.receipt.request_ref })).processed, true);
    assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM pilot_ticket.ticket
      WHERE source_intake_id=(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1)`, [reviewFirst.receipt.request_ref])).rows[0].n, 1);

    const supplementFirstBody = submit('补充先于审核', randomUUID(), { text: null, unknown: true });
    const supplementFirst = await member.command.accept({ request: member.request(supplementFirstBody.client_command_id), input: supplementFirstBody });
    assert.equal((await failingOrchestrator.processOne({ requestRef: supplementFirst.receipt.request_ref })).processed, true);
    const staleReview = await pendingReview(pool, supplementFirst.receipt.request_ref);
    const supplementBeforeReview = supplement('先到的新证据', 1);
    await member.supplement.accept({ request: member.request(supplementBeforeReview.client_command_id), input: supplementBeforeReview,
      requestRef: supplementFirst.receipt.request_ref });
    assert.equal((await failingOrchestrator.processOne({ requestRef: supplementFirst.receipt.request_ref })).processed, true);
    const staleResolution = await facade.resolveManualReview({ authContext: { principal_id: principal.id }, reviewId: staleReview.id,
      body: { client_command_id: randomUUID(), expected_row_version: staleReview.row_version,
        resolution_code: 'CONFIRM_TICKET_ELIGIBLE', resolution_reason_code: 'SS006_STALE_BASIS' } });
    assert.equal(staleResolution.ok, false);
    assert.equal(staleResolution.error.code, 'P2_016_VERSION_CONFLICT');
    assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM pilot_ticket.ticket
      WHERE source_intake_id=(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1)`, [supplementFirst.receipt.request_ref])).rows[0].n, 0);
    assert.ok((await pool.query(`SELECT count(*)::integer AS n FROM intake.manual_review_item
      WHERE service_intake_id=(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1) AND status='PENDING'`, [supplementFirst.receipt.request_ref])).rows[0].n >= 1);
  } });
  await assertNoP2016Residual({ databaseUrl });
});

test('SS-006 reuses Ticket supplements, rejects closed or revoked roots, and survives processing restart', { skip: !databaseUrl, timeout: 240_000 }, async () => {
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'yxx006life', run: async ({ pool, databaseUrl: isolated }) => {
    // The lifecycle case dismisses a Ticket: closure records (071) in the 072 vocabulary.
    await applyFullSchemaThrough077(isolated);
    const memberScope = scope('lifecycle');
    const store = createYxxSelfServiceStore({ pool, scopeSecret: SECRET });
    const member = commandFor(store, memberScope);
    const process = () => createYxxSelfServiceOrchestrator({ pool, profile: 'MEMBER_SELF_SERVICE', featureFlags: FLAGS });
    const root = submit('处方提交不了');
    const accepted = await member.command.accept({ request: member.request(root.client_command_id), input: root });
    const firstProcess = await process().processOne({ requestRef: accepted.receipt.request_ref });
    assert.equal(firstProcess.processed, true);
    const ticketId = firstProcess.ticket_id;
    const added = supplement('已有工单的新事实', 1);
    await member.supplement.accept({ request: member.request(added.client_command_id), input: added, requestRef: accepted.receipt.request_ref });
    assert.equal((await process().processOne({ requestRef: accepted.receipt.request_ref })).processed, true);
    assert.equal((await process().processOne({ requestRef: accepted.receipt.request_ref })).replayed, true);
    assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM pilot_ticket.ticket WHERE source_intake_id=(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1)`, [accepted.receipt.request_ref])).rows[0].n, 1);
    assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM pilot_ticket.ticket_event WHERE ticket_id=$1::uuid AND event_type='ticket.information_added'`, [ticketId])).rows[0].n, 1);

    const actions = createTicketActionService({ pool });
    const current = async () => (await pool.query('SELECT status,version FROM pilot_ticket.ticket WHERE id=$1::uuid', [ticketId])).rows[0];
    for (const [action, reason] of [['accept', 'SS006_CLOSE_ACCEPT'], ['start', 'SS006_CLOSE_START'], ['resolve', 'SS006_CLOSE_RESOLVE'], ['confirm', 'SS006_CLOSE_CONFIRM']]) {
      const row = await current();
      const result = await actions.perform({ ticketId, action, expectedVersion: row.version,
        actor: { type: 'SYSTEM', id: null }, reasonCode: reason, traceId: `yxx:ss006:${action}` });
      assert.equal(result.ok, true, JSON.stringify(result));
    }
    const closed = supplement('关闭后不得补充', 2);
    await assert.rejects(member.supplement.accept({ request: member.request(closed.client_command_id), input: closed,
      requestRef: accepted.receipt.request_ref }), { code: 'YXX_NOT_FOUND' });

    const cancelledRoot = submit('打印机打印不了');
    const cancelledAccepted = await member.command.accept({ request: member.request(cancelledRoot.client_command_id), input: cancelledRoot });
    const cancelledResult = await process().processOne({ requestRef: cancelledAccepted.receipt.request_ref });
    const cancelledState = (await pool.query('SELECT version FROM pilot_ticket.ticket WHERE id=$1::uuid', [cancelledResult.ticket_id])).rows[0];
    assert.equal((await actions.perform({ ticketId: cancelledResult.ticket_id, action: 'dismiss', expectedVersion: cancelledState.version,
      actor: { type: 'SYSTEM', id: null }, reasonCode: 'REPORTER_WITHDREW', traceId: 'yxx:ss006:cancel' })).ok, true);
    const cancelledSupplement = supplement('取消后补充', 1);
    await assert.rejects(member.supplement.accept({ request: member.request(cancelledSupplement.client_command_id), input: cancelledSupplement,
      requestRef: cancelledAccepted.receipt.request_ref }), { code: 'YXX_NOT_FOUND' });

    const resolvedRoot = submit('打印机打印不了');
    const resolvedAccepted = await member.command.accept({ request: member.request(resolvedRoot.client_command_id), input: resolvedRoot });
    const resolvedResult = await process().processOne({ requestRef: resolvedAccepted.receipt.request_ref });
    const resolvedId = resolvedResult.ticket_id;
    for (const [action, reason] of [['accept', 'SS006_RES_ACCEPT'], ['start', 'SS006_RES_START'], ['resolve', 'SS006_RES_RESOLVE']]) {
      const row = (await pool.query('SELECT version FROM pilot_ticket.ticket WHERE id=$1::uuid', [resolvedId])).rows[0];
      assert.equal((await actions.perform({ ticketId: resolvedId, action, expectedVersion: row.version,
        actor: { type: 'SYSTEM', id: null }, reasonCode: reason, traceId: `yxx:ss006:${action}` })).ok, true);
    }
    const resolvedSupplement = supplement('已解决仍追加说明', 1);
    await member.supplement.accept({ request: member.request(resolvedSupplement.client_command_id), input: resolvedSupplement,
      requestRef: resolvedAccepted.receipt.request_ref });
    assert.equal((await process().processOne({ requestRef: resolvedAccepted.receipt.request_ref })).processed, true);
    assert.equal((await pool.query('SELECT status FROM pilot_ticket.ticket WHERE id=$1::uuid', [resolvedId])).rows[0].status, 'RESOLVED');
    assert.equal((await pool.query("SELECT count(*)::integer AS n FROM pilot_ticket.ticket_event WHERE ticket_id=$1::uuid AND event_type='ticket.information_added'", [resolvedId])).rows[0].n, 1);

    const revokedRoot = submit('撤销后不得补充');
    const revokedAccepted = await member.command.accept({ request: member.request(revokedRoot.client_command_id), input: revokedRoot });
    await pool.query('UPDATE intake.web_request_binding SET revoked_at=platform.local_now() WHERE request_ref=$1', [revokedAccepted.receipt.request_ref]);
    const revokedSupplement = supplement('撤销根补充', 1);
    await assert.rejects(member.supplement.accept({ request: member.request(revokedSupplement.client_command_id), input: revokedSupplement,
      requestRef: revokedAccepted.receipt.request_ref }), { code: 'YXX_NOT_FOUND' });
  } });
  await assertNoP2016Residual({ databaseUrl });
});

test('SS-006 supplement waiting on staff completion preserves the completed WEB revision',async()=>{
  await withT11Fixture(async f=>{
    const {store,scope,requestRef,http,ticketId,started}=await t25WebOrigin(f);
    const extra=supplement('重启后补充（合成）',1),gate=await f.pool.connect();
    let completion,accepted;
    try{
      await gate.query('BEGIN');
      await gate.query('LOCK TABLE conversation.realtime_event IN SHARE MODE');
      completion=http.post(ticketId,'complete',http.command(started));
      const staff=await observeBlockedQuery(gate,/INSERT INTO conversation\.realtime_event/u);
      accepted=store.accept({scope,requestRef,kind:'SUPPLEMENT',input:extra});
      void accepted.catch(()=>{});
      await observeBlockedQuery(gate,/SELECT id FROM pilot_ticket\.ticket WHERE id=.*FOR NO KEY UPDATE/u,staff);
      await gate.query('COMMIT');
      assert.equal((await completion).status,200);
      await assert.rejects(accepted,{code:'YXX_NOT_FOUND',status:404});
      const facts=await f.pool.query(`SELECT t.status,b.input_revision::int AS revision,
        (SELECT count(*)::int FROM intake.web_submission s WHERE s.intake_id=b.intake_id AND kind='SUPPLEMENT') AS supplements,
        (SELECT count(*)::int FROM intake.web_command_receipt WHERE client_command_id=$2) AS receipts
        FROM pilot_ticket.ticket t JOIN intake.web_request_binding b ON b.intake_id=t.source_intake_id WHERE t.id=$1`,[ticketId,extra.client_command_id]);
      assert.deepEqual(facts.rows,[{status:'COMPLETED',revision:1,supplements:0,receipts:0}]);
    }finally{await gate.query('ROLLBACK');gate.release();await Promise.allSettled([completion,accepted]);}
  },{fullSchema:true});
});
