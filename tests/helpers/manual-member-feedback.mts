import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createThirdPartyStaffDirectoryStore} from '../../app/server/src/p2-007-staff-directory-store.mjs';
import {applicationMemberBinding} from '../../app/server/src/yxx-application-member-auth.mjs';
import {followSchemaReady} from '../../app/server/scripts/workbench-follow-migrate.mjs';
import {conversationDeliveryReceiptSchemaReady} from '../../app/server/src/p2-006-delivery-command-schema.mjs';
import {migrateManualReporterFeedback} from '../../app/server/scripts/manual-reporter-feedback-migrate.mjs';
import {readWorkbenchH5RuntimeOptions} from '../../app/server/src/human-workbench-configuration.mjs';
import {lockP2016Realtime} from '../../app/server/src/p2-016-realtime-appender.mjs';
import {transactionP2016} from '../../app/server/src/p2-016-domain-contracts.mjs';
import {createYxxProfile} from '../../app/server/src/p2-g2-yixiaoxiu-profile.mjs';
import {createManualMemberAccess} from '../../app/server/src/yxx-manual-member-access.mjs';
import {createWeComWebOAuth} from '../../app/server/src/p2-g2-wecom-web-oauth.mjs';
import type {YxxIdentityMapping} from '../../app/server/src/p2-g2-yixiaoxiu-delegated-identity.mjs';
import type {TicketAppNotificationOptions} from '../../contracts/workbench_app_notification_contracts.js';
import type {T11Fixture} from './t11-completion-fixture.mjs';
import {entryKey,entryOrigin,httpBrowser,loginYxx,listenYxx} from './p2-g2-yixiaoxiu-fixture.mjs';
import {withT43Fixture,object,rows,text,version,type HttpResponse,type T43Fixture} from './t43-full-service-fixture.mjs';
import {chooseReporter} from './t43-manual-directory.mjs';
import {get,start,complete,launch,close,type Browser} from './t43-service-actions.mjs';
import {launchSystemBrowser} from './p2-006-browser-harness.mjs';

const endpoint=(ref:string)=>'/api/yixiaoxiu/manual-tickets/'+ref+'/feedback';
const protectedText=/MRD18_PRIVATE|manual_reporter_verification|member_id|selection_ref|scopeHash|t43-open-|synthetic-A|1380000|ticket_command_receipt/u;
const safe=(value:unknown)=>assert.doesNotMatch(JSON.stringify(value),protectedText);
const command=(context:Record<string,unknown>)=>({schema_version:1,client_command_id:randomUUID(),feedback:'STILL_UNRESOLVED',
  completed_round_ref:text(context.completed_round_ref),expected_ticket_version:version(context.ticket_version)});
async function migration(databaseUrl:string){
  const target={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1)};
  assert.equal((await migrateManualReporterFeedback(target)).status,'PENDING');
  await assert.rejects(migrateManualReporterFeedback({...target,mode:'apply',expectedDatabase:'other_database'}),/WRONG_DATABASE/u);
  const install=()=>migrateManualReporterFeedback({...target,mode:'apply'});
  assert.deepEqual((await Promise.all([install(),install()])).map(r=>r.status).sort(),['APPLIED','NOOP_ALREADY_APPLIED']);
  assert.equal((await migrateManualReporterFeedback({...target,mode:'rollback'})).status,'ROLLED_BACK');
  assert.equal((await install()).status,'APPLIED');
  return target;
}

