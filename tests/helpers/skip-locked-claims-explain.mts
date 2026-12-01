import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {parseArgs} from 'node:util';
import {migrateClaimIndexes} from '../../app/server/scripts/skip-locked-claims-migrate.mjs';
import type {PostgresPool, PostgresPoolClient} from '../../app/server/src/platform/postgres-pool.mjs';
import {formatEpochMsToShanghaiLocal} from '../../app/server/src/platform/time-contract.mjs';
import {createTicketActionService} from '../../app/server/src/p1-006-ticket-state-actions.mjs';
import {createNotificationDeliveryWorker, createNotificationOutbox} from '../../app/server/src/p1-007-notification-outbox.mjs';
import {createTicketClosureService} from '../../app/server/src/p1-010-ticket-auto-completion.mjs';
import {createCommunicationService} from '../../app/server/src/p2-004-communication-core.mjs';
import {createCommunicationDeliveryWorker} from '../../app/server/src/p2-004-communication-delivery-worker.mjs';
import {createCommunicationSenderPort} from '../../app/server/src/p2-004-communication-sender-port.mjs';
import {createP2016OrchestrationWorker} from '../../app/server/src/p2-016-orchestration-adapters.mjs';
import {createP2016RealtimeProjector} from '../../app/server/src/p2-016-realtime-projector.mjs';
import {createTicketReporterProfileWorker} from '../../app/server/src/ticket-reporter-profiles.mjs';
import {createYxxSelfServiceAuthorization} from '../../app/server/src/yxx-self-service-authorization.mjs';
import {applicationRecipientProof} from '../../app/server/src/yxx-application-member-auth.mjs';
import {createYxxSelfServiceStore} from '../../app/server/src/yxx-self-service-store.mjs';
import {createYxxSelfServiceOrchestrator} from '../../app/server/src/yxx-self-service-orchestrator.mjs';
import {createYxxH5ProfileEnricher} from '../../app/server/src/yxx-h5-v2-profile-enricher.mjs';
import {createYxxH5Media} from '../../app/server/src/yxx-h5-media.mjs';
import {createYxxH5MediaPrivateStore} from '../../app/server/src/yxx-h5-media-store.mjs';
import {addInboxSession, attachInboxJourney, INBOX_IDENTITY_KEY} from './conversation-inbox-fixture.mjs';
import {paddedEmployeePng} from './employee-media-fixture.mjs';
import {seedMotionTicket} from './motion-board-fixture.mjs';
import {applyFullSchemaThrough077} from './full-schema-migrations.mjs';
import {withP2015IsolatedDatabase} from './p2-015-postgres-harness.mjs';

