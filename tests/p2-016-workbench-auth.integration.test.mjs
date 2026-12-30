import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrateP2016 } from '../app/server/scripts/p2-016-migrate.mjs';
import { migrateWorkbenchAuth } from '../app/server/scripts/p2-016-workbench-auth-migrate.mjs';
import { createWeComWorkbenchAuthentication } from '../app/server/src/p2-016-workbench-wecom-auth.mjs';
import { withP2016IsolatedDatabase, applyThrough030, assertNoP2016Residual } from './helpers/p2-016-postgres-harness.mjs';

const origin = 'https://cd3120.mobimedical.cn';
function response(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }
function recorder() { return { status: null, headers: null, body: null, writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body = '') { this.body = body; } }; }
function cookieValue(headers, name) { return headers['set-cookie'].find(value => value.startsWith(`${name}=`)).slice(name.length + 1).split(';', 1)[0]; }

async function authFixture(run) {
  await withP2016IsolatedDatabase({databaseUrl:process.env.PILOT_DATABASE_URL,purpose:'p2016authfix',run:async({pool,databaseUrl})=>{
    await applyThrough030({pool,databaseUrl});await migrateP2016({databaseUrl});await migrateWorkbenchAuth({databaseUrl});
    const principal=(await pool.query("INSERT INTO pilot_ticket.pilot_principal(wecom_user_id,display_name) VALUES ('raw-staff','Staff') RETURNING id::text")).rows[0].id;
    await pool.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES ($1,'HANDLER')",[principal]);
    const options={pool,publicOrigin:origin,corpId:'ww-fixture',agentId:'1000001',identityHashKey:'synthetic-identity-key-1234567890',accessTokenProvider:async()=> 'synthetic-token'};
    const mapped=()=>response({errcode:0,open_userid_list:[{userid:'raw-staff',open_userid:'open-staff'}]});
    await run({pool,principal,options,mapped,databaseUrl});
  }});
}
async function loginIntent(auth,code='code') {
  const start=recorder();
  await auth.unauthenticatedHandler({request:{method:'GET',headers:{}},response:start,url:new URL(origin+'/workbench/login')});
  return {request:{method:'GET',headers:{cookie:'__Host-wecom_workbench_intent='+cookieValue(start.headers,'__Host-wecom_workbench_intent')}},
    response:recorder(),url:new URL(`${origin}/workbench/callback?code=${code}&state=${new URL(start.headers.location).searchParams.get('state')}`)};
}

test('a workbench login survives a quiet shift but expires exactly ten hours after issuance',async()=>{
  await authFixture(async({pool,options,mapped,principal})=>{
    // Issue two hours ago to exercise the final command guard against the DB clock.
    let now=Date.now()-7_200_000;
    const auth=createWeComWorkbenchAuthentication({...options,now:()=>now,fetchImpl:async url=>url.pathname.endsWith('userid_to_openuserid')?mapped():response({errcode:0,userid:'open-staff'})});
    try{
      await auth.initialize();
      const login=await loginIntent(auth);
      await auth.unauthenticatedHandler(login);
      const cookies=login.response.headers['set-cookie'].filter(value=>/^__Host-wecom_workbench_(session|csrf)=/u.test(value));
      assert.equal(cookies.length,2);
      for(const cookie of cookies)assert.match(cookie,/; Max-Age=36000$/u);
      const request={headers:{cookie:cookies.map(value=>value.split(';')[0]).join('; ')}};
      const deadline=now+36_000_000;
      const initial=await auth.authenticate(request);
      assert.equal(initial.expires_epoch_ms,String(deadline));
      const guard=auth.currentSessionPredicate(initial,principal);
      assert.equal((await pool.query('SELECT '+guard.sql+' AS ok',guard.values)).rows[0].ok,true);
      now=deadline-1;
      assert.equal((await auth.authenticate(request)).expires_epoch_ms,String(now+1));
      now++;
      assert.equal(await auth.authenticate(request),null);
      assert.equal((await pool.query('SELECT '+guard.sql+' AS ok',guard.values)).rows[0].ok,false);
      const result=await pool.query("SELECT reason_code FROM pilot_ticket.workbench_auth_event WHERE session_id=$1 AND event_type='SESSION_EXPIRED'",[initial.session_id]);
      assert.deepEqual(result.rows,[{reason_code:'ABSOLUTE_TTL'}]);
    }finally{await auth.close();}
  });
});