// A pre-088 intake has only its delegated proof and an original card.
export async function legacyFeedback(f:T11Fixture,config:{corpId:string;agentId:string},identityMapping:YxxIdentityMapping,
  appNotifications:TicketAppNotificationOptions,ref:string,openId:string){
  const target=await migration(f.databaseUrl);
  const run=async(enabled:boolean,commandId?:string)=>{
    const oauth=createWeComWebOAuth({enabled:true,publicOrigin:entryOrigin,corpId:config.corpId,agentId:config.agentId,resolveCode:async()=>({userid:openId})});
    assert.ok(oauth.enabled);
    const manualAccess=createManualMemberAccess({oauth,config,identityMapping,reporterHmacSecret:entryKey,appNotifications,myReportsEnabled:true});
    assert.ok(manualAccess);
    const app=createYxxProfile({profile:'MEMBER_SELF_SERVICE',pool:f.pool,oauth,publicOrigin:entryOrigin,
      reporterMemberEntry:config,identityMapping,manualAccess,reporterHmacSecret:entryKey,appNotifications,
      yxxSelfService:{featureFlags:{YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true},reporterFeedbackEnabled:true},
      h5:{enabled:true,manualFeedbackEnabled:enabled,privateRoot:join(process.cwd(),'.build','runtime','tmp'),key:new Uint8Array(32).fill(13)}});
    try{
      const member=httpBrowser(await listenYxx(app.server));
      await loginYxx(member,{code:'legacy-feedback-'+(enabled?'on':'off')});
      const path=endpoint(ref),result=await member.request(path);
      assert.equal(result.status,200);const body=object(await result.json()),state=object(body.feedback_context);safe(body);
      assert.equal(state.can_feedback,enabled);
      if(commandId){
        assert.equal(state.rejection,'WRITE_DISABLED');assert.equal(body.csrf_token,null);
        const receipt=await member.request(path+'/commands/'+commandId);assert.equal(receipt.status,200);
        assert.equal(object(await receipt.json()).state,'COMMITTED');
        return commandId;
      }
      const input=command(state);
      const submitted=await member.request(path,{method:'POST',headers:{origin:entryOrigin,'content-type':'application/json',
        'x-csrf-token':text(body.csrf_token),'idempotency-key':input.client_command_id,'if-match':'"'+input.expected_ticket_version+'"'},
        body:JSON.stringify(input)});
      assert.equal(submitted.status,200);assert.equal(object(await submitted.json()).reopened_round_no,2);
      return input.client_command_id;
    }finally{await app.stop();}
  };
  const id=await run(true);
  await run(false,id);
  await assert.rejects(migrateManualReporterFeedback({...target,mode:'rollback'}),/IN_USE/u);
}