const {values:flags}=parseArgs({options:{baseline:{type:'boolean'},check:{type:'boolean'},'plan-shape':{type:'boolean'},scale:{type:'string',default:'0'}}});
const scale=Number(flags.scale);
assert.ok(/^\d+$/u.test(flags.scale)&&Number.isSafeInteger(scale)&&scale<=100_000,'--scale must be an integer from 0 to 100000');
const check=flags.check===true, baseline=flags.baseline===true, planShape=flags['plan-shape']===true;
const mode=`baseline=${baseline} check=${check} scale=${scale} plan-shape=${planShape} (${planShape?'matching proof, not a planner choice':'unforced planner choice'})`;
const sites={
  'p1-007: claimOne(batch)':['p1-007-notification-outbox.mts:claimOne','notification.delivery'],
  'p1-007: claimOne(id)':['p1-007-notification-outbox.mts:claimOne','notification.delivery'],
  'p2-004: recoverExpiredSending':['p2-004-communication-delivery-worker.mts:recoverExpiredSending','communication.delivery'],
  'p2-004: claimOne(batch)':['p2-004-communication-delivery-worker.mts:claimOne','communication.delivery'],
  'p1-010: runAutoCompleteReminders':['p1-010-ticket-auto-completion.mts:runAutoCompleteReminders','pilot_ticket.ticket'],
  'p1-010: runAutoComplete':['p1-010-ticket-auto-completion.mts:runAutoComplete','pilot_ticket.ticket'],
  'p2-015: processDueBatch':['p2-015-worker.mts:processDueBatch','intake.service_intake'],
  'p2-016: reconcileP2016ConversationBindings':['p2-016-conversation-binding.mts:reconcileP2016ConversationBindings','intake.channel_leg','intake.contact_journey'],
  'media: processNextTranscode':['yxx-h5-media.mts:processNextTranscode','intake.web_media_upload'],
  'reporter: claim':['ticket-reporter-profiles.mts:claim','intake.ticket_reporter_profile'],
  'h5-profile: runOnce':['yxx-h5-v2-profile-enricher.mts:runOnce','intake.web_request_binding'],
} as const;
type Site=keyof typeof sites;
async function counts(db:PostgresPool){
  const tables=new Set(Object.values(sites).flatMap(([, ...tables])=>tables));
  return Object.fromEntries((await db.query<{name:string;total:number}>([...tables].map(name=>
    `SELECT '${name}' AS name,count(*)::int AS total FROM ${name}`).join(' UNION ALL '))).rows.map(row=>[row.name,row.total] as const));
}
const unexpected=async ():Promise<never>=>{throw Error('UNEXPECTED_EXTERNAL_PROCESSOR');};
const control=process.env.PILOT_DATABASE_URL;
assert.ok(control && new URL(control).pathname==='/postgres','Use the loopback postgres control database');

function observe(target:PostgresPool,rows:Map<string,{total:number;background:number}>){
  const pending:Site[]=[];
  const connect=new Proxy(target.connect,{apply(fn,receiver,args){
    const acquired=Reflect.apply(fn,target,args);
    if(args.length)return acquired;
    return Promise.resolve(acquired).then((client:PostgresPoolClient)=>{
      const query=new Proxy(client.query,{apply(original,_owner,params){
        const [sql,values]=params;
        if(typeof sql!=='string'||!/\bSKIP LOCKED\b/u.test(sql))return Reflect.apply(original,client,params);
        const site=pending.shift();assert.ok(site,'Unexpected extra claim');
        assert.ok(values===undefined||Array.isArray(values));
        return (async()=>{
          await client.query('SAVEPOINT explain_claim');
          try{
            if(planShape)await client.query('SET LOCAL enable_seqscan = off');
            const [source,...tables]=sites[site];
            console.log(`\n## ${site} | app/server/src/${source}\nmode: ${mode}\nrows: ${JSON.stringify(Object.fromEntries(tables.map(table=>[table,rows.get(table)])))}`);
            const plan=await client.query<{'QUERY PLAN':string}>(`EXPLAIN (${check?'COSTS OFF':'ANALYZE, BUFFERS'}) ${sql}`,values);
            if(check){const result=await client.query(sql,values);assert.ok(result.rowCount,`No eligible fixture: ${site}`);}
            console.log(`params: ${JSON.stringify(values??[])}\n${plan.rows.map(row=>row['QUERY PLAN']).join('\n')}`);
          }finally{await client.query('ROLLBACK TO SAVEPOINT explain_claim');await client.query('RELEASE SAVEPOINT explain_claim');}
          return {rowCount:0,rows:[]};
        })();
      }});
      return new Proxy(client,{get(owner,key){const value=Reflect.get(owner,key);return key==='query'?query:typeof value==='function'?value.bind(owner):value;}});
    });
  }});
  const pool=new Proxy(target,{get(owner,key){const value=Reflect.get(owner,key);return key==='connect'?connect:typeof value==='function'?value.bind(owner):value;}});
  return {pool,async sample(labels:Site[],run:()=>Promise<unknown>){pending.push(...labels);await run();assert.deepEqual(pending,[],'Missing claim');}};
}