test('verified staff name refresh preserves authority and rejects revoked, remapped or mismatched identities',async()=>{
 await authFixture(async({pool,principal,options,mapped})=>{
  let name='合成实际处理人',mode='valid';
  const auth=createWeComWorkbenchAuthentication({...options,fetchImpl:async url=>url.pathname.endsWith('userid_to_openuserid')?mapped():response({errcode:0,userid:'open-staff'}),profileReader:async id=>{
   if(mode==='failure')throw Error('SYNTHETIC_PROFILE_UNAVAILABLE');
   if(mode==='revoke')await pool.query("WITH stamp AS(SELECT platform.physical_epoch_ms() AS epoch) UPDATE pilot_ticket.workbench_auth_session SET state='REVOKED',revoked_epoch_ms=stamp.epoch,revoked_at=platform.local_from_epoch_ms(stamp.epoch) FROM stamp WHERE principal_id=$1",[principal]);
   if(mode==='remap')await pool.query("UPDATE pilot_ticket.pilot_principal SET wecom_user_id='different-raw' WHERE id=$1",[principal]);
   return {openUserId:mode==='mismatch'?'different-open':id,displayName:name,checkedEpochMs:String(Date.now())};
  }});
  try{
   await auth.initialize();const callback=await loginIntent(auth);await auth.unauthenticatedHandler(callback);
   const context=await auth.authenticate({headers:{cookie:callback.response.headers['set-cookie'].map(v=>v.split(';')[0]).join('; ')}});
   const authority=async()=> (await pool.query('SELECT p.id,p.wecom_user_id,p.is_active,r.role FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_principal_role r ON r.principal_id=p.id ORDER BY p.id,r.role')).rows;
   const original=await authority();await auth.currentDisplay(context);
   assert.deepEqual(await authority(),original);
   const saved=async()=> (await pool.query('SELECT display_name FROM pilot_ticket.pilot_principal WHERE id=$1',[principal])).rows[0].display_name;
   assert.equal(await saved(),'合成实际处理人');
   for(const invalid of [null,'','x'.repeat(129),'bad\nname']){name=invalid;await auth.currentDisplay(context);assert.equal(await saved(),'合成实际处理人');}
   name='不应写入';mode='failure';await assert.rejects(auth.currentDisplay(context),{status:503});assert.equal(await saved(),'合成实际处理人');
   mode='mismatch';await assert.rejects(auth.currentDisplay(context),{status:401});assert.equal(await saved(),'合成实际处理人');
   mode='remap';await assert.rejects(auth.currentDisplay(context),{status:401});assert.equal(await saved(),'合成实际处理人');
   await pool.query("UPDATE pilot_ticket.pilot_principal SET wecom_user_id='raw-staff' WHERE id=$1",[principal]);
   mode='revoke';await assert.rejects(auth.currentDisplay(context),{status:401});assert.equal(await saved(),'合成实际处理人');
   assert.deepEqual(await authority(),original);
  }finally{await auth.close();}
 });
});

test('busy callback preserves the second login intent and permits retry without consuming its code',async()=>{
  await authFixture(async({pool,options,mapped})=>{
    let release,entered;const held=new Promise(r=>{release=r;}),started=new Promise(r=>{entered=r;});
    const codes=[];
    const auth=createWeComWorkbenchAuthentication({...options,fetchImpl:async url=>{
      if(url.pathname.endsWith('userid_to_openuserid'))return mapped();
      codes.push(url.searchParams.get('code'));entered();await held;return response({errcode:0,userid:'open-staff'});
    }});
    await auth.initialize();const first=await loginIntent(auth,'first'),second=await loginIntent(auth,'second');
    const pending=auth.unauthenticatedHandler(first);
    try{
      await started;
      await assert.rejects(auth.unauthenticatedHandler(second),{code:'WORKBENCH_AUTH_BUSY',status:503});
      assert.deepEqual(codes,['first']);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM pilot_ticket.workbench_login_intent WHERE consumed_epoch_ms IS NULL')).rows[0].n,1);
    }finally{release();await pending;}
    await auth.unauthenticatedHandler(second);assert.equal(second.response.status,303);
    assert.deepEqual(codes,['first','second']);
    await assert.rejects(auth.unauthenticatedHandler(second),{code:'WORKBENCH_AUTH_STATE_INVALID'});
    await auth.close();
  });
});