async function evidence(browser:Browser,name:string){
  if(process.env.MRD18_EVIDENCE)await writeFile(join(process.env.MRD18_EVIDENCE,'mrd18-'+name+'.png'),Buffer.from(await browser.screenshot(),'base64'));
}
async function mobile(f:T43Fixture,ref:string){
  const cookies=[...f.member.cookies].filter(([,value])=>value).map(([name,value])=>({name,value,url:f.origin+'/',secure:true}));
  const browser=await launchSystemBrowser({url:f.origin+'/wecom/yixiaoxiu/tickets/'+ref,width:390,height:844,
    certificateSpki:f.certificateSpki,cookies,language:'zh-CN'});
  assert.ok(browser);
  let failure:unknown;
  try{
    const submit='[data-action=submit-manual-feedback]',check='[data-action=check-manual-feedback-command]';
    await browser.waitFor(`document.querySelector('${submit}:enabled')?.checkVisibility()`);
    assert.equal(await browser.evaluate(`!document.querySelector('[data-action=submit-bot-feedback]')&&
      document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#ticket').innerText.includes('提交未解决反馈')`),true);
    safe(await browser.evaluate('document.querySelector("#ticket").innerText'));
    // Commit for real, lose only the response, then recover by the original UUID.
    await browser.evaluate(`(()=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        const r=await original(url,options);
        if(String(url).endsWith('/feedback')&&options?.method==='POST'&&r.ok){
          window.lostFeedback=JSON.parse(options.body).client_command_id;
          throw Error('MRD18_LOST_RESPONSE');
        }
        return r;
      };
      const b=document.querySelector('${submit}');b.scrollIntoView({block:'center'});b.focus();
    })()`);
    await evidence(browser,'submit');
    assert.equal(await browser.evaluate("document.activeElement?.dataset.action"),'submit-manual-feedback');
    for(const type of ['keyDown','keyUp'])await browser.command('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',
      windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,...(type==='keyDown'?{text:'\r',unmodifiedText:'\r'}:{})});
    await browser.waitFor(`window.lostFeedback&&document.querySelector('${check}:enabled')?.checkVisibility()`);
    const id=text(await browser.evaluate('window.lostFeedback'));
    assert.equal((await get(f.member,endpoint(ref)+'/commands/'+id)).state,'COMMITTED');
    await evidence(browser,'unconfirmed');
    await browser.command('Page.reload',{ignoreCache:true});
    await browser.waitFor(`!window.lostFeedback&&document.querySelector('${check}:enabled')?.checkVisibility()`);
    const point=object(await browser.evaluate(`(()=>{
      const b=document.querySelector('${check}');b.scrollIntoView({block:'center'});
      const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      return {x,y,hit:document.elementFromPoint(x,y)===b};
    })()`));assert.equal(point.hit,true);
    for(const type of ['mousePressed','mouseReleased'])await browser.command('Input.dispatchMouseEvent',{type,x:Number(point.x),y:Number(point.y),button:'left',clickCount:1});
    await browser.waitFor(`!document.querySelector('${check}')&&document.querySelector('#manual-feedback-panel')?.innerText.includes('已核对原操作结果')`);
    assert.equal(await browser.evaluate(`performance.getEntriesByType('resource').filter(e=>e.name.endsWith('/feedback/commands/${id}')).length`),1);
    await evidence(browser,'confirmed');
  }catch(error){failure=error;console.log('MRD18_MOBILE_FAILURE',error instanceof Error?error.message:'unknown',await browser.evaluate(`({lost:!!window.lostFeedback,visible:!document.hidden,feedback:document.querySelector('#manual-feedback-panel')?.innerText})`).catch(()=>null));await evidence(browser,'failure');}
  await close(browser,failure);
}
async function staffScreen(f:T43Fixture,ticketId:string){
  let browser:Browser|undefined,failure:unknown;
  try{
    browser=await launch(f,'/workbench/app/items/ticket/'+ticketId);
    await browser.waitFor(`document.querySelector('[data-reopen-follow-up]')?.innerText.includes('报修人反馈仍未解决')&&!document.querySelector('.detail-body')?.innerText.includes('正在加载可用操作')`);
    assert.equal(await browser.evaluate("document.querySelectorAll('[data-reopen-follow-up]').length"),1);
    await evidence(browser,'staff');
  }catch(error){failure=error;if(browser)await evidence(browser,'staff-failure');}
  await close(browser,failure);
}

async function qualifyDepartmentReader(f:T43Fixture){
  const reader=f.members[1],entry=f.directory?.options.selection?.entry;
  assert.ok(reader&&entry&&f.directory);
  const directory=createThirdPartyStaffDirectoryStore({pool:f.pool});
  const members=f.directory.people.map(row=>({provider_user_id:row.person,employee_id:row.employee,nickname:row.name,
    phone:null,provider_wecom_id:null}));
  await directory.publishSnapshot({source_scope:'FORMAL',root_ref:'synthetic-mrd18',snapshot:{
    snapshot_version:'d'.repeat(64),members,departments:[{provider_department_id:'ward',parent_provider_department_id:null,
      name:'心内科',provider_gid:null,provider_gid_type:null,depth:0}],
    memberships:members.map(row=>({provider_user_id:row.provider_user_id,provider_department_id:'ward'})),protocol_warnings:[],
    counts:{departments:1,members:2,memberships:2,max_depth:0}}});
  for(const person of f.directory.people){
    const member=await directory.findMemberByProviderUserId({source_scope:'FORMAL',provider_user_id:person.person});
    assert.ok(member);
    await directory.saveResolvedProfile({source_scope:'FORMAL',reporter_identity_hash:applicationMemberBinding(entryKey,entry,person.openUserId,person.memberUserId),
      source_namespace:'WECOM_APP_OPENID',resolution_method:'SYNTHETIC_VERIFIED_UID',member,
      profile:{provider_user_id:person.person,employee_id:person.employee,display_name:person.name,phone:null,sex:null,avatar_url:null}});
  }
  await f.pool.query("UPDATE directory.member_current SET account_status='ACTIVE' WHERE source_scope='FORMAL'");
  const web=await f.webReport('合成门诊网页打印机打印不了。');
  const ticket=await start(f,web);
  const shared=await get(reader,'/api/yixiaoxiu/department-reports');
  assert.ok(rows(shared.items).some(row=>row.ticket_no===ticket.ticket_no));
  safe(shared);
}

