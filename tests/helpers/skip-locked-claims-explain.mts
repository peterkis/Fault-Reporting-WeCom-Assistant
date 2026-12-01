import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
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

const args=process.argv.slice(2);
assert.ok(args.every(arg=>['--baseline','--check'].includes(arg)));
const check=args.includes('--check'), baseline=args.includes('--baseline');
const unexpected=async ():Promise<never>=>{throw Error('UNEXPECTED_EXTERNAL_PROCESSOR');};
const control=process.env.PILOT_DATABASE_URL;
assert.ok(control && new URL(control).pathname==='/postgres','Use the loopback postgres control database');

function observe(target:PostgresPool){
  const pending:string[]=[];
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
            const plan=await client.query<{'QUERY PLAN':string}>(`EXPLAIN (${check?'COSTS OFF':'ANALYZE, BUFFERS'}) ${sql}`,values);
            if(check){const result=await client.query(sql,values);assert.ok(result.rowCount,`No eligible fixture: ${site}`);}
            console.log(`\n## ${site}\nparams: ${JSON.stringify(values??[])}\n${plan.rows.map(row=>row['QUERY PLAN']).join('\n')}`);
          }finally{await client.query('ROLLBACK TO SAVEPOINT explain_claim');await client.query('RELEASE SAVEPOINT explain_claim');}
          return {rowCount:0,rows:[]};
        })();
      }});
      return new Proxy(client,{get(owner,key){const value=Reflect.get(owner,key);return key==='query'?query:typeof value==='function'?value.bind(owner):value;}});
    });
  }});
  const pool=new Proxy(target,{get(owner,key){const value=Reflect.get(owner,key);return key==='connect'?connect:typeof value==='function'?value.bind(owner):value;}});
  return {pool,async sample(labels:string[],run:()=>Promise<unknown>){pending.push(...labels);await run();assert.deepEqual(pending,[],'Missing claim');}};
}

await withP2015IsolatedDatabase({databaseUrl:control,namePrefix:'ticket_card42b_s5_',purpose:'explain',run:async({databaseUrl,pool:db}:{databaseUrl:string;pool:PostgresPool})=>{
  assert.match(new URL(databaseUrl).pathname,/^\/ticket_card42b_s5_explain_/u);
  assert.match(String((await db.query('SHOW server_version')).rows[0]?.server_version),/^18\./u);
  await applyFullSchemaThrough077(databaseUrl);
  if(!baseline)await migrateClaimIndexes({databaseUrl,mode:'apply'});
  const {pool,sample}=observe(db),botId='bot-test',scopeSecret='synthetic-42b-s5-database-fixture-only',memberId='synthetic-s5-member';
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
  await db.query(`WITH stamp AS (SELECT platform.physical_epoch_ms() AS epoch) UPDATE pilot_ticket.ticket SET status='RESOLVED',terminal_epoch_ms=epoch,
    auto_complete_epoch_ms=epoch+CASE WHEN id=$1 THEN 60000 ELSE -60000 END,auto_complete_reminder_epoch_ms=CASE WHEN id=$2 THEN epoch-90000 END
    FROM stamp WHERE id IN ($1::uuid,$2::uuid)`,[ticketId,otherTicket]);
  const unified=await createCommunicationService({pool:db,enabled:true}).commitSystemNotification({command:{client_command_id:randomUUID(),sender_system_code:'SYNTHETIC_SYSTEM',message_type:'text',content:{text:'通知（合成）'},privacy_class:'INTERNAL',retention_until:formatEpochMsToShanghaiLocal(String(Date.now()+86400000))},trustedDestinations:['due','expired'].map(label=>({provider:'WECOM_AIBOT',channel_account_id:botId,target_type:'GROUP',target_id:'synthetic-s5-'+label}))});
  assert.ok(unified&&'delivery_ids' in unified&&unified.delivery_ids.length===2);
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
      await db.query('ANALYZE');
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