test('audit pseudonyms are stable for one key and change when the audit key changes',async()=>{
  await authFixture(async({pool,options,mapped})=>{
    const hashes=[];
    for(const identityHashKey of ['audit-key-a-12345678901234567890','audit-key-a-12345678901234567890','audit-key-b-12345678901234567890']){
      const auth=createWeComWorkbenchAuthentication({...options,identityHashKey,fetchImpl:async url=>url.pathname.endsWith('userid_to_openuserid')?mapped():response({errcode:0,userid:'open-staff'})});
      await auth.initialize();await auth.unauthenticatedHandler(await loginIntent(auth));await auth.close();
      hashes.push((await pool.query("SELECT identity_hash FROM pilot_ticket.workbench_auth_event WHERE event_type='LOGIN_SUCCEEDED' ORDER BY id DESC LIMIT 1")).rows[0].identity_hash);
    }
    assert.equal(hashes[0],hashes[1]);assert.notEqual(hashes[0],hashes[2]);
    assert.throws(()=>createWeComWorkbenchAuthentication({...options,identityHashKey:undefined}),/WORKBENCH_AUTH_CONFIGURATION_INVALID/);
  });
});

test('anonymous login burst is limited before database writes and recovers after the window',async()=>{
  await authFixture(async({pool,options,mapped})=>{
    let epoch=Date.now();const auth=createWeComWorkbenchAuthentication({...options,now:()=>epoch,loginRequestsPerMinute:3,fetchImpl:async()=>mapped()});
    await auth.initialize();
    for(let i=0;i<3;i++)await loginIntent(auth);
    await assert.rejects(loginIntent(auth),{code:'WORKBENCH_AUTH_RATE_LIMITED',status:429});
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pilot_ticket.workbench_login_intent')).rows[0].n,3);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pilot_ticket.workbench_auth_event')).rows[0].n,3);
    epoch+=60000;await loginIntent(auth);await auth.close();
  });
});

test('maintenance removes expired technical records in bounded batches and retains live sessions and recent audit',async()=>{
  await authFixture(async({pool,options,mapped})=>{
    let epoch=Date.now()-31*86400000;
    const auth=createWeComWorkbenchAuthentication({...options,now:()=>epoch,fetchImpl:async url=>url.pathname.endsWith('userid_to_openuserid')?mapped():response({errcode:0,userid:'open-staff'})});
    await auth.initialize();await auth.unauthenticatedHandler(await loginIntent(auth));
    await pool.query("UPDATE pilot_ticket.workbench_auth_event SET occurred_at=platform.local_from_epoch_ms($1)",[epoch]);
    // Populate an expired technical backlog without creating business facts.
    await pool.query(`INSERT INTO pilot_ticket.workbench_login_intent(state_hash,browser_binding_hash,return_path,created_epoch_ms,created_at,expires_epoch_ms,expires_at)
      SELECT lpad(to_hex(i),64,'0'),repeat('a',64),'/workbench',$1,platform.local_from_epoch_ms($1),$1::bigint+300000,platform.local_from_epoch_ms($1::bigint+300000) FROM generate_series(1,204) i`,[epoch]);
    epoch=Date.now();const live=await loginIntent(auth);await auth.unauthenticatedHandler(live);
    const cookie=live.response.headers['set-cookie'].map(v=>v.split(';')[0]).join('; ');
    const removed=await auth.runMaintenance();
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pilot_ticket.workbench_login_intent')).rows[0].n,6);
    assert.equal(removed.intents,200);assert.equal(removed.sessions,1);assert.equal(removed.events,2);
    assert.ok(await auth.authenticate({headers:{cookie}}));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pilot_ticket.workbench_auth_event')).rows[0].n,2);
    assert.equal((await auth.runMaintenance()).intents,5);
    assert.equal((await auth.runMaintenance()).intents,0);
    await auth.close();
  });
});