async function withdrawDuringWrite(f:T43Fixture,path:string,input:ReturnType<typeof command>,replay=false){
  const directory=f.directory,person=directory?.people[0];assert.ok(directory&&person);
  const blocker=await f.pool.connect();
  let pending:Promise<HttpResponse>|undefined,waiting=false;
  try{
    await blocker.query('BEGIN');
    if(replay)await lockP2016Realtime(blocker);
    else await blocker.query('LOCK TABLE pilot_ticket.ticket_command_receipt IN SHARE MODE');
    const pid=(await blocker.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    assert.ok(pid);
    pending=f.member.post(path,input);
    void pending.catch(()=>undefined);
    const end=Date.now()+1600;
    do{
      const blocked=await f.pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND $2::integer=ANY(pg_blocking_pids(pid)) AND query LIKE $1`,
        [replay?'%pg_advisory_xact_lock%':'%INSERT INTO pilot_ticket.ticket_command_receipt%',pid]);
      if(blocked.rowCount){waiting=true;break;}
      await delay(10);
    }while(Date.now()<end);
    if(waiting){person.active=false;await directory.replaceBindings();}
  }finally{await blocker.query('ROLLBACK');blocker.release();}
  const result=await pending;
  assert.ok(waiting,'expected real transaction wait at '+(replay?'stream':'receipt')+' HTTP '+result?.status);
  assert.ok(result&&[403,404].includes(result.status),'revoked during transaction '+result?.status);
  assert.ok([403,404].includes((await f.member.get(path+'/commands/'+input.client_command_id)).status));
  person.active=true;await directory.replaceBindings();
}
// Hold the same stream mutex as staff. Both valid decisions must be waiting
// on this round before release, so the loser has to re-read the changed round.
async function queuedWindows(f:T43Fixture,path:string,inputs:ReturnType<typeof command>[]){
  const lock=await f.pool.connect();
  let waiting=false,pending:Promise<HttpResponse[]>|undefined;
  try{
    await lock.query('BEGIN');await lockP2016Realtime(lock);
    pending=Promise.all(inputs.map(body=>f.member.post(path,body)));
    void pending.catch(()=>undefined);
    const end=Date.now()+1600;
    do{
      const count=await f.pool.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING(pid)
        WHERE a.datname=current_database() AND l.locktype='advisory' AND NOT l.granted
          AND a.query LIKE '%P2_003_REALTIME_STREAM:CONVERSATION_WORKBENCH%'`);
      if(count.rowCount===2){waiting=true;break;}
      await delay(10);
    }while(Date.now()<end);
  }finally{await lock.query('ROLLBACK');lock.release();}
  const results=await pending;
  assert.ok(waiting&&results,'both windows should be waiting for the same completed round');
  return results;
}
async function expired(f:T43Fixture,path:string,input:ReturnType<typeof command>){
  const definition=(await f.pool.query<{definition:string}>(`SELECT pg_get_functiondef('platform.physical_epoch_ms()'::regprocedure) AS definition`)).rows[0]?.definition;
  assert.ok(definition);
  try{
    // Time travel only inside this helper's own short-lived database.
    await f.pool.query(`CREATE OR REPLACE FUNCTION platform.physical_epoch_ms() RETURNS bigint LANGUAGE sql VOLATILE
      AS $$ SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint+301000 $$`);
    const stale=await f.member.post(path,input);
    assert.equal(stale.status,409,stale.raw);
    assert.equal(object(stale.body.error).code,'YXX_ROUND_CONFLICT');
  }finally{await f.pool.query(definition);}
}

