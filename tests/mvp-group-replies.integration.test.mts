import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withT24Fixture} from './helpers/t24-round-notification-fixture.mjs';
import {seedPersistedIntake} from './helpers/p2-015-postgres-harness.mjs';
import {createP2016OrchestrationWorker} from '../app/server/src/p2-016-orchestration-adapters.mjs';
import {createP2016WeComSender} from '../app/server/src/p2-016-wecom-sender.mjs';
import {createCommunicationDeliveryWorker} from '../app/server/src/p2-004-communication-delivery-worker.mjs';
import {createMvpNotificationAdmission,MVP_GROUP_RECEIVED,MVP_GROUP_CLARIFY,MVP_GROUP_THANKS} from '../app/server/src/mvp-group-replies.mjs';
import {composeConversationRuleAdmission} from '../app/server/src/conversation-rule-admission.mjs';
import {ApplicationMemberUnavailableError} from '../app/server/src/wecom-application-member.mjs';
import {migrateTicketReporterProfiles} from '../app/server/scripts/ticket-reporter-profiles-migrate.mjs';
import {migrateTicketReporterSex} from '../app/server/scripts/ticket-reporter-sex-migrate.mjs';
import {migrateBotReporterSex} from '../app/server/scripts/bot-reporter-sex-migrate.mjs';
import {createReporterPhoneDirectory} from '../app/server/src/workbench-reporter-phones.mjs';
import {createWorkbenchReporterDirectory} from '../app/server/src/workbench-reporter-directory.mjs';
import {createTicketReporterProfileWorker} from '../app/server/src/ticket-reporter-profiles.mjs';
import {botReporterSexReady} from '../app/server/src/bot-reporter-sex.mjs';

const flags={RULE_FIRST_ORCHESTRATION_ENABLED:true,MANUAL_REVIEW_QUEUE_ENABLED:true};