test('035 workbench auth migration is isolated, atomic, reentrant and schema-complete', async () => {
  const databaseUrl = process.env.PILOT_DATABASE_URL;
  assert.ok(databaseUrl, 'PILOT_DATABASE_URL is required; database tests must not be skipped');
  await withP2016IsolatedDatabase({ databaseUrl, purpose: 'p2016wbauth', run: async ({ pool, databaseUrl: isolated }) => {
    await applyThrough030({ pool, databaseUrl: isolated });
    await migrateP2016({ databaseUrl: isolated });
    assert.equal((await migrateWorkbenchAuth({ databaseUrl: isolated, mode: 'status' })).status, 'READY_FOR_035');
    assert.equal((await migrateWorkbenchAuth({ databaseUrl: isolated, mode: 'check' })).status, 'CHECK_ROLLBACK_SUCCEEDED');
    assert.equal((await pool.query("SELECT to_regclass('pilot_ticket.workbench_auth_session') AS relation")).rows[0].relation, null);

    assert.equal((await migrateWorkbenchAuth({ databaseUrl: isolated })).status, 'APPLIED');
    const relations = (await pool.query(`SELECT n.nspname||'.'||c.relname AS relation
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='pilot_ticket' AND c.relname=ANY($1::text[]) ORDER BY relation`,
    [['workbench_auth_event', 'workbench_auth_session', 'workbench_login_intent']])).rows.map(row => row.relation);
    assert.deepEqual(relations, ['pilot_ticket.workbench_auth_event', 'pilot_ticket.workbench_auth_session', 'pilot_ticket.workbench_login_intent']);
    assert.equal((await pool.query("SELECT count(*)::integer AS count FROM platform.schema_migration WHERE migration_id='035_p2_016_workbench_wecom_auth'")).rows[0].count, 1);
    assert.equal((await migrateWorkbenchAuth({ databaseUrl: isolated })).status, 'NOOP_ALREADY_APPLIED');

    const principal = (await pool.query(`INSERT INTO pilot_ticket.pilot_principal(wecom_user_id,display_name)
      VALUES ('workbench-raw','Workbench Integration') RETURNING id::text`)).rows[0].id;
    await pool.query(`INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES ($1::uuid,'HANDLER')`, [principal]);
    const auth = createWeComWorkbenchAuthentication({ pool, publicOrigin: origin, corpId: 'ww-integration', agentId: '1000001',
      identityHashKey:'synthetic-identity-key-1234567890',
      accessTokenProvider: async () => 'synthetic-token', now: () => Date.now(), fetchImpl: async url => url.pathname.endsWith('/batch/userid_to_openuserid')
        ? response({ errcode: 0, open_userid_list: [{ userid: 'workbench-raw', open_userid: 'workbench-open' }] })
        : response({ errcode: 0, userid: 'workbench-open' }) });
    await auth.initialize();
    const start = recorder();
    await auth.unauthenticatedHandler({ request: { method: 'GET', headers: {} }, response: start, url: new URL(`${origin}/workbench`) });
    const intentCookie = cookieValue(start.headers, '__Host-wecom_workbench_intent');
    const state = new URL(start.headers.location).searchParams.get('state');
    const callback = recorder();
    await auth.unauthenticatedHandler({ request: { method: 'GET', headers: { cookie: `__Host-wecom_workbench_intent=${intentCookie}` } }, response: callback,
      url: new URL(`${origin}/workbench/callback?code=integration-code&state=${state}`) });
    const sessionCookie = cookieValue(callback.headers, '__Host-wecom_workbench_session');
    const csrfCookie = cookieValue(callback.headers, '__Host-wecom_workbench_csrf');
    const context = await auth.authenticate({ headers: { cookie: `__Host-wecom_workbench_session=${sessionCookie}; __Host-wecom_workbench_csrf=${csrfCookie}` } });
    assert.equal(context.principal_id, principal);
    const logout = recorder();
    await auth.unauthenticatedHandler({ request: { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin', 'x-csrf-token': csrfCookie,
      cookie: `__Host-wecom_workbench_session=${sessionCookie}; __Host-wecom_workbench_csrf=${csrfCookie}` } }, response: logout, url: new URL(`${origin}/workbench/logout`) });
    assert.equal(logout.status, 200);
    assert.equal((await pool.query('SELECT state FROM pilot_ticket.workbench_auth_session WHERE principal_id=$1::uuid ORDER BY created_epoch_ms DESC LIMIT 1', [principal])).rows[0].state, 'REVOKED');
    await auth.close();
  }});
  await assertNoP2016Residual({ databaseUrl });
});