async function seedBackground(db:PostgresPool, anchors:{bot:string;web:string;legacy:string;delivery:string;media:string;ticket:string}){
  const tx=await db.connect();
  const groups={all:['true',scale],bot:['s.n%8=0',Math.floor(scale/8)],web:['s.n%8=4',Math.floor((scale+4)/8)],tickets:['s.n%4=0',Math.floor(scale/4)],media:['s.n%2=0',Math.floor(scale/2)]} as const;
  const copy=async(table:string,group:keyof typeof groups,where:string,key:string,fields:string)=>{
    const [filter,size]=groups[group];
    const insert=await tx.query(`WITH template AS MATERIALIZED (SELECT to_jsonb(t) AS data FROM ${table} t WHERE ${where})
      INSERT INTO ${table} ${table==='channel.message_inbox'?'OVERRIDING SYSTEM VALUE':''}
      SELECT expanded.* FROM s5_seed s CROSS JOIN template
      CROSS JOIN LATERAL jsonb_populate_record(NULL::${table},data||jsonb_build_object(${fields})) expanded WHERE ${filter}`,[key]);
    assert.equal(insert.rowCount,size,`background ${table} (${group})`);
  };
  const webIntake='(SELECT intake_id FROM intake.web_request_binding WHERE request_ref=$1)';
  const legacyOutbox='(SELECT outbox_id FROM notification.delivery WHERE id=$1)';
  const unifiedOutbox='(SELECT outbox_id FROM communication.delivery WHERE id=$1)';
  const retained="'retention_until',s.at+interval '30 days','retention_until_epoch_ms',s.epoch+2592000000";
  const dated="'created_at',s.at,'updated_at',s.at";
  try{
    await tx.query('BEGIN');
    await tx.query(`CREATE TEMP TABLE s5_seed ON COMMIT DROP AS SELECT n,'历史（合成）-'||n AS label,
      gen_random_uuid() AS intake,gen_random_uuid() AS ticket,gen_random_uuid() AS journey,gen_random_uuid() AS session,
      gen_random_uuid() AS receipt,gen_random_uuid() AS submission,gen_random_uuid() AS event,gen_random_uuid() AS message,
      gen_random_uuid() AS outbox,CASE WHEN n%8=0 THEN nextval(pg_get_serial_sequence('channel.message_inbox','id')) END AS inbox,
      platform.local_from_epoch_ms(epoch) AS at,epoch FROM generate_series(1,$1::int) n
      CROSS JOIN LATERAL (SELECT (extract(epoch FROM transaction_timestamp())::bigint-86400-(n::bigint*31449600/$1)) * 1000 AS epoch) stamp`,[scale]);
    await copy('channel.message_inbox','bot','id=(SELECT primary_message_id FROM intake.service_intake WHERE id=$1)',anchors.bot,
      `${retained},'id',s.inbox,'msg_id',s.label,'idempotency_key',(data->>'provider')||':'||s.label,'req_id',s.label,'raw_text',s.label,'clean_text',s.label,'received_at',s.at,'received_epoch_ms',s.epoch,'completed_at',s.at,'created_at',s.at`);
    const intakeFields=`${dated},${retained},'id',s.intake,'intake_no','INT-'||to_char(s.at,'YYYYMMDD')||'-'||(1000000+s.n),'summary',s.label,'pilot_ticket_id',NULL,'status','RECEIVED','last_message_at',s.at`;
    await copy('intake.service_intake','bot','id=$1',anchors.bot,intakeFields+",'primary_message_id',s.inbox");
    await copy('conversation.session','bot','service_intake_id=$1',anchors.bot,
      `${dated},'id',s.session,'service_intake_id',s.intake,'creation_idempotency_key','P2-G1:CHANNEL_MESSAGE:'||s.inbox,'session_scope_key','csk_v1_'||encode(sha256(convert_to(s.label,'UTF8')),'hex'),'started_at',s.at,'last_activity_at',s.at,'last_activity_epoch_ms',s.epoch,'status','ENDED','ended_at',s.at,'close_reason',s.label`);
    const journeyFields=`${dated},${retained},'id',s.journey,'origin_intake_id',s.intake,'creation_key','scale-journey-key-'||s.n,'status','ENDED','reported_at',s.at,'last_activity_at',s.at,'ended_at',s.at,'evaluation_due_at',s.at,'evaluation_due_epoch_ms',s.epoch`;
    await copy('intake.contact_journey','bot','origin_intake_id=$1',anchors.bot,journeyFields+",'origin_session_id',s.session,'current_session_id',s.session");
    await copy('intake.channel_leg','bot','source_intake_id=$1',anchors.bot,
      `${dated},'id',gen_random_uuid(),'journey_id',s.journey,'source_intake_id',s.intake,'conversation_session_id',s.session,'origin_channel_message_id',s.inbox,'status','CLOSED','opened_at',s.at,'closed_at',s.at`);
    await copy('intake.web_command_receipt','web','result_intake_id='+webIntake,anchors.web,
      "'id',s.receipt,'client_command_id',gen_random_uuid(),'result_intake_id',s.intake,'result_request_ref',md5(s.label),'created_at',s.at,'accepted_at',s.at,'accepted_epoch_ms',s.epoch");
    await copy('intake.service_intake','web','id='+webIntake,anchors.web,intakeFields+",'primary_web_submission_id',s.submission");
    await copy('intake.web_request_binding','web','request_ref=$1',anchors.web,
      `${dated},${retained},'intake_id',s.intake,'request_ref',md5(s.label),'notify_recipient_id',NULL,'notify_identity_namespace',NULL,'notify_proof_ref',NULL,'notify_verified_epoch_ms',NULL`);
    await copy('intake.web_submission','web','intake_id='+webIntake+" AND kind='SUBMIT'",anchors.web,
      `${retained},'id',s.submission,'intake_id',s.intake,'command_receipt_id',s.receipt,'received_at',s.at,'received_epoch_ms',s.epoch`);
    await copy('pilot_ticket.ticket','tickets','id=$1',anchors.ticket,
      `${dated},'id',s.ticket,'ticket_no','IT-'||to_char(s.at,'YYYYMMDD')||'-'||(1000000+s.n),'source_intake_id',s.intake,'title',s.label,'current_handling_cycle_id',NULL,'status','COMPLETED','auto_complete_at',NULL,'auto_complete_epoch_ms',NULL,'auto_complete_reminder_at',NULL,'auto_complete_reminder_epoch_ms',NULL,'terminal_at',s.at,'terminal_epoch_ms',s.epoch`);
    await copy('intake.contact_journey','web','origin_intake_id='+webIntake,anchors.web,journeyFields+",'linked_ticket_id',s.ticket");
    await tx.query("UPDATE intake.service_intake i SET pilot_ticket_id=s.ticket,status='TICKET_CREATED' FROM s5_seed s WHERE s.n%4=0 AND i.id=s.intake");
    await tx.query(`INSERT INTO intake.ticket_reporter_profile(ticket_id,source_intake_id,source_provider,source_channel,source_bot_id,source_label,reporter_identity_hash,state,
      reporter_name,reporter_department,profile_source,captured_epoch_ms,created_epoch_ms,updated_epoch_ms)
      SELECT s.ticket,s.intake,i.source_provider,i.source_channel,i.source_bot_id,s.label,j.reporter_identity_hash,'RESOLVED','职员（合成）','科室（合成）','REPORT_SNAPSHOT',s.epoch,s.epoch,s.epoch
      FROM s5_seed s JOIN intake.service_intake i ON i.id=s.intake JOIN intake.contact_journey j ON j.id=s.journey WHERE s.n%4=0`);
    await copy('pilot_ticket.ticket_event','web',`event_id=(SELECT ticket_event_id FROM notification.outbox WHERE id=${legacyOutbox})`,anchors.legacy,
      "'event_id',s.event,'ticket_id',s.ticket,'trace_id',s.label,'created_at',s.at");
    await copy('notification.outbox','web',`id=${legacyOutbox}`,anchors.legacy,"'id',s.outbox,'ticket_id',s.ticket,'ticket_event_id',s.event,'created_at',s.at");
    await copy('notification.delivery','web','id=$1',anchors.legacy,
      "'id',gen_random_uuid(),'outbox_id',s.outbox,'idempotency_key',s.label,'target_key','archive（合成）-'||(s.n%251),'status','SENT','attempt_count',1,'created_at',s.at,'updated_at',s.at,'next_attempt_at',s.at,'next_attempt_epoch_ms',s.epoch,'sent_at',s.at,'sent_epoch_ms',s.epoch");
    await copy('communication.message','all',`id=(SELECT message_id FROM communication.outbox WHERE id=${unifiedOutbox})`,anchors.delivery,
      `${retained},'id',s.message,'client_command_id',gen_random_uuid(),'created_at',s.at`);
    await copy('communication.outbox','all',`id=${unifiedOutbox}`,anchors.delivery,
      "'id',s.outbox,'message_id',s.message,'idempotency_key','outbox-scale-key-'||s.n,'created_at',s.at");
    await copy('communication.delivery','all','id=$1',anchors.delivery,
      "'id',gen_random_uuid(),'outbox_id',s.outbox,'idempotency_key','delivery-scale-key-'||s.n,'target_id','archive（合成）-'||(s.n%251),'target_hash',encode(sha256(convert_to('archive（合成）-'||(s.n%251),'UTF8')),'hex'),'status','SENT','attempt_count',1,'side_effect_state','ACKNOWLEDGED','created_at',s.at,'updated_at',s.at,'next_attempt_at',s.at,'next_attempt_epoch_ms',s.epoch,'sent_at',s.at,'sent_epoch_ms',s.epoch,'send_started_at',s.at,'send_started_epoch_ms',s.epoch");
    await copy('intake.web_media_upload','media','media_ref=$1',anchors.media,
      "'media_ref',gen_random_uuid(),'client_command_id',gen_random_uuid(),'created_epoch_ms',s.epoch,'expires_epoch_ms',s.epoch+86400000,'playback_status','READY','playback_mime_type','image/webp','playback_byte_size',128,'playback_sha256',data->'sha256','thumbnail_status','READY','thumbnail_mime_type','image/jpeg','thumbnail_byte_size',64,'thumbnail_sha256',data->'sha256'");
    await tx.query('COMMIT');
  }catch(error){await tx.query('ROLLBACK');throw error;}finally{tx.release();}
}