test('MRD-15 Bot only projects original group and direct reporters, retries missing fields and keeps outbound routes unchanged',{timeout:240000},async()=>{
 await withT24Fixture(async context=>{
  const {pool,databaseUrl,runtime}=context;
  const migration={databaseUrl,expectedDatabase:new URL(databaseUrl).pathname.slice(1)};
  const apply={...migration,mode:'apply' as const};
  await migrateTicketReporterProfiles(apply);
  await assert.rejects(migrateBotReporterSex(migration),/081_REQUIRED/u);
  await migrateTicketReporterSex(apply);
  assert.equal(await botReporterSexReady(pool),false);
  assert.equal((await migrateBotReporterSex(migration)).status,'PENDING');
  await assert.rejects(migrateBotReporterSex({...apply,expectedDatabase:'wrong'}),/DATABASE_MISMATCH/u);
  assert.deepEqual((await Promise.all([migrateBotReporterSex(apply),migrateBotReporterSex(apply)])).map(r=>r.status).sort(),['APPLIED','NOOP_ALREADY_APPLIED']);
  assert.equal(await botReporterSexReady(pool),true);
  const identityHmacKey='mvp-synthetic-identity-key',botId='bot-test',applicationScope={corpId:'corp',agentId:'42',scopeSecret:'only-for-this-synthetic-test-identity-secret'};
  const common={pool,mvpPolicy:true,identityHmacKey,notifications:runtime.notifications,realtime:runtime.realtimeProjector,reuseRecordedProfile:true};
  const empty=createP2016OrchestrationWorker(common);
  const cycle=()=>({feature_flags:flags,batch_size:20,now_epoch_ms:String(Date.now()+15000)});
  await empty.processDueBatch(cycle());await empty.stop();
  const name='报修人同名样本',mobile='13800000000',accessTokenProvider=async()=>'isolated';
  const since=String(Date.now()-60000);
  let detailCount=0,slow=false,memberActive=true,sex:string|null='code-f',hasPhone=false,openId='open-original';
  let duringDetail:(()=>Promise<void>)|null=null;
  const senders:string[]=[];
  const fetchImpl:typeof fetch=async(value,init)=>{
   const url=new URL(String(value));
   if(url.pathname.endsWith('/userid_to_openuserid')){
    const sender=String(JSON.parse(String(init?.body)).userid_list[0]);senders.push(sender);
    return Response.json({errcode:0,open_userid_list:[{userid:sender,open_userid:openId}]});
   }
   if(url.pathname.endsWith('/user/get'))return Response.json({errcode:0,userid:openId,status:memberActive?1:2,name,department:[7]});
   if(url.pathname.endsWith('/department/get'))return Response.json({errcode:0,department:{id:7,name:'合成科室'}});
   if(url.pathname.endsWith('/getToken'))return Response.json({result:'TRUE',data:{token:'synthetic'}});
   if(url.pathname.endsWith('/getOrganizationTree'))return Response.json({result:'TRUE',data:[{id:'org',name:'合成科室',users:[
    {user_id:'other-person',tuishiben_id:'other-employee',wecom_id:'other-open',nickname:name},
    {user_id:'original',tuishiben_id:'employee',wecom_id:'open-original',nickname:name,phone:mobile},
   ]}]});
   assert.ok(url.pathname.endsWith('/getUserInfo'));assert.equal(new URLSearchParams(String(init?.body)).get('uid'),'employee');
   detailCount++;
   if(slow)await new Promise(resolve=>setTimeout(resolve,2050));
   await duringDetail?.();
   return Response.json({result:'TRUE',data:{user_id:'original',employee_id:'employee',nickname:name,phoneno:hasPhone?mobile:null,sex}});
  };
  const provider=createReporterPhoneDirectory({scope:applicationScope,phones:{rootRef:'test'},sex:{rootRef:'test',dictionary:{male:'code-m',female:'code-f'}},
    keyProvider:()=> 'synthetic',accessTokenProvider,fetchImpl});
  const options={botId,identityHmacKey,accessTokenProvider,fetchImpl,applicationScope,readBotFields:provider.readFields,
   readBotPhone:provider.read,botReporterSexSinceEpochMs:since};
  const directoryPort=createWorkbenchReporterDirectory(options);
  const worker=createP2016OrchestrationWorker({...common,directoryPort});
  const profileOptions={pool,botId,identityHmacKey,directoryPort,enabled:true,botReporterSexEnabled:true,botReporterSexSinceEpochMs:since};
  const profiles=createTicketReporterProfileWorker(profileOptions);
  const seed=(chatType:'single'|'group')=>seedPersistedIntake({pool,text:'打印机打印不了。',chatType,requestType:'INCIDENT',status:'RECEIVED'});
  const row=async(id:string)=>{
   const rows=await pool.query<{sex:string|null;source:string|null;epoch:string|null;profile:Record<string,unknown>;name:string|null}>(`SELECT
    p.reporter_sex AS sex,p.sex_source AS source,p.sex_captured_epoch_ms::text AS epoch,j.profile_snapshot AS profile,p.reporter_name AS name
    FROM pilot_ticket.ticket t JOIN intake.contact_journey j ON j.origin_intake_id=t.source_intake_id AND j.linked_ticket_id=t.id
    JOIN intake.ticket_reporter_profile p ON p.ticket_id=t.id WHERE t.source_intake_id=$1`,[id]);
   assert.equal(rows.rowCount,1);const result=rows.rows[0];assert.ok(result);return result;
  };
  const due=(id:string)=>pool.query('UPDATE bot_reporter.pending SET due_ms=0 WHERE intake_id=$1',[id]);
  try{
   assert.equal(await profiles.ready(),true);
   const group=await seed('group');
   await worker.processDueBatch(cycle());
   // A later speaker in this very group is not the owner of its first report.
   await pool.query(`WITH extra AS (
    INSERT INTO channel.message_inbox(schema_version,provider,msg_id,idempotency_key,req_id,bot_id,
     chat_type,chat_id,sender_user_id,msg_type,received_at,raw_text,clean_text,normalized_message,
     processing_status,response_snapshot,privacy_class,trace_id,retention_until,completed_at)
    SELECT 1,provider,'later-'||msg_id,provider||':later-'||msg_id,'later-'||req_id,bot_id,
     chat_type,chat_id,'later-speaker','text',received_at,'后续说明','后续说明','{"msgtype":"text","text":{"content":"后续说明"}}'::jsonb,
     processing_status,response_snapshot,privacy_class,trace_id,retention_until,completed_at
    FROM channel.message_inbox WHERE id=$1 RETURNING id,received_at)
    INSERT INTO intake.service_intake_message(intake_id,channel_message_id,relation_type,sequence_no,linked_at,trace_id)
     SELECT $2,id,'SUPPLEMENT',2,received_at,'synthetic-later' FROM extra`,[group.messageId,group.intakeId]);
   await profiles.runOnce();
   const seen=await row(group.intakeId);
   assert.equal(seen.sex,'FEMALE');assert.equal(seen.source,'REPORT_SNAPSHOT');assert.equal(seen.name,name);
   assert.ok(seen.epoch);assert.doesNotMatch(JSON.stringify(seen.profile),/FEMALE|code-f|open-original|13800000000/u);
   assert.equal(detailCount,1);
   hasPhone=true;sex='code-m';
   const direct=await seed('single');
   await worker.processDueBatch(cycle());await profiles.runOnce();
   const personal=await row(direct.intakeId);
   assert.equal(personal.sex,'MALE');assert.equal(personal.source,'REPORT_SNAPSHOT');assert.equal(personal.profile.version,'bot-verified-mobile/1');
   assert.equal(detailCount,2);
   assert.equal((await pool.query('SELECT 1 FROM bot_reporter.pending')).rowCount,0);
   const before=(await pool.query('SELECT m::text FROM communication.message m ORDER BY m.id')).rows;
   await Promise.all([worker.processDueBatch(cycle()),worker.processDueBatch(cycle())]);
   await Promise.all([profiles.runOnce(),createTicketReporterProfileWorker(profileOptions).runOnce()]);
   assert.deepEqual(await row(group.intakeId),seen);assert.deepEqual(await row(direct.intakeId),personal);
   assert.deepEqual((await pool.query('SELECT m::text FROM communication.message m ORDER BY m.id')).rows,before);
   assert.equal(detailCount,2);

   sex=null;
   const deferred=await seed('group');
   await worker.processDueBatch(cycle());await profiles.runOnce();
   const retained=await row(deferred.intakeId);assert.equal(retained.sex,null);assert.equal(retained.name,name);
   await due(deferred.intakeId);
   sex='code-f';duringDetail=async()=>{memberActive=false;};
   await profiles.runOnce();assert.equal((await row(deferred.intakeId)).sex,null);
   memberActive=true;duringDetail=null;
   await due(deferred.intakeId);openId='other-open';
   await profiles.runOnce();assert.equal((await row(deferred.intakeId)).sex,null);
   openId='open-original';await due(deferred.intakeId);
   const late=Date.now(),prior=detailCount;
   await Promise.all([profiles.runOnce(),createTicketReporterProfileWorker(profileOptions).runOnce()]);
   const filled=await row(deferred.intakeId);
   assert.equal(detailCount,prior+1);assert.equal(filled.sex,'FEMALE');assert.equal(filled.source,'LATER_LOOKUP');
   assert.ok(Number(filled.epoch)>=late);assert.deepEqual(filled.profile,retained.profile);

   slow=true;
   const timeout=await seed('single');
   await worker.processDueBatch(cycle());await profiles.runOnce();
   assert.equal((await row(timeout.intakeId)).sex,null);
   await new Promise(resolve=>setTimeout(resolve,400));slow=false;
   await due(timeout.intakeId);await profiles.runOnce();
   assert.equal((await row(timeout.intakeId)).source,'LATER_LOOKUP');
   const wrong=await seed('group');
   await pool.query("UPDATE channel.message_inbox SET bot_id='not-this-bot' WHERE id=$1",[wrong.messageId]);
   const callsBefore=detailCount;
   await worker.processDueBatch(cycle());await profiles.runOnce();
   assert.equal((await row(wrong.intakeId)).sex,null);
   assert.equal((await pool.query('SELECT 1 FROM bot_reporter.pending WHERE intake_id=$1',[wrong.intakeId])).rowCount,0);
   assert.equal(detailCount,callsBefore);
   const changed=await seed('group');
   duringDetail=async()=>{await pool.query("UPDATE channel.message_inbox SET chat_id='other-group' WHERE id=$1",[changed.messageId]);};
   await worker.processDueBatch(cycle());await profiles.runOnce();duringDetail=null;
   assert.equal((await row(changed.intakeId)).sex,null);
   assert.doesNotMatch(JSON.stringify((await row(changed.intakeId)).profile),/13800000000/u);
   assert.equal((await pool.query('SELECT 1 FROM bot_reporter.pending WHERE intake_id=$1',[changed.intakeId])).rowCount,0);
   const rebound=await seed('single');
   duringDetail=async()=>{openId='different-account';};
   await worker.processDueBatch(cycle());await profiles.runOnce();duringDetail=null;
   assert.equal((await row(rebound.intakeId)).sex,null);
   openId='open-original';
   const historical=await seed('single');
   const future=createP2016OrchestrationWorker({...common,directoryPort:createWorkbenchReporterDirectory({
     ...options,botReporterSexSinceEpochMs:String(Date.now()+86400000),
   })});
   try{await future.processDueBatch(cycle());}finally{await future.stop();}
   await profiles.runOnce();
   assert.equal((await row(historical.intakeId)).sex,null);
   assert.equal((await pool.query('SELECT 1 FROM bot_reporter.pending WHERE intake_id=$1',[historical.intakeId])).rowCount,0);
   assert.ok(senders.every(sender=>sender==='user-test'));
   const replies=(await pool.query<{text:string}>(`SELECT m.content->>'text' AS text FROM communication.message m
     JOIN intake.deterministic_decision d ON d.id::text=m.content->'group_reply'->>'decision_id'
     WHERE d.service_intake_id=ANY($1::uuid[])`,[[group.intakeId,direct.intakeId]])).rows;
   assert.deepEqual(replies,[{text:MVP_GROUP_RECEIVED}]);
   assert.doesNotMatch(JSON.stringify((await pool.query('SELECT content FROM communication.message')).rows),/MALE|FEMALE|13800000000|code-f|code-m|open-original/u);
   await pool.query('ALTER TABLE bot_reporter.pending DROP CONSTRAINT bot_pending_fields, ADD CONSTRAINT bot_pending_fields CHECK (true)');
   assert.equal(await profiles.ready(),false);
   await assert.rejects(migrateBotReporterSex(apply),/BOT_REPORTER_SCHEMA_DRIFT/u);
  }finally{provider.close();await worker.stop();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});
test('MVP production rule worker classifies group faults, uncertainty, pure thanks and silence with one source-bound receipt and no Webhook dependency',{timeout:240000},async()=>{
 await withT24Fixture(async context=>{
  const worker=createP2016OrchestrationWorker({pool:context.pool,mvpPolicy:true,identityHmacKey:'mvp-synthetic-identity-key',notifications:context.runtime.notifications,realtime:context.runtime.realtimeProjector});
  const vectors=[
   {text:'@医小修 合成打印机打印不了。',expected:MVP_GROUP_RECEIVED,ticket:true},
   {text:'@医小修 在吗',expected:MVP_GROUP_CLARIFY,ticket:false},
   {text:'@医小修 谢谢',expected:MVP_GROUP_THANKS,ticket:false},
   {text:'@医小修 天气怎么样',expected:null,ticket:false},
   {text:'@医小修 谢谢，打印机打印不了。',expected:MVP_GROUP_RECEIVED,ticket:true},
  ];
  const sources:Awaited<ReturnType<typeof seedPersistedIntake>>[]=[];
  for(const [i,vector] of vectors.entries())sources.push(await seedPersistedIntake({pool:context.pool,text:vector.text,chatType:'group',requestType:'UNKNOWN',status:'RECEIVED',tag:'mvp-reply-'+i}));
  const pump=()=>worker.processDueBatch({feature_flags:flags,batch_size:20,now_epoch_ms:String(Date.now()+15000)});
  try{
   await pump();const calls:{target:string;text:string}[]=[];let qualificationUnavailable=false,failAfterQualification=false,localLookupUnavailable=false;
   const faultingPool=new Proxy(context.pool,{get:(target,key)=>key==='query'?new Proxy(target.query,{apply:(query,_receiver,args)=>{if(localLookupUnavailable){localLookupUnavailable=false;throw Error('SYNTHETIC_FINAL_LOOKUP_UNAVAILABLE');}return Reflect.apply(query,target,args);}}):Reflect.get(target,key)});
   const sender=createP2016WeComSender({mvpPolicy:true,groupReplies:{pool:faultingPool,authorize:async()=>{if(qualificationUnavailable)throw new ApplicationMemberUnavailableError();if(failAfterQualification){failAfterQualification=false;localLookupUnavailable=true;}return true;}},gateway:{getAuthenticatedClient:()=>({sendMessage:async(target,body)=>{
    assert.equal(body.msgtype,'markdown');if(body.msgtype==='markdown')calls.push({target,text:body.markdown.content});return {errcode:0};}})},
    enabled:true,cardEnabled:true,allowedTargetHashes:[],reporterAccess:context.runtime.reporterAccess,origin:'https://reporter.example.test',allowedHosts:['reporter.example.test'],linkMode:'MEMBER_REQUIRED'});
   const delivery=createCommunicationDeliveryWorker({pool:context.pool,enabled:true,sender,attemptAdmission:composeConversationRuleAdmission(createMvpNotificationAdmission())});
   for(const [i,vector] of vectors.entries()){
    const source=sources[i];assert.ok(source);
    const facts=await context.pool.query<{ticket_id:string|null}>('SELECT pilot_ticket_id::text AS ticket_id FROM intake.service_intake WHERE id=$1::uuid',[source.intakeId]);assert.equal(facts.rows[0]?.ticket_id!==null,vector.ticket);
    const replies=await context.pool.query<{id:string;text:string}>(`SELECT d.id::text,m.content->>'text' AS text FROM communication.message m JOIN communication.outbox o ON o.message_id=m.id JOIN communication.delivery d ON d.outbox_id=o.id
     JOIN intake.deterministic_decision dec ON dec.id::text=m.content->'group_reply'->>'decision_id' WHERE dec.service_intake_id=$1::uuid AND m.sender_system_code='MVP_GROUP_REPLY'`,[source.intakeId]);
    assert.equal(replies.rowCount,vector.expected===null?0:1,vector.text);
    if(vector.expected!==null){assert.equal(replies.rows[0]?.text,vector.expected);const id=replies.rows[0]?.id??'';
     if(i===0){qualificationUnavailable=true;const pending=await delivery.deliver({deliveryId:id});assert.ok(pending&&'status'in pending);assert.equal(pending.status,'PENDING');assert.equal(pending.side_effect_state,'NOT_ATTEMPTED');assert.equal(calls.length,0);qualificationUnavailable=false;
      await context.pool.query('WITH stamp AS(SELECT platform.physical_epoch_ms()-1000 AS epoch) UPDATE communication.delivery SET next_attempt_epoch_ms=epoch,next_attempt_at=platform.local_from_epoch_ms(epoch) FROM stamp WHERE id=$1::uuid',[id]);}
     if(i===0){failAfterQualification=true;const pending=await delivery.deliver({deliveryId:id});assert.ok(pending&&'status'in pending);assert.equal(pending.status,'PENDING');assert.equal(pending.side_effect_state,'NOT_ATTEMPTED');assert.equal(calls.length,0);
      await context.pool.query('WITH stamp AS(SELECT platform.physical_epoch_ms()-1000 AS epoch) UPDATE communication.delivery SET next_attempt_epoch_ms=epoch,next_attempt_at=platform.local_from_epoch_ms(epoch) FROM stamp WHERE id=$1::uuid',[id]);}
     const result=await delivery.deliver({deliveryId:id});assert.ok(result&&'status'in result);assert.equal(result.status,'SENT');assert.equal(await delivery.deliver({deliveryId:id}),null);}
   }
   assert.equal(calls.length,4);const before=(await context.pool.query<{n:number}>('SELECT count(*)::integer AS n FROM communication.delivery')).rows[0]?.n;
   await pump();assert.equal((await context.pool.query<{n:number}>('SELECT count(*)::integer AS n FROM communication.delivery')).rows[0]?.n,before);
   assert.equal(calls.some(c=>c.text.includes('user-test')),false);
   assert.equal((await context.pool.query("SELECT 1 FROM communication.message WHERE sender_system_code='RULE_FIRST_ORCHESTRATOR' AND id IN(SELECT message_id FROM communication.outbox) AND content->>'text' LIKE '%群里继续补充%'")).rowCount,0);
  }finally{await worker.stop();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('MVP human takeover permanently suppresses ordinary rules but permits a fixed thanks bound to the new original message',{timeout:240000},async()=>{
 await withT24Fixture(async context=>{
  const worker=createP2016OrchestrationWorker({pool:context.pool,mvpPolicy:true,identityHmacKey:'mvp-synthetic-identity-key',notifications:context.runtime.notifications,realtime:context.runtime.realtimeProjector});
  const pump=()=>worker.processDueBatch({feature_flags:flags,batch_size:20,now_epoch_ms:String(Date.now()+15000)});
  const group='mvp-live-group',inbound=async(text:string)=>{
   const msgid=randomUUID(),result=await context.runtime.assembly.handleFrame({cmd:'aibot_msg_callback',headers:{req_id:'mvp-'+msgid},body:{aibotid:'bot-test',msgid,chattype:'group',chatid:group,from:{userid:'user-test'},msgtype:'text',text:{content:'@医小修 '+text}}});assert.equal(result.ok,true);
   const q=await context.pool.query<{id:string;intake_id:string}>(`SELECT m.id::text,r.intake_id::text FROM channel.message_inbox m JOIN intake.service_intake_message r ON r.channel_message_id=m.id WHERE m.msg_id=$1`,[msgid]);assert.equal(q.rowCount,1);const row=q.rows[0];assert.ok(row);return row;
  };
  try{
   const first=await inbound('打印机打印不了。');await pump();await context.runtime.coordinator.runOnce();await pump();
   const session=(await context.pool.query<{id:string}>('SELECT id::text FROM conversation.session WHERE service_intake_id=$1::uuid',[first.intake_id])).rows[0];assert.ok(session);
   const cookie=context.cookies[0];assert.ok(cookie);const read=async(path:string)=>{const res=await fetch(context.origin+path,{headers:{cookie}});assert.equal(res.status,200);return await res.json() as Record<string,unknown>;};
   const bootstrap=await read('/api/lifecycle/bootstrap'),detail=await read('/api/conversations/'+session.id),s=detail.session as {row_version:number};
   const command={client_command_id:randomUUID(),expected_row_version:s.row_version,target_principal_id:context.principals[0]?.id,reason_code:'WORKBENCH_TAKEOVER'};
   const take=await fetch(context.origin+'/api/conversations/'+session.id+'/takeover',{method:'POST',headers:{cookie,origin:context.origin,'content-type':'application/json','x-csrf-token':String(bootstrap.csrf_token),'idempotency-key':command.client_command_id,'if-match':'"'+s.row_version+'"'},body:JSON.stringify(command)});assert.equal(take.status,200,await take.text());
   const before=(await context.pool.query<{n:number}>('SELECT count(*)::integer AS n FROM pilot_ticket.ticket_event')).rows[0]?.n;
   const thanks=await inbound('谢谢');assert.equal(thanks.intake_id,first.intake_id);await pump();
   const notices=await context.pool.query<{id:string;text:string;kind:string}>(`SELECT d.id::text,m.content->>'text' AS text,m.content->'group_reply'->>'kind' AS kind FROM communication.message m JOIN communication.outbox o ON o.message_id=m.id JOIN communication.delivery d ON d.outbox_id=o.id
    JOIN intake.deterministic_decision dec ON dec.id::text=m.content->'group_reply'->>'decision_id' WHERE dec.service_intake_id=$1::uuid ORDER BY m.created_at,m.id`,[first.intake_id]);
   assert.equal(notices.rowCount,2);assert.equal(notices.rows[1]?.text,MVP_GROUP_THANKS);
   let sent=0;const delivery=createCommunicationDeliveryWorker({pool:context.pool,enabled:true,sender:{send:async()=>{sent++;return {outcome:'ACKNOWLEDGED',provider_message_id:null,error_code:null,retryable:false};}},attemptAdmission:composeConversationRuleAdmission(createMvpNotificationAdmission())});
   for(const row of notices.rows)await delivery.deliver({deliveryId:row.id});assert.equal(sent,1);
   const states=await context.pool.query<{status:string;kind:string}>(`SELECT d.status,m.content->'group_reply'->>'kind' AS kind FROM communication.delivery d JOIN communication.outbox o ON o.id=d.outbox_id JOIN communication.message m ON m.id=o.message_id WHERE d.id=ANY($1::uuid[]) ORDER BY m.created_at,m.id`,[notices.rows.map(n=>n.id)]);
   assert.deepEqual(states.rows,[{status:'CANCELLED',kind:'RECEIVED'},{status:'SENT',kind:'THANKS'}]);
   assert.equal((await context.pool.query<{n:number}>('SELECT count(*)::integer AS n FROM pilot_ticket.ticket_event')).rows[0]?.n,before);
   const supplement=await inbound('打印机位置在合成区。');await pump();
   const remaining=await context.pool.query("SELECT m.content,i.status,i.id::text,j.status AS journey_status FROM communication.message m JOIN intake.deterministic_decision d ON d.id::text=m.content->'group_reply'->>'decision_id' JOIN intake.service_intake i ON i.id=d.service_intake_id JOIN intake.contact_journey j ON j.id=d.journey_id WHERE m.sender_system_code='MVP_GROUP_REPLY' AND i.id=$1::uuid",[first.intake_id]);
   assert.equal(supplement.intake_id,first.intake_id,JSON.stringify(remaining.rows));assert.equal(remaining.rowCount,2,JSON.stringify(remaining.rows));
  }finally{await worker.stop();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('MVP a newly batched fault remains eligible when followed by thanks',{timeout:240000},async()=>{
 await withT24Fixture(async context=>{
  const worker=createP2016OrchestrationWorker({pool:context.pool,mvpPolicy:true,identityHmacKey:'mvp-synthetic-identity-key',notifications:context.runtime.notifications,realtime:context.runtime.realtimeProjector});
  const inbound=async(text:string)=>{
   const msgid=randomUUID();const result=await context.runtime.assembly.handleFrame({cmd:'aibot_msg_callback',headers:{req_id:'mvp-batch-'+msgid},body:{aibotid:'bot-test',msgid,chattype:'group',chatid:'mvp-batched-fault',from:{userid:'user-test'},msgtype:'text',text:{content:'@医小修 '+text}}});assert.equal(result.ok,true);
   const row=(await context.pool.query<{intake_id:string}>('SELECT r.intake_id::text FROM channel.message_inbox m JOIN intake.service_intake_message r ON r.channel_message_id=m.id WHERE m.msg_id=$1',[msgid])).rows[0];assert.ok(row);return row.intake_id;
  };
  try{
   const fault=await inbound('打印机打印不了。');assert.equal(await inbound('谢谢'),fault);
   await worker.processDueBatch({feature_flags:flags,batch_size:20,now_epoch_ms:String(Date.now()+15000)});
   const intake=(await context.pool.query<{ticket_id:string|null}>('SELECT pilot_ticket_id::text AS ticket_id FROM intake.service_intake WHERE id=$1::uuid',[fault])).rows[0];assert.ok(intake?.ticket_id,'a trailing thanks must not discard the unprocessed fault');
   const replies=await context.pool.query<{text:string}>(`SELECT m.content->>'text' AS text FROM communication.message m JOIN intake.deterministic_decision d ON d.id::text=m.content->'group_reply'->>'decision_id' WHERE d.service_intake_id=$1::uuid ORDER BY m.created_at,m.id`,[fault]);
   assert.equal(replies.rows.filter(row=>row.text===MVP_GROUP_RECEIVED).length,1);assert.equal(replies.rows.filter(row=>row.text===MVP_GROUP_THANKS).length,1);
  }finally{await worker.stop();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});

test('MVP takeover and release pause all automatic business actions in the same group or direct topic',{timeout:240000},async()=>{
 await withT24Fixture(async context=>{
  const worker=createP2016OrchestrationWorker({pool:context.pool,mvpPolicy:true,identityHmacKey:'mvp-synthetic-identity-key',notifications:context.runtime.notifications,realtime:context.runtime.realtimeProjector});
  const pump=()=>worker.processDueBatch({feature_flags:flags,batch_size:20,now_epoch_ms:String(Date.now()+15000)});
  const cookie=context.cookies[0];assert.ok(cookie);
  const read=async(path:string)=>{const response=await fetch(context.origin+path,{headers:{cookie}});assert.equal(response.status,200);return await response.json() as Record<string,unknown>;};
  const bootstrap=await read('/api/lifecycle/bootstrap');
  const state=async(id:string)=>(await context.pool.query(`SELECT i.request_type,i.status,i.version,i.pilot_ticket_id::text,j.status AS journey_status,j.row_version::text AS journey_version,
   (SELECT count(*)::integer FROM intake.manual_review_item r WHERE r.service_intake_id=i.id) AS review_count
   FROM intake.service_intake i JOIN intake.contact_journey j ON j.origin_intake_id=i.id WHERE i.id=$1::uuid`,[id])).rows[0];
  try{
   for(const chatType of ['group','single'] as const){
    const inbound=async(text:string)=>{
     const msgid=randomUUID();const result=await context.runtime.assembly.handleFrame({cmd:'aibot_msg_callback',headers:{req_id:'mvp-paused-'+msgid},body:{aibotid:'bot-test',msgid,chattype:chatType,...(chatType==='group'?{chatid:'mvp-paused-business'}:{}),from:{userid:'mvp-paused-'+chatType},msgtype:'text',text:{content:(chatType==='group'?'@医小修 ':'')+text}}});assert.equal(result.ok,true);
     const row=(await context.pool.query<{intake_id:string}>('SELECT r.intake_id::text FROM channel.message_inbox m JOIN intake.service_intake_message r ON r.channel_message_id=m.id WHERE m.msg_id=$1',[msgid])).rows[0];assert.ok(row);return row.intake_id;
    };
    const intakeId=await inbound('在吗');await pump();await context.runtime.coordinator.runOnce();await pump();
    const session=(await context.pool.query<{id:string}>('SELECT id::text FROM conversation.session WHERE service_intake_id=$1::uuid',[intakeId])).rows[0];assert.ok(session);
    const control=async(action:'takeover'|'release')=>{
     const detail=await read('/api/conversations/'+session.id),value=detail.session as {row_version:number};
     const command={client_command_id:randomUUID(),expected_row_version:value.row_version,...(action==='takeover'?{target_principal_id:context.principals[0]?.id}:{}),reason_code:action==='takeover'?'WORKBENCH_TAKEOVER':'WORKBENCH_RELEASE'};
     const response=await fetch(context.origin+'/api/conversations/'+session.id+'/'+action,{method:'POST',headers:{cookie,origin:context.origin,'content-type':'application/json','x-csrf-token':String(bootstrap.csrf_token),'idempotency-key':command.client_command_id,'if-match':'"'+value.row_version+'"'},body:JSON.stringify(command)});assert.equal(response.status,200,await response.text());
    };
    await control('takeover');
    for(const text of ['打印机打印不了。','电脑无法开机。']){
     assert.equal(await inbound(text),intakeId);const before=await state(intakeId);assert.ok(before);assert.equal(before.pilot_ticket_id,null,'isolated '+chatType+' topic before '+text);
     await pump();assert.deepEqual(await state(intakeId),before,'human takeover must prevent classification, tickets, journey transitions and review enqueueing');
     await pump();assert.deepEqual(await state(intakeId),before,'a rescan must keep business state paused');
     if(text==='打印机打印不了。')await control('release');
    }
    const actions=await context.pool.query<{state:string}>(`SELECT a.state FROM intake.safe_action_suggestion a JOIN intake.deterministic_decision d ON d.id=a.decision_id WHERE d.service_intake_id=$1::uuid AND d.source_window_end_sequence>1`,[intakeId]);
    assert.ok(actions.rows.length>0);assert.ok(actions.rows.every(action=>action.state==='CANCELLED'));
   }
  }finally{await worker.stop();}
 },{mvpNotificationsEnabled:true,manualRoundConsumption:true});
});