export async function exerciseManualFeedback(appOnly:boolean){
  assert.equal(readWorkbenchH5RuntimeOptions({}).manualFeedbackEnabled,undefined);
  assert.throws(()=>readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED:'true'}));
  assert.throws(()=>readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED:'1'}));
  assert.equal(readWorkbenchH5RuntimeOptions({YIXIAOXIU_H5_ENABLED:'true',YIXIAOXIU_H5_MANUAL_FEEDBACK_ENABLED:'true',
    YIXIAOXIU_H5_PRIVATE_ROOT:process.cwd(),YIXIAOXIU_H5_MEDIA_KEY_HEX:'a'.repeat(64)}).manualFeedbackEnabled,true);
  await withT43Fixture(async f=>{
    const admin=f.staff[0],other=f.members[1],directory=f.directory;
    assert.ok(admin&&other&&directory);
    const target=await migration(f.databaseUrl);
    assert.ok(await followSchemaReady(f.pool));
    assert.ok(await conversationDeliveryReceiptSchemaReady(f.pool));
    if(!appOnly){
      const test=await f.pool.connect();
      try{
        await test.query('BEGIN');
        await test.query("UPDATE pilot_ticket.manual_feedback_migration SET original_actor_check='unexpected'");
        assert.equal(await followSchemaReady(test),false);
        assert.equal(await conversationDeliveryReceiptSchemaReady(test),false);
      }finally{await test.query('ROLLBACK');test.release();}
    }
    const choice=await chooseReporter(admin);
    assert.equal(choice.member.message_reachability,'UNREACHABLE');
    const response=await admin.post('/api/workbench/reports',{schema_version:2,client_command_id:randomUUID(),
      source:appOnly?'PHONE':'ON_SITE',description:'MRD18_PRIVATE 合成打印机无法打印，请协助处理。',location:{text:'MRD18_PRIVATE',unknown:false},reporter:choice.reporter});
    assert.equal(response.status,202);
    const intake=await f.intake(text(response.body.intake_id));
    const active=await start(f,intake),ticketId=text(active.id),staffPath='/api/tickets/'+ticketId;
    const ref=text(rows((await get(f.member,'/api/yixiaoxiu/my-reports?source=MANUAL')).items)[0]?.ref),path=endpoint(ref);
    const read=async()=>{
      const context=await get(f.member,path);safe(context);
      return object(context.feedback_context);
    };
    assert.equal((await read()).can_feedback,false);
    const completed=await complete(admin,active,'MRD18_PRIVATE 内部处理过程');
    const first=await read(),input=command(first);
    assert.equal(first.can_feedback,true);assert.equal(first.completed_round_no,1);
    if(!appOnly)await qualifyDepartmentReader(f);
    assert.equal((await other.get(path)).status,404);
    assert.equal((await other.post(path,input)).status,404);
    assert.equal((await other.get(path+'/commands/'+input.client_command_id)).status,404);
    assert.equal((await f.member.post(path,{...input,text:'普通补充'})).status,400);
    assert.equal((await f.member.post(path,{...input,expected_ticket_version:input.expected_ticket_version+1})).status,409);
    assert.equal((await f.member.post(path,{...input,completed_round_ref:'A'.repeat(32)})).status,409);
    assert.equal((await f.member.post(path,{...input,feedback:'SUPPLEMENT'})).status,400);
    assert.equal((await f.member.post('/api/yixiaoxiu/requests/'+ref+'/feedback',input)).status,404);
    const cookies=[...other.cookies];other.cookies.clear();
    try{
      assert.equal((await other.get(path)).status,401);
      assert.equal((await other.post(path,input)).status,401);
    }finally{for(const [key,value] of cookies)other.cookies.set(key,value);}
    if(appOnly){
      await mobile(f,ref);
      await staffScreen(f,ticketId);
    }else{
      await expired(f,path,input);
      await withdrawDuringWrite(f,path,input);
      const status=path+'/commands/'+input.client_command_id;
      assert.equal((await get(f.member,status)).state,'UNKNOWN');
      assert.deepEqual(await get(admin,staffPath),completed,'receipt-time withdrawal must roll back Core and next cycle');
      const calls=await Promise.all([f.member.post(path,input),f.member.post(path,input)]);
      assert.deepEqual(calls.map(r=>r.status),[200,200]);
      assert.deepEqual(calls.map(r=>r.body.replayed).sort(),[false,true]);
      assert.deepEqual({...calls[0]?.body,replayed:true},{...calls[1]?.body,replayed:true});
      for(const call of calls)safe(call.body);
      assert.equal((await get(f.member,status)).state,'COMMITTED');
      await withdrawDuringWrite(f,path,input,true);
      assert.equal((await get(f.member,status)).state,'COMMITTED');
    }
    const reopened=await get(admin,staffPath);
    assert.equal(reopened.status,'REOPENED');assert.equal(reopened.assignee_id,null);
    assert.equal(reopened.version,version(completed.version)+1);
    assert.deepEqual(reopened.reopen_follow_up,{origin:'MANUAL_REPORTER',is_previous_handler:true,awaiting_acceptance:true});
    assert.equal((await read()).can_feedback,false);
    await assert.rejects(migrateManualReporterFeedback({...target,mode:'rollback'}),/IN_USE/u);
    const next=await start(f,intake);
    await complete(admin,next,'MRD18_PRIVATE 第二轮');
    const second=await read();
    assert.equal(second.completed_round_no,2);assert.notEqual(second.completed_round_ref,first.completed_round_ref);
    assert.equal((await f.member.post(path,{...input,client_command_id:randomUUID()})).status,409);
    if(!appOnly){
      assert.equal((await f.member.post(path,{...command(second),client_command_id:input.client_command_id})).status,409);
      assert.equal((await f.member.post(path,input)).body.replayed,true);
    }
    assert.equal((await get(admin,staffPath)).status,'COMPLETED');
    const windows=[command(second),command(await read())];
    const race=await queuedWindows(f,path,windows);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    assert.equal(race.find(r=>r.status===200)?.body.reopened_round_no,3);
    const facts=await f.pool.query(`SELECT c.cycle_no,r.origin,e.event_type,e.reason_code,e.operator_type,l.command_type
      FROM pilot_ticket.ticket_cycle_reopen r
      JOIN pilot_ticket.ticket_handling_cycle c ON c.id=r.completed_cycle_id AND c.staff_completion_event_id=r.completion_event_id
      JOIN pilot_ticket.ticket_event e ON e.event_id=r.reopen_event_id
      JOIN pilot_ticket.ticket_command_receipt l ON l.result_ticket_event_id=e.event_id AND l.client_command_id=r.client_command_id
      WHERE r.ticket_id=$1 AND r.source_intake_id=$2 ORDER BY c.cycle_no`,[ticketId,intake.intakeId]);
    assert.deepEqual(facts.rows,[1,2].map(cycle_no=>({cycle_no,origin:'MANUAL_REPORTER',event_type:'ticket.reopened',
      reason_code:'REPORTER_STILL_UNRESOLVED',operator_type:'REPORTER',command_type:'MANUAL_REPORTER_FEEDBACK'})));
    assert.equal((await f.pool.query('SELECT 1 FROM intake.web_request_binding WHERE intake_id=$1',[intake.intakeId])).rowCount,0);
    const timeline=await get(f.member,'/api/reporter/tickets/'+ref+'/timeline');
    safe(timeline);assert.match(JSON.stringify(timeline),/合成设备已恢复/u);
    await f.runtime.roundNotifications.runOnce();assert.equal(f.senderCalls.length,0);
    const actorPrincipalId=text(f.principals[0]);
    await transactionP2016(f.pool,transaction=>f.runtime.reporterAccess.revokeInTransaction({transaction,ticketId,actorPrincipalId}));
    assert.equal((await f.member.get(path)).status,404);
    for(const intent of windows){
      assert.equal((await f.member.post(path,intent)).status,404);
      assert.equal((await f.member.get(path+'/commands/'+intent.client_command_id)).status,404);
    }
    console.log('MRD18',appOnly?'APP_OPENID':'DELEGATED','manual origins and receipts 2, rounds 3, external sends 0');
  },{appOnly,reporterDirectory:true,manualMemberH5:true,manualFeedbackEnabled:true});
}