for(const direct of [false,true])test('staff preauthorization needs admin, a unique live directory binding and first verified OAuth before assignment'+(direct?' with native identity':''),async()=>{
  const {createStaffAccess}=await import('../app/server/src/workbench-staff-access.mjs');
  const {computerCentre}=await import('../app/server/src/workbench-staff-directory.mjs');
  const {normalizeOrganizationTree}=await import('../app/server/src/p2-007-staff-directory-contracts.mjs');
  const {createThirdPartyStaffDirectoryStore}=await import('../app/server/src/p2-007-staff-directory-store.mjs');
  const {migrateThirdPartyStaffDirectory}=await import('../app/server/scripts/p2-007-migrate.mjs');
  await authFixture(async({pool,principal,options,mapped,databaseUrl})=>{
    await migrateThirdPartyStaffDirectory({databaseUrl});
    const member={user_id:'provider-a',tuishiben_id:'001',nickname:'合成甲',phone:'private',...(direct?{wecom_id:'open-a'}:{})};
    const second={user_id:'provider-b',tuishiben_id:'002',nickname:'合成乙'};
    const tree=normalizeOrganizationTree([{id:'root',name:'合成医院',users:[{user_id:'outside',tuishiben_id:'003'}],children:[
      {id:'it',name:'计算机中心',users:[member],children:[{id:'net',name:'网络组',users:[member,second]}]}]}]);
    const snapshot=computerCentre(tree);
    assert.equal(snapshot.members.length,2);assert.equal(snapshot.memberships.length,3);
    assert.ok(snapshot.members.every(m=>m.phone===null));
    assert.throws(()=>computerCentre({...tree,departments:[...tree.departments,tree.departments.find(d=>d.name==='计算机中心')]}));
    const scope='staff-test';
    await createThirdPartyStaffDirectoryStore({pool}).publishSnapshot({source_scope:scope,root_ref:'root',snapshot});
    let id='open-staff',visible=false;
    const fetchImpl=async(url,init)=>{
      if(!url.pathname.endsWith('userid_to_openuserid'))return response({errcode:0,userid:id});
      if(direct)assert.deepEqual(JSON.parse(init.body).userid_list,['raw-staff']);
      if(JSON.parse(init.body).userid_list[0]==='raw-staff')return mapped();
      return response({errcode:0,open_userid_list:[{userid:'001',open_userid:'open-a'}]});
    };
    const staff=createStaffAccess(pool,scope,async openUserId=>visible?{openUserId,displayName:'合成甲'}:null,options.accessTokenProvider,fetchImpl);
    const auth=createWeComWorkbenchAuthentication({...options,staff,fetchImpl});
    const signIn=async()=>{
      const intent=await loginIntent(auth);
      await auth.unauthenticatedHandler(intent);
      const request={headers:{cookie:intent.response.headers['set-cookie'].map(v=>v.split(';')[0]).join('; ')}};
      return {request,actor:await auth.authenticate(request)};
    };
    try{
      await auth.initialize();
      const {actor}=await signIn();
      const manage=cmd=>auth.manageStaff(actor,principal,cmd);
      await assert.rejects(manage(),{status:403});
      await pool.query("INSERT INTO pilot_ticket.pilot_principal_role(principal_id,role) VALUES($1,'ADMIN')",[principal]);
      let view=await manage();
      assert.equal(view.people.length,2);
      assert.deepEqual(view.people.find(p=>p.employee==='001').departments,['it','net']);
      assert.doesNotMatch(JSON.stringify(view),/private|provider-a|outside/u);
      const change=(action,team,employees=[],name='')=>({client_command_id:crypto.randomUUID(),revision:view.revision,action,team,employees,name});
      const create=change('create','',[],'服务组');
      view=await manage(create);
      assert.deepEqual(await manage(create),view);
      const group=view.teams.find(t=>t.name==='服务组').id;
      view=await manage(change('rename',group,[],'网络组'));
      await assert.rejects(manage(change('grant',group,['003'])),{status:400});
      const grant=change('grant',group,['001','001','002']);
      view=await manage(grant);
      assert.ok(view.people.every(p=>p.status==='pending'));
      assert.equal((await pool.query("SELECT 1 FROM pilot_ticket.pilot_principal WHERE wecom_user_id='001'")).rowCount,0);
      await assert.rejects(manage({...grant,employees:['002']}),{status:409});
      view=await manage(change('revoke','',['002']));
      id='open-a';await assert.rejects(signIn(),{status:403});
      visible=true;id='wrong';await assert.rejects(signIn(),{status:403});
      id='open-a';const fresh=await signIn();
      assert.ok(fresh.actor);
      if(direct){
        await auth.initialize();
        assert.equal((await signIn()).actor.principal_id,fresh.actor.principal_id);
        // An organization change or disabling the directory must not reinterpret
        // a hospital number as a raw enterprise account, even after restart.
        for(const scoped of [undefined,createStaffAccess(pool,'other-root',async()=>null,options.accessTokenProvider,fetchImpl)]){
          const isolated=createWeComWorkbenchAuthentication({...options,staff:scoped,fetchImpl});
          try{
            assert.equal((await isolated.initialize()).principal_count,1);
            if(!scoped)await assert.rejects(isolated.unauthenticatedHandler(await loginIntent(isolated)),{status:403});
          }finally{await isolated.close();}
        }
        visible=false;await assert.rejects(signIn(),{status:403});visible=true;
        await pool.query("UPDATE directory.member_current SET provider_wecom_id='changed' WHERE source_scope=$1 AND employee_id='001'",[scope]);
        await assert.rejects(signIn(),{status:403});
        await auth.initialize();
        await assert.rejects(signIn(),{status:403});
        await pool.query("UPDATE directory.member_current SET provider_wecom_id='open-a' WHERE source_scope=$1 AND employee_id='001'",[scope]);
        await auth.initialize();
        assert.equal((await signIn()).actor.principal_id,fresh.actor.principal_id);
      }
      view=await manage();
      const current=()=>view.people.find(p=>p.employee==='001');
      assert.equal(current().status,'active');assert.deepEqual(current().teams,[group]);
      assert.equal(view.people.find(p=>p.employee==='002').status,'none');
      await assert.rejects(manage(change('leave',group,['001'])),{status:409});
      view=await manage(change('join','PILOT_IT',['001']));
      // The same principal/member locks as a live assignment. Member removal
      // waits without a team rename lock and can proceed once the writer ends.
      const writer=await pool.connect();
      try{
        await writer.query('BEGIN');
        await writer.query(`SELECT p.id FROM pilot_ticket.pilot_principal p JOIN pilot_ticket.pilot_team_member m ON p.id=m.principal_id
          JOIN pilot_ticket.resolver_team rt ON rt.team_id=m.team_id WHERE p.id=$1 AND rt.team_id=$2
          FOR SHARE OF p,rt FOR KEY SHARE OF m`,[fresh.actor.principal_id,group]);
        const removal=manage(change('leave',group,['001']));
        try{
          let blocked=false;
          for(let n=0;n<50&&!blocked;n++){
            await writer.query('SELECT pg_stat_clear_snapshot()');
            const state=await writer.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked');
            blocked=state.rows[0].blocked;
            if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
          }
          assert.ok(blocked);
        }finally{await writer.query('ROLLBACK');view=await removal;}
      }finally{writer.release();}
      assert.deepEqual(current().teams,['PILOT_IT']);
      view=await manage(change('revoke','',['001']));
      assert.equal(current().status,'none');
      assert.equal(await auth.authenticate(fresh.request),null);
      await assert.rejects(signIn(),{status:403});
      await pool.query("DELETE FROM pilot_ticket.pilot_principal_role WHERE principal_id=$1 AND role='ADMIN'",[principal]);
      await assert.rejects(manage(grant),{status:403});
    }finally{await auth.close();}
  });
});