await withP2015IsolatedDatabase({databaseUrl:control,namePrefix:'ticket_card42b_s5_',purpose:'explain',run:async({databaseUrl,pool:db}:{databaseUrl:string;pool:PostgresPool})=>{
  assert.match(new URL(databaseUrl).pathname,/^\/ticket_card42b_s5_explain_/u);
  assert.match(String((await db.query('SHOW server_version')).rows[0]?.server_version),/^18\./u);
  await applyFullSchemaThrough077(databaseUrl);
  if(!baseline)await migrateClaimIndexes({databaseUrl,mode:'apply'});
  const rows=new Map<string,{total:number;background:number}>();
  const {pool,sample}=observe(db,rows),botId='bot-test',scopeSecret='synthetic-42b-s5-database-fixture-only',memberId='synthetic-s5-member';
  const session=await addInboxSession(db,{bot:botId,reporter:'synthetic-s5-bot-member',group:null,text:'待绑定会话（合成）'});
  await attachInboxJourney(db,session,{name:'职员（合成）',department:'科室（合成）'});
  await db.query(`UPDATE intake.channel_leg leg SET conversation_session_id=NULL,origin_channel_message_id=i.primary_message_id
    FROM intake.service_intake i WHERE i.id=$1 AND leg.source_intake_id=i.id`,[session.intakeId]);
  const outbox=createNotificationOutbox({targetsForEvent:()=>[{channel:'PILOT_TEAM',targetKey:'synthetic-s5-team'}]});
  const ticketId=await seedMotionTicket(db,'到期提醒'),otherTicket=await seedMotionTicket(db,'自动办结');
  const actions=createTicketActionService({pool:db,afterAction:context=>{
    assert.equal(context.event.event_type,'ticket.accepted');
    return outbox.enqueueTicketEvent({...context,event:{...context.event,event_type:'ticket.accepted'}});
  }});
  const action=await actions.perform({ticketId,action:'accept',actor:{type:'PILOT_USER',id:randomUUID()},expectedVersion:1,note:'受理（合成）',externalVisible:true,traceId:'synthetic-s5'});
  assert.ok(action.ok);
  const legacyId=(await db.query<{id:string}>('SELECT id::text FROM notification.delivery LIMIT 1')).rows[0]?.id;assert.ok(legacyId);
  const unified=await createCommunicationService({pool:db,enabled:true}).commitSystemNotification({command:{client_command_id:randomUUID(),sender_system_code:'SYNTHETIC_SYSTEM',message_type:'text',content:{text:'通知（合成）'},privacy_class:'INTERNAL',retention_until:formatEpochMsToShanghaiLocal(String(Date.now()+86400000))},trustedDestinations:['due','expired'].map(label=>({provider:'WECOM_AIBOT',channel_account_id:botId,target_type:'GROUP',target_id:'synthetic-s5-'+label}))});
  assert.ok(unified&&'delivery_ids' in unified&&unified.delivery_ids.length===2);
  const pendingDelivery=unified.delivery_ids[0];assert.ok(pendingDelivery);
  await db.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) UPDATE communication.delivery SET status='SENDING',lease_token=$2,lease_expires_epoch_ms=epoch-1000,send_started_epoch_ms=epoch-60000,attempt_count=1 FROM stamp WHERE id=$1`,[unified.delivery_ids[1],randomUUID()]);
  const flags={YIXIAOXIU_SELF_SERVICE_ENABLED:true,YIXIAOXIU_MY_REPORTS_ENABLED:true};
  const authenticate=()=>({profile:'MEMBER_SELF_SERVICE',flags,write_flag:true,canonical_reporter_binding:createHash('sha256').update(memberId).digest('hex'),source_corp_scope:'synthetic-corp',source_app_scope:'synthetic-app',proof_ref:'synthetic-s5'});
  const member=await createYxxSelfServiceAuthorization<Record<string,never>>({profile:'MEMBER_SELF_SERVICE',flags,authenticate,recheck:Object.assign(authenticate,{localOnly:true as const})}).authenticate({});
  const scope=member.scope;assert.ok(scope);
  const applicationScope={corpId:scope.sourceCorpScope,agentId:scope.sourceAppScope,scopeSecret};
  const accepted=await createYxxSelfServiceStore({pool:db,scopeSecret,h5Enabled:true}).accept({scope,input:{schema_version:2,client_command_id:randomUUID(),intent:'FAULT',description:'维修（合成）',location:{text:null,unknown:true},media_refs:[]},notificationRecipient:{namespace:'APP_OPEN_USERID',member_id:memberId,proof_ref:applicationRecipientProof(scopeSecret,scope,memberId),verified_epoch_ms:String(Date.now())}});
  await createYxxSelfServiceOrchestrator({pool:db,profile:'MEMBER_SELF_SERVICE',featureFlags:flags}).processOne({requestRef:accepted.receipt.request_ref});
  const profileOptions={botId,identityHmacKey:INBOX_IDENTITY_KEY,enabled:true,directoryPort:{resolve:unexpected},applicationScope};
  await createTicketReporterProfileWorker({pool:db,...profileOptions}).runOnce();
  assert.ok((await db.query("UPDATE intake.ticket_reporter_profile SET next_attempt_epoch_ms=platform.physical_epoch_ms()-1000 WHERE state IN ('PENDING','PARTIAL')")).rowCount);
  const root=await mkdtemp(join(await realpath(tmpdir()),'ticket_card42b_s5_media_'));
  try{
    const media=createYxxH5Media({pool,store:createYxxH5MediaPrivateStore({root,key:randomBytes(32)}),enabled:true,compressionEnabled:true,employeeReadEnabled:true,performanceEnabled:true});
    try{
      const bytes=paddedEmployeePng(1024),allow=async()=>{};
      const reserved=await media.reserve({scope,input:{schema_version:1,client_command_id:randomUUID(),kind:'IMAGE',mime_type:'image/png',byte_size:bytes.length,duration_ms:null},verifyCurrentWrite:allow});
      await media.upload({scope,ref:reserved.media_ref,body:Readable.from([bytes]),verifyCurrentWrite:allow});
      const initial=await counts(db);
      if(scale>0)await seedBackground(db,{bot:session.intakeId,web:accepted.receipt.request_ref,legacy:legacyId,delivery:pendingDelivery,media:reserved.media_ref,ticket:ticketId});
      await db.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) UPDATE pilot_ticket.ticket SET status='RESOLVED',terminal_epoch_ms=epoch,
        auto_complete_epoch_ms=epoch+CASE WHEN id=$1 THEN 3600000 ELSE -60000 END,auto_complete_reminder_epoch_ms=CASE WHEN id=$2 THEN epoch-90000 END
        FROM stamp WHERE id IN ($1::uuid,$2::uuid)`,[ticketId,otherTicket]);
      await db.query('ANALYZE');
      for(const [table,total] of Object.entries(await counts(db)))rows.set(table,{total,background:total-(initial[table]??0)});
      console.log(`PostgreSQL 18 / ${baseline?'077':'079'} / eligible synthetic fixture / ${check?'functional check':'EXPLAIN (ANALYZE, BUFFERS)'}`);
      const legacy=createNotificationDeliveryWorker({pool,sender:unexpected});
      await sample(['p1-007: claimOne(batch)'],()=>legacy.runOnce({limit:1}));
      await sample(['p1-007: claimOne(id)'],()=>legacy.deliver({deliveryId:legacyId}));
      const delivery=createCommunicationDeliveryWorker({pool,sender:createCommunicationSenderPort(unexpected),enabled:true});
      await sample(['p2-004: recoverExpiredSending','p2-004: claimOne(batch)'],()=>delivery.runOnce({limit:1}));
      const closure=createTicketClosureService({pool,outbox,resolveReporterActor:unexpected});
      await sample(['p1-010: runAutoCompleteReminders'],()=>closure.runAutoCompleteReminders({limit:20}));
      await sample(['p1-010: runAutoComplete'],()=>closure.runAutoComplete({actionService:createTicketActionService({pool}),limit:20}));
      const orchestration=createP2016OrchestrationWorker({pool,mvpPolicy:true,identityHmacKey:INBOX_IDENTITY_KEY,notifications:{project:unexpected},realtime:createP2016RealtimeProjector({pool,enabled:true})});
      await sample(['p2-015: processDueBatch','p2-016: reconcileP2016ConversationBindings'],()=>orchestration.processDueBatch({batch_size:1,feature_flags:{RULE_FIRST_ORCHESTRATION_ENABLED:true,MANUAL_REVIEW_QUEUE_ENABLED:true}}));
      await sample(['media: processNextTranscode'],()=>media.processNextTranscode());
      await sample(['reporter: claim'],()=>createTicketReporterProfileWorker({pool,...profileOptions}).runOnce());
      await sample(['h5-profile: runOnce'],()=>createYxxH5ProfileEnricher({pool,scopeSecret,directoryPort:{resolve:unexpected},enabled:true,verifyCurrentMember:Object.assign(unexpected,{localOnly:true as const})}).runOnce());
    }finally{await media.close();}
  }finally{await rm(root,{recursive:true,force:true});}
}});
