import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {reporterScope} from '../app/server/src/manual-reporter-directory.mjs';
import {createPilotAccessService} from '../app/server/src/p1-009-pilot-access-workbench.mjs';
import {main as workbenchMain} from '../app/server/scripts/human-workbench.mjs';
import {workbenchTestSettings} from './helpers/human-workbench-test-settings.mjs';
import {createYxxBrowserFixture} from './helpers/p2-g2-yixiaoxiu-browser.mjs';
import {clickWorkbenchControl,openWorkbenchSettings} from './helpers/heroui-workbench-controls.mjs';
import {object,client,until,unusedPort,withWorkbenchDatabase} from './helpers/human-workbench-process-fixture.mjs';

test('MRD-04 first Worker publication reaches administrator settings without revealing the roster',{timeout:150000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'reporter-directory-'));let workerTraceFile:string|undefined;
 try{
  await withWorkbenchDatabase({purpose:'mrdinitial',run:async({pool,databaseUrl})=>{
   await (await import('../app/server/scripts/manual-reporter-sync-migrate.mjs')).migrateReporterSync({databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply'});
   await (await import('../app/server/scripts/manual-reporter-search-migrate.mjs')).migrateReporterSearch({databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply'});
   workerTraceFile=join(tmpdir(),new URL(databaseUrl).pathname.slice(1)+'-worker-boundaries.jsonl');
   const access=createPilotAccessService({pool});
   await access.upsertPrincipal({wecomUserId:'runtime-staff',displayName:'合成管理员',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']});
   const reader=await access.upsertPrincipal({wecomUserId:'runtime-handler',displayName:'合成工作人员',roles:['HANDLER'],resolverTeamIds:['PILOT_IT']});
   const port=await unusedPort(),f=workbenchTestSettings(directory,port);
   f.env.PILOT_DATABASE_URL=databaseUrl;
   const searchGrantsFile=join(directory,'lookup.json');
   const bindingsFile=join(directory,'selected.json');
   f.settings.workbenchReporterDirectory={rootRef:'synthetic-approved',departmentIds:['a'],searchGrantsFile,
     selection:{bindingsFile,contactSource:'PROVIDER_DETAIL',sexDictionary:{male:'M',female:'F'}}};
   const {corpId,agentId,validationProfile}=f.settings.memberEntry;
   const scope=reporterScope(f.settings.workbenchReporterDirectory,corpId,agentId,validationProfile);
   const grants={schemaVersion:2,scope,revision:1,validUntilEpochMs:String(Date.now()+3_600_000),departmentIds:['a'],selectionFields:['PHONE','SEX']};
   await writeFile(searchGrantsFile,JSON.stringify(grants));
   f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
   f.env.THIRD_STAFF_SELECTION_KEY='synthetic-selection-key';
   let controller:Awaited<ReturnType<typeof workbenchMain>>;
   const tls=await createYxxBrowserFixture({pool,createApp:({origin}:{origin:string})=>{
    f.settings.publicOrigin=origin;f.settings.reporterOrigin=origin;f.save();return createServer();
   },startApp:async()=>{
    controller=await workbenchMain(['--start'],{env:f.env,roleScriptUrl:new URL('./helpers/human-workbench-boundaries-role.mjs',import.meta.url)});
    assert.ok(controller);return controller.origin;
   },stopApp:async()=>{if(controller)assert.equal((await controller.stop()).process_count,0);}});
   assert.ok(tls);
   let browser:NonNullable<Awaited<ReturnType<typeof tls.launch>>>|undefined;
   try{
    const base='http://127.0.0.1:'+port,admin=client(base,tls.origin),handler=client(base,tls.origin);
    for(const [staff,code] of [[admin,'staff'],[handler,'handler']] as const){
     const login=await staff.get('/workbench/login');assert.equal(login.status,302);assert.ok(login.headers.location);
     const state=new URL(login.headers.location).searchParams.get('state');
     const callback=await staff.get('/workbench/callback?code='+code+'&state='+state);assert.equal(callback.status,303);
    }
    const status='/api/workbench/reporter-directory/status';
    assert.equal((await handler.get(status)).status,403);
    const bootstrap=(await admin.get('/api/lifecycle/bootstrap')).body;
    assert.equal(bootstrap.reporter_directory_status_enabled,true);
    assert.equal(bootstrap.staff_management_enabled,undefined);
    assert.equal(bootstrap.manual_reports_enabled,true);
    await until(async()=> (await pool.query("SELECT 1 FROM directory.current_snapshot WHERE source_scope LIKE 'workbench-reporter:%'")).rowCount===1);
    const summary=await admin.get(status);
    assert.equal(summary.status,200);
    assert.deepEqual(Object.keys(summary.body).sort(),['departments','last_success_at','members']);
    assert.equal(summary.body.departments,2);assert.equal(summary.body.members,1);
    const suggestions='/api/workbench/reporter-directory/suggestions';
    assert.equal((await handler.get('/api/lifecycle/bootstrap')).status,200);
    assert.equal((await handler.get(suggestions)).status,404);
    assert.equal((await handler.post(suggestions+'?q=ignored',{q:'合'})).status,400);
    for(const body of [{q:' '},{q:'Z'},{q:'％'},{q:'合',limit:11},{q:'合',principal_id:reader.id}])
      assert.equal((await handler.post(suggestions,body)).status,400);
    const byAdmin=await admin.post(suggestions,{q:'合'});
    assert.equal(byAdmin.status,200,'the approved site scope includes the active administrator');
    const found=await handler.post(suggestions,{q:'合'});
    assert.equal(found.status,200);assert.equal(found.headers['cache-control'],'no-store');
    assert.equal(found.body.state,'READY');assert.equal(found.body.next_cursor,null);
    assert.doesNotMatch(found.raw,/综合科|synthetic-a|staff-01|provider_user_id|mobile|phone|employee_id|avatar|profile_snapshot|proof/u);
    assert.ok(Array.isArray(found.body.groups));assert.equal(found.body.groups.length,1);
    const first=object(found.body.groups[0]);assert.equal(first.department_name,'门诊');
    assert.ok(Array.isArray(first.people));assert.equal(object(first.people[0]).display_name,'合成报修人');
    assert.equal((await handler.post(suggestions,{q:'合',department:'综合科'})).body.state,'EMPTY');
    assert.equal((await handler.post(suggestions,{q:'门诊 合成'})).body.state,'READY');
    assert.equal((await handler.post(suggestions,{q:'合成 门诊'})).body.state,'READY');
    assert.equal((await handler.post(suggestions,{q:'合',cursor:'tampered'})).status,409);
    const selected='/api/workbench/reporter-directory/selection';
    const hint=object(first.people[0]),choice={directory_version:found.body.directory_version,
      department_ref:first.department_ref,person_ref:hint.person_ref,relationship_ref:hint.relationship_ref};
    const snapshotVersion=(await pool.query<{version:string}>('SELECT snapshot_version AS version FROM directory.current_snapshot WHERE source_scope=$1',[scope])).rows[0]?.version;
    assert.ok(snapshotVersion);
    const links={schemaVersion:1,scope,snapshotVersion,mappingConfigHash:f.bindings.mappingConfigHash,
      mappingProofRef:f.bindings.mappingProofRef,proofKind:f.bindings.proofKind,validUntilEpochMs:f.bindings.validUntilEpochMs,
      bindings:[{person:'synthetic-a',employee:'staff-01',openUserId:'open-synthetic-A',memberUserId:'synthetic-A',employment:'ACTIVE',bindingState:'VERIFIED'}]};
    await writeFile(bindingsFile,JSON.stringify(links));
    const trace=()=>readFile(join(directory,'boundaries.jsonl'),'utf8');
    assert.doesNotMatch(await trace(),/selected-detail|selected-member/u);
    assert.equal((await handler.get(selected)).status,404);
    assert.equal((await handler.post(selected+'?person=forbidden',choice)).status,400);
    for(const extra of [{openUserId:'raw'},{phone:'13800001111'},{display_name:'合成报修人'},{sex:'FEMALE'},{verified:true},
      {principal_id:reader.id},{person_ref:[hint.person_ref]}])assert.equal((await handler.post(selected,{...choice,...extra})).status,400);
    assert.notEqual(found.body.directory_version,byAdmin.body.directory_version);
    assert.equal((await admin.post(selected,choice)).status,409,'a different account cannot reuse the selection');
    assert.equal((await handler.post(selected,{...choice,relationship_ref:'A'.repeat(43)})).status,409);
    const full=await handler.post(selected,choice);
    assert.equal(full.status,200,full.raw);assert.equal(full.headers['cache-control'],'no-store');
    assert.equal(full.body.state,'VERIFIED');assert.equal(full.body.message_reachability,'REACHABLE');
    assert.equal(full.body.phone_status,'AVAILABLE');assert.equal(full.body.phone,'13800001111');
    assert.equal(full.body.sex,'FEMALE');assert.equal(full.body.department_name,'门诊');
    assert.match(String(full.body.selection_ref),/^[\w-]{43}$/u);
    assert.doesNotMatch(full.raw,/open-synthetic|synthetic-a|staff-01|proof|binding|lookup.json|selected.json|synthetic-selection-key/iu);
    const member=f.bindings.members[0];assert.ok(member);
    member.messageReachability='UNREACHABLE';f.save();
    const undeliverable=await handler.post(selected,choice);
    assert.equal(undeliverable.body.state,'VERIFIED');assert.equal(undeliverable.body.message_reachability,'UNREACHABLE');
    assert.equal(undeliverable.body.selection_ref,full.body.selection_ref);
    await writeFile(bindingsFile,JSON.stringify({...links,bindings:[]}));
    const unbound=await handler.post(selected,choice);
    assert.equal(unbound.status,200);assert.equal(unbound.body.state,'UNBOUND');
    assert.equal(unbound.body.phone,null);assert.equal(unbound.body.sex,null);assert.equal(unbound.body.selection_ref,null);
    await writeFile(bindingsFile,JSON.stringify({...links,mappingConfigHash:'0'.repeat(64)}));
    const refused=await handler.post(selected,choice);
    assert.equal(refused.status,503);assert.doesNotMatch(refused.raw,/13800001111|synthetic|staff-01|selected.json|合成报修人/u);
    const audit=await trace();
    assert.equal(audit.match(/selected-detail/gu)?.length,2);
    assert.equal(audit.match(/selected-member/gu)?.length,4);
    assert.doesNotMatch(audit,/app-send|group-send|bot-send|synthetic-selection-key|13800001111/u);
    const effects=await pool.query(`SELECT 1 FROM intake.service_intake UNION ALL SELECT 1 FROM pilot_ticket.ticket
      UNION ALL SELECT 1 FROM communication.message UNION ALL SELECT 1 FROM communication.outbox
      UNION ALL SELECT 1 FROM communication.delivery`);
    assert.equal(effects.rowCount,0);
    await writeFile(searchGrantsFile,JSON.stringify({...grants,revision:2,validUntilEpochMs:String(Date.now()-1)}));
    assert.equal((await handler.post(suggestions,{q:'合'})).status,403);
    assert.equal((await handler.post(selected,choice)).status,403);
    await writeFile(searchGrantsFile,'{');
    const outage=await handler.post(suggestions,{q:'合'});
    assert.equal(outage.status,503);assert.doesNotMatch(outage.raw,/lookup.json|合成报修人|合/u);
    await writeFile(searchGrantsFile,JSON.stringify({...grants,revision:3}));
    assert.match(String(summary.body.last_success_at),/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u);
    browser=await tls.launch();assert.ok(browser);await browser.command('Page.bringToFront');
    await browser.command('Network.setCookies',{cookies:[...admin.cookies].map(([name,value])=>({name,value,url:tls.origin,secure:true}))});
    await browser.command('Page.navigate',{url:tls.origin+'/workbench/app/'});
    await openWorkbenchSettings(browser);
    await clickWorkbenchControl(browser,'.settings-link[href="/workbench/app/settings/reporter-directory"]');
    await browser.waitFor("document.querySelector('.directory-summary')?.innerText.includes('1 人')");
    const counts=String(await browser.evaluate("document.querySelector('.directory-summary')?.innerText"));
    assert.match(counts,/2 个/u);assert.match(counts,/上次同步成功/u);
    assert.ok(counts.includes(String(summary.body.last_success_at)));
    assert.equal(await browser.evaluate("document.body.innerText.includes('合成报修人')"),false);
    await pool.query("DELETE FROM directory.current_snapshot WHERE source_scope LIKE 'workbench-reporter:%'");
    assert.deepEqual((await admin.get(status)).body,{members:0,departments:0,last_success_at:null});
    assert.equal((await handler.post(suggestions,{q:'合'})).body.state,'NOT_READY');
    await pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='DISPATCHER' WHERE role='ADMIN'");
    assert.equal((await admin.get(status)).status,403);
    await pool.query("DELETE FROM pilot_ticket.pilot_principal_role WHERE role='DISPATCHER'");
    assert.equal((await admin.get(status)).status,401);
   }finally{await browser?.close();await tls.close();}
  }});
 }finally{
  if(workerTraceFile)await rm(workerTraceFile,{force:true});
  await rm(directory,{recursive:true,force:true});
 }
});

test('MRD-06 an admin follows the accepted sync through settings, including a lost response, with read-only refresh',{timeout:150000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'reporter-settings-'));
 let workerTraceFile:string|undefined;
 try{
  await withWorkbenchDatabase({purpose:'mrdui',run:async({pool,databaseUrl})=>{
   const {migrateReporterSync}=await import('../app/server/scripts/manual-reporter-sync-migrate.mjs');
   const {migrateReporterSearch}=await import('../app/server/scripts/manual-reporter-search-migrate.mjs');
   workerTraceFile=join(tmpdir(),new URL(databaseUrl).pathname.slice(1)+'-worker-boundaries.jsonl');
   const target={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply' as const};
   await migrateReporterSync(target);
   await migrateReporterSearch(target);
   const access=createPilotAccessService({pool});
   await access.upsertPrincipal({wecomUserId:'runtime-staff',displayName:'合成管理员',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']});
   const reader=await access.upsertPrincipal({wecomUserId:'runtime-handler',displayName:'合成接线员',roles:['HANDLER'],resolverTeamIds:['PILOT_IT']});
   const port=await unusedPort(),f=workbenchTestSettings(directory,port);
   f.env.PILOT_DATABASE_URL=databaseUrl;
   const searchGrantsFile=join(directory,'grants.json'),bindingsFile=join(directory,'bindings.json');
   f.settings.workbenchReporterDirectory={rootRef:'synthetic-approved',departmentIds:['a'],
     searchGrantsFile,selection:{bindingsFile,sexDictionary:{male:'M',female:'F'}}};
   const {corpId,agentId,validationProfile}=f.settings.memberEntry;
   const scope=reporterScope(f.settings.workbenchReporterDirectory,corpId,agentId,validationProfile);
   await writeFile(searchGrantsFile,JSON.stringify({schemaVersion:2,scope,revision:1,validUntilEpochMs:f.bindings.validUntilEpochMs,departmentIds:['a'],selectionFields:['SEX']}));
   f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
   f.env.THIRD_STAFF_SELECTION_KEY='synthetic-selection-key';
   let controller:Awaited<ReturnType<typeof workbenchMain>>;
   const tls=await createYxxBrowserFixture({pool,createApp:({origin}:{origin:string})=>{
    f.settings.publicOrigin=origin;f.settings.reporterOrigin=origin;f.save();return createServer();
   },startApp:async()=>{
    controller=await workbenchMain(['--start'],{env:f.env,roleScriptUrl:new URL('./helpers/human-workbench-boundaries-role.mjs',import.meta.url)});
    assert.ok(controller);return controller.origin;
   },stopApp:async()=>{if(controller)assert.equal((await controller.stop()).process_count,0);}});
   assert.ok(tls);
   let browser:NonNullable<Awaited<ReturnType<typeof tls.launch>>>|undefined;
   try{
    const root=tls.origin+'/workbench/app/',sync='/api/workbench/reporter-directory/sync';
    const login=async(code:string)=>{
     const staff=client('http://127.0.0.1:'+port,tls.origin);
     const start=await staff.get('/workbench/login');assert.ok(start.headers.location);
     const state=new URL(start.headers.location).searchParams.get('state');
     assert.equal((await staff.get('/workbench/callback?code='+code+'&state='+state)).status,303);
     const boot=await staff.get('/api/lifecycle/bootstrap');
     assert.equal(boot.body.reporter_directory_sync_enabled===true,code==='staff');
     return {staff,cookies:[...staff.cookies].map(([name,value])=>({name,value,url:tls.origin,secure:true}))};
    };
    const admin=await login('staff'),handler=await login('handler');
    await until(async()=> (await pool.query("SELECT 1 FROM directory.current_snapshot WHERE source_scope LIKE 'workbench-reporter:%'")).rowCount===1);
    const snapshotVersion=(await pool.query<{version:string}>('SELECT snapshot_version AS version FROM directory.current_snapshot WHERE source_scope=$1',[scope])).rows[0]?.version;
    assert.ok(snapshotVersion);
    await writeFile(bindingsFile,JSON.stringify({schemaVersion:1,scope,snapshotVersion,mappingConfigHash:f.bindings.mappingConfigHash,
      mappingProofRef:f.bindings.mappingProofRef,proofKind:f.bindings.proofKind,validUntilEpochMs:f.bindings.validUntilEpochMs,
      bindings:[{person:'synthetic-a',employee:'staff-01',openUserId:'open-synthetic-A',memberUserId:'synthetic-A',employment:'ACTIVE',bindingState:'VERIFIED'}]}));
    const lookup=(q:string)=>handler.staff.post('/api/workbench/reporter-directory/suggestions',{q});
    const [han,initials]=await Promise.all([lookup('合'),lookup('hc')]);
    assert.equal(han.status,200);assert.equal(initials.status,200);
    assert.equal(initials.body.state,'READY');assert.deepEqual(initials.body.groups,han.body.groups);
    assert.ok(Array.isArray(initials.body.groups));
    const department=object(initials.body.groups[0]);assert.ok(Array.isArray(department.people));
    const hint=object(department.people[0]);
    assert.doesNotMatch(initials.raw,/phone|mobile|employee|open-synthetic|staff-01|13800001111/u);
    browser=await tls.launch({width:1440,height:960});assert.ok(browser);
    await browser.command('Page.bringToFront');
    await browser.command('Network.setCookies',{cookies:admin.cookies});
    await browser.command('Page.navigate',{url:root});
    await openWorkbenchSettings(browser);
    const link='.settings-link[href="/workbench/app/settings/reporter-directory"]';
    assert.equal(await browser.evaluate(`document.querySelector('${link}')?.closest('section')?.querySelector('h3')?.textContent`),'工作台管理');
    await clickWorkbenchControl(browser,link);
    await browser.waitFor("document.querySelector('.directory-summary')?.innerText.includes('1 人')");
    const report="document.querySelector('.directory-report')?.innerText";
    await pool.query("UPDATE directory.current_snapshot SET fetched_at=fetched_at-interval '25 hours' WHERE source_scope LIKE 'workbench-reporter:%'");
    await clickWorkbenchControl(browser,'[data-action=refresh-directory]');
    await browser.waitFor(report+".includes('通讯录同步异常')");
    await pool.query("UPDATE directory.current_snapshot SET fetched_at=fetched_at+interval '25 hours' WHERE source_scope LIKE 'workbench-reporter:%'");
    await clickWorkbenchControl(browser,'[data-action=refresh-directory]');
    await browser.waitFor("!"+report+".includes('通讯录同步异常')");
    const summary=String(await browser.evaluate(report));
    assert.match(summary,/下次定时同步/u);assert.match(summary,/2 个/u);assert.match(summary,/定时同步/u);
    assert.doesNotMatch(summary,/synthetic|staff-01|合成报修人|门诊|综合科|导出|密钥|电话/iu);
    await browser.evaluate(`(()=>{
     const original=window.fetch;
     window.syncTrace={posts:0,checks:0,refreshes:0,lost:false,retry:null,sameKey:false};
     window.fetch=async(input,init)=>{
      const url=new URL(input,location.href),trace=window.syncTrace;
      if(url.pathname!==${JSON.stringify(sync)})return original(input,init);
      if(init?.method==='POST'){
       const command=JSON.parse(init.body).client_command_id;
       if(trace.posts===1&&!trace.retry){
        trace.retry=command;throw new TypeError('synthetic network unavailable before send');
       }
       if(trace.retry)trace.sameKey=trace.retry===command;
       trace.posts++;
       const response=await original(input,init);
       if(response.status===202&&trace.posts===2){
        await response.arrayBuffer();trace.lost=true;throw new TypeError('synthetic response lost');
       }
       return response;
      }
      if(url.searchParams.has('client_command_id'))trace.checks++;
      const response=await original(input,init);trace.refreshes++;return response;
     };
    })()`);
    const send='[data-action=sync-directory]',reload='[data-action=refresh-directory]';
    await clickWorkbenchControl(browser,send);
    await browser.waitFor("/本次同步已受理|正在同步通讯录|本次同步成功/.test(document.querySelector('.directory-notice')?.innerText)");
    await browser.waitFor("document.querySelector('.directory-notice [data-status=SUCCEEDED]')?.innerText.includes('本次同步成功')",{timeoutMs:45000});
    const first=await admin.staff.get(sync);assert.equal(first.status,200);
    assert.ok(Array.isArray(first.body.history));assert.equal(first.body.history.filter(row=>object(row).trigger==='MANUAL').length,1);
    const stamp=await browser.evaluate('window.syncTrace.refreshes');
    await clickWorkbenchControl(browser,reload);
    await browser.waitFor('window.syncTrace.refreshes>'+String(stamp));
    assert.equal(await browser.evaluate('window.syncTrace.posts'),1);
    await browser.command('Emulation.setDeviceMetricsOverride',{width:900,height:650,deviceScaleFactor:1,mobile:false});
    await browser.waitFor("innerWidth===900 && document.documentElement.scrollWidth<=innerWidth");
    await clickWorkbenchControl(browser,send);
    await browser.waitFor("window.syncTrace.checks>0 && document.querySelector('[data-action=sync-directory]:enabled')?.innerText.includes('重试原请求')");
    assert.equal(await browser.evaluate('window.syncTrace.posts'),1);
    await clickWorkbenchControl(browser,send);
    await browser.waitFor("window.syncTrace.lost && window.syncTrace.sameKey && window.syncTrace.checks>=2 && document.querySelectorAll('.directory-report tbody tr').length>=3");
    await browser.waitFor("document.querySelector('.directory-notice [data-status=SUCCEEDED]')?.innerText.includes('本次同步成功')",{timeoutMs:45000});
    const second=await admin.staff.get(sync);
    assert.ok(Array.isArray(second.body.history));assert.equal(second.body.history.filter(row=>object(row).trigger==='MANUAL').length,2);
    assert.equal(await browser.evaluate('window.syncTrace.posts'),2);
    assert.match(String(await browser.evaluate(report)),/手动同步/u);
    // An unchanged publication keeps the original person and department references.
    // Concurrent local suggestions do not consume the external single-person slot.
    const [details,mixed]=await Promise.all([
      handler.staff.post('/api/workbench/reporter-directory/selection',{directory_version:initials.body.directory_version,
        department_ref:department.department_ref,person_ref:hint.person_ref,relationship_ref:hint.relationship_ref}),
      lookup('门诊 合c'),
    ]);
    assert.equal(mixed.status,200);assert.deepEqual(mixed.body.groups,han.body.groups);
    assert.equal(details.status,200);assert.equal(details.body.state,'VERIFIED');
    assert.equal(details.body.phone_status,'NOT_AUTHORIZED');assert.equal(details.body.phone,null);
    assert.equal(details.body.sex,'FEMALE');assert.doesNotMatch(details.raw,/13800001111|staff-01|open-synthetic/u);
    await pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='DISPATCHER' WHERE role='ADMIN'");
    await clickWorkbenchControl(browser,reload);
    await browser.waitFor("!document.querySelector('.directory-report')&&!document.querySelector('[data-action=sync-directory]')");
    await browser.command('Network.setCookies',{cookies:handler.cookies});
    await browser.command('Page.navigate',{url:root+'settings/reporter-directory'});
    await browser.waitFor("document.body.innerText.includes('当前账号无法管理通讯录')");
    assert.equal(await browser.evaluate("document.querySelector('.directory-report,[data-action=sync-directory]')===null"),true);
    await openWorkbenchSettings(browser);
    assert.equal(await browser.evaluate(`document.querySelector('${link}')===null`),true);
   }finally{await browser?.close();await tls.close();}
  }});
 }finally{
  if(workerTraceFile)await rm(workerTraceFile,{force:true});
  await rm(directory,{recursive:true,force:true});
 }
});

test('MRD-06 compiled admin HTTP accepts authenticated idempotent requests and status is always read only',{timeout:120000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'reporter-sync-'));let workerTraceFile:string|undefined;
 try{
  await withWorkbenchDatabase({purpose:'mrdadmin',run:async({pool,databaseUrl})=>{
   const {migrateReporterSync}=await import('../app/server/scripts/manual-reporter-sync-migrate.mjs');
   await migrateReporterSync({databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1),mode:'apply'});
   workerTraceFile=join(tmpdir(),new URL(databaseUrl).pathname.slice(1)+'-worker-boundaries.jsonl');
   const access=createPilotAccessService({pool});
   const leader=await access.upsertPrincipal({wecomUserId:'runtime-staff',displayName:'合成管理员',roles:['ADMIN'],resolverTeamIds:['PILOT_IT']});
   await access.upsertPrincipal({wecomUserId:'runtime-handler',displayName:'合成接线员',roles:['HANDLER'],resolverTeamIds:['PILOT_IT']});
   const port=await unusedPort(),f=workbenchTestSettings(directory,port);
   f.env.PILOT_DATABASE_URL=databaseUrl;f.env.THIRD_STAFF_INFO_SYNC_KEY='synthetic-directory-key';
   f.settings.workbenchReporterDirectory={rootRef:'synthetic-approved',departmentIds:['a']};f.save();
   const controller=await workbenchMain(['--start'],{env:f.env,roleScriptUrl:new URL('./helpers/human-workbench-boundaries-role.mjs',import.meta.url)});
   assert.ok(controller);
   try{
    const base='http://127.0.0.1:'+port,origin=f.settings.publicOrigin,path='/api/workbench/reporter-directory/sync';
    const admin=client(base,origin),handler=client(base,origin);
    assert.equal((await admin.get(path)).status,401);
    for(const [staff,code] of [[admin,'staff'],[handler,'handler']] as const){
     const login=await staff.get('/workbench/login');assert.equal(login.status,302);assert.ok(login.headers.location);
     const state=new URL(login.headers.location).searchParams.get('state');
     assert.equal((await staff.get('/workbench/callback?code='+code+'&state='+state)).status,303);
    }
    const request={client_command_id:randomUUID()};
    assert.equal((await admin.post(path,request)).status,403,'missing CSRF');
    assert.equal((await handler.get('/api/lifecycle/bootstrap')).body.reporter_directory_sync_enabled,undefined);
    assert.equal((await admin.get('/api/lifecycle/bootstrap')).body.reporter_directory_sync_enabled,true);
    assert.equal((await handler.get(path)).status,403);
    assert.equal((await handler.post(path,request)).status,403);
    assert.equal((await admin.post(path,{...request,principal_id:leader.id})).status,400);
    assert.equal((await admin.post(path+'?run_id='+randomUUID(),request)).status,400);
    assert.equal((await admin.get(path+'?run_id='+randomUUID()+'&client_command_id='+request.client_command_id)).status,400);
    assert.equal((await admin.get(path+'?run_id=invalid')).status,400);
    assert.equal((await admin.get(path+'?export=true')).status,400);
    assert.equal((await admin.get(path+'?client_command_id='+request.client_command_id)).body.tracked,null);
    assert.equal((await pool.query('SELECT 1 FROM reporter_sync.request')).rowCount,0);
    await until(async()=>(await pool.query("SELECT 1 FROM directory.current_snapshot WHERE source_scope LIKE 'workbench-reporter:%'")).rowCount===1);
    const accepted=await admin.post(path,request);assert.equal(accepted.status,202);
    assert.equal(accepted.headers['cache-control'],'no-store');assert.equal(accepted.body.status,'QUEUED');
    assert.deepEqual(Object.keys(accepted.body).sort(),['run_id','status']);
    assert.equal((await admin.post(path,request)).body.run_id,accepted.body.run_id);
    const read=await admin.get(path+'?client_command_id='+request.client_command_id);
    assert.equal(read.status,200);assert.equal(read.headers['cache-control'],'no-store');
    assert.equal(object(read.body.tracked).run_id,accepted.body.run_id);
    assert.equal(object(read.body.tracked).operator,'合成管理员');
    assert.doesNotMatch(read.raw,/synthetic|runtime-staff|staff-01|合成报修人|门诊|provider_|source_scope|phone|session_id|csrf|identity|command_id|secret/u);
    assert.ok(!read.raw.includes(leader.id));
    for(let i=0;i<4;i++)assert.equal((await admin.get(path)).status,200);
    assert.equal((await pool.query('SELECT 1 FROM reporter_sync.request')).rowCount,1);
    await pool.query("UPDATE pilot_ticket.pilot_principal_role SET role='DISPATCHER' WHERE principal_id=$1 AND role='ADMIN'",[leader.id]);
    assert.equal((await admin.get(path)).status,403);assert.equal((await admin.post(path,request)).status,403);
    assert.equal((await admin.post(path,{client_command_id:randomUUID()})).status,403);
    assert.equal((await pool.query('SELECT 1 FROM reporter_sync.request')).rowCount,1);
   }finally{assert.equal((await controller.stop()).process_count,0);}
  }});
 }finally{if(workerTraceFile)await rm(workerTraceFile,{force:true});await rm(directory,{recursive:true,force:true});}
});
